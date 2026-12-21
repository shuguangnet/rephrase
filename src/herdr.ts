import { existsSync } from "node:fs";
import {
  type HostWriteResult,
  type LoadingIndicator,
  type TerminalHost,
  createLoadingIndicator,
} from "./host.ts";
import { debugLog } from "./log.ts";
import { writeImageToClipboard } from "./paste-store.ts";
import { runProcess } from "./process.ts";
import type { AgentId, TerminalSnapshot } from "./types.ts";

function resolveBinary(envVar: string, name: string): string {
  const override = process.env[envVar]?.trim();

  if (override && existsSync(override)) return override;

  return Bun.which(name) ?? name;
}

function runCmd(
  bin: string,
  args: string[],
  stdinText?: string,
  env?: Record<string, string | undefined>,
): Promise<string> {
  return runProcess([bin, ...args], { stdinText, env });
}

function runHc(args: string[]): Promise<string> {
  return runCmd(resolveBinary("HC_BIN", "hc"), args);
}

function runHerdrApp(args: string[]): Promise<string> {
  return runCmd(resolveBinary("HERDR_APP_BIN", "herdr-app"), args);
}

export function mapProgramToAgent(name: string | undefined): AgentId | undefined {
  if (!name) return undefined;

  const lower = name.trim().toLowerCase();

  if (lower.includes("claude")) return "claude";

  if (lower.includes("codex")) return "codex";

  if (lower.includes("antigravity") || lower === "agy") return "agy";

  if (
    lower === "omp" ||
    /(^|[/\s-])omp(\s|$)/.test(lower) ||
    lower.includes("@oh-my-pi") ||
    lower.includes("oh-my-pi") ||
    /^π\s*>/.test(lower)
  ) {
    return "omp";
  }

  if (
    lower === "pi" ||
    lower.includes("pi-coding") ||
    lower.startsWith("π ") ||
    lower.startsWith("π-")
  ) {
    return "pi";
  }

  if (lower.includes("opencode")) return "opencode";

  return undefined;
}

interface HerdrTerminalInfoJson {
  cwd?: string;
  title?: string;
  program?: string;
  status?: string | { app?: string; state?: string } | null;
  command?: string[];
  argv?: string[];
  foreground?: {
    pid?: number;
    name?: string;
    argv?: string[];
    cwd?: string;
  } | null;
}

export interface ParsedHerdrTerminalInfo {
  pwd?: string;
  title?: string;
  detectedAgent?: AgentId;
  foregroundPid: number;
  foregroundArgv0?: string;
  programStatus: string | null;
}

export function parseHerdrTerminalInfo(infoRaw: string): ParsedHerdrTerminalInfo {
  const info = JSON.parse(infoRaw) as HerdrTerminalInfoJson;
  const statusObj = info.status && typeof info.status === "object" ? info.status : null;
  const programStatus =
    typeof info.status === "string" ? info.status : (statusObj?.state ?? null);

  const candidates = [
    statusObj?.app,
    info.foreground?.name,
    info.foreground?.argv?.[0],
    info.program,
    info.command?.[0],
    info.argv?.[0],
    info.title,
  ];

  let detectedAgent: AgentId | undefined;

  for (const candidate of candidates) {
    detectedAgent = mapProgramToAgent(candidate);

    if (detectedAgent) break;
  }

  return {
    pwd: info.foreground?.cwd ?? info.cwd,
    title: info.title,
    detectedAgent,
    foregroundPid: info.foreground?.pid ?? 0,
    foregroundArgv0: info.foreground?.argv?.[0],
    programStatus,
  };
}

export function resolveClipboardEnv(
  env: Record<string, string | undefined> = process.env,
  platform: NodeJS.Platform = process.platform,
): Record<string, string | undefined> | undefined {
  if (platform !== "darwin") return undefined;

  const localeValues = [env.LC_ALL, env.LC_CTYPE, env.LANG].filter(Boolean) as string[];
  const hasUtf8 = localeValues.some((value) => /utf-?8/i.test(value));

  if (hasUtf8) return undefined;

  return {
    ...env,
    LANG: env.LANG?.trim() || "en_US.UTF-8",
    LC_CTYPE: "UTF-8",
  };
}

export async function resolveHerdrPaneId(explicit?: string): Promise<string> {
  if (explicit) return explicit;

  if (process.env.HC_TERMINAL_ID) return process.env.HC_TERMINAL_ID;

  const raw = await runHerdrApp(["status"]);
  const data = JSON.parse(raw) as {
    focused?: { terminal?: string } | string;
    terminal?: string;
    agent?: string;
  };
  const focusedTerminal =
    typeof data.focused === "object" && data.focused ? data.focused.terminal : undefined;
  const terminalId = focusedTerminal ?? data.terminal ?? data.agent;

  if (!terminalId) {
    throw new Error("Could not determine focused herdr-app terminal. Pass --block TERMINAL_ID.");
  }

  return terminalId;
}

export async function captureHerdrSnapshot(explicitTerminalId?: string): Promise<TerminalSnapshot> {
  const terminalId = await resolveHerdrPaneId(explicitTerminalId);
  const [screenText, infoRaw] = await Promise.all([
    runHc(["read", terminalId]),
    runHc(["get", terminalId, "--json"]).catch(() => ""),
  ]);

  let pwd: string | undefined;
  let title: string | undefined;
  let detectedKind: AgentId | undefined;
  let foregroundPid = 0;
  let foregroundArgv0: string | undefined;
  let programStatus: string | null = null;

  if (infoRaw) {
    try {
      const parsed = parseHerdrTerminalInfo(infoRaw);
      pwd = parsed.pwd;
      title = parsed.title;
      detectedKind = parsed.detectedAgent;
      foregroundPid = parsed.foregroundPid;
      foregroundArgv0 = parsed.foregroundArgv0;
      programStatus = parsed.programStatus;
    } catch (err) {
      debugLog("herdr", "Failed to parse hc get JSON", {
        terminalId,
        error: err instanceof Error ? err.message : String(err),
      });
      pwd = undefined;
    }
  }

  return {
    blockId: terminalId,
    title,
    pwd,
    screenText,
    process: detectedKind
      ? {
          foreground: {
            pid: foregroundPid,
            name: detectedKind,
            ...(foregroundArgv0 ? { argv0: foregroundArgv0 } : {}),
          },
        }
      : null,
    programStatus,
  };
}

function resolveClipboardCommand(): [string, string[]] {
  if (process.platform === "darwin") return ["pbcopy", []];

  if (Bun.which("wl-copy")) return ["wl-copy", []];

  if (Bun.which("xclip")) return ["xclip", ["-selection", "clipboard"]];

  throw new Error("No supported clipboard command found (expected pbcopy, wl-copy, or xclip).");
}

export function getHerdrClearKeys(agent?: AgentId, lineCount = 1): string[] {
  if (agent === "claude") {
    const keys: string[] = [];

    for (let i = 0; i < 40; i++) {
      keys.push("ctrl+e", "ctrl+u", "backspace");
    }

    return keys;
  }

  if (lineCount > 1) {
    const repeats = Math.min(lineCount + 2, 20);
    const keys: string[] = [];

    for (let i = 0; i < repeats; i++) {
      keys.push("ctrl+e", "ctrl+u", "backspace");
    }

    return keys;
  }

  return ["ctrl+e", "ctrl+u"];
}

export async function writeHerdrText(options: {
  paneId: string;
  text: string;
  agent?: AgentId;
  clear?: boolean;
  clearLineCount?: number;
  reattachImagePaths?: string[];
  submit?: boolean;
}): Promise<HostWriteResult> {
  if (options.clear !== false) {
    await runHc([
      "keys",
      options.paneId,
      ...getHerdrClearKeys(options.agent, options.clearLineCount),
    ]);
  }

  const [clipBin, clipArgs] = resolveClipboardCommand();
  await runCmd(clipBin, clipArgs, options.text, resolveClipboardEnv());
  await runHerdrApp(["do", "terminal.paste"]);

  if (options.reattachImagePaths && options.reattachImagePaths.length > 0) {
    for (const imagePath of options.reattachImagePaths) {
      await Bun.sleep(150);
      await writeImageToClipboard(imagePath);
      await runHerdrApp(["do", "terminal.paste_image"]).catch(() =>
        runHerdrApp(["do", "terminal.paste"]),
      );
    }
  }

  if (options.submit) {
    await runHc(["keys", options.paneId, "enter"]);
  }

  return {
    blockId: options.paneId,
    bracketedPaste: false,
    bytesWritten: Buffer.byteLength(options.text, "utf8"),
  };
}

export async function startHerdrLoadingIndicator(options: {
  paneId: string;
  agent?: AgentId;
  originalDraft: string;
  reattachImagePaths?: string[];
  liveUpdates?: boolean;
}): Promise<LoadingIndicator> {
  const originalLines = options.originalDraft.split("\n").length;
  let clearedOriginal = false;

  const writeProgress = async (text: string) => {
    const isRestore = clearedOriginal;
    const clearLineCount = isRestore ? 1 : originalLines;
    clearedOriginal = true;
    await writeHerdrText({
      paneId: options.paneId,
      text,
      agent: options.agent,
      clear: true,
      clearLineCount,
      reattachImagePaths: isRestore ? options.reattachImagePaths : undefined,
      submit: false,
    });
  };

  return createLoadingIndicator({
    scope: "herdr",
    originalDraft: options.originalDraft,
    write: writeProgress,
    update: options.liveUpdates
      ? async (text) => {
          await writeHerdrText({
            paneId: options.paneId,
            text,
            agent: options.agent,
            clear: true,
            clearLineCount: 1,
            submit: false,
          });
        }
      : undefined,
  });
}

export const herdrHost: TerminalHost = {
  id: "herdr",
  captureSnapshot: (target) => captureHerdrSnapshot(target?.blockId),
  startLoadingIndicator: ({ snapshot, agent, originalDraft, reattachImagePaths, liveUpdates }) =>
    startHerdrLoadingIndicator({
      paneId: snapshot.blockId!,
      agent,
      originalDraft,
      reattachImagePaths,
      liveUpdates,
    }),
  writeText: ({ snapshot, text, agent, clear, reattachImagePaths, submit }) =>
    writeHerdrText({
      paneId: snapshot.blockId!,
      text,
      agent,
      clear,
      reattachImagePaths,
      submit,
    }),
};

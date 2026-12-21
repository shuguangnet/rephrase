import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { getAdapter } from "./adapters/index.ts";
import {
  type HostWriteResult,
  type LoadingIndicator,
  type TerminalHost,
  createLoadingIndicator,
  isPasswordPrompt,
} from "./host.ts";
import { debugLog } from "./log.ts";
import { runProcess } from "./process.ts";
import type {
  AgentId,
  TerminalInputModeResponse,
  TerminalModesResponse,
  TerminalProcessResponse,
  TerminalSnapshot,
} from "./types.ts";

export { isPasswordPrompt };

interface RexTarget {
  sessionId?: string;
  blockId?: string;
}

function resolveRexBinary(): string {
  const override = process.env.REX_BIN?.trim();

  if (override && existsSync(override)) return override;

  const fromPath = Bun.which("rex");

  if (fromPath) return fromPath;

  const candidates = [
    join(
      homedir(),
      "Library/Application Support/com.superlogical.rex/RexServer/Versions/Current/Rex Server.app/Contents/MacOS/rex",
    ),
    "/opt/homebrew/bin/rex",
    "/usr/local/bin/rex",
    join(homedir(), ".local/bin/rex"),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }

  return "rex";
}

function runRex(args: string[]): Promise<string> {
  return runProcess([resolveRexBinary(), ...args]);
}

export async function callBlockMethod<T>(
  method: string,
  target: RexTarget,
  args: Record<string, unknown> = {},
  exec: (cmdArgs: string[]) => Promise<string> = runRex,
): Promise<T | null> {
  if (!target.blockId) return null;

  const shortName = method.replace(/^com\.superlogical\.terminal\./, "");
  const blockArgs = ["block", "call", "-b", target.blockId];

  if (target.sessionId && target.sessionId !== target.blockId) {
    blockArgs.push("-s", target.sessionId);
  }

  blockArgs.push(shortName, JSON.stringify(args));

  try {
    const out = await exec(blockArgs);
    return JSON.parse(out) as T;
  } catch (err) {
    debugLog("rex", "rex block call failed; falling back to rex api call", {
      method: shortName,
      blockId: target.blockId,
      error: err instanceof Error ? err.message : String(err),
    });
  }

  const cmdArgs = ["api", "call"];

  if (target.sessionId && target.sessionId !== target.blockId) {
    cmdArgs.push("-s", target.sessionId);
  }

  const payload: Record<string, unknown> = {
    block_id: target.blockId,
    ...args,
  };

  cmdArgs.push(method, JSON.stringify(payload));

  try {
    const out = await exec(cmdArgs);
    return JSON.parse(out) as T;
  } catch (err) {
    debugLog("rex", "rex api call failed", {
      method,
      blockId: target.blockId,
      error: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}

export function normalizeTerminalPwd(raw: string | undefined): string | undefined {
  const trimmed = raw?.trim();

  if (!trimmed) return undefined;

  if (trimmed.startsWith("file://")) {
    try {
      return decodeURIComponent(new URL(trimmed).pathname);
    } catch {
      return trimmed;
    }
  }

  return trimmed;
}

export async function resolveFocusedTarget(explicit?: RexTarget): Promise<RexTarget> {
  if (explicit?.blockId) {
    return {
      sessionId: explicit.sessionId,
      blockId: explicit.blockId,
    };
  }

  const sessionArgs = explicit?.sessionId ? [explicit.sessionId] : [];
  try {
    const raw = await runRex(["session", "inspect", ...sessionArgs, "--json"]);
    const data = JSON.parse(raw) as {
      session_id?: string;
      active_window_id?: string;
      windows?: Array<{ window_id?: string; focused_block_id?: string }>;
    };
    const active = data.windows?.find((w) => w.window_id === data.active_window_id);
    const blockId = active?.focused_block_id || process.env.REX_BLOCK;
    return {
      sessionId: explicit?.sessionId || data.session_id || blockId,
      blockId,
    };
  } catch {
    const blockId = process.env.REX_BLOCK;
    return {
      sessionId: explicit?.sessionId || blockId,
      blockId,
    };
  }
}

export async function captureSnapshot(explicit?: RexTarget): Promise<TerminalSnapshot> {
  const target = await resolveFocusedTarget(explicit);

  if (!target.blockId) {
    throw new Error(
      "Could not determine target Rex block. Pass --block BLOCK_ID or run inside Rex.",
    );
  }

  const [formatRes, processRes, modesRes, inputModeRes, pwdRes, titleRes, statusRes] =
    await Promise.all([
      callBlockMethod<{ content?: string }>("com.superlogical.terminal.format", target, {
        format: "text",
        trim: true,
        unwrap: true,
      }),
      callBlockMethod<TerminalProcessResponse>("com.superlogical.terminal.process", target),
      callBlockMethod<TerminalModesResponse>("com.superlogical.terminal.modes", target),
      callBlockMethod<TerminalInputModeResponse>("com.superlogical.terminal.input_mode", target),
      callBlockMethod<{ pwd?: string }>("com.superlogical.terminal.pwd", target),
      callBlockMethod<{ title?: string }>("com.superlogical.terminal.title", target),
      callBlockMethod<{ statuses?: Array<{ state?: string }> }>(
        "com.superlogical.terminal.program_status",
        target,
      ),
    ]);

  let screenText = formatRes?.content ?? "";

  if (!screenText) {
    const captureArgs = ["capture", "-b", target.blockId, "--trim"];

    if (target.sessionId) captureArgs.push("-s", target.sessionId);

    screenText = await runRex(captureArgs);
  }

  return {
    sessionId: target.sessionId,
    blockId: target.blockId,
    title: titleRes?.title,
    pwd: processRes?.foreground?.cwd || normalizeTerminalPwd(pwdRes?.pwd),
    screenText,
    process: processRes,
    modes: modesRes,
    inputMode: inputModeRes,
    programStatus: statusRes?.statuses?.[0]?.state ?? null,
  };
}

export function isBracketedPasteEnabled(snapshot: TerminalSnapshot): boolean {
  const modes = snapshot.modes?.modes;

  if (!modes) return false;

  return modes.some((m) => (m.name === "bracketed_paste" || m.number === 2004) && m.set);
}

export function formatInjectionPayload(
  text: string,
  options: {
    agent: AgentId;
    clear: boolean;
    bracketedPaste: boolean;
    submit: boolean;
  },
): string {
  const parts: string[] = [];

  if (options.clear) {
    parts.push(getAdapter(options.agent).clearSequence().bytes);
  }

  if (options.bracketedPaste && text.includes("\n")) {
    parts.push(`\u001b[200~${text}\u001b[201~`);
  } else {
    parts.push(text);
  }

  if (options.submit) {
    parts.push("\r");
  }

  return parts.join("");
}

async function writeTerminalPayload(target: RexTarget, data: string): Promise<number> {
  const res = await callBlockMethod<{ bytes_written?: number }>(
    "com.superlogical.terminal.write",
    target,
    { data },
  );

  if (res && typeof res.bytes_written === "number") {
    return res.bytes_written;
  }

  if (!target.blockId) {
    throw new Error("Missing Rex block ID for terminal write.");
  }

  const sendArgs = ["send", "-b", target.blockId];

  if (target.sessionId) sendArgs.push("-s", target.sessionId);

  sendArgs.push(data);
  await runRex(sendArgs);
  return Buffer.byteLength(data, "utf8");
}

export async function startLoadingIndicator(options: {
  target: RexTarget;
  agent: AgentId;
  originalDraft: string;
  bracketedPaste: boolean;
}): Promise<LoadingIndicator> {
  const { target, agent, originalDraft, bracketedPaste } = options;
  const writeLine = async (text: string) => {
    await writeTerminalPayload(
      target,
      formatInjectionPayload(text, {
        agent,
        clear: true,
        bracketedPaste,
        submit: false,
      }),
    );
  };

  return createLoadingIndicator({
    scope: "rex",
    originalDraft,
    write: writeLine,
    update: writeLine,
  });
}

export async function writeToSnapshot(
  snapshot: TerminalSnapshot,
  options: {
    text: string;
    agent: AgentId;
    clear?: boolean;
    submit?: boolean;
  },
): Promise<HostWriteResult> {
  if (isPasswordPrompt(snapshot.inputMode)) {
    throw new Error("Refusing to inject text into a no-echo (password/secret) terminal prompt.");
  }

  const bracketedPaste = isBracketedPasteEnabled(snapshot);
  const payload = formatInjectionPayload(options.text, {
    agent: options.agent,
    clear: options.clear !== false,
    bracketedPaste,
    submit: options.submit === true,
  });

  const target: RexTarget = {
    sessionId: snapshot.sessionId,
    blockId: snapshot.blockId,
  };

  const bytesWritten = await writeTerminalPayload(target, payload);

  return {
    blockId: snapshot.blockId!,
    bracketedPaste,
    bytesWritten,
  };
}

export async function injectText(options: {
  target?: RexTarget;
  text: string;
  agent: AgentId;
  clear?: boolean;
  submit?: boolean;
}): Promise<HostWriteResult> {
  const snapshot = await captureSnapshot(options.target);
  return writeToSnapshot(snapshot, options);
}

export const rexHost: TerminalHost = {
  id: "rex",
  captureSnapshot: (target) => captureSnapshot(target),
  startLoadingIndicator: ({ snapshot, agent, originalDraft }) =>
    startLoadingIndicator({
      target: {
        sessionId: snapshot.sessionId,
        blockId: snapshot.blockId,
      },
      agent,
      originalDraft,
      bracketedPaste: isBracketedPasteEnabled(snapshot),
    }),
  writeText: ({ snapshot, text, agent, clear, submit }) =>
    writeToSnapshot(snapshot, { text, agent, clear, submit }),
};

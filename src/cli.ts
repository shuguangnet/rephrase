#!/usr/bin/env bun
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AGENT_ADAPTERS, extractDraft, isAgentId } from "./adapters/index.ts";
import { loadConfig, writeDefaultConfig } from "./config.ts";
import { herdrHost } from "./herdr.ts";
import { type HostId, type HostTarget, type TerminalHost, isPasswordPrompt } from "./host.ts";
import { installRexPlugin } from "./install.ts";
import { getModesDir, initDefaultModeFiles, listModes } from "./modes.ts";
import {
  appendTextPaste,
  hydrateCollapsedTextChips,
  loadPasteHistory,
  recordClipboardPaste,
  resolveCollapsedChips,
  stripDeadImageChips,
} from "./paste-store.ts";
import { createProgressReporter } from "./progress.ts";
import { rexHost } from "./rex.ts";
import { rewritePrompt } from "./rewrite.ts";
import { extractCollapsedChips, formatCollapsedChipsGuardError } from "./tokens.ts";
import type { AgentId, PluginConfig, RewriteMode } from "./types.ts";
import { upgradeSelf } from "./upgrade.ts";
import { VERSION } from "./version.ts";
import { printConfigSummary, runSetupWizard } from "./wizard.ts";

interface ParsedArgs {
  command: string;
  subcommand?: string;
  flags: Record<string, string | boolean>;
}

function parseArgs(argv: string[]): ParsedArgs {
  const positionals: string[] = [];
  const flags: Record<string, string | boolean> = {};

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;

    if (arg.startsWith("--")) {
      const eq = arg.indexOf("=");

      if (eq !== -1) {
        flags[arg.slice(2, eq)] = arg.slice(eq + 1);
      } else {
        const key = arg.slice(2);
        const next = argv[i + 1];

        if (next && !next.startsWith("--")) {
          flags[key] = next;
          i++;
        } else {
          flags[key] = true;
        }
      }
    } else if (arg === "-h") {
      flags.help = true;
    } else if (arg === "-v" || arg === "-V") {
      flags.version = true;
    } else {
      positionals.push(arg);
    }
  }

  return {
    command: positionals[0] || (process.stdin.isTTY ? "setup" : "help"),
    subcommand: positionals[1],
    flags,
  };
}

function printHelp(): void {
  console.log(`rephrase — Rex plugin & CLI to rewrite terminal agent prompts

Usage:
  rephrase                         Run interactive setup wizard (TTY)
  rephrase setup | wizard          Run interactive setup wizard
  rephrase install                 Register plugin in ~/.config/rex/init.lua
  rephrase run [flags]             Detect, improve, and immediately replace draft
  rephrase tap [flags]             Double-tap gate: runs 'run' on 2nd tap in window
  rephrase inspect [flags]         Inspect focused pane & extract draft
  rephrase improve [flags]         Extract (or take --draft) and rewrite prompt
  rephrase rewrite [flags]         Rewrite draft/JSON read from stdin
  rephrase inject [flags]          Safely replace prompt in terminal pane
  rephrase paste-record [flags]    Record current clipboard text/image for a terminal pane
  rephrase adapters                List supported agent adapters
  rephrase modes [init]            List rewrite modes or seed ~/.config/rephrase/modes/*.md
  rephrase config [init]           Print resolved config or write defaults
  rephrase upgrade [--check]       Check for and install the latest release
  rephrase version                 Print current version

Flags:
  --block ID        Target Rex block ID or Herdr pane ID (defaults to focused)
  --session ID      Target Rex session ID
  --host HOST       Terminal host override (rex|herdr, auto-detected by default)
  --agent ID        Override agent adapter (claude|codex|agy|omp|pi|opencode|generic)
  --mode MODE       Rewrite mode (balanced|concise|thorough|debug|plan)
  --draft TEXT      Explicit draft text instead of screen extraction
  --text TEXT       Text to inject (inject command)
  --submit          Press Enter after injecting (inject command)
  --no-clear        Do not send clear sequence before injecting
  --progress        Stream real progress status lines to stderr
  --progress-file P Write live JSON progress state to file P
  --live-progress   Update Herdr composer in place during streaming (uses clipboard)
  --force           Overwrite config/mode files, force upgrade, or replace drafts containing collapsed paste/image chips
  --check           Check for a newer release without installing (upgrade)
  --window-ms MS    Double-tap window in ms for 'tap' (default 400)
  --version, -v     Print current version
`);
}

function strFlag(flags: Record<string, string | boolean>, key: string): string | undefined {
  const val = flags[key];
  return typeof val === "string" ? val : undefined;
}

async function readStdin(): Promise<string> {
  return await new Response(Bun.stdin.stream()).text();
}

function detectHostId(hostFlag: string | undefined): HostId {
  if (hostFlag !== undefined) {
    if (hostFlag === "herdr" || hostFlag === "rex") return hostFlag;

    throw new Error(`Invalid --host value "${hostFlag}". Expected "rex" or "herdr".`);
  }

  if (
    process.env.HC_TERMINAL_ID ||
    process.env.HERDR_APP_HOME ||
    process.env.HERDR_ENV === "1" ||
    process.env.HERDR_PANE_ID
  ) {
    return "herdr";
  }

  return "rex";
}

function getHost(hostId: HostId): TerminalHost {
  return hostId === "herdr" ? herdrHost : rexHost;
}

function parseAgentFlag(raw: string | undefined): AgentId | undefined {
  if (raw === undefined) return undefined;

  if (isAgentId(raw)) return raw;

  throw new Error(
    `Invalid --agent value "${raw}". Expected one of: ${AGENT_ADAPTERS.map((a) => a.id).join(", ")}, generic.`,
  );
}

function writeTapStateAtomic(stateFile: string, lastTap: number): void {
  const tmpFile = `${stateFile}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmpFile, JSON.stringify({ lastTap }), "utf8");
  renameSync(tmpFile, stateFile);
}

async function captureAndExtract(
  host: TerminalHost,
  target: HostTarget,
  config: PluginConfig,
  agentFlag: AgentId | undefined,
  options?: { blockPasswordPrompt?: boolean },
) {
  const snapshot = await host.captureSnapshot(target);

  if (options?.blockPasswordPrompt && isPasswordPrompt(snapshot.inputMode)) {
    throw new Error("Refusing to read input from a no-echo (password/secret) terminal prompt.");
  }

  const extracted = extractDraft(snapshot, agentFlag, {
    contextLines: config.contextLines,
    maxContextChars: config.maxContextChars,
  });

  return { snapshot, extracted };
}

async function main(): Promise<void> {
  const { command, subcommand, flags } = parseArgs(process.argv.slice(2));

  if (flags.help || command === "help") {
    printHelp();
    return;
  }

  if (flags.version || command === "version") {
    console.log(VERSION);
    return;
  }

  if (command === "upgrade" || command === "update") {
    const result = await upgradeSelf({
      checkOnly: Boolean(flags.check),
      force: Boolean(flags.force),
    });
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  if (command === "setup" || command === "wizard") {
    await runSetupWizard();
    return;
  }

  if (command === "install") {
    const result = installRexPlugin();
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  if (command === "adapters") {
    console.log(
      JSON.stringify(
        AGENT_ADAPTERS.map((a) => ({ id: a.id, displayName: a.displayName })),
        null,
        2,
      ),
    );
    return;
  }

  if (command === "modes") {
    if (subcommand === "init") {
      const result = initDefaultModeFiles({ force: Boolean(flags.force) });
      console.log(JSON.stringify(result, null, 2));
      return;
    }

    console.log(JSON.stringify({ dir: getModesDir(), modes: listModes() }, null, 2));
    return;
  }

  if (command === "config") {
    if (subcommand === "init") {
      const result = writeDefaultConfig(Boolean(flags.force));
      console.log(JSON.stringify(result, null, 2));
      return;
    }

    printConfigSummary(loadConfig());
    return;
  }

  const blockId = strFlag(flags, "block");
  const sessionId = strFlag(flags, "session");
  const hostId = detectHostId(strFlag(flags, "host"));
  const host = getHost(hostId);
  const agentFlag = parseAgentFlag(strFlag(flags, "agent"));
  const modeFlag = strFlag(flags, "mode") as RewriteMode | undefined;
  const target = { blockId, sessionId };

  if (command === "tap") {
    const windowMs = Number(strFlag(flags, "window-ms") || "400");
    const stateDir = join(tmpdir(), "rephrase");
    const safeKey = `${hostId}-${blockId || "focused"}`.replace(/[^a-zA-Z0-9_-]/g, "_");
    const stateFile = join(stateDir, `tap-${safeKey}.json`);
    mkdirSync(stateDir, { recursive: true });

    const now = Date.now();
    let lastTap = 0;

    if (existsSync(stateFile)) {
      try {
        const parsed = JSON.parse(readFileSync(stateFile, "utf8")) as { lastTap?: number };

        if (typeof parsed.lastTap === "number") lastTap = parsed.lastTap;
      } catch {
        lastTap = 0;
      }
    }

    if (now - lastTap <= windowMs) {
      writeTapStateAtomic(stateFile, 0);
      const runArgs = [process.execPath];
      const entry = process.argv[1];

      if (entry && entry.endsWith(".ts")) runArgs.push("run", entry);

      runArgs.push("run", "--host", hostId);

      if (blockId) runArgs.push("--block", blockId);

      if (sessionId) runArgs.push("--session", sessionId);

      if (agentFlag) runArgs.push("--agent", agentFlag);

      if (modeFlag) runArgs.push("--mode", modeFlag);

      if (flags["no-clear"]) runArgs.push("--no-clear");

      if (flags.force) runArgs.push("--force");

      if (flags.submit) runArgs.push("--submit");

      const child = Bun.spawn(runArgs, {
        stdin: "ignore",
        stdout: "ignore",
        stderr: "ignore",
        detached: true,
      });
      child.unref();
      console.log(JSON.stringify({ triggered: true, deltaMs: now - lastTap }));
      return;
    }

    writeTapStateAtomic(stateFile, now);
    console.log(JSON.stringify({ triggered: false }));
    return;
  }

  if (command === "paste-record") {
    const paneId = blockId || process.env.HC_TERMINAL_ID || (await host.captureSnapshot(target)).blockId || "default";
    const entry = await recordClipboardPaste(paneId);
    console.log(
      JSON.stringify(
        entry
          ? {
              recorded: true,
              blockId: paneId,
              id: entry.id,
              kind: entry.kind,
              ...(entry.kind === "text"
                ? { lineCount: entry.lineCount, charCount: entry.charCount }
                : { imagePath: entry.imagePath }),
            }
          : { recorded: false, blockId: paneId },
        null,
        2,
      ),
    );
    return;
  }

  if (command === "run") {
    const config = loadConfig();
    const { snapshot, extracted } = await captureAndExtract(host, target, config, agentFlag, {
      blockPasswordPrompt: true,
    });
    const agent: AgentId = agentFlag ?? extracted.agent;
    const draft = strFlag(flags, "draft") ?? extracted.draft;

    if (!draft.trim()) {
      throw new Error("No draft prompt detected.");
    }

    const collapsedChips = extractCollapsedChips(draft);
    const cacheId = snapshot.blockId || blockId || "default";
    const resolvedChips =
      collapsedChips.length > 0
        ? resolveCollapsedChips(draft, loadPasteHistory(cacheId))
        : { textChips: [], imageChips: [], unresolvedChips: [] };

    if (resolvedChips.unresolvedChips.length > 0 && !flags.force && !flags["no-clear"]) {
      throw new Error(formatCollapsedChipsGuardError(resolvedChips.unresolvedChips));
    }

    const restoreDraft =
      resolvedChips.textChips.length > 0 || resolvedChips.imageChips.length > 0
        ? stripDeadImageChips(
            hydrateCollapsedTextChips(draft, resolvedChips.textChips),
            resolvedChips.imageChips,
          )
        : draft;
    const reattachImagePaths = resolvedChips.imageChips.map((img) => img.imagePath);

    const liveComposerProgress = Boolean(flags["live-progress"] || config.llm.liveComposerProgress);
    const indicator = await host.startLoadingIndicator({
      snapshot,
      agent,
      originalDraft: restoreDraft,
      reattachImagePaths,
      liveUpdates: liveComposerProgress,
    });
    const progressFile =
      strFlag(flags, "progress-file") || process.env.REPHRASE_PROGRESS_FILE?.trim() || undefined;
    const progressReporter = createProgressReporter({
      writeStderr: Boolean(flags.progress || process.env.REPHRASE_PROGRESS_STDERR === "1"),
      progressFile,
      onDisplayText: async (text) => {
        if (host.id === "rex" || liveComposerProgress) {
          await indicator.update?.(text);
        }
      },
      minDisplayIntervalMs: host.id === "rex" ? 250 : liveComposerProgress ? 900 : 200,
    });

    try {
      const rewritten = await rewritePrompt(
        {
          draft,
          context: extracted.context,
          agent,
          pwd: snapshot.pwd,
          mode: modeFlag,
          expandedMaterials: resolvedChips.textChips.map((chip) => ({
            token: chip.token,
            text: chip.text,
          })),
        },
        config,
        {
          onProgress: (event) => progressReporter.emit(event),
        },
      );

      let finalText = rewritten.improved;

      if (resolvedChips.textChips.length > 0) {
        finalText = hydrateCollapsedTextChips(finalText, resolvedChips.textChips);
      }

      if (resolvedChips.imageChips.length > 0) {
        finalText = stripDeadImageChips(finalText, resolvedChips.imageChips);
      }

      const injected = await host.writeText({
        snapshot,
        text: finalText,
        agent,
        clear: !flags["no-clear"],
        reattachImagePaths,
        submit: Boolean(flags.submit),
      });

      appendTextPaste(cacheId, finalText);

      progressReporter.finish("success");
      await indicator.stop("success");
      console.log(
        JSON.stringify(
          {
            host: host.id,
            ...rewritten,
            hydratedTextChips: resolvedChips.textChips.map((c) => c.token),
            reattachedImages: reattachImagePaths,
            ...injected,
          },
          null,
          2,
        ),
      );
      return;
    } catch (err) {
      progressReporter.finish("error", err instanceof Error ? err.message : String(err));
      await indicator.stop("error");
      throw err;
    }
  }

  if (command === "inspect") {
    const config = loadConfig();
    const { snapshot, extracted } = await captureAndExtract(host, target, config, agentFlag);
    console.log(
      JSON.stringify(
        {
          host: host.id,
          sessionId: snapshot.sessionId,
          blockId: snapshot.blockId,
          pwd: snapshot.pwd,
          title: snapshot.title,
          programStatus: snapshot.programStatus,
          echo: snapshot.inputMode?.echo ?? true,
          collapsedChips: extractCollapsedChips(extracted.draft),
          ...extracted,
        },
        null,
        2,
      ),
    );
    return;
  }

  if (command === "rewrite") {
    const config = loadConfig();
    const raw = (await readStdin()).trim();

    if (!raw) throw new Error("Expected draft text or JSON on stdin.");

    let request: {
      draft: string;
      context?: string;
      agent?: AgentId;
      pwd?: string;
      mode?: RewriteMode;
    };

    if (raw.startsWith("{")) {
      request = JSON.parse(raw);
    } else {
      request = { draft: raw };
    }

    const progressFile =
      strFlag(flags, "progress-file") || process.env.REPHRASE_PROGRESS_FILE?.trim() || undefined;
    const progressReporter = createProgressReporter({
      writeStderr: Boolean(flags.progress || process.env.REPHRASE_PROGRESS_STDERR === "1"),
      progressFile,
    });

    try {
      const result = await rewritePrompt(
        {
          ...request,
          agent: agentFlag ?? request.agent,
          mode: modeFlag ?? request.mode,
        },
        config,
        {
          onProgress: (event) => progressReporter.emit(event),
        },
      );
      progressReporter.finish("success");
      console.log(JSON.stringify(result, null, 2));
      return;
    } catch (err) {
      progressReporter.finish("error", err instanceof Error ? err.message : String(err));
      throw err;
    }
  }

  if (command === "improve") {
    const config = loadConfig();
    const explicitDraft = strFlag(flags, "draft");
    let context = "";
    let pwd: string | undefined;
    let agent: AgentId = agentFlag ?? "generic";
    let draft = explicitDraft ?? "";

    if (!explicitDraft || !agentFlag) {
      const { snapshot, extracted } = await captureAndExtract(host, target, config, agentFlag, {
        blockPasswordPrompt: true,
      });
      agent = agentFlag ?? extracted.agent;
      context = extracted.context;
      pwd = snapshot.pwd;

      if (!explicitDraft) draft = extracted.draft;
    }

    if (!draft.trim()) {
      throw new Error("No draft prompt detected. Pass --draft TEXT or type a prompt first.");
    }

    const progressFile =
      strFlag(flags, "progress-file") || process.env.REPHRASE_PROGRESS_FILE?.trim() || undefined;
    const progressReporter = createProgressReporter({
      writeStderr: Boolean(flags.progress || process.env.REPHRASE_PROGRESS_STDERR === "1"),
      progressFile,
    });

    try {
      const result = await rewritePrompt(
        {
          draft,
          context,
          agent,
          pwd,
          mode: modeFlag,
        },
        config,
        {
          onProgress: (event) => progressReporter.emit(event),
        },
      );
      progressReporter.finish("success");
      console.log(JSON.stringify(result, null, 2));
      return;
    } catch (err) {
      progressReporter.finish("error", err instanceof Error ? err.message : String(err));
      throw err;
    }
  }

  if (command === "inject") {
    const text = strFlag(flags, "text") ?? (await readStdin());

    if (!text.trim()) throw new Error("No text provided to inject.");

    const snapshot = await host.captureSnapshot(target);
    const result = await host.writeText({
      snapshot,
      text,
      agent: agentFlag ?? "generic",
      clear: !flags["no-clear"],
      submit: Boolean(flags.submit),
    });
    console.log(JSON.stringify({ host: host.id, ...result }, null, 2));
    return;
  }

  throw new Error(`Unknown command: ${command}. Run with --help for usage.`);
}

main().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err);
  console.error(JSON.stringify({ error: message }));
  process.exit(1);
});

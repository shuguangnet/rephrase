import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { PluginConfig, RewriteProgressEvent, RewriteProgressStage } from "./types.ts";

export function isTrustedSummaryEndpoint(config: PluginConfig): boolean {
  if (config.llm.provider !== "openai") return false;

  if (/deepseek/i.test(config.llm.model)) return false;

  const rawUrl = config.llm.baseUrl?.trim();

  if (!rawUrl) return true;

  try {
    const parsed = new URL(rawUrl);
    return parsed.hostname === "api.openai.com";
  } catch {
    return false;
  }
}

export function shouldDisplayReasoningSummary(
  config: PluginConfig,
  summaryText?: string,
): boolean {
  const mode = config.llm.reasoningSummary ?? "auto";

  if (mode === "off") return false;

  if (mode === "show") return true;

  if (isTrustedSummaryEndpoint(config)) return true;

  // On custom OpenAI-compatible gateways, DeepSeek wraps raw reasoning_content into summary_text.
  // Only show summary text automatically on non-DeepSeek OpenAI-protocol models when it clearly
  // matches OpenAI's condensed bold-heading summary format (e.g. "**Summarizing steps**").
  if (config.llm.provider !== "openai" || /deepseek/i.test(config.llm.model)) {
    return false;
  }

  return Boolean(summaryText && /^\s*\*\*[^*\n]{2,120}\*\*/.test(summaryText));
}

export function sanitizeSummarySnippet(raw: string, maxChars = 72): string {
  const cleaned = raw
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  if (!cleaned) return "";

  if (cleaned.length <= maxChars) return cleaned;

  return `…${cleaned.slice(cleaned.length - (maxChars - 1)).trimStart()}`;
}

export function formatProgressText(event: RewriteProgressEvent): string {
  const sec = (Math.max(0, event.elapsedMs) / 1000).toFixed(1);

  if (event.stage === "connecting") {
    return `⏳ Improving... [connecting · ${event.model}]`;
  }

  if (event.stage === "reasoning") {
    if (event.summaryText) {
      return `⏳ Improving... [reasoning · ${sec}s · ${event.summaryText}]`;
    }

    return `⏳ Improving... [reasoning · ${sec}s · ${event.reasoningChars} chars]`;
  }

  if (event.stage === "generating") {
    return `⏳ Improving... [generating · ${sec}s · ${event.outputChars} chars]`;
  }

  return `⏳ Improving... [finalizing · ${sec}s]`;
}

export function writeProgressFileAtomic(
  filePath: string,
  payload: RewriteProgressEvent & { text: string; done?: boolean; error?: string },
): void {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmpPath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
  renameSync(tmpPath, filePath);
}

export interface ProgressReporter {
  emit(event: RewriteProgressEvent): Promise<void>;
  finish(outcome: "success" | "error", errorMessage?: string): void;
  stages(): RewriteProgressStage[];
}

export function createProgressReporter(options: {
  writeStderr?: boolean;
  progressFile?: string;
  onDisplayText?: (text: string, event: RewriteProgressEvent) => Promise<void> | void;
  minDisplayIntervalMs?: number;
  now?: () => number;
}): ProgressReporter {
  const now = options.now ?? Date.now;
  const minInterval = options.minDisplayIntervalMs ?? 500;
  const seenStages: RewriteProgressStage[] = [];
  let lastStage: RewriteProgressStage | undefined;
  let lastDisplayAt = 0;
  let lastEvent: RewriteProgressEvent | undefined;

  return {
    async emit(event: RewriteProgressEvent) {
      const stageChanged = event.stage !== lastStage;

      if (stageChanged) {
        seenStages.push(event.stage);
        lastStage = event.stage;
      }

      const text = formatProgressText(event);
      lastEvent = event;

      const ts = now();
      const shouldThrottleUpdate = stageChanged || ts - lastDisplayAt >= minInterval;

      if (!shouldThrottleUpdate) return;

      lastDisplayAt = ts;

      if (options.writeStderr) {
        process.stderr.write(`${text}\n`);
      }

      if (options.progressFile) {
        try {
          writeProgressFileAtomic(options.progressFile, {
            ...event,
            text,
            done: false,
          });
        } catch {
          // progress reporting must never abort the rewrite
        }
      }

      if (options.onDisplayText) {
        try {
          await options.onDisplayText(text, event);
        } catch {
          // display failures must never abort the rewrite
        }
      }
    },

    finish(outcome: "success" | "error", errorMessage?: string) {
      if (!options.progressFile || !lastEvent) return;

      try {
        writeProgressFileAtomic(options.progressFile, {
          ...lastEvent,
          text:
            outcome === "success"
              ? `✅ Done [${(Math.max(0, lastEvent.elapsedMs) / 1000).toFixed(1)}s]`
              : `⚠️ Failed: ${errorMessage || "unknown error"}`,
          done: true,
          ...(errorMessage ? { error: errorMessage } : {}),
        });
      } catch {
        // ignore
      }
    },

    stages() {
      return [...seenStages];
    },
  };
}

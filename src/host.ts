import { debugLog } from "./log.ts";
import type { AgentId, TerminalInputModeResponse, TerminalSnapshot } from "./types.ts";

export type HostId = "rex" | "herdr";

export interface HostTarget {
  blockId?: string;
  sessionId?: string;
}

export interface HostWriteResult {
  blockId: string;
  bracketedPaste: boolean;
  bytesWritten: number;
}

export interface LoadingIndicator {
  update?(text: string): Promise<void>;
  stop(outcome?: "success" | "error"): Promise<void>;
}

export interface TerminalHost {
  readonly id: HostId;
  captureSnapshot(target?: HostTarget): Promise<TerminalSnapshot>;
  startLoadingIndicator(options: {
    snapshot: TerminalSnapshot;
    agent: AgentId;
    originalDraft: string;
    reattachImagePaths?: string[];
    liveUpdates?: boolean;
  }): Promise<LoadingIndicator>;
  writeText(options: {
    snapshot: TerminalSnapshot;
    text: string;
    agent: AgentId;
    clear?: boolean;
    reattachImagePaths?: string[];
    submit?: boolean;
  }): Promise<HostWriteResult>;
}

export const LOADING_INDICATOR_TEXT = "⏳ Improving...";

export function isPasswordPrompt(inputMode: TerminalInputModeResponse | null | undefined): boolean {
  return Boolean(inputMode && inputMode.echo === false && inputMode.canonical !== false);
}

export async function createLoadingIndicator(options: {
  scope: string;
  originalDraft: string;
  write: (text: string) => Promise<void>;
  update?: (text: string) => Promise<void>;
}): Promise<LoadingIndicator> {
  let stopped = false;

  try {
    await options.write(LOADING_INDICATOR_TEXT);
  } catch (err) {
    debugLog(options.scope, "Failed to display loading indicator", {
      error: err instanceof Error ? err.message : String(err),
    });
  }

  return {
    async update(text: string) {
      if (stopped || !options.update) return;

      try {
        await options.update(text);
      } catch (err) {
        debugLog(options.scope, "Failed to update loading indicator", {
          error: err instanceof Error ? err.message : String(err),
        });
      }
    },

    async stop(outcome?: "success" | "error") {
      if (stopped) return;

      stopped = true;

      if (outcome === "error") {
        try {
          await options.write(options.originalDraft);
        } catch (err) {
          debugLog(options.scope, "Failed to restore original draft after error", {
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }
    },
  };
}

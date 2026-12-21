import type {
  AgentAdapter,
  AgentId,
  ExtractOptions,
  ExtractionResult,
  TerminalSnapshot,
} from "../types.ts";
import { agyAdapter } from "./agy.ts";
import { claudeAdapter } from "./claude.ts";
import { codexAdapter } from "./codex.ts";
import { genericAdapter } from "./generic.ts";
import { ompAdapter } from "./omp.ts";
import { opencodeAdapter } from "./opencode.ts";
import { piAdapter } from "./pi.ts";

export const AGENT_ADAPTERS: readonly AgentAdapter[] = [
  claudeAdapter,
  codexAdapter,
  agyAdapter,
  ompAdapter,
  piAdapter,
  opencodeAdapter,
];

const ADAPTER_MAP = new Map<AgentId, AgentAdapter>([
  ["claude", claudeAdapter],
  ["codex", codexAdapter],
  ["agy", agyAdapter],
  ["omp", ompAdapter],
  ["pi", piAdapter],
  ["opencode", opencodeAdapter],
  ["generic", genericAdapter],
]);

export function isAgentId(value: string): value is AgentId {
  return ADAPTER_MAP.has(value as AgentId);
}

export function getAdapter(id: AgentId): AgentAdapter {
  return ADAPTER_MAP.get(id) ?? genericAdapter;
}

export function detectAgent(snapshot: TerminalSnapshot): {
  adapter: AgentAdapter;
  score: number;
} {
  let best: AgentAdapter = genericAdapter;
  let bestScore = genericAdapter.detect(snapshot);

  for (const adapter of AGENT_ADAPTERS) {
    const score = adapter.detect(snapshot);

    if (score > bestScore) {
      best = adapter;
      bestScore = score;
    }
  }

  if (bestScore < 0.35) {
    return { adapter: genericAdapter, score: 0.1 };
  }

  return { adapter: best, score: bestScore };
}

export function extractDraft(
  snapshot: TerminalSnapshot,
  explicitAgent?: AgentId,
  options?: ExtractOptions,
): ExtractionResult {
  const adapter = explicitAgent ? getAdapter(explicitAgent) : detectAgent(snapshot).adapter;
  const extracted = adapter.extract(snapshot, options);
  return {
    agent: adapter.id,
    ...extracted,
  };
}

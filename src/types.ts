export type AgentId = "claude" | "codex" | "agy" | "pi" | "omp" | "opencode" | "generic";

export type RewriteMode = "balanced" | "concise" | "thorough" | "debug" | "plan" | (string & {});

export type LlmProvider = "anthropic" | "openai" | "openai-compatible" | "command";

export type EffortLevel = "none" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

export type ServiceTier = "auto" | "default" | "flex" | "fast" | "priority";

export type ReasoningSummaryMode = "off" | "auto" | "show";

export type RewriteProgressStage = "connecting" | "reasoning" | "generating" | "finalizing";

export interface RewriteProgressEvent {
  stage: RewriteProgressStage;
  elapsedMs: number;
  model: string;
  reasoningChars: number;
  outputChars: number;
  summaryText?: string;
}

export interface ProcessInfo {
  pid: number;
  user_id?: number;
  name: string;
  argv0?: string;
  cwd?: string;
  invoked_path?: string;
  path?: string;
  script?: string;
}

export interface TerminalProcessResponse {
  shell?: ProcessInfo | null;
  foreground?: ProcessInfo | null;
  home?: string;
  last_exit?: { exit_code: number; error?: string } | null;
}

export interface TerminalMode {
  name: string;
  number: number;
  set: boolean;
  ansi?: boolean;
  default?: boolean;
}

export interface TerminalModesResponse {
  screen: string;
  modes: TerminalMode[] | null;
}

export interface TerminalInputModeResponse {
  echo: boolean;
  canonical: boolean;
  signals: boolean;
}

export interface TerminalSnapshot {
  sessionId?: string;
  blockId?: string;
  title?: string;
  pwd?: string;
  screenText: string;
  process?: TerminalProcessResponse | null;
  modes?: TerminalModesResponse | null;
  inputMode?: TerminalInputModeResponse | null;
  programStatus?: string | null;
}

export interface ExtractionResult {
  agent: AgentId;
  confidence: number;
  draft: string;
  context: string;
  reason: string;
}

export interface ClearSequence {
  bytes: string;
  description: string;
}

export interface ExtractOptions {
  contextLines?: number;
  maxContextChars?: number;
}

export interface AgentAdapter {
  readonly id: AgentId;
  readonly displayName: string;
  detect(snapshot: TerminalSnapshot): number;
  extract(snapshot: TerminalSnapshot, options?: ExtractOptions): Omit<ExtractionResult, "agent">;
  clearSequence(): ClearSequence;
}

export interface LlmConfig {
  provider: LlmProvider;
  model: string;
  effort: EffortLevel;
  apiKeyEnv: string;
  apiKey?: string;
  baseUrl?: string;
  command?: string[];
  maxTokens: number;
  temperature: number;
  timeoutMs: number;
  sendEffortParam?: boolean;
  serviceTier?: ServiceTier;
  fast?: boolean;
  reasoningSummary?: ReasoningSummaryMode;
  liveComposerProgress?: boolean;
}

export interface PluginConfig {
  llm: LlmConfig;
  defaultMode: RewriteMode;
  keybind?: string;
  contextLines: number;
  maxContextChars: number;
  includeProjectDocs?: boolean;
  projectDocFiles?: string[];
  maxProjectDocChars?: number;
}

export interface ExpandedPasteMaterial {
  token: string;
  text: string;
}

export interface RewriteRequest {
  draft: string;
  context?: string;
  agent?: AgentId;
  pwd?: string;
  mode?: RewriteMode;
  expandedMaterials?: ExpandedPasteMaterial[];
}

export interface RewriteResponse {
  original: string;
  improved: string;
  agent: AgentId;
  mode: RewriteMode;
  provider: LlmProvider;
  model: string;
  effort: EffortLevel;
  preservedTokens?: string[];
  restoredTokens?: string[];
  resolvedModel?: string;
  effortSent?: string;
  effortVia?: "controls" | "providerOptions" | "none";
  serviceTierSent?: string;
  serviceTierReturned?: string | null;
  streamingUsed?: boolean;
  reasoningSummaryDisplayed?: boolean;
  progressStages?: RewriteProgressStage[];
}

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type {
  EffortLevel,
  LlmProvider,
  PluginConfig,
  ReasoningSummaryMode,
  RewriteMode,
  ServiceTier,
} from "./types.ts";

export const DEFAULT_CONFIG: PluginConfig = {
  llm: {
    provider: "anthropic",
    model: "claude-haiku-4-5",
    effort: "low",
    apiKeyEnv: "ANTHROPIC_API_KEY",
    baseUrl: "https://api.anthropic.com",
    maxTokens: 1024,
    temperature: 0.2,
    timeoutMs: 60_000,
    sendEffortParam: false,
  },
  defaultMode: "balanced",
  keybind: "alt+space",
  contextLines: 30,
  maxContextChars: 4000,
  includeProjectDocs: true,
  projectDocFiles: ["AGENTS.md", "README.md"],
  maxProjectDocChars: 2500,
};

export const PROVIDER_DEFAULT_ENV: Record<LlmProvider, string> = {
  anthropic: "ANTHROPIC_API_KEY",
  openai: "OPENAI_API_KEY",
  "openai-compatible": "OPENAI_API_KEY",
  command: "",
};

export const PROVIDER_DEFAULT_URL: Record<LlmProvider, string> = {
  anthropic: "https://api.anthropic.com",
  openai: "https://api.openai.com/v1",
  "openai-compatible": "http://localhost:11434/v1",
  command: "",
};

const VALID_PROVIDERS = new Set<LlmProvider>([
  "anthropic",
  "openai",
  "openai-compatible",
  "command",
]);

const VALID_EFFORTS = new Set<EffortLevel>([
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
]);

const VALID_SERVICE_TIERS = new Set<ServiceTier>(["auto", "default", "flex", "fast", "priority"]);

const VALID_REASONING_SUMMARY_MODES = new Set<ReasoningSummaryMode>(["off", "auto", "show"]);

const SAFE_MODE_NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/;

const LITERAL_API_KEY_RE = /^(sk-|AIza|key-)/;

export function isSafeModeName(mode: string): boolean {
  return SAFE_MODE_NAME_RE.test(mode) && !mode.includes("..");
}

export function looksLikeLiteralApiKey(value: string): boolean {
  return LITERAL_API_KEY_RE.test(value);
}

function readEnv(primary: string, legacy: string): string | undefined {
  const value = process.env[primary]?.trim() || process.env[legacy]?.trim();
  return value || undefined;
}

export function getConfigPath(): string {
  const override = readEnv("REPHRASE_CONFIG", "PROMPTIMPROVE_CONFIG");

  if (override) return override;

  const xdg = process.env.XDG_CONFIG_HOME?.trim();
  const base = xdg || join(homedir(), ".config");
  const primary = join(base, "rephrase", "config.json");
  const legacy = join(base, "promptimprove", "config.json");

  if (!existsSync(primary) && existsSync(legacy)) return legacy;

  return primary;
}

function asPartialConfig(raw: unknown): Partial<PluginConfig> {
  if (!raw || typeof raw !== "object") return {};

  return raw as Partial<PluginConfig>;
}

export function loadConfig(): PluginConfig {
  const path = getConfigPath();
  let fileConfig: Partial<PluginConfig> = {};

  if (existsSync(path)) {
    const text = readFileSync(path, "utf8");

    try {
      fileConfig = asPartialConfig(JSON.parse(text));
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      throw new Error(`Invalid JSON in config file ${path}: ${message}`, { cause: err });
    }
  }

  const rawProvider =
    (readEnv("REPHRASE_PROVIDER", "PROMPTIMPROVE_PROVIDER") as LlmProvider | undefined) ??
    fileConfig.llm?.provider ??
    DEFAULT_CONFIG.llm.provider;

  const provider: LlmProvider = VALID_PROVIDERS.has(rawProvider)
    ? rawProvider
    : DEFAULT_CONFIG.llm.provider;

  const rawEffort =
    (readEnv("REPHRASE_EFFORT", "PROMPTIMPROVE_EFFORT") as EffortLevel | undefined) ??
    fileConfig.llm?.effort ??
    DEFAULT_CONFIG.llm.effort;

  const effort: EffortLevel = VALID_EFFORTS.has(rawEffort) ? rawEffort : DEFAULT_CONFIG.llm.effort;

  const rawMode =
    (readEnv("REPHRASE_MODE", "PROMPTIMPROVE_MODE") as RewriteMode | undefined) ??
    fileConfig.defaultMode ??
    DEFAULT_CONFIG.defaultMode;

  const defaultMode: RewriteMode =
    typeof rawMode === "string" && isSafeModeName(rawMode) ? rawMode : DEFAULT_CONFIG.defaultMode;

  const model =
    readEnv("REPHRASE_MODEL", "PROMPTIMPROVE_MODEL") ||
    fileConfig.llm?.model ||
    DEFAULT_CONFIG.llm.model;

  const apiKeyEnv =
    readEnv("REPHRASE_API_KEY_ENV", "PROMPTIMPROVE_API_KEY_ENV") ||
    fileConfig.llm?.apiKeyEnv ||
    PROVIDER_DEFAULT_ENV[provider];

  const baseUrl =
    readEnv("REPHRASE_BASE_URL", "PROMPTIMPROVE_BASE_URL") ||
    fileConfig.llm?.baseUrl ||
    PROVIDER_DEFAULT_URL[provider];

  const rawServiceTier = (
    process.env.REPHRASE_SERVICE_TIER?.trim() || fileConfig.llm?.serviceTier
  ) as ServiceTier | undefined;

  const serviceTier: ServiceTier | undefined =
    rawServiceTier && VALID_SERVICE_TIERS.has(rawServiceTier) ? rawServiceTier : undefined;

  const envFast = process.env.REPHRASE_FAST?.trim().toLowerCase();
  const fast: boolean | undefined =
    envFast === "1" || envFast === "true" || envFast === "yes"
      ? true
      : envFast === "0" || envFast === "false" || envFast === "no"
        ? false
        : fileConfig.llm?.fast;

  const rawReasoningSummary = (
    process.env.REPHRASE_REASONING_SUMMARY?.trim() || fileConfig.llm?.reasoningSummary
  ) as ReasoningSummaryMode | undefined;

  const reasoningSummary: ReasoningSummaryMode =
    rawReasoningSummary && VALID_REASONING_SUMMARY_MODES.has(rawReasoningSummary)
      ? rawReasoningSummary
      : "auto";

  const liveComposerProgress = fileConfig.llm?.liveComposerProgress ?? false;

  const keybind =
    process.env.REPHRASE_KEYBIND?.trim() ?? fileConfig.keybind?.trim() ?? DEFAULT_CONFIG.keybind;

  return {
    llm: {
      provider,
      model,
      effort,
      apiKeyEnv,
      apiKey: fileConfig.llm?.apiKey,
      baseUrl,
      command: fileConfig.llm?.command,
      maxTokens: fileConfig.llm?.maxTokens ?? DEFAULT_CONFIG.llm.maxTokens,
      temperature: fileConfig.llm?.temperature ?? DEFAULT_CONFIG.llm.temperature,
      timeoutMs: fileConfig.llm?.timeoutMs ?? DEFAULT_CONFIG.llm.timeoutMs,
      sendEffortParam: fileConfig.llm?.sendEffortParam ?? DEFAULT_CONFIG.llm.sendEffortParam,
      ...(serviceTier ? { serviceTier } : {}),
      ...(fast !== undefined ? { fast } : {}),
      reasoningSummary,
      ...(liveComposerProgress ? { liveComposerProgress } : {}),
    },
    defaultMode,
    keybind,
    contextLines: fileConfig.contextLines ?? DEFAULT_CONFIG.contextLines,
    maxContextChars: fileConfig.maxContextChars ?? DEFAULT_CONFIG.maxContextChars,
    includeProjectDocs: fileConfig.includeProjectDocs ?? DEFAULT_CONFIG.includeProjectDocs,
    projectDocFiles: fileConfig.projectDocFiles ?? DEFAULT_CONFIG.projectDocFiles,
    maxProjectDocChars: fileConfig.maxProjectDocChars ?? DEFAULT_CONFIG.maxProjectDocChars,
  };
}

export function saveConfig(config: PluginConfig): string {
  const path = getConfigPath();
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(config, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  return path;
}

export function writeDefaultConfig(force = false): { path: string; created: boolean } {
  const path = getConfigPath();

  if (existsSync(path) && !force) {
    return { path, created: false };
  }

  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(DEFAULT_CONFIG, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  return { path, created: true };
}

export function resolveApiKey(config: PluginConfig): string | undefined {
  if (config.llm.provider === "command") return undefined;

  const direct = config.llm.apiKey?.trim();

  if (direct) return direct;

  const envName = config.llm.apiKeyEnv?.trim();

  if (!envName) return undefined;

  const fromEnv = process.env[envName]?.trim();

  if (fromEnv) return fromEnv;

  if (looksLikeLiteralApiKey(envName)) return envName;

  return undefined;
}

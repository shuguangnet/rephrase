import {
  cancel,
  confirm,
  intro,
  isCancel,
  log,
  note,
  outro,
  password,
  select,
  spinner,
  text,
} from "@clack/prompts";
import {
  DEFAULT_CONFIG,
  PROVIDER_DEFAULT_ENV,
  PROVIDER_DEFAULT_URL,
  getConfigPath,
  loadConfig,
  looksLikeLiteralApiKey,
  resolveApiKey,
  saveConfig,
} from "./config.ts";
import { installRexPlugin } from "./install.ts";
import { initDefaultModeFiles, listModes } from "./modes.ts";
import type { EffortLevel, LlmProvider, PluginConfig, RewriteMode } from "./types.ts";

function abortIfCancelled<T>(value: T | symbol): Exclude<T, symbol> {
  if (isCancel(value)) {
    cancel("Setup cancelled.");
    process.exit(0);
  }

  return value as Exclude<T, symbol>;
}

const MODE_HINTS: Record<string, string> = {
  balanced: "clear & compact structure",
  concise: "tight bullets, minimal tokens",
  thorough: "edge cases & verification",
  debug: "root-cause debugging frame",
  plan: "step-by-step plan before editing",
};

const MODEL_SUGGESTIONS: Record<
  Exclude<LlmProvider, "command">,
  Array<{ value: string; label: string; hint?: string }>
> = {
  anthropic: [
    { value: "claude-haiku-4-5", label: "claude-haiku-4-5", hint: "default · fast & low cost" },
    { value: "claude-haiku-5-5", label: "claude-haiku-5-5", hint: "newer Haiku with effort" },
    { value: "claude-sonnet-4-6", label: "claude-sonnet-4-6", hint: "stronger rewrites" },
  ],
  openai: [
    { value: "gpt-5-mini", label: "gpt-5-mini", hint: "fast & low cost" },
    { value: "gpt-4.1-mini", label: "gpt-4.1-mini", hint: "fast non-reasoning" },
    { value: "gpt-5", label: "gpt-5", hint: "higher quality" },
  ],
  "openai-compatible": [
    { value: "qwen2.5-coder:7b", label: "qwen2.5-coder:7b", hint: "Ollama example" },
    { value: "llama3.1:8b", label: "llama3.1:8b", hint: "Ollama example" },
  ],
};

export async function runSetupWizard(): Promise<void> {
  if (!process.stdin.isTTY) {
    throw new Error(
      "Interactive wizard requires a TTY terminal. Use `rephrase config init` in non-interactive environments.",
    );
  }

  let current: PluginConfig = DEFAULT_CONFIG;

  try {
    current = loadConfig();
  } catch {
    current = DEFAULT_CONFIG;
  }

  intro("rephrase — Rex Prompt Improver Setup");

  const provider = abortIfCancelled(
    await select<LlmProvider>({
      message: "Choose LLM provider",
      initialValue: current.llm.provider,
      options: [
        {
          value: "anthropic",
          label: "Anthropic",
          hint: "@anvia/anthropic · Haiku low default",
        },
        {
          value: "openai",
          label: "OpenAI",
          hint: "@anvia/openai · GPT models",
        },
        {
          value: "openai-compatible",
          label: "OpenAI-compatible",
          hint: "Ollama, OpenRouter, Groq, LM Studio",
        },
        {
          value: "command",
          label: "Custom local command",
          hint: "Pipe prompt to any CLI tool",
        },
      ],
    }),
  );

  let model = current.llm.model;
  let baseUrl = PROVIDER_DEFAULT_URL[provider];
  let apiKeyEnv = PROVIDER_DEFAULT_ENV[provider];
  let apiKey: string | undefined;
  let command: string[] | undefined;

  if (provider === "command") {
    const cmdRaw = abortIfCancelled(
      await text({
        message: "Command to execute (reads prompt on stdin)",
        initialValue: current.llm.command?.join(" ") || "claude -p",
      }),
    );
    command = cmdRaw.trim().split(/\s+/).filter(Boolean);
    model = command[0] || "custom";
    apiKeyEnv = "";
    baseUrl = "";
  } else {
    const suggestions = MODEL_SUGGESTIONS[provider];
    const hasCurrentModel = suggestions.some((item) => item.value === current.llm.model);
    const modelChoice = abortIfCancelled(
      await select<string>({
        message: "Choose model",
        initialValue: hasCurrentModel ? current.llm.model : suggestions[0]!.value,
        options: [...suggestions, { value: "__custom__", label: "Custom model ID" }],
      }),
    );

    if (modelChoice === "__custom__") {
      model = abortIfCancelled(
        await text({
          message: "Enter model ID",
          initialValue: current.llm.model || suggestions[0]!.value,
        }),
      ).trim();
    } else {
      model = modelChoice;
    }

    baseUrl = abortIfCancelled(
      await text({
        message: "Base URL",
        initialValue:
          provider === current.llm.provider && current.llm.baseUrl
            ? current.llm.baseUrl
            : PROVIDER_DEFAULT_URL[provider],
      }),
    ).trim();

    const authMode = abortIfCancelled(
      await select<"env" | "direct">({
        message: "How should rephrase read your API key?",
        initialValue: current.llm.apiKey ? "direct" : "env",
        options: [
          {
            value: "env",
            label: "Environment variable (recommended)",
            hint: PROVIDER_DEFAULT_ENV[provider],
          },
          {
            value: "direct",
            label: "Paste API key directly (masked)",
            hint: "stored locally in config.json",
          },
        ],
      }),
    );

    if (authMode === "env") {
      const fallbackEnv = PROVIDER_DEFAULT_ENV[provider];
      const currentEnvIsLiteral =
        Boolean(current.llm.apiKeyEnv) && looksLikeLiteralApiKey(current.llm.apiKeyEnv);
      apiKeyEnv = abortIfCancelled(
        await text({
          message: "Environment variable name",
          initialValue:
            provider === current.llm.provider && current.llm.apiKeyEnv && !currentEnvIsLiteral
              ? current.llm.apiKeyEnv
              : fallbackEnv,
        }),
      ).trim();
      apiKey = undefined;
    } else {
      const enteredKey = abortIfCancelled(
        await password({
          message: "Paste your API key",
          mask: "•",
        }),
      ).trim();
      apiKey = enteredKey || current.llm.apiKey;
      apiKeyEnv = PROVIDER_DEFAULT_ENV[provider];
    }
  }

  const effort = abortIfCancelled(
    await select<EffortLevel>({
      message: "Choose reasoning effort",
      initialValue: current.llm.effort,
      options: [
        { value: "low", label: "low", hint: "default · fastest & lowest cost" },
        { value: "medium", label: "medium" },
        { value: "high", label: "high" },
        { value: "xhigh", label: "xhigh" },
        { value: "max", label: "max" },
      ],
    }),
  );

  const availableModes = listModes();
  const modeOptions = availableModes.map((entry) => ({
    value: entry.name,
    label: entry.name,
    hint: entry.source === "file" ? "custom mode file" : MODE_HINTS[entry.name],
  }));

  const defaultMode = abortIfCancelled(
    await select<RewriteMode>({
      message: "Choose default rewrite mode",
      initialValue: availableModes.some((entry) => entry.name === current.defaultMode)
        ? current.defaultMode
        : "balanced",
      options: modeOptions,
    }),
  );

  const includeProjectDocs = abortIfCancelled(
    await confirm({
      message: "Auto-include AGENTS.md and README.md from the repo? (optional, recommended)",
      initialValue: current.includeProjectDocs !== false,
    }),
  );

  const keybind = abortIfCancelled(
    await text({
      message: 'Rex shortcut keybind (e.g. "alt+space", "ctrl+shift+r", or "none" to disable)',
      initialValue: current.keybind ?? DEFAULT_CONFIG.keybind ?? "alt+space",
    }),
  ).trim();

  const shouldInstallRex = abortIfCancelled(
    await confirm({
      message: "Register plugin in ~/.config/rex/init.lua?",
      initialValue: true,
    }),
  );

  const config: PluginConfig = {
    llm: {
      provider,
      model,
      effort,
      apiKeyEnv,
      apiKey,
      baseUrl: baseUrl || undefined,
      command,
      maxTokens: current.llm.maxTokens ?? DEFAULT_CONFIG.llm.maxTokens,
      temperature: current.llm.temperature ?? DEFAULT_CONFIG.llm.temperature,
      timeoutMs: current.llm.timeoutMs ?? DEFAULT_CONFIG.llm.timeoutMs,
      sendEffortParam: current.llm.sendEffortParam ?? false,
    },
    defaultMode,
    keybind,
    contextLines: current.contextLines ?? DEFAULT_CONFIG.contextLines,
    maxContextChars: current.maxContextChars ?? DEFAULT_CONFIG.maxContextChars,
    includeProjectDocs,
    projectDocFiles: current.projectDocFiles ?? DEFAULT_CONFIG.projectDocFiles,
    maxProjectDocChars: current.maxProjectDocChars ?? DEFAULT_CONFIG.maxProjectDocChars,
  };

  const s = spinner();
  s.start("Saving configuration...");
  const configPath = saveConfig(config);
  const modeFiles = initDefaultModeFiles();
  let rexMessage = "Skipped Rex registration.";

  if (shouldInstallRex) {
    const result = installRexPlugin();
    rexMessage = result.added
      ? `Registered in ${result.initPath}`
      : `Already registered in ${result.initPath}`;
  }

  s.stop("Configuration saved.");

  if (provider !== "command" && !resolveApiKey(config)) {
    log.warn(`${apiKeyEnv || "API key"} is not currently set in your environment.`);
  }

  const docFilesLabel =
    config.projectDocFiles && config.projectDocFiles.length > 0
      ? config.projectDocFiles.join(", ")
      : "enabled";

  const keybindLabel =
    !keybind || keybind.toLowerCase() === "none" ? "disabled (manual binding)" : keybind;

  note(
    [
      `Config:   ${configPath}`,
      `Modes:    ${modeFiles.dir}`,
      `Provider: ${provider} (${model}, effort: ${effort})`,
      `Mode:     ${defaultMode}`,
      `Docs:     ${includeProjectDocs ? docFilesLabel : "disabled"}`,
      `Rex:      ${rexMessage}`,
      `Keybind:  ${keybindLabel}`,
    ].join("\n"),
    "Summary",
  );

  outro("Run: rex config check && rex config reload");
}

export function printConfigSummary(config = loadConfig()): void {
  const apiKeyPresent = Boolean(resolveApiKey(config));
  const redactedEnv =
    config.llm.apiKeyEnv && looksLikeLiteralApiKey(config.llm.apiKeyEnv)
      ? "[REDACTED_LITERAL_KEY]"
      : config.llm.apiKeyEnv;
  console.log(
    JSON.stringify(
      {
        configPath: getConfigPath(),
        ...config,
        llm: {
          ...config.llm,
          apiKey: config.llm.apiKey ? "[REDACTED]" : undefined,
          apiKeyEnv: redactedEnv,
        },
        apiKeyPresent: config.llm.provider === "command" ? null : apiKeyPresent,
      },
      null,
      2,
    ),
  );
}

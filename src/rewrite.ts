import { createAnthropic } from "@anvia/anthropic";
import { createOpenAI, createOpenAICompatible } from "@anvia/openai";
import { generateCompletion, type CompletionModel } from "@anvia/core/completion";
import { resolveApiKey } from "./config.ts";
import { loadModePrompt } from "./modes.ts";
import { runProcess } from "./process.ts";
import { loadProjectDocs } from "./project-context.ts";
import { ensurePreservedTokens, extractPreservedTokens } from "./tokens.ts";
import type {
  AgentId,
  PluginConfig,
  RewriteMode,
  RewriteRequest,
  RewriteResponse,
} from "./types.ts";

export function buildSystemPrompt(mode: RewriteMode, agent: AgentId): string {
  const loaded = loadModePrompt(mode);
  const modeInstruction = loaded.content.replaceAll("{{agent}}", agent);

  return [
    "You are an expert prompt engineer rewriting rough terminal developer input into a clear, structured prompt for a coding agent.",
    `Target coding agent: ${agent}.`,
    modeInstruction,
    "Rules:",
    "- Preserve every literal file path, symbol name, CLI command, error message, branch name, and URL verbatim.",
    "- Preserve every @mention token (e.g. @src/app.ts, @dir/) and every pasted file/image/text chip (e.g. [Image #1], [Pasted text #1 +12 lines], [File ...]) and any leading /command verbatim.",
    "- If expanded content for collapsed paste chips is provided below, read those full materials to craft an accurate, context-aware prompt, and keep each chip token verbatim as a slot placeholder (do NOT copy, summarize away, or drop the chip token — the full original text will be re-inserted in place of each chip automatically).",
    "- Do NOT invent facts, file paths, or requirements that are not supported by the draft or terminal context.",
    "- Output ONLY the rewritten prompt text with no preamble, markdown code fence wrapper, or commentary.",
    "- Keep sections compact using plain markdown headings or bold labels only when helpful (e.g. Goal, Context, Constraints, Done When).",
  ].join("\n");
}

export function buildUserPrompt(request: RewriteRequest, projectDocsFormatted?: string): string {
  const parts: string[] = [];

  if (request.pwd) {
    parts.push(`Working directory: ${request.pwd}`);
  }

  if (projectDocsFormatted?.trim()) {
    parts.push(`Project docs:\n${projectDocsFormatted.trim()}`);
  }

  if (request.context?.trim()) {
    parts.push(`Recent terminal context:\n${request.context.trim()}`);
  }

  const preserved = extractPreservedTokens(request.draft);

  if (preserved.length > 0) {
    parts.push(`Tokens to preserve verbatim:\n${preserved.join(" ")}`);
  }

  if (request.expandedMaterials && request.expandedMaterials.length > 0) {
    const maxPerItem = 6000;
    const maxTotal = 12000;
    let used = 0;
    const blocks: string[] = [];

    for (const item of request.expandedMaterials) {
      if (used >= maxTotal) break;

      const budget = Math.min(maxPerItem, maxTotal - used);
      const snippet =
        item.text.length > budget
          ? `${item.text.slice(0, budget)}\n... [truncated for rewrite context; full original will be re-inserted]`
          : item.text;
      used += snippet.length;
      blocks.push(`--- ${item.token} ---\n${snippet}`);
    }

    if (blocks.length > 0) {
      parts.push(
        `Expanded content behind collapsed paste chips (use for full context, keep each chip token verbatim in your rewritten prompt):\n${blocks.join("\n\n")}`,
      );
    }
  }

  parts.push(`User draft prompt:\n${request.draft.trim()}`);
  parts.push("Rewrite the user draft prompt into a structured prompt.");

  return parts.join("\n\n");
}

function createModelFromConfig(config: PluginConfig): CompletionModel {
  const { provider, model, baseUrl } = config.llm;
  const apiKey = resolveApiKey(config);

  if (provider === "anthropic") {
    if (!apiKey) {
      throw new Error(
        `Missing API key. Set ${config.llm.apiKeyEnv || "ANTHROPIC_API_KEY"} in your environment.`,
      );
    }

    const anthropic = createAnthropic({
      apiKey,
      baseUrl: baseUrl || undefined,
    });
    return anthropic(model) as CompletionModel;
  }

  if (provider === "openai") {
    if (!apiKey) {
      throw new Error(
        `Missing API key. Set ${config.llm.apiKeyEnv || "OPENAI_API_KEY"} in your environment.`,
      );
    }

    const openai = createOpenAI({
      apiKey,
      baseUrl: baseUrl || undefined,
    });
    return openai(model) as CompletionModel;
  }

  if (provider === "openai-compatible") {
    const compat = createOpenAICompatible({
      name: "openai-compatible",
      apiKey: apiKey || "local",
      baseUrl: baseUrl || "http://localhost:11434/v1",
    });
    return compat(model) as CompletionModel;
  }

  throw new Error(`Unsupported Anvia provider: ${provider}`);
}

function supportsReasoningEffort(model: CompletionModel): boolean {
  const controls = model.controls as Record<string, unknown> | undefined;
  return Boolean(controls && "reasoningEffort" in controls);
}

async function runCustomCommand(
  command: string[],
  systemPrompt: string,
  userPrompt: string,
  timeoutMs: number,
): Promise<string> {
  if (command.length === 0) {
    throw new Error("llm.command must be a non-empty array when provider is 'command'.");
  }

  const stdout = await runProcess(command, {
    stdinText: `${systemPrompt}\n\n${userPrompt}`,
    timeoutMs,
  });

  return stdout.trim();
}

export async function rewritePrompt(
  request: RewriteRequest,
  config: PluginConfig,
): Promise<RewriteResponse> {
  const draft = request.draft.trim();

  if (!draft) {
    throw new Error("Draft prompt is empty.");
  }

  const mode = request.mode ?? config.defaultMode;
  const agent = request.agent ?? "generic";
  const instructions = buildSystemPrompt(mode, agent);
  const projectDocs =
    config.includeProjectDocs === false
      ? { docs: [], formatted: "" }
      : loadProjectDocs(request.pwd, {
          fileNames: config.projectDocFiles,
          maxCharsPerFile: config.maxProjectDocChars,
        });
  const prompt = buildUserPrompt({ ...request, draft, mode, agent }, projectDocs.formatted);

  let improved: string;

  if (config.llm.provider === "command") {
    improved = await runCustomCommand(
      config.llm.command ?? [],
      instructions,
      prompt,
      config.llm.timeoutMs,
    );
  } else {
    const model = createModelFromConfig(config);
    const useEffort = config.llm.sendEffortParam === true || supportsReasoningEffort(model);
    const controls = useEffort ? { reasoningEffort: config.llm.effort } : undefined;

    const result = await generateCompletion({
      model,
      instructions,
      prompt,
      maxTokens: config.llm.maxTokens,
      temperature: useEffort ? undefined : config.llm.temperature,
      controls,
      abortSignal: AbortSignal.timeout(config.llm.timeoutMs),
    });

    improved = result.text.trim();
  }

  if (!improved) {
    throw new Error("LLM returned an empty rewrite.");
  }

  const checked = ensurePreservedTokens(draft, improved);

  return {
    original: draft,
    improved: checked.text,
    agent,
    mode,
    provider: config.llm.provider,
    model: config.llm.model,
    effort: config.llm.effort,
    preservedTokens: checked.tokens,
    restoredTokens: checked.restored,
  };
}

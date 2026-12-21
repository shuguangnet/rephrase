import { createAnthropic } from "@anvia/anthropic";
import { createOpenAI, createOpenAICompatible } from "@anvia/openai";
import {
  type CompletionModel,
  type CompletionModelStreamEvent,
  type JsonObject,
  generateCompletion,
  isStreamingCompletionModel,
  textFromAssistantContent,
} from "@anvia/core/completion";
import { resolveApiKey } from "./config.ts";
import { loadModePrompt } from "./modes.ts";
import { sanitizeSummarySnippet, shouldDisplayReasoningSummary } from "./progress.ts";
import { runProcess } from "./process.ts";
import { loadProjectDocs } from "./project-context.ts";
import { ensurePreservedTokens, extractPreservedTokens } from "./tokens.ts";
import type {
  AgentId,
  PluginConfig,
  RewriteMode,
  RewriteProgressEvent,
  RewriteProgressStage,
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

function supportsReasoningEffortValue(model: CompletionModel, effort: string): boolean {
  const controls = model.controls as
    | { reasoningEffort?: { options?: readonly string[] } }
    | undefined;
  const control = controls?.reasoningEffort;

  if (!control) return false;

  if (!Array.isArray(control.options)) return true;

  return control.options.includes(effort);
}

export interface BuiltLlmCallOptions {
  controls?: { reasoningEffort: string };
  providerOptions?: JsonObject;
  temperature?: number;
  effortSent?: string;
  effortVia: "controls" | "providerOptions" | "none";
  serviceTierSent?: string;
}

export function buildLlmCallOptions(
  config: PluginConfig,
  model: CompletionModel,
): BuiltLlmCallOptions {
  const { provider, effort, sendEffortParam, serviceTier, fast, temperature, reasoningSummary } =
    config.llm;
  const effectiveServiceTier = serviceTier ?? (fast === true ? "fast" : undefined);
  const providerOptions: JsonObject = {};
  let controls: { reasoningEffort: string } | undefined;
  let effortSent: string | undefined;
  let effortVia: "controls" | "providerOptions" | "none" = "none";

  const canUseControl = supportsReasoningEffortValue(model, effort);
  const wantsEffort = sendEffortParam === true || canUseControl;

  if (wantsEffort) {
    effortSent = effort;

    if (canUseControl) {
      controls = { reasoningEffort: effort };
      effortVia = "controls";

      if (provider === "openai" && reasoningSummary !== "off") {
        providerOptions.reasoning = { summary: "auto" };
      }
    } else if (provider === "openai") {
      // Non-GPT models (e.g. DeepSeek) do not expose @anvia/openai reasoningEffort controls;
      // passing them via controls throws CompletionCapabilityError, so forward via providerOptions.
      providerOptions.reasoning =
        reasoningSummary === "off" ? { effort } : { effort, summary: "auto" };
      effortVia = "providerOptions";
    } else if (provider === "openai-compatible") {
      providerOptions.reasoning_effort = effort;
      effortVia = "providerOptions";
    }
  }

  if (effectiveServiceTier && (provider === "openai" || provider === "openai-compatible")) {
    providerOptions.service_tier = effectiveServiceTier;
  }

  return {
    controls,
    providerOptions: Object.keys(providerOptions).length > 0 ? providerOptions : undefined,
    temperature: effortVia === "none" ? temperature : undefined,
    effortSent,
    effortVia,
    serviceTierSent: effectiveServiceTier,
  };
}

function extractRawResponseMetadata(rawResponse: unknown): {
  resolvedModel?: string;
  serviceTierReturned?: string | null;
} {
  if (!rawResponse || typeof rawResponse !== "object") return {};

  const obj = rawResponse as Record<string, unknown>;
  const resolvedModel = typeof obj.model === "string" ? obj.model : undefined;
  const serviceTierReturned =
    typeof obj.service_tier === "string" || obj.service_tier === null
      ? (obj.service_tier as string | null)
      : undefined;

  return { resolvedModel, serviceTierReturned };
}

export interface ConsumedStreamResult {
  text: string;
  resolvedModel?: string;
  serviceTierReturned?: string | null;
  reasoningSummaryDisplayed: boolean;
}

export async function consumeModelStream(
  stream: AsyncIterable<CompletionModelStreamEvent>,
  config: PluginConfig,
  onProgress: (
    stage: RewriteProgressStage,
    reasoningChars: number,
    outputChars: number,
    summaryText?: string,
  ) => Promise<void>,
): Promise<ConsumedStreamResult> {
  let reasoningChars = 0;
  let outputChars = 0;
  let textBuffer = "";
  let rawSummaryBuffer = "";
  let resolvedModel: string | undefined;
  let serviceTierReturned: string | null | undefined;
  let reasoningSummaryDisplayed = false;
  let finalText = "";
  let sawFinal = false;

  // Consume model.streamCompletion directly instead of streamCompletion()'s accumulator so
  // third-party gateways that regenerate reasoning item IDs in response.completed do not abort
  // an otherwise complete stream.
  for await (const event of stream) {
    if (event.type === "reasoning_delta") {
      reasoningChars += event.delta.length;
      let summaryText: string | undefined;

      if (event.contentType === "summary") {
        rawSummaryBuffer += event.delta;

        if (shouldDisplayReasoningSummary(config, rawSummaryBuffer)) {
          summaryText = sanitizeSummarySnippet(rawSummaryBuffer);

          if (summaryText) reasoningSummaryDisplayed = true;
        }
      }

      await onProgress("reasoning", reasoningChars, outputChars, summaryText);
    } else if (event.type === "text_delta") {
      textBuffer += event.delta;
      outputChars += event.delta.length;
      await onProgress("generating", reasoningChars, outputChars);
    } else if (event.type === "final") {
      sawFinal = true;
      const fromFinal = textFromAssistantContent(event.response.choice).trim();
      finalText = fromFinal || textBuffer.trim();
      const meta = extractRawResponseMetadata(event.response.rawResponse);
      resolvedModel = meta.resolvedModel;
      serviceTierReturned = meta.serviceTierReturned;
      await onProgress("finalizing", reasoningChars, Math.max(outputChars, finalText.length));
    } else if (event.type === "error") {
      throw event.error instanceof Error ? event.error : new Error(String(event.error));
    }
  }

  if (!sawFinal) {
    throw new Error("Streaming response ended before emitting a final result.");
  }

  return {
    text: finalText,
    resolvedModel,
    serviceTierReturned,
    reasoningSummaryDisplayed,
  };
}

export interface RewritePromptOptions {
  onProgress?: (event: RewriteProgressEvent) => Promise<void> | void;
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
  options?: RewritePromptOptions,
): Promise<RewriteResponse> {
  const draft = request.draft.trim();

  if (!draft) {
    throw new Error("Draft prompt is empty.");
  }

  const startedAt = Date.now();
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
  const progressStages: RewriteProgressStage[] = [];
  const notifyProgress = async (
    stage: RewriteProgressStage,
    reasoningChars: number,
    outputChars: number,
    summaryText?: string,
  ) => {
    if (progressStages[progressStages.length - 1] !== stage) {
      progressStages.push(stage);
    }

    if (options?.onProgress) {
      await options.onProgress({
        stage,
        elapsedMs: Date.now() - startedAt,
        model: config.llm.model,
        reasoningChars,
        outputChars,
        ...(summaryText ? { summaryText } : {}),
      });
    }
  };

  let improved = "";
  let resolvedModel: string | undefined;
  let serviceTierReturned: string | null | undefined;
  let effortSent: string | undefined;
  let effortVia: "controls" | "providerOptions" | "none" = "none";
  let serviceTierSent: string | undefined;
  let streamingUsed = false;
  let reasoningSummaryDisplayed = false;

  if (config.llm.provider === "command") {
    await notifyProgress("connecting", 0, 0);
    improved = await runCustomCommand(
      config.llm.command ?? [],
      instructions,
      prompt,
      config.llm.timeoutMs,
    );
    await notifyProgress("finalizing", 0, improved.length);
  } else {
    const model = createModelFromConfig(config);
    const callOptions = buildLlmCallOptions(config, model);
    effortSent = callOptions.effortSent;
    effortVia = callOptions.effortVia;
    serviceTierSent = callOptions.serviceTierSent;

    await notifyProgress("connecting", 0, 0);

    if (isStreamingCompletionModel(model)) {
      streamingUsed = true;
      const stream = model.streamCompletion(
        {
          instructions,
          chatHistory: [{ role: "user", content: prompt }],
          documents: [],
          tools: [],
          maxTokens: config.llm.maxTokens,
          temperature: callOptions.temperature,
          controls: callOptions.controls as Record<string, string> | undefined,
          providerOptions: callOptions.providerOptions,
        },
        {
          abortSignal: AbortSignal.timeout(config.llm.timeoutMs),
        },
      );
      const consumed = await consumeModelStream(stream, config, notifyProgress);
      improved = consumed.text;
      resolvedModel = consumed.resolvedModel;
      serviceTierReturned = consumed.serviceTierReturned;
      reasoningSummaryDisplayed = consumed.reasoningSummaryDisplayed;
    } else {
      const result = await generateCompletion({
        model,
        instructions,
        prompt,
        maxTokens: config.llm.maxTokens,
        temperature: callOptions.temperature,
        controls: callOptions.controls as Record<string, string> | undefined,
        providerOptions: callOptions.providerOptions,
        abortSignal: AbortSignal.timeout(config.llm.timeoutMs),
      });

      improved = result.text.trim();
      const meta = extractRawResponseMetadata(result.rawResponse);
      resolvedModel = meta.resolvedModel;
      serviceTierReturned = meta.serviceTierReturned;
      await notifyProgress("finalizing", 0, improved.length);
    }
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
    ...(resolvedModel ? { resolvedModel } : {}),
    ...(effortSent ? { effortSent } : {}),
    effortVia,
    ...(serviceTierSent ? { serviceTierSent } : {}),
    ...(serviceTierReturned !== undefined ? { serviceTierReturned } : {}),
    streamingUsed,
    reasoningSummaryDisplayed,
    progressStages,
  };
}

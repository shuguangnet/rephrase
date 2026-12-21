import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createOpenAI, createOpenAICompatible } from "@anvia/openai";
import type { CompletionModel, CompletionModelStreamEvent } from "@anvia/core/completion";
import { Usage } from "@anvia/core/completion";
import { DEFAULT_CONFIG, loadConfig } from "../src/config.ts";
import { LOADING_INDICATOR_TEXT, createLoadingIndicator } from "../src/host.ts";
import {
  createProgressReporter,
  formatProgressText,
  sanitizeSummarySnippet,
  shouldDisplayReasoningSummary,
} from "../src/progress.ts";
import { buildLlmCallOptions, consumeModelStream } from "../src/rewrite.ts";
import type { PluginConfig } from "../src/types.ts";

describe("max effort and fast serviceTier config & request options", () => {
  test("loadConfig accepts max effort, serviceTier, fast, and reasoningSummary", () => {
    const dir = mkdtempSync(join(tmpdir(), "rephrase-max-fast-"));
    const cfgPath = join(dir, "config.json");
    writeFileSync(
      cfgPath,
      JSON.stringify({
        llm: {
          provider: "openai",
          model: "deepseek-v4.1-flash-fast",
          effort: "max",
          sendEffortParam: true,
          serviceTier: "fast",
          fast: true,
          reasoningSummary: "auto",
          liveComposerProgress: true,
        },
      }),
      "utf8",
    );

    const prev = {
      REPHRASE_CONFIG: process.env.REPHRASE_CONFIG,
      REPHRASE_EFFORT: process.env.REPHRASE_EFFORT,
      REPHRASE_SERVICE_TIER: process.env.REPHRASE_SERVICE_TIER,
      REPHRASE_FAST: process.env.REPHRASE_FAST,
      REPHRASE_REASONING_SUMMARY: process.env.REPHRASE_REASONING_SUMMARY,
    };

    try {
      process.env.REPHRASE_CONFIG = cfgPath;
      delete process.env.REPHRASE_EFFORT;
      delete process.env.REPHRASE_SERVICE_TIER;
      delete process.env.REPHRASE_FAST;
      delete process.env.REPHRASE_REASONING_SUMMARY;

      const loaded = loadConfig();
      expect(loaded.llm.effort).toBe("max");
      expect(loaded.llm.sendEffortParam).toBe(true);
      expect(loaded.llm.serviceTier).toBe("fast");
      expect(loaded.llm.fast).toBe(true);
      expect(loaded.llm.reasoningSummary).toBe("auto");
      expect(loaded.llm.liveComposerProgress).toBe(true);
    } finally {
      for (const [k, v] of Object.entries(prev)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }

      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("buildLlmCallOptions uses controls for GPT-6 models and providerOptions for DeepSeek models", () => {
    const openai = createOpenAI({ apiKey: "dummy", baseUrl: "https://api.933999.xyz/v1" });
    const gptModel = openai("gpt-6.2-sol") as CompletionModel;
    const gptCfg: PluginConfig = {
      ...DEFAULT_CONFIG,
      llm: {
        ...DEFAULT_CONFIG.llm,
        provider: "openai",
        model: "gpt-6.2-sol",
        effort: "max",
        sendEffortParam: true,
        fast: true,
        reasoningSummary: "auto",
      },
    };
    const gptOpts = buildLlmCallOptions(gptCfg, gptModel);
    expect(gptOpts.effortVia).toBe("controls");
    expect(gptOpts.controls).toEqual({ reasoningEffort: "max" });
    expect(gptOpts.providerOptions).toEqual({
      reasoning: { summary: "auto" },
      service_tier: "fast",
    });
    expect(gptOpts.serviceTierSent).toBe("fast");
    expect(gptOpts.temperature).toBeUndefined();

    const dsModel = openai("deepseek-v4.1-flash-fast" as never) as CompletionModel;
    const dsCfg: PluginConfig = {
      ...DEFAULT_CONFIG,
      llm: {
        ...DEFAULT_CONFIG.llm,
        provider: "openai",
        model: "deepseek-v4.1-flash-fast",
        effort: "max",
        sendEffortParam: true,
        serviceTier: "fast",
        reasoningSummary: "off",
      },
    };
    const dsOpts = buildLlmCallOptions(dsCfg, dsModel);
    expect(dsOpts.effortVia).toBe("providerOptions");
    expect(dsOpts.controls).toBeUndefined();
    expect(dsOpts.providerOptions).toEqual({
      reasoning: { effort: "max" },
      service_tier: "fast",
    });
    expect(dsOpts.serviceTierSent).toBe("fast");

    const compat = createOpenAICompatible({
      name: "compat",
      apiKey: "dummy",
      baseUrl: "https://api.933999.xyz/v1",
    });
    const compatOpts = buildLlmCallOptions(
      {
        ...dsCfg,
        llm: { ...dsCfg.llm, provider: "openai-compatible" },
      },
      compat("deepseek-v4.1-flash-fast") as CompletionModel,
    );
    expect(compatOpts.effortVia).toBe("providerOptions");
    expect(compatOpts.providerOptions).toEqual({
      reasoning_effort: "max",
      service_tier: "fast",
    });
  });
});

describe("progress formatting and reasoning summary gating", () => {
  test("blocks raw DeepSeek summaries on third-party gateways in auto mode", () => {
    const base: PluginConfig = {
      ...DEFAULT_CONFIG,
      llm: {
        ...DEFAULT_CONFIG.llm,
        provider: "openai",
        baseUrl: "https://api.933999.xyz/v1",
        model: "deepseek-v4.1-flash",
        reasoningSummary: "auto",
      },
    };

    expect(shouldDisplayReasoningSummary(base, "**Summarizing task**")).toBe(false);
    expect(
      shouldDisplayReasoningSummary(
        { ...base, llm: { ...base.llm, reasoningSummary: "off" } },
        "**Summarizing task**",
      ),
    ).toBe(false);
    expect(
      shouldDisplayReasoningSummary(
        { ...base, llm: { ...base.llm, reasoningSummary: "show" } },
        "Custom summary",
      ),
    ).toBe(true);

    const gptCustom: PluginConfig = {
      ...base,
      llm: { ...base.llm, model: "gpt-6.2-sol" },
    };
    expect(shouldDisplayReasoningSummary(gptCustom, "**Calculating 391 + 589**")).toBe(true);
    expect(shouldDisplayReasoningSummary(gptCustom, "We need to answer the user directly.")).toBe(
      false,
    );

    const officialOpenAI: PluginConfig = {
      ...base,
      llm: { ...base.llm, baseUrl: "https://api.openai.com/v1", model: "gpt-6.2-sol" },
    };
    expect(shouldDisplayReasoningSummary(officialOpenAI, "Short summary")).toBe(true);
  });

  test("formats real stages without inventing reasoning text", () => {
    expect(
      formatProgressText({
        stage: "connecting",
        elapsedMs: 100,
        model: "gpt-6.2-sol",
        reasoningChars: 0,
        outputChars: 0,
      }),
    ).toBe("⏳ Improving... [connecting · gpt-6.2-sol]");

    expect(
      formatProgressText({
        stage: "reasoning",
        elapsedMs: 1250,
        model: "deepseek-v4.1-flash",
        reasoningChars: 84,
        outputChars: 0,
      }),
    ).toBe("⏳ Improving... [reasoning · 1.3s · 84 chars]");

    expect(
      formatProgressText({
        stage: "reasoning",
        elapsedMs: 1250,
        model: "gpt-6.2-sol",
        reasoningChars: 24,
        outputChars: 0,
        summaryText: sanitizeSummarySnippet("**Planning\n  rewrite**"),
      }),
    ).toBe("⏳ Improving... [reasoning · 1.3s · **Planning rewrite**]");

    expect(
      formatProgressText({
        stage: "generating",
        elapsedMs: 2400,
        model: "gpt-6.2-sol",
        reasoningChars: 24,
        outputChars: 130,
      }),
    ).toBe("⏳ Improving... [generating · 2.4s · 130 chars]");
  });

  test("progress reporter throttles updates within the same stage and writes final file", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rephrase-progress-test-"));
    const progressFile = join(dir, "state.json");
    const displayed: string[] = [];
    let clock = 1000;

    try {
      const reporter = createProgressReporter({
        progressFile,
        minDisplayIntervalMs: 500,
        now: () => clock,
        onDisplayText: (text) => {
          displayed.push(text);
        },
      });

      await reporter.emit({
        stage: "connecting",
        elapsedMs: 0,
        model: "gpt-6.2-sol",
        reasoningChars: 0,
        outputChars: 0,
      });
      clock = 1100;
      await reporter.emit({
        stage: "generating",
        elapsedMs: 100,
        model: "gpt-6.2-sol",
        reasoningChars: 0,
        outputChars: 10,
      });
      clock = 1200;
      await reporter.emit({
        stage: "generating",
        elapsedMs: 200,
        model: "gpt-6.2-sol",
        reasoningChars: 0,
        outputChars: 25,
      });
      clock = 1700;
      await reporter.emit({
        stage: "generating",
        elapsedMs: 700,
        model: "gpt-6.2-sol",
        reasoningChars: 0,
        outputChars: 90,
      });

      expect(displayed).toHaveLength(3);
      expect(reporter.stages()).toEqual(["connecting", "generating"]);

      reporter.finish("success");
      const saved = JSON.parse(readFileSync(progressFile, "utf8")) as {
        done: boolean;
        text: string;
      };
      expect(saved.done).toBe(true);
      expect(saved.text).toContain("Done");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("loading indicator calls update only while active and restores draft on error", async () => {
    const writes: string[] = [];
    const updates: string[] = [];
    const indicator = await createLoadingIndicator({
      scope: "test",
      originalDraft: "orig",
      write: async (text) => {
        writes.push(text);
      },
      update: async (text) => {
        updates.push(text);
      },
    });

    await indicator.update?.("⏳ Improving... [generating · 1.0s · 20 chars]");
    await indicator.stop("error");
    await indicator.update?.("should be ignored");

    expect(writes).toEqual([LOADING_INDICATOR_TEXT, "orig"]);
    expect(updates).toEqual(["⏳ Improving... [generating · 1.0s · 20 chars]"]);
  });

  test("consumeModelStream handles mismatched reasoning item IDs and hides raw DeepSeek reasoning", async () => {
    const events: CompletionModelStreamEvent[] = [
      {
        type: "reasoning_delta",
        id: "item_stream_id",
        contentType: "summary",
        delta: "We need to rewrite this carefully <ds_safety>...</ds_safety>",
      },
      { type: "text_delta", id: "msg_1", delta: "目标：" },
      { type: "text_delta", id: "msg_1", delta: "排查登录 500" },
      {
        type: "final",
        response: {
          choice: [
            { type: "reasoning", id: "item_different_final_id", text: "different" },
            { type: "text", text: "目标：排查登录 500" },
          ],
          usage: Usage.empty(),
          rawResponse: { model: "deepseek-v4.1-flash-fast", service_tier: null },
        },
      },
    ];

    async function* makeStream() {
      for (const ev of events) yield ev;
    }

    const recorded: Array<{ stage: string; summary?: string; reasoningChars: number }> = [];
    const result = await consumeModelStream(
      makeStream(),
      {
        ...DEFAULT_CONFIG,
        llm: {
          ...DEFAULT_CONFIG.llm,
          provider: "openai",
          baseUrl: "https://api.933999.xyz/v1",
          model: "deepseek-v4.1-flash-fast",
          reasoningSummary: "auto",
        },
      },
      async (stage, reasoningChars, _outputChars, summaryText) => {
        recorded.push({ stage, reasoningChars, summary: summaryText });
      },
    );

    expect(result.text).toBe("目标：排查登录 500");
    expect(result.resolvedModel).toBe("deepseek-v4.1-flash-fast");
    expect(result.serviceTierReturned).toBeNull();
    expect(result.reasoningSummaryDisplayed).toBe(false);
    expect(recorded[0]).toEqual({
      stage: "reasoning",
      reasoningChars: 60,
      summary: undefined,
    });
    expect(recorded.map((r) => r.stage)).toEqual([
      "reasoning",
      "generating",
      "generating",
      "finalizing",
    ]);
  });
});

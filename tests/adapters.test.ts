import { describe, expect, test } from "bun:test";
import { CLAUDE_CLEAR_BYTES } from "../src/adapters/claude.ts";
import { detectAgent, extractDraft } from "../src/adapters/index.ts";
import { formatInjectionPayload } from "../src/rex.ts";
import type { TerminalSnapshot } from "../src/types.ts";

function makeSnapshot(
  fgName: string,
  screenText: string,
  extra?: Partial<TerminalSnapshot>,
): TerminalSnapshot {
  return {
    screenText,
    process: {
      foreground: { pid: 123, name: fgName },
    },
    ...extra,
  };
}

describe("agent detection and extraction", () => {
  test("claude adapter detects and extracts draft between dividers", () => {
    const screen = [
      "● Reading src/app.ts",
      "Done.",
      "────────────────────────────────────────",
      "❯ fix the login redirect bug",
      "  and keep existing tests green",
      "────────────────────────────────────────",
      "  ? for shortcuts",
    ].join("\n");

    const snap = makeSnapshot("claude", screen);
    expect(detectAgent(snap).adapter.id).toBe("claude");

    const extracted = extractDraft(snap);
    expect(extracted.agent).toBe("claude");
    expect(extracted.draft).toBe("fix the login redirect bug\nand keep existing tests green");
    expect(extracted.context).toContain("Reading src/app.ts");
    expect(extracted.confidence).toBeGreaterThan(0.8);
  });

  test("codex adapter detects and extracts draft from boxed composer", () => {
    const screen = [
      "Edited src/auth.ts",
      "╭──────────────────────────────────────╮",
      "│ › add rate limiting to /api/login    │",
      "╰──────────────────────────────────────╯",
      "  100% context left · ⏎ send",
    ].join("\n");

    const snap = makeSnapshot("codex", screen);
    expect(detectAgent(snap).adapter.id).toBe("codex");

    const extracted = extractDraft(snap);
    expect(extracted.agent).toBe("codex");
    expect(extracted.draft).toBe("add rate limiting to /api/login");
  });

  test("agy adapter detects and extracts draft from divider composer", () => {
    const screen = [
      "Antigravity CLI ready",
      "────────────────────────────────────────",
      "❯ refactor parser to be streaming",
      "────────────────────────────────────────",
      "  /plan · /boost",
    ].join("\n");

    const snap = makeSnapshot("agy", screen);
    expect(detectAgent(snap).adapter.id).toBe("agy");

    const extracted = extractDraft(snap);
    expect(extracted.agent).toBe("agy");
    expect(extracted.draft).toBe("refactor parser to be streaming");
  });

  test("pi adapter detects and extracts draft from divider composer", () => {
    const screen = [
      "pi-coding-agent session started",
      "────────────────────────────────────────",
      "❯ write unit tests for retry backoff",
      "────────────────────────────────────────",
      "  thinking: low",
    ].join("\n");

    const snap = makeSnapshot("node", screen, {
      process: {
        foreground: {
          pid: 456,
          name: "node",
          script: "/usr/local/bin/pi-coding-agent",
        },
      },
    });
    expect(detectAgent(snap).adapter.id).toBe("pi");

    const extracted = extractDraft(snap);
    expect(extracted.agent).toBe("pi");
    expect(extracted.draft).toBe("write unit tests for retry backoff");
  });

  test("opencode adapter detects and extracts draft from left-accent panel", () => {
    const screen = [
      "Session ready",
      "┃ refactor db pool config",
      "┃ Build · claude-haiku-4-5",
      "  tab agents   ctrl+p commands",
    ].join("\n");

    const snap = makeSnapshot("opencode", screen);
    expect(detectAgent(snap).adapter.id).toBe("opencode");

    const extracted = extractDraft(snap);
    expect(extracted.agent).toBe("opencode");
    expect(extracted.draft).toBe("refactor db pool config");
  });

  test("falls back to generic adapter for unknown shells", () => {
    const snap = makeSnapshot("zsh", "last cmd output\n$ git status");
    expect(detectAgent(snap).adapter.id).toBe("generic");
    expect(extractDraft(snap).draft).toBe("git status");
  });

  test("ignores known placeholder text", () => {
    const screen = [
      "────────────────────────────────────────",
      "❯ Ask anything...",
      "────────────────────────────────────────",
    ].join("\n");
    const snap = makeSnapshot("claude", screen);
    expect(extractDraft(snap).draft).toBe("");
  });

  test("agy adapter strips labeled ctx divider and bottom status box", () => {
    const screen = [
      "Antigravity CLI 1.6.1",
      "─────────────────────────────────────────────────────────────────────────────────────────────",
      "> 小程序所有模块的单据编码增加复制按钮，同时库存管理的型号也增加复制按钮",
      "─────────────────────────────────────────────────────────────────────────────────── ctx 0% ──",
      "╭─  ● READY   ✦ AUTO  ◆ saas-mobile-mini-program/⎇ main · ✦ Gemini Neon (High)",
      "╰─ CTX ········ 0.0% (0/1M) │ QUOTA ▇▇▁▁▁ 45% ◷ 2d23h",
    ].join("\n");

    const snap = makeSnapshot("agy", screen);
    const extracted = extractDraft(snap);
    expect(extracted.agent).toBe("agy");
    expect(extracted.draft).toBe(
      "小程序所有模块的单据编码增加复制按钮，同时库存管理的型号也增加复制按钮",
    );
  });

  test("agy adapter returns empty draft when composer is empty above labeled ctx divider", () => {
    const screen = [
      "Antigravity CLI 1.6.1",
      "─────────────────────────────────────────────────────────────────────────────────────────────",
      ">",
      "─────────────────────────────────────────────────────────────────────────────────── ctx 0% ──",
      "╭─  ● READY   ✦ AUTO  ◆ saas-mobile-mini-program/⎇ main · ✦ Gemini Neon (High)",
      "╰─ CTX ········ 0.0% (0/1M) │ QUOTA ▇▇▁▁▁ 45% ◷ 2d23h",
    ].join("\n");

    const snap = makeSnapshot("agy", screen);
    expect(extractDraft(snap).draft).toBe("");
  });

  test("codex adapter strips borderless status footer lines and Ask Codex placeholder", () => {
    const withDraft = [
      "Done.",
      "",
      "› 小程序所有模块的单据编码增加复制按钮，同时库存管理的型号也增加复制按钮",
      "",
      "   ● 就绪  ◆ saas-mobile-mini-program ⎇ main ✦ GPT-6.3-Astra medium",
      "  ← for agents · ? for shortcuts                                   ⚠ 3 warnings · f2 to view",
    ].join("\n");

    const snapWithDraft = makeSnapshot("codex", withDraft);
    expect(extractDraft(snapWithDraft).draft).toBe(
      "小程序所有模块的单据编码增加复制按钮，同时库存管理的型号也增加复制按钮",
    );

    const emptyComposer = [
      "› Ask Codex to do anything",
      "",
      "   ● 就绪  ◆ saas-mobile-mini-program ⎇ main ✦ GPT-6.3-Astra medium",
      "  ← for agents · ? for shortcuts                                   ⚠ 3 warnings · f2 to view",
    ].join("\n");

    const snapEmpty = makeSnapshot("codex", emptyComposer);
    expect(extractDraft(snapEmpty).draft).toBe("");
  });

  test("pi adapter ignores pi-lens status footer below single divider", () => {
    const screen = [
      "Working on task...",
      "────────────────────────────────────────────────────────────────────",
      " pi-lens",
      "📁 ~/project/gyp  ⎇ y │ 修复问题",
      "█░░░░░░░░░ 12.8%/1.0M (auto) │ ↑290k ↓28k R4.3M CH98.3%",
      "🔌 MCP: 12 servers enabled (2 connected)  LSP Inactive",
    ].join("\n");

    const snap = makeSnapshot("pi", screen);
    expect(extractDraft(snap).draft).toBe("");
  });

  test("omp adapter detects and extracts draft from default band composer", () => {
    const screen = [
      "────────────────────────────────────────────────────────────",
      " Update Available",
      " New version 19.8.4 is available. Run: omp update",
      "────────────────────────────────────────────────────────────",
      "",
      " π > ◉ Kimi K3.1 Pro · terminus > 📁 ~/project/app > ⑂ main > $0.26 ▶──────6%──────────1M─",
      "╰─ 排查审批回调为什么没有触发",
      "   并且补充回归测试",
    ].join("\n");

    const snap = makeSnapshot("omp", screen, {
      title: "π > 💭 OMP: 排查任务",
    });
    expect(detectAgent(snap).adapter.id).toBe("omp");

    const extracted = extractDraft(snap);
    expect(extracted.agent).toBe("omp");
    expect(extracted.draft).toBe("排查审批回调为什么没有触发\n并且补充回归测试");
  });

  test("omp adapter returns empty draft on empty band composer even with Update Available banner above", () => {
    const screen = [
      "────────────────────────────────────────────────────────────",
      " Update Available",
      " New version 19.8.4 is available. Run: omp update",
      "────────────────────────────────────────────────────────────",
      "",
      " π > ◉ Kimi K3.1 Pro · terminus > 📁 ~/project/app > ⑂ main > $0.26 ▶──────6%──────────1M─",
      "╰─",
    ].join("\n");

    const snap = makeSnapshot("omp", screen, {
      title: "π > 💭 OMP: 强制 omp 中文思考链",
    });
    expect(detectAgent(snap).adapter.id).toBe("omp");
    expect(extractDraft(snap).draft).toBe("");
  });

  test("omp adapter extracts draft from compact box and rail composers", () => {
    const compactBox = [
      "╭── ◉ Kimi K3.1 Pro ──────────────────╮",
      "│ 修复订单导出金额精度问题            │",
      "╰─ 同步更新单测 ──────────────────────╯",
    ].join("\n");

    expect(extractDraft(makeSnapshot("omp", compactBox)).draft).toBe(
      "修复订单导出金额精度问题\n同步更新单测",
    );

    const rail = [
      "Done.",
      "▎ 给库存管理增加型号复制按钮",
    ].join("\n");

    expect(extractDraft(makeSnapshot("omp", rail)).draft).toBe("给库存管理增加型号复制按钮");
  });
});

describe("formatInjectionPayload", () => {
  test("wraps multiline text in bracketed paste when enabled", () => {
    const payload = formatInjectionPayload("line 1\nline 2", {
      agent: "claude",
      clear: true,
      bracketedPaste: true,
      submit: false,
    });
    expect(payload).toBe(`${CLAUDE_CLEAR_BYTES}\u001b[200~line 1\nline 2\u001b[201~`);
  });

  test("appends carriage return only when submit is true", () => {
    const payload = formatInjectionPayload("hello", {
      agent: "codex",
      clear: false,
      bracketedPaste: true,
      submit: true,
    });
    expect(payload).toBe("hello\r");
  });
});

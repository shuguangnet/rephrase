import { describe, expect, test } from "bun:test";
import {
  ensurePreservedTokens,
  extractCollapsedChips,
  extractPreservedTokens,
  formatCollapsedChipsGuardError,
} from "../src/tokens.ts";

describe("preserved tokens", () => {
  test("extracts @mentions, image/pasted chips, and leading slash command", () => {
    const draft =
      "/plan check @src/auth/login.ts, @src/types.ts [Image #1] [Pasted text #2 +14 lines] contact dev@example.com";
    const tokens = extractPreservedTokens(draft);

    expect(tokens).toContain("/plan");
    expect(tokens).toContain("@src/auth/login.ts");
    expect(tokens).toContain("@src/types.ts");
    expect(tokens).toContain("[Image #1]");
    expect(tokens).toContain("[Pasted text #2 +14 lines]");
    expect(tokens).not.toContain("@example.com");
  });

  test("restores dropped slash command, mention, and pasted image tokens", () => {
    const original = "/debug fix layout overflow in @src/components/Modal.tsx [Image #1]";
    const improved = "Goal: Fix the layout overflow issue in the modal component.";
    const result = ensurePreservedTokens(original, improved);

    expect(result.text.startsWith("/debug ")).toBe(true);
    expect(result.text).toContain("@src/components/Modal.tsx");
    expect(result.text).toContain("[Image #1]");
    expect(result.restored).toEqual(["/debug", "[Image #1]", "@src/components/Modal.tsx"]);
  });

  test("does not duplicate tokens already kept by the LLM", () => {
    const original = "update @src/app.ts [Image #1]";
    const improved = "Goal: Update @src/app.ts to match the layout shown in [Image #1].";
    const result = ensurePreservedTokens(original, improved);

    expect(result.text).toBe(improved);
    expect(result.restored).toEqual([]);
  });

  test("extracts collapsed paste/image chips without matching normal brackets", () => {
    const draft =
      "同事的周报：[Pasted text #1 +20 lines]\n我的周报材料：[Pasted text #2 +35 lines]\n截图：[Image #1]\n[目标] 请整理 @docs/weekly.md";
    const chips = extractCollapsedChips(draft);

    expect(chips).toEqual([
      "[Pasted text #1 +20 lines]",
      "[Pasted text #2 +35 lines]",
      "[Image #1]",
    ]);
    expect(formatCollapsedChipsGuardError(chips)).toContain("[Pasted text #1 +20 lines]");
    expect(formatCollapsedChipsGuardError(chips)).toContain("--force");
    expect(extractCollapsedChips("请整理 [目标] 和 [TODO] 文档 @README.md")).toEqual([]);
  });
});

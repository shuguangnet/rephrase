import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  appendImagePaste,
  appendTextPaste,
  hydrateCollapsedTextChips,
  loadPasteHistory,
  parseCollapsedChip,
  resolveCollapsedChips,
  stripDeadImageChips,
} from "../src/paste-store.ts";
import { buildUserPrompt } from "../src/rewrite.ts";

function makeLines(prefix: string, count: number): string {
  return Array.from({ length: count }, (_, idx) => `${prefix} 第 ${idx + 1} 行内容`).join("\n");
}

describe("paste-store collapsed chip resolution and hydration", () => {
  test("parses line, char, and image collapsed chip formats", () => {
    expect(parseCollapsedChip("[Pasted text #1 +20 lines]")).toEqual({
      token: "[Pasted text #1 +20 lines]",
      kind: "text",
      index: 1,
      hintLines: 20,
      hintChars: undefined,
    });
    expect(parseCollapsedChip("[Pasted Content 1234 chars]")).toEqual({
      token: "[Pasted Content 1234 chars]",
      kind: "text",
      index: undefined,
      hintLines: undefined,
      hintChars: 1234,
    });
    expect(parseCollapsedChip("[Image #1]")).toEqual({
      token: "[Image #1]",
      kind: "image",
      index: 1,
      hintLines: undefined,
      hintChars: undefined,
    });
  });

  test("resolves multiple pasted texts and images in order and hydrates full content losslessly", () => {
    const dir = mkdtempSync(join(tmpdir(), "rephrase-paste-test-"));
    const prevDir = process.env.REPHRASE_PASTE_CACHE_DIR;

    try {
      process.env.REPHRASE_PASTE_CACHE_DIR = dir;
      const colleagueReport = makeLines("同事周报", 21);
      const myReport = makeLines("我的周报", 36);
      const imgPath = join(dir, "shot.png");
      writeFileSync(imgPath, Buffer.from([0x89, 0x50, 0x4e, 0x47]));

      appendTextPaste("t102", colleagueReport, 1000);
      appendTextPaste("t102", myReport, 2000);
      appendImagePaste("t102", imgPath, 3000);

      const history = loadPasteHistory("t102", 4000);
      const draft = [
        "请结合以下材料整理本周汇报：",
        "- 同事的周报：[Pasted text #1 +20 lines]",
        "- 我的周报材料：[Pasted text #2 +35 lines]",
        "- 附图：[Image #1]",
      ].join("\n");

      const resolved = resolveCollapsedChips(draft, history);
      expect(resolved.unresolvedChips).toEqual([]);
      expect(resolved.textChips).toHaveLength(2);
      expect(resolved.textChips[0]!.text).toBe(colleagueReport);
      expect(resolved.textChips[1]!.text).toBe(myReport);
      expect(resolved.imageChips).toHaveLength(1);
      expect(resolved.imageChips[0]!.imagePath).toBe(imgPath);

      const userPrompt = buildUserPrompt({
        draft,
        expandedMaterials: resolved.textChips.map((c) => ({ token: c.token, text: c.text })),
      });
      expect(userPrompt).toContain("同事周报 第 1 行内容");
      expect(userPrompt).toContain("我的周报 第 36 行内容");

      const rewrittenWithPlaceholders = [
        "## 目标",
        "汇总并输出本周工作周报。",
        "",
        "## 同事周报原文",
        "[Pasted text #1 +20 lines]",
        "",
        "## 我的周报原文",
        "[Pasted text #2 +35 lines]",
        "",
        "## 参考截图",
        "[Image #1]",
      ].join("\n");

      const hydrated = hydrateCollapsedTextChips(rewrittenWithPlaceholders, resolved.textChips);
      expect(hydrated).toContain(colleagueReport);
      expect(hydrated).toContain(myReport);
      expect(hydrated).not.toContain("[Pasted text #1 +20 lines]");
      expect(hydrated).not.toContain("[Pasted text #2 +35 lines]");

      const cleaned = stripDeadImageChips(hydrated, resolved.imageChips);
      expect(cleaned).not.toContain("[Image #1]");
      expect(cleaned).toContain("同事周报 第 21 行内容");
    } finally {
      if (prevDir === undefined) delete process.env.REPHRASE_PASTE_CACHE_DIR;
      else process.env.REPHRASE_PASTE_CACHE_DIR = prevDir;

      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("reports unresolved chips when paste history is empty", () => {
    const resolved = resolveCollapsedChips("总结 [Pasted text #1 +20 lines] 和 [Image #1]", []);
    expect(resolved.textChips).toEqual([]);
    expect(resolved.imageChips).toEqual([]);
    expect(resolved.unresolvedChips).toEqual(["[Pasted text #1 +20 lines]", "[Image #1]"]);
  });
});

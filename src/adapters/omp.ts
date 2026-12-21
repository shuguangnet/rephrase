import type { AgentAdapter, ExtractOptions, TerminalSnapshot } from "../types.ts";
import {
  defaultClearSequence,
  extractBetweenBoxBorders,
  extractContextBefore,
  extractDividerOrTail,
  getProcessSignals,
  getTailText,
  isDividerLine,
  isPlaceholderText,
  isStatusFooterLine,
  splitLines,
} from "./helpers.ts";

const PROMPT_MARKER = /^\s*[❯›>]\s?/;
const OMP_BAND_PROMPT = /^\s*╰─(?:\s(.*))?$/;
const OMP_STATUS_BAND = /^\s*π\s*>\s*◉|▶[─━]{3,}/;
const OMP_MERGED_BOX_BOTTOM = /^\s*╰[─━═]+\s*(.*?)\s*[─━═]*╯\s*$/;
const OMP_RAIL_OR_FIELD = /^\s*(?:▐(.*?)▌|▎\s?(.*?))\s*$/;

function isOmpBottomStatus(line: string): boolean {
  const trimmed = line.trim();

  if (!trimmed) return false;

  return OMP_STATUS_BAND.test(trimmed) || isStatusFooterLine(trimmed);
}

function extractOmpBand(
  lines: string[],
  options?: ExtractOptions,
): { matched: true; result: Omit<import("../types.ts").ExtractionResult, "agent"> } | { matched: false } {
  const minIndex = Math.max(0, lines.length - 24);

  for (let i = lines.length - 1; i >= minIndex; i--) {
    const line = lines[i]!;

    // Skip closed box borders like "╰────────────╯"
    if (/^\s*╰[─━═]+╯\s*$/.test(line)) continue;

    const match = line.match(OMP_BAND_PROMPT);

    if (!match) continue;

    // Look above for OMP status band so we don't match tool-card footers like "╰─ done"
    let statusLineIndex = -1;

    for (let j = i - 1; j >= Math.max(0, i - 3); j--) {
      const above = lines[j]!.trim();

      if (!above) continue;

      if (OMP_STATUS_BAND.test(above)) {
        statusLineIndex = j;
      }

      break;
    }

    if (statusLineIndex === -1) continue;

    const draftLines: string[] = [];
    const first = (match[1] ?? "").trim();

    if (first) draftLines.push(first);

    for (let k = i + 1; k < lines.length; k++) {
      const next = lines[k]!;

      if (isOmpBottomStatus(next) || isDividerLine(next)) break;

      const trimmed = next.trim();

      if (trimmed) draftLines.push(trimmed);
    }

    const joined = draftLines.join("\n").trim();
    const draft = isPlaceholderText(joined) ? "" : joined;

    return {
      matched: true,
      result: {
        confidence: draft ? 0.94 : 0.74,
        draft,
        context: extractContextBefore(lines, statusLineIndex, options),
        reason: draft
          ? "Extracted draft from OMP band composer."
          : "Matched OMP band composer (empty or placeholder).",
      },
    };
  }

  return { matched: false };
}

function extractOmpCompactBox(
  lines: string[],
  options?: ExtractOptions,
): { matched: true; result: Omit<import("../types.ts").ExtractionResult, "agent"> } | { matched: false } {
  const minIndex = Math.max(0, lines.length - 20);
  let bottomIdx = -1;

  for (let i = lines.length - 1; i >= minIndex; i--) {
    if (OMP_MERGED_BOX_BOTTOM.test(lines[i]!)) {
      bottomIdx = i;
      break;
    }
  }

  if (bottomIdx === -1) return { matched: false };

  let topIdx = -1;

  for (let i = bottomIdx - 1; i >= Math.max(0, bottomIdx - 16); i--) {
    if (/^\s*╭─.*─╮\s*$/.test(lines[i]!)) {
      topIdx = i;
      break;
    }
  }

  if (topIdx === -1) return { matched: false };

  const draftLines: string[] = [];

  for (let i = topIdx + 1; i < bottomIdx; i++) {
    const stripped = lines[i]!.trim().replace(/^│\s?/, "").replace(/\s?│$/, "").trim();

    if (stripped) draftLines.push(stripped);
  }

  const bottomMatch = lines[bottomIdx]!.match(OMP_MERGED_BOX_BOTTOM);
  const lastContent = (bottomMatch?.[1] ?? "").trim();

  if (lastContent && !/^[─━═]+$/.test(lastContent)) {
    draftLines.push(lastContent);
  }

  const joined = draftLines.join("\n").trim();
  const draft = isPlaceholderText(joined) ? "" : joined;

  return {
    matched: true,
    result: {
      confidence: draft ? 0.92 : 0.72,
      draft,
      context: extractContextBefore(lines, topIdx, options),
      reason: draft
        ? "Extracted draft from OMP compact box composer."
        : "Matched OMP compact box composer (empty or placeholder).",
    },
  };
}

function extractOmpRailOrField(
  lines: string[],
  options?: ExtractOptions,
): { matched: true; result: Omit<import("../types.ts").ExtractionResult, "agent"> } | { matched: false } {
  const minIndex = Math.max(0, lines.length - 16);
  const matchedIndices: number[] = [];

  for (let i = lines.length - 1; i >= minIndex; i--) {
    const line = lines[i]!;

    if (OMP_RAIL_OR_FIELD.test(line)) {
      matchedIndices.unshift(i);
    } else if (matchedIndices.length > 0) {
      break;
    }
  }

  if (matchedIndices.length === 0) return { matched: false };

  const draftLines: string[] = [];

  for (const idx of matchedIndices) {
    const m = lines[idx]!.match(OMP_RAIL_OR_FIELD);
    const content = (m?.[1] ?? m?.[2] ?? "").trim();

    if (content) draftLines.push(content);
  }

  const joined = draftLines.join("\n").trim();
  const draft = isPlaceholderText(joined) ? "" : joined;

  return {
    matched: true,
    result: {
      confidence: draft ? 0.9 : 0.7,
      draft,
      context: extractContextBefore(lines, matchedIndices[0]!, options),
      reason: draft
        ? "Extracted draft from OMP rail/field composer."
        : "Matched OMP rail/field composer (empty or placeholder).",
    },
  };
}

export const ompAdapter: AgentAdapter = {
  id: "omp",
  displayName: "Oh My Pi (OMP)",

  detect(snapshot: TerminalSnapshot): number {
    const signals = getProcessSignals(snapshot);
    let score = 0;

    if (
      signals.some(
        (s) =>
          /(^|[/\s-])omp(\s|$)/.test(s) ||
          s.includes("@oh-my-pi") ||
          s.includes("oh-my-pi"),
      )
    ) {
      score += 0.92;
    }

    if (snapshot.title && /^\s*π\s*>/.test(snapshot.title)) {
      score += 0.2;
    }

    const tail = getTailText(snapshot.screenText, 12);

    if (/π\s*>\s*◉|run:\s*omp update/i.test(tail)) {
      score += 0.15;
    }

    return Math.min(1, score);
  },

  extract(snapshot: TerminalSnapshot, options?: ExtractOptions) {
    const lines = splitLines(snapshot.screenText);

    const band = extractOmpBand(lines, options);

    if (band.matched) return band.result;

    const compactBox = extractOmpCompactBox(lines, options);

    if (compactBox.matched) return compactBox.result;

    const boxed = extractBetweenBoxBorders(lines, PROMPT_MARKER, 18);

    if (boxed.matched) {
      return {
        confidence: boxed.draft ? 0.9 : 0.7,
        draft: boxed.draft,
        context: extractContextBefore(lines, boxed.startIndex, options),
        reason: boxed.draft
          ? "Extracted draft from OMP boxed composer."
          : "Matched OMP boxed composer (empty or placeholder).",
      };
    }

    const railOrField = extractOmpRailOrField(lines, options);

    if (railOrField.matched) return railOrField.result;

    return extractDividerOrTail(lines, PROMPT_MARKER, options, {
      dividerDraftConfidence: 0.85,
      dividerEmptyConfidence: 0.65,
      tailDraftConfidence: 0.55,
      dividerDraftReason: "Extracted draft from OMP divider composer.",
      dividerEmptyReason: "Matched OMP composer region (empty or placeholder).",
      tailDraftReason: "Extracted draft from bottom OMP prompt marker.",
      noComposerReason: "No OMP prompt composer found.",
    });
  },

  clearSequence: defaultClearSequence,
};

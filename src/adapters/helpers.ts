import type {
  ClearSequence,
  ExtractOptions,
  ExtractionResult,
  TerminalSnapshot,
} from "../types.ts";

export function getProcessSignals(snapshot: TerminalSnapshot): string[] {
  const signals: string[] = [];
  const fg = snapshot.process?.foreground;

  if (fg) {
    if (fg.name) signals.push(fg.name.toLowerCase());

    if (fg.argv0) signals.push(fg.argv0.toLowerCase());

    if (fg.script) signals.push(fg.script.toLowerCase());

    if (fg.invoked_path) signals.push(fg.invoked_path.toLowerCase());

    if (fg.path) signals.push(fg.path.toLowerCase());
  }

  if (snapshot.title) signals.push(snapshot.title.toLowerCase());

  return signals;
}

export function splitLines(screenText: string): string[] {
  const lines = screenText
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((l) => l.trimEnd());
  while (lines.length > 0 && lines[lines.length - 1]!.trim() === "") {
    lines.pop();
  }
  return lines;
}

export function getTailText(screenText: string, maxLines: number): string {
  return splitLines(screenText).slice(-maxLines).join("\n");
}

export function isDividerLine(line: string): boolean {
  const trimmed = line.trim();

  if (trimmed.length < 10) return false;

  if (/^[─━═\-_╭╮╰╯┌┐└┘┬┴┼]+$/.test(trimmed)) return true;

  // Match labeled dividers such as "──────────────────── ctx 0% ──"
  if (/^[─━═]{6,}.*[─━═]{2,}$/.test(trimmed)) {
    const ruleChars = (trimmed.match(/[─━═]/g) ?? []).length;
    return ruleChars / trimmed.length >= 0.6;
  }

  return false;
}

const STATUS_FOOTER_PATTERNS = [
  /^\s*[╭╰][─━]\s*(?:●|CTX\b|QUOTA\b|◆|✦)/,
  /●\s*(?:READY|WORKING|BUSY|IDLE|就绪|运行中|空闲)(?=$|[\s·│◆])/,
  /\bCTX\s*[·.█░]/,
  /\bQUOTA\s*[▇▆▅▄▃▂▁]/,
  /shift\+tab to cycle|\bf2 to view\b|←\s*for agents|\?\s*for shortcuts|\besc to dismiss\b/i,
  /^\s*Auto mode:\s*edits\b/i,
  /^\s*⚠\s*\d+\s*warning/i,
  /\b\d+%\s*context left\b/i,
  /^\s*pi-lens\b/i,
  /^\s*📁\s+.*⎇/,
  /[█░]{4,}\s+\d+(?:\.\d+)?%/,
  /^\s*🔌\s*MCP:/,
  /^\s*π\s*>\s*◉/,
];

export function isStatusFooterLine(line: string): boolean {
  const trimmed = line.trim();

  if (!trimmed) return false;

  if (isDividerLine(trimmed)) return true;

  return STATUS_FOOTER_PATTERNS.some((pattern) => pattern.test(trimmed));
}

export function isBoxBorderLine(line: string): boolean {
  const trimmed = line.trim();

  if (trimmed.length < 8) return false;

  return /^[╭╰┌└][─━═]+[╮╯┐┘]$/.test(trimmed);
}

export function stripBoxBorders(line: string): string {
  const trimmed = line.trim();

  if (
    (trimmed.startsWith("│") && trimmed.endsWith("│")) ||
    (trimmed.startsWith("┃") && trimmed.endsWith("┃")) ||
    (trimmed.startsWith("|") && trimmed.endsWith("|") && trimmed.length > 2)
  ) {
    return trimmed.slice(1, -1).trim();
  }

  return trimmed;
}

export function extractContextBefore(
  lines: string[],
  endIndex: number,
  options?: ExtractOptions,
): string {
  const maxLines = options?.contextLines ?? 30;
  const maxChars = options?.maxContextChars ?? 4000;
  const safeEnd = Math.max(0, Math.min(endIndex, lines.length));
  const start = Math.max(0, safeEnd - maxLines);
  const chunk = lines.slice(start, safeEnd).join("\n").trim();

  if (chunk.length <= maxChars) return chunk;

  return chunk.slice(chunk.length - maxChars);
}

export function isPlaceholderText(text: string): boolean {
  const t = text.trim().toLowerCase();

  if (!t) return true;

  const known = [
    "ask anything",
    "ask codex",
    "type a message",
    "type your message",
    "send a message",
    "write a prompt",
    "enter a prompt",
    'try "',
    "help for shortcuts",
    "what should we build",
    "describe a task",
    "update available",
    "package updates available",
  ];
  return known.some((prefix) => t.startsWith(prefix));
}

export function extractBetweenBottomDividers(
  lines: string[],
  promptMarkerRegex: RegExp,
  maxScanFromBottom = 18,
): { startIndex: number; endIndex: number; draft: string; matched: boolean } {
  const minIndex = Math.max(0, lines.length - maxScanFromBottom);
  const dividers: number[] = [];

  for (let i = lines.length - 1; i >= minIndex; i--) {
    if (isDividerLine(lines[i]!)) {
      dividers.push(i);

      if (dividers.length === 2) break;
    }
  }

  if (dividers.length >= 2) {
    const bottomDiv = dividers[0]!;
    const topDiv = dividers[1]!;
    const inner = lines.slice(topDiv + 1, bottomDiv);
    const cleaned = extractPromptLines(inner, promptMarkerRegex);
    return {
      startIndex: topDiv,
      endIndex: bottomDiv,
      draft: cleaned,
      matched: true,
    };
  }

  if (dividers.length === 1) {
    const onlyDiv = dividers[0]!;
    const after = lines.slice(onlyDiv + 1);
    const cleaned = extractPromptLines(after, promptMarkerRegex);

    if (cleaned) {
      return {
        startIndex: onlyDiv,
        endIndex: lines.length,
        draft: cleaned,
        matched: true,
      };
    }
  }

  return { startIndex: lines.length, endIndex: lines.length, draft: "", matched: false };
}

export function extractPromptLines(
  rawLines: string[],
  markerRegex: RegExp,
  options?: { allowUnmarked?: boolean },
): string {
  const allowUnmarked = options?.allowUnmarked ?? true;
  const nonEmpty: string[] = [];

  for (const raw of rawLines) {
    const stripped = stripBoxBorders(raw);

    if (stripped.length > 0) nonEmpty.push(stripped);
  }

  if (nonEmpty.length === 0) return "";

  const result: string[] = [];
  const fallback: string[] = [];
  let started = false;

  for (const line of nonEmpty) {
    if (isStatusFooterLine(line)) {
      if (started || fallback.length > 0) break;

      continue;
    }

    if (!started) {
      const m = line.match(markerRegex);

      if (m) {
        started = true;
        const firstLine = line.slice(m[0].length).trim();

        if (firstLine) result.push(firstLine);
      } else if (allowUnmarked) {
        fallback.push(line.trim());
      }
    } else {
      result.push(line.trim());
    }
  }

  const joined = (started ? result : allowUnmarked ? fallback : []).join("\n").trim();
  return isPlaceholderText(joined) ? "" : joined;
}

export function extractBetweenBoxBorders(
  lines: string[],
  promptMarkerRegex: RegExp,
  maxScanFromBottom = 18,
): { startIndex: number; endIndex: number; draft: string; matched: boolean } {
  const minIndex = Math.max(0, lines.length - maxScanFromBottom);
  let bottomBorder = -1;
  let topBorder = -1;

  for (let i = lines.length - 1; i >= minIndex; i--) {
    if (isBoxBorderLine(lines[i]!)) {
      if (bottomBorder === -1) {
        bottomBorder = i;
      } else {
        topBorder = i;
        break;
      }
    }
  }

  if (topBorder !== -1 && bottomBorder !== -1) {
    const draft = extractPromptLines(lines.slice(topBorder + 1, bottomBorder), promptMarkerRegex);
    return {
      startIndex: topBorder,
      endIndex: bottomBorder,
      draft,
      matched: true,
    };
  }

  return { startIndex: lines.length, endIndex: lines.length, draft: "", matched: false };
}

export function extractDividerOrTail(
  lines: string[],
  promptMarkerRegex: RegExp,
  options: ExtractOptions | undefined,
  labels: {
    dividerDraftConfidence: number;
    dividerEmptyConfidence: number;
    tailDraftConfidence: number;
    dividerDraftReason: string;
    dividerEmptyReason: string;
    tailDraftReason: string;
    noComposerReason: string;
  },
): Omit<ExtractionResult, "agent"> {
  const region = extractBetweenBottomDividers(lines, promptMarkerRegex, 20);

  if (region.matched) {
    return {
      confidence: region.draft ? labels.dividerDraftConfidence : labels.dividerEmptyConfidence,
      draft: region.draft,
      context: extractContextBefore(lines, region.startIndex, options),
      reason: region.draft ? labels.dividerDraftReason : labels.dividerEmptyReason,
    };
  }

  const tailStart = Math.max(0, lines.length - 8);
  const draft = extractPromptLines(lines.slice(tailStart), promptMarkerRegex, {
    allowUnmarked: false,
  });

  return {
    confidence: draft ? labels.tailDraftConfidence : 0.2,
    draft,
    context: extractContextBefore(lines, tailStart, options),
    reason: draft ? labels.tailDraftReason : labels.noComposerReason,
  };
}

export const DEFAULT_CLEAR_BYTES = "\u0005\u0015";

export function defaultClearSequence(): ClearSequence {
  return {
    bytes: DEFAULT_CLEAR_BYTES,
    description: "Ctrl+E, Ctrl+U (clear line)",
  };
}

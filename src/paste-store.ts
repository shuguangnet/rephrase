import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runProcess } from "./process.ts";
import { extractCollapsedChips } from "./tokens.ts";

export interface TextPasteEntry {
  id: string;
  kind: "text";
  createdAt: number;
  text: string;
  lineCount: number;
  charCount: number;
}

export interface ImagePasteEntry {
  id: string;
  kind: "image";
  createdAt: number;
  imagePath: string;
}

export type PasteEntry = TextPasteEntry | ImagePasteEntry;

export interface ParsedCollapsedChip {
  token: string;
  kind: "text" | "image";
  index?: number;
  hintLines?: number;
  hintChars?: number;
}

export interface ResolvedTextChip {
  token: string;
  text: string;
  entryId: string;
}

export interface ResolvedImageChip {
  token: string;
  imagePath: string;
  entryId: string;
}

export interface ChipResolutionResult {
  textChips: ResolvedTextChip[];
  imageChips: ResolvedImageChip[];
  unresolvedChips: string[];
}

const DEFAULT_TTL_MS = 2 * 60 * 60 * 1000;
const MAX_HISTORY_ENTRIES = 30;

export function getPasteCacheDir(terminalId: string): string {
  const root = process.env.REPHRASE_PASTE_CACHE_DIR?.trim() || join(tmpdir(), "rephrase-pastes");
  const safeId = terminalId.replace(/[^a-zA-Z0-9_-]/g, "_") || "default";
  return join(root, safeId);
}

export function getPasteHistoryPath(terminalId: string): string {
  return join(getPasteCacheDir(terminalId), "history.json");
}

function writeHistoryAtomic(filePath: string, entries: PasteEntry[]): void {
  mkdirSync(join(filePath, ".."), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmpPath, JSON.stringify(entries, null, 2), { encoding: "utf8", mode: 0o600 });
  renameSync(tmpPath, filePath);
}

export function loadPasteHistory(terminalId: string, now = Date.now()): PasteEntry[] {
  const filePath = getPasteHistoryPath(terminalId);

  if (!existsSync(filePath)) return [];

  try {
    const parsed = JSON.parse(readFileSync(filePath, "utf8")) as unknown;

    if (!Array.isArray(parsed)) return [];

    return parsed.filter((item): item is PasteEntry => {
      if (!item || typeof item !== "object") return false;

      const entry = item as Partial<PasteEntry>;

      if (typeof entry.createdAt !== "number" || now - entry.createdAt > DEFAULT_TTL_MS) {
        return false;
      }

      if (entry.kind === "text") {
        return typeof entry.text === "string" && entry.text.length > 0;
      }

      if (entry.kind === "image") {
        return typeof entry.imagePath === "string" && existsSync(entry.imagePath);
      }

      return false;
    });
  } catch {
    return [];
  }
}

export function appendTextPaste(
  terminalId: string,
  text: string,
  now = Date.now(),
): TextPasteEntry | null {
  const normalized = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");

  if (!normalized.trim()) return null;

  const history = loadPasteHistory(terminalId, now);
  const last = history[history.length - 1];

  if (last && last.kind === "text" && last.text === normalized && now - last.createdAt < 1500) {
    return last;
  }

  const entry: TextPasteEntry = {
    id: `txt-${now}-${Math.random().toString(36).slice(2, 8)}`,
    kind: "text",
    createdAt: now,
    text: normalized,
    lineCount: normalized.split("\n").length,
    charCount: normalized.length,
  };

  history.push(entry);
  const trimmed = history.slice(-MAX_HISTORY_ENTRIES);
  writeHistoryAtomic(getPasteHistoryPath(terminalId), trimmed);
  return entry;
}

export function appendImagePaste(
  terminalId: string,
  imagePath: string,
  now = Date.now(),
): ImagePasteEntry | null {
  if (!imagePath || !existsSync(imagePath)) return null;

  const history = loadPasteHistory(terminalId, now);
  const entry: ImagePasteEntry = {
    id: `img-${now}-${Math.random().toString(36).slice(2, 8)}`,
    kind: "image",
    createdAt: now,
    imagePath,
  };

  history.push(entry);
  const trimmed = history.slice(-MAX_HISTORY_ENTRIES);

  // Clean up expired image files no longer referenced
  const keptPaths = new Set(
    trimmed.filter((e): e is ImagePasteEntry => e.kind === "image").map((e) => e.imagePath),
  );
  for (const old of history) {
    if (old.kind === "image" && !keptPaths.has(old.imagePath)) {
      try {
        unlinkSync(old.imagePath);
      } catch {
        // ignore cleanup errors
      }
    }
  }

  writeHistoryAtomic(getPasteHistoryPath(terminalId), trimmed);
  return entry;
}

export function parseCollapsedChip(token: string): ParsedCollapsedChip {
  const lower = token.toLowerCase();
  const isImage = /\[(?:image|pasted\s+image)/i.test(lower);
  const indexMatch = token.match(/#\s*(\d+)/);
  const linesMatch = token.match(/\+?\s*(\d+)\s*lines?\b/i);
  const charsMatch = token.match(/(\d+)\s*chars?\b/i);

  return {
    token,
    kind: isImage ? "image" : "text",
    index: indexMatch ? Number(indexMatch[1]) : undefined,
    hintLines: linesMatch ? Number(linesMatch[1]) : undefined,
    hintChars: charsMatch ? Number(charsMatch[1]) : undefined,
  };
}

function matchesTextHint(chip: ParsedCollapsedChip, entry: TextPasteEntry): boolean {
  if (chip.hintLines !== undefined) {
    const exact = Math.abs(entry.lineCount - chip.hintLines) <= 3;
    const extraLines = Math.abs(entry.lineCount - 1 - chip.hintLines) <= 3;
    return exact || extraLines;
  }

  if (chip.hintChars !== undefined) {
    const tolerance = Math.max(20, Math.ceil(chip.hintChars * 0.12));
    return Math.abs(entry.charCount - chip.hintChars) <= tolerance;
  }

  return entry.lineCount >= 2 || entry.charCount >= 80;
}

export function resolveCollapsedChips(
  draft: string,
  history: readonly PasteEntry[],
): ChipResolutionResult {
  const rawChips = extractCollapsedChips(draft);

  if (rawChips.length === 0) {
    return { textChips: [], imageChips: [], unresolvedChips: [] };
  }

  const parsedChips = rawChips.map(parseCollapsedChip);
  const textChipList = parsedChips.filter((c) => c.kind === "text");
  const imageChipList = parsedChips.filter((c) => c.kind === "image");

  const textEntries = history.filter((e): e is TextPasteEntry => e.kind === "text");
  const imageEntries = history.filter(
    (e): e is ImagePasteEntry => e.kind === "image" && existsSync(e.imagePath),
  );

  const usedEntryIds = new Set<string>();
  const resolvedTextMap = new Map<string, ResolvedTextChip>();
  const resolvedImageMap = new Map<string, ResolvedImageChip>();
  const unresolvedChips: string[] = [];

  // Match text chips from last to first so newer pastes bind to later chips in order
  let searchEnd = textEntries.length - 1;
  for (let i = textChipList.length - 1; i >= 0; i--) {
    const chip = textChipList[i]!;
    let matchedIdx = -1;

    for (let j = searchEnd; j >= 0; j--) {
      const entry = textEntries[j]!;

      if (usedEntryIds.has(entry.id)) continue;

      if (matchesTextHint(chip, entry)) {
        matchedIdx = j;
        break;
      }
    }

    // Fallback: match the most recent unused substantial paste in order
    if (matchedIdx === -1) {
      for (let j = searchEnd; j >= 0; j--) {
        const entry = textEntries[j]!;

        if (usedEntryIds.has(entry.id)) continue;

        if (entry.lineCount >= 2 || entry.charCount >= 40) {
          matchedIdx = j;
          break;
        }
      }
    }

    if (matchedIdx !== -1) {
      const entry = textEntries[matchedIdx]!;
      usedEntryIds.add(entry.id);
      searchEnd = matchedIdx - 1;
      resolvedTextMap.set(chip.token, {
        token: chip.token,
        text: entry.text,
        entryId: entry.id,
      });
    } else {
      unresolvedChips.push(chip.token);
    }
  }

  // Match image chips from last to first
  let imgEnd = imageEntries.length - 1;
  for (let i = imageChipList.length - 1; i >= 0; i--) {
    const chip = imageChipList[i]!;
    let matchedIdx = -1;

    for (let j = imgEnd; j >= 0; j--) {
      const entry = imageEntries[j]!;

      if (!usedEntryIds.has(entry.id)) {
        matchedIdx = j;
        break;
      }
    }

    if (matchedIdx !== -1) {
      const entry = imageEntries[matchedIdx]!;
      usedEntryIds.add(entry.id);
      imgEnd = matchedIdx - 1;
      resolvedImageMap.set(chip.token, {
        token: chip.token,
        imagePath: entry.imagePath,
        entryId: entry.id,
      });
    } else {
      unresolvedChips.push(chip.token);
    }
  }

  const textChips: ResolvedTextChip[] = [];
  const imageChips: ResolvedImageChip[] = [];

  for (const chip of parsedChips) {
    const t = resolvedTextMap.get(chip.token);

    if (t) textChips.push(t);

    const img = resolvedImageMap.get(chip.token);

    if (img) imageChips.push(img);
  }

  return {
    textChips,
    imageChips,
    unresolvedChips: parsedChips
      .map((c) => c.token)
      .filter((token) => unresolvedChips.includes(token)),
  };
}

export function hydrateCollapsedTextChips(
  text: string,
  textChips: readonly ResolvedTextChip[],
): string {
  let result = text;

  for (const chip of textChips) {
    if (result.includes(chip.token)) {
      result = result.replaceAll(chip.token, chip.text);
    } else {
      result = `${result.trimEnd()}\n\n${chip.text}`;
    }
  }

  return result;
}

export function stripDeadImageChips(
  text: string,
  imageChips: readonly ResolvedImageChip[],
): string {
  let result = text;

  for (const chip of imageChips) {
    result = result.replaceAll(chip.token, "");
  }

  return result
    .replace(/\n\nAttachments \/ Mentions:\s*$/i, "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const MACOS_CAPTURE_CLIPBOARD_JXA = `
ObjC.import("AppKit");
ObjC.import("Foundation");

function run(argv) {
  const outImagePath = argv[0];
  const pb = $.NSPasteboard.generalPasteboard;
  const types = ObjC.unwrap(pb.types || $()).map(function (t) { return ObjC.unwrap(t); });

  const hasImage = types.indexOf("public.png") !== -1 || types.indexOf("public.tiff") !== -1;
  const hasPlainText = types.indexOf("public.utf8-plain-text") !== -1 || types.indexOf("NSStringPboardType") !== -1;

  if (hasImage && !hasPlainText) {
    const img = $.NSImage.alloc.initWithPasteboard(pb);
    if (img && !img.isNil()) {
      const tiff = img.TIFFRepresentation;
      if (tiff && !tiff.isNil()) {
        const rep = $.NSBitmapImageRep.imageRepWithData(tiff);
        if (rep && !rep.isNil()) {
          const png = rep.representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $.NSDictionary.dictionary);
          if (png && !png.isNil()) {
            png.writeToFileAtomically(outImagePath, true);
            return JSON.stringify({ kind: "image", imagePath: outImagePath });
          }
        }
      }
    }
  }

  const str = pb.stringForType($.NSPasteboardTypeString);
  if (str && !str.isNil()) {
    const text = ObjC.unwrap(str);
    if (text && text.length > 0) {
      return JSON.stringify({ kind: "text", text: text });
    }
  }

  if (hasImage) {
    const img = $.NSImage.alloc.initWithPasteboard(pb);
    if (img && !img.isNil()) {
      const tiff = img.TIFFRepresentation;
      if (tiff && !tiff.isNil()) {
        const rep = $.NSBitmapImageRep.imageRepWithData(tiff);
        if (rep && !rep.isNil()) {
          const png = rep.representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $.NSDictionary.dictionary);
          if (png && !png.isNil()) {
            png.writeToFileAtomically(outImagePath, true);
            return JSON.stringify({ kind: "image", imagePath: outImagePath });
          }
        }
      }
    }
  }

  return JSON.stringify({ kind: "empty" });
}
`;

const MACOS_WRITE_IMAGE_CLIPBOARD_JXA = `
ObjC.import("AppKit");

function run(argv) {
  const imagePath = argv[0];
  const img = $.NSImage.alloc.initWithContentsOfFile(imagePath);
  if (!img || img.isNil()) {
    throw new Error("Failed to load image: " + imagePath);
  }
  const pb = $.NSPasteboard.generalPasteboard;
  pb.clearContents;
  const ok = pb.writeObjects($.NSArray.arrayWithObject(img));
  if (!ok) {
    throw new Error("Failed to write image to pasteboard");
  }
  return "ok";
}
`;

export async function recordClipboardPaste(terminalId: string): Promise<PasteEntry | null> {
  const dir = getPasteCacheDir(terminalId);
  mkdirSync(dir, { recursive: true });
  const now = Date.now();
  const outImagePath = join(dir, `img-${now}-${Math.random().toString(36).slice(2, 6)}.png`);

  if (process.platform === "darwin") {
    const stdout = await runProcess([
      "/usr/bin/osascript",
      "-l",
      "JavaScript",
      "-e",
      MACOS_CAPTURE_CLIPBOARD_JXA,
      outImagePath,
    ]);
    const result = JSON.parse(stdout.trim() || '{"kind":"empty"}') as
      | { kind: "text"; text: string }
      | { kind: "image"; imagePath: string }
      | { kind: "empty" };

    if (result.kind === "image") {
      return appendImagePaste(terminalId, result.imagePath, now);
    }

    if (result.kind === "text") {
      return appendTextPaste(terminalId, result.text, now);
    }

    return null;
  }

  // Linux fallback: text clipboard only
  const pasteBin = Bun.which("wl-paste") ? ["wl-paste", "--no-newline"] : ["xclip", "-o", "-selection", "clipboard"];
  const text = await runProcess(pasteBin).catch(() => "");
  return appendTextPaste(terminalId, text, now);
}

export async function writeImageToClipboard(imagePath: string): Promise<void> {
  if (process.platform !== "darwin") {
    throw new Error("Re-attaching clipboard images is currently supported on macOS only.");
  }

  await runProcess([
    "/usr/bin/osascript",
    "-l",
    "JavaScript",
    "-e",
    MACOS_WRITE_IMAGE_CLIPBOARD_JXA,
    imagePath,
  ]);
}

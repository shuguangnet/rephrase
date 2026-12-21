const MENTION_REGEX = /(?<!\S)@[A-Za-z0-9_./:-]+(?:\.[A-Za-z0-9_]+)?/g;
const CHIP_REGEX =
  /\[(?:image|pasted(?:\s+(?:text|image|file|content))?|file|attachment)[^\]]*\]/gi;
const COLLAPSED_CHIP_REGEX =
  /\[(?:pasted(?:\s+(?:text|image|file|content))?(?:\s+[^\]]*)?|image\s*#?\d+[^\]]*|attachment\s*#?\d+[^\]]*)\]/gi;
const LEADING_SLASH_REGEX = /^(\/[a-zA-Z][\w:-]*)(?=\s|$)/;

export function extractCollapsedChips(draft: string): string[] {
  const seen = new Set<string>();
  const chips: string[] = [];

  for (const m of draft.matchAll(COLLAPSED_CHIP_REGEX)) {
    const token = m[0].trim();

    if (!token || seen.has(token)) continue;

    seen.add(token);
    chips.push(token);
  }

  return chips;
}

export function formatCollapsedChipsGuardError(chips: string[]): string {
  return (
    `Refusing to replace draft in place because it contains collapsed paste/image chip(s): ${chips.join(", ")}. ` +
    "Clearing the terminal composer would permanently discard their hidden content. " +
    "Rewrite your instruction before pasting long text, save long text to a file and reference it via @file, or pass --force to replace anyway."
  );
}

export function extractPreservedTokens(draft: string): string[] {
  const seen = new Set<string>();
  const tokens: string[] = [];

  const add = (token: string) => {
    const trimmed = token.trim();

    if (!trimmed || seen.has(trimmed)) return;

    seen.add(trimmed);
    tokens.push(trimmed);
  };

  const slashMatch = draft.trimStart().match(LEADING_SLASH_REGEX);

  if (slashMatch?.[1]) add(slashMatch[1]);

  for (const m of draft.matchAll(CHIP_REGEX)) {
    add(m[0]);
  }

  for (const m of draft.matchAll(MENTION_REGEX)) {
    const cleaned = m[0].replace(/[.,;:!?)]+$/, "");

    if (cleaned.length > 1) add(cleaned);
  }

  return tokens;
}

export function ensurePreservedTokens(
  original: string,
  improved: string,
): { text: string; tokens: string[]; restored: string[] } {
  const tokens = extractPreservedTokens(original);

  if (tokens.length === 0) {
    return { text: improved, tokens: [], restored: [] };
  }

  const restored: string[] = [];
  let text = improved.trim();

  const leadingSlash = original.trimStart().match(LEADING_SLASH_REGEX)?.[1];

  if (leadingSlash && !text.startsWith(leadingSlash) && !text.includes(leadingSlash)) {
    text = `${leadingSlash} ${text}`;
    restored.push(leadingSlash);
  }

  const missingInline: string[] = [];
  for (const token of tokens) {
    if (token === leadingSlash) continue;

    if (!text.includes(token)) {
      missingInline.push(token);
      restored.push(token);
    }
  }

  if (missingInline.length > 0) {
    text = `${text}\n\nAttachments / Mentions: ${missingInline.join(" ")}`;
  }

  return { text, tokens, restored };
}

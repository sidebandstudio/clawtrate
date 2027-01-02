// A bot's memory file as short plain items (#1441). The file stays the gateway's: an item is a
// range of it, and a change rewrites that range alone, so every other byte, the template's
// included, stays as it was.
//
// A block is a heading, an HTML comment, a fenced block, or a run of lines up to a blank line or one
// with only `§`, which Hermes writes between two notes; each top-level list entry starts a block of
// its own. Headings and comments are structure, not items. A block whose text is one of the
// template's own blocks is template, not an item: the gateway writes USER.md from its template,
// front matter removed, and ships no template for MEMORY.md, in each pinned version.

/** USER.md as OpenClaw 2026.10.6 writes it (`docs/reference/templates/USER.md`, its body). */
const USER_2026_10 = `# USER.md - User Model

Store stable user preferences and profile facts as directives that can guide future sessions.

Use one directive per entry:

\`\`\`md
<!-- observed: YYYY-MM-DD | status: active -->

- Prefer concise progress updates during implementation work.
\`\`\`

- Begin each directive with an imperative such as \`Always\`, \`Never\`, or \`Prefer\`.
- Record the observation date and either \`active\` or \`superseded\` on the metadata line.
- When a preference changes, mark the old entry \`superseded\` and rewrite the active directive in place. Never append a contradictory active directive.
- Keep stable communication style, relationships, and active-project context here. Put durable non-profile facts and decisions in \`MEMORY.md\`.
- Save this file at the workspace root as \`USER.md\`. It loads every session with a separate 4,000-character budget.

## Directives

Replace the example below with a real directive and a real observation date before you save this file. Never leave a placeholder directive \`active\`.

<!-- observed: YYYY-MM-DD | status: active -->

- Prefer ...

## Related

- [Agent workspace](/concepts/agent-workspace)
`;

/** USER.md as OpenClaw 2026.11.10, 2026.11.11 and 2026.11.12 write it (the same body in each). */
const USER_2026_11 = `# USER.md - User Model

Store stable user preferences and profile facts as directives that can guide future sessions.

Use one directive per entry:

\`\`\`md
- Prefer concise progress updates during implementation work.
\`\`\`

- Begin each directive with an imperative such as \`Always\`, \`Never\`, or \`Prefer\`.
- Keep only current directives; no date or status metadata is required.
- When a preference changes, replace the old directive in place. If history matters, record it with its observation date in \`memory/YYYY-MM-DD.md\`, not here.
- Keep stable communication style, relationships, and active-project context here. Put durable non-profile facts and decisions in \`MEMORY.md\`.
- Save this file at the workspace root as \`USER.md\`. It loads every session with a separate 4,000-character budget. All text counts, including comments and history; the loader does not filter them.

## Directives

Replace the example below with a real directive before you save this file. Never leave a placeholder directive.

- Prefer ...

## Related

- [Agent workspace](/concepts/agent-workspace)
`;

/** One item: its range in the file, the list mark it keeps on a change, and its plain text. */
export type MemoryItem = { start: number; end: number; lead: string; text: string };

export type Block = { start: number; end: number; kind: "text" | "heading" | "comment" | "fence" };

export const LIST = /^(?:[-*+]|\d+[.)])[ \t]+/;

const FENCE = /^ {0,3}(`{3,}|~{3,})/;

export function blocks(content: string): Block[] {
  const found: Block[] = [];
  // The block being read, and the fence that closes it when it is a fenced block.
  let open: (Block & { fence: string }) | null = null;
  const close = () => {
    if (open) found.push({ start: open.start, end: open.end, kind: open.kind });
    open = null;
  };
  for (let at = 0; at < content.length;) {
    const lineEnd = content.indexOf("\n", at);
    const next = lineEnd === -1 ? content.length : lineEnd + 1;
    const end =
      lineEnd === -1 ? content.length : content[lineEnd - 1] === "\r" ? lineEnd - 1 : lineEnd;
    const line = content.slice(at, end);
    const trimmed = line.trim();
    const block: (Block & { fence: string }) | null = open;
    if (block?.kind === "fence") {
      block.end = end;
      if (trimmed.startsWith(block.fence) && trimmed.replace(/[`~]/g, "") === "") close();
    } else if (block?.kind === "comment") {
      block.end = end;
      if (line.includes("-->")) close();
    } else if (!trimmed || trimmed === "§") close();
    else if (FENCE.test(line)) {
      close();
      open = { start: at, end, kind: "fence", fence: FENCE.exec(line)?.[1] ?? "```" };
    } else if (/^ {0,3}<!--/.test(line)) {
      close();
      open = { start: at, end, kind: "comment", fence: "" };
      if (line.slice(line.indexOf("<!--") + 4).includes("-->")) close();
    } else if (/^ {0,3}#{1,6}(?:[ \t]|$)/.test(line)) {
      close();
      found.push({ start: at, end, kind: "heading" });
    } else if (!block || LIST.test(line)) {
      close();
      open = { start: at, end, kind: "text", fence: "" };
    } else block.end = end;
    at = next;
  }
  close();
  return found;
}

const raw = (content: string, block: Block) =>
  content.slice(block.start, block.end).replace(/\r/g, "").trim();

/** USER.md's template bodies, one per form the pinned versions write. */
export const USER_TEMPLATES = [USER_2026_10, USER_2026_11] as const;

const TEMPLATE = new Set(
  USER_TEMPLATES.flatMap((template) => blocks(template).map((block) => raw(template, block))),
);

/** `text` without its comments. One with no end is no comment, and then none after it is either. */
export function withoutComments(text: string): string {
  let out = "";
  let at = 0;
  for (;;) {
    const start = text.indexOf("<!--", at);
    const end = start === -1 ? -1 : text.indexOf("-->", start + 4);
    if (end === -1) return out + text.slice(at);
    out += text.slice(at, start);
    at = end + 3;
  }
}

/** `text` with each link and picture as its words alone, `[words](address)`. */
function linkWords(text: string): string {
  let out = "";
  let at = 0;
  let from = 0;
  for (;;) {
    const open = text.indexOf("[", from);
    const close = open === -1 ? -1 : text.indexOf("]", open);
    if (close === -1) return out + text.slice(at);
    from = close + 1;
    if (text[from] !== "(") continue;
    const end = text.indexOf(")", from);
    if (end === -1) return out + text.slice(at);
    const start = open > at && text[open - 1] === "!" ? open - 1 : open;
    out += text.slice(at, start) + text.slice(open + 1, close);
    at = from = end + 1;
  }
}

/** A block's words without Markdown's marks: list mark, heading marks, fences, backticks, links. */
function plain(text: string, kind: Block["kind"]): string {
  let lines = text.split(/\r?\n/);
  if (kind === "fence") {
    const closed = lines.length > 1 && /^\s*(?:`{3,}|~{3,})\s*$/.test(lines.at(-1) ?? "");
    lines = lines.slice(1, closed ? -1 : undefined);
  }
  const words = lines.join("\n").replace(LIST, "");
  return linkWords(withoutComments(words))
    .replace(/`+/g, "")
    .replace(/\*\*|__/g, "")
    .split("\n")
    .map((line) => line.replace(/^ {0,3}#{1,6}[ \t]+/, "").trim())
    .join("\n")
    .trim();
}

/** The file's items, in order: what the template ships, headings and comments are left out. */
export function memoryItems(content: string): MemoryItem[] {
  return blocks(content).flatMap((block) => {
    if (block.kind === "heading" || block.kind === "comment") return [];
    const own = content.slice(block.start, block.end);
    if (TEMPLATE.has(raw(content, block))) return [];
    const text = plain(own, block.kind);
    if (!text) return [];
    const lead = block.kind === "text" ? (LIST.exec(own)?.[0] ?? "") : "";
    return [{ start: block.start, end: block.end, lead, text }];
  });
}

/** Each item as the file holds it, to tell whether two texts have the same ones. */
export const memorySources = (content: string): string[] =>
  memoryItems(content).map(({ start, end }) => content.slice(start, end).trim());

/**
 * An item as the file holds it, without its list mark: what an edit starts from, so a link's
 * target, code marks and a fence's lines are kept unless the person changes them.
 */
export function memoryItemSource(content: string, item: MemoryItem): string {
  return content.slice(item.start + item.lead.length, item.end);
}

/** The file with one item changed to `text`, or removed (with its own line ending) for null. */
export function changeMemoryItem(content: string, item: MemoryItem, text: string | null): string {
  if (text === null) {
    const after = /^\r?\n/.exec(content.slice(item.end))?.[0].length ?? 0;
    return content.slice(0, item.start) + content.slice(item.end + after);
  }
  return content.slice(0, item.start) + item.lead + text.trim() + content.slice(item.end);
}

/**
 * The file with `body` in place of the item's source (`memoryItemSource`), every other byte as it
 * was. Undefined when the file would then not read as before but for that one item: `body` hides,
 * splits or joins a note, or is none itself.
 */
export function editMemoryItem(
  content: string,
  item: MemoryItem,
  body: string,
): string | undefined {
  const next = content.slice(0, item.start + item.lead.length) + body + content.slice(item.end);
  const moved = next.length - content.length;
  const before = memoryItems(content);
  const after = memoryItems(next);
  const at = before.findIndex((each) => each.start === item.start);
  const same = before.every((was, index) => {
    const now = after[index];
    if (now === undefined || now.lead !== was.lead) return false;
    const start = was.start + (index > at ? moved : 0);
    const end = was.end + (index < at ? 0 : moved);
    return now.start === start && now.end === end && (index === at || now.text === was.text);
  });
  return at !== -1 && same && after.length === before.length ? next : undefined;
}

/**
 * Why `editMemoryItem` gives no file: `body` would be several notes, would change another (`others`),
 * or is no one note by itself, such as a heading (`none`).
 */
export function notOneItem(
  content: string,
  item: MemoryItem,
  body: string,
): "several" | "others" | "none" {
  const from = item.start + item.lead.length;
  const after = memoryItems(content.slice(0, from) + body + content.slice(item.end));
  const around = after.filter(({ start }) => start < item.start || start >= from + body.length);
  const others = memoryItems(content).filter(({ start }) => start !== item.start);
  const same = others.every((was, index) => {
    const now = around[index];
    return now?.lead === was.lead && now.text === was.text;
  });
  if (!same || around.length !== others.length) return "others";
  return after.length > around.length + 1 ? "several" : "none";
}

/**
 * Remove one note only if the others still read as before. A bot can leave the line ending
 * in the file when removing it would join the notes on either side of a fenced block.
 */
export function cutMemoryItem(
  content: string,
  item: MemoryItem,
  mode: "remove" | "archive" = "remove",
): string | undefined {
  const whole = memoryItems(content);
  const next = changeMemoryItem(content, item, null);
  if (sameExcept(whole, item, next, content.length - next.length)) return next;
  if (mode !== "archive") return undefined;
  const apart = content.slice(0, item.start) + content.slice(item.end);
  return sameExcept(whole, item, apart, item.end - item.start) ? apart : undefined;
}

/** In either direction, the other notes must still stand in order, shifted only by the gap. */
function sameExcept(whole: MemoryItem[], item: MemoryItem, without: string, cut: number): boolean {
  const rest = whole.filter((each) => each.start !== item.start);
  const after = memoryItems(without);
  const same = rest.every((was, index) => {
    const now = after[index];
    const by = was.start > item.start ? cut : 0;
    return (
      now?.start === was.start - by &&
      now.end === was.end - by &&
      now.lead === was.lead &&
      now.text === was.text
    );
  });
  return same && after.length === rest.length;
}

/** Put one archived block in the gap. A former last line can now need a line ending. */
export function insertMemoryItem(
  content: string,
  at: number,
  block: string,
  text: string,
): string | undefined {
  const left = content.slice(0, at);
  const right = content.slice(at);
  const newline = content.includes("\r\n") ? "\r\n" : "\n";
  const before = left && !left.endsWith("\n") ? newline : "";
  const after = right && !block.endsWith("\n") && !/^\r?\n/.test(right) ? newline : "";
  const next = left + before + block + after + right;
  const whole = memoryItems(next);
  const item = whole.find((each) => each.start === at + before.length);
  if (
    !item ||
    item.text !== text ||
    next.slice(item.start, item.end) !== block.replace(/\r?\n$/, "")
  )
    return undefined;
  return sameExcept(whole, item, content, next.length - content.length) ? next : undefined;
}

/** What sets a new item at the file's end apart from what is there. */
const gapAfter = (content: string, newline = "\n"): string =>
  (content && !content.endsWith("\n") ? newline : "") + (content.trim() ? newline : "");

/** The line break a new item gets: CRLF only where the file has no other. */
const newlineOf = (content: string): string =>
  content.includes("\r\n") && !/[\r\n]/.test(content.replaceAll("\r\n", "")) ? "\r\n" : "\n";

/** The file with a new item at its end; what is already there stays as it was. */
export function addMemoryItem(content: string, text: string): string {
  return content + gapAfter(content) + "- " + text.trim() + "\n";
}

/**
 * The file with `typed` as one new item at its end, every character of it kept (#6451) but its line
 * breaks, which are the file's own: after a list mark, or without one where the mark would break it,
 * as before a fenced block. Otherwise why not: it would be several notes or none, or the file's end
 * hides whatever comes after it (`hidden`).
 */
export function addTypedItem(
  content: string,
  typed: string,
): { next: string } | { refused: "several" | "none" | "hidden" } {
  const newline = newlineOf(content);
  const body = typed.replaceAll("\n", newline);
  const gap = gapAfter(content, newline);
  const start = content.length + gap.length;
  const before = memoryItems(content);
  const probe = "\n- x\n";
  if (memoryItems(content + probe).length !== before.length + 1) return { refused: "hidden" };
  for (const lead of ["- ", ""]) {
    const next = content + gap + lead + body + newline;
    // With one more after it, which an open fence or comment in `body` would take in.
    const after = memoryItems(next + probe);
    const added = after.at(-2);
    if (
      after.length === before.length + 2 &&
      added?.start === start &&
      added.lead === lead &&
      added.end === start + lead.length + body.length
    ) {
      return { next };
    }
  }
  const marked = memoryItems(addMemoryItem(content, body));
  return { refused: marked.length > before.length + 1 ? "several" : "none" };
}

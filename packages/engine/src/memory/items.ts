// A bot's memory file as short plain items (#1441). The file stays the gateway's: an item is a
// range of it, and a change rewrites that range alone, so every other byte, the template's
// included, stays as it was.
//
// A block is a heading, an HTML comment, a fenced block, or a run of lines up to a blank line;
// each top-level list entry starts a block of its own. Headings and comments are structure, not
// items. A block whose text is one of the template's own blocks is template, not an item: the
// gateway writes USER.md from its template, front matter removed, and ships no template for
// MEMORY.md, in each pinned version.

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

type Block = { start: number; end: number; kind: "text" | "heading" | "comment" | "fence" };

const LIST = /^(?:[-*+]|\d+[.)])[ \t]+/;

const FENCE = /^ {0,3}(`{3,}|~{3,})/;

function blocks(content: string): Block[] {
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
    } else if (!trimmed) close();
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

/** A block's words without Markdown's marks: list mark, heading marks, fences, backticks, links. */
function plain(text: string, kind: Block["kind"]): string {
  let lines = text.split(/\r?\n/);
  if (kind === "fence") {
    const closed = lines.length > 1 && /^\s*(?:`{3,}|~{3,})\s*$/.test(lines.at(-1) ?? "");
    lines = lines.slice(1, closed ? -1 : undefined);
  }
  return lines
    .join("\n")
    .replace(LIST, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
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

/** The file with a new item at its end; what is already there stays as it was. */
export function addMemoryItem(content: string, text: string): string {
  const gap = (content && !content.endsWith("\n") ? "\n" : "") + (content.trim() ? "\n" : "");
  return content + gap + "- " + text.trim() + "\n";
}

// One selection, appended in a single write. Keep the exact line behind the words the
// memory list shows, so changing just a link or its marks is an edit too.
import { memoryItems, type MemoryItem } from "./items.ts";
import type { KeptItem } from "./rows.ts";
import { asMessage, BotError, hashText } from "../bots/files.ts";
import { hasForbiddenControlCharacter, type MemorySource } from "../wire/frames.ts";

export interface NoteImport {
  botId: string;
  start: number;
  after: string;
  lines: Map<string, string>;
}

export function selectedNotes(value: unknown) {
  if (
    !Array.isArray(value) ||
    !value.length ||
    value.length > 200 ||
    Buffer.byteLength(JSON.stringify(value)) > 48 * 1024
  ) {
    throw new BotError("invalid", "choose up to 200 notes and 48 KB at a time");
  }
  return value.map((note: unknown) => {
    const { name, text } = (note ?? {}) as { name?: unknown; text?: unknown };
    if (
      typeof name !== "string" ||
      name.length > 255 ||
      /[/\\\r\n]/.test(name) ||
      hasForbiddenControlCharacter(name) ||
      !/^.+\.(txt|md|markdown)$/i.test(name) ||
      typeof text !== "string" ||
      !text.trim() ||
      text !== text.trim() ||
      text.length > 2000 ||
      /[\r\n]/.test(text) ||
      hasForbiddenControlCharacter(text)
    ) {
      throw new BotError("invalid", "choose single lines from text or Markdown files");
    }
    return { name, text };
  });
}

export function appendSelection(
  content: string,
  notes: ReturnType<typeof selectedNotes>,
  existing: Set<string>,
  sources: Map<string, MemorySource>,
) {
  const newline = content.includes("\r\n") ? "\r\n" : "\n";
  const gap = content ? (content.endsWith("\n") ? newline : newline + newline) : "";
  const next = content + gap + notes.map(({ text }) => "- " + text + newline).join("");
  const before = memoryItems(content);
  const after = memoryItems(next);
  if (after.length !== before.length + notes.length) {
    throw new BotError("invalid", "some notes would be hidden in this file");
  }
  for (const [index, { name, text }] of notes.entries()) {
    const added = after[before.length + index]!;
    if (added.start < content.length || next.slice(added.start, added.end) !== "- " + text)
      throw new BotError("invalid", "a note could not be saved as shown");
    const words = added.text.replace(/\s+/g, " ").trim();
    if (existing.has(words))
      throw new BotError(
        "invalid",
        asMessage(`Already in memory: “${words}”. Check your selection.`),
      );
    existing.add(words);
    sources.set(added.text, { by: "person", from: { kind: "file", name } });
  }
  return next;
}

export function importLine(line: string, kept: KeptItem) {
  return hashText(JSON.stringify([line, kept.source, kept.updatedAt]));
}

/** Only remove a line while its own id, original source and bytes still agree.
 * A clean Undo also returns the last line ending to exactly what it was. */
export function withoutSelection(content: string, batch: NoteImport, kept: Map<string, KeptItem>) {
  const items = memoryItems(content);
  const rest: MemoryItem[] = [];
  let start = 0;
  let next = "";
  for (const item of items) {
    const saved = kept.get(item.text);
    if (
      !saved?.entryId ||
      batch.lines.get(saved.entryId) !== importLine(content.slice(item.start, item.end), saved)
    ) {
      rest.push(item);
      continue;
    }
    next += content.slice(start, item.start);
    start = item.end + (/^\r?\n/.exec(content.slice(item.end))?.[0].length ?? 0);
  }
  next += content.slice(start);
  const removed = items.length - rest.length;
  if (removed === batch.lines.size && hashText(content) === batch.after)
    next = content.slice(0, batch.start);
  const after = memoryItems(next);
  if (
    after.length !== rest.length ||
    rest.some((was, index) => {
      const now = after[index]!;
      return content.slice(was.start, was.end) !== next.slice(now.start, now.end);
    })
  )
    throw new BotError("changed", "undo would change another note");
  return { next, removed };
}

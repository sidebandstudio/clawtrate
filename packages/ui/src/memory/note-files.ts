import { memoryItems, memoryItemSource, withoutComments } from "@clawtrate/engine/memory-items";

export type Note = { name: string; text: string; words: string };

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

/** Prefer a sentence end, then a space. Even an unbroken line must fit a memory. */
function splitLong(text: string): string[] {
  const lines: string[] = [];
  let start = 0;
  while (text.length - start > 2000) {
    const part = text.slice(start, start + 2000);
    const sentence = [...part.matchAll(/[.!?。！？](?=\s)/gu)].at(-1)?.index;
    const boundary = sentence === undefined ? part.lastIndexOf(" ") : sentence + 1;
    const end = start + (boundary > 0 ? boundary : /[\uD800-\uDBFF]$/.test(part) ? 1999 : 2000);
    lines.push(text.slice(start, end));
    start = text[end] === " " ? end + 1 : end;
  }
  if (start < text.length) lines.push(text.slice(start));
  return lines;
}

export function notesIn(name: string, content: string): Note[] {
  const text = content.replace(/\r\n?/g, "\n");
  // Text files have one note per line. Markdown keeps a wrapped paragraph or bullet together.
  const parts = /\.txt$/i.test(name)
    ? text.split("\n").map((line) => line.replace(/^\s*(?:[-*+]|\d+[.)])[ \t]+/, ""))
    : memoryItems(text).map((item) => {
        const raw = memoryItemSource(text, item);
        return /^\s*(?:```|~~~)/.test(raw) ? item.text : withoutComments(raw);
      });
  return parts
    .flatMap((part) => splitLong(oneLine(part)))
    .flatMap((line) => {
      const item = memoryItems("- " + line)[0];
      return item ? [{ name, text: line, words: oneLine(item.text) }] : [];
    });
}

export async function readNotes(files: File[]) {
  if (files.reduce((size, file) => size + file.size, 0) > 1024 * 1024)
    throw new Error("Choose up to 1 MB of notes at a time.");
  const notes: Note[] = [];
  for (const file of files) {
    if (!/^.+\.(txt|md|markdown)$/i.test(file.name))
      throw new Error("Choose text or Markdown files.");
    let content: string;
    try {
      content = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());
    } catch {
      throw new Error(`Couldn't read ${file.name}. Choose a UTF-8 text file.`);
    }
    if (content.includes("\0")) throw new Error(`${file.name} isn't a text file.`);
    for (const note of notesIn(file.name, content)) notes.push(note);
  }
  if (!notes.length) throw new Error("No notes found. Choose another file.");
  return notes;
}

export function duplicates(notes: Note[], stored: string[]) {
  const known = new Set(stored.map(oneLine));
  const seen = new Map<string, string>();
  return notes.map(({ words, name }) => {
    if (known.has(words)) return "Already in memory";
    const first = seen.get(words);
    if (first !== undefined) return first === name ? "Repeated in this file" : `Also in ${first}`;
    seen.set(words, name);
    return null;
  });
}

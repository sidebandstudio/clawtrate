// What of a memory file a turn is given when not all of it fits.

import { type Block, blocks, LIST } from "./items.ts";

/** How much of the prose a file opens with is kept when its older notes are left out. */
export const MEMORY_OPENING_MAX_BYTES = 2048;

const bytesOf = (text: string): number => Buffer.byteLength(text);

/**
 * What of a memory file fits in `max` bytes. Of one with notes (list entries, fenced blocks or
 * parts between `§` lines) that is its newest, as new ones go at its end: whole notes, the first
 * under its heading, after the prose the file opens with. One too large by itself never keeps the
 * others out. Free prose keeps its beginning, as does a file only the start of which was read (`cut`).
 */
export function fitMemory(content: string, max: number, cut = false): string {
  if (!cut && bytesOf(content) <= max) return content;
  const all = blocks(content);
  const own = (block: Block) => content.slice(block.start, block.end);
  const parted = /^[ \t]*§[ \t]*\r?$/m.test(content);
  const isNote = (block: Block) =>
    block.kind === "fence" || (block.kind === "text" && (parted || LIST.test(own(block))));
  const first = all.findIndex(isNote);
  if (cut || first === -1) return memoryPrefix(content, max);

  // The heading each block stands below.
  const under: (Block | undefined)[] = [];
  let heading: Block | undefined;
  for (const block of all) {
    under.push(heading);
    if (block.kind === "heading") heading = block;
    else if (bytesOf(`${heading ? own(heading) : ""}\n\n${own(block)}`) > max)
      return fitMemory(content.slice(0, block.start) + content.slice(block.end), max);
  }

  const last = all.findLastIndex((block) => block.kind !== "heading");
  let opening = 0;
  /** The block at `index` and all after it, under its heading unless the opening has that. */
  const from = (index: number) => {
    const lead = under[index];
    const above = lead && lead.start >= opening ? `${own(lead)}\n\n` : "";
    return above + content.slice(all[index]!.start, all[last]!.end);
  };
  const room = Math.min(MEMORY_OPENING_MAX_BYTES, max - bytesOf(`${from(last)}\n\n`));
  let at = 0;
  while (at < first && bytesOf(content.slice(0, all[at]!.end)) <= room) opening = all[at++]!.end;
  const head = opening === 0 ? "" : `${content.slice(0, opening)}\n\n`;
  const left = max - bytesOf(head);
  let kept = from(last);
  for (let index = last - 1; index >= at; index -= 1) {
    if (all[index]!.kind === "heading") continue;
    const more = from(index);
    if (bytesOf(more) > left) break;
    kept = more;
  }
  return head + kept;
}

/**
 * The start of `content` in `max` bytes. A note that continues past them stays out, including its
 * first line. With only free text, keep the last complete line, or the byte prefix for a single
 * long line.
 */
function memoryPrefix(content: string, max: number): string {
  const bytes = Buffer.from(content).subarray(0, max);
  const end = new TextDecoder().decode(bytes, { stream: true }).length;
  const parts = blocks(content);
  const crossing = parts.find((block) => block.start < end && end < block.end);
  if (!crossing || crossing.kind === "heading" || crossing.kind === "comment")
    return content.slice(0, end);
  const notes = parts.some(
    (block) =>
      block.start < end &&
      (block.kind === "fence" ||
        (block.kind === "text" && LIST.test(content.slice(block.start, block.end)))),
  );
  if (notes) return content.slice(0, crossing.start);
  const line = content.lastIndexOf("\n", end);
  return content.slice(0, line > 0 ? line : end);
}

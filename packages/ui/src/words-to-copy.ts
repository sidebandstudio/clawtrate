// What Copy gives other programs of a message's Markdown, on the Mac, Windows and iPhone.
import type { Nodes } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "@clawtrate/engine/gfm";

/** A link to a file in the chat, a bot's setting or its main chat opens only in Clawtrate. */
export const OWN_LINK = /^(?:clawtrate:\/\/file\/|clawtrate-setting:|clawtrate-chat:)/;

/** What of `text` is such a link and not its words: what stands before them and after them. */
function aroundWords(text: string): { start: number; end: number }[] {
  if (!/clawtrate(?::\/\/file\/|-setting:|-chat:)/.test(text)) return [];
  const spans: { start: number; end: number }[] = [];
  let nodes: Nodes[];
  try {
    nodes = [fromMarkdown(text, { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] })];
  } catch {
    // A reply nested too deeply to parse is copied as it was written.
    return [];
  }
  for (let node = nodes.pop(); node; node = nodes.pop()) {
    if ("children" in node) nodes.push(...node.children);
    if ((node.type !== "link" && node.type !== "image") || !OWN_LINK.test(node.url)) continue;
    const start = node.position!.start.offset!;
    const end = node.position!.end.offset!;
    const words = start + (node.type === "image" ? 2 : 1);
    const after = text.lastIndexOf("](", text.lastIndexOf(node.url, end));
    // An address written bare is its own words.
    if (after >= words) spans.push({ start, end: words }, { start: after, end });
  }
  return spans.sort((one, other) => one.start - other.start);
}

/** Where in `text` the character at `at` of its `wordsToCopy` is. */
export function placeOfWord(text: string, at: number): number {
  let place = at;
  for (const { start, end } of aroundWords(text)) {
    if (start > place) break;
    place += end - start;
  }
  return place;
}

/**
 * A message's text, or its part from `from` to `to`, as Copy gives it to other programs: a link that
 * opens only in Clawtrate is its words alone, also where the part begins or ends inside it.
 */
export function wordsToCopy(text: string, from = 0, to = text.length): string {
  let words = "";
  let at = from;
  for (const { start, end } of aroundWords(text)) {
    if (end <= at) continue;
    if (start >= to) break;
    words += text.slice(at, Math.max(at, start));
    at = end;
  }
  // Only the address selected: that is what was asked for.
  return words + text.slice(at, Math.max(at, to)) || text.slice(from, to);
}

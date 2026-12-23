// One answer as the posts Slack or Discord take (#4187): whole and in order, cut where a reader
// would pause, and never inside a link or a character. A code block that has to be cut is closed in
// one post and opened again in the next.

/** An open code block: its first line, and the marks that close it. */
interface Fence {
  line: string;
  marks: string;
}

const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
/** A link in Markdown, a bare address, or a short run of code. */
const WHOLE = /!?\[[^\]\n]*\]\([^)\s]*(?:\s+"[^"\n]*")?\)|<[^>\s]+>|https?:\/\/\S+|`[^`\n]+`/g;
/** What stands between two posts: the lines left empty by the cut, or the space of one in a line. */
const GAP = /^(?:[ \t]*\n)+|^[ \t]+/;
/** The longest first line of a code block that is said again in the next post. */
const FENCE_LINE_MAX = 40;

/** The code block open after `line`, given the one open before it. */
function after(line: string, open: Fence | undefined): Fence | undefined {
  const [, marks = "", info = ""] = FENCE.exec(line) ?? [];
  if (marks === "") return open;
  if (open === undefined) {
    if (marks.startsWith("`") && info.includes("`")) return undefined;
    return { line: line.length > FENCE_LINE_MAX ? marks : line.trim(), marks };
  }
  return marks.startsWith(open.marks) && info.trim() === "" ? undefined : open;
}

/** The last place at or before `room` where `text` may be cut: more than 0. */
function cutOf(text: string, room: number, open: Fence | undefined): number {
  const whole = [...text.slice(0, room + 4096).matchAll(WHOLE)].map(
    (each) => [each.index, each.index + each[0].length] as const,
  );
  const free = (at: number): boolean => !whole.some(([from, to]) => from < at && at < to);
  // The ends of lines, and which of them end a paragraph outside code.
  let [paragraph, line, sentence, word] = [0, 0, 0, 0];
  let fence = open;
  for (let from = 0; from < text.length && from <= room;) {
    const end = text.indexOf("\n", from);
    const to = end === -1 ? text.length : end;
    const before = fence;
    fence = after(text.slice(from, to), fence);
    if (to > room) {
      if (fence === undefined && before === undefined) {
        const said = text.slice(from, room + 1);
        for (const each of said.matchAll(/[.!?…][)"'”’\]*_]*(?=\s)|[。！？]/g)) {
          const at = from + each.index + each[0].length;
          if (at <= room && free(at)) sentence = at;
        }
      }
      for (let at = room; at > from; at--) {
        if (/\s/.test(text[at] ?? "") && free(at)) {
          word = at;
          break;
        }
      }
      break;
    }
    // Never just after a code block's first line, which would leave one with nothing in it.
    if (!(before === undefined && fence !== undefined) && to > 0) {
      line = to;
      if (fence === undefined && /^\n[ \t]*(\n|$)/.test(text.slice(to, to + 200))) paragraph = to;
    }
    from = to + 1;
  }
  const enough = room / 4;
  for (const at of [paragraph, Math.max(line, sentence), word]) if (at >= enough) return at;
  const best = Math.max(paragraph, line, sentence, word);
  if (best > 0) return best;
  // One word, or one link, longer than a post: at a character's edge.
  let at = 0;
  for (const { index, segment } of new Intl.Segmenter().segment(text.slice(0, room + 64))) {
    if (index + segment.length > room) break;
    at = index + segment.length;
  }
  return at > 0 ? at : room;
}

/** `text` in posts of at most `max` UTF-16 units each; the same text always gives the same ones. */
export function splitAnswer(text: string, max: number): string[] {
  const parts: string[] = [];
  let rest = text.trim();
  let open: Fence | undefined;
  while (rest !== "") {
    const head = open === undefined ? "" : `${open.line}\n`;
    if (head.length + rest.length <= max) {
      parts.push(head + rest);
      break;
    }
    // Room to close whatever code block is open at the cut.
    const marks = Math.max(
      3,
      ...[...rest.matchAll(/^ {0,3}([`~]{3,})/gm)].map((m) => m[1]!.length),
    );
    const closing = 1 + Math.min(marks, FENCE_LINE_MAX);
    const cut = cutOf(rest, max - head.length - closing, open);
    const piece = rest.slice(0, cut);
    for (const line of piece.split("\n")) open = after(line, open);
    parts.push(`${head}${piece.trimEnd()}${open === undefined ? "" : `\n${open.marks}`}`);
    rest = rest.slice(cut);
    if (open === undefined) {
      rest = rest.replace(GAP, "");
      continue;
    }
    rest = rest.replace(/^\n/, "");
    // The block's own end came next, and it is closed already.
    const [next = ""] = rest.split("\n", 1);
    if (after(next, open) === undefined) {
      open = undefined;
      rest = rest.slice(next.length).replace(GAP, "");
    }
  }
  return parts;
}

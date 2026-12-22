import { MAX_MARKDOWN_NESTING } from "@clawtrate/core";

/** Whitespace, or a line's start or end (`undefined`), as CommonMark's flanking rules read it. */
const isSpace = (char: string | undefined) => char === undefined || /\s/.test(char);
const isPunct = (char: string | undefined) => char !== undefined && /[\p{P}\p{S}]/u.test(char);

// A link's destination and title, a link reference definition, an autolink and an HTML tag are
// never text, so nothing in them opens emphasis. Each is matched only in a form CommonMark reads
// the same way, within one line, with no escapes and no `|` (a table cell's end), so nothing
// skipped is text. A destination is never empty here, so the spaces before it and those before its
// title can be shared out between them only one way, and a failed match backtracks in linear time.
const DESTINATION = String.raw`(?:<[^<>\\|]*>|(?:[^\x00-\x20\x7f()<>\\|]|\([^\x00-\x20\x7f()<>\\|]*\))+)(?:[ \t]+(?:"[^"\\|]*"|'[^'\\|]*'))?[ \t]*`;
const LINK_END = new RegExp(String.raw`\]\([ \t]*(?:${DESTINATION})?\)`, "y");
const DEFINITION = new RegExp(String.raw`^\[(?![\s^])[^[\]\\|]{1,999}\]:[ \t]*${DESTINATION}$`);
const VALUE = String.raw`(?:[^\s"'=<>\`|]+|'[^'|]*'|"[^"|]*")`;
const TAG = String.raw`[A-Za-z][A-Za-z0-9-]*(?:[ \t]+[A-Za-z_:][\w.:-]*(?:[ \t]*=[ \t]*${VALUE})?)*[ \t]*\/?|\/[A-Za-z][A-Za-z0-9-]*[ \t]*`;
const ANGLE = new RegExp(
  String.raw`<(?:[A-Za-z][A-Za-z0-9+.-]{1,31}:[^\x00-\x20\x7f<>|]*|${TAG})>`,
  "y",
);
// A table's delimiter row right after its header's prefix, with a `|` somewhere: without one the
// parser reads a heading underline. Outer pipes are optional, as in the header and the rows, but
// a `-` and a space start a list item instead. A last `|` comes before its own spaces, so a run of
// spaces matches one way and a line that fails fails in linear time.
const DELIMITER_ROW =
  /(?=[^\r\n]*\|)(?!-[ \t])(?:\|[ \t]*)?:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*(?:\|[ \t]*)?(?=[\r\n]|$)/y;
// A `|` not escaped, which ends a table's cell.
const PIPE = /(?:^|[^\\])(?:\\\\)*\|/;
// CommonMark's first five kinds of HTML block, as a line that opens one and doesn't close it, and
// what closes it on a later line. A blank line doesn't, so the parser can read a table's lines as
// HTML and those after its end as text.
const HTML_BLOCKS = (
  [
    [String.raw`<(?:script|pre|style|textarea)(?:[\s>]|$)`, "</(?:script|pre|style|textarea)>"],
    ["<!--", "-->"],
    [String.raw`<\?`, String.raw`\?>`],
    ["<![A-Za-z]", ">"],
    [String.raw`<!\[CDATA\[`, "]]>"],
  ] as const
).map(([start, end]) => [new RegExp(`^${start}(?!.*${end})`, "i"), new RegExp(end, "i")] as const);

/**
 * Whether `header`, a line after `prefix` with a `|` not escaped, heads a table: the line at `next`
 * has the same prefix and then a delimiter row of as many cells.
 */
function headsTable(text: string, header: string, prefix: string, next: number): boolean {
  DELIMITER_ROW.lastIndex = next + prefix.length;
  const delimiter = text.startsWith(prefix, next) && DELIMITER_ROW.exec(text);
  if (!delimiter) return false;
  // The parser ends a cell at each `|` not escaped; a first or last one ends no cell where only
  // spaces stand before or after it.
  const cells = header.replace(/\\[^]/g, "").split("|");
  const outer = Number(!cells[0]!.trim()) + Number(!cells.at(-1)!.trim());
  return cells.length - outer === delimiter[0].match(/-+/g)!.length;
}

/**
 * How deep a Markdown text nests at its deepest point: the quotation and list markers at a line's
 * start, one level each, and its indent before the first of them, a level for every two columns;
 * and on top of them, the emphasis and strikethrough delimiters (`*`, `_`, `~`) open in the
 * paragraph so far, or the table cell, one level each, read with CommonMark's flanking rules,
 * outside code, link destinations, autolinks and HTML tags. Counted only up to just past
 * `MAX_MARKDOWN_NESTING`, so a line of thousands of markers or delimiters costs no more.
 */
export function nestingOf(text: string): number {
  let deepest = 0;
  // Delimiters open in the paragraph, by character. A paragraph ends at a blank line, a fence, a
  // heading or a list item; lazy lines are ignored, which can only count fewer than there are.
  const open = { "*": 0, _: 0, "~": 0 };
  // Whether the paragraph has a line of text yet, after which no definition starts.
  let paragraph = false;
  // Whether code, a destination, an autolink or a tag may still be skipped. Past a `](` not read as
  // a link, a code span not closed in its cell's part of the line, or a `<` that may start HTML but
  // is no tag on its line, the parser can read on as one of them where this doesn't: so the rest of
  // the paragraph, or of the table cell, is read as text that only opens, and each looks along a
  // line for a closing run that isn't there at most once.
  let skips = true;
  // The prefix of the table the line is in, or null. The parser reads each of a table's cells as a
  // text of its own, so nothing open in one is open in the next.
  let table: string | null = null;
  // The prefix of the paragraph's first line, or null past a footnote's start. A line with another
  // prefix, or after a footnote's start, may be a lazy line, which never heads a table.
  let container: string | null = null;
  // What closes the HTML block a line may have opened, inside which no table starts.
  let html: RegExp | null = null;
  const newCell = () => {
    open["*"] = open._ = open["~"] = 0;
    skips = true;
  };
  const endParagraph = () => {
    newCell();
    paragraph = false;
    table = null;
  };
  // The run that opened the fenced block the line is in, or "".
  let fence = "";
  let at = 0;
  const ends = /\r\n|\r|\n/g;
  while (at <= text.length) {
    let columns = 0;
    let markers = 0;
    let listed = false;
    let index = at;
    for (;;) {
      const char = text[index];
      // Only the indent before the first marker is a level; spaces between markers are not.
      if (char === " ") columns += markers === 0 ? 1 : 0;
      else if (char === "\t") columns += markers === 0 ? 4 : 0;
      else if (char === ">") markers += 1;
      else if (
        (char === "-" || char === "*" || char === "+") &&
        /[ \t]/.test(text[index + 1] ?? "")
      ) {
        markers += 1;
        listed = true;
      } else if (char !== undefined && char >= "0" && char <= "9") {
        const number = /^\d{1,9}[.)][ \t]/.exec(text.slice(index, index + 12));
        if (!number) break;
        markers += 1;
        listed = true;
        index += number[0].length - 2;
      } else break;
      if (markers + Math.floor(columns / 2) > MAX_MARKDOWN_NESTING) return MAX_MARKDOWN_NESTING + 1;
      index += 1;
    }
    const block = markers + Math.floor(columns / 2);
    deepest = Math.max(deepest, block);
    ends.lastIndex = at;
    const end = ends.exec(text);
    const prefix = text.slice(at, index);
    const line = text.slice(index, end ? end.index : text.length);
    const run = /^(`{3,}|~{3,})/.exec(line)?.[0] ?? "";
    const fenced = fence !== "";
    if (fence) {
      if (run.startsWith(fence) && line.slice(run.length).trim() === "") fence = "";
    } else if (line === "" || (run && !(run[0] === "`" && line.includes("`", run.length)))) {
      endParagraph();
      fence = run;
    } else if ((listed || !paragraph) && DEFINITION.test(line)) {
      endParagraph();
    } else {
      const heading = /^#{1,6}([ \t]|$)/.test(line);
      // A table's rows have its prefix and a `|`; any other line ends it. The parser reads on
      // through a line without one, unless it starts another block: ending the table there only
      // counts more.
      const row = table !== null && prefix === table && PIPE.test(line);
      if (heading || listed || (table !== null && !row)) endParagraph();
      if (
        table === null &&
        !listed &&
        PIPE.test(line) &&
        !line.startsWith("[^") &&
        html === null &&
        (!paragraph || container === prefix) &&
        end !== null &&
        headsTable(text, line, prefix, end.index + end[0].length)
      ) {
        endParagraph();
        table = prefix;
      }
      if (line.startsWith("[^")) container = null;
      else if (!paragraph) container = prefix;
      paragraph = true;
      if (table !== null) newCell();
      // A `[` since the line's last `]`, `<`, `>` or `|`, so a `](` after it closes a link.
      let bracket = false;
      for (let i = 0; i < line.length;) {
        const char = line[i]!;
        if (char === "\\") {
          i += 2;
          continue;
        }
        if (char === "[" || char === "]" || char === "<" || char === ">" || char === "|") {
          if (char === "|" && table !== null) newCell();
          const skip = skips && (char === "<" ? ANGLE : char === "]" && bracket && LINK_END);
          // A footnote call is no link.
          bracket = char === "[" && line[i + 1] !== "^";
          if (skip) skip.lastIndex = i;
          if (skip && skip.test(line)) {
            i = skip.lastIndex;
            continue;
          }
          const html = char === "<" && /[A-Za-z/!?]/.test(line[i + 1] ?? "");
          if (html || (char === "]" && line[i + 1] === "(")) skips = false;
          i += 1;
          continue;
        }
        if (char !== "`" && char !== "*" && char !== "_" && char !== "~") {
          i += 1;
          continue;
        }
        let after = i + 1;
        while (line[after] === char) after += 1;
        const length = after - i;
        if (char === "`") {
          if (skips) {
            // A run as long closes it, unless a `|` not escaped comes first, where a table's cell
            // ends; outside a table that only counts more.
            const closing = new RegExp(
              String.raw`(?<!\`)\`{${length}}(?!\`)|(?<!\\)(?:\\\\)*\|`,
              "g",
            );
            closing.lastIndex = after;
            const found = closing.exec(line);
            if (found?.[0][0] === "`") {
              i = found.index + length;
              continue;
            }
            skips = false;
          }
          i = after;
          continue;
        }
        const before = line[i - 1];
        const next = line[after];
        const left = !isSpace(next) && (!isPunct(next) || isSpace(before) || isPunct(before));
        const right = !isSpace(before) && (!isPunct(before) || isSpace(next) || isPunct(next));
        // An underscore inside a word neither opens nor closes; GFM strikes with one or two tildes.
        const opens =
          char === "_"
            ? left && (!right || isPunct(before))
            : left && (char !== "~" || length <= 2);
        const closes =
          char === "_" ? right && (!left || isPunct(next)) : right && (char !== "~" || length <= 2);
        // Where the parser may read this as code, a destination or HTML, it closes nothing, so it
        // can't close a delimiter the parser keeps open.
        const shut = closes && skips ? Math.min(open[char], length) : 0;
        open[char] += (opens ? length - shut : 0) - shut;
        const depth = block + open["*"] + open._ + open["~"];
        if (depth > MAX_MARKDOWN_NESTING) return MAX_MARKDOWN_NESTING + 1;
        deepest = Math.max(deepest, depth);
        i = after;
      }
      if (heading) endParagraph();
    }
    if (!fenced) {
      if (html?.test(line)) html = null;
      else if (line[0] === "<")
        html ??= HTML_BLOCKS.find(([opens]) => opens.test(line))?.[1] ?? null;
    }
    if (end === null) break;
    at = end.index + end[0].length;
  }
  return deepest;
}

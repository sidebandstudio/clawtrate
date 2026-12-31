// A passage a person quotes from something a bot handed over, sent with their next message
// ("Ask about this", #1370). It goes as text at the top of the message, a quoted block for each
// passage that names the item and, where known, its lines:
//
//   > Quoting "disk-report.md", lines 3–5:
//   > the first line of the passage
//   > the next
//
//   What does this mean?
//
// The message's text is the only place it can go. `chat.send`'s `workContext` has one
// `selection` of at most 640 characters and one `title` (OpenClaw 2026.10.6, 2026.11.10 and
// 2026.11.12 alike), so it holds neither several passages nor a long one; the gateway shows a
// message without it everywhere it shows the message, so the person would never see what they
// quoted once history has it; and Clawtrate's own marker in that field is matched by its exact
// text where the gateway shows a message. In the text, the bot reads the passage before the
// person's words, and history, every device and any other client of the gateway show it as
// sent. The passage is plain text: nothing of the item's markup is carried.

/** Passages one message can quote. */
export const MAX_QUOTES = 5;
/** Characters of one passage; a longer selection is cut to its start, and says so. */
export const MAX_QUOTE_CHARS = 1_000;
/** Characters of the item's name a passage carries; a longer one is cut with "…". */
export const MAX_QUOTE_TITLE_CHARS = 120;
/** Conversations whose unsent passages one window keeps; past it, the oldest go. */
export const MAX_QUOTED_DRAFTS = 16;

export type ReplyQuote = {
  messageId: string;
  at: number;
  text: string;
  comment: string;
  cut?: boolean;
  /** Added by the engine when it records the message. */
  from?: string;
  /** `at` counts the tags the reply shows as text. */
  tags?: true;
};

export type Quote = {
  /** The item, as the reader names it. */
  title: string;
  /** Where in the item, when known: "line 3", "lines 3–5". */
  where: string | null;
  /** The passage as plain text, at most `MAX_QUOTE_CHARS`. */
  text: string;
  /** The selection was longer than `MAX_QUOTE_CHARS`: `text` is its start. */
  cut: boolean;
};

const written = (value: number) => value.toLocaleString("en-US");

/** The words that say a passage was cut, in the message and on screen. */
export const QUOTE_CUT_WORDS = `cut to its first ${written(MAX_QUOTE_CHARS)} characters`;

/** The lines a passage spans, counted from 1. */
export const linesWhere = (first: number, last: number): string =>
  first === last ? `line ${first}` : `lines ${first}–${last}`;

/** The pages of a PDF a passage spans, counted from 1. */
export const pagesWhere = (first: number, last: number): string =>
  first === last ? `page ${first}` : `pages ${first}–${last}`;

/** Characters of a sheet's name a cells passage carries; a sheet's own name is at most 31. */
export const MAX_QUOTE_SHEET_CHARS = 31;

/**
 * Where a passage of a table's cells is. Its rows by the file's own count ("rows 3–5", the heading
 * row 1) only while `rows` says the table shows the file's rows in the file's order; otherwise how
 * many rows, as they are shown ("3 rows as shown, sorted"), so a place the file doesn't have is
 * never given. A sheet keeps its name here. Only the message header needs escaping.
 */
export function cellsWhere(where: {
  sheet?: string | null | undefined;
  rows: { first: number; last: number } | { count: number; filtered: boolean; sorted: boolean };
}): string {
  // eslint-disable-next-line no-control-regex
  const name = (where.sheet ?? "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "");
  const sheet = cutTo(name, MAX_QUOTE_SHEET_CHARS);
  const { rows } = where;
  let place: string;
  if ("first" in rows)
    place = rows.first === rows.last ? `row ${rows.first}` : `rows ${rows.first}–${rows.last}`;
  else {
    const how =
      rows.filtered && rows.sorted
        ? "filtered and sorted"
        : rows.filtered
          ? "filtered"
          : rows.sorted
            ? "sorted"
            : null;
    place = `${rows.count} ${rows.count === 1 ? "row" : "rows"}${how ? ` as shown, ${how}` : ""}`;
  }
  return sheet ? `sheet ${sheet}, ${place}` : place;
}

/** The slides of a presentation a passage spans, counted from 1; in one slide's notes, so said. */
export const slidesWhere = (first: number, last: number, notes = false): string =>
  first !== last ? `slides ${first}–${last}` : notes ? `notes of slide ${first}` : `slide ${first}`;

/** Characters of a heading's words a passage from a Word document carries; a longer one is cut with "…". */
export const MAX_QUOTE_HEADING_CHARS = 80;

/** Characters that turn the direction text is drawn in. */
const DIRECTION_CONTROLS = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

/** Cut the original words so a direction code is either shown whole or left out. */
function shortHeading(words: string): string {
  let limit = MAX_QUOTE_HEADING_CHARS;
  for (const { index } of words.slice(0, limit).matchAll(DIRECTION_CONTROLS)) {
    if (index >= limit) break;
    // One character becomes eight, as in ⟨U+2066⟩.
    limit -= 7;
    if (index >= limit) return `${words.slice(0, index).trimEnd()}…`;
  }
  return words.length > limit ? `${cutTo(words, limit - 1).trimEnd()}…` : words;
}

/**
 * Where a passage of a Word document is: under the nearest heading above it, in the document's own
 * words on one line, cut to `MAX_QUOTE_HEADING_CHARS` ("under Costs"); in a table, so said ("in a
 * table under Costs"). With no heading above, no heading is named, and outside a table no place at
 * all. The words are text: a character that would turn their direction is shown as its code
 * (`⟨U+202E⟩`), and a double quote as ”, so the line reads back as it was written.
 */
export function headingWhere(heading: string | null, inTable = false): string | null {
  const words = (heading ?? "")
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const name = shortHeading(words)
    .replace(
      DIRECTION_CONTROLS,
      (control) => `⟨U+${control.charCodeAt(0).toString(16).toUpperCase().padStart(4, "0")}⟩`,
    )
    .replace(/"/g, "”");
  if (name) return inTable ? `in a table under ${name}` : `under ${name}`;
  return inTable ? "in a table" : null;
}

// Control characters other than a tab and a line break, which the gateway takes out anyway.
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f]/g;

/**
 * A cell's tabs and line breaks are spaces, so only the table adds columns and rows.
 * Keep one code point past the remaining space so cutTo can see a combining mark or
 * joined emoji at the boundary, without copying the rest of a large cell.
 */
export function quoteCell(cell: string, remaining = MAX_QUOTE_CHARS): string {
  let text = "";
  let separator = false;
  for (const char of cell) {
    if (char === "\t" || char === "\r" || char === "\n") {
      if (!separator) text += " ";
      separator = true;
    } else {
      separator = false;
      if (char >= " " && char !== "\u007f") text += char;
    }
    if (text.length > remaining) break;
  }
  return text;
}

/**
 * `text` cut to `limit` code units at the last whole character a reader sees within them: never
 * between a letter and its combining mark, or inside a joined emoji. Where the runtime can't tell
 * those apart, never between the two halves of one code point.
 */
export function cutTo(text: string, limit: number): string {
  if (text.length <= limit) return text;
  if (typeof Intl.Segmenter === "function") {
    let end = 0;
    for (const { index, segment } of new Intl.Segmenter(undefined, {
      granularity: "grapheme",
    }).segment(text)) {
      if (index + segment.length > limit) break;
      end = index + segment.length;
    }
    return text.slice(0, end);
  }
  const end = /[\ud800-\udbff]/.test(text[limit - 1]!) ? limit - 1 : limit;
  return text.slice(0, end);
}

/**
 * An item's name as a passage carries it: on one line, each run of spaces one space, trimmed, and
 * cut to `MAX_QUOTE_TITLE_CHARS` with "…". A file is matched to a quote by its name in this form.
 */
export function quoteTitle(name: string): string {
  const flat = name.replace(/\s+/g, " ").trim();
  return flat.length > MAX_QUOTE_TITLE_CHARS
    ? `${cutTo(flat, MAX_QUOTE_TITLE_CHARS - 1).trimEnd()}…`
    : flat;
}

/**
 * A passage from what the person selected in an item, or null when the selection holds nothing
 * but space. Line breaks are kept; the passage is cut to `MAX_QUOTE_CHARS` and the item's name to
 * `MAX_QUOTE_TITLE_CHARS`, on one line.
 */
export function quoteOf(selected: string, title: string, where: string | null): Quote | null {
  // Blank lines before it and space after it go; its first line keeps its indentation.
  const text = selected
    .replace(/\r\n?/g, "\n")
    .replace(CONTROL, "")
    .replace(/^(?:[ \t]*\n)+/, "")
    .trimEnd();
  if (!text.trim()) return null;
  const cut = text.length > MAX_QUOTE_CHARS;
  return {
    title: quoteTitle(title),
    where,
    text: cut ? cutTo(text, MAX_QUOTE_CHARS).trimEnd() : text,
    cut,
  };
}

// A heading's words can end as the note that a passage was cut does, at any count `HEAD` takes
// ("under Appendix, cut to its first 1,000 characters"), and the first line read back would take
// them for that note. Such a place is sent with its word "cut" in double quotes, which a heading's
// place never holds (`headingWhere` writes ”), and read back without them. The note itself and
// every other place are sent as they always were, so a message sent before reads as it did.
const CUT_LIKE = /^((?:in a table )?under .+), cut( to its first [\d,]+ characters)$/;
const CUT_LIKE_SENT = /^((?:in a table )?under .+), "cut"( to its first [\d,]+ characters)$/;

// Older readers take everything up to the first comma as the sheet name. Keep the
// punctuation legible there and the header on one line. Two spaces after "sheet"
// mark an escaped name: the old writer trimmed names and collapsed spaces.
const sheetMarks = new Map([
  [",", "，"],
  [":", "："],
  ['"', "＂"],
  ["\n", "↵"],
  ["\r", "␍"],
  ["\t", "⇥"],
  ["\u2028", "␤"],
  ["\u2029", "¶"],
]);
const originalMarks = new Map([...sheetMarks].map(([char, mark]) => [mark, char] as const));

function sentPlace(where: string): string {
  if (!where.startsWith("sheet ")) return where.replace(CUT_LIKE, '$1, "cut"$2');
  const match = /^sheet (.+), ((?:rows? \d|\d+ rows?\b).*)$/s.exec(where);
  if (!match) return where;
  const name = match[1]!;
  if (!name.startsWith(" ") && ![...name].some((char) => sheetMarks.has(char))) return where;
  let escaped = "";
  for (const char of name) {
    if (char === "\\" || originalMarks.has(char)) escaped += "\\";
    escaped += sheetMarks.get(char) ?? char;
  }
  return `sheet  ${escaped}, ${match[2]}`;
}

function readPlace(where: string): string | null {
  if (!where.startsWith("sheet  ")) return where.replace(CUT_LIKE_SENT, "$1, cut$2");
  const comma = where.indexOf(",");
  if (comma > "sheet  ".length + 2 * MAX_QUOTE_SHEET_CHARS) return null;
  const name = where
    .slice("sheet  ".length, comma)
    .replace(
      /\\(.)|./gu,
      (mark: string, literal?: string) => literal ?? originalMarks.get(mark) ?? mark,
    );
  const place = `sheet ${name}${where.slice(comma)}`;
  return name && name.length <= MAX_QUOTE_SHEET_CHARS && sentPlace(place) === where ? place : null;
}

/**
 * The words as they are sent, without the blanks around them. The first line of several keeps its
 * indent: pasted code means something else without it.
 */
export function trimTyped(text: string): string {
  const lines = text.trimEnd().replace(/^\s*[\r\n]/, "");
  return /[\r\n]/.test(lines) ? lines : lines.trimStart();
}

/** A passage's first line as the message carries it: the item, where, and whether it was cut. */
const headLine = (quote: Quote) =>
  `> Quoting "${quote.title}"${quote.where ? `, ${sentPlace(quote.where)}` : ""}${
    quote.cut ? `, ${QUOTE_CUT_WORDS}` : ""
  }:`;

/**
 * The message as it is sent: a skill's command first, on a line of its own, then each passage as
 * a quoted block, in the order they were added, then the person's words, a blank line between
 * each. The command stays first so that the gateway takes the message as that command (OpenClaw
 * 2026.10.6 and 2026.11.12 read one only at the very start), and the lines after it are the
 * skill's input (`resolveSkillCommandInvocation` reads its arguments across lines, and
 * `appendMultilineTail` keeps them for a skill). The gateway's own commands keep only their first
 * line, so the composer sends no passage with one of them.
 */
export function quotedMessage(quotes: readonly Quote[], words: string, command = ""): string {
  if (quotes.length === 0) return [command.trim(), words.trim()].filter(Boolean).join(" ");
  const blocks = quotes.map((quote) =>
    [headLine(quote), ...quote.text.split("\n").map((line) => (line ? `> ${line}` : ">"))].join(
      "\n",
    ),
  );
  return [command.trim(), ...blocks, trimTyped(words)].filter(Boolean).join("\n\n");
}

const HEAD =
  /^> Quoting "(.+)"(?:, ((?:lines?|pages?|slides?) \d+(?:–\d+)?|notes of slide \d+|(?:in a table )?under .+?|in a table|(?:sheet [^,:]+, )?(?:rows? \d+(?:–\d+)?|\d+ rows?(?: as shown, (?:filtered and sorted|filtered|sorted))?)))?(, cut to its first [\d,]+ characters)?:$/;

/**
 * A message's command, passages and the person's words, read back from its text as
 * `quotedMessage` wrote it. Only blocks at the very start, after a command's line if there is
 * one, in exactly that form are passages; anything else is words.
 */
export function splitQuotes(text: string): { command: string; quotes: Quote[]; words: string } {
  const lines = text.split("\n");
  const quotes: Quote[] = [];
  // A command's line, then a blank line, then a passage's first line.
  const command =
    lines.length > 2 && /^\/\S/.test(lines[0]!) && lines[1] === "" && HEAD.test(lines[2]!)
      ? lines[0]!
      : "";
  let at = command ? 2 : 0;
  while (at < lines.length) {
    const head = HEAD.exec(lines[at]!);
    if (!head) break;
    const where = head[2] ? readPlace(head[2]) : null;
    if (head[2] && where === null) break;
    let end = at + 1;
    const body: string[] = [];
    while (end < lines.length && (lines[end] === ">" || lines[end]!.startsWith("> "))) {
      body.push(lines[end]!.slice(2));
      end += 1;
    }
    // A passage has a line, and a blank line or the message's end after it.
    if (body.length === 0 || (end < lines.length && lines[end] !== "")) break;
    quotes.push({
      title: head[1]!,
      where,
      text: body.join("\n"),
      cut: head[3] !== undefined,
    });
    at = end < lines.length ? end + 1 : end;
  }
  if (quotes.length === 0) return { command: "", quotes, words: text };
  return { command, quotes, words: lines.slice(at).join("\n") };
}

/** A passage's first words, for its chip: up to 48 characters, ending a word, with "…". */
export function firstWords(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  if (flat.length <= 48) return flat;
  const start = cutTo(flat, 47);
  const space = start.lastIndexOf(" ");
  return `${(space > 24 ? start.slice(0, space) : start).trimEnd()}…`;
}

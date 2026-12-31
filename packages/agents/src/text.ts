// Text that comes from an agent's program, made fit to keep and show: it is data, never
// instructions, so each text is made one line and cut. This file imports nothing: the engine's
// wire takes its pattern for what is not one line from here.

const GRAPHEMES = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/**
 * The characters of `text` as a person sees them: an accented letter or a joined emoji is one. With
 * `most`, only that many from its beginning, and no more of it is read.
 */
export function graphemes(text: string, most = Infinity): string[] {
  const seen: string[] = [];
  for (const { segment } of GRAPHEMES.segment(text)) {
    if (seen.length >= most) break;
    seen.push(segment);
  }
  return seen;
}

/**
 * What breaks a line or hides itself: control and format characters (the joiner inside an emoji
 * aside) and line and paragraph separators. A name a bot or a source gives that goes into a line
 * holds none. The wire takes it from here.
 */
export const NOT_ONE_LINE = /[\p{Cc}\p{Zl}\p{Zp}]|(?!\u200d)\p{Cf}/u;

const BREAKS = new RegExp(NOT_ONE_LINE.source, "gu");

/**
 * An agent's words made one line, so that none of them stands on a card like one of the engine's own
 * lines there.
 */
export const oneLine = (value: string): string =>
  value.replace(BREAKS, " ").replace(/\s+/gu, " ").trim();

/**
 * Every text taken from a program, made one line and cut: to `max` characters as a person sees
 * them, then to as many code points, since one character can hold any number of marks. Empty when
 * nothing of it is left.
 */
export function cleanText(value: string, max: number): string {
  const seen = graphemes(oneLine(value)).slice(0, max).join("");
  return [...seen].slice(0, max).join("").trim();
}

/** Keep questions in one batch distinct even when both their words and headings repeat. */
export function questionPrompts(
  questions: readonly { header: unknown; question: string }[],
): string[] {
  const words = questions.map(({ question }) => question);
  if (new Set(words).size === words.length) return words;
  const prompts = questions.map(({ header, question }) => {
    const title = typeof header === "string" ? oneLine(header) : "";
    return title ? `${title} — ${question}` : question;
  });
  if (new Set(prompts).size === prompts.length) return prompts;
  return prompts.map((prompt, index) => `${index + 1} of ${prompts.length} · ${prompt}`);
}

/** The longest file path an approval names; a longer one is cut in the middle. */
export const APPROVAL_PATH_MAX_CHARS = 1024;

/**
 * A file's path as an approval names it: as given, or with its middle cut to "…" when it is
 * longer than `max`, so its start and its file's name both show. None for a
 * path that is blank or holds a control character or a line break: it cannot be shown as it is.
 */
export function shownPath(path: unknown, max = APPROVAL_PATH_MAX_CHARS): string | undefined {
  if (typeof path !== "string" || path.trim() === "" || NOT_ONE_LINE.test(path)) return undefined;
  const chars = graphemes(path);
  if (chars.length <= max) return path;
  const head = Math.ceil((max - 1) / 2);
  const tail = max - 1 - head;
  return `${chars.slice(0, head).join("")}…${chars.slice(-tail).join("")}`;
}

/**
 * What an approval says of where its command starts (`RequestAction.folder`): the bot's `folder` when
 * `cwd` is that folder, and only where the command names it or the bot's own words stand beside it.
 */
export function startsIn(
  { command, botReason }: { readonly command?: string; readonly botReason?: true },
  folder: string | undefined,
  cwd: string | null | undefined,
): { readonly folder?: string } {
  if (command === undefined || folder === undefined || cwd !== folder) return {};
  if (command.includes(folder)) return { folder };
  return botReason ? { folder: "." } : {};
}

/** Text that shows as it is on one line: nothing hidden in it, and one space at a time inside it. */
export const ONE_SPACED = /^[^\s\p{C}]+(?: [^\s\p{C}]+)*$/u;

/** What shows as nothing though it is no control or format character, such as a filler letter. */
const UNSEEN = /[\p{Default_Ignorable_Code_Point}\u2800]/u;
/** The letters written from right to left, which can change the order of what is beside them. */
const RIGHT_TO_LEFT =
  /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufeff\u{10800}-\u{10fff}\u{1e800}-\u{1efff}]/u;

/** Whether `path` reads on one line just as it is written, each character seen and in its order. */
export const isPlainlyShown = (path: string): boolean =>
  ONE_SPACED.test(path) && !UNSEEN.test(path) && !RIGHT_TO_LEFT.test(path);

/**
 * A name or path a call gives, as it is where it is made of `plain` characters, else in quotes with
 * what can't be seen as its code; none for a blank one.
 */
export const plainly = (name: unknown, plain = /^[\p{L}\p{N}_./@ -]+$/u): string | undefined =>
  typeof name !== "string" || name.trim() === ""
    ? undefined
    : plain.test(name)
      ? name
      : JSON.stringify(name).replace(
          /[\p{C}\p{Zl}\p{Zp}]/gu,
          (sign) => `\\u{${sign.codePointAt(0)!.toString(16)}}`,
        );

/**
 * `path` as a person is shown it: in short, from their own folder `home`, on Windows in either kind
 * of slash and any case. Any other path stays whole. Only for words: what opens it needs the path.
 */
export function fromHome(path: string, home: string): string {
  const windows = /^(?:[a-z]:[\\/]|\\\\)/iu.test(home);
  const own = home.replace(windows ? /[\\/]+$/u : /\/+$/u, "");
  // The top of a disk is nobody's own folder.
  if (own === "" || own.endsWith(":")) return path;
  const same = (part: string) => (windows ? part.replaceAll("/", "\\").toLowerCase() : part);
  const rest = path.slice(own.length);
  // A folder beside it can begin with the same letters.
  const inside = rest === "" || same(rest).startsWith(windows ? "\\" : "/");
  if (!inside || same(path.slice(0, own.length)) !== same(own)) return path;
  return `${windows ? "%USERPROFILE%" : "~"}${rest}`;
}

/**
 * What an approval says is asked of the tool server `server` for what it offers: the list of it,
 * or with an `address` that one thing. The address is made one line, and a long one is cut in the
 * middle, as a path is; none where nothing of it is left to show.
 */
export function offerWords(server: string, address?: string): string | undefined {
  if (address === undefined) return `List what ${server} offers`;
  const shown = shownPath(cleanText(address, address.length));
  return shown === undefined ? undefined : `Read from ${server}: ${shown}`;
}

/** The text of a tool call's result: the text itself, or its text blocks one to a line. */
export function resultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part: unknown) => (typeof part === "object" && part ? Reflect.get(part, "text") : null))
    .filter((text): text is string => typeof text === "string")
    .join("\n");
}

/** A question's choice, with what the program says of it where it says anything. */
export function questionChoice(id: string, label: string, about: unknown) {
  const description = typeof about === "string" ? oneLine(about) : "";
  return { id, label, ...(description !== "" && { description }) };
}

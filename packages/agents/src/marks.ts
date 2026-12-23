// The marks the application writes ahead of or around words an agent is given, in one list, and
// the guard that keeps words from holding one. A mark not in this list is unguarded: the test
// beside it fails when the code writes a mark the list lacks.

/** Each mark's name, as `<name>` and `</name>` are written. */
export const MARKS = [
  // The application's note at each turn.
  "clawtrate-note",
  // Another bot's message, or a check-in's text.
  "bot-message",
  // The files a person sent with the turn.
  "attached-files",
  // What others wrote in a linked channel, read for one question.
  "channel-messages",
  // The tasks a person linked in the message.
  "linked-tasks",
  // The conversation a task is named from.
  "conversation",
  // A bot's instructions, ahead of a prompt, for an agent that takes them no other way.
  "bot-instructions",
  // A task's conversation so far, handed to a new conversation of its agent.
  "task-history",
  // A question asked of an agent once, outside any bot or task.
  "question",
  // What a brief routine's run may read: the bots' record, as data.
  "brief-material",
] as const;

export type MarkName = (typeof MARKS)[number];

/** A mark's opening and closing, as the application writes it. */
export const mark = (name: MarkName): { open: string; close: string } => ({
  open: `<${name}>`,
  close: `</${name}>`,
});

// What a reader may not see or may skip between a mark's characters: control and format
// characters (zero-width ones, joiners, the direction overrides and isolates), what Unicode calls
// default-ignorable (variation selectors, the combining grapheme joiner, the Hangul fillers) and
// spaces.
const SKIP = "\\p{Cc}\\p{Cf}\\p{Default_Ignorable_Code_Point}\\s";
const IGNORED = `[${SKIP}]*`;
// Letters of other scripts, and brackets, slashes and a minus, that normalisation leaves as they
// are, each before the character of a mark it looks like.
const LOOK_ALIKES = new Map(
  "аaсcԁdеeһhіiӏlоoѕsԝwɡgοoνvαaАAВBСCЕEНHІIМMОOТTЅSԜWΑAΒBΕEΗHΙIΜMΝNΟOΤT˂<ᐸ<〈<⟨<˃>ᐳ>〉>⟩>∕/⁄/⧸/−-˗-"
    .match(/../gu)!
    .map((pair) => [...pair] as [string, string]),
);
/** The characters that read as `char`: itself, its compatibility forms here, and its look-alikes. */
const readAs = (char: string): string =>
  [char, ..."＜﹤\u2329＞﹥\u232a／", ...LOOK_ALIKES.keys()]
    .filter((each) => (LOOK_ALIKES.get(each.normalize("NFKC")) ?? each.normalize("NFKC")) === char)
    .join("");
const OPEN = readAs("<");
const CLOSE = readAs(">");
const SLASH = readAs("/");
// A mark's name is lowercase letters and hyphens: nothing in it needs escaping.
const spelled = (name: string): string => [...name].join(IGNORED);
/** The `<` of an opening or closing mark, whatever is ignored between its characters, in any case. */
const ANY_MARK = new RegExp(
  `[${OPEN}](?=${IGNORED}(?:[${SLASH}]${IGNORED})?(?:${MARKS.map(spelled).join("|")}))`,
  "giu",
);

/**
 * The most characters between a `<` and its `>` that are read for a mark, not counting what a
 * reader skips: the longest, and room.
 */
const BRACKET_CHARS = Math.max(...MARKS.map((name) => name.length)) + 16;
/** A `<` with what follows it up to a `>` near enough to hold a mark. */
const BRACKETED = new RegExp(
  `[${OPEN}](?=((?:${IGNORED}[^${OPEN}${CLOSE}${SKIP}]){1,${BRACKET_CHARS}}${IGNORED})[${CLOSE}])`,
  "gu",
);
const SKIPPED = new RegExp(`[${SKIP}]`, "gu");
const NAMES = new Set(MARKS.flatMap((name) => [name, `/${name}`]));
/** What is between the brackets as the marks are spelled: compatibility forms, case and dashes folded. */
const folded = (between: string): string =>
  [...between.replace(SKIPPED, "").normalize("NFKC")]
    .map((char) => LOOK_ALIKES.get(char) ?? char)
    .join("")
    .toLowerCase()
    .replace(/\p{Pd}/gu, "-");

/**
 * `text` with the `<` of anything that reads as one of the application's marks changed, so it is
 * no mark: spelled with what a reader skips between its characters, in any case, or, up to a near
 * `>`, in letters, brackets and slashes that fold to a mark's. Every word an agent is given that the application did not
 * write itself goes through it.
 */
export const guardMarks = (text: string): string =>
  text
    .replace(ANY_MARK, "‹")
    .replace(BRACKETED, (bracket, between: string) => (NAMES.has(folded(between)) ? "‹" : bracket));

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
  // The conversation a task is named from.
  "conversation",
] as const;

export type MarkName = (typeof MARKS)[number];

/** A mark's opening and closing, as the application writes it. */
export const mark = (name: MarkName): { open: string; close: string } => ({
  open: `<${name}>`,
  close: `</${name}>`,
});

// What a reader may not see or may skip between a mark's characters: control and format
// characters (zero-width ones, joiners, the direction overrides and isolates) and spaces.
const IGNORED = "[\\p{Cc}\\p{Cf}\\s]*";
// A mark's name is lowercase letters and hyphens: nothing in it needs escaping.
const spelled = (name: string): string => [...name].join(IGNORED);
/** The `<` of an opening or closing mark, whatever is ignored between its characters, in any case. */
const ANY_MARK = new RegExp(
  `<(?=${IGNORED}(?:/${IGNORED})?(?:${MARKS.map(spelled).join("|")}))`,
  "giu",
);

/**
 * `text` with the `<` of anything that reads as one of the application's marks changed, so it is
 * no mark. Every word an agent is given that the application did not write itself goes through it.
 */
export const guardMarks = (text: string): string => text.replace(ANY_MARK, "‹");

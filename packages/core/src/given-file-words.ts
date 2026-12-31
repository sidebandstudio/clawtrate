// The words of the files an owner gave a bot (#3870) in a Clawtrate file: why one refuses the
// file, what Export and Import say of them, and what was left out. Every such sentence is here.

/** Why a Clawtrate file with files for the bot is refused, as `readBotFile` gives its reasons. */
export const GIVEN_FILE_REFUSED = {
  list: (kind: string) => `Its files are ${kind}, not a list.`,
  tooMany: (count: number, most: number) =>
    `It has ${count} files for the bot, and a bot can be given at most ${most}.`,
  entry: (kind: string) => `One of its files is ${kind}, not a set of fields.`,
  noName: "One of its files has no name.",
  name: (quoted: string) => `It has a file named ${quoted}, a name Clawtrate can't use.`,
  twice: (quoted: string) => `It has two files named ${quoted}.`,
  capitals: (quoted: string, other: string) =>
    `It has files named ${quoted} and ${other}, which differ only in capitals.`,
  noText: (quoted: string) => `Its file ${quoted} has no text.`,
  text: (quoted: string, kind: string) => `Its file ${quoted} is ${kind}, not text.`,
  tooLarge: (quoted: string, most: string) => `Its file ${quoted} is larger than ${most}.`,
  character: (quoted: string) => `Its file ${quoted} holds a character Clawtrate can't read.`,
};

/**
 * Said in place of making a bot where the review can't show the files that come with it: on an
 * iPhone, which can't know whether the person's computer is a Mac or a PC.
 */
export const GIVEN_FILES_UNSHOWN = "This bot comes with files. Import it on your computer.";

export const IMPORT_NEEDS_FILE_CHECK =
  "Update Clawtrate on your bots' machine before importing a bot with files.";

/** A file of a later format than this version reads. */
export const NEEDS_NEWER = "This file needs a newer Clawtrate. Update Clawtrate, then try again.";

/** Export's list of them, and under it what goes: none, or what a file with any needs to open. */
export const givenFilesHeading = (bot: string) => `Files you gave ${bot}`;
export const GIVEN_FILES_NEED =
  "A Clawtrate file with any of these opens only in this version of Clawtrate or a newer one.";
export const NO_GIVEN_FILES = "None of these files go with the export.";
export const givenFileLine = (name: string, size: string) => `${name} · ${size}`;
export const GIVEN_FILE_READING = "Reading…";
export const givenFileUnread = (name: string) => `Couldn't read ${name}. Tick it to try again.`;
export const GIVEN_FILES_TOO_LARGE = "These files are over 5 MB together. Untick some to export.";

/** Import's list of them: a file may come from anyone, so not said to be the person's own. */
export const COMES_WITH_HEADING = "Files it comes with";
export const comesWithLine = (bot: string) =>
  `${bot} reads these when they help, so look through them first. They can't change what ${bot} is allowed to do.`;

/** Over a text of the review with characters written as their codes, `code` the first of them. */
export const importUnseenLine = (bot: string, code: string) =>
  `This has characters that don't show, or that change the order of the text. Each is written here as its code, such as ${code}. ${bot} gets the text as it is.`;

const list = (names: readonly string[]) =>
  names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)!}`;
/** The original bot is gone. A new one with its name must never get these files. */
export const removedDuringImport = (bot: string, names: readonly string[], unsure = false) =>
  `${bot} was removed during import. Clawtrate ${unsure ? "couldn't confirm it added" : "didn't add"} ${list(names)}.`;
/** After Add Bot, when the bot was made and doesn't have some of them. */
export const madeWithout = (bot: string, names: readonly string[], showWhere = true) =>
  `${bot} was made without ${list(names)}.` +
  (showWhere ? ` Give ${names.length === 1 ? "it" : "them"} again from its Knowledge page.` : "");
/** The same, when the connection went before it was known whether the bot has them. */
export const mayBeWithout = (bot: string, names: readonly string[]) =>
  `${bot} was made, but ${list(names)} may not have been added.`;

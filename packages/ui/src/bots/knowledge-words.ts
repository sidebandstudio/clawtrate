// The words of a bot's Knowledge page (#3857): giving it a reference as a file to use, something
// to remember, or steps to follow, and what it has of each. Plain text, no React and no DOM, so
// the iPhone can take them too. Every sentence a person reads there is here.

import type { ReferenceOrigin } from "@clawtrate/core";
import {
  ABOUT_YOU,
  ABOUT_YOU_LINE,
  botGroupLine,
  remembersGroup,
} from "../memory/memory-groups.ts";

export const KNOWLEDGE = "Knowledge";

/** The three ways a bot can take a reference, each onto what it already has. */
export type ReferenceUse = "file" | "memory" | "steps";

export const uses = (
  bot: string,
): readonly { use: ReferenceUse; title: string; line: string }[] => [
  { use: "file", title: "Use this file", line: `${bot} reads it when it helps.` },
  { use: "memory", title: "Remember this", line: `${bot} keeps it in its memory.` },
  { use: "steps", title: "Follow these steps", line: `Saved as steps ${bot} can repeat.` },
];

export const giveHeading = (bot: string) => `Give ${bot} a reference`;
export const ADD_FILE = "Add a file";
export const TEXT_LABEL = "Or paste text";
export const TEXT_PLACEHOLDER = "Paste a passage";
export const FILE_NAME = "File name";
export const STEPS_NAME = "Name";
export const STEPS_WHEN = "When to use it";
export const STEPS_WHEN_PLACEHOLDER = "What these steps are for";
export const KEEP_IN = "Keep it in";
/** Under a text for About you that can't go there now; `owner`: the profile is this person's. */
export const waitsForAboutYou = (bot: string, owner: boolean) =>
  `${owner ? `${bot} doesn't use your profile now.` : "Only the owner can save to About you."} Your text stays here until you choose where to keep it.`;
export const CLEAR_CHANGES = {
  title: "Clear this file?",
  text: "You’ll lose your changes to this file.",
  action: "Clear file",
  cancel: "Keep editing",
};
export const REPLACE_DRAFT = {
  title: "Replace this draft?",
  text: "The new file will replace your unsaved changes.",
  action: "Replace",
  cancel: "Keep editing",
};
export const clearFile = (name: string) => `Clear ${name}`;
/** The two scopes a person keeps a reference in, by their Memory page's names. */
export const scopeChoices = (bot: string) =>
  [
    { scope: "bot", title: remembersGroup(bot), line: botGroupLine(bot) },
    { scope: "personal", title: ABOUT_YOU, line: ABOUT_YOU_LINE },
  ] as const;

/** The button that gives it, for each way. */
export const giveButton = (use: ReferenceUse, bot: string) =>
  use === "file"
    ? `Add to ${bot}`
    : use === "memory"
      ? `Remember for ${bot}`
      : `Save steps for ${bot}`;
/**
 * What is said once it is given; a file goes with the next message. `personal`: a memory kept in
 * About you.
 */
export function givenLine(use: ReferenceUse, bot: string, personal = false): string {
  if (use === "file") return `Added to ${bot}'s files. ${bot} gets it with your next message.`;
  if (use === "steps") return `Saved as one of ${bot}'s skills.`;
  return personal
    ? "Saved to About you for every bot that uses your profile."
    : `Saved to ${bot}'s memory.`;
}

/** What each way can and can't do, said under it. */
export const useLimit = (use: ReferenceUse, bot: string) =>
  use === "steps"
    ? `Steps are instructions. They can't give ${bot} permission to do anything.`
    : `${bot} may use what it says. It can't change what ${bot} is allowed to do.`;

export const FILE_TOO_LARGE = "That file is larger than 1 MB.";
export const FILE_UNREAD = "Couldn't read that file. Try again.";
export const NO_TEXT = "Add a file or paste some text first.";
export const NOT_TEXT_FILE = "Only a text file can be given here, such as .txt, .md or .csv.";
export const TOO_LONG_TO_REMEMBER =
  "That's longer than one memory holds (2,000 characters). Keep only the part to remember.";

export const hasHeading = (bot: string) => `What ${bot} has`;
export const NOTHING_GIVEN = "Nothing given yet.";
export const LOADING = "Loading…";
export const FILE_KIND = "File";
export const MEMORY_KIND = "Remembered";
export const STEPS_KIND = "Steps";

/** The origin says how the text was given, not who gave it. */
export const originWords = (from: ReferenceOrigin) =>
  from.kind === "file" ? `From ${from.name}` : "From pasted text";
/** On a file that came with an imported bot: it may not be the person's own. */
export const CAME_WITH_IMPORT = "Came with an imported bot";
/** Who has it: the bot, or every bot that uses the profile. */
export const forWords = (bot: string, everyBot = false) =>
  everyBot ? "For every bot that uses your profile" : `For ${bot}`;

/** A row's second line: what it is, who it's for, and where it came from. */
export function rowLine(
  kind: string,
  bot: string,
  from: ReferenceOrigin | null,
  everyBot = false,
): string {
  return [kind, forWords(bot, everyBot), ...(from ? [originWords(from)] : [])].join(" · ");
}

export const OPTIONS = (name: string) => `Options for ${name}`;
export const VIEW_FILE = "View file";
export const REMOVE = "Remove";
export const CLOSE_FILE = "Close file";
export const CANCEL = "Cancel";
export const removeTitle = (name: string) => `Remove ${name}?`;
export const REMOVE_FILE = "Remove file";
export const REMOVE_MEMORY = "Remove memory";
export const STEPS_EDITED = "Save or cancel your change in Skills before removing these steps.";
export const STEPS_NOT_REMOVED = "Those steps changed, so they weren't removed.";
export const stepsUnchecked = (computer = "your bots' machine") =>
  `Update Clawtrate on ${computer} to check these steps before removing them.`;
export const REMOVE_STEPS = "Remove steps";
export const REMOVE_THIS_MEMORY = "Remove this memory?";
export const REMOVE_FROM_PROFILE =
  "Remove this from About you for every bot that uses your profile?";

/** What removing a file does, and what it leaves: what was remembered from it is its own. */
export function removeFileLine(bot: string, remembered: number): string {
  const kept =
    remembered === 0
      ? "Answers it already gave stay as they are."
      : remembered === 1
        ? `The one thing ${bot} remembers from it stays until you remove it.`
        : `The ${remembered} things ${bot} remembers from it stay until you remove them.`;
  return `${bot} stops getting this file. ${kept}`;
}
/** What removing a memory does, and that the file it came from stays. */
export function removeMemoryLine(bot: string, file: string | null, personal: boolean) {
  const line = personal
    ? "This removes the memory for every bot that uses your profile."
    : `${bot} stops getting this.`;
  return file === null ? line : `${line} ${file} stays in ${bot}'s files.`;
}
/** What removing a file the bot no longer has does: it only leaves the list. */
export const removeMissingLine = (bot: string) =>
  `This takes it off the list. Nothing in ${bot}'s files changes.`;
export const removeStepsLine = (bot: string) => `${bot} stops following these steps.`;
export const removedLine = (name: string) => `Removed ${name}.`;
export const MEMORY_REMOVED = "Memory removed.";
/** A file changed while its Remove card was open: the card closed, and nothing was removed. */
export const notRemovedLine = (name: string, bot: string, missing: boolean) =>
  `${name} changed, so it wasn't removed.${missing ? "" : ` It's still in ${bot}'s files.`}`;
/** The same for a memory: something in its file changed, a link's address for one. */
export const MEMORY_NOT_REMOVED = "Memory changed, so nothing was removed. Check it and try again.";
/**
 * Picking a file for a memory needn't have added the file itself, so with `bot` it says only where
 * the file isn't.
 */
export const fileGoneLine = (file: string, bot?: string) =>
  bot === undefined
    ? `${file} was removed. This stays until you remove it.`
    : `${file} isn't in ${bot}'s files. The memory is still here.`;

/** A read of a file that failed, and what the person can do. */
export const fileGoneTitle = (file: string, bot: string) => `${file} isn't in ${bot}'s files now.`;
export const FILE_GONE_NEXT = "Add it again above to use it.";
export const readFailedTitle = (file: string) => `Couldn't open ${file}.`;
export const READ_FAILED_NEXT = "Try again. If it keeps failing, remove it and add it again.";
export const TRY_AGAIN = "Try again";
export const listFailed = (reason: string) => `Couldn't read what's here. ${reason}`;

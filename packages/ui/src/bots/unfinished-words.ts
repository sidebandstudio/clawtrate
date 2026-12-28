// The words for a permanent deletion that didn't finish: what is still there, why, and what to do.
// Pure, so the phone can take them too.
import type { UnfinishedDeletion } from "@clawtrate/core";
import { clockTime, listDay } from "../format.ts";

const nameOf = ({ name }: UnfinishedDeletion): string => name ?? "a bot";
const NO_FOLDER =
  "Clawtrate can't find its folder now, for example because its disk isn't connected.";
const NO_BOTS = "Clawtrate can't find the bots folder now, so it couldn't finish.";
const notFound = ({ missing }: UnfinishedDeletion): string | undefined =>
  missing && (missing === "bots" ? NO_BOTS : NO_FOLDER);

export const UNFINISHED_WORDS = {
  heading: "Unfinished deletions",
  readFailed: "Clawtrate couldn't read which deletions didn't finish.",
  again: "Clawtrate also tries again the next time the engine starts.",
  still: "It still couldn't be deleted.",
  see: "See",
  delete: "Delete",
  dismiss: "Dismiss",
  title: (left: UnfinishedDeletion): string => `Clawtrate couldn't finish deleting ${nameOf(left)}`,
  /** After `changed` something else is there, so it says where the bot's own was. */
  place: ({ filesLeft }: UnfinishedDeletion): string =>
    filesLeft === "changed" ? "Where its folder was" : "Its folder",
  tried: "Last tried",
  /** Said in the row's place once a press took it away. */
  done: (left: UnfinishedDeletion, folder: "trash" | "deleted" | undefined, on: string) => ({
    title: `${left.name ?? "The bot"} is deleted${folder === "deleted" ? ", with its folder" : ""}`,
    line: folder === "trash" ? `Its folder is in the Trash on ${on}.` : undefined,
  }),
  deleting: "It's being deleted.",
  /** Said in the row's place once another window's own Delete took it away: it may have ended since. */
  already: "It was already being deleted.",
  none: "Nothing is left to finish.",
  failed: (message: string): string => `Couldn't do that: ${message}`,
  /** Asked before the chats of a bot still in the record go. */
  sure: (left: UnfinishedDeletion) => ({
    title: `Delete ${nameOf(left)}'s chats and files?`,
    text: left.trash ? "Its chats can't be brought back." : "They can't be brought back.",
  }),
  /** Asked where the deletion can't be finished here once it isn't shown any more. */
  unsure: (left: UnfinishedDeletion, on: string) => ({
    title: "Stop showing this?",
    text:
      left.botId === undefined
        ? left.missing
          ? `${NO_FOLDER} If it comes back, Clawtrate leaves it there and won't show it here.`
          : `The folder stays on ${on}, and Clawtrate won't show where it is any more.`
        : left.missing
          ? `${nameOf(left)}'s chats stay on ${on}, and you can't delete them here any more. ${NO_FOLDER}`
          : `${nameOf(left)}'s chats and files stay on ${on}, and you can't delete them here any more.`,
  }),
} as const;

/** What is still there, then what to do. */
export function unfinishedLine(left: UnfinishedDeletion, on: string): string {
  if (left.deleting) return UNFINISHED_WORDS.deleting;
  const gone = notFound(left);
  if (left.botId !== undefined)
    return gone
      ? `Its chats are still on ${on}. ${gone}`
      : `Its chats and files are still on ${on}.`;
  if (gone) return `Its chats were deleted. ${gone}`;
  if (left.filesLeft === "changed")
    return "Its chats were deleted. Clawtrate couldn't verify this was still the bot's folder, so it left it alone.";
  return left.filesLeft === "busy"
    ? `Its chats were deleted, but files are still on ${on}. One is open in another program. Close it, then press Delete.`
    : `Its chats were deleted, but files are still on ${on}. Check for open files and make sure you have permission to delete them.`;
}

export const triedLine = (at: number, now: number): string =>
  `${listDay(at, now)} at ${clockTime(at)}`;

export const unfinishedNotice = (left: readonly UnfinishedDeletion[]): string =>
  left.length === 1
    ? `${UNFINISHED_WORDS.title(left[0]!)}.`
    : `Clawtrate couldn't finish deleting ${left.length} bots.`;

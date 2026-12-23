// Why a bot's message to another bot didn't go when it was for its files, as its card says it to the
// person, from the engine's mark (`WorkItem.refusedFiles`). The bot reads words of its own.
import { MAX_BOT_MESSAGE_FILES } from "@clawtrate/core";
import type { FilesRefused } from "@clawtrate/engine/wire";
import { shownFileName } from "./cards.ts";

/**
 * The sentence for `refused`: `from` is the bot that asked, `to` the one it named. None without a
 * mark, or for one this app doesn't know: the card then gives the engine's own words.
 */
export function filesRefusedLine(
  refused: FilesRefused | undefined,
  { from, to }: { from: string; to: string },
): string | undefined {
  if (refused === undefined) return undefined;
  const file = shownFileName(refused.name ?? "A file");
  switch (refused.why) {
    case "changed":
      return `${file} changed after you were asked, so nothing was sent.`;
    case "given-changed":
      return `${file} changed since you gave it to ${from}, so nothing was sent.`;
    case "not-there":
      return `${file} isn't in ${from}'s folder, so nothing was sent.`;
    case "not-its-own":
      return `${from} can only send files from its own folder or ones you gave it, so nothing was sent.`;
    case "bad-name":
      return `${file} has a name that can't be sent, so nothing was sent.`;
    case "named-twice":
      return `${file} is listed twice, so nothing was sent.`;
    case "too-big":
      return `${file} is too big to send, so nothing was sent.`;
    case "too-many":
      return `A message can carry ${MAX_BOT_MESSAGE_FILES} files at most, so nothing was sent.`;
    case "too-big-together":
      return "These files are too big to send together, so nothing was sent.";
    case "to-elsewhere":
      return `${to} works on another computer. Files can't go with a message there yet.`;
    case "from-elsewhere":
      return `${from} works on another computer. Files can't go with a message from there yet.`;
    case "no-folder":
      return `Files can't be put in ${to}'s folder, so nothing was sent.`;
    case "own-asks":
      return "Files can't go with a message from this bot yet.";
    default:
      return undefined;
  }
}

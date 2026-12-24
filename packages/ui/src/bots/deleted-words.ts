// The words for the bots others deleted: one sentence for each, in the list and in the notice, and
// the notice's for several. Nobody known is never "someone": the device is named, or nothing is.
// Pure, so the phone can take them too.
import type { DeletedBot } from "@clawtrate/core";
import { clockTime, listDay } from "../format.ts";
import { ACCESS_WORDS } from "../connections/words.ts";
import { PEOPLE_NAME } from "../settings/people-words.ts";
import { changedDay } from "./changed-words.ts";

export const DELETED_WORDS = {
  heading: "Deleted bots",
  folderKept: "Its folder was kept.",
  readFailed: "Clawtrate couldn't read which bots were deleted.",
} as const;

/** The section `DeletedBots` stands in, as the notice for several names it: People where it is. */
export const deletedPlace = (people: boolean) =>
  `Settings › ${people ? PEOPLE_NAME : ACCESS_WORDS.section}`;

/** The day, as a sentence names it: with its year once that is over. */
function dayOf(at: number, now: number): string {
  const day = changedDay(at, now);
  return /^(today|yesterday|[A-Z][a-z]+day)$/.test(day) ? day : listDay(at, now);
}

/** "Kit deleted Otto for good on Monday at 2:05 PM." */
export function deletedLine({ name, at, forGood, by, device }: DeletedBot, now: number): string {
  const day = dayOf(at, now);
  const when = `${day === "today" || day === "yesterday" ? day : `on ${day}`} at ${clockTime(at)}`;
  const good = forGood ? " for good" : "";
  if (by !== undefined) return `${by} deleted ${name}${good} ${when}.`;
  return `${name} was deleted${good}${device === undefined ? "" : ` from ${device}`} ${when}.`;
}

/** What the notice says of `bots`, newest first and none told before: the one, or how many. */
export function deletedNotice(bots: readonly DeletedBot[], now: number, place: string): string {
  const [first] = bots;
  if (first === undefined) return "";
  if (bots.length === 1)
    return `${deletedLine(first, now)}${first.folderKept ? ` ${DELETED_WORDS.folderKept}` : ""}`;
  const day = dayOf(Math.min(...bots.map(({ at }) => at)), now);
  const when = day === "today" ? day : `since ${day}`;
  const same = (key: "by" | "device") => bots.every((bot) => bot[key] === first[key]);
  const many = `${bots.length} bots`;
  const said =
    first.by !== undefined && same("by")
      ? `${first.by} deleted ${many} ${when}.`
      : first.by === undefined && first.device !== undefined && same("by") && same("device")
        ? `${many} were deleted from ${first.device} ${when}.`
        : `${many} were deleted ${when}.`;
  return `${said} See ${place}.`;
}

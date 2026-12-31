// What a request to read one file, or to search one folder, says on its card and in Needs you:
// the place by its name, and where it is, as the computer it is on told it (`ApprovalAction.place`).

import { shownExactly, type ApprovalAction } from "./approvals.ts";
import { inWords } from "./command-title.ts";
import { cutMiddle } from "./web-address.ts";

/** Characters of a place's name in a title. */
const NAME_CHARS = 80;

export type PlaceAsk = {
  /** "Read june.pdf", "Search in Invoices". */
  words: string;
  /** The folder it is in: "~/Documents". A long one with its middle cut. */
  folder(max: number): string;
  /** The place itself, whole: "~/Documents/june.pdf". */
  whole: string;
  /** What allowing it does, after the bot's name: "read it", "search it". */
  does: string;
  /** The words for "Always allow", which covers more than the one place in the title. */
  always: string;
  search: boolean;
  /** Whether the request's own words say it whole: they give the path of a file no link leads to. */
  said: boolean;
};

/** The one place a request reads or searches, or null for any other request. */
export function placeAsk(
  action: Pick<ApprovalAction, "kind" | "place"> | undefined,
): PlaceAsk | null {
  if (action?.kind !== "tool" || action.place === undefined) return null;
  const { name, folder, search = false, asGiven = false } = action.place;
  const at = shownExactly(folder);
  const parts = at.includes("\\") ? "\\" : "/";
  return {
    words: `${search ? "Search in" : "Read"} ${inWords(name, NAME_CHARS)}`,
    folder: (max) => cutMiddle(at, max),
    whole: `${at}${/[\\/]$/u.test(at) ? "" : parts}${shownExactly(name)}`,
    does: search ? "search it" : "read it",
    always: search ? "Always allow any folder" : "Always allow any file",
    search,
    said: asGiven && !search,
  };
}

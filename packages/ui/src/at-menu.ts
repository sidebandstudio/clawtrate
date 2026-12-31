// The "@" menu's tasks and its order once something is typed (F-070). Which of the list's tasks
// may be linked is asked of the host in groups no larger than one `linkTasks` takes, so a long
// list loses none; a group that fails fails the whole read, which the menu says, and is never
// taken for "no tasks". Typed, the rows that match go exact first, then those that start with what
// was typed, then the rest, before the menu is cut to the rows it shows; within each, and for a
// bare "@", the order is as the menu put them (`atMenuRows`).
import { MAX_SHOWN, type ClawtrateBridge, type LinkedThread, type MenuRow } from "@clawtrate/core";
import { folded } from "./menu-rows.ts";

/** The most keys one `linkTasks` takes (the bridge's own bound). */
export const LINK_BATCH = 200;

/**
 * How many groups are asked at once. The list isn't bounded upstream (the engine's shell lists
 * every task), so a long one is asked a little at a time: two keeps one group ready behind the
 * one being answered, without many reads of the host at once.
 */
export const LINK_GROUPS_AT_ONCE = 2;

/** Why a read of the groups stopped without an answer. */
export const FOREIGN_ANSWER = "An answer came for another computer.";

/**
 * A group answered for another engine than the one asked: the menu says only that it couldn't load
 * the list (`AT_MENU_WORDS.unavailable`); the reason is the engine's affair, kept for tests.
 */
export class ForeignAnswerError extends Error {
  constructor() {
    super(FOREIGN_ANSWER);
    this.name = "ForeignAnswerError";
  }
}
export const NO_LONGER_ASKED = "This menu was read again.";

/** What the menu says when more rows match than it shows (`shown`: how many it shows). */
export const AT_MENU_WORDS = {
  more: (shown: number) => `Showing ${shown} matches. Type more to narrow the list.`,
  partial: "Some of the bot's files weren't searched, so one may be missing.",
  unavailable: "Couldn't load the list.",
} as const;

/**
 * The tasks of `keys` that may be linked on the engine `engine`, asked in groups of at most
 * `LINK_BATCH`, at most `LINK_GROUPS_AT_ONCE` at a time, in the order of `keys`. Each group's
 * answer is checked as it comes: a link of another engine fails the whole read. A group refused or
 * unanswered fails it too, and once the read has failed, or `still` says it is no longer the one
 * wanted (another engine, a newer read), no further group is asked.
 */
export async function linkableInBatches(
  invoke: ClawtrateBridge["invoke"],
  keys: readonly string[],
  engine: string,
  still: () => boolean = () => true,
): Promise<LinkedThread[]> {
  const groups: string[][] = [];
  for (let at = 0; at < keys.length; at += LINK_BATCH) groups.push(keys.slice(at, at + LINK_BATCH));
  const answers: LinkedThread[][] = [];
  let next = 0;
  let stopped = false;
  const asker = async () => {
    while (next < groups.length) {
      if (stopped) return;
      if (!still()) {
        stopped = true;
        throw new Error(NO_LONGER_ASKED);
      }
      const at = next++;
      try {
        const answer = await invoke({ type: "linkTasks", keys: groups[at]! });
        if (answer.some(({ link }) => link.gateway !== engine)) throw new ForeignAnswerError();
        answers[at] = answer;
      } catch (error) {
        stopped = true;
        throw error;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(LINK_GROUPS_AT_ONCE, groups.length) }, asker));
  return answers.flat();
}

/** How well a row's words meet what was typed: 0 exact, 1 at the start, 2 anywhere else. */
function closeness(row: MenuRow, typed: string): number {
  // The same words `matches` reads: a thread and a file by their name, anything else by its
  // insert too.
  const words = [row.name, ...(row.kind === "thread" || row.kind === "file" ? [] : [row.insert])];
  const lower = words.map(folded);
  if (lower.includes(typed)) return 0;
  if (lower.some((word) => word.startsWith(typed))) return 1;
  return 2;
}

/**
 * The rows that match, closest first once something is typed: exact, at the start, anywhere,
 * across bots, routines, files and tasks, each in the order given. Nothing typed: as given.
 */
export function closestFirst(rows: readonly MenuRow[], query: string): MenuRow[] {
  const typed = folded(query);
  if (!typed) return [...rows];
  return rows
    .map((row, at) => ({ row, at, rank: closeness(row, typed) }))
    .sort((a, b) => a.rank - b.rank || a.at - b.at)
    .map(({ row }) => row);
}

/** The rows the menu shows, and whether more matched than it shows (only once something is typed). */
export function shownAt(matched: readonly MenuRow[], query: string) {
  const ordered = closestFirst(matched, query);
  return {
    rows: ordered.slice(0, MAX_SHOWN),
    more: query !== "" && ordered.length > MAX_SHOWN,
  };
}

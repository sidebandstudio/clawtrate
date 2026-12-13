// The "@" menu's tasks and its order once something is typed (F-070). Which of the list's tasks
// may be linked is asked of the host in groups no larger than one `linkTasks` takes, so a long
// list loses none; a group that fails fails the whole read, which the menu says, and is never
// taken for "no tasks". Typed, the rows that match go exact first, then those that start with what
// was typed, then the rest, before the menu is cut to the rows it shows; within each, and for a
// bare "@", the order is as the menu put them (`atMenuRows`).
import { MAX_SHOWN, type ClawtrateBridge, type LinkedThread, type MenuRow } from "@clawtrate/core";

/** The most keys one `linkTasks` takes (the bridge's own bound). */
export const LINK_BATCH = 200;

/** What the menu says when more rows match than it shows. */
export const AT_MENU_WORDS = {
  more: "More match than fit here. Type more of the name to narrow it.",
} as const;

/**
 * The tasks of `keys` that may be linked, asked in groups of at most `LINK_BATCH`, in the order of
 * `keys`. Any group refused or unanswered rejects the whole: none of it is taken as an answer.
 */
export async function linkableInBatches(
  invoke: ClawtrateBridge["invoke"],
  keys: readonly string[],
): Promise<LinkedThread[]> {
  const groups: string[][] = [];
  for (let at = 0; at < keys.length; at += LINK_BATCH) groups.push(keys.slice(at, at + LINK_BATCH));
  const answers = await Promise.all(
    groups.map((group) => invoke({ type: "linkTasks", keys: group })),
  );
  return answers.flat();
}

/** How well a row's words meet what was typed: 0 exact, 1 at the start, 2 anywhere else. */
function closeness(row: MenuRow, typed: string): number {
  // The same words `matches` reads: a thread and a file by their name, anything else by its
  // insert too.
  const words = [row.name, ...(row.kind === "thread" || row.kind === "file" ? [] : [row.insert])];
  const lower = words.map((word) => word.toLowerCase());
  if (lower.includes(typed)) return 0;
  if (lower.some((word) => word.startsWith(typed))) return 1;
  return 2;
}

/**
 * The rows that match, closest first once something is typed: exact, at the start, anywhere,
 * across bots, routines, files and tasks, each in the order given. Nothing typed: as given.
 */
export function closestFirst(rows: readonly MenuRow[], query: string): MenuRow[] {
  const typed = query.toLowerCase();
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

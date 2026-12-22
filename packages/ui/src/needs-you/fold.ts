// Which rows of what needs the person the rail shows: open approvals first and never folded away,
// then the open questions, then the rows no longer waiting; past `NEEDS_YOU_SHOWN`, a footer
// folds the rest.

import type { Bot, Task, TaskAsking } from "@clawtrate/core";
import { railTaskTitle } from "../rail-task-title.ts";
import type { NeedsYouRow } from "./words.ts";

/** Every open request of the tasks of `bots`, the longest waiting first. */
export function needsYouRows(
  bots: readonly Bot[],
  tasksByBot: Readonly<Record<string, readonly Task[] | undefined>>,
): NeedsYouRow[] {
  const rows: NeedsYouRow[] = [];
  for (const bot of bots)
    for (const task of tasksByBot[bot.id] ?? [])
      if (task.status === "waiting" && task.asking)
        rows.push({
          asking: task.asking,
          botId: bot.id,
          botName: bot.name,
          taskKey: task.key,
          taskTitle: railTaskTitle(task),
        });
  return rows.sort((a, b) => a.asking.createdAt - b.asking.createdAt);
}

/** Rows shown before the footer, unless there are more open approvals than this. */
export const NEEDS_YOU_SHOWN = 3;
/** Rows no longer waiting kept in the list, the newest first; an older one goes. */
export const MAX_SETTLED_SHOWN = 3;

export type ListedRow = NeedsYouRow & { settled: boolean };

export function foldNeedsYou<
  Row extends { settled: boolean; asking: Pick<TaskAsking, "kind"> } = ListedRow,
>(rows: readonly Row[], open: boolean) {
  const approvals = rows.filter((row) => !row.settled && row.asking.kind === "approval");
  const ordered = [
    ...approvals,
    ...rows.filter((row) => !row.settled && row.asking.kind !== "approval"),
    ...rows.filter((row) => row.settled),
  ];
  const cap = Math.max(NEEDS_YOU_SHOWN, approvals.length);
  const folds = ordered.length > cap;
  const shown = folds && !open ? ordered.slice(0, cap) : ordered;
  return { shown, hidden: ordered.length - shown.length, folds };
}

/** Rows that left the list while their task still waits, runs or is queued, kept aside. */
export const MAX_ASIDE = 16;

/**
 * Where each row that left the list goes. The engine's task list carries only the request a task
 * waits on now, but on the record a task waits, runs or is queued while any request of it is
 * open: so a row is settled only once its task is none of these, or gone, and until then it is
 * kept aside, shown neither open nor settled. A row whose task waits on its request again is open
 * again. Settled rows go newest first, at most `MAX_SETTLED_SHOWN`, each until its task asks again.
 */
export function settledAfter(
  before: readonly NeedsYouRow[],
  open: readonly NeedsYouRow[],
  settled: readonly NeedsYouRow[],
  aside: readonly NeedsYouRow[],
  statusOf: (row: NeedsYouRow) => Task["status"] | undefined,
): { settled: NeedsYouRow[]; aside: NeedsYouRow[] } {
  const asking = new Set(open.map((row) => row.asking.requestId));
  const waiting = new Set(open.map((row) => `${row.botId}\n${row.taskKey}`));
  const left = [...before, ...aside]
    .filter((row) => !asking.has(row.asking.requestId))
    .filter((row, at, all) => all.findIndex((each) => same(each, row)) === at);
  const busy = (row: NeedsYouRow) => {
    const status = statusOf(row);
    return status === "waiting" || status === "running" || status === "queued";
  };
  return {
    settled: [...left.filter((row) => !busy(row)), ...settled]
      .filter((row, at, all) => all.findIndex((each) => same(each, row)) === at)
      .filter((row) => !waiting.has(`${row.botId}\n${row.taskKey}`))
      .slice(0, MAX_SETTLED_SHOWN),
    aside: left.filter(busy).slice(0, MAX_ASIDE),
  };
}

const same = (a: NeedsYouRow, b: NeedsYouRow) => a.asking.requestId === b.asking.requestId;

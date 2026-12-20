// Which rows of what needs the person the rail shows: open approvals first and never folded away,
// then the open questions, then the rows no longer waiting; past `NEEDS_YOU_SHOWN`, a footer
// folds the rest.

import type { NeedsYouRow } from "./words.ts";

/** Rows shown before the footer, unless there are more open approvals than this. */
export const NEEDS_YOU_SHOWN = 3;
/** Rows no longer waiting kept in the list, the newest first; an older one goes. */
export const MAX_SETTLED_SHOWN = 3;

export type ListedRow = NeedsYouRow & { settled: boolean };

export function foldNeedsYou(rows: readonly ListedRow[], open: boolean) {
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

/**
 * The rows no longer waiting, after the open rows moved from `before` to `open`: each that went
 * from the list joins them, newest first, and one whose task waits again leaves them.
 */
export function settledAfter(
  before: readonly NeedsYouRow[],
  open: readonly NeedsYouRow[],
  settled: readonly NeedsYouRow[],
): NeedsYouRow[] {
  const asking = new Set(open.map((row) => row.asking.requestId));
  const waiting = new Set(open.map((row) => `${row.botId}\n${row.taskKey}`));
  const gone = before.filter((row) => !asking.has(row.asking.requestId));
  return [...gone, ...settled]
    .filter((row, at, all) => all.findIndex((each) => same(each, row)) === at)
    .filter((row) => !waiting.has(`${row.botId}\n${row.taskKey}`))
    .slice(0, MAX_SETTLED_SHOWN);
}

const same = (a: NeedsYouRow, b: NeedsYouRow) => a.asking.requestId === b.asking.requestId;

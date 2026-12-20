// The rail's "Needs you": every question and approval a task waits on, across the bots listed, each
// a row that leads with the decision and says what answering it changes. A row opens its task,
// where the request is answered; nothing is answered from here. A request answered or closed on
// any device leaves its row quiet, "No longer waiting", until its task is opened; one still open
// on the record while its task waits on another, runs or is queued is never drawn as settled.

import type { Bot, Task } from "@clawtrate/core";
import { useMemo, useState } from "react";
import { railTaskTitle } from "../rail-task-title.ts";
import { foldNeedsYou, settledAfter, type ListedRow } from "./fold.ts";
import { moreLine, NEEDS_YOU, needsYouWords, type NeedsYouRow } from "./words.ts";
import "./needs-you.css";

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

export function NeedsYou({
  bots,
  tasksByBot,
  place,
  onOpen,
}: {
  bots: readonly Bot[];
  tasksByBot: Readonly<Record<string, readonly Task[] | undefined>>;
  /** The engine the rows are of: another one starts the list anew. */
  place: string | null;
  onOpen: (botId: string, key: string) => void;
}) {
  const open = useMemo(() => needsYouRows(bots, tasksByBot), [bots, tasksByBot]);
  const empty = {
    place,
    tasksByBot,
    open,
    settled: [] as NeedsYouRow[],
    aside: [] as NeedsYouRow[],
  };
  const [held, setHeld] = useState(empty);
  if (held.place !== place) setHeld(empty);
  else if (held.tasksByBot !== tasksByBot) {
    // Read from the task list as it is now: whether each row that left it still has its task busy.
    const statusOf = (row: NeedsYouRow) =>
      tasksByBot[row.botId]?.find((task) => task.key === row.taskKey)?.status;
    setHeld({
      place,
      tasksByBot,
      open,
      ...settledAfter(held.open, open, held.settled, held.aside, statusOf),
    });
  }
  const [unfolded, setUnfolded] = useState(false);
  const rows: ListedRow[] = [
    ...open.map((row) => ({ ...row, settled: false })),
    ...held.settled.map((row) => ({ ...row, settled: true })),
  ];
  if (rows.length === 0) return null;
  const { shown, hidden, folds } = foldNeedsYou(rows, unfolded);
  const choose = (row: ListedRow) => {
    if (row.settled)
      setHeld((now) => ({
        ...now,
        settled: now.settled.filter((each) => each.asking.requestId !== row.asking.requestId),
      }));
    onOpen(row.botId, row.taskKey);
  };
  return (
    <li className="rail-needs" data-testid="rail-needs-you">
      <div className="rail-head">
        <h2 id="rail-needs-head">{NEEDS_YOU}</h2>
        {open.length > 0 && (
          <span className="rail-needs-count" aria-label={`${open.length} waiting`}>
            {open.length}
          </span>
        )}
      </div>
      <ul className="rail-needs-list" aria-labelledby="rail-needs-head">
        {shown.map((row) => {
          const words = needsYouWords(row, row.settled);
          return (
            <li key={row.asking.requestId}>
              <button
                type="button"
                className="rail-need"
                data-testid="rail-need"
                data-kind={row.asking.kind}
                data-settled={row.settled || undefined}
                aria-label={words.label}
                onClick={() => choose(row)}
              >
                <span className="rail-need-kind" aria-hidden="true">
                  {words.kind}
                </span>
                <span className="rail-need-decision" aria-hidden="true">
                  {words.decision}
                </span>
                {words.change && (
                  <span className="rail-need-change" aria-hidden="true">
                    {words.change}
                  </span>
                )}
                <span className="rail-need-from" aria-hidden="true">
                  <bdi>{words.from}</bdi>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      {folds && (
        <button
          type="button"
          className="rail-needs-more"
          aria-expanded={unfolded}
          onClick={() => setUnfolded((now) => !now)}
        >
          {moreLine(hidden, unfolded)}
        </button>
      )}
    </li>
  );
}

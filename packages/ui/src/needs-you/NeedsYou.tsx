// The rail's "Needs you": every question and approval a task waits on, across the bots listed, each
// a row that leads with the decision and says what answering it changes. A row opens its task,
// where the request is answered; nothing is answered from here. A request answered or closed on
// any device leaves its row quiet, "No longer waiting", until its task is opened; one still open
// on the record while its task waits on another, runs or is queued is never drawn as settled.

import type { Bot, Task } from "@clawtrate/core";
import { useEffect, useMemo, useRef, useState } from "react";
import { ComputerRow, useComputerQuestion } from "../joining/ComputerQuestion.tsx";
import { useJoinQuestion } from "../joining/JoinQuestion.tsx";
import { JoinRow } from "../joining/JoinRow.tsx";
import { foldNeedsYou, needsYouRows, settledAfter, type ListedRow } from "./fold.ts";
import { moreLine, NEEDS_YOU, needsYouWords, type NeedsYouRow } from "./words.ts";
import "./needs-you.css";

export function NeedsYou({
  bots,
  tasksByBot,
  place,
  on,
  here,
  asked,
  onOpen,
}: {
  bots: readonly Bot[];
  tasksByBot: Readonly<Record<string, readonly Task[] | undefined>>;
  /** The engine the rows are of: another one starts the list anew. */
  place: string | null;
  /** On a device that isn't the owner's, the computer the bots live on (`allowedOn`). */
  on: string | undefined;
  /** The engine's own computer to its owner (`ownMac`). */
  here?: string;
  /** A link asks for the list: all of it shows, with the keyboard on a bot's first request. */
  asked: boolean;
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
  if (asked && !unfolded) setUnfolded(true);
  const listRef = useRef<HTMLUListElement>(null);
  useEffect(() => {
    if (!asked) return;
    const list = listRef.current;
    // Not on a device that waits to be let in or a change to the computers, which stand above.
    const first =
      list?.querySelector<HTMLElement>(".rail-need[data-kind]:not([data-settled])") ??
      list?.querySelector<HTMLElement>(".rail-need");
    first?.focus();
  }, [asked]);
  const rows: ListedRow[] = [
    ...open.map((row) => ({ ...row, settled: false })),
    ...held.settled.map((row) => ({ ...row, settled: true })),
  ];
  // The devices that wait to be let in, and a change to the computers, come first and never fold away.
  const { requests, ask } = useJoinQuestion();
  const computer = useComputerQuestion();
  const above = requests.length + (computer.ask === null ? 0 : 1);
  if (rows.length === 0 && above === 0) return null;
  const waiting = above + open.length;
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
        {waiting > 0 && (
          <span className="rail-needs-count" aria-label={`${waiting} waiting`}>
            {waiting}
          </span>
        )}
      </div>
      <ul className="rail-needs-list" aria-labelledby="rail-needs-head" ref={listRef}>
        {requests.map((request) => (
          <JoinRow key={request.id} request={request} onAsk={ask} />
        ))}
        {computer.ask !== null && <ComputerRow ask={computer.ask} onOpen={computer.open} />}
        {shown.map((row) => {
          const words = needsYouWords(row, row.settled, on, here);
          return (
            <li key={row.asking.requestId}>
              <button
                type="button"
                className="rail-need"
                data-testid="rail-need"
                data-kind={row.asking.kind}
                data-settled={row.settled || undefined}
                data-whole={words.whole}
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

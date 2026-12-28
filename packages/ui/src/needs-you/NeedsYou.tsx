// The rail's "Needs you": every question and approval a task waits on, across the bots listed, each
// a row that leads with the decision and says what answering it changes. A row opens its task,
// where the request is answered; nothing is answered from here. A request answered or closed on
// any device leaves the list at once: its task's chat keeps the record of it.

import type { Bot, Task } from "@clawtrate/core";
import { useEffect, useMemo, useRef, useState } from "react";
import { ComputerRow, useComputerQuestion } from "../joining/ComputerQuestion.tsx";
import { useJoinQuestion } from "../joining/JoinQuestion.tsx";
import { JoinRow } from "../joining/JoinRow.tsx";
import { foldNeedsYou, needsYouRows } from "./fold.ts";
import { moreLine, NEEDS_YOU, needsYouWords } from "./words.ts";
import "./needs-you.css";

export function NeedsYou({
  bots,
  tasksByBot,
  on,
  asked,
  onOpen,
}: {
  bots: readonly Bot[];
  tasksByBot: Readonly<Record<string, readonly Task[] | undefined>>;
  /** On a device that isn't the owner's, the computer the bots live on (`allowedOn`). */
  on: string | undefined;
  /** A link asks for the list: all of it shows, with the keyboard on a bot's first request. */
  asked: boolean;
  onOpen: (botId: string, key: string) => void;
}) {
  const open = useMemo(() => needsYouRows(bots, tasksByBot), [bots, tasksByBot]);
  const [unfolded, setUnfolded] = useState(false);
  if (asked && !unfolded) setUnfolded(true);
  const listRef = useRef<HTMLUListElement>(null);
  useEffect(() => {
    if (!asked) return;
    const list = listRef.current;
    // Not on a device that waits to be let in or a change to the computers, which stand above.
    const first =
      list?.querySelector<HTMLElement>(".rail-need[data-kind]") ??
      list?.querySelector<HTMLElement>(".rail-need");
    first?.focus();
  }, [asked]);
  // The devices that wait to be let in, and a change to the computers, come first and never fold away.
  const { requests, ask } = useJoinQuestion();
  const computer = useComputerQuestion();
  const above = requests.length + (computer.ask === null ? 0 : 1);
  if (open.length === 0 && above === 0) return null;
  const waiting = above + open.length;
  const { shown, hidden, folds } = foldNeedsYou(open, unfolded);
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
          const words = needsYouWords(row, false, on, true);
          return (
            <li key={row.asking.requestId}>
              <button
                type="button"
                className="rail-need"
                data-testid="rail-need"
                data-kind={row.asking.kind}
                data-whole={words.whole}
                aria-label={words.label}
                onClick={() => onOpen(row.botId, row.taskKey)}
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

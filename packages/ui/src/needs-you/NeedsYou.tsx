// The rail's "Needs you": every question and approval a task waits on, across the bots listed, each
// a row that leads with the decision and says what answering it changes. A row opens its task at
// the request, where it is answered; nothing is answered from here. A request answered or closed on
// any device leaves the list at once: its task's chat keeps the record of it. The keyboard on it then
// goes to the row in its place, or to a bot where none is left.

import type { BotHome } from "@clawtrate/core";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useMinuteClock } from "../cards/context.tsx";
import { waitTitle } from "../cards/service-card-words.ts";
import { useHeldAbove } from "../held-order.ts";
import { ComputerRow, useComputerQuestion } from "../joining/ComputerQuestion.tsx";
import { useJoinQuestion } from "../joining/JoinQuestion.tsx";
import { JoinRow } from "../joining/JoinRow.tsx";
import { homeLabel } from "../format.ts";
import { foldNeedsYou } from "./fold.ts";
import { moreLine, NEEDS_YOU, needsYouWords, type NeedsYouRow } from "./words.ts";
import "./needs-you.css";

export function NeedsYou({
  open,
  on,
  asked,
  pointing,
  dragging,
  onOpen,
  onLeft,
}: {
  open: readonly (NeedsYouRow & { home?: BotHome })[];
  /** On a device that isn't the owner's, the computer the bots live on (`allowedOn`). */
  on: string | undefined;
  /** A link asks for the list: all of it shows, with the keyboard on a bot's first request. */
  asked: boolean;
  /** The person points at the list, or drags a bot in it: the bots under it stay where they are. */
  pointing: boolean;
  dragging: boolean;
  onOpen: (row: NeedsYouRow, home?: BotHome) => void;
  /** The last row went with the keyboard on it. */
  onLeft: () => void;
}) {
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
  /** The place of a row that has just gone with the keyboard on it. */
  const gone = useRef<number | null>(null);
  useLayoutEffect(() => {
    const at = gone.current;
    gone.current = null;
    if (at === null) return;
    const now = document.activeElement;
    if (now !== null && now !== document.body && now.isConnected) return;
    const rows = listRef.current?.querySelectorAll<HTMLElement>(".rail-need") ?? [];
    if (rows.length > 0) rows[Math.min(at, rows.length - 1)]!.focus();
    else onLeft();
  });
  // A row can say when its channel was linked, with the day once that is another one.
  const clock = useMinuteClock();
  const said = (row: NeedsYouRow): NeedsYouRow =>
    row.service
      ? { ...row, asking: { ...row.asking, prompt: waitTitle(row.service, clock) } }
      : row;
  const waiting = above + open.length;
  const drawn = useHeldAbove(
    { open, requests, computer: computer.ask },
    JSON.stringify([
      requests.map(({ id }) => id),
      computer.ask !== null,
      open.map(({ home, taskKey, asking }) => [home?.id, taskKey, asking.requestId]),
    ]),
    pointing && !asked,
    dragging && !asked,
  );
  if (drawn.open.length === 0 && drawn.requests.length === 0 && drawn.computer === null)
    return null;
  const { shown, hidden, folds } = foldNeedsYou(drawn.open, unfolded);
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
        {drawn.requests.map((request) => (
          <JoinRow
            key={request.id}
            request={request}
            // One that is over, still drawn under the pointer, asks nothing.
            onAsk={(each) => requests.some(({ id }) => id === each.id) && ask(each)}
          />
        ))}
        {drawn.computer !== null && (
          <ComputerRow
            ask={drawn.computer}
            onOpen={() => computer.ask !== null && computer.open(computer.ask)}
          />
        )}
        {shown.map((row, at) => (
          <NeedRow
            key={JSON.stringify([row.home?.id, row.taskKey, row.asking.requestId])}
            words={needsYouWords(said(row), false, row.home ? homeLabel(row.home) : on, true)}
            kind={row.asking.kind}
            onOpen={() => onOpen(row, row.home)}
            onGone={() => (gone.current = above + at)}
          />
        ))}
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

/** A request that waits. `onGone`: it leaves the list with the keyboard on it. */
function NeedRow({
  words: { place, ...usual },
  kind,
  onOpen,
  onGone,
}: {
  words: ReturnType<typeof needsYouWords>;
  kind: string;
  onOpen: () => void;
  onGone: () => void;
}) {
  const words = { ...usual, ...place };
  const button = useRef<HTMLButtonElement>(null);
  const latest = useRef(onGone);
  useLayoutEffect(() => {
    latest.current = onGone;
  });
  useLayoutEffect(() => {
    const row = button.current;
    // Still on the page here: layout cleanups run before it goes.
    return () => {
      if (row !== null && document.activeElement === row) latest.current();
    };
  }, []);
  return (
    <li>
      <button
        ref={button}
        type="button"
        className="rail-need"
        data-testid="rail-need"
        data-kind={kind}
        data-whole={words.whole}
        aria-label={words.label}
        onClick={onOpen}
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
}

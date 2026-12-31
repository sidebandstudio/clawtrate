// The note over a task's message box once its bot has reached its weekly limit (#6473): the bot's
// main chat has the engine's own line, and the other tasks this. It says what the engine counted,
// holds nothing back, and goes when it is closed, the limit changes or the week turns.
import type { Bot, BotWeek } from "@clawtrate/core";
import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { useNowUntil } from "../bots/UsedUp.tsx";
import { useClawtrateState } from "../bridge.tsx";
import { CloseIcon } from "../icons.tsx";
import { limitKey, tellReached, useTold } from "./limit-told.ts";
import { limitNow, limitReachedNote, WEEK_LIMIT_WORDS as W } from "./week-limit-words.ts";
import { useBotWeeks, useWeekLimit } from "./WeekLimit.tsx";

export function WeekLimitNote({
  bot,
  announce,
  fallbackFocus,
}: {
  bot: Bot;
  announce: (text: string) => void;
  /** Where the keyboard goes when the note it was in goes: the message box. */
  fallbackFocus: RefObject<HTMLElement | null>;
}) {
  const { connection } = useClawtrateState();
  const change = useWeekLimit(announce, fallbackFocus);
  // What runs used is not a Member's to see: the engine refuses them this read.
  const member = connection.cantRunComputer === true && !connection.canManage;
  const limited = bot.weekLimit?.held === true;
  const read = useBotWeeks([bot], limited).get(bot.id);
  // A new connection reads the week again. What was read before holds until then: use only grows.
  const [last, setLast] = useState<BotWeek | undefined>(read);
  const week = member ? null : (read ?? last ?? null);
  if (last !== (week ?? undefined)) setLast(week ?? undefined);
  const now = useNowUntil([week?.resetsAt]);
  const words = limitReachedNote(bot, week, now);
  const limit = limitNow(bot, week, now);
  const key = limit && limitKey(connection.gatewayId, bot.id, limit);
  const told = useTold(key, now);
  const shown = words !== null && !told && !change.notice;

  // The keyboard was on a button that went with the note.
  const focused = useRef<Element | null>(null);
  useLayoutEffect(() => {
    if (focused.current === null || focused.current.isConnected) return;
    focused.current = null;
    if ((document.activeElement ?? document.body) === document.body) fallbackFocus.current?.focus();
  });

  return (
    <>
      {change.notice && <div className="c-composer-notes">{change.notice}</div>}
      {shown && (
        <div className="c-composer-notes">
          <div
            className="c-composer-note week-note"
            data-tone="neutral"
            role="status"
            data-testid="week-limit-note"
            onFocus={(event) => (focused.current = event.target)}
            onBlur={(event) => {
              if (event.target.isConnected) focused.current = null;
            }}
          >
            <p>
              {words}
              {!connection.canManage && ` ${W.managers}`}
            </p>
            {connection.canManage && (
              <button
                type="button"
                className="button"
                data-size="sm"
                disabled={connection.status !== "connected"}
                onClick={() => change.open(bot.id)}
              >
                {W.change}
              </button>
            )}
            <button
              type="button"
              className="icon-button"
              data-variant="quiet"
              aria-label="Dismiss"
              title="Dismiss"
              onClick={() => key !== null && week !== null && tellReached(key, week.resetsAt)}
            >
              <CloseIcon />
            </button>
          </div>
        </div>
      )}
      {change.dialog}
    </>
  );
}

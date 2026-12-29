// New work refused because its bot has used its tokens for the week (#4659): the engine's sentence
// where the send was made, with Change limit and Send once anyway for who may. The words and files
// stay where they are. Raised or removed, by this press or anywhere else, the line goes, and the
// notice of the change, with its Undo, stands in its place until it goes too.
import type { Bot, WeekLimitRefused } from "@clawtrate/core";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { useNowUntil } from "../bots/UsedUp.tsx";
import { useClawtrateState } from "../bridge.tsx";
import { CloseIcon } from "../icons.tsx";
import { limitKey, tellReached } from "./limit-told.ts";
import { refusalOver, WEEK_LIMIT_WORDS as W } from "./week-limit-words.ts";
import { useWeekLimit } from "./WeekLimit.tsx";

/** A refusal at a weekly limit, as a screen keeps it: whose, and the engine's own sentence. */
export type AtWeekLimit = { refused: WeekLimitRefused; reason: string };

const quiet = () => {};

/**
 * Whether `refused` still stands at `now`: false with none, and once the week turned or the limit
 * was raised, removed or set to warn since.
 */
export function useStillRefused(
  refused: WeekLimitRefused | undefined,
  bots: readonly Bot[],
  now: number,
): boolean {
  const limit = bots.find((each) => each.id === refused?.botId)?.weekLimit;
  // The limit as the list had it when this was refused: the list may be a moment behind.
  const [first, setFirst] = useState({ refused, limit: JSON.stringify(limit) });
  if (first.refused !== refused) setFirst({ refused, limit: JSON.stringify(limit) });
  return refused !== undefined && !refusalOver(refused, limit, first.limit, now);
}

export function WeekLimitRefusal({
  at: { refused, reason },
  title,
  shelf = false,
  replaces = false,
  once = W.sendOnce,
  hideSend = false,
  disabled = false,
  stands,
  announce = quiet,
  fallbackFocus,
  onSend,
  onOver,
  onDismiss,
}: {
  at: AtWeekLimit;
  /** What didn't happen, before the engine's sentence. */
  title?: ReactNode;
  /** Among the composer's notices, drawn as one of them. */
  shelf?: boolean;
  /** In place of the button that made it: the keyboard that was on that one comes here. */
  replaces?: boolean;
  /** What doing it once anyway is called. */
  once?: string;
  /** The draft no longer identifies a single message to retry. */
  hideSend?: boolean;
  /** Nothing can be sent now: it is on its way, or there is nothing to send it with. */
  disabled?: boolean;
  /** Whether it still stands, where the screen knows it better than from the limit alone. */
  stands?: boolean;
  announce?: (text: string) => void;
  /** Where the keyboard goes when the line it was in goes. */
  fallbackFocus?: RefObject<HTMLElement | null>;
  /** The same send again, once, past the limit. */
  onSend: () => void;
  /** The limit no longer refuses it, and nothing is left to say. */
  onOver: () => void;
  onDismiss?: () => void;
}) {
  const { bots, connection } = useClawtrateState();
  const change = useWeekLimit(announce, fallbackFocus);
  const bot = bots.find((each) => each.id === refused.botId);
  const still = useStillRefused(refused, bots, useNowUntil([refused.resetsAt]));
  const over = !(stands ?? still);
  const done = over && !change.notice && !change.dialog;
  // It says what the note over the message box would (WeekLimitNote.tsx), which then needn't. By the
  // limit as listed, which the note goes by too.
  const limit = bot?.weekLimit;
  const said = over || !limit ? null : limitKey(connection.gatewayId, refused.botId, limit);
  useLayoutEffect(() => {
    if (said !== null) tellReached(said, refused.resetsAt);
  }, [said, refused.resetsAt]);
  const onOverNow = useRef(onOver);
  useEffect(() => {
    onOverNow.current = onOver;
  });
  useEffect(() => {
    if (done) onOverNow.current();
  }, [done]);
  const line = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (replaces && (document.activeElement ?? document.body) === document.body)
      line.current?.querySelector<HTMLElement>("button:enabled")?.focus();
  }, [replaces]);
  // The keyboard was on a button that went with the line, or in the dialog that ended it.
  const changing = Boolean(change.dialog);
  useLayoutEffect(() => {
    if (over && !changing && (document.activeElement ?? document.body) === document.body)
      fallbackFocus?.current?.focus();
  }, [over, changing, fallbackFocus]);
  return (
    <>
      {over ? (
        change.notice
      ) : (
        <div
          ref={line}
          className={shelf ? "week-refusal shelf-row" : "week-refusal"}
          role="alert"
          data-tone="danger"
          data-wrap=""
          data-testid="week-refusal"
        >
          <span className="shelf-text">
            {title && <b>{title}</b>} <span>{reason}</span>
          </span>
          {refused.mayChange && (
            <span className="week-refusal-acts">
              {bot?.weekLimit !== undefined && (
                <button
                  type="button"
                  className="button"
                  data-size="sm"
                  onClick={() => change.open(refused.botId)}
                >
                  {W.change}
                </button>
              )}
              {!hideSend && (
                <button
                  type="button"
                  className="button"
                  data-size="sm"
                  disabled={disabled}
                  onClick={onSend}
                >
                  {once}
                </button>
              )}
            </span>
          )}
          {onDismiss && (
            <button
              type="button"
              className="icon-button"
              data-variant="quiet"
              aria-label="Dismiss"
              title="Dismiss"
              onClick={onDismiss}
            >
              <CloseIcon />
            </button>
          )}
        </div>
      )}
      {change.dialog}
    </>
  );
}

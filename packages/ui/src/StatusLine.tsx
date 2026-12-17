import type { Bot, Run } from "@clawtrate/core";
import { useEffect, useState } from "react";
import { ClawtrateMark } from "./actions/ClawtrateMark.tsx";
import { Presence } from "./Avatar.tsx";
import { elapsed, statusLineName, type StatusLineView } from "./live.ts";

/** The wall-clock time, every second while `active`. */
export function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);
  return now;
}

/**
 * The last thing in a running turn (conversation.md, section 5): the bot's
 * avatar at 28 px and one short phrase, with the elapsed time. While an
 * action's card can be brought into view it is one button that does so,
 * moving focus to the card's line without opening it (7.8), and says so in its
 * name. With nothing to bring into view (no action running, or no card while
 * commands are hidden, 7.11) it is a plain line, not a tab stop, named by the
 * state and the phrase. Under it, without commands shown, is what the bot is
 * thinking. A new phrase rises in; under reduced motion it is replaced at once. After the phrase,
 * the run's actions so far.
 *
 * While a recognized Clawtrate tool with no row of its own runs (`StatusLineView.tool`), the line is
 * that tool's row: the Clawtrate mark in the bot's place, its baton moving above a ripple, a narrow
 * light crossing the words every three seconds, and a pill with the run's actions, from the second,
 * and its time. The motion is the running call's, so it ends with it; under reduced motion it is
 * still. The bot stays named in the line's name, in the bot list and in the chat's header.
 */
export function StatusLine({
  bot,
  view,
  onShow,
  actions = 0,
}: {
  bot: Bot;
  view: StatusLineView;
  onShow: (() => void) | null;
  /** The run's actions so far, said after the phrase as its run line will count them. */
  actions?: number;
}) {
  const now = useNow(view.startedAt !== null);
  const shown = view.startedAt !== null ? elapsed(now - view.startedAt) : null;
  // A run that has sent nothing for a while says how long, after its phrase (F-642).
  const said = view.nothingNew ? { ...view, phrase: `${view.phrase} · ${view.nothingNew}` } : view;
  const parts = view.tool ? (
    <>
      <ClawtrateMark live hidden />
      <span className="status-words" key={view.phrase}>
        <span className="status-phrase" data-testid="status-phrase">
          {view.phrase}
        </span>
        {/* The light that crosses the words: a copy of them, seen only through a moving band. */}
        <span className="status-sweep" aria-hidden="true">
          <span>{view.phrase}</span>
        </span>
      </span>
      {view.nothingNew && (
        <span className="status-nothing-new" data-testid="status-nothing-new">
          · {view.nothingNew}
        </span>
      )}
      {(actions > 1 || shown) && (
        <span className="status-meter">
          {actions > 1 && (
            <>
              <span className="status-actions" data-testid="status-actions">
                {actions} actions
              </span>
              {shown && <i aria-hidden="true" />}
            </>
          )}
          {shown && (
            <span className="status-elapsed" aria-hidden="true">
              {shown}
            </span>
          )}
        </span>
      )}
    </>
  ) : (
    <>
      <Presence bot={bot} state={view.state} badge={view.badge} hidden />
      <span className="status-phrase" key={view.phrase} data-testid="status-phrase">
        {view.phrase}
      </span>
      {view.nothingNew && (
        <span className="status-nothing-new" data-testid="status-nothing-new">
          · {view.nothingNew}
        </span>
      )}
      {actions > 0 && (
        <span className="status-actions" data-testid="status-actions">
          · {actions} {actions === 1 ? "action" : "actions"}
        </span>
      )}
      {shown && (
        <span className="status-elapsed" aria-hidden="true">
          {view.ownTool ? `· ${shown}` : shown}
        </span>
      )}
    </>
  );
  const common = {
    className: "status-line",
    "data-state": view.state,
    "data-tone": view.tone,
    ...(view.tool ? { "data-tool": view.tool } : {}),
    "data-testid": "status-line",
    title: said.phrase,
  };
  const line = onShow ? (
    <button type="button" {...common} aria-label={statusLineName(bot, said, true)} onClick={onShow}>
      {parts}
    </button>
  ) : (
    // Nothing to bring into view: a plain line, not a control (7.11).
    <div {...common} role="group" aria-label={view.name ?? statusLineName(bot, said, false)}>
      {parts}
    </div>
  );
  // Without commands shown, what the bot is thinking, as it thinks (7.11). Its latest words
  // are at the bottom, so the line keeps its last three lines.
  if (!view.thought) return line;
  return (
    <>
      {line}
      <p className="status-thought" data-testid="status-thought">
        <span>{view.thought}</span>
      </p>
    </>
  );
}

/**
 * The status line of a run that has just ended: drawn once more for its
 * 200 ms fade, then gone. A run that ended before this was first drawn (a
 * task opened later) has nothing to fade, nor has anything under reduced
 * motion; nothing waits on it.
 */
export function LeavingStatusLine({
  bot,
  run,
  view,
}: {
  bot: Bot;
  run: Run;
  view: StatusLineView;
}) {
  const [gone, setGone] = useState(
    () => reducedMotion() || run.endedAt === null || Date.now() - run.endedAt > 1500,
  );
  useEffect(() => {
    const timer = setTimeout(() => setGone(true), 200);
    return () => clearTimeout(timer);
  }, []);
  if (gone) return null;
  return (
    <div className="status-line" data-state={view.state} data-leaving="true" aria-hidden="true">
      <Presence bot={bot} state={view.state} badge={view.badge} hidden />
      <span className="status-phrase">{view.phrase}</span>
    </div>
  );
}

/** Reduced motion, from the system or from the app's own setting. */
function reducedMotion(): boolean {
  return (
    document.documentElement.dataset.motion === "reduce" ||
    (globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false)
  );
}

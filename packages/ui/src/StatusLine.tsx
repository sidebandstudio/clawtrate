import type { Bot, Run } from "@clawtrate/core";
import { useEffect, useId, useState, type ReactNode } from "react";
import { ClawtrateMark } from "./actions/ClawtrateMark.tsx";
import { useView, viewKeys } from "./actions/view-state.ts";
import { ChevronIcon } from "./icons.tsx";
import { Presence } from "./Avatar.tsx";
import {
  elapsed,
  LIMIT_SAID_FROM_MS,
  statusLineName,
  timeLimitWords,
  type StatusLineView,
} from "./live.ts";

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
 *
 * Where the run's actions are folded under the line (`folded`, `WorkingLine`), it opens in place to
 * them, by its chevron, through every action of the run. Its open state is the conversation's, so
 * "Show in chat" can open it, and the one the run's finished line has (#4730).
 */
export function StatusLine({
  bot,
  view,
  onShow,
  actions = 0,
  folded,
}: {
  bot: Bot;
  view: StatusLineView;
  onShow: (() => void) | null;
  /** The run's actions so far, said after the phrase as its run line will count them. */
  actions?: number;
  /** The run's actions folded under the line, which opens to them. */
  folded?: { taskKey: string; runId: string; body: ReactNode };
}) {
  const panelId = `status-panel-${useId().replace(/[^\w-]/g, "")}`;
  const [open, setOpen] = useView<boolean>(
    folded?.taskKey ?? "",
    viewKeys.run(folded?.runId ?? ""),
    false,
  );
  const chevron = folded && <ChevronIcon className="status-chevron" />;
  const now = useNow(view.startedAt !== null);
  const shown = view.startedAt !== null ? elapsed(now - view.startedAt) : null;
  // In the last minutes before its time limit a run says so (#7312). Else one that has sent nothing
  // for a while says how long (F-642). Either stands after its phrase.
  const left = view.stopsAt === undefined ? 0 : view.stopsAt - now;
  const limit =
    left > 0 && left <= LIMIT_SAID_FROM_MS ? timeLimitWords(Math.ceil(left / 60_000)) : null;
  const beside = limit ?? view.nothingNew;
  const said = beside ? { ...view, phrase: `${view.phrase} · ${beside}` } : view;
  const besideIt = beside && (
    <span
      className="status-nothing-new"
      data-testid={limit ? "status-limit" : "status-nothing-new"}
    >
      · {beside}
    </span>
  );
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
      {besideIt}
      {(actions > 1 || shown || chevron) && (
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
          {chevron}
        </span>
      )}
    </>
  ) : (
    <>
      <Presence bot={bot} state={view.state} badge={view.badge} hidden />
      <span className="status-phrase" key={view.phrase} data-testid="status-phrase">
        {view.phrase}
      </span>
      {besideIt}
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
      {chevron}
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
  const line = folded ? (
    // The run's actions are folded under it: the line opens to them in place.
    <button
      type="button"
      {...common}
      aria-label={statusLineName(bot, said, false)}
      aria-expanded={open}
      aria-controls={panelId}
      onClick={() => setOpen(!open)}
    >
      {parts}
    </button>
  ) : onShow ? (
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
  const thought = view.thought ? (
    <p className="status-thought" data-testid="status-thought">
      <span>{view.thought}</span>
    </p>
  ) : null;
  if (!folded && !thought) return line;
  return (
    <>
      {line}
      {thought}
      {folded && (
        <div
          id={panelId}
          className="status-panel"
          data-live-run={folded.runId}
          data-testid="status-panel"
          hidden={!open}
        >
          {folded.body}
        </div>
      )}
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

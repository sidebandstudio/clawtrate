// What a missed run's line shows before Run now: the routine as the engine has it at this moment,
// its whole instruction and where it runs. The line can be older than an edit. Each read comes with
// the engine's guard for exactly what it gave, and a run is only ever started with that guard.
import {
  isRoutineRunGuard,
  type ConnectionState,
  type Routine,
  type RoutineWhole,
  type Task,
} from "@clawtrate/core";
import { type FocusEvent, type ReactNode, useContext, useLayoutEffect, useRef } from "react";
import { useBridge } from "../bridge.tsx";
import { BriefShellContext } from "../brief/BriefReply.tsx";
import { machineName } from "../format.ts";
import { railTaskTitle } from "../rail-task-title.ts";
import { useKeyedRead } from "./read.ts";
import { fileLabel, isOver, ROUTINE_FILES, RUN_REVIEW as W, TEAM_HOLD, teamHold } from "./words.ts";

export type RunReview =
  | { status: "checking" }
  | { status: "failed"; error: string }
  /**
   * A blocked review shows no instruction. Its own page can still open. Offer a new
   * read alongside that link only when this engine can return a complete review.
   */
  | { status: "blocked"; why: string; again?: true; open?: Pick<Routine, "id" | "botId"> }
  | { status: "ready"; routine: RoutineWhole; runGuard: string };

/** A team pause needs the checks on the routine's own page, even with a valid run guard. */
function teamPause(routine: Routine): RunReview | null {
  const hold = routine.unconfirmedTeam ? "team-lost" : teamHold(routine);
  if (!hold) return null;
  const { id, botId } = routine;
  return { status: "blocked", why: `Paused. ${TEAM_HOLD[hold].why}`, open: { id, botId } };
}

/**
 * Reads the routine for its review, and again whenever the connection or the routine as listed is
 * another. Null, with nothing read, while Run now isn't offered. The second value reads again.
 */
export function useRunReview(
  listed: Routine | null,
  connected: boolean,
  connection: ConnectionState,
  listedOn: number,
  /** Whether the routine as just read may still be run from here. */
  offered: (fresh: Routine) => boolean,
): [RunReview | null, () => void] {
  const bridge = useBridge();
  const { gatewayId, target, connectedAt, clientId, deviceId, hello } = connection;
  // Drop an open review as soon as the list reports the hold. Clearing it requires a new read.
  const pause = listed && teamPause(listed);
  const key =
    listed &&
    !pause &&
    connected &&
    gatewayId !== null &&
    JSON.stringify([
      ...[gatewayId, target, connectedAt, clientId, deviceId, hello, listedOn],
      ...[listed.id, listed.botId, listed.change, listed.name, listed.text, listed.enabled],
      ...[listed.target, listed.sharedSessionKey, listed.deliver],
      ...[listed.fileIds, listed.lostFiles],
    ]);
  const [read, again] = useKeyedRead(
    key || null,
    () =>
      bridge.invoke({
        type: "readRoutine",
        id: listed!.id,
        review: true,
        stamp: { gatewayId, target },
      }),
    bridge,
  );
  if (!listed || pause) return [pause, again];
  if (read.status === "loading") return [{ status: "checking" }, again];
  if (read.status === "error") return [{ status: "failed", error: read.error }, again];
  const routine = read.value;
  const blocked = (why: string): [RunReview, () => void] => [{ status: "blocked", why }, again];
  if (routine === null) return blocked(W.unread);
  if (!offered(routine)) return blocked(W.notNow);
  const held = teamPause(routine);
  if (held) return [held, again];
  if (routine.files?.some((file) => file.lost)) return blocked(ROUTINE_FILES.lost(routine.files));
  if (routine.textCut) return blocked(W.tooLong);
  // An engine that keeps routines' files gives guards too: both came in one release.
  if (!isRoutineRunGuard(routine.runGuard)) {
    const open = { id: routine.id, botId: routine.botId };
    return connection.routineFiles
      ? [{ status: "blocked", why: W.noGuard, open, again: true }, again]
      : [{ status: "blocked", why: W.older(machineName(connection)), open }, again];
  }
  return [{ status: "ready", routine, runGuard: routine.runGuard }, again];
}

/** Where a run of it goes, by the chat's own name where that is listed. */
function runsIn(routine: Routine, tasks: readonly Task[], here: string | null, bot: string) {
  const key = routine.sharedSessionKey;
  const chat = tasks.find((each) => each.key === key);
  const phone = routine.deliver?.phone ? W.phone : "";
  if (routine.target === "isolated") return W.newChat(bot) + phone;
  if (key === undefined) return W.firstChat(bot) + phone;
  if (key === here) return W.thisChat(bot) + phone;
  return (chat ? W.namedChat(railTaskTitle(chat), bot) : W.unlistedChat(bot)) + phone;
}

export function RunReviewCard({
  review,
  now,
  tasks,
  taskKey,
  bot,
  button,
  held,
  onReveal,
  onAgain,
}: {
  review: RunReview;
  now: number;
  /**
   * What is said in place of the routine until the person asks to see it: another instruction than
   * the one they had, or a press that ran nothing. A press meant for what stood here before finds
   * no Run now, only the button that shows it.
   */
  held: "held" | "changed" | "refused" | null;
  onReveal: () => void;
  /** The routine's bot's chats. */
  tasks: readonly Task[];
  /** The chat this stands in. */
  taskKey: string | null;
  bot: string;
  /** Run now, for what is shown here. */
  button: ReactNode;
  onAgain: () => void;
}) {
  const shell = useContext(BriefShellContext);
  const card = useRef<HTMLDivElement>(null);
  // The button someone was on, until they go elsewhere. It goes while the routine is read again, and
  // the card has the keyboard until it is back. Nothing brings the keyboard to Run now.
  const place = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    const at = document.activeElement;
    if (!place.current || !card.current) return;
    if (at && at !== document.body && at !== card.current) return;
    const back = card.current.querySelector<HTMLElement>(`[data-place="${place.current}"]`);
    (back ?? card.current).focus({ preventScroll: true });
  });
  const keeps = {
    ...{ ref: card, tabIndex: -1, className: "run-review", "data-testid": "run-review" },
    onFocus({ target }: FocusEvent<HTMLDivElement>) {
      if (target !== card.current) place.current = target.dataset.place;
    },
    onBlur({ target }: FocusEvent<HTMLDivElement>) {
      // With the window left, the button still has it.
      if (document.activeElement !== target) place.current = undefined;
    },
  };
  if (review.status !== "ready") {
    const routine = review.status === "blocked" && review.open;
    const open = routine && shell ? () => shell.openRoutine(routine) : null;
    return (
      <div {...keeps} data-status={review.status}>
        <p className="run-review-said" role="status">
          {review.status === "checking"
            ? W.checking
            : review.status === "failed"
              ? W.failed(review.error)
              : review.why}
        </p>
        {open && (
          <button type="button" className="button" data-size="sm" data-place="open" onClick={open}>
            Open in Routines
          </button>
        )}
        {(review.status === "failed" ||
          (review.status === "blocked" && (!review.open || review.again))) && (
          <button
            type="button"
            className="button"
            data-size="sm"
            data-place="again"
            onClick={onAgain}
          >
            Check again
          </button>
        )}
      </div>
    );
  }
  if (held !== null)
    return (
      <div {...keeps} data-status="held">
        <p
          className={held === "refused" ? "r-hint r-run-note" : "run-review-said"}
          role="status"
          data-testid={held === "refused" ? "run-note" : undefined}
          data-tone={held === "refused" ? "danger" : undefined}
        >
          {W[held]}
        </p>
        <button
          type="button"
          className="button"
          data-size="sm"
          data-place="review"
          onClick={() => {
            // Its button goes: the keyboard goes to what it shows.
            place.current = "shown";
            onReveal();
          }}
        >
          {W.reveal}
        </button>
      </div>
    );
  const { routine } = review;
  const { files } = routine;
  return (
    <div {...keeps} role="group" aria-label={W.label(routine.name)} data-status="ready">
      <p className="run-review-name" data-testid="run-review-name">
        {routine.name}
      </p>
      <p className="run-review-text" data-testid="run-review-text">
        {routine.text}
      </p>
      {files && (
        <p data-testid="run-review-files">
          {W.files(files.map((file) => fileLabel(file, files)).join(", "))}
        </p>
      )}
      <p data-testid="run-review-where">{runsIn(routine, tasks, taskKey, bot)}</p>
      <p className="run-review-said">{W.once(routine.enabled || isOver(routine, now))}</p>
      {button}
    </div>
  );
}

// A run that has gone quiet says so (#1672, F-642). A run can stop sending anything while the
// gateway still holds it open; its status line then looks exactly like one that is working. Once
// an open run has sent nothing for `NOTHING_NEW_AFTER_MS`, the line also says how long, in whole
// minutes: a fact, never that the run failed.
//
// What counts as something new from the run is what reaches this client of it (OpenClaw 2026.10.6
// and 2026.11.13 alike): every `agent` event of the run carries the run's next `seq`, whatever its
// stream (lifecycle, thinking, reply text, a tool's start, update and result, an item, a status, a
// notice); a `chat` event moves its reply text or its phase; a row the gateway writes reaches the
// task's history. A tool that runs long sends its start and nothing until its end, and a model
// whose thinking is hidden sends nothing while it thinks: both read as quiet, which is what they
// are. Nothing here reads the gateway: it goes by what the engine already holds.

import { isActive, type Run } from "./runs.ts";
import type { Transcript } from "./types.ts";

/** How long an open run may send nothing before its status line says how long it has been quiet. */
export const NOTHING_NEW_AFTER_MS = 2 * 60_000;

const MINUTE = 60_000;

/** The words the status line adds after its phrase. */
export const nothingNewWords = (minutes: number) => `nothing new for ${minutes} min`;

/**
 * Whether the run can be called quiet: it is running and waits on no one. A run waiting for an
 * approval or an answer, and a run stopping, never is.
 */
export function canGoQuiet(run: Run, transcript: Pick<Transcript, "questions">): boolean {
  return (
    run.state === "running" &&
    run.pendingCards.length === 0 &&
    !transcript.questions.some((card) => card.status === "pending" && card.runId === run.id)
  );
}

/**
 * What this client holds of the run that only something new from it changes: the last `agent`
 * event's number, the reply text, the steps and their states, its text beside calls, its phase,
 * what it waits on, and the task's newest row that is not the person's own.
 */
export function heardOf(run: Run, transcript: Pick<Transcript, "items" | "questions">): string {
  let rows = 0;
  let last = "";
  for (const item of transcript.items) {
    if (item.role === "user") continue;
    rows += 1;
    last = item.id;
  }
  const asked = transcript.questions.filter((card) => card.runId === run.id).length;
  return JSON.stringify([
    run.state,
    run.lastSeq,
    run.text.length,
    run.steps.map((step) => `${step.id}:${step.status}`),
    run.preambles?.length ?? 0,
    run.phase,
    run.retry?.attempt ?? null,
    run.pendingCards.length,
    asked,
    rows,
    last,
  ]);
}

/**
 * The newest time a history read gives for a run this client did not follow from its start (it
 * came from a read of the task's history): its start, its steps' starts and ends, and its last
 * row's time. Null for a run this client followed live, and when the read gave none.
 */
export function newestHistoryTime(run: Run): number | null {
  if (run.origin !== "history") return null;
  let newest: number | null = null;
  const take = (time: number | null | undefined) => {
    if (typeof time === "number" && Number.isFinite(time) && (newest === null || time > newest))
      newest = time;
  };
  take(run.reportedStartAt);
  take(run.endedAt);
  for (const step of run.steps) {
    take(step.startedAt);
    take(step.endedAt);
  }
  return newest;
}

/** Since when nothing new has come from the run on screen, in the scope it was seen in. */
export type NothingNewMark = {
  /** The gateway and the task it was seen in. */
  scope: string;
  runId: string;
  heard: string;
  since: number;
  /** The run can be called quiet (`canGoQuiet`); otherwise nothing is counted for it. */
  open: boolean;
};

/**
 * The mark for the run on screen now, from the one kept before: the same mark while nothing new
 * has come, the time of `now` when something has. A run first seen here counts from the newest
 * time the history read gives for it (never later than `now`), else from `now`. A wait or a Stop
 * keeps the mark, counting nothing (`open` false). Null when no run is open.
 */
export function nothingNewMark(
  before: NothingNewMark | null,
  scope: string,
  run: Run | undefined,
  transcript: Pick<Transcript, "items" | "questions"> | undefined,
  now: number,
): NothingNewMark | null {
  if (!run || !transcript || !isActive(run.state)) return null;
  const heard = heardOf(run, transcript);
  const same = before !== null && before.scope === scope && before.runId === run.id;
  if (same && before.heard === heard) return before;
  const since = same ? now : Math.min(now, newestHistoryTime(run) ?? now);
  return { scope, runId: run.id, heard, since, open: canGoQuiet(run, transcript) };
}

/** The whole minutes the run has been quiet, once that is `NOTHING_NEW_AFTER_MS` or more. */
export function nothingNewMinutes(mark: NothingNewMark | null, now: number): number | null {
  if (!mark?.open) return null;
  const quiet = now - mark.since;
  return quiet >= NOTHING_NEW_AFTER_MS ? Math.floor(quiet / MINUTE) : null;
}

/** How long until the minutes `nothingNewMinutes` gives next change: the bound, then each minute. */
export function untilNothingNewChanges(mark: NothingNewMark, now: number): number {
  const quiet = Math.max(0, now - mark.since);
  return quiet < NOTHING_NEW_AFTER_MS ? NOTHING_NEW_AFTER_MS - quiet : MINUTE - (quiet % MINUTE);
}

/**
 * The quiet count of the task on screen, with its one timer. `read` is pure: what the view shows
 * for the run now. `keep` takes the mark the view drew and arms the timer for the next change of
 * the minutes, or clears it: when the run ends, waits on someone, or the task or the gateway is
 * another. `stop` clears it when the view goes. Nothing is written anywhere and the gateway is
 * never asked.
 */
export class NothingNewWatch {
  #mark: NothingNewMark | null = null;
  #timer: ReturnType<typeof setTimeout> | null = null;
  readonly #changed: () => void;

  constructor(changed: () => void) {
    this.#changed = changed;
  }

  read(
    scope: string,
    run: Run | undefined,
    transcript: Pick<Transcript, "items" | "questions"> | undefined,
    now: number,
  ): { mark: NothingNewMark | null; minutes: number | null } {
    const mark = nothingNewMark(this.#mark, scope, run, transcript, now);
    return { mark, minutes: nothingNewMinutes(mark, now) };
  }

  keep(mark: NothingNewMark | null, now: number = Date.now()): void {
    if (mark === this.#mark && (this.#timer !== null || !mark?.open)) return;
    this.#clear();
    this.#mark = mark;
    if (!mark?.open) return;
    this.#timer = setTimeout(
      () => {
        this.#timer = null;
        this.keep(mark);
        this.#changed();
      },
      untilNothingNewChanges(mark, now),
    );
  }

  stop(): void {
    this.#clear();
    this.#mark = null;
  }

  #clear() {
    if (this.#timer !== null) clearTimeout(this.#timer);
    this.#timer = null;
  }
}

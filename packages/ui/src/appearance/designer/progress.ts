// What the theme designer's header shows of a question: when it was sent, what it makes, that the
// person stopped it, and the answer while it is revealed. One a window, beside the designer's
// session, which it only reads: it notes the moment the session says a question went out, so the
// header's timer is still right when the person leaves Appearance and comes back. A question sent
// before this record was first made (a `/theme` from a chat before Settings was opened in this
// window) has no start here, and its header shows no timer.

import { seeded } from "./light.ts";
import type { ThemeDesignerHost } from "./host.ts";
import type { DesignerSession, DesignerState } from "./session.ts";

/** What the question out makes: a new theme, or the theme in use refined. */
export type Making = "new" | "refine";

/** The header's status for the whole wait. */
export const statusOf = (making: Making, extended = true) =>
  making === "refine" ? "Refining theme" : extended ? "Designing theme" : "Designing colors";

/** What the card says, quietly, once the person stops a question. */
export const STOPPED_LINE = "Stopped designing the theme";

/** Time waited, from `since` to `now` (both in ms), as m:ss. */
export function elapsedText(since: number, now: number): string {
  const seconds = Math.max(0, Math.floor((now - since) / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

export type Progress = {
  /** Counts the questions this record saw go out: the header's light keeps one run per question. */
  run: number;
  /** The run's seed, from 0 to 1, which picks the shape of its light. */
  seed: number;
  /** When the question out now was sent, by this window's clock; null when that isn't known. */
  since: number | null;
  /** What the question out now, or the last one, makes. */
  making: Making;
  /** The person stopped the last question, and nothing has been typed or asked since. */
  stopped: boolean;
  /** The theme the last answer put in use, while its reveal lasts; null otherwise. */
  arrived: {
    run: number;
    mark: string;
    /** When it came, and how long the question had been out then (ms; 0 when not known). */
    at: number;
    waited: number;
  } | null;
};

const START: Progress = {
  run: 0,
  seed: 0,
  since: null,
  making: "new",
  stopped: false,
  arrived: null,
};

function createProgress(session: DesignerSession, now: () => number) {
  let progress = START;
  let seen: DesignerState = session.get();
  /** What the card says the next question makes, for the moment it asks. */
  let next: Making | null = null;
  /** The hosts of the cards shown now, newest last. */
  const shown: ThemeDesignerHost[] = [];
  const listeners = new Set<() => void>();
  const change = (patch: Partial<Progress>) => {
    progress = { ...progress, ...patch };
    for (const listener of listeners) listener();
  };

  session.subscribe(() => {
    const was = seen;
    const state = session.get();
    seen = state;
    if (state.asking && !was.asking) {
      const since = now();
      change({
        run: progress.run + 1,
        seed: seeded(since)(),
        since,
        making: next ?? "new",
        stopped: false,
        arrived: null,
      });
      return;
    }
    if (!state.asking && was.asking) {
      const host = shown.at(-1);
      // An answer was kept and is in use: the theme in use is the one it made.
      const answered = state.kept.at(-1) !== was.kept.at(-1);
      const at = now();
      change({
        since: null,
        arrived:
          answered && host !== undefined
            ? {
                run: progress.run,
                mark: host.mark(),
                at,
                waited: progress.since === null ? 0 : at - progress.since,
              }
            : null,
      });
      return;
    }
    // New leaves the theme in use. Undo can also restore the same colours.
    if (progress.arrived && (state.fresh || state.kept.at(-1) !== was.kept.at(-1)))
      change({ arrived: null });
    if (
      progress.stopped &&
      (state.question !== was.question || state.fresh !== was.fresh || state.turns !== was.turns)
    )
      change({ stopped: false });
  });

  return {
    get: () => progress,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    /** This window's clock, which the timer reads. */
    now,
    /** Asks through the session, saying first what the question makes. */
    asking<T>(making: Making, ask: () => T): T {
      next = making;
      try {
        return ask();
      } finally {
        next = null;
      }
    },
    /** The person stopped the question out: the card says so until something is typed or asked. */
    stopped() {
      change({ stopped: true, arrived: null });
    },
    /** The answer's reveal of `run` is over: the header rests on the theme. */
    revealed(run: number) {
      if (progress.arrived?.run === run) change({ arrived: null });
    },
    /** A card shows the header, on `host`; what it returns ends that, and any reveal with the last. */
    show(host: ThemeDesignerHost) {
      shown.push(host);
      // A gallery pick or a change in another window can replace the answer outside the session.
      const unsubscribe = host.subscribe?.(() => {
        if (progress.arrived && shown.at(-1) === host && host.mark() !== progress.arrived.mark)
          change({ arrived: null });
      });
      return () => {
        unsubscribe?.();
        shown.splice(shown.indexOf(host), 1);
        if (shown.length === 0 && progress.arrived !== null) change({ arrived: null });
      };
    },
  };
}

export type DesignerProgress = ReturnType<typeof createProgress>;

const records = new WeakMap<DesignerSession, DesignerProgress>();

/**
 * The window's progress record for `session`, made the first time it is asked for, on `now` (the
 * window's clock unless a test gives its own).
 */
export function designerProgress(
  session: DesignerSession,
  now: () => number = Date.now,
): DesignerProgress {
  let record = records.get(session);
  if (record === undefined) {
    record = createProgress(session, now);
    records.set(session, record);
  }
  return record;
}

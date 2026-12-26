// The question a bot on another computer brings up in this app (#3873): one at a time for the whole
// app, whichever computer asked. The app says what it is about from its own facts, and only the
// person's yes here makes the change. The engine that asked gets one word for how it ended.

import type {
  ComputerAsk,
  ComputerAskAnswer,
  ComputerAsks,
  ComputerNotDone,
} from "@clawtrate/core";
import type { AgainLimit } from "./computer-requests.ts";

/** How long a question waits. Past it, it goes, as with a no. */
export const ASK_MS = 10 * 60_000;
/**
 * After a question that wasn't allowed, by a no, no answer in time or its bot's Stop, one that comes
 * within this doesn't open by itself.
 */
export const QUIET_AFTER_NO_MS = 10 * 60_000;
/** How long the app says that a change the person allowed didn't work. */
const NOT_DONE_MS = 10 * 60_000;

type Facts<Ask> = Ask extends ComputerAsk
  ? Omit<Ask, "id" | "from" | "askedAt" | "expiresAt" | "quiet" | "chosen">
  : never;
/**
 * A change to ask about: this app's facts of it, and what makes it, which says why it didn't work;
 * null when it did.
 */
export type Change = { facts: Facts<ComputerAsk>; make(): Promise<ComputerNotDone | null> };

/** What the engine that asked is told; `refused` before anyone was asked. */
export type AskEnd =
  | { asked: "done" | "declined" | "not-done" }
  | { refused: "not-found" | "asking" | "busy" | "too-soon" };

export interface ComputerAsking {
  /**
   * Asks the person about the change `look` finds, for a bot on the computer called `from`, and
   * makes it on a yes. `over` takes a question away that isn't answered yet.
   */
  ask(
    from: string,
    look: () => Promise<Change | null>,
    limit: AgainLimit,
    over: AbortSignal,
  ): Promise<AskEnd>;
  /** The person's answer to the question `askId`. */
  answer(askId: string, yes: boolean): ComputerAskAnswer;
  /** The person pressed the notification of the question that waits. */
  chosen(askId: string): void;
  /** What waits now, and what didn't work. */
  readonly now: ComputerAsks | undefined;
  /** Calls `listener` with each change of `now`, until the returned function is called. */
  follow(listener: (now: ComputerAsks | undefined) => void): () => void;
}

export function computerAsking(clock: () => number = Date.now): ComputerAsking {
  let now: ComputerAsks | undefined;
  const listeners = new Set<(now: ComputerAsks | undefined) => void>();
  /** The request under way: until its question is answered, and then until its change ended. */
  let busy: "asking" | "busy" | undefined;
  let settle: ((yes: boolean) => void) | undefined;
  /** When the last question went without a yes. */
  let noAt: number | undefined;
  let asked = 0;
  let forget: ReturnType<typeof setTimeout> | undefined;

  const show = (next: ComputerAsks | undefined) => {
    now = next;
    for (const listener of [...listeners]) listener(now);
  };
  /** Puts the question up until it is answered, `ASK_MS` passed, or `over` aborts. */
  const answered = (question: ComputerAsk, over: AbortSignal) =>
    new Promise<boolean>((resolve) => {
      const no = () => settle?.(false);
      const timer = setTimeout(no, ASK_MS);
      settle = (yes) => {
        settle = undefined;
        if (!yes) noAt = clock();
        clearTimeout(timer);
        over.removeEventListener("abort", no);
        show(undefined);
        resolve(yes);
      };
      over.addEventListener("abort", no);
      clearTimeout(forget);
      show({ ask: question });
    });

  return {
    async ask(from, look, limit, over) {
      if (busy !== undefined) return { refused: busy };
      const soon = limit.take();
      if (soon !== undefined) return { refused: soon };
      busy = "asking";
      try {
        const change = await look();
        if (change === null) return { refused: "not-found" };
        if (over.aborted) return { asked: "declined" };
        const [askedAt, id] = [clock(), `ask-${(asked += 1)}`];
        const quiet = noAt !== undefined && askedAt - noAt < QUIET_AFTER_NO_MS;
        const question: ComputerAsk = {
          ...change.facts,
          ...{ id, from, askedAt, expiresAt: askedAt + ASK_MS },
          ...(quiet && { quiet: true as const }),
        };
        if (!(await answered(question, over))) return { asked: "declined" };
        busy = "busy";
        // Once allowed it goes on, whatever becomes of the bot that asked.
        const notDone = await change.make();
        if (notDone === null) return { asked: "done" };
        show({ notDone: { id, ...notDone } });
        forget = setTimeout(() => show(undefined), NOT_DONE_MS);
        return { asked: "not-done" };
      } finally {
        busy = undefined;
      }
    },
    answer(askId, yes) {
      if (settle === undefined || now?.ask?.id !== askId) return { kind: "gone" };
      // A timer can come late, as on a Mac that slept: past its time, no yes counts.
      const late = clock() >= now.ask.expiresAt;
      settle(yes && !late);
      return { kind: late ? "gone" : "answered" };
    },
    chosen(askId) {
      if (now?.ask?.id === askId) show({ ask: { ...now.ask, chosen: true } });
    },
    get now() {
      return now;
    },
    follow(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

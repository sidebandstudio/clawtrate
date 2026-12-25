// A step that ends at once keeps its running words for a moment, so that they can be read before its
// result or its error takes their place. Only its words: the record, the counts, the reply and the
// next step go by what is so. For a step that starts in the open chat, on this connection; what is
// there as a chat opens, reconnects or loads its history is shown as it ended.

import { isTerminal, type Run, type Step } from "@clawtrate/core";
import { useEffect, useState } from "react";

/** How long a step's running words stay, from when the step first showed. */
export const READABLE_MS = 1000;

const NONE: ReadonlySet<string> = new Set();

const callsOf = (run: Run) =>
  run.steps.filter((step) => step.kind === "tool" && step.toolCallId !== null);
const returned = (step: Step) => step.status === "done" || step.status === "failed";

/** The quick steps of one open chat; `onOver` says that one's moment has passed. */
export class QuickSteps {
  #runs: readonly Run[] | null = null;
  #live = false;
  /** Every call seen so far, and the runs that were going when last looked at. */
  readonly #seen = new Set<string>();
  #going = new Set<string>();
  /** The calls in their first moment, each with its timer once a frame has it. */
  readonly #started = new Map<string, ReturnType<typeof setTimeout> | null>();
  #quick = NONE;
  readonly #onOver: () => void;

  constructor(onOver: () => void) {
    this.#onOver = onOver;
  }

  /** The calls that have ended and still say they run. The same runs give the same answer. */
  look(runs: readonly Run[], live: boolean): ReadonlySet<string> {
    if (runs === this.#runs && live === this.#live) return this.#quick;
    if (live && this.#live) this.#follow(runs);
    else {
      this.stop();
      for (const run of runs) for (const step of callsOf(run)) this.#seen.add(step.toolCallId!);
      this.#quick = NONE;
    }
    this.#going = new Set(runs.filter((run) => !isTerminal(run.state)).map((run) => run.id));
    this.#runs = runs;
    this.#live = live;
    return this.#quick;
  }

  #follow(runs: readonly Run[]) {
    const quick = new Set(this.#quick);
    for (const run of runs) {
      // Earlier history brings runs that were over before: their calls started unseen.
      if (isTerminal(run.state) && !this.#going.has(run.id)) continue;
      for (const step of callsOf(run)) {
        const id = step.toolCallId!;
        if (!this.#seen.has(id)) {
          this.#seen.add(id);
          this.#started.set(id, null);
        }
        if (!this.#started.has(id)) continue;
        // One that asks says so at once, and then what came of it, also when it seemed over before.
        if (step.status === "waiting" || step.approvalId !== null) {
          this.#drop(id);
          quick.delete(id);
        } else if (returned(step)) quick.add(id);
      }
    }
    const same = quick.size === this.#quick.size && [...quick].every((id) => this.#quick.has(id));
    if (!same) this.#quick = quick;
  }

  /** Times the calls that have just been drawn. */
  time() {
    for (const [id, timer] of this.#started)
      if (timer === null)
        this.#started.set(
          id,
          setTimeout(() => {
            this.#drop(id);
            if (!this.#quick.has(id)) return;
            this.#quick = new Set([...this.#quick].filter((each) => each !== id));
            this.#onOver();
          }, READABLE_MS),
        );
  }

  #drop(id: string) {
    clearTimeout(this.#started.get(id) ?? undefined);
    this.#started.delete(id);
  }

  stop() {
    for (const id of [...this.#started.keys()]) this.#drop(id);
  }
}

/** The quick steps of the chat drawn here (`QuickSteps.look`), one watch for as long as it is open. */
export function useQuickSteps(runs: readonly Run[], live: boolean): ReadonlySet<string> {
  const [, again] = useState(0);
  const [steps] = useState(() => new QuickSteps(() => again((n) => n + 1)));
  const quick = steps.look(runs, live);
  useEffect(() => steps.time());
  useEffect(() => () => steps.stop(), [steps]);
  return quick;
}

// On Windows, closing the app asks first while a bot's run is going (#8611). The last words of a
// reply can show a moment before its run has ended, so a check that closes the app after a reply
// waits for the run's end too (#8723). It never answers the question: one that comes up with no run
// going is a fault, and the app then stays open past the quit's deadline.
import { setTimeout as sleep } from "node:timers/promises";
import type { ClawtrateState } from "../packages/core/src/index.ts";
import { endsWithEngine } from "../packages/core/src/service-waits.ts";

type Tasks = Pick<ClawtrateState, "tasksByBot">;

/** The state of each task with a run that a quit would stop, or that is about to begin. */
const going = ({ tasksByBot }: Tasks): string[] =>
  Object.values(tasksByBot)
    .flat()
    .filter((task) => task.status === "queued" || endsWithEngine(task))
    .map((task) => task.status);

const RUNS_END_MS = 15_000;
const LOOK_AGAIN_MS = 100;

/**
 * Resolves once no run is going, by `read`: the state the app's main process has, which is what its
 * close goes by. Throws after `ms`, with what was still going, also when a read never answers.
 */
export async function runsEnded(read: () => Promise<Tasks>, ms = RUNS_END_MS): Promise<void> {
  const over = new AbortController();
  const late = sleep(ms, null, { signal: over.signal }).catch(() => null);
  let last: string[] | undefined;
  try {
    for (;;) {
      const state = await Promise.race([read(), late]);
      if (state === null) break;
      last = going(state);
      if (last.length === 0) return;
      if ((await Promise.race([sleep(LOOK_AGAIN_MS, "again"), late])) === null) break;
    }
  } finally {
    over.abort();
  }
  const seen = last ? `still going: ${last.join(", ")}` : "the app never said";
  throw new Error(`no run is going before the app is asked to close: ${seen} after ${ms / 1000} s`);
}

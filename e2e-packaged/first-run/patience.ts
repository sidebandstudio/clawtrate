// How the first-run check rides out a slow runner (#1316). Only the check's own work is tried
// again: a system sample (sampler.ts) and the fixture's account save. A press, a read of the app
// and anything the walk asserts about a person's path are never repeated or loosened here.
import { setTimeout as sleep } from "node:timers/promises";

/**
 * The walk's own time, from the driver's start. The job has 30 minutes, and before the walk
 * checkout, install, the app's build and the label reader took up to about 3 minutes on the
 * slowest runners so far: 18 minutes leaves room for a build twice as slow and the upload.
 */
export const WALK_BUDGET_MS = 18 * 60_000;

/** Kept back at the end of the walk to finish the observation and write the result. */
export const RESULT_RESERVE_MS = 2 * 60_000;

/**
 * How long the fixture keeps trying to save the scripted account while the gateway restarts for
 * its config: the walk's own wait for the gateway to return, more than three times the 45 s the
 * app waits before it says the gateway hasn't reconnected (`FIRST_BOT_RECONNECT_WAIT_MS`).
 */
export const ACCOUNT_SAVE_PATIENCE_MS = 150_000;

/** The pause before the account save is tried again. */
export const ACCOUNT_SAVE_PAUSE_MS = 2_000;

/** The least time a try of the save is started with; with less left, the save gives up. */
export const ACCOUNT_SAVE_LEAST_TRY_MS = 5_000;

/** How long a writer gets to end after it is asked to, at each of its two signals. */
export const WRITER_END_WAIT_MS = 5_000;

/** A writer that its own handle could not end: nothing more is started after it. */
export class WriterWouldNotEnd extends Error {}

/** The save was cancelled: the walk stopped waiting for the gateway. */
export class SaveCancelled extends Error {}

/** The parts of a spawned writer this file uses: its own handle, never a pid. */
export type Writer = {
  pid?: number | undefined;
  kill(signal?: NodeJS.Signals): boolean;
  once(event: "close", listener: (code: number | null, signal: string | null) => void): unknown;
  once(event: "error", listener: (error: Error) => void): unknown;
  stdin: {
    once(event: "error", listener: (error: Error) => void): unknown;
    end(data: string): void;
  };
  stderr: { on(event: "data", listener: (chunk: Buffer) => void): unknown } | null;
};

/** Resolves true if `promise` settles within `ms`. */
const within = (promise: Promise<unknown>, ms: number, wait: (ms: number) => Promise<unknown>) =>
  Promise.race([promise.then(() => true), wait(ms).then(() => false)]);

/**
 * One try of a writer: starts it, gives it `stdin`, and settles only once that child has closed.
 * A timeout, a cancel or a broken pipe ends it through its own handle, TERM and then KILL, each
 * with `endWaitMs` to take effect; a child that outlives both is `WriterWouldNotEnd`.
 */
export async function writeOnce(
  start: () => Writer,
  stdin: string,
  timeoutMs: number,
  signal: AbortSignal,
  wait: (ms: number) => Promise<unknown> = sleep,
  endWaitMs = WRITER_END_WAIT_MS,
): Promise<void> {
  const child = start();
  let said = "";
  child.stderr?.on("data", (chunk) => (said = (said + chunk.toString()).slice(-2000)));
  let failed: Error | null = null;
  let isClosed = false;
  const closed = new Promise<{ code: number | null; signal: string | null }>((resolve) =>
    child.once("close", (code, sig) => {
      isClosed = true;
      resolve({ code, signal: sig });
    }),
  );
  let broke: () => void = () => {};
  const broken = new Promise<"broken">((resolve) => (broke = () => resolve("broken")));
  child.once("error", (error) => {
    failed ??= error;
    broke();
  });
  child.stdin.once("error", (error) => {
    failed ??= error;
    broke();
  });
  // A child that never started has no process to end and closes nothing.
  if (child.pid === undefined) {
    await within(closed, endWaitMs, wait);
    throw new Error(`OpenClaw could not start: ${String(failed)}`);
  }
  child.stdin.end(stdin);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<"late">(
    (resolve) => (timer = setTimeout(() => resolve("late"), timeoutMs)),
  );
  const cancelled = new Promise<"cancelled">((resolve) => {
    if (signal.aborted) resolve("cancelled");
    signal.addEventListener("abort", () => resolve("cancelled"), { once: true });
  });
  try {
    let ended = await Promise.race([closed, broken, late, cancelled]);
    // A broken pipe: the child may be ending by itself; it gets the same time to close.
    if (ended === "broken" && (await within(closed, endWaitMs, wait))) ended = await closed;
    if (typeof ended === "string") {
      for (const name of ["SIGTERM", "SIGKILL"] as const) {
        if (isClosed) break;
        child.kill(name);
        await within(closed, endWaitMs, wait);
      }
      if (!isClosed) {
        throw new WriterWouldNotEnd("A writer outlived TERM and KILL from its own handle.");
      }
      if (ended === "cancelled") throw new SaveCancelled("The account save was cancelled.");
      throw new Error(
        ended === "late"
          ? `OpenClaw did not save the scripted account in ${timeoutMs} ms: ${said.trim()}`
          : `OpenClaw's input broke (${String(failed)}): ${said.trim()}`,
      );
    }
    if (ended.code !== 0 || failed) {
      throw new Error(
        `OpenClaw did not save the scripted account (${ended.signal ?? `exit ${ended.code}`}${failed ? `, ${String(failed)}` : ""}): ${said.trim()}`,
      );
    }
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Tries the save again after a pause while it fails, until `deadline`. The deadline is checked
 * again before each try, and a try gets only the time left. A failed try is safe to repeat: the
 * save writes the same profile and the same config each time, and its writer has closed before
 * the next starts. A save that succeeded is never repeated; a writer that would not end, or a
 * cancel, ends the retries. Resolves to the number of tries.
 */
export async function saveWithPatience(
  attempt: (timeoutMs: number, signal: AbortSignal) => Promise<void>,
  deadline: number,
  onRetry: () => void,
  {
    now = () => performance.now(),
    wait = sleep,
    pause = ACCOUNT_SAVE_PAUSE_MS,
    signal = new AbortController().signal,
  }: {
    now?: () => number;
    wait?: (ms: number) => Promise<unknown>;
    pause?: number;
    signal?: AbortSignal;
  } = {},
): Promise<number> {
  for (let tries = 1; ; tries += 1) {
    if (signal.aborted) throw new SaveCancelled("The account save was cancelled.");
    const left = deadline - now();
    if (left < ACCOUNT_SAVE_LEAST_TRY_MS) {
      throw new Error(`The account save ran out of time before try ${tries}.`);
    }
    try {
      await attempt(left, signal);
      return tries;
    } catch (error) {
      if (error instanceof WriterWouldNotEnd || error instanceof SaveCancelled) throw error;
      if (now() + pause + ACCOUNT_SAVE_LEAST_TRY_MS > deadline) {
        throw new Error(`The account save failed ${tries} times; last: ${String(error)}`, {
          cause: error,
        });
      }
      onRetry();
      await wait(pause);
    }
  }
}

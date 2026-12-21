import { onTestFinished } from "vitest";

/**
 * Put the Simulator back for the next check, from a check's `finally` (#2240). Each reset runs, in
 * order, even after one fails. A failed reset still fails the check, but it is reported after the
 * check's own failure instead of replacing it: an error thrown in `finally` would hide what the
 * check's steps did.
 */
export async function reset(...resets: Array<() => unknown>): Promise<void> {
  const failed: unknown[] = [];
  for (const each of resets) {
    try {
      await each();
    } catch (error) {
      failed.push(error);
    }
  }
  // Vitest runs the last hook added first, so these go in backwards to report in the resets' order.
  for (const error of failed.reverse())
    onTestFinished(() => {
      throw error;
    });
}

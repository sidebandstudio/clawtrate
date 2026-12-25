/** The longest a wait counts at once, in milliseconds. */
const STEP = 50;

/**
 * From now on a wait counts only while this process runs. A machine that holds the whole process
 * for some seconds uses up one step of it, so what came in meanwhile is heard before the wait ends.
 */
export function countAwake(): void {
  const wait = globalThis.setTimeout;
  const steps = (then: (...given: unknown[]) => void, ms = 0, ...given: unknown[]) => {
    if (!(ms > STEP)) return wait(then, ms, ...given);
    const all = Math.ceil(ms / STEP);
    let left = all;
    const timer: NodeJS.Timeout = wait(
      () => void ((left -= 1) > 0 ? again() : then(...given)),
      STEP,
    );
    const again = timer.refresh.bind(timer);
    // Whoever starts it anew gets the whole wait again.
    timer.refresh = () => {
      left = all;
      return again();
    };
    return timer;
  };
  globalThis.setTimeout = steps as typeof setTimeout;
}

// How the launch check waits for a packaged app's first screen. The app opens its window only once
// its engine has started (apps/desktop/src/main/index.ts), so for as long as that start takes, its
// debugging port is up with no page on it. On a slow machine that is more than a few seconds (#311).
import type { Browser, Page } from "@playwright/test";
import type { AppExit } from "./overlay-diagnostics.ts";

/** How long an app's first screen may take from its debugging port: its window, then its bot list. */
export const FIRST_SCREEN_MS = 30_000;

/** How often the wait looks for the window. */
const LOOK_MS = 100;

/**
 * Now, in milliseconds on the machine's monotonic clock. Every process on the machine reads the
 * same clock, so a deadline the runner sets holds in its workers.
 */
export function machineNow(): number {
  return Number(process.hrtime.bigint()) / 1e6;
}

/** "exited with 1" or "ended by SIGKILL". */
function howEnded({ code, signal }: { code: number | null; signal: string | null }): string {
  return signal ? `ended by ${signal}` : `exited with ${code}`;
}

/**
 * One launch's first screen, due at `deadline` on machineNow's clock, which is set as the app's
 * debugging port is found. `exit` says how the app has ended, as far as anyone has reported it.
 */
export function firstScreen(deadline: number, exit: () => AppExit) {
  if (!Number.isFinite(deadline)) throw new Error("the app's first screen has no deadline");

  /**
   * Runs `run` for the app's `what`, given the time left as its timeout. Once no time is left it is
   * not run, so Playwright is never given 0, which it reads as no timeout. What it gives after the
   * deadline is refused: Playwright passes an expect whose first look matches, however late that
   * look came.
   */
  async function step<T>(what: string, run: (timeout: number) => Promise<T>): Promise<T> {
    const left = deadline - machineNow();
    if (left <= 0)
      throw new Error(`the app's first screen was due before its ${what} was asked for`);
    const done = await run(Math.ceil(left));
    const late = machineNow() - deadline;
    if (late > 0)
      throw new Error(
        `the app's ${what} was ready ${Math.ceil(late)} ms after its first screen was due`,
      );
    return done;
  }

  return {
    step,
    /** The first page of the app `browser` is connected to, once it has opened its window. */
    window: (browser: Pick<Browser, "contexts" | "isConnected">) =>
      step("window", () => firstPage(browser, exit, deadline)),
  };
}

/**
 * The first page of the app `browser` is connected to. An app that has exited, as `exit` reports
 * it, or whose debugging connection has closed opens no window, so either fails at once, saying
 * which. With neither, the wait fails at `deadline`.
 */
async function firstPage(
  browser: Pick<Browser, "contexts" | "isConnected">,
  exit: () => AppExit,
  deadline: number,
): Promise<Page> {
  const started = machineNow();
  for (;;) {
    const page = browser.contexts().flatMap((context) => context.pages())[0];
    if (page) return page;
    const ended = exit();
    if (typeof ended === "object")
      throw new Error(`the app ${howEnded(ended)} before it opened its window`);
    if (!browser.isConnected())
      throw new Error("the app's debugging connection closed before it opened its window");
    const left = deadline - machineNow();
    if (left <= 0) {
      const waited = Math.round(machineNow() - started);
      throw new Error(`the app opened no window in ${waited} ms, and had not exited`);
    }
    await new Promise((resolve) => setTimeout(resolve, Math.min(LOOK_MS, left)));
  }
}

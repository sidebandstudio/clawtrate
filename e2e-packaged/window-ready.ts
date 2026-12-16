// How the launch check waits for a packaged app's window. The app opens it only once its engine
// has started (apps/desktop/src/main/index.ts), so for as long as that start takes, its debugging
// port is up with no page on it. On a slow machine that is more than a few seconds (#311).
import type { Browser, Page } from "@playwright/test";
import type { AppExit } from "./overlay-diagnostics.ts";

/** How often the wait looks for the window. */
const LOOK_MS = 100;

/**
 * The first page of the app `browser` is connected to, once it has opened its window. An app that
 * has exited, as `exit` reports it, or whose debugging connection has closed opens no window, so
 * either fails at once, saying which. With neither, the wait fails at `deadline`, a
 * `performance.now()` time.
 */
export async function firstPage(
  browser: Pick<Browser, "contexts" | "isConnected">,
  exit: () => AppExit,
  deadline: number,
): Promise<Page> {
  const started = performance.now();
  for (;;) {
    const page = browser.contexts().flatMap((context) => context.pages())[0];
    if (page) return page;
    const ended = exit();
    if (typeof ended === "object") {
      const how = ended.signal ? `ended by ${ended.signal}` : `exited with ${ended.code}`;
      throw new Error(`the app ${how} before it opened its window`);
    }
    if (!browser.isConnected())
      throw new Error("the app's debugging connection closed before it opened its window");
    const left = deadline - performance.now();
    if (left <= 0) {
      const waited = Math.round(performance.now() - started);
      throw new Error(`the app opened no window in ${waited} ms, and had not exited`);
    }
    await new Promise((resolve) => setTimeout(resolve, Math.min(LOOK_MS, left)));
  }
}

/** The milliseconds left until `deadline`, at least 1: Playwright reads a timeout of 0 as none. */
export function msUntil(deadline: number): number {
  return Math.max(1, Math.ceil(deadline - performance.now()));
}

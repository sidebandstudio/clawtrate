import type { Locator, Page } from "@playwright/test";

/** How long a page's frame is kept busy. */
export const BUSY_MS = 4_000;

/**
 * Keeps the frame `body` is in busy for `BUSY_MS`, and gives the longest the app's own window went
 * meanwhile without a turn of its own, in ms. Both read the same clock.
 */
export async function longestWait(page: Page, body: Locator): Promise<number> {
  const turns = await page.evaluateHandle(() => {
    const at = [Date.now()];
    const timer = setInterval(() => at.push(Date.now()), 20);
    return { at, stop: () => clearInterval(timer) };
  });
  const busy = await body.evaluate((_element, ms) => {
    const start = Date.now();
    while (Date.now() - start < ms);
    return { start, end: Date.now() };
  }, BUSY_MS);
  const at = await turns.evaluate((each) => {
    each.stop();
    return each.at;
  });
  const during = at.filter((each) => each > busy.start && each < busy.end);
  const edges = [busy.start, ...during, busy.end];
  return Math.max(...edges.slice(1).map((each, index) => each - edges[index]!));
}

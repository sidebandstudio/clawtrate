// A run's actions, with Show commands on: one block under its line, or under the working line while
// the run goes on (#4730).
import { expect, type Page } from "@playwright/test";

/** Opens the last run's actions, unless they are open. */
export async function openRunActions(page: Page): Promise<void> {
  const line = page
    .getByTestId("transcript")
    .locator(":is(.run-line:has(> .run-actions) > summary, .status-line[aria-expanded])")
    .last();
  await expect(line).toBeVisible();
  const isOpen = () =>
    line.evaluate(
      (each) =>
        each.getAttribute("aria-expanded") === "true" || each.parentElement!.hasAttribute("open"),
    );
  if (!(await isOpen())) await line.click();
  await expect.poll(isOpen).toBe(true);
}

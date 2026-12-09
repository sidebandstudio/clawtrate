// A thread link's chip on the engine against approved baselines, dark, at 1440 and at phone width:
// a sent message whose linked threads were archived and deleted since, each saying so on its chip in
// a few words, and the composer after a send the engine refused for one chip, marked with its
// sentence.
import { test } from "@playwright/test";
import { LINK_OWN_TASK } from "../packages/engine/src/wire/frames.ts";
import { THREAD_STATE_WORDS } from "../packages/ui/src/thread-links.ts";
import { contextFor, expect, openFixture, settle, SIZES } from "./fixture.ts";
import { LONG_TITLE, OPEN, onEngine, sentWithLinks, withKeptChip } from "./link-chips-helpers.ts";

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`A thread link's chip on the engine at ${size.name}`, () => {
    test.use(contextFor(size));

    test("a sent message says what became of the threads it linked", async ({ page }) => {
      await openFixture(page, OPEN);
      await onEngine(page);
      await sentWithLinks(page);
      const sent = page.getByTestId("transcript").locator(".thread-link");
      await expect(sent.filter({ hasText: LONG_TITLE })).toContainText(THREAD_STATE_WORDS.archived);
      await expect(sent.filter({ hasText: "Old backups" })).toContainText(THREAD_STATE_WORDS.gone);
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`engine-sent-links-dark-${size.name}.png`);
    });

    test("a chip the engine refused is marked with its words, after the send", async ({ page }) => {
      // The task's own thread, kept as a chip in its draft: the engine refuses it, naming it.
      await withKeptChip(page, "own");
      await onEngine(page);
      const field = page.getByTestId("composer-input");
      await field.fill("Compare it with this one");
      await field.press("Enter");
      const chip = page.locator(".composer").getByTestId("thread-chip");
      await expect(chip).toHaveAttribute("data-tone", "danger");
      await expect(chip).toContainText(LINK_OWN_TASK);
      await expect(field).toHaveValue("Compare it with this one");
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`engine-refused-link-dark-${size.name}.png`);
    });
  });
}

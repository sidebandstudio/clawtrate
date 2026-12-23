// Fast mode: a task's switch in its Details, under Model and Effort, with where its speed comes
// from and the grey line a change leaves; and a bot's switch under its Model and Effort, with the
// one line of what it costs, on the engine (visual/bots-helpers.ts). Dark, at desktop and phone
// width. Every name is invented.
import { test } from "@playwright/test";
import { FAST_MODE_COST } from "../packages/core/src/fast-mode.ts";
import { onEngine } from "./bots-helpers.ts";
import { contextFor, expect, openFixture, OTTO_DISK, settle, SIZES } from "./fixture.ts";

const DETAILS = `gateway=on&scene=main&${OTTO_DISK}&panel=open&tab=details&access=write&taskmodel=set`;
const SETTINGS = `scene=main&${OTTO_DISK}&panel=open&tab=settings&access=admin`;

for (const size of [SIZES[0]!, SIZES.at(-1)!]) {
  test.describe(`fast mode ${size.name}`, () => {
    test.use(contextFor(size));

    test(`a task's fast mode, turned on for that task alone, ${size.name}`, async ({ page }) => {
      await openFixture(page, DETAILS);
      const toggle = page.getByTestId("task-fast-mode-switch");
      await expect(toggle).toHaveAttribute("aria-checked", "false");
      await expect(page.getByTestId("task-fast-mode-line")).toHaveText(FAST_MODE_COST);
      await toggle.click();
      await expect(toggle).toHaveAttribute("aria-checked", "true");
      await expect(page.getByTestId("task-fast-mode-line")).toHaveText(
        `Set for this task. ${FAST_MODE_COST}`,
      );
      const sent = await page.evaluate(() =>
        (
          window as unknown as {
            clawtrateFixture: { sent: Array<{ type: string; patch?: unknown }> };
          }
        ).clawtrateFixture.sent.filter((each) => each.type === "setTaskModel"),
      );
      expect(sent.map((each) => each.patch)).toEqual([{ fastMode: true }]);
      await settle(page);
      await expect(page).toHaveScreenshot(`fast-mode-task-dark-${size.name}.png`);
      if (size.phone) {
        await page.keyboard.press("Escape");
        await expect(page.getByTestId("work-panel")).toBeHidden();
      }
      await expect(page.getByTestId("model-change")).toHaveText(
        "Fast mode on · from the next turn",
      );
    });

    test(`a bot's fast mode, beside its Effort, with what it costs, ${size.name}`, async ({
      page,
    }) => {
      await openFixture(page, SETTINGS);
      await onEngine(page, { listed: true });
      const toggle = page.getByTestId("bot-fast-mode-switch");
      await expect(toggle).toHaveAttribute("aria-checked", "false");
      await expect(page.getByTestId("bot-fast-mode-line")).toHaveText(
        "Quicker and costs more: it uses your limit faster, or you pay extra.",
      );
      await toggle.click();
      await expect(toggle).toHaveAttribute("aria-checked", "true");
      await toggle.scrollIntoViewIfNeeded();
      await settle(page);
      await expect(page).toHaveScreenshot(`fast-mode-bot-dark-${size.name}.png`);
    });
  });
}

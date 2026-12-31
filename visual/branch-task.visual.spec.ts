import { test } from "@playwright/test";
import type { TranscriptItem } from "../packages/core/src/index.ts";
import { contextFor, expect, NOW, openFixture, settle, SIZES } from "./fixture.ts";
import { OPEN, TASK, type Fixture } from "./link-chips-helpers.ts";

for (const size of SIZES.filter((size) => size.phone || size.name === "1440")) {
  test.describe(`A new task from a reply at ${size.name}`, () => {
    test.use(contextFor(size));
    test("#8156: More on a reply and the link to its source in the new task", async ({ page }) => {
      await openFixture(page, OPEN + "&panel=closed");
      const at = NOW.getTime() - 60000;
      const items: TranscriptItem[] = [
        {
          id: "ask",
          messageId: "ask",
          timestamp: at,
          role: "user",
          model: null,
          blocks: [{ kind: "text", text: "What should we move off the media box first?" }],
        },
        {
          id: "reply",
          messageId: "reply",
          timestamp: at + 1000,
          role: "assistant",
          model: null,
          branchable: true,
          blocks: [
            {
              kind: "text",
              messageId: "reply",
              text: "Start with the old recordings. Moving them to the archive would free up 42 GB.",
            },
          ],
        },
      ];
      const show = () =>
        page.evaluate(
          ({ items, task }) => {
            const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
            clawtrateFixture.setState((state) => ({
              ...state,
              connection: { ...state.connection, engine: true, branchTask: true },
              transcripts: {
                ...state.transcripts,
                [task]: { ...state.transcripts[task]!, items, runs: [], outbox: [], live: null },
              },
            }));
          },
          { items, task: TASK },
        );
      await show();
      await page.getByRole("button", { name: "More for Otto's message" }).focus();
      await page.keyboard.press("Enter");
      await expect(page.getByRole("menuitem", { name: "New task from here" })).toBeVisible();
      await settle(page);
      await expect(page).toHaveScreenshot(`branch-menu-dark-${size.name}.png`);
      await page.keyboard.press("Escape");
      items.push({
        id: "source",
        role: "system",
        model: null,
        timestamp: at + 2000,
        blocks: [],
        engineLine: {
          kind: "branched-from",
          taskId: "source-task",
          title: "Storage review",
          messageId: "original",
          state: "open",
          earlier: true,
        },
      });
      await show();
      await page.getByTestId("composer-input").focus();
      await expect(
        page.getByTestId("engine-line").getByRole("button", { name: "“Storage review”" }),
      ).toBeVisible();
      await settle(page);
      await expect(page).toHaveScreenshot(`branch-source-dark-${size.name}.png`);
    });
  });
}

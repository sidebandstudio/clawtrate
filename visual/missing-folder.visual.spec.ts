import { test } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, settle, SIZES } from "./fixture.ts";
import { onEngine } from "./bots-helpers.ts";
import { type Fixture, TASK } from "./link-chips-helpers.ts";

const missingFolder = {
  title: "Otto's folder is missing.",
  reason: "Put it back at /Volumes/Work/Clawtrate/bots/otto, or remove Otto.",
};

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`A missing bot folder at ${size.name}`, () => {
    test.use(contextFor(size));

    test("F-761: the chat offers to check the folder or remove the bot", async ({ page }) => {
      await openFixture(page, `scene=not-run-no-account&access=admin&${OTTO_DISK}`);
      await page.evaluate(
        ({ task, missingFolder }) => {
          const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
          clawtrateFixture.setState((state) => {
            const transcript = state.transcripts[task]!;
            return {
              ...state,
              connection: { ...state.connection, engine: true, computer: "this Mac" },
              bots: state.bots.map((bot) => (bot.id === "otto" ? { ...bot, missingFolder } : bot)),
              transcripts: {
                ...state.transcripts,
                [task]: {
                  ...transcript,
                  runs: transcript.runs.map((run) =>
                    run.error
                      ? {
                          ...run,
                          error: {
                            kind: "other",
                            message: `${missingFolder.title} ${missingFolder.reason}`,
                          },
                        }
                      : run,
                  ),
                },
              },
            };
          });
        },
        { task: TASK, missingFolder },
      );
      await page.mouse.move(0, 0);
      await settle(page);
      const card = page.getByTestId("missing-folder");
      await expect(card).toHaveCount(1);
      await expect(page.getByTestId("turn-error")).toHaveCount(0);
      await expect(page).toHaveScreenshot(`missing-folder-dark-${size.name}.png`);
      await card.getByRole("button", { name: "Check again" }).click();
      expect(
        await page.evaluate(() =>
          (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.sent.some(
            (command) => command.type === "readBotInstructions" && command.botId === "otto",
          ),
        ),
      ).toBe(true);
      await card.getByRole("button", { name: "Remove bot…" }).click();
      await expect(page.getByTestId("delete-bot")).toBeVisible();
    });

    test("F-761: Instructions gives the same path and remedy", async ({ page }) => {
      await openFixture(page, `scene=main&access=admin&${OTTO_DISK}&panel=open&tab=settings`);
      await onEngine(page);
      await page.evaluate((missingFolder) => {
        const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
        clawtrateFixture.setState((state) => ({
          ...state,
          bots: state.bots.map((bot) => (bot.id === "otto" ? { ...bot, missingFolder } : bot)),
        }));
      }, missingFolder);
      await page.locator("[data-bs='instructions']").click();
      const instructions = page.getByTestId("instructions-page");
      await expect(instructions).toContainText(`${missingFolder.title} ${missingFolder.reason}`);
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`missing-folder-instructions-dark-${size.name}.png`);
      await page.getByRole("tab", { name: "Instructions" }).click();
      const tab = page.getByRole("tabpanel", { name: "Instructions" });
      await expect(tab).toContainText(`${missingFolder.title} ${missingFolder.reason}`);
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`missing-folder-work-dark-${size.name}.png`);
    });
  });
}

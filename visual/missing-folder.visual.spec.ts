import { test, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, settle, SIZES } from "./fixture.ts";
import { onEngine } from "./bots-helpers.ts";
import { type Fixture, TASK } from "./link-chips-helpers.ts";

const folderPath = "/Volumes/Work/Clawtrate/bots/otto";
const missingFolder = {
  title: "Otto's folder is missing.",
  reason: `Put it back at ${folderPath}, or remove Otto.`,
};

const setMissing = (page: Page, missing: boolean) =>
  page.evaluate(
    (path) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state) => ({
        ...state,
        bots: state.bots.map((bot) => {
          if (bot.id !== "otto") return bot;
          const next = { ...bot };
          if (path) next.missingFolder = path;
          else delete next.missingFolder;
          return next;
        }),
      }));
    },
    missing ? folderPath : null,
  );

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`A missing bot folder at ${size.name}`, () => {
    test.use(contextFor(size));

    test("F-762: the chat offers to check the folder or remove the bot", async ({ page }) => {
      await openFixture(page, `scene=not-run-no-account&access=admin&${OTTO_DISK}`);
      await page.evaluate(
        ({ task, missingFolder, folderPath }) => {
          const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
          clawtrateFixture.setState((state) => {
            const transcript = state.transcripts[task]!;
            return {
              ...state,
              connection: { ...state.connection, engine: true, computer: "this Mac" },
              bots: state.bots.map((bot) =>
                bot.id === "otto" ? { ...bot, missingFolder: folderPath } : bot,
              ),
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
        { task: TASK, missingFolder, folderPath },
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

    test("F-762: Instructions gives the same path and remedy", async ({ page }) => {
      await openFixture(page, `scene=main&access=admin&${OTTO_DISK}&panel=open&tab=settings`);
      await onEngine(page);
      await setMissing(page, true);
      await page.locator("[data-bs='instructions']").click();
      const instructions = page.getByTestId("instructions-page");
      await expect(instructions).toContainText(`${missingFolder.title} ${missingFolder.reason}`);
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`missing-folder-instructions-dark-${size.name}.png`);
      await page.getByRole("button", { name: "Back", exact: true }).click();
      await page.getByRole("tab", { name: "Instructions" }).click();
      const tab = page.getByRole("tabpanel", { name: "Instructions" });
      await expect(tab).toContainText(`${missingFolder.title} ${missingFolder.reason}`);
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`missing-folder-work-dark-${size.name}.png`);
    });

    test("F-762: a Memory draft survives the folder going missing and coming back", async ({
      page,
    }) => {
      await openFixture(page, `scene=main&access=admin&${OTTO_DISK}&panel=open&tab=details`);
      await onEngine(page);
      await page.getByRole("tab", { name: "Instructions" }).click();
      const tab = page.getByRole("tabpanel", { name: "Instructions" });
      await tab.getByRole("button", { name: /^Memory/ }).click();
      const edit = tab.getByRole("button", { name: "Edit", exact: true }).first();
      await edit.click();
      const draft = tab.getByLabel("Memory text");
      const save = tab.getByRole("button", { name: "Save memory" });
      const text = "Keep the weekly notes together.";
      await draft.fill(text);
      await setMissing(page, true);
      await expect(tab.getByRole("alert")).toHaveText(
        `${missingFolder.title} ${missingFolder.reason}`,
      );
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`missing-folder-memory-dark-${size.name}.png`);
      await expect(draft).toHaveValue(text);
      await expect(save).toBeDisabled();
      await setMissing(page, false);
      await expect(tab.getByRole("alert")).toHaveCount(0);
      await expect(draft).toHaveValue(text);
      await expect(save).toBeEnabled();
      await tab.getByRole("button", { name: "Cancel" }).click();
      await setMissing(page, true);
      await expect(edit).toBeDisabled();
      await expect(tab.getByRole("button", { name: "Delete" }).first()).toBeDisabled();
      await expect(tab.getByRole("button", { name: /^Add/ }).first()).toBeDisabled();
    });
  });
}

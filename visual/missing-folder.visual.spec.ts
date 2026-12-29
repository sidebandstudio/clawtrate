import { test, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, settle, SIZES } from "./fixture.ts";
import { onEngine, openInstructions } from "./bots-helpers.ts";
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

    test("#2112: Check again reports a returned folder whose skill links couldn't be checked", async ({
      page,
    }) => {
      await openFixture(page, `scene=main&access=admin&${OTTO_DISK}`);
      await onEngine(page);
      await setMissing(page, true);
      const card = page.getByTestId("missing-folder");
      await expect(card).toContainText(missingFolder.title);
      await expect(card).toContainText(missingFolder.reason);
      await page.evaluate(() => {
        const { clawtrateFixture: fixture } = window as unknown as {
          clawtrateFixture: { invoke(command: { type: string; botId?: string }): Promise<unknown> };
        };
        const invoke = fixture.invoke.bind(fixture);
        fixture.invoke = async (command) => {
          if (command.type === "readBotInstructions" && command.botId === "otto") {
            throw new Error("The folder is back. Clawtrate couldn't check its skill links yet.");
          }
          return invoke(command);
        };
      });
      const check = card.getByRole("button", { name: "Check again" });
      await check.click();
      await expect(card.locator("p")).toHaveText([
        "The folder is back.",
        "Clawtrate couldn't check its skill links yet.",
      ]);
      await expect(card).not.toContainText(missingFolder.title);
      await expect(card).not.toContainText(missingFolder.reason);
      await expect(check).toBeEnabled();
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(card).toHaveScreenshot(`folder-back-dark-${size.name}.png`);
    });

    test("F-762: Instructions gives the same path and remedy", async ({ page }) => {
      await openFixture(page, `scene=main&access=admin&${OTTO_DISK}&panel=open&tab=details`);
      await onEngine(page);
      await setMissing(page, true);
      const tab = await openInstructions(page);
      await expect(tab).toContainText(`${missingFolder.title} ${missingFolder.reason}`);
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`missing-folder-work-dark-${size.name}.png`);
    });

    test("F-762: Memory keeps a draft but takes no change while the folder is missing", async ({
      page,
    }) => {
      await openFixture(page, `scene=main&access=admin&${OTTO_DISK}&panel=open&tab=details`);
      await onEngine(page);
      await page.getByRole("button", { name: /^Bot settings/ }).click();
      await page.getByRole("button", { name: "Memory", exact: true }).click();
      const memory = page.getByTestId("memory-page");
      const edit = memory.getByRole("button", { name: "Edit", exact: true }).first();
      await edit.click();
      const draft = memory.getByLabel("Memory text");
      const save = memory.getByRole("button", { name: "Save memory" });
      const text = "Keep the weekly notes together.";
      await draft.fill(text);
      await setMissing(page, true);
      await expect(memory.getByRole("alert")).toHaveText(
        `${missingFolder.title} ${missingFolder.reason}`,
      );
      await expect(draft).toHaveValue(text);
      await expect(save).toBeDisabled();
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`missing-folder-memory-dark-${size.name}.png`);
      await setMissing(page, false);
      await expect(memory.getByRole("alert")).toHaveCount(0);
      await expect(draft).toHaveValue(text);
      await expect(save).toBeEnabled();
      await memory.getByRole("button", { name: "Cancel" }).click();
      await setMissing(page, true);
      const changes = memory.getByRole("button", { name: /^(Edit|Forget|Add)/ });
      await expect(changes.first()).toBeVisible();
      for (const button of await changes.all()) await expect(button).toBeDisabled();
      await setMissing(page, false);
      await memory.getByRole("button", { name: "Forget", exact: true }).first().click();
      const undo = memory.getByTestId("rail-notice").getByRole("button", { name: "Undo" });
      await expect(undo).toBeEnabled();
      await setMissing(page, true);
      await expect(undo).toBeDisabled();
    });
  });
}

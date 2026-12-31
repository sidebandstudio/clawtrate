// A bot's Knowledge page in its Settings on the engine (#3857), at 1440 and at phone width, light
// and dark: the three ways to give a reference, Use this file chosen, with what each can't do and
// the line on suggestions and Permissions; a file added, its confirmation saying it goes with the
// next message; then what the bot has once a file, a memory from it and steps were given, each with
// whom it's for and where it came from; and a long file name opened and in its Remove card. Someone
// who may only read sees the list with nothing to give or remove. The fixture's engine keeps them in
// memory (apps/desktop/src/fixture/references.ts).
import { REFERENCE_NEEDS_CHECK, SKILL_NEEDS_CHECK } from "../packages/core/src/index.ts";
import { olderEngine } from "./feature-update-helpers.ts";
import { test, type Locator, type Page } from "@playwright/test";
import { onEngine } from "./bots-helpers.ts";
import { contextFor, expect, openFixture, OTTO_DISK, settle, SIZES, THEMES } from "./fixture.ts";
import type { Fixture } from "./link-chips-helpers.ts";

const PANE = `scene=main&${OTTO_DISK}&access=admin&panel=open&tab=settings&notify=on`;
const TRIP = "Trip: Harbour Line.\nDeparts 9:15 AM from platform 4.\nSeat: coach C, aisle.\n";
const ADDED = "Added to Otto's files. Otto gets it with your next message.";
/** A file name with no break in it, as long as the page gives one. */
const LONG =
  "harbour-line-summer-timetable-with-every-platform-change-and-replacement-bus-for-the-coast.txt";

const knowledge = (page: Page) => page.getByTestId("knowledge-page");

async function openKnowledge(page: Page) {
  await page
    .getByRole("region", { name: "Bot settings" })
    .getByRole("button", { name: "Knowledge" })
    .click();
  await expect(knowledge(page).getByRole("heading", { name: "Knowledge" })).toBeVisible();
}

async function addFile(page: Page, name = "trip.txt") {
  await knowledge(page)
    .locator('input[type="file"]')
    .setInputFiles({ name, mimeType: "text/plain", buffer: Buffer.from(TRIP) });
  await expect(knowledge(page).getByTestId("knowledge-chosen")).toHaveText(name);
}

/** Whether everything in `box` ends inside it: a long name wraps instead of running past. */
const fits = (box: Locator) =>
  box.evaluate((element) => {
    const right = element.getBoundingClientRect().right;
    return [...element.querySelectorAll("*")].every(
      (each) => each.getBoundingClientRect().right <= right + 0.5,
    );
  });

const sizes = SIZES.filter((each) => each.name === "1440" || each.phone);

for (const size of sizes)
  for (const theme of THEMES)
    test.describe(`knowledge ${size.name} ${theme}`, () => {
      test.use(contextFor(size, theme));

      test("#3857: the three ways to give a reference, each saying what it can't do, and what is a suggestion and what Permissions enforce", async ({
        page,
      }) => {
        await openFixture(page, PANE, theme);
        await onEngine(page);
        await openKnowledge(page);
        await expect(
          knowledge(page).getByRole("radio", { name: /^Use this file/ }),
        ).toHaveAttribute("aria-checked", "true");
        await addFile(page);
        // A picked file's name can be changed too (#4228).
        await expect(knowledge(page).getByRole("textbox", { name: "File name" })).toHaveValue(
          "trip.txt",
        );
        await expect(knowledge(page).getByTestId("knowledge-has")).toContainText(
          "Nothing given yet.",
        );
        await page.mouse.move(0, 0);
        await settle(page);
        await expect(page).toHaveScreenshot(`knowledge-choice-${theme}-${size.name}.png`);
      });

      test("#3857: a file added says so and that the bot gets it with the next message, and nothing is said under the list", async ({
        page,
      }) => {
        await openFixture(page, PANE, theme);
        await onEngine(page);
        await openKnowledge(page);
        await addFile(page);
        await knowledge(page).getByRole("button", { name: "Add to Otto" }).click();
        const has = knowledge(page).getByTestId("knowledge-has");
        await expect(knowledge(page).getByRole("status")).toHaveText(ADDED);
        await expect(has).not.toContainText("with your next message");
        await has.scrollIntoViewIfNeeded();
        await page.mouse.move(0, 0);
        await settle(page);
        await expect(page).toHaveScreenshot(`knowledge-added-${theme}-${size.name}.png`);
      });

      test("#3857: a long file name wraps in the opened file and in its Remove card", async ({
        page,
      }) => {
        await openFixture(page, PANE, theme);
        await onEngine(page);
        await openKnowledge(page);
        await addFile(page, LONG);
        await knowledge(page).getByRole("button", { name: "Add to Otto" }).click();
        const file = knowledge(page).locator(`[data-kind="file"][data-name="${LONG}"]`);
        await file.getByRole("button", { name: `Options for ${LONG}` }).click();
        await file.getByRole("button", { name: "View file" }).click();
        const original = file.getByTestId("knowledge-file");
        await expect(original).toContainText("Departs 9:15 AM from platform 4.");
        await file.getByRole("button", { name: `Options for ${LONG}` }).click();
        await file.getByRole("button", { name: "Remove" }).click();
        const confirm = file.getByRole("group", { name: `Remove ${LONG}?` });
        await expect(confirm).toBeVisible();
        expect(await fits(original)).toBe(true);
        expect(await fits(confirm)).toBe(true);
        await confirm.scrollIntoViewIfNeeded();
        await page.mouse.move(0, 0);
        await settle(page);
        await expect(page).toHaveScreenshot(`knowledge-long-name-${theme}-${size.name}.png`);
      });

      test("#3857: what the bot has, a file, a memory from it and steps, each with whom it's for and where it came from", async ({
        page,
      }) => {
        await openFixture(page, PANE, theme);
        await onEngine(page);
        await openKnowledge(page);
        await addFile(page);
        await knowledge(page).getByRole("button", { name: "Add to Otto" }).click();
        await expect(knowledge(page).getByRole("status")).toHaveText(ADDED);

        await knowledge(page)
          .getByRole("radio", { name: /^Remember this/ })
          .click();
        await addFile(page);
        await knowledge(page)
          .getByRole("textbox", { name: "Or paste text" })
          .fill("Prefers an aisle seat.");
        await knowledge(page).getByRole("button", { name: "Remember for Otto" }).click();
        await expect(knowledge(page).getByRole("status")).toHaveText("Saved to Otto's memory.");

        await knowledge(page)
          .getByRole("radio", { name: /^Follow these steps/ })
          .click();
        await knowledge(page)
          .getByRole("textbox", { name: "Or paste text" })
          .fill("Check the departure time and the seat before a trip.");
        await knowledge(page).getByRole("textbox", { name: "Name" }).fill("before-a-trip");
        await knowledge(page).getByRole("button", { name: "Save steps for Otto" }).click();
        await expect(knowledge(page).getByRole("status")).toHaveText(
          "Saved as one of Otto's skills.",
        );

        const has = knowledge(page).getByTestId("knowledge-has");
        await expect(has.locator("[data-kind]")).toHaveText([
          "trip.txtFile · For Otto",
          "Prefers an aisle seat.Remembered · For Otto · From trip.txt",
          "before-a-tripSteps · For Otto · From pasted text",
        ]);
        await has
          .locator('[data-kind="file"]')
          .getByRole("button", { name: "Options for trip.txt" })
          .click();
        await has.locator('[data-kind="file"]').getByRole("button", { name: "Remove" }).click();
        await expect(has.getByRole("group", { name: "Remove trip.txt?" })).toContainText(
          "Otto stops getting this file. The one thing Otto remembers from it stays until you remove it.",
        );
        await has.scrollIntoViewIfNeeded();
        await page.mouse.move(0, 0);
        await settle(page);
        await expect(page).toHaveScreenshot(`knowledge-has-${theme}-${size.name}.png`);
      });
      test("#7331: removing a memory from About you names every bot that uses it", async ({
        page,
      }) => {
        await openFixture(page, PANE, theme);
        await onEngine(page);
        // About you is available only to a bot that uses the profile.
        await page.evaluate(() => {
          const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
          clawtrateFixture.setState((state) => ({
            ...state,
            bots: state.bots.map((bot) =>
              bot.id === "otto" ? { ...bot, usesProfile: true } : bot,
            ),
          }));
        });
        await openKnowledge(page);
        const pane = knowledge(page);
        const has = pane.getByTestId("knowledge-has");
        await pane.getByRole("radio", { name: /^Remember this/ }).click();
        await addFile(page);
        await pane.getByRole("textbox", { name: "Or paste text" }).fill("Take the 9:15 train.");
        await pane.getByRole("button", { name: "Remember for Otto" }).click();
        await expect(has).toContainText(
          "trip.txt isn't in Otto's files. The memory is still here.",
        );

        await pane.getByRole("radio", { name: /^About you/ }).click();
        await addFile(page, "seat.txt");
        await pane.getByRole("textbox", { name: "Or paste text" }).fill("Prefers an aisle seat.");
        await pane.getByRole("button", { name: "Remember for Otto" }).click();
        await expect(pane.getByRole("status")).toHaveText(
          "Saved to About you for every bot that uses your profile.",
        );
        await has.getByRole("button", { name: "Options for Prefers an aisle seat." }).click();
        await has.getByRole("button", { name: "Remove", exact: true }).click();
        const card = has.getByRole("group", {
          name: "Remove this from About you for every bot that uses your profile?",
        });
        await expect(card.getByRole("button", { name: "Remove", exact: true })).toBeVisible();
        expect(await fits(card)).toBe(true);
        await has.scrollIntoViewIfNeeded();
        await page.mouse.move(0, 0);
        await settle(page);
        await expect(has).toHaveScreenshot(`knowledge-about-you-${theme}-${size.name}.png`);
      });

      test("#3857: a file the bot no longer has is listed as missing, with Remove and nothing to view", async ({
        page,
      }) => {
        await openFixture(page, PANE, theme);
        await onEngine(page);
        // The engine lists a file it no longer has, gone or changed, as missing.
        await page.evaluate(() => {
          const fixture = (
            window as unknown as {
              clawtrateFixture: { invoke(command: { type: string }): Promise<unknown> };
            }
          ).clawtrateFixture;
          const invoke = fixture.invoke.bind(fixture);
          fixture.invoke = async (command) => {
            const answer = await invoke(command);
            if (command.type !== "listBotReferences") return answer;
            const read = answer as { files: { name: string }[] };
            return {
              ...read,
              files: read.files.map((file) => ({ ...file, missing: true })),
            };
          };
        });
        await openKnowledge(page);
        await addFile(page);
        await knowledge(page).getByRole("button", { name: "Add to Otto" }).click();
        const missing = knowledge(page).locator('[data-kind="file"][data-name="trip.txt"]');
        await expect(missing).toHaveText(
          "trip.txtFile · For Ottotrip.txt isn't in Otto's files now.",
        );
        await missing.getByRole("button", { name: "Options for trip.txt" }).click();
        await expect(missing.getByRole("button", { name: "View file" })).toHaveCount(0);
        await missing.getByRole("button", { name: "Remove" }).click();
        await expect(missing.getByRole("group", { name: "Remove trip.txt?" })).toContainText(
          "This takes it off the list. Nothing in Otto's files changes.",
        );
        await missing.scrollIntoViewIfNeeded();
        await page.mouse.move(0, 0);
        await settle(page);
        await expect(page).toHaveScreenshot(`knowledge-missing-${theme}-${size.name}.png`);
      });

      test("#4289: a file that came with an imported bot says so on its row, and the person's own doesn't", async ({
        page,
      }) => {
        await openFixture(page, PANE, theme);
        await onEngine(page);
        await page.evaluate(() => {
          const fixture = (
            window as unknown as {
              clawtrateFixture: { invoke(command: { type: string }): Promise<unknown> };
            }
          ).clawtrateFixture;
          const invoke = fixture.invoke.bind(fixture);
          fixture.invoke = async (command) =>
            command.type !== "listBotReferences"
              ? invoke(command)
              : {
                  files: [
                    { name: "trip.txt", size: 64, addedAt: 1 },
                    { name: "packing-notes.md", size: 48, addedAt: 2, imported: true },
                  ],
                  memory: [],
                  steps: [],
                };
        });
        await openKnowledge(page);
        const has = knowledge(page).getByTestId("knowledge-has");
        await expect(has.locator("[data-kind]")).toHaveText([
          "trip.txtFile · For Otto",
          "packing-notes.mdFile · For Otto · Came with an imported bot",
        ]);
        await has.scrollIntoViewIfNeeded();
        await page.mouse.move(0, 0);
        await settle(page);
        await expect(page).toHaveScreenshot(`knowledge-imported-${theme}-${size.name}.png`);
      });

      test("#3857: someone who may only read sees what the bot has, with nothing to give or remove", async ({
        page,
      }) => {
        await openFixture(page, PANE.replace("access=admin", "access=read"), theme);
        await onEngine(page);
        // What the engine lists for Otto: a file, a memory from it and steps.
        await page.evaluate(() => {
          const fixture = (
            window as unknown as {
              clawtrateFixture: { invoke(command: { type: string }): Promise<unknown> };
            }
          ).clawtrateFixture;
          const invoke = fixture.invoke.bind(fixture);
          fixture.invoke = async (command) =>
            command.type !== "listBotReferences"
              ? invoke(command)
              : {
                  files: [{ name: "trip.txt", size: 64, addedAt: 1 }],
                  memory: [
                    {
                      id: "aisle",
                      scope: "bot",
                      text: "Prefers an aisle seat.",
                      from: { kind: "file", name: "trip.txt" },
                      updatedAt: 1,
                    },
                  ],
                  steps: [
                    {
                      name: "before-a-trip",
                      description: "Before a trip",
                      from: { kind: "passage" },
                      addedAt: 1,
                    },
                  ],
                };
        });
        await openKnowledge(page);
        const has = knowledge(page).getByTestId("knowledge-has");
        await expect(has.locator("[data-kind]")).toHaveText([
          "trip.txtFile · For Otto",
          "Prefers an aisle seat.Remembered · For Otto · From trip.txt",
          "before-a-tripSteps · For Otto · From pasted text",
        ]);
        await expect(knowledge(page).getByRole("radiogroup")).toHaveCount(0);
        await expect(knowledge(page).getByRole("button", { name: "Add a file" })).toHaveCount(0);
        // The file still opens; nothing is removed.
        await expect(has.getByRole("button", { name: /^Options for/ })).toHaveCount(1);
        await has.getByRole("button", { name: "Options for trip.txt" }).click();
        await expect(has.getByRole("button", { name: "View file" })).toBeVisible();
        await expect(knowledge(page).getByRole("button", { name: "Remove" })).toHaveCount(0);
        await page.mouse.move(0, 0);
        await settle(page);
        await expect(page).toHaveScreenshot(`knowledge-read-only-${theme}-${size.name}.png`);
      });
    });

for (const size of sizes)
  test.describe(`Knowledge on an older engine ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("#8666: Knowledge keeps the chosen file when the engine cannot prevent an overwrite", async ({
      page,
    }) => {
      await openFixture(page, PANE, "dark");
      await onEngine(page);
      await olderEngine(page, "addBotReference", REFERENCE_NEEDS_CHECK);
      await openKnowledge(page);
      await addFile(page);
      await knowledge(page).getByRole("button", { name: "Add to Otto" }).click();
      const alert = knowledge(page).getByRole("alert");
      const view = alert.getByRole("button", { name: "View engine updates" });
      await expect(view).toBeVisible();
      await expect(knowledge(page).getByTestId("knowledge-chosen")).toHaveText("trip.txt");
      await settle(page);
      await expect(alert).toHaveScreenshot(`knowledge-file-needed-dark-${size.name}.png`);
      await view.click();
      await expect(page.getByTestId("updates-computers")).toContainText("9.1.0");
    });

    for (const checked of [false, true]) {
      test(`#8666: Knowledge keeps steps when ${checked ? "checked removal fails" : "the revision is missing"}`, async ({
        page,
      }) => {
        await openFixture(page, PANE, "dark");
        await onEngine(page);
        await olderEngine(page, "removeBotSkill", SKILL_NEEDS_CHECK, false);
        await page.evaluate((checked) => {
          const { clawtrateFixture: fixture } = window as unknown as {
            clawtrateFixture: {
              invoke(command: { type: string }): Promise<unknown>;
              removals: number;
            };
          };
          const invoke = fixture.invoke.bind(fixture);
          fixture.removals = 0;
          fixture.invoke = async (command) => {
            if (command.type === "removeBotSkill") fixture.removals++;
            if (command.type !== "listBotReferences") return invoke(command);
            return {
              files: [],
              memory: [],
              steps: [
                {
                  name: "before-a-trip",
                  description: "Before a trip",
                  from: { kind: "passage" },
                  addedAt: 1,
                  ...(checked && { hash: "a".repeat(64) }),
                },
              ],
            };
          };
        }, checked);
        await openKnowledge(page);
        const row = knowledge(page).getByTestId("knowledge-has").locator('[data-kind="steps"]');
        await row.getByRole("button", { name: "Options for before-a-trip" }).click();
        const remove = row.getByRole("button", { name: "Remove", exact: true });
        if (checked) {
          await remove.click();
          await row.getByRole("button", { name: "Remove steps" }).click();
          await expect(row.getByRole("alert")).toContainText("check this skill before removing it");
        } else {
          await expect(remove).toHaveCount(0);
          const notice = row.getByRole("status");
          await expect(notice).toContainText("check these steps before removing them");
          await settle(page);
          await expect(notice).toHaveScreenshot(`knowledge-steps-needed-dark-${size.name}.png`);
        }
        await expect(row.getByRole("button", { name: /updates/i })).toHaveCount(0);
        await expect(row).toContainText("before-a-trip");
        expect(
          await page.evaluate(
            () =>
              (window as unknown as { clawtrateFixture: { removals: number } }).clawtrateFixture
                .removals,
          ),
        ).toBe(checked ? 1 : 0);
      });
    }
  });

// A waiting message edited in the message box while the draft that was there is set aside (#6500).
import { expect as baseExpect, test, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, picture, SIZES } from "./fixture.ts";
import type { Fixture } from "./link-chips-helpers.ts";

const field = (page: Page) => page.getByTestId("composer-input");
const line = (page: Page) => page.getByTestId("editing-waiting");
const waiting = (page: Page) => page.getByTestId("shelf-row");
const WORDS = "Then send me a summary.";
const DRAFT = "And the photos folder";
const BACK = "Your draft comes back after this.";

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone"))
  test.describe(`a waiting message edited at ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("#6500: Edit has the message alone in the box with the focus, a line says that the draft comes back, and Cancel brings it", async ({
      page,
    }) => {
      await openFixture(page, `scene=run-queued&${OTTO_DISK}&panel=closed`);
      await field(page).fill(DRAFT);
      await waiting(page).getByRole("button", { name: "Edit" }).click();
      await expect(field(page)).toHaveValue(WORDS);
      await expect(field(page)).toBeFocused();
      await expect(waiting(page)).toHaveCount(0);
      const words = line(page).getByRole("status");
      await expect(words).toHaveText(`Editing a waiting message. ${BACK}`);
      // Whole, at phone width too.
      baseExpect(await words.evaluate((text) => text.scrollWidth <= text.clientWidth)).toBe(true);
      await picture(page.getByTestId("composer"), `edit-waiting-draft-dark-${size.name}.png`);

      // Escape ends nothing beside words, as with any line above the box.
      await field(page).press("Escape");
      await expect(field(page)).toHaveValue(WORDS);
      await expect(page.getByRole("button", { name: "Stop Otto" })).toBeVisible();

      await line(page).getByRole("button", { name: "Cancel" }).click();
      await expect(field(page)).toHaveValue(DRAFT);
      await expect(field(page)).toBeFocused();
      await expect(line(page)).toHaveCount(0);
      await expect(waiting(page)).toHaveCount(1);
      await expect(waiting(page)).toContainText(WORDS);
    });

    test("#6500: canceled once the bot has stopped, the message waits beside the draft with Send on it, and one press sends it", async ({
      page,
    }) => {
      await openFixture(page, `scene=run-queued&${OTTO_DISK}&panel=closed`);
      const sent = () =>
        page.evaluate(() =>
          (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.sent.flatMap(
            (command) => (command.type === "sendMessage" ? [command.text] : []),
          ),
        );
      await field(page).fill(DRAFT);
      await waiting(page).getByRole("button", { name: "Edit" }).click();
      await expect(field(page)).toHaveValue(WORDS);
      await page.getByRole("button", { name: "Stop Otto" }).click();
      // Over, and not only stopping.
      await expect(page.getByTestId("status-line")).toHaveCount(0);
      await line(page).getByRole("button", { name: "Cancel" }).click();
      await expect(field(page)).toHaveValue(DRAFT);
      const row = page.getByTestId("waiting-send");
      await expect(row).toContainText(WORDS);
      await expect(row.getByRole("button", { name: "Send" })).toBeEnabled();
      // All that is seen of it is inside: a button's touch area may go past the edge.
      const inside = await row.evaluate((each) => {
        const { left, right } = each.getBoundingClientRect();
        return [...each.querySelectorAll("*")].every((part) => {
          const box = part.getBoundingClientRect();
          return box.left >= left && box.right <= right;
        });
      });
      baseExpect(inside).toBe(true);
      await picture(row, `edit-waiting-canceled-dark-${size.name}.png`);
      baseExpect(await sent()).toEqual([]);
      await row.getByRole("button", { name: "Send" }).click();
      await expect(row).toHaveCount(0);
      baseExpect(await sent()).toEqual([WORDS]);
      await expect(field(page)).toHaveValue(DRAFT);
    });

    for (const press of ["Send", "Delete"])
      test(`#9221: after ${press} on a message that waits the focus is in the message box, unless it went elsewhere`, async ({
        page,
      }) => {
        for (const moved of [false, true]) {
          await openFixture(page, `scene=run-queued&${OTTO_DISK}&panel=closed`);
          await field(page).fill(DRAFT);
          await waiting(page).getByRole("button", { name: "Edit" }).click();
          await expect(field(page)).toHaveValue(WORDS);
          await page.getByRole("button", { name: "Stop Otto" }).click();
          await expect(page.getByTestId("status-line")).toHaveCount(0);
          await line(page).getByRole("button", { name: "Cancel" }).click();
          const row = page.getByTestId("waiting-send");
          const button = row.getByRole("button", { name: press });
          const chat = page.getByTestId("transcript");
          if (moved)
            // In one task, so that the focus has moved before the row goes.
            await button.evaluate((each: HTMLElement) => {
              each.focus();
              each.click();
              each.closest<HTMLElement>("[data-testid=transcript]")!.focus();
            });
          else await button.click();
          await expect(row).toHaveCount(0);
          await expect(moved ? chat : field(page)).toBeFocused();
          await expect(field(page)).toHaveValue(DRAFT);
        }
      });

    test("#6500: a double click on Cancel leaves the message waiting", async ({ page }) => {
      await openFixture(page, `scene=run-queued&${OTTO_DISK}&panel=closed`);
      await field(page).fill(DRAFT);
      await waiting(page).getByRole("button", { name: "Edit" }).click();
      await expect(field(page)).toHaveValue(WORDS);
      await line(page).getByRole("button", { name: "Cancel" }).dblclick();
      await expect(field(page)).toHaveValue(DRAFT);
      await expect(waiting(page)).toHaveCount(1);
      await expect(waiting(page)).toContainText(WORDS);
    });

    test("#6500: with no draft in the box, the line promises none", async ({ page }) => {
      await openFixture(page, `scene=run-queued&${OTTO_DISK}&panel=closed`);
      await waiting(page).getByRole("button", { name: "Edit" }).click();
      await expect(line(page).getByRole("status")).toHaveText("Editing a waiting message.");
      await line(page).getByRole("button", { name: "Cancel" }).click();
      await expect(field(page)).toHaveValue("");
      await expect(waiting(page)).toContainText(WORDS);
    });
  });

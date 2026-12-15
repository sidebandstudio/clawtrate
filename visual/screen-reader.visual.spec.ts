// What a screen reader is given in a task's conversation (#2942), read from the accessibility tree
// at 1440 and at phone width: who sent each message, the own-answer field's own name, and headings
// that step down one level at a time.
import { test, type Locator, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, SIZES } from "./fixture.ts";

const SHOWN = SIZES.filter((size) => size.name === "1440" || size.phone);

const turn = (page: Page, role: "user" | "assistant", words: string) =>
  page
    .getByTestId("transcript-turn")
    .and(page.locator(`[data-role="${role}"]`))
    .filter({ hasText: words })
    .first();

/** The levels of the headings in a part of the page, in order. */
const levels = (part: Locator) =>
  part.getByRole("heading").evaluateAll((all) => all.map((each) => Number(each.tagName.slice(1))));

for (const size of SHOWN) {
  test.describe(`screen reader ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("F-734: each message says who sent it, and its actions are named for it", async ({
      page,
    }) => {
      await openFixture(page, `scene=message-actions&${OTTO_DISK}&panel=closed`);
      const mine = turn(page, "user", "Could you read the system log another way?");
      const otto = turn(page, "assistant", "Nothing alarming that I can see");
      expect(await mine.ariaSnapshot()).toMatch(/^- text: You$/m);
      expect(await otto.ariaSnapshot()).toMatch(/^- text: Otto$/m);
      await expect(mine.getByRole("toolbar")).toHaveAccessibleName("Actions for your message");
      await expect(otto.getByRole("toolbar")).toHaveAccessibleName("Actions for Otto's message");
      // Only a screen reader has the sender: the bubble looks as it did.
      const sender = mine.getByText("You", { exact: true });
      expect((await sender.boundingBox())!.width).toBeLessThanOrEqual(1);
    });

    test("F-734: a question's own-answer field is named by itself, beside its send button", async ({
      page,
    }) => {
      await openFixture(page, "commands=show&scene=question-single");
      const card = page.getByTestId("question-card");
      const field = card.getByRole("textbox");
      await expect(field).toHaveAccessibleName("Type your own answer");
      await expect(card.getByRole("button", { name: "Send this answer" })).toBeVisible();
      // A press on the pill beside the words still puts the caret in the field.
      const pill = card.locator(".own-answer");
      const { height } = (await pill.boundingBox())!;
      await pill.click({ position: { x: 7, y: height / 2 } });
      await expect(field).toBeFocused();
    });

    test("F-734: a card's title is one level under the task's heading, and its questions one under it", async ({
      page,
    }) => {
      await openFixture(page, "commands=show&scene=question-three");
      const conversation = page.getByRole("region", { name: "Conversation" });
      expect(await levels(conversation)).toEqual([1, 2, 3, 3, 3]);
      await openFixture(page, "commands=show&scene=approval-pending");
      expect(await levels(conversation)).toEqual([1, 2]);
    });

    test("F-734: the shortcuts sheet's title is a heading", async ({ page }) => {
      await openFixture(page, `scene=composer&${OTTO_DISK}&panel=closed`);
      await page.keyboard.press("ControlOrMeta+/");
      const sheet = page.getByRole("dialog", { name: "Keyboard shortcuts" });
      await expect(
        sheet.getByRole("heading", { name: "Keyboard shortcuts", level: 2 }),
      ).toBeVisible();
    });
  });
}

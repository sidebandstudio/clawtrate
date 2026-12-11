// A bot's draft for somewhere else, in the fixture mode: drawn as the thing it will be, the bot's
// words around it outside the card; Copy copies the draft exactly; Discard folds it to one line,
// which opens it again, and Bring back unfolds it. The marking's rules are in
// packages/core/test/drafts.test.ts; the gateway's half is in e2e/drafts.spec.ts.
import { test, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, settle, SIZES } from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.phone)!;

const open = (page: Page) => openFixture(page, `scene=drafts&${OTTO_DISK}&panel=closed`);
const card = (page: Page, kind: string) =>
  page.locator(`[data-testid="draft-card"][data-kind="${kind}"]`);

test.describe("a draft", () => {
  test.use({ ...contextFor(WIDE), permissions: ["clipboard-read", "clipboard-write"] });

  test("is a card of its kind, with the bot's words outside it", async ({ page }) => {
    await open(page);
    const reply = card(page, "reply");
    await expect(reply).toHaveCount(1);
    await expect(reply.locator(".draft-head")).toHaveText("DraftReply on XNot sent");
    await expect(reply.getByTestId("draft-author")).toHaveText("Rin Okabe@rin");
    await expect(reply.getByTestId("draft-quote")).toHaveText(
      "Most apps are a chat box glued to someone else's work. Prove me wrong.",
    );
    await expect(reply).toContainText("Youreplying to @rin");
    await expect(reply.locator(".draft-length")).toHaveText("87 of 280 characters");
    // The bot's own words are a bubble after the card, not in it.
    await expect(reply).not.toContainText("Want it warmer?");
    await expect(page.locator(".bubble").filter({ hasText: "Want it warmer?" })).toHaveCount(1);
    await expect(page.locator(".bubble").filter({ hasText: "End draft" })).toHaveCount(0);
    await expect(card(page, "email").locator(".draft-fields")).toHaveText(
      "ToDana WhitfieldSubjectMoving Thursday's review to 3 PM",
    );
    await expect(card(page, "message").locator(".draft-fields")).toHaveText("ToSam Ortiz");
    await expect(card(page, "post").locator(".draft-head")).toHaveText(
      "DraftPost on BlueskyNot sent",
    );
    // No discard badge under a draft's message: the card says it.
    await expect(page.getByTestId("reactions")).toHaveCount(0);
  });

  test("Copy copies the draft's text exactly", async ({ page }) => {
    await open(page);
    const email = card(page, "email");
    await email.getByTestId("draft-copy").click();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
      "Hi Dana,\n\nCould we move Thursday's review to 3 PM? The build won't be ready before lunch. Same room.\n\nThanks",
    );
    // Copy turns into a check, keeping its room.
    await expect(email.getByTestId("draft-copy").locator(".copy-face-check")).toBeVisible();
  });

  test("Discard folds it to a line that opens it again, and Bring back unfolds it", async ({
    page,
  }) => {
    await open(page);
    // The first reply was discarded before: one line naming it.
    const before = page.getByTestId("draft-folded");
    await expect(before).toHaveCount(1);
    await expect(before).toHaveText("Draft discardedreply to @rin");
    const post = card(page, "post");
    await post.getByTestId("draft-discard").click();
    await expect(post).toHaveCount(0);
    const folded = page.getByTestId("draft-folded").last();
    await expect(folded).toHaveText("Draft discardedpost on Bluesky");
    await expect(folded).toBeFocused();
    // Kept with the conversation: away and back, it is still folded.
    await page.getByTestId("task").filter({ hasText: "Weekly backup check" }).click();
    await page.getByTestId("task").filter({ hasText: "Disk almost full" }).click();
    await expect(page.getByTestId("draft-folded")).toHaveCount(2);
    // The line opens it to read, Discarded, with Bring back.
    await page.getByTestId("draft-folded").last().click();
    const opened = card(page, "post");
    await expect(opened.getByTestId("draft-state")).toHaveText("Discarded");
    await expect(opened.locator("button.draft-head")).toBeFocused();
    await opened.getByTestId("draft-bring-back").click();
    await expect(opened.getByTestId("draft-state")).toHaveText("Not sent");
    await expect(opened.getByTestId("draft-discard")).toBeFocused();
    await expect(page.getByTestId("draft-folded")).toHaveCount(1);
  });
});

for (const size of [WIDE, PHONE]) {
  test.describe(`a draft ${size.name}`, () => {
    test.use(contextFor(size));

    for (const [name, target] of [
      ["discarded", '[data-testid="draft-folded"]'],
      ["reply", '[data-testid="draft-card"][data-kind="reply"]'],
      ["email", '[data-testid="draft-card"][data-kind="email"]'],
      ["message", '[data-testid="draft-card"][data-kind="message"]'],
      ["post", '[data-testid="draft-card"][data-kind="post"]'],
    ] as const)
      test(`${name} matches its baseline`, async ({ page }) => {
        await open(page);
        await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
        await page
          .locator(target)
          .first()
          .evaluate((el) => el.scrollIntoView({ block: "center" }));
        await settle(page);
        await expect(page).toHaveScreenshot(`draft-${name}-dark-${size.name}.png`);
      });
  });
}

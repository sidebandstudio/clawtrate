// A message history keeps only the start of (#1257), in the fixture mode: it says so under its
// bubble with Show all, which draws it whole where the reader is; a read that fails says why and
// keeps the notice; Copy and Reply take the whole text. The gateway's half is in
// packages/core/test/whole-replies.test.ts and e2e/whole-replies.spec.ts.
import { test, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, settle, SIZES, THEMES } from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.phone)!;
const END = "That is the whole plan, box by box.";
const ASK_END = "120. The box marked";

const open = (page: Page, scene: string, theme: "light" | "dark" = "dark") =>
  openFixture(page, `scene=${scene}&${OTTO_DISK}&panel=closed`, theme);

const answer = (page: Page) =>
  page.getByTestId("transcript-turn").filter({ hasText: "Unpack it on the second weekend" });
const ask = (page: Page) =>
  page.getByTestId("transcript-turn").filter({ hasText: 'The box marked "kitchen 1"' });

/**
 * Record what Copy puts on the clipboard. The fixture is served over plain http, where Copy
 * copies through a selection (`clipboard.ts`).
 */
async function recordCopies(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as { copied: string | null };
    w.copied = null;
    document.execCommand = (command: string) => {
      const area = document.body.lastElementChild;
      if (command === "copy" && area instanceof HTMLTextAreaElement) w.copied = area.value;
      return true;
    };
  });
}
const copied = (page: Page) =>
  page.evaluate(() => (window as unknown as { copied: string | null }).copied);

/** The transcript scrolled so the answer's notice is in the middle of the view. */
async function toNotice(page: Page) {
  const notice = answer(page).getByTestId("cut-notice");
  await notice.evaluate((el) => el.scrollIntoView({ block: "center" }));
  await settle(page);
  return notice;
}

test.describe("a long message", () => {
  test.use(contextFor(WIDE));

  test("#1257: a message kept only in part says so under it, the person's and the bot's", async ({
    page,
  }) => {
    await open(page, "message-long");
    for (const turn of [ask(page), answer(page)]) {
      const notice = turn.getByTestId("cut-notice");
      await expect(notice).toHaveText("Only the start of this message is shown.Show all");
      await expect(notice.getByRole("button", { name: "Show all" })).toBeVisible();
    }
    await expect(page.getByText(END)).toHaveCount(0);
    // A whole message has none.
    await expect(
      page
        .getByTestId("transcript-turn")
        .and(page.locator('[data-role="assistant"]'))
        .filter({ hasText: "Nothing alarming that I can see" }),
    ).not.toContainText("Only the start");
  });

  test("#1257: Show all draws the rest where the reader is, and focus goes to the message", async ({
    page,
  }) => {
    await open(page, "message-long");
    const notice = await toNotice(page);
    const transcript = page.getByTestId("transcript");
    const before = await transcript.evaluate((el) => el.scrollTop);
    const top = (await answer(page).locator(".bubble").boundingBox())!.y;
    await notice.getByRole("button", { name: "Show all" }).click();
    await expect(answer(page)).toContainText(END);
    await expect(answer(page).getByTestId("cut-notice")).toHaveCount(0);
    await settle(page);
    // The reader's place stays: neither the view nor the bubble moved.
    expect(await transcript.evaluate((el) => el.scrollTop)).toBeCloseTo(before, 0);
    expect((await answer(page).locator(".bubble").boundingBox())!.y).toBeCloseTo(top, 0);
    await expect(answer(page).getByTestId("cut-text")).toBeFocused();
  });

  test("#1257: a read that fails says why and keeps the notice and Show all", async ({ page }) => {
    await open(page, "message-long-failed");
    const notice = await toNotice(page);
    await notice.getByRole("button", { name: "Show all" }).click();
    await expect(notice.getByTestId("cut-failed")).toHaveText(
      "Couldn't read the rest: The gateway didn't answer in time.",
    );
    await expect(notice).toContainText("Only the start of this message is shown.");
    await expect(notice.getByRole("button", { name: "Show all" })).toBeEnabled();
    await expect(page.getByText(END)).toHaveCount(0);
  });

  test("#1257: Copy text on a message kept in part copies all of it", async ({ page }) => {
    await open(page, "message-long");
    await recordCopies(page);
    for (const [turn, end] of [
      [answer(page), END],
      [ask(page), ASK_END],
    ] as const) {
      await turn
        .locator(".bubble")
        .first()
        .evaluate((el) => el.scrollIntoView({ block: "center" }));
      await turn.locator(".bubble").first().hover();
      await turn.getByRole("button", { name: "More" }).click();
      await page.getByRole("menuitem", { name: "Copy text" }).click();
      await expect.poll(() => copied(page)).toContain(end);
      await expect(page.getByTestId("announcer")).toHaveText("Copied text");
      expect((await copied(page))!.length).toBeGreaterThan(16_384);
      await recordCopies(page);
    }
  });

  test("#1257: Copy text says why when the rest can't be read, and copies nothing", async ({
    page,
  }) => {
    await open(page, "message-long-failed");
    await recordCopies(page);
    const turn = answer(page);
    await turn
      .locator(".bubble")
      .first()
      .evaluate((el) => el.scrollIntoView({ block: "center" }));
    await turn.locator(".bubble").first().hover();
    await turn.getByRole("button", { name: "More" }).click();
    await page.getByRole("menuitem", { name: "Copy text" }).click();
    await expect(page.getByTestId("announcer")).toHaveText(
      "Couldn't copy: The gateway didn't answer in time.",
    );
    expect(await copied(page)).toBeNull();
  });

  test("#1257: Reply opens the thread on the whole message", async ({ page }) => {
    await open(page, "message-long");
    const turn = answer(page);
    await turn
      .locator(".bubble")
      .first()
      .evaluate((el) => el.scrollIntoView({ block: "center" }));
    await turn.locator(".bubble").first().hover();
    await turn.getByRole("button", { name: "Reply in a thread" }).click();
    const root = page.getByTestId("thread").getByTestId("thread-message").first();
    await expect(root).toContainText(END);
    await expect(root.getByTestId("cut-notice")).toHaveCount(0);
  });
});

for (const size of [WIDE, PHONE]) {
  for (const theme of THEMES) {
    test.describe(`a long message ${size.name} ${theme}`, () => {
      test.use(contextFor(size, theme));

      test("#1257: the notice, its failed read and the whole message match their baseline", async ({
        page,
      }) => {
        await open(page, "message-long-failed", theme);
        const notice = await toNotice(page);
        await expect(page).toHaveScreenshot(`long-message-notice-${theme}-${size.name}.png`);
        await notice.getByRole("button", { name: "Show all" }).click();
        await expect(notice.getByTestId("cut-failed")).toBeVisible();
        await toNotice(page);
        await expect(page).toHaveScreenshot(`long-message-failed-${theme}-${size.name}.png`);
        await open(page, "message-long", theme);
        await (await toNotice(page)).getByRole("button", { name: "Show all" }).click();
        await expect(answer(page)).toContainText(END);
        // The message's end, which the conversation did not hold before.
        await page.getByText(END).evaluate((el) => el.scrollIntoView({ block: "center" }));
        await settle(page);
        await expect(page).toHaveScreenshot(`long-message-whole-${theme}-${size.name}.png`);
      });
    });
  }
}

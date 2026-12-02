// "Compare with…" in the reader of a handed-over text file (#1370, F-638): the files to choose
// from, the same name first; a comparison with a changed line, its changed words and a folded
// stretch; two files that are the same; and two too long to compare. Dark, at 1440 and phone
// width. The notes, the list and the log are made up (apps/desktop/src/fixture/bot-compare.ts).
import { test, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, settle, SIZES } from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.phone)!;
const NOTES = "trail-notes.md";

const reader = (page: Page) => page.getByTestId("artifact-reader");

/** The scene, with the second of the three notes open in the reader. */
async function openNotes(page: Page) {
  await openFixture(page, `scene=artifact-compare&${OTTO_DISK}&panel=closed`, "dark");
  const opener = page
    .getByTestId("bot-file")
    .filter({ has: page.getByText(NOTES, { exact: true }) })
    .nth(1)
    .locator(".bot-file-open");
  await opener.scrollIntoViewIfNeeded();
  await opener.click();
  await expect(reader(page)).toHaveAttribute("data-body", "markdown");
  await expect(reader(page).locator(".reader-body")).toBeVisible({ timeout: 20_000 });
}

/** "Compare with…": in the head when it has room, else in More. */
async function compareWith(page: Page) {
  const button = reader(page).getByTestId("reader-compare");
  if (await button.isVisible()) await button.click();
  else {
    await reader(page).getByTestId("reader-more").click();
    await page.getByRole("menuitem", { name: "Compare with…" }).click();
  }
  await expect(reader(page).getByTestId("compare-choose")).toBeVisible();
}

/** One of the files offered, by its place in the list. */
const choice = (page: Page, at: number) => reader(page).locator(".compare-choice").nth(at);

for (const size of [WIDE, PHONE]) {
  test.describe(`reader compare ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("F-638: the files to choose from, the same name first, match their baseline", async ({
      page,
    }) => {
      await openNotes(page);
      await compareWith(page);
      // The other two of the same name, newest first, then the rest; none chosen for the person.
      await expect(reader(page).locator(".compare-choice-name")).toHaveText([
        NOTES,
        NOTES,
        "camp-log.txt",
        "packing-list.txt",
        "reviews.txt",
      ]);
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`compare-choose-dark-${size.name}.png`);
    });

    test("F-638: a comparison with a changed line and a folded stretch matches its baseline", async ({
      page,
    }) => {
      await openNotes(page);
      await compareWith(page);
      await choice(page, 1).click();
      await expect(reader(page).getByTestId("compare")).toBeVisible();
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`compare-lines-dark-${size.name}.png`);
    });

    test("F-638: two files that are the same, and two too long to compare, say so and match their baselines", async ({
      page,
    }) => {
      await openNotes(page);
      await compareWith(page);
      await choice(page, 0).click();
      await expect(reader(page).getByTestId("compare-sentence")).toHaveText(
        "These two files are the same.",
      );
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`compare-same-dark-${size.name}.png`);
      await reader(page).getByTestId("compare-close").click();
      await compareWith(page);
      await choice(page, 2).click();
      await expect(reader(page).getByTestId("compare-sentence")).toHaveText(
        "These files are too long to compare line by line.",
      );
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`compare-too-long-dark-${size.name}.png`);
    });
  });
}

test.describe("reader compare behaviour", () => {
  test.use(contextFor(WIDE, "dark"));

  test("F-638: a file of the same name compared shows its changed line and words marked, Find finds in it, and Close goes back to the place read", async ({
    page,
  }) => {
    // A shorter window, so the notes scroll well into their text.
    await page.setViewportSize({ width: WIDE.width, height: 560 });
    await openNotes(page);
    const pane = page.locator(".work-sections");
    await pane.evaluate((element) => (element.scrollTop = 420));
    await page.waitForTimeout(300);
    const read = await pane.evaluate((element) => element.scrollTop);
    expect(read).toBeGreaterThan(300);
    await compareWith(page);
    await choice(page, 1).click();
    const compare = reader(page).getByTestId("compare");
    await expect(compare).toBeVisible();
    // Which file is which, in words, with each one's time; the count in words.
    await expect(compare.locator(".compare-sides p")).toHaveText([
      /^− trail-notes\.md, sent /,
      /^\+ trail-notes\.md, sent /,
    ]);
    await expect(compare.locator(".compare-count")).toContainText(/^\d+ added, \d+ removed/);
    // The changed line: removed and added, its changed words struck and underlined.
    const removed = compare.locator('.diff-line[data-kind="del"]', { hasText: "Start before" });
    const added = compare.locator('.diff-line[data-kind="add"]', { hasText: "Start before" });
    await expect(removed.locator("del")).toHaveText(["7", "00"]);
    await expect(added.locator("ins")).toHaveText(["6", "30"]);
    await expect(removed.locator(".sign")).toHaveText("−");
    // A long unchanged stretch folded, and opened.
    const fold = compare.getByRole("button", { name: /^\d+ unchanged lines$/ });
    await expect(fold).toHaveCount(1);
    await fold.click();
    await expect(compare.locator(".diff-line", { hasText: "trig point" })).toBeVisible();
    // Swap puts the other file on the − side.
    await compare.getByRole("button", { name: "Swap" }).click();
    await expect(compare.locator('.diff-line[data-kind="del"]', { hasText: "6:30" })).toHaveCount(
      1,
    );
    // Find finds in the comparison.
    await page.keyboard.press("ControlOrMeta+f");
    const field = reader(page).getByRole("textbox", { name: /^Find/ });
    await field.fill("ford");
    await expect(reader(page).locator(".find-count")).toHaveText("1 of 1");
    await field.press("Escape");
    // Close goes back to the file, where it was read.
    await reader(page).getByTestId("compare-close").click();
    await expect(compare).toHaveCount(0);
    await expect(reader(page).locator(".reader-body")).toBeVisible();
    await expect
      .poll(async () => Math.abs((await pane.evaluate((element) => element.scrollTop)) - read))
      .toBeLessThanOrEqual(1);
    await page.waitForTimeout(300);
    expect(
      Math.abs((await pane.evaluate((element) => element.scrollTop)) - read),
    ).toBeLessThanOrEqual(1);
  });

  test("F-638: Find left open finds again in what shows: the comparison as it opens, the file as it closes", async ({
    page,
  }) => {
    await openNotes(page);
    await page.keyboard.press("ControlOrMeta+f");
    const field = reader(page).getByRole("textbox", { name: /^Find/ });
    const count = reader(page).locator(".find-count");
    await field.fill("yourselves");
    await expect(count).toHaveText("1 of 1");
    await compareWith(page);
    await choice(page, 1).click();
    await expect(reader(page).getByTestId("compare")).toBeVisible();
    // The removed line and the added one both hold the word.
    await expect(count).toHaveText("1 of 2");
    await reader(page).getByTestId("compare-close").click();
    await expect(reader(page).getByTestId("compare")).toHaveCount(0);
    await expect(count).toHaveText("1 of 1");
  });
});

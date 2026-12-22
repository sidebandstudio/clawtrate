// The reader's tools on a workspace file opened from Files (work-pane.md, sections 6 to 9 and 13;
// F-629, F-630, F-632): the same Find, Wrap lines and Outline as a file a bot handed over, by the
// same code. A script with Find open and a report with its Outline open, and what each rule
// keeps: the tools for code, plain text and Markdown, Wrap's choice shared with the other reader,
// exact copying with marks on, and no tools for a picture, a PDF or the Changes view. The scene
// is apps/desktop/src/fixture/files-tools.ts, all made up.
import { test, type Page } from "@playwright/test";
import { TOOLS_SCRIPT } from "../apps/desktop/src/fixture/files-tools.ts";
import { readClipboardText } from "./clipboard-helpers.ts";
import { contextFor, expect, openFixture, OTTO_DISK, settle, SIZES } from "./fixture.ts";
import { FILES, listed, openRow } from "./files-helpers.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.phone)!;

const open = async (page: Page, theme: "dark" | "light" = "dark") => {
  await openFixture(page, `${FILES}&files=tools`, theme);
  await listed(page);
};
const reader = (page: Page) => page.getByTestId("file-reader");
const head = (page: Page) => reader(page).locator(".files-head");
const findButton = (page: Page) => head(page).getByRole("button", { name: "Find in this file" });
const outline = (page: Page) => head(page).getByRole("button", { name: "Outline" });
const wrapLines = (page: Page) => reader(page).getByRole("button", { name: "Wrap lines" });
const field = (page: Page) => reader(page).getByRole("textbox", { name: "Find in this file" });
const count = (page: Page) => reader(page).getByTestId("reader-find").getByRole("status");

/** Open a row of the task's list and wait for its text or picture. */
async function show(page: Page, name: string) {
  await openRow(page, name);
  await expect(
    reader(page).locator(".code-view, .reader-preview, .reader-image").first(),
  ).toBeVisible();
}

/** How often `word` is in `text`, letter case ignored. */
const occurrences = (text: string, word: string) =>
  text.toLowerCase().split(word.toLowerCase()).length - 1;

/** Nothing hovered, and the frame drawn; focus stays where the test left it. */
async function still(page: Page) {
  await page.mouse.move(0, 0);
  await settle(page);
}

for (const size of [WIDE, PHONE]) {
  test.describe(`reader tools ${size.name}`, () => {
    test.use({ ...contextFor(size, "dark"), reducedMotion: "reduce" });

    test("F-629: a workspace script with Find open and its matches marked matches its baseline", async ({
      page,
    }) => {
      await open(page);
      await show(page, "free_space.py");
      await findButton(page).click();
      await field(page).fill("size");
      const total = occurrences(TOOLS_SCRIPT, "size");
      await expect(count(page)).toHaveText(`1 of ${total}`);
      await page.keyboard.press("Enter");
      await expect(count(page)).toHaveText(`2 of ${total}`);
      await still(page);
      await expect(page).toHaveScreenshot(`reader-tools-find-dark-${size.name}.png`);
    });

    test("F-632: a workspace report with its Outline open from the head matches its baseline", async ({
      page,
    }) => {
      await open(page);
      await show(page, "cleanup-report.md");
      await outline(page).click();
      await expect(reader(page).getByRole("menu", { name: "Outline" })).toBeVisible();
      await still(page);
      await expect(page).toHaveScreenshot(`reader-tools-outline-dark-${size.name}.png`);
    });
  });
}

test.describe("reader tools light 1440", () => {
  test.use({ ...contextFor(WIDE, "light"), reducedMotion: "reduce" });

  test("F-629: a workspace script with Find open, in light, matches its baseline", async ({
    page,
  }) => {
    await open(page, "light");
    await show(page, "free_space.py");
    await findButton(page).click();
    await field(page).fill("folder");
    await expect(count(page)).toHaveText(`1 of ${occurrences(TOOLS_SCRIPT, "folder")}`);
    await still(page);
    await expect(page).toHaveScreenshot("reader-tools-find-light-1440.png");
  });
});

test.describe("reader tools behaviour", () => {
  test.use({
    ...contextFor(WIDE, "dark"),
    reducedMotion: "reduce",
    permissions: ["clipboard-read", "clipboard-write"],
  });

  test("F-629 F-630: a workspace code file has Find, from its button and the key, and Wrap lines", async ({
    page,
  }) => {
    await open(page);
    await show(page, "free_space.py");
    await expect(outline(page)).toHaveCount(0);
    await expect(wrapLines(page)).toHaveAttribute("aria-pressed", "false");
    await reader(page).locator(".reader-body").focus();
    await page.keyboard.press("ControlOrMeta+f");
    await expect(field(page)).toBeFocused();
    await field(page).fill("disk_usage");
    await expect(count(page)).toHaveText("1 of 1");
    await page.keyboard.press("Escape");
    await expect(field(page)).toHaveCount(0);
    await wrapLines(page).click();
    await expect(reader(page).locator(".code-view")).toHaveAttribute("data-wrap", "true");
  });

  test("F-629 F-630: a workspace text file has Find and Wrap lines", async ({ page }) => {
    await open(page);
    await show(page, "cleanup.txt");
    await expect(findButton(page)).toBeVisible();
    await expect(outline(page)).toHaveCount(0);
    await expect(wrapLines(page)).toBeVisible();
    await findButton(page).click();
    await field(page).fill("transcode");
    await expect(count(page)).toHaveText("1 of 2");
  });

  test("F-629 F-632: a workspace Markdown file has Find and Outline in Preview, Find and Wrap lines in Source", async ({
    page,
  }) => {
    await open(page);
    await show(page, "cleanup-report.md");
    await expect(findButton(page)).toBeVisible();
    await expect(wrapLines(page)).toHaveCount(0);
    await outline(page).click();
    const names = await reader(page)
      .getByRole("menuitem")
      .evaluateAll((all) => all.map((each) => each.getAttribute("aria-label")));
    expect(names).toEqual([
      "Cleanup report, level 1",
      "What filled the disk, level 2",
      "The transcode cache, level 3",
      "Container images, level 3",
      "What was moved, level 2",
      "What is left, level 2",
      "How to undo it, level 2",
    ]);
    await reader(page).getByRole("menuitem", { name: "What is left, level 2" }).click();
    await expect(
      reader(page).locator(".reader-preview").getByRole("heading", { name: "What is left" }),
    ).toBeFocused();
    // The title row is held in this reader too, with its hairline, and Find's bar under it.
    await expect(head(page)).toHaveAttribute("data-held", "");
    await findButton(page).click();
    const [row, bar] = await Promise.all([
      head(page).boundingBox(),
      reader(page).getByTestId("reader-find").boundingBox(),
    ]);
    expect(Math.abs(bar!.y - (row!.y + row!.height))).toBeLessThanOrEqual(1);
    await page.keyboard.press("Escape");
    await reader(page).getByRole("tab", { name: "Source" }).click();
    await expect(outline(page)).toHaveCount(0);
    await expect(findButton(page)).toBeVisible();
    await expect(wrapLines(page)).toBeVisible();
  });

  test("F-629 F-632: after a jump, with Find open, a workspace report's Outline opens under Find's bar and Find's field takes a press", async ({
    page,
  }) => {
    await open(page);
    await show(page, "cleanup-report.md");
    await outline(page).click();
    await reader(page).getByRole("menuitem", { name: "What is left, level 2" }).click();
    await findButton(page).click();
    await expect(field(page)).toBeFocused();
    await outline(page).click();
    const menu = reader(page).getByRole("menu", { name: "Outline" });
    await expect(menu).toBeVisible();
    const [bar, opened] = await Promise.all([
      reader(page).getByTestId("reader-find").boundingBox(),
      menu.boundingBox(),
    ]);
    expect(opened!.y).toBeGreaterThanOrEqual(bar!.y + bar!.height);
    await field(page).click();
    await expect(field(page)).toBeFocused();
    await expect(menu).toBeHidden();
  });

  test("F-630: Wrap's choice made in one reader holds in the other", async ({ page }) => {
    await open(page);
    await show(page, "free_space.py");
    await wrapLines(page).click();
    await expect(wrapLines(page)).toHaveAttribute("aria-pressed", "true");
    // A script a bot handed over, in the other reader: its lines wrap too.
    await openFixture(page, `scene=artifact-outline&${OTTO_DISK}&panel=closed`, "dark");
    const opener = page
      .getByTestId("bot-file")
      .filter({ has: page.getByText("water_beds.py", { exact: true }) })
      .locator(".bot-file-open");
    await opener.scrollIntoViewIfNeeded();
    await opener.click();
    const other = page.getByTestId("artifact-reader");
    await expect(other).toHaveAttribute("data-body", "code");
    await expect(other.getByRole("button", { name: "Wrap lines" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(other.locator(".code-view")).toHaveAttribute("data-wrap", "true");
  });

  test("F-629: the copied text of a workspace file with marks on is its exact text", async ({
    page,
  }) => {
    await open(page);
    await show(page, "free_space.py");
    await findButton(page).click();
    await field(page).fill("size");
    await expect(count(page)).not.toHaveText("No matches");
    await head(page).getByRole("button", { name: "Copy the text of free_space.py" }).click();
    await expect.poll(() => readClipboardText(page)).toBe(TOOLS_SCRIPT);
  });

  test("F-629 F-630 F-632: no tools for a workspace picture, a PDF, or the Changes view", async ({
    page,
  }) => {
    await open(page);
    const none = async () => {
      await expect(findButton(page)).toHaveCount(0);
      await expect(outline(page)).toHaveCount(0);
      await expect(wrapLines(page)).toHaveCount(0);
    };
    await show(page, "usage.png");
    await none();
    await head(page).getByRole("button", { name: /^Back/ }).click();
    await openRow(page, "receipts.pdf");
    await expect(reader(page).locator(".reader-why").first()).toBeVisible();
    await none();
    await head(page).getByRole("button", { name: /^Back/ }).click();
    await show(page, "disk-2026-11-16.md");
    await expect(findButton(page)).toBeVisible();
    // The Changes view is a comparison, not the file's own text: nothing to find or wrap there.
    await reader(page).getByRole("tab", { name: "Changes" }).click();
    await expect(reader(page).locator(".diff, .reader-changes").first()).toBeVisible();
    await none();
  });
});

// A Word document's preview draws what its styles set (#3343): bold and italic from paragraph and
// character styles, each list level at the indents its numbering gives, and each table with its
// own borders. Dark and light at 1440, dark at phone width. The line under the preview still names
// what it doesn't draw. The scene is `artifact-word-styles` (apps/desktop/src/fixture/bot-files.ts);
// its documents are made up and built in plain code (packages/ui/test/docx-fixtures.ts).
import { test, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, settle, SIZES } from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.phone)!;
const ESSAY = "moss-essay.docx";
const LISTS = "work-list.docx";
const TABLES = "readings-tables.docx";
const ROTA = "crew-rota.docx";

const reader = (page: Page) => page.getByTestId("artifact-reader");
const sheet = (page: Page) => reader(page).locator(".docx-sheet").first();

/** Open `name` in the pane and wait for its sheets, with nothing hovered or focused. */
async function show(page: Page, name: string, theme: "dark" | "light" = "dark") {
  await openFixture(page, `scene=artifact-word-styles&${OTTO_DISK}&panel=closed`, theme);
  const opener = page
    .getByTestId("bot-file")
    .filter({ has: page.getByText(name, { exact: true }) })
    .locator(".bot-file-open");
  await opener.scrollIntoViewIfNeeded();
  await opener.click();
  await expect(reader(page)).toHaveAttribute("data-state", "content");
  await expect(reader(page)).toHaveAttribute("data-body", "docx");
  await expect(sheet(page)).toBeVisible();
  await page.mouse.move(0, 0);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await settle(page);
}

for (const [size, theme] of [
  [WIDE, "dark"],
  [WIDE, "light"],
  [PHONE, "dark"],
] as const) {
  test.describe(`word styles ${theme} ${size.name}`, () => {
    test.use(contextFor(size, theme));

    test(`#3343: an essay's bold and italic from its styles, in ${theme}, match its baseline`, async ({
      page,
    }) => {
      await show(page, ESSAY, theme);
      await expect(sheet(page).locator("strong", { hasText: "forty square metres" })).toBeVisible();
      await expect(page).toHaveScreenshot(`word-styles-essay-${theme}-${size.name}.png`);
    });

    test(`#3343: lists at their numbering's indents, in ${theme}, match their baseline`, async ({
      page,
    }) => {
      await show(page, LISTS, theme);
      await expect(sheet(page).locator(".docx-label", { hasText: "ii." })).toBeVisible();
      await expect(page).toHaveScreenshot(`word-styles-lists-${theme}-${size.name}.png`);
    });

    test(`#3343: tables with their own borders, in ${theme}, match their baseline`, async ({
      page,
    }) => {
      await show(page, TABLES, theme);
      await expect(sheet(page).getByRole("table")).toHaveCount(5);
      await expect(page).toHaveScreenshot(`word-styles-tables-${theme}-${size.name}.png`);
    });
  });
}

test.describe("word styles dark 1440 left", () => {
  test.use(contextFor(WIDE, "dark"));

  test("#3343: the line under a styled document still names what it leaves out, and matches its baseline", async ({
    page,
  }) => {
    await show(page, ROTA);
    await expect(reader(page).getByTestId("docx-left")).toHaveText(
      "Tracked changes are shown as accepted. This preview leaves out its comments, text boxes and charts.",
    );
    await expect(page).toHaveScreenshot("word-styles-left-dark-1440.png");
  });
});

test.describe("word styles behaviour", () => {
  test.use(contextFor(WIDE, "dark"));

  test("#3343: bold and italic come from paragraph and character styles, and a style can turn bold off", async ({
    page,
  }) => {
    await show(page, ESSAY);
    const words = (text: string) => sheet(page).locator("p, h1, h2").filter({ hasText: text });
    await expect(words("forty square metres").locator("strong")).toHaveText("forty square metres");
    await expect(words("as far as anyone remembers").locator("em")).toHaveText(
      "as far as anyone remembers",
    );
    await expect(words("A season of counts").locator("em")).toHaveText(
      "A season of counts on the old field station",
    );
    await expect(words("A wall that stays damp").locator("em")).toHaveCount(1);
    await expect(words("What the counts show").locator("em")).toHaveCount(1);
    await expect(words("bold by its style").locator("strong")).toHaveCount(1);
    await expect(words("turns bold off").locator("strong")).toHaveCount(0);
  });

  test("#3343: each list level's number and text sit where its numbering puts them", async ({
    page,
  }) => {
    await show(page, LISTS);
    /** Where an item's number and text start, in points from the sheet's left margin. */
    const place = (text: string) =>
      sheet(page).evaluate((box, words) => {
        const point = box.getBoundingClientRect().width / 612;
        const margin = box.getBoundingClientRect().left + 72 * point;
        const item = [...box.querySelectorAll(".docx-item")].find((each) =>
          each.textContent?.startsWith(words),
        )!;
        const label = item.parentElement!.querySelector(":scope > .docx-label")!;
        const from = (element: Element) =>
          Math.round((element.getBoundingClientRect().left - margin) / point) || 0;
        return { number: from(label), text: from(item) };
      }, text);
    expect(await place("Clear the path")).toEqual({ number: 18, text: 36 });
    expect(await place("Cut back the bracken")).toEqual({ number: 54, text: 72 });
    expect(await place("Leave the rakes")).toEqual({ number: 81, text: 108 });
    // Its own indent over its level's.
    expect(await place("This item's own indent")).toEqual({ number: 36, text: 72 });
    // Bullets at the margin, their text a quarter inch in.
    expect(await place("Gloves and water")).toEqual({ number: 0, text: 18 });
  });

  test("#3343: each table draws the borders its file gives, and none where it gives none", async ({
    page,
  }) => {
    await show(page, TABLES);
    /** Each side's line of a table's cell, as drawn. */
    const sides = (table: number, row: number, cell: number) =>
      sheet(page)
        .getByRole("table")
        .nth(table)
        .locator("tr")
        .nth(row)
        .locator("td, th")
        .nth(cell)
        .evaluate((element) => {
          const style = getComputedStyle(element);
          return ["Top", "Right", "Bottom", "Left"].map((side) =>
            style.getPropertyValue(`border-${side.toLowerCase()}-style`),
          );
        });
    // The grid style: every side.
    expect(await sides(0, 1, 1)).toEqual(["solid", "solid", "solid", "solid"]);
    // A thick top, a line under the header, nothing at the sides or between body rows.
    expect(await sides(1, 0, 1)).toEqual(["solid", "none", "solid", "none"]);
    expect(await sides(1, 1, 1)).toEqual(["none", "none", "none", "none"]);
    expect(await sides(1, 3, 0)).toEqual(["none", "none", "solid", "none"]);
    // None at all.
    expect(await sides(2, 1, 1)).toEqual(["none", "none", "none", "none"]);
    // A double edge, dotted between rows, nothing between columns.
    expect(await sides(3, 0, 0)).toEqual(["double", "none", "dotted", "double"]);
    expect(await sides(3, 3, 2)).toEqual(["dotted", "double", "double", "none"]);
    // No border settings at all: none, as Word shows it.
    for (const [row, cell] of [
      [0, 0],
      [2, 1],
      [3, 2],
    ] as const)
      expect(await sides(4, row, cell)).toEqual(["none", "none", "none", "none"]);
  });
});

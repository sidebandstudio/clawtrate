// A table open in the reader, sorted by a column and filtered by text (work-pane.md, section 13;
// F-631): sorted by a number column, filtered with its count, No rows match, and a table shown
// only in part with its line, dark at 1440 and phone width and sorted in light; and what each rule
// keeps. The scenes are apps/desktop/src/fixture/bot-tables.ts and bot-kinds.ts, all made up.
import { test, type Page } from "@playwright/test";
import { TRAIL_LOG } from "../apps/desktop/src/fixture/bot-tables.ts";
import { readClipboardText } from "./clipboard-helpers.ts";
import {
  contextFor,
  expect,
  openFixture,
  OTTO_DISK,
  pictureOnly,
  settle,
  SIZES,
} from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.phone)!;

const open = (page: Page, scene = "artifact-table", theme: "dark" | "light" = "dark") =>
  openFixture(page, `scene=${scene}&${OTTO_DISK}&panel=closed`, theme);
const opener = (page: Page, name: string) =>
  page
    .getByTestId("bot-file")
    .filter({ has: page.getByText(name, { exact: true }) })
    .locator(".bot-file-open");
const reader = (page: Page) => page.getByTestId("artifact-reader");
const table = (page: Page) => reader(page).getByTestId("artifact-table");
const heading = (page: Page, name: string) =>
  table(page).getByRole("columnheader", { name, exact: true });
const filter = (page: Page) => reader(page).getByRole("textbox", { name: "Filter rows" });
const count = (page: Page) => reader(page).locator(".table-filter").getByRole("status");
/** The cells of `column` (counted from 0), top to bottom. */
const cells = (page: Page, column: number) =>
  table(page)
    .locator(`tbody tr td:nth-child(${column + 1})`)
    .allTextContents();

async function show(page: Page, name: string) {
  await opener(page, name).scrollIntoViewIfNeeded();
  await opener(page, name).click();
  await expect(reader(page)).toHaveAttribute("data-body", "table");
  await expect(table(page)).toBeVisible();
}

/** Nothing hovered or focused, and the frame drawn. */
async function still(page: Page) {
  await page.mouse.move(0, 0);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await settle(page);
}

for (const size of [WIDE, PHONE]) {
  test.describe(`table sort and filter ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("F-631: a table sorted by a number column matches its baseline", async ({ page }) => {
      await open(page);
      await show(page, "trail-log.csv");
      await heading(page, "climb_m").getByRole("button").click();
      await expect(heading(page, "climb_m")).toHaveAttribute("aria-sort", "ascending");
      expect((await cells(page, 3)).slice(0, 3)).toEqual(["-300", "-120", "-40"]);
      await still(page);
      await expect(page).toHaveScreenshot(`table-sorted-dark-${size.name}.png`);
    });

    test("F-631: rows filtered, with their count, match their baseline", async ({ page }) => {
      await open(page);
      await show(page, "trail-log.csv");
      await filter(page).fill("path");
      await expect(count(page)).toHaveText("3 of 12 rows");
      await still(page);
      await expect(page).toHaveScreenshot(`table-filtered-dark-${size.name}.png`);
    });

    test("F-631: No rows match matches its baseline", async ({ page }) => {
      await open(page);
      await show(page, "trail-log.csv");
      await filter(page).fill("glacier");
      await expect(count(page)).toHaveText("0 of 12 rows");
      await expect(reader(page).getByTestId("table-none")).toHaveText("No rows matchClear filter");
      await still(page);
      await expect(page).toHaveScreenshot(`table-none-dark-${size.name}.png`);
    });

    test("F-631: a table shown only in part, with its line, matches its baseline", async ({
      page,
    }) => {
      await open(page, "artifact-kinds");
      await show(page, "readings.csv");
      await expect(reader(page).getByTestId("artifact-cut")).toHaveText(
        "This preview shows the first 499 of 599 rows and 50 of 56 columns, the most it shows; Save and Copy give the whole file.",
      );
      await expect(count(page)).toHaveText("499 rows shown");
      await still(page);
      // The picture alone: 500 rows of 50 cells would be a text snapshot of 25,000 lines.
      await pictureOnly(page).toHaveScreenshot(`table-partial-dark-${size.name}.png`);
    });
  });
}

test.describe("table sort and filter light 1440", () => {
  test.use(contextFor(WIDE, "light"));

  test("F-631: a table sorted from high to low, in light, matches its baseline", async ({
    page,
  }) => {
    await open(page, "artifact-table", "light");
    await show(page, "trail-log.csv");
    const km = heading(page, "km").getByRole("button");
    await km.click();
    await km.click();
    await expect(heading(page, "km")).toHaveAttribute("aria-sort", "descending");
    expect((await cells(page, 2)).slice(0, 2)).toEqual(["24.2", "23.0"]);
    await still(page);
    await expect(page).toHaveScreenshot("table-sorted-light-1440.png");
  });
});

test.describe("table sort and filter behaviour", () => {
  test.use({ ...contextFor(WIDE, "dark"), permissions: ["clipboard-read", "clipboard-write"] });

  const fileOrder = TRAIL_LOG.trim()
    .split("\n")
    .slice(1)
    .map((line) => line.split(",")[0]);

  test("F-631: a heading's three presses sort low to high, high to low and back to the file's order, and aria-sort says each", async ({
    page,
  }) => {
    await open(page);
    await show(page, "trail-log.csv");
    const leg = heading(page, "leg");
    const button = leg.getByRole("button");
    await expect(leg).not.toHaveAttribute("aria-sort");
    expect(await cells(page, 0)).toEqual(fileOrder);
    await button.click();
    await expect(leg).toHaveAttribute("aria-sort", "ascending");
    // Text, digits inside it in number order: L2 before L10.
    expect(await cells(page, 0)).toEqual(Array.from({ length: 12 }, (_, n) => `L${n + 1}`));
    await expect(button.locator("svg")).toHaveCount(1);
    // By keyboard too.
    await button.focus();
    await page.keyboard.press("Enter");
    await expect(leg).toHaveAttribute("aria-sort", "descending");
    expect(await cells(page, 0)).toEqual(Array.from({ length: 12 }, (_, n) => `L${12 - n}`));
    await page.keyboard.press("Space");
    await expect(leg).not.toHaveAttribute("aria-sort");
    await expect(button.locator("svg")).toHaveCount(0);
    expect(await cells(page, 0)).toEqual(fileOrder);
    // Another heading takes the sort: only one column says it is sorted.
    await heading(page, "climb_m").getByRole("button").click();
    await button.click();
    await expect(table(page).locator("th[aria-sort]")).toHaveCount(1);
  });

  test("F-631: numbers sort as numbers, empty cells last both ways, and equal rows keep the file's order", async ({
    page,
  }) => {
    await open(page);
    await show(page, "trail-log.csv");
    const climb = heading(page, "climb_m").getByRole("button");
    await climb.click();
    expect(await cells(page, 3)).toEqual([
      "-300",
      "-120",
      "-40",
      "-35",
      "0",
      "10",
      "15",
      "30",
      "120",
      "160",
      "410",
      "",
    ]);
    await climb.click();
    expect(await cells(page, 3)).toEqual([
      "410",
      "160",
      "120",
      "30",
      "15",
      "10",
      "0",
      "-35",
      "-40",
      "-120",
      "-300",
      "",
    ]);
    // "path", "Path", "path": the same word, in the file's order.
    await heading(page, "surface").getByRole("button").click();
    const [legs, surfaces] = [await cells(page, 0), await cells(page, 4)];
    expect(legs.filter((_, at) => surfaces[at]!.toLowerCase() === "path")).toEqual([
      "L1",
      "L7",
      "L12",
    ]);
  });

  test("F-631: the filter keeps matching rows, letter case ignored, says its count, and Escape clears it", async ({
    page,
  }) => {
    await open(page);
    await show(page, "trail-log.csv");
    await expect(count(page)).toHaveText("12 rows");
    await filter(page).fill("LAKE");
    await expect(count(page)).toHaveText("2 of 12 rows");
    await expect(count(page)).toHaveAttribute("aria-live", "polite");
    expect(await cells(page, 0)).toEqual(["L1", "L12"]);
    // Nothing typed is a pattern.
    await filter(page).fill(".*");
    await expect(count(page)).toHaveText("0 of 12 rows");
    await filter(page).fill("LAKE");
    await page.keyboard.press("Escape");
    await expect(filter(page)).toHaveValue("");
    await expect(filter(page)).toBeFocused();
    await expect(count(page)).toHaveText("12 rows");
    // That Escape cleared the field only: the reader is still open.
    await expect(reader(page)).toBeVisible();
    // Sort and filter live with the open item: open again, it is as the file is.
    await filter(page).fill("mud");
    await heading(page, "km").getByRole("button").click();
    await reader(page).getByRole("button", { name: "Back to this task's files" }).click();
    await show(page, "trail-log.csv");
    await expect(filter(page)).toHaveValue("");
    await expect(table(page).locator("th[aria-sort]")).toHaveCount(0);
    expect(await cells(page, 0)).toEqual(fileOrder);
  });

  test("F-631: No rows match offers to clear the filter, which brings every row back", async ({
    page,
  }) => {
    await open(page);
    await show(page, "trail-log.csv");
    await filter(page).fill("glacier");
    await expect(table(page).locator("tbody tr")).toHaveCount(0);
    await expect(reader(page).getByTestId("table-none")).toContainText("No rows match");
    await reader(page).getByRole("button", { name: "Clear filter" }).click();
    await expect(filter(page)).toHaveValue("");
    await expect(filter(page)).toBeFocused();
    await expect(table(page).locator("tbody tr")).toHaveCount(12);
    await expect(reader(page).getByTestId("table-none")).toHaveCount(0);
  });

  test("F-631: a table shown only in part says so over it, and sorts and filters only that part", async ({
    page,
  }) => {
    await open(page, "artifact-kinds");
    await show(page, "readings.csv");
    const line = reader(page).getByTestId("artifact-cut");
    await expect(line).toContainText("the first 499 of 599 rows");
    // The line is over the field and the table, before either is used.
    const [lineBox, fieldBox] = [await line.boundingBox(), await filter(page).boundingBox()];
    expect(lineBox!.y).toBeLessThan(fieldBox!.y);
    await expect(count(page)).toHaveText("499 rows shown");
    await heading(page, "reading 1").getByRole("button").click();
    await expect(table(page).locator("tbody tr")).toHaveCount(499);
    await filter(page).fill("97");
    const shown = await table(page).locator("tbody tr").count();
    await expect(count(page)).toHaveText(`${shown} of 499 rows shown`);
  });

  test("F-631: Copy and Find give the file's own text, in its own order, while it is sorted and filtered", async ({
    page,
  }) => {
    await open(page);
    await show(page, "trail-log.csv");
    await heading(page, "km").getByRole("button").click();
    await filter(page).fill("rock");
    await expect(count(page)).toHaveText("2 of 12 rows");
    await reader(page).getByRole("button", { name: "Copy the text of trail-log.csv" }).click();
    expect(await readClipboardText(page)).toBe(TRAIL_LOG);
    // Source shows it as it came too.
    await reader(page).getByRole("tab", { name: "Source" }).click();
    await expect(reader(page).locator(".code-line").nth(2)).toContainText("L2,Fern gully");
    // Find, which the head offers on Source, searches the whole file, not the two rows filtered.
    await reader(page).getByRole("button", { name: "Find in this file" }).click();
    await reader(page).getByRole("textbox", { name: "Find in this file" }).fill("L1");
    const inFile = TRAIL_LOG.toLowerCase().split("l1").length - 1;
    expect(inFile).toBe(4);
    await expect(reader(page).locator(".find-count")).toHaveText(`1 of ${inFile}`);
  });

  test("F-631: a cell that looks like markup, a formula or an address is drawn as its text", async ({
    page,
  }) => {
    await open(page);
    await show(page, "trail-log.csv");
    await expect(
      table(page).getByRole("gridcell", { name: "<b>loose</b> at the end" }),
    ).toBeVisible();
    await expect(table(page).locator("tbody b")).toHaveCount(0);
    await expect(table(page).getByRole("gridcell", { name: "=SUM(C2:C6)" })).toBeVisible();
    await expect(
      table(page).getByRole("gridcell", { name: "https://maps.example/descent" }),
    ).toBeVisible();
    await expect(table(page).locator("a")).toHaveCount(0);
  });
});

// A range one column wide holding empty cells, copied from a table open in the reader (F-636):
// each empty cell pastes back as a row of its own, alone, first or last, and in the order shown.
// A column with no empty cell, and a range wider than one column, copy as before. What the page
// wrote is read apart from what the clipboard gives back, whose line breaks the system may change
// (Windows gives a line break back as CRLF); the clipboard's text is then read as tab-separated
// rows. The scene is apps/desktop/src/fixture/bot-tables.ts, all made up.
import { test, type Page } from "@playwright/test";
import { tableOf } from "../packages/ui/src/work/table.ts";
import { contextFor, expect, openFixture, OTTO_DISK, SIZES } from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const SURFACE = 4;
const NOTE = 5;

/** Every text the page wrote to the clipboard since the last copy began. */
type Written = { written: string[] };

const reader = (page: Page) => page.getByTestId("artifact-reader");
const cell = (page: Page, row: number, column: number) =>
  reader(page).locator(`[data-cell="${row}:${column}"]`);
const pill = (page: Page) => reader(page).getByTestId("table-selection");

/** The trail log open in the reader, with every text the page writes to the clipboard kept. */
async function open(page: Page) {
  await page.addInitScript(() => {
    (window as unknown as Written).written = [];
    const write = Clipboard.prototype.writeText;
    Clipboard.prototype.writeText = function (text) {
      (window as unknown as Written).written.push(text);
      return write.call(this, text);
    };
  });
  await openFixture(page, `scene=artifact-table&${OTTO_DISK}&panel=closed`);
  const opener = page
    .getByTestId("bot-file")
    .filter({ has: page.getByText("trail-log.csv", { exact: true }) })
    .locator(".bot-file-open");
  await opener.scrollIntoViewIfNeeded();
  await opener.click();
  await expect(reader(page).getByRole("grid")).toBeVisible();
}

/**
 * Copy the cells from `from` to `to` (a press, then Shift with a press) with Copy cells, or the
 * one cell `from` with Ctrl+C, over a sentinel; what the page wrote, and what the clipboard then
 * gives back.
 */
async function copy(page: Page, from: [number, number], to?: [number, number]) {
  await page.evaluate(async () => {
    await navigator.clipboard.writeText("sentinel");
    (window as unknown as Written).written = [];
  });
  if (to) {
    await cell(page, ...from).click();
    await cell(page, ...to).click({ modifiers: ["Shift"] });
    await pill(page).getByRole("button", { name: "Copy cells" }).click();
  } else {
    await cell(page, ...from).click();
    await page.keyboard.press("ControlOrMeta+C");
  }
  const clipboard = () => page.evaluate(() => navigator.clipboard.readText());
  await expect.poll(clipboard).not.toBe("sentinel");
  const written = await page.evaluate(() => (window as unknown as Written).written);
  expect(written).toHaveLength(1);
  return { wrote: written[0]!, clipboard: await clipboard() };
}

test.describe("table copy of a column with empty cells", () => {
  test.use({ ...contextFor(WIDE, "dark"), permissions: ["clipboard-read", "clipboard-write"] });

  test('F-636: an empty cell in one column, alone, first or last, is copied as "" and pastes back as its own row', async ({
    page,
  }) => {
    await open(page);
    // L10's note is empty, between L2's and L3's.
    const alone = await copy(page, [2, NOTE]);
    expect(alone.wrote).toBe('""');
    // One cell has no line break, so the clipboard gives it back as written.
    expect(alone.clipboard).toBe('""');
    expect(tableOf(alone.clipboard, "\t").rows).toEqual([[""]]);

    const first = await copy(page, [2, NOTE], [3, NOTE]);
    expect(first.wrote).toBe('""\nBest view');
    // The system may give the line break between rows back as CRLF; nothing else may differ.
    expect(first.clipboard.replaceAll("\r\n", "\n")).toBe(first.wrote);
    expect(tableOf(first.clipboard, "\t").rows).toEqual([[""], ["Best view"]]);

    const last = await copy(page, [1, NOTE], [2, NOTE]);
    expect(last.wrote).toBe('Muddy after rain\n""');
    expect(last.clipboard.replaceAll("\r\n", "\n")).toBe(last.wrote);
    expect(tableOf(last.clipboard, "\t").rows).toEqual([["Muddy after rain"], [""]]);
  });

  test("F-636: sorted, a column's empty cell is copied last, in the order shown", async ({
    page,
  }) => {
    await open(page);
    const climb = reader(page).getByRole("columnheader", { name: "climb_m", exact: true });
    await climb.getByRole("button").click();
    await climb.getByRole("button").click();
    const sorted = await copy(page, [9, 3], [11, 3]);
    expect(sorted.wrote).toBe('-120\n-300\n""');
    expect(sorted.clipboard.replaceAll("\r\n", "\n")).toBe(sorted.wrote);
    expect(tableOf(sorted.clipboard, "\t").rows).toEqual([["-120"], ["-300"], [""]]);
  });

  test("F-636: a column with no empty cell, and empty cells in a range two columns wide, copy as before", async ({
    page,
  }) => {
    await open(page);
    const column = await copy(page, [3, NOTE], [4, NOTE]);
    expect(column.wrote).toBe("Best view\n<b>loose</b> at the end");
    expect(column.clipboard.replaceAll("\r\n", "\n")).toBe(column.wrote);
    expect(tableOf(column.clipboard, "\t").rows).toEqual([
      ["Best view"],
      ["<b>loose</b> at the end"],
    ]);

    const wide = await copy(page, [2, SURFACE], [3, NOTE]);
    expect(wide.wrote).toBe("road\t\nrock\tBest view");
    expect(wide.clipboard.replaceAll("\r\n", "\n")).toBe(wide.wrote);
    expect(tableOf(wide.clipboard, "\t").rows).toEqual([
      ["road", ""],
      ["rock", "Best view"],
    ]);
  });
});

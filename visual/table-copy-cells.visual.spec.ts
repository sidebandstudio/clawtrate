// A range of cells in a table open in the reader, selected and copied, and the table copied as CSV
// or as a Markdown table (work-pane.md, section 13; F-636); and the fade at a side the table can
// still be scrolled toward. A range with Copy cells and the Copy table choices, dark at 1440 and
// phone width and the range in light; and what each rule keeps. On a connection that can send, a
// range is also quoted above the message field ("Ask about this", #1370): the action, the chip and
// the sent message dark at 1440 and phone width, and its place when filtered, sorted or in a
// sheet. The scenes are apps/desktop/src/fixture/bot-tables.ts, bot-kinds.ts and the
// spreadsheets of packages/ui/test/xlsx-fixtures.ts, all made up.
import { test, type Page } from "@playwright/test";
import { KINDS_TABLE } from "../apps/desktop/src/fixture/bot-kinds.ts";
import { TRAIL_LOG } from "../apps/desktop/src/fixture/bot-tables.ts";
import { tableOf } from "../packages/ui/src/work/table.ts";
import { contextFor, expect, openFixture, OTTO_DISK, settle, SIZES } from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.phone)!;

const open = (page: Page, scene = "artifact-table", theme: "dark" | "light" = "dark") =>
  openFixture(page, `scene=${scene}&${OTTO_DISK}&panel=closed`, theme);
/** The same scene on a connection that can send: the reader offers "Ask about this". */
const openWriting = (page: Page, scene = "artifact-table") =>
  openFixture(page, `scene=${scene}&${OTTO_DISK}&panel=closed&access=write`, "dark");
const opener = (page: Page, name: string) =>
  page
    .getByTestId("bot-file")
    .filter({ has: page.getByText(name, { exact: true }) })
    .locator(".bot-file-open");
const reader = (page: Page) => page.getByTestId("artifact-reader");
const grid = (page: Page) => reader(page).getByRole("grid");
const scroller = (page: Page) => reader(page).getByTestId("artifact-table");
const frame = (page: Page) => reader(page).locator(".table-grid");
const cell = (page: Page, row: number, column: number) =>
  reader(page).locator(`[data-cell="${row}:${column}"]`);
const heading = (page: Page, name: string) =>
  grid(page).getByRole("columnheader", { name, exact: true });
const selected = (page: Page) => grid(page).locator('[aria-selected="true"]');
const pill = (page: Page) => reader(page).getByTestId("table-selection");
const said = (page: Page) => reader(page).locator(".table-reader > .visually-hidden");
const copyTable = (page: Page) => reader(page).getByRole("button", { name: "Copy table" });
const filter = (page: Page) => reader(page).getByRole("textbox", { name: "Filter rows" });
const clipboard = (page: Page) => page.evaluate(() => navigator.clipboard.readText());
const ask = (page: Page) => pill(page).getByRole("button", { name: "Ask about this" });
const chips = (page: Page) => page.getByTestId("quote-chip");
const field = (page: Page) => page.getByTestId("composer-input");

async function show(page: Page, name: string) {
  await opener(page, name).scrollIntoViewIfNeeded();
  await opener(page, name).click();
  await expect(reader(page)).toHaveAttribute("data-body", "table");
  await expect(grid(page)).toBeVisible();
}

/** Press on one cell and let go on another, passing over the cells between. */
async function drag(page: Page, from: [number, number], to: [number, number]) {
  const a = (await cell(page, ...from).boundingBox())!;
  const b = (await cell(page, ...to).boundingBox())!;
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 6 });
  await page.mouse.up();
}

/** The places of the selected cells, "row:column". */
const places = (page: Page) =>
  selected(page).evaluateAll((cells) => cells.map((each) => each.getAttribute("data-cell")));

/** Nothing hovered, and the frame drawn; focus is kept, so a range keeps its look. */
async function still(page: Page) {
  await page.mouse.move(0, 0);
  await settle(page);
}

const fileRows = tableOf(TRAIL_LOG, ",").rows.slice(1);

for (const size of [WIDE, PHONE]) {
  test.describe(`table copy cells ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("F-636: a range selected, with Copy cells and its size, matches its baseline", async ({
      page,
    }) => {
      await open(page);
      await show(page, "trail-log.csv");
      await drag(page, [1, 1], [3, 2]);
      await expect(selected(page)).toHaveCount(6);
      await expect(pill(page)).toContainText("3 rows, 2 columns");
      await still(page);
      await expect(page).toHaveScreenshot(`table-range-dark-${size.name}.png`);
    });

    test("F-636: the Copy table choices, open, match their baseline", async ({ page }) => {
      await open(page);
      await show(page, "trail-log.csv");
      await filter(page).fill("path");
      await copyTable(page).click();
      await expect(page.getByRole("menuitem", { name: /Copy as Markdown table/ })).toBeVisible();
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`table-copy-menu-dark-${size.name}.png`);
    });
  });
}

for (const size of [WIDE, PHONE]) {
  test.describe(`ask about cells ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("#1370, F-636: cells selected with Ask about this, the chip and the sent message match their baselines", async ({
      page,
    }) => {
      await openWriting(page);
      await show(page, "trail-log.csv");
      // A formula and markup among them: both go as the text they are. A press and a Shift-press,
      // which bring each cell into view at phone width too.
      await cell(page, 3, 4).click();
      await cell(page, 5, 5).click({ modifiers: ["Shift"] });
      await expect(pill(page)).toContainText("3 rows, 2 columns");
      await expect(ask(page)).toBeVisible();
      // At phone width the row wraps under the table: the reader scrolls to it.
      await ask(page).scrollIntoViewIfNeeded();
      await still(page);
      await expect(page).toHaveScreenshot(`table-ask-action-dark-${size.name}.png`);

      await ask(page).click();
      await expect(chips(page)).toHaveCount(1);
      await expect(chips(page).first()).toContainText(
        "trail-log.csvrows 5–7surface note rock Best view scree <b>loose</b>…",
      );
      await expect(chips(page).first().getByRole("button")).toHaveAccessibleName(
        "Remove the quote from trail-log.csv",
      );
      // The range is quoted and gone; the field has focus.
      await expect(selected(page)).toHaveCount(0);
      await expect(field(page)).toBeFocused();
      await still(page);
      await expect(page).toHaveScreenshot(`table-ask-chip-dark-${size.name}.png`);

      await field(page).fill("Why is the summit a formula?");
      await page.keyboard.press("Enter");
      await expect(chips(page)).toHaveCount(0);
      const sent = page.getByTestId("outgoing").last();
      await expect(sent.locator(".sent-quote-from")).toHaveText("trail-log.csv · rows 5–7");
      await expect(sent.locator(".sent-quote-text")).toHaveText(
        "surface\tnote\nrock\tBest view\nscree\t<b>loose</b> at the end\nrock\t=SUM(C2:C6)",
      );
      await expect(sent.locator(".sent-quote-text b, .sent-quote-text a")).toHaveCount(0);
      await expect(sent.locator(".bubble")).toHaveText("Why is the summit a formula?");
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      await sent.scrollIntoViewIfNeeded();
      await still(page);
      await expect(page).toHaveScreenshot(`table-ask-sent-dark-${size.name}.png`);
    });
  });
}

test.describe("table copy cells light 1440", () => {
  test.use(contextFor(WIDE, "light"));

  test("F-636: a range selected, in light, matches its baseline", async ({ page }) => {
    await open(page, "artifact-table", "light");
    await show(page, "trail-log.csv");
    await drag(page, [1, 1], [3, 2]);
    await expect(pill(page)).toContainText("3 rows, 2 columns");
    await still(page);
    await expect(page).toHaveScreenshot("table-range-light-1440.png");
  });
});

test.describe("table copy cells behaviour", () => {
  test.use({ ...contextFor(WIDE, "dark"), permissions: ["clipboard-read", "clipboard-write"] });

  test("F-636: the table is a grid with one tab stop, its cells selectable, and the size of a range is said", async ({
    page,
  }) => {
    await open(page);
    await show(page, "trail-log.csv");
    await expect(grid(page)).toHaveAttribute("aria-multiselectable", "true");
    await expect(grid(page).getByRole("gridcell")).toHaveCount(12 * 6);
    await expect(grid(page).locator('[tabindex="0"]')).toHaveCount(1);
    // Tab from Copy table reaches the grid once, at its first heading.
    await copyTable(page).focus();
    await page.keyboard.press("Tab");
    await expect(heading(page, "leg").getByRole("button")).toBeFocused();
    // Arrow keys move between cells, the heading row included.
    await page.keyboard.press("ArrowDown");
    await expect(cell(page, 0, 0)).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await expect(cell(page, 0, 1)).toBeFocused();
    await page.keyboard.press("End");
    await expect(cell(page, 0, 5)).toBeFocused();
    await page.keyboard.press("Home");
    await page.keyboard.press("ArrowUp");
    await expect(heading(page, "leg").getByRole("button")).toBeFocused();
    await expect(grid(page).locator('[tabindex="0"]')).toHaveCount(1);
    await expect(selected(page)).toHaveCount(0);
    // A range is said by its size.
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Shift+ArrowDown");
    await expect(said(page)).toHaveText("2 rows, 1 column selected");
    await expect(said(page)).toHaveAttribute("aria-live", "polite");
  });

  test("F-636: a press and a drag select the rectangle between two cells", async ({ page }) => {
    await open(page);
    await show(page, "trail-log.csv");
    await drag(page, [4, 3], [2, 1]);
    expect((await places(page)).sort()).toEqual(
      ["2:1", "2:2", "2:3", "3:1", "3:2", "3:3", "4:1", "4:2", "4:3"].sort(),
    );
    await expect(pill(page)).toContainText("3 rows, 3 columns");
    await expect(said(page)).toHaveText("3 rows, 3 columns selected");
    // No text was selected by the drag: the range is the selection.
    expect(await page.evaluate(() => getSelection()?.toString() ?? "")).toBe("");
  });

  test("F-636: Shift and a press, and Shift and an arrow, extend a range from its first cell", async ({
    page,
  }) => {
    await open(page);
    await show(page, "trail-log.csv");
    await cell(page, 1, 0).click();
    await expect(pill(page)).toContainText("1 row, 1 column");
    await cell(page, 3, 2).click({ modifiers: ["Shift"] });
    await expect(selected(page)).toHaveCount(9);
    await page.keyboard.press("Shift+ArrowRight");
    await expect(pill(page)).toContainText("3 rows, 4 columns");
    await page.keyboard.press("Shift+ArrowUp");
    await expect(pill(page)).toContainText("2 rows, 4 columns");
    expect(await places(page)).toContain("1:0");
    expect(await places(page)).toContain("2:3");
    await expect(cell(page, 2, 3)).toBeFocused();
  });

  test("F-636: Cmd or Ctrl+A in the table selects every row shown; Escape and a press outside clear it", async ({
    page,
  }) => {
    await open(page);
    await show(page, "trail-log.csv");
    await filter(page).fill("mud");
    await cell(page, 0, 0).click();
    await page.keyboard.press("ControlOrMeta+A");
    await expect(selected(page)).toHaveCount(2 * 6);
    await expect(pill(page)).toContainText("2 rows, 6 columns");
    await page.keyboard.press("Escape");
    await expect(selected(page)).toHaveCount(0);
    await expect(pill(page)).toHaveCount(0);
    // That Escape cleared the range only: the reader is still open.
    await expect(reader(page)).toBeVisible();
    await page.keyboard.press("ControlOrMeta+A");
    await expect(selected(page)).toHaveCount(12);
    await filter(page).click();
    await expect(selected(page)).toHaveCount(0);
  });

  test("F-636: Escape on Copy cells clears the range with focus back on its cell, and the next Escape is the reader's, beside the conversation and in the whole window", async ({
    page,
  }) => {
    const copyCells = () => pill(page).getByRole("button", { name: "Copy cells" });
    const focusShows = () => cell(page, 1, 1).evaluate((each) => each.matches(":focus-visible"));
    for (const whole of [false, true]) {
      await open(page);
      await show(page, "trail-log.csv");
      if (whole) {
        await reader(page).getByRole("button", { name: "Show in the whole window" }).click();
        await expect(page.locator(".shell")).toHaveAttribute("data-wide", "true");
      }
      await drag(page, [1, 1], [3, 2]);
      await expect(cell(page, 1, 1)).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(copyCells()).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(selected(page)).toHaveCount(0);
      await expect(pill(page)).toHaveCount(0);
      await expect(cell(page, 1, 1)).toBeFocused();
      expect(await focusShows()).toBe(true);
      await expect(grid(page).locator('[tabindex="0"]')).toHaveCount(1);
      await expect(reader(page)).toBeVisible();
      if (whole) await expect(page.locator(".shell")).toHaveAttribute("data-wide", "true");
      // Nothing left to clear: the reader's Escape, the window given back first, else Back.
      await page.keyboard.press("Escape");
      if (whole) {
        await expect(page.locator(".shell")).not.toHaveAttribute("data-wide", "true");
        await expect(reader(page)).toBeVisible();
      } else {
        await expect(reader(page)).toHaveCount(0);
      }
    }
  });

  test("F-636: Cmd or Ctrl+C in the table copies only a range, and outside the table the copy is the page's own", async ({
    page,
  }) => {
    await open(page);
    await show(page, "trail-log.csv");
    // Every row's leg holds an L, so the filter keeps them all, in the file's order.
    await filter(page).fill("L");
    await drag(page, [1, 1], [3, 2]);
    await page.evaluate(() => navigator.clipboard.writeText("sentinel"));
    await page.keyboard.press("Tab");
    await page.keyboard.press("Escape");
    await expect(cell(page, 1, 1)).toBeFocused();
    await page.keyboard.press("ControlOrMeta+C");
    expect(await clipboard(page)).toBe("sentinel");
    await page.keyboard.press("Shift+ArrowDown");
    await page.keyboard.press("ControlOrMeta+C");
    // Windows' clipboard gives the line breaks back as CRLF.
    expect((await clipboard(page)).replace(/\r\n/g, "\n")).toBe(
      `${fileRows[1]![1]}\n${fileRows[2]![1]}`,
    );
    // With the range still selected, the filter's own text copies as the browser copies it.
    await filter(page).focus();
    await page.keyboard.press("ControlOrMeta+A");
    await page.keyboard.press("ControlOrMeta+C");
    expect(await clipboard(page)).toBe("L");
    await expect(pill(page)).toContainText("2 rows, 1 column");
  });

  test("F-636: a heading press sorts and selects nothing, and a range does not outlive a new order", async ({
    page,
  }) => {
    await open(page);
    await show(page, "trail-log.csv");
    await drag(page, [0, 0], [1, 1]);
    await expect(selected(page)).toHaveCount(4);
    await heading(page, "km").getByRole("button").click();
    await expect(heading(page, "km")).toHaveAttribute("aria-sort", "ascending");
    await expect(selected(page)).toHaveCount(0);
    await expect(pill(page)).toHaveCount(0);
  });

  test("F-636: Copy cells and Cmd or Ctrl+C give the range as tab-separated text, in the order shown and with the rows left", async ({
    page,
  }) => {
    await open(page);
    await show(page, "trail-log.csv");
    await heading(page, "climb_m").getByRole("button").click();
    await drag(page, [0, 0], [2, 3]);
    await pill(page).getByRole("button", { name: "Copy cells" }).click();
    expect(await clipboard(page)).toBe(
      ["L7\tLong descent\t13.8\t-300", "L6\tScree\t9.0\t-120", "L8\tCreek\t16.1\t-40"].join("\n"),
    );
    await expect(said(page)).toHaveText("Copied 3 rows, 4 columns");
    // Filtered: only the rows left, every column, by the keys.
    await filter(page).fill("lake");
    await cell(page, 0, 0).click();
    await page.keyboard.press("ControlOrMeta+A");
    await page.keyboard.press("ControlOrMeta+C");
    const lake = fileRows.filter((row) => row[1] === "Lake car park");
    expect(await clipboard(page)).toBe(lake.map((row) => row.join("\t")).join("\n"));
  });

  test("F-636: a cell with a line break and a quote pastes back into the same cell; a formula is copied as it stands", async ({
    page,
  }) => {
    await open(page, "artifact-kinds");
    await show(page, "loop-stops.csv");
    await drag(page, [1, 3], [2, 3]);
    await page.keyboard.press("ControlOrMeta+C");
    const copied = await clipboard(page);
    // The system's clipboard may write the line break inside the cell as a bare line feed.
    expect(copied.replace(/\r\n/g, "\n")).toBe(
      '"Muddy after rain;\nboots advised"\n"Best view, ""windy"""',
    );
    expect(
      tableOf(copied, "\t").rows.map((row) => row.map((each) => each.replace(/\r\n/g, "\n"))),
    ).toEqual([["Muddy after rain;\nboots advised"], ['Best view, "windy"']]);
    expect(KINDS_TABLE).toContain("Muddy after rain;\r\nboots advised");
    await open(page);
    await show(page, "trail-log.csv");
    await cell(page, 5, 5).click();
    await page.keyboard.press("ControlOrMeta+C");
    expect(await clipboard(page)).toBe("=SUM(C2:C6)");
  });

  test("F-636: Copy table gives the file as CSV, as it is, and the rows shown as a Markdown table", async ({
    page,
  }) => {
    await open(page);
    await show(page, "trail-log.csv");
    await heading(page, "km").getByRole("button").click();
    await heading(page, "km").getByRole("button").click();
    await filter(page).fill("rock");
    await copyTable(page).click();
    const csv = page.getByRole("menuitem", { name: /Copy as CSV/ });
    await expect(csv).toContainText("The file as it is");
    await csv.click();
    expect(await clipboard(page)).toBe(TRAIL_LOG);
    await expect(said(page)).toHaveText("Copied as CSV");
    await copyTable(page).click();
    const markdown = page.getByRole("menuitem", { name: /Copy as Markdown table/ });
    await expect(markdown).toContainText("The rows shown");
    await markdown.click();
    expect((await clipboard(page)).split("\n")).toEqual([
      "| leg | stop | km | climb_m | surface | note |",
      "| --- | --- | --- | --- | --- | --- |",
      "| L5 | Summit | 8.2 | 160 | rock | =SUM(C2:C6) |",
      "| L3 | Ridge top | 6.0 | 410 | rock | Best view |",
    ]);
    await expect(said(page)).toHaveText("Copied as Markdown table");
    // The file in its own order, unfiltered: the choices say nothing more.
    await filter(page).fill("");
    await heading(page, "km").getByRole("button").click();
    await copyTable(page).click();
    await expect(page.getByRole("menuitem", { name: "Copy as CSV", exact: true })).toBeVisible();
  });

  test("F-636: a table shown in part selects and copies only the part, and says so", async ({
    page,
  }) => {
    await open(page, "artifact-kinds");
    await show(page, "readings.csv");
    await cell(page, 0, 0).click();
    await page.keyboard.press("ControlOrMeta+A");
    await expect(pill(page)).toContainText("499 rows, 50 columns in the part shown");
    await page.keyboard.press("ControlOrMeta+C");
    const lines = (await clipboard(page)).split("\n");
    expect(lines).toHaveLength(499);
    expect(lines[0]!.split("\t")).toHaveLength(50);
  });

  test("F-636: a side the table can still be scrolled toward fades; none where it fits, and a cell reached by keyboard stays clear of it", async ({
    page,
  }) => {
    const fades = async () => ({
      left: await frame(page).evaluate((box) => getComputedStyle(box, "::before").opacity),
      right: await frame(page).evaluate((box) => getComputedStyle(box, "::after").opacity),
    });
    await open(page, "artifact-kinds");
    await show(page, "readings.csv");
    await expect.poll(fades).toEqual({ left: "0", right: "1" });
    await scroller(page).evaluate((box) => box.scrollTo({ left: 200 }));
    await expect.poll(fades).toEqual({ left: "1", right: "1" });
    await scroller(page).evaluate((box) => box.scrollTo({ left: box.scrollWidth }));
    await expect.poll(fades).toEqual({ left: "1", right: "0" });
    // A cell reached by keyboard is scrolled clear of the fade.
    await scroller(page).evaluate((box) => box.scrollTo({ left: 0 }));
    await cell(page, 0, 0).click();
    for (let step = 0; step < 4; step += 1) await page.keyboard.press("ArrowRight");
    await expect(cell(page, 0, 4)).toBeFocused();
    const [box, focused] = [await frame(page).boundingBox(), await cell(page, 0, 4).boundingBox()];
    expect(focused!.x + focused!.width).toBeLessThanOrEqual(box!.x + box!.width - 64);
    // A table that fits has no fade.
    await open(page);
    await show(page, "trail-log.csv");
    await reader(page).getByTestId("artifact-wide").click();
    const fits = await scroller(page).evaluate((box) => box.scrollWidth <= box.clientWidth);
    expect(fits).toBe(true);
    await expect.poll(fades).toEqual({ left: "0", right: "0" });
  });

  test("F-636: the range's row has its own place under the table, in view, and Copy table opens clear of the cells", async ({
    page,
  }) => {
    await open(page, "artifact-kinds");
    await show(page, "readings.csv");
    await drag(page, [1, 1], [3, 2]);
    const [table, bar] = [await scroller(page).boundingBox(), await pill(page).boundingBox()];
    expect(bar!.y).toBeGreaterThanOrEqual(table!.y + table!.height);
    expect(bar!.y + bar!.height).toBeLessThanOrEqual(page.viewportSize()!.height);
    await copyTable(page).click();
    const menu = await page.getByRole("menu", { name: "Copy table" }).boundingBox();
    expect(menu!.y + menu!.height).toBeLessThanOrEqual(table!.y);
  });
});

// Escape held down: its first keydown clears the range, the repeats that follow on the cell go no
// further, and only a fresh press once it is let go is the reader's: Back, the window given back,
// or the phone's drawer closed.
const HELD = [
  { place: "on Copy cells beside the conversation", size: WIDE, whole: false, bar: true },
  { place: "on Copy cells in the whole window", size: WIDE, whole: true, bar: true },
  { place: "on Copy cells in the phone drawer", size: PHONE, whole: false, bar: true },
  { place: "in the table beside the conversation", size: WIDE, whole: false, bar: false },
];

for (const { place, size, whole, bar } of HELD) {
  test.describe(`table copy cells Escape held ${place}`, () => {
    test.use(contextFor(size, "dark"));

    test(`F-636: Escape held ${place} only clears the range, and the reader's Escape waits for a fresh press`, async ({
      page,
    }) => {
      await open(page);
      await show(page, "trail-log.csv");
      if (whole) {
        await reader(page).getByRole("button", { name: "Show in the whole window" }).click();
        await expect(page.locator(".shell")).toHaveAttribute("data-wide", "true");
      }
      await drag(page, [1, 1], [3, 2]);
      await expect(cell(page, 1, 1)).toBeFocused();
      if (bar) {
        await page.keyboard.press("Tab");
        await expect(pill(page).getByRole("button", { name: "Copy cells" })).toBeFocused();
      }
      // Each Escape keydown the page gets: a press or a repeat, and where it lands.
      await page.evaluate(() => {
        const seen: string[] = [];
        Object.assign(window, { escapes: seen });
        window.addEventListener(
          "keydown",
          (event) => {
            if (event.key !== "Escape") return;
            const at = event.target as HTMLElement;
            const where = at.dataset.cell ?? (at === document.body ? "body" : at.textContent);
            seen.push(`${event.repeat ? "repeat" : "press"} ${where}`);
          },
          true,
        );
      });
      const escapes = () =>
        page.evaluate(() => (window as unknown as { escapes: string[] }).escapes);
      const focusShows = () => cell(page, 1, 1).evaluate((each) => each.matches(":focus-visible"));
      const cleared = async () => {
        await expect(selected(page)).toHaveCount(0);
        await expect(pill(page)).toHaveCount(0);
        await expect(cell(page, 1, 1)).toBeFocused();
        expect(await focusShows()).toBe(true);
        await expect(grid(page).locator('[tabindex="0"]')).toHaveCount(1);
        await expect(reader(page)).toBeVisible();
        await expect(page.locator(".shell")).toHaveAttribute("data-panel", "open");
        if (whole) await expect(page.locator(".shell")).toHaveAttribute("data-wide", "true");
      };
      // One press held: Playwright sends each later keydown of a key still down as a repeat.
      for (let each = 0; each < 4; each += 1) await page.keyboard.down("Escape");
      expect(await escapes()).toEqual([
        `press ${bar ? "Copy cells" : "1:1"}`,
        "repeat 1:1",
        "repeat 1:1",
        "repeat 1:1",
      ]);
      await settle(page);
      await cleared();
      await page.keyboard.up("Escape");
      await settle(page);
      await cleared();
      // A fresh press, with nothing left to clear, is the reader's.
      await page.keyboard.press("Escape");
      if (whole) {
        await expect(page.locator(".shell")).not.toHaveAttribute("data-wide", "true");
        await expect(reader(page)).toBeVisible();
      } else if (size.phone) {
        await expect(page.locator(".shell")).toHaveAttribute("data-panel", "closed");
      } else {
        await expect(reader(page)).toHaveCount(0);
        await expect(page.locator(".shell")).toHaveAttribute("data-panel", "open");
      }
    });
  });
}

test.describe("ask about cells behaviour", () => {
  test.use(contextFor(WIDE, "dark"));

  test("#1370, F-636: a range selected by keyboard is quoted with Cmd or Ctrl+L, and nothing is pasted", async ({
    page,
  }) => {
    await openWriting(page);
    await show(page, "trail-log.csv");
    await copyTable(page).focus();
    await page.keyboard.press("Tab");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("Shift+ArrowDown");
    await page.keyboard.press("Shift+ArrowRight");
    await expect(said(page)).toHaveText("2 rows, 2 columns selected");
    await page.keyboard.press("ControlOrMeta+l");
    await expect(chips(page)).toHaveCount(1);
    await expect(chips(page).first()).toContainText(
      "trail-log.csvrows 2–3stop km Lake car park 0 Fern gully 3.1",
    );
    // The window's Cmd or Ctrl+L, which pastes selected text into the field, did nothing more.
    await expect(field(page)).toHaveValue("");
    // Quoted, the range is cleared.
    await expect(selected(page)).toHaveCount(0);
  });

  test("#1370, F-636: filtered or sorted, a range says how many rows, as shown, never the file's rows", async ({
    page,
  }) => {
    await openWriting(page);
    await show(page, "trail-log.csv");
    // "rock" keeps the file's rows 5 and 7; shown, they are the first two.
    await filter(page).fill("rock");
    await drag(page, [0, 1], [1, 2]);
    await ask(page).click();
    await expect(chips(page).nth(0)).toContainText(
      "trail-log.csv2 rows as shown, filteredstop km Ridge top 6.0 Summit 8.2",
    );
    await filter(page).fill("");
    await heading(page, "km").getByRole("button").click();
    await heading(page, "km").getByRole("button").click();
    await drag(page, [0, 1], [0, 2]);
    await ask(page).click();
    await expect(chips(page).nth(1)).toContainText(
      "trail-log.csv1 row as shown, sortedstop km Lake car park 24.2",
    );
    // Neither names a row of the file.
    await expect(chips(page).nth(0)).not.toContainText(/\brows? \d/);
    await expect(chips(page).nth(1)).not.toContainText(/\brows? \d/);
  });

  test("#1370, F-636: a sheet's range names its sheet and counts its rows", async ({ page }) => {
    await openWriting(page, "artifact-sheet");
    await opener(page, "trail-budget.xlsx").scrollIntoViewIfNeeded();
    await opener(page, "trail-budget.xlsx").click();
    await expect(reader(page)).toHaveAttribute("data-body", "xlsx");
    await reader(page).getByRole("tab", { name: "Hours" }).click();
    await drag(page, [0, 1], [1, 3]);
    await ask(page).click();
    await expect(chips(page).first()).toContainText(
      "trail-budget.xlsxsheet Hours, 2 rowsCrew Start Hours North",
    );
  });

  test("#1370, F-636: at the bound the range stays and the row says why; read-only, nothing is offered", async ({
    page,
  }) => {
    await openWriting(page);
    await show(page, "trail-log.csv");
    for (let row = 0; row < 5; row += 1) {
      await cell(page, row, 1).click();
      await ask(page).click();
    }
    await expect(chips(page)).toHaveCount(5);
    await cell(page, 6, 1).click();
    await ask(page).click();
    await expect(chips(page)).toHaveCount(5);
    await expect(pill(page)).toContainText(
      "One message can quote 5 passages. Send it, or remove one, to quote more.",
    );
    await expect(selected(page)).toHaveCount(1);
    // A new range takes the sentence away.
    await cell(page, 7, 1).click();
    await expect(pill(page)).not.toContainText("One message can quote");

    // Where the connection only reads there is no message field, and no action.
    await open(page);
    await show(page, "trail-log.csv");
    await cell(page, 1, 1).click();
    await expect(pill(page)).toContainText("1 row, 1 column");
    await expect(ask(page)).toHaveCount(0);
    await page.keyboard.press("ControlOrMeta+l");
    await expect(selected(page)).toHaveCount(1);
  });
});

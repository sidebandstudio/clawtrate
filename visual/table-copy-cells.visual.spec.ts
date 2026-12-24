// A range of cells in a table open in the reader, selected and copied, and the table copied as CSV
// or as a Markdown table (work-pane.md, section 13; F-636); and the fade at a side the table can
// still be scrolled toward. A range with Copy cells and the Copy table choices, dark at 1440 and
// phone width and the range in light; and what each rule keeps. On a connection that can send, a
// range is also quoted above the message field ("Ask about this", #1370): the action, the chip and
// the sent message dark at 1440 and phone width, and its place when filtered, sorted or in a
// sheet. At phone width and 320 the table's own Copy, named, shares the filter's bar; the range's
// bar is held in view, clear of the range's last row; and two chips from one file are told apart
// by their rows (#1593). The scenes are apps/desktop/src/fixture/bot-tables.ts, bot-kinds.ts and the
// spreadsheets of packages/ui/test/xlsx-fixtures.ts, all made up.
import { test, type Locator, type Page } from "@playwright/test";
import { KINDS_TABLE } from "../apps/desktop/src/fixture/bot-kinds.ts";
import { TRAIL_LOG, WATER_LOG } from "../apps/desktop/src/fixture/bot-tables.ts";
import { tableOf } from "../packages/ui/src/work/table.ts";
import type { BridgeCommand, ClawtrateBridge } from "../packages/core/src/bridge.ts";
import { contextFor, expect, openFixture, OTTO_DISK, settle, SIZES } from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.phone)!;
const NARROW = { name: "320", width: 320, height: 568, phone: true };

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

/**
 * The tenth heading brought in at the right edge, then taken out at the left, a little at a time: at
 * each place, the words an edge cuts and those left out, each with its heading's, the headings
 * wholly in view, and whether the words are marked by the same highlight as at the place before.
 * Where a word is cut is up to the font, so no place is named.
 */
async function pastTheEdges(page: Page) {
  return scroller(page).evaluate(async (box) => {
    const registry = (CSS as unknown as { highlights: Map<string, Set<Range>> }).highlights;
    // The browser tells of a scroll in a later frame, now and then not in the next two: the words are
    // read once it has told, and the frame that answers it is painted.
    const scrollTo = async (left: number) => {
      const told = new Promise((resolve) =>
        box.addEventListener("scroll", resolve, { once: true }),
      );
      const before = box.scrollLeft;
      box.scrollLeft = left;
      if (box.scrollLeft !== before) await told;
      await new Promise((resolve) => requestAnimationFrame(resolve));
      await new Promise((resolve) => {
        const { port1, port2 } = new MessageChannel();
        port1.onmessage = resolve;
        port2.postMessage(null);
      });
    };
    const heading = box.querySelector<HTMLElement>('[data-head="9"]')!;
    const starts =
      heading.getBoundingClientRect().left - box.getBoundingClientRect().left + box.scrollLeft;
    const width = heading.getBoundingClientRect().width;
    const places = [];
    let last: Set<Range> | undefined;
    for (const edge of ["right", "left"] as const)
      for (let step = 0; step <= 16; step += 1) {
        const at = starts + (width * step) / 16;
        await scrollTo(Math.round(edge === "right" ? at - box.clientWidth : at));
        const left = box.getBoundingClientRect().left;
        const right = left + box.clientWidth;
        const cut: string[] = [];
        const whole: string[] = [];
        for (const button of box.querySelectorAll(".table-sort")) {
          const text = button.querySelector("span")!.firstChild as Text;
          const its = button.getBoundingClientRect();
          if (its.left >= left && its.right <= right) whole.push(text.data);
          for (const { index, 0: word } of text.data.matchAll(/\S+/g)) {
            const range = document.createRange();
            range.setStart(text, index);
            range.setEnd(text, index + word.length);
            const drawn = range.getBoundingClientRect();
            if (
              (drawn.left < right && drawn.right > right) ||
              (drawn.left < left && drawn.right > left)
            )
              cut.push(`${text.data}: ${word}`);
          }
        }
        const marked = registry.get("clawtrate-table-cut");
        const out = [...(marked ?? [])];
        places.push({
          edge,
          cut,
          whole,
          out: out.map((range) => `${range.startContainer.textContent}: ${range.toString()}`),
          again: marked === last,
        });
        last = marked;
      }
    return places;
  });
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

/** The range's bar wholly in view, and the range's last row, at `row`, wholly above it. */
async function barClear(page: Page, row: number, column: number) {
  const bar = (await pill(page).boundingBox())!;
  const last = (await cell(page, row, column).boundingBox())!;
  const height = page.viewportSize()!.height;
  expect(bar.y, "the bar's top in view").toBeGreaterThanOrEqual(0);
  expect(bar.y + bar.height, "the bar's foot in view").toBeLessThanOrEqual(height + 0.5);
  expect(last.y + last.height, "the last row clear of the bar").toBeLessThanOrEqual(bar.y + 0.5);
  expect(last.y, "the last row in view").toBeGreaterThanOrEqual(0);
  await expect(pill(page).getByRole("button", { name: "Copy cells" })).toBeInViewport({
    ratio: 1,
  });
}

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

    test("#1514: a TSV file's Copy table choices name it TSV", async ({ page }) => {
      await open(page, "artifact-tsv");
      await show(page, "water-log.tsv");
      await copyTable(page).click();
      await expect(page.getByRole("menuitem", { name: "Copy as TSV", exact: true })).toBeVisible();
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`table-copy-tsv-dark-${size.name}.png`);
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
        "Remove the quote of rows 5–7 from trail-log.csv",
      );
      // The range is quoted and stays selected, its action still offered (#3864); the field has
      // focus. On a phone the pane's sheet gives way to the field, and the file opened again has
      // the range.
      if (!size.phone) {
        await expect(selected(page)).toHaveCount(6);
        await expect(pill(page).getByTestId("ask-about-cells")).toBeVisible();
      }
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

test.describe("table bar 320", () => {
  test.use(contextFor(NARROW, "dark"));

  test("#1593 F-636: the table's bar and a range at 320 match their baselines, every control whole", async ({
    page,
  }) => {
    await openWriting(page);
    await show(page, "trail-log.csv");
    const width = page.viewportSize()!.width;
    for (const control of await reader(page)
      .locator(".table-filter :is(input, button), .table-count")
      .all()) {
      const at = (await control.boundingBox())!;
      expect(at.x).toBeGreaterThanOrEqual(0);
      expect(at.x + at.width).toBeLessThanOrEqual(width);
    }
    await expect(copyTable(page)).toHaveText("Copy table");
    await still(page);
    await expect(page).toHaveScreenshot("table-bar-dark-320.png");

    await cell(page, 3, 4).click();
    // By keys, from the cell: at 320 the bar of the first cell can sit over the rows after it, so a
    // press there would land elsewhere.
    for (const key of ["ArrowDown", "ArrowDown", "ArrowRight"])
      await page.keyboard.press(`Shift+${key}`);
    await expect(pill(page)).toContainText("3 rows, 2 columns");
    await barClear(page, 5, 5);
    await expect(ask(page)).toBeInViewport({ ratio: 1 });
    await still(page);
    await expect(page).toHaveScreenshot("table-range-dark-320.png");
  });
});

for (const size of [WIDE, PHONE, NARROW]) {
  test.describe(`two quotes of one file ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("#1593 F-636: two chips from one file are told apart by their rows, and match their baseline", async ({
      page,
    }) => {
      await openWriting(page);
      await show(page, "trail-log.csv");
      await cell(page, 1, 1).click();
      // By keys, from the cell: at 320 the range's bar can sit over the next row, so a press there
      // would land elsewhere.
      await page.keyboard.press("Shift+ArrowDown");
      await page.keyboard.press("Shift+ArrowRight");
      await ask(page).click();
      await show(page, "trail-log.csv");
      await cell(page, 7, 1).click();
      await ask(page).click();
      await expect(chips(page)).toHaveCount(2);
      // The rows are each chip's whole and strong part; Remove carries them in its name.
      const rows = chips(page).locator("span");
      await expect(rows).toHaveText(["rows 3–4", "row 9"]);
      for (const each of await rows.all()) {
        expect(await each.evaluate((span) => span.scrollWidth <= span.clientWidth)).toBe(true);
        await expect(each).toBeInViewport({ ratio: 1 });
      }
      const removes = chips(page).getByRole("button");
      await expect(removes.first()).toHaveAccessibleName(
        "Remove the quote of rows 3–4 from trail-log.csv",
      );
      await expect(removes.nth(1)).toHaveAccessibleName(
        "Remove the quote of row 9 from trail-log.csv",
      );
      await expect(chips(page).first()).toHaveAttribute("data-repeated", "true");
      await still(page);
      await expect(page).toHaveScreenshot(`table-ask-two-dark-${size.name}.png`);
    });
  });
}

for (const size of [PHONE, NARROW]) {
  test.describe(`range bar in view ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("#1593 F-636: the range's bar stays in view, clear of the range's last row, by keyboard and by a press at the view's foot", async ({
      page,
    }) => {
      await openWriting(page);
      await show(page, "trail-log.csv");
      // A range grown downward by keyboard, row by row, past where the view first ended.
      await cell(page, 0, 1).click();
      for (let row = 1; row <= 9; row += 1) {
        await page.keyboard.press("Shift+ArrowDown");
        await expect(pill(page)).toContainText(`${row + 1} rows, 1 column`);
        await barClear(page, row, 1);
      }
      // A press on the last row wholly in view, where the bar then stands: it is brought up clear.
      await page.keyboard.press("Escape");
      await reader(page).evaluate((box) => box.closest(".reader")?.scrollIntoView());
      await cell(page, 0, 1).scrollIntoViewIfNeeded();
      const foot = await reader(page)
        .locator('[data-cell$=":1"]')
        .evaluateAll((cells, height) => {
          // In sight: within the view, and within the table's own box, which scrolls too.
          const table = cells[0]!.closest(".artifact-table")!.getBoundingClientRect();
          const [top, bottom] = [Math.max(0, table.top), Math.min(height, table.bottom)];
          return cells
            .map((each) => ({
              row: Number(each.getAttribute("data-cell")!.split(":")[0]),
              box: each.getBoundingClientRect(),
            }))
            .filter(({ box }) => box.top >= top && box.bottom <= bottom)
            .at(-1)!.row;
        }, page.viewportSize()!.height);
      await cell(page, foot, 1).click();
      await expect(pill(page)).toContainText("1 row, 1 column");
      await barClear(page, foot, 1);
    });

    test("#1593 F-636: a press on a row at the table's foot, where the bar's room is then taken, brings the row up clear of the bar", async ({
      page,
    }) => {
      await openWriting(page);
      await show(page, "trail-log.csv");
      await reader(page).evaluate((box) => box.closest(".reader")?.scrollIntoView());
      // The table scrolled so a row's top stands 30 px above its foot: inside the room the bar
      // takes from the table when it comes, whatever height the system draws a row at.
      const row = await scroller(page).evaluate((box) => {
        const foot = box.getBoundingClientRect().bottom;
        const cells = [...box.querySelectorAll<HTMLElement>('[data-cell$=":1"]')];
        const pick =
          cells.find((each) => each.getBoundingClientRect().bottom > foot) ?? cells.at(-1)!;
        box.scrollTop += pick.getBoundingClientRect().top - (foot - 30);
        return Number(pick.getAttribute("data-cell")!.split(":")[0]);
      });
      await expect
        .poll(async () => {
          const box = (await scroller(page).boundingBox())!;
          const top = (await cell(page, row, 1).boundingBox())!.y;
          return Math.round(box.y + box.height - top);
        })
        .toBeLessThan(48);
      await cell(page, row, 1).click({ position: { x: 8, y: 4 } });
      await expect(pill(page)).toContainText("1 row, 1 column");
      await barClear(page, row, 1);
    });
  });
}

/** `inner`'s box wholly within `outer`'s, sideways. */
async function within(inner: Locator, outer: Locator, what: string) {
  const [a, b] = [(await inner.boundingBox())!, (await outer.boundingBox())!];
  expect(a.x, `${what}: left edge`).toBeGreaterThanOrEqual(b.x - 0.5);
  expect(a.x + a.width, `${what}: right edge`).toBeLessThanOrEqual(b.x + b.width + 0.5);
}

for (const size of [PHONE, NARROW]) {
  test.describe(`table bar held ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("#1593 F-636: with a long count, Copy table stays within the table's bar and the pane", async ({
      page,
    }) => {
      await open(page, "artifact-kinds");
      await show(page, "readings.csv");
      await filter(page).fill("1");
      await expect(reader(page).locator(".table-count")).toContainText(" of ");
      const tools = reader(page).locator(".table-tools");
      await within(copyTable(page), tools, "Copy table in its bar");
      await within(copyTable(page), reader(page).locator(".table-filter"), "Copy table in the row");
      await within(copyTable(page), reader(page), "Copy table in the pane");
      await within(tools, reader(page), "the bar in the pane");
    });

    test("#1593 F-636: a pressed cell stays where it was pressed: under the headings, above the range's bar, and the press reaches it", async ({
      page,
    }) => {
      await openWriting(page);
      await show(page, "trail-log.csv");
      for (const [row, column] of [
        [0, 1],
        [1, 1],
      ] as const) {
        await cell(page, row, column).click();
        await expect(pill(page)).toContainText("1 row, 1 column");
        const at = (await cell(page, row, column).boundingBox())!;
        const head = (await grid(page).locator("thead").boundingBox())!;
        const bar = (await pill(page).boundingBox())!;
        expect(at.y, "under the headings").toBeGreaterThanOrEqual(head.y + head.height - 0.5);
        expect(at.y + at.height, "above the bar").toBeLessThanOrEqual(bar.y + 0.5);
        // What a press at the cell's middle reaches is the cell itself.
        const reached = await page.evaluate(
          ([x, y]) =>
            document.elementFromPoint(x!, y!)?.closest("[data-cell]")?.getAttribute("data-cell"),
          [at.x + at.width / 2, at.y + at.height / 2],
        );
        expect(reached).toBe(`${row}:${column}`);
      }
    });
  });
}

test.describe("sheet quote chips 320", () => {
  test.use(contextFor(NARROW, "dark"));

  test("#1593 F-636: a filtered, and a filtered and sorted, sheet's chip keeps Remove inside it and inside the message field", async ({
    page,
  }) => {
    await openWriting(page, "artifact-sheet");
    const quoteNorth = async (sort: boolean) => {
      await opener(page, "trail-budget.xlsx").scrollIntoViewIfNeeded();
      await opener(page, "trail-budget.xlsx").click();
      await expect(reader(page)).toHaveAttribute("data-body", "xlsx");
      await reader(page).getByRole("tab", { name: "Hours" }).click();
      await filter(page).fill("North");
      if (sort) await heading(page, "Crew").getByRole("button").click();
      await cell(page, 0, 1).click();
      await ask(page).click();
    };
    await quoteNorth(false);
    await quoteNorth(true);
    await expect(chips(page).locator("span")).toHaveText([
      "sheet Hours, 1 row as shown, filtered",
      "sheet Hours, 1 row as shown, filtered and sorted",
    ]);
    const composer = page.getByTestId("composer");
    for (const chip of await chips(page).all()) {
      const remove = chip.getByRole("button");
      await within(remove, chip, "Remove in its chip");
      await within(remove, composer, "Remove in the message field");
      await expect(remove).toBeInViewport({ ratio: 1 });
    }
    await still(page);
    await expect(page).toHaveScreenshot("table-ask-sheet-dark-320.png");
  });
});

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

  test("#1514: a TSV file is copied as it is, and said to be TSV", async ({ page }) => {
    await open(page, "artifact-tsv");
    await show(page, "water-log.tsv");
    await copyTable(page).click();
    await expect(page.getByRole("menuitem", { name: /CSV/ })).toHaveCount(0);
    await page.getByRole("menuitem", { name: "Copy as TSV", exact: true }).click();
    await expect(said(page)).toHaveText("Copied as TSV");
    expect(await clipboard(page)).toBe(WATER_LOG);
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

  test("#1504: a heading at the table's edge is never cut in the middle of a word", async ({
    page,
  }) => {
    await open(page, "artifact-kinds");
    await show(page, "readings.csv");
    const seen = await pastTheEdges(page);
    for (const edge of ["right", "left"])
      expect(
        seen.some((place) => place.edge === edge && place.cut.includes("reading 10: reading")),
        `the ${edge} edge cut the tenth heading's first word`,
      ).toBe(true);
    for (const { edge, cut, whole, out } of seen) {
      expect(out).toEqual(expect.arrayContaining(cut));
      expect(out.filter((word) => whole.includes(word.split(": ")[0]!))).toEqual([]);
      // What comes after a word the right edge cuts isn't left standing alone.
      if (edge === "right" && cut.includes("reading 10: reading"))
        expect(out).toContain("reading 10: 10");
    }
    // While the same words are cut, the page isn't given them anew.
    const held = seen.filter(({ out }, at) => at > 0 && String(out) === String(seen[at - 1]!.out));
    expect(held.length).toBeGreaterThan(0);
    expect(held.filter(({ again }) => !again)).toEqual([]);
    // The words left out aren't painted.
    expect(
      await scroller(page)
        .locator(".table-sort span")
        .first()
        .evaluate((words) => getComputedStyle(words, "::highlight(clawtrate-table-cut)").color),
    ).toBe("rgba(0, 0, 0, 0)");
    // Closed, nothing is left marked.
    await reader(page).getByRole("button", { name: "Back to this task's files" }).click();
    await expect(reader(page)).toHaveCount(0);
    expect(
      await page.evaluate(() =>
        (CSS as unknown as { highlights: Map<string, unknown> }).highlights.has(
          "clawtrate-table-cut",
        ),
      ),
    ).toBe(false);
  });

  test("#1504: at the right edge a Hebrew heading keeps the words that are whole", async ({
    page,
  }) => {
    await open(page);
    const names = [..."אבגדהוזחטיכלמנסעפצקרשת"].map((letter) => `תחזוקה ${letter}`);
    const rows = [names, ...[1, 2, 3].map((row) => names.map((_, at) => `${row * at}`))];
    await page.evaluate(
      (data) => {
        const w = window as unknown as { clawtrateFixture: ClawtrateBridge };
        const invoke = w.clawtrateFixture.invoke.bind(w.clawtrateFixture);
        w.clawtrateFixture.invoke = (async (command: BridgeCommand) =>
          command.type === "readChatFile"
            ? {
                status: "content",
                mimeType: "text/csv",
                bytes: atob(data).length,
                transfer: { id: null, chunks: 1, data },
              }
            : invoke(command as never)) as ClawtrateBridge["invoke"];
      },
      Buffer.from(rows.map((row) => row.join(",")).join("\n")).toString("base64"),
    );
    await show(page, "trail-log.csv");
    const [first, second] = [`${names[9]}: תחזוקה`, `${names[9]}: י`];
    const seen = await pastTheEdges(page);
    // Its first word stands at its right: the edge cuts it while the second is whole.
    const kept = seen.filter(
      ({ edge, cut, out }) => edge === "right" && cut.includes(first) && !out.includes(second),
    );
    expect(kept).not.toEqual([]);
    for (const { cut, out } of seen) expect(out).toEqual(expect.arrayContaining(cut));
  });

  test("F-636: the range's row is in view and never over the range, and Copy table opens clear of the cells", async ({
    page,
  }) => {
    await open(page, "artifact-kinds");
    await show(page, "readings.csv");
    await drag(page, [1, 1], [3, 2]);
    await barClear(page, 3, 2);
    const table = await scroller(page).boundingBox();
    await copyTable(page).click();
    const menu = await page.getByRole("menu", { name: "Copy table" }).boundingBox();
    expect(menu!.y + menu!.height).toBeLessThanOrEqual(table!.y);
    expect(menu!.x).toBeGreaterThanOrEqual(0);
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
    // Quoted, the range stays selected, its action still offered (#3864).
    await expect(selected(page)).toHaveCount(4);
    await expect(pill(page).getByTestId("ask-about-cells")).toBeVisible();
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
    // The field takes focus once the quote is in: before that, it would take it from the filter
    // while it is being cleared.
    await expect(field(page)).toBeFocused();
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
    await open(page, "artifact-table&access=read");
    await show(page, "trail-log.csv");
    await cell(page, 1, 1).click();
    await expect(pill(page)).toContainText("1 row, 1 column");
    await expect(ask(page)).toHaveCount(0);
    await page.keyboard.press("ControlOrMeta+l");
    await expect(selected(page)).toHaveCount(1);
  });
});

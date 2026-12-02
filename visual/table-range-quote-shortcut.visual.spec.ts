// One Cmd or Ctrl+L in a table whose cells are selected quotes the cells and nothing more (#1593,
// F-636). The reader's own Cmd or Ctrl+L, which quotes a text selection, listens on the reader's
// body, so it hears a key before the table does. Here the passage it offers was read in the
// file's Source, by a mouse drag over its lines, and is still offered once Preview has drawn the
// table in its place. With the table's range holding the key, only the cells are quoted; with no
// range, or with focus outside the table, the key stays the reader's as before. Every press,
// drag and key goes through Chromium's input (Playwright's mouse and keyboard; each event
// arrives with isTrusted), and nothing is dispatched from the page. The scene is
// apps/desktop/src/fixture/bot-tables.ts, made up.
import { test, type Page } from "@playwright/test";
import type { ClawtrateBridge } from "../packages/core/src/bridge.ts";
import { contextFor, expect, openFixture, OTTO_DISK, settle, SIZES } from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.phone)!;

const open = (page: Page, access = "&access=write") =>
  openFixture(page, `scene=artifact-table&${OTTO_DISK}&panel=closed${access}`, "dark");
const reader = (page: Page) => page.getByTestId("artifact-reader");
const grid = (page: Page) => reader(page).getByRole("grid");
const cell = (page: Page, row: number, column: number) =>
  reader(page).locator(`[data-cell="${row}:${column}"]`);
const selected = (page: Page) => grid(page).locator('[aria-selected="true"]');
const pill = (page: Page) => reader(page).getByTestId("table-selection");
/** The reader's own action, by a text selection. */
const textAction = (page: Page) => page.getByTestId("ask-about-this");
const chips = (page: Page) => page.getByTestId("quote-chip");
const field = (page: Page) => page.getByTestId("composer-input");
const tab = (page: Page, name: "Preview" | "Source") => reader(page).getByRole("tab", { name });

/** The chip of the Source's lines 2 and 3, as the reader quotes them. */
const TEXT_CHIP = 'trail-log.csvlines 2–3L1,Lake car park,0,0,path,"Water, toilets"';

/** Open the log in the reader, as its table. */
async function show(page: Page) {
  const opener = page
    .getByTestId("bot-file")
    .filter({ has: page.getByText("trail-log.csv", { exact: true }) })
    .locator(".bot-file-open");
  await opener.scrollIntoViewIfNeeded();
  await opener.click();
  await expect(reader(page)).toHaveAttribute("data-body", "table");
  await expect(grid(page)).toBeVisible();
}

/** Every command the page gives the bridge, by its type, whether or not it is answered. */
async function recordCommands(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as { clawtrateFixture: ClawtrateBridge; commands: string[] };
    w.commands = [];
    const send = w.clawtrateFixture.send.bind(w.clawtrateFixture);
    const invoke = w.clawtrateFixture.invoke.bind(w.clawtrateFixture);
    w.clawtrateFixture.send = (command) => {
      w.commands.push(command.type);
      return send(command);
    };
    w.clawtrateFixture.invoke = ((command) => {
      w.commands.push(command.type);
      return invoke(command);
    }) as ClawtrateBridge["invoke"];
  });
}
const commands = (page: Page) =>
  page.evaluate(() => (window as unknown as { commands: string[] }).commands);

/** The file's Source, and its lines 2 and 3 selected by a drag from the first to the last letter. */
async function selectSourceLines(page: Page) {
  await tab(page, "Source").click();
  const lines = reader(page).locator(".code-view .code-line .lc");
  const from = (await lines.nth(1).boundingBox())!;
  const to = (await lines.nth(2).boundingBox())!;
  await page.mouse.move(from.x + 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x + to.width - 2, to.y + to.height / 2, { steps: 8 });
  await page.mouse.up();
}

/** Lines selected in the Source, the reader's action shown for them, then Preview's table. */
async function textThenTable(page: Page) {
  await selectSourceLines(page);
  await expect(textAction(page)).toBeVisible();
  await tab(page, "Preview").click();
  await expect(grid(page)).toBeVisible();
  await settle(page);
}

/** One Cmd or Ctrl+L, and the frames after it. */
async function quoteKey(page: Page) {
  await page.keyboard.press("ControlOrMeta+l");
  await settle(page);
}

test.describe("table range quote shortcut", () => {
  test.use(contextFor(WIDE, "dark"));

  test("F-636: one Ctrl+L on a range made by presses quotes only its cells, and sends nothing", async ({
    page,
  }) => {
    await open(page);
    await show(page);
    await recordCommands(page);
    await textThenTable(page);
    await cell(page, 1, 1).click();
    await cell(page, 2, 2).click({ modifiers: ["Shift"] });
    await expect(pill(page)).toContainText("2 rows, 2 columns");
    await expect(cell(page, 2, 2)).toBeFocused();
    await expect(cell(page, 2, 2)).toHaveAttribute("aria-selected", "true");
    const outgoing = await page.getByTestId("outgoing").count();

    await quoteKey(page);
    await expect(chips(page)).toHaveCount(1);
    await expect(chips(page).first()).toContainText(
      "trail-log.csvrows 3–4stop km Fern gully 3.1 Old road 21.4",
    );
    await expect(chips(page).first()).not.toContainText("lines");
    // Quoted, the range is gone; nothing was pasted into the field, and nothing was sent.
    await expect(selected(page)).toHaveCount(0);
    await expect(field(page)).toBeFocused();
    await expect(field(page)).toHaveValue("");
    await expect(page.getByTestId("outgoing")).toHaveCount(outgoing);
    expect(await commands(page)).not.toContain("sendMessage");

    // Sent by the person, the message carries the cells: their headings, then a row a line.
    await field(page).fill("How far apart are these?");
    await page.keyboard.press("Enter");
    const sent = page.getByTestId("outgoing").last();
    await expect(sent.getByTestId("sent-quote")).toHaveCount(1);
    await expect(sent.locator(".sent-quote-from")).toHaveText("trail-log.csv · rows 3–4");
    await expect(sent.locator(".sent-quote-text")).toHaveText(
      "stop\tkm\nFern gully\t3.1\nOld road\t21.4",
    );
    expect((await commands(page)).filter((type) => type === "sendMessage")).toHaveLength(1);
  });

  test("F-636: one Ctrl+L on a range made by keys quotes only its cells", async ({ page }) => {
    await open(page);
    await show(page);
    await textThenTable(page);
    await page.getByRole("button", { name: "Copy table" }).focus();
    await page.keyboard.press("Tab");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("Shift+ArrowDown");
    await page.keyboard.press("Shift+ArrowRight");
    await expect(pill(page)).toContainText("2 rows, 2 columns");
    await expect(cell(page, 1, 2)).toBeFocused();

    await quoteKey(page);
    await expect(chips(page)).toHaveCount(1);
    await expect(chips(page).first()).toContainText(
      "trail-log.csvrows 2–3stop km Lake car park 0 Fern gully 3.1",
    );
    await expect(field(page)).toHaveValue("");
  });

  test("F-636: with focus on a cell outside the range, Ctrl+L still quotes only the range", async ({
    page,
  }) => {
    await open(page);
    await show(page);
    await textThenTable(page);
    await cell(page, 1, 1).click();
    await cell(page, 2, 2).click({ modifiers: ["Shift"] });
    // A secondary press focuses a cell and leaves the range as it was.
    await cell(page, 6, 4).click({ button: "right" });
    await expect(cell(page, 6, 4)).toBeFocused();
    await expect(cell(page, 6, 4)).toHaveAttribute("aria-selected", "false");
    await expect(selected(page)).toHaveCount(4);

    await quoteKey(page);
    await expect(chips(page)).toHaveCount(1);
    await expect(chips(page).first()).toContainText("trail-log.csvrows 3–4stop km Fern gully 3.1");
  });

  test("F-636: with no table drawn, with no range, or with focus outside the table, Ctrl+L stays the reader's", async ({
    page,
  }) => {
    await open(page);
    await show(page);
    // In the Source, with no table: the text selected there.
    await selectSourceLines(page);
    await expect(textAction(page)).toBeVisible();
    await expect(reader(page).locator(".reader-body")).toBeFocused();
    await quoteKey(page);
    await expect(chips(page)).toHaveCount(1);
    await expect(chips(page).nth(0)).toContainText(TEXT_CHIP);

    // A table with no range: the passage the reader still offers, as before.
    await textThenTable(page);
    await page.getByRole("button", { name: "Copy table" }).focus();
    await page.keyboard.press("Tab");
    await page.keyboard.press("ArrowDown");
    await expect(cell(page, 0, 0)).toBeFocused();
    await expect(selected(page)).toHaveCount(0);
    await quoteKey(page);
    await expect(chips(page)).toHaveCount(2);
    await expect(chips(page).nth(1)).toContainText(TEXT_CHIP);

    // A range held while focus is on its own row, outside the table: the reader's again.
    await textThenTable(page);
    await cell(page, 1, 1).click();
    await page.keyboard.press("Tab");
    await expect(pill(page).getByRole("button", { name: "Copy cells" })).toBeFocused();
    await quoteKey(page);
    await expect(chips(page)).toHaveCount(3);
    await expect(chips(page).nth(2)).toContainText(TEXT_CHIP);
    await expect(selected(page)).toHaveCount(1);
  });

  test("F-636: on a connection that only reads, Ctrl+L on a range quotes nothing", async ({
    page,
  }) => {
    await open(page, "");
    await show(page);
    await selectSourceLines(page);
    await tab(page, "Preview").click();
    await cell(page, 1, 1).click();
    await cell(page, 2, 2).click({ modifiers: ["Shift"] });
    await quoteKey(page);
    await expect(chips(page)).toHaveCount(0);
    await expect(textAction(page)).toHaveCount(0);
    await expect(selected(page)).toHaveCount(4);
  });
});

test.describe("table range quote shortcut phone", () => {
  test.use(contextFor(PHONE, "dark"));

  // Here a quote closes the pane at once, so a text quote taken first would leave the table
  // unheard: the cells are what is quoted.
  test("F-636: at phone width, one Ctrl+L on a range quotes its cells, not the text", async ({
    page,
  }) => {
    await open(page);
    await show(page);
    await textThenTable(page);
    await cell(page, 1, 1).click();
    await cell(page, 2, 2).click({ modifiers: ["Shift"] });
    await expect(cell(page, 2, 2)).toBeFocused();

    await quoteKey(page);
    await expect(chips(page)).toHaveCount(1);
    await expect(chips(page).first()).toContainText("trail-log.csvrows 3–4");
    await expect(chips(page).first()).not.toContainText("lines");
    await expect(field(page)).toHaveValue("");
  });
});

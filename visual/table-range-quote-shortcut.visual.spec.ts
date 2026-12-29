// One Cmd or Ctrl+L in a table whose selected cells make a passage quotes the cells and nothing
// more (#1593, F-636). The reader's own Cmd or Ctrl+L quotes the passage it offers for a text
// selection. Here that passage was read in the file's Source, by a mouse drag over its lines, and
// is still offered once Preview has drawn the table in its place. A range that makes a passage
// takes the key, also at the bound; a range of blank cells under a blank heading makes none, and
// leaves the key to the reader as a table with no range does; so does focus outside the table.
// Every press, drag and key goes through Chromium's input (Playwright's mouse and keyboard; each
// event arrives with isTrusted), and nothing is dispatched from the page. What is sent is read
// from the bridge's sendMessage, tabs and line breaks as they are. The scene is
// apps/desktop/src/fixture/bot-tables.ts; the blank column is a made-up file read in its place.
import { test, type Page } from "@playwright/test";
import { TRAIL_LOG } from "../apps/desktop/src/fixture/bot-tables.ts";
import type { BridgeCommand, ClawtrateBridge } from "../packages/core/src/bridge.ts";
import { contextFor, expect, openFixture, OTTO_DISK, settle, SIZES } from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const DRAWER = SIZES.find((size) => size.name === "1100")!;
const PHONE = SIZES.find((size) => size.phone)!;

/** The log with a column whose heading and cells are blank, read in place of the scene's own. */
const BLANK_COLUMN = ["leg,,km", "L1,,0", "L2,,3.1", "L3,,6.0", ""].join("\n");

const open = (page: Page, access = "&access=write") =>
  openFixture(page, `scene=artifact-table&${OTTO_DISK}&panel=closed${access}`, "dark");
const reader = (page: Page) => page.getByTestId("artifact-reader");
const grid = (page: Page) => reader(page).getByRole("grid");
const cell = (page: Page, row: number, column: number) =>
  reader(page).locator(`[data-cell="${row}:${column}"]`);
const selected = (page: Page) => grid(page).locator('[aria-selected="true"]');
/** The places of the selected cells, "row:column". */
const places = (page: Page) =>
  selected(page).evaluateAll((cells) => cells.map((each) => each.getAttribute("data-cell")));
const pill = (page: Page) => reader(page).getByTestId("table-selection");
/** The reader's own action, by a text selection. */
const textAction = (page: Page) => page.getByTestId("ask-about-this");
const chips = (page: Page) => page.getByTestId("quote-chip");
const field = (page: Page) => page.getByTestId("composer-input");
const tab = (page: Page, name: "Preview" | "Source") => reader(page).getByRole("tab", { name });

/** The log's lines 2 and 3, as its Source shows them. */
const LOG_LINES = [
  'L1,Lake car park,0,0,path,"Water, toilets"',
  "L2,Fern gully,3.1,120,mud,Muddy after rain",
] as const;
/** The chip of the Source's lines 2 and 3, as the reader quotes them. */
const TEXT_CHIP = 'trail-log.csvlines 2–3L1,Lake car park,0,0,path,"Water, toilets"';

/** Every command the page gives the bridge, whether or not it is answered. */
async function recordCommands(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as { clawtrateFixture: ClawtrateBridge; commands: unknown[] };
    w.commands = [];
    const send = w.clawtrateFixture.send.bind(w.clawtrateFixture);
    const invoke = w.clawtrateFixture.invoke.bind(w.clawtrateFixture);
    w.clawtrateFixture.send = (command) => {
      w.commands.push(command);
      return send(command);
    };
    w.clawtrateFixture.invoke = ((command) => {
      w.commands.push(command);
      return invoke(command);
    }) as ClawtrateBridge["invoke"];
  });
}
/** The texts of the messages sent so far, as the bridge was given them. */
const sentTexts = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { commands: BridgeCommand[] }).commands.flatMap((command) =>
      command.type === "sendMessage" ? [command.text] : [],
    ),
  );

/** The scene's log read as `text` instead, by the fixture's own answer with its bytes replaced. */
async function readAs(page: Page, text: string) {
  await page.evaluate(
    ([log, text]) => {
      const w = window as unknown as { clawtrateFixture: ClawtrateBridge };
      const invoke = w.clawtrateFixture.invoke.bind(w.clawtrateFixture);
      w.clawtrateFixture.invoke = (async (command: BridgeCommand) => {
        const answer = await invoke(command as never);
        if (command.type !== "readChatFile") return answer;
        const read = answer as { transfer?: { data: string; chunks: number } };
        if (!read.transfer || read.transfer.chunks !== 1 || atob(read.transfer.data) !== log)
          return answer;
        return { ...read, bytes: text.length, transfer: { ...read.transfer, data: btoa(text) } };
      }) as ClawtrateBridge["invoke"];
    },
    [TRAIL_LOG, text] as const,
  );
}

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

/**
 * The file's Source, and its lines 2 and 3 selected by a drag from the first letter to the last,
 * or to the last in sight where the line runs on past the reader's edge: a drag let go past the
 * window's edge (as at phone width, where the line is wider than the window) selects from the
 * pane's head instead, which the reader offers nothing for. The selected text is `lines`' first
 * line whole and the start of the second, and is returned.
 */
async function selectSourceLines(page: Page, lines: readonly [string, string] = LOG_LINES) {
  await tab(page, "Source").click();
  const shown = reader(page).locator(".code-view .code-line .lc");
  const from = (await shown.nth(1).boundingBox())!;
  const to = (await shown.nth(2).boundingBox())!;
  const sight = (await reader(page).locator(".reader-body").boundingBox())!;
  await page.mouse.move(from.x + 2, from.y + from.height / 2);
  await page.mouse.down();
  const end = Math.min(to.x + to.width, sight.x + sight.width) - 2;
  await page.mouse.move(end, to.y + to.height / 2, { steps: 8 });
  await page.mouse.up();
  const text = await page.evaluate(() => getSelection()?.toString() ?? "");
  const whole = `${lines[0]}\n${lines[1]}`;
  expect(whole.startsWith(text) && text.length > lines[0].length + 1, `selected ${text}`).toBe(
    true,
  );
  return text;
}

/** Lines selected in the Source, the reader's action shown for them, then Preview's table. */
async function textThenTable(page: Page, lines: readonly [string, string] = LOG_LINES) {
  await selectSourceLines(page, lines);
  await expect(textAction(page)).toBeVisible();
  await tab(page, "Preview").click();
  await expect(grid(page)).toBeVisible();
  await settle(page);
}

/** From the table's tab stop by keys: its first row's second cell and the one under it. */
async function keyRange(page: Page) {
  await page.getByRole("button", { name: "Copy table" }).focus();
  await page.keyboard.press("Tab");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Shift+ArrowDown");
  await expect(cell(page, 1, 1)).toBeFocused();
}

/** A press on one cell and a Shift-press on another. */
async function pressRange(page: Page, from: [number, number], to: [number, number]) {
  await cell(page, ...from).click();
  await cell(page, ...to).click({ modifiers: ["Shift"] });
}

/** Just before the key: the reader still offers its passage, and the range is `cells`. */
async function bothOffered(page: Page, cells: string[]) {
  await expect(textAction(page)).toBeVisible();
  expect(await places(page)).toEqual(cells);
}

/** One Cmd or Ctrl+L, and the frames after it. */
async function quoteKey(page: Page) {
  await page.keyboard.press("ControlOrMeta+l");
  await settle(page);
}

/** The person's words sent with what is quoted: the one message's text, as sent. */
async function sendWith(page: Page, words: string) {
  await field(page).fill(words);
  await page.keyboard.press("Enter");
  await expect.poll(() => sentTexts(page)).toHaveLength(1);
  return (await sentTexts(page))[0];
}

/** The cells of rows 3 and 4, stop and km, as the message carries them. */
const ROWS_3_4 =
  '> Quoting "trail-log.csv", rows 3–4:\n> stop\tkm\n> Fern gully\t3.1\n> Old road\t21.4';

test.describe("table range quote shortcut", () => {
  test.use(contextFor(WIDE, "dark"));

  test("#1593: Up brings back a quote's last blank cell when sent without words", async ({
    page,
  }) => {
    await open(page);
    await show(page);
    await recordCommands(page);
    await pressRange(page, [2, 4], [2, 5]);
    await quoteKey(page);
    await expect(chips(page)).toHaveCount(1);
    const expected = '> Quoting "trail-log.csv", row 4:\n> surface\tnote\n> road\t';
    expect(await sendWith(page, "")).toBe(expected);
    await field(page).press("ArrowUp");
    await expect(chips(page)).toHaveCount(1);
    await field(page).press("Enter");
    await expect.poll(() => sentTexts(page)).toEqual([expected, expected]);
  });

  test("F-636: one Ctrl+L on a range made by presses quotes only its cells, and sends nothing", async ({
    page,
  }) => {
    await open(page);
    await show(page);
    await recordCommands(page);
    await textThenTable(page);
    await pressRange(page, [1, 1], [2, 2]);
    await expect(cell(page, 2, 2)).toBeFocused();
    await bothOffered(page, ["1:1", "1:2", "2:1", "2:2"]);
    const outgoing = await page.getByTestId("outgoing").count();

    await quoteKey(page);
    await expect(chips(page)).toHaveCount(1);
    await expect(chips(page).first()).toContainText("trail-log.csvrows 3–4");
    await expect(chips(page).first()).not.toContainText("lines");
    // Quoted, the range stays selected, its action still offered (#3864); nothing was pasted into
    // the field, and nothing was sent.
    expect(await places(page)).toEqual(["1:1", "1:2", "2:1", "2:2"]);
    await expect(pill(page).getByTestId("ask-about-cells")).toBeVisible();
    await expect(field(page)).toBeFocused();
    await expect(field(page)).toHaveValue("");
    await expect(page.getByTestId("outgoing")).toHaveCount(outgoing);
    expect(await sentTexts(page)).toEqual([]);

    // Sent by the person, the message carries the cells: their headings, then a row a line.
    expect(await sendWith(page, "How far apart are these?")).toBe(
      `${ROWS_3_4}\n\nHow far apart are these?`,
    );
  });

  test("F-636: one Ctrl+L on a range made by keys quotes only its cells", async ({ page }) => {
    await open(page);
    await show(page);
    await recordCommands(page);
    await textThenTable(page);
    await page.getByRole("button", { name: "Copy table" }).focus();
    await page.keyboard.press("Tab");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("Shift+ArrowDown");
    await page.keyboard.press("Shift+ArrowRight");
    await expect(cell(page, 1, 2)).toBeFocused();
    await bothOffered(page, ["0:1", "0:2", "1:1", "1:2"]);

    await quoteKey(page);
    await expect(chips(page)).toHaveCount(1);
    await expect(field(page)).toHaveValue("");
    expect(await sendWith(page, "And these?")).toBe(
      '> Quoting "trail-log.csv", rows 2–3:\n> stop\tkm\n> Lake car park\t0\n> Fern gully\t3.1\n\nAnd these?',
    );
  });

  test("F-636: with focus on a cell outside the range, Ctrl+L still quotes only the range", async ({
    page,
  }) => {
    await open(page);
    await show(page);
    await recordCommands(page);
    await textThenTable(page);
    await pressRange(page, [1, 1], [2, 2]);
    // A secondary press focuses a cell and leaves the range as it was.
    await cell(page, 6, 4).click({ button: "right" });
    await expect(cell(page, 6, 4)).toBeFocused();
    await bothOffered(page, ["1:1", "1:2", "2:1", "2:2"]);

    await quoteKey(page);
    await expect(chips(page)).toHaveCount(1);
    expect(await sendWith(page, "Why these?")).toBe(`${ROWS_3_4}\n\nWhy these?`);
  });

  test("F-636: at the bound, Ctrl+L on a range is the table's: its sentence, and nothing added", async ({
    page,
  }) => {
    await open(page);
    await show(page);
    for (let row = 0; row < 5; row += 1) {
      await cell(page, row, 1).click();
      await pill(page).getByRole("button", { name: "Ask about this" }).click();
    }
    await expect(chips(page)).toHaveCount(5);
    await textThenTable(page);
    await cell(page, 7, 1).click();
    await bothOffered(page, ["7:1"]);

    await quoteKey(page);
    await expect(chips(page)).toHaveCount(5);
    await expect(pill(page)).toContainText("One message can quote 5 passages.");
    await expect(chips(page).filter({ hasText: "lines" })).toHaveCount(0);
    await expect(selected(page)).toHaveCount(1);
  });

  test("F-636: blank cells under a blank heading make no passage: Ctrl+L stays the reader's, and adds nothing of its own", async ({
    page,
  }) => {
    await open(page);
    await readAs(page, BLANK_COLUMN);
    await show(page);
    await recordCommands(page);
    await expect(grid(page).getByRole("button", { name: "Column 2" })).toBeVisible();
    // With nothing offered by the reader, nothing is quoted, pasted or sent. The ranges are made by
    // keys: the reader's action left over from the Source can stand over this short table's cells.
    await keyRange(page);
    await expect(textAction(page)).toHaveCount(0);
    expect(await places(page)).toEqual(["0:1", "1:1"]);
    await quoteKey(page);
    await expect(chips(page)).toHaveCount(0);
    await expect(field(page)).toHaveValue("");
    await expect(selected(page)).toHaveCount(2);

    // With the reader's passage offered, it is the passage that is quoted, as with no range.
    await textThenTable(page, ["L1,,0", "L2,,3.1"]);
    await keyRange(page);
    await bothOffered(page, ["0:1", "1:1"]);
    await quoteKey(page);
    await expect(chips(page)).toHaveCount(1);
    await expect(chips(page).first()).toContainText("trail-log.csvlines 2–3");
    await expect(selected(page)).toHaveCount(2);
    await expect(field(page)).toHaveValue("");
    expect(await sentTexts(page)).toEqual([]);
    expect(await sendWith(page, "What is in the blank column?")).toBe(
      '> Quoting "trail-log.csv", lines 2–3:\n> L1,,0\n> L2,,3.1\n\nWhat is in the blank column?',
    );
  });

  test("F-636: with no table drawn, with no range, with focus outside the table or in the reader's head, Ctrl+L stays the reader's", async ({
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
    await bothOffered(page, ["1:1"]);
    await quoteKey(page);
    await expect(chips(page)).toHaveCount(3);
    await expect(chips(page).nth(2)).toContainText(TEXT_CHIP);
    await expect(selected(page)).toHaveCount(1);

    // Focus in the reader's head, outside its body: the window's Cmd or Ctrl+L pastes the text.
    const text = await selectSourceLines(page);
    await expect(textAction(page)).toBeVisible();
    await tab(page, "Source").focus();
    await quoteKey(page);
    await expect(chips(page)).toHaveCount(3);
    await expect(field(page)).toHaveValue(text);
  });

  test("F-636: on a connection that only reads, Ctrl+L on a range quotes nothing", async ({
    page,
  }) => {
    await open(page, "&access=read");
    await show(page);
    await selectSourceLines(page);
    await tab(page, "Preview").click();
    await pressRange(page, [1, 1], [2, 2]);
    await quoteKey(page);
    await expect(chips(page)).toHaveCount(0);
    await expect(textAction(page)).toHaveCount(0);
    await expect(selected(page)).toHaveCount(4);
  });
});

// Docked at 1440 above; as a drawer at 1100, and at phone width, where a quote closes the pane at
// once: a text quote taken first would leave the table unheard.
for (const size of [DRAWER, PHONE]) {
  test.describe(`table range quote shortcut ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("F-636: one Ctrl+L on a range quotes its cells, not the text", async ({ page }) => {
      await open(page);
      await show(page);
      await recordCommands(page);
      await textThenTable(page);
      await pressRange(page, [1, 1], [2, 2]);
      await expect(cell(page, 2, 2)).toBeFocused();
      await bothOffered(page, ["1:1", "1:2", "2:1", "2:2"]);

      await quoteKey(page);
      await expect(chips(page)).toHaveCount(1);
      await expect(chips(page).first()).toContainText("trail-log.csvrows 3–4");
      await expect(field(page)).toHaveValue("");
      expect(await sendWith(page, "How far?")).toBe(`${ROWS_3_4}\n\nHow far?`);
    });
  });
}

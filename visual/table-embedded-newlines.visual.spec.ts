// A line end inside a quoted cell of a table file open in the reader (F-636, #1514), at 1440 and
// phone width: the cell is drawn as before, and Copy cells and Cmd or Ctrl+C hand the app's
// clipboard write the cell's `\r\n` as the file has it, the rows ending at `\n`; a `\r` alone stays
// the `\n` the cell draws as a break. What the clipboard gives back is checked apart from what the
// app wrote, once the write has landed: the app's call is recorded before the system's write
// settles. On Windows, Chromium writes every line end as `\r\n` (`SystemClipboard::
// WritePlainText`), so there a `\r\n` and a `\n` read back, and paste, the same. The fallback copy
// for a page that isn't a secure context goes through a textarea, whose value turns every line end
// into `\n`; it isn't checked here. A CSV, and the same file served as TSV, take the place of the
// artifact-table scene's file; the content is made up.
import { test, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, SIZES } from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.phone)!;

/** A cell's two lines, ended by `\r\n`, by `\n` and by `\r` alone, in records ended by `\r\n`. */
const notes = (d: string) =>
  [
    ["leg", "note"],
    ["L1", '"Gate shut\r\nUse the stile"'],
    ["L2", '"Gate shut\nUse the stile"'],
    ["L3", '"Gate shut\rUse the stile"'],
    ["L4", "plain"],
  ]
    .map((row) => row.join(d))
    .join("\r\n") + "\r\n";

const KINDS = [
  { kind: "CSV", mimeType: "text/csv", text: notes(",") },
  { kind: "TSV", mimeType: "text/tab-separated-values", text: notes("\t") },
];

const reader = (page: Page) => page.getByTestId("artifact-reader");
const grid = (page: Page) => reader(page).getByRole("grid");
const cell = (page: Page, row: number, column: number) =>
  reader(page).locator(`[data-cell="${row}:${column}"]`);
const pill = (page: Page) => reader(page).getByTestId("table-selection");
const said = (page: Page) => reader(page).locator(".table-reader > .visually-hidden");
const clipboard = (page: Page) => page.evaluate(() => navigator.clipboard.readText());

/** The page's hooks: what the app handed the clipboard, and a hold on the system's write. */
type Hooks = { written: string[]; held: Promise<void> | null; letGo: () => void };

/**
 * The artifact-table scene with `text` read for its file, and every text the app hands
 * `navigator.clipboard.writeText` kept, exactly as handed, at the call. While `held` is set the
 * system's write waits for it.
 */
async function open(page: Page, text: string, mimeType: string) {
  await openFixture(page, `scene=artifact-table&${OTTO_DISK}&panel=closed`, "dark");
  await page.evaluate(
    ({ text, mimeType }) => {
      type Fixture = { invoke: (command: { type: string }) => Promise<unknown> };
      const w = window as unknown as { clawtrateFixture: Fixture } & Hooks;
      const invoke = w.clawtrateFixture.invoke.bind(w.clawtrateFixture);
      w.clawtrateFixture.invoke = async (command) =>
        command.type === "readChatFile"
          ? {
              status: "content",
              mimeType,
              bytes: text.length,
              transfer: { id: null, chunks: 1, data: btoa(text) },
            }
          : invoke(command);
      w.written = [];
      w.held = null;
      const write = Clipboard.prototype.writeText;
      Clipboard.prototype.writeText = function (this: Clipboard, data: string) {
        w.written.push(data);
        return w.held ? w.held.then(() => write.call(this, data)) : write.call(this, data);
      };
    },
    { text, mimeType },
  );
  const opener = page
    .getByTestId("bot-file")
    .filter({ has: page.getByText("trail-log.csv", { exact: true }) })
    .locator(".bot-file-open");
  await opener.scrollIntoViewIfNeeded();
  await opener.click();
  await expect(reader(page)).toHaveAttribute("data-body", "table");
  await expect(grid(page)).toBeVisible();
}

/** What the app handed the clipboard, in order. */
const written = (page: Page) => page.evaluate(() => (window as unknown as Hooks).written.slice());

/** Wait until the clipboard reads back `text`: a write lands after the call that made it. */
const landed = (page: Page, text: string) => expect.poll(() => clipboard(page)).toBe(text);

/** A text the app never writes, on the clipboard before a copy, so a stale read can't pass. */
async function sentinel(page: Page) {
  await page.evaluate(() => navigator.clipboard.writeText("sentinel"));
  await landed(page, "sentinel");
}

/** The rows of the range L1 to L4, both columns, as Copy cells gives them. */
const COPIED =
  'L1\t"Gate shut\r\nUse the stile"\nL2\t"Gate shut\nUse the stile"\nL3\t"Gate shut\nUse the stile"\nL4\tplain';

/** What the clipboard gives back for `text` the app wrote: on Windows, each line end as `\r\n`. */
const readBack = (text: string) =>
  process.platform === "win32" ? text.replace(/\r\n|\r|\n/g, "\r\n") : text;

for (const size of [WIDE, PHONE]) {
  test.describe(`table embedded line ends ${size.name}`, () => {
    test.use({ ...contextFor(size, "dark"), permissions: ["clipboard-read", "clipboard-write"] });

    for (const { kind, mimeType, text } of KINDS) {
      test(`F-636: ${kind}: a cell's \\r\\n is drawn as a \\n is, and Copy cells and Cmd or Ctrl+C hand the clipboard it as it came`, async ({
        page,
      }) => {
        await open(page, text, mimeType);
        // Drawn: each form of the cell's line end as two lines, the same size as the others.
        const box = (row: number) =>
          cell(page, row, 1).evaluate((td) => {
            const range = document.createRange();
            range.selectNodeContents(td);
            const { width, height } = range.getBoundingClientRect();
            return { width, height, rects: range.getClientRects().length };
          });
        const [crlf, lf, cr, one] = await Promise.all([0, 1, 2, 3].map(box));
        expect(lf).toEqual(crlf);
        expect(cr).toEqual(crlf);
        expect(crlf!.height).toBeGreaterThan(one!.height * 1.5);

        // Copied: the app's own call exactly, then what the clipboard gives back once it lands,
        // each past a sentinel.
        await cell(page, 0, 0).click();
        await cell(page, 3, 1).click({ modifiers: ["Shift"] });
        await expect(pill(page)).toContainText("4 rows, 2 columns");
        await sentinel(page);
        await pill(page).getByRole("button", { name: "Copy cells" }).click();
        await expect.poll(() => written(page)).toEqual(["sentinel", COPIED]);
        await landed(page, readBack(COPIED));

        await sentinel(page);
        await cell(page, 3, 1).focus();
        await page.keyboard.press("ControlOrMeta+C");
        await expect.poll(() => written(page)).toEqual(["sentinel", COPIED, "sentinel", COPIED]);
        await landed(page, readBack(COPIED));

        // The cells hold what was read: the `\r\n` as it came, a `\r` alone as `\n`.
        await expect(cell(page, 0, 1)).toHaveJSProperty(
          "textContent",
          "Gate shut\r\nUse the stile",
        );
        await expect(cell(page, 1, 1)).toHaveJSProperty("textContent", "Gate shut\nUse the stile");
        await expect(cell(page, 2, 1)).toHaveJSProperty("textContent", "Gate shut\nUse the stile");
      });
    }
  });
}

test.describe("table embedded line ends: the other copies and Source", () => {
  test.use({ ...contextFor(WIDE, "dark"), permissions: ["clipboard-read", "clipboard-write"] });

  test("F-636: the clipboard is read once the system's write lands, not when the app's call is made", async ({
    page,
  }) => {
    const { mimeType, text } = KINDS[0]!;
    await open(page, text, mimeType);
    await cell(page, 0, 0).click();
    await cell(page, 3, 1).click({ modifiers: ["Shift"] });
    await sentinel(page);
    // The system's write held: the app's call is recorded, and nothing has reached the clipboard.
    await page.evaluate(() => {
      const w = window as unknown as Hooks;
      w.held = new Promise((go) => (w.letGo = go));
    });
    await pill(page).getByRole("button", { name: "Copy cells" }).click();
    await expect.poll(() => written(page)).toEqual(["sentinel", COPIED]);
    expect(await clipboard(page)).toBe("sentinel");
    await expect(said(page)).toHaveText("4 rows, 2 columns selected");
    await page.evaluate(() => (window as unknown as Hooks).letGo());
    await landed(page, readBack(COPIED));
    await expect(said(page)).toHaveText("Copied 4 rows, 2 columns");
  });

  test("F-636: Copy as Markdown table and Copy as CSV are as before, and Source numbers the file's lines", async ({
    page,
  }) => {
    const { mimeType, text } = KINDS[0]!;
    await open(page, text, mimeType);
    const markdown = [
      "| leg | note |",
      "| --- | --- |",
      "| L1 | Gate shut<br>Use the stile |",
      "| L2 | Gate shut<br>Use the stile |",
      "| L3 | Gate shut<br>Use the stile |",
      "| L4 | plain |",
    ].join("\n");
    const copyTable = reader(page).getByRole("button", { name: "Copy table" });
    await sentinel(page);
    await copyTable.click();
    await page.getByRole("menuitem", { name: /Copy as Markdown table/ }).click();
    await expect.poll(() => written(page)).toEqual(["sentinel", markdown]);
    await landed(page, readBack(markdown));
    await sentinel(page);
    await copyTable.click();
    await page.getByRole("menuitem", { name: /Copy as CSV/ }).click();
    await expect.poll(() => written(page)).toEqual(["sentinel", markdown, "sentinel", text]);
    await landed(page, readBack(text));
    await reader(page).getByRole("tab", { name: "Source" }).click();
    const lines = reader(page).locator(".code-line");
    await expect(lines).toHaveCount(8);
    expect(
      await lines.evaluateAll((each) => each.some((line) => /\r/.test(line.textContent!))),
    ).toBe(false);
    await expect(lines.nth(2).locator(".ln")).toHaveText("3");
    await expect(lines.nth(2).locator(".lc")).toHaveText('Use the stile"');
  });
});

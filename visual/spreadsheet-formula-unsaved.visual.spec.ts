// A spreadsheet's formula with no saved result (#6464), beside a blank, a zero and a formula whose
// saved result is zero: the cell says so, through sorting, filtering and choosing another sheet, and
// nothing of it is copied. At 1440 and phone width, dark and light. The scene is `artifact-sheet`
// (apps/desktop/src/fixture/bot-files.ts); its answer to the file's read carries a made-up workbook
// built here in plain code.
import { test, type Page } from "@playwright/test";
import { zip } from "../packages/ui/test/docx-fixtures.ts";
import { sheetXml, workbookFiles } from "../packages/ui/test/xlsx-fixtures.ts";
import {
  contextFor,
  expect,
  openFixture,
  OTTO_DISK,
  pictureOnly,
  settle,
  SIZES,
  THEMES,
} from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.phone)!;

const words = (...cells: string[]) => cells.map((inline) => ({ inline }));
/** Stands for the result a formula hasn't saved: taken out of the sheet's XML below. */
const NONE = "471365";
const FEES = sheetXml(
  [
    words("Shipment", "Units", "Fee", "State"),
    [...words("East unpriced"), { n: "2" }, null, ...words("quote pending")],
    [...words("West covered"), { n: "3" }, { n: "0" }, ...words("waived")],
    [...words("East balance"), { n: "4" }, { n: "0", f: "B4-4" }, ...words("calculated")],
    [...words("East twin"), { n: "5" }, null, ...words("unconfirmed")],
    [...words("East twin"), { n: "5" }, { n: NONE, f: "B6*3" }, ...words("unconfirmed")],
    [...words("East rush"), { n: "6" }, { n: "18", f: "B7*3" }, ...words("rush")],
    [...words("West merged"), { n: "7" }, { n: NONE, f: "B8*3" }, { n: NONE, f: "B8*4" }],
  ],
  ["C8:D8"],
).replaceAll(`<v>${NONE}</v>`, "");
const RATES = sheetXml([words("Service", "Fee per unit"), [...words("Standard"), { n: "2" }]]);
const BYTES = zip(
  workbookFiles({
    sheets: [
      { name: "Dispatch", xml: FEES },
      { name: "Rates", xml: RATES },
    ],
    strings: [],
  }),
);
/** #6554: nothing but a formula with no saved result in the last column, nor in the last row. */
const EDGES = zip(
  workbookFiles({
    sheets: [
      {
        name: "Dispatch",
        xml: sheetXml([
          words("Shipment", "Units"),
          [...words("East"), { n: "2" }, { n: NONE, f: "B2*3" }],
          [...words("West"), { n: "3" }],
          [null, { n: NONE, f: "SUM(B2:B3)" }],
        ]).replaceAll(`<v>${NONE}</v>`, ""),
      },
    ],
    strings: [],
  }),
);

const LABEL = "Formula with no saved result";
const reader = (page: Page) => page.getByTestId("artifact-reader");
const table = (page: Page) => reader(page).getByTestId("artifact-table");
const marked = (page: Page) => table(page).getByRole("gridcell", { name: LABEL, exact: true });
const cell = (page: Page, row: number, column: number) =>
  table(page).locator(`[data-cell="${row}:${column}"]`);
const clipboard = async (page: Page) =>
  (await page.evaluate(() => navigator.clipboard.readText())).replace(/\r\n/g, "\n");

/** The workbook open in the reader, its bytes in place of the scene's own. */
async function show(page: Page, theme: "dark" | "light" = "dark", workbook = BYTES, rows = 7) {
  await openFixture(page, `scene=artifact-sheet&${OTTO_DISK}&panel=closed`, theme);
  await page.evaluate(
    ({ data, bytes }) => {
      type Read = { status: string; transfer?: object };
      type Fixture = { invoke(command: { type: string }): Promise<Read> };
      const fixture = (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture;
      const invoke = fixture.invoke.bind(fixture);
      fixture.invoke = async (command) => {
        const answer = await invoke(command);
        return command.type === "readChatFile" && answer.status === "content"
          ? { ...answer, bytes, transfer: { ...answer.transfer, chunks: 1, data } }
          : answer;
      };
    },
    { data: Buffer.from(workbook).toString("base64"), bytes: workbook.length },
  );
  const opener = page
    .getByTestId("bot-file")
    .filter({ has: page.getByText("trail-budget.xlsx", { exact: true }) })
    .locator(".bot-file-open");
  await opener.scrollIntoViewIfNeeded();
  await opener.click();
  await expect(table(page).locator("tbody tr")).toHaveCount(rows);
}

/** Nothing hovered or focused, and the frame drawn. */
async function still(page: Page) {
  await page.mouse.move(0, 0);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await settle(page);
}

for (const size of [WIDE, PHONE])
  for (const theme of THEMES)
    test.describe(`formula with no saved result ${theme} ${size.name}`, () => {
      test.use(contextFor(size, theme));

      test(`#6464: a formula with no saved result says so beside a blank and two zeros, ${theme} ${size.name}`, async ({
        page,
      }) => {
        await show(page, theme);
        await expect(marked(page)).toHaveCount(2);
        await expect(marked(page).first()).toHaveText("No saved result");
        await expect(cell(page, 0, 2)).toBeEmpty();
        await expect(cell(page, 1, 2)).toHaveText("0");
        await expect(cell(page, 2, 2)).toHaveText("0");
        await still(page);
        await expect(page).toHaveScreenshot(`sheet-formula-unsaved-${theme}-${size.name}.png`);
      });

      test(`#6554: a formula with no saved result shows alone in the last column and the last row, ${theme} ${size.name}`, async ({
        page,
      }) => {
        await show(page, theme, EDGES, 3);
        await expect(marked(page)).toHaveCount(2);
        for (const [row, column] of [
          [0, 2],
          [2, 1],
        ] as const) {
          await expect(cell(page, row, column)).toHaveAccessibleName(LABEL);
          await expect(cell(page, row, column)).toHaveText("No saved result");
        }
        for (const [row, column] of [
          [1, 2],
          [2, 0],
          [2, 2],
        ] as const)
          await expect(cell(page, row, column)).toBeEmpty();
        await still(page);
        await pictureOnly(page).toHaveScreenshot(`sheet-formula-edges-${theme}-${size.name}.png`);
      });
    });

test.describe("formula with no saved result behaviour", () => {
  test.use({ ...contextFor(WIDE, "dark"), permissions: ["clipboard-read", "clipboard-write"] });

  test("#6464: the mark stays with its own row through sorting, filtering and another sheet, twins and merged cells included", async ({
    page,
  }) => {
    await show(page);
    // Of two rows with the same text, only the one whose fee is a formula is marked.
    await expect(cell(page, 3, 2)).toBeEmpty();
    await expect(cell(page, 4, 2)).toHaveAccessibleName(LABEL);
    // A merged range is marked in its first cell alone.
    await expect(cell(page, 6, 2)).toHaveAccessibleName(LABEL);
    await expect(cell(page, 6, 3)).toBeEmpty();

    const units = table(page).getByRole("columnheader", { name: "Units", exact: true });
    await units.getByRole("button").click();
    await units.getByRole("button").click();
    const fees = () => table(page).locator("tbody td:nth-child(3)").allTextContents();
    expect(await fees()).toEqual(["No saved result", "18", "", "No saved result", "0", "0", ""]);
    await reader(page).getByRole("textbox", { name: "Filter rows" }).fill("east");
    expect(await fees()).toEqual(["18", "", "No saved result", "0", ""]);

    const sheets = reader(page).getByRole("tablist", { name: "Sheets" });
    await sheets.getByRole("tab", { name: "Rates" }).click();
    await expect(table(page).locator("tbody tr")).toHaveCount(1);
    await expect(marked(page)).toHaveCount(0);
    await sheets.getByRole("tab", { name: "Dispatch" }).click();
    await expect(marked(page)).toHaveCount(1);
    expect(await fees()).toEqual(["18", "", "No saved result", "0", ""]);

    // The words are the preview's own: a filter doesn't find them.
    await reader(page).getByRole("textbox", { name: "Filter rows" }).fill("saved");
    await expect(table(page).locator("tbody tr")).toHaveCount(0);
  });

  test("#6464: a copied table, copied cells and copied text keep the stored values, with none of the preview's words", async ({
    page,
  }) => {
    await show(page);
    await expect(marked(page)).toHaveCount(2);
    await reader(page).getByRole("button", { name: "Copy table" }).click();
    await page.getByRole("menuitem", { name: "Copy as Markdown table" }).click();
    await expect.poll(() => clipboard(page)).toMatch(/^\| Shipment/);
    expect(await clipboard(page)).toBe(
      [
        "| Shipment | Units | Fee | State |",
        "| --- | --- | --- | --- |",
        "| East unpriced | 2 |  | quote pending |",
        "| West covered | 3 | 0 | waived |",
        "| East balance | 4 | 0 | calculated |",
        "| East twin | 5 |  | unconfirmed |",
        "| East twin | 5 |  | unconfirmed |",
        "| East rush | 6 | 18 | rush |",
        "| West merged | 7 |  |  |",
      ].join("\n"),
    );

    await cell(page, 2, 1).click();
    await cell(page, 4, 3).click({ modifiers: ["Shift"] });
    await reader(page).getByRole("button", { name: "Copy cells" }).click();
    await expect.poll(() => clipboard(page)).toMatch(/^4\t/);
    expect(await clipboard(page)).toBe("4\t0\tcalculated\n5\t\tunconfirmed\n5\t\tunconfirmed");
    const html = await page.evaluate(async () => {
      const [item] = await navigator.clipboard.read();
      return (await item!.getType("text/html")).text();
    });
    expect(html).toContain("<tr><td>5</td><td></td><td>unconfirmed</td></tr>");
    expect(html).not.toContain("saved");

    // The page's own text selection leaves the words out too.
    await page.keyboard.press("Escape");
    await table(page).evaluate((element) => getSelection()!.selectAllChildren(element));
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press("ControlOrMeta+C");
    await expect.poll(() => clipboard(page)).toContain("East twin");
    expect(await clipboard(page)).not.toContain("saved");
  });
});

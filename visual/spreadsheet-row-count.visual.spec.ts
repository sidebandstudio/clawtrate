// A spreadsheet whose rows give their numbers in single quotes, opened in the Work pane (F-651):
// a row far below the first is drawn in its own row, as it is with double quotes. Dark, at 1440
// and phone width. The scene is `artifact-sheet` (apps/desktop/src/fixture/bot-files.ts); its
// answer to the file's read carries a made-up workbook built here in plain code.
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
} from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.phone)!;

/** A heading in A1 and one reading in A10, nothing between: each row's number in single quotes. */
const GAUGE = `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r='1'><c r="A1" t="inlineStr"><is><t>Level (m)</t></is></c></row><row r='10'><c r="A10"><v>1.84</v></c></row></sheetData></worksheet>`;
const BYTES = zip(workbookFiles({ sheets: [{ name: "Gauge", xml: GAUGE }], strings: [] }));

const reader = (page: Page) => page.getByTestId("artifact-reader");
const table = (page: Page) => reader(page).getByTestId("artifact-table");
const opener = (page: Page, name: string) =>
  page
    .getByTestId("bot-file")
    .filter({ has: page.getByText(name, { exact: true }) })
    .locator(".bot-file-open");

/** The fixture's own answer to a file's read, with this workbook's bytes in place of its own. */
async function readsGauge(page: Page, workbook = BYTES) {
  await page.evaluate(
    ({ data, bytes }) => {
      type Read = { status: string; bytes?: number; transfer?: object };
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
}

for (const size of [WIDE, PHONE]) {
  test.describe(`spreadsheet row count ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("#1903: a text-only sheet centres the chart message below its controls", async ({
      page,
    }) => {
      const sheets = [
        { name: "Crews", xml: sheetXml([[{ inline: "Crew" }], [{ inline: "North" }]]) },
        { name: "Gauge", xml: GAUGE },
      ];
      await openFixture(page, `scene=artifact-sheet&${OTTO_DISK}&panel=closed`, "dark");
      await readsGauge(page, zip(workbookFiles({ sheets, strings: [] })));
      await opener(page, "gauge-log.xlsx").click();
      await reader(page).getByTestId("table-seen-chart").click();
      const message = reader(page).locator(".chart-none");
      await expect(message).toHaveText("This table has no column of numbers to chart.");
      await page.mouse.move(0, 0);
      await settle(page);
      await pictureOnly(page).toHaveScreenshot(`chart-none-sheet-dark-${size.name}.png`);
      const offset = await message.evaluate((element) => {
        const pane = element.closest(".work-sections")!;
        const { left, right, bottom } = pane.getBoundingClientRect();
        const end = bottom - parseFloat(getComputedStyle(pane).paddingBottom);
        const controls = element.parentElement!.querySelector(".table-filter")!;
        const top = controls.getBoundingClientRect().bottom;
        const box = element.getBoundingClientRect();
        return {
          x: (box.left + box.right - left - right) / 2,
          y: (box.top + box.bottom - top - end) / 2,
        };
      });
      expect(Math.abs(offset.x)).toBeLessThan(2);
      expect(Math.abs(offset.y)).toBeLessThan(6);
      await expect(message).toHaveCSS("text-align", "center");
    });

    test("#1531: the reader shows rows numbered by their cells and warns when only blank rows fit", async ({
      page,
    }) => {
      const sheets = [
        { name: "Gauge", xml: GAUGE.replace(/<row r='\d+'>/g, "<row>") },
        {
          name: "Later",
          xml: sheetXml([...Array.from({ length: 500 }, () => []), [{ n: "1.84" }]]),
        },
      ];
      await openFixture(page, `scene=artifact-sheet&${OTTO_DISK}&panel=closed`, "dark");
      await readsGauge(page, zip(workbookFiles({ sheets, strings: [] })));
      await opener(page, "gauge-log.xlsx").click();
      await expect(table(page).locator("tbody tr")).toHaveCount(9);
      await expect(table(page).locator("tbody tr").last()).toHaveText("1.84");
      await reader(page).getByRole("tab", { name: "Later" }).click();
      await expect(reader(page).getByTestId("xlsx-empty")).toHaveText(
        "The first 500 rows have no values to show. Save gives the whole file.",
      );
      await page.mouse.move(0, 0);
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      await settle(page);
      await expect(page).toHaveScreenshot(`sheet-blank-preview-dark-${size.name}.png`);
    });

    test("F-651: a row numbered in single quotes far below the first is drawn in its own row", async ({
      page,
    }) => {
      await openFixture(page, `scene=artifact-sheet&${OTTO_DISK}&panel=closed`, "dark");
      await readsGauge(page);
      await opener(page, "gauge-log.xlsx").scrollIntoViewIfNeeded();
      await opener(page, "gauge-log.xlsx").click();
      await expect(reader(page)).toHaveAttribute("data-state", "content");
      await expect(reader(page)).toHaveAttribute("data-body", "xlsx");
      await page.mouse.move(0, 0);
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      await expect(table(page).locator("thead")).toHaveText("Level (m)");
      // Rows 2 to 9 are empty; row 10's reading is the ninth under the heading, and in view.
      const rows = table(page).locator("tbody tr");
      await expect(rows).toHaveText([...Array.from({ length: 8 }, () => ""), "1.84"]);
      await rows.last().scrollIntoViewIfNeeded();
      await expect(rows.last()).toBeInViewport();
      await expect(reader(page).locator(".table-count")).toHaveText("9 rows");
      await expect(reader(page).getByTestId("artifact-cut")).toHaveCount(0);
      await settle(page);
    });
  });
}

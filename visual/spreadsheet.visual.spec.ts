// A spreadsheet a bot hands over, opened in the Work pane (F-651): the budget just opened, its
// second sheet, the line over the table, a sheet longer than the table draws, and one that can't
// be read. Sorting and filtering are the table view's own. Dark, at 1440 and phone width. The
// scene is `artifact-sheet` (apps/desktop/src/fixture/bot-files.ts); its workbooks are made up and
// built in plain code (packages/ui/test/xlsx-fixtures.ts).
import { test, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, settle, SIZES } from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.phone)!;

const open = (page: Page) =>
  openFixture(page, `scene=artifact-sheet&${OTTO_DISK}&panel=closed`, "dark");
const reader = (page: Page) => page.getByTestId("artifact-reader");
const table = (page: Page) => reader(page).getByTestId("artifact-table");
const sheets = (page: Page) => reader(page).getByRole("tablist", { name: "Sheets" });
const opener = (page: Page, name: string) =>
  page
    .getByTestId("bot-file")
    .filter({ has: page.getByText(name, { exact: true }) })
    .locator(".bot-file-open");

/** Open `name` in the pane and wait for it, with nothing hovered or focused. */
async function show(page: Page, name: string, body: "xlsx" | "none") {
  await opener(page, name).scrollIntoViewIfNeeded();
  await opener(page, name).click();
  await expect(reader(page)).toHaveAttribute("data-state", "content");
  await expect(reader(page)).toHaveAttribute("data-body", body);
  await rest(page);
}

async function rest(page: Page) {
  await page.mouse.move(0, 0);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await settle(page);
}

for (const size of [WIDE, PHONE]) {
  test.describe(`spreadsheet ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("F-651: a workbook just opened shows its first sheet, the line over it and its sheets", async ({
      page,
    }) => {
      await open(page);
      await show(page, "trail-budget.xlsx", "xlsx");
      await expect(sheets(page).getByRole("tab")).toHaveText(["Costs", "Hours"]);
      await expect(sheets(page).getByRole("tab", { name: "Costs" })).toHaveAttribute(
        "aria-selected",
        "true",
      );
      await expect(reader(page).getByTestId("xlsx-left")).toHaveText(
        "Formulas are shown as their saved results. This preview leaves out its charts and hidden sheets.",
      );
      await expect(table(page).locator("tbody tr").first()).toContainText("2026-05-15");
      await expect(page).toHaveScreenshot(`sheet-budget-dark-${size.name}.png`);
    });

    test("F-651: its second sheet", async ({ page }) => {
      await open(page);
      await show(page, "trail-budget.xlsx", "xlsx");
      await sheets(page).getByRole("tab", { name: "Hours" }).click();
      await expect(table(page).locator("tbody tr").first()).toContainText("2026-06-06 07:30");
      await rest(page);
      await expect(page).toHaveScreenshot(`sheet-second-dark-${size.name}.png`);
    });

    test("F-651: a sheet longer than the table draws says how many of how many", async ({
      page,
    }) => {
      await open(page);
      await show(page, "gauge-log.xlsx", "xlsx");
      await expect(reader(page).getByTestId("artifact-cut")).toHaveText(
        "This preview shows the first 499 of 639 rows, the most it shows; Download gives the whole file.",
      );
      await expect(page).toHaveScreenshot(`sheet-cut-dark-${size.name}.png`);
    });

    test("F-651: a workbook that can't be read falls back to its facts and one sentence", async ({
      page,
    }) => {
      await open(page);
      await show(page, "old-rota.xlsx", "none");
      await expect(reader(page).getByTestId("artifact-cannot")).toContainText(
        "This spreadsheet can't be shown here. Download saves it as it is.",
      );
      await expect(page).toHaveScreenshot(`sheet-fallback-dark-${size.name}.png`);
    });
  });
}

test.describe("spreadsheet behaviour", () => {
  test.use(contextFor(WIDE, "dark"));

  test("F-651: sheets are chosen by press or arrow, each kept while the file is open, and the table view's sort works on a sheet", async ({
    page,
  }) => {
    await open(page);
    await show(page, "trail-budget.xlsx", "xlsx");
    const about = reader(page).getByRole("button", { name: "About trail-budget.xlsx" });
    await about.click();
    await expect(reader(page).locator(".info-tip-card")).toContainText(/Type\s*Spreadsheet/);
    await about.click();
    // Arrows move between the sheets, as between Preview and Source.
    await sheets(page).getByRole("tab", { name: "Costs" }).focus();
    // The sheet shown is the tabs' panel, named by the tab chosen.
    await expect(reader(page).getByRole("tabpanel", { name: "Costs" })).toBeVisible();
    await page.keyboard.press("ArrowRight");
    await expect(sheets(page).getByRole("tab", { name: "Hours" })).toBeFocused();
    await expect(reader(page).getByRole("tabpanel", { name: "Hours" })).toBeVisible();
    await expect(sheets(page).getByRole("tab", { name: "Hours" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await page.keyboard.press("ArrowLeft");
    await expect(sheets(page).getByRole("tab", { name: "Costs" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    // Sorting by Cost, then Hours and back: Costs is still the sheet shown.
    const cost = table(page).getByRole("columnheader", { name: "Cost", exact: true });
    await cost.getByRole("button").click();
    await expect(cost).toHaveAttribute("aria-sort", "ascending");
    expect(await table(page).locator("tbody tr td:nth-child(3)").allTextContents()).toEqual([
      "9.6",
      "38",
      "64",
      "111.6",
    ]);
    await sheets(page).getByRole("tab", { name: "Hours" }).click();
    await sheets(page).getByRole("tab", { name: "Costs" }).click();
    await expect(table(page).locator("thead")).toContainText("Cost");
    // Nothing in a cell is markup, and nothing was fetched to show it.
    await expect(reader(page).locator("script, iframe, object, embed, img")).toHaveCount(0);
  });
});

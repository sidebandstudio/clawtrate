// A table seen as a chart (#1370, F-640): bars of the trail log's distances by leg, a line of a
// sheet's costs along its dates, a value shown under the pointer, and a table with nothing to
// chart. Dark, at 1440 and phone width, its choices also at 320; then the values stepped through with the arrow keys. The
// tables are made up (apps/desktop/src/fixture/bot-tables.ts, packages/ui/test/xlsx-fixtures.ts).
import { test, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, settle, SIZES } from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.phone)!;
const NARROW = { name: "320", width: 320, height: 568, phone: true };

const reader = (page: Page) => page.getByTestId("artifact-reader");
const chart = (page: Page) => reader(page).getByTestId("table-chart");
const box = (page: Page) => reader(page).getByTestId("chart-box");

/** The scene, a file of it open in the reader, and its chart shown. */
async function chartOf(
  page: Page,
  scene: string,
  name: string,
  body: "table" | "xlsx",
  theme: "dark" | "light" = "dark",
) {
  await openFixture(page, `scene=${scene}&${OTTO_DISK}&panel=closed`, theme);
  const opener = page
    .getByTestId("bot-file")
    .filter({ has: page.getByText(name, { exact: true }) })
    .locator(".bot-file-open");
  await opener.scrollIntoViewIfNeeded();
  await opener.click();
  await expect(reader(page)).toHaveAttribute("data-body", body);
  await reader(page).getByTestId("table-seen-chart").first().click();
}

for (const size of [WIDE, PHONE]) {
  test.describe(`table chart ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("F-640: bars of the trail log's distances by leg match their baseline", async ({
      page,
    }) => {
      await chartOf(page, "artifact-table", "trail-log.csv", "table");
      // The first choices: bars, by the first text column, of the first column of numbers.
      await expect(chart(page).getByRole("radio", { name: "Bars" })).toHaveAttribute(
        "aria-checked",
        "true",
      );
      await expect(chart(page).getByRole("combobox")).toHaveValue("0");
      await expect(
        chart(page).getByRole("button", { name: "km values", exact: true }),
      ).toHaveAttribute("aria-pressed", "true");
      await expect(box(page).locator("rect.chart-mark")).toHaveCount(12);
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`chart-bars-dark-${size.name}.png`);
    });

    test("F-640: a value shown under the pointer matches its baseline", async ({ page }) => {
      await chartOf(page, "artifact-table", "trail-log.csv", "table");
      const bars = box(page).locator("rect.chart-mark");
      const third = (await bars.nth(2).boundingBox())!;
      await page.mouse.move(third.x + third.width / 2, third.y + third.height / 2);
      await expect(box(page).getByTestId("chart-tip")).toHaveText(/^L10\s*km: 21\.4$/);
      await settle(page);
      await expect(page).toHaveScreenshot(`chart-value-dark-${size.name}.png`);
    });

    test("F-640: a line of a sheet's costs along its dates matches its baseline", async ({
      page,
    }) => {
      await chartOf(page, "artifact-sheet", "trail-budget.xlsx", "xlsx");
      await chart(page).getByRole("radio", { name: "Line" }).click();
      await expect(chart(page).getByRole("combobox")).toHaveValue("3");
      await chart(page).getByRole("button", { name: "Cost values", exact: true }).click();
      await chart(page).getByRole("button", { name: "Count values", exact: true }).click();
      await expect(box(page).locator("path.chart-line")).toHaveCount(1);
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`chart-line-dark-${size.name}.png`);
    });

    test("F-640: a table with nothing to chart says so, and matches its baseline", async ({
      page,
    }) => {
      await chartOf(page, "artifact-chart", "crew-rota.csv", "table");
      await expect(reader(page).locator(".chart-none")).toHaveText(
        "This table has no column of numbers to chart.",
      );
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`chart-none-dark-${size.name}.png`);
    });
  });
}

test.describe("table chart 320", () => {
  test.use(contextFor(NARROW, "dark"));

  test("#1593 F-640: the chart's choices at 320 are named by what they are, each in the pane, and match their baseline", async ({
    page,
  }) => {
    await chartOf(page, "artifact-table", "trail-log.csv", "table");
    // "By" on screen; its full name says which axis. The toggles are named as the values drawn.
    await expect(chart(page).getByText("By", { exact: true })).toBeVisible();
    await expect(chart(page).getByRole("combobox", { name: "By category" })).toHaveValue("0");
    const values = chart(page).getByRole("group", { name: "Values drawn" }).getByRole("button");
    await expect(values).toHaveText(["km", "climb_m"]);
    await expect(values.first()).toHaveAccessibleName("km values");
    await expect(values.nth(1)).toHaveAccessibleName("climb_m values");
    // Every choice whole, within the pane's width.
    const width = page.viewportSize()!.width;
    for (const control of await chart(page).locator(".chart-controls :is(button, select)").all()) {
      const at = (await control.boundingBox())!;
      expect(at.x).toBeGreaterThanOrEqual(0);
      expect(at.x + at.width).toBeLessThanOrEqual(width);
    }
    await page.mouse.move(0, 0);
    await settle(page);
    await expect(page).toHaveScreenshot("chart-bars-dark-320.png");
    // A line goes along an axis, and says so.
    await chart(page).getByRole("radio", { name: "Line" }).click();
    await expect(chart(page).getByText("Along", { exact: true })).toBeVisible();
    await expect(
      chart(page).getByRole("combobox", { name: "Along the horizontal axis" }),
    ).toBeVisible();
  });
});

test.describe("table chart light", () => {
  test.use(contextFor(WIDE, "light"));

  test("F-640: bars of two series, in light, match their baseline", async ({ page }) => {
    await chartOf(page, "artifact-table", "trail-log.csv", "table", "light");
    await chart(page).getByRole("button", { name: "climb_m values", exact: true }).click();
    await expect(box(page).locator("rect.chart-mark")).toHaveCount(23);
    await expect(chart(page).locator(".chart-legend li")).toHaveText(["km", "climb_m"]);
    await page.mouse.move(0, 0);
    await settle(page);
    await expect(page).toHaveScreenshot("chart-bars-two-light-1440.png");
  });
});

test.describe("table chart behaviour", () => {
  test.use(contextFor(WIDE, "dark"));

  test("F-640: the arrow keys step through the values, the filter and sort are the chart's too, and the table is one press away", async ({
    page,
  }) => {
    await chartOf(page, "artifact-table", "trail-log.csv", "table");
    await box(page).focus();
    await page.keyboard.press("ArrowRight");
    await expect(box(page).getByTestId("chart-tip")).toHaveText(/^L1\s*km: 0$/);
    await page.keyboard.press("ArrowRight");
    await expect(box(page).getByTestId("chart-tip")).toHaveText(/^L2\s*km: 3\.1$/);
    await page.keyboard.press("End");
    await expect(box(page).getByTestId("chart-tip")).toHaveText(/^L12\s*km: 24\.2$/);
    await page.keyboard.press("Escape");
    await expect(box(page).getByTestId("chart-tip")).toHaveCount(0);
    // The text alternative is the chart's data as a short table.
    await expect(reader(page).locator(".chart-area table caption")).toHaveText(
      "trail-log.csv: km by leg",
    );
    await expect(reader(page).locator(".chart-area table tbody tr")).toHaveCount(12);
    // The filter keeps the bars of the rows it keeps.
    await reader(page).getByRole("textbox", { name: "Filter rows" }).fill("rock");
    await expect(box(page).locator("rect.chart-mark")).toHaveCount(2);
    // A gap is a gap: the climb of L11 is empty, so its bar isn't drawn, never as zero.
    await reader(page).getByRole("textbox", { name: "Filter rows" }).fill("");
    await chart(page).getByRole("button", { name: "km values", exact: true }).click();
    await chart(page).getByRole("button", { name: "climb_m values", exact: true }).click();
    await chart(page).getByRole("button", { name: "km values", exact: true }).click();
    await expect(box(page).locator("rect.chart-mark")).toHaveCount(11);
    // Back to the table, as it was.
    await reader(page).getByTestId("table-seen-table").click();
    await expect(chart(page)).toHaveCount(0);
    await expect(reader(page).getByTestId("artifact-table")).toBeVisible();
    // And the chart as it was left: the choice is kept while the file is open.
    await reader(page).getByTestId("table-seen-chart").click();
    await expect(
      chart(page).getByRole("button", { name: "climb_m values", exact: true }),
    ).toHaveAttribute("aria-pressed", "true");
  });

  test("F-640: Escape in the chart with nothing to clear goes back to the table, focus on its tab, and the file stays open", async ({
    page,
  }) => {
    await chartOf(page, "artifact-table", "trail-log.csv", "table");
    await box(page).focus();
    await page.keyboard.press("Escape");
    await expect(chart(page)).toHaveCount(0);
    await expect(reader(page).getByTestId("table-seen-table")).toBeFocused();
    await expect(reader(page).getByTestId("artifact-table")).toBeVisible();
    await expect(reader(page)).toHaveAttribute("data-body", "table");
    // From the choices too.
    await reader(page).getByTestId("table-seen-chart").click();
    await chart(page).getByRole("radio", { name: "Bars" }).focus();
    await page.keyboard.press("Escape");
    await expect(chart(page)).toHaveCount(0);
    await expect(reader(page)).toHaveAttribute("data-body", "table");
  });
});

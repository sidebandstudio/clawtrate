// A table seen as a chart (#1370, F-640): bars of the trail log's distances by leg, a line of a
// sheet's costs along its dates, a value shown under the pointer, and a table with nothing to
// chart. Dark, at 1440 and phone width, its choices also at 320; then the values stepped through with the arrow keys. The
// tables are made up (apps/desktop/src/fixture/bot-tables.ts, packages/ui/test/xlsx-fixtures.ts).
import type { BridgeCommand, ClawtrateBridge } from "../packages/core/src/index.ts";
import { test, type Page } from "@playwright/test";
import { pickFrom } from "../e2e/pick-from.ts";
import { TRAIL_LOG } from "../apps/desktop/src/fixture/bot-tables.ts";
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
const NARROW = { name: "320", width: 320, height: 568, phone: true };

const reader = (page: Page) => page.getByTestId("artifact-reader");
const chart = (page: Page) => reader(page).getByTestId("table-chart");
/** The column the bars or the line go by. */
const column = (page: Page) =>
  chart(page).getByRole("button", { name: /^(By category|Along the horizontal axis): / });
const box = (page: Page) => reader(page).getByTestId("chart-box");

/** Two hundred trails with names of a usual length: more bars than fit, and labels wider than one. */
const TRAILS = ["Ridge over the quarry", "Lake car park", "Fern gully", "Summit by the old road"];
const MANY_TRAILS = [
  "trail,km out,km back,day",
  ...Array.from(
    { length: 200 },
    (_, row) => `${TRAILS[row % 4]} ${row + 1},${row % 23},${row % 17},${row + 1}`,
  ),
  "",
].join("\n");

/** The trail log read as `text` instead, by the fixture's own answer with its bytes replaced. */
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

/** The scene, a file of it open in the reader, and its chart shown; the log read as `text` instead. */
async function chartOf(
  page: Page,
  scene: string,
  name: string,
  body: "table" | "xlsx",
  theme: "dark" | "light" = "dark",
  text?: string,
) {
  await openFixture(page, `scene=${scene}&${OTTO_DISK}&panel=closed`, theme);
  if (text !== undefined) await readAs(page, text);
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
      await expect(column(page)).toHaveAccessibleName("By category: leg");
      await expect(
        chart(page).getByRole("button", { name: "km values", exact: true }),
      ).toHaveAttribute("aria-pressed", "true");
      await expect(box(page).locator("rect.chart-mark")).toHaveCount(12);
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`chart-bars-dark-${size.name}.png`);
      await column(page).click();
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`chart-columns-dark-${size.name}.png`);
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
      await expect(column(page)).toHaveAccessibleName("Along the horizontal axis: Ordered");
      await chart(page).getByRole("button", { name: "Cost values", exact: true }).click();
      await chart(page).getByRole("button", { name: "Count values", exact: true }).click();
      await expect(box(page).locator("path.chart-line")).toHaveCount(1);
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`chart-line-dark-${size.name}.png`);
    });

    test("#1584: year marks on a line chart include years 0 to 99", async ({ page }) => {
      const text = "date,count\n0000-01-01,8\n0040-01-01,16\n0099-01-01,12\n";
      await chartOf(page, "artifact-table", "trail-log.csv", "table", "dark", text);
      await expect(box(page).locator("path.chart-line")).toHaveCount(1);
      await page.mouse.move(0, 0);
      await settle(page);
      // The SVG is hidden from the text record, which reads the table instead.
      await pictureOnly(page).toHaveScreenshot(`chart-early-years-dark-${size.name}.png`);
      await expect(box(page).locator(".chart-svg > text.chart-tick")).toHaveText([
        "0",
        "20",
        "40",
        "60",
        "80",
      ]);
    });

    test("#1584: a line with more rows than fit explains which end of the axis it draws", async ({
      page,
    }) => {
      const text = [
        "north,day,south,east,west",
        ...Array.from({ length: 252 }, (_, row) => `1,${252 - row},2,3,4`),
      ].join("\n");
      await chartOf(page, "artifact-table", "trail-log.csv", "table", "dark", text);
      await chart(page).getByRole("radio", { name: "Line" }).click();
      await expect(column(page)).toHaveAccessibleName("Along the horizontal axis: day");
      for (const name of ["south", "east", "west"])
        await chart(page)
          .getByRole("button", { name: `${name} values`, exact: true })
          .click();
      const days = chart(page).locator("tbody th");
      await expect(days).toHaveCount(250);
      await expect(days.first()).toHaveText("1");
      await expect(days.last()).toHaveText("250");
      await settle(page);
      await expect(chart(page).locator(".reader-why")).toHaveScreenshot(
        `chart-cut-dark-${size.name}.png`,
      );
    });

    test("#1584: more bars than fit stay apart and scroll sideways, the scale and the value shown in view", async ({
      page,
    }) => {
      await chartOf(page, "artifact-table", "trail-log.csv", "table", "dark", MANY_TRAILS);
      const bars = box(page).locator("rect.chart-mark");
      const [first, second] = [await bars.nth(0).boundingBox(), await bars.nth(1).boundingBox()];
      expect(first!.width).toBeGreaterThanOrEqual(3.9);
      expect(second!.x).toBeGreaterThan(first!.x + first!.width);
      const scroll = box(page).locator(".chart-scroll");
      const scrolled = () => scroll.evaluate((element) => element.scrollLeft);
      expect(
        await scroll.evaluate((element) => element.scrollWidth - element.clientWidth),
      ).toBeGreaterThan(0);
      expect(await scrolled()).toBe(0);
      const tip = box(page).getByTestId("chart-tip");
      // The first label is whole: inside the box, and under the scale's end, not behind it.
      const label = box(page).locator(".chart-svg > text.chart-tick").first();
      const edge = (await box(page).boundingBox())!;
      const words = (await label.boundingBox())!;
      const scale = (await box(page).locator(".chart-scale svg").boundingBox())!;
      expect(words.x).toBeGreaterThanOrEqual(edge.x);
      expect(words.y).toBeGreaterThanOrEqual(scale.y + scale.height - 1);
      // Over the scale, the pointer names no value.
      await page.mouse.move(scale.x + scale.width / 2, scale.y + scale.height / 2);
      await expect(tip).toHaveCount(0);
      await page.mouse.move(scale.x + scale.width + 20, scale.y + scale.height / 2);
      await expect(tip).toBeVisible();
      await page.mouse.move(0, 0);
      await expect(tip).toHaveCount(0);
      // The last value by the keys: its bar, the scale and what it says are in the box.
      await box(page).focus();
      await page.keyboard.press("End");
      await expect.poll(scrolled).toBeGreaterThan(0);
      const at = (await box(page).boundingBox())!;
      for (const inside of [
        box(page).locator("rect.chart-on"),
        box(page).locator(".chart-scale svg"),
        box(page).locator(".chart-svg > text.chart-tick").last(),
        tip,
      ]) {
        const its = (await inside.boundingBox())!;
        expect(its.x).toBeGreaterThanOrEqual(at.x - 0.5);
        expect(its.x + its.width).toBeLessThanOrEqual(at.x + at.width + 0.5);
      }
      // What it says is on two lines, beside its bar.
      const says = (await tip.boundingBox())!;
      const on = (await box(page).locator("rect.chart-on").boundingBox())!;
      expect(says.height).toBeLessThan(80);
      expect(says.y + says.height).toBeLessThanOrEqual(at.y + at.height);
      expect(on.x - (says.x + says.width)).toBeGreaterThanOrEqual(0);
      expect(on.x - (says.x + says.width)).toBeLessThan(16);
      // The pointer names the bar it is on, scrolled as the chart is.
      const last = (await box(page).locator("rect.chart-on").boundingBox())!;
      const said = await tip.textContent();
      await page.keyboard.press("Home");
      await expect.poll(scrolled).toBe(0);
      await page.keyboard.press("End");
      await page.mouse.move(last.x + last.width / 2, at.y + at.height / 2);
      await expect(tip).toHaveText(said!);
      await settle(page);
      await expect(page).toHaveScreenshot(`chart-dense-dark-${size.name}.png`);
    });

    test("F-640 #1903: a table with nothing to chart centres the message below the controls", async ({
      page,
    }) => {
      await chartOf(page, "artifact-chart", "crew-rota.csv", "table");
      const message = reader(page).locator(".chart-none");
      await expect(message).toHaveText("This table has no column of numbers to chart.");
      await page.mouse.move(0, 0);
      await settle(page);
      // Measure the words, since the paragraph itself can fill the width.
      const offset = await message.evaluate((element) => {
        const range = document.createRange();
        range.selectNodeContents(element);
        const words = range.getBoundingClientRect();
        const pane = element.closest(".work-sections")!;
        const { left, right, bottom } = pane.getBoundingClientRect();
        const controls = element.parentElement!.querySelector(".table-filter")!;
        const top = controls.getBoundingClientRect().bottom;
        const end = bottom - parseFloat(getComputedStyle(pane).paddingBottom);
        return {
          x: (words.left + words.right - left - right) / 2,
          y: (words.top + words.bottom - top - end) / 2,
        };
      });
      expect(Math.abs(offset.x)).toBeLessThan(2);
      expect(Math.abs(offset.y)).toBeLessThan(6);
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
    await expect(column(page)).toHaveAccessibleName("By category: leg");
    // A press on "By" puts the keyboard in the choice, and opens nothing.
    await chart(page).getByText("By", { exact: true }).click();
    await expect(column(page)).toBeFocused();
    await expect(page.getByRole("menu")).toHaveCount(0);
    // Escape closes its list and not the chart.
    await page.keyboard.press("ArrowDown");
    await expect(page.getByRole("menuitemradio", { name: "leg", exact: true })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toHaveCount(0);
    await expect(column(page)).toBeFocused();
    const values = chart(page).getByRole("group", { name: "Values drawn" }).getByRole("button");
    await expect(values).toHaveText(["km", "climb_m"]);
    await expect(values.first()).toHaveAccessibleName("km values");
    await expect(values.nth(1)).toHaveAccessibleName("climb_m values");
    // Every choice whole, within the pane's width.
    const width = page.viewportSize()!.width;
    for (const control of await chart(page).locator(".chart-controls button").all()) {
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
      chart(page).getByRole("button", { name: /^Along the horizontal axis: / }),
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

  test("#1584: long lines are told apart by their dashes, in the chart and in its legend", async ({
    page,
  }) => {
    await chartOf(page, "artifact-table", "trail-log.csv", "table", "dark", MANY_TRAILS);
    // Bars first: each swatch of the legend has its bars' own pattern.
    await chart(page).getByRole("button", { name: "km back values", exact: true }).click();
    const paint = (selector: string) =>
      chart(page)
        .locator(selector)
        .evaluateAll((all) => all.map((each) => getComputedStyle(each).fill));
    const swatches = await paint(".chart-legend rect");
    expect(new Set(swatches).size).toBe(2);
    expect(new Set(await paint("rect.chart-mark"))).toEqual(new Set(swatches));
    // Two lines along the days, one whole and one dashed.
    const dashes = (selector: string) =>
      chart(page)
        .locator(selector)
        .evaluateAll((all) => all.map((each) => getComputedStyle(each).strokeDasharray));
    await chart(page).getByRole("radio", { name: "Line" }).click();
    await pickFrom(column(page), "day");
    await chart(page).getByRole("button", { name: "km out values", exact: true }).click();
    await expect(chart(page).locator(".chart-legend li")).toHaveText(["km out", "km back"]);
    expect(await dashes(".chart-svg path.chart-line")).toEqual(["none", "8px, 6px"]);
    expect(await dashes(".chart-legend path.chart-line")).toEqual(["none", "8px, 6px"]);
  });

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

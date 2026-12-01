// The outline of a Markdown report a bot handed over, open in the reader (work-pane.md, section
// 13; F-632): the report with its outline open and the section at the top marked, the report
// after a jump, and the reader's head with the control closed; and what each rule keeps: the
// headings in order with their levels, the jump and its focus, arrows that change nothing, Escape
// and a press outside, the kinds and views with no outline, headings that look like markup or a
// link, the bound and its words, and exact copying. The scene is
// apps/desktop/src/fixture/bot-outline.ts, all made up.
import { test, type Page } from "@playwright/test";
import {
  OUTLINE_INDEX_HEADINGS,
  OUTLINE_LONG_HEADING,
  OUTLINE_REPORT,
} from "../apps/desktop/src/fixture/bot-outline.ts";
import { contextFor, expect, openFixture, OTTO_DISK, settle, SIZES } from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.phone)!;

const open = (page: Page, theme: "dark" | "light" = "dark") =>
  openFixture(page, `scene=artifact-outline&${OTTO_DISK}&panel=closed`, theme);
const opener = (page: Page, name: string) =>
  page
    .getByTestId("bot-file")
    .filter({ has: page.getByText(name, { exact: true }) })
    .locator(".bot-file-open");
const reader = (page: Page) => page.getByTestId("artifact-reader");
const control = (page: Page) => reader(page).getByRole("button", { name: "Outline" });
const list = (page: Page) => reader(page).getByRole("menu", { name: "Outline" });
const items = (page: Page) => list(page).getByRole("menuitem");
const heading = (page: Page, name: string) =>
  reader(page).locator(".reader-preview").getByRole("heading", { name, exact: true });

/** The report's headings as the outline names them, in order. */
const REPORT_HEADINGS = [
  "Garden plan, level 1",
  "Beds, level 2",
  "North bed, level 3",
  "South bed, level 3",
  "Soil, level 2",
  "Seed list, level 2",
  "Watering <b>schedule</b>, level 2",
  "Rain barrel, level 3",
  "Costs, level 2",
  `${[...OUTLINE_LONG_HEADING].slice(0, 119).join("").trimEnd()}…, level 2`,
];

/** Open `name` in the pane and wait for its body. */
async function show(page: Page, name: string, body: string) {
  await opener(page, name).scrollIntoViewIfNeeded();
  await opener(page, name).click();
  await expect(reader(page)).toHaveAttribute("data-state", "content");
  await expect(reader(page)).toHaveAttribute("data-body", body);
}

/** How far the reader is scrolled. */
const scrolled = (page: Page) =>
  page.evaluate(() => document.querySelector(".work-sections")!.scrollTop);

/** A heading's top, less the bottom of the outline's row: where the view begins under it. */
const belowRow = (page: Page, name: string) =>
  heading(page, name).evaluate((element) => {
    const row = document.querySelector(".reader-outline")!.getBoundingClientRect();
    return element.getBoundingClientRect().top - row.bottom;
  });

/** The outline item marked as the section at the top, by its name; null when none is. */
const marked = (page: Page) =>
  page.evaluate(
    () =>
      document
        .querySelector('.reader-outline-list [aria-current="location"]')
        ?.getAttribute("aria-label") ?? null,
  );

/** Nothing hovered, and the frame drawn; focus stays where the test left it. */
async function still(page: Page) {
  await page.mouse.move(0, 0);
  await settle(page);
}

for (const size of [WIDE, PHONE]) {
  test.describe(`markdown outline ${size.name}`, () => {
    test.use({ ...contextFor(size, "dark"), reducedMotion: "reduce" });

    test("F-632: the reader's head with Outline closed matches its baseline", async ({ page }) => {
      await open(page);
      await show(page, "garden-plan.md", "markdown");
      await expect(control(page)).toHaveAttribute("aria-expanded", "false");
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      await still(page);
      await expect(page).toHaveScreenshot(`outline-closed-dark-${size.name}.png`);
    });

    test("F-632: a long report with its outline open and the section at the top marked matches its baseline", async ({
      page,
    }) => {
      await open(page);
      await show(page, "garden-plan.md", "markdown");
      await control(page).click();
      await items(page).filter({ hasText: "Soil" }).click();
      await page.evaluate(() => document.querySelector(".work-sections")!.scrollBy(0, 60));
      await control(page).click();
      await expect(list(page)).toBeVisible();
      expect(await marked(page)).toBe("Soil, level 2");
      await expect(list(page).getByRole("menuitem", { name: "Soil, level 2" })).toBeFocused();
      await still(page);
      await expect(page).toHaveScreenshot(`outline-open-dark-${size.name}.png`);
    });

    test("F-632: the report after a jump matches its baseline", async ({ page }) => {
      await open(page);
      await show(page, "garden-plan.md", "markdown");
      await control(page).click();
      await items(page).filter({ hasText: "Costs" }).click();
      await expect(list(page)).toBeHidden();
      await expect(heading(page, "Costs")).toBeFocused();
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      await still(page);
      await expect(page).toHaveScreenshot(`outline-jumped-dark-${size.name}.png`);
    });
  });
}

test.describe("markdown outline light 1440", () => {
  test.use({ ...contextFor(WIDE, "light"), reducedMotion: "reduce" });

  test("F-632: the outline open, in light, matches its baseline", async ({ page }) => {
    await open(page, "light");
    await show(page, "garden-plan.md", "markdown");
    await control(page).click();
    await items(page).filter({ hasText: "Watering" }).click();
    await control(page).click();
    expect(await marked(page)).toBe("Watering <b>schedule</b>, level 2");
    await still(page);
    await expect(page).toHaveScreenshot("outline-open-light-1440.png");
  });
});

test.describe("markdown outline behaviour", () => {
  test.use({
    ...contextFor(WIDE, "dark"),
    reducedMotion: "reduce",
    permissions: ["clipboard-read", "clipboard-write"],
  });

  test("F-632: the list holds the report's headings in order, each named with its level and set in by it", async ({
    page,
  }) => {
    await open(page);
    await show(page, "garden-plan.md", "markdown");
    await expect(control(page)).toHaveAttribute("aria-haspopup", "menu");
    await control(page).click();
    await expect(control(page)).toHaveAttribute("aria-expanded", "true");
    const names = await items(page).evaluateAll((all) =>
      all.map((each) => each.getAttribute("aria-label")),
    );
    expect(names).toEqual(REPORT_HEADINGS);
    const indents = await items(page).evaluateAll((all) =>
      all.map((each) => parseFloat(getComputedStyle(each).paddingLeft)),
    );
    expect(indents).toEqual([10, 24, 38, 38, 24, 24, 24, 38, 24, 24]);
    // The long heading is cut, in its words and on its line.
    const long = items(page).last().locator(".reader-outline-text");
    await expect(long).toHaveText(REPORT_HEADINGS.at(-1)!.replace(/, level 2$/, ""));
    expect(await long.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(true);
  });

  test("F-632: choosing a heading closes the list, scrolls it to the top of the reader at once and focuses it", async ({
    page,
  }) => {
    // The pane at 360 px, as one dragged narrow: the report is long enough there for any heading
    // to reach the top.
    await page.addInitScript(() => localStorage.setItem("clawtrate.readingWidth", "360"));
    await open(page);
    await show(page, "garden-plan.md", "markdown");
    await control(page).click();
    // Chosen, and measured in the same task: with reduced motion the jump does not animate.
    await list(page).getByRole("menuitem", { name: "Rain barrel, level 3" }).focus();
    const at = await page.evaluate(() => {
      (document.activeElement as HTMLElement).click();
      const scroller = document.querySelector(".work-sections")!;
      const row = document.querySelector(".reader-outline")!.getBoundingClientRect();
      const target = [...document.querySelectorAll(".reader-preview h3")].find(
        (element) => element.textContent === "Rain barrel",
      )!;
      return { top: target.getBoundingClientRect().top - row.bottom, scrolled: scroller.scrollTop };
    });
    expect(at.scrolled).toBeGreaterThan(0);
    expect(at.top).toBeGreaterThanOrEqual(8);
    expect(at.top).toBeLessThanOrEqual(12);
    await expect(list(page)).toBeHidden();
    await expect(control(page)).toHaveAttribute("aria-expanded", "false");
    await expect(heading(page, "Rain barrel")).toBeFocused();
    // Opened again, the list marks that section and starts on it.
    await control(page).click();
    expect(await marked(page)).toBe("Rain barrel, level 3");
    await expect(list(page).getByRole("menuitem", { name: "Rain barrel, level 3" })).toBeFocused();
  });

  test("F-632: arrow keys move through the list and change nothing; Enter chooses", async ({
    page,
  }) => {
    await open(page);
    await show(page, "garden-plan.md", "markdown");
    await control(page).focus();
    await page.keyboard.press("Enter");
    await expect(list(page).getByRole("menuitem", { name: REPORT_HEADINGS[0]! })).toBeFocused();
    const before = { scrolled: await scrolled(page), marked: await marked(page) };
    for (const key of ["ArrowDown", "ArrowDown", "ArrowDown", "ArrowDown", "ArrowUp"])
      await page.keyboard.press(key);
    await expect(list(page).getByRole("menuitem", { name: "South bed, level 3" })).toBeFocused();
    await page.keyboard.press("End");
    await expect(items(page).last()).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(items(page).first()).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    expect({ scrolled: await scrolled(page), marked: await marked(page) }).toEqual(before);
    await expect(list(page)).toBeVisible();
    await page.keyboard.press("Space");
    await expect(list(page)).toBeHidden();
    await expect(heading(page, "North bed")).toBeFocused();
    expect(await belowRow(page, "North bed")).toBeLessThanOrEqual(12);
  });

  test("F-632: Escape, or a press outside, closes the list with nothing changed and focus back on Outline", async ({
    page,
  }) => {
    await open(page);
    await show(page, "garden-plan.md", "markdown");
    const before = await scrolled(page);
    await control(page).click();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Escape");
    await expect(list(page)).toBeHidden();
    await expect(control(page)).toBeFocused();
    await expect(control(page)).toHaveAttribute("aria-expanded", "false");
    // Escape went no further: the reader is still open, and still beside the conversation.
    await expect(reader(page)).toBeVisible();
    await expect(reader(page).getByTestId("artifact-wide")).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    expect(await scrolled(page)).toBe(before);

    await control(page).click();
    await expect(list(page)).toBeVisible();
    await reader(page).locator(".files-head h3").click();
    await expect(list(page)).toBeHidden();
    await expect(control(page)).toBeFocused();
    expect(await scrolled(page)).toBe(before);
  });

  test("F-632: a heading that looks like markup or a link is listed as its text, and no id or address is made", async ({
    page,
  }) => {
    await open(page);
    await show(page, "garden-plan.md", "markdown");
    const url = page.url();
    await control(page).click();
    await expect(list(page).getByRole("link")).toHaveCount(0);
    await expect(list(page).locator("b, a, code")).toHaveCount(0);
    await expect(items(page).nth(6).locator(".reader-outline-text")).toHaveText(
      "Watering <b>schedule</b>",
    );
    await list(page).getByRole("menuitem", { name: "Seed list, level 2" }).click();
    await expect(heading(page, "Seed list")).toBeFocused();
    expect(page.url()).toBe(url);
    expect(
      await reader(page)
        .locator(".reader-preview")
        .evaluate((preview) => preview.querySelectorAll("[id], [name]").length),
    ).toBe(0);
  });

  test("F-632: at most 200 headings are listed, and the list says how many of how many", async ({
    page,
  }) => {
    await open(page);
    await show(page, "plant-index.md", "markdown");
    await control(page).click();
    await expect(items(page)).toHaveCount(200);
    await expect(items(page).last()).toHaveAttribute("aria-label", "Plant 200, level 2");
    const note = `First 200 of ${OUTLINE_INDEX_HEADINGS} headings`;
    await expect(list(page).getByText(note, { exact: true })).toBeVisible();
    await expect(list(page)).toHaveAccessibleDescription(note);
  });

  test("F-632: there is no Outline for one heading, Source, code, a table, a picture or a PDF", async ({
    page,
  }) => {
    await open(page);
    await show(page, "garden-plan.md", "markdown");
    await expect(control(page)).toBeVisible();
    await reader(page).getByRole("tab", { name: "Source" }).click();
    await expect(reader(page).locator(".code-view")).toBeVisible();
    await expect(control(page)).toHaveCount(0);
    for (const [name, body] of [
      ["watering-note.md", "markdown"],
      ["water_beds.py", "code"],
      ["route.csv", "table"],
      ["bed-sketch.png", "picture"],
      ["reviews-draft.pdf", "pdf"],
    ] as const) {
      await show(page, name, body);
      if (body === "markdown") await expect(reader(page).locator(".reader-preview")).toBeVisible();
      await expect(reader(page).getByTestId("reader-outline")).toHaveCount(0);
    }
  });

  test("F-629 F-632: Find marks and counts matches in a report with an outline, and a jump lands under Find's bar", async ({
    page,
  }) => {
    await open(page);
    await show(page, "garden-plan.md", "markdown");
    await reader(page).getByRole("button", { name: "Find in this file" }).click();
    const field = reader(page).getByRole("textbox", { name: "Find in this file" });
    await field.fill("weekend");
    // Every one in the report's text, none in the outline's own words.
    const total = OUTLINE_REPORT.split("weekend").length - 1;
    await expect(reader(page).getByTestId("reader-find").getByRole("status")).toHaveText(
      `1 of ${total}`,
    );
    const marks = await page.evaluate(
      () =>
        (CSS as unknown as { highlights: Map<string, Set<Range>> }).highlights.get(
          "clawtrate-reader-find",
        )?.size ?? 0,
    );
    expect(marks).toBe(total);
    // With Find held at the top, the outline's row is not held under it, and a jump lands below it.
    await control(page).click();
    await items(page).filter({ hasText: "Soil" }).click();
    await expect(heading(page, "Soil")).toBeFocused();
    const gap = await heading(page, "Soil").evaluate((element) => {
      const bar = document.querySelector(".reader-find")!.getBoundingClientRect();
      return element.getBoundingClientRect().top - bar.bottom;
    });
    expect(gap).toBeGreaterThanOrEqual(0);
    expect(gap).toBeLessThanOrEqual(24);
  });

  test("F-632: the copied text of the report is the same with the outline used", async ({
    page,
  }) => {
    await open(page);
    await show(page, "garden-plan.md", "markdown");
    await control(page).click();
    await items(page).filter({ hasText: "Costs" }).click();
    await reader(page).getByRole("button", { name: "Copy the text of garden-plan.md" }).click();
    await expect
      .poll(() => page.evaluate(() => navigator.clipboard.readText()))
      .toBe(OUTLINE_REPORT);
  });
});

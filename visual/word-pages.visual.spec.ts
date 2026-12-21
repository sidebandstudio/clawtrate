// A Word document previews as its pages: each page the file breaks to is a white sheet, in its
// page's size and margins, scaled to the pane's width, in either theme; its paragraphs are set as
// the file sets them. An essay (a centred title, double spacing, first-line indents, references
// after a page break with hanging indents), a survey (A4, then a landscape section, at one scale),
// and a four-page essay with no break of its own: with where Word last broke its pages, four
// sheets, a paragraph split across two; without, one tall sheet. Find, the outline, selection and
// copy work on the sheets, at the narrowest pane and as the pane is resized.
// The scene is `artifact-word-pages` (apps/desktop/src/fixture/bot-files.ts); its documents are
// made up and built in plain code (packages/ui/test/docx-fixtures.ts).
import { test, type Page } from "@playwright/test";
import { contextFor, expect, keepWidth, openFixture, OTTO_DISK, settle, SIZES } from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const ESSAY = "fern-essay.docx";
const SURVEY = "creek-survey.docx";
const RAVINE = "ravine-essay.docx";
const UNMARKED = "ravine-essay-unmarked.docx";

const reader = (page: Page) => page.getByTestId("artifact-reader");
const sheets = (page: Page) => reader(page).locator(".docx-sheet");

/** Open `name` in the pane and wait for its sheets, with nothing hovered or focused. */
async function show(
  page: Page,
  name: string,
  theme: "dark" | "light" = "dark",
  host: "web" | "mac" = "web",
) {
  await openFixture(
    page,
    `scene=artifact-word-pages&${OTTO_DISK}&panel=closed&host=${host}`,
    theme,
  );
  const opener = page
    .getByTestId("bot-file")
    .filter({ has: page.getByText(name, { exact: true }) })
    .locator(".bot-file-open");
  await opener.scrollIntoViewIfNeeded();
  await opener.click();
  await expect(reader(page)).toHaveAttribute("data-state", "content");
  await expect(reader(page)).toHaveAttribute("data-body", "docx");
  await expect(sheets(page).first()).toBeVisible();
  await page.mouse.move(0, 0);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await settle(page);
}

/**
 * Each sheet's width, the room the pages have, and how far each sheet's centre is from the
 * pages' centre, in pixels.
 */
const fit = (page: Page) =>
  reader(page)
    .locator(".docx-pages")
    .evaluate((pages) => {
      const box = pages.getBoundingClientRect();
      const each = [...pages.querySelectorAll(".docx-sheet")].map((sheet) =>
        sheet.getBoundingClientRect(),
      );
      return {
        room: pages.clientWidth,
        widths: each.map((sheet) => Math.round(sheet.width * 10) / 10),
        offsets: each.map((sheet) => sheet.left + sheet.width / 2 - (box.left + box.width / 2)),
      };
    });

/** The type size of each sheet's first plain paragraph, as drawn. */
const sizes = (page: Page) =>
  reader(page)
    .locator(".docx-sheet")
    .evaluateAll((all) =>
      all.map((sheet) => getComputedStyle(sheet.querySelector(".docx-p")!).fontSize),
    );

for (const theme of ["dark", "light"] as const) {
  test.describe(`word pages ${theme} 1440`, () => {
    test.use(contextFor(WIDE, theme));

    test(`the essay as its pages, white in ${theme}, matches its baseline`, async ({ page }) => {
      await show(page, ESSAY, theme);
      await expect(reader(page).getByRole("group", { name: /^Page \d of 2$/ })).toHaveCount(2);
      const first = reader(page).getByRole("group", { name: "Page 1 of 2" });
      await expect(first).toHaveCSS("background-color", "rgb(255, 255, 255)");
      await expect(first.getByRole("heading", { name: /^Shade and Spores/ })).toHaveCSS(
        "text-align",
        "center",
      );
      await expect(page).toHaveScreenshot(`word-pages-essay-${theme}-1440.png`);
    });

    test(`the survey as its pages, white in ${theme}, matches its baseline`, async ({ page }) => {
      await show(page, SURVEY, theme);
      await expect(reader(page).getByRole("group", { name: /^Page \d of 2$/ })).toHaveCount(2);
      await expect(
        reader(page).getByRole("group", { name: "Page 1 of 2" }).getByRole("table"),
      ).toBeVisible();
      await expect(page).toHaveScreenshot(`word-pages-survey-${theme}-1440.png`);
    });
  });
}

test.describe("word pages ravine dark 1440", () => {
  test.use(contextFor(WIDE, "dark"));

  test("the essay Word broke into four pages, at its first break, matches its baseline", async ({
    page,
  }) => {
    await show(page, RAVINE);
    await expect(reader(page).getByRole("group", { name: /^Page \d of 4$/ })).toHaveCount(4);
    // The paragraph the page splits: its part after the new page has no first-line indent.
    const after = reader(page)
      .getByRole("group", { name: "Page 2 of 4" })
      .locator("p")
      .filter({ hasText: /^before the sun reached the slope/ });
    await expect(after).toHaveCSS("text-indent", "0px");
    await after.evaluate((element) => element.scrollIntoView({ block: "center" }));
    await settle(page);
    await expect(page).toHaveScreenshot("word-pages-ravine-dark-1440.png");
  });

  test("the same essay with no marks of Word's, one tall sheet, at the same words, matches its baseline", async ({
    page,
  }) => {
    await show(page, UNMARKED);
    await expect(reader(page).getByRole("group", { name: "Page 1 of 1" })).toHaveCount(1);
    await reader(page)
      .locator(".docx-sheet p")
      .filter({ hasText: /^We laid out twelve pairs/ })
      .evaluate((element) => element.scrollIntoView({ block: "center" }));
    await settle(page);
    await expect(page).toHaveScreenshot("word-pages-ravine-unmarked-dark-1440.png");
  });
});

test.describe("word pages dark narrow", () => {
  test.use(contextFor(WIDE, "dark"));

  for (const [name, record] of [
    [ESSAY, "essay"],
    [SURVEY, "survey"],
    [RAVINE, "ravine"],
    [UNMARKED, "ravine-unmarked"],
  ] as const)
    test(`the ${record} in the narrowest pane fits its sheets and matches its baseline`, async ({
      page,
    }) => {
      await keepWidth(page, "readingWidth", "392");
      await show(page, name);
      const { room, widths } = await fit(page);
      // Every sheet fits the pane's width: the widest is the pane's, none wider.
      expect(Math.max(...widths)).toBeCloseTo(room, 0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(WIDE.width);
      await expect(page).toHaveScreenshot(`word-pages-${record}-dark-narrow.png`);
    });
});

test.describe("word pages behaviour", () => {
  test.use({ ...contextFor(WIDE, "dark"), permissions: ["clipboard-read", "clipboard-write"] });

  test("each sheet fits the pane as it opens and follows the pane as it is resized, never past its own size", async ({
    page,
  }) => {
    await show(page, SURVEY);
    // A4 portrait, then a landscape page, at one scale: the landscape one fits the width, the
    // portrait one is as much narrower as its page is, centred, and type is one size on both.
    const opened = await fit(page);
    expect(opened.widths[1]).toBeCloseTo(opened.room, 0);
    expect(opened.widths[0]).toBeCloseTo((opened.room * 595.3) / 841.9, 0);
    expect(opened.offsets[0]).toBeCloseTo(0, 0);
    expect(await sizes(page)).toEqual([expect.any(String), expect.any(String)]);
    const [first, second] = await sizes(page);
    expect(first).toBe(second);
    const edge = page.getByTestId("panel-edge");
    await edge.focus();
    await page.keyboard.press("Home");
    await expect(edge).toHaveAttribute("aria-valuenow", "392");
    await expect.poll(async () => (await fit(page)).room).toBeLessThan(opened.room);
    const narrow = await fit(page);
    expect(narrow.widths[1]).toBeCloseTo(narrow.room, 0);
    // At the widest the pane goes, the sheets follow it.
    await page.keyboard.press("End");
    await expect.poll(async () => (await fit(page)).room).toBeGreaterThan(opened.room);
    const widest = await fit(page);
    expect(widest.widths[1]).toBeCloseTo(widest.room, 0);
    // In the whole window, wider than the landscape page, each sheet stops at its page's own
    // size, 96 px to the inch.
    await reader(page).getByRole("button", { name: "Show in the whole window" }).click();
    await expect(page.locator(".shell")).toHaveAttribute("data-wide", "true");
    await expect.poll(async () => (await fit(page)).room).toBeGreaterThan(1123);
    const wide = await fit(page);
    expect(wide.widths).toEqual([793.7, 1122.5]);
    // The sheets are laid out at that size: no transform scales them.
    expect(
      await sheets(page)
        .first()
        .evaluate((sheet) => getComputedStyle(sheet).transform),
    ).toBe("none");
  });

  test("#3463: dragging between pages fits the sheet and keeps the space above the next line", async ({
    page,
  }) => {
    await show(page, RAVINE);
    const line = sheets(page).nth(1).locator(".docx-p").first();
    await line.evaluate((row) => {
      const view = row.closest(".work-sections")!;
      view.scrollTop += row.getBoundingClientRect().top - view.getBoundingClientRect().top - 40;
    });
    await settle(page);
    const gap = () =>
      line.evaluate(
        (row) =>
          row.getBoundingClientRect().top -
          row.closest(".work-sections")!.getBoundingClientRect().top,
      );
    const before = await fit(page);
    const edge = (await page.getByTestId("panel-edge").boundingBox())!;
    const x = edge.x + edge.width / 2;
    const y = edge.y + edge.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    for (const dx of [110, 32, 126]) {
      await page.mouse.move(x + dx, y);
      await settle(page);
      const held = await fit(page);
      expect(held.room).toBeCloseTo(before.room - dx, 0);
      expect(held.widths[1]).toBeCloseTo(held.room, 0);
      expect(Math.abs((await gap()) - 40)).toBeLessThan(2);
    }
    await page.mouse.up();
    await settle(page);
    expect(Math.abs((await gap()) - 40)).toBeLessThan(2);
    const pages = reader(page).locator(".docx-pages");
    await expect(pages).toHaveCSS("transform", "none");
    expect((await fit(page)).widths[1]).toBeCloseTo(before.room - 126, 0);
  });

  test("#3463: on the Mac, Find and selection use the white sheet's colours in a dark window", async ({
    page,
  }) => {
    await show(page, ESSAY, "dark", "mac");
    await reader(page).getByRole("button", { name: "Find in this file" }).click();
    await reader(page).locator(".reader-find input").fill("Northfield");
    await expect(reader(page).locator(".reader-find")).toContainText("1 of 1");
    const marks = await sheets(page)
      .nth(1)
      .locator("p", { hasText: "Northfield" })
      .first()
      .evaluate((words) => {
        const current = getComputedStyle(words, "::highlight(clawtrate-reader-find-current)");
        const other = getComputedStyle(words, "::highlight(clawtrate-reader-find)");
        const selection = getComputedStyle(words, "::selection");
        return {
          current: [current.color, current.backgroundColor],
          otherOnPaper:
            other.backgroundColor !==
            getComputedStyle(words.closest(".reader")!, "::highlight(clawtrate-reader-find)")
              .backgroundColor,
          selection: selection.backgroundColor,
        };
      });
    expect(marks.current).toEqual(["rgb(255, 255, 255)", "rgb(10, 110, 92)"]);
    expect(marks.otherOnPaper).toBe(true);
    expect(marks.selection).toBe("rgba(10, 110, 92, 0.1)");
  });

  test("Find marks the words where the sheet draws them and scrolls the match into view, as the pane is resized", async ({
    page,
  }) => {
    await show(page, ESSAY);
    await reader(page).getByRole("button", { name: "Find in this file" }).click();
    await expect(reader(page).locator(".reader-find input")).toBeFocused();
    await page.keyboard.type("Northfield");
    await expect(reader(page).locator(".reader-find")).toContainText("1 of 1");
    /** Where Find's current match is, and whether it lies on the second sheet, in view. */
    const match = () =>
      page.evaluate(() => {
        const range = [...(CSS.highlights.get("clawtrate-reader-find-current") ?? [])][0] as
          | Range
          | undefined;
        if (!range) return null;
        const box = range.getBoundingClientRect();
        const sheet = document.querySelectorAll(".docx-sheet")[1]!.getBoundingClientRect();
        const view = document.querySelector(".work-sections")!.getBoundingClientRect();
        const words = range.startContainer.parentElement!.closest("p")!.getBoundingClientRect();
        return {
          text: range.toString(),
          onSheet: box.left >= sheet.left && box.right <= sheet.right && box.top >= sheet.top,
          inView: box.top >= view.top && box.bottom <= view.bottom,
          inLine: box.top >= words.top && box.bottom <= words.bottom,
        };
      });
    await expect
      .poll(match)
      .toEqual({ text: "Northfield", onSheet: true, inView: true, inLine: true });
    // The pane narrower with Find open: the match is still on its words.
    const edge = page.getByTestId("panel-edge");
    await edge.focus();
    await page.keyboard.press("Home");
    await expect(edge).toHaveAttribute("aria-valuenow", "392");
    await settle(page);
    const narrow = await match();
    expect(narrow).toMatchObject({ text: "Northfield", onSheet: true, inLine: true });
  });

  test("Find reads a paragraph a page splits as one: a match runs on from one sheet to the next", async ({
    page,
  }) => {
    await show(page, RAVINE);
    await reader(page).getByRole("button", { name: "Find in this file" }).click();
    await expect(reader(page).locator(".reader-find input")).toBeFocused();
    await page.keyboard.type("next morning, before the sun");
    await expect(reader(page).locator(".reader-find")).toContainText("1 of 1");
    // The match's lines lie on the first sheet and the second.
    const onSheets = () =>
      page.evaluate(() => {
        const range = [...(CSS.highlights.get("clawtrate-reader-find-current") ?? [])][0] as
          | Range
          | undefined;
        if (!range) return null;
        const sheets = [...document.querySelectorAll(".docx-sheet")].map((sheet) =>
          sheet.getBoundingClientRect(),
        );
        return [...range.getClientRects()]
          .filter((rect) => rect.width > 0)
          .map((rect) =>
            sheets.findIndex((sheet) => rect.top >= sheet.top && rect.bottom <= sheet.bottom),
          )
          .filter((index, at, all) => all.indexOf(index) === at);
      });
    await expect.poll(onSheets).toEqual([0, 1]);
  });

  test("the outline lists the essay's headings and takes the reader to the references' page", async ({
    page,
  }) => {
    await show(page, ESSAY);
    await reader(page).getByRole("button", { name: "Outline" }).click();
    await expect(page.getByRole("menuitem")).toHaveText([
      "Shade and Spores: How Ferns Hold the Forest Floor",
      "References",
    ]);
    await page.getByRole("menuitem", { name: "References" }).click();
    const heading = reader(page)
      .getByRole("group", { name: "Page 2 of 2" })
      .getByRole("heading", { name: "References" });
    await expect(heading).toBeFocused();
    await expect(heading).toBeInViewport();
  });

  test("a sheet's words select and copy as the browser's own text", async ({ page }) => {
    await show(page, ESSAY);
    const paragraph = reader(page)
      .locator(".docx-sheet p")
      .filter({ hasText: "On the north slope" });
    await paragraph.evaluate((element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      window.getSelection()!.removeAllRanges();
      window.getSelection()!.addRange(range);
    });
    await page.keyboard.press("ControlOrMeta+C");
    await expect
      .poll(() => page.evaluate(() => navigator.clipboard.readText()))
      .toContain("On the north slope of the ravine, where the canopy closes by late May");
  });
});

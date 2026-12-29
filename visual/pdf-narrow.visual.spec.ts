// A PDF in a narrow pane (#1370, F-307): its zoom and page field stand in the bar under the pages,
// where they act, never folded into More; the field is named "Go to page"; a page past the preview
// is answered in words. Dark, at 1440 with the docked pane at its narrowest, at 390 and at 320;
// then by keyboard at 390 and 320. The PDFs are made up (apps/desktop/src/fixture/).
import { test, type Page } from "@playwright/test";
import { contextFor, expect, keepWidth, openFixture, OTTO_DISK, settle, SIZES } from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.phone)!;
const SMALL = { name: "320", width: 320, height: 568, phone: true };

const reader = (page: Page) => page.getByTestId("artifact-reader");
const row = (page: Page) => reader(page).getByTestId("pdf-where-row");
const field = (page: Page) => reader(page).getByRole("textbox", { name: "Go to page" });

async function openPdf(page: Page, scene: string, name: string) {
  await openFixture(page, `scene=${scene}&${OTTO_DISK}&panel=closed`, "dark");
  const opener = page
    .getByTestId("bot-file")
    .filter({ has: page.getByText(name, { exact: true }) })
    .locator(".bot-file-open");
  await opener.scrollIntoViewIfNeeded();
  await opener.click();
  await expect(reader(page)).toHaveAttribute("data-body", "pdf");
  await expect(reader(page).locator(".pdf-page[data-drawn]").first()).toBeVisible({
    timeout: 20_000,
  });
}

for (const size of [WIDE, PHONE, SMALL]) {
  test.describe(`pdf narrow ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("F-307: the zoom and the page field stand under the pages, never in More, and match their baseline", async ({
      page,
    }) => {
      // At 1440, the docked pane at its narrowest.
      if (size === WIDE) await keepWidth(page, "readingWidth", "392");
      await openPdf(page, "artifact-guide", "lake-and-ridge-field-guide.pdf");
      await expect(row(page).getByRole("group", { name: "Zoom" })).toBeVisible();
      await expect(row(page).getByRole("textbox", { name: "Go to page" })).toBeVisible();
      const head = reader(page).locator(".files-head");
      await expect(head.getByTestId("pdf-zoom-level")).toHaveCount(0);
      const more = head.getByTestId("reader-more");
      if (await more.count()) {
        await more.click();
        await expect(page.getByRole("menuitem", { name: /Zoom|Fit width/ })).toHaveCount(0);
        await page.keyboard.press("Escape");
      }
      await page.mouse.move(0, 0);
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      await settle(page);
      await expect(page).toHaveScreenshot(`pdf-narrow-dark-${size.name}.png`);
    });
  });
}

for (const size of [WIDE, PHONE]) {
  test.describe(`pdf preview limit ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("#1530: Find explains why text on page 110 has no matches in the preview", async ({
      page,
    }) => {
      await openPdf(page, "artifact-limits", "survey-scans.pdf");
      await reader(page).getByTestId("pdf-scroll").focus();
      await page.keyboard.press("ControlOrMeta+f");
      const find = reader(page).locator(".reader-find");
      const query = find.getByRole("textbox", { name: "Find in this file" });
      await query.fill("Survey sheet 110");
      await expect(find.getByRole("status")).toHaveText("No matches");
      await expect(query).toHaveAccessibleDescription(
        "Find searches only the preview, which shows the first 100 of 120 pages.",
      );
      await expect(find).toHaveScreenshot(`pdf-find-limit-dark-${size.name}.png`);
    });
  });
}

for (const size of [PHONE, SMALL]) {
  test.describe(`pdf narrow keys ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("F-307: by keyboard: a jump, one past the preview answered in words, zoom in twice and back to Fit, the page kept", async ({
      page,
    }) => {
      await openPdf(page, "artifact-limits", "survey-scans.pdf");
      const note = reader(page).getByTestId("pdf-where-note");
      await field(page).focus();
      await page.keyboard.type("20");
      await page.keyboard.press("Enter");
      await expect(field(page)).toHaveValue("20");
      await expect(note).toHaveText("");
      await field(page).focus();
      await page.keyboard.press("ControlOrMeta+a");
      await page.keyboard.type("110");
      await page.keyboard.press("Enter");
      await expect(field(page)).toHaveValue("100");
      await expect(note).toHaveText(
        "Page 110 is past this preview, which shows the first 100 pages.",
      );
      await expect(note).toHaveAttribute("role", "status");
      // The zoom, by its own keys in the bar; the page stays the one read.
      const zoom = row(page).getByRole("group", { name: "Zoom" });
      await zoom.getByRole("button", { name: "Zoom in" }).focus();
      await page.keyboard.press("Enter");
      await page.keyboard.press("Enter");
      const level = zoom.getByTestId("pdf-zoom-level");
      await expect(level).not.toHaveText("Fit");
      await expect(field(page)).toHaveValue("100");
      await level.focus();
      await page.keyboard.press("Enter");
      await expect(level).toHaveText("Fit");
      await expect(field(page)).toHaveValue("100");
    });
  });
}

/** Whether every part of an element lies inside the window. */
async function inside(page: Page, locator: ReturnType<Page["locator"]>) {
  const box = (await locator.boundingBox())!;
  const view = page.viewportSize()!;
  return (
    box.x >= 0 &&
    box.y >= 0 &&
    box.x + box.width <= view.width + 0.5 &&
    box.y + box.height <= view.height + 0.5
  );
}

test.describe("pdf narrow fits 320", () => {
  test.use(contextFor(SMALL, "dark"));

  for (const [scene, name, line] of [
    ["artifact-guide", "lake-and-ridge-field-guide.pdf", false],
    ["artifact-limits", "survey-scans.pdf", true],
  ] as const)
    test(`F-307: at 320 × 568 the bar's every control${line ? ", with the preview's line over the pages," : ""} and the whole sentence lie inside the window`, async ({
      page,
    }) => {
      await openPdf(page, scene, name);
      if (line) await expect(reader(page).getByTestId("artifact-cut")).toBeVisible();
      // Nothing scrolled: the bar is in the window as the file opens.
      const bar = row(page);
      for (const control of [
        bar.getByRole("button", { name: "Zoom out" }),
        bar.getByTestId("pdf-zoom-level"),
        bar.getByRole("button", { name: "Zoom in" }),
        field(page),
        bar.locator(".pdf-of"),
      ])
        expect(await inside(page, control)).toBe(true);
      // A number past what the file or its preview holds: the whole sentence, in the window.
      await field(page).focus();
      await page.keyboard.press("ControlOrMeta+a");
      await page.keyboard.type(line ? "110" : "99");
      await page.keyboard.press("Enter");
      const note = reader(page).getByTestId("pdf-where-note");
      await expect(note).toHaveText(
        line
          ? "Page 110 is past this preview, which shows the first 100 pages."
          : "This file has 40 pages.",
      );
      expect(await inside(page, note)).toBe(true);
      // Its every line whole: nothing of it is cut by the viewer around it.
      expect(await note.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(
        true,
      );
      expect(await inside(page, bar.getByRole("button", { name: "Zoom in" }))).toBe(true);
      if (line) {
        await page.mouse.move(0, 0);
        await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
        await expect(note).toHaveText(/^Page 110/);
        await settle(page);
        await expect(page).toHaveScreenshot("pdf-narrow-note-dark-320.png");
      }
    });

  test("F-652: a deck asked for a slide past its last goes there and says so in slides, never pages", async ({
    page,
  }) => {
    await openFixture(page, `scene=artifact-deck&${OTTO_DISK}&panel=closed`, "dark");
    const opener = page
      .getByTestId("bot-file")
      .filter({ has: page.getByText("crew-talk.pptx", { exact: true }) })
      .locator(".bot-file-open");
    await opener.scrollIntoViewIfNeeded();
    await opener.click();
    await expect(reader(page)).toHaveAttribute("data-body", "pptx");
    const slide = reader(page).getByTestId("pdf-page-input");
    await slide.focus();
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.type("9");
    await page.keyboard.press("Enter");
    await expect(slide).toHaveValue("3");
    await expect(reader(page).getByTestId("pdf-where-note")).toHaveText("This file has 3 slides.");
  });
});

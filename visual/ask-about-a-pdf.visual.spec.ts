// "Ask about this" in a PDF (#1370): text selected in a page of the made-up 40-page field guide
// (apps/desktop/src/fixture/bot-guide.ts) quotes with its page; across two pages, with both; and a
// page let go under the selection while the person scrolls keeps its text, and so the passage. Dark,
// at 1440 and phone width, on a connection that can send.
import { test, type Page } from "@playwright/test";
import { fieldGuidePdf } from "../apps/desktop/src/fixture/bot-guide.ts";
import type { BridgeCommand, ClawtrateBridge } from "../packages/core/src/bridge.ts";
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
const GUIDE = "lake-and-ridge-field-guide.pdf";
const BLAZES = "Blazes are painted at eye height on the uphill side of the path.";
const DOUBLE = "A double blaze marks a turn: look for the next one before you walk on.";

const reader = (page: Page) => page.getByTestId("artifact-reader");
const action = (page: Page) => page.getByTestId("ask-about-this");
const chips = (page: Page) => page.getByTestId("quote-chip");
const pdfPage = (page: Page, number: number) =>
  reader(page)
    .locator(".pdf-page")
    .nth(number - 1);

async function openGuide(page: Page, blankSecondPage = false) {
  await openFixture(page, `scene=artifact-guide&${OTTO_DISK}&panel=closed&access=write`, "dark");
  if (blankSecondPage) {
    // Omit the second page's contents without moving any of the PDF's object offsets.
    const pdf = fieldGuidePdf().replace("/Contents 8 0 R", (ref) => " ".repeat(ref.length));
    await page.evaluate((pdf) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: ClawtrateBridge };
      const invoke = clawtrateFixture.invoke.bind(clawtrateFixture);
      clawtrateFixture.invoke = (async (command: BridgeCommand) =>
        command.type === "readChatFile"
          ? {
              status: "content",
              mimeType: "application/pdf",
              bytes: pdf.length,
              transfer: { id: null, chunks: 1, data: btoa(pdf) },
            }
          : invoke(command as never)) as ClawtrateBridge["invoke"];
    }, pdf);
  }
  const opener = page
    .getByTestId("bot-file")
    .filter({ has: page.getByText(GUIDE, { exact: true }) })
    .locator(".bot-file-open");
  await opener.scrollIntoViewIfNeeded();
  await opener.click();
  await expect(reader(page)).toHaveAttribute("data-body", "pdf");
  await expect(reader(page).getByTestId("pdf-viewer")).toBeVisible({ timeout: 20_000 });
}

/**
 * Scroll the viewer to page `number`, and wait for its text to be written. Scrolled, not typed in
 * the page box: focusing a field moves the browser's selection into it.
 */
async function goTo(page: Page, number: number, text: string) {
  await pdfPage(page, number).evaluate((item) => item.scrollIntoView({ block: "start" }));
  await expect(pdfPage(page, number).locator(".pdf-text")).toContainText(text, {
    timeout: 20_000,
  });
}

/**
 * Select from the start of the first line of page `from` that reads `start` to the end of the
 * first line of page `to` that reads `end`, as a drag over them would.
 */
const select = (page: Page, from: number, start: string, to: number, end: string) =>
  page.evaluate(
    ({ from, start, to, end }) => {
      const pages = document.querySelectorAll(".artifact-reader .pdf-page");
      const span = (number: number, text: string) =>
        [...pages[number - 1]!.querySelectorAll(".pdf-text span")].find((each) =>
          each.textContent?.includes(text),
        )!;
      const range = document.createRange();
      range.setStart(span(from, start).firstChild!, 0);
      const last = span(to, end).firstChild!;
      range.setEnd(last, last.textContent!.length);
      getSelection()!.removeAllRanges();
      getSelection()!.addRange(range);
    },
    { from, start, to, end },
  );

async function still(page: Page) {
  await page.mouse.move(0, 0);
  await settle(page);
}

for (const size of [WIDE, PHONE]) {
  test.describe(`ask about a pdf ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("#1573: Ask about this hides while a blank page fills the view between selected pages", async ({
      page,
    }) => {
      await openGuide(page, true);
      // Make one page taller than the viewer even on a phone.
      const scroll = reader(page).getByTestId("pdf-scroll");
      await scroll.focus();
      const zoom = () => reader(page).getAttribute("data-zoom");
      for (let at = await zoom(); at !== "80%"; at = await zoom()) {
        await page.keyboard.press("ControlOrMeta+=");
        await expect(reader(page)).not.toHaveAttribute("data-zoom", at ?? "");
      }
      const middle = pdfPage(page, 2);
      const centre = () => middle.evaluate((item) => item.scrollIntoView({ block: "center" }));
      await centre();
      await expect(middle).toHaveAttribute("data-drawn", "true");
      await expect(middle.locator(".pdf-text")).toBeEmpty();
      // Wait for the zoomed text layers before selecting. Zoom replaces the old spans.
      for (const number of [1, 3]) {
        await expect(pdfPage(page, number).locator(".pdf-text")).toHaveAttribute(
          "style",
          /transform: scale\(1\)/,
        );
      }
      await expect(pdfPage(page, 1).locator(".pdf-text")).toContainText("Tell someone");
      await expect(pdfPage(page, 3).locator(".pdf-text")).toContainText("3. Water");
      await select(page, 1, "Tell someone", 3, "3. Water");
      await goTo(page, 3, "3. Water");
      await expect(action(page)).toBeVisible();
      await centre();
      await still(page);
      await pictureOnly(page).toHaveScreenshot(`ask-pdf-blank-dark-${size.name}.png`);
      await expect(action(page)).toHaveCount(0);
      await goTo(page, 3, "3. Water");
      await action(page).click();
      await expect(chips(page).locator(":scope > span")).toHaveText("pages 1–3");
      await expect(chips(page)).toContainText("Tell someone");
    });

    test("#1370: the action by a selection on a page, its chip with the page, and the sent quote match their baselines", async ({
      page,
    }) => {
      await openGuide(page);
      await goTo(page, 2, BLAZES);
      await select(page, 2, "Blazes are painted", 2, "A double blaze");
      await expect(action(page)).toBeVisible();
      // By the selection, inside the viewer.
      const viewer = (await reader(page).getByTestId("pdf-scroll").boundingBox())!;
      const button = (await action(page).boundingBox())!;
      expect(button.x).toBeGreaterThanOrEqual(viewer.x);
      expect(button.x + button.width).toBeLessThanOrEqual(viewer.x + viewer.width);
      expect(button.y).toBeGreaterThanOrEqual(viewer.y);
      expect(button.y + button.height).toBeLessThanOrEqual(viewer.y + viewer.height);
      await still(page);
      await expect(page).toHaveScreenshot(`ask-pdf-action-dark-${size.name}.png`);

      await action(page).click();
      await expect(chips(page)).toHaveCount(1);
      await expect(chips(page).first().locator(":scope > span")).toHaveText("page 2");
      await expect(chips(page).first()).toContainText("Blazes are painted at eye height");
      await expect(page.getByTestId("composer-input")).toBeFocused();
      await still(page);
      await expect(page).toHaveScreenshot(`ask-pdf-chip-dark-${size.name}.png`);

      await page.getByTestId("composer-input").fill("Where is the first double blaze?");
      await page.keyboard.press("Enter");
      const sent = page.getByTestId("outgoing").last();
      await expect(sent.locator(".sent-quote-from")).toHaveText(`${GUIDE} · page 2`);
      await expect(sent.locator(".sent-quote-text")).toHaveText(`${BLAZES}\n${DOUBLE}`);
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      await sent.scrollIntoViewIfNeeded();
      await still(page);
      await expect(page).toHaveScreenshot(`ask-pdf-sent-dark-${size.name}.png`);
    });
  });
}

test.describe("ask about a pdf behaviour", () => {
  test.use(contextFor(WIDE, "dark"));

  test("#1573: the action returns when a distant selected page draws its text", async ({
    page,
  }) => {
    await openGuide(page);
    await goTo(page, 1, "Tell someone");
    // Select All ends at the last mounted text layer. Page 30 must be in the range before it draws.
    await expect(pdfPage(page, 30).locator(".pdf-text")).toBeEmpty({ timeout: 20_000 });
    await reader(page).getByTestId("pdf-scroll").focus();
    await page.keyboard.press("ControlOrMeta+a");
    await expect(action(page)).toBeVisible();
    await goTo(page, 30, "30. Camping");
    await expect(action(page)).toBeVisible();
  });

  test("#1370: a selection across two pages names both; one whose page is let go while scrolling keeps its passage", async ({
    page,
  }) => {
    await openGuide(page);
    // Across two pages: from a line of page 2 to the heading of page 3.
    await goTo(page, 2, BLAZES);
    await expect(pdfPage(page, 3).locator(".pdf-text")).toContainText("3. Water", {
      timeout: 20_000,
    });
    await select(page, 2, DOUBLE.slice(0, 14), 3, "3. Water");
    await action(page).click();
    await expect(chips(page).first().locator(":scope > span")).toHaveText("pages 2–3");
    // The message field takes focus, as after any quote; the next selection is made after that.
    await expect(page.getByTestId("composer-input")).toBeFocused();

    // One on page 2, then far away: page 2 gives its pixels back and, under the selection, keeps
    // its text, so the passage is the same when it comes back into view.
    await select(page, 2, "Blazes are painted", 2, "A double blaze");
    await expect(action(page)).toBeVisible();
    await goTo(page, 30, "30. ");
    await expect(pdfPage(page, 2).locator("canvas")).toHaveJSProperty("width", 0, {
      timeout: 20_000,
    });
    await expect(pdfPage(page, 2).locator(".pdf-text")).toContainText("Blazes are painted");
    // Out of sight, the action is not shown; back at page 2, it is, with the passage selected.
    await expect(action(page)).toHaveCount(0);
    await goTo(page, 2, BLAZES);
    await action(page).click();
    await expect(chips(page)).toHaveCount(2);
    await expect(chips(page).nth(1).locator(":scope > span")).toHaveText("page 2");
    await expect(chips(page).nth(1)).toContainText("Blazes are painted at eye height");
  });

  test("#1370: zoomed in, a selection scrolled out to the side hides the action, and scrolled back shows it", async ({
    page,
  }) => {
    await openGuide(page);
    await goTo(page, 2, BLAZES);
    const level = reader(page).getByTestId("pdf-zoom-level");
    for (let now = await level.textContent(); now !== "200%"; now = await level.textContent()) {
      await reader(page).getByRole("button", { name: "Zoom in" }).click();
      await expect(level).not.toHaveText(now ?? "");
    }
    // The text of the last width stays, scaled, until the page is drawn again at the new one a
    // moment later, and is then written again: select in the new text, not in the old as it goes.
    await expect(pdfPage(page, 2).locator(".pdf-text")).toHaveAttribute(
      "style",
      /transform: scale\(1\)/,
      { timeout: 20_000 },
    );
    await expect(pdfPage(page, 2).locator(".pdf-text")).toContainText("Blazes are painted", {
      timeout: 20_000,
    });
    const scroll = reader(page).getByTestId("pdf-scroll");
    await scroll.evaluate((element) => element.scrollTo({ left: 0 }));
    await select(page, 2, "Blazes are painted", 2, "Blazes are painted");
    await expect(action(page)).toBeVisible();
    // Sideways, past the selection: it is out of sight, and so is the action.
    await scroll.evaluate((element) => element.scrollTo({ left: element.scrollWidth }));
    await expect(action(page)).toHaveCount(0);
    // Back: the selection, and the action by it.
    await scroll.evaluate((element) => element.scrollTo({ left: 0 }));
    await expect(action(page)).toBeVisible();
  });
});

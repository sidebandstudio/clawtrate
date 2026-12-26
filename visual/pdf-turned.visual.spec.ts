// A PDF's text over its pages when a page is turned or has a unit of its own (#1370): a page
// turned a quarter, one upside down and one of two-point units (`apps/desktop/src/fixture/
// bot-turned.ts`), each with its text layer laid exactly over the page drawn, so a word selected
// is the word under the pointer; and the page turned a quarter with a word selected, dark, at
// 1440 and phone width.
import { test, type Page } from "@playwright/test";
import { TURNED_PAGES, type TurnedPage } from "../apps/desktop/src/fixture/bot-turned.ts";
import { contextFor, expect, openFixture, OTTO_DISK, settle, SIZES } from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.phone)!;

const reader = (page: Page) => page.getByTestId("artifact-reader");
const viewer = (page: Page) => reader(page).getByTestId("pdf-viewer");

async function openNotes(page: Page) {
  await openFixture(page, `scene=artifact-turned&${OTTO_DISK}&panel=closed`, "dark");
  const opener = page
    .getByTestId("bot-file")
    .filter({ has: page.getByText("map-notes.pdf", { exact: true }) })
    .locator(".bot-file-open");
  await opener.scrollIntoViewIfNeeded();
  await opener.click();
  await expect(viewer(page)).toBeVisible({ timeout: 20_000 });
}

/** A page drawn, its text written, and in view from its top. */
async function showPage(page: Page, index: number) {
  const item = reader(page).locator(`.pdf-page[data-page="${index}"]`);
  await item.evaluate((element) => element.scrollIntoView({ block: "start" }));
  await expect(item).toHaveAttribute("data-drawn", "true", { timeout: 20_000 });
  await expect(
    item
      .locator(".pdf-text span")
      .filter({ hasText: new RegExp(`^${TURNED_PAGES[index]!.word}$`) }),
  ).toHaveCount(1, { timeout: 20_000 });
  return item;
}

/**
 * Where a point inside the page's large word is on the screen, from where the PDF puts it: its
 * own units turned as the PDF says a page is turned (clockwise), then scaled to the page's box.
 * Worked out here from the PDF alone, not from the viewer's code.
 */
function wordOnScreen(spec: TurnedPage, box: { x: number; y: number; width: number }) {
  const { width, height } = spec.box;
  const x = spec.at.x + spec.size * 0.8;
  const y = spec.at.y + spec.size * 0.3;
  const [across, down] =
    spec.rotate === 90
      ? [y, x]
      : spec.rotate === 180
        ? [width - x, y]
        : spec.rotate === 270
          ? [height - y, width - x]
          : [x, height - y];
  const scale = box.width / (spec.rotate % 180 === 0 ? width : height);
  return { x: box.x + across * scale, y: box.y + down * scale };
}

async function selectWord(page: Page, index: number) {
  const item = await showPage(page, index);
  const at = wordOnScreen(TURNED_PAGES[index]!, (await item.boundingBox())!);
  await page.mouse.dblclick(at.x, at.y);
  return () => page.evaluate(() => getSelection()?.toString().trim() ?? "");
}

/** Let the worker answer out of order, with the second page held until releasePage. */
async function holdSecondPage(page: Page) {
  await page.addInitScript(() => {
    Worker.prototype.postMessage = new Proxy(Worker.prototype.postMessage, {
      apply(post, worker, args) {
        const [message] = args;
        if (message?.action === "GetPage" && message.data.pageIndex === 1) {
          window.addEventListener("releasePage", () => Reflect.apply(post, worker, args), {
            once: true,
          });
          return;
        }
        Reflect.apply(post, worker, args);
      },
    });
  });
}

for (const size of [WIDE, PHONE]) {
  test.describe(`pdf turned ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("#1511: a slow second page leaves the first readable and keeps a jump to the third", async ({
      page,
    }) => {
      await holdSecondPage(page);
      await openNotes(page);
      const pages = viewer(page).locator(".pdf-page");
      await expect(pages.first()).toHaveAttribute("data-drawn", "true");
      await expect(pages.first()).toContainText("bearing");
      await expect(viewer(page).locator(".pdf-text")).toHaveCount(1);
      await expect(viewer(page)).toHaveScreenshot(`pdf-opening-dark-${size.name}.png`);

      // The selection a quote uses ends on page 1. It cannot skip over page 2 to page 3.
      await viewer(page).getByTestId("pdf-scroll").focus();
      await page.keyboard.press("ControlOrMeta+a");
      const selected = await page.evaluate(() => getSelection()?.toString());
      expect(selected).toContain("bearing");
      expect(selected).not.toContain("Twice the unit");
      await page.evaluate(() => getSelection()?.removeAllRanges());

      const field = reader(page).getByTestId("pdf-page-input");
      await field.fill("3");
      await field.press("Enter");
      await page.evaluate(() => window.dispatchEvent(new Event("releasePage")));
      await expect(pages.nth(1)).toContainText("ford");
      await expect(pages.last()).toContainText("Twice the unit");
      await expect(field).toHaveValue("3");
      await expect(pages.last()).toBeInViewport({ ratio: 0.95 });
    });

    test("F-307: a page turned a quarter, a word on it selected, matches its baseline", async ({
      page,
    }) => {
      await openNotes(page);
      const selected = await selectWord(page, 0);
      await expect.poll(selected).toBe("bearing");
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`pdf-turned-dark-${size.name}.png`);
    });
  });
}

test.describe("pdf turned behaviour", () => {
  test.use(contextFor(WIDE, "dark"));

  test("#1511: a late page size keeps the pinch position after a jump", async ({ page }) => {
    await holdSecondPage(page);
    await openNotes(page);
    const field = reader(page).getByTestId("pdf-page-input");
    await expect(viewer(page).locator(".pdf-text")).toHaveCount(1);
    await field.fill("01");
    await field.press("Enter");
    const scroll = viewer(page).getByTestId("pdf-scroll");
    await scroll.evaluate((element) => {
      const box = element.getBoundingClientRect();
      element.dispatchEvent(
        new WheelEvent("wheel", {
          ctrlKey: true,
          deltaY: -80,
          clientX: box.left + 100,
          clientY: box.top + 150,
        }),
      );
    });
    const top = () => scroll.evaluate((element) => element.scrollTop);
    await expect.poll(top).toBeGreaterThan(50);
    const pinched = await top();
    await page.evaluate(() => window.dispatchEvent(new Event("releasePage")));
    await expect(scroll.locator(".pdf-text")).toHaveCount(3);
    expect(await top()).toBe(pinched);
  });

  test("F-307: on a page turned a quarter, one upside down and one of two-point units, the text lies over the page and the word selected is the word under the pointer", async ({
    page,
  }) => {
    await openNotes(page);
    for (const [index, spec] of TURNED_PAGES.entries()) {
      const item = await showPage(page, index);
      // The layer covers the page exactly, turned or not.
      const [layer, box] = await item.evaluate((element) => [
        element.querySelector(".pdf-text")!.getBoundingClientRect().toJSON(),
        element.getBoundingClientRect().toJSON(),
      ]);
      for (const side of ["left", "top", "right", "bottom"] as const)
        expect(Math.abs(layer[side] - box[side])).toBeLessThanOrEqual(2);
      const selected = await selectWord(page, index);
      await expect.poll(selected).toBe(spec.word);
    }
  });
});

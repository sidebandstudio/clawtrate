// A jump by number and the zoom's key straight after it (#1597, F-307): the page asked for is
// still the one shown, in the field and in the view. On the 120-page scans shown at 100, at phone
// width. The PDF is made up (apps/desktop/src/fixture/).
import { test, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, settle, SIZES } from "./fixture.ts";

const PHONE = SIZES.find((size) => size.phone)!;

const reader = (page: Page) => page.getByTestId("artifact-reader");
const field = (page: Page) => reader(page).getByRole("textbox", { name: "Go to page" });

async function openScans(page: Page) {
  await openFixture(page, `scene=artifact-limits&${OTTO_DISK}&panel=closed`, "dark");
  const opener = page
    .getByTestId("bot-file")
    .filter({ has: page.getByText("survey-scans.pdf", { exact: true }) })
    .locator(".bot-file-open");
  await opener.scrollIntoViewIfNeeded();
  await opener.click();
  await expect(reader(page).locator(".pdf-page[data-drawn]").first()).toBeVisible({
    timeout: 20_000,
  });
}

type Frames = { releaseFrames: () => void };
/**
 * The page's animation frames wait from now until `releaseFrames`, so the zoom's key always comes
 * before the frame that handles the jump's scroll, as it does whenever no frame falls between the
 * two presses. Unheld, that is up to timing. The keys, the scroll and the layout are the browser's.
 */
const holdFrames = (page: Page) =>
  page.evaluate(() => {
    const real = window.requestAnimationFrame.bind(window);
    const cancel = window.cancelAnimationFrame.bind(window);
    const held = new Map<number, FrameRequestCallback>();
    let next = -1;
    window.requestAnimationFrame = (callback) => (held.set(next, callback), next--);
    window.cancelAnimationFrame = (id) => {
      if (!held.delete(id)) cancel(id);
    };
    (window as unknown as Frames).releaseFrames = () => {
      window.requestAnimationFrame = real;
      real((time) => {
        for (const [id, callback] of held) {
          held.delete(id);
          callback(time);
        }
      });
    };
  });

/** The share of a page's height (pages from 0) inside both the viewer's scroll and the window. */
const shown = (page: Page, index: number) =>
  reader(page)
    .getByTestId("pdf-scroll")
    .evaluate((scroll, at) => {
      const box = scroll.querySelector(`.pdf-page[data-page="${at}"]`)!.getBoundingClientRect();
      const frame = scroll.getBoundingClientRect();
      const top = Math.max(frame.top + scroll.clientTop, 0);
      const bottom = Math.min(frame.top + scroll.clientTop + scroll.clientHeight, innerHeight);
      const left = Math.max(frame.left + scroll.clientLeft, 0);
      const right = Math.min(frame.left + scroll.clientLeft + scroll.clientWidth, innerWidth);
      if (Math.min(box.right, right) <= Math.max(box.left, left)) return 0;
      return Math.max(0, Math.min(box.bottom, bottom) - Math.max(box.top, top)) / box.height;
    }, index);

test.describe("pdf jump and zoom phone", () => {
  test.use(contextFor(PHONE, "dark"));

  test("F-307: by keyboard: a jump past the preview, then the zoom's key at once, keeps its last page in the field and in view", async ({
    page,
  }) => {
    await openScans(page);
    // Where it starts, at Fit: the first page shows and the last one doesn't.
    const level = reader(page).getByTestId("pdf-zoom-level");
    await expect(level).toHaveText("Fit");
    expect(await shown(page, 0)).toBeGreaterThan(0.5);
    expect(await shown(page, 99)).toBe(0);

    await field(page).focus();
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.type("110");
    await holdFrames(page);
    await page.keyboard.press("Enter");
    await page.keyboard.press("ControlOrMeta+=");
    await page.evaluate(() => (window as unknown as Frames).releaseFrames());

    await expect(level).not.toHaveText("Fit");
    await expect(field(page)).toHaveValue("100");
    await settle(page);
    // The view is where the jump put it, zoomed: the last page shown, the first one gone.
    await expect.poll(() => shown(page, 99)).toBeGreaterThan(0.5);
    expect(await shown(page, 0)).toBe(0);
    await expect(field(page)).toHaveValue("100");
  });

  test("#1597: a jump and a zoom in one task keep the page asked for", async ({ page }) => {
    await openScans(page);
    // Smaller, so the last pages all fit at the end and only the jump says which is meant.
    await page.keyboard.press("ControlOrMeta+-");
    await expect(reader(page).getByTestId("pdf-zoom-level")).not.toHaveText("Fit");
    await field(page).fill("110");
    await field(page).evaluate((input) => {
      const press = (init: KeyboardEventInit) =>
        input.dispatchEvent(
          new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }),
        );
      press({ key: "Enter" });
      press({ key: "=", ctrlKey: true });
    });
    await expect(field(page)).toHaveValue("100");
    await settle(page);
    await page.waitForTimeout(300);
    await expect(field(page)).toHaveValue("100");
  });

  test("#1597: a window made taller keeps the page asked for in the field", async ({ page }) => {
    await openScans(page);
    await reader(page).getByTestId("pdf-scroll").focus();
    await page.keyboard.press("ControlOrMeta+-");
    await expect(reader(page).getByTestId("pdf-zoom-level")).not.toHaveText("Fit");
    await field(page).fill("99");
    await field(page).press("Enter");
    await expect(field(page)).toHaveValue("99");
    await settle(page);
    await page.setViewportSize({ width: PHONE.width, height: PHONE.height + 200 });
    await settle(page);
    await page.waitForTimeout(300);
    await expect(field(page)).toHaveValue("99");
    // The person scrolling on is what changes it.
    await reader(page)
      .getByTestId("pdf-scroll")
      .evaluate((scroll) => (scroll.scrollTop = 0));
    await expect(field(page)).toHaveValue("1");
  });
});

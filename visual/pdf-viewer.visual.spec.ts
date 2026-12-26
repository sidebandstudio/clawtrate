// A PDF in the Work pane's viewer (#1370, F-307): fit width in the pane as it opens, the pane
// dragged wide, zoomed in and scrolled sideways, the whole window, and a 40-page guide in its
// middle; and in the browser, that the divider widens the pane, that a page is drawn at its shown
// width times the screen's pixel ratio, that the keys and a pinch zoom and keep the place, and
// that a page's text can be selected. Dark, at 1440 and phone
// width. The guide is made up (apps/desktop/src/fixture/bot-guide.ts).
import { test, type Page } from "@playwright/test";
import { contextFor, expect, keepWidth, openFixture, OTTO_DISK, settle, SIZES } from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.phone)!;
const GUIDE = "lake-and-ridge-field-guide.pdf";

const reader = (page: Page) => page.getByTestId("artifact-reader");
const viewer = (page: Page) => reader(page).getByTestId("pdf-viewer");
const indicator = (page: Page) => reader(page).getByTestId("pdf-page-input");

async function openGuide(page: Page, host: "mac" | "web" = "web") {
  await openFixture(page, `scene=artifact-guide&${OTTO_DISK}&panel=closed&host=${host}`, "dark");
  const opener = page
    .getByTestId("bot-file")
    .filter({ has: page.getByText(GUIDE, { exact: true }) })
    .locator(".bot-file-open");
  await opener.scrollIntoViewIfNeeded();
  await opener.click();
  await expect(reader(page)).toHaveAttribute("data-body", "pdf");
  await expect(viewer(page)).toBeVisible({ timeout: 20_000 });
}

const copyPdf = (page: Page) =>
  page.evaluate(async () => {
    // Stand in for the clipboard, whether Copy has the text now or hands it a promise.
    let pending: Promise<string> | undefined;
    navigator.clipboard.write = async (items) => {
      pending = items[0]!.getType("text/plain").then((blob) => blob.text());
      await pending;
    };
    const data = new DataTransfer();
    const copy = new ClipboardEvent("copy", { clipboardData: data, cancelable: true });
    document.dispatchEvent(copy);
    if (!copy.defaultPrevented) return getSelection()!.toString();
    return pending ?? data.getData("text/plain");
  });

/** Keep the first page readable while the others wait for the second page's size. */
async function openWithSecondPagePending(page: Page) {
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
  await openGuide(page);
  await expect(reader(page).locator(".pdf-text")).toHaveCount(1);
  await expect(reader(page).locator(".pdf-text")).toContainText("trailhead");
}

/** Every page near the view drawn at the zoom shown, nothing hovered or focused. */
async function rest(page: Page) {
  await expect
    .poll(
      () =>
        viewer(page).evaluate((root) => {
          const scroll = root.querySelector<HTMLElement>(".pdf-scroll")!;
          const view = scroll.getBoundingClientRect();
          const shown = [...root.querySelectorAll<HTMLElement>(".pdf-page")].filter((item) => {
            const box = item.getBoundingClientRect();
            return box.bottom > view.top && box.top < view.bottom;
          });
          return shown.length > 0 && shown.every((item) => item.hasAttribute("data-drawn"));
        }),
      { timeout: 20_000 },
    )
    .toBe(true);
  await page.mouse.move(0, 0);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await settle(page);
}

const zoomTo = async (page: Page, words: string) => {
  // The zoom as the reader says it; the keys zoom whether its buttons show or folded into More.
  const now = () => reader(page).getAttribute("data-zoom");
  for (let at = await now(); at !== words; at = await now()) {
    await reader(page).getByTestId("pdf-scroll").focus();
    await page.keyboard.press("ControlOrMeta+=");
    await expect(reader(page)).not.toHaveAttribute("data-zoom", at ?? "");
  }
};

/** Every thumbnail in the strip's view drawn. */
async function stripRest(page: Page) {
  await expect
    .poll(
      () =>
        reader(page)
          .getByTestId("pdf-strip")
          .evaluate((strip) => {
            const scroll = strip
              .querySelector<HTMLElement>(".pdf-strip-scroll")!
              .getBoundingClientRect();
            return [...strip.querySelectorAll<HTMLCanvasElement>(".pdf-thumb-canvas")]
              .filter((canvas) => {
                const box = canvas.getBoundingClientRect();
                return box.bottom > scroll.top && box.top < scroll.bottom;
              })
              .every((canvas) => canvas.width > 0);
          }),
      { timeout: 20_000 },
    )
    .toBe(true);
  await page.waitForTimeout(200);
}

for (const size of [WIDE, PHONE]) {
  test.describe(`pdf viewer ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("F-307: fit width in the pane as it opens matches its baseline", async ({ page }) => {
      await openGuide(page);
      await expect(reader(page)).toHaveAttribute("data-zoom", "Fit");
      await expect(indicator(page)).toHaveValue("1");
      await expect(reader(page).locator(".pdf-page")).toHaveCount(40);
      await rest(page);
      await expect(page).toHaveScreenshot(`pdf-fit-dark-${size.name}.png`);
    });

    test("#1546: a pending PDF copy without clipboard access prompts for a second Copy", async ({
      page,
    }) => {
      await openGuide(page);
      await rest(page);
      await expect(reader(page).locator(".pdf-text").first()).toContainText("trailhead");
      await page.evaluate(() => {
        Object.defineProperty(navigator, "clipboard", { value: undefined });
        const scroll = document.querySelector<HTMLElement>(".pdf-scroll")!;
        scroll.dispatchEvent(
          new KeyboardEvent("keydown", { key: "a", ctrlKey: true, bubbles: true }),
        );
        document.dispatchEvent(
          new ClipboardEvent("copy", { clipboardData: new DataTransfer(), cancelable: true }),
        );
      });
      const notice = reader(page).getByText("The PDF text is ready. Copy again.");
      await expect(notice).toBeVisible();
      await settle(page);
      await expect(reader(page)).toHaveScreenshot(`pdf-copy-ready-dark-${size.name}.png`);
      const copied = await page.evaluate(() => {
        const data = new DataTransfer();
        document.dispatchEvent(
          new ClipboardEvent("copy", { clipboardData: data, cancelable: true }),
        );
        return data.getData("text/plain");
      });
      expect(copied).toContain("40. Getting back down");
      await expect(notice).toBeHidden();
    });

    test("F-307: zoomed to 200%, scrolled sideways inside the viewer, matches its baseline", async ({
      page,
    }) => {
      await openGuide(page);
      await zoomTo(page, "200%");
      const scroll = reader(page).getByTestId("pdf-scroll");
      await scroll.evaluate((element) => element.scrollTo({ left: 120 }));
      await expect.poll(() => scroll.evaluate((element) => element.scrollLeft)).toBeGreaterThan(0);
      // The app itself never scrolls sideways.
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(size.width);
      await rest(page);
      await expect(page).toHaveScreenshot(`pdf-zoomed-dark-${size.name}.png`);
    });

    test('F-307: the head with its "i" open matches its baseline, the page field still in view', async ({
      page,
    }) => {
      await openGuide(page);
      await reader(page)
        .getByRole("button", { name: `About ${GUIDE}` })
        .click();
      await expect(reader(page).locator(".info-tip-card")).toBeVisible();
      await expect(reader(page).locator(".info-tip-card")).toContainText("By Otto");
      await rest(page);
      await reader(page)
        .getByRole("button", { name: `About ${GUIDE}` })
        .click();
      await expect(reader(page).locator(".info-tip-card")).toBeVisible();
      await page.mouse.move(0, 0);
      await settle(page);
      // The facts take nothing from the viewer: the page field is still on the screen.
      await expect(indicator(page)).toBeInViewport();
      await expect(page).toHaveScreenshot(`pdf-facts-dark-${size.name}.png`);
    });

    test("#4050: the PDF facts close when the click moves focus to the page field", async ({
      page,
    }) => {
      await openGuide(page);
      const about = reader(page).getByRole("button", { name: `About ${GUIDE}` });
      const facts = reader(page).locator(".info-tip-card");
      await about.hover();
      await expect(facts).toBeVisible();
      // Move focus after pointerup, in the same click. No second press should be needed.
      await indicator(page).evaluate((field) => {
        document.addEventListener("click", () => field.focus(), { once: true });
      });
      await about.click();
      await expect(indicator(page)).toBeFocused();
      await page.mouse.move(0, 0);
      await expect(facts).toBeHidden();
      await expect(reader(page).locator(".files-head")).toHaveScreenshot(
        `pdf-facts-closed-dark-${size.name}.png`,
      );
      await about.click();
      await expect(facts).toBeVisible();
    });

    test("F-307: Find open with its count and its matches marked matches its baseline", async ({
      page,
    }) => {
      await openGuide(page);
      await reader(page).getByTestId("pdf-scroll").focus();
      await page.keyboard.press("ControlOrMeta+f");
      const field = reader(page).getByRole("textbox", { name: "Find in this file" });
      await expect(field).toBeFocused();
      await field.fill("trailhead");
      await expect(reader(page).locator(".find-count")).toHaveText(/^1 of \d+$/, {
        timeout: 20_000,
      });
      await rest(page);
      await expect
        .poll(() =>
          page.evaluate(
            () =>
              (CSS as unknown as { highlights: Map<string, { size: number }> }).highlights.get(
                "clawtrate-reader-find-current",
              )?.size ?? 0,
          ),
        )
        .toBe(1);
      await field.focus();
      await settle(page);
      await expect(page).toHaveScreenshot(`pdf-find-dark-${size.name}.png`);
    });

    test("F-307: a PDF with no text says so, and matches its baseline", async ({ page }) => {
      await openFixture(page, `scene=artifact-guide&${OTTO_DISK}&panel=closed`, "dark");
      const opener = page
        .getByTestId("bot-file")
        .filter({ has: page.getByText("loop-sketch.pdf", { exact: true }) })
        .locator(".bot-file-open");
      await opener.scrollIntoViewIfNeeded();
      await opener.click();
      await expect(viewer(page)).toBeVisible({ timeout: 20_000 });
      await reader(page).getByTestId("pdf-scroll").focus();
      await page.keyboard.press("ControlOrMeta+f");
      await reader(page).getByRole("textbox", { name: "Find in this file" }).fill("ridge");
      await expect(reader(page).locator(".reader-find-part")).toHaveText(
        "This PDF has no text to search.",
        { timeout: 20_000 },
      );
      await expect(reader(page).locator(".find-count")).toHaveText("No matches");
      await rest(page);
      await reader(page).getByRole("textbox", { name: "Find in this file" }).focus();
      await settle(page);
      await expect(page).toHaveScreenshot(`pdf-find-none-dark-${size.name}.png`);
    });

    test("F-307: the head at the pane's narrowest holds its actions, the zoom and the page field under the pages, and matches its baseline", async ({
      page,
    }) => {
      await keepWidth(page, "readingWidth", "392");
      await openGuide(page);
      // The zoom and the page field stand in the bar under the pages, where they act: the head
      // has room for its own actions, and nothing goes to More.
      const bar = reader(page).getByTestId("pdf-where-row");
      await expect(bar.getByRole("group", { name: "Zoom" })).toBeVisible();
      await expect(bar.getByRole("textbox", { name: "Go to page" })).toBeVisible();
      await expect(reader(page).getByTestId("reader-more")).toHaveCount(0);
      await expect(reader(page).getByRole("button", { name: "Find in this file" })).toBeVisible();
      // Back, the name, its "i" and the whole window never fold.
      await expect(reader(page).getByRole("heading", { name: GUIDE })).toBeVisible();
      await expect(reader(page).getByRole("button", { name: `About ${GUIDE}` })).toBeVisible();
      await expect(reader(page).getByTestId("artifact-wide")).toBeVisible();
      const name = await reader(page).getByRole("heading", { name: GUIDE }).boundingBox();
      expect(name!.width).toBeGreaterThanOrEqual(120);
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`pdf-narrowest-dark-${size.name}.png`);
    });

    test("F-307: a 40-page guide in its middle matches its baseline", async ({ page }) => {
      await openGuide(page);
      await indicator(page).fill("20");
      await indicator(page).press("Enter");
      await expect(indicator(page)).toHaveValue("20");
      await rest(page);
      // The first pages are far away: their pixels are given back.
      expect(
        await reader(page)
          .locator(".pdf-canvas")
          .first()
          .evaluate((canvas: HTMLCanvasElement) => canvas.width),
      ).toBe(0);
      await expect(page).toHaveScreenshot(`pdf-middle-dark-${size.name}.png`);
    });
  });
}

test.describe("pdf viewer phone strip", () => {
  test.use(contextFor(PHONE, "dark"));

  test("F-307: at phone width the whole window has no strip of pages: the pages have the room", async ({
    page,
  }) => {
    await openGuide(page);
    await reader(page).getByRole("button", { name: "Show in the whole window" }).click();
    await expect(page.locator(".shell")).toHaveAttribute("data-wide", "true");
    await expect(reader(page).locator(".pdf-page").first()).toBeVisible();
    await expect(reader(page).getByTestId("pdf-strip")).toHaveCount(0);
  });
});

test.describe("pdf viewer 1440", () => {
  test.use(contextFor(WIDE, "dark"));

  test("F-307: the pane at its widest, the conversation at its own minimum, matches its baseline", async ({
    page,
  }) => {
    await openGuide(page);
    await page.getByTestId("panel-edge").focus();
    await page.keyboard.press("End");
    const conversation = (await page.getByRole("region", { name: "Conversation" }).boundingBox())!;
    expect(Math.round(conversation.width)).toBeGreaterThanOrEqual(440);
    await rest(page);
    await expect(page).toHaveScreenshot("pdf-widest-dark-1440.png");
  });

  test("F-307: the whole window, the page at the window's full width less 32 px each side, matches its baseline", async ({
    page,
  }) => {
    await openGuide(page);
    await reader(page).getByRole("button", { name: "Show in the whole window" }).click();
    await expect(page.locator(".shell")).toHaveAttribute("data-wide", "true");
    await expect(reader(page).getByTestId("pdf-zoom-level")).toHaveText("Fit");
    await rest(page);
    const first = await reader(page)
      .locator(".pdf-page")
      .first()
      .evaluate((item) => {
        const box = item.getBoundingClientRect();
        return { left: box.left, width: box.width };
      });
    expect(Math.round(first.left)).toBe(32);
    expect(Math.round(first.width)).toBe(WIDE.width - 64);
    // The strip is closed at first.
    await expect(reader(page).getByTestId("pdf-strip")).toHaveCount(0);
    await expect(page).toHaveScreenshot("pdf-whole-window-dark-1440.png");
  });

  test("F-307: the strip of pages scrolled to the middle of the guide matches its baseline", async ({
    page,
  }) => {
    await openGuide(page);
    await reader(page).getByRole("button", { name: "Show in the whole window" }).click();
    // The count opens the strip, with the page field at its top.
    await reader(page).getByTestId("reading-count").click();
    await indicator(page).fill("20");
    await indicator(page).press("Enter");
    await expect(
      reader(page).getByRole("button", { name: "Page 20", exact: true }),
    ).toHaveAttribute("aria-current", "page");
    await rest(page);
    await stripRest(page);
    await page.mouse.move(0, 0);
    await expect(page).toHaveScreenshot("pdf-strip-middle-dark-1440.png");
  });
});

test.describe("pdf viewer behaviour", () => {
  test.use({ ...contextFor(WIDE, "dark"), deviceScaleFactor: 2 });

  test("F-307: a file opens at a reading width with no drag; the list goes back to the pane's own", async ({
    page,
  }) => {
    await openGuide(page);
    const edge = page.getByTestId("panel-edge");
    const pane = page.getByTestId("work-panel");
    // Half the room beside the sidebar: 1160 / 2.
    await expect(edge).toHaveAttribute("aria-valuenow", "580");
    await expect.poll(async () => Math.round((await pane.boundingBox())!.width)).toBe(580);
    // A page at least 480 px wide, and drawn at that width times the pixel ratio.
    const first = reader(page).locator(".pdf-page").first();
    await expect
      .poll(() => first.evaluate((item) => Math.round(item.getBoundingClientRect().width)))
      .toBeGreaterThanOrEqual(480);
    // Back to the list: the pane's own width.
    await reader(page).getByRole("button", { name: /^Back/ }).first().click();
    await expect(reader(page)).toHaveCount(0);
    await expect.poll(async () => Math.round((await pane.boundingBox())!.width)).toBe(392);
    await expect(edge).toHaveAttribute("aria-valuenow", "392");
  });

  test("F-307: the pane follows the divider while it is held, and a window made narrower mid-drag leaves the conversation its minimum", async ({
    page,
  }) => {
    await openGuide(page);
    const edge = page.getByTestId("panel-edge");
    const pane = page.getByTestId("work-panel");
    const conversation = page.getByRole("region", { name: "Conversation" });
    const box = (await edge.boundingBox())!;
    const x = box.x + box.width / 2;
    const before = Math.round((await pane.boundingBox())!.width);
    await page.mouse.move(x, box.y + 200);
    await page.mouse.down();
    await page.mouse.move(x - 100, box.y + 200, { steps: 10 });
    // Still held: the pane is already at the width under the pointer.
    await expect.poll(async () => Math.round((await pane.boundingBox())!.width)).toBe(before + 100);
    // Further, to the widest the window allows, then the window narrows (the pane still docked)
    // with the pointer held still: the pane gives way, and the conversation keeps its minimum.
    await page.mouse.move(80, box.y + 200, { steps: 10 });
    const widest = Math.round((await pane.boundingBox())!.width);
    // The pointer doesn't move: nothing but the window's width has changed.
    await page.setViewportSize({ width: 1300, height: WIDE.height });
    await expect
      .poll(async () => Math.round((await pane.boundingBox())!.width))
      .toBeLessThan(widest);
    expect(Math.round((await conversation.boundingBox())!.width)).toBeGreaterThanOrEqual(440);
    expect(Math.round((await conversation.boundingBox())!.width)).toBeLessThanOrEqual(441);
    await page.mouse.up();
    await expect
      .poll(async () => Math.round((await conversation.boundingBox())!.width))
      .toBeGreaterThanOrEqual(440);
  });

  test("F-307: dragging the divider while reading keeps a reading width apart from the pane's own; a double-click resets it", async ({
    page,
  }) => {
    await openGuide(page);
    const edge = page.getByTestId("panel-edge");
    const pane = page.getByTestId("work-panel");
    const box = (await edge.boundingBox())!;
    const x = box.x + box.width / 2;
    await page.mouse.move(x, box.y + 200);
    await page.mouse.down();
    await page.mouse.move(x - 100, box.y + 200, { steps: 10 });
    await page.mouse.up();
    await expect.poll(async () => Math.round((await pane.boundingBox())!.width)).toBe(680);
    // The keys: Left widens, Right narrows, Home goes to the narrowest, End to the widest.
    await edge.focus();
    await page.keyboard.press("ArrowLeft");
    await expect(edge).toHaveAttribute("aria-valuenow", "696");
    await page.keyboard.press("Home");
    await expect(edge).toHaveAttribute("aria-valuenow", "392");
    await page.keyboard.press("End");
    const main = (await page.locator(".main-pane").boundingBox())!.width;
    const widest = String(Math.floor(main - 440));
    await expect(edge).toHaveAttribute("aria-valuenow", widest);
    // Kept as the reading width, and only that: the pane's own is untouched.
    expect(await page.evaluate(() => localStorage.getItem("clawtrate.readingWidth"))).toBe(widest);
    expect(await page.evaluate(() => localStorage.getItem("clawtrate.panelWidth"))).toBeNull();
    // Kept across a reload.
    await page.goto(page.url());
    await openGuide(page);
    await expect(page.getByTestId("panel-edge")).toHaveAttribute("aria-valuenow", widest);
    // A double-click resets the width that shows: back to half the room.
    await page.getByTestId("panel-edge").dblclick();
    await expect(page.getByTestId("panel-edge")).toHaveAttribute("aria-valuenow", "580");
    expect(await page.evaluate(() => localStorage.getItem("clawtrate.readingWidth"))).toBeNull();
  });

  test("F-307: a drawn page's canvas is at least its shown width times the pixel ratio, again after a zoom", async ({
    page,
  }) => {
    await openGuide(page);
    const first = reader(page).locator(".pdf-page").first();
    const sharp = () =>
      first.evaluate((item) => {
        const canvas = item.querySelector("canvas")!;
        const shown = item.getBoundingClientRect().width;
        return (
          item.hasAttribute("data-drawn") && canvas.width >= Math.floor(shown * devicePixelRatio)
        );
      });
    await expect.poll(sharp, { timeout: 20_000 }).toBe(true);
    const before = await first.evaluate((item) => item.querySelector("canvas")!.width);
    await reader(page).getByRole("button", { name: "Zoom in" }).click();
    await expect.poll(sharp, { timeout: 20_000 }).toBe(true);
    expect(await first.evaluate((item) => item.querySelector("canvas")!.width)).toBeGreaterThan(
      before,
    );
  });

  test("F-307: the keys zoom and move through the document while the viewer has focus", async ({
    page,
  }) => {
    await openGuide(page);
    const scroll = reader(page).getByTestId("pdf-scroll");
    await scroll.focus();
    const mod = process.platform === "darwin" ? "Meta" : "Control";
    await page.keyboard.press(`${mod}+=`);
    await expect(reader(page).getByTestId("pdf-zoom-level")).not.toHaveText("Fit");
    await page.keyboard.press(`${mod}+0`);
    await expect(reader(page).getByTestId("pdf-zoom-level")).toHaveText("Fit");
    await page.keyboard.press("PageDown");
    await expect(indicator(page)).toHaveValue("2");
    await page.keyboard.press("End");
    await expect(indicator(page)).toHaveValue("40");
    await page.keyboard.press("Home");
    await expect(indicator(page)).toHaveValue("1");
    // The app's own zoom is untouched.
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(WIDE.width);
  });

  test("F-307: a pinch zooms around the pointer and keeps the place under it", async ({ page }) => {
    await openGuide(page);
    const scroll = reader(page).getByTestId("pdf-scroll");
    await rest(page);
    const box = (await scroll.boundingBox())!;
    const at = { x: box.x + box.width / 2, y: box.y + 260 };
    // The text under the pointer before the pinch.
    const under = () =>
      page.evaluate(({ x, y }) => {
        const span = document
          .elementsFromPoint(x, y)
          .find((element) => element.closest(".pdf-text") && element.tagName === "SPAN");
        return span?.textContent ?? null;
      }, at);
    await expect.poll(under, { timeout: 20_000 }).not.toBeNull();
    const before = await under();
    await page.mouse.move(at.x, at.y);
    // A trackpad's pinch comes as a wheel with Ctrl.
    await page.keyboard.down("Control");
    for (let step = 0; step < 6; step += 1) await page.mouse.wheel(0, -20);
    await page.keyboard.up("Control");
    await expect(reader(page).getByTestId("pdf-zoom-level")).not.toHaveText("Fit");
    await rest(page);
    // The text is written once the page is drawn: waited for, not raced.
    await expect.poll(under, { timeout: 20_000 }).toBe(before);
    // The window itself never zoomed.
    expect(await page.evaluate(() => window.visualViewport?.scale ?? 1)).toBe(1);
  });

  test("F-307: through all 40 pages and to the last, only the pages near the view stay drawn, with text", async ({
    page,
  }) => {
    await openGuide(page);
    const scroll = reader(page).getByTestId("pdf-scroll");
    for (let step = 0; step < 120; step += 1) {
      await scroll.evaluate((element) => element.scrollBy(0, element.clientHeight * 0.7));
      await page.waitForTimeout(30);
    }
    await expect(indicator(page)).toHaveValue("40");
    await rest(page);
    // The canvas may be ready first. The last page must get its selectable
    // text even when the reader never pauses on the way there.
    await expect(reader(page).locator(".pdf-page").last().locator(".pdf-text")).toContainText(
      "Lake and Ridge Loops",
      { timeout: 20_000 },
    );
    const live = await reader(page)
      .locator(".pdf-page")
      .evaluateAll((items) =>
        items
          .map((item, index) => ({
            index,
            drawn: (item.querySelector("canvas")?.width ?? 0) > 0,
            text: item.querySelectorAll(".pdf-text span").length > 0,
          }))
          .filter((each) => each.drawn || each.text)
          .map((each) => each.index),
      );
    expect(live.length).toBeGreaterThan(0);
    expect(live.length).toBeLessThanOrEqual(4);
    expect(Math.min(...live)).toBeGreaterThanOrEqual(35);
  });

  test("F-307: at 400% in the widest pane, every canvas and all of them together stay within their bounds", async ({
    page,
  }) => {
    await openGuide(page);
    await page.getByTestId("panel-edge").focus();
    await page.keyboard.press("End");
    await zoomTo(page, "400%");
    await rest(page);
    const sizes = await reader(page)
      .locator(".pdf-canvas")
      .evaluateAll((canvases) =>
        (canvases as HTMLCanvasElement[])
          .filter((canvas) => canvas.width > 0)
          .map((canvas) => [canvas.width, canvas.height] as const),
      );
    expect(sizes.length).toBeGreaterThan(0);
    for (const [width, height] of sizes) {
      expect(Math.max(width, height)).toBeLessThanOrEqual(4_096);
      expect(width * height).toBeLessThanOrEqual(8_388_608);
    }
    expect(sizes.reduce((sum, [width, height]) => sum + width * height, 0)).toBeLessThanOrEqual(
      16_777_216,
    );
  });

  test("F-307: Find reaches a word that is only on a far page: it is read, found, jumped to and marked", async ({
    page,
  }) => {
    await openGuide(page, "mac");
    await reader(page).getByRole("button", { name: "Find in this file" }).click();
    const field = reader(page).getByRole("textbox", { name: "Find in this file" });
    await expect(field).toBeFocused();
    const current = () =>
      page.evaluate(() => {
        const range = [
          ...((CSS as unknown as { highlights: Map<string, Set<Range>> }).highlights.get(
            "clawtrate-reader-find-current",
          ) ?? []),
        ][0];
        return range?.toString() ?? null;
      });
    // Typed with two spaces, found as the search matched it: one space, and marked.
    await field.fill("the  lantern");
    await expect(reader(page).locator(".find-count")).toHaveText("1 of 1", { timeout: 20_000 });
    await expect.poll(current, { timeout: 20_000 }).toBe("the lantern");
    await field.fill("lantern");
    await expect(reader(page).locator(".find-count")).toHaveText("1 of 1", { timeout: 20_000 });
    await expect(indicator(page)).toHaveValue("33");
    await expect.poll(current, { timeout: 20_000 }).toBe("lantern");
    const word = reader(page).locator(".pdf-text span", { hasText: "lantern" });
    const marks = await word.evaluate((element) => {
      const current = getComputedStyle(element, "::highlight(clawtrate-reader-find-current)");
      const selection = getComputedStyle(element, "::selection");
      return [current.backgroundColor, selection.backgroundColor];
    });
    expect(marks).not.toContain("rgba(0, 0, 0, 0)");
    expect(marks[0]).not.toBe(marks[1]);
    // Read back at the first page, Enter goes on, wrapping round to the one match, and takes the
    // view to it again; Escape closes and gives focus back.
    await indicator(page).fill("1");
    await indicator(page).press("Enter");
    await expect(indicator(page)).toHaveValue("1");
    await field.press("Enter");
    await expect(reader(page).locator(".find-count")).toHaveText("1 of 1");
    await expect(indicator(page)).toHaveValue("33");
    await field.press("Escape");
    await expect(reader(page).getByTestId("reader-find")).toHaveCount(0);
    await expect(reader(page).getByRole("button", { name: "Find in this file" })).toBeFocused();
  });

  test("#1530: a phrase over a line's end is marked where Find counts it, on the page Next goes to", async ({
    page,
  }) => {
    await openGuide(page);
    await reader(page).getByRole("button", { name: "Find in this file" }).click();
    const field = reader(page).getByRole("textbox", { name: "Find in this file" });
    await field.fill("trailhead. carry");
    const count = reader(page).locator(".find-count");
    await expect(count).toHaveText(/^1 of \d+$/, { timeout: 20_000 });
    const marks = () =>
      page.evaluate(() => {
        const registry = (CSS as unknown as { highlights: Map<string, Set<Range>> }).highlights;
        const current = [...(registry.get("clawtrate-reader-find-current") ?? [])][0];
        const item = current?.startContainer.parentElement?.closest<HTMLElement>(".pdf-page");
        const page = item?.dataset.page;
        const before = [...(registry.get("clawtrate-reader-find") ?? [])].filter(
          (range) =>
            range.startContainer.parentElement?.closest<HTMLElement>(".pdf-page")?.dataset.page ===
            page,
        );
        return {
          words: current?.toString().replace(/\s+/g, "") ?? null,
          at: before.findIndex(
            (range) => current && range.compareBoundaryPoints(Range.START_TO_START, current) === 0,
          ),
        };
      });
    // The first page has it twice, ten lines apart: the first, then the second.
    await expect.poll(marks, { timeout: 20_000 }).toEqual({ words: "trailhead.Carry", at: 0 });
    await field.press("Enter");
    await expect(count).toHaveText(/^2 of \d+$/);
    await expect.poll(marks, { timeout: 20_000 }).toEqual({ words: "trailhead.Carry", at: 1 });
  });

  test("#1546: select all in a PDF beside the chat selects nothing around its pages", async ({
    page,
  }) => {
    const ends = () =>
      page.evaluate(() => {
        const range = getSelection()!.getRangeAt(0);
        const pageOf = (node: Node) =>
          (node instanceof Element ? node : node.parentElement)?.closest<HTMLElement>(".pdf-page")
            ?.dataset.page;
        return [pageOf(range.startContainer), pageOf(range.endContainer)];
      });
    await openGuide(page);
    await expect(reader(page).locator(".pdf-text").first()).toContainText("trailhead");
    // As it opens, with nothing pressed in it yet.
    await expect(reader(page).locator(".reader-body")).toBeFocused();
    await page.keyboard.press("ControlOrMeta+a");
    expect(await ends()).toEqual(["0", "39"]);
    expect(await page.evaluate(() => getSelection()!.toString())).toContain("trailhead");
    // From a control over the pages, and from the pages.
    await page.evaluate(() => getSelection()!.removeAllRanges());
    await reader(page).getByRole("button", { name: "Zoom in" }).click();
    await page.keyboard.press("ControlOrMeta+a");
    expect(await ends()).toEqual(["0", "39"]);
    await page.evaluate(() => getSelection()!.removeAllRanges());
    await reader(page).getByTestId("pdf-scroll").focus();
    await page.keyboard.press("ControlOrMeta+a");
    expect(await ends()).toEqual(["0", "39"]);
  });

  test("#1546: copying right after Select all includes undrawn PDF pages in order", async ({
    page,
  }) => {
    await openGuide(page);
    const layers = reader(page).locator(".pdf-text");
    await expect(layers.first()).toContainText("trailhead");
    await expect(layers.last()).toBeEmpty();
    await page.keyboard.press("ControlOrMeta+a");
    const copied = await copyPdf(page);
    expect(copied.match(/^\d+\. /gm)).toEqual(Array.from({ length: 40 }, (_, i) => `${i + 1}. `));
    expect(copied).toContain("Hang the lantern at the old shelter.");
    expect(copied.trimEnd()).toMatch(/Getting back down[\s\S]*40$/);
    await expect(layers.last()).toBeEmpty();
  });

  test("#1546: Select all still copies the whole guide when more PDF pages mount before Copy", async ({
    page,
  }) => {
    await openWithSecondPagePending(page);
    await page.keyboard.press("ControlOrMeta+a");
    await expect(page.getByTestId("ask-about-this")).toBeVisible();
    await page.evaluate(() => window.dispatchEvent(new Event("releasePage")));
    await expect(reader(page).locator(".pdf-text")).toHaveCount(40);
    const copied = await copyPdf(page);
    expect(copied).toContain("1. Before you set out");
    expect(copied).toContain("40. Getting back down");
    // Shortening the same range drops the prepared text.
    await reader(page)
      .locator(".pdf-text span")
      .first()
      .evaluate((span) => {
        getSelection()!.getRangeAt(0).selectNodeContents(span);
      });
    expect(await copyPdf(page)).toBe("Lake and Ridge Loops: a field guide");
    await settle(page);
    await page.getByTestId("ask-about-this").click();
    await expect(page.getByTestId("quote-chip").locator("q")).toHaveText(
      "Lake and Ridge Loops: a field guide",
    );
  });

  test("#1546: the reader clears the pending PDF copy notice on blur", async ({ page }) => {
    await openWithSecondPagePending(page);
    await page.evaluate(() => {
      Object.defineProperty(navigator, "clipboard", { value: undefined });
    });
    await page.keyboard.press("ControlOrMeta+a");
    await page.evaluate(() => {
      document.dispatchEvent(
        new ClipboardEvent("copy", { clipboardData: new DataTransfer(), cancelable: true }),
      );
    });
    const notice = reader(page).getByText("Reading the PDF to copy its text…");
    await expect(notice).toBeVisible();
    await page.evaluate(() => window.dispatchEvent(new Event("blur")));
    await expect(notice).toBeHidden();
    await page.evaluate(() => window.dispatchEvent(new Event("releasePage")));
    await expect(reader(page).locator(".pdf-text")).toHaveCount(40);
    await expect(reader(page).getByText("The PDF text is ready. Copy again.")).toBeHidden();
  });

  test("#1546: Select all keeps the same PDF quote after scrolling to distant pages", async ({
    page,
  }) => {
    await openGuide(page);
    const layers = reader(page).locator(".pdf-text");
    await expect(layers.first()).toContainText("1. Before you set out");
    await expect(layers.nth(1)).toContainText("Reading the trail markers");
    await page.keyboard.press("ControlOrMeta+a");
    const ask = page.getByTestId("ask-about-this");
    await expect(ask).toBeVisible();
    await layers.nth(29).evaluate((layer) => layer.scrollIntoView({ block: "start" }));
    await expect(layers.nth(29)).toContainText("30. Camping above the lake");
    await expect(layers.first()).toBeEmpty();
    await reader(page)
      .getByTestId("pdf-scroll")
      .evaluate((scroll) => scroll.scrollBy(0, 20));
    await settle(page);
    await ask.click();
    const chip = page.getByTestId("quote-chip");
    await expect(chip.locator("span")).toHaveText("pages 1–2");
    await expect(chip.locator("q")).toContainText("1. Before");
  });

  test("#1546: a newer copy or leaving the document cancels a pending PDF copy", async ({
    page,
  }) => {
    await openGuide(page);
    await expect(reader(page).locator(".pdf-text").first()).toContainText("trailhead");
    const back = reader(page).getByRole("button", { name: /^Back/ }).first();
    for (const action of ["copy", "back"]) {
      const result = await back.evaluate(async (button, action) => {
        let pending: Promise<string> | undefined;
        navigator.clipboard.write = async (items) => {
          pending = items[0]!.getType("text/plain").then(
            () => "stale",
            () => "cancelled",
          );
          await pending;
        };
        // Start and interrupt the copy before the worker can return a page.
        const scroll = document.querySelector<HTMLElement>(".pdf-scroll")!;
        scroll.dispatchEvent(
          new KeyboardEvent("keydown", { key: "a", ctrlKey: true, bubbles: true }),
        );
        document.dispatchEvent(
          new ClipboardEvent("copy", { clipboardData: new DataTransfer(), cancelable: true }),
        );
        if (action === "copy") document.dispatchEvent(new ClipboardEvent("copy"));
        else (button as HTMLElement).click();
        return pending;
      }, action);
      expect(result).toBe("cancelled");
    }
    await expect(viewer(page)).toHaveCount(0);
  });

  test("F-307: the view stays where it is put while Find is still reading pages", async ({
    page,
  }) => {
    await openGuide(page);
    await rest(page);
    // A slower machine, so the search is still under way when the person scrolls.
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 8 });
    const count = reader(page).locator(".find-count");
    await reader(page).getByRole("button", { name: "Find in this file" }).click();
    const field = reader(page).getByRole("textbox", { name: "Find in this file" });
    await field.fill("blazes");
    await expect(count).toContainText("1 of", { timeout: 20_000 });
    // Scrolled on a little, the first match's page still drawn: more pages are read, and the
    // view stays.
    const scroll = viewer(page).getByTestId("pdf-scroll");
    const put = await scroll.evaluate((element) => (element.scrollTop += 300));
    await expect(count).toContainText("searching");
    await expect(count).not.toContainText("searching", { timeout: 30_000 });
    expect(
      Math.abs((await scroll.evaluate((element) => element.scrollTop)) - put),
    ).toBeLessThanOrEqual(1);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
  });

  test("F-307: Find closed half way through a search and opened again searches on to the end", async ({
    page,
  }) => {
    await openGuide(page);
    await rest(page);
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 8 });
    const count = reader(page).locator(".find-count");
    await reader(page).getByRole("button", { name: "Find in this file" }).click();
    const field = reader(page).getByRole("textbox", { name: "Find in this file" });
    await field.fill("blazes");
    await expect(count).toContainText("searching", { timeout: 20_000 });
    await field.press("Escape");
    await expect(reader(page).getByTestId("reader-find")).toHaveCount(0);
    await reader(page).getByRole("button", { name: "Find in this file" }).click();
    await expect(count).toHaveText(/^1 of \d+$/, { timeout: 30_000 });
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
  });

  test("F-307: a PDF reopens at the page it was read at", async ({ page }) => {
    await openGuide(page);
    await indicator(page).fill("20");
    await indicator(page).press("Enter");
    await expect(indicator(page)).toHaveValue("20");
    await page.waitForTimeout(300);
    await reader(page).getByRole("button", { name: /^Back/ }).first().click();
    await expect(reader(page)).toHaveCount(0);
    const opener = page
      .getByTestId("bot-file")
      .filter({ has: page.getByText(GUIDE, { exact: true }) })
      .locator(".bot-file-open");
    await opener.click();
    await expect(viewer(page)).toBeVisible({ timeout: 20_000 });
    await expect(indicator(page)).toHaveValue("20");
  });

  test("F-634: a PDF reopens at the zoom and the page it was read at, never drawn at another zoom first", async ({
    page,
  }) => {
    await openGuide(page);
    await zoomTo(page, "150%");
    await indicator(page).fill("12");
    await indicator(page).press("Enter");
    await expect(indicator(page)).toHaveValue("12");
    // A jump is kept at once; the pages drawn there, with no fixed wait.
    await rest(page);
    await reader(page).getByRole("button", { name: /^Back/ }).first().click();
    await expect(reader(page)).toHaveCount(0);
    // Every zoom the reader says from here on, from its first: none but the one it was read at.
    await page.evaluate(() => {
      const seen: string[] = [];
      (window as unknown as { zooms: string[] }).zooms = seen;
      new MutationObserver(() => {
        const zoom = document
          .querySelector('[data-testid="artifact-reader"]')
          ?.getAttribute("data-zoom");
        if (zoom && seen.at(-1) !== zoom) seen.push(zoom);
      }).observe(document.body, {
        subtree: true,
        childList: true,
        attributes: true,
        attributeFilter: ["data-zoom"],
      });
    });
    await page
      .getByTestId("bot-file")
      .filter({ has: page.getByText(GUIDE, { exact: true }) })
      .locator(".bot-file-open")
      .click();
    await expect(viewer(page)).toBeVisible({ timeout: 20_000 });
    await expect(reader(page)).toHaveAttribute("data-zoom", "150%");
    await expect(indicator(page)).toHaveValue("12");
    await rest(page);
    expect(await page.evaluate(() => (window as unknown as { zooms: string[] }).zooms)).toEqual([
      "150%",
    ]);
  });

  test("F-634: a PDF read at Fit reopens at Fit, fitted to the pane's width as it is now", async ({
    page,
  }) => {
    await openGuide(page);
    await zoomTo(page, "150%");
    await reader(page).getByTestId("pdf-zoom-level").click();
    await expect(reader(page)).toHaveAttribute("data-zoom", "Fit");
    await rest(page);
    const wide = (await viewer(page).locator(".pdf-page").first().boundingBox())!.width;
    await reader(page).getByRole("button", { name: /^Back/ }).first().click();
    await expect(reader(page)).toHaveCount(0);
    // A narrower pane than it was read in.
    await page.addStyleTag({ content: ".work-panel { width: 420px !important; }" });
    await page
      .getByTestId("bot-file")
      .filter({ has: page.getByText(GUIDE, { exact: true }) })
      .locator(".bot-file-open")
      .click();
    await expect(viewer(page)).toBeVisible({ timeout: 20_000 });
    await expect(reader(page)).toHaveAttribute("data-zoom", "Fit");
    await rest(page);
    // Fit, not the share it drew at before: the page is as wide as the narrower pane fits.
    const narrow = (await viewer(page).locator(".pdf-page").first().boundingBox())!.width;
    expect(narrow).toBeLessThan(wide - 40);
    const room = await viewer(page)
      .getByTestId("pdf-scroll")
      .evaluate((scroll) => scroll.clientWidth);
    expect(narrow).toBeLessThanOrEqual(room);
  });

  test("F-307: a page asked for by number stays the one shown when two short pages both fit", async ({
    page,
  }) => {
    await openFixture(page, `scene=artifact-pane&${OTTO_DISK}&panel=closed`, "dark");
    const opener = page
      .getByTestId("bot-file")
      .filter({ has: page.getByText("reviews-draft.pdf", { exact: true }) })
      .locator(".bot-file-open");
    await opener.scrollIntoViewIfNeeded();
    await opener.click();
    await expect(viewer(page)).toBeVisible({ timeout: 20_000 });
    await indicator(page).fill("2");
    await indicator(page).press("Enter");
    await page.waitForTimeout(300);
    await expect(indicator(page)).toHaveValue("2");
    // The jump's own scroll, short of the page, doesn't keep the first page in its place: in a
    // shorter window, where the page can come up to the top, it reopens at the page asked for.
    await reader(page).getByRole("button", { name: /^Back/ }).first().click();
    await expect(reader(page)).toHaveCount(0);
    await page.setViewportSize({ width: WIDE.width, height: 620 });
    await opener.click();
    await expect(viewer(page)).toBeVisible({ timeout: 20_000 });
    await expect(indicator(page)).toHaveValue("2");
  });

  test("F-307: a page's text is there to select and copy, as text only, near the view alone", async ({
    page,
  }) => {
    await openGuide(page);
    const first = reader(page).locator(".pdf-page").first();
    await expect(first.locator(".pdf-text")).toContainText("Before you set out", {
      timeout: 20_000,
    });
    // Text only: spans of plain text, no link, no form field, no id from the file.
    const kinds = await first
      .locator(".pdf-text")
      .evaluate((layer) => [
        ...new Set([...layer.querySelectorAll("*")].map((each) => each.tagName)),
      ]);
    expect(kinds.every((tag) => tag === "SPAN" || tag === "BR" || tag === "DIV")).toBe(true);
    // The heading is marked content with a link in the file. Neither reaches the page.
    await expect(first.locator("a, input, [tabindex], [id], .markedContent")).toHaveCount(0);
    // Selected with the pointer, it is the page's own words.
    const heading = first.locator(".pdf-text span", { hasText: "Before you set out" });
    const line = (await heading.boundingBox())!;
    await page.mouse.move(line.x + 2, line.y + line.height / 2);
    await page.mouse.down();
    await page.mouse.move(line.x + line.width + 6, line.y + line.height / 2, { steps: 6 });
    await page.mouse.up();
    expect(await page.evaluate(() => getSelection()?.toString() ?? "")).toContain("set out");
    // A page far from the view keeps no text.
    await reader(page).getByTestId("pdf-page-input").fill("30");
    await reader(page).getByTestId("pdf-page-input").press("Enter");
    await expect(first.locator(".pdf-text span")).toHaveCount(0);
  });

  for (const key of ["Tab", "Shift+Tab"]) {
    test(`#1546: ${key} leaves the PDF thumbnails after scrolling the document, and returning lands on the page in view`, async ({
      page,
    }) => {
      await openGuide(page);
      await reader(page).getByRole("button", { name: "Show in the whole window" }).click();
      await reader(page).getByTestId("reading-count").click();
      const strip = reader(page).getByTestId("pdf-strip");
      const scroll = reader(page).getByTestId("pdf-scroll");
      const thumb = (number: number) =>
        strip.getByRole("button", { name: `Page ${number}`, exact: true });
      const forward = key === "Tab";
      await indicator(page).focus();
      await page.keyboard.press("Tab");
      await expect(thumb(1)).toBeFocused();
      if (!forward) {
        await page.keyboard.press("ArrowDown");
        await expect(thumb(2)).toBeFocused();
      }

      // Move the document one page with the wheel, leaving focus on the old thumbnail.
      const { height } = (await scroll.locator(".pdf-page").first().boundingBox())!;
      await scroll.hover();
      await page.mouse.wheel(0, forward ? height : -height);
      const current = forward ? 2 : 1;
      await expect(thumb(current)).toHaveAttribute("aria-current", "page");
      await expect(thumb(forward ? 1 : 2)).toBeFocused();
      await page.keyboard.press(key);
      await expect(forward ? scroll : indicator(page)).toBeFocused();
      await page.keyboard.press(forward ? "Shift+Tab" : "Tab");
      await expect(thumb(current)).toBeFocused();
      await page.keyboard.press("ArrowDown");
      await expect(thumb(current + 1)).toBeFocused();
      await expect(indicator(page)).toHaveValue(String(current + 1));
    });
  }

  test("F-307: the strip of pages: the whole window only, the page read marked, a click and the arrow keys jump, far thumbnails let go within their budget", async ({
    page,
  }) => {
    await openGuide(page);
    const strip = reader(page).getByTestId("pdf-strip");
    const thumb = (number: number) =>
      reader(page).getByRole("button", { name: `Page ${number}`, exact: true });
    // Beside the conversation, no strip.
    await expect(strip).toHaveCount(0);
    await reader(page).getByRole("button", { name: "Show in the whole window" }).click();
    // Closed at first; the count opens it.
    await expect(strip).toHaveCount(0);
    await reader(page).getByTestId("reading-count").click();
    await expect(strip).toBeVisible();
    await expect(thumb(1)).toHaveAttribute("aria-current", "page");
    // A click jumps.
    await thumb(3).click();
    await expect(indicator(page)).toHaveValue("3");
    await expect(thumb(3)).toHaveAttribute("aria-current", "page");
    await expect(thumb(1)).not.toHaveAttribute("aria-current", "page");
    // The arrow keys go on and back, focus with them; End to the last page.
    await page.keyboard.press("ArrowDown");
    await expect(indicator(page)).toHaveValue("4");
    await expect(thumb(4)).toBeFocused();
    await page.keyboard.press("ArrowUp");
    await expect(indicator(page)).toHaveValue("3");
    await page.keyboard.press("End");
    await expect(indicator(page)).toHaveValue("40");
    await expect(thumb(40)).toBeFocused();
    // The strip followed: its first thumbnails are far, and gave their pixels back; all drawn
    // stay within their own budget.
    await stripRest(page);
    await expect(strip.locator(".pdf-thumb-canvas").first()).toHaveJSProperty("width", 0);
    const pixels = await strip.evaluate((element) =>
      [...element.querySelectorAll<HTMLCanvasElement>(".pdf-thumb-canvas")].reduce(
        (sum, canvas) => sum + canvas.width * canvas.height,
        0,
      ),
    );
    expect(pixels).toBeGreaterThan(0);
    expect(pixels).toBeLessThanOrEqual(1_048_576);
    // An arrow at an end changes nothing and leaves nothing waiting: after Tab out of the strip,
    // the document's own keys keep focus in the document.
    await thumb(40).focus();
    await page.keyboard.press("Home");
    await expect(thumb(1)).toBeFocused();
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("Tab");
    await expect(reader(page).getByTestId("pdf-scroll")).toBeFocused();
    await page.keyboard.press("PageDown");
    await expect(indicator(page)).toHaveValue("2");
    await page.keyboard.press("Home");
    await expect(indicator(page)).toHaveValue("1");
    await expect(reader(page).getByTestId("pdf-scroll")).toBeFocused();
    // Back beside the conversation, and no strip again.
    await reader(page).getByRole("button", { name: "Close", exact: true }).click();
    await expect(strip).toHaveCount(0);
  });

  test("F-307: a selection across three pages keeps its text when they are let go, and copies whole", async ({
    page,
  }) => {
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    await openGuide(page);
    const item = (index: number) => reader(page).locator(`.pdf-page[data-page="${index}"]`);
    const scroll = reader(page).getByTestId("pdf-scroll");
    // In the middle of page 2, so the pages either side are drawn with their text.
    await scroll.evaluate((element) => {
      const second = element.querySelector<HTMLElement>('.pdf-page[data-page="1"]')!;
      element.scrollTop = second.offsetTop + second.offsetHeight / 2 - element.clientHeight / 2;
    });
    for (const index of [0, 1, 2])
      await expect(item(index).locator(".pdf-text span").first()).toBeAttached({ timeout: 20_000 });
    // From page 1's heading to page 3's, as a person selects with the pointer or Shift.
    const passage = await page.evaluate(() => {
      const heading = (page: number) =>
        [...document.querySelectorAll(`.pdf-page[data-page="${page}"] .pdf-text span`)].find(
          (span) => /^\d+\. /.test(span.textContent ?? ""),
        )!.firstChild!;
      const end = heading(2);
      getSelection()!.setBaseAndExtent(heading(0), 0, end, end.textContent!.length);
      return getSelection()!.toString();
    });
    expect(passage).toContain("1. Before you set out");
    expect(passage).toContain("2. Reading the trail markers");
    expect(passage).toContain("3. Water and where to find it");
    // Scrolled on far past them: they give their pixels back and keep their text.
    await scroll.evaluate((element) => {
      element.scrollTop = element.querySelector<HTMLElement>(
        '.pdf-page[data-page="29"]',
      )!.offsetTop;
    });
    await expect(item(0).locator("canvas")).toHaveJSProperty("width", 0);
    await expect(item(2).locator("canvas")).toHaveJSProperty("width", 0);
    await expect(item(29)).toHaveAttribute("data-drawn", "true", { timeout: 20_000 });
    expect(await page.evaluate(() => getSelection()!.toString())).toBe(passage);
    await page.keyboard.press("ControlOrMeta+c");
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(passage);
    // Once the selection goes, so does their text.
    await page.evaluate(() => getSelection()!.removeAllRanges());
    await expect(item(0).locator(".pdf-text span")).toHaveCount(0);
  });
});

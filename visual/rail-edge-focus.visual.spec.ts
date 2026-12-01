// The sidebar's edge when its window or tab changes mid-drag (#1464). The button can then be let go
// outside the window, and the page hears no pointerup, pointercancel or lostpointercapture, so the
// drag ends as the window loses focus or the page is hidden, where it was. Back in the window, ⌘B
// folds, the first press lands where it is pressed, and another drag starts from the width the
// first one left.
//
// Native or simulated: the window's focus is the browser's own. Playwright's focus emulation, which
// keeps every page focused, is turned off, and the window is minimised and restored over CDP, so
// `blur` and `focus` come from Chromium. The mouse is CDP's input, with the button up or down as
// each step says, since a button let go outside the window never reaches the page. Headless
// Chromium never hides a page, so the hidden page is simulated in the page: `visibilityState` is
// set and `visibilitychange` sent, with no blur.
import { test, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, SIZES } from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;

const edge = (page: Page) => page.getByRole("separator", { name: "Sidebar width" });
const rail = (page: Page) => page.getByRole("navigation", { name: "Bots" });
const railWidth = async (page: Page) => Math.round((await rail(page).boundingBox())!.width);
const kept = (page: Page) => page.evaluate(() => localStorage.getItem("clawtrate.railWidth"));
const shell = (page: Page) => page.locator(".shell");
const focused = (page: Page) => page.evaluate(() => document.hasFocus());

/** The page's window and mouse as the browser has them, over CDP. */
async function nativeWindow(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: false });
  const browser = await page.context().browser()!.newBrowserCDPSession();
  const { targetInfo } = await cdp.send("Target.getTargetInfo");
  const { windowId } = await browser.send("Browser.getWindowForTarget", {
    targetId: targetInfo.targetId,
  });
  const mouse = (
    type: "mousePressed" | "mouseMoved" | "mouseReleased",
    x: number,
    y: number,
    down: boolean,
  ) =>
    cdp.send("Input.dispatchMouseEvent", {
      type,
      x,
      y,
      button: type === "mouseMoved" && !down ? "none" : "left",
      buttons: down ? 1 : 0,
      clickCount: type === "mouseMoved" ? 0 : 1,
    });
  const windowState = (state: "minimized" | "normal") =>
    browser.send("Browser.setWindowBounds", { windowId, bounds: { windowState: state } });
  return {
    /** Press on the edge's middle and move, held, to `to`; the button stays down. */
    async hold(to: number) {
      const box = (await edge(page).boundingBox())!;
      const x = box.x + box.width / 2;
      const y = box.y + box.height / 2;
      await mouse("mousePressed", x, y, true);
      for (let step = 1; step <= 8; step++)
        await mouse("mouseMoved", x + ((to - x) * step) / 8, y, true);
      await expect.poll(() => railWidth(page)).toBe(to);
      await expect(shell(page)).toHaveAttribute("data-resizing", "true");
      return y;
    },
    move: (x: number, y: number, down: boolean) => mouse("mouseMoved", x, y, down),
    release: (x: number, y: number) => mouse("mouseReleased", x, y, false),
    /** A press and release where nothing moved first. */
    async click(x: number, y: number) {
      await mouse("mousePressed", x, y, true);
      await mouse("mouseReleased", x, y, false);
    },
    /** The window loses focus to another, then has it again. */
    async away() {
      await windowState("minimized");
      await expect.poll(() => focused(page)).toBe(false);
    },
    async back() {
      await windowState("normal");
      await expect.poll(() => focused(page)).toBe(true);
    },
  };
}

/** Simulated: the page hidden, then shown, with no blur. */
const visibility = (page: Page, hidden: boolean) =>
  page.evaluate((hidden) => {
    if (hidden)
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        get: () => "hidden",
      });
    else delete (document as { visibilityState?: string }).visibilityState;
    document.dispatchEvent(new Event("visibilitychange"));
  }, hidden);

test.describe("the sidebar's edge when the window changes mid-drag, desktop", () => {
  test.use(contextFor(WIDE, "dark"));

  test("#1464: native blur: the window loses focus mid-drag and the button is let go outside it; the drag ends where it was and is kept, and back in the window ⌘B folds with no pointer move first", async ({
    page,
  }) => {
    await openFixture(page, `scene=composer&${OTTO_DISK}`);
    const native = await nativeWindow(page);
    await native.hold(340);
    await native.away();
    await expect(shell(page)).not.toHaveAttribute("data-resizing");
    await expect(edge(page)).toHaveAttribute("aria-valuenow", "340");
    expect(await kept(page)).toBe("340");
    await native.back();
    await page.keyboard.press("ControlOrMeta+b");
    await expect.poll(() => railWidth(page)).toBe(72);
    await page.keyboard.press("ControlOrMeta+b");
    await expect.poll(() => railWidth(page)).toBe(340);
    // Opened again, the app has the width.
    await page.reload();
    await page.locator(".app").waitFor();
    expect(await railWidth(page)).toBe(340);
  });

  test("#1464: native blur: back in the window, the first press lands where it is pressed; the message field takes it, not the edge, and the width stays", async ({
    page,
  }) => {
    await openFixture(page, `scene=composer&${OTTO_DISK}`);
    const native = await nativeWindow(page);
    await native.hold(340);
    await native.away();
    await native.back();
    const field = page.locator(".composer-input");
    const box = (await field.boundingBox())!;
    await native.click(box.x + 20, box.y + box.height / 2);
    await expect(field).toBeFocused();
    expect(await railWidth(page)).toBe(340);
    await expect(edge(page)).toHaveAttribute("aria-valuenow", "340");
    await expect(shell(page)).not.toHaveAttribute("data-resizing");
  });

  test("#1464: native blur: back in the window, another drag starts from the width the first one left and is kept where it is let go", async ({
    page,
  }) => {
    await openFixture(page, `scene=main&${OTTO_DISK}`);
    const native = await nativeWindow(page);
    await native.hold(340);
    await native.away();
    await native.back();
    const y = await native.hold(380);
    await native.release(380, y);
    await expect(shell(page)).not.toHaveAttribute("data-resizing");
    expect(await railWidth(page)).toBe(380);
    expect(await kept(page)).toBe("380");
  });

  test("#1464: native blur: a drag let go in the window is kept as before, and the window losing focus afterwards changes nothing", async ({
    page,
  }) => {
    await openFixture(page, `scene=main&${OTTO_DISK}`);
    const native = await nativeWindow(page);
    const y = await native.hold(344);
    await native.release(344, y);
    await expect(shell(page)).not.toHaveAttribute("data-resizing");
    expect(await kept(page)).toBe("344");
    await native.away();
    await native.back();
    await native.move(700, 450, false);
    expect(await railWidth(page)).toBe(344);
    await expect(edge(page)).toHaveAttribute("aria-valuenow", "344");
    expect(await kept(page)).toBe("344");
    await page.keyboard.press("ControlOrMeta+b");
    await expect.poll(() => railWidth(page)).toBe(72);
    await page.keyboard.press("ControlOrMeta+b");
    await expect.poll(() => railWidth(page)).toBe(344);
  });

  test("#1464: simulated hidden page: hidden mid-drag with no blur, the drag ends where it was and is kept; shown again, ⌘B folds and the first press lands where it is pressed", async ({
    page,
  }) => {
    await openFixture(page, `scene=composer&${OTTO_DISK}`);
    const native = await nativeWindow(page);
    await native.hold(340);
    await visibility(page, true);
    await expect(shell(page)).not.toHaveAttribute("data-resizing");
    await expect(edge(page)).toHaveAttribute("aria-valuenow", "340");
    expect(await kept(page)).toBe("340");
    await visibility(page, false);
    expect(await focused(page)).toBe(true);
    await page.keyboard.press("ControlOrMeta+b");
    await expect.poll(() => railWidth(page)).toBe(72);
    const field = page.locator(".composer-input");
    const box = (await field.boundingBox())!;
    await native.click(box.x + 20, box.y + box.height / 2);
    await expect(field).toBeFocused();
  });
});

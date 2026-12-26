// The sidebar's edge and the keyboard (#1410): Escape during a drag ends it and keeps nothing,
// Enter during a drag goes back to the default and ends the drag too, and in a window whose width
// isn't a whole number of pixels the widest width End or a drag reaches is still one this device
// reads back. The Work pane's edge is the same edge, and takes the same keys. The app is on its
// engine (`rail-engine.ts`).
import { test, type Locator, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, SIZES } from "./fixture.ts";
import { railOnEngine } from "./rail-engine.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;

const edge = (page: Page) => page.getByRole("separator", { name: "Sidebar width" });
const rail = (page: Page) => page.getByRole("navigation", { name: "Bots" });
const railWidth = async (page: Page) => Math.round((await rail(page).boundingBox())!.width);
const kept = (page: Page) => page.evaluate(() => localStorage.getItem("clawtrate.railWidth"));
/** A width variable on the shell: the kept `--rail`, or the drag's `--rail-live` over it. */
const shellWidth = (page: Page, name: string) =>
  page.evaluate(
    (name) => (document.querySelector(".shell") as HTMLElement).style.getPropertyValue(name),
    name,
  );
const ownRail = (page: Page) => shellWidth(page, "--rail");
const liveRail = (page: Page) => shellWidth(page, "--rail-live");

/** Press on the edge's middle and move the pointer to `to`, in steps, holding the button. */
async function press(page: Page, to: number, on: Locator = edge(page)) {
  const box = (await on.boundingBox())!;
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + box.width / 2, y);
  await page.mouse.down();
  await page.mouse.move(to, y, { steps: 12 });
  return y;
}

/** What the pointer's moves land on from now: an edge while it holds the pointer. */
const watchMoves = (page: Page) =>
  page.evaluate(() => {
    const seen: string[] = [];
    (window as unknown as { moves: string[] }).moves = seen;
    window.addEventListener(
      "pointermove",
      (event) =>
        seen.push((event.target as Element).closest("[role=separator]") ? "edge" : "other"),
      true,
    );
  });
const moves = (page: Page) => page.evaluate(() => (window as unknown as { moves: string[] }).moves);

test.describe("the sidebar's edge and the keyboard, desktop", () => {
  test.use(contextFor(WIDE, "dark"));

  test("#1410: Escape during a drag ends it where it began and keeps nothing; the pointer is the conversation's again before it is let go", async ({
    page,
  }) => {
    await openFixture(page, `scene=main&${OTTO_DISK}`);
    await railOnEngine(page);
    const y = await press(page, 360);
    await expect.poll(() => railWidth(page)).toBe(360);
    await expect(page.locator(".shell")).toHaveAttribute("data-resizing", "true");
    await page.keyboard.press("Escape");
    await expect(page.locator(".shell")).not.toHaveAttribute("data-resizing");
    await expect(edge(page)).toHaveAttribute("aria-valuenow", "280");
    expect(await railWidth(page)).toBe(280);
    // The default is the stylesheet's again, with nothing of the drag over it.
    expect(await ownRail(page)).toBe("");
    expect(await liveRail(page)).toBe("");
    // The button is still down: the edge no longer has the pointer, and its moves resize nothing.
    await watchMoves(page);
    await page.mouse.move(700, y, { steps: 6 });
    expect(await moves(page)).not.toContain("edge");
    expect(await railWidth(page)).toBe(280);
    await page.mouse.up();
    expect(await railWidth(page)).toBe(280);
    expect(await kept(page)).toBeNull();
    await page.reload();
    await page.locator(".app").waitFor();
    await railOnEngine(page);
    expect(await railWidth(page)).toBe(280);
  });

  test("#1410: Escape during a drag that reached the rail of pictures goes back to the width kept before it", async ({
    page,
  }) => {
    await openFixture(page, `scene=main&${OTTO_DISK}`);
    await railOnEngine(page);
    await press(page, 312);
    await page.mouse.up();
    expect(await kept(page)).toBe("312");
    await press(page, 100);
    await expect.poll(() => railWidth(page)).toBe(72);
    await expect(rail(page)).toHaveAttribute("data-width", "pictures");
    await page.keyboard.press("Escape");
    await expect(rail(page)).not.toHaveAttribute("data-width");
    await expect.poll(() => railWidth(page)).toBe(312);
    await expect(edge(page)).toHaveAttribute("aria-valuenow", "312");
    expect(await ownRail(page)).toBe("312px");
    expect(await liveRail(page)).toBe("");
    await page.mouse.move(40, 400, { steps: 4 });
    await page.mouse.up();
    expect(await railWidth(page)).toBe(312);
    expect(await kept(page)).toBe("312");
    // Escape again, with no drag, changes nothing.
    await edge(page).focus();
    await page.keyboard.press("Escape");
    expect(await railWidth(page)).toBe(312);
    expect(await kept(page)).toBe("312");
  });

  test("#1410: Enter during a drag goes back to the default and ends the drag; letting go then keeps nothing", async ({
    page,
  }) => {
    await openFixture(page, `scene=main&${OTTO_DISK}`);
    await railOnEngine(page);
    await press(page, 312);
    await page.mouse.up();
    expect(await kept(page)).toBe("312");
    const y = await press(page, 360);
    await expect.poll(() => railWidth(page)).toBe(360);
    await page.keyboard.press("Enter");
    await expect(page.locator(".shell")).not.toHaveAttribute("data-resizing");
    await expect(edge(page)).toHaveAttribute("aria-valuenow", "280");
    expect(await railWidth(page)).toBe(280);
    expect(await kept(page)).toBeNull();
    expect(await ownRail(page)).toBe("");
    expect(await liveRail(page)).toBe("");
    await watchMoves(page);
    await page.mouse.move(380, y, { steps: 6 });
    expect(await moves(page)).not.toContain("edge");
    await page.mouse.up();
    expect(await railWidth(page)).toBe(280);
    expect(await kept(page)).toBeNull();
    await page.reload();
    await page.locator(".app").waitFor();
    await railOnEngine(page);
    expect(await railWidth(page)).toBe(280);
  });

  test("#1410: the Work pane's edge takes the same keys: Escape mid-drag keeps nothing, Enter mid-drag goes back to the default and ends the drag", async ({
    page,
  }) => {
    await openFixture(page, `scene=main&${OTTO_DISK}&panel=open`);
    await railOnEngine(page);
    const divider = page.getByTestId("panel-edge");
    const pane = page.getByTestId("work-panel");
    const paneWidth = async () => Math.round((await pane.boundingBox())!.width);
    const keptPane = () => page.evaluate(() => localStorage.getItem("clawtrate.panelWidth"));
    const middle = async () => {
      const box = (await divider.boundingBox())!;
      return box.x + box.width / 2;
    };
    await expect(divider).toHaveAttribute("aria-valuenow", "392");
    const y = await press(page, (await middle()) - 100, divider);
    await expect.poll(paneWidth).toBe(492);
    await page.keyboard.press("Escape");
    await expect(page.locator(".shell")).not.toHaveAttribute("data-resizing");
    await expect(divider).toHaveAttribute("aria-valuenow", "392");
    expect(await paneWidth()).toBe(392);
    expect(await shellWidth(page, "--panel-width-live")).toBe("");
    await watchMoves(page);
    await page.mouse.move((await middle()) - 160, y, { steps: 4 });
    expect(await moves(page)).not.toContain("edge");
    await page.mouse.up();
    expect(await paneWidth()).toBe(392);
    expect(await keptPane()).toBeNull();
    // Kept wider, then Enter mid-drag: the default, and letting go keeps nothing.
    await press(page, (await middle()) - 100, divider);
    await page.mouse.up();
    expect(await keptPane()).toBe("492");
    await press(page, (await middle()) - 100, divider);
    await expect.poll(paneWidth).toBe(592);
    await page.keyboard.press("Enter");
    await expect(page.locator(".shell")).not.toHaveAttribute("data-resizing");
    await expect(divider).toHaveAttribute("aria-valuenow", "392");
    expect(await keptPane()).toBeNull();
    await page.mouse.move((await middle()) - 160, y, { steps: 4 });
    await page.mouse.up();
    expect(await paneWidth()).toBe(392);
    expect(await keptPane()).toBeNull();
  });

  test("#1410: Escape after the window narrowed mid-drag says the width the sidebar has now, keeps the width kept, and lets go of the pointer", async ({
    page,
  }) => {
    await page.addInitScript(() => localStorage.setItem("clawtrate.railWidth", "400"));
    await openFixture(page, `scene=main&${OTTO_DISK}`);
    await railOnEngine(page);
    expect(await railWidth(page)).toBe(400);
    const y = await press(page, 380);
    await expect.poll(() => railWidth(page)).toBe(380);
    // The window narrows with the button still held: the width kept is fitted to it.
    await page.setViewportSize({ width: 800, height: 700 });
    await expect(edge(page)).toHaveAttribute("aria-valuemax", "360");
    await page.keyboard.press("Escape");
    await expect(page.locator(".shell")).not.toHaveAttribute("data-resizing");
    expect(await liveRail(page)).toBe("");
    expect(await railWidth(page)).toBe(360);
    await expect(edge(page)).toHaveAttribute("aria-valuenow", "360");
    await expect(edge(page)).toHaveAttribute("aria-valuetext", "360 pixels");
    expect(await kept(page)).toBe("400");
    await watchMoves(page);
    await page.mouse.move(600, y, { steps: 6 });
    expect(await moves(page)).not.toContain("edge");
    await page.mouse.up();
    expect(await railWidth(page)).toBe(360);
    expect(await kept(page)).toBe("400");
    // The width kept is the person's: a wider window gives it back.
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect.poll(() => railWidth(page)).toBe(400);
    await expect(edge(page)).toHaveAttribute("aria-valuenow", "400");
  });

  test("#1410: a held sidebar fits a shrinking window before the pointer moves or lets go", async ({
    page,
  }) => {
    await openFixture(page, `scene=main&${OTTO_DISK}`);
    await railOnEngine(page);
    await press(page, 312);
    await page.mouse.up();
    await press(page, 380);
    await expect.poll(() => railWidth(page)).toBe(380);
    await page.setViewportSize({ width: 800, height: 700 });
    await expect(edge(page)).toHaveAttribute("aria-valuemax", "360");
    await expect.poll(() => railWidth(page)).toBe(360);
    await expect(edge(page)).toHaveAttribute("aria-valuenow", "360");
    await expect(edge(page)).toHaveAttribute("aria-valuetext", "360 pixels");
    expect(await kept(page)).toBe("312");
    // The pointer hasn't moved. Widening gives the drag its width back until Escape.
    await page.setViewportSize({ width: WIDE.width, height: WIDE.height });
    await expect.poll(() => railWidth(page)).toBe(380);
    await page.keyboard.press("Escape");
    await page.mouse.up();
    expect(await railWidth(page)).toBe(312);
    expect(await kept(page)).toBe("312");
    await press(page, 380);
    await expect.poll(() => railWidth(page)).toBe(380);
    await page.setViewportSize({ width: 800, height: 700 });
    await expect.poll(() => railWidth(page)).toBe(360);
    await page.mouse.up();
    expect(await kept(page)).toBe("360");
  });

  test("#1410: dragging past the width where Work docks cancels the drag before release", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await openFixture(page, `scene=main&${OTTO_DISK}&panel=open`);
    await railOnEngine(page);
    await press(page, 304);
    await page.mouse.up();
    expect(await kept(page)).toBe("304");
    const y = await press(page, 320);
    await expect.poll(() => railWidth(page)).toBe(320);
    await expect(page.getByTestId("panel-edge")).toBeVisible();
    await page.mouse.move(360, y);
    await expect(page.locator(".shell")).not.toHaveAttribute("data-resizing");
    await expect(page.getByTestId("panel-edge")).toBeVisible();
    await expect(rail(page)).not.toHaveAttribute("inert");
    expect(await liveRail(page)).toBe("");
    expect(await railWidth(page)).toBe(304);
    await watchMoves(page);
    await page.mouse.move(600, y, { steps: 4 });
    expect(await moves(page)).not.toContain("edge");
    await page.mouse.up();
    expect(await kept(page)).toBe("304");
    await page.reload();
    await page.locator(".app").waitFor();
    await railOnEngine(page);
    expect(await railWidth(page)).toBe(304);
    await expect(page.getByTestId("panel-edge")).toBeVisible();
  });

  test("#1410: a window resize that undocks Work cancels the held sidebar without saving it", async ({
    page,
  }) => {
    await openFixture(page, `scene=main&${OTTO_DISK}&panel=open`);
    await railOnEngine(page);
    await press(page, 360);
    await expect.poll(() => railWidth(page)).toBe(360);
    await page.setViewportSize({ width: 1200, height: 800 });
    await expect(page.getByRole("dialog", { name: "Work" })).toBeVisible();
    await expect(page.locator(".shell")).not.toHaveAttribute("data-resizing");
    expect(await liveRail(page)).toBe("");
    await page.mouse.up();
    expect(await kept(page)).toBeNull();
    await page.setViewportSize({ width: WIDE.width, height: WIDE.height });
    await expect(page.getByTestId("panel-edge")).toBeVisible();
    expect(await railWidth(page)).toBe(280);
  });

  test("#1410: a cancelled drag out of pictures preserves the width the fold key brings back", async ({
    page,
  }) => {
    await openFixture(page, `scene=main&${OTTO_DISK}&panel=open`);
    await railOnEngine(page);
    await press(page, 312);
    await page.mouse.up();
    await page.keyboard.press("ControlOrMeta+b");
    await expect.poll(() => railWidth(page)).toBe(72);
    await expect(page.locator("[data-folding]")).toHaveCount(0);
    await page.setViewportSize({ width: 1100, height: 800 });
    await expect(page.getByTestId("panel-edge")).toBeVisible();
    const y = await press(page, 72);
    await expect(page.locator(".shell")).toHaveAttribute("data-resizing", "true");
    await page.mouse.move(240, y, { steps: 8 });
    await expect(page.locator(".shell")).not.toHaveAttribute("data-resizing");
    await page.mouse.up();
    await expect(page.getByTestId("panel-edge")).toBeVisible();
    expect(await kept(page)).toBe("72");
    expect(await liveRail(page)).toBe("");
    await page.setViewportSize({ width: WIDE.width, height: WIDE.height });
    await page.keyboard.press("ControlOrMeta+b");
    await expect.poll(() => railWidth(page)).toBe(312);
    expect(await kept(page)).toBe("312");
  });

  test("#1410: a fractional release at the fold threshold keeps Work docked with reduced motion", async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width: 1100, height: 800 });
    await page.addInitScript(() => {
      localStorage.setItem("clawtrate.railWidth", "72");
      localStorage.setItem("clawtrate.railWidthUnfolded", "312");
    });
    await openFixture(page, `scene=main&${OTTO_DISK}&panel=open`);
    await railOnEngine(page);
    await expect(page.getByTestId("panel-edge")).toBeVisible();
    // 139.75 rounds to 140, where letting go unfolds to 208 and Work would cover the rail.
    await press(page, 139.75);
    await page.mouse.up();
    expect(await kept(page)).toBe("72");
    await expect(page.getByTestId("panel-edge")).toBeVisible();
    await page.setViewportSize({ width: WIDE.width, height: WIDE.height });
    await page.keyboard.press("ControlOrMeta+b");
    await expect.poll(() => railWidth(page)).toBe(312);
  });

  test("#1410: on the Work pane's edge too, Escape after the window narrowed mid-drag says the width the pane has now", async ({
    page,
  }) => {
    await page.addInitScript(() => localStorage.setItem("clawtrate.panelWidth", "700"));
    await openFixture(page, `scene=main&${OTTO_DISK}&panel=open`);
    await railOnEngine(page);
    const divider = page.getByTestId("panel-edge");
    const paneWidth = async () =>
      Math.round((await page.getByTestId("work-panel").boundingBox())!.width);
    await expect(divider).toHaveAttribute("aria-valuenow", "700");
    const box = (await divider.boundingBox())!;
    const y = await press(page, box.x + box.width / 2 + 40, divider);
    await expect.poll(paneWidth).toBe(660);
    // Still docked at 1300, where the conversation's minimum leaves the pane 580 px.
    await page.setViewportSize({ width: 1300, height: WIDE.height });
    await expect(divider).toHaveAttribute("aria-valuemax", "580");
    await page.keyboard.press("Escape");
    await expect(page.locator(".shell")).not.toHaveAttribute("data-resizing");
    expect(await shellWidth(page, "--panel-width-live")).toBe("");
    expect(await paneWidth()).toBe(580);
    await expect(divider).toHaveAttribute("aria-valuenow", "580");
    await expect(divider).toHaveAttribute("aria-valuetext", "580 pixels");
    expect(await page.evaluate(() => localStorage.getItem("clawtrate.panelWidth"))).toBe("700");
    await watchMoves(page);
    await page.mouse.move(box.x - 60, y, { steps: 4 });
    expect(await moves(page)).not.toContain("edge");
    await page.mouse.up();
    expect(await paneWidth()).toBe(580);
  });

  test("#1410: let go where it began before the drag's last frame is drawn, the edge says the width the sidebar has", async ({
    page,
  }) => {
    await openFixture(page, `scene=main&${OTTO_DISK}`);
    await railOnEngine(page);
    // Hold the page's frames, so the drag's writes wait until the test runs them.
    await page.evaluate(() => {
      const queued = new Map<number, FrameRequestCallback>();
      let id = 0;
      window.requestAnimationFrame = (callback) => {
        queued.set(++id, callback);
        return id;
      };
      window.cancelAnimationFrame = (each) => void queued.delete(each);
      (window as unknown as { frame: () => void }).frame = () => {
        const due = [...queued.values()];
        queued.clear();
        for (const callback of due) callback(performance.now());
      };
    });
    const frame = () => page.evaluate(() => (window as unknown as { frame: () => void }).frame());
    const box = (await edge(page).boundingBox())!;
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 60, y, { steps: 4 });
    await frame();
    await expect(edge(page)).toHaveAttribute("aria-valuenow", "340");
    await page.mouse.move(x, y, { steps: 4 });
    // Let go before the frame that would draw the drag back where it began.
    await page.mouse.up();
    await expect(page.locator(".shell")).not.toHaveAttribute("data-resizing");
    expect(await liveRail(page)).toBe("");
    expect(await railWidth(page)).toBe(280);
    await expect(edge(page)).toHaveAttribute("aria-valuenow", "280");
    await expect(edge(page)).toHaveAttribute("aria-valuetext", "280 pixels");
    expect(await kept(page)).toBeNull();
  });
});

// A window 800.8 px wide, as a 1001 px window at 125% draws it: the page is zoomed on every load.
test.describe("the sidebar's edge in a window of fractional width", () => {
  test.use({ ...contextFor(WIDE, "dark"), viewport: { width: 1001, height: 700 } });

  test("#1410: End, or a drag to the widest, keeps a whole width, and opened again the app has it", async ({
    page,
  }) => {
    // Before the page's own scripts, as soon as there is a root to zoom.
    await page.addInitScript(() => {
      const zoom = () => {
        if (!document.documentElement) return false;
        document.documentElement.style.zoom = "1.25";
        return true;
      };
      if (!zoom()) {
        new MutationObserver((_, observer) => {
          if (zoom()) observer.disconnect();
        }).observe(document, { childList: true });
      }
    });
    await openFixture(page, `scene=main&${OTTO_DISK}`);
    await railOnEngine(page);
    // A width as the app measures it (layout.ts), in the zoomed page's own pixels.
    const width = (selector: string) =>
      page.evaluate(
        (selector) =>
          new Promise<number>((done) => {
            const observer = new ResizeObserver(([entry]) => {
              observer.disconnect();
              done(entry!.contentRect.width);
            });
            observer.observe(document.querySelector(selector)!);
          }),
        selector,
      );
    // The window is 800.8 px wide, and the widest leaves the conversation its 440 px.
    expect(await width(".shell")).toBeCloseTo(800.8, 1);
    await edge(page).focus();
    await page.keyboard.press("End");
    expect(await kept(page)).toBe("360");
    await expect(edge(page)).toHaveAttribute("aria-valuenow", "360");
    expect(await width("#bots-rail")).toBe(360);
    await page.reload();
    await page.locator(".app").waitFor();
    await railOnEngine(page);
    await expect(edge(page)).toHaveAttribute("aria-valuenow", "360");
    await expect(edge(page)).toHaveAttribute("aria-valuemax", "360");
    expect(await width("#bots-rail")).toBe(360);
    // Dragged there, the same.
    await edge(page).focus();
    await page.keyboard.press("Home");
    expect(await kept(page)).toBe("72");
    await press(page, 990);
    await page.mouse.up();
    await expect(edge(page)).toHaveAttribute("aria-valuenow", "360");
    expect(await kept(page)).toBe("360");
  });
});

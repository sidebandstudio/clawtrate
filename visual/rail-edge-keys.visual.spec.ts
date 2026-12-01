// The sidebar's edge and the keyboard (#1410): Escape during a drag ends it and keeps nothing,
// Enter during a drag goes back to the default and ends the drag too, and in a window whose width
// isn't a whole number of pixels the widest width End or a drag reaches is still one this device
// reads back. The Work pane's edge is the same edge, and takes the same keys.
import { test, type Locator, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, SIZES } from "./fixture.ts";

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
    expect(await railWidth(page)).toBe(280);
  });

  test("#1410: Escape during a drag that reached the rail of pictures goes back to the width kept before it", async ({
    page,
  }) => {
    await openFixture(page, `scene=main&${OTTO_DISK}`);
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
    expect(await railWidth(page)).toBe(280);
  });

  test("#1410: the Work pane's edge takes the same keys: Escape mid-drag keeps nothing, Enter mid-drag goes back to the default and ends the drag", async ({
    page,
  }) => {
    await openFixture(page, `scene=main&${OTTO_DISK}&panel=open`);
    const divider = page.getByTestId("panel-edge");
    const pane = page.getByTestId("work-panel");
    const paneWidth = async () => Math.round((await pane.boundingBox())!.width);
    const keptPane = () => page.evaluate(() => localStorage.getItem("clawtrate.panelWidth"));
    const middle = async () => {
      const box = (await divider.boundingBox())!;
      return box.x + box.width / 2;
    };
    await expect(divider).toHaveAttribute("aria-valuenow", "360");
    const y = await press(page, (await middle()) - 100, divider);
    await expect.poll(paneWidth).toBe(460);
    await page.keyboard.press("Escape");
    await expect(page.locator(".shell")).not.toHaveAttribute("data-resizing");
    await expect(divider).toHaveAttribute("aria-valuenow", "360");
    expect(await paneWidth()).toBe(360);
    expect(await shellWidth(page, "--panel-width-live")).toBe("");
    await watchMoves(page);
    await page.mouse.move((await middle()) - 160, y, { steps: 4 });
    expect(await moves(page)).not.toContain("edge");
    await page.mouse.up();
    expect(await paneWidth()).toBe(360);
    expect(await keptPane()).toBeNull();
    // Kept wider, then Enter mid-drag: the default, and letting go keeps nothing.
    await press(page, (await middle()) - 100, divider);
    await page.mouse.up();
    expect(await keptPane()).toBe("460");
    await press(page, (await middle()) - 100, divider);
    await expect.poll(paneWidth).toBe(560);
    await page.keyboard.press("Enter");
    await expect(page.locator(".shell")).not.toHaveAttribute("data-resizing");
    await expect(divider).toHaveAttribute("aria-valuenow", "360");
    expect(await keptPane()).toBeNull();
    await page.mouse.move((await middle()) - 160, y, { steps: 4 });
    await page.mouse.up();
    expect(await paneWidth()).toBe(360);
    expect(await keptPane()).toBeNull();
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

// A drag of the sidebar's edge that loses its pointer (#1464): the system takes the pointer away,
// or the button is let go outside the window. The Work pane's edge is the same edge. A window that
// loses focus is in `rail-edge-focus.visual.spec.ts`. The app is on its engine (`rail-engine.ts`).
//
// The mouse, the pen and the finger are CDP's input, so capture and `pointercancel` come from
// Chromium.
import { test, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, SIZES } from "./fixture.ts";
import { railOnEngine } from "./rail-engine.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;

const edge = (page: Page) => page.getByRole("separator", { name: "Sidebar width" });
const rail = (page: Page) => page.getByRole("navigation", { name: "Bots" });
const railWidth = async (page: Page) => Math.round((await rail(page).boundingBox())!.width);
const kept = (page: Page) => page.evaluate(() => localStorage.getItem("clawtrate.railWidth"));
const shell = (page: Page) => page.locator(".shell");

type Kind = "mouse" | "pen" | "touch";

/** Press the edge with a mouse, a pen or a finger and move to `to`, held. */
async function hold(page: Page, kind: Kind, to: number) {
  const cdp = await page.context().newCDPSession(page);
  const send = (what: "down" | "move" | "up", x: number, y: number) =>
    kind === "touch"
      ? cdp.send("Input.dispatchTouchEvent", {
          type: ({ down: "touchStart", move: "touchMove", up: "touchEnd" } as const)[what],
          touchPoints: what === "up" ? [] : [{ x, y }],
        })
      : cdp.send("Input.dispatchMouseEvent", {
          type: ({ down: "mousePressed", move: "mouseMoved", up: "mouseReleased" } as const)[what],
          x,
          y,
          button: "left",
          buttons: what === "up" ? 0 : 1,
          clickCount: what === "move" ? 0 : 1,
          pointerType: kind,
        });
  const box = (await edge(page).boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await send("down", x, y);
  for (let step = 1; step <= 6; step++) await send("move", x + ((to - x) * step) / 6, y);
  await expect.poll(() => railWidth(page)).toBe(to);
  await expect(shell(page)).toHaveAttribute("data-resizing", "true");
  return { cdp, send, y };
}

/** No drag any more: the width is `width` and kept, and Ctrl+B or ⌘B folds the sidebar again. */
async function endedAt(page: Page, width: number) {
  await expect(shell(page)).not.toHaveAttribute("data-resizing");
  expect(await railWidth(page)).toBe(width);
  await expect(edge(page)).toHaveAttribute("aria-valuenow", String(width));
  expect(await kept(page)).toBe(String(width));
  await page.keyboard.press("ControlOrMeta+b");
  await expect.poll(() => railWidth(page)).toBe(72);
}

test.describe("a drag of the sidebar's edge that loses its pointer, desktop", () => {
  test.use(contextFor(WIDE, "dark"));

  test("#1464: a finger's drag the system takes away ends where it was, and that width is kept", async ({
    page,
  }) => {
    await openFixture(page, `scene=main&${OTTO_DISK}`);
    await railOnEngine(page);
    const { cdp } = await hold(page, "touch", 340);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchCancel", touchPoints: [] });
    await endedAt(page, 340);
  });

  test("#1464: a drag that loses its pointer ends where it was: the mouse moving after it changes nothing", async ({
    page,
  }) => {
    await openFixture(page, `scene=main&${OTTO_DISK}`);
    await railOnEngine(page);
    const { send, y } = await hold(page, "mouse", 340);
    await edge(page).evaluate((element) => element.releasePointerCapture(1));
    await expect(shell(page)).not.toHaveAttribute("data-resizing");
    await send("move", 390, y);
    await send("up", 390, y);
    await endedAt(page, 340);
  });

  test("#1464: a button let go where the page never hears of it: the mouse's next move, with none down, ends the drag and moves nothing", async ({
    page,
  }) => {
    await openFixture(page, `scene=main&${OTTO_DISK}`);
    await railOnEngine(page);
    const { cdp, y } = await hold(page, "mouse", 340);
    for (const x of [370, 390])
      await cdp.send("Input.dispatchMouseEvent", {
        type: "mouseMoved",
        x,
        y,
        button: "none",
        buttons: 0,
      });
    await endedAt(page, 340);
  });

  for (const kind of ["mouse", "pen"] as const)
    test(`#1464: a ${kind} let go outside the window ends the drag at the width it reached`, async ({
      page,
    }) => {
      await openFixture(page, `scene=main&${OTTO_DISK}`);
      await railOnEngine(page);
      const { send } = await hold(page, kind, 340);
      await send("move", 360, -40);
      await send("up", 360, -40);
      await endedAt(page, 360);
    });
});

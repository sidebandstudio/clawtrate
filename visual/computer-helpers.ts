// Shared by the Computer tab's visual and behaviour checks.
import { expect, type Locator, type Page } from "@playwright/test";
import { OTTO_DISK } from "./fixture.ts";

/** Juniper's research task with the Work pane open on Computer. */
export const COMPUTER =
  "gateway=on&scene=main&bot=clawtrate-main-bot&task=agent:clawtrate-main-bot:ebook-apps&panel=open&tab=computer";
/** Otto's disk task on Computer: the machine with a node, and the commands. */
export const OTTO_COMPUTER = `gateway=on&scene=main&${OTTO_DISK}&panel=open&tab=computer`;

export const computerPanel = (page: Page) => page.locator("#work-tabpanel-computer");
export const fullView = (page: Page) => page.getByTestId("screen-view");
export const controlBar = (page: Page) => fullView(page).getByTestId("control-bar");

/**
 * The tile has its tabs, and the view that starts by itself when the tab is shown (#1453) has
 * settled: its picture drawn, or its end said.
 */
export async function tileReady(page: Page) {
  await expect(computerPanel(page).getByTestId("computer-caption")).not.toContainText("Untitled");
  const settled = computerPanel(page).locator(
    ".screen[data-state=live], .screen[data-state=ended]",
  );
  await expect(settled).toBeVisible();
  const canvas = computerPanel(page).locator(".screen[data-state=live] canvas");
  if ((await canvas.count()) > 0) await painted(canvas);
}

/**
 * The canvas shows a decoded frame: its first pixel is opaque. A canvas before its first frame is
 * 300 px wide and blank, so its width says nothing.
 */
export const painted = (canvas: Locator) =>
  expect
    .poll(
      () =>
        canvas
          .evaluate(
            (element: HTMLCanvasElement) =>
              element.getContext("2d")?.getImageData(0, 0, 1, 1).data[3] ?? 0,
          )
          .catch(() => 0),
      // Often: a view that ends soon after its frame clears the picture.
      { intervals: [20] },
    )
    .toBeGreaterThan(0);

/** The view starts by itself when the tab is shown (#1453): the tile is live. */
async function startWatch(page: Page) {
  await expect(computerPanel(page).locator(".screen[data-state=live] canvas")).toBeVisible();
}

/** Watch, and wait for the first frame to be drawn. */
export async function watch(page: Page) {
  await startWatch(page);
  await painted(computerPanel(page).locator(".screen canvas"));
}

/**
 * Watch, then open the full view at once and wait for its picture: a scene whose view ends soon
 * after its first frame (`ended`) still offers Open.
 */
export async function openFull(page: Page) {
  await startWatch(page);
  await computerPanel(page)
    .getByRole("button", { name: "Open Juniper's browser full window" })
    .click();
  await expect(fullView(page)).toBeVisible();
  await painted(fullView(page).locator("canvas"));
}

/**
 * The fixture has shown `n` takes refused as busy: a check waits for the refusal itself, not for
 * the scripted plugin's timer to fire within an expect's time.
 */
export const refusals = (page: Page, n: number) =>
  page.waitForFunction(
    (count) =>
      (
        window as unknown as { clawtrateFixture: { computerRefusals(): number } }
      ).clawtrateFixture.computerRefusals() >= count,
    n,
  );

/** From the full view: Take control, and wait for the answer the scene's plugin gives. */
export async function take(page: Page) {
  await fullView(page).getByRole("button", { name: "Take control" }).click();
}

/** Take control and wait until the gateway granted it. */
export async function control(page: Page) {
  await openFull(page);
  await take(page);
  await expect(controlBar(page)).toContainText("You have control");
}

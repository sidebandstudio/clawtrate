// The window of a first start on a small Windows screen: the page in the window the app asks for,
// with the buttons a person needs first measured against the screen's work area.
import { test, type Locator } from "@playwright/test";
import type { Display } from "electron";
import { join } from "node:path";
import { windowBounds } from "../apps/desktop/src/main/window-bounds.ts";
import { onEngine } from "./bots-helpers.ts";
import { expect, openFixture, OTTO_DISK, settle } from "./fixture.ts";

/** A 1366 x 720 work area, in pixels. `screen` is Windows' scale, `zoom` the page's (View › Zoom In). */
const SCALES = [
  { name: "100%", screen: 1, zoom: 1 },
  { name: "a page zoom of 1.5", screen: 1, zoom: 1.5 },
  { name: "a screen scale of 1.5", screen: 1.5, zoom: 1 },
];

for (const { name, screen, zoom } of SCALES)
  test(`#8606: on a first start in a 1366 x 720 work area at ${name}, Create bot, Attach and Send are on screen`, async ({
    page,
  }) => {
    // Electron gives and takes the screen's pixels divided by its scale.
    const area = { x: 0, y: 0, width: Math.floor(1366 / screen), height: Math.floor(720 / screen) };
    const display = { workArea: area } as Display;
    const asked = {
      x: area.x,
      y: area.y,
      ...windowBounds(join(import.meta.dirname, "no-saved-window.json"), {
        getPrimaryDisplay: () => display,
        getAllDisplays: () => [display],
      }),
    };
    const width = Math.max(asked.width, asked.minWidth);
    const height = Math.max(asked.height, asked.minHeight);
    await page.setViewportSize({
      width: Math.floor(width / zoom),
      height: Math.floor(height / zoom),
    });

    /** Wholly inside the work area. A press proves nothing: it also works off the screen. */
    const onScreen = async (button: Locator) => {
      await expect(button).toBeVisible();
      await settle(page);
      const box = (await button.boundingBox())!;
      expect.soft(asked.x + box.x * zoom).toBeGreaterThanOrEqual(area.x);
      expect.soft(asked.y + box.y * zoom).toBeGreaterThanOrEqual(area.y);
      expect.soft(asked.x + (box.x + box.width) * zoom).toBeLessThanOrEqual(area.x + area.width);
      expect.soft(asked.y + (box.y + box.height) * zoom).toBeLessThanOrEqual(area.y + area.height);
    };

    await openFixture(page, `scene=first-bot&access=admin&accounts=none&host=windows&zoom=${zoom}`);
    await onEngine(page);
    await page.getByRole("button", { name: "Get started" }).click();
    await onScreen(page.getByTestId("new-bot").getByRole("button", { name: "Create bot" }));

    await openFixture(page, `scene=main&${OTTO_DISK}&panel=closed&host=windows&zoom=${zoom}`);
    await onScreen(page.getByRole("button", { name: "Attach files" }));
    await onScreen(page.getByRole("button", { name: "Send", exact: true }));
  });

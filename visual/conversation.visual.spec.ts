// The live conversation's states (docs/design/conversation.md) match their
// approved baselines in light and dark, at desktop width and at phone width:
// the access bar on the read tier, and a run in each of its states.
import { test } from "@playwright/test";
import {
  contextFor,
  expect,
  keysIn,
  openFixture,
  OTTO_DISK,
  paintedFinal,
  settle,
  SIZES,
  THEMES,
} from "./fixture.ts";
import { LIVE_VIEWS } from "./live-scenes.ts";

const SHOWN = SIZES.filter((size) => size.name === "1440" || size.phone);

for (const size of SHOWN) {
  for (const theme of THEMES) {
    test.describe(`live ${size.name} ${theme}`, () => {
      test.use(contextFor(size, theme));
      for (const view of LIVE_VIEWS.filter((each) => each.scene !== "main")) {
        test(`${view.rows ? `${view.rows}: ` : ""}${view.scene}`, async ({ page }) => {
          await openFixture(
            page,
            `scene=${view.scene}&${OTTO_DISK}&panel=closed${view.query ?? ""}`,
            theme,
          );
          await view.ready(page);
          // The final frame: fonts and images ready, no animation running, and the transcript
          // at its end, unmoved for several frames. Two frames are not enough on a busy machine.
          await paintedFinal(page);
          await expect(page).toHaveScreenshot(`live-${view.scene}-${theme}-${size.name}.png`);
        });
      }

      if (size.phone) {
        test("F-061: the send sheet", async ({ page }) => {
          await openFixture(page, `scene=run-working&${OTTO_DISK}&panel=closed`, theme);
          await page.getByTestId("composer-input").fill("Then look at the photos");
          await page.getByRole("button", { name: "How to send: Now" }).tap();
          await expect(page.getByTestId("send-sheet")).toBeVisible();
          await settle(page);
          await expect(page).toHaveScreenshot(`live-send-sheet-${theme}-${size.name}.png`);
        });
      } else if (theme === "dark") {
        test("#5948: the send menu, with the keys of its rows", async ({ page }) => {
          await openFixture(page, `scene=run-working&${OTTO_DISK}&panel=closed`, theme);
          await page.getByTestId("composer-input").fill("Then look at the photos");
          await page.getByRole("button", { name: "How to send: Now" }).click();
          const menu = page.getByRole("menu", { name: "How to send" });
          await expect(menu.locator(".menu-hint")).toHaveText(["↵", "⇧⌘↵"].map(await keysIn(page)));
          await settle(page);
          await expect(page).toHaveScreenshot(`live-send-menu-${theme}-${size.name}.png`);
        });
      }
    });
  }
}

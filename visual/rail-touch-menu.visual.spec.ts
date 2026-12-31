import { test } from "@playwright/test";
import {
  contextFor,
  expect,
  keepWidth,
  NOW,
  openFixture,
  OTTO_DISK,
  settle,
  SIZES,
} from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1100")!;
test.use({ ...contextFor(WIDE), hasTouch: true });

test("#1410: in two panes, tap More for a bot's menu, tap its picture to open it or hold and drag to reorder", async ({
  page,
}) => {
  await page.clock.install({ time: NOW });
  await keepWidth(page, "railWidth", "72");
  await openFixture(page, `scene=main&${OTTO_DISK}`);
  const rail = page.getByRole("navigation", { name: "Bots" });
  await expect(rail).toHaveAttribute("data-width", "pictures");
  await expect(page.locator("html")).toHaveAttribute("data-input", "touch");
  const otto = rail.getByRole("button", { name: /^Otto,/ });
  const juniper = rail.getByRole("button", { name: /^Juniper,/ });
  const more = rail.getByRole("button", { name: "More for Juniper" });
  await expect(more).toBeVisible();
  const buttons = rail.getByRole("button", { name: /^More for / });
  await expect(buttons).toHaveCount(5);
  for (const button of await buttons.all()) {
    const target = (await button.boundingBox())!;
    expect(target.width).toBeGreaterThanOrEqual(44);
    expect(target.height).toBeGreaterThanOrEqual(44);
  }
  await settle(page);
  await expect(rail).toHaveScreenshot("rail-touch-menu-dark-1100.png");

  await more.tap();
  const menu = page.getByRole("menu", { name: "Juniper" });
  await expect(menu.getByRole("menuitem", { name: "Move up" })).toBeVisible();
  await expect(otto).toHaveAttribute("aria-current", "true");
  await page.keyboard.press("Escape");

  // Move a held finger from Juniper to Otto, then tap Juniper in its new place.
  const from = (await juniper.boundingBox())!;
  const to = (await otto.boundingBox())!;
  const x = from.x + from.width / 2;
  const cdp = await page.context().newCDPSession(page);
  const touch = (type: "touchStart" | "touchMove" | "touchEnd", y?: number) =>
    cdp.send("Input.dispatchTouchEvent", { type, touchPoints: y === undefined ? [] : [{ x, y }] });
  await touch("touchStart", from.y + from.height / 2);
  await page.clock.fastForward(450);
  await touch("touchMove", to.y + to.height / 2);
  await expect(rail.locator("[data-dragged]")).toHaveCount(1);
  await expect(more).toBeHidden();
  await touch("touchEnd");
  await expect(rail.getByTestId("bot").first()).toHaveAccessibleName(/^Juniper,/);
  await expect(otto).toHaveAttribute("aria-current", "true");
  await juniper.tap();
  await expect(juniper).toHaveAttribute("aria-current", "true");
  await expect(menu).toBeHidden();

  // A swipe without the hold scrolls to the last bot without moving it.
  const last = rail.getByRole("button", { name: /^More for Quartermaster/ });
  await expect(last).not.toBeInViewport();
  const marlow = (await rail.getByRole("button", { name: /^Marlow,/ }).boundingBox())!;
  await touch("touchStart", marlow.y + marlow.height / 2);
  await touch("touchMove", from.y);
  await touch("touchMove", to.y);
  await touch("touchEnd");
  await expect(last).toBeInViewport({ ratio: 1 });
  await expect(rail.getByTestId("bot").nth(2)).toHaveAccessibleName(/^Marlow,/);
  await last.tap();
  await expect(page.getByRole("menu", { name: /^Quartermaster/ })).toBeVisible();
  await expect(juniper).toHaveAttribute("aria-current", "true");
});

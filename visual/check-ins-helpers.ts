import { expect, type Page } from "@playwright/test";

/** Settings › General › Check-ins. */
export async function checkIns(page: Page) {
  await page.keyboard.press("ControlOrMeta+,");
  const settings = page.getByRole("dialog", { name: "Settings" });
  await settings.getByRole("button", { name: "General", exact: true }).click();
  await settings.getByRole("button", { name: "Check-ins", exact: true }).click();
  await expect(settings.getByRole("heading", { name: "Check-ins", level: 3 })).toBeVisible();
  // The page has come to rest: a scroll during its slide would leave the list anywhere.
  await settings
    .locator(".b-view")
    .evaluate((view) => Promise.all(view.getAnimations().map((each) => each.finished)));
  // Every bot, the gateway's own `main` among them.
  await expect(page.getByTestId("check-in")).toHaveCount(6);
}

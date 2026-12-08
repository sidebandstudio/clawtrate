// What only a gateway answers is not drawn on the engine: a task's Work pane has no Computer tab,
// and the rail's connection menu says nothing of OpenClaw.

import { expect, test } from "@playwright/test";
import { seedBot } from "./seed.ts";

const URL = process.env.CLAWTRATE_E2E_URL!;

test("a task on the engine has no Computer tab and no gateway menu item", async ({ page }) => {
  await seedBot(URL, "Iris");
  await page.goto(URL);
  await page
    .getByTestId("bot-list")
    .getByRole("button", { name: /^Iris\b/ })
    .click();
  await expect(page.getByTestId("transcript")).toBeVisible();

  const pane = page.getByTestId("work-panel");
  if (!(await pane.isVisible())) await page.keyboard.press("ControlOrMeta+\\");
  await expect(pane).toBeVisible();
  const tabs = pane.getByRole("tablist", { name: "Work" });
  await expect(tabs.getByRole("tab")).toHaveText(["Details", "Files", "Settings"]);
  await expect(pane.getByRole("tab", { name: /Computer/ })).toHaveCount(0);

  // The computer the engine runs on, and that it runs: no address.
  const connection = page.locator(".rail-footer .gateway-pill");
  await expect(connection).toHaveAccessibleName(/^This (Mac|PC|computer), running\.$/);
  await connection.click();
  const menu = page.getByRole("menu", { name: "Computer and settings" });
  await expect(menu.getByRole("menuitem", { name: "Settings" })).toBeVisible();
  for (const gone of [/gateway/, /^Disconnect$/, /^Get help/])
    await expect(menu.getByRole("menuitem", { name: gone })).toHaveCount(0);
  await expect(menu).not.toContainText(/OpenClaw|127\.0\.0\.1/);
});

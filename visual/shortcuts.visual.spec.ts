// The keyboard shortcuts sheet (F-467) in light and dark at 1440 and at phone width.
import { test } from "@playwright/test";
import {
  contextFor,
  expect,
  openFixture,
  OTTO_DISK,
  settle,
  showList,
  SIZES,
  THEMES,
} from "./fixture.ts";

const SHOWN = SIZES.filter((size) => size.name === "1440" || size.phone);

for (const size of [...SHOWN, { name: "200%", width: 720, height: 450 }]) {
  test.describe(`keyboard ${size.name} dark`, () => {
    test.use(contextFor(size));

    test("F-025 F-054: bot, pin and task rows announce the menu opened by Shift+F10", async ({
      page,
    }) => {
      await openFixture(page, `scene=main&${OTTO_DISK}&pins=otto`);
      await showList(page);
      for (const selector of [".rail-roster > .bot-group .bot", ".pinned-bots .bot", ".task"]) {
        const row = page.getByTestId("bot-list").locator(selector).first();
        await expect(row).toHaveAttribute("aria-haspopup", "menu");
        await row.focus();
        await page.keyboard.press("Shift+F10");
        await expect(page.getByRole("menu")).toBeVisible();
        await page.keyboard.press("Escape");
      }
    });

    test("F-028 F-467: the list explains where the bot and menu keys work", async ({ page }) => {
      await openFixture(page, `scene=composer&${OTTO_DISK}&panel=closed`);
      const field = page.getByTestId("composer-input");
      await field.fill("One\nTwo");
      await page.keyboard.press("Alt+ArrowDown");
      await expect(field).toBeFocused();
      await expect(page.locator(".title-pill-name")).toHaveText("Otto");
      await page.keyboard.press("ControlOrMeta+/");
      const list = page.getByRole("dialog", { name: "Keyboard shortcuts" });
      await expect(list).toBeInViewport({ ratio: 1 });
      const mac = await page.evaluate(() => /Mac|iPhone|iPad/.test(navigator.platform));
      const botKeys = list.locator("dt", { hasText: mac ? /^⌥↑ ⌥↓$/ : /^Alt\+Up Alt\+Down$/ });
      await expect(botKeys.locator("+ dd")).toHaveText("Switch bots outside text fields");
      const menuKey = list.locator("dt", { hasText: "Shift+F10" });
      await expect(menuKey.locator("+ dd")).toHaveText("Open the menu for a bot or task");
      await page.keyboard.press("End");
      await expect(menuKey).toBeInViewport({ ratio: 1 });
    });
  });
}

for (const size of SHOWN) {
  for (const theme of THEMES) {
    test.describe(`live ${size.name} ${theme}`, () => {
      test.use(contextFor(size, theme));

      test("F-467: the shortcut list", async ({ page }) => {
        // Keep one shared record. The keyboard checks exercise both local layouts.
        await page.addInitScript(() => {
          Object.defineProperty(navigator, "platform", { value: "Win32" });
        });
        await openFixture(page, `scene=composer&${OTTO_DISK}&panel=closed`, theme);
        await page.keyboard.press("Control+/");
        await expect(page.getByRole("dialog", { name: "Keyboard shortcuts" })).toBeVisible();
        await settle(page);
        await expect(page).toHaveScreenshot(`live-shortcuts-${theme}-${size.name}.png`);
      });
    });
  }
}

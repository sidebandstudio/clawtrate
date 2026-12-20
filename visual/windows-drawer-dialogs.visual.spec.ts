import { test } from "@playwright/test";
import { onEngine } from "./bots-helpers.ts";
import { contextFor, expect, openFixture } from "./fixture.ts";

test.use(contextFor({ name: "900", width: 900, height: 800 }));

for (const platform of ["Win32", "MacIntel"]) {
  test.describe(platform, () => {
    test.beforeEach(async ({ page }) => {
      await page.addInitScript((value) => {
        Object.defineProperty(navigator, "platform", { value });
      }, platform);
      await openFixture(page, "scene=main&bot=pip&access=admin&panel=closed");
      await onEngine(page);
      await page.getByRole("button", { name: "Show work panel" }).press("Enter");
      const drawer = page.getByRole("dialog", { name: "Work", exact: true });
      await expect(drawer.getByRole("button", { name: "Close work panel" })).toBeFocused();
      await drawer.getByRole("button", { name: "Bot settings" }).press("Enter");
    });

    test("#312: Duplicate keeps Tab in both directions and Escape returns to Bot settings", async ({
      page,
    }) => {
      const duplicate = page.getByRole("button", { name: "Duplicate…" });
      await duplicate.press("Enter");
      const dialog = page.getByTestId("duplicate-bot");
      const field = dialog.getByTestId("copy-name");
      const close = dialog.getByRole("button", { name: "Close" });
      await expect(field).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
      await page.keyboard.press("Shift+Tab");
      await expect(field).toBeFocused();
      await page.keyboard.press("Shift+Tab");
      await expect(close).toBeFocused();
      await page.keyboard.press("Shift+Tab");
      await expect(dialog.getByTestId("copy-send")).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(close).toBeFocused();

      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
      await expect(duplicate).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(page.getByRole("button", { name: "Export…" })).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(page.getByTestId("work-panel")).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Show work panel" })).toBeFocused();
    });

    test("#312: Work and keyboard help stay put while Duplicate owns the keyboard", async ({
      page,
    }) => {
      const duplicate = page.getByRole("button", { name: "Duplicate…" });
      await duplicate.press("Enter");
      const field = page.getByTestId("copy-name");
      await expect(field).toBeFocused();

      const command = platform === "MacIntel" ? "Meta" : "Control";
      await page.keyboard.press(`${command}+Backslash`);
      await expect(page.getByTestId("work-panel")).toBeVisible();
      await page.keyboard.press(`${command}+Slash`);
      await expect(page.locator(".shortcuts")).toHaveCount(0);
      await expect(field).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(duplicate).toBeFocused();

      await page.keyboard.press(`${command}+Slash`);
      await expect(page.getByRole("dialog", { name: "Keyboard shortcuts" })).toBeVisible();
      await page.keyboard.press(`${command}+Slash`);
      await expect(duplicate).toBeFocused();
      await page.keyboard.press(`${command}+Backslash`);
      await expect(page.getByTestId("work-panel")).toHaveCount(0);
    });

    test("#312: Export keeps Tab and returns focus to its button on Escape or a click", async ({
      page,
    }) => {
      const trigger = page.getByRole("button", { name: "Export…" });
      await trigger.click();
      const dialog = page.getByTestId("export-bot");
      const close = dialog.getByRole("button", { name: "Close" });
      await expect(dialog.getByTestId("export-facts")).toBeVisible();
      await page.keyboard.press("Tab");
      await expect(close).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(dialog.getByRole("button", { name: "Show" })).toBeFocused();
      await page.keyboard.press("Shift+Tab");
      await expect(close).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
      await expect(trigger).toBeFocused();

      await trigger.click();
      await close.click();
      await expect(dialog).toHaveCount(0);
      await expect(trigger).toBeFocused();
    });

    test("#312: Escape closes Runs on inside Work before it closes the drawer", async ({
      page,
    }) => {
      const runsOn = page.getByRole("button", { name: /^Runs on,/ });
      await runsOn.press("Enter");
      const dialog = page.getByTestId("runs-on");
      await expect(dialog.getByRole("radio", { checked: true })).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
      await expect(runsOn).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(page.getByRole("button", { name: "Show work panel" })).toBeFocused();
    });
  });
}

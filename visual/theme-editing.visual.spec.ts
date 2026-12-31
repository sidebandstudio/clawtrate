// Settings › Appearance, your own themes: Add theme in the theme panel and Import theme, a saved
// theme in the gallery with its mark, each card's "…" menu (a gallery theme's, a saved one's, and
// the two System choices), a refused import with its line, and Delete with Undo. Pictures: dark at
// 1440 and phone width, and the dialog in light too.
import { test, type Page } from "@playwright/test";
import {
  contextFor,
  expect,
  openFixture,
  OTTO_DISK,
  picture,
  settingsPage,
  SIZES,
} from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.name === "phone")!;
const SCENE = `scene=main&${OTTO_DISK}&panel=closed`;

async function appearance(page: Page) {
  await page.keyboard.press("ControlOrMeta+,");
  const settings = settingsPage(page);
  await settings.getByRole("button", { name: "Appearance", exact: true }).click();
  await expect(settings.locator("#b-section-title")).toHaveText("Appearance");
  await expect(settings.getByRole("button", { name: "Attach image" })).toBeVisible();
  return settings;
}

const palette = (page: Page) => page.evaluate(() => document.documentElement.dataset.palette);

for (const size of [WIDE, PHONE]) {
  for (const theme of ["dark", "light"] as const) {
    test.describe(`F-774: theme editing ${size.name} ${theme}`, () => {
      test.use(contextFor(size, theme));

      test("Add theme: Custom colors previews as it changes and Cancel puts the theme back", async ({
        page,
      }) => {
        await openFixture(page, SCENE, theme);
        const settings = await appearance(page);
        await settings.getByRole("button", { name: "Add theme" }).click();
        const dialog = page.getByRole("dialog", { name: "Add theme" });
        await expect(dialog.getByRole("textbox", { name: "Theme name" })).toBeFocused();
        await expect(dialog.getByText("Text stays readable.")).toBeVisible();
        await picture(page, `theme-add-custom-${theme}-${size.name}.png`);
        // A color changes the app at once; Cancel takes it back.
        await dialog.getByLabel("Background color").fill("#203040");
        await expect.poll(() => palette(page)).toBe("preview");
        await dialog.getByRole("button", { name: "Cancel" }).click();
        await expect(dialog).toHaveCount(0);
        expect(await palette(page)).toBe("clawtrate");
      });

      if (theme === "light") return;

      test("Import JSON, and a refused import says why", async ({ page }) => {
        await openFixture(page, SCENE, theme);
        const settings = await appearance(page);
        await settings.getByRole("button", { name: "Import theme" }).click();
        const dialog = page.getByRole("dialog", { name: "Import theme" });
        await expect(
          dialog.getByText(
            "Exported Studio themes include their wallpaper. Other compatible themes import their name and colors.",
          ),
        ).toBeVisible();
        await picture(page, `theme-add-import-${theme}-${size.name}.png`);
        await dialog.getByRole("textbox", { name: "Theme JSON" }).fill(
          JSON.stringify({
            version: 1,
            name: "Harbour",
            appearance: "dark",
            colors: { background: "#0e1a26", accent: "url(https://example.com/x.png)" },
          }),
        );
        await dialog.getByRole("button", { name: "Import and apply" }).click();
        await expect(dialog.getByRole("alert")).toHaveText(
          "accent in this file isn't a color. Nothing was imported.",
        );
        await picture(page, `theme-import-refused-${theme}-${size.name}.png`);
      });

      test("#7084: a refused replacement file leaves the edited theme ready to import", async ({
        page,
      }) => {
        await openFixture(page, SCENE, theme);
        const settings = await appearance(page);
        await settings.getByRole("button", { name: "Import theme" }).click();
        const dialog = page.getByRole("dialog", { name: "Import theme" });
        const text = dialog.getByRole("textbox", { name: "Theme JSON" });
        const edited = JSON.stringify({ version: 1, name: "Tide", colors: { accent: "#abc" } });
        await text.fill(edited);
        await dialog.locator('input[type="file"]').setInputFiles({
          name: "list.json",
          mimeType: "application/json",
          buffer: Buffer.from("[]"),
        });
        await expect(dialog.getByRole("alert")).toHaveText(
          "That isn't a Clawtrate or VS Code theme file.",
        );
        await expect(text).toHaveValue(edited);
        await expect(text).toBeEditable();
        await picture(dialog, `theme-import-kept-${theme}-${size.name}.png`);
      });

      test("a saved theme, its mark and menus, and Delete with Undo", async ({ page }) => {
        await openFixture(page, SCENE, theme);
        const settings = await appearance(page);
        await settings.getByRole("button", { name: "Add theme" }).click();
        const dialog = page.getByRole("dialog", { name: "Add theme" });
        await dialog.getByRole("textbox", { name: "Theme name" }).fill("Harbour");
        await dialog.getByLabel("Background color").fill("#0e1a26");
        await dialog.getByLabel("Accent color").fill("#e0b040");
        await dialog.getByRole("button", { name: "Save theme" }).click();
        await expect(dialog).toHaveCount(0);
        await expect(
          settings.getByRole("status").filter({ hasText: "Saved Harbour" }),
        ).toBeVisible();
        // The notice leaves after a few seconds; the pictures are taken without it, whatever the pace.
        await expect(settings.locator(".ap-notice")).toHaveCount(0, { timeout: 10_000 });
        const card = settings.getByRole("listitem").filter({ hasText: "Harbour" });
        await expect(card.getByRole("img", { name: "Saved theme" })).toBeVisible();
        await expect(
          card.getByRole("button", { name: "Use Harbour", exact: true }),
        ).toHaveAttribute("aria-pressed", "true");
        await expect(settings.getByRole("button", { name: "Saved themes" })).toHaveText("1 saved");
        await picture(page, `theme-saved-gallery-${theme}-${size.name}.png`);

        await card.getByRole("button", { name: "Options for Harbour" }).click();
        const menu = page.getByRole("menu", { name: "Options for Harbour" });
        await expect(menu.getByRole("menuitem")).toHaveText([
          "Edit theme",
          "Duplicate",
          "Export JSON",
          `Use in ${theme === "dark" ? "light" : "dark"} mode`,
          "Delete theme",
        ]);
        await picture(page, `theme-menu-saved-${theme}-${size.name}.png`);
        await page.keyboard.press("Escape");

        await page
          .getByRole("radiogroup", { name: "Appearance" })
          .getByRole("radio", { name: "System" })
          .click();
        const ocean = settings.getByRole("listitem").filter({ hasText: /^Ocean$/ });
        await ocean.getByRole("button", { name: "Options for Ocean" }).click();
        const builtIn = page.getByRole("menu", { name: "Options for Ocean" });
        await expect(builtIn.getByRole("menuitem")).toHaveText([
          "Customize a copy",
          "Duplicate",
          "Export JSON",
        ]);
        await expect(builtIn.getByRole("menuitemradio")).toHaveText([
          "Use for light mode",
          "Use for dark mode",
        ]);
        await picture(page, `theme-menu-builtin-${theme}-${size.name}.png`);
        await builtIn.getByRole("menuitemradio", { name: "Use for light mode" }).click();
        await expect(
          settings.getByRole("status").filter({ hasText: "Light mode uses Ocean" }),
        ).toBeVisible();

        await card.getByRole("button", { name: "Options for Harbour" }).click();
        await page.getByRole("menuitem", { name: "Delete theme" }).click();
        await expect(card).toHaveCount(0);
        const removed = settings.getByRole("status").filter({ hasText: "Removed Harbour" });
        await expect(removed).toBeVisible();
        // The card that had the keyboard is gone: it is on the theme beside it, not the notice's
        // Undo (#3360), and back on the card once Undo brings it back.
        await expect(
          settings.getByRole("button", { name: /^Options for / }).and(page.locator(":focus")),
        ).toHaveCount(1);
        await expect(removed.getByRole("button", { name: "Undo" })).not.toBeFocused();
        await removed.getByRole("button", { name: "Undo" }).click();
        await expect(card.getByRole("img", { name: "Saved theme" })).toBeVisible();
        await expect(card.getByRole("button", { name: "Options for Harbour" })).toBeFocused();
      });
    });
  }
}

import { test, type Page } from "@playwright/test";
import {
  contextFor,
  enableExtended,
  expect,
  openFixture,
  OTTO_DISK,
  settingsPage,
  SIZES,
} from "./fixture.ts";
import { themeInUse } from "./theme-helpers.ts";

const scene = `scene=main&${OTTO_DISK}&panel=closed&engine=on&search=on`;
const filter = (page: Page) => page.getByRole("combobox", { name: "Filter themes" });
const row = (page: Page, name: string) => page.getByRole("option", { name, exact: true });
const current = (page: Page) => page.getByRole("option", { name: /, Current$/ });

async function shortcut(page: Page) {
  await page.keyboard.press("ControlOrMeta+Shift+y");
  await expect(filter(page)).toBeFocused();
  await expect(current(page)).toHaveCount(1);
}

async function addTheme(page: Page, modifier = "ControlOrMeta") {
  await page.keyboard.press(`${modifier}+,`);
  const settings = settingsPage(page);
  await settings.getByRole("button", { name: "Appearance", exact: true }).click();
  await expect(settings.getByRole("button", { name: "Attach image" })).toBeVisible();
  await settings.getByRole("button", { name: "Add theme" }).click();
  const dialog = page.getByTestId("theme-panel");
  await expect(dialog.getByRole("textbox", { name: "Theme name" })).toBeFocused();
  return dialog;
}

for (const size of SIZES.filter((each) => each.name === "1440" || each.phone)) {
  test.describe(size.name, () => {
    test.use(contextFor(size));
    const height = size.phone ? 640 : 720;
    test(`#3377: the shortcut reveals Current at the end of the list at ${size.width}×${height}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: size.width, height });
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.addInitScript(() =>
        localStorage.setItem(
          "clawtrate.themes",
          JSON.stringify({ light: "afterglow", dark: "afterglow" }),
        ),
      );
      await openFixture(page, scene);
      await shortcut(page);
      const last = page.getByRole("option").last();
      await expect(last).toHaveAccessibleName("Afterglow, Current");
      await expect(last).toHaveAttribute("aria-selected", "true");
      const { top, bottom, listTop, listBottom } = await last.evaluate((option) => {
        const row = option.getBoundingClientRect();
        const list = option.closest(".s-body")!.getBoundingClientRect();
        return { top: row.top, bottom: row.bottom, listTop: list.top, listBottom: list.bottom };
      });
      expect(top).toBeGreaterThanOrEqual(listTop);
      expect(bottom).toBeLessThanOrEqual(listBottom);
    });

    test("#3377: Search shows Change theme, its shortcut, colors and Current", async ({ page }) => {
      await openFixture(page, scene);
      const before = await themeInUse(page);
      await page.keyboard.press("ControlOrMeta+k");
      const search = page.getByRole("combobox", { name: "Search" });
      await search.fill("theme");
      const command = page.getByRole("option", { name: /^Change theme,/ });
      await expect(command.getByText(/^(⇧⌘Y|Ctrl\+Shift\+Y)$/)).toBeVisible();
      await command.click();
      await expect(filter(page)).toBeFocused();
      await expect(current(page)).toHaveAccessibleName("Clawtrate, Current");
      await expect(current(page).getByText("Current")).toBeVisible();
      const sundown = row(page, "Sundown");
      await expect(sundown.locator(".s-colors i")).toHaveCount(4);
      await filter(page).fill("no matching theme");
      await expect(page.getByTestId("search-status")).toHaveText("No themes found.");
      await filter(page).fill("sund");
      await expect(page.getByRole("option")).toHaveCount(1);
      await expect(sundown).toHaveAttribute("aria-selected", "true");
      expect(await themeInUse(page)).toEqual(before);
      if (size.phone) await page.getByRole("button", { name: "Back", exact: true }).click();
      else await page.keyboard.press("Escape");
      await expect(search).toHaveValue("theme");
      await expect(command).toHaveAttribute("aria-selected", "true");
      await page.keyboard.press("Enter");
      await expect(filter(page)).toBeFocused();
      await sundown.click();
      await expect(filter(page)).toHaveCount(0);
      await expect(page.locator("html")).toHaveAttribute("data-palette", "sundown");
      const after = await themeInUse(page);
      expect(after.accent).not.toBe(before.accent);
      expect(JSON.parse(after.selected!)).toEqual({ light: "sundown", dark: "sundown" });
      await page.reload();
      await expect(page.locator("html")).toHaveAttribute("data-palette", "sundown");
    });
  });
}

test("#3377: the shortcut filters locally and Current preserves a split System pair", async ({
  page,
}) => {
  await page.addInitScript(() =>
    localStorage.setItem("clawtrate.themes", JSON.stringify({ light: "ocean", dark: "sundown" })),
  );
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  await openFixture(page, `scene=composer&${OTTO_DISK}&panel=closed&theme=system`);
  const before = await themeInUse(page);
  expect(before.palette).toBe("sundown");
  const composer = page.getByTestId("composer-input");
  await composer.fill("Keep this draft");
  await shortcut(page);
  await expect(current(page)).toHaveAccessibleName("Sundown, Current");
  await page.emulateMedia({ colorScheme: "light" });
  await expect(current(page)).toHaveAccessibleName("Ocean, Current");
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(current(page)).toHaveAccessibleName("Sundown, Current");
  await filter(page).fill("ocean");
  await expect(row(page, "Ocean")).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Escape");
  await expect(composer).toBeFocused();
  await shortcut(page);
  await current(page).click();
  await expect(composer).toBeFocused();
  await expect(composer).toHaveValue("Keep this draft");
  expect(await themeInUse(page)).toEqual(before);
  await shortcut(page);
  await filter(page).fill("iris");
  await page.keyboard.press("Enter");
  await expect(page.locator("html")).toHaveAttribute("data-palette", "iris");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "system");
  expect(JSON.parse((await themeInUse(page)).selected!)).toEqual({ light: "iris", dark: "iris" });
  const queries = await page.evaluate(() => {
    const { sent } = (window as unknown as { clawtrateFixture: { sent: { type: string }[] } })
      .clawtrateFixture;
    return sent.filter(
      ({ type }) => type.startsWith("search") || type === "endFileSearches" || type === "askAgent",
    );
  });
  expect(queries).toEqual([]);
});

test("#3377: Ctrl+Shift+Y opens saved themes first and Ctrl+Y stays available", async ({
  page,
}) => {
  await page.addInitScript(() =>
    Object.defineProperty(navigator, "platform", { value: "Linux x86_64" }),
  );
  await openFixture(page, scene);
  const dialog = await addTheme(page, "Control");
  await dialog.getByRole("textbox", { name: "Theme name" }).fill("Harbor");
  await dialog.getByRole("button", { name: "Save theme" }).click();
  await expect(dialog).toHaveCount(0);
  await page.keyboard.press("Control+y");
  await expect(filter(page)).toHaveCount(0);
  await page.keyboard.press("Control+Shift+y");
  await expect(filter(page)).toBeFocused();
  await expect(page.getByRole("option").first()).toHaveAccessibleName("Harbor, Current");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(page.locator("html")).toHaveAttribute("data-palette", "clawtrate");
  await page.keyboard.press("Control+k");
  await page.getByRole("combobox", { name: "Search" }).fill("colors");
  await expect(row(page, "Change theme, Ctrl+Shift+Y")).toBeVisible();
  await page.keyboard.press("Control+Shift+y");
  await expect(filter(page)).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("combobox", { name: "Search" })).toHaveValue("colors");
  // A menu click dispatches the shortcut at the window, even with focus inside Search.
  await page.evaluate(() =>
    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Y",
        code: "KeyY",
        shiftKey: true,
        ctrlKey: true,
        cancelable: true,
      }),
    ),
  );
  await expect(filter(page)).toBeFocused();
  await row(page, "Harbor").click();
  await expect(page.locator("html")).toHaveAttribute("data-palette", /^custom-/);
});

test("#3377: a changed draft blocks switching and a clean editor closes on a new choice", async ({
  page,
}) => {
  await openFixture(page, scene);
  const dialog = await addTheme(page);
  const name = dialog.getByRole("textbox", { name: "Theme name" });
  await name.fill("Harbor");
  await shortcut(page);
  await row(page, "Ocean").click();
  await expect(dialog.getByRole("status")).toHaveText("Finish editing Harbor first.");
  await expect(name).toBeFocused();
  await name.clear();
  const color = dialog.getByLabel("Accent color");
  const initial = await color.inputValue();
  await color.fill("#ff9659");
  await expect(page.locator("html")).toHaveAttribute("data-palette", "preview");
  const preview = await themeInUse(page);
  await shortcut(page);
  await row(page, "Iris").click();
  await expect(dialog.getByRole("status")).toHaveText("Finish editing your new theme first.");
  await expect(color).toHaveValue("#ff9659");
  expect(await themeInUse(page)).toEqual(preview);
  await color.fill(initial);
  await shortcut(page);
  await row(page, "Ocean").click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator("html")).toHaveAttribute("data-palette", "ocean");
  await expect(
    settingsPage(page).getByRole("button", { name: "Use Ocean", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
});

test("#3377: a theme adjustment stays open until its edits are finished", async ({ page }) => {
  await enableExtended(page);
  await openFixture(page, scene + "&access=admin&designer=on");
  await page.keyboard.press("ControlOrMeta+,");
  await settingsPage(page).getByRole("button", { name: "Appearance", exact: true }).click();
  await page.getByRole("button", { name: "Adjust", exact: true }).click();
  const sheet = page.getByRole("dialog", { name: "Adjust theme" });
  const square = sheet.getByRole("button", { name: "Square", exact: true });
  await square.click();
  await shortcut(page);
  await row(page, "Ocean").click();
  await expect(sheet.getByRole("status")).toHaveText("Finish editing Clawtrate first.");
  await expect(square).toHaveAttribute("aria-pressed", "true");
  await sheet.getByRole("button", { name: "Round", exact: true }).click();
  await expect(sheet.getByRole("button", { name: "Done", exact: true })).toBeVisible();
  await shortcut(page);
  await row(page, "Ocean").click();
  await expect(sheet).toHaveCount(0);
  await expect(page.locator("html")).toHaveAttribute("data-palette", "ocean");
});

// A Clawtrate that macOS runs from its hidden place can't update itself (#5730): Settings › Updates
// and the update's panel offer the move to Applications in place of an update it can't install.
import { test, type Page } from "@playwright/test";
import {
  contextFor,
  expect,
  openFixture,
  OTTO_DISK,
  picture,
  settingsPage,
  settle,
  showList,
  SIZES,
} from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.phone)!;
const CANT = "Clawtrate can't update itself from where it is now.";
const at = (place: "hidden" | "finder" | "arrived", rest = "") =>
  `scene=main&panel=closed&${OTTO_DISK}&platform=darwin&updates=offered&place=${place}${rest}`;
const IN_APPLICATIONS = "Clawtrate is in Applications now.";
const QUIT = { name: "Quit and open", exact: true } as const;
const MOVE = { name: "Move to Applications", exact: true } as const;

async function openUpdates(page: Page) {
  await page.keyboard.press("ControlOrMeta+,");
  const settings = settingsPage(page);
  await settings.getByRole("button", { name: "Updates", exact: true }).click();
  return settings.locator(".settings-updates");
}
const fits = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

for (const [size, theme] of [
  [WIDE, "dark"],
  [WIDE, "light"],
  [PHONE, "dark"],
  [PHONE, "light"],
] as const) {
  test.describe(`move to applications ${size.name} ${theme}`, () => {
    test.use(contextFor(size, theme));

    test("#5730: Settings › Updates offers the move, its one filled button, and no download", async ({
      page,
    }) => {
      await openFixture(page, at("hidden"), theme);
      const updates = await openUpdates(page);
      const row = updates.locator(".update-move");
      await expect(row).toContainText(CANT);
      await expect(row).toContainText("Move it to Applications.");
      await expect(row.getByRole("button", MOVE)).toBeVisible();
      await expect(updates.locator('button[data-variant="primary"]')).toHaveCount(1);
      await expect(updates.getByRole("button", { name: "Download", exact: true })).toHaveCount(0);
      expect(await fits(page)).toBe(true);
      await settle(page);
      await picture(page, `move-updates-${theme}-${size.name}.png`);
    });

    test("#5730: the update's panel says why it can't and offers the move", async ({ page }) => {
      await openFixture(page, at("hidden"), theme);
      await showList(page);
      await page.getByRole("button", { name: "Update available" }).click();
      const panel = page.locator('[data-testid="update-panel"]:popover-open');
      await expect(panel).toContainText(`${CANT} Move it to Applications.`);
      await expect(panel.getByRole("button", MOVE)).toBeFocused();
      await expect(panel.getByRole("button")).toHaveCount(1);
      expect(await fits(page)).toBe(true);
      await settle(page);
      await picture(page, `move-panel-${theme}-${size.name}.png`);
    });
  });
}

for (const [size, theme] of [
  [WIDE, "dark"],
  [WIDE, "light"],
  [PHONE, "dark"],
  [PHONE, "light"],
] as const) {
  test.describe(`moved while open ${size.name} ${theme}`, () => {
    test.use(contextFor(size, theme));

    test("#5730: moved in Finder while it was open, Clawtrate asks to quit and open, once", async ({
      page,
    }) => {
      await openFixture(page, at("arrived"), theme);
      const ask = page.getByRole("alertdialog", { name: IN_APPLICATIONS });
      await expect(ask).toContainText("Quit and open it again to finish.");
      // It opened by itself: no key pressed meanwhile answers it.
      await expect(ask).toBeFocused();
      expect(await fits(page)).toBe(true);
      await settle(page);
      await picture(page, `move-arrived-${theme}-${size.name}.png`);
      await ask.getByRole("button", { name: "Not now", exact: true }).click();
      await expect(ask).toHaveCount(0);

      const updates = await openUpdates(page);
      const row = updates.locator(".update-move");
      await expect(row).toContainText(IN_APPLICATIONS);
      await expect(row.getByRole("button", QUIT)).toBeVisible();
      await expect(updates.locator('button[data-variant="primary"]')).toHaveCount(1);
      expect(await fits(page)).toBe(true);
      await settle(page);
      await picture(page, `move-arrived-updates-${theme}-${size.name}.png`);
      await expect(ask).toHaveCount(0);
    });
  });
}

test("#5730: moved while open, the update's panel says so, and Quit and open stays pressed", async ({
  page,
}) => {
  await openFixture(page, at("arrived"));
  await page
    .getByRole("alertdialog", { name: IN_APPLICATIONS })
    .getByRole("button", { name: "Not now", exact: true })
    .click();
  await page.getByRole("button", { name: "Update available" }).click();
  const panel = page.locator('[data-testid="update-panel"]:popover-open');
  await expect(panel).toContainText(`${IN_APPLICATIONS} Quit and open it again to finish.`);
  await panel.getByRole("button", QUIT).click();
  await expect(panel.getByRole("button", QUIT)).toHaveAttribute("aria-disabled", "true");
});

test("#5730: moved while open, Quit and open says what isn't sent yet", async ({ page }) => {
  await openFixture(page, at("arrived").replace("scene=main", "scene=composer"));
  const ask = page.getByRole("alertdialog", { name: IN_APPLICATIONS });
  await ask.getByRole("button", { name: "Not now", exact: true }).click();
  await page
    .locator('.composer input[type="file"]')
    .setInputFiles([{ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("notes") }]);
  await expect(page.locator(".attachments .chip")).toHaveCount(1);
  await page.getByRole("button", { name: "Update available" }).click();
  await page.locator(":popover-open").getByRole("button", QUIT).click();
  await expect(ask).toContainText("1 file added to a message hasn't been sent yet.");
  await expect(ask.getByRole("button", QUIT)).toBeVisible();
});

test("#5730: while Clawtrate copies itself its button says so, and is itself again if nothing moved", async ({
  page,
}) => {
  await openFixture(page, at("hidden"));
  let updates = await openUpdates(page);
  await updates.getByRole("button", MOVE).click();
  const moving = updates.getByRole("button", { name: "Moving…", exact: true });
  await expect(moving).toHaveAttribute("aria-disabled", "true");
  await openFixture(page, at("hidden", "&move=ends"));
  updates = await openUpdates(page);
  await updates.getByRole("button", MOVE).click();
  await expect(updates.getByRole("button", MOVE)).toBeEnabled();
});

test("#5730: the move asks first while a file waits in the composer", async ({ page }) => {
  await openFixture(page, at("hidden").replace("scene=main", "scene=composer"));
  await page
    .locator('.composer input[type="file"]')
    .setInputFiles([{ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("notes") }]);
  await expect(page.locator(".attachments .chip")).toHaveCount(1);
  await page.getByRole("button", { name: "Update available" }).click();
  await page.locator(":popover-open").getByRole("button", MOVE).click();
  const ask = page.getByRole("alertdialog", { name: "Move Clawtrate to Applications?" });
  await expect(ask).toContainText("Clawtrate closes and opens again.");
  await expect(ask).toContainText("1 file added to a message hasn't been sent yet.");
  await expect(ask.getByRole("button", { name: "Move", exact: true })).toBeVisible();
});

test("#5730: where only the person can move it, Settings › Updates says how, with no button", async ({
  page,
}) => {
  await openFixture(page, at("finder"));
  await page.getByRole("button", { name: "Update available" }).click();
  const row = settingsPage(page).locator(".update-move");
  await expect(row).toContainText(CANT);
  await expect(row).toContainText("Quit Clawtrate and drag it to Applications in Finder.");
  await expect(row.getByRole("button")).toHaveCount(0);
});

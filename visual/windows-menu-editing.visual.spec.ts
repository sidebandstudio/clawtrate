// The Windows fixture records native menu requests. Its Undo shortcut uses the same
// runUndoOnOffer decision as the desktop renderer when Edit > Undo arrives.
import { test, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, SIZES } from "./fixture.ts";

test.use(contextFor(SIZES.find((size) => size.name === "1440")!));

// The brand opens the Windows menu.
const menu = (page: Page) =>
  page.getByTestId("titlebar").getByRole("button", { name: /^Clawtrate\b/ });
const requests = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { windowMenus: { keyboard: boolean }[] }).windowMenus.map(
      (at) => at.keyboard,
    ),
  );
const task = (page: Page) => page.getByTestId("task").filter({ hasText: "Router firmware" });

test.beforeEach(async ({ page }) => {
  await openFixture(page, `scene=rail-write&${OTTO_DISK}&host=windows&panel=closed`);
  if (!(await task(page).isVisible())) await page.locator(".show-all[aria-expanded=false]").click();
});

async function settleTask(page: Page) {
  await task(page).press("Shift+F10");
  await page.getByRole("menuitem", { name: "Settle", exact: true }).click();
  const undo = page.getByTestId("rail-notice").getByRole("button", { name: "Undo" });
  await expect(undo).toBeVisible();
  await expect(task(page)).toHaveCount(0);
  return undo;
}

test("#312: clicking the Windows brand menu leaves Undo in the composer while the sidebar offers Undo", async ({
  page,
}) => {
  const undo = await settleTask(page);
  const composer = page.getByTestId("composer-input");
  await composer.click();
  const draft = "Check the disk";
  await page.keyboard.insertText(draft);
  await expect(composer).toHaveValue(draft);
  await composer.selectText();
  await menu(page).click();
  expect(await requests(page)).toEqual([false]);
  await expect(composer).toBeFocused();
  await expect(composer).toHaveJSProperty("selectionStart", 0);
  await expect(composer).toHaveJSProperty("selectionEnd", draft.length);
  await page.keyboard.press("ControlOrMeta+z");
  await expect(composer).toHaveValue("");
  await expect(undo).toBeVisible();
  await expect(task(page)).toHaveCount(0);
});

test("#312: clicking the Windows brand menu, F10 and Alt keep the selection in an unfinished rename", async ({
  page,
}) => {
  await task(page).press("F2");
  const name = page.getByRole("textbox", { name: "Rename Router firmware" });
  await name.fill("Router firmware 1");
  await name.press("End");
  await name.press("Shift+ArrowLeft");
  await menu(page).click();
  await expect(name).toBeFocused();
  await page.keyboard.press("F10");
  await page.keyboard.press("Alt");
  expect(await requests(page)).toEqual([false, true, true]);
  await page.keyboard.type("2");
  await expect(name).toHaveValue("Router firmware 2");
});

test("#312: outside an editor the Windows brand menu takes focus, works by keyboard and leaves Undo to the sidebar", async ({
  page,
}) => {
  const undo = await settleTask(page);
  await undo.focus();
  const button = menu(page);
  await button.click();
  await expect(button).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(button).not.toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(button).toBeFocused();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Space");
  expect(await requests(page)).toEqual([false, true, true]);
  await page.keyboard.press("ControlOrMeta+z");
  await expect(task(page)).toBeVisible();
});

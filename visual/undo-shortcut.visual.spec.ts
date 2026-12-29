// Cmd/Ctrl+Z runs the Undo on offer (#3355): the sidebar notice's, Appearance's after a delete,
// and the theme designer's after a pick. In a text field it is the field's own undo, and in a
// dialog it is the dialog's, as before. Each check waits for the state it reads.
import { test, type Page } from "@playwright/test";
import { contextFor, expect, NOW, openFixture, OTTO_DISK, settingsPage, SIZES } from "./fixture.ts";
import { onEngine } from "./routines-helpers.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const RAIL = "scene=rail-write&bot=otto&task=agent:otto:disk-space";
const DESIGNER = `scene=main&${OTTO_DISK}&panel=closed&engine=on&designer=on`;

test.use(contextFor(WIDE, "dark"));

const row = (page: Page, title: string) =>
  page.getByTestId("task").filter({ hasText: title }).first();

/** Settles Router firmware from its menu: the notice says so, with Undo. */
async function settled(page: Page) {
  await openFixture(page, RAIL);
  return settleTask(page, "Router firmware");
}

async function settleTask(page: Page, title: string, clockPaused = false) {
  if (!(await row(page, title).isVisible()))
    await page.locator(".show-all[aria-expanded=false]").click();
  await row(page, title).focus();
  await page.keyboard.press("Shift+F10");
  await page.getByRole("menuitem", { name: "Settle", exact: true }).click();
  if (clockPaused) await page.clock.runFor(200);
  const notice = page.getByRole("navigation", { name: "Bots" }).getByTestId("rail-notice");
  await expect(notice).toContainText(`Settled “${title}`);
  await expect(notice.getByRole("button", { name: "Undo" })).toBeVisible();
  await expect(row(page, title)).toHaveCount(0);
  return notice;
}

async function appearance(page: Page) {
  await page.keyboard.press("ControlOrMeta+,");
  const settings = settingsPage(page);
  await settings.getByRole("button", { name: "Appearance", exact: true }).click();
  await expect(settings.locator("#b-section-title")).toHaveText("Appearance");
  return settings;
}

const palette = (page: Page) => page.evaluate(() => document.documentElement.dataset.palette);

test("#3355: Cmd/Ctrl+Z on the sidebar's notice runs its Undo: the task is back", async ({
  page,
}) => {
  const notice = await settled(page);
  await page.keyboard.press("ControlOrMeta+z");
  await expect(row(page, "Router firmware")).toBeVisible();
  await expect(notice.filter({ hasText: "Settled “Router firmware" })).toHaveCount(0);
});

test("#3355: clicking the heading of a rail dialog keeps Undo from running behind it", async ({
  page,
}) => {
  const notice = await settled(page);
  await row(page, "Rotate the logs").press("Shift+F10");
  await page.getByRole("menuitem", { name: "Stop and settle…" }).click();
  const dialog = page.getByTestId("rail-dialog");
  await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
  await dialog.getByRole("heading").click();
  await expect(page.locator("body")).toBeFocused();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(dialog).toBeVisible();
  await expect(notice.getByRole("button", { name: "Undo" })).toBeVisible();
  await expect(row(page, "Router firmware")).toHaveCount(0);
});

test("#3355: a hidden or inert sidebar keeps its notice without taking Undo", async ({ page }) => {
  const notice = await settled(page);
  const rail = page.getByRole("navigation", { name: "Bots", includeHidden: true });
  await rail.evaluate((element) => element.setAttribute("inert", ""));
  await page.keyboard.press("ControlOrMeta+z");
  await rail.evaluate((element) => element.removeAttribute("inert"));
  await expect(notice).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(rail).toBeHidden();
  const back = page.getByRole("button", { name: "Back to bots" });
  await back.press("ControlOrMeta+z");
  await back.click();
  await expect(notice.getByRole("button", { name: "Undo" })).toBeVisible();
  await expect(row(page, "Router firmware")).toHaveCount(0);
  await page.keyboard.press("ControlOrMeta+z");
  await expect(row(page, "Router firmware")).toBeVisible();
});

test("#3355: settling a second task after pausing a routine makes that task the newest Undo", async ({
  page,
}) => {
  await page.clock.install({ time: NOW });
  await openFixture(page, RAIL + "&routines=on&access=admin");
  await onEngine(page);
  // Keep both notices alive while advancing through the fixture's task and routine replies.
  await page.clock.pauseAt(new Date(NOW.getTime() + 60_000));
  await settleTask(page, "Router firmware", true);
  await page.getByRole("button", { name: "Routines", exact: true }).click();
  await page.clock.runFor(400);
  const routines = page.getByTestId("routines-view");
  const digest = routines.getByTestId("routine-row").filter({ hasText: "Morning digest" });
  await digest.getByRole("switch").click();
  await page.clock.runFor(400);
  const paused = routines.getByTestId("rail-notice");
  await expect(paused).toContainText("Paused “Morning digest” for Marlow");
  await settleTask(page, "Certificate renewal warning", true);
  await page.keyboard.press("ControlOrMeta+z");
  await page.clock.runFor(400);
  await expect(row(page, "Certificate renewal warning")).toBeVisible();
  await expect(row(page, "Router firmware")).toHaveCount(0);
  await expect(paused.getByRole("button", { name: "Undo" })).toBeVisible();
  await page.keyboard.press("ControlOrMeta+z");
  await page.clock.runFor(400);
  await expect(digest.getByRole("switch")).toBeChecked();
});

test("#3355: in the message field Cmd/Ctrl+Z undoes the typing, and the notice's Undo stays unrun", async ({
  page,
}) => {
  const notice = await settled(page);
  const field = page.locator(".composer-input");
  await field.click();
  await page.keyboard.type("Check the disk");
  await expect(field).toHaveValue("Check the disk");
  await page.keyboard.press("ControlOrMeta+z");
  await expect(field).not.toHaveValue("Check the disk");
  await expect(row(page, "Router firmware")).toHaveCount(0);
  await expect(notice.getByRole("button", { name: "Undo" })).toBeVisible();
});

test("#3355: in Appearance Cmd/Ctrl+Z brings a deleted theme back and says it was restored", async ({
  page,
}) => {
  await openFixture(page, `scene=main&${OTTO_DISK}&panel=closed`);
  const settings = await appearance(page);
  await settings.getByRole("button", { name: "Add theme" }).click();
  const dialog = page.getByRole("dialog", { name: "Add theme" });
  await dialog.getByRole("textbox", { name: "Theme name" }).fill("Harbour");
  await dialog.getByLabel("Background color").fill("#0e1a26");
  await dialog.getByLabel("Accent color").fill("#e0b040");
  await dialog.getByRole("button", { name: "Save theme" }).click();
  await expect(dialog).toHaveCount(0);
  const card = settings.getByRole("listitem").filter({ hasText: "Harbour" });
  await card.getByRole("button", { name: "Options for Harbour" }).click();
  await page.getByRole("menuitem", { name: "Delete theme" }).click();
  await expect(card).toHaveCount(0);
  const removed = settings.getByRole("status").filter({ hasText: "Removed Harbour" });
  await expect(removed.getByRole("button", { name: "Undo" })).toBeVisible();
  // The keyboard is on the theme beside the deleted one (#3360), where Cmd/Ctrl+Z runs the Undo.
  await expect(
    settings.getByRole("button", { name: /^Options for / }).and(page.locator(":focus")),
  ).toHaveCount(1);
  await page.keyboard.press("ControlOrMeta+z");
  await expect(card.getByRole("img", { name: "Saved theme" })).toBeVisible();
  await expect(settings.getByRole("status").filter({ hasText: "Harbour restored" })).toBeVisible();
});

test("#3355: after a pick in Appearance, Cmd/Ctrl+Z runs the theme designer's Undo", async ({
  page,
}) => {
  await openFixture(page, DESIGNER);
  await appearance(page);
  const card = page.getByRole("region", { name: "Studio", exact: true });
  await expect(card).toBeVisible();
  const before = await palette(page);
  await page.getByRole("button", { name: "Use Ocean", exact: true }).click();
  await expect.poll(() => palette(page)).toBe("ocean");
  await expect(card.getByRole("button", { name: "Undo" })).toBeVisible();
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(() => palette(page)).toBe(before);
  await expect(card.getByRole("button", { name: "Undo" })).toHaveCount(0);
});

test("#3355: in a dialog Cmd/Ctrl+Z is the dialog's: the Undo on offer stays unrun", async ({
  page,
}) => {
  await openFixture(page, DESIGNER);
  const settings = await appearance(page);
  await page.getByRole("button", { name: "Use Ocean", exact: true }).click();
  await expect.poll(() => palette(page)).toBe("ocean");
  await settings.getByRole("button", { name: "Add theme" }).click();
  const dialog = page.getByRole("dialog", { name: "Add theme" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel" }).focus();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toHaveCount(0);
  expect(await palette(page)).toBe("ocean");
});

// The rail's New menu and the keyboard: Escape closes it and gives focus back to New; when focus
// leaves it another way (a key that moves to the message field, a new task, a press outside), it
// closes where focus went, and the first key typed there arrives.
import { expect, test, type Page } from "@playwright/test";
import { contextFor, openFixture, SIZES } from "./fixture.ts";

const OTTO = "bot=otto&task=agent:otto:disk-space";

const newButton = (page: Page) =>
  page.locator(".rail-top").getByRole("button", { name: "New", exact: true });
const newMenu = (page: Page) => page.getByRole("menu", { name: "New" });
const composer = (page: Page) => page.getByTestId("composer-input");

/** Opened from the keyboard: New focused, Enter, and focus on its first item. */
async function openNewMenu(page: Page) {
  await newButton(page).focus();
  await page.keyboard.press("Enter");
  await expect(newMenu(page)).toBeVisible();
  await expect(newMenu(page).getByRole("menuitem").first()).toBeFocused();
}

/** The message field has focus and the menu is gone; the next key typed lands in the field. */
async function typedArrives(page: Page) {
  await expect(composer(page)).toBeFocused();
  await expect(newMenu(page)).toHaveCount(0);
  await expect(newButton(page)).toHaveAttribute("aria-expanded", "false");
  const before = await composer(page).inputValue();
  await page.keyboard.type("h");
  await expect(composer(page)).toHaveValue(`${before}h`);
  await expect(composer(page)).toBeFocused();
}

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.name === "phone")!;

test.describe("at 1440", () => {
  test.use(contextFor(WIDE));

  test.beforeEach(async ({ page }) => {
    await openFixture(page, `scene=rail-write&${OTTO}`);
  });

  test("Escape on the New menu closes it and gives focus back to New", async ({ page }) => {
    await openNewMenu(page);
    await page.keyboard.press("Escape");
    await expect(newMenu(page)).toHaveCount(0);
    await expect(newButton(page)).toBeFocused();
  });

  test("⌘I from the open New menu: the menu closes, the message field keeps focus, and the first key typed arrives there", async ({
    page,
  }) => {
    await openNewMenu(page);
    await page.keyboard.press("ControlOrMeta+i");
    await typedArrives(page);
    // Escape in the field afterwards has no menu to close, and focus stays.
    await page.keyboard.press("Escape");
    await expect(composer(page)).toBeFocused();
  });

  test("⌥T from the open New menu: the menu closes, the new task's message field keeps focus, and the first key typed arrives there", async ({
    page,
  }) => {
    await openNewMenu(page);
    await page.keyboard.press("Alt+t");
    await expect(page.getByTestId("transcript")).toBeVisible();
    await typedArrives(page);
  });

  test("a press on the message field closes the open New menu, and the first key typed arrives there", async ({
    page,
  }) => {
    await openNewMenu(page);
    await composer(page).click();
    await typedArrives(page);
  });

  test("moving inside the open New menu keeps it open", async ({ page }) => {
    await openNewMenu(page);
    await page.keyboard.press("ArrowDown");
    await expect(newMenu(page)).toBeVisible();
    await expect(newMenu(page).getByRole("menuitem").nth(1)).toBeFocused();
  });
});

test.describe("at phone", () => {
  test.use(contextFor(PHONE));

  test.beforeEach(async ({ page }) => {
    await openFixture(page, `scene=rail-write&${OTTO}`);
    // The list of bots, where New is.
    await page.getByRole("button", { name: "Back to bots" }).click();
  });

  test("Escape on the New menu closes it and gives focus back to New", async ({ page }) => {
    await openNewMenu(page);
    await page.keyboard.press("Escape");
    await expect(newMenu(page)).toHaveCount(0);
    await expect(newButton(page)).toBeFocused();
  });

  test("⌥T from the open New menu: the new task opens with its message field focused, no menu, and the first key typed arrives there", async ({
    page,
  }) => {
    await openNewMenu(page);
    await page.keyboard.press("Alt+t");
    await expect(composer(page)).toBeFocused();
    await expect(newMenu(page)).toHaveCount(0);
    const before = await composer(page).inputValue();
    await page.keyboard.type("h");
    await expect(composer(page)).toHaveValue(`${before}h`);
  });
});

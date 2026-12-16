// The rail's two ways to make something new and the keyboard: the bots' "+" opens New bot, and
// Escape gives focus back to it; New task beside a bot, or ⌥T, opens the new
// task with its message field focused, and the first key typed arrives there.
import { expect, test, type Page } from "@playwright/test";
import { contextFor, openFixture, SIZES } from "./fixture.ts";

const OTTO = "bot=otto&task=agent:otto:disk-space";

const plus = (page: Page) => page.getByTestId("plus");
const newTask = (page: Page) => page.getByRole("button", { name: "New task with Otto" });
const newBot = (page: Page) => page.getByTestId("new-bot");
const composer = (page: Page) => page.getByTestId("composer-input");

/** The message field has focus; the next key typed lands in the field. */
async function typedArrives(page: Page) {
  await expect(composer(page)).toBeFocused();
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

  test("the bots' + opens New bot from the keyboard, and Escape gives focus back to it", async ({
    page,
  }) => {
    await expect(plus(page)).toHaveAccessibleName("Add a bot");
    await plus(page).focus();
    await page.keyboard.press("Enter");
    await expect(newBot(page)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(newBot(page)).toHaveCount(0);
    await expect(plus(page)).toBeFocused();
  });

  test("New task from the keyboard: the new task's message field has focus, and the first key typed arrives there", async ({
    page,
  }) => {
    await newTask(page).focus();
    await page.keyboard.press("Enter");
    await expect(page.locator(".title-pill-task")).toHaveText("New task");
    await typedArrives(page);
  });

  test("⌥T from the rail: the new task's message field has focus, and the first key typed arrives there", async ({
    page,
  }) => {
    await plus(page).focus();
    await page.keyboard.press("Alt+t");
    await expect(page.locator(".title-pill-task")).toHaveText("New task");
    await typedArrives(page);
  });
});

test.describe("at phone", () => {
  test.use(contextFor(PHONE));

  test.beforeEach(async ({ page }) => {
    await openFixture(page, `scene=rail-write&${OTTO}`);
    // The list of bots, where + and New task are.
    await page.getByRole("button", { name: "Back to bots" }).click();
  });

  test("the bots' + opens New bot, and Escape gives focus back to it", async ({ page }) => {
    await plus(page).focus();
    await page.keyboard.press("Enter");
    await expect(newBot(page)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(newBot(page)).toHaveCount(0);
    await expect(plus(page)).toBeFocused();
  });

  test("New task opens the new task with its message field focused, and the first key typed arrives there", async ({
    page,
  }) => {
    await newTask(page).click();
    await expect(composer(page)).toBeFocused();
    const before = await composer(page).inputValue();
    await page.keyboard.type("h");
    await expect(composer(page)).toHaveValue(`${before}h`);
  });
});

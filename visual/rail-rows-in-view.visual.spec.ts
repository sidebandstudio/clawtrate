import { expect, test, type Locator, type Page } from "@playwright/test";
import { contextFor, openFixture, SIZES } from "./fixture.ts";

const OTTO = "scene=rail-write&bot=otto&task=agent:otto:disk-space";
const tasks = (page: Page) => page.getByRole("list", { name: "Otto's tasks" });
const taskItem = (page: Page, title: string) =>
  tasks(page)
    .locator(":scope > li")
    .filter({ has: page.getByTestId("task").filter({ hasText: title }) });
const botItem = (page: Page, name: string) =>
  page.locator(".bot-head").filter({ has: page.getByTestId("bot").filter({ hasText: name }) });

/** Wait for the list to finish unfolding before measuring the rows. */
async function settled(page: Page): Promise<void> {
  for (const moving of await page.locator(".bot-chats").all())
    await moving.evaluate((element) =>
      Promise.all(element.getAnimations().map((animation) => animation.finished)),
    );
}

test.describe("rail rows at 1440", () => {
  test.use(
    contextFor(
      SIZES.find((size) => size.width === 1440)!,
      "dark",
    ),
  );

  test("back from Settings, the bot list is where it was", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 640 });
    await openFixture(page, "scene=bots-16&bot=otto&task=agent:otto:disk-space");
    const roster = page.locator(".rail-roster");
    await roster.evaluate((list) => (list.scrollTop = list.scrollHeight));
    const before = await roster.evaluate((list) => list.scrollTop);
    await expect(roster.locator('.task[aria-current="true"]')).not.toBeInViewport();
    await page.keyboard.press("ControlOrMeta+,");
    await page.getByRole("button", { name: "Back to chats" }).click();
    await expect(roster).toBeVisible();
    await expect(roster).toHaveJSProperty("scrollTop", before);
  });

  test("the last bot has room for its open task once its list unfolds", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 640 });
    await openFixture(page, "scene=bots-16&bot=otto&task=agent:otto:disk-space");
    const last = page.getByTestId("bot").last();
    await last.click();
    await expect(last).toHaveAttribute("aria-current", "true");
    await settled(page);
    await expect(page.locator('.task[aria-current="true"]')).toBeInViewport({ ratio: 1 });
  });

  test("opening Show more by key continues at the first added task", async ({ page }) => {
    await openFixture(page, OTTO);
    const list = tasks(page);
    await list.locator(".show-all").press("Enter");
    await expect(list.getByTestId("task").nth(3)).toBeFocused();
    await page.keyboard.press("ArrowLeft");
    await expect(botItem(page, "Otto").getByTestId("bot")).toBeFocused();
  });

  test("F-768: a task row's and a bot row's '…' takes the place of their dot while it shows, by hover, by focus and with its menu open", async ({
    page,
  }) => {
    await openFixture(page, OTTO, "dark");
    await settled(page);
    const task = taskItem(page, "Weekly backup check");
    const taskDot = task.locator(".unread-dot");
    const taskMore = task.locator(".row-more");
    await expect(taskDot).toBeVisible();
    await expect(taskMore).toBeHidden();
    // Hovered: the "…", and no dot under it; the row still says unread.
    await task.hover();
    await expect(taskMore).toBeVisible();
    await expect(taskDot).toBeHidden();
    await expect(task.getByTestId("task")).toHaveAccessibleName(/unread/);
    await page.mouse.move(700, 450);
    await expect(taskDot).toBeVisible();
    await expect(taskMore).toBeHidden();
    // Focused from the keyboard: the same.
    await task.getByTestId("task").focus();
    await expect(taskMore).toBeVisible();
    await expect(taskDot).toBeHidden();
    // Its menu open: the "…" stays in place of the dot.
    await page.keyboard.press("Shift+F10");
    await expect(page.getByRole("menu")).toBeVisible();
    await expect(taskMore).toBeVisible();
    await expect(taskDot).toBeHidden();
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Search" }).first().focus();
    await expect(taskDot).toBeVisible();

    const bot = botItem(page, "Juniper");
    const botDot = bot.locator(".bot-line > .unread-dot");
    const botMore = bot.locator(".row-more");
    await expect(botDot).toBeVisible();
    await bot.hover();
    await expect(botMore).toBeVisible();
    await expect(botDot).toBeHidden();
    await page.mouse.move(700, 450);
    await expect(botDot).toBeVisible();
    await bot.getByTestId("bot").focus();
    await expect(botMore).toBeVisible();
    await expect(botDot).toBeHidden();
  });

  test("F-767: arrows move from a bot through its visible tasks and Settled to the next bot", async ({
    page,
  }) => {
    await openFixture(page, OTTO, "dark");
    await settled(page);
    const otto = botItem(page, "Otto").getByTestId("bot");
    await otto.press("ArrowRight");
    await expect(tasks(page).getByTestId("main-task")).toBeFocused();
    await page.keyboard.press("ArrowLeft");
    await expect(otto).toBeFocused();
    for (const row of await tasks(page).locator(".task").all()) {
      await page.keyboard.press("ArrowDown");
      await expect(row).toBeFocused();
      await expect(row).toBeInViewport({ ratio: 1 });
    }
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("archived-task").first()).toBeInViewport();
    await page.keyboard.press("Enter");
    await page.keyboard.press("ArrowDown");
    await expect(page.getByTestId("bot").nth(1)).toBeFocused();
  });
});

test.describe("rail rows being renamed at 1440", () => {
  test.use(
    contextFor(
      SIZES.find((size) => size.width === 1440)!,
      "dark",
    ),
  );

  test("F-768: a bot row and a task row being renamed show no '…', focused or hovered", async ({
    page,
  }) => {
    await openFixture(page, "scene=main&access=admin&bot=otto&task=agent:otto:disk-space", "dark");
    await settled(page);
    // The bot's name as a field: no "…" beside it, by focus or by hover.
    const otto = page.getByTestId("bot").filter({ has: page.getByText("Otto", { exact: true }) });
    await otto.locator(".bot-name").dblclick();
    const botField = page.getByRole("textbox", { name: "Rename Otto" });
    await expect(botField).toBeFocused();
    const ottoItem = page.locator(".bot-head").filter({ has: botField });
    await expect(ottoItem.locator(".row-more")).toBeHidden();
    await botField.hover();
    await expect(ottoItem.locator(".row-more")).toBeHidden();
    await page.keyboard.press("Escape");
    await expect(botField).toHaveCount(0);

    // A task's name as a field: the same.
    await page.mouse.move(700, 450);
    await page.getByTestId("task").filter({ hasText: "Weekly backup check" }).dblclick();
    const taskField = page.getByRole("textbox", { name: "Rename Weekly backup check" });
    await expect(taskField).toBeFocused();
    const taskItem = tasks(page).locator(":scope > li").filter({ has: taskField });
    await taskField.hover();
    await expect(taskItem.locator(".row-more")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "More for Weekly backup check" })).toBeHidden();
    await page.keyboard.press("Escape");
  });
});

test.describe("rail rows at phone width", () => {
  test.use(
    contextFor(
      SIZES.find((size) => size.phone)!,
      "dark",
    ),
  );

  const centre = async (locator: Locator) => {
    const box = (await locator.boundingBox())!;
    return box.y + box.height / 2;
  };

  test("F-768: a bot row's '…' is centred on its row, as a task row's is", async ({ page }) => {
    await openFixture(page, OTTO, "dark");
    await page.getByRole("button", { name: "Back to bots" }).click();
    await settled(page);
    for (const name of ["Otto", "Juniper", "Pip"]) {
      const bot = botItem(page, name);
      expect(
        Math.abs((await centre(bot.locator(".row-more"))) - (await centre(bot.getByTestId("bot")))),
      ).toBeLessThanOrEqual(1);
    }
    const task = taskItem(page, "Disk almost full");
    expect(
      Math.abs(
        (await centre(task.locator(".row-more"))) - (await centre(task.getByTestId("task"))),
      ),
    ).toBeLessThanOrEqual(1);
  });

  test("F-767: an expanded task list scrolls with the bots and ends with Settled", async ({
    page,
  }) => {
    await openFixture(page, OTTO, "dark");
    await page.getByRole("button", { name: "Back to bots" }).click();
    await tasks(page).locator(".show-all").click();
    const last = tasks(page).locator(".task").last();
    await expect(last).toHaveAccessibleName("Settled");
    await last.focus();
    await expect(last).toBeInViewport({ ratio: 1 });
    expect(await page.locator(".rail-roster").evaluate((list) => list.scrollTop)).toBeGreaterThan(
      0,
    );
    await last.press("ArrowDown");
    await expect(page.getByTestId("bot").nth(1)).toBeFocused();
  });
});

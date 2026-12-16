// A rail row's "…" takes the place of its dot instead of being drawn under it, and the open bot's
// task block shows its rows whole: a row brought into view never sits half under the "Tasks"
// heading, a focused row's ring is whole, and at phone width the list plainly goes on below.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { contextFor, openFixture, SIZES } from "./fixture.ts";

const OTTO = "scene=rail-write&bot=otto&task=agent:otto:disk-space";
const block = (page: Page) => page.locator(".rail-tasks");
const tasks = (page: Page) => page.getByRole("list", { name: "Otto's tasks" });
const taskItem = (page: Page, title: string) =>
  tasks(page)
    .locator(":scope > li")
    .filter({ has: page.getByTestId("task").filter({ hasText: title }) });
const botItem = (page: Page, name: string) =>
  page.locator(".bot-group").filter({ has: page.getByTestId("bot").filter({ hasText: name }) });

/** The task block's own entrance is over, so no box is read through its moving transform. */
async function settled(page: Page): Promise<void> {
  for (const moving of await page.locator(".rail-tasks, .rail-tasks > .task-list").all())
    await moving.evaluate((element) =>
      Promise.all(element.getAnimations().map((animation) => animation.finished)),
    );
}

/**
 * The block's rows as they show: every row whose box reaches below the heading starts at or below
 * it, and the focused row's ring sits inside what the block shows, on all four sides.
 */
const shown = (page: Page) =>
  block(page).evaluate((element) => {
    const view = element.getBoundingClientRect();
    const head = element.querySelector(".rail-tasks-head")!.getBoundingClientRect();
    const inner = {
      left: view.left + element.clientLeft,
      right: view.left + element.clientLeft + element.clientWidth,
      top: head.bottom,
      bottom: view.top + element.clientTop + element.clientHeight,
    };
    const cut = [...element.querySelectorAll<HTMLElement>(".task")]
      .map((row) => ({ row, box: row.getBoundingClientRect() }))
      .filter(({ box }) => box.bottom > inner.top + 0.5 && box.top < inner.top - 0.5)
      .map(({ row }) => row.textContent);
    const focused = document.activeElement as HTMLElement | null;
    let ring = null;
    if (focused && element.contains(focused)) {
      const style = getComputedStyle(focused);
      const reach = Math.max(0, parseFloat(style.outlineOffset) + parseFloat(style.outlineWidth));
      const box = focused.getBoundingClientRect();
      ring = {
        left: box.left - reach >= inner.left - 0.5,
        right: box.right + reach <= inner.right + 0.5,
        top: box.top - reach >= inner.top - 0.5,
        bottom: box.bottom + reach <= inner.bottom + 0.5,
      };
    }
    return { cut, ring, scrollTop: element.scrollTop };
  });

test.describe("rail rows at 1440", () => {
  test.use(
    contextFor(
      SIZES.find((size) => size.width === 1440)!,
      "dark",
    ),
  );

  test("a task row's and a bot row's '…' takes the place of their dot while it shows, by hover, by focus and with its menu open", async ({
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

  test("keying through the task block, opening Settled and settling a task leave every row showing whole, with the focused row's ring whole", async ({
    page,
  }) => {
    await openFixture(page, OTTO, "dark");
    await settled(page);
    // Onto the open task from its bot, then down to the end of the block and back.
    await page
      .getByTestId("bot-list")
      .getByRole("button", { name: /^Otto\b/ })
      .focus();
    await page.keyboard.press("ArrowRight");
    await expect(tasks(page).getByTestId("task").nth(1)).toBeFocused();
    await settled(page);
    expect(await shown(page)).toMatchObject({
      cut: [],
      ring: { left: true, right: true, top: true, bottom: true },
    });
    for (const key of ["End", ...Array<string>(7).fill("ArrowUp")]) {
      await page.keyboard.press(key);
      const now = await shown(page);
      expect(now.cut, `after ${key}`).toEqual([]);
      expect(now.ring, `after ${key}`).toEqual({
        left: true,
        right: true,
        top: true,
        bottom: true,
      });
    }
    // The first row focused: its ring is whole under the heading.
    await expect(tasks(page).getByTestId("task").first()).toBeFocused();

    // Settled opened: it comes into view, and the row left at the top is whole.
    await page.getByRole("button", { name: "Settled", exact: true }).click();
    await expect(page.getByTestId("archived-task").first()).toBeVisible();
    expect((await shown(page)).cut).toEqual([]);
    await page.getByRole("button", { name: "Settled", exact: true }).click();

    // A task settled from a row in view: the rows close up where they are, with none cut.
    const before = (await shown(page)).scrollTop;
    await tasks(page)
      .getByRole("button", { name: /^Settle Router firmware/ })
      .click();
    await expect(
      tasks(page).getByTestId("task").filter({ hasText: "Router firmware" }),
    ).toHaveCount(0);
    const after = await shown(page);
    expect(after.cut).toEqual([]);
    expect(after.scrollTop).toBe(before);
  });
});

test.describe("rail rows being renamed at 1440", () => {
  test.use(
    contextFor(
      SIZES.find((size) => size.width === 1440)!,
      "dark",
    ),
  );

  test("a bot row and a task row being renamed show no '…', focused or hovered", async ({
    page,
  }) => {
    await openFixture(page, "scene=main&access=admin&bot=otto&task=agent:otto:disk-space", "dark");
    await settled(page);
    // The bot's name as a field: no "…" beside it, by focus or by hover.
    const otto = page.getByTestId("bot").filter({ has: page.getByText("Otto", { exact: true }) });
    await otto.locator(".bot-name").dblclick();
    const botField = page.getByRole("textbox", { name: "Rename Otto" });
    await expect(botField).toBeFocused();
    const ottoItem = page.locator(".bot-group").filter({ has: botField });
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

  test("a bot row's '…' is centred on its row, as a task row's is", async ({ page }) => {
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

  test("a task list longer than its block fades at its foot instead of cutting a row, and stops fading at its end", async ({
    page,
  }) => {
    await openFixture(page, OTTO, "dark");
    await page.getByRole("button", { name: "Back to bots" }).click();
    await settled(page);
    const scrolls = await block(page).evaluate(
      (element) => element.scrollHeight > element.clientHeight,
    );
    expect(scrolls).toBe(true);
    await expect(block(page)).toHaveAttribute("data-more-below", "");
    // Half a row at most: the last row shown is still read, only its lower edge trails off.
    expect(await block(page).evaluate((element) => getComputedStyle(element).maskImage)).toContain(
      "calc(100% - 20px)",
    );
    await block(page).evaluate((element) => element.scrollTo({ top: element.scrollHeight }));
    await expect(block(page)).not.toHaveAttribute("data-more-below");
    expect(await block(page).evaluate((element) => getComputedStyle(element).maskImage)).toBe(
      "none",
    );
  });
});

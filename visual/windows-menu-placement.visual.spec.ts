import { test, type Locator, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, showList, SIZES } from "./fixture.ts";

test.use(contextFor(SIZES.find((size) => size.name === "1440")!));

const rail = `scene=rail-write&${OTTO_DISK}&panel=closed`;
const bot = (page: Page) => page.getByTestId("bot").filter({ hasText: "Juniper" });
const botMenu = (page: Page) => page.getByRole("menu", { name: "Juniper" });

async function belowTitleRow(page: Page, menu: Locator) {
  await expect(menu).toBeVisible();
  const row = (await page.getByTestId("titlebar").boundingBox())!;
  const box = (await menu.boundingBox())!;
  expect(box.y).toBeGreaterThanOrEqual(row.y + row.height + 8);
  expect(box.y + box.height).toBeLessThanOrEqual(page.viewportSize()!.height - 8);
}

// The page sees the window's DIP size divided by zoom. At 200% the minimum window is one pane.
for (const { width, zoom, caption, fullScreen } of [
  { width: 900, zoom: 1, caption: "right", fullScreen: false },
  { width: 1200, zoom: 1.25, caption: "left", fullScreen: false },
  { width: 900, zoom: 1.25, caption: "right", fullScreen: false },
  { width: 900, zoom: 2, caption: "left", fullScreen: true },
]) {
  const where = fullScreen ? "in full screen" : `with captions on the ${caption}`;
  test(`#312: a bot's menu stays below the Windows title row at ${width} × 560 and ${zoom * 100}% ${where}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: width / zoom, height: 560 / zoom });
    await openFixture(
      page,
      `${rail}&host=windows&zoom=${zoom}&caption=${caption}&fullScreen=${fullScreen}`,
    );
    await showList(page);
    await bot(page).press("Shift+F10");
    const menu = botMenu(page);
    const first = menu.getByRole("menuitem", { name: "New task" });
    const last = menu.getByRole("menuitem").last();
    await expect(first).toBeFocused();
    await belowTitleRow(page, menu);
    await page.keyboard.press("End");
    await expect(last).toBeFocused();
    await expect(last).toBeInViewport({ ratio: 1 });
    if (zoom === 2) expect(await menu.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
    await page.keyboard.press("Home");
    await expect(first).toBeFocused();
    await expect(first).toBeInViewport({ ratio: 1 });
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await expect(bot(page)).toBeFocused();
  });
}

test("#312: a right-click under the left Windows captions opens a bot menu whose first action creates and selects a task", async ({
  page,
}) => {
  await page.setViewportSize({ width: 960, height: 448 });
  await openFixture(page, `${rail}&host=windows&zoom=1.25&caption=left`);
  await bot(page).click({ button: "right", position: { x: 16, y: 16 } });
  const menu = botMenu(page);
  await belowTitleRow(page, menu);
  const create = menu.getByRole("menuitem", { name: "New task" });
  await expect(create).toBeFocused();
  await create.click();
  await expect(menu).toHaveCount(0);
  await expect(page.getByTestId("composer-input")).toBeFocused();
  await expect(page.locator(".title-pill-task")).toHaveText("New task");
  await expect(
    page.getByRole("list", { name: "Juniper's tasks" }).getByTestId("task").first(),
  ).toHaveAttribute("aria-current", "true");
  const created = await page.evaluate(() =>
    (
      window as unknown as { clawtrateFixture: { sent: { type: string }[] } }
    ).clawtrateFixture.sent.filter((command) => command.type === "newTask"),
  );
  expect(created).toEqual([{ type: "newTask", botId: "clawtrate-main-bot", label: null }]);
});

test("#312: a task menu stays below the Windows captions at 200% and Enter pins the task", async ({
  page,
}) => {
  await page.setViewportSize({ width: 720, height: 280 });
  await openFixture(page, `${rail}&host=windows&zoom=2&caption=left`);
  const task = page.getByTestId("task").filter({ hasText: "Weekly backup check" });
  await task.press("Shift+F10");
  const menu = page.getByRole("menu", { name: "Weekly backup check" });
  await belowTitleRow(page, menu);
  await expect(menu.getByRole("menuitem", { name: "Rename" })).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await expect(menu.getByRole("menuitem", { name: "Pin", exact: true })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(menu).toHaveCount(0);
  await expect(task).toHaveAccessibleName(/^Weekly backup check, pinned/);
  await expect(task).toBeFocused();
});

test("#312: the Mac bot menu keeps its eight-pixel window margins at 125%", async ({ page }) => {
  await page.setViewportSize({ width: 960, height: 448 });
  await openFixture(page, `${rail}&host=mac&zoom=1.25`);
  await bot(page).press("Shift+F10");
  const menu = botMenu(page);
  await expect(menu.getByRole("menuitem", { name: "New task" })).toBeFocused();
  expect((await menu.boundingBox())!.y).toBe(8);
  await expect(menu).toHaveCSS("max-height", "432px");
  await page.keyboard.press("Escape");
  await expect(bot(page)).toBeFocused();
});

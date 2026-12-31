import { test, type Page } from "@playwright/test";
import { CHANGED_WHILE_CHOOSING } from "../packages/core/src/failure-words.ts";
import {
  contextFor,
  expect,
  moveTarget,
  NOW,
  openFixture,
  OTTO_DISK,
  pictureOnly,
  sentStamp,
  settle,
  SIZES,
} from "./fixture.ts";

const chat = `scene=main&${OTTO_DISK}&panel=closed&access=admin&widgets=`;
const card = (page: Page) => page.getByRole("region", { name: /^Widget: / });

for (const size of SIZES.filter((each) => each.phone || each.name === "1440"))
  for (const theme of ["dark", "light"] as const)
    test.describe(`Widgets ${size.name} ${theme}`, () => {
      test.use(contextFor(size, theme));

      for (const scene of ["chat", "needs", "old", "all", "buttons"])
        test(`#7457: Otto's widget, ${scene}`, async ({ page }) => {
          await openFixture(page, chat + scene, theme);
          await expect(card(page)).toBeVisible();
          await settle(page);
          await expect(page).toHaveScreenshot(`widgets-${scene}-${theme}-${size.name}.png`);
          if (scene === "all") {
            const locks = card(page).getByRole("figure", { name: "Lock Screen" });
            await expect(locks).toHaveCount(3);
            await expect(locks.last()).not.toBeInViewport();
            await locks.last().scrollIntoViewIfNeeded();
            await expect(locks.last()).toBeInViewport({ ratio: 1 });
            await pictureOnly(page).toHaveScreenshot(`widgets-lock-${theme}-${size.name}.png`);
          }
        });
    });

test.describe("Widgets in chat", () => {
  test.use(contextFor(SIZES[0]!));

  for (const commands of ["show", "hide"])
    test(`#7457: only the newest run shows the widget, commands ${commands}`, async ({ page }) => {
      await openFixture(page, chat + `updated&commands=${commands}`);
      await expect(card(page)).toHaveCount(1);
      const order = page.getByText("Your new best is 225 lb.", { exact: true }).or(card(page));
      await expect(order).toHaveCount(2);
      await expect(order.last()).toHaveAccessibleName("Widget: Squat");
    });

  test("#7457: an old card cannot remove a same-name replacement in another chat", async ({
    page,
  }) => {
    await openFixture(page, chat + "replaced");
    await expect(
      page.getByText("Here’s your best lift and how it’s changed over eight weeks.", {
        exact: true,
      }),
    ).toBeVisible();
    await expect(card(page)).toHaveCount(0);
  });

  test("#7457: removing a widget asks once and can be cancelled", async ({ page }) => {
    await openFixture(page, chat + "chat");
    const remove = card(page).getByRole("button", { name: "Remove" });
    const cancel = card(page).getByRole("button", { name: "Cancel" });
    await remove.press("Enter");
    await expect(card(page).getByText("Remove Squat?")).toBeVisible();
    await expect(cancel).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(remove).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(cancel).toHaveCount(0);
    await expect(remove).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(cancel).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(remove).toBeFocused();
    await remove.click();
    expect(await sentStamp(page, "removeWidget")).toBeNull();
    await remove.click();
    expect(await sentStamp(page, "removeWidget")).not.toBeNull();
    await expect(card(page)).toHaveCount(0);
  });

  test("#7457: a changed connection refuses removal on the widget", async ({ page }) => {
    await openFixture(page, chat + "chat");
    const remove = card(page).getByRole("button", { name: "Remove" });
    await remove.click();
    const stamp = await moveTarget(page);
    await remove.click();
    expect(await sentStamp(page, "removeWidget")).toEqual(stamp);
    await expect(card(page).getByRole("alert")).toHaveText(CHANGED_WHILE_CHOOSING);
  });

  test("#7457: a reader sees the widget without Remove", async ({ page }) => {
    await openFixture(page, chat.replace("access=admin", "access=read") + "chat");
    await expect(card(page)).toBeVisible();
    await expect(card(page).getByRole("button")).toHaveCount(0);
  });

  test("#7457: a visible timer ticks between minute updates", async ({ page }) => {
    await openFixture(page, chat + "timer");
    const timer = card(page).locator("time").first();
    await expect(timer).toHaveText("1:24:00");
    await page.clock.setFixedTime(NOW.getTime() + 1000);
    await expect(timer).toHaveText("1:23:59");
  });
});

// A bot or a chat quieted from its menu in the sidebar (#7234): the choices in the menu's place, the
// time "Until…" asks for, and the crossed bell that says until when. The fixture's host is a
// stand-in (`notify=`): no system notification is shown. Its clock stands at 5:40 PM.
import { test, type Page } from "@playwright/test";
import {
  contextFor,
  expect,
  openFixture,
  OTTO_DISK,
  picture,
  settle,
  showList,
  SIZES,
} from "./fixture.ts";
import { railOnEngine } from "./rail-engine.ts";

const rail = (page: Page) => page.getByRole("navigation", { name: "Bots" });
const bot = (page: Page, name: string) =>
  rail(page).getByTestId("bot").filter({ hasText: name }).first();
const choose = (page: Page, name: string) => page.getByRole("menuitem", { name }).click();

/** Opens a row's menu as every width can: by key. */
async function menuOf(page: Page, row: ReturnType<typeof bot>, name: string) {
  await row.focus();
  await page.keyboard.press("Shift+F10");
  await expect(page.getByRole("menu", { name })).toBeVisible();
}
/** The bots, with the fixture's notifications as `notify` has them. */
async function bots(page: Page, notify: string) {
  await openFixture(page, `scene=main&${OTTO_DISK}&sort=manual&notify=${notify}`, "dark");
  await showList(page);
}

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone"))
  test.describe(`quiet from the menu, dark ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("#7234: confirming Until with Return gives the bot its menu key back", async ({
      page,
    }) => {
      await bots(page, "on");
      const juniper = bot(page, "Juniper");
      await menuOf(page, juniper, "Juniper");
      await page.getByRole("menuitem", { name: "Notifications" }).press("Enter");
      await page.getByRole("menuitem", { name: "Until…" }).press("Enter");
      const dialog = page.getByRole("dialog", { name: "Turn off notifications for Juniper" });
      await expect(dialog.getByLabel("Until")).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(dialog).toHaveCount(0);
      await expect(juniper).toHaveAccessibleName(/notifications off until/);
      await expect(juniper).toBeFocused();
      await page.keyboard.press("Shift+F10");
      await expect(page.getByRole("menu", { name: "Juniper" })).toBeVisible();
    });

    test("#7234: a bot's menu turns its notifications off until a time, and on again", async ({
      page,
    }) => {
      await bots(page, "on");
      const juniper = bot(page, "Juniper");
      await menuOf(page, juniper, "Juniper");
      await picture(page.getByRole("menu"), `quiet-bot-menu-dark-${size.name}.png`);
      await choose(page, "Notifications");
      const choices = page.getByRole("menu", { name: "Notifications from Juniper" });
      await expect(choices.getByRole("menuitem", { name: "For an hour" })).toBeFocused();
      await picture(choices, `quiet-bot-choices-dark-${size.name}.png`);

      await choose(page, "Until…");
      const dialog = page.getByRole("dialog", { name: "Turn off notifications for Juniper" });
      const time = dialog.getByLabel("Until");
      await expect(time).toBeFocused();
      await expect(time).toHaveValue("19:00");
      await picture(dialog, `quiet-until-dark-${size.name}.png`);
      // Nothing is off until it is confirmed.
      await dialog.getByRole("button", { name: "Cancel" }).click();
      await expect(juniper).toBeFocused();
      await expect(juniper).not.toHaveAccessibleName(/notifications off/);

      await menuOf(page, juniper, "Juniper");
      await choose(page, "Notifications");
      await choose(page, "Until…");
      // Past already today, so it is tomorrow's.
      await time.fill("17:00");
      await expect(dialog).toContainText("Off until tomorrow, 5 PM");
      await dialog.getByRole("button", { name: "Turn off" }).click();
      await expect(juniper).toHaveAccessibleName(/, notifications off until tomorrow, 5 PM$/);
      await expect(juniper.locator(".bot-quiet")).toBeVisible();

      await menuOf(page, juniper, "Juniper");
      await choose(page, "Notifications");
      await choose(page, "Turn on now");
      await expect(juniper).toBeFocused();
      await expect(juniper).not.toHaveAccessibleName(/notifications off/);
      await expect(juniper.locator(".bot-quiet")).toHaveCount(0);
    });

    test("#7234: a chat's menu turns its own notifications off for an hour", async ({ page }) => {
      await openFixture(
        page,
        "scene=rail-synced&bot=otto&task=agent:otto:disk-space&notify=on",
        "dark",
      );
      await railOnEngine(page);
      await settle(page);
      await showList(page);
      await page
        .getByRole("button", { name: /^Show \d+ more$/ })
        .first()
        .click();
      const chat = rail(page)
        .getByTestId("task")
        .filter({ hasText: "Certificate renewal warning" })
        .first();
      const name = "Certificate renewal warning";
      await menuOf(page, chat, name);
      await picture(page.getByRole("menu"), `quiet-chat-menu-dark-${size.name}.png`);
      await choose(page, "Notifications");
      await choose(page, "For an hour");
      await expect(chat).toHaveAccessibleName(/, notifications off until 6:40 PM$/);
      await menuOf(page, chat, name);
      await choose(page, "Notifications");
      await picture(
        page.getByRole("menu", { name: `Notifications for ${name}` }),
        `quiet-chat-choices-dark-${size.name}.png`,
      );
    });

    test("#7234: quiet bots and chats have a crossed bell that says until when", async ({
      page,
    }) => {
      await bots(page, "paused");
      await expect(bot(page, "Juniper").locator(".bot-quiet")).toBeVisible();
      await expect(bot(page, "Juniper")).toHaveAttribute(
        "title",
        "Notifications off until tomorrow, 8 AM",
      );
      await picture(rail(page), `quiet-rows-dark-${size.name}.png`);
    });

    if (!size.phone)
      test("#7234: a pointer on a quiet chat reads until when", async ({ page }) => {
        await bots(page, "paused");
        await rail(page).getByTestId("task").filter({ hasText: "Disk almost full" }).hover();
        await expect(page.getByTestId("rail-tooltip")).toHaveText(
          /Notifications off until tomorrow, 8 AM$/,
        );
      });
  });

// Settings › App access on the engine's owner (#3635), in the fixture's stand-in accounts
// (apps/desktop/src/fixture/connections.ts): an account with its bots, all off; a bot allowed one
// ability; today's attempts; the ask before an ability is turned off, naming who loses access; an
// account disconnected elsewhere; an account waiting to be confirmed, which offers nothing; and an
// engine from before, which can't say whether each grant still works. Wide and at phone width,
// dark and light.

import { test, type Page } from "@playwright/test";
import {
  contextFor,
  expect,
  openFixture,
  OTTO_DISK,
  picture,
  settingsPage,
  SIZES,
} from "./fixture.ts";

async function appAccess(page: Page, scene: string, theme: "dark" | "light", choose = true) {
  await openFixture(
    page,
    `scene=main&${OTTO_DISK}&panel=closed&engine=on&connections=${scene}`,
    theme,
  );
  await page.keyboard.press("ControlOrMeta+,");
  await settingsPage(page).getByRole("button", { name: "Connections", exact: true }).click();
  const access = page.getByTestId("app-access");
  await expect(access).toBeVisible();
  if (choose) await access.getByRole("combobox", { name: "Bot" }).selectOption({ label: "Otto" });
  // Today's attempts are read once Today opens: until then its tab is named alone.
  await expect(access.getByRole("tab", { name: /^Today/ })).toBeVisible();
  return access;
}

for (const size of SIZES.filter((each) => each.name === "1440" || each.phone)) {
  for (const theme of ["dark", "light"] as const) {
    test.describe(`App access ${theme} ${size.name}`, () => {
      test.use({ ...contextFor(size, theme), reducedMotion: "reduce" });
      const name = (state: string) => `app-access-${state}-${theme}-${size.name}.png`;

      test("#3635: an account with its bots, all off, and one waiting to be confirmed", async ({
        page,
      }) => {
        const access = await appAccess(page, "on", theme);
        await expect(access.getByRole("switch")).toHaveCount(3);
        for (const each of await access.getByRole("switch").all())
          await expect(each).toHaveAttribute("aria-checked", "false");
        await expect(access.getByTestId("access-bot-line")).toHaveText("All access off");
        await picture(page, name("account"));
        await access
          .getByRole("combobox", { name: "Account" })
          .selectOption({ label: "club@example.com" });
        await expect(access.getByTestId("access-notice")).toContainText(
          "Waiting to confirm this account",
        );
        await expect(access.getByRole("switch")).toHaveCount(0);
        await picture(page, name("waiting"));
      });

      test("#3635: a bot allowed one ability, today's attempts, and the ask before turning it off", async ({
        page,
      }) => {
        const access = await appAccess(page, "granted", theme);
        const calendar = access.getByRole("switch", { name: "Read calendar", exact: true });
        await expect(calendar).toHaveAttribute("aria-checked", "true");
        await expect(access.getByTestId("access-bot-line")).toHaveText("1 allowed · Sending off");
        await picture(page, name("granted"));
        await access.getByRole("tab", { name: /^Today/ }).click();
        await expect(access.getByRole("tab", { name: "Today · 2" })).toBeVisible();
        const rows = access.getByTestId("access-today").getByRole("listitem");
        await expect(rows).toHaveCount(2);
        await expect(rows.first()).toContainText("Refused");
        await expect(rows.last()).toContainText("Allowed");
        await picture(page, name("today"));
        await access.getByRole("tab", { name: "Access" }).click();
        await calendar.click();
        const ask = access.getByTestId("access-confirm");
        await expect(ask.getByRole("heading")).toHaveText("Turn off Read calendar for Otto?");
        await expect(ask.getByRole("button", { name: "Cancel" })).toBeFocused();
        await picture(page, name("turn-off"));
        await ask.getByRole("button", { name: "Cancel" }).click();
        await expect(calendar).toHaveAttribute("aria-checked", "true");
        await expect(calendar).toBeFocused();
      });

      test("#3635: an Allow from before the bot's setup changed shows off and asks to be turned on again", async ({
        page,
      }) => {
        const access = await appAccess(page, "stale", theme);
        const calendar = access.getByRole("switch", { name: "Read calendar", exact: true });
        await expect(calendar).toHaveAttribute("aria-checked", "false");
        await expect(access.getByTestId("access-bot-line")).toHaveText("1 to turn on again");
        await expect(
          access.getByText("Turned off when Otto's setup changed. Turn it on to allow it again."),
        ).toBeVisible();
        await picture(page, name("renew"));
        await calendar.click();
        await expect(calendar).toHaveAttribute("aria-checked", "true");
        await expect(access.getByTestId("access-bot-line")).toHaveText("1 allowed · Sending off");
      });

      test("#3635: an account disconnected elsewhere offers nothing, and App access can't disconnect one", async ({
        page,
      }) => {
        const access = await appAccess(page, "disconnected", theme);
        await expect(access.getByTestId("access-notice")).toContainText("Account disconnected");
        await expect(access.getByRole("switch")).toHaveCount(0);
        await expect(access.getByRole("button", { name: /Disconnect/ })).toHaveCount(0);
        await picture(page, name("disconnected"));
      });

      test("#3881 review: from an engine from before, the account alone, with no switch, count, Remove or Disconnect", async ({
        page,
      }) => {
        const access = await appAccess(page, "older", theme, false);
        await expect(access.getByTestId("access-update")).toHaveText(
          "Update the engine to choose which bots can use this account.",
        );
        await expect(access.getByRole("combobox", { name: "Account" })).toBeVisible();
        // It says nothing of the account's state that the engine didn't.
        await expect(access.getByTestId("access-account-state")).toHaveCount(0);
        await expect(access.getByRole("combobox", { name: "Bot" })).toHaveCount(0);
        await expect(access.getByTestId("access-bot-line")).toHaveCount(0);
        await expect(access.getByRole("switch")).toHaveCount(0);
        await expect(access.getByRole("button", { name: /^Remove/ })).toHaveCount(0);
        await expect(access.getByRole("button", { name: /Disconnect/ })).toHaveCount(0);
        await picture(page, name("older"));
      });
    });
  }
}

test.describe("App access at phone width, with a long bot name", () => {
  test.use({ ...contextFor(SIZES.find((each) => each.phone)!), reducedMotion: "reduce" });

  test("#3689: the three permissions keep their places and are all in view, also in an account that offers only the calendar", async ({
    page,
  }) => {
    const access = await appAccess(page, "calendar", "dark", false);
    const bot = access.getByRole("combobox", { name: "Bot" });
    const account = access.getByRole("combobox", { name: "Account" });
    const switches = ["Read Gmail", "Save drafts", "Read calendar"].map((name) =>
      access.getByRole("switch", { name, exact: true }),
    );
    await bot.selectOption({ label: "The allotment society's newsletter helper" });
    /** What around the panel a person could scroll sideways, if anything. */
    const sideways = () =>
      access.evaluate((panel) => {
        for (let at: Element | null = panel; at; at = at.parentElement) {
          const scrolls = ["auto", "scroll"].includes(getComputedStyle(at).overflowX);
          if (scrolls && at.scrollWidth > at.clientWidth) return at.className || at.tagName;
        }
        return null;
      });
    /** Where each switch is; each in view across, one under the other, and nothing to scroll to. */
    const places = async () => {
      const at = await Promise.all(switches.map((each) => each.boundingBox()));
      for (const box of at) {
        expect(box!.x).toBeGreaterThanOrEqual(0);
        expect(box!.x + box!.width).toBeLessThanOrEqual(page.viewportSize()!.width);
      }
      expect(at.map((box) => box!.y)).toEqual(at.map((box) => box!.y).sort((a, b) => a - b));
      expect(await sideways()).toBeNull();
      return at.map((box) => Math.round(box!.x));
    };
    const before = await places();
    for (const each of switches) await expect(each).toBeEnabled();

    await account.selectOption({ label: "club@example.com" });
    await expect(switches[0]!).toBeDisabled();
    await expect(switches[1]!).toBeDisabled();
    await expect(switches[2]!).toBeEnabled();
    await expect(access.getByText("Connected without this permission.")).toHaveCount(2);
    expect(await places()).toEqual(before);

    // By the keyboard, the one that can be turned on.
    await switches[2]!.focus();
    await page.keyboard.press("Space");
    await expect(switches[2]!).toHaveAttribute("aria-checked", "true");
  });
});

test("#3635: a refused change says why and leaves the switch as it was", async ({ page }) => {
  const access = await appAccess(page, "failing", "dark");
  const gmail = access.getByRole("switch", { name: "Read Gmail", exact: true });
  await gmail.click();
  await expect(access.getByRole("alert")).toHaveText("The bot or account has changed.");
  await expect(gmail).toHaveAttribute("aria-checked", "false");
});

test("#3635: someone who isn't the owner has no accounts, so Settings offers no App access", async ({
  page,
}) => {
  await openFixture(page, `scene=main&${OTTO_DISK}&panel=closed&engine=on&access=admin`);
  await page.keyboard.press("ControlOrMeta+,");
  const settings = settingsPage(page);
  await expect(settings.getByRole("button", { name: "Appearance", exact: true })).toBeVisible();
  await expect(settings.getByRole("button", { name: "Connections", exact: true })).toHaveCount(0);
});

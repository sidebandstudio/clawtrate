// Settings' frame on the engine, where every page it lists has something in it: the list with its
// search and four headed groups beside a page, and the page's title row. Wide, dark and light, and
// at phone width, where the list stands alone.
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
import type { Fixture } from "./link-chips-helpers.ts";

const WIDE = { ...SIZES.find((size) => size.name === "1440")!, height: 1300 };
const PHONE = SIZES.find((size) => size.name === "phone")!;
const ENGINE = `scene=main&${OTTO_DISK}&access=admin&panel=closed&engine=on&connections=granted&notify=on&speech=words&speechchoice=off`;

const GROUPS = [
  ["Preferences", ["General", "Appearance", "Notifications", "Voice"]],
  ["Bots", ["Providers", "Usage"]],
  ["Access", ["Connections", "Computer use", "Allowed without asking"]],
  ["System", ["Computers", "Updates", "Advanced"]],
] as const;

async function open(page: Page, theme: "dark" | "light") {
  await openFixture(page, ENGINE, theme);
  // The bots may be let use the Mac they live on.
  await page.evaluate(() => {
    const { clawtrateFixture: fixture } = window as unknown as { clawtrateFixture: Fixture };
    fixture.setState((state) => ({
      ...state,
      bots: state.bots.map((bot) => ({ ...bot, canUseMac: bot.id === "otto" })),
    }));
  });
  await page.keyboard.press("ControlOrMeta+,");
  const settings = settingsPage(page);
  await expect(settings.first()).toBeVisible();
  return settings;
}

for (const [size, theme] of [
  [WIDE, "dark"],
  [WIDE, "light"],
  [PHONE, "dark"],
  [PHONE, "light"],
] as const) {
  test.describe(`settings frame ${size.name} ${theme}`, () => {
    test.use(contextFor(size, theme));

    test("#4654: the list is four named groups in order, Updates described by its version, and each page opens on its title", async ({
      page,
    }) => {
      const settings = await open(page, theme);
      const list = page.getByRole("navigation", { name: "Settings" });
      if (size.phone) await picture(page, `settings-frame-list-${theme}-${size.name}.png`);
      // One search field: the rail's own waits until Settings closes.
      await expect(page.locator(".rail").getByRole("button", { name: /^Search/ })).toHaveText([
        /^Search settings/,
      ]);
      await expect(list.getByRole("group")).toHaveCount(GROUPS.length);
      for (const [at, [group, names]] of GROUPS.entries()) {
        const shown = list.getByRole("group").nth(at);
        await expect(shown).toHaveAccessibleName(group);
        await expect(shown.locator(".b-nav-item > span:first-of-type")).toHaveText([...names]);
      }
      await expect(
        list.getByRole("button", { name: "Updates", exact: true }),
      ).toHaveAccessibleDescription("Version 0.1.0");
      for (const name of GROUPS.flatMap(([, names]) => [...names])) {
        await list.getByRole("button", { name, exact: true }).click();
        const title = settings.locator("#b-section-title");
        await expect(title).toHaveText(name);
        await expect(title).toHaveCSS("font-size", size.phone ? "24px" : "28px");
        if (["General", "Notifications", "Voice", "Providers", "Computers"].includes(name))
          await picture(page, `settings-frame-${name.toLowerCase()}-${theme}-${size.name}.png`);
        if (size.phone) await page.getByRole("button", { name: "Back to settings" }).click();
      }
    });
  });
}

test.describe("settings frame, from the keyboard", () => {
  test.use(contextFor(WIDE, "dark"));

  test("#4654: Search settings opens search, and quiet hours opens Notifications at its switch, or its title with notifications off", async ({
    page,
  }) => {
    const settings = await open(page, "dark");
    const find = async (words: string, section: string) => {
      await page.getByRole("button", { name: "Search settings" }).click();
      await page.keyboard.type(words);
      await page.getByRole("option", { name: new RegExp(`^Setting ${section}`) }).click();
      await expect(settings.locator("#b-section-title")).toHaveText(section);
    };
    await find("quiet hours", "Notifications");
    await expect(settings.getByTestId("quiet-hours-switch")).toBeFocused();
    await settings.getByRole("switch", { name: "Notifications on this Mac" }).click();
    await expect(settings.getByTestId("quiet-hours-switch")).toBeDisabled();
    await find("quiet hours", "Notifications");
    await expect(settings.locator("#b-section-title")).toBeFocused();
    await find("dictate", "Voice");
    await expect(settings.getByTestId("dictate-switch")).toBeFocused();
    await find("mac access", "Computer use");
    await find("your phone", "Computers");
    await expect(settings.getByTestId("settings-your-phone")).toBeFocused();
  });
});

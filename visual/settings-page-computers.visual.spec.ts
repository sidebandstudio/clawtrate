// Settings › Computers on this Mac's engine (#4657): where the bots live, with each computer's way
// in, bots and state, what is paired with the computer in use, and Add a computer beside the title.
// Every name is the fixture's own: its engine has one phone paired, unless a test says none is.

import { test, type Page } from "@playwright/test";
import {
  contextFor,
  expect,
  openFixture,
  OTTO_DISK,
  picture,
  settingsPage,
  SIZES,
  type Theme,
} from "./fixture.ts";

async function computers(page: Page, theme: Theme, paired = true) {
  await openFixture(page, `scene=main&${OTTO_DISK}&access=admin&panel=closed&wifi=on`, theme);
  if (!paired)
    await page.evaluate(() => {
      type Command = { type: string };
      const fixture = (
        window as unknown as {
          clawtrateFixture: { invoke(command: Command): Promise<unknown> };
        }
      ).clawtrateFixture;
      const invoke = fixture.invoke.bind(fixture);
      fixture.invoke = async (command) =>
        command.type === "pairedDevices"
          ? {
              kind: "listed",
              stamp: { gatewayId: "fixture-engine", target: 0, hello: 1, list: 1 },
              devices: [],
              self: null,
            }
          : invoke(command);
    });
  await page.keyboard.press("ControlOrMeta+,");
  const settings = settingsPage(page);
  await settings.getByRole("button", { name: "Computers", exact: true }).click();
  await expect(settings.getByTestId("machines")).toBeVisible();
  return settings;
}

for (const size of SIZES.filter((each) => each.name === "1440" || each.phone)) {
  for (const theme of size.phone ? (["dark"] as const) : (["dark", "light"] as const)) {
    test.describe(`Settings › Computers ${theme} ${size.name}`, () => {
      test.use({ ...contextFor(size, theme), reducedMotion: "reduce" });
      const name = (state: string) => `settings-page-computers-${state}-${theme}-${size.name}.png`;

      test("#4657: groups where the bots live and what is paired with this Mac, with Add computer by the title", async ({
        page,
      }) => {
        const settings = await computers(page, theme);
        const live = settings.getByRole("group", { name: "Where your bots live" });
        await expect(live.locator('[data-machine="here"]')).toContainText("This device · ");
        // Its state is one line at the row's end, however many bots the row names.
        const state = live.locator('[data-machine="here"]').getByText("Running", { exact: true });
        const lines = await state.evaluate((each) => {
          const word = document.createRange();
          word.selectNodeContents(each.lastChild!);
          return word.getClientRects().length;
        });
        expect(lines).toBe(1);
        const paired = settings.getByRole("group", { name: "Paired with this Mac" });
        await expect(paired.getByTestId("settings-your-phone")).toContainText(
          "Phones and other appsiPhonePaired",
        );
        await expect(
          page.locator(".sp-title-row").getByRole("button", { name: "Add computer" }),
        ).toBeVisible();
        await picture(page, name("list"));
      });

      test("#4657: what is paired opens this Mac's page, where each is listed, and makes no code", async ({
        page,
      }) => {
        const settings = await computers(page, theme);
        await settings.getByTestId("settings-your-phone").click();
        await expect(settings.getByTestId("machine-page")).toBeVisible();
        await expect(page.getByTestId("this-mac-phone-sheet")).toHaveCount(0);
      });

      test("#4657: with nothing paired, Your iPhone on the list opens this Mac's code sheet in one step", async ({
        page,
      }) => {
        const settings = await computers(page, theme, false);
        await expect(settings.getByRole("group", { name: "Paired with this Mac" })).toHaveCount(0);
        await expect(settings.getByTestId("settings-your-phone")).toContainText(
          "Your iPhoneConnect a phone to this Mac",
        );
        await picture(page, name("unpaired"));
        await settings.getByTestId("settings-your-phone").click();
        const shown = page.getByTestId("this-mac-phone-sheet");
        await expect(shown.getByRole("heading", { name: "Connect a phone" })).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(shown).toBeHidden();
        await expect(settings.getByTestId("machine-page")).toBeVisible();
      });
    });
  }
}

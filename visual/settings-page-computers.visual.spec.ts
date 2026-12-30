// Settings › Computers on this Mac's engine (#4657): where the bots live, with each computer's way
// in, bots and state, what is paired with the computer in use, and Add a computer beside the title.
// Every name is the fixture's own: its engine has one phone paired, unless a test says none is.

import { test, type Page } from "@playwright/test";
import type { BotHome, ClawtrateState } from "../packages/core/src/index.ts";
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

/** Two computers added with a setup code: studio showed another key than its own, mac-mini none. */
async function withoutTheirKey(page: Page) {
  await page.evaluate(() => {
    const { clawtrateFixture: fixture } = window as unknown as {
      clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
    };
    fixture.setState((state) => {
      const { gatewayId } = state.connection;
      const { bots, tasksByBot } = state;
      const away = (name: string, keyFound: "other" | "none"): BotHome => ({
        id: `home-${name}`,
        name,
        kind: "code",
        current: false,
        connected: false,
        gatewayId: `${name}-engine`,
        bots: [],
        tasksByBot: {},
        keyFound,
      });
      return {
        ...state,
        botHomeId: "home-here",
        botHomes: [
          {
            ...{ id: "home-here", name: "This Mac", kind: "here", current: true, connected: true },
            ...{ gatewayId, bots, tasksByBot },
          },
          away("studio", "other"),
          away("mac-mini", "none"),
        ],
      };
    });
  });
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
          "Phones and other computersiPhonePaired",
        );
        await expect(
          page.locator(".sp-title-row").getByRole("button", { name: "Add computer" }),
        ).toBeVisible();
        await picture(page, name("list"));
      });

      test("#5505: a computer lists each bot with its own program, subscription and model when known", async ({
        page,
      }) => {
        const settings = await computers(page, theme);
        await page.evaluate(() => {
          const { clawtrateFixture } = window as unknown as {
            clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
          };
          clawtrateFixture.setState((state) => ({
            ...state,
            bots: state.bots.map((bot) => ({
              ...bot,
              model: bot.id === "otto" ? "gpt-5.5" : null,
            })),
            accounts: {
              ...state.accounts,
              readOn: state.discovery.botsRead!,
              accounts: [
                {
                  ...state.accounts.accounts[0]!,
                  id: "codex:work",
                  provider: "codex",
                  label: "Work",
                },
              ],
              bindings: [
                {
                  ...state.accounts.bindings[0]!,
                  botId: "otto",
                  provider: "codex",
                  account: "codex:work",
                },
              ],
            },
          }));
        });
        await settings.locator('[data-machine="here"] .mh-open').click();
        const rows = settings.getByRole("list", { name: "Bots" }).getByRole("listitem");
        await expect(rows).toHaveCount(6);
        await expect(rows.filter({ hasText: "Otto" })).toContainText("Codex · Work · gpt-5.5");
        await expect(rows.filter({ hasText: "Pip" })).toHaveText("Pip");
        await picture(page, name("bots"));
      });

      test("#4657: what is paired opens this Mac's page, where each is listed, and makes no code", async ({
        page,
      }) => {
        const settings = await computers(page, theme);
        await settings.getByTestId("settings-your-phone").click();
        await expect(settings.getByTestId("machine-page")).toBeVisible();
        await expect(page.getByTestId("this-mac-phone-sheet")).toHaveCount(0);
      });

      test("#4551: a computer that didn't show its key says so on its row, and its page says what to do", async ({
        page,
      }) => {
        const settings = await computers(page, theme);
        await withoutTheirKey(page);
        const live = settings.getByRole("group", { name: "Where your bots live" });
        await expect(live).toContainText("Key changed");
        await expect(live).toContainText("No key");
        await expect(live.getByRole("button", { name: /^Retry/ })).toHaveCount(0);
        await picture(page, name("key-list"));
        await live.locator(".mh-open", { hasText: "studio" }).click();
        const away = settings.getByTestId("machine-away");
        await expect(away).toContainText("studio shows a new key");
        await expect(away.getByRole("button", { name: "Paste a setup code" })).toBeVisible();
        await picture(page, name("key-changed"));
        await settings.getByRole("button", { name: "Back to Computers" }).click();
        await live.locator(".mh-open", { hasText: "mac-mini" }).click();
        await expect(away).toContainText("mac-mini has no key to show");
        const command = away.getByText("clawtrate-engine pair --new-key");
        await expect(command).toBeHidden();
        await picture(page, name("key-none"));
        await away.getByText("Other ways", { exact: true }).click();
        await expect(command).toBeVisible();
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
        await expect(
          shown.getByRole("heading", { name: "Connect a phone", exact: true }),
        ).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(shown).toBeHidden();
        await expect(settings.getByTestId("machine-page")).toBeVisible();
      });
    });
  }
}

// Settings › Computer use on the engine (#4657): the bots that may use this Mac, each with the switch
// its own settings have, what macOS has given Clawtrate, and how a session is watched, taken over or
// stopped. The bots' access and macOS's answers are made up: the fixture's stand-in answers for
// macOS, and nothing here reads or asks for a real permission.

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
import type { Fixture } from "./link-chips-helpers.ts";

/**
 * The page with Otto allowed this Mac and the other bots not. The fixture turns a switch as the
 * engine does, and keeps what it was sent in `window.sent`.
 */
async function computerUse(page: Page, theme: Theme, query = "") {
  await openFixture(page, `scene=main&${OTTO_DISK}&panel=closed&engine=on${query}`, theme);
  await page.evaluate(() => {
    type Command = { type: string; botId?: string; on?: boolean };
    const shown = window as unknown as {
      clawtrateFixture: Fixture & { invoke(command: Command): Promise<unknown> };
      sent: Command[];
    };
    const fixture = shown.clawtrateFixture;
    fixture.setState((state) => ({
      ...state,
      connection: { ...state.connection, scopes: ["read", "operate", "manage", "owner"] },
      bots: state.bots.map((bot) => ({ ...bot, canUseMac: bot.id === "otto" })),
    }));
    shown.sent = [];
    const invoke = fixture.invoke.bind(fixture);
    fixture.invoke = async (command) => {
      if (command.type !== "setBotComputer") return invoke(command);
      shown.sent.push(command);
      fixture.setState((state) => ({
        ...state,
        bots: state.bots.map((bot) =>
          bot.id === command.botId ? { ...bot, canUseMac: command.on === true } : bot,
        ),
      }));
    };
  });
  await page.keyboard.press("ControlOrMeta+,");
  await settingsPage(page).getByRole("button", { name: "Computer use" }).click();
  const section = page.getByTestId("computer-use");
  await expect(section).toBeVisible();
  return section;
}

for (const size of SIZES.filter((each) => each.name === "1440" || each.phone)) {
  for (const theme of size.phone ? (["dark"] as const) : (["dark", "light"] as const)) {
    test.describe(`Settings › Computer use ${theme} ${size.name}`, () => {
      test.use({ ...contextFor(size, theme), reducedMotion: "reduce" });
      const name = (state: string) =>
        `settings-page-computer-use-${state}-${theme}-${size.name}.png`;

      test("#4657: lists each bot of this Mac with its switch, and how a session is watched or stopped", async ({
        page,
      }) => {
        const section = await computerUse(page, theme);
        await expect(section.getByRole("heading", { name: "Let bots use this Mac" })).toBeVisible();
        await expect(
          section
            .getByRole("group", { name: "Bots on this Mac" })
            .getByRole("switch", { name: "Otto" }),
        ).toHaveAttribute("aria-checked", "true");
        // Only Otto's is on: the others' are drawn off, each in the bots' own group.
        await expect(
          section
            .getByRole("group", { name: "Bots on this Mac" })
            .locator('[role="switch"][aria-checked="true"]'),
        ).toHaveCount(1);
        await expect(section.getByTestId("computer-use-session")).toContainText(
          "Watch, take over or stop",
        );
        await expect(section.getByRole("link", { name: "How it works" })).toHaveAttribute(
          "href",
          "https://clawtrate.dev/docs/#watch-a-bot-s-computer",
        );
        await picture(page, name("bots"));
      });

      test("#4657: shows which Mac permissions are on, and a press opens only that one's page", async ({
        page,
      }) => {
        const section = await computerUse(page, theme, "&mac-permissions=recording");
        const group = section.getByRole("group", { name: "Mac permissions" });
        await expect(group.getByRole("button", { name: /^Screen Recording/u })).toContainText("On");
        await expect(group.getByRole("button", { name: /^Accessibility/u })).toContainText("Off");
        const opened = () =>
          page.evaluate(
            () => (window as unknown as { clawtratePanesOpened: string[] }).clawtratePanesOpened,
          );
        expect(await opened()).toEqual([]);
        // The page's lower half, down to its last row.
        await section.getByTestId("computer-use-session").scrollIntoViewIfNeeded();
        await picture(page, name("permissions"));
        await group.getByRole("button", { name: /^Accessibility/u }).click();
        expect(await opened()).toEqual(["accessibility"]);
      });

      test("#4657: a bot's switch here turns its Mac access on, as its own settings do", async ({
        page,
      }) => {
        const section = await computerUse(page, theme);
        const pip = section
          .getByRole("group", { name: "Bots on this Mac" })
          .getByRole("switch", { name: "Pip" });
        await expect(pip).toHaveAttribute("aria-checked", "false");
        await pip.click();
        await expect(pip).toHaveAttribute("aria-checked", "true");
        expect(
          await page.evaluate(() =>
            (
              window as unknown as { sent: { type: string; botId: string; on: boolean }[] }
            ).sent.map((each) => [each.type, each.botId, each.on]),
          ),
        ).toEqual([["setBotComputer", "pip", true]]);
      });
    });
  }
}

// Settings › Connections by bot (#4249), in the fixture's stand-in accounts
// (apps/desktop/src/fixture/connections.ts): the choice above the list, a row for each bot with
// what it can use, and a bot's page with a card for each account. Wide and at phone width, dark
// and light.

import { test, type Page } from "@playwright/test";
import type { BridgeCommand, ClawtrateState } from "../packages/core/src/index.ts";
import {
  contextFor,
  expect,
  openFixture,
  OTTO_DISK,
  picture,
  settingsPage,
  SIZES,
} from "./fixture.ts";

const title = (page: Page) => page.locator("#b-section-title");
const choice = (page: Page, name: string) =>
  page.getByRole("radiogroup", { name: "Show connections" }).getByRole("radio", { name });

/** Settings › Connections open on its list by bot, in the scene's accounts. */
async function byBot(page: Page, scene: string, theme: "dark" | "light" = "dark", more = "") {
  await openFixture(
    page,
    `scene=main&${OTTO_DISK}&panel=closed&engine=on&connections=${scene}${more}`,
    theme,
  );
  await page.keyboard.press("ControlOrMeta+,");
  await settingsPage(page).getByRole("button", { name: "Connections", exact: true }).click();
  await choice(page, "By bot").click();
  const list = page.getByTestId("connections-by-bot");
  await expect(list).toBeVisible();
  return list;
}

const row = (page: Page, bot: string) =>
  page.getByTestId("connections-by-bot").getByRole("button", { name: new RegExp(`^${bot}`) });

/** A bot's page, opened from its row, with the keyboard on its title. */
async function bot(page: Page, name: string) {
  await row(page, name).click();
  const shown = page.getByTestId("connections-bot");
  await expect(shown).toBeVisible();
  await expect(title(page)).toHaveText(name);
  await expect(title(page)).toBeFocused();
  return shown;
}

const card = (page: Page, address: string) =>
  page.getByTestId("connections-bot").getByRole("group", { name: new RegExp(address) });

for (const size of SIZES.filter((each) => each.name === "1440" || each.phone)) {
  for (const theme of ["dark", "light"] as const) {
    test.describe(`Connections by bot ${theme} ${size.name}`, () => {
      test.use({ ...contextFor(size, theme), reducedMotion: "reduce" });
      const name = (state: string) => `connections-by-bot-${state}-${theme}-${size.name}.png`;

      test("#5506: By bot shows that access is loading until the engine reports it", async ({
        page,
      }) => {
        await byBot(page, "mixed", theme, "&google=mail,calendar");
        await page.evaluate(() => {
          const host = window as unknown as Host;
          host.clawtrateFixture.setState(({ connections, ...rest }) => {
            host.was = connections;
            return rest;
          });
        });
        await expect(row(page, "Pip")).toHaveAccessibleDescription("Loading access…");
        await expect(row(page, "Quartermaster")).toHaveAccessibleDescription("Loading access…");
        await page.evaluate(() => {
          const { clawtrateFixture, was } = window as unknown as Host;
          clawtrateFixture.setState((state) => ({ ...state, connections: was! }));
        });
        await expect(row(page, "Pip")).toContainText("Gmail and Calendar");
        await expect(row(page, "Quartermaster")).toContainText("No access");
      });

      test("#5506: By bot stops showing access as loading when the engine refuses the connection", async ({
        page,
      }) => {
        await byBot(page, "mixed", theme, "&google=mail,calendar");
        await page.evaluate(() => {
          const { clawtrateFixture } = window as unknown as Host;
          clawtrateFixture.setState(({ connections: _accounts, ...state }) => ({
            ...state,
            connection: {
              ...state.connection,
              status: "error",
              retryAt: null,
              error: {
                code: "AUTH_TOKEN_MISMATCH",
                message: "The engine did not take this app's key.",
                hint: null,
              },
            },
          }));
        });
        await expect(row(page, "Pip")).toHaveText("Pip");
      });

      test("#4249: each bot's row says what it can use, and opens a card for each account", async ({
        page,
      }) => {
        await byBot(page, "mixed", theme);
        await expect(row(page, "Pip")).toContainText("Gmail and Calendar");
        await expect(row(page, "Otto")).toContainText("Calendar");
        await expect(row(page, "Marlow")).toContainText("Turned off when its setup changed");
        await expect(row(page, "Quartermaster")).toContainText("No access");
        await picture(page, name("list"));

        const shown = await bot(page, "Pip");
        await expect(shown.getByRole("group")).toHaveCount(2);
        const desk = card(page, "desk@example.com");
        await expect(desk.getByRole("switch", { name: "Read Gmail" })).toBeChecked();
        await expect(desk.getByRole("switch", { name: "Read calendar" })).not.toBeChecked();
        await expect(desk.getByRole("button", { name: "Remove Pip's access" })).toBeVisible();
        const club = card(page, "club@example.com");
        await expect(club.getByRole("switch", { name: "Read calendar" })).toBeChecked();
        await expect(club.getByRole("switch", { name: "Read Gmail" })).toHaveCount(0);
        await picture(page, name("bot"));
        // The account's words, each ability's and the line between two start at one left edge,
        // which the record of a screen's words can't say.
        for (const [each, abilities] of [
          [desk, 4],
          [club, 1],
        ] as const) {
          const words = await each.locator(".sp-words").all();
          expect(words).toHaveLength(1 + abilities);
          const edge = (await words[0]!.boundingBox())!.x;
          for (const one of words)
            expect(Math.abs((await one.boundingBox())!.x - edge)).toBeLessThan(0.5);
          const lines = await each
            .locator(".cx-bot-rows > * + *")
            .evaluateAll((rows) =>
              rows.map(
                (one) =>
                  one.getBoundingClientRect().left +
                  parseFloat(getComputedStyle(one, "::before").left),
              ),
            );
          expect(lines).toHaveLength(abilities - 1);
          for (const line of lines) expect(Math.abs(line - edge)).toBeLessThan(0.5);
        }

        // Under the accounts, all of it at once: the question names each account.
        await shown.getByRole("button", { name: "Remove all of Pip's access" }).click();
        const ask = page.getByTestId("confirm");
        await expect(ask.getByRole("heading")).toHaveText("Remove all of Pip's access?");
        await expect(ask).toContainText(
          "Pip will lose access to desk@example.com and club@example.com. Other bots keep their access.",
        );
        await expect(ask.getByRole("button", { name: "Cancel" })).toBeFocused();
        await picture(page, name("remove-all"));
      });

      test("#8823: while a bot's settings file can't be opened, Connections says that its access is paused, and why", async ({
        page,
      }) => {
        await byBot(page, "paused", theme);
        await expect(row(page, "Pip")).toContainText("Access paused");
        await expect(row(page, "Otto")).toContainText("Calendar");
        await picture(page, name("paused-list"));
        const shown = await bot(page, "Pip");
        // Said once for all of its accounts, and its choices stand as they were set.
        const why = page.getByTestId("access-paused");
        await expect(why).toHaveText(
          "Pip's access is paused because Clawtrate couldn't open its settings file. Close any program using the file. Clawtrate looks again the next time Pip runs.",
        );
        const gmail = card(page, "desk@example.com").getByRole("switch", { name: "Read Gmail" });
        await expect(gmail).toBeChecked();
        await expect(gmail).toHaveAccessibleDescription(/Pip's access is paused because/);
        await expect(
          shown.getByRole("button", { name: "Remove all of Pip's access" }),
        ).toBeVisible();
        await picture(page, name("paused-bot"));

        // The account's page says it on that bot's tab alone, and its row for whom it is.
        await page.keyboard.press("Escape");
        await choice(page, "By app").click();
        const desk = page
          .getByTestId("connections")
          .getByRole("button")
          .filter({ hasText: "desk@" });
        await expect(desk).toContainText("Access paused for Pip");
        // Read out, a paused bot isn't also one that has access.
        await expect(desk).toHaveAccessibleName(/Access paused for Pip/);
        await expect(desk).toHaveAccessibleName(/Otto has access/);
        await expect(desk).not.toHaveAccessibleName(/Pip (and|has|have)/);
        await desk.click();
        await page.getByRole("tab", { name: "Pip", exact: true }).click();
        await expect(why).toBeVisible();
        await picture(page, name("paused-account"));
        await page.getByRole("tab", { name: "Otto", exact: true }).click();
        await expect(why).toHaveCount(0);
        await page.getByRole("tab", { name: "Pip", exact: true }).click();
        await expect(why).toBeVisible();

        // It goes by itself once the access is back.
        await page.evaluate(() =>
          (window as unknown as Host).clawtrateFixture.setState((state) => ({
            ...state,
            connections: {
              ...state.connections!,
              accounts: state.connections!.accounts.map((each) => ({
                ...each,
                bots: each.bots.map(({ paused: _, ...access }) => access),
              })),
            },
          })),
        );
        await expect(why).toHaveCount(0);
        await expect(page.getByRole("switch", { name: "Read Gmail" })).toBeChecked();
      });

      test("#4249: an account that needs something says so on the bot's page, with no switch", async ({
        page,
      }) => {
        await byBot(page, "reconnect", theme);
        // Its access went with the account's sign-in.
        await expect(row(page, "Pip")).toContainText("No access");
        const shown = await bot(page, "Pip");
        await expect(card(page, "desk@example.com").getByTestId("access-notice")).toContainText(
          "This account needs to sign in again",
        );
        await expect(card(page, "club@example.com").getByTestId("access-notice")).toContainText(
          "Waiting to confirm this account",
        );
        await expect(shown.getByRole("switch")).toHaveCount(0);
        await picture(page, name("needs"));
      });
    });
  }
}

test("#4249: the arrow keys change the choice, and it is kept while Settings is open", async ({
  page,
}) => {
  await byBot(page, "mixed");
  await choice(page, "By bot").focus();
  await page.keyboard.press("ArrowLeft");
  await expect(choice(page, "By app")).toBeFocused();
  await expect(page.getByTestId("connections")).toBeVisible();
  await page.keyboard.press("ArrowRight");
  await expect(choice(page, "By bot")).toBeFocused();
  await expect(page.getByTestId("connections-by-bot")).toBeVisible();

  // Another section and back.
  const settings = settingsPage(page);
  await settings.getByRole("button", { name: "Appearance", exact: true }).click();
  await settings.getByRole("button", { name: "Connections", exact: true }).click();
  await expect(choice(page, "By bot")).toBeChecked();

  // A bot's page and back, with the keyboard on the row that opened it.
  await bot(page, "Otto");
  await page.keyboard.press("Escape");
  await expect(title(page)).toHaveText("Connections");
  await expect(row(page, "Otto")).toBeFocused();
});

test("#4249: a switch on the bot's page and the one on the account's page are the same", async ({
  page,
}) => {
  const name = "Quartermaster of the Family Calendar and Errands";
  await byBot(page, "mixed");
  await bot(page, name);
  const desk = card(page, "desk@example.com");
  const club = card(page, "club@example.com");
  await expect(
    desk.getByText(`Everything here starts off. Choose only what ${name} needs.`),
  ).toBeVisible();
  await desk.getByRole("switch", { name: "Read calendar" }).click();
  await expect(desk.getByRole("switch", { name: "Read calendar" })).toBeChecked();
  // On that account alone.
  await expect(club.getByRole("switch", { name: "Read calendar" })).not.toBeChecked();

  await page.keyboard.press("Escape");
  await expect(row(page, name)).not.toContainText("No access");
  await choice(page, "By app").click();
  await page
    .getByTestId("connections")
    .getByRole("button", { name: "Google" })
    .filter({ hasText: "desk@example.com" })
    .click();
  await page.getByRole("tab", { name, exact: true }).click();
  await expect(page.getByRole("switch", { name: "Read calendar" })).toBeChecked();
});

test("#6358: on a bot's page each control and result names its account", async ({ page }) => {
  await byBot(page, "mixed");
  const shown = await bot(page, "Pip");
  const calendar = (address: string) =>
    shown.getByRole("switch", { name: `Read calendar, Pip, ${address}`, exact: true });
  await expect(calendar("club@example.com")).toBeChecked();
  await expect(calendar("desk@example.com")).not.toBeChecked();
  await calendar("desk@example.com").click();
  await expect(page.getByTestId("b-announcer")).toHaveText(
    "Read calendar allowed for Pip on desk@example.com.",
  );
  await expect(calendar("desk@example.com")).toBeChecked();
  await calendar("club@example.com").click();
  await expect(page.getByTestId("b-announcer")).toHaveText(
    "Read calendar off for Pip on club@example.com.",
  );
  await expect(calendar("desk@example.com")).toBeChecked();
  await expect(
    shown.getByRole("button", { name: "Remove Pip's access, desk@example.com", exact: true }),
  ).toBeVisible();
});

test("#6358: a bot's page opens the account that needs its sign-in again, and Back lands on that account", async ({
  page,
}) => {
  await byBot(page, "reconnect", "dark", "&google=mail,calendar");
  await bot(page, "Otto");
  const desk = card(page, "desk@example.com");
  const open = desk.getByRole("button", { name: "Google, desk@example.com", exact: true });
  await expect(open).toHaveAccessibleDescription("");
  await expect(card(page, "club@example.com").getByRole("button", { name: /^Google/ })).toHaveCount(
    0,
  );
  await open.focus();
  await page.keyboard.press("Enter");
  const shown = page.getByTestId("connections-account");
  await expect(title(page)).toHaveText("Google");
  await expect(title(page)).toBeFocused();
  await expect(shown.getByTestId("access-address")).toHaveText("desk@example.com");
  await expect(shown.getByRole("button", { name: "Sign in again" })).toBeVisible();
  // Nothing was signed in by opening it.
  expect(
    await page.evaluate(() =>
      (
        window as unknown as { clawtrateFixture: { sent: BridgeCommand[] } }
      ).clawtrateFixture.sent.filter(({ type }) => type === "googleSignIn"),
    ),
  ).toEqual([]);
  await page.getByRole("button", { name: "Back to Connections" }).click();
  await expect(choice(page, "By app")).toBeChecked();
  await expect(
    page.getByTestId("connections").getByRole("button").filter({ hasText: "desk@example.com" }),
  ).toBeFocused();
});

test("#6358: with no sign-in offered, a bot's page leads to no account", async ({ page }) => {
  await byBot(page, "reconnect");
  await bot(page, "Otto");
  await expect(card(page, "desk@example.com")).toBeVisible();
  await expect(card(page, "desk@example.com").getByRole("button")).toHaveCount(0);
});

test("#4249: Remove on the bot's page asks about that account, and leaves the other", async ({
  page,
}) => {
  await byBot(page, "mixed");
  await bot(page, "Pip");
  const desk = card(page, "desk@example.com");
  await desk.getByRole("button", { name: "Remove Pip's access" }).click();
  const ask = page.getByTestId("confirm");
  await expect(ask).toContainText(
    "Pip will lose access to desk@example.com. Other bots keep their access.",
  );
  await ask.getByRole("button", { name: "Cancel" }).click();
  await expect(desk.getByRole("button", { name: "Remove Pip's access" })).toBeFocused();

  await page.keyboard.press("Enter");
  await ask.getByRole("button", { name: "Remove access" }).click();
  await expect(desk.getByRole("switch", { name: "Read Gmail" })).not.toBeChecked();
  // The button went with the access: the keyboard stays on that account's card.
  await expect(desk).toBeFocused();
  await expect(
    card(page, "club@example.com").getByRole("switch", { name: "Read calendar" }),
  ).toBeChecked();
});

test("#4249: Remove all takes the bot's access on every account, and then goes", async ({
  page,
}) => {
  await byBot(page, "mixed");
  const shown = await bot(page, "Pip");
  const all = shown.getByRole("button", { name: "Remove all of Pip's access" });
  await all.click();
  const ask = page.getByTestId("confirm");
  await ask.getByRole("button", { name: "Cancel" }).click();
  await expect(all).toBeFocused();
  await expect(shown.getByRole("button", { name: "Remove Pip's access" })).toHaveCount(2);

  await all.click();
  await ask.getByRole("button", { name: "Remove access" }).click();
  await expect(all).toHaveCount(0);
  await expect(shown.getByRole("button", { name: "Remove Pip's access" })).toHaveCount(0);
  for (const each of await shown.getByRole("switch").all()) await expect(each).not.toBeChecked();
  await expect(shown.getByRole("alert")).toHaveCount(0);
  await expect(page.getByTestId("b-announcer")).toHaveText("All of Pip's access removed");
  await expect(title(page)).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(row(page, "Pip")).toContainText("No access");
  // Another bot keeps its own.
  await expect(row(page, "Otto")).toContainText("Calendar");
});

test("#4249: when Remove all can't take one account, it says which, and takes the other", async ({
  page,
}) => {
  await byBot(page, "partly");
  const shown = await bot(page, "Pip");
  const all = shown.getByRole("button", { name: "Remove all of Pip's access" });
  await all.click();
  await page.getByTestId("confirm").getByRole("button", { name: "Remove access" }).click();
  await expect(shown.getByRole("alert")).toHaveText(
    "Pip's access to club@example.com wasn't removed. The bot or account has changed.",
  );
  await expect(
    card(page, "desk@example.com").getByRole("button", { name: "Remove Pip's access" }),
  ).toHaveCount(0);
  await expect(
    card(page, "club@example.com").getByRole("switch", { name: "Read calendar" }),
  ).toBeChecked();
  await expect(all).toBeFocused();
});

/** What Remove all's answers are here: see each case. The accounts it asked about, in order. */
async function removals(page: Page, how: "no answer" | "dropped" | "given elsewhere") {
  await page.evaluate((answer) => {
    const w = window as unknown as Host;
    const { clawtrateFixture: host } = w;
    const invoke = host.invoke.bind(host);
    w.asked = [];
    host.invoke = async (command) => {
      if (command.type !== "removeGoogleAccess") return invoke(command);
      w.asked.push(command.connectionId);
      if (answer === "given elsewhere") {
        const result = await invoke(command);
        // Another window gives it something on desk again before the last answer is read.
        if (w.asked.length === 2)
          host.setState((state) => ({
            ...state,
            connections: {
              ...state.connections!,
              accounts: state.connections!.accounts.map((each, at) =>
                at === 0
                  ? {
                      ...each,
                      bots: [
                        ...each.bots,
                        { botId: "pip", allowed: ["read" as const], renew: [], stored: true },
                      ],
                    }
                  : each,
              ),
            },
          }));
        return result;
      }
      if (answer === "dropped")
        host.setState((state) => {
          const { connections, ...rest } = state;
          w.was = connections;
          return rest;
        });
      throw new Error(
        "Your bots' computer didn't confirm this. Check whether it changed before you try again.",
      );
    };
  }, how);
  return () => page.evaluate(() => (window as unknown as Host).asked);
}
type Host = {
  clawtrateFixture: {
    invoke: (command: BridgeCommand) => Promise<unknown>;
    getState: () => ClawtrateState;
    setState: (change: (state: ClawtrateState) => ClawtrateState) => void;
  };
  asked: string[];
  was: ClawtrateState["connections"];
};
const UNANSWERED = [
  "No answer came for desk@example.com, so this may not have gone through. Check the access shown here before trying again.",
  "Pip's access to club@example.com wasn't removed.",
];

test("#4696: with no answer for one account, Remove all says so and doesn't try the rest", async ({
  page,
}) => {
  await byBot(page, "mixed");
  const shown = await bot(page, "Pip");
  const asked = await removals(page, "no answer");
  const all = shown.getByRole("button", { name: "Remove all of Pip's access" });
  await all.click();
  await page.getByTestId("confirm").getByRole("button", { name: "Remove access" }).click();
  await expect(shown.getByRole("alert")).toHaveText(UNANSWERED);
  expect(await asked()).toEqual(["account-desk"]);
  await expect(page.getByTestId("b-announcer")).toHaveText("");
  // Another account's change leaves what was said of this one; its own takes it away.
  await card(page, "club@example.com").getByRole("switch", { name: "Read calendar" }).click();
  await expect(shown.getByRole("alert")).toHaveText(UNANSWERED.slice(0, 1));
});

test("#4696: a connection dropped during Remove all still says what wasn't removed once it's back", async ({
  page,
}) => {
  await byBot(page, "mixed");
  const shown = await bot(page, "Pip");
  const asked = await removals(page, "dropped");
  await shown.getByRole("button", { name: "Remove all of Pip's access" }).click();
  await page.getByTestId("confirm").getByRole("button", { name: "Remove access" }).click();
  await expect(shown.getByRole("group")).toHaveCount(0);
  await expect(shown.getByRole("alert")).toHaveCount(0);
  await page.evaluate(() => {
    const { clawtrateFixture, was } = window as unknown as Host;
    clawtrateFixture.setState((state) => ({ ...state, ...(was && { connections: was }) }));
  });
  await expect(shown.getByRole("group")).toHaveCount(2);
  await expect(shown.getByRole("alert")).toHaveText(UNANSWERED);
  expect(await asked()).toEqual(["account-desk"]);
});

test("#4696: Remove all names the accounts, not all, when the bot was given access meanwhile", async ({
  page,
}) => {
  await byBot(page, "mixed");
  const shown = await bot(page, "Pip");
  const asked = await removals(page, "given elsewhere");
  await shown.getByRole("button", { name: "Remove all of Pip's access" }).click();
  await page.getByTestId("confirm").getByRole("button", { name: "Remove access" }).click();
  await expect(page.getByTestId("b-announcer")).toHaveText(
    "Pip's access to desk@example.com and club@example.com removed",
  );
  expect(await asked()).toEqual(["account-desk", "account-club"]);
  await expect(
    card(page, "desk@example.com").getByRole("switch", { name: "Read Gmail" }),
  ).toBeChecked();
  await expect(shown.getByRole("alert")).toHaveCount(0);
});

for (const [question, lands] of [
  ["Remove Pip's access", "the account's card"],
  ["Remove all of Pip's access", "the title"],
] as const)
  test(`#4696: access removed elsewhere while "${question}" is asked closes the question, and the keyboard goes to ${lands}`, async ({
    page,
  }) => {
    await byBot(page, "mixed");
    const shown = await bot(page, "Pip");
    const desk = card(page, "desk@example.com");
    const opener = question === "Remove Pip's access" ? desk : shown;
    await opener.getByRole("button", { name: question }).click();
    await expect(page.getByTestId("confirm")).toBeVisible();
    await page.evaluate(() => {
      const { clawtrateFixture } = window as unknown as Host;
      clawtrateFixture.setState((state) => ({
        ...state,
        connections: {
          ...state.connections!,
          accounts: state.connections!.accounts.map((each) => ({
            ...each,
            bots: each.bots.filter((one) => one.botId !== "pip"),
          })),
        },
      }));
    });
    await expect(page.getByTestId("confirm")).toHaveCount(0);
    await expect(question === "Remove Pip's access" ? desk : title(page)).toBeFocused();
  });

test("#4249: Send email on a bot's page is Off or Ask, as on the account's page", async ({
  page,
}) => {
  await byBot(page, "asking", "dark", "&sendchoice=on");
  await expect(row(page, "Pip")).toContainText("Gmail");
  await bot(page, "Pip");
  const desk = card(page, "desk@example.com");
  const send = desk.getByRole("combobox", { name: "Send email" });
  await expect(send).toHaveValue("ask");
  await expect(desk.getByText("Only the person who connected this account")).toBeVisible();
  // Drafts off takes sending with it, so it asks first here too.
  await desk.getByRole("switch", { name: "Save drafts" }).click();
  const both = page.getByTestId("confirm");
  await expect(both.getByRole("heading")).toHaveText("Turn off drafts and sending?");
  await both.getByRole("button", { name: "Cancel" }).click();
  await send.selectOption("off");
  await expect(send).toHaveValue("off");
  await expect(desk.getByRole("switch", { name: "Save drafts" })).toBeChecked();
});

test("#4249: a bot that's gone while its page is open takes the page with it", async ({ page }) => {
  await byBot(page, "mixed");
  const shown = await bot(page, "Marlow");
  await shown.getByRole("button", { name: "Remove Marlow's access" }).focus();
  await page.evaluate(() => {
    const { clawtrateFixture } = window as unknown as Host;
    clawtrateFixture.setState((state) => ({
      ...state,
      bots: state.bots.filter((each) => each.id !== "marlow"),
    }));
  });
  await expect(title(page)).toHaveText("Connections");
  await expect(title(page)).toBeFocused();
  await expect(row(page, "Marlow")).toHaveCount(0);
  await expect(row(page, "Pip")).toBeVisible();
});

test("#4249: a bot whose access was turned off as its setup changed can have it turned on again on its page", async ({
  page,
}) => {
  await byBot(page, "mixed");
  await expect(row(page, "Marlow")).toContainText("Turned off when its setup changed");
  await bot(page, "Marlow");
  const desk = card(page, "desk@example.com");
  const gmail = desk.getByRole("switch", { name: "Read Gmail" });
  const line = desk.getByText(
    "Turned off when Marlow's setup changed. Once it's on, Marlow reads without asking each time.",
  );
  // On the one ability it was allowed there, and no other.
  await expect(line).toHaveCount(1);
  await expect(gmail).toHaveAccessibleDescription(/Turned off when Marlow's setup changed/);
  await expect(gmail).not.toBeChecked();
  await gmail.click();
  await expect(gmail).toBeChecked();
  await expect(line).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(row(page, "Marlow")).toContainText("Gmail");
  await expect(row(page, "Marlow")).not.toContainText("Turned off");
});

test("#4249: a refused change shows on the card of the account it was for", async ({ page }) => {
  await byBot(page, "failing");
  await bot(page, "Otto");
  const desk = card(page, "desk@example.com");
  const gmail = desk.getByRole("switch", { name: "Read Gmail" });
  await gmail.click();
  await expect(desk.getByRole("alert")).toHaveText("The bot or account has changed.");
  await expect(card(page, "club@example.com").getByRole("alert")).toHaveCount(0);
  await expect(gmail).not.toBeChecked();
});

test("#4249: an engine that can't say which grants work gives a bot's row no line, and its page no switch", async ({
  page,
}) => {
  await byBot(page, "older");
  await expect(row(page, "Pip")).toHaveText("Pip");
  const shown = await bot(page, "Pip");
  await expect(shown.getByTestId("access-update")).toHaveCount(2);
  await expect(shown.getByRole("switch")).toHaveCount(0);
});

test("#4249: with no bots, the list by bot says so", async ({ page }) => {
  const list = await byBot(page, "botless");
  await expect(list).toContainText("No bots yet. A new bot starts with all access off.");
  await expect(list.getByRole("button")).toHaveCount(0);
});

test.describe("Connections by bot at phone width, with a long bot name", () => {
  test.use({ ...contextFor(SIZES.find((each) => each.phone)!), reducedMotion: "reduce" });

  test("#4249: a long name is cut on its row, whole on its page, and nothing scrolls sideways", async ({
    page,
  }) => {
    const long = "The allotment society's newsletter helper";
    const list = await byBot(page, "calendar");
    const fits = (box: { x: number; width: number } | null) =>
      expect(box!.x + box!.width).toBeLessThanOrEqual(page.viewportSize()!.width);
    for (const each of await list.getByRole("button").all()) fits(await each.boundingBox());
    await picture(page, "connections-by-bot-long-list-dark-phone.png");
    const shown = await bot(page, long);
    fits(await title(page).boundingBox());
    for (const each of await shown.getByRole("switch").all()) fits(await each.boundingBox());
    await picture(page, "connections-by-bot-long-bot-dark-phone.png");
  });
});

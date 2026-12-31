// "Set up a task" in Settings › Connections (#4249), on the fixture's stand-in accounts
// (apps/desktop/src/fixture/connections.ts): the row under the connected apps, a job, its bot and
// account, the access it is missing, and the account's page after. Wide and at phone width, dark
// and light.

import { test, type Page } from "@playwright/test";
import { pickFrom } from "../e2e/pick-from.ts";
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
const start = (page: Page) => page.getByRole("button", { name: "Set up a task", exact: true });
const card = (page: Page) => page.getByTestId("connections-task");
const heading = (page: Page) => card(page).getByRole("heading");
const press = (page: Page, name: string) =>
  card(page).getByRole("button", { name, exact: true }).click();
/** The field `name`, which says its choice after its name. */
const select = (page: Page, name: "Bot" | "Account") =>
  card(page).getByRole("button", { name: new RegExp(`^${name}: `) });
const access = (page: Page, name: string) =>
  page.getByTestId("connections-account").getByRole("switch", { name });

/**
 * Settings › Connections open on its list, from Otto's chat, where the engine offers Google: a job
 * is listed only there.
 */
async function connections(
  page: Page,
  scene: string,
  theme: "dark" | "light" = "dark",
  more = "",
  google = "mail,calendar",
) {
  await openFixture(
    page,
    `scene=main&${OTTO_DISK}&panel=closed&engine=on&connections=${scene}&google=${google}${more}`,
    theme,
  );
  await page.keyboard.press("ControlOrMeta+,");
  await settingsPage(page).getByRole("button", { name: "Connections", exact: true }).click();
  await expect(page.getByTestId("connections")).toBeVisible();
}

/** Reading mail, a choice of its own beside drafts. */
const reads = (page: Page) => card(page).getByRole("switch", { name: "Read Gmail" });

/**
 * The access a job is missing, for the bot and account chosen first or named; `reading` is turned
 * on with drafts.
 */
async function review(page: Page, job: string, bot?: string, reading = false) {
  await start(page).click();
  await press(page, job);
  if (bot) await pickFrom(select(page, "Bot"), bot);
  if (reading) await reads(page).click();
  await press(page, "Review access");
  await expect(heading(page)).toHaveText("Review access");
}

/** The fixture's accounts as they are after `change`, as if the engine said so now. */
const setAccounts = (page: Page, change: "desk-away" | "pip-reads" | "pip-off") =>
  page.evaluate((what) => {
    const { clawtrateFixture } = window as unknown as {
      clawtrateFixture: { setState: (change: (state: ClawtrateState) => ClawtrateState) => void };
    };
    clawtrateFixture.setState((state) => ({
      ...state,
      connections: {
        reviewed: state.connections!.reviewed + 1,
        accounts: state.connections!.accounts.map((each) =>
          each.id !== "account-desk"
            ? each
            : what === "desk-away"
              ? { ...each, state: "needs-reconnect" as const }
              : {
                  ...each,
                  bots:
                    what === "pip-off"
                      ? []
                      : [{ botId: "pip", allowed: ["read" as const], renew: [], stored: true }],
                },
        ),
      },
    }));
  }, change);

type Host = {
  clawtrateFixture: {
    invoke: (command: BridgeCommand) => Promise<unknown>;
    setState: (change: (state: ClawtrateState) => ClawtrateState) => void;
  };
  was: ClawtrateState["connections"];
};

/** The engine reports that Otto's current model can't use a Google account. */
const blockOtto = (page: Page) =>
  page.evaluate(() => {
    (window as unknown as Host).clawtrateFixture.setState((state) => ({
      ...state,
      bots: state.bots.map((bot) =>
        bot.id === "otto"
          ? {
              ...bot,
              google: {
                access:
                  "Otto can't use your Google account on this model. Its maker may use chats to improve its AI.",
              },
            }
          : bot,
      ),
    }));
  });

/** After the first access goes through, the next one's answer comes with the connection gone
 * (`dropped`), or with desk needing to sign in again (`away`). */
const secondFails = (page: Page, how: "dropped" | "away") =>
  page.evaluate((ends) => {
    const w = window as unknown as Host;
    const { clawtrateFixture: host } = w;
    const invoke = host.invoke.bind(host);
    let sent = 0;
    host.invoke = async (command) => {
      if (command.type !== "setGoogleAccess" || ++sent !== 2) return invoke(command);
      host.setState((state) => {
        const { connections, ...rest } = state;
        w.was = connections;
        if (ends === "dropped") return rest;
        return {
          ...rest,
          connections: {
            reviewed: connections!.reviewed + 1,
            accounts: connections!.accounts.map((each) =>
              each.id === "account-desk"
                ? { ...each, state: "needs-reconnect" as const, offered: [], bots: [] }
                : each,
            ),
          },
        };
      });
      throw new Error(
        ends === "dropped"
          ? "Your bots' computer didn't confirm this. Check whether it changed before you try again."
          : "The bot or account has changed.",
      );
    };
  }, how);

for (const size of SIZES.filter((each) => each.name === "1440" || each.phone)) {
  test.describe(`Mail access for bots with the same name at ${size.name}`, () => {
    test.use({ ...contextFor(size, "dark"), reducedMotion: "reduce" });

    test("#6647: the label chosen for one of two bots named Reed stays on its mail review", async ({
      page,
    }) => {
      await connections(page, "on");
      await page.evaluate(() => {
        (window as unknown as Host).clawtrateFixture.setState((state) => ({
          ...state,
          bots: state.bots.map((bot) => {
            if (bot.id === "otto") return { ...bot, name: "Reed", theme: "Office" };
            if (bot.id === "pip") return { ...bot, name: "Reed", theme: "Travel" };
            return bot;
          }),
        }));
      });
      await start(page).click();
      await press(page, "Prepare email drafts");
      await expect(select(page, "Bot")).toHaveAccessibleName("Bot: Reed · Office");
      await pickFrom(select(page, "Bot"), "Reed · Travel");
      await press(page, "Review access");
      await expect(card(page)).toContainText("Reed · Travel · desk@example.com");
      await picture(card(page), `set-up-task-same-name-dark-${size.name}.png`);
    });
  });

  for (const theme of ["dark", "light"] as const) {
    test.describe(`Set up a task ${theme} ${size.name}`, () => {
      test.use({ ...contextFor(size, theme), reducedMotion: "reduce" });
      const name = (state: string) => `set-up-task-${state}-${theme}-${size.name}.png`;

      test("#4249: a job, its bot and account, and the access it is missing, each on its own step", async ({
        page,
      }) => {
        await connections(page, "on", theme);
        await expect(page.getByRole("group", { name: "Get started" })).toContainText(
          "Choose a job and review the access it needs.",
        );
        await picture(page, name("list"));

        await start(page).click();
        await expect(heading(page)).toHaveText("Set up a task");
        await expect(card(page)).toContainText("Sending stays as it is.");
        await picture(page, name("jobs"));

        await press(page, "Prepare email drafts");
        await expect(heading(page)).toHaveText("Prepare email drafts");
        await expect(heading(page)).toBeFocused();
        // The chat open behind Settings is Otto's.
        await expect(select(page, "Bot")).toHaveAccessibleName("Bot: Otto");
        await expect(select(page, "Account")).toHaveAccessibleName("Account: desk@example.com");
        // Each row's name stays whole on one line, clear of its menu, and the two menus line up.
        const rows = await card(page)
          .locator(".sp-row:has(.b-select)")
          .evaluateAll((all) =>
            all.map((row) => {
              const words = document.createRange();
              words.selectNodeContents(row.querySelector(".sp-title")!);
              const { height, right } = words.getBoundingClientRect();
              const { left, width } = row.querySelector(".b-select")!.getBoundingClientRect();
              return { height, clear: left - right, left, width };
            }),
          );
        expect(rows).toHaveLength(2);
        const [botRow, accountRow] = rows;
        expect(accountRow!.height).toBe(botRow!.height);
        expect(accountRow!.clear).toBeGreaterThanOrEqual(8);
        expect(botRow!.clear).toBeGreaterThanOrEqual(8);
        expect(accountRow!.left).toBeCloseTo(botRow!.left, 0);
        expect(accountRow!.width).toBeCloseTo(botRow!.width, 0);
        await expect(reads(page)).not.toBeChecked();
        await expect(reads(page)).toHaveAccessibleDescription(
          "Optional, so it can answer a message.",
        );
        await picture(page, name("pick"));
        await select(page, "Account").click();
        await picture(page, name("accounts"));
        await page.keyboard.press("Escape");

        await press(page, "Review access");
        await expect(card(page)).toContainText("Otto · desk@example.com");
        await expect(card(page).getByTestId("task-read")).toHaveCount(0);
        await expect(card(page).getByTestId("task-draft")).toContainText(
          "Write drafts in Gmail without sending them.",
        );
        await expect(card(page)).toContainText("Sending permissions won't change.");
        await picture(page, name("review"));

        await press(page, "Allow access");
        await expect(card(page)).toHaveCount(0);
        await expect(title(page)).toBeFocused();
        await expect(page.getByTestId("access-said")).toHaveText("Access updated for Otto.");
        await expect(page.getByRole("tab", { name: "Otto" })).toHaveAttribute(
          "aria-selected",
          "true",
        );
        await expect(access(page, "Read Gmail")).not.toBeChecked();
        await expect(access(page, "Save drafts")).toBeChecked();
        await expect(access(page, "Read calendar")).not.toBeChecked();
        await expect(page.getByTestId("access-send")).toHaveText("Off");
        await picture(page, name("updated"));
      });

      test("#5881: a bot that can't use Calendar stays selectable and a model change during Gmail review stops Allow", async ({
        page,
      }) => {
        await connections(page, "on", theme);
        await blockOtto(page);
        await start(page).click();
        await press(page, "Check availability");
        const bot = select(page, "Bot");
        await expect(bot).not.toHaveAccessibleName("Bot: Otto");
        await pickFrom(bot, "Otto");
        await expect(card(page).getByRole("alert")).toHaveText(
          "Otto can't read Calendar on this model. Choose another bot.",
        );
        await expect(card(page).getByRole("button", { name: "Review access" })).toBeDisabled();
        await picture(page, name("blocked-pick"));

        await connections(page, "on", theme);
        await review(page, "Prepare email drafts");
        await blockOtto(page);
        await expect(card(page).getByRole("alert")).toHaveText(
          "Otto can't use Gmail on this model. Choose another bot.",
        );
        await expect(card(page).getByRole("button", { name: "Allow access" })).toBeDisabled();
        await picture(page, name("blocked-review"));
      });

      test("#4249: with nothing missing it says so, and shows the account's page", async ({
        page,
      }) => {
        await connections(page, "granted", theme);
        await review(page, "Check availability");
        await expect(card(page).getByTestId("task-all-on")).toHaveText(
          "Everything Otto needs is already on.",
        );
        await expect(card(page).getByRole("button", { name: "Allow access" })).toHaveCount(0);
        await picture(page, name("all-on"));
        await press(page, "View settings");
        await expect(title(page)).toBeFocused();
        await expect(access(page, "Read calendar")).toBeChecked();
        await expect(page.getByTestId("access-said")).toHaveCount(0);
      });

      test("#4249: a permission the sign-in doesn't hold is added before the access is", async ({
        page,
      }) => {
        await connections(page, "lost", theme);
        await review(page, "Prepare email drafts");
        await expect(card(page).getByTestId("task-draft")).toContainText(
          "This account doesn't give this permission.",
        );
        await expect(card(page).getByRole("button", { name: "Allow access" })).toHaveCount(0);
        await picture(page, name("add"));
        await press(page, "Add permission, Save drafts");
        await page.getByRole("button", { name: "Continue with Google" }).click();
        await expect(card(page).getByTestId("task-note")).toHaveText(
          "Save drafts added. Bots can't use it until you turn it on.",
        );
        await expect(heading(page)).toBeFocused();
        await press(page, "Allow access");
        await expect(access(page, "Save drafts")).toBeChecked();
      });

      test("#4249: when only some of it goes through, it says what is on and lists the rest", async ({
        page,
      }) => {
        await connections(page, "on", theme, "&changes=1");
        await review(page, "Prepare email drafts", "Pip", true);
        await press(page, "Allow access");
        await expect(card(page).getByRole("alert")).toHaveText(
          "Read Gmail is on for Pip, but Save drafts isn't. The bot or the account changed just now. Check it, then allow access again.",
        );
        await expect(card(page).getByTestId("task-read")).toHaveCount(0);
        await expect(card(page).getByTestId("task-draft")).toBeVisible();
        await picture(page, name("part"));
      });
    });
  }
}

test("#6667: reading mail is turned on by the keyboard, listed with drafts before either is given, and not kept for another bot", async ({
  page,
}) => {
  await connections(page, "on");
  await start(page).click();
  await press(page, "Prepare email drafts");
  await reads(page).focus();
  await page.keyboard.press("Space");
  await expect(reads(page)).toBeChecked();
  await pickFrom(select(page, "Bot"), "Pip");
  await expect(reads(page)).not.toBeChecked();
  await reads(page).click();
  await press(page, "Review access");
  await expect(card(page).getByTestId("task-missing").locator(".sp-row")).toHaveCount(2);
  await expect(card(page).getByTestId("task-read")).toContainText(
    "Reads messages without asking each time.",
  );
  await press(page, "Allow access");
  await expect(access(page, "Read Gmail")).toBeChecked();
  await expect(access(page, "Save drafts")).toBeChecked();
  // Pip reads already: that is said, and stays.
  await page.getByRole("button", { name: "Back to Connections" }).click();
  await start(page).click();
  await press(page, "Prepare email drafts");
  await pickFrom(select(page, "Bot"), "Pip");
  await expect(reads(page)).toHaveCount(0);
  await expect(card(page)).toContainText("Already on");
});

test("#4249: Back returns to the row or button it came from, and Escape to the row that opened it", async ({
  page,
}) => {
  await connections(page, "on");
  await start(page).focus();
  await page.keyboard.press("Enter");
  await press(page, "Check availability");
  await press(page, "Review access");
  await expect(heading(page)).toBeFocused();
  await press(page, "Back");
  await expect(card(page).getByRole("button", { name: "Review access" })).toBeFocused();
  await press(page, "Back");
  await expect(card(page).getByRole("button", { name: "Check availability" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(card(page)).toHaveCount(0);
  await expect(start(page)).toBeFocused();
  await expect(title(page)).toHaveText("Connections");
});

test("#4249: by bot, the bot whose page was opened last is chosen first", async ({ page }) => {
  await connections(page, "mixed");
  await page.getByRole("radio", { name: "By bot" }).click();
  await start(page).click();
  await press(page, "Check availability");
  await expect(select(page, "Bot")).toHaveAccessibleName("Bot: Otto");
  await page.keyboard.press("Escape");
  await page.getByTestId("connections-by-bot").getByRole("button", { name: /^Pip/ }).click();
  await page.keyboard.press("Escape");
  await start(page).click();
  await press(page, "Check availability");
  await expect(select(page, "Bot")).toHaveAccessibleName("Bot: Pip");
  // Pip reads club's calendar already, and desk's not.
  await press(page, "Review access");
  await expect(card(page).getByTestId("task-calendar-read")).toBeVisible();
  await press(page, "Back");
  await pickFrom(select(page, "Account"), "club@example.com");
  await press(page, "Review access");
  await expect(card(page).getByTestId("task-all-on")).toBeVisible();
});

test("#5910: on another engine, setting up a task starts with no bot from the one before", async ({
  page,
}) => {
  await connections(page, "mixed");
  await page.getByRole("radio", { name: "By bot" }).click();
  await page.getByTestId("connections-by-bot").getByRole("button", { name: /^Pip/ }).click();
  await page.evaluate(() => {
    const { clawtrateFixture } = window as unknown as {
      clawtrateFixture: { setState: (change: (state: ClawtrateState) => ClawtrateState) => void };
    };
    clawtrateFixture.setState((state) => ({
      ...state,
      connection: { ...state.connection, gatewayId: "another-engine" },
    }));
  });
  await start(page).click();
  await press(page, "Check availability");
  await expect(select(page, "Bot")).toHaveAccessibleName("Bot: Otto");
});

test("#4249: access that changed while it was reviewed says so, and lists what is missing now", async ({
  page,
}) => {
  await connections(page, "on");
  await review(page, "Prepare email drafts", "Pip", true);
  await card(page).getByRole("button", { name: "Allow access" }).focus();
  await setAccounts(page, "pip-reads");
  await expect(card(page).getByTestId("task-note")).toHaveText(
    "This access changed while you were looking. Review it again.",
  );
  await expect(card(page).getByTestId("task-read")).toHaveCount(0);
  await expect(card(page).getByTestId("task-draft")).toBeVisible();
  await expect(heading(page)).toBeFocused();
});

test("#4249: access turned off elsewhere after a refusal says it changed, in the refusal's place", async ({
  page,
}) => {
  await connections(page, "on", "dark", "&changes=1");
  await review(page, "Prepare email drafts", "Pip", true);
  await press(page, "Allow access");
  await expect(card(page).getByTestId("task-failed")).toBeVisible();
  await setAccounts(page, "pip-off");
  await expect(card(page).getByTestId("task-read")).toBeVisible();
  await expect(card(page).getByRole("alert")).toHaveText(
    "This access changed while you were looking. Review it again.",
  );
});

test("#4249: a connection that drops partway through still says what is on, once it's back", async ({
  page,
}) => {
  await connections(page, "on");
  await review(page, "Prepare email drafts", "Pip", true);
  await secondFails(page, "dropped");
  await press(page, "Allow access");
  await expect(card(page)).toHaveCount(0);
  await expect(title(page)).toBeFocused();
  await page.evaluate(() => {
    const { clawtrateFixture, was } = window as unknown as Host;
    clawtrateFixture.setState((state) => ({ ...state, ...(was && { connections: was }) }));
  });
  await expect(page.getByTestId("access-address")).toHaveText("desk@example.com");
  await expect(page.getByTestId("access-answer")).toHaveText(
    "Read Gmail is on for Pip. No answer came, so this may not have gone through. Check the access shown here before trying again.",
  );
  await expect(access(page, "Read Gmail")).toBeChecked();
  await expect(access(page, "Save drafts")).not.toBeChecked();
  // It goes once all that was asked is on, or with the next change there.
  await access(page, "Read calendar").click();
  await expect(page.getByTestId("access-answer")).toHaveCount(0);
});

test("#4249: the last account needing to sign in again partway through is said on its page", async ({
  page,
}) => {
  await connections(page, "on");
  await review(page, "Prepare email drafts", "Pip", true);
  await secondFails(page, "away");
  await press(page, "Allow access");
  await expect(card(page)).toHaveCount(0);
  await expect(title(page)).toBeFocused();
  await expect(page.getByTestId("access-answer")).toHaveText(
    "Access isn't on for Pip. Sign in to desk@example.com again, then allow access.",
  );
  await expect(page.getByTestId("access-notice")).toContainText(
    "This account needs to sign in again",
  );
});

test("#4249: with another account to choose, what an Allow left to say stays on the card", async ({
  page,
}) => {
  await connections(page, "mixed");
  await review(page, "Prepare email drafts", "Otto", true);
  await secondFails(page, "away");
  await press(page, "Allow access");
  await expect(heading(page)).toHaveText("Prepare email drafts");
  await expect(card(page).getByRole("alert")).toHaveText([
    "Access isn't on for Otto. Sign in to desk@example.com again, then allow access.",
    "That bot or account can't be used now. Choose again.",
  ]);
  await expect(select(page, "Account")).toHaveAccessibleName("Account: club@example.com");
});

test("#4249: with nothing left to set up the card closes itself, and the keyboard goes to the title", async ({
  page,
}) => {
  await connections(page, "on");
  await review(page, "Prepare email drafts", "Pip", true);
  await setAccounts(page, "desk-away");
  await expect(card(page)).toHaveCount(0);
  await expect(start(page)).toHaveCount(0);
  await expect(title(page)).toHaveText("Connections");
  await expect(title(page)).toBeFocused();
});

test("#4249: an account that needs to sign in again can't be chosen, and says why", async ({
  page,
}) => {
  await connections(page, "mixed");
  await review(page, "Check availability", "Otto");
  await setAccounts(page, "desk-away");
  await expect(card(page).getByTestId("task-note")).toHaveText(
    "That bot or account can't be used now. Choose again.",
  );
  await expect(select(page, "Account")).toHaveAccessibleName("Account: club@example.com");
  // Its letter goes to it in the open list, where it says why; Enter leaves the choice as it is.
  await select(page, "Account").focus();
  await page.keyboard.press("d");
  const desk = card(page).getByRole("menuitemradio", { name: "desk@example.com", exact: true });
  await expect(desk).toBeFocused();
  await expect(desk).toBeDisabled();
  await expect(desk).toHaveAccessibleDescription("Needs to sign in again");
  await page.keyboard.press("Enter");
  await expect(desk).toBeVisible();
  await expect(select(page, "Account")).toHaveAccessibleName("Account: club@example.com");
  // Escape closes the list alone, and the keyboard is back in the field.
  await page.keyboard.press("Escape");
  await expect(desk).toHaveCount(0);
  await expect(select(page, "Account")).toBeFocused();
});

for (const size of SIZES)
  test.describe(`A long address ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("#5159: a long address goes on to more lines in the open list, and why it can't be chosen still shows", async ({
      page,
    }) => {
      await connections(page, "on");
      await page.evaluate(() => {
        const { clawtrateFixture: host } = window as unknown as Host;
        host.setState((state) => ({
          ...state,
          connections: {
            ...state.connections!,
            accounts: state.connections!.accounts.map((each) =>
              each.id === "account-desk"
                ? each
                : { ...each, address: "harbour.street.neighbourhood.garden.club@example.com" },
            ),
          },
        }));
      });
      await start(page).click();
      await press(page, "Prepare email drafts");
      await select(page, "Account").click();
      const list = card(page).getByRole("menu", { name: "Account" });
      await expect(list.getByText("Waiting to confirm")).toBeInViewport({ ratio: 1 });
      expect(await list.evaluate((menu) => menu.scrollHeight - menu.clientHeight)).toBe(0);
      expect(await list.evaluate((menu) => menu.scrollWidth - menu.clientWidth)).toBe(0);
    });
  });

test("#4249: access from before the bot's setup changed is listed as missing, and turned on", async ({
  page,
}) => {
  await connections(page, "stale");
  await review(page, "Check availability");
  await expect(card(page).getByTestId("task-calendar-read")).toContainText(
    "Turned off when Otto's setup changed. Once it's on, Otto reads without asking each time.",
  );
  await press(page, "Allow access");
  await expect(access(page, "Read calendar")).toBeChecked();
});

test("#4249: a job no account can be used for isn't listed, and with none there is no way to start", async ({
  page,
}) => {
  await connections(page, "disconnected");
  await expect(start(page)).toHaveCount(0);
  await expect(
    page.getByText("Access to an account is separate for every bot. A new bot starts with none."),
  ).toHaveCount(1);
  // Nor where the engine doesn't say it offers Google: it takes no Allow there.
  await connections(page, "on", "dark", "", "");
  await expect(page.getByRole("button", { name: /desk@example.com/ })).toBeVisible();
  await expect(start(page)).toHaveCount(0);
  await connections(page, "calendar", "dark", "", "mail");
  await start(page).click();
  await expect(card(page).getByRole("button", { name: "Check availability" })).toHaveCount(0);
  await press(page, "Prepare email drafts");
  // Club holds the calendar alone, which isn't offered here, so mail can't be added to it.
  await select(page, "Account").click();
  await expect(card(page).getByRole("menuitemradio")).toHaveText(["desk@example.com"]);
});

for (const [bot, send, missing] of [
  ["Pip", "ask", ["task-read"]],
  ["Otto", "off", ["task-read", "task-draft"]],
] as const)
  test(`#4249: where sending can be on Ask, setting up a task neither lists nor changes it for a bot that has it on ${send}`, async ({
    page,
  }) => {
    await connections(page, "asking", "dark", "&sendchoice=on");
    await start(page).click();
    await expect(card(page)).toContainText("Save drafts in Gmail. Sending stays as it is.");
    await press(page, "Prepare email drafts");
    await pickFrom(select(page, "Bot"), bot);
    await reads(page).click();
    await press(page, "Review access");
    const rows = card(page).getByTestId("task-missing");
    await expect(rows.locator(".sp-row")).toHaveCount(missing.length);
    for (const each of missing) await expect(rows.getByTestId(each)).toBeVisible();
    await expect(card(page)).toContainText("Sending permissions won't change.");
    await press(page, "Allow access");
    await expect(access(page, "Read Gmail")).toBeChecked();
    await expect(access(page, "Save drafts")).toBeChecked();
    await expect(page.getByTestId("access-send")).toHaveValue(send);
  });

test("#5506: Looking for another app? opens a bot's chat with the question begun, unsent, and leaves a draft", async ({
  page,
}) => {
  await connections(page, "mixed");
  const other = page.getByRole("button", { name: "Looking for another app?" });
  await other.click();
  await expect(settingsPage(page)).toHaveCount(0);
  // Otto's chat was open under Settings.
  await expect(page.locator(".conversation h1")).toContainText("Otto");
  const box = page.locator(".composer-input");
  await expect(box).toBeFocused();
  await expect(box).toHaveValue(
    "I want you to work with an app that isn't connected here. The app is ",
  );
  await box.fill("Half a thought");
  await page.keyboard.press("ControlOrMeta+,");
  await settingsPage(page).getByRole("button", { name: "Connections", exact: true }).click();
  await other.click();
  await expect(box).toHaveValue("Half a thought");
  await expect(page.getByTestId("left-out")).toContainText(
    "Your draft is still here. The example wasn't added to it.",
  );
});

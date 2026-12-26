// Settings › Connections on the engine's owner (#3635, #4249), in the fixture's stand-in accounts
// (apps/desktop/src/fixture/connections.ts): the list of accounts with what each needs and the
// bots with access; an account's page with access and without, a tab for each bot; its "…",
// Switch and the question before Remove; the account's other states in the permissions' place;
// and Activity, with attempts and without. Wide and at phone width, dark and light.

import { test, type Page } from "@playwright/test";
import { pickFrom } from "../e2e/pick-from.ts";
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

/** Settings › Connections open on its list, in the scene's accounts. */
async function connections(page: Page, scene: string, theme: "dark" | "light" = "dark", more = "") {
  await openFixture(
    page,
    `scene=main&${OTTO_DISK}&panel=closed&engine=on&connections=${scene}${more}`,
    theme,
  );
  await page.keyboard.press("ControlOrMeta+,");
  await settingsPage(page).getByRole("button", { name: "Connections", exact: true }).click();
  const list = page.getByTestId("connections");
  await expect(list).toBeVisible();
  return list;
}

/** The account's row on the list, whose whole row opens its page. */
const row = (page: Page, address: string) =>
  page.getByTestId("connections").getByRole("button").filter({ hasText: address });

/** An account's page, opened from its row, with the keyboard on its title. */
async function account(page: Page, address: string) {
  await row(page, address).click();
  const shown = page.getByTestId("connections-account");
  await expect(shown).toBeVisible();
  await expect(title(page)).toHaveText("Google");
  await expect(title(page)).toBeFocused();
  return shown;
}

const tab = (page: Page, name: string) => page.getByRole("tab", { name, exact: true });

for (const size of SIZES.filter((each) => each.name === "1440" || each.phone)) {
  for (const theme of ["dark", "light"] as const) {
    test.describe(`Connections ${theme} ${size.name}`, () => {
      test.use({ ...contextFor(size, theme), reducedMotion: "reduce" });
      const name = (state: string) => `connections-${state}-${theme}-${size.name}.png`;

      test("#4249: the list names each account, what it needs, and the bots with access", async ({
        page,
      }) => {
        const list = await connections(page, "granted", theme);
        await expect(list.getByRole("heading", { name: "Connected apps" })).toBeVisible();
        await expect(row(page, "desk@example.com")).toHaveCount(1);
        await expect(
          row(page, "desk@example.com").getByRole("img", { name: /have access$/ }),
        ).toBeVisible();
        await expect(row(page, "desk@example.com")).toContainText("+2");
        await expect(row(page, "club@example.com")).toContainText("Waiting to confirm");
        await expect(row(page, "club@example.com")).toContainText("No access");
        await expect(
          list.getByText(
            "Access to an account is separate for every bot. A new bot starts with none.",
          ),
        ).toBeVisible();
        await expect(page.getByRole("button", { name: "Activity", exact: true })).toBeVisible();
        await picture(page, name("list"));
      });

      test("#5506: Manage matches the Activity button's height and icon size and keeps a full touch target", async ({
        page,
      }) => {
        await connections(page, "granted", theme);
        const activity = page.getByRole("button", { name: "Activity", exact: true });
        const height = (await activity.boundingBox())!.height;
        const icon = (await activity.locator(".icon").boundingBox())!;
        await account(page, "desk@example.com");
        const manage = page.getByRole("button", { name: "Manage Google" });
        const box = (await manage.boundingBox())!;
        expect(box).toMatchObject({ width: height, height });
        expect(await manage.locator(".icon").boundingBox()).toMatchObject({
          width: icon.width,
          height: icon.height,
        });
        if (size.phone) {
          // Just inside the 44px target, outside the visible circle.
          await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2 + 21);
          await expect(page.getByTestId("connections-more")).toBeVisible();
        }
      });

      test("#3635: an account with its bots, all off, and one waiting to be confirmed", async ({
        page,
      }) => {
        await connections(page, "on", theme);
        const shown = await account(page, "desk@example.com");
        await expect(shown.getByRole("switch")).toHaveCount(3);
        for (const each of await shown.getByRole("switch").all())
          await expect(each).toHaveAttribute("aria-checked", "false");
        const first = shown.getByRole("tab", { selected: true });
        const bot = (await first.textContent())!;
        await expect(
          shown.getByText(`Everything here starts off. Choose only what ${bot} needs.`),
        ).toBeVisible();
        await expect(shown.getByRole("button", { name: /^Remove/ })).toHaveCount(0);
        await picture(page, name("no-access"));
        // Switch, and the other account's page: waiting, nothing offered.
        await shown.getByRole("button", { name: "Switch, desk@example.com" }).click();
        const accounts = page.getByTestId("connections-accounts");
        await expect(accounts.getByRole("heading", { name: "Google accounts" })).toBeVisible();
        await picture(page, name("switch"));
        await accounts.getByRole("button", { name: "club@example.com" }).click();
        await expect(accounts).toHaveCount(0);
        await expect(shown.getByTestId("access-address")).toHaveText("club@example.com");
        await expect(shown.getByTestId("access-notice")).toContainText(
          "Waiting to confirm this account",
        );
        await expect(shown.getByRole("switch")).toHaveCount(0);
        await picture(page, name("waiting"));
      });

      test("#5910: once the bot chosen is gone the page offers no switch until the person chooses another", async ({
        page,
      }) => {
        await connections(page, "on", theme);
        const shown = await account(page, "desk@example.com");
        await tab(page, "Pip").click();
        const calendar = shown.getByRole("switch", { name: "Read calendar", exact: true });
        await calendar.focus();
        await record(page, { without: "pip" });
        await expect(shown.getByTestId("access-bot-gone")).toHaveText(
          "That bot is gone. Choose another.",
        );
        await expect(page.getByTestId("b-announcer")).toHaveText(
          "That bot is gone. Choose another.",
        );
        await expect(shown.getByRole("switch")).toHaveCount(0);
        await expect(shown.getByRole("tab", { selected: true })).toHaveCount(0);
        const first = shown.getByRole("tab").first();
        await expect(first).toBeFocused();
        await picture(page, name("bot-gone"));
        // The next press chooses a bot, and allows nothing.
        await page.keyboard.press("Space");
        await expect(first).toHaveAttribute("aria-selected", "true");
        await expect(calendar).toHaveAttribute("aria-checked", "false");
        expect(await allowed(page)).toEqual([]);
        await calendar.click();
        await expect(calendar).toHaveAttribute("aria-checked", "true");
        expect(await allowed(page)).toEqual(["main"]);
      });

      test('#3635: a bot allowed one ability, its Remove, its question and the account\'s "…"', async ({
        page,
      }) => {
        await connections(page, "granted", theme);
        const shown = await account(page, "desk@example.com");
        await tab(page, "Otto").click();
        const calendar = shown.getByRole("switch", { name: "Read calendar", exact: true });
        await expect(calendar).toHaveAttribute("aria-checked", "true");
        await expect(
          shown.getByRole("switch", { name: "Read Gmail", exact: true }),
        ).toHaveAttribute("aria-checked", "false");
        await expect(shown.getByText("Not available yet.")).toBeVisible();
        const remove = shown.getByRole("button", { name: "Remove Otto's access", exact: true });
        await expect(remove).toBeVisible();
        await picture(page, name("account"));

        await page.getByRole("button", { name: "Manage Google" }).click();
        const more = page.getByTestId("connections-more");
        await expect(more.getByRole("heading", { name: "Google", exact: true })).toBeVisible();
        await expect(more.getByText("Keep this account connected for other bots.")).toBeVisible();
        await picture(page, name("more"));
        await more.getByRole("button", { name: "Close" }).click();
        await expect(more).toHaveCount(0);
        await expect(page.getByRole("button", { name: "Manage Google" })).toBeFocused();

        await remove.click();
        const ask = page.getByTestId("confirm");
        await expect(ask.getByRole("heading")).toHaveText("Remove Otto's access?");
        await expect(ask).toContainText(
          "Otto will lose access to desk@example.com. Other bots keep their access.",
        );
        await expect(ask.getByRole("button", { name: "Cancel" })).toBeFocused();
        await picture(page, name("remove"));
        await ask.getByRole("button", { name: "Cancel" }).click();
        await expect(calendar).toHaveAttribute("aria-checked", "true");
        await expect(remove).toBeFocused();
      });

      test("#3635: an Allow from before the bot's setup changed shows off and asks to be turned on again", async ({
        page,
      }) => {
        await connections(page, "stale", theme);
        const shown = await account(page, "desk@example.com");
        // Otto holds the stale grant, so the page opens on Otto.
        await expect(tab(page, "Otto")).toHaveAttribute("aria-selected", "true");
        const calendar = shown.getByRole("switch", { name: "Read calendar", exact: true });
        await expect(calendar).toHaveAttribute("aria-checked", "false");
        await expect(
          shown.getByText(
            "Turned off when Otto's setup changed. Once it's on, Otto reads without asking each time.",
          ),
        ).toBeVisible();
        await picture(page, name("renew"));
        await calendar.click();
        await expect(calendar).toHaveAttribute("aria-checked", "true");
      });

      test("#3635: an account disconnected elsewhere offers nothing, and Connections can't disconnect one", async ({
        page,
      }) => {
        await connections(page, "disconnected", theme);
        await expect(row(page, "desk@example.com")).toContainText("Disconnected");
        const shown = await account(page, "desk@example.com");
        await expect(shown.getByTestId("access-notice")).toContainText("Account disconnected");
        await expect(shown.getByRole("switch")).toHaveCount(0);
        await expect(page.getByRole("button", { name: /Disconnect/ })).toHaveCount(0);
        await picture(page, name("disconnected"));
      });

      test("#4249: an account that needs to sign in again says so on the list and on its page", async ({
        page,
      }) => {
        await connections(page, "reconnect", theme);
        await expect(row(page, "desk@example.com")).toContainText("Needs to sign in again");
        const shown = await account(page, "desk@example.com");
        await expect(shown.getByTestId("access-notice")).toContainText(
          "This account needs to sign in again",
        );
        await expect(shown.getByRole("switch")).toHaveCount(0);
        await picture(page, name("reconnect"));
      });

      test("#3881 review: from an engine from before, the account alone, with no switch, count, Remove or Disconnect", async ({
        page,
      }) => {
        await connections(page, "older", theme);
        // The row says nothing of the account's state or its bots that the engine didn't.
        await expect(row(page, "desk@example.com")).not.toContainText("Waiting");
        await expect(row(page, "desk@example.com")).not.toContainText("No access");
        await expect(row(page, "desk@example.com").getByRole("img")).toHaveCount(0);
        const shown = await account(page, "desk@example.com");
        await expect(shown.getByTestId("access-update")).toHaveText(
          "Update the engine to choose which bots can use this account.",
        );
        await expect(shown.getByRole("tab")).toHaveCount(0);
        await expect(shown.getByRole("switch")).toHaveCount(0);
        await expect(page.getByRole("button", { name: /^Remove/ })).toHaveCount(0);
        await expect(page.getByRole("button", { name: /Disconnect/ })).toHaveCount(0);
        await picture(page, name("older"));
      });

      test("#3635: today's attempts across the accounts, newest first, and none", async ({
        page,
      }) => {
        await connections(page, "granted", theme);
        await page.getByRole("button", { name: "Activity", exact: true }).click();
        await expect(title(page)).toHaveText("Activity");
        await expect(title(page)).toBeFocused();
        const activity = page.getByTestId("connections-activity");
        await expect(
          activity.getByText("Only you can see this. It leaves out what was read or written."),
        ).toBeVisible();
        // The line under the title is whole: nothing above it cuts it off.
        const cut = await activity.getByText("Only you can see this.").evaluate((line) => {
          const body = line.closest(".b-section-body")!.getBoundingClientRect();
          return line.getBoundingClientRect().top < body.top;
        });
        expect(cut).toBe(false);
        const rows = activity.getByTestId("access-today").getByRole("listitem");
        await expect(rows).toHaveCount(2);
        await expect(rows.first()).toContainText("Pip · Read Gmail");
        await expect(rows.first()).toContainText("Refused");
        await expect(rows.last()).toContainText("Otto · Read calendar");
        await expect(rows.last()).toContainText("Allowed");
        await picture(page, name("activity"));

        await connections(page, "quiet", theme);
        await page.getByRole("button", { name: "Activity", exact: true }).click();
        const empty = page.getByTestId("activity-empty");
        await expect(empty).toContainText("No activity today");
        await expect(empty).toContainText("Allowed and refused actions will appear here.");
        await picture(page, name("activity-empty"));
      });

      test("#4177: Activity says an email may have gone and what to do, and whose press was refused", async ({
        page,
      }) => {
        await connections(page, "pressed", theme);
        await page.getByRole("button", { name: "Activity", exact: true }).click();
        const rows = page.getByTestId("access-today").getByRole("listitem");
        await expect(rows).toHaveCount(4);
        await expect(rows.first()).toContainText("Kitchen iPad · Send Pip's email");
        await expect(rows.first()).toContainText("Refused");
        await expect(rows.nth(1)).toContainText("Pip · Send email");
        await expect(rows.nth(1)).toContainText("Not confirmed");
        await expect(rows.nth(1)).toContainText(
          "Gmail didn't say whether it went, so check Sent in Gmail before sending it again.",
        );
        await picture(page, name("activity-sends"));
      });
    });
  }
}

test.describe("Connections at phone width, with a long bot name", () => {
  test.use({ ...contextFor(SIZES.find((each) => each.phone)!), reducedMotion: "reduce" });

  test("#3689: the three permissions keep their places and are all in view, also in an account that offers only the calendar", async ({
    page,
  }) => {
    await connections(page, "calendar", "dark", "&google=mail");
    const shown = await account(page, "desk@example.com");
    const switches = ["Read Gmail", "Save drafts", "Read calendar"].map((name) =>
      shown.getByRole("switch", { name, exact: true }),
    );
    await tab(page, "The allotment society's newsletter helper").click();
    /** What around the panel a person could scroll sideways, if anything, beside the bot tabs. */
    const sideways = () =>
      shown.evaluate((panel) => {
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

    await shown.getByRole("button", { name: "Switch, desk@example.com" }).click();
    await page
      .getByTestId("connections-accounts")
      .getByRole("button", { name: "club@example.com" })
      .click();
    await expect(shown.getByTestId("access-address")).toHaveText("club@example.com");
    await tab(page, "The allotment society's newsletter helper").click();
    await expect(switches[0]!).toBeDisabled();
    await expect(switches[1]!).toBeDisabled();
    await expect(switches[2]!).toBeEnabled();
    await expect(shown.getByText("This account doesn't give this permission.")).toHaveCount(2);
    expect(await places()).toEqual(before);

    // By the keyboard, the one that can be turned on.
    await switches[2]!.focus();
    await page.keyboard.press("Space");
    await expect(switches[2]!).toHaveAttribute("aria-checked", "true");
  });

  test("#4249: the bot tabs scroll sideways with the chosen one in view, and the arrow keys, Home and End move", async ({
    page,
  }) => {
    await connections(page, "on");
    await account(page, "desk@example.com");
    const tabs = page.getByRole("tablist", { name: "Bot" });
    const all = tabs.getByRole("tab");
    const count = await all.count();
    expect(count).toBeGreaterThan(2);
    const scrolls = await tabs.evaluate((list) => list.scrollWidth > list.clientWidth);
    expect(scrolls).toBe(true);
    /** The selected tab is inside the row's visible part. */
    const inView = () =>
      tabs.evaluate((list) => {
        const chosen = list.querySelector('[aria-selected="true"]')!.getBoundingClientRect();
        const box = list.getBoundingClientRect();
        return chosen.left >= box.left - 1 && chosen.right <= box.right + 1;
      });
    await all.first().focus();
    await page.keyboard.press("End");
    await expect(all.last()).toHaveAttribute("aria-selected", "true");
    await expect(all.last()).toBeFocused();
    expect(await inView()).toBe(true);
    await page.keyboard.press("Home");
    await expect(all.first()).toHaveAttribute("aria-selected", "true");
    await expect(all.first()).toBeFocused();
    expect(await inView()).toBe(true);
    await page.keyboard.press("ArrowLeft");
    await expect(all.last()).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("ArrowRight");
    await expect(all.first()).toHaveAttribute("aria-selected", "true");
    await expect(all.first()).toBeFocused();
  });
});

test("#3635: a refused change says why and leaves the switch as it was", async ({ page }) => {
  await connections(page, "failing");
  const shown = await account(page, "desk@example.com");
  await tab(page, "Otto").click();
  const gmail = shown.getByRole("switch", { name: "Read Gmail", exact: true });
  await gmail.click();
  await expect(shown.getByRole("alert")).toHaveText("The bot or account has changed.");
  await expect(gmail).toHaveAttribute("aria-checked", "false");
});

test("#4249: a switch acts as it is pressed, on and off, with no question", async ({ page }) => {
  await connections(page, "on");
  const shown = await account(page, "desk@example.com");
  await tab(page, "Pip").click();
  const drafts = shown.getByRole("switch", { name: "Save drafts", exact: true });
  await drafts.click();
  await expect(drafts).toHaveAttribute("aria-checked", "true");
  await expect(drafts).toBeFocused();
  await expect(shown.getByRole("button", { name: "Remove Pip's access" })).toBeVisible();
  await drafts.click();
  await expect(drafts).toHaveAttribute("aria-checked", "false");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  await expect(drafts).toBeFocused();
  await expect(
    shown.getByText("Everything here starts off. Choose only what Pip needs."),
  ).toBeVisible();
});

test("#4249: Remove asks first, then takes the bot's access, and the keyboard goes to the bot's tab", async ({
  page,
}) => {
  await connections(page, "alone");
  const shown = await account(page, "desk@example.com");
  // One account: no Switch. Otto holds access, so the page opens on Otto, and "…" has Remove.
  await expect(shown.getByRole("button", { name: /^Switch/ })).toHaveCount(0);
  await expect(tab(page, "Otto")).toHaveAttribute("aria-selected", "true");
  await page.getByRole("button", { name: "Manage Google" }).click();
  const more = page.getByTestId("connections-more");
  await expect(more.getByRole("heading", { name: "Google accounts" })).toHaveCount(0);
  await more.getByRole("button", { name: /^Remove Otto's access/ }).click();
  const ask = page.getByTestId("confirm");
  await expect(ask.getByRole("heading")).toHaveText("Remove Otto's access?");
  await ask.getByRole("button", { name: "Remove access" }).click();
  await expect(ask).toHaveCount(0);
  await expect(shown.getByRole("switch", { name: "Read calendar", exact: true })).toHaveAttribute(
    "aria-checked",
    "false",
  );
  // Nothing left in "…": it goes.
  await expect(page.getByRole("button", { name: "Manage Google" })).toHaveCount(0);
  await expect(
    shown.getByText("Everything here starts off. Choose only what Otto needs."),
  ).toBeVisible();

  // From the page's own Remove, the keyboard goes to Otto's tab once the button is gone.
  await shown.getByRole("switch", { name: "Read Gmail", exact: true }).click();
  const remove = shown.getByRole("button", { name: "Remove Otto's access", exact: true });
  await remove.click();
  await page.getByTestId("confirm").getByRole("button", { name: "Remove access" }).click();
  await expect(remove).toHaveCount(0);
  await expect(tab(page, "Otto")).toBeFocused();
});

test("#4249: each page's title takes the keyboard, Escape goes back one level, and the keyboard returns to what opened the page", async ({
  page,
}) => {
  await connections(page, "granted");
  await account(page, "desk@example.com");
  await expect(page.getByRole("button", { name: "Back to Connections" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(title(page)).toHaveText("Connections");
  await expect(row(page, "desk@example.com")).toBeFocused();

  await page.getByRole("button", { name: "Activity", exact: true }).click();
  await expect(title(page)).toHaveText("Activity");
  await expect(title(page)).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(title(page)).toHaveText("Connections");
  await expect(page.getByRole("button", { name: "Activity", exact: true })).toBeFocused();

  // A card over the page goes first, and the page stays.
  await account(page, "desk@example.com");
  await page.getByRole("button", { name: "Manage Google" }).click();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("connections-more")).toHaveCount(0);
  await expect(title(page)).toHaveText("Google");
  await expect(page.getByRole("button", { name: "Manage Google" })).toBeFocused();
});

test("#4249: Activity names an account it couldn't read, shows the others, and reads again on Try again", async ({
  page,
}) => {
  await connections(page, "unreadable");
  await page.getByRole("button", { name: "Activity", exact: true }).click();
  const activity = page.getByTestId("connections-activity");
  await expect(activity.getByTestId("activity-failed")).toHaveText(
    "Today's activity on club@example.com couldn't be read.",
  );
  await expect(activity.getByTestId("access-today").getByRole("listitem")).toHaveCount(2);
  await activity.getByRole("button", { name: "Try again" }).click();
  await expect(activity.getByTestId("activity-failed")).toBeVisible();
  await expect(activity.getByTestId("access-today").getByRole("listitem")).toHaveCount(2);
  // One bot's attempts alone.
  await pickFrom(page.getByRole("button", { name: "Bot: All bots" }), "Otto");
  await expect(activity.getByTestId("access-today").getByRole("listitem")).toHaveCount(1);
  await expect(activity.getByTestId("access-today")).toContainText("Otto · Read calendar");
});

/** The engine's record changes while the page is open: its accounts, or its bots. */
const record = (
  page: Page,
  change: { accounts?: "none" | "back" | "no access"; without?: string; allBots?: true },
) =>
  page.evaluate(({ accounts, without, allBots }) => {
    type State = {
      bots: { id: string }[];
      connections?: { reviewed: number; accounts: { bots: unknown[] }[] };
    };
    const held = window as unknown as {
      clawtrateFixture: { setState(change: (state: State) => State): void };
      was?: State["connections"];
      bots?: State["bots"];
    };
    held.clawtrateFixture.setState((state) => {
      const { connections, ...rest } = state;
      if (accounts === "none") held.was = connections;
      held.bots ??= state.bots;
      const now =
        accounts === "none"
          ? undefined
          : accounts === "back"
            ? held.was
            : accounts === "no access" && connections
              ? { ...connections, accounts: connections.accounts.map((e) => ({ ...e, bots: [] })) }
              : connections;
      return {
        ...rest,
        bots: allBots ? held.bots : state.bots.filter((bot) => bot.id !== without),
        ...(now && { connections: now }),
      };
    });
  }, change);

const section = (page: Page, name: string) =>
  settingsPage(page).getByRole("button", { name, exact: true });

/** What Settings' live region says from now on, one entry each time it speaks. */
const listen = async (page: Page) => {
  await page.getByTestId("b-announcer").evaluate((region) => {
    const said: string[] = [];
    Object.assign(window, { said });
    new MutationObserver(() => {
      if (region.textContent) said.push(region.textContent);
    }).observe(region, { childList: true, characterData: true, subtree: true });
  });
  return () => page.evaluate(() => (window as unknown as { said: string[] }).said);
};

test("#5910: the page keeps waiting for a choice, whatever bots come and go, and says it once", async ({
  page,
}) => {
  await connections(page, "on");
  const shown = await account(page, "desk@example.com");
  const said = await listen(page);
  await tab(page, "Pip").click();
  await record(page, { without: "pip" });
  const waits = shown.getByTestId("access-bot-gone");
  const tabs = shown.getByRole("tab");
  await expect(waits).toBeVisible();
  await expect(tabs.first()).toBeFocused();
  // The tab with the keyboard goes too: the keyboard is on the next.
  await record(page, { without: "main" });
  await expect(tab(page, "main")).toHaveCount(0);
  await expect(tabs.first()).toBeFocused();
  // A bot of the same id later isn't the one chosen.
  await record(page, { allBots: true });
  await expect(tab(page, "Pip")).toBeVisible();
  await expect(shown.getByRole("tab", { selected: true })).toHaveCount(0);
  await expect(shown.getByRole("switch")).toHaveCount(0);
  // The keyboard stayed on the tab it was on, now the second, and leaves it only as that goes.
  await expect(tab(page, "Juniper")).toBeFocused();
  await record(page, { without: "clawtrate-main-bot" });
  await expect(tab(page, "Juniper")).toHaveCount(0);
  await expect(tabs.first()).toBeFocused();
  // Another section and back, and the accounts gone and back as on a reconnect.
  await section(page, "General").click();
  await expect(shown).toBeHidden();
  await section(page, "Connections").click();
  await expect(waits).toBeVisible();
  await record(page, { accounts: "none" });
  await expect(waits).toHaveCount(0);
  await record(page, { accounts: "back" });
  await expect(waits).toBeVisible();
  expect(await said()).toEqual(["That bot is gone. Choose another."]);
  // The arrows go on from the tab with the keyboard, though none is chosen.
  await tabs.nth(1).focus();
  await page.keyboard.press("ArrowRight");
  await expect(tabs.nth(2)).toHaveAttribute("aria-selected", "true");
  await expect(tabs.nth(2)).toBeFocused();
  expect(await allowed(page)).toEqual([]);
});

test("#5910: a bot that goes while another section is open is said on the way back, and a keyboard on none of it stays", async ({
  page,
}) => {
  await connections(page, "on");
  const shown = await account(page, "desk@example.com");
  const said = await listen(page);
  await tab(page, "Pip").click();
  await section(page, "General").click();
  await expect(shown).toBeHidden();
  await record(page, { without: "pip" });
  await expect(title(page)).toBeFocused();
  expect(await said()).toEqual([]);
  await section(page, "Connections").click();
  await expect(shown.getByTestId("access-bot-gone")).toBeVisible();
  await expect.poll(said).toEqual(["That bot is gone. Choose another."]);
  // The next one goes while nothing on the page has the keyboard.
  await tab(page, "main").click();
  await tab(page, "main").blur();
  await record(page, { without: "main" });
  await expect(shown.getByTestId("access-bot-gone")).toBeVisible();
  await expect.poll(async () => (await said()).length).toBe(2);
  await expect(page.locator("body")).toBeFocused();
  // One that goes behind an open card is said once the card is closed.
  await tab(page, "Juniper").click();
  await shown.getByRole("button", { name: "Switch, desk@example.com" }).click();
  const accounts = page.getByTestId("connections-accounts");
  await expect(accounts).toBeVisible();
  await record(page, { without: "clawtrate-main-bot" });
  await expect(shown.getByTestId("access-bot-gone")).toBeVisible();
  // The region speaks on the next frame.
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => setTimeout(done))));
  expect(await said()).toHaveLength(2);
  await accounts.getByRole("button", { name: "Close" }).click();
  await expect(accounts).toHaveCount(0);
  await expect.poll(async () => (await said()).length).toBe(3);
});

test("#5910: another engine's accounts open on their list, with no bot chosen from the one before", async ({
  page,
}) => {
  await connections(page, "on");
  const shown = await account(page, "desk@example.com");
  await tab(page, "Pip").click();
  await page.evaluate(() => {
    type State = { connection: { gatewayId: string | null } };
    const { clawtrateFixture } = window as unknown as {
      clawtrateFixture: { setState(change: (state: State) => State): void };
    };
    clawtrateFixture.setState((state) => ({
      ...state,
      connection: { ...state.connection, gatewayId: "another-engine" },
    }));
  });
  await expect(shown).toHaveCount(0);
  await expect(row(page, "desk@example.com")).toBeVisible();
  await account(page, "desk@example.com");
  await expect(tab(page, "main")).toHaveAttribute("aria-selected", "true");
});

/** The bots that were given access, in the order asked. */
const allowed = (page: Page) =>
  page.evaluate(() =>
    (
      window as unknown as { clawtrateFixture: { sent: { type: string; botId?: string }[] } }
    ).clawtrateFixture.sent
      .filter((command) => command.type === "setGoogleAccess")
      .map((command) => command.botId),
  );

test("#4249: a bot whose allowed access stopped working has no face on the list, and its access can still be removed", async ({
  page,
}) => {
  await connections(page, "stale");
  await expect(row(page, "desk@example.com")).toContainText("No access");
  await expect(row(page, "desk@example.com").getByRole("img")).toHaveCount(0);
  const shown = await account(page, "desk@example.com");
  await expect(tab(page, "Otto")).toHaveAttribute("aria-selected", "true");
  await expect(shown.getByRole("button", { name: "Remove Otto's access" })).toBeVisible();
  // Turned on again, it has access: its face is back.
  await shown.getByRole("switch", { name: "Read calendar", exact: true }).click();
  await page.getByRole("button", { name: "Back to Connections" }).click();
  await expect(
    row(page, "desk@example.com").getByRole("img", { name: "Otto has access" }),
  ).toBeVisible();
});

test("#4249: each account's row carries its address in its name", async ({ page }) => {
  await connections(page, "on");
  const list = page.getByTestId("connections");
  for (const address of ["desk@example.com", "club@example.com"])
    await expect(
      list.getByRole("button", { name: `Google, ${address} No access`, exact: true }),
    ).toHaveCount(1);
});

test('#4249: the keyboard on "…" goes to the bot\'s tab once nothing is left in it', async ({
  page,
}) => {
  await connections(page, "alone");
  await account(page, "desk@example.com");
  const more = page.getByRole("button", { name: "Manage Google" });
  await more.click();
  await page.keyboard.press("Escape");
  await expect(more).toBeFocused();
  await record(page, { accounts: "no access" });
  await expect(more).toHaveCount(0);
  await expect(tab(page, "Otto")).toBeFocused();
});

for (const [card, open] of [
  ["connections-more", "Manage Google"],
  ["connections-accounts", "Switch, desk@example.com"],
] as const)
  test(`#4249: a card over the page (${card}) goes with the accounts, and stays gone when they're back`, async ({
    page,
  }) => {
    await connections(page, "granted");
    await account(page, "desk@example.com");
    await page.getByRole("button", { name: open }).click();
    await expect(page.getByTestId(card)).toBeVisible();
    await record(page, { accounts: "none" });
    await expect(page.getByTestId(card)).toHaveCount(0);
    await record(page, { accounts: "back" });
    await expect(page.getByTestId("access-address")).toHaveText("desk@example.com");
    await expect(page.getByTestId(card)).toHaveCount(0);
  });

test("#4249: Activity shows every bot's attempts once the bot chosen is removed", async ({
  page,
}) => {
  await connections(page, "granted");
  await page.getByRole("button", { name: "Activity", exact: true }).click();
  const rows = page.getByTestId("access-today").getByRole("listitem");
  await pickFrom(page.getByRole("button", { name: "Bot: All bots" }), "Pip");
  await expect(rows).toHaveCount(1);
  await record(page, { without: "pip" });
  await expect(page.getByRole("button", { name: "Bot: All bots" })).toBeVisible();
  await expect(rows).toHaveCount(2);
});

test("#4249: sending on Ask shows as Ask, says who approves, and today's emails are in Activity", async ({
  page,
}) => {
  await connections(page, "asking");
  await expect(
    row(page, "desk@example.com").getByRole("img", { name: "Pip has access" }),
  ).toBeVisible();
  const shown = await account(page, "desk@example.com");
  await expect(tab(page, "Pip")).toHaveAttribute("aria-selected", "true");
  await expect(shown.getByTestId("access-send")).toHaveText("Ask");
  await expect(shown.getByText("Requires your approval every time.")).toBeVisible();
  await expect(shown.getByText("Not available yet.")).toHaveCount(0);
  await expect(
    shown.getByText("Only the person who connected this account can approve an email."),
  ).toBeVisible();
  await tab(page, "Otto").click();
  await expect(shown.getByTestId("access-send")).toHaveText("Off");
  await page.getByRole("button", { name: "Back to Connections" }).click();
  await page.getByRole("button", { name: "Activity", exact: true }).click();
  const rows = page.getByTestId("access-today").getByRole("listitem");
  await expect(rows).toHaveCount(3);
  await expect(rows.first()).toContainText("Pip · Send email");
  await expect(rows.first()).toContainText("Refused");
});

test("#4249: Activity lists a bot's try on an account that isn't connected, without what the bot called it", async ({
  page,
}) => {
  await connections(page, "guessed");
  await page.getByRole("button", { name: "Activity", exact: true }).click();
  const rows = page.getByTestId("access-today").getByRole("listitem");
  await expect(rows).toHaveCount(3);
  await expect(rows.first()).toContainText("Pip · Read Gmail");
  await expect(rows.first()).toContainText("An account that isn't connected · ");
  await expect(rows.first()).toContainText("Refused");
});

test("#3635: someone who isn't the owner has no accounts, so Settings offers no Connections", async ({
  page,
}) => {
  await openFixture(page, `scene=main&${OTTO_DISK}&panel=closed&engine=on&access=admin`);
  await page.keyboard.press("ControlOrMeta+,");
  const settings = settingsPage(page);
  await expect(settings.getByRole("button", { name: "Appearance", exact: true })).toBeVisible();
  await expect(settings.getByRole("button", { name: "Connections", exact: true })).toHaveCount(0);
});

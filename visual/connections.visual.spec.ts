// Settings › Connections on the engine's owner (#3635, #4249), in the fixture's stand-in accounts
// (apps/desktop/src/fixture/connections.ts): the list of accounts with what each needs and the
// bots with access; an account's page with access and without, a tab for each bot; its "…",
// Switch and the question before Remove; the account's other states in the permissions' place;
// and Activity, with attempts and without. Wide and at phone width, dark and light.

import { test, type Locator, type Page } from "@playwright/test";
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
        const calendar = shown.getByRole("switch", { name: "Read calendar" });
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
        const calendar = shown.getByRole("switch", { name: "Read calendar" });
        await expect(calendar).toHaveAttribute("aria-checked", "true");
        await expect(shown.getByRole("switch", { name: "Read Gmail" })).toHaveAttribute(
          "aria-checked",
          "false",
        );
        await expect(shown.getByText("Not available yet.")).toBeVisible();
        const remove = shown.getByRole("button", {
          name: "Remove Otto's access, desk@example.com",
          exact: true,
        });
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
        const calendar = shown.getByRole("switch", { name: "Read calendar" });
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

      test("#6358: a page with no account to show says so in its middle, with nothing to press", async ({
        page,
      }) => {
        await connections(page, "on", theme);
        const shown = await account(page, "desk@example.com");
        await withoutAccounts(page, "viewer");
        await expect(shown).toHaveText("Google accounts are only shown on Devbox.");
        await expect(page.getByRole("button", { name: "Manage Google" })).toHaveCount(0);
        const at = await shown.evaluate((line) => {
          const words = document.createRange();
          words.selectNodeContents(line);
          const { left, right, top, bottom } = words.getBoundingClientRect();
          const body = line.closest(".b-section-body")!.getBoundingClientRect();
          return {
            aside: Math.abs((left + right) / 2 - (body.left + body.right) / 2),
            // The body's space above and below its content differs by 20.
            off: Math.abs((top + bottom) / 2 - (body.top + body.bottom) / 2),
          };
        });
        expect(at.aside).toBeLessThan(12);
        expect(at.off).toBeLessThan(12);
        await picture(page, name("not-shown"));
      });
    });
  }
}

type Fixture = {
  clawtrateFixture: {
    invoke: (command: BridgeCommand) => Promise<unknown>;
    sent: BridgeCommand[];
    setState: (change: (state: ClawtrateState) => ClawtrateState) => void;
  };
};

/** The accounts go from the state while their page is open, and why. */
const withoutAccounts = (
  page: Page,
  why: "offline" | "waiting" | "none" | "viewer" | "own computer",
) =>
  page.evaluate((reason) => {
    const { clawtrateFixture } = window as unknown as Fixture;
    clawtrateFixture.setState((state) => {
      const { connections: _accounts, ...rest } = state;
      const owner = reason === "waiting" || reason === "none";
      return {
        ...rest,
        connection: {
          ...state.connection,
          ...(reason === "offline" && { status: "reconnecting" as const }),
          ...(reason === "own computer" && { computer: "this Mac" }),
          googleAccounts: true,
          scopes: owner ? ["read", "operate", "owner"] : ["read", "operate"],
          // Its owner could connect one, which is Add app's to do.
          ...(reason === "none" && { google: { groups: ["calendar" as const], disconnect: true } }),
        },
        discovery: {
          ...state.discovery,
          tasksRead: reason === "waiting" ? null : state.discovery.tasksRead,
        },
        ...(reason === "none" && { connections: { reviewed: 2, accounts: [] } }),
      };
    });
  }, why);

for (const [why, says] of [
  ["offline", "Not connected"],
  ["waiting", "Loading…"],
  ["none", "No Google account is connected."],
  ["viewer", "Google accounts are only shown on Devbox."],
  ["own computer", "Google accounts aren't shown here."],
] as const)
  test(`#6358: Google's page says why it has no account to show: ${why}`, async ({ page }) => {
    await connections(page, "granted");
    const shown = await account(page, "desk@example.com");
    await expect(page.getByRole("button", { name: "Manage Google" })).toBeVisible();
    await withoutAccounts(page, why);
    await expect(shown).toHaveText(says);
    await expect(shown.getByRole("switch")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Manage Google" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Back to Connections" })).toBeVisible();
  });

test.describe("Connections at phone width, with a long bot name", () => {
  test.use({ ...contextFor(SIZES.find((each) => each.phone)!), reducedMotion: "reduce" });

  test("#3689: the three permissions keep their places and are all in view, also in an account that offers only the calendar", async ({
    page,
  }) => {
    await connections(page, "calendar", "dark", "&google=mail,calendar");
    const shown = await account(page, "desk@example.com");
    const switches = ["Read Gmail", "Save drafts", "Read calendar"].map((name) =>
      shown.getByRole("switch", { name }),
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
    /** Where each control is; each in view across, one under the other, and nothing to scroll to. */
    const places = async (controls: Locator[]) => {
      const at = await Promise.all(controls.map((each) => each.boundingBox()));
      for (const box of at) {
        expect(box!.x).toBeGreaterThanOrEqual(0);
        expect(box!.x + box!.width).toBeLessThanOrEqual(page.viewportSize()!.width);
      }
      expect(at.map((box) => box!.y)).toEqual(at.map((box) => box!.y).sort((a, b) => a - b));
      expect(await sideways()).toBeNull();
      return at.map((box) => Math.round(box!.x));
    };
    const before = await places(switches);
    for (const each of switches) await expect(each).toBeEnabled();

    await shown.getByRole("button", { name: "Switch, desk@example.com" }).click();
    await page
      .getByTestId("connections-accounts")
      .getByRole("button", { name: "club@example.com" })
      .click();
    await expect(shown.getByTestId("access-address")).toHaveText("club@example.com");
    await tab(page, "The allotment society's newsletter helper").click();
    // Gmail's two can be added there, each in its switch's place.
    const adds = ["Read Gmail", "Save drafts"].map((name) =>
      shown.getByRole("button", { name: `Add permission, ${name}` }),
    );
    for (const each of adds) await expect(each).toBeVisible();
    await expect(switches[2]!).toBeEnabled();
    await expect(shown.getByText("This account doesn't give this permission.")).toHaveCount(2);
    expect((await places([...adds, switches[2]!]))[2]).toBe(before[2]);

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
  const gmail = shown.getByRole("switch", { name: "Read Gmail" });
  await gmail.click();
  await expect(shown.getByRole("alert")).toHaveText("The bot or account has changed.");
  await expect(gmail).toHaveAttribute("aria-checked", "false");
});

test("#4249: a switch acts as it is pressed, on and off, with no question", async ({ page }) => {
  await connections(page, "on");
  const shown = await account(page, "desk@example.com");
  await tab(page, "Pip").click();
  const drafts = shown.getByRole("switch", { name: "Save drafts" });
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
  await expect(shown.getByRole("switch", { name: "Read calendar" })).toHaveAttribute(
    "aria-checked",
    "false",
  );
  // Nothing left in "…": it goes.
  await expect(page.getByRole("button", { name: "Manage Google" })).toHaveCount(0);
  await expect(
    shown.getByText("Everything here starts off. Choose only what Otto needs."),
  ).toBeVisible();

  // From the page's own Remove, the keyboard goes to Otto's tab once the button is gone.
  await shown.getByRole("switch", { name: "Read Gmail" }).click();
  const remove = shown.getByRole("button", {
    name: "Remove Otto's access, desk@example.com",
    exact: true,
  });
  await remove.click();
  await page.getByTestId("confirm").getByRole("button", { name: "Remove access" }).click();
  await expect(remove).toHaveCount(0);
  await expect(tab(page, "Otto")).toBeFocused();
});

test("#5881: Activity takes the keyboard before the first Google account and Back returns it to the button", async ({
  page,
}) => {
  await connections(page, "none", "dark", "&google=calendar&services=offered");
  const activity = page.getByRole("button", { name: "Activity", exact: true });
  await activity.click();
  await expect(title(page)).toHaveText("Activity");
  await expect(title(page)).toBeFocused();
  const empty = page.getByTestId("activity-empty");
  await expect(empty).toContainText("No activity today");
  await expect(empty).toContainText("Allowed and refused actions will appear here.");
  await page.getByRole("button", { name: "Back to Connections" }).click();
  await expect(title(page)).toHaveText("Connections");
  await expect(activity).toBeFocused();

  await connections(page, "none", "dark", "&google=off&services=offered");
  await expect(activity).toHaveCount(0);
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

/** From now on club's attempts come only as `answer` says, and `asked` counts how often they were. */
async function clubWaits(page: Page) {
  await page.evaluate(() => {
    const at = window as unknown as Fixture & { waits: ((ok: boolean) => void)[] };
    const { clawtrateFixture: host } = at;
    const invoke = host.invoke.bind(host);
    at.waits = [];
    host.invoke = async (command) => {
      if (command.type !== "readGoogleActivity" || command.connectionId !== "account-club")
        return command.type === "readGoogleSendActivity" ? [] : invoke(command);
      if (await new Promise<boolean>((done) => at.waits.push(done))) return [];
      throw new Error("This isn't available yet.");
    };
  });
  type Waits = { waits: ((ok: boolean) => void)[] };
  return {
    asked: () => page.evaluate(() => (window as unknown as Waits).waits.length),
    answer: (ok: boolean) =>
      page.evaluate((yes) => (window as unknown as Waits).waits.at(-1)!(yes), ok),
  };
}

test("#6358: Try again keeps the keyboard, asks once, and says once what came of it", async ({
  page,
}) => {
  await connections(page, "unreadable");
  await page.getByRole("button", { name: "Activity", exact: true }).click();
  const activity = page.getByTestId("connections-activity");
  const again = activity.getByRole("button", { name: "Try again" });
  const line = activity.getByTestId("activity-failed");
  const failed = "Today's activity on club@example.com couldn't be read.";
  await expect(line).toHaveText(failed);
  await expect(activity.getByText(/^Updated at/)).toHaveCount(0);
  const club = await clubWaits(page);
  const said = await listen(page);

  await again.focus();
  await page.keyboard.press("Enter");
  await expect(line).toHaveText("Reading today's activity…");
  await expect(again).toHaveAttribute("aria-busy", "true");
  await page.keyboard.press("Enter");
  await expect(again).toBeFocused();
  await expect(activity.getByTestId("access-today").getByRole("listitem")).toHaveCount(2);
  expect(await club.asked()).toBe(1);
  await club.answer(false);
  await expect(line).toHaveText(failed);
  await expect(again).toBeFocused();
  await expect.poll(said).toEqual([failed]);

  await page.keyboard.press("Enter");
  await expect.poll(club.asked).toBe(2);
  await club.answer(true);
  await expect(again).toHaveCount(0);
  await expect(activity.getByText("Updated at 5:40 PM", { exact: true })).toBeVisible();
  await expect(activity.getByRole("heading", { name: "Today" })).toBeFocused();
  await expect.poll(said).toEqual([failed, "Updated at 5:40 PM"]);
});

test("#6358: a keyboard that left Try again stays where it went", async ({ page }) => {
  await connections(page, "unreadable");
  await page.getByRole("button", { name: "Activity", exact: true }).click();
  const again = page.getByRole("button", { name: "Try again" });
  await expect(again).toBeVisible();
  const club = await clubWaits(page);
  await again.click();
  const filter = page.getByRole("button", { name: "Bot: All bots" });
  await filter.focus();
  await expect.poll(club.asked).toBe(1);
  await club.answer(true);
  await expect(again).toHaveCount(0);
  await expect(filter).toBeFocused();
});

test("#6358: each row of an account says its address once, with what it needs after it", async ({
  page,
}) => {
  await connections(page, "on");
  const desk = row(page, "desk@example.com");
  await expect(desk).toHaveAccessibleName("Google, desk@example.com No access");
  await expect(desk).toHaveAccessibleDescription("");
  const club = row(page, "club@example.com");
  await expect(club).toHaveAccessibleName("Google, club@example.com No access");
  await expect(club).toHaveAccessibleDescription("Waiting to confirm");
  await expect(club.locator(".sp-line")).toHaveText("club@example.com · Waiting to confirm");
});

test("#6358: what became of a change names its permission, its bot and its account", async ({
  page,
}) => {
  await connections(page, "on");
  const shown = await account(page, "desk@example.com");
  await tab(page, "Pip").click();
  const said = page.getByTestId("b-announcer");
  const calendar = shown.getByRole("switch", {
    name: "Read calendar, Pip, desk@example.com",
    exact: true,
  });
  await calendar.click();
  await expect(said).toHaveText("Read calendar allowed for Pip on desk@example.com.");
  await calendar.click();
  await expect(said).toHaveText("Read calendar off for Pip on desk@example.com.");
  await calendar.click();
  await shown
    .getByRole("button", { name: "Remove Pip's access, desk@example.com", exact: true })
    .click();
  await page.getByTestId("confirm").getByRole("button", { name: "Remove access" }).click();
  await expect(said).toHaveText("Pip's access to desk@example.com removed");
});

const LONG = "The harbour society's newsletter helper";

/** Pip and Otto have names that differ only at their end. */
const longNames = (page: Page) =>
  page.evaluate((long) => {
    (window as unknown as Fixture).clawtrateFixture.setState((state) => ({
      ...state,
      bots: state.bots.map((bot) =>
        bot.id === "pip"
          ? { ...bot, name: `${long} one` }
          : bot.id === "otto"
            ? { ...bot, name: `${long} two` }
            : bot,
      ),
    }));
  }, LONG);

/** `words` are cut off nowhere, and stand inside the control they name. */
const whole = (words: Locator) =>
  words.evaluate((at) => {
    const range = document.createRange();
    range.selectNodeContents(at);
    const text = range.getBoundingClientRect();
    const box = at.closest("button")!.getBoundingClientRect();
    return (
      at.scrollWidth <= at.clientWidth &&
      text.left >= box.left - 1 &&
      text.right <= box.right + 1 &&
      text.top >= box.top - 1 &&
      text.bottom <= box.bottom + 1
    );
  });

/** No word of `words` goes on in the next line. */
const unbroken = (words: Locator) =>
  words.evaluate((at) =>
    [...at.firstChild!.textContent!.matchAll(/\S+/g)].every(({ 0: word, index }) => {
      const range = document.createRange();
      range.setStart(at.firstChild!, index);
      range.setEnd(at.firstChild!, index + word.length);
      return range.getClientRects().length === 1;
    }),
  );

test.describe("Long bot names at phone width", () => {
  test.use(contextFor(SIZES.find((each) => each.phone)!));

  for (const width of [390, 320])
    test(`#6358: ${width} wide, a long bot name is whole on the tab and each choice that have the keyboard`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 844 });
      await connections(page, "on", "dark", "&google=mail,calendar");
      await longNames(page);
      await account(page, "desk@example.com");
      const one = tab(page, `${LONG} one`);
      const words = one.locator("span").last();
      await expect(words).toHaveAttribute("title", `${LONG} one`);
      await one.click();
      await page.keyboard.press("ArrowLeft");
      await page.keyboard.press("ArrowRight");
      await expect(one).toBeFocused();
      await expect.poll(() => whole(words)).toBe(true);

      await page.getByRole("button", { name: "Back to Connections" }).click();
      await page.getByRole("button", { name: "Activity", exact: true }).click();
      await pickFrom(page.getByRole("button", { name: "Bot: All bots" }), `${LONG} two`);
      const chosenIsWhole = async () => {
        const pick = page.getByRole("button", { name: `Bot: ${LONG} two` });
        const chosen = pick.locator("span").first();
        await expect(chosen).toHaveAttribute("title", `${LONG} two`);
        await page.keyboard.press("Shift+Tab");
        await page.keyboard.press("Tab");
        await expect(pick).toBeFocused();
        await expect.poll(() => whole(chosen)).toBe(true);
      };
      await chosenIsWhole();

      await page.getByRole("button", { name: "Back to Connections" }).click();
      await page.getByRole("button", { name: "Set up a task", exact: true }).click();
      const task = page.getByTestId("connections-task");
      await task.getByRole("button", { name: "Check availability", exact: true }).click();
      const pick = task.getByRole("button", { name: /^Bot: / });
      await pickFrom(pick, `${LONG} two`);
      await chosenIsWhole();
      expect(await unbroken(pick.locator("span").first())).toBe(true);
    });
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
  await shown.getByRole("switch", { name: "Read calendar" }).click();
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

for (const size of SIZES.filter((each) => each.name === "1440" || each.phone)) {
  test.describe(`Save drafts explanation at ${size.name}`, () => {
    test.use({ ...contextFor(size, "dark"), reducedMotion: "reduce" });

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
      // Save drafts' explanation says the same as the row (#6672).
      const about = shown.getByRole("button", { name: "About Save drafts" });
      const note = shown.getByText(/^Google has one permission/);
      await about.click();
      await expect(note).toBeVisible();
      await expect(note).toContainText(
        "An email goes only when Send email is on Ask and you approve that email.",
      );
      await picture(shown, `connections-draft-help-ask-dark-${size.name}.png`);
      await page.keyboard.press("Escape");
      await expect(
        shown.getByText("Only the person who connected this account can approve an email."),
      ).toBeVisible();
      await tab(page, "Otto").click();
      await expect(shown.getByTestId("access-send")).toHaveText("Off");
      await about.click();
      await expect(note).toBeVisible();
      await expect(note).toHaveText(
        "Google has one permission for drafts and sending, so it mentions sending. Save drafts alone never sends: a draft stays in Gmail until you send it.",
      );
      await picture(shown, `connections-draft-help-off-dark-${size.name}.png`);
      await page.keyboard.press("Escape");
      await page.getByRole("button", { name: "Back to Connections" }).click();
      await page.getByRole("button", { name: "Activity", exact: true }).click();
      const rows = page.getByTestId("access-today").getByRole("listitem");
      await expect(rows).toHaveCount(3);
      await expect(rows.first()).toContainText("Pip · Send email");
      await expect(rows.first()).toContainText("Refused");
    });
  });
}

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

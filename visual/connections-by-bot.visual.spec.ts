// Settings › Connections by bot (#4249), in the fixture's stand-in accounts
// (apps/desktop/src/fixture/connections.ts): the choice above the list, a row for each bot with
// what it can use, and a bot's page with a card for each account. Wide and at phone width, dark
// and light.

import { test, type Page } from "@playwright/test";
import type { ClawtrateState } from "../packages/core/src/index.ts";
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
        await expect(desk.getByRole("switch", { name: "Read Gmail", exact: true })).toBeChecked();
        await expect(desk.getByRole("switch", { name: "Read calendar" })).not.toBeChecked();
        await expect(desk.getByRole("button", { name: "Remove Pip's access" })).toBeVisible();
        const club = card(page, "club@example.com");
        await expect(club.getByRole("switch", { name: "Read calendar" })).toBeChecked();
        await expect(club.getByRole("switch", { name: "Read Gmail", exact: true })).toBeDisabled();
        await picture(page, name("bot"));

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
  await expect(desk.getByRole("switch", { name: "Read Gmail", exact: true })).not.toBeChecked();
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

test("#4249: Send email on a bot's page is Off or Ask, as on the account's page", async ({
  page,
}) => {
  await byBot(page, "asking", "dark", "&sendchoice=on");
  await expect(row(page, "Pip")).toContainText("Gmail");
  await bot(page, "Pip");
  const desk = card(page, "desk@example.com");
  const send = desk.getByRole("combobox", { name: "Send email", exact: true });
  await expect(send).toHaveValue("ask");
  await expect(desk.getByText("Only the person who connected this account")).toBeVisible();
  // Drafts off takes sending with it, so it asks first here too.
  await desk.getByRole("switch", { name: "Save drafts", exact: true }).click();
  const both = page.getByTestId("confirm");
  await expect(both.getByRole("heading")).toHaveText("Turn off drafts and sending?");
  await both.getByRole("button", { name: "Cancel" }).click();
  await send.selectOption("off");
  await expect(send).toHaveValue("off");
  await expect(desk.getByRole("switch", { name: "Save drafts", exact: true })).toBeChecked();
});

test("#4249: a bot that's gone while its page is open takes the page with it", async ({ page }) => {
  await byBot(page, "mixed");
  const shown = await bot(page, "Marlow");
  await shown.getByRole("button", { name: "Remove Marlow's access" }).focus();
  await page.evaluate(() => {
    const { clawtrateFixture } = window as unknown as {
      clawtrateFixture: { setState: (change: (state: ClawtrateState) => ClawtrateState) => void };
    };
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

test("#4249: a refused change shows on the card of the account it was for", async ({ page }) => {
  await byBot(page, "failing");
  await bot(page, "Otto");
  const desk = card(page, "desk@example.com");
  const gmail = desk.getByRole("switch", { name: "Read Gmail", exact: true });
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

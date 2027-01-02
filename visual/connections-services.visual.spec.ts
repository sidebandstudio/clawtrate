// Slack and Discord in Settings › Connections (#4187), in the fixture's made-up workspace and server
// (apps/desktop/src/fixture/service-links.ts): their rows on the list, by app and by bot, only while
// a place is kept there; a service's page with its
// links, Change bot, Unlink and "…"; both in Add an app; what lets a bot use its tools and accounts
// from there; why a link ended, with what repairs it; linking from Slack, step by step, and how it
// can end; the direct messages a sign-in to Discord links, and the mention in a channel Slack asks
// for; the place each confirms; a channel with no name, by when it was linked; and the pages of an
// engine that lets a linked bot answer and nothing more. Wide and at phone width, dark and light.

import { test, type Page } from "@playwright/test";
import type { BridgeCommand, ClawtrateState, ServiceLinking } from "../packages/core/src/index.ts";
import {
  contextFor,
  escapeSettings,
  expect,
  openFixture,
  OTTO_DISK,
  picture,
  settingsPage,
  settle,
  SIZES,
} from "./fixture.ts";

const TRANSIT =
  "Messages pass through Clawtrate's server on their way to your computer. It doesn't save or log them.";

const title = (page: Page) => page.locator("#b-section-title");

/** What the address says of Google for each `google`, where that isn't two accounts alone. */
const GOOGLE: Readonly<Record<string, string>> = {
  false: "",
  offered: "&connections=on&google=mail,calendar",
  mixed: "&connections=mixed",
  off: "&connections=none&google=off",
};

/**
 * Settings › Connections open on its list, with Slack and Discord in the scene's state. `says`: how
 * the engine answers, at once unless named. `google`: Google accounts are connected too, and with
 * "offered" another can be, and with "mixed" some bots hold access there; with "off" there is none
 * and none can be; and false is a person the engine shows no accounts.
 */
async function connections(
  page: Page,
  scene: string,
  theme: "dark" | "light",
  {
    says,
    google = true,
  }: {
    says?: "refuse" | "wait" | "late" | "not" | "held";
    google?: boolean | "offered" | "mixed" | "off";
  } = {},
) {
  await openFixture(
    page,
    `scene=main&${OTTO_DISK}&panel=closed&engine=on${GOOGLE[String(google)] ?? "&connections=on"}&services=${scene}${says ? `&servicesay=${says}` : ""}`,
    theme,
  );
  return openConnections(page);
}

async function openConnections(page: Page) {
  await page.keyboard.press("ControlOrMeta+,");
  await settingsPage(page).getByRole("button", { name: "Connections", exact: true }).click();
  const list = page.getByTestId("connections");
  await expect(list).toBeVisible();
  return list;
}

type EngineStep =
  | "back"
  | "mentioned"
  | "expired"
  | "refused"
  | "admin"
  | "made"
  | "answer"
  | "refuse";
/** The engine's next step by itself (apps/desktop/src/fixture/service-links.ts). */
const engineStep = (page: Page, step: EngineStep) =>
  page.evaluate(
    (next) =>
      (window as unknown as { clawtrateServices: (step: EngineStep) => void }).clawtrateServices(
        next,
      ),
    step,
  );

const PERMISSION =
  "Slack will ask to let Clawtrate view your direct messages with it. Clawtrate gets each new one as you send it, and never looks back at older ones.";
/** What to press while Slack's page is open in the browser. */
const PRESS_ALLOW = "Press Allow in your browser, then Go back to Clawtrate.";
const REFUSED = "The engine refused that. Nothing changed.";
/** What a bot that only answers does with files. */
const SEND_FILES = "Send filesIt reads the pictures and text files you attach yourself.";
/** Everything turning on the bot's tools and accounts means, beyond the line on its row. */
const USE_MEANS = [
  "The first use of a connected account in a request asks too.",
  "Once a chat there has run a command or read something another person wrote, Otto can't use your accounts in it. Start a new chat to use them again.",
  "Settings, other bots, saved logins and the computer's screen are never used from there.",
  "Whoever runs your Slack workspace may be able to read this chat.",
];
/** The same in the question, whose first sentence stands without the row. */
const ASK_MEANS = [
  "It asks on your own device before a change, a command, a web address or an email, and the first time a request uses a connected account.",
  ...USE_MEANS.slice(1),
];
/** For the fixture's bot with a long name. */
const READER = "Quartermaster of the Family Calendar and Errands";
const READ_MEANS = [
  `Slack will ask to let Clawtrate view the messages in every public channel it was added to, and the names of public channels. ${READER} reads only #desk: its last messages, and only when you ask something that needs them.`,
  "Messages pass through Clawtrate's server on their way to your computer. It doesn't save or log them.",
];
/** Behind the "i" as well. */
const READ_MORE = `Once ${READER} has read #desk in a chat, it can't use your accounts there. Turning this off stops the reading at once. Slack keeps the permission until Clawtrate is removed there.`;

type Fixture = {
  clawtrateFixture: {
    sent: BridgeCommand[];
    setState: (change: (state: ClawtrateState) => ClawtrateState) => void;
    openLink: (raw: string) => void;
  };
};

/**
 * Otto's link in Slack ends, Otto is removed, the engine no longer lets a link be changed beyond its
 * bot, or it is away with everything it said.
 */
const goes = (page: Page, what: "link" | "bot" | "offer" | "connection") =>
  page.evaluate((gone) => {
    (window as unknown as Fixture).clawtrateFixture.setState((state) => {
      const { serviceLinks, ...rest } = state;
      if (gone === "connection" || !serviceLinks) return rest;
      if (gone === "bot") return { ...state, bots: state.bots.filter(({ id }) => id !== "otto") };
      const links = serviceLinks.links.map((each) =>
        gone === "offer"
          ? { ...each, offers: [] }
          : each.id === "link-slack"
            ? { ...each, trouble: "app-removed" as const }
            : each,
      );
      return { ...state, serviceLinks: { ...serviceLinks, links } };
    });
  }, what);

/** A link the system hands the app. */
const openLink = (page: Page, raw: string) =>
  page.evaluate((link) => (window as unknown as Fixture).clawtrateFixture.openLink(link), raw);

/** The browser's way back while Slack is being linked. */
const BACK = "clawtrate://chat-link?request=request-slack&code=good";

/** The way back of a linking this app doesn't wait for, as any web page can write it. */
const OTHER_BACK = "clawtrate://chat-link?request=engine.one&code=c0de";

/** Every row on the links' card starts its words in one place. */
const aligned = async (page: Page) => {
  const starts = await page
    .getByTestId("service-links")
    .locator(".sp-words")
    .evaluateAll((rows) => rows.map((each) => Math.round(each.getBoundingClientRect().x)));
  expect(starts.length).toBeGreaterThan(1);
  expect(new Set(starts).size).toBe(1);
};

/** What the switches asked the engine for, oldest first. */
const switched = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as Fixture).clawtrateFixture.sent
      .filter(({ type }) => type === "setServiceLinkUse" || type === "setServiceLinkRead")
      .map(({ stamp: _stamp, ...command }: BridgeCommand & { stamp?: unknown }) => command),
  );

/** Every link command sent to the engine. */
const sentTypes = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as Fixture).clawtrateFixture.sent
      .map(({ type }) => type)
      .filter((type) => /ServiceLink|ServiceChannel|unlinkService/.test(type)),
  );

/** A service's row on the list. */
const row = (page: Page, id: string) =>
  page.getByTestId("connections").locator(`[data-page="connection:${id}"]`);

/** An app in Add an app, by its name and what stands beside it. */
const app = (page: Page, name: string) =>
  page.getByTestId("connections-add").getByRole("button", { name, exact: true });
const addApp = (page: Page) => page.getByRole("button", { name: "Add app", exact: true }).click();

/**
 * A service's page, opened from its row or, while nothing is linked there, from Add an app, with
 * the keyboard on its title.
 */
async function service(
  page: Page,
  id: string,
  name: "Slack" | "Discord",
  offered = id === "slack",
) {
  if (!offered) await row(page, id).click();
  else {
    await expect(row(page, id)).toHaveCount(0);
    await addApp(page);
    await app(page, `${name} Connect`).click();
  }
  await settle(page);
  await expect(title(page)).toHaveText(name);
  await expect(title(page)).toBeFocused();
  await expect(page.getByRole("button", { name: "Back to Connections" })).toBeVisible();
}

for (const size of SIZES.filter((each) => each.name === "1440" || each.phone)) {
  for (const theme of ["dark", "light"] as const) {
    test.describe(`Slack and Discord ${theme} ${size.name}`, () => {
      test.use({ ...contextFor(size, theme), reducedMotion: "reduce" });
      const name = (state: string) => `services-${state}-${theme}-${size.name}.png`;

      test("#4187: no engine offers Slack or Discord, so neither shows", async ({ page }) => {
        await openFixture(
          page,
          `scene=main&${OTTO_DISK}&panel=closed&engine=on&connections=on`,
          theme,
        );
        await page.keyboard.press("ControlOrMeta+,");
        await settingsPage(page).getByRole("button", { name: "Connections", exact: true }).click();
        const list = page.getByTestId("connections");
        await expect(list).toBeVisible();
        await expect(list.getByText("Slack")).toHaveCount(0);
        await expect(list.getByText("Discord")).toHaveCount(0);
      });

      test("#4187: the list names each workspace and the bots that answer there", async ({
        page,
      }) => {
        await connections(page, "linked", theme);
        const slack = row(page, "slack:T0HARBOUR");
        await expect(slack).toContainText("Slack");
        await expect(slack).toHaveAccessibleName(/^Slack, Harbour Press/);
        await expect(slack.getByRole("img", { name: /Otto/ })).toBeVisible();
        await expect(slack.locator("img.cx-logo")).toHaveAttribute("alt", "");
        const discord = row(page, "discord");
        await expect(discord).toContainText("#rota");
        await expect(discord.getByRole("img", { name: /Pip/ })).toBeVisible();
        await picture(page, name("list"));
      });

      test("#5454: Discord is one row and one page, with every linked place under Links", async ({
        page,
      }) => {
        await connections(page, "servers", theme);
        const discord = page
          .getByRole("region", { name: "Connections" })
          .locator('[data-page^="connection:discord"]');
        await expect(discord).toHaveCount(1);
        await expect(discord).toHaveAccessibleName(/^Discord, Direct messages and 2 more/);
        await picture(page, name("servers-list"));
        await service(page, "discord", "Discord");
        const linked = page.getByTestId("service-links");
        await expect(linked.locator('[data-testid^="link-"]')).toHaveCount(3);
        await expect(page.getByTestId("link-link-discord-direct")).toContainText(
          "Your direct messages with Clawtrate",
        );
        // Two channels of one name are told apart by their servers, and lead each to its own.
        for (const [link, called, server] of [
          ["link-discord", "Harbour Press", "880000000000000001/880000000000000002"],
          ["link-discord-other", "Night crew", "880000000000000011/880000000000000012"],
        ]) {
          const place = page.getByTestId(`link-${link}`);
          await expect(place).toContainText(`#rota in ${called}`);
          await expect(place.getByRole("link", { name: "Open in Discord" })).toHaveAttribute(
            "href",
            `https://discord.com/channels/${server}`,
          );
        }
        // Nor by hearing one name twice.
        const names = await linked
          .locator("button, a")
          .evaluateAll((all) => all.map((each) => each.getAttribute("aria-label")));
        expect(new Set(names).size).toBe(names.length);
        await aligned(page);
        await picture(page, name("servers"));
        await page
          .getByTestId("link-link-discord")
          .getByRole("button", { name: /^Unlink/ })
          .click();
        const confirm = page.getByTestId("confirm");
        await expect(confirm.getByRole("heading")).toHaveText(/ from #rota in Harbour Press\?$/);
        await picture(page, name("servers-unlink"));
        await confirm.getByRole("button", { name: "Unlink", exact: true }).click();
        await expect(linked.locator('[data-testid^="link-"]')).toHaveCount(2);
        // One alone needs no more than its name.
        await expect(page.getByTestId("link-link-discord-other")).toContainText("#rota");
        await expect(page.getByTestId("link-link-discord-other")).not.toContainText("Night crew");
        await page.getByRole("button", { name: "Back to Connections" }).click();
        await expect(discord).toContainText("Direct messages and #rota");
        // A bot's own page says where that bot answers.
        await page.getByRole("radio", { name: "By bot" }).click();
        await page
          .getByTestId("connections-by-bot")
          .getByRole("button", { name: "Pip", exact: true })
          .click();
        await expect(page.getByTestId("bot-places").getByRole("button")).toHaveAccessibleName(
          /^Discord, Direct messages$/,
        );
      });

      test("#4187: a service with nothing linked offers it, says what it asks for and how messages travel", async ({
        page,
      }) => {
        const list = await connections(page, "offered", theme);
        // Only Add an app has it until something is linked.
        await expect(list.getByText(/Slack|Discord/)).toHaveCount(0);
        await addApp(page);
        await expect(app(page, "Slack Connect")).toContainText(
          "Ask a bot from your Slack direct messages.",
        );
        await expect(app(page, "Discord Connect")).toContainText(
          "Ask a bot privately from Discord.",
        );
        await picture(page, name("offer"));
        await page.getByTestId("connections-add").getByRole("button", { name: "Close" }).click();
        await service(page, "slack", "Slack");
        const card = page.getByTestId("service-slack");
        await expect(card).toContainText(PERMISSION);
        await expect(page.getByText(TRANSIT)).toBeVisible();
        await expect(card.getByRole("button", { name: "Add to Slack" })).toBeEnabled();
        await picture(page, name("add-slack"));
        await page.getByRole("button", { name: "Back to Connections" }).click();
        await expect(title(page)).toBeFocused();
        await service(page, "discord", "Discord", true);
        await expect(page.getByTestId("service-discord")).toContainText(
          "Clawtrate checks who you are once so only you can ask this bot.",
        );
        await expect(page.getByText(TRANSIT)).toBeVisible();
        await picture(page, name("add-discord"));
      });

      test("#4187: Slack's page shows the workspace, each link with its bot, and what a linked bot can do", async ({
        page,
      }) => {
        await connections(page, "linked", theme);
        await service(page, "slack:T0HARBOUR", "Slack");
        await expect(page.getByTestId("service-workspace")).toContainText("Harbour Press");
        await expect(page.getByTestId("service-workspace")).toContainText("Slack workspace");
        const link = page.getByTestId("link-link-slack");
        await expect(link).toContainText("Your direct messages with Clawtrate");
        await expect(link).toContainText("Goes to Otto.");
        await expect(
          link.getByRole("button", { name: "Change bot, Your direct messages with Clawtrate" }),
        ).toBeVisible();
        await expect(
          link.getByRole("button", { name: "Unlink, Your direct messages with Clawtrate" }),
        ).toBeVisible();
        const canDo = page.getByTestId("service-can-do");
        await expect(canDo).toContainText("Answer from its memory and Knowledge");
        await expect(canDo).not.toContainText("Its answers go to");
        await expect(canDo).toContainText("Who sees the answers");
        await expect(canDo).toContainText("Only you");
        await expect(page.getByText(TRANSIT)).toBeVisible();
        await expect(page.getByText(/Choose channel|Read channel|Post a reply/)).toHaveCount(0);
        await expect(canDo).toContainText("Ask my bot");
        await expect(canDo).toContainText(
          "On a Slack message, open “…”, then Connect to apps. Link the channel or your direct messages in that workspace first. Only you see the answer.",
        );
        await expect(canDo).toContainText(SEND_FILES);
        await expect(canDo).toContainText("Answers in Slack carry the bot's name.");
        await picture(page, name("slack"));
        await page.getByRole("button", { name: "Back to Connections" }).click();
        await service(page, "discord", "Discord");
        await expect(page.getByTestId("link-link-discord")).toContainText("#rota");
        await expect(page.getByTestId("service-can-do")).toContainText(SEND_FILES);
        // Discord shows every answer as Clawtrate's.
        await expect(page.getByTestId("service-can-do")).not.toContainText("Use its own name");
        await expect(page.getByTestId("service-can-do")).toContainText(
          "Use /ask in a channel. You alone see each answer first.",
        );
        await expect(page.getByRole("link", { name: "Add to server" })).toHaveAttribute(
          "href",
          "https://chat.example.com/discord/server",
        );
        await expect(page.getByRole("switch")).toHaveCount(0);
        await picture(page, name("discord"));
      });

      test("#9166: the page says which files a bot knows in Slack, and opens its Knowledge", async ({
        page,
      }) => {
        await connections(page, "linked", theme);
        await service(page, "slack:T0HARBOUR", "Slack");
        await expect(page.getByTestId("service-can-do")).toContainText(
          "It knows the files in its Knowledge, not files from your chats in Clawtrate. In a channel, check for anything private before you post.",
        );
        await page.getByRole("button", { name: "Open Knowledge" }).click();
        await expect(page.getByTestId("knowledge-page")).toBeVisible();
      });

      test("#4187: a bot uses its tools and accounts from Slack only once the person has said yes to what that means", async ({
        page,
      }) => {
        await connections(page, "linked", theme);
        await service(page, "slack:T0HARBOUR", "Slack");
        const use = page.getByRole("switch", { name: "Let Otto use its tools and accounts" });
        await expect(use).toHaveAttribute("aria-checked", "false");
        await expect(use).toHaveAccessibleDescription(
          "It asks on your own device before a change, a command, a web address or an email.",
        );
        await expect(page.getByTestId("service-links").getByRole("listitem")).toHaveCount(0);

        const can = page.getByTestId("service-can-do");
        await expect(can).toContainText(SEND_FILES);

        await use.click();
        const ask = page.getByTestId("link-turn-on");
        await expect(ask.getByRole("heading")).toHaveText(
          "Let Otto use its tools and accounts from Slack?",
        );
        await expect(ask.getByRole("listitem")).toHaveText(ASK_MEANS);
        await picture(page, name("use-ask"));
        await ask.getByRole("button", { name: "Cancel" }).click();
        await expect(ask).toHaveCount(0);
        await expect(use).toBeFocused();
        await expect(use).toHaveAttribute("aria-checked", "false");
        await use.click();
        await page.keyboard.press("Escape");
        await expect(ask).toHaveCount(0);
        expect(await switched(page)).toEqual([]);

        await use.click();
        await ask.getByRole("button", { name: "Turn on" }).click();
        await expect(ask).toHaveCount(0);
        await expect(use).toHaveAttribute("aria-checked", "true");
        await expect(use).toBeFocused();
        // With its tools it sends files too.
        await expect(can).toContainText("Send and get filesUp to 32 MB each, both ways.");
        const sent = { type: "setServiceLinkUse", linkId: "link-slack" };
        expect(await switched(page)).toEqual([{ ...sent, on: true, reviewed: 1 }]);
        await picture(page, name("use"));

        // What the question said stays behind the "i".
        const about = page.getByRole("button", {
          name: "About Let Otto use its tools and accounts",
        });
        await about.click();
        const note = page.getByRole("note");
        await expect(note.getByRole("listitem")).toHaveText(USE_MEANS);
        await page.keyboard.press("Escape");
        await expect(note).toHaveCount(0);

        await use.click();
        await expect(use).toHaveAttribute("aria-checked", "false");
        await expect(ask).toHaveCount(0);
        await expect(use).toBeFocused();
        expect(await switched(page)).toEqual([
          { ...sent, on: true, reviewed: 1 },
          { ...sent, on: false, reviewed: 2 },
        ]);

        await connections(page, "nouse", theme);
        await service(page, "slack:T0HARBOUR", "Slack");
        await expect(page.getByTestId("service-can-do")).toContainText(SEND_FILES);
        const codex = page.getByRole("switch", {
          name: "Let Marlow use its tools and accounts",
        });
        await expect(codex).toBeDisabled();
        await expect(codex).toHaveAttribute("aria-checked", "false");
        await expect(codex).toHaveAccessibleDescription("Not possible with Codex yet.");
        await aligned(page);
        await picture(page, name("nouse"));

        await connections(page, "update", theme);
        await service(page, "slack:T0HARBOUR", "Slack");
        const old = page.getByRole("switch", { name: "Let Otto use its tools and accounts" });
        await expect(old).toBeDisabled();
        await expect(old).toHaveAccessibleDescription(
          "Claude Code on this bot's computer needs an update first.",
        );
        await aligned(page);
        await picture(page, name("update"));
      });

      test("#4187: a channel is linked by mentioning Clawtrate there, and the person sees each answer first", async ({
        page,
      }) => {
        await connections(page, "mention", theme);
        const confirm = page.getByTestId("link-confirm");
        await expect(confirm.getByRole("heading")).toHaveText("Let Otto answer in #desk?");
        // The title has the place, and the time only where it has no name.
        await expect(confirm).not.toContainText(/Place|Where you mentioned|Its answers go to/);
        await expect(confirm).toContainText(
          "Otto answers from its memory and Knowledge, so an answer can hold something private. You see each one before you post it.",
        );
        await expect(confirm).toContainText("Slack workspaceHarbour Press");
        await expect(confirm).toContainText("Only you, until you post one");
        await picture(page, name("mention"));
        await confirm.getByRole("button", { name: "Link", exact: true }).click();
        const done = page.getByTestId("link-done");
        await expect(done).toContainText("Mention Clawtrate in #desk to ask Otto.");
        const open = done.getByRole("link", { name: "Open Slack", exact: true });
        await expect(open).toHaveAttribute(
          "href",
          "https://slack.com/app_redirect?team=T0HARBOUR&channel=C0DESK",
        );
        await expect(open).toBeFocused();
        await picture(page, name("linked-channel"));

        await connections(page, "unnamed", theme);
        await expect(page.getByTestId("link-confirm").getByRole("heading")).toHaveText(
          /^Let Otto answer in the channel where you mentioned Clawtrate at .+\?$/,
        );
        await expect(page.getByRole("link", { name: "Open in Slack" })).toHaveAttribute(
          "href",
          "https://slack.com/app_redirect?team=T0HARBOUR&channel=C0DESK",
        );
        await expect(page.getByTestId("link-confirm")).toContainText(
          "A later mention was ignored.",
        );

        await connections(page, "channel", theme);
        await service(page, "slack:T0HARBOUR", "Slack");
        await expect(page.getByTestId("link-link-desk")).toContainText("#desk");
        await expect(page.getByTestId("service-can-do")).toContainText(
          "You alone see each answer first, with Post and Don't post.",
        );
        await expect(page.getByTestId("service-can-do")).not.toContainText("Who sees the answers");
        // What the bot can use in Clawtrate is for the person's own conversation alone.
        await expect(page.getByRole("switch", { name: /use its tools and accounts/ })).toHaveCount(
          1,
        );
        await expect(page.getByRole("button", { name: "Link a channel" })).toBeEnabled();
        await aligned(page);
        await picture(page, name("channel"));
      });

      test("#4187: to link a channel Slack's card asks for a mention there and names no bot, and Cancel closes it", async ({
        page,
      }) => {
        await connections(page, "mentioning", theme);
        const card = page.getByTestId("link-command");
        await expect(card.getByRole("heading")).toHaveText("Mention Clawtrate in the channel");
        await expect(card).toContainText(
          "Write @Clawtrate in the channel you want to link. You choose the bot here before anything is linked.",
        );
        await expect(card.getByRole("status")).toHaveText(
          "Waiting for you to mention Clawtrate in Slack",
        );
        await expect(card).toContainText(
          "If Slack says Clawtrate isn't in the channel, press Add Them.",
        );
        await expect(card).not.toContainText(/Discord|\/clawtrate/);
        await expect(card.getByRole("button")).toHaveText(["Cancel"]);
        await expect(row(page, "slack:T0HARBOUR")).toContainText(
          "Waiting for you to mention Clawtrate in Slack",
        );
        await picture(page, name("mentioning"));
        await card.getByRole("button", { name: "Cancel" }).click();
        await expect(card).toHaveCount(0);
        await expect(row(page, "slack:T0HARBOUR")).toContainText("Not linked. Nothing changed.");
      });

      test("#4187: Link a channel waits for the mention with no other step, then asks which bot, and starts again once the time ran out", async ({
        page,
      }) => {
        await connections(page, "linked", theme);
        await service(page, "slack:T0HARBOUR", "Slack");
        const more = page.getByRole("button", { name: "Link a channel", exact: true });
        await more.click();
        const card = page.getByTestId("link-command");
        await expect(card.getByRole("heading")).toHaveText("Mention Clawtrate in the channel");
        await engineStep(page, "expired");
        await page.getByTestId("link-expired").getByRole("button", { name: "Start again" }).click();
        // The same once more, and not Add to Slack.
        await expect(card).toBeVisible();
        await engineStep(page, "mentioned");
        const confirm = page.getByTestId("link-confirm");
        await expect(confirm.getByRole("heading")).toHaveText(
          /^Let Otto answer in the channel where you mentioned Clawtrate at .+\?$/,
        );
        await confirm.getByRole("button", { name: "Change" }).click();
        await confirm.getByRole("radio", { name: /^Pip/ }).click();
        await confirm.getByRole("button", { name: "Link", exact: true }).click();
        await page.getByTestId("link-done").getByRole("button", { name: "Done" }).click();
        await expect(page.getByTestId("service-links")).toContainText(
          /Channel you linked on Dec 22 at 9:02\sAM.*Goes to Pip\./,
        );

        // Where the engine can only go over Slack's own page, the page says that.
        await connections(page, "linked", theme, { says: "wait" });
        await service(page, "slack:T0HARBOUR", "Slack");
        await more.click();
        await expect(card).toHaveCount(0);
        await expect(page.getByTestId("service-linking")).toContainText(PRESS_ALLOW);
        await expect(more).toBeDisabled();
        await engineStep(page, "back");
        await expect(confirm.getByRole("heading")).toHaveText("Let Otto answer you in Slack?");

        // With no direct messages linked there is nothing to link one from, nor once their link ended.
        await connections(page, "linked", theme);
        await service(page, "discord", "Discord");
        await expect(more).toHaveCount(0);
        await connections(page, "removed", theme);
        await service(page, "slack:T0HARBOUR", "Slack");
        await expect(more).toHaveCount(0);
      });

      test("#5460: from linked direct messages in Discord a channel is linked with /clawtrate link typed there, and no page in the browser", async ({
        page,
      }) => {
        await connections(page, "answers", theme);
        await service(page, "discord", "Discord");
        const more = page.getByRole("button", { name: "Link a channel", exact: true });
        await more.click();
        const card = page.getByTestId("link-command");
        await expect(card.getByRole("heading")).toHaveText("Use /clawtrate link in Discord");
        await expect(card).toContainText("Type it in the channel where you want to ask Otto.");
        const waits = "Waiting for /clawtrate link in Discord";
        await expect(card.getByRole("status")).toHaveText(waits);
        await expect(page.getByTestId("service-linking")).toContainText(waits);
        await picture(page, name("discord-waits"));
        await engineStep(page, "expired");
        await page.getByTestId("link-expired").getByRole("button", { name: "Start again" }).click();
        // The same once more, and not Add to Discord.
        await expect(card).toBeVisible();
        await engineStep(page, "mentioned");
        const confirm = page.getByTestId("link-confirm");
        await expect(confirm.getByRole("heading")).toHaveText("Let Otto answer in #rota?");
        await expect(confirm.getByRole("link", { name: "Open in Discord" })).toBeVisible();
        await confirm.getByRole("button", { name: "Link", exact: true }).click();
        await page.getByTestId("link-done").getByRole("button", { name: "Done" }).click();
        const links = page.getByTestId("service-links");
        await expect(links).toContainText("Your direct messages with Clawtrate");
        await expect(links).toContainText("#rota");
        expect(await sentTypes(page)).toEqual([
          "linkServiceChannel",
          "linkServiceChannel",
          "confirmServiceLink",
        ]);

        // Where the engine can only go over Discord's own page, the page says that.
        await connections(page, "answers", theme, { says: "wait" });
        await service(page, "discord", "Discord");
        await more.click();
        await expect(card).toHaveCount(0);
        await expect(page.getByTestId("service-linking")).toContainText(
          "Press Authorize in your browser, then Go back to Clawtrate.",
        );
        await expect(more).toBeDisabled();
      });

      test('#5460: "…" links another channel in Discord the same way, with no second sign-in', async ({
        page,
      }) => {
        await connections(page, "answers", theme);
        await service(page, "discord", "Discord");
        await page.getByRole("button", { name: "Manage Discord" }).click();
        const more = page.getByTestId("service-more");
        await expect(more).toContainText("Ask a bot in another Discord channel.");
        await expect(more.getByRole("button")).toHaveText(["", "Link a channel"]);
        await picture(page, name("discord-more"));
        await more.getByRole("button", { name: "Link a channel" }).click();
        await expect(more).toHaveCount(0);
        await expect(page.getByTestId("link-command").getByRole("heading")).toHaveText(
          "Use /clawtrate link in Discord",
        );
        expect(await sentTypes(page)).toEqual(["linkServiceChannel"]);
      });

      test("#4187: when the time runs out a card says that nothing was linked, with one button to start again", async ({
        page,
      }) => {
        await connections(page, "mentioning", theme);
        await engineStep(page, "expired");
        const over = page.getByTestId("link-expired");
        await expect(over.getByRole("heading")).toHaveText("The time ran out");
        await expect(over).toContainText("Nothing was linked.");
        await expect(over.getByRole("button")).toHaveText(["Done", "Start again"]);
        await picture(page, name("expired"));
        await over.getByRole("button", { name: "Done" }).click();
        await expect(over).toHaveCount(0);
        await expect(row(page, "slack:T0HARBOUR")).toContainText(
          "The time ran out. Nothing was linked.",
        );

        await connections(page, "direct", theme);
        await engineStep(page, "expired");
        await over.getByRole("button", { name: "Start again" }).click();
        await expect(over).toHaveCount(0);
        await expect(page.getByTestId("link-confirm").getByRole("heading")).toHaveText(
          "Let Otto answer you in Discord?",
        );
      });

      test("#4187: a Link pressed once the time ran out says so and offers to start again, whichever answer comes first", async ({
        page,
      }) => {
        const confirm = page.getByTestId("link-confirm");
        const over = page.getByTestId("link-expired");
        const refusal = page
          .getByRole("region", { name: "Connections" })
          .getByRole("alert")
          .or(over.getByRole("alert"));
        await connections(page, "mention", theme, { says: "late" });
        await confirm.getByRole("button", { name: "Link", exact: true }).click();
        await expect(over).toContainText("Nothing was linked.");
        await settle(page);
        await over.getByRole("button", { name: "Done" }).click();
        await expect(over).toHaveCount(0);
        await expect(refusal).toHaveCount(0);

        await connections(page, "mention", theme, { says: "refuse" });
        await confirm.getByRole("button", { name: "Link", exact: true }).click();
        await expect(confirm.getByRole("alert")).toHaveText(REFUSED);
        await engineStep(page, "expired");
        await expect(over).toContainText("Nothing was linked.");
        await over.getByRole("button", { name: "Done" }).click();
        await expect(over).toHaveCount(0);
        await expect(refusal).toHaveCount(0);
      });

      test("#5428: a link that couldn't be made is said once on the list, also before its service has a row there", async ({
        page,
      }) => {
        const section = page.getByRole("region", { name: "Connections" });
        // Beside what a screen reader is told.
        const ended = section.locator(".cx-second, .cx-answer", {
          hasText: "Couldn't link. Nothing changed.",
        });
        const confirm = page.getByTestId("link-confirm");
        const link = confirm.getByRole("button", { name: "Link", exact: true });
        // With a link there already, its row says it.
        for (const scene of ["mention", "confirm"]) {
          await connections(page, scene, theme, { says: "not" });
          await expect(section.locator('[data-page^="connection:slack"]')).toHaveCount(
            scene === "mention" ? 1 : 0,
          );
          await link.click();
          await expect(confirm).toHaveCount(0);
          await settle(page);
          await expect(ended).toHaveCount(1);
          await expect(section.getByRole("alert")).toHaveCount(0);
          await expect(section).not.toContainText("Nothing was linked.");
          // By bot there is no such row.
          await page.getByRole("radio", { name: "By bot" }).click();
          await expect(ended).toHaveCount(1);
          await page.getByRole("radio", { name: "By app" }).click();
          await expect(ended).toHaveCount(1);
        }
      });

      test("#5428: once a link is unlinked, nothing says how one ended before that", async ({
        page,
      }) => {
        await connections(page, "mention", theme, { says: "not" });
        const section = page.getByRole("region", { name: "Connections" });
        const ended = section.getByText("Couldn't link. Nothing changed.");
        await page
          .getByTestId("link-confirm")
          .getByRole("button", { name: "Link", exact: true })
          .click();
        await service(page, "slack:T0HARBOUR", "Slack");
        await page
          .getByRole("button", { name: "Unlink, Your direct messages with Clawtrate" })
          .click();
        await page
          .getByTestId("confirm")
          .getByRole("button", { name: "Unlink", exact: true })
          .click();
        await expect(page.getByTestId("service-slack")).toContainText(
          "Unlinked. Linking again starts over.",
        );
        await expect(ended).toHaveCount(0);
        await page.getByRole("button", { name: "Back to Connections" }).click();
        await settle(page);
        await expect(ended).toHaveCount(0);
      });

      test("#5428: a refusal that says why a link couldn't be made stays beside that it wasn't", async ({
        page,
      }) => {
        await connections(page, "mention", theme, { says: "refuse" });
        const confirm = page.getByTestId("link-confirm");
        await confirm.getByRole("button", { name: "Link", exact: true }).click();
        await expect(confirm.getByRole("alert")).toHaveText(REFUSED);
        await engineStep(page, "refused");
        await expect(confirm).toHaveCount(0);
        const section = page.getByRole("region", { name: "Connections" });
        await expect(section).toContainText("Couldn't link. Nothing changed.");
        await expect(section.getByRole("alert")).toHaveText(REFUSED);
      });

      test("#4187: channels Slack gave no name for are told apart by when they were linked, with Open in Slack beside each", async ({
        page,
      }) => {
        await connections(page, "channels", theme);
        await service(page, "slack:T0HARBOUR", "Slack");
        const desk = page.getByTestId("link-link-desk");
        const proofs = page.getByTestId("link-link-proofs");
        await expect(desk).toContainText(/Channel you linked on Dec 22 at 9:02\sAM/);
        await expect(proofs).toContainText(/Channel you linked on Dec 22 at 10:10\sAM/);
        for (const [link, channel] of [
          [desk, "C0DESK"],
          [proofs, "C0PROOF"],
        ] as const)
          await expect(link.getByRole("link", { name: "Open in Slack" })).toHaveAttribute(
            "href",
            `https://slack.com/app_redirect?team=T0HARBOUR&channel=${channel}`,
          );
        // A place with a name, or the person's own conversation, needs no such way there.
        await expect(page.getByRole("link", { name: "Open in Slack" })).toHaveCount(2);
        await aligned(page);
        await picture(page, name("channels"));
        await proofs.getByRole("button", { name: /^Unlink/ }).click();
        const ask = page.getByTestId("confirm");
        await expect(ask.getByRole("heading")).toHaveText(
          /^Unlink Pip from the channel you linked on Dec 22 at 10:10\sAM in Slack\?$/,
        );
        await expect(ask.getByRole("link", { name: "Open in Slack" })).toBeVisible();
        await picture(page, name("channels-unlink"));
        await ask.getByRole("button", { name: "Unlink", exact: true }).click();
        await expect(proofs).toHaveCount(0);
        await expect(page.getByTestId("b-announcer")).toHaveText(
          /^Pip unlinked from the channel you linked on Dec 22 at 10:10\sAM in Slack$/,
        );
        await expect(desk).toBeVisible();
      });

      test("#4187: a reason this app doesn't know leaves the bot, its place and Unlink, and every other row works", async ({
        page,
      }) => {
        await connections(page, "newer", theme);
        await expect(row(page, "slack:T0HARBOUR")).toContainText("Can't answer there");
        await service(page, "slack:T0HARBOUR", "Slack");
        const link = page.getByTestId("link-link-slack");
        await expect(link).toContainText("Your direct messages with Clawtrate");
        await expect(link).toContainText("Otto can't answer there right now.");
        await expect(link.getByRole("button")).toHaveText(["Unlink"]);
        await picture(page, name("newer"));
        await page.getByRole("button", { name: "Back to Connections" }).click();
        await service(page, "discord", "Discord");
        await expect(page.getByTestId("link-link-discord")).toContainText("Goes to Pip.");
        // Nor does a step or an end it doesn't know, of a linking this window saw.
        for (const linking of [
          { step: "browser" },
          { step: "resting" },
          { step: "ended", why: "resting" },
        ])
          await page.evaluate((next) => {
            (window as unknown as Fixture).clawtrateFixture.setState((state) => ({
              ...state,
              serviceLinks: {
                ...state.serviceLinks!,
                linking: { service: "discord", ...next } as ServiceLinking,
              },
            }));
          }, linking);
        await expect(page.getByTestId("service-linking")).toContainText(
          "Clawtrate can't tell how this ended.",
        );
        await expect(page.getByTestId("link-link-discord")).toContainText("Goes to Pip.");
      });

      test("#4187: a link from Slack or Discord opens that service's page, and nothing where it isn't offered", async ({
        page,
      }) => {
        const open = (services: string) =>
          openFixture(
            page,
            `scene=main&${OTTO_DISK}&panel=closed&engine=on&connections=on${services}`,
            theme,
          );
        await open("&services=linked");
        await openLink(page, "clawtrate://connections/slack");
        await expect(title(page)).toHaveText("Slack");
        await expect(page.getByTestId("service-workspace")).toContainText("Harbour Press");
        await expect(page.getByRole("dialog")).toHaveCount(0);
        // Pressed again from another page of Settings.
        await openLink(page, "clawtrate://connections/discord");
        await expect(title(page)).toHaveText("Discord");
        await page.getByRole("button", { name: "Back to Connections" }).click();
        await expect(page.getByTestId("connections")).toBeVisible();
        expect(await sentTypes(page)).toEqual([]);

        await open("&services=offered");
        await openLink(page, "clawtrate://connections/slack");
        await expect(page.getByRole("button", { name: "Add to Slack" })).toBeVisible();

        await open("");
        await openLink(page, "clawtrate://connections/slack");
        await settle(page);
        await expect(title(page)).toHaveCount(0);
        await expect(page.getByTestId("rail-notice")).toHaveCount(0);
      });

      test("#9306: the button under a bot's answer opens adding Slack, or Slack's links once it is linked", async ({
        page,
      }) => {
        for (const [services, shown] of [
          ["offered", page.getByRole("button", { name: "Add to Slack" })],
          ["linked", page.getByTestId("service-workspace")],
        ] as const) {
          await openFixture(
            page,
            `scene=main&${OTTO_DISK}&panel=closed&engine=on&connections=on&services=${services}`,
            theme,
          );
          await page.evaluate(() => {
            (window as unknown as Fixture).clawtrateFixture.setState((state) => ({
              ...state,
              transcripts: Object.fromEntries(
                Object.entries(state.transcripts).map(([key, transcript]) => {
                  const last = transcript.items.findLast((item) => item.role === "assistant");
                  const link = `clawtrate-setting:place/connections/${state.connection.gatewayId}`;
                  const text = `Clawtrate can connect Slack. [Open](${link} "slack")`;
                  const items = transcript.items.map((item) =>
                    item === last ? { ...item, blocks: [{ kind: "text" as const, text }] } : item,
                  );
                  return [key, { ...transcript, items }];
                }),
              ),
            }));
          });
          await page
            .getByTestId("transcript")
            .getByRole("button", { name: "Open Slack in Connections" })
            .click();
          await expect(title(page)).toHaveText("Slack");
          await expect(title(page)).toBeFocused();
          await expect(shown).toBeVisible();
          expect(await sentTypes(page)).toEqual([]);
        }
      });

      test("#4187: back from Slack in time, the question which bot is in front of the person, and what they were writing is kept", async ({
        page,
      }) => {
        await openFixture(
          page,
          `scene=main&${OTTO_DISK}&panel=closed&engine=on&connections=on&services=browser`,
          theme,
        );
        const composer = page.getByTestId("composer-input");
        await composer.fill("Two more pages for");
        await openLink(page, BACK);
        await expect(title(page)).toHaveText("Slack");
        await expect(title(page)).toBeFocused();
        await engineStep(page, "back");
        const confirm = page.getByTestId("link-confirm");
        await expect(confirm.getByRole("heading")).toHaveText("Let Otto answer you in Slack?");
        // Pressed again in the browser, the question stays as it is, with the bot chosen.
        await confirm.getByRole("button", { name: "Change" }).click();
        await confirm.getByRole("radio", { name: /^Pip/ }).click();
        await openLink(page, BACK);
        await settle(page);
        await expect(confirm.getByRole("heading")).toHaveText("Let Pip answer you in Slack?");
        // So it does whatever other link a web page opens.
        for (const link of ["clawtrate://connections/slack", OTHER_BACK]) {
          await openLink(page, link);
          await settle(page);
          await expect(confirm.getByRole("heading")).toHaveText("Let Pip answer you in Slack?");
        }
        await confirm.getByRole("button", { name: "Link", exact: true }).click();
        await page.getByTestId("link-done").getByRole("button", { name: "Done" }).click();
        await escapeSettings(page);
        await expect(composer).toHaveValue("Two more pages for");
        // And once more after it is linked: its page, with nothing asked or said again.
        await openLink(page, BACK);
        await expect(page.getByTestId("service-links")).toContainText("Goes to Pip.");
        await settle(page);
        await expect(page.getByRole("dialog")).toHaveCount(0);
      });

      test("#4187: what Slack answered while the window opened is on its page", async ({
        page,
      }) => {
        await openFixture(
          page,
          `scene=main&${OTTO_DISK}&panel=closed&engine=on&connections=on&services=admin`,
          theme,
        );
        await openLink(page, BACK);
        await expect(title(page)).toHaveText("Slack");
        await expect(page.getByTestId("link-admin").getByRole("heading")).toHaveText(
          "Your Slack admin has to approve Clawtrate first",
        );
      });

      test("#4187: a way back from Slack that came too late says that nothing was linked and where to start again", async ({
        page,
      }) => {
        await connections(page, "linked", theme);
        await openLink(page, OTHER_BACK);
        const late = page.getByRole("region", { name: "Connections" }).getByRole("alert");
        const words =
          "That was too late, so nothing new was linked. To link a bot, start again here with Add app.";
        await expect(late).toHaveText(words);
        await expect(page.getByTestId("rail-notice")).toHaveCount(0);
        await expect(page.getByRole("button", { name: "Add app" })).toBeEnabled();
        await picture(page, name("late"));
      });

      test("#6401: one that comes back after Clawtrate was opened again says how to start over, beside Cancel", async ({
        page,
      }) => {
        const unfinished = "Adding Slack didn't finish. Press Cancel, then add Slack again.";
        await connections(page, "browser", theme, { says: "wait" });
        await openLink(page, OTHER_BACK);
        const list = page.getByRole("region", { name: "Connections" });
        await expect(list.getByRole("alert")).toHaveText(unfinished);
        await service(page, "slack", "Slack");
        const card = page.getByTestId("service-slack");
        await expect(card).toContainText(unfinished);
        await expect(card).not.toContainText(PRESS_ALLOW);
        await picture(page, name("unfinished"));
        await card.getByRole("button", { name: "Cancel" }).click();
        await expect(card).not.toContainText(unfinished);
        await card.getByRole("button", { name: "Add to Slack" }).click();
        await expect(card).toContainText(PRESS_ALLOW);
        await expect(card).not.toContainText(unfinished);
      });

      test("#6401: another engine's services open on their list, with nothing open over it", async ({
        page,
      }) => {
        await connections(page, "linked", theme);
        await service(page, "slack:T0HARBOUR", "Slack");
        await page.getByRole("button", { name: "Manage Slack" }).click();
        await expect(page.getByTestId("service-more")).toBeVisible();
        const on = (gatewayId: string) =>
          page.evaluate((id) => {
            (window as unknown as Fixture).clawtrateFixture.setState((state) => ({
              ...state,
              connection: { ...state.connection, gatewayId: id },
            }));
          }, gatewayId);
        await on("another-engine");
        await expect(title(page)).toHaveText("Connections");
        await expect(row(page, "slack:T0HARBOUR")).toBeVisible();
        await expect(page.getByTestId("service-more")).toHaveCount(0);
      });

      test("#4187: with a line under Settings' list in a low window, its last entry can still be reached and pressed", async ({
        page,
      }) => {
        await openFixture(page, `scene=main&${OTTO_DISK}&panel=closed&engine=on`, theme);
        if (!size.phone) await page.setViewportSize({ width: 900, height: 560 });
        await page.keyboard.press("ControlOrMeta+,");
        await openLink(page, "clawtrate://nowhere");
        if (!size.phone) await expect(page.getByTestId("rail-notice")).toBeVisible();
        // A press goes to what lies on top, so this fails under anything that covers it.
        await settingsPage(page).getByRole("button", { name: "Advanced", exact: true }).click();
        await expect(title(page)).toHaveText("Advanced");
      });

      test("#5506: Change bot shows descriptions unless a bot is unavailable or already answers", async ({
        page,
      }) => {
        await connections(page, "linked", theme);
        await service(page, "discord", "Discord");
        await page.getByRole("button", { name: "Change bot, #rota" }).click();
        const pick = page.getByTestId("link-pick");
        await expect(pick.getByRole("radio", { name: /^Otto/ })).toHaveAccessibleName(
          "Otto home server operations",
        );
        await expect(pick.getByRole("radio", { name: /^Pip/ })).toHaveAccessibleName(
          "Pip answers now",
        );
        await expect(pick.getByRole("radio", { name: /^Marlow/ })).toHaveAccessibleName(
          "Marlow Runs on Codex. Only Claude Code bots can answer here for now.",
        );
      });

      if (size.phone)
        test("#5506: swiping the Change bot list reaches the last bot and a tap chooses it", async ({
          page,
        }) => {
          await openFixture(page, `scene=bots-16&${OTTO_DISK}&panel=closed&services=linked`, theme);
          await openConnections(page);
          await service(page, "slack:T0HARBOUR", "Slack");
          await page
            .getByRole("button", { name: "Change bot, Your direct messages with Clawtrate" })
            .tap();
          const list = page.getByTestId("link-pick").getByRole("radiogroup");
          const last = list.getByRole("radio").last();
          await expect(last).toHaveAccessibleName("Kit inbox");
          await expect(last).not.toBeInViewport();
          const box = (await list.boundingBox())!;
          const cdp = await page.context().newCDPSession(page);
          const touch = (type: "touchStart" | "touchMove" | "touchEnd", y?: number) =>
            cdp.send("Input.dispatchTouchEvent", {
              type,
              touchPoints: y === undefined ? [] : [{ x: box.x + box.width / 2, y: box.y + y }],
            });
          // How far a swipe goes depends on the time between its moves, so that is the same each time.
          for (let i = 0; i < 3; i++) {
            await touch("touchStart", box.height - 20);
            await page.waitForTimeout(60);
            await touch("touchMove", box.height / 2);
            await page.waitForTimeout(60);
            await touch("touchMove", 20);
            await page.waitForTimeout(60);
            await touch("touchEnd");
          }
          await expect(last).toBeInViewport({ ratio: 1 });
          await last.tap();
          await expect(page.getByTestId("link-move").getByRole("heading")).toHaveText(
            "Move your Slack messages from Otto to Kit?",
          );
        });

      test("#4187: Change bot asks which bot, then confirms the move before it is made", async ({
        page,
      }) => {
        await connections(page, "linked", theme);
        await service(page, "slack:T0HARBOUR", "Slack");
        await page
          .getByRole("button", { name: "Change bot, Your direct messages with Clawtrate" })
          .click();
        const pick = page.getByTestId("link-pick");
        await expect(pick.getByRole("heading")).toHaveText(
          "Which bot answers your Slack messages?",
        );
        await expect(pick.getByRole("radio", { name: /Otto/ })).toHaveAttribute(
          "aria-checked",
          "true",
        );
        await expect(pick.getByRole("radio", { name: /Marlow/ })).toBeDisabled();
        await expect(pick).toContainText(
          "Runs on Codex. Only Claude Code bots can answer here for now.",
        );
        await picture(page, name("pick"));
        await pick.getByRole("radio", { name: /^Pip/ }).click();
        const move = page.getByTestId("link-move");
        await expect(move.getByRole("heading")).toHaveText(
          "Move your Slack messages from Otto to Pip?",
        );
        await expect(move).toContainText(
          "Otto stops answering there, and anything it hasn't answered yet stops.",
        );
        await picture(page, name("move"));
        await move.getByRole("button", { name: "Move", exact: true }).click();
        await expect(move).toHaveCount(0);
        await expect(page.getByTestId("link-link-slack")).toContainText("Goes to Pip.");
      });

      test("#4187: Unlink asks first; the last link unlinked leaves the offer to link again", async ({
        page,
      }) => {
        await connections(page, "linked", theme);
        await service(page, "slack:T0HARBOUR", "Slack");
        await page
          .getByRole("button", { name: "Unlink, Your direct messages with Clawtrate" })
          .click();
        const ask = page.getByTestId("confirm");
        await expect(ask.getByRole("heading")).toHaveText(
          "Unlink Otto from your Slack messages in Harbour Press?",
        );
        await expect(ask).toContainText("New requests and pending replies will stop.");
        await picture(page, name("unlink"));
        await ask.getByRole("button", { name: "Unlink", exact: true }).click();
        await expect(ask).toHaveCount(0);
        await expect(page.getByTestId("service-slack")).toContainText(
          "Unlinked. Linking again starts over.",
        );
      });

      test('#4187: "…" offers to link Slack again', async ({ page }) => {
        await connections(page, "linked", theme);
        await service(page, "slack:T0HARBOUR", "Slack");
        await page.getByRole("button", { name: "Manage Slack" }).click();
        const more = page.getByTestId("service-more");
        await expect(more).toContainText("Ask a bot in another Slack workspace.");
        await expect(more.getByRole("button", { name: "Add to Slack" })).toBeVisible();
        await picture(page, name("more"));
      });

      test("#4187: Read channel is off until turned on, for the one linked channel, and says what Slack asks", async ({
        page,
      }) => {
        await connections(page, "channel", theme);
        await service(page, "slack:T0HARBOUR", "Slack");
        const read = page.getByRole("switch", { name: "Read channel" });
        await expect(read).toHaveCount(1);
        await expect(read).toHaveAttribute("aria-checked", "false");
        await expect(read).toHaveAccessibleDescription(
          "The last messages in #desk, only when you ask something that needs them.",
        );
        await read.click();
        const ask = page.getByTestId("link-turn-on");
        await expect(ask.getByRole("heading")).toHaveText(/^Let Quartermaster.+ read #desk\?$/);
        await expect(ask.getByRole("listitem")).toHaveText(READ_MEANS);
        await picture(page, name("read-ask"));
        await ask.getByRole("button", { name: "Cancel" }).click();
        await expect(ask).toHaveCount(0);
        await expect(read).toBeFocused();
        await expect(read).toHaveAttribute("aria-checked", "false");
        expect(await switched(page)).toEqual([]);
        await read.click();
        await ask.getByRole("button", { name: "Turn on" }).click();
        await expect(ask).toHaveCount(0);
        await expect(read).toHaveAttribute("aria-checked", "true");
        await expect(read).toBeFocused();
        await page.getByRole("button", { name: "About Read channel" }).click();
        await expect(page.getByRole("note").getByRole("listitem")).toHaveText([
          ...READ_MEANS,
          READ_MORE,
        ]);
        await read.click();
        await expect(read).toHaveAttribute("aria-checked", "false");
        await expect(ask).toHaveCount(0);
        const sent = { type: "setServiceLinkRead", linkId: "link-desk" };
        expect(await switched(page)).toEqual([
          { ...sent, on: true, reviewed: 1 },
          { ...sent, on: false, reviewed: 2 },
        ]);

        await connections(page, "asking", theme);
        await service(page, "slack:T0HARBOUR", "Slack");
        const asking = page.getByTestId("read-link-desk");
        await expect(asking).toContainText("Waiting for Slack in your browser");
        await picture(page, name("read-asking"));
        await asking.getByRole("button", { name: "Cancel" }).click();
        await expect(page.getByRole("switch", { name: "Read channel" })).toHaveAttribute(
          "aria-checked",
          "false",
        );
        await expect(page.getByRole("switch", { name: "Read channel" })).toBeFocused();

        // A try that came to nothing leaves it off, and says why until the next.
        await connections(page, "unread", theme);
        await service(page, "slack:T0HARBOUR", "Slack");
        const unread = page.getByRole("switch", { name: "Read channel" });
        await expect(unread).toHaveAttribute("aria-checked", "false");
        await expect(unread).toHaveAccessibleDescription(/The time ran out, so it's still off\.$/);
        await unread.click();
        await page.getByTestId("link-turn-on").getByRole("button", { name: "Turn on" }).click();
        await expect(unread).toHaveAttribute("aria-checked", "true");
        await expect(unread).not.toHaveAccessibleDescription(/still off/);
      });

      test("#4187: the question before a switch goes on goes with the link, the bot or the connection", async ({
        page,
      }) => {
        for (const gone of ["link", "bot", "offer", "connection"] as const) {
          await connections(page, "linked", theme);
          await service(page, "slack:T0HARBOUR", "Slack");
          await page.getByRole("switch", { name: "Let Otto use its tools and accounts" }).click();
          const ask = page.getByTestId("link-turn-on");
          await expect(ask).toBeVisible();
          await goes(page, gone);
          await expect(ask).toHaveCount(0);
          expect(await switched(page)).toEqual([]);
          // Its switch went too, so the keyboard is on the page's title.
          if (gone === "link" || gone === "offer") await expect(title(page)).toBeFocused();
        }

        await connections(page, "read", theme);
        await service(page, "slack:T0HARBOUR", "Slack");
        await page.getByTestId("channel-link-desk").click();
        await expect(page.getByTestId("link-channel")).toBeVisible();
        await goes(page, "offer");
        await expect(page.getByTestId("link-channel")).toHaveCount(0);
        await expect(page.getByTestId("channel-link-desk")).toHaveCount(0);
        await expect(page.getByRole("button", { name: "Manage Slack" })).toBeFocused();
      });

      /** Nothing on the page is about what this engine doesn't let a person change. */
      const onlyAnswers = async (page: Page, rows: number) => {
        await expect(page.getByTestId("service-links").locator(".sp-row")).toHaveCount(rows);
        await expect(page.getByRole("switch")).toHaveCount(0);
        await expect(page.getByRole("button", { name: /^About / })).toHaveCount(0);
        await expect(
          settingsPage(page).getByText(/Read channel|Choose channel|tools|account|Send and get/),
        ).toHaveCount(0);
        await expect(page.getByTestId("service-can-do")).toContainText(SEND_FILES);
      };

      test("#4187: where a linked bot only answers, the page of a direct message has its bot and nothing else to change", async ({
        page,
      }) => {
        await connections(page, "answers", theme);
        await service(page, "slack:T0HARBOUR", "Slack");
        await onlyAnswers(page, 1);
        await expect(page.getByTestId("link-link-slack").getByRole("button")).toHaveText([
          "Change bot",
          "Unlink",
        ]);
        await expect(page.getByTestId("service-can-do")).toContainText(
          "Who sees the answersOnly you",
        );
        await picture(page, name("answers-slack"));

        await page.getByRole("button", { name: "Back to Connections" }).click();
        await service(page, "discord", "Discord");
        await onlyAnswers(page, 1);
        await expect(page.getByTestId("link-link-discord")).toContainText(
          "Your direct messages with Clawtrate",
        );
        await picture(page, name("answers-discord"));
      });

      test("#4187: where a linked bot only answers, the page of a channel has its bot and nothing else to change", async ({
        page,
      }) => {
        await connections(page, "rooms", theme);
        await service(page, "slack:T0HARBOUR", "Slack");
        await onlyAnswers(page, 2);
        const desk = page.getByTestId("link-link-desk");
        await expect(desk).toContainText(/Channel you linked on Dec 22 at 9:02\sAM/);
        await expect(desk.getByRole("button")).toHaveText(["Change bot", "Unlink"]);
        await aligned(page);
        await picture(page, name("rooms-slack"));

        // A channel linked now offers no more than those before it.
        await page.getByRole("button", { name: "Link a channel" }).click();
        await engineStep(page, "mentioned");
        await page
          .getByTestId("link-confirm")
          .getByRole("button", { name: /^(Link|Move)$/ })
          .click();
        await page.getByTestId("link-done").getByRole("button", { name: "Done" }).click();
        await onlyAnswers(page, 2);

        await page.getByRole("button", { name: "Back to Connections" }).click();
        await service(page, "discord", "Discord");
        await onlyAnswers(page, 1);
        await picture(page, name("rooms-discord"));
      });

      test("#9205: with only channels linked, the person's own Slack messages can be linked again", async ({
        page,
      }) => {
        await connections(page, "channels", theme, { says: "wait" });
        await service(page, "slack:T0HARBOUR", "Slack");
        const again = page.getByRole("button", { name: "Link direct messages" });
        await expect(again).toHaveCount(0);
        await page
          .getByTestId("link-link-slack")
          .getByRole("button", { name: /^Unlink/ })
          .click();
        const ask = page.getByTestId("confirm");
        await ask.getByRole("button", { name: "Unlink", exact: true }).click();
        await expect(page.getByTestId("link-link-slack")).toHaveCount(0);
        await expect(page.getByRole("button", { name: "Link a channel" })).toHaveCount(0);
        await again.click();
        await expect(page.getByTestId("service-linking")).toContainText(
          "Press Allow in your browser",
        );

        // While they are listed and only lack a permission, that has its own button.
        await connections(page, "channels", theme);
        await page.evaluate(() =>
          (window as unknown as Fixture).clawtrateFixture.setState((state) => ({
            ...state,
            serviceLinks: {
              ...state.serviceLinks!,
              links: state.serviceLinks!.links.map((each) =>
                each.id === "link-slack" ? { ...each, trouble: "permission-missing" } : each,
              ),
            },
          })),
        );
        await service(page, "slack:T0HARBOUR", "Slack");
        await expect(page.getByRole("button", { name: "Allow in Slack" })).toBeVisible();
        await expect(again).toHaveCount(0);
      });

      test("#9306: with only channels linked, the person's own Discord messages can be linked again, and then a channel", async ({
        page,
      }) => {
        await connections(page, "servers", theme);
        await service(page, "discord", "Discord");
        const again = page.getByRole("button", { name: "Link direct messages" });
        const channel = page.getByRole("button", { name: "Link a channel" });
        // Every server's links are on this page, so it isn't offered while the messages are linked.
        await expect(channel).toBeVisible();
        await expect(again).toHaveCount(0);
        await page
          .getByTestId("link-link-discord-direct")
          .getByRole("button", { name: /^Unlink/ })
          .click();
        await page
          .getByTestId("confirm")
          .getByRole("button", { name: "Unlink", exact: true })
          .click();
        await expect(channel).toHaveCount(0);
        await again.click();
        const confirm = page.getByTestId("link-confirm");
        await expect(confirm.getByRole("heading")).toHaveText(/ answer you in Discord\?$/);
        await confirm.getByRole("button", { name: "Link", exact: true }).click();
        await page.getByTestId("link-done").getByRole("button", { name: "Done" }).click();
        await expect(page.getByTestId("service-links")).toContainText(
          "Your direct messages with Clawtrate",
        );
        await expect(again).toHaveCount(0);
        await expect(channel).toBeVisible();
        // The same as Add to Discord under "…".
        expect(await sentTypes(page)).toEqual([
          "unlinkService",
          "startServiceLink",
          "confirmServiceLink",
        ]);
      });

      test("#4187: Choose channel lists the channels only while Read channel is on, and asks before it moves", async ({
        page,
      }) => {
        await connections(page, "channel", theme);
        await service(page, "slack:T0HARBOUR", "Slack");
        await page.getByTestId("channel-link-desk").click();
        const choose = page.getByTestId("link-channel");
        await expect(choose).toContainText(
          "Clawtrate can list channels only while Read channel is on. You can also link another channel by mentioning Clawtrate there.",
        );
        await expect(choose.getByText("#proofs")).toHaveCount(0);
        await picture(page, name("choose-off"));
        await choose.getByRole("button", { name: "Link a channel" }).click();
        await expect(choose).toHaveCount(0);
        await expect(page.getByTestId("link-command")).toBeVisible();

        await connections(page, "read", theme);
        await service(page, "slack:T0HARBOUR", "Slack");
        await expect(page.getByRole("switch", { name: "Read channel" })).toHaveAttribute(
          "aria-checked",
          "true",
        );
        await page.getByTestId("channel-link-desk").click();
        await expect(choose.getByRole("button", { name: /#desk/ })).toHaveAttribute(
          "aria-current",
          "true",
        );
        await picture(page, name("choose"));
        await choose.getByRole("button", { name: "#proofs" }).click();
        const move = page.getByTestId("link-move");
        await expect(move.getByRole("heading")).toHaveText(/^Move .+ from #desk to #proofs\?$/);
        await expect(move).toContainText(
          "Anything not answered yet in #desk stops. Read channel starts off in the new channel.",
        );
        await picture(page, name("choose-move"));
        await move.getByRole("button", { name: "Move", exact: true }).click();
        await expect(move).toHaveCount(0);
        await expect(page.getByTestId("link-link-desk")).toContainText("#proofs");
        await expect(page.getByRole("switch", { name: "Read channel" })).toHaveAttribute(
          "aria-checked",
          "false",
        );
      });

      for (const [scene, id, said, repair, needs] of [
        [
          "removed",
          "slack",
          "Clawtrate was removed in Slack, so Otto no longer answers there.",
          "Add to Slack",
          "Removed there",
        ],
        [
          "ended",
          "slack",
          "Clawtrate's sign-in to Slack ended, so Otto no longer answers there.",
          "Sign in again",
          "Needs to sign in again",
        ],
        [
          "permission",
          "slack",
          "Clawtrate is missing a permission in Slack, so Otto can't answer there.",
          "Allow in Slack",
          "Needs a permission",
        ],
        [
          "gone",
          "discord",
          "This place is gone in Discord, so Pip no longer answers there.",
          null,
          "A place is gone",
        ],
      ] as const)
        test(`#4187: a link that ended says why, can be repaired, and can always be unlinked: ${scene}`, async ({
          page,
        }) => {
          await connections(page, scene, theme);
          const at = id === "slack" ? "slack:T0HARBOUR" : "discord";
          await expect(row(page, at)).toContainText(needs);
          await service(page, at, id === "slack" ? "Slack" : "Discord");
          const link = page.getByTestId(`link-link-${id}`);
          await expect(link).toContainText(said);
          await expect(link.getByRole("button")).toHaveText(repair ? [repair, "Unlink"] : "Unlink");
          await expect(page.getByRole("switch")).toHaveCount(0);
          // What Slack will ask for stands beside each button that opens it.
          await expect(link.getByText(PERMISSION)).toHaveCount(repair ? 1 : 0);
          await expect(page.getByTestId("service-can-do")).toHaveCount(0);
          await expect(page.getByText(TRANSIT)).toBeVisible();
          // Nothing is left there to open.
          await expect(link.getByRole("link")).toHaveCount(0);
          await picture(page, name(scene));
          if (!repair) {
            await link.getByRole("button").click();
            await page
              .getByTestId("confirm")
              .getByRole("button", { name: "Unlink", exact: true })
              .click();
            await expect(page.getByTestId("service-discord")).toContainText(
              "Ask a bot privately from Discord.",
            );
          } else {
            await link.getByRole("button", { name: repair }).click();
            const confirm = page.getByTestId("link-confirm");
            await expect(confirm.getByRole("heading")).toHaveText("Let Otto answer you in Slack?");
            await confirm.getByRole("button", { name: "Link", exact: true }).click();
            await page.getByTestId("link-done").getByRole("button", { name: "Done" }).click();
            await expect(page.getByTestId("service-links")).toContainText("Goes to Otto.");
            await expect(page.getByTestId("service-links")).not.toContainText(said);
          }
        });

      test("#4187: while the bots' computer can't be reached the page says so, with Try again", async ({
        page,
      }) => {
        await connections(page, "unreachable", theme);
        await expect(row(page, "slack:T0HARBOUR")).toContainText("Can't be reached");
        await service(page, "slack:T0HARBOUR", "Slack");
        const note = page.getByTestId("service-unreachable");
        await expect(note).toContainText("Slack can't reach your bots");
        await expect(note).toContainText(
          "Clawtrate's server and your computer can't reach each other right now, so your bots can't answer.",
        );
        await picture(page, name("unreachable"));
        await note.getByRole("button", { name: "Try again" }).click();
        await expect(note).toHaveCount(0);
      });

      test("#5859: an engine too old for Slack is said to need an update, with that page's button", async ({
        page,
      }) => {
        await connections(page, "outdated&updates=nothing-newer&engineupdate=ready", theme);
        await service(page, "slack:T0HARBOUR", "Slack");
        const card = page.getByTestId("service-workspace");
        await expect(card).toContainText(
          "Clawtrate on Devbox needs an update. After that your bots answer in Slack again.",
        );
        await expect(card.getByRole("button")).toHaveText(["Update Clawtrate on Devbox"]);
        await picture(page, name("outdated"));

        // Cancel takes the row away until the engine was asked again, and the keyboard keeps its place.
        await connections(page, "outdated&updates=nothing-newer&engineupdate=waiting", theme);
        await service(page, "slack:T0HARBOUR", "Slack");
        await card.getByRole("button", { name: "Cancel" }).press("Enter");
        await expect(card.getByRole("button")).toHaveText([
          "Update when it finishes",
          "Update now",
        ]);
        await expect(title(page)).toBeFocused();

        // Nothing newer for that engine is known here, so the way there is Settings › Updates.
        await connections(page, "outdated&updates=nothing-newer", theme);
        await expect(row(page, "slack:T0HARBOUR")).toContainText("Needs an update");
        await service(page, "slack:T0HARBOUR", "Slack");
        await expect(card.getByRole("button")).toHaveText(["Open Updates"]);
        await card.getByRole("button", { name: "Open Updates" }).click();
        await expect(title(page)).toHaveText("Updates");
        await expect(title(page)).toBeFocused();
      });

      test("#5454: Discord's page says too that the bots' computer can't be reached", async ({
        page,
      }) => {
        await connections(page, "unreachable", theme);
        await service(page, "discord", "Discord");
        const note = page.getByTestId("service-unreachable");
        await expect(note).toContainText("Discord can't reach your bots");
        await note.getByRole("button", { name: "Try again" }).click();
        await expect(page.getByTestId("service-workspace")).toHaveCount(0);
      });

      test("#5454: another Owner's channel in Discord changes nothing of what your page says you can do", async ({
        page,
      }) => {
        await connections(page, "servers", theme);
        await page.evaluate(() =>
          (window as unknown as Fixture).clawtrateFixture.setState((state) => ({
            ...state,
            serviceLinks: {
              ...state.serviceLinks!,
              links: state
                .serviceLinks!.links.filter((each) => each.id !== "link-discord-other")
                .map((each) => {
                  if (each.id !== "link-discord") return each;
                  // As the engine says someone else's: with no name and no id of its place.
                  const { placeId: _, ...theirs } = each;
                  return { ...theirs, place: null, workspace: null, by: "Rae" };
                }),
            },
          })),
        );
        await service(page, "discord", "Discord");
        await expect(page.getByTestId("link-link-discord")).toContainText("Channel Rae linked");
        const can = page.getByTestId("service-can-do");
        await expect(can).toContainText("Who sees the answers");
        await expect(can).not.toContainText("Answer in a channel");
      });

      test("#4187: once Slack is signed in again, a channel that ended has only to be linked again", async ({
        page,
      }) => {
        await connections(page, "channel", theme);
        const ends = (id: string, reachable: boolean) =>
          page.evaluate(
            ([link, there]) =>
              (window as unknown as Fixture).clawtrateFixture.setState((state) => ({
                ...state,
                serviceLinks: {
                  ...state.serviceLinks!,
                  reachable: there as boolean,
                  links: state.serviceLinks!.links.map((each) => ({
                    ...each,
                    trouble:
                      each.service !== "slack" || (link !== "all" && each.id !== link)
                        ? null
                        : ("sign-in-ended" as const),
                  })),
                },
              })),
            [id, reachable] as const,
          );
        // Signed out of Slack, with nothing left there to reach.
        await ends("all", false);
        await expect(row(page, "slack:T0HARBOUR")).toContainText("Needs to sign in again");
        await service(page, "slack:T0HARBOUR", "Slack");
        await expect(page.getByTestId("service-unreachable")).toHaveCount(0);
        const desk = page.getByTestId("link-link-desk");
        await expect(desk.getByRole("button")).toHaveText(["Sign in again", "Unlink"]);
        // Signed in again: the conversation answers, the channel doesn't yet.
        await ends("link-desk", true);
        await expect(desk).toContainText("This link ended, so");
        await expect(desk).toContainText("Link it again to go on.");
        await expect(desk).not.toContainText("sign-in");
        await expect(desk.getByRole("button")).toHaveText(["Take off the list"]);
        await expect(page.getByRole("button", { name: "Link a channel" })).toBeEnabled();
        await page.getByRole("button", { name: "Back to Connections" }).click();
        await expect(row(page, "slack:T0HARBOUR")).toContainText("Link ended");
      });

      test("#4187: another Owner's link, and one still being removed", async ({ page }) => {
        await connections(page, "others", theme);
        await service(page, "slack:T0HARBOUR", "Slack");
        const raes = page.getByTestId("link-link-slack-rae");
        await expect(raes).toContainText("Rae's direct messages with Clawtrate");
        await expect(raes).toContainText(
          "Goes to Quartermaster of the Family Calendar and Errands. Only Rae can change it.",
        );
        await expect(raes.getByRole("button")).toHaveCount(0);
        await picture(page, name("others"));

        // Its row stays while something is kept there, so that it can be found.
        await connections(page, "cleanup", theme);
        await expect(row(page, "slack:T0HARBOUR")).toContainText("No access");
        await picture(page, name("cleanup-list"));
        await service(page, "slack:T0HARBOUR", "Slack");
        await expect(page.getByTestId("link-link-slack")).toContainText(
          "Unlinked. Still removing Clawtrate from Slack.",
        );
        await picture(page, name("cleanup"));
      });

      test("#4187: linking from Slack: waiting for the browser, choosing the bot, and linked", async ({
        page,
      }) => {
        await connections(page, "browser", theme);
        await service(page, "slack", "Slack");
        const card = page.getByTestId("service-slack");
        await expect(card).toContainText(PRESS_ALLOW);
        await picture(page, name("browser"));
        await card.getByRole("button", { name: "Cancel" }).click();
        await expect(card).toContainText("Not linked. Nothing changed.");
        await card.getByRole("button", { name: "Add to Slack" }).click();
        const confirm = page.getByTestId("link-confirm");
        await expect(confirm.getByRole("heading")).toHaveText("Let Otto answer you in Slack?");
        await expect(confirm).toContainText(
          "Only you, in your direct messages with Clawtrate in Harbour Press",
        );
        await expect(confirm).toContainText("Otto answers from its memory and Knowledge.");
        await expect(confirm).not.toContainText("Its answers go to");
        await picture(page, name("confirm"));
        await confirm.getByRole("button", { name: "Link", exact: true }).click();
        const done = page.getByTestId("link-done");
        await expect(done.getByRole("heading")).toHaveText(/ is linked$/);
        await expect(done).toContainText("Send Clawtrate a message in Slack to ask Otto.");
        const open = done.getByRole("link", { name: "Open Slack", exact: true });
        await expect(open).toHaveAttribute(
          "href",
          "https://slack.com/app_redirect?app=A0CLAWTRATE&team=T0HARBOUR",
        );
        await expect(open).toBeFocused();
        await picture(page, name("linked"));
        await done.getByRole("button", { name: "Done" }).click();
        await expect(done).toHaveCount(0);
        await expect(page.getByTestId("service-workspace")).toContainText("Harbour Press");
        await expect(title(page)).toBeFocused();
        // Said once: the engine still keeps how it ended, and opening Settings again says nothing.
        await escapeSettings(page);
        await openConnections(page);
        await expect(row(page, "slack:T0HARBOUR")).toBeVisible();
        await settle(page);
        await expect(page.getByRole("dialog", { name: /is linked/ })).toHaveCount(0);
      });

      test("#4187: how a linking ended before this window opened isn't shown again, nor one on another device", async ({
        page,
      }) => {
        for (const scene of ["made", "admin"]) {
          await connections(page, scene, theme);
          await settle(page);
          await expect(page.getByTestId("link-done")).toHaveCount(0);
          await expect(page.getByTestId("link-admin")).toHaveCount(0);
          await expect(page.getByText(/Not linked/)).toHaveCount(0);
        }
        await connections(page, "elsewhere", theme);
        await service(page, "slack", "Slack");
        await engineStep(page, "made");
        await expect(page.getByTestId("service-links")).toContainText("Goes to Otto.");
        await expect(page.getByTestId("link-done")).toHaveCount(0);
      });

      test("#6414: a conversation on another computer says what linking it here ends, and Link here instead links it", async ({
        page,
      }) => {
        await connections(page, "confirm", theme, { says: "held" });
        const confirm = page.getByTestId("link-confirm");
        await expect(confirm.getByRole("alert")).toHaveCount(0);
        await confirm.getByRole("button", { name: "Link", exact: true }).click();
        await expect(confirm.getByRole("alert")).toHaveText(
          "This conversation is linked on another of your computers. If you link it here, the bot there stops answering.",
        );
        const instead = confirm.getByRole("button", { name: "Link here instead" });
        await expect(instead).toBeFocused();
        await expect(confirm.getByRole("button", { name: "Link", exact: true })).toHaveCount(0);
        await picture(page, name("elsewhere"));
        await page.keyboard.press("Enter");
        await expect(page.getByTestId("link-done")).toBeVisible();
      });

      test("#4187: what the engine refuses is said on the card, and Cancel and Escape close it all the same", async ({
        page,
      }) => {
        for (const close of ["Cancel", "Escape"]) {
          await connections(page, "confirm", theme, { says: "refuse" });
          const confirm = page.getByTestId("link-confirm");
          await confirm.getByRole("button", { name: "Link", exact: true }).click();
          await expect(confirm.getByRole("alert")).toHaveText(REFUSED);
          if (close === "Cancel") {
            await picture(page, name("refused"));
            await confirm.getByRole("button", { name: "Cancel" }).click();
          } else await page.keyboard.press("Escape");
          await expect(confirm).toHaveCount(0);
          await expect(
            page.getByRole("region", { name: "Connections" }).getByRole("alert"),
          ).toHaveText(REFUSED);
          // Nothing is left waiting: it can be started again.
          await engineStep(page, "answer");
          await service(page, "slack", "Slack");
          await page.getByRole("button", { name: "Add to Slack" }).click();
          await expect(confirm.getByRole("button", { name: "Link", exact: true })).toBeEnabled();
        }
      });

      test("#4187: a page with a link says that it waits for Slack, with Cancel, and how that ended", async ({
        page,
      }) => {
        await connections(page, "ended", theme, { says: "wait" });
        await service(page, "slack:T0HARBOUR", "Slack");
        const again = page.getByRole("button", { name: /^Sign in again/ });
        const linking = page.getByTestId("service-linking");
        await expect(linking).toHaveCount(0);
        await again.click();
        await expect(linking).toContainText(PRESS_ALLOW);
        await expect(again).toBeDisabled();
        await picture(page, name("waiting"));
        await linking.getByRole("button", { name: "Cancel" }).click();
        await expect(linking).toContainText("Not linked. Nothing changed.");
        await expect(linking.getByRole("button")).toHaveCount(0);
        for (const [step, said] of [
          ["expired", "The time ran out. Nothing was linked."],
          ["refused", "Couldn't link. Nothing changed."],
        ] as const) {
          await again.click();
          await expect(linking).toContainText(PRESS_ALLOW);
          await engineStep(page, step);
          if (step === "expired")
            await page.getByTestId("link-expired").getByRole("button", { name: "Done" }).click();
          await expect(linking).toContainText(said);
          await expect(again).toBeEnabled();
        }
        await page.getByRole("button", { name: "Back to Connections" }).click();
        await expect(row(page, "slack:T0HARBOUR")).toContainText("Couldn't link. Nothing changed.");
      });

      test("#4187: with no Google account and nothing linked there are no connections yet, and Add app has the services alone", async ({
        page,
      }) => {
        const list = await connections(page, "offered", theme, { google: "off" });
        await expect(list).toContainText("No connections yet");
        await expect(list).toContainText(
          "Emails and Google accounts aren't available yet for bots on ",
        );
        await expect(page.getByRole("button", { name: "Activity" })).toHaveCount(0);
        await expect(page.getByRole("radiogroup", { name: "Show connections" })).toHaveCount(0);
        await picture(page, name("none"));
        await addApp(page);
        await expect(
          page.getByTestId("connections-add").getByRole("button", { name: /Connect$/ }),
        ).toHaveText([/^Slack/, /^Discord/]);

        await connections(page, "linked", theme, { google: "off" });
        await expect(row(page, "slack:T0HARBOUR")).toBeVisible();
        await expect(page.getByRole("button", { name: "Activity" })).toHaveCount(0);
        await page.getByRole("radio", { name: "By bot" }).click();
        const otto = page.getByTestId("connections-by-bot").getByRole("button", { name: "Otto" });
        await expect(otto).toHaveText(/Slack$/);
        await expect(otto.locator(".cx-uses img")).toHaveCount(1);
        // A bot that answers nowhere says what there is, instead of an empty page.
        await page
          .getByTestId("connections-by-bot")
          .getByRole("button", { name: "Juniper", exact: true })
          .click();
        await expect(page.getByTestId("connections-bot")).toHaveText(
          "No Google account is connected.",
        );
      });

      test("#6358: a device the engine shows no Google accounts is told nothing about them there", async ({
        page,
      }) => {
        const list = await connections(page, "offered", theme, { google: false });
        await expect(list).toContainText("No connections to show");
        await expect(list).not.toContainText("Google");
        await picture(page, name("viewer"));

        await connections(page, "linked", theme, { google: false });
        await expect(row(page, "slack:T0HARBOUR")).toBeVisible();
        await expect(list).not.toContainText("Google");
        await expect(page.getByRole("button", { name: "Activity" })).toHaveCount(0);
        await page.getByRole("radio", { name: "By bot" }).click();
        const bots = page.getByTestId("connections-by-bot");
        await expect(bots.getByRole("button", { name: "Otto" })).toHaveText(/Slack$/);
        const juniper = bots.getByRole("button", { name: "Juniper", exact: true });
        await expect(juniper).toHaveText("Juniper");
        await juniper.click();
        await expect(page.getByTestId("connections-bot")).toHaveText(
          "Google accounts aren't shown here.",
        );
      });

      test("#6358: each place's row says it once, with what it needs after it", async ({
        page,
      }) => {
        await connections(page, "linked", theme, { google: "mixed" });
        const slack = row(page, "slack:T0HARBOUR");
        await expect(slack).toHaveAccessibleName(/^Slack, /);
        await expect(slack).toHaveAccessibleDescription("");
        await page.getByRole("radio", { name: "By bot" }).click();
        await page.getByTestId("connections-by-bot").getByRole("button", { name: "Pip" }).click();
        const place = page.getByTestId("bot-places").getByRole("button");
        await expect(place).toHaveAccessibleName("Discord, #rota");
        await expect(place).toHaveAccessibleDescription("");
        await expect(place).toHaveText("DiscordDiscord, #rota#rota");

        await connections(page, "over", theme);
        await expect(slack).toHaveAccessibleName(/^Slack, /);
        await expect(slack).toHaveAccessibleDescription("Link ended");
      });

      test("#4187: by bot, each bot's line names the services it answers in, and its page opens theirs", async ({
        page,
      }) => {
        await connections(page, "linked", theme, { google: "mixed" });
        await page.getByRole("radio", { name: "By bot" }).click();
        const list = page.getByTestId("connections-by-bot");
        const bot = (which: string) => list.getByRole("button", { name: which, exact: true });
        await expect(bot("Otto")).toContainText("Calendar and Slack");
        await expect(bot("Pip")).toContainText("Gmail, Calendar and Discord");
        await expect(bot("Juniper")).toContainText("No access");
        // A logo for each: Google's, then the service's.
        await expect(bot("Otto").locator(".cx-uses img")).toHaveCount(2);
        await expect(bot("Pip").locator(".cx-uses img")).toHaveCount(2);
        await expect(bot("Juniper").locator(".cx-uses img")).toHaveCount(0);
        await picture(page, name("by-bot"));
        await bot("Pip").click();
        const places = page.getByTestId("bot-places");
        await expect(places.getByRole("button")).toHaveCount(1);
        await picture(page, name("bot"));
        // Not all of it goes with the accounts, and what is said after is true.
        await page.getByRole("button", { name: "Remove all of Pip's Google access" }).click();
        const ask = page.getByTestId("confirm");
        await expect(ask.getByRole("heading")).toHaveText("Remove all of Pip's Google access?");
        await ask.getByRole("button", { name: "Remove access", exact: true }).click();
        await expect(page.getByTestId("b-announcer")).toHaveText(
          "Pip's access to desk@example.com and club@example.com removed",
        );
        await places.getByRole("button", { name: "Discord, #rota" }).click();
        await expect(title(page)).toHaveText("Discord");
        await expect(title(page)).toBeFocused();
        await expect(page.getByTestId("link-link-discord")).toContainText("Goes to Pip.");
        await page.getByRole("button", { name: "Back to Connections" }).click();
        await expect(bot("Pip")).toContainText("Discord");
      });

      for (const [scene, needs, said, buttons] of [
        [
          "moved",
          "Linked from another computer",
          "You linked this place from another computer, so Otto no longer answers there.",
          ["Take off the list"],
        ],
        [
          "over",
          "Link ended",
          "This link ended, so Otto no longer answers there. Link it again to go on.",
          ["Add to Slack", "Take off the list"],
        ],
        [
          "unrevoked",
          "Remove it in Slack",
          "Unlinked, but Slack didn't confirm that Clawtrate's sign-in there ended. Remove Clawtrate in Slack to be sure.",
          ["Take off the list"],
        ],
      ] as const)
        test(`#4187: a link that is over already says why and is taken off the list with no question: ${scene}`, async ({
          page,
        }) => {
          await connections(page, scene, theme);
          await expect(row(page, "slack:T0HARBOUR")).toContainText(needs);
          await expect(row(page, "slack:T0HARBOUR")).toContainText("No access");
          await service(page, "slack:T0HARBOUR", "Slack");
          const link = page.getByTestId("link-link-slack");
          await expect(link).toContainText(said);
          await expect(link.getByRole("button")).toHaveText([...buttons]);
          // No link here works, so nothing says what a linked bot can do, only how messages travel.
          await expect(page.getByTestId("service-can-do")).toHaveCount(0);
          await expect(page.getByText(TRANSIT)).toBeVisible();
          await picture(page, name(scene));
          await link.getByRole("button", { name: /^Take off the list/ }).click();
          await expect(page.getByTestId("b-announcer")).toHaveText("Taken off the list");
          await expect(page.getByTestId("service-slack")).toBeVisible();
          await expect(page.getByText("Unlinked. Linking again starts over.")).toHaveCount(0);
          await expect(title(page)).toBeFocused();
          await page.getByRole("button", { name: "Back to Connections" }).click();
          await expect(row(page, "discord")).toBeVisible();
          await expect(row(page, "slack:T0HARBOUR")).toHaveCount(0);
        });

      test("#4187: Add an app has Google, Slack and Discord, finds one by name, and opens its page", async ({
        page,
      }) => {
        await connections(page, "linked", theme, { google: "offered" });
        await expect(page.getByTestId("connections-start")).toBeVisible();
        await picture(page, name("together"));
        await addApp(page);
        const add = page.getByTestId("connections-add");
        await expect(app(page, "Google Add account")).toBeVisible();
        await expect(app(page, "Slack Manage")).toBeVisible();
        await expect(app(page, "Discord Manage")).toBeVisible();
        await picture(page, name("add-app"));
        const find = add.getByRole("searchbox", { name: "Find an app" });
        await find.fill("gmail");
        await expect(app(page, "Google Add account")).toBeVisible();
        await expect(app(page, "Slack Manage")).toHaveCount(0);
        await find.fill("tasks");
        await expect(add.getByRole("status")).toHaveText('No app matches "tasks".');
        await find.fill("disc");
        await app(page, "Discord Manage").click();
        await expect(add).toHaveCount(0);
        await expect(title(page)).toHaveText("Discord");
        await settle(page);
        await expect(title(page)).toBeFocused();
        await expect(page.getByTestId("link-link-discord")).toBeVisible();
      });

      test("#4187: what linking asks shows over the bots too, once no other card is open", async ({
        page,
      }) => {
        await connections(page, "offered", theme, { says: "wait" });
        await service(page, "slack", "Slack");
        await page.getByRole("button", { name: "Add to Slack" }).click();
        await page.getByRole("button", { name: "Back to Connections" }).click();
        await page.getByRole("radio", { name: "By bot" }).click();
        await addApp(page);
        const add = page.getByTestId("connections-add");
        // With no row yet, what Slack is waited for stands here.
        await expect(app(page, "Slack Connect")).toContainText(PRESS_ALLOW);
        await engineStep(page, "back");
        const confirm = page.getByTestId("link-confirm");
        await settle(page);
        await expect(confirm).toHaveCount(0);
        await add.getByRole("button", { name: "Close" }).click();
        await expect(confirm).toBeVisible();
      });

      test("#4187: the arrow keys move between the bots, and Enter or Space chooses", async ({
        page,
      }) => {
        await connections(page, "linked", theme);
        await service(page, "slack:T0HARBOUR", "Slack");
        await page
          .getByRole("button", { name: "Change bot, Your direct messages with Clawtrate" })
          .click();
        const pick = page.getByTestId("link-pick");
        const bot = (which: RegExp) => pick.getByRole("radio", { name: which });
        await page.keyboard.press("Tab");
        await expect(bot(/^Otto/)).toBeFocused();
        await page.keyboard.press("ArrowUp");
        // Marlow can't be chosen, so the keys pass over it.
        await expect(bot(/^Juniper/)).toBeFocused();
        await expect(bot(/^Otto/)).toHaveAttribute("aria-checked", "true");
        await page.keyboard.press("ArrowDown");
        await page.keyboard.press("ArrowDown");
        await expect(bot(/^Pip/)).toBeFocused();
        await page.keyboard.press("ArrowDown");
        await expect(bot(/^Quartermaster/)).toBeFocused();
        await page.keyboard.press("Enter");
        await expect(page.getByTestId("link-move").getByRole("heading")).toHaveText(
          /^Move your Slack messages from Otto to Quartermaster/,
        );
      });

      test("#4187: the bot offered first is the one the person came from, else the Main Bot", async ({
        page,
      }) => {
        const asks = page.getByTestId("link-confirm").getByRole("heading");
        // Otto's chat is open behind Settings.
        await connections(page, "confirm", theme);
        await expect(asks).toHaveText("Let Otto answer you in Slack?");
        // From Pip's own page.
        await connections(page, "offered", theme);
        await page.getByRole("radio", { name: "By bot" }).click();
        await page
          .getByTestId("connections-by-bot")
          .getByRole("button", { name: "Pip", exact: true })
          .click();
        await page.getByRole("button", { name: "Back to Connections" }).click();
        await service(page, "slack", "Slack");
        await page.getByRole("button", { name: "Add to Slack" }).click();
        await expect(asks).toHaveText("Let Pip answer you in Slack?");
        // From Pip's chat, where Otto answers in that place already: nothing is to move.
        await openFixture(
          page,
          "scene=main&bot=pip&panel=closed&engine=on&connections=on&services=move",
          theme,
        );
        await openConnections(page);
        await expect(asks).toHaveText("Let Otto answer you in Slack?");
        // From the chat of one that can't be linked.
        await openFixture(
          page,
          "scene=main&bot=marlow&panel=closed&engine=on&connections=on&services=confirm",
          theme,
        );
        await openConnections(page);
        await expect(asks).toHaveText("Let main answer you in Slack?");
      });

      test("#4187: the keyboard is on the next press as each question opens, and one bot alone has nothing to change", async ({
        page,
      }) => {
        await connections(page, "confirm", theme);
        const confirm = page.getByTestId("link-confirm");
        const link = confirm.getByRole("button", { name: "Link", exact: true });
        const change = confirm.getByRole("button", { name: "Change" });
        await expect(link).toBeFocused();
        await change.focus();
        await page.keyboard.press("Enter");
        await expect(confirm.getByRole("radio", { name: /^Otto/ })).toBeFocused();
        await page.keyboard.press("ArrowDown");
        await page.keyboard.press("Enter");
        await expect(confirm.getByRole("heading")).toHaveText("Let Pip answer you in Slack?");
        await expect(link).toBeFocused();
        await page.keyboard.press("Enter");
        await expect(
          page.getByTestId("link-done").getByRole("link", { name: "Open Slack" }),
        ).toBeFocused();

        await connections(page, "mentioning", theme);
        await engineStep(page, "expired");
        await expect(page.getByRole("button", { name: "Start again" })).toBeFocused();

        await connections(page, "confirm", theme);
        await expect(change).toBeVisible();
        await page.evaluate(() =>
          (window as unknown as Fixture).clawtrateFixture.setState((state) => ({
            ...state,
            bots: state.bots.filter(({ id }) => id === "otto"),
          })),
        );
        await expect(change).toHaveCount(0);
        await expect(link).toBeEnabled();
      });

      test("#4187: linking Slack again where a bot already answers moves it, after asking", async ({
        page,
      }) => {
        await connections(page, "move", theme);
        const confirm = page.getByTestId("link-confirm");
        // The bot already there is chosen, so nothing moves unless the person chooses another.
        await expect(confirm.getByRole("heading")).toHaveText("Let Otto answer you in Slack?");
        await confirm.getByRole("button", { name: "Change" }).click();
        await confirm.getByRole("radio", { name: /^Pip/ }).click();
        await expect(confirm.getByRole("heading")).toHaveText(
          "Move your Slack messages from Otto to Pip?",
        );
        await expect(confirm).toContainText(
          "Only you, in your direct messages with Clawtrate in Harbour Press",
        );
        await expect(confirm.getByRole("button", { name: "Move", exact: true })).toBeVisible();
        await picture(page, name("move-on-link"));
      });

      test("#4187: another bot takes over a link that lacks a permission only after asking, by both names", async ({
        page,
      }) => {
        await connections(page, "permission", theme);
        await service(page, "slack:T0HARBOUR", "Slack");
        await page.getByRole("button", { name: "Allow in Slack" }).click();
        const confirm = page.getByTestId("link-confirm");
        await confirm.getByRole("button", { name: "Change" }).click();
        await confirm.getByRole("radio", { name: /^Pip/ }).click();
        await expect(confirm.getByRole("heading")).toHaveText(
          "Move your Slack messages from Otto to Pip?",
        );
        await confirm.getByRole("button", { name: "Move", exact: true }).click();
        await page.getByTestId("link-done").getByRole("button", { name: "Done" }).click();
        await expect(page.getByTestId("service-links")).toContainText("Goes to Pip.");
        await expect(page.getByTestId("service-links")).not.toContainText("Goes to Otto.");
      });

      test("#4187: Slack's admin has to approve, and no bot can be linked yet", async ({
        page,
      }) => {
        await connections(page, "offered", theme, { says: "wait" });
        await service(page, "slack", "Slack");
        await page.getByRole("button", { name: "Add to Slack" }).click();
        await expect(page.getByTestId("service-slack")).toContainText(PRESS_ALLOW);
        await engineStep(page, "admin");
        const admin = page.getByTestId("link-admin");
        await expect(admin.getByRole("heading")).toHaveText(
          "Your Slack admin has to approve Clawtrate first",
        );
        await expect(admin).toContainText(
          "No link was made. Once they approve it, press Add to Slack again.",
        );
        await picture(page, name("admin"));
        await admin.getByRole("button", { name: "Done" }).click();
        await expect(admin).toHaveCount(0);
        // The button the card names has the keyboard again.
        await expect(page.getByRole("button", { name: "Add to Slack" })).toBeFocused();

        await connections(page, "codex", theme);
        await service(page, "slack", "Slack");
        const card = page.getByTestId("service-slack");
        await expect(card).toContainText(
          "This works with Claude Code bots for now. Yours run on Codex.",
        );
        await expect(card.getByRole("button", { name: "Add to Slack" })).toBeDisabled();
        await picture(page, name("codex"));
      });

      test("#4187: signing in to Discord links your direct messages there, and a channel is linked where its command was used", async ({
        page,
      }) => {
        const confirm = page.getByTestId("link-confirm");
        await connections(page, "direct", theme);
        await expect(confirm.getByRole("heading")).toHaveText("Let Otto answer you in Discord?");
        await expect(confirm).toContainText("Who sees the answersOnly you");
        await expect(confirm).not.toContainText("/clawtrate");
        await picture(page, name("direct"));
        await confirm.getByRole("button", { name: "Link", exact: true }).click();
        const linked = page.getByTestId("link-done");
        await expect(linked).toContainText("Send Clawtrate a message in Discord to ask Otto.");
        const own = linked.getByRole("link", { name: "Open Discord", exact: true });
        await expect(own).toHaveAttribute("href", "https://discord.com/users/900000000000000001");
        await expect(own).toBeFocused();
        await picture(page, name("linked-direct"));
        await linked.getByRole("button", { name: "Done" }).click();
        await expect(row(page, "discord")).toContainText("Direct messages");

        await connections(page, "place", theme);
        await expect(confirm.getByRole("heading")).toHaveText("Let Otto answer in #rota?");
        // Discord names no server, so the channel itself opens there.
        await expect(confirm.getByRole("link", { name: "Open in Discord" })).toHaveAttribute(
          "href",
          "https://discord.com/channels/880000000000000001/880000000000000002",
        );
        await confirm.getByRole("button", { name: "Change" }).click();
        await confirm.getByRole("radio", { name: /^Pip/ }).click();
        await expect(confirm.getByRole("heading")).toHaveText("Let Pip answer in #rota?");
        await picture(page, name("place"));
        await confirm.getByRole("button", { name: "Link", exact: true }).click();
        await expect(confirm).toHaveCount(0);
        const done = page.getByTestId("link-done");
        await expect(done.getByRole("heading")).toHaveText("Pip is linked");
        await expect(done).toContainText("Use /ask in #rota to ask Pip.");
        await expect(done.getByRole("link", { name: "Open Discord", exact: true })).toHaveAttribute(
          "href",
          "https://discord.com/channels/880000000000000001/880000000000000002",
        );
        await expect(done.getByRole("link", { name: "Add to server" })).toBeVisible();
        await picture(page, name("linked-place"));
        await done.getByRole("button", { name: "Done" }).click();
        await expect(done).toHaveCount(0);
        await expect(row(page, "discord")).toContainText("#rota");
      });
    });
  }
}

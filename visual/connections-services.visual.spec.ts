// Slack and Discord in Settings › Connections (#4187), in the fixture's made-up workspace and server
// (apps/desktop/src/fixture/service-links.ts): their rows on the list; a service's page with its
// links, Change bot, Unlink and "…"; both in Add an app; what lets a bot use its tools and accounts
// from there; why a link ended, with what repairs it; linking from Slack, step by step, and how it
// can end; the command Discord asks for, and the place it confirms. Wide and at phone width, dark
// and light.

import { test, type Page } from "@playwright/test";
import type { BridgeCommand, ClawtrateState } from "../packages/core/src/index.ts";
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
  "Messages pass through Clawtrate's server on their way to your computer. It doesn't keep or log them.";

const title = (page: Page) => page.locator("#b-section-title");

/**
 * Settings › Connections open on its list, with Slack and Discord in the scene's state. `says`: how
 * the engine answers, at once unless named. `google`: Google accounts are connected too, and with
 * "offered" another can be.
 */
async function connections(
  page: Page,
  scene: string,
  theme: "dark" | "light",
  { says, google = true }: { says?: "refuse" | "wait"; google?: boolean | "offered" } = {},
) {
  await openFixture(
    page,
    `scene=main&${OTTO_DISK}&panel=closed&engine=on${google ? "&connections=on" : ""}${google === "offered" ? "&google=mail,calendar" : ""}&services=${scene}${says ? `&servicesay=${says}` : ""}`,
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

type EngineStep = "back" | "expired" | "refused" | "admin" | "made" | "answer" | "refuse";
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
const REFUSED = "The engine refused that. Nothing changed.";
/** Everything turning on the bot's tools and accounts means, beyond the line on its row. */
const USE_MEANS = [
  "The first use of a connected account in a request asks too.",
  "After a command, a web page, a forwarded message or someone else's file, accounts stay closed for the rest of that chat.",
  "Settings, other bots, saved logins and the computer's screen are never used from there.",
  "Whoever runs your Slack workspace may be able to read this chat.",
];
/** The same in the question, whose first sentence stands without the row. */
const ASK_MEANS = [
  "It asks on your own device before a change, a command, a web address or an email, and the first time a request uses a connected account.",
  ...USE_MEANS.slice(1),
];
const READ_MEANS = [
  "Slack will ask to let Clawtrate view every public channel it was added to, with its messages. Your bot reads only #desk.",
  "Once it has read the channel, accounts stay closed for the rest of that chat.",
];

type Fixture = {
  clawtrateFixture: {
    sent: BridgeCommand[];
    setState: (change: (state: ClawtrateState) => ClawtrateState) => void;
  };
};

/** Otto's link in Slack ends, Otto is removed, or the engine is away with everything it said. */
const goes = (page: Page, what: "link" | "bot" | "connection") =>
  page.evaluate((gone) => {
    (window as unknown as Fixture).clawtrateFixture.setState((state) => {
      const { serviceLinks, ...rest } = state;
      if (gone === "connection" || !serviceLinks) return rest;
      if (gone === "bot") return { ...state, bots: state.bots.filter(({ id }) => id !== "otto") };
      const links = serviceLinks.links.map((each) =>
        each.id === "link-slack" ? { ...each, trouble: "app-removed" as const } : each,
      );
      return { ...state, serviceLinks: { ...serviceLinks, links } };
    });
  }, what);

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

/** A service's row on the list. */
const row = (page: Page, id: string) =>
  page.getByTestId("connections").locator(`[data-page="connection:${id}"]`);

/** A service's page, opened from its row, with the keyboard on its title. */
async function service(page: Page, id: string, name: "Slack" | "Discord") {
  await row(page, id).click();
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
        const discord = row(page, "discord:880000000000000001");
        await expect(discord).toContainText("Riverside Rowing");
        await expect(discord.getByRole("img", { name: /Pip/ })).toBeVisible();
        await picture(page, name("list"));
      });

      test("#4187: a service with nothing linked offers it, says what it asks for and how messages travel", async ({
        page,
      }) => {
        const list = await connections(page, "offered", theme);
        await expect(row(page, "slack")).toContainText(
          "Ask a bot from your Slack direct messages.",
        );
        await expect(row(page, "discord")).toContainText("Ask a bot privately from Discord.");
        await picture(list, name("offered-list"));
        await service(page, "slack", "Slack");
        const card = page.getByTestId("service-slack");
        await expect(card).toContainText(PERMISSION);
        await expect(page.getByText(TRANSIT)).toBeVisible();
        await expect(card.getByRole("button", { name: "Add to Slack" })).toBeEnabled();
        await picture(page, name("add-slack"));
        await page.getByRole("button", { name: "Back to Connections" }).click();
        await expect(row(page, "slack")).toBeFocused();
        await service(page, "discord", "Discord");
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
        await expect(canDo).toContainText("Answer from its own files");
        await expect(canDo).toContainText("Its answers go to Slack.");
        await expect(canDo).toContainText("Who sees the answers");
        await expect(canDo).toContainText("Only you");
        await expect(page.getByText(TRANSIT)).toBeVisible();
        await expect(page.getByText(/Choose channel|Read channel|Post a reply/)).toHaveCount(0);
        await expect(canDo).toContainText("Ask my bot");
        await expect(canDo).toContainText(
          "On any message in Slack, open “…”, then Connect to apps. It works in every channel, and you alone see the answer.",
        );
        await expect(canDo).toContainText("Up to 32 MB each, both ways.");
        await expect(canDo).toContainText(
          "Answers in Slack carry the bot's name and one of Clawtrate's pictures.",
        );
        await picture(page, name("slack"));
        await page.getByRole("button", { name: "Back to Connections" }).click();
        await service(page, "discord:880000000000000001", "Discord");
        await expect(page.getByTestId("link-link-discord")).toContainText("#rota");
        await expect(page.getByTestId("service-can-do")).toContainText(
          "Up to 20 MB each, both ways.",
        );
        await expect(page.getByTestId("service-can-do")).toContainText(
          "Answers in Discord come from Clawtrate and say the bot's name.",
        );
        await expect(page.getByTestId("service-can-do")).toContainText(
          "Mention Clawtrate in a channel, and it answers in a thread. You alone see each answer first.",
        );
        await expect(page.getByRole("switch")).toHaveCount(0);
        await picture(page, name("discord"));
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
        const codex = page.getByRole("switch", {
          name: "Let Marlow use its tools and accounts",
        });
        await expect(codex).toBeDisabled();
        await expect(codex).toHaveAttribute("aria-checked", "false");
        await expect(codex).toHaveAccessibleDescription("Not possible with Codex yet.");
        await aligned(page);
        await picture(page, name("nouse"));
      });

      test("#4187: a channel is linked by mentioning Clawtrate there, and the person sees each answer first", async ({
        page,
      }) => {
        await connections(page, "mention", theme);
        const confirm = page.getByTestId("link-confirm");
        await expect(confirm.getByRole("heading")).toHaveText(/^Link .+ to #desk\?$/);
        await expect(confirm).toContainText("Where you mentioned Clawtrate");
        await expect(confirm).toContainText("Slack workspaceHarbour Press");
        await expect(confirm).toContainText("Only you, until you post one");
        await picture(page, name("mention"));
        await confirm.getByRole("button", { name: "Link", exact: true }).click();
        await expect(page.getByTestId("link-done")).toContainText(
          /Mention Clawtrate in #desk to ask .+\./,
        );

        await connections(page, "unnamed", theme);
        await expect(page.getByTestId("link-confirm").getByRole("heading")).toHaveText(
          /^Link .+ to the channel where you mentioned Clawtrate at .+\?$/,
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
          "You alone see each answer first, with Post and Don't post, in Slack and in Clawtrate.",
        );
        await expect(page.getByTestId("service-can-do")).not.toContainText("Who sees the answers");
        // What the bot can use in Clawtrate is for the person's own conversation alone.
        await expect(page.getByRole("switch", { name: /use its tools and accounts/ })).toHaveCount(
          1,
        );
        await expect(
          page.getByText("To link a channel, mention Clawtrate there, then choose the bot here."),
        ).toBeVisible();
        await aligned(page);
        await picture(page, name("channel"));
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
        await expect(pick).toContainText("Runs on Codex. Not available here yet.");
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
        await expect(page.getByRole("note").getByRole("listitem")).toHaveText(READ_MEANS);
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
      });

      test("#4187: the question before a switch goes on goes with the link, the bot or the connection", async ({
        page,
      }) => {
        for (const gone of ["link", "bot", "connection"] as const) {
          await connections(page, "linked", theme);
          await service(page, "slack:T0HARBOUR", "Slack");
          await page.getByRole("switch", { name: "Let Otto use its tools and accounts" }).click();
          const ask = page.getByTestId("link-turn-on");
          await expect(ask).toBeVisible();
          await goes(page, gone);
          await expect(ask).toHaveCount(0);
          expect(await switched(page)).toEqual([]);
          // Its switch went too, so the keyboard is on the page's title.
          if (gone === "link") await expect(title(page)).toBeFocused();
        }
      });

      test("#4187: Choose channel lists the channels only while Read channel is on, and asks before it moves", async ({
        page,
      }) => {
        await connections(page, "channel", theme);
        await service(page, "slack:T0HARBOUR", "Slack");
        await page.getByTestId("channel-link-desk").click();
        const choose = page.getByTestId("link-channel");
        await expect(choose).toContainText(
          "Mention Clawtrate in the channel you want, then choose the bot here.",
        );
        await expect(choose.getByText("#proofs")).toHaveCount(0);
        await picture(page, name("choose-off"));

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
          const at = id === "slack" ? "slack:T0HARBOUR" : "discord:880000000000000001";
          await expect(row(page, at)).toContainText(needs);
          await service(page, at, id === "slack" ? "Slack" : "Discord");
          const link = page.getByTestId(`link-link-${id}`);
          await expect(link).toContainText(said);
          await expect(link.getByRole("button")).toHaveText(repair ? [repair, "Unlink"] : "Unlink");
          await expect(page.getByRole("switch")).toHaveCount(0);
          // What Slack will ask for stands beside each button that opens it.
          await expect(link.getByText(PERMISSION)).toHaveCount(repair ? 1 : 0);
          await expect(
            page.getByTestId("service-can-do").getByText("Who sees the answers"),
          ).toHaveCount(0);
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
            await expect(confirm.getByRole("heading")).toHaveText(
              "Link Otto to your Slack messages in Harbour Press?",
            );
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

        await connections(page, "cleanup", theme);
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
        await expect(card).toContainText("Waiting for Slack in your browser");
        await picture(page, name("browser"));
        await card.getByRole("button", { name: "Cancel" }).click();
        await expect(card).toContainText("Not linked. Nothing changed.");
        await card.getByRole("button", { name: "Add to Slack" }).click();
        const confirm = page.getByTestId("link-confirm");
        await expect(confirm.getByRole("heading")).toHaveText(
          /^Link .+ to your Slack messages in Harbour Press\?$/,
        );
        await expect(confirm).toContainText("Only you, in your direct messages with Clawtrate");
        await picture(page, name("confirm"));
        await confirm.getByRole("button", { name: "Link", exact: true }).click();
        const done = page.getByTestId("link-done");
        await expect(done.getByRole("heading")).toHaveText(/ is linked$/);
        await expect(done).toContainText(/^.*Message Clawtrate in Slack to ask .+\./);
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
          await expect(row(page, "slack")).toContainText(REFUSED);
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
        await expect(linking).toContainText("Waiting for Slack in your browser");
        await expect(again).toBeDisabled();
        await picture(page, name("waiting"));
        await linking.getByRole("button", { name: "Cancel" }).click();
        await expect(linking).toContainText("Not linked. Nothing changed.");
        await expect(linking.getByRole("button")).toHaveCount(0);
        for (const [step, said] of [
          ["expired", "That request ended. Nothing changed."],
          ["refused", "Couldn't link. Nothing changed."],
        ] as const) {
          await again.click();
          await expect(linking).toContainText("Waiting for Slack in your browser");
          await engineStep(page, step);
          await expect(linking).toContainText(said);
          await expect(again).toBeEnabled();
        }
        await page.getByRole("button", { name: "Back to Connections" }).click();
        await expect(row(page, "slack:T0HARBOUR")).toContainText("Couldn't link. Nothing changed.");
      });

      test("#4187: with no Google account there is no Activity and no choice by bot, and Add app has the services alone", async ({
        page,
      }) => {
        await connections(page, "offered", theme, { google: false });
        await expect(row(page, "slack")).toBeVisible();
        await expect(page.getByRole("button", { name: "Activity" })).toHaveCount(0);
        await expect(page.getByRole("radiogroup", { name: "Show connections" })).toHaveCount(0);
        await page.getByRole("button", { name: "Add app", exact: true }).click();
        await expect(
          page.getByTestId("connections-add").getByRole("button", { name: /Connect$/ }),
        ).toHaveText([/^Slack/, /^Discord/]);
      });

      test("#4187: Add an app has Google, Slack and Discord, finds one by name, and opens its page", async ({
        page,
      }) => {
        await connections(page, "linked", theme, { google: "offered" });
        await expect(page.getByTestId("connections-start")).toBeVisible();
        await picture(page, name("together"));
        await page.getByRole("button", { name: "Add app", exact: true }).click();
        const add = page.getByTestId("connections-add");
        const app = (which: string) => add.getByRole("button", { name: which, exact: true });
        await expect(app("Google Add account")).toBeVisible();
        await expect(app("Slack Manage")).toBeVisible();
        await expect(app("Discord Manage")).toBeVisible();
        await picture(page, name("add-app"));
        const find = add.getByRole("searchbox", { name: "Find an app" });
        await find.fill("gmail");
        await expect(app("Google Add account")).toBeVisible();
        await expect(app("Slack Manage")).toHaveCount(0);
        await find.fill("tasks");
        await expect(add.getByRole("status")).toHaveText('No app matches "tasks".');
        await find.fill("disc");
        await app("Discord Manage").click();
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
        await page.getByRole("button", { name: "Add app", exact: true }).click();
        const add = page.getByTestId("connections-add");
        await expect(add).toBeVisible();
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

      test("#4187: linking Slack again where a bot already answers moves it, after asking", async ({
        page,
      }) => {
        await connections(page, "move", theme);
        const confirm = page.getByTestId("link-confirm");
        // The bot already there is chosen, so nothing moves unless the person chooses another.
        await expect(confirm.getByRole("heading")).toHaveText(
          "Link Otto to your Slack messages in Harbour Press?",
        );
        await confirm.getByRole("button", { name: "Change" }).click();
        await confirm.getByRole("radio", { name: /^Pip/ }).click();
        await expect(confirm.getByRole("heading")).toHaveText(
          "Move your Slack messages from Otto to Pip?",
        );
        await expect(confirm).toContainText("Slack workspaceHarbour Press");
        await expect(confirm.getByRole("button", { name: "Move", exact: true })).toBeVisible();
        await picture(page, name("move-on-link"));
      });

      test("#4187: Slack's admin has to approve, and no bot can be linked yet", async ({
        page,
      }) => {
        await connections(page, "offered", theme, { says: "wait" });
        await service(page, "slack", "Slack");
        await page.getByRole("button", { name: "Add to Slack" }).click();
        await expect(page.getByTestId("service-slack")).toContainText(
          "Waiting for Slack in your browser",
        );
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
        await expect(card).toContainText("Your bots run on Codex. Not available here yet.");
        await expect(card.getByRole("button", { name: "Add to Slack" })).toBeDisabled();
        await picture(page, name("codex"));
      });

      test("#4187: Discord asks for its command, then confirms the place it was used", async ({
        page,
      }) => {
        await connections(page, "command", theme);
        const command = page.getByTestId("link-command");
        await expect(command.getByRole("heading")).toHaveText("Use /clawtrate link in Discord");
        await expect(command).toContainText("Signed in to Discord as");
        await expect(command.getByRole("status")).toHaveText("Waiting for /clawtrate link");
        await picture(page, name("command"));

        await connections(page, "place", theme);
        const confirm = page.getByTestId("link-confirm");
        await expect(confirm.getByRole("heading")).toHaveText(/^Link .+ here\?$/);
        await expect(confirm).toContainText("#rota");
        await expect(confirm).toContainText("Where you used /clawtrate link");
        await expect(confirm).toContainText("Discord serverRiverside Rowing");
        await confirm.getByRole("button", { name: "Change" }).click();
        await confirm.getByRole("radio", { name: /^Pip/ }).click();
        await expect(confirm.getByRole("heading")).toHaveText("Link Pip here?");
        await picture(page, name("place"));
        await confirm.getByRole("button", { name: "Link", exact: true }).click();
        await expect(confirm).toHaveCount(0);
        await expect(row(page, "discord:880000000000000001")).toContainText("Riverside Rowing");
      });
    });
  }
}

// A bot team a bot proposed in chat (#4322): its card, the Review team sheet it opens filled in with
// the page behind Edit members, the card once it is saved, and what it says when it can't be reviewed. Put in
// Otto's chat by the fixture's state, and saved by the fixture as the engine saves it (`teams=`).
// Wide and at phone width, dark and light.
import { test, type Page } from "@playwright/test";
import {
  BOT_TEAM_GOAL_MAX_CHARS,
  BOT_TEAM_MAX_BOTS,
  BOT_TEAM_NAME_MAX_CHARS,
  BOT_TEAM_ROLE_MAX_CHARS,
  type ClawtrateState,
  type EngineLine,
  type TranscriptItem,
} from "../packages/core/src/index.ts";
import { contextFor, expect, NOW, openFixture, OTTO_DISK, picture, SIZES } from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.name === "phone")!;

type Proposed = Extract<EngineLine, { kind: "bot-team-proposed" }>;
type Fixture = { setState(change: (state: ClawtrateState) => ClawtrateState): void };

const member = (botId: string, name: string, role: string) => ({ botId, name, role });
/** Otto proposes Real estate, which Pip would lead. */
const NEW: Proposed = {
  ...{ kind: "bot-team-proposed", botId: "otto", proposalId: "new", teamId: null, revision: null },
  team: {
    name: "Real estate",
    goal: "Decide whether a listing is worth a tour and explain the price.",
    example: "Compare 14 Willow Lane with recent sales and tell me whether to book a tour.",
    leadBotId: "pip",
    members: [
      member("pip", "Pip", "Write one buyer brief with a recommendation."),
      member("otto", "Otto", "Find homes that fit the buyer's brief."),
      member("marlow", "Marlow", "Compare asking prices with nearby sales."),
    ],
  },
  receipt: null,
};
/** Otto proposes that Marlow lead the Real estate there is, without Otto. */
const CHANGE: Proposed = {
  ...{ ...NEW, proposalId: "change", teamId: "team-homes", revision: 1 },
  team: {
    ...{ ...NEW.team, leadBotId: "marlow" },
    members: [
      member("marlow", "Marlow", "Compare asking prices and write the brief."),
      member("pip", "Pip", "Find homes that fit the buyer's brief."),
    ],
  },
};

/** The person's ask, the cards and the bot's words, as the whole of Otto's chat. */
async function put(page: Page, ...lines: Proposed[]) {
  await page.evaluate(
    ({ lines, now }) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      const chat = "agent:otto:disk-space";
      const said = (id: string, role: "user" | "assistant", text: string): TranscriptItem => ({
        ...{ id, messageId: id, role, timestamp: now - 300_000, model: null },
        blocks: [{ kind: "text", text }],
      });
      clawtrateFixture.setState((state) => ({
        ...state,
        transcripts: {
          ...state.transcripts,
          [chat]: {
            ...state.transcripts[chat]!,
            runs: [],
            items: [
              said("ask", "user", "Set up a bot team to look for a home with me"),
              ...lines.map((engineLine): TranscriptItem => {
                const id = engineLine.proposalId;
                return {
                  ...{ id, messageId: id, role: "system", timestamp: now - 240_000, model: null },
                  ...{ blocks: [], engineLine },
                };
              }),
              said("words", "assistant", "Have a look at who does what before you save it."),
            ],
          },
        },
      }));
    },
    { lines, now: NOW.getTime() },
  );
}

/** Something another window, or the engine, changed. */
const change = (page: Page, what: "member" | "older" | "revised" | "marlow-gone" | "team-gone") =>
  page.evaluate((what) => {
    const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
    clawtrateFixture.setState((state) => {
      const { connection } = state;
      if (what === "member") return { ...state, connection: { ...connection, canManage: false } };
      if (what === "older")
        return { ...state, connection: { ...connection, botTeamProposals: false } };
      if (what === "team-gone") return { ...state, botTeams: [] };
      if (what === "marlow-gone")
        return { ...state, bots: state.bots.filter((bot) => bot.id !== "marlow") };
      return {
        ...state,
        botTeams: state.botTeams!.map((team) => ({ ...team, revision: team.revision + 1 })),
      };
    });
  }, what);

const open = (page: Page, teams: "none" | "one", theme: "dark" | "light" = "dark") =>
  openFixture(
    page,
    `scene=main&${OTTO_DISK}&access=admin&panel=closed&engine=on&teams=${teams}`,
    theme,
  );

const cardOf = (page: Page) => page.getByTestId("team-proposal");
/** The sheet Review opens from the card. */
async function review(page: Page) {
  await cardOf(page).getByRole("button", { name: "Review" }).click();
  return page.getByTestId("bot-team-sheet");
}

for (const [size, theme] of [
  [WIDE, "dark"],
  [WIDE, "light"],
  [PHONE, "dark"],
  [PHONE, "light"],
] as const) {
  const shot = (page: Page, name: string) =>
    picture(page, `bot-team-proposal-${name}-${theme}-${size.name}.png`);

  test.describe(`a proposed bot team, ${size.name} ${theme}`, () => {
    test.use(contextFor(size, theme));

    test("#4322: Review shows every field and saves what the person left in it, and the card says so", async ({
      page,
    }) => {
      await open(page, "none", theme);
      await put(page, NEW);
      const card = cardOf(page);
      await expect(card.getByRole("heading")).toHaveText("New bot team: Real estate");
      await expect(card.getByRole("listitem")).toHaveText([
        "Pip LeadWrite one buyer brief with a recommendation.",
        "OttoFind homes that fit the buyer's brief.",
        "MarlowCompare asking prices with nearby sales.",
      ]);
      await shot(page, "card");
      await card.getByRole("button", { name: "Review" }).click();
      const sheet = page.getByTestId("bot-team-sheet");
      await expect(sheet.getByRole("heading", { name: "Review team" })).toBeFocused();
      await expect(sheet.getByText("Suggested by Otto", { exact: true })).toBeVisible();
      await expect(sheet.getByLabel("Team name")).toHaveValue(NEW.team.name);
      await expect(sheet.getByLabel("Shared goal")).toHaveValue(NEW.team.goal!);
      await expect(sheet.getByTestId("team-lead")).toContainText("Pip");
      for (const { name, role } of NEW.team.members)
        await expect(sheet.getByRole("textbox", { name })).toHaveValue(role);
      await expect(
        sheet.getByText(
          "Each bot keeps its own permissions. Joining a team shares no logins or private chats.",
        ),
      ).toBeAttached();
      await expect(sheet.getByRole("button", { name: "Create team" })).toBeInViewport();
      await expect(sheet.getByRole("radio", { name: "Through the lead" })).toBeChecked();
      await shot(page, "sheet");
      await sheet.getByLabel("Team name").fill("Homes");
      await sheet.getByRole("button", { name: "Edit members" }).click();
      await expect(sheet.getByLabel("Example task")).toHaveValue(NEW.team.example!);
      for (const { name } of NEW.team.members)
        await expect(sheet.getByRole("checkbox", { name })).toBeChecked();
      await shot(page, "sheet-members");
      await sheet.getByRole("button", { name: "Done" }).click();
      await expect(sheet.getByLabel("Team name")).toHaveValue("Homes");
      await sheet.getByRole("textbox", { name: "Otto" }).fill("Book the tours.");
      await sheet.getByRole("button", { name: "Create team" }).click();
      await expect(sheet).toHaveCount(0);
      await expect(card.getByText("Created the bot team Homes.")).toBeVisible();
      await expect(card.getByRole("button", { name: "Review" })).toHaveCount(0);
      await shot(page, "saved");
      await card.getByRole("button", { name: "Open the bot team Homes" }).click();
      const settings = page.getByTestId("settings");
      await expect(settings.locator("#sp-team-name")).toHaveText("Homes");
      await expect(settings.getByTestId("team-roles")).toContainText("Book the tours.");
    });

    test("#4322: a proposed change opens Review team with it, and says who leaves", async ({
      page,
    }) => {
      await open(page, "one", theme);
      await put(page, CHANGE);
      const card = cardOf(page);
      await expect(card.getByRole("heading")).toHaveText("Bot team change: Real estate");
      await expect(card.getByRole("listitem")).toHaveText([
        "Marlow LeadCompare asking prices and write the brief.",
        "PipFind homes that fit the buyer's brief.",
        "OttoLeaves the bot team",
      ]);
      await shot(page, "change");
      await card.getByRole("button", { name: "Review" }).click();
      const sheet = page.getByTestId("bot-team-sheet");
      await expect(sheet.getByRole("heading", { name: "Review team" })).toBeVisible();
      await expect(sheet.getByTestId("team-lead")).toContainText("Marlow");
      await expect(sheet.getByRole("textbox", { name: "Otto" })).toHaveCount(0);
      await shot(page, "change-sheet");
      await sheet.getByRole("button", { name: "Edit members" }).click();
      await expect(sheet.getByRole("heading", { name: "Edit team" })).toBeVisible();
      await expect(sheet.getByRole("checkbox", { name: "Otto" })).not.toBeChecked();
      await sheet.getByRole("button", { name: "Done" }).click();
      await sheet.getByRole("button", { name: "Save changes" }).click();
      await expect(card).toContainText("Updated the bot team Real estate.");
    });

    test("#4322: a Member sees the card without Review, and who can save it", async ({ page }) => {
      await open(page, "none", theme);
      await put(page, NEW);
      await change(page, "member");
      const card = cardOf(page);
      await expect(card.getByRole("listitem")).toHaveCount(3);
      await expect(card.getByRole("button")).toHaveCount(0);
      await expect(card).toContainText("Only an Owner or a Manager can save a bot team.");
      await shot(page, "member");
    });
  });
}

const LONG = "Bartholomew-of-the-uninterruptedly-long-harbour-name";
/** As many bots as a team takes, each with a long name and the longest part it may have. */
const FULL: Proposed = {
  ...{ ...NEW, proposalId: "full" },
  team: {
    ...{ ...NEW.team, name: "A".repeat(BOT_TEAM_NAME_MAX_CHARS), leadBotId: "long-1" },
    goal: "Weigh every home against the brief. ".repeat(20).slice(0, BOT_TEAM_GOAL_MAX_CHARS),
    members: Array.from({ length: BOT_TEAM_MAX_BOTS }, (_, n) =>
      member(
        `long-${n + 1}`,
        `${LONG} ${n + 1}`,
        "Compare prices. ".repeat(30).slice(0, BOT_TEAM_ROLE_MAX_CHARS).trim(),
      ),
    ),
  },
};

for (const [size, theme] of [
  [WIDE, "dark"],
  [PHONE, "light"],
] as const)
  test.describe(`the fullest proposed bot team, ${size.name} ${theme}`, () => {
    test.use(contextFor(size, theme));

    test("#4322: six bots with long names and parts fit Review team, which scrolls under its buttons", async ({
      page,
    }) => {
      await open(page, "none", theme);
      await page.evaluate((members) => {
        const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
        clawtrateFixture.setState((state) => ({
          ...state,
          bots: [
            ...state.bots.map((bot) =>
              bot.id === "otto" ? { ...bot, name: members[0]!.name } : bot,
            ),
            ...members.map(({ botId, name }) => ({ ...state.bots[0]!, id: botId, name })),
          ],
        }));
      }, FULL.team.members);
      await put(page, FULL);
      const sheet = await review(page);
      await expect(sheet.getByText(`Suggested by ${LONG} 1`)).toBeVisible();
      const create = sheet.getByRole("button", { name: "Create team" });
      await expect(create).toBeInViewport({ ratio: 1 });
      // Nothing is wider than the page, and each part shows whole.
      const wide = () =>
        sheet
          .locator(".b-body")
          .evaluate((body) => [
            body.scrollWidth - body.clientWidth,
            ...[...body.querySelectorAll("textarea")].map(
              (area) => area.scrollHeight - area.clientHeight,
            ),
          ]);
      expect((await wide()).filter((over) => over > 0)).toEqual([]);
      await picture(page, `bot-team-proposal-full-${theme}-${size.name}.png`);
      await sheet.getByText("Each bot keeps its own permissions.").scrollIntoViewIfNeeded();
      await expect(create).toBeInViewport({ ratio: 1 });
      await picture(page, `bot-team-proposal-full-end-${theme}-${size.name}.png`);
      await sheet.getByRole("button", { name: "Edit members" }).click();
      await expect(sheet.getByText("6 selected")).toBeVisible();
      await expect(sheet.getByRole("checkbox", { name: "Juniper" })).toBeDisabled();
    });
  });

test.describe("a proposed bot team, one size", () => {
  test.use(contextFor(WIDE, "dark"));

  test("#4322: a double press on Create team makes one team", async ({ page }) => {
    await open(page, "none");
    await put(page, NEW);
    await cardOf(page).getByRole("button", { name: "Review" }).click();
    const sheet = page.getByTestId("bot-team-sheet");
    await sheet.getByRole("button", { name: "Create team" }).dblclick();
    await expect(cardOf(page)).toContainText("Created the bot team Real estate.");
    await cardOf(page).getByTestId("open-team").click();
    const settings = page.getByTestId("settings");
    await expect(settings.locator("#sp-team-name")).toHaveText("Real estate");
    await expect(settings.getByTestId("choose-team")).toHaveCount(0);
  });

  test("#4322: only the newest proposal has Review", async ({ page }) => {
    await open(page, "none");
    await put(page, NEW, { ...NEW, proposalId: "again", team: { ...NEW.team, name: "Homes" } });
    await expect(page.getByTestId("team-proposal-earlier")).toHaveText(
      "Otto proposed the bot team Real estate.",
    );
    await expect(cardOf(page)).toHaveCount(1);
    await expect(page.getByRole("button", { name: "Review" })).toHaveCount(1);
  });

  test("#4322: a team that changed since, a removed bot and an engine from before each leave the card without Review", async ({
    page,
  }) => {
    await open(page, "one");
    await put(page, CHANGE);
    const card = cardOf(page);
    const review = card.getByRole("button", { name: "Review" });
    await expect(review).toBeVisible();
    await change(page, "revised");
    await expect(card).toContainText("This bot team changed since. Ask Otto for a new proposal.");
    await expect(review).toHaveCount(0);
    await put(page, { ...NEW, team: { ...NEW.team, name: "Homes" } });
    await expect(review).toBeVisible();
    await change(page, "marlow-gone");
    await expect(card).toContainText("Marlow was removed since. Ask Otto for a new proposal.");
    await expect(review).toHaveCount(0);
    await change(page, "older");
    await expect(card).toContainText("Update the engine to review this from chat.");
  });

  test("#4322: what the person is changing stays when the bot proposes again, and that older proposal is refused", async ({
    page,
  }) => {
    await open(page, "none");
    await put(page, NEW);
    const sheet = await review(page);
    await sheet.getByLabel("Team name").fill("Homes");
    await sheet.getByRole("textbox", { name: "Otto" }).fill("Book the tours.");
    await put(page, NEW, { ...NEW, proposalId: "again" });
    await expect(page.getByTestId("team-proposal-earlier")).toHaveCount(1);
    await expect(sheet.getByLabel("Team name")).toHaveValue("Homes");
    await sheet.getByRole("button", { name: "Create team" }).click();
    await expect(sheet.getByRole("alert")).toHaveText(
      "Nothing changed. There is a newer proposal in that chat. Review that one.",
    );
    await expect(sheet.getByLabel("Team name")).toHaveValue("Homes");
    await expect(sheet.getByRole("textbox", { name: "Otto" })).toHaveValue("Book the tours.");
  });

  test("#4322: a bot removed and a team changed while Review team is open are refused on it", async ({
    page,
  }) => {
    await open(page, "none");
    await put(page, NEW);
    let sheet = await review(page);
    await change(page, "marlow-gone");
    await sheet.getByRole("button", { name: "Create team" }).click();
    await expect(sheet.getByRole("alert")).toHaveText(
      "Marlow was removed since this was proposed. Ask for a new proposal.",
    );
    await expect(sheet.getByRole("button", { name: "Create team" })).toBeFocused();
    await sheet.getByText("Marlow was removed.", { exact: true }).scrollIntoViewIfNeeded();
    await picture(page, "bot-team-proposal-refused-dark-1440.png");

    await open(page, "one");
    await put(page, CHANGE);
    sheet = await review(page);
    await change(page, "revised");
    await sheet.getByRole("button", { name: "Save changes" }).click();
    await expect(sheet.getByRole("alert")).toHaveText(
      "This team changed since the change was proposed. Ask for a new proposal.",
    );
  });

  test("#4322: a team removed while Review team is open stays that team's page, which says so and saves nothing", async ({
    page,
  }) => {
    await open(page, "one");
    await put(page, CHANGE);
    const sheet = await review(page);
    await sheet.getByLabel("Team name").fill("Homes");
    await sheet.getByRole("button", { name: "Save changes" }).focus();
    await change(page, "team-gone");
    await expect(sheet.getByRole("alert")).toHaveText("This bot team was removed.");
    await expect(sheet.getByRole("heading", { name: "Review team" })).toBeVisible();
    await expect(sheet.getByLabel("Team name")).toHaveValue("Homes");
    await expect(sheet.locator(".b-foot").getByRole("button")).toHaveText(["Close"]);
    const close = sheet.locator(".b-foot").getByRole("button", { name: "Close" });
    await expect(close).toBeFocused();
    await picture(page, "bot-team-proposal-team-removed-dark-1440.png");
    await close.click();
    await page.getByRole("button", { name: "Discard", exact: true }).click();
    await expect(sheet).toHaveCount(0);
    await expect(cardOf(page)).toContainText("This bot team was removed.");
  });

  test("#4322: a suggested bot removed while Review team is open no longer counts once the person took it out", async ({
    page,
  }) => {
    await open(page, "none");
    await put(page, NEW);
    const sheet = await review(page);
    await change(page, "marlow-gone");
    await expect(sheet.getByRole("textbox", { name: "Marlow was removed." })).toBeVisible();
    await sheet.getByRole("button", { name: "Edit members" }).click();
    await sheet.getByRole("checkbox", { name: "Marlow" }).uncheck();
    await sheet.getByRole("button", { name: "Done" }).click();
    await expect(sheet.getByRole("textbox", { name: "Marlow was removed." })).toHaveCount(0);
    await sheet.getByRole("button", { name: "Create team" }).click();
    await expect(cardOf(page)).toContainText("Created the bot team Real estate.");
  });

  test("#4322: a name the team can't have is refused beside it, and Return in it saves nothing", async ({
    page,
  }) => {
    await open(page, "one");
    await put(page, NEW);
    const sheet = await review(page);
    const name = sheet.getByLabel("Team name");
    const create = sheet.getByRole("button", { name: "Create team" });
    await create.click();
    await expect(sheet.getByRole("alert")).toHaveText(
      "Choose a name that's different from your other teams.",
    );
    await expect(name).toBeFocused();
    await name.fill("");
    await create.click();
    await expect(sheet.getByRole("alert")).toHaveText("Give the team a name.");
    await name.fill("Homes");
    await name.press("Enter");
    await expect(sheet.getByRole("alert")).toHaveCount(0);
    await expect(create).toBeEnabled();
    await expect(cardOf(page).getByTestId("review-team")).toHaveCount(1);
  });

  test("#4322: Edit members keeps the part of a bot that stays, drops that of one taken out, gives an empty one to one added, and asks for another lead", async ({
    page,
  }) => {
    await open(page, "none");
    await put(page, NEW);
    const sheet = await review(page);
    const part = (name: string) => sheet.getByRole("textbox", { name });
    const pick = (name: string) => sheet.getByRole("checkbox", { name });
    const editMembers = sheet.getByRole("button", { name: "Edit members" });
    const done = sheet.getByRole("button", { name: "Done" });
    await sheet.getByLabel("Shared goal").fill("Find a home by spring.");
    await part("Otto").fill("Book the tours.");
    await editMembers.click();
    await sheet.getByLabel("Example task").fill("Compare two homes.");
    await pick("Marlow").uncheck();
    await pick("Juniper").check();
    await done.click();
    await expect(editMembers).toBeFocused();
    await expect(sheet.getByLabel("Shared goal")).toHaveValue("Find a home by spring.");
    await expect(part("Pip")).toHaveValue(NEW.team.members[0]!.role);
    await expect(part("Otto")).toHaveValue("Book the tours.");
    await expect(part("Juniper")).toHaveValue("");
    await expect(part("Marlow")).toHaveCount(0);

    // The lead goes and Marlow comes back, with an empty part.
    await editMembers.click();
    await expect(sheet.getByLabel("Example task")).toHaveValue("Compare two homes.");
    await pick("Pip").uncheck();
    await pick("Marlow").check();
    await done.click();
    const lead = sheet.getByTestId("team-lead");
    await expect(lead).toHaveText("Choose a new lead");
    await expect(lead).toBeFocused();
    await expect(part("Marlow")).toHaveValue("");
    await sheet.getByRole("button", { name: "Create team" }).click();
    await expect(sheet.getByRole("alert")).toHaveText("Choose a new lead");
    await expect(lead).toBeFocused();
    await lead.press("Enter");
    await page.getByRole("menuitemradio", { name: "Otto" }).click();
    await expect(sheet.getByRole("alert")).toHaveCount(0);
    await sheet.getByRole("button", { name: "Create team" }).click();
    await expect(cardOf(page)).toContainText("Created the bot team Real estate.");
    await cardOf(page).getByTestId("open-team").click();
    const roles = page.getByTestId("settings").getByTestId("team-roles");
    await expect(roles.locator(".sp-title")).toHaveText(["Otto Lead", "Juniper", "Marlow"]);
  });

  test("#4322: the page behind Edit members doesn't go back with fewer than two bots", async ({
    page,
  }) => {
    await open(page, "none");
    await put(page, NEW);
    const sheet = await review(page);
    await sheet.getByRole("button", { name: "Edit members" }).click();
    await expect(sheet.getByLabel("Team name")).toBeFocused();
    await sheet.getByRole("checkbox", { name: "Otto" }).uncheck();
    await sheet.getByRole("checkbox", { name: "Marlow" }).uncheck();
    await sheet.getByRole("button", { name: "Done" }).click();
    await expect(sheet.getByRole("alert")).toHaveText("Choose at least two bots.");
    await expect(sheet.getByRole("checkbox", { name: "Pip" })).toBeVisible();
  });

  test("#5912: cancelling discard on Review team keeps both the goal and the role", async ({
    page,
  }) => {
    await open(page, "none");
    await put(page, NEW);
    const sheet = await review(page);
    await sheet.getByLabel("Shared goal").fill("Find a house");
    await sheet.getByRole("textbox", { name: "Otto" }).fill("Book tours");
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Keep editing" }).click();
    await expect(sheet.getByLabel("Shared goal")).toHaveValue("Find a house");
    await expect(sheet.getByRole("textbox", { name: "Otto" })).toHaveValue("Book tours");
  });

  test("#4322: the keyboard goes through Review team in its order, and Escape asks before closing with nothing saved", async ({
    page,
  }) => {
    await open(page, "none");
    await put(page, NEW);
    const sheet = await review(page);
    await expect(sheet.getByRole("heading", { name: "Review team" })).toBeFocused();
    for (const stop of [
      sheet.getByRole("button", { name: "Close" }),
      sheet.getByLabel("Team name"),
      sheet.getByLabel("Shared goal"),
      sheet.getByTestId("team-lead"),
      sheet.getByRole("radio", { name: "Through the lead" }),
      ...NEW.team.members.map(({ name }) => sheet.getByRole("textbox", { name })),
      sheet.getByRole("button", { name: "Edit members" }),
      sheet.getByRole("button", { name: "Create team" }),
      sheet.getByRole("button", { name: "Close" }),
    ]) {
      await page.keyboard.press("Tab");
      await expect(stop).toBeFocused();
    }
    await sheet.getByLabel("Team name").fill("Homes");
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Discard", exact: true }).click();
    await expect(sheet).toHaveCount(0);
    const button = cardOf(page).getByRole("button", { name: "Review" });
    await expect(button).toBeFocused();
    // Opened again, it is the bot's suggestion again.
    await button.press("Enter");
    await expect(sheet.getByLabel("Team name")).toHaveValue(NEW.team.name);
    await sheet.getByRole("button", { name: "Edit members" }).click();
    await page.keyboard.press("Escape");
    await expect(sheet).toHaveCount(0);
    await expect(button).toBeFocused();
  });
});

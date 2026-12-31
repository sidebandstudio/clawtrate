// Settings' Bot teams page on an engine that keeps teams: the page, New team and its roles, Edit
// team, Remove team with its Undo, and the team's chat. Wide and at phone width, dark and light.
import { test, type Locator, type Page } from "@playwright/test";
import { RAIL_NOTICE_MS } from "../packages/ui/src/task-menu.ts";
import type { ClawtrateState, NoticeTarget } from "../packages/core/src/index.ts";
import {
  contextFor,
  escapeSettings,
  expect,
  moveTarget,
  openFixture,
  NOW,
  OTTO_DISK,
  picture,
  pictureOnly,
  settingsPage,
  settle,
  SIZES,
} from "./fixture.ts";

const WIDE = { ...SIZES.find((size) => size.name === "1440")!, height: 1100 };
const PHONE = SIZES.find((size) => size.name === "phone")!;
const ENGINE = `scene=main&${OTTO_DISK}&access=admin&panel=closed&engine=on`;

/** What another window, or the engine, changed while the page is open. */
type Changed =
  | "pip-removed"
  | "helper-menus"
  | "helper-paused"
  | "teams-unknown"
  | "keeps-none"
  | "member"
  | "no-proposals"
  | "renamed"
  | "pip-deleted";
const changes = (page: Page, what: Changed) =>
  page.evaluate((what) => {
    type Fixture = { setState: (update: (state: ClawtrateState) => ClawtrateState) => void };
    const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
    clawtrateFixture.setState((state) => {
      const { botTeams = [], ...rest } = state;
      if (what === "helper-menus")
        return { ...state, connection: { ...state.connection, botTeamPause: true } };
      if (what === "helper-paused")
        return {
          ...state,
          connection: { ...state.connection, botTeamPause: true },
          botTeams: botTeams.map((team) => ({
            ...team,
            members: team.members.map((member) =>
              member.botId === "otto" ? { ...member, paused: true } : member,
            ),
          })),
        };
      if (what === "teams-unknown") return rest;
      if (what === "keeps-none")
        return { ...rest, connection: { ...state.connection, botTeams: false } };
      if (what === "member")
        return { ...state, connection: { ...state.connection, canManage: false } };
      if (what === "no-proposals")
        return { ...state, connection: { ...state.connection, botTeamProposals: false } };
      // Another device renames the team, makes Otto lead it in a Team chat, and adds Ada.
      if (what === "renamed")
        return {
          ...state,
          bots: [...state.bots, { ...state.bots[0]!, id: "ada", name: "Ada" }],
          botTeams: botTeams.map((team) => ({
            ...team,
            ...{ name: "Homes", leadBotId: "otto", route: "open", revision: team.revision + 1 },
            members: [...team.members, { botId: "ada", role: "Checks the school runs." }],
          })),
        };
      // Pip, the lead, is deleted for good: it leaves the team, which has no lead.
      if (what === "pip-deleted")
        return {
          ...state,
          bots: state.bots.filter((bot) => bot.id !== "pip"),
          botTeams: botTeams.map((team) => ({
            ...team,
            leadBotId: null,
            revision: team.revision + 1,
            members: team.members.filter((member) => member.botId !== "pip"),
          })),
        };
      return {
        ...state,
        bots: state.bots.filter((bot) => bot.id !== "pip"),
        botTeams: botTeams.map((team) => ({
          ...team,
          members: team.members.map((member) =>
            member.botId === "pip" ? { ...member, removed: "Pip" } : member,
          ),
        })),
      };
    });
  }, what);

async function open(page: Page, theme: "dark" | "light", teams: string) {
  await openFixture(page, `${ENGINE}&teams=${teams}`, theme);
  return toTeams(page);
}

async function toTeams(page: Page) {
  await page.keyboard.press("ControlOrMeta+,");
  await page
    .getByRole("navigation", { name: "Settings" })
    .getByRole("button", { name: "Bot teams", exact: true })
    .click();
  const settings = settingsPage(page);
  await expect(settings.locator("#b-section-title")).toHaveText("Bot teams");
  return settings;
}

for (const size of [
  SIZES.find((each) => each.name === "1440")!,
  { name: "short", width: 900, height: 560 },
  PHONE,
]) {
  test.describe(`Bot teams shortcut ${size.name}`, () => {
    test.use(contextFor(size));

    test("#6467: show Bot teams in the sidebar only on computers with teams", async ({ page }) => {
      await openFixture(page, `${ENGINE}&teams=one`, "dark");
      const back = page.getByRole("button", { name: "Back to bots" });
      if (await back.isVisible()) await back.click();
      const rail = page.getByRole("navigation", { name: "Bots" });
      const teams = rail.getByRole("button", { name: "Bot teams", exact: true });
      const routines = rail.getByRole("button", { name: "Routines", exact: true });
      await expect(routines).toBeInViewport();
      await expect(teams).toBeInViewport();
      await teams.click();
      await expect(settingsPage(page).getByRole("button", { name: "Open chat" })).toBeVisible();
      await escapeSettings(page);
      await expect(teams).toBeVisible();
      await changes(page, "keeps-none");
      await expect(teams).toHaveCount(0);
      await expect(routines).toBeInViewport();
    });
  });
}

for (const [size, theme] of [
  [WIDE, "dark"],
  [WIDE, "light"],
  [PHONE, "dark"],
  [PHONE, "light"],
] as const) {
  const shot = (page: Page, name: string) =>
    picture(page, `settings-bot-teams-${name}-${theme}-${size.name}.png`);

  test.describe(`bot teams ${size.name} ${theme}`, () => {
    test.use(contextFor(size, theme));

    test("#8111: Pause is in the helper menu and only a paused helper shows Resume", async ({
      page,
    }) => {
      const settings = await open(page, theme, "one");
      const roles = settings.getByTestId("team-roles");
      await expect(roles.getByRole("button")).toHaveCount(0);
      await changes(page, "helper-menus");
      const more = roles.getByRole("button", { name: "More for Otto" });
      await expect(more).toBeVisible();
      await expect(roles.getByRole("button", { name: /^Pause/ })).toHaveCount(0);
      await expect(roles.getByRole("button", { name: "More for Pip" })).toHaveCount(0);
      await shot(page, "helper-menus");
      await more.click();
      const menu = page.getByRole("menu", { name: "More for Otto" });
      const pause = menu.getByRole("menuitem", { name: "Pause", exact: true });
      await expect(pause).toBeFocused();
      await expect(more).toHaveAttribute("aria-expanded", "true");
      await shot(page, "helper-pause-menu");
      await page.keyboard.press("Escape");
      await expect(more).toBeFocused();
      await expect(more).toHaveAttribute("aria-expanded", "false");
      await more.click();
      await settings.getByText("How they work", { exact: true }).click();
      await expect(menu).toHaveCount(0);
      await changes(page, "helper-paused");
      await expect(more).toHaveCount(0);
      await expect(roles.getByRole("button", { name: "Resume Otto in this team" })).toBeVisible();
      await expect(roles.getByRole("button", { name: "More for Marlow" })).toBeVisible();
      await expect(roles.getByRole("button")).toHaveCount(2);
      await shot(page, "helper-paused");
      await changes(page, "member");
      await expect(roles.getByText("Paused", { exact: true })).toBeVisible();
      await expect(roles.getByRole("button")).toHaveCount(0);
    });

    test("#4322: the page shows a team, who leads, what each bot does and its example task", async ({
      page,
    }) => {
      const settings = await open(page, theme, "one");
      const roles = settings.getByTestId("team-roles");
      await expect(roles.locator(".sp-title")).toHaveText(["Pip Lead", "Otto", "Marlow"]);
      await expect(settings.getByText("3 bots · Pip leads")).toBeVisible();
      await expect(settings.getByRole("button", { name: "Open chat" })).toBeVisible();
      await shot(page, "one");
      if (size.phone) {
        await settings.getByTestId("remove-team").scrollIntoViewIfNeeded();
        await shot(page, "one-end");
      }
    });

    test("#8112: a ready team fills New team and its roles follow a new lead until edited", async ({
      page,
    }) => {
      if (size.phone) await page.emulateMedia({ reducedMotion: "reduce" });
      const settings = await open(page, theme, "none");
      await settings.getByTestId("new-team").click();
      const sheet = page.getByTestId("bot-team-sheet");
      const choices = sheet.getByRole("group", { name: "Start with" });
      await expect(choices.getByRole("button")).toHaveCount(3);
      await shot(page, "start-with");
      await choices.getByRole("button", { name: "Research and write" }).click();
      await expect(choices).toHaveCount(0);
      await expect(sheet.getByLabel("Team name")).toHaveValue("Research and write");
      await expect(sheet.getByLabel("Shared goal")).toHaveValue(/draft/);
      await expect(sheet.getByLabel("Example task")).toHaveValue(/growing herbs/);
      await expect(sheet.getByRole("checkbox", { checked: true })).toHaveCount(2);
      await shot(page, "ready");
      await sheet.getByRole("button", { name: "Set roles" }).click();
      const roles = sheet.getByRole("textbox");
      await expect(roles.first()).toHaveValue(/Write the draft/);
      await expect(roles.last()).toHaveValue(/Find reliable sources/);
      await expect
        .poll(() =>
          roles.evaluateAll((fields) =>
            fields.every((field) => field.scrollHeight <= field.clientHeight + 1),
          ),
        )
        .toBe(true);
      await shot(page, "ready-roles");
      await sheet.getByTestId("team-lead").click();
      await page.getByRole("menuitemradio", { checked: false }).click();
      await expect(roles.first()).toHaveValue(/Find reliable sources/);
      await expect(roles.last()).toHaveValue(/Write the draft/);
      await roles.first().fill("Check the dates.");
      await sheet.getByRole("button", { name: "Back" }).click();
      await sheet.getByLabel("Team name").clear();
      await expect(choices).toHaveCount(0);
      await sheet.getByLabel("Shared goal").clear();
      await expect(sheet.getByLabel("Example task")).toHaveValue("");
      await choices.getByRole("button", { name: "Look after my website" }).click();
      await expect(sheet.getByLabel("Team name")).toHaveValue("Look after my website");
      await sheet.getByRole("button", { name: "Set roles" }).click();
      await expect(roles.first()).toHaveValue("Check the dates.");
      await expect(roles.last()).toHaveValue(/visitors/);
    });

    test("#4322: New team asks for a name and two bots, then who leads and each one's role, and shows the team", async ({
      page,
    }) => {
      const settings = await open(page, theme, "none");
      await shot(page, "none");
      await settings.getByTestId("new-team").click();
      const sheet = page.getByTestId("bot-team-sheet");
      await expect(sheet.getByLabel("Team name")).toBeFocused();
      await sheet.getByRole("button", { name: "Set roles" }).click();
      await expect(sheet.getByRole("alert")).toHaveText("Give the team a name.");
      await sheet.getByLabel("Team name").fill("Release check");
      await sheet.getByLabel("Shared goal").fill("Say whether this week's version is ready.");
      await sheet.getByRole("checkbox", { name: "Otto" }).check();
      await sheet.getByRole("button", { name: "Set roles" }).click();
      await expect(sheet.getByRole("alert")).toHaveText("Choose at least two bots.");
      await sheet.getByRole("checkbox", { name: "Marlow" }).check();
      await expect(sheet.getByRole("alert")).toHaveCount(0);
      await expect(sheet.getByText("2 selected")).toBeVisible();
      await shot(page, "new");
      await sheet.getByRole("button", { name: "Set roles" }).click();
      await expect(sheet.getByRole("heading", { name: "Set roles" })).toBeVisible();
      await expect(sheet.getByTestId("team-lead")).toContainText("Otto");
      await sheet.getByRole("textbox", { name: "Otto" }).fill("Decide, and say why.");
      const messages = sheet.getByRole("radiogroup", { name: "Messages" });
      await expect(messages.getByRole("radio", { name: "Through the lead" })).toBeChecked();
      await expect(messages).toContainText("Otto answers you. The others' answers are one press");
      await shot(page, "roles");
      await messages.getByRole("radio", { name: "Team chat" }).check();
      await expect(messages).toContainText("Uses more of your plans.");
      await expect(messages).toContainText("Any bot on the team may see messages here");
      await shot(page, "roles-open");
      await messages.getByRole("radio", { name: "Through the lead" }).check();
      await sheet.getByRole("button", { name: "Create team" }).click();
      await expect(sheet).toHaveCount(0);
      await expect(settings.getByTestId("rail-notice")).toContainText("Created Release check");
      await expect(settings.getByText("2 bots · Otto leads")).toBeVisible();
      await expect(settings.getByText("Example task")).toHaveCount(0);
      await expect(settings.getByTestId("team-roles").locator(".sp-line")).toHaveText([
        "Decide, and say why.",
        "editing",
      ]);
      await shot(page, "created");
    });

    test("#7756: with one bot the page says a team needs two and opens New bot", async ({
      page,
    }) => {
      const settings = await open(page, theme, "one-bot");
      await expect(settings.getByTestId("new-team")).toHaveCount(0);
      await shot(page, "one-bot");
      await settings.getByRole("button", { name: "New bot", exact: true }).click();
      await expect(page.getByTestId("new-bot")).toBeVisible();
    });

    test("#7756: a team left with one bot says a team needs two and opens New bot", async ({
      page,
    }) => {
      const settings = await open(page, theme, "one-left");
      await expect(settings.getByTestId("new-team")).toHaveCount(0);
      await expect(settings.getByTestId("edit-team")).toHaveCount(0);
      await shot(page, "one-left");
      await settings.getByRole("button", { name: "New bot", exact: true }).click();
      await expect(page.getByTestId("new-bot")).toBeVisible();
    });

    for (const editing of [false, true]) {
      test(`#6471: Open chat stays put after ${editing ? "editing" : "creating"} a team`, async ({
        page,
      }) => {
        await page.clock.install({ time: NOW });
        const settings = await open(page, theme, editing ? "many" : "one");
        await settings.getByTestId(editing ? "edit-team" : "new-team").click();
        const sheet = page.getByTestId("bot-team-sheet");
        await sheet.getByLabel("Team name").fill("Supplier invoices");
        if (!editing) {
          await sheet.getByLabel("Shared goal").fill("Check weekly invoices.");
          await sheet.getByRole("checkbox", { name: "Otto" }).check();
          await sheet.getByRole("checkbox", { name: "Marlow" }).check();
        }
        await sheet.getByRole("button", { name: "Set roles" }).click();
        await sheet.getByRole("button", { name: editing ? "Save changes" : "Create team" }).click();
        const notice = settings.getByTestId("rail-notice");
        await expect(notice).toContainText(`${editing ? "Updated" : "Created"} Supplier invoices`);
        const button = settings.getByTestId("open-team-chat");
        await expect(button).toBeInViewport();
        const pos = await button.boundingBox();
        await page.mouse.move(0, 0);
        await page.clock.runFor(RAIL_NOTICE_MS.alone + 500);
        await expect(button).toBeInViewport();
        expect(await button.boundingBox()).toEqual(pos);
        if (editing && theme === "light") {
          await changes(page, "renamed");
          await expect(settings.locator("#sp-team-name")).toHaveText("Homes");
        } else if (editing) {
          await notice.getByRole("button", { name: "Dismiss notice" }).click();
        } else {
          await settings.getByTestId("choose-team").click();
          await page.getByRole("menuitemradio", { name: "Real estate" }).click();
          await expect(settings.locator("#sp-team-name")).toHaveText("Real estate");
        }
        await expect(notice).toHaveCount(0);
      });
    }

    test("#5506: Describe a team is a sheet with whom to ask, what they should do and three examples", async ({
      page,
    }) => {
      const settings = await open(page, theme, "one");
      await settings.getByTestId("describe-team").click();
      const sheet = page.getByRole("dialog", { name: "Describe a team" });
      await sheet.getByRole("button", { name: "Real estate" }).click();
      await expect(sheet.getByRole("textbox")).toHaveValue(/^Find listings/);
      await shot(page, "describe");
      await sheet.getByRole("button", { name: "Cancel" }).click();
      await expect(sheet).toHaveCount(0);
      await expect(settings.getByTestId("describe-team")).toBeFocused();
      // With words of the person's own it asks first, starting on the answer that keeps them.
      await settings.getByTestId("describe-team").click();
      await sheet.getByRole("textbox").fill("Find a flat");
      await page.keyboard.press("Escape");
      const question = page.getByRole("alertdialog", { name: "Discard changes?" });
      await expect(question.getByRole("button", { name: "Keep editing" })).toBeFocused();
      await shot(page, "describe-discard");
      await page.keyboard.press("Escape");
      await expect(sheet.getByRole("textbox")).toHaveValue("Find a flat");
      await page.keyboard.press("Escape");
      await question.getByRole("button", { name: "Discard" }).click();
      await expect(sheet).toHaveCount(0);
      await expect(settings.getByTestId("describe-team")).toBeFocused();
    });

    test("#8114: adding a bot explains shared notes before saving the team", async ({ page }) => {
      const settings = await open(page, theme, "many");
      await settings.getByTestId("edit-team").click();
      const sheet = page.getByTestId("bot-team-sheet");
      const warning = sheet.getByText("Bots you add get any notes shared with this team.");
      await expect(warning).toHaveCount(0);
      const bot = sheet.getByRole("checkbox", { name: "Juniper" });
      await bot.press("Space");
      await expect(warning).toBeVisible();
      await warning.scrollIntoViewIfNeeded();
      await shot(page, "add-bot-notes");
      await sheet.getByRole("button", { name: "Set roles" }).click();
      await expect(warning).toBeVisible();
      await sheet.getByRole("button", { name: "Back" }).click();
      await bot.press("Space");
      await expect(warning).toHaveCount(0);
    });

    test("#4322: Edit team changes the lead, and Remove team can be undone", async ({ page }) => {
      const settings = await open(page, theme, "many");
      await expect(settings.getByTestId("choose-team")).toContainText("Real estate");
      await shot(page, "many");
      await settings.getByTestId("edit-team").click();
      const sheet = page.getByTestId("bot-team-sheet");
      await expect(sheet.getByLabel("Team name")).toHaveValue("Real estate");
      await shot(page, "edit");
      // Something is changed: it asks first, starting on the answer that keeps it.
      await sheet.getByLabel("Team name").fill("Homes");
      await page.keyboard.press("Escape");
      const question = page.getByRole("alertdialog", { name: "Discard changes?" });
      await expect(question).toBeInViewport({ ratio: 1 });
      await expect(question.getByRole("button", { name: "Keep editing" })).toBeFocused();
      await shot(page, "discard");
      await page.keyboard.press("Escape");
      await expect(question).toHaveCount(0);
      await expect(sheet.getByLabel("Team name")).toHaveValue("Homes");
      await sheet.getByLabel("Team name").fill("Real estate");
      await sheet.getByRole("button", { name: "Set roles" }).click();
      await sheet.getByTestId("team-lead").click();
      await page.getByRole("menuitemradio", { name: "Marlow" }).click();
      await shot(page, "edit-roles");
      await sheet.getByRole("button", { name: "Save changes" }).click();
      await expect(settings.getByText("3 bots · Marlow leads")).toBeVisible();
      await settings.getByTestId("remove-team").click();
      const notice = settings.getByTestId("rail-notice");
      await expect(notice).toContainText("Bot team removed");
      await expect(settings.locator("#sp-team-name")).toHaveText("Release check");
      await shot(page, "removed");
      await notice.getByRole("button", { name: "Undo" }).click();
      await expect(settings.locator("#sp-team-name")).toHaveText("Real estate");
    });

    test("#6490: a lead that asks first is let work on its own from Set roles after a question, the role being written kept", async ({
      page,
    }) => {
      const settings = await open(page, theme, "asks");
      const onPage = settings.getByTestId("lead-permission");
      await expect(onPage.getByRole("radio", { name: "Ask me first" })).toBeChecked();
      await settings.getByTestId("edit-team").click();
      const sheet = page.getByTestId("bot-team-sheet");
      await sheet.getByRole("button", { name: "Set roles" }).click();
      const role = sheet.getByRole("textbox", { name: "Otto" });
      await role.fill("Find three homes near a school.");
      const own = sheet.getByRole("radio", { name: "Work on its own" });
      await expect(own).toBeInViewport();
      await own.click();
      const question = page.getByRole("alertdialog", { name: "Let Pip work on its own?" });
      await expect(question).toBeInViewport({ ratio: 1 });
      await expect(question.getByRole("button", { name: "Cancel" })).toBeFocused();
      await shot(page, "lead-question");
      await page.keyboard.press("Escape");
      await expect(question).toHaveCount(0);
      await expect(own).toBeFocused();
      await expect(own).not.toBeChecked();
      await own.click();
      await question.getByRole("button", { name: "Work on its own" }).click();
      await expect(own).toBeChecked();
      await expect(own).toBeFocused();
      await expect(role).toHaveValue("Find three homes near a school.");
      await shot(page, "lead-works");
      await sheet.getByRole("button", { name: "Save changes" }).click();
      await expect(onPage).toContainText("Pip messages the team without asking you.");
      await expect(onPage.getByRole("radio", { name: "Work on its own" })).toBeChecked();
    });

    test("#4322: a team whose lead was removed asks for a new one", async ({ page }) => {
      const settings = await open(page, theme, "lead-gone");
      await expect(settings.getByText("2 bots · Needs a lead")).toBeVisible();
      const roles = settings.getByTestId("team-roles").locator(".sp-row");
      await expect(roles).toHaveCount(3);
      await expect(roles.first()).toHaveText("Pip was removed.");
      await expect(settings.getByTestId("open-team-chat")).toHaveCount(0);
      await shot(page, "lead-gone");
      await settings.getByRole("button", { name: "Choose a new lead" }).click();
      const sheet = page.getByTestId("bot-team-sheet");
      await sheet.getByRole("button", { name: "Save changes" }).click();
      await expect(sheet.getByRole("alert")).toHaveText("Choose a new lead");
      await sheet.getByTestId("team-lead").click();
      await page.getByRole("menuitemradio", { name: "Otto" }).click();
      await sheet.getByRole("button", { name: "Save changes" }).click();
      await expect(settings.getByText("2 bots · Otto leads")).toBeVisible();
      // Open chat stands where Choose a new lead was, and keeps the keyboard.
      await expect(settings.getByTestId("open-team-chat")).toBeFocused();
    });
  });
}

for (const size of [WIDE, PHONE]) {
  test.describe(`a double press, ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test(`#4322: a double press on Set roles stops at the roles, ${size.name}`, async ({
      page,
    }) => {
      const settings = await open(page, "dark", "none");
      await settings.getByTestId("new-team").click();
      const sheet = page.getByTestId("bot-team-sheet");
      await sheet.getByLabel("Team name").fill("Release check");
      await sheet.getByRole("checkbox", { name: "Otto" }).check();
      await sheet.getByRole("checkbox", { name: "Marlow" }).check();
      await sheet.getByRole("button", { name: "Set roles" }).dblclick();
      await expect(sheet.getByRole("heading", { name: "Set roles" })).toBeVisible();
      await sheet.getByRole("button", { name: "Create team" }).click();
      await expect(settings.getByText("2 bots · Otto leads")).toBeVisible();
    });
  });
}

for (const size of [WIDE, PHONE]) {
  test.describe(`a late Undo, ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test(`#6594: the team chosen while Undo finishes stays shown, ${size.name}`, async ({
      page,
    }) => {
      const settings = await open(page, "dark", "many");
      // The team is listed again at once, and the answer waits for `answerUndo`.
      await page.evaluate(() => {
        type Host = {
          clawtrateFixture: { invoke(command: { type: string }): Promise<unknown> };
          answerUndo(): void;
        };
        const host = window as unknown as Host;
        const { invoke } = host.clawtrateFixture;
        const { promise, resolve } = Promise.withResolvers<void>();
        host.answerUndo = resolve;
        host.clawtrateFixture.invoke = async (command) => {
          const answer = await invoke(command);
          if (command.type === "restoreBotTeam") await promise;
          return answer;
        };
      });
      const name = settings.locator("#sp-team-name");
      await settings.getByTestId("remove-team").click();
      await expect(name).toHaveText("Release check");
      await settings.getByTestId("rail-notice").getByRole("button", { name: "Undo" }).click();
      await settings.getByTestId("choose-team").click();
      await page.getByRole("menuitemradio", { name: "Release check" }).click();
      await expect(name).toHaveText("Release check");
      await expect(settings.getByTestId("remove-team")).toBeDisabled();
      await page.evaluate(() => (window as unknown as { answerUndo(): void }).answerUndo());
      await expect(settings.getByTestId("remove-team")).toBeEnabled();
      await expect(name).toHaveText("Release check");
      await settings.getByTestId("choose-team").click();
      await expect(page.getByRole("menuitemradio")).toHaveText(["Real estate", "Release check"]);
      await page.mouse.move(0, 0);
      await settle(page);
      const pictureName = `settings-bot-teams-late-undo-dark-${size.name}.png`;
      await pictureOnly(page).toHaveScreenshot(pictureName);
    });
  });
}

test.describe("bot teams, one size", () => {
  test.use(contextFor(WIDE, "dark"));

  test("#4322: the page says which bots the lead can't reach", async ({ page }) => {
    const settings = await open(page, "dark", "apart");
    await expect(settings.getByText("Otto doesn't take messages from Pip.")).toBeVisible();
    await picture(page, "settings-bot-teams-apart-dark-1440.png");
    await settings.getByRole("button", { name: "Message permissions for Otto" }).click();
    await expect(page.getByTestId("bot-messages").getByRole("button")).toBeFocused();
  });

  test("#4322: a lead that asks first is said on the page and where the lead is chosen", async ({
    page,
  }) => {
    const asks =
      "Pip asks before changes, so you'll get a card before each message it sends to the team.";
    const settings = await open(page, "dark", "asks");
    await expect(settings.getByText(asks)).toBeVisible();
    await settings.getByTestId("edit-team").click();
    const sheet = page.getByTestId("bot-team-sheet");
    await sheet.getByRole("button", { name: "Set roles" }).click();
    await expect(sheet.getByText(asks)).toBeVisible();
    await sheet.getByTestId("team-lead").click();
    await page.getByRole("menuitemradio", { name: "Otto" }).click();
    await expect(sheet.getByText("asks before changes")).toHaveCount(0);
  });

  test("#4322: a team takes no seventh bot, and more than six aren't chosen all at once", async ({
    page,
  }) => {
    const settings = await open(page, "dark", "crowd");
    await settings.getByTestId("new-team").click();
    const sheet = page.getByTestId("bot-team-sheet");
    await expect(sheet.getByText("Choose 2 to 6 bots")).toBeVisible();
    await expect(sheet.getByRole("button", { name: "Select all" })).toHaveCount(0);
    const boxes = sheet.getByRole("checkbox");
    for (let at = 0; at < 6; at++) await boxes.nth(at).check();
    await expect(sheet.getByText("6 selected")).toBeVisible();
    await expect(sheet.getByRole("button", { name: "Select all" })).toHaveCount(0);
    await expect(boxes.nth(5)).toBeEnabled();
    await expect(boxes.nth(6)).toBeDisabled();
    await boxes.nth(0).uncheck();
    await expect(boxes.nth(6)).toBeEnabled();
  });

  test("#4322: a lead removed while Edit team is open is said there, and a new one is asked for", async ({
    page,
  }) => {
    const settings = await open(page, "dark", "one");
    await settings.getByTestId("edit-team").click();
    const sheet = page.getByTestId("bot-team-sheet");
    await expect(sheet.getByText("3 selected")).toBeVisible();
    await changes(page, "pip-removed");
    await expect(sheet.getByText("Pip was removed.")).toBeVisible();
    await expect(sheet.getByRole("checkbox", { name: "Pip" })).toBeChecked();
    await expect(sheet.getByText("3 selected")).toBeVisible();
    await sheet.getByRole("button", { name: "Set roles" }).click();
    await sheet.getByRole("button", { name: "Save changes" }).click();
    await expect(sheet.getByRole("alert")).toHaveText("Choose a new lead");
  });

  test("#4322: a bot chosen for a new team and then removed isn't counted", async ({ page }) => {
    const settings = await open(page, "dark", "none");
    await settings.getByTestId("new-team").click();
    const sheet = page.getByTestId("bot-team-sheet");
    await sheet.getByRole("checkbox", { name: "Pip" }).check();
    await sheet.getByRole("checkbox", { name: "Otto" }).check();
    await expect(sheet.getByText("2 selected")).toBeVisible();
    await changes(page, "pip-removed");
    await expect(sheet.getByText("1 selected")).toBeVisible();
  });

  test("#4322: no team is said only once the engine has said so, and the page goes on one that keeps none", async ({
    page,
  }) => {
    const settings = await open(page, "dark", "none");
    await expect(settings.getByText("No bot teams")).toBeVisible();
    await changes(page, "teams-unknown");
    await expect(settings.getByText("No bot teams")).toHaveCount(0);
    await expect(settings.getByTestId("new-team")).toHaveCount(0);
    await changes(page, "keeps-none");
    await expect(settings.locator("#b-section-title")).toHaveText("General");
  });

  test("#4322: by keyboard a team is changed to a Team chat, which says what becomes of the chat it has", async ({
    page,
  }) => {
    const settings = await open(page, "dark", "one");
    // The team has a chat already.
    await page.evaluate(() => {
      type Fixture = { setState: (update: (state: ClawtrateState) => ClawtrateState) => void };
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state) => {
        const [team] = state.botTeams!;
        const [first, ...rest] = state.tasksByBot.pip!;
        const teamChat = {
          ...{ teamId: team!.id, route: "lead" as const, atWork: false },
          botIds: team!.members.map(({ botId }) => botId),
        };
        return {
          ...state,
          tasksByBot: { ...state.tasksByBot, pip: [{ ...first!, teamChat }, ...rest] },
        };
      });
    });
    await settings.getByTestId("edit-team").click();
    const sheet = page.getByTestId("bot-team-sheet");
    await sheet.getByRole("button", { name: "Set roles" }).click();
    await sheet.getByRole("radio", { name: "Through the lead" }).focus();
    await page.keyboard.press("ArrowDown");
    const teamChat = sheet.getByRole("radio", { name: "Team chat" });
    await expect(teamChat).toBeChecked();
    await expect(teamChat).toBeFocused();
    await expect(sheet.getByTestId("team-route")).toContainText(
      "The chat you have stays as it began. Open chat starts a new one.",
    );
    await picture(page, "settings-bot-teams-edit-open-dark-1440.png");
    await sheet.getByRole("button", { name: "Save changes" }).click();
    await expect(sheet).toHaveCount(0);
    await settings.getByTestId("edit-team").click();
    await sheet.getByRole("button", { name: "Set roles" }).click();
    await expect(teamChat).toBeChecked();
  });

  test("#4322: an engine without Team chats offers no choice of how the bots talk", async ({
    page,
  }) => {
    const settings = await open(page, "dark", "one");
    await page.evaluate(() => {
      type Fixture = { setState: (update: (state: ClawtrateState) => ClawtrateState) => void };
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state) => ({
        ...state,
        connection: { ...state.connection, botTeamOpen: false },
      }));
    });
    await settings.getByTestId("edit-team").click();
    const sheet = page.getByTestId("bot-team-sheet");
    await sheet.getByRole("button", { name: "Set roles" }).click();
    await expect(sheet.getByTestId("team-lead")).toBeVisible();
    await expect(sheet.getByTestId("team-route")).toHaveCount(0);
  });

  test("#4322: a refused change keeps the sheet and what was typed", async ({ page }) => {
    const settings = await open(page, "dark", "failing");
    await settings.getByTestId("edit-team").click();
    const sheet = page.getByTestId("bot-team-sheet");
    await sheet.getByLabel("Team name").fill("Homes");
    await sheet.getByRole("button", { name: "Set roles" }).click();
    await sheet.getByRole("button", { name: "Save changes" }).click();
    await expect(sheet.getByRole("alert")).toHaveText(
      "This team changed since you opened it. Review it again.",
    );
    await sheet.getByRole("button", { name: "Back" }).click();
    await expect(sheet.getByLabel("Team name")).toHaveValue("Homes");
  });

  test("#4322: Try in chat opens the team's chat with the example in its message box, unsent", async ({
    page,
  }) => {
    const settings = await open(page, "dark", "one");
    await settings.getByTestId("try-in-chat").click();
    await expect(settings).toHaveCount(0);
    const box = page.locator(".composer-input");
    await expect(box).toBeFocused();
    await expect(box).toHaveValue(/Compare 14 Willow Lane/);
  });

  test("#4746: Try in chat pressed again before sending puts the example in the message box once", async ({
    page,
  }) => {
    await (await open(page, "dark", "one")).getByTestId("try-in-chat").click();
    const box = page.locator(".composer-input");
    const example = "Compare 14 Willow Lane with recent sales and tell me whether to book a tour.";
    await expect(box).toHaveValue(example);
    await (await toTeams(page)).getByTestId("try-in-chat").click();
    await expect(box).toBeFocused();
    await expect(box).toHaveValue(example);
  });

  test("#4746: Try in chat keeps an unsent draft and appends the same example only once", async ({
    page,
  }) => {
    await (await open(page, "dark", "one")).getByTestId("open-team-chat").click();
    const box = page.locator(".composer-input");
    const draft = "Compare these with my other two listings.";
    const example = "Compare 14 Willow Lane with recent sales and tell me whether to book a tour.";
    await box.fill(draft);
    for (let press = 0; press < 2; press++) {
      await (await toTeams(page)).getByTestId("try-in-chat").click();
      await expect(box).toBeFocused();
      await expect(box).toHaveValue(`${draft}\n\n${example}`);
    }
  });

  test("#4746: a save refused because the team changed says what changed, and the next press saves only what this person changed, over it", async ({
    page,
  }) => {
    const settings = await open(page, "dark", "one");
    await settings.getByTestId("edit-team").click();
    const sheet = page.getByTestId("bot-team-sheet");
    await sheet.getByLabel("Shared goal").fill("Find a flat to rent.");
    await changes(page, "renamed");
    await sheet.getByRole("button", { name: "Set roles" }).click();
    await sheet.getByRole("button", { name: "Save changes" }).click();
    await expect(sheet.getByRole("alert")).toContainText(
      "This team changed since you opened it. Review it again.",
    );
    await expect(sheet.locator(".sp-team-since")).toHaveText([
      "Team name: Homes",
      "Bots: Otto, Pip, Marlow, Ada",
      "Lead bot: Otto",
      "Messages: Team chat",
      "Ada: Checks the school runs.",
    ]);
    // What this person didn't change shows the team as it is now.
    await expect(sheet.getByTestId("team-lead")).toContainText("Otto");
    await expect(sheet.getByRole("radio", { name: "Team chat" })).toBeChecked();
    await expect(sheet.getByRole("textbox", { name: "Ada" })).toHaveValue(
      "Checks the school runs.",
    );
    await picture(page, "settings-bot-teams-changed-dark-1440.png");
    await sheet.getByRole("button", { name: "Save changes" }).click();
    await expect(sheet).toHaveCount(0);
    await expect(settings.getByTestId("rail-notice")).toContainText("Updated Homes");
    await expect(settings.locator("#sp-team-name")).toHaveText("Homes");
    await expect(settings.getByText("4 bots · Otto leads")).toBeVisible();
    await expect(settings.getByText("Find a flat to rent.")).toBeVisible();
    await expect(settings.getByText("Team chat", { exact: true })).toBeVisible();
  });

  test("#4746: a lead deleted while Edit team is open is chosen again after the refusal, with none chosen", async ({
    page,
  }) => {
    const settings = await open(page, "dark", "one");
    await settings.getByTestId("edit-team").click();
    const sheet = page.getByTestId("bot-team-sheet");
    await sheet.getByLabel("Shared goal").fill("Find a flat to rent.");
    await changes(page, "pip-deleted");
    await sheet.getByRole("button", { name: "Set roles" }).click();
    await sheet.getByRole("button", { name: "Save changes" }).click();
    await expect(sheet.locator(".sp-team-since")).toHaveText([
      "Bots: Otto, Marlow",
      "Lead bot: Choose a new lead",
    ]);
    await expect(sheet.getByTestId("team-lead")).toContainText("Choose a new lead");
    await expect(sheet.getByTestId("team-lead")).not.toContainText("Otto");
  });

  test("#4746: a refused save that changes only how the team talks keeps the sheet open", async ({
    page,
  }) => {
    const settings = await open(page, "dark", "failing");
    await settings.getByTestId("edit-team").click();
    const sheet = page.getByTestId("bot-team-sheet");
    await sheet.getByRole("button", { name: "Set roles" }).click();
    await sheet.getByRole("radio", { name: "Team chat" }).check();
    await sheet.getByRole("button", { name: "Save changes" }).click();
    await expect(sheet.getByRole("alert")).toHaveText(
      "This team changed since you opened it. Review it again.",
    );
    await expect(settings.getByTestId("rail-notice")).toHaveCount(0);
  });

  test("#4746: a change whose answer never came, saved again, is said to be saved", async ({
    page,
  }) => {
    const settings = await open(page, "dark", "unconfirmed");
    await settings.getByTestId("edit-team").click();
    const sheet = page.getByTestId("bot-team-sheet");
    await sheet.getByLabel("Team name").fill("Homes");
    await sheet.getByRole("button", { name: "Set roles" }).click();
    await sheet.getByRole("button", { name: "Save changes" }).click();
    await expect(sheet.getByRole("alert")).toHaveText(
      "Your bots' computer didn't confirm this. Check whether it changed before you try again.",
    );
    await sheet.getByRole("button", { name: "Save changes" }).click();
    await expect(sheet).toHaveCount(0);
    await expect(settings.getByTestId("rail-notice")).toContainText("Updated Homes");
  });

  test("#4746: a new team whose answer never came, made again, is said to be made once", async ({
    page,
  }) => {
    const settings = await open(page, "dark", "unconfirmed");
    await settings.getByTestId("new-team").click();
    const sheet = page.getByTestId("bot-team-sheet");
    await sheet.getByLabel("Team name").fill("Release check");
    await sheet.getByRole("checkbox", { name: "Otto" }).check();
    await sheet.getByRole("checkbox", { name: "Marlow" }).check();
    await sheet.getByRole("button", { name: "Set roles" }).click();
    await sheet.getByRole("button", { name: "Create team" }).click();
    await expect(sheet.getByRole("alert")).toHaveText(
      "Your bots' computer didn't confirm this. Check whether it changed before you try again.",
    );
    await sheet.getByRole("button", { name: "Create team" }).click();
    await expect(sheet).toHaveCount(0);
    await expect(settings.getByTestId("rail-notice")).toContainText("Created Release check");
    await expect(settings.locator("#sp-team-name")).toHaveText("Release check");
    await settings.getByTestId("choose-team").click();
    await expect(page.getByRole("menuitemradio")).toHaveText(["Real estate", "Release check"]);
  });

  for (const [name, width, stays] of [
    ["a drawer over the chat closes", 1000, false],
    ["docked beside it stays", 1440, true],
  ] as const)
    test(`#4322: opening a team's chat shows the chat: Work as ${name}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await openFixture(
        page,
        `scene=main&${OTTO_DISK}&access=admin&panel=open&engine=on&teams=one`,
        "dark",
      );
      const work = page.getByTestId("work-panel");
      await expect(work).toBeVisible();
      await page.keyboard.press("ControlOrMeta+,");
      await page
        .getByRole("navigation", { name: "Settings" })
        .getByRole("button", { name: "Bot teams", exact: true })
        .click();
      await settingsPage(page).getByTestId("open-team-chat").click();
      await expect(settingsPage(page)).toHaveCount(0);
      if (stays) await expect(work).toBeVisible();
      else await expect(work).toBeHidden();
      await expect(page.locator(".composer-input")).toBeFocused();
    });

  test("#4322: a team made after another was removed is a team of its own", async ({ page }) => {
    const settings = await open(page, "dark", "none");
    const make = async (name: string) => {
      await settings.getByTestId("new-team").click();
      const sheet = page.getByTestId("bot-team-sheet");
      await sheet.getByLabel("Team name").fill(name);
      await sheet.getByRole("checkbox", { name: "Otto" }).check();
      await sheet.getByRole("checkbox", { name: "Marlow" }).check();
      await sheet.getByRole("button", { name: "Set roles" }).click();
      await sheet.getByRole("button", { name: "Create team" }).click();
      await expect(settings.locator("#sp-team-name")).toHaveText(name);
    };
    await make("First");
    await make("Second");
    await settings.getByTestId("choose-team").click();
    await page.getByRole("menuitemradio", { name: "First" }).click();
    await settings.getByTestId("remove-team").click();
    await expect(settings.locator("#sp-team-name")).toHaveText("Second");
    await make("Third");
    await settings.getByTestId("choose-team").click();
    await expect(page.getByRole("menuitemradio")).toHaveText(["Second", "Third"]);
  });

  for (const way of ["pressing ⌘,", "returning from a notification"])
    test(`#5912: Set roles keeps the whole new team after ${way}`, async ({ page }) => {
      const settings = await open(page, "dark", "one&notify=on");
      const sheet = page.getByTestId("bot-team-sheet");
      await settings.getByTestId("new-team").click();
      await sheet.getByLabel("Team name").fill("Release check");
      await sheet.getByLabel("Shared goal").fill("Say whether this week's version is ready.");
      for (const name of ["Otto", "Marlow"]) await sheet.getByRole("checkbox", { name }).check();
      await sheet.getByRole("button", { name: "Set roles" }).click();
      const role = sheet.getByRole("textbox", { name: "Marlow" });
      await role.fill("Reads the notes.");
      if (way === "returning from a notification") {
        await page.evaluate(() => {
          const { clawtrateFixture, clawtrateNotifications } = window as unknown as {
            clawtrateFixture: { getState(): ClawtrateState };
            clawtrateNotifications: { choose(target: NoticeTarget): void };
          };
          const { connection, tasksByBot } = clawtrateFixture.getState();
          const { key, sessionId } = tasksByBot.otto!.find((task) => task.sessionId)!;
          clawtrateNotifications.choose({
            ...{ gatewayId: connection.gatewayId!, botId: "otto", taskKey: key },
            ...{ sessionId: sessionId!, card: null },
          });
        });
        await expect(sheet).toHaveCount(0);
        await toTeams(page);
        await settings.getByTestId("new-team").click();
      } else {
        await page.keyboard.press("ControlOrMeta+,");
        await expect(role).toBeFocused();
      }
      await expect(sheet.getByRole("heading", { name: "Set roles" })).toBeVisible();
      await expect(role).toHaveValue("Reads the notes.");
      await sheet.getByRole("button", { name: "Back" }).click();
      await expect(sheet.getByLabel("Team name")).toHaveValue("Release check");
      await expect(sheet.getByLabel("Shared goal")).toHaveValue(
        "Say whether this week's version is ready.",
      );
      await expect(sheet.getByText("2 selected")).toBeVisible();
    });

  const describe = async (settings: Locator, goal = "") => {
    await settings.getByTestId("describe-team").click();
    const sheet = settings.page().getByRole("dialog", { name: "Describe a team" });
    if (goal) await sheet.getByLabel("What should they do together?").fill(goal);
    await sheet.getByRole("button", { name: "Open chat" }).click();
  };

  test("#4322: Describe a team opens the last chat with the start of a sentence, unsent, the cursor at its end", async ({
    page,
  }) => {
    const settings = await open(page, "dark", "one");
    await describe(settings);
    await expect(settings).toHaveCount(0);
    // Otto's chat was open under Settings: the bot the person was with.
    await expect(page.locator(".conversation h1")).toContainText("Otto");
    const box = page.locator(".composer-input");
    await expect(box).toBeFocused();
    await expect(box).toHaveValue("Set up a bot team to ");
    await page.keyboard.type("find a flat");
    await expect(box).toHaveValue("Set up a bot team to find a flat");
  });

  test("#5506: Describe a team asks the bot chosen, with an example to change, and opens its chat with the sentence unsent", async ({
    page,
  }) => {
    const settings = await open(page, "dark", "one");
    await settings.getByTestId("describe-team").click();
    const sheet = page.getByRole("dialog", { name: "Describe a team" });
    const field = sheet.getByLabel("What should they do together?");
    await expect(field).toBeFocused();
    await expect(sheet.getByTestId("describe-team-bot")).toContainText("Otto");
    await sheet.getByRole("button", { name: "Release check" }).click();
    await expect(field).toBeFocused();
    await expect(field).toHaveValue(/^Check what still needs testing/);
    await field.fill("Compare flats and bring me three");
    await sheet.getByTestId("describe-team-bot").click();
    await page.getByRole("menuitemradio", { name: "Pip" }).click();
    await sheet.getByRole("button", { name: "Open chat" }).click();
    await expect(page.locator(".conversation h1")).toContainText("Pip");
    const box = page.locator(".composer-input");
    await expect(box).toBeFocused();
    await expect(box).toHaveValue("Set up a bot team: Compare flats and bring me three");
  });

  test("#5912: a second description goes after the first one, nothing takes either away, and the same one goes in once", async ({
    page,
  }) => {
    const settings = await open(page, "dark", "one");
    const box = page.locator(".composer-input");
    const again = async () => {
      await page.keyboard.press("ControlOrMeta+,");
      await page
        .getByRole("navigation", { name: "Settings" })
        .getByRole("button", { name: "Bot teams", exact: true })
        .click();
    };
    await describe(settings, "Find a flat");
    await expect(box).toHaveValue("Set up a bot team: Find a flat");
    await again();
    await describe(settings, "Find a house");
    const both = /^Set up a bot team: Find a flat\s+Set up a bot team: Find a house$/;
    await expect(box).toHaveValue(both);
    await again();
    await describe(settings, "Find a house");
    await expect(box).toHaveValue(both);
    // Neither an empty one nor a change to a team takes them away.
    await again();
    await describe(settings);
    await expect(box).toHaveValue(both);
    await again();
    await settings.getByTestId("ask-team-change").click();
    await expect(box).toHaveValue(both);
    await box.fill("Half a thought");
    await again();
    await describe(settings, "Find a boat");
    await expect(box).toHaveValue(/^Half a thought\s+Set up a bot team: Find a boat$/);
  });

  test("#4322: Describe a team keeps a draft and sends nothing", async ({ page }) => {
    const settings = await open(page, "dark", "one");
    await describe(settings);
    const box = page.locator(".composer-input");
    await box.fill("Half a thought");
    const said = await page.getByTestId("transcript").innerText();
    await page.keyboard.press("ControlOrMeta+,");
    await page
      .getByRole("navigation", { name: "Settings" })
      .getByRole("button", { name: "Bot teams", exact: true })
      .click();
    await settings.getByTestId("ask-team-change").click();
    await expect(box).toHaveValue("Half a thought");
    expect(await page.getByTestId("transcript").innerText()).toBe(said);
  });

  test("#4322: Ask a bot to change this team names the team in the message box", async ({
    page,
  }) => {
    const settings = await open(page, "dark", "many");
    await settings.getByRole("button", { name: "Ask a bot to change this team" }).click();
    await expect(page.locator(".composer-input")).toHaveValue(
      "Change the bot team Real estate so that ",
    );
  });

  test("#4322: the page's own unfinished words give way to those for another team, and a sentence begun stays", async ({
    page,
  }) => {
    const settings = await open(page, "dark", "many");
    const box = page.locator(".composer-input");
    const again = async () => {
      await page.keyboard.press("ControlOrMeta+,");
      await page
        .getByRole("navigation", { name: "Settings" })
        .getByRole("button", { name: "Bot teams", exact: true })
        .click();
    };
    await describe(settings);
    await expect(box).toHaveValue("Set up a bot team to ");
    await again();
    await settings.getByTestId("ask-team-change").click();
    await expect(box).toHaveValue("Change the bot team Real estate so that ");
    await again();
    await settings.getByTestId("choose-team").click();
    await page.getByRole("menuitemradio", { name: "Release check" }).click();
    await settings.getByTestId("ask-team-change").click();
    await expect(box).toBeFocused();
    await expect(box).toHaveValue("Change the bot team Release check so that ");
    await page.keyboard.type("Pip leads");
    await again();
    await describe(settings);
    await expect(box).toHaveValue("Change the bot team Release check so that Pip leads");
  });

  const mainChat = (botId: string) =>
    `scene=main&bot=${botId}&access=admin&panel=closed&engine=on&teams=many`;

  type ChatFixture = {
    clawtrateFixture: {
      sent: { type: string }[];
      getState(): ClawtrateState;
      setState(update: (state: ClawtrateState) => ClawtrateState): void;
      refuse(type: string): void;
      holdRail(type: string): void;
      releaseRail(): void;
    };
  };

  // Include commands that could send the words or open the team's shared chat instead.
  const chatCommands = (page: Page) =>
    page.evaluate(() =>
      (window as unknown as ChatFixture).clawtrateFixture.sent.filter(
        ({ type }) =>
          type.startsWith("send") ||
          ["newTask", "newMainTask", "createTask", "openBotTeamChat"].includes(type),
      ),
    );

  const newChatKey = (page: Page, botId: string) =>
    page.evaluate((botId) => {
      const { tasksByBot } = (window as unknown as ChatFixture).clawtrateFixture.getState();
      return tasksByBot[botId]?.find((task) => task.title === "New task")?.key;
    }, botId);

  const askPip = async (page: Page, goal: string) => {
    const settings = await toTeams(page);
    await settings.getByTestId("describe-team").click();
    const sheet = page.getByRole("dialog", { name: "Describe a team" });
    await sheet.getByTestId("describe-team-bot").click();
    await page.getByRole("menuitemradio", { name: "Pip" }).click();
    await sheet.getByRole("textbox").fill(goal);
    return sheet;
  };

  const checkFreshChat = async (page: Page, bot: string, words: string) => {
    await expect(settingsPage(page)).toHaveCount(0);
    await expect(page.locator(".title-pill-task")).toHaveText("New task");
    const box = page.getByTestId("composer-input");
    await expect(box).toBeFocused();
    await expect(box).toHaveValue(words);
    const tasks = page.getByRole("list", { name: `${bot}'s tasks` });
    const key = await newChatKey(page, bot.toLowerCase());
    expect(key).toBeDefined();
    await expect(tasks.locator('[data-testid="task"][aria-current="true"]')).toHaveAttribute(
      "data-key",
      key!,
    );
    await expect(page.locator(".composer .attachments .chip")).toHaveCount(0);
    // Return by the main row, without asking for any more words from Settings.
    const main = tasks.getByTestId("main-task");
    if ((await main.count()) === 0) await tasks.locator(".show-all").click();
    await main.click();
    await expect(main).toHaveAttribute("aria-current", "true");
  };

  test("#6514: describing a team in a new chat keeps both bots' drafts and sends nothing", async ({
    page,
  }) => {
    await openFixture(page, mainChat("otto"));
    const box = page.getByTestId("composer-input");
    await box.fill("Otto's unfinished note");
    // Leave the last description in Pip's main chat, unchanged.
    const first = await askPip(page, "Find a flat");
    await first.getByRole("button", { name: "Open chat", exact: true }).click();
    await expect(box).toHaveValue("Set up a bot team: Find a flat");
    const otto = page.locator('[data-testid="bot"][data-bot="otto"]');
    await otto.click();
    await expect(box).toHaveValue("Otto's unfinished note");
    const sheet = await askPip(page, "Check the release");
    await sheet.getByTestId("describe-new-chat").click();
    await checkFreshChat(page, "Pip", "Set up a bot team: Check the release");
    await expect(box).toHaveValue("Set up a bot team: Find a flat");
    await otto.click();
    await expect(box).toHaveValue("Otto's unfinished note");
    expect(await chatCommands(page)).toEqual([{ type: "newTask", botId: "pip", label: null }]);
  });

  // The bot whose chat is covered by Settings differs from the lead in both cases.
  for (const [bot, team] of [
    ["Otto", "Real estate"],
    ["Pip", "Release check"],
  ] as const) {
    test(`#6514: a change to ${team} opens unsent with ${bot} and leaves the file in Main`, async ({
      page,
    }) => {
      const botId = bot.toLowerCase();
      await openFixture(page, mainChat(botId));
      const names = page.locator(".composer .attachments .chip b");
      await page.locator('.composer input[type="file"]').setInputFiles({
        name: "notes.txt",
        mimeType: "text/plain",
        buffer: Buffer.from("Keep this here"),
      });
      await expect(names).toHaveText(["notes.txt"]);
      await expect(page.getByTestId("send")).toBeEnabled();
      const settings = await toTeams(page);
      if (team === "Release check") {
        await settings.getByTestId("choose-team").click();
        await page.getByRole("menuitemradio", { name: team }).click();
      }
      await expect(settings.locator("#sp-team-name")).toHaveText(team);
      await settings.getByTestId("ask-team-new-chat").click();
      await checkFreshChat(page, bot, `Change the bot team ${team} so that `);
      await expect(page.getByTestId("composer-input")).toHaveValue("");
      await expect(names).toHaveText(["notes.txt"]);
      expect(await chatCommands(page)).toEqual([{ type: "newTask", botId, label: null }]);
    });
  }

  test("#6514: a refused new chat keeps the chosen bot and description without sending", async ({
    page,
  }) => {
    await page.clock.install({ time: NOW });
    await openFixture(page, `${ENGINE}&teams=one`);
    const sheet = await askPip(page, "Check the release");
    await page.clock.pauseAt(new Date(NOW.getTime() + 60_000));
    await page.evaluate(() =>
      (window as unknown as ChatFixture).clawtrateFixture.refuse("newTask"),
    );
    const fresh = sheet.getByTestId("describe-new-chat");
    await fresh.click();
    await expect.poll(() => chatCommands(page)).toHaveLength(1);
    // The fixture refuses after 120 ms.
    await page.clock.runFor(200);
    await expect(fresh).toBeEnabled();
    await expect(sheet.getByTestId("describe-team-bot")).toContainText("Pip");
    await expect(sheet.getByRole("textbox")).toHaveValue("Check the release");
    expect(await newChatKey(page, "pip")).toBeUndefined();
    expect(await chatCommands(page)).toEqual([{ type: "newTask", botId: "pip", label: null }]);
  });

  for (const lost of ["missing", "read-only"] as const) {
    test(`#6514: a ${lost} new chat keeps the description with its chosen bot`, async ({
      page,
    }) => {
      await page.clock.install({ time: NOW });
      await openFixture(page, `${ENGINE}&teams=one`);
      await page.evaluate(() =>
        (window as unknown as ChatFixture).clawtrateFixture.holdRail("newTask"),
      );
      const sheet = await askPip(page, "Check the release");
      await page.clock.pauseAt(new Date(NOW.getTime() + 60_000));
      await sheet.getByTestId("describe-new-chat").click();
      await expect.poll(() => chatCommands(page)).toHaveLength(1);
      await page.clock.runFor(200);
      const key = await newChatKey(page, "pip");
      expect(key).toBeDefined();
      await page.evaluate(
        ({ key, lost }) => {
          const fixture = (window as unknown as ChatFixture).clawtrateFixture;
          fixture.setState((state) => {
            const tasks = state.tasksByBot.pip!;
            const pip =
              lost === "missing"
                ? tasks.filter((task) => task.key !== key)
                : tasks.map((task) =>
                    task.key === key ? { ...task, cantWrite: true as const } : task,
                  );
            return { ...state, tasksByBot: { ...state.tasksByBot, pip } };
          });
          fixture.releaseRail();
        },
        { key, lost },
      );
      await page.clock.runFor(2500);
      await expect(sheet.getByRole("alert")).toContainText(
        lost === "missing"
          ? "Couldn't confirm a new chat with Pip"
          : "A new chat with Pip was made, but this request couldn't be put in it.",
      );
      await expect(sheet.getByRole("textbox")).toHaveValue("Check the release");
      await expect(sheet.getByTestId("describe-team-bot")).toContainText("Pip");
      expect(await chatCommands(page)).toEqual([{ type: "newTask", botId: "pip", label: null }]);
    });
  }

  for (const change of ["another target", "Pip removed"] as const) {
    test(`#6514: a late new chat answer after ${change} opens nothing and sends nothing`, async ({
      page,
    }) => {
      await openFixture(page, `${ENGINE}&teams=one`);
      const box = page.getByTestId("composer-input");
      await box.fill("Still working on this");
      await page.evaluate(() =>
        (window as unknown as ChatFixture).clawtrateFixture.holdRail("newTask"),
      );
      const target = change === "another target";
      const botId = target ? "otto" : "pip";
      const action = target
        ? (await toTeams(page)).getByTestId("ask-team-new-chat")
        : (await askPip(page, "Check the release")).getByTestId("describe-new-chat");
      await action.click();
      // The task is listed before the held answer. The change must precede that answer.
      await expect.poll(() => newChatKey(page, botId)).toBeDefined();
      if (target) await moveTarget(page);
      else await changes(page, "pip-deleted");
      await settle(page);
      await page.evaluate(() => (window as unknown as ChatFixture).clawtrateFixture.releaseRail());
      await settle(page);
      await expect(page.getByTestId("bot-teams")).toBeVisible();
      if (!target) {
        // The description is in no chat: its sheet asks before it goes.
        await page.keyboard.press("Escape");
        const question = page.getByRole("alertdialog", { name: "Discard changes?" });
        await question.getByRole("button", { name: "Discard" }).click();
        await expect(question).toHaveCount(0);
      }
      await escapeSettings(page);
      await expect(box).toHaveValue("Still working on this");
      if (target) {
        await page.getByTestId("task").filter({ hasText: "New task" }).click();
        await expect(box).toHaveValue("");
      }
      expect(await chatCommands(page)).toEqual([{ type: "newTask", botId, label: null }]);
    });
  }

  test("#6514: losing permission to manage teams removes both new chat actions", async ({
    page,
  }) => {
    const settings = await open(page, "dark", "one");
    const ask = settings.getByTestId("ask-team-new-chat");
    await expect(ask).toBeVisible();
    await settings.getByTestId("describe-team").click();
    const fresh = page.getByTestId("describe-new-chat");
    await expect(fresh).toBeVisible();
    await changes(page, "member");
    await expect(fresh).toHaveCount(0);
    await expect(ask).toHaveCount(0);
    expect(await chatCommands(page)).toEqual([]);
  });

  test("#4322: neither shows to someone who may not manage teams, nor on an engine whose bots can't propose", async ({
    page,
  }) => {
    const settings = await open(page, "dark", "one");
    const describe = settings.getByTestId("describe-team");
    const ask = settings.getByTestId("ask-team-change");
    await expect(describe).toBeVisible();
    await changes(page, "no-proposals");
    await expect(describe).toHaveCount(0);
    await expect(ask).toHaveCount(0);
    await expect(settings.getByTestId("new-team")).toBeVisible();
    await changes(page, "member");
    await expect(settings.getByTestId("new-team")).toHaveCount(0);
    await expect(describe).toHaveCount(0);
    await expect(ask).toHaveCount(0);
  });

  test("#4322: deleting a team's lead says what the team loses, the same with the folder kept or removed", async ({
    page,
  }) => {
    await openFixture(
      page,
      "scene=main&bot=pip&access=admin&panel=open&tab=settings&engine=on&teams=one",
      "dark",
    );
    await page.getByRole("button", { name: "Delete bot…" }).click();
    const dialog = page.getByRole("alertdialog", { name: "Delete Pip?" });
    const line =
      "Pip leads the team Real estate. The team stays and needs a new lead, but its 3 chats go with Pip.";
    const box = dialog.getByRole("checkbox", { name: "Also remove this bot's folder" });
    for (const on of [false, true]) {
      await box.setChecked(on);
      await expect(dialog.getByTestId("delete-teams")).toHaveText(line);
      await expect(dialog).toHaveAccessibleDescription(new RegExp(line));
    }
  });

  test("#6595: with Ask me first turned off, the keyboard reaches Work on its own, which asks and is canceled", async ({
    page,
  }) => {
    const settings = await open(page, "dark", "asks");
    // Pip's agent can't ask where it runs.
    await page.evaluate(() => {
      type Fixture = { setState: (update: (state: ClawtrateState) => ClawtrateState) => void };
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state) => {
        const agent = state.accounts.bindings.find((each) => each.botId === "pip")!.provider;
        const accounts = state.accounts.accounts.map((each) =>
          each.provider === agent ? { ...each, asksNotYet: true as const } : each,
        );
        return { ...state, accounts: { ...state.accounts, accounts } };
      });
    });
    const choice = settings.getByTestId("lead-permission");
    const ask = choice.getByRole("radio", { name: "Ask me first" });
    const own = choice.getByRole("radio", { name: "Work on its own" });
    await expect(ask).toBeDisabled();
    await expect(ask).toBeChecked();
    await settings.getByTestId("edit-team").focus();
    const inChoice = () => choice.evaluate((node) => node.contains(document.activeElement));
    for (let presses = 0; presses < 12 && !(await inChoice()); presses++)
      await page.keyboard.press("Tab");
    await expect(own).toBeFocused();
    const question = page.getByRole("alertdialog", { name: "Let Pip work on its own?" });
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowLeft");
    await expect(own).toBeFocused();
    await expect(question).toHaveCount(0);
    await page.keyboard.press("Enter");
    await expect(question.getByRole("button", { name: "Cancel" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(question).toHaveCount(0);
    await expect(own).toBeFocused();
    await expect(own).not.toBeChecked();
    await expect(ask).toBeChecked();
  });

  test("#4322: an engine that keeps no teams lists no Bot teams page", async ({ page }) => {
    await openFixture(page, ENGINE, "dark");
    await page.keyboard.press("ControlOrMeta+,");
    const list = page.getByRole("navigation", { name: "Settings" });
    await expect(list.getByRole("button", { name: "Usage", exact: true })).toBeVisible();
    await expect(list.getByRole("button", { name: "Bot teams" })).toHaveCount(0);
  });
});

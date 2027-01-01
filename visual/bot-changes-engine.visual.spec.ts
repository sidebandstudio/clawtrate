// Who changed a bot, as its owner is shown it on the engine (#3617), against approved records, at
// 1440 and at phone width, dark and light: the chat's quiet line for one change and for several, and
// where a press on it goes; the grey line under each changed thing in the bot's Settings; and who
// else can change the bot, over its switches in Settings › Connections; the deleted bots, in their
// group in General with Put back (#9152), and the notice that says once which others deleted. What the engine answers is made up here.
import { test, type Page } from "@playwright/test";
import type {
  BotChange,
  BotChanger,
  ClawtrateState,
  DeletedBot,
  EngineLine,
  RemovedBot,
} from "../packages/core/src/index.ts";
import { onEngine } from "./bots-helpers.ts";
import {
  contextFor,
  expect,
  NOW,
  openFixture,
  OTTO_DISK,
  picture,
  settingsPage,
  SIZES,
  THEMES,
} from "./fixture.ts";
import { TASK, type Fixture } from "./link-chips-helpers.ts";

const AT = NOW.getTime();
const DAY = 86_400_000;
const PANE = `scene=main&${OTTO_DISK}&access=admin&panel=open&tab=settings&notify=on`;

const CHANGES: BotChange[] = [
  { what: "skill", name: "receipts", removed: true, at: AT, by: { name: "Kit" } },
  { what: "asking", at: AT, by: { name: "Kit" } },
  { what: "rules", at: AT - DAY, by: { name: "Theo" } },
  { what: "file", name: "prices.txt", at: AT - DAY, by: { name: "Kit" } },
  { what: "memory", at: AT - 2 * DAY, device: "Ana's iPhone" },
  { what: "instructions", at: AT - 2 * DAY, by: { name: "Kit" } },
  { what: "job", at: AT - 9 * DAY, by: { owner: true, you: true } },
];
const MANAGERS: BotChanger[] = [
  { name: "Kit", role: "manager" },
  { name: "Theo", role: "manager" },
];

const DELETED: DeletedBot[] = [
  { id: 5, name: "Marlow", at: AT - 3_600_000, forGood: true, by: "Kit" },
  {
    id: 4,
    name: "Quartermaster of the weekend sailing club",
    at: AT - DAY,
    by: "Theo",
    folderKept: true,
    botId: "quartermaster",
  },
  { id: 3, name: "Iris", at: AT - 2 * DAY, forGood: true, device: "Ana's iPhone" },
  { id: 2, name: "Ada", at: AT - 9 * DAY, device: "Ana's iPhone", folderKept: true, told: true },
  { id: 1, name: "Bea", at: AT - 400 * DAY, forGood: true, told: true },
];

/** Those that can be put back: one somebody else deleted, and one the owner did. */
const KEPT: RemovedBot[] = [
  {
    ...{ botId: "quartermaster", name: "Quartermaster of the weekend sailing club" },
    ...{ at: AT - DAY, routines: 2, accounts: true, links: true },
  },
  { botId: "wren", name: "Wren", at: AT - 3 * DAY, routines: 0 },
];

/**
 * The bots others deleted, and the `kept` ones that can be put back, as the engine answers its
 * owner, read again as on a reconnect. Another bot has the name of each by now.
 */
const deleted = (page: Page, bots: DeletedBot[] | null, kept: RemovedBot[] = []) =>
  page.evaluate(
    ([given, kept]) => {
      const { clawtrateFixture: fixture } = window as unknown as {
        clawtrateFixture: Fixture & {
          invoke(command: { type: string; ids?: number[]; botId?: string }): Promise<unknown>;
        };
        said?: number[];
      };
      const invoke = fixture.invoke.bind(fixture);
      fixture.invoke = async (command) => {
        if (command.type === "deletedBotsSaid")
          return void ((window as unknown as { said?: number[] }).said = command.ids!);
        if (command.type === "listRemovedBots") return { bots: kept };
        if (command.type === "restoreBot") {
          const { name } = kept.find(({ botId }) => botId === command.botId)!;
          const why = `Another bot is called ${name} now. Rename it first, then put this one back.`;
          return { kind: "refused", message: why, again: true };
        }
        if (command.type !== "listDeletedBots") return invoke(command);
        if (given === null) throw new Error("The connection closed.");
        return { bots: given };
      };
      fixture.setState((state) => ({
        ...state,
        connection: { ...state.connection, putsBack: true, hello: state.connection.hello + 1 },
      }));
    },
    [bots, kept] as const,
  );

/** What the engine answers its owner of who changed the bot and who else can. */
const answered = (page: Page) =>
  page.evaluate(
    ([changes, changers]) => {
      const { clawtrateFixture: fixture } = window as unknown as {
        clawtrateFixture: { invoke(command: { type: string }): Promise<unknown> };
      };
      const invoke = fixture.invoke.bind(fixture);
      fixture.invoke = async (command) =>
        command.type === "readBotChanges"
          ? changes
          : command.type === "listBotChangers"
            ? changers
            : invoke(command);
    },
    [CHANGES, MANAGERS] as const,
  );

const line = (
  id: string,
  changes: Extract<EngineLine, { kind: "bot-changed" }>["changes"],
  rest: object = {},
) => ({
  id,
  role: "system",
  timestamp: AT,
  blocks: [],
  model: null,
  messageId: id,
  engineLine: {
    kind: "bot-changed",
    botId: "otto",
    people: ["Kit"],
    others: 0,
    unknown: false,
    changes,
    more: 0,
    since: AT - 2 * DAY,
    at: AT - DAY,
    ...rest,
  },
});

const LINES = [
  line("one", [{ what: "instructions" }]),
  line("several", [{ what: "instructions" }, { what: "skill", count: 2 }]),
];

/** These lines at the end of Otto's chat. */
const said = (page: Page, items = LINES) =>
  page.evaluate(
    ({ task, items }) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state: ClawtrateState) => {
        const was = state.transcripts[task]!;
        const transcript = { ...was, items: [...was.items, ...items] as typeof was.items };
        return { ...state, transcripts: { ...state.transcripts, [task]: transcript } };
      });
    },
    { task: TASK, items },
  );

for (const size of SIZES.filter((each) => each.name === "1440" || each.name === "phone"))
  for (const theme of THEMES)
    test.describe(`who changed a bot ${size.name} ${theme}`, () => {
      test.use({ ...contextFor(size, theme), reducedMotion: "reduce" });
      const name = (what: string) => `bot-changes-${what}-${theme}-${size.name}.png`;

      test("#3617: the chat's line opens what was changed, or the bot's Settings for several", async ({
        page,
      }) => {
        await openFixture(page, `scene=main&${OTTO_DISK}&access=admin`, theme);
        await onEngine(page);
        await answered(page);
        await said(page);
        const lines = page
          .getByTestId("transcript")
          .getByTestId("engine-line")
          .getByRole("button", { name: /^Kit (has )?changed Otto's/ });
        await expect(lines).toHaveCount(2);
        await lines.last().scrollIntoViewIfNeeded();
        await picture(page, name("lines"));
        const settings = page.getByRole("region", { name: "Bot settings" });
        await lines.last().click();
        await expect(settings.getByRole("button", { name: /^How it works/ })).toBeVisible();
        // At phone width the bot's Settings cover the chat.
        if (size.name === "phone") await page.keyboard.press("Escape");
        await lines.first().click();
        await expect(settings.getByTestId("instructions-AGENTS.md")).toBeVisible();
        await picture(page, name("opened"));
      });

      test("#5249: the chat's line opens the Memory page also while a note is open in it", async ({
        page,
      }) => {
        await openFixture(page, `scene=main&${OTTO_DISK}&access=admin`, theme);
        await onEngine(page);
        await said(page, [line("memory", [{ what: "memory" }])]);
        const changed = page
          .getByTestId("transcript")
          .getByRole("button", { name: /^Kit (has )?changed Otto's memory/ });
        await changed.click();
        const memory = page.getByTestId("memory-page");
        await expect(memory).toBeVisible();
        await memory.getByRole("button", { name: "meeting-notes" }).click();
        await expect(page.getByTestId("note-page")).toBeVisible();
        if (size.name === "phone") await page.keyboard.press("Escape");
        await changed.click();
        await expect(page.getByTestId("note-page")).toHaveCount(0);
        await expect(memory.getByRole("heading", { level: 3 })).toBeFocused();
      });

      test("#3617: the bot's Settings name who last changed each thing", async ({ page }) => {
        await openFixture(page, PANE, theme);
        await onEngine(page);
        await answered(page);
        // Read again once something of the bot changes.
        await page.evaluate(() => {
          const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
          clawtrateFixture.setState((state) => ({
            ...state,
            bots: state.bots.map((bot) => ({ ...bot, commandsRev: 1 })),
          }));
        });
        const settings = page.getByTestId("bot-settings");
        await expect(settings.getByRole("button", { name: /^How it works/ })).toContainText(
          "Changed by Kit,",
        );
        await expect(settings.getByRole("button", { name: /^Memory/ })).toContainText(
          "Changed from Ana's iPhone,",
        );
        await expect(settings.getByTestId("bot-ask-first-line")).toContainText(
          "Changed by Kit, today.",
        );
        await expect(settings.getByTestId("bot-skills")).toContainText(
          "Kit removed receipts, today",
        );
        await picture(page, name("settings"));
      });

      test("#3617: Connections says who else can change the bot before anything is allowed", async ({
        page,
      }) => {
        const scene = `scene=main&${OTTO_DISK}&panel=closed&engine=on&connections=on`;
        await openFixture(page, scene, theme);
        await answered(page);
        await page.keyboard.press("ControlOrMeta+,");
        await settingsPage(page).getByRole("button", { name: "Connections", exact: true }).click();
        await page
          .getByTestId("connections")
          .getByRole("button", { name: "Google" })
          .first()
          .click();
        const access = page.getByTestId("connections-account");
        await access.getByRole("tab", { name: "Otto", exact: true }).click();
        await expect(access.getByTestId("access-changers")).toHaveText(
          "Kit and Theo are Managers and can change Otto.",
        );
        await picture(page, name("access"));
      });

      test("#9152: the deleted bots stand at the foot of General, each that can come back with Put back and what stays off", async ({
        page,
      }) => {
        await openFixture(
          page,
          `scene=main&${OTTO_DISK}&access=admin&panel=closed&engine=on`,
          theme,
        );
        await page.keyboard.press("ControlOrMeta+,");
        await settingsPage(page).getByRole("button", { name: "General", exact: true }).click();
        await expect(page.getByTestId("turn-limit-row")).toBeVisible();
        const group = page.getByRole("group", { name: "Deleted bots" });
        await expect(group).toHaveCount(0);
        await deleted(
          page,
          DELETED.map((bot) => ({ ...bot, told: true })),
          KEPT,
        );
        // The one somebody else deleted stands once, with its Put back.
        await expect(group.locator(".sp-row")).toHaveCount(DELETED.length + 1);
        await expect(group).toContainText("Iris was deleted for good from Ana's iPhone on");
        await expect(group.getByText("Its folder was kept.")).toHaveCount(1);
        await expect(group.getByRole("button", { name: /^Put back / })).toHaveCount(KEPT.length);
        await group.scrollIntoViewIfNeeded();
        for (const row of await group.locator(".sp-row").all())
          expect(await row.evaluate((each) => each.scrollWidth <= each.clientWidth)).toBe(true);
        await picture(page, name("deleted-on"));
        // Another bot has the name now: the row stays, with what to do.
        await group.getByRole("button", { name: "Put back Wren" }).click();
        await expect(group.getByRole("alert")).toHaveText(
          "Couldn't bring Wren back. Another bot is called Wren now. Rename it first, then put this one back.",
        );
        await picture(page, name("deleted-name-taken"));
        await deleted(page, null);
        await expect(group).toContainText("Clawtrate couldn't read which bots were deleted.");
      });

      test("#3617: the bots others deleted are said once in a notice, until it is dismissed", async ({
        page,
      }) => {
        await openFixture(page, `scene=main&${OTTO_DISK}&panel=closed&engine=on`, theme);
        const notice = page.getByTestId("rail-notice");
        await deleted(page, [DELETED[1]!, ...DELETED.slice(3)]);
        await expect(notice).toContainText("Theo deleted Quartermaster of the weekend");
        await expect(notice).toContainText("Its folder was kept.");
        await picture(page, name("deleted-notice"));
        await notice.getByRole("button", { name: "Dismiss notice" }).click();
        await expect(notice).toHaveCount(0);
        expect(await page.evaluate(() => (window as unknown as { said?: number[] }).said)).toEqual([
          4,
        ]);
        await deleted(page, DELETED);
        await expect(notice).toContainText("2 bots were deleted since");
        await expect(notice).toContainText("See Settings › General.");
        await picture(page, name("deleted-notice-several"));
      });
    });

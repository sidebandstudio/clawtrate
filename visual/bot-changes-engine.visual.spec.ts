// Who changed a bot, as its owner is shown it on the engine (#3617), against approved records, at
// 1440 and at phone width, dark and light: the chat's quiet line for one change and for several, and
// where a press on it goes; the grey line under each changed thing in the bot's Settings; and who
// else can change the bot, over its switches in Settings › Connections. What the engine answers is made up here.
import { test, type Page } from "@playwright/test";
import type {
  BotChange,
  BotChanger,
  ClawtrateState,
  EngineLine,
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
  { what: "memory", at: AT - 2 * DAY },
  { what: "instructions", at: AT - 2 * DAY, by: { name: "Kit" } },
  { what: "job", at: AT - 9 * DAY, by: { owner: true, you: true } },
];
const MANAGERS: BotChanger[] = [
  { name: "Kit", role: "manager" },
  { name: "Theo", role: "manager" },
];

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

/** The two lines at the end of Otto's chat. */
const said = (page: Page) =>
  page.evaluate(
    ({ task, items }) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state: ClawtrateState) => {
        const was = state.transcripts[task]!;
        const transcript = { ...was, items: [...was.items, ...items] as typeof was.items };
        return { ...state, transcripts: { ...state.transcripts, [task]: transcript } };
      });
    },
    {
      task: TASK,
      items: [
        line("one", [{ what: "instructions" }]),
        line("several", [{ what: "instructions" }, { what: "skill", count: 2 }]),
      ],
    },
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
          "Changed by someone,",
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
    });

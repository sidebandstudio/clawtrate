// A bot's rules on the engine, against approved records: the Rules row in the Permissions group,
// the Rules page for a study bot whose rules all hold, the same rules on Codex where some can't be
// held, a bot with none yet, and the chat's one row for a call a rule blocked. The rules, statuses
// and tools are made up, as the engine's shell gives them (packages/engine/src/bots/record.ts).
import { test, type Page } from "@playwright/test";
import { ENGINE_AWAY } from "../packages/core/src/failure-words.ts";
import type { Bot, ClawtrateState, EngineLine } from "../packages/core/src/index.ts";
import {
  contextFor,
  expect,
  NOW,
  openFixture,
  OTTO_DISK,
  picture,
  SIZES,
  type Theme,
  THEMES,
} from "./fixture.ts";
import { ASKS_HELD, askStatuses, RULES_ENFORCED } from "../packages/agents/src/rules.ts";
import { applyEvents, type TaskRecord } from "../packages/engine-client/src/fold/record.ts";
import { transcriptOf } from "../packages/engine-client/src/fold/transcript.ts";
import { approvalCard } from "../packages/engine-client/src/fold/cards.ts";
import { NOT_CONNECTED } from "../packages/engine-client/src/requests.ts";
import { onEngine, OPEN, TASK, type Fixture } from "./link-chips-helpers.ts";

const PANE = `scene=main&${OTTO_DISK}&access=admin&panel=open&tab=settings`;

const STUDY: NonNullable<Bot["rules"]> = {
  deny: ["mcp__mail__send", "mcp__course__submit_assignment", "shell"],
  writeOnly: ["habits.md"],
  status: {
    deny: {
      mcp__mail__send: "enforced",
      mcp__course__submit_assignment: "enforced",
      shell: "enforced",
    },
    writeOnly: "enforced",
  },
};

const ON_CODEX: NonNullable<Bot["rules"]> = {
  deny: ["mcp__mail__send", "shell"],
  status: { deny: { mcp__mail__send: "not-enforced", shell: "bypassable" } },
};

const ALLOWED: NonNullable<Bot["allowed"]> = [
  { kind: "command", command: "git status" },
  { kind: "file_change", path: "notes/plan.md" },
  { kind: "tool", tool: "WebSearch" },
];

const DAY = 24 * 60 * 60 * 1000;
const ALLOWED_AT = [NOW.getTime() - 8 * DAY, NOW.getTime() - 400 * DAY, null];

const TOOLS = [
  "Bash",
  "Read",
  "Write",
  "mcp__course__read_page",
  "mcp__course__submit_assignment",
  "mcp__mail__read_inbox",
  "mcp__mail__send",
];

/** The engine's own tools a bot can be asked about (`ASK_FIRST_TOOLS`). */
const OWN_TOOLS = [
  "message_bot",
  "start_task",
  "send_to_t3_thread",
  "start_t3_thread",
  "make_bot",
  "send_file",
  "schedule_check_in",
  "pause_routine",
  "resume_routine",
  "change_routine_schedule",
  "change_routine_message",
  "remove_routine",
];
/** What the engine's welcome says each program can be asked about (`ASKS_HELD`). */
const ASKED_ON = {
  claude: ["own", "connected", "shell", "web"],
  codex: ["own"],
  opencode: ["own"],
};
/** How well each of `askFirst` holds, as the engine says it once it has looked at the program. */
const statusOf = (agent: string, rules: Bot["rules"], askFirst: string[] = []) =>
  askStatuses(askFirst, rules, RULES_ENFORCED[agent] ?? [], (kind) =>
    (ASKS_HELD[agent] ?? []).includes(kind),
  );
const ROUTINES = OWN_TOOLS.slice(6).map((tool) => `mcp__clawtrate__${tool}`);
const HELD: NonNullable<Bot["rules"]> = {
  deny: ["mcp__course__submit_assignment", "mcp__clawtrate__make_bot"],
  status: {
    deny: { mcp__course__submit_assignment: "bypassable", mcp__clawtrate__make_bot: "bypassable" },
  },
};

/**
 * Otto on the engine, running on `agent`, with `rules` and `tools` as its shell gives them. The
 * fixture answers its folder's top level, and keeps each `setBotRules` it is sent, in
 * `window.rulesSent`, as the bot's rules from then on, and each `setBotAskFirst` the same way. With
 * `askFirst`, what it asks about first, its engine says what else it can be asked about.
 */
async function withRules(
  page: Page,
  theme: Theme,
  agent: "claude" | "codex" | "opencode" | "kiro",
  rules: Bot["rules"],
  tools: string[] | undefined,
  askFirst?: string[],
  more: Pick<Bot, "askStatus" | "asksWithout" | "canAsk" | "worksOn" | "needsSubscription"> = {},
  chat?: ReturnType<typeof transcriptOf>,
) {
  await openFixture(page, chat ? `${OPEN}&panel=closed&tab=details` : PANE, theme);
  await page.evaluate(
    ({ agent, rules, tools, askFirst, more, asked, chat }) => {
      type Command = {
        type: string;
        rules?: { deny: string[]; writeOnly?: string[] } | null;
        unask?: string[];
        add?: string[];
        remove?: string[];
      };
      const fixture = (
        window as unknown as {
          clawtrateFixture: Fixture & { invoke(command: Command): Promise<unknown> };
        }
      ).clawtrateFixture;
      const set = (rules: Bot["rules"]) =>
        fixture.setState((state) => ({
          ...state,
          bots: state.bots.map((each) => {
            if (each.id !== "otto") return each;
            const { rules: _, tools: __, ...rest } = each;
            return {
              ...rest,
              ...(rules === undefined ? {} : { rules }),
              ...(tools === undefined ? {} : { tools }),
            };
          }),
        }));
      const id = `${agent}:${agent}`;
      fixture.setState((state) => ({
        ...state,
        connection: {
          ...state.connection,
          engine: true,
          computer: "this Mac",
          ...(chat && { scopes: ["read", "operate", "manage", "owner"] }),
          ...(askFirst && { askFirst: asked }),
        },
        ...(chat && { transcripts: { ...state.transcripts, [chat.sessionKey]: chat } }),
        ...(askFirst && {
          t3Code: true,
          bots: state.bots.map((each) =>
            each.id === "otto" ? { ...each, askFirst, ...more } : each,
          ),
        }),
        accounts: {
          ...state.accounts,
          ...(chat && { readOn: state.discovery.tasksRead }),
          status: "ready",
          modelsStatus: "ready",
          error: null,
          accounts: [
            {
              id,
              provider: agent,
              label: "Default",
              type: null,
              status: "ok",
              expiresAt: null,
              kind: "subscription",
              made: null,
              keptBy: null,
              logoutSupported: false,
              title: "Your plan",
            },
          ],
          models: [
            {
              provider: agent,
              id: "default",
              name: "Default",
              available: true,
              levels: [],
              defaultLevel: null,
              supportsFast: false,
            },
          ],
          bindings: state.accounts.bindings
            .filter((each) => each.botId === "otto")
            .map((each) => ({
              ...each,
              primary: `${agent}/default@${id}`,
              provider: agent,
              model: "default",
              account: id,
              mode: "account" as const,
              fallbacks: null,
              suffixLost: false,
              accountMissing: false,
              effort: null,
              order: null,
              evidence: { ...each.evidence, status: "none" as const, lostAt: null },
              fallbacksUnwritten: false,
            })),
        },
      }));
      set(rules ?? undefined);
      const shown = window as unknown as { rulesSent: Command[]; looks: number };
      shown.rulesSent = [];
      shown.looks = 0;
      const invoke = fixture.invoke.bind(fixture);
      fixture.invoke = async (command) => {
        if (command.type === "refreshModels") shown.looks += 1;
        if (command.type === "listWorkspace") {
          const entry = (name: string, kind: "file" | "directory") => ({
            path: name,
            name,
            kind,
            size: kind === "file" ? 120 : null,
            updatedAt: null,
          });
          return {
            botId: "otto",
            path: "",
            entries: [
              entry("notes", "directory"),
              entry("habits.md", "file"),
              entry("plan.md", "file"),
            ],
            totalEntries: 3,
            offset: 0,
            nextOffset: 3,
            checkedAt: 0,
          };
        }
        const { add = [], remove = command.unask ?? [] } = command;
        if (command.type !== "setBotRules" && command.type !== "setBotAskFirst")
          return invoke(command);
        shown.rulesSent.push(command);
        if (askFirst)
          fixture.setState((state) => ({
            ...state,
            bots: state.bots.map((each) => {
              if (each.id !== "otto") return each;
              const left = (each.askFirst ?? []).filter((one) => !remove.includes(one));
              const added = Object.fromEntries(add.map((one) => [one, "bypassable"]));
              return {
                ...each,
                askFirst: [...left, ...add],
                askStatus: { ...each.askStatus, ...added },
              };
            }),
          }));
        if (command.type === "setBotAskFirst") return;
        const next = command.rules;
        set(
          next === null || next === undefined
            ? undefined
            : {
                ...next,
                status: {
                  deny: Object.fromEntries(next.deny.map((each) => [each, "bypassable"])),
                  ...(next.writeOnly === undefined ? {} : { writeOnly: "bypassable" }),
                },
              },
        );
      };
    },
    {
      agent,
      chat,
      rules: rules ?? null,
      tools,
      askFirst,
      more: {
        askStatus: statusOf(agent, rules, askFirst),
        canAsk: { connected: agent === "claude" },
        ...more,
      },
      asked: { tools: OWN_TOOLS, on: ASKED_ON },
    },
  );
  if (chat) {
    await page.getByRole("button", { name: "Show work panel" }).click();
    await page.getByRole("button", { name: "Bot settings" }).click();
  }
  const tab = page.getByTestId("bot-settings");
  await expect(tab).toBeVisible();
  return tab;
}

/** Chooses `title` in the menu of what a rule can be about, and gives the menu of which kind. */
async function pickRule(page: Page, title: string) {
  await page.getByTestId("bot-rule-pick").click();
  await page.getByRole("menuitemradio", { name: title, exact: true }).click();
  await expect(page.getByTestId("bot-rule-pick")).toHaveText(title);
  return page.getByTestId("bot-rule-kind");
}

async function openRules(page: Page) {
  const tab = page.getByTestId("bot-settings");
  await tab.locator('[data-bs="rules"]').click();
  await expect(tab.getByRole("heading", { name: "Rules", level: 3 })).toBeVisible();
  return tab;
}

function pastActions() {
  const now = NOW.getTime();
  let sequence = 0;
  const event = (kind: string, payload: Record<string, unknown>) => ({
    kind,
    payload,
    sequence: ++sequence,
    taskId: TASK,
    occurredAt: now - 600_000 + sequence * 1000,
    eventId: String(sequence),
    commandId: String(sequence),
  });
  const action = (engineTool: string) =>
    event("item.changed", {
      turnId: "run",
      itemId: String(sequence),
      kind: "tool_call",
      status: "completed",
      title: "Private tool details",
      engineTool,
    });
  const record: TaskRecord = {
    task: { id: TASK, botId: "otto" } as TaskRecord["task"],
    sequence: 0,
    messages: [],
    turns: [],
    items: [],
    requests: [],
    earlier: false,
    live: {},
  };
  const held = applyEvents(record, [
    event("message.sent", {
      messageId: "mine",
      role: "person",
      ordinal: 1,
      startsTurn: "run",
      directInstruction: true,
      text: "Pause the two nightly cleanups and move the disk report to Friday. Send me the updated schedule.",
    }),
    event("turn.began", { turnId: "run" }),
    action("pause_routine"),
    action("pause_routine"),
    action("change_routine_schedule"),
    action("send_file"),
    event("bot.message", {
      messageId: "reply",
      role: "bot",
      ordinal: 2,
      turnId: "run",
      status: "whole",
      text: "I paused both cleanups and moved the disk report to Friday at 9 AM. I sent you the updated schedule.",
    }),
    event("turn.ended", { turnId: "run", status: "finished" }),
  ]);
  return transcriptOf(TASK, held, now);
}

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`Rule preview at ${size.name}`, () => {
    test.use(contextFor(size, "dark"));
    test("#6369: previews the selected rule in Settings before Add", async ({ page }) => {
      const tab = await withRules(page, "dark", "claude", undefined, [], [], {}, pastActions());
      await openRules(page);
      const sent = () =>
        page.evaluate(() => (window as unknown as { rulesSent: unknown[] }).rulesSent);
      const preview = tab.getByRole("status");
      const kind = await pickRule(page, "Change routines");
      await expect(preview).toContainText("This rule would have blocked 3 of 4 actions.");
      await expect(preview).toBeInViewport({ ratio: 1 });
      await expect(preview).not.toContainText("Private");
      await kind.click();
      await page.getByRole("menuitemradio", { name: "Ask first" }).click();
      await expect(preview).toHaveCount(0);
      await pickRule(page, "Send you a file");
      await expect(preview).toContainText("1 of 4 actions");
      const follow = (behind: boolean) =>
        page.evaluate(
          ({ key, behind }) => {
            const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
            clawtrateFixture.setState((state) => {
              const { behind: _, ...chat } = state.transcripts[key]!;
              return {
                ...state,
                transcripts: {
                  ...state.transcripts,
                  [key]: behind ? { ...chat, behind: true } : chat,
                },
              };
            });
          },
          { key: TASK, behind },
        );
      await follow(true);
      await expect(preview).toHaveText("Can't check past actions in this chat right now.");
      await follow(false);
      await expect(preview).toContainText("1 of 4 actions");
      expect(await sent()).toEqual([]);
      await tab.getByRole("button", { name: "Add", exact: true }).click();
      await expect(preview).toHaveCount(0);
      expect(await sent()).toEqual([
        expect.objectContaining({ botId: "otto", rules: { deny: ["mcp__clawtrate__send_file"] } }),
      ]);
    });
  });
  for (const theme of THEMES) {
    test.describe(`A bot's rules at ${size.name}, ${theme}`, () => {
      test.use(contextFor(size, theme));

      test("#3548: a study bot's rules all read Enforced, beside its tool servers and its files", async ({
        page,
      }) => {
        const settings = await withRules(page, theme, "claude", STUDY, TOOLS);
        const row = settings.locator('[data-bs="rules"]');
        await expect(row).toContainText("4 rules, enforced");
        const tab = await openRules(page);
        const rules = tab.getByTestId("bot-rules");
        await expect(rules.locator("li > .b-row-main > span:first-child")).toHaveText([
          "Can't use mail to send",
          "Can't use course to submit assignment",
          "Can't run programs on this computer",
          "Only these files",
        ]);
        await expect(rules.locator(".settings-card-state")).toHaveText(Array(4).fill("Enforced"));
        // Guidance and rules are kept apart: the bot's instructions only ask.
        await expect(
          tab.getByText("Instructions only ask. Each rule says how well it holds."),
        ).toBeVisible();
        await expect(tab.getByRole("checkbox", { name: "habits.md" })).toBeChecked();
        await expect(tab.getByRole("checkbox", { name: "plan.md" })).not.toBeChecked();
        await picture(page, `bot-rules-enforced-${theme}-${size.name}.png`);
      });

      test("#3548: a blocked call is one row in the chat, in plain words", async ({ page }) => {
        await blockedLine(page, theme, {
          kind: "blocked",
          what: "using mail's send",
          rule: "no mcp__mail__send",
        });
        const line = page.getByTestId("engine-line");
        await expect(line).toHaveText("Blocked: using mail's send. Rule: Can't use mail to send.");
        await expect(line).toBeInViewport();
        await picture(page, `engine-blocked-${theme}-${size.name}.png`);
      });
    });
  }

  test.describe(`A bot's rules at ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("#5080: what a bot works without while it asks first stands under Ask before changes, until that is off", async ({
      page,
    }) => {
      const asksWithout =
        "While this is on, helper agents and your own agents, tools and plugins stay off.";
      await withRules(page, "dark", "opencode", undefined, undefined, [], { asksWithout });
      const show = (asks: boolean) =>
        page.evaluate((asks) => {
          const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
          clawtrateFixture.setState((state: ClawtrateState) => ({
            ...state,
            bots: state.bots.map((each) => {
              if (each.id !== "otto") return each;
              const { asksWithout: _, ...rest } = each;
              return asks
                ? { ...each, permissions: "ask" as const }
                : { ...rest, permissions: "full" as const };
            }),
          }));
        }, asks);
      const line = page.getByTestId("bot-ask-first-line");
      const does =
        "Otto asks before it changes anything or runs a command. A change here applies from the next run.";
      await show(true);
      const stop = "To end a run, open its chat and press Stop.";
      await expect(line).toHaveText(`${does} ${asksWithout} ${stop}`);
      await line.scrollIntoViewIfNeeded();
      await picture(page, `bot-asking-next-run-dark-${size.name}.png`);
      await show(false);
      await expect(line).toHaveText(
        `Otto can change or delete files and run commands without checking with you. A change here applies from the next run. ${stop}`,
      );
    });

    test("#3548: on Codex a rule it can't hold says so, and a bypassable one's \"i\" says how to make it hold", async ({
      page,
    }) => {
      await withRules(page, "dark", "codex", ON_CODEX, ["mcp__mail"]);
      const tab = await openRules(page);
      const rules = tab.getByTestId("bot-rules");
      await expect(rules.locator(".settings-card-state")).toHaveText([
        "Not enforced on Codex",
        "Bypassable",
      ]);
      // Why is behind each one's "i", not always on screen.
      const why = rules.getByRole("note", { includeHidden: true });
      await expect(why).toHaveCount(2);
      for (const each of await why.all()) await expect(each).toBeHidden();
      await rules
        .getByRole("button", { name: "About Can't run programs on this computer: Bypassable" })
        .click();
      await expect(rules.getByText("Otto won't run while this rule is set.")).toBeHidden();
      await expect(
        rules.getByText("Codex can't limit which files Otto changes, so this can be got around."),
      ).toBeVisible();
      await picture(page, `bot-rules-codex-dark-${size.name}.png`);
    });

    test("#3705: what the bot does without asking lists under its rules in plain words, each with Remove", async ({
      page,
    }) => {
      await withRules(page, "dark", "claude", STUDY, TOOLS);
      await page.evaluate(
        ({ allowed, allowedAt }) => {
          type Command = { type: string; action?: unknown };
          const fixture = (
            window as unknown as {
              clawtrateFixture: Fixture & { invoke(command: Command): Promise<unknown> };
            }
          ).clawtrateFixture;
          fixture.setState((state) => ({
            ...state,
            bots: state.bots.map((each) =>
              each.id === "otto" ? { ...each, allowed, allowedAt } : each,
            ),
          }));
          const shown = window as unknown as { removed: unknown[] };
          shown.removed = [];
          const invoke = fixture.invoke.bind(fixture);
          fixture.invoke = async (command) => {
            if (command.type !== "removeAllowedAction") return invoke(command);
            shown.removed.push(command.action);
          };
        },
        { allowed: ALLOWED, allowedAt: ALLOWED_AT },
      );
      const tab = await openRules(page);
      const allowed = tab.getByTestId("bot-allowed");
      await expect(
        tab.getByText("Answered with Always allow. Each permission can be removed separately."),
      ).toBeVisible();
      await expect(allowed.locator("li > .b-row-main > span")).toHaveText([
        "Run a command",
        "Change plan.md",
        "Search the web",
      ]);
      await expect(allowed.locator(".b-allowed-call")).toHaveText([
        "git status",
        "notes/plan.md",
        "Every search.",
      ]);
      await expect(allowed.locator(".b-allowed-at")).toHaveText([
        "Blocked by a rule",
        "Blocked by a rule",
        "Earlier",
      ]);
      await picture(page, `bot-rules-allowed-dark-${size.name}.png`);
      await allowed.getByRole("button", { name: "Remove Change plan.md: notes/plan.md" }).click();
      await expect
        .poll(() => page.evaluate(() => (window as unknown as { removed: unknown[] }).removed))
        .toEqual([ALLOWED[1]]);
    });

    test("#3548: a bot with no rules acts as it does today, and learns its tool servers at its next run", async ({
      page,
    }) => {
      const settings = await withRules(page, "dark", "claude", undefined, undefined);
      await expect(settings.locator('[data-bs="rules"]')).toContainText("None");
      const tab = await openRules(page);
      await expect(tab.getByTestId("bot-rules")).toHaveCount(0);
      await expect(
        tab.getByText("Otto's tool servers show here after its next run."),
      ).toBeVisible();
      await tab.getByRole("button", { name: "Rule to add: Choose…" }).click();
      const choices = page.getByRole("menu", { name: "Rule to add" }).getByRole("menuitemradio");
      await expect(choices).toHaveCount(2);
      for (const [n, [title, line]] of (
        [
          ["Can't run programs on this computer", "Blocks commands and scripts."],
          [
            "Can't browse the web",
            "Blocks web searches, opening pages and its other tools that go online.",
          ],
        ] as const
      ).entries()) {
        await expect(choices.nth(n)).toHaveAccessibleName(title);
        await expect(choices.nth(n)).toHaveAccessibleDescription(line);
      }
      await page.keyboard.press("Escape");
      await picture(page, `bot-rules-none-dark-${size.name}.png`);
    });

    test("#7070: a folder that can't be read says why, and Only these files waits for something to choose", async ({
      page,
    }) => {
      await withRules(page, "dark", "claude", undefined, undefined);
      await page.evaluate((reason) => {
        const { clawtrateFixture: fixture } = window as unknown as {
          clawtrateFixture: { invoke(command: { type: string }): Promise<unknown> };
        };
        const invoke = fixture.invoke.bind(fixture);
        let away = true;
        fixture.invoke = async (command) => {
          if (command.type !== "listWorkspace" || !away) return invoke(command);
          away = false;
          throw new Error(reason);
        };
      }, NOT_CONNECTED);
      const tab = await openRules(page);
      const use = tab.getByRole("button", { name: "Use Only these files" });
      await expect(
        tab.getByText(
          `Couldn't read Otto's folder, so there is nothing to choose from. ${ENGINE_AWAY}`,
          { exact: true },
        ),
      ).toBeVisible();
      await expect(use).toBeDisabled();
      await picture(page, `bot-rules-unread-dark-${size.name}.png`);
      await tab.getByRole("button", { name: "Try again" }).click();
      await expect(tab.getByRole("checkbox", { name: "habits.md" })).toBeVisible();
      await expect(tab.getByText(/^Couldn't read Otto's folder/)).toHaveCount(0);
      await expect(use).toBeEnabled();
    });
  });
}

test.describe("Changing a bot's rules", () => {
  test.use(
    contextFor(
      SIZES.find(({ name }) => name === "1440")!,
      "dark",
    ),
  );

  for (const [who, more, looks] of [
    ["whose program here needs an update has it looked at once", { connected: "needs-update" }, 1],
    ["whose program can be asked has nothing looked at", { connected: true }, 0],
    ["on another computer has nothing looked at here", { connected: "needs-update", far: true }, 0],
  ] as const)
    test(`#4320: opening the Rules page of a bot ${who}`, async ({ page }) => {
      const { connected } = more;
      await withRules(page, "dark", "claude", undefined, TOOLS, ["mcp__clawtrate__message_bot"], {
        canAsk: { connected },
        ...("far" in more && { worksOn: "far" }),
      });
      const looked = () => page.evaluate(() => (window as unknown as { looks: number }).looks);
      expect(await looked()).toBe(0);
      const tab = await openRules(page);
      await expect.poll(looked).toBe(looks);
      // Another change on the page isn't another opening.
      await pickRule(page, "Use mail to send");
      await tab.getByRole("button", { name: "Add", exact: true }).click();
      await expect(tab.getByTestId("bot-rules")).toBeVisible();
      expect(await looked()).toBe(looks);
    });

  for (const [agent, program] of [
    ["opencode", "OpenCode"],
    ["kiro", "Kiro"],
  ] as const)
    test(`#4320: a bot on ${program} is shown only what its program can be held to, and files already set can be taken off`, async ({
      page,
    }) => {
      const list = ["mcp__clawtrate__message_bot"];
      const none = OWN_TOOLS.filter((tool) => agent === "kiro" || tool.includes("_t3_"));
      const canAsk = { without: none, connected: false } as const;
      const more = { canAsk: { ...canAsk, without: [...none] } };
      await withRules(page, "dark", agent, undefined, undefined, list, more);
      const tab = await openRules(page);
      const stops = tab.getByText(`${program} can't ask before this. Otto won't run until you`);
      await expect(stops).toHaveCount(agent === "kiro" ? 1 : 0);
      const pick = tab.getByTestId("bot-rule-pick");
      if (agent === "kiro") await expect(pick).toBeDisabled();
      else await expect(pick).toBeEnabled();
      const files = tab.getByRole("heading", { name: "Only these files" });
      await expect(files).toHaveCount(0);
      await expect(tab.getByRole("button", { name: "Use Only these files" })).toHaveCount(0);
      await expect(tab.getByText("tool servers show here")).toHaveCount(0);
      await page.evaluate(() => {
        const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
        const rules = { deny: [], writeOnly: ["habits.md"] };
        const status = { deny: {}, writeOnly: "not-enforced" };
        clawtrateFixture.setState((state: ClawtrateState) => ({
          ...state,
          bots: state.bots.map((each) =>
            each.id === "otto" ? { ...each, rules: { ...rules, status } } : each,
          ),
        }));
      });
      await expect(files).toBeVisible();
      await tab.getByRole("button", { name: "Allow any file" }).click();
      await expect(files).toHaveCount(0);
    });

  test("#3548: adding, removing and choosing files sends the bot's rules whole", async ({
    page,
  }) => {
    await withRules(page, "dark", "claude", undefined, TOOLS);
    const tab = await openRules(page);
    const sent = () =>
      page.evaluate(() => (window as unknown as { rulesSent: { rules: unknown }[] }).rulesSent);
    await pickRule(page, "Can't use mail to send");
    await tab.getByRole("button", { name: "Add", exact: true }).click();
    await expect
      .poll(sent)
      .toEqual([expect.objectContaining({ rules: { deny: ["mcp__mail__send"] } })]);
    // The new rule can be got around until the files are limited and the shell is off.
    await expect(
      tab.getByTestId("bot-rules").getByRole("note", { includeHidden: true }),
    ).toHaveText("Holds once Otto has Only these files and can't run programs.");
    await tab.getByRole("checkbox", { name: "habits.md" }).check();
    await tab.getByRole("button", { name: "Use Only these files" }).click();
    await expect
      .poll(async () => (await sent()).at(-1))
      .toEqual(
        expect.objectContaining({ rules: { deny: ["mcp__mail__send"], writeOnly: ["habits.md"] } }),
      );
    await tab.getByRole("button", { name: "Remove Can't use mail to send" }).click();
    await expect
      .poll(async () => (await sent()).at(-1))
      .toEqual(expect.objectContaining({ rules: { deny: [], writeOnly: ["habits.md"] } }));
    await tab.getByRole("button", { name: "Allow any file" }).click();
    await expect
      .poll(async () => (await sent()).at(-1))
      .toEqual(expect.objectContaining({ rules: null }));
    await expect(tab.getByTestId("bot-rules")).toHaveCount(0);
  });
});

/** The line after the task's last message, as the engine client folds a blocked call. */
async function blockedLine(page: Page, theme: Theme, line: EngineLine) {
  await openFixture(page, OPEN, theme);
  await page.evaluate(
    ({ task, line }) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state: ClawtrateState) => {
        const transcript = state.transcripts[task]!;
        const at = (transcript.items.at(-1)?.timestamp ?? 0) + 60_000;
        const item = {
          id: "blocked",
          role: "system" as const,
          timestamp: at,
          blocks: [],
          model: null,
          messageId: "blocked",
          engineLine: line,
        };
        return {
          ...state,
          connection: { ...state.connection, engine: true, computer: "this Mac" },
          transcripts: {
            ...state.transcripts,
            [task]: { ...transcript, items: [...transcript.items, item] },
          },
        };
      });
    },
    { task: TASK, line },
  );
}

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`Tools a bot asks about first, at ${size.name}`, () => {
    // Tall enough to show the whole page at once.
    test.use(contextFor({ ...size, height: 1240 }, "dark"));

    test("#4320: on Claude Code a connected tool can be turned off or asked about first", async ({
      page,
    }) => {
      const settings = await withRules(page, "dark", "claude", HELD, TOOLS, [
        "mcp__mail__send",
        "mcp__clawtrate__message_bot",
        ...ROUTINES,
      ]);
      await expect(settings.getByTestId("bot-rules-summary")).toHaveText(
        "2 rules, bypassable · 3 ask first",
      );
      const tab = await openRules(page);
      const title = "li > .b-row-main > span:first-child";
      await expect(tab.getByTestId("bot-rules").locator(title)).toHaveText([
        "Can't use course to submit assignment",
        "Can't make a bot",
      ]);
      await expect(tab.getByTestId("bot-ask-first-tools").locator(title)).toHaveText([
        "Use mail to send",
        "Message another bot",
        "Change routines",
      ]);
      // The "i" is beside the heading, not in its name.
      await expect(tab.getByRole("heading", { name: "Ask first", exact: true })).toBeVisible();
      await expect(tab.getByRole("button", { name: "About Ask first" })).toBeVisible();
      // The engine's own tools by the same measure as a rule.
      await expect(
        tab.getByTestId("bot-ask-first-tools").locator(".settings-card-state"),
      ).toHaveText(Array(3).fill("Bypassable"));
      const kind = await pickRule(page, "Use mail to read inbox");
      await expect(kind).toHaveText("Can't use");
      await kind.click();
      await expect(page.getByRole("menu").getByRole("menuitemradio")).toHaveCount(2);
      await picture(page, `bot-ask-first-claude-dark-${size.name}.png`);
      await page.getByRole("menuitemradio", { name: "Ask first" }).click();
      await expect(kind).toHaveText("Ask first");
    });

    test("#5080: on Claude Code running programs and browsing the web can be asked about first, and a command allowed for good says it asks anyway", async ({
      page,
    }) => {
      await withRules(page, "dark", "claude", undefined, TOOLS, ["shell"]);
      await page.evaluate((allowed) => {
        const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
        clawtrateFixture.setState((state: ClawtrateState) => ({
          ...state,
          bots: state.bots.map((each) => (each.id === "otto" ? { ...each, allowed } : each)),
        }));
      }, ALLOWED);
      const tab = await openRules(page);
      await expect(
        tab.getByTestId("bot-ask-first-tools").locator("li > .b-row-main > span:first-child"),
      ).toHaveText(["Run programs on this computer"]);
      await expect(
        tab.getByTestId("bot-ask-first-tools").getByText("Holds once Otto has Only these files."),
      ).toBeVisible();
      await expect(
        tab.getByText(
          "While Run programs on this computer is on Ask first, Otto asks before the commands here too. Remove that rule and they're allowed again.",
        ),
      ).toBeVisible();
      const kind = await pickRule(page, "Browse the web");
      await kind.click();
      await expect(page.getByRole("menu").getByRole("menuitemradio")).toHaveCount(2);
      await picture(page, `bot-ask-first-shell-dark-${size.name}.png`);
      await page.getByRole("menuitemradio", { name: "Ask first" }).click();
      await page.getByRole("button", { name: "Add", exact: true }).click();
      await expect
        .poll(() => page.evaluate(() => (window as unknown as { rulesSent: unknown[] }).rulesSent))
        .toEqual([expect.objectContaining({ type: "setBotAskFirst", add: ["web"] })]);
    });

    test("#4320: each tool a bot asks about first says how well that holds: Enforced, or Not known yet while its engine can't tell", async ({
      page,
    }) => {
      const list = ["shell", "web", "mcp__mail__send", "mcp__clawtrate__message_bot"];
      const files = { deny: [], writeOnly: ["habits.md"] };
      const rules = { ...files, status: { deny: {}, writeOnly: "bypassable" } };
      await withRules(page, "dark", "claude", rules, TOOLS, list);
      const tab = await openRules(page);
      const states = tab.getByTestId("bot-ask-first-tools").locator(".settings-card-state");
      await expect(states).toHaveText(Array(4).fill("Enforced"));
      for (const status of ["unknown", null]) {
        await page.evaluate((status) => {
          const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
          clawtrateFixture.setState((state: ClawtrateState) => ({
            ...state,
            bots: state.bots.map((each) => {
              if (each.id !== "otto") return each;
              const { askStatus: _, ...rest } = each;
              if (status === null) return rest;
              const said = each.askFirst!.map((tool) => [tool, status]);
              return { ...rest, askStatus: Object.fromEntries(said) };
            }),
          }));
        }, status);
        await expect(states).toHaveText(Array(4).fill("Not known yet"));
        await expect(tab.getByTestId("bot-ask-first-tools").getByText("Holds once")).toHaveCount(0);
      }
    });

    test("#5080: on Codex running programs can only be turned off, and the page points to Ask before changes", async ({
      page,
    }) => {
      await withRules(page, "dark", "codex", undefined, TOOLS, []);
      await openRules(page);
      const kind = await pickRule(page, "Run programs on this computer");
      await expect(
        page.getByText(
          "Codex can't ask before running programs. With Ask before changes on, it asks before a command that changes something.",
        ),
      ).toBeVisible();
      await kind.click();
      await expect(page.getByRole("menuitemradio")).toHaveCount(1);
    });

    test("#4320: on Codex a connected tool can only be turned off, and the page says so", async ({
      page,
    }) => {
      const rules = { ...HELD, deny: ["mcp__clawtrate__make_bot"] };
      await withRules(page, "dark", "codex", rules, TOOLS, [
        "mcp__course__read_page",
        "mcp__clawtrate__message_bot",
        "mcp__clawtrate__start_t3_thread",
        ...ROUTINES,
      ]);
      const tab = await openRules(page);
      await expect(
        tab
          .getByTestId("bot-ask-first-tools")
          .getByText("Codex can't ask before this. Otto won't run until you remove it."),
      ).toHaveCount(1);
      await tab.getByTestId("bot-rule-pick").click();
      const names = await page
        .getByRole("menuitemradio")
        .evaluateAll((rows) => rows.map((row) => row.getAttribute("aria-label")));
      expect(names).toEqual([
        "Run programs on this computer",
        "Browse the web",
        "Start a task",
        "Send you a file",
        "Send to a T3 Code thread",
        "Use course",
        "Use mail",
        "Use course to submit assignment",
        "Use mail to read inbox",
        "Use mail to send",
      ]);
      await page.keyboard.press("Escape");
      const kind = await pickRule(page, "Use mail to send");
      await expect(
        tab.getByText(
          "Codex can't ask before each use of a connected tool. You can turn the tool off instead.",
        ),
      ).toBeVisible();
      await picture(page, `bot-ask-first-codex-dark-${size.name}.png`);
      await kind.click();
      await expect(page.getByRole("menuitemradio")).toHaveCount(1);
    });

    test("#4320: what a rule can be about is one menu, each long name whole over its own line, and works from the keyboard", async ({
      page,
    }) => {
      const long = "mcp__garden_planner__find_the_best_watering_time_for_every_bed_this_week";
      await withRules(page, "dark", "claude", HELD, [...TOOLS, long], ["mcp__mail__send"]);
      const tab = await openRules(page);
      const pick = tab.getByTestId("bot-rule-pick");
      await pick.focus();
      await page.keyboard.press("ArrowDown");
      const menu = page.getByRole("menu", { name: "Rule to add" });
      await expect(menu).toBeVisible();
      await picture(page, `bot-ask-first-pick-dark-${size.name}.png`);
      const row = menu.getByRole("menuitemradio", { name: /^Use garden_planner to find/ });
      await row.scrollIntoViewIfNeeded();
      const [wide, inside] = [await row.boundingBox(), await menu.boundingBox()];
      expect(wide!.x + wide!.width).toBeLessThanOrEqual(inside!.x + inside!.width);
      expect(await row.evaluate((each) => each.scrollWidth - each.clientWidth)).toBe(0);
      await page.keyboard.press("End");
      await page.keyboard.press("Enter");
      await expect(menu).toBeHidden();
      await expect(pick).toBeFocused();
      await expect(tab.getByTestId("bot-rule-kind")).toBeVisible();
    });

    test("#4320: a tool goes on one list at a time, and what is sent takes it off the other", async ({
      page,
    }) => {
      const list = ["mcp__mail__send", "mcp__clawtrate__message_bot"];
      const shell = { deny: ["shell"], status: { deny: { shell: "enforced" } } };
      await withRules(page, "dark", "claude", shell, TOOLS, list);
      const tab = await openRules(page);
      const sent = () =>
        page.evaluate(() => (window as unknown as { rulesSent: unknown[] }).rulesSent.at(-1));
      // Nothing it can do another way, so the "i" says only who answers.
      await expect(tab.locator("#rule-ask-around")).toHaveText(
        "Hooks you set up in Claude Code don't run for Otto while it asks first, so only you can answer.",
      );
      const kind = await pickRule(page, "Change routines");
      await kind.click();
      await page.getByRole("menuitemradio", { name: "Ask first" }).click();
      await tab.getByRole("button", { name: "Add", exact: true }).click();
      await expect.poll(sent).toMatchObject({ type: "setBotAskFirst", add: ROUTINES, remove: [] });
      await tab.getByRole("button", { name: "Remove Ask first: Change routines" }).click();
      await expect.poll(sent).toMatchObject({ type: "setBotAskFirst", add: [], remove: ROUTINES });
      await pickRule(page, "Use mail");
      await tab.getByRole("button", { name: "Add", exact: true }).click();
      await expect.poll(sent).toMatchObject({
        type: "setBotRules",
        rules: { deny: ["shell", "mcp__mail"] },
        unask: ["mcp__mail__send"],
      });
      const title = "li > .b-row-main > span:first-child";
      await expect(tab.getByTestId("bot-ask-first-tools").locator(title)).toHaveText([
        "Message another bot",
      ]);
    });

    test("#4320: before a bot moves to Codex, the page says which tool it can't ask before", async ({
      page,
    }) => {
      const list = ["mcp__mail__send", "mcp__clawtrate__message_bot"];
      const tab = await withRules(page, "dark", "claude", undefined, TOOLS, list);
      await page.evaluate(() => {
        const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
        clawtrateFixture.setState((state: ClawtrateState) => {
          const [account] = state.accounts.accounts;
          const [model] = state.accounts.models;
          const codex = { ...account!, id: "codex:codex", provider: "codex" };
          return {
            ...state,
            accounts: {
              ...state.accounts,
              accounts: [account!, codex],
              models: [model!, { ...model!, provider: "codex" }],
            },
          };
        });
      });
      await tab.locator('[data-bs="subscription"]').click();
      const sheet = page.getByRole("dialog", { name: "Otto runs on" });
      const stops =
        "Codex can't ask before mail's send. Otto won't run until you change that in Rules.";
      await expect(
        sheet.getByRole("radiogroup", { name: /^Codex/ }).getByText(stops),
      ).toBeVisible();
      // Heard with the choice, before it is pressed.
      await expect(sheet.getByRole("radio", { name: "Codex" })).toHaveAccessibleDescription(stops);
      await expect(sheet.getByRole("radio", { name: "Claude Code" })).toHaveAccessibleDescription(
        "",
      );
      await picture(page, `bot-ask-first-move-dark-${size.name}.png`);
    });

    test("#4320: with no subscription chosen for a bot, the page says which tool the program it was on can't ask before", async ({
      page,
    }) => {
      const list = ["mcp__mail__send"];
      const more = { needsSubscription: true } as const;
      const tab = await withRules(page, "dark", "codex", undefined, TOOLS, list, more);
      await tab.locator('[data-bs="subscription"]').click();
      const codex = page
        .getByRole("dialog", { name: "Otto runs on" })
        .getByRole("radio", { name: "Codex" });
      await expect(codex).not.toBeChecked();
      await expect(codex).toHaveAccessibleDescription(
        "Codex can't ask before mail's send. Otto won't run until you change that in Rules.",
      );
    });

    test("#4320: a card asked for by the list says so", async ({ page }) => {
      await openFixture(page, OPEN, "dark");
      await onEngine(page);
      const card = approvalCard(
        {
          id: "send-1",
          taskId: TASK,
          turnId: "turn-1",
          kind: "approval",
          prompt: "Hello Wren, the notes are ready.",
          options: [
            { id: "allow_once", label: "Allow" },
            { id: "decline", label: "Decline" },
          ],
          status: "open",
          answer: null,
          createdAt: NOW.getTime() - 50_000,
          itemId: "send-1",
          action: { kind: "tool", tool: "mcp__mail__send" },
          ruleAsked: true,
        },
        "otto",
      );
      await page.evaluate(
        ({ task, card }) => {
          const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
          clawtrateFixture.setState((state: ClawtrateState) => ({
            ...state,
            connection: { ...state.connection, canApprove: true },
            transcripts: {
              ...state.transcripts,
              [task]: { ...state.transcripts[task]!, approvals: [card] },
            },
          }));
        },
        { task: TASK, card },
      );
      const shown = page.getByTestId("transcript").getByTestId("approval-card");
      await expect(shown.getByText("Otto asks before each use of this.")).toBeVisible();
      await expect(shown.getByRole("button", { name: "Always allow" })).toHaveCount(0);
      await picture(shown, `ask-first-card-dark-${size.name}.png`);
    });
  });
}

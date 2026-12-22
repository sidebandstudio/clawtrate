// A bot's rules on the engine, against approved records: the Rules row in the Permissions group,
// the Rules page for a study bot whose rules all hold, the same rules on Codex where some can't be
// held, a bot with none yet, and the chat's one row for a call a rule blocked. The rules, statuses
// and tools are made up, as the engine's shell gives them (packages/engine/src/bots/record.ts).
import { test, type Page } from "@playwright/test";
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
import { OPEN, TASK, type Fixture } from "./link-chips-helpers.ts";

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

/**
 * Otto on the engine, running on `agent`, with `rules` and `tools` as its shell gives them. The
 * fixture answers its folder's top level, and keeps each `setBotRules` it is sent, in
 * `window.rulesSent`, as the bot's rules from then on.
 */
async function withRules(
  page: Page,
  theme: Theme,
  agent: "claude" | "codex",
  rules: Bot["rules"],
  tools: string[] | undefined,
) {
  await openFixture(page, PANE, theme);
  await page.evaluate(
    ({ agent, rules, tools }) => {
      type Command = { type: string; rules?: { deny: string[]; writeOnly?: string[] } | null };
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
        connection: { ...state.connection, engine: true, computer: "this Mac" },
        accounts: {
          ...state.accounts,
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
      const shown = window as unknown as { rulesSent: Command[] };
      shown.rulesSent = [];
      const invoke = fixture.invoke.bind(fixture);
      fixture.invoke = async (command) => {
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
        if (command.type !== "setBotRules") return invoke(command);
        shown.rulesSent.push(command);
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
    { agent, rules: rules ?? null, tools },
  );
  const tab = page.getByTestId("bot-settings");
  await expect(tab).toBeVisible();
  return tab;
}

async function openRules(page: Page) {
  const tab = page.getByTestId("bot-settings");
  await tab.locator('[data-bs="rules"]').click();
  await expect(tab.getByRole("heading", { name: "Rules", level: 3 })).toBeVisible();
  return tab;
}

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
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
        await expect(tab.getByText("Instructions only ask. Rules are enforced.")).toBeVisible();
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
        tab.getByText("You answered Always allow for these. Remove one and Otto asks again."),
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
        "Nov 8",
        "Oct 12, 2025",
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
      await expect(tab.getByRole("combobox", { name: "Rule to add" }).locator("option")).toHaveText(
        [
          "Choose…",
          "Can't run programs on this computer — Blocks commands and scripts.",
          "Can't browse the web — Blocks web searches, opening pages and its other tools that go online.",
        ],
      );
      await picture(page, `bot-rules-none-dark-${size.name}.png`);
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

  test("#3548: adding, removing and choosing files sends the bot's rules whole", async ({
    page,
  }) => {
    await withRules(page, "dark", "claude", undefined, TOOLS);
    const tab = await openRules(page);
    const sent = () =>
      page.evaluate(() => (window as unknown as { rulesSent: { rules: unknown }[] }).rulesSent);
    const pick = tab.getByRole("combobox", { name: "Rule to add" });
    await pick.selectOption({ label: "Can't use mail to send — Blocks mail's send tool." });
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

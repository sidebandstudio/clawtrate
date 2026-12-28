// The first chat with a bot just made, against approved records, at 1440 and at phone width: what
// the bot does by itself and when it asks, with Ask before changes on and off, and beside that
// switch what the bot goes without. The bot's record is made up, as the engine's client folds it.
import { test, type Page } from "@playwright/test";
import type { ClawtrateState, EngineAgent, GatewayAccount } from "../packages/core/src/index.ts";
import { contextFor, expect, openFixture, OTTO_DISK, picture, SIZES } from "./fixture.ts";

const WITHOUT =
  "While Otto asks before changes, it can't hand parts of its work to helper agents on OpenCode.";
const OPENCODE: EngineAgent = {
  agent: "opencode",
  state: "ready",
  canInstall: true,
  canSignIn: true,
  canAskFirst: true,
  installCommand: null,
  installing: false,
  installUnfinished: false,
  signingIn: false,
  lastSignIn: null,
};

const PLAN = {
  id: "opencode:opencode",
  provider: "opencode",
  label: "Default",
  type: null,
  status: "ok",
  expiresAt: null,
  kind: "subscription",
  made: null,
  keptBy: null,
  logoutSupported: false,
  title: "OpenCode",
} satisfies GatewayAccount;

/** Otto on OpenCode as it is just made: its main chat open with nothing in it, and no other task. */
async function firstChat(page: Page, permissions: "ask" | "full") {
  await openFixture(page, `scene=main&${OTTO_DISK}&access=admin&panel=closed`);
  await page.evaluate(
    ({ permissions, without, agent, plan }) => {
      const { clawtrateFixture } = window as unknown as {
        clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
      };
      const key = "agent:otto:disk-space";
      clawtrateFixture.setState((state) => ({
        ...state,
        connection: { ...state.connection, engine: true, computer: "this Mac" },
        engineAgents: [agent],
        bots: state.bots.map((each) =>
          each.id === "otto"
            ? { ...each, permissions, ...(permissions === "ask" && { asksWithout: without }) }
            : each,
        ),
        tasksByBot: {
          ...state.tasksByBot,
          otto: state.tasksByBot
            .otto!.filter((task) => task.key === key)
            .map((task) => ({ ...task, title: "Main", preview: "", isMain: true })),
        },
        transcripts: { ...state.transcripts, [key]: { ...state.transcripts[key]!, items: [] } },
        accounts: {
          ...state.accounts,
          status: "ready",
          modelsStatus: "ready",
          error: null,
          defaultModel: null,
          accounts: [plan],
          models: [
            {
              provider: plan.provider,
              id: "default",
              name: "OpenCode picks",
              available: true,
              levels: [],
              defaultLevel: null,
              supportsFast: false,
            },
          ],
          bindings: state.accounts.bindings.map((each) =>
            each.botId === "otto"
              ? {
                  ...each,
                  primary: `opencode/default@${plan.id}`,
                  provider: plan.provider,
                  model: "default",
                  account: plan.id,
                  mode: "account" as const,
                  fallbacks: null,
                  suffixLost: false,
                  accountMissing: false,
                  effort: null,
                  order: null,
                  evidence: { ...each.evidence, status: "none" as const, lostAt: null },
                  fallbacksUnwritten: false,
                }
              : each,
          ),
        },
      }));
    },
    { permissions, without: WITHOUT, agent: OPENCODE, plan: PLAN },
  );
}

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone"))
  test.describe(`The first chat at ${size.name}`, () => {
    test.use(contextFor(size));

    test("#6641: a bot that asks first says what it does by itself, and only its settings say what it goes without", async ({
      page,
    }) => {
      await firstChat(page, "ask");
      const does = page.getByTestId("does-by-itself");
      await expect(does).toHaveText(
        "Otto can answer by itself and read most files on the computer it runs on. " +
          "It asks before it changes files or runs a command.",
      );
      await expect(does).toBeInViewport({ ratio: 1 });
      await expect(page.getByText("helper")).toHaveCount(0);
      await picture(page, `first-chat-asks-dark-${size.name}.png`);

      await page.keyboard.press("ControlOrMeta+\\");
      await page.getByRole("button", { name: "Bot settings" }).click();
      const line = page.getByTestId("bot-ask-first-line");
      await line.scrollIntoViewIfNeeded();
      await expect(line).toContainText(WITHOUT);
      await picture(page, `first-chat-asks-settings-dark-${size.name}.png`);
    });

    test("#6641: a bot that works without asking says so, and what still needs a yes", async ({
      page,
    }) => {
      await firstChat(page, "full");
      const does = page.getByTestId("does-by-itself");
      await expect(does).toHaveText(
        "Otto can read and change files and run commands without asking. " +
          "Some things, such as deleting a bot, still need a yes.",
      );
      await expect(does).toBeInViewport({ ratio: 1 });
      await picture(page, `first-chat-full-dark-${size.name}.png`);
    });
  });

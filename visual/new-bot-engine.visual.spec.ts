// New bot and first-bot setup on the engine against approved baselines, dark, at 1440 and at
// phone width (the Runs on step in light too): each account in its own words beside its agent's
// logo, the one model as words, an account that can't answer saying why, and none of the
// gateway's lines or choices. The fixture's state is made the
// engine's as its client folds it (packages/engine-client/src/fold/accounts.ts); the accounts are
// made up.
import { test, type Page } from "@playwright/test";
import type { ClawtrateState, GatewayAccount } from "../packages/core/src/index.ts";
import {
  contextFor,
  expect,
  openFixture,
  OTTO_DISK,
  settle,
  SIZES,
  type Theme,
} from "./fixture.ts";

const newBot = (page: Page) => page.getByTestId("new-bot");

/** Codex's own subscription, by its one name: "Your ChatGPT plan", or beside Work its "· Default". */
const CHATGPT = /^Your ChatGPT plan(\s·\sDefault)?,/;

/** New bot's Runs on step on the engine, with "Your ChatGPT plan" chosen: its radio group. */
async function accountStep(page: Page, theme: Theme = "dark") {
  await openFixture(page, `scene=main&${OTTO_DISK}&access=admin`, theme);
  await onEngine(page);
  await page.keyboard.press("ControlOrMeta+n");
  await expect(newBot(page)).toBeVisible();
  await page.getByRole("textbox", { name: "Name" }).fill("Viral");
  await page.getByRole("textbox", { name: "What is it for?" }).fill("Keeps my notes in order.");
  await page.getByRole("button", { name: "Next" }).click();
  const choices = newBot(page).getByRole("radiogroup", { name: "Subscriptions" });
  await choices.getByRole("radio", { name: CHATGPT }).click();
  await expect(choices.getByRole("radio", { name: CHATGPT })).toBeChecked();
  // Each account beside its agent's logo, one that can't answer too; its name is its own.
  for (const [name, logo] of [
    [CHATGPT, "codex"],
    [/^Your Claude plan,/, "claude-code"],
    [/^Your ChatGPT plan\s·\sWork,/, "codex"],
  ] as const)
    await expect(
      choices.getByRole("radio", { name }).locator(`.agent-tile[data-logo="${logo}"] svg`),
    ).toBeVisible();
  return choices;
}

/**
 * The fixture as the engine's client has it: its accounts and their one model each, or with
 * `listed`, the models Codex lists after its default.
 */
async function onEngine(page: Page, listed = false) {
  await page.evaluate((listed) => {
    const { clawtrateFixture } = window as unknown as {
      clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
    };
    const account = (id: string, more: Partial<GatewayAccount>): GatewayAccount => ({
      id,
      provider: id.split(":")[0]!,
      label: "Default",
      type: null,
      status: "ok",
      expiresAt: null,
      kind: "subscription",
      made: null,
      keptBy: null,
      logoutSupported: false,
      ...more,
    });
    const model = (provider: string, name: string, id = "default", levels: string[] = []) => ({
      provider,
      id,
      name,
      available: true,
      levels,
      defaultLevel: levels.length > 0 ? "medium" : null,
      supportsFast: levels.length > 0,
    });
    const efforts = ["low", "medium", "high"];
    clawtrateFixture.setState((state) => ({
      ...state,
      connection: { ...state.connection, engine: true, computer: "this Mac" },
      accounts: {
        ...state.accounts,
        status: "ready",
        modelsStatus: "ready",
        error: null,
        defaultModel: null,
        bindings: [],
        accounts: [
          account("codex:codex", {
            title: "Your ChatGPT plan",
            detail: "Through Codex on this Mac.",
          }),
          account("claude:claude", {
            title: "Your Claude Max plan",
            detail: "Through Claude Code.",
            status: "not-found",
          }),
          account("codex:work", {
            label: "Work",
            title: "Work",
            detail: "Through Codex on this Mac.",
            status: "missing",
          }),
        ],
        models: listed
          ? [
              model("codex", "Codex's default", "default", efforts),
              model("codex", "GPT-5.5", "gpt-5.5", efforts),
              model("codex", "GPT-5.5 mini", "gpt-5.5-mini"),
              model("claude", "Claude Code's default"),
            ]
          : [model("codex", "Codex's default"), model("claude", "Claude Code's default")],
      },
    }));
  }, listed);
}

/**
 * New bot's Runs on step with no accounts, the Claude Code check answering that it couldn't look:
 * on the engine (with `agents`, the rows that let this person set agents up), or on a gateway.
 */
async function emptyAccountStep(page: Page, engine: boolean, agents = engine) {
  await openFixture(page, `scene=main&${OTTO_DISK}&access=admin&accounts=none&claude=unknown`);
  if (engine)
    await page.evaluate(
      (agents) =>
        (
          window as unknown as {
            clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
          }
        ).clawtrateFixture.setState((state) => ({
          ...state,
          connection: { ...state.connection, engine: true, computer: "this Mac" },
          ...(agents
            ? {
                engineAgents: (["claude", "codex"] as const).map((agent) => ({
                  agent,
                  state: agent === "claude" ? ("not-found" as const) : ("not-signed-in" as const),
                  canInstall: true,
                  canSignIn: true,
                  installCommand: null,
                  installing: false,
                  installUnfinished: false,
                  signingIn: false,
                  lastSignIn: null,
                })),
              }
            : {}),
        })),
      agents,
    );
  await page.keyboard.press("ControlOrMeta+n");
  await page.getByRole("textbox", { name: "Name" }).fill("Viral");
  await page.getByRole("textbox", { name: "What is it for?" }).fill("Keeps my notes in order.");
  await page.getByRole("button", { name: "Next" }).click();
  await expect(newBot(page).getByTestId("no-accounts")).toBeVisible();
}

/**
 * No agent ready on the engine: Claude Code isn't on this Mac and Codex isn't signed in, its
 * subscriptions with it, as the engine's agent rows and its client's fold say.
 */
async function noneReady(page: Page) {
  await page.evaluate(() =>
    (
      window as unknown as {
        clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
      }
    ).clawtrateFixture.setState((state) => ({
      ...state,
      accounts: {
        ...state.accounts,
        accounts: state.accounts.accounts.map((each) => ({
          ...each,
          status: each.provider === "claude" ? ("not-found" as const) : ("missing" as const),
        })),
      },
      engineAgents: (["claude", "codex"] as const).map((agent) => ({
        agent,
        state: agent === "claude" ? ("not-found" as const) : ("not-signed-in" as const),
        canInstall: true,
        canSignIn: true,
        installCommand: null,
        installing: false,
        installUnfinished: false,
        signingIn: false,
        lastSignIn: null,
      })),
    })),
  );
}

const NONE_READY = "No agent is ready on this Mac yet.";
const SET_UP_AGENTS = "Set up an agent";

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`New bot on the engine at ${size.name}`, () => {
    test.use(contextFor(size));

    test("New bot's Runs on step: the accounts in their words, the model as words", async ({
      page,
    }) => {
      const choices = await accountStep(page);
      // One that can't answer can't be chosen.
      for (const name of [/Not on this Mac$/, /Not signed in$/])
        await expect(choices.getByRole("radio", { name })).toBeDisabled();
      await expect(newBot(page).getByTestId("model-plain")).toHaveText("Codex's default");
      await expect(newBot(page).getByTestId("create")).toBeEnabled();
      await expect(newBot(page).getByText(/gateway/i)).toHaveCount(0);
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`new-bot-engine-dark-${size.name}.png`);
    });

    test("New bot's Runs on step on an agent that lists its models: model and effort", async ({
      page,
    }) => {
      await openFixture(page, `scene=main&${OTTO_DISK}&access=admin`);
      await onEngine(page, true);
      await page.keyboard.press("ControlOrMeta+n");
      await page.getByRole("textbox", { name: "Name" }).fill("Viral");
      await page.getByRole("textbox", { name: "What is it for?" }).fill("Keeps my notes in order.");
      await page.getByRole("button", { name: "Next" }).click();
      const choices = newBot(page).getByRole("radiogroup", { name: "Subscriptions" });
      await choices.getByRole("radio", { name: CHATGPT }).click();
      await expect(newBot(page).getByTestId("model-plain")).toHaveCount(0);
      await expect(newBot(page).getByTestId("model-select")).toHaveAccessibleName(
        "Model: Codex's default",
      );
      await expect(newBot(page).getByTestId("effort-select")).toHaveAccessibleName(
        "Effort: Medium",
      );
      await expect(newBot(page).getByText(/gateway/i)).toHaveCount(0);
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`new-bot-models-engine-dark-${size.name}.png`);
    });

    test("New bot's Runs on step with no accounts", async ({ page }) => {
      await emptyAccountStep(page, true);
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`new-bot-engine-empty-dark-${size.name}.png`);
    });

    test("F-034: Set up opens what the bots run on; Done comes back to the draft's Runs on step, with what is ready now", async ({
      page,
    }) => {
      await emptyAccountStep(page, true);
      await newBot(page).getByRole("button", { name: "Set up", exact: true }).click();
      const firstRun = page.getByTestId("first-run");
      await expect(firstRun).toBeVisible();
      await expect(newBot(page)).toHaveCount(0);
      // Codex is signed in while the page is open.
      await onEngine(page);
      await firstRun.getByRole("button", { name: "Done" }).click();
      await expect(firstRun).toHaveCount(0);
      await expect(page.getByRole("heading", { name: "Runs on", level: 2 })).toBeVisible();
      await expect(newBot(page).getByText("Choose the subscription Viral runs on.")).toBeVisible();
      await expect(
        newBot(page)
          .getByRole("radiogroup", { name: "Subscriptions" })
          .getByRole("radio", { name: CHATGPT }),
      ).toBeVisible();
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`new-bot-engine-set-up-back-dark-${size.name}.png`);
    });

    test("F-034: with no agent ready, Runs on says so and Set up opens the agents to set up; Create stays off", async ({
      page,
    }) => {
      await openFixture(page, `scene=main&${OTTO_DISK}&access=admin`);
      await onEngine(page);
      await noneReady(page);
      await page.keyboard.press("ControlOrMeta+n");
      await page.getByRole("textbox", { name: "Name" }).fill("Viral");
      await page.getByRole("textbox", { name: "What is it for?" }).fill("Keeps my notes in order.");
      await page.getByRole("button", { name: "Next" }).click();
      const dialog = newBot(page);
      await expect(dialog.getByText(NONE_READY, { exact: true })).toBeVisible();
      await expect(dialog.getByRole("button", { name: "Create and set up" })).toBeDisabled();
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`new-bot-engine-none-ready-dark-${size.name}.png`);
      await dialog.getByRole("button", { name: SET_UP_AGENTS }).click();
      await expect(page.getByTestId("first-run")).toBeVisible();
      await expect(newBot(page)).toHaveCount(0);
    });

    test("F-034: first-bot setup with no agent ready says so, with Set up; Create bot stays off", async ({
      page,
    }) => {
      await openFixture(page, "scene=first-bot&access=admin&accounts=none");
      await onEngine(page);
      await noneReady(page);
      // The welcome offers the agents first; skipped, New bot is where a bot is made.
      await page.getByTestId("first-run").getByRole("button", { name: "Skip for now" }).click();
      await expect(page.getByTestId("first-run")).toHaveCount(0);
      await page.keyboard.press("ControlOrMeta+n");
      const dialog = newBot(page);
      await expect(dialog.getByRole("heading", { name: "Make your first bot" })).toBeVisible();
      await expect(dialog.getByText(NONE_READY, { exact: true })).toBeVisible();
      await expect(dialog.getByRole("button", { name: "Create bot" })).toBeDisabled();
      await expect(dialog.getByRole("button", { name: SET_UP_AGENTS })).toBeVisible();
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`first-bot-engine-none-ready-dark-${size.name}.png`);
      // Set up opens the welcome's agents; closed, it comes back to first-bot setup.
      await dialog.getByRole("button", { name: SET_UP_AGENTS }).click();
      const firstRun = page.getByTestId("first-run");
      await expect(firstRun.getByText("What your bots run on")).toBeVisible();
      await expect(newBot(page)).toHaveCount(0);
      await firstRun.getByRole("button", { name: "Skip for now" }).click();
      await expect(
        newBot(page).getByRole("heading", { name: "Make your first bot" }),
      ).toBeVisible();
    });

    test("first-bot setup lists every account, one that can't answer saying why", async ({
      page,
    }) => {
      await openFixture(page, "scene=first-bot&access=admin&accounts=none");
      await onEngine(page);
      const dialog = newBot(page);
      await expect(dialog.getByRole("heading", { name: "Make your first bot" })).toBeVisible();
      const choices = dialog.getByRole("radiogroup", { name: "Subscription" });
      await expect(choices.getByRole("radio", { name: CHATGPT })).toBeChecked();
      for (const name of [/Not on this Mac$/, /Not signed in$/])
        await expect(choices.getByRole("radio", { name })).toBeDisabled();
      await expect(dialog.getByRole("button", { name: "Create bot" })).toBeEnabled();
      await expect(dialog.getByText(/gateway|Connect/)).toHaveCount(0);
      await expect(page.getByTestId("bot-list")).not.toContainText("gateway");
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`first-bot-engine-dark-${size.name}.png`);
    });
  });

  test.describe(`New bot on the engine, light, at ${size.name}`, () => {
    test.use(contextFor(size, "light"));

    test("New bot's Runs on step: each account beside its agent's logo", async ({ page }) => {
      await accountStep(page, "light");
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`new-bot-engine-light-${size.name}.png`);
    });
  });
}

// With no accounts, the Claude plan offer is the gateway's: the engine can't check Claude Code's
// sign-in (`claude=unknown` is what the page makes of the refusal). On the engine New bot stays on
// Runs on and says what to set up, with Set up only where this person may. A gateway is the control.
const EMPTY_LINE = "To run Viral, set up an agent on this Mac.";

/** How many times the page asked the host to check Claude Code's sign-in. */
const claudeChecks = (page: Page) =>
  page.evaluate(
    () =>
      (
        window as unknown as { clawtrateFixture: { sent: Array<{ type: string }> } }
      ).clawtrateFixture.sent.filter((each) => each.type === "checkClaudeCode").length,
  );

test.describe("New bot with no accounts", () => {
  test.use(contextFor(SIZES.find(({ name }) => name === "1440")!));

  for (const agents of [true, false])
    test(`F-034: on the engine, Runs on says what to set up${agents ? ", with Set up" : ", where setup isn't offered"}`, async ({
      page,
    }) => {
      await emptyAccountStep(page, true, agents);
      const dialog = newBot(page);
      await expect(dialog.getByText(EMPTY_LINE, { exact: true })).toBeVisible();
      await expect(dialog.getByRole("button", { name: "Set up", exact: true })).toHaveCount(
        agents ? 1 : 0,
      );
      await expect(dialog.getByText(/Neither Claude Code nor Codex/)).toHaveCount(0);
      await expect(dialog.getByRole("button", { name: /Connect/ })).toHaveCount(0);
      await expect(dialog.getByText(/gateway/i)).toHaveCount(0);
      await expect(dialog.getByTestId("claude-plan-offer")).toHaveCount(0);
      expect(await claudeChecks(page)).toBe(0);
    });
});

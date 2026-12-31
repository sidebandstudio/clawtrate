// A bot that asks before changes and an agent that decides that by itself, against approved records
// at 1440 and at phone width: the question before the bot changes to it in Runs on and on Undo of
// its own move, the two sentences above the button that moves it to another computer, and the line
// in the place of Ask before changes in the bot's settings and in New bot. The agents, computers
// and accounts are made up, as the engine's client folds them; the answers are the test's.
import { test, type Page } from "@playwright/test";
import type { BridgeCommand, ClawtrateState, GatewayAccount } from "../packages/core/src/index.ts";
import {
  contextFor,
  expect,
  NOW,
  openFixture,
  OTTO_DISK,
  picture,
  SIZES,
  THEMES,
  type Theme,
} from "./fixture.ts";

const PANE = `scene=main&${OTTO_DISK}&access=admin&panel=open&tab=settings`;
const CHAT = `scene=main&${OTTO_DISK}&access=admin&panel=closed`;
const TITLE = "Otto won't be held to asking first on Kiro.";
const TEXT = "Kiro decides by itself when it asks.";
const HERE = "Your next message in this chat uses Kiro. The conversation so far goes along.";

type Host = {
  clawtrateFixture: {
    setState(change: (state: ClawtrateState) => ClawtrateState): void;
    invoke(command: BridgeCommand): Promise<unknown>;
  };
  /** The changes of agent sent, in order. */
  sent: BridgeCommand[];
  /** What the next of them is refused with, once; `asksNow` with it: another device turned asking on. */
  refuse: { words: string; asksNow?: true } | null;
};

/** Otto on `agent`, asking first or not, beside Claude Code, Codex and Kiro, each signed in. */
async function onEngine(page: Page, agent: "claude" | "kiro", permissions: "ask" | "full") {
  await page.evaluate(
    ({ agent, permissions, now }) => {
      const host = window as unknown as Host;
      const fixture = host.clawtrateFixture;
      const agents = [
        ["claude", "Claude Code picks"],
        ["codex", "Codex picks"],
        ["kiro", "Kiro picks"],
      ] as const;
      const account = (provider: string): GatewayAccount => ({
        ...{ id: `${provider}:${provider}`, provider, label: "Default", type: null },
        ...{ status: "ok", expiresAt: null, kind: "subscription", made: null, keptBy: null },
        ...{ logoutSupported: false, subscription: provider },
      });
      const bind = (state: ClawtrateState, provider: string) =>
        state.accounts.bindings.map((each) =>
          each.botId !== "otto"
            ? each
            : {
                ...each,
                ...{ primary: `${provider}/default@${provider}:${provider}`, provider },
                ...{ model: "default", account: `${provider}:${provider}` },
                ...{ mode: "account" as const, fallbacks: null, suffixLost: false },
                ...{ accountMissing: false, effort: null, order: null, fallbacksUnwritten: false },
                evidence: { ...each.evidence, status: "none" as const, lostAt: null },
              },
        );
      const asks = (state: ClawtrateState, to: "ask" | "full") =>
        state.bots.map((each) => (each.id === "otto" ? { ...each, permissions: to } : each));
      fixture.setState((state) => ({
        ...state,
        connection: { ...state.connection, engine: true, computer: "this Mac" },
        workMachines: [
          {
            ...{ id: "m-mini", name: "Mac mini", connected: true, lastSeenAt: now },
            agents: agents.map(([kind]) => ({ agent: kind, state: "ready" as const })),
          },
        ],
        engineAgents: agents.map(([kind]) => ({
          ...{ agent: kind, state: "ready" as const, canInstall: true, canSignIn: true },
          ...{ installCommand: null, installing: false, installUnfinished: false },
          ...{ signingIn: false, lastSignIn: null, canAskFirst: kind !== "kiro" },
        })),
        bots: asks(state, permissions),
        accounts: {
          ...state.accounts,
          ...{ status: "ready", modelsStatus: "ready", error: null },
          accounts: agents.map(([kind]) => account(kind)),
          models: agents.map(([provider, name]) => ({
            ...{ provider, id: "default", name, available: true, levels: [] },
            ...{ defaultLevel: null, supportsFast: false },
          })),
          bindings: bind(state, agent),
        },
      }));
      host.sent = [];
      host.refuse = null;
      const invoke = fixture.invoke.bind(fixture);
      fixture.invoke = async (command) => {
        if (!["changeBotAccount", "moveBot", "undoRunsOn"].includes(command.type))
          return invoke(command);
        host.sent.push(command);
        const refused = host.refuse;
        host.refuse = null;
        if (refused?.asksNow) fixture.setState((state) => ({ ...state, bots: asks(state, "ask") }));
        if (refused !== null) throw new Error(refused.words);
        const to = "account" in command ? String(command.account).split(":")[0]! : "kiro";
        fixture.setState((state) => ({
          ...state,
          accounts: { ...state.accounts, bindings: bind(state, to) },
        }));
      };
    },
    { agent, permissions, now: NOW.getTime() },
  );
}

const sent = (page: Page) => page.evaluate(() => (window as unknown as Host).sent);
const refuse = (page: Page, refusal: Host["refuse"]) =>
  page.evaluate((refusal) => {
    (window as unknown as Host).refuse = refusal;
  }, refusal);

/** Kiro has listed its models, and picks `auto` itself. */
const kiroLists = (page: Page) =>
  page.evaluate(() => {
    (window as unknown as Host).clawtrateFixture.setState((state) => {
      const pick = state.accounts.models.find(({ provider }) => provider === "kiro")!;
      const models = [
        ...state.accounts.models.filter((each) => each !== pick),
        { ...pick, startingModelId: "auto" },
        { ...pick, id: "auto", name: "Auto" },
      ];
      return { ...state, accounts: { ...state.accounts, models } };
    });
  });

/** The Runs on sheet of Otto's settings, open. */
async function runsOn(page: Page) {
  await page.getByTestId("bot-settings").locator('[data-bs="subscription"]').click();
  const sheet = page.getByRole("dialog", { name: "Otto runs on" });
  await expect(sheet).toBeVisible();
  return sheet;
}
/** Presses Kiro, then Move, on the model of its own that it shows first. */
async function toKiro(page: Page) {
  const sheet = page.getByRole("dialog", { name: "Otto runs on" });
  await sheet.getByRole("radio", { name: /^Kiro/ }).click();
  await expect(sheet.getByRole("button", { name: "Model: Auto" })).toBeVisible();
  await sheet.getByRole("button", { name: "Move", exact: true }).click();
}
const question = (page: Page) => page.getByRole("alertdialog", { name: TITLE });
/** The yes to what the change does in the open chat, where nothing else is asked. */
const change = (page: Page) =>
  page
    .getByRole("alertdialog", { name: /^Change to / })
    .getByRole("button", { name: "Change", exact: true })
    .click();

/** Otto's own move from Kiro to Claude Code, the last line of its chat. */
const movedItself = (page: Page) =>
  page.evaluate(() => {
    const { clawtrateFixture } = window as unknown as Host;
    const key = "agent:otto:disk-space";
    const none = { subscription: null, modelId: null, model: null, effort: null };
    clawtrateFixture.setState((state) => {
      const transcript = state.transcripts[key]!;
      const line = {
        ...{ id: "line-moved", role: "system" as const, blocks: [], model: null },
        ...{ messageId: "line-moved", timestamp: (transcript.items.at(-1)?.timestamp ?? 0) + 1000 },
        engineLine: {
          ...{ kind: "runs-on-changed" as const, botId: "otto", changeId: "c1", bot: "Otto" },
          from: { agent: "kiro" as const, subscriptionId: "kiro", ...none },
          to: { agent: "claude" as const, subscriptionId: "claude", ...none },
          undone: false,
        },
      };
      const items = [...transcript.items, line];
      return {
        ...state,
        transcripts: { ...state.transcripts, [key]: { ...transcript, items } },
      };
    });
  });

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  for (const theme of THEMES as readonly Theme[]) {
    test.describe(`An agent that decides when it asks at ${size.name}, ${theme}`, () => {
      test.use(contextFor(size, theme));

      test("#2990: Runs on asks before a bot that asks first changes to Kiro; the button's press is the change", async ({
        page,
      }) => {
        await openFixture(page, PANE, theme);
        await onEngine(page, "claude", "ask");
        await kiroLists(page);
        const sheet = await runsOn(page);
        await toKiro(page);
        await expect(question(page)).toContainText(`${TEXT} ${HERE}`);
        await expect(question(page).getByRole("button")).toHaveText(["Cancel", "Change to Kiro"]);
        expect(await sent(page)).toEqual([]);
        await picture(question(page), `decides-itself-runs-on-${theme}-${size.name}.png`);
        await question(page).getByRole("button", { name: "Change to Kiro" }).click();
        await expect(question(page)).toHaveCount(0);
        await expect(sheet).toHaveCount(0);
        expect(await sent(page)).toEqual([
          expect.objectContaining({
            ...{ type: "changeBotAccount", botId: "otto", account: "kiro:kiro" },
            withoutAsking: "kiro",
          }),
        ]);
      });

      test("#2990: Works on says it above its own button, and only of Kiro", async ({ page }) => {
        await openFixture(page, PANE, theme);
        await onEngine(page, "claude", "ask");
        await page.getByTestId("bot-settings").getByTestId("works-on").click();
        await page.getByRole("menuitemradio", { name: /^Mac mini/ }).click();
        const sheet = page.getByTestId("move-bot");
        const move = sheet.getByTestId("move-bot-confirm");
        await sheet.getByRole("radio", { name: /^Codex/ }).click();
        await expect(sheet).not.toContainText(TITLE);
        await sheet.getByRole("radio", { name: /^Kiro/ }).click();
        await expect(sheet.getByText(`${TITLE} ${TEXT}`)).toBeVisible();
        await expect(move).toHaveAccessibleDescription(`${HERE} ${TITLE} ${TEXT}`);
        await picture(page, `decides-itself-works-on-${theme}-${size.name}.png`);
        await move.click();
        await expect(sheet).toHaveCount(0);
        expect(await sent(page)).toEqual([
          expect.objectContaining({
            ...{ type: "moveBot", worksOn: "m-mini", account: "kiro:kiro", withoutAsking: "kiro" },
          }),
        ]);
      });

      test("#2990: on Kiro, a bot's settings say in the place of Ask before changes that Kiro decides", async ({
        page,
      }) => {
        await openFixture(page, PANE, theme);
        await onEngine(page, "kiro", "ask");
        const group = page.getByTestId("bot-settings").getByRole("region", { name: "Permissions" });
        await expect(group.getByTestId("bot-decides-itself")).toHaveText(
          "Ask before changesKiro decides this itself.",
        );
        await expect(group.getByTestId("bot-ask-first")).toHaveCount(0);
        await group.getByTestId("bot-decides-itself").scrollIntoViewIfNeeded();
        await picture(page, `decides-itself-settings-${theme}-${size.name}.png`);
      });

      test("#2990: New bot says it of Kiro too, and offers the choice again on Claude Code", async ({
        page,
      }) => {
        await openFixture(page, CHAT, theme);
        await onEngine(page, "claude", "ask");
        await page.keyboard.press("ControlOrMeta+n");
        const dialog = page.getByTestId("new-bot");
        await dialog.getByRole("textbox", { name: "Name" }).fill("Viral");
        await dialog.getByRole("textbox", { name: "What is it for?" }).fill("Keeps my notes.");
        await dialog.getByRole("button", { name: "Next" }).click();
        await dialog.getByRole("radio", { name: /^Kiro/ }).click();
        const row = dialog.getByTestId("bot-decides-itself");
        await expect(row).toHaveText("Ask before changesKiro decides this itself.");
        await row.scrollIntoViewIfNeeded();
        await picture(page, `decides-itself-new-bot-${theme}-${size.name}.png`);
        await dialog.getByRole("radio", { name: /^Claude/ }).click();
        await expect(row).toHaveCount(0);
      });
    });
  }
}

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`A bot that changes its program at ${size.name}`, () => {
    test.use(contextFor(size));

    test("#6619: Runs on names the model a program picks and what goes back in the bot's chats, and one that has listed no model says why the bot stays", async ({
      page,
    }) => {
      await openFixture(page, PANE);
      await onEngine(page, "claude", "full");
      await page.evaluate(() => {
        (window as unknown as Host).clawtrateFixture.setState((state) => ({
          ...state,
          bots: state.bots.map((each) =>
            each.id === "otto" ? { ...each, ownModels: { chats: 2 } } : each,
          ),
          accounts: {
            ...state.accounts,
            models: state.accounts.models.map((each) =>
              each.provider === "codex" ? { ...each, today: "GPT-5.6" } : each,
            ),
          },
        }));
      });
      const sheet = await runsOn(page);
      const back = "2 chats have their own model. They go back to Otto's.";
      const codex = sheet.getByRole("radio", { name: /^Codex/ });
      await expect(codex).toHaveAccessibleDescription(back);
      await expect(codex.getByTestId("move-model")).toHaveText("Model: GPT-5.6");
      await expect(sheet.getByRole("radio", { name: /^Claude/ })).not.toHaveAccessibleDescription(
        back,
      );
      await picture(sheet, `runs-on-own-models-dark-${size.name}.png`);

      await sheet.getByRole("radio", { name: /^Kiro/ }).click();
      const why = sheet.getByText(
        "Kiro needs a model before Otto can switch. Try again once its models have loaded.",
      );
      const move = sheet.getByRole("button", { name: "Move", exact: true });
      await expect(why).toBeVisible();
      await expect(move).toBeDisabled();
      await picture(sheet, `runs-on-no-model-yet-dark-${size.name}.png`);
      await kiroLists(page);
      await expect(why).toHaveCount(0);
      await expect(sheet.getByText(back)).toBeVisible();
      await move.click();
      await change(page);
      await expect(sheet).toHaveCount(0);
      expect(await sent(page)).toEqual([
        expect.objectContaining({ account: "kiro:kiro", model: "auto" }),
      ]);
    });
  });
}

test.describe("An agent that decides when it asks", () => {
  test.use(contextFor(SIZES[0]!));

  test("#2990: Cancel and Escape change nothing, and Runs on stays open", async ({ page }) => {
    await openFixture(page, PANE);
    await onEngine(page, "claude", "ask");
    await kiroLists(page);
    const sheet = await runsOn(page);
    await toKiro(page);
    await question(page).getByRole("button", { name: "Cancel" }).click();
    await expect(question(page)).toHaveCount(0);
    await expect(sheet).toBeVisible();
    await sheet.getByRole("button", { name: "Move", exact: true }).click();
    await expect(question(page)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(question(page)).toHaveCount(0);
    await expect(sheet).toBeVisible();
    expect(await sent(page)).toEqual([]);
  });

  test("#2990: a bot that works without asking, or goes to Codex, changes with no question about it", async ({
    page,
  }) => {
    for (const [permissions, name, account] of [
      ["full", /^Kiro/, "kiro:kiro"],
      ["ask", /^Codex/, "codex:codex"],
    ] as const) {
      await openFixture(page, PANE);
      await onEngine(page, "claude", permissions);
      await kiroLists(page);
      const sheet = await runsOn(page);
      if (account === "kiro:kiro") await toKiro(page);
      else await sheet.getByRole("radio", { name }).click();
      await change(page);
      await expect(sheet).toHaveCount(0);
      const [changed, ...more] = await sent(page);
      expect(more).toEqual([]);
      expect(changed).toMatchObject({ type: "changeBotAccount", account });
      expect(changed).not.toHaveProperty("withoutAsking");
    }
  });

  test("#2990: Runs on asks when Ask before changes was turned on somewhere else while it was open", async ({
    page,
  }) => {
    await openFixture(page, PANE);
    await onEngine(page, "claude", "full");
    await kiroLists(page);
    const sheet = await runsOn(page);
    await refuse(page, { words: "Nothing was changed.", asksNow: true });
    await toKiro(page);
    await change(page);
    await expect(question(page)).toBeVisible();
    await expect(sheet.getByRole("alert")).toHaveCount(0);
    await question(page).getByRole("button", { name: "Change to Kiro" }).click();
    await expect(sheet).toHaveCount(0);
    const changes = await sent(page);
    expect(changes).toHaveLength(2);
    expect(changes[0]).not.toHaveProperty("withoutAsking");
    expect(changes[1]).toMatchObject({ withoutAsking: "kiro" });
  });

  test("#2990: a refusal after the yes is said in Runs on, with the bot where it was", async ({
    page,
  }) => {
    await openFixture(page, PANE);
    await onEngine(page, "claude", "ask");
    await kiroLists(page);
    const sheet = await runsOn(page);
    await toKiro(page);
    await refuse(page, { words: "That bot is deleting." });
    await question(page).getByRole("button", { name: "Change to Kiro" }).click();
    await expect(question(page)).toHaveCount(0);
    await expect(sheet.getByRole("alert")).toHaveText("That bot is deleting.");
  });

  test("#2990: Undo of a bot's own move back to Kiro asks the same before it goes", async ({
    page,
  }) => {
    await openFixture(page, CHAT);
    await onEngine(page, "claude", "ask");
    await movedItself(page);
    const undo = page.getByTestId("engine-line").getByRole("button", { name: /^Undo/ });
    await undo.click();
    await expect(question(page)).toContainText(TEXT);
    await question(page).getByRole("button", { name: "Cancel" }).click();
    expect(await sent(page)).toEqual([]);
    await undo.click();
    await question(page).getByRole("button", { name: "Change to Kiro" }).click();
    await expect(question(page)).toHaveCount(0);
    expect(await sent(page)).toEqual([
      expect.objectContaining({ type: "undoRunsOn", changeId: "c1", withoutAsking: "kiro" }),
    ]);
  });
});

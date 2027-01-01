// New bot's optional first request (#3734), and first setup's, through the app, on an engine of its
// own (accounts-engine.ts) with scripted agents. The bot's job, the first request and the chosen
// subscription stay apart: Create with the request left blank makes the bot and sends nothing;
// Create and ask with the example, edited, sends exactly that, once, to the new bot. Across a
// Create that never went and one that never reached the engine, the request and the subscription
// stay as they were, with the line under the request in view, and the try after them makes one bot
// and sends one message. A Create whose answer was lost after the engine made the bot finishes by
// itself once the bot is listed: the same Create goes again under its id, and the engine answers
// with that bot. That try sends what the press sent: a request edited since is never sent by
// itself, and waits in the bot's message field, while one pressed again is what that press sends.
// Create with a request written sends nothing too: the request waits in the bot's message field,
// as words typed while a lost Create waited do once it finishes.
// First setup sends nothing but its first request, and finishes a lost Create the same way, its
// starters made once and none of them asked. A lost Create goes again only with what its press
// chose and only to the engine it was sent to: a reconnect alone sends it again, with its
// subscription and model, one whose subscription can't be used sends nothing and says so, and first
// setup on another engine never sends it. Neither closing New bot nor a switch to another engine
// ends a Create: it finishes once the window is on its engine, with one bot and its request sent
// once, and one that fails with New bot closed is said, what was typed kept. Each case reads what
// happened from the engine's shell while it runs, and from its record once it has stopped. The
// cases where the request is written run at 1440 wide and at phone width, each from the Runs on
// step on. With
// CLAWTRATE_FIRST_REQUEST_PICTURES set to a folder, each state is saved there too, dark and light.

import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { expect, test, type Locator, type Page, type WebSocketRoute } from "@playwright/test";
import type { AgentModel } from "../packages/agents/src/index.ts";
import {
  type BridgeClientMessage,
  type BridgeCommand,
  type BridgeServerMessage,
  type BridgeSession,
} from "../packages/core/src/index.ts";
import { engineLink, type EngineSocket } from "../packages/engine-client/src/index.ts";
import { sealedComputerStore, withOtherComputer } from "../apps/desktop/src/host/other-computer.ts";
import { startHostRuntime, type EngineHostRuntime } from "../apps/desktop/src/host/runtime.ts";
import {
  answerOtherComputerCommand,
  isOtherComputerCommand,
} from "../apps/desktop/src/main/other-computer-commands.ts";
import { createAccessToken, startWebHost } from "../apps/desktop/src/web-host/server.ts";
import {
  choiceGoneWords,
  FIRST_REQUEST_EXAMPLE,
  requestLine,
  unconfirmedWords,
} from "../packages/ui/src/bots/first-request.ts";
import { QUIET_SETUP_ASK } from "../packages/ui/src/bots/setup-ask.ts";
import { REPLY, startAccountsEngine } from "./accounts-engine.ts";
import { command } from "./seed.ts";
import { settingsPage } from "./settings-page.ts";

type AccountsEngine = Awaited<ReturnType<typeof startAccountsEngine>>;

const PICTURES = process.env.CLAWTRATE_FIRST_REQUEST_PICTURES;
const JOB = "Keeps my notes in order.";
/** Claude Code's default subscription, chosen in each case: Codex is the engine's starting one. */
const CLAUDE = "claude:claude";
const CODEX = "codex:codex";
const NOT_CONFIRMED =
  "Your bots' computer didn't confirm this. Check whether it changed before you try again.";

/**
 * Once every motion on the page that ends has ended: a picture shows the still pose. What a new
 * width or theme starts is on the page two frames later.
 */
async function settled(page: Page) {
  await page.evaluate(async () => {
    await new Promise((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve(undefined))),
    );
    await Promise.all(
      document
        .getAnimations()
        .filter((each) => Number.isFinite(each.effect?.getComputedTiming().endTime))
        .map((each) => each.finished.catch(() => undefined)),
    );
  });
}

/** The widths a case is seen at: a Mac window's, and a phone's. */
const SIZES = [
  { label: "1440", width: 1440, height: 900 },
  { label: "phone", width: 390, height: 844 },
] as const;
type Size = (typeof SIZES)[number];
const at = (page: Page, size: Size) =>
  page.setViewportSize({ width: size.width, height: size.height });

/**
 * The page as it is now, at the width the case shows it at, saved when pictures are asked for:
 * dark, then light. The pointer is moved off every button first, so none is drawn as hovered.
 * `whole`: a part that is whole on the screen as the page left it, unscrolled. `widths`: at each
 * width in turn, for a state shown at one.
 */
async function picture(
  page: Page,
  name: string,
  { whole, widths = false }: { whole?: Locator; widths?: boolean } = {},
) {
  if (!PICTURES) return;
  await page.mouse.move(0, 0);
  const was = page.viewportSize()!;
  const shown = SIZES.find((each) => each.width === was.width)!;
  const theme = (to: string) =>
    page.evaluate((value) => (document.documentElement.dataset.theme = value), to);
  const shade = await page.evaluate(() => document.documentElement.dataset.theme ?? "dark");
  for (const size of widths ? SIZES : [shown]) {
    await at(page, size);
    for (const each of ["dark", "light"]) {
      await theme(each);
      if (whole) await expect(whole).toBeInViewport({ ratio: 1 });
      await settled(page);
      await page.screenshot({ path: `${PICTURES}/${name}-${each}-${size.label}.png` });
    }
  }
  await theme(shade);
  await page.setViewportSize(was);
}

/** A bot made as New bot makes one, so the next New bot is not the first run's. No `job`: none. */
async function makeBot(url: string, name: string, job: string | null = "Keeps the other notes.") {
  await command<{ botId: string }>(url, ({ connection }) => ({
    type: "createBot",
    name,
    avatar: null,
    account: null,
    provider: "codex",
    model: "default",
    effort: null,
    ...(job === null ? {} : { job }),
    stamp: { gatewayId: connection.gatewayId, target: connection.target },
  }));
}

/**
 * New bot, named, given its job, on its Runs on step with Claude Code's subscription chosen, or
 * the subscription `account`.
 */
async function toRunsOn(page: Page, name: string, account = CLAUDE) {
  // ⌘N is the shell's once it can write, as the rail's New button is: pressed before, it's lost.
  await expect(page.getByTestId("composer-input")).toBeVisible();
  await page.keyboard.press("ControlOrMeta+n");
  const dialog = page.getByTestId("new-bot");
  await expect(dialog.getByRole("heading", { name: "New bot" })).toBeVisible();
  await dialog.getByRole("textbox", { name: "Name" }).fill(name);
  await dialog.getByRole("textbox", { name: "What is it for?" }).fill(JOB);
  await dialog.getByRole("button", { name: "Next" }).click();
  await expect(dialog.getByRole("heading", { name: "Runs on" })).toBeVisible();
  const claude = subscription(page, "Subscriptions", account);
  await claude.click();
  await expect(claude).toHaveAttribute("aria-checked", "true");
  return dialog;
}

const subscription = (page: Page, label = "Subscriptions", account = CLAUDE) =>
  page
    .getByTestId("new-bot")
    .getByRole("radiogroup", { name: label })
    .locator(`[data-value="${account}"]`);

const request = (page: Page) =>
  page.getByTestId("new-bot").getByRole("textbox", { name: "First request" });

/** The line under the request, which says what each button sends. */
const line = (page: Page) => page.getByTestId("new-bot").getByTestId("first-request-line");

/**
 * A filled request as it stands in New bot: the request, its line whole on the screen, the
 * subscription still chosen, and Create and ask there to press.
 */
async function kept(page: Page, asked: string) {
  const dialog = page.getByTestId("new-bot");
  await expect(request(page)).toHaveValue(asked);
  await expect(line(page)).toHaveText(requestLine("Wrenna", asked));
  await expect(line(page)).toBeInViewport({ ratio: 1 });
  await expect(subscription(page)).toHaveAttribute("aria-checked", "true");
  await expect(dialog.getByTestId("create")).toHaveText("Create and ask");
  await expect(dialog.getByTestId("create")).toBeEnabled();
}

/** The one bot of that name the engine lists, on Claude Code's default subscription. */
async function madeOnClaude(engine: AccountsEngine, name: string) {
  const named = () => engine.owner.state.bots.filter((each) => each.name === name);
  await expect.poll(() => named().length).toBe(1);
  const botId = named()[0]!.id;
  expect(engine.owner.bot(botId)).toMatchObject({ agent: "claude", subscription: "claude" });
  return botId;
}

/** The bot's row in the sidebar. */
const listed = (page: Page, name: string) =>
  page.getByTestId("bot-list").getByRole("button", { name: new RegExp(`^${name}(,|$)`) });

/** The new bot is selected, and its main conversation is the one open. */
async function inItsChat(page: Page, name: string) {
  await expect(listed(page, name)).toHaveAttribute("aria-current", "true");
  await expect(page.locator(".title-pill-name")).toHaveText(name);
}

/**
 * Its chat holds `asked` alone, from the person, and the bot's one answer; or, for none, nothing,
 * under its empty chat's heading (`empty`).
 */
async function chatHolds(
  page: Page,
  engine: AccountsEngine,
  botId: string,
  asked: string | null,
  empty = "Nothing here yet",
) {
  const transcript = page.getByTestId("transcript");
  if (asked === null) {
    await expect(transcript.getByRole("heading", { name: empty })).toBeVisible();
    await expect(transcript.locator('.msg[data-role="user"]')).toHaveCount(0);
    expect(engine.turns).toEqual([]);
    return;
  }
  await expect(transcript.locator('.msg[data-role="user"]')).toHaveText([asked]);
  await expect(transcript.getByText(REPLY, { exact: true })).toHaveCount(1);
  await expect
    .poll(() => (engine.owner.state.tasksByBot[botId] ?? []).map((task) => task.status))
    .toEqual(["done"]);
  expect(engine.turns.map((each) => [each.agent, each.text])).toEqual([["claude", asked]]);
}

/**
 * Once the engine has stopped: one bot of the name in its record, on Claude Code, and `asked`
 * alone sent to it, or nothing.
 */
function recordHolds(engine: AccountsEngine, name: string, botId: string, asked: string | null) {
  expect(engine.record("SELECT id FROM bots WHERE name = ?", name)).toEqual([{ id: botId }]);
  expect({
    bots: engine.record("SELECT agent, subscription FROM bots WHERE id = ?", botId),
    messages: engine.record(
      `SELECT messages.text FROM messages JOIN tasks ON tasks.id = messages.task_id
         WHERE tasks.bot_id = ? AND messages.role = 'person'`,
      botId,
    ),
    turns: engine.record(
      `SELECT turns.subscription_id AS subscription, messages.text FROM turns
         JOIN tasks ON tasks.id = turns.task_id
         JOIN messages ON messages.id = turns.message_id WHERE tasks.bot_id = ?`,
      botId,
    ),
  }).toEqual({
    bots: [{ agent: "claude", subscription: "claude" }],
    messages: asked === null ? [] : [{ text: asked }],
    turns: asked === null ? [] : [{ subscription: "claude", text: asked }],
  });
}

type Answer = { as: "go" | "lost" | "held" | "late" } | { as: "never"; words: string };

/**
 * The page's Creates, as it sends them to its host, each handled as `answer` says for its turn,
 * counted per bot name: `go` sends it on; `never` answers it with `words` and sends nothing on;
 * `lost` sends it on and answers it with "didn't confirm" in place of the engine's answer; `held`
 * sends it on only once `release()` is called; `late` answers it with "didn't confirm" at once,
 * and sends it on only once `release()` is called, its own answer dropped. `ids`: the id each
 * Create went under; `names`: the bot each was for; `sent`: each Create as the page sent it.
 */
async function routeCreates(page: Page, answer: (turn: number, name: string) => Answer) {
  const ids: (string | undefined)[] = [];
  const names: string[] = [];
  const creates: Extract<BridgeCommand, { type: "createBot" }>[] = [];
  const lost = new Set<string>();
  const dropped = new Set<string>();
  let release = () => {};
  const released = new Promise<void>((resolve) => (release = resolve));
  const unknown = (id: string): BridgeServerMessage => ({
    type: "result",
    id,
    ok: false,
    error: NOT_CONFIRMED,
  });
  await page.routeWebSocket(/\/bridge(\?|$)/, (ws: WebSocketRoute) => {
    const server = ws.connectToServer();
    ws.onMessage((message) => {
      const sent = JSON.parse(String(message)) as BridgeClientMessage;
      if (sent.command.type !== "createBot") return server.send(message);
      const { name } = sent.command;
      ids.push(sent.command.commandId);
      names.push(name);
      creates.push(sent.command);
      const how = answer(names.filter((each) => each === name).length, name);
      if (how.as === "never") {
        const refused: BridgeServerMessage = {
          type: "result",
          id: sent.id,
          ok: false,
          error: how.words,
        };
        return ws.send(JSON.stringify(refused));
      }
      if (how.as === "late") {
        dropped.add(sent.id);
        ws.send(JSON.stringify(unknown(sent.id)));
        return void released.then(() => server.send(message));
      }
      if (how.as === "lost") lost.add(sent.id);
      if (how.as === "held") return void released.then(() => server.send(message));
      server.send(message);
    });
    server.onMessage((message) => {
      const answered = JSON.parse(String(message)) as BridgeServerMessage;
      if (answered.type === "result" && dropped.has(answered.id)) return;
      if (answered.type === "result" && lost.has(answered.id))
        return ws.send(JSON.stringify(unknown(answered.id)));
      ws.send(message);
    });
  });
  return { ids, names, sent: creates, release: () => release() };
}

for (const size of SIZES)
  test.describe(`at ${size.label}`, () => {
    test("#3734: Create with the first request left blank makes the bot on the chosen subscription and sends nothing", async ({
      page,
    }) => {
      const engine = await startAccountsEngine({ claude: true, codex: true });
      try {
        const url = await engine.openAsOwner(page);
        await makeBot(url, "Ostrel");
        const dialog = await toRunsOn(page, "Wrenna");
        await at(page, size);
        await expect(request(page)).toHaveValue("");
        await expect(line(page)).toHaveText(requestLine("Wrenna", ""));
        await expect(line(page)).toHaveText(
          "Optional. Leave it empty and Create just opens Wrenna's chat.",
        );
        // Only Create: nothing to ask, and no ask to set up.
        await expect(dialog.getByTestId("create")).toHaveText("Create");
        await expect(dialog.getByTestId("create-only")).toHaveCount(0);
        await expect(dialog.getByRole("button", { name: "Create and set up" })).toHaveCount(0);
        await picture(page, "new-bot-request-blank");
        await at(page, SIZES[0]);
        await dialog.getByRole("button", { name: "Create", exact: true }).click();
        await expect(dialog).toHaveCount(0);

        const botId = await madeOnClaude(engine, "Wrenna");
        await inItsChat(page, "Wrenna");
        await chatHolds(page, engine, botId, null);
        await expect(page.getByTestId("composer-input")).toHaveValue("");

        await engine.close();
        recordHolds(engine, "Wrenna", botId, null);
      } finally {
        await engine.remove();
      }
    });

    test("#3734: Create and ask with the example, edited, sends exactly that request once to the new bot", async ({
      page,
    }) => {
      const engine = await startAccountsEngine({ claude: true, codex: true });
      try {
        const url = await engine.openAsOwner(page);
        await makeBot(url, "Ostrel");
        const dialog = await toRunsOn(page, "Wrenna");
        await at(page, size);
        // The example, filled in with a press and edited before it is sent.
        await dialog.getByRole("button", { name: "Fill in an example" }).click();
        await expect(request(page)).toHaveValue(FIRST_REQUEST_EXAMPLE);
        await expect(request(page)).toBeFocused();
        await expect(line(page)).toBeInViewport({ ratio: 1 });
        await page.keyboard.type(" Start with the newest notes.");
        const asked = `${FIRST_REQUEST_EXAMPLE} Start with the newest notes.`;
        await kept(page, asked);
        await expect(line(page)).toHaveText(
          "Create and ask sends this to Wrenna once. Create only doesn't.",
        );
        await expect(dialog.getByTestId("create-only")).toHaveText("Create only");
        await picture(page, "new-bot-request-example", { whole: line(page) });
        await at(page, SIZES[0]);
        await dialog.getByRole("button", { name: "Create and ask" }).click();
        await expect(dialog).toHaveCount(0);

        const botId = await madeOnClaude(engine, "Wrenna");
        await inItsChat(page, "Wrenna");
        await chatHolds(page, engine, botId, asked);

        await engine.close();
        recordHolds(engine, "Wrenna", botId, asked);
      } finally {
        await engine.remove();
      }
    });

    test("#3734: across a Create that never went and one that never reached the engine, the request, its line and the subscription stay, and one bot gets one message", async ({
      page,
    }) => {
      const engine = await startAccountsEngine({ claude: true, codex: true });
      try {
        // The first Create never leaves the host; the second's answer says the engine didn't confirm
        // it, and the engine never had it; the third goes as it is.
        const creates = await routeCreates(page, (turn) =>
          turn === 1
            ? {
                as: "never",
                words:
                  "Clawtrate isn't connected to your bots' computer right now. Try again once it is.",
              }
            : turn === 2
              ? { as: "never", words: NOT_CONFIRMED }
              : { as: "go" },
        );
        const url = await engine.openAsOwner(page);
        await makeBot(url, "Ostrel");
        const dialog = await toRunsOn(page, "Wrenna");
        await at(page, size);
        const asked = "List what you'd check first in my notes folder.";
        await request(page).fill(asked);
        await kept(page, asked);

        // Back and on again: the request, its line and the subscription are as they were.
        await dialog.getByRole("button", { name: "Back to the picture" }).click();
        await expect(dialog.getByRole("textbox", { name: "What is it for?" })).toHaveValue(JOB);
        await dialog.getByRole("button", { name: "Next" }).click();
        await kept(page, asked);

        // A Create that never went: said, and everything kept, in view, with Create and ask enabled.
        await dialog.getByRole("button", { name: "Create and ask" }).click();
        await expect(dialog.getByTestId("create-not-sent")).toHaveText(
          "Couldn't create Wrenna. Clawtrate isn't connected to your bots' computer right now. Try again once it is.",
        );
        await kept(page, asked);
        await picture(page, "new-bot-request-not-sent", { whole: line(page) });

        // A Create whose answer never came: it may have made the bot, so what it sent is held.
        await dialog.getByRole("button", { name: "Create and ask" }).click();
        await expect(dialog.getByTestId("create-unconfirmed")).toHaveText(
          unconfirmedWords("Wrenna"),
        );
        await expect(dialog.getByTestId("create-unconfirmed")).toHaveText(
          "Couldn't confirm Wrenna was made. Try again: if it was, Wrenna opens and no second one is made. If you close this, Clawtrate tries again by itself.",
        );
        await expect(dialog.getByTestId("create-not-sent")).toHaveCount(0);
        await kept(page, asked);
        await expect(dialog.getByRole("button", { name: "Back to the picture" })).toHaveCount(0);
        // It wasn't: neither the engine nor the sidebar lists a Wrenna, and nothing was sent.
        expect(engine.owner.state.bots.map((each) => each.name)).toEqual(["Ostrel"]);
        await expect(listed(page, "Wrenna")).toHaveCount(0);
        expect(engine.turns).toEqual([]);
        await picture(page, "new-bot-request-unconfirmed", { whole: line(page) });

        // The same Create again: the bot is made, and the request goes once.
        await at(page, SIZES[0]);
        await dialog.getByRole("button", { name: "Create and ask" }).click();
        await expect(dialog).toHaveCount(0);
        expect(creates.ids).toHaveLength(3);
        expect(creates.ids[0]).toEqual(expect.any(String));
        expect(new Set(creates.ids).size).toBe(1);
        const botId = await madeOnClaude(engine, "Wrenna");
        await inItsChat(page, "Wrenna");
        await chatHolds(page, engine, botId, asked);

        await engine.close();
        recordHolds(engine, "Wrenna", botId, asked);
      } finally {
        await engine.remove();
      }
    });
  });

for (const [press, asks] of [
  ["Create and ask", true],
  ["Create only", false],
] as const) {
  test(`#3734: ${press} whose answer was lost after the engine made the bot finishes by itself once the bot is listed, under the same id`, async ({
    page,
  }) => {
    const engine = await startAccountsEngine({ claude: true, codex: true });
    try {
      // The first Create reaches the engine, which makes the bot, and its answer is lost on the
      // way back. The second, which the dialog sends by itself, waits until it is pictured.
      const creates = await routeCreates(page, (turn) => ({ as: turn === 1 ? "lost" : "held" }));
      const url = await engine.openAsOwner(page);
      await makeBot(url, "Ostrel");
      const dialog = await toRunsOn(page, "Wrenna");
      const asked = "Sort my notes by topic.";
      await request(page).fill(asked);
      await dialog.getByRole("button", { name: press, exact: true }).click();

      // The engine made Wrenna and the sidebar lists it: the dialog doesn't say it may not have
      // been made, it sends the same Create again by itself, under its id.
      const botId = await madeOnClaude(engine, "Wrenna");
      await expect(listed(page, "Wrenna")).toBeVisible();
      await expect.poll(() => creates.ids.length).toBe(2);
      expect(creates.ids[0]).toEqual(expect.any(String));
      expect(creates.ids[1]).toBe(creates.ids[0]);
      await expect(dialog.getByTestId("create")).toHaveText("Creating…");
      await expect(dialog.getByTestId("create-unconfirmed")).toHaveCount(0);
      if (asks) await picture(page, "new-bot-request-finishing", { widths: true });
      creates.release();

      // The engine answers with the bot that id made: it opens, and only Create and ask asks.
      await expect(dialog).toHaveCount(0);
      expect(await madeOnClaude(engine, "Wrenna")).toBe(botId);
      await inItsChat(page, "Wrenna");
      await chatHolds(page, engine, botId, asks ? asked : null);
      // Create sent nothing: the request waits in the bot's message field, unsent.
      await expect(page.getByTestId("composer-input")).toHaveValue(asks ? "" : asked);
      if (asks) await picture(page, "new-bot-request-finished", { widths: true });
      expect(creates.ids).toHaveLength(2);

      await engine.close();
      recordHolds(engine, "Wrenna", botId, asks ? asked : null);
    } finally {
      await engine.remove();
    }
  });
}

const ASKED = "Sort my notes by topic.";
const EDITED = "Sort my notes by date instead.";

test("#3734: Create with a first request written sends nothing, and the request waits in the new bot's message field", async ({
  page,
}) => {
  const engine = await startAccountsEngine({ claude: true, codex: true });
  try {
    const url = await engine.openAsOwner(page);
    await makeBot(url, "Ostrel");
    const dialog = await toRunsOn(page, "Wrenna");
    await request(page).fill(ASKED);
    await expect(line(page)).toHaveText(
      "Create and ask sends this to Wrenna once. Create only doesn't.",
    );
    await dialog.getByTestId("create-only").click();
    await expect(dialog).toHaveCount(0);

    const botId = await madeOnClaude(engine, "Wrenna");
    await inItsChat(page, "Wrenna");
    await chatHolds(page, engine, botId, null);
    await expect(page.getByTestId("composer-input")).toHaveValue(ASKED);
    await picture(page, "new-bot-plain-create-unsent", { widths: true });
    // Nothing goes by itself after it.
    expect(engine.turns).toEqual([]);
    await expect(page.getByTestId("composer-input")).toHaveValue(ASKED);

    await engine.close();
    recordHolds(engine, "Wrenna", botId, null);
  } finally {
    await engine.remove();
  }
});

test("#3734: words typed while a Create waits, after its answer was lost, go unsent into the new bot's message field once it finishes by itself", async ({
  page,
}) => {
  const engine = await startAccountsEngine({ claude: true, codex: true });
  try {
    // The first Create's answer is lost at once; it reaches the engine only once released.
    const creates = await routeCreates(page, (turn) => ({ as: turn === 1 ? "late" : "go" }));
    const url = await engine.openAsOwner(page);
    await makeBot(url, "Ostrel");
    const dialog = await toRunsOn(page, "Wrenna");
    await expect(request(page)).toHaveValue("");
    await dialog.getByTestId("create").click();
    await expect(dialog.getByTestId("create-unconfirmed")).toBeVisible();
    // Typed while it waits, with no press after.
    await request(page).fill(ASKED);
    creates.release();
    await expect(dialog).toHaveCount(0);
    expect(creates.ids).toHaveLength(2);
    expect(creates.ids[1]).toBe(creates.ids[0]);

    const botId = await madeOnClaude(engine, "Wrenna");
    await inItsChat(page, "Wrenna");
    await chatHolds(page, engine, botId, null);
    await expect(page.getByTestId("composer-input")).toHaveValue(ASKED);

    await engine.close();
    recordHolds(engine, "Wrenna", botId, null);
  } finally {
    await engine.remove();
  }
});

/** Two of Claude Code's models, made up: the one it starts on, and one a person may choose. */
const STEADY: AgentModel = {
  id: "steady",
  name: "Steady",
  isDefault: true,
  efforts: ["low", "high"],
  defaultEffort: "low",
  fast: false,
};
const DEEP: AgentModel = {
  id: "deep",
  name: "Deep",
  isDefault: false,
  efforts: ["low", "high"],
  defaultEffort: "high",
  fast: false,
};

/**
 * Claude Code lists Steady and Deep on Home and Work. Work is the default for new bots.
 * Ostrel uses Work. Only Wrenna's Create gets the response chosen by `answer`.
 */
async function onTwoPlans(page: Page, answer: (turn: number) => Answer) {
  const models = { claude: [STEADY, DEEP] };
  const engine = await startAccountsEngine({ claude: true, codex: true }, { models });
  const added: Record<string, string> = {};
  for (const name of ["Home", "Work"]) {
    await engine.owner.command("subscription.add", { agent: "claude", name, home: null });
    const named = () => engine.owner.subscriptions()?.find((each) => each.name === name);
    await expect.poll(() => named()?.id).toBeDefined();
    added[name] = named()!.id;
  }
  // A new folder is treated as never signed in until the agent checks it.
  await engine.owner.call("agents.look", { subscription: added.Work });
  await engine.owner.command("subscription.default.set", {
    agent: "claude",
    subscription: added.Work,
  });
  await expect
    .poll(() => engine.owner.subscriptions()?.find((each) => each.id === added.Work))
    .toMatchObject({ state: "ready", startsHere: true });
  const creates = await routeCreates(page, (turn, name) =>
    name === "Wrenna" ? answer(turn) : { as: "go" },
  );
  const url = await engine.openAsOwner(page);
  await command<{ botId: string }>(url, ({ connection }) => ({
    type: "createBot",
    name: "Ostrel",
    avatar: null,
    account: `claude:${added.Work}`,
    provider: "claude",
    model: STEADY.id,
    effort: null,
    job: "Keeps the other notes.",
    stamp: { gatewayId: connection.gatewayId, target: connection.target },
  }));
  return {
    engine,
    url,
    creates,
    home: `claude:${added.Home}`,
    work: `claude:${added.Work}`,
    /** What Claude Code lists at its next look. */
    models,
  };
}

/** New bot on Home with Deep chosen, and its Create and ask pressed with `ASKED`: lost before it went. */
async function lostOnHome(page: Page, home: string, work: string) {
  // ⌘N is the shell's once it can write, as the rail's New button is: pressed before, it's lost.
  await expect(page.getByTestId("composer-input")).toBeVisible();
  await page.keyboard.press("ControlOrMeta+n");
  const dialog = page.getByTestId("new-bot");
  await dialog.getByRole("textbox", { name: "Name" }).fill("Wrenna");
  await dialog.getByRole("textbox", { name: "What is it for?" }).fill(JOB);
  await dialog.getByRole("button", { name: "Next" }).click();
  // Each added folder has to finish a look of its own.
  for (const account of [work, home])
    await expect(subscription(page, "Subscriptions", account)).toBeEnabled();
  // Make a real change from the default so a retry on Work would be caught.
  await expect(subscription(page, "Subscriptions", work)).toHaveAttribute("aria-checked", "true");
  await subscription(page, "Subscriptions", home).click();
  await expect(subscription(page, "Subscriptions", home)).toHaveAttribute("aria-checked", "true");
  await dialog.getByTestId("model-select").click();
  await page
    .getByRole("menu", { name: "Model" })
    .getByRole("menuitemradio", { name: /^Deep\b/ })
    .click();
  await expect(dialog.getByTestId("model-select")).toHaveAccessibleName(/Deep/);
  await request(page).fill(ASKED);
  await dialog.getByRole("button", { name: "Create and ask" }).click();
  await expect(dialog.getByTestId("create-unconfirmed")).toHaveText(unconfirmedWords("Wrenna"));
  return dialog;
}

test("#3734: a lost Create, after a reconnect to the same engine, goes again with the subscription and model its press chose", async ({
  page,
}) => {
  const { engine, creates, home, work } = await onTwoPlans(page, (turn) =>
    turn === 1 ? { as: "never", words: NOT_CONFIRMED } : { as: "go" },
  );
  try {
    const dialog = await lostOnHome(page, home, work);
    const pressed = creates.sent[0]!;
    expect(pressed).toMatchObject({ account: home, provider: "claude", model: DEEP.id });
    expect(pressed.permissions).toBe("full");

    // The connection drops and comes back to the same engine, on the same target: the Create goes
    // again by itself, as its press sent it, not on Work, where New bot starts.
    engine.redial();
    await expect(dialog).toHaveCount(0);
    expect(creates.sent).toHaveLength(2);
    const { stamp: _first, ...first } = pressed;
    const { stamp: _again, ...again } = creates.sent[1]!;
    expect(again).toEqual(first);

    const named = () => engine.owner.state.bots.filter((each) => each.name === "Wrenna");
    await expect.poll(() => named().length).toBe(1);
    const botId = named()[0]!.id;
    expect(engine.owner.bot(botId)).toMatchObject({
      agent: "claude",
      subscription: home.slice("claude:".length),
    });
    await inItsChat(page, "Wrenna");
    await expect(page.getByTestId("transcript").locator('.msg[data-role="user"]')).toHaveText([
      ASKED,
    ]);
    await engine.close();
    expect(
      engine.record("SELECT subscription, model, effort FROM bots WHERE id = ?", botId),
    ).toEqual([
      { subscription: home.slice("claude:".length), model: DEEP.id, effort: pressed.effort },
    ]);
  } finally {
    await engine.remove();
  }
});

test("#3734: a lost Create whose subscription can't be used by the time it would go again sends nothing, says so and keeps the draft", async ({
  page,
}) => {
  const { engine, url, creates, home, work } = await onTwoPlans(page, () => ({
    as: "never",
    words: NOT_CONFIRMED,
  }));
  try {
    const dialog = await lostOnHome(page, home, work);
    // Home goes, and a bot is listed that wasn't: nothing goes again by itself.
    await engine.owner.command("subscription.remove", {
      subscriptionId: home.slice("claude:".length),
    });
    await makeBot(url, "Pell");
    await expect(listed(page, "Pell")).toBeVisible();
    await expect(dialog.getByTestId("create-unconfirmed")).toHaveText(choiceGoneWords("Wrenna"));
    await expect(dialog.getByTestId("create-unconfirmed")).toHaveText(
      "Couldn't confirm Wrenna was made, and the subscription it was sent with can't be used now. Nothing more was sent. Close this, and check your bots for Wrenna before you make it again.",
    );
    await expect(dialog.getByTestId("create")).toBeDisabled();
    await expect(dialog.getByTestId("create-only")).toBeDisabled();
    // The draft stays: the name, the job and the request.
    await expect(request(page)).toHaveValue(ASKED);
    await picture(page, "new-bot-request-choice-gone", { widths: true });
    expect(creates.sent).toHaveLength(1);
    expect(engine.owner.state.bots.map((each) => each.name).toSorted()).toEqual(["Ostrel", "Pell"]);
    expect(engine.turns).toEqual([]);
  } finally {
    await engine.remove();
  }
});

test("#3931: a lost Create with New bot closed whose subscription can't be used any more sends nothing and says so beside the bots, and New bot opened from there says why, with what was typed", async ({
  page,
}) => {
  const { engine, url, creates, home, work } = await onTwoPlans(page, () => ({
    as: "never",
    words: NOT_CONFIRMED,
  }));
  try {
    const dialog = await lostOnHome(page, home, work);
    // Closed, it goes again at once, and is lost again.
    await dialog.getByRole("button", { name: "Close", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect.poll(() => creates.sent.length).toBe(2);

    // Home goes, and a bot is listed that wasn't: nothing goes on another subscription.
    await engine.owner.command("subscription.remove", {
      subscriptionId: home.slice("claude:".length),
    });
    await makeBot(url, "Pell");
    const notice = page.getByTestId("rail-notice");
    await expect(notice.locator("> span")).toHaveText(
      "Couldn't confirm Wrenna was made. Check your bots before you make it again.",
    );
    await picture(page, "new-bot-choice-gone-closed", { widths: true });
    await notice.getByRole("button", { name: "New bot" }).click();
    await expect(dialog.getByRole("heading", { name: "Runs on" })).toBeVisible();
    await expect(request(page)).toHaveValue(ASKED);
    await expect(dialog.getByTestId("create-unconfirmed")).toHaveText(choiceGoneWords("Wrenna"));
    await expect(dialog.getByTestId("create")).toBeDisabled();

    // Closed, that Create is over: New bot opens again with what was typed, to make it anew.
    await dialog.getByRole("button", { name: "Close", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await page.keyboard.press("ControlOrMeta+n");
    await expect(request(page)).toHaveValue(ASKED);
    await expect(dialog.getByTestId("create-unconfirmed")).toHaveCount(0);
    await expect(notice).toHaveCount(0);
    expect(creates.sent).toHaveLength(2);
    expect(engine.owner.state.bots.map((each) => each.name).toSorted()).toEqual(["Ostrel", "Pell"]);
    expect(engine.turns).toEqual([]);
  } finally {
    await engine.remove();
  }
});

for (const there of [false, true])
  test(`#3931: New bot opened from that notice makes the bot on another subscription, picked there, as a new Create${there ? ", refused while a bot has its name" : ", and its request goes once"}`, async ({
    page,
  }) => {
    const { engine, url, creates, home, work } = await onTwoPlans(page, (turn) =>
      turn < 3 ? { as: "never", words: NOT_CONFIRMED } : { as: "go" },
    );
    try {
      const dialog = await lostOnHome(page, home, work);
      await dialog.getByRole("button", { name: "Close", exact: true }).click();
      await expect.poll(() => creates.sent.length).toBe(2);
      await engine.owner.command("subscription.remove", {
        subscriptionId: home.slice("claude:".length),
      });
      await makeBot(url, "Pell");
      await page.getByTestId("rail-notice").getByRole("button", { name: "New bot" }).click();
      const note = dialog.getByTestId("create-unconfirmed");
      await expect(note).toHaveText(choiceGoneWords("Wrenna"));
      if (there) {
        await engine.owner.command("bot.create", {
          name: "Wrenna",
          agent: "codex",
          model: "default",
          job: "Keeps another list.",
        });
        await expect(listed(page, "Wrenna")).toBeVisible();
      }
      // Off until a subscription that can answer is picked.
      await expect(dialog.getByTestId("create")).toBeDisabled();
      await subscription(page, "Subscriptions", work).click();
      await expect(note).toHaveCount(0);
      await expect(request(page)).toHaveValue(ASKED);
      expect(creates.sent).toHaveLength(2);
      await dialog.getByRole("button", { name: "Create and ask" }).click();

      const wrennas = () => engine.owner.state.bots.filter((each) => each.name === "Wrenna");
      if (there) {
        await expect(dialog.getByText("Another bot is already called Wrenna.")).toBeVisible();
        expect(engine.turns).toEqual([]);
        // #8491: said before a Create is sent.
        expect(creates.sent.map((each) => each.account)).toEqual([home, home]);
        await dialog.getByRole("textbox", { name: "Name" }).fill("Wrenna two");
        await dialog.getByRole("button", { name: "Next" }).click();
        await expect(request(page)).toHaveValue(ASKED);
        await dialog.getByRole("button", { name: "Create and ask" }).click();
        await expect(dialog).toHaveCount(0);
        await inItsChat(page, "Wrenna two");
      } else {
        await expect(dialog).toHaveCount(0);
        await inItsChat(page, "Wrenna");
        await chatHolds(page, engine, wrennas()[0]!.id, ASKED);
        expect(engine.turns).toHaveLength(1);
      }
      expect(wrennas()).toHaveLength(1);
      expect(creates.sent.map((each) => each.account)).toEqual([home, home, work]);
      const [first, again, anew] = creates.ids;
      expect(again).toBe(first);
      expect(anew).not.toBe(first);
    } finally {
      await engine.remove();
    }
  });

/** Claude Code signed in, or out, on the engine's computer, and the window told. */
async function signClaude(engine: AccountsEngine, signedIn: boolean) {
  engine.signed.claude = signedIn;
  await engine.owner.call("agents.look", { fresh: true });
}

for (const first of [false, true])
  test(`#3931: once another subscription is picked for a lost Create, ${first ? "in first setup opened from the notice with bots there since, " : ""}the old one never goes by itself, its own subscription back or New bot closed`, async ({
    page,
  }) => {
    const engine = await startAccountsEngine({ claude: true, codex: true });
    try {
      const creates = await routeCreates(page, (turn) =>
        turn < 3 ? { as: "never", words: NOT_CONFIRMED } : { as: "go" },
      );
      const url = await engine.openAsOwner(page);
      if (!first) await makeBot(url, "Ostrel");
      const dialog = await (first ? toFirstSetup(page, "Wrenna") : toRunsOn(page, "Wrenna"));
      await request(page).fill(ASKED);
      await dialog.getByTestId("create").click();
      const note = dialog.getByTestId("create-unconfirmed");
      await expect(note).toHaveText(unconfirmedWords("Wrenna"));
      // Closed, it goes again at once, and is lost again.
      await dialog.getByRole("button", { name: "Close", exact: true }).click();
      await expect(dialog).toHaveCount(0);
      await expect.poll(() => creates.names).toEqual(["Wrenna", "Wrenna"]);
      await signClaude(engine, false);
      await makeBot(url, "Pell");
      await page.getByTestId("rail-notice").getByRole("button", { name: "New bot" }).click();

      // The same dialog, with its note and what was typed.
      const heading = first ? "Make your first bot" : "Runs on";
      await expect(dialog.getByRole("heading", { name: heading })).toBeVisible();
      await expect(note).toHaveText(choiceGoneWords("Wrenna"));
      await expect(request(page)).toHaveValue(ASKED);
      if (first) {
        await expect(dialog.getByRole("textbox", { name: "Name" })).toHaveValue("Wrenna");
        await expect(dialog.getByRole("textbox", { name: "What is it for?" })).toHaveValue(JOB);
      }
      const label = first ? "Subscription" : "Subscriptions";
      const codex = subscription(page, label, CODEX);
      await codex.click();
      await expect(codex).toHaveAttribute("aria-checked", "true");
      await expect(note).toHaveCount(0);

      // Claude Code signed in again, and a bot listed since: that Create is over.
      await signClaude(engine, true);
      await expect(subscription(page, label)).not.toHaveAttribute("data-state", "unready");
      await makeBot(url, "Quill");
      await expect(listed(page, "Quill")).toBeVisible();
      if (!first) {
        await dialog.getByRole("button", { name: "Close", exact: true }).click();
        await expect(dialog).toHaveCount(0);
        await page.keyboard.press("ControlOrMeta+n");
        await expect(request(page)).toHaveValue(ASKED);
        await codex.click();
        await expect(note).toHaveCount(0);
      }
      await dialog.getByRole("button", { name: "Create and ask" }).click();
      await expect(dialog).toHaveCount(0);
      await inItsChat(page, "Wrenna");
      await expect.poll(() => engine.turns.map((each) => each.text)).toEqual([ASKED]);
      expect(creates.sent.map((each) => each.account)).toEqual([CLAUDE, CLAUDE, CODEX]);
      expect(creates.ids[1]).toBe(creates.ids[0]);
      expect(creates.ids[2]).not.toBe(creates.ids[0]);
      const names = engine.owner.state.bots.map((each) => each.name);
      expect(names.filter((each) => each === "Wrenna")).toHaveLength(1);
    } finally {
      await engine.remove();
    }
  });

test("#3931: a Create that reaches the engine after sign-out keeps the request for a new press on the chosen subscription", async ({
  page,
}) => {
  const engine = await startAccountsEngine({ claude: true, codex: true });
  try {
    // Held on its way to the engine: no bot is listed yet, so nothing could finish it early.
    const creates = await routeCreates(page, (_, name) => ({
      as: name === "Tamsin" ? "held" : "go",
    }));
    const url = await engine.openAsOwner(page);
    await makeBot(url, "Ostrel");
    const dialog = await toRunsOn(page, "Tamsin");
    await request(page).fill(ASKED);
    await dialog.getByTestId("create").click();
    await expect.poll(() => creates.names.filter((each) => each === "Tamsin")).toHaveLength(1);
    await closeWhileCreating(dialog);

    // New bot opened again: once its subscription can't answer, nothing else can be picked.
    await page.keyboard.press("ControlOrMeta+n");
    const note = dialog.getByTestId("create-unconfirmed");
    await expect(note).toHaveText(unconfirmedWords("Tamsin"));
    await signClaude(engine, false);
    await expect(note).toHaveText(choiceGoneWords("Tamsin"));
    const codex = subscription(page, "Subscriptions", CODEX);
    await expect(codex).toHaveAttribute("aria-disabled", "true");
    await codex.dispatchEvent("click");
    await expect(codex).toHaveAttribute("aria-checked", "false");
    await expect(dialog.getByTestId("create")).toBeDisabled();

    // The engine sees the sign-out before the Create. The reopened dialog holds the same
    // id until it can ask for the answer again. Signing back in cannot undo that refusal.
    creates.release();
    await expect(codex).not.toHaveAttribute("aria-disabled", "true");
    await expect(request(page)).toHaveValue(ASKED);
    expect(engine.owner.state.bots.map((bot) => bot.name)).toEqual(["Ostrel"]);
    expect(engine.turns).toEqual([]);
    await signClaude(engine, true);
    await expect(dialog.getByTestId("create-not-sent")).toContainText(
      "Claude Code isn't signed in any more on the subscription that was chosen. Look again before you choose.",
    );
    await expect(request(page)).toHaveValue(ASKED);
    await expect(subscription(page)).toHaveAttribute("aria-checked", "true");
    expect(creates.ids[0]).toEqual(expect.any(String));
    expect(creates.ids[1]).toBe(creates.ids[0]);
    expect(engine.owner.state.bots.map((bot) => bot.name)).toEqual(["Ostrel"]);
    expect(engine.turns).toEqual([]);

    await dialog.getByRole("button", { name: "Create and ask" }).click();
    await expect(dialog).toHaveCount(0);
    const botId = await madeOnClaude(engine, "Tamsin");
    await inItsChat(page, "Tamsin");
    await chatHolds(page, engine, botId, ASKED);
    expect(creates.sent.map((each) => each.account)).toEqual([CLAUDE, CLAUDE, CLAUDE]);
    expect(creates.ids[2]).not.toBe(creates.ids[0]);
    await engine.close();
    recordHolds(engine, "Tamsin", botId, ASKED);
  } finally {
    await engine.remove();
  }
});

test("#3931: a Create accepted before sign-out holds its subscription and its late answer opens the bot and sends its request once", async ({
  page,
}) => {
  const engine = await startAccountsEngine({ claude: true, codex: true });
  try {
    const answers = await holdFirstAnswer(page);
    const url = await engine.openAsOwner(page);
    await makeBot(url, "Ostrel");
    const dialog = await toRunsOn(page, "Tamsin");
    await request(page).fill(ASKED);
    await dialog.getByTestId("create").click();
    const botId = await madeOnClaude(engine, "Tamsin");
    await expect.poll(answers.held).toBe(true);
    // Only the answer is in flight. The bot is already on Claude when that account signs out.
    await signClaude(engine, false);
    await expect(subscription(page)).toHaveAttribute("data-state", "unready");
    await closeWhileCreating(dialog);
    await page.keyboard.press("ControlOrMeta+n");
    await expect(dialog.getByTestId("create-unconfirmed")).toHaveText(choiceGoneWords("Tamsin"));
    const codex = subscription(page, "Subscriptions", CODEX);
    await expect(codex).toHaveAttribute("aria-disabled", "true");
    await codex.dispatchEvent("click");
    await expect(codex).toHaveAttribute("aria-checked", "false");
    await expect(dialog.getByTestId("create")).toBeDisabled();
    expect(answers.asks).toEqual([]);
    answers.release();
    await expect(dialog).toHaveCount(0);
    await inItsChat(page, "Tamsin");
    await expect(page.getByTestId("transcript").locator('.msg[data-role="user"]')).toHaveText([
      ASKED,
    ]);
    // The chat shows the request before it leaves this window. Wait for the engine's
    // answer before closing it to count the stored messages and turns.
    await expect.poll(() => answers.accepted).toEqual([ASKED]);
    expect(answers.asks).toEqual([ASKED]);
    expect(answers.ids).toHaveLength(1);
    expect(await madeOnClaude(engine, "Tamsin")).toBe(botId);
    await engine.close();
    recordHolds(engine, "Tamsin", botId, ASKED);
  } finally {
    await engine.remove();
  }
});

test("#3931: a lost Create that finishes once its agent is signed in again from New bot is never said to be unconfirmed", async ({
  page,
}) => {
  const engine = await startAccountsEngine({ claude: true, codex: false });
  try {
    const creates = await routeCreates(page, (turn) =>
      turn === 1 ? { as: "never", words: NOT_CONFIRMED } : { as: "go" },
    );
    const url = await engine.openAsOwner(page);
    await makeBot(url, "Ostrel");
    const dialog = await toRunsOn(page, "Wrenna");
    await request(page).fill(ASKED);
    await dialog.getByTestId("create").click();
    const note = dialog.getByTestId("create-unconfirmed");
    await expect(note).toHaveText(unconfirmedWords("Wrenna"));
    await signClaude(engine, false);
    await expect(note).toHaveText(choiceGoneWords("Wrenna"));
    // A bot listed since makes it due, and it can't go: that waits behind the page opened from here.
    await makeBot(url, "Pell");
    await expect(listed(page, "Pell")).toBeVisible();
    await dialog.getByRole("button", { name: "Set up an agent" }).click();
    const agents = page.getByTestId("first-run");
    await expect(agents.locator('[data-agent="claude"]')).not.toHaveAttribute(
      "data-state",
      "ready",
    );
    await signClaude(engine, true);
    await expect(agents.locator('[data-agent="claude"]')).toHaveAttribute("data-state", "ready");
    await agents.getByRole("button", { name: "Done" }).click();

    // Back in New bot, the same Create makes its bot, and nothing says it couldn't be confirmed.
    await inItsChat(page, "Wrenna");
    await expect(dialog).toHaveCount(0);
    await expect(page.getByTestId("rail-notice")).toHaveCount(0);
    const botId = await madeOnClaude(engine, "Wrenna");
    await chatHolds(page, engine, botId, ASKED);
    await expect(page.getByTestId("rail-notice")).toHaveCount(0);
    expect(creates.ids).toEqual([creates.ids[0], creates.ids[0]]);
  } finally {
    await engine.remove();
  }
});

test("#3931: a lost Create whose model alone is gone goes on its own subscription again once that is picked, as a new Create", async ({
  page,
}) => {
  const { engine, creates, home, work, models } = await onTwoPlans(page, (turn) =>
    turn === 1 ? { as: "never", words: NOT_CONFIRMED } : { as: "go" },
  );
  try {
    const dialog = await lostOnHome(page, home, work);
    models.claude = [STEADY];
    await engine.owner.call("agents.look", { fresh: true });
    // Home keeps the list its own look found.
    await engine.owner.call("agents.look", {
      subscription: home.slice("claude:".length),
      fresh: true,
    });
    const note = dialog.getByTestId("create-unconfirmed");
    await expect(note).toHaveText(choiceGoneWords("Wrenna"));
    const own = subscription(page, "Subscriptions", home);
    await expect(own).toHaveAttribute("aria-checked", "false");
    await expect(dialog.getByTestId("create")).toBeDisabled();
    await own.click();
    await expect(own).toHaveAttribute("aria-checked", "true");
    await expect(note).toHaveCount(0);
    // Picked anew, it starts on the agent's own choice, and what New bot shows is what is sent.
    await expect(dialog.getByTestId("model-select")).toHaveAccessibleName(/Claude Code picks/);
    await dialog.getByRole("button", { name: "Create and ask" }).click();
    await expect(dialog).toHaveCount(0);
    await expect.poll(() => engine.turns.map((each) => each.text)).toEqual([ASKED]);
    expect(creates.sent.map((each) => [each.account, each.model])).toEqual([
      [home, DEEP.id],
      [home, "default"],
    ]);
    expect(creates.ids[1]).not.toBe(creates.ids[0]);
  } finally {
    await engine.remove();
  }
});

test("#3734: a lost Create stays with the engine it was sent to: first setup on another engine never sends it or its request, and it goes once back", async ({
  page,
}) => {
  const engine = await startAccountsEngine({ claude: true, codex: true });
  const other = await startAccountsEngine({ claude: true, codex: true });
  try {
    // No Create gets through until the window is back on the first engine.
    let through = false;
    const creates = await routeCreates(page, () =>
      through ? { as: "go" } : { as: "never", words: NOT_CONFIRMED },
    );
    const url = await engine.openAsOwner(page);
    // First setup's Create and ask, lost before it went; then closed: it goes again at once.
    let dialog = await toFirstSetup(page, "Wrenna");
    await request(page).fill(ASKED);
    await dialog.getByTestId("create").click();
    await expect(dialog.getByTestId("create-unconfirmed")).toHaveText(unconfirmedWords("Wrenna"));
    await dialog.getByRole("button", { name: "Close" }).click();
    await expect(dialog).toHaveCount(0);
    await expect.poll(() => creates.names).toEqual(["Wrenna", "Wrenna"]);

    // The app on another engine, which has no bot yet: first setup there, and then a bot listed
    // that the first engine never listed.
    await engine.reconnect(other.address);
    await page.getByRole("button", { name: "Get started" }).click();
    const firstRun = page.getByTestId("first-run");
    await expect(firstRun.locator('[data-agent="claude"]')).toHaveAttribute("data-state", "ready");
    await firstRun.getByRole("button", { name: "Set up your first bot" }).click();
    dialog = page.getByTestId("new-bot");
    await expect(dialog.getByRole("heading", { name: "Make your first bot" })).toBeVisible();
    // Nothing of the first engine's Create is held here: its first setup is its own to fill in.
    await expect(dialog.getByTestId("create-unconfirmed")).toHaveCount(0);
    await expect(dialog.getByRole("textbox", { name: "Name" })).toBeEditable();
    await makeBot(url, "Juniper");
    await expect(listed(page, "Juniper")).toBeVisible();
    // Nothing went there: no Create, no Wrenna, no request; its first setup waits for a press.
    await expect(dialog.getByTestId("create")).toHaveText("Create bot");
    expect(creates.names).toEqual(["Wrenna", "Wrenna"]);
    expect(other.owner.state.bots.map((each) => each.name)).toEqual(["Juniper"]);
    expect(other.turns).toEqual([]);
    await dialog.getByRole("button", { name: "Close" }).click();
    await expect(dialog).toHaveCount(0);

    // Back on the first engine, it makes its bot under the same id, and its request goes once.
    through = true;
    await engine.reconnect();
    await expect(listed(page, "Wrenna")).toBeVisible();
    await madeOnClaude(engine, "Wrenna");
    await expect.poll(() => engine.turns.map((each) => each.text)).toEqual([ASKED]);
    expect(creates.names).toEqual(["Wrenna", "Wrenna", "Wrenna"]);
    expect(new Set(creates.ids).size).toBe(1);
    expect(other.owner.state.bots.map((each) => each.name)).toEqual(["Juniper"]);
    expect(other.turns).toEqual([]);
  } finally {
    await other.remove();
    await engine.remove();
  }
});

/** First setup with a name, a job and Claude Code's subscription. */
async function toFirstSetup(page: Page, name: string) {
  const firstRun = page.getByTestId("first-run");
  await expect(firstRun.locator('[data-agent="claude"]')).toHaveAttribute("data-state", "ready");
  await firstRun.getByRole("button", { name: "Set up your first bot" }).click();
  const dialog = page.getByTestId("new-bot");
  await expect(dialog.getByRole("heading", { name: "Make your first bot" })).toBeVisible();
  await dialog.getByRole("textbox", { name: "Name" }).fill(name);
  await dialog.getByRole("textbox", { name: "What is it for?" }).fill(JOB);
  const claude = subscription(page, "Subscription");
  await claude.click();
  await expect(claude).toHaveAttribute("aria-checked", "true");
  return dialog;
}

/** The person's messages to a bot, in the record. */
const messagesTo = (engine: AccountsEngine, botId: string) =>
  engine.record(
    `SELECT messages.text FROM messages JOIN tasks ON tasks.id = messages.task_id
       WHERE tasks.bot_id = ? AND messages.role = 'person'`,
    botId,
  );

for (const [how, listing] of [
  ["late", "the bot it made"],
  ["never", "another bot"],
] as const)
  test(`#3734: a request edited after a Create whose answer was lost is never sent by itself: once ${listing} is listed, what that Create's press sent goes once, and the edit stays unsent`, async ({
    page,
  }) => {
    const engine = await startAccountsEngine({ claude: true, codex: true });
    try {
      // The first Create's answer is lost at once, and the Create reaches the engine only once
      // released (`late`), or never; the next goes as it is.
      const creates = await routeCreates(page, (turn) =>
        turn > 1
          ? { as: "go" }
          : how === "late"
            ? { as: "late" }
            : { as: "never", words: NOT_CONFIRMED },
      );
      const url = await engine.openAsOwner(page);
      await makeBot(url, "Ostrel");
      const dialog = await toRunsOn(page, "Wrenna");
      await request(page).fill(ASKED);
      await dialog.getByRole("button", { name: "Create and ask" }).click();
      await expect(dialog.getByTestId("create-unconfirmed")).toBeVisible();
      // An edit, with no press after it.
      await request(page).fill(EDITED);
      // A bot is listed that wasn't when the Create went: the one it made, or another.
      if (how === "late") creates.release();
      else await makeBot(url, "Pell");
      await expect(dialog).toHaveCount(0);
      expect(creates.ids).toHaveLength(2);
      expect(creates.ids[0]).toEqual(expect.any(String));
      expect(creates.ids[1]).toBe(creates.ids[0]);
      const botId = await madeOnClaude(engine, "Wrenna");
      await inItsChat(page, "Wrenna");
      await chatHolds(page, engine, botId, ASKED);
      // The edit waits in the bot's message field, unsent, for a press of its own.
      await expect(page.getByTestId("composer-input")).toHaveValue(EDITED);
      if (how === "late") await picture(page, "new-bot-request-edit-unsent", { widths: true });

      await engine.close();
      recordHolds(engine, "Wrenna", botId, ASKED);
    } finally {
      await engine.remove();
    }
  });

test("#3734: after a Create whose answer was lost, a request edited and pressed again is what that press sends, once", async ({
  page,
}) => {
  const engine = await startAccountsEngine({ claude: true, codex: true });
  try {
    const creates = await routeCreates(page, (turn) =>
      turn === 1 ? { as: "never", words: NOT_CONFIRMED } : { as: "go" },
    );
    const url = await engine.openAsOwner(page);
    await makeBot(url, "Ostrel");
    const dialog = await toRunsOn(page, "Wrenna");
    await request(page).fill(ASKED);
    await dialog.getByRole("button", { name: "Create and ask" }).click();
    await expect(dialog.getByTestId("create-unconfirmed")).toBeVisible();
    await request(page).fill(EDITED);
    await dialog.getByRole("button", { name: "Create and ask" }).click();
    await expect(dialog).toHaveCount(0);
    expect(creates.ids).toHaveLength(2);
    expect(creates.ids[1]).toBe(creates.ids[0]);
    const botId = await madeOnClaude(engine, "Wrenna");
    await inItsChat(page, "Wrenna");
    await chatHolds(page, engine, botId, EDITED);
    await expect(page.getByTestId("composer-input")).toHaveValue("");

    await engine.close();
    recordHolds(engine, "Wrenna", botId, EDITED);
  } finally {
    await engine.remove();
  }
});

test("#8005: first setup shows why Create failed and sends the kept request once on retry", async ({
  page,
}) => {
  const engine = await startAccountsEngine({ claude: true, codex: true });
  try {
    const reasons = [
      "Clawtrate isn't connected to your bots' computer right now. Try again once it is.",
      "That name is already in use.",
    ];
    await routeCreates(page, (turn) => {
      const words = reasons[turn - 1];
      return words ? { as: "never", words } : { as: "go" };
    });
    await engine.openAsOwner(page);
    const dialog = await toFirstSetup(page, "Wrenna");
    await request(page).fill(ASKED);
    for (const words of reasons) {
      await dialog.getByTestId("create").click();
      await expect(dialog.getByTestId("create-not-sent")).toHaveText(
        `Couldn't create Wrenna. ${words}`,
      );
      await expect(dialog.getByTestId("create-unconfirmed")).toHaveCount(0);
      await expect(request(page)).toHaveValue(ASKED);
      await expect(subscription(page, "Subscription")).toHaveAttribute("aria-checked", "true");
      expect(engine.turns).toHaveLength(0);
    }
    await dialog.getByTestId("create").click();
    const botId = await madeOnClaude(engine, "Wrenna");
    await inItsChat(page, "Wrenna");
    await chatHolds(page, engine, botId, ASKED, "Send a message to start");
    await engine.close();
    recordHolds(engine, "Wrenna", botId, ASKED);
  } finally {
    await engine.remove();
  }
});

for (const starters of [false, true])
  test(`#3734: first setup${starters ? " with starters ticked" : ""} whose answer was lost finishes by itself once the bot is listed: one bot, one create id, and the request sent once to it${starters ? ", the starters made once and none asked" : ""}`, async ({
    page,
  }) => {
    const engine = await startAccountsEngine({ claude: true, codex: true });
    try {
      // The first bot's first Create loses its answer: with starters, after the engine made the
      // bot; without, before the Create reaches the engine, which it does once released, so the
      // dialog is seen waiting. Every other Create goes as it is.
      const creates = await routeCreates(page, (turn, name) =>
        name === "Wrenna" && turn === 1 ? { as: starters ? "lost" : "late" } : { as: "go" },
      );
      await engine.openAsOwner(page);
      const dialog = await toFirstSetup(page, "Wrenna");
      if (starters) {
        const group = dialog.getByRole("group", { name: "Add starter bots too" });
        await group.getByRole("checkbox", { name: /^Sol\b/ }).check();
        await group.getByRole("checkbox", { name: /^Keeper\b/ }).check();
      }
      await request(page).fill(ASKED);
      await dialog.getByTestId("create").click();
      if (!starters) {
        // Waiting: it says the bot may have been made, and what the Create sent is held as shown;
        // the request, which a press of its own may change, is not.
        await expect(dialog.getByTestId("create-unconfirmed")).toHaveText(
          unconfirmedWords("Wrenna"),
        );
        await expect(dialog.getByRole("textbox", { name: "Name" })).toBeDisabled();
        await expect(dialog.getByRole("textbox", { name: "What is it for?" })).toBeDisabled();
        await expect(subscription(page, "Subscription")).toHaveAttribute("aria-disabled", "true");
        await expect(request(page)).toBeEditable();
        await expect(line(page)).toBeInViewport({ ratio: 1 });
        await picture(page, "first-setup-request-unconfirmed", { widths: true });
        creates.release();
      }
      await expect(dialog).toHaveCount(0);

      const ids = creates.ids.filter((_, at) => creates.names[at] === "Wrenna");
      expect(ids).toHaveLength(2);
      expect(ids[0]).toEqual(expect.any(String));
      expect(ids[1]).toBe(ids[0]);
      const botId = await madeOnClaude(engine, "Wrenna");
      await inItsChat(page, "Wrenna");
      await chatHolds(page, engine, botId, ASKED, "Send a message to start");
      // Each starter made once, and asked nothing.
      const others = creates.names.filter((each) => each !== "Wrenna");
      expect(others.toSorted()).toEqual(starters ? ["Keeper", "Sol"] : []);
      const made = engine.owner.state.bots.filter((each) => each.name !== "Wrenna");
      expect(made.map((each) => each.name).toSorted()).toEqual(others.toSorted());

      await engine.close();
      recordHolds(engine, "Wrenna", botId, ASKED);
      for (const each of made) expect(messagesTo(engine, each.id)).toEqual([]);
    } finally {
      await engine.remove();
    }
  });

for (const size of SIZES)
  for (const asks of [false, true]) {
    test(`#3734: first setup at ${size.label} with a job ${asks ? "and a first request: Create and ask sends the request once" : "and no first request sends nothing"}, and no ask to set up`, async ({
      page,
    }) => {
      const engine = await startAccountsEngine({ claude: true, codex: true });
      try {
        await engine.openAsOwner(page);
        const firstRun = page.getByTestId("first-run");
        await expect(firstRun.locator('[data-agent="claude"]')).toHaveAttribute(
          "data-state",
          "ready",
        );
        await firstRun.getByRole("button", { name: "Set up your first bot" }).click();
        const dialog = page.getByTestId("new-bot");
        await expect(dialog.getByRole("heading", { name: "Make your first bot" })).toBeVisible();
        await at(page, size);
        await dialog.getByRole("textbox", { name: "Name" }).fill("Wrenna");
        await dialog.getByRole("textbox", { name: "What is it for?" }).fill(JOB);
        const claude = subscription(page, "Subscription");
        await claude.click();
        await expect(claude).toHaveAttribute("aria-checked", "true");
        await expect(dialog.getByRole("button", { name: "Create and set up" })).toHaveCount(0);
        const asked = asks ? "Tell me which notes to sort first." : null;
        if (asked === null) {
          await expect(line(page)).toHaveText(
            "Optional. Leave it empty and Create bot just opens Wrenna's chat.",
          );
          await expect(dialog.getByTestId("create")).toHaveText("Create bot");
          await expect(dialog.getByTestId("create-only")).toHaveCount(0);
          await picture(page, "first-setup-request-blank");
        } else {
          await request(page).fill(asked);
          await expect(line(page)).toHaveText(
            "Create and ask sends this to Wrenna once. Create only doesn't.",
          );
          await expect(line(page)).toBeInViewport({ ratio: 1 });
          await expect(dialog.getByTestId("create")).toHaveText("Create and ask");
          await expect(dialog.getByTestId("create-only")).toHaveText("Create only");
          await picture(page, "first-setup-request-filled", { whole: line(page) });
        }
        await at(page, SIZES[0]);
        await dialog.getByTestId("create").click();
        await expect(dialog).toHaveCount(0);

        const botId = await madeOnClaude(engine, "Wrenna");
        await inItsChat(page, "Wrenna");
        // The first bot's chat, empty, asks for a message.
        await chatHolds(page, engine, botId, asked, "Send a message to start");

        await engine.close();
        recordHolds(engine, "Wrenna", botId, asked);
      } finally {
        await engine.remove();
      }
    });
  }

for (const action of ["Create and ask", "Create only"]) {
  test(`#6764: first setup's ${action} makes one bot and sends the question ${action === "Create only" ? "zero times" : "once"}`, async ({
    page,
  }) => {
    const engine = await startAccountsEngine({ claude: true, codex: true });
    try {
      await engine.openAsOwner(page);
      const dialog = await toFirstSetup(page, "Wrenna");
      await request(page).fill(ASKED);
      await dialog.getByRole("button", { name: action, exact: true }).click();
      await expect(dialog).toHaveCount(0);
      const botId = await madeOnClaude(engine, "Wrenna");
      await inItsChat(page, "Wrenna");
      const expected = action === "Create only" ? null : ASKED;
      await expect(page.getByTestId("composer-input")).toHaveValue(expected ? "" : ASKED);
      await chatHolds(page, engine, botId, expected, "Send a message to start");
      expect(engine.owner.state.bots.map((bot) => bot.name)).toEqual(["Wrenna"]);
      await engine.close();
      recordHolds(engine, "Wrenna", botId, expected);
    } finally {
      await engine.remove();
    }
  });
}

/** The window's bridge, with the host's answer to the first setup message, or `times`, refused. */
async function refuseFirstSetup(page: Page, times = 1) {
  const attempts: Array<{ text: string; on: string | null }> = [];
  await page.routeWebSocket(/\/bridge(\?|$)/, (ws: WebSocketRoute) => {
    const server = ws.connectToServer();
    ws.onMessage((message) => {
      const sent = JSON.parse(String(message)) as BridgeClientMessage;
      if (sent.command?.type === "sendSetupMessage") {
        attempts.push({ text: sent.command.text, on: sent.command.stamp?.gatewayId ?? null });
        if (attempts.length <= times)
          return ws.send(
            JSON.stringify({
              type: "result",
              id: sent.id,
              ok: false,
              error: "The scripted host refused this first request.",
            }),
          );
      }
      server.send(message);
    });
  });
  return attempts;
}

// The owner keeps one app window as its host reconnects to a different scripted engine.
test("#3734: a refused first request is never offered to the same bot ID on another engine", async ({
  page,
}) => {
  const one = await startAccountsEngine({ claude: true, codex: true });
  const two = await startAccountsEngine({ claude: true, codex: true });
  try {
    const attempts = await refuseFirstSetup(page);
    const url = await one.openAsOwner(page);
    await makeBot(url, "Ostrel");
    const dialog = await toRunsOn(page, "Wrenna");
    await request(page).fill(ASKED);
    await dialog.getByTestId("create").click();
    await expect(dialog).toHaveCount(0);
    const firstId = await madeOnClaude(one, "Wrenna");
    const retry = page.getByRole("button", { name: "Ask Wrenna", exact: true });
    await inItsChat(page, "Wrenna");
    await expect(retry).toBeVisible();
    await expect(page.getByTestId("transcript")).toContainText(ASKED);
    expect(attempts).toHaveLength(1);
    const before = one.owner.state.connection.gatewayId;
    expect(attempts[0]?.on).toBe(before);
    // Another engine with a bot of the same id, which the same window's host reconnects to.
    const other = await page.context().newPage();
    const nextUrl = await two.openAsOwner(other);
    await makeBot(nextUrl, "Coral");
    await makeBot(nextUrl, "Wrenna");
    await expect
      .poll(() => two.owner.state.bots.find((bot) => bot.name === "Wrenna")?.id)
      .toBe(firstId);
    const after = two.owner.state.connection.gatewayId;
    expect(after).toBeTruthy();
    expect(after).not.toBe(before);
    await one.reconnect(two.address);
    await expect(listed(page, "Coral")).toBeVisible();
    await expect(listed(page, "Ostrel")).toHaveCount(0);
    await listed(page, "Wrenna").click();
    await inItsChat(page, "Wrenna");
    await expect(page.getByTestId("composer-input")).toBeEditable();
    await expect(page.getByTestId("transcript").getByRole("heading", { level: 2 })).toBeVisible();
    // The other engine's Wrenna is shown nothing of the first one's request, and is sent nothing.
    await expect(retry).toHaveCount(0);
    expect(await page.getByTestId("transcript").innerText()).not.toContain(ASKED);
    await expect(page.getByTestId("composer-input")).not.toHaveValue(ASKED);
    expect(attempts).toHaveLength(1);
    expect(two.turns).toHaveLength(0);
  } finally {
    await two.remove();
    await one.remove();
  }
});

test("#3734: a refused first request is still offered, and goes, after a reconnect to the same engine", async ({
  page,
}) => {
  const engine = await startAccountsEngine({ claude: true, codex: true });
  try {
    const attempts = await refuseFirstSetup(page);
    const url = await engine.openAsOwner(page);
    await makeBot(url, "Ostrel");
    const dialog = await toRunsOn(page, "Wrenna");
    await request(page).fill(ASKED);
    await dialog.getByTestId("create").click();
    await expect(dialog).toHaveCount(0);
    await madeOnClaude(engine, "Wrenna");
    const retry = page.getByRole("button", { name: "Ask Wrenna", exact: true });
    await inItsChat(page, "Wrenna");
    await expect(retry).toBeVisible();
    const on = engine.owner.state.connection.gatewayId;
    // The same engine, dialled again: what was refused is still offered there.
    engine.redial();
    await expect.poll(() => engine.owner.state.connection.status).toBe("connected");
    await inItsChat(page, "Wrenna");
    await expect(retry).toBeVisible();
    await retry.click();
    await expect.poll(() => attempts.length).toBe(2);
    expect(attempts[1]).toEqual({ text: attempts[0]!.text, on });
  } finally {
    await engine.remove();
  }
});

test("#3734: while a Create waits for its answer, Back, the subscription and the model stay as it sent them, and the bot it makes is sent its request", async ({
  page,
}) => {
  // Claude Code lists its models here, so there is a model to choose.
  const engine = await startAccountsEngine(
    { claude: true, codex: true },
    { models: { claude: [STEADY, DEEP] } },
  );
  try {
    const creates = await routeCreates(page, () => ({ as: "held" }));
    const url = await engine.openAsOwner(page);
    await makeBot(url, "Ostrel");
    const dialog = await toRunsOn(page, "Fennimore");
    await request(page).fill(ASKED);
    await dialog.getByTestId("create").click();
    await expect.poll(() => creates.ids.length).toBe(1);
    await expect(dialog.getByTestId("create")).toHaveText("Creating…");
    // Nothing the Create was sent with can change while it waits: no way back to the picture,
    // and no other subscription or model to choose.
    await expect(dialog.getByRole("button", { name: "Back to the picture" })).toHaveCount(0);
    await expect(subscription(page, "Subscriptions", "codex:codex")).toBeDisabled();
    await expect(subscription(page)).toHaveAttribute("aria-checked", "true");
    await expect(dialog.getByTestId("model-select")).toBeDisabled();
    await picture(page, "new-bot-request-creating", { widths: true });

    creates.release();
    await expect(dialog).toHaveCount(0);
    const botId = await madeOnClaude(engine, "Fennimore");
    await inItsChat(page, "Fennimore");
    await chatHolds(page, engine, botId, ASKED, "Send a message to start");
    expect(creates.ids).toHaveLength(1);
    await engine.close();
    recordHolds(engine, "Fennimore", botId, ASKED);
  } finally {
    await engine.remove();
  }
});

test("#3734: a refused first request stays offered to its bot after another bot is made with nothing to send", async ({
  page,
}) => {
  const engine = await startAccountsEngine({ claude: true, codex: true });
  try {
    const attempts = await refuseFirstSetup(page);
    const url = await engine.openAsOwner(page);
    await makeBot(url, "Ostrel");
    const dialog = await toRunsOn(page, "Pellucid");
    await request(page).fill(ASKED);
    await dialog.getByTestId("create").click();
    await expect(dialog).toHaveCount(0);
    const botId = await madeOnClaude(engine, "Pellucid");
    const retry = page.getByRole("button", { name: "Ask Pellucid", exact: true });
    await inItsChat(page, "Pellucid");
    await expect(retry).toBeVisible();

    // Another bot, made with the request left blank, opens with nothing.
    const next = await toRunsOn(page, "Bramwick");
    await next.getByTestId("create").click();
    await expect(next).toHaveCount(0);
    await inItsChat(page, "Bramwick");
    await expect(
      page.getByTestId("transcript").getByRole("heading", { name: "Nothing here yet" }),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: /^Ask / })).toHaveCount(0);

    // The first bot still offers its request, and it goes once, to it.
    await listed(page, "Pellucid").click();
    await inItsChat(page, "Pellucid");
    await expect(retry).toBeVisible();
    await expect(page.getByTestId("transcript")).toContainText(ASKED);
    await retry.click();
    await chatHolds(page, engine, botId, ASKED, "Send a message to start");
    expect(attempts).toHaveLength(2);
    expect(attempts[1]?.text).toBe(ASKED);
  } finally {
    await engine.remove();
  }
});

test("#3933: a refused first request stays offered to its bot after another bot is asked to set up", async ({
  page,
}) => {
  const engine = await startAccountsEngine({ claude: true, codex: true });
  try {
    const attempts = await refuseFirstSetup(page);
    const url = await engine.openAsOwner(page);
    await makeBot(url, "Ostrel");
    await makeBot(url, "Bramwick", null);
    const dialog = await toRunsOn(page, "Pellucid");
    await request(page).fill(ASKED);
    await dialog.getByTestId("create").click();
    await expect(dialog).toHaveCount(0);
    await madeOnClaude(engine, "Pellucid");
    const retry = page.getByRole("button", { name: "Ask Pellucid", exact: true });
    await inItsChat(page, "Pellucid");
    await expect(retry).toBeVisible();

    // Bramwick is given its first job, and asked to set up for it.
    await listed(page, "Bramwick").click();
    await inItsChat(page, "Bramwick");
    await page.getByTestId("job-line").getByRole("button", { name: "Set what it's for" }).click();
    const job = page.getByRole("textbox", { name: "What Bramwick is for" });
    await job.fill(JOB);
    await job.press("Enter");
    await page
      .getByTestId("setup-line")
      .getByRole("button", { name: "Ask Bramwick to set up" })
      .click();
    await expect.poll(() => engine.turns.map((each) => each.agent)).toEqual(["codex"]);
    expect(attempts.map((each) => each.text)).toEqual([ASKED, QUIET_SETUP_ASK]);

    // Pellucid still offers its request, and it goes once, to it.
    await listed(page, "Pellucid").click();
    await inItsChat(page, "Pellucid");
    await expect(page.getByTestId("transcript")).toContainText(ASKED);
    await retry.click();
    await expect(page.getByTestId("transcript").locator('.msg[data-role="user"]')).toHaveText([
      ASKED,
    ]);
    await expect
      .poll(() => engine.turns.filter((each) => each.agent === "claude").map((each) => each.text))
      .toEqual([ASKED]);
    expect(attempts).toHaveLength(3);
  } finally {
    await engine.remove();
  }
});

const NEW_JOB = "Keeps my reading list.";

/**
 * Pellucid's first request refused, and Pellucid then asked to set up for a job of its own, its
 * first since its Personality was cleared. Ends at the press of that ask.
 */
async function askedToSetUpAfterRefusal(page: Page, engine: AccountsEngine) {
  await makeBot(await engine.openAsOwner(page), "Ostrel");
  const dialog = await toRunsOn(page, "Pellucid");
  await request(page).fill(ASKED);
  await dialog.getByTestId("create").click();
  await expect(dialog).toHaveCount(0);
  const botId = await madeOnClaude(engine, "Pellucid");
  await inItsChat(page, "Pellucid");
  await expect(page.getByRole("button", { name: "Ask Pellucid", exact: true })).toBeVisible();
  const soul = (await engine.owner.read("bot.file", { botId, name: "SOUL.md" })) as {
    hash: string;
  };
  await engine.owner.call("bot.file.write", { botId, name: "SOUL.md", text: "", hash: soul.hash });

  // Its chat opened again reads that it has no job.
  await listed(page, "Ostrel").click();
  await inItsChat(page, "Ostrel");
  await listed(page, "Pellucid").click();
  await inItsChat(page, "Pellucid");
  await page.getByTestId("job-line").getByRole("button", { name: "Set what it's for" }).click();
  const job = page.getByRole("textbox", { name: "What Pellucid is for" });
  await job.fill(NEW_JOB);
  await job.press("Enter");
  await page
    .getByTestId("setup-line")
    .getByRole("button", { name: "Ask Pellucid to set up" })
    .click();
}

for (const refused of [false, true])
  test(`#4436: a refused first request stays offered, with its words, once its own bot is asked to set up${refused ? " and that is refused too" : ""}, and goes once`, async ({
    page,
  }) => {
    const engine = await startAccountsEngine({ claude: true, codex: true });
    try {
      const attempts = await refuseFirstSetup(page, refused ? 2 : 1);
      await askedToSetUpAfterRefusal(page, engine);
      const setUp = QUIET_SETUP_ASK;
      await expect.poll(() => attempts.map((each) => each.text)).toEqual([ASKED, setUp]);
      const transcript = page.getByTestId("transcript");
      const line = page.getByTestId("request-line");
      if (refused) {
        await expect(page.getByTestId("setup-line")).toContainText(
          "Couldn't send it, so Pellucid wasn't asked.",
        );
        await expect(transcript).toContainText(ASKED);
      } else {
        // Its answer is in the chat, and the request waits above the composer.
        await expect(transcript.getByText(REPLY, { exact: true })).toHaveCount(1);
        await expect(line).toContainText("Your first request to Pellucid wasn't sent.");
        await expect(line).toContainText(ASKED);
        await picture(page, "first-request-kept-after-set-up", { widths: true });
      }

      const retry = page.getByRole("button", { name: "Ask Pellucid", exact: true });
      await retry.click();
      const went = refused ? [ASKED] : [setUp, ASKED];
      await expect.poll(() => engine.turns.map((each) => each.text)).toEqual(went);
      await expect(transcript.locator('.msg[data-role="user"]').last()).toHaveText(ASKED);
      await expect(retry).toHaveCount(0);
      await expect(line).toHaveCount(0);
      expect(attempts.map((each) => each.text)).toEqual([ASKED, setUp, ASKED]);
    } finally {
      await engine.remove();
    }
  });

test("#4436: a first request kept after its bot is asked to set up goes for good once it is taken away, and nothing is sent", async ({
  page,
}) => {
  const engine = await startAccountsEngine({ claude: true, codex: true });
  try {
    const attempts = await refuseFirstSetup(page);
    await askedToSetUpAfterRefusal(page, engine);
    const line = page.getByTestId("request-line");
    await line.getByRole("button", { name: "Not now" }).click();
    await expect(line).toHaveCount(0);
    await listed(page, "Ostrel").click();
    await inItsChat(page, "Ostrel");
    await listed(page, "Pellucid").click();
    await inItsChat(page, "Pellucid");
    await expect(page.getByTestId("transcript").getByText(REPLY, { exact: true })).toHaveCount(1);
    await expect(line).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Ask Pellucid", exact: true })).toHaveCount(0);
    expect(attempts.map((each) => each.text)).toEqual([ASKED, QUIET_SETUP_ASK]);
  } finally {
    await engine.remove();
  }
});

/**
 * The window's bridge with the first Create's answer, the bot made, held back until `release()`.
 * `ids`: each Create's name and the id it went under. `asks`: each first request as the page sent
 * it, the first of them refused with `refuseAsk`. From `holdList()` until `releaseList()` the
 * window hears of no change on the engine, so a bot made meanwhile isn't listed.
 */
async function holdFirstAnswer(page: Page, { refuseAsk = false } = {}) {
  const ids: { name: string; id: string | undefined }[] = [];
  const asks: string[] = [];
  const accepted: string[] = [];
  let release: (() => void) | undefined;
  let changes: (() => void)[] | null = null;
  await page.routeWebSocket(/\/bridge(\?|$)/, (ws: WebSocketRoute) => {
    const server = ws.connectToServer();
    const creates = new Set<string>();
    const sending = new Map<string, string>();
    ws.onMessage((message) => {
      const sent = JSON.parse(String(message)) as BridgeClientMessage;
      if (sent.command.type === "createBot") {
        creates.add(sent.id);
        ids.push({ name: sent.command.name, id: sent.command.commandId });
      }
      if (sent.command.type === "sendSetupMessage") {
        asks.push(sent.command.text);
        sending.set(sent.id, sent.command.text);
        if (refuseAsk && asks.length === 1) {
          const refused: BridgeServerMessage = {
            type: "result",
            id: sent.id,
            ok: false,
            error: "The scripted host refused this first request.",
          };
          return ws.send(JSON.stringify(refused));
        }
      }
      server.send(message);
    });
    server.onMessage((message) => {
      const answered = JSON.parse(String(message)) as BridgeServerMessage;
      if (answered.type === "result" && answered.ok) {
        const text = sending.get(answered.id);
        if (text !== undefined) accepted.push(text);
      }
      if (answered.type === "result" && creates.has(answered.id) && release === undefined) {
        release = () => ws.send(message);
        return;
      }
      if (answered.type !== "result" && changes) return void changes.push(() => ws.send(message));
      ws.send(message);
    });
  });
  return {
    ids,
    asks,
    accepted,
    held: () => release !== undefined,
    release: () => release!(),
    holdList: () => void (changes = []),
    releaseList: () => {
      const held = changes ?? [];
      changes = null;
      for (const send of held) send();
    },
  };
}

/**
 * Create and ask on `one` for `name`, its answer held until the window is on `two`, then New bot
 * closed there: nothing could finish the Create yet. Returns the bot `one` made.
 */
async function answeredOnTheOther(
  page: Page,
  one: AccountsEngine,
  two: AccountsEngine,
  answers: Awaited<ReturnType<typeof holdFirstAnswer>>,
  name: string,
) {
  const dialog = await toRunsOn(page, name);
  await request(page).fill(ASKED);
  await dialog.getByTestId("create").click();
  const botId = await madeOnClaude(one, name);
  await expect.poll(answers.held).toBe(true);
  await one.reconnect(two.address);
  await expect(listed(page, "Wexford")).toBeVisible();
  answers.release();
  if (await dialog.isVisible())
    await expect(dialog.getByTestId("create")).not.toHaveText("Creating…");
  await closeAfterSwitch(dialog);
  return botId;
}

/** The bot `botId` on `engine` removed and another made under its id, out of the window's sight. */
async function madeAgainUnderItsId(engine: AccountsEngine, botId: string, name: string) {
  const made = engine.owner.bot(botId)!.createdAt;
  await engine.owner.command("bot.remove", { botId, stopWork: true });
  await expect.poll(() => engine.owner.bot(botId)?.status).toBe("removed");
  await engine.owner.command("bot.purge", { botId });
  await expect.poll(() => engine.owner.bot(botId)).toBeUndefined();
  await engine.owner.command("bot.create", {
    name,
    agent: "codex",
    model: "default",
    job: "Keeps another list.",
  });
  await expect.poll(() => engine.owner.bot(botId)?.createdAt).toBeGreaterThan(made);
}

test("#3734: a refused first request is never offered to a bot made again under its bot's id while the window was away", async ({
  page,
}) => {
  const one = await startAccountsEngine({ claude: true, codex: true });
  const two = await startAccountsEngine({ claude: true, codex: true });
  try {
    const attempts = await refuseFirstSetup(page);
    await makeBot(await two.openAsOwner(await page.context().newPage()), "Wexford");
    await makeBot(await one.openAsOwner(page), "Ostrel");
    const dialog = await toRunsOn(page, "Kestrin");
    await request(page).fill(ASKED);
    await dialog.getByTestId("create").click();
    await expect(dialog).toHaveCount(0);
    const botId = await madeOnClaude(one, "Kestrin");
    const retry = page.getByRole("button", { name: "Ask Kestrin", exact: true });
    await inItsChat(page, "Kestrin");
    await expect(retry).toBeVisible();

    // While the window is on another engine, Kestrin is removed and another made under its id.
    await one.reconnect(two.address);
    await expect(listed(page, "Wexford")).toBeVisible();
    await madeAgainUnderItsId(one, botId, "Kestrin");
    await one.reconnect();
    await expect(listed(page, "Ostrel")).toBeVisible();
    await listed(page, "Kestrin").click();
    await inItsChat(page, "Kestrin");
    await expect(page.getByTestId("composer-input")).toBeEditable();
    await expect(page.getByTestId("transcript").getByRole("heading", { level: 2 })).toBeVisible();
    // The new Kestrin is offered nothing of the first one's request, and is sent nothing.
    await expect(retry).toHaveCount(0);
    expect(await page.getByTestId("transcript").innerText()).not.toContain(ASKED);
    expect(attempts).toHaveLength(1);
    expect(one.turns).toHaveLength(0);
  } finally {
    await two.remove();
    await one.remove();
  }
});

// The owner keeps one app window as its host moves between two scripted engines. A Create whose
// answer comes once the window has left the engine it was sent to finishes once it is back.
test("#3931: a Create answered after a switch to another engine finishes once the window is back: one bot, its request sent once, and New bot empty on both", async ({
  page,
}) => {
  const one = await startAccountsEngine({ claude: true, codex: true });
  const two = await startAccountsEngine({ claude: true, codex: true });
  try {
    const answers = await holdFirstAnswer(page);
    await makeBot(await two.openAsOwner(await page.context().newPage()), "Wexford");
    await makeBot(await one.openAsOwner(page), "Ostrel");
    const botId = await answeredOnTheOther(page, one, two, answers, "Loxley");
    // The other engine is sent nothing of it, and its New bot is a new one.
    await opensEmpty(page);
    expect(answers.ids).toHaveLength(1);
    expect(one.turns).toEqual([]);

    // Back on its engine, the same Create goes again under its id, and finishes as pressed.
    await one.reconnect();
    await expect.poll(() => one.turns.map((each) => each.text)).toEqual([ASKED]);
    expect(answers.ids).toHaveLength(2);
    expect(answers.ids[1]).toEqual(answers.ids[0]);
    await listed(page, "Loxley").click();
    await inItsChat(page, "Loxley");
    await chatHolds(page, one, botId, ASKED);
    await opensEmpty(page);
    expect(answers.ids).toHaveLength(2);
    expect(answers.asks).toEqual([ASKED]);
    expect(two.owner.state.bots.map((each) => each.name)).toEqual(["Wexford"]);
    expect(two.turns).toEqual([]);
    await one.close();
    recordHolds(one, "Loxley", botId, ASKED);
  } finally {
    await two.remove();
    await one.remove();
  }
});

/**
 * New bot closed after the host moved the window to another engine, once that engine's bots are
 * listed. Until they are, the window may show the connection screen in the shell's place, and New
 * bot goes with it: then there is nothing to close.
 */
async function closeAfterSwitch(dialog: Locator) {
  if (await dialog.isVisible())
    await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await expect(dialog).toHaveCount(0);
}

// First setup hands nothing to New bot: its Create finishes once the window is back, and New bot
// opens with its own draft, empty or as the person left it.
for (const drafted of [false, true])
  test(`#3931: first setup answered after a switch to another engine finishes once the window is back: one bot, its request sent once, and New bot opens with its own draft${drafted ? ", as it was left" : ", empty"}`, async ({
    page,
  }) => {
    const one = await startAccountsEngine({ claude: true, codex: true });
    const two = await startAccountsEngine({ claude: true, codex: true });
    try {
      const answers = await holdFirstAnswer(page);
      await makeBot(await two.openAsOwner(await page.context().newPage()), "Wexford");
      await one.openAsOwner(page);
      if (drafted) {
        // A New bot draft of the person's own, on the other engine, before first setup.
        await one.reconnect(two.address);
        await expect(listed(page, "Wexford")).toBeVisible();
        const theirs = await toRunsOn(page, "Wrenna");
        await request(page).fill(EDITED);
        await theirs.getByRole("button", { name: "Close", exact: true }).click();
        await expect(theirs).toHaveCount(0);
        // Back on the engine with no bot yet, the first run opens by itself again.
        await one.reconnect();
      }
      const dialog = await toFirstSetup(page, "Sunniva");
      await request(page).fill(ASKED);
      await dialog.getByTestId("create").click();
      const botId = await madeOnClaude(one, "Sunniva");
      await expect.poll(answers.held).toBe(true);
      await one.reconnect(two.address);
      await expect(listed(page, "Wexford")).toBeVisible();
      answers.release();
      await closeAfterSwitch(dialog);

      // Back on its engine, first setup finishes: its bot is sent its request. New bot is its own.
      await one.reconnect();
      await expect(listed(page, "Sunniva")).toBeVisible();
      await expect.poll(() => one.turns.map((each) => each.text)).toEqual([ASKED]);
      await expect(page.getByTestId("composer-input")).toBeEditable();
      await page.keyboard.press("ControlOrMeta+n");
      const name = dialog.getByRole("textbox", { name: "Name" });
      if (drafted) {
        await expect(dialog.getByRole("heading", { name: "Runs on" })).toBeVisible();
        await expect(request(page)).toHaveValue(EDITED);
        await dialog.getByRole("button", { name: "Back to the picture" }).click();
        await expect(name).toHaveValue("Wrenna");
      } else {
        await expect(dialog.getByRole("heading", { name: "New bot" })).toBeVisible();
        await expect(name).toHaveValue("");
        await expect(dialog.getByRole("textbox", { name: "What is it for?" })).toHaveValue("");
        await name.fill("Wrenna");
        await dialog.getByRole("textbox", { name: "What is it for?" }).fill(JOB);
        await dialog.getByRole("button", { name: "Next" }).click();
        await expect(request(page)).toHaveValue("");
      }
      await dialog.getByRole("button", { name: "Close", exact: true }).click();
      await expect(dialog).toHaveCount(0);
      expect(answers.ids.map((each) => each.name)).toEqual(["Sunniva", "Sunniva"]);
      expect(answers.ids[1]).toEqual(answers.ids[0]);
      await listed(page, "Sunniva").click();
      await inItsChat(page, "Sunniva");
      await chatHolds(page, one, botId, ASKED);
      expect(answers.asks).toEqual([ASKED]);
      expect(two.turns).toHaveLength(0);
      await one.close();
      recordHolds(one, "Sunniva", botId, ASKED);
    } finally {
      await two.remove();
      await one.remove();
    }
  });

/** New bot closed by its Close, with the Create it sent still waiting. */
async function closeWhileCreating(dialog: Locator) {
  await expect(dialog.getByTestId("create")).toHaveText("Creating…");
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await expect(dialog).toHaveCount(0);
}

/** New bot opened now is a new one: nothing of the bot made before is left in it. */
async function opensEmpty(page: Page) {
  await expect(page.getByTestId("composer-input")).toBeEditable();
  await page.keyboard.press("ControlOrMeta+n");
  const dialog = page.getByTestId("new-bot");
  await expect(dialog.getByRole("heading", { name: "New bot" })).toBeVisible();
  await expect(dialog.getByRole("textbox", { name: "Name" })).toHaveValue("");
  await expect(dialog.getByRole("textbox", { name: "What is it for?" })).toHaveValue("");
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await expect(dialog).toHaveCount(0);
}

test("#3932: New bot closed while its Create waits: once the bot is made its request is sent once, and the open chat stays open", async ({
  page,
}) => {
  const engine = await startAccountsEngine({ claude: true, codex: true });
  try {
    const answers = await holdFirstAnswer(page);
    const url = await engine.openAsOwner(page);
    await makeBot(url, "Ostrel");
    const dialog = await toRunsOn(page, "Tamsin");
    await request(page).fill(ASKED);
    await dialog.getByTestId("create").click();
    const botId = await madeOnClaude(engine, "Tamsin");
    await expect.poll(answers.held).toBe(true);
    await closeWhileCreating(dialog);
    await inItsChat(page, "Ostrel");
    expect(engine.turns).toEqual([]);

    // The answer comes: the request goes to Tamsin, whose chat was never opened.
    answers.release();
    await expect
      .poll(() => engine.turns.map((each) => [each.agent, each.text]))
      .toEqual([["claude", ASKED]]);
    await inItsChat(page, "Ostrel");
    await opensEmpty(page);

    await listed(page, "Tamsin").click();
    await inItsChat(page, "Tamsin");
    await chatHolds(page, engine, botId, ASKED);
    await expect(page.getByRole("button", { name: "Ask Tamsin", exact: true })).toHaveCount(0);
    expect(answers.ids).toHaveLength(1);
    await engine.close();
    recordHolds(engine, "Tamsin", botId, ASKED);
  } finally {
    await engine.remove();
  }
});

test("#3932: New bot closed and the connection lost before its Create's answer comes: the request waits, and goes once on the next connection", async ({
  page,
}) => {
  const engine = await startAccountsEngine({ claude: true, codex: true });
  try {
    const answers = await holdFirstAnswer(page);
    const url = await engine.openAsOwner(page);
    await makeBot(url, "Ostrel");
    const dialog = await toRunsOn(page, "Tamsin");
    await request(page).fill(ASKED);
    await dialog.getByTestId("create").click();
    const botId = await madeOnClaude(engine, "Tamsin");
    await expect.poll(answers.held).toBe(true);
    await closeWhileCreating(dialog);
    await expect(listed(page, "Tamsin")).toBeVisible();

    // The answer reaches the window while its engine can't be reached.
    engine.drop();
    await expect(page.locator('.app[data-connection="lost"]')).toHaveCount(1);
    answers.release();
    await page.evaluate(() => new Promise(requestAnimationFrame));
    engine.redial();
    await expect
      .poll(() => engine.turns.map((each) => [each.agent, each.text]))
      .toEqual([["claude", ASKED]]);
    await inItsChat(page, "Ostrel");
    await listed(page, "Tamsin").click();
    await inItsChat(page, "Tamsin");
    await chatHolds(page, engine, botId, ASKED);
    await expect(page.getByRole("button", { name: "Ask Tamsin", exact: true })).toHaveCount(0);
    expect(answers.asks).toEqual([ASKED]);
    expect(answers.ids).toHaveLength(1);
    await engine.close();
    recordHolds(engine, "Tamsin", botId, ASKED);
  } finally {
    await engine.remove();
  }
});

test("#3932: New bot closed while its Create waits: a request refused once the bot is made is offered in its chat, and goes once pressed", async ({
  page,
}) => {
  const engine = await startAccountsEngine({ claude: true, codex: true });
  try {
    const answers = await holdFirstAnswer(page, { refuseAsk: true });
    const url = await engine.openAsOwner(page);
    await makeBot(url, "Ostrel");
    const dialog = await toRunsOn(page, "Tamsin");
    await request(page).fill(ASKED);
    await dialog.getByTestId("create").click();
    const botId = await madeOnClaude(engine, "Tamsin");
    await expect.poll(answers.held).toBe(true);
    await closeWhileCreating(dialog);
    answers.release();
    await expect.poll(() => answers.asks).toEqual([ASKED]);

    await listed(page, "Tamsin").click();
    await inItsChat(page, "Tamsin");
    await expect(page.getByTestId("transcript")).toContainText(ASKED);
    expect(engine.turns).toEqual([]);
    await page.getByRole("button", { name: "Ask Tamsin", exact: true }).click();
    await chatHolds(page, engine, botId, ASKED);
    expect(answers.asks).toEqual([ASKED, ASKED]);
  } finally {
    await engine.remove();
  }
});

test("#3932: New bot closed while a plain Create waits: nothing is sent, and the words wait in the new bot's message field", async ({
  page,
}) => {
  const engine = await startAccountsEngine({ claude: true, codex: true });
  try {
    const answers = await holdFirstAnswer(page);
    const url = await engine.openAsOwner(page);
    await makeBot(url, "Ostrel");
    const dialog = await toRunsOn(page, "Tamsin");
    await request(page).fill(ASKED);
    await dialog.getByTestId("create-only").click();
    const botId = await madeOnClaude(engine, "Tamsin");
    await expect.poll(answers.held).toBe(true);
    await closeWhileCreating(dialog);
    answers.release();

    await listed(page, "Tamsin").click();
    await inItsChat(page, "Tamsin");
    await expect(page.getByTestId("composer-input")).toHaveValue(ASKED);
    await chatHolds(page, engine, botId, null);
    await opensEmpty(page);
    await engine.close();
    recordHolds(engine, "Tamsin", botId, null);
  } finally {
    await engine.remove();
  }
});

for (const first of ["answer", "list"] as const)
  test(`#3932: New bot closed while its Create waits and opened again finishes that Create when ${first === "answer" ? "its answer comes before the bot is listed" : "the bot is listed before its answer comes"}: one bot, its chat open, its request sent once`, async ({
    page,
  }) => {
    const engine = await startAccountsEngine({ claude: true, codex: true });
    try {
      const answers = await holdFirstAnswer(page);
      const url = await engine.openAsOwner(page);
      await makeBot(url, "Ostrel");
      const dialog = await toRunsOn(page, "Tamsin");
      await request(page).fill(ASKED);
      answers.holdList();
      await dialog.getByTestId("create").click();
      const botId = await madeOnClaude(engine, "Tamsin");
      await expect.poll(answers.held).toBe(true);
      await closeWhileCreating(dialog);
      await page.keyboard.press("ControlOrMeta+n");
      await expect(dialog.getByTestId("create-unconfirmed")).toHaveText(unconfirmedWords("Tamsin"));
      await expect(listed(page, "Tamsin")).toHaveCount(0);
      expect(answers.ids).toHaveLength(1);

      // Either one alone finishes it, by the same Create sent again under its id.
      if (first === "answer") answers.release();
      else answers.releaseList();
      await expect(dialog).toHaveCount(0);
      expect(answers.ids).toHaveLength(2);
      expect(answers.ids[1]).toEqual(answers.ids[0]);
      if (first === "answer") answers.releaseList();
      else answers.release();

      await inItsChat(page, "Tamsin");
      await chatHolds(page, engine, botId, ASKED);
      expect(answers.ids).toHaveLength(2);
      await engine.close();
      recordHolds(engine, "Tamsin", botId, ASKED);
    } finally {
      await engine.remove();
    }
  });

test("#3932: first setup closed while its starters are added still sends the first bot its request, once", async ({
  page,
}) => {
  const engine = await startAccountsEngine({ claude: true, codex: true });
  try {
    const creates = await routeCreates(page, (_, name) => ({
      as: name === "Sol" ? "held" : "go",
    }));
    await engine.openAsOwner(page);
    const dialog = await toFirstSetup(page, "Tamsin");
    await dialog
      .getByRole("group", { name: "Add starter bots too" })
      .getByRole("checkbox", { name: /^Sol\b/ })
      .check();
    await request(page).fill(ASKED);
    await dialog.getByTestId("create").click();
    await expect.poll(() => creates.names).toEqual(["Tamsin", "Sol"]);
    const botId = await madeOnClaude(engine, "Tamsin");
    expect(engine.turns).toEqual([]);
    await dialog.getByRole("button", { name: "Close", exact: true }).click();
    await expect(dialog).toHaveCount(0);

    await expect.poll(() => engine.turns.map((each) => each.text)).toEqual([ASKED]);
    creates.release();
    await expect.poll(() => engine.owner.state.bots.map((each) => each.name)).toContain("Sol");
    await listed(page, "Tamsin").click();
    await inItsChat(page, "Tamsin");
    await chatHolds(page, engine, botId, ASKED);
    await engine.close();
    recordHolds(engine, "Tamsin", botId, ASKED);
  } finally {
    await engine.remove();
  }
});

/**
 * The window's bridge with the answer to the first Create for each name in `held` kept back until
 * `release(name)` gives it, or, with `failure`, says in its place that the engine didn't confirm
 * it. `names`: the bot each Create was for; `ids`: the id each went under.
 */
async function holdAnswers(page: Page, held: readonly string[]) {
  const names: string[] = [];
  const ids: (string | undefined)[] = [];
  const releases = new Map<string, (failure: boolean) => void>();
  await page.routeWebSocket(/\/bridge(\?|$)/, (ws: WebSocketRoute) => {
    const server = ws.connectToServer();
    const holding = new Map<string, string>();
    ws.onMessage((message) => {
      const sent = JSON.parse(String(message)) as BridgeClientMessage;
      if (sent.command.type === "createBot") {
        const { name, commandId } = sent.command;
        if (held.includes(name) && !names.includes(name)) holding.set(sent.id, name);
        names.push(name);
        ids.push(commandId);
      }
      server.send(message);
    });
    server.onMessage((message) => {
      const answered = JSON.parse(String(message)) as BridgeServerMessage;
      const name = answered.type === "result" ? holding.get(answered.id) : undefined;
      if (answered.type !== "result" || name === undefined) return ws.send(message);
      holding.delete(answered.id);
      const failed: BridgeServerMessage = {
        type: "result",
        id: answered.id,
        ok: false,
        error: NOT_CONFIRMED,
      };
      releases.set(name, (failure) => ws.send(failure ? JSON.stringify(failed) : message));
    });
  });
  return {
    names,
    ids,
    held: (name: string) => releases.has(name),
    release: (name: string, failure = false) => releases.get(name)!(failure),
  };
}

for (const failure of [false, true])
  test(`#3931: a Create left on one engine, its late ${failure ? "failure" : "answer"} come since, and one pressed on another each finish on their own: one bot there, its request sent once`, async ({
    page,
  }) => {
    const one = await startAccountsEngine({ claude: true, codex: true });
    const two = await startAccountsEngine({ claude: true, codex: true });
    try {
      const answers = await holdAnswers(page, ["Wrenna", "Loxley"]);
      await makeBot(await two.openAsOwner(await page.context().newPage()), "Wexford");
      await makeBot(await one.openAsOwner(page), "Ostrel");
      const dialog = await toRunsOn(page, "Wrenna");
      await request(page).fill(EDITED);
      await dialog.getByTestId("create").click();
      await expect.poll(() => answers.held("Wrenna")).toBe(true);
      await one.reconnect(two.address);
      await expect(listed(page, "Wexford")).toBeVisible();
      await closeAfterSwitch(dialog);

      // New bot on the other engine: a Create of its own, under an id of its own.
      await toRunsOn(page, "Loxley");
      await request(page).fill(ASKED);
      await dialog.getByTestId("create").click();
      await expect.poll(() => answers.held("Loxley")).toBe(true);
      expect(answers.names).toEqual(["Wrenna", "Loxley"]);
      expect(answers.ids[1]).not.toBe(answers.ids[0]);

      // The older Create's answer lands first, and changes nothing here; then the newer one's.
      answers.release("Wrenna", failure);
      answers.release("Loxley");
      await expect(dialog).toHaveCount(0);
      await inItsChat(page, "Loxley");
      await expect(page.getByTestId("transcript").locator('.msg[data-role="user"]')).toHaveText([
        ASKED,
      ]);
      await expect.poll(() => two.turns.map((each) => each.text)).toEqual([ASKED]);
      expect(answers.names).toEqual(["Wrenna", "Loxley"]);
      expect(one.turns).toEqual([]);

      // Back on its engine, the older one finishes there, under its id.
      await one.reconnect();
      await expect(listed(page, "Wrenna")).toBeVisible();
      await expect.poll(() => one.turns.map((each) => each.text)).toEqual([EDITED]);
      expect(answers.names).toEqual(["Wrenna", "Loxley", "Wrenna"]);
      expect(answers.ids[2]).toBe(answers.ids[0]);
      await madeOnClaude(one, "Wrenna");
      expect(one.owner.state.bots.map((each) => each.name).toSorted()).toEqual([
        "Ostrel",
        "Wrenna",
      ]);
      expect(two.turns).toHaveLength(1);
    } finally {
      await two.remove();
      await one.remove();
    }
  });

test("#3931: a Create whose answer is lost with New bot closed finishes by itself: one bot, its request sent once, and the open chat stays open", async ({
  page,
}) => {
  const engine = await startAccountsEngine({ claude: true, codex: true });
  try {
    const answers = await holdAnswers(page, ["Tamsin"]);
    const url = await engine.openAsOwner(page);
    await makeBot(url, "Ostrel");
    const dialog = await toRunsOn(page, "Tamsin");
    await request(page).fill(ASKED);
    await dialog.getByTestId("create").click();
    const botId = await madeOnClaude(engine, "Tamsin");
    await expect.poll(() => answers.held("Tamsin")).toBe(true);
    await closeWhileCreating(dialog);
    expect(answers.names).toEqual(["Tamsin"]);

    answers.release("Tamsin", true);
    await expect.poll(() => engine.turns.map((each) => each.text)).toEqual([ASKED]);
    expect(answers.names).toEqual(["Tamsin", "Tamsin"]);
    expect(answers.ids[1]).toBe(answers.ids[0]);
    await inItsChat(page, "Ostrel");
    await expect(page.getByTestId("rail-notice")).toHaveCount(0);
    await opensEmpty(page);
    await listed(page, "Tamsin").click();
    await inItsChat(page, "Tamsin");
    await chatHolds(page, engine, botId, ASKED);
    await engine.close();
    recordHolds(engine, "Tamsin", botId, ASKED);
  } finally {
    await engine.remove();
  }
});

test("#3931: a Create whose bot was removed elsewhere before its answer came, with New bot closed, says the bot was made, then removed", async ({
  page,
}) => {
  const engine = await startAccountsEngine({ claude: true, codex: true });
  try {
    const answers = await holdAnswers(page, ["Tamsin"]);
    const url = await engine.openAsOwner(page);
    await makeBot(url, "Ostrel");
    const dialog = await toRunsOn(page, "Tamsin");
    await request(page).fill(ASKED);
    await dialog.getByTestId("create").click();
    const botId = await madeOnClaude(engine, "Tamsin");
    await expect.poll(() => answers.held("Tamsin")).toBe(true);
    await closeWhileCreating(dialog);
    await engine.owner.command("bot.remove", { botId, stopWork: true });
    await expect.poll(() => engine.owner.bot(botId)?.status).toBe("removed");

    // Its answer lost, the Create goes again by itself, and is answered with the bot since removed.
    answers.release("Tamsin", true);
    const notice = page.getByTestId("rail-notice");
    await expect(notice).toContainText("Tamsin was made, then removed.");
    await expect(notice).not.toContainText("Couldn't");
    await picture(page, "new-bot-removed-closed", { widths: true });
    expect(answers.ids).toEqual([answers.ids[0], answers.ids[0]]);
    await notice.getByRole("button", { name: "New bot" }).click();
    await expect(request(page)).toHaveValue(ASKED);
    expect(engine.turns).toEqual([]);
  } finally {
    await engine.remove();
  }
});

test("#3931: a Create that fails with New bot closed is said beside the bots, and New bot opens from there with what was typed", async ({
  page,
}) => {
  const engine = await startAccountsEngine({ claude: true, codex: true });
  try {
    const creates = await routeCreates(page, (turn) => ({ as: turn === 1 ? "held" : "go" }));
    const url = await engine.openAsOwner(page);
    await makeBot(url, "Ostrel");
    const dialog = await toRunsOn(page, "Tamsin");
    await request(page).fill(ASKED);
    // The first Create of Tamsin waits on its way; another Tamsin is made meanwhile, elsewhere.
    await dialog.getByTestId("create").click();
    await expect.poll(() => creates.names).toContain("Tamsin");
    await closeWhileCreating(dialog);
    await engine.owner.command("bot.create", {
      name: "Tamsin",
      agent: "codex",
      model: "default",
      job: "Keeps another list.",
    });
    await expect(listed(page, "Tamsin")).toBeVisible();
    creates.release();

    // The engine refuses it: that is said once, where a refused action is.
    const notice = page.getByTestId("rail-notice");
    await expect(notice).toContainText(
      "Couldn't create Tamsin. Another bot is already called Tamsin.",
    );
    await picture(page, "new-bot-failed-closed", { widths: true });
    await notice.getByRole("button", { name: "New bot" }).click();
    await expect(dialog.getByRole("heading", { name: "Runs on" })).toBeVisible();
    await expect(request(page)).toHaveValue(ASKED);
    await expect(dialog.getByTestId("create-unconfirmed")).toHaveCount(0);
    await dialog.getByRole("button", { name: "Back to the picture" }).click();
    await expect(dialog.getByRole("textbox", { name: "What is it for?" })).toHaveValue(JOB);
    const name = dialog.getByRole("textbox", { name: "Name" });
    await expect(name).toHaveValue("Tamsin");

    // Under another name it is a new Create, and its request goes once.
    await name.fill("Pellucid");
    await dialog.getByRole("button", { name: "Next" }).click();
    await subscription(page).click();
    await dialog.getByTestId("create").click();
    await expect(dialog).toHaveCount(0);
    const botId = await madeOnClaude(engine, "Pellucid");
    await inItsChat(page, "Pellucid");
    await chatHolds(page, engine, botId, ASKED);
    const [first, last] = [creates.names.indexOf("Tamsin"), creates.names.indexOf("Pellucid")];
    expect(creates.ids[last]).not.toBe(creates.ids[first]);
    expect(creates.names.filter((each) => each === "Tamsin")).toHaveLength(1);
  } finally {
    await engine.remove();
  }
});

test("#3931: a Create refused after a switch to another engine is said only once the window is back on its own, and never on the other one", async ({
  page,
}) => {
  const one = await startAccountsEngine({ claude: true, codex: true });
  const two = await startAccountsEngine({ claude: true, codex: true });
  try {
    const answers = await holdFirstAnswer(page);
    await makeBot(await two.openAsOwner(await page.context().newPage()), "Wexford");
    await makeBot(await one.openAsOwner(page), "Ostrel");
    const dialog = await toRunsOn(page, "Tamsin");
    await request(page).fill(ASKED);
    // Another Tamsin is made elsewhere before the window hears of it: the engine refuses this one.
    answers.holdList();
    await one.owner.command("bot.create", {
      name: "Tamsin",
      agent: "codex",
      model: "default",
      job: "Keeps another list.",
    });
    await dialog.getByTestId("create").click();
    await expect.poll(answers.held).toBe(true);
    await closeWhileCreating(dialog);
    answers.releaseList();
    await expect(listed(page, "Tamsin")).toBeVisible();

    // The refusal comes with the window on the other engine: nothing of it shows there.
    await one.reconnect(two.address);
    await expect(listed(page, "Wexford")).toBeVisible();
    answers.release();
    await opensEmpty(page);
    const notice = page.getByTestId("rail-notice");
    await expect(notice).toHaveCount(0);
    expect(answers.ids).toHaveLength(1);

    // Back on its own, the engine refuses it again under its id, and that is said.
    await one.reconnect();
    await expect(notice).toContainText(
      "Couldn't create Tamsin. Another bot is already called Tamsin.",
    );
    expect(answers.ids).toHaveLength(2);
    expect(answers.ids[1]).toEqual(answers.ids[0]);

    // Held open by the pointer, it still doesn't come along to the other engine.
    await notice.hover();
    await one.reconnect(two.address);
    await expect(listed(page, "Wexford")).toBeVisible();
    await expect(notice).toHaveCount(0);
    expect(one.turns).toEqual([]);
    expect(two.turns).toEqual([]);
  } finally {
    await two.remove();
    await one.remove();
  }
});

test("#3931: New bot opened from a refused Create's notice has what was typed for it, not the draft begun on another engine meanwhile", async ({
  page,
}) => {
  const one = await startAccountsEngine({ claude: true, codex: true });
  const two = await startAccountsEngine({ claude: true, codex: true });
  try {
    const answers = await holdFirstAnswer(page);
    await makeBot(await two.openAsOwner(await page.context().newPage()), "Wexford");
    await makeBot(await one.openAsOwner(page), "Ostrel");
    const dialog = await toRunsOn(page, "Tamsin");
    await request(page).fill(ASKED);
    // Another Tamsin is made elsewhere before the window hears of it: the engine refuses this one.
    answers.holdList();
    await one.owner.command("bot.create", {
      name: "Tamsin",
      agent: "codex",
      model: "default",
      job: "Keeps another list.",
    });
    await dialog.getByTestId("create").click();
    await expect.poll(answers.held).toBe(true);
    await closeWhileCreating(dialog);
    answers.releaseList();
    await expect(listed(page, "Tamsin")).toBeVisible();

    // On the other engine, another New bot is begun and left.
    await one.reconnect(two.address);
    await expect(listed(page, "Wexford")).toBeVisible();
    answers.release();
    await toRunsOn(page, "Juniper");
    await request(page).fill(EDITED);
    await dialog.getByRole("button", { name: "Close", exact: true }).click();
    await expect(dialog).toHaveCount(0);

    // Back on its own, the refusal is said, and New bot opened from there is Tamsin's.
    await one.reconnect();
    const notice = page.getByTestId("rail-notice");
    await expect(notice).toContainText(
      "Couldn't create Tamsin. Another bot is already called Tamsin.",
    );
    await notice.getByRole("button", { name: "New bot" }).click();
    await expect(request(page)).toHaveValue(ASKED);
    await dialog.getByRole("button", { name: "Back to the picture" }).click();
    await expect(dialog.getByRole("textbox", { name: "Name" })).toHaveValue("Tamsin");
  } finally {
    await two.remove();
    await one.remove();
  }
});

test("#3931: New bot left open through a switch to another engine says a refused Create only once the window is back on its own", async ({
  page,
}) => {
  const one = await startAccountsEngine({ claude: true, codex: true });
  const two = await startAccountsEngine({ claude: true, codex: true });
  try {
    const answers = await holdFirstAnswer(page);
    await makeBot(await two.openAsOwner(await page.context().newPage()), "Wexford");
    await makeBot(await one.openAsOwner(page), "Ostrel");
    const dialog = await toRunsOn(page, "Tamsin");
    // Another Tamsin is made elsewhere before the window hears of it: the engine refuses this one.
    answers.holdList();
    await one.owner.command("bot.create", {
      name: "Tamsin",
      agent: "codex",
      model: "default",
      job: "Keeps another list.",
    });
    await dialog.getByTestId("create").click();
    await expect.poll(answers.held).toBe(true);
    answers.releaseList();
    await expect(listed(page, "Tamsin")).toBeVisible();

    // The refusal comes with the window on the other engine: New bot stays as sent, and says nothing.
    const refused = dialog.getByText("Another bot is already called Tamsin.");
    await one.reconnect(two.address);
    await expect(listed(page, "Wexford")).toBeVisible();
    answers.release();
    await expect(dialog.getByTestId("create")).not.toHaveText("Creating…");
    await expect(refused).toHaveCount(0);
    await expect(dialog.getByRole("button", { name: "Back to the picture" })).toHaveCount(0);
    expect(answers.ids).toHaveLength(1);

    // Back on its own, the engine refuses it again under its id, and New bot says so.
    await one.reconnect();
    await expect(refused).toBeVisible();
    expect(answers.ids).toHaveLength(2);
    expect(answers.ids[1]).toEqual(answers.ids[0]);
  } finally {
    await two.remove();
    await one.remove();
  }
});

/**
 * The window's host with two machines, as the desktop app has them: this computer's, on
 * `localEngine`, and another one paired with it, on `remote`, the one the window is on. Each lists
 * a bot of its own: Wexford here, Ostrel there.
 */
async function twoMachines(page: Page, localEngine: AccountsEngine, remote: AccountsEngine) {
  await localEngine.owner.command("bot.create", {
    name: "Wexford",
    agent: "codex",
    model: "default",
    job: JOB,
  });
  await remote.owner.command("bot.create", {
    name: "Ostrel",
    agent: "codex",
    model: "default",
    job: JOB,
  });
  const local = (await startHostRuntime({
    kind: "web",
    displayName: "Clawtrate Web",
    version: "0.2.0",
    engine: { ...localEngine.address, dropped: () => {} },
  })) as EngineHostRuntime;
  const computers = await withOtherComputer({
    local,
    store: sealedComputerStore(join(localEngine.home, "paired"), null),
    open: (address) => new WebSocket(address) as unknown as EngineSocket,
    deviceName: "Clawtrate e2e",
  });
  const { code } = (await remote.owner.call("device.code.create", {})) as { code: string };
  expect(
    await computers.connect(engineLink(`127.0.0.1:${remote.address.port}`, code)),
  ).toMatchObject({ kind: "connected" });
  const token = createAccessToken();
  const host = startWebHost({
    runtime: {
      ...computers,
      session(policy) {
        const session = computers.session(policy);
        return {
          ...session,
          apply: ((asked: Parameters<BridgeSession["apply"]>[0]) =>
            isOtherComputerCommand(asked)
              ? answerOtherComputerCommand(asked, computers, () => true)
              : session.apply(asked)) as BridgeSession["apply"],
        };
      },
    },
    staticDir: process.env.CLAWTRATE_E2E_STATIC!,
    host: "127.0.0.1",
    port: 0,
    accessToken: token,
  });
  await new Promise<void>((resolve) => host.server.once("listening", resolve));
  const { port } = host.server.address() as AddressInfo;
  await page.goto(`http://127.0.0.1:${port}/?token=${token}`);
  await expect(listed(page, "Ostrel")).toBeVisible();
  return {
    computers,
    close: async () => {
      await host.close();
      await computers.stop();
      await local.stop();
    },
  };
}

/** The bot `name`, opened from the sidebar, with the window on the machine whose engine is `on`. */
async function openOn(
  page: Page,
  { computers }: Awaited<ReturnType<typeof twoMachines>>,
  name: string,
  on: AccountsEngine,
) {
  await listed(page, name).click();
  await expect.poll(() => computers.client.state.connection.gatewayId).toBe(on.address.engineId);
  await inItsChat(page, name);
  await expect(page.getByTestId("composer-input")).toBeEditable();
}

test("#3934: a refused first request is still offered to its bot after a change of machine and back, and goes once", async ({
  page,
}) => {
  const local = await startAccountsEngine({ claude: true, codex: true });
  const remote = await startAccountsEngine({ claude: true, codex: true });
  let machines: Awaited<ReturnType<typeof twoMachines>> | undefined;
  try {
    const attempts = await refuseFirstSetup(page);
    machines = await twoMachines(page, local, remote);
    const dialog = await toRunsOn(page, "Pellucid");
    await request(page).fill(ASKED);
    await dialog.getByTestId("create").click();
    await expect(dialog).toHaveCount(0);
    const botId = await madeOnClaude(remote, "Pellucid");
    const retry = page.getByRole("button", { name: "Ask Pellucid", exact: true });
    await inItsChat(page, "Pellucid");
    await expect(retry).toBeVisible();

    // The other machine's bot is offered nothing of it.
    await openOn(page, machines, "Wexford", local);
    await expect(
      page.getByTestId("transcript").getByRole("heading", { name: "Nothing here yet" }),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: /^Ask / })).toHaveCount(0);

    await openOn(page, machines, "Pellucid", remote);
    await expect(retry).toBeVisible();
    await expect(page.getByTestId("transcript")).toContainText(ASKED);
    expect(attempts).toHaveLength(1);
    await retry.click();
    await chatHolds(page, remote, botId, ASKED);
    const on = remote.address.engineId;
    expect(attempts).toEqual([
      { text: ASKED, on },
      { text: ASKED, on },
    ]);
    expect(local.turns).toEqual([]);
  } finally {
    await machines?.close();
    await remote.remove();
    await local.remove();
  }
});

test("#3934: words New bot left unsent for a bot are still put in its message field after a change of machine and back", async ({
  page,
}) => {
  const local = await startAccountsEngine({ claude: true, codex: true });
  const remote = await startAccountsEngine({ claude: true, codex: true });
  let machines: Awaited<ReturnType<typeof twoMachines>> | undefined;
  try {
    const answers = await holdFirstAnswer(page);
    machines = await twoMachines(page, local, remote);
    // New bot closed while its Create waits, then opened again, the request edited, and closed:
    // the press's request goes, and the edit waits in a chat not opened yet.
    const dialog = await toRunsOn(page, "Tamsin");
    await request(page).fill(ASKED);
    answers.holdList();
    await dialog.getByTestId("create").click();
    const botId = await madeOnClaude(remote, "Tamsin");
    await expect.poll(answers.held).toBe(true);
    await closeWhileCreating(dialog);
    await page.keyboard.press("ControlOrMeta+n");
    await expect(dialog.getByTestId("create-unconfirmed")).toBeVisible();
    await request(page).fill(EDITED);
    await dialog.getByRole("button", { name: "Close", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    answers.release();
    answers.releaseList();
    await expect.poll(() => answers.asks).toEqual([ASKED]);

    await openOn(page, machines, "Wexford", local);
    await expect(page.getByTestId("composer-input")).toHaveValue("");
    await openOn(page, machines, "Tamsin", remote);
    await expect(page.getByTestId("composer-input")).toHaveValue(EDITED);
    await chatHolds(page, remote, botId, ASKED);
    expect(answers.asks).toEqual([ASKED]);
    expect(local.turns).toEqual([]);
  } finally {
    await machines?.close();
    await remote.remove();
    await local.remove();
  }
});

test("#3931: New bot left open through a change of machine and back finishes the Create it sent: one bot, its chat open, its request sent once", async ({
  page,
}) => {
  const local = await startAccountsEngine({ claude: true, codex: true });
  const remote = await startAccountsEngine({ claude: true, codex: true });
  let machines: Awaited<ReturnType<typeof twoMachines>> | undefined;
  try {
    const answers = await holdFirstAnswer(page);
    machines = await twoMachines(page, local, remote);
    const { computers } = machines;
    const homes = computers.client.state.botHomes!;
    const there = homes.find(({ current }) => current)!;
    const here = homes.find(({ current }) => !current)!;
    const dialog = await toRunsOn(page, "Tamsin");
    await request(page).fill(ASKED);
    await dialog.getByTestId("create").click();
    const botId = await madeOnClaude(remote, "Tamsin");
    await expect.poll(answers.held).toBe(true);

    // The window goes to this computer under New bot, and the answer comes there.
    expect(computers.useBotHome(here.id)).toBe(true);
    const back = dialog.getByRole("button", { name: `Use ${there.name}`, exact: true });
    await expect(back).toBeVisible();
    answers.release();
    await expect(back).toBeVisible();
    expect(answers.ids).toHaveLength(1);
    expect(remote.turns).toEqual([]);

    // Back, the open dialog sends it again under its id and finishes as pressed.
    expect(computers.useBotHome(there.id)).toBe(true);
    await expect(dialog).toHaveCount(0);
    await inItsChat(page, "Tamsin");
    await chatHolds(page, remote, botId, ASKED);
    expect(answers.ids).toHaveLength(2);
    expect(answers.ids[1]).toEqual(answers.ids[0]);
    expect(answers.asks).toEqual([ASKED]);
    expect(local.owner.state.bots.map((each) => each.name)).toEqual(["Wexford"]);
    expect(local.turns).toEqual([]);
  } finally {
    await machines?.close();
    await remote.remove();
    await local.remove();
  }
});

test("#3931: a Create on another machine, New bot closed while it waits, finishes once that machine is opened: one bot, its request sent once", async ({
  page,
}) => {
  const local = await startAccountsEngine({ claude: true, codex: true });
  const remote = await startAccountsEngine({ claude: true, codex: true });
  let machines: Awaited<ReturnType<typeof twoMachines>> | undefined;
  try {
    const answers = await holdFirstAnswer(page);
    machines = await twoMachines(page, local, remote);
    const { computers } = machines;
    const dialog = await toRunsOn(page, "Tamsin");
    // This computer is chosen for the bot in New bot, which moves the window there.
    await dialog.getByRole("button", { name: /^Machine:/ }).click();
    await page
      .getByRole("menu", { name: "Machine" })
      .getByRole("menuitemradio", { name: "This Mac", exact: true })
      .click();
    await expect
      .poll(() => computers.client.state.connection.gatewayId)
      .toBe(local.address.engineId);
    await subscription(page).click();
    await expect(subscription(page)).toHaveAttribute("aria-checked", "true");
    await request(page).fill(ASKED);
    await dialog.getByTestId("create").click();
    const botId = await madeOnClaude(local, "Tamsin");
    await expect.poll(answers.held).toBe(true);

    // Closed, the window is back on the machine it came from, and the answer comes there.
    await closeWhileCreating(dialog);
    await expect
      .poll(() => computers.client.state.connection.gatewayId)
      .toBe(remote.address.engineId);
    await inItsChat(page, "Ostrel");
    answers.release();
    await opensEmpty(page);
    expect(answers.ids).toHaveLength(1);
    expect(local.turns).toEqual([]);

    await openOn(page, machines, "Wexford", local);
    await expect.poll(() => local.turns.map((each) => each.text)).toEqual([ASKED]);
    await inItsChat(page, "Wexford");
    expect(answers.ids).toHaveLength(2);
    expect(answers.ids[1]).toEqual(answers.ids[0]);
    await openOn(page, machines, "Tamsin", local);
    await chatHolds(page, local, botId, ASKED);
    expect(remote.owner.state.bots.map((each) => each.name)).toEqual(["Ostrel"]);
    expect(remote.turns).toEqual([]);
  } finally {
    await machines?.close();
    await remote.remove();
    await local.remove();
  }
});

// Each machine has its own subscriptions, so choosing one in New bot, Use included, starts the
// subscription, model and effort fresh there. The words stay.
test("#3734: Use for the machine a New bot draft was made on keeps its words, and its subscription and model start fresh", async ({
  page,
}) => {
  const local = await startAccountsEngine({ claude: true, codex: true });
  const remote = await startAccountsEngine(
    { claude: true, codex: true },
    { models: { claude: [STEADY, DEEP] } },
  );
  let machines: Awaited<ReturnType<typeof twoMachines>> | undefined;
  try {
    machines = await twoMachines(page, local, remote);
    const { computers } = machines;
    const there = computers.client.state.botHomes!.find(({ current }) => current)!;
    const dialog = await toRunsOn(page, "Wrenna");
    const model = dialog.getByTestId("model-select");
    // Chosen fresh, the subscription starts on the model its agent picks.
    const fresh = /Claude Code picks/;
    await expect(model).toHaveAccessibleName(fresh);
    await model.click();
    await page
      .getByRole("menu", { name: "Model" })
      .getByRole("menuitemradio", { name: /^Deep\b/ })
      .click();
    await expect(model).toHaveAccessibleName(/Deep/);
    await request(page).fill(ASKED);
    await dialog.getByRole("button", { name: "Close", exact: true }).click();

    // Settings › Computers moves the window to this computer.
    await page.keyboard.press("ControlOrMeta+,");
    const settings = settingsPage(page);
    await settings.getByRole("button", { name: "Computers", exact: true }).click();
    await settings.locator('[data-machine="here"] .mh-open').click();
    await settings
      .getByTestId("machine-away")
      .getByRole("button", { name: /^Switch/ })
      .click();
    await expect
      .poll(() => computers.client.state.connection.gatewayId)
      .toBe(local.address.engineId);
    // From its page back to the list, then out of Settings.
    await expect(async () => {
      if ((await settings.count()) > 0) await page.keyboard.press("Escape");
      await expect(settings).toHaveCount(0, { timeout: 500 });
    }).toPass({ timeout: 30_000 });
    // Both computers' bots are listed on either, so the chat open is what tells the window has moved.
    await inItsChat(page, "Wexford");
    await expect(page.getByTestId("composer-input")).toBeEditable();

    // New bot, and Use for the machine its draft was made on: the words stay, the choices don't.
    await page.keyboard.press("ControlOrMeta+n");
    await dialog.getByRole("button", { name: `Use ${there.name}`, exact: true }).click();
    await expect
      .poll(() => computers.client.state.connection.gatewayId)
      .toBe(remote.address.engineId);
    await expect(listed(page, "Ostrel")).toBeVisible();
    await expect(request(page)).toHaveValue(ASKED);
    await expect(subscription(page)).toHaveAttribute("aria-checked", "false");
    await subscription(page).click();
    await expect(subscription(page)).toHaveAttribute("aria-checked", "true");
    await expect(model).toHaveAccessibleName(fresh);
    await dialog.getByRole("button", { name: "Back to the picture" }).click();
    await expect(dialog.getByRole("textbox", { name: "Name" })).toHaveValue("Wrenna");
    await expect(dialog.getByRole("textbox", { name: "What is it for?" })).toHaveValue(JOB);
    expect(local.turns).toEqual([]);
    expect(remote.turns).toEqual([]);
  } finally {
    await machines?.close();
    await remote.remove();
    await local.remove();
  }
});

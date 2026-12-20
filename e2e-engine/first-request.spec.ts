// New bot's optional first request (#3734), through the app, on an engine of its own
// (accounts-engine.ts) with scripted agents. The bot's job, the first request and the chosen
// subscription stay apart: Create with the request left blank makes the bot and sends nothing;
// Create and ask with the example, edited, sends exactly that, once, to the new bot; and across a
// Create that never went and one whose answer was lost, the request and the subscription stay as
// they were, and the try after them makes one bot and sends one message. Each case reads what
// happened from the engine's shell while it runs, and from its record once it has stopped. With
// CLAWTRATE_FIRST_REQUEST_PICTURES set to a folder, New bot is saved there too: dark at 1440 wide
// and at phone width, then light.

import { expect, test, type Locator, type Page } from "@playwright/test";
import type { BridgeClientMessage, BridgeServerMessage } from "../packages/core/src/index.ts";
import {
  FIRST_REQUEST_EXAMPLE,
  requestLine,
  unconfirmedWords,
} from "../packages/ui/src/bots/first-request.ts";
import { REPLY, startAccountsEngine } from "./accounts-engine.ts";
import { command } from "./seed.ts";

type AccountsEngine = Awaited<ReturnType<typeof startAccountsEngine>>;

const PICTURES = process.env.CLAWTRATE_FIRST_REQUEST_PICTURES;
const JOB = "Keeps my notes in order.";
/** Claude Code's default subscription, chosen in each case: Codex is the engine's starting one. */
const CLAUDE = "claude:claude";

/** Once every motion on the page that ends has ended: a picture shows the still pose. */
async function settled(page: Page) {
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter((each) => Number.isFinite(each.effect?.getComputedTiming().endTime))
        .map((each) => each.finished.catch(() => undefined)),
    ),
  );
}

/**
 * New bot as it is now, saved when pictures are asked for: dark wide and narrow, then light. With
 * `show`, scrolled first so that part of it is in view.
 */
async function picture(page: Page, name: string, show?: Locator) {
  if (!PICTURES) return;
  const size = page.viewportSize()!;
  const theme = (to: string) =>
    page.evaluate((value) => (document.documentElement.dataset.theme = value), to);
  const was = await page.evaluate(() => document.documentElement.dataset.theme ?? "dark");
  for (const shade of ["dark", "light"]) {
    await theme(shade);
    for (const [width, height, label] of [
      [1440, 900, "1440"],
      [390, 844, "phone"],
    ] as const) {
      await page.setViewportSize({ width, height });
      if (show) await show.scrollIntoViewIfNeeded();
      await settled(page);
      await page.screenshot({ path: `${PICTURES}/${name}-${shade}-${label}.png` });
    }
  }
  await theme(was);
  await page.setViewportSize(size);
}

/** A bot made as New bot makes one, so the next New bot is not the first run's. */
async function makeBot(url: string, name: string) {
  await command<{ botId: string }>(url, ({ connection }) => ({
    type: "createBot",
    name,
    avatar: null,
    account: null,
    provider: "codex",
    model: "default",
    effort: null,
    job: "Keeps the other notes.",
    stamp: { gatewayId: connection.gatewayId, target: connection.target },
  }));
}

/** New bot, named, given its job, on its Runs on step with Claude Code's subscription chosen. */
async function toRunsOn(page: Page, name: string) {
  // ⌘N is the shell's once it can write, as the rail's New button is: pressed before, it's lost.
  await expect(page.getByTestId("composer-input")).toBeVisible();
  await page.keyboard.press("ControlOrMeta+n");
  const dialog = page.getByTestId("new-bot");
  await expect(dialog.getByRole("heading", { name: "New bot" })).toBeVisible();
  await dialog.getByRole("textbox", { name: "Name" }).fill(name);
  await dialog.getByRole("textbox", { name: "What is it for?" }).fill(JOB);
  await dialog.getByRole("button", { name: "Next" }).click();
  await expect(dialog.getByRole("heading", { name: "Runs on" })).toBeVisible();
  const claude = subscription(page);
  await claude.click();
  await expect(claude).toHaveAttribute("aria-checked", "true");
  return dialog;
}

const subscription = (page: Page) =>
  page
    .getByTestId("new-bot")
    .getByRole("radiogroup", { name: "Subscriptions" })
    .locator(`[data-value="${CLAUDE}"]`);

const request = (page: Page) =>
  page.getByTestId("new-bot").getByRole("textbox", { name: "First request" });

/** The one bot of that name the engine lists, on Claude Code's default subscription. */
async function madeOnClaude(engine: AccountsEngine, name: string) {
  const named = () => engine.owner.state.bots.filter((each) => each.name === name);
  await expect.poll(() => named().length).toBe(1);
  const botId = named()[0]!.id;
  expect(engine.owner.bot(botId)).toMatchObject({ agent: "claude", subscription: "claude" });
  return botId;
}

/** The new bot is selected, and its main conversation is the one open. */
async function inItsChat(page: Page, name: string) {
  await expect(
    page.getByTestId("bot-list").getByRole("button", { name: new RegExp(`^${name}(,|$)`) }),
  ).toHaveAttribute("aria-current", "true");
  await expect(page.locator(".title-pill-name")).toHaveText(name);
}

/** What the record holds of the bot, the person's messages to it and its turns, once stopped. */
function recorded(engine: AccountsEngine, botId: string) {
  return {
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
  };
}

test("#3734: Create with the first request left blank makes the bot on the chosen subscription and sends nothing", async ({
  page,
}) => {
  const engine = await startAccountsEngine({ claude: true, codex: true });
  try {
    const url = await engine.openAsOwner(page);
    await makeBot(url, "Ostrel");
    const dialog = await toRunsOn(page, "Wrenna");
    await expect(request(page)).toHaveValue("");
    await expect(dialog.getByTestId("first-request-line")).toHaveText(requestLine("Wrenna", ""));
    // Only Create: nothing to ask, and no ask to set up.
    await expect(dialog.getByTestId("create")).toHaveText("Create");
    await expect(dialog.getByTestId("create-only")).toHaveCount(0);
    await expect(dialog.getByRole("button", { name: "Create and set up" })).toHaveCount(0);
    await picture(page, "new-bot-request-blank");
    await dialog.getByRole("button", { name: "Create", exact: true }).click();
    await expect(dialog).toHaveCount(0);

    const botId = await madeOnClaude(engine, "Wrenna");
    await inItsChat(page, "Wrenna");
    // Its chat opens with nothing in it, and nothing goes to it.
    const transcript = page.getByTestId("transcript");
    await expect(transcript.getByRole("heading", { name: "Nothing here yet" })).toBeVisible();
    await expect(transcript.locator('.msg[data-role="user"]')).toHaveCount(0);
    await expect(page.getByTestId("composer-input")).toHaveValue("");
    expect(engine.turns).toEqual([]);

    await engine.close();
    expect(recorded(engine, botId)).toEqual({
      bots: [{ agent: "claude", subscription: "claude" }],
      messages: [],
      turns: [],
    });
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
    // The example, filled in with a press and edited before it is sent.
    await dialog.getByRole("button", { name: "Fill in an example" }).click();
    await expect(request(page)).toHaveValue(FIRST_REQUEST_EXAMPLE);
    await expect(request(page)).toBeFocused();
    await page.keyboard.type(" Keep it short.");
    const asked = `${FIRST_REQUEST_EXAMPLE} Keep it short.`;
    await expect(request(page)).toHaveValue(asked);
    await expect(dialog.getByTestId("first-request-line")).toHaveText(requestLine("Wrenna", asked));
    await expect(dialog.getByTestId("create")).toHaveText("Create and ask");
    await expect(dialog.getByTestId("create-only")).toHaveText("Create");
    // The job and the subscription are still their own.
    await expect(subscription(page)).toHaveAttribute("aria-checked", "true");
    await picture(page, "new-bot-request-example");
    await dialog.getByRole("button", { name: "Create and ask" }).click();
    await expect(dialog).toHaveCount(0);

    const botId = await madeOnClaude(engine, "Wrenna");
    await inItsChat(page, "Wrenna");
    // Exactly what was shown, once, and the bot's one answer to it.
    const transcript = page.getByTestId("transcript");
    await expect(transcript.locator('.msg[data-role="user"]')).toHaveText([asked]);
    await expect(transcript.getByText(REPLY, { exact: true })).toHaveCount(1);
    await expect
      .poll(() => (engine.owner.state.tasksByBot[botId] ?? []).map((task) => task.status))
      .toEqual(["done"]);
    expect(engine.turns.map((each) => [each.agent, each.text])).toEqual([["claude", asked]]);

    await engine.close();
    expect(recorded(engine, botId)).toEqual({
      bots: [{ agent: "claude", subscription: "claude" }],
      messages: [{ text: asked }],
      turns: [{ subscription: "claude", text: asked }],
    });
  } finally {
    await engine.remove();
  }
});

test("#3734: across a Create that never went and one whose answer was lost, the request and subscription stay, and one bot gets one message", async ({
  page,
}) => {
  const engine = await startAccountsEngine({ claude: true, codex: true });
  try {
    // The page's Creates, as it sends them to its host. The first never reaches the engine; the
    // second does, and its answer is lost on the way back; the third goes as it is.
    const creates: (string | undefined)[] = [];
    let lost: string | null = null;
    await page.routeWebSocket(/\/bridge(\?|$)/, (ws) => {
      const server = ws.connectToServer();
      ws.onMessage((message) => {
        const sent = JSON.parse(String(message)) as BridgeClientMessage;
        if (sent.command.type === "createBot") {
          creates.push(sent.command.commandId);
          if (creates.length === 1) {
            const refused: BridgeServerMessage = {
              type: "result",
              id: sent.id,
              ok: false,
              error: "Not connected to the engine.",
            };
            return ws.send(JSON.stringify(refused));
          }
          if (creates.length === 2) lost = sent.id;
        }
        server.send(message);
      });
      server.onMessage((message) => {
        const answer = JSON.parse(String(message)) as BridgeServerMessage;
        if (answer.type === "result" && answer.id === lost) {
          const unknown: BridgeServerMessage = {
            type: "result",
            id: answer.id,
            ok: false,
            error: "The engine didn't confirm it.",
          };
          return ws.send(JSON.stringify(unknown));
        }
        ws.send(message);
      });
    });
    const url = await engine.openAsOwner(page);
    await makeBot(url, "Ostrel");
    const dialog = await toRunsOn(page, "Wrenna");
    const asked = "List what you'd check first in my notes folder.";
    await request(page).fill(asked);

    // Back and on again: the request and the subscription are as they were.
    await dialog.getByRole("button", { name: "Back to the picture" }).click();
    await expect(dialog.getByRole("textbox", { name: "What is it for?" })).toHaveValue(JOB);
    await dialog.getByRole("button", { name: "Next" }).click();
    await expect(request(page)).toHaveValue(asked);
    await expect(subscription(page)).toHaveAttribute("aria-checked", "true");

    // A Create that never went: said, and everything kept.
    await dialog.getByRole("button", { name: "Create and ask" }).click();
    await expect(dialog.getByTestId("create-not-sent")).toContainText("Couldn't create Wrenna.");
    await expect(request(page)).toHaveValue(asked);
    // What Create and ask will send is in view above the note, not scrolled away under it.
    await expect(dialog.getByTestId("first-request-line")).toBeInViewport({ ratio: 1 });
    await expect(subscription(page)).toHaveAttribute("aria-checked", "true");
    await picture(page, "new-bot-request-not-sent");
    await picture(page, "new-bot-request-not-sent-kept", request(page));

    // A Create whose answer was lost: it may have made the bot, so what it sent is held.
    await dialog.getByRole("button", { name: "Create and ask" }).click();
    await expect(dialog.getByTestId("create-unconfirmed")).toContainText(
      unconfirmedWords("Wrenna"),
    );
    await expect(dialog.getByTestId("create-not-sent")).toHaveCount(0);
    await expect(request(page)).toHaveValue(asked);
    await expect(dialog.getByTestId("first-request-line")).toBeInViewport({ ratio: 1 });
    await expect(subscription(page)).toHaveAttribute("aria-checked", "true");
    await expect(dialog.getByRole("button", { name: "Back to the picture" })).toHaveCount(0);
    // It did: the engine lists Wrenna once, and nothing was sent to it.
    const botId = await madeOnClaude(engine, "Wrenna");
    expect(engine.turns).toEqual([]);
    await picture(page, "new-bot-request-unconfirmed");
    await picture(page, "new-bot-request-unconfirmed-kept", request(page));

    // The same Create again: the engine answers with the bot it made, and the request goes once.
    await dialog.getByRole("button", { name: "Create and ask" }).click();
    await expect(dialog).toHaveCount(0);
    expect(creates).toHaveLength(3);
    expect(creates[0]).toEqual(expect.any(String));
    expect(new Set(creates).size).toBe(1);
    expect(await madeOnClaude(engine, "Wrenna")).toBe(botId);
    await inItsChat(page, "Wrenna");
    const transcript = page.getByTestId("transcript");
    await expect(transcript.locator('.msg[data-role="user"]')).toHaveText([asked]);
    await expect(transcript.getByText(REPLY, { exact: true })).toHaveCount(1);
    await expect
      .poll(() => (engine.owner.state.tasksByBot[botId] ?? []).map((task) => task.status))
      .toEqual(["done"]);
    expect(engine.turns.map((each) => each.text)).toEqual([asked]);

    await engine.close();
    expect(engine.record("SELECT id FROM bots WHERE name = 'Wrenna'")).toEqual([{ id: botId }]);
    expect(recorded(engine, botId)).toEqual({
      bots: [{ agent: "claude", subscription: "claude" }],
      messages: [{ text: asked }],
      turns: [{ subscription: "claude", text: asked }],
    });
  } finally {
    await engine.remove();
  }
});

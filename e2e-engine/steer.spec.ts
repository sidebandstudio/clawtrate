// Steering a running turn on the engine, through the screens as they are: a message sent while a
// turn runs on an agent that can steer is given to that turn, not queued as one of its own
// (packages/engine/src/turns/commands.ts, "message.send"). Each check runs an engine of its own
// whose scripted agents can steer (steering-engine.ts); a "steer me" turn waits for a steer and
// then says it, so the reply shows the agent had it. What happened is proven again in the engine's
// record, by its own order of events.

import { expect, test, type Page } from "@playwright/test";
import { NARRATED, STEER_ME, STEERED } from "../apps/desktop/src/engine/scripted-agents.ts";
import { startSteeringEngine, type RecordEvent, type SteeringEngine } from "./steering-engine.ts";
import { seedBot } from "./seed.ts";
import { settingsPage } from "./settings-page.ts";

/** The scripted reply to a message that asks for nothing. */
const HELLO = "Hello from the scripted bot.";
const transcript = (page: Page) => page.getByTestId("transcript");
const field = (page: Page) => page.getByTestId("composer-input");
const shelf = (page: Page) => page.getByTestId("shelf-row");
const botRow = (page: Page, bot: string) =>
  page.getByTestId("bot-list").getByRole("button", { name: new RegExp(`^${bot}(,|$)`) });
const said = (page: Page, text: string) => transcript(page).getByText(text, { exact: true });
/** The person's message of these words, as the transcript shows it. */
const mine = (page: Page, text: string) =>
  transcript(page)
    .locator('[data-testid="transcript-turn"][data-role="user"]')
    .filter({
      has: page.getByText(text, { exact: true }),
    });
const caption = (page: Page, text: string) => mine(page, text).locator(".msg-caption");

let engine: SteeringEngine;

test.beforeEach(async () => {
  engine = await startSteeringEngine();
});

test.afterEach(async () => engine?.stop());

/** A new bot's page on this check's engine, open on its main conversation once it has loaded. */
async function newBot(page: Page, bot: string): Promise<void> {
  await seedBot(engine.url, bot);
  await page.goto(engine.url);
  await botRow(page, bot).click();
  await expect(
    transcript(page).getByRole("heading", {
      level: 2,
      name: /^(Send a message to start|Nothing here yet)$/,
    }),
  ).toBeVisible();
}

/** Words typed and sent with Enter, the composer on Steer, once the composer has taken them. */
async function steer(page: Page, text: string): Promise<void> {
  await field(page).fill(text);
  await expect(page.getByRole("button", { name: "How to send: Now" })).toBeVisible();
  await field(page).press("Enter");
  await expect(field(page)).toHaveValue("");
}

async function send(page: Page, text: string): Promise<void> {
  await field(page).fill(text);
  await field(page).press("Enter");
  await expect(field(page)).toHaveValue("");
}

/** Turns on Show commands, this device's setting in Advanced (#3888): each action is a card of its own. */
async function showCommands(page: Page): Promise<void> {
  await page.keyboard.press("ControlOrMeta+,");
  const settings = settingsPage(page);
  await settings.getByRole("button", { name: "Advanced", exact: true }).click();
  const commands = settings.getByRole("switch", { name: "Show commands" });
  await commands.click();
  await expect(commands).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("Escape");
  await expect(settings).toHaveCount(0);
}

/** The person's message of these words in the record, and the events that name it. */
function messageOf(events: RecordEvent[], text: string) {
  const sent = events.find(
    (event) =>
      event.kind === "message.sent" &&
      event.payload.role === "person" &&
      event.payload.text === text,
  );
  expect(sent, `the record holds "${text}"`).toBeDefined();
  const id = sent!.payload.messageId;
  const naming = events.filter((event) => event.payload.messageId === id);
  return { sent: sent!, id, naming, taskId: sent!.taskId };
}

/** The one event of `kind` whose payload has these values. */
function one(events: RecordEvent[], kind: string, has: Record<string, unknown>): RecordEvent {
  const found = events.filter(
    (event) =>
      event.kind === kind &&
      Object.entries(has).every(([key, value]) => event.payload[key] === value),
  );
  expect(found, `one ${kind} with ${JSON.stringify(has)}`).toHaveLength(1);
  return found[0]!;
}

test("F-096 F-468: a steer sent while the turn waits on an approval is given to that turn, leaves the approval waiting, and is answered in that turn", async ({
  page,
}) => {
  await newBot(page, "Tarragon");
  await send(page, "Open the gate, then steer me");
  const card = page.getByTestId("approval-card");
  await expect(card).toContainText("Open the gate?");

  const text = "Only the north bed.";
  await steer(page, text);
  // Given to the running turn: the person's message in the conversation, with no caption, and
  // nothing on the shelf.
  await expect(mine(page, text)).toHaveCount(1);
  await expect(caption(page, text)).toHaveCount(0);
  await expect(shelf(page)).toHaveCount(0);
  // The agent has it while the approval still waits: the steer answered nothing.
  await engine.steered(text);
  await expect(card.getByRole("button", { name: "Allow", exact: true })).toBeVisible();
  expect(engine.turns).toEqual(["Open the gate, then steer me"]);

  await card.getByRole("button", { name: "Allow", exact: true }).click();
  // The same turn goes on, and says what it was steered with.
  await expect(said(page, "The gate is open.")).toHaveCount(1);
  await expect(said(page, STEER_ME)).toHaveCount(1);
  await expect(said(page, `${STEERED}${text}`)).toHaveCount(1);
  await expect(page.getByTestId("status-line")).toHaveCount(0);
  await expect(mine(page, text)).toHaveCount(1);
  await expect(caption(page, text)).toHaveCount(0);
  // It ran no turn of its own.
  await expect(said(page, HELLO)).toHaveCount(0);
  expect(engine.turns).toEqual(["Open the gate, then steer me"]);
  expect(engine.steers).toEqual([text]);

  // By the engine's record: the message was sent as a steer of the turn the approval belongs to,
  // given to the agent before the approval was answered, and answered in that turn before it
  // ended. It never had a turn of its own: the task's one turn is the one its first message
  // started.
  await page.goto("about:blank");
  await engine.close();
  const events = engine.events();
  const steered = messageOf(events, text);
  const first = messageOf(events, "Open the gate, then steer me");
  const turnId = first.sent.payload.startsTurn;
  expect(steered.sent.payload).toMatchObject({ status: "steered", turnId });
  const asked = one(events, "request.changed", { turnId, requestId: "gate", status: "open" });
  const handed = one(events, "message.handed", { messageId: steered.id });
  const answered = one(events, "request.answered", { turnId, requestId: "gate" });
  const reply = one(events, "bot.message", { turnId, text: `${STEERED}${text}`, status: "whole" });
  const ended = one(events, "turn.ended", { turnId, status: "finished" });
  expect(asked.sequence).toBeLessThan(steered.sent.sequence);
  expect(steered.sent.sequence).toBeLessThan(handed.sequence);
  expect(handed.sequence).toBeLessThan(answered.sequence);
  expect(answered.sequence).toBeLessThan(reply.sequence);
  expect(reply.sequence).toBeLessThan(ended.sequence);
  expect(steered.naming.map((event) => event.kind)).toEqual(["message.sent", "message.handed"]);
  expect(events.filter((event) => event.kind === "turn.queued")).toEqual([]);
  expect(
    events.filter((event) => event.kind === "turn.began").map((event) => event.payload.turnId),
  ).toEqual([turnId]);
});

test("F-096: a message steered into a working turn is the person's message, with no caption, and still is after a reload", async ({
  page,
}) => {
  await newBot(page, "Chamomile");
  await send(page, "Steer me");
  await expect(said(page, STEER_ME)).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Stop Chamomile" })).toBeVisible();

  const text = "Include the videos.";
  await steer(page, text);
  await expect(mine(page, text)).toHaveCount(1);
  await expect(caption(page, text)).toHaveCount(0);
  await expect(said(page, `${STEERED}${text}`)).toHaveCount(1);
  await expect(page.getByTestId("status-line")).toHaveCount(0);
  await expect(mine(page, text)).toHaveCount(1);
  await expect(caption(page, text)).toHaveCount(0);
  // The first message, which started the turn, is not a steer.
  await expect(caption(page, "Steer me")).toHaveCount(0);

  await page.reload();
  await botRow(page, "Chamomile").click();
  await expect(said(page, `${STEERED}${text}`)).toHaveCount(1);
  await expect(mine(page, text)).toHaveCount(1);
  await expect(caption(page, text)).toHaveCount(0);
  await expect(caption(page, "Steer me")).toHaveCount(0);

  // By the engine's record: the message is a steer of the turn "Steer me" started, given to the
  // agent and answered in that turn, which then ended.
  await page.goto("about:blank");
  await engine.close();
  const events = engine.events();
  const first = messageOf(events, "Steer me");
  const steered = messageOf(events, text);
  const turnId = first.sent.payload.startsTurn;
  expect(steered.sent.payload).toMatchObject({ status: "steered", turnId });
  const handed = one(events, "message.handed", { messageId: steered.id });
  const reply = one(events, "bot.message", { turnId, text: `${STEERED}${text}`, status: "whole" });
  const ended = one(events, "turn.ended", { turnId, status: "finished" });
  expect(steered.sent.sequence).toBeLessThan(handed.sequence);
  expect(handed.sequence).toBeLessThan(reply.sequence);
  expect(reply.sequence).toBeLessThan(ended.sequence);
  expect(steered.naming.map((event) => event.kind)).toEqual(["message.sent", "message.handed"]);
  expect(events.filter((event) => event.kind === "turn.queued")).toEqual([]);
  expect(engine.turns).toEqual(["Steer me"]);
  expect(engine.steers).toEqual([text]);
});

test("F-088: with a steer before the bot's first words, the bot's words after it are drawn in order and each action once in the turn's line, after the turn ends and after a reload", async ({
  page,
}) => {
  await newBot(page, "Yarrow");
  await showCommands(page);
  await send(page, "Steer me, then narrate");
  await expect(page.getByRole("button", { name: "Stop Yarrow" })).toBeVisible();
  const text = "Start with the oldest.";
  await steer(page, text);
  await expect(mine(page, text)).toHaveCount(1);
  await expect(caption(page, text)).toHaveCount(0);
  await expect(said(page, NARRATED.last)).toHaveCount(1);
  await expect(page.getByTestId("status-line")).toHaveCount(0);
  /** The bubbles, then the turn's actions, in the order the conversation draws them (#4730). */
  const parts = () =>
    transcript(page)
      .locator('.msg[data-role="assistant"] .bubble, .run-line details.card.action')
      .evaluateAll((nodes) =>
        nodes.map((node) =>
          node.matches("details")
            ? `[${node.querySelector("summary")!.getAttribute("aria-label")!.split(",")[0]}]`
            : node.textContent!.trim(),
        ),
      );
  const ended = [
    `${STEERED}${text}`,
    NARRATED.middle,
    NARRATED.last,
    // `ls notes` and `cat notes/march.md`, one fold.
    "[Commands · 2 calls]",
  ];
  await expect.poll(parts).toEqual(ended);
  await page.reload();
  await botRow(page, "Yarrow").click();
  await expect(mine(page, text)).toHaveCount(1);
  await expect(caption(page, text)).toHaveCount(0);
  await expect.poll(parts).toEqual(ended);
});

test("F-097 F-468 F-106: Stop ends a turn whose agent had not yet been given a steer; the steer is never given as one, and runs as a turn of its own after", async ({
  page,
}) => {
  await newBot(page, "Rue");
  // The agent's program takes its time to start: the engine runs the turn, but the agent does not
  // have it, so a steer sent now waits to be given.
  const open = engine.holdNextOpening();
  await send(page, "Sort the seed packets.");
  const stop = page.getByRole("button", { name: "Stop Rue" });
  await expect(stop).toBeVisible();

  const text = "Only the notes folder.";
  await steer(page, text);
  await expect(mine(page, text)).toHaveCount(1);
  // Not given to the agent yet: not part of the reply, and it says so (#3735).
  await expect(caption(page, text)).toHaveText("Telling it now…");
  await stop.click();
  // The engine has the Stop before the agent's program is up: the turn's state on screen is the
  // engine's own, stopping once its record holds the stop.
  await expect(page.getByTestId("status-phrase")).toHaveText("Stopping…");
  open();

  // The engine's way: the stopped turn ends with its note, and the steer, never given, is no
  // longer a steer: it runs as a turn of its own, answered by its own reply. (The gateway withdrew
  // it and left it Not sent.)
  const note = page.getByTestId("stop-note");
  await expect(note).toHaveText(
    "Stopped before it reached the bot. Send it again if you still want it. Send again",
  );
  await expect(note.getByRole("button", { name: "Send again" })).toBeEnabled();
  await expect(said(page, HELLO)).toHaveCount(1);
  await expect(page.getByTestId("status-line")).toHaveCount(0);
  await expect(mine(page, text)).toHaveCount(1);
  await expect(caption(page, text)).toHaveCount(0);
  await expect(shelf(page)).toHaveCount(0);
  // The agent was never steered, and never had the stopped turn: only the message's own.
  expect(engine.steers).toEqual([]);
  expect(engine.turns).toEqual([text]);

  // By the engine's record: sent as a steer of the first turn, which was stopped and ended; then,
  // never given to the agent, queued as a turn of its own that began after that end and finished.
  await page.goto("about:blank");
  await engine.close();
  const events = engine.events();
  const first = messageOf(events, "Sort the seed packets.");
  const steered = messageOf(events, text);
  const stoppedTurn = first.sent.payload.startsTurn;
  expect(steered.sent.payload).toMatchObject({ status: "steered", turnId: stoppedTurn });
  const stopping = one(events, "turn.stopping", { turnId: stoppedTurn });
  const stopped = one(events, "turn.ended", { turnId: stoppedTurn, status: "stopped" });
  const requeued = one(events, "turn.queued", { messageId: steered.id, handed: false });
  const ownTurn = requeued.payload.turnId;
  const began = one(events, "turn.began", { turnId: ownTurn });
  const finished = one(events, "turn.ended", { turnId: ownTurn, status: "finished" });
  expect(steered.sent.sequence).toBeLessThan(stopping.sequence);
  expect(stopping.sequence).toBeLessThan(stopped.sequence);
  expect(stopped.sequence).toBeLessThan(requeued.sequence);
  expect(requeued.sequence).toBeLessThan(began.sequence);
  expect(began.sequence).toBeLessThan(finished.sequence);
  expect(steered.naming.map((event) => event.kind)).toEqual(["message.sent", "turn.queued"]);
  // The engine ran the stopped turn, but never handed it to the agent.
  one(events, "turn.began", { turnId: stoppedTurn });
  expect(stopped.payload.handed).toBe(false);
  expect(
    events.filter((event) => event.kind === "turn.handed").map((event) => event.payload.turnId),
  ).toEqual([ownTurn]);
});

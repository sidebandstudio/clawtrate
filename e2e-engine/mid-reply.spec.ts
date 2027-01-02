// A message a person sends while the bot replies, on the engine (#3735), through the screens as
// they are. On an agent that can steer (steering-engine.ts) it joins the running turn, and says
// "Telling it now…" until the engine records that the agent's program was given it. On one that
// can't (the shared web host's scripted agents) it waits on the shelf as "Sends when it's done", with Edit and
// Cancel but no Tell it now, which the engine would refuse, and never shows in the reply. Stop, a quote held for the next message and the draft stay
// as they are meanwhile. Sent just before Stop and followed by a retry, it reaches the agent once,
// and the stopped reply stays above the newer answer, which a quote returns to. One the agent's
// program refused waits on the shelf; sent now and given, it says so, and a reload agrees. Beside a
// turn that takes it, ⌥↵ makes it wait for a turn of its own, also behind a question, once the
// engine takes `queue` (#4705); on an engine from before, it joins the turn as Enter does.

import { expect, test, type Locator, type Page } from "@playwright/test";
import { STEERED } from "../apps/desktop/src/engine/scripted-agents.ts";
import type { BridgeServerMessage } from "../packages/core/src/index.ts";
import { startSteeringEngine, type RecordEvent, type SteeringEngine } from "./steering-engine.ts";
import { seedBot } from "./seed.ts";

const URL = process.env.CLAWTRATE_E2E_URL!;
/** The scripted reply to a message that asks for nothing. */
const HELLO = "Hello from the scripted bot.";
const REQUEST = "Write up the long version of the garden notes.";
const CORRECTION = "Make it one line, and leave the seedlings out.";
const DRAFT = "Then list what needs water today.";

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
    .filter({ has: page.getByText(text, { exact: true }) });
const caption = (page: Page, text: string) => mine(page, text).locator(".msg-caption");
/** The passages held above the field for the next message. */
const held = (page: Page) => page.getByRole("list", { name: "Quoted" }).getByRole("listitem");
const mode = (page: Page, word: string) =>
  page.getByRole("button", { name: `How to send: ${word}` });

/** A new bot's page on the engine at `url`, open on its main conversation once it has loaded. */
async function newBot(page: Page, url: string, bot: string): Promise<void> {
  await seedBot(url, bot);
  await page.goto(url);
  await botRow(page, bot).click();
  await expect(
    transcript(page).getByRole("heading", {
      level: 2,
      name: /^(Send a message to start|Nothing here yet)$/,
    }),
  ).toBeVisible();
}

async function send(page: Page, text: string): Promise<void> {
  await field(page).fill(text);
  await field(page).press("Enter");
  await expect(field(page)).toHaveValue("");
}

/** The words "from the" of a reply, held as a quote for the next message, as a person picks it. */
async function quote(page: Page, reply: Locator): Promise<void> {
  await reply.evaluate((element) => {
    const node = element.firstChild!;
    getSelection()!.setBaseAndExtent(node, 6, node, 14);
  });
  await page.getByRole("button", { name: "Quote", exact: true }).click();
  await page.getByRole("button", { name: "Add to draft" }).click();
  await expect(held(page)).toHaveCount(1);
  await expect(held(page)).toContainText("from the");
}

/** Stop, the held quote and the draft, as the person left them. */
async function leftAsTheyWere(page: Page, stop: Locator | null): Promise<void> {
  if (stop !== null) await expect(stop).toBeVisible();
  await expect(held(page)).toHaveCount(1);
  await expect(held(page)).toContainText("from the");
  await expect(field(page)).toHaveValue(DRAFT);
}

/** The ways to send the menu offers now, and which is checked. */
async function offered(page: Page, word: string) {
  await mode(page, word).click();
  const menu = page.getByRole("menu", { name: "How to send" });
  await expect(menu).toBeVisible();
  const modes = await menu
    .getByRole("menuitemradio")
    .evaluateAll((items) =>
      items.map((item) => [item.getAttribute("aria-label"), item.getAttribute("aria-checked")]),
    );
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  return modes;
}

/** The person's message of these words in the record, and the kinds of the events that name it. */
function messageOf(events: RecordEvent[], text: string) {
  const sent = events.filter(
    (event) =>
      event.kind === "message.sent" &&
      event.payload.role === "person" &&
      event.payload.text === text,
  );
  expect(sent, `the record holds "${text}" once`).toHaveLength(1);
  const id = sent[0]!.payload.messageId;
  return {
    sent: sent[0]!,
    kinds: events.filter((event) => event.payload.messageId === id).map((event) => event.kind),
  };
}

test.describe("on an agent that can steer", () => {
  let engine: SteeringEngine;
  test.beforeEach(async () => {
    engine = await startSteeringEngine();
  });
  test.afterEach(async () => engine?.stop());

  test("#3735: a correction the reply can take says Telling it now until the engine records it was given, then is part of the reply; Stop, the quote and the draft stay", async ({
    page,
  }) => {
    await newBot(page, engine.url, "Woodruff");
    await send(page, "Hello");
    await expect(said(page, HELLO)).toHaveCount(1);
    // The agent takes its time to begin the next turn: the engine runs it, the agent hasn't it.
    const start = engine.holdNextStart();
    await send(page, "Open the gate, then steer me");
    const stop = page.getByRole("button", { name: "Stop Woodruff" });
    await expect(stop).toBeVisible();

    await field(page).fill(CORRECTION);
    // The engine steers this turn: Steer is what Enter does.
    expect(await offered(page, "Now")).toEqual([
      ["Tell it now", "true"],
      ["Send when it's done", "false"],
    ]);
    await field(page).press("Enter");
    await expect(field(page)).toHaveValue("");
    await expect(mine(page, CORRECTION)).toHaveCount(1);
    await expect(caption(page, CORRECTION)).toHaveText("Telling it now…");
    await expect(shelf(page)).toHaveCount(0);

    // The person goes on writing, a quote of the earlier answer above the words.
    await quote(page, said(page, HELLO));
    await field(page).fill(DRAFT);
    await leftAsTheyWere(page, stop);

    // The agent begins the turn and is given the steer: from then on it is part of the reply.
    start();
    await engine.steered(CORRECTION);
    await expect(caption(page, CORRECTION)).toHaveCount(0);
    const card = page.getByTestId("approval-card");
    await expect(card).toContainText("Open the gate?");
    await leftAsTheyWere(page, stop);

    await card.getByRole("button", { name: "Allow", exact: true }).click();
    await expect(said(page, `${STEERED}${CORRECTION}`)).toHaveCount(1);
    await expect(stop).toHaveCount(0);
    await expect(mine(page, CORRECTION)).toHaveCount(1);
    await expect(caption(page, CORRECTION)).toHaveCount(0);
    await leftAsTheyWere(page, null);
    expect(engine.turns).toEqual(["Hello", "Open the gate, then steer me"]);
    expect(engine.steers).toEqual([CORRECTION]);

    // By the record: a steer of that turn, given to the agent once, never a turn of its own.
    await page.goto("about:blank");
    await engine.close();
    const events = engine.events();
    const steered = messageOf(events, CORRECTION);
    expect(steered.sent.payload).toMatchObject({ status: "steered" });
    expect(steered.kinds).toEqual(["message.sent", "message.handed"]);
  });

  test("#3735: a correction sent just before Stop, not yet given, is never part of the stopped turn: it runs once on its own, then a retry once", async ({
    page,
  }) => {
    await newBot(page, engine.url, "Hyssop");
    // The agent's program takes its time to start: a steer sent now waits to be given.
    const open = engine.holdNextOpening();
    await send(page, REQUEST);
    const stop = page.getByRole("button", { name: "Stop Hyssop" });
    await expect(stop).toBeVisible();
    await send(page, CORRECTION);
    await expect(caption(page, CORRECTION)).toHaveText("Telling it now…");
    await stop.click();
    await expect(page.getByTestId("status-phrase")).toHaveText("Stopping…");
    open();

    // Stopped before the agent had it: the correction runs as a turn of its own, answered once.
    await expect(transcript(page).getByText(/^Stopped/)).toHaveCount(1);
    await expect(said(page, HELLO)).toHaveCount(1);
    await expect(page.getByTestId("status-line")).toHaveCount(0);
    await expect(caption(page, CORRECTION)).toHaveCount(0);
    await expect(shelf(page)).toHaveCount(0);

    // The retry: the request again, answered once more.
    await send(page, REQUEST);
    await expect(said(page, HELLO)).toHaveCount(2);
    await expect(page.getByTestId("status-line")).toHaveCount(0);
    await expect(mine(page, CORRECTION)).toHaveCount(1);
    await expect(mine(page, REQUEST)).toHaveCount(2);
    expect(engine.steers).toEqual([]);
    expect(engine.turns).toEqual([CORRECTION, REQUEST]);

    await page.goto("about:blank");
    await engine.close();
    const steered = messageOf(engine.events(), CORRECTION);
    expect(steered.kinds).toEqual(["message.sent", "turn.queued"]);
  });

  test("#3735: a correction taken in before Stop stays with the stopped reply; the retry's answer comes after it, and a quote of that answer returns to it", async ({
    page,
  }) => {
    await newBot(page, engine.url, "Costmary");
    // Says a little, then works on until stopped.
    await send(page, "Wait while you write up the long version.");
    await expect(said(page, "Working on it.")).toHaveCount(1);
    const stop = page.getByRole("button", { name: "Stop Costmary" });
    await send(page, CORRECTION);
    await engine.steered(CORRECTION);
    await expect(caption(page, CORRECTION)).toHaveCount(0);
    await stop.click();
    await expect(transcript(page).getByText(/^Stopped/)).toHaveCount(1);
    await expect(stop).toHaveCount(0);

    await send(page, REQUEST);
    await expect(said(page, HELLO)).toHaveCount(1);
    await expect(page.getByTestId("status-line")).toHaveCount(0);
    // In the order things happened: the stopped reply and its steer, the stop, then the retry and
    // its answer, the newest at the end.
    const top = async (locator: Locator) => (await locator.boundingBox())!.y;
    const order = [
      said(page, "Working on it."),
      mine(page, CORRECTION),
      transcript(page).getByText(/^Stopped/),
      mine(page, REQUEST),
      said(page, HELLO),
    ];
    for (let i = 1; i < order.length; i++) {
      expect(await top(order[i]!)).toBeGreaterThan(await top(order[i - 1]!));
    }
    await expect(transcript(page).locator('.msg[data-role="assistant"] .bubble').last()).toHaveText(
      HELLO,
    );
    expect(engine.steers).toEqual([CORRECTION]);
    expect(engine.turns).toEqual(["Wait while you write up the long version.", REQUEST]);

    // A quote of the newest answer is that answer's, and pressing it goes back to it.
    await quote(page, said(page, HELLO));
    await field(page).fill("Keep this one.");
    await field(page).press("Enter");
    await expect(field(page)).toHaveValue("");
    const passage = mine(page, "Keep this one.").locator(".quoted-passage");
    await expect(passage).toContainText("from the");
    await passage.getByRole("button").first().click();
    const back = transcript(page).locator("..").getByRole("button", { name: "Back", exact: true });
    await expect(back).toBeVisible();
    await back.click();
    await expect(back).toHaveCount(0);

    await page.goto("about:blank");
    await engine.close();
    const events = engine.events();
    const steered = messageOf(events, CORRECTION);
    expect(steered.kinds).toEqual(["message.sent", "message.handed"]);
    const replies = events.filter(
      (event) => event.kind === "bot.message" && event.payload.status === "whole",
    );
    const answer = replies.find((event) => event.payload.text === HELLO)!;
    const quoted = messageOf(events, "Keep this one.").sent.payload.quotes as {
      messageId: string;
    }[];
    expect(quoted.map((each) => each.messageId)).toEqual([answer.payload.messageId]);
  });

  test("#3735: a correction the agent refused waits on the shelf; sent now and given, its caption clears, and a reload agrees", async ({
    page,
  }) => {
    await newBot(page, engine.url, "Sorrel");
    // Says a little, then works on until stopped.
    await send(page, "Wait while you write up the long version.");
    await expect(said(page, "Working on it.")).toHaveCount(1);
    const stop = page.getByRole("button", { name: "Stop Sorrel" });
    await expect(stop).toBeVisible();

    // The agent won't take it now: it waits as a message of its own, never in the reply.
    engine.refuseNextSteer();
    await send(page, CORRECTION);
    const row = shelf(page).filter({ hasText: CORRECTION });
    await expect(row.locator("b")).toHaveText("Sends when it's done");
    await expect(said(page, CORRECTION)).toHaveCount(0);

    // Sent now into the same reply, and given this time: part of the reply, no caption.
    await row.getByRole("button", { name: "Tell it now" }).click();
    await engine.steered(CORRECTION);
    await expect(row).toHaveCount(0);
    await expect(mine(page, CORRECTION)).toHaveCount(1);
    await expect(caption(page, CORRECTION)).toHaveCount(0);
    await expect(stop).toBeVisible();

    await page.reload();
    await botRow(page, "Sorrel").click();
    await expect(mine(page, CORRECTION)).toHaveCount(1);
    await expect(caption(page, CORRECTION)).toHaveCount(0);
    await expect(shelf(page)).toHaveCount(0);
    await expect(stop).toBeVisible();
    expect(engine.steers).toEqual([CORRECTION]);
    expect(engine.turns).toEqual(["Wait while you write up the long version."]);

    await stop.click();
    await expect(transcript(page).getByText(/^Stopped/)).toHaveCount(1);
    await page.goto("about:blank");
    await engine.close();
    // By the record: given in the refused attempt, waiting, then sent now and given again.
    expect(messageOf(engine.events(), CORRECTION).kinds).toEqual([
      "message.sent",
      "message.handed",
      "turn.queued",
      "message.steered",
      "message.handed",
    ]);
  });

  test("#4705: beside a turn that takes a message, ⌥↵ makes it wait for a turn of its own while Enter still tells it now, and the menu offers both", async ({
    page,
  }) => {
    await newBot(page, engine.url, "Chamomile");
    await send(page, "Wait while you write up the long version.");
    await expect(said(page, "Working on it.")).toHaveCount(1);
    const stop = page.getByRole("button", { name: "Stop Chamomile" });

    await field(page).fill(CORRECTION);
    expect(await offered(page, "Now")).toEqual([
      ["Tell it now", "true"],
      ["Send when it's done", "false"],
    ]);
    await field(page).press("Alt+Enter");
    await expect(field(page)).toHaveValue("");
    await expect(page.getByTestId("announcer")).toHaveText("Sends when it's done");
    const row = shelf(page).filter({ hasText: CORRECTION });
    await expect(row.locator("b")).toHaveText("Sends when it's done");
    await expect(row.getByRole("button")).toHaveText(["Edit", "Tell it now", "Cancel"]);
    await expect(said(page, CORRECTION)).toHaveCount(0);

    await send(page, DRAFT);
    await engine.steered(DRAFT);
    await expect(mine(page, DRAFT)).toHaveCount(1);
    await expect(row).toBeVisible();

    // Stopped, the turn ends; then the one that waited runs as its own, answered once.
    await stop.click();
    await expect(transcript(page).getByText(/^Stopped/)).toHaveCount(1);
    await expect(row).toHaveCount(0);
    await expect(said(page, CORRECTION)).toHaveCount(1);
    await expect(said(page, HELLO)).toHaveCount(1);
    expect(engine.steers).toEqual([DRAFT]);
    expect(engine.turns).toEqual(["Wait while you write up the long version.", CORRECTION]);

    await page.goto("about:blank");
    await engine.close();
    // By the record: one that started a turn of its own, never given to the running one.
    const events = engine.events();
    const waited = messageOf(events, CORRECTION);
    expect(waited.sent.payload).toMatchObject({ startsTurn: expect.any(String) });
    expect(waited.kinds).toEqual(["message.sent"]);
    expect(messageOf(events, DRAFT).kinds).toEqual(["message.sent", "message.handed"]);
  });

  test("#4705: with a question open beside a turn that takes a message, ⌥↵ holds the message behind it, never as the answer or into the asking turn, and it runs after", async ({
    page,
  }) => {
    await newBot(page, engine.url, "Feverfew");
    await send(page, "Ask me a question");
    const card = page.getByTestId("question-card");
    await expect(card).toHaveAttribute("data-state", "pending");

    await field(page).fill(CORRECTION);
    await field(page).press("Alt+Enter");
    await expect(field(page)).toHaveValue("");
    const row = shelf(page).filter({ hasText: CORRECTION });
    await expect(row.locator("b")).toHaveText("Sends when it's done");
    await expect(said(page, CORRECTION)).toHaveCount(0);
    await expect(card).toHaveAttribute("data-state", "pending");

    await card.getByRole("button", { name: "North bed" }).click();
    await expect(said(page, "Watered the bed you chose.")).toHaveCount(1);
    await expect(row).toHaveCount(0);
    await expect(said(page, CORRECTION)).toHaveCount(1);
    await expect(said(page, HELLO)).toHaveCount(1);
    expect(engine.steers).toEqual([]);
    expect(engine.turns).toEqual(["Ask me a question", CORRECTION]);

    await page.goto("about:blank");
    await engine.close();
    const waited = messageOf(engine.events(), CORRECTION);
    expect(waited.sent.payload).toMatchObject({ startsTurn: expect.any(String) });
    expect(waited.kinds).toEqual(["message.sent"]);
  });

  test("#4705: on an engine from before `queue`, ⌥↵ beside a turn that takes a message tells it now, as Enter does, and only that is offered", async ({
    page,
  }) => {
    // The page is told the engine's welcome as one from before `queue` says it: without it.
    await page.routeWebSocket(/\/bridge(\?|$)/, (ws) => {
      const server = ws.connectToServer();
      ws.onMessage((message) => server.send(message));
      server.onMessage((message) => {
        const data = JSON.parse(String(message)) as BridgeServerMessage;
        const connection =
          data.type === "patch"
            ? data.patch.set?.connection
            : data.type === "hello" || data.type === "state"
              ? data.state.connection
              : undefined;
        if (connection) delete connection.queueSends;
        ws.send(JSON.stringify(data));
      });
    });
    await newBot(page, engine.url, "Tansy");
    await send(page, "Wait while you write up the long version.");
    await expect(said(page, "Working on it.")).toHaveCount(1);

    await field(page).fill(CORRECTION);
    expect(await offered(page, "Now")).toEqual([["Tell it now", "true"]]);
    await field(page).press("Alt+Enter");
    await expect(field(page)).toHaveValue("");
    await engine.steered(CORRECTION);
    await expect(mine(page, CORRECTION)).toHaveCount(1);
    await expect(shelf(page)).toHaveCount(0);
    expect(engine.steers).toEqual([CORRECTION]);

    await page.getByRole("button", { name: "Stop Tansy" }).click();
    await expect(transcript(page).getByText(/^Stopped/)).toHaveCount(1);
    await page.goto("about:blank");
    await engine.close();
    expect(messageOf(engine.events(), CORRECTION).kinds).toEqual([
      "message.sent",
      "message.handed",
    ]);
  });
});

test("#3735: on an agent that can't steer, a correction waits on the shelf as Waiting for your approval with Edit and Cancel, never in the reply, and runs once after it; Stop, the quote and the draft stay", async ({
  page,
}) => {
  await newBot(page, URL, "Angelica");
  await send(page, "Hello");
  await expect(said(page, HELLO)).toHaveCount(1);
  await send(page, "Ask for approval");
  const card = page.getByTestId("approval-card");
  await expect(card).toContainText("Turn on the hose?");
  const stop = page.getByRole("button", { name: "Stop Angelica" });
  await expect(stop).toBeVisible();

  await field(page).fill(CORRECTION);
  // The engine can't give it to this turn: Queue is what Enter does, and the only way offered.
  expect(await offered(page, "After")).toEqual([["Send when it's done", "true"]]);
  await field(page).press("Enter");
  await expect(field(page)).toHaveValue("");
  const row = shelf(page).filter({ hasText: CORRECTION });
  await expect(row.locator("b")).toHaveText("Waiting for your approval");
  await expect(row.getByRole("button")).toHaveText(["Edit", "Cancel"]);
  await expect(said(page, CORRECTION)).toHaveCount(0);
  await expect(transcript(page).locator(".msg-caption")).toHaveCount(0);

  await quote(page, said(page, HELLO));
  await field(page).fill(DRAFT);
  await leftAsTheyWere(page, stop);
  await expect(card.getByRole("button", { name: "Allow", exact: true })).toBeVisible();

  // The turn ends; then the correction runs as its own, answered once.
  await card.getByRole("button", { name: "Allow", exact: true }).click();
  await expect(said(page, "The hose is on.")).toHaveCount(1);
  await expect(row).toHaveCount(0);
  await expect(said(page, CORRECTION)).toHaveCount(1);
  await expect(said(page, HELLO)).toHaveCount(2);
  await expect(page.getByTestId("status-line")).toHaveCount(0);
  await expect(transcript(page).locator(".msg-caption")).toHaveCount(0);
  await leftAsTheyWere(page, null);
});

test("#3904: on an agent that can't steer, a thread reply sent mid-reply waits as Waiting for your approval with Cancel and no Tell it now, as in the composer", async ({
  page,
}) => {
  await newBot(page, URL, "Restharrow");
  await send(page, "Hello");
  await expect(said(page, HELLO)).toHaveCount(1);
  await send(page, "Ask for approval");
  await expect(page.getByTestId("approval-card")).toContainText("Turn on the hose?");

  const hello = transcript(page).getByTestId("message").filter({ hasText: HELLO });
  await hello.locator(".msg > .bubble").hover();
  await hello
    .getByTestId("message-actions")
    .getByRole("button", { name: "Reply in a thread" })
    .click();
  const thread = page.getByRole("dialog", { name: "Thread" });
  await thread.getByTestId("thread-input").fill(CORRECTION);
  await thread.getByTestId("thread-input").press("Enter");
  const row = thread.getByTestId("shelf-row").filter({ hasText: CORRECTION });
  await expect(row.locator("b")).toHaveText("Waiting for your approval");
  await expect(row.getByRole("button")).toHaveText(["Cancel"]);
});

// A brief proposed in chat, on the engine (#3807): what its card says after a press is the receipt
// the engine kept on the card's line from that press and its answer, never what the routines say
// now. A card no press was taken on stays a card to check and change; a card with a receipt stays
// one under a later proposal; and a routine is called deleted only once its own read says so,
// never because a list left it out. A paused brief is said paused, and an engine from before
// receipts is offered no press at all. The page is a viewer of a web host on an engine of this
// file's own (own-engine.ts), whose scripted agent proposes when asked.

import { expect, test, type Page } from "@playwright/test";
import { PROPOSE_AGAIN, PROPOSE_ASK } from "../apps/desktop/src/engine/scripted-agents.ts";
import type {
  BotRoutines,
  BridgeServerMessage,
  Routine,
  RoutineWrite,
} from "../packages/core/src/index.ts";
import { openTask } from "./handed.ts";
import { ownEngine } from "./own-engine.ts";
import { seedBot, seedCommand, seedTask } from "./seed.ts";

const url = ownEngine();
const NY = "America/New_York";

test.use({ timezoneId: NY, locale: "en-US" });

/** The bot's routines as the engine keeps them. */
const routinesOf = async (botId: string) =>
  (await seedCommand<BotRoutines>(url(), () => ({ type: "readBotRoutines", botId }))).routines;

async function send(page: Page, words: string) {
  const field = page.getByTestId("composer-input");
  await field.fill(words);
  await field.press("Enter");
}

/** A brief routine in the chat, made as another app's Turn on makes one, weekdays at `expr`. */
async function briefIn(
  botId: string,
  taskId: string,
  expr = "0 8 * * 1-5",
  tz = NY,
): Promise<Routine> {
  const made = await seedCommand<RoutineWrite>(url(), (stamp) => ({
    type: "createBriefRoutine",
    stamp,
    input: {
      botId,
      taskId,
      name: "Weekday brief",
      text: "Write my brief.",
      schedule: { kind: "cron", expr, tz, everyMs: null, at: null, name: null },
      target: "other",
      reads: [{ kind: "tasks" }],
      deliver: { chat: true, phone: false },
    },
  }));
  if (made.status !== "saved") throw new Error(`no brief routine: ${JSON.stringify(made)}`);
  return made.routine;
}

test("#3807: a proposal the brief already matches is still a card to check, and saves nothing until pressed", async ({
  page,
}) => {
  const botId = await seedBot(url(), "Waxwing");
  const chat = await seedTask(url(), botId, "Mornings");
  const routine = await briefIn(botId, chat);
  await openTask(page, url(), "Waxwing", "Mornings");
  await send(page, PROPOSE_ASK);
  const proposal = page.getByTestId("transcript").getByTestId("proposal");
  const card = proposal.getByTestId("repeat-card");
  await expect(card.getByRole("heading", { name: "Change this brief" })).toBeVisible();
  await expect(card.getByLabel("Time", { exact: true })).toHaveValue("08:00");
  await expect(card.getByTestId("proposal-now")).toContainText(
    "Waxwing sends this brief weekdays at 8:00 AM New York.",
  );
  // Nothing to change yet: Save change waits for one, and no receipt is said.
  await expect(card.getByRole("button", { name: "Save change" })).toBeDisabled();
  await expect(proposal.getByTestId("proposal-changed")).toHaveCount(0);
  // Changed on the card and saved, the receipt says what that press wrote.
  await card.getByLabel("Time", { exact: true }).fill("08:15");
  await card.getByRole("button", { name: "Save change" }).click();
  await expect(proposal.getByTestId("proposal-changed")).toHaveText(
    "Changed to weekdays at 8:15 AM New York.",
  );
  expect(await routinesOf(botId)).toMatchObject([
    { id: routine.id, schedule: { expr: "15 8 * * 1-5", tz: NY } },
  ]);
});

test("#3807: an edit of the brief from elsewhere never stands as the card's receipt; the card's own save does", async ({
  page,
}) => {
  const botId = await seedBot(url(), "Yellowhammer");
  const chat = await seedTask(url(), botId, "Mornings");
  const routine = await briefIn(botId, chat);
  await openTask(page, url(), "Yellowhammer", "Mornings");
  await send(page, PROPOSE_AGAIN);
  const proposal = page.getByTestId("transcript").getByTestId("proposal");
  const card = proposal.getByTestId("repeat-card");
  await expect(card.getByLabel("Time", { exact: true })).toHaveValue("08:30");
  // Renamed in another app: the card stays as it was, and says nothing was changed by it.
  const renamed = await seedCommand<RoutineWrite>(url(), (stamp) => ({
    type: "updateBriefRoutine",
    id: routine.id,
    ifChange: routine.change,
    stamp,
    edit: { name: "Renamed brief" },
  }));
  expect(renamed.status).toBe("saved");
  await expect.poll(async () => (await routinesOf(botId))[0]?.name).toBe("Renamed brief");
  await expect(card.getByRole("heading", { name: "Change this brief" })).toBeVisible();
  await expect(card.getByLabel("Time", { exact: true })).toHaveValue("08:30");
  await expect(proposal.getByTestId("proposal-changed")).toHaveCount(0);
  // The card's own press saves its change over the rename, and its receipt is that write.
  await card.getByRole("button", { name: "Save change" }).click();
  await expect(proposal.getByTestId("proposal-changed")).toHaveText(
    "Changed to weekdays at 8:30 AM New York.",
  );
  expect(await routinesOf(botId)).toMatchObject([
    { id: routine.id, name: "Renamed brief", schedule: { expr: "30 8 * * 1-5" } },
  ]);
});

test("#3807: a Turn on that lost to a brief made elsewhere says nothing was turned on, and the card becomes a change to that brief", async ({
  page,
}) => {
  const botId = await seedBot(url(), "Pipistrelle");
  const chat = await seedTask(url(), botId, "Mornings");
  // The press's first read of the bot's routines waits until another app has made a 10:00 brief.
  let armed = false;
  let release: (() => void) | undefined;
  await page.routeWebSocket(/\/bridge(\?|$)/, (ws) => {
    const server = ws.connectToServer();
    ws.onMessage((message) => {
      const sent = JSON.parse(String(message)) as { command?: { type?: string } };
      if (armed && release === undefined && sent.command?.type === "readBotRoutines")
        release = () => server.send(message);
      else server.send(message);
    });
  });
  await openTask(page, url(), "Pipistrelle", "Mornings");
  await send(page, PROPOSE_ASK);
  const proposal = page.getByTestId("transcript").getByTestId("proposal");
  const card = proposal.getByTestId("repeat-card");
  await expect(card.getByLabel("Time", { exact: true })).toHaveValue("08:00");
  armed = true;
  await card.getByRole("button", { name: "Turn on" }).click();
  await expect.poll(() => release !== undefined).toBe(true);
  const other = await briefIn(botId, chat, "0 10 * * 1-5");
  release!();
  // No receipt and no new words: the card again, now a change to the brief that won.
  await expect(card.getByRole("heading", { name: "Change this brief" })).toBeVisible();
  await expect(card.getByTestId("proposal-now")).toContainText(
    "Pipistrelle sends this brief weekdays at 10:00 AM New York.",
  );
  await expect(card.getByLabel("Time", { exact: true })).toHaveValue("08:00");
  await expect(card.getByRole("alert")).toHaveCount(0);
  await expect(proposal.getByTestId("proposal-turned-on")).toHaveCount(0);
  expect(await routinesOf(botId)).toMatchObject([
    { id: other.id, schedule: { expr: "0 10 * * 1-5" } },
  ]);
  // Saved from the card, that write is its receipt.
  await card.getByRole("button", { name: "Save change" }).click();
  await expect(proposal.getByTestId("proposal-changed")).toHaveText(
    "Changed to weekdays at 8:00 AM New York.",
  );
  expect(await routinesOf(botId)).toMatchObject([
    { id: other.id, schedule: { expr: "0 8 * * 1-5" } },
  ]);
});

test("#3807: a card's receipt stays under a later proposal and its save, on every app on the engine", async ({
  page,
  browser,
}) => {
  const botId = await seedBot(url(), "Sedgeling");
  await seedTask(url(), botId, "Mornings");
  await openTask(page, url(), "Sedgeling", "Mornings");
  const transcript = page.getByTestId("transcript");
  await send(page, PROPOSE_ASK);
  await transcript.getByTestId("repeat-card").getByRole("button", { name: "Turn on" }).click();
  const first = transcript.getByTestId("proposal").first();
  await expect(first).toHaveText("Turned on for weekdays at 8:00 AM New York.");
  // A new time proposed: a card under it, and the first card still its own receipt.
  await send(page, PROPOSE_AGAIN);
  const change = transcript.getByTestId("repeat-card");
  await expect(change.getByRole("heading", { name: "Change this brief" })).toBeVisible();
  await expect(first).toHaveText("Turned on for weekdays at 8:00 AM New York.");
  await expect(transcript.getByTestId("proposal-earlier")).toHaveCount(0);
  // Saved: each card says what its own press wrote, though the brief is now at 8:30.
  await change.getByRole("button", { name: "Save change" }).click();
  const last = transcript.getByTestId("proposal").last();
  await expect(last).toHaveText("Changed to weekdays at 8:30 AM New York.");
  await expect(first).toHaveText("Turned on for weekdays at 8:00 AM New York.");
  // Another app opening the chat reads both from the record.
  const second = await browser.newContext({ timezoneId: NY, locale: "en-US" });
  const other = await second.newPage();
  await openTask(other, url(), "Sedgeling", "Mornings");
  const theirs = other.getByTestId("transcript").getByTestId("proposal");
  await expect(theirs).toHaveText([
    "Turned on for weekdays at 8:00 AM New York.",
    "Changed to weekdays at 8:30 AM New York.",
  ]);
  await second.close();
});

test("#3807: a brief a list leaves out is read by its id before a change to it is called deleted", async ({
  page,
}) => {
  const botId = await seedBot(url(), "Glasswort");
  const chat = await seedTask(url(), botId, "Mornings");
  const routine = await briefIn(botId, chat);
  // Every list this page is sent leaves the brief out, as a list cut short does.
  await page.routeWebSocket(/\/bridge(\?|$)/, (ws) => {
    const server = ws.connectToServer();
    server.onMessage((message) => {
      const data = JSON.parse(String(message)) as BridgeServerMessage;
      const listed =
        data.type === "patch"
          ? data.patch.set?.routines
          : data.type === "hello" || data.type === "state"
            ? data.state.routines
            : undefined;
      if (listed?.routines.some((row) => row.id === routine.id)) {
        listed.routines = listed.routines.filter((row) => row.id !== routine.id);
        listed.omitted++;
      }
      ws.send(JSON.stringify(data));
    });
  });
  await openTask(page, url(), "Glasswort", "Mornings");
  await send(page, PROPOSE_AGAIN);
  const proposal = page.getByTestId("transcript").getByTestId("proposal");
  const card = proposal.getByTestId("repeat-card");
  // Read by its id, it is still on: the card is a change to it.
  await expect(card.getByTestId("proposal-now")).toContainText(
    "Glasswort sends this brief weekdays at 8:00 AM New York.",
  );
  await expect(proposal.getByTestId("proposal-gone")).toHaveCount(0);
  await card.getByRole("button", { name: "Save change" }).click();
  await expect(proposal.getByTestId("proposal-changed")).toHaveText(
    "Changed to weekdays at 8:30 AM New York.",
  );
  expect(await routinesOf(botId)).toMatchObject([
    { id: routine.id, schedule: { expr: "30 8 * * 1-5" } },
  ]);
});

test("#3807: a brief deleted since its change was proposed is said deleted, once its own read says so", async ({
  page,
}) => {
  const botId = await seedBot(url(), "Saltwort");
  const chat = await seedTask(url(), botId, "Mornings");
  const routine = await briefIn(botId, chat);
  await openTask(page, url(), "Saltwort", "Mornings");
  await send(page, PROPOSE_AGAIN);
  const proposal = page.getByTestId("transcript").getByTestId("proposal");
  await expect(proposal.getByRole("heading", { name: "Change this brief" })).toBeVisible();
  const removed = await seedCommand<{ status: string }>(url(), (stamp, state) => ({
    type: "removeRoutine",
    stamp,
    id: routine.id,
    listedOn: state.connection.hello,
  }));
  expect(removed.status).toBe("removed");
  await expect(proposal.getByTestId("proposal-gone")).toHaveText(
    "The brief this changes was deleted.",
  );
});

test("#3890: a save in a time zone chosen by another of its names leaves its receipt", async ({
  page,
}) => {
  const botId = await seedBot(url(), "Sandwort");
  const chat = await seedTask(url(), botId, "Mornings");
  const routine = await briefIn(botId, chat, "0 8 * * 1-5", "US/Eastern");
  await openTask(page, url(), "Sandwort", "Mornings");
  await send(page, PROPOSE_AGAIN);
  const proposal = page.getByTestId("transcript").getByTestId("proposal");
  const card = proposal.getByTestId("repeat-card");
  await card.getByLabel("Time zone").selectOption("US/Eastern");
  await card.getByRole("button", { name: "Save change" }).click();
  await expect(proposal.getByTestId("proposal-changed")).toHaveText(
    /^Changed to weekdays at 8:30 AM \S.*\.$/,
  );
  expect(await routinesOf(botId)).toMatchObject([
    { id: routine.id, schedule: { expr: "30 8 * * 1-5", tz: "US/Eastern" } },
  ]);
});

test("#3890: a change proposed to a paused brief says it is paused and names no next brief, and saving it keeps it paused", async ({
  page,
}) => {
  const botId = await seedBot(url(), "Eelgrass");
  const chat = await seedTask(url(), botId, "Mornings");
  const routine = await briefIn(botId, chat);
  const paused = await seedCommand<RoutineWrite>(url(), (stamp, state) => ({
    type: "setRoutineEnabled",
    id: routine.id,
    enabled: false,
    stamp,
    listedOn: state.connection.hello,
  }));
  expect(paused.status).toBe("saved");
  await openTask(page, url(), "Eelgrass", "Mornings");
  await send(page, PROPOSE_AGAIN);
  const proposal = page.getByTestId("transcript").getByTestId("proposal");
  const card = proposal.getByTestId("repeat-card");
  await expect(card.getByRole("heading", { name: "Change this brief" })).toBeVisible();
  await expect(card.getByTestId("proposal-now")).toHaveText("Eelgrass's brief is paused.");
  // Paused, it sends nothing, so no next brief is named.
  await expect(card.getByTestId("repeat-first")).toHaveText("");
  await card.getByRole("button", { name: "Save change" }).click();
  await expect(proposal.getByTestId("proposal-changed")).toHaveText(
    "Changed to weekdays at 8:30 AM New York.",
  );
  expect(await routinesOf(botId)).toMatchObject([
    { id: routine.id, enabled: false, schedule: { expr: "30 8 * * 1-5" } },
  ]);
});

test("#3890: on an engine from before receipts, a proposal offers no press and asks for the update", async ({
  page,
}) => {
  const botId = await seedBot(url(), "Seablite");
  await seedTask(url(), botId, "Mornings");
  // The page is told the engine's welcome as one from before receipts says it: without them.
  await page.routeWebSocket(/\/bridge(\?|$)/, (ws) => {
    const server = ws.connectToServer();
    server.onMessage((message) => {
      const data = JSON.parse(String(message)) as BridgeServerMessage;
      const connection =
        data.type === "patch"
          ? data.patch.set?.connection
          : data.type === "hello" || data.type === "state"
            ? data.state.connection
            : undefined;
      if (connection) delete connection.proposalReceipts;
      ws.send(JSON.stringify(data));
    });
  });
  await openTask(page, url(), "Seablite", "Mornings");
  await send(page, PROPOSE_ASK);
  const proposal = page.getByTestId("transcript").getByTestId("proposal");
  await expect(proposal.getByTestId("proposal-update")).toHaveText(
    "Update the engine to turn this on from chat.",
  );
  await expect(proposal).toHaveText(
    "Seablite proposed weekdays at 8:00 AM New York.Update the engine to turn this on from chat.",
  );
  await expect(proposal.getByRole("button")).toHaveCount(0);
  expect(await routinesOf(botId)).toEqual([]);
});

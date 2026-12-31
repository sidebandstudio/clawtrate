// A brief proposed in chat, on the engine (#3807): what its card says after a press is the receipt
// the engine kept on the card's line from that press and its answer, never what the routines say
// now. A card no press was taken on stays a card to check and change; a card with a receipt stays
// one under a later proposal; and a routine is called deleted only once its own read says so,
// never because a list left it out. A new brief's card reads no routines: a Turn on the engine
// refuses, the chat having a brief made elsewhere, says so in its place. Each card's press is its
// own write, and a change proposed for one brief never writes another. A paused brief is said
// paused, and an engine from before receipts is offered no press at all. The page is a viewer of a
// web host on an engine of this file's own (own-engine.ts), whose scripted agent proposes when
// asked.

import { expect, test, type Page } from "@playwright/test";
import { PROPOSE_AGAIN, PROPOSE_ASK } from "../apps/desktop/src/engine/scripted-agents.ts";
import type {
  BotRoutines,
  BridgeClientMessage,
  BridgeServerMessage,
  ProposalPress,
  Routine,
  RoutineWrite,
} from "../packages/core/src/index.ts";
import { openTask } from "./handed.ts";
import { ownEngine } from "./own-engine.ts";
import { seedBot, seedCommand, seedTask } from "./seed.ts";
import { pickFrom } from "../e2e/pick-from.ts";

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

/** The brief renamed and moved to 9:00 in another app. A card shows its time, never its name. */
async function changedElsewhere(routine: Routine) {
  const saved = await seedCommand<RoutineWrite>(url(), (stamp) => ({
    type: "updateBriefRoutine",
    id: routine.id,
    ifChange: routine.change,
    stamp,
    edit: { name: "Renamed brief", schedule: { ...routine.schedule, expr: "0 9 * * 1-5" } },
  }));
  expect(saved.status).toBe("saved");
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
  // Changed in another app: the card says what the brief is now, keeps its own proposal, and says
  // nothing was changed by it. Save is held to the brief the card shows, so it waits for this one.
  await changedElsewhere(routine);
  await expect(card.getByTestId("proposal-now")).toContainText(
    "Yellowhammer sends this brief weekdays at 9:00 AM New York.",
  );
  await expect(card.getByRole("heading", { name: "Change this brief" })).toBeVisible();
  await expect(card.getByLabel("Time", { exact: true })).toHaveValue("08:30");
  await expect(proposal.getByTestId("proposal-changed")).toHaveCount(0);
  // The card's own press saves its change and leaves the new name, and its receipt is that write.
  await card.getByRole("button", { name: "Save change" }).click();
  await expect(proposal.getByTestId("proposal-changed")).toHaveText(
    "Changed to weekdays at 8:30 AM New York.",
  );
  expect(await routinesOf(botId)).toMatchObject([
    { id: routine.id, name: "Renamed brief", schedule: { expr: "30 8 * * 1-5" } },
  ]);
});

test("#3807: Save change before the card knows of an edit elsewhere is refused and keeps what was typed, and saves once the card shows that edit", async ({
  page,
}) => {
  const botId = await seedBot(url(), "Linnet");
  const chat = await seedTask(url(), botId, "Mornings");
  const routine = await briefIn(botId, chat);
  // While `holding`, no answer to the card's own reads of the brief reaches the page.
  let holding = false;
  const reads = new Set<string>();
  const held: Array<() => void> = [];
  await page.routeWebSocket(/\/bridge(\?|$)/, (ws) => {
    const server = ws.connectToServer();
    ws.onMessage((message) => {
      const request = JSON.parse(String(message)) as BridgeClientMessage;
      if (request.command.type === "readRoutine") reads.add(request.id);
      server.send(message);
    });
    server.onMessage((message) => {
      const answer = JSON.parse(String(message)) as BridgeServerMessage;
      if (holding && answer.type === "result" && reads.has(answer.id))
        held.push(() => ws.send(message));
      else ws.send(message);
    });
  });
  await openTask(page, url(), "Linnet", "Mornings");
  await send(page, PROPOSE_AGAIN);
  const proposal = page.getByTestId("transcript").getByTestId("proposal");
  const card = proposal.getByTestId("repeat-card");
  const now = card.getByTestId("proposal-now");
  const time = card.getByLabel("Time", { exact: true });
  await expect(now).toContainText("Linnet sends this brief weekdays at 8:00 AM New York.");
  await time.fill("08:45");
  holding = true;
  await changedElsewhere(routine);
  await card.getByRole("button", { name: "Save change" }).click();
  await expect(card.getByRole("alert")).toHaveText("Couldn't save: it changed meanwhile.");
  await expect(now).toContainText("Linnet sends this brief weekdays at 8:00 AM New York.");
  await expect(time).toHaveValue("08:45");
  await expect(proposal.getByTestId("proposal-changed")).toHaveCount(0);
  expect(await routinesOf(botId)).toMatchObject([
    { id: routine.id, name: "Renamed brief", schedule: { expr: "0 9 * * 1-5" } },
  ]);
  // The card reads the brief again: what was typed is still there, and Save goes through.
  holding = false;
  for (const go of held.splice(0)) go();
  await expect(now).toContainText("Linnet sends this brief weekdays at 9:00 AM New York.");
  await expect(time).toHaveValue("08:45");
  await card.getByRole("button", { name: "Save change" }).click();
  await expect(proposal.getByTestId("proposal-changed")).toHaveText(
    "Changed to weekdays at 8:45 AM New York.",
  );
  expect(await routinesOf(botId)).toMatchObject([
    { id: routine.id, name: "Renamed brief", schedule: { expr: "45 8 * * 1-5" } },
  ]);
});

test("#3890: a new brief's card reads no routines, and a Turn on for a chat given a brief elsewhere is refused in the card's place", async ({
  page,
}) => {
  const botId = await seedBot(url(), "Pipistrelle");
  const chat = await seedTask(url(), botId, "Mornings");
  const reads: string[] = [];
  await page.routeWebSocket(/\/bridge(\?|$)/, (ws) => {
    const server = ws.connectToServer();
    ws.onMessage((message) => {
      const { command } = JSON.parse(String(message)) as BridgeClientMessage;
      if (command.type === "readBotRoutines" || command.type === "readRoutine")
        reads.push(command.type);
      server.send(message);
    });
  });
  await openTask(page, url(), "Pipistrelle", "Mornings");
  await send(page, PROPOSE_ASK);
  const proposal = page.getByTestId("transcript").getByTestId("proposal");
  const card = proposal.getByTestId("repeat-card");
  await expect(card.getByLabel("Time", { exact: true })).toHaveValue("08:00");
  // Another app makes a 10:00 brief in the chat: the card is still the new brief it proposed.
  const other = await briefIn(botId, chat, "0 10 * * 1-5");
  await expect.poll(async () => (await routinesOf(botId)).length).toBe(1);
  await expect(card.getByRole("heading", { name: "A brief on a schedule" })).toBeVisible();
  await card.getByRole("button", { name: "Turn on" }).click();
  // The engine's answer to the press says what comes next: refused, in the card's place.
  await expect(proposal).toHaveText(
    "Couldn't turn it on. This chat already has a brief routine.Open in Routines",
  );
  await expect(proposal.getByRole("button", { name: "Open in Routines" })).toBeVisible();
  await expect(proposal.getByTestId("proposal-turned-on")).toHaveCount(0);
  expect(reads).toEqual([]);
  expect(await routinesOf(botId)).toMatchObject([
    { id: other.id, schedule: { expr: "0 10 * * 1-5" } },
  ]);
});

test("#3890: each card's Turn on is its own write: a later card never sends an earlier card's unanswered press", async ({
  page,
}) => {
  const botId = await seedBot(url(), "Mallow");
  await seedTask(url(), botId, "Mornings");
  let first: { message: string; id: string } | null = null;
  let second: string | null = null;
  const commands: Array<{ id: string; proposal: string; expr: string }> = [];
  await page.routeWebSocket(/\/bridge(\?|$)/, (ws) => {
    const server = ws.connectToServer();
    ws.onMessage((message) => {
      const request = JSON.parse(String(message)) as BridgeClientMessage;
      if (request.command.type !== "createBriefRoutine") return server.send(message);
      commands.push({
        id: request.command.commandId!,
        proposal: request.command.proposal!.proposalId,
        expr: request.command.input.schedule.expr!,
      });
      // The first card's Turn on: its answer lost, and the create held back.
      if (first === null) {
        first = { message: String(message), id: request.id };
        return ws.send(
          JSON.stringify({
            type: "result",
            id: request.id,
            ok: true,
            value: { status: "unknown", error: "The engine didn't answer." },
          }),
        );
      }
      // The second card's: the first reaches the engine just ahead of it.
      if (second === null && commands.length === 2) {
        second = String(message);
        return server.send(first.message);
      }
      server.send(message);
    });
    server.onMessage((message) => {
      const answer = JSON.parse(String(message)) as BridgeServerMessage;
      if (answer.type === "result" && answer.id === first?.id && second !== null) {
        server.send(second);
        return;
      }
      ws.send(message);
    });
  });
  await openTask(page, url(), "Mallow", "Mornings");
  const transcript = page.getByTestId("transcript");
  const proposals = transcript.getByTestId("proposal");
  await send(page, PROPOSE_ASK);
  await proposals.last().getByRole("button", { name: "Turn on" }).click();
  await expect(proposals.last().getByRole("alert")).toHaveText(
    "Not confirmed. The engine didn't answer.",
  );
  await send(page, PROPOSE_AGAIN);
  const latest = proposals.last();
  await expect(latest.getByRole("heading", { name: "A brief on a schedule" })).toBeVisible();
  await expect(latest.getByLabel("Time", { exact: true })).toHaveValue("08:30");
  await latest.getByRole("button", { name: "Turn on" }).click();
  // The first card's own write is its receipt; the second card's own write is refused.
  await expect(proposals.first()).toHaveText("Turned on for weekdays at 8:00 AM New York.");
  await expect(latest).toHaveText(
    "Couldn't turn it on. This chat already has a brief routine.Open in Routines",
  );
  expect(commands.map((each) => each.expr)).toEqual(["0 8 * * 1-5", "30 8 * * 1-5"]);
  expect(new Set(commands.map((each) => each.proposal)).size).toBe(2);
  expect(new Set(commands.map((each) => each.id)).size).toBe(2);
  expect(await routinesOf(botId)).toMatchObject([{ schedule: { expr: "0 8 * * 1-5" } }]);
  // A change proposed now saves from its own card, with its own receipt.
  await send(page, PROPOSE_AGAIN);
  const change = transcript.getByTestId("repeat-card");
  await expect(change.getByRole("heading", { name: "Change this brief" })).toBeVisible();
  await change.getByRole("button", { name: "Save change" }).click();
  await expect(proposals).toHaveText([
    "Turned on for weekdays at 8:00 AM New York.",
    "Mallow proposed weekdays at 8:30 AM New York.",
    "Changed to weekdays at 8:30 AM New York.",
  ]);
  expect(await routinesOf(botId)).toMatchObject([{ schedule: { expr: "30 8 * * 1-5" } }]);
});

test("#3890: a change proposed for a brief since deleted is refused for its replacement in the same chat", async ({
  page,
}) => {
  const botId = await seedBot(url(), "Celandine");
  const chat = await seedTask(url(), botId, "Mornings");
  const original = await briefIn(botId, chat);
  // The card's Save change is held: what it sent is kept here, and never reaches the engine.
  const observed: ProposalPress[] = [];
  await page.routeWebSocket(/\/bridge(\?|$)/, (ws) => {
    const server = ws.connectToServer();
    ws.onMessage((message) => {
      const request = JSON.parse(String(message)) as BridgeClientMessage;
      if (request.command.type === "updateBriefRoutine" && request.command.proposal) {
        observed.push(request.command.proposal);
        return;
      }
      server.send(message);
    });
  });
  await openTask(page, url(), "Celandine", "Mornings");
  await send(page, PROPOSE_AGAIN);
  await page.getByTestId("proposal").getByRole("button", { name: "Save change" }).click();
  await expect.poll(() => observed.length).toBe(1);
  const removed = await seedCommand<{ status: string }>(url(), (stamp, state) => ({
    type: "removeRoutine",
    id: original.id,
    stamp,
    listedOn: state.connection.hello,
  }));
  expect(removed.status).toBe("removed");
  const replacement = await briefIn(botId, chat);
  expect(replacement.id).not.toBe(original.id);
  await expect(page.getByTestId("proposal-gone")).toBeVisible();
  // The press, sent for the replacement with its own guard: refused whole.
  const result = await seedCommand<RoutineWrite>(url(), (stamp) => ({
    type: "updateBriefRoutine",
    id: replacement.id,
    ifChange: replacement.change,
    edit: { schedule: { ...replacement.schedule, expr: "30 8 * * 1-5" } },
    proposal: observed[0],
    stamp,
  }));
  expect(result.status).toBe("refused");
  expect(
    await seedCommand(url(), (stamp) => ({ type: "readRoutine", id: replacement.id, stamp })),
  ).toMatchObject({ change: replacement.change, schedule: { expr: "0 8 * * 1-5" } });
  await page.reload();
  await expect(page.getByTestId("proposal-gone")).toHaveText("The brief this changes was deleted.");
  await expect(page.getByTestId("proposal-changed")).toHaveCount(0);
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
  await pickFrom(card.getByLabel("Time zone"), "Eastern");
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

test("#3890: on an engine from before receipts, a proposal offers no press, reads no routine and explains the limit", async ({
  page,
}) => {
  const botId = await seedBot(url(), "Seablite");
  await seedTask(url(), botId, "Mornings");
  // The page is told the engine's welcome as one from before receipts says it: without them.
  const reads: string[] = [];
  await page.routeWebSocket(/\/bridge(\?|$)/, (ws) => {
    const server = ws.connectToServer();
    ws.onMessage((message) => {
      const { command } = JSON.parse(String(message)) as BridgeClientMessage;
      if (command.type === "readBotRoutines" || command.type === "readRoutine")
        reads.push(command.type);
      server.send(message);
    });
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
    "This version of the engine can't turn this on from chat.",
  );
  await expect(proposal).toHaveText(
    "Seablite proposed weekdays at 8:00 AM New York.This version of the engine can't turn this on from chat.",
  );
  await expect(proposal.getByRole("button")).toHaveCount(0);
  expect(reads).toEqual([]);
  expect(await routinesOf(botId)).toEqual([]);
});

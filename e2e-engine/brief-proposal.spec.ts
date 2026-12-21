// A brief on a schedule proposed in chat, on the engine (#3807): the person asks a bot for a brief
// at a time, and the bot shows a card proposing it. Nothing is scheduled until the person turns it
// on from the card, through the same create as Repeat this brief; a new time the bot proposes is
// saved through the routine's own guarded edit. The page is a viewer of a web host on an engine of
// this file's own (own-engine.ts), whose scripted agent proposes when asked.

import { expect, test, type Page } from "@playwright/test";
import {
  ASKED_BRIEF_TITLE,
  MY_BRIEF_TITLE,
  PROPOSE_AGAIN,
  PROPOSE_ASK,
} from "../apps/desktop/src/engine/scripted-agents.ts";
import type {
  BotRoutines,
  BridgeClientMessage,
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

/** Runs the routine now, and waits for its run's turn to end as `ended`. */
async function runNow(id: string, ended: "done" | "failed") {
  const ran = await seedCommand<{ status: string }>(url(), (stamp, state) => ({
    type: "runRoutineNow",
    id,
    listedOn: state.connection.hello,
    stamp,
  }));
  expect(ran.status).toBe("started");
  await expect
    .poll(async () => {
      const routine = await seedCommand<Routine | null>(url(), () => ({ type: "readRoutine", id }));
      return routine?.lastStatus === "error" ? "failed" : (routine?.lastTurn ?? null);
    })
    .toBe(ended);
}

test("#3807: a brief proposed in chat is set up only from its card, and one schedule stays through a new time, two days and a pause", async ({
  page,
  browser,
}) => {
  const botId = await seedBot(url(), "Fenwick");
  const chat = await seedTask(url(), botId, "Mornings");
  await openTask(page, url(), "Fenwick", "Mornings");
  const transcript = page.getByTestId("transcript");
  // A brief asked for first, under it the offer to repeat it.
  await send(page, "Write me a brief");
  await expect(transcript.getByRole("article", { name: ASKED_BRIEF_TITLE })).toBeVisible();
  const offer = transcript.getByTestId("repeat-offer");
  await expect(offer).toContainText("Repeat this brief");
  /** The live line of the brief routine: only ever under the brief. */
  const live = transcript.getByText(/ sends this brief /);

  // The preview: the bot, the days, the time, what it reads, a quiet day and where. It names no
  // first brief: only the engine works out when that is, once the routine is made.
  await send(page, PROPOSE_ASK);
  const card = transcript.getByTestId("proposal").getByTestId("repeat-card");
  await expect(card.getByRole("heading", { name: "A brief on a schedule" })).toBeVisible();
  await expect(card.getByTestId("repeat-bot")).toHaveText("Fenwick");
  await expect(card.getByLabel("Time", { exact: true })).toHaveValue("08:00");
  for (const day of ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"])
    await expect(card.getByRole("button", { name: day })).toHaveAttribute("aria-pressed", "true");
  await expect(card.getByRole("button", { name: "Sunday" })).toHaveAttribute(
    "aria-pressed",
    "false",
  );
  await expect(card.getByTestId("proposal-reads")).toHaveText(
    "Your bots' work since the last brief, questions waiting on you, routines due today and tasks that need you.",
  );
  await expect(card.getByTestId("proposal-quiet")).toHaveText(
    "A short brief says so. If it can't run, this chat says why instead.",
  );
  await expect(card.getByText("This chat", { exact: true })).toBeVisible();
  await expect(card.getByTestId("repeat-first")).toHaveText(
    "From Fenwick to this chat and your phone.",
  );
  // It never takes the keys from the composer, and the offer under the brief stands aside for it.
  await expect(page.getByTestId("composer-input")).toBeFocused();
  await expect(offer).toHaveCount(0);

  // Change the time, then cancel: nothing is scheduled.
  await card.getByLabel("Time", { exact: true }).fill("07:45");
  await expect(card.getByLabel("Time", { exact: true })).toHaveValue("07:45");
  await expect(card.getByTestId("repeat-first")).toHaveText(
    "From Fenwick to this chat and your phone.",
  );
  await card.getByRole("button", { name: "Cancel" }).click();
  await expect(transcript.getByTestId("proposal-cancelled")).toHaveText(
    "Cancelled. Nothing was set up.",
  );
  expect(await routinesOf(botId)).toHaveLength(0);
  await expect(offer).toContainText("Repeat this brief");

  // Asked again, the earlier one says what it proposed, and Turn on sets up one brief routine.
  await send(page, PROPOSE_ASK);
  await expect(transcript.getByTestId("proposal-earlier")).toHaveText(
    "Fenwick proposed weekdays at 8:00 AM New York.",
  );
  await expect(offer).toHaveCount(0);
  await transcript.getByTestId("repeat-card").getByRole("button", { name: "Turn on" }).click();
  // A receipt in the card's place; the live line only under the brief.
  await expect(transcript.getByTestId("proposal-turned-on")).toHaveText(
    "Turned on for weekdays at 8:00 AM New York.",
  );
  await expect(live).toHaveCount(1);
  await expect(transcript.getByTestId("repeat-on")).toContainText(
    "Fenwick sends this brief weekdays at 8:00 AM New York.",
  );
  const [made, ...more] = await routinesOf(botId);
  expect(more).toHaveLength(0);
  expect(made).toMatchObject({
    purpose: "brief",
    text: "Write my brief.",
    sharedSessionKey: chat,
    schedule: { kind: "cron", expr: "0 8 * * 1-5", tz: NY },
    deliver: { chat: true, phone: true },
    enabled: true,
  });

  // Another app on the same engine sees the same schedule.
  const second = await browser.newContext({ timezoneId: NY, locale: "en-US" });
  const other = await second.newPage();
  await openTask(other, url(), "Fenwick", "Mornings");
  await expect(other.getByTestId("transcript").getByTestId("proposal-turned-on")).toHaveText(
    "Turned on for weekdays at 8:00 AM New York.",
  );
  await expect(other.getByTestId("transcript").getByText(/ sends this brief /)).toHaveCount(1);
  await expect(other.getByTestId("repeat-card")).toHaveCount(0);
  await second.close();

  // A new time the bot proposes is a change to that routine, saved as proposed.
  await send(page, PROPOSE_AGAIN);
  const change = transcript.getByTestId("repeat-card");
  await expect(change.getByRole("heading", { name: "Change this brief" })).toBeVisible();
  await expect(change.getByTestId("proposal-now")).toContainText(
    "Fenwick sends this brief weekdays at 8:00 AM New York.",
  );
  await expect(change.getByLabel("Time", { exact: true })).toHaveValue("08:30");
  await expect(change.getByTestId("repeat-first")).toHaveText(
    "From Fenwick to this chat and your phone.",
  );
  await change.getByRole("button", { name: "Save change" }).click();
  await expect(transcript.getByTestId("proposal-changed")).toHaveText(
    "Changed to weekdays at 8:30 AM New York.",
  );
  await expect(live).toHaveCount(1);
  await expect(transcript.getByTestId("repeat-on")).toContainText(
    "Fenwick sends this brief weekdays at 8:30 AM New York.",
  );
  const saved = await routinesOf(botId);
  expect(saved).toMatchObject([{ id: made!.id, schedule: { expr: "30 8 * * 1-5", tz: NY } }]);

  // A day with nothing new: its brief says so.
  await runNow(made!.id, "done");
  const brief = transcript.getByRole("article", { name: MY_BRIEF_TITLE });
  await expect(brief.getByTestId("brief-read")).toHaveText("Read nothing.");
  await expect(brief.getByRole("region", { name: "Needs you" })).toContainText(
    "Nothing needs you.",
  );
  // A day whose source fails: said as a failure, never as another day with nothing new.
  const edited = await seedCommand<RoutineWrite>(url(), (stamp) => ({
    type: "updateBriefRoutine",
    id: made!.id,
    stamp,
    edit: { text: "Write my brief, but the source fails." },
  }));
  expect(edited.status).toBe("saved");
  await runNow(made!.id, "failed");
  await expect(
    transcript.getByRole("group").filter({ hasText: "Write my brief, but the source fails." }),
  ).toContainText("Failed");
  await expect(transcript.getByRole("alert")).toContainText("Fenwick couldn't finish this turn");
  await expect(
    transcript.locator(".exchange-note").filter({ hasText: "This run failed:" }),
  ).toHaveText(/^This run failed: The brief's source couldn't be r/);
  await expect(transcript.getByRole("article", { name: MY_BRIEF_TITLE })).toHaveCount(1);
  // The asked brief and the quiet day's: nothing more.
  await expect(transcript.getByTestId("brief-read")).toHaveCount(2);
  expect(await routinesOf(botId)).toHaveLength(1);

  // Paused from under the delivered brief: still the one routine, now off.
  const repeat = transcript.getByTestId("message").getByTestId("repeat");
  await repeat.getByTestId("repeat-on").getByRole("button", { name: "Edit" }).click();
  await repeat.getByTestId("repeat-card").getByRole("button", { name: "Turn off" }).click();
  await expect(repeat.getByTestId("repeat-paused")).toHaveText("Fenwick's brief is paused.Turn on");
  await expect(transcript.getByTestId("proposal-changed")).toHaveText(
    "Changed to weekdays at 8:30 AM New York.",
  );
  const paused = await routinesOf(botId);
  expect(paused).toMatchObject([{ id: made!.id, enabled: false }]);
});

// The engine makes the routine, but its answer is lost. The card's next Turn on sends the same
// create; the engine answers it with the routine already made, and makes no second one.
test("#3807: Turn on again after a lost answer makes no second schedule", async ({ page }) => {
  const botId = await seedBot(url(), "Pipit");
  await seedTask(url(), botId, "Evenings");
  const ids: string[] = [];
  let held: { message: string; id: string } | null = null;
  let retry: string | null = null;
  await page.routeWebSocket(/\/bridge(\?|$)/, (ws) => {
    const server = ws.connectToServer();
    ws.onMessage((message) => {
      const request = JSON.parse(String(message)) as BridgeClientMessage;
      if (request.command.type !== "createBriefRoutine") return server.send(message);
      ids.push(request.command.commandId!);
      if (held === null) {
        held = { message: String(message), id: request.id };
        return ws.send(
          JSON.stringify({
            type: "result",
            id: request.id,
            ok: true,
            value: { status: "unknown", error: "The engine didn't answer." },
          }),
        );
      }
      // The first reaches the engine late, just ahead of the second.
      retry = String(message);
      server.send(held.message);
    });
    server.onMessage((message) => {
      const answer = JSON.parse(String(message)) as BridgeServerMessage;
      if (answer.type === "result" && answer.id === held?.id && retry !== null) {
        return server.send(retry);
      }
      ws.send(message);
    });
  });
  await openTask(page, url(), "Pipit", "Evenings");
  await send(page, PROPOSE_ASK);
  const card = page.getByTestId("transcript").getByTestId("repeat-card");
  await card.getByRole("button", { name: "Turn on" }).click();
  await expect(card.getByTestId("repeat-first")).toHaveText(
    "Not confirmed. The engine didn't answer.",
  );
  expect(await routinesOf(botId)).toHaveLength(0);
  await card.getByRole("button", { name: "Turn on" }).click();
  await expect(page.getByTestId("proposal-turned-on")).toHaveText(
    "Turned on for weekdays at 8:00 AM New York.",
  );
  expect(ids).toEqual([ids[0], ids[0]]);
  expect(await routinesOf(botId)).toHaveLength(1);
});

// Sundays at 2:30 AM, from 1:00 AM on the Sunday the clocks spring forward: the engine's own next
// run is 3:30 AM that day. Before Turn on, the card names no first brief, only where it goes.
test("#3890: before Turn on, a proposal names no first brief of its own, on a spring-forward Sunday too", async ({
  page,
}) => {
  const botId = await seedBot(url(), "Chicory");
  await seedTask(url(), botId, "Mornings");
  await openTask(page, url(), "Chicory", "Mornings");
  await page.clock.setFixedTime(Date.parse("2027-03-14T06:00:00Z"));
  await send(page, PROPOSE_ASK);
  const card = page.getByTestId("transcript").getByTestId("proposal").getByTestId("repeat-card");
  for (const day of ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Sunday"])
    await card.getByRole("button", { name: day, exact: true }).click();
  await card.getByLabel("Time", { exact: true }).fill("02:30");
  await expect(card.getByLabel("Time", { exact: true })).toHaveValue("02:30");
  await expect(card.getByTestId("repeat-first")).toHaveText(
    "From Chicory to this chat and your phone.",
  );
  await card.getByRole("button", { name: "Turn on" }).click();
  await expect(page.getByTestId("proposal-turned-on")).toHaveText(
    "Turned on for Sunday at 2:30 AM New York.",
  );
  expect(await routinesOf(botId)).toMatchObject([{ schedule: { expr: "30 2 * * 0", tz: NY } }]);
});

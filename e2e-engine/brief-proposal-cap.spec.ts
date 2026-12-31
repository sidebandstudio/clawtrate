// A brief proposed in chat when the bot's routines fill the list (#3890): the app lists at most 200
// routines, by bot too, so a new brief's card never looks for a brief made elsewhere. Its Turn on is
// one create, and the engine's answer to it says what comes next: refused, when another app made a
// brief for the chat while the press was on its way. The engine here is this file's own, with 200
// older routines of the same bot put in its record while it was stopped.

import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, test, type Page } from "@playwright/test";
import { PROPOSE_ASK } from "../apps/desktop/src/engine/scripted-agents.ts";
import { devRunDir } from "../apps/desktop/src/host/runtime.ts";
import type { BotRoutines, BridgeClientMessage, RoutineWrite } from "../packages/core/src/index.ts";
import { stopChild } from "../e2e/global-setup.ts";
import { cleanUpEngine, engineRecord, startEngineHost } from "./global-setup.ts";
import { openTask } from "./handed.ts";
import { seedBot, seedCommand, seedTask } from "./seed.ts";

const NY = "America/New_York";
const ROOT = join(import.meta.dirname, "..");
const LISTED = 200;

test.use({ timezoneId: NY, locale: "en-US" });

async function send(page: Page, words: string) {
  const field = page.getByTestId("composer-input");
  await field.fill(words);
  await field.press("Enter");
}

test("#3890: with the bot's routines past the list, a Turn on that crossed a brief made elsewhere is refused in the card's place", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const record = engineRecord();
  let host = await startEngineHost(record, process.env.CLAWTRATE_E2E_STATIC!);
  try {
    const botId = await seedBot(host.url, "Thrift");
    await stopChild(host.child);
    // 200 older routines of the same bot, paused, made before any this check makes.
    const home = join(devRunDir(ROOT, record.instances[0]!.name), "engine");
    const db = new DatabaseSync(join(home, "record.sqlite"));
    try {
      const put = db.prepare(
        `INSERT INTO check_ins (id, bot_id, name, text, schedule_json, target, enabled, paused_reason,
           made_by, created_at)
         VALUES (?, ?, ?, 'Write a note.', ?, 'new-task', 0, 'person', 'person', ?)`,
      );
      const weekly = JSON.stringify({ kind: "cron", expression: "0 23 * * 6", timeZone: NY });
      for (let n = 1; n <= LISTED; n += 1) put.run(`older-${n}`, botId, `Older ${n}`, weekly, n);
    } finally {
      db.close();
    }
    host = await startEngineHost(record, process.env.CLAWTRATE_E2E_STATIC!);
    const url = host.url;
    const chat = await seedTask(url, botId, "Mornings");
    // The press's create waits until another app has made a 10:00 brief for the chat.
    const reads: string[] = [];
    let release: (() => void) | undefined;
    await page.routeWebSocket(/\/bridge(\?|$)/, (ws) => {
      const server = ws.connectToServer();
      ws.onMessage((message) => {
        const { command } = JSON.parse(String(message)) as BridgeClientMessage;
        if (command.type === "readBotRoutines" || command.type === "readRoutine")
          reads.push(command.type);
        if (command.type === "createBriefRoutine" && release === undefined)
          release = () => server.send(message);
        else server.send(message);
      });
    });
    await openTask(page, url, "Thrift", "Mornings");
    await send(page, PROPOSE_ASK);
    const proposal = page.getByTestId("transcript").getByTestId("proposal");
    const card = proposal.getByTestId("repeat-card");
    await expect(card.getByLabel("Time", { exact: true })).toHaveValue("08:00");
    await card.getByRole("button", { name: "Turn on" }).click();
    await expect.poll(() => release !== undefined).toBe(true);
    const made = await seedCommand<RoutineWrite>(url, (stamp) => ({
      type: "createBriefRoutine",
      stamp,
      input: {
        botId,
        taskId: chat,
        name: "Weekday brief",
        text: "Write my brief.",
        schedule: {
          kind: "cron",
          expr: "0 10 * * 1-5",
          tz: NY,
          everyMs: null,
          at: null,
          name: null,
        },
        target: "other",
        reads: [{ kind: "tasks" }],
        deliver: { chat: true, phone: false },
      },
    }));
    if (made.status !== "saved") throw new Error(`no brief routine: ${JSON.stringify(made)}`);
    // The bot's list is full and leaves the brief made elsewhere out.
    const byBot = await seedCommand<BotRoutines>(url, () => ({ type: "readBotRoutines", botId }));
    expect(byBot.omitted).toBe(1);
    expect(byBot.routines.some((each) => each.id === made.routine.id)).toBe(false);
    release!();
    // Only the refusal can identify the routine missing from both lists.
    await expect(proposal).toHaveText(
      "Couldn't turn it on. This chat already has a brief routine.Open in Routines",
    );
    await expect(proposal.getByRole("button", { name: "Open in Routines" })).toBeVisible();
    await expect(proposal.getByTestId("proposal-turned-on")).toHaveCount(0);
    expect(reads).toEqual([]);
    await proposal.getByRole("button", { name: "Open in Routines" }).click();
    await expect(
      page.getByTestId("routines-view").getByRole("heading", { name: "Weekday brief" }),
    ).toBeVisible();
    // The brief made elsewhere is as it was made.
    expect(
      await seedCommand(url, (stamp) => ({ type: "readRoutine", stamp, id: made.routine.id })),
    ).toMatchObject({ id: made.routine.id, enabled: true, schedule: { expr: "0 10 * * 1-5" } });
  } finally {
    await stopChild(host.child);
    cleanUpEngine(record);
  }
});

// A brief proposed in chat when the routines list is full (#3890): the app lists at most 200
// routines, so which brief a chat has is never read from that list. A Turn on that lost to a brief
// made elsewhere finds the winner by reading the bot's routines, and the card becomes a change to
// it. The engine here is this file's own, with 200 older routines put in its record while it was
// stopped, ahead of the ones the check makes.

import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, test, type Page } from "@playwright/test";
import { PROPOSE_ASK } from "../apps/desktop/src/engine/scripted-agents.ts";
import { devRunDir } from "../apps/desktop/src/host/runtime.ts";
import type { RoutineWrite } from "../packages/core/src/index.ts";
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

test("#3890: with the routines list full, a Turn on that lost to a brief made elsewhere becomes a change to it", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const record = engineRecord();
  let host = await startEngineHost(record, process.env.CLAWTRATE_E2E_STATIC!);
  try {
    const older = await seedBot(host.url, "Seakale");
    await stopChild(host.child);
    // 200 older routines, paused, made before any this check makes: they fill the list.
    const home = join(devRunDir(ROOT, record.instances[0]!.name), "engine");
    const db = new DatabaseSync(join(home, "record.sqlite"));
    try {
      const put = db.prepare(
        `INSERT INTO check_ins (id, bot_id, name, text, schedule_json, target, enabled, paused_reason,
           made_by, created_at)
         VALUES (?, ?, ?, 'Write a note.', ?, 'new-task', 0, 'person', 'person', ?)`,
      );
      const weekly = JSON.stringify({ kind: "cron", expression: "0 23 * * 6", timeZone: NY });
      for (let n = 1; n <= LISTED; n += 1) put.run(`older-${n}`, older, `Older ${n}`, weekly, n);
    } finally {
      db.close();
    }
    host = await startEngineHost(record, process.env.CLAWTRATE_E2E_STATIC!);
    const url = host.url;
    const botId = await seedBot(url, "Thrift");
    const chat = await seedTask(url, botId, "Mornings");
    // The press's first read of Thrift's routines waits until another app has made a 10:00 brief.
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
    await openTask(page, url, "Thrift", "Mornings");
    await send(page, PROPOSE_ASK);
    const proposal = page.getByTestId("transcript").getByTestId("proposal");
    const card = proposal.getByTestId("repeat-card");
    await expect(card.getByLabel("Time", { exact: true })).toHaveValue("08:00");
    await expect(card.getByRole("button", { name: "Turn on" })).toBeEnabled();
    armed = true;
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
    release!();
    // The shared list is full and leaves the winner out.
    const shared = async () => {
      let seen: { omitted: number; listed: boolean } | undefined;
      await seedCommand(url, (_stamp, state) => {
        const { routines, omitted } = state.routines;
        seen = { omitted, listed: routines.some((each) => each.id === made.routine.id) };
        return { type: "readBotRoutines", botId };
      });
      return seen;
    };
    await expect.poll(shared).toEqual({ omitted: 1, listed: false });
    // No receipt and no new words: the card is a change to the brief that won.
    await expect(card.getByRole("heading", { name: "Change this brief" })).toBeVisible();
    await expect(card.getByTestId("proposal-now")).toContainText(
      "Thrift sends this brief weekdays at 10:00 AM New York.",
    );
    await expect(card.getByLabel("Time", { exact: true })).toHaveValue("08:00");
    await expect(card.getByRole("alert")).toHaveCount(0);
    await expect(proposal.getByTestId("proposal-turned-on")).toHaveCount(0);
    // Saved from the card, that write is its receipt.
    await card.getByRole("button", { name: "Save change" }).click();
    await expect(proposal.getByTestId("proposal-changed")).toHaveText(
      "Changed to weekdays at 8:00 AM New York.",
    );
  } finally {
    await stopChild(host.child);
    cleanUpEngine(record);
  }
});

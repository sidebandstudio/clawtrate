// A bot tells what the plans have left and what the bots used this week (#9110), from the record.
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { readUsage } from "../src/tools/read-usage.ts";
import { ToolRefusal, type ToolContext } from "../src/tools/tool.ts";
import type { From } from "../src/turns/speaker.ts";
import { weekOf } from "../src/turns/week-limit.ts";
import { addPerson, recordPath, testRecord } from "./helpers.ts";

const NOW = Date.parse("2026-12-30T12:00:00Z");

function engine() {
  const path = recordPath();
  const record = testRecord(path);
  const db = new DatabaseSync(path);
  const owner: From = { allowed: "owner", owner: true };
  let n = 0;
  const commit = (kind: string, payload: Record<string, unknown>, from = owner, at = NOW) =>
    record.commit({ id: `u-${++n}`, kind, payload, at: at + n, from });
  const taskId = String(commit("task.create", { botId: "bot-1" }).events[0]?.taskId);
  const ask = (from?: From, at = NOW) => {
    commit("message.send", { taskId, text: "How much is left?" }, from, at);
    const turnId = record.snapshot(taskId).turns.at(-1)!.id;
    commit("turn.begin", { turnId }, owner, at);
    try {
      const context = { record, taskId, botId: "bot-1", turnId, now: () => at };
      return readUsage.run({}, context as unknown as ToolContext);
    } catch (error) {
      if (!(error instanceof ToolRefusal)) throw error;
      return { refused: error.message };
    } finally {
      commit("turn.end", { turnId, status: "finished" }, owner, at);
    }
  };
  return { db, record, commit, ask };
}

it("#9110: a bot says how much of a plan is used and left and when it resets, and what each bot used this week", () => {
  const e = engine();
  const agent = e.record.view((state) => state.bot("bot-1"))!.agent;
  const limits = {
    windows: [
      { id: "five_hour", usedPercent: 42.4, resetsAt: "2026-12-30T15:00:00Z" },
      { id: "seven_day", usedPercent: 61, resetsAt: "2027-01-02T15:00:00Z" },
    ],
  };
  e.db
    .prepare(
      `INSERT OR REPLACE INTO subscription_state (subscription_id, limits_json, limits_seen_at)
       VALUES (?, ?, ?)`,
    )
    .run(agent, JSON.stringify(limits), NOW - 60_000);
  e.db
    .prepare(
      `INSERT INTO run_use (turn_id, ended_at, bot_id, agent, reported, part, tokens_read, tokens_written)
       VALUES ('earlier', ?, 'bot-1', ?, 1, 0, 1200, 34)`,
    )
    .run(NOW - 60_000, agent);
  const said = e.ask();
  expect(said).toMatchObject({ setting: { place: "usage" } });
  const { text } = said as { text: string };
  expect(text).toContain("5-hour limit: 42% used, 58% left, resets ");
  expect(text).toContain("weekly limit: 61% used, 39% left, resets ");
  expect(text).toContain(": 1,234 tokens");
});

it("#9110: with nothing known yet it says so, and a Member is told who can see it", () => {
  const e = engine();
  const { text } = e.ask() as { text: string };
  expect(text).toContain("No program has said what is left yet.");
  expect(text).toContain("- None.");
  addPerson(e.db);
  expect(e.ask({ allowed: "operate", owner: false, person: "sam" })).toEqual({
    refused: "Only a Manager or the owner can see this.",
  });
});

it('#9348: "how much is left?" with nothing more means the plan, and a question about something else stays out', () => {
  expect(readUsage.description).toContain(
    '"How much is left?" with nothing more means their plan too: call it, look nowhere else, and ' +
      "don't add what else they may mean. It isn't for a question about something else, such as " +
      "disk space or a budget in a file.",
  );
});

it("#9419: a plan that stopped a run at its limit is used up, whatever percentage was read before", () => {
  const e = engine();
  const subscriptionId = e.record.view((state) => state.bot("bot-1"))!.agent;
  const until = NOW + 3 * 3_600_000;
  e.commit("subscription.out", { subscriptionId, until });
  expect((e.ask() as { text: string }).text).toContain(": used up, resets ");
  e.commit("subscription.limits", {
    subscriptionId,
    limits: {
      windows: [{ id: "five_hour", usedPercent: 91, resetsAt: new Date(until).toISOString() }],
    },
  });
  e.commit("subscription.out", { subscriptionId, until });
  const { text } = e.ask() as { text: string };
  expect(text).toContain(": used up, resets ");
  expect(text).not.toContain("9% left");
});

it("#9419: a limit for one week only is told that week, and not once it is over", () => {
  const e = engine();
  e.commit("bot.update", {
    botId: "bot-1",
    weekLimit: { tokens: 1_000_000, pause: true, once: true },
  });
  const use = (at: number, tokens: number) =>
    e.db
      .prepare(
        `INSERT INTO run_use (turn_id, ended_at, bot_id, agent, reported, part, tokens_read, tokens_written)
         VALUES (?, ?, 'bot-1', 'codex', 1, 0, ?, 0)`,
      )
      .run(`use-${at}`, at, tokens);
  use(NOW - 1000, 200_000);
  expect((e.ask() as { text: string }).text).toContain(
    "200,000 tokens of its weekly limit of 1,000,000",
  );
  const next = weekOf(NOW).to + 3_600_000;
  use(next - 1000, 1_200_000);
  const { text } = e.ask(undefined, next) as { text: string };
  expect(text).toContain("1,200,000 tokens");
  expect(text).not.toContain("weekly limit of");
});

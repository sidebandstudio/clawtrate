// A planned run that couldn't start says so once in the chat its runs go to, with why and what puts
// it right, and every time it comes due is in the routine's runs.
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import {
  createCheckInScheduler,
  type CheckIn,
  type CheckInRun,
  type EngineRecord,
} from "../src/index.ts";
import { recordPath, testRecord } from "./helpers.ts";

const HOUR = 60 * 60_000;
const T0 = Date.UTC(2026, 11, 7, 9, 0);
const HOURLY = { kind: "every", ms: HOUR, anchor: T0 };
const MODEL = "didn't run: Bot has no model chosen. Choose one in Bot's settings.";
const FOLDER = "didn't run: Bot's folder is missing. Put it back, or remove Bot.";

function engine(away?: () => { away: string; two?: true } | undefined) {
  const path = recordPath();
  const record = testRecord(path, { newId: randomUUID });
  let now = T0;
  const clock = { now: () => now, after: () => () => {} };
  const scheduler = createCheckInScheduler({ record, clock, ...(away && { away }) });
  let commands = 0;
  const command = (kind: string, payload: object) => {
    const done = record.commit({ id: `p-${++commands}`, kind, payload: { ...payload }, at: now });
    expect(done.receipt.error).toBeNull();
    return done;
  };
  return {
    record,
    command,
    create(schedule: object = HOURLY, more = {}): string {
      const given = { botId: "bot-1", name: "Stock", text: "Count it.", schedule, ...more };
      const made = command("checkin.create", given).events[0]!.payload.checkIn;
      return (made as CheckIn).id;
    },
    /** The bot's row as something outside a command leaves it. */
    bot(fields: Record<string, string | null>) {
      const db = new DatabaseSync(path);
      for (const [name, value] of Object.entries(fields))
        db.prepare(`UPDATE bots SET ${name} = ? WHERE id = 'bot-1'`).run(value);
      db.close();
    },
    /** The chat holds a published brief. */
    brief() {
      const db = new DatabaseSync(path);
      db.prepare("UPDATE messages SET brief_json = '{}'").run();
      db.close();
    },
    /** The run that waits to begin is over. */
    done() {
      const turnId = record
        .shell()
        .tasks.flatMap((task) => record.snapshot(task.id).turns)
        .at(-1)!.id;
      command("turn.begin", { turnId, canSteer: false });
      command("turn.end", { turnId, status: "finished" });
    },
    /** What comes due at each hour after T0, by its number. */
    due(...hours: number[]) {
      for (const hour of hours) {
        now = T0 + hour * HOUR;
        scheduler.tick();
      }
    },
  };
}
/** The bot runs on an agent that needs a chosen model, and has none. */
const noModel = { agent: "opencode", subscription: "opencode", model: null };
const ready = { agent: "codex", subscription: null };
const noFolder = { status: "failed", failure: "missing" };

const runs = (record: EngineRecord, checkInId: string): CheckInRun[] => {
  const answer = record.readers()["checkin.runs"]!({ checkInId, limit: 200 });
  return (answer as { value: { runs: CheckInRun[] } }).value.runs;
};
const messages = (record: EngineRecord) =>
  record.shell().tasks.flatMap((task) => record.snapshot(task.id).messages);
const lines = (record: EngineRecord) =>
  messages(record)
    .filter((message) => message.role === "system")
    .map((message) => message.text);

describe("a planned run that couldn't start", () => {
  it("#9532: is said once in the routine's chat, and each time it came due is in its runs", () => {
    const e = engine();
    const id = e.create();
    e.bot(noModel);
    e.due(1, 2, 3);
    expect(lines(e.record)).toEqual([`“Stock” ${MODEL}`]);
    expect(e.record.shell().tasks).toHaveLength(1);
    expect(e.record.shell().tasks[0]).toMatchObject({ title: "Stock", unread: false });
    expect(runs(e.record, id).map((run) => [run.slot, run.status, run.turnId])).toEqual(
      [3, 2, 1].map((hour) => [T0 + hour * HOUR, "failed", null]),
    );
    expect(messages(e.record)[0]).toMatchObject({ checkInId: id });
    expect(messages(e.record)[0]).not.toHaveProperty("missedRun");
  });

  it("#9532: is said again for another reason, and for the same one after a run that started", () => {
    const e = engine();
    e.create(HOURLY, { target: "one-task" });
    e.bot(noModel);
    e.due(1);
    e.bot(noFolder);
    e.due(2);
    e.bot({ status: "ready", failure: null });
    e.due(3);
    expect(lines(e.record)).toEqual([`“Stock” ${MODEL}`, `“Stock” ${FOLDER}`]);
    e.bot(ready);
    e.due(4);
    expect(messages(e.record).at(-1)).toMatchObject({ role: "person", text: "Count it." });
    e.done();
    e.bot(noModel);
    e.due(5, 6);
    expect(lines(e.record).at(-1)).toBe(`“Stock” ${MODEL}`);
    expect(lines(e.record)).toHaveLength(3);
    expect(e.record.shell().tasks).toHaveLength(1);
  });

  it.each([
    [noFolder, "Bot's folder is missing. Put it back, or remove Bot."],
    [{ status: "failed", failure: null }, "Bot couldn't be set up."],
    [{ status: "creating", failure: null }, "Bot is still being set up."],
  ])("#9605: has in its history why its bot wasn't ready, as the chat says it", (bot, why) => {
    const e = engine();
    const id = e.create();
    e.bot(bot);
    e.due(1, 2);
    expect(lines(e.record)).toEqual([`“Stock” didn't run: ${why}`]);
    expect(runs(e.record, id).map((run) => run.reason)).toEqual([why, why]);
    expect(e.record.view((state) => state.checkIn(id)?.lastError)).toBe(why);
  });

  it("#9532: goes to the chat of the last run, and isn't said again once that chat is archived", () => {
    const e = engine();
    const id = e.create();
    e.due(1);
    const [chat] = e.record.shell().tasks;
    e.done();
    e.bot(noFolder);
    e.due(2);
    expect(e.record.shell().tasks).toHaveLength(1);
    expect(e.record.snapshot(chat!.id).messages.at(-1)).toMatchObject({
      role: "system",
      text: `“Stock” ${FOLDER}`,
    });
    e.command("task.archive", { taskId: chat!.id });
    e.due(3);
    expect(e.record.shell().tasks).toEqual([]);
    expect(runs(e.record, id)[0]).toMatchObject({ status: "failed", taskId: null });
  });

  it("#9532: comes after the line of the times it was missed before, in the same chat", () => {
    const e = engine();
    e.create({ kind: "cron", expression: "0 10 * * *", timeZone: "UTC" });
    e.bot(noModel);
    e.due(25);
    expect(lines(e.record)).toEqual([
      expect.stringContaining('The routine "Stock" was missed'),
      `“Stock” ${MODEL}`,
    ]);
    expect(e.record.shell().tasks).toHaveLength(1);
  });

  it("#9532: a brief's routine says nothing under a brief, where the app says it already", () => {
    const e = engine();
    const id = e.create(HOURLY, {
      ...{ target: "one-task", purpose: "brief", reads: [{ kind: "tasks" }] },
      deliver: { chat: true, phone: false },
    });
    e.due(1);
    e.done();
    e.brief();
    e.bot(noModel);
    e.due(2);
    expect(lines(e.record)).toEqual([]);
    expect(runs(e.record, id)[0]).toMatchObject({ status: "failed", turnId: null });
  });

  it("#9532: says nothing of a routine that is paused, or whose bot was deleted", () => {
    const e = engine();
    const id = e.create();
    e.command("checkin.disable", { checkInId: id });
    e.bot(noModel);
    e.due(1);
    e.command("checkin.enable", { checkInId: id });
    e.bot({ status: "removed" });
    e.due(2, 3);
    expect(e.record.shell().tasks).toEqual([]);
  });
});

describe("a one-time routine whose bot's computer wasn't connected", () => {
  it.each([
    [{ away: "Studio" }, "Studio wasn't connected."],
    [{ away: "Studio", two: true as const }, "Two computers had connected as Studio."],
  ])("#9532: says in its chat that it didn't run, as it won't come due again", (away, why) => {
    const e = engine(() => away);
    const id = e.create({ kind: "once", at: T0 + HOUR });
    e.due(1, 2);
    expect(messages(e.record)).toMatchObject([
      {
        role: "system",
        checkInId: id,
        text: `“Stock” didn't run: ${why}`,
        missedRun: { kind: "routine-away", name: "Stock", dueAt: T0 + HOUR, timeZone: "UTC" },
      },
    ]);
    expect(runs(e.record, id)).toMatchObject([{ status: "skipped-away", reason: why }]);
    // An app from before would say that this computer was away: a list, or a brief's quote of the
    // chat, gets the words alone.
    expect(e.record.shell().tasks[0]).toMatchObject({ preview: `“Stock” didn't run: ${why}` });
    expect(e.record.shell().tasks[0]).not.toHaveProperty("missedRun");
  });

  it("#9532: a repeating one says nothing there, as it comes due again", () => {
    const e = engine(() => ({ away: "Studio" }));
    const id = e.create();
    e.due(1, 2);
    expect(e.record.shell().tasks).toEqual([]);
    expect(runs(e.record, id)).toHaveLength(2);
  });
});

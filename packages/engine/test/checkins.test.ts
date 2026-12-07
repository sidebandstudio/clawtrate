import { randomUUID } from "node:crypto";
import { ScriptedAgent } from "@clawtrate/agents";
import { describe, expect, it, onTestFinished } from "vitest";
import {
  botChanged,
  checkInDeciders,
  createCheckInScheduler,
  createTurnRunner,
  Live,
  type CheckIn,
  type CheckInRun,
  type EngineRecord,
  type Message,
  type RecordOptions,
} from "../src/index.ts";
import { recordPath, testRecord } from "./helpers.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const T0 = Date.UTC(2026, 11, 7, 9, 0);
/** How late a cron run may still fire. */
const GRACE = 10 * MINUTE;

/** A clock the test sets by hand; nothing waits on its timers. */
function handClock(start = T0) {
  let time = start;
  return {
    now: () => time,
    after: () => () => {},
    set(at: number) {
      time = at;
    },
  };
}

/** Lets a test remove, restore and purge a bot until bots are in the record. */
const BOT_CHANGES: RecordOptions = {
  deciders: {
    "test.bot": (_state, command) => ({
      events: [{ kind: "test.bot", payload: command.payload }],
      effects: [],
    }),
  },
  projectors: {
    "test.bot": (db, event) =>
      botChanged(db, String(event.payload.botId), event.payload.change as "removed"),
  },
};

function engine(path = recordPath(), options: RecordOptions = {}) {
  const record = testRecord(path, { newId: randomUUID, ...BOT_CHANGES, ...options });
  const clock = handClock();
  const reply = [{ type: "say", pieces: ["Done."] }] as const;
  const runner = createTurnRunner({
    record,
    agents: new Map([["scripted", new ScriptedAgent({ turns: Array(20).fill(reply) })]]),
    resolveBot: async () => ({ folder: "/bots/ada", agent: "scripted", instructions: "" }),
    live: new Live(),
    clock: { now: clock.now, after: () => () => {} },
  });
  onTestFinished(() => runner.close());
  const worker = record.startWorker({ handlers: runner.handlers, now: clock.now });
  const scheduler = createCheckInScheduler({ record, clock });
  let commands = 0;
  const command = (kind: string, payload: Record<string, unknown>) =>
    record.commit({ id: `person-${++commands}`, kind, payload, at: clock.now() });
  return { record, clock, worker, scheduler, command };
}

type Engine = ReturnType<typeof engine>;

const create = (e: Engine, schedule: Record<string, unknown>, more = {}) => {
  const result = e.command("checkin.create", {
    botId: "bot-1",
    name: "Morning",
    text: "Plan the day.",
    schedule,
    ...more,
  });
  expect(result.receipt.error).toBeNull();
  return (result.events[0]?.payload.checkIn as CheckIn).id;
};

const list = (record: EngineRecord, botId?: string): CheckIn[] =>
  (record.read("checkins.list", botId === undefined ? {} : { botId }) as { value: CheckIn[] })
    .value;
const checkIn = (record: EngineRecord, id: string): CheckIn | undefined =>
  list(record).find((one) => one.id === id);
const runs = (record: EngineRecord, checkInId: string): CheckInRun[] =>
  (record.read("checkin.runs", { checkInId }) as { value: { runs: CheckInRun[] } }).value.runs;

/** Every message a check-in sent or left, in all tasks, oldest first. */
function messagesOf(record: EngineRecord, checkInId: string): Message[] {
  return record
    .shell()
    .tasks.flatMap((task) => record.snapshot(task.id).messages)
    .filter((message) => message.checkInId === checkInId)
    .sort((a, b) => a.createdAt - b.createdAt);
}
const sent = (record: EngineRecord, checkInId: string) =>
  messagesOf(record, checkInId).filter((message) => message.role === "person");

describe("check-ins", () => {
  it("an every whose anchor is past fires at the next multiple and moves on by its interval", async () => {
    const e = engine();
    const id = create(e, { kind: "every", ms: HOUR, anchor: T0 - 3.5 * HOUR });
    expect(checkIn(e.record, id)?.nextRunAt).toBe(T0 + 0.5 * HOUR);
    e.clock.set(T0 + 0.5 * HOUR - 1);
    expect(e.scheduler.tick()).toBe(0);
    e.clock.set(T0 + 0.5 * HOUR);
    expect(e.scheduler.tick()).toBe(1);
    await e.worker.drain();
    expect(sent(e.record, id).map((message) => message.text)).toEqual(["Plan the day."]);
    expect(checkIn(e.record, id)).toMatchObject({ nextRunAt: T0 + 1.5 * HOUR, lastStatus: "sent" });
    // The turn it queued ran like a person's would.
    const [task] = e.record.shell().tasks;
    expect(task).toMatchObject({ botId: "bot-1", title: "Morning", status: "done" });
  });

  it("a cron in a time zone keeps its wall time across a daylight-saving change", () => {
    const e = engine();
    e.clock.set(Date.UTC(2026, 2, 28, 7, 0));
    const schedule = { kind: "cron", expression: "0 8 * * *", timeZone: "Europe/London" };
    const id = create(e, schedule);
    // 08:00 in London is 08:00 UTC the day before the change and 07:00 UTC the day after.
    expect(checkIn(e.record, id)?.nextRunAt).toBe(Date.UTC(2026, 2, 28, 8, 0));
    e.clock.set(Date.UTC(2026, 2, 28, 8, 0, 1));
    expect(e.scheduler.tick()).toBe(1);
    expect(checkIn(e.record, id)?.nextRunAt).toBe(Date.UTC(2026, 2, 29, 7, 0));
  });

  it("the same tick twice, or two engines on one record, sends once", async () => {
    const path = recordPath();
    const e = engine(path);
    const other = engine(path);
    const id = create(e, { kind: "once", at: T0 + MINUTE });
    e.clock.set(T0 + MINUTE);
    other.clock.set(T0 + MINUTE);
    // Both read the run as due before either fires it.
    const due = list(other.record)[0]?.nextRunAt;
    e.scheduler.tick();
    e.scheduler.tick();
    other.record.commit({
      id: `effect:checkin:${id}:${due}`,
      kind: "checkin.fire",
      payload: { checkInId: id, slot: due },
      at: T0 + MINUTE,
    });
    other.scheduler.tick();
    expect(sent(e.record, id)).toHaveLength(1);
    expect(runs(e.record, id)).toHaveLength(1);
  });

  it("a once turns itself off after it fires and keeps its last status", () => {
    const e = engine();
    const id = create(e, { kind: "once", at: T0 + HOUR });
    e.clock.set(T0 + HOUR);
    e.scheduler.tick();
    expect(checkIn(e.record, id)).toMatchObject({
      enabled: false,
      pausedReason: null,
      nextRunAt: null,
      lastStatus: "sent",
    });
    e.clock.set(T0 + 2 * HOUR);
    expect(e.scheduler.tick()).toBe(0);
    expect(sent(e.record, id)).toHaveLength(1);
  });

  it("a cron run missed by less than the grace fires; one missed by more is skipped with one line", () => {
    const e = engine();
    const schedule = { kind: "cron", expression: "0 8 * * *", timeZone: "UTC" };
    const late = create(e, schedule, { name: "Late" });
    const missed = create(e, schedule, { name: "Missed", target: "one-task" });
    const eight = Date.UTC(2026, 11, 8, 8, 0);
    expect(checkIn(e.record, late)?.nextRunAt).toBe(eight);
    // The late one is fired within its grace, the missed one is not looked at until past it.
    e.clock.set(eight + GRACE);
    e.record.commit({
      id: "late-fire",
      kind: "checkin.fire",
      payload: { checkInId: late, slot: eight },
      at: e.clock.now(),
    });
    expect(sent(e.record, late)).toHaveLength(1);

    e.clock.set(eight + GRACE + 1);
    e.scheduler.tick();
    expect(runs(e.record, missed)).toMatchObject([{ status: "skipped-missed", slot: eight }]);
    expect(checkIn(e.record, missed)?.nextRunAt).toBe(eight + 24 * HOUR);
    // Missed again the next day: still the one line.
    e.clock.set(eight + 24 * HOUR + HOUR);
    e.scheduler.tick();
    expect(runs(e.record, missed).map((run) => run.status)).toEqual([
      "skipped-missed",
      "skipped-missed",
    ]);
    const lines = messagesOf(e.record, missed);
    expect(lines.map(({ role, text }) => [role, text])).toEqual([
      ["system", 'The check-in "Missed" was missed at 2026-12-08 08:00 (UTC).'],
    ]);
    expect(sent(e.record, missed)).toHaveLength(0);
  });

  it("many missed every runs fire once", () => {
    const e = engine();
    const id = create(e, { kind: "every", ms: HOUR, anchor: T0 });
    e.clock.set(T0 + 10.5 * HOUR);
    e.scheduler.tick();
    e.scheduler.tick();
    expect(sent(e.record, id)).toHaveLength(1);
    expect(checkIn(e.record, id)?.nextRunAt).toBe(T0 + 11 * HOUR);
  });

  it("skips a run while its last one has not finished, and one-task keeps its task", async () => {
    const e = engine();
    const id = create(e, { kind: "every", ms: HOUR, anchor: T0 + HOUR }, { target: "one-task" });
    e.clock.set(T0 + HOUR);
    e.scheduler.tick();
    // Its turn is still queued at the next run.
    e.clock.set(T0 + 2 * HOUR);
    e.scheduler.tick();
    expect(runs(e.record, id).map((run) => run.status)).toEqual(["skipped-busy", "sent"]);
    await e.worker.drain();
    e.clock.set(T0 + 3 * HOUR);
    e.scheduler.tick();
    await e.worker.drain();
    expect(runs(e.record, id).map((run) => run.status)).toEqual(["sent", "skipped-busy", "sent"]);
    const tasks = new Set(sent(e.record, id).map((message) => message.taskId));
    expect(tasks.size).toBe(1);
    expect(e.record.shell().tasks).toHaveLength(1);
    expect(checkIn(e.record, id)?.taskId).toBe([...tasks][0]);
  });

  it("new-task makes a task each run", async () => {
    const e = engine();
    const id = create(e, { kind: "every", ms: HOUR, anchor: T0 + HOUR });
    for (const hour of [1, 2]) {
      e.clock.set(T0 + hour * HOUR);
      e.scheduler.tick();
      await e.worker.drain();
    }
    const tasks = new Set(sent(e.record, id).map((message) => message.taskId));
    expect(tasks.size).toBe(2);
    expect(checkIn(e.record, id)?.taskId).toBeNull();
  });

  it("an import stays off until a person turns it on, and the same source imports once", () => {
    const e = engine();
    const schedule = { kind: "every", ms: HOUR, anchor: T0 };
    const id = create(e, schedule, { source: "jobs.json:morning" });
    const again = e.command("checkin.create", {
      botId: "bot-1",
      name: "Morning",
      text: "Plan the day.",
      schedule,
      source: "jobs.json:morning",
    });
    expect(again.receipt.status).toBe("accepted");
    expect(list(e.record)).toHaveLength(1);
    expect(checkIn(e.record, id)).toMatchObject({
      enabled: false,
      pausedReason: "imported",
      madeBy: "import",
      nextRunAt: null,
    });
    e.clock.set(T0 + 5 * HOUR);
    expect(e.scheduler.tick()).toBe(0);
    e.command("checkin.enable", { checkInId: id });
    expect(checkIn(e.record, id)).toMatchObject({ enabled: true, nextRunAt: T0 + 6 * HOUR });
    expect(e.record.shell().checkIns).toEqual([
      { botId: "bot-1", enabled: 1, nextRunAt: T0 + 6 * HOUR },
    ]);
  });

  it("run now sends at once and leaves the schedule where it was", () => {
    const e = engine();
    const id = create(e, { kind: "every", ms: HOUR, anchor: T0 + HOUR });
    e.clock.set(T0 + MINUTE);
    const ran = e.command("checkin.run", { checkInId: id });
    expect(ran.receipt.status).toBe("accepted");
    expect(sent(e.record, id)).toHaveLength(1);
    expect(checkIn(e.record, id)).toMatchObject({ nextRunAt: T0 + HOUR, enabled: true });
  });

  it("a removed bot's check-ins stop and come back as they were on restore; purged, they go", () => {
    const e = engine();
    const on = create(e, { kind: "every", ms: HOUR, anchor: T0 + HOUR });
    const off = create(e, { kind: "every", ms: HOUR, anchor: T0 + HOUR }, { name: "Off" });
    e.command("checkin.disable", { checkInId: off });
    e.command("test.bot", { botId: "bot-1", change: "removed" });
    expect(checkIn(e.record, on)).toMatchObject({ enabled: false, pausedReason: "bot-removed" });
    e.clock.set(T0 + HOUR);
    expect(e.scheduler.tick()).toBe(0);
    expect(e.record.shell().checkIns).toEqual([]);

    e.command("test.bot", { botId: "bot-1", change: "restored" });
    expect(checkIn(e.record, on)).toMatchObject({ enabled: true, pausedReason: null });
    expect(checkIn(e.record, off)).toMatchObject({ enabled: false, pausedReason: "person" });
    expect(e.scheduler.tick()).toBe(1);
    expect(sent(e.record, on)).toHaveLength(1);

    e.command("test.bot", { botId: "bot-1", change: "purged" });
    expect(list(e.record)).toEqual([]);
  });

  it("refuses a check-in for a bot that is not ready", () => {
    const ready = checkInDeciders((_state, botId) => botId === "bot-1");
    const e = engine(recordPath(), { deciders: { ...BOT_CHANGES.deciders, ...ready } });
    const refused = e.command("checkin.create", {
      botId: "bot-2",
      name: "Morning",
      text: "Plan the day.",
      schedule: { kind: "once", at: T0 + HOUR },
    });
    expect(refused.receipt).toMatchObject({ status: "refused", error: "That bot is not ready." });
    create(e, { kind: "once", at: T0 + HOUR });
  });
});

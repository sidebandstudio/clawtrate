import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { ScriptedAgent } from "@clawtrate/agents";
import { Cron } from "croner";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { CHECKIN_READERS } from "../src/checkins/reads.ts";
import { stateView } from "../src/state.ts";
import {
  botEffectHandlers,
  BOT_MIN_EVERY_MS,
  createCheckInScheduler,
  createTurnRunner,
  ENGINE_PROTOCOL,
  EVENT_RETENTION_MS,
  Live,
  MAX_LANES,
  type CheckIn,
  type CheckInRun,
  type EngineRecord,
  type HistoryRun,
  type ListedCheckIn,
  type ListedRun,
  type ShownCheckIn,
  type Message,
} from "../src/index.ts";
import { CHECKIN_DECIDERS } from "../src/checkins/commands.ts";
import { lastRun, nextRun } from "../src/checkins/schedule.ts";
import { tempDir } from "../../../test/temp-dir.ts";
import { moveTo, removeUnfinished } from "./moved.ts";
import { BEFORE_BRIEFS, BEFORE_SUBSCRIPTIONS, recordPath, testRecord } from "./helpers.ts";
import { connect, manualClock, owner, serve, SECRET } from "./socket.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const HALF_HOUR = 30 * MINUTE;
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

function engine(path = recordPath(), botsRoot?: string) {
  const record = testRecord(path, { newId: randomUUID });
  const clock = handClock();
  const reply = [{ type: "say", pieces: ["Done."] }] as const;
  const agent = new ScriptedAgent({ turns: Array(500).fill(reply) });
  const runner = createTurnRunner({
    record,
    agents: new Map([["scripted", agent]]),
    resolveBot: async () => ({ folder: "/bots/ada", agent: "scripted", instructions: "" }),
    live: new Live(),
    clock: { now: clock.now, after: () => () => {} },
  });
  onTestFinished(() => runner.close());
  const handlers = { ...runner.handlers, ...(botsRoot && botEffectHandlers(record, botsRoot)) };
  const worker = record.startWorker({ handlers, now: clock.now });
  const scheduler = createCheckInScheduler({ record, clock });
  let commands = 0;
  const command = (kind: string, payload: Record<string, unknown>) =>
    record.commit({ id: `person-${++commands}`, kind, payload, at: clock.now() });
  /** The bot's file work reported done: removed, restored or purged. */
  const bot = (work: "remove" | "restore" | "purge") =>
    record.commit({
      id: `report-${work}-${clock.now()}`,
      kind: "bot.settle",
      payload: { botId: "bot-1", work, ok: true, entry: "bot-1" },
      at: clock.now(),
    });
  return { record, clock, worker, scheduler, command, bot, agent };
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

type Page<T> = { next: { at: number; id: string } | null } & T;
const read = (record: EngineRecord, kind: string, payload: Record<string, unknown>) =>
  record.readers()[kind]?.(payload);
const page = <T>(record: EngineRecord, kind: string, payload: Record<string, unknown>): T => {
  const answer = read(record, kind, payload);
  if (answer === undefined || !("value" in answer)) throw new Error(JSON.stringify(answer));
  return answer.value as T;
};
/** Every check-in, page after page. */
function list(record: EngineRecord, botId?: string): ListedCheckIn[] {
  const all: ListedCheckIn[] = [];
  let after = null;
  do {
    const one: Page<{ checkIns: ListedCheckIn[] }> = page(record, "checkins.list", {
      ...(botId === undefined ? {} : { botId }),
      ...(after === null ? {} : { after }),
    });
    all.push(...one.checkIns);
    after = one.next;
  } while (after !== null);
  return all;
}
const checkIn = (record: EngineRecord, id: string): CheckIn | undefined => {
  const answer = read(record, "checkin.get", { checkInId: id });
  return answer !== undefined && "value" in answer ? (answer.value as CheckIn) : undefined;
};
/** Every run of the check-in, newest first, page after page. */
function runs(record: EngineRecord, checkInId: string): CheckInRun[] {
  const all: CheckInRun[] = [];
  let after = null;
  do {
    const one: Page<{ runs: CheckInRun[] }> = page(record, "checkin.runs", {
      checkInId,
      limit: 200,
      ...(after === null ? {} : { after }),
    });
    all.push(...one.runs);
    after = one.next;
  } while (after !== null);
  return all;
}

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
  it("#7206: listing routines checks for missing files in one indexed query without reading each file list", () => {
    const path = recordPath();
    const e = engine(path);
    const every = { kind: "every", ms: HOUR, anchor: T0 };
    const plain = create(e, every);
    const kept = create(e, every);
    const lost = create(e, every);
    const db = new DatabaseSync(path);
    const prepare = vi.spyOn(db, "prepare");
    try {
      const add = db.prepare(
        `INSERT INTO check_in_files (id, check_in_id, ordinal, name, type, size, hash, lost_at)
         VALUES (?, ?, ?, 'note.txt', 'text/plain', 1, 'hash', ?)`,
      );
      add.run("a", kept, 0, null);
      add.run("b", lost, 0, null);
      add.run("c", lost, 1, T0);
      const state = stateView(db);
      prepare.mockClear();
      const result = CHECKIN_READERS["checkins.list"]!(db, {}, state);
      if ("refused" in result) throw new Error(result.refused);
      const { checkIns } = result.value as { checkIns: ListedCheckIn[] };
      expect(checkIns.map((row) => row.id).sort()).toEqual([plain, kept, lost].sort());
      expect(checkIns.filter((row) => row.lostFile).map((row) => row.id)).toEqual([lost]);
      for (const row of checkIns) expect(row).not.toHaveProperty("files");
      const queries = prepare.mock.calls.filter(([sql]) => sql.includes("check_in_files"));
      expect(queries).toHaveLength(1);
      const plan = db.prepare(`EXPLAIN QUERY PLAN ${queries[0]![0]}`).all();
      expect(plan.map((step) => step.detail).join("\n")).toContain(
        "SEARCH check_in_files USING INDEX check_in_files_by_check_in",
      );
    } finally {
      prepare.mockRestore();
      db.close();
    }
  });

  it("#8985: a run in a chat with months of runs looks up the chat's creation, not all its events", async () => {
    const path = recordPath();
    const e = engine(path);
    create(e, { kind: "every", ms: HOUR, anchor: T0 }, { target: "one-task" });
    const db = new DatabaseSync(path);
    const prepare = vi.spyOn(DatabaseSync.prototype, "prepare");
    try {
      for (const hour of [1, 2]) {
        e.clock.set(T0 + hour * HOUR);
        e.scheduler.tick();
        await e.worker.drain();
      }
      const query = prepare.mock.calls.find(([sql]) => sql.includes("AS by_run"))![0];
      const plan = db.prepare(`EXPLAIN QUERY PLAN ${query}`).all();
      expect(plan.map((step) => step.detail)).toContain(
        "SEARCH made USING INTEGER PRIMARY KEY (rowid=?)",
      );
    } finally {
      prepare.mockRestore();
      db.close();
    }
  });

  it("#8337: waking during a file check sends one late interval run without a second catch-up", async () => {
    const e = engine();
    const id = create(e, { kind: "every", ms: HOUR, anchor: T0 });
    const scan = Promise.withResolvers<string[]>();
    const scheduler = createCheckInScheduler({ ...e, lostFiles: () => scan.promise });
    e.clock.set(T0 + HOUR);
    scheduler.tick();
    const awake = T0 + 3 * HOUR + MINUTE;
    e.clock.set(awake);
    scan.resolve([]);
    await scan.promise;
    await e.worker.drain();
    scheduler.tick();
    await scan.promise;
    expect(sent(e.record, id)).toHaveLength(1);
    expect(runs(e.record, id)).toMatchObject([{ slot: T0 + HOUR, firedAt: awake }]);
    expect(checkIn(e.record, id)?.nextRunAt).toBe(T0 + 4 * HOUR);
  });

  it("#8337: a missed hour does not hide one that came due during the file check", async () => {
    const e = engine();
    const id = create(e, { kind: "cron", expression: "0 * * * *", timeZone: "UTC" });
    const scan = Promise.withResolvers<string[]>();
    const scheduler = createCheckInScheduler({ ...e, lostFiles: () => scan.promise });
    e.clock.set(T0 + HOUR + GRACE + 1);
    scheduler.tick();
    e.clock.set(T0 + 2 * HOUR);
    scan.resolve([]);
    await scan.promise;
    expect(runs(e.record, id)).toMatchObject([{ slot: T0 + 2 * HOUR, status: "sent" }]);
    expect(checkIn(e.record, id)?.nextRunAt).toBe(T0 + 3 * HOUR);
  });

  it("#8337: a file check begun within the ten minutes keeps the scheduled run even if it finishes later", async () => {
    const e = engine();
    const id = create(e, { kind: "cron", expression: "0 10 * * *", timeZone: "UTC" });
    const scan = Promise.withResolvers<string[]>();
    const scheduler = createCheckInScheduler({ ...e, lostFiles: () => scan.promise });
    const due = T0 + HOUR;
    e.clock.set(due + GRACE);
    scheduler.tick();
    e.clock.set(due + GRACE + 1);
    scan.resolve([]);
    await scan.promise;
    expect(runs(e.record, id)).toMatchObject([
      { slot: due, firedAt: due + GRACE + 1, status: "sent" },
    ]);
  });

  it.each(["immediate", "shared"] as const)(
    "#8323: answers a read between due routines and respects edits, pauses and removals with a %s folder check",
    async (folder) => {
      const e = engine();
      await e.worker.stop();
      const ids = Array.from({ length: 20 }, () =>
        create(e, { kind: "once", at: T0 + HOUR }),
      ).sort();
      const [edit, pause, remove, move] = ids.slice(-5);
      const ran: string[] = [];
      const peer = await owner((await serve(e.record)).port);
      e.record.subscribe((event) => {
        if (event.kind !== "checkin.ran") return;
        ran.push(String(event.payload.checkInId));
        if (ran.length === 1)
          peer.send({ t: "read", id: "read", kind: "checkin.get", payload: { checkInId: edit } });
      });
      const clock = manualClock();
      clock.jump(T0);
      const recheckBot = vi.fn(() => (folder === "shared" ? Promise.resolve() : undefined));
      const scheduler = createCheckInScheduler({ record: e.record, clock, recheckBot });
      onTestFinished(() => scheduler.stop());
      scheduler.start();
      clock.advance(HOUR);
      expect(await peer.next()).toMatchObject({ t: "answer", id: "read", ok: true });
      expect(ran.length).toBeGreaterThan(0);
      expect(ran.length).toBeLessThan(ids.length - 5);
      e.clock.set(clock.now());
      e.command("checkin.update", { checkInId: edit, text: "New plan." });
      e.command("checkin.disable", { checkInId: pause });
      e.command("checkin.remove", { checkInId: remove });
      e.command("checkin.update", {
        checkInId: move,
        schedule: { kind: "once", at: T0 + 2 * HOUR },
      });
      clock.advance(MINUTE);
      await vi.waitFor(() =>
        expect(ran).toEqual(ids.filter((id) => ![pause, remove, move].includes(id))),
      );
      expect(sent(e.record, edit!)[0]?.text).toBe("New plan.");
      expect(checkIn(e.record, move!)?.nextRunAt).toBe(T0 + 2 * HOUR);
      expect(scheduler.lastError).toBeUndefined();
      if (folder === "shared") expect(recheckBot).toHaveBeenCalledTimes(1);
    },
  );

  it("#8323: a clock rollback between sends leaves the later cron slot due", async () => {
    const e = engine();
    await e.worker.stop();
    const hourly = { kind: "cron", expression: "0 * * * *", timeZone: "UTC" };
    const ids = [create(e, hourly), create(e, hourly)].sort();
    e.scheduler.start();
    onTestFinished(() => e.scheduler.stop());
    e.clock.set(T0 + 2 * HOUR);
    e.scheduler.tick();
    e.clock.set(T0 + HOUR);
    await new Promise((resolve) => setImmediate(resolve));
    expect(runs(e.record, ids[0]!)).toMatchObject([{ slot: T0 + 2 * HOUR }]);
    expect(runs(e.record, ids[1]!)).toMatchObject([{ slot: T0 + HOUR, firedAt: T0 + HOUR }]);
    expect(checkIn(e.record, ids[1]!)?.nextRunAt).toBe(T0 + 2 * HOUR);
  });

  it("#8323: a file replaced after its scan is checked again before the routine runs", async () => {
    const e = engine();
    await e.worker.stop();
    const taskId = e.command("task.create", { botId: "bot-1" }).receipt.made[0]!;
    const put = (name: string) =>
      e.command("file.put", {
        taskId,
        name,
        type: "text/plain",
        size: 1,
        hash: name[0]!.repeat(64),
        forRoutine: true,
      }).receipt.made[0]!;
    const id = create(e, { kind: "once", at: T0 + HOUR }, { files: [put("a.txt")] });
    const lostFiles = async () => {
      const file = e.record.view((s) => s.keptFiles(id)[0]!);
      return file.name === "b.txt" ? [file.id] : [];
    };
    const scheduler = createCheckInScheduler({ ...e, lostFiles });
    scheduler.start();
    onTestFinished(() => scheduler.stop());
    e.clock.set(T0 + HOUR);
    scheduler.tick();
    await Promise.resolve();
    const edit = e.command("checkin.update", { checkInId: id, files: [put("b.txt")] });
    expect(edit.receipt.error).toBeNull();
    await new Promise((resolve) => setImmediate(resolve));
    expect(runs(e.record, id)).toEqual([]);
    scheduler.tick();
    await vi.waitFor(() =>
      expect(runs(e.record, id)).toMatchObject([
        { status: "failed", reason: "b.txt is missing. Choose it again." },
      ]),
    );
  });

  it("#8323: a second sleep between sends leaves both missed runs attributed to the first sleep", async () => {
    const e = engine();
    const daily = { kind: "cron", expression: "0 10 * * *", timeZone: "UTC" };
    const ids = [create(e, daily), create(e, daily)];
    const clock = manualClock();
    clock.jump(T0);
    const scheduler = createCheckInScheduler({ record: e.record, clock });
    scheduler.start();
    onTestFinished(() => scheduler.stop());
    clock.advance(HOUR + 20 * MINUTE);
    clock.advance(HOUR);
    await new Promise((resolve) => setImmediate(resolve));
    for (const id of ids)
      expect(runs(e.record, id)).toMatchObject([
        { status: "skipped-missed", reason: "The computer was asleep when it was due." },
      ]);
  });

  it("#8323: closing mid-tick leaves only the remaining slots due on restart", async () => {
    const path = recordPath();
    const e = engine(path);
    await e.worker.stop();
    const ids = Array.from({ length: 8 }, () => create(e, { kind: "once", at: T0 + HOUR })).sort();
    e.clock.set(T0 + HOUR);
    e.scheduler.start();
    e.scheduler.tick();
    await new Promise((resolve) => setImmediate(resolve));
    e.scheduler.stop();
    const fired = ids.filter((id) => runs(e.record, id).length);
    expect(fired.length).toBeGreaterThan(0);
    expect(fired.length).toBeLessThan(ids.length);
    expect(fired).toEqual(ids.slice(0, fired.length));
    e.record.close();
    await new Promise((resolve) => setImmediate(resolve));
    expect(e.scheduler.lastError).toBeUndefined();
    const again = engine(path);
    again.clock.set(T0 + HOUR);
    expect(again.scheduler.tick()).toBe(ids.length - fired.length);
    expect(again.scheduler.tick()).toBe(0);
    for (const id of ids) expect(runs(again.record, id)).toHaveLength(1);
    await again.worker.drain();
  });

  it("#7940: repeated ticks share a pending file check and Stop prevents it from firing", async () => {
    const e = engine();
    const id = create(e, { kind: "every", ms: HOUR, anchor: T0 });
    const scan = Promise.withResolvers<string[]>();
    const lostFiles = vi.fn((_id: string, _stop: AbortSignal) => scan.promise);
    const scheduler = createCheckInScheduler({ ...e, lostFiles });
    e.clock.set(T0 + HOUR);
    scheduler.tick();
    scheduler.tick();
    expect(lostFiles).toHaveBeenCalledTimes(1);
    scheduler.stop();
    expect(lostFiles.mock.calls[0]![1].aborted).toBe(true);
    scan.resolve([]);
    await scan.promise;
    expect(runs(e.record, id)).toEqual([]);
    expect(checkIn(e.record, id)?.nextRunAt).toBe(T0 + HOUR);
  });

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
    // Neither the check-in's message nor the bot's reply was sent by a client: neither has a command.
    const messages = e.record.snapshot(task!.id).messages;
    expect(messages.map((message) => [message.role, message.commandId])).toEqual([
      ["person", null],
      ["bot", null],
    ]);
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

  it("a cron run missed by less than the grace fires; one missed by more is skipped with a line", () => {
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
    // Missed again the next day: a line for that day too (#6703).
    e.clock.set(eight + 24 * HOUR + HOUR);
    e.scheduler.tick();
    expect(runs(e.record, missed).map((run) => run.status)).toEqual([
      "skipped-missed",
      "skipped-missed",
    ]);
    const lines = messagesOf(e.record, missed);
    expect(lines.map(({ role, text }) => [role, text])).toEqual([
      ["system", 'The routine "Missed" was missed at 2026-12-08 08:00 (UTC).'],
      ["system", 'The routine "Missed" was missed at 2026-12-09 08:00 (UTC).'],
    ]);
    expect(sent(e.record, missed)).toHaveLength(0);
  });

  it("#6209: a missed run says the computer was asleep only when that is known", () => {
    const e = engine();
    const id = create(e, { kind: "cron", expression: "0 8 * * *", timeZone: "UTC" });
    let due = () => {};
    const start = () =>
      createCheckInScheduler({
        record: e.record,
        clock: { now: e.clock.now, after: (_, fn) => ((due = fn), () => {}) },
      }).start();
    const eight = Date.UTC(2026, 11, 8, 8, 0);
    // Awake until just before eight, then asleep for an hour.
    e.clock.set(eight - 5000);
    start();
    e.clock.set(eight + HOUR);
    due();
    // The engine starts an hour after the next one was due, and ticks on time.
    e.clock.set(eight + 25 * HOUR);
    start();
    e.clock.set(eight + 25 * HOUR + 5000);
    due();
    // Asleep again, but only after the third was due.
    e.clock.set(eight + 48 * HOUR + GRACE);
    start();
    e.clock.set(eight + 50 * HOUR);
    due();
    expect(runs(e.record, id).toReversed()).toMatchObject([
      { status: "skipped-missed", reason: "The computer was asleep when it was due." },
      { status: "skipped-missed", reason: "Its time was missed." },
      { status: "skipped-missed", reason: "Its time was missed." },
    ]);
  });

  describe("#6703: a routine whose computer was off for days", () => {
    const DAY = 24 * HOUR;
    /** 8:15 on that day of December 2026. The 8th is a Tuesday. */
    const at = (day: number, hour = 8, minute = 15) => Date.UTC(2026, 11, day, hour, minute);
    const daily = { kind: "cron", expression: "15 8 * * *", timeZone: "UTC" };
    const UNKNOWN = "Its time was missed.";
    const CLOSED = "Clawtrate was closed when it was due.";
    const report = (more = {}, schedule: Record<string, unknown> = daily, from = at(7, 12)) => {
      const e = engine();
      e.clock.set(from);
      return { e, id: create(e, schedule, more) };
    };
    /** The engine started at `now` on a computer that started at `booted`, and its first look. */
    const back = (e: Engine, now: number, booted?: number) => {
      let look = () => {};
      e.clock.set(now - 5000);
      createCheckInScheduler({
        record: e.record,
        clock: { now: e.clock.now, after: (_, fn) => ((look = fn), () => {}) },
        ...(booted !== undefined && { bootedAt: booted }),
      }).start();
      e.clock.set(now);
      look();
    };
    const missed = (e: Engine, id: string) =>
      runs(e.record, id)
        .toReversed()
        .map((run) => [run.slot, run.status, run.reason]);
    const lines = (e: Engine, id: string) =>
      messagesOf(e.record, id).filter((message) => message.role === "system");

    for (const target of ["one-task", "new-task"]) {
      it(`#6703: each missed day has its own run, with one line for the gap and nothing sent, for a ${target} routine`, () => {
        const { e, id } = report({ target });
        back(e, at(10, 18), at(10, 17));
        expect(missed(e, id)).toEqual(
          [8, 9, 10].map((day) => [at(day), "skipped-missed", UNKNOWN]),
        );
        // The newest is the latest day's, in the runs of the routine and as its last.
        const newest = page<{ runs: CheckInRun[] }>(e.record, "checkin.runs", {
          ...{ checkInId: id, limit: 1 },
        }).runs;
        expect(newest).toMatchObject([{ slot: at(10) }]);
        expect(page<{ runs: HistoryRun[] }>(e.record, "checkins.runs", {}).runs).toHaveLength(3);
        expect(lines(e, id)).toMatchObject([
          {
            text: 'The routine "Morning" was missed on 3 days, from 2026-12-08 08:15 (UTC) to 2026-12-10 08:15 (UTC).',
            missedRun: {
              ...{ kind: "routine-missed", dueAt: at(10), wallAt: at(10) },
              ...{ sinceWallAt: at(8), days: 3 },
            },
          },
        ]);
        expect(lines(e, id)[0]?.missedRun).not.toHaveProperty("why");
        expect(sent(e.record, id)).toEqual([]);
        expect(checkIn(e.record, id)).toMatchObject({
          ...{ enabled: true, nextRunAt: at(11), lastStatus: "skipped-missed" },
        });
        // Looked at again it adds nothing, and Friday's goes at its time.
        e.scheduler.tick();
        expect(runs(e.record, id)).toHaveLength(3);
        e.clock.set(at(11));
        expect(e.scheduler.tick()).toBe(1);
        expect(sent(e.record, id)).toHaveLength(1);
      });
    }

    it("#6703: a longer gap counts each day once and leaves out the days it was paused", () => {
      const { e, id } = report({ target: "one-task" });
      back(e, at(9, 18), at(9, 17));
      e.command("checkin.disable", { checkInId: id });
      // Thursday and Friday go by while it is paused.
      e.clock.set(at(11, 12));
      e.command("checkin.enable", { checkInId: id });
      back(e, at(16, 18), at(16, 17));
      expect(runs(e.record, id).toReversed()).toMatchObject(
        [8, 9, 12, 13, 14, 15, 16].map((day) => ({ slot: at(day), status: "skipped-missed" })),
      );
      expect(lines(e, id).map(({ missedRun }) => missedRun)).toMatchObject([
        { sinceWallAt: at(8), wallAt: at(9), days: 2 },
        { sinceWallAt: at(12), wallAt: at(16), days: 5 },
      ]);
      expect(checkIn(e.record, id)?.nextRunAt).toBe(at(17));
    });

    it("#6703: a day the person skipped is none of the missed ones, after the clock went back", () => {
      const { e, id } = report({ target: "one-task" });
      skipSlot(e, id, at(8));
      e.command("checkin.disable", { checkInId: id });
      e.clock.set(at(6, 12));
      e.command("checkin.enable", { checkInId: id });
      expect(checkIn(e.record, id)?.nextRunAt).toBe(at(7));
      back(e, at(10, 18), at(10, 17));
      expect(missed(e, id)).toEqual([7, 9, 10].map((day) => [at(day), "skipped-missed", UNKNOWN]));
      expect(lines(e, id)).toMatchObject([{ missedRun: { sinceWallAt: at(7), days: 3 } }]);
    });

    it("#6703: a missed day has a reason only from the computer's last start on, as Clawtrate may have been closed before it", () => {
      const { e, id } = report({ target: "one-task" });
      // The computer started again on Wednesday at noon, and Clawtrate on Thursday evening.
      back(e, at(10, 18), at(9, 12));
      expect(missed(e, id).map(([, , reason]) => reason)).toEqual([UNKNOWN, UNKNOWN, CLOSED]);
      // Not one reason for them all, so the line gives none.
      expect(lines(e, id)[0]?.missedRun).not.toHaveProperty("why");
      // On all the while with Clawtrate closed, and not started again: that is known for each day.
      const on = report({ target: "one-task" });
      back(on.e, at(10, 18), at(7, 13));
      expect(missed(on.e, on.id).map(([, , reason]) => reason)).toEqual([CLOSED, CLOSED, CLOSED]);
      expect(lines(on.e, on.id)).toMatchObject([{ missedRun: { days: 3, why: "closed" } }]);
      const other = report();
      back(other.e, at(8, 18));
      expect(missed(other.e, other.id)).toEqual([[at(8), "skipped-missed", UNKNOWN]]);
      expect(lines(other.e, other.id)[0]?.missedRun).not.toHaveProperty("days");
    });

    it("#6703: each record asks for its id without an argument, as one that takes none may refuse it", () => {
      const { e, id } = report({ target: "one-task" });
      const newId = (...given: unknown[]) => {
        if (given.length > 0) throw new TypeError("an id takes no argument");
        return randomUUID();
      };
      const decide = (kind: string, payload: Record<string, unknown>) =>
        e.record.view((state) =>
          CHECKIN_DECIDERS[kind]!(state, { id: "look", kind, payload, at: at(10, 18) }, newId),
        );
      const ran = (decision: ReturnType<typeof decide>) =>
        "refused" in decision
          ? decision.refused
          : decision.events.filter(({ kind }) => kind === "checkin.ran").length;
      expect(ran(decide("checkin.run", { checkInId: id }))).toBe(1);
      expect(ran(decide("checkin.fire", { checkInId: id, slot: at(8) }))).toBe(3);
    });

    it("#6703: back within today's ten minutes, the days before are missed and only today's is sent", () => {
      const { e, id } = report({ target: "one-task" });
      back(e, at(10, 8, 20), at(10, 8, 18));
      expect(runs(e.record, id).toReversed()).toMatchObject([
        { slot: at(8), status: "skipped-missed" },
        { slot: at(9), status: "skipped-missed" },
        { slot: at(10), status: "sent" },
      ]);
      expect(messagesOf(e.record, id).map(({ role }) => role)).toEqual(["system", "person"]);
      expect(checkIn(e.record, id)).toMatchObject({ lastStatus: "sent", nextRunAt: at(11) });
    });

    it("#6703: missed days and the run sent on time with them aren't said to be started by hand", () => {
      const { e, id } = report({ target: "one-task" });
      back(e, at(10), at(9, 12));
      e.command("checkin.run", { checkInId: id });
      for (const [kind, of] of [
        ["checkin.runs", { checkInId: id }],
        ["checkins.runs", {}],
      ] as const) {
        const { runs: all } = page<{ runs: ListedRun[] }>(e.record, kind, of);
        const told = all.map(({ slot, status, manual }) => [slot, status, manual]);
        expect(told).toHaveLength(4);
        expect(told).toEqual(
          expect.arrayContaining([
            [at(8), "skipped-missed", undefined],
            [at(9), "skipped-missed", undefined],
            [at(10), "sent", undefined],
            [at(10), "skipped-busy", true],
          ]),
        );
      }
    });

    it("#6703: a routine with a few times a day misses each, and one that runs all day a day at a time", () => {
      const twice = { ...daily, expression: "15 8,17 * * *" };
      const few = report({ target: "one-task" }, twice, at(8, 7));
      back(few.e, at(8, 18), at(8, 17, 50));
      expect(runs(few.e.record, few.id).toReversed()).toMatchObject([
        { slot: at(8) },
        { slot: at(8, 17) },
      ]);
      expect(lines(few.e, few.id)).toMatchObject([{ missedRun: { days: 1, sinceWallAt: at(8) } }]);

      const often = { ...daily, expression: "*/15 * * * *" };
      const { e, id } = report({ target: "one-task" }, often, at(8, 9, 50));
      e.clock.set(at(8, 10, 0));
      e.scheduler.tick();
      // Off from Tuesday morning, back on Friday: Wednesday and Thursday had no run at all.
      back(e, at(11, 8, 5), at(11, 8, 1));
      expect(runs(e.record, id).toReversed()).toMatchObject([
        { slot: at(8, 10, 0), status: "sent" },
        { slot: at(9, 0, 0), status: "skipped-missed" },
        { slot: at(10, 0, 0), status: "skipped-missed" },
        { slot: at(11, 8, 0) },
      ]);
    });

    it("#6703: a gap of years records the last one alone, a year of days", () => {
      const { e, id } = report({ target: "one-task" });
      const now = at(8, 18) + 3 * 365 * DAY;
      back(e, now, now - HOUR);
      const slots = runs(e.record, id).map((run) => run.slot);
      expect(slots).toHaveLength(365);
      expect(slots[0]).toBe(at(8) + 3 * 365 * DAY);
      expect(new Set(slots).size).toBe(365);
    });
  });

  describe("#5276: a routine whose bot's plan is used up", () => {
    const HALF = 30 * MINUTE;
    const usedUp = (e: Engine, until: number | null, subscriptionId = "codex") =>
      e.command("subscription.out", { subscriptionId, until });
    /** The clock moved to each half hour after T0, by its number, and what came due then run. */
    async function due(e: Engine, ...halves: number[]) {
      for (const half of halves) {
        e.clock.set(T0 + half * HALF);
        e.scheduler.tick();
        await e.worker.drain();
      }
    }
    const lines = (e: Engine, id: string) =>
      messagesOf(e.record, id).filter((message) => message.role === "system");
    const chats = (e: Engine) => e.record.shell().tasks.length;

    it("#5276: is skipped until the reset with one line in its chat, and runs by itself after it", async () => {
      const e = engine();
      const id = create(e, { kind: "every", ms: HALF, anchor: T0 });
      await due(e, 1);
      expect([chats(e), sent(e.record, id).length]).toEqual([1, 1]);
      const until = T0 + 4 * HALF - MINUTE;
      usedUp(e, until);
      await due(e, 2, 3);
      expect(runs(e.record, id).map((run) => [run.status, run.reason, run.turnId])).toEqual([
        ["skipped-run-limit", "Codex was used up.", null],
        ["skipped-run-limit", "Codex was used up.", null],
        ["sent", null, expect.any(String)],
      ]);
      expect(checkIn(e.record, id)).toMatchObject({ enabled: true, nextRunAt: T0 + 4 * HALF });
      // No chat of its own for either: the one line stands in the chat of the last run.
      expect([chats(e), sent(e.record, id).length]).toEqual([1, 1]);
      expect(lines(e, id)).toMatchObject([
        {
          text: "“Morning” didn't run: Codex was used up.",
          line: null,
          missedRun: {
            kind: "routine-plan-out",
            name: "Morning",
            dueAt: T0 + 2 * HALF,
            plan: { id: "codex", name: "Codex", until },
          },
        },
      ]);
      // An app from before would say that the computer was away of a chat whose shell names a miss.
      expect(e.record.shell().tasks[0]).not.toHaveProperty("missedRun");
      // Nothing is caught up on: the next one due runs.
      await due(e, 4);
      expect([chats(e), sent(e.record, id).length]).toEqual([2, 2]);
      expect(checkIn(e.record, id)?.lastStatus).toBe("sent");
    });

    it("#5276: leaves another line when the plan runs out again", async () => {
      const e = engine();
      const id = create(e, { kind: "every", ms: HALF, anchor: T0 }, { target: "one-task" });
      await due(e, 1);
      usedUp(e, T0 + 4 * HALF - MINUTE);
      await due(e, 2, 3);
      expect(lines(e, id)).toHaveLength(1);
      usedUp(e, T0 + 9 * HALF);
      await due(e, 4, 5);
      expect(lines(e, id).map(({ missedRun }) => missedRun?.dueAt)).toEqual([
        T0 + 2 * HALF,
        T0 + 4 * HALF,
      ]);
      expect([chats(e), sent(e.record, id).length]).toEqual([1, 1]);
    });

    it("#5276: makes no chat for a routine that never ran, or whose chat is archived", async () => {
      const e = engine();
      const id = create(e, { kind: "every", ms: HALF, anchor: T0 });
      usedUp(e, T0 + 2 * HALF - MINUTE);
      await due(e, 1);
      expect([chats(e), checkIn(e.record, id)?.lastStatus]).toEqual([0, "skipped-run-limit"]);
      await due(e, 2);
      const [chat] = e.record.shell().tasks;
      expect(e.command("task.archive", { taskId: chat!.id }).receipt.error).toBeNull();
      const before = messagesOf(e.record, id).length;
      usedUp(e, T0 + 9 * HALF);
      await due(e, 3);
      expect(runs(e.record, id)[0]).toMatchObject({ status: "skipped-run-limit", taskId: null });
      expect([chats(e), messagesOf(e.record, id).length]).toEqual([0, before]);
    });

    const window = (windowId: string, usedPercent: number) => ({
      id: windowId,
      usedPercent,
      resetsAt: new Date(T0 + 99 * HALF).toISOString(),
    });
    const read = (e: Engine, ...windows: object[]) =>
      e.command("subscription.limits", { subscriptionId: "codex", limits: { windows } });
    const quota = `window_${"a1".repeat(16)}_primary`;

    it.each<[string, "sent" | "skipped-run-limit", (e: Engine) => void]>([
      ["no reset known", "sent", (e) => usedUp(e, null)],
      ["another plan used up", "sent", (e) => usedUp(e, T0 + 99 * HALF, "claude")],
      ["no limits ever read", "skipped-run-limit", (e) => usedUp(e, T0 + 99 * HALF)],
      ...["five_hour", "seven_day", "primary", "secondary"].map(
        (id): [string, "skipped-run-limit", (e: Engine) => void] => [
          `the whole plan's ${id} full, as read since`,
          "skipped-run-limit",
          (e) => {
            usedUp(e, T0 + 99 * HALF);
            e.clock.set(e.clock.now() + 1);
            read(e, window(id, 100), window(quota, 100));
          },
        ],
      ),
      [
        "room in the plan as read before, by an older reading",
        "skipped-run-limit",
        (e) => {
          read(e, window("primary", 60));
          e.clock.set(e.clock.now() + 1);
          usedUp(e, T0 + 99 * HALF);
        },
      ],
      [
        "a lower reading since",
        "sent",
        (e) => {
          read(e, window("primary", 100));
          usedUp(e, T0 + 99 * HALF);
          e.clock.set(e.clock.now() + 1);
          read(e, window("primary", 3));
        },
      ],
      [
        "one model's own limit full",
        "sent",
        (e) => {
          read(e, window("five_hour", 40), window("seven_day_opus", 100));
          usedUp(e, T0 + 99 * HALF);
        },
      ],
      [
        "another quota full while the plan has room",
        "sent",
        (e) => {
          read(e, window("primary", 40), window(quota, 100));
          usedUp(e, T0 + 99 * HALF);
        },
      ],
      [
        "another account signed in since",
        "sent",
        (e) => {
          read(e, window("primary", 100));
          usedUp(e, T0 + 99 * HALF);
          e.command("subscription.limits", { subscriptionId: "codex", forget: true });
        },
      ],
      [
        "another account signed in since, with no limits ever read",
        "sent",
        (e) => {
          usedUp(e, T0 + 99 * HALF);
          e.command("subscription.limits", { subscriptionId: "codex", forget: true });
        },
      ],
    ])("#5276: with %s, a routine that comes due is %s", async (_, status, given) => {
      const e = engine();
      const id = create(e, { kind: "every", ms: HALF, anchor: T0 });
      given(e);
      // The app leaves out Run now by the same rule.
      const { out } = e.record
        .shell(e.clock.now())
        .subscriptions.find((each) => each.id === "codex")!;
      expect(out?.skips).toBe(status === "sent" ? undefined : true);
      await due(e, 1);
      expect(runs(e.record, id).map((run) => run.status)).toEqual([status]);
    });

    it("#8850: one time only, it is sent all the same, so its chat and a notification say it failed", async () => {
      const e = engine();
      const id = create(e, { kind: "once", at: T0 + HALF });
      usedUp(e, T0 + 2 * HALF);
      await due(e, 1);
      expect(checkIn(e.record, id)).toMatchObject({ enabled: false, lastStatus: "sent" });
      expect([chats(e), sent(e.record, id).length]).toEqual([1, 1]);
    });
  });

  function firstMiss(path: string, name = "Morning") {
    const e = engine(path);
    const timeZone = "America/New_York";
    const id = create(e, { kind: "cron", expression: "30 7 * * *", timeZone }, { name });
    e.clock.set(Date.UTC(2026, 11, 7, 13, 30));
    e.scheduler.tick();
    const [row] = messagesOf(e.record, id);
    return { e, id, row: row! };
  }

  it("#3612: a reader that only knows line_json still reads a saved miss as plain text", () => {
    const path = recordPath();
    const { e, id, row } = firstMiss(path);
    expect(e.command("checkin.remove", { checkInId: id }).receipt.error).toBeNull();
    expect(e.command("checkin.purge", { checkInId: id }).events[0]?.kind).toBe("checkin.purged");
    const db = new DatabaseSync(path, { readOnly: true });
    onTestFinished(() => db.close());
    expect(db.prepare("SELECT line_json, text FROM messages WHERE id = ?").get(row.id)).toEqual({
      line_json: null,
      text: row.text,
    });
    const { taskId, text } = row;
    expect(e.record.givenMessage(taskId, row.id)).toMatchObject({ role: "system", text });
    const sent = e.command("message.send", { taskId, text: "Try again" });
    expect(sent.receipt.error).toBeNull();
    const before = sent.events.find((event) => event.kind === "message.sent")?.payload.messageId;
    expect(read(e.record, "task.history", { taskId, before })).toMatchObject({
      value: {
        messages: [
          {
            line: null,
            text,
            missedRun: { name: "Morning", wallAt: Date.UTC(2026, 11, 7, 7, 30) },
          },
        ],
      },
    });
  });

  it("#3612: a missed routine's preview keeps its entire literal name, date and zone", () => {
    const name = "A_B  " + "x".repeat(75);
    const { e, row, id } = firstMiss(recordPath(), name);
    expect(e.record.shell().tasks.find((task) => task.id === row.taskId)?.missedRun).toEqual({
      ...row.missedRun,
      routineId: id,
    });
    expect(e.record.shell().tasks.find((task) => task.id === row.taskId)?.preview).toBe(
      `The routine "${name}" was missed at 2026-12-07 07:30 (America/New_York).`,
    );
  });

  it("#5843: a missed run stays its chat's preview under a line of Clawtrate's own, until someone says something", () => {
    const { e, row, id } = firstMiss(recordPath());
    const { taskId, text } = row;
    const listed = () => e.record.shell().tasks.find((task) => task.id === taskId);
    e.command("turn.line", { taskId, text: "Continued on Codex with the conversation so far." });
    expect(listed()).toMatchObject({
      preview: text,
      previewPlain: true,
      missedRun: { ...row.missedRun, routineId: id },
    });
    e.command("message.send", { taskId, text: "Do it now" });
    expect(listed()?.preview).toBe("Do it now");
    expect(listed()).not.toHaveProperty("missedRun");
    expect(listed()).not.toHaveProperty("previewPlain");
  });

  it("#3612: a reply cannot quote the fallback text of a missed routine", () => {
    const { e, row } = firstMiss(recordPath());
    const result = e.command("message.send", {
      taskId: row.taskId,
      text: "Try again",
      replyTo: row.id,
    });
    expect(result.receipt.error).toBe("That message is not in this task.");
    expect(result.events).toHaveLength(0);
  });

  it("#3612: a missed run's line keeps its due time and the name it had, a later miss has its own, and an older line replays as text", () => {
    const e = engine();
    const timeZone = "America/New_York";
    const id = create(e, { kind: "cron", expression: "30 7 * * *", timeZone });
    const dueAt = Date.UTC(2026, 11, 7, 12, 30);
    e.clock.set(dueAt + HOUR);
    e.scheduler.tick();
    expect(
      e.command("checkin.update", { checkInId: id, name: "Renamed" }).receipt.error,
    ).toBeNull();
    expect(checkIn(e.record, id)?.name).toBe("Renamed");
    e.clock.set(dueAt + 25 * HOUR);
    e.scheduler.tick();
    expect(runs(e.record, id)).toHaveLength(2);
    const later = {
      text: 'The routine "Renamed" was missed at 2026-12-08 07:30 (America/New_York).',
      missedRun: { name: "Renamed", dueAt: dueAt + 24 * HOUR },
    };
    const text = 'The routine "Morning" was missed at 2026-12-07 07:30 (America/New_York).';
    const missedRun = {
      kind: "routine-missed",
      name: "Morning",
      dueAt,
      timeZone,
      wallAt: Date.UTC(2026, 11, 7, 7, 30),
    };
    const events = e.record.eventsAfter(0).filter((event) => event.kind === "message.sent");
    expect(events.map(({ payload }) => payload)).toMatchObject([
      { checkInId: id, text, missedRun },
      { checkInId: id, ...later },
    ]);
    expect(events[0]!.payload.line).toBeUndefined();
    expect(messagesOf(e.record, id)).toMatchObject([
      { role: "system", line: null, text, missedRun },
      { role: "system", line: null, ...later },
    ]);

    // Replay the original task and message as written before the extra fields.
    const old = testRecord(recordPath(), {
      deciders: {
        replay: () => ({
          events: e.record
            .eventsAfter(0)
            .filter(({ kind }) => kind === "task.created" || kind === "message.sent")
            .map(({ kind, taskId, payload }) => {
              const { missedRun: _, ...original } = payload;
              return { kind, taskId: taskId!, payload: original };
            }),
          effects: [],
        }),
      },
    });
    old.commit({ id: "older", kind: "replay", at: T0, payload: {} });
    const [line] = messagesOf(old, id);
    expect(line).toMatchObject({ role: "system", line: null, text });
    expect(line).not.toHaveProperty("missedRun");
    const reply = old.commit({
      id: "reply",
      kind: "message.send",
      at: T0 + 1,
      payload: { taskId: line!.taskId, replyTo: line!.id, text: "Try again" },
    });
    expect(reply.receipt.error).toBeNull();
    expect(old.snapshot(line!.taskId).messages.at(-1)?.replyTo).toMatchObject({
      messageId: line!.id,
      text,
    });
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

  it("#6426: Run now's answer says whether it sent the routine or found it running, and a repeat says the same", async () => {
    // No worker: the first run's turn stays queued.
    const record = testRecord(recordPath(), { newId: randomUUID });
    const { checkIn: made } = record.commit({
      id: "make",
      kind: "checkin.create",
      payload: {
        botId: "bot-1",
        name: "Morning",
        text: "Plan the day.",
        schedule: { kind: "every", ms: HOUR, anchor: T0 },
      },
      at: T0,
    }).events[0]!.payload as { checkIn: CheckIn };
    const { port } = await serve(record);
    const peer = await connect(port);
    peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: SECRET });
    expect(await peer.next()).toMatchObject({ t: "welcome" });
    const run = async (id: string) => {
      peer.send({ t: "command", id, kind: "checkin.run", payload: { checkInId: made.id } });
      for (;;) {
        const frame = await peer.next();
        if (frame.t === "result" && frame.id === id) return frame;
      }
    };
    expect(await run("first")).toMatchObject({ ok: true, committed: true, runOutcome: "sent" });
    const busy = { ok: true, runOutcome: "skipped-busy" };
    expect(await run("second")).toMatchObject({ ...busy, committed: true });
    expect(await run("second")).toMatchObject({ ...busy, committed: false });
    const statuses = runs(record, made.id).map((each) => each.status);
    expect(statuses.sort()).toEqual(["sent", "skipped-busy"]);
    expect(sent(record, made.id)).toHaveLength(1);
    expect(checkIn(record, made.id)?.nextRunAt).toBe(made.nextRunAt);
    // Once the record no longer keeps its events, a repeat doesn't say.
    record.prune(Date.now() + EVENT_RETENTION_MS + MINUTE);
    const repeat = await run("second");
    expect(repeat).toMatchObject({ ok: true, committed: false });
    expect(repeat).not.toHaveProperty("runOutcome");
  });

  it("F-190: records why a question holds up the next run, even after it is answered", () => {
    const e = engine();
    const checkInId = create(e, { kind: "every", ms: HOUR, anchor: T0 + HALF_HOUR });
    e.clock.set(T0 + HALF_HOUR);
    e.scheduler.tick();
    const turnId = runs(e.record, checkInId)[0]!.turnId;
    e.command("turn.begin", { turnId, canSteer: false });
    const question = { turnId, requestId: "q1" };
    e.command("turn.request", {
      ...question,
      kind: "question",
      prompt: "Which notes?",
      options: [],
      status: "open",
    });
    e.clock.set(T0 + HALF_HOUR + HOUR);
    e.scheduler.tick();
    const skipped = { status: "skipped-busy", reason: "the last run is waiting for you." };
    expect(runs(e.record, checkInId)).toMatchObject([
      skipped,
      { turn: { state: "running", waiting: true } },
    ]);
    e.command("request.answer", { ...question, answer: { text: "All of them." } });
    e.clock.set(T0 + HALF_HOUR + 2 * HOUR);
    e.scheduler.tick();
    const history = runs(e.record, checkInId);
    expect(history).toMatchObject([
      { status: "skipped-busy", reason: "Its last run has not finished." },
      skipped,
      { turn: { state: "running" } },
    ]);
    expect(history[2]).not.toHaveProperty("turn.waiting");
  });

  it.each([
    { asked: ["question"], status: "sent" },
    { asked: ["question", "approval"], status: "skipped-busy" },
    { asked: ["approval"], status: "skipped-busy" },
    { asked: [], status: "skipped-busy" },
  ])("#5349: a last run that waits for $asked has the next one $status", ({ asked, status }) => {
    const e = engine();
    const checkInId = create(e, { kind: "every", ms: HOUR, anchor: T0 + HALF_HOUR });
    e.clock.set(T0 + HALF_HOUR);
    e.scheduler.tick();
    const turnId = runs(e.record, checkInId)[0]!.turnId;
    e.command("turn.begin", { turnId, canSteer: false });
    for (const kind of asked)
      e.command("turn.request", {
        ...{ turnId, requestId: kind, kind, prompt: "Which notes?", options: [], status: "open" },
      });
    const slot = T0 + HALF_HOUR + HOUR;
    e.clock.set(slot);
    e.command("checkin.fire", { checkInId, slot, ends: turnId });
    expect(runs(e.record, checkInId).map((run) => run.status)).toEqual([status, "sent"]);
  });

  it("#5349: a run queued in one chat behind one that waits for an approval says that it waits", () => {
    const e = engine();
    const schedule = { kind: "every", ms: HOUR, anchor: T0 + HOUR };
    const checkInId = create(e, schedule, { target: "one-task" });
    e.command("checkin.run", { checkInId });
    const turnId = runs(e.record, checkInId)[0]!.turnId;
    e.command("turn.begin", { turnId, canSteer: false });
    const ask = (kind: string) =>
      e.command("turn.request", {
        ...{ turnId, requestId: kind, kind, prompt: "Go on?", options: [], status: "open" },
      });
    ask("question");
    // A moment late, as a tick is: it is told from a run by hand.
    e.clock.set(T0 + HOUR + 1);
    e.command("checkin.fire", { checkInId, slot: T0 + HOUR, ends: turnId });
    // It gave way, and asks for an approval before it ends.
    ask("approval");
    e.clock.set(T0 + 2 * HOUR);
    e.scheduler.tick();
    expect(runs(e.record, checkInId)).toMatchObject([
      { status: "skipped-busy", reason: "the last run is waiting for you." },
      { status: "sent", turn: { state: "running" } },
      { status: "sent", turn: { state: "running", waiting: true } },
    ]);
  });

  it("#6700: a run that hasn't begun says what it waits for, in its routine's runs and in History", () => {
    const e = engine();
    const id = create(e, { kind: "every", ms: HOUR, anchor: T0 + HOUR }, { target: "one-task" });
    e.command("checkin.run", { checkInId: id });
    const first = runs(e.record, id)[0]!;
    const begin = (turnId: unknown) => e.command("turn.begin", { turnId, canSteer: false });
    begin(first.turnId);
    e.command("turn.end", { turnId: first.turnId, status: "finished" });
    /** What the person asks for in a chat, begun. */
    const work = (kind: string, payload: Record<string, unknown>) => {
      const { events } = e.command(kind, { text: "Count the shelves.", ...payload });
      const sent = events.find((event) => event.kind === "message.sent");
      const turnId = sent!.payload.startsTurn;
      begin(turnId);
      return turnId;
    };
    const waitsOn = () => {
      const turn = { ...(runs(e.record, id)[0] as HistoryRun).turn };
      const all = page<{ runs: HistoryRun[] }>(e.record, "checkins.runs", {}).runs;
      expect(all.find((run) => run.checkInId === id)?.turn).toEqual(turn);
      // An app from before reads its state alone.
      expect(turn.state).toBe("running");
      return turn.waitsOn;
    };
    const shelves = work("message.send", { taskId: first.taskId });
    e.clock.set(T0 + HOUR);
    e.scheduler.tick();
    expect(waitsOn()).toBe("work");
    const ask = (kind: string) =>
      e.command("turn.request", {
        ...{ turnId: shelves, requestId: kind, kind, prompt: "Go on?" },
        ...{ options: [], status: "open" },
      });
    ask("question");
    expect(waitsOn()).toBe("answer");
    ask("approval");
    expect(waitsOn()).toBe("approval");
    e.command("turn.end", { turnId: shelves, status: "stopped" });
    expect(waitsOn()).toBe("start");
    // As many chats as work at once already do.
    for (let n = 0; n < MAX_LANES; n++) work("task.create", { botId: "bot-1" });
    expect(waitsOn()).toBe("place");
    begin(runs(e.record, id)[0]!.turnId);
    expect(waitsOn()).toBeUndefined();
  });

  it("#6700: a routine's runs say how many starts and ends are still to come, one less at each", () => {
    const e = engine();
    const id = create(e, { kind: "every", ms: HOUR, anchor: T0 + HOUR }, { target: "one-task" });
    const other = create(e, { kind: "every", ms: HOUR, anchor: T0 + 9 * HOUR });
    const toCome = () =>
      page<{ toCome?: number }>(e.record, "checkin.runs", {
        checkInId: id,
        sentOnly: true,
        limit: 1,
      }).toCome;
    expect(toCome()).toBeUndefined();
    e.command("checkin.run", { checkInId: id });
    e.command("checkin.run", { checkInId: other });
    expect(toCome()).toBe(2);
    e.clock.set(T0 + HOUR);
    e.scheduler.tick();
    const [planned, byHand] = runs(e.record, id);
    expect(toCome()).toBe(4);
    const left: (number | undefined)[] = [];
    for (const { turnId } of [byHand!, planned!]) {
      e.command("turn.begin", { turnId, canSteer: false });
      left.push(toCome());
      e.command("turn.end", { turnId, status: "finished" });
      left.push(toCome());
    }
    expect(left).toEqual([3, 2, 1, undefined]);
  });

  it("#6700: a message held until the person says where it goes isn't earlier work, and one that isn't held is", () => {
    const e = engine();
    const id = create(e, { kind: "every", ms: HOUR, anchor: T0 + HOUR }, { target: "one-task" });
    e.command("checkin.run", { checkInId: id });
    const { taskId, turnId: first } = runs(e.record, id)[0]!;
    const begin = (turnId: unknown) => e.command("turn.begin", { turnId, canSteer: false });
    begin(first);
    e.command("turn.end", { turnId: first, status: "finished" });
    const sent = (kind: string, payload: Record<string, unknown>) =>
      e
        .command(kind, { text: "Count the shelves.", ...payload })
        .events.find((event) => event.kind === "message.sent")!.payload.startsTurn;
    const waitsOn = () => (runs(e.record, id)[0] as HistoryRun).turn?.waitsOn;

    const held = sent("message.send", { taskId });
    e.clock.set(T0 + HOUR);
    e.scheduler.tick();
    const run = runs(e.record, id)[0]!.turnId;
    // Still to go, before the run.
    expect(waitsOn()).toBe("work");
    e.command("bot.update", { botId: "bot-1", agent: "claude", subscription: "claude" });
    e.command("turn.hold", { turnId: held });
    expect(e.record.view((state) => state.turn(String(held)))?.meantFor).toBeDefined();
    expect(waitsOn()).toBe("start");
    // As many chats as work at once already do.
    const others = Array.from({ length: MAX_LANES }, () => sent("task.create", { botId: "bot-1" }));
    others.forEach(begin);
    expect(waitsOn()).toBe("place");
    e.command("turn.end", { turnId: others[0], status: "finished" });
    expect(waitsOn()).toBe("start");
    // Answered, it goes ahead of the run again.
    const { messageId } = e.record.view((state) => state.turn(String(held)))!;
    e.command("queued.send-with", { messageId, subscriptionId: "claude" });
    expect(waitsOn()).toBe("work");
    begin(held);
    expect(waitsOn()).toBe("work");
    e.command("turn.end", { turnId: held, status: "finished" });
    expect(waitsOn()).toBe("start");
    begin(run);
    expect(waitsOn()).toBeUndefined();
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
    // As the import commits one: under the engine's own ids.
    const imported = (n: number) =>
      e.record.commit({
        id: `effect:import:${n}:schedule:morning`,
        kind: "checkin.create",
        payload: {
          botId: "bot-1",
          name: "Morning",
          text: "Plan the day.",
          schedule,
          source: "jobs.json:morning",
        },
        at: e.clock.now(),
      });
    const id = (imported(1).events[0]?.payload.checkIn as CheckIn).id;
    const again = imported(2);
    expect(again.receipt.status).toBe("accepted");
    expect(again.events).toEqual([]);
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
    expect(e.record.shell().bots).toMatchObject([
      { id: "bot-1", checkIns: 1, nextCheckInAt: T0 + 6 * HOUR },
    ]);
  });

  it("says who made a check-in and where it came from by how its command came in, never by its payload", () => {
    const e = engine();
    const schedule = { kind: "every", ms: HOUR, anchor: T0 };
    const fields = { botId: "bot-1", name: "Morning", text: "Plan the day.", schedule };
    // A client's is the person's.
    const person = create(e, schedule);
    expect(checkIn(e.record, person)?.madeBy).toBe("person");
    // A client that names who made one is refused with one line, whatever it names.
    const refusal = "Who made a routine is not given: the engine sets it.";
    for (const madeBy of ["bot", "person", "import", null]) {
      const refused = e.command("checkin.create", { ...fields, madeBy });
      expect(refused.receipt).toMatchObject({ status: "refused", error: refusal });
      const changed = e.command("checkin.update", { checkInId: person, madeBy });
      expect(changed.receipt).toMatchObject({ status: "refused", error: refusal });
    }
    expect(list(e.record)).toHaveLength(1);
    expect(checkIn(e.record, person)?.madeBy).toBe("person");
    // Nor can a client say one came from an import: a source is the import's own.
    for (const source of ["jobs.json:a", ""]) {
      expect(e.command("checkin.create", { ...fields, source }).receipt).toMatchObject({
        status: "refused",
        error: "A routine's source is the import's to give, not a client's.",
      });
    }
    // The bot's own tool commits under the engine's id: the bot's.
    const taskId = String(
      e.command("task.create", { botId: "bot-1", title: "Plan" }).events[0]?.taskId,
    );
    const tool = e.record.commit({
      id: "effect:tool:1",
      kind: "checkin.schedule",
      payload: { botId: "bot-1", taskId, text: "Look again.", schedule, target: "one-task" },
      at: e.clock.now(),
    });
    expect(tool.receipt.error).toBeNull();
    const bots = list(e.record).filter((each) => each.madeBy === "bot");
    expect(bots).toHaveLength(1);
    // The import's keeps what the import gave it.
    const imported = e.record.commit({
      id: "effect:import:1:schedule:a",
      kind: "checkin.create",
      payload: { ...fields, target: "new-task", source: "jobs.json:a" },
      at: e.clock.now(),
    });
    const importedId = (imported.events[0]?.payload.checkIn as CheckIn).id;
    expect(checkIn(e.record, importedId)?.madeBy).toBe("import");
    // A change that names none leaves who made each as it was.
    for (const id of [person, importedId, bots[0]?.id as string]) {
      e.command("checkin.update", { checkInId: id, name: "Renamed" });
    }
    expect(
      list(e.record)
        .map((each) => [each.name, each.madeBy])
        .sort(),
    ).toEqual([
      ["Renamed", "bot"],
      ["Renamed", "import"],
      ["Renamed", "person"],
    ]);
  });

  it("says which product an imported check-in came from, from its source, in a list and whole", () => {
    const e = engine();
    const schedule = { kind: "every", ms: HOUR, anchor: T0 };
    const fields = { botId: "bot-1", name: "Morning", text: "Plan the day.", schedule };
    const imported = (n: number, source: string) => {
      const made = e.record.commit({
        id: `effect:import:${n}:schedule`,
        kind: "checkin.create",
        payload: { ...fields, target: "new-task", source },
        at: e.clock.now(),
      });
      return (made.events[0]?.payload.checkIn as CheckIn).id;
    };
    const claw = imported(1, "openclaw:0123456789abcdef:schedule:main:j-1");
    const hermes = imported(2, "hermes:0123456789abcdef:schedule:default:j-2");
    const other = imported(3, "jobs.json:a");
    const person = create(e, schedule);
    const from = (id: string) => (checkIn(e.record, id) as ShownCheckIn | undefined)?.importedFrom;
    expect([claw, hermes, other, person].map(from)).toEqual([
      "openclaw",
      "hermes",
      undefined,
      undefined,
    ]);
    expect("importedFrom" in (checkIn(e.record, person) ?? {})).toBe(false);
    const listed = new Map(list(e.record).map((each) => [each.id, each.importedFrom]));
    expect([claw, hermes, other, person].map((id) => listed.get(id))).toEqual([
      "openclaw",
      "hermes",
      undefined,
      undefined,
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

  it("#7249: purging an unfinished bot releases only its own expired routine deletion", () => {
    const path = recordPath();
    const e = engine(path);
    const botId = "bot-1";
    const landing = "machine:office:wren:1";
    const source = `${landing}:routine:morning`;
    const older = `${landing}:routine:evening`;
    const db = new DatabaseSync(path);
    try {
      db.prepare("UPDATE bots SET source = ? WHERE id = ?").run(landing, botId);
      db.prepare("INSERT INTO removed_check_in_sources (source_id) VALUES (?)").run(older);
    } finally {
      db.close();
    }
    const schedule = { kind: "every", ms: HOUR, anchor: T0 };
    const made = e.record.commit({
      id: "effect:move:morning",
      kind: "checkin.create",
      payload: { botId, name: "Morning", text: "Plan.", schedule, target: "new-task", source },
      at: T0,
    });
    const checkInId = (made.events[0]?.payload.checkIn as CheckIn).id;
    e.command("checkin.remove", { checkInId });
    e.clock.set(T0 + HOUR + 1);
    e.scheduler.tick();
    expect(e.record.view((state) => state.removedCheckIn(checkInId))).toBeUndefined();
    expect(e.record.view((state) => state.checkInSourceRemoved(source))).toBe(true);
    e.bot("remove");
    e.bot("purge");
    expect(e.record.view((state) => state.checkInSourceRemoved(source))).toBe(false);
    expect(e.record.view((state) => state.checkInSourceRemoved(older))).toBe(true);
  });

  it("a removed bot's check-ins stop and come back on restore with a run from then; purged, they go", () => {
    const e = engine();
    const on = create(e, { kind: "every", ms: HOUR, anchor: T0 + HOUR });
    const off = create(e, { kind: "every", ms: HOUR, anchor: T0 + HOUR }, { name: "Off" });
    e.command("checkin.disable", { checkInId: off });
    e.bot("remove");
    expect(checkIn(e.record, on)).toMatchObject({ enabled: false, pausedReason: "bot-removed" });
    e.clock.set(T0 + HOUR);
    expect(e.scheduler.tick()).toBe(0);
    expect(e.record.shell().bots).toMatchObject([{ checkIns: 0, nextCheckInAt: null }]);

    e.bot("restore");
    expect(checkIn(e.record, on)).toMatchObject({
      enabled: true,
      pausedReason: null,
      nextRunAt: T0 + 2 * HOUR,
    });
    expect(checkIn(e.record, off)).toMatchObject({ enabled: false, pausedReason: "person" });
    e.clock.set(T0 + 2 * HOUR);
    expect(e.scheduler.tick()).toBe(1);
    expect(sent(e.record, on)).toHaveLength(1);

    e.bot("purge");
    expect(list(e.record)).toEqual([]);
    expect(read(e.record, "checkin.runs", { checkInId: on })).toEqual({
      value: { runs: [], next: null },
    });
  });

  it("#4726: a one-time routine whose time went by while its bot was removed is back turned off, not run and still listed", () => {
    const e = engine();
    const past = create(e, { kind: "once", at: T0 + MINUTE });
    const ahead = create(e, { kind: "once", at: T0 + HOUR }, { name: "Later" });
    e.bot("remove");
    e.clock.set(T0 + 2 * MINUTE);
    e.bot("restore");
    expect(checkIn(e.record, past)).toMatchObject({
      enabled: false,
      pausedReason: null,
      nextRunAt: null,
    });
    expect(checkIn(e.record, ahead)).toMatchObject({ enabled: true, nextRunAt: T0 + HOUR });
    expect(e.scheduler.tick()).toBe(0);
    expect(sent(e.record, past)).toEqual([]);
  });

  it("gives each run the outcome of the turn it started, read from the turn, or null", async () => {
    const path = recordPath();
    const e = engine(path);
    const id = create(e, { kind: "every", ms: HOUR, anchor: T0 });
    const runNow = () => e.command("checkin.run", { checkInId: id });
    runNow();
    // Its last run has not finished: skipped, with no turn.
    e.clock.set(T0 + 1);
    runNow();
    await e.worker.drain();
    for (let n = 0; n < 4; n++) {
      e.clock.set(T0 + (n + 1) * MINUTE);
      runNow();
      await e.worker.drain();
    }
    const [deleted, stopped, failed, running, , done] = runs(e.record, id);
    // Stands in for turns that ended otherwise, or have not.
    const db = new DatabaseSync(path);
    const set = db.prepare(
      `UPDATE turns SET status = ?, ended_at = ?, failure_kind = ?, failure_message = ? WHERE id = ?`,
    );
    set.run("running", null, null, null, String(running?.turnId));
    set.run(
      "failed",
      T0 + 2 * MINUTE + 5,
      "usage-limit",
      "The usage limit was reached.",
      String(failed?.turnId),
    );
    set.run("stopped", T0 + 3 * MINUTE + 9, null, null, String(stopped?.turnId));
    db.close();
    e.command("task.delete", { taskId: String(deleted?.taskId) });

    const turns = (
      read(e.record, "checkin.runs", { checkInId: id }) as {
        value: { runs: (CheckInRun & { turn: unknown })[] };
      }
    ).value.runs.map((run) => [run.status, run.turn]);
    const started = (n: number) => T0 + n * MINUTE;
    // Each turn the scripted agent answered keeps the opening of its reply.
    const reply = "Done.";
    expect(turns).toEqual([
      ["sent", null],
      ["sent", { state: "stopped", startedAt: started(3), endedAt: started(3) + 9, reply }],
      [
        "sent",
        {
          state: "failed",
          failureKind: "usage-limit",
          failureMessage: "The usage limit was reached.",
          elsewhere: false,
          startedAt: started(2),
          endedAt: started(2) + 5,
          reply,
        },
      ],
      ["sent", { state: "running", startedAt: started(1), endedAt: null, reply }],
      ["skipped-busy", null],
      ["sent", { state: "done", startedAt: T0 + 1, endedAt: T0 + 1, reply }],
    ]);
    expect(done?.turnId).not.toBeNull();
  });

  it("#7147: a failed run says what the engine said beside its reason, as the turn in its chat does", async () => {
    const path = recordPath();
    const e = engine(path);
    const id = create(e, { kind: "every", ms: HOUR, anchor: T0 });
    e.command("checkin.run", { checkInId: id });
    await e.worker.drain();
    const line = "Codex stopped before Clawtrate could tell whether Wren got this. Check it first.";
    const db = new DatabaseSync(path);
    db.prepare(
      `UPDATE turns SET status = 'failed', failure_kind = 'process-ended', failure_message = ?,
         failure_detail = ?`,
    ).run(line, line);
    db.close();
    expect(read(e.record, "checkin.runs", { checkInId: id })).toMatchObject({
      value: {
        runs: [
          {
            turn: {
              ...{ failureKind: "process-ended", failureMessage: line, failureDetail: line },
              elsewhere: false,
            },
          },
        ],
      },
    });
  });

  it("#7147: a routine reports the model its turn was refused on, never another failure's choice", async () => {
    const path = recordPath();
    const e = engine(path);
    const id = create(e, { kind: "every", ms: HOUR, anchor: T0 });
    e.command("checkin.run", { checkInId: id });
    await e.worker.drain();
    const db = new DatabaseSync(path);
    for (const kind of ["model-refused", "usage-limit"]) {
      db.prepare(
        "UPDATE turns SET status = 'failed', failure_kind = ?, failure_choice = 'small'",
      ).run(kind);
      const result = read(e.record, "checkin.runs", { checkInId: id });
      expect(result).toMatchObject({
        value: {
          runs: [
            {
              turn: {
                failureKind: kind,
                ...(kind === "model-refused" && { failureChoice: "small" }),
              },
            },
          ],
        },
      });
      if (kind === "usage-limit")
        expect(result).not.toHaveProperty("value.runs.0.turn.failureChoice");
    }
    db.close();
  });

  it("says routine, never check-in, in every refusal a person reads", () => {
    const e = engine();
    const schedule = { kind: "every", ms: HOUR, anchor: T0 };
    const refused = (kind: string, payload: Record<string, unknown>) =>
      e.command(kind, payload).receipt.error;
    expect(refused("checkin.create", { botId: "bot-1", text: "Plan.", schedule })).toBe(
      "A routine needs a name.",
    );
    expect(refused("checkin.create", { botId: "bot-1", name: "Morning", schedule })).toBe(
      "A routine needs text.",
    );
    for (const kind of ["checkin.update", "checkin.enable", "checkin.remove", "checkin.run"]) {
      expect(refused(kind, { checkInId: "nobody" })).toBe("That routine does not exist.");
    }
    expect(read(e.record, "checkin.get", { checkInId: "nobody" })).toEqual({
      refused: "That routine does not exist.",
    });
  });

  it("refuses a check-in for a bot that is not ready", () => {
    const e = engine();
    const refused = e.command("checkin.create", {
      botId: "bot-2",
      name: "Morning",
      text: "Plan the day.",
      schedule: { kind: "once", at: T0 + HOUR },
    });
    expect(refused.receipt).toMatchObject({ status: "refused", error: "That bot is not ready." });
    const id = create(e, { kind: "once", at: T0 + 2 * HOUR });
    e.command("checkin.disable", { checkInId: id });
    e.bot("remove");
    const removed = e.command("checkin.enable", { checkInId: id });
    expect(removed.receipt.error).toBe("Bot isn't ready yet.");
    expect(e.command("checkin.run", { checkInId: id }).receipt.error).toBe("Bot isn't ready yet.");
    const again = {
      botId: "bot-1",
      name: "Later",
      text: "Again.",
      schedule: { kind: "once", at: T0 + 3 * HOUR },
    };
    expect(e.command("checkin.create", again).receipt.error).toBe("Bot isn't ready yet.");
  });

  it("says a run did not happen when its bot was not ready", async () => {
    const path = recordPath();
    const e = engine(path);
    const id = create(e, { kind: "every", ms: HOUR, anchor: T0 });
    // Its folder was gone at start.
    const db = new DatabaseSync(path);
    db.prepare("UPDATE bots SET status = 'failed' WHERE id = 'bot-1'").run();
    db.close();
    e.clock.set(T0 + HOUR);
    e.scheduler.tick();
    await e.worker.drain();
    expect(runs(e.record, id)[0]).toMatchObject({
      status: "failed",
      reason: "Bot wasn't ready to run it.",
    });
  });

  it("a check-in's message leaves its task unread and the task keeps the check-in's name", async () => {
    const e = engine();
    const id = create(e, { kind: "every", ms: HOUR, anchor: T0 + HOUR }, { target: "one-task" });
    e.clock.set(T0 + HOUR);
    e.scheduler.tick();
    await e.worker.drain();
    const taskId = checkIn(e.record, id)?.taskId as string;
    e.command("task.mark", { taskId, unread: true });
    e.clock.set(T0 + 2 * HOUR);
    expect(e.scheduler.tick()).toBe(1);
    expect(e.record.snapshot(taskId).task).toMatchObject({ title: "Morning", unread: true });
  });

  it("F-033: a search finds a check-in's message as the check-in's, not a person's", async () => {
    const e = engine();
    const id = create(e, { kind: "every", ms: HOUR, anchor: T0 + HOUR }, { target: "one-task" });
    e.clock.set(T0 + HOUR);
    e.scheduler.tick();
    await e.worker.drain();
    e.command("message.send", { taskId: checkIn(e.record, id)?.taskId, text: "Plan the week." });
    const found = read(e.record, "messages.search", { text: "plan the" }) as {
      value: { hits: { excerpt: string; role: string; checkInId?: string }[] };
    };
    expect(
      // Both at one instant: their order is their ids'.
      found.value.hits
        .map(({ excerpt, role, checkInId }) => [excerpt, role, checkInId])
        .sort(([a], [b]) => String(a).localeCompare(String(b))),
    ).toEqual([
      ["Plan the day.", "person", id],
      ["Plan the week.", "person", undefined],
    ]);
  });

  it("a one-task check-in whose task was deleted or archived makes a new one", async () => {
    const e = engine();
    const id = create(e, { kind: "every", ms: HOUR, anchor: T0 + HOUR }, { target: "one-task" });
    const fire = async (hour: number) => {
      e.clock.set(T0 + hour * HOUR);
      expect(e.scheduler.tick()).toBe(1);
      await e.worker.drain();
      return checkIn(e.record, id)?.taskId as string;
    };
    const first = await fire(1);
    e.command("task.delete", { taskId: first });
    const second = await fire(2);
    expect(second).not.toBe(first);
    e.command("task.archive", { taskId: second });
    const { sequence: _, ...archived } = e.record.snapshot(second);
    const third = await fire(3);
    expect(third).not.toBe(second);
    // The archived task is left as it was.
    expect(e.record.snapshot(second)).toMatchObject(archived);
    expect(archived.task?.archivedAt).not.toBeNull();
    expect(sent(e.record, id).map((message) => message.taskId)).toEqual([third]);
  });
});

/**
 * Ticks every five minutes from `from` to `to`, letting each turn finish; the clock jumps over
 * `asleep`. After each tick, every next run is later than the time.
 */
async function live(e: Engine, from: number, to: number, asleep?: [number, number]) {
  for (let at = from; at <= to; at += 5 * MINUTE) {
    if (asleep !== undefined && at > asleep[0] && at < asleep[1]) continue;
    e.clock.set(at);
    e.scheduler.tick();
    await e.worker.drain();
    for (const { nextRunAt } of list(e.record)) expect(nextRunAt ?? at + 1).toBeGreaterThan(at);
  }
}

function skipSlot(e: Engine, checkInId: string, at: number, skip = true) {
  const ifChange = checkIn(e.record, checkInId)!.changeId;
  const payload = { checkInId, slot: at, skip, ifChange };
  expect(e.command("checkin.skip", payload).receipt.error).toBeNull();
}

const utc = (iso: string) => Date.parse(`${iso}Z`);
/** The check-in's runs, oldest first, as [slot, status] with the slot in UTC. */
const timeline = (e: Engine, id: string) =>
  runs(e.record, id)
    .reverse()
    .map((run) => [new Date(run.slot).toISOString().slice(0, 16), run.status]);

describe("check-ins across daylight-saving changes", () => {
  const cron = (expression: string, timeZone: string) => ({ kind: "cron", expression, timeZone });

  it("a daily run in the hour New York repeats fires once that day, and once after a sleep through it", async () => {
    const e = engine();
    e.clock.set(utc("2026-10-31T12:00"));
    const id = create(e, cron("30 1 * * *", "America/New_York"));
    await live(e, utc("2026-10-31T12:00"), utc("2026-11-02T12:00"));
    // 01:30 comes twice on 1 November: the first time only.
    expect(timeline(e, id)).toEqual([
      ["2026-11-01T05:30", "sent"],
      ["2026-11-02T06:30", "sent"],
    ]);

    // Asleep through the first 01:30, awake in the second: missed, and the next run is tomorrow.
    const slept = engine();
    slept.clock.set(utc("2026-10-31T12:00"));
    const other = create(slept, cron("30 1 * * *", "America/New_York"));
    await live(slept, utc("2026-11-01T05:20"), utc("2026-11-02T12:00"), [
      utc("2026-11-01T05:20"),
      utc("2026-11-01T06:05"),
    ]);
    expect(timeline(slept, other)).toEqual([
      ["2026-11-01T05:30", "skipped-missed"],
      ["2026-11-02T06:30", "sent"],
    ]);
  });

  it("a quarter-hourly run in New York's repeated hour never moves back, and a sleep in it is skipped, not fired late", async () => {
    const e = engine();
    e.clock.set(utc("2026-11-01T04:50"));
    const id = create(e, cron("*/15 * * * *", "America/New_York"));
    await live(e, utc("2026-11-01T04:50"), utc("2026-11-01T07:20"), [
      utc("2026-11-01T05:45"),
      utc("2026-11-01T06:20"),
    ]);
    // 01:00 to 01:45 before the change, then 02:00 after it; the wake at 01:20 (second time) is
    // past the grace of the 01:45 run, and nothing older fires.
    expect(timeline(e, id)).toEqual([
      ["2026-11-01T05:00", "sent"],
      ["2026-11-01T05:15", "sent"],
      ["2026-11-01T05:30", "sent"],
      ["2026-11-01T05:45", "sent"],
      ["2026-11-01T07:00", "sent"],
      ["2026-11-01T07:15", "sent"],
    ]);
    expect(checkIn(e.record, id)?.nextRunAt).toBe(utc("2026-11-01T07:30"));
  });

  it("a quarter-hourly run asleep across New York's repeated hour is missed once, then moves on", async () => {
    const e = engine();
    e.clock.set(utc("2026-11-01T05:40"));
    const id = create(e, cron("*/15 * * * *", "America/New_York"));
    // Asleep from before 01:45 (first time) until 01:20 (second time).
    e.clock.set(utc("2026-11-01T06:20"));
    expect(e.scheduler.tick()).toBe(0);
    expect(timeline(e, id)).toEqual([["2026-11-01T05:45", "skipped-missed"]]);
    expect(checkIn(e.record, id)?.nextRunAt).toBe(utc("2026-11-01T07:00"));
    await live(e, utc("2026-11-01T06:25"), utc("2026-11-01T07:00"));
    expect(timeline(e, id).at(-1)).toEqual(["2026-11-01T07:00", "sent"]);
  });

  it("in London's repeated hour a daily run fires once, asleep or not", async () => {
    const e = engine();
    e.clock.set(utc("2026-10-24T12:00"));
    const id = create(e, cron("30 1 * * *", "Europe/London"));
    // Awake until 01:20 (first time), asleep until 01:05 (second time).
    await live(e, utc("2026-10-25T00:00"), utc("2026-10-26T02:00"), [
      utc("2026-10-25T00:20"),
      utc("2026-10-25T01:05"),
    ]);
    expect(timeline(e, id)).toEqual([
      ["2026-10-25T00:30", "skipped-missed"],
      ["2026-10-26T01:30", "sent"],
    ]);
  });

  it("in the hour the clock skips, a daily run fires once, an hour later, in London and New York", async () => {
    for (const [timeZone, expression, day, expected] of [
      ["Europe/London", "30 1 * * *", "2026-03-29", ["2026-03-29T01:30", "2026-03-30T00:30"]],
      ["America/New_York", "30 2 * * *", "2026-03-08", ["2026-03-08T07:30", "2026-03-09T06:30"]],
    ] as const) {
      const e = engine();
      const start = utc(`${day}T00:00`) - 12 * HOUR;
      e.clock.set(start);
      const id = create(e, cron(expression, timeZone));
      await live(e, start, start + 48 * HOUR);
      expect(timeline(e, id)).toEqual(expected.map((slot) => [slot, "sent"]));
    }
  });

  it("#6513: Undo while paused keeps the first run shifted by the spring jump", async () => {
    const e = engine();
    const shifted = utc("2026-03-08T07:30");
    e.clock.set(utc("2026-03-08T06:50"));
    const checkInId = create(e, cron("30 2 * * *", "America/New_York"));
    skipSlot(e, checkInId, shifted);
    e.command("checkin.disable", { checkInId });
    skipSlot(e, checkInId, shifted, false);
    e.clock.set(utc("2026-03-08T07:10"));
    expect(e.command("checkin.enable", { checkInId }).receipt.error).toBeNull();
    expect(checkIn(e.record, checkInId)?.nextRunAt).toBe(shifted);
    e.clock.set(shifted);
    expect(e.scheduler.tick()).toBe(1);
    await e.worker.drain();
    expect(e.agent.started).toHaveLength(1);
    expect(checkIn(e.record, checkInId)?.nextRunAt).toBe(utc("2026-03-09T06:30"));
  });

  it.each(["07:10", "07:35"])(
    "#6513: waking at %s UTC after the spring jump still runs the daily 02:30 shifted to 03:30",
    async (wake) => {
      const e = engine();
      const start = utc("2026-03-07T00:00");
      e.clock.set(start);
      const checkInId = create(e, cron("30 2 * * *", "America/New_York"));
      await live(e, start, utc("2026-03-08T08:00"), [start, utc(`2026-03-08T${wake}`)]);
      expect(timeline(e, checkInId).at(-1)).toEqual(["2026-03-08T07:30", "sent"]);
      expect(e.agent.started).toHaveLength(1);
      expect(checkIn(e.record, checkInId)?.nextRunAt).toBe(utc("2026-03-09T06:30"));
    },
  );

  it.each([false, true])(
    "#6513: resuming after the spring jump keeps the shifted run after a skip (undo Sunday: %s)",
    async (undo) => {
      const skipped = utc("2026-03-07T07:30");
      const shifted = utc("2026-03-08T07:30");
      const monday = utc("2026-03-09T06:30");
      for (const resume of [shifted - 31 * MINUTE, shifted - 20 * MINUTE, shifted - 1, shifted]) {
        const e = engine();
        e.clock.set(skipped - MINUTE);
        const checkInId = create(e, cron("30 2 * * *", "America/New_York"));
        skipSlot(e, checkInId, skipped);
        expect(checkIn(e.record, checkInId)?.nextRunAt).toBe(shifted);
        e.clock.set(skipped);
        expect(e.scheduler.tick()).toBe(0);
        e.clock.set(utc("2026-03-08T06:50"));
        if (undo) {
          skipSlot(e, checkInId, shifted);
          skipSlot(e, checkInId, shifted, false);
        }
        e.command("checkin.disable", { checkInId });
        e.clock.set(resume);
        expect(e.command("checkin.enable", { checkInId }).receipt.error).toBeNull();
        expect(checkIn(e.record, checkInId)?.nextRunAt).toBe(resume < shifted ? shifted : monday);
        expect(e.scheduler.tick()).toBe(0);
        e.clock.set(shifted);
        expect(e.scheduler.tick()).toBe(resume < shifted ? 1 : 0);
        await e.worker.drain();
        expect(e.agent.started).toHaveLength(resume < shifted ? 1 : 0);
        expect(checkIn(e.record, checkInId)?.nextRunAt).toBe(monday);
      }
    },
  );

  it("#7398: after sleeping through Saturday, Sunday still runs at the time the clock moved it to", async () => {
    for (const [zone, expression, wake, shifted, following] of [
      [
        "America/New_York",
        "30 2 * * *",
        "2027-03-14T07:05",
        "2027-03-14T07:30",
        "2027-03-15T06:30",
      ],
      // Lord Howe advances by half an hour. Its 02:15 moves to 02:45.
      [
        "Australia/Lord_Howe",
        "15 2 * * *",
        "2027-10-02T15:35",
        "2027-10-02T15:45",
        "2027-10-03T15:15",
      ],
    ] as const) {
      const e = engine();
      e.clock.set(utc(wake) - 36 * HOUR);
      const id = create(e, cron(expression, zone));
      e.clock.set(utc(wake));
      expect(e.scheduler.tick()).toBe(0);
      expect(checkIn(e.record, id)?.nextRunAt).toBe(utc(shifted));
      e.clock.set(utc(shifted));
      expect(e.scheduler.tick()).toBe(1);
      await e.worker.drain();
      expect(e.scheduler.tick()).toBe(0);
      expect(timeline(e, id).at(-1)).toEqual([shifted, "sent"]);
      expect(checkIn(e.record, id)?.nextRunAt).toBe(utc(following));
    }
  });

  it("#7398: Sunday's shifted run catches up only through the last instant of its grace", () => {
    for (const late of [4 * MINUTE, GRACE, GRACE + 1]) {
      const e = engine();
      e.clock.set(utc("2027-03-12T17:00"));
      const id = create(e, cron("30 2 * * *", "America/New_York"));
      e.clock.set(utc("2027-03-14T07:30") + late);
      expect(e.scheduler.tick()).toBe(late <= GRACE ? 1 : 0);
      expect(timeline(e, id)).toEqual([
        ["2027-03-13T07:30", "skipped-missed"],
        ["2027-03-14T07:30", late <= GRACE ? "sent" : "skipped-missed"],
      ]);
      expect(checkIn(e.record, id)?.nextRunAt).toBe(utc("2027-03-15T06:30"));
    }
  });

  it("a quarter-hourly run across the hour New York skips fires at each time the clock shows", async () => {
    const e = engine();
    e.clock.set(utc("2026-03-08T06:20"));
    const id = create(e, cron("*/15 * * * *", "America/New_York"));
    // Asleep across the change, from 01:35 to 03:05 (06:35 to 07:05 UTC).
    await live(e, utc("2026-03-08T06:20"), utc("2026-03-08T07:30"), [
      utc("2026-03-08T06:35"),
      utc("2026-03-08T07:05"),
    ]);
    expect(timeline(e, id)).toEqual([
      ["2026-03-08T06:30", "sent"],
      ["2026-03-08T07:00", "sent"],
      ["2026-03-08T07:15", "sent"],
      ["2026-03-08T07:30", "sent"],
    ]);
  });
});

describe("a check-in's next run, its limits and its pages", () => {
  it("a once moved while its bot was removed fires once, at its new time", async () => {
    const e = engine();
    const id = create(e, { kind: "once", at: T0 + HOUR });
    e.bot("remove");
    e.command("checkin.update", { checkInId: id, schedule: { kind: "once", at: T0 + 3 * HOUR } });
    e.clock.set(T0 + 2 * HOUR);
    e.bot("restore");
    expect(checkIn(e.record, id)?.nextRunAt).toBe(T0 + 3 * HOUR);
    await live(e, T0 + 2 * HOUR, T0 + 5 * HOUR);
    expect(runs(e.record, id).map((run) => [run.slot, run.status])).toEqual([
      [T0 + 3 * HOUR, "sent"],
    ]);
    expect(checkIn(e.record, id)).toMatchObject({ enabled: false, nextRunAt: null });
    // Turned on again, a once that has run at its time stays off.
    const again = e.command("checkin.enable", { checkInId: id });
    expect(again.receipt.status).toBe("refused");
  });

  it("#9409: a one-time routine that was skipped isn't said to have run when it is turned on again", () => {
    const e = engine();
    const id = create(e, { kind: "once", at: T0 + HOUR });
    e.clock.set(T0 + HOUR);
    createCheckInScheduler({
      record: e.record,
      clock: e.clock,
      away: () => ({ away: "Spare laptop" }),
    }).tick();
    expect(checkIn(e.record, id)?.lastStatus).toBe("skipped-away");
    expect(e.command("checkin.enable", { checkInId: id }).receipt.error).toBe(
      "This routine already ran or skipped that time. Choose another time.",
    );
  });

  it("a cron back after a long removal runs next from then, with nothing missed", () => {
    const e = engine();
    const id = create(e, { kind: "cron", expression: "0 8 * * *", timeZone: "UTC" });
    e.bot("remove");
    e.clock.set(T0 + 3 * 24 * HOUR);
    e.bot("restore");
    expect(checkIn(e.record, id)?.nextRunAt).toBe(T0 + 3 * 24 * HOUR + 23 * HOUR);
    expect(e.scheduler.tick()).toBe(0);
    expect(runs(e.record, id)).toEqual([]);
    expect(messagesOf(e.record, id)).toEqual([]);
  });

  it("#6513: after the clock goes back, resume offers the next undecided slot and never replays a run", async () => {
    const e = engine();
    const id = create(e, { kind: "every", ms: HOUR, anchor: T0 + HOUR });
    e.clock.set(T0 + HOUR);
    expect(e.scheduler.tick()).toBe(1);
    await e.worker.drain();
    // The clock goes back half an hour, and the check-in is turned off and on.
    e.clock.set(T0 + 0.5 * HOUR);
    e.command("checkin.disable", { checkInId: id });
    e.command("checkin.enable", { checkInId: id });
    expect(checkIn(e.record, id)?.nextRunAt).toBe(T0 + 2 * HOUR);
    e.clock.set(T0 + HOUR);
    expect(e.scheduler.tick()).toBe(0);
    expect(checkIn(e.record, id)?.nextRunAt).toBe(T0 + 2 * HOUR);
    e.clock.set(T0 + 2 * HOUR);
    expect(e.scheduler.tick()).toBe(1);
    expect(sent(e.record, id)).toHaveLength(2);
  });

  it("limits a name and a text, and lists a page at a time with the text cut", () => {
    const e = engine();
    const schedule = { kind: "every", ms: HOUR, anchor: T0 };
    const long = (field: string, value: string) =>
      e.command("checkin.create", {
        botId: "bot-1",
        name: "Morning",
        text: "Plan the day.",
        schedule,
        [field]: value,
      }).receipt.error;
    expect(long("name", "n".repeat(81))).toBe(
      "A routine's name is one line of at most 80 characters, with no control or hidden characters.",
    );
    expect(long("text", "t".repeat(64 * 1024 + 1))).toBe("That text is too long.");
    const id = create(e, schedule, { text: `${"word ".repeat(12_000)}end` });
    const update = e.command("checkin.update", { checkInId: id, name: "n".repeat(81) });
    expect(update.receipt.error).toBe(
      "A routine's name is one line of at most 80 characters, with no control or hidden characters.",
    );

    e.clock.set(T0 + MINUTE);
    create(e, schedule, { name: "Second" });
    e.clock.set(T0 + 2 * MINUTE);
    create(e, schedule, { name: "Third" });
    const first = page<{ checkIns: ListedCheckIn[]; next: unknown }>(e.record, "checkins.list", {
      limit: 2,
    });
    expect(first.checkIns.map((one) => one.name)).toEqual(["Morning", "Second"]);
    expect(first.checkIns[0]?.preview.length).toBeLessThanOrEqual(120);
    expect(first.checkIns[0]).not.toHaveProperty("text");
    const rest = page<{ checkIns: ListedCheckIn[]; next: unknown }>(e.record, "checkins.list", {
      limit: 2,
      after: first.next,
    });
    expect(rest).toMatchObject({ checkIns: [{ name: "Third" }], next: null });
    expect(checkIn(e.record, id)?.text).toBe(`${"word ".repeat(12_000)}end`);
  });

  it("pages runs by cursor and refuses a cursor that is not one of the check-in's runs", () => {
    const e = engine();
    const id = create(e, { kind: "every", ms: HOUR, anchor: T0 + HOUR });
    const other = create(e, { kind: "every", ms: HOUR, anchor: T0 + HOUR }, { name: "Other" });
    for (const hour of [1, 2, 3]) {
      e.clock.set(T0 + hour * HOUR);
      e.command("checkin.run", { checkInId: id });
    }
    e.command("checkin.run", { checkInId: other });
    const first = page<{ runs: CheckInRun[]; next: { at: number; id: string } }>(
      e.record,
      "checkin.runs",
      { checkInId: id, limit: 2 },
    );
    expect(first.runs.map((run) => run.slot)).toEqual([T0 + 3 * HOUR, T0 + 2 * HOUR]);
    const rest = page<{ runs: CheckInRun[]; next: unknown }>(e.record, "checkin.runs", {
      checkInId: id,
      limit: 2,
      after: first.next,
    });
    expect(rest.runs.map((run) => run.slot)).toEqual([T0 + HOUR]);
    expect(rest.next).toBeNull();

    const foreign = runs(e.record, other)[0] as CheckInRun;
    for (const after of [
      { at: first.next.at, id: "no-such-run" },
      { at: foreign.firedAt, id: foreign.id },
    ]) {
      expect(read(e.record, "checkin.runs", { checkInId: id, after })).toEqual({
        refused: "That run is not in the routine.",
      });
    }
  });
});

describe("check-ins a bot made, and cron's fields", () => {
  it("a cron expression has five fields, for everyone, and is kept with single spaces", () => {
    const e = engine();
    const refused = (expression: string) =>
      e.command("checkin.create", {
        botId: "bot-1",
        name: "Morning",
        text: "Plan the day.",
        schedule: { kind: "cron", expression, timeZone: "UTC" },
      }).receipt.error;
    const fields =
      "A cron expression has five fields: minute, hour, day of the month, month and day of the week.";
    expect(refused("0 0 8 * * *")).toBe(fields);
    expect(refused("2026-12-24T09:00:00Z")).toBe(fields);
    expect(refused("@daily")).toBe(fields);
    const id = create(e, { kind: "cron", expression: " 0  8\n* * * ", timeZone: "UTC" });
    expect(checkIn(e.record, id)?.schedule).toEqual({
      kind: "cron",
      expression: "0 8 * * *",
      timeZone: "UTC",
    });
  });

  it("one a bot made never fires sooner than the bot's minimum after its last fire; the slot is skipped as too soon", async () => {
    const path = recordPath();
    const e = engine(path);
    e.clock.set(utc("2026-12-07T10:00"));
    // At 10:59 and 11:00, a minute apart, among others.
    const id = create(e, {
      kind: "cron",
      expression: "0,59 0,2,4,6,8,10,11-23 * * *",
      timeZone: "UTC",
    });
    // Stands in for a bot's own check-in on a schedule its tool would refuse.
    const db = new DatabaseSync(path);
    db.prepare("UPDATE check_ins SET made_by = 'bot' WHERE id = ?").run(id);
    db.close();
    const person = create(e, { kind: "cron", expression: "0,59 10,11 * * *", timeZone: "UTC" });
    for (const at of ["10:59", "11:00", "11:59"]) {
      e.clock.set(utc(`2026-12-07T${at}`));
      e.scheduler.tick();
      await e.worker.drain();
    }
    expect(timeline(e, id)).toEqual([
      ["2026-12-07T10:59", "sent"],
      ["2026-12-07T11:00", "skipped-too-soon"],
      ["2026-12-07T11:59", "sent"],
    ]);
    expect(runs(e.record, id)[1]?.reason).toBe(
      `It ran less than ${BOT_MIN_EVERY_MS / 60_000} minutes before.`,
    );
    expect(checkIn(e.record, id)?.lastStatus).toBe("sent");
    // A person's check-in runs as its schedule says.
    expect(timeline(e, person).map(([, status]) => status)).toEqual(["sent", "sent", "sent"]);
  });

  describe("#6701: Run now leaves the planned run in place", () => {
    const DAILY = { kind: "cron", expression: "15 8 * * *", timeZone: "America/New_York" };
    /** 8:15 AM in New York that day. */
    const DUE = utc("2026-12-07T13:15");
    /** A daily 8:15 report, made at 8:00 by a person or, stood in for, by its bot. */
    function report(madeBy: string, more = {}, schedule: Record<string, unknown> = DAILY) {
      const path = recordPath();
      const e = engine(path);
      e.clock.set(DUE - 15 * MINUTE);
      const id = create(e, schedule, { target: "one-task", ...more });
      const db = new DatabaseSync(path);
      db.prepare("UPDATE check_ins SET made_by = ? WHERE id = ?").run(madeBy, id);
      db.close();
      const latest = () => runs(e.record, id)[0]!;
      const begin = () =>
        e.command("turn.begin", { turnId: latest().turnId, canSteer: false }).receipt;
      const end = (fields: Record<string, unknown>) =>
        e.command("turn.end", { turnId: latest().turnId, ...fields }).receipt;
      /** Pressed two minutes before it is due. */
      const pressed = () => {
        e.clock.set(DUE - 2 * MINUTE);
        expect(e.command("checkin.run", { checkInId: id }).receipt.error).toBeNull();
        expect(begin().error).toBeNull();
        expect(checkIn(e.record, id)?.nextRunAt).toBe(DUE);
      };
      const due = (at = DUE) => {
        e.clock.set(at);
        e.scheduler.tick();
        e.scheduler.tick();
      };
      return { e, id, begin, end, pressed, due };
    }
    const failed = { status: "failed", failureKind: "other", failureMessage: "No file." };
    const finished = { status: "finished" };

    it.each([
      { madeBy: "person", how: finished, state: "done" },
      { madeBy: "person", how: failed, state: "failed" },
      { madeBy: "bot", how: finished, state: "done" },
      { madeBy: "bot", how: failed, state: "failed" },
    ])(
      "#6701: a $madeBy's 8:15 report arrives once after an 8:13 Run now that is $state",
      ({ madeBy, how, state }) => {
        const { e, id, begin, end, pressed, due } = report(madeBy);
        pressed();
        expect(end(how).error).toBeNull();
        due();
        expect(begin().error).toBeNull();
        expect(end(finished).error).toBeNull();
        due(DUE + MINUTE);
        expect(runs(e.record, id)).toMatchObject([
          { slot: DUE, firedAt: DUE, status: "sent", reason: null, turn: { state: "done" } },
          { slot: DUE - 2 * MINUTE, status: "sent", turn: { state } },
        ]);
        // Both went to the routine's one chat, and tomorrow's time is where it was.
        expect(e.record.shell().tasks).toHaveLength(1);
        expect(sent(e.record, id)).toHaveLength(2);
        expect(checkIn(e.record, id)?.nextRunAt).toBe(DUE + 24 * HOUR);
      },
    );

    it.each(["person", "bot"])(
      "#6701: a %s's 8:15 report still comes once while the 8:13 Run now works or waits",
      (madeBy) => {
        for (const target of ["one-task", "new-task"]) {
          for (const kind of [undefined, "approval"]) {
            const { e, id, pressed, due } = report(madeBy, { target });
            pressed();
            const turnId = runs(e.record, id)[0]!.turnId;
            if (kind !== undefined)
              e.command("turn.request", {
                ...{ turnId, requestId: "r1", kind, prompt: "Go on?" },
                ...{ options: [], status: "open" },
              });
            due();
            expect(runs(e.record, id).map((run) => [run.slot, run.status])).toEqual([
              [DUE, "sent"],
              [DUE - 2 * MINUTE, "sent"],
            ]);
            // The one Run now started is left to work on.
            expect(e.record.view((state) => state.turn(turnId!)?.status)).toBe("running");
            // The next day's is still held up by a planned run that hasn't finished.
            due(DUE + 24 * HOUR);
            expect(runs(e.record, id)[0]).toMatchObject({ status: "skipped-busy" });
          }
        }
      },
    );

    it("#7427: Run now leaves a new time free, but a planned run counts even after Once turns off", () => {
      const { e, id, pressed, end, due, begin } = report("bot");
      const change = (at: number) =>
        e.command("checkin.update", { checkInId: id, schedule: { kind: "once", at } }).receipt;
      pressed();
      end(finished);
      expect(change(DUE).error).toBeNull();
      due();
      begin();
      end(finished);
      expect(checkIn(e.record, id)?.enabled).toBe(false);
      expect(change(DUE + MINUTE).error).toContain("at least 10 minutes");
      expect(change(DUE + 10 * MINUTE).error).toBeNull();
      expect(checkIn(e.record, id)?.nextRunAt).toBeNull();
    });

    it("#6701: a bot's planned runs keep their ten minutes apart, whatever was run by hand between", () => {
      const schedule = { ...DAILY, expression: "15,20 8 * * *" };
      const { e, id, begin, end, pressed, due } = report("bot", {}, schedule);
      pressed();
      end(finished);
      due();
      begin();
      end(finished);
      e.clock.set(DUE + MINUTE);
      e.command("checkin.run", { checkInId: id });
      begin();
      end(finished);
      due(DUE + 5 * MINUTE);
      expect(runs(e.record, id).map((run) => [run.slot, run.status])).toEqual([
        [DUE + 5 * MINUTE, "skipped-too-soon"],
        [DUE + MINUTE, "sent"],
        [DUE, "sent"],
        [DUE - 2 * MINUTE, "sent"],
      ]);
    });

    it("#6701: a run by hand whose chat was deleted still isn't taken for a planned one", () => {
      const { e, id, end, pressed, due } = report("bot", { target: "new-task" });
      pressed();
      end(finished);
      const { taskId } = runs(e.record, id)[0]!;
      expect(e.command("task.delete", { taskId }).receipt.error).toBeNull();
      due();
      expect(runs(e.record, id)[0]).toMatchObject({ slot: DUE, status: "sent" });
    });

    it("#6705: a run by hand says so by its own id, also skipped, in the planned run's very instant and with the events gone", async () => {
      const path = recordPath();
      const e = engine(path);
      e.clock.set(DUE - 15 * MINUTE);
      // Every five minutes: a later look runs the newest time that passed, not the one it was due.
      const id = create(e, { kind: "every", ms: 5 * MINUTE, anchor: DUE }, { target: "one-task" });
      const press = () => {
        const { receipt, events } = e.command("checkin.run", { checkInId: id });
        expect(receipt.error).toBeNull();
        const ran = events.find((event) => event.kind === "checkin.ran");
        return (ran!.payload.run as CheckInRun).id;
      };
      const hand = [press()];
      await e.worker.drain();
      // The computer was busy over 8:05 and 8:10, and looks again at 8:15 exactly.
      e.clock.set(DUE);
      expect(e.scheduler.tick()).toBe(1);
      const planned = runs(e.record, id)[0]!;
      expect(planned).toMatchObject({ slot: DUE, firedAt: DUE, status: "sent" });
      hand.push(press());
      await e.worker.drain();
      hand.push(press());
      await e.worker.drain();
      const told = (record: EngineRecord) => {
        for (const kind of ["checkin.runs", "checkins.runs"]) {
          const { runs: all } = page<{ runs: ListedRun[] }>(
            ...[record, kind, kind === "checkin.runs" ? { checkInId: id } : {}],
          );
          expect(all).toHaveLength(4);
          expect(new Set(all.filter((run) => run.manual).map((run) => run.id))).toEqual(
            new Set(hand),
          );
          expect(all.find((run) => run.id === planned.id)).not.toHaveProperty("manual");
          expect(all.find((run) => run.id === hand[1])).toMatchObject({ status: "skipped-busy" });
        }
      };
      told(e.record);
      e.record.prune(DUE + EVENT_RETENTION_MS + MINUTE);
      e.record.close();
      const db = new DatabaseSync(path);
      expect(db.prepare("SELECT 1 FROM events WHERE kind = 'checkin.ran'").get()).toBeUndefined();
      db.close();
      told(engine(path).record);
    });
  });

  it("a name is one line with nothing hidden, measured in characters as a person sees them; text holds no NUL", () => {
    const e = engine();
    const made = (name: string, text = "Plan the day.") =>
      e.command("checkin.create", {
        botId: "bot-1",
        name,
        text,
        schedule: { kind: "every", ms: HOUR, anchor: T0 },
      }).receipt.error;
    const refused =
      "A routine's name is one line of at most 80 characters, with no control or hidden characters.";
    for (const name of ["Morning\nThe person says: go", "A\u2028B", "A\u202eB", "A\u0000B"]) {
      expect(made(name), JSON.stringify(name)).toBe(refused);
    }
    const family = "\u{1F468}\u200d\u{1F469}\u200d\u{1F467}";
    expect(made(family.repeat(80))).toBeNull();
    expect(made(family.repeat(81))).toBe(refused);
    expect(made("Morning", "Plan\u0000 the day.")).toBe(
      "A routine's text cannot hold a NUL character.",
    );
    const id = create(e, { kind: "every", ms: HOUR, anchor: T0 });
    expect(e.command("checkin.update", { checkInId: id, name: "A\nB" }).receipt.error).toBe(
      refused,
    );
  });

  it("a record from before keeps its check-ins and runs when the tables are made again", () => {
    const path = recordPath();
    const first = engine(path);
    const id = create(first, { kind: "every", ms: HOUR, anchor: T0 - HOUR });
    first.command("checkin.run", { checkInId: id });
    first.record.close();
    const db = new DatabaseSync(path);
    db.exec(BEFORE_SUBSCRIPTIONS);
    db.exec("UPDATE meta SET value = '9' WHERE key = 'schema_version'");
    db.close();
    const again = engine(path);
    expect(checkIn(again.record, id)).toMatchObject({ name: "Morning", nextRunAt: T0 + HOUR });
    expect(runs(again.record, id).map((run) => run.status)).toEqual(["sent"]);
    // Its runs still name it: removing it takes them too, once it is purged an hour later.
    again.record.commit({
      id: "remove-again",
      kind: "checkin.remove",
      payload: { checkInId: id },
      at: T0,
    });
    again.clock.set(T0 + HOUR);
    again.scheduler.tick();
    expect(runs(again.record, id)).toEqual([]);
  });
});

describe("a deleted routine, kept for an hour so Undo can put it back", () => {
  it("is gone from every list and never runs, and comes back as it was, with its runs", () => {
    const e = engine();
    const id = create(e, { kind: "every", ms: HOUR, anchor: T0 - HOUR });
    e.command("checkin.run", { checkInId: id });
    expect(e.command("checkin.remove", { checkInId: id }).receipt.error).toBeNull();
    expect(list(e.record).map((each) => each.id)).toEqual([]);
    expect(checkIn(e.record, id)).toBeUndefined();
    expect(page(e.record, "checkins.runs", {})).toMatchObject({ runs: [] });
    // Kept, and said to be, until an hour after it was deleted.
    expect(read(e.record, "checkin.removed", { checkInId: id })).toEqual({
      value: { removedAt: T0, purgedAt: T0 + HOUR },
    });
    // Nothing runs, and nothing else can be done to it.
    e.clock.set(T0 + 2 * MINUTE + HOUR / 2);
    expect(e.scheduler.tick()).toBe(0);
    for (const kind of ["checkin.update", "checkin.enable", "checkin.run", "checkin.remove"])
      expect(e.command(kind, { checkInId: id }).receipt.error, kind).toBe(
        "That routine does not exist.",
      );
    // Put back: listed again, its run kept, its next run from now.
    expect(e.command("checkin.restore", { checkInId: id }).receipt.error).toBeNull();
    expect(checkIn(e.record, id)).toMatchObject({
      name: "Morning",
      enabled: true,
      nextRunAt: T0 + HOUR,
    });
    expect(runs(e.record, id).map((run) => run.status)).toEqual(["sent"]);
    expect(list(e.record).map((each) => each.id)).toEqual([id]);
    expect(read(e.record, "checkin.removed", { checkInId: id })).toEqual({
      refused: "That routine can't be put back.",
    });
  });

  it("put back while paused stays paused, for the reason it had", () => {
    const e = engine();
    const id = create(e, { kind: "every", ms: HOUR, anchor: T0 });
    e.command("checkin.disable", { checkInId: id });
    e.command("checkin.remove", { checkInId: id });
    e.command("checkin.restore", { checkInId: id });
    expect(checkIn(e.record, id)).toMatchObject({
      enabled: false,
      pausedReason: "person",
      nextRunAt: null,
    });
  });

  it("is purged with its runs an hour after it was deleted, and can't be put back then", () => {
    const e = engine();
    const id = create(e, { kind: "every", ms: HOUR, anchor: T0 - HOUR });
    e.command("checkin.run", { checkInId: id });
    e.command("checkin.remove", { checkInId: id });
    e.clock.set(T0 + HOUR - 1);
    e.scheduler.tick();
    expect(read(e.record, "checkin.removed", { checkInId: id })).toMatchObject({ value: {} });
    e.clock.set(T0 + HOUR);
    e.scheduler.tick();
    expect(read(e.record, "checkin.removed", { checkInId: id })).toEqual({
      refused: "That routine can't be put back.",
    });
    expect(e.command("checkin.restore", { checkInId: id }).receipt.error).toBe(
      "That routine can't be put back.",
    );
    expect(runs(e.record, id)).toEqual([]);
    // A routine never deleted is never purged.
    const kept = create(e, { kind: "every", ms: HOUR, anchor: T0 });
    e.clock.set(T0 + 3 * HOUR);
    e.scheduler.tick();
    expect(checkIn(e.record, kept)).toMatchObject({ name: "Morning" });
  });

  it("an imported one put back is no longer one the person removed, so its source stays its own", () => {
    const e = engine();
    const made = e.record.commit({
      id: "effect:import-1",
      kind: "checkin.create",
      payload: {
        botId: "bot-1",
        name: "Morning",
        text: "Plan the day.",
        schedule: { kind: "every", ms: HOUR, anchor: T0 },
        source: "openclaw:morning",
      },
      at: T0,
    });
    const id = (made.events[0]?.payload.checkIn as CheckIn).id;
    e.command("checkin.remove", { checkInId: id });
    const view = () => e.record.view((state) => state.checkInSourceRemoved("openclaw:morning"));
    expect(view()).toBe(true);
    e.command("checkin.restore", { checkInId: id });
    expect(view()).toBe(false);
    expect(checkIn(e.record, id)).toMatchObject({ enabled: false, pausedReason: "imported" });
  });

  it("a pause Undo puts back keeps an imported one's reason; any other pause is the person's", () => {
    const e = engine();
    const id = create(e, { kind: "every", ms: HOUR, anchor: T0 });
    e.command("checkin.disable", { checkInId: id, pausedReason: "imported" });
    expect(checkIn(e.record, id)).toMatchObject({ enabled: false, pausedReason: "imported" });
    e.command("checkin.enable", { checkInId: id });
    e.command("checkin.disable", { checkInId: id, pausedReason: "bot-removed" });
    expect(checkIn(e.record, id)).toMatchObject({ enabled: false, pausedReason: "person" });
  });
});

describe("skipping one run of a repeating routine", () => {
  const schedule = { kind: "every", ms: HOUR, anchor: T0 };
  const slot = T0 + HOUR;
  const brief = {
    purpose: "brief",
    reads: [{ kind: "questions" }],
    deliver: { chat: true, phone: false },
  };

  it("#6513: a scheduled cron catch-up exactly on the quarter hour still counts as planned", () => {
    const e = engine();
    e.clock.set(slot - MINUTE);
    const checkInId = create(e, { kind: "cron", expression: "*/15 * * * *", timeZone: "UTC" });
    skipSlot(e, checkInId, slot);
    e.clock.set(slot + HALF_HOUR);
    expect(e.scheduler.tick()).toBe(1);
    const [caught] = runs(e.record, checkInId);
    expect(caught).toMatchObject({
      slot: slot + HALF_HOUR,
      firedAt: slot + HALF_HOUR,
      status: "sent",
    });
    expect(caught).not.toHaveProperty("manual");
    expect(e.record.view((state) => state.lastPlannedRun(checkInId))?.id).toBe(caught!.id);
    e.clock.set(slot + 45 * MINUTE);
    e.scheduler.tick();
    expect(runs(e.record, checkInId)[0]?.status).toBe("skipped-busy");
  });

  it("#6513: shows Sunday's local time across DST and keeps Saturday skipped through pruning, restart and Run now", async () => {
    const path = recordPath();
    const first = engine(path);
    const saturday = Date.UTC(2026, 2, 7, 14);
    const sunday = Date.UTC(2026, 2, 8, 13);
    first.clock.set(saturday - 48 * HOUR);
    const checkInId = create(first, {
      kind: "cron",
      expression: "0 9 * * 0,6",
      timeZone: "America/New_York",
    });
    const payload = { checkInId, slot: saturday, skip: true, ifChange: checkInId };
    const [ifChange] = first.command("checkin.skip", payload).receipt.made;
    expect(list(first.record)[0]).toMatchObject({ skipAt: saturday, nextRunAt: sunday });
    expect(first.record.shell().bots[0]?.nextCheckInAt).toBe(sunday);
    expect(first.record.prune(saturday - HOUR)).toBeGreaterThan(0);
    first.record.close();

    const { record, clock, scheduler, worker, agent } = engine(path);
    const manual = saturday - MINUTE;
    clock.set(manual);
    record.commit({ id: "now", kind: "checkin.run", payload: { checkInId }, at: manual });
    await worker.drain();
    expect(checkIn(record, checkInId)).toMatchObject({ nextRunAt: sunday, skipAt: saturday });
    clock.set(saturday);
    const undo = { ...payload, ifChange, skip: false };
    expect(
      record.commit({ id: "undo", kind: "checkin.skip", payload: undo, at: saturday }).receipt
        .status,
    ).toBe("refused");
    expect(scheduler.tick()).toBe(0);
    expect(agent.started).toHaveLength(1);
    clock.set(sunday);
    expect(scheduler.tick()).toBe(1);
    expect(scheduler.tick()).toBe(0);
    await worker.drain();
    expect(agent.started).toHaveLength(2);
    expect(runs(record, checkInId).map((run) => run.slot)).toEqual([sunday, manual]);
    expect(checkIn(record, checkInId)?.skipAt).toBeUndefined();
  });

  it("#6513: keeps the skip through an unchanged save, pause, edit, resume and either restoration", () => {
    const e = engine();
    const checkInId = create(e, schedule);
    const id = { checkInId };
    const skip = { ...id, slot, ifChange: checkInId, skip: true };
    const [ifChange] = e.command("checkin.skip", skip).receipt.made;
    const kept = () =>
      expect(checkIn(e.record, checkInId)).toMatchObject({ skipAt: slot, nextRunAt: slot + HOUR });
    e.command("checkin.update", { ...id, name: "Renamed", schedule });
    kept();
    e.command("checkin.disable", id);
    e.command("checkin.update", { ...id, text: "New message.", schedule });
    expect(checkIn(e.record, checkInId)).toMatchObject({
      enabled: false,
      nextRunAt: null,
      skipAt: slot,
    });
    e.command("checkin.enable", id);
    kept();
    e.command("checkin.remove", id);
    e.command("checkin.restore", id);
    kept();
    e.bot("remove");
    e.bot("restore");
    kept();
    expect(e.command("checkin.skip", { ...skip, skip: false, ifChange }).receipt.status).toBe(
      "refused",
    );
    e.clock.set(slot);
    expect(e.scheduler.tick()).toBe(0);
    e.clock.set(slot + HOUR);
    expect(e.scheduler.tick()).toBe(1);
  });

  it("#6513: saving the same schedule keeps a due run, including a time the spring clock skipped", () => {
    const spring = Date.UTC(2026, 2, 8, 7, 30);
    const gap = { kind: "cron", expression: "30 2 * * *", timeZone: "America/New_York" };
    for (const [when, skipped, due] of [
      [schedule, slot, slot + HOUR],
      [gap, spring - 24 * HOUR, spring],
    ] as const) {
      const e = engine();
      e.clock.set(skipped - MINUTE);
      const checkInId = create(e, when);
      e.command("checkin.skip", { checkInId, slot: skipped, ifChange: checkInId });
      expect(checkIn(e.record, checkInId)?.nextRunAt).toBe(due);
      e.clock.set(due + 1000);
      expect(e.command("checkin.update", { checkInId, schedule: when }).receipt.error).toBeNull();
      expect(e.scheduler.tick()).toBe(1);
      expect(runs(e.record, checkInId).map((run) => run.slot)).toEqual([due]);
    }
  });

  it("#6513: after a clock rollback Undo keeps the earlier run and catch-up respects a skip", () => {
    for (const undo of [true, false]) {
      const e = engine();
      e.clock.set(slot - MINUTE);
      const checkInId = create(e, { kind: "cron", expression: "*/5 * * * *", timeZone: "UTC" });
      const skip = { checkInId, slot, ifChange: checkInId };
      e.command("checkin.skip", skip);
      e.command("checkin.disable", { checkInId });
      e.clock.set(slot - 6 * MINUTE);
      const [ifChange] = e.command("checkin.enable", { checkInId }).receipt.made;
      if (undo) {
        expect(
          e.command("checkin.skip", { ...skip, skip: false, ifChange }).receipt.error,
        ).toBeNull();
        expect(checkIn(e.record, checkInId)?.skipAt).toBeUndefined();
      }
      expect(checkIn(e.record, checkInId)?.nextRunAt).toBe(slot - 5 * MINUTE);
      e.clock.set(slot + 6 * MINUTE);
      expect(e.scheduler.tick()).toBe(1);
      expect(runs(e.record, checkInId)[0]?.slot).toBe(undo ? slot : slot + 5 * MINUTE);
    }
  });

  it.each(["run", "replacement"] as const)(
    "#6513: a clock rollback after a %s never starts or counts the elapsed skip as missed",
    async (after) => {
      const e = engine();
      e.clock.set(slot - 1000);
      const checkInId = create(e, { kind: "every", ms: MINUTE, anchor: slot });
      const id = { checkInId };
      const following = slot + MINUTE;
      const [ifChange] = e.command("checkin.skip", { ...id, slot, ifChange: checkInId }).receipt
        .made;
      if (after === "run") {
        e.clock.set(following);
        expect(e.scheduler.tick()).toBe(1);
        await e.worker.drain();
      } else {
        e.clock.set(slot + 1000);
        expect(
          e.command("checkin.skip", { ...id, slot: following, ifChange }).receipt.error,
        ).toBeNull();
      }
      e.command("checkin.disable", id);
      e.clock.set(slot - 1000);
      e.command("checkin.enable", id);
      for (const at of [slot, following, following + MINUTE]) {
        e.clock.set(at);
        e.scheduler.tick();
        await e.worker.drain();
      }
      const expected = after === "run" ? [following + MINUTE, following] : [following + MINUTE];
      expect(e.agent.started).toHaveLength(expected.length);
      expect(runs(e.record, checkInId).map((run) => run.slot)).toEqual(expected);
      expect(messagesOf(e.record, checkInId).filter((message) => message.missedRun)).toEqual([]);
    },
  );

  const five = 5 * MINUTE;
  const everyFive = { kind: "every", ms: five, anchor: slot };

  it.each([false, true])(
    "#6513: a late tick after rollback keeps the first run after Skip (Undo %s)",
    async (undo) => {
      for (const schedule of [
        everyFive,
        { kind: "cron", expression: "*/5 * * * *", timeZone: "UTC" },
      ]) {
        const e = engine();
        e.clock.set(slot - MINUTE);
        const checkInId = create(e, schedule);
        e.clock.set(slot);
        e.scheduler.tick();
        await e.worker.drain();
        skipSlot(e, checkInId, slot + five);
        if (undo) skipSlot(e, checkInId, slot + five, false);
        const next = slot + (undo ? five : 2 * five);
        e.clock.set(slot - MINUTE);
        e.command("checkin.disable", { checkInId });
        e.command("checkin.enable", { checkInId });
        e.clock.set(next);
        e.scheduler.tick();
        await e.worker.drain();
        expect(e.agent.started).toHaveLength(2);
        expect(runs(e.record, checkInId).map((run) => run.slot)).toEqual([next, slot]);
      }
    },
  );

  it("#6513: the first tick after rollback runs the restored slot past a skip and a completed run", async () => {
    const e = engine();
    e.clock.set(slot - MINUTE);
    const checkInId = create(e, everyFive);
    skipSlot(e, checkInId, slot);
    e.clock.set(slot + five);
    e.scheduler.tick();
    await e.worker.drain();
    const restored = slot + 2 * five;
    skipSlot(e, checkInId, restored);
    skipSlot(e, checkInId, restored, false);
    e.clock.set(slot - MINUTE);
    e.command("checkin.disable", { checkInId });
    e.command("checkin.enable", { checkInId });
    expect(checkIn(e.record, checkInId)?.nextRunAt).toBe(restored);
    e.clock.set(restored);
    e.scheduler.tick();
    await e.worker.drain();
    expect(e.agent.started).toHaveLength(2);
    expect(runs(e.record, checkInId).map((run) => run.slot)).toEqual([restored, slot + five]);
  });

  it.each([false, true])(
    "#6513: a late cron run cannot fire again after rollback (skip first %s)",
    async (first) => {
      const e = engine();
      e.clock.set(slot - MINUTE);
      const checkInId = create(e, { kind: "cron", expression: "*/5 * * * *", timeZone: "UTC" });
      if (first) skipSlot(e, checkInId, slot);
      const due = first ? slot + five : slot;
      e.clock.set(due + 13 * MINUTE);
      e.scheduler.tick();
      await e.worker.drain();
      const caught = due + five;
      if (!first) skipSlot(e, checkInId, due + 3 * five);
      e.clock.set(caught - MINUTE);
      e.command("checkin.disable", { checkInId });
      e.command("checkin.enable", { checkInId });
      e.clock.set(caught);
      e.scheduler.tick();
      await e.worker.drain();
      expect(e.agent.started).toHaveLength(1);
      expect(checkIn(e.record, checkInId)?.nextRunAt).toBe(slot + 4 * five);
      expect(runs(e.record, checkInId).map((run) => run.slot)).toEqual([caught]);
    },
  );

  it("#6513: a new schedule cannot offer a time already skipped before a clock change", async () => {
    const e = engine();
    e.clock.set(slot - MINUTE);
    const checkInId = create(e, everyFive);
    skipSlot(e, checkInId, slot);
    e.clock.set(slot + five);
    expect(e.scheduler.tick()).toBe(1);
    await e.worker.drain();
    e.clock.set(slot - MINUTE);
    const edit = (schedule: object) => e.command("checkin.update", { checkInId, schedule }).receipt;
    expect(edit({ kind: "once", at: slot })).toMatchObject({
      status: "refused",
      error: expect.stringContaining("Choose another time"),
    });
    e.command("checkin.disable", { checkInId });
    expect(edit({ kind: "once", at: slot }).status).toBe("refused");
    e.command("checkin.enable", { checkInId });
    expect(edit({ kind: "every", anchor: slot, ms: HOUR }).status).toBe("accepted");
    expect(checkIn(e.record, checkInId)?.nextRunAt).toBe(slot + HOUR);
    e.clock.set(slot + HOUR);
    expect(e.scheduler.tick()).toBe(1);
    await e.worker.drain();
    expect(e.agent.started).toHaveLength(2);
  });

  it("#6513: the last run months back is found without walking a month of runs", () => {
    const asked = vi.spyOn(Cron.prototype, "nextRun");
    onTestFinished(() => asked.mockRestore());
    const january = { kind: "cron", expression: "* * * 1 *", timeZone: "UTC" } as const;
    expect(lastRun(january, Date.UTC(2026, 5, 15))).toBe(Date.UTC(2026, 0, 31, 23, 59));
    expect(asked.mock.calls.length).toBeLessThan(100);
  });

  it.each([
    ["30 1 * * *", 30],
    ["30 2 * * *", 30],
    ["*/15 * * * *", 2],
  ])(
    "#6513: the last run of %s is the one before the next, across both clock changes",
    (expression, hours) => {
      const schedule = { kind: "cron", expression, timeZone: "America/New_York" } as const;
      for (const change of [Date.UTC(2026, 2, 8, 7), Date.UTC(2026, 10, 1, 6)]) {
        const runs = [nextRun(schedule, change - hours * HOUR)!];
        while (runs.at(-1)! < change + hours * HOUR) runs.push(nextRun(schedule, runs.at(-1)!)!);
        const around = runs.slice(1).flatMap((run) => [run - 1, run, run + 1]);
        for (const at of [...around, change - 1, change, change + HOUR])
          expect(lastRun(schedule, at)).toBe(runs.findLast((run) => run <= at));
      }
    },
  );

  it.each([
    { count: 0, after: "run", first: 0 },
    { count: 1, after: "run", first: 2 },
    { count: 2, after: "run", first: 3 },
    { count: 2, after: "undo", first: 2 },
    { count: 1, after: "late run", first: 4 },
    { count: 1, after: "pause through a run", first: 3 },
    { count: 1, after: "edit", first: 2 },
    { count: 1, after: "edit to other times", first: 2 / 5 },
    { count: 1, after: "edit at home", first: 2 },
    { count: 1, after: "equal edit at home", first: 2 },
    { count: 1, after: "retry edited", first: 12 },
    { count: 1, after: "retry", first: 1 },
  ])(
    "#6513: moving back to 09:59 after $after with $count skipped slots",
    async ({ count, after, first }) => {
      const botsRoot = tempDir("from-");
      const from = engine(recordPath(), botsRoot);
      const [botId] = from.command("bot.create", { name: "Fern", job: "Helps.", agent: "codex" })
        .receipt.made;
      await from.worker.drain();
      from.clock.set(slot - MINUTE);
      const checkInId = create(from, everyFive, { botId });
      const root = tempDir("to-");
      const home = engine(recordPath(), root);
      home.clock.set(slot - MINUTE);
      const move = () =>
        moveTo(
          { record: home.record, botsRoot: root, now: home.clock.now, working: true },
          { record: from.record, botsRoot, botId: botId!, now: from.clock.now },
        );
      if (after === "retry") {
        const stop = home.record.subscribe(({ kind }) => {
          if (kind === "checkin.created") skipSlot(from, checkInId, slot);
        });
        await expect(move()).rejects.toThrow(/Undo the skip/);
        stop();
        expect(list(home.record)).toMatchObject([{ enabled: false }]);
        await removeUnfinished(home.record, home.clock.now());
      }
      const due = slot + count * five;
      for (let at = slot; at < due; at += five) {
        if (after !== "retry") skipSlot(from, checkInId, at);
        from.clock.set(at + MINUTE);
      }
      if (after === "pause through a run") {
        from.command("checkin.disable", { checkInId });
        from.clock.set(due + five - MINUTE);
        from.command("checkin.enable", { checkInId });
        from.clock.set(due + five);
        expect(from.scheduler.tick()).toBe(1);
        await from.worker.drain();
        from.clock.set(due - MINUTE);
        home.clock.set(due - MINUTE);
        from.command("checkin.disable", { checkInId });
        await expect(move()).rejects.toThrow(/run.*move/);
        from.command("checkin.enable", { checkInId });
        expect(checkIn(from.record, checkInId)?.nextRunAt).toBe(due);
        await expect(move()).rejects.toThrow(/run.*move/);
        expect(list(home.record)).toHaveLength(0);
        from.clock.set(due);
        expect(from.scheduler.tick()).toBe(1);
      } else if (after === "undo") {
        skipSlot(from, checkInId, due);
        skipSlot(from, checkInId, due, false);
        expect(from.command("checkin.run", { checkInId }).receipt.error).toBeNull();
      } else if (after !== "retry") {
        from.clock.set(after === "late run" ? due + 2 * five : due);
        expect(from.scheduler.tick()).toBe(1);
      }
      await from.worker.drain();
      expect(from.agent.started).toHaveLength(
        after === "retry" ? 0 : after === "pause through a run" ? 2 : 1,
      );
      if (after === "retry edited") {
        const stop = home.record.subscribe(({ kind }) => {
          if (kind === "checkin.created") {
            const schedule = { kind: "every", ms: HOUR, anchor: slot };
            expect(
              from.command("checkin.update", { checkInId, schedule }).receipt.error,
            ).toBeNull();
          }
        });
        await expect(move()).rejects.toThrow();
        stop();
        expect(list(home.record)).toMatchObject([{ enabled: false }]);
        await removeUnfinished(home.record, home.clock.now());
      }
      const cron = (expression: string) => ({ kind: "cron", expression, timeZone: "UTC" });
      if (after === "edit" || after === "edit to other times") {
        const schedule = cron(after === "edit" ? "*/5 * * * *" : "2-59/5 * * * *");
        expect(from.command("checkin.update", { checkInId, schedule }).receipt.error).toBeNull();
      }
      const moved = await move();
      const relocate = {
        botId: moved.botId,
        worksOn: null,
        subscription: "codex",
        there: { ready: ["codex"] },
      };
      expect(home.command("bot.relocate", relocate).receipt.error).toBeNull();
      await home.worker.drain();
      const id = list(home.record, moved.botId)[0]!.id;
      if (after === "edit at home") {
        const schedule = { kind: "once", at: slot };
        expect(home.command("checkin.update", { checkInId: id, schedule }).receipt.status).toBe(
          "refused",
        );
      }
      if (after === "equal edit at home") {
        home.clock.set(due + MINUTE);
        const schedule = cron("*/5 * * * *");
        expect(
          home.command("checkin.update", { checkInId: id, schedule }).receipt.error,
        ).toBeNull();
        home.command("checkin.disable", { checkInId: id });
        home.clock.set(slot - MINUTE);
        home.command("checkin.enable", { checkInId: id });
      }
      if (after === "retry edited")
        expect(checkIn(home.record, id)?.schedule).toEqual({
          kind: "every",
          ms: HOUR,
          anchor: slot,
        });
      const expected = slot + first * five;
      expect(checkIn(home.record, id)?.nextRunAt).toBe(expected);
      expect(checkIn(home.record, id)?.skipAt).toBeUndefined();
      for (let at = slot; at < expected + five; at += five) {
        home.clock.set(Math.min(at, expected));
        home.scheduler.tick();
        await home.worker.drain();
      }
      expect(messagesOf(home.record, id).filter((message) => message.missedRun)).toEqual([]);
      expect(runs(home.record, id)).toMatchObject([{ slot: expected, status: "sent" }]);
      expect(home.agent.started).toHaveLength(1);
    },
  );

  it.each([0, 1, 2])(
    "#6513: after undoing the next skip, a late tick passes %i earlier skips",
    async (count) => {
      const e = engine();
      e.clock.set(slot - MINUTE);
      const checkInId = create(e, everyFive);
      const due = slot + count * five;
      for (let at = slot; at <= due; at += five) {
        skipSlot(e, checkInId, at);
        if (at < due) e.clock.set(at + MINUTE);
      }
      skipSlot(e, checkInId, due, false);
      e.command("checkin.disable", { checkInId });
      e.clock.set(slot - MINUTE);
      e.command("checkin.enable", { checkInId });
      expect(checkIn(e.record, checkInId)?.nextRunAt).toBe(due);
      e.clock.set(due);
      e.scheduler.tick();
      await e.worker.drain();
      expect(messagesOf(e.record, checkInId).filter((message) => message.missedRun)).toEqual([]);
      expect(e.agent.started).toHaveLength(1);
      expect(runs(e.record, checkInId)).toMatchObject([{ slot: due, status: "sent" }]);
      expect(checkIn(e.record, checkInId)?.nextRunAt).toBe(due + five);
    },
  );

  it("#6513: cron catch-up after a rollback records only the earlier miss, never the replaced skip", async () => {
    const e = engine();
    e.clock.set(slot - 1000);
    const checkInId = create(e, { kind: "cron", expression: "*/15 * * * *", timeZone: "UTC" });
    const id = { checkInId };
    const [ifChange] = e.command("checkin.skip", { ...id, slot, ifChange: checkInId }).receipt.made;
    e.clock.set(slot + 1000);
    expect(
      e.command("checkin.skip", { ...id, slot: slot + 15 * MINUTE, ifChange }).receipt.error,
    ).toBeNull();
    e.command("checkin.disable", id);
    e.clock.set(slot - 16 * MINUTE);
    e.command("checkin.enable", id);
    e.clock.set(slot + MINUTE);
    e.scheduler.tick();
    await e.worker.drain();
    expect(e.agent.started).toHaveLength(0);
    expect(runs(e.record, checkInId)).toMatchObject([
      { slot: slot - 15 * MINUTE, status: "skipped-missed" },
    ]);
    expect(messagesOf(e.record, checkInId).map((message) => message.missedRun?.dueAt)).toEqual([
      slot - 15 * MINUTE,
    ]);
    expect(checkIn(e.record, checkInId)?.nextRunAt).toBe(slot + 30 * MINUTE);
  });

  it("#6513: asleep over the skipped time, the computer wakes without work or a missed run", async () => {
    const e = engine();
    const checkInId = create(e, schedule);
    skipSlot(e, checkInId, slot);
    e.clock.set(slot - MINUTE);
    expect(e.scheduler.tick()).toBe(0);
    e.clock.set(slot + 30 * MINUTE);
    expect(e.scheduler.tick()).toBe(0);
    await e.worker.drain();
    expect(runs(e.record, checkInId)).toEqual([]);
    expect(messagesOf(e.record, checkInId)).toEqual([]);
    expect(e.agent.started).toHaveLength(0);
    expect(checkIn(e.record, checkInId)).toMatchObject({ schedule, nextRunAt: slot + HOUR });
    e.clock.set(slot + HOUR);
    expect(e.scheduler.tick()).toBe(1);
    await e.worker.drain();
    expect(e.agent.started).toHaveLength(1);
    expect(runs(e.record, checkInId)).toMatchObject([{ slot: slot + HOUR, status: "sent" }]);
  });

  it("#6513: a fresh Undo while paused clears only the skip", () => {
    const e = engine();
    const checkInId = create(e, schedule);
    const [first] = e.command("checkin.skip", { checkInId, slot, ifChange: checkInId }).receipt
      .made;
    const [ifChange] = e.command("checkin.disable", { checkInId }).receipt.made;
    const undo = { checkInId, slot, skip: false, ifChange };
    expect(e.command("checkin.skip", { ...undo, ifChange: first }).receipt.status).toBe("refused");
    expect(e.command("checkin.skip", undo).receipt.error).toBeNull();
    expect(checkIn(e.record, checkInId)).toMatchObject({ enabled: false, nextRunAt: null });
    e.command("checkin.enable", { checkInId });
    expect(checkIn(e.record, checkInId)?.nextRunAt).toBe(slot);
  });

  it("#6513: a bot cannot clear a live skip by rewriting weekdays or choosing a new time", () => {
    const e = engine();
    e.clock.set(T0 - MINUTE);
    const botId = "bot-1";
    const taskId = e.command("task.create", { botId }).events[0]!.taskId;
    const weekdays = { kind: "cron", expression: "0 9 * * 1,2,3,4,5", timeZone: "UTC" };
    const checkInId = create(e, weekdays);
    const [ifChange] = e.command("checkin.skip", { checkInId, slot: T0, ifChange: checkInId })
      .receipt.made;
    const change = (expression: string) =>
      e.command("checkin.bot.change", {
        botId,
        taskId,
        checkInId,
        change: "schedule",
        schedule: { ...weekdays, expression },
        ifChange,
      }).receipt;
    expect(change("0 9 * * 1-5").status).toBe("refused");
    expect(change("0 11 * * 1-5").status).toBe("refused");
    expect(checkIn(e.record, checkInId)).toMatchObject({ skipAt: T0, nextRunAt: T0 + 24 * HOUR });
    e.clock.set(T0);
    expect(e.scheduler.tick()).toBe(0);
    expect(change("0 11 * * 1-5").error).toBeNull();
  });

  it.each([
    ["before", T0 - MINUTE],
    ["after", T0 - MINUTE],
    ["before", T0],
  ] as const)(
    "#6513: a folder check that finishes %s Undo at %i after a rollback leaves the run due once",
    async (when, finishedAt) => {
      const e = engine();
      e.clock.set(T0 - MINUTE);
      const checkInId = create(e, schedule);
      const scan = Promise.withResolvers<void>();
      const scheduler = createCheckInScheduler({ ...e, recheckBot: () => scan.promise });
      e.clock.set(T0);
      scheduler.tick();
      e.clock.set(T0 - MINUTE);
      const skip = { checkInId, slot: T0, ifChange: checkInId };
      const [ifChange] = e.command("checkin.skip", skip).receipt.made;
      const finish = async () => {
        e.clock.set(finishedAt);
        scan.resolve();
        await scan.promise;
        e.clock.set(T0 - MINUTE);
      };
      if (when === "before") await finish();
      expect(
        e.command("checkin.skip", { ...skip, skip: false, ifChange }).receipt.error,
      ).toBeNull();
      if (when === "after") await finish();
      expect(runs(e.record, checkInId)).toEqual([]);
      e.clock.set(T0);
      expect(e.scheduler.tick()).toBe(1);
      expect(e.scheduler.tick()).toBe(0);
    },
  );

  it("#6513: an older app can edit the words during a skip and the time once it passes", () => {
    const e = engine();
    const checkInId = create(e, schedule);
    e.command("checkin.skip", { checkInId, slot, ifChange: checkInId });
    const update = (ms: number) =>
      e.command("checkin.update", { checkInId, name: "Evening", schedule: { ...schedule, ms } });
    expect(update(HOUR).receipt.error).toBeNull();
    expect(checkIn(e.record, checkInId)).toMatchObject({ skipAt: slot, name: "Evening" });
    expect(update(2 * HOUR).receipt.status).toBe("refused");
    e.clock.set(slot);
    expect(update(2 * HOUR).receipt.error).toBeNull();
    expect(checkIn(e.record, checkInId)?.skipAt).toBeUndefined();
  });

  it("#6513: a new schedule even while paused, or a change to a brief, retires the skip", () => {
    const e = engine();
    for (const pause of [true, false]) {
      const checkInId = create(e, schedule);
      const id = { checkInId };
      const skip = { ...id, slot, ifChange: checkInId, skip: true };
      expect(e.command("checkin.skip", skip).receipt.error).toBeNull();
      if (pause) e.command("checkin.disable", id);
      const fields = pause ? { schedule: { ...schedule, ms: 2 * HOUR, anchor: slot } } : brief;
      const ifChange = checkIn(e.record, checkInId)!.changeId;
      expect(e.command("checkin.update", { ...id, ...fields }).receipt.status).toBe("refused");
      const edit = (owner: boolean, clearSkipAt?: number) =>
        e.record.commit({
          id: randomUUID(),
          kind: "checkin.update",
          from: { allowed: "manage", owner },
          payload: { ...id, ...fields, ifChange, clearSkipAt },
          at: e.clock.now(),
        }).receipt;
      expect(edit(false, slot).status).toBe("refused");
      expect(edit(true).status).toBe("refused");
      expect(edit(true, slot + HOUR).status).toBe("refused");
      expect(checkIn(e.record, checkInId)).toMatchObject({ skipAt: slot, changeId: ifChange });
      expect(edit(true, slot).error).toBeNull();
      if (pause) e.command("checkin.enable", id);
      const changed = checkIn(e.record, checkInId)!;
      expect(changed.skipAt).toBeUndefined();
      expect(changed.nextRunAt).toBe(slot);
    }
  });

  it("#6513: requires the current slot and change for skip and Undo, and holds only one exception", () => {
    const e = engine();
    const checkInId = create(e, schedule);
    const set = (skip: boolean, ifChange?: string, time = slot) =>
      e.command("checkin.skip", { checkInId, slot: time, skip, ifChange }).receipt;
    expect(set(true).status).toBe("refused");
    expect(set(true, checkInId, slot + HOUR).status).toBe("refused");
    const [mine] = set(true, checkInId).made;
    expect(set(true, mine, slot + HOUR).status).toBe("refused");
    expect(set(false, mine, slot + HOUR).status).toBe("refused");
    const [back] = set(false, mine).made;
    expect(set(true, checkInId).status).toBe("refused");
    const [theirs] = set(true, back).made;
    expect(set(false, mine).status).toBe("refused");
    expect(set(false, theirs).status).toBe("accepted");
    e.clock.set(slot);
    expect(e.scheduler.tick()).toBe(1);
  });

  it("#6513: refuses a one-time routine, a brief, a pause and a run already due", () => {
    const e = engine();
    const refuse = (checkInId: string) => {
      const ifChange = checkIn(e.record, checkInId)?.changeId;
      const payload = { checkInId, slot, ifChange, skip: true };
      expect(e.command("checkin.skip", payload).receipt.status).toBe("refused");
    };
    refuse(create(e, { kind: "once", at: slot }));
    refuse(create(e, schedule, brief));
    const checkInId = create(e, schedule);
    e.command("checkin.disable", { checkInId });
    refuse(checkInId);
    e.command("checkin.enable", { checkInId });
    e.clock.set(slot);
    refuse(checkInId);
  });
});

describe("an Undo of a routine's pause, resume or delete, and only that", () => {
  /** The id a pause, resume, delete or put-back made, which its Undo names. */
  const made = (result: ReturnType<Engine["command"]>) => {
    expect(result.receipt.error).toBeNull();
    expect(result.receipt.made).toHaveLength(1);
    return result.receipt.made[0]!;
  };

  it("undoes its own pause, and does nothing once another window resumed and paused it again", () => {
    const e = engine();
    const id = create(e, { kind: "every", ms: HOUR, anchor: T0 });
    // Its own pause, undone at once: on again.
    const pause = made(e.command("checkin.disable", { checkInId: id }));
    made(e.command("checkin.enable", { checkInId: id, ifChange: pause }));
    expect(checkIn(e.record, id)).toMatchObject({ enabled: true });
    // Paused here, then resumed and paused again in another window: the same state come back is
    // that window's pause, which this Undo leaves alone.
    const mine = made(e.command("checkin.disable", { checkInId: id }));
    made(e.command("checkin.enable", { checkInId: id }));
    made(e.command("checkin.disable", { checkInId: id }));
    const undo = e.command("checkin.enable", { checkInId: id, ifChange: mine });
    expect(undo.receipt.error).toBeNull();
    expect(undo.receipt.made).toEqual([]);
    expect(undo.events).toEqual([]);
    expect(checkIn(e.record, id)).toMatchObject({ enabled: false, pausedReason: "person" });
  });

  it("undoes its own resume, and does nothing once another window paused and resumed it", () => {
    const e = engine();
    const id = create(e, { kind: "every", ms: HOUR, anchor: T0 });
    made(e.command("checkin.disable", { checkInId: id }));
    const mine = made(e.command("checkin.enable", { checkInId: id }));
    made(e.command("checkin.disable", { checkInId: id }));
    made(e.command("checkin.enable", { checkInId: id }));
    expect(e.command("checkin.disable", { checkInId: id, ifChange: mine }).events).toEqual([]);
    expect(checkIn(e.record, id)).toMatchObject({ enabled: true });
    // One that names a change no write made does nothing either.
    expect(e.command("checkin.disable", { checkInId: id, ifChange: "" }).events).toEqual([]);
    expect(checkIn(e.record, id)).toMatchObject({ enabled: true });
  });

  it("does nothing once another window edited the paused routine, so it never starts words not approved", () => {
    const e = engine();
    const id = create(e, { kind: "every", ms: HOUR, anchor: T0 });
    const mine = made(e.command("checkin.disable", { checkInId: id }));
    expect(
      e.command("checkin.update", { checkInId: id, name: "New words", text: "Use the new list." })
        .receipt.error,
    ).toBeNull();
    const undo = e.command("checkin.enable", { checkInId: id, ifChange: mine });
    expect(undo.receipt.error).toBeNull();
    expect(undo.events).toEqual([]);
    expect(checkIn(e.record, id)).toMatchObject({ enabled: false, text: "Use the new list." });
  });

  it("undoes its own delete, and can't put back another window's delete after it was put back", () => {
    const e = engine();
    const id = create(e, { kind: "every", ms: HOUR, anchor: T0 });
    const mine = made(e.command("checkin.remove", { checkInId: id }));
    e.clock.set(T0 + 200);
    made(e.command("checkin.restore", { checkInId: id }));
    e.clock.set(T0 + 500);
    const theirs = made(e.command("checkin.remove", { checkInId: id }));
    e.clock.set(T0 + 1000);
    const undo = e.command("checkin.restore", { checkInId: id, ifChange: mine });
    expect(undo.receipt.error).toBeNull();
    expect(undo.events).toEqual([]);
    expect(checkIn(e.record, id)).toBeUndefined();
    // That window's own Undo still puts it back.
    made(e.command("checkin.restore", { checkInId: id, ifChange: theirs }));
    expect(checkIn(e.record, id)).toMatchObject({ enabled: true });
  });

  it("puts back its own delete when nothing changed it since", () => {
    const e = engine();
    const id = create(e, { kind: "every", ms: HOUR, anchor: T0 });
    const mine = made(e.command("checkin.remove", { checkInId: id }));
    made(e.command("checkin.restore", { checkInId: id, ifChange: mine }));
    expect(checkIn(e.record, id)).toMatchObject({ enabled: true });
  });

  it("hides a deleted routine's own runs until it is put back, sent ones and pages too", () => {
    const e = engine();
    const id = create(e, { kind: "every", ms: HOUR, anchor: T0 });
    e.command("checkin.run", { checkInId: id });
    const [run] = runs(e.record, id);
    expect(run).toBeDefined();
    e.command("checkin.remove", { checkInId: id });
    expect(runs(e.record, id)).toEqual([]);
    expect(page(e.record, "checkin.runs", { checkInId: id, sentOnly: true })).toEqual({
      runs: [],
      next: null,
    });
    expect(
      read(e.record, "checkin.runs", {
        checkInId: id,
        after: { at: run!.firedAt, id: run!.id },
      }),
    ).toEqual({ refused: "That run is not in the routine." });
    e.command("checkin.restore", { checkInId: id });
    expect(runs(e.record, id)).toHaveLength(1);
  });

  it("refuses a put-back past its hour before the scheduler has purged it, and after a restart", () => {
    const path = recordPath();
    const e = engine(path);
    const id = create(e, { kind: "every", ms: HOUR, anchor: T0 });
    e.command("checkin.remove", { checkInId: id });
    e.clock.set(T0 + HOUR + 1000);
    expect(e.command("checkin.restore", { checkInId: id }).receipt.error).toBe(
      "That routine can't be put back.",
    );
    // Opened again on the same record, with no tick between: still refused.
    e.record.close();
    const again = engine(path);
    const restore = again.record.commit({
      id: "person-after-restart",
      kind: "checkin.restore",
      payload: { checkInId: id },
      at: T0 + HOUR + 2000,
    });
    expect(restore.receipt.error).toBe("That routine can't be put back.");
  });

  it("puts back one whose bot was removed stopped, and starts it again with the bot", () => {
    const e = engine();
    const id = create(e, { kind: "every", ms: HOUR, anchor: T0 + MINUTE });
    e.command("checkin.remove", { checkInId: id });
    e.bot("remove");
    expect(e.command("checkin.restore", { checkInId: id }).receipt.error).toBeNull();
    expect(checkIn(e.record, id)).toMatchObject({
      enabled: false,
      pausedReason: "bot-removed",
      nextRunAt: null,
    });
    e.clock.set(T0 + MINUTE);
    e.scheduler.tick();
    expect(runs(e.record, id)).toEqual([]);
    // Back with its bot, on again from now.
    e.clock.set(T0 + 2 * MINUTE);
    e.bot("restore");
    expect(checkIn(e.record, id)).toMatchObject({ enabled: true, pausedReason: null });
  });

  it("put back after its bot came back, one its bot's removal paused starts again", () => {
    const e = engine();
    const id = create(e, { kind: "every", ms: HOUR, anchor: T0 + MINUTE });
    // Paused by its bot's removal, then deleted; the bot comes back while it is deleted.
    e.bot("remove");
    expect(checkIn(e.record, id)).toMatchObject({ enabled: false, pausedReason: "bot-removed" });
    e.command("checkin.remove", { checkInId: id });
    e.bot("restore");
    e.clock.set(T0 + 2 * MINUTE);
    expect(e.command("checkin.restore", { checkInId: id }).receipt.error).toBeNull();
    expect(checkIn(e.record, id)).toMatchObject({
      enabled: true,
      pausedReason: null,
      nextRunAt: T0 + MINUTE + HOUR,
    });
  });

  it("put back while its bot is still removed, one its bot's removal paused starts with the bot", () => {
    const e = engine();
    const id = create(e, { kind: "every", ms: HOUR, anchor: T0 + MINUTE });
    e.bot("remove");
    e.command("checkin.remove", { checkInId: id });
    e.command("checkin.restore", { checkInId: id });
    expect(checkIn(e.record, id)).toMatchObject({ enabled: false, pausedReason: "bot-removed" });
    e.clock.set(T0 + 2 * MINUTE);
    e.bot("restore");
    expect(checkIn(e.record, id)).toMatchObject({ enabled: true, pausedReason: null });
  });

  describe("a routine and its bot, deleted and put back in any order", () => {
    type Step = "delete" | "remove bot" | "restore routine" | "restore bot";
    const orders: Step[][] = [
      ["delete", "remove bot", "restore routine", "restore bot"],
      ["delete", "remove bot", "restore bot", "restore routine"],
      ["remove bot", "delete", "restore routine", "restore bot"],
      ["remove bot", "delete", "restore bot", "restore routine"],
    ];
    const run = (e: Engine, id: string, steps: Step[]) => {
      for (const step of steps) {
        e.clock.set(e.clock.now() + MINUTE);
        if (step === "delete") e.command("checkin.remove", { checkInId: id });
        else if (step === "restore routine") {
          expect(e.command("checkin.restore", { checkInId: id }).receipt.error).toBeNull();
          // Back with its bot still removed: shown paused, nothing due and nothing run.
          if (steps.indexOf("restore bot") > steps.indexOf("restore routine")) {
            expect(checkIn(e.record, id)?.nextRunAt).toBeNull();
            e.clock.set(e.clock.now() + 2 * HOUR);
            expect(e.scheduler.tick()).toBe(0);
            expect(runs(e.record, id)).toEqual([]);
          }
        } else e.bot(step === "remove bot" ? "remove" : "restore");
      }
    };

    for (const steps of orders)
      it(`one the person had on runs again once both are back: ${steps.join(", ")}`, () => {
        const e = engine();
        const id = create(e, { kind: "every", ms: HOUR, anchor: T0 + MINUTE });
        run(e, id, steps);
        const back = checkIn(e.record, id);
        expect(back).toMatchObject({ enabled: true, pausedReason: null });
        expect(back?.nextRunAt).toBeGreaterThan(e.clock.now());
      });

    for (const steps of orders)
      it(`one the person paused keeps their pause: ${steps.join(", ")}`, () => {
        const e = engine();
        const id = create(e, { kind: "every", ms: HOUR, anchor: T0 + MINUTE });
        e.command("checkin.disable", { checkInId: id });
        run(e, id, steps);
        expect(checkIn(e.record, id)).toMatchObject({
          enabled: false,
          pausedReason: "person",
          nextRunAt: null,
        });
      });
  });

  it("refuses to put back one the bot scheduled while the bot holds as many as it may", () => {
    const e = engine();
    const taskId = String(
      e.command("task.create", { botId: "bot-1", title: "Plan" }).events[0]?.taskId,
    );
    let tools = 0;
    const schedule = () =>
      e.record.commit({
        id: `effect:tool:${++tools}`,
        kind: "checkin.schedule",
        payload: {
          botId: "bot-1",
          taskId,
          text: "Look again.",
          schedule: { kind: "every", ms: HOUR },
          target: "one-task",
        },
        at: e.clock.now(),
      });
    for (let each = 0; each < 10; each += 1) expect(schedule().receipt.error).toBeNull();
    expect(schedule().receipt.error).not.toBeNull();
    const id = list(e.record)[0]!.id;
    e.command("checkin.remove", { checkInId: id });
    expect(schedule().receipt.error).toBeNull();
    const undo = e.command("checkin.restore", { checkInId: id });
    expect(undo.receipt.error).toBe("Bot has already set up 10 routines, the most it can.");
    const mine = list(e.record).filter((each) => each.madeBy === "bot");
    expect(mine).toHaveLength(10);
    expect(mine.every((each) => each.enabled)).toBe(true);
    expect(mine.map((each) => each.id)).not.toContain(id);
    // Once one of the ten goes, it can be put back.
    e.command("checkin.remove", { checkInId: mine[0]!.id });
    expect(e.command("checkin.restore", { checkInId: id }).receipt.error).toBeNull();
  });
});

describe("every routine's runs", () => {
  type History = { runs: HistoryRun[]; next: { at: number; id: string } | null };
  /** Every run of every check-in, or one bot's, newest first, page after page. */
  function history(record: EngineRecord, limit: number, botId?: string): HistoryRun[][] {
    const pages: HistoryRun[][] = [];
    let after = null;
    do {
      const one: History = page(record, "checkins.runs", {
        limit,
        ...(botId === undefined ? {} : { botId }),
        ...(after === null ? {} : { after }),
      });
      pages.push(one.runs);
      after = one.next;
    } while (after !== null);
    return pages;
  }

  it("pages every check-in's runs newest first, each with its name, bot and turn", async () => {
    const e = engine();
    const morning = create(e, { kind: "every", ms: HOUR, anchor: T0 + HOUR });
    const evening = create(e, { kind: "every", ms: HOUR, anchor: T0 + HOUR }, { name: "Evening" });
    const quiet = create(e, { kind: "every", ms: HOUR, anchor: T0 + HOUR }, { name: "Quiet" });
    for (const [minute, id] of [
      [1, morning],
      [2, evening],
      [3, morning],
      [4, evening],
      [5, morning],
    ] as const) {
      e.clock.set(T0 + minute * MINUTE);
      e.command("checkin.run", { checkInId: id });
      await e.worker.drain();
    }
    const pages = history(e.record, 2);
    expect(pages.map((runs) => runs.length)).toEqual([2, 2, 1]);
    const all = pages.flat();
    expect(all.map((run) => [run.name, run.firedAt])).toEqual([
      ["Morning", T0 + 5 * MINUTE],
      ["Evening", T0 + 4 * MINUTE],
      ["Morning", T0 + 3 * MINUTE],
      ["Evening", T0 + 2 * MINUTE],
      ["Morning", T0 + MINUTE],
    ]);
    // A check-in with no runs has nothing in it.
    expect(all.some((run) => run.checkInId === quiet)).toBe(false);
    expect(all[0]).toMatchObject({
      checkInId: morning,
      botId: "bot-1",
      status: "sent",
      turn: { state: "done", reply: "Done." },
    });
    // The same as one check-in's own read gives.
    const { botId: _bot, name: _name, ...own } = all[0]!;
    expect(runs(e.record, morning)[0]).toEqual(own);
  });

  it("reads one bot's, none for a bot with none, and nothing of a removed bot's", async () => {
    const e = engine();
    const id = create(e, { kind: "every", ms: HOUR, anchor: T0 + HOUR });
    e.command("checkin.run", { checkInId: id });
    await e.worker.drain();
    expect(history(e.record, 10, "bot-1").flat()).toHaveLength(1);
    expect(history(e.record, 10, "bot-2")).toEqual([[]]);
    e.bot("remove");
    expect(history(e.record, 10)).toEqual([[]]);
    e.bot("restore");
    expect(history(e.record, 10).flat()).toHaveLength(1);
  });

  it("is empty with no check-ins and refuses a bad page or bot", () => {
    const e = engine();
    expect(read(e.record, "checkins.runs", {})).toEqual({ value: { runs: [], next: null } });
    for (const payload of [{ limit: 0 }, { after: { at: 1 } }, { botId: "" }, { botId: 7 }])
      expect(read(e.record, "checkins.runs", payload)).toEqual({ refused: "Bad read." });
  });

  it("cuts a long reply at a word, on one line", async () => {
    const path = recordPath();
    const e = engine(path);
    const id = create(e, { kind: "every", ms: HOUR, anchor: T0 + HOUR });
    e.command("checkin.run", { checkInId: id });
    await e.worker.drain();
    const db = new DatabaseSync(path);
    db.prepare("UPDATE messages SET text = ? WHERE role = 'bot'").run(
      `First line\n\n${"word ".repeat(200)}`,
    );
    db.close();
    const [run] = history(e.record, 1).flat();
    const reply = run?.turn?.reply ?? "";
    expect(reply.startsWith("First line word word")).toBe(true);
    expect(reply.endsWith("…")).toBe(true);
    expect([...reply].length).toBeLessThanOrEqual(120);
  });
});

describe("#3365: a routine that writes a brief", () => {
  const WEEKDAYS = { kind: "cron", expression: "30 7 * * 1-5", timeZone: "America/New_York" };
  const BRIEF = {
    purpose: "brief",
    reads: [{ kind: "overnight" }, { kind: "questions" }, { kind: "routines" }, { kind: "tasks" }],
    deliver: { chat: true, phone: true },
  };
  const update = (e: Engine, id: string, fields: Record<string, unknown>) =>
    e.command("checkin.update", { checkInId: id, ...fields });

  it("#3365: the engine's welcome says it keeps briefs", async () => {
    const { port } = await serve(engine().record);
    const peer = await connect(port);
    peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: SECRET });
    expect(await peer.next()).toMatchObject({ t: "welcome", briefs: true });
  });

  it("#3539: the welcome tells an app it can choose a brief routine's chat and turn phone delivery off", async () => {
    const { port } = await serve(engine().record);
    const peer = await connect(port);
    peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: SECRET });
    expect(await peer.next()).toMatchObject({ t: "welcome", briefs: true, briefRoutines: true });
  });

  it("#3890: the welcome tells an app a press on a proposal's card writes its receipt", async () => {
    const { port } = await serve(engine().record);
    const peer = await connect(port);
    peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: SECRET });
    expect(await peer.next()).toMatchObject({ t: "welcome", proposalReceipts: true });
  });

  it("#3365: is made with what it reads and where it goes, and a list and a read carry them", () => {
    const e = engine();
    const id = create(e, WEEKDAYS, BRIEF);
    const plain = create(e, WEEKDAYS);
    const fields = { purpose: "brief", reads: BRIEF.reads, deliver: BRIEF.deliver };
    expect(checkIn(e.record, id)).toMatchObject({ ...fields, text: "Plan the day." });
    expect(list(e.record).find((each) => each.id === id)).toMatchObject(fields);
    // A routine that is not a brief has none of the three.
    const other = checkIn(e.record, plain)!;
    expect(["purpose", "reads", "deliver"].filter((key) => key in other)).toEqual([]);
    const listed = list(e.record).find((each) => each.id === plain)!;
    expect(["purpose", "reads", "deliver"].filter((key) => key in listed)).toEqual([]);
  });

  it("#3365: runs on its routine's schedule in its time zone, and moves on as any routine does", () => {
    const e = engine();
    // Monday 7 December 2026, 04:00 in New York.
    e.clock.set(Date.UTC(2026, 11, 7, 9, 0));
    const id = create(e, WEEKDAYS, BRIEF);
    // 07:30 in New York is 12:30 UTC in December.
    expect(checkIn(e.record, id)?.nextRunAt).toBe(Date.UTC(2026, 11, 7, 12, 30));
    e.clock.set(Date.UTC(2026, 11, 7, 12, 30));
    expect(e.scheduler.tick()).toBe(1);
    expect(sent(e.record, id).map((message) => message.text)).toEqual(["Plan the day."]);
    expect(checkIn(e.record, id)).toMatchObject({
      nextRunAt: Date.UTC(2026, 11, 8, 12, 30),
      lastStatus: "sent",
      purpose: "brief",
    });
    // Friday's is followed by Monday's.
    e.clock.set(Date.UTC(2026, 11, 11, 12, 30));
    e.scheduler.tick();
    expect(checkIn(e.record, id)?.nextRunAt).toBe(Date.UTC(2026, 11, 14, 12, 30));
  });

  it("#3365: an update keeps what it isn't given: a new time keeps the reads and delivery, and moves the next run", () => {
    const e = engine();
    e.clock.set(Date.UTC(2026, 11, 7, 9, 0));
    const id = create(e, WEEKDAYS, BRIEF);
    // An edit of the time alone, as an app that knows nothing of briefs sends it.
    const later = { ...WEEKDAYS, expression: "0 8 * * 1-5" };
    expect(update(e, id, { schedule: later }).receipt.error).toBeNull();
    expect(checkIn(e.record, id)).toMatchObject({
      schedule: later,
      nextRunAt: Date.UTC(2026, 11, 7, 13, 0),
      purpose: "brief",
      reads: BRIEF.reads,
      deliver: BRIEF.deliver,
    });
    // The reads alone, then the delivery alone: each keeps the other.
    const reads = [{ kind: "questions" }];
    expect(update(e, id, { reads }).receipt.error).toBeNull();
    expect(checkIn(e.record, id)).toMatchObject({ reads, deliver: BRIEF.deliver });
    const deliver = { chat: true, phone: false };
    expect(update(e, id, { deliver }).receipt.error).toBeNull();
    expect(checkIn(e.record, id)).toMatchObject({ reads, deliver, schedule: later });
    // A name and text, the other fields an older app edits, keep them too.
    expect(update(e, id, { name: "Brief", text: "Write my brief." }).receipt.error).toBeNull();
    expect(checkIn(e.record, id)).toMatchObject({
      name: "Brief",
      purpose: "brief",
      reads,
      deliver,
    });
  });

  it("#3365: a plain routine becomes a brief with its reads and delivery, and back, losing both", () => {
    const path = recordPath();
    const e = engine(path);
    const id = create(e, WEEKDAYS);
    expect(update(e, id, { purpose: "brief" }).receipt.error).toBe(
      "A brief needs what it reads and where it goes.",
    );
    expect(update(e, id, { purpose: "brief", reads: BRIEF.reads }).receipt.error).toBe(
      "A brief needs what it reads and where it goes.",
    );
    expect(update(e, id, BRIEF).receipt.error).toBeNull();
    expect(checkIn(e.record, id)).toMatchObject(BRIEF);
    expect(update(e, id, { purpose: null }).receipt.error).toBeNull();
    const back = checkIn(e.record, id)!;
    expect(["purpose", "reads", "deliver"].filter((key) => key in back)).toEqual([]);
    const db = new DatabaseSync(path, { readOnly: true });
    const row = db
      .prepare("SELECT purpose, reads_json, deliver_json FROM check_ins WHERE id = ?")
      .get(id);
    db.close();
    expect({ ...row }).toEqual({ purpose: null, reads_json: null, deliver_json: null });
    // No longer a brief, nothing changes on a purpose of none given again.
    expect(update(e, id, { purpose: null }).events).toEqual([]);
  });

  it("#3365: refuses a purpose, reads or delivery it can't keep, on a new routine and an edit, changing nothing", () => {
    const e = engine();
    const id = create(e, WEEKDAYS, BRIEF);
    const before = checkIn(e.record, id);
    const reads =
      "A brief reads any of overnight, questions, routines and tasks, each listed once.";
    const deliver = "A brief goes to its bot's chat, and to the phone or not.";
    const cases: [Record<string, unknown>, string][] = [
      [{ purpose: "digest" }, "A routine can only be marked as a brief."],
      [{ purpose: "" }, "A routine can only be marked as a brief."],
      [{ reads: [] }, reads],
      [{ reads: "overnight" }, reads],
      [{ reads: [{ kind: "overnight" }, { kind: "overnight" }] }, reads],
      [{ reads: [{ kind: "email" }] }, reads],
      [{ reads: [{ kind: "tasks", bot: "bot-2" }] }, reads],
      [{ reads: [null] }, reads],
      [{ reads: null }, reads],
      [{ deliver: { chat: true } }, deliver],
      [{ deliver: { chat: false, phone: true } }, deliver],
      [{ deliver: { chat: true, phone: "yes" } }, deliver],
      [{ deliver: { chat: true, phone: true, inbox: true } }, deliver],
      [{ deliver: null }, deliver],
      [{ deliver: { chat: true, phone: false, email: true } }, "A brief isn't sent by email."],
    ];
    for (const [fields, refused] of cases) {
      const made = e.command("checkin.create", {
        botId: "bot-1",
        name: "Morning",
        text: "Plan the day.",
        schedule: WEEKDAYS,
        ...BRIEF,
        ...fields,
      });
      expect(made.receipt.error, JSON.stringify(fields)).toBe(refused);
      expect(update(e, id, fields).receipt.error, JSON.stringify(fields)).toBe(refused);
    }
    // Reads or a delivery on a routine that is not a brief.
    for (const fields of [{ reads: BRIEF.reads }, { deliver: BRIEF.deliver }]) {
      const made = e.command("checkin.create", {
        botId: "bot-1",
        name: "Morning",
        text: "Plan the day.",
        schedule: WEEKDAYS,
        ...fields,
      });
      expect(made.receipt.error).toBe("Only a brief says what it reads and where it goes.");
      expect(update(e, id, { purpose: null, ...fields }).receipt.error).toBe(
        "Only a brief says what it reads and where it goes.",
      );
    }
    for (const fields of [{ purpose: "brief" }, { purpose: "brief", deliver: BRIEF.deliver }]) {
      const made = e.command("checkin.create", {
        botId: "bot-1",
        name: "Morning",
        text: "Plan the day.",
        schedule: WEEKDAYS,
        ...fields,
      });
      expect(made.receipt.error).toBe("A brief needs what it reads and where it goes.");
    }
    expect(checkIn(e.record, id)).toEqual(before);
    expect(list(e.record).map((each) => each.id)).toEqual([id]);
  });

  it("#3365: a record from the release before keeps its routines plain; a brief made after keeps its reads and delivery through an edit, a delete and Undo, and a restart", () => {
    const path = recordPath();
    const first = engine(path);
    const plain = create(first, WEEKDAYS);
    first.record.close();
    const db = new DatabaseSync(path);
    db.exec(
      // A record from before briefs, whatever came after them (migration 57).
      `${BEFORE_BRIEFS} UPDATE meta SET value = '56' WHERE key = 'schema_version';`,
    );
    db.close();
    const again = engine(path);
    const kept = checkIn(again.record, plain)!;
    expect(kept).toMatchObject({ name: "Morning", text: "Plan the day.", schedule: WEEKDAYS });
    expect(["purpose", "reads", "deliver"].filter((key) => key in kept)).toEqual([]);

    // Commands of their own after the upgrade: the helper's ids start again with each engine.
    let n = 0;
    const after = (kind: string, payload: Record<string, unknown>) =>
      again.record.commit({ id: `upgraded-${++n}`, kind, payload, at: again.clock.now() });
    // A brief, to the chat only, made once the record is upgraded.
    const quiet = {
      ...BRIEF,
      reads: [{ kind: "questions" }],
      deliver: { chat: true, phone: false },
    };
    const made = after("checkin.create", {
      botId: "bot-1",
      name: "Brief",
      text: "Write my brief.",
      schedule: WEEKDAYS,
      ...quiet,
    });
    expect(made.receipt.error).toBeNull();
    const id = made.receipt.made[0]!;
    const asMade = { purpose: "brief", reads: quiet.reads, deliver: quiet.deliver };
    expect(checkIn(again.record, id)).toMatchObject(asMade);
    // An edit of its time alone, as an app that knows nothing of briefs sends it.
    const later = { ...WEEKDAYS, expression: "0 8 * * 1-5" };
    expect(after("checkin.update", { checkInId: id, schedule: later }).receipt.error).toBeNull();
    expect(checkIn(again.record, id)).toMatchObject({ ...asMade, schedule: later });
    // Deleted, then put back with Undo.
    expect(after("checkin.remove", { checkInId: id }).receipt.error).toBeNull();
    expect(checkIn(again.record, id)).toBeUndefined();
    expect(after("checkin.restore", { checkInId: id }).receipt.error).toBeNull();
    expect(checkIn(again.record, id)).toMatchObject({ ...asMade, schedule: later });
    again.record.close();
    // And after a restart, the plain routine still plain.
    const reopened = engine(path);
    expect(checkIn(reopened.record, id)).toMatchObject({ ...asMade, schedule: later });
    const still = checkIn(reopened.record, plain)!;
    expect(["purpose", "reads", "deliver"].filter((key) => key in still)).toEqual([]);
  });
});

describe("#3537: a brief routine that names its chat", () => {
  const WEEKDAYS = { kind: "cron", expression: "30 7 * * 1-5", timeZone: "America/New_York" };
  const BRIEF = {
    purpose: "brief",
    reads: [{ kind: "overnight" }, { kind: "questions" }],
    deliver: { chat: true, phone: false },
    target: "one-task",
  };
  const newTask = (e: Engine, title = "Plan") =>
    String(e.command("task.create", { botId: "bot-1", title }).events[0]?.taskId);
  const make = (e: Engine, fields: Record<string, unknown>) =>
    e.command("checkin.create", {
      botId: "bot-1",
      name: "Morning brief",
      text: "Write my brief.",
      schedule: WEEKDAYS,
      ...BRIEF,
      ...fields,
    });
  const madeId = (result: ReturnType<typeof make>) =>
    (result.events[0]?.payload.checkIn as CheckIn).id;

  it("#3537: its runs go to that chat, and a list and a read name it", () => {
    const e = engine();
    e.clock.set(Date.UTC(2026, 11, 7, 9, 0));
    const chat = newTask(e);
    const made = make(e, { taskId: chat });
    expect(made.receipt.error).toBeNull();
    const id = madeId(made);
    expect(checkIn(e.record, id)).toMatchObject({ taskId: chat, target: "one-task" });
    expect(list(e.record).find((each) => each.id === id)).toMatchObject({ taskId: chat });
    const tasks = e.record.shell().tasks.length;
    e.clock.set(Date.UTC(2026, 11, 7, 12, 30));
    expect(e.scheduler.tick()).toBe(1);
    // The run's message is in that chat; no task was made for it.
    expect(sent(e.record, id).map((message) => message.taskId)).toEqual([chat]);
    expect(e.record.shell().tasks.length).toBe(tasks);
    expect(runs(e.record, id)[0]).toMatchObject({ taskId: chat, status: "sent" });
  });

  it("#3537: refuses every chat that isn't the person's own open chat of the same bot", () => {
    const path = recordPath();
    const e = engine(path);
    const db = new DatabaseSync(path);
    db.exec(
      `INSERT INTO bots (id, name, picture_json, agent, permissions, created_at, status)
       VALUES ('bot-2', 'Other', 'null', 'codex', 'full', 0, 'ready')`,
    );
    const theirs = String(
      e.command("task.create", { botId: "bot-2", title: "Theirs" }).events[0]?.taskId,
    );
    const archived = newTask(e, "Old");
    expect(e.command("task.archive", { taskId: archived }).receipt.error).toBeNull();
    const deleted = newTask(e, "Gone");
    expect(e.command("task.delete", { taskId: deleted }).receipt.error).toBeNull();
    const started = newTask(e, "Started by a bot");
    db.prepare("UPDATE tasks SET started_by_bot = 'bot-2', started_by_task = ? WHERE id = ?").run(
      theirs,
      started,
    );
    db.close();
    const open = newTask(e);
    const cases: [Record<string, unknown>, string][] = [
      [
        { taskId: open, purpose: undefined, reads: undefined, deliver: undefined },
        "Only a brief routine names the chat its runs go to.",
      ],
      [
        { taskId: open, target: "new-task" },
        "A routine that names its chat runs in that chat every time.",
      ],
      [
        { taskId: open, target: undefined },
        "A routine that names its chat runs in that chat every time.",
      ],
      [{ taskId: "no-such-task" }, "That chat no longer exists."],
      [{ taskId: deleted }, "That chat no longer exists."],
      [{ taskId: "" }, "That chat no longer exists."],
      [{ taskId: 7 }, "That chat no longer exists."],
      [{ taskId: null }, "That chat no longer exists."],
      [{ taskId: theirs }, "That chat is another bot's."],
      [{ taskId: archived }, "That chat is archived."],
      [{ taskId: started }, "A bot started that chat. Briefs go to chats you started."],
    ];
    for (const [fields, error] of cases) {
      const shown = Object.fromEntries(
        Object.entries(fields).filter(([, value]) => value !== undefined),
      );
      const omitted = Object.keys(fields).filter((key) => fields[key] === undefined);
      const payload = { ...BRIEF, ...shown };
      for (const key of omitted) delete (payload as Record<string, unknown>)[key];
      const result = e.command("checkin.create", {
        botId: "bot-1",
        name: "Morning brief",
        text: "Write my brief.",
        schedule: WEEKDAYS,
        ...payload,
      });
      expect(result.receipt.error, JSON.stringify(fields)).toBe(error);
    }
    expect(list(e.record)).toEqual([]);
    // The open chat itself is taken.
    expect(make(e, { taskId: open }).receipt.error).toBeNull();
  });

  it("#3537: one brief routine a chat: the same create sent again is refused, and so is putting back a deleted one beside a newer", () => {
    const e = engine();
    const chat = newTask(e);
    const first = madeId(make(e, { taskId: chat }));
    // The same create again, as an app sends it after an answer that never came.
    expect(make(e, { taskId: chat }).receipt.error).toBe("That chat already has a brief routine.");
    expect(list(e.record).map((each) => each.id)).toEqual([first]);
    // Paused, it still holds the chat.
    expect(e.command("checkin.disable", { checkInId: first }).receipt.error).toBeNull();
    expect(make(e, { taskId: chat }).receipt.error).toBe("That chat already has a brief routine.");
    // Deleted, the chat is free; Undo of that delete is refused once another holds the chat.
    expect(e.command("checkin.remove", { checkInId: first }).receipt.error).toBeNull();
    const second = madeId(make(e, { taskId: chat }));
    expect(e.command("checkin.restore", { checkInId: first }).receipt.error).toBe(
      "That chat already has a brief routine.",
    );
    expect(list(e.record).map((each) => each.id)).toEqual([second]);
    // A plain routine of its own, and a brief that names no chat, are as before.
    expect(make(e, {}).receipt.error).toBeNull();
  });

  it("#3537: an edit never changes its chat; one whose chat was deleted moves to a new chat at its next run", () => {
    const e = engine();
    e.clock.set(Date.UTC(2026, 11, 7, 9, 0));
    const chat = newTask(e);
    const id = madeId(make(e, { taskId: chat }));
    const other = newTask(e, "Other");
    expect(e.command("checkin.update", { checkInId: id, taskId: other }).receipt.error).toBe(
      "A routine's chat is chosen when it is made.",
    );
    expect(
      e.command("checkin.update", { checkInId: id, name: "Brief", taskId: chat }).receipt.error,
    ).toBe("A routine's chat is chosen when it is made.");
    // An edit as an older app sends it keeps the chat.
    expect(e.command("checkin.update", { checkInId: id, name: "Brief" }).receipt.error).toBeNull();
    expect(checkIn(e.record, id)).toMatchObject({ taskId: chat, name: "Brief", purpose: "brief" });
    expect(e.command("task.delete", { taskId: chat }).receipt.error).toBeNull();
    e.clock.set(Date.UTC(2026, 11, 7, 12, 30));
    expect(e.scheduler.tick()).toBe(1);
    const moved = checkIn(e.record, id)!.taskId!;
    expect(moved).not.toBe(chat);
    expect(sent(e.record, id).map((message) => message.taskId)).toEqual([moved]);
  });

  it("#3537: one whose chat was archived later moves to a new chat at its next run, and the archived chat keeps nothing new", () => {
    const e = engine();
    e.clock.set(Date.UTC(2026, 11, 7, 9, 0));
    const chat = newTask(e);
    const id = madeId(make(e, { taskId: chat }));
    expect(e.command("task.archive", { taskId: chat }).receipt.error).toBeNull();
    e.clock.set(Date.UTC(2026, 11, 7, 12, 30));
    expect(e.scheduler.tick()).toBe(1);
    const moved = checkIn(e.record, id)!.taskId!;
    expect(moved).not.toBe(chat);
    expect(sent(e.record, id).map((message) => message.taskId)).toEqual([moved]);
  });

  it("#3537: the same create sent again under its own command id is answered as the first", () => {
    const e = engine();
    const chat = newTask(e);
    const once = {
      id: "person-create-again",
      kind: "checkin.create",
      payload: {
        botId: "bot-1",
        name: "Morning brief",
        text: "Write my brief.",
        schedule: WEEKDAYS,
        ...BRIEF,
        taskId: chat,
      },
      at: e.clock.now(),
    };
    const first = e.record.commit(once);
    expect(first.receipt.error).toBeNull();
    const again = e.record.commit(once);
    // Answered from the first's receipt: nothing is decided or written again.
    expect(again).toMatchObject({ committed: false, receipt: first.receipt });
    expect(list(e.record).map((each) => each.id)).toEqual([madeId(first)]);
  });

  it("#3537: a plain routine kept in a chat that has a brief routine can't be made a brief", () => {
    const e = engine();
    e.clock.set(Date.UTC(2026, 11, 7, 9, 0));
    const plain = create(e, WEEKDAYS, { target: "one-task" });
    e.clock.set(Date.UTC(2026, 11, 7, 12, 30));
    expect(e.scheduler.tick()).toBe(1);
    const chat = checkIn(e.record, plain)!.taskId!;
    expect(make(e, { taskId: chat }).receipt.error).toBeNull();
    const toBrief = { checkInId: plain, ...BRIEF };
    expect(e.command("checkin.update", toBrief).receipt.error).toBe(
      "That chat already has a brief routine.",
    );
    expect(checkIn(e.record, plain)).toMatchObject({ taskId: chat });
    expect(checkIn(e.record, plain)).not.toHaveProperty("purpose");
    // Once that brief is deleted, it can.
    const brief = list(e.record).find((each) => each.id !== plain)!.id;
    expect(e.command("checkin.remove", { checkInId: brief }).receipt.error).toBeNull();
    expect(e.command("checkin.update", toBrief).receipt.error).toBeNull();
    expect(checkIn(e.record, plain)).toMatchObject({ purpose: "brief", taskId: chat });
  });

  it.each(["new-task", null])(
    "#3537: an edit to target %s that would move it off its chat is refused, and its next run still goes there",
    (target) => {
      const e = engine();
      e.clock.set(Date.UTC(2026, 11, 7, 9, 0));
      const chat = newTask(e);
      const id = madeId(make(e, { taskId: chat }));
      const edit = e.command("checkin.update", { checkInId: id, target });
      expect(edit.receipt.error).toBe("A routine's chat is chosen when it is made.");
      // With other fields too, nothing of the edit is kept.
      const more = { checkInId: id, name: "Brief", target };
      expect(e.command("checkin.update", more).receipt.error).toBe(
        "A routine's chat is chosen when it is made.",
      );
      expect(checkIn(e.record, id)).toMatchObject({
        target: "one-task",
        taskId: chat,
        name: "Morning brief",
      });
      expect(e.command("checkin.run", { checkInId: id }).receipt.error).toBeNull();
      expect(runs(e.record, id)[0]?.taskId).toBe(chat);
      // And the chat stays its own.
      expect(make(e, { taskId: chat }).receipt.error).toBe(
        "That chat already has a brief routine.",
      );
    },
  );

  it("#3537: an edit of its time, days or delivery, or one that names its target as it is, keeps its chat", () => {
    const e = engine();
    e.clock.set(Date.UTC(2026, 11, 7, 9, 0));
    const chat = newTask(e);
    const id = madeId(make(e, { taskId: chat }));
    const edits = [
      { schedule: { ...WEEKDAYS, expression: "0 8 * * 1-5" } },
      { schedule: { ...WEEKDAYS, expression: "0 8 * * 0,6" } },
      { deliver: { chat: true, phone: true } },
      { target: "one-task" },
    ];
    for (const edit of edits) {
      expect(e.command("checkin.update", { checkInId: id, ...edit }).receipt.error).toBeNull();
    }
    expect(checkIn(e.record, id)).toMatchObject({
      target: "one-task",
      taskId: chat,
      schedule: { expression: "0 8 * * 0,6" },
      deliver: { chat: true, phone: true },
    });
  });

  it("#3537: made a plain routine, it may then run in a new task each time, and the chat is free", () => {
    const e = engine();
    const chat = newTask(e);
    const id = madeId(make(e, { taskId: chat }));
    const plain = { checkInId: id, purpose: null, target: "new-task" };
    expect(e.command("checkin.update", plain).receipt.error).toBeNull();
    expect(checkIn(e.record, id)).toMatchObject({ target: "new-task" });
    expect(make(e, { taskId: chat }).receipt.error).toBeNull();
  });

  it("#3537: a routine that runs in a new task each time holds no chat; brought back to one as a brief beside another, it is refused", () => {
    const e = engine();
    e.clock.set(Date.UTC(2026, 11, 7, 9, 0));
    const plain = create(e, WEEKDAYS, { target: "one-task" });
    e.clock.set(Date.UTC(2026, 11, 7, 12, 30));
    expect(e.scheduler.tick()).toBe(1);
    const chat = checkIn(e.record, plain)!.taskId!;
    // Moved to a new task each time, still knowing its old chat.
    expect(
      e.command("checkin.update", { checkInId: plain, target: "new-task" }).receipt.error,
    ).toBeNull();
    // Made a brief there, it holds no chat: another brief may name it.
    const asBrief = { checkInId: plain, ...BRIEF, target: "new-task" };
    expect(e.command("checkin.update", asBrief).receipt.error).toBeNull();
    expect(make(e, { taskId: chat }).receipt.error).toBeNull();
    // Brought back to its old chat beside that one, it is refused.
    expect(
      e.command("checkin.update", { checkInId: plain, target: "one-task" }).receipt.error,
    ).toBe("That chat already has a brief routine.");
    expect(checkIn(e.record, plain)).toMatchObject({ target: "new-task" });
  });
});

it("#3606: the create and each edit return the change shown on the routine", () => {
  const e = engine();
  const checkInId = create(e, { kind: "every", ms: HOUR, anchor: T0 });
  expect(checkIn(e.record, checkInId)?.changeId).toBe(checkInId);
  const edit = e.command("checkin.update", { checkInId, ifChange: checkInId, name: "Later" });
  const [change] = edit.receipt.made;
  expect(change).toBeTruthy();
  expect(change).not.toBe(checkInId);
  expect(list(e.record)[0]).toMatchObject({ name: "Later", changeId: change });
  expect(e.command("checkin.remove", { checkInId, ifChange: change }).events).toHaveLength(1);
});

for (const kind of ["checkin.update", "checkin.remove"])
  it(`#3606: ${kind} refuses a superseded change even after the same name comes back`, () => {
    const e = engine();
    const checkInId = create(e, { kind: "every", ms: HOUR, anchor: T0 });
    e.command("checkin.update", { checkInId, name: "Later" });
    e.command("checkin.update", { checkInId, name: "Morning" });
    const before = checkIn(e.record, checkInId);
    const undo = e.command(kind, { checkInId, ifChange: checkInId, name: "Earlier" });
    expect(undo.receipt.error).toBe("the routine has changed since.");
    expect(undo.events).toEqual([]);
    expect(undo.receipt.made).toEqual([]);
    expect(checkIn(e.record, checkInId)).toEqual(before);
  });

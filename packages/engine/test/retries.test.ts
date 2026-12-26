// A turn stopped on a usage limit, tried again only because the person asked, against the engine's
// record alone: each command committed as the person, the runner or the worker commits it, so
// every order is exact. A retry is a new turn of the same message, kept apart from that message's
// own actions.
import { randomUUID } from "node:crypto";
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, onTestFinished } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import type { Effect, EngineRecord } from "../src/index.ts";
import { ScriptedAgent } from "@clawtrate/agents";
import { createTurnRunner, Live, subscriptionDeciders } from "../src/index.ts";
import { ATTEMPT_INTRO, HISTORY_CLOSE, HISTORY_OPEN } from "../src/turns/handoff.ts";
import { retryEffectHandlers } from "../src/turns/retry.ts";
import { BEFORE_RETRIES, recordPath, testRecord } from "./helpers.ts";
import { manualClock, owner, serve } from "./socket.ts";

const RESET = 50_000;

/** `options` add to the record's own, a restart's included. */
function retries(options: Parameters<typeof testRecord>[1] = {}) {
  const path = recordPath();
  let record: EngineRecord = testRecord(path, { newId: randomUUID, ...options });
  const raw = (sql: string, ...values: (string | number)[]) => {
    const db = new DatabaseSync(path);
    try {
      db.prepare(sql).run(...values);
    } finally {
      db.close();
    }
  };
  for (const id of ["ada", "bo"]) {
    raw(
      `INSERT INTO bots (id, name, picture_json, agent, permissions, created_at, status, subscription)
       VALUES (?, ?, 'null', 'codex', 'full', 0, 'ready', 'codex')`,
      id,
      id,
    );
  }
  let now = 1000;
  const commit = (kind: string, payload: Record<string, unknown>, at = ++now) =>
    record.commit({ id: randomUUID(), kind, payload, at });
  const ok = (kind: string, payload: Record<string, unknown>, at?: number) => {
    const result = commit(kind, payload, at);
    expect(result.receipt.status, `${kind}: ${result.receipt.error}`).toBe("accepted");
    return result;
  };
  const refusal = (kind: string, payload: Record<string, unknown>) =>
    commit(kind, payload).receipt.error;
  /** A turn begun on `subscription` for a message `send` made, which stops on a usage limit. */
  const stopOnLimit = (
    taskId: string,
    turnId: string,
    options: { subscription?: string; resetsAt?: number | null; partial?: string } = {},
  ) => {
    const { subscription = "codex", resetsAt = RESET } = options;
    ok("turn.begin", { turnId, subscriptionId: subscription });
    if (options.partial !== undefined) {
      ok("turn.message", { turnId, messageId: randomUUID(), text: options.partial, whole: true });
    }
    ok("turn.end", {
      turnId,
      status: "failed",
      failureKind: "usage-limit",
      failureMessage: "The usage limit was reached.",
      resetsAt,
    });
  };
  /** A task of Ada's whose person's message stopped on a usage limit. */
  const failed = (options: Parameters<typeof stopOnLimit>[2] & { botId?: string } = {}) => {
    const taskId = String(ok("task.create", { botId: options.botId ?? "ada" }).events[0]?.taskId);
    ok("message.send", { taskId, text: "Read the note" });
    const turn = record.snapshot(taskId).turns[0]!;
    stopOnLimit(taskId, turn.id, options);
    return { taskId, turnId: turn.id, messageId: turn.messageId };
  };
  const turnOf = (taskId: string, turnId: string) =>
    record.snapshot(taskId).turns.find((turn) => turn.id === turnId);
  const retryOf = (taskId: string, turnId: string) => turnOf(taskId, turnId)?.retry;
  const count = (sql: string) => {
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      return Number((db.prepare(sql).get() as { n: number }).n);
    } finally {
      db.close();
    }
  };
  const restart = () => {
    record.close();
    record = testRecord(path, { newId: randomUUID, ...options });
  };
  /** What the worker does when a scheduled retry's time comes: its report, committed. */
  const fire = async (turnId: string) => {
    const report = await retryEffectHandlers(record)["turn.retry"]!({
      payload: { turnId },
    } as unknown as Effect);
    return report === undefined ? undefined : ok(report.kind, report.payload);
  };
  onTestFinished(() => record.close());
  return {
    path,
    record: () => record,
    raw,
    commit,
    ok,
    refusal,
    failed,
    stopOnLimit,
    turnOf,
    retryOf,
    count,
    restart,
    fire,
  };
}

/** The message, its file and the text of the event that sent it, as the record keeps them. */
function original(e: ReturnType<typeof retries>, taskId: string, messageId: string) {
  return {
    message: e
      .record()
      .snapshot(taskId)
      .messages.find((each) => each.id === messageId)?.text,
    files: e.count(`SELECT count(*) AS n FROM files WHERE message_id = '${messageId}'`),
    sent: e.count(
      `SELECT count(*) AS n FROM events WHERE kind = 'message.sent'
         AND json_extract(payload_json, '$.text') = 'Read the note'`,
    ),
  };
}

describe("a retry the person asks for (B76)", () => {
  it("is scheduled only for the person's own message that stopped on a usage limit, with its subscription and a reset to come", () => {
    const e = retries();
    const f = e.failed();
    const scheduled = e.ok("turn.retry.schedule", { turnId: f.turnId });
    expect(scheduled.events.map((event) => event.kind)).toEqual(["turn.retry.scheduled"]);
    expect(e.retryOf(f.taskId, f.turnId)).toEqual({
      at: RESET,
      subscriptionId: "codex",
      state: "scheduled",
    });
    // Its time is held on the effect, and nothing else is queued.
    expect(e.count("SELECT count(*) AS n FROM effects WHERE kind = 'turn.retry'")).toBe(1);
    expect(e.count(`SELECT available_at AS n FROM effects WHERE kind = 'turn.retry'`)).toBe(RESET);

    // No reset time, one already past, another failure, no subscription kept.
    const noReset = e.failed({ resetsAt: null });
    expect(e.refusal("turn.retry.schedule", { turnId: noReset.turnId })).toBe(
      "That limit has no reset still to come.",
    );
    const past = e.failed({ resetsAt: 500 });
    expect(e.refusal("turn.retry.schedule", { turnId: past.turnId })).toBe(
      "That limit has no reset still to come.",
    );
    const other = e.failed();
    const taskId = String(e.ok("task.create", { botId: "ada" }).events[0]?.taskId);
    e.ok("message.send", { taskId, text: "Another" });
    const failedOtherwise = e.record().snapshot(taskId).turns[0]!.id;
    e.ok("turn.begin", { turnId: failedOtherwise, subscriptionId: "codex" });
    e.ok("turn.end", {
      turnId: failedOtherwise,
      status: "failed",
      failureKind: "other",
      failureMessage: "x",
    });
    expect(e.refusal("turn.retry.schedule", { turnId: failedOtherwise })).toBe(
      "That turn did not stop on a usage limit.",
    );
    // Not its task's latest any more: a later message ran.
    e.ok("message.send", { taskId: other.taskId, text: "Something else" });
    expect(e.refusal("turn.retry.schedule", { turnId: other.turnId })).toBe(
      "That turn is no longer its task's latest.",
    );
  });

  it("is never scheduled for another bot's message or a routine's", () => {
    const e = retries();
    const host = e.failed();
    const started = e.ok("task.start", {
      botId: "bo",
      text: "From Ada",
      startedBy: { botId: "ada", taskId: host.taskId },
    });
    const fromBot = String(started.events[0]?.taskId);
    const botTurn = e.record().snapshot(fromBot).turns[0]!.id;
    e.stopOnLimit(fromBot, botTurn);
    expect(e.refusal("turn.retry.schedule", { turnId: botTurn })).toBe(
      "Only your own message is tried again.",
    );

    const made = e.ok("checkin.create", {
      botId: "ada",
      name: "Morning",
      text: "Plan the day.",
      schedule: { kind: "once", at: RESET * 10 },
    });
    const checkInId = (made.events[0]?.payload.checkIn as { id: string }).id;
    const ran = e.ok("checkin.run", { checkInId });
    const routineTask = String(ran.events.find((event) => event.kind === "message.sent")?.taskId);
    const routineTurn = e.record().snapshot(routineTask).turns.at(-1)!.id;
    e.stopOnLimit(routineTask, routineTurn);
    expect(e.refusal("turn.retry.schedule", { turnId: routineTurn })).toBe(
      "Only your own message is tried again.",
    );
  });

  it("has one winner: a second press, from here or another client, changes nothing", () => {
    const e = retries();
    const f = e.failed();
    e.ok("turn.retry.schedule", { turnId: f.turnId });
    for (let press = 0; press < 2; press += 1) {
      expect(e.ok("turn.retry.schedule", { turnId: f.turnId }).events).toEqual([]);
    }
    expect(e.count("SELECT count(*) AS n FROM retries")).toBe(1);
    expect(e.count("SELECT count(*) AS n FROM effects WHERE kind = 'turn.retry'")).toBe(1);
  });

  it("at its time is queued once: a new turn of the same message, nothing more, and a second firing writes nothing", async () => {
    const e = retries();
    const f = e.failed({ partial: "Half an answer" });
    e.ok("turn.retry.schedule", { turnId: f.turnId });
    const queued = await e.fire(f.turnId);
    expect(queued?.events.map((event) => event.kind)).toEqual(["turn.retry.queued", "turn.queued"]);
    const retryTurnId = String(queued?.events[1]?.payload.turnId);
    expect(queued?.events[1]?.payload.messageId).toBe(f.messageId);
    expect(e.retryOf(f.taskId, f.turnId)).toEqual({
      at: RESET,
      subscriptionId: "codex",
      state: "queued",
      retryTurnId,
    });
    expect(e.turnOf(f.taskId, retryTurnId)).toMatchObject({ status: "queued", retryOf: f.turnId });
    // One person's message, the failed turn as it ended, and its earlier output kept.
    const snapshot = e.record().snapshot(f.taskId);
    expect(snapshot.messages.filter((message) => message.role === "person")).toHaveLength(1);
    expect(snapshot.messages.some((message) => message.text === "Half an answer")).toBe(true);
    expect(e.turnOf(f.taskId, f.turnId)).toMatchObject({
      status: "failed",
      failureKind: "usage-limit",
    });
    // The timer again, a restart, or the worker's report again: nothing more is written.
    const receipts = e.count("SELECT count(*) AS n FROM receipts");
    expect(await e.fire(f.turnId)).toBeUndefined();
    e.restart();
    expect(await e.fire(f.turnId)).toBeUndefined();
    expect(e.count("SELECT count(*) AS n FROM receipts")).toBe(receipts);
    expect(e.ok("turn.retry", { turnId: f.turnId }).events).toEqual([]);
    expect(e.record().snapshot(f.taskId).turns).toHaveLength(2);
  });

  it("outstanding over a restart, is queued once after it, when still eligible", async () => {
    const e = retries();
    const f = e.failed();
    e.ok("turn.retry.schedule", { turnId: f.turnId });
    e.restart();
    // The held effect is still there, waiting for its time.
    expect(
      e.count("SELECT count(*) AS n FROM effects WHERE kind = 'turn.retry' AND status = 'pending'"),
    ).toBe(1);
    const queued = await e.fire(f.turnId);
    expect(queued?.events.map((event) => event.kind)).toEqual(["turn.retry.queued", "turn.queued"]);
    e.restart();
    expect(await e.fire(f.turnId)).toBeUndefined();
    expect(e.retryOf(f.taskId, f.turnId)?.state).toBe("queued");
  });

  it("writes nothing and schedules nothing on reading the record, on an update, or at a reset nobody asked for", async () => {
    const e = retries();
    const f = e.failed();
    const before = e.count("SELECT count(*) AS n FROM receipts");
    e.record().snapshot(f.taskId);
    e.record().shell(RESET * 2);
    e.restart();
    e.record().snapshot(f.taskId);
    expect(e.count("SELECT count(*) AS n FROM receipts")).toBe(before);
    e.ok("task.rename", { taskId: f.taskId, title: "Renamed" });
    // Its reset comes and goes: nothing runs, nothing is scheduled.
    expect(await e.fire(f.turnId)).toBeUndefined();
    expect(e.ok("turn.retry", { turnId: f.turnId }, RESET + 1).events).toEqual([]);
    expect(e.count("SELECT count(*) AS n FROM retries")).toBe(0);
    expect(e.count("SELECT count(*) AS n FROM effects WHERE kind = 'turn.retry'")).toBe(0);
    expect(e.record().snapshot(f.taskId).turns).toHaveLength(1);
  });
});

describe("a retry kept apart from its message's own actions (B76)", () => {
  it("the lead's sequence: the message's cancel never reaches the retry, and Cancel retry keeps the message, its file and its sent event", async () => {
    const e = retries();
    const f = e.failed();
    e.raw(
      `INSERT INTO files (id, task_id, message_id, name, type, size, hash, created_at)
       VALUES ('note', ?, ?, 'note.txt', 'text/plain', 1, 'example', 1)`,
      f.taskId,
      f.messageId,
    );
    e.ok("turn.retry.schedule", { turnId: f.turnId });
    const retryTurnId = String((await e.fire(f.turnId))?.events[1]?.payload.turnId);
    const kept = original(e, f.taskId, f.messageId);
    expect(kept).toEqual({ message: "Read the note", files: 1, sent: 1 });
    // The message's own actions see its own failed turn, never the retry.
    expect(e.refusal("queued.cancel", { messageId: f.messageId })).toBe(
      "That message is not waiting.",
    );
    expect(e.refusal("queued.take-back", { messageId: f.messageId })).toBeTruthy();
    expect(e.refusal("queued.send-now", { messageId: f.messageId })).toBeTruthy();
    expect(e.turnOf(f.taskId, retryTurnId)?.status).toBe("queued");
    // Cancel retry, by its exact attempt: only the retry's own turn goes.
    e.ok("turn.retry.cancel", { turnId: f.turnId, retryTurnId });
    expect(e.turnOf(f.taskId, retryTurnId)).toBeUndefined();
    expect(e.retryOf(f.taskId, f.turnId)).toMatchObject({ state: "cancelled", why: "cancelled" });
    expect(original(e, f.taskId, f.messageId)).toEqual(kept);
    expect(e.turnOf(f.taskId, f.turnId)?.status).toBe("failed");
  });

  it("a Stop of the queued retry's turn cancels only the retry", async () => {
    const e = retries();
    const f = e.failed();
    e.ok("turn.retry.schedule", { turnId: f.turnId });
    const retryTurnId = String((await e.fire(f.turnId))?.events[1]?.payload.turnId);
    e.ok("turn.stop", { turnId: retryTurnId });
    expect(e.retryOf(f.taskId, f.turnId)).toMatchObject({ state: "cancelled", why: "stop" });
    expect(original(e, f.taskId, f.messageId).message).toBe("Read the note");
  });

  it("a cancel for an attempt no longer the one pending changes nothing, and one begun refuses", async () => {
    const e = retries();
    const f = e.failed();
    e.ok("turn.retry.schedule", { turnId: f.turnId });
    const retryTurnId = String((await e.fire(f.turnId))?.events[1]?.payload.turnId);
    // A cancel sent while it was scheduled, arriving after it was queued: nothing.
    expect(e.ok("turn.retry.cancel", { turnId: f.turnId }).events).toEqual([]);
    expect(e.turnOf(f.taskId, retryTurnId)?.status).toBe("queued");
    e.ok("turn.begin", { turnId: retryTurnId, subscriptionId: "codex" });
    expect(e.refusal("turn.retry.cancel", { turnId: f.turnId, retryTurnId })).toBe(
      "That retry has started. Stop it instead.",
    );
    // A new message no longer cancels it either: it runs as any turn does.
    e.ok("message.send", { taskId: f.taskId, text: "Next" });
    expect(e.turnOf(f.taskId, retryTurnId)?.status).toBe("running");
  });

  it("the ordinary queue still works as before for a message that is not a retry", () => {
    const e = retries();
    const taskId = String(e.ok("task.create", { botId: "ada" }).events[0]?.taskId);
    e.ok("message.send", { taskId, text: "First" });
    e.ok("turn.begin", {
      turnId: e.record().snapshot(taskId).turns[0]!.id,
      subscriptionId: "codex",
    });
    for (const [kind, text] of [
      ["queued.cancel", "Cancelled"],
      ["queued.take-back", "Taken back"],
    ] as const) {
      e.ok("message.send", { taskId, text });
      const message = e
        .record()
        .snapshot(taskId)
        .messages.find((each) => each.text === text)!;
      e.ok(kind, { messageId: message.id });
      expect(
        e
          .record()
          .snapshot(taskId)
          .messages.some((each) => each.text === text),
      ).toBe(false);
    }
  });
});

describe("what cancels a retry not run (B76)", () => {
  it("a new message in its task, a Stop of the failed turn, its bot moved", () => {
    const e = retries();
    const byMessage = e.failed();
    e.ok("turn.retry.schedule", { turnId: byMessage.turnId });
    e.ok("message.send", { taskId: byMessage.taskId, text: "Never mind" });
    expect(e.retryOf(byMessage.taskId, byMessage.turnId)).toMatchObject({
      state: "cancelled",
      why: "message",
    });

    const byStop = e.failed();
    e.ok("turn.retry.schedule", { turnId: byStop.turnId });
    e.ok("turn.stop", { turnId: byStop.turnId });
    expect(e.retryOf(byStop.taskId, byStop.turnId)).toMatchObject({
      state: "cancelled",
      why: "stop",
    });

    const home = join(tempDir("retry-work-"), "work");
    mkdirSync(home);
    const work = String(
      e.ok("subscription.add", { agent: "codex", name: "Work", home }).receipt.made[0],
    );
    const byMove = e.failed();
    e.ok("turn.retry.schedule", { turnId: byMove.turnId });
    e.ok("bot.update", { botId: "ada", subscription: work });
    expect(e.retryOf(byMove.taskId, byMove.turnId)).toMatchObject({
      state: "cancelled",
      why: "moved",
    });
  });

  it("#2531: of a turn on a machine, at its time once the bot works elsewhere: cancelled, nothing runs at home", async () => {
    const e = retries();
    const f = e.failed();
    e.raw("UPDATE turns SET works_on = 'machine-1' WHERE id = ?", f.turnId);
    e.ok("turn.retry.schedule", { turnId: f.turnId });
    // Its machine was removed meanwhile: the bot works at home, on a subscription of the same id.
    expect(await e.fire(f.turnId)).toBeDefined();
    expect(e.retryOf(f.taskId, f.turnId)).toMatchObject({ state: "cancelled", why: "moved" });
    expect(e.record().snapshot(f.taskId).turns).toHaveLength(1);
  });

  it("its task deleted or its bot purged: nothing is left to run, a timer or a restart included", async () => {
    const e = retries();
    const byTask = e.failed();
    e.ok("turn.retry.schedule", { turnId: byTask.turnId });
    e.ok("task.delete", { taskId: byTask.taskId });
    const byBot = e.failed({ botId: "bo" });
    e.ok("turn.retry.schedule", { turnId: byBot.turnId });
    e.raw("UPDATE bots SET status = 'removed' WHERE id = 'bo'");
    e.ok("bot.settle", { botId: "bo", work: "purge", ok: true });
    expect(e.count("SELECT count(*) AS n FROM retries")).toBe(0);
    e.restart();
    expect(await e.fire(byTask.turnId)).toBeUndefined();
    expect(await e.fire(byBot.turnId)).toBeUndefined();
  });

  it("deleting the original message cancels its retry in the same commit; a refused delete changes nothing", async () => {
    const e = retries();
    const f = e.failed();
    e.ok("turn.retry.schedule", { turnId: f.turnId });
    const deleted = e.ok("message.delete", { messageId: f.messageId });
    expect(deleted.events.map((event) => event.kind)).toEqual([
      "turn.retry.cancelled",
      "turn.cancelled",
    ]);
    expect(e.retryOf(f.taskId, f.turnId)).toBeUndefined();
    expect(e.count("SELECT count(*) AS n FROM retries WHERE state = 'cancelled'")).toBe(1);
    // Its time comes, or the engine restarts: nothing runs a removed message.
    expect(await e.fire(f.turnId)).toBeUndefined();
    e.restart();
    expect(await e.fire(f.turnId)).toBeUndefined();
    expect(e.record().snapshot(f.taskId).turns).toEqual([]);

    // A message its program was given can't be deleted: the retry stays as it was.
    const handed = e.failed();
    e.raw("UPDATE messages SET handed_at = 1 WHERE id = ?", handed.messageId);
    e.ok("turn.retry.schedule", { turnId: handed.turnId });
    expect(e.refusal("message.delete", { messageId: handed.messageId })).toBe(
      "The bot has already read this message.",
    );
    expect(e.retryOf(handed.taskId, handed.turnId)?.state).toBe("scheduled");
  });
});

describe("archiving a task never lets its waiting work run later (#4311)", () => {
  it.each([
    ["", false],
    [", the engine restarting in between", true],
  ])(
    "#4311: a retry waiting for the reset is cancelled by the archive, and a restore before the reset runs nothing%s",
    async (_, restarts) => {
      const e = retries();
      const f = e.failed();
      e.ok("turn.retry.schedule", { turnId: f.turnId });
      const archived = e.ok("task.archive", { taskId: f.taskId });
      expect(archived.events.map((event) => event.kind)).toEqual([
        "turn.retry.cancelled",
        "task.archived",
      ]);
      expect(e.retryOf(f.taskId, f.turnId)).toMatchObject({ state: "cancelled", why: "stop" });
      if (restarts) e.restart();
      e.ok("task.restore", { taskId: f.taskId });
      // The reset comes: its timer, or the engine's own report, writes nothing.
      expect(await e.fire(f.turnId)).toBeUndefined();
      expect(e.ok("turn.retry", { turnId: f.turnId }).events).toEqual([]);
      expect(
        e
          .record()
          .snapshot(f.taskId)
          .turns.map((turn) => turn.status),
      ).toEqual(["failed"]);
      expect(original(e, f.taskId, f.messageId).message).toBe("Read the note");
    },
  );

  it("#4311: a retry already queued is cancelled once, with its turn, and its message stays", async () => {
    const e = retries();
    const f = e.failed();
    e.ok("turn.retry.schedule", { turnId: f.turnId });
    const retryTurnId = String((await e.fire(f.turnId))?.events[1]?.payload.turnId);
    // A queued turn is work under way: the archive asks to stop it.
    const archived = e.ok("task.archive", { taskId: f.taskId, stop: true });
    expect(archived.events.map((event) => event.kind)).toEqual([
      "turn.retry.cancelled",
      "task.archived",
    ]);
    expect(e.turnOf(f.taskId, retryTurnId)).toBeUndefined();
    expect(e.retryOf(f.taskId, f.turnId)).toMatchObject({ state: "cancelled", why: "stop" });
    e.ok("task.restore", { taskId: f.taskId });
    expect(
      e
        .record()
        .snapshot(f.taskId)
        .turns.map((turn) => turn.status),
    ).toEqual(["failed"]);
    expect(original(e, f.taskId, f.messageId).message).toBe("Read the note");
  });

  it("#4311: deleting a task with a retry waiting for the reset leaves nothing to run, a restart included", async () => {
    const e = retries();
    const f = e.failed();
    e.ok("turn.retry.schedule", { turnId: f.turnId });
    e.ok("task.delete", { taskId: f.taskId });
    expect(e.count("SELECT count(*) AS n FROM retries")).toBe(0);
    expect(await e.fire(f.turnId)).toBeUndefined();
    e.restart();
    expect(await e.fire(f.turnId)).toBeUndefined();
    expect(e.count("SELECT count(*) AS n FROM turns")).toBe(0);
  });
});

describe("a retry checked again when its time comes (B76)", () => {
  /** Ada on a named subscription, with a retry asked for. */
  const onWork = () => {
    const e = retries();
    const home = join(tempDir("retry-work-"), "work");
    mkdirSync(home);
    const work = String(
      e.ok("subscription.add", { agent: "codex", name: "Work", home }).receipt.made[0],
    );
    e.ok("bot.update", { botId: "ada", subscription: work });
    const f = e.failed({ subscription: work });
    e.ok("turn.retry.schedule", { turnId: f.turnId });
    return { e, work, f };
  };

  it("on a subscription whose folder has moved since: cancelled when that is found, nothing runs", async () => {
    const { e, work, f } = onWork();
    const detected = e.ok("subscription.home", { subscriptionId: work, changed: true });
    expect(detected.events.map((event) => event.kind)).toEqual([
      "turn.retry.cancelled",
      "subscription.home.changed",
    ]);
    expect(
      e.refusal("turn.retry.schedule", { turnId: e.failed({ subscription: work }).turnId }),
    ).toBe("That subscription's folder has moved or changed.");
    // Its time then writes nothing.
    expect(await e.fire(f.turnId)).toBeUndefined();
    expect(e.retryOf(f.taskId, f.turnId)).toMatchObject({
      state: "cancelled",
      why: "folder",
    });
  });

  it("on a subscription with another folder no check has found: cancelled at its time", async () => {
    const { e, work, f } = onWork();
    // Another folder recorded for it with no check or confirm to cancel the retry: only the check
    // at its time catches it.
    e.raw("UPDATE subscriptions SET home_identity = 'another' WHERE id = ?", work);
    const fired = await e.fire(f.turnId);
    expect(fired?.events.map((event) => event.kind)).toEqual(["turn.retry.cancelled"]);
    expect(e.retryOf(f.taskId, f.turnId)).toMatchObject({
      state: "cancelled",
      why: "folder",
    });
  });

  it("#5918: a switch removes only a retry's own unstarted turn and a late begin cannot revive it", async () => {
    for (const started of [false, true]) {
      const e = retries();
      const f = e.failed();
      e.ok("turn.retry.schedule", { turnId: f.turnId });
      const retry = String((await e.fire(f.turnId))?.events[1]?.payload.turnId);
      const taskId = String(e.ok("task.create", { botId: "ada" }).events[0]?.taskId);
      e.ok("message.send", { taskId, text: "Make a map" });
      if (started) e.ok("turn.begin", { turnId: retry, subscriptionId: "codex" });
      e.ok("bot.update", { botId: "ada", agent: "claude" });
      if (started) {
        expect(e.turnOf(f.taskId, retry)).toMatchObject({
          status: "running",
          subscriptionId: "codex",
        });
      } else {
        expect(e.retryOf(f.taskId, f.turnId)).toMatchObject({ state: "cancelled", why: "moved" });
        expect(e.ok("turn.begin", { turnId: retry, subscriptionId: "claude" }).events).toEqual([]);
        expect(e.turnOf(f.taskId, retry)).toBeUndefined();
      }
      expect(e.record().snapshot(taskId).turns).toMatchObject([{ status: "queued" }]);
      expect(e.record().snapshot(f.taskId).messages).toHaveLength(1);
    }
  });

  it("queued, and its bot moved before it began: cancelled at its start, never run on the other", async () => {
    const e = retries();
    const f = e.failed();
    e.ok("turn.retry.schedule", { turnId: f.turnId });
    const retryTurnId = String((await e.fire(f.turnId))?.events[1]?.payload.turnId);
    // The runner begins it on what the bot runs on now.
    const begun = e.ok("turn.begin", { turnId: retryTurnId, subscriptionId: "another" });
    expect(begun.events.map((event) => event.kind)).toEqual(["turn.retry.cancelled"]);
    expect(e.turnOf(f.taskId, retryTurnId)).toBeUndefined();
    expect(e.retryOf(f.taskId, f.turnId)).toMatchObject({ state: "cancelled", why: "moved" });
  });
});

describe("move to another subscription and try again (B76)", () => {
  it("moves the bot to the one shown and queues the retry there, in one commit, once; the timer then writes nothing", async () => {
    const e = retries();
    const home = join(tempDir("retry-work-"), "work");
    mkdirSync(home);
    const work = String(
      e.ok("subscription.add", { agent: "codex", name: "Work", home }).receipt.made[0],
    );
    const f = e.failed();
    e.ok("turn.retry.schedule", { turnId: f.turnId });
    const moved = e.ok("turn.retry.move", { turnId: f.turnId, subscriptionId: work });
    expect(moved.events.map((event) => event.kind)).toEqual([
      "bot.subscribed",
      "turn.retry.moved",
      "turn.retry.queued",
      "turn.queued",
    ]);
    expect(
      e
        .record()
        .shell(2000)
        .bots.find((bot) => bot.id === "ada")?.subscription,
    ).toBe(work);
    const retry = e.retryOf(f.taskId, f.turnId);
    expect(retry).toMatchObject({ state: "queued", subscriptionId: work });
    // A second press, from another client, and the timer: nothing more.
    expect(e.refusal("turn.retry.move", { turnId: f.turnId, subscriptionId: "codex" })).toBe(
      "That turn was tried again already.",
    );
    expect(await e.fire(f.turnId)).toBeUndefined();
    // It begins on the one it moved to.
    expect(
      e.ok("turn.begin", { turnId: retry!.retryTurnId, subscriptionId: work }).events[0]?.kind,
    ).toBe("turn.began");
  });

  it("for a turn with no schedule too, and never onto the one it is on, or another agent's", () => {
    const e = retries();
    const home = join(tempDir("retry-work-"), "work");
    mkdirSync(home);
    const work = String(
      e.ok("subscription.add", { agent: "codex", name: "Work", home }).receipt.made[0],
    );
    const f = e.failed();
    expect(e.refusal("turn.retry.move", { turnId: f.turnId, subscriptionId: "codex" })).toBe(
      "Its bot is on that subscription already.",
    );
    expect(e.refusal("turn.retry.move", { turnId: f.turnId, subscriptionId: "claude" })).toBe(
      "That subscription can't run this bot.",
    );
    e.ok("turn.retry.move", { turnId: f.turnId, subscriptionId: work });
    expect(e.retryOf(f.taskId, f.turnId)).toMatchObject({ state: "queued", subscriptionId: work });
  });
});

describe("whether the engine goes on when Clawtrate is closed (B76)", () => {
  for (const runsOnItsOwn of [true, false, undefined]) {
    it(`the shell says ${runsOnItsOwn === true ? "so" : "not"} when the engine was ${runsOnItsOwn === undefined ? "told nothing" : runsOnItsOwn ? "started by its own service" : "started otherwise"}`, async () => {
      const record = testRecord(recordPath());
      const server = await serve(record, runsOnItsOwn === undefined ? {} : { runsOnItsOwn });
      const me = await owner(server.port);
      me.send({ t: "follow", stream: "shell" });
      const shell = (await me.next()) as { t: string; runsOnItsOwn?: boolean };
      expect(shell.t).toBe("shell");
      // Only certain when its own service started it; anything else says the weaker thing.
      expect(shell.runsOnItsOwn).toBe(runsOnItsOwn === true);
    });
  }
});

describe("migration 39", () => {
  it("adds the retries' table, empty: no turn that stopped before is ever tried again", () => {
    const e = retries();
    const f = e.failed();
    e.record().close();
    // The record as migration 38 left it: its work items' times kept, no retries or turn folders.
    for (const step of BEFORE_RETRIES.split(";").filter((each) => each.trim() !== "")) e.raw(step);
    e.raw("UPDATE meta SET value = '38' WHERE key = 'schema_version'");
    e.restart();
    expect(e.count("SELECT count(*) AS n FROM retries")).toBe(0);
    expect(e.count("SELECT count(*) AS n FROM turn_homes")).toBe(0);
    expect(
      e.count("SELECT count(*) AS n FROM pragma_table_info('items') WHERE name = 'started_at'"),
    ).toBe(1);
    expect(e.retryOf(f.taskId, f.turnId)).toBeUndefined();
    expect(() =>
      e.raw(
        `INSERT INTO retries (turn_id, task_id, message_id, subscription_id, at, state)
         VALUES ('t', 'k', 'm', 'codex', 1, 'started')`,
      ),
    ).toThrow();
  });
});

describe("the runner and a retry whose folder is no longer its own (B76)", () => {
  for (const when of ["at its begin", "once its session is open"]) {
    it(`gives the agent nothing, ${when}, and never marks it handed`, async () => {
      const e = retries();
      const folder = tempDir("retry-home-");
      const home = join(folder, "Work");
      mkdirSync(home);
      const work = String(
        e.ok("subscription.add", { agent: "codex", name: "Work", home }).receipt.made[0],
      );
      e.ok("bot.update", { botId: "ada", subscription: work });
      const f = e.failed({ subscription: work });
      e.ok("turn.retry.schedule", { turnId: f.turnId });
      const retryTurnId = String((await e.fire(f.turnId))?.events[1]?.payload.turnId);
      // Another folder recorded for it with no confirm to cancel the retry: only the checks catch it.
      const change = () =>
        e.raw("UPDATE subscriptions SET home_identity = 'another' WHERE id = ?", work);
      if (when === "at its begin") change();
      const agent = new ScriptedAgent({ turns: [[{ type: "say", pieces: ["OK"] }]] });
      const open = agent.openSession.bind(agent);
      agent.openSession = async (input) => {
        const session = await open(input);
        if (when !== "at its begin") change();
        return session;
      };
      const clock = manualClock();
      clock.advance(RESET + 50);
      const runner = createTurnRunner({
        record: e.record(),
        clock,
        live: new Live(),
        agents: new Map([["codex", agent]]),
        resolveBot: async () => ({
          agent: "codex",
          folder,
          home,
          subscription: work,
          instructions: "Be brief.",
        }),
      });
      try {
        await runner.handlers["turn.start"]!({
          payload: { turnId: retryTurnId },
          taskId: f.taskId,
        } as unknown as Effect);
        expect(agent.started).toHaveLength(0);
        expect(agent.opened).toHaveLength(when === "at its begin" ? 0 : 1);
        const turns = e.record().snapshot(f.taskId).turns;
        expect(turns.every((turn) => !turn.handed)).toBe(true);
        if (when === "at its begin") {
          expect(e.retryOf(f.taskId, f.turnId)).toMatchObject({
            state: "cancelled",
            why: "folder",
          });
        } else {
          expect(turns.find((turn) => turn.id === retryTurnId)).toMatchObject({
            status: "failed",
            failureKind: "home-changed",
          });
        }
      } finally {
        await runner.close();
      }
    });
  }
});

describe("the runner and a retry whose bot was moved with nothing cancelling it (B76)", () => {
  it("is cancelled at its begin, and the runner opens no session and gives no prompt", async () => {
    const e = retries();
    const home = join(tempDir("retry-home-"), "Work");
    mkdirSync(home);
    const work = String(
      e.ok("subscription.add", { agent: "codex", name: "Work", home }).receipt.made[0],
    );
    e.ok("bot.update", { botId: "ada", subscription: work });
    const f = e.failed({ subscription: work });
    e.ok("turn.retry.schedule", { turnId: f.turnId });
    const retryTurnId = String((await e.fire(f.turnId))?.events[1]?.payload.turnId);
    const agent = new ScriptedAgent({ turns: [[{ type: "say", pieces: ["OK"] }]] });
    const clock = manualClock();
    clock.advance(RESET + 50);
    // The bot is found on its default now, as if moved with nothing to cancel the retry.
    const runner = createTurnRunner({
      record: e.record(),
      clock,
      live: new Live(),
      agents: new Map([["codex", agent]]),
      resolveBot: async () => ({
        agent: "codex",
        folder: tempDir("retry-bot-"),
        subscription: "codex",
        instructions: "Be brief.",
      }),
    });
    try {
      await runner.handlers["turn.start"]!({
        payload: { turnId: retryTurnId },
        taskId: f.taskId,
      } as unknown as Effect);
      expect([agent.opened.length, agent.started.length]).toEqual([0, 0]);
      expect(e.retryOf(f.taskId, f.turnId)).toMatchObject({ state: "cancelled", why: "moved" });
    } finally {
      await runner.close();
    }
  });
});

describe("a client and the retry commands (B76)", () => {
  it("can't send turn.retry.schedule or turn.retry.move yet: refused, nothing written", async () => {
    const record = testRecord(recordPath());
    const server = await serve(record);
    const me = await owner(server.port);
    const before = record.eventsAfter(0).length;
    for (const kind of ["turn.retry.schedule", "turn.retry.move"]) {
      me.send({
        t: "command",
        id: `client-${kind}`,
        kind,
        payload: { turnId: "t", subscriptionId: "s" },
      });
      expect(await me.next()).toMatchObject({ t: "result", ok: false, reason: "unknown command" });
    }
    expect(record.eventsAfter(0)).toHaveLength(before);
  });
});

/** What the record keeps of a subscription's folder now. */
function identityOf(path: string, subscriptionId: string): string {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const row = db
      .prepare("SELECT home_identity FROM subscriptions WHERE id = ?")
      .get(subscriptionId);
    return String(row?.home_identity);
  } finally {
    db.close();
  }
}

describe("a retry and its folder's first failed check (B76)", () => {
  /** Ada on Work, Bo on Home, each with a turn that stopped on a usage limit and a retry asked for. */
  function twoFolders(stage: "scheduled" | "queued", options?: Parameters<typeof retries>[0]) {
    const e = retries(options);
    const named = (name: string) => {
      const home = join(tempDir("retry-folder-"), name);
      mkdirSync(home);
      const id = String(e.ok("subscription.add", { agent: "codex", name, home }).receipt.made[0]);
      return { id, home };
    };
    const work = named("Work");
    const other = named("Home");
    e.ok("bot.update", { botId: "ada", subscription: work.id });
    e.ok("bot.update", { botId: "bo", subscription: other.id });
    const f = e.failed({ subscription: work.id });
    const g = e.failed({ subscription: other.id, botId: "bo" });
    for (const turn of [f, g]) {
      e.ok("turn.retry.schedule", { turnId: turn.turnId });
      if (stage === "queued") e.ok("turn.retry", { turnId: turn.turnId }, RESET);
    }
    return { e, f, g, work, other };
  }
  const queuedTurns = (e: ReturnType<typeof retries>, taskId: string) =>
    e
      .record()
      .snapshot(taskId)
      .turns.filter((turn) => turn.status === "queued");

  for (const stage of ["scheduled", "queued"] as const) {
    it(`cancels a ${stage} retry in that check's own commit, and nothing brings it back`, async () => {
      const { e, f, g, work } = twoFolders(stage);
      const kept = identityOf(e.path, work.id);
      expect(queuedTurns(e, f.taskId)).toHaveLength(stage === "queued" ? 1 : 0);

      // Another folder put in its place is found: the retry asked for in A ends with that commit.
      renameSync(work.home, `${work.home}-A`);
      mkdirSync(work.home);
      const checked = e.ok("subscription.home", { subscriptionId: work.id, changed: true });
      expect(checked.events.map((event) => event.kind)).toEqual([
        "turn.retry.cancelled",
        "subscription.home.changed",
      ]);
      expect(e.retryOf(f.taskId, f.turnId)).toMatchObject({ state: "cancelled", why: "folder" });
      expect(queuedTurns(e, f.taskId)).toEqual([]);

      // Not after a restart, A put back and found again, a confirm, or its time.
      e.restart();
      renameSync(work.home, `${work.home}-B`);
      renameSync(`${work.home}-A`, work.home);
      expect(e.retryOf(f.taskId, f.turnId)).toMatchObject({ state: "cancelled", why: "folder" });
      e.ok("subscription.home", { subscriptionId: work.id, identity: kept });
      expect(e.retryOf(f.taskId, f.turnId)).toMatchObject({ state: "cancelled", why: "folder" });
      e.ok("subscription.home.confirm", { subscriptionId: work.id });
      expect(e.retryOf(f.taskId, f.turnId)).toMatchObject({ state: "cancelled", why: "folder" });
      expect(await e.fire(f.turnId)).toBeUndefined();
      // Nothing of Ada's is left to give the agent.
      expect(queuedTurns(e, f.taskId)).toEqual([]);

      // Bo's retry, on another subscription, is as it was.
      expect(e.retryOf(g.taskId, g.turnId)?.state).toBe(stage);
      expect(queuedTurns(e, g.taskId)).toHaveLength(stage === "queued" ? 1 : 0);
    });
  }

  it("is kept by a confirm of the folder it was asked for in, unchanged", () => {
    const { e, f, work } = twoFolders("scheduled");
    const confirmed = e.ok("subscription.home.confirm", { subscriptionId: work.id });
    expect(confirmed.events.map((event) => event.kind)).toEqual(["subscription.home.confirmed"]);
    expect(e.retryOf(f.taskId, f.turnId)?.state).toBe("scheduled");
  });

  for (const stage of ["scheduled", "queued"] as const) {
    it(`is kept ${stage} by a confirm of that same folder after a file is written in it, a restart included`, async () => {
      // Its folders' birth times their own, as on a Mac or on Linux with statx.
      const deciders = subscriptionDeciders({ birthTimesOwn: true });
      const { e, f, g, work } = twoFolders(stage, { deciders });
      const kept = identityOf(e.path, work.id);
      writeFileSync(join(work.home, "auth.json"), "sample");
      e.restart();
      const confirmed = e.ok("subscription.home.confirm", { subscriptionId: work.id });
      expect(confirmed.events.map((event) => event.kind)).toEqual(["subscription.home.confirmed"]);
      expect(identityOf(e.path, work.id)).toBe(kept);
      expect(e.retryOf(f.taskId, f.turnId)?.state).toBe(stage);
      expect(queuedTurns(e, f.taskId)).toHaveLength(stage === "queued" ? 1 : 0);
      expect(e.retryOf(g.taskId, g.turnId)?.state).toBe(stage);
    });
  }
});

describe("the folder a turn began in, kept only while the turn is (B76)", () => {
  const ends = [
    "its task deleted",
    "its bot purged",
    "its message deleted",
    "its message deleted after two attempts",
    "its message deleted after two attempts and a retry asked for",
  ] as const;
  for (const end of ends) {
    it(`goes when the turn goes: ${end}; another bot's turns, a running one too, keep theirs`, async () => {
      const e = retries();
      const home = join(tempDir("retry-kept-"), "Work");
      mkdirSync(home);
      const work = String(
        e.ok("subscription.add", { agent: "codex", name: "Work", home }).receipt.made[0],
      );
      for (const botId of ["ada", "bo"]) e.ok("bot.update", { botId, subscription: work });
      const f = e.failed({ subscription: work });
      // Bo's: one stopped on a limit, one still running.
      const stopped = e.failed({ subscription: work, botId: "bo" });
      const task = String(e.ok("task.create", { botId: "bo" }).events[0]?.taskId);
      e.ok("message.send", { taskId: task, text: "Keep going" });
      const running = e.record().snapshot(task).turns[0]!.id;
      e.ok("turn.begin", { turnId: running, subscriptionId: work });

      if (end.includes("two attempts")) {
        e.ok("turn.retry.schedule", { turnId: f.turnId });
        const attempt = String((await e.fire(f.turnId))?.events[1]?.payload.turnId);
        e.stopOnLimit(f.taskId, attempt, { subscription: work, resetsAt: RESET + 5000 });
        if (end.endsWith("asked for")) e.ok("turn.retry.schedule", { turnId: attempt });
      }
      const folders = () => e.count("SELECT count(*) AS n FROM turn_homes");
      const left = () =>
        e.count("SELECT count(*) AS n FROM turn_homes WHERE turn_id NOT IN (SELECT id FROM turns)");
      const bos = () =>
        e.count(
          `SELECT count(*) AS n FROM turn_homes WHERE turn_id IN ('${stopped.turnId}', '${running}')`,
        );
      expect(folders()).toBe(end.includes("two attempts") ? 4 : 3);

      if (end === "its task deleted") e.ok("task.delete", { taskId: f.taskId });
      else if (end === "its bot purged") {
        e.raw("UPDATE bots SET status = 'removed' WHERE id = 'ada'");
        e.ok("bot.settle", { botId: "ada", work: "purge", ok: true });
      } else e.ok("message.delete", { messageId: f.messageId });
      expect(left()).toBe(0);
      e.restart();
      expect(left()).toBe(0);
      if (end.startsWith("its message")) {
        e.ok("task.delete", { taskId: f.taskId });
        expect(left()).toBe(0);
      }
      expect(folders()).toBe(2);
      expect(bos()).toBe(2);
    });
  }
});

describe("a retry whose conversation is too long for its agent", () => {
  it("#4332: goes on once in a new conversation, handed what was said, and its first attempt keeps its card", async () => {
    const e = retries();
    const taskId = String(e.ok("task.create", { botId: "ada" }).events[0]?.taskId);
    // A turn that finished in the conversation the task goes on with.
    e.ok("message.send", { taskId, text: "Remember the launch is on Friday" });
    const first = e.record().snapshot(taskId).turns[0]!.id;
    e.ok("turn.begin", { turnId: first, subscriptionId: "codex" });
    e.ok("turn.hand", { turnId: first, told: [] });
    e.ok("turn.session", {
      taskId,
      agentSessionId: "conversation-full",
      subscriptionId: "codex",
      home: null,
    });
    e.ok("turn.message", { turnId: first, messageId: randomUUID(), text: "Noted.", whole: true });
    e.ok("turn.end", { turnId: first, status: "finished" });
    e.ok("message.send", { taskId, text: "Read the note" });
    const limited = e.record().snapshot(taskId).turns.at(-1)!.id;
    e.stopOnLimit(taskId, limited);
    e.ok("turn.retry.schedule", { turnId: limited });
    const retryTurnId = String((await e.fire(limited))?.events[1]?.payload.turnId);

    const capabilities = { canResumeAfterRestart: true };
    const full = new ScriptedAgent({
      turns: [[{ type: "end", outcome: "failed", failure: { kind: "other", tooLong: true } }]],
      capabilities,
    });
    const fresh = new ScriptedAgent({
      turns: [[{ type: "say", pieces: ["Read."] }]],
      sessionId: "conversation-new",
      capabilities,
    });
    const clock = manualClock();
    clock.advance(RESET + 50);
    const folder = tempDir("retry-bot-");
    const runner = createTurnRunner({
      record: e.record(),
      clock,
      live: new Live(),
      agents: new Map([
        [
          "codex",
          {
            kind: full.kind,
            capabilities: () => full.capabilities(),
            openSession: (input) => (full.opened.length === 0 ? full : fresh).openSession(input),
          },
        ],
      ]),
      resolveBot: async () => ({
        agent: "codex",
        folder,
        subscription: "codex",
        instructions: "Be brief.",
      }),
    });
    try {
      await runner.handlers["turn.start"]!({
        payload: { turnId: retryTurnId },
        taskId,
      } as unknown as Effect);
      expect(full.opened.map((each) => each.resumeSessionId)).toEqual(["conversation-full"]);
      expect(fresh.opened).toHaveLength(1);
      expect(fresh.opened[0]).not.toHaveProperty("resumeSessionId");
      expect(fresh.prompts[0]).toContain("Remember the launch is on Friday");
      expect(fresh.prompts[0]?.endsWith("Read the note")).toBe(true);
      expect(e.turnOf(taskId, retryTurnId)).toMatchObject({ status: "finished" });
      expect(e.turnOf(taskId, limited)).toMatchObject({
        status: "failed",
        failureKind: "usage-limit",
      });
    } finally {
      await runner.close();
    }
  });
});

describe("a retry in a new conversation", () => {
  it("#4390: is given what its first attempt said and was sent, marked as an earlier attempt, and each once", async () => {
    const e = retries();
    const taskId = String(e.ok("task.create", { botId: "ada" }).events[0]?.taskId);
    const say = (turnId: string, text: string) =>
      e.ok("turn.message", { turnId, messageId: randomUUID(), text, whole: true });
    e.ok("message.send", { taskId, text: "The launch is on Friday" });
    const before = e.record().snapshot(taskId).turns[0]!.id;
    e.ok("turn.begin", { turnId: before, subscriptionId: "codex" });
    e.ok("turn.hand", { turnId: before, told: [] });
    say(before, "Noted.");
    e.ok("turn.end", { turnId: before, status: "finished" });

    // The first attempt: half done, sent something on the way, given a reply that came back late.
    e.ok("message.send", { taskId, text: "Read the note" });
    const first = e.record().snapshot(taskId).turns.at(-1)!;
    e.ok("turn.begin", { turnId: first.id, subscriptionId: "codex", canSteer: true });
    e.ok("turn.hand", { turnId: first.id, told: [] });
    say(first.id, "Page one is read.");
    const sent = e.ok("message.send", { taskId, text: "Skip page two" });
    e.ok("message.hand", { messageId: String(sent.events[0]!.payload.messageId) });
    // The agent took it: no worker runs here to say so.
    e.raw("UPDATE effects SET status = 'succeeded' WHERE kind = 'turn.steer'");
    e.raw(
      `INSERT INTO messages (id, task_id, role, text, status, created_at, ordinal, from_bot, from_task, handed_at)
       SELECT 'late-reply', task_id, 'person', 'Build 41.', 'sent', created_at, ordinal + 100, 'bo', 'task-of-bo', handed_at
       FROM messages WHERE id = ?`,
      first.messageId,
    );
    e.ok("turn.end", {
      turnId: first.id,
      status: "failed",
      failureKind: "usage-limit",
      failureMessage: "The usage limit was reached.",
      resetsAt: RESET,
    });
    e.ok("turn.retry.schedule", { turnId: first.id });
    const retryTurnId = String((await e.fire(first.id))?.events[1]?.payload.turnId);

    const agent = new ScriptedAgent({ turns: [[{ type: "say", pieces: ["Read."] }]] });
    const clock = manualClock();
    clock.advance(RESET + 50);
    const folder = tempDir("retry-bot-");
    const runner = createTurnRunner({
      record: e.record(),
      clock,
      live: new Live(),
      agents: new Map([["codex", agent]]),
      resolveBot: async () => ({
        agent: "codex",
        folder,
        subscription: "codex",
        instructions: "Be brief.",
      }),
    });
    try {
      await runner.handlers["turn.start"]!({
        payload: { turnId: retryTurnId },
        taskId,
      } as unknown as Effect);
    } finally {
      await runner.close();
    }
    expect(e.turnOf(taskId, retryTurnId)).toMatchObject({ status: "finished" });
    const prompt = agent.prompts[0]!;
    const history = prompt.slice(prompt.indexOf(HISTORY_OPEN), prompt.indexOf(HISTORY_CLOSE));
    expect(history).toContain(ATTEMPT_INTRO);
    expect(history).toMatch(/\[You, in an earlier attempt, [\d :-]+\]\nPage one is read\./u);
    expect(history).toMatch(/\[The person, in an earlier attempt, [\d :-]+\]\nSkip page two/u);
    // What came before is not of the attempt.
    expect(history).toMatch(/\[The person, [\d :-]+\]\nThe launch is on Friday/u);
    expect(history).toMatch(/\[You, [\d :-]+\]\nNoted\./u);
    for (const words of ["Page one is read.", "Skip page two", "Build 41.", "Read the note"]) {
      expect(prompt.split(words), words).toHaveLength(2);
    }
    expect(prompt.endsWith("Read the note")).toBe(true);
  });
});

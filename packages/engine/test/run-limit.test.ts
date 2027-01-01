// How many runs a bot may have in a day (`turns/run-limit.ts`): what counts, what stops at the
// limit, and what never does. Each command is committed as the runner, the scheduler and the tools
// commit it, against the engine's record alone, so every order below is exact.
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CheckIn, CheckInRun, EngineRecord } from "../src/index.ts";
import { SETTING_CHANGED_SINCE, SETTING_NOTHING_TO_UNDO } from "../src/bots/own-settings.ts";
import { messageBot } from "../src/tools/message-bot.ts";
import { setRunLimit } from "../src/tools/run-settings.ts";
import { startTask } from "../src/tools/start-task.ts";
import type { ToolContext } from "../src/tools/tool.ts";
import { dayOf } from "../src/turns/run-limit.ts";
import { MIGRATIONS } from "../src/schema.ts";
import { commandScope, readScope } from "../src/wire/scopes.ts";
import { recordAt, recordPath, testRecord } from "./helpers.ts";
import { owner, serve, type Frame, type Peer } from "./socket.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** Ten in the morning of a day in this computer's own time zone, and that day. */
const DAY = dayOf(Date.UTC(2026, 11, 7, 12));
const T0 = DAY.from + 10 * HOUR;

afterEach(() => vi.useRealTimers());

type Started = { taskId: string; turnId: string };

/** A record with two ready bots, Otto and Fern, and a clock the test sets. */
function engine() {
  const path = recordPath();
  let record: EngineRecord = testRecord(path, { newId: randomUUID });
  const raw = <T>(use: (db: DatabaseSync) => T): T => {
    const db = new DatabaseSync(path);
    try {
      return use(db);
    } finally {
      db.close();
    }
  };
  let at = T0;
  const send = (kind: string, payload: Record<string, unknown>) =>
    record.commit({ id: randomUUID(), kind, payload, at: ++at });
  const commit = (kind: string, payload: Record<string, unknown>) => {
    const result = send(kind, payload);
    expect(result.receipt.status, `${kind}: ${result.receipt.error}`).toBe("accepted");
    return result;
  };
  raw((db) => {
    db.exec("DELETE FROM bots");
    for (const [id, name] of [
      ["otto", "Otto"],
      ["fern", "Fern"],
    ])
      db.prepare(
        `INSERT INTO bots (id, name, picture_json, agent, permissions, created_at, status)
         VALUES (?, ?, 'null', 'codex', 'full', 0, 'ready')`,
      ).run(id!, name!);
  });
  commit("task.main.check", {});
  const main = (botId = "otto") => record.view((state) => state.mainTask(botId)!.id);
  const begun = (events: readonly { kind: string; payload: Record<string, unknown> }[]) =>
    String(events.find((event) => event.kind === "message.sent")?.payload.startsTurn);
  const begin = (turnId: string) => {
    commit("turn.begin", { turnId });
    commit("turn.hand", { turnId });
  };
  const end = (turnId: string, more: Record<string, unknown> = {}) =>
    commit("turn.end", { turnId, status: "finished", ...more });
  /** A person's message in the bot's main chat, its run going. */
  const asked = (botId = "otto", taskId = main(botId)): Started => {
    const turnId = begun(commit("message.send", { taskId, text: "Go" }).events);
    begin(turnId);
    return { taskId, turnId };
  };
  /** `n` runs of the bot's, each a person's message, done. */
  const ran = (n: number, botId = "otto") => {
    for (let i = 0; i < n; i += 1) end(asked(botId).turnId);
  };
  const limit = (runsADay: number | null, botId = "otto") =>
    commit("bot.update", { botId, runsADay });
  const used = (botId = "otto") => record.view((state) => state.runsBetween(botId, dayOf(at)));
  const routine = (schedule: Record<string, unknown>, more: Record<string, unknown> = {}) =>
    (
      commit("checkin.create", {
        botId: "otto",
        name: "Look",
        text: "Look around.",
        schedule,
        ...more,
      }).events[0]?.payload.checkIn as CheckIn
    ).id;
  const checkIn = (id: string) => record.view((state) => state.checkIn(id))!;
  /** The routine fired as the scheduler does when its time comes; the run it left. */
  const fire = (id: string): CheckInRun => {
    const slot = checkIn(id).nextRunAt!;
    at = Math.max(at, slot);
    const { events } = commit("checkin.fire", { checkInId: id, slot });
    return events.find((event) => event.kind === "checkin.ran")?.payload.run as CheckInRun;
  };
  /** The routine fired, and its run done. */
  const fireWhole = (id: string) => {
    const run = fire(id);
    expect(run.status).toBe("sent");
    begin(run.turnId!);
    end(run.turnId!);
  };
  /** What a tool's call of the bot whose run is `from` has. */
  const tools = (botId: string, from: Started) => {
    const started = { count: 0 };
    return {
      botId,
      taskId: from.taskId,
      turnId: from.turnId,
      record,
      commit: send,
      refusal: (kind: string, payload: Record<string, unknown>) =>
        record.refusal({ id: randomUUID(), kind, payload, at: at + 1 }),
      startedThisTurn: () => started,
    } as unknown as ToolContext;
  };
  /** The lines in the bot's chats that say its runs are used. */
  const told = (botId = "otto") =>
    record
      .shell()
      .tasks.filter((task) => task.botId === botId)
      .flatMap((task) => record.snapshot(task.id).messages)
      .filter((message) => message.runsUsed !== undefined)
      .map(({ taskId, role, text, line, runsUsed }) => ({ taskId, role, text, line, runsUsed }));
  return {
    path,
    raw,
    record: () => record,
    now: () => at,
    set: (to: number) => void (at = to),
    commit,
    send,
    main,
    begun,
    begin,
    end,
    asked,
    ran,
    limit,
    used,
    routine,
    checkIn,
    fire,
    fireWhole,
    tools,
    told,
    reopen(change?: (db: DatabaseSync) => void) {
      record.close();
      if (change) raw(change);
      record = testRecord(path, { newId: randomUUID });
    },
  };
}

type Engine = ReturnType<typeof engine>;

const HOURLY = { kind: "every", ms: HOUR, anchor: T0 };
const LINE = (runs: string) =>
  `Otto has used its ${runs} for today. Routines and other bots can start it again tomorrow.`;

/** The message `from`'s bot sends `botId`, as its tool does: what it answers, or why it can't. */
const messages = async (e: Engine, from: Started, by: string, bot: string) => {
  try {
    const said = await messageBot.run({ bot, message: "Help" }, e.tools(by, from));
    return typeof said === "string" ? said : said.text;
  } catch (error) {
    return (error as Error).message;
  }
};

describe("a bot's daily run limit", () => {
  it("#4319: a day runs from one midnight to the next in its time zone, through short and long days", () => {
    const newYork = (at: string) => dayOf(Date.parse(at), "America/New_York");
    // An ordinary day, and its first and last moments.
    const day = { from: Date.parse("2026-06-10T04:00Z"), to: Date.parse("2026-06-11T04:00Z") };
    expect(newYork("2026-06-10T15:00Z")).toEqual(day);
    expect(newYork("2026-06-10T04:00Z")).toEqual(day);
    expect(newYork("2026-06-11T03:59:59.999Z")).toEqual(day);
    expect(newYork("2026-06-11T04:00Z").from).toBe(day.to);
    // 23 hours as the clock goes forward, 25 as it goes back.
    const spring = { from: Date.parse("2026-03-08T05:00Z"), to: Date.parse("2026-03-09T04:00Z") };
    expect(newYork("2026-03-08T05:00Z")).toEqual(spring);
    expect(newYork("2026-03-09T03:59Z")).toEqual(spring);
    const autumn = { from: Date.parse("2026-11-01T04:00Z"), to: Date.parse("2026-11-02T05:00Z") };
    expect(newYork("2026-11-01T04:00Z")).toEqual(autumn);
    expect(newYork("2026-11-02T04:59Z")).toEqual(autumn);
    // Beirut's clock goes forward at midnight itself: that day starts at one.
    expect(dayOf(Date.parse("2026-03-29T09:00Z"), "Asia/Beirut")).toEqual({
      from: Date.parse("2026-03-28T22:00Z"),
      to: Date.parse("2026-03-29T21:00Z"),
    });
  });

  it("#4319: a person sets it with bot.update, 1 to 1,000 or off, off to begin with", () => {
    const e = engine();
    const shown = () =>
      e
        .record()
        .shell()
        .bots.find((bot) => bot.id === "otto")?.runsADay;
    expect(shown()).toBeNull();
    e.limit(20);
    expect(shown()).toBe(20);
    e.limit(1000);
    e.limit(null);
    expect(shown()).toBeNull();
    for (const runsADay of [0, 1001, 2.5, "20", true]) {
      expect(e.send("bot.update", { botId: "otto", runsADay }).receipt.error).toBe(
        "Runs a day is a whole number from 1 to 1000.",
      );
    }
    expect(shown()).toBeNull();
    expect(commandScope("bot.update")).toBe("manage");
    expect(readScope("bot.runs")).toBe("read");
    // The line is the engine's to say.
    expect(commandScope("bot.runs-used.tell")).toBeUndefined();
  });

  it("#4319: with no limit, however many runs it had, nothing is stopped", async () => {
    const e = engine();
    e.ran(5);
    const id = e.routine(HOURLY);
    expect(e.fire(id).status).toBe("sent");
    expect(await messages(e, e.asked("fern"), "fern", "Otto")).toMatch(/^Started task /);
    expect(e.told()).toEqual([]);
  });

  it("#4319: a run counts once its message was given to the agent program, and a waiting one holds a place", () => {
    const e = engine();
    const send = () => e.commit("message.send", { taskId: e.main(), text: "Go" });
    const first = e.begun(send().events);
    expect(e.used()).toBe(1);
    e.commit("turn.begin", { turnId: first, canSteer: true });
    e.commit("turn.hand", { turnId: first });
    expect(e.used()).toBe(1);
    // A message that joins it is no run of its own.
    expect(send().events[0]?.payload.status).toBe("steered");
    expect(e.used()).toBe(1);
    e.end(first);
    // One that waits holds its place before it starts.
    send();
    expect(e.used()).toBe(2);
  });

  it("#4319: one that failed before its message was given counts for nothing; one stopped after does", () => {
    const e = engine();
    const task = String(e.commit("task.create", { botId: "otto" }).events[0]?.taskId);
    const early = e.begun(e.commit("message.send", { taskId: task, text: "Go" }).events);
    e.commit("turn.begin", { turnId: early });
    e.end(early, { status: "failed", failureKind: "not-signed-in", failureMessage: "No." });
    expect(e.used()).toBe(0);
    e.end(e.asked().turnId, { status: "stopped" });
    e.end(e.asked().turnId, { status: "failed", failureKind: "other", failureMessage: "No." });
    expect(e.used()).toBe(2);
    expect(e.used("fern")).toBe(0);
  });

  it("#4319: a run the plan's limit stopped counts for nothing, and its retry counts when it starts", () => {
    const e = engine();
    const subscriptionId = "codex";
    const taskId = e.main();
    const turnId = e.begun(e.commit("message.send", { taskId, text: "Go" }).events);
    e.commit("turn.begin", { turnId, subscriptionId });
    e.commit("turn.hand", { turnId });
    const resetsAt = e.now() + HOUR;
    const stopped = {
      status: "failed",
      failureKind: "usage-limit",
      failureMessage: "No.",
      resetsAt,
    };
    e.end(turnId, stopped);
    expect(e.used()).toBe(0);
    e.commit("turn.retry.schedule", { turnId });
    expect(e.used()).toBe(0);
    e.set(resetsAt);
    e.commit("turn.retry", { turnId });
    expect(e.used()).toBe(1);
    const retry = e.record().view((state) => state.lastTurn(taskId))!;
    e.commit("turn.begin", { turnId: retry.id, subscriptionId });
    e.commit("turn.hand", { turnId: retry.id });
    e.end(retry.id);
    expect(e.used()).toBe(1);
  });

  it("#4319: a run a restart puts back is still the one run", () => {
    const e = engine();
    const turnId = e.begun(e.commit("message.send", { taskId: e.main(), text: "Go" }).events);
    e.commit("turn.begin", { turnId });
    e.reopen();
    e.commit("turns.recover", {});
    expect(e.used()).toBe(1);
  });

  it("#4319: a run counts on the day it starts: yesterday's is no part of today, one waiting is", () => {
    const e = engine();
    e.ran(1);
    e.set(DAY.to - MINUTE);
    const over = e.asked();
    const task = String(e.commit("task.create", { botId: "otto" }).events[0]?.taskId);
    const waiting = e.begun(e.commit("message.send", { taskId: task, text: "Go" }).events);
    expect(e.used()).toBe(3);
    e.set(DAY.to);
    expect(e.used()).toBe(1);
    e.begin(waiting);
    e.end(waiting);
    // The one that went over midnight stays yesterday's.
    e.end(over.turnId);
    expect(e.used()).toBe(1);
  });

  it("#4319: at its limit a routine's run is skipped, its schedule moves on, and the main chat says so once a day", () => {
    const e = engine();
    e.limit(2);
    const id = e.routine(HOURLY);
    e.fireWhole(id);
    e.ran(1);
    // Used, but nothing was stopped yet.
    expect(e.told()).toEqual([]);
    const unread = () => e.record().view((state) => state.mainTask("otto")!.unread);
    e.commit("task.mark", { taskId: e.main(), unread: true });
    e.commit("task.mark", { taskId: e.main(), unread: false });
    expect(unread()).toBe(false);
    const tasks = e.record().shell().tasks.length;
    const due = e.checkIn(id).nextRunAt!;
    expect(e.fire(id)).toMatchObject({
      status: "skipped-run-limit",
      reason: "Its bot had used its 2 runs for the day.",
      taskId: null,
      turnId: null,
    });
    expect(e.checkIn(id)).toMatchObject({
      enabled: true,
      nextRunAt: due + HOUR,
      lastStatus: "skipped-run-limit",
    });
    expect(e.record().shell().tasks).toHaveLength(tasks);
    const line = {
      taskId: e.main(),
      role: "system",
      text: LINE("2 runs"),
      line: null,
      runsUsed: 2,
    };
    expect(e.told()).toEqual([line]);
    expect(unread()).toBe(true);
    // Nothing more that day, from any routine, even in a new main chat.
    e.fire(id);
    e.fire(e.routine(HOURLY));
    e.commit("task.main.new", { botId: "otto" });
    e.fire(id);
    expect(e.told()).toEqual([line]);
    // The next day it runs again, and the line comes again when its runs are used again.
    e.set(DAY.to + MINUTE);
    e.fireWhole(id);
    e.ran(1);
    expect(e.fire(id).status).toBe("skipped-run-limit");
    expect(e.told()).toHaveLength(2);
  });

  it("#4319: another bot's message past the limit is refused before anything is sent, and both sides are told", async () => {
    const e = engine();
    e.limit(1);
    e.ran(1);
    const from = e.asked("fern");
    const tasks = e.record().shell().tasks.length;
    const refused = "Otto has used its 1 run for today. Nothing was sent.";
    // Before a card asks anyone, where the call then never runs.
    const asking = { bot: "Otto", message: "Help" };
    expect(messageBot.refusal!(asking, e.tools("fern", from))).toBe(refused);
    expect(e.told()).toMatchObject([{ taskId: e.main(), text: LINE("1 run"), runsUsed: 1 }]);
    expect(await messages(e, from, "fern", "Otto")).toBe(refused);
    expect(e.record().shell().tasks).toHaveLength(tasks);
    expect(e.told()).toHaveLength(1);
    expect(e.told("fern")).toEqual([]);
  });

  it("#4319: a message refused for another reason says nothing of the limit", async () => {
    const e = engine();
    e.limit(1);
    e.ran(1);
    e.commit("bot.update", { botId: "otto", closedTo: "all" });
    const from = e.asked("fern");
    expect(await messages(e, from, "fern", "Otto")).toBe("You can't message Otto.");
    expect(e.told()).toEqual([]);
  });

  it("#4319: a task the bot starts for itself is refused past the limit, but a person's request it hands on runs", () => {
    const e = engine();
    e.limit(1);
    const from = e.asked();
    const start = (handoff: "background" | "here") => () =>
      startTask.run({ message: "Sort them", handoff }, e.tools("otto", from));
    expect(start("background")).toThrow("You have used your 1 run for today. Nothing was started.");
    expect(e.told()).toHaveLength(1);
    expect(start("here")).not.toThrow();
    expect(e.used()).toBe(2);
  });

  it("#4319: a person's message, Run now and an answer that comes back always run, and count", () => {
    const e = engine();
    const id = e.routine(HOURLY);
    // Otto asks Fern, and its limit is set and used while Fern works.
    const from = e.asked();
    const startedBy = { botId: "otto", ...from, tool: "message_bot" };
    const asked = e.commit("task.start", {
      botId: "fern",
      text: "Help",
      replyBack: true,
      startedBy,
    });
    e.end(from.turnId);
    e.limit(1);
    expect(e.used()).toBe(1);
    const theirs = e.begun(asked.events);
    e.begin(theirs);
    e.commit("turn.message", { turnId: theirs, messageId: "reply", text: "Here.", whole: true });
    e.end(theirs);
    expect(e.used()).toBe(2);
    e.commit("checkin.run", { checkInId: id });
    expect(e.used()).toBe(3);
    const task = String(e.commit("task.create", { botId: "otto" }).events[0]?.taskId);
    e.commit("message.send", { taskId: task, text: "Go" });
    expect(e.used()).toBe(4);
    expect(e.told()).toEqual([]);
  });

  it("#4319: of two that want the last place, the first has it before it starts", async () => {
    const e = engine();
    e.limit(1);
    const from = e.asked("fern");
    expect(await messages(e, from, "fern", "Otto")).toMatch(/^Started task /);
    expect(await messages(e, from, "fern", "Otto")).toBe(
      "Otto has used its 1 run for today. Nothing was sent.",
    );
    expect(e.fire(e.routine(HOURLY)).status).toBe("skipped-run-limit");
  });

  it("#4319: a raised limit holds at once and says again when it is used too; a lowered one cuts nothing", () => {
    const e = engine();
    e.limit(1);
    const id = e.routine(HOURLY);
    const going = e.asked();
    expect(e.fire(id).status).toBe("skipped-run-limit");
    e.limit(2);
    expect(e.fire(id).status).toBe("sent");
    expect(e.fire(id).status).not.toBe("sent");
    e.limit(1);
    const turns = e
      .record()
      .shell()
      .tasks.flatMap((task) => e.record().view((state) => state.activeTurns(task.id)));
    expect(turns.map((turn) => turn.status).sort()).toEqual(["queued", "running"]);
    e.end(going.turnId);
    e.limit(3);
    const other = e.routine(HOURLY);
    expect(e.fire(other).status).toBe("sent");
    expect(e.fire(e.routine(HOURLY)).status).toBe("skipped-run-limit");
    expect(e.told().map((line) => line.runsUsed)).toEqual([1, 3]);
    e.limit(null);
    expect(e.fire(e.routine(HOURLY)).status).toBe("sent");
  });

  it("#4319: a limit lowered after the chat said its runs are used doesn't say it again", () => {
    const e = engine();
    e.limit(2);
    for (let run = 0; run < 2; run += 1) e.end(e.asked().turnId);
    expect(e.fire(e.routine(HOURLY)).status).toBe("skipped-run-limit");
    e.limit(1);
    expect(e.fire(e.routine(HOURLY)).status).toBe("skipped-run-limit");
    expect(e.told().map((line) => line.runsUsed)).toEqual([2]);
  });

  it("#4319: deleting a task gives none of its runs back that day", () => {
    const e = engine();
    e.limit(2);
    const task = String(e.commit("task.create", { botId: "otto" }).events[0]?.taskId);
    e.end(e.asked("otto", task).turnId);
    const failed = e.begun(e.commit("message.send", { taskId: task, text: "Go" }).events);
    e.commit("turn.begin", { turnId: failed });
    e.end(failed, { status: "failed", failureKind: "usage-limit", failureMessage: "No." });
    e.end(e.asked("otto", task).turnId);
    // The message of the one the plan stopped was never given.
    expect(e.used()).toBe(2);
    e.commit("task.delete", { taskId: task });
    expect(e.used()).toBe(2);
    expect(e.fire(e.routine(HOURLY)).status).toBe("skipped-run-limit");
    const kept = () =>
      e.raw((db) => Number(db.prepare("SELECT COUNT(*) AS n FROM deleted_runs").get()?.n));
    expect(kept()).toBe(2);
    // Two days on, the next task deleted clears them.
    e.set(DAY.to + 48 * HOUR);
    const later = String(e.commit("task.create", { botId: "otto" }).events[0]?.taskId);
    e.commit("task.delete", { taskId: later });
    expect(kept()).toBe(0);
  });

  it("#4319: bot.runs says the limit, today's runs and when they start again", () => {
    const e = engine();
    const read = (botId: unknown) => e.record().readers()["bot.runs"]!({ botId });
    vi.useFakeTimers({ toFake: ["Date"], now: T0 + HOUR });
    e.ran(2);
    expect(read("otto")).toEqual({ value: { runsADay: null, used: 2, resetsAt: DAY.to } });
    e.limit(1);
    expect(read("otto")).toEqual({ value: { runsADay: 1, used: 2, resetsAt: DAY.to } });
    vi.setSystemTime(DAY.to);
    expect(read("otto")).toMatchObject({ value: { used: 0, resetsAt: dayOf(DAY.to).to } });
    expect(read("none")).toEqual({ refused: "That bot does not exist." });
    expect(read(undefined)).toEqual({ refused: "Bad read." });
  });

  it("#4319: a copy of a bot has its limit, and so does a bot it makes", () => {
    const e = engine();
    e.limit(7);
    const of = (id: unknown) =>
      e
        .record()
        .shell()
        .bots.find((bot) => bot.id === id)?.runsADay;
    const copy = e.commit("bot.duplicate", { botId: "otto", name: "Otto two" });
    expect(of(copy.receipt.made[0])).toBe(7);
    const { taskId } = e.asked();
    const made = e.commit("bot.make", { botId: "otto", taskId, name: "Scout", job: "Looks." });
    const reserved = made.events.find((event) => event.kind === "bot.reserved");
    expect(of((reserved?.payload.bot as { id: string }).id)).toBe(7);
  });
});

describe("a one-time routine past its bot's daily run limit", () => {
  const once = (e: Engine) => ({ kind: "once", at: e.now() + HOUR });
  /** Books a one-time routine from the bot's run `from`, as its tool does. */
  const booked = (e: Engine, from: Started, botId = "otto"): string => {
    const payload = {
      botId,
      taskId: from.taskId,
      text: "Look.",
      schedule: once(e),
      target: "new-task",
    };
    return (e.commit("checkin.schedule", payload).events[0]?.payload.checkIn as CheckIn).id;
  };

  it("#4319: runs and counts when a person made it, or asked the bot for it", () => {
    const e = engine();
    e.limit(1);
    const own = e.routine(once(e));
    const from = e.asked();
    const forThem = booked(e, from);
    expect(e.fire(own).status).toBe("sent");
    expect(e.fire(forThem).status).toBe("sent");
    expect(e.used()).toBe(3);
    expect(e.told()).toEqual([]);
  });

  it("#4319: runs when the bot booked it in the task a person's request was handed on to", () => {
    const e = engine();
    e.limit(1);
    const from = e.asked();
    const startedBy = { botId: "otto", ...from, tool: "start_task" };
    const handed = e.commit("task.start", {
      botId: "otto",
      text: "All",
      handoff: "task",
      startedBy,
    });
    const there = { taskId: String(handed.events[0]?.taskId), turnId: e.begun(handed.events) };
    e.begin(there.turnId);
    expect(e.fire(booked(e, there)).status).toBe("sent");
  });

  it("#4319: is skipped when the bot booked it in a routine's run or for another bot, stays in the list and runs by hand", () => {
    const e = engine();
    const hourly = e.routine(HOURLY, { target: "one-task" });
    const run = e.fire(hourly);
    e.begin(run.turnId!);
    const inRun = booked(e, { taskId: run.taskId!, turnId: run.turnId! });
    const from = e.asked("fern");
    const startedBy = { botId: "fern", ...from, tool: "message_bot" };
    const theirs = e.commit("task.start", { botId: "otto", text: "Help", startedBy });
    const there = { taskId: String(theirs.events[0]?.taskId), turnId: e.begun(theirs.events) };
    e.begin(there.turnId);
    const forFern = booked(e, there);
    e.limit(1);
    for (const id of [inRun, forFern]) {
      expect(e.fire(id).status).toBe("skipped-run-limit");
      const listed = e.record().readers()["checkins.list"]!({ botId: "otto" }) as {
        value: { checkIns: CheckIn[] };
      };
      expect(listed.value.checkIns.find((each) => each.id === id)).toMatchObject({
        enabled: false,
        nextRunAt: null,
        lastStatus: "skipped-run-limit",
      });
      const { events } = e.commit("checkin.run", { checkInId: id });
      expect(events.find((event) => event.kind === "checkin.ran")?.payload.run).toMatchObject({
        status: "sent",
      });
    }
    expect(e.told()).toHaveLength(2);
  });

  /** A one-time routine Otto booked in a routine's run, and the routine's run going. */
  const bookedInRun = (e: Engine) => {
    const run = e.fire(e.routine(HOURLY, { target: "one-task" }));
    e.begin(run.turnId!);
    return { taskId: run.taskId!, turnId: run.turnId! };
  };
  /** The routine's row as an app's list has it. */
  const row = (e: Engine, id: string) => {
    const read = e.record().readers()["checkins.list"]!({ botId: "otto" }) as {
      value: { checkIns: CheckIn[] };
    };
    return read.value.checkIns.find((each) => each.id === id)!;
  };

  it("#4808: one skipped stays marked as not run, and the main chat names it, unread, in the commit that skips it", () => {
    const e = engine();
    const id = booked(e, bookedInRun(e));
    e.limit(1);
    e.commit("task.mark", { taskId: e.main(), unread: false });
    const slot = e.checkIn(id).nextRunAt!;
    e.set(slot);
    const { events } = e.commit("checkin.fire", { checkInId: id, slot });
    expect(events.map(({ kind, taskId }) => [kind, taskId])).toEqual([
      ["message.sent", e.main()],
      ["checkin.ran", null],
    ]);
    const { name } = e.checkIn(id);
    expect(e.told()).toEqual([
      {
        taskId: e.main(),
        role: "system",
        text: `Otto reached its daily run limit, so ${name} didn't run.`,
        line: null,
        runsUsed: 1,
      },
    ]);
    expect(e.record().view((state) => state.mainTask("otto")!.unread)).toBe(true);
    expect(row(e, id)).toMatchObject({
      enabled: false,
      nextRunAt: null,
      lastStatus: "skipped-run-limit",
      lastError: "Its bot had used its 1 run for the day.",
      notRun: "run-limit",
    });
  });

  it("#4808: each has a line of its own, apart from the day's, which still comes once; Run now runs it, and one set to another time is no longer marked", () => {
    const e = engine();
    const from = bookedInRun(e);
    const first = booked(e, from);
    e.set(e.now() + MINUTE);
    const second = booked(e, from);
    e.limit(1);
    for (const id of [first, second]) expect(e.fire(id).status).toBe("skipped-run-limit");
    const said = () => e.told().map(({ text }) => text);
    const named = [first, second].map(
      (id) => `Otto reached its daily run limit, so ${e.checkIn(id).name} didn't run.`,
    );
    expect(said()).toEqual(named);
    // Read back after a restart, each is still a line of its own, with no line an app draws.
    e.reopen();
    expect(e.told().map(({ line, runsUsed }) => ({ line, runsUsed }))).toEqual([
      { line: null, runsUsed: 1 },
      { line: null, runsUsed: 1 },
    ]);
    // A repeating routine skipped later says the day's line, and nothing after it says it again.
    const hourly = e.routine(HOURLY);
    expect(e.fire(hourly).status).toBe("skipped-run-limit");
    expect(said()).toEqual([...named, LINE("1 run")]);
    e.fire(hourly);
    expect(said()).toEqual([...named, LINE("1 run")]);
    e.commit("checkin.run", { checkInId: first });
    expect(row(e, first)).toMatchObject({ enabled: false, lastStatus: "sent" });
    expect(row(e, first).notRun).toBeUndefined();
    expect(row(e, second).notRun).toBe("run-limit");
    e.commit("checkin.update", {
      checkInId: second,
      schedule: { kind: "once", at: e.now() + 9 * HOUR },
    });
    expect(row(e, second).notRun).toBeUndefined();
  });

  it("#4808: an app that doesn't say it reads the daily mark is sent the routine without it, as any off one-time routine", async () => {
    const e = engine();
    const id = booked(e, bookedInRun(e));
    e.limit(1);
    e.fire(id);
    const { port } = await serve(e.record());
    const answer = async (peer: Peer, id: string): Promise<Frame> => {
      for (;;) {
        const frame = await peer.next();
        if (frame.t === "answer" && frame.id === id) return frame;
      }
    };
    /** The routine as the app's list and its page have it. */
    const read = async (peer: Peer) => {
      peer.send({ t: "read", id: "list", kind: "checkins.list", payload: { botId: "otto" } });
      const listed = (await answer(peer, "list")).value as { checkIns: CheckIn[] };
      peer.send({ t: "read", id: "get", kind: "checkin.get", payload: { checkInId: id } });
      const got = (await answer(peer, "get")).value as CheckIn;
      return [listed.checkIns.find((each) => each.id === id)!, got];
    };
    const older = await owner(port);
    for (const checkIn of await read(older)) {
      expect(checkIn).toMatchObject({ enabled: false, lastStatus: "skipped-run-limit" });
      expect(checkIn).not.toHaveProperty("notRun");
    }
    const newer = await owner(port);
    newer.send({
      t: "call",
      id: "daily",
      kind: "connection.understands",
      payload: { dailyNotRun: true },
    });
    expect(await answer(newer, "daily")).toMatchObject({ ok: true, value: { dailyNotRun: true } });
    for (const checkIn of await read(newer)) expect(checkIn.notRun).toBe("run-limit");
  });

  it("#4808: one marked before the record kept which limit reads as the weekly limit's", () => {
    const e = engine();
    const id = booked(e, bookedInRun(e));
    e.limit(1);
    e.fire(id);
    e.reopen((db) => db.exec("UPDATE check_ins SET skipped_daily = NULL"));
    expect(row(e, id).notRun).toBe("week-limit");
  });

  it("#4319: a bot can't keep one going by moving it on in its own run, and a person who sets its time makes it theirs", () => {
    const e = engine();
    const id = e.routine(once(e), { target: "one-task" });
    const run = e.fire(id);
    e.begin(run.turnId!);
    const move = (more: Record<string, unknown>) =>
      e.commit("checkin.bot.change", {
        botId: "otto",
        taskId: run.taskId,
        checkInId: id,
        change: "schedule",
        schedule: once(e),
        ...more,
      });
    move({});
    const asked = () => e.record().view((state) => state.checkInAskedFor(id));
    expect(asked()).toBe(false);
    // New words alone leave it whose it was.
    move({ change: "message", text: "Look again." });
    expect(asked()).toBe(false);
    e.commit("checkin.update", {
      checkInId: id,
      schedule: { kind: "once", at: e.now() + 2 * HOUR },
    });
    expect(asked()).toBe(true);
    e.end(run.turnId!);
    // In a run the person's message began, the bot sets the time they asked for.
    move({});
    expect(asked()).toBe(false);
    e.asked("otto", run.taskId!);
    e.commit("checkin.bot.change", {
      botId: "otto",
      taskId: run.taskId,
      checkInId: id,
      change: "schedule",
      schedule: { kind: "once", at: e.now() + 3 * HOUR },
    });
    expect(asked()).toBe(true);
  });
});

describe("a bot's own change to its daily run limit", () => {
  /** Otto sets its limit in the run `from`, as its tool does: what it answers, or why it can't. */
  const lowers = async (e: Engine, from: Started, runs: number, by = "otto") => {
    try {
      return await setRunLimit.run({ runs_a_day: runs }, e.tools(by, from));
    } catch (error) {
      return { refused: (error as Error).message };
    }
  };
  /** Why Otto's command alone, with no card before it, can't set `runsADay`. */
  const raises = (e: Engine, from: Started, runsADay: number) =>
    e.send("bot.run-setting.change", { botId: "otto", ...from, setting: "runs", runsADay }).receipt
      .error;
  /** Otto's limit now. */
  const now = (e: Engine) => e.record().view((state) => state.bot("otto"))!.runsADay;
  /** The lines in Otto's main chat that say it changed its limit. */
  const lines = (e: Engine) =>
    e
      .record()
      .snapshot(e.main())
      .messages.filter((message) => message.limitLowered !== undefined);
  const undo = (e: Engine, line: number, botId = "otto") =>
    e.send("bot.run-setting.undo", { botId, changeId: lines(e)[line]!.limitLowered!.changeId })
      .receipt;
  const ONLY_LOWER = (limit: number) =>
    `Only the person can raise your daily run limit or turn it off. It is ${limit} now. Nothing was changed.`;
  const NOT_ASKED =
    "You can lower your daily run limit only when the person asks you to in the chat. Nothing was changed.";

  it("#4319: asked in the chat, it lowers its limit at once or sets a first one, says so in a line, and is told what it used", async () => {
    const e = engine();
    e.ran(2);
    const from = e.asked();
    expect(await lowers(e, from, 20)).toBe(
      "Your daily run limit is now 20. You have used 3 today.",
    );
    expect(await lowers(e, from, 3)).toBe(
      "Your daily run limit is now 3. You have used 3 today, so routines and other bots can't start you again until tomorrow.",
    );
    expect(now(e)).toBe(3);
    const line = { botId: "otto", changeId: expect.any(String), undone: false };
    // An app from before shows the text: `line` is null.
    expect(lines(e)).toMatchObject([
      {
        role: "system",
        text: "Otto set its daily run limit to 20.",
        line: null,
        limitLowered: { ...line, from: null, to: 20 },
      },
      {
        role: "system",
        text: "Otto lowered its daily run limit from 20 to 3.",
        line: null,
        limitLowered: { ...line, from: 20, to: 3 },
      },
    ]);
    // As the person's own change, it cuts nothing that goes on, and the next routine is skipped.
    e.end(from.turnId);
    expect(e.fire(e.routine(HOURLY)).status).toBe("skipped-run-limit");
  });

  it("#4319: its own command never raises its limit, its own lowering included, and the same number changes nothing", async () => {
    const e = engine();
    e.limit(20);
    const from = e.asked();
    expect(raises(e, from, 21)).toBe(ONLY_LOWER(20));
    expect(await lowers(e, from, 20)).toBe(
      "Your daily run limit is already 20. Nothing was changed.",
    );
    expect(lines(e)).toEqual([]);
    await lowers(e, from, 10);
    expect(raises(e, from, 20)).toBe(ONLY_LOWER(10));
    expect(now(e)).toBe(10);
    expect(lines(e)).toHaveLength(1);
    expect(commandScope("bot.run-setting.change")).toBeUndefined();
  });

  it("#4319: asked to turn its limit off with none there, it says so and changes nothing", async () => {
    const e = engine();
    const from = e.asked();
    expect(await lowers(e, from, 0)).toBe(
      "Your daily run limit is already off. Nothing was changed.",
    );
    expect(lines(e)).toEqual([]);
  });

  it("#4319: a late call of a routine's run doesn't change it in the person's run that follows", async () => {
    const e = engine();
    e.limit(20);
    const run = e.fire(e.routine(HOURLY, { target: "one-task" }));
    const routine = { taskId: run.taskId!, turnId: run.turnId! };
    e.begin(routine.turnId);
    const sent = e.commit("message.send", { taskId: routine.taskId, text: "Ten is plenty" });
    const theirs = { taskId: routine.taskId, turnId: e.begun(sent.events) };
    e.end(routine.turnId);
    e.begin(theirs.turnId);
    expect(await lowers(e, routine, 12)).toEqual({ refused: NOT_ASKED });
    expect(now(e)).toBe(20);
    await lowers(e, theirs, 12);
    expect(now(e)).toBe(12);
  });

  it("#4319: only a run the person's own message began may lower it, not a routine's, another bot's or one a person wrote into", async () => {
    const e = engine();
    e.limit(20);
    const run = e.fire(e.routine(HOURLY, { target: "one-task" }));
    const routine = { taskId: run.taskId!, turnId: run.turnId! };
    e.commit("turn.begin", { turnId: routine.turnId, canSteer: true });
    e.commit("turn.hand", { turnId: routine.turnId });
    expect(await lowers(e, routine, 10)).toEqual({ refused: NOT_ASKED });
    const joined = e.commit("message.send", { taskId: routine.taskId, text: "Ten is plenty" });
    expect(joined.events[0]?.payload).toMatchObject({ turnId: routine.turnId, status: "steered" });
    expect(await lowers(e, routine, 10)).toEqual({ refused: NOT_ASKED });

    const fern = e.asked("fern");
    const startedBy = { botId: "fern", ...fern, tool: "message_bot" };
    const theirs = e.commit("task.start", { botId: "otto", text: "Ten is plenty", startedBy });
    const there = { taskId: String(theirs.events[0]?.taskId), turnId: e.begun(theirs.events) };
    e.begin(there.turnId);
    expect(await lowers(e, there, 10)).toEqual({ refused: NOT_ASKED });
    expect(now(e)).toBe(20);

    // A run that has ended may change nothing either; the person's own, going, does.
    const from = e.asked();
    e.end(from.turnId);
    expect(await lowers(e, from, 10)).toEqual({ refused: NOT_ASKED });
    expect(lines(e)).toEqual([]);
    await lowers(e, e.asked(), 10);
    expect(now(e)).toBe(10);
  });

  it("#4319: Undo puts back what was there before each line, newest first, and off where there was none", async () => {
    const e = engine();
    const from = e.asked();
    for (const runs of [20, 10, 5]) await lowers(e, from, runs);
    expect(commandScope("bot.run-setting.undo")).toBe("manage");
    expect(undo(e, 0)).toMatchObject({ status: "refused", error: SETTING_CHANGED_SINCE });
    expect(undo(e, 2, "fern")).toMatchObject({ status: "refused", error: SETTING_NOTHING_TO_UNDO });
    for (const [line, back] of [
      [2, 10],
      [1, 20],
      [0, null],
    ] as const) {
      expect(undo(e, line).status).toBe("accepted");
      expect(now(e)).toBe(back);
      expect(lines(e)[line]!.limitLowered!.undone).toBe(true);
      expect(undo(e, line)).toMatchObject({ status: "refused", error: SETTING_NOTHING_TO_UNDO });
    }
  });

  it("#4319: Undo never replaces what a person set since, even the same number again", async () => {
    const e = engine();
    e.limit(20);
    await lowers(e, e.asked(), 10);
    e.limit(15);
    e.limit(10);
    expect(undo(e, 0)).toMatchObject({ status: "refused", error: SETTING_CHANGED_SINCE });
    expect(now(e)).toBe(10);
    expect(lines(e)[0]!.limitLowered!.undone).toBe(false);
  });
});

describe("a record from before the daily run limit", () => {
  it("#4319: keeps its routines and their runs, has no limit, and takes a one-time routine as asked for", () => {
    const e = engine();
    const id = e.routine(HOURLY, { target: "one-task" });
    e.fire(id);
    e.ran(1);
    // The columns that came last, so each is still in its own place after.
    e.raw((db) =>
      db.exec(
        `UPDATE check_ins SET chain_json = '["a"]', undo_json = '{}', person_id = 'someone',
           allowed = 'operate', unproven = NULL`,
      ),
    );
    const rows = (db: DatabaseSync) =>
      ["check_ins", "check_in_runs", "turns"].map((table) =>
        db.prepare(`SELECT * FROM ${table}`).all(),
      );
    const before = e.raw(rows);
    const used = e.used();
    const made = MIGRATIONS.find(({ sql }) => sql.includes("runs_a_day"))!.version;
    e.reopen((db) => {
      recordAt(db, made - 1);
      const columns = db.prepare("SELECT name FROM pragma_table_info('check_ins')").all();
      expect(columns.map(({ name }) => name)).not.toContain("asked_for");
    });
    expect(e.raw(rows)).toEqual(before);
    expect(e.raw((db) => db.prepare("PRAGMA foreign_key_check").all())).toEqual([]);
    expect(e.record().view((state) => state.checkInSpeaker(id))).toEqual({
      person: "someone",
      allowed: "operate",
      unproven: true,
    });
    expect(e.record().view((state) => state.checkInAskedFor(id))).toBe(true);
    const { bots } = e.record().shell();
    expect(bots.find((bot) => bot.id === "otto")?.runsADay).toBeNull();
    expect(e.used()).toBe(used);
    e.limit(1);
    expect(e.fire(id).status).toBe("skipped-busy");
    expect(e.fire(e.routine(HOURLY)).status).toBe("skipped-run-limit");
  });
});

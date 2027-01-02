// A person's message sent from a task straight to another bot (`task.handTo`), against the engine's
// record alone: each command committed as the app, the runner or the worker commits it.
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { ScriptedAgent } from "@clawtrate/agents";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { createTurnRunner, Live, type Effect, type EngineRecord } from "../src/index.ts";
import { ALREADY_READ, ARCHIVED } from "../src/turns/commands.ts";
import {
  HANDED_CLOSE,
  HANDED_INTRO,
  HANDED_WITH,
  lateRepliesHandoff,
  taskHandoff,
} from "../src/turns/handoff.ts";
import { CARRIES_ONLY, ownBotLine } from "../src/turns/hand-to.ts";
import { dayOf } from "../src/turns/run-limit.ts";
import { allFromConnector, ownerOnly, type From } from "../src/turns/speaker.ts";
import { PROJECTORS } from "../src/state.ts";
import { readTask } from "../src/tools/read-task.ts";
import type { ToolContext } from "../src/tools/tool.ts";
import { retryEffectHandlers } from "../src/turns/retry.ts";
import { ENGINE_PROTOCOL } from "../src/wire/frames.ts";
import { COMMAND_SCOPES } from "../src/wire/scopes.ts";
import { BEFORE_HAND_TO, recordPath, testRecord } from "./helpers.ts";
import { connect, manualClock, SECRET, serve } from "./socket.ts";

const OWNERS: From = { allowed: "owner", owner: true };
const PHONES: From = { allowed: "manage", owner: false };

const ASK = "@Bo check the soil numbers for bed 3";
const REPLY = "Bed 3 is pH 6.1.";

/** The time where the engine reads it itself, as a served message's `handedTo` is weighed. */
function clockAt(ms: number) {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(ms);
  onTestFinished(() => {
    vi.useRealTimers();
  });
}

/** What each `handoff.target` of `events` says. */
const told = (events: readonly { kind: string; payload: Record<string, unknown> }[]) =>
  events.filter((event) => event.kind === "handoff.target").map((event) => event.payload);

/** A record with two ready bots, Ada and Bo, on one subscription, and a task of Ada's. */
function handing() {
  const path = recordPath();
  let record: EngineRecord = testRecord(path, { newId: randomUUID });
  const raw = (sql: string, ...values: string[]) => {
    const db = new DatabaseSync(path);
    try {
      db.prepare(sql).run(...values);
    } finally {
      db.close();
    }
  };
  for (const [id, name] of [
    ["ada", "Ada"],
    ["bo", "Bo"],
  ]) {
    raw(
      `INSERT INTO bots (id, name, picture_json, agent, permissions, created_at, status, subscription)
       VALUES (?, ?, 'null', 'codex', 'full', 0, 'ready', 'codex')`,
      id!,
      name!,
    );
  }
  let at = 1000;
  const commit = (kind: string, payload: Record<string, unknown>, from?: From) =>
    record.commit({ id: randomUUID(), kind, payload, at: ++at, ...(from && { from }) });
  const ok = (kind: string, payload: Record<string, unknown>, from?: From) => {
    const result = commit(kind, payload, from);
    expect(result.receipt.status, `${kind}: ${result.receipt.error}`).toBe("accepted");
    return result;
  };
  const refusal = (kind: string, payload: Record<string, unknown>) => {
    const result = commit(kind, payload);
    expect(result.receipt.status).toBe("refused");
    expect(result.events).toEqual([]);
    return result.receipt.error;
  };
  const taskId = String(ok("task.create", { botId: "ada" }).events[0]?.taskId);
  /** The person's message handed to Bo: Bo's new task, its first turn, and Ada's copy. */
  const hand = (extra: Record<string, unknown> = {}, from?: From) => {
    const result = ok("task.handTo", { taskId, botId: "bo", text: ASK, ...extra }, from);
    const boTask = String(result.events.find((event) => event.kind === "task.created")?.taskId);
    const turnId = String(record.snapshot(boTask).turns[0]?.id);
    const kept = record.snapshot(taskId).messages.at(-1)!;
    return { boTask, turnId, kept, result };
  };
  /** Bo's run of it: begun, saying `words`, ended as `status`, a failure on a plan's limit. */
  const answer = (turnId: string, words: string | null, status = "finished") => {
    ok("turn.begin", { turnId, subscriptionId: "codex" });
    // Given to its agent, as the runner does before the input goes: only then does a run count.
    ok("turn.hand", { turnId, told: [] });
    if (words !== null)
      ok("turn.message", { turnId, messageId: randomUUID(), text: words, whole: true });
    ok("turn.end", {
      turnId,
      status,
      ...(status === "failed" && {
        failureKind: "usage-limit",
        failureMessage: "The usage limit was reached.",
        resetsAt: 50_000,
      }),
    });
  };
  onTestFinished(() => record.close());
  return {
    path,
    record: () => record,
    reopen: () => {
      record.close();
      record = testRecord(path, { newId: randomUUID });
    },
    raw,
    commit,
    ok,
    refusal,
    taskId,
    hand,
    answer,
  };
}

describe("a person's message handed to another bot (#4324)", () => {
  it("#4324: the message this task keeps is named first among what the hand-off made, as a sent message is", () => {
    const e = handing();
    const { kept, result } = e.hand();
    expect(result.receipt.made[0]).toBe(kept.id);
  });

  it("#4324: it opens a task of the other bot with the person's own message, and the task it came from keeps it with no turn", () => {
    const e = handing();
    const { boTask, kept, result } = e.hand();
    const opened = e.record().snapshot(boTask);
    expect(opened.task?.botId).toBe("bo");
    expect(opened.messages).toHaveLength(1);
    expect(opened.messages[0]).toMatchObject({ role: "person", text: ASK, fromBot: null });
    expect(opened.turns.map((turn) => turn.status)).toEqual(["queued"]);
    // A task of the person's own with Bo: no bot started it.
    expect(opened.task?.startedBy ?? null).toBeNull();
    expect(kept).toMatchObject({
      role: "person",
      text: ASK,
      fromBot: null,
      turnId: null,
      handedTo: { botId: "bo", taskId: boTask, state: "open" },
    });
    expect(kept.handedTo).not.toHaveProperty("end");
    // Ada runs for none of it.
    expect(e.record().snapshot(e.taskId).turns).toEqual([]);
    const starting = result.events.filter(
      (event) => event.kind === "message.sent" && typeof event.payload.startsTurn === "string",
    );
    expect(starting.map((event) => event.taskId)).toEqual([boTask]);
    expect(e.record().view((state) => state.handoffOf(boTask))).toMatchObject({
      tool: "person",
      sourceTaskId: e.taskId,
      sourceTurnId: null,
      botId: "bo",
      replyLate: true,
    });
  });

  it("#4324: the other bot's \"Messages from other bots\" set to No bot doesn't stop it", () => {
    const e = handing();
    e.raw(`UPDATE bots SET closed_to_json = '"all"' WHERE id = 'bo'`);
    const { boTask } = e.hand();
    expect(e.record().snapshot(boTask).turns).toHaveLength(1);
  });

  it("#4324: below the other bot's daily run limit and at it, it runs and counts as a message written to that bot itself does", () => {
    const REFUSED = "Bo has used its 1 run for today. Nothing was sent.";
    /** Two messages to Bo, whose limit is one run a day, sent one way: what each left. */
    const sent = (way: "direct" | "handed") => {
      const e = handing();
      e.raw("UPDATE bots SET runs_a_day = 1 WHERE id = 'bo'");
      const send = () => {
        if (way === "handed") return e.hand();
        const boTask = String(e.ok("task.create", { botId: "bo" }).events[0]?.taskId);
        e.ok("message.send", { taskId: boTask, text: ASK });
        return { boTask, turnId: String(e.record().snapshot(boTask).turns[0]?.id) };
      };
      const used = (botId: string) =>
        e.record().view((state) => state.runsBetween(botId, dayOf(1000)));
      /** The message as it waits in Bo's task, then its run done, and Bo's count at each. */
      const one = () => {
        const { boTask, turnId } = send();
        const waiting = used("bo");
        e.answer(turnId, REPLY);
        const { messages, turns } = e.record().snapshot(boTask);
        return {
          said: messages.map(({ role, text }) => [role, text]),
          runs: turns.map((turn) => turn.status),
          waiting,
          done: used("bo"),
        };
      };
      const below = one();
      // The limit holds now: what another bot sends is refused.
      const asking = String(e.ok("task.create", { botId: "ada" }).events[0]?.taskId);
      e.ok("message.send", { taskId: asking, text: "Ask Bo" });
      const turnId = String(e.record().snapshot(asking).turns[0]?.id);
      e.ok("turn.begin", { turnId, subscriptionId: "codex" });
      const startedBy = { botId: "ada", taskId: asking, turnId, tool: "message_bot" };
      expect(e.refusal("task.start", { botId: "bo", text: ASK, startedBy })).toBe(REFUSED);
      const at = one();
      // Neither has a line in Bo's chats say its runs are used: nothing was stopped.
      const told = e
        .record()
        .shell()
        .tasks.flatMap((task) => e.record().snapshot(task.id).messages)
        .filter((message) => message.runsUsed !== undefined);
      return { below, at, told, adas: used("ada") };
    };
    const talk = [
      ["person", ASK],
      ["bot", REPLY],
    ];
    const direct = sent("direct");
    expect(direct).toEqual({
      below: { said: talk, runs: ["finished"], waiting: 1, done: 1 },
      at: { said: talk, runs: ["finished"], waiting: 2, done: 2 },
      told: [],
      // Ada's own run, which asked Bo.
      adas: 1,
    });
    expect(sent("handed")).toEqual(direct);
  });

  it("#4324: it is its own first message: the tasks it leads to are counted from zero", () => {
    const e = handing();
    const { boTask, turnId, kept } = e.hand();
    e.ok("turn.begin", { turnId, subscriptionId: "codex" });
    e.ok("task.start", {
      botId: "bo",
      text: "Look into bed 3",
      startedBy: { botId: "bo", taskId: boTask, turnId, tool: "start_task" },
    });
    const opened = e.record().snapshot(boTask).messages[0]!;
    const started = (id: string) => e.record().view((state) => state.tasksStarted(id));
    expect(started(opened.id)).toBe(1);
    expect(started(kept.id)).toBe(0);
  });

  it("#4324: from the task of a bot on another computer it goes only to a bot on that same one", () => {
    const e = handing();
    const worksOn = (id: string, computer: string) =>
      e.raw("UPDATE bots SET works_on = ? WHERE id = ?", computer, id);
    const refused = () => e.refusal("task.handTo", { taskId: e.taskId, botId: "bo", text: ASK });
    const line = "Bo works on another computer now, so this can't be handed over from here.";
    worksOn("ada", "studio");
    expect(refused()).toBe(line);
    worksOn("bo", "laptop");
    expect(refused()).toBe(line);
    worksOn("bo", "studio");
    e.hand();
    // From home it goes to any computer.
    e.raw("UPDATE bots SET works_on = NULL WHERE id = 'ada'");
    e.hand();
  });

  it("#4324: it is refused, with nothing written, to the task's own bot, a bot not ready, from an archived task, with no words, and with what it can't carry yet", () => {
    const e = handing();
    const send = (payload: Record<string, unknown>) =>
      e.refusal("task.handTo", { taskId: e.taskId, botId: "bo", text: ASK, ...payload });
    expect(send({ botId: "ada" })).toBe(ownBotLine("Ada"));
    expect(send({ botId: "nobody" })).toBe("That bot does not exist.");
    expect(send({ text: "  " })).toBe("A message needs text or a file.");
    expect(send({ taskId: "missing" })).toBe("That task does not exist.");
    // Never carried without them, until it can carry them.
    for (const extra of [
      { files: ["file-1"] },
      { quotes: [{ messageId: "m", text: "q" }] },
      { replyTo: "m" },
      { call: { id: "c" } },
      { app: "app-1" },
    ])
      expect(send(extra)).toBe(CARRIES_ONLY);
    e.raw("UPDATE bots SET status = 'creating' WHERE id = 'bo'");
    expect(send({})).toBe("Bo is still being set up.");
    e.raw("UPDATE bots SET status = 'removed' WHERE id = 'bo'");
    expect(send({})).toBe("Bo was removed.");
    e.raw("UPDATE bots SET status = 'ready' WHERE id = 'bo'");
    e.ok("task.archive", { taskId: e.taskId });
    expect(send({})).toBe(ARCHIVED);
    expect(e.record().snapshot(e.taskId).messages).toEqual([]);
  });

  it("#4324: its links are the other bot's to read: the copy kept here shows them and reaches nothing", () => {
    const e = handing();
    const other = String(e.ok("task.create", { botId: "ada" }).events[0]?.taskId);
    const { boTask, kept } = e.hand({ links: [e.taskId, other] });
    const reach = (botId: string, from: string, linked: string) =>
      e.record().view((state) => state.linkReach(botId, from, linked));
    const sent = e.record().snapshot(boTask).messages[0];
    expect(sent?.links.map((link) => link.taskId)).toEqual([e.taskId, other]);
    // Bo may read both from its own task, the one the message came from included.
    expect(reach("bo", boTask, e.taskId)).toBeDefined();
    expect(reach("bo", boTask, other)).toBeDefined();
    // The copy here shows the other link, and gives Ada nothing.
    expect(kept.links.map((link) => link.taskId)).toEqual([other]);
    expect(reach("ada", e.taskId, other)).toBeUndefined();
    // Unlinked there, there is nothing to tell Ada.
    e.ok("message.unlink", { messageId: kept.id, taskId: other });
    expect(e.record().view((state) => state.untoldUnlinks(e.taskId))).toEqual([]);
  });

  it("#4324: its first answer comes back to the task it came from with no turn, and that task's next run is given both", () => {
    const e = handing();
    const { boTask, turnId, kept } = e.hand();
    e.answer(turnId, REPLY);
    const back = e.record().snapshot(e.taskId);
    expect(back.turns).toEqual([]);
    expect(back.messages.at(-1)).toMatchObject({ text: REPLY, fromBot: "bo", fromTask: boTask });
    expect(back.task?.unread).toBe(true);
    // The person's own message: Bo's run of it counts as the person's.
    expect(e.record().readers()["work.counts"]!({ since: 0 })).toMatchObject({
      value: { rows: [{ botId: "bo", checkInId: null, source: "person", runs: 1 }] },
    });
    // A later answer of Bo's stays in Bo's task.
    e.ok("message.send", { taskId: boTask, text: "And bed 4?" });
    const later = e.record().snapshot(boTask).turns.at(-1)!.id;
    e.answer(later, "Bed 4 is pH 7.");
    expect(e.record().snapshot(e.taskId).messages).toHaveLength(2);

    e.ok("message.send", { taskId: e.taskId, text: "What did Bo find?" });
    const next = e.record().snapshot(e.taskId).turns[0]!;
    const late = e.record().view((state) => state.lateReplies(next.id));
    expect(late.map((message) => message.id)).toEqual([kept.id, back.messages.at(-1)!.id]);
    const note = lateRepliesHandoff(e.record(), {
      replies: late,
      timeZone: "UTC",
      readRepliesFrom: undefined,
    });
    expect(note).toContain(HANDED_INTRO);
    expect(note).toContain(`The person, to the bot Bo in its task_id ${boTask}, not to you`);
    expect(note).toContain(ASK);
    expect(note).toContain(REPLY);
    // Given once: from then on it is part of what the task's bot was given.
    e.ok("turn.begin", { turnId: next.id, subscriptionId: "codex" });
    e.ok("turn.hand", { turnId: next.id, told: [], replies: late.map((message) => message.id) });
    const history = taskHandoff(e.record(), {
      taskId: e.taskId,
      before: next.messageId,
      timeZone: "UTC",
      readTask: false,
    });
    expect(history).toContain(`The person, to the bot Bo in its task_id ${boTask}, not to you`);
  });

  it("#4324: a run that fails or is stopped says so on the message, and nothing comes back", () => {
    for (const status of ["failed", "stopped"] as const) {
      const e = handing();
      const { boTask, turnId } = e.hand();
      const ended = e.commit("turn.begin", { turnId, subscriptionId: "codex" });
      expect(ended.receipt.status).toBe("accepted");
      const end = e.ok("turn.end", {
        turnId,
        status,
        ...(status === "failed" && { failureKind: "other", failureMessage: "It broke." }),
      });
      expect(end.events.find((event) => event.kind === "handoff.target")).toMatchObject({
        taskId: e.taskId,
        payload: { taskId: boTask, targetEnd: status },
      });
      const messages = e.record().snapshot(e.taskId).messages;
      expect(messages).toHaveLength(1);
      expect(messages[0]?.handedTo).toEqual({
        botId: "bo",
        taskId: boTask,
        state: "open",
        end: status,
      });
    }
  });

  it("#4324: a run cancelled before it began reads as stopped, and a deleted task as gone", () => {
    const e = handing();
    const { boTask, turnId } = e.hand();
    e.ok("turn.stop", { turnId });
    expect(e.record().snapshot(e.taskId).messages[0]?.handedTo).toMatchObject({ end: "stopped" });
    const deleted = e.ok("task.delete", { taskId: boTask });
    expect(deleted.events.find((event) => event.kind === "handoff.target")).toMatchObject({
      taskId: e.taskId,
      payload: { taskId: boTask, targetState: "gone" },
    });
    expect(e.record().snapshot(e.taskId).messages[0]?.handedTo).toEqual({
      botId: "bo",
      taskId: boTask,
      state: "gone",
    });
  });

  it.each(["queued.cancel", "queued.take-back"])(
    "#9447: %s of it before its run began tells the task it came from that it stopped",
    (kind) => {
      const e = handing();
      const { boTask } = e.hand();
      const messageId = e.record().snapshot(boTask).messages[0]!.id;
      expect(told(e.ok(kind, { messageId }).events)).toEqual([
        { taskId: boTask, targetState: "open", targetEnd: "stopped" },
      ]);
      expect(e.record().snapshot(e.taskId).messages[0]?.handedTo).toMatchObject({ end: "stopped" });
      // The person's next message there is that task's own: taken back, it tells nothing here.
      e.ok("message.send", { taskId: boTask, text: "And bed 4?" });
      const own = e.record().snapshot(boTask).messages.at(-1)!.id;
      expect(told(e.ok(kind, { messageId: own }).events)).toEqual([]);
    },
  );

  it("#9447: deleting the other bot before its run began tells the task it came from that it stopped", () => {
    const e = handing();
    const { boTask } = e.hand();
    const removed = e.ok("bot.remove", { botId: "bo", stopWork: true });
    expect(told(removed.events)).toEqual([
      { taskId: boTask, targetState: "open", targetEnd: "stopped" },
    ]);
    expect(e.record().snapshot(e.taskId).messages[0]?.handedTo).toMatchObject({ end: "stopped" });
  });

  it("#9447: a run that fails on a plan's limit stays failed once its message is sent again at the reset", () => {
    clockAt(1000);
    const e = handing();
    const { boTask, turnId } = e.hand();
    e.answer(turnId, null, "failed");
    e.ok("message.at-reset", { taskId: boTask, turnId });
    const handed = () => e.record().snapshot(e.taskId).messages[0]?.handedTo;
    expect(handed()).not.toHaveProperty("end");
    vi.setSystemTime(50_000);
    const payload = { turnId };
    const command = { id: randomUUID(), kind: "message.at-reset.send", payload, at: 50_000 };
    expect(told(e.record().commit(command).events)).toEqual([
      { taskId: boTask, targetState: "open", targetEnd: "failed" },
    ]);
    expect(handed()).toMatchObject({ end: "failed" });
  });

  it("#4324: a retry of its run after a usage limit sends its answer back", async () => {
    const e = handing();
    const { boTask, turnId } = e.hand();
    e.answer(turnId, null, "failed");
    e.ok("turn.retry.schedule", { turnId });
    const report = await retryEffectHandlers(e.record())["turn.retry"]!({
      payload: { turnId },
    } as unknown as Effect);
    expect(report).toBeDefined();
    e.ok(report!.kind, report!.payload);
    const retry = e
      .record()
      .snapshot(boTask)
      .turns.find((turn) => turn.id !== turnId)!;
    // Waiting again, the run has not ended.
    expect(e.record().snapshot(e.taskId).messages[0]?.handedTo).not.toHaveProperty("end");
    e.answer(retry.id, REPLY);
    expect(e.record().snapshot(e.taskId).messages.at(-1)).toMatchObject({
      text: REPLY,
      fromBot: "bo",
      fromTask: boTask,
    });
  });

  it("#4324: read_task shows the task's bot that the person's message went to another bot", async () => {
    const e = handing();
    const { boTask } = e.hand();
    const reading = () =>
      ({ botId: "ada", taskId: e.taskId, record: e.record() }) as unknown as ToolContext;
    // Not given to a turn yet, it is not part of what the task's bot reads.
    const read = await readTask.run({ task_id: e.taskId }, reading());
    expect(JSON.parse(String((read as { text: string }).text)).messages).toEqual([]);
    // Given once to a turn, it reads as the person's message to Bo.
    e.ok("message.send", { taskId: e.taskId, text: "Hi" });
    const next = e.record().snapshot(e.taskId).turns[0]!;
    e.ok("turn.begin", { turnId: next.id, subscriptionId: "codex" });
    const late = e
      .record()
      .view((state) => state.lateReplies(next.id))
      .map((message) => message.id);
    e.ok("turn.hand", { turnId: next.id, told: [], replies: late });
    const again = await readTask.run({ task_id: e.taskId }, reading());
    const [first] = JSON.parse(String((again as { text: string }).text)).messages;
    expect(first).toMatchObject({
      role: "person",
      to_bot: { id: "bo", name: "Bo", task_id: boTask },
    });
  });
  it("#4324: a run that fails on a plan's limit has no end while its retry can still come, and fails once that retry is cancelled", () => {
    clockAt(1000);
    const e = handing();
    const { boTask, turnId } = e.hand();
    e.ok("turn.begin", { turnId, subscriptionId: "codex" });
    const end = e.ok("turn.end", {
      turnId,
      status: "failed",
      failureKind: "usage-limit",
      failureMessage: "The usage limit was reached.",
      resetsAt: 50_000,
    });
    expect(end.events.some((event) => event.kind === "handoff.target")).toBe(false);
    const handed = () => e.record().snapshot(e.taskId).messages[0]?.handedTo;
    expect(handed()).not.toHaveProperty("end");
    e.ok("turn.retry.schedule", { turnId });
    expect(handed()).not.toHaveProperty("end");
    const cancelled = e.ok("turn.retry.cancel", { turnId });
    expect(cancelled.events.find((event) => event.kind === "handoff.target")).toMatchObject({
      taskId: e.taskId,
      payload: { taskId: boTask, targetEnd: "failed" },
    });
    expect(handed()).toMatchObject({ end: "failed" });
  });

  it("#4324: a run that finishes with no words ends with no reply, and nothing comes back", () => {
    const e = handing();
    const { boTask, turnId } = e.hand();
    e.ok("turn.begin", { turnId, subscriptionId: "codex" });
    e.ok("turn.message", { turnId, messageId: randomUUID(), text: " ", whole: true });
    const end = e.ok("turn.end", { turnId, status: "finished" });
    expect(end.events.find((event) => event.kind === "handoff.target")).toMatchObject({
      taskId: e.taskId,
      payload: { taskId: boTask, targetEnd: "no-reply" },
    });
    const messages = e.record().snapshot(e.taskId).messages;
    expect(messages).toHaveLength(1);
    expect(messages[0]?.handedTo).toEqual({
      botId: "bo",
      taskId: boTask,
      state: "open",
      end: "no-reply",
    });
  });

  it("#4324: the copy kept here can be deleted until its task's bot is given it", () => {
    const e = handing();
    const { boTask, kept } = e.hand();
    const gone = e.ok("message.delete", { messageId: kept.id });
    expect(gone.events.map(({ kind, payload }) => ({ kind, payload }))).toEqual([
      { kind: "turn.cancelled", payload: { messageId: kept.id } },
    ]);
    expect(e.record().snapshot(e.taskId).messages).toEqual([]);
    // What went to Bo stays Bo's.
    expect(e.record().snapshot(boTask).messages).toHaveLength(1);

    const given = e.hand();
    e.ok("message.send", { taskId: e.taskId, text: "Hi" });
    const next = e.record().snapshot(e.taskId).turns[0]!;
    e.ok("turn.begin", { turnId: next.id, subscriptionId: "codex" });
    const late = e
      .record()
      .view((state) => state.lateReplies(next.id))
      .map(({ id }) => id);
    e.ok("turn.hand", { turnId: next.id, told: [], replies: late });
    expect(e.refusal("message.delete", { messageId: given.kept.id })).toBe(ALREADY_READ);
  });

  it("#4324: with other late messages, each kind is told in a sentence of its own", () => {
    const e = handing();
    const { kept } = e.hand();
    const { handedTo: _, ...plain } = kept;
    const answer = { ...plain, id: "answer", answers: { turnId: "turn", requestId: "asked" } };
    const note = (replies: (typeof kept)[]) =>
      lateRepliesHandoff(e.record(), { replies, timeZone: "UTC", readRepliesFrom: undefined }) ??
      "";
    expect(note([kept])).toContain(`${HANDED_INTRO} ${HANDED_CLOSE}`);
    const mixed = note([kept, answer]);
    expect(mixed).toContain(`${HANDED_INTRO} ${HANDED_WITH.answers} ${HANDED_CLOSE}`);
    expect(mixed).not.toContain(HANDED_WITH.replies);
  });

  it("#4324: each copy is from who sent it: the owner's makes the other bot's run the owner's, a paired device's doesn't, and the answer is carried from it", () => {
    for (const [from, owner] of [
      [OWNERS, true],
      [PHONES, false],
    ] as const) {
      const e = handing();
      const { boTask, turnId, kept } = e.hand({}, from);
      const said = (id: string) => e.record().view((state) => state.speakerOf(id));
      const person = owner ? expect.any(String) : null;
      const sent = e.record().snapshot(boTask).messages[0]!;
      expect(said(sent.id)).toEqual({ person, allowed: from.allowed });
      expect(said(kept.id)).toEqual({ person, allowed: from.allowed });
      e.ok("turn.begin", { turnId, subscriptionId: "codex" });
      expect(e.record().view((state) => ownerOnly(state, turnId))).toBe(owner);
      e.ok("turn.message", { turnId, messageId: randomUUID(), text: REPLY, whole: true });
      e.ok("turn.end", { turnId, status: "finished" });
      const back = e.record().snapshot(e.taskId).messages.at(-1)!;
      expect(back.fromTask).toBe(boTask);
      expect(said(back.id)).toEqual({ person, allowed: "manage" });
    }
  });

  it("#4324: a new conversation of its task's bot is told the message and its answer once", async () => {
    const e = handing();
    e.ok("message.send", { taskId: e.taskId, text: "The launch is on Friday" });
    const before = e.record().snapshot(e.taskId).turns[0]!.id;
    e.ok("turn.begin", { turnId: before, subscriptionId: "codex" });
    e.ok("turn.hand", { turnId: before, told: [] });
    e.ok("turn.message", { turnId: before, messageId: randomUUID(), text: "Noted.", whole: true });
    e.ok("turn.end", { turnId: before, status: "finished" });
    const { turnId } = e.hand();
    e.answer(turnId, REPLY);
    e.ok("message.send", { taskId: e.taskId, text: "What did Bo find?" });
    const next = e.record().snapshot(e.taskId).turns.at(-1)!.id;

    const agent = new ScriptedAgent({ turns: [[{ type: "say", pieces: ["Bed 3, then."] }]] });
    const runner = createTurnRunner({
      record: e.record(),
      clock: manualClock(),
      live: new Live(),
      agents: new Map([["codex", agent]]),
      resolveBot: async () => ({
        agent: "codex",
        folder: tempDir("hand-to-bot-"),
        subscription: "codex",
        instructions: "Be brief.",
      }),
    });
    try {
      await runner.handlers["turn.start"]!({
        payload: { turnId: next },
        taskId: e.taskId,
      } as unknown as Effect);
    } finally {
      await runner.close();
    }
    const prompt = agent.prompts[0]!;
    for (const words of [ASK, REPLY, "The launch is on Friday", HANDED_INTRO]) {
      expect(prompt.split(words), words).toHaveLength(2);
    }
  });

  it("#4324: archiving the other bot's task with a retry waiting tells it archived and failed in one event, and deleting it tells it gone with no end", async () => {
    clockAt(1000);
    const e = handing();
    const { boTask, turnId } = e.hand();
    e.answer(turnId, null, "failed");
    e.ok("turn.retry.schedule", { turnId });
    const archived = e.ok("task.archive", { taskId: boTask });
    expect(told(archived.events)).toEqual([
      { taskId: boTask, targetState: "archived", targetEnd: "failed" },
    ]);
    expect(e.record().snapshot(e.taskId).messages[0]?.handedTo).toEqual({
      botId: "bo",
      taskId: boTask,
      state: "archived",
      end: "failed",
    });

    const d = handing();
    const second = d.hand();
    d.answer(second.turnId, null, "failed");
    d.ok("turn.retry.schedule", { turnId: second.turnId });
    const report = await retryEffectHandlers(d.record())["turn.retry"]!({
      payload: { turnId: second.turnId },
    } as unknown as Effect);
    d.ok(report!.kind, report!.payload);
    const deleted = d.ok("task.delete", { taskId: second.boTask });
    expect(deleted.events.some((event) => event.kind === "turn.retry.cancelled")).toBe(true);
    expect(told(deleted.events)).toEqual([{ taskId: second.boTask, targetState: "gone" }]);
    expect(d.record().snapshot(d.taskId).messages[0]?.handedTo).toEqual({
      botId: "bo",
      taskId: second.boTask,
      state: "gone",
    });
  });

  it("#4324: a run that fails on a plan's limit with no retry asked for fails once a newer turn starts in its task, and its retry's own turn keeps it open", async () => {
    clockAt(1000);
    const e = handing();
    const { boTask, turnId } = e.hand();
    e.answer(turnId, null, "failed");
    const handed = () => e.record().snapshot(e.taskId).messages[0]?.handedTo;
    expect(handed()).not.toHaveProperty("end");
    const newer = e.ok("message.send", { taskId: boTask, text: "And bed 4?" });
    expect(told(newer.events)).toEqual([
      { taskId: boTask, targetState: "open", targetEnd: "failed" },
    ]);
    expect(handed()).toMatchObject({ end: "failed" });

    const r = handing();
    const first = r.hand();
    r.answer(first.turnId, null, "failed");
    r.ok("turn.retry.schedule", { turnId: first.turnId });
    const report = await retryEffectHandlers(r.record())["turn.retry"]!({
      payload: { turnId: first.turnId },
    } as unknown as Effect);
    const queued = r.ok(report!.kind, report!.payload);
    expect(queued.events.some((event) => event.kind === "turn.queued")).toBe(true);
    expect(told(queued.events)).toEqual([]);
    expect(r.record().snapshot(r.taskId).messages[0]?.handedTo).not.toHaveProperty("end");
  });

  it("#4324: a run that fails on a plan's limit with no retry asked for fails at that limit's reset, which the engine checks then itself, and is told once", async () => {
    clockAt(1000);
    const e = handing();
    const { boTask, turnId } = e.hand();
    e.answer(turnId, null, "failed");
    const db = new DatabaseSync(e.path);
    const checks = db
      .prepare("SELECT payload_json, available_at FROM effects WHERE kind = 'turn.retry.over'")
      .all()
      .map((row) => [JSON.parse(String(row.payload_json)).turnId, row.available_at]);
    db.close();
    expect(checks).toEqual([[turnId, 50_000]]);
    const handed = () => e.record().snapshot(e.taskId).messages[0]?.handedTo;
    expect(handed()).not.toHaveProperty("end");
    vi.setSystemTime(50_000);
    expect(handed()).toMatchObject({ end: "failed" });
    const report = await retryEffectHandlers(e.record())["turn.retry.over"]!({
      payload: { turnId },
    } as unknown as Effect);
    const at = (kind: string, payload: Record<string, unknown>, ms: number) =>
      e.record().commit({ id: randomUUID(), kind, payload, at: ms });
    const over = at(report!.kind, report!.payload, 50_000);
    expect(told(over.events)).toEqual([
      { taskId: boTask, targetState: "open", targetEnd: "failed" },
    ]);
    // Told once: a newer turn after the reset tells nothing more.
    const newer = at("message.send", { taskId: boTask, text: "And bed 4?" }, 50_001);
    expect(newer.receipt.status).toBe("accepted");
    expect(told(newer.events)).toEqual([]);
  });

  it("#6802: the answer names the message it is in the other bot's task, live, after later runs that say the same and after a restart", () => {
    const e = handing();
    const first = e.hand();
    const second = e.hand();
    /** What a run of Bo's said last, by its id in Bo's task. */
    const saidIn = (boTask: string, turnId: string) =>
      e
        .record()
        .snapshot(boTask)
        .messages.find((message) => message.turnId === turnId)!.id;
    /** The answers in Ada's task, each with the task and the message it came from. */
    const answers = () =>
      e
        .record()
        .snapshot(e.taskId)
        .messages.filter((message) => message.fromTask !== undefined)
        .map(({ text, fromBot, fromTask, fromMessage }) => [text, fromBot, fromTask, fromMessage]);
    const live: unknown[] = [];
    for (const { boTask, turnId } of [first, second]) {
      e.ok("turn.begin", { turnId, subscriptionId: "codex" });
      e.ok("turn.message", { turnId, messageId: randomUUID(), text: REPLY, whole: true });
      const back = e
        .ok("turn.end", { turnId, status: "finished" })
        .events.find((event) => event.kind === "message.sent")!;
      expect(back.taskId).toBe(e.taskId);
      expect(back.payload.messageId).not.toBe(back.payload.fromMessage);
      live.push([REPLY, "bo", boTask, back.payload.fromMessage]);
    }
    const named = [first, second].map(({ boTask, turnId }) => [
      REPLY,
      "bo",
      boTask,
      saidIn(boTask, turnId),
    ]);
    expect(live).toEqual(named);
    expect(answers()).toEqual(named);
    // Bo says the very same again there, of something else.
    e.ok("message.send", { taskId: first.boTask, text: "And once more?" });
    e.answer(e.record().snapshot(first.boTask).turns.at(-1)!.id, REPLY);
    expect(answers()).toEqual(named);
    e.reopen();
    expect(answers()).toEqual(named);
  });

  it("#6802: of an answer after progress notes it names the first message of the answer, and of a retry's the retry's", async () => {
    const e = handing();
    const { boTask, turnId } = e.hand();
    e.answer(turnId, "Checking bed 3.", "failed");
    e.ok("turn.retry.schedule", { turnId });
    const report = await retryEffectHandlers(e.record())["turn.retry"]!({
      payload: { turnId },
    } as unknown as Effect);
    e.ok(report!.kind, report!.payload);
    const retry = e
      .record()
      .snapshot(boTask)
      .turns.find((turn) => turn.id !== turnId)!.id;
    e.ok("turn.begin", { turnId: retry, subscriptionId: "codex" });
    const [note, answer, more] = [randomUUID(), randomUUID(), randomUUID()];
    e.ok("turn.message", { turnId: retry, messageId: note, text: "Looking.", whole: true });
    e.ok("turn.progress", { turnId: retry, messageIds: [note], progress: true });
    e.ok("turn.message", { turnId: retry, messageId: answer, text: REPLY, whole: true });
    e.ok("turn.message", { turnId: retry, messageId: more, text: "Bed 4 too.", whole: true });
    e.ok("turn.end", { turnId: retry, status: "finished" });
    expect(e.record().snapshot(e.taskId).messages.at(-1)).toMatchObject({
      fromTask: boTask,
      fromMessage: answer,
    });
  });

  it("#6802: once the message is gone from the other bot's task the answer names none, and nothing stands in for it", () => {
    const e = handing();
    const { boTask, turnId } = e.hand();
    e.answer(turnId, REPLY);
    e.ok("message.send", { taskId: boTask, text: "And once more?" });
    e.answer(e.record().snapshot(boTask).turns.at(-1)!.id, REPLY);
    e.raw("DELETE FROM messages WHERE turn_id = ? AND role = 'bot'", turnId);
    e.reopen();
    const back = e.record().snapshot(e.taskId).messages.at(-1)!;
    expect(back).toMatchObject({ text: REPLY, fromTask: boTask });
    expect(back).not.toHaveProperty("fromMessage");
  });

  it("#4324: read_task gives whole the answer of the retry that gave it, not the words of the attempt that failed", async () => {
    const e = handing();
    for (const id of ["ada", "bo"]) e.raw("UPDATE bots SET works_on = 'studio' WHERE id = ?", id);
    const { boTask, turnId } = e.hand();
    e.answer(turnId, "Checking bed 3.", "failed");
    e.ok("turn.retry.schedule", { turnId });
    const report = await retryEffectHandlers(e.record())["turn.retry"]!({
      payload: { turnId },
    } as unknown as Effect);
    e.ok(report!.kind, report!.payload);
    const retry = e
      .record()
      .snapshot(boTask)
      .turns.find((turn) => turn.id !== turnId)!;
    const long = Array.from({ length: 600 }, (_, i) => `Bed ${i} is pH 6.1.`).join(" ");
    e.answer(retry.id, long);
    const back = e.record().snapshot(e.taskId).messages.at(-1)!;
    expect(back.fromTask).toBe(boTask);
    expect(back.text.endsWith("…")).toBe(true);
    e.ok("message.send", { taskId: e.taskId, text: "What did Bo find?" });
    const next = e.record().snapshot(e.taskId).turns[0]!;
    e.ok("turn.begin", { turnId: next.id, subscriptionId: "codex" });
    const late = e
      .record()
      .view((state) => state.lateReplies(next.id))
      .map((message) => message.id);
    e.ok("turn.hand", { turnId: next.id, told: [], replies: late });
    const context = {
      botId: "ada",
      taskId: e.taskId,
      record: e.record(),
      elsewhere: true,
      turnId: next.id,
    } as unknown as ToolContext;
    const read = await readTask.run({ message_id: back.id, offset: 0 }, context);
    const [whole] = JSON.parse(String((read as { text: string }).text)).messages;
    expect(whole.text).toBe(long);
  });

  it("#4324: a run that only sends a file with a caption ends with no reply, and the caption doesn't come back", () => {
    const e = handing();
    const { boTask, turnId } = e.hand();
    e.ok("turn.begin", { turnId, subscriptionId: "codex" });
    e.ok("file.send", {
      taskId: boTask,
      name: "bed-3.csv",
      type: "text/csv",
      size: 12,
      hash: "a".repeat(64),
      caption: "The numbers for bed 3.",
    });
    const end = e.ok("turn.end", { turnId, status: "finished" });
    expect(told(end.events)).toEqual([
      { taskId: boTask, targetState: "open", targetEnd: "no-reply" },
    ]);
    const messages = e.record().snapshot(e.taskId).messages;
    expect(messages).toHaveLength(1);
    expect(messages[0]?.handedTo).toMatchObject({ end: "no-reply" });
  });

  it("#4324: a run that hands its work on to a task it started ends with no reply, also when a restart finds it so", () => {
    for (const ending of ["end", "recover"] as const) {
      const e = handing();
      const { boTask, turnId } = e.hand();
      e.ok("turn.begin", { turnId, subscriptionId: "codex" });
      e.ok("task.start", {
        botId: "bo",
        text: "Check bed 3 again.",
        handoff: "task",
        startedBy: { botId: "bo", taskId: boTask, turnId, tool: "start_task" },
      });
      const ended =
        ending === "end"
          ? e.ok("turn.end", { turnId, status: "finished", delegated: true })
          : e.ok("turns.recover", {});
      const own = ended.events.find(
        (event) => event.kind === "turn.ended" && event.payload.turnId === turnId,
      );
      expect(own?.payload).toMatchObject({ status: "finished" });
      expect(
        told(ended.events).filter((payload) => payload.taskId === boTask),
        ending,
      ).toEqual([{ taskId: boTask, targetState: "open", targetEnd: "no-reply" }]);
      expect(e.record().snapshot(e.taskId).messages[0]?.handedTo).toMatchObject({
        end: "no-reply",
      });
    }
  });
});

describe("offering it (#4324)", () => {
  it("#4324: the welcome says the engine takes it, and it needs operate", async () => {
    const { port } = await serve(testRecord());
    const peer = await connect(port);
    peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: SECRET });
    // Room inside for what more it carries, as files will.
    expect(await peer.next()).toMatchObject({ t: "welcome", handTo: {} });
    expect(COMMAND_SCOPES["task.handTo"]).toBe("operate");
  });
});

describe("the migration that keeps a person's hand-offs (#4324)", () => {
  it("#4324: every hand-off made before stays as it was, and no message before says it was handed", () => {
    const path = recordPath();
    const before = testRecord(path, { newId: randomUUID });
    const taskId = String(
      before.commit({
        id: randomUUID(),
        kind: "task.create",
        payload: { botId: "bot-1", text: "Hello" },
        at: 1,
      }).events[0]?.taskId,
    );
    before.close();
    const db = new DatabaseSync(path);
    db.exec(`
      ${BEFORE_HAND_TO}
      INSERT INTO handoffs (task_id, source_task_id, source_turn_id, tool, bot_id, turn_id, stop, reply_back)
        VALUES ('first', '${taskId}', 'turn-1', 'message_bot', 'bo', 'bo-turn', 'pending', 2),
               ('second', '${taskId}', 'turn-1', 'start_task', 'bot-1', NULL, NULL, 1);
      UPDATE meta SET value = '95' WHERE key = 'schema_version';
    `);
    db.close();
    const record = testRecord(path, { newId: randomUUID });
    onTestFinished(() => record.close());
    expect(record.view((state) => state.handoffsOf("turn-1"))).toEqual([
      expect.objectContaining({
        taskId: "first",
        tool: "message_bot",
        sourceTurnId: "turn-1",
        stop: "pending",
        replyLate: true,
      }),
      expect.objectContaining({ taskId: "second", tool: "start_task", replyBack: true }),
    ]);
    expect(record.snapshot(taskId).messages[0]).not.toHaveProperty("handedTo");
  });
});

it("#8156: starting at an earlier reply keeps both sides up to it across restart, once, without starting a run", () => {
  const e = handing();
  const { taskId } = e;
  const say = (text: string, quote?: string) => {
    const quotes = quote
      ? [{ messageId: quote, at: 0, text: "Answer", comment: "Why?" }]
      : undefined;
    const sent = e.ok("message.send", { taskId, text, quotes }, OWNERS);
    e.answer(String(sent.events[0]!.payload.startsTurn), "Answer to " + text);
    return e.record().snapshot(taskId).messages.at(-1)!.id;
  };
  const first = say("First topic");
  const messageId = say("Second topic", first);
  say("Later topic");
  const before = e.record().snapshot(taskId);
  const command = {
    id: randomUUID(),
    kind: "task.branch",
    payload: { taskId, messageId },
    at: 2000,
    from: OWNERS,
  };
  const made = e.record().commit(command).receipt.made;
  const key = made[0]!;
  expect(e.record().snapshot(taskId).messages).toEqual(before.messages);
  e.reopen();
  expect(e.record().commit(command)).toMatchObject({ committed: false, receipt: { made } });
  const copy = e.record().snapshot(key);
  expect(copy).toMatchObject({
    task: { botId: "ada", status: "idle" },
    turns: [],
    requests: [],
    items: [],
  });
  expect(copy.messages[2]?.quotes?.[0]?.messageId).toBe(copy.messages[1]?.id);
  const words = before.messages.slice(0, 4).map((m) => m.text);
  expect(copy.messages.slice(0, -1).map((m) => m.text)).toEqual(words);
  expect(copy.messages.at(-1)?.line).toMatchObject({
    kind: "branched-from",
    taskId,
    messageId,
    earlier: false,
  });
  for (const person of copy.messages.filter((m) => m.role === "person"))
    expect(e.record().view((state) => state.given(person.id))).toBe(true);
  const next = e.ok("message.send", { taskId: key, text: "Follow up" }, OWNERS).receipt.made[0]!;
  const handoff = taskHandoff(e.record(), {
    taskId: key,
    before: next,
    timeZone: "UTC",
    readTask: true,
  });
  expect(handoff).toContain(
    "The person started this task from an earlier reply of yours. The conversation up to that reply follows. Their next message starts the work here.",
  );
  for (const text of words) expect(handoff).toContain("\n" + text);
  expect(handoff).not.toMatch(/Later topic|Follow up/);
  expect(e.record().snapshot(taskId).messages).toEqual(before.messages);
  const source = () =>
    e
      .record()
      .snapshot(key)
      .messages.find((m) => m.line)?.line;
  e.ok("task.rename", { taskId, title: "New name" });
  expect(source()).toMatchObject({ title: "New name", state: "open" });
  e.ok("task.archive", { taskId });
  expect(source()).toMatchObject({ state: "archived" });
  e.ok("task.delete", { taskId });
  expect(source()).toMatchObject({ state: "gone" });
});

it("#8156: a branch keeps copies of files on both sides but no private answer, question or approval", () => {
  const e = handing();
  const { taskId } = e;
  const file = { taskId, type: "text/plain", size: 1, hash: "a".repeat(64) };
  const first = e.ok("file.put", { ...file, name: "input.txt" }).receipt.made[0]!;
  const sent = e.ok("message.send", { taskId, text: "Read this", files: [first] }, OWNERS);
  const turnId = String(sent.events[0]!.payload.startsTurn);
  e.ok("turn.begin", { turnId, subscriptionId: "codex" });
  e.ok("turn.hand", { turnId, told: [] });
  e.ok("turn.request", {
    turnId,
    requestId: "q",
    kind: "question",
    prompt: "Which?",
    secret: true,
    status: "open",
    options: [],
  });
  e.ok("request.answer", { turnId, requestId: "q", answer: { text: "Private sample" } }, OWNERS);
  e.ok("turn.request", {
    turnId,
    requestId: "a",
    kind: "approval",
    prompt: "Proceed?",
    status: "open",
    options: [{ id: "decline", label: "Decline" }],
  });
  e.ok("request.answer", { turnId, requestId: "a", answer: { optionId: "decline" } }, OWNERS);
  e.ok("file.send", { ...file, turnId, name: "result.txt" });
  const messageId = randomUUID();
  e.ok("turn.message", { turnId, messageId, text: "Done", whole: true });
  expect(e.refusal("task.branch", { taskId, messageId })).toContain("finished reply");
  e.ok("turn.end", { turnId, status: "finished" });
  const key = e.ok("task.branch", { taskId, messageId }).receipt.made[0]!;
  e.ok("task.delete", { taskId });
  const copy = e.record().snapshot(key);
  expect(copy.requests).toEqual([]);
  expect(JSON.stringify(copy)).not.toContain("Private sample");
  expect(copy.messages[0]?.files[0]).toMatchObject({
    name: "input.txt",
    id: expect.not.stringMatching(first),
  });
  expect(copy.messages[1]?.file?.name).toBe("result.txt");
});

it("#8156: a team chat and a conversation from Slack or Discord cannot become ordinary tasks", () => {
  const e = handing();
  const teamId = e.ok("botTeam.create", {
    name: "Garden",
    goal: "Grow food",
    leadBotId: "ada",
    members: [
      { botId: "ada", role: "Plan" },
      { botId: "bo", role: "Dig" },
    ],
  }).receipt.made[0]!;
  const chat = e.ok("botTeam.chat", { teamId }).receipt.made[0]!;
  expect(e.refusal("task.branch", { taskId: chat, messageId: "none" })).toContain("team chat");
  const { taskId } = e;
  const sent = e.ok("message.send", { taskId, text: "Hello" });
  e.answer(String(sent.events[0]!.payload.startsTurn), "Hi");
  const messageId = e.record().snapshot(taskId).messages.at(-1)!.id;
  for (const service of ["slack", "discord"]) {
    e.raw("UPDATE messages SET via = ? WHERE task_id = ? AND role = 'person'", service, taskId);
    expect(e.refusal("task.branch", { taskId, messageId })).toContain("Slack or Discord");
  }
});

it("#8156: a long conversation leaves the oldest messages behind and says so", () => {
  const e = handing();
  const { taskId } = e;
  e.raw(
    `WITH RECURSIVE older(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM older WHERE n < 200)
     INSERT INTO messages (id,task_id,role,text,status,created_at,ordinal,handed_at)
     SELECT 'old-'||n, ?, 'person', 'Topic '||n, 'whole', n, n, n FROM older`,
    taskId,
  );
  const sent = e.ok("message.send", { taskId, text: "Latest topic" }, OWNERS);
  e.answer(String(sent.events[0]!.payload.startsTurn), "Latest answer");
  const messageId = e.record().snapshot(taskId).messages.at(-1)!.id;
  const key = e.ok("task.branch", { taskId, messageId }).receipt.made[0]!;
  const copy = e.record().snapshot(key).messages;
  expect(copy[0]?.text).toBe("Topic 5");
  expect(copy.at(-2)?.text).toBe("Latest answer");
  expect(copy.at(-1)?.line).toMatchObject({ kind: "branched-from", earlier: true });
});

function conversation() {
  const e = handing();
  const { taskId } = e;
  const say = (text: string, status = "finished") => {
    const sent = e.ok("message.send", { taskId, text }, OWNERS);
    const turnId = String(sent.events[0]!.payload.startsTurn);
    e.answer(turnId, "Reply to " + text, status);
    return { turnId, reply: e.record().snapshot(taskId).messages.at(-1)! };
  };
  const branch = (messageId: string, from = taskId) =>
    e.ok("task.branch", { taskId: from, messageId }, OWNERS).receipt.made[0]!;
  return { ...e, say, branch };
}

it.each(["unproven", "read_unproven", "read_service", "used_account"] as const)(
  "#8156: a branch keeps the chat rules for %s through deletion and restart without repeating a run",
  (mark) => {
    const e = conversation();
    const { taskId } = e;
    const { reply, turnId } = e.say("Check the plan");
    const owner = e.record().view((state) => state.ownerPerson())!;
    expect(owner).toBeTruthy();
    expect(e.record().view((state) => state.allFrom(taskId, owner))).toBe(true);
    if (mark === "unproven")
      e.raw(
        "UPDATE messages SET by_client = 0, unproven = 1 WHERE task_id = ? AND role = 'person'",
        taskId,
      );
    else
      e.record().viewMarking((_, keep) => keep(turnId, mark, mark === "read_unproven" ? 3 : true));
    const proven = mark === "used_account";
    expect(e.record().view((state) => state.allFrom(taskId, owner))).toBe(proven);
    const first = e.branch(reply.id);
    e.ok("task.delete", { taskId });
    const next = e.branch(e.record().snapshot(first).messages[1]!.id, first);
    e.ok("task.delete", { taskId: first });
    e.reopen();
    expect(e.record().view((state) => state.allFrom(next, owner))).toBe(proven);
    const rebuilt = handing();
    const db = new DatabaseSync(rebuilt.path);
    try {
      for (const event of e.record().eventsAfter(0, { taskId: next }))
        PROJECTORS[event.kind]!(db, event, {});
    } finally {
      db.close();
    }
    expect(rebuilt.record().view((state) => state.allFrom(next, state.ownerPerson()!))).toBe(
      proven,
    );
    const sent = e.ok("message.send", { taskId: next, text: "Continue" }, OWNERS);
    const running = String(sent.events[0]!.payload.startsTurn);
    e.ok("turn.begin", { turnId: running, subscriptionId: "codex" });
    expect(e.record().view((state) => allFromConnector(state, next, running, owner))).toBe(proven);
    expect(e.record().view((state) => state.usedAccount(running))).toBe(false);
    expect(e.record().view((state) => state.readOthers(running))).toBeUndefined();
    expect(e.record().view((state) => state.readService(running))).toBe(false);
    if (mark === "unproven") {
      const copy = e.record().snapshot(next).messages[0]!;
      expect(
        e
          .record()
          .view((state) => state.branchMessages(next, copy.ordinal, -1, 1)[0]?.speaker.unproven),
      ).toBe(true);
    }
  },
);

it("#8156: the first handover in a branch respects a reset in an imported conversation", () => {
  const e = conversation();
  const old = e.say("Old topic").reply;
  e.raw("UPDATE tasks SET imported = 1, source = 'openclaw:example' WHERE id = ?", e.taskId);
  e.raw(
    "INSERT OR REPLACE INTO meta (key,value) VALUES ('begun_anew',?)",
    JSON.stringify({ [e.taskId]: old.ordinal }),
  );
  const recent = e.say("New topic").reply;
  const source = taskHandoff(e.record(), {
    taskId: e.taskId,
    before: "next",
    timeZone: "UTC",
    readTask: true,
  });
  expect(source).toContain(recent.text);
  expect(source).not.toContain(old.text);
  const key = e.branch(recent.id);
  const next = e.ok("message.send", { taskId: key, text: "Continue" }, OWNERS).receipt.made[0]!;
  const history = taskHandoff(e.record(), {
    taskId: key,
    before: next,
    timeZone: "UTC",
    readTask: true,
  });
  expect(history).toContain(recent.text);
  expect(history).not.toContain(old.text);
  expect(e.refusal("task.branch", { taskId: e.taskId, messageId: old.id })).toBeTruthy();
});

it("#8156: a failed run's answer never becomes a finished reply in a new task", () => {
  const e = conversation();
  const failed = e.say("Interrupted", "failed").reply;
  expect(e.refusal("task.branch", { taskId: e.taskId, messageId: failed.id })).toContain(
    "finished reply",
  );
  const key = e.branch(e.say("Later").reply.id);
  expect(
    e
      .record()
      .snapshot(key)
      .messages.map((m) => m.text),
  ).not.toContain(failed.text);
});

it("#8156: an omitted writer still counts against the branch's use of a connected account", () => {
  const e = conversation();
  const { taskId } = e;
  const { reply } = e.say("Check");
  e.raw(
    `INSERT INTO messages (id,task_id,role,text,status,created_at,ordinal,person_id,allowed,from_task)
    VALUES ('other',?,'person','Elsewhere','sent',1,0,'guest','operate','elsewhere')`,
    taskId,
  );
  const key = e.branch(reply.id);
  const owner = e.record().view((state) => state.ownerPerson())!;
  expect(
    e
      .record()
      .snapshot(key)
      .messages.map((m) => m.text),
  ).not.toContain("Elsewhere");
  expect(e.record().view((state) => state.allFrom(key, owner))).toBe(false);
  expect(e.record().view((state) => state.peopleIn(key))).toContain("several");
  expect(e.record().view((state) => state.membersIn(key))).toContain("several");
});

it("#8156: a message still waiting for its own run stays out of a branch even with an earlier handover mark", () => {
  const e = conversation();
  const { taskId } = e;
  const { turnId } = e.say("Still waiting");
  const { reply } = e.say("Already answered");
  e.raw("UPDATE turns SET status = 'queued' WHERE id = ?", turnId);
  const source = taskHandoff(e.record(), {
    taskId,
    before: "next",
    timeZone: "UTC",
    readTask: true,
  });
  expect(source).not.toContain("\nStill waiting");
  const key = e.branch(reply.id);
  expect(
    e
      .record()
      .snapshot(key)
      .messages.some((message) => message.text === "Still waiting"),
  ).toBe(false);
});

it.each(["read_service", "read_unproven", "used_account"] as const)(
  "#8156: a branch waits for an active run with %s to finish",
  (mark) => {
    const e = conversation();
    const { taskId } = e;
    const { reply } = e.say("Earlier");
    const sent = e.ok("message.send", { taskId, text: "Now" }, OWNERS);
    const turnId = String(sent.events[0]!.payload.startsTurn);
    e.ok("turn.begin", { turnId, subscriptionId: "codex" });
    e.record().viewMarking((_, keep) => keep(turnId, mark, mark === "read_unproven" ? 3 : true));
    expect(e.refusal("task.branch", { taskId, messageId: reply.id })).toContain("finish");
    e.ok("turn.end", { turnId, status: "finished" });
    expect(e.branch(reply.id)).toBeTruthy();
  },
);

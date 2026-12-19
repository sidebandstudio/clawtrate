// What a restart did to a turn, as the engine client folds it into its run (`Run.recovery`): from
// the turn's kept summary alone, on a snapshot (a reload, another device), live, and on an earlier
// page; never from any words. A live stream belongs to its attempt.
import type { Run } from "@clawtrate/core";
import type { StoredEvent, Task, TurnRecovery } from "@clawtrate/engine/wire";
import { describe, expect, it } from "vitest";
import {
  applyEvents,
  applyLive,
  fromSnapshot,
  withEarlier,
  type TaskRecord,
} from "../src/fold/record.ts";
import { transcriptOf } from "../src/fold/transcript.ts";

const TASK = "task-1";
const AT = 1_795_000_000_000;

const task: Task = {
  id: TASK,
  botId: "otto",
  title: "Thumbnail cache",
  status: "idle",
  waitingFor: null,
  agentSessionId: null,
  agentSubscription: null,
  titleSource: "first-message",
  pinned: false,
  unread: false,
  archivedAt: null,
  startedBy: null,
  isMain: false,
  model: null,
  effort: null,
  fast: null,
  fastUnavailable: false,
  createdAt: AT,
  updatedAt: AT,
  lastSequence: 0,
};

const UNKNOWN: TurnRecovery = {
  generation: 1,
  outcome: "unknown",
  at: AT + 1000,
  action: true,
  boundary: { item: 1 },
};

let sequence = 0;
const event = (kind: string, payload: Record<string, unknown>): StoredEvent => ({
  sequence: ++sequence,
  eventId: `e${sequence}`,
  commandId: `c${sequence}`,
  taskId: TASK,
  kind,
  occurredAt: AT + sequence,
  payload,
});

const empty = () =>
  fromSnapshot({
    t: "task.snapshot",
    taskId: TASK,
    sequence: 0,
    task,
    messages: [],
    turns: [],
    items: [],
    requests: [],
    earlier: false,
  } as never);

/** Otto's turn up to the restart: the person's message, a reply and an action, as events. */
function begun(text = "Clearing them now.") {
  sequence = 0;
  return applyEvents(empty(), [
    event("message.sent", {
      messageId: "m1",
      role: "person",
      text: "Clear the old thumbnails.",
      ordinal: 1,
      startsTurn: "u1",
    }),
    event("turn.began", { turnId: "u1", canSteer: false }),
    event("bot.message", { messageId: "u1/r1", turnId: "u1", text, status: "whole", ordinal: 2 }),
    event("item.changed", {
      turnId: "u1",
      itemId: "c1",
      kind: "command",
      status: "running",
      title: "rm -r thumbs",
      ordinal: 1,
    }),
  ]);
}

/** The record as a snapshot holds it: a reload, or another device. */
const reloaded = (record: TaskRecord): TaskRecord =>
  fromSnapshot({
    t: "task.snapshot",
    taskId: TASK,
    sequence: record.sequence,
    task,
    messages: record.messages,
    turns: record.turns,
    items: record.items,
    requests: record.requests,
    earlier: false,
  } as never);

const runOf = (record: TaskRecord): Run =>
  transcriptOf(TASK, record, AT, undefined, [{ id: "otto", name: "Otto" }], {}).runs[0]!;

const endedUnknown = () =>
  applyEvents(begun(), [
    event("turn.ended", {
      turnId: "u1",
      status: "stopped",
      failureKind: "engine-restarted",
      recovery: UNKNOWN,
    }),
  ]);

describe("a run's recovery", () => {
  it("comes live with the turn's end, and a reload or another device reads it the same", () => {
    expect(runOf(begun()).recovery).toBeUndefined();
    const live = endedUnknown();
    expect(runOf(live).recovery).toEqual({
      outcome: "unknown",
      action: true,
      target: { kind: "step", id: "c1" },
    });
    expect(runOf(reloaded(live)).recovery).toEqual(runOf(live).recovery);
  });

  it("reads resumed only once the engine says its agent took it, before and after a reload, and keeps it at the end", () => {
    const running = begun();
    expect(runOf(reloaded(running)).recovery).toBeUndefined();
    const resumed = { generation: 2, outcome: "resumed", at: AT + 50 };
    const took = applyEvents(running, [
      event("turn.recovery", { turnId: "u1", recovery: resumed }),
    ]);
    expect(runOf(took).recovery).toMatchObject({ outcome: "resumed" });
    expect(runOf(reloaded(took)).recovery).toEqual(runOf(took).recovery);
    const ended = applyEvents(took, [event("turn.ended", { turnId: "u1", status: "finished" })]);
    expect(runOf(ended).recovery).toEqual(runOf(took).recovery);
  });

  it("says where the attempt its agent took begins: its first reply, live, on a reload and on an earlier page", () => {
    sequence = 0;
    const reply = (part: number) =>
      event("bot.message", {
        messageId: `u1~2/r${part}`,
        turnId: "u1",
        text: `Part ${part}.`,
        status: "whole",
        ordinal: part + 1,
      });
    const live = applyEvents(empty(), [
      event("message.sent", {
        messageId: "m1",
        role: "person",
        text: "Go",
        ordinal: 1,
        startsTurn: "u1",
      }),
      event("turn.began", { turnId: "u1", canSteer: false }),
      event("turn.recovery", {
        turnId: "u1",
        recovery: { generation: 2, outcome: "resumed", at: AT },
      }),
      reply(1),
      reply(2),
    ]);
    const first = { outcome: "resumed", target: { kind: "reply", id: "u1~2/r1" } };
    expect(runOf(live).recovery).toEqual(first);
    // While it still writes a third.
    const writing = applyLive(live, {
      taskId: TASK,
      turnId: "u1",
      messageId: "u1~2/r3",
      text: "Part",
    });
    expect(runOf(writing).recovery).toEqual(first);
    const ended = applyEvents(live, [event("turn.ended", { turnId: "u1", status: "finished" })]);
    expect(runOf(ended).recovery).toEqual(first);
    expect(runOf(reloaded(ended)).recovery).toEqual(first);
    const joined = withEarlier({ ...empty(), sequence: ended.sequence }, {
      messages: ended.messages,
      turns: ended.turns,
      items: ended.items,
      requests: ended.requests,
      earlier: false,
    } as never);
    expect(runOf(joined).recovery).toEqual(first);
  });

  it("takes Review work to the reply where the work stood, the second of two, and to an action, never thinking", () => {
    sequence = 0;
    const record = applyEvents(empty(), [
      event("message.sent", {
        messageId: "m1",
        role: "person",
        text: "Go",
        ordinal: 1,
        startsTurn: "u1",
      }),
      event("turn.began", { turnId: "u1", canSteer: false }),
      event("bot.message", {
        messageId: "u1/r1",
        turnId: "u1",
        text: "One.",
        status: "whole",
        ordinal: 2,
      }),
      event("bot.message", {
        messageId: "u1/r2",
        turnId: "u1",
        text: "Two.",
        status: "whole",
        ordinal: 3,
      }),
      event("turn.ended", {
        turnId: "u1",
        status: "stopped",
        failureKind: "engine-restarted",
        recovery: { generation: 1, outcome: "unknown", at: AT, boundary: { message: 3 } },
      }),
    ]);
    expect(runOf(record).recovery?.target).toEqual({ kind: "reply", id: "u1/r2" });
    expect(runOf(reloaded(record)).recovery?.target).toEqual({ kind: "reply", id: "u1/r2" });
    sequence = 0;
    const thought = applyEvents(empty(), [
      event("message.sent", {
        messageId: "m1",
        role: "person",
        text: "Go",
        ordinal: 1,
        startsTurn: "u1",
      }),
      event("turn.began", { turnId: "u1", canSteer: false }),
      event("item.changed", {
        turnId: "u1",
        itemId: "c1",
        kind: "command",
        status: "completed",
        title: "ls",
        ordinal: 1,
      }),
      event("item.changed", {
        turnId: "u1",
        itemId: "t2",
        kind: "thinking",
        status: "running",
        title: "Hm",
        ordinal: 2,
      }),
      event("turn.ended", {
        turnId: "u1",
        status: "stopped",
        failureKind: "engine-restarted",
        // As a record from before thinking was left out of where work stood keeps it.
        recovery: { generation: 1, outcome: "unknown", at: AT, boundary: { item: 2 } },
      }),
    ]);
    expect(runOf(thought).recovery?.target).toEqual({ kind: "step", id: "c1" });
  });

  it("marks only the approvals the restart closed", () => {
    sequence = 0;
    const approval = (requestId: string) =>
      event("request.changed", {
        turnId: "u1",
        requestId,
        kind: "approval",
        prompt: "Do the thing?",
        options: [
          { id: "approved", label: "Allow" },
          { id: "denied", label: "Decline" },
        ],
        status: "open",
      });
    const record = applyEvents(empty(), [
      event("message.sent", {
        messageId: "m1",
        role: "person",
        text: "Go",
        ordinal: 1,
        startsTurn: "u1",
      }),
      event("turn.began", { turnId: "u1", canSteer: false }),
      approval("r1"),
      event("request.closed", { turnId: "u1", requestId: "r1" }),
      approval("r2"),
      event("turn.ended", {
        turnId: "u1",
        status: "stopped",
        failureKind: "engine-restarted",
        recovery: { generation: 1, outcome: "unknown", at: AT },
      }),
    ]);
    const reasons = (held: TaskRecord) =>
      transcriptOf(TASK, held, AT, undefined, [], {}).approvals.map((card) => card.reason);
    expect(reasons(record)).toEqual([null, "engine-restarted"]);
    expect(reasons(reloaded(record))).toEqual([null, "engine-restarted"]);
    // Closed by a person's Stop: ordinary.
    sequence = 0;
    const stopped = applyEvents(empty(), [
      event("message.sent", {
        messageId: "m1",
        role: "person",
        text: "Go",
        ordinal: 1,
        startsTurn: "u1",
      }),
      event("turn.began", { turnId: "u1", canSteer: false }),
      approval("r1"),
      event("turn.ended", { turnId: "u1", status: "stopped" }),
    ]);
    expect(reasons(stopped)).toEqual([null]);
  });

  it("holds on a turn joined from an earlier page", () => {
    const whole = endedUnknown();
    const joined = withEarlier({ ...empty(), sequence: whole.sequence }, {
      messages: whole.messages,
      turns: whole.turns,
      items: whole.items,
      requests: whole.requests,
      earlier: false,
    } as never);
    expect(runOf(joined).recovery).toMatchObject({
      outcome: "unknown",
      target: { kind: "step", id: "c1" },
    });
  });

  it("is never read from words: a reply, or a person, writing a restart's sentence gives none", () => {
    for (const text of [
      "Otto couldn't continue after the engine restarted.",
      "Otto picked up where it left off after the engine restarted.",
      "Otto stopped when Clawtrate restarted.",
    ]) {
      const record = applyEvents(begun(text), [
        event("message.sent", { messageId: "m2", role: "person", text, ordinal: 3 }),
        event("turn.ended", { turnId: "u1", status: "finished" }),
      ]);
      expect(runOf(record).recovery).toBeUndefined();
      expect(runOf(record).restarted).toBeUndefined();
    }
  });

  it("drops a summary of an unknown shape", () => {
    const record = applyEvents(begun(), [
      event("turn.ended", {
        turnId: "u1",
        status: "stopped",
        failureKind: "engine-restarted",
        recovery: { generation: 1, outcome: "maybe", at: AT },
      }),
    ]);
    expect(runOf(record).recovery).toBeUndefined();
    expect(runOf(record).restarted).toBe(true);
  });
});

describe("a live stream", () => {
  it("belongs to its attempt: an earlier attempt's text never stays once a put-back turn begins again", () => {
    sequence = 0;
    const running = applyEvents(empty(), [
      event("message.sent", {
        messageId: "m1",
        role: "person",
        text: "Go",
        ordinal: 1,
        startsTurn: "u1",
      }),
      event("turn.began", { turnId: "u1", canSteer: false }),
    ]);
    const first = applyLive(running, {
      taskId: TASK,
      turnId: "u1",
      messageId: "u1/a",
      text: "Earlier attempt's words",
    });
    expect(Object.keys(first.live)).toEqual(["u1/a"]);
    const again = applyEvents(first, [event("turn.resumed", { turnId: "u1", generation: 2 })]);
    expect(again.live).toEqual({});
    const fresh = applyLive(again, {
      taskId: TASK,
      turnId: "u1",
      messageId: "u1~2/a",
      text: "New attempt's words",
    });
    expect(Object.keys(fresh.live)).toEqual(["u1~2/a"]);
  });
});

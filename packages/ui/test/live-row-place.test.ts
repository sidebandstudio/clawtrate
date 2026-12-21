// A turn's own rows and its live row stay together, in their order, above the next run's message
// (#2485): a routine's or another bot's message queued behind it, or one whose run has ended. Its
// reply, a message it finished mid-turn and a steer into it never move under a later run's message,
// live, at its end, or when the task is opened again. Drawn from the engine client's fold of the
// task's events, by run and state, never by words. Every name and text is invented.

import type { Bot, Task, Transcript } from "@clawtrate/core";
import { isValidElement, type ReactNode } from "react";
import { describe, expect, it } from "vitest";
import { applyEvents, fromSnapshot, type TaskRecord } from "../../engine-client/src/fold/record.ts";
import { transcriptOf } from "../../engine-client/src/fold/transcript.ts";
import { buildLive } from "../src/Conversation.tsx";

type StoredEvent = Parameters<typeof applyEvents>[1][number];
type EngineTask = Parameters<typeof fromSnapshot>[0]["task"];

const TASK = "t1";
const otto = { id: "otto", name: "Otto" } as Bot;
const pip = { id: "pip", name: "Pip" } as Bot;

const engineTask = {
  id: TASK,
  botId: "otto",
  title: "Disks",
  status: "running",
  waitingFor: null,
  agentSessionId: null,
  agentSubscription: null,
  titleSource: "person",
  pinned: false,
  unread: false,
  archivedAt: null,
  startedBy: null,
  isMain: false,
  model: null,
  effort: null,
  fast: null,
  fastUnavailable: false,
  createdAt: 0,
  updatedAt: 0,
  lastSequence: 0,
} satisfies EngineTask;

type Event = { kind: string; payload: Record<string, unknown> };
const event = (kind: string, payload: Record<string, unknown>): Event => ({ kind, payload });
const sent = (n: number, from: Record<string, unknown> = {}, ordinal = n) =>
  event("message.sent", {
    messageId: `m${n}`,
    role: "person",
    text: `Message ${n}`,
    ordinal,
    startsTurn: `u${n}`,
    ...from,
  });
const began = (n: number) => event("turn.began", { turnId: `u${n}`, canSteer: true });
const ended = (n: number, status = "finished") => event("turn.ended", { turnId: `u${n}`, status });
/** u1's reply, at an ordinal after the messages queued behind it. */
const reply = (status: "streaming" | "whole") =>
  event("bot.message", { messageId: "b1", turnId: "u1", text: "Done.", status, ordinal: 10 });
const routine = { checkInId: "daily-disks" };
const fromPip = { fromBot: "pip" };

const snapshot = (record: Pick<TaskRecord, "messages" | "turns" | "items" | "requests">) =>
  fromSnapshot({
    t: "task.snapshot",
    taskId: TASK,
    sequence: 0,
    task: engineTask,
    messages: [...record.messages],
    turns: [...record.turns],
    items: [...record.items],
    requests: [...record.requests],
    earlier: false,
  });

/** The record as the engine client folds `events`, numbered from 1. */
function record(events: Event[]): TaskRecord {
  const stored: StoredEvent[] = events.map((each, i) => ({
    ...each,
    sequence: i + 1,
    eventId: `e${i + 1}`,
    commandId: `c${i + 1}`,
    taskId: TASK,
    occurredAt: (i + 1) * 1000,
  }));
  return applyEvents(snapshot({ messages: [], turns: [], items: [], requests: [] }), stored);
}

const transcript = (held: TaskRecord) => transcriptOf(TASK, held, 0, undefined, [otto, pip]);
/** The task opened again: the engine's snapshot of the same record, its messages by ordinal. */
const reopened = (held: TaskRecord) =>
  transcript(
    snapshot({ ...held, messages: [...held.messages].sort((a, b) => a.ordinal - b.ordinal) }),
  );
const ids = (shown: Transcript) => shown.items.map((item) => item.id);

const keyOf = (node: ReactNode) =>
  isValidElement(node) && node.key !== null ? String(node.key) : "";

/**
 * What the conversation draws, in its order: each row by its id, and before each message the live
 * pieces placed there, then the foot's, each by its key.
 */
function drawn(
  shown: Transcript,
  options: { interactive?: boolean; leaving?: boolean } = {},
): string[] {
  const interactive = options.interactive ?? true;
  const parts = buildLive(otto, { key: TASK, botId: "otto" } as Task, shown, {
    connected: true,
    current: true,
    interactive,
    may: { canApprove: interactive, canAnswer: interactive },
    onRequestAccess: null,
    onShowAction: () => false,
    onReview: () => {},
    leaving: options.leaving ? { key: "leaving", run: shown.runs[0]! } : null,
  });
  const out: string[] = [];
  const add = (nodes: readonly ReactNode[] | undefined) => {
    for (const node of nodes ?? []) if (node) out.push(keyOf(node));
  };
  for (const item of shown.items) {
    if (item.role === "user") add(parts.endingsBefore.get(item.id));
    out.push(item.id);
  }
  add(parts.endingsBefore.get(null));
  add(parts.foot as ReactNode[]);
  return out;
}

/** True when `keys` are each drawn once, in this order. */
const inOrder = (rows: string[], ...keys: string[]) =>
  keys.every((key) => rows.filter((each) => each === key).length === 1) &&
  keys.every((key, i) => i === 0 || rows.indexOf(keys[i - 1]!) < rows.indexOf(key));

describe("a turn's own rows and its live row, with messages queued behind it", () => {
  for (const [name, from] of [
    ["routines'", routine],
    ["another bot's", fromPip],
  ] as const) {
    it(`stay above ${name} queued messages, and the live row moves as each starts`, () => {
      const queued = [sent(1), began(1), sent(2, from), sent(3, from)];

      // The person's turn runs: its live row ends it, above A and B, both queued, in order.
      const first = transcript(record(queued));
      expect(Object.fromEntries(first.runs.map((run) => [run.id, run.state]))).toEqual({
        u1: "running",
        u2: "queued",
        u3: "queued",
      });
      expect(first.outbox).toEqual([]);
      expect(inOrder(drawn(first), "m1", "feed-u1", "status-u1", "m2", "m3")).toBe(true);

      // A starts: the live row moves under A, above B, still queued.
      const second = drawn(transcript(record([...queued, ended(1), began(2)])));
      expect(inOrder(second, "m1", "m2", "feed-u2", "status-u2", "m3")).toBe(true);
      expect(second.filter((key) => key.startsWith("status-"))).toEqual(["status-u2"]);

      // B starts: nothing follows it, so its live row is at the foot, under B.
      const third = drawn(transcript(record([...queued, ended(1), began(2), ended(2), began(3)])));
      expect(inOrder(third, "m2", "m3", "status-u3")).toBe(true);
      expect(third.at(-1)).toBe("status-u3");

      // At the end nothing is live.
      const done = [...queued, ended(1), began(2), ended(2), began(3), ended(3)];
      expect(drawn(transcript(record(done))).some((key) => key.startsWith("status-"))).toBe(false);
    });
  }

  it("keeps the first reply under its message: streaming, whole, as the next starts, reopened", () => {
    const queued = [sent(1), began(1), sent(2, routine), sent(3, fromPip)];
    // Written while the turn runs: the live block, its reply in it, ends the turn above A and B.
    const streaming = transcript(record([...queued, reply("streaming")]));
    expect(ids(streaming)).toEqual(["m1", "m2", "m3"]);
    expect(inOrder(drawn(streaming), "m1", "feed-u1", "status-u1", "m2", "m3")).toBe(true);
    const steps = {
      whole: [...queued, reply("streaming"), reply("whole"), ended(1)],
      next: [...queued, reply("streaming"), reply("whole"), ended(1), began(2)],
    };
    for (const [step, events] of Object.entries(steps)) {
      const held = record(events);
      // The record keeps the engine's order: the reply after the queued messages.
      expect(
        held.messages.map((message) => message.id),
        step,
      ).toEqual(["m1", "m2", "m3", "b1"]);
      expect(ids(transcript(held)), step).toEqual(["m1", "b1", "m2", "m3"]);
      expect(ids(reopened(held)), step).toEqual(["m1", "b1", "m2", "m3"]);
    }
    expect(
      inOrder(drawn(transcript(record(steps.next))), "m1", "b1", "m2", "status-u2", "m3"),
    ).toBe(true);
  });

  it("keeps a message finished mid-turn and a steer into the turn above the queued messages", () => {
    const shown = transcript(
      record([
        sent(1),
        began(1),
        sent(2, routine),
        sent(3, fromPip),
        reply("whole"),
        sent(4, {}, 11),
        event("message.steered", { messageId: "m4", turnId: "u1", queuedTurnId: "u4" }),
      ]),
    );
    expect(ids(shown)).toEqual(["m1", "b1", "m4", "m2", "m3"]);
    expect(inOrder(drawn(shown), "m1", "b1", "m4", "status-u1", "m2", "m3")).toBe(true);
  });

  it("leaves a row no turn owns where the record puts it", () => {
    const shown = transcript(
      record([
        sent(1),
        began(1),
        sent(2, routine),
        event("message.sent", { messageId: "x", role: "system", text: "Note.", ordinal: 5 }),
        reply("whole"),
      ]),
    );
    expect(ids(shown)).toEqual(["m1", "b1", "m2", "x"]);
  });

  for (const status of ["failed", "stopped"]) {
    it(`ends above a message whose run ${status}, as above a queued one`, () => {
      const rows = drawn(
        transcript(
          record([sent(1), began(1), sent(2, routine), sent(3, fromPip), ended(2, status)]),
        ),
      );
      expect(inOrder(rows, "m1", "status-u1", "m2", "m3")).toBe(true);
    });
  }

  it("moves the read-only wait note and the fading line with the live row", () => {
    const queued = [sent(1), began(1), sent(2, routine)];
    const running = transcript(record(queued));
    const waiting = {
      ...running,
      runs: running.runs.map((run) =>
        run.id === "u1" ? { ...run, state: "waiting" as const } : run,
      ),
    };
    const readOnly = drawn(waiting, { interactive: false });
    expect(inOrder(readOnly, "m1", "wait-u1", "status-u1", "m2")).toBe(true);

    // u1 has ended and its line fades, with the routine's still queued: above it, not under it.
    const fading = drawn(transcript(record([...queued, ended(1)])), { leaving: true });
    expect(inOrder(fading, "m1", "leaving", "m2")).toBe(true);
  });

  it("is at the foot, as before, with nothing after its turn", () => {
    const rows = drawn(transcript(record([sent(1), began(1), reply("streaming")])));
    expect(rows).toEqual(["m1", "feed-u1", "status-u1"]);
  });
});

it("#3624: a published brief stays in its message while its run finishes", () => {
  const whole = reply("whole");
  whole.payload.brief = {
    checkInId: null,
    title: "Morning",
    sections: { needsYou: [], today: [], overnight: [] },
    read: { since: 0, bots: 0 },
  };
  const events = [sent(1), began(1), whole];
  for (const shown of [transcript(record(events)), transcript(record([...events, ended(1)]))]) {
    expect(shown.items.find((item) => item.id === "b1")?.routineBrief?.title).toBe("Morning");
    expect(drawn(shown)).not.toContain("feed-u1");
  }
});

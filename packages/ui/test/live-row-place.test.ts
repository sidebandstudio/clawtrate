// The live row stays at the end of the turn it belongs to (#2485): above the routines' and other
// bots' messages queued behind it, in their order, and under the next of them once its turn starts.
// Drawn from the engine client's fold of the task's events, by run and state, never by words. Every
// name and text is invented.

import type { Bot, Task, Transcript } from "@clawtrate/core";
import { isValidElement, type ReactNode } from "react";
import { describe, expect, it } from "vitest";
import { applyEvents, fromSnapshot } from "../../engine-client/src/fold/record.ts";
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

const event = (kind: string, payload: Record<string, unknown>) => ({ kind, payload });
const sent = (n: number, from: Record<string, unknown> = {}) =>
  event("message.sent", {
    messageId: `m${n}`,
    role: "person",
    text: `Message ${n}`,
    ordinal: n,
    startsTurn: `u${n}`,
    ...from,
  });
const began = (n: number) => event("turn.began", { turnId: `u${n}`, canSteer: false });
const ended = (n: number) => event("turn.ended", { turnId: `u${n}`, status: "finished" });

/** The task as the engine client folds `events`, numbered from 1. */
function folded(events: ReturnType<typeof event>[]): Transcript {
  const empty = fromSnapshot({
    t: "task.snapshot",
    taskId: TASK,
    sequence: 0,
    task: engineTask,
    messages: [],
    turns: [],
    items: [],
    requests: [],
    earlier: false,
  });
  const stored: StoredEvent[] = events.map((each, i) => ({
    ...each,
    sequence: i + 1,
    eventId: `e${i + 1}`,
    commandId: `c${i + 1}`,
    taskId: TASK,
    occurredAt: (i + 1) * 1000,
  }));
  return transcriptOf(TASK, applyEvents(empty, stored), 0, undefined, [otto, pip]);
}

const keyOf = (node: ReactNode) =>
  isValidElement(node) && node.key !== null ? String(node.key) : "";

/**
 * Where the live status line is drawn: before which row ("foot" after every row), and the
 * state of each run.
 */
function placed(transcript: Transcript) {
  const parts = buildLive(otto, { key: TASK, botId: "otto" } as Task, transcript, {
    connected: true,
    current: true,
    interactive: true,
    may: { canApprove: true, canAnswer: true },
    onRequestAccess: null,
    onShowAction: () => false,
    onReview: () => {},
    leaving: null,
  });
  const places: Array<[string, readonly ReactNode[]]> = [
    ...transcript.items.map((item): [string, readonly ReactNode[]] => [
      item.id,
      parts.endingsBefore.get(item.id) ?? [],
    ]),
    ["foot", parts.foot as ReactNode[]],
  ];
  const at = (prefix: string) =>
    places
      .filter(([, nodes]) => nodes.some((node) => keyOf(node).startsWith(prefix)))
      .map(([place]) => place);
  return {
    status: at("status-"),
    feed: at("feed-"),
    states: Object.fromEntries(transcript.runs.map((run) => [run.id, run.state])),
    outbox: transcript.outbox.map((message) => message.id),
  };
}

describe("the live row with messages queued behind the running turn", () => {
  for (const [name, from] of [
    ["routines'", { checkInId: "daily-disks" }],
    ["another bot's", { fromBot: "pip" }],
  ] as const) {
    it(`stays with its own turn, above ${name} queued rows, and moves as each starts`, () => {
      const queued = [sent(1), began(1), sent(2, from), sent(3, from)];

      // The person's turn runs: its live row ends it, above A and B, both queued, in their order.
      const first = placed(folded(queued));
      expect(first.states).toEqual({ u1: "running", u2: "queued", u3: "queued" });
      expect(first.status).toEqual(["m2"]);
      expect(first.feed).toEqual(["m2"]);
      expect(first.outbox).toEqual([]);

      // A starts: the live row moves under A, above B, still queued.
      const second = placed(folded([...queued, ended(1), began(2)]));
      expect(second.states).toEqual({ u1: "completed", u2: "running", u3: "queued" });
      expect(second.status).toEqual(["m3"]);
      expect(second.feed).toEqual(["m3"]);

      // B starts: nothing is queued after it, so it is at the foot, under B.
      const third = placed(folded([...queued, ended(1), began(2), ended(2), began(3)]));
      expect(third.states).toEqual({ u1: "completed", u2: "completed", u3: "running" });
      expect(third.status).toEqual(["foot"]);

      // At the end nothing is live.
      const done = placed(folded([...queued, ended(1), began(2), ended(2), began(3), ended(3)]));
      expect(done.status).toEqual([]);
    });
  }

  it("is at the foot, as before, with nothing queued", () => {
    const one = placed(folded([sent(1), began(1)]));
    expect(one.status).toEqual(["foot"]);
    expect(one.feed).toEqual(["foot"]);
  });
});

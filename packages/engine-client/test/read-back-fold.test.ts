// What stays of a chat's newest messages in the client's record while older ones are read (#5979):
// what is at work or waits, and what a held message needs.
import type { StoredEvent } from "@clawtrate/engine/wire";
import { expect, it } from "vitest";
import { applyEvents, withPageAbove, withPageBelow, type TaskRecord } from "../src/fold/record.ts";
import { transcriptOf } from "../src/fold/transcript.ts";

let sequence = 0;
const event = (kind: string, payload: Record<string, unknown>): StoredEvent => ({
  sequence: ++sequence,
  eventId: `e${sequence}`,
  commandId: `c${sequence}`,
  taskId: "t1",
  kind,
  payload,
  occurredAt: 1000 + sequence,
});
const person = (n: number, more: Record<string, unknown> = {}) =>
  event("message.sent", {
    messageId: `m${n}`,
    role: "person",
    text: `Note ${n}`,
    ordinal: n,
    ...more,
  });
const waits = (n: number) => person(n, { startsTurn: `u${n}`, byClient: true });
const says = (n: number, text: string, status: string) =>
  event("bot.message", {
    messageId: `m${n}`,
    turnId: "u1",
    text,
    status,
    ordinal: n,
    callsBefore: 0,
  });
const range = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, n) => from + n);

const empty: TaskRecord = {
  sequence: 0,
  task: {
    id: "t1",
    botId: "ada",
    title: "Garden",
    status: "idle",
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
    createdAt: 1,
    updatedAt: 2,
    lastSequence: 3,
  },
  messages: [],
  turns: [],
  items: [],
  requests: [],
  earlier: true,
  live: {},
};
/** The page before all that is held, as a reader far up reads it. */
const readUp = (record: TaskRecord, from: number, to: number): TaskRecord =>
  withPageAbove(
    record,
    {
      ...{ turns: [], items: [], requests: [], earlier: true },
      messages: applyEvents(
        empty,
        range(from, to).map((n) => person(n)),
      ).messages,
    },
    "up",
  );
const ids = (record: TaskRecord) => transcriptOf("t1", record, 5).items.map(({ id }) => id);

/** Note 200 starts a run that writes note 201, with `waiting` messages waiting behind it. */
const writing = (waiting: number) =>
  applyEvents(empty, [
    ...range(100, 199).map((n) => person(n)),
    person(200, { startsTurn: "u1" }),
    event("turn.began", { turnId: "u1", canSteer: false }),
    says(201, "The beds", "streaming"),
    ...range(202, 201 + waiting).map(waits),
  ]);

it("#5979: a reply being written stays with the messages waiting behind it, in its place", () => {
  const up = readUp(writing(60), 1, 99);
  expect(up.gap).toBeDefined();
  expect(up.messages.map(({ id }) => id)).toContain("m201");
  const more = applyEvents(up, [says(201, "The beds need water.", "whole")]);
  expect(ids(more).slice(-2)).toEqual(["m200", "m201"]);
  expect(transcriptOf("t1", more, 5).outbox).toHaveLength(60);
});

it("#5979: a message let go comes back with its page, never by itself in the middle of a gap", () => {
  const up = readUp(writing(120), 1, 99);
  expect(up.messages.map(({ id }) => id)).not.toContain("m201");
  const before = ids(up);
  const more = applyEvents(up, [says(201, "The beds need water.", "whole")]);
  expect(more.messages.map(({ id }) => id)).not.toContain("m201");
  expect(ids(more)).toEqual(before);
});

it("#5979: an answer that waits keeps its question, which is open again once the answer is taken back", () => {
  const held = applyEvents(empty, [
    ...range(100, 169).map((n) => person(n)),
    person(170, { startsTurn: "u1" }),
    event("turn.began", { turnId: "u1", canSteer: false }),
    event("request.changed", {
      ...{ turnId: "u1", requestId: "q1", kind: "question", prompt: "Which roses?" },
      options: [{ id: "tulips", label: "Tulips" }],
    }),
    event("turn.ended", { turnId: "u1", status: "stopped" }),
    ...range(171, 240).map((n) => person(n)),
    person(241, { startsTurn: "u241" }),
    event("turn.began", { turnId: "u241", canSteer: false }),
    event("request.answered", { turnId: "u1", requestId: "q1", answer: { optionId: "tulips" } }),
    person(242, {
      ...{ startsTurn: "u242", byClient: true },
      answers: { turnId: "u1", requestId: "q1" },
    }),
  ]);
  expect(transcriptOf("t1", held, 5).questions).toHaveLength(1);
  const up = readUp(held, 1, 99);
  expect(up.messages.map(({ id }) => id)).not.toContain("m170");
  expect(transcriptOf("t1", up, 5).outbox.map(({ text }) => text)).toEqual(["Tulips"]);
  const back = applyEvents(up, [event("turn.cancelled", { turnId: "u242", messageId: "m242" })]);
  expect(transcriptOf("t1", back, 5).questions).toMatchObject([{ status: "pending" }]);
});

it("#5979: the line of a message too large to show stays on its side of the gap when the one below it is taken back", () => {
  const cancel = (n: number) => event("turn.cancelled", { turnId: "u9", messageId: `m${n}` });
  const apart = (below: string) => {
    const held = applyEvents(
      empty,
      [1, 2, 3, 11, 12].map((n) => person(n)),
    );
    const skipped = [{ below, from: "large", tooLarge: true as const }];
    return { ...held, gap: { after: 3, before: 11 }, skipped };
  };
  const line = "too-large-messages:large";
  // The last above the gap: what stood above it is at the gap now, never above the newest part.
  const last = applyEvents(apart("m3"), [cancel(3)]);
  expect(ids(last)).toEqual(["m1", "m2", "m11", "m12"]);
  const page = {
    messages: applyEvents(
      empty,
      [4, 5].map((n) => person(n)),
    ).messages,
    ...{ turns: [], items: [], requests: [], earlier: true, later: true, through: 5 },
  };
  expect(ids(withPageBelow(last, page))).toEqual(["m1", "m2", line, "m4", "m5", "m11", "m12"]);
  // One taken back before that keeps its line above the next one there.
  expect(ids(applyEvents(apart("m2"), [cancel(2)]))).toEqual(["m1", line, "m3", "m11", "m12"]);
  // And the first of the newest part keeps it in that part.
  expect(ids(applyEvents(apart("m11"), [cancel(11)]))).toEqual(["m1", "m2", "m3", line, "m12"]);
});

it("#5979: a failed run above the gap never says how many messages Try again sends, as more of them may be let go", () => {
  const failed = (n: number) =>
    applyEvents(empty, [
      person(n, { startsTurn: "u1", byClient: true }),
      event("turn.began", { turnId: "u1", canSteer: true }),
      person(n + 1, { turnId: "u1", status: "steered", byClient: true }),
      event("turn.ended", { turnId: "u1", status: "failed" }),
      person(12),
    ]);
  const sends = (record: TaskRecord) => transcriptOf("t1", record, 5).runs[0]!.sendsAgain;
  const gap = { after: 2, before: 10 };
  expect(sends(failed(1))).toBe(2);
  expect(sends({ ...failed(1), gap })).toBe(0);
  expect(sends({ ...failed(10), gap })).toBe(2);
});

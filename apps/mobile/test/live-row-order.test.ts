// The live row on iPhone on the engine stays with its own turn (#2485): Ada's turn runs with a
// routine's message and another bot's queued behind it. Ada's reply and the row that says Ada works
// stay under the person's message, above both queued rows, while the reply streams, once it is
// whole, after the routine's turn starts (the working row then goes with that turn), and when the
// chat is opened again from the engine's record. From the engine client's fold of the task's
// events, as the phone's chat puts its rows together. Every name and text is invented.

import type { Task, Transcript } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import type { StoredEvent, Task as EngineTask } from "../../../packages/engine/src/wire/frames.ts";
import {
  applyEvents,
  fromSnapshot,
  type TaskRecord,
} from "../../../packages/engine-client/src/fold/record.ts";
import { transcriptOf } from "../../../packages/engine-client/src/fold/transcript.ts";
import { chatRows } from "../src/transcript.ts";

const KEY = "t1";
const ASK = "How full are the build disks?";
const ROUTINE = "Check the nightly backup.";
const FROM_PIP = "Could you look at the release notes?";
const HALF = "The first disk has 40 GB free";
const WHOLE = `${HALF}, and the second 12 GB.`;
const TASK: EngineTask = {
  id: KEY,
  botId: "ada",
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
  createdAt: 1,
  updatedAt: 2,
  lastSequence: 0,
};
const SHOWN = { key: KEY, botId: "ada", title: "Disks", status: "running" } as Task;
const LINK = { connected: true, closed: false };
const BOTS = [
  { id: "ada", name: "Ada" },
  { id: "pip", name: "Pip" },
];

let sequence = 0;
const event = (kind: string, payload: Record<string, unknown>): StoredEvent => ({
  sequence: ++sequence,
  eventId: `e${sequence}`,
  commandId: `c${sequence}`,
  taskId: KEY,
  kind,
  occurredAt: 1_000 + sequence,
  payload,
});
const sent = (id: string, turnId: string, ordinal: number, text: string, from = {}) =>
  event("message.sent", {
    messageId: id,
    role: "person",
    text,
    ordinal,
    startsTurn: turnId,
    ...from,
  });
const began = (turnId: string) => event("turn.began", { turnId, canSteer: false });
const reply = (text: string, status: "streaming" | "whole") =>
  event("bot.message", { messageId: "b1", turnId: "u1", text, status, ordinal: 4 });

/** Ada's turn u1 runs; the routine's m2 and Pip's m3 wait behind it, the engine numbering both
 * before Ada's reply. */
const QUEUED = () => [
  sent("m1", "u1", 1, ASK),
  began("u1"),
  sent("m2", "u2", 2, ROUTINE, { checkInId: "nightly" }),
  sent("m3", "u3", 3, FROM_PIP, { fromBot: "pip" }),
];

function empty(): TaskRecord {
  sequence = 0;
  return fromSnapshot({
    t: "task.snapshot",
    taskId: KEY,
    sequence: 0,
    task: TASK,
    messages: [],
    turns: [],
    items: [],
    requests: [],
    earlier: false,
  });
}
const folded = (record: TaskRecord): Transcript => transcriptOf(KEY, record, 5, undefined, BOTS);

/** The chat's rows, each named by what it is: the person's message, a queued row, Ada's reply, or
 * the row that says the bot works. */
function order(transcript: Transcript): string[] {
  return chatRows(SHOWN, transcript, "Ada", 10_000, LINK).flatMap((row) => {
    if (row.kind === "user") return [row.text === ASK ? "ask" : row.text];
    if (row.kind === "received") return [row.itemId === "m2" ? "routine" : "pip"];
    if (row.kind === "bot") return row.text.startsWith(HALF) ? ["reply"] : [];
    if (row.kind === "running") return ["working"];
    return [];
  });
}

describe("the live row stays with its own turn, above the rows queued behind it (#2485)", () => {
  it("while Ada's reply streams: the reply and the working row are under the person's message, above the routine and Pip", () => {
    const record = applyEvents(empty(), [...QUEUED(), reply(HALF, "streaming")]);
    expect(order(folded(record))).toEqual(["ask", "reply", "working", "routine", "pip"]);
  });

  it("once the reply is whole and the turn still runs: the same, the reply once", () => {
    const record = applyEvents(empty(), [
      ...QUEUED(),
      reply(HALF, "streaming"),
      reply(WHOLE, "whole"),
    ]);
    expect(order(folded(record))).toEqual(["ask", "reply", "working", "routine", "pip"]);
  });

  it("after the routine's turn starts: Ada's reply stays under the person's message, and the working row goes with the routine's turn, above Pip", () => {
    const record = applyEvents(empty(), [
      ...QUEUED(),
      reply(HALF, "streaming"),
      reply(WHOLE, "whole"),
      event("turn.ended", { turnId: "u1", status: "finished", failureMessage: null }),
      began("u2"),
    ]);
    expect(order(folded(record))).toEqual(["ask", "reply", "routine", "working", "pip"]);
  });

  it("when the chat is opened again from the engine's record: the same order", () => {
    const live = applyEvents(empty(), [
      ...QUEUED(),
      reply(HALF, "streaming"),
      reply(WHOLE, "whole"),
      event("turn.ended", { turnId: "u1", status: "finished", failureMessage: null }),
      began("u2"),
    ]);
    const reopened = fromSnapshot({
      t: "task.snapshot",
      taskId: KEY,
      sequence: 99,
      task: TASK,
      messages: [...live.messages],
      turns: [...live.turns],
      items: [],
      requests: [],
      earlier: false,
    });
    expect(order(folded(reopened))).toEqual(["ask", "reply", "routine", "working", "pip"]);
  });
});

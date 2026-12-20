// A message sent while the bot replies, as the app reads it from the engine (#3735): a steer is
// part of the reply only once the record says its program was given it, a turn that can't take one
// says so to the composer, and a steer whose turn ended first waits as a message of its own.
import type { Message, StoredEvent, Turn } from "@clawtrate/engine/wire";
import { describe, expect, it } from "vitest";
import { applyEvents, fromSnapshot } from "../src/fold/record.ts";
import { transcriptOf } from "../src/fold/transcript.ts";

const task = {
  id: "t1",
  botId: "ada",
  title: "Garden",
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
  lastSequence: 3,
};

const snapshot = (messages: Message[] = [], turns: Turn[] = []) =>
  fromSnapshot({
    t: "task.snapshot",
    taskId: "t1",
    sequence: 0,
    task,
    messages,
    turns,
    items: [],
    requests: [],
    earlier: false,
  });

let sequence = 0;
const event = (kind: string, payload: Record<string, unknown>): StoredEvent => ({
  sequence: ++sequence,
  eventId: `e${sequence}`,
  commandId: `c${sequence}`,
  taskId: "t1",
  kind,
  occurredAt: 100 + sequence,
  payload,
});

const sent = (messageId: string, ordinal: number, more: Record<string, unknown>) =>
  event("message.sent", { messageId, role: "person", text: messageId, ordinal, ...more });

const message = (id: string, ordinal: number, more: Partial<Message> = {}): Message => ({
  id,
  taskId: "t1",
  role: "person",
  text: id,
  status: "sent",
  turnId: null,
  fromBot: null,
  file: null,
  files: [],
  links: [],
  checkInId: null,
  line: null,
  reactions: [],
  commandId: null,
  createdAt: ordinal,
  ordinal,
  ...more,
});

const running: Turn = {
  id: "u1",
  taskId: "t1",
  messageId: "m1",
  status: "running",
  canSteer: true,
  stopRequested: false,
  createdAt: 1,
  startedAt: 1,
  endedAt: null,
  failureKind: null,
  failureMessage: null,
  resetsAt: null,
  stopReason: null,
  handed: true,
};

const item = (record: ReturnType<typeof snapshot>, id: string) =>
  transcriptOf("t1", record, 5).items.find((each) => each.id === id);

describe("a message sent while the bot replies", () => {
  it("#3735: a steer waits until the engine records that its program was given it, then is part of the reply", () => {
    const steering = applyEvents(snapshot(), [
      sent("m1", 1, { startsTurn: "u1" }),
      event("turn.began", { turnId: "u1", canSteer: true }),
      sent("m2", 2, { status: "steered", turnId: "u1" }),
    ]);
    expect(steering.messages[1]).toMatchObject({ status: "steered", handed: false });
    expect(item(steering, "m2")).toMatchObject({ steered: true, steerWaiting: true });
    // Never on the shelf: the engine has it, in the turn.
    expect(transcriptOf("t1", steering, 5).outbox).toEqual([]);

    const given = applyEvents(steering, [event("message.handed", { messageId: "m2" })]);
    expect(given.messages[1]).toMatchObject({ status: "steered", handed: true });
    expect(item(given, "m2")).toMatchObject({ steered: true });
    expect(item(given, "m2")).not.toHaveProperty("steerWaiting");
    // Said again, it changes nothing.
    expect(applyEvents(given, [event("message.handed", { messageId: "m2" })]).messages).toBe(
      given.messages,
    );
  });

  it("#3735: a queued message sent now into the running turn waits as a steer until it is given", () => {
    const record = applyEvents(snapshot(), [
      sent("m1", 1, { startsTurn: "u1" }),
      event("turn.began", { turnId: "u1", canSteer: true }),
      sent("m2", 2, { startsTurn: "u2" }),
      event("message.steered", { messageId: "m2", queuedTurnId: "u2", turnId: "u1" }),
    ]);
    expect(item(record, "m2")).toMatchObject({ steerWaiting: true });
    const given = applyEvents(record, [event("message.handed", { messageId: "m2" })]);
    expect(item(given, "m2")).not.toHaveProperty("steerWaiting");
  });

  it("#3735: from a snapshot, as the engine says it: a steer not yet given waits; one given, or from an engine that doesn't say, is part of the reply", () => {
    const steer = (id: string, ordinal: number, handed?: boolean) =>
      message(id, ordinal, {
        status: "steered",
        turnId: "u1",
        ...(handed === undefined ? {} : { handed }),
      });
    const record = snapshot(
      [message("m1", 1), steer("m2", 2, false), steer("m3", 3, true), steer("m4", 4)],
      [running],
    );
    expect(item(record, "m2")).toMatchObject({ steerWaiting: true });
    for (const id of ["m3", "m4"]) {
      expect(item(record, id)).toMatchObject({ steered: true });
      expect(item(record, id)).not.toHaveProperty("steerWaiting");
    }
  });

  it("#3735: a steer whose turn was stopped before it was given gets a turn of its own, and waits as that turn's message", () => {
    const record = applyEvents(snapshot(), [
      sent("m1", 1, { startsTurn: "u1" }),
      event("turn.began", { turnId: "u1", canSteer: true }),
      sent("m2", 2, { status: "steered", turnId: "u1" }),
      event("turn.stopping", { turnId: "u1" }),
      event("turn.ended", { turnId: "u1", status: "stopped" }),
      event("turn.queued", { turnId: "u2", messageId: "m2", handed: false }),
    ]);
    expect(record.messages[1]).toMatchObject({ status: "sent", turnId: null });
    expect(record.messages[1]).not.toHaveProperty("handed");
    // On the shelf, as a waiting message is, until its own turn starts; never in the reply.
    const transcript = transcriptOf("t1", record, 5);
    expect(transcript.outbox.map((each) => [each.id, each.status])).toEqual([["m2", "queued"]]);
    expect(transcript.items.map((each) => each.id)).toEqual(["m1"]);
  });

  it("#3735: a run says whether a message sent now steers it: one that can, until Stop is asked; one that can't, never; none once it ends", () => {
    const runs = (record: ReturnType<typeof snapshot>) =>
      transcriptOf("t1", record, 5).runs.map((run) => [run.id, run.state, run.steerable]);
    const queued = applyEvents(snapshot(), [sent("m1", 1, { startsTurn: "u1" })]);
    expect(runs(queued)).toEqual([["u1", "queued", undefined]]);
    const steers = applyEvents(queued, [event("turn.began", { turnId: "u1", canSteer: true })]);
    expect(runs(steers)).toEqual([["u1", "running", true]]);
    const stopping = applyEvents(steers, [event("turn.stopping", { turnId: "u1" })]);
    expect(runs(stopping)).toEqual([["u1", "stopping", false]]);
    const ended = applyEvents(stopping, [event("turn.ended", { turnId: "u1", status: "stopped" })]);
    expect(runs(ended)).toEqual([["u1", "stopped", undefined]]);

    const waits = applyEvents(snapshot(), [
      sent("m1", 1, { startsTurn: "u1" }),
      event("turn.began", { turnId: "u1", canSteer: false }),
    ]);
    expect(runs(waits)).toEqual([["u1", "running", false]]);
  });
});

// A routine's message on the engine, on iPhone, from the engine client's fold of a task's events
// (#2474: `TranscriptItem.sender` `check-in`, no `interSession` entry, never in the outbox): the
// chat draws it as the received row labelled "Routine", with its instruction and no sender, never
// as the person's bubble or outbox row, and a failed turn it started offers no Try again, which
// would send it as the person's. Every name and text is invented.

import type { Task, Transcript } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import type { StoredEvent, Task as EngineTask } from "../../../packages/engine/src/wire/frames.ts";
import { applyEvents, fromSnapshot } from "../../../packages/engine-client/src/fold/record.ts";
import { transcriptOf } from "../../../packages/engine-client/src/fold/transcript.ts";
import { endingRows, type TurnErrorRow } from "../src/presentation/endings.ts";
import { routineView, type MessagedEnv } from "../src/presentation/messaged.ts";
import { chatRows } from "../src/transcript.ts";

const KEY = "t1";
const INSTRUCTION = "Water the beans before noon.";
const TASK: EngineTask = {
  id: KEY,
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
  lastSequence: 0,
};
const SHOWN = { key: KEY, botId: "ada", title: "Garden" } as Task;
const LINK = { connected: true, closed: false };
const ADA = { id: "ada", name: "Ada", avatar: null } as unknown as MessagedEnv["bots"][number];
const ENV: MessagedEnv = {
  bots: [ADA],
  bot: ADA,
  transcripts: {},
  lost: false,
  listed: () => true,
  approvals: [],
  questions: [],
  redact: (text) => text,
  excerpt: (text) => text,
};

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
const sent = (id: string, turnId: string, ordinal: number, text: string, checkInId?: string) =>
  event("message.sent", {
    messageId: id,
    role: "person",
    text,
    ordinal,
    startsTurn: turnId,
    ...(checkInId ? { checkInId } : {}),
  });
const began = (turnId: string) => event("turn.began", { turnId, canSteer: false });
const ended = (turnId: string, status = "finished") =>
  event("turn.ended", { turnId, status, failureMessage: status === "failed" ? "It broke." : null });
const said = (turnId: string, ordinal: number) =>
  event("bot.message", {
    messageId: `b-${turnId}`,
    turnId,
    text: "The beans are watered.",
    status: "whole",
    ordinal,
  });

function folded(events: StoredEvent[]): Transcript {
  sequence = 0;
  const empty = fromSnapshot({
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
  return transcriptOf(KEY, applyEvents(empty, events), 5);
}

const rowsOf = (transcript: Transcript) =>
  chatRows(SHOWN, transcript, "Ada", 10_000, LINK).filter((row) => row.kind !== "stamp");

describe("a routine's message on the engine, on iPhone (#2474)", () => {
  it("is the received row labelled Routine, with its instruction and no sender, never the person's bubble", () => {
    sequence = 0;
    const transcript = folded([
      sent("m1", "u1", 1, INSTRUCTION, "daily"),
      began("u1"),
      said("u1", 2),
      ended("u1"),
    ]);
    const rows = rowsOf(transcript);
    expect(rows.map((row) => row.kind)).not.toContain("user");
    const row = rows.find((each) => each.kind === "received");
    expect(row).toEqual({ kind: "received", id: "m1", itemId: "m1", runId: "u1", routine: true });

    const item = transcript.items.find((each) => each.id === "m1")!;
    const view = routineView(item, transcript.runs[0], ENV);
    expect(view).toMatchObject({
      verb: "Routine",
      who: null,
      first: INSTRUCTION,
      state: { word: "Completed" },
      // The desktop's words for the row (`ReceivedCardView`'s `routine`).
      spoken: `Routine: ${INSTRUCTION} Completed.`,
      sent: { who: null, text: INSTRUCTION },
      open: null,
      message: INSTRUCTION,
    });
  });

  it("says its instruction and a state not known yet while it started no turn, as the desktop's row", () => {
    const transcript = folded([sent("m1", "u1", 1, INSTRUCTION, "daily")]);
    // Queued with nothing running: the fold keeps it in history, never in the outbox.
    expect(transcript.outbox).toEqual([]);
    const item = transcript.items.find((each) => each.id === "m1")!;
    expect(item.sender).toBe("check-in");
    const view = routineView(item, undefined, ENV);
    expect(view).toMatchObject({
      verb: "Routine",
      who: null,
      first: INSTRUCTION,
      state: { mark: "queued", word: "Unknown" },
      spoken: `Routine: ${INSTRUCTION} Unknown.`,
    });
  });

  it("waits outside the person's outbox while another turn runs, and draws no outgoing row of theirs", () => {
    const transcript = folded([
      sent("mine", "u1", 1, "Plan the beds."),
      began("u1"),
      sent("m2", "u2", 2, INSTRUCTION, "daily"),
    ]);
    expect(transcript.outbox).toEqual([]);
    const rows = rowsOf(transcript);
    // The person's own message is theirs; the routine's is no row of theirs.
    const theirs = rows.flatMap((row) => (row.kind === "user" ? [row.text] : []));
    expect(theirs).toEqual(["Plan the beds."]);
    expect(JSON.stringify(rows.filter((row) => row.kind !== "received"))).not.toContain(
      INSTRUCTION,
    );
  });

  it("says Queued, with the queued mark and no note, while its turn waits behind one that runs, also when the connection is lost (#2476)", () => {
    const transcript = folded([
      sent("mine", "u1", 1, "Plan the beds."),
      began("u1"),
      sent("m2", "u2", 2, INSTRUCTION, "daily"),
    ]);
    const row = rowsOf(transcript).find((each) => each.kind === "received");
    expect(row).toMatchObject({ itemId: "m2", routine: true, runId: "u2" });
    const item = transcript.items.find((each) => each.id === "m2")!;
    const run = transcript.runs.find((each) => each.id === "u2");
    for (const lost of [false, true]) {
      expect(routineView(item, run, { ...ENV, lost })).toMatchObject({
        state: { mark: "queued", word: "Queued" },
        spoken: `Routine: ${INSTRUCTION} Queued.`,
        back: null,
      });
    }
  });

  it("offers no Try again on a turn it started that failed: that would send it as the person's", () => {
    const failed = (checkInId?: string) => {
      const transcript = folded([
        sent("m1", "u1", 1, INSTRUCTION, checkInId),
        began("u1"),
        ended("u1", "failed"),
      ]);
      return endingRows(transcript.runs[0]!, transcript, "Ada", true, [], "Garden Mac").find(
        (each): each is TurnErrorRow => each.kind === "turn-error",
      );
    };
    // The person's own message, failed the same way, is offered again.
    expect(failed()?.tryAgain).toBe("offered");
    expect(failed("daily")?.tryAgain ?? null).toBeNull();
  });
});

it("#3612: a missed routine stays in iPhone chat with its recorded words", () => {
  const text = 'The routine "A_B" was missed at 2026-12-07 07:30 (America/New_York).';
  const missedRun = {
    kind: "routine-missed",
    name: "A_B",
    dueAt: Date.UTC(2026, 11, 7, 12, 30),
    wallAt: Date.UTC(2026, 11, 7, 7, 30),
    timeZone: "America/New_York",
  };
  const row = event("message.sent", {
    messageId: "miss",
    role: "system",
    status: "whole",
    text,
    ordinal: 1,
    checkInId: "daily",
    missedRun,
  });
  expect(rowsOf(folded([row]))).toEqual([
    { kind: "event", id: "miss", text, missedRun: { ...missedRun, routineId: "daily" } },
  ]);
});

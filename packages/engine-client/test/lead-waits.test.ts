// The line that says a bot finished without replying, in a task whose bot asked others (#4854):
// not while something else it asked for in the same round is still out, and still there when the
// round ends with no words. Events folded with the task list beside them, and read again.
import { unansweredMessage, type TaskStatus } from "@clawtrate/core";
import type { StoredEvent } from "@clawtrate/engine/wire";
import { describe, expect, it } from "vitest";
import { createEngineClient, type EngineSocket } from "../src/index.ts";
import { applyEvents, fromSnapshot, type TaskRecord } from "../src/fold/record.ts";
import { transcriptOf } from "../src/fold/transcript.ts";

const row = (id: string, botId: string, status = "idle") => ({
  ...{ id, botId, title: "Trip", status, waitingFor: null, agentSessionId: null },
  ...{ agentSubscription: null, titleSource: "person", pinned: false, unread: false },
  ...{ archivedAt: null, startedBy: null, isMain: false, model: null, effort: null, fast: null },
  ...{ fastUnavailable: false, createdAt: 1, updatedAt: 2, lastSequence: 3 },
});
const bots = [
  { id: "ada", name: "Ada" },
  { id: "june", name: "June" },
  { id: "otto", name: "Otto" },
  { id: "pip", name: "Pip" },
];
const OWNER: Record<string, string> = { j1: "june", o1: "otto", p1: "pip" };

let sequence = 0;
const event = (kind: string, payload: Record<string, unknown>): StoredEvent => ({
  ...{ sequence: ++sequence, eventId: `e${sequence}`, commandId: `c${sequence}`, taskId: "t1" },
  ...{ kind, occurredAt: 100 + sequence, payload },
});
const empty = fromSnapshot({
  ...{ t: "task.snapshot", taskId: "t1", sequence: 0, task: row("t1", "ada") },
  ...{ messages: [], turns: [], items: [], requests: [], earlier: false },
});

/** A message that starts the run `turn`: the person's, or the answer of the task `from`. */
const starts = (turn: string, from?: string) => [
  event("message.sent", {
    ...{ messageId: `m-${turn}`, role: "person", text: "Hello", ordinal: sequence },
    ...{ startsTurn: turn, ...(from && { fromBot: OWNER[from], fromTask: from }) },
  }),
];
const began = (turn: string) => event("turn.began", { turnId: turn, canSteer: true });
const asks = (turn: string, to: string) =>
  event("item.changed", {
    ...{ turnId: turn, itemId: `ask-${to}`, kind: "tool_call", status: "completed" },
    ...{ title: "message_bot", startedTaskId: to, messagedBotId: OWNER[to], targetState: "open" },
  });
const says = (turn: string) =>
  event("message.sent", {
    ...{ messageId: `r-${turn}`, role: "bot", text: "All booked.", ordinal: sequence },
    ...{ turnId: turn, status: "complete" },
  });
const ends = (turn: string, status = "finished") => event("turn.ended", { turnId: turn, status });
/** A whole run of `turn`, answering `from`, that says nothing. */
const silent = (turn: string, from: string) => [...starts(turn, from), began(turn), ends(turn)];
/** Ada asked June and Otto, and June's answer started a run that said nothing. */
const round = () => [
  ...[...starts("u0"), began("u0"), asks("u0", "j1"), asks("u0", "o1"), ends("u0")],
  ...silent("u1", "j1"),
];

/** The messages the line stands under, with the tasks the list holds and where each is. */
const lines = (record: TaskRecord, listed: Record<string, TaskStatus>) => {
  const tasks: Record<string, { key: string; status: TaskStatus }[]> = { ada: [] };
  for (const [key, status] of Object.entries(listed)) tasks[OWNER[key]!] = [{ key, status }];
  const transcript = transcriptOf("t1", record, 5, undefined, bots, tasks);
  return transcript.runs.flatMap((run) => unansweredMessage(run, transcript) ?? []);
};
/** The same record, as a reload reads it. */
const again = (record: TaskRecord) =>
  fromSnapshot({
    ...{ t: "task.snapshot", taskId: "t1", sequence: record.sequence, task: record.task! },
    ...{ messages: [...record.messages], turns: [...record.turns], items: [...record.items] },
    ...{ requests: [...record.requests], earlier: false },
  });
const both = (events: StoredEvent[], listed: Record<string, TaskStatus>) => {
  const record = applyEvents(empty, events);
  const live = lines(record, listed);
  expect(lines(again(record), listed)).toEqual(live);
  return live;
};

describe("#4854: a bot that asked two others, in the run the first answer started", () => {
  it("#4854: no line while the second is queued, works or waits on the person", () => {
    for (const status of ["queued", "running", "waiting"] as const)
      expect(both(round(), { j1: "idle", o1: status })).toEqual([]);
  });

  it("#4854: none under the first answer once the second came and the bot replied, or is about to", () => {
    const listed = { j1: "idle", o1: "idle" } as const;
    const second = [...round(), ...starts("u2", "o1")];
    expect(both(second, listed)).toEqual([]);
    expect(both([...second, began("u2"), says("u2"), ends("u2")], listed)).toEqual([]);
  });

  it("#4854: the round's last run with no words has the line, and only that one", () => {
    const events = [...round(), ...silent("u2", "o1")];
    expect(both(events, { j1: "idle", o1: "idle" })).toEqual(["m-u2"]);
  });

  it("#4854: the line is back once the second fails, is stopped or ends with nothing said", () => {
    for (const targetEnd of ["failed", "stopped", "no-reply"])
      expect(
        both(
          [...round(), event("handoff.target", { taskId: "o1", targetState: "open", targetEnd })],
          // The list may still say it works.
          { j1: "idle", o1: "running" },
        ),
      ).toEqual(["m-u1"]);
    expect(both(round(), { j1: "idle", o1: "idle" })).toEqual(["m-u1"]);
  });

  it("#4854: what a run an answer started asks for belongs to the round", () => {
    const events = [
      ...[...starts("u0"), began("u0"), asks("u0", "j1"), asks("u0", "o1"), ends("u0")],
      ...[...starts("u1", "j1"), began("u1"), asks("u1", "p1"), ends("u1")],
      ...silent("u2", "o1"),
    ];
    expect(both(events, { j1: "idle", o1: "idle", p1: "running" })).toEqual([]);
    expect(both(events, { j1: "idle", o1: "idle", p1: "idle" })).toEqual(["m-u2"]);
    const last = [...events, ...silent("u3", "p1")];
    expect(both(last, { j1: "idle", o1: "idle", p1: "idle" })).toEqual(["m-u3"]);
  });

  it("#4854: a task the list doesn't hold may be over, so the line stays", () => {
    expect(both(round(), { j1: "idle" })).toEqual(["m-u1"]);
  });

  it("#4854: a person's own message or steer keeps its line while another bot is still at work", () => {
    const listed = { j1: "idle", o1: "running" } as const;
    const own = [...round(), ...starts("u2"), began("u2"), ends("u2")];
    expect(both(own, listed)).toEqual(["m-u2"]);
    const steered = [
      ...round().slice(0, -1),
      event("message.sent", {
        ...{ messageId: "s1", role: "person", text: "And the trains?", ordinal: sequence },
        ...{ status: "steered", turnId: "u1" },
      }),
      ends("u1"),
    ];
    expect(both(steered, listed)).toEqual(["s1"]);
  });

  it("#4854: another round's open request says nothing of this one", () => {
    const events = [
      ...[...starts("u0"), began("u0"), asks("u0", "j1"), ends("u0")],
      ...[...starts("u1"), began("u1"), asks("u1", "o1"), ends("u1")],
      ...silent("u2", "j1"),
    ];
    expect(both(events, { j1: "idle", o1: "running" })).toEqual(["m-u2"]);
  });
});

it("#4854: the line comes with the task list alone, once it says the second is over", async () => {
  let socket: EngineSocket & { onopen?: () => void; onmessage?: (e: { data: string }) => void };
  const client = createEngineClient({
    ...{ credential: "example", reconnect: false },
    clock: { now: () => 100, after: () => () => {} },
    open: () => (socket = { readyState: 1, send() {}, close() {} } as unknown as typeof socket),
  });
  const give = (frame: object) => socket.onmessage!({ data: JSON.stringify(frame) });
  await client.connect({ url: "ws://engine.invalid/ws", token: "example" });
  socket!.onopen!();
  give({
    ...{ t: "welcome", engineId: "engine-1", startId: "start-1", version: "example", protocol: 1 },
    scopes: ["owner", "operate", "manage"],
  });
  const list = (otto: string) =>
    give({
      ...{ t: "shell", sequence: ++sequence, subscriptions: [] },
      tasks: [row("t1", "ada"), row("j1", "june"), row("o1", "otto", otto)].map((each) => ({
        ...{ ...each, lastMessageAt: 5, preview: "Hi" },
      })),
      bots: bots.map((each) => ({
        ...{ ...each, label: null, createdAt: 1, checkIns: 0, nextCheckInAt: null, picture: null },
        ...{ agent: "codex", model: null, effort: null, fast: false, permissions: "full" },
        ...{ subscription: "codex", status: "ready", failure: null, nameBy: null },
        ...{ previousName: null, renameId: null, commandsRev: 0, pictureRev: 0 },
      })),
    });
  list("running");
  client.follow("t1");
  const record = applyEvents(empty, round());
  const { messages, turns, items } = record;
  give({
    ...{ t: "task.snapshot", taskId: "t1", sequence: record.sequence, task: record.task },
    ...{ messages, turns, items, requests: [], earlier: false },
  });
  const said = () => {
    const transcript = client.state.transcripts.t1!;
    return transcript.runs.flatMap((run) => unansweredMessage(run, transcript) ?? []);
  };
  expect(said()).toEqual([]);
  list("idle");
  expect(said()).toEqual(["m-u1"]);
  list("running");
  expect(said()).toEqual([]);
});

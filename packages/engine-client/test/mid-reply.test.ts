// A message sent while the bot replies, as the app reads it from the engine (#3735): a steer is
// part of the reply only once the record says its program was given it, a turn that can't take one
// says so to the composer, and a steer whose turn ended first waits as a message of its own. A steer
// its program refused, sent now, reads the same followed live as after a reload (#3751).
import { randomUUID } from "node:crypto";
import { ScriptedAgent, type AgentAdapter, type ScriptStep } from "@clawtrate/agents";
import type { Message, StoredEvent, Turn } from "@clawtrate/engine/wire";
import { describe, expect, it, onTestFinished } from "vitest";
import {
  createTurnRunner,
  Live,
  type BotSetup,
  type EngineRecord,
  type StoredEvent as RecordEvent,
} from "../../engine/src/index.ts";
import { createTask, recordPath, taskIdOf, testRecord } from "../../engine/test/helpers.ts";
import { manualClock } from "../../engine/test/socket.ts";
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

  it("#4223: a steer and an answer to a question name the run they went into, whatever part is loaded", () => {
    // The run's own first message isn't in the part loaded.
    const record = snapshot(
      [
        message("m2", 2, { status: "steered", turnId: "u1" }),
        message("m3", 3, { turnId: "u1", answers: { turnId: "u1", requestId: "ask" } }),
        message("m4", 4),
      ],
      [running],
    );
    expect(item(record, "m2")).toMatchObject({ steered: true, intoRun: "u1" });
    expect(item(record, "m3")).toMatchObject({ intoRun: "u1" });
    expect(item(record, "m4")).not.toHaveProperty("intoRun");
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

/**
 * An engine whose agent refuses the first `refusals` steers, folded as an app does: live, from a
 * snapshot taken before the request and every event after it, and reloaded, from a new snapshot.
 */
function followed(turns: ScriptStep[][], refusals: number) {
  const record = testRecord(recordPath(), { newId: randomUUID });
  const clock = manualClock();
  clock.advance(10_000);
  const agent = new ScriptedAgent({ capabilities: { canSteer: true }, turns });
  let left = refusals;
  const adapter: AgentAdapter = {
    kind: agent.kind,
    capabilities: () => agent.capabilities(),
    async openSession(input) {
      const session = await agent.openSession(input);
      return {
        subscribe: (listener) => session.subscribe(listener),
        startTurn: (turn) => session.startTurn(turn),
        async steerTurn(steer) {
          if (left > 0) {
            left--;
            throw new Error("The agent can't take a steer now.");
          }
          return session.steerTurn(steer);
        },
        interruptTurn: () => session.interruptTurn(),
        respond: (answer) => session.respond(answer),
        close: () => session.close(),
      };
    },
  };
  const bot: BotSetup = { folder: "/bots/ada", agent: "scripted", instructions: "Be brief." };
  const runner = createTurnRunner({
    record,
    agents: new Map([["scripted", adapter]]),
    resolveBot: async () => bot,
    live: new Live(),
    clock,
  });
  const worker = record.startWorker({ handlers: runner.handlers, now: clock.now });
  onTestFinished(() => runner.close());
  const taskId = taskIdOf(createTask(record));
  const read = () => {
    const shown = record.snapshot(taskId);
    return fromSnapshot({ t: "task.snapshot", taskId, ...shown, task: shown.task ?? null });
  };
  const start = read();
  /** The message, its transcript row and the task's turns, as a client reads them. */
  const view = (folded: ReturnType<typeof read>, messageId: string) => {
    const one = folded.messages.find((each) => each.id === messageId);
    const row = transcriptOf(taskId, folded, null).items.find(
      (each) => each.messageId === messageId,
    );
    return {
      status: one?.status,
      turnId: one?.turnId,
      handed: one?.handed,
      steerWaiting: row?.steerWaiting,
      turns: folded.turns.map((turn) => [turn.id, turn.status, turn.handed]),
    };
  };
  return {
    record,
    worker,
    agent,
    taskId,
    live: (messageId: string) =>
      view(applyEvents(start, record.eventsAfter(start.sequence, { taskId })), messageId),
    reloaded: (messageId: string) => view(read(), messageId),
  };
}

const commandOf = (record: EngineRecord) => {
  let n = 0;
  return (kind: string, payload: Record<string, unknown>) =>
    record.commit({ id: `person-${++n}`, kind, payload, at: 5000 });
};

const committed = (record: EngineRecord, match: (event: RecordEvent) => boolean) =>
  new Promise<RecordEvent>((resolve) => {
    const stop = record.subscribe((event) => {
      if (!match(event)) return;
      stop();
      resolve(event);
    });
  });

describe("a steer its program refused, sent now, as an app follows it and after a reload", () => {
  const REQUEST = "Write the long version.";
  const CORRECTION = "One line.";

  it("#3735: taken the second time: live and reloaded agree at each step, and the caption clears once it is given", async () => {
    const e = followed(
      [
        [
          { type: "say", pieces: ["Working on it."] },
          { type: "heed", saying: "Shorter: " },
        ],
      ],
      1,
    );
    const command = commandOf(e.record);
    const handedTurn = committed(e.record, (each) => each.kind === "turn.handed");
    command("message.send", { taskId: e.taskId, text: REQUEST });
    await handedTurn;
    const sent = command("message.send", { taskId: e.taskId, text: CORRECTION });
    const id = String(sent.events[0]?.payload.messageId);
    const requeued = committed(
      e.record,
      (each) => each.kind === "turn.queued" && each.payload.messageId === id,
    );
    await requeued;
    const refused = e.live(id);
    expect(refused).toMatchObject({ status: "sent", turnId: null, steerWaiting: undefined });
    expect(e.reloaded(id)).toEqual(refused);

    const before = e.record.snapshot(e.taskId).sequence;
    const handed = committed(
      e.record,
      (each) =>
        each.kind === "message.handed" && each.payload.messageId === id && each.sequence > before,
    );
    command("queued.send-now", { messageId: id });
    const waiting = e.live(id);
    expect(waiting).toMatchObject({ status: "steered", handed: false, steerWaiting: true });
    expect(e.reloaded(id)).toEqual(waiting);

    await handed;
    const taken = e.live(id);
    expect(taken).toMatchObject({ status: "steered", handed: true, steerWaiting: undefined });
    expect(e.reloaded(id)).toEqual(taken);

    await e.worker.drain();
    const done = e.live(id);
    expect(done).toMatchObject({ status: "steered", handed: true, steerWaiting: undefined });
    expect(done.turns.map(([, status]) => status)).toEqual(["finished"]);
    expect(e.reloaded(id)).toEqual(done);
    expect(e.agent.steered).toEqual([CORRECTION]);
  });

  it("#3735: refused twice: live and reloaded agree at each step, and it runs once as a turn of its own", async () => {
    const e = followed(
      [
        [
          { type: "say", pieces: ["Working on it."] },
          {
            type: "ask",
            id: "go",
            kind: "approval",
            prompt: "Go on?",
            options: [{ id: "yes", label: "Allow" }],
          },
        ],
        [{ type: "say", pieces: ["Done in one line."] }],
      ],
      2,
    );
    const command = commandOf(e.record);
    const asked = committed(e.record, (each) => each.kind === "request.changed");
    const turnId = String(
      command("message.send", { taskId: e.taskId, text: REQUEST }).events[0]?.payload.startsTurn,
    );
    await asked;
    const sent = command("message.send", { taskId: e.taskId, text: CORRECTION });
    const id = String(sent.events[0]?.payload.messageId);
    const queuedAfter = (after: number) =>
      committed(
        e.record,
        (each) =>
          each.kind === "turn.queued" && each.payload.messageId === id && each.sequence > after,
      );
    await queuedAfter(0);
    expect(e.reloaded(id)).toEqual(e.live(id));

    const second = queuedAfter(e.record.snapshot(e.taskId).sequence);
    command("queued.send-now", { messageId: id });
    const waiting = e.live(id);
    expect(waiting).toMatchObject({ status: "steered", handed: false, steerWaiting: true });
    expect(e.reloaded(id)).toEqual(waiting);

    await second;
    const again = e.live(id);
    expect(again).toMatchObject({ status: "sent", turnId: null, steerWaiting: undefined });
    expect(again.turns).toEqual([
      [turnId, "running", true],
      [expect.any(String), "queued", true],
    ]);
    expect(e.reloaded(id)).toEqual(again);

    command("request.answer", { turnId, requestId: "go", answer: { optionId: "yes" } });
    await e.worker.drain();
    const done = e.live(id);
    expect(done.turns.map(([, status]) => status)).toEqual(["finished", "finished"]);
    expect(e.reloaded(id)).toEqual(done);
    expect(e.agent.started.map((turn) => turn.text)).toEqual([REQUEST, CORRECTION]);
    expect(e.agent.steered).toEqual([]);
  });
});

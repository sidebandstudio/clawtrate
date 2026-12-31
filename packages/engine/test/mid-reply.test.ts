// A message a person sends while the bot replies (#3735). An agent that can steer is given it in
// the running turn, and the record says when its program was (`message.handed`, `Message.handed`);
// an agent that cannot leaves it waiting as a turn of its own. Either way its words reach the agent
// once, a Stop and a retry included, and a stopped turn's reply stays that turn's, before the newer
// answer. A steer the program refused waits as a turn of its own; sent now, each attempt writes its
// own events (#3751).
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { ScriptedAgent, type AgentAdapter, type ScriptStep } from "@clawtrate/agents";
import { describe, expect, it, onTestFinished } from "vitest";
import {
  createTurnRunner,
  Live,
  type BotSetup,
  type EngineRecord,
  type StoredEvent,
} from "../src/index.ts";
import { createTask, recordPath, taskIdOf, testRecord } from "./helpers.ts";
import { manualClock } from "./socket.ts";

const BOT: BotSetup = { folder: "/bots/ada", agent: "scripted", instructions: "Be brief." };
const ALLOW = [
  { id: "yes", label: "Allow" },
  { id: "no", label: "Decline" },
];
const REQUEST = "Write the long version of today's notes.";
const CORRECTION = "One line, and leave the numbers out.";

/** A record with a turn runner and its worker, the agent's opening held until `open`. */
function engine(agent: AgentAdapter, held = false) {
  const path = recordPath();
  const record = testRecord(path, { newId: randomUUID });
  const clock = manualClock();
  // Past every command's time, so what they queue is due.
  clock.advance(10_000);
  let open = () => {};
  const opening = held ? new Promise<void>((resolve) => (open = resolve)) : Promise.resolve();
  const opens = agent.openSession.bind(agent);
  const gated: AgentAdapter = {
    kind: agent.kind,
    capabilities: () => agent.capabilities(),
    openSession: async (input) => (await opening, opens(input)),
  };
  const runner = createTurnRunner({
    record,
    agents: new Map([["scripted", gated]]),
    resolveBot: async () => BOT,
    live: new Live(),
    clock,
  });
  const worker = record.startWorker({ handlers: runner.handlers, now: clock.now });
  onTestFinished(() => runner.close());
  return { record, path, worker, open, taskId: taskIdOf(createTask(record)) };
}

/** The agent, refusing the first `times` steers it is given, as a program that won't take one now. */
function refusing(agent: ScriptedAgent, times: number): AgentAdapter {
  let left = times;
  return {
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
}

let commands = 0;
const command = (record: EngineRecord, kind: string, payload: Record<string, unknown>) =>
  record.commit({ id: `person-${++commands}`, kind, payload, at: 5000 });

/** The message `text` sent to the task: its id, and the turn it started, if any. */
function send(record: EngineRecord, taskId: string, text: string) {
  const sent = command(record, "message.send", { taskId, text }).events.find(
    (event) => event.kind === "message.sent",
  )?.payload;
  return { messageId: String(sent?.messageId), startsTurn: sent?.startsTurn as string | undefined };
}

/** Resolves with the first committed event that matches. */
const until = (record: EngineRecord, match: (event: StoredEvent) => boolean) =>
  new Promise<StoredEvent>((resolve) => {
    const stop = record.subscribe((event) => {
      if (!match(event)) return;
      stop();
      resolve(event);
    });
  });

const the = (record: EngineRecord, taskId: string, messageId: string) =>
  record.snapshot(taskId).messages.find((message) => message.id === messageId);

/** The kinds of the task's events that name the message, in order. */
const naming = (record: EngineRecord, taskId: string, messageId: string) =>
  record
    .eventsAfter(0, { taskId })
    .filter((event) => event.payload.messageId === messageId)
    .map((event) => event.kind);

/** The events that name the message, each with its kind and the command that wrote it. */
const writes = (record: EngineRecord, taskId: string, messageId: string) =>
  record
    .eventsAfter(0, { taskId })
    .filter((event) => event.payload.messageId === messageId)
    .map((event) => [event.kind, event.commandId]);

/** How many receipts of each of the runner's steer outcomes the record keeps. */
function outcomes(path: string) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const count = (kind: string) =>
      Number(db.prepare("SELECT COUNT(*) AS n FROM receipts WHERE kind = ?").get(kind)?.n);
    return { hand: count("message.hand"), requeue: count("message.requeue") };
  } finally {
    db.close();
  }
}

/** What the agent was given: each turn's words, then each steer's. */
const given = (agent: ScriptedAgent) => ({
  turns: agent.started.map((turn) => turn.text),
  steers: [...agent.steered],
});

describe("a message sent while the bot replies", () => {
  it("#3735: joins a turn that can take it, recorded as given only once its program has it, and given once", async () => {
    const agent = new ScriptedAgent({
      capabilities: { canSteer: true },
      turns: [
        [
          { type: "say", pieces: ["Here is the long version."] },
          { type: "heed", saying: "Shorter, as asked: " },
        ],
      ],
    });
    const { record, worker, open, taskId } = engine(agent, true);
    const began = until(record, (event) => event.kind === "turn.began");
    const turnId = send(record, taskId, REQUEST).startsTurn!;
    await began;

    // The program is still opening: the steer is the turn's, and not given yet.
    const { messageId, startsTurn } = send(record, taskId, CORRECTION);
    expect(startsTurn).toBeUndefined();
    expect(the(record, taskId, messageId)).toMatchObject({
      status: "steered",
      turnId,
      handed: false,
    });
    const handed = until(
      record,
      (event) => event.kind === "message.handed" && event.payload.messageId === messageId,
    );
    open();
    await handed;
    expect(the(record, taskId, messageId)).toMatchObject({ status: "steered", handed: true });
    await worker.drain();

    const shown = record.snapshot(taskId);
    expect(shown.turns).toMatchObject([{ id: turnId, status: "finished" }]);
    expect(the(record, taskId, messageId)).toMatchObject({
      status: "steered",
      turnId,
      handed: true,
    });
    expect(shown.messages.filter((message) => message.role === "bot").at(-1)).toMatchObject({
      turnId,
      text: `Shorter, as asked: ${CORRECTION}`,
    });
    expect(given(agent)).toEqual({ turns: [REQUEST], steers: [CORRECTION] });
    expect(naming(record, taskId, messageId)).toEqual(["message.sent", "message.handed"]);
    // A message that never steered says nothing of it.
    expect(shown.messages[0]).not.toHaveProperty("handed");
  });

  it("#3735: waits as a turn of its own where the turn can't take it, stays waiting after Send now, and runs once after the reply", async () => {
    const agent = new ScriptedAgent({
      turns: [
        [
          { type: "say", pieces: ["Here is the long version."] },
          { type: "ask", id: "go", kind: "approval", prompt: "Go on?", options: ALLOW },
        ],
        [{ type: "say", pieces: ["One line."] }],
      ],
    });
    const { record, worker, taskId } = engine(agent);
    const asked = until(record, (event) => event.kind === "request.changed");
    const turnId = send(record, taskId, REQUEST).startsTurn!;
    await asked;

    const { messageId, startsTurn } = send(record, taskId, CORRECTION);
    expect(startsTurn).toBeDefined();
    const waiting = the(record, taskId, messageId);
    expect(waiting).toMatchObject({ status: "sent", turnId: null });
    expect(waiting).not.toHaveProperty("handed");
    const statuses = () => record.snapshot(taskId).turns.map((turn) => [turn.id, turn.status]);
    expect(statuses()).toEqual([
      [turnId, "running"],
      [startsTurn, "queued"],
    ]);
    // Send now can't give it to this turn: it keeps waiting, as it was.
    expect(command(record, "queued.send-now", { messageId }).receipt).toMatchObject({
      status: "refused",
      error: "The running turn can't take a message now. This one waits for it.",
    });
    expect(statuses()).toEqual([
      [turnId, "running"],
      [startsTurn, "queued"],
    ]);

    command(record, "request.answer", { turnId, requestId: "go", answer: { optionId: "yes" } });
    await worker.drain();
    expect(statuses()).toEqual([
      [turnId, "finished"],
      [startsTurn, "finished"],
    ]);
    expect(given(agent)).toEqual({ turns: [REQUEST, CORRECTION], steers: [] });
    expect(naming(record, taskId, messageId)).toEqual(["message.sent"]);
  });

  describe("sent just before Stop, then a retry", () => {
    it("#3735: taken in before Stop, it stays with the stopped turn and the retry is given only the request; the stopped reply stays before the newer answer", async () => {
      const stopped: ScriptStep[] = [
        { type: "say", pieces: ["Here is the long version, part one."] },
        { type: "heed", saying: "Noted: " },
        { type: "ask", id: "go", kind: "approval", prompt: "Go on?", options: ALLOW },
      ];
      const agent = new ScriptedAgent({
        capabilities: { canSteer: true },
        turns: [stopped, [{ type: "say", pieces: ["The short version."] }]],
      });
      const { record, worker, taskId } = engine(agent);
      const handedTurn = until(record, (event) => event.kind === "turn.handed");
      const first = send(record, taskId, REQUEST).startsTurn!;
      await handedTurn;
      const asked = until(record, (event) => event.kind === "request.changed");
      const { messageId } = send(record, taskId, CORRECTION);
      await asked;
      expect(the(record, taskId, messageId)).toMatchObject({ handed: true });

      command(record, "turn.stop", { turnId: first });
      await worker.drain();
      const retried = send(record, taskId, REQUEST);
      const retry = retried.startsTurn!;
      await worker.drain();

      const { turns, messages } = record.snapshot(taskId);
      expect(turns.map((turn) => [turn.id, turn.status])).toEqual([
        [first, "stopped"],
        [retry, "finished"],
      ]);
      // Given once: in the stopped turn, never on its own or again with the retry.
      expect(given(agent)).toEqual({ turns: [REQUEST, REQUEST], steers: [CORRECTION] });
      expect(naming(record, taskId, messageId)).toEqual(["message.sent", "message.handed"]);
      expect(the(record, taskId, messageId)).toMatchObject({ status: "steered", turnId: first });
      // The stopped turn's words stay its own, before the retry's; the newest answer is the retry's.
      const replies = messages.filter((message) => message.role === "bot");
      expect(replies.map((message) => [message.turnId, message.text])).toEqual([
        [first, "Here is the long version, part one."],
        [first, `Noted: ${CORRECTION}`],
        [retry, "The short version."],
      ]);
      const again = the(record, taskId, retried.messageId)!;
      expect(
        replies
          .filter((reply) => reply.turnId === first)
          .map((reply) => reply.ordinal < again.ordinal),
      ).toEqual([true, true]);
      expect(messages.at(-1)).toMatchObject({ role: "bot", turnId: retry, status: "whole" });
    });

    it("#3735: not yet taken in at Stop, it is never given to the stopped turn: it runs once as a turn of its own, and the retry after it once", async () => {
      const agent = new ScriptedAgent({
        capabilities: { canSteer: true },
        turns: [
          [{ type: "say", pieces: ["One line."] }],
          [{ type: "say", pieces: ["The long version."] }],
        ],
      });
      const { record, worker, open, taskId } = engine(agent, true);
      const began = until(record, (event) => event.kind === "turn.began");
      const first = send(record, taskId, REQUEST).startsTurn!;
      await began;
      const { messageId } = send(record, taskId, CORRECTION);
      expect(the(record, taskId, messageId)).toMatchObject({ status: "steered", handed: false });

      command(record, "turn.stop", { turnId: first });
      open();
      await worker.drain();
      const own = record.snapshot(taskId).turns.find((turn) => turn.messageId === messageId);
      expect(own).toMatchObject({ status: "finished", handed: true });
      // Its own turn's message now: no longer a steer, so nothing says whether one was given.
      const after = the(record, taskId, messageId);
      expect(after).toMatchObject({ status: "sent", turnId: null });
      expect(after).not.toHaveProperty("handed");

      const retry = send(record, taskId, REQUEST).startsTurn!;
      await worker.drain();
      const { turns, messages } = record.snapshot(taskId);
      expect(turns.map((turn) => [turn.id, turn.status, turn.handed])).toEqual([
        [first, "stopped", false],
        [own!.id, "finished", true],
        [retry, "finished", true],
      ]);
      expect(given(agent)).toEqual({ turns: [CORRECTION, REQUEST], steers: [] });
      expect(naming(record, taskId, messageId)).toEqual(["message.sent", "turn.queued"]);
      expect(
        messages.filter((message) => message.role === "bot").map((message) => message.turnId),
      ).toEqual([own!.id, retry]);
    });
  });

  describe("refused by the agent's program, then sent now", () => {
    it("#3735: taken the second time, its caption clears as it is given, the record says so as the app does, and it is given once", async () => {
      const scripted = new ScriptedAgent({
        capabilities: { canSteer: true },
        turns: [
          [
            { type: "say", pieces: ["Here is the long version."] },
            { type: "heed", saying: "Shorter, as asked: " },
          ],
        ],
      });
      const { record, path, worker, taskId } = engine(refusing(scripted, 1));
      const handedTurn = until(record, (event) => event.kind === "turn.handed");
      const turnId = send(record, taskId, REQUEST).startsTurn!;
      await handedTurn;

      // Refused: given (the mark is written before the program is), and waiting as its own turn.
      const { messageId } = send(record, taskId, CORRECTION);
      const requeued = until(
        record,
        (event) => event.kind === "turn.queued" && event.payload.messageId === messageId,
      );
      const own = String((await requeued).payload.turnId);
      expect(the(record, taskId, messageId)).toMatchObject({ status: "sent", turnId: null });
      expect(record.snapshot(taskId).turns.find((turn) => turn.id === own)).toMatchObject({
        status: "queued",
        handed: true,
      });
      expect(outcomes(path)).toEqual({ hand: 1, requeue: 1 });

      // Sent now: a steer again, not given until the program is given it this time.
      const before = record.snapshot(taskId).sequence;
      const handed = until(
        record,
        (event) =>
          event.kind === "message.handed" &&
          event.payload.messageId === messageId &&
          event.sequence > before,
      );
      command(record, "queued.send-now", { messageId });
      expect(the(record, taskId, messageId)).toMatchObject({
        status: "steered",
        turnId,
        handed: false,
      });
      await handed;
      expect(the(record, taskId, messageId)).toMatchObject({ status: "steered", handed: true });
      await worker.drain();

      const { turns, messages } = record.snapshot(taskId);
      expect(turns.map((turn) => [turn.id, turn.status])).toEqual([[turnId, "finished"]]);
      expect(the(record, taskId, messageId)).toMatchObject({
        status: "steered",
        turnId,
        handed: true,
      });
      expect(messages.filter((message) => message.role === "bot").at(-1)).toMatchObject({
        turnId,
        text: `Shorter, as asked: ${CORRECTION}`,
      });
      expect(given(scripted)).toEqual({ turns: [REQUEST], steers: [CORRECTION] });
      // Each attempt writes its own events, under a command of its own.
      const written = writes(record, taskId, messageId);
      expect(written.map(([kind]) => kind)).toEqual([
        "message.sent",
        "message.handed",
        "turn.queued",
        "message.steered",
        "message.handed",
      ]);
      expect(new Set(written.map(([, id]) => id)).size).toBe(written.length);
      expect(outcomes(path)).toEqual({ hand: 2, requeue: 1 });
    });

    it("#3735: refused again, it waits as a turn of its own once more and runs once after the reply, never dropped or given twice", async () => {
      const scripted = new ScriptedAgent({
        capabilities: { canSteer: true },
        turns: [
          [
            { type: "say", pieces: ["Here is the long version."] },
            { type: "ask", id: "go", kind: "approval", prompt: "Go on?", options: ALLOW },
          ],
          [{ type: "say", pieces: ["One line."] }],
        ],
      });
      const { record, path, worker, taskId } = engine(refusing(scripted, 2));
      const asked = until(record, (event) => event.kind === "request.changed");
      const turnId = send(record, taskId, REQUEST).startsTurn!;
      await asked;

      const queuedFor = (messageId: string, after: number) =>
        until(
          record,
          (event) =>
            event.kind === "turn.queued" &&
            event.payload.messageId === messageId &&
            event.sequence > after,
        );
      const { messageId } = send(record, taskId, CORRECTION);
      await queuedFor(messageId, 0);
      const second = queuedFor(messageId, record.snapshot(taskId).sequence);
      command(record, "queued.send-now", { messageId });
      expect(the(record, taskId, messageId)).toMatchObject({ status: "steered", handed: false });
      const own = String((await second).payload.turnId);

      // Waiting again, as the app shows it: a message of its own, not a steer, its turn given.
      const waiting = the(record, taskId, messageId);
      expect(waiting).toMatchObject({ status: "sent", turnId: null });
      expect(waiting).not.toHaveProperty("handed");
      const statuses = () =>
        record.snapshot(taskId).turns.map((turn) => [turn.id, turn.status, turn.handed]);
      expect(statuses()).toEqual([
        [turnId, "running", true],
        [own, "queued", true],
      ]);
      const written = writes(record, taskId, messageId);
      expect(written.map(([kind]) => kind)).toEqual([
        "message.sent",
        "message.handed",
        "turn.queued",
        "message.steered",
        "message.handed",
        "turn.queued",
      ]);
      expect(new Set(written.map(([, id]) => id)).size).toBe(written.length);
      expect(outcomes(path)).toEqual({ hand: 2, requeue: 2 });

      command(record, "request.answer", { turnId, requestId: "go", answer: { optionId: "yes" } });
      await worker.drain();
      expect(statuses()).toEqual([
        [turnId, "finished", true],
        [own, "finished", true],
      ]);
      expect(given(scripted)).toEqual({ turns: [REQUEST, CORRECTION], steers: [] });
    });

    it("#3735: sent now into a turn that ends before it is tried, a message given before stays given in its own turn", () => {
      const path = recordPath();
      const record = testRecord(path, { newId: randomUUID });
      const taskId = taskIdOf(createTask(record));
      const turnId = send(record, taskId, REQUEST).startsTurn!;
      command(record, "turn.begin", { turnId, canSteer: true });
      // Refused once, as the runner writes it: given, then its own turn.
      const { messageId } = send(record, taskId, CORRECTION);
      command(record, "message.hand", { messageId });
      command(record, "message.requeue", { messageId, refused: true });
      command(record, "queued.send-now", { messageId });
      expect(the(record, taskId, messageId)).toMatchObject({ status: "steered", handed: false });
      const db = new DatabaseSync(path, { readOnly: true });
      const steers = db
        .prepare("SELECT payload_json FROM effects WHERE kind = 'turn.steer' ORDER BY rowid")
        .all()
        .map((row) => JSON.parse(String(row.payload_json)) as Record<string, unknown>);
      db.close();
      // Its first steer, sent before anything was given, and the one Send now made.
      expect(steers.map((each) => [each.messageId, each.given])).toEqual([
        [messageId, undefined],
        [messageId, true],
      ]);

      // The turn ended first: the runner requeues it untried, saying it was given before.
      command(record, "turn.end", { turnId, status: "stopped" });
      const queued = command(record, "message.requeue", { messageId, given: true }).events;
      expect(queued.map((event) => [event.kind, event.payload.handed])).toEqual([
        ["turn.queued", true],
      ]);
      const own = record.snapshot(taskId).turns.find((turn) => turn.messageId === messageId);
      expect(own).toMatchObject({ status: "queued", handed: true });
      expect(record.view((state) => state.given(messageId))).toBe(true);
    });
  });
});

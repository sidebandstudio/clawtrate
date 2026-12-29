import { randomUUID } from "node:crypto";
import { copyFileSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  ScriptedAgent,
  type AgentAdapter,
  type AgentEvent,
  type ScriptStep,
} from "@clawtrate/agents";
import { describe, expect, it, onTestFinished } from "vitest";
import {
  createTurnRunner,
  EVENT_RETENTION_MS,
  Live,
  MAX_LANES,
  SESSION_IDLE_MS,
  STREAM_WRITE_MS,
  type BotSetup,
  type EngineRecord,
  type StoredEvent,
} from "../src/index.ts";
import { SAVED_ANSWERS_MIGRATION } from "../src/schema.ts";
import { startEngine } from "../src/start.ts";
import type { Message } from "../src/wire/frames.ts";
import {
  BEFORE_ANSWERS,
  BEFORE_ITEM_TIMES,
  BEFORE_REQUEST_ACTIONS,
  createTask,
  recordAt,
  recordPath,
  taskIdOf,
  testRecord,
} from "./helpers.ts";
import { manualClock, owner, SECRET, serve } from "./socket.ts";

const BOT: BotSetup = { folder: "/bots/ada", agent: "scripted", instructions: "Be brief." };
const YES_NO = [
  { id: "yes", label: "Yes" },
  { id: "no", label: "No" },
];

/** A record with a turn runner and its worker. `handled` resolves when an effect of a kind has run. */
function engine(
  agent: AgentAdapter,
  path = recordPath(),
  updated?: (agent: unknown, signal: AbortSignal) => Promise<number>,
  resolveBot: () => Promise<BotSetup> = async () => BOT,
) {
  // Ids that stay unique when a record is opened again.
  const record = testRecord(path, { newId: randomUUID });
  const live = new Live();
  const clock = manualClock();
  // Past every command's time, so what they queue is due.
  clock.advance(10_000);
  const runner = createTurnRunner({
    record,
    agents: new Map([["scripted", agent]]),
    resolveBot,
    live,
    clock,
    ...(updated !== undefined && { updated }),
  });
  const done = new Map<string, () => void>();
  const handlers = Object.fromEntries(
    Object.entries(runner.handlers).map(([kind, handle]) => [
      kind,
      async (effect: Parameters<typeof handle>[0]) => {
        const report = await handle(effect);
        done.get(kind)?.();
        return report;
      },
    ]),
  );
  const worker = record.startWorker({ handlers, now: clock.now });
  onTestFinished(() => runner.close());
  const handled = (kind: string) => new Promise<void>((resolve) => done.set(kind, resolve));
  return { record, live, clock, worker, handled, runner };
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

const asked = (record: EngineRecord, taskId: string) =>
  until(record, (event) => event.kind === "request.changed" && event.taskId === taskId);

let commands = 0;
const command = (record: EngineRecord, kind: string, payload: Record<string, unknown>) =>
  record.commit({ id: `person-${++commands}`, kind, payload, at: 5000 });

const send = (record: EngineRecord, taskId: string, text = "Hello") =>
  command(record, "message.send", { taskId, text });

const answer = (record: EngineRecord, turnId: string, requestId: string, optionId = "yes") =>
  command(record, "request.answer", { turnId, requestId, answer: { optionId } });

/** The id of the turn a sent message started. */
const turnOf = (result: ReturnType<typeof send>) => String(result.events[0]?.payload.startsTurn);

/** A pause of the scripted bot's that lasts until the test lets it go on (#4540). */
const PAUSE = 60_000;

/** A reply's last piece, that makes it whole. */
const wholeReply = (event: AgentEvent) => event.type === "message" && !event.streaming;

/**
 * A scripted bot whose `PAUSE` waits until `go`, `paused` resolving as it begins; its other pauses
 * take the clock's time. A whole reply said before `go` waits for it too, as a bot's last words
 * after a pause. What `unsaid` picks never comes.
 */
function pausing(
  turns: readonly (readonly ScriptStep[])[],
  unsaid: (event: AgentEvent) => boolean = () => false,
) {
  let pause = () => {};
  const paused = new Promise<void>((resolve) => (pause = resolve));
  let gone = false;
  let resolveGate = () => {};
  const gate = new Promise<void>((resolve) => (resolveGate = resolve));
  const go = () => {
    gone = true;
    resolveGate();
  };
  let clock: ReturnType<typeof engine>["clock"] | undefined;
  const agent = new ScriptedAgent({
    turns,
    clock: {
      sleep: async (ms) => {
        if (ms !== PAUSE) return clock?.advance(ms);
        pause();
        return gate;
      },
    },
  });
  const adapter: AgentAdapter = {
    kind: agent.kind,
    capabilities: () => agent.capabilities(),
    async openSession(input) {
      const session = await agent.openSession(input);
      return {
        subscribe: (listener) =>
          session.subscribe((event) => {
            if (unsaid(event)) return;
            if (gone || !wholeReply(event)) return listener(event);
            void gate.then(() => listener(event));
          }),
        startTurn: (turn) => session.startTurn(turn),
        steerTurn: (steer) => session.steerTurn(steer),
        interruptTurn: () => session.interruptTurn(),
        respond: (answer) => session.respond(answer),
        close: () => session.close(),
      };
    },
  };
  const made = engine(adapter);
  clock = made.clock;
  onTestFinished(go);
  return { ...made, paused, go, taskId: taskIdOf(createTask(made.record)) };
}

describe("turns", () => {
  it.each(["goes on", "is stopped", "is deleted", "waits no more as the engine closes"])(
    "#3024: a message sent while the task's idle program still ends waits for that, then %s",
    async (then) => {
      const agent = new ScriptedAgent({
        sessionId: "conversation-1",
        capabilities: { canResumeAfterRestart: true },
        turns: [[{ type: "say", pieces: ["First answer"] }]],
      });
      // The first program ends only when the test says so.
      const exit = Promise.withResolvers<void>();
      onTestFinished(() => exit.resolve());
      const open = agent.openSession.bind(agent);
      agent.openSession = async (input) => {
        const session = await open(input);
        if (agent.opened.length === 1) {
          const close = session.close.bind(session);
          session.close = async () => {
            await close();
            await exit.promise;
          };
        }
        return session;
      };
      const { record, worker, clock, runner } = engine(agent);
      const taskId = taskIdOf(createTask(record));
      const other = taskIdOf(createTask(record, "other"));
      send(record, taskId, "First");
      await worker.drain();
      clock.advance(SESSION_IDLE_MS);
      const began = until(record, (e) => e.taskId === taskId && e.kind === "turn.began");
      const turnId = turnOf(send(record, taskId, "Second"));
      await began;
      // Another task's message doesn't wait for it.
      const done = until(record, (e) => e.taskId === other && e.kind === "turn.ended");
      send(record, other, "Unrelated");
      await done;
      expect(agent.prompts).toEqual(["First", "Unrelated"]);
      expect(agent.opened).toHaveLength(2);
      if (then === "is stopped") {
        // The Stop doesn't wait for the program.
        const stopped = until(record, (e) => e.taskId === taskId && e.kind === "turn.ended");
        command(record, "turn.stop", { turnId });
        await stopped;
      }
      if (then === "is deleted") command(record, "task.delete", { taskId });
      if (then === "waits no more as the engine closes") {
        // The engine's own close waits for the program.
        let closed = false;
        const closing = runner.close().then(() => (closed = true));
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(closed).toBe(false);
        exit.resolve();
        await closing;
        return expect(agent.opened).toHaveLength(2);
      }
      exit.resolve();
      await worker.drain();
      if (then === "goes on") {
        expect(agent.opened[2]?.resumeSessionId).toBe("conversation-1");
        expect(agent.prompts.at(-1)).toBe("Second");
        return;
      }
      expect(agent.opened).toHaveLength(2);
      const { task, turns } = record.snapshot(taskId);
      if (then === "is stopped") expect(turns.at(-1)?.status).toBe("stopped");
      else expect(task).toBeUndefined();
    },
  );

  it("answers a message once, whole, with its pieces live in order and a bounded log", async () => {
    const pieces = Array.from({ length: 500 }, (_, index) => `word${index} `);
    const { record, live, clock, worker } = engine(
      new ScriptedAgent({ turns: [[{ type: "say", pieces }]] }),
    );
    const taskId = taskIdOf(createTask(record));
    const heard: string[] = [];
    // Each piece arrives 100 ms after the one before.
    live.follow(taskId, (piece) => (heard.push(piece.text), clock.advance(100)));
    const statuses: string[] = [];
    record.subscribe(() => {
      const status = record.snapshot(taskId).task?.status ?? "";
      if (statuses.at(-1) !== status) statuses.push(status);
    });
    const sent = send(record, taskId);
    expect(record.snapshot(taskId).turns.map((turn) => turn.status)).toEqual(["queued"]);
    await worker.drain();

    const { turns, messages } = record.snapshot(taskId);
    expect(statuses).toEqual(["queued", "running", "done"]);
    expect(turns).toMatchObject([{ id: turnOf(sent), status: "finished" }]);
    expect(messages.map(({ role, status }) => [role, status])).toEqual([
      ["person", "sent"],
      ["bot", "whole"],
    ]);
    expect(messages[1]?.text).toBe(pieces.join(""));
    // Every piece but the last, as text so far, in order; the last is the stored message.
    expect(heard).toHaveLength(pieces.length - 1);
    expect(heard.every((text, index) => text === pieces.slice(0, index + 1).join(""))).toBe(true);
    // Written when whole, and at most once each two seconds before that.
    const writes = record
      .eventsAfter(0, { taskId })
      .filter((event) => event.kind === "bot.message");
    expect(writes.length).toBeLessThanOrEqual(2 + (pieces.length * 100) / STREAM_WRITE_MS);
    expect(record.eventsAfter(0, { taskId }).length).toBeLessThan(40);
  });

  it("#7209: a device away for two days gets the same chat after old partial answers go", async () => {
    const path = recordPath();
    const pieces = Array.from({ length: 600 }, (_, i) => `word${i} `);
    const { record, live, clock, worker, runner } = engine(
      new ScriptedAgent({ turns: [[{ type: "say", pieces }]] }),
      path,
    );
    const taskId = taskIdOf(createTask(record));
    live.follow(taskId, () => clock.advance(100));
    const sent = record.commit({
      id: "from-tablet",
      kind: "message.send",
      payload: { taskId, text: "Hello" },
      from: { device: "tablet", allowed: "operate", owner: false },
      at: 5000,
    });
    expect(sent.events[0]?.payload.speaker).toMatchObject({ device: "tablet" });
    await worker.drain();
    const partials = record
      .eventsAfter(0)
      .filter((event) => event.kind === "bot.message" && event.payload.status === "streaming");
    expect(partials.length).toBeGreaterThan(10);
    const after = partials[2]!.sequence;
    expect(record.follow({ taskId, after }).mode).toBe("events");
    command(record, "task.mark", { taskId, unread: true });
    await worker.stop();
    await runner.close();
    record.close();
    const copy = recordPath();
    copyFileSync(path, copy);
    const original = testRecord(copy);
    const before = original.snapshot(taskId);
    expect(before.task?.unread).toBe(true);
    clock.jump(2 * EVENT_RETENTION_MS);
    const started = await startEngine({
      home: dirname(path),
      port: 0,
      ownerSecret: SECRET,
      agents: new Map(),
      env: {},
      clock,
    });
    try {
      for (let i = 0; i < 100; i++) clock.advance(60_000);
      const peer = await owner(started.port, null);
      peer.send({ t: "follow", stream: "task", taskId, after, limit: 1 });
      const latest = await peer.next();
      expect(latest.t).toBe("task.snapshot");
      expect(latest).toMatchObject({
        earlier: true,
        messages: [
          { text: pieces.join(""), status: "whole", createdAt: before.messages[1]!.createdAt },
        ],
      });
      peer.send({
        t: "read",
        id: "older",
        kind: "task.history",
        payload: { taskId, before: before.messages[1]!.id },
      });
      const older = await peer.next();
      expect(older.value).toMatchObject({
        messages: [{ text: "Hello", role: "person" }],
        earlier: false,
      });
      const phone = await owner(started.port);
      phone.send({ t: "follow", stream: "task", taskId, after: 0 });
      expect(await phone.next()).toMatchObject({
        t: "task.snapshot",
        messages: [{ text: "Hello" }, { text: pieces.join(""), status: "whole" }],
      });
    } finally {
      await started.close();
    }
    const reopened = testRecord(path);
    expect(reopened.snapshot(taskId)).toEqual({
      ...before,
      sequence: reopened.snapshot(taskId).sequence,
    });
    expect(reopened.eventsAfter(0, { taskId })).toEqual(
      original
        .eventsAfter(0, { taskId })
        .filter((event) => !partials.some((p) => p.sequence === event.sequence)),
    );
    expect(reopened.follow({ taskId, after }).mode).toBe("snapshot");
    expect(reopened.follow({ taskId, after: partials.at(-1)!.sequence }).mode).toBe("events");
    expect(
      reopened.commit({
        id: sent.receipt.commandId,
        kind: "message.send",
        at: clock.now(),
        payload: { taskId, text: "Hello" },
      }),
    ).toMatchObject({ committed: false, receipt: sent.receipt });
  });

  it("#4389: a thought sent piece by piece is stored at most every two seconds while it goes on, and whole once it ends", async () => {
    const pieces = Array.from({ length: 50 }, (_, index) => `step ${index}. `);
    const soFar = (count: number) => pieces.slice(0, count).join("");
    const thought = { type: "work", id: "thought", kind: "thinking", title: "Thinking" } as const;
    let clock: ReturnType<typeof engine>["clock"];
    // Each piece arrives 100 ms after the one before.
    const agent = new ScriptedAgent({
      turns: [
        [
          ...pieces.flatMap((_, index) => [
            { ...thought, detail: soFar(index + 1) },
            { type: "pause", ms: 100 } as const,
          ]),
          { ...thought, detail: soFar(pieces.length), status: "completed" },
          { type: "say", pieces: ["Done"] },
        ],
      ],
      clock: { sleep: async (ms) => clock.advance(ms) },
    });
    const { record, worker, ...made } = engine(agent);
    clock = made.clock;
    const taskId = taskIdOf(createTask(record));
    send(record, taskId);
    await worker.drain();
    const stored = record
      .eventsAfter(0, { taskId })
      .filter((event) => event.kind === "item.changed")
      .map(({ payload }) => [payload.status, payload.detail]);
    // The newest piece so far is written as each two seconds end (#4540), before the next comes.
    expect(stored).toEqual([
      ["running", soFar(1)],
      ["running", soFar(20)],
      ["running", soFar(40)],
      ["completed", soFar(50)],
    ]);
  });

  describe("#4540: the last piece of a reply or a thought that pauses", () => {
    const REPLY = ["One. ", "Two. ", "Three. ", "Four."];
    const replySoFar = (count: number) => REPLY.slice(0, count).join("");
    const thought = { type: "work", id: "thought", kind: "thinking", title: "Thinking" } as const;
    const THOUGHT = ["Step one. ", "Step two. ", "Step three. "];
    const thoughtSoFar = (count: number) => THOUGHT.slice(0, count).join("");
    const writes = (record: EngineRecord, taskId: string) =>
      record
        .eventsAfter(0, { taskId })
        .filter((event) => event.kind === "bot.message")
        .map((event) => event.payload.text);
    /**
     * A reply's pieces half a second apart, then a pause until the test lets it go on, as the bot
     * of `pausing` says them; with no whole reply, its run ends or is ended with a piece held.
     * `shown` is each piece the chat showed live.
     */
    const replyThenPause = (pieces = REPLY, apart = 500, whole = true) => {
      const made = pausing(
        [
          [
            { type: "say", pieces },
            { type: "pause", ms: PAUSE },
          ],
        ],
        whole ? undefined : wholeReply,
      );
      const shown: string[] = [];
      made.live.follow(made.taskId, (piece) => {
        shown.push(piece.text);
        made.clock.advance(apart);
      });
      return { ...made, shown };
    };
    /** From now on nothing more is written for the task, however long it waits. */
    const nothingAfter = (
      record: EngineRecord,
      taskId: string,
      clock: { advance(ms: number): void },
    ) => {
      const ended = record.snapshot(taskId).sequence;
      clock.advance(10 * STREAM_WRITE_MS);
      expect(record.eventsAfter(ended, { taskId })).toEqual([]);
    };

    it("#4540: a reply that grew twice within two seconds and then paused is read whole by a chat opened after them", async () => {
      const { record, clock, worker, paused, go, taskId } = replyThenPause();
      send(record, taskId);
      const drained = worker.drain();
      await paused;
      expect(record.snapshot(taskId).messages[1]?.text).toBe(replySoFar(1));

      clock.advance(STREAM_WRITE_MS);
      // A device that opens the chat now.
      const opened = record.snapshot(taskId).messages[1];
      expect(opened).toMatchObject({ role: "bot", text: replySoFar(3) });
      expect(opened?.status).not.toBe("whole");

      go();
      await drained;
      expect(record.snapshot(taskId).messages[1]).toMatchObject({
        text: replySoFar(4),
        status: "whole",
      });
    });

    it("#4540: a thought that grew twice within two seconds and then paused is read whole by a chat opened after them", async () => {
      const { record, clock, worker, paused, go, taskId } = pausing([
        [
          { ...thought, detail: thoughtSoFar(1) },
          { type: "pause", ms: 500 },
          { ...thought, detail: thoughtSoFar(2) },
          { type: "pause", ms: 500 },
          { ...thought, detail: thoughtSoFar(3) },
          { type: "pause", ms: PAUSE },
          { ...thought, detail: thoughtSoFar(3), status: "completed" },
          { type: "say", pieces: ["Done"] },
        ],
      ]);
      send(record, taskId);
      const drained = worker.drain();
      await paused;
      expect(record.snapshot(taskId).items[0]?.detail).toBe(thoughtSoFar(1));

      clock.advance(STREAM_WRITE_MS);
      expect(record.snapshot(taskId).items).toMatchObject([
        { status: "running", detail: thoughtSoFar(3) },
      ]);

      go();
      await drained;
      const details = record
        .eventsAfter(0, { taskId })
        .filter((event) => event.kind === "item.changed")
        .map((event) => [event.payload.status, event.payload.detail]);
      expect(details).toEqual([
        ["running", thoughtSoFar(1)],
        ["running", thoughtSoFar(3)],
        ["completed", thoughtSoFar(3)],
      ]);
    });

    it("#4540: many pieces within two seconds are written once, the newest, when the two seconds are over", async () => {
      const pieces = Array.from({ length: 15 }, (_, index) => `word${index} `);
      // A tenth of a second apart.
      const { record, clock, worker, paused, taskId } = replyThenPause([...pieces, "end."], 100);
      send(record, taskId);
      void worker.drain();
      await paused;
      expect(writes(record, taskId)).toEqual([pieces[0]]);

      clock.advance(STREAM_WRITE_MS);
      expect(writes(record, taskId)).toEqual([pieces[0], pieces.join("")]);
      clock.advance(10 * STREAM_WRITE_MS);
      expect(writes(record, taskId)).toHaveLength(2);
    });

    it("#4540: nothing held is written once the reply is whole", async () => {
      const { record, live, clock, worker } = engine(
        new ScriptedAgent({ turns: [[{ type: "say", pieces: REPLY }]] }),
      );
      const taskId = taskIdOf(createTask(record));
      live.follow(taskId, () => clock.advance(500));
      send(record, taskId);
      await worker.drain();
      clock.advance(10 * STREAM_WRITE_MS);
      expect(writes(record, taskId)).toEqual([replySoFar(1), replySoFar(4)]);
    });

    /** The kinds written for the task, in order, from its first piece of a reply or a thought. */
    const kinds = (record: EngineRecord, taskId: string) =>
      record
        .eventsAfter(0, { taskId })
        .map((event) => event.kind)
        .filter((kind) => ["bot.message", "item.changed", "turn.ended"].includes(kind));

    it("#4567: a reply stopped within two seconds of its last write keeps every word shown live, written before its end", async () => {
      const { record, clock, worker, paused, taskId, shown } = replyThenPause(REPLY, 500, false);
      const turnId = turnOf(send(record, taskId));
      const drained = worker.drain();
      await paused;
      expect(writes(record, taskId)).toEqual([replySoFar(1)]);
      command(record, "turn.stop", { turnId });
      await drained;

      expect(record.snapshot(taskId).turns).toMatchObject([{ status: "stopped" }]);
      // A device that opens the chat now reads all it was shown.
      expect(shown.at(-1)).toBe(replySoFar(3));
      expect(record.snapshot(taskId).messages[1]?.text).toBe(replySoFar(3));
      expect(writes(record, taskId)).toEqual([replySoFar(1), replySoFar(3)]);
      expect(kinds(record, taskId)).toEqual(["bot.message", "bot.message", "turn.ended"]);
      nothingAfter(record, taskId, clock);
    });

    it("#4567: a reply whose run failed keeps every word shown live, written before its end", async () => {
      const failed = { kind: "other", message: "Could not finish." } as const;
      const made = pausing(
        [
          [
            { type: "say", pieces: REPLY },
            { type: "end", outcome: "failed", failure: failed },
          ],
        ],
        wholeReply,
      );
      const { record, clock, worker, taskId } = made;
      const shown: string[] = [];
      made.live.follow(taskId, (piece) => {
        shown.push(piece.text);
        clock.advance(500);
      });
      send(record, taskId);
      await worker.drain();

      expect(record.snapshot(taskId).turns).toMatchObject([{ status: "failed" }]);
      expect(shown.at(-1)).toBe(replySoFar(3));
      expect(record.snapshot(taskId).messages[1]?.text).toBe(replySoFar(3));
      expect(kinds(record, taskId)).toEqual(["bot.message", "bot.message", "turn.ended"]);
      nothingAfter(record, taskId, clock);
    });

    it("#4567: a thought whose run was stopped keeps all of it, written before its end", async () => {
      // As a program that never says its thought ended.
      const { record, clock, worker, paused, taskId } = pausing(
        [
          [
            { ...thought, detail: thoughtSoFar(1) },
            { type: "pause", ms: 500 },
            { ...thought, detail: thoughtSoFar(2) },
            { type: "pause", ms: 500 },
            { ...thought, detail: thoughtSoFar(3) },
            { type: "pause", ms: PAUSE },
          ],
        ],
        (event) => event.type === "work_item" && event.status !== "running",
      );
      const turnId = turnOf(send(record, taskId));
      const drained = worker.drain();
      await paused;
      command(record, "turn.stop", { turnId });
      await drained;

      expect(record.snapshot(taskId).turns).toMatchObject([{ status: "stopped" }]);
      expect(record.snapshot(taskId).items[0]?.detail).toBe(thoughtSoFar(3));
      expect(kinds(record, taskId)).toEqual(["item.changed", "item.changed", "turn.ended"]);
      nothingAfter(record, taskId, clock);
    });

    it("#4567: a whole reply is kept as it is when its run ends right after it", async () => {
      const { record, clock, worker, paused, go, taskId } = replyThenPause();
      send(record, taskId);
      const drained = worker.drain();
      await paused;
      // Its last words, and then its end, come within two seconds of a piece held.
      go();
      await drained;

      expect(record.snapshot(taskId).turns).toMatchObject([{ status: "finished" }]);
      expect(record.snapshot(taskId).messages[1]).toMatchObject({
        text: replySoFar(4),
        status: "whole",
      });
      expect(writes(record, taskId)).toEqual([replySoFar(1), replySoFar(4)]);
      nothingAfter(record, taskId, clock);
    });

    it("#4567: a reply going on as the engine closes keeps every word shown live", async () => {
      const { record, clock, worker, runner, paused, taskId, shown } = replyThenPause(
        REPLY,
        500,
        false,
      );
      send(record, taskId);
      void worker.drain();
      await paused;
      await runner.close();
      expect(record.snapshot(taskId).messages[1]?.text).toBe(shown.at(-1));
      expect(writes(record, taskId)).toEqual([replySoFar(1), replySoFar(3)]);
      nothingAfter(record, taskId, clock);
    });
  });

  it("runs two tasks' turns at once and a task's own turns one after the other", async () => {
    const asks = [{ type: "ask", id: "q1", kind: "approval", prompt: "Go?", options: YES_NO }];
    const agent = new ScriptedAgent({
      turns: [
        [...asks, { type: "say", pieces: ["First"] }],
        [{ type: "say", pieces: ["Second"] }],
      ] as never,
    });
    const { record, worker } = engine(agent);
    const one = taskIdOf(createTask(record, "create-1"));
    const two = taskIdOf(createTask(record, "create-2"));

    const oneAsked = asked(record, one);
    const first = turnOf(send(record, one));
    const second = turnOf(send(record, one));
    await oneAsked;
    // The other task's turn runs while this one waits.
    const twoAsked = asked(record, two);
    const other = turnOf(send(record, two));
    await twoAsked;
    expect(record.snapshot(one).turns.map((turn) => turn.status)).toEqual(["running", "queued"]);
    expect(record.snapshot(two).task?.status).toBe("waiting");

    answer(record, first, "q1");
    answer(record, other, "q1");
    await worker.drain();
    const order = record
      .eventsAfter(0, { taskId: one })
      .filter((event) => event.kind === "turn.began" || event.kind === "turn.ended")
      .map((event) => `${event.kind} ${String(event.payload.turnId)}`);
    expect(order).toEqual([
      `turn.began ${first}`,
      `turn.ended ${first}`,
      `turn.began ${second}`,
      `turn.ended ${second}`,
    ]);
    expect(record.snapshot(one).messages.map((message) => message.text)).toEqual([
      "Hello",
      "Hello",
      "First",
      "Second",
    ]);
  });

  it("shows a work item and waits on a question; an answer or a skip carries the turn on", async () => {
    const agent = new ScriptedAgent({
      turns: [
        [
          { type: "work", id: "w1", kind: "command", title: "Run the tests" },
          { type: "ask", id: "q1", kind: "question", prompt: "Which branch?", options: YES_NO },
          { type: "work", id: "w1", kind: "command", title: "Run the tests", status: "completed" },
          { type: "say", pieces: ["Done"] },
        ],
        [
          { type: "ask", id: "q2", kind: "question", prompt: "Anything else?" },
          { type: "say", pieces: ["Skipped"] },
        ],
      ],
    });
    const { record, worker } = engine(agent);
    const taskId = taskIdOf(createTask(record));

    let waiting = asked(record, taskId);
    const first = turnOf(send(record, taskId));
    await waiting;
    let shown = record.snapshot(taskId);
    expect(shown.task).toMatchObject({ status: "waiting", waitingFor: "question" });
    expect(shown.items).toMatchObject([{ id: "w1", status: "running", title: "Run the tests" }]);
    expect(shown.requests).toMatchObject([{ id: "q1", status: "open", options: YES_NO }]);
    answer(record, first, "q1", "no");
    await worker.drain();
    shown = record.snapshot(taskId);
    expect(shown.items).toMatchObject([{ id: "w1", status: "completed" }]);
    expect(shown.requests).toMatchObject([{ status: "answered", answer: { optionId: "no" } }]);
    expect(shown.messages.at(-1)).toMatchObject({ role: "bot", text: "Done" });

    waiting = asked(record, taskId);
    const second = turnOf(send(record, taskId));
    await waiting;
    command(record, "request.skip", { turnId: second, requestId: "q2" });
    await worker.drain();
    shown = record.snapshot(taskId);
    expect(shown.requests.at(-1)).toMatchObject({ id: "q2", status: "skipped" });
    expect(shown.messages.at(-1)).toMatchObject({ role: "bot", text: "Skipped" });
    expect(shown.turns.map((turn) => turn.status)).toEqual(["finished", "finished"]);
    expect(shown.task?.status).toBe("done");
  });

  it("keeps a turn's reasoning, in order among its work, in the snapshot and an earlier page, through a restart", async () => {
    const thinking = (id: string, detail: string) =>
      ({
        type: "work",
        id,
        kind: "thinking",
        title: "Thinking",
        detail,
        status: "completed",
      }) as const;
    const path = recordPath();
    const { record, worker } = engine(
      new ScriptedAgent({
        turns: [
          [
            thinking("r1", "The soil looks dry."),
            { type: "work", id: "w1", kind: "command", title: "ls beds", status: "completed" },
            thinking("r2", "The north bed is driest."),
            { type: "say", pieces: ["Watered."] },
          ],
          [{ type: "say", pieces: ["Hello"] }],
        ],
      }),
      path,
    );
    const taskId = taskIdOf(createTask(record));
    const first = turnOf(send(record, taskId, "Check the beds"));
    await worker.drain();
    send(record, taskId);
    await worker.drain();
    const expected = [
      { id: "r1", kind: "thinking", detail: "The soil looks dry.", ordinal: 1 },
      { id: "w1", kind: "command", ordinal: 2 },
      { id: "r2", kind: "thinking", detail: "The north bed is driest.", ordinal: 3 },
    ];
    const reads = (kept: EngineRecord) => {
      const ofFirst = (items: readonly { turnId: string }[]) =>
        items.filter((item) => item.turnId === first);
      const snapshot = kept.snapshot(taskId);
      const before = snapshot.messages.at(-2)!.id;
      const earlier = kept.readers()["task.history"]!({ taskId, before, limit: 50 });
      if (earlier === undefined || !("value" in earlier)) throw new Error(JSON.stringify(earlier));
      return [
        ofFirst(snapshot.items),
        ofFirst((earlier.value as { items: { turnId: string }[] }).items),
      ];
    };
    expect(reads(record)).toMatchObject([expected, expected]);
    record.close();
    expect(reads(testRecord(path))).toMatchObject([expected, expected]);
  });

  it("#5658: a turn that starts while its program is updated opens no session before the end, and a Stop ends the wait", async () => {
    const scripted = new ScriptedAgent({ turns: [[{ type: "say", pieces: ["Done"] }]] });
    let opened = 0;
    const agent: AgentAdapter = {
      kind: scripted.kind,
      capabilities: () => scripted.capabilities(),
      openSession: (input) => {
        opened += 1;
        return scripted.openSession(input);
      },
    };
    let waits = Promise.withResolvers<() => void>();
    const { record, worker } = engine(agent, undefined, async (of, signal) => {
      expect(of).toBe("scripted");
      const { promise: over, resolve } = Promise.withResolvers<void>();
      signal.addEventListener("abort", () => resolve(), { once: true });
      waits.resolve(resolve);
      await over;
      return 0;
    });
    const stopped = taskIdOf(createTask(record));
    const turnId = turnOf(send(record, stopped));
    let drained = worker.drain();
    await waits.promise;
    expect(opened).toBe(0);
    command(record, "turn.stop", { turnId });
    await drained;
    expect(record.snapshot(stopped).turns).toMatchObject([{ status: "stopped" }]);
    expect(opened).toBe(0);

    waits = Promise.withResolvers();
    const waiting = taskIdOf(createTask(record, "create-2"));
    send(record, waiting);
    drained = worker.drain();
    const end = await waits.promise;
    const before = opened;
    end();
    await drained;
    expect(opened).toBe(before + 1);
    expect(record.snapshot(waiting).turns).toMatchObject([{ status: "finished" }]);
  });

  it("#5658: a bot set to ask before changes while its turn waits for an update asks in that turn, before what was sent after it", async () => {
    const done = [{ type: "say", pieces: ["Done"] }] as const;
    const scripted = new ScriptedAgent({ turns: [done, done] });
    const opened: unknown[] = [];
    const agent: AgentAdapter = {
      kind: scripted.kind,
      capabilities: () => scripted.capabilities(),
      openSession: (input) => {
        opened.push(input.permissionMode);
        return scripted.openSession(input);
      },
    };
    const path = recordPath();
    let permissions: "ask" | "full-access" = "full-access";
    let waited = 0;
    const waits = Promise.withResolvers<() => void>();
    const { record, worker } = engine(
      agent,
      path,
      async () => {
        waited += 1;
        if (waited > 1) return 1;
        const { promise: over, resolve } = Promise.withResolvers<void>();
        waits.resolve(resolve);
        await over;
        return 1;
      },
      async () => ({ ...BOT, permissions }),
    );
    const taskId = taskIdOf(createTask(record));
    const first = turnOf(send(record, taskId, "send-1"));
    const second = turnOf(send(record, taskId, "send-2"));
    const began: unknown[] = [];
    const unwatch = record.subscribe((event) => {
      if (event.kind === "turn.began") began.push(event.payload.turnId);
    });
    onTestFinished(unwatch);
    const drained = worker.drain();
    const end = await waits.promise;
    const db = new DatabaseSync(path);
    db.prepare("UPDATE bots SET permissions = 'ask'").run();
    db.close();
    permissions = "ask";
    end();
    await drained;
    expect(opened).toEqual(["ask"]);
    expect(began).toEqual([first, first, second]);
    expect(record.snapshot(taskId).turns).toMatchObject([
      { status: "finished" },
      { status: "finished" },
    ]);
  });

  it("#5658: a turn after an update of its program goes on in a new session, not in one from before", async () => {
    const done = [{ type: "say", pieces: ["Done"] }] as const;
    const scripted = new ScriptedAgent({ turns: [done, done, done, done] });
    let [opened, ran] = [0, 0];
    const agent: AgentAdapter = {
      kind: scripted.kind,
      capabilities: () => scripted.capabilities(),
      openSession: (input) => {
        opened += 1;
        return scripted.openSession(input);
      },
    };
    const { record, worker } = engine(agent, undefined, async () => ran);
    const taskId = taskIdOf(createTask(record));
    const turn = async (id: string) => {
      send(record, taskId, id);
      await worker.drain();
      expect(record.snapshot(taskId).turns.at(-1)).toMatchObject({ status: "finished" });
      return opened;
    };
    expect(await turn("send-1")).toBe(1);
    expect(await turn("send-2")).toBe(1);
    ran = 1;
    expect(await turn("send-3")).toBe(2);
    expect(await turn("send-4")).toBe(2);
  });

  it.each([
    ["", false],
    [", also with a setting of its bot changed in that wait", true],
  ])(
    "#5658: a message that waits for an update goes on in a new conversation, handed what was said, when its program no longer has the old one%s",
    async (_, changes) => {
      const says = (text: string) => ({ type: "say", pieces: [text] }) as const;
      const capabilities = { canResumeAfterRestart: true };
      const old = new ScriptedAgent({
        turns: [[says("On Friday, then.")]],
        sessionId: "old",
        capabilities,
      });
      const now = new ScriptedAgent({
        turns: [[says("Done")], [says("Done")]],
        sessionId: "new",
        gone: true,
        capabilities,
      });
      const opened: (string | undefined)[] = [];
      const agent: AgentAdapter = {
        kind: old.kind,
        capabilities: () => old.capabilities(),
        openSession: (input) => {
          opened.push(input.resumeSessionId);
          return (opened.length === 1 ? old : now).openSession(input);
        },
      };
      const path = recordPath();
      let ran = 0;
      const waits = Promise.withResolvers<() => void>();
      const { record, worker } = engine(agent, path, async () => {
        if (opened.length === 0 || ran === 1) return ran;
        const { promise: over, resolve } = Promise.withResolvers<void>();
        waits.resolve(resolve);
        await over;
        ran = 1;
        return ran;
      });
      const taskId = taskIdOf(createTask(record));
      send(record, taskId, "The launch is on Friday");
      await worker.drain();
      send(record, taskId, "Write the plan");
      const drained = worker.drain();
      const end = await waits.promise;
      if (changes) {
        const db = new DatabaseSync(path);
        db.prepare("UPDATE bots SET permissions = 'ask'").run();
        db.close();
      }
      end();
      await drained;
      expect(opened).toEqual([undefined, "old"]);
      const { turns, messages } = record.snapshot(taskId);
      expect(turns.at(-1)).toMatchObject({ status: "finished" });
      expect(messages.filter(({ role }) => role === "system")).toHaveLength(1);
      expect(now.prompts).toHaveLength(1);
      expect(now.prompts[0]).toMatch(
        /The launch is on Friday[^]*On Friday, then\.[^]*Write the plan$/u,
      );
    },
  );

  it("stops a turn in the middle, closes what it left open, and a second stop does nothing", async () => {
    const agent = new ScriptedAgent({
      turns: [
        [
          { type: "work", id: "w1", kind: "command", title: "Deploy" },
          { type: "ask", id: "a1", kind: "approval", prompt: "Deploy now?", options: YES_NO },
        ],
      ],
    });
    const { record, worker } = engine(agent);
    const taskId = taskIdOf(createTask(record));
    const waiting = asked(record, taskId);
    const turnId = turnOf(send(record, taskId));
    await waiting;

    command(record, "turn.stop", { turnId });
    await worker.drain();
    const shown = record.snapshot(taskId);
    expect(shown.turns).toMatchObject([{ status: "stopped", failureKind: null }]);
    expect(shown.items).toMatchObject([{ status: "interrupted" }]);
    expect(shown.requests).toMatchObject([{ status: "closed" }]);
    expect(shown.task?.status).toBe("stopped");

    const before = shown.sequence;
    const again = command(record, "turn.stop", { turnId });
    expect(again.receipt.status).toBe("accepted");
    expect(again.events).toEqual([]);
    await worker.drain();
    expect(record.snapshot(taskId).sequence).toBe(before);
  });

  it("F-448: keeps when a work item started and ended, by the engine's clock", async () => {
    const agent = new ScriptedAgent({
      turns: [
        [
          { type: "work", id: "w1", kind: "command", title: "Run the tests" },
          { type: "ask", id: "q1", kind: "question", prompt: "Which branch?", options: YES_NO },
          { type: "work", id: "w1", kind: "command", title: "Run the tests", status: "completed" },
          { type: "say", pieces: ["Done"] },
        ],
      ],
    });
    const { record, clock, worker } = engine(agent);
    const taskId = taskIdOf(createTask(record));
    const waiting = asked(record, taskId);
    const turnId = turnOf(send(record, taskId));
    await waiting;
    const started = clock.now();
    const [running] = record.snapshot(taskId).items;
    expect(running).toMatchObject({ status: "running", startedAt: started });
    expect(running).not.toHaveProperty("endedAt");

    clock.jump(1_000);
    answer(record, turnId, "q1");
    await worker.drain();
    expect(record.snapshot(taskId).items).toMatchObject([
      { status: "completed", startedAt: started, endedAt: started + 1_000 },
    ]);
  });

  it("F-448: a work item first reported already done keeps its end and no start", async () => {
    const agent = new ScriptedAgent({
      turns: [
        [
          { type: "work", id: "w1", kind: "command", title: "ls", status: "completed" },
          { type: "say", pieces: ["Done"] },
        ],
      ],
    });
    const { record, clock, worker } = engine(agent);
    const taskId = taskIdOf(createTask(record));
    send(record, taskId);
    await worker.drain();
    const [item] = record.snapshot(taskId).items;
    expect(item).toMatchObject({ status: "completed", endedAt: clock.now() });
    expect(item).not.toHaveProperty("startedAt");
  });

  it("F-448: a work item its turn's stop interrupted ends when the turn ended", async () => {
    const agent = new ScriptedAgent({
      turns: [
        [
          { type: "work", id: "w1", kind: "command", title: "Deploy" },
          { type: "ask", id: "a1", kind: "approval", prompt: "Deploy now?", options: YES_NO },
        ],
      ],
    });
    const { record, clock, worker } = engine(agent);
    const taskId = taskIdOf(createTask(record));
    const waiting = asked(record, taskId);
    const turnId = turnOf(send(record, taskId));
    await waiting;
    const started = clock.now();
    clock.jump(2_000);
    command(record, "turn.stop", { turnId });
    await worker.drain();
    const shown = record.snapshot(taskId);
    expect(shown.turns[0]?.endedAt).toBe(started + 2_000);
    expect(shown.items).toMatchObject([
      { status: "interrupted", startedAt: started, endedAt: started + 2_000 },
    ]);
  });

  it("steers a running turn when the agent can, else queues the message, which can be cancelled", async () => {
    const script = [
      [
        { type: "ask", id: "q1", kind: "approval", prompt: "Go?", options: YES_NO },
        { type: "say", pieces: ["Gone"] },
      ],
    ] as const;
    const steering = new ScriptedAgent({ turns: script, capabilities: { canSteer: true } });
    const steer = engine(steering);
    let taskId = taskIdOf(createTask(steer.record));
    let waiting = asked(steer.record, taskId);
    const running = turnOf(send(steer.record, taskId));
    await waiting;
    const steered = steer.handled("turn.steer");
    send(steer.record, taskId, "Use the staging server");
    await steered;
    expect(steering.steered).toEqual(["Use the staging server"]);
    expect(steer.record.snapshot(taskId).messages.at(-1)).toMatchObject({
      status: "steered",
      turnId: running,
    });
    answer(steer.record, running, "q1");
    await steer.worker.drain();
    expect(steer.record.snapshot(taskId).turns).toMatchObject([{ status: "finished" }]);

    const queue = engine(new ScriptedAgent({ turns: script }));
    taskId = taskIdOf(createTask(queue.record));
    waiting = asked(queue.record, taskId);
    const first = turnOf(send(queue.record, taskId));
    await waiting;
    const later = send(queue.record, taskId, "And then this");
    const messageId = String(later.events[0]?.payload.messageId);
    expect(queue.record.snapshot(taskId).turns.map((turn) => turn.status)).toEqual([
      "running",
      "queued",
    ]);
    expect(command(queue.record, "queued.cancel", { messageId }).events).toHaveLength(1);
    answer(queue.record, first, "q1");
    await queue.worker.drain();
    const shown = queue.record.snapshot(taskId);
    expect(shown.turns).toMatchObject([{ id: first, status: "finished" }]);
    expect(shown.messages.map((message) => message.text)).toEqual(["Hello", "Gone"]);
  });

  it("keeps a usage limit with its reset time, and fails once a turn whose agent will not open", async () => {
    const resetsAt = "2026-12-07T18:00:00.000Z";
    const limited = engine(
      new ScriptedAgent({
        turns: [
          [
            { type: "say", pieces: ["Work"] },
            {
              type: "end",
              outcome: "failed",
              failure: { kind: "usage_limit", resetsAt, message: "Limit reached" },
            },
          ],
        ],
      }),
    );
    let taskId = taskIdOf(createTask(limited.record));
    send(limited.record, taskId);
    await limited.worker.drain();
    expect(limited.record.snapshot(taskId).turns).toMatchObject([
      {
        status: "failed",
        failureKind: "usage-limit",
        failureMessage: "Limit reached",
        resetsAt: Date.parse(resetsAt),
      },
    ]);
    expect(limited.record.snapshot(taskId).task?.status).toBe("failed");

    const broken = new ScriptedAgent({ turns: [] });
    let opens = 0;
    broken.openSession = async () => {
      opens += 1;
      throw new Error("The agent is not installed.");
    };
    const failing = engine(broken);
    taskId = taskIdOf(createTask(failing.record));
    send(failing.record, taskId);
    await failing.worker.drain();
    expect(opens).toBe(1);
    expect(failing.record.snapshot(taskId).turns).toMatchObject([
      { status: "failed", failureKind: "other", failureMessage: "The agent is not installed." },
    ]);
  });

  it("after a restart, stops the turn with no line of its own, keeps its question open and resumes the conversation", async () => {
    const path = recordPath();
    const capabilities = { canResumeAfterRestart: true };
    const before = engine(
      new ScriptedAgent({
        capabilities,
        sessionId: "conversation-1",
        turns: [
          [
            { type: "work", id: "w1", kind: "search", title: "Look around" },
            { type: "ask", id: "q1", kind: "question", prompt: "Which one?", options: YES_NO },
          ],
        ],
      }),
      path,
    );
    const taskId = taskIdOf(createTask(before.record));
    const waiting = asked(before.record, taskId);
    const turnId = turnOf(send(before.record, taskId));
    await waiting;
    before.record.close();

    const agent = new ScriptedAgent({
      capabilities,
      turns: [[{ type: "say", pieces: ["Thanks"] }]],
    });
    const after = engine(agent, path);
    let shown = after.record.snapshot(taskId);
    expect(shown.turns).toMatchObject([
      { id: turnId, status: "stopped", failureKind: "engine-restarted" },
    ]);
    expect(shown.messages.every((message) => message.role !== "system")).toBe(true);
    expect(shown.items).toMatchObject([{ status: "interrupted" }]);
    expect(shown.requests).toMatchObject([{ id: "q1", status: "open" }]);
    expect(shown.task).toMatchObject({ status: "waiting", agentSessionId: "conversation-1" });

    answer(after.record, turnId, "q1");
    await after.worker.drain();
    shown = after.record.snapshot(taskId);
    expect(shown.requests).toMatchObject([{ status: "answered" }]);
    expect(shown.messages.slice(-2)).toMatchObject([
      { role: "person", text: 'Answer to "Which one?": Yes', answers: { turnId, requestId: "q1" } },
      { role: "bot", text: "Thanks" },
    ]);
    expect(shown.turns.map((turn) => turn.status)).toEqual(["stopped", "finished"]);
    expect(agent.opened.map((input) => input.resumeSessionId)).toEqual(["conversation-1"]);
  });

  it("keeps a question's answer as the person's message in its turn, at the time and after the calls it came after", async () => {
    const agent = new ScriptedAgent({
      turns: [
        [
          { type: "work", id: "w1", kind: "search", title: "Look around" },
          { type: "ask", id: "q1", kind: "question", prompt: "Which one?", options: YES_NO },
          { type: "say", pieces: ["Thanks"] },
        ],
      ],
    });
    const { record, worker } = engine(agent);
    const taskId = taskIdOf(createTask(record));
    const waiting = asked(record, taskId);
    const turnId = turnOf(send(record, taskId));
    await waiting;
    answer(record, turnId, "q1", "no");
    await worker.drain();
    const shown = record.snapshot(taskId);
    expect(shown.requests).toMatchObject([{ status: "answered", answer: { optionId: "no" } }]);
    // One turn: the answer went to the agent, not into a turn of its own.
    expect(shown.turns.map((turn) => turn.status)).toEqual(["finished"]);
    expect(
      shown.messages.map(({ role, text, status, turnId: turn }) => [role, text, status, turn]),
    ).toEqual([
      ["person", "Hello", "sent", null],
      ["person", "No", "sent", turnId],
      ["bot", "Thanks", "whole", turnId],
    ]);
    expect(shown.messages[1]).toMatchObject({
      answers: { turnId, requestId: "q1" },
      callsBefore: 1,
      createdAt: 5000,
    });
    expect(shown.messages[0]?.answers).toBeUndefined();
    expect(shown.messages[2]?.answers).toBeUndefined();
    // Given to the agent with the answer: what `read_task` and a conversation's handoff hold.
    expect(record.view((state) => state.given(shown.messages[1]!.id))).toBe(true);
  });

  it("F-113: reopens a question whose answer is cancelled before its turn begins", async () => {
    const agent = new ScriptedAgent({
      turns: [
        [{ type: "ask", id: "q1", kind: "question", prompt: "Which one?", options: YES_NO }],
        [{ type: "say", pieces: ["Thanks"] }],
      ],
    });
    const { record, worker } = engine(agent);
    const taskId = taskIdOf(createTask(record));
    const waiting = asked(record, taskId);
    const turnId = turnOf(send(record, taskId));
    await waiting;
    command(record, "turn.stop", { turnId });
    await worker.drain();
    const given = answer(record, turnId, "q1");
    const sent = given.events.find((event) => event.kind === "message.sent");
    command(record, "queued.cancel", { messageId: sent?.payload.messageId });
    await worker.drain();
    let shown = record.snapshot(taskId);
    // The agent never had the answer: the question is open again, as it was before it.
    expect(shown.requests).toMatchObject([{ id: "q1", status: "open", answer: null }]);
    expect(shown.requests[0]).not.toHaveProperty("answeredAt");
    expect(shown.messages.filter((message) => message.answers !== undefined)).toEqual([]);

    answer(record, turnId, "q1", "no");
    await worker.drain();
    shown = record.snapshot(taskId);
    expect(shown.requests).toMatchObject([{ status: "answered", answer: { optionId: "no" } }]);
    expect(shown.messages.slice(-2)).toMatchObject([
      { role: "person", text: 'Answer to "Which one?": No', answers: { turnId, requestId: "q1" } },
      { role: "bot", text: "Thanks" },
    ]);
  });

  it("keeps no message for a skipped question or an approval's answer", async () => {
    const asks = (kind: "approval" | "question") =>
      new ScriptedAgent({
        turns: [
          [
            { type: "ask", id: "r1", kind, prompt: "Go?", options: YES_NO },
            { type: "say", pieces: ["Done"] },
          ],
        ],
      });
    for (const [kind, act] of [
      ["question", "skip"],
      ["approval", "answer"],
    ] as const) {
      const { record, worker } = engine(asks(kind));
      const taskId = taskIdOf(createTask(record));
      const waiting = asked(record, taskId);
      const turnId = turnOf(send(record, taskId));
      await waiting;
      if (act === "skip") command(record, "request.skip", { turnId, requestId: "r1" });
      else answer(record, turnId, "r1");
      await worker.drain();
      expect(record.snapshot(taskId).messages.map((message) => message.role)).toEqual([
        "person",
        "bot",
      ]);
    }
  });

  it("#6512: upgrading an old chat leaves its replies unsaved and lets me save one", async () => {
    const path = recordPath();
    const { record, worker } = engine(
      new ScriptedAgent({ turns: [[{ type: "say", pieces: ["By the gate."] }]] }),
      path,
    );
    const taskId = taskIdOf(createTask(record));
    send(record, taskId);
    await worker.drain();
    const before = record.snapshot(taskId);
    const messageId = before.messages[1]!.id;
    record.close();
    const db = new DatabaseSync(path);
    recordAt(db, SAVED_ANSWERS_MIGRATION - 1);
    db.close();

    const after = testRecord(path);
    const kinds = new Set(["codex"]);
    const list = () => after.savedAnswers(null, kinds, {}).value!.answers;
    expect(list()).toEqual([]);
    expect(after.saveAnswer(null, kinds, { messageId, saved: true }, 100)).toHaveProperty("value");
    expect(list()).toMatchObject([{ messageId, text: "By the gate." }]);
    expect(after.snapshot(taskId)).toEqual(before);
  });

  it("#6512: saved answers keep the exact message across reconnects and 200 newer messages without reading the task or running the bot", async () => {
    const say = (text: string) => ({ type: "say", pieces: [text] }) as const;
    const agent = new ScriptedAgent({
      turns: [
        [say("Same.")],
        [say("Same.")],
        Array.from({ length: 199 }, (_, i) => say(`Later ${i}`)),
      ],
    });
    const path = recordPath();
    const { record, worker, clock } = engine(agent, path);
    const taskId = taskIdOf(createTask(record));
    send(record, taskId);
    await worker.drain();
    send(record, taskId, "Again");
    await worker.drain();
    const [question, first, , second] = record.snapshot(taskId).messages;
    expect(first!.id).not.toBe(second!.id);
    const { port } = await serve(record, { clock });
    const peer = await owner(port);
    const save = (messageId: string) => peer.call("message.save", { messageId, saved: true });
    const before = record.snapshot(taskId);
    expect(await save(question!.id)).toMatchObject({ ok: false });
    expect(await save(first!.id)).toMatchObject({ ok: true });
    clock.advance(1);
    expect(await save(second!.id)).toMatchObject({ ok: true });
    clock.advance(1);
    expect(await save(first!.id)).toMatchObject({ ok: true });
    expect(record.snapshot(taskId)).toEqual(before);
    peer.socket.close();
    await peer.closed;

    send(record, taskId, "More");
    await worker.drain();
    const recent = record.snapshot(taskId, 200);
    expect(recent.messages).toHaveLength(200);
    expect(recent.messages[0]!.text).toBe("More");
    expect(recent.task?.unread).toBe(true);
    const db = new DatabaseSync(path);
    onTestFinished(() => db.close());
    const attempts = () => db.prepare("SELECT count(*) AS n FROM turn_attempts").get()!.n;
    expect(attempts()).toBe(3);
    const again = await owner(port);
    const list = async (payload = {}) => {
      again.send({ t: "read", id: "list", kind: "messages.saved", payload });
      return again.next();
    };
    const answer = { taskId, botId: "bot-1", text: "Same." };
    const newest = { ...answer, messageId: second!.id, savedAt: 10001 };
    expect(await list()).toMatchObject({
      ok: true,
      value: { answers: [newest, { ...answer, messageId: first!.id, savedAt: 10000 }], next: null },
    });
    const after = { at: newest.savedAt, id: newest.messageId };
    expect(await list({ limit: 1 })).toMatchObject({ value: { answers: [newest], next: after } });
    const page = await list({ after });
    expect(page).toMatchObject({
      value: { answers: [{ messageId: first!.id }], next: null },
    });
    const { saveId } = (page.value as { answers: { saveId: string }[] }).answers[0]!;
    for (let i = 0; i < 2; i++)
      expect(
        await again.call("message.save", { messageId: first!.id, saved: false, saveId }),
      ).toMatchObject({ ok: true });
    expect(await list()).toMatchObject({ value: { answers: [newest] } });
    again.send({ t: "read", id: "find", kind: "messages.search", payload: { text: "Same." } });
    const found = (await again.next()).value as { hits: { messageId: string }[] };
    expect(found.hits.map((hit) => hit.messageId).sort()).toEqual([first!.id, second!.id].sort());
    await worker.drain();
    expect(agent.started).toHaveLength(3);
    expect(attempts()).toBe(3);
    expect(record.snapshot(taskId, 200)).toEqual(recent);
    expect(command(record, "task.delete", { taskId }).receipt.status).toBe("accepted");
    expect(await list()).toMatchObject({ value: { answers: [], next: null } });
    expect(db.prepare("SELECT * FROM saved_answers").all()).toEqual([]);
  });

  it("sends a streaming reply to the task's sockets and refuses the runner's own commands", async () => {
    const { record, live, worker } = engine(
      new ScriptedAgent({ turns: [[{ type: "say", pieces: ["Hel", "lo"] }]] }),
    );
    const taskId = taskIdOf(createTask(record));
    const peer = await owner((await serve(record, { live })).port);
    peer.send({ t: "follow", stream: "task", taskId });
    expect(await peer.next()).toMatchObject({ t: "task.snapshot", turns: [], requests: [] });

    peer.send({ t: "command", id: "end-1", kind: "turn.end", payload: { status: "finished" } });
    expect(await peer.next()).toEqual({
      t: "result",
      id: "end-1",
      ok: false,
      reason: "unknown command",
    });

    send(record, taskId);
    await worker.drain();
    const frames = [];
    for (let frame = await peer.next(); ; frame = await peer.next()) {
      frames.push(frame);
      const events = (frame.events ?? []) as StoredEvent[];
      if (events.some((event) => event.kind === "turn.ended")) break;
    }
    const lives = frames.filter((frame) => frame.t === "task.live");
    expect(lives).toMatchObject([{ taskId, text: "Hel" }]);
    const stored = frames.flatMap((frame) => (frame.events ?? []) as StoredEvent[]);
    expect(stored.filter((event) => event.kind === "bot.message").at(-1)?.payload).toMatchObject({
      text: "Hello",
      status: "whole",
    });
  });

  it("answers, stops and steers turns while every lane holds a waiting turn", async () => {
    const agent = new ScriptedAgent({
      capabilities: { canSteer: true },
      turns: [
        [
          { type: "ask", id: "q1", kind: "approval", prompt: "Go?", options: YES_NO },
          { type: "say", pieces: ["Done"] },
        ],
      ],
    });
    const { record, handled } = engine(agent);
    const waiting: { taskId: string; turnId: string }[] = [];
    for (let lane = 0; lane < MAX_LANES; lane++) {
      const taskId = taskIdOf(createTask(record, `create-${lane}`));
      const turnAsked = asked(record, taskId);
      waiting.push({ taskId, turnId: turnOf(send(record, taskId)) });
      await turnAsked;
    }
    const [answered, stopped, steered] = waiting as [
      (typeof waiting)[0],
      (typeof waiting)[0],
      (typeof waiting)[0],
    ];
    const ended = (turnId: string) =>
      until(record, (event) => event.kind === "turn.ended" && event.payload.turnId === turnId);
    const answeredEnded = ended(answered.turnId);
    const stoppedEnded = ended(stopped.turnId);
    const steering = handled("turn.steer");
    answer(record, answered.turnId, "q1");
    command(record, "turn.stop", { turnId: stopped.turnId });
    send(record, steered.taskId, "Faster");
    expect((await answeredEnded).payload.status).toBe("finished");
    expect((await stoppedEnded).payload.status).toBe("stopped");
    await steering;
    expect(agent.steered).toEqual(["Faster"]);
  });

  it("never sends an approval's answer as a message once its turn is gone; a question's it does", async () => {
    const ask = (kind: "approval" | "question") =>
      new ScriptedAgent({
        turns: [[{ type: "ask", id: "r1", kind, prompt: "Delete the database?", options: YES_NO }]],
      });
    const thanks = () => new ScriptedAgent({ turns: [[{ type: "say", pieces: ["Thanks"] }]] });
    /** Answers the request, then closes the record before the answer reaches the agent. */
    const answerThenRestart = async (kind: "approval" | "question") => {
      const path = recordPath();
      const before = engine(ask(kind), path);
      const taskId = taskIdOf(createTask(before.record));
      const waiting = asked(before.record, taskId);
      const turnId = turnOf(send(before.record, taskId));
      await waiting;
      answer(before.record, turnId, "r1");
      const messageId = before.record
        .snapshot(taskId)
        .messages.find((message) => message.answers)?.id;
      if (kind === "question") {
        command(before.record, "message.react", { messageId, emoji: "\u{1f44d}" });
      }
      before.record.close();
      const after = engine(thanks(), path);
      await after.worker.drain();
      const shown = after.record.snapshot(taskId);
      if (kind === "question") {
        expect
          .soft(shown.messages.find((message) => message.answers)?.reactions)
          .toEqual(["\u{1f44d}"]);
        expect.soft(shown.turns.at(-1)?.messageId).toBe(messageId);
        const reply = command(after.record, "message.send", {
          taskId,
          text: "More",
          replyTo: messageId,
        });
        expect(reply.events[0]?.payload.replyTo).toMatchObject({ messageId });
      }
      return shown;
    };

    let shown = await answerThenRestart("approval");
    expect(shown.turns.map((turn) => turn.status)).toEqual(["stopped"]);
    expect(shown.requests).toMatchObject([{ status: "closed", answer: { optionId: "yes" } }]);
    expect(shown.messages.map((message) => message.role)).toEqual(["person"]);

    // The person answered the question, so their answer is sent, though the turn is gone.
    shown = await answerThenRestart("question");
    expect(shown.messages.filter((message) => message.answers)).toHaveLength(1);
    expect(shown.turns.map((turn) => turn.status)).toEqual(["stopped", "finished"]);
    expect(shown.messages.slice(-2)).toMatchObject([
      { role: "person", text: 'Answer to "Delete the database?": Yes' },
      { role: "bot", text: "Thanks" },
    ]);

    // Without a restart: the turn is stopped just as the answer goes out.
    const { record, worker } = engine(ask("approval"));
    const taskId = taskIdOf(createTask(record));
    const waiting = asked(record, taskId);
    const turnId = turnOf(send(record, taskId));
    await waiting;
    command(record, "turn.stop", { turnId });
    answer(record, turnId, "r1");
    await worker.drain();
    shown = record.snapshot(taskId);
    expect(shown.turns.map((turn) => turn.status)).toEqual(["stopped"]);
    expect(shown.requests).toMatchObject([{ status: "closed", answer: { optionId: "yes" } }]);
    expect(shown.messages).toHaveLength(1);
  });

  it("keeps how many calls its turn held when each message came into it, after the record is opened again", async () => {
    const path = recordPath();
    const before = engine(
      new ScriptedAgent({
        capabilities: { canSteer: true },
        turns: [
          [
            // Thinking is no call: it counts for nothing.
            { type: "work", id: "t1", kind: "thinking", title: "Thinking", status: "completed" },
            { type: "say", pieces: ["First"] },
            { type: "work", id: "w1", kind: "command", title: "ls", status: "completed" },
            { type: "ask", id: "q1", kind: "approval", prompt: "Go?", options: YES_NO },
            { type: "say", pieces: ["Then"] },
            { type: "work", id: "w2", kind: "file_change", title: "a.md", status: "completed" },
            { type: "say", pieces: ["Done"] },
          ],
        ],
      }),
      path,
    );
    const taskId = taskIdOf(createTask(before.record));
    const waiting = asked(before.record, taskId);
    const turnId = turnOf(send(before.record, taskId));
    await waiting;
    const steered = before.handled("turn.steer");
    send(before.record, taskId, "Use the staging server");
    await steered;
    answer(before.record, turnId, "q1");
    await before.worker.drain();
    const placed = [
      ["Hello", undefined],
      ["First", 0],
      ["Use the staging server", 1],
      ["Then", 1],
      ["Done", 2],
    ];
    // Each event a client folds live says it, as the stored message does.
    const events = before.record
      .eventsAfter(0, { taskId })
      .filter((event) => event.kind === "bot.message" || event.kind === "message.sent");
    expect(
      new Set(events.map((event) => [event.payload.text, event.payload.callsBefore].join())),
    ).toEqual(new Set(placed.map((each) => each.join())));
    before.record.close();

    const after = testRecord(path);
    onTestFinished(() => after.close());
    const { messages } = after.snapshot(taskId);
    const said = (read: readonly Message[]) => read.map((each) => [each.text, each.callsBefore]);
    expect(said(messages)).toEqual(placed);
    const history = after.readers()["task.history"]!({
      taskId,
      before: messages.at(-1)!.id,
      limit: 5,
    }) as { value: { messages: Message[] } };
    expect(said(history.value.messages)).toEqual(placed.slice(0, -1));
  });

  it("keeps a whole message final: later pieces for it are neither sent nor stored", async () => {
    const { record, live, worker } = engine(
      new ScriptedAgent({
        turns: [
          [
            { type: "say", id: "m1", pieces: ["Fin", "al"] },
            { type: "say", id: "m1", pieces: ["Lat", "er"] },
          ],
        ],
      }),
    );
    const taskId = taskIdOf(createTask(record));
    const heard: string[] = [];
    live.follow(taskId, (piece) => heard.push(piece.text));
    send(record, taskId);
    await worker.drain();
    expect(heard).toEqual(["Fin"]);
    const replies = record.snapshot(taskId).messages.filter((message) => message.role === "bot");
    expect(replies).toMatchObject([{ text: "Final", status: "whole" }]);
  });

  it("removes a stopped queued turn with its message; the task keeps its last turn's status", async () => {
    const { record, worker } = engine(
      new ScriptedAgent({ turns: [[{ type: "say", pieces: ["One"] }]] }),
    );
    const taskId = taskIdOf(createTask(record));
    send(record, taskId);
    await worker.drain();
    const queued = send(record, taskId, "Never mind");
    command(record, "turn.stop", { turnId: turnOf(queued) });
    await worker.drain();
    const shown = record.snapshot(taskId);
    expect(shown.turns).toMatchObject([{ status: "finished" }]);
    expect(shown.messages.map((message) => message.text)).toEqual(["Hello", "One"]);
    expect(shown.task?.status).toBe("done");
  });
});

describe("migration 48", () => {
  it("gives no message from before a question it answers", () => {
    const path = recordPath();
    const before = testRecord(path);
    const taskId = taskIdOf(createTask(before));
    send(before, taskId);
    before.close();
    const db = new DatabaseSync(path);
    // The version before answers were kept: 47, whose own columns stay.
    db.exec(`${BEFORE_ANSWERS} UPDATE meta SET value = '47' WHERE key = 'schema_version';`);
    db.close();
    const record = testRecord(path);
    onTestFinished(() => record.close());
    const [message] = record.snapshot(taskId).messages;
    expect(message).toMatchObject({ role: "person", text: "Hello" });
    expect(message).not.toHaveProperty("answers");
  });
});

describe("migration 38", () => {
  it("F-448: keeps every work item from before, with no times: none were kept", () => {
    const path = recordPath();
    const record = testRecord(path);
    const taskId = taskIdOf(createTask(record));
    record.close();
    const db = new DatabaseSync(path);
    db.exec(`
      ${BEFORE_ITEM_TIMES}
      INSERT INTO turns (id, task_id, message_id, status, created_at)
        VALUES ('u1', '${taskId}', 'm1', 'finished', 1);
      INSERT INTO items (turn_id, id, task_id, kind, status, title, detail_json, ordinal)
        VALUES ('u1', 'w1', '${taskId}', 'command', 'completed', 'ls', 'null', 1);
      UPDATE meta SET value = '37' WHERE key = 'schema_version';
    `);
    const before = db.prepare("SELECT * FROM items").all();
    db.close();

    const reopened = testRecord(path);
    onTestFinished(() => reopened.close());
    const [item] = reopened.snapshot(taskId).items;
    expect(item).toMatchObject({ id: "w1", status: "completed" });
    expect(item).not.toHaveProperty("startedAt");
    expect(item).not.toHaveProperty("endedAt");
    const after = new DatabaseSync(path);
    onTestFinished(() => after.close());
    expect(after.prepare("SELECT * FROM items").all()).toEqual(
      // And from 52, no item from before is a call of the engine's own; from 62, none found its
      // item already there; from 86, none says which given files it read.
      before.map((row) => ({
        ...row,
        started_at: null,
        ended_at: null,
        changes_json: null,
        engine_tool: null,
        engine_title: null,
        engine_existed: null,
        files_read_json: null,
      })),
    );
  });
});

describe("migration 82", () => {
  it("#4211: keeps the work item an approval is for, in its event and in the record", async () => {
    const agent = new ScriptedAgent({
      turns: [
        [
          { type: "work", id: "w1", kind: "command", title: "rm -rf /srv/media/cache/thumbs" },
          { type: "ask", id: "a1", kind: "approval", prompt: "rm", options: YES_NO, itemId: "w1" },
        ],
      ],
    });
    const { record } = engine(agent);
    const taskId = taskIdOf(createTask(record));
    const waiting = asked(record, taskId);
    send(record, taskId);
    expect((await waiting).payload).toMatchObject({ requestId: "a1", itemId: "w1" });
    expect(record.snapshot(taskId).requests).toMatchObject([{ id: "a1", itemId: "w1" }]);
  });
});

describe("migration 47", () => {
  it("F-721: keeps what an approval asks to do and when the person answered it", async () => {
    const action = { kind: "command", command: "rm -rf ~/Downloads/old-receipts" } as const;
    const agent = new ScriptedAgent({
      turns: [[{ type: "ask", id: "a1", kind: "approval", prompt: "rm", options: YES_NO, action }]],
    });
    const { record, worker } = engine(agent);
    const taskId = taskIdOf(createTask(record));
    const waiting = asked(record, taskId);
    const turnId = turnOf(send(record, taskId));
    await waiting;
    expect(record.snapshot(taskId).requests).toEqual([
      expect.not.objectContaining({ answeredAt: expect.anything() }),
    ]);
    answer(record, turnId, "a1");
    await worker.drain();
    expect(record.snapshot(taskId).requests).toMatchObject([
      { status: "answered", action, answeredAt: 5000 },
    ]);
  });

  it("F-721: reads a request kept before as it read then", () => {
    const path = recordPath();
    const record = testRecord(path);
    const taskId = taskIdOf(createTask(record));
    record.close();
    const db = new DatabaseSync(path);
    db.exec(`
      ${BEFORE_REQUEST_ACTIONS}
      INSERT INTO turns (id, task_id, message_id, status, created_at)
        VALUES ('u1', '${taskId}', 'm1', 'finished', 1);
      INSERT INTO requests (turn_id, id, task_id, kind, prompt, options_json, status, answer_json,
          created_at)
        VALUES ('u1', 'a1', '${taskId}', 'approval', 'ls', '[]', 'answered', '{"optionId":"yes"}', 2);
      UPDATE meta SET value = '46' WHERE key = 'schema_version';
    `);
    db.close();

    const reopened = testRecord(path);
    onTestFinished(() => reopened.close());
    expect(reopened.snapshot(taskId).requests).toEqual([
      {
        id: "a1",
        turnId: "u1",
        taskId,
        kind: "approval",
        prompt: "ls",
        options: [],
        status: "answered",
        answer: { optionId: "yes" },
        createdAt: 2,
      },
    ]);
  });
});

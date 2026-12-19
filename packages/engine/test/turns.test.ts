import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { ScriptedAgent, type AgentAdapter } from "@clawtrate/agents";
import { describe, expect, it, onTestFinished } from "vitest";
import {
  createTurnRunner,
  Live,
  MAX_LANES,
  SESSION_IDLE_MS,
  STREAM_WRITE_MS,
  type BotSetup,
  type EngineRecord,
  type StoredEvent,
} from "../src/index.ts";
import type { Message } from "../src/wire/frames.ts";
import {
  BEFORE_ANSWERS,
  BEFORE_ITEM_TIMES,
  BEFORE_REQUEST_ACTIONS,
  createTask,
  recordPath,
  taskIdOf,
  testRecord,
} from "./helpers.ts";
import { manualClock, owner, serve } from "./socket.ts";

const BOT: BotSetup = { folder: "/bots/ada", agent: "scripted", instructions: "Be brief." };
const YES_NO = [
  { id: "yes", label: "Yes" },
  { id: "no", label: "No" },
];

/** A record with a turn runner and its worker. `handled` resolves when an effect of a kind has run. */
function engine(agent: AgentAdapter, path = recordPath()) {
  // Ids that stay unique when a record is opened again.
  const record = testRecord(path, { newId: randomUUID });
  const live = new Live();
  const clock = manualClock();
  // Past every command's time, so what they queue is due.
  clock.advance(10_000);
  const runner = createTurnRunner({
    record,
    agents: new Map([["scripted", agent]]),
    resolveBot: async () => BOT,
    live,
    clock,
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
  return { record, live, clock, worker, handled };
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

describe("turns", () => {
  it.each(["resume", "stop", "delete"])(
    "F-754: a message during idle close waits for that task alone, then %s",
    async (next) => {
      const exit = Promise.withResolvers<void>();
      const agent = new ScriptedAgent({
        sessionId: "conversation-1",
        capabilities: { canResumeAfterRestart: true },
        turns: [[{ type: "say", pieces: ["First answer"] }], []],
      });
      const open = agent.openSession.bind(agent);
      let closing = false;
      let overlap = false;
      agent.openSession = async (input) => {
        if (input?.resumeSessionId && closing) overlap = true;
        const session = await open(input);
        if (agent.opened.length === 1) {
          const close = session.close.bind(session);
          session.close = async () => {
            closing = true;
            await exit.promise;
            await close();
            closing = false;
          };
        }
        return session;
      };
      const { record, worker, clock, handled } = engine(agent);
      const taskId = taskIdOf(createTask(record));
      const other = taskIdOf(createTask(record, "other"));
      send(record, taskId, "First");
      await worker.drain();
      clock.advance(SESSION_IDLE_MS);
      try {
        expect(closing).toBe(true);
        const began = until(record, (e) => e.taskId === taskId && e.kind === "turn.began");
        const turnId = turnOf(send(record, taskId, "Second"));
        await began;
        const done = until(record, (e) => e.taskId === other && e.kind === "turn.ended");
        send(record, other, "Unrelated");
        await done;
        expect(agent.opened.map((input) => input.resumeSessionId)).toEqual([undefined, undefined]);
        expect(agent.prompts).toEqual(["First", "Unrelated"]);
        if (next === "stop") {
          const stopped = handled("turn.interrupt");
          command(record, "turn.stop", { turnId });
          await stopped;
        }
        if (next === "delete") command(record, "task.delete", { taskId });
      } finally {
        exit.resolve();
      }
      await worker.drain();
      expect(closing).toBe(false);
      expect(overlap).toBe(false);
      if (next === "resume") {
        expect(agent.opened[2]?.resumeSessionId).toBe("conversation-1");
        expect(agent.prompts.at(-1)).toBe("Second");
        send(record, taskId, "Third");
        await worker.drain();
        expect(agent.opened).toHaveLength(3);
        expect(agent.prompts.at(-1)).toBe("Third");
      } else {
        expect(agent.opened).toHaveLength(2);
        if (next === "stop") expect(record.snapshot(taskId).turns.at(-1)?.status).toBe("stopped");
        else expect(record.snapshot(taskId).task).toBeUndefined();
      }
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
      // And from 52, no item from before is a call of the engine's own.
      before.map((row) => ({
        ...row,
        started_at: null,
        ended_at: null,
        changes_json: null,
        engine_tool: null,
        engine_title: null,
      })),
    );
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

// A queued message sent ahead of its turn, and what a follower of its task sees of it; a message
// sent to wait beside a turn that could take it.
import { randomUUID } from "node:crypto";
import { ScriptedAgent, type ScriptStep } from "@clawtrate/agents";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import {
  createTurnRunner,
  ENGINE_PROTOCOL,
  Live,
  type BotSetup,
  type EngineRecord,
  type StoredEvent,
} from "../src/index.ts";
import type { TaskFiles } from "../src/turns/files.ts";
import { recordPath, testRecord } from "./helpers.ts";
import { connect, manualClock, owner, SECRET, serve, type Frame } from "./socket.ts";

const BOT: BotSetup = { folder: "/bots/ada", agent: "scripted", instructions: "Be brief." };

let commands = 0;
const command = (record: EngineRecord, kind: string, payload: Record<string, unknown>) =>
  record.commit({ id: `person-${++commands}`, kind, payload, at: 5000 });

/** A record whose turns wait until `run` starts its runner and worker. */
function engine(options: { canSteer: boolean }) {
  const path = recordPath();
  const record = testRecord(path, { newId: randomUUID });
  const clock = manualClock();
  clock.advance(10_000);
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  // The first turn waits until `release`; the others say what they were sent.
  const first: ScriptStep[] = [{ type: "pause", ms: 1 }];
  const agent = new ScriptedAgent({
    turns: [first, ...Array.from({ length: 4 }, () => [])],
    clock: { sleep: () => held },
    capabilities: { canSteer: options.canSteer },
  });
  const taskId = taskOf(command(record, "task.create", { botId: "bot-1" }));
  const send = (text: string) => {
    const sent = command(record, "message.send", { taskId, text }).events[0]?.payload;
    return { messageId: String(sent?.messageId), turnId: String(sent?.startsTurn) };
  };
  const run = (files?: TaskFiles) => {
    const runner = createTurnRunner({
      record,
      agents: new Map([["scripted", agent]]),
      resolveBot: async () => BOT,
      live: new Live(),
      clock,
      ...(files && { files }),
    });
    onTestFinished(() => runner.close());
    return record.startWorker({ handlers: runner.handlers, now: clock.now });
  };
  return { path, record, clock, agent, taskId, send, run, release };
}

const taskOf = (result: { events: StoredEvent[] }) => String(result.events[0]?.taskId);

const until = (record: EngineRecord, match: (event: StoredEvent) => boolean) =>
  new Promise<StoredEvent>((resolve) => {
    const stop = record.subscribe((event) => {
      if (!match(event)) return;
      stop();
      resolve(event);
    });
  });

/** Presses send now from a socket that follows the task; gives its result and its task frames. */
async function pressFollowing(e: ReturnType<typeof engine>, messageId: string) {
  const { record, taskId, clock } = e;
  const server = await serve(record, { clock });
  const peer = await owner(server.port);
  const after = record.snapshot(taskId).sequence;
  peer.send({ t: "follow", stream: "task", taskId, after });
  expect(await peer.next()).toEqual({ t: "task.events", taskId, events: [] });
  peer.send({ t: "command", id: "now-1", kind: "queued.send-now", payload: { messageId } });
  const frames: Frame[] = [await peer.next(), await peer.next()];
  const result = frames.find((frame) => frame.t === "result");
  const events = frames.filter((frame) => frame.t === "task.events");
  return { result, events };
}

describe("queued.send-now", () => {
  it("gives a queued message to the running turn that can take it, in one frame", async () => {
    const e = engine({ canSteer: true });
    const first = e.send("Plan the release");
    const second = e.send("Also check the changelog");
    const began = until(e.record, (event) => event.kind === "turn.began");
    const worker = e.run();
    await began;

    const { result, events } = await pressFollowing(e, second.messageId);
    expect(result).toMatchObject({ ok: true, committed: true });
    // One frame: the message is never both waiting and given to the turn.
    expect(events).toHaveLength(1);
    expect((events[0]?.events as StoredEvent[]).map((event) => event.kind)).toEqual([
      "message.steered",
    ]);
    const { messages, turns } = e.record.snapshot(e.taskId);
    expect(turns.map((turn) => [turn.id, turn.status])).toEqual([[first.turnId, "running"]]);
    // It came into the turn before any of its items.
    expect(
      messages.map(({ id, status, turnId, callsBefore }) => [id, status, turnId, callsBefore]),
    ).toEqual([
      [first.messageId, "sent", null, undefined],
      [second.messageId, "steered", first.turnId, 0],
    ]);

    // A second press finds nothing waiting.
    const again = command(e.record, "queued.send-now", { messageId: second.messageId });
    expect(again.receipt).toMatchObject({
      status: "refused",
      error: "That message is not waiting.",
    });

    e.release();
    await worker.drain();
    expect(e.agent.steered).toEqual(["Also check the changelog"]);
    expect(e.record.snapshot(e.taskId).turns).toHaveLength(1);
  });

  it("#4325: files a bot was given with a message count as given when it is sent now again", async () => {
    const e = engine({ canSteer: true });
    e.send("Plan the release");
    const second = e.send("Here is the plan.");
    // Another bot sent it, with a file.
    const db = new DatabaseSync(e.path);
    const plan = { id: "plan", name: "plan.txt", type: "text/plain", size: 1 };
    db.prepare("UPDATE messages SET from_bot = 'nova', files_json = ? WHERE id = ?").run(
      JSON.stringify([plan]),
      second.messageId,
    );
    db.close();
    // The program takes no steer, so the message waits again though it was given.
    const open = e.agent.openSession.bind(e.agent);
    vi.spyOn(e.agent, "openSession").mockImplementation(async (input) =>
      Object.assign(await open(input), {
        steerTurn: () => Promise.reject(new Error("Not now")),
      }),
    );
    const receive = vi.fn<TaskFiles["receive"]>(() => []);
    const files = {
      ...{ receive, give: () => [], stored: () => [] },
      ...{ folder: () => "/files", close: () => {} },
    };
    const began = until(e.record, (event) => event.kind === "turn.began");
    const worker = e.run(files);
    await began;
    for (const givenBefore of [false, true]) {
      const waits = until(e.record, (event) => event.kind === "turn.queued");
      const { messageId } = second;
      expect(command(e.record, "queued.send-now", { messageId }).receipt.status).toBe("accepted");
      await waits;
      expect(receive).toHaveBeenLastCalledWith(e.taskId, "bot-1", ["plan"], givenBefore);
    }
    expect(receive).toHaveBeenCalledTimes(2);
    e.release();
    await worker.drain();
  });

  it("makes a queued message's turn the next to start when none is running", async () => {
    const e = engine({ canSteer: true });
    const first = e.send("One");
    const second = e.send("Two");
    const third = e.send("Three");

    const { result, events } = await pressFollowing(e, third.messageId);
    expect(result).toMatchObject({ ok: true, committed: true });
    expect(events).toHaveLength(1);
    const [moved] = events[0]?.events as StoredEvent[];
    expect(moved).toMatchObject({
      kind: "turn.moved-first",
      payload: { turnId: third.turnId, behind: [first.turnId, second.turnId] },
    });
    // Waiting in the order they will start, each turn under its own id; each message keeps its place.
    const { messages, turns } = e.record.snapshot(e.taskId);
    expect(turns.map((turn) => [turn.id, turn.messageId, turn.status])).toEqual([
      [third.turnId, third.messageId, "queued"],
      [first.turnId, first.messageId, "queued"],
      [second.turnId, second.messageId, "queued"],
    ]);
    expect(messages.map((message) => message.text)).toEqual(["One", "Two", "Three"]);

    const started: string[] = [];
    e.record.subscribe((event) => {
      if (event.kind !== "turn.began") return;
      const turn = e.record.snapshot(e.taskId).turns.find((t) => t.id === event.payload.turnId);
      started.push(String(turn?.messageId));
    });
    e.release();
    await e.run().drain();
    expect(started).toEqual([third.messageId, first.messageId, second.messageId]);
    expect(e.record.snapshot(e.taskId).turns.map((turn) => turn.status)).toEqual([
      "finished",
      "finished",
      "finished",
    ]);
  });

  it("refuses while a turn runs that cannot take a message", async () => {
    const e = engine({ canSteer: false });
    e.send("One");
    const second = e.send("Two");
    const began = until(e.record, (event) => event.kind === "turn.began");
    const worker = e.run();
    await began;
    const pressed = command(e.record, "queued.send-now", { messageId: second.messageId });
    expect(pressed.receipt).toMatchObject({
      status: "refused",
      error: "The running turn can't take a message now. This one waits for it.",
    });
    e.release();
    await worker.drain();
  });

  it("keeps a check-in's queued turn its own, so its next run still finds it busy", () => {
    const { record } = engine({ canSteer: true });
    const created = command(record, "checkin.create", {
      botId: "bot-1",
      name: "Morning",
      text: "Plan the day.",
      schedule: { kind: "every", ms: 3_600_000, anchor: 10_000_000 },
      target: "one-task",
    });
    const checkInId = (created.events[0]?.payload.checkIn as { id: string }).id;
    const ran = command(record, "checkin.run", { checkInId });
    const taskId = String(ran.events.find((event) => event.kind === "message.sent")?.taskId);
    const sent = command(record, "message.send", { taskId, text: "Before that, one thing" });
    const messageId = sent.events[0]?.payload.messageId;
    const pressed = command(record, "queued.send-now", { messageId });
    expect(pressed.receipt.status).toBe("accepted");

    const runs = () => {
      const answer = record.readers()["checkin.runs"]?.({ checkInId });
      return (answer as { value: { runs: { status: string; turnId: string | null }[] } }).value
        .runs;
    };
    const turnId = runs().find((run) => run.status === "sent")?.turnId;
    expect(record.snapshot(taskId).turns.map((turn) => turn.id)).toEqual([
      sent.events[0]?.payload.startsTurn,
      turnId,
    ]);
    command(record, "checkin.run", { checkInId });
    expect(
      runs()
        .map((run) => run.status)
        .sort(),
    ).toEqual(["sent", "skipped-busy"]);
  });

  it("refuses a check-in's queued message", () => {
    const { record } = engine({ canSteer: true });
    const created = command(record, "checkin.create", {
      botId: "bot-1",
      name: "Morning",
      text: "Plan the day.",
      schedule: { kind: "every", ms: 3_600_000, anchor: 10_000_000 },
    });
    const checkInId = (created.events[0]?.payload.checkIn as { id: string }).id;
    const ran = command(record, "checkin.run", { checkInId });
    const sent = ran.events.find((event) => event.kind === "message.sent");
    expect(sent?.payload.checkInId).toBe(checkInId);
    const pressed = command(record, "queued.send-now", { messageId: sent?.payload.messageId });
    expect(pressed.receipt).toMatchObject({
      status: "refused",
      error: "Only a message you wrote can be sent now.",
    });
  });
});

describe("#4635: a message sent to wait", () => {
  it("#4635: waits for a turn of its own beside a running turn that takes a message, runs after it in order, and Send now still steers it", async () => {
    const e = engine({ canSteer: true });
    const first = e.send("Plan the release");
    const began = until(e.record, (event) => event.kind === "turn.began");
    const worker = e.run();
    await began;
    const { taskId } = e;
    const sent = (payload: Record<string, unknown>) =>
      command(e.record, "message.send", { taskId, ...payload }).events[0]?.payload;

    const later = sent({ text: "Then the changelog", queue: true });
    const after = sent({ text: "And the tests", queue: true });
    expect(later).not.toHaveProperty("status");
    expect(later?.startsTurn).toBeTypeOf("string");
    // Any other value is a message as before: it steers the turn that takes one.
    expect(sent({ text: "Use the new date", queue: "yes" })).toMatchObject({
      status: "steered",
      turnId: first.turnId,
    });
    expect(e.record.snapshot(taskId).turns.map((turn) => [turn.id, turn.status])).toEqual([
      [first.turnId, "running"],
      [later?.startsTurn, "queued"],
      [after?.startsTurn, "queued"],
    ]);

    const now = command(e.record, "queued.send-now", { messageId: String(after?.messageId) });
    expect(now.receipt.status).toBe("accepted");
    e.release();
    await worker.drain();
    expect(e.agent.steered).toEqual(["Use the new date", "And the tests"]);
    expect(e.agent.started.map((turn) => turn.text)).toEqual([
      "Plan the release",
      "Then the changelog",
    ]);
  });

  it("#4635: the welcome says the engine takes `queue`", async () => {
    const { port } = await serve(testRecord());
    const peer = await connect(port);
    peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: SECRET });
    expect(await peer.next()).toMatchObject({ t: "welcome", queueSends: true });
  });
});

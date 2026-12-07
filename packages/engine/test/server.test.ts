import { onTestFinished, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import {
  ENGINE_PROTOCOL,
  FOLLOW_MAX_EVENTS,
  MAX_CLIENT_FRAME_BYTES,
  startEngineServer,
  type EngineRecord,
} from "../src/index.ts";
import { createTask, sendMessage, taskIdOf, testRecord } from "./helpers.ts";

const SECRET = "owner-secret-4f1c";

type Frame = Record<string, unknown>;

async function serve(record: EngineRecord) {
  const server = await startEngineServer({ record, ownerSecret: SECRET });
  onTestFinished(() => server.close());
  return server;
}

/** A client that keeps every frame it is sent, in order. */
async function connect(port: number, path = "/ws") {
  const socket = new WebSocket(`ws://127.0.0.1:${port}${path}`);
  onTestFinished(() => socket.terminate());
  const texts: string[] = [];
  const queue: Frame[] = [];
  const waiting: ((frame: Frame) => void)[] = [];
  socket.on("message", (data) => {
    const text = String(data);
    texts.push(text);
    const frame = JSON.parse(text) as Frame;
    const waiter = waiting.shift();
    if (waiter) waiter(frame);
    else queue.push(frame);
  });
  const closed = new Promise<number>((resolve) => socket.on("close", resolve));
  await new Promise((resolve, reject) => {
    socket.once("open", resolve);
    socket.once("error", reject);
  });
  return {
    socket,
    texts,
    closed,
    send: (frame: Frame | string) =>
      socket.send(typeof frame === "string" ? frame : JSON.stringify(frame)),
    next: (): Promise<Frame> => {
      const frame = queue.shift();
      return frame ? Promise.resolve(frame) : new Promise((resolve) => waiting.push(resolve));
    },
  };
}

/** A client that said hello with the owner's secret. */
async function owner(port: number) {
  const peer = await connect(port);
  peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: SECRET });
  expect(await peer.next()).toMatchObject({ t: "welcome", scopes: ["read", "operate", "manage"] });
  return peer;
}

const sequences = (frame: Frame) =>
  (frame.events as { sequence: number }[]).map((event) => event.sequence);

describe("the engine's server", () => {
  it("refuses a first frame that is not hello, another protocol and a wrong secret, then closes", async () => {
    const { port } = await serve(testRecord());
    const cases: [Frame | string, string][] = [
      [{ t: "ping" }, "malformed"],
      ["not json", "malformed"],
      [{ t: "hello", protocol: ENGINE_PROTOCOL, credential: SECRET, extra: 1 }, "malformed"],
      [
        { t: "hello", protocol: ENGINE_PROTOCOL, credential: "x".repeat(MAX_CLIENT_FRAME_BYTES) },
        "malformed",
      ],
      [{ t: "hello", protocol: ENGINE_PROTOCOL + 1, credential: SECRET }, "protocol"],
      [{ t: "hello", protocol: ENGINE_PROTOCOL, credential: "not-the-secret" }, "credential"],
    ];
    for (const [frame, reason] of cases) {
      const peer = await connect(port);
      peer.send(frame);
      expect(await peer.next()).toEqual({ t: "refused", reason });
      expect(await peer.closed).toBe(1008);
      expect(peer.texts.join("\n")).not.toContain(SECRET);
    }
    await expect(connect(port, "/other")).rejects.toThrow("404");
  });

  it("commits a command and answers a repeat of its id the same, writing once", async () => {
    const record = testRecord();
    const peer = await owner((await serve(record)).port);
    const create = {
      t: "command",
      id: "create-1",
      kind: "task.create",
      payload: { botId: "bot-1", title: "Plan" },
    };
    peer.send(create);
    const first = await peer.next();
    expect(first).toEqual({
      t: "result",
      id: "create-1",
      ok: true,
      committed: true,
      sequence: 1,
      made: ["id-1"],
    });
    peer.send(create);
    expect(await peer.next()).toEqual({ ...first, committed: false });
    expect(record.shell().tasks.map((task) => task.id)).toEqual(["id-1"]);
  });

  it("refuses a command kind the scope table does not name, though the record could decide it", async () => {
    const record = testRecord(undefined, {
      deciders: { "bot.forget": () => ({ events: [], effects: [] }) },
    });
    const peer = await owner((await serve(record)).port);
    peer.send({ t: "command", id: "forget-1", kind: "bot.forget", payload: {} });
    expect(await peer.next()).toEqual({
      t: "result",
      id: "forget-1",
      ok: false,
      reason: "unknown command",
    });
    // Nothing was written under the id.
    expect(
      record.commit({ id: "forget-1", kind: "bot.forget", payload: {}, at: 1 }).committed,
    ).toBe(true);
  });

  it("follows the shell, and a task by events for a small gap or a snapshot for a large one", async () => {
    const record = testRecord();
    const taskId = taskIdOf(createTask(record)); // 1
    for (const id of ["a", "b", "c"]) sendMessage(record, taskId, id); // 2 to 4
    const peer = await owner((await serve(record)).port);

    peer.send({ t: "follow", stream: "shell" });
    expect(await peer.next()).toMatchObject({ t: "shell", sequence: 4, tasks: [{ id: taskId }] });
    const other = taskIdOf(createTask(record, "create-2")); // 5
    const shell = await peer.next();
    expect(shell).toMatchObject({ t: "shell", sequence: 5 });
    expect((shell.tasks as { id: string }[]).map((task) => task.id)).toEqual([other, taskId]);
    peer.send({ t: "unfollow", stream: "shell" });

    peer.send({ t: "follow", stream: "task", taskId, after: 1 });
    const small = await peer.next();
    expect(small).toMatchObject({ t: "task.events", taskId });
    expect(sequences(small)).toEqual([2, 3, 4]);

    for (let n = 0; n <= FOLLOW_MAX_EVENTS; n++) sendMessage(record, taskId, `more-${n}`);
    for (let n = 0; n <= FOLLOW_MAX_EVENTS; n++) {
      expect(sequences(await peer.next())).toEqual([6 + n]);
    }
    const head = 6 + FOLLOW_MAX_EVENTS;
    peer.send({ t: "follow", stream: "task", taskId, after: 4 });
    const large = await peer.next();
    expect(large).toMatchObject({
      t: "task.snapshot",
      taskId,
      sequence: head,
      task: { id: taskId },
    });
    expect(large.messages).toHaveLength(FOLLOW_MAX_EVENTS + 4);

    sendMessage(record, taskId, "live-1");
    sendMessage(record, taskId, "live-2");
    expect(sequences(await peer.next())).toEqual([head + 1]);
    expect(sequences(await peer.next())).toEqual([head + 2]);
  });

  it("gives two followers every event once, in order, and closes only the one that falls behind", async () => {
    const record = testRecord();
    const taskId = taskIdOf(createTask(record)); // 1
    const { port } = await serve(record);
    const fast = await owner(port);
    const slow = await owner(port);
    for (const peer of [fast, slow]) {
      peer.send({ t: "follow", stream: "task", taskId, after: 1 });
      expect(await peer.next()).toMatchObject({ t: "task.events", events: [] });
    }
    for (const id of ["a", "b", "c"]) sendMessage(record, taskId, id);
    for (const peer of [fast, slow]) {
      for (const sequence of [2, 3, 4]) expect(sequences(await peer.next())).toEqual([sequence]);
      peer.send({ t: "ping" });
      expect(await peer.next()).toEqual({ t: "pong" });
    }

    // The slow one stops reading. Each big event reaches the fast one before the next is sent,
    // while the slow one's unsent frames pile up past the limit (and past what the system buffers).
    slow.socket.pause();
    const big = 4 * 1024 * 1024;
    const count = 10;
    for (let n = 0; n < count; n++) {
      record.commit({
        id: `big-${n}`,
        kind: "message.send",
        payload: { taskId, text: "x".repeat(big) },
        at: 3000,
      });
      expect(sequences(await fast.next())).toEqual([5 + n]);
    }
    fast.send({ t: "ping" });
    expect(await fast.next()).toEqual({ t: "pong" });

    const before = slow.texts.length;
    slow.socket.resume();
    await slow.closed;
    expect(slow.texts.length - before).toBeLessThan(count);
  });

  it("closes every socket when it closes and leaves the record usable", async () => {
    const record = testRecord();
    const server = await serve(record);
    const peer = await owner(server.port);
    await server.close();
    expect(await peer.closed).toBe(1001);
    expect(createTask(record).committed).toBe(true);
  });
});

// A long frame, which an app that joins them gets in pieces.
import type { Socket } from "node:net";
import { expect, it, vi } from "vitest";
import type { WebSocket } from "ws";
import type { EngineRecord } from "../src/index.ts";
import { MAX_BUFFERED_BYTES, PART_CHARS } from "../src/server.ts";
import { createTask, taskIdOf, testRecord } from "./helpers.ts";
import { owner, serve, type Frame, type Peer } from "./socket.ts";

let commands = 0;
const run = (record: EngineRecord, kind: string, payload: Frame) =>
  record.commit({ id: `cmd-${++commands}`, kind, payload, at: 1000 });
/** A chat whose bot is at work, with these steps. */
function chat(record: EngineRecord, ...details: string[]): string {
  const taskId = taskIdOf(createTask(record, `task-${++commands}`));
  const sent = run(record, "message.send", { taskId, text: "Hi" });
  const turnId = String(
    sent.events.find(({ payload }) => payload.startsTurn !== undefined)!.payload.startsTurn,
  );
  run(record, "turn.begin", { turnId, canSteer: false });
  for (const [at, detail] of details.entries())
    run(record, "turn.item", {
      ...{ turnId, itemId: `s${at}`, kind: "command", status: "completed", title: "ls", detail },
    });
  return taskId;
}
const follow = (peer: Peer, taskId: string) => peer.send({ t: "follow", stream: "task", taskId });

it("#5913: an app that joins pieces gets a long frame in pieces, and any other app gets it whole", async () => {
  const record = testRecord();
  // Cut between the halves of characters too.
  const taskId = chat(record, "a🌱".repeat(PART_CHARS));
  const { port } = await serve(record);
  const other = await owner(port);
  follow(other, taskId);
  const whole = await other.next();
  expect(whole).toMatchObject({ t: "task.snapshot", taskId });

  const app = await owner(port);
  const said = await app.call("connection.understands", { parts: true });
  expect(said).toMatchObject({ ok: true, value: { parts: true } });
  follow(app, taskId);
  let text = "";
  for (let last = false, n = 0; !last; n += 1) {
    const part = await app.next();
    expect(part.t).toBe("part");
    expect(String(part.text).length).toBeLessThanOrEqual(PART_CHARS);
    text += String(part.text);
    last = part.last === true;
    if (last) expect(n).toBeGreaterThan(2);
  }
  expect(JSON.parse(text)).toEqual(whole);
  // What is sent meanwhile comes after the last piece, in its order, and a short one is never cut.
  follow(app, taskId);
  app.send({ t: "ping" });
  follow(app, taskId);
  app.send({ t: "ping" });
  const kinds: string[] = [];
  while (kinds.filter((kind) => kind === "pong").length < 2) {
    const { t, last } = await app.next();
    if (t !== "part" || last) kinds.push(String(t));
  }
  expect(kinds).toEqual(["part", "pong", "part", "pong"]);
});

/** The owner's app joins pieces. Nothing leaves the server's buffer until the test lets it. */
async function stuck(record: EngineRecord) {
  let waiting: number | undefined;
  let line: WebSocket | undefined;
  const { port } = await serve(record, {
    bufferedAmount(socket) {
      if (line === undefined) {
        line = socket;
        const send = socket.send.bind(socket) as (text: string, sent?: () => void) => void;
        socket.send = ((text: string, sent?: () => void) => {
          if (waiting !== undefined) waiting += Buffer.byteLength(text);
          send(text, sent);
        }) as typeof socket.send;
      }
      return waiting ?? 0;
    },
  });
  const app = await owner(port);
  await app.call("connection.understands", { parts: true });
  waiting = 0;
  /** The next frame, its pieces joined. */
  const next = async (): Promise<Frame> => {
    let text = "";
    for (;;) {
      const frame = await app.next();
      if (frame.t !== "part") return frame;
      text += String(frame.text);
      if (frame.last === true) return JSON.parse(text) as Frame;
    }
  };
  const stream = (line as unknown as { _socket: Socket })._socket;
  const drain = () => {
    waiting = 0;
    stream.emit("drain");
  };
  /** Wait for the server to take every request, even when its answers are still waiting. */
  const ping = () =>
    new Promise<void>((resolve) => {
      const heard = (data: Buffer) => {
        if (String(data) !== '{"t":"ping"}') return;
        line!.off("message", heard);
        resolve();
      };
      line!.on("message", heard);
      app.send({ t: "ping" });
    });
  return { app, next, waiting: () => waiting!, drain, ping };
}
const MIB = 1024 * 1024;
const steps = (count: number) => Array.from({ length: count }, () => "y".repeat(MIB));

it("#5913: a chat in pieces longer than the limit doesn't close the connection when more is sent behind it", async () => {
  const record = testRecord();
  const taskId = chat(record, ...steps(9));
  const { app, next, waiting } = await stuck(record);
  follow(app, taskId);
  expect(await next()).toMatchObject({ t: "task.snapshot", taskId });
  expect(waiting()).toBeGreaterThan(MAX_BUFFERED_BYTES);
  app.send({ t: "ping" });
  expect(await app.next()).toEqual({ t: "pong" });
});

it.each([
  { what: "a chat with a long run at work", sizes: [9], ended: false },
  { what: "a chat with a long finished run", sizes: [9], ended: true },
  { what: "each open chat", sizes: [9, 9, 9], ended: false },
])(
  "#5913: $what comes whole behind the shell, then what happens in it, on one connection",
  async ({ sizes, ended }) => {
    const record = testRecord();
    const taskIds = sizes.map((size) => chat(record, ...steps(size)));
    expect(new Set(taskIds).size).toBe(sizes.length);
    if (ended)
      for (const { id } of record.snapshot(taskIds[0]!, 1).turns)
        expect(run(record, "turn.end", { turnId: id, status: "finished" }).committed).toBe(true);
    const { app, next, waiting, drain, ping } = await stuck(record);
    app.send({ t: "follow", stream: "shell" });
    for (const taskId of taskIds) follow(app, taskId);
    app.send({ t: "unfollow", stream: "shell" });
    await ping();
    expect(await next()).toMatchObject({ t: "shell" });
    const heads = new Map<string, number>();
    for (const [at, taskId] of taskIds.entries()) {
      const snapshot = await next();
      expect(snapshot).toMatchObject({ t: "task.snapshot", taskId });
      expect(snapshot.items).toHaveLength(sizes[at]!);
      heads.set(taskId, Number(snapshot.sequence));
      expect(waiting()).toBeGreaterThan(MAX_BUFFERED_BYTES);
      expect(waiting()).toBeLessThan(10 * MIB);
      if (at + 1 < taskIds.length) drain();
    }
    expect(await next()).toEqual({ t: "pong" });
    for (const taskId of taskIds) {
      const { events } = run(record, "message.send", { taskId, text: "More" });
      for (const { sequence } of events.filter((event) => event.taskId === taskId)) {
        expect(sequence).toBeGreaterThan(heads.get(taskId)!);
        expect(await next()).toMatchObject({ t: "task.events", taskId, events: [{ sequence }] });
      }
    }
  },
);

it("#5913: an app that takes nothing and asks for one chat again and again is still let go", async () => {
  const record = testRecord();
  const taskId = chat(record, ...steps(5));
  const { app } = await stuck(record);
  for (let n = 0; n < 5; n += 1) follow(app, taskId);
  expect(await app.closed).toBe(1006);
});

it("#5913: many different chats wait their turn before the server reads them", async () => {
  const record = testRecord();
  const ids = Array.from({ length: MAX_BUFFERED_BYTES / MIB + 1 }, () => chat(record, ...steps(1)));
  const { app, next, waiting, drain, ping } = await stuck(record);
  const reads = vi.spyOn(record, "snapshot");
  for (const id of ids) follow(app, id);
  await ping();
  expect(waiting()).toBeLessThan(2 * MIB);
  expect(reads).toHaveBeenCalledTimes(1);
  for (const taskId of ids) {
    expect(await next()).toMatchObject({ t: "task.snapshot", taskId });
    expect(waiting()).toBeLessThan(2 * MIB);
    drain();
  }
  expect(await next()).toEqual({ t: "pong" });
});

it("#5913: a phone reconnects with 514 unseen chats behind a blocked first snapshot", async () => {
  const record = testRecord();
  const ids = [chat(record, ...steps(9))];
  for (let i = 0; i < 513; i++) ids.push(taskIdOf(createTask(record, `open-${i}`)));
  const { app, next, waiting, drain, ping } = await stuck(record);
  for (const taskId of ids) {
    follow(app, taskId);
    app.send({
      t: "call",
      id: "task-unseen",
      kind: "task.unseen",
      payload: { taskId, unseen: true },
    });
  }
  await Promise.race([ping(), app.closed]);
  expect(waiting()).toBeGreaterThan(MAX_BUFFERED_BYTES);
  for (const taskId of ids) {
    expect(await next()).toMatchObject({ t: "task.snapshot", taskId });
    expect(await next()).toMatchObject({ t: "answer", id: "task-unseen", ok: true });
    if (waiting() >= MIB) drain();
  }
  expect(await next()).toEqual({ t: "pong" });
});

it("#5913: A, B, A opens in order and a reload includes what changed while it waited", async () => {
  const record = testRecord();
  const a = chat(record, ...steps(9));
  const b = chat(record, ...steps(9));
  const { app, next, drain, ping } = await stuck(record);
  follow(app, a);
  follow(app, b);
  follow(app, a);
  await ping();
  const { events } = run(record, "message.send", { taskId: a, text: "More" });
  expect(await next()).toMatchObject({ t: "task.snapshot", taskId: a });
  drain();
  expect(await next()).toMatchObject({ t: "task.snapshot", taskId: b });
  drain();
  expect(await next()).toMatchObject({
    t: "task.snapshot",
    taskId: a,
    sequence: events.at(-1)!.sequence,
  });
  expect(await next()).toEqual({ t: "pong" });
});

it("#5913: closing then reopening a waiting chat keeps its place and replays from the cursor", async () => {
  const record = testRecord();
  const a = chat(record, ...steps(1));
  const b = chat(record);
  const after = record.snapshot(b).sequence;
  const { app, next, drain, ping } = await stuck(record);
  const reads = vi.spyOn(record, "snapshot");
  follow(app, a);
  follow(app, b);
  app.send({ t: "unfollow", stream: "task", taskId: b });
  app.send({ t: "follow", stream: "task", taskId: b, after });
  const unseen = app.call("task.unseen", { taskId: b, unseen: true });
  await ping();
  const { events } = run(record, "message.send", { taskId: b, text: "Meanwhile" });
  expect(await next()).toMatchObject({ t: "task.snapshot", taskId: a });
  drain();
  expect(await next()).toEqual({ t: "task.events", taskId: b, events: [] });
  expect(await next()).toMatchObject({
    t: "task.events",
    taskId: b,
    events: events.map(({ sequence }) => ({ sequence })),
  });
  expect(await unseen).toMatchObject({ ok: true });
  expect(await next()).toEqual({ t: "pong" });
  expect(reads).toHaveBeenCalledTimes(1);
});

it("#5913: a queued live event cannot answer a later reopen of the same chat", async () => {
  const record = testRecord();
  const a = chat(record, ...steps(1));
  const b = chat(record);
  const after = record.snapshot(a).sequence;
  const { app, next, drain, ping } = await stuck(record);
  follow(app, a);
  expect(await next()).toMatchObject({ t: "task.snapshot", taskId: a });
  follow(app, b);
  await ping();
  const first = run(record, "message.send", { taskId: a, text: "Before closing" });
  app.send({ t: "unfollow", stream: "task", taskId: a });
  app.send({ t: "follow", stream: "task", taskId: a, after });
  await ping();
  const second = run(record, "message.send", { taskId: a, text: "Before catching up" });
  drain();
  expect(await next()).toMatchObject({ t: "task.snapshot", taskId: b });
  expect(await next()).toEqual({ t: "pong" });
  expect(await next()).toMatchObject({
    t: "task.events",
    taskId: a,
    events: [...first.events, ...second.events].map(({ sequence }) => ({ sequence })),
  });
  expect(await next()).toEqual({ t: "pong" });
});

it("#5913: deleting a running chat delivers its stop before its deletion while another opens", async () => {
  const record = testRecord();
  const a = chat(record, ...steps(1));
  const b = chat(record);
  const { app, next, drain, ping } = await stuck(record);
  follow(app, a);
  expect(await next()).toMatchObject({ t: "task.snapshot", taskId: a });
  follow(app, b);
  await ping();
  run(record, "task.delete", { taskId: a });
  drain();
  expect(await next()).toMatchObject({ t: "task.snapshot", taskId: b });
  expect(await next()).toEqual({ t: "pong" });
  for (const kind of ["turn.stopping", "task.deleted"])
    expect(await next()).toMatchObject({ t: "task.events", taskId: a, events: [{ kind }] });
});

it.each(["step", "pin", "earlier reaction"])(
  "#5913: large steps leave earlier pages in place unless something there changed (%s)",
  async (what) => {
    const record = testRecord();
    const first = chat(record, ...steps(1));
    const taskId = chat(record);
    run(record, "message.send", { taskId, text: "Next" });
    const { sequence: after, turns, messages } = record.snapshot(taskId);
    const { app, next, drain, ping } = await stuck(record);
    follow(app, first);
    await next();
    app.send({ t: "follow", stream: "task", taskId, after, limit: 1 });
    await ping();
    const turnId = turns[0]!.id;
    for (const itemId of ["one", "two"]) {
      const item = { turnId, itemId, kind: "command", status: "completed", title: "ls" };
      run(record, "turn.item", { ...item, detail: "x".repeat(600 * 1024) });
    }
    if (what === "pin") run(record, "task.pin", { taskId, pinned: true });
    if (what === "earlier reaction")
      run(record, "message.react", { messageId: messages[0]!.id, emoji: "\u{1f44d}" });
    drain();
    const page = await next();
    expect(page).toMatchObject({ t: "task.snapshot", taskId, earlier: true });
    expect(page.items).toHaveLength(2);
    expect(page.upToDate).toBe(what === "earlier reaction" ? undefined : true);
  },
);

it("#5913: an older page behind a follow includes reactions that arrive while it waits", async () => {
  const record = testRecord();
  const a = chat(record, ...steps(1));
  const taskId = chat(record);
  run(record, "message.send", { taskId, text: "Next" });
  const { sequence: after, messages, turns } = record.snapshot(taskId);
  const messageId = messages[0]!.id;
  const before = messages[1]!.id;
  // The order of the runs (#6412) comes with it: its own, and the one it is read before.
  const order = turns.map(({ id }) => id);
  expect(order).toHaveLength(2);
  const { app, next, drain, ping } = await stuck(record);
  follow(app, a);
  expect(await next()).toMatchObject({ t: "task.snapshot", taskId: a });
  app.send({ t: "follow", stream: "task", taskId, after });
  app.send({ t: "read", id: "page", kind: "task.history", payload: { taskId, before } });
  await ping();
  const emoji = "\u{1f44d}";
  expect(run(record, "message.react", { messageId, emoji }).committed).toBe(true);
  drain();
  expect(await next()).toMatchObject({ t: "task.events", events: [{ kind: "message.reacted" }] });
  expect(await next()).toMatchObject({
    t: "answer",
    id: "page",
    value: { messages: [{ id: messageId, reactions: [emoji] }], order },
  });
  expect(await next()).toEqual({ t: "pong" });
});

it("#5913: earlier pages of other chats wait behind a blocked follow without filling the queue", async () => {
  const record = testRecord();
  const first = chat(record, ...steps(1));
  const second = chat(record);
  const pages = Array.from({ length: 3 }, () => {
    const taskId = chat(record, ...steps(3));
    run(record, "message.send", { taskId, text: "Next" });
    return { taskId, before: record.snapshot(taskId, 1).messages[0]!.id };
  });
  const { app, next, drain, ping } = await stuck(record);
  follow(app, first);
  await next();
  follow(app, second);
  for (const payload of pages)
    app.send({ t: "read", id: payload.taskId, kind: "task.history", payload });
  expect(await Promise.race([ping(), app.closed])).toBeUndefined();
  drain();
  expect(await next()).toMatchObject({ t: "task.snapshot", taskId: second });
  for (const { taskId } of pages) {
    const page = await next();
    expect(page).toMatchObject({ t: "answer", id: taskId, ok: true });
    expect((page.value as Frame).items).toHaveLength(3);
    drain();
  }
  expect(await next()).toEqual({ t: "pong" });
});

it("#5913: a cursor in the future still gets a snapshot when the record catches up", async () => {
  const record = testRecord();
  const a = chat(record, ...steps(1));
  const b = chat(record);
  const after = record.snapshot(b).sequence + 1;
  const { app, next, drain, ping } = await stuck(record);
  follow(app, a);
  expect(await next()).toMatchObject({ t: "task.snapshot", taskId: a });
  app.send({ t: "follow", stream: "task", taskId: b, after });
  await ping();
  const { events } = run(record, "message.send", { taskId: b, text: "New" });
  drain();
  expect(await next()).toMatchObject({
    t: "task.snapshot",
    taskId: b,
    sequence: events.at(-1)!.sequence,
  });
  expect(await next()).toEqual({ t: "pong" });
});

it("#5913: automatic refreshes wait for room, and closing cancels a waiting read", async () => {
  const record = testRecord();
  const a = chat(record, ...steps(1));
  const b = chat(record, ...steps(1));
  const { app, next, drain, ping } = await stuck(record);
  follow(app, a);
  follow(app, b);
  await ping();
  expect(await next()).toMatchObject({ t: "task.snapshot", taskId: a });
  drain();
  expect(await next()).toMatchObject({ t: "task.snapshot", taskId: b });
  expect(await next()).toEqual({ t: "pong" });

  const reads = vi.spyOn(record, "snapshot");
  run(record, "person.join", { personId: "kit", name: "Kit", role: "manager" });
  await ping();
  expect(await next()).toEqual({ t: "pong" });
  expect(reads).not.toHaveBeenCalled();
  drain();
  expect(await next()).toMatchObject({ t: "task.snapshot", taskId: a, upToDate: true });
  expect(reads).toHaveBeenCalledTimes(1);
  app.socket.close();
  await app.closed;
  drain();
  expect(reads).toHaveBeenCalledTimes(1);
});

it("#5913: queued replies count the escaping added when they go out in pieces", async () => {
  const record = testRecord();
  const a = chat(record, ...steps(1));
  const b = chat(record);
  const { app, next, ping } = await stuck(record);
  follow(app, a);
  expect(await next()).toMatchObject({ t: "task.snapshot", taskId: a });
  follow(app, b);
  await ping();
  // The second layer of quotes takes the two replies past the limit.
  for (let i = 0; i < 2; i++) run(record, "message.send", { taskId: a, text: '"'.repeat(MIB + 1) });
  expect(await Promise.race([app.closed, ping().then(() => "still open")])).toBe(1006);
});

it("#5913: a large snapshot leaves earlier bytes on the same budget as later events", async () => {
  const record = testRecord();
  const a = chat(record, "x".repeat(900 * 1024));
  const b = chat(record, ...steps(9));
  const { app, next, waiting, ping } = await stuck(record);
  follow(app, a);
  expect(await next()).toMatchObject({ t: "task.snapshot", taskId: a });
  expect(waiting()).toBeLessThan(MIB);
  follow(app, b);
  expect(await next()).toMatchObject({ t: "task.snapshot", taskId: b });
  const say = () => run(record, "message.send", { taskId: a, text: "x".repeat(3.75 * MIB) });
  say();
  expect(await next()).toMatchObject({ t: "task.events", taskId: a });
  say();
  expect(await Promise.race([app.closed, ping().then(() => "still open")])).toBe(1006);
});

it("#5913: events ahead of and behind a waiting follow share the same byte limit", async () => {
  const record = testRecord();
  const a = chat(record, ...steps(1));
  const b = chat(record);
  const { app, next, ping } = await stuck(record);
  follow(app, a);
  expect(await next()).toMatchObject({ t: "task.snapshot", taskId: a });
  const say = () =>
    run(record, "message.send", { taskId: a, text: "x".repeat(MAX_BUFFERED_BYTES / 2) });
  say();
  expect(await next()).toMatchObject({ t: "task.events", taskId: a });
  follow(app, b);
  await ping();
  say();
  expect(await app.closed).toBe(1006);
});

import { describe, expect, it, vi } from "vitest";
import type { WebSocket } from "ws";
import type { EngineRecord, Shell, ShellTask } from "../src/index.ts";
import { createTask, taskIdOf, testRecord } from "./helpers.ts";
import { owner, serve, type Frame, type Peer } from "./socket.ts";

let commands = 0;
const run = (record: EngineRecord, kind: string, payload: Frame, at = 1000) =>
  record.commit({ id: `cmd-${++commands}`, kind, payload, at });
const say = (record: EngineRecord, taskId: string, text = "Hi") =>
  String(
    run(record, "message.send", { taskId, text }).events.find(
      ({ payload }) => payload.startsTurn !== undefined,
    )?.payload.startsTurn,
  );
/** A chat whose bot is at work. */
function atWork(record: EngineRecord) {
  const taskId = taskIdOf(createTask(record));
  const turnId = say(record, taskId);
  run(record, "turn.begin", { turnId, canSteer: false });
  return { taskId, turnId };
}
const step = (record: EngineRecord, turnId: string, more: Frame = {}) =>
  run(record, "turn.item", {
    ...{ turnId, itemId: "s1", kind: "command", status: "running", title: "ls" },
    ...more,
  });
const rowOf = (shell: Frame | Shell, taskId: string) =>
  (shell.tasks as ShellTask[]).find((task) => task.id === taskId);

/** What `peer` was sent up to now: all of it comes before the answer to a ping. */
async function soFar(peer: Peer): Promise<Frame[]> {
  peer.send({ t: "ping" });
  const frames: Frame[] = [];
  for (;;) {
    const frame = await peer.next();
    if (frame.t === "pong") return frames;
    frames.push(frame);
  }
}
const kinds = (frames: Frame[]) => frames.map((frame) => frame.t);

/** The engine's server, whose first `count` apps get each shell out only by `out`, in turn. */
async function slowly(record: EngineRecord, count = 1) {
  const waiting: (() => void)[] = [];
  const slow = new Set<WebSocket>();
  const { port } = await serve(record, {
    bufferedAmount(socket) {
      if (slow.size < count && !slow.has(socket)) {
        slow.add(socket);
        const send = socket.send.bind(socket) as (text: string, sent?: () => void) => void;
        socket.send = ((text: string, sent?: () => void) => {
          if (sent) waiting.push(sent);
          send(text);
        }) as typeof socket.send;
      }
      return 0;
    },
  });
  const peer = await owner(port);
  peer.send({ t: "follow", stream: "shell" });
  expect(await peer.next()).toMatchObject({ t: "shell" });
  return { port, peer, slow, waiting, out: () => waiting.shift()!() };
}

describe("when the shell goes to an app", () => {
  it("#5330: a step alone sends none, and one that changed files does", async () => {
    const record = testRecord();
    const { taskId, turnId } = atWork(record);
    const peer = await owner((await serve(record)).port);
    peer.send({ t: "follow", stream: "shell" });
    peer.send({ t: "follow", stream: "task", taskId });
    expect(kinds(await soFar(peer))).toEqual(["shell", "task.snapshot"]);

    step(record, turnId);
    step(record, turnId, { status: "completed", detail: "a.md" });
    // The open chat still shows each step at once.
    expect(kinds(await soFar(peer))).toEqual(["task.events", "task.events"]);

    step(record, turnId, {
      itemId: "s2",
      status: "completed",
      changes: [{ path: "a.md", kind: "made" }],
    });
    const [events, shell, ...rest] = await soFar(peer);
    expect(events).toMatchObject({ t: "task.events" });
    expect(rowOf(shell!, taskId)).toMatchObject({ changedFiles: 1, filesRev: 1 });
    expect(rest).toEqual([]);
  });

  it("#5330: all a step changes of the shell is when its chat last changed and by which event", () => {
    const record = testRecord();
    const { turnId } = atWork(record);
    const rest = () => {
      const { sequence: _, tasks, ...shell } = record.shell(1000);
      return { ...shell, tasks: tasks.map(({ updatedAt: _at, lastSequence: _by, ...row }) => row) };
    };
    const before = rest();
    for (const [n, more] of [
      { status: "running" },
      { status: "completed", detail: "Done" },
      { status: "failed" },
      { kind: "tool_call", title: "search", input: { words: "hotel" } },
      { kind: "reasoning", status: "completed", title: "Thinking", detail: "Hm." },
    ].entries()) {
      step(record, turnId, { itemId: `s${n}`, ...more });
      expect(rest()).toEqual(before);
    }
  });

  it("#5330: a run's start and end, a message, a wait for the person, a chat made or archived and a routine's result each send one at once", async () => {
    const record = testRecord();
    const taskId = taskIdOf(createTask(record));
    const peer = await owner((await serve(record)).port);
    peer.send({ t: "follow", stream: "shell" });
    await soFar(peer);
    const told = async () => {
      const frames = await soFar(peer);
      expect(kinds(frames)).toEqual(["shell"]);
      const { sequence, tasks } = record.shell(1000);
      expect(frames[0]).toMatchObject({ sequence });
      expect((frames[0]!.tasks as ShellTask[]).map(({ id }) => id)).toEqual(
        tasks.map(({ id }) => id),
      );
      return rowOf(frames[0]!, taskId);
    };

    const turnId = say(record, taskId, "Look");
    expect(await told()).toMatchObject({ status: "queued", preview: "Look" });
    run(record, "turn.begin", { turnId, canSteer: false });
    expect(await told()).toMatchObject({ status: "running" });
    run(record, "turn.message", { turnId, messageId: "m1", text: "I looked", whole: true });
    expect(await told()).toMatchObject({ preview: "I looked" });
    run(record, "turn.request", {
      ...{ turnId, requestId: "a1", kind: "approval", prompt: "Go on?", status: "open" },
      options: [{ id: "yes", label: "Yes" }],
    });
    expect(await told()).toMatchObject({ status: "waiting", waitingFor: "approval" });
    run(record, "turn.end", { turnId, status: "finished" });
    expect(await told()).toMatchObject({ status: "done" });
    const other = taskIdOf(run(record, "task.create", { botId: "bot-1" }));
    await told();
    expect(rowOf(record.shell(1000), other)).toBeDefined();
    run(record, "task.archive", { taskId });
    expect(await told()).toBeUndefined();

    // A routine's run: its chat, and what came of it.
    const schedule = { kind: "once", at: 2000 };
    const routine = { botId: "bot-1", name: "News", text: "Any news?", schedule };
    const checkInId = run(record, "checkin.create", routine).receipt.made[0]!;
    await told();
    const fired = record.commit({
      id: `effect:checkin:${checkInId}:2000`,
      kind: "checkin.fire",
      payload: { checkInId, slot: 2000 },
      at: 2000,
    });
    const its = fired.events.find((event) => event.kind === "task.created")!.taskId!;
    await told();
    const { turnId: ran } = fired.events.find((event) => event.kind === "checkin.ran")!.payload
      .run as { turnId: string };
    run(record, "turn.begin", { turnId: ran, canSteer: false });
    await told();
    step(record, ran);
    expect(await soFar(peer)).toEqual([]);
    run(record, "turn.message", { turnId: ran, messageId: "m2", text: "No news", whole: true });
    await told();
    run(record, "turn.end", { turnId: ran, status: "finished" });
    await told();
    expect(rowOf(record.shell(1000), its)).toMatchObject({ status: "done", preview: "No news" });
  });

  it("#5330: while one is on its way to a slow device no other goes, then only the newest, and another device waits for nothing", async () => {
    const record = testRecord();
    const { port, peer, waiting, out } = await slowly(record);
    const fast = await owner(port);
    fast.send({ t: "follow", stream: "shell" });
    await soFar(fast);

    for (const title of ["One", "Two", "Three"]) {
      run(record, "task.create", { botId: "bot-1", title });
      const [shell, ...rest] = await soFar(fast);
      expect((shell!.tasks as ShellTask[]).map((task) => task.title)).toContain(title);
      expect(rest).toEqual([]);
    }
    expect(await soFar(peer)).toEqual([]);

    out();
    const [shell, ...rest] = await soFar(peer);
    expect(rest).toEqual([]);
    const { sequence, tasks } = record.shell(1000);
    expect(shell).toMatchObject({ t: "shell", sequence, tasks });
    // Nothing changed since: none follows it.
    out();
    expect(await soFar(peer)).toEqual([]);
    expect(waiting).toEqual([]);
  });

  it("#5330: a slow device is told that a run ended while the shell before was on its way, with nothing after it", async () => {
    const record = testRecord();
    const { taskId, turnId } = atWork(record);
    const { peer, out } = await slowly(record);
    run(record, "turn.message", { turnId, messageId: "m1", text: "Done", whole: true });
    run(record, "turn.end", { turnId, status: "finished" });
    expect(await soFar(peer)).toEqual([]);
    out();
    const [shell] = await soFar(peer);
    expect(shell).toMatchObject({ t: "shell", sequence: record.shell(1000).sequence });
    expect(rowOf(shell!, taskId)).toMatchObject({ status: "done", preview: "Done" });
  });

  it("#5330: what else a slow device is sent doesn't wait for the shell, and keeps its order", async () => {
    const record = testRecord();
    const { peer, out } = await slowly(record);
    peer.send({ t: "command", id: "new", kind: "task.create", payload: { botId: "bot-1" } });
    const made = await peer.next();
    expect(made).toMatchObject({ t: "result", id: "new", ok: true });
    const [taskId] = made.made as string[];
    // A chat its shell doesn't have yet: followed, written in and answered all the same.
    peer.send({ t: "follow", stream: "task", taskId: taskId! });
    peer.send({ t: "command", id: "hi", kind: "message.send", payload: { taskId, text: "Hi" } });
    peer.send({ t: "read", id: "find", kind: "messages.search", payload: { text: "Hi" } });
    expect(kinds(await soFar(peer))).toEqual([
      "task.snapshot",
      "task.events", // the message
      "task.events", // its turn
      "result",
      "answer",
    ]);
    out();
    const [shell, ...rest] = await soFar(peer);
    expect(rowOf(shell!, taskId!)).toMatchObject({ preview: "Hi" });
    expect(rest).toEqual([]);
  });

  it("#5330: a command that changes nothing while a bot works still brings a shell its app can answer it by", async () => {
    const record = testRecord();
    const { taskId, turnId } = atWork(record);
    run(record, "task.pin", { taskId, pinned: true });
    const peer = await owner((await serve(record)).port);
    peer.send({ t: "follow", stream: "shell" });
    const [first] = await soFar(peer);

    // The record's head is a step's now, which no shell has told.
    step(record, turnId);
    expect(await soFar(peer)).toEqual([]);
    peer.send({ t: "command", id: "p", kind: "task.pin", payload: { taskId, pinned: true } });
    // Read together with the command, a ping is answered before the shell is out: hence the second.
    const [result, ...none] = await soFar(peer);
    const [shell, ...rest] = [...none, ...(await soFar(peer))];
    expect(kinds([result!, shell!, ...rest])).toEqual(["result", "shell"]);
    expect(result).toMatchObject({ ok: true, sequence: record.shell(1000).sequence });
    expect(result!.sequence).toBeGreaterThan(first!.sequence as number);
    expect(shell!.sequence).toBeGreaterThanOrEqual(result!.sequence as number);

    // One refused has nothing to wait for.
    peer.send({ t: "command", id: "q", kind: "task.pin", payload: { taskId: "no", pinned: true } });
    expect(kinds([...(await soFar(peer)), ...(await soFar(peer))])).toEqual(["result"]);
  });

  it("#5330: slow devices that are shown the same share one shell, until something changes", async () => {
    const record = testRecord();
    const { port, peer, waiting, out } = await slowly(record, 3);
    const peers = [peer, await owner(port), await owner(port)];
    for (const each of peers.slice(1)) {
      each.send({ t: "follow", stream: "shell" });
      await soFar(each);
    }
    expect(waiting).toHaveLength(3);
    const reads = vi.spyOn(record, "shell");
    createTask(record);
    for (const each of peers) expect(await soFar(each)).toEqual([]);
    const outToAll = () => peers.forEach(out);
    outToAll();
    for (const each of peers) expect(kinds(await soFar(each))).toEqual(["shell"]);
    expect(reads).toHaveBeenCalledTimes(1);

    const second = taskIdOf(createTask(record, "create-2"));
    outToAll();
    for (const each of peers) {
      const [shell] = await soFar(each);
      expect(rowOf(shell!, second)).toBeDefined();
    }
    expect(reads).toHaveBeenCalledTimes(2);
  });

  it("#5330: a socket cut while a shell is on its way is sent no other, and its app starts again with a whole one", async () => {
    const record = testRecord();
    const { port, peer, slow, waiting, out } = await slowly(record);
    const taskId = taskIdOf(createTask(record));
    expect(await soFar(peer)).toEqual([]);
    const [socket] = slow;
    const gone = new Promise((resolve) => socket!.once("close", resolve));
    peer.socket.terminate();
    await gone;
    out();
    expect(waiting).toEqual([]);
    const again = await owner(port);
    again.send({ t: "follow", stream: "shell" });
    const [shell, ...rest] = await soFar(again);
    expect(rowOf(shell!, taskId)).toBeDefined();
    expect(rest).toEqual([]);
  });

  it("#5330: a follow or other agent kinds named while the shell is on its way are answered by the one after it", async () => {
    const record = testRecord();
    const { peer, out } = await slowly(record);
    peer.send({ t: "unfollow", stream: "shell" });
    createTask(record);
    expect(await soFar(peer)).toEqual([]);
    peer.send({ t: "follow", stream: "shell" });
    peer.send({ t: "call", id: "k", kind: "connection.understands", payload: { agents: [] } });
    expect(kinds(await soFar(peer))).toEqual(["answer"]);
    out();
    const [shell, ...rest] = await soFar(peer);
    expect(shell).toMatchObject({ t: "shell", bots: [], tasks: [] });
    expect(rest).toEqual([]);
    // Let go meanwhile, it gets none.
    createTask(record, "create-2");
    peer.send({ t: "unfollow", stream: "shell" });
    await soFar(peer);
    out();
    expect(await soFar(peer)).toEqual([]);
  });
});

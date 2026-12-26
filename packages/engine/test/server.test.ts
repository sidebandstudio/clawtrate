import { describe, expect, it } from "vitest";
import type { WebSocket } from "ws";
import {
  ENGINE_PROTOCOL,
  FOLLOW_MAX_EVENTS,
  FOLLOW_PAGE,
  MAX_BUFFERED_BYTES,
  MAX_CLIENT_FRAME_BYTES,
  MAX_HELLO_BYTES,
} from "../src/index.ts";
import { createTask, sendMessage, taskIdOf, testRecord } from "./helpers.ts";
import { connect, owner, SECRET, sequences, serve, type Frame } from "./socket.ts";

describe("the engine's server", () => {
  it("#3616: the owner welcome offers account grants and names the computer when known", async () => {
    const computer = { host: "studio", os: "Testix 1.2", arch: "riscv64" };
    const told = await serve(testRecord(), { computer });
    const peer = await connect(told.port);
    peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: SECRET });
    expect(await peer.next()).toMatchObject({
      ...{ t: "welcome", computer, connections: true },
      // #4249: tries on an account that isn't connected can be asked for.
      unknownAccounts: true,
    });

    const untold = await serve(testRecord());
    const other = await connect(untold.port);
    other.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: SECRET });
    expect(await other.next()).not.toHaveProperty("computer");
  });

  it("#3866: the welcome says a bot is given the page edits are for and can name the one it revises", async () => {
    const { port } = await serve(testRecord());
    const peer = await connect(port);
    peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: SECRET });
    expect(await peer.next()).toMatchObject({ t: "welcome", pageRevisions: true });
  });

  it("refuses a first frame that is not hello, another protocol and a wrong secret, then closes", async () => {
    const { port } = await serve(testRecord());
    const cases: [Frame | string, string][] = [
      [{ t: "ping" }, "malformed"],
      ["not json", "malformed"],
      [{ t: "hello", protocol: ENGINE_PROTOCOL, credential: SECRET, extra: 1 }, "malformed"],
      [{ t: "hello", protocol: ENGINE_PROTOCOL + 1, credential: SECRET }, "protocol"],
      [{ t: "hello", protocol: ENGINE_PROTOCOL, credential: "not-the-secret" }, "credential"],
      // Without the secret, nothing says what answers here.
      [{ t: "hello", protocol: ENGINE_PROTOCOL + 1, credential: "not-the-secret" }, "credential"],
    ];
    for (const [frame, reason] of cases) {
      const peer = await connect(port);
      peer.send(frame);
      expect(await peer.next()).toEqual({ t: "refused", reason });
      expect(await peer.closed).toBe(1008);
      expect(peer.texts.join("\n")).not.toContain(SECRET);
    }
    await expect(connect(port, { path: "/other" })).rejects.toThrow("404");
  });

  it("closes a socket that sends a long frame before hello, and refuses one too long after", async () => {
    const { port } = await serve(testRecord());
    const early = await connect(port);
    early.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: "x".repeat(MAX_HELLO_BYTES) });
    expect(await early.closed).toBe(1009);
    expect(early.texts).toEqual([]);

    const peer = await owner(port);
    const title = "x".repeat(MAX_HELLO_BYTES * 4);
    peer.send({ t: "command", id: "c-1", kind: "task.create", payload: { botId: "bot-1", title } });
    expect(await peer.next()).toMatchObject({ t: "result", id: "c-1", ok: true });
    peer.send({
      t: "command",
      id: "c-2",
      kind: "task.create",
      payload: { botId: "bot-1", title: "x".repeat(MAX_CLIENT_FRAME_BYTES) },
    });
    expect(await peer.next()).toEqual({ t: "refused", reason: "malformed" });
    expect(await peer.closed).toBe(1008);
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
      at: expect.any(Number),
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

  it("#6256: an answer that isn't in one form is refused before it reaches the record, and one that is goes on", async () => {
    const record = testRecord();
    const run = (kind: string, payload: Record<string, unknown>) =>
      record.commit({ id: `${kind}-1`, kind, payload, at: 1 });
    const taskId = taskIdOf(run("task.create", { botId: "bot-1" }));
    const [begun] = run("message.send", { taskId, text: "Go" }).events;
    const turnId = String(begun?.payload.startsTurn);
    run("turn.begin", { turnId, canSteer: false });
    const options = ["North", "South", "East"].map((label, at) => ({ id: `${at + 1}`, label }));
    options.push({ id: "decline", label: "Decline" });
    const question = { kind: "question", prompt: "Which beds?", options, several: true };
    run("turn.request", { turnId, requestId: "q1", ...question, status: "open" });
    const peer = await owner((await serve(record)).port);
    const kept = () => record.view((state) => state.request(turnId, "q1"));
    let sent = 0;
    const give = async (answer: unknown) => {
      const id = `answer-${(sent += 1)}`;
      const payload = { taskId, turnId, requestId: "q1", answer };
      peer.send({ t: "command", id, kind: "request.answer", payload });
      return { id, said: await peer.next() };
    };
    for (const answer of [
      { optionId: "decline", optionIds: ["1", "3"] },
      { optionId: "decline", text: "North" },
      { optionId: "decline", optionIds: ["1", "3"], text: "North, East" },
      { optionIds: ["1", "3"], text: "North, East" },
      {},
      null,
    ]) {
      const { id, said } = await give(answer);
      const reason = "That is not an answer to the question.";
      expect(said, JSON.stringify(answer)).toEqual({ t: "result", id, ok: false, reason });
      expect(kept(), JSON.stringify(answer)).toMatchObject({ status: "open", answer: null });
      // Nothing was written under the id.
      const task = { id, kind: "task.create", payload: { botId: "bot-1" }, at: 1 };
      expect(record.commit(task).committed).toBe(true);
    }
    expect((await give({ optionIds: ["3", "1"] })).said).toMatchObject({ ok: true });
    expect(kept()).toMatchObject({ answer: { text: "North, East", optionIds: ["1", "3"] } });
  });

  it("#6256: a question's own Decline is taken as one, and any other option as the answer it is", async () => {
    const record = testRecord();
    const run = (kind: string, payload: Record<string, unknown>) =>
      record.commit({ id: `${kind}-1`, kind, payload, at: 1 });
    const taskId = taskIdOf(run("task.create", { botId: "bot-1" }));
    const [begun] = run("message.send", { taskId, text: "Go" }).events;
    const turnId = String(begun?.payload.startsTurn);
    run("turn.begin", { turnId, canSteer: false });
    const options = ["cancel", "reject"].map((label) => ({ id: label, label }));
    options.push({ id: "decline", label: "Skip" });
    const question = { kind: "question", prompt: "Which?", options, ownerOnly: true };
    run("turn.request", { turnId, requestId: "q1", ...question, status: "open" });
    const { port } = await serve(record);
    const me = await owner(port);
    const { code } = (await me.call("device.code.create")).value as { code: string };
    const phone = await connect(port);
    phone.send({ t: "hello", protocol: ENGINE_PROTOCOL, pair: { code, name: "Phone" } });
    expect(await phone.next()).toMatchObject({ t: "welcome" });
    const kept = () => record.view((state) => state.request(turnId, "q1"));
    const give = async (optionId: string) => {
      const payload = { taskId, turnId, requestId: "q1", answer: { optionId } };
      phone.send({ t: "command", id: `give-${optionId}`, kind: "request.answer", payload });
      return phone.next();
    };
    // Only the owner answers this one; another device may still decline it.
    for (const { id } of options.slice(0, 2)) {
      expect(await give(id), id).toMatchObject({ ok: false, reason: "not allowed" });
      expect(kept(), id).toMatchObject({ status: "open", answer: null });
    }
    expect(await give("decline")).toMatchObject({ ok: true });
    expect(kept()).toMatchObject({ status: "answered", answer: { optionId: "decline" } });
  });

  it("follows the shell, and a task by events for a small gap or a snapshot for a large one", async () => {
    const record = testRecord();
    const taskId = taskIdOf(createTask(record)); // 1
    for (const id of ["a", "b", "c"]) sendMessage(record, taskId, id); // 2 to 4
    const peer = await owner((await serve(record)).port);

    peer.send({ t: "follow", stream: "shell" });
    expect(await peer.next()).toMatchObject({ t: "shell", sequence: 4, tasks: [{ id: taskId }] });
    const other = taskIdOf(createTask(record, "create-2", 3000)); // 5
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
    // The newest page of them: a long task is never sent whole.
    expect(large.messages).toHaveLength(Math.min(FOLLOW_MAX_EVENTS + 4, FOLLOW_PAGE));

    sendMessage(record, taskId, "live-1");
    sendMessage(record, taskId, "live-2");
    expect(sequences(await peer.next())).toEqual([head + 1]);
    expect(sequences(await peer.next())).toEqual([head + 2]);
  });

  it("gives two followers every event once, in order, and closes only the one that falls behind", async () => {
    const record = testRecord();
    const taskId = taskIdOf(createTask(record)); // 1
    // The server's sockets in the order it first sends on them, and how much the test says each
    // has waiting.
    const sockets: WebSocket[] = [];
    const waiting = new Map<WebSocket, number>();
    const { port } = await serve(record, {
      bufferedAmount(socket) {
        if (!sockets.includes(socket)) sockets.push(socket);
        return waiting.get(socket) ?? 0;
      },
    });
    const fast = await owner(port);
    const slow = await owner(port);
    for (const peer of [fast, slow]) {
      peer.send({ t: "follow", stream: "task", taskId, after: 1 });
      expect(await peer.next()).toMatchObject({ t: "task.events", events: [] });
    }
    for (const id of ["a", "b", "c"]) sendMessage(record, taskId, id);
    for (const peer of [fast, slow]) {
      for (const sequence of [2, 3, 4]) expect(sequences(await peer.next())).toEqual([sequence]);
    }

    // Just at the limit the slow one still gets the next event; past it, it is closed.
    const slowSocket = sockets[1] as WebSocket;
    waiting.set(slowSocket, MAX_BUFFERED_BYTES);
    sendMessage(record, taskId, "d"); // 5
    expect(sequences(await slow.next())).toEqual([5]);
    waiting.set(slowSocket, MAX_BUFFERED_BYTES + 1024 * 1024);
    sendMessage(record, taskId, "e"); // 6
    expect(await slow.closed).toBe(1006);
    expect(sequences(await fast.next())).toEqual([5]);
    expect(sequences(await fast.next())).toEqual([6]);
    fast.send({ t: "ping" });
    expect(await fast.next()).toEqual({ t: "pong" });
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

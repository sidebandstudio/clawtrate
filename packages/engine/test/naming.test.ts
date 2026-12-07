// A task's name from its bot's agent, through the engine, with a scripted agent that names.
import { randomUUID } from "node:crypto";
import { ScriptedAgent, type NameTaskInput } from "@clawtrate/agents";
import { describe, expect, it, onTestFinished } from "vitest";
import {
  createNamer,
  createTurnRunner,
  Live,
  type BotSetup,
  type EngineRecord,
  type StoredEvent,
} from "../src/index.ts";
import { createTask, recordPath, taskIdOf, testRecord } from "./helpers.ts";
import { manualClock, owner, serve } from "./socket.ts";

const BOT: BotSetup = { folder: "/bots/ada", agent: "scripted", instructions: "Be brief." };
const ENV = { PATH: "/usr/bin" };

type NameTask = (input: NameTaskInput) => Promise<string>;

/** A record with a turn runner, a namer and their worker; each turn says "Sure, on it." */
function engine(nameTask?: NameTask) {
  const record = testRecord(recordPath(), { newId: randomUUID });
  const clock = manualClock();
  clock.advance(10_000);
  const turns = Array.from({ length: 5 }, () => [
    { type: "say" as const, pieces: ["Sure, on it."] },
  ]);
  const agent = new ScriptedAgent({ turns, ...(nameTask === undefined ? {} : { nameTask }) });
  const agents = new Map([["scripted", agent]]);
  const resolveBot = async () => BOT;
  const runner = createTurnRunner({ record, agents, resolveBot, live: new Live(), clock });
  const namer = createNamer({ record, agents, resolveBot, env: ENV, now: clock.now });
  const handlers = { ...runner.handlers, ...namer.handlers };
  const worker = record.startWorker({ handlers, now: clock.now });
  onTestFinished(async () => {
    namer.close();
    await runner.close();
  });
  const again = (taskId: string) => namer.callers["task.name.again"]!({ taskId });
  return { record, clock, worker, again, namer };
}

let commands = 0;
const command = (record: EngineRecord, kind: string, payload: Record<string, unknown>) =>
  record.commit({ id: `person-${++commands}`, kind, payload, at: 5000 });

const send = (record: EngineRecord, taskId: string, text: string) =>
  command(record, "message.send", { taskId, text });

const titleOf = (record: EngineRecord, taskId: string) => {
  const task = record.snapshot(taskId).task;
  return { title: task?.title, source: task?.titleSource };
};

const until = (record: EngineRecord, match: (event: StoredEvent) => boolean) =>
  new Promise<StoredEvent>((resolve) => {
    const stop = record.subscribe((event) => {
      if (!match(event)) return;
      stop();
      resolve(event);
    });
  });

/** A name call that waits until `answer` is called. */
function heldName() {
  const asked: NameTaskInput[] = [];
  let answer: (name: string) => void = () => {};
  let fail: () => void = () => {};
  const nameTask: NameTask = (input) => {
    asked.push(input);
    return new Promise((resolve, reject) => {
      answer = resolve;
      fail = () => reject(new Error("no name"));
    });
  };
  /** Resolves once the agent has been asked `count` times. */
  const called = (count = 1) =>
    new Promise<void>(function check(resolve) {
      if (asked.length >= count) return resolve();
      setTimeout(() => check(resolve), 1);
    });
  return { nameTask, asked, called, answer: (name: string) => answer(name), fail: () => fail() };
}

/** A task with no name yet, so its first message names it. */
const newTask = (record: EngineRecord) => {
  const payload = { botId: "bot-1" };
  return taskIdOf(
    record.commit({ id: `create-${++commands}`, kind: "task.create", payload, at: 1000 }),
  );
};

describe("a task named by its bot's agent", () => {
  it("shows the first-message name at once and the agent's name after", async () => {
    const name = heldName();
    const { record, worker } = engine(name.nameTask);
    const taskId = newTask(record);
    send(record, taskId, "why does the login page fail after a deploy?");
    expect(titleOf(record, taskId)).toEqual({
      title: "why does the login page fail after a deploy?",
      source: "first-message",
    });
    await name.called();
    expect(name.asked[0]).toMatchObject({ env: ENV, cwd: BOT.folder });
    expect(name.asked[0]?.text).toContain("why does the login page fail after a deploy?");
    name.answer("Login failure after deploy");
    await worker.drain();
    expect(titleOf(record, taskId)).toEqual({
      title: "Login failure after deploy",
      source: "agent",
    });
  });

  it("keeps a name the person types while the agent is asked", async () => {
    const name = heldName();
    const { record, worker } = engine(name.nameTask);
    const taskId = newTask(record);
    send(record, taskId, "plan the release");
    await name.called();
    command(record, "task.rename", { taskId, title: "Release plan" });
    name.answer("Release planning");
    await worker.drain();
    expect(titleOf(record, taskId)).toEqual({ title: "Release plan", source: "person" });
  });

  it("changes nothing and shows nothing when the call fails", async () => {
    const name = heldName();
    const { record, worker } = engine(name.nameTask);
    const taskId = newTask(record);
    send(record, taskId, "plan the release");
    await name.called();
    name.fail();
    await worker.drain();
    expect(titleOf(record, taskId)).toEqual({ title: "plan the release", source: "first-message" });
    const titled = record.eventsAfter(0, { taskId }).filter((e) => e.kind === "task.titled");
    expect(titled).toHaveLength(1);
  });

  it("never holds up the task's turn, however long the agent takes to name it", async () => {
    let asked = false;
    const { record, clock, worker } = engine(
      () =>
        new Promise((resolve) => {
          asked = true;
          clock.after(60_000, () => resolve("Release plan"));
        }),
    );
    const taskId = newTask(record);
    const ended = until(record, (event) => event.kind === "turn.ended");
    const startedAt = clock.now();
    send(record, taskId, "plan the release");
    expect((await ended).payload.status).toBe("finished");
    // The turn ran and ended with the clock where it was, the name call still waiting on it.
    expect(asked).toBe(true);
    expect(clock.now()).toBe(startedAt);
    expect(titleOf(record, taskId).source).toBe("first-message");
    clock.advance(60_000);
    await worker.drain();
    expect(titleOf(record, taskId)).toEqual({ title: "Release plan", source: "agent" });
  });

  it("is skipped for an agent that cannot name", async () => {
    const { record, worker } = engine();
    const taskId = newTask(record);
    send(record, taskId, "plan the release");
    await worker.drain();
    expect(titleOf(record, taskId)).toEqual({ title: "plan the release", source: "first-message" });
  });
});

describe("task.name.again", () => {
  it("renames from the first message and the first reply, over a name typed before", async () => {
    const asked: NameTaskInput[] = [];
    const { record, worker, again } = engine(async (input) => {
      asked.push(input);
      return asked.length === 1 ? "Plan the release" : "Release checklist";
    });
    const taskId = newTask(record);
    send(record, taskId, "plan the release");
    await worker.drain();
    command(record, "task.rename", { taskId, title: "Mine" });
    await expect(again(taskId)).resolves.toEqual({
      value: { status: "renamed", name: "Release checklist" },
    });
    expect(asked[1]?.text).toContain("plan the release");
    expect(asked[1]?.text).toContain("Sure, on it.");
    expect(titleOf(record, taskId)).toEqual({ title: "Release checklist", source: "agent" });
  });

  it("is unchanged when the agent gives the name it has", async () => {
    const { record, worker, again } = engine(async () => "plan the release");
    const taskId = newTask(record);
    send(record, taskId, "plan the release");
    await worker.drain();
    await expect(again(taskId)).resolves.toEqual({
      value: { status: "unchanged", name: "plan the release" },
    });
  });

  it("fails as empty for a task with no message", async () => {
    const { record, again } = engine(async () => "A name");
    const taskId = taskIdOf(createTask(record));
    await expect(again(taskId)).resolves.toEqual({ value: { status: "failed", reason: "empty" } });
  });

  it("fails as noModel when the agent gives no name or cannot name", async () => {
    const failing = engine(async () => {
      throw new Error("Codex gave no name");
    });
    const taskId = newTask(failing.record);
    send(failing.record, taskId, "plan the release");
    await failing.worker.drain();
    await expect(failing.again(taskId)).resolves.toEqual({
      value: { status: "failed", reason: "noModel" },
    });

    const unable = engine();
    const other = newTask(unable.record);
    send(unable.record, other, "plan the release");
    await unable.worker.drain();
    await expect(unable.again(other)).resolves.toEqual({
      value: { status: "failed", reason: "noModel" },
    });
  });

  it("fails as renamed when the person types a name while it runs", async () => {
    const name = heldName();
    const { record, again } = engine(name.nameTask);
    const taskId = newTask(record);
    send(record, taskId, "plan the release");
    // The first-message name's own call is answered first.
    await name.called();
    name.answer("Release plan");
    await until(
      record,
      (event) => event.kind === "task.titled" && event.payload.source === "agent",
    );
    const asking = again(taskId);
    await name.called(2);
    command(record, "task.rename", { taskId, title: "Mine" });
    name.answer("Release checklist");
    await expect(asking).resolves.toEqual({ value: { status: "failed", reason: "renamed" } });
    expect(titleOf(record, taskId)).toEqual({ title: "Mine", source: "person" });
  });

  it("fails as notSaved when the name cannot be committed", async () => {
    const name = heldName();
    const { record, worker, again } = engine(name.nameTask);
    const taskId = newTask(record);
    send(record, taskId, "plan the release");
    await name.called();
    name.answer("Release plan");
    await worker.drain();
    const asking = again(taskId);
    await name.called(2);
    command(record, "task.delete", { taskId });
    name.answer("Release checklist");
    await expect(asking).resolves.toEqual({ value: { status: "failed", reason: "notSaved" } });
  });

  it("is answered over the socket when the call ends, and the socket answers meanwhile", async () => {
    const name = heldName();
    const { record, worker, namer } = engine(name.nameTask);
    const taskId = newTask(record);
    send(record, taskId, "plan the release");
    await name.called();
    name.answer("Release plan");
    await worker.drain();
    const server = await serve(record, { callers: namer.callers });
    const peer = await owner(server.port);
    peer.send({ t: "call", id: "c1", kind: "task.name.again", payload: { taskId } });
    await name.called(2);
    peer.send({ t: "ping" });
    expect(await peer.next()).toEqual({ t: "pong" });
    name.answer("Release checklist");
    expect(await peer.next()).toEqual({
      t: "answer",
      id: "c1",
      ok: true,
      value: { status: "renamed", name: "Release checklist" },
    });
  });

  it("is refused for a task that does not exist", async () => {
    const { again } = engine(async () => "A name");
    await expect(again("no-such-task")).resolves.toEqual({ refused: "That task does not exist." });
  });
});

// A task's name from its bot's agent, through the engine, with a scripted agent that names.
import { randomUUID } from "node:crypto";
import { DatabaseSync, StatementSync } from "node:sqlite";
import { ScriptedAgent, type NameTaskInput } from "@clawtrate/agents";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import {
  createNamer,
  createTurnRunner,
  Live,
  MAX_TASKLESS_LANES,
  NAME_CALLS_AT_ONCE,
  type BotSetup,
  type EngineRecord,
  type StoredEvent,
} from "../src/index.ts";
import { REPORT_ID_PREFIX } from "../src/worker.ts";
import { createTask, recordPath, taskIdOf, testRecord } from "./helpers.ts";
import { manualClock, owner, serve } from "./socket.ts";

const BOT: BotSetup = { folder: "/bots/ada", agent: "scripted", instructions: "Be brief." };
const ENV = { PATH: "/usr/bin" };

type NameTask = (input: NameTaskInput) => Promise<string | undefined>;

/**
 * A record with a turn runner, a namer and their worker; each turn says "Sure, on it." With
 * `later`, the worker waits for `startWorker`.
 */
function engine(
  nameTask?: NameTask,
  options: { path?: string; later?: boolean; bot?: BotSetup } = {},
) {
  const bot = options.bot ?? BOT;
  const record = testRecord(options.path ?? recordPath(), { newId: randomUUID });
  const clock = manualClock();
  clock.advance(10_000);
  const turns = Array.from({ length: 5 }, () => [
    { type: "say" as const, pieces: ["Sure, on it."] },
  ]);
  const agent = new ScriptedAgent({ turns, ...(nameTask === undefined ? {} : { nameTask }) });
  const agents = new Map([[bot.agent, agent]]);
  const resolveBot = async () => bot;
  const runner = createTurnRunner({ record, agents, resolveBot, live: new Live(), clock });
  const namer = createNamer({ record, agents, resolveBot, env: ENV, now: clock.now });
  const handlers = { ...runner.handlers, ...namer.handlers };
  const startWorker = () => record.startWorker({ handlers, now: clock.now, pools: namer.pools });
  const worker = options.later === true ? undefined : startWorker();
  onTestFinished(async () => {
    namer.close();
    await runner.close();
  });
  const again = (taskId: string, signal?: AbortSignal) =>
    namer.callers["task.name.again"]!({ taskId }, signal);
  return { record, clock, worker: worker!, startWorker, again, namer };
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

/** Name calls that each wait until the test answers that one. */
function heldNames() {
  const asked: { input: NameTaskInput; answer(name: string): void }[] = [];
  const nameTask: NameTask = (input) =>
    new Promise((resolve) => asked.push({ input, answer: resolve }));
  const called = (count: number) => expect.poll(() => asked.length).toBe(count);
  return { nameTask, asked, called };
}

/** A task with no name yet, so its first message names it. */
const newTask = (record: EngineRecord) => {
  const payload = { botId: "bot-1" };
  return taskIdOf(
    record.commit({ id: `create-${++commands}`, kind: "task.create", payload, at: 1000 }),
  );
};

describe("a task named by its bot's agent", () => {
  it("#4320: gives the agent the bot's rules, which decide the settings it runs with", async () => {
    const name = heldName();
    const bot = { ...BOT, agent: "codex", botRules: { deny: ["shell"] } };
    const { record, worker } = engine(name.nameTask, { bot });
    send(record, newTask(record), "why does the login page fail after a deploy?");
    await name.called();
    expect(name.asked[0]).toMatchObject({ rules: { deny: ["shell"] } });
    name.answer("Login failure");
    await worker.drain();
  });

  it("gives the agent the bot's model and the list a look kept, never a task's own model", async () => {
    const name = heldName();
    const bot = { ...BOT, agent: "codex", model: "gpt-6.2-sol", effort: "high" };
    const { record, worker } = engine(name.nameTask, { bot });
    const models = [
      { id: "gpt-6.2-sol", name: "Sol", isDefault: true, efforts: ["low", "max"] },
      { id: "gpt-6-luna", name: "Luna", isDefault: false, efforts: ["low", "max"] },
    ].map((each) => ({ ...each, defaultEffort: null, fast: false }));
    record.commit({
      id: `${REPORT_ID_PREFIX}models-1`,
      kind: "subscription.models",
      payload: { subscriptionId: "codex", models },
      at: 5000,
    });
    const taskId = newTask(record);
    command(record, "task.model.set", { taskId, model: "gpt-6.1-terra" });
    send(record, taskId, "why does the login page fail after a deploy?");
    await name.called();
    expect(name.asked[0]).toMatchObject({ model: "gpt-6.2-sol", models });
    name.answer("Login failure");
    await worker.drain();
  });

  it("gives no list when none was read, and no model when the bot has none", async () => {
    const name = heldName();
    const { record, worker } = engine(name.nameTask);
    send(record, newTask(record), "why does the login page fail after a deploy?");
    await name.called();
    expect(name.asked[0]).not.toHaveProperty("model");
    expect(name.asked[0]).not.toHaveProperty("models");
    name.answer("Login failure");
    await worker.drain();
  });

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
    await expect.poll(() => asked).toBe(true);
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

describe("a name call is ended", () => {
  it("when its task is deleted, and commits nothing", async () => {
    const name = heldNames();
    const { record, worker } = engine(name.nameTask);
    const taskId = newTask(record);
    send(record, taskId, "plan the release");
    await name.called(1);
    const { signal } = name.asked[0]!.input;
    expect(signal?.aborted).toBe(false);
    command(record, "task.delete", { taskId });
    expect(signal?.aborted).toBe(true);
    // The effect ends without waiting for an answer that never comes.
    await worker.drain();
  });

  it("when its bot is purged", async () => {
    const name = heldNames();
    const { record, worker } = engine(name.nameTask);
    const taskId = newTask(record);
    send(record, taskId, "plan the release");
    await name.called(1);
    record.commit({
      id: "purge-1",
      kind: "bot.settle",
      payload: { botId: "bot-1", work: "purge", ok: true },
      at: 6000,
    });
    expect(name.asked[0]?.input.signal?.aborted).toBe(true);
    await worker.drain();
  });

  it("when the engine closes: at once, and nothing touches the record after", async () => {
    const name = heldNames();
    const { record, worker, namer, again } = engine(name.nameTask);
    const taskId = newTask(record);
    send(record, taskId, "plan the release");
    await name.called(1);
    // A press waits behind the automatic call.
    const pressed = again(taskId);
    namer.close();
    expect(name.asked[0]?.input.signal?.aborted).toBe(true);
    await expect(pressed).resolves.toEqual({ value: { status: "failed", reason: "notSaved" } });
    await worker.drain();
    expect(name.asked).toHaveLength(1);
    const commit = vi.spyOn(record, "commit");
    const view = vi.spyOn(record, "view");
    name.asked[0]?.answer("Release plan");
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(commit).not.toHaveBeenCalled();
    expect(view).not.toHaveBeenCalled();
  });

  it("when the socket that pressed it closes, and commits nothing", async () => {
    const name = heldNames();
    const { record, worker, namer } = engine(name.nameTask);
    const taskId = newTask(record);
    send(record, taskId, "plan the release");
    await name.called(1);
    name.asked[0]?.answer("Release plan");
    await worker.drain();
    const server = await serve(record, { callers: namer.callers });
    const peer = await owner(server.port);
    peer.send({ t: "call", id: "c1", kind: "task.name.again", payload: { taskId } });
    await name.called(2);
    peer.socket.close();
    await expect.poll(() => name.asked[1]?.input.signal?.aborted).toBe(true);
    name.asked[1]?.answer("Release checklist");
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(titleOf(record, taskId)).toEqual({ title: "Release plan", source: "agent" });
  });

  it("by a restart, and is not asked again", async () => {
    const path = recordPath();
    const first = heldNames();
    const before = engine(first.nameTask, { path });
    const taskId = newTask(before.record);
    send(before.record, taskId, "plan the release");
    await first.called(1);
    // The process ends here, its call unanswered; the next one opens the same record.
    const next = heldNames();
    const after = engine(next.nameTask, { path });
    await after.worker.drain();
    expect(next.asked).toHaveLength(0);
    expect(titleOf(after.record, taskId)).toEqual({
      title: "plan the release",
      source: "first-message",
    });
  });
});

describe("slow name calls", () => {
  it("run a few at a time, in order, and never keep a stop, a steer or an answer waiting", async () => {
    const name = heldNames();
    const record = testRecord(recordPath(), { newId: randomUUID });
    const clock = manualClock();
    clock.advance(10_000);
    const ask = (id: string) => ({
      type: "ask" as const,
      id,
      kind: "question" as const,
      prompt: id,
    });
    const agent = new ScriptedAgent({
      turns: [[ask("q1"), ask("q2")]],
      capabilities: { canSteer: true },
      nameTask: name.nameTask,
    });
    const agents = new Map([["scripted", agent]]);
    const resolveBot = async () => BOT;
    const runner = createTurnRunner({ record, agents, resolveBot, live: new Live(), clock });
    const namer = createNamer({ record, agents, resolveBot, env: ENV, now: clock.now });
    const handlers = { ...runner.handlers, ...namer.handlers };
    const worker = record.startWorker({ handlers, now: clock.now, pools: namer.pools });
    onTestFinished(async () => {
      namer.close();
      await runner.close();
      await worker.stop();
    });
    const openRequest = (taskId: string, id: string) =>
      record.snapshot(taskId).requests.find((each) => each.id === id && each.status === "open");

    // A task named already, so it asks for no name; its turn waits on a question.
    const other = taskIdOf(createTask(record));
    send(record, other, "Plan the release");
    await expect.poll(() => openRequest(other, "q1")).toBeDefined();
    const turnId = openRequest(other, "q1")!.turnId;

    // More slow name calls than the lanes of effects with no task.
    const named = Array.from({ length: MAX_TASKLESS_LANES + 2 }, (_each, index) => {
      const taskId = newTask(record);
      send(record, taskId, `name me ${index}`);
      return taskId;
    });
    await name.called(NAME_CALLS_AT_ONCE);

    send(record, other, "Also check the changelog");
    await expect.poll(() => agent.steered).toEqual(["Also check the changelog"]);
    command(record, "request.answer", { turnId, requestId: "q1", answer: { text: "Yes" } });
    await expect.poll(() => openRequest(other, "q2")).toBeDefined();
    command(record, "turn.stop", { turnId });
    await expect
      .poll(() => record.snapshot(other).turns.find((each) => each.id === turnId)?.status)
      .toBe("stopped");

    // The rest wait their turn, and are asked in the order they were queued.
    expect(name.asked).toHaveLength(NAME_CALLS_AT_ONCE);
    for (let index = 0; index < named.length; index++) {
      await name.called(Math.min(index + NAME_CALLS_AT_ONCE, named.length));
      expect(name.asked[index]?.input.text).toContain(`name me ${index}`);
      name.asked[index]?.answer(`Task ${index}`);
    }
    await expect.poll(() => titleOf(record, named.at(-1)!).title).toBe(`Task ${named.length - 1}`);
  });
});

describe("the automatic name call", () => {
  it("asks nothing once the person has typed a name", async () => {
    const name = heldNames();
    const { record, startWorker } = engine(name.nameTask, { later: true });
    const taskId = newTask(record);
    send(record, taskId, "plan the release");
    command(record, "task.rename", { taskId, title: "Mine" });
    await startWorker().drain();
    expect(name.asked).toHaveLength(0);
    expect(titleOf(record, taskId)).toEqual({ title: "Mine", source: "person" });
  });

  it("does not overwrite a name asked for again before it ran", async () => {
    const asked: NameTaskInput[] = [];
    const { record, startWorker, again } = engine(
      async (input) => (asked.push(input), asked.length === 1 ? "Release checklist" : "Plan it"),
      { later: true },
    );
    const taskId = newTask(record);
    send(record, taskId, "plan the release");
    await expect(again(taskId)).resolves.toEqual({
      value: { status: "renamed", name: "Release checklist" },
    });
    await startWorker().drain();
    expect(asked).toHaveLength(1);
    expect(titleOf(record, taskId)).toEqual({ title: "Release checklist", source: "agent" });
  });

  it("keeps a name typed while it runs, even with it asked for again meanwhile", async () => {
    const name = heldNames();
    const { record, worker, again } = engine(name.nameTask);
    const taskId = newTask(record);
    send(record, taskId, "plan the release");
    await name.called(1);
    // Pressed while the automatic call runs, then a name typed while the press waits its turn.
    const pressed = again(taskId);
    command(record, "task.rename", { taskId, title: "Mine" });
    name.asked[0]?.answer("Release plan");
    await name.called(2);
    name.asked[1]?.answer("Release checklist");
    await expect(pressed).resolves.toEqual({ value: { status: "failed", reason: "renamed" } });
    await worker.drain();
    expect(titleOf(record, taskId)).toEqual({ title: "Mine", source: "person" });
  });
});

describe("a task that opens with nothing to name yet", () => {
  /** An agent that names a task only once the person has asked about the login page. */
  const namesLogin = () => {
    const asked: NameTaskInput[] = [];
    const nameTask: NameTask = async (input) => {
      asked.push(input);
      return input.text.includes("login") ? "Login failure" : undefined;
    };
    return { asked, nameTask };
  };

  it("F-725: keeps its first-message name, then takes a name from the request that follows", async () => {
    const name = namesLogin();
    const { record, worker, again } = engine(name.nameTask);
    const taskId = newTask(record);
    send(record, taskId, "hi there");
    await worker.drain();
    expect(titleOf(record, taskId)).toEqual({ title: "hi there", source: "first-message" });
    await expect(again(taskId)).resolves.toEqual({ value: { status: "failed", reason: "empty" } });

    send(record, taskId, "why does the login page fail after a deploy?");
    await worker.drain();
    expect(name.asked).toHaveLength(3);
    expect(name.asked[2]?.text).toContain("The person wrote:\nhi there");
    expect(name.asked[2]?.text).toContain("The bot replied:\nSure, on it.");
    expect(name.asked[2]?.text).toContain("The person wrote:\nwhy does the login page fail");
    expect(titleOf(record, taskId)).toEqual({ title: "Login failure", source: "agent" });

    send(record, taskId, "and the signup page?");
    await worker.drain();
    expect(name.asked).toHaveLength(3);
  });

  it("F-725: never replaces a name the person typed", async () => {
    const name = namesLogin();
    const { record, worker } = engine(name.nameTask);
    const taskId = newTask(record);
    send(record, taskId, "hi there");
    await worker.drain();
    command(record, "task.rename", { taskId, title: "Mine" });
    send(record, taskId, "why does the login page fail after a deploy?");
    await worker.drain();
    expect(name.asked).toHaveLength(1);
    expect(titleOf(record, taskId)).toEqual({ title: "Mine", source: "person" });
  });

  it("F-725: asks again only up to the person's third message", async () => {
    const name = namesLogin();
    const { record, worker } = engine(name.nameTask);
    const taskId = newTask(record);
    for (const text of ["hi", "how are you?", "nice day", "why does the login page fail?"]) {
      send(record, taskId, text);
      await worker.drain();
    }
    expect(name.asked).toHaveLength(3);
    expect(titleOf(record, taskId)).toEqual({ title: "hi", source: "first-message" });
  });
});

describe("task.name.again", () => {
  it("of two presses with a name typed between, the later one wins over it", async () => {
    const name = heldNames();
    const { record, worker, again } = engine(name.nameTask);
    const taskId = newTask(record);
    send(record, taskId, "plan the release");
    await name.called(1);
    name.asked[0]?.answer("Release plan");
    await worker.drain();
    const first = again(taskId);
    command(record, "task.rename", { taskId, title: "Mine" });
    const second = again(taskId);
    await name.called(2);
    name.asked[1]?.answer("Release checklist");
    await expect(first).resolves.toEqual({ value: { status: "failed", reason: "renamed" } });
    await name.called(3);
    name.asked[2]?.answer("Release steps");
    await expect(second).resolves.toEqual({ value: { status: "renamed", name: "Release steps" } });
    expect(titleOf(record, taskId)).toEqual({ title: "Release steps", source: "agent" });
  });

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

  it.each([
    ["a warning of the program's", { agent: "codex", warning: "Second warning." }],
    ["what was left in the bot's skills", { reason: "place", name: null, path: ".claude/skills" }],
  ])("names a task from the person and the bot past %s between them", async (_case, said) => {
    const name = heldName();
    const { record, worker, again } = engine(name.nameTask);
    const taskId = taskIdOf(createTask(record, `create-${++commands}`));
    send(record, taskId, "plan the garden beds");
    // Said before the turn runs, so its line sits between the person's message and the reply.
    const kind = "warning" in said ? "turn.notice" : "turn.skill.left";
    record.commit({
      id: `${REPORT_ID_PREFIX}line-${++commands}`,
      kind,
      payload: { taskId, ...said },
      at: 5000,
    });
    await worker.drain();
    const roles = record.snapshot(taskId).messages.map((message) => message.role);
    expect(roles).toEqual(["person", "system", "bot"]);
    const pressed = again(taskId);
    await name.called();
    expect(name.asked[0]?.text).toContain("The person wrote:\nplan the garden beds");
    expect(name.asked[0]?.text).toContain("The bot replied:\nSure, on it.");
    name.answer("Garden beds");
    await expect(pressed).resolves.toEqual({ value: { status: "renamed", name: "Garden beds" } });
  });

  it("names a task holding a conversation brought over only from what came after it", async () => {
    const name = heldName();
    const { record, worker, again } = engine(name.nameTask);
    const taskId = newTask(record);
    // What an import writes: an earlier conversation, then the line where it ends.
    const at = 2000;
    const entries = [
      { type: "message", source: "s:1", role: "person", text: "What about my taxes?", at },
      { type: "message", source: "s:2", role: "bot", text: "File by April.", at },
    ];
    command(record, "import.messages", { taskId, entries });
    command(record, "import.line", { taskId, importId: "import-1", product: "openclaw" });
    await expect(again(taskId)).resolves.toEqual({ value: { status: "failed", reason: "empty" } });
    expect(name.asked).toEqual([]);

    send(record, taskId, "plan the garden beds");
    await name.called();
    expect(name.asked[0]?.text).toContain("plan the garden beds");
    expect(name.asked[0]?.text).not.toMatch(/taxes|April/);
    name.answer("Garden beds");
    await worker.drain();
    const pressed = again(taskId);
    await name.called(2);
    expect(name.asked[1]?.text).not.toMatch(/taxes|April/);
    name.answer("Garden beds");
    await pressed;
  });
});

/** What the record is asked while `work` runs: how many reads, and how many rows they gave. */
async function readsOf(work: () => unknown): Promise<{ reads: number; rows: number }> {
  const seen = { reads: 0, rows: 0 };
  const { get, all } = StatementSync.prototype;
  const spies = [
    vi.spyOn(StatementSync.prototype, "get").mockImplementation(function (
      this: StatementSync,
      ...given
    ) {
      seen.reads += 1;
      return get.apply(this, given);
    }),
    vi.spyOn(StatementSync.prototype, "all").mockImplementation(function (
      this: StatementSync,
      ...given
    ) {
      const rows = all.apply(this, given);
      seen.reads += 1;
      seen.rows += rows.length;
      return rows;
    }),
  ];
  try {
    await work();
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
  return seen;
}

describe("a very long chat", () => {
  /** A chat of `count` messages, from here on or `brought` over, in a record of its own. */
  const chatOf = (count: number, brought: boolean, name = heldName()) => {
    const path = recordPath();
    const made = engine(name.nameTask, { path, later: true });
    const taskId = newTask(made.record);
    const db = new DatabaseSync(path);
    db.prepare(
      `WITH RECURSIVE n (i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < :count)
       INSERT INTO messages (id, task_id, role, text, status, created_at, ordinal, source)
       SELECT 'm-' || i, :taskId, iif(i % 2, 'person', 'bot'), 'Words ' || i, 'whole', i, i,
         iif(:brought, 'openclaw:' || i, NULL) FROM n`,
    ).run({ count, taskId, brought: brought ? 1 : 0 });
    if (!brought) db.prepare("UPDATE tasks SET title_source = 'first-message'").run();
    db.close();
    if (brought) {
      command(made.record, "import.line", { taskId, importId: "import-1", product: "openclaw" });
    }
    return { ...made, taskId, name };
  };

  it("#5872: a message in one brought over, and its name, ask the record no more than in a short one", async () => {
    const reads = async (count: number) => {
      const { record, startWorker, taskId, name } = chatOf(count, true);
      const seen = await readsOf(async () => {
        send(record, taskId, "plan the garden beds");
        const worker = startWorker();
        await name.called();
        name.answer("Garden beds");
        await worker.drain();
      });
      expect(titleOf(record, taskId).title).toBe("Garden beds");
      expect(name.asked[0]?.text).not.toContain("Words");
      return seen.reads;
    };
    const short = await reads(20);
    expect(await reads(4000)).toBeLessThan(short + 100);
  });

  it("#5872: a message in one still called by its first message reads no more of it than of a short one", async () => {
    const rows = async (count: number) => {
      const { record, taskId } = chatOf(count, false);
      return (await readsOf(() => send(record, taskId, "and the beans?"))).rows;
    };
    const short = await rows(20);
    expect(await rows(4000)).toBeLessThan(short + 100);
  });

  it("#8579: a message in one finds the last run without putting every run it had in order", () => {
    const path = recordPath();
    const { record } = engine(undefined, { path, later: true });
    const taskId = newTask(record);
    send(record, taskId, "plan the garden beds");
    const get = vi.spyOn(StatementSync.prototype, "get");
    onTestFinished(() => get.mockRestore());
    expect(record.view((state) => state.lastTurn(taskId))).toMatchObject({ status: "queued" });
    const { sourceSQL: sql } = get.mock.contexts[0] as StatementSync;
    get.mockRestore();
    const db = new DatabaseSync(path);
    onTestFinished(() => db.close());
    const plan = db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(taskId);
    const steps = plan.map((step) => step.detail);
    expect(steps).toContain("SEARCH turns USING INTEGER PRIMARY KEY (rowid=?)");
    expect(steps).not.toContain("USE TEMP B-TREE FOR ORDER BY");
  });

  it("#5872: one with a message sent for another machine is still never given to this one's agent", async () => {
    const name = heldName();
    const path = recordPath();
    const { record, again, worker } = engine(name.nameTask, { path });
    const taskId = taskIdOf(createTask(record, `create-${++commands}`));
    for (const text of ["plan the garden beds", "and the beans?"]) send(record, taskId, text);
    await worker.drain();
    const db = new DatabaseSync(path);
    onTestFinished(() => db.close());
    const elsewhere = (on: string | null) =>
      db
        .prepare("UPDATE turns SET works_on = ? WHERE rowid = (SELECT MIN(rowid) FROM turns)")
        .run(on);
    elsewhere("mini");
    await expect(again(taskId)).resolves.toEqual({
      value: { status: "failed", reason: "noModel" },
    });
    expect(name.asked).toEqual([]);
    elsewhere(null);
    const pressed = again(taskId);
    await name.called();
    name.answer("Garden beds");
    await expect(pressed).resolves.toMatchObject({ value: { status: "renamed" } });
  });
});

describe("#3340: a name that is the namer's own word", () => {
  it('#3340: names a task "noModel" or "stopped", as any other name', async () => {
    for (const word of ["noModel", "stopped"]) {
      const { record, worker } = engine(async () => word);
      const taskId = newTask(record);
      send(record, taskId, "what should this be called?");
      await worker.drain();
      expect(titleOf(record, taskId)).toEqual({ title: word, source: "agent" });
    }
  });

  it('#3340: names a call "noModel" or "stopped", as any other subject', async () => {
    for (const word of ["noModel", "stopped"]) {
      const { record, worker } = engine(async () => word);
      const taskId = newTask(record);
      const callId = String(
        command(record, "call.start", { taskId, speech: "local" }).receipt.made[0],
      );
      command(record, "message.send", { taskId, text: "Name this call", call: { id: callId } });
      await worker.drain();
      command(record, "call.end", { callId });
      await worker.drain();
      expect(record.snapshot(taskId).calls[0]?.subject).toBe(word);
    }
  });
});

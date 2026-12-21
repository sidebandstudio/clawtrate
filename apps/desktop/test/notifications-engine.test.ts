// System notifications on the engine: the desktop host follows the engine's client as the app does
// (`followEngine`), against a real engine and the scripted agent, with a stand-in for the system's
// notifications.
import { ScriptedAgent, type ScriptStep } from "@clawtrate/agents";
import { NOTICE_SETTLE_MS, type ClawtrateState } from "@clawtrate/core";
import { startEngine } from "@clawtrate/engine";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { startHostRuntime, type EngineHostRuntime } from "../src/host/runtime.ts";
import { followEngine, startNotifications } from "../src/main/notifications.ts";

const SECRET = "owner-secret-3c1f-4e8a-9d27-b6a0-71e5";
/** Noon on this device's clock: no quiet hours. */
const NOON = new Date(2026, 11, 8, 12, 0).getTime();

/** A clock the scripted agent pauses on until the test opens it. */
function gate() {
  const waiting: (() => void)[] = [];
  return {
    clock: { sleep: () => new Promise<void>((resolve) => waiting.push(resolve)) },
    open: () => {
      for (const resolve of waiting.splice(0)) resolve();
    },
  };
}

/** An engine in this process, its bots' `codex` playing `turns`, one script a turn. */
async function engineAt(home: string, turns: (readonly ScriptStep[])[], clock = gate().clock) {
  const agent = new ScriptedAgent({ turns, clock });
  const engine = await startEngine({
    home,
    ownerSecret: SECRET,
    agents: new Map([["codex", agent]]),
    env: {},
  });
  onTestFinished(() => engine.close());
  return engine;
}

/** The desktop's runtime on an engine that listens in a process of its own, as the app runs it. */
async function runtimeOn(engine: { port: number; engineId: string }) {
  const runtime = await startHostRuntime({
    kind: "desktop",
    displayName: "Clawtrate",
    version: "0.2.0",
    engine: { port: engine.port, ownerSecret: SECRET, engineId: engine.engineId, dropped() {} },
  });
  onTestFinished(() => runtime.stop());
  return runtime;
}

function until<T>(runtime: EngineHostRuntime, pick: (state: ClawtrateState) => T | undefined) {
  return new Promise<T>((resolve) => {
    const check = () => {
      const found = pick(runtime.client.state);
      if (found === undefined || found === false) return;
      stop();
      resolve(found);
    };
    const stop = runtime.client.store.subscribe(check);
    check();
  });
}

const stamp = (runtime: EngineHostRuntime) => ({
  gatewayId: runtime.client.state.connection.gatewayId,
  target: runtime.client.state.connection.target,
});

const rowOf = (state: ClawtrateState, key: string) =>
  Object.values(state.tasksByBot)
    .flat()
    .find((task) => task.key === key);

/** A bot and a task of it, its first message sent: the task's first turn starts. */
async function startTask(runtime: EngineHostRuntime) {
  await until(runtime, (state) => state.connection.status === "connected");
  const session = runtime.session({});
  const { botId } = await session.apply({
    type: "createBot",
    name: "Marlow",
    avatar: null,
    account: null,
    provider: "codex",
    model: "",
    effort: null,
    job: "Keeps the notes.",
    stamp: stamp(runtime),
  });
  const { key } = await session.apply({ type: "createTask", botId, text: "Tidy", label: "Notes" });
  return { session, botId, key };
}

/** The app's notifications following `runtime`'s client, each shown one kept here. */
async function notificationsOn(runtime: EngineHostRuntime) {
  const shown: { body: string; chosen(): void; closed: boolean }[] = [];
  const timers: { run: () => void; ms: number; cleared: boolean }[] = [];
  const notifications = startNotifications({
    system: {
      show(text, events) {
        const entry = { body: text.body, chosen: events.chosen, closed: false };
        shown.push(entry);
        // Made at once, as the system says it once it delivers a notification.
        events.shown();
        return { close: () => (entry.closed = true) };
      },
    },
    file: { read: async () => null, write: async () => {} },
    platform: "darwin",
    focused: () => false,
    current: () => runtime.client.state,
    now: () => NOON,
    setTimer: (run, ms) => {
      const timer = { run, ms, cleared: false };
      timers.push(timer);
      return timer;
    },
    clearTimer: (timer) => ((timer as (typeof timers)[number]).cleared = true),
    changed() {},
    chosen() {},
  });
  await notifications.ready;
  onTestFinished(() => notifications.stop());
  followEngine(notifications, runtime.client);
  return {
    notifications,
    shown,
    /** A "Finished." waits its settling time, then shows. */
    settle() {
      for (const timer of timers.splice(0))
        if (!timer.cleared && timer.ms === NOTICE_SETTLE_MS) timer.run();
    },
  };
}

describe("system notifications on the engine", () => {
  it("a turn that finishes in a background task notifies once", async () => {
    const turn = gate();
    const engine = await engineAt(
      join(tempDir("notify-engine-"), "home"),
      [
        [
          { type: "pause", ms: 1 },
          { type: "say", pieces: ["Tidied."] },
        ],
      ],
      turn.clock,
    );
    const runtime = await runtimeOn(engine);
    const app = await notificationsOn(runtime);
    const { session, key } = await startTask(runtime);
    await until(runtime, (state) => rowOf(state, key)?.status === "running");
    // Nobody has it open.
    await session.apply({ type: "closeSession", key });
    turn.open();
    await until(runtime, (state) => rowOf(state, key)?.status === "done");
    app.settle();
    expect(app.shown.map((each) => each.body)).toEqual(["Notes\nFinished."]);
    // What follows on the list says nothing more of it.
    await session.apply({ type: "markTask", key, unread: false, opened: true });
    await until(runtime, (state) => rowOf(state, key)?.unread === false);
    app.settle();
    expect(app.shown).toHaveLength(1);
  });

  it("a question notifies once, and choosing it opens its task", async () => {
    const engine = await engineAt(join(tempDir("notify-engine-"), "home"), [
      [{ type: "ask", id: "q", kind: "question", prompt: "Which notes?" }],
    ]);
    const runtime = await runtimeOn(engine);
    const app = await notificationsOn(runtime);
    const { session, botId, key } = await startTask(runtime);
    await until(runtime, (state) => rowOf(state, key)?.waitingFor === "question");
    await session.apply({ type: "renameTask", key, label: "Notes, tidied", stamp: stamp(runtime) });
    await until(runtime, (state) => rowOf(state, key)?.title === "Notes, tidied");
    app.settle();
    expect(app.shown.map((each) => each.body)).toEqual(["Notes\nHas a question for you."]);

    app.shown[0]!.chosen();
    // The window takes that very task, by its session: the task itself on the engine.
    expect(app.notifications.take()).toEqual({
      gatewayId: engine.engineId,
      botId,
      taskKey: key,
      sessionId: key,
      card: "question",
      requestId: expect.any(String),
    });
  });

  it("#3783: a question's notification is closed once its task stops waiting on it; another task's question and the Finished. stay", async () => {
    const engine = await engineAt(join(tempDir("notify-engine-"), "home"), [
      [
        {
          type: "ask",
          id: "q",
          kind: "question",
          prompt: "Which notes?",
          options: [{ id: "all", label: "All of them" }],
        },
        { type: "say", pieces: ["Tidied."] },
      ],
    ]);
    const runtime = await runtimeOn(engine);
    const app = await notificationsOn(runtime);
    const { session, botId, key } = await startTask(runtime);
    await until(runtime, (state) => rowOf(state, key)?.waitingFor === "question");
    const { key: filing } = await session.apply({
      type: "createTask",
      botId,
      text: "File",
      label: "Filing",
    });
    await until(runtime, (state) => rowOf(state, filing)?.waitingFor === "question");
    const banners = () => app.shown.map((each) => [each.body, each.closed]);
    expect(banners()).toEqual([
      ["Notes\nHas a question for you.", false],
      ["Filing\nHas a question for you.", false],
    ]);

    // Answered: that question's notification goes; the other task's stays.
    const question = await until(runtime, (state) => state.transcripts[key]?.questions[0]);
    await session.apply({
      type: "answerQuestion",
      key,
      questionId: question.id,
      answers: { answer: [{ option: 0 }] },
    });
    await until(runtime, (state) => rowOf(state, key)?.status === "done");
    app.settle();
    expect(banners()).toEqual([
      ["Notes\nHas a question for you.", true],
      ["Filing\nHas a question for you.", false],
      ["Notes\nFinished.", false],
    ]);
  });

  for (const action of ["answered while away", "task deleted", "bot deleted"] as const) {
    it(`#3783: a question's notification is closed once it is ${action} on another device`, async () => {
      const engine = await engineAt(join(tempDir("notify-engine-"), "home"), [
        [
          {
            type: "ask",
            id: "q",
            kind: "question",
            prompt: "Which notes?",
            options: [{ id: "all", label: "All of them" }],
          },
          { type: "say", pieces: ["Tidied."] },
        ],
      ]);
      const runtime = await runtimeOn(engine);
      const app = await notificationsOn(runtime);
      const { botId, key } = await startTask(runtime);
      await until(runtime, (state) => rowOf(state, key)?.status === "waiting");
      expect(app.shown.map((entry) => entry.closed)).toEqual([false]);

      const other = await runtimeOn(engine);
      await until(other, (state) => rowOf(state, key)?.status === "waiting");
      const actor = other.session({});
      if (action === "answered while away") {
        await actor.apply({ type: "openSession", key });
        const question = await until(other, (state) => state.transcripts[key]?.questions[0]);
        runtime.detach();
        expect(app.shown[0]!.closed).toBe(false);
        await actor.apply({
          type: "answerQuestion",
          key,
          questionId: question.id,
          answers: { answer: [{ option: 0 }] },
        });
        await until(other, (state) => rowOf(state, key)?.status === "done");
        expect(app.shown[0]!.closed).toBe(false);
        await runtime.reattach({
          port: engine.port,
          ownerSecret: SECRET,
          engineId: engine.engineId,
        });
        await until(runtime, (state) => rowOf(state, key)?.status === "done");
      } else if (action === "task deleted") {
        await actor.apply({ type: "deleteTask", key, stamp: stamp(other) });
        await until(runtime, (state) => rowOf(state, key) === undefined);
      } else {
        const reviewed = await actor.apply({ type: "readBotDelete", botId });
        await actor.apply({
          type: "deleteBot",
          botId,
          stamp: stamp(other),
          deleteFiles: false,
          reviewed,
          typed: reviewed.confirm.text,
        });
        await until(runtime, (state) => !state.bots.some((bot) => bot.id === botId));
      }
      expect(app.shown.map((entry) => entry.closed)).toEqual([true]);
    });
  }

  it("a reconnect's catch-up notifies nothing new, nor anything again after the engine restarts", async () => {
    const home = join(tempDir("notify-engine-"), "home");
    const turn = gate();
    const engine = await engineAt(
      home,
      [
        [
          { type: "pause", ms: 1 },
          { type: "ask", id: "q", kind: "question", prompt: "Which notes?" },
        ],
      ],
      turn.clock,
    );
    const runtime = await runtimeOn(engine);
    const app = await notificationsOn(runtime);
    const { key } = await startTask(runtime);
    await until(runtime, (state) => rowOf(state, key)?.status === "running");

    // Away while the turn goes on to ask: back, the question is there, and nothing shows.
    runtime.detach();
    const watcher = await runtimeOn(engine);
    turn.open();
    await until(watcher, (state) => rowOf(state, key)?.waitingFor === "question");
    await runtime.reattach({ port: engine.port, ownerSecret: SECRET, engineId: engine.engineId });
    await until(runtime, (state) => rowOf(state, key)?.waitingFor === "question");
    app.settle();
    expect(app.shown).toEqual([]);

    // The engine starts again in its folder: whatever it holds of the task, nothing shows again.
    runtime.detach();
    await watcher.stop();
    await engine.close();
    const again = await engineAt(home, []);
    await runtime.reattach({ port: again.port, ownerSecret: SECRET, engineId: again.engineId });
    await until(
      runtime,
      (state) =>
        state.connection.status === "connected" &&
        state.discovery.tasksRead?.connectedAt === state.connection.connectedAt &&
        rowOf(state, key),
    );
    app.settle();
    expect(app.shown).toEqual([]);
  });

  it("opening on a task that was already waiting notifies nothing", async () => {
    const engine = await engineAt(join(tempDir("notify-engine-"), "home"), [
      [{ type: "ask", id: "q", kind: "approval", prompt: "May I?" }],
    ]);
    const before = await runtimeOn(engine);
    const { key } = await startTask(before);
    await until(before, (state) => rowOf(state, key)?.waitingFor === "approval");
    await before.stop();

    // The app opens.
    const runtime = await runtimeOn(engine);
    const app = await notificationsOn(runtime);
    await until(runtime, (state) => rowOf(state, key)?.waitingFor === "approval");
    app.settle();
    expect(app.shown).toEqual([]);
  });
});

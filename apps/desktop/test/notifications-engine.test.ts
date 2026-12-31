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
import {
  electronNotifier,
  followEngine,
  SAY_MISSED_MS,
  startNotifications,
  type SystemNotifier,
} from "../src/main/notifications.ts";
import { notificationCenter, windowsToastCenter } from "./notification-center.ts";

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

/**
 * An engine in this process, its bots' `codex` playing `turns`, one script a turn of each task, and
 * its `claude`, when given, playing `claude`.
 */
async function engineAt(
  home: string,
  turns: (readonly ScriptStep[])[],
  clock = gate().clock,
  claude?: (readonly ScriptStep[])[],
) {
  const agents = new Map([["codex", new ScriptedAgent({ turns, clock })]]);
  if (claude) agents.set("claude", new ScriptedAgent({ turns: claude, clock }));
  const engine = await startEngine({
    home,
    ownerSecret: SECRET,
    agents,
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
async function notificationsOn(
  runtime: EngineHostRuntime,
  options: { system?: SystemNotifier; ownEngine?: string; platform?: string } = {},
) {
  const shown: { body: string; chosen(): void; closed: boolean }[] = [];
  const timers: { run: () => void; ms: number; cleared: boolean }[] = [];
  const notifications = startNotifications({
    system: options.system ?? {
      show(text, events) {
        const entry = { body: text.body, chosen: events.chosen, closed: false };
        shown.push(entry);
        // Made at once, as the system says it once it delivers a notification.
        events.shown();
        return { close: () => (entry.closed = true) };
      },
    },
    file: { read: async () => null, write: async () => {} },
    platform: options.platform ?? "darwin",
    focused: () => false,
    current: () => runtime.client.state,
    ...(options.ownEngine && { ownEngine: options.ownEngine }),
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
  onTestFinished(() => void notifications.stop());
  followEngine(notifications, runtime.client);
  return {
    notifications,
    shown,
    /** A "Finished." waits its settling time, then shows. */
    settle() {
      for (const timer of timers.splice(0))
        if (!timer.cleared && timer.ms === NOTICE_SETTLE_MS) timer.run();
    },
    /** What was asked while its computer couldn't be reached is said. */
    sayMissed() {
      for (const timer of timers.splice(0))
        if (!timer.cleared && timer.ms === SAY_MISSED_MS) timer.run();
    },
  };
}

describe("system notifications on the engine", () => {
  it("#8399: Finished still shows for the open chat when the window is not focused", async () => {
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
    const { botId, key } = await startTask(runtime);
    await until(runtime, (state) => rowOf(state, key)?.status === "running");
    app.notifications.showing(botId);
    turn.open();
    await until(runtime, (state) => rowOf(state, key)?.status === "done");
    app.settle();
    expect(rowOf(runtime.client.state, key)?.unread).toBe(false);
    expect(app.shown.map((each) => each.body)).toEqual(["Notes\nFinished."]);
    expect(app.shown[0]!.closed).toBe(false);
  });

  it.each(["here", "elsewhere"])("#8399: Finished goes when read %s", async (where) => {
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
    // The rename's answer confirms the engine received the close before the bot replies.
    await session.apply({ type: "closeSession", key });
    await session.apply({ type: "renameTask", key, label: "Inbox", stamp: stamp(runtime) });
    turn.open();
    await until(runtime, (state) => rowOf(state, key)?.status === "done");
    app.settle();
    expect(app.shown.map((each) => each.body)).toEqual(["Inbox\nFinished."]);
    expect(rowOf(runtime.client.state, key)?.unread).toBe(true);
    expect(app.shown[0]!.closed).toBe(false);
    const reader = where === "here" ? runtime : await runtimeOn(engine);
    await until(reader, (state) => rowOf(state, key)?.unread);
    await reader.session({}).apply({ type: "markTask", key, unread: false, opened: true });
    await until(runtime, (state) => rowOf(state, key)?.unread === false);
    app.settle();
    expect(app.shown).toHaveLength(1);
    expect(app.shown[0]!.closed).toBe(true);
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

  it("#3924: on Windows a question answered on another device leaves Action Center, and an approval refused there before its toast was made goes once it is", async () => {
    const engine = await engineAt(
      join(tempDir("notify-engine-"), "home"),
      [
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
      ],
      undefined,
      // With an action, the ask is an approval card the other device can refuse.
      [
        [
          {
            type: "ask",
            id: "a",
            kind: "approval",
            prompt: "Delete them?",
            options: [
              { id: "accept", label: "Allow" },
              { id: "decline", label: "Deny" },
            ],
            action: { kind: "file_change", paths: ["notes.md"] },
          },
        ],
      ],
    );
    const runtime = await runtimeOn(engine);
    const windows = windowsToastCenter();
    await notificationsOn(runtime, {
      system: electronNotifier(windows.Notification, notificationCenter().asked),
      platform: "win32",
    });
    const { session, key } = await startTask(runtime);
    await until(runtime, (state) => rowOf(state, key)?.waitingFor === "question");
    // Another bot's, on the other agent: each task plays its agent's scripts from the first.
    const { botId: other } = await session.apply({
      type: "createBot",
      name: "Tansy",
      avatar: null,
      account: null,
      provider: "claude",
      model: "",
      effort: null,
      job: "Files the notes.",
      stamp: stamp(runtime),
    });
    const { key: filing } = await session.apply({
      type: "createTask",
      botId: other,
      text: "File",
      label: "Filing",
    });
    await until(runtime, (state) => rowOf(state, filing)?.waitingFor === "approval");
    const [asked, approval] = windows.toasts;
    expect(windows.toasts.map((each) => each.body)).toEqual([
      "Notes\nHas a question for you.",
      "Filing\nNeeds your approval.",
    ]);
    // The question's comes up and its banner times out into Action Center; the approval's isn't
    // made yet.
    windows.make(asked);
    windows.timeOut(asked!);
    expect(windows.states()).toEqual(["center", "coming"]);

    // On another device: the question answered, and the approval refused.
    const device = await runtimeOn(engine);
    await until(device, (state) => rowOf(state, filing)?.status === "waiting");
    const actor = device.session({});
    await actor.apply({ type: "openSession", key });
    const question = await until(device, (state) => state.transcripts[key]?.questions[0]);
    await actor.apply({
      type: "answerQuestion",
      key,
      questionId: question.id,
      answers: { answer: [{ option: 0 }] },
    });
    await actor.apply({ type: "openSession", key: filing });
    const card = await until(device, (state) => state.transcripts[filing]?.approvals[0]);
    await actor.apply({
      type: "resolveApproval",
      key: filing,
      approvalId: card.id,
      decision: "deny",
      expiresInDays: null,
    });
    await until(device, (state) => state.transcripts[filing]?.approvals[0]?.status === "denied");
    await until(
      runtime,
      (state) => rowOf(state, key)?.status === "done" && rowOf(state, filing)?.status !== "waiting",
    );

    // The question's is out of Action Center. The approval's is closed only once Windows makes it.
    expect(asked!.state).toBe("gone");
    expect(approval).toMatchObject({ state: "coming" });
    expect(approval!.heard?.deref()).toBeDefined();
    windows.make(approval);
    expect(approval!.state).toBe("gone");
  });

  it("#3938: on this Mac's own engine a question still waits after the app quits and opens again, and an approval doesn't", async () => {
    const home = join(tempDir("notify-engine-"), "home");
    const center = notificationCenter();
    const engine = await engineAt(
      home,
      [
        [
          {
            type: "ask",
            id: "q",
            kind: "question",
            prompt: "Which notes?",
            options: [{ id: "all", label: "All of them" }],
          },
        ],
      ],
      undefined,
      [[{ type: "ask", id: "a", kind: "approval", prompt: "Delete them?" }]],
    );
    const runtime = await runtimeOn(engine);
    const app = await notificationsOn(runtime, {
      system: electronNotifier(center.launch(), center.asked),
      ownEngine: engine.engineId,
    });
    const { session, key } = await startTask(runtime);
    const asked = await until(runtime, (state) => rowOf(state, key)?.asking);
    // Another bot's, on the other agent: each task plays its agent's scripts from the first.
    const { botId: other } = await session.apply({
      type: "createBot",
      name: "Tansy",
      avatar: null,
      account: null,
      provider: "claude",
      model: "",
      effort: null,
      job: "Files the notes.",
      stamp: stamp(runtime),
    });
    const { key: filing } = await session.apply({
      type: "createTask",
      botId: other,
      text: "File",
      label: "Filing",
    });
    await until(runtime, (state) => rowOf(state, filing)?.waitingFor === "approval");
    const question = "Notes\nHas a question for you.";
    expect(center.bodies()).toEqual([question, "Filing\nNeeds your approval."]);

    // The app quits, and its engine with it.
    center.end(app.notifications.stop());
    expect(center.bodies()).toEqual([question]);
    await runtime.stop();
    await engine.close();

    // It opens again. The engine stopped both runs: the question is still open, by the same id, and
    // the approval is closed.
    const again = await engineAt(home, [[{ type: "say", pieces: ["Tidied."] }]], undefined, []);
    const reopened = await runtimeOn(again);
    await notificationsOn(reopened, {
      system: electronNotifier(center.launch(), center.asked),
      ownEngine: again.engineId,
    });
    const row = await until(reopened, (state) => rowOf(state, key));
    expect(row).toMatchObject({ status: "waiting", waitingFor: "question" });
    expect(row.asking!.requestId).toBe(asked.requestId);
    expect(rowOf(reopened.client.state, filing)).toMatchObject({ status: "stopped" });
    expect(center.bodies()).toEqual([question]);

    // Answered, its run goes on, and the notification the last launch left goes.
    const window = reopened.session({});
    await window.apply({ type: "openSession", key });
    const card = await until(reopened, (state) => state.transcripts[key]?.questions[0]);
    await window.apply({
      type: "answerQuestion",
      key,
      questionId: card.id,
      answers: { answer: [{ option: 0 }] },
    });
    await until(reopened, (state) => rowOf(state, key)?.status === "done");
    expect(center.bodies()).not.toContain(question);
  });

  it("#3937: a question's notification left by a force quit, answered meanwhile on another device, closes once the relaunched app hears from the engine", async () => {
    const center = notificationCenter();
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
    await notificationsOn(runtime, { system: electronNotifier(center.launch(), center.asked) });
    const { key } = await startTask(runtime);
    await until(runtime, (state) => rowOf(state, key)?.status === "waiting");
    const question = "Notes\nHas a question for you.";
    expect(center.bodies()).toEqual([question]);
    // Forced to quit: its connection drops, and nothing is closed.
    await runtime.stop();

    const other = await runtimeOn(engine);
    const actor = other.session({});
    await actor.apply({ type: "openSession", key });
    const card = await until(other, (state) => state.transcripts[key]?.questions[0]);
    await actor.apply({
      type: "answerQuestion",
      key,
      questionId: card.id,
      answers: { answer: [{ option: 0 }] },
    });
    await until(other, (state) => rowOf(state, key)?.status === "done");

    // Opened again, over a connection that isn't there yet.
    const reopened = await runtimeOn(engine);
    reopened.detach();
    await notificationsOn(reopened, { system: electronNotifier(center.launch(), center.asked) });
    await new Promise((resolve) => setImmediate(resolve));
    expect(center.looks()).toBe(1);
    expect(center.bodies()).toEqual([question]);
    await reopened.reattach({ port: engine.port, ownerSecret: SECRET, engineId: engine.engineId });
    await until(
      reopened,
      (state) => state.connection.status === "connected" && rowOf(state, key)?.status === "done",
    );
    expect(center.bodies()).toEqual([]);
  });

  it("#7365: a question asked while the connection was away is said once it has been back a moment, and not again after the engine restarts", async () => {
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

    // Away while the turn goes on to ask: back, the question is there, and is said a moment later.
    runtime.detach();
    const watcher = await runtimeOn(engine);
    turn.open();
    await until(watcher, (state) => rowOf(state, key)?.waitingFor === "question");
    await runtime.reattach({ port: engine.port, ownerSecret: SECRET, engineId: engine.engineId });
    await until(runtime, (state) => rowOf(state, key)?.waitingFor === "question");
    expect(app.shown).toEqual([]);
    app.sayMissed();
    expect(app.shown.map(({ body }) => body)).toEqual(["Notes\nHas a question for you."]);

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
    app.sayMissed();
    expect(app.shown).toHaveLength(1);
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

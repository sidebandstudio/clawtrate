import { execFile } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  openSync,
  renameSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { PassThrough, Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  ScriptedAgent,
  UnansweredError,
  type AgentAdapter,
  type AgentCapabilities,
  type ScriptStep,
} from "@clawtrate/agents";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { MAX_SECRET_BYTES, parseEngineArgs, readSecret, runEngine } from "../src/bin.ts";
import { logTo } from "../src/start.ts";
import {
  ENGINE_RULES,
  HomeInUseError,
  SESSION_OPEN_WAIT_MS,
  startEngine,
  TICK_MS,
  TOOLS_RULES,
  type StartEngineOptions,
} from "../src/index.ts";
import { connect, manualClock, owner, SECRET, until, type Frame, type Peer } from "./socket.ts";
import { EARLY_GOOGLE_FILE } from "../src/connections/mac.ts";
import { HOME_ASK_MS, HOME_WAIT_LINE, HOME_WAIT_MS } from "../src/start.ts";
import { ENGINE_PROTOCOL } from "../src/wire/frames.ts";
import { EARLY_BUILD, googleFrom } from "./google-module.ts";

/** The environment the agents get in these tests. */
const ENV = { ENGINE_TEST: "yes" };
const CHILD = fileURLToPath(new URL("./start-child.ts", import.meta.url));

/** A home that does not exist yet, in a folder this test owns. */
const newHome = (): string => join(tempDir("engine-start-"), "home");

function deferred() {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((yes, no) => ((resolve = yes), (reject = no)));
  return { promise, resolve, reject };
}

/** Each waits for the test before the scripted session does it. */
interface Hooks {
  open?: () => Promise<void>;
  steer?: () => Promise<void>;
  respond?: () => Promise<void>;
  /** Called as the engine closes the session. */
  close?: () => void;
}

/** The scripted agent as the bots' `codex`, counting the turns it started and the sessions it closed. */
function scripted(
  turns: (readonly ScriptStep[])[],
  hooks: Hooks = {},
  capabilities: Partial<AgentCapabilities> = {},
) {
  const agent = new ScriptedAgent({ turns, capabilities });
  const counts = { started: 0, closed: 0 };
  const adapter: AgentAdapter = {
    kind: agent.kind,
    capabilities: () => agent.capabilities(),
    async openSession(input) {
      await hooks.open?.();
      const session = await agent.openSession(input);
      session.subscribe((event) => {
        if (event.type === "session" && event.status === "closed") counts.closed += 1;
      });
      return {
        subscribe: (listener) => session.subscribe(listener),
        startTurn: (turn) => ((counts.started += 1), session.startTurn(turn)),
        steerTurn: async (steer) => (await hooks.steer?.(), session.steerTurn(steer)),
        interruptTurn: () => session.interruptTurn(),
        respond: async (answer) => (await hooks.respond?.(), session.respond(answer)),
        close: () => (hooks.close?.(), session.close()),
      };
    },
  };
  return { agent, counts, agents: new Map([["codex", adapter]]) };
}

/** A hook that tells the test it was reached, then waits on `wait`. */
function reached(wait: () => Promise<void>) {
  let mark!: () => void;
  const was = new Promise<void>((resolve) => (mark = resolve));
  return { was, hook: () => (mark(), wait()) };
}

async function start(home: string, agents: ReadonlyMap<string, AgentAdapter>, port?: number) {
  const clock = manualClock();
  const engine = await startEngine({
    home,
    ownerSecret: SECRET,
    agents,
    env: ENV,
    clock,
    ...(port === undefined ? {} : { port }),
  });
  onTestFinished(() => engine.close());
  return { engine, clock };
}

let ids = 0;
async function command(peer: Peer, kind: string, payload: Frame): Promise<Frame> {
  const id = `c-${++ids}`;
  peer.send({ t: "command", id, kind, payload });
  const result = await until(peer, (frame) => frame.t === "result" && frame.id === id);
  expect(result).toMatchObject({ ok: true });
  return result;
}

/** A bot made over the socket and ready, and a task of it. */
async function botAndTask(peer: Peer) {
  peer.send({ t: "follow", stream: "shell" });
  const { made } = await command(peer, "bot.create", {
    name: "Ada",
    job: "Helps.",
    agent: "codex",
  });
  const botId = (made as string[])[0] as string;
  await until(
    peer,
    (frame) =>
      frame.t === "shell" &&
      (frame.bots as Frame[]).some((bot) => bot.id === botId && bot.status === "ready"),
  );
  const task = await command(peer, "task.create", { botId, title: "Plan" });
  const taskId = (task.made as string[])[0] as string;
  peer.send({ t: "follow", stream: "task", taskId });
  await until(peer, (frame) => frame.t === "task.snapshot");
  return { botId, taskId };
}

const sent = (peer: Peer, taskId: string, text: string) =>
  command(peer, "message.send", { taskId, text });

const eventOf = (peer: Peer, kind: string) =>
  until(
    peer,
    (frame) =>
      frame.t === "task.events" &&
      (frame.events as { kind: string }[]).some((event) => event.kind === kind),
  );

interface Shown {
  messages: { role: string; text: string; status: string }[];
  turns: { id: string; status: string; failureKind: string | null }[];
}

async function snapshot(peer: Peer, taskId: string): Promise<Shown> {
  peer.send({ t: "follow", stream: "task", taskId });
  const frame = await until(peer, (each) => each.t === "task.snapshot" && each.taskId === taskId);
  return frame as unknown as Shown;
}

/** The task once `done` holds of it. */
async function snapshotWhen(peer: Peer, taskId: string, done: (shown: Shown) => boolean) {
  for (;;) {
    const shown = await snapshot(peer, taskId);
    if (done(shown)) return shown;
    await until(peer, (frame) => frame.t === "task.events" && frame.taskId === taskId);
  }
}

const replied = (text: string) => (shown: Shown) =>
  shown.messages.some((message) => message.role === "bot" && message.text === text);

const say = (text: string): ScriptStep[] => [{ type: "say", pieces: [text] }];
const ASK: ScriptStep[] = [{ type: "ask", id: "q1", kind: "question", prompt: "Which one?" }];

/** Runs the child script on `home`; what it printed. */
async function child(home: string, ending: "close" | "exit"): Promise<string> {
  const { stdout } = await promisify(execFile)(process.execPath, [CHILD, home, ending]);
  return stdout.trim();
}

describe("starting the engine", () => {
  it("starts on an empty folder, answers over its socket and keeps everything for the next start", async () => {
    const home = newHome();
    const first = scripted([say("Hello there")]);
    const { engine } = await start(home, first.agents);
    let peer = await owner(engine.port);
    const { botId, taskId } = await botAndTask(peer);
    await sent(peer, taskId, "Hi");
    await eventOf(peer, "turn.ended");
    expect((await snapshot(peer, taskId)).messages.at(-1)).toMatchObject({
      role: "bot",
      text: "Hello there",
    });
    expect(existsSync(join(home, "bots", botId, "SOUL.md"))).toBe(true);
    const opened = first.agent.opened[0];
    expect(opened?.cwd).toBe(join(home, "bots", botId));
    expect(opened?.instructions.endsWith(`\n${ENGINE_RULES}\n${TOOLS_RULES}`)).toBe(true);
    // The agent's program gets the environment the engine was given, and only that.
    expect(opened?.env).toEqual(ENV);
    await engine.close();

    const second = scripted([say("Again")]);
    const again = (await start(home, second.agents)).engine;
    expect(again.engineId).toBe(engine.engineId);
    peer = await owner(again.port);
    peer.send({ t: "follow", stream: "shell" });
    const shell = await until(peer, (frame) => frame.t === "shell");
    expect(shell.bots).toMatchObject([{ id: botId, status: "ready" }]);
    expect(shell.tasks).toMatchObject([{ id: taskId }, { isMain: true }]);
    expect((await snapshot(peer, taskId)).messages.at(-1)?.text).toBe("Hello there");
    await sent(peer, taskId, "Still there?");
    await eventOf(peer, "turn.ended");
    expect((await snapshot(peer, taskId)).messages.at(-1)).toMatchObject({
      role: "bot",
      text: "Again",
    });
  });

  it("#7237: a correction of its environment reaches the next program it starts", async () => {
    const env: Record<string, string> = { PATH: "/before" };
    const bot = scripted([say("One")]);
    const engine = await startEngine({
      ...{ home: newHome(), ownerSecret: SECRET, agents: bot.agents, env },
      clock: manualClock(),
    });
    onTestFinished(() => engine.close());
    const peer = await owner(engine.port);
    const { taskId } = await botAndTask(peer);
    env.PATH = "/after:/before";
    await sent(peer, taskId, "Hi");
    await eventOf(peer, "turn.ended");
    expect(bot.agent.opened.at(-1)?.env).toEqual({ PATH: "/after:/before" });
  });

  it("F-762: a turn discovers a moved folder before the agent starts", async () => {
    const home = newHome();
    const bot = scripted([]);
    const { engine } = await start(home, bot.agents);
    const peer = await owner(engine.port);
    const { botId, taskId } = await botAndTask(peer);
    const folder = join(home, "bots", botId);
    renameSync(folder, join(home, "away"));
    await sent(peer, taskId, "Hello");
    await eventOf(peer, "turn.ended");
    const reason = `Ada's folder is missing. Put it back at ${folder}, or remove Ada.`;
    expect(bot.agent.opened).toHaveLength(0);
    expect((await snapshot(peer, taskId)).turns).toMatchObject([
      { status: "failed", failureMessage: reason, handed: false },
    ]);
    peer.send({ t: "follow", stream: "shell" });
    expect((await until(peer, (frame) => frame.t === "shell")).bots).toMatchObject([
      { id: botId, failure: "missing", missingFolder: folder },
    ]);
    peer.send({ t: "command", id: "again", kind: "message.send", payload: { taskId, text: "Hi" } });
    expect(await until(peer, (frame) => frame.id === "again")).toMatchObject({ ok: false, reason });
    expect(existsSync(folder)).toBe(false);
  });

  it("#9542: a run whose bot's folder is missing is marked as said in the engine's own words", async () => {
    const home = newHome();
    const { engine } = await start(home, scripted([]).agents);
    const peer = await owner(engine.port);
    const { botId, taskId } = await botAndTask(peer);
    const folder = join(home, "bots", botId);
    renameSync(folder, join(home, "away"));
    await sent(peer, taskId, "Hello");
    await eventOf(peer, "turn.ended");
    const line = `Ada's folder is missing. Put it back at ${folder}, or remove Ada.`;
    expect((await snapshot(peer, taskId)).turns).toMatchObject([
      { status: "failed", failureKind: "other", failureMessage: line, failureDetail: line },
    ]);
  });

  it.each(["startup", "instructions"])(
    "F-762: %s reports a missing folder and checking after its return lets the bot run",
    async (when) => {
      const home = newHome();
      const bot = scripted([say("Back")]);
      const { engine } = await start(home, bot.agents);
      let peer = await owner(engine.port);
      const { botId, taskId } = await botAndTask(peer);
      const folder = join(home, "bots", botId);
      const away = join(home, "away");
      if (when === "startup") await engine.close();
      renameSync(folder, away);
      if (when === "startup") {
        peer = await owner((await start(home, bot.agents)).engine.port);
      }
      const read = async () => {
        const id = `r-${++ids}`;
        peer.send({ t: "read", id, kind: "bot.file", payload: { botId, name: "AGENTS.md" } });
        return until(peer, (frame) => frame.id === id);
      };
      if (when === "instructions") {
        expect(await read()).toMatchObject({
          ok: false,
          reason: `Ada's folder is missing. Put it back at ${folder}, or remove Ada.`,
        });
      }
      const shown = async () => {
        peer.send({ t: "follow", stream: "shell" });
        return (await until(peer, (frame) => frame.t === "shell")).bots;
      };
      expect
        .soft(await shown())
        .toMatchObject([{ id: botId, failure: "missing", missingFolder: folder }]);
      expect(existsSync(folder)).toBe(false);
      renameSync(away, folder);
      expect(await read()).toMatchObject({ ok: true });
      const ready = await shown();
      expect(ready).toMatchObject([{ id: botId, status: "ready", failure: null }]);
      expect(ready).not.toHaveProperty("0.missingFolder");
      await snapshot(peer, taskId);
      await sent(peer, taskId, "Hello");
      await eventOf(peer, "turn.ended");
      expect(bot.counts.started).toBe(1);
    },
  );

  it("gives a turn's session the tool endpoint and a token, which gets no answer once the engine closes", async () => {
    const first = scripted([say("Hello there")]);
    const { engine } = await start(newHome(), first.agents);
    const peer = await owner(engine.port);
    const { taskId } = await botAndTask(peer);
    await sent(peer, taskId, "Hi");
    await eventOf(peer, "turn.ended");
    const opened = first.agent.opened[0];
    const tools = opened?.toolServer;
    if (tools === undefined) throw new Error("no tool server was given");
    expect(tools.url).toBe(`http://127.0.0.1:${engine.port}/mcp`);
    expect(opened?.secrets).toContain(tools.bearerToken);
    const call = () =>
      fetch(tools.url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${tools.bearerToken}`,
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "read_task", arguments: { task_id: taskId } },
        }),
      });
    const answered = await call();
    expect(answered.status).toBe(200);
    const { result } = (await answered.json()) as {
      result: { content: { text: string }[]; isError?: boolean };
    };
    expect(result.isError).toBeUndefined();
    expect(JSON.parse(result.content[0]?.text ?? "")).toMatchObject({ id: taskId, title: "Plan" });

    await engine.close();
    await expect(call()).rejects.toThrow();
  });

  it("closes with a turn in flight by ending its session; the next start stops it, writes no line of its own and runs nothing by itself", async () => {
    const home = newHome();
    const first = scripted([ASK]);
    const { engine } = await start(home, first.agents);
    let peer = await owner(engine.port);
    const { taskId } = await botAndTask(peer);
    await sent(peer, taskId, "Choose");
    await eventOf(peer, "request.changed");
    await engine.close();
    await engine.close();
    expect(first.counts.closed).toBe(1);

    const second = scripted([say("Back")]);
    const again = (await start(home, second.agents)).engine;
    peer = await owner(again.port);
    let shown = await snapshot(peer, taskId);
    expect(shown.turns).toMatchObject([{ status: "stopped", failureKind: "engine-restarted" }]);
    expect(shown.messages.map((message) => message.role)).toEqual(["person"]);
    expect(second.agent.opened).toHaveLength(0);

    await sent(peer, taskId, "And now?");
    await eventOf(peer, "turn.ended");
    shown = await snapshot(peer, taskId);
    expect(shown.turns.map((turn) => turn.status)).toEqual(["stopped", "finished"]);
    expect(shown.messages.at(-1)).toMatchObject({ role: "bot", text: "Back" });
    expect(second.agent.opened).toHaveLength(1);
  });

  it("runs one engine a home: refused here and in another process while it runs, free once it closes or its process ends", async () => {
    const home = newHome();
    const { engine } = await start(home, scripted([]).agents);
    const options = { home, ownerSecret: SECRET, agents: new Map(), env: ENV, homeWaitMs: 0 };
    await expect(startEngine(options)).rejects.toThrow(HomeInUseError);
    expect(await child(home, "close")).toBe("HomeInUseError");
    await engine.close();
    expect(await child(home, "close")).toBe("started");
    // A process that ends without closing its engine leaves nothing that holds the home.
    expect(await child(home, "exit")).toBe("started");
    const next = (await start(home, scripted([]).agents)).engine;
    await next.close();
  }, 20_000);

  it("#9305: starts once an engine that still ends with a run open lets go of the home, and runs it once", async () => {
    const home = newHome();
    const opening = reached(() => new Promise(() => {}));
    const { engine, clock } = await start(home, scripted([ASK], { open: opening.hook }).agents);
    let peer = await owner(engine.port);
    const { taskId } = await botAndTask(peer);
    await sent(peer, taskId, "Hi");
    await opening.was;
    let closed = false;
    const closing = engine.close().then(() => (closed = true));

    const second = scripted([say("Back")]);
    const asked = deferred();
    // From zero, as the first one's: a run's time limit counts from its first start.
    const later = manualClock();
    let over = false;
    const next = startEngine({
      ...{ home, ownerSecret: SECRET, agents: second.agents, env: ENV, clock: later },
      log: (line) => line === HOME_WAIT_LINE && asked.resolve(),
    }).finally(() => (over = true));
    onTestFinished(() => next.then((again) => again.close()));
    // Refused at once, it fails here.
    await Promise.race([next, asked.promise]);
    later.advance(HOME_ASK_MS);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect([closed, over]).toEqual([false, false]);
    while (!closed) {
      clock.advance(SESSION_OPEN_WAIT_MS);
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    await closing;
    while (!over) {
      later.advance(HOME_ASK_MS);
      await new Promise((resolve) => setTimeout(resolve, 5));
    }

    peer = await owner((await next).port);
    const shown = await snapshotWhen(peer, taskId, (now) =>
      now.turns.every((turn) => turn.status !== "queued" && turn.status !== "running"),
    );
    expect(shown.turns).toMatchObject([{ status: "finished", failureKind: null }]);
    expect(shown.messages.at(-1)).toMatchObject({ role: "bot", text: "Back" });
    expect(second.counts.started).toBe(1);
  });

  it("#9305: is refused with the same words once its wait for an engine that runs there is over", async () => {
    const home = newHome();
    await start(home, scripted([]).agents);
    const clock = manualClock();
    let outcome: unknown;
    const lines: string[] = [];
    const log = (line: string) => void lines.push(line);
    const options = { home, ownerSecret: SECRET, agents: new Map(), env: ENV, clock, log };
    void startEngine(options).then(
      (engine) => ((outcome = "started"), engine.close()),
      (error: unknown) => (outcome = error),
    );
    while (outcome === undefined) {
      await new Promise((resolve) => setTimeout(resolve, 5));
      clock.advance(HOME_ASK_MS);
    }
    expect(outcome).toMatchObject({ message: `Another engine is running in ${home}.` });
    expect(lines).toEqual([HOME_WAIT_LINE]);
    expect(clock.now()).toBeGreaterThan(HOME_WAIT_MS);
    expect(HOME_WAIT_MS).toBeGreaterThan(SESSION_OPEN_WAIT_MS);
  });

  it("ends a name call at once when it closes, without waiting on it", async () => {
    const home = newHome();
    const { agents } = scripted([[]]);
    const asked: AbortSignal[] = [];
    const adapter = agents.get("codex")!;
    const naming: AgentAdapter = {
      kind: adapter.kind,
      capabilities: () => adapter.capabilities(),
      openSession: (input) => adapter.openSession(input),
      // Never answers, and does not listen to its signal either.
      nameTask: (input) => (asked.push(input.signal!), new Promise(() => {})),
    };
    const { engine } = await start(home, new Map([["codex", naming]]));
    const peer = await owner(engine.port);
    const { botId } = await botAndTask(peer);
    // A task with no name yet, so its first message asks for one.
    const task = await command(peer, "task.create", { botId });
    await sent(peer, (task.made as string[])[0] as string, "plan the release");
    await expect.poll(() => asked.length).toBe(1);
    // The clock is never moved: the close does not wait for anything to give up.
    await engine.close();
    expect(asked[0]?.aborted).toBe(true);
  });

  it("gives up on a session that never opens once its wait is over; its input never went, so the next start runs it once", async () => {
    const home = newHome();
    const opening = reached(() => new Promise(() => {}));
    const { engine, clock } = await start(home, scripted([ASK], { open: opening.hook }).agents);
    let peer = await owner(engine.port);
    const { taskId } = await botAndTask(peer);
    await sent(peer, taskId, "Hi");
    await opening.was;
    let closed = false;
    const closing = engine.close().then(() => (closed = true));
    while (!closed) {
      clock.advance(SESSION_OPEN_WAIT_MS);
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    await closing;

    const second = scripted([say("Back")]);
    const again = (await start(home, second.agents)).engine;
    peer = await owner(again.port);
    const shown = await snapshotWhen(peer, taskId, (now) => now.turns[0]?.status === "finished");
    expect(shown.turns).toMatchObject([{ status: "finished" }]);
    expect(shown.messages.map((message) => message.role)).toEqual(["person", "bot"]);
    expect(second.counts.started).toBe(1);
  });

  it("closes a session that opens after the close began, at once, never starting its turn, which the next start runs once", async () => {
    const home = newHome();
    const gate = deferred();
    const opening = reached(() => gate.promise);
    const late = scripted([ASK], { open: opening.hook });
    const { engine } = await start(home, late.agents);
    let peer = await owner(engine.port);
    const { taskId } = await botAndTask(peer);
    await sent(peer, taskId, "Hi");
    await opening.was;
    const closing = engine.close();
    gate.resolve();
    await closing;
    expect(late.counts).toEqual({ started: 0, closed: 1 });

    const second = scripted([say("Back")]);
    const again = (await start(home, second.agents)).engine;
    peer = await owner(again.port);
    const shown = await snapshotWhen(peer, taskId, (now) => now.turns[0]?.status === "finished");
    expect(shown.turns).toMatchObject([{ status: "finished" }]);
    expect(shown.messages.map((message) => message.role)).toEqual(["person", "bot"]);
    expect(second.counts.started).toBe(1);
  });

  it("closes a session that opens after its task was deleted, at once and only once, and never starts its turn", async () => {
    const home = newHome();
    const gate = deferred();
    const opening = reached(() => gate.promise);
    const closed = deferred();
    const late = scripted([ASK], { open: opening.hook, close: closed.resolve });
    const { engine } = await start(home, late.agents);
    const peer = await owner(engine.port);
    const { taskId } = await botAndTask(peer);
    await sent(peer, taskId, "Hi");
    await opening.was;
    await command(peer, "task.delete", { taskId });
    gate.resolve();
    // Closed when it opens, before the engine is.
    await closed.promise;
    await engine.close();
    expect(late.counts).toEqual({ started: 0, closed: 1 });
  });

  it("closes a removed bot's idle session before its folder moves", async () => {
    const home = newHome();
    let folder = "";
    let folderAtClose: boolean | undefined;
    const kept = scripted([say("Hello there")], {
      close: () => (folderAtClose ??= existsSync(folder)),
    });
    const { engine } = await start(home, kept.agents);
    const peer = await owner(engine.port);
    const { botId, taskId } = await botAndTask(peer);
    await sent(peer, taskId, "Hi");
    await eventOf(peer, "turn.ended");
    folder = String(kept.agent.opened[0]?.cwd);
    expect(kept.counts.closed).toBe(0);

    await command(peer, "bot.remove", { botId });
    await until(
      peer,
      (frame) =>
        frame.t === "shell" &&
        (frame.bots as Frame[]).some((bot) => bot.id === botId && bot.status === "removed"),
    );
    expect(kept.counts.closed).toBe(1);
    expect(folderAtClose).toBe(true);
    expect(existsSync(folder)).toBe(false);
  });

  it("#6093: a steered message the closing engine never heard was taken isn't given again at the next start", async () => {
    const home = newHome();
    const gate = deferred();
    const steering = reached(() => gate.promise);
    // The agent had said nothing of the steering when the engine closed.
    const unanswered = () => gate.reject(new UnansweredError("The session is closed."));
    const first = scripted([ASK], { steer: steering.hook, close: unanswered }, { canSteer: true });
    const { engine } = await start(home, first.agents);
    let peer = await owner(engine.port);
    const { taskId } = await botAndTask(peer);
    await sent(peer, taskId, "Choose");
    await eventOf(peer, "request.changed");
    await sent(peer, taskId, "Also this");
    await steering.was;
    await engine.close();

    const next = scripted([say("Later")]);
    peer = await owner((await start(home, next.agents)).engine.port);
    const shown = await snapshotWhen(peer, taskId, ({ turns }) => turns.length === 2);
    expect(shown.turns).toMatchObject([
      { status: "stopped" },
      { status: "failed", failureKind: "other", handed: true },
    ]);
    expect(next.agent.prompts).toEqual([]);
  });

  it("keeps an answer the closing engine could not hand on, and forwards it at the next start", async () => {
    const home = newHome();
    const gate = deferred();
    const responding = reached(() => gate.promise);
    // The agent stops waiting for the answer only once the engine is closing.
    const refuse = () => gate.reject(new Error("The agent stopped waiting."));
    const first = scripted([ASK], { respond: responding.hook, close: refuse });
    const { engine } = await start(home, first.agents);
    let peer = await owner(engine.port);
    const { taskId } = await botAndTask(peer);
    await sent(peer, taskId, "Choose");
    await eventOf(peer, "request.changed");
    const turnId = (await snapshot(peer, taskId)).turns[0]?.id;
    const answer = { text: "Blue" };
    await command(peer, "request.answer", { turnId, requestId: "q1", answer });
    await responding.was;
    await engine.close();

    const again = (await start(home, scripted([say("Thanks")]).agents)).engine;
    peer = await owner(again.port);
    const shown = await snapshotWhen(peer, taskId, replied("Thanks"));
    expect(
      shown.messages.some((each) => each.role === "person" && each.text.includes("Blue")),
    ).toBe(true);
  });

  it("changes nothing in the record and releases the home when it fails half-way", async () => {
    const taken = createServer();
    await new Promise<void>((resolve) => taken.listen(0, "127.0.0.1", resolve));
    onTestFinished(() => void taken.close());
    const address = taken.address();
    if (address === null || typeof address === "string") throw new Error("no port");
    const home = newHome();
    await expect(start(home, scripted([]).agents, address.port)).rejects.toThrow(/EADDRINUSE/);
    // No command was decided: no check of the bots, no recovery of turns.
    const db = new DatabaseSync(join(home, "record.sqlite"));
    try {
      expect(db.prepare("SELECT count(*) AS n FROM receipts").get()).toEqual({ n: 0 });
    } finally {
      db.close();
    }
    const engine = (await start(home, scripted([]).agents)).engine;
    await engine.close();
  });

  it("is refused before anything is opened without its agents, their environment or a good secret", async () => {
    const home = newHome();
    const agents = scripted([]).agents;
    const refused = (options: object) => startEngine(options as StartEngineOptions);
    await expect(refused({ home, ownerSecret: SECRET, env: ENV })).rejects.toThrow("its agents");
    await expect(refused({ home, ownerSecret: SECRET, agents })).rejects.toThrow("environment");
    await expect(refused({ home, ownerSecret: "short", agents, env: ENV })).rejects.toThrow(
      "secret",
    );
    expect(existsSync(home)).toBe(false);
  });

  it("keeps its home to this user and refuses a home or a bots folder that is a link", async () => {
    const home = newHome();
    mkdirSync(home);
    chmodSync(home, 0o755);
    const { engine } = await start(home, scripted([]).agents);
    const mode = (path: string) => statSync(path).mode & 0o777;
    expect(mode(home)).toBe(0o700);
    expect(mode(join(home, "bots"))).toBe(0o700);
    expect(mode(join(home, "record.sqlite"))).toBe(0o600);
    expect(mode(join(home, "record.sqlite-wal"))).toBe(0o600);
    await engine.close();

    const linked = join(tempDir("engine-link-"), "home");
    symlinkSync(home, linked);
    await expect(start(linked, scripted([]).agents)).rejects.toThrow("is a link");
    const other = newHome();
    mkdirSync(other);
    symlinkSync(join(home, "bots"), join(other, "bots"));
    await expect(start(other, scripted([]).agents)).rejects.toThrow("is a link");
  });
});

describe("check-ins in a running engine", () => {
  it("fires a check-in due after start once, as a turn; nothing after the close, and no slot twice on the next start", async () => {
    const home = newHome();
    const first = scripted([say("Inbox checked")]);
    const { engine, clock } = await start(home, first.agents);
    let peer = await owner(engine.port);
    const { botId } = await botAndTask(peer);
    const { made } = await command(peer, "checkin.create", {
      botId,
      name: "Inbox",
      text: "Check the inbox.",
      schedule: { kind: "every", ms: 60_000, anchor: 0 },
    });
    const checkInId = (made as string[])[0];
    /** Moves the clock a tick at a time, as time passes: a socket answers the engine's pings meanwhile. */
    const pass = async (clock: { advance(ms: number): void }, ms: number) => {
      for (let gone = 0; gone < ms; gone += TICK_MS) {
        clock.advance(TICK_MS);
        await new Promise((resolve) => setImmediate(resolve));
      }
    };
    const runs = async () => {
      peer.send({ t: "read", id: `runs-${++ids}`, kind: "checkin.runs", payload: { checkInId } });
      const answer = await until(peer, (frame) => frame.t === "answer");
      return (answer.value as { runs: { slot: number; status: string; taskId: string }[] }).runs;
    };

    await pass(clock, 55_000);
    expect(await runs()).toEqual([]);
    await pass(clock, 5000);
    const [run] = await runs();
    expect(run).toMatchObject({ slot: 60_000, status: "sent" });
    const shown = await snapshotWhen(peer, String(run?.taskId), replied("Inbox checked"));
    expect(shown.messages.map((message) => [message.role, message.text])).toEqual([
      ["person", "Check the inbox."],
      ["bot", "Inbox checked"],
    ]);
    expect(first.counts.started).toBe(1);

    await engine.close();
    // The closed engine's clock moves past the next slot: nothing fires.
    await pass(clock, 120_000);
    const second = scripted([say("Again")]);
    const again = await start(home, second.agents);
    peer = await owner(again.engine.port);
    // The new clock starts before the slot that fired: it is not fired again.
    await pass(again.clock, 65_000);
    expect((await runs()).map((each) => each.slot)).toEqual([60_000]);
    await pass(again.clock, 55_000);
    expect((await runs()).map((each) => each.slot)).toEqual([120_000, 60_000]);
    expect(first.counts.started).toBe(1);
  });
});

describe("the engine's command", () => {
  it("takes a home and the descriptor of the owner's secret, and nothing else", () => {
    expect(parseEngineArgs(["--home", "/engine", "--secret-fd", "3"])).toEqual({
      home: "/engine",
      secretFd: 3,
    });
    expect(() => parseEngineArgs(["--secret-fd", "3"])).toThrow("--home");
    expect(() => parseEngineArgs(["--home", "/engine"])).toThrow("--secret-fd");
    expect(() => parseEngineArgs(["--home", "/engine", "--secret-fd", "0"])).toThrow("3 or more");
    expect(() => parseEngineArgs(["--home", "/engine", "--secret-fd", "x"])).toThrow();
    expect(() => parseEngineArgs(["--home", "/e", "--secret-fd", "3", "--secret", "s"])).toThrow();
    expect(() => parseEngineArgs(["--home", "/e", "--secret-fd", "3", "extra"])).toThrow();
  });

  it("reads the owner's secret from a descriptor up to its first line break, never from a terminal, and refuses a long one", async () => {
    const folder = tempDir("engine-secret-");
    const fdOf = (text: string) => {
      const path = join(folder, `secret-${++ids}`);
      writeFileSync(path, text);
      return openSync(path, "r");
    };
    expect(await readSecret(fdOf(`${SECRET}\r\nleft unread`))).toBe(SECRET);
    expect(await readSecret(fdOf(SECRET))).toBe(SECRET);
    const longest = "s".repeat(MAX_SECRET_BYTES);
    expect(await readSecret(fdOf(`${longest}\r\n`))).toBe(longest);
    await expect(readSecret(fdOf(`${longest}s`))).rejects.toThrow("too long");
    await expect(readSecret(fdOf(`${longest}s\r\n`))).rejects.toThrow("too long");
    await expect(readSecret(fdOf(SECRET), () => true)).rejects.toThrow("terminal");
  });

  async function run(stdin: PassThrough, early = false) {
    const folder = tempDir("engine-bin-");
    const home = join(folder, "home");
    if (early) {
      mkdirSync(home);
      writeFileSync(join(home, EARLY_GOOGLE_FILE), "");
    }
    writeFileSync(join(folder, "secret"), `${SECRET}\n`);
    const stdout = new PassThrough();
    const fd = String(openSync(join(folder, "secret"), "r"));
    const running = await runEngine({
      argv: ["--home", home, "--secret-fd", fd],
      agents: scripted([]).agents,
      env: ENV,
      google: (at) => googleFrom(EARLY_BUILD, at).google,
      stdin,
      stdout,
    });
    onTestFinished(() => running.engine.close());
    return { ...running, home, printed: String(stdout.read()) };
  }

  it("starts with the agents it is given, prints where it listens and closes when its input ends", async () => {
    const stdin = new PassThrough();
    const { engine, closed, home, printed } = await run(stdin);
    expect(printed).toBe(`${JSON.stringify({ port: engine.port, engineId: engine.engineId })}\n`);
    const peer = await owner(engine.port);
    stdin.end();
    await closed;
    expect(await peer.closed).toBe(1001);
    // The home is free again.
    await (await start(home, scripted([]).agents)).engine.close();
  });

  it("#4249: offers a build's early Google client only when its home asks for it", async () => {
    for (const early of [false, true]) {
      const { engine } = await run(new PassThrough(), early);
      const peer = await connect(engine.port);
      peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: SECRET });
      expect((await peer.next()).google).toEqual({
        groups: early ? ["calendar"] : [],
        disconnect: true,
      });
    }
  });

  it("closes at once when its input ended before it listened", async () => {
    const stdin = new PassThrough();
    stdin.end();
    stdin.resume();
    await new Promise((resolve) => stdin.once("end", resolve));
    const { closed, home } = await run(stdin);
    await closed;
    await (await start(home, scripted([]).agents)).engine.close();
  });
});

describe("the engine's log on an output", () => {
  /**
   * An output that takes each write only once the test lets it, as one whose reader has stalled:
   * `flush` lets them all go, and `fail` fails the one it holds as a closed pipe does.
   */
  function stalledOutput() {
    const held: ((error?: Error) => void)[] = [];
    const written: string[] = [];
    const out = new Writable({
      write(chunk, _encoding, callback) {
        held.push((error) => {
          if (error === undefined) written.push(String(chunk));
          callback(error);
        });
      },
    });
    return {
      out,
      written,
      flush: () => {
        while (held.length > 0) held.shift()!();
      },
      fail: () =>
        held.shift()!(Object.assign(new Error("write EPIPE"), { code: "EPIPE", syscall: "write" })),
    };
  }

  /** Resolves after the stream's callbacks and events queued now have run. */
  const settle = () => new Promise((resolve) => setImmediate(resolve));

  /** Each warning the process emits until the test ends, kept in place of said. */
  function warnings(): unknown[] {
    const emitted: unknown[] = [];
    const spy = vi
      .spyOn(process, "emitWarning")
      .mockImplementation((warning: string | Error) => void emitted.push(String(warning)));
    onTestFinished(() => spy.mockRestore());
    return emitted;
  }

  it("keeps one listener on its output however many lines wait, for every log on it, and none once they're written", async () => {
    const warned = warnings();
    const { out, written, flush } = stalledOutput();
    const [one, two] = [logTo(out), logTo(out)];
    const lines = Array.from({ length: 24 }, (_, index) => `line ${index}`);
    // A burst in one turn, two logs taking turns, while the reader takes none of it.
    for (const [index, line] of lines.entries()) (index % 2 === 0 ? one : two)(line);
    expect(out.listenerCount("error")).toBe(1);
    // Lines on later turns, still waiting.
    await settle();
    one("later");
    expect(out.listenerCount("error")).toBe(1);
    flush();
    await settle();
    expect(written).toEqual([...lines, "later"].map((line) => `${line}\n`));
    expect(out.listenerCount("error")).toBe(0);
    expect(warned).toEqual([]);
  });

  it("drops what a stalled output then fails, and leaves the output's own listener to hear it", async () => {
    const warned = warnings();
    const { out, written, fail } = stalledOutput();
    const heard: unknown[] = [];
    out.on("error", (error) => heard.push((error as NodeJS.ErrnoException).code));
    const log = logTo(out);
    for (const line of ["one", "two", "three"]) log(line);
    expect(out.listenerCount("error")).toBe(2);
    fail();
    await settle();
    // The output's error reaches the listener that was there first, once; the log's goes with it.
    expect(heard).toEqual(["EPIPE"]);
    expect(out.listenerCount("error")).toBe(1);
    // Nothing more is written to the failed output, and nothing is thrown.
    log("four");
    await settle();
    expect(written).toEqual([]);
    expect(out.listenerCount("error")).toBe(1);
    expect(warned).toEqual([]);
  });

  it("drops a line whose write throws, and leaves no listener on the output", () => {
    const out = new Writable({ write: (_chunk, _encoding, callback) => callback() });
    out.write = () => {
      throw new Error("The output can't take it.");
    };
    const log = logTo(out);
    expect(() => log("one")).not.toThrow();
    expect(() => log("two")).not.toThrow();
    expect(out.listenerCount("error")).toBe(0);
  });
});

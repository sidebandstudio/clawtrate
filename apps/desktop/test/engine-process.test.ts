// The main process's side of the engine's own process (`src/engine/process.ts`), with fakes of
// Electron's utility process and message channel, and then on a real engine started in this
// process behind those fakes, as the desktop app's main process runs it.
import { ScriptedAgent } from "@clawtrate/agents";
import type { BridgeCommand, ClawtrateState } from "@clawtrate/core";
import { RETRY_FIRST_MS, RETRY_MAX_MS, type EngineClock } from "@clawtrate/engine-client";
import { EventEmitter } from "node:events";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { WebSocketServer } from "ws";
import { tempDir } from "../../../test/temp-dir.ts";
import {
  KILL_WAIT_MS,
  startDesktopEngine,
  startEngineProcess,
  STEADY_MS,
  STOP_WAIT_MS,
  type EngineChannelPort,
  type EngineChild,
} from "../src/engine/process.ts";
import type { EngineHostRuntime } from "../src/host/runtime.ts";
import {
  serveEngine,
  type EngineReady,
  type EngineStart,
  type MainPort,
  type ParentPort,
} from "../src/engine/utility.ts";

/** A clock moved by hand. */
function handClock() {
  let now = 0;
  const timers = new Set<{ at: number; fn: () => void }>();
  const clock: EngineClock = {
    now: () => now,
    after(ms, fn) {
      const timer = { at: now + ms, fn };
      timers.add(timer);
      return () => timers.delete(timer);
    },
  };
  const move = async (ms: number) => {
    now += ms;
    for (const timer of [...timers].sort((a, b) => a.at - b.at)) {
      if (timer.at > now) continue;
      timers.delete(timer);
      timer.fn();
    }
    // Let what the timers started settle.
    for (let i = 0; i < 5; i += 1) await Promise.resolve();
  };
  return { clock, move, pending: () => [...timers].map(({ at }) => at - now) };
}

/** The two ends of a channel: each end's messages arrive at the other. */
function fakeChannel() {
  const ends = [new EventEmitter(), new EventEmitter()] as const;
  const port = (self: EventEmitter, other: EventEmitter) =>
    Object.assign(self, {
      sent: [] as unknown[],
      closed: false,
      postMessage(data: unknown) {
        (self as unknown as { sent: unknown[] }).sent.push(data);
        queueMicrotask(() => other.emit("message", { data }));
      },
      start() {},
      close() {
        (self as unknown as { closed: boolean }).closed = true;
        other.emit("close");
      },
    });
  return { port1: port(ends[0], ends[1]), port2: port(ends[1], ends[0]) };
}
type FakePort = ReturnType<typeof fakeChannel>["port1"];

/** A utility process that only records what it is sent and asked. */
class FakeChild extends EventEmitter implements EngineChild<FakePort> {
  readonly posted: { message: EngineStart; transfer: FakePort[] }[] = [];
  kills = 0;
  postMessage(message: EngineStart, transfer: FakePort[]) {
    this.posted.push({ message, transfer });
  }
  kill() {
    this.kills += 1;
    return true;
  }
  /** Says where it listens on the port it was handed, as the engine's process does. */
  listening(port: number) {
    const ready: EngineReady = { type: "ready", port, engineId: "engine-1" };
    this.posted.at(-1)!.transfer[0]!.postMessage(ready);
  }
}

function supervised() {
  const { clock, move, pending } = handClock();
  const children: FakeChild[] = [];
  const forkArgs: unknown[][] = [];
  const channels: ReturnType<typeof fakeChannel>[] = [];
  const listened: EngineReady[] = [];
  const engine = startEngineProcess({
    home: "/data/engine",
    fork: (...args: unknown[]) => {
      forkArgs.push(args);
      const child = new FakeChild();
      children.push(child);
      return child;
    },
    channel: () => {
      const channel = fakeChannel();
      channels.push(channel);
      return channel;
    },
    listening: (ready) => listened.push(ready),
    clock,
  });
  return { engine, children, forkArgs, channels, listened, move, pending };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("the engine's process, from the main process", () => {
  it("hands the secret over the process's port alone", async () => {
    const { engine, children, forkArgs, channels } = supervised();
    expect(engine.secret).toMatch(/^[\w-]{43}$/);
    // Started with no arguments of ours, so the secret is on no command line.
    expect(forkArgs).toEqual([[]]);
    expect(JSON.stringify(process.env)).not.toContain(engine.secret);
    // One message, with the port the rest goes over.
    expect(children[0]!.posted).toEqual([
      { message: { home: "/data/engine", secret: engine.secret }, transfer: [channels[0]!.port2] },
    ]);
    children[0]!.listening(4100);
    await expect(engine.ready).resolves.toEqual({
      type: "ready",
      port: 4100,
      engineId: "engine-1",
    });
    // A stop carries no secret either.
    const stopped = engine.stop();
    expect(channels[0]!.port1.sent).toEqual([{ type: "stop" }]);
    children[0]!.emit("exit", 0);
    await stopped;
  });

  it("on quit asks the engine to stop, and ends only its process, only past the deadline", async () => {
    const { engine, children, channels, move } = supervised();
    children[0]!.listening(4100);
    await engine.ready;

    // Closes in time: no kill.
    let stopped = false;
    void engine.stop().then(() => (stopped = true));
    await move(STOP_WAIT_MS - 1);
    expect(channels[0]!.port1.sent).toEqual([{ type: "stop" }]);
    expect(children[0]!.kills).toBe(0);
    children[0]!.emit("exit", 0);
    await settle();
    expect(stopped).toBe(true);
    expect(children[0]!.kills).toBe(0);
    expect(children).toHaveLength(1);

    // Doesn't close in time: killed once the deadline has passed, and waited for.
    const late = supervised();
    late.children[0]!.listening(4200);
    await late.engine.ready;
    let lateStopped = false;
    void late.engine.stop().then(() => (lateStopped = true));
    await late.move(STOP_WAIT_MS - 1);
    expect(late.children[0]!.kills).toBe(0);
    await late.move(1);
    expect(late.children[0]!.kills).toBe(1);
    expect(lateStopped).toBe(false);
    late.children[0]!.emit("exit", 0);
    await settle();
    expect(lateStopped).toBe(true);
    // No restart once a stop was asked for.
    await late.move(RETRY_MAX_MS);
    expect(late.children).toHaveLength(1);
  });

  it("gives up on an engine that doesn't end even when killed, after a bound", async () => {
    const { engine, children, move } = supervised();
    children[0]!.listening(4100);
    await engine.ready;
    let stopped = false;
    void engine.stop().then(() => (stopped = true));
    await move(STOP_WAIT_MS);
    await move(KILL_WAIT_MS);
    await settle();
    expect(children[0]!.kills).toBe(1);
    expect(stopped).toBe(true);
  });

  it("starts the engine again after an exit it didn't ask for, waiting longer each time up to a cap", async () => {
    const { engine, children, listened, move, pending } = supervised();
    children[0]!.listening(4100);
    await engine.ready;
    const waits: number[] = [];
    for (let crash = 0; crash < 8; crash += 1) {
      children.at(-1)!.emit("exit", 1);
      await settle();
      const [wait] = pending();
      waits.push(wait!);
      await move(wait! - 1);
      expect(children).toHaveLength(crash + 1);
      await move(1);
      expect(children).toHaveLength(crash + 2);
      // The same home and secret, and the port it had.
      expect(children.at(-1)!.posted.map(({ message }) => message)).toEqual([
        { home: "/data/engine", secret: engine.secret, port: 4100 },
      ]);
    }
    expect(waits).toEqual([500, 1000, 2000, 4000, 8000, 16000, 30000, 30000]);
    expect(waits[0]).toBe(RETRY_FIRST_MS);
    expect(waits.at(-1)).toBe(RETRY_MAX_MS);

    // Listening for a moment doesn't start the wait over.
    children.at(-1)!.listening(4100);
    await settle();
    expect(listened).toHaveLength(2);
    await move(1_000);
    children.at(-1)!.emit("exit", 1);
    await settle();
    expect(pending()).toEqual([RETRY_MAX_MS]);

    // A quit while it waits starts nothing more.
    await engine.stop();
    await move(RETRY_MAX_MS);
    expect(children).toHaveLength(9);
  });

  it("backs off to the cap when the engine ends just after it listens, and starts over after a long run", async () => {
    const { engine, children, move, pending } = supervised();
    const waits: number[] = [];
    for (let crash = 0; crash < 8; crash += 1) {
      children.at(-1)!.listening(4100);
      await settle();
      // Up for a second, then gone.
      await move(1_000);
      children.at(-1)!.emit("exit", 1);
      await settle();
      const [wait] = pending();
      waits.push(wait!);
      await move(wait!);
    }
    expect(waits).toEqual([500, 1000, 2000, 4000, 8000, 16000, 30000, 30000]);

    // Up a long while, then gone: the wait starts over.
    children.at(-1)!.listening(4100);
    await settle();
    await move(STEADY_MS);
    children.at(-1)!.emit("exit", 1);
    await settle();
    expect(pending()).toEqual([RETRY_FIRST_MS]);
    await engine.stop();
  });

  it("asks an engine still starting to stop on quit, and starts nothing more", async () => {
    const { engine, children, channels, move, pending } = supervised();
    const ready = expect(engine.ready).rejects.toThrow(
      "The engine was stopped before it listened.",
    );
    let stopped = false;
    void engine.stop().then(() => (stopped = true));
    await ready;
    expect(channels[0]!.port1.sent).toEqual([{ type: "stop" }]);
    expect(stopped).toBe(false);
    children[0]!.emit("exit", 0);
    await settle();
    expect(stopped).toBe(true);
    expect(children[0]!.kills).toBe(0);
    await move(RETRY_MAX_MS);
    expect(pending()).toEqual([]);
    expect(children).toHaveLength(1);
  });

  it("stops the desktop's engine from its start, before its client exists", async () => {
    const children: FakeChild[] = [];
    const channels: ReturnType<typeof fakeChannel>[] = [];
    const desktop = startDesktopEngine({
      home: "/data/engine",
      fork: () => {
        const child = new FakeChild();
        children.push(child);
        return child;
      },
      channel: () => {
        const channel = fakeChannel();
        channels.push(channel);
        return channel;
      },
    });
    const started = expect(desktop.started).rejects.toThrow();
    const stopped = desktop.stop();
    await settle();
    expect(channels[0]!.port1.sent).toEqual([{ type: "stop" }]);
    children[0]!.emit("exit", 0);
    await stopped;
    await started;
    expect(children).toHaveLength(1);
  });

  it("fails its start when the process ends before the engine listens", async () => {
    const { engine, children, pending } = supervised();
    children[0]!.emit("exit", 1);
    await expect(engine.ready).rejects.toThrow("The engine stopped before it listened.");
    expect(pending()).toEqual([]);
  });
});

// The desktop's whole path behind the fakes: the main process's side, the engine's process run in
// this one on the port it is handed, and the runtime's client.
function inProcessEngine(home: string) {
  /** Each start's end of the channel, which closes as a process's does when it ends. */
  const ports: FakePort[] = [];
  const fork = () => {
    const parent = new EventEmitter();
    const child = Object.assign(new EventEmitter(), {
      postMessage(message: EngineStart, transfer: FakePort[]) {
        ports.push(transfer[0]!);
        parent.emit("message", { data: message, ports: transfer });
      },
      kill: () => true,
    });
    const agents = new Map([["codex", new ScriptedAgent({ turns: [] })]]);
    void serveEngine(parent as unknown as ParentPort, agents, () => ({})).then(
      () => child.emit("exit", 0),
      () => child.emit("exit", 1),
    );
    return child;
  };
  const channel = () => {
    const { port1, port2 } = fakeChannel();
    return { port1: port1 as EngineChannelPort, port2: port2 as FakePort & MainPort };
  };
  return { home, fork, channel, ports };
}

function until(runtime: EngineHostRuntime, done: (state: ClawtrateState) => boolean) {
  return new Promise<void>((resolve) => {
    const check = () => {
      if (!done(runtime.client.state)) return;
      stop();
      resolve();
    };
    const stop = runtime.client.store.subscribe(check);
    check();
  });
}

async function newBot(runtime: EngineHostRuntime) {
  const { gatewayId, target } = runtime.client.state.connection;
  const window = runtime.session({});
  onTestFinished(() => window.dispose());
  const { botId } = await window.apply({
    type: "createBot",
    name: "Ada",
    avatar: null,
    account: null,
    provider: "codex",
    model: "",
    effort: null,
    stamp: { gatewayId, target },
  });
  return { window, botId };
}

describe("the desktop app on its engine", () => {
  it("connects once the engine listens, takes a window's commands, and refuses its connect elsewhere", async () => {
    const engine = inProcessEngine(join(tempDir("engine-process-"), "home"));
    const desktop = startDesktopEngine(engine);
    onTestFinished(() => desktop.stop());
    const runtime = await desktop.started;
    expect(runtime.client.state.connection.status).toBe("connected");
    expect(runtime.info).toMatchObject({ kind: "desktop", deviceName: "Clawtrate Desktop" });

    // Another server a window names: nothing reaches it, and the client stays on its engine.
    const other = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    onTestFinished(() => new Promise<void>((resolve) => other.close(() => resolve())));
    await new Promise((resolve) => other.once("listening", resolve));
    let reached = 0;
    other.on("connection", () => (reached += 1));
    const elsewhere = `ws://127.0.0.1:${(other.address() as { port: number }).port}/ws`;
    const { window, botId } = await newBot(runtime);
    const before = runtime.client.state.connection.gatewayUrl;
    await expect(
      window.apply({ type: "connect", url: elsewhere, token: "taken" } satisfies BridgeCommand),
    ).rejects.toMatchObject({ name: "NotAvailable" });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(reached).toBe(0);
    expect(runtime.client.state.connection).toMatchObject({
      status: "connected",
      gatewayUrl: before,
    });

    // A task made from the window.
    const { key } = await window.apply({ type: "newTask", botId, label: null });
    await until(runtime, (state) => !!state.tasksByBot[botId]?.some((task) => task.key === key));
  });

  it("after the engine's process ends unasked, starts it again where it was and reconnects", async () => {
    const engine = inProcessEngine(join(tempDir("engine-process-"), "home"));
    const desktop = startDesktopEngine(engine);
    onTestFinished(() => desktop.stop());
    const runtime = await desktop.started;
    const url = runtime.client.state.connection.gatewayUrl;
    const { botId } = await newBot(runtime);

    // The first process ends: its engine closes and the client loses it.
    engine.ports[0]!.emit("close");
    await until(runtime, (state) => state.connection.status === "reconnecting");
    // Started again after the first wait, on the same address, with what it held.
    await until(runtime, (state) => state.connection.status === "connected");
    expect(engine.ports).toHaveLength(2);
    expect(runtime.client.state.connection.gatewayUrl).toBe(url);
    expect(runtime.client.state.bots.map((bot) => bot.id)).toContain(botId);
  });
});

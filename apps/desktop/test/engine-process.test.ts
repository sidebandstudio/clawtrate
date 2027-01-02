// The main process's side of the engine's own process (`src/engine/process.ts`), with fakes of
// Electron's utility process and message channel, and then on a real engine started in this
// process behind those fakes, as the desktop app's main process runs it.
import { ScriptedAgent } from "@clawtrate/agents";
import type { BridgeCommand, ClawtrateState, ConnectionState } from "@clawtrate/core";
import { RETRY_FIRST_MS, RETRY_MAX_MS, type EngineClock } from "@clawtrate/engine-client";
import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import type * as NodeFs from "node:fs";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { createServer, type Server } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { WebSocket, WebSocketServer } from "ws";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createEngineClient } from "@clawtrate/engine-client";
import {
  FILE_NOT_REMOVED_LINE,
  SCHEMA_VERSION,
  startEngine,
  type ComputerActivity,
  type ComputerHost,
} from "@clawtrate/engine";
import { windowlessComputer } from "@clawtrate/engine/mac";
import { startHostRuntime } from "../src/host/runtime.ts";
import { tempDir } from "../../../test/temp-dir.ts";
import { nowOf, onNow, readStampOf } from "../../../packages/ui/src/bots/half-way-words.ts";
import { RUNS_PAUSED_MS } from "../../../packages/engine/src/start.ts";
import { FIRST_WRITE, noRoomAt } from "../../../packages/engine/test/helpers.ts";
import { freePort, manualClock } from "../../../packages/engine/test/socket.ts";
import {
  EnginePortTakenError,
  KILL_WAIT_MS,
  PAUSE_WAIT_MS,
  startDesktopEngine,
  startEngineProcess,
  quitWord,
  startSayingWhy,
  STEADY_MS,
  STOP_WAIT_MS,
  tryAgainOnTakenPort,
  tryAgainWhenHeld,
  EngineHeldError,
  FULL_LOOK_MS,
  heldDetail,
  type EngineChannelPort,
  type EngineChild,
  type StartFailureDialog,
} from "../src/engine/process.ts";
import type { EngineHostRuntime } from "../src/host/runtime.ts";
import type { ListeningEngine } from "../src/engine/process.ts";
import {
  serveEngine,
  type EngineReady,
  type EngineStart,
  type FromThisComputer,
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

function supervised(
  portTaken?: (port: number) => boolean,
  held?: (held: EngineHeldError["held"]) => boolean | Promise<boolean>,
  computerHost?: ComputerHost,
  reachesHome = false,
) {
  const { clock, move, pending } = handClock();
  const children: FakeChild[] = [];
  const forkArgs: unknown[][] = [];
  const channels: ReturnType<typeof fakeChannel>[] = [];
  const listened: ListeningEngine[] = [];
  let downs = 0;
  /** What each end without an ask said of a full disk. */
  const fulls: boolean[] = [];
  const engine = startEngineProcess({
    home: "/data/engine",
    agents: "scripted",
    reachesHome,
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
    down: (diskFull) => {
      downs += 1;
      fulls.push(diskFull);
    },
    ...(portTaken === undefined ? {} : { portTaken }),
    ...(held === undefined ? {} : { held }),
    ...(computerHost && { computerHost }),
    clock,
  });
  return {
    ...{ engine, children, forkArgs, channels, listened, fulls, move, pending },
    downs: () => downs,
  };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("the engine's process, from the main process", () => {
  it("#8679: only the local engine takes the invitation once and an exit leaves its answer uncertain", async () => {
    const isolated = supervised();
    isolated.children[0]!.listening(4444);
    await isolated.engine.ready;
    expect(await isolated.engine.joinWork("sample")).toBe("unavailable");
    expect(await isolated.engine.localWork({ kind: "read" })).toBe("unavailable");
    expect(isolated.channels[0]!.port1.sent).toEqual([]);
    isolated.children[0]!.emit("exit");
    const { engine, children, channels } = supervised(undefined, undefined, undefined, true);
    children[0]!.listening(4444);
    await engine.ready;
    const first = engine.joinWork("sample");
    expect(await engine.joinWork("another")).toBe("unavailable");
    expect(channels[0]!.port1.sent).toEqual([{ type: "join-work", text: "sample" }]);
    children[0]!.emit("exit");
    expect(await first).toBe("unconfirmed");
  });
  it("#8679: Leave goes to this app’s engine alone and a late read cannot confirm it", async () => {
    const { engine, children, channels } = supervised(undefined, undefined, undefined, true);
    children[0]!.listening(4444);
    await engine.ready;
    const home = { id: "one", name: "Studio" };
    const read = engine.localWork({ kind: "read" });
    const leave = engine.localWork({ kind: "leave", home });
    const { port1, port2 } = channels[0]!;
    expect(port1.sent).toEqual([
      { type: "local-work", id: 1, request: { kind: "read" } },
      { type: "local-work", id: 2, request: { kind: "leave", home } },
    ]);
    port2.postMessage({ type: "local-work-result", id: 2, result: null });
    port2.postMessage({ type: "local-work-result", id: 1, result: home });
    expect(await leave).toBeNull();
    expect(await read).toEqual(home);
    const pending = engine.localWork({ kind: "read" });
    children[0]!.emit("exit");
    expect(await pending).toBe("unavailable");
  });
  it("#8679: a stalled engine holds at most two local requests and releases them on timeout or stop", async () => {
    const { engine, children, channels, move, pending } = supervised(
      undefined,
      undefined,
      undefined,
      true,
    );
    children[0]!.listening(4444);
    await engine.ready;
    const { port1, port2 } = channels[0]!;
    const read = () => engine.localWork({ kind: "read" });
    const first = read();
    const second = read();
    const excess = read();
    expect(port1.sent).toHaveLength(2);
    expect(await excess).toBe("unavailable");
    await move(10_000);
    expect(await Promise.all([first, second])).toEqual(["unavailable", "unavailable"]);
    const next = read();
    port2.postMessage({ type: "local-work-result", id: 1, result: null });
    port2.postMessage({ type: "local-work-result", id: 3, result: { id: "one", name: "Studio" } });
    expect(await next).toEqual({ id: "one", name: "Studio" });
    expect(pending()).toEqual([]);
    const last = read();
    const stopped = engine.stop();
    expect(await last).toBe("unavailable");
    expect(pending()).toEqual([STOP_WAIT_MS]);
    children[0]!.emit("exit");
    await stopped;
  });
  it("#6079: a pause of the runs waits for the engine's word, two seconds at most, and none is sent where no engine listens", async () => {
    const { engine, children, channels, move } = supervised();
    await engine.pauseRuns(true);
    expect(channels[0]!.port1.sent).toEqual([]);
    children[0]!.listening(4100);
    await engine.ready;
    let paused = false;
    const pause = engine.pauseRuns(true).then(() => (paused = true));
    await settle();
    expect(channels[0]!.port1.sent).toEqual([{ type: "pause-runs", id: 1, on: true }]);
    expect(paused).toBe(false);
    channels[0]!.port2.postMessage({ type: "runs-paused", id: 1 });
    await pause;
    // An engine that never says so, or ends, holds no update.
    paused = false;
    const unsaid = engine.pauseRuns(true).then((ok) => {
      paused = true;
      return ok;
    });
    await move(PAUSE_WAIT_MS - 1);
    expect(paused).toBe(false);
    await move(1);
    expect(await unsaid).toBe(false);
    const ended = engine.pauseRuns(true);
    children[0]!.emit("exit");
    await ended;
  });

  it("#7165: the pause before consent says it holds starts only, and is let go of again", async () => {
    const { engine, children, channels } = supervised();
    children[0]!.listening(4100);
    await engine.ready;
    const pause = engine.pauseRuns(true, true);
    channels[0]!.port2.postMessage({ type: "runs-paused", id: 1 });
    await pause;
    await engine.pauseRuns(false);
    expect(channels[0]!.port1.sent).toEqual([
      { type: "pause-runs", id: 1, on: true, startsOnly: true },
      { type: "pause-runs", id: 2, on: false },
    ]);
  });

  it("#8652: an update that is handed over has the engine hold answers as well", async () => {
    const { engine, children, channels } = supervised();
    children[0]!.listening(4100);
    await engine.ready;
    const pause = engine.pauseRuns(true, false, true);
    channels[0]!.port2.postMessage({ type: "runs-paused", id: 1 });
    expect(await pause).toBe(true);
    expect(channels[0]!.port1.sent).toEqual([
      { type: "pause-runs", id: 1, on: true, holdsAnswers: true },
    ]);
  });

  /** An engine that listens, and what each pause came to: undefined while it waits. */
  async function pausing() {
    const { engine, children, channels, move } = supervised();
    children[0]!.listening(4100);
    await engine.ready;
    const came: (boolean | void)[] = [];
    const pause = (...asked: Parameters<typeof engine.pauseRuns>) => {
      const at = came.push(undefined) - 1;
      void engine.pauseRuns(...asked).then((held) => (came[at] = held));
    };
    const confirm = async (id: number) => {
      channels[0]!.port2.postMessage({ type: "runs-paused", id });
      await settle();
    };
    return { pause, confirm, came, move };
  }

  it("#8872: a late confirmation of a pause that timed out doesn't confirm the later one", async () => {
    const { pause, confirm, came, move } = await pausing();
    pause(true);
    await move(PAUSE_WAIT_MS);
    expect(came).toEqual([false]);
    pause(true, false, true);
    await confirm(1);
    expect(came).toEqual([false, undefined]);
    await confirm(2);
    expect(came).toEqual([false, true]);
    // Nor does one keep a pause that is never confirmed from its own time limit.
    pause(true);
    await confirm(2);
    await move(PAUSE_WAIT_MS);
    expect(came).toEqual([false, true, false]);
  });

  it("#8872: two pauses at once are each confirmed by their own answer", async () => {
    const { pause, confirm, came } = await pausing();
    pause(true);
    pause(true, false, true);
    await confirm(1);
    expect(came).toEqual([true, undefined]);
    await confirm(2);
    expect(came).toEqual([true, true]);
  });

  it("#8872: a pause let go of before its confirmation came isn't confirmed by it", async () => {
    const { pause, confirm, came, move } = await pausing();
    pause(true);
    pause(false);
    await confirm(1);
    await move(PAUSE_WAIT_MS);
    expect(came).toEqual([false, undefined]);
  });

  it("#6079: letting the runs go says so to the engine and waits for nothing", async () => {
    const { engine, children, channels } = supervised();
    children[0]!.listening(4100);
    await engine.ready;
    await engine.pauseRuns(false);
    expect(channels[0]!.port1.sent).toEqual([{ type: "pause-runs", id: 1, on: false }]);
  });

  it("hands the secret over the process's port alone", async () => {
    const { engine, children, forkArgs, channels } = supervised();
    const { secret } = children[0]!.posted[0]!.message;
    expect(secret).toMatch(/^[\w-]{43}$/);
    // Started with no arguments of ours, so the secret is on no command line.
    expect(forkArgs).toEqual([[]]);
    expect(JSON.stringify(process.env)).not.toContain(secret);
    // One message, with the port the rest goes over.
    expect(children[0]!.posted).toEqual([
      {
        message: { home: "/data/engine", secret, agents: "scripted", reachesHome: false },
        transfer: [channels[0]!.port2],
      },
    ]);
    expect(engine.running()).toBeNull();
    children[0]!.listening(4100);
    const listening = { port: 4100, engineId: "engine-1", ownerSecret: secret };
    await expect(engine.ready).resolves.toEqual(listening);
    expect(engine.running()).toEqual(listening);
    // A stop carries no secret either.
    const stopped = engine.stop();
    expect(channels[0]!.port1.sent).toEqual([{ type: "stop" }]);
    children[0]!.emit("exit", 0);
    await stopped;
  });

  it("#3348: quit drops local input before waiting for the engine process to exit", async () => {
    const show = vi.fn<(actor: ComputerActivity | null) => void>();
    const perform = vi.fn();
    const close = vi.fn();
    const host = windowlessComputer(() => ({ perform, close }), show);
    const { engine, children, channels } = supervised(undefined, undefined, host);
    const port = channels[0]!.port2;
    children[0]!.listening(4100);
    await engine.ready;
    const actor = { kind: "bot", name: "Bo" };
    port.postMessage({ type: "computer-show", session: 1, actor });
    await settle();
    expect(show).toHaveBeenLastCalledWith(expect.objectContaining(actor));
    port.postMessage({
      type: "computer",
      session: 1,
      id: 1,
      action: { action: "key", key: "enter", modifiers: [] },
    });
    const closed = engine.stop();
    expect(show).toHaveBeenLastCalledWith(null);
    expect(close).toHaveBeenCalledOnce();
    await settle();
    expect(perform).not.toHaveBeenCalled();
    children[0]!.emit("exit", 0);
    await closed;
    expect(close).toHaveBeenCalledOnce();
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
    const { engine, children, listened, downs, move, pending } = supervised();
    children[0]!.listening(4100);
    const first = await engine.ready;
    const secrets = new Set([first.ownerSecret]);
    const waits: number[] = [];
    for (let crash = 0; crash < 8; crash += 1) {
      children.at(-1)!.emit("exit", 1);
      await settle();
      // Down: said at once, and nothing listening until a start says so.
      expect(downs()).toBe(crash + 1);
      expect(engine.running()).toBeNull();
      const [wait] = pending();
      waits.push(wait!);
      await move(wait! - 1);
      expect(children).toHaveLength(crash + 1);
      await move(1);
      expect(children).toHaveLength(crash + 2);
      // The same home and the port it had, and a secret of its own.
      const { message } = children.at(-1)!.posted[0]!;
      expect(children.at(-1)!.posted).toHaveLength(1);
      expect(message).toEqual({
        home: "/data/engine",
        secret: expect.any(String),
        port: 4100,
        agents: "scripted",
        reachesHome: false,
      });
      expect(secrets.has(message.secret)).toBe(false);
      secrets.add(message.secret);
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

  it("starts at once on a Try again while it waits to start again, and leaves a running one", async () => {
    const { engine, children, pending } = supervised();
    children[0]!.listening(4100);
    await engine.ready;
    // Listening: nothing to start.
    engine.startNow();
    expect(children).toHaveLength(1);
    children[0]!.emit("exit", 1);
    await settle();
    expect(pending()).toEqual([RETRY_FIRST_MS]);
    engine.startNow();
    expect(children).toHaveLength(2);
    expect(pending()).toEqual([]);
    // Starting already: a second press starts no other.
    engine.startNow();
    expect(children).toHaveLength(2);
    const stopped = engine.stop();
    children[1]!.emit("exit", 0);
    await stopped;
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
      version: "0.2.0",
      home: "/data/engine",
      agents: "scripted",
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

  it("#9301: says in the app's log why the engine couldn't start, then with which exit code it stopped", async () => {
    const said = consoleLines();
    const { engine, children, channels, pending } = supervised();
    channels[0]!.port2.postMessage({ type: "failed", code: "ERROR", message: "no room at 7f3a" });
    await settle();
    expect(said).toEqual(["error: [engine] no room at 7f3a"]);
    // The engine's process waits for this to end.
    expect(channels[0]!.port1.sent).toEqual([{ type: "stop" }]);
    children[0]!.emit("exit", 3221225477);
    await expect(engine.ready).rejects.toThrow(
      "The engine stopped before it listened. Its exit code was 3221225477.",
    );
    expect(children).toHaveLength(1);
    expect(pending()).toEqual([]);
  });

  it("fails its start with the port when the engine says its port is taken, and stops its process", async () => {
    const { engine, children, channels } = supervised();
    channels[0]!.port2.postMessage({ type: "failed", code: "PORT_TAKEN", port: 4100 });
    await expect(engine.ready).rejects.toEqual(new EnginePortTakenError(4100));
    await expect(engine.ready).rejects.toMatchObject({ code: "PORT_TAKEN", port: 4100 });
    expect(channels[0]!.port1.sent).toEqual([{ type: "stop" }]);
    children[0]!.emit("exit", 1);
    expect(children).toHaveLength(1);
  });

  it("asks, and starts no more by itself, when a restart finds its kept port taken", async () => {
    for (const again of [false, true]) {
      const asked: number[] = [];
      const { children, channels, move, pending, downs } = supervised((port) => {
        asked.push(port);
        return again;
      });
      children[0]!.listening(4100);
      // Up, then ended unasked: started again after the first wait.
      children[0]!.emit("exit", 1);
      await settle();
      await move(RETRY_FIRST_MS);
      expect(children).toHaveLength(2);
      // That start finds the port taken: its process is stopped, and its end asks the person.
      channels[1]!.port2.postMessage({ type: "failed", code: "PORT_TAKEN", port: 4100 });
      await settle();
      expect(channels[1]!.port1.sent).toEqual([{ type: "stop" }]);
      children[1]!.emit("exit", 1);
      await settle();
      expect(asked).toEqual([4100]);
      expect(downs()).toBe(2);
      // No wait is set: "Try again" starts it once more at once, and the other button not at all.
      expect(pending()).toEqual([]);
      expect(children).toHaveLength(again ? 3 : 2);
      await move(RETRY_MAX_MS * 2);
      expect(children).toHaveLength(again ? 3 : 2);
    }
  });

  it("fails its start as held, by its code, when the engine holds its record closed, and stops its process", async () => {
    for (const why of ["failing", "no-copy"] as const) {
      const { engine, children, channels } = supervised();
      channels[0]!.port2.postMessage({ type: "failed", code: "HELD", why });
      await expect(engine.ready).rejects.toEqual(new EngineHeldError(why));
      await expect(engine.ready).rejects.toMatchObject({ code: "HELD", why });
      expect(channels[0]!.port1.sent).toEqual([{ type: "stop" }]);
      children[0]!.emit("exit", 1);
      expect(children).toHaveLength(1);
    }
  });

  it("asks, and never goes on starting by itself, when a restart finds the engine held", async () => {
    for (const again of [false, true]) {
      const asked: string[] = [];
      const { children, channels, move, pending } = supervised(undefined, (held) => {
        asked.push(held.why);
        return again;
      });
      children[0]!.listening(4100);
      children[0]!.emit("exit", 1);
      await settle();
      await move(RETRY_FIRST_MS);
      expect(children).toHaveLength(2);
      channels[1]!.port2.postMessage({ type: "failed", code: "HELD", why: "failing" });
      await settle();
      children[1]!.emit("exit", 1);
      await settle();
      expect(asked).toEqual(["failing"]);
      // No wait is set: the app never says it is reconnecting to an engine that stopped trying.
      expect(pending()).toEqual([]);
      expect(children).toHaveLength(again ? 3 : 2);
      await move(RETRY_MAX_MS * 2);
      expect(children).toHaveLength(again ? 3 : 2);
    }
  });

  const FULL_HELD = {
    ...{ type: "failed", code: "HELD", why: "blocked", failures: 0 },
    ...{ reason: "The disk is full.", record: true, diskFull: true },
  };

  /**
   * An engine that listened, ended by itself, and found the disk full when it started again.
   * `running` is how many of its processes have not ended, at most one ever; `full` has the
   * latest find the disk full, and `end` ends it.
   */
  async function heldByFullDisk() {
    const asked = vi.fn(() => true);
    const made = supervised(undefined, asked);
    const { children, channels, move } = made;
    const ended = new Set<FakeChild>();
    const running = () => children.filter((child) => !ended.has(child)).length;
    const end = async () => {
      const child = children.at(-1)!;
      ended.add(child);
      child.emit("exit", 1);
      await settle();
    };
    const full = async () => {
      channels.at(-1)!.port2.postMessage(FULL_HELD);
      await settle();
    };
    children[0]!.listening(4100);
    await made.engine.ready;
    await end();
    await move(RETRY_FIRST_MS);
    await full();
    await end();
    expect(made.fulls).toEqual([false, true]);
    expect(children).toHaveLength(2);
    return { ...made, asked, running, end, full };
  }

  it("#8836: looks again by itself every five minutes while the disk is full, asks nobody, and is back at the first look with room", async () => {
    const { engine, children, listened, fulls, pending, move, asked, running, end, full } =
      await heldByFullDisk();
    for (let look = 1; look <= 4; look += 1) {
      expect(pending()).toEqual([FULL_LOOK_MS]);
      await move(FULL_LOOK_MS - 1);
      expect(running()).toBe(0);
      await move(1);
      expect(children).toHaveLength(2 + look);
      expect(running()).toBe(1);
      if (look === 4) break;
      await full();
      await end();
      expect(fulls).toEqual([false, true, ...Array<boolean>(look).fill(true)]);
    }
    children.at(-1)!.listening(4100);
    await settle();
    expect(engine.running()).toMatchObject({ port: 4100 });
    expect(listened).toHaveLength(2);
    expect(asked).not.toHaveBeenCalled();
    // It runs: nothing looks again beside it.
    expect(pending()).toEqual([]);
    await move(FULL_LOOK_MS * 3);
    expect(children).toHaveLength(6);
    expect(running()).toBe(1);
  });

  it("#8836: Try again never starts a second engine beside one: not while it waits, in a look, or once it runs", async () => {
    const { engine, children, pending, move, running, end, full } = await heldByFullDisk();
    const press = () => {
      for (let time = 0; time < 3; time += 1) engine.startNow();
      return running();
    };
    // While it waits: one start, in place of the look that was due.
    expect(press()).toBe(1);
    expect(children).toHaveLength(3);
    expect(pending()).toEqual([]);
    await move(FULL_LOOK_MS);
    expect(children).toHaveLength(3);
    // That start has found the disk full, and has not ended yet.
    await full();
    expect(press()).toBe(1);
    await end();
    expect(running()).toBe(0);
    // A whole wait again, and then a look of its own, pressed in the middle of.
    expect(pending()).toEqual([FULL_LOOK_MS]);
    await move(FULL_LOOK_MS);
    expect(press()).toBe(1);
    expect(children).toHaveLength(4);
    children.at(-1)!.listening(4100);
    await settle();
    // It runs.
    expect(press()).toBe(1);
    await move(FULL_LOOK_MS * 2);
    expect(children).toHaveLength(4);
  });

  it("#8836: stops looking for good once the person quits: while it waits, and at each point of a look", async () => {
    for (const at of ["waiting", "begun", "found full", "ended"] as const) {
      const { engine, children, channels, pending, move, end, full } = await heldByFullDisk();
      if (at !== "waiting") await move(FULL_LOOK_MS);
      if (at === "found full" || at === "ended") await full();
      if (at === "ended") {
        // It has ended, and nobody has heard so yet.
        children.at(-1)!.emit("exit", 1);
      }
      const starts = children.length;
      const stopped = engine.stop();
      engine.startNow();
      if (at === "begun") {
        // Asked to stop, it goes on for a moment: neither what it finds nor that it is up counts.
        expect(channels.at(-1)!.port1.sent).toEqual([{ type: "stop" }]);
        await full();
      }
      if (at === "begun" || at === "found full") await end();
      await stopped;
      engine.startNow();
      await move(FULL_LOOK_MS * 3);
      expect(children, at).toHaveLength(starts);
      expect(pending(), at).toEqual([]);
      expect(engine.running(), at).toBeNull();
    }
  });

  it("#8836: a look that ends for another reason goes on as that reason does", async () => {
    // Held for something else: the person is asked, and nothing looks again.
    const other = await heldByFullDisk();
    other.asked.mockReturnValue(false);
    await other.move(FULL_LOOK_MS);
    other.channels
      .at(-1)!
      .port2.postMessage({ ...FULL_HELD, reason: "Gone.", diskFull: undefined });
    await settle();
    await other.end();
    expect(other.asked).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ why: "blocked", reason: "Gone." }),
    );
    expect(other.fulls.at(-1)).toBe(false);
    expect(other.pending()).toEqual([]);
    // Ended with no word: started again after the usual wait.
    const silent = await heldByFullDisk();
    await silent.move(FULL_LOOK_MS);
    await silent.end();
    expect(silent.fulls.at(-1)).toBe(false);
    expect(silent.pending()).toEqual([RETRY_FIRST_MS * 2]);
  });

  it("#8836: the first start on a full disk is not looked at again: it fails, for the box to say", async () => {
    const { engine, children, channels, pending, move } = supervised();
    channels[0]!.port2.postMessage(FULL_HELD);
    await expect(engine.ready).rejects.toMatchObject({
      held: { why: "blocked", reason: "The disk is full.", record: true },
    });
    children[0]!.emit("exit", 1);
    await settle();
    expect(pending()).toEqual([]);
    await move(FULL_LOOK_MS * 2);
    expect(children).toHaveLength(1);
  });

  it("says a stored file a sweep left in the app's log, in its own words, before and after the engine listens", async () => {
    const said = consoleLines();
    const written = stderrWrites();
    const listening = process.stderr.listenerCount("error");
    const { engine, channels } = supervised();
    const { port1, port2 } = channels[0]!;
    // Anything more than the type, and anything else, is no such message: nothing of it is said.
    for (const data of [
      { type: "file-not-removed", path: "C:\\home of 7f3a canary\\files\\0a" },
      { type: "file-not-removed", line: "7f3a canary" },
      FILE_NOT_REMOVED_LINE,
      "[engine] 7f3a canary",
      { type: "log", line: FILE_NOT_REMOVED_LINE },
      ["file-not-removed"],
      null,
    ])
      port2.postMessage(data);
    await settle();
    expect(written).toEqual([]);
    // Before the engine listens and after, one line each.
    port2.postMessage({ type: "file-not-removed" });
    await settle();
    expect(written).toEqual([`[engine] ${FILE_NOT_REMOVED_LINE}\n`]);
    // #8386: a schema that is no whole number makes it no word of an engine's.
    port2.postMessage({ type: "ready", port: 4100, engineId: "engine-1", schema: "134" });
    await settle();
    expect(engine.running()).toBeNull();
    port2.postMessage({ type: "ready", port: 4100, engineId: "engine-1", schema: 134 });
    await expect(engine.ready).resolves.toMatchObject({
      port: 4100,
      engineId: "engine-1",
      schema: 134,
    });
    port2.postMessage({ type: "file-not-removed" });
    await settle();
    expect(written).toEqual([
      `[engine] ${FILE_NOT_REMOVED_LINE}\n`,
      `[engine] ${FILE_NOT_REMOVED_LINE}\n`,
    ]);
    // Nothing through the console, and no listener left on standard error once its writes ended.
    expect(said).toEqual([]);
    expect(process.stderr.listenerCount("error")).toBe(listening);
    // Nothing is answered, and the engine runs on as it was.
    expect(port1.sent).toEqual([]);
    expect(engine.running()).toMatchObject({ port: 4100 });
  });

  it("#3860: the stored file's line is the engine's own, in an entry with nothing else in it", async () => {
    const line =
      "A file no task needs any more could not be removed; the engine tries again later.";
    expect({ ...(await import("@clawtrate/engine/file-not-removed")) }).toEqual({
      FILE_NOT_REMOVED_LINE: line,
    });
    expect(FILE_NOT_REMOVED_LINE).toBe(line);
  });

  it("goes on in a process of its own once the reader of its standard error has closed, however many sweeps say it", async () => {
    // The main process's side alone, in a Node process of its own: the test plays the engine's
    // process, saying on standard input what the engine says on its port. Each word is taken on a
    // turn of its own, and answered on standard output a few turns later.
    const source = [
      'import { EventEmitter } from "node:events";',
      "const { startEngineProcess } = await import(process.env.CLAWTRATE_PROCESS_SOURCE);",
      "const port1 = Object.assign(new EventEmitter(), { postMessage() {}, start() {}, close() {} });",
      "const forked = Object.assign(new EventEmitter(), { postMessage() {}, kill: () => true });",
      "startEngineProcess({",
      '  home: "/data/engine",',
      '  agents: "scripted",',
      "  fork: () => forked,",
      "  channel: () => ({ port1, port2: {} }),",
      "  listening: (engine) => process.stdout.write(`listening on ${engine.port}\\n`),",
      "  down: () => {},",
      "});",
      'process.stdin.setEncoding("utf8").on("data", (text) => {',
      '  for (const word of text.split("\\n").filter(Boolean)) {',
      '    const ready = { type: "ready", port: 4100, engineId: "engine-1" };',
      '    port1.emit("message", { data: word === "ready" ? ready : { type: "file-not-removed" } });',
      "    setTimeout(() => process.stdout.write(`took ${word}\\n`), 50);",
      "  }",
      "});",
      'process.stdin.on("end", () => process.exit(0));',
    ].join("\n");
    const child = spawn(process.execPath, ["--input-type=module", "-e", source], {
      cwd: fileURLToPath(new URL("..", import.meta.url)),
      env: {
        ...process.env,
        CLAWTRATE_PROCESS_SOURCE: new URL("../src/engine/process.ts", import.meta.url).href,
      },
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    const said = { out: "", err: "" };
    child.stdout.on("data", (data: Buffer) => (said.out += String(data)));
    child.stderr.on("data", (data: Buffer) => (said.err += String(data)));
    const ended = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) =>
      child.once("close", (code, signal) => resolve({ code, signal })),
    );
    onTestFinished(async () => {
      if (child.exitCode === null && child.signalCode === null) child.kill();
      await ended;
    });
    /** Says `word` as the engine and waits for its answer, failing with how the process ended. */
    const says = (word: string): Promise<unknown> =>
      Promise.race([
        (async () => {
          child.stdin.write(`${word}\n`);
          while (!said.out.includes(`took ${word}\n`))
            await new Promise((resolve) => setTimeout(resolve, 5));
        })(),
        ended.then(({ code, signal }) => {
          throw new Error(`The main process ended (${code ?? signal}) at ${word}: ${said.err}`);
        }),
      ]);

    // A sweep before the engine listens: its one line, and nothing else.
    await says("first");
    expect(said.err).toBe(`[engine] ${FILE_NOT_REMOVED_LINE}\n`);
    // Then the reader closes, and each line written there after fails in the system's own pipe.
    const closed = new Promise((resolve) => child.stderr.once("close", resolve));
    child.stderr.destroy();
    await closed;
    // It still takes the engine's ready, and each later sweep's line, each on a turn of its own.
    await says("ready");
    expect(said.out).toContain("listening on 4100\n");
    for (const word of ["second", "third", "fourth"]) await says(word);
    child.stdin.end();
    expect(await ended).toEqual({ code: 0, signal: null });
  }, 60_000);
});

/** Each line said on the console until the test ends, with the method that said it. */
function consoleLines(): string[] {
  const said: string[] = [];
  for (const method of ["error", "warn", "log", "info", "debug"] as const) {
    const spy = vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      said.push(`${method}: ${args.map(String).join(" ")}`);
    });
    onTestFinished(() => spy.mockRestore());
  }
  return said;
}

/**
 * What the process writes to its standard error until the test ends, kept in place of written; each
 * write's callback is called after, as a written one's is.
 */
function stderrWrites(): string[] {
  const written: string[] = [];
  const spy = vi.spyOn(process.stderr, "write").mockImplementation(((
    chunk: unknown,
    ...rest: unknown[]
  ) => {
    written.push(String(chunk));
    const done = rest.find((each) => typeof each === "function") as (() => void) | undefined;
    if (done !== undefined) process.nextTick(done);
    return true;
  }) as typeof process.stderr.write);
  onTestFinished(() => spy.mockRestore());
  return written;
}

/** The app's log of a failed start, kept out of the test's output for this test. */
function quietErrors() {
  const spy = vi.spyOn(console, "error").mockImplementation(() => {});
  onTestFinished(() => spy.mockRestore());
}

/** Electron's dialog, answering each port-taken message with the next of `answers`. */
function fakeDialog(answers: number[]) {
  const boxes: Parameters<StartFailureDialog["showMessageBoxSync"]>[0][] = [];
  const errors: [string, string][] = [];
  const dialog: StartFailureDialog = {
    showErrorBox: (title, content) => void errors.push([title, content]),
    showMessageBoxSync: (options) => {
      boxes.push(options);
      return answers.shift()!;
    },
  };
  return { dialog, boxes, errors };
}

const takenWords = (port: number) => ({
  type: "error",
  title: "Clawtrate couldn't start",
  message: "Clawtrate couldn't start",
  detail: `Another program is using port ${port}, which your phone and other apps connect through. Close it, then try again.`,
  buttons: ["Try again", quitWord(process.platform)],
  defaultId: 0,
  cancelId: 1,
});

describe("what the app says when its engine can't start", () => {
  it("says the taken port with one button, starts again on Try again, and says it again while it is taken", async () => {
    quietErrors();
    const { dialog, boxes, errors } = fakeDialog([0, 0]);
    const start = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(new EnginePortTakenError(4100))
      .mockRejectedValueOnce(new EnginePortTakenError(4100))
      .mockResolvedValueOnce("runtime");
    expect(await startSayingWhy(start, dialog, () => false, vi.fn())).toBe("runtime");
    expect(start).toHaveBeenCalledTimes(3);
    expect(boxes).toEqual([takenWords(4100), takenWords(4100)]);
    expect(errors).toEqual([]);
  });

  it("names its other button as the menu does on each system, and Esc and a close box press it", () => {
    for (const [platform, word] of [
      ["win32", "Exit"],
      ["darwin", "Quit"],
      ["linux", "Quit"],
    ] as const) {
      expect(quitWord(platform)).toBe(word);
      // 1 is what Electron answers for the cancel button, so for Esc and a close box too.
      const { dialog, boxes } = fakeDialog([1, 0]);
      expect(tryAgainOnTakenPort(dialog, 4100, platform)).toBe(false);
      expect(tryAgainOnTakenPort(dialog, 4100, platform)).toBe(true);
      expect(boxes[0]).toMatchObject({ buttons: ["Try again", word], defaultId: 0, cancelId: 1 });
    }
  });

  it("#7167: an older copy offers the latest version or Quit without trying to open the chats again", async () => {
    quietErrors();
    for (const button of [0, 1]) {
      const { dialog, boxes, errors } = fakeDialog([button, 1]);
      const open = vi.fn(async (_url: string) => {});
      const { engine, channels, children } = supervised();
      const start = vi.fn(() => engine.ready);
      const result = startSayingWhy(start, dialog, () => false, vi.fn(), open);
      channels[0]!.port2.postMessage({ type: "failed", code: "HELD", why: "too-new" });
      await settle();
      children[0]!.emit("exit", 1);
      expect(await result).toBeNull();
      expect(start).toHaveBeenCalledOnce();
      expect(boxes).toMatchObject([
        {
          detail:
            "These chats need a newer Clawtrate. Open the newer copy or install the latest version.",
          buttons: ["Get latest version", quitWord(process.platform)],
          cancelId: 1,
        },
      ]);
      expect(errors).toEqual([]);
      expect(open.mock.calls).toEqual(button === 0 ? [["https://clawtrate.dev/download/"]] : []);
      expect(channels[0]!.port1.sent).toEqual([{ type: "stop" }]);
    }
  });

  it("#7167: after a restart the older copy gives the download address if it can't open the browser", async () => {
    const { dialog, boxes, errors } = fakeDialog([0]);
    const open = vi.fn(async () => {
      throw new Error("browser failed");
    });
    const { children, channels, move, pending } = supervised(undefined, (held) =>
      tryAgainWhenHeld(dialog, held, "win32", open),
    );
    children[0]!.listening(4100);
    children[0]!.emit("exit", 1);
    await settle();
    await move(RETRY_FIRST_MS);
    channels[1]!.port2.postMessage({ type: "failed", code: "HELD", why: "too-new" });
    await settle();
    children[1]!.emit("exit", 1);
    await settle();
    expect(boxes[0]?.buttons).toEqual(["Get latest version", "Exit"]);
    expect(errors[0]?.[1]).toContain("https://clawtrate.dev/download/");
    expect(pending()).toEqual([]);
    expect(children).toHaveLength(2);
  });

  it("says the engine is held, with Try again, which starts it again, for each reason", async () => {
    quietErrors();
    const reason =
      "Port 4790 is in use by another program; the engine keeps its port for its devices.";
    const helds = [
      new EngineHeldError("failing", { failures: 3, reason }),
      new EngineHeldError("failing", { failures: 3 }),
      new EngineHeldError("no-copy", {
        reason: "ENOSPC",
        needed: 200 * 1024 * 1024,
        free: 1024 * 1024,
      }),
      new EngineHeldError("no-copy", {
        reason: "Clawtrate isn't allowed to open or change a file.",
      }),
      new EngineHeldError("blocked", { reason: "Another program is using engine-start.json." }),
      new EngineHeldError("no-copy", { reason: "The copy couldn't be written." }),
      new EngineHeldError("blocked", { reason: "The disk is full." }),
    ];
    const words = [
      "Clawtrate's engine failed to start 3 times after this update, so it put its records back and stopped trying. The last failure: Port 4790 is in use by another program; the engine keeps its port for its devices. Fix that and try again, or reinstall the version of Clawtrate you had before.",
      "Clawtrate's engine failed to start 3 times after this update, so it put its records back and stopped trying. Try again, or reinstall the version of Clawtrate you had before.",
      `Clawtrate needs 200 MB free to keep a copy of its records before this update changes them, and ${process.platform === "darwin" ? "this Mac" : "this computer"} has 1 MB, so the update wasn't installed. Free some space, then try again.`,
      "Clawtrate couldn't keep a copy of its records before this update changes them, so the update wasn't installed. Clawtrate isn't allowed to open or change a file. Try again, or reinstall the version of Clawtrate you had before.",
      `Clawtrate can't go on with this update yet. Another program is using engine-start.json. Your chats are safe. Fix that, then try again. If it goes on, restart ${process.platform === "darwin" ? "this Mac" : "this computer"}.`,
      "Clawtrate couldn't keep a copy of its records before this update changes them, so the update wasn't installed. The copy couldn't be written. Try again, or reinstall the version of Clawtrate you had before.",
      `Clawtrate can't go on with this update yet. The disk is full. Your chats are safe. Fix that, then try again. If it goes on, restart ${process.platform === "darwin" ? "this Mac" : "this computer"}.`,
    ];
    for (const [at, held] of helds.entries()) {
      expect(heldDetail(held.held)).toBe(words[at]);
      const { dialog, boxes, errors } = fakeDialog([0]);
      const start = vi
        .fn<() => Promise<string>>()
        .mockRejectedValueOnce(held)
        .mockResolvedValueOnce("runtime");
      expect(await startSayingWhy(start, dialog, () => false, vi.fn())).toBe("runtime");
      expect(start).toHaveBeenCalledTimes(2);
      expect(boxes).toEqual([
        {
          type: "error",
          title: "Clawtrate couldn't start",
          message: "Clawtrate couldn't start",
          detail: words[at],
          buttons: ["Try again", quitWord(process.platform)],
          defaultId: 0,
          cancelId: 1,
        },
      ]);
      expect(errors).toEqual([]);
      // Its other button leaves.
      const leaving = fakeDialog([1]);
      expect(await tryAgainWhenHeld(leaving.dialog, held.held)).toBe(false);
    }
  });

  it("#5641: calls the computer a Mac only on a Mac when there is too little space for the copy", async () => {
    const held = { why: "no-copy", needed: 200 * 1024 * 1024, free: 1024 * 1024 } as const;
    for (const [platform, here] of [
      ["win32", "this computer"],
      ["darwin", "this Mac"],
      ["linux", "this computer"],
    ] as const) {
      const { dialog, boxes } = fakeDialog([1]);
      await tryAgainWhenHeld(dialog, held, platform);
      expect(boxes[0]).toMatchObject({
        detail: `Clawtrate needs 200 MB free to keep a copy of its records before this update changes them, and ${here} has 1 MB, so the update wasn't installed. Free some space, then try again.`,
      });
    }
  });

  it("carries the engine's fields on a held start, never its words, and asks with them on a restart", async () => {
    const { engine, channels } = supervised();
    const sent = {
      type: "failed",
      code: "HELD",
      why: "failing",
      failures: 3,
      reason: "Port 4790 is in use.",
    };
    channels[0]!.port2.postMessage(sent);
    await expect(engine.ready).rejects.toMatchObject({
      held: { why: "failing", failures: 3, reason: "Port 4790 is in use." },
    });
  });

  it("#5640: says the records can't be put back when their copy is gone, and never to go back to the version before", async () => {
    const { engine, channels } = supervised();
    const sent = { why: "failing", failures: 3, reason: "Port 4790 is in use.", copyGone: true };
    channels[0]!.port2.postMessage({ type: "failed", code: "HELD", ...sent });
    const held = await engine.ready.catch((error: unknown) => error as EngineHeldError);
    expect(held).toMatchObject({ code: "HELD", held: sent });
    const gone =
      "Clawtrate's engine failed to start 3 times after this update and stopped trying. It couldn't put its records back as they were, because the copy it made first is gone or can't be used. The records are still here, changed for this version, so the version you had before can't open them.";
    const after = "If that doesn't help, install a newer version of Clawtrate once there is one.";
    expect(heldDetail((held as EngineHeldError).held)).toBe(
      `${gone} The last failure: Port 4790 is in use. Fix that and try again. ${after}`,
    );
    expect(heldDetail({ why: "failing", failures: 3, copyGone: true })).toBe(
      `${gone} Try again. ${after}`,
    );
    // Both, on a disk that was full: never that the chats are safe.
    const reason = "Not enough space to update your chats";
    expect(heldDetail({ why: "failing", failures: 3, reason, copyGone: true })).toBe(
      `${gone} The last failure: Not enough space to update your chats. Fix that and try again. ${after}`,
    );
  });

  it("#5907: says there is not enough space to update the chats, with Try again", async () => {
    quietErrors();
    const { engine, channels } = supervised();
    channels[0]!.port2.postMessage({ type: "failed", code: "HELD", why: "no-space" });
    const full = await engine.ready.catch((error: unknown) => error as EngineHeldError);
    expect(full).toMatchObject({ code: "HELD", held: { why: "no-space" } });
    const { dialog, boxes, errors } = fakeDialog([0]);
    const start = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(full)
      .mockResolvedValueOnce("runtime");
    expect(await startSayingWhy(start, dialog, () => false, vi.fn())).toBe("runtime");
    expect(boxes).toMatchObject([
      {
        message: "Clawtrate couldn't start",
        detail:
          "Not enough space to update your chats. Free up some space, then try again. Your chats are safe.",
        buttons: ["Try again", quitWord(process.platform)],
      },
    ]);
    expect(errors).toEqual([]);
  });

  it("#8820: says another program has the record, not that an update waits, with Try again", async () => {
    quietErrors();
    const { engine, channels } = supervised();
    const said = {
      why: "blocked",
      reason: "Another program is using record.sqlite.",
      record: true,
    };
    channels[0]!.port2.postMessage({ type: "failed", code: "HELD", ...said });
    const held = await engine.ready.catch((error: unknown) => error as EngineHeldError);
    expect(held).toMatchObject({ code: "HELD", held: said });
    const { dialog, boxes, errors } = fakeDialog([0]);
    const start = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(held)
      .mockResolvedValueOnce("runtime");
    expect(await startSayingWhy(start, dialog, () => false, vi.fn())).toBe("runtime");
    const here = process.platform === "darwin" ? "this Mac" : "this computer";
    expect(boxes).toMatchObject([
      {
        message: "Clawtrate couldn't start",
        detail: `Clawtrate can't open your chats yet. Another program is using record.sqlite. Your chats are safe. Fix that, then try again. If it goes on, restart ${here}.`,
        buttons: ["Try again", quitWord(process.platform)],
      },
    ]);
    expect(errors).toEqual([]);
  });

  it("leaves on its other button, Esc or a close box", async () => {
    quietErrors();
    const { dialog, boxes } = fakeDialog([1]);
    const start = vi.fn(() => Promise.reject(new EnginePortTakenError(4100)));
    expect(await startSayingWhy(start, dialog, () => false, vi.fn())).toBeNull();
    expect(start).toHaveBeenCalledTimes(1);
    expect(boxes).toHaveLength(1);
  });

  it("#9571: says why the engine couldn't open its files at the app's start, with Try again", async () => {
    quietErrors();
    const { engine, channels } = supervised();
    const reason = "Clawtrate isn't allowed to open or change its folder.";
    channels[0]!.port2.postMessage({ type: "failed", code: "ERROR", message: "EACCES", reason });
    const held = await engine.ready.catch((error: unknown) => error as EngineHeldError);
    const { dialog, boxes } = fakeDialog([0]);
    const start = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(held)
      .mockResolvedValueOnce("runtime");
    expect(await startSayingWhy(start, dialog, () => false, vi.fn())).toBe("runtime");
    const here = process.platform === "darwin" ? "this Mac" : "this computer";
    expect(boxes).toMatchObject([
      {
        detail: `Clawtrate can't open your chats yet. ${reason} Your chats are safe. Fix that, then try again. If it goes on, restart ${here}.`,
        buttons: ["Try again", quitWord(process.platform)],
      },
    ]);
  });

  it.each([
    [{ reason: "Another Clawtrate is still using them." }, "The engine is staying closed."],
    [{ damaged: true }, "A file of the engine's record is damaged."],
  ])(
    "#9571: the app's log gives the engine's own reason, then a line that makes sense by itself (%j)",
    async (known, line) => {
      const log = vi.spyOn(console, "error").mockImplementation(() => {});
      onTestFinished(() => log.mockRestore());
      const { engine, channels } = supervised();
      const message = "The engine's own reason.";
      channels[0]!.port2.postMessage({ type: "failed", code: "ERROR", message, ...known });
      // The last button: Quit.
      const { dialog } = fakeDialog([1]);
      expect(
        await startSayingWhy(
          () => engine.ready,
          dialog,
          () => false,
          vi.fn(),
        ),
      ).toBeNull();
      expect(log.mock.calls).toEqual([[`[engine] ${message}`], [`[engine] ${line}`]]);
    },
  );

  it("#9571: a restart that can't open its files is tried again by itself, as before", async () => {
    quietErrors();
    const { children, channels, move, pending } = supervised();
    children[0]!.listening(4100);
    children[0]!.emit("exit", 1);
    await settle();
    await move(RETRY_FIRST_MS);
    channels[1]!.port2.postMessage({
      ...{ type: "failed", code: "ERROR", message: "EACCES", reason: "Not allowed." },
    });
    await settle();
    children[1]!.emit("exit", 1);
    await settle();
    expect(pending()).toHaveLength(1);
  });

  it("#9571: says that the chats' file is damaged, and Get help opens the docs and leaves the box", async () => {
    quietErrors();
    const { engine, channels } = supervised();
    channels[0]!.port2.postMessage({
      ...{ type: "failed", code: "ERROR", message: "malformed", damaged: true },
    });
    const damaged = await engine.ready.catch((error: unknown) => error);
    const { dialog, boxes, errors } = fakeDialog([0, 1]);
    const open = vi.fn(async () => {});
    const start = () => Promise.reject(damaged);
    const reopen = vi.fn();
    expect(await startSayingWhy(start, dialog, () => false, reopen, open)).toBeNull();
    const box = {
      detail:
        "A file with your chats is damaged, so Clawtrate can't open them. It hasn't deleted anything. Get help says how to report this.",
      buttons: ["Get help", quitWord(process.platform)],
      cancelId: 1,
    };
    expect(boxes).toMatchObject([box, box]);
    expect(open.mock.calls).toEqual([["https://clawtrate.dev/docs/#troubleshooting"]]);
    expect(reopen).not.toHaveBeenCalled();
    expect(errors).toEqual([]);
  });

  it("#9571: says that it couldn't find out why, with Reopen and Get help, and gives the docs' address when no browser opens", async () => {
    quietErrors();
    const { dialog, boxes, errors } = fakeDialog([1, 0]);
    const reopen = vi.fn();
    const open = () => Promise.reject(new Error("no browser"));
    const start = () => Promise.reject(new Error("stopped"));
    expect(await startSayingWhy(start, dialog, () => false, reopen, open)).toBeNull();
    const here = process.platform === "darwin" ? "this Mac" : "this computer";
    expect(boxes).toHaveLength(2);
    expect(boxes[0]).toMatchObject({
      message: "Clawtrate couldn't start",
      detail: `Clawtrate couldn't find out why. Reopen it. If this comes up again, restart ${here} or choose Get help.`,
      buttons: ["Reopen Clawtrate", "Get help", quitWord(process.platform)],
    });
    expect(errors).toEqual([
      ["Clawtrate couldn't start", "Find help at https://clawtrate.dev/docs/#troubleshooting"],
    ]);
    expect(reopen).toHaveBeenCalledTimes(1);
  });

  it.each([0, 2])(
    "#8630: only Reopen schedules one fresh launch after an unexpected startup failure (button %i)",
    async (choice) => {
      quietErrors();
      const { dialog, boxes, errors } = fakeDialog([choice]);
      const start = vi.fn(() => Promise.reject(new Error("stopped")));
      const reopen = vi.fn();
      expect(await startSayingWhy(start, dialog, () => false, reopen)).toBeNull();
      expect(start).toHaveBeenCalledTimes(1);
      expect(boxes).toHaveLength(1);
      expect(boxes[0]).toMatchObject({
        buttons: ["Reopen Clawtrate", "Get help", quitWord(process.platform)],
        defaultId: 0,
        cancelId: 2,
      });
      expect(errors).toEqual([]);
      expect(reopen).toHaveBeenCalledTimes(choice === 0 ? 1 : 0);
    },
  );

  it("#8630: a quit while the startup dialog is open cancels Reopen", async () => {
    quietErrors();
    const { dialog, boxes } = fakeDialog([0]);
    const reopen = vi.fn();
    await startSayingWhy(
      () => Promise.reject(new Error("stopped")),
      dialog,
      () => boxes.length > 0,
      reopen,
    );
    expect(boxes).toHaveLength(1);
    expect(reopen).not.toHaveBeenCalled();
  });

  it("reports a failed relaunch and says nothing once the app is leaving", async () => {
    quietErrors();
    for (const failure of [new Error("The engine stopped before it listened."), { code: "X" }]) {
      const { dialog, boxes, errors } = fakeDialog([0]);
      expect(
        await startSayingWhy(
          () => Promise.reject(failure),
          dialog,
          () => false,
          () => {
            throw new Error("relaunch failed");
          },
        ),
      ).toBeNull();
      expect(errors).toEqual([["Clawtrate couldn't start", "Clawtrate couldn't reopen."]]);
      expect(boxes).toHaveLength(1);
    }
    for (const failure of [new Error("stopped"), new EnginePortTakenError(4100)]) {
      const { dialog, boxes, errors } = fakeDialog([]);
      expect(
        await startSayingWhy(
          () => Promise.reject(failure),
          dialog,
          () => true,
          vi.fn(),
        ),
      ).toBeNull();
      expect([...boxes, ...errors]).toEqual([]);
    }
  });
});

// The desktop's whole path behind the fakes: the main process's side, the engine's process run in
// this one on the port it is handed, and the runtime's client.
function inProcessEngine(
  home: string,
  firstPort?: number,
  agent = new ScriptedAgent({ turns: [] }),
  machine: FromThisComputer = {},
) {
  /** Each start's end of the channel, which closes as a process's does when it ends. */
  const ports: FakePort[] = [];
  /** What each start was sent, its secret with it. */
  const starts: EngineStart[] = [];
  const fork = () => {
    const parent = new EventEmitter();
    const child = Object.assign(new EventEmitter(), {
      postMessage(message: EngineStart, transfer: FakePort[]) {
        ports.push(transfer[0]!);
        starts.push(message);
        const data = message.port === undefined ? { ...message, port: firstPort } : message;
        parent.emit("message", { data, ports: transfer });
      },
      kill: () => true,
    });
    const agents = new Map([["codex", agent]]);
    void serveEngine(
      parent as unknown as ParentPort,
      () => agents,
      () => ({}),
      () => machine,
    ).then(
      () => child.emit("exit", 0),
      () => child.emit("exit", 1),
    );
    return child;
  };
  const channel = () => {
    const { port1, port2 } = fakeChannel();
    return { port1: port1 as EngineChannelPort, port2: port2 as FakePort & MainPort };
  };
  return { home, agents: "scripted" as const, fork, channel, ports, starts };
}

/** Listens on `port` as soon as it is free: a program of someone else's, waiting for it. */
async function squat(port: number) {
  for (;;) {
    const server = new WebSocketServer({ host: "127.0.0.1", port });
    const listening = await new Promise<boolean>((resolve) => {
      server.once("listening", () => resolve(true));
      server.once("error", () => resolve(false));
    });
    if (listening) {
      onTestFinished(() => new Promise<void>((resolve) => server.close(() => resolve())));
      const reached: string[] = [];
      server.on("connection", (socket) =>
        socket.on("message", (data) => reached.push(String(data))),
      );
      return { reached, connections: () => server.clients.size + reached.length };
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

/** Whether the engine on `port` lets in a client with `credential`. */
async function letsIn(port: number, credential: string): Promise<boolean> {
  const client = createEngineClient({ credential, open: (url) => new WebSocket(url) });
  onTestFinished(() => client.stop());
  await client.connect({ url: `ws://127.0.0.1:${port}/ws` });
  await new Promise<void>((resolve) => {
    const check = () => {
      if (!["connected", "error"].includes(client.state.connection.status)) return;
      stop();
      resolve();
    };
    const stop = client.store.subscribe(check);
    check();
  });
  return client.state.connection.status === "connected";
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
  it.each([false, true])(
    "#3348: a local view uses only the Stop capability sent at engine startup (%s)",
    async (enabled) => {
      const engine = inProcessEngine(join(tempDir("engine-process-"), "home"));
      const show = vi.fn<(actor: ComputerActivity | null) => void>();
      const preview = vi.fn(async () => ({ status: "frame" as const, jpeg: "example" }));
      const host = { perform: vi.fn(), close: vi.fn(), preview };
      const desktop = startDesktopEngine({
        ...engine,
        version: "0.2.0",
        computerHost: enabled ? windowlessComputer(() => host, show) : host,
      });
      onTestFinished(() => desktop.stop());
      const runtime = await desktop.started;
      expect(engine.starts[0]!.useComputer).toBe(true);
      expect(engine.starts[0]!.computerActivity).toBe(enabled || undefined);
      const { window, botId } = await newBot(runtime);
      const { key } = await window.apply({ type: "createTask", botId, text: "", label: null });
      const { gatewayId, target, hello } = runtime.client.state.connection;
      const read = () =>
        window.apply({ type: "viewMac", key, full: true, stamp: { gatewayId, target, hello } });
      await expect(read()).resolves.toMatchObject({ jpeg: "example", control: false });
      if (enabled) {
        const actor = show.mock.calls[0]![0]!;
        expect(actor.kind).toBe("watching");
        actor.stop();
        expect(host.close).toHaveBeenCalledOnce();
        expect(show).toHaveBeenLastCalledWith(null);
        await expect(read()).resolves.toMatchObject({ status: "failed", control: false });
        expect(preview).toHaveBeenCalledOnce();
      } else {
        await expect(read()).resolves.toMatchObject({ jpeg: "example" });
        expect(show).not.toHaveBeenCalled();
      }
    },
  );

  it("connects once the engine listens, takes a window's commands, and refuses its connect elsewhere", async () => {
    const engine = inProcessEngine(join(tempDir("engine-process-"), "home"));
    const desktop = startDesktopEngine({ ...engine, version: "0.2.0" });
    onTestFinished(() => desktop.stop());
    const runtime = await desktop.started;
    expect(runtime.client.state.connection.status).toBe("connected");
    expect(runtime.client.state.connection.bundledEngine).toBe(true);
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

  it.each([
    ["Clawtrate quits for it and starts again", "quit"],
    ["its installer fails", "let go"],
    ["the installer started and the app never quits", "stays open"],
    ["the engine itself starts again meanwhile", "engine restarts"],
  ] as const)(
    "#6079: a message sent while the runs are paused for an update goes to its bot exactly once when %s",
    async (_when, end) => {
      const said = [{ type: "say" as const, pieces: ["Hello."] }];
      const agent = new ScriptedAgent({ turns: [said, said] });
      const clock = manualClock();
      const engine = inProcessEngine(join(tempDir("engine-process-"), "home"), undefined, agent, {
        ...(end === "stays open" && { clock }),
      });
      const open = async () => {
        const desktop = startDesktopEngine({ ...engine, version: "0.2.0" });
        onTestFinished(() => desktop.stop());
        return { desktop, runtime: await desktop.started };
      };
      let { desktop, runtime } = await open();
      const made = await newBot(runtime);
      let { window } = made;
      const { botId } = made;
      const { key } = await window.apply({ type: "newTask", botId, label: null });
      await window.apply({ type: "openSession", key });
      // Each is answered after a round of the engine's work, in which a run could start.
      const rounds = async () => {
        for (let round = 0; round < 3; round += 1)
          await window.apply({ type: "newTask", botId, label: null });
      };
      await desktop.pauseRuns(true);
      const send = { type: "sendMessage", key, text: "Hello", mode: "auto" } as const;
      await window.apply({ ...send, attachmentIds: [] });
      await rounds();
      expect(agent.started).toEqual([]);

      if (end === "quit") {
        await desktop.stop();
        expect(agent.started).toEqual([]);
        ({ desktop, runtime } = await open());
        window = runtime.session({});
        onTestFinished(() => window.dispose());
      } else if (end === "let go") await desktop.pauseRuns(false);
      else if (end === "stays open") {
        clock.advance(RUNS_PAUSED_MS - 1);
        await rounds();
        expect(agent.started).toEqual([]);
        clock.advance(1);
      } else {
        engine.ports[0]!.emit("close");
        await until(runtime, (state) => state.connection.status === "reconnecting");
        await until(runtime, (state) => state.connection.status === "connected");
        expect(engine.starts).toHaveLength(2);
      }
      await until(
        runtime,
        (state) =>
          state.tasksByBot[botId]?.some((task) => task.key === key && task.status === "done") ===
          true,
      );
      await rounds();
      expect(agent.started.map((turn) => turn.text)).toEqual(["Hello"]);
    },
  );

  it("#8872: the engine confirms each of two pauses at once by its own id", async () => {
    const engine = inProcessEngine(join(tempDir("engine-process-"), "home"));
    const desktop = startDesktopEngine({ ...engine, version: "0.2.0" });
    onTestFinished(() => desktop.stop());
    await desktop.started;
    const both = [desktop.pauseRuns(true), desktop.pauseRuns(true, false, true)];
    expect(await Promise.all(both)).toEqual([true, true]);
  });

  it.each(["the update goes no further", "the engine itself starts again"])(
    "#8652: an answer while the installer is being started says to try again, and works once %s",
    async (end) => {
      const agent = new ScriptedAgent({
        turns: [
          [
            {
              type: "ask",
              id: "q",
              kind: "question",
              prompt: "Which day?",
              options: [
                { id: "mon", label: "Monday" },
                { id: "tue", label: "Tuesday" },
              ],
            },
          ],
        ],
      });
      const engine = inProcessEngine(join(tempDir("engine-process-"), "home"), undefined, agent);
      const desktop = startDesktopEngine({ ...engine, version: "0.2.0" });
      onTestFinished(() => desktop.stop());
      const runtime = await desktop.started;
      const { window, botId } = await newBot(runtime);
      const { key } = await window.apply({ type: "createTask", botId, text: "Hello", label: null });
      await window.apply({ type: "openSession", key });
      const card = () => runtime.client.state.transcripts[key]?.questions[0];
      await until(runtime, () => card() !== undefined);
      const questionId = card()!.id;
      const answers = { answer: [{ option: 0 }] };
      const answer = () => window.apply({ type: "answerQuestion", key, questionId, answers });
      await desktop.pauseRuns(true, false, true);
      await expect(answer()).rejects.toThrow("Clawtrate is updating. Try again in a moment.");
      expect(card()).toMatchObject({ id: questionId, status: "pending" });
      if (end === "the update goes no further") await desktop.pauseRuns(false);
      else {
        engine.ports[0]!.emit("close");
        await until(runtime, (state) => state.connection.status === "reconnecting");
        await until(runtime, (state) => state.connection.status === "connected");
      }
      await answer();
    },
  );

  it("a window's Try again brings the client back to the engine that listens", async () => {
    const engine = inProcessEngine(join(tempDir("engine-process-"), "home"));
    const desktop = startDesktopEngine({ ...engine, version: "0.2.0" });
    onTestFinished(() => desktop.stop());
    const runtime = await desktop.started;
    const window = runtime.session({});
    onTestFinished(() => window.dispose());
    // Let go, as when the engine didn't let the host back in: nothing dials by itself.
    (runtime.client as unknown as { disconnect(): void }).disconnect();
    expect(runtime.client.state.connection.status).toBe("disconnected");
    await window.apply({ type: "retry" });
    await until(runtime, (state) => state.connection.status === "connected");
    expect(engine.starts).toHaveLength(1);
    expect(runtime.client.state.connection.bundledEngine).toBe(true);
  });

  it("after the engine's process ends unasked, starts it again where it was and reconnects", async () => {
    // One the system gives to nobody: another test's server could take its port in between.
    const engine = inProcessEngine(join(tempDir("engine-process-"), "home"), await freePort());
    const desktop = startDesktopEngine({ ...engine, version: "0.2.0" });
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

  it("#8386: the schema the engine said stays known while it is down and starts again", async () => {
    const engine = inProcessEngine(join(tempDir("engine-process-"), "home"), await freePort());
    const desktop = startDesktopEngine({ ...engine, version: "0.2.0" });
    onTestFinished(() => desktop.stop());
    // None has said it yet.
    expect(desktop.schema!()).toBeUndefined();
    const runtime = await desktop.started;
    expect(desktop.schema!()).toBe(SCHEMA_VERSION);
    engine.ports[0]!.emit("close");
    await until(runtime, (state) => state.connection.status === "reconnecting");
    expect(desktop.schema!()).toBe(SCHEMA_VERSION);
    await until(runtime, (state) => state.connection.status === "connected");
    expect(desktop.schema!()).toBe(SCHEMA_VERSION);
  });

  it("after an unasked exit, dials nothing until the new start listens: not its old port, not its old secret", async () => {
    const engine = inProcessEngine(join(tempDir("engine-process-"), "home"));
    const desktop = startDesktopEngine({ ...engine, version: "0.2.0" });
    onTestFinished(() => desktop.stop());
    const runtime = await desktop.started;
    const oldPort = Number(new URL(runtime.client.state.connection.gatewayUrl!).port);
    const { botId } = await newBot(runtime);

    // The first process ends, and another program takes its port the moment it is free.
    engine.ports[0]!.emit("close");
    const squatter = await squat(oldPort);
    await until(runtime, (state) => state.connection.status === "reconnecting");
    // While it is down the client waits, and dials nothing by itself.
    expect(runtime.client.state.connection.retryAt).toBeNull();
    await until(runtime, (state) => state.connection.status === "connected");
    // Past when the client's own reconnect would have fired.
    await new Promise((resolve) => setTimeout(resolve, RETRY_FIRST_MS * 2));
    expect(squatter.connections()).toBe(0);
    expect(squatter.reached).toEqual([]);

    // Back on the new start's own port, as the engine it said it is, with what it held.
    expect(engine.starts).toHaveLength(2);
    const newPort = Number(new URL(runtime.client.state.connection.gatewayUrl!).port);
    expect(newPort).not.toBe(oldPort);
    expect(runtime.client.state.bots.map((bot) => bot.id)).toContain(botId);
    // Each start had a secret of its own; the first opens nothing on the second.
    const [first, second] = engine.starts.map(({ secret }) => secret);
    expect(first).not.toBe(second);
    expect(await letsIn(newPort, first!)).toBe(false);
    expect(await letsIn(newPort, second!)).toBe(true);
  });

  /** The desktop on an engine that ended by itself and finds the disk full when it starts again. */
  async function onFullDisk() {
    const engine = inProcessEngine(join(tempDir("engine-process-"), "home"));
    const { clock, move, pending } = handClock();
    const held = vi.fn(() => true);
    const desktop = startDesktopEngine({ ...engine, version: "0.2.0", held, clock });
    onTestFinished(() => desktop.stop());
    const runtime = await desktop.started;
    const { window, botId } = await newBot(runtime);
    const free = noRoomAt(FIRST_WRITE);
    engine.ports[0]!.emit("close");
    await until(runtime, (state) => state.connection.status === "reconnecting");
    await vi.waitFor(() => expect(pending()).toContain(RETRY_FIRST_MS));
    await move(RETRY_FIRST_MS);
    await until(runtime, (state) => state.connection.diskFull === true);
    expect(pending()).toContain(FULL_LOOK_MS);
    return { engine, desktop, runtime, window, botId, held, move, pending, free };
  }

  it("#8836: on a full disk the window says so without an error, a look moves nothing in it, and with room the bots are back and the line is gone", async () => {
    const { engine, runtime, window, botId, held, move, pending, free } = await onFullDisk();
    // No error: that would take the message box away, with the words in it.
    expect(runtime.client.state.connection).toMatchObject({ status: "reconnecting", error: null });
    expect(runtime.client.state.bots.map((bot) => bot.id)).toContain(botId);

    const said = new Set<ConnectionState>();
    onTestFinished(runtime.client.store.subscribe((state) => said.add(state.connection)));
    const { connection } = runtime.client.state;
    await move(FULL_LOOK_MS);
    expect(engine.starts).toHaveLength(3);
    await vi.waitFor(() => expect(pending()).toContain(FULL_LOOK_MS));
    said.add(runtime.client.state.connection);
    expect([...said].every((each) => each === connection)).toBe(true);

    // Try again shows that it tries, and then that the disk is still full.
    await window.apply({ type: "retry" });
    expect(runtime.client.state.connection).not.toHaveProperty("diskFull");
    await window.apply({ type: "retry" });
    expect(engine.starts).toHaveLength(4);
    await until(runtime, (state) => state.connection.diskFull === true);

    free();
    await move(FULL_LOOK_MS);
    await until(runtime, (state) => state.connection.status === "connected");
    expect(engine.starts).toHaveLength(5);
    expect(runtime.client.state.connection).not.toHaveProperty("diskFull");
    expect(runtime.client.state.connection.bundledEngine).toBe(true);
    // The chats go on.
    const { key } = await window.apply({ type: "newTask", botId, label: null });
    await until(runtime, (state) => !!state.tasksByBot[botId]?.some((task) => task.key === key));
    expect(held).not.toHaveBeenCalled();
  });

  it("#8836: a quit in the middle of a look ends it, and no engine starts after", async () => {
    const { engine, desktop, move, free } = await onFullDisk();
    // With room again, so that this look would have come up.
    free();
    await move(FULL_LOOK_MS);
    expect(engine.starts).toHaveLength(3);
    await desktop.stop();
    await move(FULL_LOOK_MS * 2);
    expect(engine.starts).toHaveLength(3);
    // Its home is let go of: another engine can have it.
    const next = startDesktopEngine({ ...inProcessEngine(engine.home), version: "0.2.0" });
    onTestFinished(() => next.stop());
    expect((await next.started).client.state.connection.status).toBe("connected");
  });

  it("says each sweep that leaves a stored file once in the app's log, naming nothing of it, until it goes", async () => {
    // A stored file no task holds, whose removal the system refuses in words naming its path, which
    // carries a mark.
    const where = join(tempDir("engine-process-"), "home of 7f3a canary");
    mkdirSync(join(where, "files"), { recursive: true });
    const bytes = "made-up refused\n";
    const refused = join(where, "files", createHash("sha256").update(bytes).digest("hex"));
    writeFileSync(refused, bytes);
    const refusal = refuseRemoving(refused);
    const said = consoleLines();
    const written = stderrWrites();
    const line = `[engine] ${FILE_NOT_REMOVED_LINE}\n`;

    // The start's sweep, before the engine listens.
    const engine = inProcessEngine(where);
    const desktop = startDesktopEngine({ ...engine, version: "0.2.0" });
    onTestFinished(() => desktop.stop());
    const runtime = await desktop.started;
    expect(written).toEqual([line]);
    // A task's deletion sweeps again once it listens.
    const { window, botId } = await newBot(runtime);
    const deleteTask = async () => {
      const { key } = await window.apply({ type: "newTask", botId, label: null });
      await until(runtime, (state) => !!state.tasksByBot[botId]?.some((task) => task.key === key));
      const { gatewayId, target } = runtime.client.state.connection;
      await window.apply({ type: "deleteTask", key, stamp: { gatewayId, target } });
    };
    await deleteTask();
    await vi.waitFor(() => expect(written).toEqual([line, line]));
    // Once the system lets it go, the next sweep removes it and says nothing.
    refusal.end();
    await deleteTask();
    await vi.waitFor(() => expect(existsSync(refused)).toBe(false));
    expect(written).toEqual([line, line]);
    expect(said).toEqual([]);
  });
});

/** Until `end`, the system refuses to remove `path`, in words that name it, as the system's do. */
function refuseRemoving(path: string): { end(): void } {
  const fs = createRequire(import.meta.url)("node:fs") as typeof NodeFs;
  const { rmSync, unlinkSync } = fs;
  let refusing = true;
  const refused =
    <T extends (at: NodeFs.PathLike, ...rest: never[]) => void>(name: string, real: T) =>
    (at: NodeFs.PathLike, ...rest: never[]): void => {
      if (!refusing || String(at) !== path) return real(at, ...rest);
      const words = `EPERM: operation not permitted, ${name} '${path}'`;
      throw Object.assign(new Error(words), { code: "EPERM", syscall: name, path });
    };
  fs.rmSync = refused("rm", rmSync) as typeof rmSync;
  fs.unlinkSync = refused("unlink", unlinkSync) as typeof unlinkSync;
  syncBuiltinESMExports();
  onTestFinished(() => {
    fs.rmSync = rmSync;
    fs.unlinkSync = unlinkSync;
    syncBuiltinESMExports();
  });
  return {
    end: () => {
      refusing = false;
    },
  };
}

/**
 * A home whose engine kept its port, as it does once a tunnel entry is on record, that port, and
 * another program of the test's on it.
 */
async function homeWithHeldPort() {
  for (let round = 1; ; round += 1) {
    const home = join(tempDir("engine-process-"), "home");
    mkdirSync(home, { recursive: true });
    const added = { httpsPort: 443, target: "http://127.0.0.1:1", confirmed: true, writtenAt: 0 };
    writeFileSync(join(home, "tunnel.json"), JSON.stringify({ added: [added] }));
    const kept = await startEngine({
      home,
      ownerSecret: randomBytes(32).toString("base64url"),
      agents: new Map(),
      env: {},
    });
    const { port } = kept;
    await kept.close();
    const holder = await listenOn(port);
    if (holder !== undefined) return { home, port, holder };
    // A test running beside this one took the port as the engine let it go, and won't free it
    // when told: start over on another port. Five in a row is the engine keeping them.
    if (round === 5)
      throw new Error(`Port ${port} stayed taken after its engine closed, five in a row.`);
  }
}

/** A server on `port`, or undefined when another program has it. */
function listenOn(port: number) {
  const server = createServer();
  return new Promise<Server | undefined>((resolve, reject) => {
    server.once("error", (error: NodeJS.ErrnoException) =>
      error.code === "EADDRINUSE" ? resolve(undefined) : reject(error),
    );
    server.listen(port, "127.0.0.1", () => resolve(server));
  });
}

describe("the desktop app on an engine whose kept port is taken", () => {
  it("says so, and on Try again starts again in the same home with a new secret", async () => {
    quietErrors();
    const { home, port, holder } = await homeWithHeldPort();
    let freed: Promise<void> | undefined;

    const engine = inProcessEngine(home);
    let desktop: ReturnType<typeof startDesktopEngine> | undefined;
    onTestFinished(() => desktop?.stop());
    const boxes: unknown[] = [];
    const dialog: StartFailureDialog = {
      showErrorBox: () => expect.unreachable(),
      showMessageBoxSync(options) {
        boxes.push(options);
        // Taken at the first start and the second; the other program has closed by the third.
        if (boxes.length === 2) freed = new Promise((resolve) => holder.close(() => resolve()));
        return 0;
      },
    };
    const runtime = await startSayingWhy(
      async () => {
        await freed;
        return (desktop = startDesktopEngine({ ...engine, version: "0.2.0" })).started;
      },
      dialog,
      () => false,
      vi.fn(),
    );
    expect(boxes).toEqual([takenWords(port), takenWords(port)]);
    expect(runtime?.client.state.connection.gatewayUrl).toContain(`:${port}/`);
    expect(engine.starts.map((start) => start.home)).toEqual([home, home, home]);
    expect(new Set(engine.starts.map((start) => start.secret)).size).toBe(3);
  });
});

describe("the desktop's runtime on an engine it started", () => {
  async function listeningEngine() {
    const ownerSecret = randomBytes(32).toString("base64url");
    const engine = await startEngine({
      home: join(tempDir("engine-process-"), "home"),
      ownerSecret,
      agents: new Map([["codex", new ScriptedAgent({ turns: [] })]]),
      env: {},
    });
    onTestFinished(() => engine.close());
    return { port: engine.port, ownerSecret, engineId: engine.engineId };
  }

  it("is let in only by the engine it was told of", async () => {
    const engine = await listeningEngine();
    const attach = (engineId: string) =>
      startHostRuntime({
        kind: "desktop",
        displayName: "Clawtrate Desktop",
        version: "0.2.0",
        engine: { ...engine, engineId, dropped: () => {} },
      });
    await expect(attach("another-engine")).rejects.toThrow("Another engine answered.");
    const runtime = await attach(engine.engineId);
    onTestFinished(() => runtime.stop());
    expect(runtime.client.state.connection.scopes).toContain("owner");
    expect(runtime.client.state.connection.bundledEngine).toBeUndefined();
    // Told of another engine where this one listens, the client lets go of it.
    await expect(runtime.reattach({ ...engine, engineId: "another-engine" })).rejects.toThrow(
      "Another engine answered.",
    );
    expect(runtime.client.state.connection.status).toBe("disconnected");
    expect(runtime.client.state.connection.error?.message).toBe("Another engine answered.");
    await expect(
      runtime.reattach({ ...engine, ownerSecret: randomBytes(32).toString("base64url") }),
    ).rejects.toThrow("The engine did not take this app's key.");
    expect(runtime.client.state.connection).toMatchObject({
      status: "error",
      error: { code: "AUTH_TOKEN_MISMATCH", message: "The engine did not take this app's key." },
    });
    // And told of this one again, it comes back.
    await runtime.reattach(engine);
    expect(runtime.client.state.connection.status).toBe("connected");
    expect(runtime.client.state.connection.error).toBeNull();
  });

  it("#1458: an import without an answer is looked for once the app is brought back to its own engine, as a new target", async () => {
    const engine = await listeningEngine();
    const runtime = await startHostRuntime({
      kind: "desktop",
      displayName: "Clawtrate Desktop",
      version: "0.2.0",
      engine: { ...engine, dropped: () => {} },
    });
    onTestFinished(() => runtime.stop());
    const session = runtime.session({});
    onTestFinished(() => session.dispose());
    const connection = () => runtime.client.state.connection;
    const press = { id: randomUUID(), stamp: readStampOf(connection()) };
    const { botId } = await session.apply({
      type: "createBot",
      name: "Robin",
      avatar: null,
      account: null,
      provider: "codex",
      model: "",
      effort: null,
      job: "Helps with the garden.",
      stamp: press.stamp,
      commandId: press.id,
    });

    runtime.detach();
    expect(nowOf(connection(), press.stamp.gatewayId)).toBe("offline");
    await runtime.reattach(engine);
    expect(connection().target).not.toBe(press.stamp.target);
    expect(nowOf(connection(), press.stamp.gatewayId)).toBe("here");
    const look = ({ stamp }: typeof press) =>
      session.apply({ type: "readBotMade", commandId: press.id, stamp });
    expect(await look(onNow(press, connection()))).toEqual({ kind: "made", botId });
    // The stamp of the press itself names a connection that is gone.
    expect(await look(press)).toEqual({ kind: "unread" });
  });

  it("brought back, a socket that goes before any welcome leaves the client as it was, for the host to dial again", async () => {
    const engine = await listeningEngine();
    let drops = 0;
    const runtime = await startHostRuntime({
      kind: "desktop",
      displayName: "Clawtrate Desktop",
      version: "0.2.0",
      engine: { ...engine, dropped: () => (drops += 1) },
    });
    onTestFinished(() => runtime.stop());
    const session = runtime.session({});
    const { gatewayId, target } = runtime.client.state.connection;
    await session.apply({
      type: "createBot",
      name: "Ada",
      avatar: null,
      account: null,
      provider: "codex",
      model: "",
      effort: null,
      stamp: { gatewayId, target },
    });
    await until(runtime, (state) => state.bots.length === 1);
    // Where the host says the engine is now, a socket opens and goes before any welcome.
    const cutting = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    onTestFinished(() => new Promise<void>((resolve) => cutting.close(() => resolve())));
    await new Promise((resolve) => cutting.once("listening", resolve));
    cutting.on("connection", (socket) => socket.terminate());
    const port = (cutting.address() as { port: number }).port;
    await expect(runtime.reattach({ ...engine, port })).rejects.toThrow();
    // Waiting as after a drop, with what it holds: not let go, and the host told to dial again.
    expect(runtime.client.state.connection.status).toBe("reconnecting");
    expect(runtime.client.state.bots.map((each) => each.name)).toEqual(["Ada"]);
    expect(drops).toBeGreaterThan(0);
    await runtime.reattach(engine);
    expect(runtime.client.state.connection.status).toBe("connected");
    expect(runtime.client.state.bots.map((each) => each.name)).toEqual(["Ada"]);
  });
});

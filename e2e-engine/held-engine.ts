// Two engines of this process's own for the held conversation checks.
//
// `startHeldEngine`: one engine and two web hosts on it. The owner's host connects with the
// owner's secret. The reader's host connects with a device session the engine's record holds with
// the `read` scope alone, as a device given less than a pairing code gives would have it (a code
// gives read, operate and manage). Its agents play this file's scripts and gaps-engine.ts's. A
// steer can be held before it reaches the agent, and one reply can be held part-way through its
// streaming, each until the check lets it go.
//
// `startCrashingEngine`: the desktop app's own runtime on an engine in a process of its own
// (apps/desktop/src/engine/process.ts), with that process played in this one. The check can end the
// engine's process unasked and keep its next starts failing, as an outage does. The timers that
// would start it again by themselves never fire, so only a window's Retry brings it back. Each end
// of the process the desktop's code handles is counted where that code says the engine is down
// (the runtime's `detach`), with the wait it then sets for the next start.

import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startDesktopEngine } from "../apps/desktop/src/engine/process.ts";
import { scriptFor, STEER_ME, STEERED } from "../apps/desktop/src/engine/scripted-agents.ts";
import type { EngineStart } from "../apps/desktop/src/engine/utility.ts";
import { startHostRuntime, type EngineHostRuntime } from "../apps/desktop/src/host/runtime.ts";
import { createAccessToken, startWebHost } from "../apps/desktop/src/web-host/server.ts";
import {
  ScriptedAgent,
  type AgentAdapter,
  type AgentEvent,
  type ScriptStep,
  type TurnInput,
} from "../packages/agents/src/index.ts";
import type { EngineClock } from "../packages/engine-client/src/index.ts";
import { openRecord, startEngine, type Engine } from "../packages/engine/src/index.ts";
import { AGENTS } from "../packages/engine/src/wire/frames.ts";
import { gapScript, STATUS_COMMAND } from "./gaps-engine.ts";

/** The first words of the reply held part-way, and the rest of it. */
export const STREAMED = {
  first: "Here is a long answer, ",
  rest: "streamed slowly.",
} as const;

/** The script a turn plays, by the words of its text: this file's, else gaps-engine.ts's. */
function heldScript(text: string): ScriptStep[] {
  // "steer me thrice": three steers, each said back once the agent has it.
  if (/\bsteer me thrice\b/i.test(text))
    return [
      { type: "say", pieces: [STEER_ME] },
      { type: "heed", saying: STEERED },
      { type: "heed", saying: STEERED },
      { type: "heed", saying: STEERED },
    ];
  // "stream slowly": one reply, held after its first words until the check lets it go.
  if (/\bstream slowly\b/i.test(text))
    return [{ type: "say", id: "streamed", pieces: [STREAMED.first, STREAMED.rest] }];
  return gapScript(text);
}

/** A promise held until its `open` is called. */
function gate() {
  let open = () => {};
  const shut = new Promise<void>((resolve) => (open = resolve));
  return { shut, open };
}

export type HeldEngine = {
  /** The owner's host. */
  url: string;
  /** The host on the engine's `read` session. */
  readerUrl: string;
  /** Each turn as the agent was given it, in order. */
  turns: TurnInput[];
  /** The words of each steer the agent has been given, in order. */
  steers: string[];
  /** How many steers the engine has handed over that wait before the agent takes them. */
  steersWaiting(): number;
  /** Steers wait from now until `letSteersGo`. */
  holdSteers(): void;
  letSteersGo(): void;
  /** Whether the reply that streams slowly is held after its first words now. */
  streamHeld(): boolean;
  /** Lets the held reply finish, and its turn end. */
  letStreamGo(): void;
  /** How many of the agents' pauses wait now (gaps-engine.ts's scripts). */
  pausing(): number;
  /** Lets every pause waiting now go on. */
  release(): void;
  stop(): Promise<void>;
};

/**
 * A device session with `scopes` alone, written into the record of the engine's home while no
 * engine runs there (an engine reads its sessions as it starts); its token.
 */
function narrowSession(home: string, scopes: string[]): string {
  const token = randomBytes(32).toString("base64url");
  const record = openRecord(join(home, "record.sqlite"));
  try {
    const rows = record.deviceRows();
    rows.setSharing(true);
    const now = Date.now();
    rows.insert({
      id: randomUUID(),
      name: "Reader",
      scopes: scopes as never,
      tokenHash: createHash("sha256").update(token).digest("hex"),
      host: null,
      createdAt: now,
      lastSeenAt: now,
      claimed: true,
      pushAddress: null,
      pushChoices: null,
      pushKey: null,
    });
  } finally {
    record.close();
  }
  return token;
}

/** A web host on `runtime`, listening on a port the system picks; its startup link. */
async function webHost(runtime: EngineHostRuntime, stops: (() => Promise<unknown>)[]) {
  const token = createAccessToken();
  const host = startWebHost({
    runtime,
    staticDir: process.env.CLAWTRATE_E2E_STATIC!,
    host: "127.0.0.1",
    port: 0,
    accessToken: token,
  });
  stops.unshift(() => host.close());
  await new Promise((listening) => host.server.once("listening", listening));
  const { port } = host.server.address() as AddressInfo;
  return `http://127.0.0.1:${port}/?token=${token}`;
}

export async function startHeldEngine(): Promise<HeldEngine> {
  const turns: TurnInput[] = [];
  const steers: string[] = [];
  let steersWaiting = 0;
  let steerGate: ReturnType<typeof gate> | null = null;
  let streamGate: ReturnType<typeof gate> | null = null;
  let pausing = 0;
  let pause = gate();
  const clock = {
    sleep: () => {
      pausing += 1;
      return pause.shut.then(() => {
        pausing -= 1;
      });
    },
  };
  const adapter: AgentAdapter = {
    kind: "scripted",
    capabilities: () =>
      new ScriptedAgent({ turns: [], capabilities: { canSteer: true } }).capabilities(),
    async openSession(input) {
      const script: ScriptStep[][] = [];
      const session = await new ScriptedAgent({
        turns: script,
        clock,
        capabilities: { canSteer: true },
      }).openSession(input);
      // One listener on the session, which hands each event on: from the held reply's first
      // words, every event waits, in order, until the check lets the reply go.
      const listeners = new Set<(event: AgentEvent) => void>();
      let waiting: AgentEvent[] | null = null;
      const handOn = (event: AgentEvent) => {
        for (const listener of [...listeners]) listener(event);
      };
      session.subscribe((event) => {
        if (waiting !== null) return void waiting.push(event);
        handOn(event);
        if (event.type === "message" && event.id === "streamed" && event.streaming) {
          const held: AgentEvent[] = [];
          waiting = held;
          streamGate = gate();
          void streamGate.shut.then(() => {
            waiting = null;
            streamGate = null;
            for (const each of held) handOn(each);
          });
        }
      });
      return {
        subscribe(listener) {
          listeners.add(listener);
          return () => void listeners.delete(listener);
        },
        startTurn(turn) {
          turns.push(turn);
          // "start slowly": the turn's start holds this process, where the hosts also run, for
          // 1.5 s, as an engine's own work on a send can on a busy machine.
          if (/\bstart slowly\b/i.test(turn.text))
            Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1500);
          script.push([{ type: "commands", commands: [STATUS_COMMAND] }, ...heldScript(turn.text)]);
          return session.startTurn(turn);
        },
        async steerTurn(steer) {
          steersWaiting += 1;
          try {
            await steerGate?.shut;
          } finally {
            steersWaiting -= 1;
          }
          await session.steerTurn(steer);
          steers.push(steer.text);
        },
        interruptTurn: () => session.interruptTurn(),
        respond: (answer) => session.respond(answer),
        close: () => session.close(),
      };
    },
  };
  const agents = new Map(AGENTS.map((kind) => [kind, adapter]));
  const dir = mkdtempSync(join(tmpdir(), "held-engine-"));
  const home = join(dir, "engine");
  const stops: (() => Promise<unknown>)[] = [];
  const stop = async () => {
    steerGate?.open();
    streamGate?.open();
    pause.open();
    for (const each of stops) await each().catch(() => {});
    rmSync(dir, { recursive: true, force: true });
  };
  try {
    // A first start makes the home and its record; the reader's session is written in between.
    const ownerSecret = randomBytes(32).toString("base64url");
    await (await startEngine({ home, ownerSecret, agents, env: {} })).close();
    const readToken = narrowSession(home, ["read"]);
    // A port the system picks: the one the first start had is not kept.
    const engine: Engine = await startEngine({ home, ownerSecret, agents, env: {}, port: 0 });
    stops.push(() => engine.close());
    const on = (credential: string) =>
      startHostRuntime({
        kind: "web",
        displayName: "Clawtrate Web",
        version: "0.2.0",
        engine: {
          port: engine.port,
          ownerSecret: credential,
          engineId: engine.engineId,
          dropped() {},
        },
      }) as Promise<EngineHostRuntime>;
    const owner = await on(ownerSecret);
    stops.unshift(() => owner.stop());
    const reader = await on(readToken);
    stops.unshift(() => reader.stop());
    return {
      url: await webHost(owner, stops),
      readerUrl: await webHost(reader, stops),
      turns,
      steers,
      steersWaiting: () => steersWaiting,
      holdSteers() {
        steerGate ??= gate();
      },
      letSteersGo() {
        steerGate?.open();
        steerGate = null;
      },
      streamHeld: () => streamGate !== null,
      letStreamGo: () => streamGate?.open(),
      pausing: () => pausing,
      release() {
        pause.open();
        pause = gate();
      },
      stop,
    };
  } catch (error) {
    await stop();
    throw error;
  }
}

export type CrashingEngine = {
  url: string;
  /** How many times the engine's process has been started. */
  starts(): number;
  /** How many ends of the engine's process the desktop's code has handled. */
  exitsHandled(): number;
  /** Each wait the desktop's code set for the next start, after the end it handled then. */
  restartsSet(): { ms: number; afterExit: number }[];
  /** The engine's process ends unasked. */
  crash(): Promise<void>;
  /** While on, each start of the engine's process ends before the engine listens. */
  outage(on: boolean): void;
  stop(): Promise<void>;
};

/** What the engine's process is given with its start: a port of the main process's. */
type ChildPort = {
  postMessage(data: unknown): void;
  onStop(stop: () => void): void;
};

export async function startCrashingEngine(): Promise<CrashingEngine> {
  const adapter: AgentAdapter = {
    kind: "scripted",
    capabilities: () => new ScriptedAgent({ turns: [] }).capabilities(),
    async openSession(input) {
      const script: ScriptStep[][] = [];
      const session = await new ScriptedAgent({ turns: script }).openSession(input);
      return {
        subscribe: (listener) => session.subscribe(listener),
        startTurn(turn) {
          script.push(scriptFor(turn.text));
          return session.startTurn(turn);
        },
        steerTurn: (steer) => session.steerTurn(steer),
        interruptTurn: () => session.interruptTurn(),
        respond: (answer) => session.respond(answer),
        close: () => session.close(),
      };
    },
  };
  const agents = new Map(AGENTS.map((kind) => [kind, adapter]));
  let exitsHandled = 0;
  /** Set where the desktop's code says the engine is down; its next timer is the next start's. */
  let downNow = false;
  const restartsSet: { ms: number; afterExit: number }[] = [];
  // Timers never fired: nothing comes back by itself.
  const clock: EngineClock = {
    now: () => Date.now(),
    after(ms) {
      if (downNow) restartsSet.push({ ms, afterExit: exitsHandled });
      downNow = false;
      return () => {};
    },
  };
  let starts = 0;
  let down = false;
  /** The process running now: its engine once it listens, and its end. */
  let running: { engine: Engine | null; exit: () => void } | null = null;
  const dir = mkdtempSync(join(tmpdir(), "crashing-engine-"));
  const desktop = startDesktopEngine<ChildPort>({
    home: join(dir, "engine"),
    agents: "scripted",
    version: "0.2.0",
    clock,
    channel() {
      let toMain: (event: { data: unknown }) => void = () => {};
      let stop = () => {};
      return {
        port1: {
          on: (_event, listener) => void (toMain = listener),
          postMessage: () => stop(),
          start() {},
          close() {},
        },
        port2: {
          postMessage: (data) => toMain({ data }),
          onStop: (fn) => void (stop = fn),
        },
      };
    },
    fork() {
      starts += 1;
      const ends: (() => void)[] = [];
      let ended = false;
      const child = { engine: null as Engine | null, exit: () => {} };
      child.exit = () => {
        if (ended) return;
        ended = true;
        if (running === child) running = null;
        setImmediate(() => ends.forEach((end) => end()));
      };
      const close = async () => {
        await child.engine?.close().catch(() => {});
        child.exit();
      };
      return {
        postMessage(message, [port]) {
          const start = message as EngineStart;
          port!.onStop(() => void close());
          // In an outage the process ends before its engine listens.
          if (down) return child.exit();
          running = child;
          void startEngine({
            home: start.home,
            ownerSecret: start.secret,
            agents,
            env: {},
            ...(start.port === undefined ? {} : { port: start.port }),
          }).then(
            (engine) => {
              child.engine = engine;
              port!.postMessage({ type: "ready", port: engine.port, engineId: engine.engineId });
            },
            () => child.exit(),
          );
        },
        once: (_event, end) => void ends.push(() => end(0)),
        kill: () => (void close(), true),
      };
    },
  });
  const stop = async () => {
    await desktop.stop().catch(() => {});
    rmSync(dir, { recursive: true, force: true });
  };
  const stops: (() => Promise<unknown>)[] = [];
  try {
    const runtime = await desktop.started;
    // Counted, and then done as it was: the desktop's code calls it as it handles an end.
    const detach = runtime.detach;
    runtime.detach = () => {
      exitsHandled += 1;
      downNow = true;
      detach();
    };
    // The desktop app's runtime, shown in a browser as the web host shows one.
    const url = await webHost(
      { ...runtime, info: { ...runtime.info, kind: "web", deviceName: "Clawtrate Web" } },
      stops,
    );
    return {
      url,
      starts: () => starts,
      exitsHandled: () => exitsHandled,
      restartsSet: () => restartsSet.map((each) => ({ ...each })),
      async crash() {
        const now = running!;
        await now.engine?.close();
        now.exit();
      },
      outage(on) {
        down = on;
      },
      async stop() {
        for (const each of stops) await each().catch(() => {});
        await stop();
      },
    };
  } catch (error) {
    for (const each of stops) await each().catch(() => {});
    await stop();
    throw error;
  }
}

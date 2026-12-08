// The main process's side of the engine's own process (`utility.ts`): it makes the owner's secret,
// starts the process and hands the secret over its parent port, follows it where it listens,
// starts it again when it ends unasked, and stops it when the app quits.
import { RETRY_FIRST_MS, RETRY_MAX_MS, type EngineClock } from "@clawtrate/engine-client";
import { randomBytes } from "node:crypto";
import { startHostRuntime, type EngineHostRuntime } from "../host/runtime.ts";
import type { EngineReady, EngineStart, EngineStop } from "./utility.ts";

/** What is used of Electron's utility process, `Port` being the port it is handed. */
export interface EngineChild<Port> {
  postMessage(message: EngineStart, transfer: Port[]): void;
  once(event: "exit", listener: () => void): unknown;
  kill(): boolean;
}

/** What is used of the main process's end of a `MessageChannelMain`. */
export interface EngineChannelPort {
  on(event: "message", listener: (event: { data: unknown }) => void): unknown;
  postMessage(message: EngineStop): void;
  start(): void;
  close(): void;
}

export interface EngineProcessOptions<Port> {
  /** The engine's folder, the same at every start. */
  home: string;
  /** Starts the utility process, with no arguments of ours. */
  fork(): EngineChild<Port>;
  /** A new channel: the first port stays here, the second goes to the engine. */
  channel(): { port1: EngineChannelPort; port2: Port };
  /** Each time the engine listens: once it has started, and again after each restart. */
  listening(ready: EngineReady): void;
  clock?: EngineClock;
}

export interface EngineProcess {
  /** The owner's secret, which the engine was handed and the app's client connects with. */
  secret: string;
  /** Where the engine first listens; rejects when the process ends before that. */
  ready: Promise<EngineReady>;
  /** Asks the engine to stop, and ends its process only when it hasn't by `STOP_WAIT_MS`. */
  stop(): Promise<void>;
}

/** How long a stop waits for the engine to close itself; past it, the process is ended. */
export const STOP_WAIT_MS = 5_000;
/** How long the end of the process is waited for after that. */
export const KILL_WAIT_MS = 2_000;
/** How long the engine stays up before an exit counts as a fresh one, its wait from the start. */
export const STEADY_MS = 60_000;

const SYSTEM_CLOCK: EngineClock = {
  now: () => Date.now(),
  after(ms, fn) {
    const timer = setTimeout(fn, ms);
    return () => clearTimeout(timer);
  },
};

const isReady = (data: unknown): data is EngineReady => {
  const ready = data as Partial<EngineReady> | null;
  return (
    ready?.type === "ready" && Number.isInteger(ready.port) && typeof ready.engineId === "string"
  );
};

export function startEngineProcess<Port>(options: EngineProcessOptions<Port>): EngineProcess {
  const { clock = SYSTEM_CLOCK } = options;
  const secret = randomBytes(32).toString("base64url");
  let first: { resolve(ready: EngineReady): void; reject(error: Error): void };
  const ready = new Promise<EngineReady>((resolve, reject) => (first = { resolve, reject }));
  let listened = false;
  /** When the running engine last said it listens; null until it has. */
  let upAt: number | null = null;
  let port: number | undefined;
  let child: { process: EngineChild<Port>; port: EngineChannelPort; exited: Promise<void> } | null =
    null;
  let attempt = 0;
  let cancelRestart: (() => void) | null = null;
  let stopping: Promise<void> | null = null;

  const wait = (ms: number) => new Promise<void>((resolve) => clock.after(ms, resolve));

  const start = () => {
    const { port1, port2 } = options.channel();
    const forked = options.fork();
    const exited = new Promise<void>((resolve) => forked.once("exit", resolve));
    child = { process: forked, port: port1, exited };
    void exited.then(() => {
      if (child?.process === forked) child = null;
      port1.close();
      if (stopping !== null) return;
      if (!listened) return first.reject(new Error("The engine stopped before it listened."));
      // Unasked: again, with the same home and secret, after a wait that grows to a cap. Only an
      // engine that stayed up a while starts the wait over; one that ends soon after it listens
      // waits longer each time.
      if (upAt !== null && clock.now() - upAt >= STEADY_MS) attempt = 0;
      upAt = null;
      const delay = Math.min(RETRY_FIRST_MS * 2 ** attempt, RETRY_MAX_MS);
      attempt += 1;
      cancelRestart = clock.after(delay, () => {
        cancelRestart = null;
        start();
      });
    });
    port1.on("message", ({ data }) => {
      if (!isReady(data) || stopping !== null || child?.process !== forked) return;
      listened = true;
      upAt = clock.now();
      port = data.port;
      first.resolve(data);
      options.listening(data);
    });
    port1.start();
    // The secret goes over this port alone: never in arguments, the environment or a file.
    forked.postMessage({ home: options.home, secret, ...(port === undefined ? {} : { port }) }, [
      port2,
    ]);
  };

  start();
  return {
    secret,
    ready,
    stop: () =>
      (stopping ??= (async () => {
        cancelRestart?.();
        if (!listened) first.reject(new Error("The engine was stopped before it listened."));
        const running = child;
        if (running === null) return;
        running.port.postMessage({ type: "stop" });
        const closed = await Promise.race([
          running.exited.then(() => true),
          wait(STOP_WAIT_MS).then(() => false),
        ]);
        if (closed) return;
        // Only this process, and only once it hasn't closed in time.
        running.process.kill();
        await Promise.race([running.exited, wait(KILL_WAIT_MS)]);
      })()),
  };
}

export interface DesktopEngine {
  /** The runtime, once its client is on the engine; rejects when that never comes or a stop did. */
  started: Promise<EngineHostRuntime>;
  /** Closes the client once there is one, then stops the engine's process, from its very start. */
  stop(): Promise<void>;
}

/**
 * The desktop app's runtime on the engine in its own process: the client connects once it listens
 * and follows it after each restart. The process can be stopped from the moment it starts.
 */
export function startDesktopEngine<Port>(
  options: Omit<EngineProcessOptions<Port>, "listening">,
): DesktopEngine {
  let runtime: EngineHostRuntime | undefined;
  let stopping: Promise<void> | null = null;
  const engine = startEngineProcess({
    ...options,
    listening: ({ port }) => runtime?.reattach(port),
  });
  const started = (async () => {
    try {
      const { port } = await engine.ready;
      const made = await startHostRuntime({
        kind: "desktop",
        displayName: "Clawtrate Desktop",
        engine: { port, ownerSecret: engine.secret },
      });
      if (stopping !== null) {
        await made.stop();
        throw new Error("The engine was stopped while it started.");
      }
      return (runtime = made);
    } catch (error) {
      await engine.stop();
      throw error;
    }
  })();
  return {
    started,
    stop: () =>
      (stopping ??= (async () => {
        await runtime?.stop();
        await engine.stop();
      })()),
  };
}

// An engine started in this process for one test, and clients that reach it through `ws`.
import { join } from "node:path";
import {
  ScriptedAgent,
  type AgentAdapter,
  type ScriptedAgentOptions,
  type ScriptStep,
} from "@clawtrate/agents";
import type {
  BridgeCommand,
  BridgePolicy,
  BridgeResultFor,
  BridgeSession,
  ClawtrateState,
  SendLimits,
} from "@clawtrate/core";
import {
  startEngine,
  type AgentSetUp,
  type Computer,
  type ComputerHost,
  type ImportFrom,
  type StartEngineOptions,
  type TrashPlace,
} from "@clawtrate/engine";
import { onTestFinished } from "vitest";
import { WebSocket } from "ws";
import { saysWhere } from "../../../test/says-where.ts";
import { OWN_HOME, tempDir } from "../../../test/temp-dir.ts";
import {
  createEngineClient,
  createEngineSession,
  type EngineClient,
  type EngineClock,
  type EngineSocket,
  type StartRecovery,
} from "../src/index.ts";

export const SECRET = "owner-secret-8d2e-41a7-b9c3-0f6e-5a1d";

/**
 * A clock that moves only when the test says: `advance` moves time (`elapsed`, monotonic) and fires
 * the timers it passes; `step` moves only the wall time `now` reads, as a person or the system
 * setting the clock does.
 */
export function manualClock(): EngineClock & { advance(ms: number): void; step(ms: number): void } {
  let time = 1_000_000;
  let wall = 0;
  const timers = new Set<{ at: number; fn: () => void }>();
  return {
    now: () => time + wall,
    elapsed: () => time,
    step(ms) {
      wall += ms;
    },
    after(ms, fn) {
      const timer = { at: time + ms, fn };
      timers.add(timer);
      return () => timers.delete(timer);
    },
    advance(ms) {
      time += ms;
      for (const timer of [...timers]) {
        if (timer.at > time) continue;
        timers.delete(timer);
        timer.fn();
      }
    },
  };
}

/**
 * An engine whose bots' `codex` plays `turns`, one script a turn of each task. Pass `home` to
 * restart the same engine. Use `peer.routeTo` to keep its address while the port is free to change.
 * `agent` gives the scripted agent more of its options, `look` how its program is found, and
 * `computer` the computer the engine says it runs on. `agents`, `env` and `setUp` replace the one
 * scripted `codex`, the agents' environment and the engine's installs and sign-ins. A bot deleted
 * for good goes to `trash`, a test's own; without it, its folder is deleted. `update` stands in for
 * the engine's own update program. Calls are on, whatever `CALLS` says. Its clock moves only by hand,
 * so each piece of a growing reply goes as its agent gives it; with `paced`, as an app gets them.
 */
export async function engine(
  turns: (readonly ScriptStep[])[],
  options: {
    home?: string;
    port?: number;
    agent?: Omit<ScriptedAgentOptions, "turns">;
    look?: AgentAdapter["look"];
    computer?: Computer;
    computerHost?: ComputerHost;
    control?: StartEngineOptions["control"];
    agents?: ReadonlyMap<string, AgentAdapter>;
    env?: Record<string, string>;
    setUp?: AgentSetUp;
    importFrom?: ImportFrom;
    trash?: TrashPlace;
    update?: StartEngineOptions["update"];
    /** Google sign-in on a test's own stand-in (packages/engine/test/google-server.ts). */
    google?: StartEngineOptions["google"];
    /** Slack and Discord through a test's own stand-in (packages/engine/test/chat-service-stand-in.ts). */
    chat?: StartEngineOptions["chat"];
    /** T3 Code as a test's own stand-in; without it, an engine with no `setUp` offers none. */
    t3Code?: StartEngineOptions["t3Code"];
    remoteTurns?: boolean;
    log?: (line: string) => void;
    workHome?: string;
    /** The Mac it runs on: another one for a copy of its home is another Mac (packages/engine/src/copied.ts). */
    serial?: string;
    /** The people of a shared engine are managed, whatever `PEOPLE` says. */
    people?: boolean;
    paced?: true;
  } = {},
) {
  // A control socket's path has to be short: macOS's own temporary folder is long.
  const parent = options.control && process.platform === "darwin" ? "/tmp" : undefined;
  const home = options.home ?? join(tempDir("engine-client-", parent), "home");
  const agent = new ScriptedAgent({ ...options.agent, turns });
  if (options.look !== undefined) Object.assign(agent, { look: options.look });
  const clock = manualClock();
  const started = await startEngine({
    home,
    ...(options.port !== undefined && { port: options.port }),
    ownerSecret: SECRET,
    agents: options.agents ?? new Map([["codex", agent]]),
    env: options.env ?? OWN_HOME,
    calls: true,
    ...(options.paced ? {} : { liveEveryMs: 0 }),
    ...(options.setUp === undefined ? {} : { setUp: options.setUp }),
    ...(options.importFrom === undefined ? {} : { importFrom: options.importFrom }),
    clock,
    ...(options.computerHost && { computerHost: options.computerHost }),
    ...(options.control && { control: options.control }),
    ...(options.computer === undefined ? {} : { computer: options.computer }),
    ...(options.trash === undefined ? {} : { trash: options.trash }),
    ...(options.update === undefined ? {} : { update: options.update }),
    ...(options.google === undefined ? {} : { google: options.google }),
    ...(options.chat && { chat: options.chat }),
    ...(options.t3Code && { t3Code: options.t3Code }),
    ...(options.remoteTurns && { remoteTurns: true }),
    ...(options.log && { log: options.log }),
    ...(options.workHome === undefined ? {} : { workHome: options.workHome }),
    ...(options.serial !== undefined && { serial: async () => options.serial }),
    ...(options.people === undefined ? {} : { people: options.people }),
  });
  onTestFinished(() => started.close());
  return { ...started, home, agent, clock, address: `ws://127.0.0.1:${started.port}/ws` };
}

export interface Peer {
  client: EngineClient;
  session: BridgeSession;
  clock: ReturnType<typeof manualClock>;
  /** The address the client requested, the actual socket, what it sent and when it closed. */
  sockets: {
    requested: string;
    socket: WebSocket;
    sent: Record<string, unknown>[];
    closed: Promise<void>;
  }[];
  /** Route the original address to a new engine without racing to reclaim a released port. */
  routeTo(engine: { address: string }): void;
  /** When `after` is set, the socket is cut right after the first frame it takes is sent. */
  cut: { after: ((frame: Record<string, unknown>) => boolean) | null };
  /**
   * While `when` is set, each frame it takes, on any socket, waits in `frames` instead of reaching
   * the client, until its `deliver` is called.
   */
  hold: Hold;
  /** The bytes each socket says came in (`EngineSocket.received`): what a test sets it to. */
  arrived: { bytes: number };
  apply<C extends BridgeCommand>(command: C): Promise<BridgeResultFor<C>>;
}

type Handler = ((event: unknown) => void) | null;

export type Hold = {
  when: ((frame: Record<string, unknown>) => boolean) | null;
  frames: { frame: Record<string, unknown>; deliver(): void }[];
  /** Told each time a frame is held, so a test waits on the frame itself and never on a clock. */
  onHeld?: () => void;
  /** A test that delays a batch can keep its close event (null) behind the messages it holds. */
  defer?: (frame: Record<string, unknown> | null, deliver: () => void) => boolean;
};

/**
 * The socket as the client sees it, each event it receives handed over on a turn of the event
 * loop of its own: nothing may count on two frames arriving together.
 */
function apart(
  socket: WebSocket,
  drop?: (frame: Record<string, unknown>) => boolean,
  hold?: Hold,
  reshape?: (frame: Record<string, unknown>) => void,
  arrived = { bytes: 0 },
): EngineSocket {
  const handlers: Record<"onopen" | "onmessage" | "onclose" | "onerror", Handler> = {
    onopen: null,
    onmessage: null,
    onclose: null,
    onerror: null,
  };
  for (const name of Object.keys(handlers) as (keyof typeof handlers)[]) {
    socket[name] = ((event: unknown) => {
      const frame = name === "onmessage" && JSON.parse(String((event as MessageEvent).data));
      if (frame && drop?.(frame)) return;
      if (frame && reshape) {
        reshape(frame);
        event = { data: JSON.stringify(frame) };
      }
      const deliver = () => handlers[name]?.(event);
      if (frame && hold?.when?.(frame)) {
        hold.frames.push({ frame, deliver });
        return void hold.onHeld?.();
      }
      if ((name === "onmessage" || name === "onclose") && hold?.defer?.(frame || null, deliver))
        return;
      setImmediate(deliver);
    }) as never;
  }
  const shown = {
    get readyState() {
      return socket.readyState;
    },
    send: (data: string) => socket.send(data),
    close: (code?: number) => socket.close(code),
    received: () => arrived.bytes,
  };
  for (const name of Object.keys(handlers) as (keyof typeof handlers)[]) {
    Object.defineProperty(shown, name, {
      get: () => handlers[name],
      set: (handler: Handler) => (handlers[name] = handler),
    });
  }
  return shown as unknown as EngineSocket;
}

/**
 * A client connected to `address` with a session of its own; `rewrite` changes what it sends,
 * `drop` says which frames it is sent never reach it, and `reconnect` and `liveness` are the
 * client's own options.
 */
export async function peer(
  address: string,
  options: {
    credential?: string;
    pair?: { code: string; name: string };
    rewrite?: (frame: Record<string, unknown>) => void;
    drop?: (frame: Record<string, unknown>) => boolean;
    reconnect?: boolean;
    cacheClosedTasks?: number;
    fileLimits?: SendLimits;
    showsFiles?: boolean;
    showsNeedsPlan?: boolean;
    /** Whether its app shows the engine's cards for T3 Code whole; it does by default. */
    showsT3Code?: boolean;
    /** Whether the client asks for the mark on a bot's progress notes; it does by default. */
    readsProgress?: boolean;
    showsLimit?: boolean;
    showsServiceWaits?: boolean;
    showsWidgets?: boolean;
    showsWorkspaces?: boolean;
    showsPartList?: boolean;
    readsRoutineFiles?: boolean;
    /** Its app has the people of a shared engine, whatever `PEOPLE` says. */
    people?: boolean;
    holdsQueued?: boolean;
    readsBack?: boolean;
    liveness?: boolean;
    /** Its host opens a second connection to ask by (`askNow`); each is among `sockets` too. */
    beside?: boolean;
    /** The host's starts for this viewer's window (`createStartRecovery`). */
    recovery?: StartRecovery;
    /** What the host gives this viewer. */
    policy?: BridgePolicy;
    /** Frames recorded as sent that never reach the engine. */
    withhold?: (frame: Record<string, unknown>) => boolean;
    /** Changes each frame the client is sent before it reaches it, as another engine would send it. */
    reshape?: (frame: Record<string, unknown>) => void;
  } = {},
): Promise<Peer> {
  const clock = manualClock();
  const sockets: Peer["sockets"] = [];
  let destination = address;
  const cut: Peer["cut"] = { after: null };
  const hold: Hold = { when: null, frames: [] };
  const arrived = { bytes: 0 };
  const open = (url: string) => {
    const socket = new WebSocket(url === address ? destination : url);
    const closed = new Promise<void>((resolve) => socket.once("close", () => resolve()));
    const opened = { requested: url, socket, sent: [] as Record<string, unknown>[], closed };
    sockets.push(opened);
    const send = socket.send.bind(socket);
    socket.send = ((data: string) => {
      const frame = JSON.parse(data) as Record<string, unknown>;
      options.rewrite?.(frame);
      opened.sent.push(frame);
      if (options.withhold?.(frame)) return;
      send(JSON.stringify(frame));
      if (cut.after?.(frame)) {
        cut.after = null;
        socket.terminate();
      }
    }) as typeof socket.send;
    return apart(socket, options.drop, hold, options.reshape, arrived);
  };
  const client = createEngineClient({
    ...(options.pair
      ? { pair: options.pair, onPaired() {} }
      : { credential: options.credential ?? SECRET }),
    clock,
    ...(options.reconnect === undefined ? {} : { reconnect: options.reconnect }),
    ...(options.cacheClosedTasks && { cacheClosedTasks: options.cacheClosedTasks }),
    ...(options.fileLimits === undefined ? {} : { fileLimits: options.fileLimits }),
    ...(options.showsFiles === undefined ? {} : { showsFiles: options.showsFiles }),
    showsNeedsPlan: options.showsNeedsPlan ?? false,
    showsT3Code: options.showsT3Code ?? true,
    readsProgress: options.readsProgress ?? true,
    ...(options.showsLimit && { showsLimit: true }),
    showsWidgets: options.showsWidgets ?? true,
    ...(options.showsServiceWaits && { showsServiceWaits: true }),
    ...(options.showsWorkspaces && { showsWorkspaces: true }),
    ...(options.showsPartList && { showsPartList: true }),
    readsRoutineFiles: options.readsRoutineFiles ?? true,
    ...(options.people === undefined ? {} : { people: options.people }),
    ...(options.holdsQueued && { holdsQueued: true }),
    ...(options.readsBack && { readsBack: true }),
    ...(options.liveness === undefined ? {} : { liveness: options.liveness }),
    open,
    ...(options.beside && { beside: open }),
  });
  onTestFinished(() => client.stop());
  const session = createEngineSession(client, options.policy, clock, options.recovery);
  await client.connect({ url: address });
  return {
    client,
    session,
    clock,
    sockets,
    routeTo(engine) {
      destination = engine.address;
    },
    cut,
    hold,
    arrived,
    apply: (command) => session.apply(command),
  };
}

/** Resolves with what `pick` finds in the client's state, as soon as it finds it. */
export function until<T>(
  client: EngineClient,
  pick: (state: ClawtrateState) => T | undefined | null | false,
): Promise<T> {
  const here = saysWhere();
  return new Promise((resolve) => {
    const check = () => {
      const found = pick(client.state);
      if (found === undefined || found === null || found === false) return;
      stop();
      here();
      resolve(found);
    };
    const stop = client.store.subscribe(check);
    check();
  });
}

export const connected = (client: EngineClient) =>
  until(client, (state) => state.connection.status === "connected");

/** Where the screens read on this connection. */
export const stamp = (client: EngineClient) => ({
  gatewayId: client.state.connection.gatewayId,
  target: client.state.connection.target,
});

/**
 * A ready bot on `codex`, made through the session: it asks before changes, or with `full` works
 * without asking.
 */
export async function bot(
  peer: Peer,
  name = "Ada",
  job = "Helps with the garden.",
  permissions?: "full",
): Promise<string> {
  await connected(peer.client);
  const { botId } = await peer.apply({
    type: "createBot",
    name,
    avatar: null,
    account: null,
    provider: "codex",
    model: "",
    effort: null,
    job,
    ...(permissions && { permissions }),
    stamp: stamp(peer.client),
  });
  return botId;
}

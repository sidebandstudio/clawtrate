import { connect as connectTcp } from "node:net";
import { join } from "node:path";
import type { ScriptedAgent } from "@clawtrate/agents";
import { afterAll, beforeAll, expect, onTestFinished } from "vitest";
import { WebSocket } from "ws";
import {
  CLOSE_GRACE_MS,
  ENGINE_PROTOCOL,
  startEngineServer,
  type EngineRecord,
  type EngineServerOptions,
  type ServerClock,
} from "../src/index.ts";
import { TURN_LIMIT_CHECK_MS } from "../src/turns/runner.ts";
import { KNOWN_AGENTS } from "../src/wire/frames.ts";
import { listenOn } from "./ports.ts";

export { freePort, listenOn } from "./ports.ts";

export const SECRET = "owner-secret-4f1c-0b7e-49d2-a3c8-5e6f";

export type Frame = Record<string, unknown>;

/**
 * For the top of a file whose tests start engines on Windows. An engine there starts a PowerShell to
 * read folders through, unless one runs already. This keeps one through the file, so not every
 * engine starts its own. It holds no folder between two reads, so nothing of one test reaches the next.
 */
export function keepFolderHelper(): void {
  if (process.platform !== "win32") return;
  let close: (() => Promise<void>) | undefined;
  beforeAll(async () => {
    const { afterFolderRequests, prepareFolderReads } = await import("../src/bots/hold-windows.ts");
    close = prepareFolderReads();
    await afterFolderRequests(() => undefined);
    // PowerShell may take 30 seconds to start, and a hook has 10 of its own.
  }, 40_000);
  afterAll(() => close?.());
}

/** Calls and people are on here, whatever `CALLS` and `PEOPLE` say, so their tests run while no build has them. */
export async function serve(
  record: EngineRecord,
  options: Partial<Omit<EngineServerOptions, "record">> = {},
) {
  const on = { calls: true, people: true };
  const server = await startEngineServer({ record, ownerSecret: SECRET, ...on, ...options });
  onTestFinished(async () => {
    // A clock moved by hand stands still by now, and a silent socket is cut by that clock.
    const clock = options.clock as Partial<ReturnType<typeof manualClock>> | undefined;
    const grace = setTimeout(() => clock?.advance?.(CLOSE_GRACE_MS), CLOSE_GRACE_MS);
    await server.close();
    clearTimeout(grace);
  });
  return server;
}

/** A client that keeps every frame it is sent, in order. `host` is the `Host` header it sends. */
export async function connect(
  port: number,
  options: { path?: string; origin?: string; host?: string } = {},
) {
  const { path = "/ws", origin, host } = options;
  const socket = new WebSocket(`ws://127.0.0.1:${port}${path}`, {
    ...(origin === undefined ? {} : { origin }),
    ...(host === undefined ? {} : { headers: { host } }),
  });
  return peerOf(socket);
}

/** A request as a failed wait names it: what it is and its id, nothing it carries. */
const named = ({ t, kind, stream, id }: Frame) =>
  [t, kind ?? stream, id].filter((each) => each !== undefined).join(" ");

/**
 * What a client does with its socket, once it is open. A wait on one that closed fails, and names
 * the client's last request; the end of the test closes it with nothing said.
 */
export async function peerOf(socket: WebSocket) {
  let over = false;
  onTestFinished(() => {
    over = true;
    socket.terminate();
  });
  const texts: string[] = [];
  const queue: Frame[] = [];
  const waiting: ((frame: Frame) => void)[] = [];
  let last = "none";
  let ended: Error | undefined;
  // Each wait not answered yet, `next`'s and `call`'s.
  const unanswered = new Set<(why: Error) => void>();
  const wait = (add: (resolve: (frame: Frame) => void) => void): Promise<Frame> =>
    new Promise((resolve, reject) => {
      if (ended !== undefined) return reject(ended);
      unanswered.add(reject);
      add((frame) => {
        unanswered.delete(reject);
        resolve(frame);
      });
    });
  // Frames taken here never come from `next`: `call`'s answers, and how a mark's request ended.
  const calls = new Map<unknown, (frame: Frame) => void>();
  let marking = false;
  socket.on("message", (data) => {
    const text = String(data);
    texts.push(text);
    const frame = JSON.parse(text) as Frame;
    const called = frame.t === "answer" ? calls.get(frame.id) : undefined;
    if (called !== undefined) return called(frame);
    if (marking && frame.t === "device.mark.ended") return;
    const waiter = waiting.shift();
    if (waiter) waiter(frame);
    else queue.push(frame);
  });
  const closed = new Promise<number>((resolve) => socket.on("close", resolve));
  socket.on("close", (code) => {
    if (over) return;
    ended = new Error(`The connection closed (${code}) with no answer. Its last request: ${last}.`);
    for (const fail of unanswered) fail(ended);
    unanswered.clear();
  });
  await new Promise((resolve, reject) => {
    socket.once("open", resolve);
    socket.once("error", reject);
  });
  return {
    socket,
    texts,
    closed,
    send: (frame: Frame | string) => {
      last = typeof frame === "string" ? "a text" : named(frame);
      socket.send(typeof frame === "string" ? frame : JSON.stringify(frame));
    },
    next: (): Promise<Frame> => {
      const frame = queue.shift();
      return frame ? Promise.resolve(frame) : wait((resolve) => waiting.push(resolve));
    },
    /** A call and its answer, with the frames for `next` left as they are. */
    call: (kind: string, payload: Frame = {}): Promise<Frame> => {
      const id = `aside-${calls.size}`;
      const answer = wait((resolve) => calls.set(id, resolve));
      if (kind === "device.owner.ask") marking = true;
      const frame = { t: "call", id, kind, payload };
      last = named(frame);
      socket.send(JSON.stringify(frame));
      return answer;
    },
  };
}

export type Peer = Awaited<ReturnType<typeof peerOf>>;

export async function until(peer: Peer, match: (frame: Frame) => boolean): Promise<Frame> {
  for (;;) {
    const frame = await peer.next();
    if (match(frame)) return frame;
  }
}

/** A client that said hello with the owner's secret. */
/**
 * The owner, connected and welcomed. It names the agent kinds it reads, every one this engine
 * knows, as an app of this build does; `null` names none, as every app released before it.
 */
export async function owner(port: number, kinds: readonly string[] | null = KNOWN_AGENTS) {
  const peer = await connect(port);
  peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: SECRET });
  expect(await peer.next()).toMatchObject({
    t: "welcome",
    scopes: ["read", "operate", "manage", "owner"],
  });
  if (kinds !== null) {
    peer.send({
      t: "call",
      id: "kinds-named",
      kind: "connection.understands",
      payload: { agents: [...kinds] },
    });
    expect(await peer.next()).toMatchObject({ t: "answer", id: "kinds-named", ok: true });
  }
  return peer;
}

/**
 * The owner's app `me` marks the device `peer` is as theirs, or no longer, with the code it shows;
 * what either is sent meanwhile is left for its `next`.
 */
export async function markOwn(me: Peer, peer: Peer, deviceId: string, ownerDevice = true) {
  const asked = ownerDevice ? await peer.call("device.owner.ask") : undefined;
  const code = asked && (asked.value as Frame).code;
  const payload = { deviceId, ownerDevice, ...(code !== undefined && { code }) };
  expect(await me.call("device.owner.set", payload)).toMatchObject({ ok: true });
}

/** Writes `request` on a plain TCP socket and returns all it is sent until the server closes it. */
export function rawRequest(port: number, request: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = connectTcp(port, "127.0.0.1", () => socket.write(request));
    let text = "";
    socket.on("data", (data) => (text += String(data)));
    socket.on("close", () => resolve(text));
    socket.on("error", reject);
  });
}

/**
 * What `closed` gives, and another program of the test's on its `port` until `free` or the test's
 * end. `closed` lets an engine's port go: it runs again, on a fresh home and port, when a test
 * running beside this one took that port first and won't free it when told.
 */
export async function heldAfter<T extends { port: number }>(closed: () => Promise<T>) {
  for (let round = 1; ; round += 1) {
    const given = await closed();
    const holder = await listenOn(given.port);
    if (holder !== undefined) {
      const free = () => new Promise<void>((resolve) => holder.close(() => resolve()));
      onTestFinished(free);
      return { ...given, free };
    }
    // Five in a row is the engine keeping them.
    if (round === 5)
      throw new Error(`Port ${given.port} stayed taken after its engine closed, five in a row.`);
  }
}

/** A clock that moves only when the test says; `jump` moves it without running its timers. */
export function manualClock(): ServerClock & {
  advance(ms: number): void;
  /** As a computer awake moves on: its checks run on the way, where `advance` leaps as after a sleep. */
  work(ms: number): void;
  jump(ms: number): void;
} {
  let time = 0;
  const timers = new Set<{ at: number; fn: () => void }>();
  return {
    now: () => time,
    after(ms, fn) {
      const timer = { at: time + ms, fn };
      timers.add(timer);
      return () => timers.delete(timer);
    },
    jump(ms) {
      time += ms;
    },
    advance(ms) {
      time += ms;
      for (const timer of [...timers]) {
        if (timer.at > time) continue;
        timers.delete(timer);
        timer.fn();
      }
    },
    work(ms) {
      for (let left = ms; left > 0; left -= TURN_LIMIT_CHECK_MS)
        this.advance(Math.min(left, TURN_LIMIT_CHECK_MS));
    },
  };
}

export const sequences = (frame: Frame) =>
  (frame.events as { sequence: number }[]).map((event) => event.sequence);

/** What the run needs of an engine: this one's or a release's `startEngine`. */
type Start = (options: {
  home: string;
  port: number;
  ownerSecret: string;
  agents: Map<string, never>;
  env: Record<string, string>;
  clock: ReturnType<typeof manualClock>;
}) => Promise<{ port: number; close(): Promise<void> }>;
/** A scripted agent that plays `turns` in order, as `@clawtrate/agents` makes one. */
type Scripted = typeof ScriptedAgent;

/**
 * At `home`: Ada and Bo made, Ada's task asked "Hello", and Ada's turn calling `message_bot` to
 * ask Bo "Help" and wait, Bo answering, and both turns finished, as the engine runs them with
 * scripted agents. Every time is the manual clock's; the engine's own ids are random, so
 * `recordData` names them by where they first appear. Returns the record's path.
 */
export async function waitedHandoff(startEngine: Start, ScriptedAgent: Scripted, home: string) {
  const ada = new ScriptedAgent({
    turns: [
      [
        {
          type: "tool",
          id: "call-1",
          tool: "message_bot",
          input: { bot: "Bo", message: "Help", wait: true },
        },
      ],
    ],
  });
  const bo = new ScriptedAgent({ turns: [[{ type: "say", pieces: ["Here you go."] }]] });
  const engine = await startEngine({
    home,
    port: 0,
    ownerSecret: SECRET,
    agents: new Map([
      ["codex", ada as never],
      ["claude", bo as never],
    ]),
    env: {},
    clock: manualClock(),
  });
  try {
    const peer = await owner(engine.port);
    let ids = 0;
    const command = async (kind: string, payload: Frame) => {
      const id = `c-${++ids}`;
      peer.send({ t: "command", id, kind, payload });
      const result = await until(peer, (frame) => frame.t === "result" && frame.id === id);
      if (result.ok !== true) throw new Error(`${kind}: ${JSON.stringify(result.error)}`);
      return (result.made as string[] | undefined)?.[0];
    };
    peer.send({ t: "follow", stream: "shell" });
    const adaId = await command("bot.create", {
      name: "Ada",
      job: "Ask",
      agent: "codex",
      permissions: "full",
    });
    const boId = await command("bot.create", {
      name: "Bo",
      job: "Answer",
      agent: "claude",
      permissions: "full",
    });
    await until(
      peer,
      (frame) =>
        frame.t === "shell" &&
        [adaId, boId].every((id) =>
          (frame.bots as Frame[]).some((bot) => bot.id === id && bot.status === "ready"),
        ),
    );
    const taskId = await command("task.create", { botId: adaId });
    await command("message.send", { taskId, text: "Hello" });
    // Done once Ada's call completed and her turn finished: the call returned Bo's finished reply.
    for (;;) {
      peer.send({ t: "follow", stream: "task", taskId });
      const frame = await until(
        peer,
        (each) => each.t === "task.snapshot" && each.taskId === taskId,
      );
      peer.send({ t: "unfollow", stream: "task", taskId });
      const call = (frame.items as Frame[]).find((item) => item.engineTool === "message_bot");
      const turns = frame.turns as Frame[];
      if (call?.status === "completed" && turns.every((turn) => turn.status === "finished")) break;
      await new Promise((resolve) => setImmediate(resolve));
    }
  } finally {
    await engine.close();
  }
  return join(home, "record.sqlite");
}

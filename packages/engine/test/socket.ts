import { connect as connectTcp } from "node:net";
import { expect, onTestFinished } from "vitest";
import { WebSocket } from "ws";
import {
  ENGINE_PROTOCOL,
  startEngineServer,
  type EngineRecord,
  type EngineServerOptions,
  type ServerClock,
} from "../src/index.ts";
import { KNOWN_AGENTS } from "../src/wire/frames.ts";
import { listenOn } from "./ports.ts";

export { freePort, listenOn } from "./ports.ts";

export const SECRET = "owner-secret-4f1c-0b7e-49d2-a3c8-5e6f";

export type Frame = Record<string, unknown>;

/** Calls and people are on here, whatever `CALLS` and `PEOPLE` say, so their tests run while no build has them. */
export async function serve(
  record: EngineRecord,
  options: Partial<Omit<EngineServerOptions, "record">> = {},
) {
  const on = { calls: true, people: true };
  const server = await startEngineServer({ record, ownerSecret: SECRET, ...on, ...options });
  onTestFinished(() => server.close());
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
export function manualClock(): ServerClock & { advance(ms: number): void; jump(ms: number): void } {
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
  };
}

export const sequences = (frame: Frame) =>
  (frame.events as { sequence: number }[]).map((event) => event.sequence);

// The control socket: a socket file in the engine's home that `serve` opens for the person at this
// computer. Being able to open it is the proof, as the home is this user's alone: no secret is
// asked for or sent. One request, one answer, each one line of JSON, then the socket closes.
import { chmodSync, unlinkSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import {
  askControlWithin,
  NoEngineError,
  checkControlPath,
  controlPath,
  socketAt,
  type ControlAnswer,
  type ControlRequest,
} from "./control-client.ts";
import type { ServerOwner } from "./server.ts";
import { administratorTerminals, type MadeCode, type TerminalPlace } from "./administrator.ts";
import { TUNNEL_REQUEST_MS } from "./tunnel/tunnel.ts";
import { ENGINE_VERSION } from "./version.ts";
import {
  askWindowsControl,
  startWindowsControl,
  type ControlConnections,
} from "./control-windows.ts";
import { checkWindowsHome, type WindowsHomeCheck } from "./home-windows.ts";

export {
  checkControlPath,
  CONTROL_SOCKET,
  controlFailure,
  controlPath,
  ControlPathTooLongError,
  NoAnswerError,
  NoEngineError,
  type ControlAnswer,
  type ControlRequest,
} from "./control-client.ts";

/** A request longer than this is refused. */
export const MAX_CONTROL_REQUEST_BYTES = 1024;
/** A connection that has not sent its request by then is cut. */
export const CONTROL_DEADLINE_MS = 5000;
/**
 * At most this many connections at once, each holding its place until its request's work has ended
 * whether or not its client is still there; another is told the engine is busy.
 */
export const MAX_CONTROL_CONNECTIONS = 4;
/** After its answer, what a connection still sends is read and dropped this long at most. */
export const CONTROL_DRAIN_MS = 1000;

/**
 * How long a client waits for the answer to each kind: past the longest the engine takes to answer
 * it. A code waits on the tunnel's host and a turn on or off on Tailscale, each `TUNNEL_REQUEST_MS`
 * at most; the others answer at once.
 */
export const CONTROL_WAIT_MS: Readonly<Record<ControlRequest["request"], number>> = {
  code: TUNNEL_REQUEST_MS + CONTROL_DEADLINE_MS * 2,
  "administrator-code": TUNNEL_REQUEST_MS + CONTROL_DEADLINE_MS * 3,
  "tunnel-on": TUNNEL_REQUEST_MS + CONTROL_DEADLINE_MS * 2,
  "tunnel-off": TUNNEL_REQUEST_MS + CONTROL_DEADLINE_MS * 2,
  status: CONTROL_DEADLINE_MS * 2,
  "administrator-challenge": CONTROL_DEADLINE_MS * 2,
  "administrator-mark": CONTROL_DEADLINE_MS * 2,
  "sharing-off": CONTROL_DEADLINE_MS * 2,
  "lan-on": CONTROL_DEADLINE_MS * 2,
  "lan-off": CONTROL_DEADLINE_MS * 2,
  "key-renew": CONTROL_DEADLINE_MS * 2,
};

/**
 * What the control socket answers with: the server's owner calls and the engine's own facts; or,
 * for an engine not open to apps (`ClosedControl`), its status alone.
 */
export type ControlEngine = OpenControl | ClosedControl;

/**
 * An engine closed to apps: settling after a migration, or held. It answers a status request with
 * `status()`, which is never `ok`, so an updater that takes `ok` with its version for a start that
 * came up never takes this one for it; every other request is refused `starting`, so no code is
 * made, no sharing, tunnel or local network changes, before the engine opens.
 */
export interface ClosedControl {
  status: () => ControlAnswer & { ok: false };
}

export interface OpenControl {
  port: number;
  engineId: string;
  owner: ServerOwner;
  /**
   * This start's own id, and whether the start has finished: the record open, the bots checked,
   * the turns' runner, the worker and the check-ins started. `update` waits for both before it
   * calls a new version running, and a new id says the engine started again meanwhile.
   */
  start?: string;
  running?: () => boolean;
  /**
   * Whether a turn is running or queued: `update` waits, for a while, until none is. `waiting`, as
   * it asks while it waits: an app may have told an update this engine runs to go now.
   */
  turnsRunning?: (waiting: boolean) => boolean;
  /** The engine's version; `ENGINE_VERSION`, but for an engine a test started as another. */
  version?: string;
}

/**
 * The answer to one request line, as the owner; `signal` aborts when the connection has gone. A
 * code whose host is not known within `TUNNEL_REQUEST_MS` is answered `slow`, and none is made.
 */
export async function answerControl(
  engine: ControlEngine,
  line: string,
  signal: AbortSignal,
  clock: ControlOptions["clock"],
  terminals?: ReturnType<typeof administratorTerminals>,
): Promise<ControlAnswer> {
  let request: unknown;
  try {
    request = JSON.parse(line);
  } catch {
    return { ok: false, reason: "malformed" };
  }
  if (typeof request !== "object" || request === null || Array.isArray(request)) {
    return { ok: false, reason: "malformed" };
  }
  const { request: kind, ...rest } = request as Record<string, unknown>;
  const keys = Object.keys(rest);
  const waiting = keys.length === 1 && rest.waiting === true;
  const status = kind === "status" && (keys.length === 0 || waiting);
  if ("status" in engine) return status ? engine.status() : { ok: false, reason: "starting" };
  const owner = engine.owner;
  if (kind === "administrator-challenge" && keys.length === 0 && terminals !== undefined) {
    return { ok: true, challenge: terminals.challenge() };
  }
  // `pair --mine`: once the engine is connected to the administrator's own socket, the rest is said
  // there alone, and this answer says only that it is.
  if (kind === "administrator-mark" && keys.join() === "challenge" && terminals !== undefined) {
    const terminal = await terminals.reach(rest.challenge);
    if (terminal === undefined) return { ok: false, reason: "not-administrator" };
    owner.markFromTerminal(terminal);
    return { ok: true };
  }
  const { challenge, ...asked } = rest;
  const lanAsked = asked.lan === true && asked.host === undefined;
  /** A code; one `byAdministrator` never waits for a yes. */
  const makeCode = async (
    signal: AbortSignal,
    byAdministrator: boolean,
  ): Promise<ControlAnswer> => {
    const { link, ...plain } = asked;
    const keyless = link === true ? owner.noKey() : undefined;
    if (keyless !== undefined) return { ok: false, reason: keyless };
    let payload = plain;
    if (asked.host === undefined && !lanAsked) {
      // The address the engine's own tunnel serves it at, which reaches it from anywhere; else the
      // local network while it listens there. A code no device could reach is never made.
      let cancel = (): void => {};
      const late = new Promise<"slow">((resolve) => {
        cancel = clock.after(TUNNEL_REQUEST_MS, () => resolve("slow"));
      });
      const found = await Promise.race([owner.tunnelHost().then((host) => ({ host })), late]);
      cancel();
      if (found === "slow") return { ok: false, reason: "slow" };
      const lan = owner.lan();
      const onLan = lan?.listening === true && (lan.addresses?.length ?? 0) > 0;
      if (found.host === undefined && !onLan)
        return { ok: false, reason: owner.noKey() ?? "no-address" };
      // The choice is passed on as made: a local network gone meanwhile refuses the code.
      payload = found.host === undefined ? { lan: true } : { host: found.host };
    }
    // A caller gone while the host was looked for is made no code.
    if (signal.aborted) return { ok: false, reason: "gone" };
    const answered = await owner.call("device.code.create", payload, signal, byAdministrator);
    if ("refused" in answered) return { ok: false, reason: answered.refused };
    const { code, codeId, expiresAt, host, pin, key, waitsForMark } = answered.value as Record<
      string,
      unknown
    >;
    // The engine's own port and id with the code, so a caller knows which engine made it.
    const made = { code, codeId, expiresAt, host, port: engine.port, engineId: engine.engineId };
    // The app's codes are for a phone, by the engine's own address: not for this computer itself,
    // nor for a host only its owner knows.
    const lan = owner.lan();
    const byApp =
      host !== null &&
      (typeof asked.host !== "string" ||
        lan?.listening === true ||
        owner.tunnel()?.host === asked.host);
    const instead = byAdministrator ? undefined : await owner.codeInstead(byApp);
    return {
      ok: true,
      ...made,
      ...(typeof pin === "string" && { pin }),
      ...(typeof key === "string" && { key }),
      ...(!byAdministrator && owner.codeWaits() && { waits: true }),
      ...(instead !== undefined && { instead }),
      ...(!byAdministrator && waitsForMark === true && { waitsForMark }),
    };
  };
  const byAdministrator = kind === "administrator-code" && terminals !== undefined;
  const codeKeys = ["host", "lan", "link", ...(byAdministrator ? ["challenge"] : [])];
  if ((kind === "code" || byAdministrator) && keys.every((key) => codeKeys.includes(key))) {
    if (asked.lan !== undefined && !lanAsked) return { ok: false, reason: "malformed" };
    if (!byAdministrator) return makeCode(signal, false);
    // No code is made before the engine is connected to the administrator's own Terminal. All about
    // it goes there: this answer says only that it did.
    const terminal = await terminals.reach(challenge);
    if (terminal === undefined) return { ok: false, reason: "not-administrator" };
    try {
      const made = await makeCode(AbortSignal.any([signal, terminal.gone]), true);
      if (made.ok) {
        const { ok: _, ...line } = made;
        if (await terminal.give(line as unknown as MadeCode, asked)) return { ok: true };
      } else if (!terminal.gone.aborted) return made;
      return { ok: false, reason: "not-administrator" };
    } finally {
      terminal.close();
    }
  }
  if (status) {
    const sharing = owner.sharing();
    const { port, engineId } = engine;
    // What the shell shows of the tunnel, without whether a look or a change is under way.
    const shown = owner.tunnel();
    const tunnel =
      shown === undefined ? null : (({ looking: _, working: __, ...rest }) => rest)(shown);
    return {
      ok: true,
      port,
      engineId,
      version: engine.version ?? ENGINE_VERSION,
      sharing: sharing.on,
      devices: sharing.devices,
      tunnel,
      lan: owner.lan() ?? null,
      ...(engine.start !== undefined && {
        start: engine.start,
        running: engine.running?.() === true,
      }),
      ...(engine.turnsRunning !== undefined && { turnsRunning: engine.turnsRunning(waiting) }),
    };
  }
  if ((kind === "tunnel-on" || kind === "tunnel-off") && keys.length === 0) {
    const call = kind === "tunnel-on" ? "tunnel.on" : "tunnel.off";
    const answered = await owner.call(call, {}, signal);
    if ("refused" in answered) return { ok: false, reason: answered.refused };
    return { ok: true, ...(answered.value as Record<string, unknown>) };
  }
  const lanOn = kind === "lan-on" && keys.every((key) => key === "port");
  if (lanOn || (kind === "lan-off" && keys.length === 0)) {
    const answered = await owner.call(kind === "lan-on" ? "lan.on" : "lan.off", rest, signal);
    if ("refused" in answered) return { ok: false, reason: answered.refused };
    return { ok: true, ...(answered.value as Record<string, unknown>) };
  }
  if (kind === "key-renew" && keys.length === 0) {
    const answered = await owner.call("key.renew", {}, signal);
    if ("refused" in answered) return { ok: false, reason: answered.refused };
    return { ok: true, ...(answered.value as Record<string, unknown>) };
  }
  if (kind === "sharing-off" && keys.length === 0) {
    const answered = await owner.call("sharing.off", {}, signal);
    if ("refused" in answered) return { ok: false, reason: answered.refused };
    return { ok: true };
  }
  return { ok: false, reason: "unknown request" };
}

export interface ControlSocket {
  close(): Promise<void>;
}

/** What `finishConnection` does with a connection: a socket's own methods and events. */
export interface Finishing {
  end(text: string, flushed: () => void): unknown;
  on(event: "data", listener: (chunk: Buffer) => void): unknown;
  once(event: "close", listener: () => void): unknown;
  removeAllListeners(event: "data"): unknown;
  resume(): unknown;
  destroy(): unknown;
}

/**
 * Gives a connection its one answer and lets it go. The answer is written and the writing side
 * ended; once the answer is flushed, `release` gives the connection's place back, and what the
 * client still sends is read and dropped until it closes or `CONTROL_DRAIN_MS` pass, and only then
 * is it destroyed. A socket destroyed with input unread is reset on Linux, and the reset can reach
 * the client before the answer does.
 */
export function finishConnection(
  socket: Finishing,
  answer: ControlAnswer,
  clock: ControlOptions["clock"],
  release: () => void,
): void {
  socket.removeAllListeners("data");
  socket.on("data", () => {});
  socket.resume();
  socket.end(`${JSON.stringify(answer)}\n`, () => {
    release();
    const cancel = clock.after(CONTROL_DRAIN_MS, () => socket.destroy());
    socket.once("close", cancel);
  });
}

/** The engine's clock, and the system the socket's path is measured for. */
export interface ControlOptions {
  clock: { after(ms: number, fn: () => void): () => void };
  platform: NodeJS.Platform;
  /** Where the administrator's `pair` opens its socket; root's in /tmp, but for tests. */
  terminal?: TerminalPlace;
}

/**
 * The connections of a control socket or channel: each one's request answered as the owner, with
 * its limits, its deadline and its busy answer. `cut` ends every one still open.
 */
export function controlConnections(
  engine: ControlEngine,
  clock: ControlOptions["clock"],
  terminals?: ReturnType<typeof administratorTerminals>,
): ControlConnections {
  /** Every connection, to be cut when the socket closes. */
  const open = new Set<Socket>();
  /**
   * The connections that hold a place: from their start until their answer is written, or, for one
   * that closed first, until its request's work has ended.
   */
  const placed = new Set<Socket>();
  const serve = (socket: Socket): void => {
    open.add(socket);
    socket.on("error", () => socket.destroy());
    socket.once("close", () => open.delete(socket));
    const release = (): void => void placed.delete(socket);
    if (placed.size >= MAX_CONTROL_CONNECTIONS) {
      return finishConnection(socket, { ok: false, reason: "busy" }, clock, release);
    }
    placed.add(socket);
    const chunks: Buffer[] = [];
    let size = 0;
    /** Set once the request is in: what comes after it is read and dropped. */
    let asked = false;
    const gone = new AbortController();
    // A connection that has not sent its request in time. All it sent has been read.
    const cancelDeadline = clock.after(CONTROL_DEADLINE_MS, () => socket.destroy());
    socket.once("close", () => {
      cancelDeadline();
      gone.abort();
      // One closed before its request gives its place back; one whose work is under way keeps it.
      if (!asked) release();
    });
    // One that has asked keeps its place while its answer is made, and is let go by its drain. One
    // that closed meanwhile is written nothing, and its place comes back once the work has ended.
    const answer = (given: ControlAnswer | Promise<ControlAnswer>): void => {
      asked = true;
      cancelDeadline();
      void Promise.resolve(given)
        .catch((): ControlAnswer => ({ ok: false, reason: "failed" }))
        .then((made) => {
          if (gone.signal.aborted) release();
          else finishConnection(socket, made, clock, release);
        });
    };
    const take = (): void =>
      // A record that could not answer (it was closed) is answered as failed.
      answer(
        answerControl(
          engine,
          Buffer.concat(chunks).toString("utf8"),
          gone.signal,
          clock,
          terminals,
        ),
      );
    socket.on("data", (chunk: Buffer) => {
      if (asked) return;
      const end = chunk.indexOf(0x0a);
      const part = end === -1 ? chunk : chunk.subarray(0, end);
      chunks.push(part);
      size += part.length;
      if (size > MAX_CONTROL_REQUEST_BYTES) return answer({ ok: false, reason: "too large" });
      if (end !== -1) take();
    });
    // A client that ends its writing side still reads: what it sent is its request.
    socket.once("end", () => {
      if (!asked) take();
    });
  };

  return {
    serve,
    cut: () => {
      for (const socket of open) socket.destroy();
    },
  };
}

/**
 * Listens at `<home>/control.sock`; on Windows, where no socket file keeps other accounts out, on
 * the channel of `control-windows.ts`. Called only once the home's lock is held: a socket left by an
 * engine that died is removed then; a link or anything else at that path is refused.
 */
export async function startControlSocket(
  home: string,
  engine: ControlEngine,
  { clock, platform, terminal }: ControlOptions,
): Promise<ControlSocket> {
  if (platform === "win32") {
    const connections = controlConnections(engine, clock);
    return startWindowsControl(home, connections, CONTROL_DEADLINE_MS);
  }
  const connections = controlConnections(engine, clock, administratorTerminals(clock, terminal));
  const path = controlPath(home);
  checkControlPath(path, platform);
  const found = socketAt(path);
  if (found !== undefined) {
    if (!found.isSocket()) throw new Error(`${path} is not a socket; it is left as it is.`);
    unlinkSync(path);
  }

  const server: Server = createServer({ allowHalfOpen: true }, connections.serve);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(path, () => {
      server.off("error", reject);
      resolve();
    });
  });
  let closing: Promise<void> | undefined;
  const shutDown = async (): Promise<void> => {
    const stopped = new Promise<void>((resolve) => server.close(() => resolve()));
    connections.cut();
    await stopped;
    // Gone already when the server removed it itself.
    if (socketAt(path)?.isSocket()) unlinkSync(path);
  };
  const close = () => (closing ??= shutDown());
  try {
    chmodSync(path, 0o600);
  } catch (error) {
    // Nothing is left listening, or at that path, by a start that failed.
    await close();
    throw error;
  }
  return { close };
}

/**
 * `askControlWithin`, for as long as the engine may take to answer that kind (`CONTROL_WAIT_MS`). On
 * Windows the home is checked first (`checkHome`, else `checkWindowsHome`), and only then is its
 * control file read: one another account could have put there names a program that is not the
 * engine. A home not there has no engine.
 */
export async function askControl(
  home: string,
  request: ControlRequest,
  platform: NodeJS.Platform,
  checkHome: WindowsHomeCheck = checkWindowsHome,
): Promise<ControlAnswer> {
  const wait = CONTROL_WAIT_MS[request.request];
  if (platform !== "win32") return askControlWithin(home, request, platform, wait);
  const checked = await checkHome(home, "reach");
  if (checked.found === "missing") throw new NoEngineError(`${home} is not there.`);
  return askWindowsControl(checked.home, request, wait, CONTROL_DEADLINE_MS);
}

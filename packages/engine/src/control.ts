// The control socket: a socket file in the engine's home that `serve` opens for the person at this
// computer. Being able to open it is the proof, as the home is this user's alone: no secret is
// asked for or sent. One request, one answer, each one line of JSON, then the socket closes.
// On Windows it is a named pipe instead, named in a file in the home with a key each request
// carries (`startControlSocket` says why).
import { randomBytes, timingSafeEqual } from "node:crypto";
import {
  chmodSync,
  lstatSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { connect, createServer, type Server, type Socket } from "node:net";
import { join } from "node:path";
import type { ServerOwner } from "./server.ts";
import { TUNNEL_REQUEST_MS } from "./tunnel/tunnel.ts";

/** The socket's file in the home. */
export const CONTROL_SOCKET = "control.sock";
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

/** The longest socket path the system takes, its closing zero byte included. */
const SOCKET_PATH_LIMIT: Partial<Record<NodeJS.Platform, number>> = { darwin: 104, linux: 108 };

export const controlPath = (home: string): string => join(home, CONTROL_SOCKET);

export class ControlPathTooLongError extends Error {
  constructor() {
    super("The home's path is too long for its control socket; use a shorter --home.");
    this.name = "ControlPathTooLongError";
  }
}

/** Throws when `path` is longer than a socket's path may be on `platform`. */
export function checkControlPath(path: string, platform: NodeJS.Platform): void {
  const limit = SOCKET_PATH_LIMIT[platform] ?? 104;
  if (Buffer.byteLength(path) >= limit) throw new ControlPathTooLongError();
}

/** On Windows, the file in the home that names the engine's pipe and holds the key. */
export const CONTROL_PIPE_FILE = "control.pipe";
/** Every pipe the engine makes is named with this, then a random part made at each start. */
export const PIPE_PREFIX = "\\\\.\\pipe\\clawtrate-engine-";
/** A pipe's name longer than this is refused. */
export const PIPE_NAME_LIMIT = 128;
/** The name file is never read past this many bytes. */
const PIPE_FILE_LIMIT = 1024;

/** The pipe one engine listens on, and the key a request to it carries. */
export interface PipeEntry {
  pipe: string;
  key: string;
}

/** A new pipe's name and key, both random. */
export const makePipeEntry = (): PipeEntry => ({
  pipe: `${PIPE_PREFIX}${randomBytes(24).toString("hex")}`,
  key: randomBytes(32).toString("base64url"),
});

const isPipeEntry = (value: unknown): value is PipeEntry => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const { pipe, key, ...rest } = value as Record<string, unknown>;
  return (
    Object.keys(rest).length === 0 &&
    typeof pipe === "string" &&
    pipe.startsWith(PIPE_PREFIX) &&
    pipe.length <= PIPE_NAME_LIMIT &&
    /^[A-Za-z0-9]+$/.test(pipe.slice(PIPE_PREFIX.length)) &&
    typeof key === "string" &&
    /^[A-Za-z0-9_-]{16,128}$/.test(key)
  );
};

/**
 * Writes the name file: made new beside it, then renamed into place, so a reader never sees half
 * of one, and one a run that died left is replaced.
 */
export function writePipeFile(home: string, entry: PipeEntry): void {
  const path = join(home, CONTROL_PIPE_FILE);
  const part = `${path}.${randomBytes(6).toString("hex")}.part`;
  try {
    writeFileSync(part, `${JSON.stringify(entry)}\n`, { flag: "wx", mode: 0o600 });
    renameSync(part, path);
  } catch (error) {
    rmSync(part, { force: true });
    throw error;
  }
}

/** The pipe and key the name file holds; with none there, `NoEngineError`. Anything else is refused. */
export function readPipeFile(home: string): PipeEntry {
  const path = join(home, CONTROL_PIPE_FILE);
  const refused = new Error(`${path} does not name the engine's pipe; it is left as it is.`);
  let text: string;
  try {
    const found = lstatSync(path);
    if (!found.isFile() || found.size > PIPE_FILE_LIMIT) throw refused;
    text = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new NoEngineError(`${path} is not there.`);
    }
    throw error;
  }
  let entry: unknown;
  try {
    entry = JSON.parse(text);
  } catch {
    throw refused;
  }
  if (!isPipeEntry(entry)) throw refused;
  return entry;
}

const sameKey = (given: string, key: string): boolean => {
  const a = Buffer.from(given);
  const b = Buffer.from(key);
  return a.length === b.length && timingSafeEqual(a, b);
};

/**
 * A request line to a pipe without its key, once the key is the engine's; a line that is not an
 * object is passed on as it is, to be answered `malformed`.
 */
export function unkeyed(line: string, key: string): string | ControlAnswer {
  let request: unknown;
  try {
    request = JSON.parse(line);
  } catch {
    return line;
  }
  if (typeof request !== "object" || request === null || Array.isArray(request)) return line;
  const { key: given, ...rest } = request as Record<string, unknown>;
  if (typeof given !== "string" || !sameKey(given, key))
    return { ok: false, reason: "not allowed" };
  return JSON.stringify(rest);
}

export type ControlRequest =
  | { request: "code"; host?: string }
  | { request: "status" }
  | { request: "sharing-off" }
  | { request: "tunnel-on" }
  | { request: "tunnel-off" };

/**
 * How long a client waits for the answer to each kind: past the longest the engine takes to answer
 * it. A code waits on the tunnel's host and a turn on or off on Tailscale, each `TUNNEL_REQUEST_MS`
 * at most; the others answer at once.
 */
export const CONTROL_WAIT_MS: Readonly<Record<ControlRequest["request"], number>> = {
  code: TUNNEL_REQUEST_MS + CONTROL_DEADLINE_MS * 2,
  "tunnel-on": TUNNEL_REQUEST_MS + CONTROL_DEADLINE_MS * 2,
  "tunnel-off": TUNNEL_REQUEST_MS + CONTROL_DEADLINE_MS * 2,
  status: CONTROL_DEADLINE_MS * 2,
  "sharing-off": CONTROL_DEADLINE_MS * 2,
};

export type ControlAnswer =
  ({ ok: true } & Record<string, unknown>) | { ok: false; reason: string };

/** What the control socket answers with: the server's owner calls and the engine's own facts. */
export interface ControlEngine {
  port: number;
  engineId: string;
  owner: ServerOwner;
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
  const owner = engine.owner;
  if (kind === "code" && keys.every((key) => key === "host")) {
    let payload = rest;
    if (rest.host === undefined) {
      // The address the engine's own tunnel serves it at: a code no device could reach is never made.
      let cancel = (): void => {};
      const late = new Promise<"slow">((resolve) => {
        cancel = clock.after(TUNNEL_REQUEST_MS, () => resolve("slow"));
      });
      const found = await Promise.race([owner.tunnelHost().then((host) => ({ host })), late]);
      cancel();
      if (found === "slow") return { ok: false, reason: "slow" };
      if (found.host === undefined) return { ok: false, reason: "no-address" };
      payload = { host: found.host };
    }
    // A caller gone while the host was looked for is made no code.
    if (signal.aborted) return { ok: false, reason: "gone" };
    const answered = await owner.call("device.code.create", payload, signal);
    if ("refused" in answered) return { ok: false, reason: answered.refused };
    const { code, expiresAt, host } = answered.value as Record<string, unknown>;
    return { ok: true, code, expiresAt, host };
  }
  if (kind === "status" && keys.length === 0) {
    const sharing = owner.sharing();
    const { port, engineId } = engine;
    // What the shell shows of the tunnel, without whether a look or a change is under way.
    const shown = owner.tunnel();
    const tunnel =
      shown === undefined ? null : (({ looking: _, working: __, ...rest }) => rest)(shown);
    return { ok: true, port, engineId, sharing: sharing.on, devices: sharing.devices, tunnel };
  }
  if ((kind === "tunnel-on" || kind === "tunnel-off") && keys.length === 0) {
    const call = kind === "tunnel-on" ? "tunnel.on" : "tunnel.off";
    const answered = await owner.call(call, {}, signal);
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
}

const socketAt = (path: string) => {
  try {
    return lstatSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
};

/**
 * Listens at `<home>/control.sock`. Called only once the home's lock is held: a socket left by an
 * engine that died is removed then; a link or anything else at that path is refused.
 *
 * On Windows it listens on a named pipe whose name is new at each start, and writes that name, with
 * a key, to `<home>/control.pipe` once it listens; the file is removed at the close. What such a
 * pipe allows, as read in libuv's `src/win/pipe.c` (v1.x, `pipe_alloc_accept` and `uv_pipe_bind2`:
 * https://github.com/libuv/libuv/blob/v1.x/src/win/pipe.c), Node's `server.listen` documentation
 * (`readableAll` and `writableAll` are left off, so its access list is not changed:
 * https://nodejs.org/api/net.html#serverlistenoptions-callback) and Microsoft's `CreateNamedPipeW`
 * (https://learn.microsoft.com/en-us/windows/win32/api/namedpipeapi/nf-namedpipeapi-createnamedpipew)
 * and "Named Pipe Security and Access Rights"
 * (https://learn.microsoft.com/en-us/windows/win32/ipc/named-pipe-security-and-access-rights):
 * - libuv makes it with no security attributes, so it gets the default access list: full control
 *   to LocalSystem, administrators and the user who made it; read only to Everyone and anonymous.
 *   Another account on this computer may open it to read, but cannot write a request.
 * - libuv does not pass `PIPE_REJECT_REMOTE_CLIENTS`, and the default is to accept them: the same
 *   user or an administrator on another computer, signed in over the network, could write to it.
 *   Node has no option to refuse them. So that only a program that can read this user's home can
 *   ask, each request carries the key from the name file, and one without it is refused.
 * - The first instance is made with `FILE_FLAG_FIRST_PIPE_INSTANCE`: when another process holds the
 *   name already, the listen fails (`EADDRINUSE`) rather than share it. The name is random and
 *   written only once the engine listens on it.
 */
export async function startControlSocket(
  home: string,
  engine: ControlEngine,
  { clock, platform }: ControlOptions,
): Promise<ControlSocket> {
  const entry = platform === "win32" ? makePipeEntry() : undefined;
  const path = entry?.pipe ?? controlPath(home);
  if (entry === undefined) {
    checkControlPath(path, platform);
    const found = socketAt(path);
    if (found !== undefined) {
      if (!found.isSocket()) throw new Error(`${path} is not a socket; it is left as it is.`);
      unlinkSync(path);
    }
  }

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
    const take = (): void => {
      const line = Buffer.concat(chunks).toString("utf8");
      const request = entry === undefined ? line : unkeyed(line, entry.key);
      if (typeof request !== "string") return answer(request);
      // A record that could not answer (it was closed) is answered as failed.
      answer(answerControl(engine, request, gone.signal, clock));
    };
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

  const server: Server = createServer({ allowHalfOpen: true }, serve);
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
    for (const socket of open) socket.destroy();
    await stopped;
    if (entry !== undefined) rmSync(join(home, CONTROL_PIPE_FILE), { force: true });
    // Gone already when the server removed it itself.
    else if (socketAt(path)?.isSocket()) unlinkSync(path);
  };
  const close = () => (closing ??= shutDown());
  try {
    if (entry === undefined) chmodSync(path, 0o600);
    else writePipeFile(home, entry);
  } catch (error) {
    // Nothing is left listening, or at that path, by a start that failed.
    await close();
    throw error;
  }
  return { close };
}

export class NoEngineError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NoEngineError";
  }
}

/**
 * What a client's socket error means: no engine, the engine's busy answer (a reset or a broken
 * pipe before any answer was read is a connection refused at the limit), or the error itself.
 */
export function controlFailure(
  error: NodeJS.ErrnoException,
  answerRead: boolean,
): ControlAnswer | Error {
  const code = error.code ?? "";
  if (["ENOENT", "ECONNREFUSED", "ENOTSOCK"].includes(code))
    return new NoEngineError(error.message);
  if (!answerRead && (code === "ECONNRESET" || code === "EPIPE")) {
    return { ok: false, reason: "busy" };
  }
  return error;
}

/**
 * Where a client reaches the engine serving `home`: its socket, or on Windows the pipe its name
 * file names, with the key its requests carry. With neither there, `NoEngineError`.
 */
export function controlTarget(
  home: string,
  platform: NodeJS.Platform,
): { path: string; key?: string } {
  if (platform === "win32") {
    const { pipe, key } = readPipeFile(home);
    return { path: pipe, key };
  }
  const path = controlPath(home);
  checkControlPath(path, platform);
  if (socketAt(path)?.isSocket() !== true) throw new NoEngineError(`${path} is not a socket.`);
  return { path };
}

/**
 * Sends `request` to the engine serving `home` and resolves with its answer. With no socket
 * there, or nothing listening on it, it rejects with `NoEngineError`.
 */
export function askControl(
  home: string,
  request: ControlRequest,
  platform: NodeJS.Platform,
): Promise<ControlAnswer> {
  let target: { path: string; key?: string };
  try {
    target = controlTarget(home, platform);
  } catch (error) {
    return Promise.reject(error instanceof Error ? error : new Error(String(error)));
  }
  const { path, key } = target;
  const line = JSON.stringify(key === undefined ? request : { ...request, key });
  return new Promise((resolve, reject) => {
    const socket = connect(path);
    const chunks: Buffer[] = [];
    const wait = setTimeout(
      () => socket.destroy(new Error("No answer came.")),
      CONTROL_WAIT_MS[request.request],
    );
    socket.once("close", () => clearTimeout(wait));
    socket.on("connect", () => socket.write(`${line}\n`));
    socket.on("data", (chunk: Buffer) => chunks.push(chunk));
    socket.on("error", (error: NodeJS.ErrnoException) => {
      const failure = controlFailure(error, chunks.length > 0);
      if (failure instanceof Error) reject(failure);
      else resolve(failure);
    });
    socket.on("end", () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")) as ControlAnswer);
      } catch {
        reject(new Error("The engine's answer could not be read."));
      }
    });
  });
}

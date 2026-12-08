// The control socket: a socket file in the engine's home that `serve` opens for the person at this
// computer. Being able to open it is the proof, as the home is this user's alone: no secret is
// asked for or sent. One request, one answer, each one line of JSON, then the socket closes.
import { chmodSync, lstatSync, unlinkSync } from "node:fs";
import { connect, createServer, type Server, type Socket } from "node:net";
import { join } from "node:path";
import type { OwnerDevices } from "./server.ts";

/** The socket's file in the home. */
export const CONTROL_SOCKET = "control.sock";
/** A request longer than this is refused. */
export const MAX_CONTROL_REQUEST_BYTES = 1024;
/** A connection that has not sent its request by then is cut. */
export const CONTROL_DEADLINE_MS = 5000;
/** At most this many connections at once; another is told the engine is busy. */
export const MAX_CONTROL_CONNECTIONS = 4;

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

export type ControlRequest =
  { request: "code"; host?: string } | { request: "status" } | { request: "sharing-off" };

export type ControlAnswer =
  ({ ok: true } & Record<string, unknown>) | { ok: false; reason: string };

/** What the control socket answers with: the server's owner calls and the engine's own facts. */
export interface ControlEngine {
  port: number;
  engineId: string;
  owner: OwnerDevices;
}

/** The answer to one request line, as the owner. */
export function answerControl(engine: ControlEngine, line: string): ControlAnswer {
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
    const answered = owner.call("device.code.create", rest);
    if ("refused" in answered) return { ok: false, reason: answered.refused };
    const { code, expiresAt, host } = answered.value as Record<string, unknown>;
    return { ok: true, code, expiresAt, host };
  }
  if (kind === "status" && keys.length === 0) {
    const sharing = owner.sharing();
    const { port, engineId } = engine;
    return { ok: true, port, engineId, sharing: sharing.on, devices: sharing.devices };
  }
  if (kind === "sharing-off" && keys.length === 0) {
    const answered = owner.call("sharing.off", {});
    if ("refused" in answered) return { ok: false, reason: answered.refused };
    return { ok: true };
  }
  return { ok: false, reason: "unknown request" };
}

export interface ControlSocket {
  close(): Promise<void>;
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
 */
export async function startControlSocket(
  home: string,
  engine: ControlEngine,
  { clock, platform }: ControlOptions,
): Promise<ControlSocket> {
  const path = controlPath(home);
  checkControlPath(path, platform);
  const found = socketAt(path);
  if (found !== undefined) {
    if (!found.isSocket()) throw new Error(`${path} is not a socket; it is left as it is.`);
    unlinkSync(path);
  }

  const open = new Set<Socket>();
  /** The one answer a connection gets: once it is written, the connection is cut. */
  const reply = (socket: Socket, answer: ControlAnswer): void => {
    socket.removeAllListeners("data");
    socket.end(`${JSON.stringify(answer)}\n`, () => socket.destroy());
  };
  const serve = (socket: Socket): void => {
    socket.on("error", () => socket.destroy());
    if (open.size >= MAX_CONTROL_CONNECTIONS) return reply(socket, { ok: false, reason: "busy" });
    open.add(socket);
    const chunks: Buffer[] = [];
    let size = 0;
    const answer = (given: ControlAnswer): void => reply(socket, given);
    // Until the connection is gone, whether or not it has its answer.
    const cancelDeadline = clock.after(CONTROL_DEADLINE_MS, () => socket.destroy());
    socket.on("close", () => {
      cancelDeadline();
      open.delete(socket);
    });
    socket.on("data", (chunk: Buffer) => {
      const end = chunk.indexOf(0x0a);
      const part = end === -1 ? chunk : chunk.subarray(0, end);
      chunks.push(part);
      size += part.length;
      if (size > MAX_CONTROL_REQUEST_BYTES) return answer({ ok: false, reason: "too large" });
      if (end === -1) return;
      try {
        answer(answerControl(engine, Buffer.concat(chunks).toString("utf8")));
      } catch {
        // The record could not answer (it was closed).
        answer({ ok: false, reason: "failed" });
      }
    });
  };

  const server: Server = createServer(serve);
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

export class NoEngineError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NoEngineError";
  }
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
  const path = controlPath(home);
  try {
    checkControlPath(path, platform);
    if (socketAt(path)?.isSocket() !== true) throw new NoEngineError(`${path} is not a socket.`);
  } catch (error) {
    return Promise.reject(error instanceof Error ? error : new Error(String(error)));
  }
  return new Promise((resolve, reject) => {
    const socket = connect(path);
    const chunks: Buffer[] = [];
    socket.setTimeout(CONTROL_DEADLINE_MS * 2, () => socket.destroy(new Error("No answer came.")));
    socket.on("connect", () => socket.write(`${JSON.stringify(request)}\n`));
    socket.on("data", (chunk: Buffer) => chunks.push(chunk));
    socket.on("error", (error: NodeJS.ErrnoException) => {
      const missing = ["ENOENT", "ECONNREFUSED", "ENOTSOCK"].includes(error.code ?? "");
      reject(missing ? new NoEngineError(error.message) : error);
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

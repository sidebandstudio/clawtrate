import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocket, WebSocketServer, type RawData } from "ws";
import engine from "../package.json" with { type: "json" };
import type { EngineRecord } from "./record.ts";
import type { Live } from "./turns/live.ts";
import type { FollowResult, StoredEvent } from "./types.ts";
import {
  decodeClientFrame,
  ENGINE_PROTOCOL,
  MAX_ANSWER_BYTES,
  MAX_CLIENT_FRAME_BYTES,
  type ClientFrame,
  type RefusedReason,
  type Scope,
  type ServerFrame,
} from "./wire/protocol.ts";
import { commandScope, credentialScopes, FOLLOW_SCOPE, readScope } from "./wire/scopes.ts";
import { REPORT_ID_PREFIX } from "./worker.ts";

/**
 * A socket with more than this waiting behind the frame it is sending is closed; its client
 * follows again from its cursor. One frame, however large, never closes it by itself.
 */
export const MAX_BUFFERED_BYTES = 8 * 1024 * 1024;
/** A `task.live` piece for a socket with more than this waiting is dropped; the stored text follows. */
export const MAX_LIVE_BUFFERED_BYTES = 64 * 1024;
/** Until `hello` is accepted, `ws` closes the socket (1009) on a frame longer than this. */
export const MAX_HELLO_BYTES = 4096;
/** After `hello`, past this `ws` closes the socket (1009) unread; between the two it is refused. */
const HARD_FRAME_BYTES = 4 * MAX_CLIENT_FRAME_BYTES;
/** The owner's secret is at least this long. */
export const MIN_SECRET_CHARS = 32;
/** A socket that has not said `hello` by then is closed. */
export const HELLO_DEADLINE_MS = 10_000;
/** Sockets that have not said `hello` yet; past this, an upgrade is answered 503. */
export const MAX_PENDING_SOCKETS = 16;
/** This many refused credentials from one address within the window lock it out. */
export const MAX_FAILED_HELLOS = 5;
export const FAILED_HELLO_WINDOW_MS = 60_000;
/** While locked out, an address's upgrades are answered 429. */
export const LOCKOUT_MS = 5 * 60_000;
/** `close()` waits this long for a peer to answer its close before cutting the socket. */
export const CLOSE_GRACE_MS = 1000;

/** The time and the timers the server uses; tests pass one they move by hand. */
export interface ServerClock {
  now(): number;
  /** Calls `fn` after `ms`; what it returns cancels that. */
  after(ms: number, fn: () => void): () => void;
}

const SYSTEM_CLOCK: ServerClock = {
  now: Date.now,
  after(ms, fn) {
    const timer = setTimeout(fn, ms);
    timer.unref();
    return () => clearTimeout(timer);
  },
};

export interface EngineServerOptions {
  record: EngineRecord;
  /** Gives every scope; at least `MIN_SECRET_CHARS` long. Never logged, never sent. */
  ownerSecret: string;
  host?: string;
  /** 0, the default, lets the system pick. */
  port?: number;
  /** Origins let in besides the server's own. A socket from a browser page sends one. */
  allowedOrigins?: readonly string[];
  clock?: ServerClock;
  /** What streams but is not stored, sent as `task.live` to the followers of its task. */
  live?: Live;
}

export interface EngineServer {
  port: number;
  /** Stops accepting and closes every socket; the record stays open. */
  close(): Promise<void>;
  /** The last error a command threw; a client is told only that it failed. */
  readonly lastError: unknown;
}

interface Connection {
  socket: WebSocket;
  address: string;
  /** Undefined until a `hello` is accepted. */
  scopes: readonly Scope[] | undefined;
  shell: boolean;
  /** Each followed task, with the last sequence this connection has of it. */
  tasks: Map<string, number>;
  /** Each followed task's unfollow of `live`. */
  live: Map<string, () => void>;
  /** The size of the last frame sent while nothing was waiting: it may still be going out. */
  inFlight: number;
}

const STATUS_TEXT: Record<number, string> = {
  400: "Bad Request",
  403: "Forbidden",
  404: "Not Found",
  429: "Too Many Requests",
  503: "Service Unavailable",
};

function answerAndClose(socket: Duplex, status: number): void {
  socket.once("finish", () => socket.destroy());
  socket.end(
    `HTTP/1.1 ${status} ${STATUS_TEXT[status]}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`,
  );
}

/** `ws` takes one payload limit for a server: a socket's own is raised once it has said hello. */
function raisePayloadLimit(socket: WebSocket): void {
  const receiver = (socket as unknown as { _receiver?: { _maxPayload?: unknown } })._receiver;
  if (typeof receiver?._maxPayload !== "number") {
    throw new Error("This version of ws keeps its payload limit elsewhere.");
  }
  receiver._maxPayload = HARD_FRAME_BYTES;
}

/** Puts the record on a WebSocket at `/ws`. */
export async function startEngineServer(options: EngineServerOptions): Promise<EngineServer> {
  const { record, ownerSecret, host = "127.0.0.1", port = 0 } = options;
  const { allowedOrigins = [], clock = SYSTEM_CLOCK, live } = options;
  if (typeof host !== "string" || host === "") throw new Error("The host must be named.");
  if (typeof ownerSecret !== "string" || ownerSecret.length < MIN_SECRET_CHARS) {
    throw new Error(`The owner's secret must be at least ${MIN_SECRET_CHARS} characters.`);
  }
  const startId = randomUUID();
  const connections = new Set<Connection>();
  const failures = new Map<string, { times: number[]; lockedUntil: number }>();
  let closing: Promise<void> | undefined;
  let lastError: unknown;

  const sendText = (connection: Connection, text: string): void => {
    const { socket } = connection;
    if (socket.readyState !== WebSocket.OPEN) return;
    const waiting = socket.bufferedAmount;
    if (waiting === 0) connection.inFlight = Buffer.byteLength(text);
    else if (waiting - connection.inFlight > MAX_BUFFERED_BYTES) return void socket.terminate();
    socket.send(text);
  };
  const send = (connection: Connection, frame: ServerFrame): void =>
    sendText(connection, JSON.stringify(frame));
  const refuse = (connection: Connection, reason: RefusedReason): void => {
    send(connection, { t: "refused", reason });
    connection.socket.close(1008);
  };
  const shellFrame = (): ServerFrame => ({ t: "shell", ...record.shell() });

  const lockedOut = (address: string): boolean => {
    const entry = failures.get(address);
    if (entry === undefined) return false;
    const now = clock.now();
    if (entry.lockedUntil > now) return true;
    if (entry.times.every((time) => time <= now - FAILED_HELLO_WINDOW_MS)) failures.delete(address);
    return false;
  };
  const failedHello = (address: string): void => {
    const now = clock.now();
    const entry = failures.get(address) ?? { times: [], lockedUntil: 0 };
    entry.times = entry.times.filter((time) => time > now - FAILED_HELLO_WINDOW_MS);
    entry.times.push(now);
    if (entry.times.length >= MAX_FAILED_HELLOS) {
      entry.times = [];
      entry.lockedUntil = now + LOCKOUT_MS;
    }
    failures.set(address, entry);
  };

  // One shell frame after a commit's events, however many there were.
  let shellQueued = false;
  const queueShell = (): void => {
    if (shellQueued) return;
    shellQueued = true;
    queueMicrotask(() => {
      shellQueued = false;
      const followers = [...connections].filter((connection) => connection.shell);
      if (followers.length === 0 || closing !== undefined) return;
      let text: string;
      try {
        text = JSON.stringify(shellFrame());
      } catch {
        return; // The record was closed after the commit: there is nothing more to tell.
      }
      for (const connection of followers) sendText(connection, text);
    });
  };

  const command = (
    scopes: readonly Scope[],
    frame: ClientFrame & { t: "command" },
  ): ServerFrame => {
    const { id, kind, payload } = frame;
    if (id.startsWith(REPORT_ID_PREFIX))
      return { t: "result", id, ok: false, reason: "reserved id" };
    const needs = commandScope(kind);
    if (needs === undefined) return { t: "result", id, ok: false, reason: "unknown command" };
    if (!scopes.includes(needs)) return { t: "result", id, ok: false, reason: "not allowed" };
    try {
      const { committed, receipt } = record.commit({ id, kind, payload, at: clock.now() });
      if (receipt.status === "refused") {
        return { t: "result", id, ok: false, reason: receipt.error ?? "refused" };
      }
      const { resultSequence: sequence, made } = receipt;
      return { t: "result", id, ok: true, committed, sequence, made };
    } catch (error) {
      lastError = error;
      return { t: "result", id, ok: false, reason: "failed" };
    }
  };

  const read = (scopes: readonly Scope[], frame: ClientFrame & { t: "read" }): string => {
    const { id, kind, payload } = frame;
    const refused = (reason: string) => JSON.stringify({ t: "answer", id, ok: false, reason });
    const needs = readScope(kind);
    if (needs === undefined) return refused("unknown read");
    if (!scopes.includes(needs)) return refused("not allowed");
    let text: string;
    try {
      const answer = record.read(kind, payload);
      if (answer === undefined) return refused("unknown read");
      if ("refused" in answer) return refused(answer.refused);
      text = JSON.stringify({ t: "answer", id, ok: true, value: answer.value });
    } catch (error) {
      lastError = error;
      return refused("failed");
    }
    return Buffer.byteLength(text) > MAX_ANSWER_BYTES ? refused("too large") : text;
  };

  const follow = (connection: Connection, frame: ClientFrame & { t: "follow" }): void => {
    if (frame.stream === "shell") {
      connection.shell = true;
      return send(connection, shellFrame());
    }
    const { taskId } = frame;
    if (live !== undefined && !connection.live.has(taskId)) {
      const unfollow = live.follow(taskId, (piece) => {
        // A slow socket never holds a turn up: the piece is dropped, the stored message follows.
        if (connection.socket.bufferedAmount > MAX_LIVE_BUFFERED_BYTES) return;
        send(connection, { t: "task.live", ...piece });
      });
      connection.live.set(taskId, unfollow);
    }
    // A client that holds nothing of the task gets it whole.
    const result: FollowResult =
      frame.after === undefined
        ? { mode: "snapshot", snapshot: record.snapshot(taskId, frame.limit) }
        : record.follow({
            taskId,
            after: frame.after,
            ...(frame.limit === undefined ? {} : { limit: frame.limit }),
          });
    if (result.mode === "events") {
      const { events } = result;
      connection.tasks.set(taskId, events.at(-1)?.sequence ?? frame.after ?? 0);
      return send(connection, { t: "task.events", taskId, events });
    }
    const { sequence, task, ...rest } = result.snapshot;
    connection.tasks.set(taskId, sequence);
    send(connection, { t: "task.snapshot", taskId, sequence, task: task ?? null, ...rest });
  };

  const unfollowTask = (connection: Connection, taskId: string): void => {
    connection.tasks.delete(taskId);
    connection.live.get(taskId)?.();
    connection.live.delete(taskId);
  };

  const hello = (connection: Connection, frame: ClientFrame): void => {
    if (frame.t !== "hello") return refuse(connection, "malformed");
    // The credential first, so a caller without it cannot learn what answers here.
    const given = lockedOut(connection.address)
      ? undefined
      : credentialScopes(frame.credential, ownerSecret);
    if (given === undefined) {
      failedHello(connection.address);
      return refuse(connection, "credential");
    }
    if (frame.protocol !== ENGINE_PROTOCOL) return refuse(connection, "protocol");
    failures.delete(connection.address);
    raisePayloadLimit(connection.socket);
    connection.scopes = given;
    const { engineId } = record;
    const welcome = { protocol: ENGINE_PROTOCOL, engineId, startId, version: engine.version };
    send(connection, { t: "welcome", ...welcome, scopes: [...given] });
  };

  const receive = (connection: Connection, data: RawData, isBinary: boolean): void => {
    if (connection.socket.readyState !== WebSocket.OPEN) return;
    if (isBinary || !Buffer.isBuffer(data) || data.length > MAX_CLIENT_FRAME_BYTES) {
      return refuse(connection, "malformed");
    }
    let frame: ClientFrame;
    try {
      frame = decodeClientFrame(data.toString("utf8"));
    } catch {
      return refuse(connection, "malformed");
    }
    const { scopes } = connection;
    if (scopes === undefined) return hello(connection, frame);
    switch (frame.t) {
      case "hello":
        return refuse(connection, "malformed");
      case "command":
        return send(connection, command(scopes, frame));
      case "read":
        return sendText(connection, read(scopes, frame));
      case "follow":
        if (!scopes.includes(FOLLOW_SCOPE)) return refuse(connection, "credential");
        return follow(connection, frame);
      case "unfollow":
        if (frame.stream === "shell") connection.shell = false;
        else unfollowTask(connection, frame.taskId);
        return;
      case "ping":
        return send(connection, { t: "pong" });
    }
  };

  const accept = (socket: WebSocket, address: string): void => {
    if (closing !== undefined) return void socket.terminate();
    const connection: Connection = {
      socket,
      address,
      scopes: undefined,
      shell: false,
      tasks: new Map(),
      live: new Map(),
      inFlight: 0,
    };
    connections.add(connection);
    const cancelDeadline = clock.after(HELLO_DEADLINE_MS, () => {
      if (connection.scopes === undefined) socket.terminate();
    });
    socket.on("message", (data, isBinary) => {
      try {
        receive(connection, data, isBinary);
      } catch {
        // The record could not answer (it was closed): this socket can do nothing more.
        socket.close(1011);
      }
    });
    socket.on("close", () => {
      cancelDeadline();
      for (const taskId of [...connection.live.keys()]) unfollowTask(connection, taskId);
      connections.delete(connection);
    });
    // `ws` closes the socket after an error of its own (a frame past its limit, bad UTF-8).
    socket.on("error", () => {});
  };

  const originAllowed = (request: IncomingMessage): boolean => {
    const { origin } = request.headers;
    if (origin === undefined || allowedOrigins.includes(origin)) return true;
    try {
      return new URL(origin).host === request.headers.host;
    } catch {
      return false;
    }
  };

  const upgrade = (request: IncomingMessage, socket: Duplex, head: Buffer): void => {
    let path: string;
    try {
      path = new URL(request.url ?? "/", "http://engine").pathname;
    } catch {
      return answerAndClose(socket, 400);
    }
    if (path !== "/ws") return answerAndClose(socket, 404);
    if (!originAllowed(request)) return answerAndClose(socket, 403);
    const address = request.socket.remoteAddress ?? "";
    if (lockedOut(address)) return answerAndClose(socket, 429);
    const pending = [...connections].filter((connection) => connection.scopes === undefined);
    if (pending.length >= MAX_PENDING_SOCKETS) return answerAndClose(socket, 503);
    sockets.handleUpgrade(request, socket, head, (ws) => accept(ws, address));
  };

  const http = createServer((_request, response) => void response.writeHead(404).end());
  const sockets = new WebSocketServer({ noServer: true, maxPayload: MAX_HELLO_BYTES });
  http.on("upgrade", (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    socket.on("error", () => socket.destroy());
    try {
      upgrade(request, socket, head);
    } catch {
      // Nothing a peer sends may throw out of this listener.
      socket.destroy();
    }
  });

  await new Promise<void>((resolve, reject) => {
    http.once("error", reject);
    http.listen(port, host, () => {
      http.off("error", reject);
      resolve();
    });
  });
  const address = http.address();
  if (address === null || typeof address === "string") throw new Error("The server has no port.");

  /** A bot's whole message or an open request, in a task no socket follows, leaves it unread. */
  const markUnread = (event: StoredEvent): void => {
    const { taskId } = event;
    const arrived =
      (event.kind === "bot.message" && event.payload.status === "whole") ||
      (event.kind === "request.changed" && event.payload.status === "open");
    if (!arrived || taskId === null) return;
    if ([...connections].some((connection) => connection.tasks.has(taskId))) return;
    try {
      record.commit({
        id: `${REPORT_ID_PREFIX}unread:${event.eventId}`,
        kind: "task.mark",
        payload: { taskId, unread: true },
        at: clock.now(),
      });
    } catch (error) {
      lastError = error;
    }
  };

  const unsubscribe = record.subscribe((event) => {
    queueShell();
    markUnread(event);
    if (event.taskId === null) return;
    let text: string | undefined;
    for (const connection of connections) {
      const last = connection.tasks.get(event.taskId);
      if (last === undefined || event.sequence <= last) continue;
      connection.tasks.set(event.taskId, event.sequence);
      text ??= JSON.stringify({ t: "task.events", taskId: event.taskId, events: [event] });
      sendText(connection, text);
    }
  });

  const shutDown = async (): Promise<void> => {
    unsubscribe();
    const stopped = new Promise<void>((resolve) => http.close(() => resolve()));
    http.closeAllConnections();
    const open = [...connections].map(({ socket }) => socket);
    const cut = clock.after(CLOSE_GRACE_MS, () => {
      for (const socket of open) socket.terminate();
    });
    await Promise.all(
      open.map(
        (socket) =>
          new Promise<void>((resolve) => {
            if (socket.readyState === WebSocket.CLOSED) return resolve();
            socket.once("close", () => resolve());
            socket.close(1001);
          }),
      ),
    );
    cut();
    await stopped;
  };

  return {
    port: address.port,
    close: () => (closing ??= shutDown()),
    get lastError() {
      return lastError;
    },
  };
}

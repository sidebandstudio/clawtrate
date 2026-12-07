import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocket, WebSocketServer, type RawData } from "ws";
import engine from "../package.json" with { type: "json" };
import type { EngineRecord } from "./record.ts";
import type { FollowResult } from "./types.ts";
import {
  decodeClientFrame,
  ENGINE_PROTOCOL,
  MAX_CLIENT_FRAME_BYTES,
  type ClientFrame,
  type RefusedReason,
  type Scope,
  type ServerFrame,
} from "./wire/protocol.ts";
import { commandScope, credentialScopes, FOLLOW_SCOPE } from "./wire/scopes.ts";

/** A socket with more than this still to send is closed; its client follows again from its cursor. */
export const MAX_BUFFERED_BYTES = 8 * 1024 * 1024;
/** Past this, `ws` closes the socket (1009) without reading the frame; between the two it is refused. */
const HARD_FRAME_BYTES = 4 * MAX_CLIENT_FRAME_BYTES;

export interface EngineServerOptions {
  record: EngineRecord;
  /** Gives every scope. Never logged, never sent. */
  ownerSecret: string;
  host?: string;
  /** 0, the default, lets the system pick. */
  port?: number;
}

export interface EngineServer {
  port: number;
  /** Stops accepting and closes every socket; the record stays open. */
  close(): Promise<void>;
}

interface Connection {
  socket: WebSocket;
  /** Undefined until a `hello` is accepted. */
  scopes: readonly Scope[] | undefined;
  shell: boolean;
  /** Each followed task, with the last sequence this connection has of it. */
  tasks: Map<string, number>;
}

const reasonOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** Puts the record on a WebSocket at `/ws`. */
export async function startEngineServer(options: EngineServerOptions): Promise<EngineServer> {
  const { record, ownerSecret, host = "127.0.0.1", port = 0 } = options;
  if (ownerSecret === "") throw new Error("The owner's secret is empty.");
  const startId = randomUUID();
  const connections = new Set<Connection>();
  let closed = false;

  const sendText = (connection: Connection, text: string): void => {
    const { socket } = connection;
    if (socket.readyState !== WebSocket.OPEN) return;
    if (socket.bufferedAmount > MAX_BUFFERED_BYTES) return void socket.terminate();
    socket.send(text);
  };
  const send = (connection: Connection, frame: ServerFrame): void =>
    sendText(connection, JSON.stringify(frame));
  const refuse = (connection: Connection, reason: RefusedReason): void => {
    send(connection, { t: "refused", reason });
    connection.socket.close(1008);
  };
  const shellFrame = (): ServerFrame => ({ t: "shell", ...record.shell() });

  // One shell frame after a commit's events, however many there were.
  let shellQueued = false;
  const queueShell = (): void => {
    if (shellQueued) return;
    shellQueued = true;
    queueMicrotask(() => {
      shellQueued = false;
      const followers = [...connections].filter((connection) => connection.shell);
      if (followers.length === 0 || closed) return;
      let text: string;
      try {
        text = JSON.stringify(shellFrame());
      } catch {
        return; // The record was closed after the commit: there is nothing more to tell.
      }
      for (const connection of followers) sendText(connection, text);
    });
  };

  const unsubscribe = record.subscribe((event) => {
    queueShell();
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

  const command = (
    scopes: readonly Scope[],
    frame: ClientFrame & { t: "command" },
  ): ServerFrame => {
    const { id, kind, payload } = frame;
    const needs = commandScope(kind);
    if (needs === undefined) return { t: "result", id, ok: false, reason: "unknown command" };
    if (!scopes.includes(needs)) return { t: "result", id, ok: false, reason: "not allowed" };
    try {
      const { committed, receipt } = record.commit({ id, kind, payload, at: Date.now() });
      if (receipt.status === "refused") {
        return { t: "result", id, ok: false, reason: receipt.error ?? "refused" };
      }
      const { resultSequence: sequence, made } = receipt;
      return { t: "result", id, ok: true, committed, sequence, made };
    } catch (error) {
      return { t: "result", id, ok: false, reason: reasonOf(error) };
    }
  };

  const follow = (connection: Connection, frame: ClientFrame & { t: "follow" }): void => {
    if (frame.stream === "shell") {
      connection.shell = true;
      return send(connection, shellFrame());
    }
    const { taskId } = frame;
    // A client that holds nothing of the task gets it whole.
    const result: FollowResult =
      frame.after === undefined
        ? { mode: "snapshot", snapshot: record.snapshot(taskId) }
        : record.follow({ taskId, after: frame.after });
    if (result.mode === "events") {
      const { events } = result;
      connection.tasks.set(taskId, events.at(-1)?.sequence ?? frame.after ?? 0);
      return send(connection, { t: "task.events", taskId, events });
    }
    const { sequence, task, messages } = result.snapshot;
    connection.tasks.set(taskId, sequence);
    send(connection, { t: "task.snapshot", taskId, sequence, task: task ?? null, messages });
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
    if (scopes === undefined) {
      if (frame.t !== "hello") return refuse(connection, "malformed");
      if (frame.protocol !== ENGINE_PROTOCOL) return refuse(connection, "protocol");
      const given = credentialScopes(frame.credential, ownerSecret);
      if (given === undefined) return refuse(connection, "credential");
      connection.scopes = given;
      const { engineId } = record;
      const welcome = { protocol: ENGINE_PROTOCOL, engineId, startId, version: engine.version };
      return send(connection, { t: "welcome", ...welcome, scopes: [...given] });
    }
    switch (frame.t) {
      case "hello":
        return refuse(connection, "malformed");
      case "command":
        return send(connection, command(scopes, frame));
      case "follow":
        if (!scopes.includes(FOLLOW_SCOPE)) return refuse(connection, "credential");
        return follow(connection, frame);
      case "unfollow":
        if (frame.stream === "shell") connection.shell = false;
        else connection.tasks.delete(frame.taskId);
        return;
      case "ping":
        return send(connection, { t: "pong" });
    }
  };

  const accept = (socket: WebSocket): void => {
    if (closed) return void socket.terminate();
    const connection: Connection = { socket, scopes: undefined, shell: false, tasks: new Map() };
    connections.add(connection);
    socket.on("message", (data, isBinary) => {
      try {
        receive(connection, data, isBinary);
      } catch {
        // The record could not answer (it was closed): this socket can do nothing more.
        socket.close(1011);
      }
    });
    socket.on("close", () => connections.delete(connection));
    // `ws` closes the socket after an error of its own (a frame past the hard limit, bad UTF-8).
    socket.on("error", () => {});
  };

  const http = createServer((_request, response) => void response.writeHead(404).end());
  const sockets = new WebSocketServer({ noServer: true, maxPayload: HARD_FRAME_BYTES });
  http.on("upgrade", (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    socket.on("error", () => socket.destroy());
    if (new URL(request.url ?? "/", "http://engine").pathname !== "/ws") {
      socket.end("HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
      return;
    }
    sockets.handleUpgrade(request, socket, head, accept);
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

  return {
    port: address.port,
    async close() {
      closed = true;
      unsubscribe();
      const stopped = new Promise<void>((resolve) => http.close(() => resolve()));
      http.closeAllConnections();
      await Promise.all(
        [...connections].map(
          ({ socket }) =>
            new Promise<void>((resolve) => {
              if (socket.readyState === WebSocket.CLOSED) return resolve();
              socket.once("close", () => resolve());
              socket.close(1001);
            }),
        ),
      );
      await stopped;
    },
  };
}

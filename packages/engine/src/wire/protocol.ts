// The engine's wire: JSON text frames, each an object with a string `t`.
//
//   client -> server  hello (first, once), command, read, call, follow, unfollow, ping
//   server -> client  welcome or refused (then the socket closes), result, answer, shell,
//                     task.events, task.snapshot, task.live, pong
//
// `task.live` carries a reply's text so far while it streams, to sockets following its task; it is
// never stored and a piece may be dropped. A client drops what it holds from `task.live` for a
// message when the stored message arrives whole (by `task.events` or `task.snapshot`).
//
// The decoder takes only what a client may send: a missing field, an extra field or a wrong type
// is malformed.

import { PICTURE_MAX_BASE64 } from "../bots/bot.ts";
import type { LivePiece } from "../turns/live.ts";
import type {
  AgentRequest,
  Message,
  Payload,
  Shell,
  StoredEvent,
  Task,
  Turn,
  WorkItem,
} from "../types.ts";

export const ENGINE_PROTOCOL = 1;
/** What a frame holds besides the largest value it carries. */
const FRAME_ROOM_BYTES = 64 * 1024;
/**
 * After `hello`, a client frame over this many bytes is refused as malformed. The largest command
 * is a bot's picture: its base64 and the rest of the frame.
 */
export const MAX_CLIENT_FRAME_BYTES = PICTURE_MAX_BASE64 + FRAME_ROOM_BYTES;
const MAX_NAME_CHARS = 256;

export type Scope = "read" | "operate" | "manage";

export type StreamName = { stream: "shell" } | { stream: "task"; taskId: string };

export type ClientFrame =
  | { t: "hello"; protocol: number; credential: string }
  | { t: "command"; id: string; kind: string; payload: Payload }
  /** Answered by `answer`; it never changes anything. */
  | { t: "read"; id: string; kind: string; payload: Payload }
  /** Answered by `answer`, at once; it changes something outside the record. */
  | { t: "call"; id: string; kind: string; payload: Payload }
  /**
   * `after` is a sequence the client already holds, of a task stream; the shell is sent whole. A
   * task's snapshot has its newest `limit` messages, `FOLLOW_PAGE` at most and when none is asked,
   * and always its turns at work and its open requests.
   */
  | { t: "follow"; stream: "shell" }
  | { t: "follow"; stream: "task"; taskId: string; after?: number; limit?: number }
  | ({ t: "unfollow" } & StreamName)
  | { t: "ping" };

export type RefusedReason = "protocol" | "credential" | "malformed";

export type ServerFrame =
  | {
      t: "welcome";
      protocol: number;
      engineId: string;
      startId: string;
      version: string;
      scopes: Scope[];
    }
  | { t: "refused"; reason: RefusedReason }
  | { t: "result"; id: string; ok: true; committed: boolean; sequence: number; made: string[] }
  | { t: "result"; id: string; ok: false; reason: string }
  | { t: "answer"; id: string; ok: true; value: unknown }
  | { t: "answer"; id: string; ok: false; reason: string }
  | ({ t: "shell" } & Shell)
  | { t: "task.events"; taskId: string; events: StoredEvent[] }
  | {
      t: "task.snapshot";
      taskId: string;
      sequence: number;
      task: Task | null;
      messages: Message[];
      turns: Turn[];
      items: WorkItem[];
      requests: AgentRequest[];
      earlier: boolean;
    }
  | ({ t: "task.live" } & LivePiece)
  | { t: "pong" };

export class MalformedFrameError extends Error {
  override readonly name = "MalformedFrameError";
}

type Members = Record<string, unknown>;

export function decodeClientFrame(text: string): ClientFrame {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return bad("The frame is not JSON.");
  }
  if (!isObject(parsed)) return bad("A frame is an object.");
  const frame = parsed;
  switch (frame.t) {
    case "hello":
      exactKeys(frame, ["t", "protocol", "credential"]);
      if (typeof frame.protocol !== "number") return bad("Bad protocol.");
      return { t: "hello", protocol: frame.protocol, credential: string(frame.credential) };
    case "command":
    case "read":
    case "call":
      exactKeys(frame, ["t", "id", "kind", "payload"]);
      if (!isObject(frame.payload)) return bad("A payload is an object.");
      return { t: frame.t, id: name(frame.id), kind: name(frame.kind), payload: frame.payload };
    case "follow": {
      if (frame.stream === "shell") {
        exactKeys(frame, ["t", "stream"]);
        return { t: "follow", stream: "shell" };
      }
      const optional = ["after", "limit"].filter((key) => key in frame);
      exactKeys(frame, ["t", "stream", "taskId", ...optional]);
      const followed: ClientFrame = {
        t: "follow",
        stream: taskStream(frame),
        taskId: name(frame.taskId),
      };
      if ("after" in frame) followed.after = count(frame.after, 0, "Bad after.");
      if ("limit" in frame) followed.limit = count(frame.limit, 1, "Bad limit.");
      return followed;
    }
    case "unfollow":
      if (frame.stream === "shell") {
        exactKeys(frame, ["t", "stream"]);
        return { t: "unfollow", stream: "shell" };
      }
      exactKeys(frame, ["t", "stream", "taskId"]);
      return { t: "unfollow", stream: taskStream(frame), taskId: name(frame.taskId) };
    case "ping":
      exactKeys(frame, ["t"]);
      return { t: "ping" };
    default:
      return bad("Unknown frame.");
  }
}

function isObject(value: unknown): value is Members {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function exactKeys(frame: Members, keys: readonly string[]): void {
  const present = Object.keys(frame);
  if (present.length !== keys.length || !keys.every((key) => Object.hasOwn(frame, key))) {
    bad("The frame has missing or extra fields.");
  }
}

function taskStream(frame: Members): "task" {
  return frame.stream === "task" ? "task" : bad("Unknown stream.");
}

function count(value: unknown, min: number, message: string): number {
  return Number.isSafeInteger(value) && (value as number) >= min ? (value as number) : bad(message);
}

function string(value: unknown): string {
  return typeof value === "string" ? value : bad("Expected text.");
}

/** An id or a kind: text, not empty, not long. */
function name(value: unknown): string {
  const text = string(value);
  return text !== "" && text.length <= MAX_NAME_CHARS ? text : bad("Bad id or kind.");
}

function bad(message: string): never {
  throw new MalformedFrameError(message);
}

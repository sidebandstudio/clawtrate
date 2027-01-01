// Files between a chat and its bot's task (#4187), over HTTPS beside the socket, each request
// signed with the engine's key. A person's file goes in by the way every sent file does
// (`tools/uploads.ts`), so the same bounds and checks hold and it goes with its task.
import {
  CHAT_FILE_MAX_BYTES,
  CHAT_FILES_MAX,
  CHAT_PROTOCOL,
  chatFilePath,
  chatFileText,
  type ChatFileSend,
  type ChatSendOutcome,
  type ChatServiceFile,
} from "@clawtrate/core/chat-service";
import type { ServerClock } from "../server.ts";
import type { Uploads } from "../tools/uploads.ts";
import type { Payload } from "../types.ts";
import { MAX_PUT_PIECE_BYTES, type ChatService, type TaskFile } from "../wire/frames.ts";
import { stable } from "./chat.ts";
import { nameOf } from "./file-names.ts";
import type { ChatKey } from "./service-key.ts";

/** One of a bot's files takes at most this long to hand over. */
const CHAT_FILE_MS = 5 * 60_000;
/** All the files of one message take at most this long to come: the service has them no longer. */
export const CHAT_FILES_MS = 10 * 60_000;
/** A file that didn't come is asked for once more, after this long. */
const AGAIN_MS = 3_000;

/** Which of an answer's files can go to the place, and which stay in Clawtrate alone. */
export function filesGoing(
  service: ChatService,
  alone: boolean,
  files: readonly TaskFile[],
): { go: TaskFile[]; stay: TaskFile[] } {
  // At Slack, what only one person sees can carry no file.
  const none = service === "slack" && alone;
  const go = files
    .filter((file) => !none && file.size > 0 && file.size <= CHAT_FILE_MAX_BYTES[service])
    .slice(0, CHAT_FILES_MAX);
  return { go, stay: files.filter((file) => !go.includes(file)) };
}

export const staysLine = (files: readonly TaskFile[]): string =>
  `${files.map(({ name }) => name).join(", ")} can't be sent here. ` +
  `${files.length === 1 ? "It's" : "They're"} in Clawtrate.`;

export interface ChatFilesOptions {
  origin: string;
  key: () => ChatKey;
  clock: ServerClock;
  /** What the service's clock reads. */
  at: () => number;
  uploads: Pick<Uploads, "callers">;
  /** The bytes of a file in a task. */
  bytes: (taskId: string, fileId: string) => Uint8Array | undefined;
  /** Resolves once the service can be reached, or false when it can't within `ms`. */
  reach: (ms: number) => Promise<boolean>;
}

/** What came of a hand-over: `unsent` surely never left. */
export type HandedOver = ChatSendOutcome | { id: string } | "unsent";

export class ChatFiles {
  readonly #options: ChatFilesOptions;

  constructor(options: ChatFilesOptions) {
    this.#options = options;
  }

  #request(
    method: "GET" | "POST",
    path: string,
    signal: AbortSignal,
    given: { name?: string; size?: string; send?: string } = {},
    body?: Uint8Array,
  ): Promise<Response> {
    const { key, origin } = this.#options;
    const at = this.#options.at();
    const { key: id, sign } = key();
    const headers: Record<string, string> = {
      "x-clawtrate-key": id,
      "x-clawtrate-at": String(at),
      "x-clawtrate-protocol": String(CHAT_PROTOCOL),
      "x-clawtrate-signature": sign(chatFileText({ origin, method, path, at, ...given })),
    };
    for (const [name, value] of Object.entries(given)) headers[`x-clawtrate-${name}`] = value;
    return fetch(`${origin}${path}`, {
      method,
      headers,
      redirect: "error",
      signal,
      ...(body && { body: body as Uint8Array<ArrayBuffer> }),
    });
  }

  /**
   * Brings the person's files into the task, in order, and no more than `room` bytes of them;
   * `missing` names those that didn't come. `holds` is asked before each, and once it says no, no
   * other is asked for.
   */
  async take(
    from: {
      linkId: string;
      service: ChatService;
      taskId: string;
      room: number;
      holds: () => boolean;
    },
    files: readonly ChatServiceFile[],
    closing: AbortSignal,
  ): Promise<{ ids: string[]; missing: string[] }> {
    const { holds, linkId, service, taskId } = from;
    let { room } = from;
    const { clock, reach } = this.#options;
    const until = clock.now() + CHAT_FILES_MS;
    const over = new AbortController();
    const stop = clock.after(CHAT_FILES_MS, () => over.abort());
    const signal = AbortSignal.any([closing, over.signal]);
    const ids: string[] = [];
    const missing: string[] = [];
    for (const file of files) {
      const name = nameOf(file.name);
      let id: string | undefined;
      if (!file.unreadable && file.size <= CHAT_FILE_MAX_BYTES[service] && file.size <= room) {
        room -= file.size;
        for (let tries = 0; id === undefined && tries < 2 && !signal.aborted; tries++) {
          if (tries > 0) await this.#pause(AGAIN_MS);
          const reached = await reach(until - clock.now());
          if (!holds()) over.abort();
          else if (reached)
            id = await this.#one(linkId, taskId, { ...file, name }, signal).catch(() => undefined);
        }
      }
      if (id === undefined) missing.push(file.name);
      else ids.push(id);
    }
    stop();
    return { ids, missing };
  }

  #pause(ms: number): Promise<void> {
    return new Promise((resolve) => this.#options.clock.after(ms, resolve));
  }

  async #one(linkId: string, taskId: string, file: ChatServiceFile, signal: AbortSignal) {
    const response = await this.#request("GET", chatFilePath(linkId, file.id), signal);
    if (response.status !== 200 || response.body === null) {
      await response.body?.cancel();
      return undefined;
    }
    // An upload of its own, which goes with everything of it when this ends before it is whole.
    const own = new AbortController();
    const { callers } = this.#options.uploads;
    const call = async (kind: string, payload: Payload): Promise<Payload> => {
      const answered = await callers[kind]!(payload, own.signal, undefined);
      if (!("value" in answered)) throw new Error("The file was refused.");
      return answered.value as Payload;
    };
    try {
      const { name, size } = file;
      const { uploadId } = await call("file.put.begin", { taskId, name, size });
      let offset = 0;
      for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>)
        for (let from = 0; from < chunk.byteLength; from += MAX_PUT_PIECE_BYTES) {
          const piece = Buffer.from(chunk.subarray(from, from + MAX_PUT_PIECE_BYTES));
          await call("file.put.piece", { uploadId, offset, bytes: piece.toString("base64") });
          offset += piece.byteLength;
        }
      const { fileId } = await call("file.put.end", { uploadId });
      return String(fileId);
    } finally {
      own.abort();
    }
  }

  /** The file was brought and nothing will carry it. */
  drop(fileIds: readonly string[]): void {
    const { signal } = new AbortController();
    for (const fileId of fileIds)
      void this.#options.uploads.callers["file.drop"]!({ fileId }, signal, undefined);
  }

  /**
   * Hands one of the bot's files over. For Slack that posts nothing yet, so whatever goes wrong
   * surely posted nothing. For Discord it is the post, `send`.
   */
  async give(
    linkId: string,
    taskId: string,
    { id, name }: Pick<TaskFile, "id" | "name">,
    send?: ChatFileSend,
  ): Promise<HandedOver> {
    const bytes = this.#options.bytes(taskId, id);
    if (bytes === undefined || bytes.byteLength === 0) return { outcome: "failed", why: "refused" };
    const given = {
      name: encodeURIComponent(name),
      size: String(bytes.byteLength),
      ...(send && { send: JSON.stringify(send) }),
    };
    let value: unknown;
    try {
      const signal = AbortSignal.timeout(CHAT_FILE_MS);
      const response = await this.#request("POST", chatFilePath(linkId), signal, given, bytes);
      if (response.status !== 200) {
        await response.body?.cancel();
        // Every other answer comes before the post is tried.
        return response.status < 500 || send === undefined
          ? { outcome: "failed", why: response.status === 413 ? "too-long" : "refused" }
          : { outcome: "uncertain" };
      }
      value = await response.json();
    } catch {
      return send === undefined ? "unsent" : { outcome: "uncertain" };
    }
    if (send !== undefined) return value as ChatSendOutcome;
    const { id: handed } = (value ?? {}) as { id?: unknown };
    return stable(handed) ? { id: handed } : { outcome: "failed", why: "refused" };
  }
}

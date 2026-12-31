// The listener's one connection to the service. What was heard stays in memory until the service
// has taken it, two minutes from when it was written at most, and goes again after a cut. The service
// knows each message by Discord's own id, so one that comes twice counts once.
import { CHAT_PROTOCOL } from "@clawtrate/core";
import { HOLD_MS, MINUTE } from "../room.ts";
import type { CallAnswer } from "../slack.ts";
import { record } from "../slack.ts";
import {
  callOf,
  deletedId,
  FILE_PIECE,
  FILE_WINDOW,
  HEARD_A_MINUTE,
  LISTENER_FRAME_MAX_BYTES,
  LISTENER_PATH,
  listenerSignInText,
  MAX_FILES,
  PING,
  readPiece,
  type Deleted,
  type FromListener,
  type Heard,
  type ListenerCall,
} from "./protocol.ts";

const PING_MS = 20_000;
/** Nothing came for this long, not even an answer to a ping. */
const SILENT_MS = 45_000;
/** The service takes a message within moments, or it isn't really there. */
const TAKEN_MS = 10_000;
const MAX_TRIES = 5;
/**
 * Between two messages. The service closes the connection when more than it takes come in a minute,
 * so they go at three quarters of that: some may have waited on the way and come together.
 */
const GAP_MS = 60_000 / (HEARD_A_MINUTE * 0.75);
const LONGEST_WAIT_MS = 60_000;
/** Another listener has taken this one's place. */
const REPLACED = 4_409;
/** Of what waits for the service. The rest of a flood is dropped, the oldest first. */
export const MAX_WAITING = 200;
const MAX_WAITING_CHARS = 2 * 1024 * 1024;
const MAX_CALLS = 100;
/**
 * How long a message can be taken back, from when it was written: a little longer than it may wait
 * at the service for its computer.
 */
export const DELETED_MS = 3 * MINUTE;

interface Incoming {
  body: ReadableStream<Uint8Array>;
  /** False for more than was agreed. */
  piece(bytes: Uint8Array): boolean;
  cut(): void;
}
/** A file on its way through: a few pieces wait here, and each one that left asks for another. */
function incoming(size: number, more: () => void): Incoming {
  const pieces: Uint8Array[] = [];
  let came = 0;
  let cut = false;
  let wake = () => {};
  async function* read() {
    for (let left = size; left > 0;) {
      while (pieces.length === 0) {
        if (cut) throw new Error("The file was cut.");
        const { promise, resolve } = Promise.withResolvers<void>();
        wake = resolve;
        await promise;
      }
      const piece = pieces.shift()!;
      left -= piece.length;
      yield piece;
      more();
    }
  }
  return {
    body: ReadableStream.from(read()) as ReadableStream<Uint8Array>,
    piece(bytes) {
      came += bytes.length;
      if (came > size || pieces.length >= FILE_WINDOW || bytes.length > FILE_PIECE) return false;
      pieces.push(bytes);
      wake();
      return true;
    },
    cut() {
      cut = true;
      wake();
    },
  };
}

export interface LinkParts {
  origin: string;
  sign(text: string): string;
  open(url: string): WebSocket;
  pause(ms: number): Promise<unknown>;
  random(): number;
  now(): number;
  log(line: string): void;
  call(call: ListenerCall, file?: ReadableStream<Uint8Array>): Promise<CallAnswer>;
  /** The service has it, or it was given up. */
  done(id: string): void;
  /** A message whose time is up, and which never left. */
  late(id: string): void;
}
interface Waiting {
  frame: string;
  tries: number;
  /** The service may have it. */
  left: boolean;
  /** It stays here until `release`. */
  held: boolean;
  until: number;
  timer: ReturnType<typeof setTimeout>;
}

export class ServiceLink {
  readonly #parts: LinkParts;
  readonly #waiting = new Map<string, Waiting>();
  /** Whose turn is next on this connection. */
  readonly #turns: string[] = [];
  #pausing = false;
  #size = 0;
  #calls = 0;
  #socket: WebSocket | null = null;
  #stopped = false;
  up = false;
  dropped = 0;
  asked = 0;

  constructor(parts: LinkParts) {
    this.#parts = parts;
  }
  get waiting(): number {
    return this.#waiting.size;
  }

  /**
   * `at`: when it was written. `left`: the service may have it from before this program started.
   * `held`: its deletion may still be on its way from Discord, so it stays here until `release`.
   */
  hear(message: Heard, at: number, { left = false, held = false } = {}): void {
    this.#queue(message.id, { t: "heard", message }, at + HOLD_MS, left, held);
  }
  release(): void {
    for (const [id, one] of this.#waiting) {
      if (!one.held) continue;
      one.held = false;
      this.#hand(id);
    }
  }
  /** Its person deleted one that was heard. One that never left goes with nobody told: then false. */
  takeBack(message: Deleted, at: number): boolean {
    const left = this.#waiting.get(message.id)?.left ?? true;
    this.#forget(message.id);
    if (left) this.#queue(deletedId(message), { t: "deleted", message }, at + DELETED_MS, left);
    return left;
  }
  #queue(id: string, what: FromListener, until: number, left: boolean, held = false): void {
    if (this.#waiting.has(id)) return;
    const frame = JSON.stringify(what);
    if (frame.length > LISTENER_FRAME_MAX_BYTES / 3) return this.#giveUp(id);
    const timer = setTimeout(() => this.#expire(id), until - this.#parts.now());
    this.#waiting.set(id, { frame, tries: 0, left, held, until, timer });
    this.#size += frame.length;
    while (this.#waiting.size > MAX_WAITING || this.#size > MAX_WAITING_CHARS)
      this.#giveUp(this.#waiting.keys().next().value!);
    this.#hand(id);
  }
  #giveUp(id: string): void {
    this.dropped += 1;
    this.#forget(id);
  }
  #forget(id: string): void {
    const one = this.#waiting.get(id);
    clearTimeout(one?.timer);
    this.#size -= one?.frame.length ?? 0;
    this.#waiting.delete(id);
    this.#parts.done(id);
  }
  /** Nothing comes of it any more, so its words go. */
  #expire(id: string): void {
    const { left } = this.#waiting.get(id)!;
    this.#giveUp(id);
    if (!left) this.#parts.late(id);
  }
  #hand(id: string): void {
    if (!this.up || this.#waiting.get(id)?.held) return;
    this.#turns.push(id);
    if (!this.#pausing) this.#next();
  }
  #next(): void {
    let id = this.#turns.shift();
    while (id !== undefined && !this.#waiting.has(id)) id = this.#turns.shift();
    this.#pausing = id !== undefined;
    if (id === undefined) return;
    this.#send(id);
    setTimeout(() => this.#next(), GAP_MS);
  }
  #send(id: string): void {
    const one = this.#waiting.get(id);
    const socket = this.#socket;
    if (!one || !this.up || !socket) return;
    // Its timer can be late, on a machine that slept.
    if (one.until <= this.#parts.now()) return this.#expire(id);
    if (one.tries >= MAX_TRIES) return this.#giveUp(id);
    one.tries += 1;
    one.left = true;
    socket.send(one.frame);
    setTimeout(() => {
      if (this.#waiting.has(id) && this.#socket === socket) socket.close(4_000);
    }, TAKEN_MS).unref();
  }

  /** Runs until `stop`, or until another listener has taken this one's place: then true. */
  async run(): Promise<boolean> {
    const { log, pause, random } = this.#parts;
    let tries = 0;
    while (!this.#stopped) {
      const { code, wasUp } = await this.#connection();
      if (this.#stopped) return false;
      tries = wasUp ? 1 : tries + 1;
      log(`The service's connection ended (${code ?? 0}).`);
      // The two would take it from each other for ever.
      if (code === REPLACED) return true;
      const longest = Math.min(LONGEST_WAIT_MS, 1_000 * 2 ** Math.min(tries, 6));
      await pause(longest * (0.5 + random() / 2));
    }
    return false;
  }
  stop(): void {
    this.#stopped = true;
    for (const { timer } of this.#waiting.values()) clearTimeout(timer);
    this.#socket?.close(1_000);
  }

  #connection(): Promise<{ code: number | null; wasUp: boolean }> {
    const { call, now, open, origin, sign } = this.#parts;
    const { promise, resolve } = Promise.withResolvers<{ code: number | null; wasUp: boolean }>();
    const socket = open(`${origin.replace(/^http/, "ws")}${LISTENER_PATH}`);
    socket.binaryType = "arraybuffer";
    const files = new Map<string, Incoming>();
    this.#socket = socket;
    let last = now();
    const pings = setInterval(() => {
      if (now() - last > SILENT_MS) return finish(null);
      if (this.up) socket.send(PING);
    }, PING_MS);
    const finish = (code: number | null) => {
      if (this.#socket !== socket) return;
      const wasUp = this.up;
      clearInterval(pings);
      this.#socket = null;
      this.up = false;
      this.#turns.length = 0;
      for (const file of files.values()) file.cut();
      if (socket.readyState < WebSocket.CLOSING) socket.close(4_000);
      resolve({ code, wasUp });
    };
    const send = (frame: FromListener) => {
      if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(frame));
    };
    socket.addEventListener("close", ({ code }) => finish(code));
    socket.addEventListener("error", () => finish(null));
    socket.addEventListener("message", ({ data }) => {
      if (this.#socket !== socket) return;
      last = now();
      if (data instanceof ArrayBuffer) {
        const { id, bytes } = readPiece(new Uint8Array(data));
        // Of one that is over, the last pieces may still be on their way.
        if (files.get(id)?.piece(bytes) === false) finish(null);
        return;
      }
      let frame: Record<string, unknown> | null = null;
      try {
        frame = record(JSON.parse(String(data)));
      } catch {
        // A pong, or nothing the service says.
      }
      if (!frame) return;
      if (frame.t === "hello") {
        const { nonce } = frame;
        // Signed for this service alone, so another one can't use it there.
        if (
          frame.protocol !== CHAT_PROTOCOL ||
          frame.origin !== origin ||
          typeof nonce !== "string"
        )
          return finish(null);
        const signature = sign(listenerSignInText({ origin, nonce }));
        return send({ t: "listener", protocol: CHAT_PROTOCOL, signature });
      }
      if (frame.t === "ready") {
        this.up = true;
        for (const id of [...this.#waiting.keys()]) this.#hand(id);
        return;
      }
      if (!this.up) return;
      if (frame.t === "taken" && typeof frame.id === "string" && this.#waiting.has(frame.id))
        return this.#forget(frame.id);
      if (frame.t === "cut") return files.get(String(frame.id))?.cut();
      if (frame.t !== "call" || typeof frame.id !== "string") return;
      const { id } = frame;
      const asked = callOf(frame.call);
      if (!asked) return send({ t: "answer", id, answer: { ok: false, why: "refused" } });
      if (this.#calls >= MAX_CALLS || (asked.call === "file" && files.size >= MAX_FILES))
        return send({ t: "answer", id, answer: { ok: false, why: "slow-down" } });
      this.#calls += 1;
      this.asked += 1;
      const own =
        asked.call === "file" ? incoming(asked.size, () => send({ t: "more", id })) : null;
      if (own) files.set(id, own);
      void call(asked, own?.body)
        .catch((): CallAnswer => ({ ok: null }))
        .then((answer) => {
          this.#calls -= 1;
          files.delete(id);
          send({ t: "answer", id, answer });
        });
    });
    return promise;
  }
}

// The listener's room at the service: its one socket, what it heard on its way to the person's room,
// and the calls the service asks of it. Nothing of either is kept.
import { CHAT_PROTOCOL, utf8Length } from "@clawtrate/core";
import { engineSigned, randomToken } from "../crypto.ts";
import { CLOSED, SIGN_IN_MS, type RoomSocket } from "../engine-room.ts";
import { MINUTE, minuteLimit } from "../room.ts";
import type { HeardFileSend, ListenerPort, Parts, RoomHost } from "../room.ts";
import { record, type CallAnswer } from "../slack.ts";
import {
  callOf,
  deletedId,
  deletedOf,
  heardOf,
  LISTENER_FRAME_MAX_BYTES,
  HEARD_A_MINUTE,
  listenerSignInText,
  MAX_FILES,
  pieceOf,
  PING,
  PONG,
  FILE_PIECE,
  FILE_WINDOW,
  type ListenerCall,
  type ToListener,
} from "./protocol.ts";

/** Longer than the listener itself waits for Discord. */
export const CALL_MS = 12_000;
/** The person waits for their link meanwhile, which needs no server's name. */
const SERVER_MS = 2_000;
/** Longer than a file may take, and how long one piece of it may, from the engine or to Discord. */
const FILE_MS = 6 * MINUTE;
const PIECE_MS = 30_000;
const MAX_UNSIGNED = 4;
const MAX_CALLS = 500;

export class ListenerRoom implements ListenerPort {
  readonly #parts: Parts;
  readonly #host: RoomHost & { sockets(): RoomSocket[] };
  readonly #calls = new Map<string, (answer: CallAnswer) => void>();
  readonly #heard: () => boolean;
  /** Each file on its way, by its call: tells it that another piece may go. */
  readonly #more = new Map<string, () => void>();
  /** What closes each socket that doesn't sign in. */
  readonly #late = new Map<string, () => void>();
  readonly #files = new Set<{ installationId: string; engineId: string; done: Promise<void> }>();

  constructor(parts: Parts, host: RoomHost & { sockets(): RoomSocket[] }) {
    this.#parts = parts;
    this.#host = host;
    this.#heard = minuteLimit(HEARD_A_MINUTE, parts.now);
  }

  opened(socket: RoomSocket): void {
    const now = this.#parts.now();
    const unsigned = this.#host
      .sockets()
      .filter((one) => one.state && !one.state.signed)
      .toSorted((a, b) => a.state!.at - b.state!.at);
    // The oldest ones make room: sockets that never sign in can't keep the listener out.
    for (const one of unsigned.slice(0, Math.max(0, unsigned.length + 1 - MAX_UNSIGNED)))
      one.close(CLOSED.busy, "busy");
    const nonce = randomToken();
    socket.state = { id: randomToken(12), nonce, signed: false, at: now };
    const { origin } = this.#parts.settings;
    this.#frame(socket, { t: "hello", protocol: CHAT_PROTOCOL, origin, nonce });
    // In memory: nothing is written for a socket that may be anyone's.
    const { id } = socket.state;
    const late = this.#host.after(SIGN_IN_MS, () => {
      this.#late.delete(id);
      if (!socket.state?.signed) socket.close(CLOSED.refused, "no sign-in");
    });
    this.#late.set(id, late);
  }

  async message(socket: RoomSocket, data: unknown): Promise<void> {
    if (data === PING) return socket.send(PONG);
    if (typeof data !== "string" || utf8Length(data) > LISTENER_FRAME_MAX_BYTES)
      return socket.close(CLOSED.frame, "frame");
    let frame: Record<string, unknown> | null = null;
    try {
      frame = record(JSON.parse(data));
    } catch {
      // Refused below.
    }
    if (!frame) return socket.close(CLOSED.frame, "frame");
    if (!socket.state?.signed) return this.#signIn(socket, frame);
    if (!this.#isOurs(socket)) return;
    if (frame.t === "answer") {
      const answer = answerOf(frame.answer);
      return void (typeof frame.id === "string" && this.#calls.get(frame.id)?.(answer));
    }
    if (frame.t === "more")
      return void (typeof frame.id === "string" && this.#more.get(frame.id)?.());
    const heard = frame.t === "heard" ? heardOf(frame.message) : null;
    const deleted = frame.t === "deleted" ? deletedOf(frame.message) : null;
    if (!heard && !deleted) return socket.close(CLOSED.frame, "frame");
    // Not taken: the listener sends it again when it comes back.
    if (!this.#heard()) return socket.close(CLOSED.busy, "busy");
    try {
      if (heard) {
        const full = await this.#parts.day.full();
        await this.#parts.installation(`discord:${heard.user}`).discordHeard(heard, full);
      } else if (deleted)
        await this.#parts.installation(`discord:${deleted.user}`).discordDeleted(deleted);
      this.#frame(socket, { t: "taken", id: heard ? heard.id : deletedId(deleted!) });
    } catch {
      this.#parts.log("A message wasn't taken.");
    }
  }

  async #signIn(socket: RoomSocket, frame: Record<string, unknown>): Promise<void> {
    const { state } = socket;
    // One try for each nonce, whatever comes of it.
    if (!state?.nonce) return socket.close(CLOSED.refused, "sign-in");
    socket.state = { ...state, nonce: "" };
    const { discord, origin } = this.#parts.settings;
    const known =
      frame.t === "listener" &&
      frame.protocol === CHAT_PROTOCOL &&
      typeof frame.signature === "string" &&
      discord?.listenerKey !== undefined &&
      (await engineSigned(
        discord.listenerKey,
        frame.signature,
        listenerSignInText({ origin, nonce: state.nonce }),
      ));
    if (!known) return socket.close(CLOSED.refused, "sign-in");
    for (const one of this.#host.sockets())
      if (one.state?.id !== state.id && this.#isOurs(one)) {
        one.state = { ...one.state!, signed: false };
        one.close(CLOSED.replaced, "replaced");
        this.#lost();
      }
    const at = this.#parts.now();
    socket.state = { id: state.id, nonce: "", signed: true, at, listener: this.#signsFor() };
    // Left alone it would keep the room awake for the rest of its time, after each connection.
    this.#late.get(state.id)?.();
    this.#late.delete(state.id);
    this.#frame(socket, { t: "ready" });
  }

  #signsFor(): string {
    const { discord, origin } = this.#parts.settings;
    return `${discord?.listenerKey} ${CHAT_PROTOCOL} ${origin}`;
  }
  /**
   * Whether a listener that signed in is still the one these settings name. The host may hand its
   * socket on to a service with another key. One that isn't hears nothing and is no longer heard.
   */
  #isOurs(socket: RoomSocket): boolean {
    const { state } = socket;
    if (!state?.signed) return false;
    if (state.listener === this.#signsFor()) return true;
    socket.state = { ...state, signed: false };
    socket.close(CLOSED.refused, "sign-in");
    return false;
  }

  closed(socket: RoomSocket): void {
    if (socket.state?.signed) this.#lost();
  }
  /** What came of the calls under way will never be known. */
  #lost(): void {
    for (const settle of [...this.#calls.values()]) settle({ ok: null });
  }

  #frame(socket: RoomSocket, frame: ToListener): boolean {
    try {
      socket.send(JSON.stringify(frame));
      return true;
    } catch {
      return false;
    }
  }

  async call(given: ListenerCall): Promise<CallAnswer> {
    const call = callOf(given);
    if (!call || call.call === "file") return { ok: false, why: "refused" };
    return this.#ask(call, call.call === "server" ? SERVER_MS : CALL_MS).answer;
  }

  #ask(
    call: ListenerCall,
    ms: number,
  ): { answer: Promise<CallAnswer>; id: string; at?: RoomSocket } {
    const id = randomToken(12);
    const busy = { ok: false, why: "slow-down" } as const;
    const at = this.#host.sockets().find((one) => this.#isOurs(one));
    if (!at || this.#calls.size >= MAX_CALLS) return { id, answer: Promise.resolve(busy) };
    const answer = new Promise<CallAnswer>((resolve) => {
      const settle = (given: CallAnswer) => {
        clearTimeout(timer);
        this.#calls.delete(id);
        resolve(given);
      };
      const timer = setTimeout(() => settle({ ok: null }), ms);
      this.#calls.set(id, settle);
      if (!this.#frame(at, { t: "call", id, call })) settle(busy);
    });
    return { answer, id, at };
  }

  /** Side by side, but of one engine or one person only one goes and one more waits for it. */
  async file(given: HeardFileSend, body: ReadableStream<Uint8Array>): Promise<CallAnswer> {
    const { installationId, engineId } = given;
    const before = [...this.#files].filter(
      (one) => one.engineId === engineId || one.installationId === installationId,
    );
    if (before.length > 1 || this.#files.size >= MAX_FILES) return { ok: false, why: "slow-down" };
    const { promise: done, resolve } = Promise.withResolvers<void>();
    const own = { installationId, engineId, done };
    this.#files.add(own);
    try {
      await Promise.all(before.map((one) => one.done));
      return await this.#carry(given, body);
    } finally {
      this.#files.delete(own);
      resolve();
    }
  }
  /** Piece by piece, no faster than the listener hands them on. */
  async #carry(given: HeardFileSend, body: ReadableStream<Uint8Array>): Promise<CallAnswer> {
    const reader = body.getReader();
    const { installationId, engineId, linkId, threadId, name, size } = given;
    let file: string | null = null;
    try {
      const channel = await this.#parts
        .installation(installationId)
        .heardFile(engineId, linkId, threadId);
      if (channel === null) return { ok: false, why: "not-linked" };
      const call = callOf({ call: "file", channel, name, size });
      if (!call) return { ok: false, why: "refused" };
      const { answer, at, id } = this.#ask(call, FILE_MS);
      if (!at) return await answer;
      let over = false;
      let room = FILE_WINDOW;
      let left = size;
      let go = () => {};
      file = id;
      this.#more.set(id, () => {
        room += 1;
        go();
      });
      void answer.then(() => {
        over = true;
        go();
        // Nobody waits for the rest of it.
        void reader.cancel().catch(() => {});
      });
      try {
        while (!over) {
          // An engine that sends no more: what came is too short then, so it is cut.
          const late = setTimeout(() => void reader.cancel().catch(() => {}), PIECE_MS);
          const { done, value } = await reader.read().finally(() => clearTimeout(late));
          if (done && left === 0) break;
          // Shorter or longer than it was said to be: never a part of a file.
          if (done || (left -= value.length) < 0) throw new Error("The file isn't as long.");
          for (let from = 0; from < value.length && !over; from += FILE_PIECE) {
            if (room === 0) {
              const { promise, resolve } = Promise.withResolvers<void>();
              go = resolve;
              const late = setTimeout(resolve, PIECE_MS);
              await promise;
              clearTimeout(late);
              if (room === 0) throw new Error("The listener takes no more.");
            }
            room -= 1;
            at.send(pieceOf(id, value.subarray(from, from + FILE_PIECE)));
          }
        }
      } catch {
        this.#frame(at, { t: "cut", id });
      }
      return await answer;
    } finally {
      if (file !== null) this.#more.delete(file);
      await reader.cancel().catch(() => {});
    }
  }

  async wake(): Promise<void> {
    const now = this.#parts.now();
    for (const socket of this.#host.sockets())
      if (!socket.state?.signed && now - (socket.state?.at ?? 0) >= SIGN_IN_MS)
        socket.close(CLOSED.refused, "no sign-in");
  }
}

const FAILURES = ["permission-missing", "place-gone", "refused", "slow-down", "too-long"] as const;
function answerOf(value: unknown): CallAnswer {
  const answer = record(value);
  if (answer?.ok === true) {
    const { id, name } = record(answer.value) ?? {};
    return { ok: true, value: { id, ...(typeof name === "string" && { name }) } };
  }
  if (answer?.ok !== false) return { ok: null };
  const why = FAILURES.find((one) => one === answer.why) ?? "refused";
  const { retryAfterMs } = answer;
  return {
    ok: false,
    why,
    ...(typeof retryAfterMs === "number" && retryAfterMs > 0 && { retryAfterMs }),
  };
}

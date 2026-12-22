// The listener's room at the service: its one socket, what it heard on its way to the person's room,
// and the calls the service asks of it. Nothing of either is kept.
import { CHAT_PROTOCOL, utf8Length } from "@clawtrate/core";
import { engineSigned, randomToken } from "../crypto.ts";
import { CLOSED, SIGN_IN_MS, type RoomSocket } from "../engine-room.ts";
import { minuteLimit } from "../room.ts";
import type { ListenerPort, Parts, RoomHost } from "../room.ts";
import { record, type CallAnswer } from "../slack.ts";
import {
  callOf,
  heardOf,
  LISTENER_FRAME_MAX_BYTES,
  listenerSignInText,
  PING,
  PONG,
  type ListenerCall,
  type ToListener,
} from "./protocol.ts";

/** Longer than the listener itself waits for Discord. */
export const CALL_MS = 12_000;
const MAX_UNSIGNED = 4;
const MAX_CALLS = 500;
const HEARD_A_MINUTE = 1_200;

export class ListenerRoom implements ListenerPort {
  readonly #parts: Parts;
  readonly #host: RoomHost & { sockets(): RoomSocket[] };
  readonly #calls = new Map<string, (answer: CallAnswer) => void>();
  readonly #heard: () => boolean;

  constructor(parts: Parts, host: RoomHost & { sockets(): RoomSocket[] }) {
    this.#parts = parts;
    this.#host = host;
    this.#heard = minuteLimit(HEARD_A_MINUTE, parts.now);
  }

  opened(socket: RoomSocket): void {
    const now = this.#parts.now();
    const unsigned = this.#host.sockets().filter((one) => one.state && !one.state.signed);
    for (const one of unsigned)
      if (now - (one.state?.at ?? 0) > SIGN_IN_MS) one.close(CLOSED.refused, "no sign-in");
    if (unsigned.length >= MAX_UNSIGNED) return socket.close(CLOSED.busy, "busy");
    const nonce = randomToken();
    socket.state = { id: randomToken(12), nonce, signed: false, at: now };
    const { origin } = this.#parts.settings;
    this.#frame(socket, { t: "hello", protocol: CHAT_PROTOCOL, origin, nonce });
    this.#host.kept.wakeAt(now + SIGN_IN_MS + 1_000);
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
    if (frame.t === "answer") {
      const answer = answerOf(frame.answer);
      return void (typeof frame.id === "string" && this.#calls.get(frame.id)?.(answer));
    }
    const heard = frame.t === "heard" ? heardOf(frame.message) : null;
    if (!heard) return socket.close(CLOSED.frame, "frame");
    // Not taken: the listener sends it again when it comes back.
    if (!this.#heard()) return socket.close(CLOSED.busy, "busy");
    try {
      await this.#parts.installation(`discord:${heard.user}`).discordHeard(heard);
      this.#frame(socket, { t: "taken", id: heard.id });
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
      if (one.state?.signed && one.state.id !== state.id) {
        one.state = { ...one.state, signed: false };
        one.close(CLOSED.replaced, "replaced");
        this.#lost();
      }
    socket.state = { id: state.id, nonce: "", signed: true, at: this.#parts.now() };
    this.#frame(socket, { t: "ready" });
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
    if (!call) return { ok: false, why: "refused" };
    const socket = this.#host.sockets().find((one) => one.state?.signed);
    if (!socket || this.#calls.size >= MAX_CALLS) return { ok: false, why: "slow-down" };
    const id = randomToken(12);
    return new Promise((resolve) => {
      const settle = (answer: CallAnswer) => {
        clearTimeout(timer);
        this.#calls.delete(id);
        resolve(answer);
      };
      const timer = setTimeout(() => settle({ ok: null }), CALL_MS);
      this.#calls.set(id, settle);
      if (!this.#frame(socket, { t: "call", id, call })) settle({ ok: false, why: "slow-down" });
    });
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
  if (answer?.ok === true) return { ok: true, value: { id: record(answer.value)?.id } };
  if (answer?.ok !== false) return { ok: null };
  const why = FAILURES.find((one) => one === answer.why) ?? "refused";
  const { retryAfterMs } = answer;
  return {
    ok: false,
    why,
    ...(typeof retryAfterMs === "number" && retryAfterMs > 0 && { retryAfterMs }),
  };
}

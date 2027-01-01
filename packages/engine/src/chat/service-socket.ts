// The one connection an engine opens to the channel service (#4187), and only while it has a link
// there or one is being made: any other engine never contacts it. The engine shows who it is with
// its own key, over the service's address too, so what it signs for one address is good at no other.
import {
  CHAT_FRAME_MAX_BYTES,
  CHAT_OUTDATED,
  CHAT_PROTOCOL,
  chatEnginePath,
  chatSignInText,
  type ChatAnswer,
  type ChatCall,
  type ChatDelivery,
  type ChatGot,
  type ChatHere,
  type ChatLate,
  type ChatPlaceSeen,
  type ChatDeclined,
  type ChatReadOver,
  type ChatReady,
  type ChatRevoked,
  type ChatUnrevoked,
} from "@clawtrate/core/chat-service";
import { networkInterfaces } from "node:os";
import { WebSocket, type RawData } from "ws";
import type { ServerClock } from "../server.ts";
import { stable } from "./chat.ts";
import type { ChatKey } from "./service-key.ts";

/** The address answers, says hello and takes the sign-in within this, or it is dialled again. */
export const CHAT_DIAL_MS = 10_000;
/** A service not heard from this long, its answers to pings included, is gone. */
export const CHAT_SILENT_MS = 45_000;
export const CHAT_PING_MS = 15_000;
/** The wait before dialling again doubles from this to that. */
export const CHAT_RETRY_FIRST_MS = 1_000;
export const CHAT_RETRY_MAX_MS = 60_000;
/** The longest wait once the service answers and doesn't take the sign-in: each try costs it work. */
export const CHAT_REFUSED_MAX_MS = 10 * 60_000;
/** The shortest wait once the service says that this engine is too old: only an update helps. */
export const CHAT_OUTDATED_MS = 60 * 60_000;
/** A connection has to last this long before the next cut starts the waits from the first again. */
export const CHAT_STEADY_MS = 30_000;
/** How often it looks whether the computer slept or its network changed. */
export const CHAT_LOOK_MS = 5_000;
/** A call with no answer by then has none. */
export const CHAT_CALL_MS = 60_000;
/** The most links a service may name at a sign-in. */
const LINKS_MAX = 1_000;
const HEARD: ReadonlySet<unknown> = new Set([
  "event",
  "place",
  "late",
  "revoked",
  "unrevoked",
  "read-over",
  "declined",
]);

type Body<T> = T extends { t: "call"; id: string } ? Omit<T, "t" | "id"> : never;
export type ChatCallBody = Body<ChatCall>;
/** What comes from the service by itself, once it is there. */
export type ChatHeard =
  | ChatDelivery
  | ChatPlaceSeen
  | ChatLate
  | ChatRevoked
  | ChatUnrevoked
  | ChatReadOver
  | ChatDeclined;
/** What the service says at a sign-in that the engine goes by. */
export type ChatReadyHeard = Pick<
  ChatReady,
  "at" | "links" | "ended" | "stopped" | "late" | "requests" | "reads" | "reading"
>;
/** `unsent`: nothing left this engine. `lost`: it may have arrived, and no answer to it came. */
export type ChatCallResult = ChatAnswer | "unsent" | "lost";

export interface ChatSocketOptions {
  origin: string;
  /** Read only once there is something to connect for. */
  key: () => ChatKey;
  clock: ServerClock;
  /** Whether there is a link, one being made or ended, or word of an ended one to wait for. */
  wanted: () => boolean;
  /** What the service has of this engine, before anything else on a new connection. */
  ready: (ready: ChatReadyHeard) => void;
  heard: (frame: ChatHeard) => void;
  /** It can be reached now, or no longer, or it says that this engine is too old. */
  changed: () => void;
  log?: ((line: string) => void) | undefined;
  /** What the computer's network looks like; another answer than the last means it changed. */
  network?: () => string;
}

const networkNow = (): string =>
  Object.entries(networkInterfaces())
    .flatMap(([name, all]) => (all ?? []).map((each) => `${name} ${each.internal} ${each.address}`))
    .filter((each) => !each.includes(" true "))
    .sort()
    .join("\n");

function frameOf(data: RawData, binary: boolean): Record<string, unknown> | undefined {
  if (binary) return undefined;
  try {
    const frame: unknown = JSON.parse(String(data));
    return typeof frame === "object" && frame !== null && !Array.isArray(frame)
      ? (frame as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

export class ChatSocket {
  readonly #options: ChatSocketOptions;
  readonly #calls = new Map<string, (result: ChatCallResult) => void>();
  readonly #waiting = new Set<(ready: boolean) => void>();
  readonly #network: () => string;
  #socket: WebSocket | undefined;
  #on = false;
  #closed = false;
  #wait = CHAT_RETRY_FIRST_MS;
  /** Whether the service was there the last time, and this engine never got in. */
  #refused = false;
  /** Whether the service said that this engine is too old, and hasn't taken it since. */
  #outdated = false;
  #retry: (() => void) | undefined;
  #look: (() => void) | undefined;
  #heard = 0;
  #pinged = 0;
  #proved: number | undefined;
  #since = 0;
  #calling = 0;

  constructor(options: ChatSocketOptions) {
    this.#options = options;
    this.#network = options.network ?? networkNow;
  }

  /** Whether the service has taken this engine's sign-in and is still there. */
  get reachable(): boolean {
    return this.#on;
  }

  /** Whether this engine has to be updated before the service takes it. */
  get outdated(): boolean {
    return this.#outdated;
  }

  /**
   * When the service surely had this engine last, by this computer's clock: as it signed in, or as
   * the last ping that was answered went out. The answer itself may be read only after a sleep.
   */
  get proved(): number | undefined {
    return this.#proved;
  }

  /** Connects when there is something to connect for, and leaves when there no longer is. */
  update(): void {
    if (this.#closed) return;
    if (!this.#options.wanted()) return this.#leave((socket) => socket.close());
    if (this.#look === undefined) this.#watch(this.#options.clock.now(), this.#network());
    if (this.#socket === undefined && this.#retry === undefined) this.#dial();
  }

  /** Dials now instead of at the end of the wait. */
  retry(): void {
    this.#wait = CHAT_RETRY_FIRST_MS;
    if (this.#socket !== undefined) return;
    this.#retry?.();
    this.#retry = undefined;
    this.update();
  }

  close(): void {
    this.#leave((socket) => socket.terminate());
    this.#closed = true;
  }

  /** `end` closes the connection: at once, or once what was sent on it has gone. */
  #leave(end: (socket: WebSocket) => void): void {
    this.#look?.();
    this.#look = undefined;
    this.#retry?.();
    this.#retry = undefined;
    this.#wait = CHAT_RETRY_FIRST_MS;
    this.#outdated = false;
    const socket = this.#socket;
    if (socket !== undefined) {
      this.#gone(socket);
      end(socket);
    }
    for (const wait of this.#waiting) wait(false);
  }

  /** Whether the service can be reached within `ms`: true at once when it can now. */
  within(ms: number): Promise<boolean> {
    if (this.#on) return Promise.resolve(true);
    if (this.#closed || ms <= 0) return Promise.resolve(false);
    return new Promise((resolve) => {
      const done = (ready: boolean): void => {
        cancel();
        this.#waiting.delete(done);
        resolve(ready);
      };
      const cancel = this.#options.clock.after(ms, () => done(false));
      this.#waiting.add(done);
    });
  }

  /**
   * Sends one call. `settled` is told once what became of it, in the order the service's frames
   * came: before anything that came after the answer is read.
   */
  call(body: ChatCallBody, settled: (result: ChatCallResult) => void): void {
    const id = String(++this.#calling);
    const text = JSON.stringify({ t: "call", id, ...body });
    if (!this.#on || Buffer.byteLength(text) > CHAT_FRAME_MAX_BYTES) return settled("unsent");
    const cancel = this.#options.clock.after(CHAT_CALL_MS, () => this.#answered(id, "lost"));
    this.#calls.set(id, (result) => {
      cancel();
      settled(result);
    });
    this.#socket!.send(text);
  }

  ask(body: ChatCallBody): Promise<ChatCallResult> {
    return new Promise((resolve) => this.call(body, resolve));
  }

  got(got: ChatGot): void {
    if (this.#on) this.#socket!.send(JSON.stringify(got));
  }

  #answered(id: string, result: ChatCallResult): void {
    const settled = this.#calls.get(id);
    this.#calls.delete(id);
    settled?.(result);
  }

  /**
   * A sleep shows as time that passed with no look in it, and a clock that was set back as one that
   * reads less than at the last look. What the service said of its own time is wrong from then on.
   */
  #watch(last: number, network: string): void {
    const { clock } = this.#options;
    this.#look = clock.after(CHAT_LOOK_MS, () => {
      const [now, networkThen] = [clock.now(), this.#network()];
      this.#watch(now, networkThen);
      const socket = this.#socket;
      if (socket !== undefined && this.#on) {
        if (this.#slept(socket, now)) return;
        if (now < last) return this.#again(socket);
        if (now - this.#pinged >= CHAT_PING_MS || networkThen !== network) {
          this.#pinged = now;
          socket.ping(String(now));
        }
      } else if (
        // Neither makes an engine that is too old a newer one.
        !this.#outdated &&
        (now - last >= 3 * CHAT_LOOK_MS || networkThen !== network)
      )
        this.retry();
    });
  }

  /**
   * Whether nothing was heard for so long that the line is dead, or that this clock was put forward.
   * Then it is cut. Asked before each frame is heard too, or that one would hide it from the look.
   */
  #slept(socket: WebSocket, now: number): boolean {
    if (!this.#on || now - this.#heard < CHAT_SILENT_MS) return false;
    this.#again(socket);
    return true;
  }
  /** Cuts it, and dials soon. */
  #again(socket: WebSocket): void {
    this.#wait = CHAT_RETRY_FIRST_MS;
    this.#cut(socket);
  }

  #dial(): void {
    const { clock, origin } = this.#options;
    let key: ChatKey;
    try {
      key = this.#options.key();
    } catch {
      this.#options.log?.("The channel service's key can't be used.");
      return this.#later();
    }
    const socket = new WebSocket(
      `${origin.replace(/^http/, "ws")}${chatEnginePath(key.engineId)}`,
      {
        handshakeTimeout: CHAT_DIAL_MS,
        maxPayload: CHAT_FRAME_MAX_BYTES,
        perMessageDeflate: false,
      },
    );
    this.#socket = socket;
    this.#refused = false;
    socket.on("open", () => (this.#refused = this.#socket === socket));
    const late = clock.after(CHAT_DIAL_MS, () => this.#cut(socket));
    let signed = false;
    // Every failure also closes the socket, which is where each is handled.
    socket.on("error", () => {});
    socket.on("close", (code) => {
      late();
      const told = code === CHAT_OUTDATED && this.#socket === socket && !this.#outdated;
      if (told) this.#outdated = true;
      this.#gone(socket);
      if (told) this.#options.changed();
    });
    socket.on("pong", (sent) => {
      if (this.#socket !== socket) return;
      const now = clock.now();
      if (this.#on) this.#proved = Math.max(this.#proved!, Number(String(sent)) || 0);
      if (!this.#slept(socket, now)) this.#heard = now;
    });
    socket.on("message", (data, binary) => {
      if (this.#socket !== socket) return;
      const now = clock.now();
      if (this.#slept(socket, now)) return;
      this.#heard = now;
      const frame = frameOf(data, binary);
      if (frame === undefined) return this.#cut(socket);
      if (this.#on) {
        // A service keeps to what it knows of this engine's version, so another frame is newer.
        if (HEARD.has(frame.t)) this.#options.heard(frame as unknown as ChatHeard);
        // Whether this engine is still there: answered with the same.
        else if (frame.t === "here") socket.send(JSON.stringify({ t: "here" } satisfies ChatHere));
        else if (frame.t === "answer")
          this.#answered(String(frame.id), frame as unknown as ChatAnswer);
        return;
      }
      if (!signed) {
        const { nonce, protocol, t } = frame;
        if (
          t !== "hello" ||
          // A newer service decides itself whether it goes on speaking this version.
          !(typeof protocol === "number" && protocol >= CHAT_PROTOCOL) ||
          frame.origin !== origin ||
          typeof nonce !== "string" ||
          !/^[\w-]{22,128}$/.test(nonce)
        )
          return this.#cut(socket);
        signed = true;
        const signature = key.sign(chatSignInText({ origin, nonce }));
        const answer = { t: "engine", protocol: CHAT_PROTOCOL, key: key.key, signature };
        return socket.send(JSON.stringify(answer));
      }
      const { at, ended, late: givenUp, links, reading, reads, requests, stopped } = frame;
      if (
        frame.t !== "ready" ||
        frame.engineId !== key.engineId ||
        typeof at !== "number" ||
        !Array.isArray(links) ||
        links.length > LINKS_MAX ||
        !links.every(stable) ||
        !Array.isArray(ended) ||
        ended.length > LINKS_MAX ||
        !Array.isArray(stopped)
      )
        return this.#cut(socket);
      late();
      this.#on = true;
      this.#refused = false;
      this.#outdated = false;
      if (this.#wait > CHAT_RETRY_MAX_MS) this.#wait = CHAT_RETRY_FIRST_MS;
      this.#since = this.#pinged = clock.now();
      this.#options.ready({
        ...{ at, links, ended, stopped, late: Array.isArray(givenUp) ? givenUp : [] },
        requests: Array.isArray(requests) ? requests : [],
        ...(reads === true && { reads, reading: Array.isArray(reading) ? reading : [] }),
      } as ChatReadyHeard);
      this.#proved = clock.now();
      for (const wait of this.#waiting) wait(true);
      this.#options.changed();
    });
  }

  #cut(socket: WebSocket): void {
    this.#gone(socket);
    socket.terminate();
  }

  /** The connection is over, once: what was asked on it has no answer any more. */
  #gone(socket: WebSocket): void {
    if (this.#socket !== socket) return;
    const was = this.#on;
    this.#socket = undefined;
    this.#on = false;
    if (was && this.#options.clock.now() - this.#since >= CHAT_STEADY_MS)
      this.#wait = CHAT_RETRY_FIRST_MS;
    for (const id of [...this.#calls.keys()]) this.#answered(id, "lost");
    if (was) this.#options.changed();
    if (this.#look !== undefined) this.#later();
  }

  #later(): void {
    // A little apart, so the engines a service let go of don't all come back together.
    const most = this.#refused ? CHAT_REFUSED_MAX_MS : CHAT_RETRY_MAX_MS;
    const wait = this.#outdated
      ? CHAT_OUTDATED_MS * (1 + Math.random() / 4)
      : Math.min(this.#wait, most) * (0.75 + Math.random() / 4);
    this.#wait = Math.min(this.#wait * 2, most);
    this.#retry = this.#options.clock.after(wait, () => {
      this.#retry = undefined;
      this.update();
    });
  }
}

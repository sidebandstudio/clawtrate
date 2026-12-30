// Discord's gateway, as Discord documents it: one connection that stays open, with heartbeats. A cut
// one is resumed, and then Discord sends everything that was missed. A session Discord has ended is
// begun anew, no more often than it allows.
import { snowflake } from "./protocol.ts";
import type { GatewayAddress } from "./posts.ts";
import { record } from "../slack.ts";

/** Messages in servers and direct messages. Without the permission for message content Discord
 * leaves the text empty unless a message mentions the app or is written to it. */
const INTENTS = (1 << 9) | (1 << 12);
/** Discord will never take this app this way, so trying again would only use up its sessions. */
const FINAL = new Set([4004, 4010, 4011, 4012, 4013, 4014]);
/** The session is gone, so a new one is needed. */
const NEW_SESSION = new Set([4003, 4007, 4009]);
/** Any code but 1000 and 1001 keeps the session for a few minutes. */
const KEEP = 4_000;
const HELLO_MS = 20_000;
/** Discord gives an app 1,000 new sessions a day, and takes its login away after that. */
const SPARE_SESSIONS = 50;
const LONGEST_WAIT_MS = 60_000;
/** Connections in a row that Discord never greeted: its address for the session may be gone. */
const MAX_SILENT = 5;
/** A connection that lasted this long was a good one. */
const GOOD_MS = 60_000;

export interface Session {
  id: string;
  url: string;
  seq: number;
  /** The app's own user. */
  me: string;
}
export interface GatewayParts {
  login: string;
  address(): Promise<GatewayAddress | "refused" | null>;
  open(url: string): WebSocket;
  pause(ms: number): Promise<unknown>;
  random(): number;
  now(): number;
  log(line: string): void;
  /** A session to go on with, from before this program started. */
  session: Session | null;
  /** `session.seq` is the message's own number. Discord may send one again after a cut. */
  message(raw: Record<string, unknown>, session: Session): void;
  /** One was deleted, `session.seq` as above. Discord gives its id, and not whose it was. */
  deleted(id: string, session: Session): void;
  /** All that was missed has come, so a message heard before this has its deletion here too. */
  caughtUp(): void;
}

type Next = "resume" | "new" | "stop";

/** Discord's own host for the gateway: the login goes nowhere else. */
export function gatewayUrl(value: string): string | null {
  const url = URL.parse(value);
  if (url?.protocol !== "wss:" || !/(^|\.)discord\.gg$/.test(url.hostname) || url.port) return null;
  return `wss://${url.hostname}/?v=10&encoding=json`;
}

export class Gateway {
  readonly #parts: GatewayParts;
  #session: Session | null;
  #socket: WebSocket | null = null;
  #stopped = false;
  #silent = 0;
  /** The session's address had its one more try, with Discord there to answer. */
  #lastTry = false;
  /** Discord has answered on this connection. */
  up = false;

  constructor(parts: GatewayParts) {
    this.#parts = parts;
    this.#session = parts.session;
  }
  get session(): Session | null {
    return this.#session;
  }

  /** Runs until `stop`, or until Discord says that it is of no use: then the reason, a number. */
  async run(): Promise<number | null> {
    const { log, now, pause, random } = this.#parts;
    let tries = 0;
    while (!this.#stopped) {
      const url = await this.#address();
      if (typeof url === "number") return url;
      if (this.#stopped) return null;
      const began = now();
      const code = url === null ? null : await this.#connection(url);
      if (typeof code === "number" && FINAL.has(code)) return code;
      if (this.#stopped) return null;
      if (now() - began >= GOOD_MS) tries = 0;
      else tries += 1;
      if (tries > 1) log(`Discord's connection ended again (${tries}).`);
      const longest = Math.min(LONGEST_WAIT_MS, 1_000 * 2 ** Math.min(tries, 6));
      await pause(longest * (0.5 + random() / 2));
    }
    return null;
  }
  /** Leaves the session open, for the program that starts next. */
  stop(): void {
    this.#stopped = true;
    this.#socket?.close(KEEP);
  }

  /** Where to connect. Null when it can't be known now, and a number when it is of no use. */
  async #address(): Promise<string | null | number> {
    const again = this.#session && (gatewayUrl(this.#session.url) ?? this.#forget());
    if (again && this.#silent < MAX_SILENT) return again;
    const found = await this.#parts.address();
    if (found === "refused") return 4004;
    if (found === null) return null;
    // Until now this machine itself may have been cut off, and the session still holds what was said.
    if (again && !this.#lastTry) {
      this.#lastTry = true;
      return again;
    }
    if (found.remaining <= SPARE_SESSIONS) {
      this.#parts.log("Discord allows no new session for now.");
      await this.#parts.pause(Math.max(found.resetAfterMs, LONGEST_WAIT_MS));
      return null;
    }
    if (again) this.#forget();
    return gatewayUrl(found.url);
  }
  #isUp(): void {
    this.up = true;
    this.#parts.caughtUp();
  }
  #forget(): null {
    this.#session = null;
    return null;
  }

  /** One connection from beginning to end, and the code Discord closed it with. */
  #connection(url: string): Promise<number | null> {
    const { login, open, random } = this.#parts;
    const { promise, resolve } = Promise.withResolvers<number | null>();
    const socket = open(url);
    this.#socket = socket;
    this.#silent += 1;
    let beat: ReturnType<typeof setTimeout> | undefined;
    let answered = true;
    let over = false;
    const send = (op: number, d: unknown) => {
      if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ op, d }));
    };
    const finish = (next: Next, code: number | null = null) => {
      if (over) return;
      over = true;
      this.up = false;
      clearTimeout(beat);
      clearTimeout(late);
      if (next === "new") this.#session = null;
      if (socket.readyState < WebSocket.CLOSING) socket.close(KEEP);
      this.#socket = null;
      resolve(code);
    };
    const late = setTimeout(() => finish("resume"), HELLO_MS);
    const heartbeat = () => send(1, this.#session?.seq ?? null);
    const beats = (every: number, first: number) => {
      beat = setTimeout(() => {
        // Nothing came back since the last one: the connection is dead, whatever it looks like.
        if (!answered) return finish("resume");
        answered = false;
        heartbeat();
        beats(every, every);
      }, first);
    };

    socket.addEventListener("close", ({ code }) =>
      finish(NEW_SESSION.has(code) ? "new" : "resume", code),
    );
    socket.addEventListener("error", () => finish("resume"));
    socket.addEventListener("message", ({ data }) => {
      if (over) return;
      let frame: Record<string, unknown> | null = null;
      try {
        frame = record(JSON.parse(String(data)));
      } catch {
        // Discord sends nothing else, so this one says nothing.
      }
      if (!frame) return;
      const { op, d, s, t } = frame;
      if (op === 10) {
        const every = Number(record(d)?.heartbeat_interval);
        if (!(every > 0)) return finish("resume");
        clearTimeout(late);
        this.#silent = 0;
        this.#lastTry = false;
        beats(every, every * random());
        const session = this.#session;
        if (session) return send(6, { token: login, session_id: session.id, seq: session.seq });
        const properties = { os: "linux", browser: "clawtrate", device: "clawtrate" };
        return send(2, { token: login, intents: INTENTS, properties });
      }
      if (op === 11) return void (answered = true);
      if (op === 1) return heartbeat();
      if (op === 7) return finish("resume");
      if (op === 9) return finish(d === true ? "resume" : "new");
      if (op !== 0) return;
      const given = record(d);
      if (t === "READY") {
        const { session_id: id, resume_gateway_url: again, user } = given ?? {};
        const me = record(user)?.id;
        if (typeof id !== "string" || typeof again !== "string" || !snowflake(me))
          return finish("new");
        this.#session = { id, url: again, seq: Number(s) || 0, me };
        return this.#isUp();
      }
      const session = this.#session;
      if (!session) return;
      const seq = typeof s === "number" ? s : session.seq;
      if (seq > session.seq) this.#session = { ...session, seq };
      if (t === "RESUMED") return this.#isUp();
      if (t === "MESSAGE_CREATE" && given) this.#parts.message(given, { ...session, seq });
      if (t === "MESSAGE_DELETE" && snowflake(given?.id))
        this.#parts.deleted(given.id, { ...session, seq });
    });
    return promise;
  }
}

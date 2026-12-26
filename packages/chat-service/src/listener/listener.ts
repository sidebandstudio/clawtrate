// The listener whole: Discord's gateway on one side, the service on the other.
import { Gateway, type Session } from "./gateway.ts";
import { DAY, MINUTE, minuteLimit } from "../room.ts";
import { LINES } from "../words.ts";
import { heardIn, rolesIn } from "./heard.ts";
import { ServiceLink } from "./link.ts";
import { createPosts } from "./posts.ts";
import type { Deleted } from "./protocol.ts";

/** Of one person: more than a link takes, and few enough that nobody holds up the others. */
const HEARD_A_MINUTE = 40;
/**
 * Also of one person. The service has a limit of its own, which commands and presses count toward
 * too (`EVENTS_A_DAY`). This one is lower, and also bounds what someone without a link costs.
 */
export const HEARD_A_DAY = 100;
const LOGIN_REFUSED = 4004;
/** A question may wait at the service for its computer nearly this long. */
const DELETED_MS = 3 * MINUTE;

export interface ListenerParts {
  origin: string;
  login: string;
  sign(text: string): string;
  open(url: string): WebSocket;
  fetch: typeof fetch;
  pause(ms: number): Promise<unknown>;
  random(): number;
  now(): number;
  /** Fixed lines and numbers alone. */
  log(line: string): void;
  session: Session | null;
}

export interface Listener {
  /** Ends when `stop` was called, or with Discord's number for why it is of no use. */
  done: Promise<number | null>;
  stop(): void;
  /** Where the next start may go on, so that nothing the service hasn't taken is passed over. */
  session(): Session | null;
  health(): string;
}

export function startListener(parts: ListenerParts): Listener {
  const { login, log, now, open, pause, random } = parts;
  let refused = false;
  const posts = createPosts({
    login,
    origin: parts.origin,
    fetch: parts.fetch,
    now,
    refused() {
      refused = true;
      gateway.stop();
    },
  });
  /** Discord's own numbers of the messages the service hasn't taken yet. */
  const untaken = new Map<string, { seq: number; session: string }>();
  /** Whose each new message is, by ids alone: Discord doesn't say that of one that is deleted. */
  const recent = new Map<string, Deleted & { at: number }>();
  let heard = 0;
  const thisMinute = minuteLimit(HEARD_A_MINUTE, now);
  const today = minuteLimit(HEARD_A_DAY, now, DAY);
  /**
   * In Discord's list the role it made for the app stands beside the app, under the same name.
   * Whoever picks that one asks nobody. An hour of its own: what they read next still goes out. With
   * the message's id Discord posts it once, also when that comes again after a restart.
   */
  const pickedRole = async (raw: Record<string, unknown>, me: string): Promise<void> => {
    const named = rolesIn(raw);
    if (!named || !named.roles.includes((await posts.ownRole(named.server, me)) ?? "")) return;
    const { channel, id: nonce, user } = named;
    const content = LINES.pickApp();
    await posts.call({ call: "post", channel, content, hourly: `role ${user}`, nonce });
  };
  const link = new ServiceLink({
    origin: parts.origin,
    sign: parts.sign,
    open,
    pause,
    random,
    now,
    log,
    call: (call, file) => posts.call(call, file),
    done: (id) => void untaken.delete(id),
  });
  const gateway = new Gateway({
    login,
    address: () => posts.gateway(),
    open,
    pause,
    random,
    now,
    log,
    session: parts.session,
    message(raw, session) {
      const message = heardIn(raw, session.me);
      if (!message) return void pickedRole(raw, session.me).catch(() => {});
      const { channel, server, user } = message;
      const soon = thisMinute(user);
      if (!soon || !today(user)) {
        const content = soon && server === null ? LINES.today() : LINES.serverCouldnt();
        return void posts.call({ call: "post", channel, content, hourly: user });
      }
      heard += 1;
      untaken.set(message.id, { seq: session.seq, session: session.id });
      for (const [id, { at }] of recent) {
        if (at + DELETED_MS > now()) break;
        recent.delete(id);
      }
      recent.set(message.id, { id: message.id, user, channel, server, at: now() });
      link.hear(message);
    },
    deleted(id) {
      const { at = -Infinity, ...message } = recent.get(id) ?? {};
      recent.delete(id);
      if ("id" in message && at + DELETED_MS > now()) link.takeBack(message as Deleted);
    },
  });
  const linked = link.run();
  const done = gateway.run().then(async (why) => {
    link.stop();
    await linked;
    return refused ? LOGIN_REFUSED : why;
  });
  return {
    done,
    stop() {
      gateway.stop();
      link.stop();
    },
    session() {
      const { session } = gateway;
      if (!session) return null;
      const first = [...untaken.values()]
        .filter((one) => one.session === session.id)
        .reduce((least, one) => Math.min(least, one.seq), Infinity);
      return { ...session, seq: Math.min(session.seq, first - 1) };
    },
    health: () =>
      [
        `discord=${Number(gateway.up)}`,
        `service=${Number(link.up)}`,
        `heard=${heard}`,
        `asked=${link.asked}`,
        `waiting=${link.waiting}`,
        `dropped=${link.dropped}`,
        `megabytes=${Math.round(process.memoryUsage().rss / 1024 / 1024)}`,
      ].join(" "),
  };
}

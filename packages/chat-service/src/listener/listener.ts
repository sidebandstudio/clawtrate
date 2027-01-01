// The listener whole: Discord's gateway on one side, the service on the other.
import { Gateway, type Session } from "./gateway.ts";
import { DAY, MINUTE, minuteLimit } from "../room.ts";
import { LINES } from "../words.ts";
import { heardIn, rolesIn } from "./heard.ts";
import { DELETED_MS, ServiceLink } from "./link.ts";
import { createPosts } from "./posts.ts";
import { deletedId, madeAt, type Deleted } from "./protocol.ts";

/** Of one person: more than a link takes, and few enough that nobody holds up the others. */
const HEARD_A_MINUTE = 40;
/**
 * Also of one person. The service has a limit of its own, which commands and presses count toward
 * too (`EVENTS_A_DAY`). This one is lower, and also bounds what someone without a link costs.
 */
export const HEARD_A_DAY = 100;
const LOGIN_REFUSED = 4004;

/** Whose a message is, and when it was written. */
export type Recent = Deleted & { at: number };
/** Where the next start goes on. Ids, numbers, times and Discord's own address, never a word. */
export interface Resume extends Session {
  /** Discord's number of the last thing it said. `seq` is the one before what isn't taken yet. */
  seen: number;
  /** For as long as each can be taken back. */
  recent: Recent[];
}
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
  session: Resume | null;
}

export interface Listener {
  /**
   * Ends when `stop` was called, with Discord's number for why it is of no use, or once another
   * listener has taken its place.
   */
  done: Promise<number | "replaced" | null>;
  stop(): void;
  /** Where the next start may go on, so that nothing the service hasn't taken is passed over. */
  session(): Resume | null;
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
  /** Discord's own numbers of the messages and deletions the service hasn't taken yet. */
  const untaken = new Map<string, { seq: number; session: string }>();
  /** Whose each new message is, by ids alone: Discord doesn't say that of one that is deleted. */
  const recent = new Map<string, Recent>();
  // Either way: a clock can be set back too.
  const isRecent = ({ at }: Recent, time = now()) => Math.abs(time - at) < DELETED_MS;
  /** What is said of a message once all that was missed has come: it may be deleted already. */
  const unsaid = new Map<string, () => void>();
  const say = (id: string, line: () => void) => void (gateway.up ? line() : unsaid.set(id, line));
  let heard = 0;
  const thisMinute = minuteLimit(HEARD_A_MINUTE, now);
  const today = minuteLimit(HEARD_A_DAY, now, DAY);
  /**
   * In Discord's list the role it made for the app stands beside the app, under the same name.
   * Whoever picks that one asks nobody. An hour of its own: what they read next still goes out. With
   * the message's id Discord posts it once, also when that comes again after a restart.
   */
  const pickedRole = async (
    { channel, id: nonce, roles, server, user }: NonNullable<ReturnType<typeof rolesIn>>,
    me: string,
  ): Promise<void> => {
    if (!roles.includes((await posts.ownRole(server, me)) ?? "")) return;
    const content = LINES.pickApp();
    await posts.call({ call: "post", channel, content, hourly: `role ${user}`, nonce });
  };
  /** One that nobody answers, and nobody else says so. Discord posts it once. */
  const couldnt = ({ channel, id: nonce, user }: Deleted): void => {
    const content = LINES.serverCouldnt();
    void posts.call({ call: "post", channel, content, hourly: user, nonce });
  };
  const link = new ServiceLink({
    origin: parts.origin,
    sign: parts.sign,
    open,
    pause,
    random,
    now,
    log,
    call: (call, file) =>
      posts.call(
        // An hour of its own, as above: a hint is no answer, and a failure after it is still said.
        call.call === "post" && call.hourly && call.content === LINES.askQuestion()
          ? { ...call, hourly: `hint ${call.hourly}` }
          : call,
        file,
      ),
    done: (id) => void untaken.delete(id),
    late(id) {
      const message = recent.get(id);
      if (message) say(id, () => couldnt(message));
    },
  });
  // Read once: nothing here keeps the list itself.
  const { session } = parts;
  const before = { id: session?.id, seen: session?.seen ?? 0 };
  for (const one of session?.recent ?? []) recent.set(one.id, one);
  const gateway = new Gateway({
    login,
    address: () => posts.gateway(),
    open,
    pause,
    random,
    now,
    log,
    session: session && { id: session.id, url: session.url, seq: session.seq, me: session.me },
    message(raw, session) {
      const message = heardIn(raw, session.me);
      if (!message) {
        const named = rolesIn(raw);
        if (named) say(named.id, () => void pickedRole(named, session.me).catch(() => {}));
        return;
      }
      const { channel, id, server, user } = message;
      const soon = thisMinute(user);
      if (!soon || !today(user)) {
        const content = soon && server === null ? LINES.today() : LINES.serverCouldnt();
        return say(id, () => void posts.call({ call: "post", channel, content, hourly: user }));
      }
      const at = Math.min(now(), madeAt(id));
      // The program before this one had it already, so the service may have it.
      const left = session.id === before.id && session.seq <= before.seen;
      heard += 1;
      untaken.set(id, { seq: session.seq, session: session.id });
      recent.set(id, { id, user, channel, server, at });
      link.hear(message, at, { left, held: !gateway.up });
    },
    caughtUp() {
      for (const line of unsaid.values()) line();
      unsaid.clear();
      link.release();
    },
    deleted(id, { id: session, seq }) {
      unsaid.delete(id);
      const message = recent.get(id);
      if (!message || !isRecent(message)) return;
      const { at, ...ids } = message;
      if (link.takeBack(ids, at)) untaken.set(deletedId(ids), { seq, session });
    },
  });
  const sweep = setInterval(() => {
    const at = now();
    thisMinute.expire(at);
    today.expire(at);
    posts.expire(at);
    for (const [id, message] of recent) if (!isRecent(message, at)) recent.delete(id);
  }, MINUTE);
  const linked = link.run();
  const stop = () => {
    clearInterval(sweep);
    link.stop();
  };
  const stopAll = () => {
    gateway.stop();
    stop();
  };
  const ended = gateway.run().then((why) => {
    stop();
    return refused ? LOGIN_REFUSED : why;
  });
  return {
    // Discord's side may be at rest for hours, and ends by itself then.
    done: linked.then(async (replaced) => {
      if (!replaced) return ended;
      stopAll();
      return "replaced" as const;
    }),
    stop: stopAll,
    session() {
      const { session } = gateway;
      if (!session) return null;
      const first = [...untaken.values()]
        .filter((one) => one.session === session.id)
        .reduce((least, one) => Math.min(least, one.seq), Infinity);
      const time = now();
      return {
        ...session,
        seq: Math.min(session.seq, first - 1),
        // Until Discord has sent it all again, the program before this one had seen more.
        seen: Math.max(session.seq, session.id === before.id ? before.seen : 0),
        recent: [...recent.values()].filter((one) => isRecent(one, time)),
      };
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

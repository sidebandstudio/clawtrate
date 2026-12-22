// The listener whole: Discord's gateway on one side, the service on the other.
import { Gateway, type Session } from "./gateway.ts";
import { minuteLimit } from "../room.ts";
import { heardIn } from "./heard.ts";
import { ServiceLink } from "./link.ts";
import { createPosts } from "./posts.ts";

/** Of one person: more than a link takes, and few enough that nobody holds up the others. */
const HEARD_A_MINUTE = 40;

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
  const posts = createPosts({ login, fetch: parts.fetch, now });
  /** Discord's own numbers of the messages the service hasn't taken yet. */
  const untaken = new Map<string, { seq: number; session: string }>();
  let heard = 0;
  const mayAsk = minuteLimit(HEARD_A_MINUTE, now);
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
      if (!message || !mayAsk(message.user)) return;
      heard += 1;
      untaken.set(message.id, { seq: session.seq, session: session.id });
      link.hear(message);
    },
  });
  const linked = link.run();
  const done = gateway.run().then(async (why) => {
    link.stop();
    await linked;
    return why;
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

// A Node-only proof of how long an account's approval lets one paired device in from away.
// It opens no port, keeps no sign-in and starts no work. No build uses it.
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

/** The longest one answer lasts, counted from when the engine asked. */
const GRANT_MS = 60_000;
/** How long before its answer runs out the engine asks again. */
const LEAD_MS = 5_000;

/** Exactly what was approved. The keys are public. */
export type Link = Readonly<{
  account: string;
  device: string;
  engine: string;
  deviceKey: string;
  engineKey: string;
}>;
/** Final: only a new sign-in or a new approval, with its own access, comes back from these. */
export type Refusal = "signed-out" | "not-approved" | "removed";
export type Status = "open" | "closed" | "unreachable" | Refusal;
export type Answer =
  /** What the directory verified, and how much longer the sign-in and the approval last. */
  | { id: string; link: Link; identityMs: number; approvalMs: number }
  | { refused: Refusal }
  | { retryMs: number };
export type Directory = { check(id: string, link: Link): Promise<Answer> };
export type Connection = { open: boolean; run(work: () => void): boolean };

export function remoteAccess(options: {
  /** Null when nobody signed in. */
  link: Link | null;
  directory: Directory;
  /** The engine's own pairing, asked again at every use. */
  paired: () => boolean;
  /** Never goes back, and counts the time the machine sleeps. */
  clock: { elapsed(): number; after(ms: number, fn: () => void): () => void };
  changed: (status: Status) => void;
}) {
  const { link, directory, paired, clock, changed } = options;
  const connections = new Set<Connection>();
  let status: Status = "closed";
  let ended: Refusal | null = null;
  let wanted = false;
  let asking: string | null = null;
  let failures = 0;
  let until = 0;
  let nextAt = 0;
  let cancelDeadline: () => void = () => {};
  let cancelNext: () => void = () => {};

  function set(next: Status) {
    if (ended && next !== ended) return;
    if (next !== "open") {
      cancelDeadline();
      for (const connection of connections) connection.open = false;
      connections.clear();
    }
    if (next === status) return;
    status = next;
    changed(next);
  }

  function end(why: Refusal) {
    ended ??= why;
    asking = null;
    cancelNext();
    set(ended);
  }

  const expire = () => set(wanted && (asking || failures > 0) ? "unreachable" : "closed");

  /** Checked at every use, so a late timer gives no extra time. */
  function current(): boolean {
    if (status !== "open") return false;
    if (!paired()) end("removed");
    else if (clock.elapsed() >= until) expire();
    else return true;
    return false;
  }

  function ask() {
    if (!link || !wanted || ended || asking) return;
    cancelNext();
    if (!paired()) return end("removed");
    const started = clock.elapsed();
    if (started < nextAt) {
      cancelNext = clock.after(nextAt - started, ask);
      return;
    }
    const id = randomUUID();
    asking = id;
    cancelNext = clock.after(GRANT_MS, () => failed(id, 0));
    directory.check(id, link).then(
      (answer) => answered(id, started, answer),
      () => failed(id, 0),
    );
  }

  function failed(id: string, retryMs: number) {
    if (asking !== id) return;
    asking = null;
    cancelNext();
    nextAt = clock.elapsed() + Math.max(retryMs, Math.min(1_000 * 2 ** failures, GRANT_MS));
    failures += 1;
    // A route that still has time keeps it. Nothing here gives it more.
    if (wanted && !current()) set("unreachable");
    ask();
  }

  function answered(id: string, started: number, answer: Answer) {
    if ("refused" in answer) {
      // A removal counts however late it arrives.
      if (asking === id || answer.refused === "removed") end(answer.refused);
      return;
    }
    if (asking !== id) return;
    if ("retryMs" in answer) return failed(id, answer.retryMs);
    if (!paired()) return end("removed");
    const exact = answer.id === id && isDeepStrictEqual(answer.link, link);
    const life = exact ? Math.min(GRANT_MS, answer.identityMs, answer.approvalMs) : 0;
    const left = started + life - clock.elapsed();
    if (!(left > 0)) return failed(id, 0);
    // If the deadline's timer is late, the old route closes before a new one opens.
    current();
    asking = null;
    cancelNext();
    failures = 0;
    // Nobody is using it any more, so the route keeps the deadline it had.
    if (!wanted) return;
    until = started + life;
    nextAt = started + Math.max(LEAD_MS, life - LEAD_MS);
    cancelDeadline();
    cancelDeadline = clock.after(left, expire);
    set("open");
    ask();
  }

  return {
    /** Ends access at once: a removal the directory sent, or a sign-out on this device. */
    end,
    /** Whether somebody is using this device from away. Only that asks the directory. */
    use(active: boolean) {
      wanted = active;
      if (active) ask();
      else if (!asking) cancelNext();
    },
    /** One more socket on the same approval, with the same deadline. */
    connect(): Connection | null {
      if (!current()) return null;
      const connection: Connection = {
        open: true,
        run(work) {
          if (!connection.open || !current()) return false;
          work();
          return true;
        },
      };
      connections.add(connection);
      return connection;
    },
  };
}

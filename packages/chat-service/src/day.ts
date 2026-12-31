// How much of the host's day everybody has used together, roughly. Once the host's day is over it
// turns every request away and nobody can be told why, so the service stops starting work a little
// earlier. Counting costs little: each instance counts in memory and tells one room a thousandth of
// the day at a time.
import { DAY, MINUTE, type Kept } from "./room.ts";

/**
 * What the host counts: requests to the Worker and to the rooms, the seconds each room is awake, and
 * rows of the rooms' stores.
 */
export interface Used {
  worker: number;
  rooms: number;
  awake: number;
  written: number;
  read: number;
}
const KINDS = ["worker", "rooms", "awake", "written", "read"] as const satisfies (keyof Used)[];

/**
 * A day of Cloudflare's free plan. Its rows written are as many, and its rows read fifty times. Its
 * 13,000 GB-s are a second awake for each request, as it counts 128 MB for a room.
 */
export const DAY_REQUESTS = 100_000;
const READ_FOR_EACH = 50;
/** From this part of any of them on, nothing new is started. */
export const FULL_AT = 0.9;
/** How many times a day each of them is told. */
const PARTS = 1_000;
/** How long an instance believes what it last heard. */
export const ASK_MS = 5 * MINUTE;

const allowance = (kind: keyof Used, requests: number): number =>
  kind === "read" ? requests * READ_FOR_EACH : requests;
/** The host's day begins at midnight UTC. */
export const dayOf = (now: number): number => Math.floor(now / DAY);

export interface DayPort {
  /** Adds to today, and says whether today is used up. */
  report(used: Partial<Used>): Promise<boolean>;
  full(): Promise<boolean>;
}

/** The one room that holds the count. */
export class DayRoom implements DayPort {
  readonly #requests: number;
  readonly #now: () => number;
  readonly #kept: Kept;

  constructor(requests: number, now: () => number, kept: Kept) {
    this.#requests = requests;
    this.#now = now;
    this.#kept = kept;
  }

  #today(): Used & { day: number } {
    const day = dayOf(this.#now());
    const kept = this.#kept.get<Partial<Used> & { day: number }>("today");
    const today = { day, worker: 0, rooms: 0, awake: 0, written: 0, read: 0 };
    if (kept?.day === day) {
      // A counter added during the day can be missing or have already been added to undefined.
      for (const kind of KINDS) {
        const count = kept[kind];
        if (typeof count === "number" && Number.isFinite(count)) today[kind] = count;
      }
    }
    return today;
  }
  async report(used: Partial<Used>): Promise<boolean> {
    const today = this.#today();
    for (const kind of KINDS) today[kind] += used[kind] ?? 0;
    this.#kept.put("today", today);
    return this.full();
  }
  async full(): Promise<boolean> {
    const today = this.#today();
    return KINDS.some((kind) => today[kind] >= FULL_AT * allowance(kind, this.#requests));
  }
}

/**
 * How long one room is awake: while anything it was asked for isn't done, and while a timer of its
 * runs. That counts once, however much goes on at a time. A room rests while it only waits for its
 * alarm or for a socket.
 */
export class Awake {
  readonly #now: () => number;
  readonly #count: (seconds: number) => void;
  #busy = 0;
  #since = 0;

  constructor(now: () => number, count: (seconds: number) => void) {
    this.#now = now;
    this.#count = count;
  }
  #tell(more: 1 | -1): void {
    const now = this.#now();
    if (this.#busy > 0) this.#count(Math.max(0, now - this.#since) / 1_000);
    this.#since = now;
    this.#busy += more;
  }
  async during<T>(work: () => T | Promise<T>): Promise<T> {
    this.#tell(1);
    try {
      return await work();
    } finally {
      this.#tell(-1);
    }
  }
  /** A timer. Gives what stops it. */
  after(ms: number, then: () => void): () => void {
    let stop = (): void => {};
    void this.during(() => new Promise<void>((resolve) => (stop = resolve)));
    const timer = setTimeout(() => {
      stop();
      then();
    }, ms);
    return () => {
      clearTimeout(timer);
      stop();
    };
  }
}

/** One instance's own count, in memory. */
export class DayMeter {
  readonly #requests: number;
  readonly #now: () => number;
  readonly #port: DayPort;
  /**
   * Each begins somewhere before its first part is full. An instance that goes before it could tell
   * anything is then made up for by one that tells early: over many of them the sum is right.
   */
  readonly #counts: Used;
  #heard = { day: 0, at: 0, full: false };

  constructor(requests: number, now: () => number, port: DayPort, random = Math.random) {
    this.#requests = requests;
    this.#now = now;
    this.#port = port;
    const some = (kind: keyof Used) => random() * this.#part(kind);
    this.#counts = {
      worker: some("worker"),
      rooms: some("rooms"),
      awake: some("awake"),
      written: some("written"),
      read: some("read"),
    };
  }
  #part(kind: keyof Used): number {
    return allowance(kind, this.#requests) / PARTS;
  }

  count(kind: keyof Used, n = 1): void {
    this.#counts[kind] += n;
  }
  /** The same store, with what it costs counted. */
  counted(kept: Kept): Kept {
    return {
      get: (key) => {
        this.count("read");
        return kept.get(key);
      },
      put: (key, value) => {
        // The store is asked first whether it knows its room.
        this.count("read");
        this.count("written");
        kept.put(key, value);
      },
      delete: (key) => {
        this.count("written");
        kept.delete(key);
      },
      list: <T>(prefix: string) => {
        const found = kept.list<T>(prefix);
        this.count("read", Math.max(1, found.length));
        return found;
      },
      wakeAt: (time) => {
        this.count("written");
        kept.wakeAt(time);
      },
    };
  }

  /** Tells what has come together, for the host to wait for, or null while that is too little. */
  report(): Promise<void> | null {
    const used: Partial<Used> = {};
    for (const kind of KINDS) {
      const part = this.#part(kind);
      const parts = Math.floor(this.#counts[kind] / part);
      if (parts === 0) continue;
      used[kind] = parts * part;
      this.#counts[kind] -= parts * part;
    }
    if (Object.keys(used).length === 0) return null;
    this.count("rooms");
    this.count("written");
    this.count("read", 2);
    return this.#hear(this.#now(), this.#port.report(used)).then(() => {});
  }
  /** Whether today is used up, as far as this instance has heard. A used up day stays so. */
  async full(): Promise<boolean> {
    const now = this.#now();
    const { at, day, full } = this.#heard;
    if (day === dayOf(now) && (full || now - at < ASK_MS)) return full;
    this.count("rooms");
    this.count("read");
    return this.#hear(now, this.#port.full());
  }
  async #hear(askedAt: number, asked: Promise<boolean>): Promise<boolean> {
    // Without an answer everything goes on as before: the host itself has the last word.
    const full = await asked.catch(() => false);
    const now = this.#now();
    const day = dayOf(askedAt);
    if (day === dayOf(now)) this.#heard = { day, at: now, full };
    return full;
  }
}

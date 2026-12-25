// A device that asks to be marked as the owner's own waits here with a code that only it is shown.
// The owner gives that code in the administrator's Terminal (`pair --mine`) or in the app on the
// engine's own computer. Requests live in memory only, the code as a hash, one for each device, a
// few at once, each good once for a few minutes. A few wrong codes end them all.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

/** A request is good this long. */
export const MARK_CODE_TTL_MS = 5 * 60_000;
/** At most this many devices wait at once; another pushes out the one that waited longest. */
export const MAX_MARK_REQUESTS = 4;
/** This many wrong codes, given any way, end every request: each device asks again for a new one. */
export const MARK_WRONG_TRIES = 3;

/** Base32 without 0, 1, 8 or 9: nothing to mistake for O, I or B. */
const MARK_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
/** Five bits each: 40 bits, for `MARK_WRONG_TRIES` at most. */
const MARK_CODE_CHARS = 8;

/**
 * How a request ended: the device marked, the owner said no or closed the Terminal, the mark
 * couldn't be written, or the code was given and the device couldn't be marked any more; or, with no
 * code given, its time ran out, too many wrong codes were given, another came in its place, or the
 * device is gone.
 */
export type MarkEnd = "marked" | "declined" | "failed" | "gone" | "expired" | "wrong" | "replaced";

interface MarkRequest {
  hash: Buffer;
  expiresAt: number;
  cancel: () => void;
}

const digest = (text: string): Buffer => createHash("sha256").update(text).digest();

/** A code as typed: upper case, without spaces or dashes; undefined for anything else. */
export function typedCode(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 32) return undefined;
  const code = value.replace(/[\s-]/g, "").toUpperCase();
  return code.length === MARK_CODE_CHARS && [...code].every((c) => MARK_ALPHABET.includes(c))
    ? code
    : undefined;
}

/** A request whose code was given: whoever took it says how it ended, unless it ended before. */
export interface TakenRequest {
  deviceId: string;
  told(why: MarkEnd): void;
}

export interface MarkRequests {
  /** A new request for `deviceId`, in place of its last: the code, shown to that device alone. */
  ask(deviceId: string): { code: string; expiresAt: number };
  /**
   * The request waiting with `given`, its code good no more. Else how many wrong codes may still be
   * given, 0 once all have ended.
   */
  take(given: unknown): TakenRequest | { left: number };
  /** As `take`, for `deviceId`'s own request only. */
  takeFor(deviceId: string, given: unknown): TakenRequest | { left: number };
  /** The device's request ends, waiting or taken: it was marked, removed or let go. */
  end(deviceId: string, why: MarkEnd): void;
  /** Ends every request; nothing is called. */
  close(): void;
}

export function markRequests(
  clock: { now(): number; after(ms: number, fn: () => void): () => void },
  ended: (deviceId: string, why: MarkEnd) => void,
): MarkRequests {
  const waiting = new Map<string, MarkRequest>();
  /** Those whose code was given and whose end isn't said yet. */
  const taken = new Map<string, TakenRequest>();
  let wrong = 0;
  /** Its code is good no more. With nobody waiting, wrong codes count anew. */
  const drop = (deviceId: string): boolean => {
    waiting.get(deviceId)?.cancel();
    const waited = waiting.delete(deviceId);
    if (waiting.size === 0) wrong = 0;
    return waited;
  };
  const end = (deviceId: string, why: MarkEnd): void => {
    const was = taken.delete(deviceId);
    if (drop(deviceId) || was) ended(deviceId, why);
  };
  /** One more wrong code: at the last, every request ends. */
  const miss = (): { left: number } => {
    wrong += 1;
    if (wrong < MARK_WRONG_TRIES) return { left: MARK_WRONG_TRIES - wrong };
    wrong = 0;
    for (const deviceId of [...waiting.keys()]) end(deviceId, "wrong");
    return { left: 0 };
  };
  const use = (deviceId: string): TakenRequest => {
    drop(deviceId);
    wrong = 0;
    const request: TakenRequest = {
      deviceId,
      told(why) {
        if (taken.get(deviceId) === request) end(deviceId, why);
      },
    };
    taken.set(deviceId, request);
    return request;
  };
  /** The device whose live code `given` is; every request is compared, whichever matches. */
  const find = (given: unknown): string | undefined => {
    const code = typedCode(given);
    if (code === undefined) return undefined;
    const hash = digest(code);
    const at = clock.now();
    let found: string | undefined;
    for (const [deviceId, request] of waiting)
      if (timingSafeEqual(request.hash, hash) && request.expiresAt > at) found = deviceId;
    return found;
  };
  return {
    ask(deviceId) {
      end(deviceId, "replaced");
      const oldest = waiting.size >= MAX_MARK_REQUESTS ? [...waiting.keys()][0] : undefined;
      if (oldest !== undefined) end(oldest, "replaced");
      // Those given while nobody waited don't count against this one.
      if (waiting.size === 0) wrong = 0;
      const code = [...randomBytes(MARK_CODE_CHARS)]
        .map((byte) => MARK_ALPHABET[byte & 31])
        .join("");
      const expiresAt = clock.now() + MARK_CODE_TTL_MS;
      const cancel = clock.after(MARK_CODE_TTL_MS, () => end(deviceId, "expired"));
      waiting.set(deviceId, { hash: digest(code), expiresAt, cancel });
      return { code, expiresAt };
    },
    take(given) {
      const deviceId = find(given);
      return deviceId === undefined ? miss() : use(deviceId);
    },
    takeFor(deviceId, given) {
      return find(given) === deviceId ? use(deviceId) : miss();
    },
    end,
    close() {
      for (const request of waiting.values()) request.cancel();
      waiting.clear();
      taken.clear();
    },
  };
}

/**
 * Whether the administrator's Terminal can confirm a mark here: `yes`; `unconfirmable` where `sudo`
 * asks for no password, or there is none; `no` where `pair --mine` isn't offered at all.
 */
export type TerminalWay = "yes" | "unconfirmable" | "no";

/**
 * The same as a device that asks is told it: `not-administrator` where `sudo` asks for a password,
 * and the bots' account is known not to be an administrator. It only decides what the device shows:
 * who may confirm a mark is `sudo`'s to say.
 */
export type ToldWay = TerminalWay | "not-administrator";

/** How a device is marked as the owner's own, as the calls and `pair --mine` reach it. */
export interface MarkWays {
  requests: MarkRequests;
  /** For a device that asks: one check for all who ask at once, its answer kept a short while. */
  terminal(): Promise<ToldWay>;
  /** Asked anew, at the administrator's yes. */
  terminalNow(): Promise<TerminalWay>;
  /** Whether a bot may send email now: a mark turns that off, so the question says it. */
  sends(): boolean;
  /** The program the administrator runs, by its absolute path, where the engine knows it. */
  program?: string;
  /** Whether the owner's app is connected on the engine's own computer, where it takes a code. */
  ownerApp(): boolean;
}

/** What `pair --mine` and the engine say to each other, a line of JSON at a time. */
export interface MarkTalk {
  /** Aborts once `pair --mine` has closed it. */
  gone: AbortSignal;
  say(said: object): void;
  hear(ms: number): Promise<string | undefined>;
  done(): void;
}

/** How long the engine waits for each line of `pair --mine`: the administrator reads and types. */
export const MARK_HEAR_MS = 5 * 60_000;

/** A line `pair --mine` sent, when it is an object of exactly `keys`. */
export function fieldsIn(
  line: string | undefined,
  ...keys: string[]
): Record<string, unknown> | undefined {
  if (line === undefined) return undefined;
  try {
    const read: unknown = JSON.parse(line);
    if (typeof read !== "object" || read === null || Array.isArray(read)) return undefined;
    return Object.keys(read).sort().join() === [...keys].sort().join()
      ? (read as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The engine's side of `pair --mine`, connected to the administrator's own socket: it takes a code,
 * names the device it is for and when it joined, and marks it only at a yes, once everything is
 * checked again and while `pair` is still there. A code given with a device's id is good for that
 * device alone, and the answer has its id too. The code is never said back, written down or
 * logged. It throws what kept a mark from being written, once that is said.
 */
export async function markFromTerminal(
  talk: MarkTalk,
  ways: MarkWays,
  devices: {
    markable(id: string): { name: string; createdAt: number } | undefined;
    setOwnerDevice(id: string, ownerDevice: boolean): boolean;
    ownerApproval(id: string): () => boolean;
  },
): Promise<void> {
  try {
    for (;;) {
      const line = await talk.hear(MARK_HEAR_MS);
      const { code, device: only } =
        fieldsIn(line, "code") ?? fieldsIn(line, "code", "device") ?? {};
      if (typeof code !== "string" || (only !== undefined && typeof only !== "string")) return;
      const taken =
        only === undefined ? ways.requests.take(code) : ways.requests.takeFor(only, code);
      if ("left" in taken) {
        talk.say({ wrong: taken.left });
        if (taken.left === 0) return;
        continue;
      }
      const { deviceId, told } = taken;
      const device = devices.markable(deviceId);
      if (device === undefined) {
        told("gone");
        return talk.say({ end: "gone" });
      }
      talk.say({
        device: {
          ...(only !== undefined && { id: deviceId }),
          name: device.name,
          joinedAt: device.createdAt,
          sends: ways.sends(),
        },
      });
      if (fieldsIn(await talk.hear(MARK_HEAR_MS), "yes")?.yes !== true) return told("declined");
      /** Whether it is the owner's now, marked here or in the app meanwhile. */
      const isTheirs = (): boolean => devices.ownerApproval(deviceId)();
      try {
        if ((await ways.terminalNow()) !== "yes") {
          told("declined");
          return talk.say({ end: "unconfirmable" });
        }
        // The last thing waited for: from here on, `pair` is there to hear how it went.
        if (talk.gone.aborted) return told("declined");
        // The same device as it was named: still there, nobody's, by the same name.
        const now = devices.markable(deviceId);
        if (now?.name === device.name && now.createdAt === device.createdAt)
          devices.setOwnerDevice(deviceId, true);
      } catch (error) {
        if (!isTheirs()) {
          told("failed");
          talk.say({ end: "failed" });
          throw error;
        }
      }
      if (!isTheirs()) {
        told("gone");
        return talk.say({ end: "gone" });
      }
      told("marked");
      return talk.say({ marked: true });
    }
  } finally {
    talk.done();
  }
}

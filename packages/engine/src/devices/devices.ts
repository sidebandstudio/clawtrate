// Who besides the owner may connect: one-time codes the owner (or a device) makes, exchanged for a
// device session. Codes live only in memory, as hashes; sessions are rows holding their token's hash.
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import type { DirectRequest } from "../bots/work.ts";
import type { Payload } from "../types.ts";
import { isDeviceName, type DeviceSummary, type Scope, type Sharing } from "../wire/frames.ts";
import type { DeviceRows } from "./rows.ts";

/** A code is good this long after it is made. */
export const PAIR_CODE_TTL_MS = 5 * 60_000;
/** At most this many codes are alive at once; making another drops the oldest. */
export const MAX_LIVE_CODES = 5;
/** This many failed pairings within `FAILED_PAIRINGS_WINDOW_MS` drop every live code. */
export const MAX_FAILED_PAIRINGS = 5;
export const FAILED_PAIRINGS_WINDOW_MS = 60_000;
/** A device session is refused this long after its last use. */
export const DEVICE_SESSION_TTL_MS = 30 * 24 * 60 * 60_000;
/** A session's `lastSeenAt` is written at most once in this long. */
export const LAST_SEEN_WRITE_MS = 60 * 60_000;
/** What every device session has, for now. Never `owner`. */
export const DEVICE_SCOPES: readonly Scope[] = ["read", "operate", "manage"];

/** RFC 4648 base32: safe in a link, and a QR picture's compact alphanumeric mode. */
const CODE_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
/** Five bits each: 100 bits. */
const CODE_CHARS = 20;
/** 256 bits. */
const TOKEN_BYTES = 32;

const digest = (text: string): Buffer => createHash("sha256").update(text).digest();

/** A name and an optional port the engine may be reached by, lowercase; undefined for anything else. */
export function hostName(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 300) return undefined;
  const match = /^(\[[^\]]+\]|[^:[\]]+)(?::([1-9]\d{0,4}))?$/.exec(value);
  if (match === null) return undefined;
  const [, name = "", port] = match;
  if (port !== undefined && Number(port) > 65_535) return undefined;
  if (name.startsWith("[")) return isIP(name.slice(1, -1)) === 6 ? value.toLowerCase() : undefined;
  if (/^[\d.]+$/.test(name)) return isIP(name) === 4 ? value.toLowerCase() : undefined;
  const label = "[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?";
  const named = new RegExp(`^(?=.{1,253}$)${label}(\\.${label})*$`, "i").test(name);
  return named ? value.toLowerCase() : undefined;
}

interface Code {
  hash: Buffer;
  expiresAt: number;
  host: string | null;
}

interface Session {
  id: string;
  name: string;
  scopes: Scope[];
  hash: Buffer;
  host: string | null;
  createdAt: number;
  /** As written in the record. */
  lastSeenAt: number;
  /** The last use this process saw, which may be later. */
  lastUse: number;
}

export interface Devices {
  /** A new code, good once, for `PAIR_CODE_TTL_MS`. Sharing is on from now. */
  makeCode(host: string | null): { code: string; expiresAt: number };
  /** The live code `given` is, or undefined after counting a failure. */
  findCode(given: string): Code | undefined;
  /** Uses `code` up and opens a session for the device that gave it. */
  redeem(code: Code, name: string): { id: string; token: string; scopes: Scope[] };
  /** The session `token` belongs to, while sharing is on and it has not expired. */
  authenticate(token: string): { id: string; scopes: Scope[] } | undefined;
  /** The session was used now. */
  touch(id: string): void;
  revoke(id: string): boolean;
  rename(id: string, name: string): boolean;
  list(connected: (id: string) => boolean): DeviceSummary[];
  /** Revokes every session and drops every code; returns the sessions revoked. */
  off(): string[];
  /** The hosts answered for device sessions: those of live sessions and live codes. */
  hosts(): Set<string>;
  sharing(): Sharing;
  /** Called after what the shell's `sharing` or `hosts()` say may have changed. */
  subscribe(listener: () => void): () => void;
}

export function createDevices(rows: DeviceRows, now: () => number): Devices {
  const sessions = new Map<string, Session>(
    rows.all().map((row) => [
      row.id,
      {
        ...row,
        scopes: row.scopes.filter((scope) => scope !== "owner"),
        hash: Buffer.from(row.tokenHash, "hex"),
        lastUse: row.lastSeenAt,
      },
    ]),
  );
  let sharing = rows.sharing();
  let codes: Code[] = [];
  let failures: number[] = [];
  const listeners = new Set<() => void>();
  const changed = (): void => {
    for (const listener of [...listeners]) listener();
  };

  const liveCodes = (): Code[] => {
    const at = now();
    codes = codes.filter((code) => code.expiresAt > at);
    return codes;
  };
  const expired = (session: Session): boolean =>
    now() - Math.max(session.lastSeenAt, session.lastUse) >= DEVICE_SESSION_TTL_MS;
  /** Forgets expired sessions, so their hosts go with them. */
  const live = (): Session[] => {
    for (const session of sessions.values()) {
      if (!expired(session)) continue;
      sessions.delete(session.id);
      rows.remove(session.id);
    }
    return [...sessions.values()];
  };
  const failed = (): void => {
    const at = now();
    failures = failures.filter((when) => at - when < FAILED_PAIRINGS_WINDOW_MS);
    failures.push(at);
    if (failures.length < MAX_FAILED_PAIRINGS) return;
    codes = [];
    failures = [];
    changed();
  };

  return {
    makeCode(host) {
      const bytes = randomBytes(CODE_CHARS);
      const code = [...bytes].map((byte) => CODE_ALPHABET[byte & 31]).join("");
      const expiresAt = now() + PAIR_CODE_TTL_MS;
      codes = [...liveCodes(), { hash: digest(code), expiresAt, host }].slice(-MAX_LIVE_CODES);
      if (!sharing) rows.setSharing((sharing = true));
      changed();
      return { code, expiresAt };
    },
    findCode(given) {
      const hash = digest(given.toUpperCase());
      // Every live code is compared, in constant time, whichever matches.
      let found: Code | undefined;
      for (const code of liveCodes()) if (timingSafeEqual(code.hash, hash)) found = code;
      if (found === undefined) failed();
      return found;
    },
    redeem(code, name) {
      codes = codes.filter((each) => each !== code);
      const token = randomBytes(TOKEN_BYTES).toString("base64url");
      const at = now();
      const session: Session = {
        id: randomUUID(),
        name,
        scopes: [...DEVICE_SCOPES],
        hash: digest(token),
        host: code.host,
        createdAt: at,
        lastSeenAt: at,
        lastUse: at,
      };
      rows.insert({ ...session, tokenHash: session.hash.toString("hex") });
      sessions.set(session.id, session);
      changed();
      return { id: session.id, token, scopes: [...session.scopes] };
    },
    authenticate(token) {
      if (!sharing) return undefined;
      const hash = digest(token);
      // As for codes: every session is compared and none ends the loop early.
      let found: Session | undefined;
      for (const session of live()) if (timingSafeEqual(session.hash, hash)) found = session;
      if (found === undefined) return undefined;
      this.touch(found.id);
      return { id: found.id, scopes: [...found.scopes] };
    },
    touch(id) {
      const session = sessions.get(id);
      if (session === undefined) return;
      session.lastUse = now();
      if (session.lastUse - session.lastSeenAt < LAST_SEEN_WRITE_MS) return;
      session.lastSeenAt = session.lastUse;
      rows.seen(id, session.lastSeenAt);
    },
    revoke(id) {
      if (!sessions.delete(id)) return false;
      rows.remove(id);
      changed();
      return true;
    },
    rename(id, name) {
      const session = sessions.get(id);
      if (session === undefined || expired(session)) return false;
      session.name = name;
      rows.rename(id, name);
      return true;
    },
    list: (connected) =>
      live().map((session) => ({
        id: session.id,
        name: session.name,
        createdAt: session.createdAt,
        lastSeenAt: Math.max(session.lastSeenAt, session.lastUse),
        connected: connected(session.id),
      })),
    off() {
      const revoked = [...sessions.keys()];
      sessions.clear();
      codes = [];
      failures = [];
      rows.setSharing((sharing = false));
      changed();
      return revoked;
    },
    hosts() {
      const hosts = [...live(), ...liveCodes()].map((each) => each.host);
      return new Set(hosts.filter((host) => host !== null));
    },
    sharing: () => ({ on: sharing, devices: live().length }),
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/** Who sent a call: a device session's id, or none for the owner, and the host it came in by. */
export interface Caller {
  deviceId: string | undefined;
  host: string;
}

type Answered = ReturnType<DirectRequest>;
export type DeviceCall = (payload: Payload, caller: Caller) => Answered;

const NO_SUCH_DEVICE = "No such device.";

/**
 * The calls on devices. `end` closes the sockets of the sessions given; `connected` says whether
 * one has a socket open.
 */
export function deviceCalls(
  devices: Devices,
  end: (ids: readonly string[]) => void,
): Readonly<Record<string, DeviceCall>> {
  const deviceId = (payload: Payload): string | undefined =>
    typeof payload.deviceId === "string" ? payload.deviceId : undefined;
  return {
    "device.code.create"(payload, caller) {
      const keys = Object.keys(payload);
      if (keys.some((key) => key !== "host")) return { refused: "Only a host may be given." };
      let host: string | null = null;
      if (payload.host !== undefined) {
        host = hostName(payload.host) ?? null;
        if (host === null) return { refused: "The host is not a name or address with a port." };
      }
      // A device lets others in only by the host it came in by itself.
      if (caller.deviceId !== undefined) {
        if (host !== null && host !== caller.host) {
          return { refused: "A device can only name the host it came in by." };
        }
        host = caller.host;
      }
      return { value: { ...devices.makeCode(host), host } };
    },
    "device.revoke"(payload) {
      const id = deviceId(payload);
      if (id === undefined || !devices.revoke(id)) return { refused: NO_SUCH_DEVICE };
      end([id]);
      return { value: null };
    },
    "device.rename"(payload) {
      const id = deviceId(payload);
      if (!isDeviceName(payload.name)) return { refused: "That name can't be used." };
      if (id === undefined || !devices.rename(id, payload.name)) return { refused: NO_SUCH_DEVICE };
      return { value: null };
    },
    "sharing.off"() {
      end(devices.off());
      return { value: null };
    },
  };
}

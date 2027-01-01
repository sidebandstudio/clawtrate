// Who besides the owner may connect: one-time codes the owner (or a device) makes, exchanged for a
// device session, or with a work code for a machine bots work on. Codes live only in memory, as
// hashes; sessions are rows holding their token's hash. A device and a machine never share a code,
// a session, a list or a removal.
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import type { DirectRequest } from "../bots/work.ts";
import { noKeyOf, type EngineKey } from "../lan/key.ts";
import { LAN_HOST, LAN_NO_ADDRESS, type LanShown } from "../lan/lan.ts";
import { NothingKept } from "../nothing-kept.ts";
import type { From } from "../turns/speaker.ts";
import type { Payload } from "../types.ts";
import {
  isDeviceName,
  lanPortTaken,
  NO_PHONE_HOST,
  NO_SUCH_DEVICE,
  type DeviceSummary,
  type JoinRequest,
  type PersonShown,
  type ShellJoining,
  type Scope,
  type Sharing,
} from "../wire/frames.ts";
import { pushKeyFrom, type PushKey } from "./brief.ts";
import { MARK_WORDS } from "./mark-words.ts";
import type { PersonCode } from "./invites.ts";
import type { MarkWays } from "./mark.ts";
import { pushChoicesFrom, type KeptActivity, type PushChoices } from "./push.ts";
import type { Standing } from "./roles.ts";
import type { DeviceRows, Joined } from "./rows.ts";

/**
 * Quotation marks of every kind, a run of them as one, and the signs that look like one: those that
 * look like half of one, such as an accent on its own, only two or more together.
 */
const QUOTES =
  /[\p{Quotation_Mark}\u02ba\u02dd\u02ee\u02f5\u02f6\u05f4\u2032-\u2037\u2057\u275b-\u2760\u3003\u{1f676}-\u{1f678}]+|[\u0060\u00b4\u02bc]{2,}/gu;

/** A code is good this long after it is made. */
export const PAIR_CODE_TTL_MS = 5 * 60_000;
/**
 * At most this many codes are alive at once. Making another drops the oldest that names nobody; one
 * made for a person never ends another, and none ends one of those.
 */
export const MAX_LIVE_CODES = 5;
const COUNTED = ["No", "One", "Two", "Three", "Four", "Five"][MAX_LIVE_CODES] ?? MAX_LIVE_CODES;
export const TOO_MANY_CODES = `${COUNTED} codes are open already. Wait until one runs out.`;
/** A device session is refused this long after its last use. */
export const DEVICE_SESSION_TTL_MS = 30 * 24 * 60 * 60_000;
/**
 * A session no device has taken up (its `welcome` was lost) ends this long after it was made. A
 * device takes it up by saying hello with its token, or by any frame on the socket that paired.
 */
export const UNCLAIMED_SESSION_MS = 10 * 60_000;
/** A session's `lastSeenAt` is written at most once in this long. */
export const LAST_SEEN_WRITE_MS = 60 * 60_000;
/** A device's push address is this many characters at most. */
export const PUSH_ADDRESS_MAX_CHARS = 512;
/** What every device session has, for now. Never `owner`. */
export const DEVICE_SCOPES: readonly Scope[] = ["read", "operate", "manage"];
/** A device that joins with a code from the control socket waits this long for a yes at most. */
export const JOIN_WAIT_MS = 10 * 60_000;
/** At most this many devices wait at once; another pushes out the one that waited longest. */
export const MAX_WAITING_JOINS = MAX_LIVE_CODES;
/** What a machine's session has: `work` alone. */
export const WORK_SCOPES: readonly Scope[] = ["work"];

/** RFC 4648 base32: safe in a link, and a QR picture's compact alphanumeric mode. */
const CODE_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
/** Five bits each: 100 bits. */
const CODE_CHARS = 20;
/** 256 bits. */
const TOKEN_BYTES = 32;

const digest = (text: string): Buffer => createHash("sha256").update(text).digest();

/**
 * A name and an optional port the engine may be reached by, as a client sends it in `Host`: lower
 * case, and without `:443`, which a secure socket leaves out. Undefined for anything else.
 */
export function hostName(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 300) return undefined;
  const match = /^(\[[^\]]+\]|[^:[\]]+)(?::([1-9]\d{0,4}))?$/.exec(value);
  if (match === null) return undefined;
  const [, name = "", port] = match;
  if (port !== undefined && Number(port) > 65_535) return undefined;
  const sent = (port === "443" ? name : value).toLowerCase();
  if (name.startsWith("[")) return isIP(name.slice(1, -1)) === 6 ? sent : undefined;
  if (/^[\d.]+$/.test(name)) return isIP(name) === 4 ? sent : undefined;
  const label = "[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?";
  const named = new RegExp(`^(?=.{1,253}$)${label}(\\.${label})*$`, "i").test(name);
  return named ? sent : undefined;
}

interface Code {
  /** A fresh random id, not made from the code: it names the code in what is said of it later. */
  id: string;
  hash: Buffer;
  expiresAt: number;
  host: string | null;
  /** A work code: redeemed only by a `join`, for a machine's session. */
  work: boolean;
  /** Made for the control socket: a device that joins with it may have to wait for a yes. */
  door: boolean;
  /** Made for a person, whose the device then is; undefined for any other. */
  person?: PersonCode | undefined;
  /** Who made it: a person of the engine, or null for the original owner. */
  by: string | null;
}

/** An open code made for a person, as it is told of: never the code. */
export type Invite = PersonCode & { codeId: string; expiresAt: number };

/** How a wait for a yes ended without one: a no (or sharing turned off), or its time ran out. */
export type JoinEnd = "declined" | "expired";

interface Join extends JoinRequest {
  cancel: () => void;
  ended: (end: JoinEnd) => void;
  there: () => boolean;
  /** Opens the session and lets the device in. */
  letIn: () => void;
}

/** What a device that gives a code says of itself, and how it is told the end of its wait. */
export interface Asker {
  /** It runs on the engine's own computer (true), or on another (false); undefined: not said. */
  here?: boolean;
  /** It can show a wait for a yes. */
  waits?: true;
  /** Whether it is known that nobody can let it in: then no wait starts. Read only for one. */
  nobody?(): boolean;
  /** Whether it is still there to be let in: one that is leaving gets no session. */
  there?(): boolean;
  ended(end: JoinEnd): void;
  letIn(session: Redeemed): void;
}

/** What `redeem` did with a code. */
export type Redemption =
  | { session: Redeemed }
  | { waiting: JoinRequest }
  | { refused: "protocol" | "nobody" | "credential" };

/**
 * When a device that gives a code made for the control socket waits for a yes from a device already
 * connected: never; once a device that runs on the engine's own computer has ever connected; or
 * once any device has. A code made on a connected device never waits.
 */
export type WaitForYes = "never" | "after-here" | "always";

/** A new device session, as `redeem` opens it. */
export interface Redeemed {
  id: string;
  token: string;
  scopes: Scope[];
  codeId: string;
  createdAt: number;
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
  /** The last frame this process saw from it other than the keep-alive `ping`; never written. */
  activeAt?: number;
  /** Its app last said it can show the code to be marked as the owner's; never written. */
  markCode?: boolean;
  claimed: boolean;
  ownerDevice: boolean;
  /** Where it said it runs: on the engine's own computer, or on another; undefined: not said. */
  here: boolean | undefined;
  /** The person of the team it is, null for the owner's own and for one nobody is recorded for. */
  personId: string | null;
  /** Who made the code a person's device joined with (`DeviceRow.madeBy`). */
  madeBy: string | null;
  markVersion?: number;
  showsWidgets?: boolean;
  /** Where its notifications go while it has no socket open. */
  pushAddress: string | null;
  pushChoices: PushChoices | null;
  /** The key its briefs are sealed to, given with the address. */
  pushKey: PushKey | null;
}

/** The time and the timers devices use: the server's own. */
export interface DevicesClock {
  now(): number;
  after(ms: number, fn: () => void): () => void;
}

export interface DevicesOptions {
  rows: DeviceRows;
  clock: DevicesClock;
  /**
   * The sessions given have ended, whatever ended them: their sockets are told and closed.
   * `machines` are those of them that were machines', with the name each had; `removed`: their
   * person was removed.
   */
  ended(
    ids: readonly string[],
    machines: readonly { id: string; name: string }[],
    removed: boolean,
  ): void;
  /** What `sharing()` says has changed. */
  sharingChanged(): void;
  /** What `joins()` says has changed. */
  joinsChanged?(): void;
  /** Read by `redeem` alone. "never" by default. */
  waitForYes?: WaitForYes;
  /** The owner said a device is theirs, or no longer is. */
  marked?(id: string, ownerDevice: boolean): void;
  /** A device goes by another name. */
  renamed?(): void;
  /** What `invites()` says has changed. */
  invitesChanged?(): void;
}

/** The host a socket came in by, and whether only a device session may use it. */
export interface Via {
  host: string;
  deviceHost: boolean;
}

export interface Devices {
  /**
   * A new code, good once, for `PAIR_CODE_TTL_MS`, with its `codeId`, which `device.paired` names
   * when it is redeemed. Sharing is on from now. `by` is the person who asks for a machine's code,
   * null for the original owner. Refused while `MAX_LIVE_CODES` are open and none may end.
   */
  makeCode(
    host: string | null,
    work?: boolean,
    door?: boolean,
    person?: PersonCode,
    by?: string | null,
  ): { code: string; codeId: string; expiresAt: number } | { refused: string };
  /** The open codes made for a person, oldest first. */
  invites(): Invite[];
  /** Ends each of those `which` is true for: nobody joins with it any more. */
  dropInvites(which: (invite: Invite) => boolean): void;
  /** Ends every code the person made, a machine's too, and every one made for them. */
  dropCodesOf(person: string): void;
  /** Ends every session of the person's devices. */
  endPerson(person: string): void;
  /** Whether `token` was a device's whose person was removed. */
  wasRemoved(token: string): boolean;
  /** The devices of a person of the team, or with null those marked as the original owner's. */
  ownedBy(person: string | null): { id: string; name: string }[];
  /** How many devices are nobody's, of those that joined before `since`: of all without one. */
  unmarked(since?: number): number;
  /** The live code `given` is, of the kind asked for, when it may be redeemed through `via`. */
  findCode(given: string, via: Via, work?: boolean): Code | undefined;
  /**
   * The one place a code becomes a session, whichever way the device came in: every way in calls
   * it, and nothing else opens one. It goes by how the code was made, and the start's
   * `waitForYes`: a device either gets its session now; or waits, its code used up, until a yes
   * opens it and calls `asker.letIn`, or until `asker.ended` (a no, `JOIN_WAIT_MS` past, sharing
   * turned off, or pushed out past `MAX_WAITING_JOINS`); or, when it can't show a wait, is refused
   * `protocol`, a version it doesn't share, or, when nobody can let it in (`asker.nobody`), is
   * refused `nobody`, each with its code still good. One whose person can't join any more, as when
   * their name was taken meanwhile, is refused `credential`.
   */
  redeem(code: Code, name: string, asker?: Asker): Redemption;
  /** Whether a device that gives `code` now would wait for a yes. */
  waits(code: Pick<Code, "door">): boolean;
  /** Whether a device ever connected with its session, and whether one runs on this computer. */
  joined(): Joined | undefined;
  /** The device waiting with `id` has gone: its request ends, and nothing is called. */
  drop(id: string): void;
  /**
   * A yes or a no to the request `id`, by a device or, with none, the owner's own app; the first
   * answer stands. A refusal's sentence, or undefined once answered.
   */
  answer(id: string, yes: boolean, by: string | undefined): string | undefined;
  /**
   * The devices waiting for a yes, the longest waiting first, and the last one answered since the
   * engine started; undefined while no device would wait.
   */
  joins(): Omit<ShellJoining, "letIn"> | undefined;
  /** Whether the device may say yes: it may change settings, and said it runs on another computer. */
  mayLetIn(id: string): boolean;
  /** Whether it may, or may once it says where it runs: one that hasn't said yet counts. */
  mightLetIn(id: string): boolean;
  /** Whether it said it runs on the engine's own computer. */
  isHere(id: string): boolean;
  /** Keeps where the device says it runs. Once on the engine's own computer, it stays there. */
  setHere(id: string, here: boolean): void;
  /**
   * The session `token` belongs to, while sharing is on, it has not expired and `via` is its
   * host; a use of it.
   */
  authenticate(
    token: string,
    via: Via,
  ): { id: string; scopes: Scope[]; seenAt: number } | undefined;
  /**
   * A frame from the session's socket: whether it may be served. One past its time is ended
   * here. A ping extends the session without marking it active. A recheck only verifies access.
   */
  use(id: string, active?: boolean | "recheck"): boolean;
  /** Writes the session's last use, when it is later than the one written: its last socket closed. */
  flush(id: string): void;
  /** Ends the session, a device's or with `machine` a machine's; false for no such session. */
  revoke(id: string, machine?: boolean): boolean;
  /** The id of the machine's session `token` was for, once that session has ended. */
  machineEnded(token: string): string | undefined;
  name(id: string): string | undefined;
  /** Whether it is an iPhone, as far as the engine can tell. */
  phone(id: string): boolean;
  /** The person of the team the device belongs to; null for the original owner's and nobody's. */
  person(id: string): string | null;
  /** Who made the code a person's device joined with, the owner by their reference; null: not kept. */
  madeBy(id: string): string | null;
  /** The person's other devices here that joined after this one did, and at `since` or later. */
  joinedAfter(id: string, since: number): string[];
  /** The other devices here of the person whose it is; undefined for one that is no person's. */
  others(id: string): string[] | undefined;
  /** When the device joined; undefined for none, and 0 for a machine, which is nobody's device. */
  joinedAt(id: string): number | undefined;
  /** Whether the person has a device here now. */
  has(person: string): boolean;
  /** Those of the team with a device, in one order. */
  withDevice(): string[];
  rename(id: string, name: string): boolean;
  /**
   * Mark or unmark a live device pairing without changing its scopes or extending its life; what
   * changes nothing writes nothing.
   */
  setOwnerDevice(id: string, ownerDevice: boolean): boolean;
  /**
   * A live device pairing that may be marked as the owner's own, with its name and when it joined:
   * nobody's yet, not marked, able to act. Undefined for any other, and while sharing is off.
   */
  markable(id: string, readOnly?: boolean): { name: string; createdAt: number } | undefined;
  /** The mark of a live device pairing; undefined for one of a person of the team, and for none. */
  markOf(id: string): DeviceMark | undefined;
  /** Whether there is a device whose words count as the owner's by its mark. */
  hasOwners(): boolean;
  /**
   * Keeps, until the engine stops, whether the device's app says it can show a code to be marked.
   * True when that changes whether the owner can mark it now (`markOf`).
   */
  setMarkCode(id: string, markCode: boolean): boolean;
  /** Whether its app says it shows widgets, kept for while it is away. */
  setShowsWidgets(id: string, shows: boolean): void;
  /** An iPhone whose app shows widgets. */
  showsWidgets(id: string): boolean;
  /** Holds only while the same pairing and the same ownership mark remain in force. */
  ownerApproval(id: string): () => boolean;
  /**
   * Keeps `address` (or none) as the live session's push address, with what the device chose
   * about its notifications and the key for its briefs; false for no such session.
   */
  setPush(id: string, address: string | null, choices?: PushChoices, key?: PushKey | null): boolean;
  widgetSent(id: string, at: number): void;
  keepActivity(id: string, turnId: string, keep?: KeptActivity): void;
  /** A phone can keep widget and activity addresses without an alert address. */
  pushTargets(): {
    id: string;
    address: string | null;
    choices: PushChoices | null;
    key: PushKey | null;
    scopes: Scope[];
  }[];
  /** Forgets the session's push address while it is still `address`: the sender said it is no longer valid. */
  dropPush(id: string, address: string): void;
  /**
   * Only the local owner sees which devices they marked, and which they may mark, `team` with a
   * team, which began at `since`; one that joined from then on `waits` for the mark. Machines are
   * listed separately. `whose` names the person a device belongs to.
   */
  list(
    connected: (id: string) => boolean,
    view?: "devices" | "owner" | "machines",
    since?: number,
    whose?: (person: string) => PersonShown | undefined,
  ): DeviceSummary[];
  /** Ends every session and drops every code. */
  off(): void;
  /** How many times sharing has been turned off: a code asked for before the last is never made. */
  offs(): number;
  /** The hosts answered for device sessions: those of live sessions and live codes. */
  hosts(): Set<string>;
  sharing(): Sharing;
  /** Writes every session's last use and stops the expiry timer. */
  close(): void;
}

/** `setTimeout` takes no longer wait; a later expiry is waited for in turns. */
const MAX_TIMER_MS = 2 ** 31 - 1;

/** How the owner's mark stands on a device that is nobody else's (`Devices.markOf`). */
export interface DeviceMark {
  /** The device's name now. */
  name: string;
  /** It is on the device, or the owner can put it there now. Neither for one that has no way yet. */
  mark?: "done" | "can";
}

const hasScreens = (choices: PushChoices | null | undefined) =>
  !!(choices?.widgets || choices?.activityStart || choices?.activities?.length);

/**
 * An iPhone: the only app that gives an address for notifications, and by its first name, the one
 * the app gave it as it paired. One renamed with notifications off isn't known as one.
 */
export const isIPhone = ({
  name,
  pushAddress,
  pushChoices,
}: Pick<Session, "name" | "pushAddress" | "pushChoices">): boolean =>
  pushAddress !== null || hasScreens(pushChoices) || /^iPhone\b/.test(name);

/** The person a listed device belongs to, for who may be told. */
const personOn = (
  { personId }: Session,
  whose: ((person: string) => PersonShown | undefined) | undefined,
): Pick<DeviceSummary, "person"> => {
  const person = personId === null ? undefined : whose?.(personId);
  return person === undefined ? {} : { person };
};

export const isMachine = (session: { scopes: readonly Scope[] }): boolean =>
  session.scopes.includes("work");

export function createDevices(options: DevicesOptions): Devices {
  const { rows, clock, ended, sharingChanged } = options;
  const now = (): number => clock.now();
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
  let joined = rows.joined();
  const waiting = new Map<string, Join>();
  let answered: ShellJoining["answered"];
  // No count of failed pairings is kept: a 100-bit code cannot be guessed, and dropping codes
  // after failures would let any program on the network keep the owner from pairing at all.
  let codes: Code[] = [];
  let offs = 0;

  const state = (): Sharing => ({
    on: sharing,
    devices: [...sessions.values()].filter((session) => !isMachine(session)).length,
  });
  let told = JSON.stringify(state());
  /** The shell is told only when what it carries changed. */
  const tell = (): void => {
    const current = JSON.stringify(state());
    if (current === told) return;
    told = current;
    sharingChanged();
  };

  const liveCodes = (): Code[] => {
    const at = now();
    codes = codes.filter((code) => code.expiresAt > at);
    return codes;
  };
  /** The last moment the session is good. */
  const endsAt = (session: Session): number =>
    session.claimed
      ? Math.max(session.lastSeenAt, session.lastUse) + DEVICE_SESSION_TTL_MS
      : session.createdAt + UNCLAIMED_SESSION_MS;
  const expired = (session: Session): boolean => now() > endsAt(session);
  /** Whether the owner's mark holds on it now. */
  const holdsMark = (session: Session): boolean =>
    session.ownerDevice &&
    session.personId === null &&
    !expired(session) &&
    !isMachine(session) &&
    session.scopes.includes("operate");

  /** The one way a session ends: its row goes, its sockets are closed, the shell is told. */
  const end = (ids: readonly string[], removed = false): void => {
    const gone = ids.flatMap((id) => {
      const session = sessions.get(id);
      return session !== undefined && sessions.delete(id) ? [session] : [];
    });
    for (const session of gone) {
      if (isMachine(session)) rows.endMachine(session.id, session.hash.toString("hex"));
      else if (removed) rows.endRemoved(session.id, session.hash.toString("hex"));
      else rows.remove(session.id);
    }
    const machines = gone.filter(isMachine).map(({ id, name }) => ({ id, name }));
    if (gone.length > 0)
      ended(
        gone.map(({ id }) => id),
        machines,
        removed,
      );
    tell();
  };
  /** Ends the sessions past their time and returns the rest. */
  const live = (): Session[] => {
    end([...sessions.values()].filter(expired).map((session) => session.id));
    return [...sessions.values()];
  };

  // One timer, for the earliest end; it ends what is due and waits for the next.
  let timer: { at: number; cancel: () => void } | undefined;
  const schedule = (): void => {
    const next = Math.min(...[...sessions.values()].map(endsAt));
    if (!Number.isFinite(next)) {
      timer?.cancel();
      timer = undefined;
      return;
    }
    if (timer !== undefined && timer.at <= next) return;
    timer?.cancel();
    const wait = Math.min(Math.max(next - now() + 1, 0), MAX_TIMER_MS);
    timer = {
      at: next,
      cancel: clock.after(wait, () => {
        timer = undefined;
        live();
        schedule();
      }),
    };
  };
  schedule();

  const flush = (session: Session): void => {
    if (session.lastUse <= session.lastSeenAt) return;
    session.lastSeenAt = session.lastUse;
    rows.seen(session.id, session.lastSeenAt);
  };

  /**
   * A code or a session is for the host it names, or with none for the owner's own hosts: a
   * device paired through one host is never let in through another.
   */
  const fits = (host: string | null, via: Via): boolean =>
    host === null ? !via.deviceHost : host === via.host;

  /** A device counts once it has connected with its session, and runs here once it said so. */
  const noteJoined = (session: Session): void => {
    if (isMachine(session)) return;
    const level: Joined = session.here === true ? "here" : "device";
    if (joined === "here" || joined === level) return;
    rows.setJoined((joined = level));
    if (doorWaits()) options.joinsChanged?.();
  };

  /** A use of a live session: its last use moves, and is written once in a while. */
  const touch = (session: Session, active = true): void => {
    if (!session.claimed) {
      session.claimed = true;
      rows.claim(session.id);
      noteJoined(session);
    }
    session.lastUse = now();
    if (active) session.activeAt = session.lastUse;
    if (session.lastUse - session.lastSeenAt < LAST_SEEN_WRITE_MS) return;
    session.lastSeenAt = session.lastUse;
    rows.seen(session.id, session.lastSeenAt);
  };

  /** Takes the request out of those waiting; false when it was not there. */
  const unwait = (join: Join): boolean => {
    if (waiting.get(join.id) !== join) return false;
    waiting.delete(join.id);
    join.cancel();
    options.joinsChanged?.();
    return true;
  };
  const endJoin = (join: Join, end: JoinEnd): void => {
    if (unwait(join)) join.ended(end);
  };
  /** Whether a device that gives a code made for the control socket waits, as things are now. */
  const doorWaits = (): boolean => {
    const { waitForYes = "never" } = options;
    return waitForYes === "always"
      ? joined !== undefined
      : waitForYes === "after-here" && joined === "here";
  };
  const waits = (code: Pick<Code, "door">): boolean => code.door && doorWaits();
  const mightLetIn = (id: string): boolean => {
    const session = sessions.get(id);
    return (
      session !== undefined &&
      !expired(session) &&
      !isMachine(session) &&
      session.here !== true &&
      session.scopes.includes("manage")
    );
  };
  const mayLetIn = (id: string): boolean => mightLetIn(id) && sessions.get(id)?.here === false;

  const request = ({ id, codeId, name, askedAt, expiresAt }: Join): JoinRequest => ({
    id,
    codeId,
    // An app shows it in quotation marks of its own.
    name: name.replace(QUOTES, "'"),
    askedAt,
    expiresAt,
  });

  /** The codes made for a person are told again, once one ends too. */
  let inviteEnds: (() => void) | undefined;
  const invitesSaid = (): void => {
    inviteEnds?.();
    inviteEnds = undefined;
    const ends = liveCodes().flatMap((code) => (code.person ? [code.expiresAt] : []));
    if (ends.length > 0)
      inviteEnds = clock.after(Math.max(Math.min(...ends) - now(), 0) + 1, invitesSaid);
    options.invitesChanged?.();
  };
  const invites = (): Invite[] =>
    liveCodes().flatMap(({ id, expiresAt, person }) =>
      person === undefined ? [] : [{ ...person, codeId: id, expiresAt }],
    );

  /** Opens a session for a device that gave `code`; undefined when its person can't join. */
  const open = (code: Code, name: string, here: boolean | undefined): Redeemed | undefined => {
    codes = codes.filter((each) => each !== code);
    const token = randomBytes(TOKEN_BYTES).toString("base64url");
    const at = now();
    const session: Session = {
      id: randomUUID(),
      name,
      scopes: [...(code.work ? WORK_SCOPES : DEVICE_SCOPES)],
      hash: digest(token),
      host: code.host,
      createdAt: rows.joinsAt(at, code.person?.joins !== undefined),
      lastSeenAt: at,
      lastUse: at,
      claimed: false,
      ownerDevice: false,
      here,
      personId: code.person?.personId ?? null,
      madeBy: code.person ? (code.person.by ?? rows.ownerPerson()) : null,
      pushAddress: null,
      pushChoices: null,
      pushKey: null,
    };
    if (code.person !== undefined) invitesSaid();
    const row = { ...session, tokenHash: session.hash.toString("hex") };
    if (!rows.insert(row, code.person?.joins)) return undefined;
    sessions.set(session.id, session);
    schedule();
    tell();
    return { id: session.id, token, scopes: [...session.scopes], codeId: code.id, createdAt: at };
  };

  return {
    makeCode(host, work = false, door = false, person, by = null) {
      const before = liveCodes();
      const full = before.length >= MAX_LIVE_CODES;
      const oldest = person ? undefined : before.find((each) => each.person === undefined);
      if (full && oldest === undefined) return { refused: TOO_MANY_CODES };
      const bytes = randomBytes(CODE_CHARS);
      const code = [...bytes].map((byte) => CODE_ALPHABET[byte & 31]).join("");
      const expiresAt = now() + PAIR_CODE_TTL_MS;
      const codeId = randomUUID();
      const hash = digest(code);
      const made: Code = { id: codeId, hash, expiresAt, host, work, door, person, by };
      codes = [...(full ? before.filter((each) => each !== oldest) : before), made];
      if (!sharing) rows.setSharing((sharing = true));
      tell();
      if (person !== undefined) invitesSaid();
      return { code, codeId, expiresAt };
    },
    findCode(given, via, work = false) {
      const hash = digest(given.toUpperCase());
      // Every live code is compared, in constant time, whichever matches.
      let found: Code | undefined;
      for (const code of liveCodes()) if (timingSafeEqual(code.hash, hash)) found = code;
      return found?.work === work && fits(found.host, via) ? found : undefined;
    },
    redeem(code, name, asker) {
      if (!waits(code)) {
        const session = open(code, name, asker?.here);
        return session === undefined ? { refused: "credential" } : { session };
      }
      if (asker?.waits !== true) return { refused: "protocol" };
      if (asker.nobody?.() === true) return { refused: "nobody" };
      codes = codes.filter((each) => each !== code);
      const askedAt = now();
      const join: Join = {
        id: randomUUID(),
        codeId: code.id,
        name,
        askedAt,
        expiresAt: askedAt + JOIN_WAIT_MS,
        ended: asker.ended,
        there: () => asker.there?.() ?? true,
        // A code that waits is the control socket's, never one made for a person, so it opens.
        letIn: () => asker.letIn(open(code, name, asker.here)!),
        cancel: clock.after(JOIN_WAIT_MS, () => endJoin(join, "expired")),
      };
      const oldest = waiting.size >= MAX_WAITING_JOINS ? [...waiting.values()][0] : undefined;
      if (oldest !== undefined) endJoin(oldest, "expired");
      waiting.set(join.id, join);
      options.joinsChanged?.();
      return { waiting: request(join) };
    },
    waits,
    joined: () => joined,
    drop(id) {
      const join = waiting.get(id);
      if (join !== undefined) unwait(join);
    },
    answer(id, yes, by) {
      const join = waiting.get(id);
      if (join === undefined) return NO_SUCH_REQUEST;
      if (yes && (by === undefined || !mayLetIn(by))) return LET_IN_ELSEWHERE;
      if (!yes) {
        answered = { id, yes };
        endJoin(join, "declined");
        return undefined;
      }
      if (join.there()) answered = { id, yes };
      unwait(join);
      if (!join.there()) return NO_SUCH_REQUEST;
      join.letIn();
      return undefined;
    },
    joins: () =>
      doorWaits() || waiting.size > 0
        ? { requests: [...waiting.values()].map(request), ...(answered && { answered }) }
        : undefined,
    mayLetIn,
    isHere: (id) => sessions.get(id)?.here === true,
    mightLetIn,
    setHere(id, here) {
      const session = sessions.get(id);
      if (session === undefined || session.here === true || session.here === here) return;
      session.here = here;
      rows.setHere(id, here);
      noteJoined(session);
      // It may say yes now, or no longer: what it is shown of those waiting says so.
      if (waiting.size > 0) options.joinsChanged?.();
    },
    authenticate(token, via) {
      if (!sharing) return undefined;
      const hash = digest(token);
      // As for codes: every session is compared and none ends the loop early.
      let found: Session | undefined;
      for (const session of live()) if (timingSafeEqual(session.hash, hash)) found = session;
      if (found === undefined || !fits(found.host, via)) return undefined;
      const seenAt = found.lastUse;
      touch(found);
      return { id: found.id, scopes: [...found.scopes], seenAt };
    },
    use(id, active = true) {
      const session = sessions.get(id);
      if (session === undefined) return false;
      if (expired(session)) {
        end([id]);
        return false;
      }
      if (active !== "recheck") touch(session, active);
      return true;
    },
    flush(id) {
      const session = sessions.get(id);
      if (session !== undefined) flush(session);
    },
    revoke(id, machine = false) {
      const session = sessions.get(id);
      if (session === undefined || isMachine(session) !== machine) return false;
      end([id]);
      return true;
    },
    machineEnded: (token) => rows.endedMachine(digest(token).toString("hex")),
    name: (id) => sessions.get(id)?.name,
    phone(id) {
      const session = sessions.get(id);
      return session !== undefined && isIPhone(session);
    },
    person: (id) => sessions.get(id)?.personId ?? null,
    madeBy: (id) => sessions.get(id)?.madeBy ?? null,
    joinedAfter(id, since) {
      const person = sessions.get(id)?.personId ?? null;
      if (person === null) return [];
      // Kept in the order they joined.
      const all = [...sessions.values()];
      return all
        .slice(all.findIndex((each) => each.id === id) + 1)
        .filter((each) => each.personId === person && each.createdAt >= since && !expired(each))
        .map((each) => each.id);
    },
    others(id) {
      const person = sessions.get(id)?.personId ?? null;
      if (person === null) return undefined;
      return [...sessions.values()]
        .filter((each) => each.personId === person && each.id !== id && !expired(each))
        .map((each) => each.id);
    },
    joinedAt(id) {
      const session = sessions.get(id);
      return session && isMachine(session) ? 0 : session?.createdAt;
    },
    invites,
    dropInvites(which) {
      const gone = new Set(invites().flatMap((each) => (which(each) ? [each.codeId] : [])));
      if (gone.size === 0) return;
      codes = codes.filter((code) => !gone.has(code.id));
      invitesSaid();
    },
    dropCodesOf(person) {
      const kept = liveCodes().filter(
        (code) => code.by !== person && code.person?.personId !== person,
      );
      if (kept.length === codes.length) return;
      codes = kept;
      invitesSaid();
    },
    endPerson: (person) =>
      end(
        [...sessions.values()].flatMap((each) => (each.personId === person ? [each.id] : [])),
        true,
      ),
    wasRemoved: (token) => rows.wasRemoved(digest(token).toString("hex")),
    ownedBy: (person) =>
      // Read while the record is, so it ends no session past its time.
      [...sessions.values()]
        .filter((each) =>
          person === null ? holdsMark(each) : each.personId === person && !expired(each),
        )
        .map(({ id, name }) => ({ id, name })),
    unmarked: (since = Infinity) =>
      [...sessions.values()].filter(
        (each) =>
          !isMachine(each) &&
          !each.ownerDevice &&
          each.personId === null &&
          each.createdAt < since &&
          !expired(each),
      ).length,
    has: (person) =>
      [...sessions.values()].some((each) => each.personId === person && !expired(each)),
    withDevice: () =>
      [
        ...new Set(
          [...sessions.values()].flatMap((each) =>
            each.personId === null || expired(each) ? [] : [each.personId],
          ),
        ),
      ].toSorted(),
    rename(id, name) {
      const session = live().find((each) => each.id === id && !isMachine(each));
      if (session === undefined) return false;
      session.name = name;
      rows.rename(id, name);
      options.renamed?.();
      return true;
    },
    setOwnerDevice(id, ownerDevice) {
      const session = live().find((each) => each.id === id && !isMachine(each));
      if (session === undefined) return false;
      if (session.ownerDevice === ownerDevice) return true;
      if (!rows.setOwnerDevice(id, ownerDevice)) return false;
      session.markVersion = (session.markVersion ?? 0) + 1;
      session.ownerDevice = ownerDevice;
      options.marked?.(id, ownerDevice);
      return true;
    },
    markable(id, readOnly) {
      // Like markOf, a read for a shell or a card mustn't end any sessions.
      const session = readOnly ? sessions.get(id) : live().find((each) => each.id === id);
      if (
        !sharing ||
        session === undefined ||
        (readOnly && expired(session)) ||
        isMachine(session) ||
        session.ownerDevice ||
        session.personId !== null ||
        !session.scopes.includes("operate")
      )
        return undefined;
      return { name: session.name, createdAt: session.createdAt };
    },
    markOf(id) {
      // Read while the record is, so it ends no session past its time.
      const session = sessions.get(id);
      if (session === undefined || expired(session) || isMachine(session)) return undefined;
      if (session.personId !== null) return undefined;
      const { name, ownerDevice } = session;
      if (ownerDevice) return { name, mark: "done" };
      // An iPhone's app has to show the code: one that hasn't said it can may be from before.
      const can = !isIPhone(session) || session.markCode === true;
      return { name, ...(can && { mark: "can" as const }) };
    },
    hasOwners: () => [...sessions.values()].some(holdsMark),
    setMarkCode(id, markCode) {
      const session = sessions.get(id);
      if (session === undefined) return false;
      const was = session.markCode === true;
      session.markCode = markCode;
      return was !== markCode && isIPhone(session);
    },
    setShowsWidgets(id, shows) {
      const session = sessions.get(id);
      if (session === undefined || (session.showsWidgets === true) === shows) return;
      session.showsWidgets = shows;
      rows.setShowsWidgets(id, shows);
    },
    showsWidgets(id) {
      const session = sessions.get(id);
      return session !== undefined && session.showsWidgets === true && isIPhone(session);
    },
    ownerApproval(id) {
      const session = sessions.get(id);
      const version = session?.markVersion;
      return () =>
        sharing &&
        session !== undefined &&
        sessions.get(id) === session &&
        session.markVersion === version &&
        holdsMark(session);
    },
    setPush(id, address, given, givenKey = null) {
      const session = live().find((each) => each.id === id);
      if (session === undefined) return false;
      // Switching off new activities must leave the engine able to end one already on screen.
      const activities = session.pushChoices?.activities;
      if (activities) given = { ...given, activities };
      const clear = address === null && !hasScreens(given);
      const widgetSentAt = session.pushChoices?.widgetSentAt;
      const choices = clear || !given || Object.keys(given).length === 0 ? null : given;
      const kept = widgetSentAt === undefined ? choices : { ...choices, widgetSentAt };
      const key = clear ? null : givenKey;
      // The same address, choices and key again write nothing.
      const same =
        JSON.stringify([session.pushChoices, session.pushKey]) === JSON.stringify([kept, key]);
      if (session.pushAddress === address && same) {
        // A response to the previous registration must not disable this one.
        session.pushChoices = kept;
        return true;
      }
      session.pushAddress = address;
      session.pushChoices = kept;
      session.pushKey = key;
      rows.setPush(id, address, kept, key);
      return true;
    },
    widgetSent(id, at) {
      const session = sessions.get(id);
      if (!session?.pushChoices) return;
      session.pushChoices.widgetSentAt = at;
      rows.setPush(id, session.pushAddress, session.pushChoices, session.pushKey);
    },
    keepActivity(id, turnId, keep) {
      const session = sessions.get(id);
      const choices = session?.pushChoices;
      if (!session || !choices) return;
      const activities = (choices.activities ?? []).filter((each) => each.turnId !== turnId);
      if (keep) activities.push(keep);
      if (activities.length) choices.activities = activities;
      else delete choices.activities;
      rows.setPush(id, session.pushAddress, choices, session.pushKey);
    },
    pushTargets: () =>
      live().flatMap(({ id, pushAddress: address, pushChoices: choices, pushKey: key, scopes }) =>
        address === null && !hasScreens(choices) ? [] : [{ id, address, choices, key, scopes }],
      ),
    dropPush(id, address) {
      const session = sessions.get(id);
      if (session?.pushAddress !== address) return;
      session.pushAddress = null;
      if (!hasScreens(session.pushChoices)) {
        const sent = session.pushChoices?.widgetSentAt;
        session.pushChoices = sent === undefined ? null : { widgetSentAt: sent };
        session.pushKey = null;
      }
      rows.setPush(id, null, session.pushChoices, session.pushKey);
    },
    list: (connected, view = "devices", since, whose) =>
      live()
        .filter((session) => isMachine(session) === (view === "machines"))
        .map((session) => ({
          id: session.id,
          name: session.name,
          createdAt: session.createdAt,
          lastSeenAt: Math.max(session.lastSeenAt, session.lastUse),
          connected: connected(session.id),
          ...personOn(session, whose),
          ...(view === "machines" &&
            rows.twoConnected(session.id) && { twoConnected: true as const }),
          ...(view !== "machines" &&
            session.activeAt !== undefined && { activeAt: session.activeAt }),
          ...(view === "owner" && isIPhone(session) && { iphone: true as const }),
          ...(view === "owner" &&
            (session.ownerDevice
              ? { ownerDevice: true as const }
              : session.personId === null && {
                  mayMark: since === undefined ? ("alone" as const) : ("team" as const),
                  ...(since !== undefined &&
                    session.createdAt >= since && { waits: true as const }),
                  ...(isIPhone(session) && { markCode: session.markCode === true }),
                })),
        })),
    offs: () => offs,
    off() {
      offs += 1;
      const all = [...sessions.keys()];
      const invited = codes.some((code) => code.person);
      codes = [];
      if (invited) invitesSaid();
      rows.setSharing((sharing = false));
      end(all);
      for (const join of [...waiting.values()]) endJoin(join, "declined");
    },
    hosts() {
      const hosts = [...live(), ...liveCodes()].map((each) => each.host);
      return new Set(hosts.filter((host) => host !== null));
    },
    sharing: state,
    close() {
      for (const session of sessions.values()) flush(session);
      for (const join of waiting.values()) join.cancel();
      waiting.clear();
      timer?.cancel();
      timer = undefined;
      inviteEnds?.();
    },
  };
}

/** Who sent a call: a device session's id, or none for the owner, and the host it came in by. */
export interface Caller {
  /** Effective manage scope at the time of this request. */
  canManage?: boolean;
  deviceId: string | undefined;
  /** The owner credential on the engine's loopback listener, determined by the server. */
  localOwner?: true;
  /** The control socket: a code made for it may make the device that gives it wait for a yes. */
  door?: true;
  /** The original owner: their credential, or a device they marked as theirs. */
  owner?: true;
  /** With a team, whose its device is, as now. */
  role?: Standing;
  /** Who it is, as a command's messages keep them; undefined for one that may send none. */
  from?: From;
  /** With a team, why it can't write in the chat, nor change its notes; undefined where it can. */
  cantWrite?: (taskId: string) => string | undefined;
  /** The name from this authenticated pairing, never from the call's payload. */
  deviceName?: string;
  /** Whether its device session has ended since the call came, for a call that was held. */
  removed?: () => boolean;
  host: string;
  /** It came in by the owner's own hosts, here or through a forward: no phone can use its host. */
  ownHost?: true;
  /** An app without the owner's scope, which signs an agent in by code, from another computer. */
  signsInByCode?: true;
}

type Answered = ReturnType<DirectRequest>;
export type DeviceCall = (payload: Payload, caller: Caller) => Answered | Promise<Answered>;

/** Why another Owner gets no code that doesn't say whose the device is. */
const NAME_WHOSE =
  "To add a device of yours, use Add a device next to your name in Settings › People.";
const NO_SUCH_REQUEST = "That device isn't waiting any more.";
const LET_IN_ELSEWHERE = "To let it in, answer on another device.";
const NO_SUCH_MACHINE = "No such machine.";
const SHARING_TURNED_OFF = "Sharing was turned off. No code was made.";
const DEVICE_OWN_HOST = "A device can only name the host it came in by.";
const HOST_OR_LAN = "A host or the local network may be asked for, not both.";
const PUSH_NO_DEVICE = "Only a paired device can keep a push address.";
const PUSH_BAD_ADDRESS = "That push address can't be used.";
const PUSH_BAD_CHOICES = "Those notification choices can't be used.";
const PUSH_BAD_KEY = "That notification key can't be used.";

/** A push address: printable ASCII, 1 to `PUSH_ADDRESS_MAX_CHARS` characters. */
export const isPushAddress = (value: unknown): value is string =>
  typeof value === "string" &&
  value.length <= PUSH_ADDRESS_MAX_CHARS &&
  /^[\x20-\x7e]+$/.test(value);

/** How codes for people are made and taken back (`invites.ts`), read from the record as asked. */
export interface PeopleWays {
  invite(payload: Payload, caller: Caller): PersonCode | { refused: string };
  device(payload: Payload, caller: Caller): PersonCode | { refused: string };
  cancel(payload: Payload, caller: Caller): Answered;
  /** Whether a device that joins now, with a code that names nobody, waits for the owner's mark. */
  waits(): boolean;
}

/** The engine's listener on the local network, as the calls on devices see it. */
export interface DevicesLan {
  shown(): LanShown | undefined;
  /** Turns it off at once. */
  off(): void;
  /** Tries a port another program held once more: the port, if it is still held. */
  retry(): Promise<number | undefined>;
}

/**
 * The calls on devices and on machines bots work on. `closeAll` closes every socket of a device,
 * whether or not its session is held; `ownHost` is the host a code the owner makes without naming
 * one carries, when there is one: a `host` of null names none. With no tunnel host, a code the
 * owner makes without one is for the local network while `lan` listens there, as is one asked for
 * with `lan: true`: its answer names the first private address with the listener's port, and the
 * pin. A work code is made by the same rules for its host. Each answer names the engine's `key`,
 * for a device to check. With no key to show there is no code but one for this computer itself:
 * what brings a client to its loopback, SSH among them, has told the computer already.
 * `phone: true`, from a device on this computer, asks for one a phone can use: made as the owner's
 * with no host, or refused with none. For an app that says it runs here, a port another program
 * held is tried once more first, and a refusal names it. `mark` is how a device is marked as the
 * owner's own: with none, no device may ask. `nameOf` names a person of the team. `people` is how a
 * code is made for one, by the same rules for its host.
 */
export function deviceCalls(
  devices: Devices,
  engineId: string,
  closeAll: () => void,
  ownHost?: () => Promise<string | undefined>,
  lan?: DevicesLan,
  key?: EngineKey,
  mark?: MarkWays,
  nameOf?: (person: string) => string | undefined,
  people?: PeopleWays,
): Readonly<Record<string, DeviceCall>> {
  const deviceId = (payload: Payload): string | undefined =>
    typeof payload.deviceId === "string" ? payload.deviceId : undefined;
  const createCode =
    (work: boolean, whose?: () => PersonCode | { refused: string }): DeviceCall =>
    (payload, caller) => {
      // A code that names nobody is for the original owner's own devices.
      if (!work && whose === undefined && caller.deviceId !== undefined)
        if (devices.person(caller.deviceId) !== null) return { refused: NAME_WHOSE };
      const names = Object.keys(payload);
      const phone = payload.phone === true && names.length === 1 && !work;
      if (!phone && names.some((name) => name !== "host" && name !== "lan")) {
        return { refused: "Only a host may be given." };
      }
      if (payload.lan !== undefined && (payload.lan !== true || payload.host !== undefined)) {
        return { refused: HOST_OR_LAN };
      }
      // A work code goes with the engine's id, which the joining machine checks in its welcome.
      const own = work ? { engineId } : {};
      const door = caller.door === true;
      const madeFor = (host: string | null, said: Payload): Answered => {
        const found = key?.now();
        const missing = found !== undefined && "refused" in found;
        if (missing && host !== null) return found;
        const shown = found === undefined || missing ? {} : { key: found.pin };
        // Asked as it is made: a role may have changed while the tunnel's host was looked up.
        const person = whose?.();
        if (person !== undefined && "refused" in person) return person;
        const by = caller.deviceId === undefined ? null : devices.person(caller.deviceId);
        const made = devices.makeCode(host, work, door, person, by);
        if ("refused" in made) return made;
        return {
          value: {
            ...made,
            ...said,
            ...shown,
            ...own,
            ...(person && { personId: person.personId }),
            ...(!work && !person && people?.waits() && { waitsForMark: true }),
          },
        };
      };
      const make = (host: string | null): Answered => madeFor(host, { host });
      /** A code for the local network, good by whichever of its addresses it is redeemed. */
      const makeLan = (shown: LanShown | undefined): Answered => {
        const first = shown?.addresses[0];
        // With no key it doesn't listen, and that is why.
        if (shown === undefined || first === undefined)
          return noKeyOf(key) ?? { refused: LAN_NO_ADDRESS };
        return madeFor(LAN_HOST, { host: `${first}:${shown.port}`, pin: shown.pin });
      };
      // A code for the local network, asked for on purpose: refused, never made for another host,
      // when the engine does not listen there now.
      if (payload.lan === true) {
        if (caller.deviceId !== undefined && caller.host !== LAN_HOST) {
          return { refused: DEVICE_OWN_HOST };
        }
        return makeLan(lan?.shown());
      }
      // The owner's code for this computer itself.
      if (payload.host === null && caller.deviceId === undefined) return make(null);
      let host: string | null = null;
      if (payload.host !== undefined) {
        host = hostName(payload.host) ?? null;
        if (host === null) return { refused: "The host is not a name or address with a port." };
      }
      // A device lets others in only by the host it came in by itself. One on this computer that asks
      // for a phone's code gets what the owner would: no phone could use its own host.
      if (caller.deviceId !== undefined && !(phone && caller.ownHost)) {
        if (caller.host === LAN_HOST) {
          return host === null ? makeLan(lan?.shown()) : { refused: DEVICE_OWN_HOST };
        }
        if (host !== null && host !== caller.host) return { refused: DEVICE_OWN_HOST };
        return make(caller.host);
      }
      if (payload.host !== undefined) return make(host);
      // The owner's with none: the tunnel's host while it serves the engine, which reaches it from
      // anywhere; else the local network while the engine listens there; else none.
      const lanOrNone = (): Answered => {
        const shown = lan?.shown();
        if (shown !== undefined && shown.addresses.length > 0) return makeLan(shown);
        return noKeyOf(key) ?? (phone ? { refused: NO_PHONE_HOST } : make(null));
      };
      // Sharing turned off while something was looked up: no code turns it on again. A device
      // removed meanwhile gets none: one made would also push out the oldest live code.
      const asked = devices.offs();
      const endedMeanwhile = (): { refused: string } | undefined => {
        if (devices.offs() !== asked) return { refused: SHARING_TURNED_OFF };
        return caller.removed?.() ? { refused: NO_SUCH_DEVICE } : undefined;
      };
      const here = phone && caller.deviceId !== undefined && devices.isHere(caller.deviceId);
      const lanOrPort = (): Answered | Promise<Answered> => {
        const answer = lanOrNone();
        if (!here || lan === undefined) return answer;
        if (!("refused" in answer) || answer.refused !== NO_PHONE_HOST) return answer;
        return lan.retry().then((port) => {
          const taken = port !== undefined && { refused: lanPortTaken(port) };
          return endedMeanwhile() ?? (taken || lanOrNone());
        });
      };
      if (ownHost === undefined) return lanOrPort();
      return ownHost().then(
        (own) => endedMeanwhile() ?? (own === undefined ? lanOrPort() : make(own)),
      );
    };
  /**
   * A code for a person, taking what `device.code.create` does beside what says who it is for.
   * Refused at once for whoever may not, before any host is looked at.
   */
  const createFor =
    (
      names: readonly string[],
      find: (given: Payload, caller: Caller) => PersonCode | { refused: string },
    ): DeviceCall =>
    (payload, caller) => {
      const whose = (): PersonCode | { refused: string } => find(payload, caller);
      const first = whose();
      if ("refused" in first) return first;
      const rest = Object.entries(payload).filter(([key]) => !names.includes(key));
      return createCode(false, whose)(Object.fromEntries(rest), caller);
    };
  /**
   * With a team, no code is made for another computer or a phone where it is sure that no device
   * can be marked: one that joined would wait for good. The owner's app here can always mark one, while it is open.
   */
  const createOwn: DeviceCall = (payload, caller) => {
    const make = () => createCode(false)(payload, caller);
    // The owner's app, or the administrator with `sudo`, who can confirm a mark too.
    if (caller.deviceId === undefined && caller.door !== true) return make();
    if (!people?.waits() || mark === undefined || mark.ownerApp()) return make();
    const person = caller.deviceId === undefined ? null : devices.person(caller.deviceId);
    if (payload.host === null || person !== null) return make();
    return mark.terminal().then((way) => {
      if (caller.removed?.()) return { refused: NO_SUCH_DEVICE };
      if (mark.ownerApp()) return make();
      if (way === "unconfirmable") return { refused: MARK_WORDS.unconfirmable };
      return way === "not-administrator" ? { refused: MARK_WORDS.notAdministrator } : make();
    });
  };
  /**
   * The device is no longer the owner's own; false for no such device. The mark is one write
   * (`EngineRecord.markDevice`), so a device still marked after a fault had nothing changed.
   */
  const unmark = (id: string): boolean => {
    try {
      return devices.setOwnerDevice(id, false);
    } catch (cause) {
      const now = devices.markOf(id);
      if (now?.mark !== "done") throw cause;
      throw new NothingKept(MARK_WORDS.stillYours(now.name), { cause });
    }
  };
  return {
    "device.code.create": createOwn,
    ...(people && {
      "person.invite": createFor(["name", "role"], people.invite),
      "person.device.code": createFor(["personId"], people.device),
      "person.invite.cancel": people.cancel,
    }),
    "machine.code.create": createCode(true),
    "device.revoke"(payload) {
      const id = deviceId(payload);
      if (id === undefined || !devices.revoke(id)) return { refused: NO_SUCH_DEVICE };
      return { value: null };
    },
    // At once, while the machine is away too: its bots work on this engine from their next task.
    "machine.remove"(payload) {
      const id = typeof payload.machineId === "string" ? payload.machineId : undefined;
      if (id === undefined || !devices.revoke(id, true)) return { refused: NO_SUCH_MACHINE };
      return { value: null };
    },
    // A yes or a no to a device waiting to join. Only a device on another computer says yes.
    "device.join.answer"(payload, caller) {
      const { requestId, yes } = payload;
      const keys = Object.keys(payload);
      if (
        typeof requestId !== "string" ||
        typeof yes !== "boolean" ||
        keys.some((key) => key !== "requestId" && key !== "yes")
      ) {
        return { refused: "Name the request, and say yes or no." };
      }
      const refused = devices.answer(requestId, yes, caller.deviceId);
      return refused === undefined ? { value: null } : { refused };
    },
    // Where the calling socket's own device runs. Said after its welcome and not in its hello, which
    // an engine from before this would refuse: there the call is unknown, and nothing else changes.
    "device.here"({ here, ...rest }, caller) {
      if (typeof here !== "boolean" || Object.keys(rest).length > 0) {
        return { refused: "Say whether this device runs here." };
      }
      if (caller.deviceId === undefined) return { refused: NO_SUCH_DEVICE };
      devices.setHere(caller.deviceId, here);
      return { value: null };
    },
    "device.rename"(payload) {
      const id = deviceId(payload);
      if (!isDeviceName(payload.name)) return { refused: "That name can't be used." };
      if (id === undefined || !devices.rename(id, payload.name)) return { refused: NO_SUCH_DEVICE };
      return { value: null };
    },
    // Only the owner, on the engine's own computer. A mark needs the code that device is shown.
    "device.owner.set"(payload, caller) {
      if (!caller.localOwner || caller.deviceId !== undefined) return { refused: "not allowed" };
      const id = deviceId(payload);
      const withCode = payload.code !== undefined;
      if (
        typeof payload.ownerDevice !== "boolean" ||
        (withCode && payload.ownerDevice !== true) ||
        Object.keys(payload).some((key) => !["deviceId", "ownerDevice", "code"].includes(key))
      ) {
        return { refused: "Choose whether this is your device." };
      }
      if (id === undefined) return { refused: NO_SUCH_DEVICE };
      if (payload.ownerDevice) {
        // A person's device stays theirs: the mark would say it is the owner's as well.
        const person = devices.person(id);
        if (person !== null) {
          return { refused: `This device belongs to ${nameOf?.(person) ?? "someone else"}.` };
        }
        if (!withCode) return { refused: MARK_WORDS.needsCode };
        const asked = devices.markable(id);
        if (mark === undefined || asked === undefined) return { refused: NO_SUCH_DEVICE };
        const taken = mark.requests.takeFor(id, payload.code);
        if ("left" in taken) return { refused: MARK_WORDS.wrongCode };
        try {
          const marked = devices.setOwnerDevice(id, true);
          taken.told(marked ? "marked" : "gone");
          return marked ? { value: null } : { refused: NO_SUCH_DEVICE };
        } catch (cause) {
          // One write, as in `unmark`: marked all the same, only what came after it failed.
          if (devices.markOf(id)?.mark === "done") {
            taken.told("marked");
            return { value: null };
          }
          taken.told("failed");
          throw new NothingKept(MARK_WORDS.failed(asked.name), { cause });
        }
      }
      if (!unmark(id)) return { refused: NO_SUCH_DEVICE };
      return { value: null };
    },
    // From any device of the owner's that manages the others, on whichever computer it is.
    "device.owner.unmark"(payload) {
      const id = deviceId(payload);
      if (id === undefined || Object.keys(payload).length !== 1 || !unmark(id))
        return { refused: NO_SUCH_DEVICE };
      return { value: null };
    },
    // Whether the calling device is marked as the owner's own, and if not, where its code could be
    // given: in the administrator's Terminal, or in the owner's app on the engine's own computer.
    "device.owner.get"(payload, caller) {
      const id = caller.deviceId;
      if (id === undefined || mark === undefined) return { refused: MARK_WORDS.onlyDevice };
      if (Object.keys(payload).length > 0) return { refused: MARK_WORDS.askNothing };
      const mine = () => devices.ownerApproval(id)();
      if (mine()) return { value: { mine: true } };
      const none = { value: { mine: false, terminal: "no", app: false } };
      if (devices.markable(id) === undefined) return none;
      return mark.terminal().then((terminal): Answered => {
        // Marked, removed or given to a person while `sudo` was asked.
        if (mine()) return { value: { mine: true } };
        if (devices.markable(id) === undefined) return none;
        return { value: { mine: false, terminal, app: mark.ownerApp() } };
      });
    },
    "device.owner.drop"(payload, caller) {
      const id = caller.deviceId;
      if (id === undefined) return { refused: MARK_WORDS.onlyDevice };
      if (Object.keys(payload).length > 0) return { refused: MARK_WORDS.askNothing };
      if (!unmark(id)) return { refused: NO_SUCH_DEVICE };
      return { value: null };
    },
    // The calling device asks to be marked as the owner's own: its code, shown to it alone, and
    // whether the administrator's Terminal can confirm it here, or the owner's app is there for it.
    "device.owner.ask"(payload, caller) {
      const id = caller.deviceId;
      if (id === undefined || mark === undefined) return { refused: MARK_WORDS.onlyDevice };
      if (Object.keys(payload).length > 0) return { refused: MARK_WORDS.askNothing };
      if (devices.markable(id) === undefined) return { refused: MARK_WORDS.notMarkable };
      return mark.terminal().then((terminal): Answered => {
        // Removed, marked or given to a person while `sudo` was asked.
        if (devices.markable(id) === undefined || caller.removed?.() === true)
          return { refused: MARK_WORDS.notMarkable };
        const { program } = mark;
        const shown = terminal === "yes" && program !== undefined ? { program } : {};
        return {
          value: {
            ...mark.requests.ask(id),
            terminal,
            app: mark.ownerApp(),
            name: devices.name(id),
            ...shown,
          },
        };
      });
    },
    // A device's own push address and its choices, which replace those it gave before: only the
    // calling socket's device, never another's. No answer carries the address back.
    "device.push.set"(payload, caller) {
      if (caller.deviceId === undefined) return { refused: PUSH_NO_DEVICE };
      const { address, widgets, activityStart, ...rest } = payload;
      if (address !== undefined && !isPushAddress(address)) return { refused: PUSH_BAD_ADDRESS };
      if (address === undefined && widgets === undefined && activityStart === undefined)
        return { refused: PUSH_BAD_ADDRESS };
      const choices = pushChoicesFrom(rest);
      if (choices === undefined) return { refused: PUSH_BAD_CHOICES };
      const key = payload.key === undefined ? null : pushKeyFrom(payload.key);
      if (key === undefined || (widgets !== undefined && key === null))
        return { refused: PUSH_BAD_KEY };
      if (widgets !== undefined) {
        if (!isPushAddress(widgets)) return { refused: PUSH_BAD_ADDRESS };
        choices.widgets = widgets;
      }
      if (activityStart !== undefined) {
        if (!isPushAddress(activityStart)) return { refused: PUSH_BAD_ADDRESS };
        choices.activityStart = activityStart;
      }
      if (!devices.setPush(caller.deviceId, address ?? null, choices, key)) {
        return { refused: NO_SUCH_DEVICE };
      }
      return { value: null };
    },
    "device.push.clear"(_payload, caller) {
      if (caller.deviceId === undefined) return { refused: PUSH_NO_DEVICE };
      if (!devices.setPush(caller.deviceId, null)) return { refused: NO_SUCH_DEVICE };
      return { value: null };
    },
    "sharing.off"() {
      devices.off();
      closeAll();
      // At once: a turn on under way is let go, and Bonjour's withdrawal goes on in the background.
      lan?.off();
      return { value: null };
    },
  };
}

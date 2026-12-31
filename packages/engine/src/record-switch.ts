// How an engine opens its home's record across an update that migrates it.
//
// A version that finds migrations pending copies the record first, under the home's lock
// (`record-copy.ts`), migrates it, and stays closed: no app is let in and nothing with an effect
// outside the record starts. Once its start checks are done, its port is bound, the changed record
// can be read and written (`record-check.ts`) and it has stayed up `CLOSED_MS` more on that one
// start, it commits: it writes the mark (`OPENED_KEY`) in the record, durably, and only then opens.
// Until the mark is there the migration is uncommitted,
// and the copy it made may be put back; once it is, never.
//
// Who puts a copy back:
// - the new version itself, when its own start fails in a way it catches before it commits,
//   or its update program finishes an interrupted switch before starting the older version;
// - the version an update came from, at its own start, when it finds the record too new for it,
//   unmarked, with the switch that named it (`SWITCH_FILE`) and the copy that switch's new version
//   made (`ATTEMPT_FILE`);
// - a version that keeps failing its own start, before it holds the record closed.
// A start of another version that finds a migration not committed, the record still as it left
// it, carries it on as its own, with the copy that migration made: see `openLocked`.
// A version that finds the record marked by a newer one points `current` at that one and ends, so
// its service starts the version that reads it.
import { randomBytes } from "node:crypto";
import {
  closeSync,
  existsSync,
  fsyncSync,
  lstatSync,
  openSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  clearEarlierAnswers,
  finishEarlierAnswers,
  NOT_ANEW_LINE,
  REMOVED_THROUGH,
  removalSeam,
} from "./earlier-answers.ts";
import { openHomeRecord, readyRecord } from "./home.ts";
import {
  blockedBy,
  CopyGoneError,
  copyWith,
  isCopyOf,
  isOwnCopy,
  nameAgain,
  readSaid,
  RECORD,
  isFull,
  type Needed,
  recordId,
  NoSpaceError,
  noSpaceOr,
  removeExpired,
  restoreRecord,
  roomFor,
  schemaOf,
  SWITCH_FILE,
  unlessGone,
} from "./record-copy.ts";
import { HomeInUseError } from "./home.ts";
import { fileBlocked } from "./update-words.ts";
import {
  EARLIER_ANSWERS_MIGRATION,
  flushToDrive,
  readMeta,
  RecordTooNewError,
  SCHEMA_VERSION,
  transaction,
  writeMeta,
} from "./schema.ts";

/**
 * The mark: in the record's `meta`, the schema of the record when an engine first opened it to
 * apps at that schema. **A contract with every later version**: an updater or engine of any
 * release reads it straight out of a record a newer one wrote, so this table, this key and this
 * meaning never change. A record whose mark is lower than its schema was migrated and has not been
 * opened to apps since; one whose mark is its schema, or higher, has.
 */
export const OPENED_KEY = "opened_for_schema";
/** Whether a start changed private answers. Only an explicit zero lets it keep copies from before 135. */
export const EARLIER_ANSWERS_FOUND = "earlier-answers-found";

/** The schema the record `db` holds was last opened to apps at; 0 when it never was, by this mark. */
export function openedFor(db: DatabaseSync): number {
  const has = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'meta'");
  if (has.get() === undefined) return 0;
  const said = Number(readMeta(db, OPENED_KEY) ?? 0);
  return Number.isSafeInteger(said) ? said : 0;
}

/** Writes the mark for `schema`, in one transaction: committed, it is on disk. */
export function markOpened(db: DatabaseSync, schema: number): void {
  transaction(db, () => writeMeta(db, OPENED_KEY, schema));
}

/** How long a version that migrated stays closed after its checks, its port bound, on one start. */
export const CLOSED_MS = 1_000;
/** A version whose start failed this many times in a row stops migrating and holds the record closed. */
export const MAX_FAILED_STARTS = 3;

/** How often the safety copy is tried again after a rewrite of the file that broke off, and how soon. */
const COPY_AGAIN = 4;
const COPY_AGAIN_MS = 500;

/** The start of a version that migrated and has not committed, in the home. */
export const ATTEMPT_FILE = "engine-start.json";

export interface Attempt {
  version: string;
  /** The schema the record had, and the one this version brings it to. */
  from: number;
  to: number;
  /** Starts begun without a commit, this one included. */
  failures: number;
  /** The copy this version made before its first migration: the one it, and only it, puts back. */
  copy: string;
  /**
   * That copy's private second name (`record-copy.ts`): the copy is the very file made only while
   * the two are one file, which a file put in its place can never be.
   */
  copyLink?: string;
  /** Why the last start failed, when it could say. */
  reason?: string;
  /** The record as that start left it (`recordId`), where it had no room to change it. */
  left?: string;
  /**
   * Set when a start held the record closed: the next start is a deliberate one (a restart, by a
   * person or the app), and tries again from a count of none.
   */
  held?: boolean;
}

/**
 * Writes a small file whole, or not at all: beside it, flushed, renamed over it. Flushed through
 * the descriptor it was written with: Windows flushes only a file opened to write, and refuses one
 * opened to read alone (`EPERM`).
 */
function writeWhole(path: string, value: object): void {
  const fresh = `${path}.${randomBytes(6).toString("hex")}`;
  try {
    const fd = openSync(fresh, "wx", 0o600);
    try {
      writeFileSync(fd, `${JSON.stringify(value)}\n`);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(fresh, path);
  } catch (error) {
    rmSync(fresh, { force: true });
    throw error;
  }
}

/** The fields of the note at `path`; undefined for none. Throws when it can't be read now. */
function readNote(path: string): Record<string, unknown> | undefined {
  const said = readSaid(path);
  return typeof said === "object" && said !== null && !Array.isArray(said)
    ? (said as Record<string, unknown>)
    : undefined;
}

/** What `read` gives, or undefined when the note can't be read: for what no decision rests on. */
function ifReadable<T>(read: () => T | undefined): T | undefined {
  try {
    return read();
  } catch {
    return undefined;
  }
}

const isVersion = (value: unknown): value is string =>
  typeof value === "string" &&
  /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(value);

export const readAttempt = (home: string): Attempt | undefined => ifReadable(() => attemptIn(home));

/** `readAttempt`, which throws when the note is there and can't be read now. */
function attemptIn(home: string): Attempt | undefined {
  const said = readNote(join(home, ATTEMPT_FILE));
  if (said === undefined) return undefined;
  const { version, from, to, failures, copy, copyLink, reason, left, held } = said;
  // Any engine's own version word, a build from source's (`source`) included.
  const named = typeof version === "string" && /^[0-9A-Za-z.+-]{1,64}$/.test(version);
  if (!named || typeof copy !== "string") return undefined;
  if (![from, to, failures].every((each) => Number.isSafeInteger(each))) return undefined;
  return {
    version,
    from: from as number,
    to: to as number,
    failures: failures as number,
    copy,
    ...(typeof copyLink === "string" && { copyLink }),
    ...(typeof reason === "string" && { reason: reason.slice(0, 500) }),
    ...(typeof left === "string" && { left }),
    ...(held === true && { held: true }),
  };
}

export const writeAttempt = (home: string, attempt: Attempt): void =>
  writeWhole(join(home, ATTEMPT_FILE), attempt);
export const clearAttempt = (home: string): void =>
  rmSync(join(home, ATTEMPT_FILE), { force: true });

/**
 * A switch to a version that migrates, written in its home by the update before it points
 * `current` at the new version, and retired once its outcome is durable: by the new version when
 * it commits, by the version it came from after a verified restore, or when it finds the switch
 * abandoned before anything changed. While it is there the expiry check waits.
 */
export interface PendingSwitch {
  from: string;
  to: string;
  /** What `previous` named before. */
  kept: string | undefined;
  /** The home of the service switched, and the schema `from` reads. */
  home: string;
  schema: number;
  /**
   * Whether `to` migrates the record; false for a switch that does not, which only an update run
   * retires, once `to` has come up or the engine is back on `from`.
   */
  migrates?: boolean;
}

/**
 * The switch an update is sending back to `from`, written by the update before any link moves, as
 * `to` may have committed, and retired the switch, just before the update gave up on it. `from` and
 * `to` only read it, so no retirement of the switch can race it away: it is removed under the update
 * lock alone, by an update, or by a start of another version put in use since (`endAbandoned`).
 * `from`, finding the record opened, points `current` at `to` by it.
 */
export const BACK_FILE = "update-back.json";

/** The switch noted at `path`; undefined for none. Throws when it can't be read now. */
const pendingIn = (path: string): PendingSwitch | undefined => {
  const said = readNote(path);
  if (said === undefined) return undefined;
  const { from, to, kept, home: switched, schema, migrates } = said;
  if (!isVersion(from) || !isVersion(to) || (kept !== undefined && !isVersion(kept))) {
    return undefined;
  }
  if (typeof switched !== "string" || !Number.isSafeInteger(schema)) return undefined;
  return {
    from,
    to,
    kept,
    home: switched,
    schema: schema as number,
    ...(migrates === false && { migrates: false }),
  };
};

export const readSwitch = (home: string): PendingSwitch | undefined =>
  ifReadable(() => pendingIn(join(home, SWITCH_FILE)));
/** `readSwitch`, for a decision that rests on there being none: throws when it can't be read now. */
export const switchIn = (home: string): PendingSwitch | undefined =>
  pendingIn(join(home, SWITCH_FILE));
/** The switch in `home`, or its being sent back. Throws when either can't be read now. */
export const unfinishedIn = (home: string): PendingSwitch | undefined =>
  switchIn(home) ?? pendingIn(join(home, BACK_FILE));
export const writeSwitch = (pending: PendingSwitch): void =>
  writeWhole(join(pending.home, SWITCH_FILE), pending);
export const readBack = (home: string): PendingSwitch | undefined =>
  ifReadable(() => pendingIn(join(home, BACK_FILE)));
export const writeBack = (pending: PendingSwitch): void =>
  writeWhole(join(pending.home, BACK_FILE), pending);

/** The notes of an update a start decides by, each as it was in the one read of it. */
interface Notes {
  found?: Attempt | undefined;
  pending?: PendingSwitch | undefined;
  back?: PendingSwitch | undefined;
}

/** Reads them, once each. Throws when one that is there can't be read: that is never "none". */
const readNotes = (home: string): Notes => ({
  found: attemptIn(home),
  pending: pendingIn(join(home, SWITCH_FILE)),
  back: pendingIn(join(home, BACK_FILE)),
});

/** When the switch in `home`, or its being sent back, was written; undefined for neither. */
export function switchedAt(home: string): number | undefined {
  for (const name of [SWITCH_FILE, BACK_FILE]) {
    const found = statSync(join(home, name), { throwIfNoEntry: false });
    if (found !== undefined) return Math.floor(found.mtimeMs);
  }
  return undefined;
}

/** Removes the switch sent back in `home` only when it is the one named. Under the update lock alone. */
export function retireBack(home: string, named: { from: string; to: string }): void {
  const found = readBack(home);
  if (found?.from === named.from && found.to === named.to) {
    rmSync(join(home, BACK_FILE), { force: true });
  }
}

/** Retires the switch in `home` only when it is the one named: from and to both. Never another. */
export function retireSwitch(home: string, named: { from: string; to: string }): void {
  const found = readSwitch(home);
  if (found?.from === named.from && found.to === named.to) {
    rmSync(join(home, SWITCH_FILE), { force: true });
  }
}

/**
 * At the commit of `version`, the switch to it is over: retired, while `current` names it. An
 * update sending the engine back meanwhile keeps its own note of it (`BACK_FILE`), which this never
 * touches, so the version it came from, finding the record opened, points `current` here again.
 */
export function retireAtCommit(home: string, version: string, root: string | undefined): void {
  const pending = readSwitch(home);
  if (pending?.to === version && linksAgree(root, version)) retireSwitch(home, pending);
}

/**
 * At the start of `version`, before it opens the record and so retires the switch: the version an
 * update switched to from this one and sent back, as it didn't start; undefined for none.
 */
export function sentBackFrom(
  home: string,
  version: string,
  root: string | undefined,
): string | undefined {
  const pending = readSwitch(home) ?? readBack(home);
  return pending?.from === version && linksAgree(root, version) ? pending.to : undefined;
}

/**
 * Why a start holds the record closed: its starts kept `failing`; it had `no-copy` it could put
 * back; or a note of the update, or the copy, was `blocked`, as by another program that holds it.
 * Blocked, nothing was decided: the next start goes on from there.
 */
export type HeldWhy = "failing" | "no-copy" | "blocked";

/** A start that holds the record closed: its reason is said by `status`. */
export class HeldStart extends Error {
  readonly why: HeldWhy;
  /** For a copy the disk had no room for: the room it needed and the room there was, in bytes. */
  readonly room: { needed: number; free: number } | undefined;
  /** Another program has the record itself (`blocked`), whether or not an update is under way. */
  readonly record: boolean;
  constructor(
    why: HeldWhy,
    detail: string,
    room?: { needed: number; free: number },
    record = false,
  ) {
    super(detail);
    this.name = "HeldStart";
    this.why = why;
    this.room = room;
    this.record = record;
  }
}

/**
 * The file of the record at `path` that another program has, where `error`, met on opening the
 * record, comes from that; undefined for any other cause. SQLite says it is busy for a lock on the
 * record. For a file Windows refuses to open it has one code (`SQLITE_CANTOPEN`), whether another
 * program has it or this user may not open it, so the file is asked for once more: only a file in
 * use answers `EBUSY`. To be called with no connection of this process open on the record: closing
 * the file would let go of its locks.
 */
function recordInUse(path: string, error: unknown): string | undefined {
  // As `openHomeRecord` says busy.
  if (error instanceof HomeInUseError) return path;
  const { errcode } = (error ?? {}) as { errcode?: unknown };
  if (typeof errcode !== "number") return undefined;
  if ((errcode & 255) === 5 || (errcode & 255) === 6) return path;
  return [path, `${path}-wal`].find((file) => {
    try {
      closeSync(openSync(file, "r+"));
      return false;
    } catch (refused) {
      return (refused as NodeJS.ErrnoException).code === "EBUSY";
    }
  });
}

/** The start another program's hold on `file`, the record's, ends. */
const inUse = (file: string): HeldStart =>
  new HeldStart("blocked", fileBlocked("EBUSY", file, process.platform), undefined, true);

/**
 * `error`, met on a note or a copy while a start decided, as that start ends with it: held as
 * `blocked`, a full disk as everywhere, and one no file explains as it is.
 */
function blocked(error: unknown, home: string): unknown {
  const { code } = (error ?? {}) as { code?: unknown };
  if (isFull(error)) return new NoSpaceError(error);
  return typeof code === "string" ? new HeldStart("blocked", blockedBy(error, home)) : error;
}

/** Does `work` on a note or a copy in `home`, or fails the start with what blocks it. */
function unlessBlocked<T>(home: string, work: () => T): T {
  try {
    return work();
  } catch (error) {
    throw blocked(error, home);
  }
}

/**
 * Ends what is left of an update that is over, its record opened for good: one that can't be removed
 * now has no say any more, and goes at a later start.
 */
export function endIfCan(...ends: (() => void)[]): void {
  for (const end of ends) {
    try {
      end();
    } catch {
      // Tried again at the next start.
    }
  }
}

/**
 * A start that holds the record as it was, for want of a copy it could put back: what `error` says, or
 * `otherwise`, and for a disk that was full, how much the copy needed and how much there was,
 * measured now.
 */
function noCopy(error: unknown, home: string, otherwise: string): HeldStart {
  const code = (error as { code?: unknown } | undefined)?.code;
  let room: { needed: number; free: number } | undefined;
  if (isFull(error)) {
    try {
      room = roomFor(home);
    } catch {
      // Said without the figures.
    }
  }
  return new HeldStart(
    "no-copy",
    typeof code === "string" || isFull(error) ? blockedBy(error, home) : otherwise,
    room,
  );
}

/** The version this record was opened by is a newer one: `current` names it again, and this start ends. */
export class NewerVersionError extends Error {
  readonly to: string;
  constructor(recordPath: string, to: string) {
    super(
      `${recordPath} has been opened to apps by ${to}, which reads it; the engine goes back to ${to}.`,
    );
    this.name = "NewerVersionError";
    this.to = to;
  }
}

export type Opened = Decided & {
  /** The home's lock, held by this start for as long as it runs (`takeHomeLock`). */
  lock: HomeLock;
};

type Decided =
  /** Open to apps from the start: no migration now, none uncommitted. */
  | { mode: "open"; db: DatabaseSync }
  /** Migrated, or a migration of an earlier start of this version not committed: closed until it commits. */
  | { mode: "closed"; db: DatabaseSync; attempt: Attempt }
  /**
   * Holds the record and stays closed: `status` says why. Not migrated, but where the copy it would
   * put back is gone (`copyGone`) or can't be put back now (`blocked`): then as the migration left it,
   * whole and never opened to apps.
   */
  | {
      mode: "held";
      db: DatabaseSync;
      why: HeldWhy;
      failures: number;
      detail: string;
      schema: number;
      /** For a copy the disk had no room for: the room it needed and the room there was. */
      room?: { needed: number; free: number };
      copyGone?: true;
    };

/** The file every start and every restore in a home holds for all it does there. */
export const HOME_LOCK = "engine.lock";

/** While a service holds the unchanged record closed, keep a new start from
 * migrating it between the service's last answer and the move of current. */
export const RETURN_LOCK = "engine-return.lock";

export interface HomeLock {
  release(): void;
}

/**
 * Takes the home's lock: a small file of SQLite's, opened exclusively and written, so the system
 * holds its lock for this process until it is let go of, or the process ends however it ends.
 * Another start, or a restore, in this process or another, is refused `HomeInUseError` meanwhile.
 * Every start takes it before it looks at the record, and keeps it while it runs; every restore
 * happens under it, from its checks to the record's replacement. `file` names another lock taken
 * the same way (`LINK_LOCK_FILE` in `work.ts`).
 */
export function takeHomeLock(home: string, file = HOME_LOCK): HomeLock {
  const path = join(home, file);
  if (!existsSync(path)) {
    try {
      writeFileSync(path, "", { flag: "wx", mode: 0o600 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
  const db = new DatabaseSync(path, { timeout: 0 });
  try {
    db.exec("PRAGMA locking_mode = EXCLUSIVE");
    db.exec("BEGIN IMMEDIATE; COMMIT");
  } catch (error) {
    db.close();
    const code = (error as { errcode?: unknown }).errcode;
    if (code === 5 || code === 6) throw new HomeInUseError(home);
    throw error;
  }
  let held = true;
  return {
    release: () => {
      if (!held) return;
      held = false;
      db.close();
    },
  };
}

/** Whether `current` in `root` names `version`'s folder; true where no root is known. */
export function linksAgree(root: string | undefined, version: string): boolean {
  if (root === undefined) return true;
  try {
    const [named, own] = [statSync(join(root, "current")), statSync(join(root, version))];
    return named.dev === own.dev && named.ino === own.ino;
  } catch {
    return false;
  }
}

/**
 * Puts back the copy `attempt` made, over the record in `home` at `schema`, under the home's lock
 * the caller holds: only the very file it made, and only while the record has not been opened to
 * apps, both looked at again under the record's own lock as it moves.
 */
export function restoreOwn(home: string, attempt: Attempt, schema: number, now: number): void {
  restoreRecord(
    home,
    attempt.copy,
    schema,
    now,
    (held) => {
      if (openedFor(held) >= schemaOf(held)) throw new Error("Opened to apps: never put back.");
    },
    attempt.copyLink,
  );
}

/**
 * What a start not finished in `home` may still put back: the copy its note names, by both its
 * names. A note there that can't be read may name any: every copy.
 */
function neededIn(home: string): Needed {
  const made = readAttempt(home);
  if (made !== undefined)
    return [made.copy, ...(made.copyLink === undefined ? [] : [made.copyLink])];
  try {
    if (lstatSync(join(home, ATTEMPT_FILE), { throwIfNoEntry: false }) === undefined) return [];
  } catch {
    // There or not, nobody can tell.
  }
  return "every copy";
}

/** Whether the copy `name` stays past its date while no engine is open in `home`. */
export function isNeeded(home: string, name: string): boolean {
  const needed = neededIn(home);
  return needed === "every copy" || needed.includes(name);
}

/**
 * `removeExpired` in a home whose engine is not open, under the home's lock the caller holds, so no
 * start changes its note, its copy or the list of copies meanwhile. The copy a start not finished
 * may still put back stays past its date, a start held included. That ends when an engine opens
 * here. After the mark a remaining note no longer protects a copy from expiry.
 */
export function removeUnneeded(home: string, now: number, _lock: HomeLock): void {
  removeExpired(home, now, neededIn(home));
}

/**
 * `removeUnneeded` by an `update` run. Nothing where the lock can't be had: the engine that holds
 * it removes what is past its date itself, at its start and once a day.
 */
export function cleanUp(home: string, now: number): void {
  let lock: HomeLock;
  try {
    lock = takeHomeLock(home);
  } catch {
    return;
  }
  try {
    removeUnneeded(home, now, lock);
  } finally {
    lock.release();
  }
}

/**
 * What a start is doing to a record it changes, for the app's small window: it copies it, changes it,
 * then checks that it can be used. Each is said as it begins, and only by a start that does it.
 */
export type StartStep = "copying" | "updating" | "checking";

export interface StartOpen {
  /** This engine's version. */
  version: string;
  now: number;
  /** The record schema this version reads; `SCHEMA_VERSION`, but for tests of an older one. */
  reads?: number;
  /** Where the packaged program's version folders are, for pointing `current` at a newer one. */
  root?: string;
  /** Told as the start begins to copy the record, and to change it. */
  step?: (step: StartStep) => void;
  /** Told a fixed line when the record could not be written anew, which ends no start. */
  log?: (line: string) => void;
}

/** Opens a record no engine holds, and holds it: its exclusive lock, kept while it is open. */
function holdRaw(path: string): DatabaseSync {
  const db = new DatabaseSync(path, { timeout: 0 });
  try {
    flushToDrive(db);
    db.exec("PRAGMA locking_mode = EXCLUSIVE");
    // A write takes every lock, and keeps it.
    db.exec("BEGIN IMMEDIATE; COMMIT");
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

/** Points the link `name` in `root` at `target`, with no moment without it. */
function pointLink(root: string, name: string, target: string): void {
  const fresh = join(root, `.${name}-${randomBytes(6).toString("hex")}`);
  symlinkSync(target, fresh);
  try {
    renameSync(fresh, join(root, name));
  } catch (error) {
    rmSync(fresh, { force: true });
    throw error;
  }
}

/**
 * Opens the home's record for a start of `version`, under the home's lock, which it keeps, and
 * decides how it starts: open, closed until it commits, or held. A record too new for this version
 * is put back from the copy its newer version made when that is allowed (`backFromNewer`), or
 * answered by pointing `current` at the newer version that opened it; otherwise refused as it
 * always was (`RecordTooNewError`). A full disk while it changes the record or puts it back fails the
 * start with `NoSpaceError`, the record whole. A note or a copy something else blocks holds it as it is.
 */
export function openForStart(home: string, options: StartOpen): Opened {
  const lock = lockForStart(home, HOME_LOCK);
  try {
    // After taking the home, before reading the links. A stopped updater holds nothing.
    if (unlessBlocked(home, () => unlessGone(() => lstatSync(join(home, RETURN_LOCK)))))
      lockForStart(home, RETURN_LOCK).release();
    return { ...openOrBlocked(home, options, lock), lock };
  } catch (error) {
    lock.release();
    throw error;
  }
}

/** `takeHomeLock` for a start, which says so when a program that is no engine has the lock's file. */
function lockForStart(home: string, name: string): HomeLock {
  try {
    return takeHomeLock(home, name);
  } catch (error) {
    // Busy: an engine holds the home, or an update moves its links.
    const file = error instanceof HomeInUseError ? undefined : recordInUse(join(home, name), error);
    throw file === undefined ? error : inUse(file);
  }
}

/** `openLocked`, with a start that something blocked holding the record as that start left it. */
function openOrBlocked(home: string, options: StartOpen, lock: HomeLock): Decided {
  try {
    return openLocked(home, options, lock);
  } catch (error) {
    if (!(error instanceof HeldStart) || error.record || !existsSync(join(home, RECORD)))
      throw error;
    let db: DatabaseSync;
    try {
      db = holdRaw(join(home, RECORD));
    } catch {
      // The record is what is blocked: said without it.
      throw error;
    }
    return {
      mode: "held",
      db,
      why: error.why,
      failures: 0,
      detail: error.message,
      schema: schemaOf(db),
    };
  }
}

/**
 * Whether the copy `attempt` names is still the very file it made, given its own name again when only
 * that is gone. Throws when that can't be told now.
 */
function ownCopy(home: string, { copy, copyLink }: Attempt): boolean {
  if (copyLink === undefined) return false;
  nameAgain(home, copy, copyLink);
  return isOwnCopy(home, copy) && isCopyOf(home, copy, copyLink);
}

function openLocked(home: string, options: StartOpen, lock: HomeLock): Decided {
  const { version, now } = options;
  const reads = options.reads ?? SCHEMA_VERSION;
  const recordPath = join(home, RECORD);
  const asFound = recordId(home);
  const looked = peekRecord(recordPath);
  const refused = looked !== undefined && "refused" in looked;
  const peek = refused ? undefined : looked;
  // A record at this version's schema and open to apps has nothing left to decide: a note that can't
  // be read is then one of an update that is over. Any other could name this very record and its copy.
  const over = peek !== undefined && peek.schema === reads && peek.opened >= peek.schema;
  const notes = over
    ? { found: readAttempt(home), pending: readSwitch(home), back: readBack(home) }
    : unlessBlocked(home, () => readNotes(home));
  // Never taken for a record that isn't there, or for one with nothing to decide.
  if (refused) throw looked.refused;
  const { found, pending } = notes;
  // A service start launched through the previous current link can arrive just after the
  // updater lets go of the home. It must not migrate the record we just put back.
  const back = options.root === undefined ? undefined : notes.back;
  if (back?.to === version && back.migrates !== false && linksAgree(options.root, back.from))
    throw new Error("The engine has returned to its previous version.");
  // Nor one that `update --back` left, launched before `current` moved to the version kept.
  if (
    options.root !== undefined &&
    pending?.from === version &&
    (peek?.schema ?? 0) < reads &&
    linksAgree(options.root, pending.to)
  )
    throw new Error("The engine has returned to its previous version.");
  let mine = found?.version === version && found.to === reads ? found : undefined;
  // A start after one that held the record closed is a deliberate restart: it tries again. Its note
  // says so once it is written again, before anything migrates.
  if (mine?.held === true) mine = { ...mine, failures: 0, held: false };
  if (peek !== undefined && peek.schema > reads) {
    try {
      backFromNewer(home, options, lock, undefined, notes);
    } catch (error) {
      throw blocked(error, home);
    }
    return openLocked(home, options, lock);
  }
  // Another version's migration that was never committed, the record still as it left it: carried
  // on as this start's own, from the copy that version made before it migrated, so a failure puts
  // back the record last opened to apps. Its starts count from none: this version may be the fix.
  if (
    mine === undefined &&
    found !== undefined &&
    peek !== undefined &&
    peek.schema === found.to &&
    peek.opened < peek.schema &&
    found.from < found.to &&
    found.to <= reads &&
    unlessBlocked(home, () => ownCopy(home, found))
  ) {
    const { from, copy, copyLink } = found;
    mine = { version, from, to: reads, failures: 0, copy, ...(copyLink && { copyLink }) };
  }
  const held = (
    why: HeldWhy,
    detail: string,
    room?: { needed: number; free: number },
    copyGone = false,
  ): Decided => {
    if (why === "failing" && mine !== undefined) {
      const note = { ...mine, held: true };
      unlessBlocked(home, () => writeAttempt(home, note));
    }
    const db = holdRaw(recordPath);
    return {
      mode: "held",
      db,
      why,
      failures: mine?.failures ?? 0,
      detail,
      schema: schemaOf(db),
      ...(room && { room }),
      ...(copyGone && { copyGone }),
    };
  };
  let brokeOff = false;
  const notAnew = (begun: boolean) => {
    brokeOff = begun;
    options.log?.(NOT_ANEW_LINE);
  };
  /** The safety copy. The disk can give the room of a rewrite that broke off back a moment late. */
  const copyOf = (record: DatabaseSync) => {
    for (let again = brokeOff ? COPY_AGAIN : 0; ; again--) {
      try {
        return copyWith(record, home, now);
      } catch (error) {
        if (again === 0 || !isFull(error)) throw error;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, COPY_AGAIN_MS);
      }
    }
  };
  let attempt: Attempt | undefined;
  let db: DatabaseSync;
  try {
    db = openHomeRecord(home, recordPath, (record, schema) => {
      if (mine !== undefined && mine.failures >= MAX_FAILED_STARTS) {
        throw new HeldStart("failing", mine.reason ?? "");
      }
      // Prepare the live record before making a new copy. An inherited one stays as it is
      // until the open mark.
      try {
        clearEarlierAnswers(record, recordPath, notAnew);
      } catch (error) {
        throw noCopy(error, home, "The record couldn't be made ready to copy.");
      }
      // A start that repeats reuses the copy from before the first migration, never a newer one.
      // Only on a record no app was let in to since: one migrated and never opened, or still as a
      // start with no room left it. Any other, as one put back that the version before then
      // opened, may hold more than the copy, and gets one of its own.
      const unused =
        mine !== undefined &&
        ((schema > mine.from && openedFor(record) < schema) ||
          (mine.left !== undefined && mine.left === asFound));
      const own = unused && unlessBlocked(home, () => ownCopy(home, mine!));
      let copy = own ? mine!.copy : undefined;
      let copyLink = copy === undefined ? undefined : mine!.copyLink;
      if (copy === undefined) {
        options.step?.("copying");
        try {
          const made = copyOf(record);
          copy = made.name;
          copyLink = made.link;
          removalSeam.after?.("copied");
        } catch (error) {
          throw noCopy(error, home, "The copy couldn't be written.");
        }
      }
      attempt = {
        version,
        // From the schema of the copy it keeps: one a migration not committed was made from.
        from: copy === mine?.copy ? mine.from : schema,
        to: reads,
        failures: (mine?.failures ?? 0) + 1,
        copy,
        ...(copyLink && { copyLink }),
        ...(mine?.reason !== undefined && { reason: mine.reason }),
      };
      // Nothing migrates without its note: a start that failed after it could neither count the
      // failure nor put this copy back. One whose note can't be written holds the record as it is,
      // and the next start tries again. It has its copy, so it is never said to have none, on a full
      // disk either.
      try {
        writeAttempt(home, attempt);
      } catch (error) {
        const problem = isFull(error)
          ? new HeldStart("blocked", blockedBy(error, home))
          : blocked(error, home);
        const unwritten = "The engine's note of this start couldn't be written.";
        throw problem instanceof HeldStart ? problem : new HeldStart("blocked", unwritten);
      }
      // Persist the result before migration. An interrupted attempt may already have blanked the
      // rows, so count its durable change mark too, even when this pass found nothing more to do.
      if (schema < EARLIER_ANSWERS_MIGRATION)
        writeMeta(
          record,
          EARLIER_ANSWERS_FOUND,
          readMeta(record, REMOVED_THROUGH) === undefined ? 0 : 1,
        );
      options.step?.("updating");
    });
  } catch (error) {
    if (error instanceof HeldStart) return held(error.why, error.message, error.room);
    // Before its attempt is noted, nothing was changed.
    if (attempt === undefined) {
      const file = recordInUse(recordPath, error);
      throw file === undefined ? error : inUse(file);
    }
    if (!isFull(error)) throw error;
    const full = new NoSpaceError(error);
    try {
      const left = recordId(home);
      writeAttempt(home, { ...attempt, reason: full.message, ...(left && { left }) });
    } catch {
      // Its note stays as it was, without the reason.
    }
    throw full;
  }
  if (attempt !== undefined) return { mode: "closed", db, attempt };
  let carriesOn = false;
  try {
    // An earlier start had no room for it, or it failed there: once at each start, before any app.
    // Not at the restart of an update that doesn't migrate, which waits a minute at most for it.
    if (pending?.migrates !== false) finishEarlierAnswers(db, recordPath, notAnew);
    const schema = schemaOf(db);
    if (mine !== undefined && openedFor(db) < schema && mine.to === schema) {
      // An earlier start of this version migrated it and ended before it committed.
      carriesOn = true;
      if (mine.failures >= MAX_FAILED_STARTS) {
        db.close();
        let copyGone = false;
        try {
          restoreOwn(home, mine, schema, now);
        } catch (error) {
          // Nothing to put back: held as the migration left it, for a restart to try again on, or a
          // later version to open. A file in the copy's place is left as it is.
          if (!(error instanceof CopyGoneError)) throw blocked(error, home);
          copyGone = true;
        }
        return held("failing", mine.reason ?? "", undefined, copyGone);
      }
      const next = { ...mine, failures: mine.failures + 1 };
      unlessBlocked(home, () => writeAttempt(home, next));
      return { mode: "closed", db, attempt: next };
    }
    // The note of an update that was put back has to go first: kept, it would hold the next one closed
    // at once. One of an update this record is past goes once the mark is there, now or later.
    if (found !== undefined && schema < found.to) unlessBlocked(home, () => clearAttempt(home));
    if (openedFor(db) < schema) markOpened(db, schema);
    if (found !== undefined) endIfCan(() => clearAttempt(home));
    // A switch that named this version and is over, its links agreeing: it came back to it with the
    // record its own, or it opened it already.
    if (
      pending !== undefined &&
      (pending.from === version || (pending.to === version && pending.migrates !== false)) &&
      linksAgree(options.root, version)
    ) {
      endIfCan(() => retireSwitch(home, pending));
    }
    return { mode: "open", db };
  } catch (error) {
    // Let go of, so the next start in this process can open it.
    if (db.isOpen) db.close();
    throw carriesOn ? noSpaceOr(error) : error;
  }
}

/** What a look at the record finds: the schema it says and the one it was last opened to apps at. */
type Looked = { readonly schema: number; readonly opened: number };

/**
 * Looks at the record without holding it; undefined for none, and `refused` with what ends the start
 * for one that can't be read; throws when it can't be told whether there is one. Without another
 * program to name, it is looked at once more: one that Windows let go of in between was opened to
 * read only.
 */
function peekRecord(path: string): Looked | { readonly refused: unknown } | undefined {
  if (!readyRecord(path)) return undefined;
  const look = (): Looked => {
    const db = holdRaw(path);
    try {
      return { schema: schemaOf(db), opened: openedFor(db) };
    } finally {
      db.close();
    }
  };
  try {
    return look();
  } catch (error) {
    const file = recordInUse(path, error);
    if (file !== undefined) return { refused: inUse(file) };
    try {
      // Gone since: looking again would make an empty one.
      return readyRecord(path) ? look() : { refused: error };
    } catch (again) {
      const since = recordInUse(path, again);
      return { refused: since === undefined ? again : inUse(since) };
    }
  }
}

/**
 * At the start of `version`, under the home's lock it holds, a record newer than it reads. Put back
 * when it has not been opened to apps and the copy is the very one the newer version made before
 * it migrated it (`ATTEMPT_FILE`), from a schema this version reads; with a switch in the home, only
 * when that switch named this version as the one it came from and the newer one as its `to`. Then
 * it answers `restored`, the switch retired. Opened by the newer version the switch named, it
 * points `current` at that version, keeping the switch and both versions, and throws
 * `NewerVersionError`. Otherwise refused as before (`RecordTooNewError`). The record is looked at
 * under its exclusive lock, its write-ahead file included, and again as anything moves.
 */
export function backFromNewer(
  home: string,
  options: StartOpen,
  _lock: HomeLock,
  // An update puts the copy back before the links move. Keep its switch through that step.
  returning?: PendingSwitch,
  // As the start that found the record too new read them. One that can't be read stops this.
  notes = readNotes(home),
): "restored" {
  const { version, now } = options;
  const reads = options.reads ?? SCHEMA_VERSION;
  const recordPath = join(home, RECORD);
  const db = holdRaw(recordPath);
  let schema: number;
  let marked: boolean;
  try {
    schema = schemaOf(db);
    marked = openedFor(db) >= schema;
  } finally {
    db.close();
  }
  const pending = returning ?? notes.pending;
  const made = notes.found;
  const switched =
    pending === undefined || (pending.from === version && pending.to === made?.version);
  if (
    schema > reads &&
    !marked &&
    switched &&
    made !== undefined &&
    made.version !== version &&
    made.to === schema &&
    made.from <= reads &&
    ownCopy(home, made)
  ) {
    restoreOwn(home, made, schema, now);
    clearAttempt(home);
    if (pending !== undefined && returning === undefined) retireSwitch(home, pending);
    return "restored";
  }
  // The switch, or, retired by `to` at its commit, the update's own note of sending it back.
  const named = pending ?? notes.back;
  if (schema > reads && marked && named?.from === version && options.root !== undefined) {
    pointLink(options.root, "previous", version);
    pointLink(options.root, "current", named.to);
    throw new NewerVersionError(recordPath, named.to);
  }
  // As `openDatabase` refuses it, for a record no switch of this version's explains.
  throw new RecordTooNewError(recordPath, schema);
}

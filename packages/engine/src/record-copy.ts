// The home's record kept whole across an update that migrates it (`update.ts`). Once the service's
// engine has stopped, nothing holds the record, so the update copies it: by `VACUUM INTO` through a
// connection of its own, which reads pages still in the write-ahead file too, to a temporary name
// in the home, flushed, then given the name `record.before-schema-<N>.until-<date>.sqlite`, N the
// schema it had. A copy is whole or not there. When the new version does not come up, the record it
// migrated is set aside as `record.after-schema-<M>.until-<date>.sqlite`, and the copy is put back
// in its place, carrying over what must not come back: devices and machines removed since. Which
// joins two computers have connected on carries over too.
// A new copy replaces the last only once it is whole. Copies normally keep their seven-day
// expiry. One from before migration 135 may go earlier, after the open mark.
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  closeSync,
  constants,
  copyFileSync,
  fstatSync,
  fsyncSync,
  linkSync,
  lstatSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  statfsSync,
  statSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { constants as system } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { ASKS_NOT_YET, TWO_CONNECTED } from "./devices/rows.ts";
import { clearEarlierAnswers, isUnfinished, planned, removalSeam } from "./earlier-answers.ts";
import { flushToDrive } from "./schema.ts";
import { birthTimesOwn } from "./subscriptions/home.ts";
import { fileBlocked } from "./update-words.ts";

/** The record in a home. */
export const RECORD = "record.sqlite";
/**
 * How long a copy of the record from before a migration, and a record a restore set aside, are
 * kept: the date each goes is fixed when it is made, in its name.
 */
export const KEPT_MS = 7 * 24 * 60 * 60_000;
/**
 * A switch to a version that migrates, written in the home before the service stops and removed
 * once it has ended either way (`update.ts`). While it is there, no copy and no record set aside is
 * removed, whatever its date: it may be the only way back.
 */
export const SWITCH_FILE = "update-switch.json";
/** How often a running engine looks for copies and records set aside whose date has come. */
export const EXPIRED_LOOK_MS = 24 * 60 * 60_000;

/** A time as a name's date: `20261223T091500.000Z`, in UTC, so it sorts and reads the same anywhere. */
const stamp = (ms: number): string =>
  new Date(ms).toISOString().replaceAll("-", "").replaceAll(":", "");
const STAMP = String.raw`(\d{8}T\d{6}\.\d{3}Z)`;
/** The time a name's date says; undefined for one that is not a date. */
function timeOf(said: string): number | undefined {
  const parts = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})\.(\d{3})Z$/.exec(said);
  if (parts === null) return undefined;
  const [, year, month, day, hour, minute, second, ms] = parts.map(Number) as number[];
  const time = Date.UTC(year!, month! - 1, day!, hour!, minute!, second!, ms!);
  return stamp(time) === said ? time : undefined;
}

/** The copy of the record from before a migration from schema `schema`, kept until `until`. */
export const copyName = (schema: number, until: number): string =>
  `record.before-schema-${schema}.until-${stamp(until)}.sqlite`;
const COPY_NAME = new RegExp(String.raw`^record\.before-schema-\d{1,9}\.until-${STAMP}\.sqlite$`);
/** A record set aside by a restore, schema `schema`, kept until `until`. */
export const asideName = (schema: number, until: number): string =>
  `record.after-schema-${schema}.until-${stamp(until)}.sqlite`;
/** A record set aside, with the write-ahead and shared-memory files that went with it before #7351. */
const ASIDE_NAME = new RegExp(
  String.raw`^record\.after-schema-\d{1,9}\.until-${STAMP}\.sqlite(?:-wal|-shm)?$`,
);

/**
 * The files this engine's updates wrote in the home, by their exact names, each with when it goes:
 * copies, records set aside (with the write-ahead and shared-memory files that went with them),
 * and a copy still being written. Every removal goes through it, and removes only a name on it that
 * is also of the form it was written in, and still the very file written, by the identity listed
 * with it: a file that merely looks like one, or is put in the place of one, is never touched. With
 * the list missing or unreadable, nothing is removed.
 */
export const WRITTEN_FILE = "record-copies.json";

/**
 * `link`: a second name for a copy, private to the engine, made with it and kept with it. While it
 * is there the copy's file can't be freed, so no other file can ever take its inode: a name of the
 * copy's that is no longer the same file as its link is not the copy made.
 */
type Kind = "copy" | "aside" | "temp" | "link";
interface Written {
  name: string;
  until: number;
  kind: Kind;
  /** For a copy: its private second name, listed before it. */
  link?: string;
  /**
   * The file as it was made: for a copy, its private name and a record set aside, never written
   * again, `idOf`; for a temporary file, which is, `tempIdOf`. Only a file still that one is put
   * back or removed; a file put in its place, or written over in it, is left as it is.
   */
  id?: string;
}

/** Whether `name` is of the form a file of `kind` is written in, its date a real one. */
function ofForm(name: string, kind: Kind): boolean {
  if (kind === "temp") return TEMP_NAME.test(name);
  if (kind === "link") return LINK_NAME.test(name);
  const said = (kind === "copy" ? COPY_NAME : ASIDE_NAME).exec(name)?.[1];
  return said !== undefined && timeOf(said) !== undefined;
}

/**
 * What `look` finds of a file, or undefined where there is none by that name. Any other failure is
 * thrown: a file that can't be looked at now is no file that is gone.
 */
export function unlessGone<T>(look: () => T): T | undefined {
  try {
    return look();
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === "ENOENT" || code === "ENOTDIR") return undefined;
    throw error;
  }
}

/**
 * The JSON in the small file at `path`, read once: undefined where there is no such file, or it holds
 * none. Throws what keeps one that is there from being read, which says nothing of what it holds.
 */
export function readSaid(path: string): unknown {
  let text: string | undefined;
  try {
    text = unlessGone(() => readFileSync(path, "utf8"));
  } catch (error) {
    // A folder by that name holds nothing the engine wrote.
    if ((error as NodeJS.ErrnoException).code !== "EISDIR") throw error;
  }
  if (text === undefined) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/**
 * The list of files written; undefined when it is missing or isn't whole. Throws when it can't be
 * read now, so it is never taken for none, or written over.
 */
function readWritten(home: string): Written[] | undefined {
  const said = readSaid(join(home, WRITTEN_FILE));
  const entries = (said as { written?: unknown } | null)?.written;
  if (!Array.isArray(entries)) return undefined;
  const list: Written[] = [];
  for (const entry of entries) {
    const { name, until, kind, link, id } = (entry ?? {}) as Record<string, unknown>;
    if (typeof name !== "string" || !Number.isSafeInteger(until)) return undefined;
    if (kind !== "copy" && kind !== "aside" && kind !== "temp" && kind !== "link") {
      return undefined;
    }
    list.push({
      name,
      until: until as number,
      kind,
      ...(kind === "copy" && typeof link === "string" && { link }),
      ...(typeof id === "string" && { id }),
    });
  }
  return list;
}

/**
 * Writes the list whole, or not at all: beside it, flushed, then renamed over it. Flushed through
 * the descriptor it was written with: opened again, it could be refused on Windows while another
 * program, such as a virus scanner, holds the new file.
 */
function saveWritten(home: string, list: readonly Written[]): void {
  const fresh = join(home, `.record-copies-${randomBytes(6).toString("hex")}`);
  try {
    const fd = openSync(fresh, "wx", 0o600);
    try {
      writeFileSync(fd, `${JSON.stringify({ written: list })}\n`);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(fresh, join(home, WRITTEN_FILE));
    flushFolder(home);
  } catch (error) {
    rmSync(fresh, { force: true });
    throw error;
  }
}

/**
 * Adds `added` to the list, in place of entries of the same names, and takes `dropped` off. A list
 * that isn't whole starts again: what it named is then never removed. One that can't be read now
 * stays as it is, and this throws.
 */
function noteWritten(home: string, added: readonly Written[], dropped: readonly string[] = []) {
  const gone = new Set([...dropped, ...added.map((entry) => entry.name)]);
  const list = (readWritten(home) ?? []).filter((entry) => !gone.has(entry.name));
  saveWritten(home, [...list, ...added]);
}

/**
 * A file's identity: its device, inode, last change of its bytes and size. A file put in its place
 * later is another, by its inode while the file lives on under another name, and by when its bytes
 * were written where the system gives a freed inode out again. Undefined for none, or not a file;
 * throws when that can't be told now.
 */
function idOf(home: string, name: string): string | undefined {
  const found = fileAt(home, name);
  return found && `${found.dev}:${found.ino}:${found.mtimeNs}:${found.size}`;
}

/**
 * The record in `home` as it is on the disk, to be told from the same one written since: undefined
 * where some of it is in its write-ahead file, or that can't be told now.
 */
export function recordId(home: string): string | undefined {
  try {
    const beside = fileAt(home, `${RECORD}-wal`);
    return beside === undefined || beside.size === 0n ? idOf(home, RECORD) : undefined;
  } catch {
    return undefined;
  }
}

/** The file `name` in `home`, not followed if a link; undefined for none, or not a file. */
function fileAt(home: string, name: string) {
  const found = unlessGone(() => lstatSync(join(home, name), { bigint: true }));
  return found?.isFile() ? found : undefined;
}

/**
 * A temporary file's identity, whose bytes change as it is written: its device, inode and when it
 * was made, a file of one name unless `alone` is false. Undefined where the system does not say
 * when a file was made: one whose owner can't be told is left alone. Linux without `statx` gives
 * the change time in its place, which moves as the file is written, so there none counts
 * (`birthTimesOwn`).
 */
function tempIdOf(home: string, name: string, alone = true): string | undefined {
  const found = fileAt(home, name);
  if (
    found === undefined ||
    (alone && found.nlink !== 1n) ||
    found.birthtimeNs === 0n ||
    (process.platform === "linux" && !birthTimesOwn())
  ) {
    return undefined;
  }
  return `${found.dev}:${found.ino}:${found.birthtimeNs}`;
}

/** The list's entry for the temporary file `name`, with its identity where it has one. */
function tempEntry(home: string, name: string, until: number): Written {
  const id = tempIdOf(home, name);
  return { name, until, kind: "temp", ...(id !== undefined && { id }) };
}

/** Whether `entry` names a file still the one made, by the identity listed with it. */
const stillMade = (home: string, entry: Written): boolean =>
  entry.id !== undefined &&
  (entry.kind === "temp" ? tempIdOf(home, entry.name) : idOf(home, entry.name)) === entry.id;

/**
 * Whether `a` and `b` in `home` are both names of one file. By the ids as bigints: NTFS ids past
 * 2^53 round as Numbers, and two files can come out as one.
 */
function oneFile(home: string, a: string, b: string): boolean {
  const [first, second] = [fileAt(home, a), fileAt(home, b)];
  return (
    first !== undefined &&
    second !== undefined &&
    first.dev === second.dev &&
    first.ino === second.ino
  );
}

/** What SQLite makes beside a record. */
const BESIDE = ["-wal", "-shm", "-journal"];

/**
 * Removes the files on the list that `pick` names, each only if it is of the form it was written
 * in and still the file made, by its listed identity (`stillMade`). Takes the ones removed, already
 * gone, never made, or no longer this engine's, off the list; a file put in the place of one, or
 * written over in it, is left as it is. Temporary files last, so one whose other names go here is
 * taken with them. Nothing with no list, or one that can't be read now; a file that can't be looked
 * at now stays, and stays on it.
 */
function removeWritten(
  home: string,
  pick: (entry: Written, list: readonly Written[]) => boolean,
): void {
  let list: Written[] | undefined;
  try {
    list = readWritten(home);
  } catch {
    // Tried again at the next removal.
  }
  if (list === undefined) return;
  const off = new Set<Written>();
  for (const temps of [false, true]) {
    for (const entry of list) {
      if ((entry.kind === "temp") !== temps || !pick(entry, list)) continue;
      if (!ofForm(entry.name, entry.kind)) {
        off.add(entry);
        continue;
      }
      try {
        // A file in the place of one made is another's: left as it is.
        if (!stillMade(home, entry)) {
          // A temporary file still the one made, that has other names too: kept on the list, and
          // taken once this is its one name again.
          const shared = entry.kind === "temp" && entry.id !== undefined;
          if (!shared || tempIdOf(home, entry.name, false) !== entry.id) off.add(entry);
          continue;
        }
        // A temporary file is a record while it is made: what SQLite wrote beside it is of it.
        if (entry.kind === "temp")
          for (const suffix of BESIDE)
            rmSync(join(home, `${entry.name}${suffix}`), { force: true });
        rmSync(join(home, entry.name), { force: true });
        off.add(entry);
      } catch {
        // Tried again at the next removal.
      }
    }
  }
  if (off.size > 0) {
    try {
      saveWritten(
        home,
        list.filter((entry) => !off.has(entry)),
      );
    } catch {
      // Names already gone stay on the list; removing them again is nothing.
    }
  }
}

/**
 * Whether the copy or record set aside on the list as `entry` is there whole: still the file made,
 * and for a copy, still one file with its private second name (`isCopyOf`). A name listed before it
 * was given, and never given, or given to another file, is none.
 */
const whole = (home: string, entry: Written): boolean =>
  entry.kind === "copy" && entry.link !== undefined
    ? isCopyOf(home, entry.name, entry.link)
    : stillMade(home, entry);

/**
 * The last file of `kind` on the list in `home` that is there whole, and when it goes, to be named
 * to a person: none, too, when that can't be told now.
 */
function latest(home: string, kind: "copy" | "aside"): { name: string; until: number } | undefined {
  let found: Written[];
  try {
    found = (readWritten(home) ?? []).filter(
      (entry) => entry.kind === kind && entry.name.endsWith(".sqlite") && whole(home, entry),
    );
  } catch {
    return undefined;
  }
  const last = found.sort((a, b) => a.until - b.until).at(-1);
  return last === undefined ? undefined : { name: last.name, until: last.until };
}

/** The record a restore set aside last in `home`. */
export const latestAside = (home: string) => latest(home, "aside");
/** The copy of the record kept last in `home`. */
export const latestCopy = (home: string) => latest(home, "copy");

/** Whether `name` is on the list as a file of `kind`, and still the one made. */
function listedMade(home: string, name: string, kind: Kind, list = readWritten(home)): boolean {
  const entry = list?.find((each) => each.kind === kind && each.name === name);
  return entry !== undefined && stillMade(home, entry);
}

/** Whether the list names `link` as the private second name of the copy `name`. */
const paired = (list: Written[] | undefined, name: string, link: string): boolean =>
  LINK_NAME.test(link) &&
  list?.some((entry) => entry.kind === "copy" && entry.name === name && entry.link === link) ===
    true;

/**
 * Whether the copy `name` is still the very file made: it and its private second name `link`, both
 * on the list, are each still the file listed, untouched since, and one file. No restore writes a
 * copy, so one written over in its place, or put there with a name of its own, is never taken.
 * Throws when that can't be told now.
 */
export function isCopyOf(home: string, name: string, link: string): boolean {
  const list = readWritten(home);
  return (
    paired(list, name, link) &&
    listedMade(home, name, "copy", list) &&
    listedMade(home, link, "link", list) &&
    oneFile(home, name, link) &&
    !oneFile(home, name, RECORD)
  );
}

/**
 * Gives the copy `name` its own name again when only that is gone, as when somebody removed it: the
 * file made is still there by its private second name `link`, untouched. Never over another file.
 * Throws when the name can't be given now: the copy is not gone.
 */
export function nameAgain(home: string, name: string, link: string): void {
  const list = readWritten(home);
  if (!paired(list, name, link) || !ofForm(name, "copy") || isThere(home, name)) return;
  if (!listedMade(home, link, "link", list)) return;
  try {
    linkSync(join(home, link), join(home, name));
  } catch (error) {
    // A file there already, or the private name gone meanwhile: the copy is as it was found.
    const { code } = error as NodeJS.ErrnoException;
    if (code !== "EEXIST" && code !== "ENOENT") throw error;
  }
}

/** Whether `name` is a copy on the list of files written, and there. Throws when that can't be told now. */
export function isOwnCopy(home: string, name: string): boolean {
  const listed = readWritten(home)?.some((entry) => entry.kind === "copy" && entry.name === name);
  return listed === true && ofForm(name, "copy") && isThere(home, name);
}

const isThere = (home: string, name: string): boolean =>
  unlessGone(() => lstatSync(join(home, name))) !== undefined;

/** When the copy or record set aside `name` goes; undefined for any other name. */
export function keptUntil(name: string): number | undefined {
  const said = COPY_NAME.exec(name)?.[1] ?? ASIDE_NAME.exec(name)?.[1];
  return said === undefined ? undefined : timeOf(said);
}
/** A copy being written; one left by a run that ended is removed by the next copy. */
const TEMP_PREFIX = ".record-copy-";
const TEMP_NAME = /^\.record-copy-[0-9a-f]{12}$/;
/** A copy's private second name (`link`). */
const LINK_PREFIX = ".record-copy-id-";
const LINK_NAME = /^\.record-copy-id-[0-9a-f]{12}$/;

/** Room kept past the record for its migration: a tenth of it, 64 MB at least. */
const MARGIN_SHARE = 0.1;
const MARGIN_MIN = 64 * 1024 * 1024;

/** The room a copy of a record of `bytes` (its write-ahead file included) and its migration need. */
export const roomNeeded = (bytes: number): number =>
  bytes + Math.max(Math.ceil(bytes * MARGIN_SHARE), MARGIN_MIN);

/** The bytes this user may write on the volume that holds `folder`. */
export type FreeBytes = (folder: string) => number;
export const freeBytes: FreeBytes = (folder) => {
  const { bavail, bsize } = statfsSync(folder);
  return bavail * bsize;
};

/**
 * A disk or quota that is full, as the system or SQLite (`SQLITE_FULL`) says it. Node has no name
 * for a full quota, so its error has only the number.
 */
export const isFull = (error: unknown): boolean => {
  const { code, errno, errcode } = (error ?? {}) as Record<string, unknown>;
  return code === "ENOSPC" || code === "EDQUOT" || errno === -system.errno.EDQUOT || errcode === 13;
};

/** What a person reads of a full disk that keeps a start closed. */
export const DISK_FULL_LINE = "The disk is full.";

/**
 * Whether `error`, which ended a start in `home`, comes from a full disk. SQLite says of a file it
 * couldn't make only that it can't be opened (`SQLITE_CANTOPEN`), and of a full quota only that it
 * couldn't write (`SQLITE_IOERR_WRITE`), as for any other reason. So a small file is tried there:
 * only one that is refused for want of room counts.
 */
export function endedByFullDisk(error: unknown, home: string): boolean {
  const { errcode } = (error ?? {}) as { errcode?: unknown };
  if (typeof errcode !== "number" || ((errcode & 255) !== 14 && errcode !== 778))
    return isFull(error);
  const tried = join(home, `.room-${randomBytes(6).toString("hex")}`);
  try {
    writeFileSync(tried, "room", { flag: "wx", mode: 0o600 });
    return false;
  } catch (refused) {
    return isFull(refused);
  } finally {
    try {
      rmSync(tried, { force: true });
    } catch {
      // What the start failed on is said all the same.
    }
  }
}

/** What a person reads when an update has no room to change the record, or to put it back. */
export const NO_SPACE_LINE =
  "Not enough space to update your chats. Free up some space, then try again. Your chats are safe.";

/** A full disk while a start changes the record for a new version, or puts it back. */
export class NoSpaceError extends Error {
  readonly code = "NO_SPACE";
  constructor(cause: unknown) {
    super(NO_SPACE_LINE, { cause });
    this.name = "NoSpaceError";
  }
}

/** `error` as such a start fails with it: a full disk in the person's words, any other as it is. */
export const noSpaceOr = (error: unknown): unknown =>
  isFull(error) ? new NoSpaceError(error) : error;

/** What blocks a start on a file in `home`, as a person reads it, from the error it met. */
export function blockedBy(error: unknown, home: string): string {
  if (isFull(error)) return DISK_FULL_LINE;
  const { code, errcode, syscall, path, dest } = (error ?? {}) as Record<string, unknown>;
  // Of a file renamed over another, the other is the one held.
  const file = syscall === "rename" ? dest : path;
  // SQLite's: busy, locked, or a file this user can't write.
  const sql = typeof errcode === "number" ? errcode & 255 : 0;
  return fileBlocked(
    sql === 5 || sql === 6 ? "EBUSY" : sql === 8 || sql === 14 ? "EACCES" : code,
    typeof file === "string" ? file : `a file in ${home}`,
    process.platform,
  );
}

const sizeOf = (path: string): number => {
  try {
    return statSync(path).size;
  } catch {
    return 0;
  }
};

const exists = (path: string): boolean => {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
};

/**
 * The room a copy of the record in `home` needs and the room there is, looked at without opening
 * the record, which its engine may hold.
 */
export function roomFor(
  home: string,
  free: FreeBytes = freeBytes,
): { needed: number; free: number } {
  const path = join(home, RECORD);
  return { needed: roomNeeded(sizeOf(path) + sizeOf(`${path}-wal`)), free: free(home) };
}

/**
 * Writes a file's bytes to the disk, or throws. Opened to write: Windows flushes only a file opened
 * to write, and refuses one opened to read alone (`EPERM`).
 */
function flushFile(path: string): void {
  const fd = openSync(path, "r+");
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

/** Writes a folder's entries to the disk; where a folder can't be opened or flushed, nothing. */
function flushFolder(path: string): void {
  let fd: number;
  try {
    fd = openSync(path, "r");
  } catch {
    // A folder on Windows.
    return;
  }
  try {
    fsyncSync(fd);
  } catch {
    // A folder's entries on a system that doesn't flush them.
  } finally {
    closeSync(fd);
  }
}

/** Opens a record no engine holds, and holds it; refuses (`SQLITE_BUSY`) one an engine holds. */
function openStopped(path: string): DatabaseSync {
  const db = new DatabaseSync(path, { timeout: 0 });
  try {
    flushToDrive(db);
    db.exec("PRAGMA locking_mode = EXCLUSIVE");
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

/** The schema a record says it has; 0 for one with none. */
export function schemaOf(db: DatabaseSync): number {
  const meta = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'meta'");
  if (meta.get() === undefined) return 0;
  const row = db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get();
  return row === undefined ? 0 : Number(row.value);
}

/** The schema of the record in `home`, which no engine holds; undefined when there is none. */
export function recordSchema(home: string): number | undefined {
  const path = join(home, RECORD);
  if (!exists(path)) return undefined;
  const db = openStopped(path);
  try {
    return schemaOf(db);
  } finally {
    db.close();
  }
}

export interface Copy {
  name: string;
  /** Its private second name: the copy is the file made only while the two are one file. */
  link: string;
  schema: number;
  /** When it goes: `KEPT_MS` after it was made, at `now`. */
  until: number;
}

/**
 * Copies the record in `home`, which no engine holds, whole, to `copyName(<its schema>, <until>)`,
 * and removes any other copy once the new one is in place. Gives the copy; throws when it can't,
 * leaving no name of its own off the list: one it can't remove yet stays on it, and goes at the
 * next removal.
 */
export function copyRecord(home: string, now: number): Copy {
  const db = openStopped(join(home, RECORD));
  try {
    return copyWith(db, home, now);
  } finally {
    db.close();
  }
}

/**
 * Copies the record `db` holds, the home's own, whole, as `copyRecord` does: through that one
 * connection, which holds the record's lock, so it reads every page the write-ahead file holds.
 */
export function copyWith(db: DatabaseSync, home: string, now: number): Copy {
  // A copy a start that ended was still writing: this one holds the home's lock.
  removeWritten(home, (entry) => entry.kind === "temp");
  const tempName = `${TEMP_PREFIX}${randomBytes(6).toString("hex")}`;
  const temp = join(home, tempName);
  const link = `${LINK_PREFIX}${randomBytes(6).toString("hex")}`;
  const until = now + KEPT_MS;
  const schema = schemaOf(db);
  const name = copyName(schema, until);
  // Each name the file gets is on the list before the file has it, and comes off only once it is
  // gone, so a run stopped anywhere, killed or refused, leaves none of the record's bytes under a
  // name off the list. Only the temporary file, made empty, is there before it is listed: a run
  // killed then leaves that empty file, which is never removed, as its owner can't be told. Each
  // name is made exclusively, failing on a file there already, so nothing that was there before is
  // ever taken for one.
  // The temporary file as this run made it, held open to the end of the run (`holdMade`): only
  // that file is removed by its name.
  let made: Made | undefined;
  // The copy whole and flushed: what each of its names, listed before it is given, is.
  let id: string | undefined;
  try {
    // Made first with the record's own permissions: `VACUUM INTO` writes into an empty file. Made
    // to write, flushed through that handle, which is closed before any name is given.
    const fd = openSync(temp, "wx", 0o600);
    try {
      made = holdMade(fd, temp);
      noteWritten(home, [tempEntry(home, tempName, until)]);
      // With its connection's flush (`flushToDrive`): on the drive before any name points to it.
      db.prepare("VACUUM INTO ?").run(temp);
      chmodSync(temp, 0o600);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    const whole = idOf(home, tempName);
    if (whole === undefined || !ofMade(home, made, tempName)) throw new Error(NOT_MADE);
    // A name taken already is refused before the list changes: a copy that has it stays listed.
    if (exists(join(home, name))) {
      throw Object.assign(new Error(`${name} is there already.`), { code: "EEXIST" });
    }
    id = whole;
    // Its second names, the private one first so the copy is never there without it.
    noteWritten(home, [
      { name: link, until, kind: "link", id },
      { name, until, kind: "copy", link, id },
    ]);
    linkSync(temp, join(home, link));
    linkSync(temp, join(home, name));
    if (!ofMade(home, made, tempName) || !ofMade(home, made, link) || !ofMade(home, made, name)) {
      throw new Error(NOT_MADE);
    }
    flushFolder(home);
  } catch (error) {
    if (made !== undefined) {
      try {
        unmake(home, tempName, made, id, [name, link]);
      } finally {
        closeSync(made.fd);
      }
    }
    throw error;
  }
  // The copy is whole by both its names. Its temporary name goes, and comes off the list only once
  // it has: one that can't go yet, as on Windows while another program holds the file open, stays
  // on it, and goes once it is that file's one name.
  let gone = true;
  try {
    if (ofMade(home, made, tempName) && ofMade(home, made, link)) rmSync(temp, { force: true });
  } catch {
    gone = false;
  } finally {
    closeSync(made.fd);
  }
  if (gone) {
    try {
      noteWritten(home, [], [tempName]);
    } catch {
      // A name gone: off the list at the next removal.
    }
  }
  // Every other copy and its private name, then a temporary name an earlier copy could not remove,
  // that file's one name again once its copy is gone.
  removeWritten(
    home,
    (entry) =>
      (entry.kind === "copy" && entry.name !== name) ||
      (entry.kind === "link" && entry.name !== link) ||
      (entry.kind === "temp" && entry.name !== tempName),
  );
  return { name, link, schema, until };
}

const NOT_MADE = "The copy's file is not the one made.";

/** The temporary file a copy made, by its device and inode, and a handle that holds it open. */
interface Made {
  dev: bigint;
  ino: bigint;
  fd: number;
}

/**
 * Holds the file just made at `path` through `made`, its handle, open by a handle of its own to
 * read, and gives it. While a handle holds it, its inode is never given to another file, so a name
 * with its device and inode is that file (`ofMade`). By the ids as bigints, as `oneFile` compares.
 * Not by when it was made: Linux without `statx` gives the change time for that, which writing the
 * file moves.
 */
function holdMade(made: number, path: string): Made {
  const { dev, ino } = fstatSync(made, { bigint: true });
  const fd = openSync(path, "r");
  const held = fstatSync(fd, { bigint: true });
  if (held.dev !== dev || held.ino !== ino) {
    closeSync(fd);
    throw new Error(NOT_MADE);
  }
  return { dev, ino, fd };
}

/** Whether `name` in `home` is the file `made` holds. Throws when that can't be told now. */
function ofMade(home: string, made: Made, name: string): boolean {
  const found = fileAt(home, name);
  return found?.dev === made.dev && found.ino === made.ino;
}

/**
 * Takes back what a copy that failed made, each name on its own: each of `names`, the copy's own
 * and its private one, only while it is still the file made, the one `made` holds, or by its
 * identity listed (`id`), and its temporary name `tempName` only while it is still that file. Each
 * comes off the list once gone; one that can't go stays on it, to go at the next removal. A name
 * not that file, never given or another's, comes off the list and stays; one that can't be looked at
 * now stays on it. The temporary name last.
 */
function unmake(
  home: string,
  tempName: string,
  made: Made,
  id: string | undefined,
  names: readonly string[],
): void {
  const off: string[] = [];
  const take = (each: string, isMade: () => boolean) => {
    try {
      if (isMade()) rmSync(join(home, each), { force: true });
      off.push(each);
    } catch {
      // Left as it is, on the list.
    }
  };
  for (const each of id === undefined ? [] : names)
    take(each, () => ofMade(home, made, each) || idOf(home, each) === id);
  take(tempName, () => ofMade(home, made, tempName));
  try {
    noteWritten(home, [], off);
  } catch {
    // On the list: each name the next removal finds still the file made goes then, and the rest
    // come off.
  }
}

/** What a removal by date leaves whatever its date: the files of these names, or every copy. */
export type Needed = readonly string[] | "every copy";

/**
 * Removes from `home` each copy and each record set aside whose date has come by `now`, with the
 * files that went with it, and nothing else, but what is `needed`; nothing at all while a switch is
 * unfinished there.
 */
export function removeExpired(home: string, now: number, needed: Needed = []): void {
  if (exists(join(home, SWITCH_FILE))) return;
  const isNeeded = ({ name, kind }: Written): boolean =>
    needed === "every copy" ? kind === "copy" || kind === "link" : needed.includes(name);
  removeWritten(home, (entry) => entry.until <= now && !isNeeded(entry));
}

/** Remove all rollback copies, or only those whose source predates `before`. A private link
 * takes its schema from its listed partner. A name left alone by an interrupted cleanup may
 * have no partner, so an unknown source counts as earlier. */
export function removeCopies(home: string, before?: number): void {
  removeWritten(home, (entry, list) => {
    if (entry.kind === "aside") return false;
    if (before === undefined || entry.kind === "temp") return true;
    const copy = entry.kind === "link" ? list.find((item) => item.link === entry.name) : entry;
    const schema = /^record\.before-schema-(\d+)\./.exec(copy?.name ?? "")?.[1];
    return schema === undefined || Number(schema) < before;
  });
}

const hasTable = (db: DatabaseSync, schema: string, table: string): boolean =>
  db
    .prepare(`SELECT 1 FROM ${schema}.sqlite_master WHERE type = 'table' AND name = ?`)
    .get(table) !== undefined;

/** The last event's number a record gave out; 0 for one that gave out none, its counter not made. */
const headOf = (db: DatabaseSync, schema: string): number =>
  hasTable(db, schema, "sqlite_sequence")
    ? Number(
        db.prepare(`SELECT seq FROM ${schema}.sqlite_sequence WHERE name = 'events'`).get()?.seq ??
          0,
      )
    : 0;

export interface Restored {
  /** The name the migrated record was set aside under, in the home, and when it goes. */
  aside: string;
  until: number;
  /** Events the record set aside holds past the copy: what the new version did that is not back. */
  lost: number;
}

/**
 * A point inside a restore, between its checks and the record's replacement, where a test puts a
 * competing start: it must find the home's lock held.
 */
export const restoreSeam: {
  beforeReplace?: (() => void) | undefined;
  /** Just after the record was replaced, before the copy's names go: where a test ends it. */
  afterReplace?: (() => void) | undefined;
} = {};

/** A restore refused for want of its copy: gone, or not the very file made. Nothing has moved. */
export class CopyGoneError extends Error {}

const NOT_FOLDED = "The record's newest changes are not in its one file yet.";

/**
 * Folds the write-ahead file of the record `db` holds into its one file, or throws: SQLite can
 * answer that it was busy, with the file left as it was, and throw nothing.
 */
function foldIn(db: DatabaseSync): void {
  const said = db.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get();
  if (Number(said?.busy) !== 0) throw Object.assign(new Error(NOT_FOLDED), { code: "EBUSY" });
}

/**
 * Puts the copy `name` back as the record in `home`, which no engine holds, and which the caller
 * holds the home's lock on (`record-switch.ts`) for all of it. Before anything moves, under the
 * record's exclusive lock: `check` looks at the record in place, and throws to stop it; the copy
 * must still be the very file made, untouched, and the same file as its private second name `link`
 * (`isCopyOf`), or the restore is refused with `CopyGoneError`. A copy that only lost its own
 * name gets it back first (`nameAgain`). A restore refused leaves both as they were, for a later one.
 * The copy itself is never opened or written: the restore works on a file of its own, a clone of it
 * where the file system makes one and a whole copy where it does not, so the copy stays as it was
 * made, for a restore tried again, and no write-ahead or shared-memory file by its name is ever
 * opened, read or removed. The record in place, schema `migrated`, has its write-ahead file folded
 * in first: while it can't be, the restore is refused with nothing moved, as that file apart from
 * its record leaves an older one that opens as if it were whole (#7351). Then it is set aside under
 * `asideName(migrated, <until>)`, kept `KEPT_MS` from `at`. A run stopped anywhere leaves the
 * migrated record or the copy, whole. Devices removed and machines ended since the copy stay
 * removed and ended, and the events' counter never goes back, so no sequence is given out twice.
 */
export function restoreRecord(
  home: string,
  name: string,
  migrated: number,
  at: number,
  check: (db: DatabaseSync) => void,
  link?: string,
): Restored {
  const path = join(home, RECORD);
  const copy = join(home, name);
  if (link !== undefined) nameAgain(home, name, link);
  if (!isOwnCopy(home, name)) throw new CopyGoneError("No copy of this home's to put back.");
  if (!listedMade(home, name, "copy") || (link !== undefined && !isCopyOf(home, name, link))) {
    throw new CopyGoneError("The copy is not the one made.");
  }
  {
    const db = openStopped(path);
    try {
      db.exec("BEGIN IMMEDIATE; COMMIT");
      check(db);
      foldIn(db);
    } finally {
      db.close();
    }
  }
  // A file of this restore's own, made from the copy, with nothing beside it: its write-ahead file
  // is this restore's too. Where there is no room for it, nothing has moved, and the copy waits.
  const workName = `${TEMP_PREFIX}${randomBytes(6).toString("hex")}`;
  const work = join(home, workName);
  for (const suffix of ["", "-wal", "-shm", "-journal"]) {
    if (exists(`${work}${suffix}`)) throw new Error("A name of this restore's is taken.");
  }
  copyFileSync(copy, work, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE);
  const workFiles = () => {
    for (const suffix of ["", "-wal", "-shm", "-journal"])
      rmSync(`${work}${suffix}`, { force: true });
  };
  let lost: number;
  try {
    // Made from the copy as it was made: one written over meanwhile is not put back.
    if (!listedMade(home, name, "copy")) throw new Error("The copy is not the one made.");
    noteWritten(home, [tempEntry(home, workName, at + KEPT_MS)]);
    // What carries over is written into it while the migrated record is still in its place.
    const db = openStopped(work);
    try {
      db.prepare("ATTACH DATABASE ? AS aside").run(path);
      db.exec("BEGIN IMMEDIATE");
      try {
        if (hasTable(db, "main", "devices") && hasTable(db, "aside", "devices")) {
          db.exec("DELETE FROM main.devices WHERE id NOT IN (SELECT id FROM aside.devices)");
        }
        if (hasTable(db, "main", "machines_ended") && hasTable(db, "aside", "machines_ended")) {
          db.exec(
            "INSERT OR IGNORE INTO main.machines_ended (token_hash, id) SELECT token_hash, id FROM aside.machines_ended",
          );
        }
        // Which joins two computers have connected on, and which computers' agents can't ask before
        // changes yet, as the migrated record says it.
        if (hasTable(db, "main", "meta") && hasTable(db, "aside", "meta")) {
          for (const kept of [TWO_CONNECTED, ASKS_NOT_YET]) {
            db.exec(`DELETE FROM main.meta WHERE key GLOB '${kept}*'`);
            db.exec(
              `INSERT INTO main.meta (key, value) SELECT key, value FROM aside.meta WHERE key GLOB '${kept}*'`,
            );
          }
        }
        const [before, after] = [headOf(db, "main"), headOf(db, "aside")];
        lost = Math.max(after - before, 0);
        // A record that gave out no event yet has no row for it: one is made, so no number the
        // migrated record gave out is given out again.
        if (after > before && hasTable(db, "main", "sqlite_sequence")) {
          db.prepare("DELETE FROM main.sqlite_sequence WHERE name = 'events'").run();
          db.prepare("INSERT INTO main.sqlite_sequence (name, seq) VALUES ('events', ?)").run(
            after,
          );
        }
        db.exec("COMMIT");
      } catch (error) {
        // SQLite may have rolled it back itself, as it can on a full disk.
        if (db.isTransaction) db.exec("ROLLBACK");
        throw error;
      }
      db.exec("DETACH DATABASE aside");
      // In what is put back, private answers say "Answered" too. Going back comes first: where that
      // fails, the copy is put back as it is.
      try {
        db.exec("PRAGMA secure_delete = ON");
        clearEarlierAnswers(db, work);
      } catch {
        // The next update sees to it.
      }
      // Folded into its one file before it is renamed: a write-ahead file would keep its name.
      foldIn(db);
    } finally {
      db.close();
    }
    for (const suffix of ["-wal", "-shm", "-journal"]) rmSync(`${work}${suffix}`, { force: true });
    flushFile(work);
  } catch (error) {
    workFiles();
    try {
      noteWritten(home, [], [workName]);
    } catch {
      // On the list: removed by the next copy.
    }
    throw error;
  }
  // The migrated record is kept by a second name first, then the copy is renamed over it: there is
  // a record in the home at every moment, so a run killed here leaves one an engine can start on.
  // Each second name is made exclusively, failing on a file there already, and goes on the list
  // only once made: a file of that name that is not this run's is never taken, kept or removed. A
  // name taken goes a millisecond on, a few times, before the restore gives up.
  restoreSeam.beforeReplace?.();
  let until = at + KEPT_MS;
  for (let tries = 1; ; tries += 1) {
    try {
      linkSync(path, join(home, asideName(migrated, until)));
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST" || tries === 10) {
        workFiles();
        throw error;
      }
      until += 1;
    }
  }
  const aside = asideName(migrated, until);
  try {
    noteWritten(home, [{ name: aside, until, kind: "aside", id: idOf(home, aside)! }]);
    // Nothing of the record's is in its write-ahead file, so without it the record is as whole. It
    // is gone on the disk before the copy takes its place, and is never read as the copy's.
    if (sizeOf(`${path}-wal`) > 0) throw new Error(NOT_FOLDED);
    for (const suffix of ["-wal", "-shm"]) rmSync(`${path}${suffix}`, { force: true });
    flushFolder(home);
    renameSync(work, path);
  } catch (error) {
    // As it was: the migrated record in place, and no second name for it.
    rmSync(join(home, aside), { force: true });
    workFiles();
    try {
      noteWritten(home, [], [aside, workName]);
    } catch {
      // Names of files that are gone: removing them again is nothing.
    }
    throw error;
  }
  flushFolder(home);
  restoreSeam.afterReplace?.();
  // The copy is back as the record: its own name and its private one go, each only while it is still
  // the file made; a file put in the place of either meanwhile is another's, and stays.
  try {
    const list = readWritten(home);
    if (listedMade(home, name, "copy", list)) rmSync(copy);
    if (link !== undefined && listedMade(home, link, "link", list)) rmSync(join(home, link));
    noteWritten(home, [], [name, workName, ...(link === undefined ? [] : [link])]);
  } catch {
    // On the list: removed at its date.
  }
  return { aside, until, lost };
}

/**
 * Has private answers say "Answered" in each record set aside in `home` too, leaving all else of
 * it. None is ever written: one with that change is made beside it under a temporary name, with its
 * write-ahead file folded in, opened once more and looked at, and flushed. Only then does it get
 * its name, whole at once, and only after that does the one it is made from go. Stopped anywhere,
 * the old one is there or both are, and the next start finishes: at worst a second one is left
 * until its date. One that can't be read or made stays, and `failed` is told, once each.
 */
export function cleanAsides(home: string, failed: () => void): void {
  // A temporary file an ended process left can be a whole record: it goes first. So does what stood
  // beside a record set aside that is gone. This process holds the home's lock, so none is another's.
  let asides: Written[] = [];
  try {
    removeWritten(home, ({ kind, name }) => {
      const beside = BESIDE.find((suffix) => name.endsWith(suffix));
      const record = join(home, name.slice(0, name.length - (beside?.length ?? 0)));
      return kind === "temp" || (kind === "aside" && beside !== undefined && !exists(record));
    });
    asides = (readWritten(home) ?? []).filter(
      (entry) => entry.kind === "aside" && entry.name.endsWith(".sqlite") && stillMade(home, entry),
    );
  } catch {
    failed();
  }
  for (const { name, until } of asides) {
    try {
      if (needsCleaning(join(home, name))) cleanAside(home, name, until);
    } catch {
      failed();
    }
  }
}

/** Writes the whole file at `from` to the open file `to`. */
function copyInto(from: string, to: number): void {
  const fd = openSync(from, "r");
  try {
    const block = Buffer.alloc(1024 * 1024);
    for (let read = readSync(fd, block); read > 0; read = readSync(fd, block))
      for (let at = 0; at < read;) at += writeSync(to, block, at, read - at);
  } finally {
    closeSync(fd);
  }
}

/** Whether the record set aside at `path` may have some to change, read without a file made beside it. */
function needsCleaning(path: string): boolean {
  if (exists(`${path}-wal`)) return true;
  const url = pathToFileURL(path);
  url.searchParams.set("immutable", "1");
  const db = new DatabaseSync(url, { readOnly: true });
  try {
    return planned(db).edits.length > 0 || isUnfinished(db);
  } finally {
    db.close();
  }
}

function cleanAside(home: string, name: string, until: number): void {
  const workName = `${TEMP_PREFIX}${randomBytes(6).toString("hex")}`;
  const work = join(home, workName);
  try {
    // On the list while it is empty, so no process that ends leaves a record under a name off it.
    const to = openSync(work, "wx", 0o600);
    try {
      noteWritten(home, [tempEntry(home, workName, until)]);
      removalSeam.after?.("aside begun");
      copyInto(join(home, name), to);
    } finally {
      closeSync(to);
    }
    // What its record had not folded in is the newest of it.
    if (exists(join(home, `${name}-wal`)))
      copyFileSync(join(home, `${name}-wal`), `${work}-wal`, constants.COPYFILE_EXCL);
    const db = openStopped(work);
    let schema: number;
    try {
      db.exec("PRAGMA secure_delete = ON");
      // One with nothing to remove is made as well: folded in, it isn't looked at again.
      clearEarlierAnswers(db, work);
      foldIn(db);
      schema = schemaOf(db);
    } finally {
      db.close();
    }
    const made = openStopped(work);
    try {
      const { quick_check: whole } = made.prepare("PRAGMA quick_check").get()!;
      if (whole !== "ok" || planned(made).edits.length > 0)
        throw new Error("The clean record isn't whole.");
    } finally {
      made.close();
    }
    for (const suffix of BESIDE) rmSync(`${work}${suffix}`, { force: true });
    chmodSync(work, 0o600);
    flushFile(work);
    let later = until;
    do later += 1;
    while (exists(join(home, asideName(schema, later))));
    const given = asideName(schema, later);
    noteWritten(home, [{ name: given, until: later, kind: "aside", id: idOf(home, workName)! }]);
    linkSync(work, join(home, given));
    flushFolder(home);
    removalSeam.after?.("aside made");
    const old = [name, ...BESIDE.map((suffix) => `${name}${suffix}`)];
    removeWritten(home, (entry) => entry.kind === "aside" && old.includes(entry.name));
  } finally {
    for (const suffix of ["", ...BESIDE]) rmSync(`${work}${suffix}`, { force: true });
    noteWritten(home, [], [workName]);
  }
}

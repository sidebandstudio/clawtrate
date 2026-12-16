// The home's record kept whole across an update that migrates it (`update.ts`). Once the service's
// engine has stopped, nothing holds the record, so the update copies it: by `VACUUM INTO` through a
// connection of its own, which reads pages still in the write-ahead file too, to a temporary name
// in the home, flushed, then renamed to `record.before-schema-<N>.until-<date>.sqlite`, N the schema
// it had. A copy is whole or not there. When the new version does not come up, the record it
// migrated is set aside as `record.after-schema-<M>.until-<date>.sqlite`, and the copy is put back
// in its place, carrying over what must not come back: devices and machines removed since.
// One copy is kept: a new one replaces the last only once it is whole. Each copy and each record
// set aside goes at the date in its name, `KEPT_MS` after it was made (`removeExpired`), never while
// a switch is unfinished.
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  closeSync,
  fsyncSync,
  linkSync,
  lstatSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  statfsSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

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
/** A record set aside, with the write-ahead and shared-memory files that went with it. */
const ASIDE_NAME = new RegExp(
  String.raw`^record\.after-schema-\d{1,9}\.until-${STAMP}\.sqlite(?:-wal|-shm)?$`,
);

/**
 * The files this engine's updates wrote in the home, by their exact names, each with when it goes:
 * copies, records set aside (with the write-ahead and shared-memory files that went with them),
 * and a copy still being written. Every removal goes through it, and removes only a name on it that
 * is also of the form it was written in: a file that merely looks like one is never touched. A
 * copy's entry names its private second name (`link`), and the copy is removed only while the two
 * are one file: a file put in its place is left as it is. With the list missing or unreadable,
 * nothing is removed.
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
   * For a copy, its private name and a record set aside: the file as it was made (`idOf`). Only a
   * file still that one is removed; a file put in its place is left as it is.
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

/** The list of files written; undefined when it is missing or can't be read whole. */
function readWritten(home: string): Written[] | undefined {
  let said: unknown;
  try {
    said = JSON.parse(readFileSync(join(home, WRITTEN_FILE), "utf8"));
  } catch {
    return undefined;
  }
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

/** Writes the list whole, or not at all: beside it, flushed, then renamed over it. */
function saveWritten(home: string, list: readonly Written[]): void {
  const fresh = join(home, `.record-copies-${randomBytes(6).toString("hex")}`);
  try {
    writeFileSync(fresh, `${JSON.stringify({ written: list })}\n`, { flag: "wx", mode: 0o600 });
    flush(fresh);
    renameSync(fresh, join(home, WRITTEN_FILE));
    flush(home);
  } catch (error) {
    rmSync(fresh, { force: true });
    throw error;
  }
}

/**
 * Adds `added` to the list, in place of entries of the same names, and takes `dropped` off. A list
 * that can't be read starts again: what it named is then never removed.
 */
function noteWritten(home: string, added: readonly Written[], dropped: readonly string[] = []) {
  const gone = new Set([...dropped, ...added.map((entry) => entry.name)]);
  const list = (readWritten(home) ?? []).filter((entry) => !gone.has(entry.name));
  saveWritten(home, [...list, ...added]);
}

/**
 * A file's identity: its device, inode, last change of its bytes and size. A file put in its place
 * later is another, by its inode while the file lives on under another name, and by when its bytes
 * were written where the system gives a freed inode out again. Undefined for none, or not a file.
 */
function idOf(home: string, name: string): string | undefined {
  try {
    const found = lstatSync(join(home, name), { bigint: true });
    return found.isFile() ? `${found.dev}:${found.ino}:${found.mtimeNs}:${found.size}` : undefined;
  } catch {
    return undefined;
  }
}

/** Whether `a` and `b` in `home` are both names of one file. */
function oneFile(home: string, a: string, b: string): boolean {
  try {
    const [first, second] = [lstatSync(join(home, a)), lstatSync(join(home, b))];
    return (
      first.isFile() && second.isFile() && first.dev === second.dev && first.ino === second.ino
    );
  } catch {
    return false;
  }
}

/**
 * Removes the files on the list that `pick` names, each only if it is of the form it was written
 * in and still the file made: as it was made (`id`), or, for a copy and its private name, while
 * the two are one file. Takes the ones removed, already gone, or no longer this engine's, off the
 * list; a file put in the place of one is left as it is. Nothing with no list.
 */
function removeWritten(home: string, pick: (entry: Written) => boolean): void {
  const list = readWritten(home);
  if (list === undefined) return;
  // Looked at before anything goes: a copy and its private name are removed together.
  const paired = new Set<string>();
  for (const entry of list) {
    const link = entry.link;
    if (entry.kind !== "copy" || link === undefined || !LINK_NAME.test(link)) continue;
    if (oneFile(home, entry.name, link)) paired.add(entry.name).add(link);
  }
  const made = (entry: Written): boolean =>
    entry.kind === "temp" ||
    paired.has(entry.name) ||
    (entry.id !== undefined && idOf(home, entry.name) === entry.id);
  const kept: Written[] = [];
  for (const entry of list) {
    if (!pick(entry)) {
      kept.push(entry);
      continue;
    }
    if (!ofForm(entry.name, entry.kind)) continue;
    // A file in the place of one made is another's: left as it is.
    if (!made(entry)) continue;
    try {
      rmSync(join(home, entry.name), { force: true });
    } catch {
      // Tried again at the next removal.
      kept.push(entry);
    }
  }
  if (kept.length !== list.length) {
    try {
      saveWritten(home, kept);
    } catch {
      // Names already gone stay on the list; removing them again is nothing.
    }
  }
}

/** The last file of `kind` on the list of files written in `home` that is there, and when it goes. */
function latest(home: string, kind: "copy" | "aside"): { name: string; until: number } | undefined {
  const found = (readWritten(home) ?? []).filter(
    (entry) =>
      entry.kind === kind && entry.name.endsWith(".sqlite") && exists(join(home, entry.name)),
  );
  const last = found.sort((a, b) => a.until - b.until).at(-1);
  return last === undefined ? undefined : { name: last.name, until: last.until };
}

/** The record a restore set aside last in `home`. */
export const latestAside = (home: string) => latest(home, "aside");
/** The copy of the record kept last in `home`. */
export const latestCopy = (home: string) => latest(home, "copy");

/**
 * Whether the copy `name` is still the very file made: its private second name `link`, on the list,
 * is the same file. The link keeps that file from being freed, so its inode is never another's.
 */
export function isCopyOf(home: string, name: string, link: string): boolean {
  const list = readWritten(home) ?? [];
  const listed =
    list.some((entry) => entry.kind === "link" && entry.name === link) &&
    list.some((entry) => entry.kind === "copy" && entry.name === name && entry.link === link);
  // A copy that is the record itself is a restore's that ended before its names went.
  return (
    listed && LINK_NAME.test(link) && oneFile(home, name, link) && !oneFile(home, name, RECORD)
  );
}

/**
 * Finishes a restore that ended after the copy became the record, before its names went: each
 * listed copy or private name that is the record itself goes, a name of the record and nothing
 * more, off the list too. Under the home's lock, before anything else at a start, so no copy that
 * is the record is ever taken for one.
 */
export function finishRestores(home: string): void {
  const list = readWritten(home);
  if (list === undefined) return;
  const done = list.filter(
    (entry) =>
      (entry.kind === "copy" || entry.kind === "link") &&
      ofForm(entry.name, entry.kind) &&
      oneFile(home, entry.name, RECORD),
  );
  if (done.length === 0) return;
  for (const entry of done) rmSync(join(home, entry.name), { force: true });
  noteWritten(
    home,
    [],
    done.map((entry) => entry.name),
  );
  flush(home);
}

/** Whether `name` is a copy on the list of files written, and there. */
export function isOwnCopy(home: string, name: string): boolean {
  const listed = readWritten(home)?.some((entry) => entry.kind === "copy" && entry.name === name);
  return listed === true && ofForm(name, "copy") && exists(join(home, name));
}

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

/** Writes a file's bytes, or a folder's entries, to the disk; where a folder can't be opened, nothing. */
function flush(path: string): void {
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
 * and removes any other copy once the new one is in place. Gives the copy; throws, leaving no copy
 * of its own or temporary file, when it can't.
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
  let schema: number;
  // A name goes on the list only once the file is there and is this run's own: made exclusively,
  // so nothing that was there before is ever taken for one. A run killed in between leaves a file
  // of its own off the list, which is never removed: the safe way round.
  let made = false;
  let linked = false;
  try {
    schema = schemaOf(db);
    // Made first with the record's own permissions: `VACUUM INTO` writes into an empty file.
    closeSync(openSync(temp, "wx", 0o600));
    made = true;
    noteWritten(home, [{ name: tempName, until, kind: "temp" }]);
    db.prepare("VACUUM INTO ?").run(temp);
    chmodSync(temp, 0o600);
    flush(temp);
    // Second names, each failing on a file there already, then the first one goes: never over a
    // file this run did not make. The private one first, so the copy is listed with it.
    linkSync(temp, join(home, link));
    linked = true;
    noteWritten(home, [{ name: link, until, kind: "link", id: idOf(home, link)! }]);
    const final = copyName(schema, until);
    linkSync(temp, join(home, final));
    noteWritten(
      home,
      [{ name: final, until, kind: "copy", link, id: idOf(home, final)! }],
      [tempName],
    );
    made = false;
    linked = false;
    rmSync(temp, { force: true });
    flush(home);
  } catch (error) {
    if (made) {
      try {
        rmSync(temp, { force: true });
        if (linked) rmSync(join(home, link), { force: true });
        noteWritten(home, [], [tempName, ...(linked ? [link] : [])]);
      } catch {
        // On the list: removed by the next copy.
      }
    }
    throw error;
  }
  const name = copyName(schema, until);
  removeWritten(
    home,
    (entry) =>
      (entry.kind === "copy" && entry.name !== name) ||
      (entry.kind === "link" && entry.name !== link),
  );
  return { name, link, schema, until };
}

/**
 * Removes from `home` each copy and each record set aside whose date has come by `now`, with the
 * files that went with it, and nothing else; nothing at all while a switch is unfinished there.
 */
export function removeExpired(home: string, now: number): void {
  if (exists(join(home, SWITCH_FILE))) return;
  removeWritten(home, (entry) => entry.until <= now);
}

/** Removes every copy kept in `home`: once none is needed, none is kept. */
export const removeCopies = (home: string): void =>
  removeWritten(home, (entry) => ["copy", "temp", "link"].includes(entry.kind));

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
  /** Just after the copy became the record, before its names go: where a test ends the restore. */
  afterReplace?: (() => void) | undefined;
} = {};

/**
 * Puts the copy `name` back as the record in `home`, which no engine holds, and which the caller
 * holds the home's lock on (`record-switch.ts`) for all of it. Before anything moves, under the
 * record's exclusive lock: `check` looks at the record in place, and throws to stop it; the copy
 * must still be the very file made, the same file as its private second name `link`
 * (`isCopyOf`). A restore refused leaves both as they were, for a later one. The copy is worked on under a name of this restore's own,
 * a second link to it made fresh, so no write-ahead or shared-memory file by the copy's name is
 * ever opened, read or removed. The record in place, schema `migrated`, is set aside with its
 * write-ahead and shared-memory files under `asideName(migrated, <until>)`, kept `KEPT_MS` from
 * `at`. Devices removed and machines ended since the copy stay removed and ended, and the events'
 * counter never goes back, so no sequence is given out twice.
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
  if (!isOwnCopy(home, name)) throw new Error("No copy of this home's to put back.");
  if (link !== undefined && !isCopyOf(home, name, link)) {
    throw new Error("The copy is not the one made.");
  }
  {
    const db = openStopped(path);
    try {
      db.exec("BEGIN IMMEDIATE; COMMIT");
      check(db);
    } finally {
      db.close();
    }
  }
  // The migrated record's write-ahead file folded in first, so the record set aside is one file;
  // one that can't be folded in goes aside with its files.
  try {
    const db = openStopped(path);
    try {
      db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    } finally {
      db.close();
    }
  } catch {
    // Set aside as it is.
  }
  // A name of this restore's own for the copy, with nothing beside it: its write-ahead file is
  // this restore's too.
  const workName = `${TEMP_PREFIX}${randomBytes(6).toString("hex")}`;
  const work = join(home, workName);
  for (const suffix of ["", "-wal", "-shm", "-journal"]) {
    if (exists(`${work}${suffix}`)) throw new Error("A name of this restore's is taken.");
  }
  linkSync(copy, work);
  const workFiles = () => {
    for (const suffix of ["", "-wal", "-shm", "-journal"])
      rmSync(`${work}${suffix}`, { force: true });
  };
  let lost: number;
  try {
    noteWritten(home, [{ name: workName, until: at + KEPT_MS, kind: "temp" }]);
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
        db.exec("ROLLBACK");
        throw error;
      }
      db.exec("DETACH DATABASE aside");
      // Folded into its one file before it is renamed: a write-ahead file would keep its name.
      db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    } finally {
      db.close();
    }
    for (const suffix of ["-wal", "-shm", "-journal"]) rmSync(`${work}${suffix}`, { force: true });
    flush(work);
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
  const made: string[] = [aside];
  const moved: [string, string][] = [];
  try {
    noteWritten(home, [{ name: aside, until, kind: "aside", id: idOf(home, aside)! }]);
    // A write-ahead file left goes with the record it belongs to, never onto the copy.
    for (const suffix of ["-wal", "-shm"]) {
      const from = `${path}${suffix}`;
      if (!exists(from)) continue;
      const to = join(home, `${aside}${suffix}`);
      linkSync(from, to);
      made.push(`${aside}${suffix}`);
      noteWritten(home, [
        { name: `${aside}${suffix}`, until, kind: "aside", id: idOf(home, `${aside}${suffix}`)! },
      ]);
      rmSync(from);
      moved.push([from, to]);
    }
    renameSync(work, path);
  } catch (error) {
    // As it was: the migrated record in place with its files, and no second name for it.
    for (const [from, to] of moved.reverse()) {
      try {
        linkSync(to, from);
      } catch {
        // Kept under the name it was given, which the record set aside names.
        made.splice(made.indexOf(to.slice(home.length + 1)), 1);
      }
    }
    for (const each of made) rmSync(join(home, each), { force: true });
    workFiles();
    try {
      noteWritten(home, [], [...made, workName]);
    } catch {
      // Names of files that are gone: removing them again is nothing.
    }
    throw error;
  }
  flush(home);
  restoreSeam.afterReplace?.();
  // The copy is the record now: its own name and its private one, second names of it, go; a file
  // put in the place of either meanwhile is another's, and stays.
  try {
    for (const each of link === undefined ? [name] : [name, link]) {
      if (oneFile(home, each, RECORD)) rmSync(join(home, each));
    }
    noteWritten(home, [], [name, workName, ...(link === undefined ? [] : [link])]);
  } catch {
    // On the list: the next start finishes it (`finishRestores`).
  }
  return { aside, until, lost };
}

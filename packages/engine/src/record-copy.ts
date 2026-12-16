// The home's record kept whole across an update that migrates it (`update.ts`). Once the service's
// engine has stopped, nothing holds the record, so the update copies it: by `VACUUM INTO` through a
// connection of its own, which reads pages still in the write-ahead file too, to a temporary name
// in the home, flushed, then renamed to `record.before-schema-<N>.sqlite`, N the schema it had. A
// copy is whole or not there. When the new version does not come up, the record it migrated is set
// aside, never removed, and the copy is put back in its place, carrying over what must not come
// back: devices and machines removed since.
// One copy is kept: a new one replaces the last only once it is whole.
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  closeSync,
  fsyncSync,
  linkSync,
  lstatSync,
  openSync,
  readdirSync,
  renameSync,
  rmSync,
  statfsSync,
  statSync,
} from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

/** The record in a home. */
export const RECORD = "record.sqlite";
/** The copy of the record kept from before a migration from schema `schema`. */
export const copyName = (schema: number): string => `record.before-schema-${schema}.sqlite`;
const COPY_NAME = /^record\.before-schema-\d{1,9}\.sqlite$/;
/** A record set aside by a restore, schema `schema`, at `at`: kept, never removed. */
export const asideName = (schema: number, at: number): string =>
  `record.after-schema-${schema}.${at}.sqlite`;
/** A copy being written; one left by a run that ended is removed by the next copy. */
const TEMP_PREFIX = ".record-copy-";
const TEMP_NAME = /^\.record-copy-[0-9a-f]{12}$/;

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

/** Removes what `remove` names in `home`, each as far as it can: the next run tries again. */
function removeIn(home: string, remove: (name: string) => boolean): void {
  let names: string[];
  try {
    names = readdirSync(home);
  } catch {
    return;
  }
  for (const name of names) {
    if (!remove(name)) continue;
    try {
      rmSync(join(home, name), { force: true });
    } catch {
      // Left for the next run.
    }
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

/**
 * Copies the record in `home`, which no engine holds, whole, to `copyName(<its schema>)`, and
 * removes any other copy once the new one is in place. Gives the copy's name and schema; throws,
 * leaving no copy of its own or temporary file, when it can't.
 */
export function copyRecord(home: string): { name: string; schema: number } {
  // A copy a run that ended was still writing: this run holds the update's lock.
  removeIn(home, (name) => TEMP_NAME.test(name));
  const db = openStopped(join(home, RECORD));
  const temp = join(home, `${TEMP_PREFIX}${randomBytes(6).toString("hex")}`);
  let schema: number;
  try {
    schema = schemaOf(db);
    // Made first with the record's own permissions: `VACUUM INTO` writes into an empty file.
    closeSync(openSync(temp, "wx", 0o600));
    db.prepare("VACUUM INTO ?").run(temp);
    chmodSync(temp, 0o600);
    flush(temp);
    renameSync(temp, join(home, copyName(schema)));
    flush(home);
  } catch (error) {
    try {
      rmSync(temp, { force: true });
    } catch {
      // Removed by the next copy.
    }
    throw error;
  } finally {
    db.close();
  }
  const name = copyName(schema);
  removeIn(home, (each) => COPY_NAME.test(each) && each !== name);
  return { name, schema };
}

/** Removes every copy kept in `home`: once none is needed, none is kept. */
export const removeCopies = (home: string): void =>
  removeIn(home, (name) => COPY_NAME.test(name) || TEMP_NAME.test(name));

/** The names of the copies in `home`. */
export const copiesIn = (home: string): string[] =>
  readdirSync(home).filter((name) => COPY_NAME.test(name));

const hasTable = (db: DatabaseSync, schema: string, table: string): boolean =>
  db
    .prepare(`SELECT 1 FROM ${schema}.sqlite_master WHERE type = 'table' AND name = ?`)
    .get(table) !== undefined;

const headOf = (db: DatabaseSync, schema: string): number =>
  Number(
    db.prepare(`SELECT seq FROM ${schema}.sqlite_sequence WHERE name = 'events'`).get()?.seq ?? 0,
  );

export interface Restored {
  /** The name the migrated record was set aside under, in the home. */
  aside: string;
  /** Events the record set aside holds past the copy: what the new version did that is not back. */
  lost: number;
}

/**
 * Puts the copy `name` back as the record in `home`, which no engine holds: the record there,
 * schema `migrated`, is set aside with its write-ahead and shared-memory files under
 * `asideName(migrated, at)`, never removed. Devices removed and machines ended since the copy stay
 * removed and ended, and the events' counter never goes back, so no sequence is given out twice.
 */
export function restoreRecord(home: string, name: string, migrated: number, at: number): Restored {
  const path = join(home, RECORD);
  const copy = join(home, name);
  if (!exists(copy)) throw new Error("No copy to put back.");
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
  // What carries over is written into the copy while the migrated record is still in its place.
  let lost: number;
  const db = openStopped(copy);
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
      if (after > before) {
        db.prepare("UPDATE main.sqlite_sequence SET seq = ? WHERE name = 'events'").run(after);
      }
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    db.exec("DETACH DATABASE aside");
    // Folded into its one file before it is renamed: a write-ahead file would keep its old name.
    db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  } finally {
    db.close();
  }
  for (const suffix of ["-wal", "-shm"]) rmSync(`${copy}${suffix}`, { force: true });
  flush(copy);
  // The migrated record is kept by a second name first, then the copy is renamed over it: there is
  // a record in the home at every moment, so a run killed here leaves one an engine can start on.
  const aside = asideName(migrated, at);
  linkSync(path, join(home, aside));
  const moved: [string, string][] = [];
  try {
    // A write-ahead file left goes with the record it belongs to, never onto the copy.
    for (const suffix of ["-wal", "-shm"]) {
      if (!exists(`${path}${suffix}`)) continue;
      renameSync(`${path}${suffix}`, join(home, `${aside}${suffix}`));
      moved.push([`${path}${suffix}`, join(home, `${aside}${suffix}`)]);
    }
    renameSync(copy, path);
  } catch (error) {
    // As it was: the migrated record in place with its files, and no second name for it.
    for (const [from, to] of moved.reverse()) {
      try {
        renameSync(to, from);
      } catch {
        // Left under the name it was given; the record set aside names it.
      }
    }
    rmSync(join(home, aside), { force: true });
    throw error;
  }
  flush(home);
  return { aside, lost };
}

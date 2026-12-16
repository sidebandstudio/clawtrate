// How an engine opens its home's record across an update that migrates it.
//
// A version that finds migrations pending copies the record first, under the home's lock
// (`record-copy.ts`), migrates it, and stays closed: no app is let in and nothing with an effect
// outside the record starts. Once its start checks are done and its port is bound, and it has
// stayed up `CLOSED_MS` more on that one start, it commits: it writes the mark (`OPENED_KEY`) in
// the record, durably, and only then opens. Until the mark is there the migration is uncommitted,
// and the copy it made may be put back; once it is, never.
//
// Who puts a copy back:
// - the new version itself, when its own start fails in a way it catches before it commits;
// - the version an update came from, at its own start, when it finds the record too new for it,
//   unmarked, with the switch that named it (`SWITCH_FILE`) and the copy that switch's new version
//   made (`ATTEMPT_FILE`);
// - a version that keeps failing its own start, before it holds the record closed.
// A version that finds the record marked by a newer one points `current` at that one and ends, so
// its service starts the version that reads it.
import { randomBytes } from "node:crypto";
import {
  closeSync,
  existsSync,
  fsyncSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openHomeRecord } from "./home.ts";
import {
  copyWith,
  isOwnCopy,
  RECORD,
  restoreRecord,
  schemaOf,
  SWITCH_FILE,
} from "./record-copy.ts";
import { readMeta, RecordTooNewError, SCHEMA_VERSION, transaction, writeMeta } from "./schema.ts";

/**
 * The mark: in the record's `meta`, the schema of the record when an engine first opened it to
 * apps at that schema. **A contract with every later version**: an updater or engine of any
 * release reads it straight out of a record a newer one wrote, so this table, this key and this
 * meaning never change. A record whose mark is lower than its schema was migrated and has not been
 * opened to apps since; one whose mark is its schema, or higher, has.
 */
export const OPENED_KEY = "opened_for_schema";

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

/** How long a version that migrated stays closed, its checks done and its port bound, on one start. */
export const CLOSED_MS = 5_000;
/** A version whose start failed this many times in a row stops migrating and holds the record closed. */
export const MAX_FAILED_STARTS = 3;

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
  /** Why the last start failed, when it could say. */
  reason?: string;
}

/** Writes a small file whole, or not at all: beside it, flushed, renamed over it. */
function writeWhole(path: string, value: object): void {
  const fresh = `${path}.${randomBytes(6).toString("hex")}`;
  try {
    writeFileSync(fresh, `${JSON.stringify(value)}\n`, { flag: "wx", mode: 0o600 });
    const fd = openSync(fresh, "r");
    try {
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

function readJson(path: string): Record<string, unknown> | undefined {
  try {
    const said: unknown = JSON.parse(readFileSync(path, "utf8"));
    return typeof said === "object" && said !== null && !Array.isArray(said)
      ? (said as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

const isVersion = (value: unknown): value is string =>
  typeof value === "string" &&
  /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(value);

export function readAttempt(home: string): Attempt | undefined {
  const said = readJson(join(home, ATTEMPT_FILE));
  if (said === undefined) return undefined;
  const { version, from, to, failures, copy, reason } = said;
  if (!isVersion(version) || typeof copy !== "string") return undefined;
  if (![from, to, failures].every((each) => Number.isSafeInteger(each))) return undefined;
  return {
    version,
    from: from as number,
    to: to as number,
    failures: failures as number,
    copy,
    ...(typeof reason === "string" && { reason: reason.slice(0, 500) }),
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
 * abandoned before anything changed. While it is there no copy and no record set aside is removed.
 */
export interface PendingSwitch {
  from: string;
  to: string;
  /** What `previous` named before. */
  kept: string | undefined;
  /** The home of the service switched, and the schema `from` reads. */
  home: string;
  schema: number;
}

export function readSwitch(home: string): PendingSwitch | undefined {
  const said = readJson(join(home, SWITCH_FILE));
  if (said === undefined) return undefined;
  const { from, to, kept, home: switched, schema } = said;
  if (!isVersion(from) || !isVersion(to) || (kept !== undefined && !isVersion(kept))) {
    return undefined;
  }
  if (typeof switched !== "string" || !Number.isSafeInteger(schema)) return undefined;
  return { from, to, kept, home: switched, schema: schema as number };
}

export const writeSwitch = (pending: PendingSwitch): void =>
  writeWhole(join(pending.home, SWITCH_FILE), pending);

/** Retires the switch in `home` only when it is the one named: from and to both. Never another. */
export function retireSwitch(home: string, named: { from: string; to: string }): void {
  const found = readSwitch(home);
  if (found?.from === named.from && found.to === named.to) {
    rmSync(join(home, SWITCH_FILE), { force: true });
  }
}

/** A start that does not migrate, and holds the record closed: its reason is said by `status`. */
export class HeldStart extends Error {
  readonly why: "failing" | "no-copy";
  constructor(why: "failing" | "no-copy", detail: string) {
    super(detail);
    this.name = "HeldStart";
    this.why = why;
  }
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

export type Opened =
  /** Open to apps from the start: no migration now, none uncommitted. */
  | { mode: "open"; db: DatabaseSync }
  /** Migrated, or a migration of an earlier start of this version not committed: closed until it commits. */
  | { mode: "closed"; db: DatabaseSync; attempt: Attempt }
  /** Holds the record, not migrated, and stays closed: `status` says why. */
  | {
      mode: "held";
      db: DatabaseSync;
      why: "failing" | "no-copy";
      failures: number;
      detail: string;
      schema: number;
    };

export interface StartOpen {
  /** This engine's version. */
  version: string;
  now: number;
  /** The record schema this version reads; `SCHEMA_VERSION`, but for tests of an older one. */
  reads?: number;
  /** Where the packaged program's version folders are, for pointing `current` at a newer one. */
  root?: string;
}

/** Opens a record no engine holds, and holds it: its exclusive lock, kept while it is open. */
function holdRaw(path: string): DatabaseSync {
  const db = new DatabaseSync(path, { timeout: 0 });
  try {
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
 * Opens the home's record for a start of `version`, deciding how it starts: open, closed until it
 * commits, or held. A record too new for this version is put back from its switch's copy when that
 * is allowed (see the top of this file), or answered by pointing `current` at the newer version
 * that opened it; otherwise refused as it always was (`RecordTooNewError`).
 */
export function openForStart(home: string, options: StartOpen): Opened {
  const { version, now } = options;
  const reads = options.reads ?? SCHEMA_VERSION;
  const recordPath = join(home, RECORD);
  const found = readAttempt(home);
  const mine = found?.version === version && found.to === reads ? found : undefined;
  const peek = peekSchema(recordPath);
  if (peek !== undefined && peek > reads) {
    backFromNewer(home, options);
    return openForStart(home, options);
  }
  let attempt: Attempt | undefined;
  let db: DatabaseSync;
  try {
    db = openHomeRecord(home, recordPath, (held, schema) => {
      if (mine !== undefined && mine.failures >= MAX_FAILED_STARTS) {
        throw new HeldStart("failing", mine.reason ?? "");
      }
      // A start that repeats reuses the copy from before the first migration, never a newer one.
      let copy = mine !== undefined && isOwnCopy(home, mine.copy) ? mine.copy : undefined;
      if (copy === undefined) {
        try {
          copy = copyWith(held, home, now).name;
        } catch (error) {
          const code = (error as { code?: unknown }).code;
          throw new HeldStart(
            "no-copy",
            typeof code === "string" ? code : "the copy could not be written",
          );
        }
      }
      attempt = {
        version,
        from: schema,
        to: reads,
        failures: (mine?.failures ?? 0) + 1,
        copy,
        ...(mine?.reason !== undefined && { reason: mine.reason }),
      };
      writeAttempt(home, attempt);
    });
  } catch (error) {
    if (!(error instanceof HeldStart)) throw error;
    const held = holdRaw(recordPath);
    return {
      mode: "held",
      db: held,
      why: error.why,
      failures: mine?.failures ?? 0,
      detail: error.message,
      schema: schemaOf(held),
    };
  }
  if (attempt !== undefined) return { mode: "closed", db, attempt };
  const schema = schemaOf(db);
  if (mine !== undefined && openedFor(db) < schema && mine.to === schema) {
    // An earlier start of this version migrated it and ended before it committed.
    if (mine.failures >= MAX_FAILED_STARTS) {
      db.close();
      restoreRecord(home, mine.copy, schema, now);
      const held = holdRaw(recordPath);
      return {
        mode: "held",
        db: held,
        why: "failing",
        failures: mine.failures,
        detail: mine.reason ?? "",
        schema: schemaOf(held),
      };
    }
    attempt = { ...mine, failures: mine.failures + 1 };
    writeAttempt(home, attempt);
    return { mode: "closed", db, attempt };
  }
  if (found !== undefined && (mine === undefined || openedFor(db) >= schema)) clearAttempt(home);
  if (openedFor(db) < schema) markOpened(db, schema);
  // A switch that named this version and is over: it came back from it with the record its own,
  // or it opened it already.
  const pending = readSwitch(home);
  if (pending !== undefined && (pending.from === version || pending.to === version)) {
    retireSwitch(home, pending);
  }
  return { mode: "open", db };
}

/** The schema the record says, read without holding it; undefined for none, or one held. */
function peekSchema(path: string): number | undefined {
  if (!existsSync(path)) return undefined;
  let db: DatabaseSync | undefined;
  try {
    db = holdRaw(path);
    return schemaOf(db);
  } catch {
    return undefined;
  } finally {
    db?.close();
  }
}

/**
 * At the start of `version`, a record newer than it reads. Put back when its switch named this
 * version as the one it came from, the copy is the one that switch's new version made before it
 * migrated, and the record has not been opened to apps: then it answers `restored`, the switch
 * retired. Opened by that newer version, it points `current` at it and throws `NewerVersionError`,
 * keeping the switch and both versions. Otherwise refused as before (`RecordTooNewError`). The
 * record is looked at under its exclusive lock, its write-ahead file included.
 */
export function backFromNewer(home: string, options: StartOpen): "restored" {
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
  const pending = readSwitch(home);
  const made = readAttempt(home);
  if (pending?.from === version && schema > reads) {
    if (
      !marked &&
      made?.version === pending.to &&
      made.from <= reads &&
      isOwnCopy(home, made.copy)
    ) {
      // Looked at again under the lock, as it moves: a record marked meanwhile is never put back.
      restoreRecord(home, made.copy, schema, now, (held) => {
        if (openedFor(held) >= schemaOf(held)) throw new Error("Opened to apps meanwhile.");
      });
      clearAttempt(home);
      retireSwitch(home, pending);
      return "restored";
    }
    if (marked && options.root !== undefined) {
      pointLink(options.root, "previous", version);
      pointLink(options.root, "current", pending.to);
      throw new NewerVersionError(recordPath, pending.to);
    }
  }
  // As `openDatabase` refuses it, for a record no switch of this version's explains.
  throw new RecordTooNewError(recordPath, schema);
}

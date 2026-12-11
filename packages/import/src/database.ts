// Opening an OpenClaw database without changing it. Every open, the first and each later page's,
// runs the same checks: no link on the way, a journal state the reader can read, real tables
// under every name it queries, and a schema it knows or one that still has every column it reads.
//
// What a read touches:
// - No `-wal` beside the database (OpenClaw is not running, or closed it cleanly): it is opened
//   read-only and immutable. SQLite then takes no lock and creates no file; nothing is written.
// - A `-wal` and a `-shm` beside it (OpenClaw has it open): an ordinary read-only connection,
//   the way SQLite lets a second program read a database in use. It writes nothing to the
//   database or the `-wal`; it marks its read in the `-shm`, OpenClaw's shared-memory scratch
//   file, as every reader does. Each connection reads one page of rows and is closed.
// - A `-wal` with no `-shm`, or a `-journal` with content: OpenClaw is in the middle of a write,
//   or stopped in one. A running OpenClaw passes through these for a moment, so the open is tried
//   again for up to `RETRY_FOR_MS`; one still that way then is skipped, since reading it would
//   mean SQLite repairing it. The same holds for SQLite answering busy.
import { lstatSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { WHY, findInside, isFile } from "./files.ts";

/**
 * The newest schemas the reader knows: OpenClaw's OPENCLAW_STATE_SCHEMA_VERSION and
 * OPENCLAW_AGENT_SCHEMA_VERSION, and Hermes's SCHEMA_VERSION for a profile's `state.db`.
 */
export const KNOWN_SCHEMA = { state: 42, agent: 47, hermes: 35 } as const;

/**
 * Every table the reader queries in each database, with each column it reads there: the
 * queries in chats.ts, cold-archive.ts, schedules.ts and `schemaVersion` below. A column a query
 * starts reading goes on this list, unless the query reads it only where it exists
 * (`session_started_at`, which OpenClaw 2026.10.6 lacks). An OpenClaw database newer than the
 * reader knows is read when it still has every one; Hermes's queries ask for its columns first
 * (hermes/chats.ts), so only its names are listed and a newer Hermes is refused.
 */
const READS = {
  state: {
    schema_meta: ["meta_key", "schema_version"],
    config_machine_state: ["state_key", "value_json"],
    cron_jobs: [
      "store_key",
      "job_id",
      "name",
      "description",
      "enabled",
      "owner_agent_id",
      "agent_id",
      "job_json",
      "sort_order",
      "updated_at",
    ],
  },
  agent: {
    schema_meta: ["meta_key", "schema_version"],
    session_nodes: [
      "session_key",
      "current_session_id",
      "entry_json",
      "created_at",
      "updated_at",
      "label",
      "display_name",
    ],
    session_windows: ["session_id", "session_key", "created_at"],
    transcript_events: [
      "session_id",
      "seq",
      "created_at",
      "event_json",
      "event_zstd",
      "navigation_json",
    ],
    session_transcript_cold_archives: [
      "session_id",
      "generation",
      "archive_name",
      "archive_sha256",
      "archive_bytes",
      "event_count",
      "raw_bytes",
      "last_seq",
      "storage",
      "archive_blob",
    ],
    session_transcript_cold_archive_chunks: [
      "session_id",
      "chunk_index",
      "archive_name",
      "archive_sha256",
      "archive_bytes",
      "first_seq",
      "last_seq",
      "event_count",
      "raw_bytes",
      "archive_blob",
    ],
  },
  hermes: { schema_version: [], sessions: [], messages: [] },
} as const satisfies Record<string, Record<string, readonly string[]>>;

/** Every name the reader queries in each database. */
const NAMES = {
  state: Object.keys(READS.state),
  agent: Object.keys(READS.agent),
  hermes: Object.keys(READS.hermes),
} as const;

/**
 * Hermes keeps its search index and counters current with triggers on `sessions` and `messages`.
 * A read-only connection never fires one, so on those tables they are allowed.
 */
const TRIGGERS_ON_TABLES = new Set<DatabaseKind>(["hermes"]);

export type DatabaseKind = keyof typeof KNOWN_SCHEMA;

export type Opened = { db: DatabaseSync; path: string } | { why: string };

/** How long one connection waits for a lock the writer holds before SQLite answers busy. */
export const BUSY_TIMEOUT_MS = 200;
/** How long an open is tried again while the database is mid-write or busy, from the first try. */
export const RETRY_FOR_MS = 2000;
/** The pauses between tries, the last one repeated, until `RETRY_FOR_MS` would pass. */
const RETRY_PAUSES_MS = [50, 100, 200, 400] as const;

/** The size of a file beside the database; NaN when it is a link, which is never followed. */
const size = (path: string) => {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  return stat?.isSymbolicLink() ? NaN : stat?.size;
};

/** Waits `ms` without returning to the event loop: every reader here is synchronous. */
const pause = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** SQLite's answer that another connection holds a lock: SQLITE_BUSY or SQLITE_LOCKED, extended or not. */
export const isBusy = (error: unknown): boolean => {
  const code = (error as { errcode?: unknown } | null)?.errcode;
  return typeof code === "number" && [5, 6].includes(code & 0xff);
};

/** Tries `attempt` until it gives a result or `RETRY_FOR_MS` would pass; then `gaveUp`. */
export function retrying<T>(attempt: () => T | "again", gaveUp: () => T): T {
  const start = Date.now();
  for (let tries = 0; ; tries += 1) {
    const result = attempt();
    if (result !== "again") return result;
    const wait = RETRY_PAUSES_MS[Math.min(tries, RETRY_PAUSES_MS.length - 1)] as number;
    if (Date.now() - start + wait > RETRY_FOR_MS) return gaveUp();
    pause(wait);
  }
}

/**
 * The databases one reading gave up on, by path: still mid-write or busy when their wait was over.
 * A later open of one is refused at once, so a stuck database costs one wait a reading, never one
 * each chat. Each read of a home makes one, kept as long as that home's chats are read.
 */
export type GaveUp = Set<string>;

const gaveUpOn = (gaveUp: GaveUp | undefined, key: string): { why: string } => {
  gaveUp?.add(key);
  return { why: WHY.notClosed };
};

/** Opens `rel` inside `root` for one short read, or says why it can't. */
export function openDatabase(
  root: string,
  rel: string,
  kind: DatabaseKind,
  gaveUp?: GaveUp,
): Opened {
  const key = join(root, rel);
  if (gaveUp?.has(key)) return { why: WHY.notClosed };
  return retrying(
    () => openOnce(root, rel, kind),
    () => gaveUpOn(gaveUp, key),
  );
}

/** One try at `openDatabase`; "again" while the database is mid-write or busy. */
function openOnce(root: string, rel: string, kind: DatabaseKind): Opened | "again" {
  const found = findInside(root, rel);
  if (!isFile(found)) return { why: "why" in found ? found.why : WHY.notFile };
  const wal = size(`${found.path}-wal`);
  const shm = size(`${found.path}-shm`);
  const journal = size(`${found.path}-journal`);
  if ([wal, shm, journal].some(Number.isNaN)) return { why: WHY.unreadable };
  if ((journal ?? 0) > 0) return "again";
  // An empty `-wal` holds no rows, so it reads like none at all.
  const live = wal !== undefined && shm !== undefined;
  if (!live && (wal ?? 0) > 0) return "again";
  let db: DatabaseSync;
  try {
    db = live
      ? new DatabaseSync(found.path, { readOnly: true, timeout: BUSY_TIMEOUT_MS })
      : new DatabaseSync(`${pathToFileURL(found.path).href}?mode=ro&immutable=1`, {
          readOnly: true,
        });
  } catch (error) {
    return live ? "again" : isBusy(error) ? "again" : { why: WHY.unreadable };
  }
  try {
    if (!onlyTables(db, NAMES[kind], TRIGGERS_ON_TABLES.has(kind))) {
      db.close();
      return { why: WHY.notTables };
    }
    if (schemaVersion(db, kind) > KNOWN_SCHEMA[kind] && !readsAll(db, kind)) {
      db.close();
      return { why: WHY.newer };
    }
    return { db, path: found.path };
  } catch (error) {
    db.close();
    return live || isBusy(error) ? "again" : { why: WHY.unreadable };
  }
}

/**
 * Runs `read` on a short connection, closed when it returns; a query that fails is a reason, never
 * a throw. SQLite answering busy starts `read` again on a new connection; the opens and the reads
 * share one bound, `RETRY_FOR_MS`. So `read` must give the same result each time it runs.
 */
export function withDatabase<T>(
  root: string,
  rel: string,
  kind: DatabaseKind,
  read: (db: DatabaseSync, path: string) => T,
  gaveUp?: GaveUp,
): T | { why: string } {
  const key = join(root, rel);
  if (gaveUp?.has(key)) return { why: WHY.notClosed };
  return retrying<T | { why: string }>(
    () => {
      const opened = openOnce(root, rel, kind);
      if (opened === "again" || "why" in opened) return opened;
      try {
        return read(opened.db, opened.path);
      } catch (error) {
        return isBusy(error) ? "again" : { why: WHY.unreadable };
      } finally {
        opened.db.close();
      }
    },
    () => gaveUpOn(gaveUp, key),
  );
}

/**
 * True when each of `names` that exists is one ordinary table (not a view, a virtual table or a
 * second object of the same name), and, unless `triggers`, no trigger is on any of them. SQLite
 * resolves a name ignoring the case of its letters, so every comparison here does too.
 */
function onlyTables(db: DatabaseSync, names: readonly string[], triggers: boolean): boolean {
  const marks = names.map(() => "?").join(", ");
  const rows = db
    .prepare(
      `SELECT type, lower(name) AS name, sql FROM sqlite_master
        WHERE lower(name) IN (${marks}) OR lower(tbl_name) IN (${marks})`,
    )
    .all(...names, ...names);
  return rows.every((row) => {
    if (!names.includes(String(row.name)))
      return (triggers || row.type !== "trigger") && row.type !== "view";
    const same = rows.filter((other) => other.name === row.name).length;
    return same === 1 && row.type === "table" && /^CREATE\s+TABLE\s/i.test(String(row.sql));
  });
}

/** True when every table and column `kind`'s queries read is in `db`, in any letter case. */
function readsAll(db: DatabaseSync, kind: DatabaseKind): boolean {
  if (kind === "hermes") return false;
  const columns = db.prepare("SELECT lower(name) AS name FROM pragma_table_info(?)");
  return Object.entries(READS[kind]).every(([table, wanted]) => {
    const have = new Set(columns.all(table).map((row) => String(row.name)));
    return have.size > 0 && (wanted as readonly string[]).every((column) => have.has(column));
  });
}

/** The writer's schema: the greatest of the header, the ownership row and, for shared state, its content version. */
function schemaVersion(db: DatabaseSync, kind: DatabaseKind): number {
  const versions = [Number(db.prepare("PRAGMA user_version").get()?.user_version ?? 0)];
  // Only this kind's own names, checked by onlyTables, are queried.
  const has = (name: string) =>
    (NAMES[kind] as readonly string[]).includes(name) &&
    db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND lower(name) = ?").get(name) !==
      undefined;
  if (has("schema_meta")) {
    const row = db
      .prepare("SELECT schema_version FROM schema_meta WHERE meta_key = 'primary'")
      .get();
    versions.push(Number(row?.schema_version ?? 0));
  }
  if (has("schema_version")) {
    const row = db.prepare("SELECT max(version) AS version FROM schema_version").get();
    versions.push(Number(row?.version ?? 0));
  }
  if (has("config_machine_state")) {
    const row = db
      .prepare(
        "SELECT value_json FROM config_machine_state WHERE state_key = 'state.schema.contentVersion'",
      )
      .get();
    versions.push(Number(row?.value_json ?? 0));
  }
  return Math.max(...versions.map((each) => (Number.isFinite(each) ? each : 0)));
}

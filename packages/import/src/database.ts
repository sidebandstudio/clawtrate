// Opening an OpenClaw database without changing it. Every open, the first and each later page's,
// runs the same checks: no link on the way, a journal state the reader can read, real tables
// under every name it queries, and a schema it knows.
//
// What a read touches:
// - No `-wal` beside the database (OpenClaw is not running, or closed it cleanly): it is opened
//   read-only and immutable. SQLite then takes no lock and creates no file; nothing is written.
// - A `-wal` and a `-shm` beside it (OpenClaw has it open): an ordinary read-only connection,
//   the way SQLite lets a second program read a database in use. It writes nothing to the
//   database or the `-wal`; it marks its read in the `-shm`, OpenClaw's shared-memory scratch
//   file, as every reader does. Each connection reads one page of rows and is closed.
// - A `-wal` with no `-shm`, or a `-journal` with content: OpenClaw stopped mid-write. Reading it
//   would mean SQLite repairing it, so it is skipped.
import { lstatSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { WHY, findInside, isFile } from "./files.ts";

/**
 * The newest schemas the reader knows: OpenClaw's OPENCLAW_STATE_SCHEMA_VERSION and
 * OPENCLAW_AGENT_SCHEMA_VERSION, and Hermes's SCHEMA_VERSION for a profile's `state.db`.
 */
export const KNOWN_SCHEMA = { state: 42, agent: 47, hermes: 35 } as const;

/** Every name the reader queries in each database. */
const NAMES = {
  state: ["schema_meta", "config_machine_state", "cron_jobs"],
  agent: [
    "schema_meta",
    "session_nodes",
    "session_windows",
    "transcript_events",
    "session_transcript_cold_archives",
    "session_transcript_cold_archive_chunks",
  ],
  hermes: ["schema_version", "sessions", "messages"],
} as const;

/**
 * Hermes keeps its search index and counters current with triggers on `sessions` and `messages`.
 * A read-only connection never fires one, so on those tables they are allowed.
 */
const TRIGGERS_ON_TABLES = new Set<DatabaseKind>(["hermes"]);

export type DatabaseKind = keyof typeof KNOWN_SCHEMA;

export type Opened = { db: DatabaseSync; path: string } | { why: string };

/** The size of a file beside the database; NaN when it is a link, which is never followed. */
const size = (path: string) => {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  return stat?.isSymbolicLink() ? NaN : stat?.size;
};

/** Opens `rel` inside `root` for one short read, or says why it can't. */
export function openDatabase(root: string, rel: string, kind: DatabaseKind): Opened {
  const found = findInside(root, rel);
  if (!isFile(found)) return { why: "why" in found ? found.why : WHY.notFile };
  const wal = size(`${found.path}-wal`);
  const shm = size(`${found.path}-shm`);
  const journal = size(`${found.path}-journal`);
  if ([wal, shm, journal].some(Number.isNaN)) return { why: WHY.unreadable };
  if ((journal ?? 0) > 0) return { why: WHY.notClosed };
  // An empty `-wal` holds no rows, so it reads like none at all.
  const live = wal !== undefined && shm !== undefined;
  if (!live && (wal ?? 0) > 0) return { why: WHY.notClosed };
  let db: DatabaseSync;
  try {
    db = live
      ? new DatabaseSync(found.path, { readOnly: true })
      : new DatabaseSync(`${pathToFileURL(found.path).href}?mode=ro&immutable=1`, {
          readOnly: true,
        });
  } catch {
    return { why: live ? WHY.notClosed : WHY.unreadable };
  }
  try {
    if (!onlyTables(db, NAMES[kind], TRIGGERS_ON_TABLES.has(kind))) {
      db.close();
      return { why: WHY.notTables };
    }
    if (schemaVersion(db, kind) > KNOWN_SCHEMA[kind]) {
      db.close();
      return { why: WHY.newer };
    }
    return { db, path: found.path };
  } catch {
    db.close();
    return { why: live ? WHY.notClosed : WHY.unreadable };
  }
}

/** Runs `read` on a short connection, closed when it returns; a query that fails is a reason, never a throw. */
export function withDatabase<T>(
  root: string,
  rel: string,
  kind: DatabaseKind,
  read: (db: DatabaseSync, path: string) => T,
): T | { why: string } {
  const opened = openDatabase(root, rel, kind);
  if ("why" in opened) return opened;
  try {
    return read(opened.db, opened.path);
  } catch {
    return { why: WHY.unreadable };
  } finally {
    opened.db.close();
  }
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

// Opening an OpenClaw database so that nothing in the home is created, changed or locked.
import { statSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { WHY, findInside, isFile, skipUnlessMissing } from "./files.ts";
import type { Skipped } from "./types.ts";

/** The newest schemas the reader knows: OpenClaw's OPENCLAW_STATE_SCHEMA_VERSION and OPENCLAW_AGENT_SCHEMA_VERSION. */
export const KNOWN_SCHEMA = { state: 42, agent: 47 } as const;

export type DatabaseKind = keyof typeof KNOWN_SCHEMA;

/**
 * Opens `rel` inside `root` read-only and immutable: SQLite then takes no lock and makes no
 * `-wal` or `-shm` file beside it. A database with an unfinished `-wal` or `-journal` is in use
 * (or was left mid-write), so reading it immutable could miss rows: it is skipped instead.
 * A schema newer than the reader knows is skipped too. Undefined when there is no database.
 */
export function openDatabase(
  root: string,
  rel: string,
  kind: DatabaseKind,
  skipped: Skipped[],
): DatabaseSync | undefined {
  const where = join(root, rel);
  const found = findInside(root, rel);
  if (!isFile(found)) {
    skipUnlessMissing(skipped, "database", where, found);
    return undefined;
  }
  if (
    ["-wal", "-journal"].some(
      (suffix) => (statSync(found.path + suffix, { throwIfNoEntry: false })?.size ?? 0) > 0,
    )
  ) {
    skipped.push({ what: "database", where, why: WHY.inUse });
    return undefined;
  }
  let db: DatabaseSync | undefined;
  try {
    db = openImmutable(found.path);
    if (schemaVersion(db, kind) > KNOWN_SCHEMA[kind]) {
      db.close();
      skipped.push({ what: "database", where, why: WHY.newer });
      return undefined;
    }
    return db;
  } catch {
    db?.close();
    skipped.push({ what: "database", where, why: WHY.unreadable });
    return undefined;
  }
}

export function openImmutable(path: string): DatabaseSync {
  return new DatabaseSync(`${pathToFileURL(path).href}?mode=ro&immutable=1`, { readOnly: true });
}

/** The writer's schema: the greatest of the header, the ownership row and, for shared state, its content version. */
function schemaVersion(db: DatabaseSync, kind: DatabaseKind): number {
  const versions = [Number(db.prepare("PRAGMA user_version").get()?.user_version ?? 0)];
  const tables = new Set(
    db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all()
      .map((row) => String(row.name)),
  );
  if (tables.has("schema_meta")) {
    const row = db
      .prepare("SELECT schema_version FROM schema_meta WHERE meta_key = 'primary'")
      .get();
    versions.push(Number(row?.schema_version ?? 0));
  }
  if (kind === "state" && tables.has("config_machine_state")) {
    const row = db
      .prepare(
        "SELECT value_json FROM config_machine_state WHERE state_key = 'state.schema.contentVersion'",
      )
      .get();
    versions.push(Number(row?.value_json ?? 0));
  }
  return Math.max(...versions.map((each) => (Number.isFinite(each) ? each : 0)));
}

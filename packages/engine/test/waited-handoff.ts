// What a record holds, read as plain data: so a record made by an older engine and one this engine
// made (`waitedHandoff` in `./socket.ts`) and took back to that schema (`recordAt`) can be compared,
// schema and rows.
import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

/** The hash of an empty file, as a record keeps it for one: written by its name. */
const NOTHING = createHash("sha256").update("").digest("hex");
/** The engine's own ids and bot folder names, random in every run. */
const RANDOM_ID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|\b[0-9a-f]{32}\b/gu;

/**
 * The record `db` holds, as data: its schema, then every table's rows in order. The record's own
 * identity, made new by each engine, is left out; each random id and bot folder name is named
 * `id-N` by where it first appears, `home`, where the run kept the record, is named `<home>`, and
 * an empty file's hash is named for what it is.
 */
export function recordData(db: DatabaseSync, home?: string) {
  const schema = db
    .prepare(
      "SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY name",
    )
    .all();
  const tables = (
    db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
      )
      .all() as { name: string }[]
  ).map(({ name }) => name);
  const rows = Object.fromEntries(
    tables.map((table) => [
      table,
      db
        .prepare(`SELECT * FROM "${table}" ORDER BY rowid`)
        .all()
        .filter((row) => table !== "meta" || row.key !== "engine_id"),
    ]),
  );
  const named = new Map<string, string>();
  let text = JSON.stringify({ schema, rows });
  if (home !== undefined) text = text.split(home).join("<home>");
  text = text.split(NOTHING).join("<sha256 of nothing>");
  text = text.replace(RANDOM_ID, (id) => {
    if (!named.has(id)) named.set(id, `id-${named.size + 1}`);
    return named.get(id)!;
  });
  return JSON.parse(text) as { schema: unknown[]; rows: Record<string, Record<string, unknown>[]> };
}

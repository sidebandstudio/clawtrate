import type { DatabaseSync, StatementSync } from "node:sqlite";

const preparedByDb = new WeakMap<DatabaseSync, Map<string, StatementSync>>();

/**
 * The statement for `sql`, prepared once for each database and closed with it: SQLite takes longer
 * to prepare a large query than to run it. For reads made on every commit or snapshot, whose text is
 * always one of a few. Call `get` or `all` on it, never `iterate`: every reader shares it.
 */
export function stmt(db: DatabaseSync, sql: string): StatementSync {
  let cache = preparedByDb.get(db);
  if (cache === undefined) {
    cache = new Map();
    preparedByDb.set(db, cache);
  }
  let prepared = cache.get(sql);
  if (prepared === undefined) {
    prepared = db.prepare(sql);
    cache.set(sql, prepared);
  }
  return prepared;
}

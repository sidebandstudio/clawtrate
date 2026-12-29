// Whether a record this version has just changed can be used, looked at while no app is let in: read
// from every table, built into what an app asks for first, written and read back
// (`record-switch.ts`). What it throws has its own words alone, never a person's.
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { EngineRecord } from "./record.ts";
import { openDatabase, readMeta, transaction, writeMeta } from "./schema.ts";

/** The rows read from each end of a table: enough for old and new ones, whatever its size. */
const ROWS = 100;
/** The chats tried, the newest first, until one opens. */
const CHATS = 50;
/** A chat's messages, as many as an app is given when it opens one. */
const MESSAGES = 100;
/** The check's own row in `meta`, there only between its write and its removal. */
const CHECK_KEY = "start_check";

/** Each table with its columns, but for SQLite's own. */
function tablesOf(db: DatabaseSync): { table: string; columns: string[] }[] {
  return db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite%'")
    .all()
    .map(({ name }) => ({
      table: String(name),
      columns: db
        .prepare(`PRAGMA table_info("${String(name)}")`)
        .all()
        .map((column) => String(column.name)),
    }));
}

/** Every table of a new record, by its columns there: more in `db`'s own is no fault. */
function readTables(db: DatabaseSync): void {
  const fresh = openDatabase(":memory:");
  try {
    for (const { table, columns } of tablesOf(fresh)) {
      // With its table's name: alone, SQLite may take a column that isn't there for its text.
      const names = columns.map((column) => `"${table}"."${column}"`).join(", ");
      try {
        for (const end of ["ASC", "DESC"]) {
          const rows = db.prepare(
            `SELECT ${names} FROM "${table}" ORDER BY "${table}".rowid ${end} LIMIT ${ROWS}`,
          );
          // A whole number past what a JavaScript one holds is no fault of the record.
          rows.setReadBigInts(true);
          // One at a time: a row can hold megabytes.
          for (const _ of rows.iterate()) continue;
        }
      } catch (error) {
        throw new Error(`The changed record can't be read: ${table}.`, { cause: error });
      }
    }
  } finally {
    fresh.close();
  }
}

/** The chats with messages in them, the newest first; the archived ones where no other has any. */
function writtenChats(db: DatabaseSync): string[] {
  const written = db.prepare(
    `SELECT id FROM tasks WHERE (archived_at IS NOT NULL) = ?
         AND EXISTS (SELECT 1 FROM messages WHERE messages.task_id = tasks.id)
       ORDER BY (SELECT created_at FROM messages WHERE messages.task_id = tasks.id
         ORDER BY ordinal DESC LIMIT 1) DESC LIMIT ${CHATS}`,
  );
  const ids = (archived: 0 | 1) => written.all(archived).map(({ id }) => String(id));
  const listed = ids(0);
  return listed.length > 0 ? listed : ids(1);
}

/**
 * The list of bots and chats, and the newest chat with messages that opens. One that opens is
 * enough: another that can't may have been so before the change, and would keep every other chat from
 * the person. An empty chat shows nothing of the kind, so it counts only where the record has no
 * message at all, and an archived one, which the list leaves out, only where no other chat has any.
 */
function openChats(db: DatabaseSync, record: EngineRecord, now: number): void {
  let listed: string[];
  try {
    listed = record.shell(now).tasks.map(({ id }) => id);
  } catch (error) {
    throw new Error("The changed record can't be read: the list of chats.", { cause: error });
  }
  const written = writtenChats(db);
  let failed: unknown;
  for (const id of written.length > 0 ? written : listed.slice(0, CHATS)) {
    try {
      record.snapshot(id, MESSAGES);
      return;
    } catch (error) {
      failed ??= error;
    }
  }
  if (failed !== undefined)
    throw new Error("The changed record can't be read: no chat opens.", { cause: failed });
}

/** A value of its own, written to the drive, read back and removed. */
function writeAndRead(db: DatabaseSync): void {
  const value = randomUUID();
  transaction(db, () => writeMeta(db, CHECK_KEY, value));
  const kept = readMeta(db, CHECK_KEY);
  transaction(db, () => db.prepare("DELETE FROM meta WHERE key = ?").run(CHECK_KEY));
  if (kept !== value) throw new Error("The changed record doesn't keep what is written to it.");
}

/** Throws when the changed record `db` holds, `record`'s own, can't be read or written. */
export function checkChanged(db: DatabaseSync, record: EngineRecord, now: number): void {
  readTables(db);
  openChats(db, record, now);
  writeAndRead(db);
}

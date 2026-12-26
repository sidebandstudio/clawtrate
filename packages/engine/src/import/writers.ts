// Who wrote the messages of the OpenClaw chats a home already holds, once, at its start.
import type { DatabaseSync } from "node:sqlite";
import { isDirect, writerByKey } from "@clawtrate/import";
import { othersWrote } from "../chat/tables.ts";
import { landedWriter, writtenIn } from "../moved-writer.ts";
import { readMeta, transaction, writeMeta } from "../schema.ts";
import { SEVERAL } from "../turns/speaker.ts";

/** The line logged when a chat could not be looked at, or none could. */
export const WRITERS_LEFT_LINE =
  "Who wrote what in a chat brought over from OpenClaw could not be kept; the engine tries again at its next start.";

/** The meta key kept once every such chat has been looked at. */
const DONE = "openclaw_writers";
/** `openclaw:<home>:<bot>:` before the chat's key (`work.ts`). */
const SOURCE = /^openclaw:[^:]*:[^:]*:/;

/**
 * Keeps who wrote each message of the OpenClaw chats brought over before, as far as the chat's own
 * key says it: its messages kept no name. A chat that fails stays as it is, for the next start to
 * try again. Returns how many did.
 */
export function keepWriters(db: DatabaseSync): number {
  if (readMeta(db, DONE) !== undefined) return 0;
  return transaction(db, () => {
    const keep = db.prepare(
      `UPDATE messages SET person_id = '${SEVERAL}', allowed = 'operate',
         line_json = iif(ordinal = (SELECT min(ordinal) FROM messages
           WHERE task_id = ?1 AND role = 'person' AND source IS NOT NULL), ?2, ?3)
       WHERE task_id = ?1 AND role = 'person' AND source IS NOT NULL
         AND line_json IS NULL AND person_id IS NULL`,
    );
    let failed = 0;
    for (const { id, source } of db
      .prepare("SELECT id, source FROM tasks WHERE source LIKE 'openclaw:%'")
      .all()) {
      const key = String(source).replace(SOURCE, "");
      const writer = writerByKey(key);
      if (writer === undefined) continue;
      db.exec("SAVEPOINT chat");
      try {
        const [first, rest] = [
          writer,
          isDirect(key) ? { ...writer, same: true as const } : writer,
        ].map((by) => JSON.stringify(landedWriter(writtenIn(by, "openclaw"), undefined, false)));
        if (keep.run(id!, first!, rest!).changes > 0) othersWrote(db, String(id));
      } catch {
        db.exec("ROLLBACK TO chat");
        failed += 1;
      }
      db.exec("RELEASE chat");
    }
    if (failed === 0) writeMeta(db, DONE, 1);
    return failed;
  });
}

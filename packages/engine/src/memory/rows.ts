// Who saved each item of a memory file and when, beside the hash the file had when the engine last
// looked. No command or event touches them: the files stay the truth, and these follow them.
import type { DatabaseSync } from "node:sqlite";
import { memoryItems } from "./items.ts";
import { hashText } from "../bots/files.ts";
import { readMeta, transaction, writeMeta } from "../schema.ts";
import type { MemorySource } from "../wire/frames.ts";

export interface KeptItem {
  source: MemorySource;
  updatedAt: number;
}

/** What is left to remove after a confirmed task deletion. */
export type NotesRemoval = { identity: string; hash: string | null } | "archive";
const removalKey = (file: string) => `remove-notes:${file}`;

export interface MemoryRows {
  /**
   * Takes in what `file` holds now. An item it held when last looked at keeps who saved it; a new
   * one is `by`'s. On the first look at a file, or with no `by`, a new item is "earlier", at
   * `fileTime`. A file unchanged since the last look changes nothing.
   */
  seen(
    file: string,
    content: string,
    fileTime: number,
    by?: { source: MemorySource; at: number },
    notesIdentity?: string,
  ): void;
  /** `file`'s item `text`, as last looked at, is `source`'s now, saved at `at`. */
  label(file: string, text: string, source: MemorySource, at: number): void;
  /** Who saved each item of `file` and when, by its text, as last looked at. */
  kept(file: string): Map<string, KeptItem>;
  /** The key of every file looked at. */
  files(): string[];
  /** A failed removal or the matching deletion event, never just a file with no task. */
  removal(file: string, botId: string, taskId: string): NotesRemoval | undefined;
  /** Keeps the remaining step even after the event expires. */
  keepForRemoval(file: string, botId: string, step: NotesRemoval | undefined): void;
  /** A file written in place of deleted notes no longer belongs to the deleted chat. */
  replacedNotes(file: string): void;
  /** Forgets one file, or a whole bot's files for a key ending in a slash. */
  forget(key: string): void;
}

const EARLIER: MemorySource = { by: "earlier" };

export function memoryRows(db: DatabaseSync): MemoryRows {
  // A bot id can be reused. The sequence of its creation stays put even if the clock moves.
  const botSequence = (botId: string) =>
    db.prepare("SELECT bot_sequence FROM bots WHERE id = ?").get(botId)?.bot_sequence;
  // A plain content hash left by an older build identifies no particular file.
  const lastNotes = (file: string): NotesRemoval => {
    const row = db.prepare("SELECT hash FROM memory_files WHERE file = ?").get(file);
    const [identity, hash] = String(row?.hash).split(":");
    return identity && hash ? { identity, hash } : "archive";
  };
  return {
    seen(file, content, fileTime, by, notesIdentity) {
      transaction(db, () => {
        const digest = hashText(content);
        const hash = notesIdentity === undefined ? digest : `${notesIdentity}:${digest}`;
        const last = db.prepare("SELECT hash FROM memory_files WHERE file = ?").get(file);
        if (last?.hash === hash) return;
        const texts = new Set(memoryItems(content).map((item) => item.text));
        const rows = db.prepare("SELECT text FROM memory_items WHERE file = ?").all(file);
        const kept = new Set(rows.map((row) => String(row.text)));
        const drop = db.prepare("DELETE FROM memory_items WHERE file = ? AND text = ?");
        for (const text of kept) if (!texts.has(text)) drop.run(file, text);
        const { source, at } =
          last !== undefined && by !== undefined ? by : { source: EARLIER, at: fileTime };
        const json = source.by === "earlier" ? null : JSON.stringify(source);
        const add = db.prepare(
          "INSERT INTO memory_items (file, text, source_json, updated_at) VALUES (?, ?, ?, ?)",
        );
        for (const text of texts) if (!kept.has(text)) add.run(file, text, json, Math.floor(at));
        db.prepare(
          `INSERT INTO memory_files (file, hash) VALUES (?, ?)
           ON CONFLICT (file) DO UPDATE SET hash = excluded.hash`,
        ).run(file, hash);
      });
    },
    label(file, text, source, at) {
      db.prepare(
        "UPDATE memory_items SET source_json = ?, updated_at = ? WHERE file = ? AND text = ?",
      ).run(JSON.stringify(source), Math.floor(at), file, text);
    },
    kept(file) {
      const rows = db
        .prepare("SELECT text, source_json, updated_at FROM memory_items WHERE file = ?")
        .all(file);
      return new Map(
        rows.map((row) => [
          String(row.text),
          {
            source:
              row.source_json == null
                ? EARLIER
                : (JSON.parse(String(row.source_json)) as MemorySource),
            updatedAt: Number(row.updated_at),
          },
        ]),
      );
    },
    files() {
      return db
        .prepare("SELECT file FROM memory_files")
        .all()
        .map((row) => String(row.file));
    },
    removal(file, botId, taskId) {
      const sequence = botSequence(botId);
      if (typeof sequence !== "number") return undefined;
      const step = readMeta(db, removalKey(file));
      if (step !== undefined) {
        const [owner, kind, identity, hash] = step.split(":");
        if (owner !== String(sequence)) return undefined;
        return kind === "notes" && identity && hash !== undefined
          ? { identity, hash: hash || null }
          : "archive";
      }
      // After a stop between the deletion and its notification we need both the event
      // for this bot and the identity recorded while the chat still existed.
      const deleted = db
        .prepare(
          `SELECT 1 FROM events WHERE task_id = ? AND kind = 'task.deleted'
           AND json_extract(payload_json, '$.botId') = ? AND sequence > ?`,
        )
        .get(taskId, botId, sequence);
      return deleted === undefined ? undefined : lastNotes(file);
    },
    keepForRemoval(file, botId, step) {
      transaction(db, () => {
        const sequence = botSequence(botId);
        if (typeof sequence !== "number") return;
        // If the folder itself was inaccessible, only a prior sighting can identify the file.
        const left = step ?? lastNotes(file);
        db.prepare("INSERT OR IGNORE INTO memory_files (file, hash) VALUES (?, ?)").run(
          file,
          hashText(""),
        );
        const pending =
          left === "archive" ? "archive" : `notes:${left.identity}:${left.hash ?? ""}`;
        writeMeta(db, removalKey(file), `${sequence}:${pending}`);
      });
    },
    replacedNotes(file) {
      const [owner, kind] = readMeta(db, removalKey(file))?.split(":") ?? [];
      if (kind === "notes") writeMeta(db, removalKey(file), `${owner}:archive`);
    },
    forget(key) {
      transaction(db, () => {
        const match = (column: string) =>
          key.endsWith("/") ? `substr(${column}, 1, length(?1)) = ?1` : `${column} = ?1`;
        db.prepare(`DELETE FROM meta WHERE ${match("key")}`).run(removalKey(key));
        for (const table of ["memory_items", "memory_files"]) {
          db.prepare(`DELETE FROM ${table} WHERE ${match("file")}`).run(key);
        }
      });
    },
  };
}

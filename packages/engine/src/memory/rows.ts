// Who saved each item of a memory file and when, beside the hash the file had when the engine last
// looked. No command or event touches them: the files stay the truth, and these follow them.
import type { DatabaseSync } from "node:sqlite";
import { memoryItems } from "./items.ts";
import { hashText } from "../bots/files.ts";
import { transaction } from "../schema.ts";
import type { MemorySource } from "../wire/frames.ts";

export interface KeptItem {
  source: MemorySource;
  updatedAt: number;
}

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
  ): void;
  /** `file`'s item `text`, as last looked at, is `source`'s now, saved at `at`. */
  label(file: string, text: string, source: MemorySource, at: number): void;
  /** Who saved each item of `file` and when, by its text, as last looked at. */
  kept(file: string): Map<string, KeptItem>;
  /** The key of every file looked at. */
  files(): string[];
  /** Keeps a file key for the next start even if the engine never saw its contents. */
  keepForRemoval(file: string): void;
  /** Forgets every file whose key starts with `prefix`. */
  forget(prefix: string): void;
}

const EARLIER: MemorySource = { by: "earlier" };

export function memoryRows(db: DatabaseSync): MemoryRows {
  return {
    seen(file, content, fileTime, by) {
      transaction(db, () => {
        const hash = hashText(content);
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
    keepForRemoval(file) {
      db.prepare("INSERT OR IGNORE INTO memory_files (file, hash) VALUES (?, ?)").run(
        file,
        hashText(""),
      );
    },
    forget(prefix) {
      transaction(db, () => {
        for (const table of ["memory_items", "memory_files"]) {
          db.prepare(`DELETE FROM ${table} WHERE substr(file, 1, length(?1)) = ?1`).run(prefix);
        }
      });
    },
  };
}

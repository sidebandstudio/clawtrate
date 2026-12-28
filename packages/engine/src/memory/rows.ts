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
  /**
   * What names this one item for as long as it lives (#6687): given as a bot's `remember` saves it,
   * and kept through each edit, Forget and Undo. Kept with the source, so it needs no column.
   */
  entryId?: string;
}

/** The call of `remember` a chat's row is of. */
export interface RememberCall {
  botId: string;
  taskId: string;
  turnId: string;
  /** The call's work item. */
  itemId: string;
}

/** What a call of `remember` saved: the item's lasting id, its file's key and its text's hash then. */
export interface RememberedItem {
  entryId: string;
  file: string;
  words: string;
}
const REMEMBERED = "remembered:";
const rememberedKey = ({ botId, taskId, turnId, itemId }: RememberCall) =>
  `${REMEMBERED}${botId}/${taskId}/${turnId}/${itemId}`;

/** What is left to remove after a confirmed task deletion. */
export type NotesRemoval = { identity: string; hash: string | null } | "archive";
const removalKey = (file: string) => `remove-notes:${file}`;

export interface MemoryRows {
  /**
   * Takes in what `file` holds now. An item it held when last looked at keeps who saved it; a new
   * one is `by`'s. On the first look at a file, or with no `by`, a new item is "earlier", at
   * `fileTime`. A file unchanged since the last look changes nothing. With `entryId`, the new item is
   * the one of that id. An item whose id can't be told any more, as after a line was reworded in the
   * file itself or while two read the same, loses it, and so does the call that saved it.
   */
  seen(
    file: string,
    content: string,
    fileTime: number,
    by?: { source: MemorySource; at: number; entryId?: string | undefined },
    notesIdentity?: string,
  ): void;
  /** `file`'s item `text`, as last looked at, is `source`'s now, saved at `at`. */
  label(file: string, text: string, source: MemorySource, at: number): void;
  /** Who saved each item of `file` and when, by its text, as last looked at. */
  kept(file: string): Map<string, KeptItem>;
  /** Keeps which item the call saved. */
  keepRemembered(call: RememberCall, saved: RememberedItem): void;
  /** Which item the call saved; undefined for one from before ids, or whose item lost its own. */
  remembered(call: RememberCall): RememberedItem | undefined;
  /** Forgets what the calls in a deleted chat saved, or in every chat of a purged bot. */
  forgetRemembered(botId: string, taskId?: string): void;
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

/** Who saved an item, and its lasting id, as `source_json` holds them: null for neither. */
const sourceJson = (source: MemorySource, entryId?: string): string | null =>
  source.by === "earlier" && entryId === undefined
    ? null
    : JSON.stringify(entryId === undefined ? source : { ...source, entryId });

function readSource(json: unknown): Pick<KeptItem, "source" | "entryId"> {
  if (json == null) return { source: EARLIER };
  const { entryId, ...source } = JSON.parse(String(json)) as MemorySource & { entryId?: string };
  return { source, ...(entryId === undefined ? {} : { entryId }) };
}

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
  /** The item is no longer told apart from another, so no call's row is of it any more. */
  const lose = (entryId: string) => {
    db.prepare(
      `DELETE FROM meta WHERE substr(key, 1, ${REMEMBERED.length}) = ? AND instr(value, ?) > 0`,
    ).run(REMEMBERED, JSON.stringify(entryId));
  };
  return {
    seen(file, content, fileTime, by, notesIdentity) {
      transaction(db, () => {
        const digest = hashText(content);
        const hash = notesIdentity === undefined ? digest : `${notesIdentity}:${digest}`;
        const last = db.prepare("SELECT hash FROM memory_files WHERE file = ?").get(file);
        if (last?.hash === hash) return;
        const texts = new Set<string>();
        const twice = new Set<string>();
        for (const { text } of memoryItems(content)) (texts.has(text) ? twice : texts).add(text);
        const rows = db
          .prepare("SELECT text, source_json FROM memory_items WHERE file = ?")
          .all(file);
        const kept = new Map(rows.map((row) => [String(row.text), readSource(row.source_json)]));
        const added = [...texts].filter((text) => !kept.has(text));
        const drop = db.prepare("DELETE FROM memory_items WHERE file = ? AND text = ?");
        const plain = db.prepare(
          "UPDATE memory_items SET source_json = ? WHERE file = ? AND text = ?",
        );
        // The new item is the one named only while it is the only new one, and nothing else reads so.
        const [only, ...others] = added;
        const named =
          by?.entryId !== undefined && others.length === 0 && only !== undefined && !twice.has(only)
            ? by.entryId
            : undefined;
        const lost = new Set(by?.entryId === undefined ? [] : [by.entryId]);
        for (const [text, { source, entryId }] of kept) {
          if (!texts.has(text)) {
            drop.run(file, text);
            // One of the new items can be this one, reworded in the file itself.
            if (entryId !== undefined && added.length > 0) lost.add(entryId);
          } else if (entryId !== undefined) {
            if (twice.has(text)) {
              plain.run(sourceJson(source), file, text);
              lost.add(entryId);
            } else lost.delete(entryId);
          }
        }
        if (named !== undefined) lost.delete(named);
        for (const entryId of lost) lose(entryId);
        const { source, at } =
          last !== undefined && by !== undefined ? by : { source: EARLIER, at: fileTime };
        const json = sourceJson(source, named);
        const add = db.prepare(
          "INSERT INTO memory_items (file, text, source_json, updated_at) VALUES (?, ?, ?, ?)",
        );
        for (const text of added) add.run(file, text, json, Math.floor(at));
        db.prepare(
          `INSERT INTO memory_files (file, hash) VALUES (?, ?)
           ON CONFLICT (file) DO UPDATE SET hash = excluded.hash`,
        ).run(file, hash);
      });
    },
    label(file, text, source, at) {
      const row = db
        .prepare("SELECT source_json FROM memory_items WHERE file = ? AND text = ?")
        .get(file, text);
      db.prepare(
        "UPDATE memory_items SET source_json = ?, updated_at = ? WHERE file = ? AND text = ?",
      ).run(sourceJson(source, readSource(row?.source_json).entryId), Math.floor(at), file, text);
    },
    kept(file) {
      const rows = db
        .prepare("SELECT text, source_json, updated_at FROM memory_items WHERE file = ?")
        .all(file);
      return new Map(
        rows.map((row) => [
          String(row.text),
          { ...readSource(row.source_json), updatedAt: Number(row.updated_at) },
        ]),
      );
    },
    keepRemembered(call, { entryId, file, words }) {
      writeMeta(db, rememberedKey(call), JSON.stringify({ entryId, file, words }));
    },
    remembered(call) {
      const kept = readMeta(db, rememberedKey(call));
      return kept === undefined ? undefined : (JSON.parse(kept) as RememberedItem);
    },
    forgetRemembered(botId, taskId) {
      const calls = `${REMEMBERED}${botId}/${taskId === undefined ? "" : `${taskId}/`}`;
      db.prepare("DELETE FROM meta WHERE substr(key, 1, length(?1)) = ?1").run(calls);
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

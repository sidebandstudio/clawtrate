// What the record keeps of the notes of a bot that works on another computer (`notes.ts`).
import type { DatabaseSync } from "node:sqlite";

/** A note as the home last took it: the hash it had there, and when the home last saw it so. */
export interface Taken {
  hash: string;
  at: number;
}

/** What the home knows of the notes of a bot that works on another computer. */
export interface NotesTaken {
  /** When all of them were last home, or since when the bot works there; null when not known. */
  at: number | null;
  /**
   * Each note as it was last taken from there, by its name at home. Null for a bot sent there from
   * here: nothing is taken of it.
   */
  notes: Map<string, Taken> | null;
}

export interface NoteRows {
  of(botId: string): NotesTaken | undefined;
  keep(botId: string, taken: NotesTaken): void;
}

export const noteRows = (db: DatabaseSync): NoteRows => ({
  of(botId) {
    const row = db.prepare("SELECT taken_at, notes FROM bot_notes WHERE bot_id = ?").get(botId);
    if (row === undefined) return undefined;
    return {
      at: row.taken_at === null ? null : Number(row.taken_at),
      notes: row.notes === null ? null : new Map(JSON.parse(String(row.notes))),
    };
  },
  keep(botId, { at, notes }) {
    db.prepare(
      `INSERT INTO bot_notes (bot_id, taken_at, notes) VALUES (?, ?, ?)
       ON CONFLICT (bot_id) DO UPDATE SET taken_at = excluded.taken_at, notes = excluded.notes`,
    ).run(botId, at, notes && JSON.stringify([...notes]));
  },
});

/** The bot works on another computer from `at` on: nothing was taken from there yet. */
export const beginNotes = (db: DatabaseSync, botId: string, at: number): void =>
  noteRows(db).keep(botId, { at, notes: null });
/** The bot is home, or gone: its notes are its own again. */
export const forgetNotes = (db: DatabaseSync, botId: string): void =>
  void db.prepare("DELETE FROM bot_notes WHERE bot_id = ?").run(botId);

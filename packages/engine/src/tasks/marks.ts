// Which chats are unread, for whom, and who gave each reaction. The flag on a chat is the original
// owner's, and with no team everyone's. With one, each other person has a row in `unread_chats` for
// a chat that is unread for them: no row means read. News in a chat makes it unread only for the
// person whose chat it is, and what someone does there reads it only for them.
import type { DatabaseSync } from "node:sqlite";
import { openedByTheirs } from "../checkins/unread.ts";
import { readMeta, writeMeta } from "../schema.ts";
import type { Payload } from "../types.ts";

/**
 * Whose a mark or a reaction is, by who sent its command (`speaker`): null for the original owner's,
 * which with no team is everyone's, and undefined for nobody the engine knows.
 */
export function marksOf(team: boolean, speaker: unknown): string | null | undefined {
  if (!team) return null;
  const { owner, person } = (speaker ?? {}) as Payload;
  return owner === true ? null : typeof person === "string" ? person : undefined;
}

const hasTeam = (db: DatabaseSync): boolean =>
  db.prepare("SELECT 1 FROM people LIMIT 1").get() !== undefined;

/** Whose the chat is, as `chatPerson` has it. */
function personOf(db: DatabaseSync, taskId: string): string | null {
  const row = db
    .prepare(
      `SELECT people.id FROM tasks JOIN people ON people.id = tasks.person_id
       WHERE tasks.id = ? AND people.removed_at IS NULL`,
    )
    .get(taskId);
  return row === undefined ? null : String(row.id);
}

const LAST_MARK = "last-unread-mark";

/** The chat read or unread for one person; `markedAt` is when they marked it unread themselves. */
function set(
  db: DatabaseSync,
  taskId: string,
  person: string | null,
  unread: boolean,
  markedAt: number | null,
): void {
  // News alone must not replace a person's mark.
  if (person === null) {
    const news = unread && markedAt === null;
    db.prepare(
      "UPDATE tasks SET unread = ?, marked_unread_at = ? WHERE id = ? AND (unread = 0 OR ?)",
    ).run(unread ? 1 : 0, markedAt, taskId, news ? 0 : 1);
  } else if (unread)
    db.prepare(
      `INSERT INTO unread_chats (person_id, task_id, marked_at) VALUES (?, ?, ?)
       ON CONFLICT (person_id, task_id) DO UPDATE SET marked_at = excluded.marked_at
       WHERE excluded.marked_at IS NOT NULL`,
    ).run(person, taskId, markedAt);
  else
    db.prepare("DELETE FROM unread_chats WHERE person_id = ? AND task_id = ?").run(person, taskId);
}

/**
 * The chat is read for who did something there (`speaker`), and for nobody the engine doesn't know.
 * `at` is when, null where they weren't there themselves.
 */
export function markRead(
  db: DatabaseSync,
  taskId: string,
  speaker: unknown,
  at: number | null,
): void {
  const person = marksOf(hasTeam(db), speaker);
  if (at !== null && person === personOf(db, taskId)) openedByTheirs(db, taskId, at);
  if (person === null) db.prepare("UPDATE tasks SET unread = 0 WHERE id = ?").run(taskId);
  else if (person !== undefined) set(db, taskId, person, false, null);
}

/** Something new in the chat that nobody has read: unread for the person whose chat it is. */
export const markNews = (db: DatabaseSync, taskId: string): void =>
  set(db, taskId, personOf(db, taskId), true, null);

/** A `task.marked` event: the chat as its person marked it at `at`, or the engine did for them. */
export function markAs(
  db: DatabaseSync,
  taskId: string,
  { unread, byPerson, speaker }: Payload,
  at: number,
): void {
  const person = marksOf(hasTeam(db), speaker);
  if (person === undefined) return;
  // The engine's own is for news nobody saw.
  const news = unread === true && byPerson !== true;
  // A read between two marks in the same millisecond must not let the second reuse the first.
  let markedAt: number | null = null;
  if (unread === true && !news) {
    markedAt = Math.max(at, Number(readMeta(db, LAST_MARK) ?? -1) + 1);
    writeMeta(db, LAST_MARK, markedAt);
  }
  set(db, taskId, person, unread === true, markedAt);
  if (!news && person === personOf(db, taskId)) openedByTheirs(db, taskId, at);
}

/** Of someone removed: what is unread in their chats is so for the original owner, and no row stays. */
export function handOverMarks(db: DatabaseSync, person: string): void {
  db.prepare(
    `UPDATE tasks SET unread = 1, marked_unread_at = NULL WHERE unread = 0 AND person_id = ?1
       AND id IN (SELECT task_id FROM unread_chats WHERE person_id = ?1)`,
  ).run(person);
  db.prepare("DELETE FROM unread_chats WHERE person_id = ?").run(person);
}

/** A person's unread chats, by id, each with when they marked it so themselves, else null. */
export const unreadOf = (db: DatabaseSync, person: string): ReadonlyMap<string, number | null> =>
  new Map(
    db
      .prepare("SELECT task_id, marked_at FROM unread_chats WHERE person_id = ?")
      .all(person)
      .map((row) => [String(row.task_id), row.marked_at === null ? null : Number(row.marked_at)]),
  );

/** A reaction as a message keeps it: the emoji alone is the original owner's, or with no team anyone's. */
export type KeptReaction = string | { emoji: string; person: string };

export const emojiOf = (kept: KeptReaction): string =>
  typeof kept === "string" ? kept : kept.emoji;
export const giverOf = (kept: KeptReaction): string | null =>
  typeof kept === "string" ? null : kept.person;

/** The reactions kept on a message's row, in the order they were given. */
export const keptReactions = (json: unknown): KeptReaction[] =>
  json == null ? [] : (JSON.parse(String(json)) as KeptReaction[]);

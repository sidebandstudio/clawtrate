// A deleted bot leaves the shared skills' record (`rows.ts`), so a bot made later under its id gets
// none of its switches, copies or credit. Kept apart, with no imports, for the bots' projection.
import type { DatabaseSync } from "node:sqlite";

/** Where `meta` keeps why each shared skill that isn't as it should be in the bot's folder isn't. */
export const libraryLeftKey = (botId: string): string => `library-left:${botId}`;

/** Where `meta` keeps the bot's own skills that gave way to shared ones of their names (`OwnMove`). */
export const libraryOwnKey = (botId: string): string => `library-own:${botId}`;

/** The rows of switches stay, naming no bot, so a skill's history still counts them. */
export function forgetLibraryBot(db: DatabaseSync, botId: string): void {
  db.prepare("UPDATE library_switches SET bot_id = NULL WHERE bot_id = ?").run(botId);
  db.prepare("DELETE FROM library_copies WHERE bot_id = ?").run(botId);
  for (const key of [libraryLeftKey(botId), libraryOwnKey(botId)]) {
    db.prepare("DELETE FROM meta WHERE key = ?").run(key);
  }
  // A share that was undone still says so, naming no bot: it isn't listed as deleted.
  db.prepare(
    `UPDATE library_versions SET from_turn_id = NULL,
       from_bot_id = CASE change WHEN 'deleted' THEN '' END WHERE from_bot_id = ?`,
  ).run(botId);
}

// The rows of Slack and Discord chats (#4187). Nothing here is on in any release: no command,
// socket or program reaches it. No message, answer or sign-in is kept in them, and nothing here is
// an event of the record or a line of a log.
import type { DatabaseSync } from "node:sqlite";

/**
 * The bot was removed, or its folder is missing or can't be told to be its own: its links end, and
 * with them the chats on them. In the commit that says so, as its row can outlive it: a restored bot,
 * or another under its id, has no link. What was open on them ends as after any unlink, at the next
 * `Chat.sweep`.
 */
export function forgetBotChat(db: DatabaseSync, botId: string): void {
  db.prepare("DELETE FROM chat_links WHERE bot_id = ?").run(botId);
}

/**
 * Ends the links of everyone removed from the team, and the chats on them. The row of a person
 * says so and stays, so this reads the same whenever it is called again.
 */
export function forgetRemovedPeople(db: DatabaseSync): void {
  db.prepare(
    "DELETE FROM chat_links WHERE person_id IN (SELECT id FROM people WHERE removed_at IS NOT NULL)",
  ).run();
}

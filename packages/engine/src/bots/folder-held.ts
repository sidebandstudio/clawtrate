// While a bot's `bot.json` can't be opened, as while another program holds it, nobody can tell whether
// its folder is still its own. Until it can be read again, the bot is kept from its connected accounts
// and its Slack and Discord links, and everything the person gave it stays as it is.
import type { DatabaseSync } from "node:sqlite";
import { readMeta, writeMeta } from "../schema.ts";

const keyOf = (botId: string): string => `folder-held:${botId}`;

/** The event that found the file closed, while it still counts as closed; else undefined. */
export const folderHeld = (db: DatabaseSync, botId: string): string | undefined =>
  readMeta(db, keyOf(botId));

export const keepFolderHeld = (db: DatabaseSync, botId: string, since: number): void =>
  writeMeta(db, keyOf(botId), since);

export const forgetFolderHeld = (db: DatabaseSync, botId: string): void =>
  void db.prepare("DELETE FROM meta WHERE key = ?").run(keyOf(botId));

// Only the folder put away by bot.remove can be deleted. A recursive delete can get as far
// as bot.json before a sharing violation, so keep the folder's identity outside it.
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { readMeta, transaction, writeMeta } from "../schema.ts";
import { madeIdentityOf, sameFolder } from "../subscriptions/home.ts";
import type { BotPurged } from "../wire/frames.ts";
import { codeOf, idAt } from "./files.ts";
import { readRemoved, removedEntry } from "./index.ts";
import { trashFolder, type TrashPlace } from "./trash.ts";

const REMOVED = "removed-folder:";
const PENDING = "purge-folder:";

export function folderId(path: string): string | undefined {
  const found = idAt(path);
  return found?.isDirectory() ? madeIdentityOf(found) : undefined;
}

/** Called in the same commit as the move, Undo or purge. Only a purge can schedule cleanup. */
export function rememberRemoval(db: DatabaseSync, botId: string, identity: string): void {
  writeMeta(db, REMOVED + botId, identity);
}

export function forgetRemoval(db: DatabaseSync, botId: string, retry: boolean): void {
  const key = REMOVED + botId;
  if (retry) {
    const row = db
      .prepare(
        `SELECT b.removed_entry, b.created_at, d.sequence
         FROM bots b LEFT JOIN deleted_bots d
           ON d.bot_id = b.id AND d.bot_sequence = b.bot_sequence AND d.folder = 'kept'
         WHERE b.id = ?`,
      )
      .get(botId);
    const identity = readMeta(db, key);
    if (typeof row?.removed_entry === "string" && identity) {
      const deletion = row.sequence === null ? "" : `/${row.sequence}`;
      writeMeta(db, PENDING + row.removed_entry, `${row.created_at}:${identity}${deletion}`);
    }
  }
  db.prepare("DELETE FROM meta WHERE key = ?").run(key);
}

type Result = Pick<BotPurged, "folder" | "filesLeft">;

interface Target {
  createdAt: number;
  identity: string | undefined;
  // An older removal or an interrupted move. Pin the first folder seen across short retries.
  recover?: { id: string; db: DatabaseSync; seen?: string };
}

function attempt(root: string, entry: string, target: Target, trash?: TrashPlace): Result {
  try {
    if (!idAt(root)?.isDirectory()) return { filesLeft: "changed" };
    const { from, id } = removedEntry(root, entry);
    const found = idAt(from);
    if (!found?.isDirectory()) return { filesLeft: "changed" };
    const { identity, createdAt, recover } = target;
    if (!identity && recover) {
      if (id !== recover.id) return { filesLeft: "changed" };
      recover.seen ??= madeIdentityOf(found);
    }
    const expected = identity ?? recover?.seen;
    if (!expected || !sameFolder(expected, found)) return { filesLeft: "changed" };
    // Only a previously verified folder can survive losing bot.json to a partial delete.
    if (idAt(join(from, "bot.json"))) {
      if (readRemoved(root, entry).createdAt !== createdAt) return { filesLeft: "changed" };
      if (!identity && recover) {
        rememberRemoval(recover.db, id, expected);
        target.identity = expected;
      }
    } else if (!identity) return { filesLeft: "changed" };
    return { folder: trashFolder(from, { name: id, ...(trash && { place: trash }) }) };
  } catch (error) {
    const code = codeOf(error);
    if (code === "not-found" || code === "invalid") return { filesLeft: "changed" };
    // Windows can also report a sharing violation as EPERM, just like a permission refusal.
    return { filesLeft: code === "EBUSY" ? "busy" : "unavailable" };
  }
}

export async function purgeFolder(
  db: DatabaseSync,
  root: string,
  entry: string,
  bot: { id: string; createdAt: number },
  trash?: TrashPlace,
): Promise<Result> {
  const identity = readMeta(db, REMOVED + bot.id);
  const target: Target = {
    createdAt: bot.createdAt,
    identity,
    ...(!identity && { recover: { id: bot.id, db } }),
  };
  let result = attempt(root, entry, target, trash);
  for (const ms of [50, 100, 150]) {
    if (!result.filesLeft || result.filesLeft === "changed") break;
    await delay(ms);
    result = attempt(root, entry, target, trash);
  }
  // Without a verified identity there is nothing safe to retry at startup.
  return target.identity ? result : { filesLeft: "changed" };
}

/** One try per start. Never infer what to delete from the contents of .removed. */
export function finishPurges(db: DatabaseSync, root: string, trash?: TrashPlace): void {
  const pending = db.prepare("SELECT key, value FROM meta WHERE key GLOB ?").all(PENDING + "*");
  for (const { key, value } of pending) {
    const entry = String(key).slice(PENDING.length);
    const [saved = "", deletion] = String(value).split("/");
    const [createdAt, ...identity] = saved.split(":");
    const target = { createdAt: Number(createdAt), identity: identity.join(":") };
    const { folder, filesLeft } = attempt(root, entry, target, trash);
    if (folder || filesLeft === "changed") {
      transaction(db, () => {
        // The bot's id can be in use again. Tell the owner only about this deletion.
        if (folder && deletion)
          db.prepare(
            "UPDATE deleted_bots SET folder = 'gone', told = 0 WHERE sequence = ? AND folder = 'kept'",
          ).run(Number(deletion));
        db.prepare("DELETE FROM meta WHERE key = ?").run(String(key));
      });
    }
  }
}

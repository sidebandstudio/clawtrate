// Only the folder put away by bot.remove can be deleted. A recursive delete can get as far
// as bot.json before a sharing violation, so keep the folder's identity outside it.
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { readMeta, writeMeta } from "../schema.ts";
import type { BotPurged } from "../wire/frames.ts";
import { codeOf, idAt } from "./files.ts";
import { folderIdentity, removedEntry } from "./index.ts";
import { trashFolder, type TrashPlace } from "./trash.ts";

const REMOVED = "removed-folder:";
const PENDING = "purge-folder:";

export function folderId(path: string): string | undefined {
  const found = idAt(path);
  return found?.isDirectory() ? `${found.dev}:${found.ino}:${found.birthtimeNs}` : undefined;
}

/** Called in the same commit as the move, Undo or purge. Only a purge can schedule cleanup. */
export function rememberRemoval(db: DatabaseSync, botId: string, identity: string): void {
  writeMeta(db, REMOVED + botId, identity);
}

export function forgetRemoval(db: DatabaseSync, botId: string, retry: boolean): void {
  const key = REMOVED + botId;
  if (retry) {
    const row = db.prepare("SELECT removed_entry, created_at FROM bots WHERE id = ?").get(botId);
    const identity = readMeta(db, key);
    if (typeof row?.removed_entry === "string" && identity)
      writeMeta(db, PENDING + row.removed_entry, `${row.created_at}:${identity}`);
  }
  db.prepare("DELETE FROM meta WHERE key = ?").run(key);
}

type Result = Pick<BotPurged, "folder" | "filesLeft">;

function attempt(
  root: string,
  entry: string,
  identity: string,
  createdAt: number,
  trash?: TrashPlace,
): Result {
  try {
    if (!idAt(root)?.isDirectory()) return { filesLeft: "changed" };
    const { from, id } = removedEntry(root, entry);
    if (folderId(from) !== identity) return { filesLeft: "changed" };
    // Settings can be gone after the first try. If present they must still name this bot.
    if (idAt(join(from, "bot.json"))) {
      const owner = folderIdentity(join(root, ".removed"), { id, createdAt }, entry);
      if (owner === "missing") return { filesLeft: "changed" };
      if (owner !== "own") return { filesLeft: "unavailable" };
    } else if (identity.endsWith(":0")) {
      // Without a birth time an inode alone could have been reused.
      return { filesLeft: "changed" };
    }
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
  let identity = readMeta(db, REMOVED + bot.id);
  if (!identity) {
    // A removal made before the record kept folder ids, or recovered after an interrupted move.
    try {
      if (!idAt(root)?.isDirectory()) return { filesLeft: "changed" };
      const { from, id } = removedEntry(root, entry);
      identity = folderId(from);
      if (
        !identity ||
        id !== bot.id ||
        folderIdentity(join(root, ".removed"), bot, entry) !== "own"
      )
        return { filesLeft: "changed" };
    } catch {
      return { filesLeft: "changed" };
    }
    rememberRemoval(db, bot.id, identity);
  }
  let result = attempt(root, entry, identity, bot.createdAt, trash);
  for (const ms of [50, 100, 150]) {
    if (!result.filesLeft || result.filesLeft === "changed") break;
    await delay(ms);
    result = attempt(root, entry, identity, bot.createdAt, trash);
  }
  return result;
}

/** One try per start. Never infer what to delete from the contents of .removed. */
export function finishPurges(db: DatabaseSync, root: string, trash?: TrashPlace): void {
  const pending = db.prepare("SELECT key, value FROM meta WHERE key GLOB ?").all(PENDING + "*");
  for (const { key, value } of pending) {
    const entry = String(key).slice(PENDING.length);
    const [createdAt, ...identity] = String(value).split(":");
    const { filesLeft } = attempt(root, entry, identity.join(":"), Number(createdAt), trash);
    if (!filesLeft || filesLeft === "changed")
      db.prepare("DELETE FROM meta WHERE key = ?").run(String(key));
  }
}

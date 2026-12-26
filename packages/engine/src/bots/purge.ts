// Only the folder put away by bot.remove can be deleted. A recursive delete can get as far
// as bot.json before a sharing violation, so keep the folder's identity outside it.
import { randomUUID } from "node:crypto";
import { rmdirSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { readMeta, transaction, writeMeta } from "../schema.ts";
import { madeIdentityOf, sameFolder } from "../subscriptions/home.ts";
import type { StoredEvent } from "../types.ts";
import type { BotPurged } from "../wire/frames.ts";
import { recordDeletion, type Deletion } from "./deleted.ts";
import { codeOf, idAt } from "./files.ts";
import { readRemoved, removedEntry } from "./index.ts";
import { trashFolder, type TrashPlace } from "./trash.ts";

const REMOVED = "removed-folder:";
const PENDING = "purge-folder:";
// A notice identifies one deletion, never the path or the file number used to retry it.
const LEFT = "purge-left:";

export function folderId(path: string): string | undefined {
  const found = idAt(path);
  return found?.isDirectory() ? madeIdentityOf(found) : undefined;
}

/** Called in the same commit as the move, Undo or purge. Only a purge can schedule cleanup. */
export function rememberRemoval(db: DatabaseSync, botId: string, identity: string): void {
  writeMeta(db, REMOVED + botId, identity);
}

interface Removal {
  identity: string | undefined;
  parents?: string;
}

function savedRemoval(db: DatabaseSync, key: string): Removal {
  const value = readMeta(db, key);
  return value?.startsWith("{") ? JSON.parse(value) : { identity: value };
}

export function forgetRemoval(db: DatabaseSync, botId: string, purge?: StoredEvent): void {
  const key = REMOVED + botId;
  const filesLeft = purge?.payload.filesLeft;
  if (purge && (filesLeft === "busy" || filesLeft === "unavailable" || filesLeft === "changed")) {
    const row = db
      .prepare("SELECT name, removed_entry, created_at FROM bots WHERE id = ?")
      .get(botId);
    const ref = String(purge.sequence);
    writeMeta(db, LEFT + ref, JSON.stringify({ name: row?.name, at: purge.occurredAt, filesLeft }));
    const { identity, parents } = savedRemoval(db, key);
    if (filesLeft !== "changed" && typeof row?.removed_entry === "string" && identity) {
      // Use the purge's own sequence so an owner who saw the removal hears of completion too.
      const { sequence, occurredAt, payload } = purge;
      const deletion = payload.deletion && { sequence, occurredAt, payload: payload.deletion };
      writeMeta(
        db,
        PENDING + row.removed_entry,
        JSON.stringify({ ref, createdAt: row.created_at, identity, parents, deletion }),
      );
    }
  }
  db.prepare("DELETE FROM meta WHERE key = ?").run(key);
}

type Result = Pick<BotPurged, "folder" | "filesLeft">;

interface Target extends Removal {
  createdAt: number;
  // An older removal or an interrupted move. Pin the first folder seen across short retries.
  recover?: { id: string; seen?: string };
}

function parentIds(root: string): string | undefined {
  const bots = folderId(root);
  if (!bots) return undefined;
  const removed = folderId(join(root, ".removed"));
  return removed && `${bots}/${removed}`;
}

function attempt(
  root: string,
  entry: string,
  target: Target,
  trash: TrashPlace | undefined,
  save: (verified: { identity: string; parents: string }) => void,
): Result {
  try {
    const parents = parentIds(root);
    if (!parents || (target.parents && parents !== target.parents)) return { filesLeft: "changed" };
    let moved;
    try {
      moved = removedEntry(root, entry);
    } catch (error) {
      // Only a valid name missing under the same real parents confirms a finished deletion.
      // A link or a file in its place also raises not-found, but lstat still sees it.
      if (
        codeOf(error) === "not-found" &&
        target.parents &&
        target.identity &&
        !idAt(join(root, ".removed", entry)) &&
        parentIds(root) === parents
      )
        return { folder: "deleted" };
      throw error;
    }
    const { from, id } = moved;
    const found = idAt(from);
    if (!found?.isDirectory()) return { filesLeft: "changed" };
    const { identity, createdAt, recover } = target;
    if (!identity && recover) {
      if (id !== recover.id) return { filesLeft: "changed" };
      recover.seen ??= madeIdentityOf(found);
    }
    const expected = identity ?? recover?.seen;
    // Where neither lookup has a birth time, require the saved file number and the bot's
    // own settings on every attempt. Never infer the original number from a recovered move.
    const noBirth = found.birthtimeNs === 0n && identity === madeIdentityOf(found);
    if (!expected || found.ino === 0n || (!noBirth && !sameFolder(expected, found)))
      return { filesLeft: "changed" };
    // Only a previously verified folder with a birth time can lose bot.json and still have files removed.
    const settings = idAt(join(from, "bot.json"));
    if (settings) {
      if (readRemoved(root, entry).createdAt !== createdAt) return { filesLeft: "changed" };
    } else if (!identity) return { filesLeft: "changed" };
    // A crash after the move or unlink can leave only the parents for replay to verify.
    if (!identity || !target.parents) {
      save({ identity: expected, parents });
      target.identity = expected;
      target.parents = parents;
    }
    if (!settings && noBirth) {
      // The last unlink succeeded but the directory itself may have been busy. Without
      // settings we can only remove the empty directory, never its contents or move it.
      try {
        rmdirSync(from);
        return { folder: "deleted" };
      } catch (error) {
        const code = codeOf(error);
        if (code === "ENOTEMPTY" || code === "EEXIST") return { filesLeft: "changed" };
        throw error;
      }
    }
    return {
      folder: trashFolder(from, {
        name: id,
        settingsLast: noBirth,
        ...(trash && { place: trash }),
      }),
    };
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
  const key = REMOVED + bot.id;
  const saved = savedRemoval(db, key);
  const target: Target = {
    createdAt: bot.createdAt,
    ...saved,
    ...(!saved.identity && { recover: { id: bot.id } }),
  };
  const run = () =>
    attempt(root, entry, target, trash, (verified) => writeMeta(db, key, JSON.stringify(verified)));
  let result = run();
  for (const ms of [50, 100, 150]) {
    if (!result.filesLeft || result.filesLeft === "changed") break;
    await delay(ms);
    result = run();
  }
  // Without a verified identity there is nothing safe to retry at startup.
  return target.identity ? result : { filesLeft: "changed" };
}

interface PendingPurge extends Removal {
  createdAt: number;
  deletion?: Deletion;
  ref?: string;
}

function pendingPurge(value: string): PendingPurge {
  if (value.startsWith("{")) return JSON.parse(value);
  // Older entries identify the folder but not who requested permanent deletion.
  const [saved = ""] = value.split("/");
  const [createdAt, ...identity] = saved.split(":");
  return { createdAt: Number(createdAt), identity: identity.join(":") };
}

/** One try per start. Never infer what to delete from the contents of .removed. */
export function finishPurges(db: DatabaseSync, root: string, trash?: TrashPlace): void {
  const pending = db.prepare("SELECT key, value FROM meta WHERE key GLOB ?").all(PENDING + "*");
  for (const { key, value } of pending) {
    const entry = String(key).slice(PENDING.length);
    const target = pendingPurge(String(value));
    const { folder, filesLeft } = attempt(root, entry, target, trash, (verified) =>
      writeMeta(db, String(key), JSON.stringify({ ...target, ...verified })),
    );
    transaction(db, () => {
      if (folder) {
        if (target.deletion) recordDeletion(db, target.deletion);
        if (target.ref) db.prepare("DELETE FROM meta WHERE key = ?").run(LEFT + target.ref);
      } else {
        // Older retries have no notice yet. Give them a stable reference without naming a path.
        const ref = target.ref ?? randomUUID();
        const previous = readMeta(db, LEFT + ref);
        writeMeta(
          db,
          LEFT + ref,
          JSON.stringify({
            name: target.deletion?.payload.name,
            at: target.deletion?.occurredAt,
            ...(previous && JSON.parse(previous)),
            filesLeft,
          }),
        );
        if (filesLeft !== "changed") {
          if (!target.ref) writeMeta(db, String(key), JSON.stringify({ ...target, ref }));
          return;
        }
      }
      // Once ownership is in doubt, even seeing the original folder again cannot restart cleanup.
      db.prepare("DELETE FROM meta WHERE key = ?").run(String(key));
    });
  }
}

// Only the folder put away by bot.remove can be deleted. A recursive delete can get as far
// as bot.json before a sharing violation, so keep the folder's identity outside it.
import { randomUUID } from "node:crypto";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { readMeta, transaction, writeMeta } from "../schema.ts";
import { madeIdentityOf, sameFolder } from "../subscriptions/home.ts";
import type { StoredEvent } from "../types.ts";
import type { BotPurged } from "../wire/frames.ts";
import { recordDeletion, type Deletion } from "./deleted.ts";
import { asMessage, BotError, codeOf, FILE_HELD, idAt } from "./files.ts";
import { readRemoved, removedEntry } from "./index.ts";
import { trashFolder, type TrashPlace } from "./trash.ts";

const REMOVED = "removed-folder:";
const PENDING = "purge-folder:";
// A notice identifies one deletion, never the path or the file number used to retry it.
const LEFT = "purge-left:";

const RETRY_MS = [50, 100, 150];

/** What this process saw deleted to the end, by its folder in `.removed` and its notice. */
const finished = new WeakMap<DatabaseSync, Set<string>>();

function nowFinished(db: DatabaseSync, ...ids: (string | undefined)[]): void {
  const known = finished.get(db) ?? new Set();
  finished.set(db, known);
  for (const id of ids) if (id !== undefined) known.add(id);
}

export function folderId(path: string): string | undefined {
  const found = idAt(path);
  return found?.isDirectory() ? madeIdentityOf(found) : undefined;
}

/** Called in the same commit as the move, Undo or purge. Only a purge can schedule cleanup. */
export function rememberRemoval(
  db: DatabaseSync,
  root: string | undefined,
  botId: string,
  identity: string,
): void {
  let parents: string | undefined;
  try {
    if (root !== undefined) parents = parentIds(root);
  } catch {
    // Nothing is known of the parents then, and the purge looks at them itself.
  }
  writeMeta(db, REMOVED + botId, parents ? JSON.stringify({ identity, parents }) : identity);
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
    const at = purge.occurredAt;
    const entry = row?.removed_entry ?? undefined;
    writeMeta(
      db,
      LEFT + ref,
      JSON.stringify({ name: row?.name, at, triedAt: at, filesLeft, entry }),
    );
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

export type Result = Pick<BotPurged, "folder" | "filesLeft">;

interface Target extends Removal {
  createdAt: number;
  // An older removal or an interrupted move. Pin the first folder seen across short retries.
  recover?: { id: string; seen?: string };
}

/** Not there now, as on a disk that isn't connected yet. Something else in its place isn't that. */
export const parentsGone = (root: string): boolean => !idAt(root) || !idAt(join(root, ".removed"));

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
    if (!parents && parentsGone(root)) return { filesLeft: "unavailable" };
    if (!parents || (target.parents && parents !== target.parents)) return { filesLeft: "changed" };
    let moved;
    try {
      moved = removedEntry(root, entry);
    } catch (error) {
      // A missing entry under the same parents confirms completion, but not where it went.
      // A link or a file in its place also raises not-found, but lstat still sees it.
      if (
        codeOf(error) === "not-found" &&
        target.parents &&
        target.identity &&
        !idAt(join(root, ".removed", entry)) &&
        parentIds(root) === parents
      )
        return {};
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
    else if (noBirth) {
      // After the last unlink the file number could already belong to another directory.
      // Check for remaining files without removing or moving the directory itself.
      if (target.parents && readdirSync(from).length === 0 && parentIds(root) === parents)
        return {};
      return { filesLeft: "changed" };
    }
    // A crash after the move or unlink can leave only the parents for replay to verify.
    if (!identity || !target.parents) {
      save({ identity: expected, parents });
      target.identity = expected;
      target.parents = parents;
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
    if (code === "not-found" && parentsGone(root)) return { filesLeft: "unavailable" };
    if (code === "not-found" || code === "invalid") return { filesLeft: "changed" };
    // Windows can also report a sharing violation as EPERM, just like a permission refusal.
    const busy =
      code === "EBUSY" || (error instanceof BotError && error.message === asMessage(FILE_HELD));
    return { filesLeft: busy ? "busy" : "unavailable" };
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
  for (const ms of RETRY_MS) {
    if (!result.filesLeft || result.filesLeft === "changed") break;
    await delay(ms);
    result = run();
  }
  // Without a verified identity there is nothing safe to retry at startup.
  if (!target.identity) return { filesLeft: "changed" };
  if (!result.filesLeft) nowFinished(db, entry);
  return result;
}

interface PendingPurge extends Removal {
  createdAt: number;
  deletion?: Deletion;
  ref?: string;
  /** The person dismissed its notice: cleanup goes on, and says nothing any more. */
  dismissed?: true;
}

function pendingPurge(value: string): PendingPurge {
  if (value.startsWith("{")) return JSON.parse(value);
  // Older entries identify the folder but not who requested permanent deletion.
  const [saved = ""] = value.split("/");
  const [createdAt, ...identity] = saved.split(":");
  return { createdAt: Number(createdAt), identity: identity.join(":") };
}

/** One try at a pending purge, and what it came to, kept with it. */
function finishPurge(
  db: DatabaseSync,
  root: string,
  key: string,
  now: number,
  trash?: TrashPlace,
): Result {
  const value = readMeta(db, key);
  if (value === undefined) return {};
  const entry = key.slice(PENDING.length);
  const target = pendingPurge(value);
  const result = attempt(root, entry, target, trash, (verified) =>
    writeMeta(db, key, JSON.stringify({ ...target, ...verified })),
  );
  const { filesLeft } = result;
  transaction(db, () => {
    if (!filesLeft) {
      if (target.deletion) recordDeletion(db, target.deletion);
      if (target.ref) db.prepare("DELETE FROM meta WHERE key = ?").run(LEFT + target.ref);
    } else {
      // Older retries have no notice yet. Give them a stable reference without naming a path.
      const ref = target.ref ?? randomUUID();
      if (!target.dismissed) {
        const previous = readMeta(db, LEFT + ref);
        writeMeta(
          db,
          LEFT + ref,
          JSON.stringify({
            name: target.deletion?.payload.name,
            at: target.deletion?.occurredAt,
            ...(previous && JSON.parse(previous)),
            entry,
            triedAt: now,
            filesLeft,
          }),
        );
      }
      if (filesLeft !== "changed") {
        if (!target.ref) writeMeta(db, key, JSON.stringify({ ...target, ref }));
        return;
      }
    }
    // Once ownership is in doubt, even seeing the original folder again cannot restart cleanup.
    db.prepare("DELETE FROM meta WHERE key = ?").run(key);
  });
  if (!filesLeft) nowFinished(db, entry, target.ref);
  return result;
}

const pendingKeys = (db: DatabaseSync): string[] =>
  db
    .prepare("SELECT key FROM meta WHERE key GLOB ?")
    .all(PENDING + "*")
    .map(({ key }) => String(key));

/** One try per start. Never infer what to delete from the contents of .removed. */
export function finishPurges(
  db: DatabaseSync,
  root: string,
  now: number,
  trash?: TrashPlace,
): void {
  for (const key of pendingKeys(db)) finishPurge(db, root, key, now, trash);
}

const pendingOf = (db: DatabaseSync, ref: string): string | undefined =>
  pendingKeys(db).find((key) => pendingPurge(readMeta(db, key)!).ref === ref);

/**
 * The person pressed Delete on the notice `ref`: the same checks as at a start, tried briefly.
 * Undefined where nothing here tells of that deletion any more, as once its notice was dismissed.
 */
export async function retryPurge(
  db: DatabaseSync,
  root: string,
  ref: string,
  now: () => number,
  trash?: TrashPlace,
): Promise<Result | undefined> {
  let result: Result | undefined;
  for (const ms of [0, ...RETRY_MS]) {
    if (ms > 0) await delay(ms);
    const key = pendingOf(db, ref);
    // Given up on, which its notice says, or finished meanwhile.
    if (key === undefined) {
      const filesLeft = leftOf(readMeta(db, LEFT + ref))?.filesLeft;
      if (filesLeft) return { filesLeft };
      return finished.get(db)?.has(ref) ? {} : undefined;
    }
    result = finishPurge(db, root, key, now(), trash);
    if (!result.filesLeft || result.filesLeft === "changed") break;
  }
  return result;
}

export interface PurgeLeft {
  ref: string;
  name?: string;
  at?: number;
  triedAt?: number;
  entry?: string;
  filesLeft: NonNullable<Result["filesLeft"]>;
}

const leftOf = (value: string | undefined): Omit<PurgeLeft, "ref"> | undefined =>
  value === undefined ? undefined : JSON.parse(value);

/** What a permanent deletion left on this computer. */
export const purgesLeft = (db: DatabaseSync): PurgeLeft[] =>
  db
    .prepare("SELECT key, value FROM meta WHERE key GLOB ?")
    .all(LEFT + "*")
    .map(({ key, value }) => ({
      ref: String(key).slice(LEFT.length),
      ...leftOf(String(value))!,
    }));

/** The bot's name goes with the notice. Files still there are tried again at each start, quietly. */
export function dismissPurge(db: DatabaseSync, ref: string): void {
  transaction(db, () => {
    db.prepare("DELETE FROM meta WHERE key = ?").run(LEFT + ref);
    const key = pendingOf(db, ref);
    if (key === undefined) return;
    writeMeta(db, key, JSON.stringify({ ...pendingPurge(readMeta(db, key)!), dismissed: true }));
  });
}

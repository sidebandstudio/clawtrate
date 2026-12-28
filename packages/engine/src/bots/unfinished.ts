// The permanent deletions that didn't finish, for the people who may delete a bot: read, tried again
// at their press, or dismissed (`bots.unfinished`). Most have only the notice `purge.ts` keeps. One
// from before those has its bot still in the record as removed, with its chats and its folder.
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { Caller } from "../devices/devices.ts";
import type { EngineRecord } from "../record.ts";
import { readMeta, writeMeta } from "../schema.ts";
import type { Payload } from "../types.ts";
import type { BotPurged, UnfinishedDeletion } from "../wire/frames.ts";
import { REPORT_ID_PREFIX } from "../worker.ts";
import { idAt } from "./files.ts";
import { botWorkWaitingSql } from "./record.ts";
import { dismissPurge, parentsGone, purgesLeft, type Result } from "./purge.ts";
import { hasTrash, type TrashPlace } from "./trash.ts";

const DISMISSED = "purge-dismissed:";
const DELETING = "It's being deleted.";
const UNLISTED = "It isn't on this list any more, and nothing was deleted.";
/** How often a press looks whether the work it asked for ended without a word. */
const LOOK_MS = 500;

/**
 * The removed bots whose permanent deletion failed. Only their Undo, that deletion or work that
 * waited or ran while the bot was removed can leave a removed bot a failure, so the deletion was
 * asked for when neither other can be: jobs keep their kind and order for good, but not their bot.
 * Where that can't be told, as after an Undo of any bot since, nothing is said.
 */
export function failedPurges(db: DatabaseSync): { id: string; name: string; entry: string }[] {
  return db
    .prepare(
      `WITH removal AS (
         SELECT bots.id, bots.name, bots.removed_entry AS entry, effects.rowid AS job,
           report.result_sequence AS removed_at, COUNT(*) AS jobs
         FROM bots
         JOIN effects ON effects.kind = 'bot.remove' AND effects.status = 'succeeded'
           AND bots.removed_entry = bots.id || '-' || effects.created_at
         JOIN receipts AS report ON report.command_id = ? || effects.effect_id
         WHERE bots.status = 'removed' AND bots.failure IS NOT NULL AND bots.pending = 0
         GROUP BY bots.id)
       SELECT id, name, entry FROM removal
       WHERE jobs = 1
         AND EXISTS (SELECT 1 FROM effects
           WHERE kind = 'bot.purge' AND status = 'succeeded' AND effects.rowid > job)
         AND NOT EXISTS (SELECT 1 FROM effects WHERE kind = 'bot.restore' AND effects.rowid > job)
         AND NOT EXISTS (SELECT 1 FROM effects
           JOIN receipts AS asked ON asked.command_id = effects.command_id
           JOIN receipts AS late ON late.command_id = ? || effects.effect_id
           WHERE effects.kind LIKE 'bot.%' AND effects.rowid <> job
             AND asked.result_sequence < removed_at AND late.result_sequence >= removed_at)
       ORDER BY job`,
    )
    .all(REPORT_ID_PREFIX, REPORT_ID_PREFIX)
    .map(({ id, name, entry }) => ({ id: String(id), name: String(name), entry: String(entry) }));
}

/**
 * Whether the removed bot `id` was asked to be deleted for good since, and wasn't: some of its files
 * can be gone. The events say whose each job was, so an Undo of another bot hides none of these.
 */
export function deletionFailed(db: DatabaseSync, id: string): boolean {
  if (failedPurges(db).some((each) => each.id === id)) return true;
  const asked = db
    .prepare(
      `SELECT 1 FROM bots
       JOIN effects AS removal ON removal.kind = 'bot.remove'
         AND bots.removed_entry = bots.id || '-' || removal.created_at
       JOIN effects AS purge ON purge.kind = 'bot.purge' AND purge.rowid > removal.rowid
       JOIN events ON events.command_id = purge.command_id AND events.kind = 'bot.requested'
         AND json_extract(events.payload_json, '$.botId') = bots.id
       WHERE bots.id = ? AND bots.status = 'removed'
         AND (purge.status = 'failed' OR (purge.status = 'succeeded' AND bots.failure IS NOT NULL))`,
    )
    .get(id);
  return asked !== undefined;
}

/** What became of a bot that isn't listed by `entry` any more; undefined where nothing is left. */
export function unlisted(
  db: DatabaseSync,
  entry: string,
): { value: Result } | { refused: string } | undefined {
  const row = db
    .prepare(
      `SELECT ${botWorkWaitingSql("bots.id", "bot.purge")} AS deleting FROM bots
       WHERE removed_entry = ?`,
    )
    .get(entry);
  if (row !== undefined) return { refused: row.deleting === 1 ? DELETING : UNLISTED };
  // Its bot went with another press, which left files under an id of their own.
  const left = purgesLeft(db).find((each) => each.entry === entry);
  return left && { value: { filesLeft: left.filesLeft } };
}

/**
 * Deletes one at the person's press. A bot still in the record goes as any other deleted for good,
 * and what is answered is what came of it.
 */
export async function deleteUnfinished(
  options: { record: EngineRecord; botsRoot: string; trash?: TrashPlace; now: () => number },
  id: string,
  from: Caller["from"],
): Promise<{ value: Result } | { refused: string }> {
  const { record, botsRoot, trash, now } = options;
  const botId = record.unfinishedDeletions(botsRoot).find((each) => each.id === id)?.botId;
  if (botId === undefined) {
    const became = record.unlistedDeletion(id);
    if (became) return became;
    const value = await record.retryPurge(botsRoot, id, now, trash);
    return value ? { value } : { refused: UNLISTED };
  }
  const { promise, resolve } = Promise.withResolvers<Result | "failed" | "unsaid">();
  const stop = record.subscribe(({ kind, payload }) => {
    if (payload.botId !== botId) return;
    if (kind === "bot.purged") {
      const { folder, filesLeft } = payload as unknown as BotPurged;
      resolve({ ...(folder && { folder }), ...(filesLeft && { filesLeft }) });
    }
    if (kind === "bot.settled") resolve("failed");
  });
  const command = `unfinished:${randomUUID()}`;
  let look: ReturnType<typeof setInterval> | undefined;
  try {
    const { receipt } = record.commit({
      id: command,
      kind: "bot.purge",
      payload: { botId },
      at: now(),
      ...(from && { from }),
    });
    if (receipt.error !== null) return { refused: receipt.error };
    // The record may not take the report of that work: it ends then, and no event says so.
    look = setInterval(() => {
      if (!record.workWaits(command)) resolve("unsaid");
    }, LOOK_MS);
    const result = await promise;
    if (typeof result !== "string") return { value: result };
    if (result === "unsaid") {
      // Reported here instead, so the bot is listed again and can be tried again.
      const payload = { botId, work: "purge", ok: false, failure: "unavailable" };
      const report = () =>
        void record.commit({ id: `${command}:end`, kind: "bot.settle", payload, at: now() });
      try {
        report();
      } catch {
        record.retryLater(report);
      }
    }
    return { refused: "The bot couldn't be deleted. Try again." };
  } finally {
    clearInterval(look);
    stop();
  }
}

/** `bots.unfinished`: the oldest first. */
export function unfinishedDeletions(db: DatabaseSync, root: string): UnfinishedDeletion[] {
  // The folder it is in, while something is there, else what isn't.
  const placeOf = (entry: string | undefined): Pick<UnfinishedDeletion, "path" | "missing"> => {
    if (entry === undefined) return {};
    const path = join(root, ".removed", entry);
    try {
      if (parentsGone(root)) return { missing: "bots" };
      return idAt(path) === undefined ? { missing: "folder" } : { path };
    } catch {
      return { path };
    }
  };
  return [
    ...failedPurges(db)
      .filter(({ entry }) => readMeta(db, DISMISSED + entry) === undefined)
      .map(({ id, name, entry }) => ({ id: entry, name, botId: id, ...placeOf(entry) })),
    ...purgesLeft(db).map(({ ref, name, entry, filesLeft, triedAt }) => ({
      id: ref,
      filesLeft,
      ...(name !== undefined && { name }),
      ...(triedAt !== undefined && { triedAt }),
      ...placeOf(entry),
    })),
  ];
}

/** It is shown no more. A bot still in the record stays there, with its chats and its files. */
export function dismissUnfinished(db: DatabaseSync, id: string): void {
  if (failedPurges(db).some(({ entry }) => entry === id)) writeMeta(db, DISMISSED + id, 1);
  else dismissPurge(db, id);
}

/** What answers these for the engine: one that is nobody's yet may delete no bot, so it sees none. */
export function unfinishedRequests(options: {
  record: EngineRecord;
  botsRoot: string;
  trash?: TrashPlace;
  now: () => number;
  /** Ends once a start has tried again what was left, or has waited long enough to: then it lists. */
  settled?: Promise<void>;
}) {
  const { record, botsRoot, trash } = options;
  /** Those a press here deletes now. One still in the record is in no list meanwhile. */
  const deleting = new Map<string, UnfinishedDeletion | undefined>();
  const list = (): UnfinishedDeletion[] => {
    const left = record.unfinishedDeletions(botsRoot);
    const gone = [...deleting.values()].filter(
      (each) => each !== undefined && left.every(({ id }) => id !== each.id),
    ) as UnfinishedDeletion[];
    return [...gone, ...left].map((each) => ({
      ...each,
      ...(each.botId !== undefined && hasTrash(trash) && { trash: true as const }),
      ...(deleting.has(each.id) && { deleting: true as const }),
    }));
  };
  const idOf = ({ id }: Payload) => (typeof id === "string" ? id : "");
  return {
    readers: {
      "bots.unfinished": async (_payload: Payload, _signal?: AbortSignal, caller?: Caller) => {
        await options.settled;
        return { value: caller?.role === "unassigned" ? [] : list() };
      },
    },
    callers: {
      "bots.unfinished.delete": async (
        payload: Payload,
        _signal?: AbortSignal,
        caller?: Caller,
      ) => {
        const id = idOf(payload);
        if (deleting.has(id)) return { refused: DELETING };
        const [asked] = record.unfinishedDeletions(botsRoot).filter((each) => each.id === id);
        deleting.set(id, asked?.botId === undefined ? undefined : asked);
        try {
          return await deleteUnfinished(options, id, caller?.from);
        } finally {
          deleting.delete(id);
        }
      },
      "bots.unfinished.dismiss": async (payload: Payload) => {
        if (deleting.has(idOf(payload))) return { refused: DELETING };
        record.dismissUnfinished(idOf(payload));
        return { value: null };
      },
    },
  };
}

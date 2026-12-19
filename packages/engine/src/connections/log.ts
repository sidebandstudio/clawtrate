import type { DatabaseSync } from "node:sqlite";
import type { Reader } from "../types.ts";
import type { ConnectionAccess } from "../wire/frames.ts";
import { isCapability } from "./record.ts";

const RETENTION_MS = 30 * 86_400_000;
const MAX_ENTRIES = 1000;
const PAGE = 100;

export function pruneAccess(db: DatabaseSync, now: number): void {
  db.prepare("DELETE FROM connection_log WHERE occurred_at < ?").run(now - RETENTION_MS);
}

/** Kept apart from the event stream so a pruned entry has no second copy. */
export function appendAccess(db: DatabaseSync, access: ConnectionAccess): void {
  const { connectionId, botId, capability, outcome, count, itemIds } = access;
  if (
    typeof botId !== "string" ||
    typeof connectionId !== "string" ||
    !isCapability(capability) ||
    !["ok", "blocked", "asked", "denied", "failed"].includes(outcome) ||
    !Number.isSafeInteger(count) ||
    count < 0 ||
    !Array.isArray(itemIds) ||
    itemIds.length > 50 ||
    itemIds.length > count ||
    !db.prepare("SELECT 1 FROM bots WHERE id = ?").get(botId)
  )
    throw new Error("Invalid account access.");
  const ids = [...itemIds];
  if (!ids.every((id) => typeof id === "string" && /^[a-zA-Z0-9_-]{1,256}$/.test(id)))
    throw new Error("Invalid account item id.");
  const now = Date.now();
  db.prepare(`INSERT INTO connection_log
    (connection_id, bot_id, capability, outcome, occurred_at, item_count, item_ids_json)
    VALUES (?, ?, ?, ?, ?, ?, ?)`).run(
    connectionId,
    botId,
    capability,
    outcome,
    now,
    count,
    JSON.stringify(ids),
  );
  pruneAccess(db, now);
  db.prepare(`DELETE FROM connection_log WHERE id <=
    (SELECT id FROM connection_log ORDER BY id DESC LIMIT 1 OFFSET ?)`).run(MAX_ENTRIES);
}

export const readAccess: Reader = (db, { connectionId, before }) => {
  if (
    typeof connectionId !== "string" ||
    (before !== undefined &&
      (typeof before !== "number" || !Number.isSafeInteger(before) || before < 1)) ||
    !db.prepare("SELECT 1 FROM connections WHERE id = ?").get(connectionId)
  )
    return { refused: "Invalid account log request." };
  const rows = db
    .prepare(`SELECT * FROM connection_log WHERE connection_id = ? AND id < ?
    AND occurred_at >= ? ORDER BY id DESC LIMIT ?`)
    .all(connectionId, before ?? Number.MAX_SAFE_INTEGER, Date.now() - RETENTION_MS, PAGE + 1);
  const entries = rows.slice(0, PAGE).map((row) => ({
    id: Number(row.id),
    connectionId,
    at: Number(row.occurred_at),
    botId: String(row.bot_id),
    capability: row.capability,
    outcome: row.outcome,
    count: Number(row.item_count),
    itemIds: JSON.parse(String(row.item_ids_json)) as string[],
  }));
  return { value: { entries, ...(rows.length > PAGE && { before: entries.at(-1)!.id }) } };
};

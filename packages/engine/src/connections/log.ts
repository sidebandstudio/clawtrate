import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { Reader } from "../types.ts";
import type { ConnectionAccess } from "../wire/frames.ts";
import { isCapability } from "./record.ts";

const RETENTION_MS = 30 * 86_400_000;
const MAX_ENTRIES = 1000;
const PAGE = 100;

/** Only engine-issued references can reach the log. An external identifier stays outside it. */
export class ConnectionItem {
  readonly #id = randomUUID();

  static idOf(item: ConnectionItem): string {
    return item.#id;
  }
}

export type AccessReport = Omit<
  ConnectionAccess,
  "id" | "at" | "agent" | "botSequence" | "itemIds"
> & {
  itemIds: readonly ConnectionItem[];
};

export function pruneAccess(db: DatabaseSync, now: number): void {
  db.prepare("DELETE FROM connection_log WHERE occurred_at < ?").run(now - RETENTION_MS);
}

/** Kept apart from the event stream so a pruned entry has no second copy. */
export function appendAccess(db: DatabaseSync, access: AccessReport): void {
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
    itemIds.length > count
  )
    throw new Error("Invalid account access.");
  const actor = db.prepare("SELECT bot_sequence, agent FROM bots WHERE id = ?").get(botId);
  if (!actor) throw new Error("Unknown bot.");
  const ids = Array.from(itemIds, ConnectionItem.idOf);
  const now = Date.now();
  db.prepare(`INSERT INTO connection_log
    (connection_id, bot_id, bot_sequence, agent, capability, outcome, occurred_at, item_count, item_ids_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    connectionId,
    botId,
    Number(actor.bot_sequence),
    String(actor.agent),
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

/** At most one timer per open record, only while there is history to expire. */
export function expireAccess(db: DatabaseSync) {
  let timer: NodeJS.Timeout | undefined;
  function schedule() {
    if (timer) return;
    const oldest = db.prepare("SELECT MIN(occurred_at) AS at FROM connection_log").get()?.at;
    if (oldest == null) return;
    // A 30-day wait exceeds the platform's maximum timeout.
    const delay = Math.min(
      2_147_483_647,
      Math.max(1, Number(oldest) + RETENTION_MS + 1 - Date.now()),
    );
    timer = setTimeout(() => {
      timer = undefined;
      if (!db.isOpen) return;
      pruneAccess(db, Date.now());
      schedule();
    }, delay).unref();
  }
  pruneAccess(db, Date.now());
  schedule();
  return { schedule, close: () => clearTimeout(timer) };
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
  const entries: ConnectionAccess[] = rows.slice(0, PAGE).map((row) => ({
    id: Number(row.id),
    connectionId,
    at: Number(row.occurred_at),
    botId: String(row.bot_id),
    botSequence: Number(row.bot_sequence),
    agent: row.agent as ConnectionAccess["agent"],
    capability: row.capability as ConnectionAccess["capability"],
    outcome: row.outcome as ConnectionAccess["outcome"],
    count: Number(row.item_count),
    itemIds: JSON.parse(String(row.item_ids_json)) as string[],
  }));
  return { value: { entries, ...(rows.length > PAGE && { before: entries.at(-1)!.id }) } };
};

// The late answers a run had no room for beside those it was given (`fitLateReplies`): their ids, kept
// by the run's message, as its next try has the same one. They wait for a later run, and their words
// count in this one too, as that one can go on in the same session.
import type { DatabaseSync } from "node:sqlite";
import { readMeta, writeMeta } from "../schema.ts";

export const LEFT_OUT = "left-out:";

/** The ids left out of the runs of the message `messageId`, SQL for `IN`. */
export const leftOutOf = (messageId: string): string =>
  `(SELECT value FROM json_each((SELECT value FROM meta WHERE key = '${LEFT_OUT}' || ${messageId})))`;

/** Keeps what the turn left out. What an earlier try of its message left out still counts. */
export function keepLeftOut(db: DatabaseSync, turnId: string, ids: readonly string[]): void {
  const turn = db.prepare("SELECT message_id FROM turns WHERE id = ?").get(turnId)!;
  const key = `${LEFT_OUT}${String(turn.message_id)}`;
  const before = JSON.parse(readMeta(db, key) ?? "[]") as string[];
  writeMeta(db, key, JSON.stringify([...new Set([...before, ...ids])]));
}

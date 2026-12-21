// The tasks above a task in its chain of starts, as its row keeps them (`tasks.chain_json`,
// #3871), and as a bot's routine keeps them for its runs (`check_ins.chain_json`). Imports
// nothing at run time, so the record's modules can all read it.
import type { DatabaseSync } from "node:sqlite";
import type { TaskChain } from "../types.ts";

/** At most this many tasks above one are kept: more than any chain of starts can make. */
export const CHAIN_KEPT = 16;

/** The mark that ends a chain the record can no longer tell all of. */
const UNKNOWN = { unknown: true } as const;

/**
 * A chain as a row keeps it: its tasks nearest first, then `{ unknown: true }` when what is above
 * them can't be known. None when NULL or empty.
 */
export function chainOf(raw: unknown): TaskChain {
  if (typeof raw !== "string" || raw === "") return { links: [], unknown: false };
  const kept = JSON.parse(raw) as ({ taskId: string; botId: string } | typeof UNKNOWN)[];
  return {
    links: kept.flatMap((each) =>
      "taskId" in each ? [{ taskId: each.taskId, botId: each.botId }] : [],
    ),
    unknown: kept.some((each) => "unknown" in each),
  };
}

/** A chain as a row keeps it, `chainOf`'s reverse. */
export const chainText = (chain: TaskChain): string =>
  JSON.stringify([...chain.links, ...(chain.unknown ? [UNKNOWN] : [])]);

/**
 * The chain of a task, or a bot's routine, started from the task `from` of the bot `fromBot`:
 * that task, then the chain it keeps. Unknown above it when its row is gone. `self` is never in
 * it; each task is in it once, and a chain longer than `CHAIN_KEPT` ends unknown.
 */
export function chainFrom(
  db: DatabaseSync,
  self: string | null,
  from: string,
  fromBot: string,
): TaskChain {
  const row = db.prepare("SELECT bot_id, chain_json FROM tasks WHERE id = ?").get(from);
  const above = row === undefined ? { links: [], unknown: true } : chainOf(row.chain_json);
  return tidy(
    {
      links: [{ taskId: from, botId: String(row?.bot_id ?? fromBot) }, ...above.links],
      unknown: above.unknown,
    },
    self,
  );
}

/** `chain` without `self`, each task once, at most `CHAIN_KEPT`, unknown past that. */
export function tidy(chain: TaskChain, self: string | null): TaskChain {
  const links = chain.links.filter(
    (link, at, all) =>
      link.taskId !== self && all.findIndex((each) => each.taskId === link.taskId) === at,
  );
  return links.length > CHAIN_KEPT
    ? { links: links.slice(0, CHAIN_KEPT), unknown: true }
    : { links, unknown: chain.unknown };
}

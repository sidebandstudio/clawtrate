// How many runs the engine started since a time, by bot, routine and source (`work.counts`): counted
// from the record, never estimated, and nothing of a provider's limits. A run is a turn that
// started here; one brought over with an import is not counted. Its source is what sent the
// message it answered. Asked with `use`, also what those runs used, as their programs reported it.
import type { SQLOutputValue } from "node:sqlite";
import { readMeta, USAGE_COUNTED_FROM } from "../schema.ts";
import type { Reader } from "../types.ts";
import type { WorkCountRow, WorkCounts, WorkUseRow } from "../wire/frames.ts";

type Row = Record<string, SQLOutputValue>;

const SOURCES: readonly WorkCountRow["source"][] = ["person", "routine", "bot", "other"];

const GROUPS = `tasks.bot_id AS bot_id, messages.check_in_id AS check_in_id,
  CASE WHEN messages.check_in_id IS NOT NULL THEN 'routine'
    WHEN messages.from_bot IS NOT NULL AND messages.from_bot <> tasks.bot_id THEN 'bot'
    WHEN messages.by_client = 1 THEN 'person'
    ELSE 'other' END AS source`;

const RUNS = `FROM turns JOIN tasks ON tasks.id = turns.task_id
    JOIN bots ON bots.id = tasks.bot_id
    LEFT JOIN messages ON messages.id = turns.message_id
    LEFT JOIN turn_usage ON turn_usage.turn_id = turns.id
  WHERE turns.started_at IS NOT NULL AND turns.started_at >= ?
    AND (messages.id IS NULL OR messages.source IS NULL)`;

const countRow = (row: Row): WorkCountRow => ({
  botId: String(row.bot_id),
  checkInId: row.check_in_id == null ? null : String(row.check_in_id),
  source: SOURCES.find((each) => each === row.source) ?? "other",
  runs: Number(row.runs),
});

const useRow = (row: Row): WorkUseRow => ({
  ...countRow(row),
  taskId: String(row.task_id),
  taskTitle: String(row.task_title),
  subscriptionId: row.subscription_id == null ? null : String(row.subscription_id),
  ...(row.works_on != null && { worksOn: String(row.works_on) }),
  counted: Number(row.counted),
  partly: Number(row.partly),
  unreported: Number(row.unreported),
  used: {
    ...(row.read != null && {
      tokens: {
        read: Number(row.read),
        reread: Number(row.reread),
        written: Number(row.written),
      },
    }),
    ...(row.cost != null && { cost: { amount: Number(row.cost), unit: String(row.cost_unit) } }),
  },
});

export const WORK_COUNT_READERS: Record<string, Reader> = {
  /**
   * One row for each bot, routine and source that had a run since `since`: a routine's message,
   * another bot's, a person's sent from an app, or another (a bot's own task, a message a bot
   * sent from another task of its own, the engine's own).
   * With `use`, one for each task, subscription, machine and unit of cost among those, with what
   * its runs used. A run without a row in `turn_usage` ended before this record kept any, had
   * nothing reported, or ended with nothing given to its program, which then used nothing.
   */
  "work.counts"(db, payload) {
    const { since, use } = payload;
    if (typeof since !== "number" || !Number.isFinite(since) || since < 0)
      return { refused: "Bad read." };
    if (use !== true) {
      const rows = db
        .prepare(`SELECT ${GROUPS}, COUNT(*) AS runs ${RUNS} GROUP BY 1, 2, 3 ORDER BY 1, 2, 3`)
        .all(since);
      return { value: { since, rows: rows.map(countRow) } satisfies WorkCounts };
    }
    const from = Number(readMeta(db, USAGE_COUNTED_FROM));
    const rows = db
      .prepare(
        `SELECT ${GROUPS}, turns.task_id AS task_id, turns.subscription_id AS subscription_id,
           turns.works_on AS works_on, turn_usage.cost_unit AS cost_unit, COUNT(*) AS runs,
           COUNT(turn_usage.turn_id) AS counted, COALESCE(SUM(turn_usage.part), 0) AS partly,
           COUNT(CASE WHEN turn_usage.turn_id IS NULL AND turns.ended_at >= ?
             AND messages.handed_at IS NOT NULL THEN 1 END) AS unreported,
           COUNT(CASE WHEN turn_usage.turn_id IS NULL AND turns.ended_at < ? THEN 1 END)
             AS earlier,
           SUM(tokens_read) AS read, SUM(tokens_reread) AS reread,
           SUM(tokens_written) AS written, SUM(cost) AS cost, tasks.title AS task_title
         ${RUNS} GROUP BY 1, 2, 3, 4, 5, 6, 7 ORDER BY 1, 2, 3, 4, 5, 6, 7`,
      )
      .all(from, from, since);
    const value: WorkCounts<WorkUseRow> = {
      since,
      rows: rows.map(useRow),
      ...(rows.some((row) => Number(row.earlier) > 0) && { countedFrom: from }),
    };
    return { value };
  },
};

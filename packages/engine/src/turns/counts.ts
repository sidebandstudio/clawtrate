// How many runs the engine started since a time, by bot, routine and source (`work.counts`): counted
// from the record, never estimated, and nothing of a provider's limits. A run is a turn that
// started here; one brought over with an import is not counted. Its source is what sent the
// message it answered.
import type { Reader } from "../types.ts";
import type { WorkCountRow } from "../wire/frames.ts";

const SOURCES: readonly WorkCountRow["source"][] = ["person", "routine", "bot", "other"];

export const WORK_COUNT_READERS: Record<string, Reader> = {
  /**
   * One row for each bot, routine and source that had a run since `since`: a routine's message,
   * another bot's, a person's sent from an app, or another (a bot's own task, the engine's own).
   */
  "work.counts"(db, payload) {
    const { since } = payload;
    if (typeof since !== "number" || !Number.isFinite(since) || since < 0)
      return { refused: "Bad read." };
    const rows = db
      .prepare(
        `SELECT tasks.bot_id AS bot_id, messages.check_in_id AS check_in_id,
           CASE WHEN messages.check_in_id IS NOT NULL THEN 'routine'
             WHEN messages.from_bot IS NOT NULL THEN 'bot'
             WHEN messages.by_client = 1 THEN 'person'
             ELSE 'other' END AS source,
           COUNT(*) AS runs
         FROM turns JOIN tasks ON tasks.id = turns.task_id
           JOIN bots ON bots.id = tasks.bot_id
           LEFT JOIN messages ON messages.id = turns.message_id
         WHERE turns.started_at IS NOT NULL AND turns.started_at >= ?
           AND (messages.id IS NULL OR messages.source IS NULL)
         GROUP BY 1, 2, 3 ORDER BY 1, 2, 3`,
      )
      .all(since)
      .map((row): WorkCountRow => ({
        botId: String(row.bot_id),
        checkInId: row.check_in_id == null ? null : String(row.check_in_id),
        source: SOURCES.find((each) => each === row.source) ?? "other",
        runs: Number(row.runs),
      }));
    return { value: { since, rows } };
  },
};

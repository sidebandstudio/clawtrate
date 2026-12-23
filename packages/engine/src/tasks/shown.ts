// Which of a task's messages anyone may see, as SQL. Imports nothing, so the record's modules can all
// read it, whichever of them loads first.

/** Of a message's row: it is no line only the owner is sent (`bots/changes.ts`). */
export const ANYONES = "COALESCE(json_extract(line_json, '$.kind'), '') <> 'bot-changed'";

/**
 * The place of a task's last message that anyone may see, as SQL on the row `tasks`: a line only
 * the owner is sent isn't one.
 */
export const LAST_SHOWN = `(SELECT ordinal FROM messages WHERE task_id = tasks.id
           AND ${ANYONES}
           ORDER BY ordinal DESC LIMIT 1)`;

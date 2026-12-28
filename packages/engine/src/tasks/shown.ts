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

/** Of how many of a task's last messages the newest is looked for. */
export const LAST_ROWS = 10;

/**
 * When a task's newest message that anyone may see was written, as SQL on the row `tasks`. The last
 * one can be older than those above it: it waited while they were said, and stands where it ran.
 */
export const LAST_SHOWN_AT = `(SELECT MAX(created_at) FROM (SELECT created_at FROM messages
           WHERE task_id = tasks.id AND ${ANYONES}
           ORDER BY ordinal DESC LIMIT ${LAST_ROWS}))`;

/**
 * The place of the last thing said in a task, as SQL on the row `tasks`: by the person, its bot or
 * another bot, never a line of Clawtrate's own. A routine's missed run is the one line that counts.
 */
export const LAST_SAID = `(SELECT ordinal FROM messages WHERE task_id = tasks.id
           AND (role <> 'system' OR check_in_id IS NOT NULL)
           ORDER BY ordinal DESC LIMIT 1)`;

// Which of a task's messages anyone may see, as SQL. Imports nothing, so the record's modules can all
// read it, whichever of them loads first.

/**
 * The mark of the line that a run went without its bot's accounts, as its settings file couldn't be
 * opened. No app is sent the mark, and it says nothing of accounts: an older engine sends it to anyone.
 */
export const FOLDER_HELD_LINE = "folder-held";

/** Of a message's row: it is no line only some are sent (`readsLine` in `server.ts`). */
export const ANYONES = `COALESCE(json_extract(line_json, '$.kind'), '')
  NOT IN ('bot-changed', '${FOLDER_HELD_LINE}')`;

/**
 * Of a message's row, under the row `tasks`: its time counts as its task's. Not that of a line only
 * the owner is sent, nor of the line that says where an imported chat's own task came from.
 */
export const TIMES_ITS_TASK = `${ANYONES}
  AND NOT (tasks.imported = 1 AND COALESCE(messages.source, '') LIKE 'import-line:%')`;

/** The place of a task's last message whose time is the task's, as SQL on the row `tasks`. */
export const LAST_SHOWN = `(SELECT ordinal FROM messages WHERE task_id = tasks.id
           AND ${TIMES_ITS_TASK}
           ORDER BY ordinal DESC LIMIT 1)`;

/** Of how many of a task's last messages the newest is looked for. */
export const LAST_ROWS = 10;

/**
 * When a task's newest message whose time is the task's was written, as SQL on the row `tasks`. The
 * last one can be older than those above it: it waited while they were said, and stands where it ran.
 */
export const LAST_SHOWN_AT = `(SELECT MAX(created_at) FROM (SELECT created_at FROM messages
           WHERE task_id = tasks.id AND ${TIMES_ITS_TASK}
           ORDER BY ordinal DESC LIMIT ${LAST_ROWS}))`;

/**
 * The place of the last thing said in a task, as SQL on the row `tasks`: by the person, its bot or
 * another bot, never a line of Clawtrate's own. A routine's missed run is the one line that counts.
 */
export const LAST_SAID = `(SELECT ordinal FROM messages WHERE task_id = tasks.id
           AND (role <> 'system' OR check_in_id IS NOT NULL)
           ORDER BY ordinal DESC LIMIT 1)`;

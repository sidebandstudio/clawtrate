/** A question whose answer can go only to the program that asked it. */
export const HIDDEN_QUESTION = `(requests.kind = 'question'
  AND COALESCE(json_extract(requests.action_json, '$.secret'), 0) = 1)`;

/**
 * Whether an open request can still be answered, for SQL over `requests`. A question marked secret
 * takes an answer only while the run that asked goes: after that it stays open to be read and
 * dismissed, and nothing counts it as waiting for the person.
 */
export const STILL_ASKS = `NOT (${HIDDEN_QUESTION}
  AND NOT EXISTS (SELECT 1 FROM turns AS asker
    WHERE asker.id = requests.turn_id AND asker.status = 'running'))`;

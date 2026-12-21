// One waited `message_bot` hand-off, written the same way into any engine's record, and what a
// record holds, read as plain data: so a record made by an older engine and one this engine made
// and took back to that schema (`recordAt`) can be compared, schema and rows.
import { DatabaseSync } from "node:sqlite";

/** What `commit` needs of a record: any engine's, this one's or a release's. */
type Committing = {
  commit(command: { id: string; kind: string; payload: Record<string, unknown>; at: number }): {
    receipt: { status: string; error: string | null };
    events: { taskId?: string | null }[];
  };
  snapshot(taskId: string): { turns: { id: string }[] };
};

/** Counting ids, so two engines write the same ones. */
export const countingIds = () => {
  let next = 0;
  return () => `id-${++next}`;
};

/**
 * Into the record at `path`: Ada and Bo, Ada's task with a turn, and the task Ada's turn started
 * for Bo with a waited `message_bot` call, as one engine writes them. Every id and time is fixed.
 */
export function waitedHandoff(record: Committing, path: string) {
  const db = new DatabaseSync(path);
  try {
    db.exec(`
      INSERT INTO bots (id, name, picture_json, agent, permissions, created_at, status)
      VALUES ('ada', 'Ada', 'null', 'codex', 'full', 0, 'ready'),
             ('bo', 'Bo', 'null', 'codex', 'full', 0, 'ready');
    `);
  } finally {
    db.close();
  }
  let at = 1000;
  let id = 0;
  const commit = (kind: string, payload: Record<string, unknown>) => {
    const result = record.commit({ id: `command-${++id}`, kind, payload, at: ++at });
    if (result.receipt.status !== "accepted")
      throw new Error(`${kind}: ${String(result.receipt.error)}`);
    return result;
  };
  const taskId = String(commit("task.create", { botId: "ada" }).events[0]?.taskId);
  commit("message.send", { taskId, text: "Hello" });
  const turnId = String(record.snapshot(taskId).turns[0]?.id);
  commit("turn.begin", { turnId });
  const startedBy = { botId: "ada", taskId, turnId, tool: "message_bot" };
  const other = String(
    commit("task.start", { botId: "bo", text: "Help", startedBy }).events[0]?.taskId,
  );
  commit("turn.item", {
    turnId,
    itemId: "call-1",
    kind: "tool_call",
    title: "message_bot",
    engineTool: "message_bot",
    status: "completed",
    startedTaskId: other,
    input: { bot: "Bo", message: "Help", wait: true },
  });
  return { taskId, other };
}

/**
 * The record `db` holds, as data: its schema, then every table's rows in order. The record's own
 * identity, made new by each engine, is left out.
 */
export function recordData(db: DatabaseSync) {
  const schema = db
    .prepare(
      "SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY name",
    )
    .all();
  const tables = (
    db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
      )
      .all() as { name: string }[]
  ).map(({ name }) => name);
  const rows = Object.fromEntries(
    tables.map((table) => [
      table,
      db
        .prepare(`SELECT * FROM "${table}" ORDER BY rowid`)
        .all()
        .filter((row) => table !== "meta" || row.key !== "engine_id"),
    ]),
  );
  return { schema, rows };
}

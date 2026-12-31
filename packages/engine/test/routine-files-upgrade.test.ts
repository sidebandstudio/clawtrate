// A record from the migration before a routine's files (#6571), upgraded: every row it had is there
// as it was, a bot team's routine and an app among them, and no routine has a file. No agent runs.
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { MIGRATIONS, ROUTINE_FILES_MIGRATION, SCHEMA_VERSION } from "../src/schema.ts";
import { recordAt, recordPath, testRecord } from "./helpers.ts";
import type { Frame } from "./socket.ts";

type Rows = Record<string, Record<string, unknown>[]>;

const tablesOf = (db: DatabaseSync) =>
  db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )
    .all()
    .map(({ name }) => String(name));
const columnsOf = (db: DatabaseSync, table: string) =>
  db
    .prepare(`PRAGMA table_info("${table}")`)
    .all()
    .map(({ name }) => String(name));

/** Every row of `tables`, by those columns alone; what a start writes of itself (`meta`) aside. */
function rowsOf(db: DatabaseSync, tables: Record<string, string[]>): Rows {
  return Object.fromEntries(
    Object.entries(tables)
      .filter(([table]) => table !== "meta")
      .map(([table, columns]) => [
        table,
        db
          .prepare(`SELECT ${columns.map((name) => `"${name}"`).join(", ")} FROM "${table}"`)
          .all()
          .map((row) => ({ ...row })),
      ]),
  );
}
const versionOf = (db: DatabaseSync) =>
  db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get()!.value;

it("#6571: migration 131 follows 130 and changes no row of a record from before it", () => {
  expect(ROUTINE_FILES_MIGRATION).toBe(131);
  expect(MIGRATIONS.slice(129, 131).map(({ version }) => version)).toEqual([130, 131]);

  const path = recordPath();
  const made = testRecord(path, { newId: randomUUID });
  let at = Date.UTC(2026, 11, 28, 12);
  const ok = (kind: string, payload: Frame): string => {
    const command = { id: randomUUID(), kind, payload, at: ++at };
    const { receipt } = made.commit({ ...command, from: { owner: true, allowed: "owner" } });
    expect(receipt.error, kind).toBeNull();
    return receipt.made[0]!;
  };
  const raw = new DatabaseSync(path);
  raw.exec(`INSERT INTO bots (id, name, picture_json, agent, permissions, created_at, status)
    VALUES ('checker', 'Checker', 'null', 'codex', 'full', 0, 'ready')`);
  const members = [
    { botId: "bot-1", role: "Collect" },
    { botId: "checker", role: "Check" },
  ];
  const teamId = ok("botTeam.create", {
    name: "Review",
    route: "open",
    leadBotId: "bot-1",
    members,
  });
  const teamChat = ok("botTeam.chat", { teamId });
  const own = ok("task.create", { botId: "bot-1" });
  const words = { botId: "bot-1", name: "Count", text: "Count Delivery.xlsx." };
  const schedule = { kind: "every", ms: 3_600_000, anchor: at };
  for (const taskId of [teamChat, own])
    ok("checkin.schedule", { ...words, schedule, target: "one-task", taskId });
  raw
    .prepare(
      `INSERT INTO messages (id, task_id, ordinal, role, text, status, created_at)
       VALUES ('sent', ?, 999, 'person', 'Here.', 'sent', ?)`,
    )
    .run(own, at);
  raw
    .prepare(
      `INSERT INTO files (id, task_id, message_id, name, type, size, hash, created_at)
       VALUES ('file', ?, 'sent', 'Delivery.xlsx', 'text/plain', 5, ?, ?)`,
    )
    .run(own, "a".repeat(64), at);
  raw.exec(`INSERT INTO apps (id, bot_id, name, icon, tint, saved, collections_json, version, updated_at)
      VALUES ('app', 'bot-1', 'Lifts', 'star', 'blue', 1, '[]', 1, 5);
    INSERT INTO app_records VALUES ('app', 'r1', 'sets', '{"reps":5}', 1, 1, 'me', 1, 'me', 0);
    UPDATE messages SET app_id = 'app' WHERE id = 'sent';`);
  raw.close();
  made.close();

  // As the engine of 130 left it: none of this one's table or column is there.
  const before = new DatabaseSync(path);
  recordAt(before, ROUTINE_FILES_MIGRATION - 1);
  const tables = Object.fromEntries(
    tablesOf(before).map((table) => [table, columnsOf(before, table)]),
  );
  expect(versionOf(before)).toBe("130");
  expect(tables).not.toHaveProperty("check_in_files");
  expect(tables.files).not.toContain("for_routine");
  const rows = rowsOf(before, tables);
  before.close();
  expect(rows.check_ins!.map((row) => row.team_target === null)).toEqual([false, true]);
  for (const table of ["bot_teams", "files", "apps", "app_records"])
    expect(rows[table], table).toHaveLength(1);
  expect(rows.messages!.find(({ id }) => id === "sent")).toMatchObject({ app_id: "app" });

  // Upgraded once, and opened again with nothing left to do.
  for (const start of ["the upgrade", "the start after it"]) {
    testRecord(path).close();
    const after = new DatabaseSync(path);
    expect(versionOf(after), start).toBe(String(SCHEMA_VERSION));
    expect(rowsOf(after, tables), start).toEqual(rows);
    expect(tablesOf(after).filter((table) => !(table in tables))).toEqual([
      "check_in_files",
      "widgets",
    ]);
    expect(columnsOf(after, "files")).toEqual([...tables.files!, "for_routine"]);
    expect(columnsOf(after, "check_in_files")).toEqual([
      ...["id", "check_in_id", "ordinal", "name", "type", "size", "hash", "lost_at", "from_id"],
    ]);
    expect(after.prepare("SELECT count(*) AS n FROM check_in_files").get()!.n).toBe(0);
    expect(after.prepare("SELECT for_routine FROM files").all()).toEqual([{ for_routine: null }]);
    expect(after.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    expect(after.prepare("PRAGMA integrity_check").get()).toEqual({ integrity_check: "ok" });
    after.close();
  }
});

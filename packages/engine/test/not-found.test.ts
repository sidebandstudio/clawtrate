// A turn whose agent's program is not on the computer ends with a kind of its own. The adapters are
// the real ones, on a PATH that holds only an empty folder: neither finds a program, so none starts.
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { ClaudeAdapter, CodexAdapter, type AgentAdapter } from "@clawtrate/agents";
import { describe, expect, it, onTestFinished } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { createTurnRunner, Live, type BotSetup } from "../src/index.ts";
import { BEFORE_MESSAGE_FILES, createTask, recordPath, taskIdOf, testRecord } from "./helpers.ts";
import { manualClock } from "./socket.ts";

const BOT: BotSetup = { folder: "/bots/ada", agent: "agent", instructions: "Be brief." };

async function turnOn(adapter: AgentAdapter) {
  const record = testRecord(recordPath(), { newId: randomUUID });
  const clock = manualClock();
  clock.advance(10_000);
  const runner = createTurnRunner({
    record,
    agents: new Map([["agent", adapter]]),
    resolveBot: async () => BOT,
    live: new Live(),
    clock,
    env: { PATH: tempDir("empty-path-") },
  });
  onTestFinished(() => runner.close());
  const worker = record.startWorker({ handlers: runner.handlers, now: clock.now });
  const taskId = taskIdOf(createTask(record));
  record.commit({ id: "send", kind: "message.send", payload: { taskId, text: "Hi" }, at: 5000 });
  await worker.drain();
  return record.snapshot(taskId).turns;
}

describe("a turn whose agent's program is not on the computer", () => {
  it("ends not-found on Claude Code", async () => {
    expect(await turnOn(new ClaudeAdapter())).toMatchObject([
      { status: "failed", failureKind: "not-found" },
    ]);
  });

  it("ends not-found on Codex", async () => {
    expect(await turnOn(new CodexAdapter({ version: "0.0.0" }))).toMatchObject([
      { status: "failed", failureKind: "not-found" },
    ]);
  });
});

describe("migration 12", () => {
  it("keeps every turn and what names it, and lets a turn fail not-found", () => {
    const path = recordPath();
    const record = testRecord(path);
    const taskId = taskIdOf(createTask(record));
    record.close();
    const db = new DatabaseSync(path, { enableForeignKeyConstraints: true });
    db.exec(`
      INSERT INTO turns (id, task_id, message_id, status, created_at, failure_kind)
        VALUES ('turn-1', '${taskId}', 'm1', 'failed', 1, 'not-signed-in');
      INSERT INTO items (turn_id, id, task_id, kind, status, title, detail_json, ordinal)
        VALUES ('turn-1', 'i1', '${taskId}', 'command', 'completed', 'ls', 'null', 1);
      INSERT INTO requests (turn_id, id, task_id, kind, prompt, options_json, status, created_at)
        VALUES ('turn-1', 'r1', '${taskId}', 'question', 'Go?', '[]', 'closed', 1);
      ${BEFORE_MESSAGE_FILES}
      UPDATE meta SET value = '11' WHERE key = 'schema_version';
    `);
    const before = db.prepare("SELECT * FROM turns").all();
    db.close();

    testRecord(path).close();
    const after = new DatabaseSync(path, { enableForeignKeyConstraints: true });
    onTestFinished(() => after.close());
    // Migration 24's, 26's, 34's, 35's, 45's and 55's columns, and those from `CHAT_MIGRATION` on, at
    // their defaults, come with the rest.
    expect(after.prepare("SELECT * FROM turns").all()).toEqual(
      before.map((row) => ({
        ...row,
        stop_reason: null,
        failure_detail: null,
        subscription_id: null,
        failure_choice: null,
        works_on: null,
        recovery_json: null,
        read_service: 0,
        used_account: 0,
        read_unproven: 0,
        files_before: null,
        ran_model: null,
        ran_effort: null,
      })),
    );
    expect(after.prepare("SELECT count(*) AS n FROM items").get()).toEqual({ n: 1 });
    expect(after.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    after.exec(`
      INSERT INTO turns (id, task_id, message_id, status, created_at, failure_kind)
        VALUES ('turn-2', '${taskId}', 'm2', 'failed', 2, 'not-found');
    `);
  });
});

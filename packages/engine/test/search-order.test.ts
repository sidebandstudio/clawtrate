// A search reads the record's messages newest first, a page at a time, by an index of its own.
import { spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, onTestFinished } from "vitest";
import { migrateTo, SCHEMA_VERSION, SEARCH_ORDER_MIGRATION } from "../src/schema.ts";
import { searchPage } from "../src/tasks/state.ts";
import { recordPath, testRecord } from "./helpers.ts";

/**
 * A record from the version before, with a chat of last week and today and, stored after it, one of
 * a year ago that was brought over. `run` works on it through a connection of its own.
 */
function before() {
  const path = recordPath();
  const run = <T>(work: (db: DatabaseSync) => T): T => {
    const db = new DatabaseSync(path);
    try {
      return work(db);
    } finally {
      db.close();
    }
  };
  run((db) => {
    migrateTo(db, SEARCH_ORDER_MIGRATION - 1);
    db.exec(`INSERT INTO bots (id, name, picture_json, agent, permissions, created_at, status)
      VALUES ('bot-1', 'Bot', 'null', 'codex', 'full', 0, 'ready');
      INSERT INTO tasks (id, bot_id, title, status, created_at, updated_at, last_sequence)
      VALUES ('now', 'bot-1', 'Now', 'idle', 0, 0, 0),
        ('brought', 'bot-1', 'Brought over', 'idle', 0, 0, 0);
      INSERT INTO messages (id, task_id, role, text, status, created_at, ordinal)
      VALUES ('m-week', 'now', 'person', 'Plums last week', 'complete', 5000, 0),
        ('m-today', 'now', 'bot', 'Plums today', 'complete', 6000, 1),
        ('m-year', 'brought', 'person', 'Plums a year ago', 'complete', 1000, 0)`);
  });
  const messages = () => run((db) => db.prepare("SELECT * FROM messages ORDER BY id").all());
  const version = () =>
    run((db) =>
      Number(db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get()!.value),
    );
  return { path, run, messages, version };
}

/** What a search for "plums" finds in the record at `path`, opened by this version. */
function found(path: string, payload: Record<string, unknown> = {}) {
  const record = testRecord(path);
  try {
    const answer = record.readers()["messages.search"]!({ text: "plums", ...payload });
    if (!("value" in answer)) throw new Error(JSON.stringify(answer));
    return answer.value as { hits: { messageId: string }[]; next: unknown };
  } finally {
    record.close();
  }
}
const ids = (path: string) => found(path).hits.map(({ messageId }) => messageId);

/** How a page of the search of `botId`, or of every bot, is read from a record, step by step. */
function planOf(botId: string | null): string[] {
  const { path } = before();
  testRecord(path).close();
  const db = new DatabaseSync(path);
  onTestFinished(() => db.close());
  db.function("fold", (text) => text);
  db.function("matches_phrase", { varargs: true }, () => 0);
  db.function("holds_words", { varargs: true }, () => 0);
  db.function("holds_plain", { varargs: true }, () => 0);
  return db
    .prepare(`EXPLAIN QUERY PLAN ${searchPage(db, botId)}`)
    .all("plums", "plums", 0, botId, botId, 6000, "m-today", 10)
    .map((row) => String(row.detail));
}

describe("#5362: the messages by when they were sent", () => {
  it("#5362: a record with chats from the version before keeps every message, and finds the newest first, also beside a chat brought over", () => {
    const { path, messages, version } = before();
    const kept = messages();
    expect(kept).toHaveLength(3);
    expect(version()).toBe(SEARCH_ORDER_MIGRATION - 1);
    expect(ids(path)).toEqual(["m-today", "m-week", "m-year"]);
    expect(version()).toBe(SCHEMA_VERSION);
    expect(messages()).toEqual(kept.map((row) => ({ ...row, app_id: null })));
    // A page at a time, in the same order.
    const first = found(path, { limit: 2 });
    expect(first.hits.map(({ messageId }) => messageId)).toEqual(["m-today", "m-week"]);
    expect(found(path, { limit: 2, after: first.next }).hits).toMatchObject([
      { messageId: "m-year" },
    ]);
  });

  it("#5362: an upgrade cut off in the middle leaves the record as it was, and the next start does it whole", () => {
    const { path, run, messages, version } = before();
    const kept = messages();
    // Another engine opens it, and is killed with the index made, as when the power goes.
    const { signal } = spawnSync(process.execPath, [
      "--input-type=module",
      "-e",
      `import { DatabaseSync } from "node:sqlite";
       import { openDatabase } from ${JSON.stringify(new URL("../src/schema.ts", import.meta.url).href)};
       const { exec } = DatabaseSync.prototype;
       DatabaseSync.prototype.exec = function (sql) {
         exec.call(this, sql);
         if (sql.includes("INDEX messages_by_time")) process.kill(process.pid, "SIGKILL");
       };
       openDatabase(process.argv[1]);`,
      path,
    ]);
    expect(signal).toBe("SIGKILL");
    expect(version()).toBe(SEARCH_ORDER_MIGRATION - 1);
    const indexes = () =>
      run((db) =>
        db.prepare("SELECT name FROM sqlite_master WHERE name = 'messages_by_time'").all(),
      );
    expect(indexes()).toEqual([]);
    expect(ids(path)).toEqual(["m-today", "m-week", "m-year"]);
    expect([version(), indexes().length]).toEqual([SCHEMA_VERSION, 1]);
    expect(messages()).toEqual(kept.map((row) => ({ ...row, app_id: null })));
  });

  it("#7385: a page of a search is read in that order from where the page before ended, never by going through every message or sorting them", () => {
    const plan = planOf(null);
    expect(plan[0]).toBe("SEARCH messages USING INDEX messages_by_time ((created_at,id)<(?,?))");
    expect(plan.filter((step) => /TEMP B-TREE|SCAN (tasks|messages$)/.test(step))).toEqual([]);
  });

  it("#5362: a search of one bot with few messages reads its own alone, never every message of the others", () => {
    const plan = planOf("bot-1");
    expect(plan.filter((step) => /messages_by_time|SCAN messages/.test(step))).toEqual([]);
    expect(plan.some((step) => /SEARCH messages USING INDEX \S+ \(task_id=\?\)/.test(step))).toBe(
      true,
    );
  });

  it("#7385: messages sent at the same moment are each found once, also when a page ends between them", () => {
    const { path, run } = before();
    run((db) =>
      db.exec(`INSERT INTO messages (id, task_id, role, text, status, created_at, ordinal)
        VALUES ('m-same-1', 'now', 'bot', 'Plums', 'complete', 5000, 2),
          ('m-same-2', 'now', 'bot', 'Plums', 'complete', 5000, 3)`),
    );
    for (const botId of [undefined, "bot-1"]) {
      const all: string[] = [];
      for (let after: unknown; after !== null;) {
        const { hits, next } = found(path, {
          limit: 1,
          ...(botId === undefined ? {} : { botId }),
          ...(after === undefined ? {} : { after }),
        });
        all.push(...hits.map(({ messageId }) => messageId));
        after = next;
      }
      expect(all, botId).toEqual(["m-today", "m-week", "m-same-2", "m-same-1", "m-year"]);
    }
  });

  it("#5362: a search of one bot finds the same messages in the same order, with few of them and with many", () => {
    const { path, run } = before();
    testRecord(path).close();
    run((db) =>
      db.exec(`INSERT INTO bots (id, name, picture_json, agent, permissions, created_at, status)
        VALUES ('bot-2', 'Other', 'null', 'codex', 'full', 0, 'ready');
        INSERT INTO tasks (id, bot_id, title, status, created_at, updated_at, last_sequence)
        VALUES ('other', 'bot-2', 'Other', 'idle', 0, 0, 0);
        INSERT INTO messages (id, task_id, role, text, status, created_at, ordinal)
        VALUES ('m-other', 'other', 'person', 'Plums of another bot', 'complete', 5500, 0)`),
    );
    /** Every page of the search of `bot-1`, two hits at a time. */
    const pages = () => {
      const all: string[][] = [];
      for (let after: unknown; after !== null;) {
        const { hits, next } = found(path, {
          botId: "bot-1",
          limit: 2,
          ...(after === undefined ? {} : { after }),
        });
        all.push(hits.map(({ messageId }) => messageId));
        after = next;
      }
      return all;
    };
    const few = pages();
    expect(few).toEqual([["m-today", "m-week"], ["m-year"]]);
    // So many without the word, all older, that its search goes by time.
    run((db) =>
      db.exec(`WITH RECURSIVE n (i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 20001)
        INSERT INTO messages (id, task_id, role, text, status, created_at, ordinal)
        SELECT 'old-' || i, 'now', 'bot', 'Pears', 'complete', 0, 1 + i FROM n`),
    );
    expect(pages().filter((hits) => hits.length > 0)).toEqual(few);
  });
});

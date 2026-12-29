// What a run looks up about its chat is read from that chat, however many runs and messages there are.
import { DatabaseSync } from "node:sqlite";
import { expect, it, onTestFinished } from "vitest";
import { stateView } from "../src/state.ts";
import { recordPath, testRecord } from "./helpers.ts";

it("#7447: what a run looks up about its chat never goes through the runs and messages of every other", () => {
  const path = recordPath();
  testRecord(path).close();
  const db = new DatabaseSync(path);
  onTestFinished(() => db.close());
  db.exec(`INSERT INTO bots (id, name, picture_json, agent, permissions, created_at, status)
    VALUES ('bot-1', 'Bot', 'null', 'codex', 'full', 0, 'ready');
    INSERT INTO tasks (id, bot_id, title, status, created_at, updated_at, last_sequence)
    VALUES ('chat', 'bot-1', 'Chat', 'idle', 0, 0, 0), ('other', 'bot-1', 'Other', 'idle', 0, 0, 0);
    INSERT INTO messages (id, task_id, role, text, status, created_at, ordinal, handed_to_json)
    VALUES ('asked', 'chat', 'person', 'Plums', 'complete', 0, 0, NULL),
      ('handed', 'chat', 'person', 'Pears', 'complete', 0, 1, '{"botId":"bot-1","taskId":"other"}');
    INSERT INTO turns (id, task_id, message_id, status, created_at)
    VALUES ('run', 'chat', 'asked', 'finished', 0)`);
  let plan: string[] = [];
  const watched = new Proxy(db, {
    get: (target, key) =>
      key === "prepare"
        ? (sql: string) => {
            const steps = target.prepare(`EXPLAIN QUERY PLAN ${sql}`).all();
            plan.push(...steps.map(({ detail }) => String(detail)));
            return target.prepare(sql);
          }
        : Reflect.get(target, key),
  });
  const view = stateView(watched);
  for (const [name, read] of Object.entries({
    "the answers a run is given": () => view.lateReplies("run"),
    "whose words a run has": () => view.wordsOf({ taskId: "chat", messageId: "asked" }, ["run"]),
    "what became of a message handed on": () => view.messages("chat"),
    "whether a run did anything": () => view.didAnything("run"),
    "what a run said last": () => view.turnOutput("run"),
  })) {
    plan = [];
    read();
    expect(plan.length, name).toBeGreaterThan(0);
    expect(
      plan.filter((step) => /^SCAN (own|attempt|turns|messages|late|asked)\b/.test(step)),
      name,
    ).toEqual([]);
  }
});

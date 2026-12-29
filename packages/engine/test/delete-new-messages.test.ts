// What refuses a delete that carries how far its person had seen (#5911), on the record itself.
import { DatabaseSync } from "node:sqlite";
import { expect, it, onTestFinished } from "vitest";
import { EVENT_RETENTION_MS } from "../src/index.ts";
import { saidAfter } from "../src/tasks/said-after.ts";
import { recordPath, taskIdOf, testRecord } from "./helpers.ts";

/** A bot's two chats, the first with a message in it, and the record's end as it is then. */
function chats() {
  const path = recordPath();
  const record = testRecord(path);
  onTestFinished(() => record.close());
  let commands = 0;
  const run = (kind: string, payload: Record<string, unknown>, at = 1000) =>
    record.commit({ id: `cmd-${++commands}`, kind, payload, at });
  const [first, second] = [0, 1].map(() => taskIdOf(run("task.create", { botId: "bot-1" })));
  const say = (taskId: string, text: string) => run("message.send", { taskId, text });
  say(first!, "Beds?");
  const end = () => record.shell().sequence;
  return { path, record, run, say, first: first!, second: second!, end };
}

it("#5911: a refused delete stops and deletes nothing, and says which of the two has new messages", () => {
  const { record, run, say, first, second, end } = chats();
  const seen = end();
  say(second, "Shed?");
  const before = end();
  expect(run("bot.remove", { botId: "bot-1", stopWork: true, seen }).receipt).toMatchObject({
    ...{ status: "refused", error: "This bot has new messages.", refusedKind: "new-messages" },
  });
  expect(run("task.delete", { taskId: second, seen }).receipt).toMatchObject({
    ...{ status: "refused", error: "This chat has new messages.", refusedKind: "new-messages" },
  });
  expect(end()).toBe(before);
  // The other chat has none, and its own first message was seen.
  expect(run("task.delete", { taskId: first, seen }).receipt.status).toBe("accepted");
  expect(record.shell().tasks.map(({ id }) => id)).toEqual([second]);
});

it("#5911: a place the record can't answer for deletes nothing", () => {
  const { record, run, first, end } = chats();
  const seen = end();
  for (const wrong of [seen + 1, -1, 1.5, "3", null])
    expect(run("task.delete", { taskId: first, seen: wrong }).receipt.refusedKind, `${wrong}`).toBe(
      "new-messages",
    );
  // Everything up to here is pruned. What came after an older place can't be told any more.
  expect(record.prune(1000 + EVENT_RETENTION_MS + 1)).toBeGreaterThan(0);
  const older = run("task.delete", { taskId: first, seen: seen - 1 }).receipt;
  expect(older.refusedKind).toBe("new-messages");
  expect(run("task.delete", { taskId: first, seen }).receipt.status).toBe("accepted");
});

it("#5911: what people and bots say and the files bots send are messages, and Clawtrate's lines aren't", () => {
  const { path, first, second, end } = chats();
  const seen = end();
  const db = new DatabaseSync(path);
  onTestFinished(() => db.close());
  let nth = 10;
  const came = (kind: string, role: string) => {
    const id = `came-${++nth}`;
    db.prepare(
      `INSERT INTO events (event_id, command_id, task_id, kind, occurred_at, payload_json)
       VALUES (?, 'cmd-1', ?, ?, 0, ?)`,
    ).run(id, first, kind, JSON.stringify({ messageId: id }));
    db.prepare(
      `INSERT INTO messages (id, task_id, role, text, status, created_at, ordinal)
       VALUES (?, ?, ?, '', 'whole', 0, ?)`,
    ).run(id, first, role, nth);
    const said = [{ taskId: first }, { taskId: second }, { botId: "bot-1" }, { botId: "bot-2" }];
    const answer = said.map((where) => saidAfter(db, seen, where));
    db.prepare("DELETE FROM messages WHERE id = ?").run(id);
    return answer;
  };
  const NEW = [true, false, true, false];
  const NONE = [false, false, false, false];
  expect(came("message.sent", "person")).toEqual(NEW);
  expect(came("message.sent", "bot")).toEqual(NEW);
  expect(came("bot.message", "bot")).toEqual(NEW);
  expect(came("file.sent", "bot")).toEqual(NEW);
  expect(came("message.sent", "system")).toEqual(NONE);
});

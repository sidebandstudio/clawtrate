// Where a message that waited stands (#6307): the place it takes as it goes to its bot, and the
// messages that keep theirs. No agent runs: the turns are begun and ended here.
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, onTestFinished } from "vitest";
import type { EngineRecord } from "../src/index.ts";
import { engine, instructs, OWNERS } from "./changed-bots.ts";
import { recordPath, testRecord } from "./helpers.ts";

const texts = (record: EngineRecord, taskId: string) =>
  record.snapshot(taskId).messages.map(({ text }) => text);
const lastAt = (record: EngineRecord, taskId: string) => {
  const task = record.shell().tasks.find(({ id }) => id === taskId)!;
  return [task.lastMessageAt, task.activityAt];
};

/** A chat whose messages wait, and what begins, ends and tells them. */
function chat() {
  const path = recordPath();
  const record = testRecord(path, { newId: randomUUID });
  const db = new DatabaseSync(path);
  onTestFinished(() => db.close());
  let at = 5000;
  const commit = (kind: string, payload: Record<string, unknown>) => {
    at += 1;
    const result = record.commit({ id: randomUUID(), kind, payload, at });
    expect(result.receipt.status, `${kind}: ${result.receipt.error}`).toBe("accepted");
    return result.events;
  };
  const taskId = String(commit("task.create", { botId: "bot-1" })[0]?.taskId);
  const send = (text: string) => {
    const sent = commit("message.send", { taskId, text })[0]!.payload;
    return { messageId: String(sent.messageId), turnId: String(sent.startsTurn) };
  };
  /** The place the turn's message takes as it begins, if it takes one. The turn then ends. */
  const runs = ({ turnId }: { turnId: string }) => {
    const [began] = commit("turn.begin", { turnId, canSteer: true });
    commit("turn.end", { turnId, status: "finished" });
    return began!.payload.ordinal;
  };
  const begins = ({ turnId }: { turnId: string }) =>
    commit("turn.begin", { turnId, canSteer: true });
  const says = ({ turnId }: { turnId: string }, text: string) =>
    commit("turn.message", { turnId, messageId: randomUUID(), text, whole: true });
  const ends = ({ turnId }: { turnId: string }) =>
    commit("turn.end", { turnId, status: "finished" });
  const tellNow = ({ messageId }: { messageId: string }) =>
    commit("queued.send-now", { messageId });
  return { record, db, taskId, send, runs, begins, says, ends, tellNow, now: () => at };
}

describe("#6307: a message that waited", () => {
  it("#6307: stands below what the run before it said, begun or told to that run, and the chat keeps its time", () => {
    const { record, taskId, send, begins, says, ends, tellNow, now } = chat();
    const [start, one, two] = [send("Start"), send("One"), send("Two")];
    begins(start);
    says(start, "Looking");
    expect(texts(record, taskId)).toEqual(["Start", "One", "Two", "Looking"]);
    const said = now();

    expect(tellNow(two)[0]).toMatchObject({ kind: "message.steered", payload: { ordinal: 5 } });
    expect(texts(record, taskId)).toEqual(["Start", "One", "Looking", "Two"]);
    // The last message there is older than the reply above it.
    expect(lastAt(record, taskId)).toEqual([said, said]);
    says(start, "Told two");
    ends(start);
    const told = now() - 1;
    begins(one);
    expect(texts(record, taskId)).toEqual(["Start", "Looking", "Two", "Told two", "One"]);
    expect(lastAt(record, taskId)).toEqual([told, told]);
  });

  it.each([
    ["the line under a chat brought over", 1, "import-line:openclaw:import-1", "fresh-start"],
    ["a line only the owner is sent", 0, null, "bot-changed"],
    ["a line that a run went without accounts", 0, null, "accounts-off"],
  ])(
    "#6307: stands last, older than the reply above it, and %s between them, newer than both, isn't the chat's time",
    (_, imported, source, kind) => {
      const { record, db, taskId, send, begins, says, ends, now } = chat();
      const [start, one] = [send("Start"), send("One")];
      begins(start);
      says(start, "Looking");
      const said = now();
      ends(start);
      const line = send("Line");
      db.prepare("UPDATE tasks SET imported = ? WHERE id = ?").run(imported, taskId);
      db.prepare("UPDATE messages SET role = 'system', source = ?, line_json = ? WHERE id = ?").run(
        source,
        JSON.stringify({ kind }),
        line.messageId,
      );
      begins(one);
      const rows = db
        .prepare("SELECT text, created_at AS at FROM messages WHERE task_id = ? ORDER BY ordinal")
        .all(taskId);
      expect(rows.map(({ text }) => text)).toEqual(["Start", "Looking", "Line", "One"]);
      const at = rows.map((row) => Number(row.at));
      expect(at[2]).toBeGreaterThan(said);
      expect(at[3]).toBeLessThan(said);
      expect(lastAt(record, taskId)).toEqual([said, said]);
    },
  );

  it("#6307: takes the next place once a later one was told ahead of it, and keeps its own while nothing ran below it", () => {
    const { record, taskId, send, runs, tellNow } = chat();
    const [one, two, three] = [send("One"), send("Two"), send("Three")];
    tellNow(two);
    expect(texts(record, taskId)).toEqual(["One", "Two", "Three"]);
    expect(runs(two)).toBeUndefined();
    expect(runs(one)).toBe(4);
    expect(texts(record, taskId)).toEqual(["Two", "Three", "One"]);
    // The one that moved ran before this one, so this one takes the next place in its turn.
    expect(runs(three)).toBe(5);
    expect(texts(record, taskId)).toEqual(["Two", "One", "Three"]);
    const [four, five] = [send("Four"), send("Five")];
    expect([runs(four), runs(five)]).toEqual([undefined, undefined]);
  });

  it("#6307: another bot's message keeps its place, and so does the chat's first when that one is next", () => {
    const { record, db, taskId, send, runs, tellNow } = chat();
    const [one, two, three] = [send("One"), send("Two"), send("Three")];
    db.prepare("UPDATE messages SET from_bot = 'nova' WHERE id = ?").run(two.messageId);
    // Opened with its newest message alone, the chat still has the person's own that wait.
    const { messages, waits } = record.snapshot(taskId, 1);
    expect(messages.map(({ text }) => text)).toEqual(["Three"]);
    expect(waits?.map(({ text }) => text)).toEqual(["One"]);

    tellNow(three);
    expect([runs(three), runs(one), runs(two)]).toEqual([undefined, undefined, undefined]);
    expect(texts(record, taskId)).toEqual(["One", "Two", "Three"]);
    expect(record.snapshot(taskId, 1)).not.toHaveProperty("waits");
  });

  it("#6307: the line that tells the owner what others changed stands below it", async () => {
    const e = await engine();
    const taskId = e.chat(OWNERS);
    const send = (text: string) => {
      const messageId = e.commit("message.send", { taskId, text }, OWNERS).receipt.made[0]!;
      return { messageId, turnId: e.record.view((state) => state.turnOfMessage(messageId))!.id };
    };
    const [one, two] = [send("One"), send("Two")];
    const begin = (turnId: string) =>
      e.commit("turn.begin", { turnId, subscriptionId: "codex", canSteer: true });
    e.commit("queued.send-now", { messageId: two.messageId }, OWNERS);
    begin(two.turnId);
    e.end(two.turnId);
    await instructs(e, e.kit, "Be kind.");
    begin(one.turnId);
    expect(texts(e.record, taskId)).toEqual(["Two", "One", "Otto was changed."]);
  });
});

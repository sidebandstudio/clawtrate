// Where a message stands once a later one was told ahead of it (#6307): the place it takes as its
// turn begins, and the messages that keep theirs. No agent runs: the turns are begun and ended here.
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, onTestFinished } from "vitest";
import type { EngineRecord } from "../src/index.ts";
import { engine, instructs, OWNERS } from "./changed-bots.ts";
import { recordPath, testRecord } from "./helpers.ts";

const texts = (record: EngineRecord, taskId: string) =>
  record.snapshot(taskId).messages.map(({ text }) => text);

/** A chat whose messages wait, and what begins, ends and tells them. */
function chat() {
  const path = recordPath();
  const record = testRecord(path, { newId: randomUUID });
  const db = new DatabaseSync(path);
  onTestFinished(() => db.close());
  const commit = (kind: string, payload: Record<string, unknown>) => {
    const result = record.commit({ id: randomUUID(), kind, payload, at: 5000 });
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
  const tellNow = ({ messageId }: { messageId: string }) =>
    commit("queued.send-now", { messageId });
  return { record, db, taskId, send, runs, tellNow };
}

describe("#6307: a message a later one was told ahead of", () => {
  it("#6307: takes the next place as its turn begins, and an ordinary queue keeps its places", () => {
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

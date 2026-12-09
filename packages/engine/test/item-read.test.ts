import { describe, expect, it } from "vitest";
import { ITEM_DETAIL_MAX_BYTES, READ_SCOPES, type EngineRecord } from "../src/index.ts";
import { createTask, sendMessage, taskIdOf, testRecord } from "./helpers.ts";

let next = 0;
const run = (record: EngineRecord, kind: string, payload: Record<string, unknown>) =>
  record.commit({ id: `engine:item-${++next}`, kind, payload, at: 3000 });

/** A turn of the message `id` sent, begun, with one item whose detail is `detail`. */
function turnWithItem(record: EngineRecord, taskId: string, id: string, detail: unknown) {
  const turnId = String(sendMessage(record, taskId, id).events[0]?.payload.startsTurn);
  run(record, "turn.begin", { turnId });
  const item = { itemId: `${id}-step`, kind: "command", status: "completed", title: "ls" };
  run(record, "turn.item", { turnId, ...item, detail });
  run(record, "turn.end", { turnId, status: "finished" });
  return { turnId, itemId: item.itemId };
}

const read = (record: EngineRecord, payload: Record<string, unknown>) =>
  record.readers()["task.item"]?.(payload);

describe("task.item", () => {
  it("answers an older step as a snapshot carries a newer one, and nothing more", () => {
    const record = testRecord();
    const taskId = taskIdOf(createTask(record));
    const old = turnWithItem(record, taskId, "send-1", "total 8\nREADME.md");
    turnWithItem(record, taskId, "send-2", "newer");
    // A snapshot of the newest message alone no longer carries the older step.
    const page = record.snapshot(taskId, 1);
    expect(page.items.map((item) => item.turnId)).not.toContain(old.turnId);
    const whole = record.snapshot(taskId).items.find((item) => item.id === old.itemId);
    expect(read(record, { taskId, ...old })).toEqual({ value: { item: whole, cut: false } });
    expect(whole).toMatchObject({ detail: "total 8\nREADME.md", title: "ls" });
    expect(READ_SCOPES["task.item"]).toBe("read");
  });

  it("refuses a task, turn or step that does not exist or is another's", () => {
    const record = testRecord();
    const taskId = taskIdOf(createTask(record));
    const otherTask = taskIdOf(createTask(record, "create-2"));
    const one = turnWithItem(record, taskId, "send-1", null);
    const two = turnWithItem(record, otherTask, "send-2", null);
    const refused = (payload: Record<string, unknown>) =>
      (read(record, payload) as { refused?: string }).refused;
    expect(refused({ taskId: "nope", ...one })).toBe("That task does not exist.");
    expect(refused({ taskId, turnId: two.turnId, itemId: two.itemId })).toBe(
      "That turn is not in the task.",
    );
    expect(refused({ taskId, turnId: one.turnId, itemId: two.itemId })).toBe(
      "That step is not in the turn.",
    );
    expect(refused({ taskId, turnId: one.turnId })).toBe("Bad read.");
    expect(refused({ taskId, turnId: one.turnId, itemId: 7 })).toBe("Bad read.");
  });

  it("cuts a detail past the limit between whole characters and says so", () => {
    const record = testRecord();
    const taskId = taskIdOf(createTask(record));
    // Each "é\u0001" takes 2 + 6 bytes as JSON writes it.
    const long = "é\u0001".repeat(ITEM_DETAIL_MAX_BYTES / 4);
    const item = turnWithItem(record, taskId, "send-1", long);
    const answer = read(record, { taskId, ...item }) as {
      value: { item: { detail: string }; cut: boolean };
    };
    expect(answer.value.cut).toBe(true);
    const { detail } = answer.value.item;
    expect(long.startsWith(detail)).toBe(true);
    expect(Buffer.byteLength(JSON.stringify(detail)) - 2).toBeLessThanOrEqual(
      ITEM_DETAIL_MAX_BYTES,
    );
    expect(Buffer.byteLength(JSON.stringify(detail)) - 2).toBeGreaterThan(
      ITEM_DETAIL_MAX_BYTES - 8,
    );
  });
});

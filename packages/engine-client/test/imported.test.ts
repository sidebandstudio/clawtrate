// What an import writes into a followed task, folded from its events as the engine stores it.
import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createTask, taskIdOf, testRecord } from "../../engine/test/helpers.ts";
import { applyEvents, fromSnapshot } from "../src/fold/record.ts";
import { transcriptOf } from "../src/fold/transcript.ts";

describe("a followed task an import writes into", () => {
  it("folds the imported messages, turns and work items as a fresh snapshot has them", () => {
    const record = testRecord(undefined, { newId: randomUUID });
    const taskId = taskIdOf(createTask(record));
    let commands = 0;
    const commit = (kind: string, payload: Record<string, unknown>) =>
      record.commit({ id: `import-${++commands}`, kind, payload, at: 5000 + commands });
    commit("message.send", { taskId, text: "Hello" });
    const before = record.snapshot(taskId);
    const held = fromSnapshot({
      t: "task.snapshot",
      taskId,
      ...before,
      task: before.task ?? null,
    });

    const message = (source: string, role: string, text: string, at: number) => ({
      type: "message",
      source,
      role,
      text,
      at,
    });
    // Two pages: a turn with a call and its result, then a reply alone and a call without one.
    commit("import.messages", {
      taskId,
      entries: [
        message("s:1", "person", "What's on today?", 100),
        message("s:2", "bot", "Two meetings.", 110),
        { type: "call", id: "call-1", title: "calendar", at: 120 },
        { type: "result", id: "call-1", title: "calendar", text: "10:00", failed: false, at: 130 },
        message("s:3", "bot", "Standup at ten.", 140),
      ],
    });
    commit("import.messages", {
      taskId,
      entries: [
        message("s:4", "person", "And tomorrow?", 200),
        { type: "result", id: "call-2", title: "search", text: "none", failed: true, at: 210 },
        message("s:5", "bot", "Nothing yet.", 220),
      ],
    });
    commit("import.line", { taskId, importId: "import-1", product: "openclaw" });

    const folded = applyEvents(held, record.eventsAfter(held.sequence, { taskId }));
    const fresh = record.snapshot(taskId);
    expect(folded.messages.map((each) => each.text)).toContain("Standup at ten.");
    expect(folded.messages).toEqual(fresh.messages);
    expect(folded.turns).toEqual(fresh.turns);
    expect(folded.items).toEqual(fresh.items);
    expect(folded.sequence).toBe(fresh.sequence);

    // The fresh-start line is drawn from its fields, never its fallback text: an item with no
    // blocks, so it is no message.
    const line = folded.messages.find((each) => each.line !== null);
    const startLine = { kind: "fresh-start", product: "openclaw", at: expect.any(Number) };
    expect(line?.line).toEqual(startLine);
    const items = transcriptOf(taskId, folded, null).items;
    expect(items.find((item) => item.id === line?.id)).toMatchObject({
      role: "system",
      blocks: [],
      engineLine: startLine,
    });
    expect(items.map((item) => item.blocks[0])).toContainEqual({
      kind: "text",
      text: "Standup at ten.",
      messageId: expect.any(String),
    });
  });
});

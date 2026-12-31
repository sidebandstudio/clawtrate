// What an import writes into a followed task, folded from its events as the engine stores it.
import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createTask, taskIdOf, testRecord } from "../../engine/test/helpers.ts";
import { movedFor } from "../../engine/src/devices/whose.ts";
import { applyEvents, fromSnapshot } from "../src/fold/record.ts";
import { transcriptOf } from "../src/fold/transcript.ts";

describe("a followed task an import writes into", () => {
  it("#2531: a followed chat that moves here says who wrote each message", () => {
    const record = testRecord(undefined, { newId: randomUUID });
    const taskId = taskIdOf(createTask(record));
    const before = record.snapshot(taskId);
    const held = fromSnapshot({ t: "task.snapshot", taskId, ...before, task: before.task ?? null });
    const said = (source: string, by: unknown) => {
      const said = { type: "message", source, role: "person", text: source, at: 100 };
      return { ...said, by };
    };
    const entries = [
      said("mine", { who: "owner", owners: true }),
      said("Ana's", { who: "person", name: "Ana" }),
      said("nobody's", undefined),
    ];
    const from = { computer: "MacBook", others: true };
    const payload = { taskId, entries, from };
    record.commit({ id: "moved", kind: "import.messages", payload, at: 5000 });
    // As the engine's socket sends the page.
    const viewer = { owner: true, person: null, standing: "owner", scopes: ["manage"] } as never;
    const events = record.eventsAfter(held.sequence, { taskId }).map((event) => ({
      ...event,
      payload: record.view((state) => movedFor(state, event.payload, viewer)),
    }));
    const folded = applyEvents(held, events);
    expect(folded.messages).toEqual(record.snapshot(taskId).messages);
    const { items } = transcriptOf(taskId, folded, null);
    expect(items.map((item) => item.from)).toEqual([
      undefined,
      { name: "Ana, on MacBook" },
      { name: "MacBook didn't keep the name" },
    ]);
    expect(items.map((item) => item.writerUnknown)).toEqual([undefined, undefined, true]);
  });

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

    // As the engine's socket sends each page.
    const viewer = { owner: true, person: null, standing: "owner", scopes: ["manage"] } as never;
    const events = record
      .eventsAfter(held.sequence, { taskId })
      .map((event) =>
        event.kind === "import.messages"
          ? { ...event, payload: record.view((state) => movedFor(state, event.payload, viewer)) }
          : event,
      );
    const folded = applyEvents(held, events);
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
    const answers = items.filter((item) => item.role === "assistant");
    expect(answers).toHaveLength(3);
    for (const item of answers) {
      expect(item.answerToSave).toBeUndefined();
      const save = { messageId: item.id, saved: true };
      expect(record.saveAnswer(null, new Set(["codex"]), save, 6000)).toHaveProperty("refused");
    }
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

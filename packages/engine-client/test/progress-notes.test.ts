// A bot's progress notes as the engine marks them, folded live and read again from a snapshot,
// and the Mac's live line that says the latest one while the run works.
import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createTask, taskIdOf, testRecord } from "../../engine/test/helpers.ts";
import { statusLineFor } from "../../ui/src/live.ts";
import { applyEvents, fromSnapshot } from "../src/fold/record.ts";
import { transcriptOf } from "../src/fold/transcript.ts";

let n = 0;

function turnWithNotes() {
  const record = testRecord(undefined, { newId: randomUUID });
  const taskId = taskIdOf(createTask(record));
  const commit = (kind: string, payload: Record<string, unknown>) =>
    record.commit({ id: `c-${++n}`, kind, payload, at: 5000 + n });
  const snapshot = () =>
    fromSnapshot({
      t: "task.snapshot",
      taskId,
      ...record.snapshot(taskId),
      task: record.snapshot(taskId).task ?? null,
    });
  const sent = commit("message.send", { taskId, text: "Was it a good buy?" });
  const turnId = String(sent.events[0]?.payload.startsTurn);
  commit("turn.begin", { turnId });
  const held = snapshot();
  const say = (messageId: string, text: string) =>
    commit("turn.message", { turnId, messageId, text, whole: true });
  const act = (itemId: string) =>
    commit("turn.item", { turnId, itemId, kind: "command", status: "running", title: itemId });
  say("note-1", "I'm checking what this machine runs.\n\nThen I'll compare.");
  commit("turn.progress", { turnId, messageIds: ["note-1"], progress: true });
  act("look");
  const live = applyEvents(held, record.eventsAfter(held.sequence, { taskId }));
  say("answer", "It was a good buy.");
  const folded = applyEvents(held, record.eventsAfter(held.sequence, { taskId }));
  return { taskId, live, folded, reloaded: snapshot() };
}

describe("progress notes on the Mac", () => {
  it("#3704: a note keeps its mark live and after a reload, and the answer has none", () => {
    const { taskId, folded, reloaded } = turnWithNotes();
    for (const record of [folded, reloaded]) {
      const bot = transcriptOf(taskId, record, null).items.filter((i) => i.role === "assistant");
      expect(bot.map((item) => [item.messageId, item.progress])).toEqual([
        ["note-1", true],
        ["answer", undefined],
      ]);
    }
  });

  it("#3704: the live line says the latest note's first line while the run works", () => {
    const { taskId, live } = turnWithNotes();
    const transcript = transcriptOf(taskId, live, null);
    const run = transcript.runs.at(-1)!;
    const line = (thinking: boolean) =>
      statusLineFor(run, transcript, { connected: true, interactive: true, quiet: true, thinking })
        .phrase;
    expect(line(false)).toBe("I'm checking what this machine runs.");
    expect(line(true)).not.toContain("checking");
  });
});

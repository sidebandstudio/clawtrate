// When a bot's command ran, as the engine records it, against the time a task's files were read.
import { randomUUID } from "node:crypto";
import { commandsSince } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { createTask, taskIdOf, testRecord } from "../../engine/test/helpers.ts";
import { applyEvents, fromSnapshot } from "../src/fold/record.ts";
import { transcriptOf } from "../src/fold/transcript.ts";

/** A task whose turn ran `ls` from 5100 to 5200, as the runner reports it; and the record. */
function ranCommand(end: "completed" | "stopped") {
  const record = testRecord(undefined, { newId: randomUUID });
  const taskId = taskIdOf(createTask(record));
  let commands = 0;
  const commit = (kind: string, payload: Record<string, unknown>, at: number) =>
    record.commit({ id: `c-${++commands}`, kind, payload, at });
  const turnId = String(
    commit("message.send", { taskId, text: "List it" }, 5000).events[0]?.payload.startsTurn,
  );
  const snapshot = () => {
    const shown = record.snapshot(taskId);
    return fromSnapshot({ t: "task.snapshot", taskId, ...shown, task: shown.task ?? null });
  };
  const held = snapshot();
  commit("turn.begin", { turnId }, 5050);
  const item = { turnId, itemId: "w1", kind: "command", title: "ls", detail: null };
  commit("turn.item", { ...item, status: "running" }, 5100);
  if (end === "completed") commit("turn.item", { ...item, status: "completed" }, 5200);
  commit("turn.end", { turnId, status: end === "completed" ? "finished" : "stopped" }, 5200);
  const live = applyEvents(held, record.eventsAfter(held.sequence, { taskId }));
  return { snapshot: snapshot(), live };
}

describe("a command's time, on the engine", () => {
  it("F-448: its step carries when the engine recorded its start and end, read back or live", () => {
    const { snapshot, live } = ranCommand("completed");
    expect(live.items).toEqual(snapshot.items);
    for (const record of [snapshot, live]) {
      const [step] = transcriptOf("t", record, 1).runs[0]?.steps ?? [];
      expect(step).toMatchObject({ status: "done", startedAt: 5100, endedAt: 5200 });
    }
  });

  it("F-448: Files says commands ran since it was checked, and not once the check is later", () => {
    const { snapshot, live } = ranCommand("completed");
    for (const record of [snapshot, live]) {
      const transcript = transcriptOf("t", record, 1);
      expect(commandsSince(transcript, 5000)).toBe(true);
      expect(commandsSince(transcript, 5150)).toBe(true);
      expect(commandsSince(transcript, 5200)).toBe(false);
    }
  });

  it("F-448: a command its turn's stop cut off ended when the turn did", () => {
    const { snapshot, live } = ranCommand("stopped");
    expect(live.items).toEqual(snapshot.items);
    for (const record of [snapshot, live]) {
      const [step] = transcriptOf("t", record, 1).runs[0]?.steps ?? [];
      expect(step).toMatchObject({ startedAt: 5100, endedAt: 5200 });
      expect(commandsSince(transcriptOf("t", record, 1), 5150)).toBe(true);
    }
  });
});

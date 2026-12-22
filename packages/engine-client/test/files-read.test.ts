// The files the person gave the bot that a turn read (#3867), from the engine's record onto the run
// its answer is drawn with: folded live as read back, each once, in the order first read.
import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { createTask, taskIdOf, testRecord } from "../../engine/test/helpers.ts";
import { applyEvents, fromSnapshot } from "../src/fold/record.ts";
import { transcriptOf } from "../src/fold/transcript.ts";

type Read = { name: string; addedAt: number };

/** A turn whose items read `reads`, one list an item; its run, read back and folded live. */
function runs(...reads: (Read[] | undefined)[]) {
  const record = testRecord(undefined, { newId: randomUUID });
  const taskId = taskIdOf(createTask(record));
  let commands = 0;
  const commit = (kind: string, payload: Record<string, unknown>) =>
    record.commit({ id: `c-${++commands}`, kind, payload, at: 5000 + commands });
  const snapshot = () => {
    const shown = record.snapshot(taskId);
    return fromSnapshot({ t: "task.snapshot", taskId, ...shown, task: shown.task ?? null });
  };
  const held = snapshot();
  const sent = commit("message.send", { taskId, text: "When does it leave?" });
  const turnId = String(sent.events[0]?.payload.startsTurn);
  commit("turn.begin", { turnId });
  reads.forEach((filesRead, n) => {
    const item = { turnId, itemId: `r${n}`, kind: "tool_call", title: "Read", detail: null };
    commit("turn.item", { ...item, status: "running" });
    commit("turn.item", { ...item, status: "completed", filesRead });
  });
  commit("turn.end", { turnId, status: "finished" });
  const live = applyEvents(held, record.eventsAfter(held.sequence, { taskId }));
  const read = snapshot();
  expect(live.items).toEqual(read.items);
  return [read, live].map((each) => transcriptOf("t", each, 1).runs[0]!);
}

const trip = { name: "trip.txt", addedAt: 10 };
const seat = { name: "seat.txt", addedAt: 20 };

it("#3867: a run has the files its items read, each once, in the order first read, as last given", () => {
  for (const run of runs([seat], undefined, [trip], [{ ...seat, addedAt: 30 }]))
    expect(run.filesRead).toEqual([{ name: "seat.txt", addedAt: 30 }, trip]);
});

it("#3867: a run whose items say they read none has none", () => {
  for (const run of runs(undefined)) expect(run).not.toHaveProperty("filesRead");
});

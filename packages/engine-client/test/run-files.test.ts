// The files a bot's run changed, as the engine records them, on the steps Task details marks its
// files by (F-321) and reads the list and an open file again by (F-448).
import { randomUUID } from "node:crypto";
import { fileMarks, finishedChanges } from "@clawtrate/core";
import type { TaskChange } from "@clawtrate/engine/wire";
import { describe, expect, it } from "vitest";
import { createTask, taskIdOf, testRecord } from "../../engine/test/helpers.ts";
import { applyEvents, fromSnapshot } from "../src/fold/record.ts";
import { transcriptOf } from "../src/fold/transcript.ts";

/**
 * A task whose turn is running, its items reported as the runner reports them. `both` is the
 * task's transcript read back from the record and folded live from where it was first read.
 */
function running() {
  const record = testRecord(undefined, { newId: randomUUID });
  const taskId = taskIdOf(createTask(record));
  let commands = 0;
  const commit = (kind: string, payload: Record<string, unknown>) =>
    record.commit({ id: `c-${++commands}`, kind, payload, at: 5000 + commands });
  const turnId = String(
    commit("message.send", { taskId, text: "Tidy the notes" }).events[0]?.payload.startsTurn,
  );
  const snapshot = () => {
    const shown = record.snapshot(taskId);
    return fromSnapshot({ t: "task.snapshot", taskId, ...shown, task: shown.task ?? null });
  };
  const held = snapshot();
  commit("turn.begin", { turnId });
  return {
    item(itemId: string, kind: string, status: string, changes?: TaskChange[]) {
      const title = changes?.map((change) => change.path).join(", ") ?? "echo done > notes/b.md";
      commit("turn.item", { turnId, itemId, kind, title, status, detail: null, changes });
    },
    end: () => commit("turn.end", { turnId, status: "finished" }),
    both() {
      const live = applyEvents(held, record.eventsAfter(held.sequence, { taskId }));
      const read = snapshot();
      expect(live.items).toEqual(read.items);
      return [read, live].map((each) => transcriptOf("t", each, 1));
    },
  };
}

const steps = (transcript: ReturnType<typeof transcriptOf>) => transcript.runs[0]?.steps ?? [];

describe("the files a run changed, on the engine", () => {
  it("F-321: a step carries the paths the engine recorded it changing; a command's carries none", () => {
    const task = running();
    task.item("w1", "file_change", "running", [{ path: "notes/a.md", kind: "changed" }]);
    for (const transcript of task.both())
      expect(steps(transcript)[0]?.files).toEqual({
        paths: ["notes/a.md"],
        changed: null,
        created: null,
      });

    task.item("w1", "file_change", "completed", [{ path: "notes/a.md", kind: "made" }]);
    task.item("c1", "command", "completed");
    for (const transcript of task.both()) {
      const [change, command] = steps(transcript);
      expect(change?.files).toEqual({ paths: ["notes/a.md"], changed: true, created: null });
      expect(command).toMatchObject({ status: "done", commandBearing: true });
      expect(command).not.toHaveProperty("files");
    }
  });

  it("F-321: marks a file Changed this run while its run goes on and Changed last run once it ended; one that did not change, nothing", () => {
    const task = running();
    task.item("w1", "file_change", "running", [{ path: "notes/a.md", kind: "changed" }]);
    for (const transcript of task.both())
      expect(fileMarks(transcript)).toEqual(new Map([["notes/a.md", "writing"]]));

    task.item("w1", "file_change", "completed", [{ path: "notes/a.md", kind: "changed" }]);
    task.item("w2", "file_change", "completed", [
      { path: "notes/c.md", kind: "changed", applied: false },
    ]);
    task.item("c1", "command", "completed");
    for (const transcript of task.both())
      expect(fileMarks(transcript)).toEqual(new Map([["notes/a.md", "this-run"]]));

    task.end();
    for (const transcript of task.both())
      expect(fileMarks(transcript)).toEqual(new Map([["notes/a.md", "last-run"]]));
  });

  it("F-448: each change that finishes counts once, so Files reads its list and an open file again", () => {
    const task = running();
    task.item("w1", "file_change", "running", [{ path: "notes/a.md", kind: "changed" }]);
    task.item("c1", "command", "completed");
    for (const transcript of task.both()) expect(finishedChanges(transcript)).toBe(0);

    task.item("w1", "file_change", "completed", [{ path: "notes/a.md", kind: "changed" }]);
    for (const transcript of task.both()) expect(finishedChanges(transcript)).toBe(1);
  });
});

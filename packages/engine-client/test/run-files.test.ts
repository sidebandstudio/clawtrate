// The files a bot's run changed, as the engine records them, on the steps Task details marks its
// files by (F-321), names an open file's source and history by, and reads the list and an open
// file again by (F-448).
import { randomUUID } from "node:crypto";
import {
  commandsSince,
  fileChanges,
  fileMarks,
  fileSource,
  fileSteps,
  finishedChanges,
} from "@clawtrate/core";
import type { TaskChange } from "@clawtrate/engine/wire";
import { describe, expect, it } from "vitest";
import { createTask, taskIdOf, testRecord } from "../../engine/test/helpers.ts";
import { applyEvents, fromSnapshot } from "../src/fold/record.ts";
import { transcriptOf } from "../src/fold/transcript.ts";

/**
 * A task whose turn is running, its items reported as the runner reports them; `next` ends it and
 * starts another. `both` is the task's transcript read back from the record and folded live from
 * where it was first read.
 */
function running() {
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
  const turns: string[] = [];
  const begin = () => {
    const sent = commit("message.send", { taskId, text: "Tidy the notes" });
    turns.push(String(sent.events[0]?.payload.startsTurn));
    commit("turn.begin", { turnId: turns.at(-1) });
  };
  const end = () => commit("turn.end", { turnId: turns.at(-1), status: "finished" });
  begin();
  return {
    turns,
    item(itemId: string, kind: string, status: string, changes?: TaskChange[]) {
      const title = changes?.map((change) => change.path).join(", ") ?? "echo done > notes/b.md";
      const turnId = turns.at(-1);
      commit("turn.item", { turnId, itemId, kind, title, status, detail: null, changes });
    },
    end,
    next() {
      end();
      begin();
    },
    both() {
      const live = applyEvents(held, record.eventsAfter(held.sequence, { taskId }));
      const read = snapshot();
      expect(live.items).toEqual(read.items);
      return [read, live].map((each) => transcriptOf("t", each, 1));
    },
  };
}

type Transcript = ReturnType<typeof transcriptOf>;

/** The step and run Reader names as an open file's source, and those of its Changes, newest first. */
const told = (transcript: Transcript, path: string) => ({
  source: [fileSource(transcript, path)].map((step) => step && [step.stepId, step.runId])[0],
  changes: fileChanges(transcript, path).map((step) => [step.stepId, step.runId]),
});

const steps = (transcript: Transcript) => transcript.runs.flatMap((run) => run.steps);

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

  it("F-321: a file outside the bot's folder never stands for the folder's file of the same name: its marks, source and Changes stay the folder file's, whichever came first", () => {
    const outside: TaskChange = { path: "notes.md", kind: "changed", outside: true };
    const inside: TaskChange = { path: "notes.md", kind: "changed" };

    const after = running();
    after.item("w1", "file_change", "completed", [inside]);
    after.next();
    after.item("w2", "file_change", "running", [outside]);
    for (const transcript of after.both()) expect(fileMarks(transcript)).toEqual(new Map());
    after.item("w2", "file_change", "completed", [outside]);
    for (const transcript of after.both()) {
      expect(fileMarks(transcript)).toEqual(new Map());
      expect(told(transcript, "notes.md")).toEqual({
        source: ["tool:w1", after.turns[0]],
        changes: [["tool:w1", after.turns[0]]],
      });
      // It changed nothing an open file or the list reads, so neither is read again for it.
      expect(finishedChanges(transcript)).toBe(1);
      expect(steps(transcript).find((step) => step.id === "tool:w2")).toMatchObject({
        status: "done",
        details: { changed: true },
      });
    }

    const before = running();
    before.item("w1", "file_change", "completed", [outside]);
    for (const transcript of before.both()) {
      expect(fileMarks(transcript)).toEqual(new Map());
      expect(told(transcript, "notes.md")).toEqual({ source: null, changes: [] });
      expect(finishedChanges(transcript)).toBe(0);
    }
    before.next();
    before.item("w2", "file_change", "running", [outside, inside]);
    for (const transcript of before.both()) {
      expect(fileMarks(transcript)).toEqual(new Map([["notes.md", "writing"]]));
      // The write running is its source, as on the gateway; the outside one before is not.
      expect(told(transcript, "notes.md")).toEqual({
        source: ["tool:w2", before.turns[1]],
        changes: [],
      });
    }
    before.item("w2", "file_change", "completed", [outside, inside]);
    for (const transcript of before.both()) {
      expect(fileMarks(transcript)).toEqual(new Map([["notes.md", "this-run"]]));
      expect(told(transcript, "notes.md")).toEqual({
        source: ["tool:w2", before.turns[1]],
        changes: [["tool:w2", before.turns[1]]],
      });
      expect(finishedChanges(transcript)).toBe(1);
    }
  });

  it("F-321: a change that did not happen is no file's source or change: one only unapplied leaves the earlier edit as it was, and a mixed one credits only the file it changed", () => {
    const task = running();
    task.item("w1", "file_change", "completed", [{ path: "plan.md", kind: "changed" }]);
    task.next();
    const earlier = { source: ["tool:w1", task.turns[0]], changes: [["tool:w1", task.turns[0]]] };

    task.item("w2", "file_change", "running", [{ path: "plan.md", kind: "changed" }]);
    for (const transcript of task.both())
      expect(fileMarks(transcript)).toEqual(new Map([["plan.md", "writing"]]));
    task.item("w2", "file_change", "completed", [
      { path: "plan.md", kind: "changed", applied: false },
    ]);
    for (const transcript of task.both()) {
      expect(fileMarks(transcript)).toEqual(new Map());
      expect(told(transcript, "plan.md")).toEqual(earlier);
      expect(finishedChanges(transcript)).toBe(1);
      // Its card says it changed nothing.
      const step = steps(transcript).find((each) => each.id === "tool:w2");
      expect(step).toMatchObject({ status: "done", details: { changed: false } });
      expect(step).not.toHaveProperty("files");
    }

    task.item("w3", "file_change", "completed", [
      { path: "plan.md", kind: "changed", applied: false },
      { path: "notes/a.md", kind: "made" },
    ]);
    for (const transcript of task.both()) {
      expect(fileMarks(transcript)).toEqual(new Map([["notes/a.md", "this-run"]]));
      expect(told(transcript, "plan.md")).toEqual(earlier);
      expect(told(transcript, "notes/a.md")).toEqual({
        source: ["tool:w3", task.turns[1]],
        changes: [["tool:w3", task.turns[1]]],
      });
      expect(finishedChanges(transcript)).toBe(2);
    }
    task.end();
    for (const transcript of task.both())
      expect(fileMarks(transcript)).toEqual(new Map([["notes/a.md", "last-run"]]));
  });

  it("F-321: a change that failed and a command mark nothing and leave the source as it was; the open file says the write didn't finish, and Files that commands ran", () => {
    const task = running();
    task.item("w1", "file_change", "completed", [{ path: "plan.md", kind: "changed" }]);
    task.next();
    task.item("w2", "file_change", "running", [{ path: "plan.md", kind: "changed" }]);
    task.item("w2", "file_change", "failed", [{ path: "plan.md", kind: "changed" }]);
    task.item("c1", "command", "running");
    for (const transcript of task.both()) {
      expect(fileMarks(transcript)).toEqual(new Map());
      expect(told(transcript, "plan.md")).toEqual({
        source: ["tool:w1", task.turns[0]],
        changes: [["tool:w1", task.turns[0]]],
      });
      // What Reader reads to say the write didn't finish once its mark goes.
      expect(fileSteps(transcript, "plan.md").at(-1)).toMatchObject({
        stepId: "tool:w2",
        status: "failed",
      });
      expect(finishedChanges(transcript)).toBe(2);
      expect(commandsSince(transcript, Number.MAX_SAFE_INTEGER)).toBe(true);
    }
    task.item("c1", "command", "completed");
    for (const transcript of task.both()) {
      expect(fileMarks(transcript)).toEqual(new Map());
      expect(commandsSince(transcript, 0)).toBe(true);
      expect(commandsSince(transcript, Number.MAX_SAFE_INTEGER)).toBe(false);
    }
  });
});

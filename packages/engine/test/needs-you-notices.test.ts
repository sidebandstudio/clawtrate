// One request, one notification, as the engine's record moves a task's waiting about: a question
// left open by its run, an approval a later run asks, and the question waiting again once that run
// ends. The record's own task list feeds the app's notifier, as an app's does.
import { describe, expect, it } from "vitest";
import { createNotifier, type NoticeState, type TaskNotice } from "../../core/src/notifications.ts";
import type { Task } from "../../core/src/types.ts";
import type { EngineRecord, ShellTask } from "../src/index.ts";
import { taskIdOf, testRecord } from "./helpers.ts";

let commands = 0;
const run = (record: EngineRecord, kind: string, payload: Record<string, unknown>, at = 1000) =>
  record.commit({ id: `cmd-${++commands}`, kind, payload, at });

function started(record: EngineRecord, taskId: string, at: number): string {
  const turnId = String(
    run(record, "message.send", { taskId, text: "Go" }, at).events[0]?.payload.startsTurn,
  );
  run(record, "turn.begin", { turnId, canSteer: false }, at);
  return turnId;
}

const ask = (record: EngineRecord, turnId: string, requestId: string, kind: string) =>
  run(record, "turn.request", {
    turnId,
    requestId,
    kind,
    prompt: "Which?",
    options: [{ id: "yes", label: "Yes" }],
    status: "open",
  });

/** The app's state of the one task, as the record lists it, on one engine's connection. */
function stateOf(row: ShellTask): NoticeState {
  const task: Task = {
    key: row.id,
    botId: "bot-1",
    sessionId: row.id,
    title: "Water the beds",
    preview: null,
    updatedAt: 1,
    status: row.status as Task["status"],
    unread: false,
    ...(row.waitingFor ? { waitingFor: row.waitingFor as "question" | "approval" } : {}),
    ...(row.asking
      ? {
          asking: {
            requestId: row.asking.requestId,
            kind: row.asking.kind,
            prompt: row.asking.prompt,
            createdAt: row.asking.createdAt,
          },
        }
      : {}),
  };
  const read = { gatewayId: "engine-1", target: 1, connectedAt: 1 };
  return {
    connection: { status: "connected", gatewayUrl: "ws://127.0.0.1:1", ...read },
    discovery: { tasksRead: read, botsRead: read },
    bots: [{ id: "bot-1", name: "Fern" }],
    tasksByBot: { "bot-1": [task] },
  } as unknown as NoticeState;
}

describe("#3783: notifications from the record", () => {
  it("a still-open question is told of once if the next run asks for approval and ends", () => {
    const record = testRecord();
    const taskId = taskIdOf(run(record, "task.create", { botId: "bot-1" }));
    const shown: TaskNotice[] = [];
    const notifier = createNotifier({
      view: () => ({ onScreenBot: null, focused: false, off: [] }),
      show: (notice) => shown.push(notice),
      setTimer: () => null,
      clearTimer: () => {},
    });
    const follow = () => {
      const row = record.shell().tasks.find((each) => each.id === taskId)!;
      notifier.update(stateOf(row), true);
      return [row.status, row.asking?.requestId ?? null];
    };
    const first = started(record, taskId, 2000);
    follow();
    ask(record, first, "q1", "question");
    expect(follow()).toEqual(["waiting", "q1"]);
    run(record, "turn.end", { turnId: first, status: "finished" });
    expect(follow()).toEqual(["waiting", "q1"]);
    const next = started(record, taskId, 4000);
    expect(follow()).toEqual(["running", null]);
    ask(record, next, "a2", "approval");
    expect(follow()).toEqual(["waiting", "a2"]);
    run(record, "turn.end", { turnId: next, status: "finished" });
    expect(follow()).toEqual(["waiting", "q1"]);
    expect(shown.map((each) => each.requestId)).toEqual(["q1", "a2"]);
  });
});

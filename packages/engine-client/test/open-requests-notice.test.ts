// A question's or an approval's notification, settled from the open requests the engine's own record
// lists for its task, folded as the app folds them.
import { describe, expect, it } from "vitest";
import { requestSettled, type NoticeState } from "../../core/src/notifications.ts";
import type { EngineRecord, ShellTask } from "../../engine/src/index.ts";
import { taskIdOf, testRecord } from "../../engine/test/helpers.ts";
import { taskOf } from "../src/fold/shell.ts";

let commands = 0;
const run = (record: EngineRecord, kind: string, payload: Record<string, unknown>, at = 1000) =>
  record.commit({ id: `cmd-${++commands}`, kind, payload, at });

function started(record: EngineRecord, taskId: string, at = 2000): string {
  const turnId = String(
    run(record, "message.send", { taskId, text: "Go" }, at).events[0]?.payload.startsTurn,
  );
  run(record, "turn.begin", { turnId, canSteer: false }, at);
  return turnId;
}

const ask = (
  record: EngineRecord,
  turnId: string,
  requestId: string,
  kind: "question" | "approval" = "question",
) =>
  run(record, "turn.request", {
    turnId,
    requestId,
    kind,
    prompt: "Which?",
    options: [{ id: "yes", label: "Yes" }],
    status: "open",
  });

const answer = (record: EngineRecord, taskId: string, turnId: string, requestId: string) =>
  run(record, "request.answer", { taskId, turnId, requestId, answer: { optionId: "yes" } });

const listed = (record: EngineRecord, taskId: string): ShellTask =>
  record.shell().tasks.find((task) => task.id === taskId)!;

/** The app's state of the one task, folded from the record's row as the engine client folds it. */
function stateOf(row: ShellTask | undefined, gatewayId = "engine-1"): NoticeState {
  const read = { gatewayId, target: 1, connectedAt: 1 };
  return {
    connection: { status: "connected", gatewayUrl: "ws://127.0.0.1:1", ...read },
    discovery: { tasksRead: read, botsRead: read },
    bots: [{ id: "bot-1", name: "Fern" }],
    tasksByBot: { "bot-1": row === undefined ? [] : [taskOf(row, undefined)] },
  } as unknown as NoticeState;
}

/** A question's or an approval's notice from engine-1, named as its card is. */
const notice = (taskId: string, turnId: string, requestId: string) => ({
  gatewayId: "engine-1",
  botId: "bot-1",
  taskKey: taskId,
  sessionId: taskId,
  requestId: `${turnId}:${requestId}`,
});

describe("a request's notification", () => {
  it("#3923: settles once its request is answered while its task keeps working, and never while it is open", () => {
    const record = testRecord();
    const taskId = taskIdOf(run(record, "task.create", { botId: "bot-1" }));
    const first = started(record, taskId);
    ask(record, first, "q1");
    ask(record, first, "q2");
    const settled = (requestId: string, turnId = first) =>
      requestSettled(notice(taskId, turnId, requestId), stateOf(listed(record, taskId)));
    expect([settled("q1"), settled("q2")]).toEqual([false, false]);
    // Answered on another device: the task still waits, on the other question.
    answer(record, taskId, first, "q1");
    expect(listed(record, taskId).status).toBe("waiting");
    expect([settled("q1"), settled("q2")]).toEqual([true, false]);
    // The run ends with q2 open, and a later message starts another run.
    run(record, "turn.end", { turnId: first, status: "finished" });
    const next = started(record, taskId, 4000);
    ask(record, next, "a3", "approval");
    expect(settled("q2")).toBe(false);
    answer(record, taskId, first, "q2");
    expect(listed(record, taskId).status).toBe("waiting");
    expect([settled("q2"), settled("a3", next)]).toEqual([true, false]);
  });

  it("#3923: stays while a row without the list, or another engine's rows, can't tell", () => {
    const record = testRecord();
    const taskId = taskIdOf(run(record, "task.create", { botId: "bot-1" }));
    const turnId = started(record, taskId);
    ask(record, turnId, "q1");
    ask(record, turnId, "q2");
    answer(record, taskId, turnId, "q1");
    const { openRequests: _left, ...older } = listed(record, taskId);
    expect(requestSettled(notice(taskId, turnId, "q1"), stateOf(older))).toBe(false);
    expect(
      requestSettled(notice(taskId, turnId, "q1"), stateOf(listed(record, taskId), "engine-2")),
    ).toBe(false);
    expect(requestSettled(notice(taskId, turnId, "q1"), stateOf(listed(record, taskId)))).toBe(
      true,
    );
  });
});

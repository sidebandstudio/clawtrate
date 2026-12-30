// A question's or an approval's notification, settled from the open requests the engine's own record
// lists for its task, folded as the app folds them.
import { describe, expect, it } from "vitest";
import { createNotifier, requestSettled, type NoticeState } from "../../core/src/notifications.ts";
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

describe("a run that ends while an earlier run's question waits in its chat", () => {
  /** A routine's run that asked `q1` in its chat, and what the app tells of that chat from then on. */
  function chat() {
    const record = testRecord();
    const schedule = { kind: "every", ms: 3_600_000, anchor: 9_000_000 };
    const routine = { botId: "bot-1", name: "Notes", text: "Sort them.", schedule };
    const made = run(record, "checkin.create", routine).events[0]!.payload.checkIn;
    const { id: checkInId } = made as { id: string };
    /** Run now: a run in a chat of its own, begun. */
    const runNow = () => {
      const { events } = run(record, "checkin.run", { checkInId }, 2000);
      const sent = events.find((event) => event.kind === "message.sent")!;
      const turnId = String(sent.payload.startsTurn);
      run(record, "turn.begin", { turnId, canSteer: false }, 2000);
      return { taskId: sent.taskId!, turnId };
    };
    const { taskId, turnId: first } = runNow();
    const told: string[] = [];
    const timers: (() => void)[] = [];
    const notifier = createNotifier({
      view: () => ({ onScreenBot: null, focused: false, off: [] }),
      show: ({ event, body }) => told.push(event === "failed" ? body.split("\n").at(-1)! : event),
      setTimer: (due) => timers.push(due),
      clearTimer: (timer) => void (timers[Number(timer) - 1] = () => {}),
    });
    const look = () => notifier.update(stateOf(listed(record, taskId)), true);
    const end = (
      turnId: string,
      status: "finished" | "failed" | "stopped",
      failureKind?: string,
    ) => {
      run(record, "turn.end", { turnId, status, ...(failureKind && { failureKind }) });
      look();
      for (const due of timers.splice(0)) due();
    };
    const begin = (at: number) => {
      const turnId = started(record, taskId, at);
      look();
      return turnId;
    };
    /** The routine's next run asks, which closes `q1`. */
    const close = () => {
      ask(record, runNow().turnId, "q3");
      look();
    };
    look();
    ask(record, first, "q1");
    look();
    return { record, taskId, told, look, end, begin, first, close };
  }

  it("#5349: tells of each run once, however it ended, and never of the question again", () => {
    const e = chat();
    e.end(e.first, "finished");
    expect(e.told).toEqual(["question"]);
    e.end(e.begin(3000), "finished");
    expect(e.told).toEqual(["question", "finished"]);
    e.end(e.begin(4000), "failed", "other");
    e.end(e.begin(5000), "failed", "machine-away");
    e.end(e.begin(6000), "stopped");
    e.look();
    expect(e.told.slice(2)).toEqual([
      "Couldn't finish.",
      "Disconnected. We couldn't confirm how this run ended.",
    ]);
  });

  it("#7370: a run the time limit stopped is told of once while an earlier question waits, which stays", () => {
    const e = chat();
    e.end(e.first, "finished");
    const late = e.begin(3000);
    run(e.record, "turn.limit", { turnId: late });
    e.end(late, "stopped");
    e.look();
    expect(e.told).toEqual(["question", "Stopped at the time limit."]);
    expect(listed(e.record, e.taskId)).toMatchObject({
      ...{ status: "waiting", asking: { requestId: "q1" } },
      openRequests: [{ requestId: "q1", turnId: e.first }],
    });
    // Nor again as the question closes, which leaves the chat stopped.
    e.close();
    expect(listed(e.record, e.taskId)).toMatchObject({ status: "stopped", endedAs: "time-limit" });
    expect(e.told).toHaveLength(2);
  });

  it("#5349: a run that asked and then failed is told of as it fails, not as its question closes", () => {
    const e = chat();
    e.end(e.first, "failed", "other");
    expect(e.told).toEqual(["question", "Couldn't finish."]);
    e.close();
    expect(listed(e.record, e.taskId).status).toBe("failed");
    expect(e.told).toHaveLength(2);
  });

  it("#5349: a question that closes tells of no finished run, its own or a later one's", () => {
    const own = chat();
    own.end(own.first, "finished");
    own.close();
    expect(own.told).toEqual(["question"]);
    const later = chat();
    later.end(later.first, "finished");
    const next = later.begin(3000);
    ask(later.record, next, "q2");
    later.look();
    later.end(next, "finished");
    // The later one's own question closes first: the earlier one still waits.
    answer(later.record, later.taskId, next, "q2");
    later.look();
    later.close();
    expect(later.told.filter((each) => each !== "question")).toEqual([]);
  });
});

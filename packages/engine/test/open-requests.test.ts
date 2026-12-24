// Every request a task at work still has open, as the shell lists it (`openRequests`).
import { describe, expect, it } from "vitest";
import { OPEN_REQUESTS_MAX, type EngineRecord, type ShellTask } from "../src/index.ts";
import { taskIdOf, testRecord } from "./helpers.ts";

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

describe("open requests", () => {
  it("#3923: a task at work lists every request of it still open, oldest first, and each leaves the list once answered", () => {
    const record = testRecord();
    const taskId = taskIdOf(run(record, "task.create", { botId: "bot-1" }));
    expect(listed(record, taskId).openRequests).toBeUndefined();
    const turnId = started(record, taskId);
    expect(listed(record, taskId)).toMatchObject({ status: "running", openRequests: [] });
    ask(record, turnId, "q1");
    ask(record, turnId, "q2");
    ask(record, turnId, "a3", "approval");
    expect(listed(record, taskId).openRequests).toEqual([
      { requestId: "q1", turnId },
      { requestId: "q2", turnId },
      { requestId: "a3", turnId },
    ]);
    answer(record, taskId, turnId, "q2");
    expect(listed(record, taskId)).toMatchObject({
      status: "waiting",
      openRequests: [
        { requestId: "q1", turnId },
        { requestId: "a3", turnId },
      ],
    });
  });

  it("#4124: a question its program marks secret is kept as one, and an approval or another question isn't", () => {
    const record = testRecord();
    const taskId = taskIdOf(run(record, "task.create", { botId: "bot-1" }));
    const turnId = started(record, taskId);
    const asks = [
      { requestId: "q1", kind: "question", secret: true },
      { requestId: "q2", kind: "question", secret: "yes" },
      { requestId: "a3", kind: "approval", secret: true },
    ];
    for (const each of asks)
      run(record, "turn.request", {
        ...{ turnId, prompt: "The key?", options: [], status: "open" },
        ...each,
      });
    const requests = () => record.view((state) => state.requestsOf(turnId));
    expect(requests().map(({ secret }) => secret)).toEqual([true, undefined, undefined]);
    // Answered, it still is one.
    run(record, "request.answer", { taskId, turnId, requestId: "q1", answer: { text: "k" } });
    expect(requests()[0]).toMatchObject({ status: "answered", secret: true });
  });

  it("#4317: a waiting task's request is live while its turn runs, and not once that turn has ended", () => {
    const record = testRecord();
    const taskId = taskIdOf(run(record, "task.create", { botId: "bot-1" }));
    const turnId = started(record, taskId);
    ask(record, turnId, "q1");
    expect(listed(record, taskId)).toMatchObject({
      status: "waiting",
      asking: { requestId: "q1", live: true },
    });
    run(record, "turn.end", { turnId, status: "finished" });
    const left = listed(record, taskId);
    expect(left).toMatchObject({ status: "waiting", asking: { requestId: "q1" } });
    expect(left.asking).not.toHaveProperty("live");
  });

  it("#3923: a running task lists the question an earlier run left open, until it is answered", () => {
    const record = testRecord();
    const taskId = taskIdOf(run(record, "task.create", { botId: "bot-1" }));
    const first = started(record, taskId);
    ask(record, first, "q1");
    run(record, "turn.end", { turnId: first, status: "finished" });
    const next = started(record, taskId, 4000);
    expect(listed(record, taskId)).toMatchObject({
      status: "running",
      openRequests: [{ requestId: "q1", turnId: first }],
    });
    answer(record, taskId, first, "q1");
    const row = listed(record, taskId);
    expect(["waiting", "running", "queued"]).toContain(row.status);
    expect(row.openRequests).toEqual([]);
    run(record, "turn.end", { turnId: next, status: "finished" });
  });

  it("#3923: a task no longer at work, or with more open than the list holds, leaves the list out", () => {
    const record = testRecord();
    const stopped = taskIdOf(run(record, "task.create", { botId: "bot-1" }));
    const turnId = started(record, stopped);
    ask(record, turnId, "a1", "approval");
    run(record, "turn.end", { turnId, status: "stopped" });
    expect(listed(record, stopped).status).toBe("stopped");
    expect(listed(record, stopped).openRequests).toBeUndefined();

    const many = taskIdOf(run(record, "task.create", { botId: "bot-1" }));
    const asking = started(record, many);
    for (let at = 0; at < OPEN_REQUESTS_MAX; at += 1) ask(record, asking, `q${at}`);
    expect(listed(record, many).openRequests).toHaveLength(OPEN_REQUESTS_MAX);
    ask(record, asking, "one-more");
    expect(listed(record, many).openRequests).toBeUndefined();
    expect(listed(record, many).asking?.requestId).toBe("q0");
  });
});

// Every request a task at work still has open, as the shell lists it (`openRequests`).
import { describe, expect, it } from "vitest";
import { OPEN_REQUESTS_MAX, type EngineRecord, type ShellTask } from "../src/index.ts";
import { answerOf, isInWords, isNo } from "../src/turns/commands.ts";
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

  it("#6256: several options chosen together are one answer, in the question's order", () => {
    const record = testRecord();
    const taskId = taskIdOf(run(record, "task.create", { botId: "bot-1" }));
    const turnId = started(record, taskId);
    const options = ["North", "South", "East"].map((label, at) => ({ id: `${at + 1}`, label }));
    options.push({ id: "decline", label: "Decline" });
    const open = (requestId: string, more = {}) =>
      run(record, "turn.request", {
        ...{ turnId, requestId, kind: "question", prompt: "Which beds?", options, status: "open" },
        ...more,
      });
    open("q1", { several: true });
    open("q2");
    open("q3", { several: true });
    open("q4", { several: true });
    const give = (requestId: string, answer: unknown) =>
      run(record, "request.answer", { taskId, turnId, requestId, answer });
    const answers = () =>
      record.view((state) => state.requestsOf(turnId)).map(({ answer }) => answer);
    const wrong = [
      ["q2", ["1", "3"]], // A question that takes one.
      ["q1", []],
      ["q1", ["1", "1"]],
      ["q1", ["1", "9"]],
      ["q1", ["1", "decline"]],
      ["q1", "13"],
    ] as const;
    for (const [requestId, optionIds] of wrong)
      expect(give(requestId, { optionIds }).receipt, String(optionIds)).toMatchObject({
        status: "refused",
        error: "That is not an answer to the question.",
      });
    expect(answers()).toEqual([null, null, null, null]);
    // Chosen, not typed: nothing of theirs is written into the chat.
    const [q1] = record.view((state) => state.requestsOf(turnId));
    const inWords = (answer: unknown) => isInWords(answerOf({ answer }, q1!)!);
    expect(inWords({ optionIds: ["1", "3"] })).toBe(false);
    expect(inWords({ text: "North, East" })).toBe(true);
    // One form at a time, in every way they can be put together.
    for (const mixed of [
      { optionId: "decline", optionIds: ["1", "3"] },
      { optionId: "decline", text: "North" },
      { optionId: "decline", optionIds: ["1", "3"], text: "North, East" },
      { optionId: "1", text: "North" },
      { optionIds: ["1", "3"], text: "North, East" },
      { optionId: null, text: "North" },
      {},
      null,
    ])
      expect(give("q1", mixed).receipt, JSON.stringify(mixed)).toMatchObject({
        status: "refused",
        error: "That is not an answer to the question.",
      });
    expect(answers()).toEqual([null, null, null, null]);
    give("q1", { optionIds: ["3", "1"] });
    // One of them, and what an older app gives: one option, or words.
    give("q3", { optionIds: ["2"] });
    give("q4", { optionId: "decline" });
    expect(answers()).toEqual([
      { text: "North, East", optionIds: ["1", "3"] },
      null,
      { optionId: "2" },
      { optionId: "decline" },
    ]);
    const said = record.view((state) => state.messages(taskId)).filter(({ answers }) => answers);
    expect(said.map(({ text }) => text)).toEqual(["North, East", "South", "Decline"]);
  });

  it("#6256: a question's option counts as itself, whatever it is called", () => {
    const record = testRecord();
    const turnId = started(record, taskIdOf(run(record, "task.create", { botId: "bot-1" })));
    // A question's options can go by their own words, as Codex's do.
    const names = ["cancel", "reject", "denied", "abort", "reject_once"];
    const named = (labels: string[]) => labels.map((label) => ({ id: label, label }));
    const skip = { id: "decline", label: "Skip" };
    const read = (kind: string, options: object[], optionId: string) => {
      const requestId = `r-${(commands += 1)}`;
      const card = { turnId, requestId, kind, prompt: "Which?", options, status: "open" };
      run(record, "turn.request", card);
      const request = record.view((state) => state.request(turnId, requestId))!;
      const given = answerOf({ answer: { optionId } }, request);
      expect(given, optionId).toEqual({ optionId });
      return isNo(given!, request);
    };
    for (const name of [...names, "North"])
      expect(read("question", [...named([...names, "North"]), skip], name), name).toBe(false);
    expect(read("question", [...named(names), skip], "decline")).toBe(true);
    // One the bot itself calls so is an answer too, and is told to it as one.
    expect(read("question", [...named(["accept", "decline"]), skip], "decline")).toBe(false);
    // An approval's options are its program's, which has more than one no.
    for (const name of [...names, "decline"])
      expect(read("approval", named([name, "accept"]), name), name).toBe(true);
    expect(read("approval", named(["decline", "accept"]), "accept")).toBe(false);
  });

  it("#6256: an option with a comma in its own words goes as it is, and which were chosen is kept", () => {
    const record = testRecord();
    const taskId = taskIdOf(run(record, "task.create", { botId: "bot-1" }));
    const turnId = started(record, taskId);
    const options = ["North, by the wall", "South", "East"].map((label, at) => ({
      id: `${at + 1}`,
      label,
    }));
    const asked = { turnId, requestId: "q1", kind: "question", prompt: "Which beds?", options };
    run(record, "turn.request", { ...asked, several: true, status: "open" });
    const chosen = { taskId, turnId, requestId: "q1", answer: { optionIds: ["1", "3"] } };
    run(record, "request.answer", chosen);
    const [request] = record.view((state) => state.requestsOf(turnId));
    expect(request!.answer).toEqual({ text: "North, by the wall, East", optionIds: ["1", "3"] });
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

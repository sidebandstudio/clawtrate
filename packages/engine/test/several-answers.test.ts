// A question that takes several of its options: how the engine keeps it and its answer, whichever
// app the answer comes from.
import { expect, it, onTestFinished } from "vitest";
import type { EngineRecord } from "../src/index.ts";
import { recordPath, taskIdOf, testRecord } from "./helpers.ts";

const NOT_AN_ANSWER = "That is not an answer to the question.";
const OPTIONS = [
  ...["North, by the wall", "South", "East"].map((label, at) => ({ id: `${at + 1}`, label })),
  { id: "decline", label: "Decline" },
];

let commands = 0;
const run = (record: EngineRecord, kind: string, payload: Record<string, unknown>) =>
  record.commit({ id: `cmd-${++commands}`, kind, payload, at: 1000 });

/** A running turn that asks each of `questions`, by its id. */
function asking(record: EngineRecord, questions: Record<string, object>) {
  const taskId = taskIdOf(run(record, "task.create", { botId: "bot-1" }));
  const sent = run(record, "message.send", { taskId, text: "Go" });
  const turnId = String(sent.events[0]!.payload.startsTurn);
  run(record, "turn.begin", { turnId, canSteer: false });
  for (const [requestId, more] of Object.entries(questions))
    run(record, "turn.request", {
      ...{ turnId, requestId, kind: "question", prompt: "Which beds?", status: "open" },
      ...{ options: OPTIONS, ...more },
    });
  const give = (requestId: string, answer: unknown) => {
    const { receipt } = run(record, "request.answer", { turnId, requestId, answer });
    return receipt.error ?? receipt.status;
  };
  return { taskId, turnId, give };
}

it("#6256: options chosen together are kept in the question's order, for the bot and the chat, also after a restart", () => {
  const path = recordPath();
  const before = testRecord(path);
  const { taskId, give } = asking(before, { beds: { several: true } });
  expect(give("beds", { optionIds: ["3", "1"] })).toBe("accepted");
  before.close();
  const record = testRecord(path);
  onTestFinished(() => record.close());
  const { requests, messages } = record.snapshot(taskId);
  const text = "North, by the wall, East";
  expect(requests).toMatchObject([
    { status: "answered", several: true, answer: { text, optionIds: ["1", "3"] } },
  ]);
  expect(messages.at(-1)).toMatchObject({ role: "person", text, answers: { requestId: "beds" } });
});

it("#6256: an app from before it answers with one option, words or Decline, as it did", () => {
  const record = testRecord();
  onTestFinished(() => record.close());
  const several = { several: true };
  const { taskId, give } = asking(record, { one: several, words: several, none: several });
  const answers = [{ optionId: "2" }, { text: "The old one" }, { optionId: "decline" }];
  expect(["one", "words", "none"].map((id, at) => give(id, answers[at]))).toEqual(
    answers.map(() => "accepted"),
  );
  expect(record.snapshot(taskId).requests.map(({ answer }) => answer)).toEqual(answers);
});

it("#6256: options that aren't several of the question's own are refused, and it stays open", () => {
  const record = testRecord();
  onTestFinished(() => record.close());
  const { taskId, give } = asking(record, {
    beds: { several: true },
    one: {},
    approval: { kind: "approval", several: true },
  });
  for (const optionIds of [[], ["1", "1"], ["1", "9"], ["1", "decline"], "13", null])
    expect(give("beds", { optionIds }), String(optionIds)).toBe(NOT_AN_ANSWER);
  // Who may answer is judged by the one option, so it never brings others along.
  expect(give("beds", { optionId: "cancel", optionIds: ["1", "3"] })).toBe(NOT_AN_ANSWER);
  for (const id of ["one", "approval"])
    expect(give(id, { optionIds: ["1", "3"] }), id).toBe(NOT_AN_ANSWER);
  const { requests } = record.snapshot(taskId);
  expect(requests.map(({ status, answer }) => [status, answer])).toEqual(
    requests.map(() => ["open", null]),
  );
  expect(requests.map(({ several }) => several)).toEqual([true, undefined, undefined]);
});

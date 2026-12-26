// A run's actions as one line above its reply on iPhone, and opened where each call stood, from
// plain fixtures of core's run model: the runs, their calls and the rows around them.

import {
  callFromStep,
  emptyActivity,
  newRun,
  type ApprovalCard,
  type Run,
  type Step,
  type Task,
  type Transcript,
  type TranscriptBlock,
} from "@clawtrate/core";
import { expect, it } from "vitest";
import { withOutgoing } from "../src/presentation/outbox.ts";
import { withQuestions, type ChatShownRow } from "../src/presentation/questions.ts";
import { runUnfolds, withRunActivity, type ActivityRow } from "../src/presentation/run-activity.ts";
import { chatRows } from "../src/transcript.ts";
import { said, stepText, toolStep } from "./fixtures/run-model.ts";

const TASK: Task = {
  key: "agent:otto:survey",
  botId: "otto",
  sessionId: null,
  title: "Survey",
  preview: null,
  updatedAt: null,
  status: "idle",
  unread: false,
};
const LINK = { connected: true, closed: false };
const run = newRun("survey", { state: "running", origin: "gateway", bound: true }, 1_000);
const items = [
  said("user", "row-0:0", "What did you find?"),
  said("assistant", "row-1:1", "The file is ready.", { runless: true }),
];

function transcript(extra: Partial<Transcript>): Transcript {
  return {
    ...emptyActivity,
    linkedRuns: {},
    interSession: [],
    mcpTools: {},
    sessionKey: TASK.key,
    status: "ready",
    items,
    error: null,
    hasMore: false,
    live: null,
    loadedAt: 1,
    ...extra,
  };
}

function project(t: Transcript, open = false) {
  const base = chatRows(TASK, t, "Otto", 41_000, LINK, undefined, { showThinking: true });
  const rows = withQuestions(withOutgoing(base, t, true, "Otto"), t, { canAnswer: true });
  return withRunActivity(
    rows,
    t,
    true,
    (step, run) => ({ ...callFromStep(step, run), readOnly: true }),
    undefined,
    () => open,
  );
}

/** A call `id` of `name` the run started at `at`, on a file named after it unless it is `exec`. */
const call = (id: string, at: number, name = "read", fields: Partial<Step> = {}): Step => {
  const args =
    name === "exec" ? { command: "pwd" } : name === "ask_user" ? { questions: [] } : null;
  const path = `${id}.md`;
  return toolStep(id, name, {
    startedAt: at,
    args: args ?? { path },
    ...(args ? {} : { files: { paths: [path], changed: null, created: null } }),
    ...(name === "ask_user" ? { title: "Ask User" } : {}),
    ...fields,
  });
};
/** The call `id`, done at `at`. */
const done = (id: string, from: number, at: number): Step =>
  call(id, from, "read", { status: "done", endedAt: at, result: stepText(""), details: null });
/** The run in `t`, its calls `steps`. */
const withCalls = (t: Transcript, ...steps: Step[]): Transcript => ({
  ...t,
  runs: t.runs.map((each) => ({ ...each, steps })),
});
/** A row of the run's calls, as history holds it. */
const callsRow = (at: number, ...ids: string[]) =>
  said(
    "assistant",
    "row-1:1",
    ids.map((id): TranscriptBlock => ({
      kind: "tool-call",
      callId: id,
      name: "read",
      argumentsText: JSON.stringify({ path: `${id}.md` }, null, 2),
      result: null,
    })),
    { timestamp: at, runless: true },
  );

it("F-662: one completed summary counts calls and keeps the reply, results and run ending visible", () => {
  // The run read a file, failed to write another, and then failed.
  const activity = {
    ...emptyActivity,
    runs: [
      {
        ...run,
        state: "failed" as const,
        reportedStartAt: 1_000,
        endedAt: 41_000,
        error: { message: "The model stopped.", kind: "failed" as const },
        steps: [
          { ...done("notes", 2_000, 3_000), id: "tool:a", toolCallId: "a" },
          call("b", 4_000, "write", {
            status: "failed",
            endedAt: 5_000,
            result: stepText(""),
            error: "The tool reported an error.",
            args: { path: "summary.md" },
            files: { paths: ["summary.md"], changed: false, created: false },
            details: null,
          }),
        ],
      },
    ],
  };
  const t = transcript({
    ...activity,
    items: [
      items[0]!,
      {
        ...items[1]!,
        files: [
          { artifactId: "report", name: "report.txt", mimeType: "text/plain", sizeBytes: 28 },
        ],
      },
    ],
  });
  t.runs[0] = { ...t.runs[0]!, anchorItemId: items[0]!.id, reportedStartAt: 1_000 };
  const rows = project(t);
  const summary = rows.find((row) => row.kind === "activity");
  expect(summary?.text).toBe("Couldn't finish after 40s · 2 actions · 1 failed");
  expect(summary?.details.map((row) => row.kind)).toEqual(["action", "action"]);
  expect(rows.filter((row) => row.kind === "activity")).toHaveLength(1);
  expect(rows.map((row) => row.kind)).toEqual(
    expect.arrayContaining(["user", "bot", "files", "turn-error"]),
  );
  expect(rows.findIndex((row) => row.kind === "user")).toBeLessThan(rows.indexOf(summary!));
  expect(rows.indexOf(summary!)).toBeLessThan(rows.findIndex((row) => row.kind === "bot"));
});

it("F-662: expanded actions stay around a question and a steer", () => {
  const prompt = said("user", "row-0:0", "Look at the notes", { timestamp: 1_000 });
  const steer = said("user", "row-1:1", "Use the other file", { timestamp: 4_000 });
  const t = withCalls(
    transcript({ items: [prompt, steer], runs: [{ ...run, anchorItemId: prompt.id }] }),
    call("before-question", 2_000),
    call("question", 3_000, "ask_user"),
    call("before-steer", 3_500),
    call("after-steer", 5_000),
  );
  const user = (id: string, text: string): Extract<ChatShownRow, { kind: "user" }> => ({
    kind: "user",
    id,
    text,
    messageKey: null,
    files: [],
  });
  const rows: ChatShownRow[] = [
    user(prompt.id, "Look at the notes"),
    { kind: "asked", id: "question", title: "Asking you a question", question: "Which file?" },
    { ...user(steer.id, "Use the other file"), steered: true },
    chatRows(TASK, t, "Otto", 6_000, LINK).find((row) => row.kind === "running")!,
  ];
  const shown = (open: boolean) =>
    withRunActivity(rows, t, true, callFromStep, undefined, () => open);
  expect(shown(false).map((row) => row.id)).toEqual([prompt.id, run.id, "question", steer.id]);
  expect(shown(true).map((row) => row.id)).toEqual([
    prompt.id,
    run.id,
    "before-question",
    "question",
    "before-steer",
    steer.id,
    "after-steer",
  ]);
});

it("F-662: inserts an earlier live call before the same run's later history call", () => {
  const prompt = said("user", "row-0:0", "Read the notes", { timestamp: 1_000 });
  const historyCall = callsRow(5_000, "later");
  const t = withCalls(
    transcript({ items: [prompt, historyCall], runs: [{ ...run, anchorItemId: prompt.id }] }),
    call("earlier", 2_000),
    call("later", 4_000),
  );
  expect(
    project(t, true)
      .filter((row) => row.kind === "action")
      .map((row) => row.id),
  ).toEqual(["earlier", "later"]);
  const [earlier, later] = t.runs[0]!.steps;
  t.runs[0]!.steps = [{ ...later!, startedAt: 5_000, rowTimes: true }, earlier!];
  expect(
    project(t, true)
      .filter((row) => row.kind === "action")
      .map((row) => row.id),
  ).toEqual(["earlier", "later"]);
});

it("F-662: a live call between two adjacent calls from history opens between them", () => {
  const prompt = said("user", "row-0:0", "Read the notes", { timestamp: 1_000 });
  const historyCalls = callsRow(5_000, "first", "last");
  const t = withCalls(
    transcript({ items: [prompt, historyCalls], runs: [{ ...run, anchorItemId: prompt.id }] }),
    done("first", 2_000, 2_500),
    done("middle", 3_000, 3_500),
    done("last", 4_000, 4_500),
  );
  expect(
    chatRows(TASK, t, "Otto", 6_000, LINK)
      .filter((row) => row.kind === "action")
      .map((row) => row.calls.map(({ id }) => id)),
  ).toEqual([["first", "last"]]);
  expect(
    project(t, true)
      .filter((row) => row.kind === "action")
      .map((row) => row.id),
  ).toEqual(["first", "middle", "last"]);
});

it("F-662: before the prompt loads, the disclosure is already above that run's reply", () => {
  const t = withCalls(
    transcript({ items: [], runs: [{ ...run, anchorItemId: items[0]!.id, text: "Here it is." }] }),
    call("read", 2_000),
  );
  const relevant = (state: Transcript) =>
    project(state)
      .filter((row) => row.kind !== "stamp")
      .map((row) => row.id);
  expect(relevant(t)).toEqual([run.id, `live:${run.id}`]);
  expect(relevant({ ...t, items: [items[0]!] })).toEqual([items[0]!.id, run.id, `live:${run.id}`]);
});

it("F-081: a reply streaming without steps leaves its status below the bubble", () => {
  const writing = { ...run, anchorItemId: items[0]!.id, text: "Here it is." };
  const projected = (loaded: Transcript["items"]) =>
    project(transcript({ items: loaded, runs: [writing] })).filter((row) => row.kind !== "stamp");
  for (const loaded of [[], [items[0]!]]) {
    const rows = projected(loaded);
    expect(rows.slice(-2).map(({ id }) => id)).toEqual([`live:${run.id}`, run.id]);
    expect(rows.at(-1)).toMatchObject({
      kind: "activity",
      details: [],
      running: { kind: "running" },
    });
  }
});

it("F-090: a run line with no kept actions and nothing reported doesn't unfold; a model or an effort does", () => {
  const line = (model: string | null, effort?: string): ActivityRow => ({
    kind: "activity",
    id: run.id,
    details: [],
    running: null,
    text: "Worked · 1 action",
    finished: {
      kind: "run-line",
      id: `run-line:${run.id}`,
      runId: run.id,
      head: "Worked · 1 action",
      failed: null,
      problems: "",
      text: "Worked · 1 action",
      model,
      ...(effort ? { effort } : {}),
    },
  });
  expect(runUnfolds(line(null), null)).toBe(false);
  expect(runUnfolds(line("scripted/dev-1"), null)).toBe(true);
  // The task's effort, when the run recorded none of its own.
  expect(runUnfolds(line(null), "high")).toBe(true);
  expect(runUnfolds(line(null, "low"), null)).toBe(true);
});

/** A thought `id` the run had at `at`. */
const thinking = (id: string, at: number, text: string): Step => ({
  ...toolStep(id, "reasoning", { startedAt: at, status: "done", output: stepText(text) }),
  id,
  kind: "reasoning",
  toolName: null,
  toolCallId: null,
});

it("#1814: a question splits the thoughts before and after it", () => {
  const prompt = said("user", "row-0:0", "Look at the notes", { timestamp: 1_000 });
  const t = withCalls(
    transcript({ items: [prompt], runs: [{ ...run, anchorItemId: prompt.id }] }),
    thinking("r1", 1_500, "I should ask which file."),
    call("question", 2_000, "ask_user"),
    thinking("r2", 3_000, "Now read the file they chose."),
    call("read", 3_500),
  );
  const rows: ChatShownRow[] = [
    { kind: "user", id: prompt.id, text: "Look at the notes", messageKey: null, files: [] },
    { kind: "asked", id: "question", title: "Asking you a question", question: "Which file?" },
    chatRows(TASK, t, "Otto", 6_000, LINK).find((row) => row.kind === "running")!,
  ];
  const opened = withRunActivity(rows, t, true, callFromStep, undefined, () => true);
  expect(
    opened.map((row) =>
      row.kind === "thought" ? row.thought.segments.map(({ id }) => id).join("+") : row.id,
    ),
  ).toEqual([prompt.id, run.id, "r1", "question", "r2", "read"]);
});

it("#1814: a thought from history before its prompt loads opens in its own run's line", () => {
  const THOUGHT = "The notes are in the second folder.";
  const thought = said("assistant", "row-1:1", [{ kind: "reasoning", text: THOUGHT }], {
    runId: run.id,
  });
  const t = withCalls(
    transcript({
      items: [thought],
      startsInRun: true,
      runs: [{ ...run, anchorItemId: "row-0:0" }],
    }),
    thinking("r1", 1_500, THOUGHT),
    call("read", 2_000),
  );
  const opened = project(t, true).filter((row) => row.kind !== "stamp" && row.kind !== "note");
  expect(opened.map((row) => row.kind)).toEqual(["activity", "thought", "action"]);
  expect(opened[1]).toMatchObject({ kind: "thought", activityId: run.id });
});

it("#5524: defers live step synthesis for collapsed completed runs until expanded or read", () => {
  let reads = 0;
  const prompt = said("user", "row-0:0", "Check two files", { timestamp: 1_000 });
  const reply = said("assistant", "row-1:1", "Checked both.", { timestamp: 4_000, runless: true });
  const finished = {
    ...run,
    state: "completed" as const,
    anchorItemId: prompt.id,
    reportedStartAt: 1_000,
    endedAt: 4_000,
    steps: [done("a", 1_500, 2_000), done("b", 2_500, 3_000)],
  };
  const t = transcript({ items: [prompt, reply], runs: [finished] });
  const base = chatRows(TASK, t, "Otto", 5_000, LINK, undefined, { showThinking: false });
  const rows = withQuestions(withOutgoing(base, t, true, "Otto"), t, { canAnswer: true });
  const readStep = (step: Step, each: Run) => {
    reads += 1;
    return { ...callFromStep(step, each), readOnly: true };
  };

  // Collapsed: summary unfolds without invoking readStep for every tool call.
  const collapsed = withRunActivity(rows, t, false, readStep, undefined, () => false);
  const summary = collapsed.find((row): row is ActivityRow => row.kind === "activity")!;
  expect(runUnfolds(summary, null)).toBe(true);
  expect(reads).toBe(0);

  // Reading `.details` or expanding materializes the steps on demand.
  expect(summary.details).toHaveLength(1);
  expect(reads).toBe(2);

  reads = 0;
  const expanded = withRunActivity(rows, t, false, readStep, undefined, () => true);
  expect(expanded.some((row) => row.kind === "action")).toBe(true);
  expect(reads).toBe(2);
});

/** A row of history in which run `runId` called `c1`, as two runs that number their calls alike. */
const ranC1 = (id: string, runId: string, at: number) =>
  said(
    "assistant",
    id,
    [
      {
        kind: "tool-call",
        callId: "c1",
        name: "read",
        argumentsText: JSON.stringify({ path: "c1.md" }, null, 2),
        result: null,
      },
    ],
    { timestamp: at, runId },
  );

it("#5781 #5802: two runs that reuse a call id each hold their own call, also while the other's waits for approval", () => {
  const ask = (id: string, at: number) => said("user", id, "Read the notes", { timestamp: at });
  const finished = (id: string, anchor: string, at: number): Run => ({
    ...run,
    id,
    state: "completed",
    anchorItemId: anchor,
    reportedStartAt: at,
    endedAt: at + 1_000,
    steps: [done("c1", at + 200, at + 500)],
  });
  const t = transcript({
    items: [
      ask("row-0:0", 1_000),
      ranC1("row-1:1", "run-a", 1_800),
      ask("row-2:2", 3_000),
      ranC1("row-3:3", "run-b", 3_800),
    ],
    runs: [finished("run-a", "row-0:0", 1_000), finished("run-b", "row-2:2", 3_000)],
  });
  const held = (state: Transcript, runId: string) =>
    project(state, true).flatMap((row) =>
      row.kind === "activity" && row.id === runId
        ? row.details.flatMap((each) =>
            each.kind === "action" ? each.calls.map((call) => call.runId) : [],
          )
        : [],
    );
  expect(held(t, "run-a")).toEqual(["run-a"]);
  expect(held(t, "run-b")).toEqual(["run-b"]);
  const waiting = {
    status: "pending",
    runId: "run-b",
    toolCallId: "c1",
    stepId: "tool:c1",
    runEnded: false,
  } as ApprovalCard;
  expect(held({ ...t, approvals: [waiting] }, "run-a")).toEqual(["run-a"]);
});

it("#5781 #5802: a call history holds without its run's step is known by its message's run", () => {
  const t = transcript({
    items: [ranC1("row-1:1", "run-a", 1_000), ranC1("row-3:3", "run-b", 2_000)],
  });
  expect(
    chatRows(TASK, t, "Otto", 3_000, LINK).flatMap((row) =>
      row.kind === "action" ? row.calls.map((call) => call.runId) : [],
    ),
  ).toEqual(["run-a", "run-b"]);
});

it("#5781 #5802: one run's question past its wait leaves another run's call on the same id in that run's line", () => {
  const asked = {
    questions: [{ id: "route", question: "Which route?", options: ["Lake loop", "Ridge"] }],
    timeoutSeconds: 30,
  };
  const items = [
    said("user", "row-0:0", "Plan Saturday", { timestamp: 1_000 }),
    said(
      "assistant",
      "row-1:1",
      [
        {
          kind: "tool-call",
          callId: "c1",
          name: "ask_user",
          argumentsText: JSON.stringify(asked),
          result: null,
        },
      ],
      { timestamp: 1_500, runId: "run-a" },
    ),
    said("user", "row-2:2", "Read the notes", { timestamp: 40_000 }),
  ];
  const t = transcript({
    items,
    runs: [
      {
        ...run,
        id: "run-a",
        state: "completed",
        anchorItemId: "row-0:0",
        reportedStartAt: 1_000,
        endedAt: 35_000,
        steps: [
          call("c1", 1_500, "ask_user", {
            args: asked,
            status: "done",
            endedAt: 31_500,
            result: stepText("No answer"),
            details: { status: "no_answer" },
          }),
        ],
      },
      { ...run, id: "run-b", anchorItemId: "row-2:2", steps: [done("c1", 40_500, 41_000)] },
    ],
  });
  const rows = project(t, true);
  expect(rows.map((row) => row.kind)).toContain("late-question");
  expect(
    rows.flatMap((row) =>
      row.kind === "action" && row.activityId === "run-b"
        ? row.calls.map((each) => [each.id, each.runId])
        : [],
    ),
  ).toEqual([["c1", "run-b"]]);
});

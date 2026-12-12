import {
  applyAgentEvent,
  callFromStep,
  applyApprovalRequested,
  normalizeApprovals,
  parseExecApproval,
  emptyActivity,
  mapHistory,
  newRun,
  RawTable,
  type Task,
  type Transcript,
} from "@clawtrate/core";
import { expect, it } from "vitest";
import { withOutgoing } from "../src/presentation/outbox.ts";
import { withQuestions, type ChatShownRow } from "../src/presentation/questions.ts";
import { runUnfolds, withRunActivity, type ActivityRow } from "../src/presentation/run-activity.ts";
import { chatRows } from "../src/transcript.ts";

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
const items = mapHistory([
  { role: "user", content: "What did you find?" },
  { role: "assistant", content: "The file is ready." },
]);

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

const event = (stream: string, data: object, ts: number) => ({
  runId: run.id,
  sessionKey: TASK.key,
  stream,
  data,
  seq: ts,
  ts,
});

it("F-662: one completed summary counts calls and keeps the reply, results and run ending visible", () => {
  const raw = new RawTable();
  const activity = [
    event("lifecycle", { phase: "start", startedAt: 1_000 }, 1_000),
    event(
      "tool",
      { phase: "start", name: "read", toolCallId: "a", args: { path: "notes.md" } },
      2_000,
    ),
    event("tool", { phase: "result", name: "read", toolCallId: "a", result: "Notes" }, 3_000),
    event(
      "tool",
      { phase: "start", name: "write", toolCallId: "b", args: { path: "summary.md" } },
      4_000,
    ),
    event("tool", { phase: "result", name: "write", toolCallId: "b", isError: true }, 5_000),
    event(
      "lifecycle",
      { phase: "error", endedAt: 41_000, error: "The model stopped.", executionSettled: true },
      41_000,
    ),
  ].reduce(
    (state, frame) =>
      applyAgentEvent(state, frame, { sessionKey: TASK.key, now: frame.ts, raw }).activity,
    { ...emptyActivity, runs: [run] },
  );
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
  expect(summary?.text).toBe("Failed after 40s · 2 actions · 1 failed");
  expect(summary?.details.map((row) => row.kind)).toEqual(["action", "action"]);
  expect(rows.filter((row) => row.kind === "activity")).toHaveLength(1);
  expect(rows.map((row) => row.kind)).toEqual(
    expect.arrayContaining(["user", "bot", "files", "turn-error"]),
  );
  expect(rows.findIndex((row) => row.kind === "user")).toBeLessThan(rows.indexOf(summary!));
  expect(rows.indexOf(summary!)).toBeLessThan(rows.findIndex((row) => row.kind === "bot"));
});

const startTool = (id: string, ts: number, name = "read") =>
  event(
    "tool",
    {
      phase: "start",
      name,
      toolCallId: id,
      args: name === "exec" ? { command: "pwd" } : { path: `${id}.md` },
    },
    ts,
  );

function feed(t: Transcript, ...events: ReturnType<typeof event>[]) {
  const raw = new RawTable();
  return events.reduce(
    (state, frame) => ({
      ...state,
      ...normalizeApprovals(
        applyAgentEvent(state, frame, { sessionKey: TASK.key, now: frame.ts, raw }).activity,
      ),
    }),
    t,
  );
}

it.each(["lifecycle", "record"])(
  "F-663: pending approval stays visible when %s arrives first",
  (first) => {
    const initial = feed(
      transcript({ items: [items[0]!], runs: [{ ...run, anchorItemId: items[0]!.id }] }),
      startTool("command", 2_000, "exec"),
    );
    const wait = event("lifecycle", { phase: "waiting-approval" }, 3_000);
    const approval = parseExecApproval({
      id: "approval",
      request: {
        command: "pwd",
        sessionKey: TASK.key,
        runId: run.id,
        toolCallId: "command",
      },
      createdAtMs: 3_000,
      expiresAtMs: 60_000,
    })!;
    const addRecord = (state: Transcript): Transcript => ({
      ...state,
      ...applyApprovalRequested(state, approval),
    });
    const intermediate = first === "lifecycle" ? feed(initial, wait) : addRecord(initial);
    expect(project(intermediate).filter((row) => row.kind === "approval")).toHaveLength(
      first === "lifecycle" ? 1 : 0,
    );
    expect(project(intermediate).some((row) => row.kind === "action")).toBe(first === "record");

    const linked = first === "lifecycle" ? addRecord(intermediate) : feed(intermediate, wait);
    const rows = project(linked);
    expect(rows.filter((row) => row.kind === "approval")).toHaveLength(0);
    expect(rows.find((row) => row.kind === "action")).toMatchObject({
      id: "command",
      calls: [{ id: "command", status: "waiting", args: { command: "pwd" } }],
    });
    expect(rows.find((row) => row.kind === "activity")?.details).toEqual([]);
  },
);

it("F-662: expanded actions stay around a question and a steer", () => {
  const [prompt, steer] = mapHistory([
    { role: "user", content: "Look at the notes", timestamp: 1_000 },
    { role: "user", content: "Use the other file", timestamp: 4_000 },
  ]);
  const t = feed(
    transcript({ items: [prompt!, steer!], runs: [{ ...run, anchorItemId: prompt!.id }] }),
    startTool("before-question", 2_000),
    startTool("question", 3_000, "ask_user"),
    startTool("before-steer", 3_500),
    startTool("after-steer", 5_000),
  );
  const user = (id: string, text: string): Extract<ChatShownRow, { kind: "user" }> => ({
    kind: "user",
    id,
    text,
    messageKey: null,
    files: [],
  });
  const rows: ChatShownRow[] = [
    user(prompt!.id, "Look at the notes"),
    { kind: "asked", id: "question", title: "Asking you a question", question: "Which file?" },
    { ...user(steer!.id, "Use the other file"), steered: true },
    chatRows(TASK, t, "Otto", 6_000, LINK).find((row) => row.kind === "running")!,
  ];
  const shown = (open: boolean) =>
    withRunActivity(rows, t, true, callFromStep, undefined, () => open);
  expect(shown(false).map((row) => row.id)).toEqual([prompt!.id, run.id, "question", steer!.id]);
  expect(shown(true).map((row) => row.id)).toEqual([
    prompt!.id,
    run.id,
    "before-question",
    "question",
    "before-steer",
    steer!.id,
    "after-steer",
  ]);
});

it("F-662: inserts an earlier live call before the same run's later history call", () => {
  const [prompt, historyCall] = mapHistory([
    { role: "user", content: "Read the notes", timestamp: 1_000 },
    {
      role: "assistant",
      timestamp: 5_000,
      content: [{ type: "toolCall", id: "later", name: "read", arguments: { path: "later.md" } }],
    },
  ]);
  const t = feed(
    transcript({ items: [prompt!, historyCall!], runs: [{ ...run, anchorItemId: prompt!.id }] }),
    startTool("earlier", 2_000),
    startTool("later", 4_000),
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
  const [prompt, historyCalls] = mapHistory([
    { role: "user", content: "Read the notes", timestamp: 1_000 },
    {
      role: "assistant",
      timestamp: 5_000,
      content: ["first", "last"].map((id) => ({
        type: "toolCall",
        id,
        name: "read",
        arguments: { path: `${id}.md` },
      })),
    },
  ]);
  const t = feed(
    transcript({ items: [prompt!, historyCalls!], runs: [{ ...run, anchorItemId: prompt!.id }] }),
    startTool("first", 2_000),
    event("tool", { phase: "result", name: "read", toolCallId: "first", result: "Read" }, 2_500),
    startTool("middle", 3_000),
    event("tool", { phase: "result", name: "read", toolCallId: "middle", result: "Read" }, 3_500),
    startTool("last", 4_000),
    event("tool", { phase: "result", name: "read", toolCallId: "last", result: "Read" }, 4_500),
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
  const t = feed(
    transcript({ items: [], runs: [{ ...run, anchorItemId: items[0]!.id, text: "Here it is." }] }),
    startTool("read", 2_000),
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

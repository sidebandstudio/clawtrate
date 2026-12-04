import {
  applyAgentEvent,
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
import { withRunActivity } from "../src/presentation/run-activity.ts";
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

function project(t: Transcript, showThinking = true) {
  const base = chatRows(TASK, t, "Otto", 41_000, LINK, undefined, { showThinking });
  const rows = withQuestions(withOutgoing(base, t, true, "Otto"), t, { canAnswer: true });
  return withRunActivity(rows, t, showThinking, (call) => call);
}

const event = (stream: string, data: object, ts: number) => ({
  runId: run.id,
  sessionKey: TASK.key,
  stream,
  data,
  seq: ts,
  ts,
});

it("F-670: one completed summary counts calls and keeps the reply, results and run ending visible", () => {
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

it("F-670: a question between actions and a waiting approval stay outside the disclosure", () => {
  const t = transcript({ items: [items[0]!], runs: [{ ...run, anchorItemId: items[0]!.id }] });
  const running = chatRows(TASK, t, "Otto", 1_000, LINK).find((row) => row.kind === "running")!;
  const action = (id: string, status: "waiting" | "returned"): ChatShownRow => ({
    kind: "action",
    id,
    text: id,
    spoken: id,
    calls: [
      {
        id,
        status,
        name: "read",
        args: {},
        isError: false,
        text: null,
        details: null,
        commandBearing: false,
        startedAt: null,
        endedAt: null,
        fromHistory: false,
      },
    ],
  });
  const [prompt] = chatRows(TASK, t, "Otto", 1_000, LINK).filter((row) => row.kind === "user");
  const approval = action("approval", "waiting");
  t.approvals = [{ status: "pending", toolCallId: "approval" } as Transcript["approvals"][number]];
  const ask: ChatShownRow = {
    kind: "asked",
    id: "ask",
    title: "Asking you a question",
    question: "Which file?",
  };
  const rows = withRunActivity(
    [prompt!, action("before", "returned"), ask, approval, action("after", "returned"), running],
    t,
    true,
    (call) => call,
  );
  expect(rows.map((row) => row.kind)).toEqual(["user", "activity", "asked", "action"]);
  const summary = rows[1];
  expect(summary?.kind === "activity" && summary.details.map((row) => row.id)).toEqual([
    "before",
    "after",
  ]);
  expect(rows[2]).toBe(ask);
  expect(rows[3]).toMatchObject({ kind: "action", id: approval.id });
});

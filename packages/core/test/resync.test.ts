// State from history equals state from the live stream; a resync applied twice
// equals once; a slow history response never overwrites newer state; and what
// the client keeps for open tasks is bounded.

import { beforeEach, describe, expect, it } from "vitest";
import {
  applyAgentEvent,
  emptyActivity,
  MAX_RAW_BYTES,
  MAX_RAW_ENTRY_CHARS,
  MAX_RUNS_PER_TASK,
  MAX_SETTLED_APPROVALS,
  mergeHistoryRuns,
  RawTable,
  retainActivity,
  runsFromHistory,
  type EngineContext,
  type Run,
  type TaskActivity,
} from "../src/runs.ts";
import { agentEvent, KEY } from "./client-harness.ts";

let raw: RawTable;
const ctx = (): EngineContext => ({ sessionKey: KEY, now: 5_000, raw });
beforeEach(() => {
  raw = new RawTable();
});

function feed(activity: TaskActivity, ...events: Array<ReturnType<typeof agentEvent>>) {
  let next = activity;
  for (const event of events) next = applyAgentEvent(next, event, ctx()).activity;
  return next;
}

const lsCall = { type: "toolCall", id: "call_1", name: "ls", arguments: { path: "." } };
const lsRow = {
  role: "toolResult",
  toolCallId: "call_1",
  toolName: "ls",
  isError: false,
  content: [{ type: "text", text: "a" }],
  __openclaw: { id: "t1", seq: 3, runId: "run-1" },
};

describe("resync is idempotent (F-107)", () => {
  it("keeps one continuing reasoning segment across a reload while the run is in flight", () => {
    let activity = feed(
      emptyActivity,
      agentEvent("run-1", 1, "lifecycle", { phase: "start" }),
      agentEvent("run-1", 2, "thinking", { text: "abc", delta: "abc" }),
    );
    const history = runsFromHistory(
      [
        {
          role: "assistant",
          content: [{ type: "thinking", thinking: "abc" }],
          __openclaw: { id: "a1", seq: 2, runId: "run-1" },
        },
      ],
      "run-1",
      ctx(),
    );
    activity = { ...activity, runs: mergeHistoryRuns(activity.runs, history, ctx()).runs };
    activity = feed(activity, agentEvent("run-1", 3, "thinking", { text: "abcd", delta: "d" }));
    expect(
      activity.runs[0]!.steps.map((step) => [step.id, step.status, step.output?.text]),
    ).toEqual([["reasoning:run-1:s:0", "running", "abcd"]]);
  });

  it("merging the same history twice gives the same runs as once", () => {
    const live = feed(
      emptyActivity,
      agentEvent("run-1", 1, "lifecycle", { phase: "start" }),
      agentEvent("run-1", 2, "tool", {
        phase: "start",
        name: "ls",
        toolCallId: "call_1",
        args: { path: "." },
      }),
    );
    const rows = [
      { role: "assistant", content: [lsCall], __openclaw: { id: "a1", seq: 2, runId: "run-1" } },
      lsRow,
    ];
    const once = mergeHistoryRuns(live.runs, runsFromHistory(rows, "run-1", ctx()), ctx()).runs;
    const twice = mergeHistoryRuns(once, runsFromHistory(rows, "run-1", ctx()), ctx()).runs;
    expect(twice).toEqual(once);
  });
});

describe("bounded retention", () => {
  it("keeps at most MAX_RUNS_PER_TASK finished runs, never dropping an active one", () => {
    const runs: Run[] = [];
    let activity: TaskActivity = emptyActivity;
    for (let i = 0; i < MAX_RUNS_PER_TASK + 1; i += 1) {
      activity = feed(
        activity,
        agentEvent(`r${i}`, 1, "lifecycle", { phase: "start" }),
        agentEvent(`r${i}`, 2, "lifecycle", { phase: "end" }),
      );
    }
    activity = feed(activity, agentEvent("active", 1, "lifecycle", { phase: "start" }));
    void runs;
    const at = retainActivity({ ...activity, runs: activity.runs.slice(1) });
    expect(at.runs).toHaveLength(MAX_RUNS_PER_TASK + 1);
    const past = retainActivity(activity);
    expect(past.runs).toHaveLength(MAX_RUNS_PER_TASK + 1);
    expect(past.runs[0]!.id).toBe("r1");
    expect(past.runs.at(-1)!.id).toBe("active");
  });

  it("holds raw payloads within MAX_RAW_BYTES, evicting the oldest", () => {
    const table = new RawTable();
    const entry = (n: number) => ({
      source: "live" as const,
      runId: "r",
      call: "y".repeat(n),
      result: null,
    });
    const overhead = JSON.stringify(entry(0)).length;
    const full = entry(MAX_RAW_ENTRY_CHARS - overhead);
    const count = MAX_RAW_BYTES / MAX_RAW_ENTRY_CHARS;
    for (let i = 0; i < count; i += 1) table.set(KEY, `s${i}`, full);
    expect(table.total).toBe(MAX_RAW_BYTES);
    expect(table.get(KEY, "s0")).not.toBeNull();
    table.set(KEY, "one-more", entry(1));
    expect(table.get(KEY, "s0")).toBeNull();
    expect(table.get(KEY, "s1")).not.toBeNull();
    expect(table.get(KEY, "one-more")).not.toBeNull();
  });

  it(`keeps a raw payload of MAX_RAW_ENTRY_CHARS (${MAX_RAW_ENTRY_CHARS}) and not one past it`, () => {
    const table = new RawTable();
    const entry = (n: number) => ({
      source: "live" as const,
      runId: "r",
      call: "y".repeat(n),
      result: null,
    });
    const overhead = JSON.stringify(entry(0)).length;
    table.set(KEY, "at", entry(MAX_RAW_ENTRY_CHARS - overhead));
    table.set(KEY, "past", entry(MAX_RAW_ENTRY_CHARS - overhead + 1));
    expect(table.get(KEY, "at")).not.toBeNull();
    expect(table.get(KEY, "past")).toBeNull();
  });
});

describe("settled approvals and questions are bounded", () => {
  it("keeps at most MAX_SETTLED_APPROVALS settled approvals and every pending one", () => {
    const approval = (id: string, status: "pending" | "denied") =>
      ({ id, status }) as unknown as TaskActivity["approvals"][number];
    const settled = Array.from({ length: MAX_SETTLED_APPROVALS + 1 }, (_, i) =>
      approval(`s${i}`, "denied"),
    );
    const at = retainActivity({
      ...emptyActivity,
      approvals: [approval("p", "pending"), ...settled.slice(1)],
    });
    expect(at.approvals).toHaveLength(MAX_SETTLED_APPROVALS + 1);
    const past = retainActivity({
      ...emptyActivity,
      approvals: [approval("p", "pending"), ...settled],
    });
    expect(past.approvals.map((each) => each.id)).toEqual([
      "p",
      ...settled.slice(1).map((each) => each.id),
    ]);
  });
});

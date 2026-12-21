// A turn no person asked for that ended with reasoning only, rebuilt from history after a reload
// (#766), with OpenClaw 2026.11.10's rows and task row as a development gateway kept them, names
// made up. Its history holds the event's user row and the run's reasoning-only rows, each
// `stopReason: "stop"`; the gateway's record of the failure (`run-failed-before-reply`,
// `display: false`) isn't returned. The task's row names the run (`lastRunId`) with
// `status: "failed"`, `lastRunError` and `suppressErrorNotice: true`. A later run of the task
// replaces all three. 2026.10.6 never sends the mark.

import { describe, expect, it } from "vitest";
import { MAX_ERROR_CHARS, RawTable, runsFromHistory, type Run } from "../src/runs.ts";
import { failedByRow } from "../src/quiet-end.ts";
import { KEY } from "./client-harness.ts";

const T0 = 1_795_000_000_000;
const QUIET = "No answer was returned. Ask again if you still need one.";

type Row = Record<string, unknown>;

/** The task's row after such a turn, naming its run. */
const markedRow = (runId: string, over: Row = {}): Row => ({
  key: KEY,
  agentId: "otto",
  status: "failed",
  hasActiveRun: false,
  lastRunError: QUIET,
  lastRunId: runId,
  suppressErrorNotice: true,
  abortedLastRun: false,
  updatedAt: T0 + 5_000,
  ...over,
});
/** The event the gateway woke the task with: a user row keyed by the event, not by the run. */
const eventRow = (id: string, seq: number) => ({
  role: "user",
  content: "Exec completed (otto-job, code 0) :: the command finished",
  timestamp: T0 + 2_000 + seq,
  idempotencyKey: id,
  provenance: { kind: "internal_system", sourceTool: "cron" },
  __openclaw: { id: `e-${seq}`, idempotencyKey: id, seq },
});
/** One attempt's row of a turn that ended with reasoning only. */
const thinkingRow = (runId: string, seq: number) => ({
  role: "assistant",
  content: [{ type: "thinking", thinking: "Only thinking, no answer." }],
  stopReason: "stop",
  timestamp: T0 + 2_000 + seq,
  __openclaw: { runId, id: `t-${seq}`, seq },
});
const toolCallRow = (runId: string, seq: number) => ({
  role: "assistant",
  content: [{ type: "toolCall", id: `call-${seq}`, name: "read", arguments: { path: "notes.md" } }],
  stopReason: "toolUse",
  timestamp: T0 + 2_000 + seq,
  __openclaw: { runId, id: `c-${seq}`, seq },
});

describe("#766: only the gateway's mark, with the run and its words, makes the rule", () => {
  const rows = [eventRow("evt-1", 1), thinkingRow("wake-1", 2), thinkingRow("wake-1", 3)];

  it("the rule alone: a mark not `true`, or no run or words named, leaves the runs as they are", () => {
    const built = runsFromHistory(rows, null, { sessionKey: KEY, now: T0, raw: new RawTable() });
    const same = (row: Row | undefined) => failedByRow(built, rows, row, {}) === built;
    expect(same(undefined)).toBe(true);
    for (const over of [
      { suppressErrorNotice: "true" },
      { suppressErrorNotice: 1 },
      { lastRunError: "" },
      { lastRunError: "   " },
      { lastRunError: null },
      { lastRunError: { message: QUIET } },
      { lastRunId: undefined },
      { lastRunId: "" },
      { lastRunId: 7 },
      { lastRunId: "wake-9" },
    ])
      expect(same(markedRow("wake-1", over))).toBe(true);
    const [failed] = failedByRow(built, rows, markedRow("wake-1"), {}) as [Run];
    expect(failed.state).toBe("failed");
    // The row's words are kept as any run's error is: within its bound.
    const long = "x".repeat(MAX_ERROR_CHARS + 50);
    const [capped] = failedByRow(built, rows, markedRow("wake-1", { lastRunError: long }), {});
    expect(capped!.error!.message).toHaveLength(MAX_ERROR_CHARS);
  });

  it("the rule alone: the message from another session that started the run is not the bot's answer", () => {
    // Its row is an assistant row with text. OpenClaw 2026.11.10 names the run on it when the
    // bot's runtime mirrors its rows; 2026.10.6 names none. The run answered nothing either way.
    const incoming = (named: boolean) => ({
      role: "assistant",
      content: "Could you look over the plan?",
      provenance: { kind: "inter_session", sourceSessionKey: "agent:atlas:main" },
      timestamp: T0 + 1,
      __openclaw: {
        id: "m-1",
        seq: 1,
        idempotencyKey: "wake-1:user",
        ...(named ? { runId: "wake-1" } : {}),
      },
    });
    for (const named of [true, false]) {
      const page = [incoming(named), thinkingRow("wake-1", 2)];
      const built = runsFromHistory(page, null, { sessionKey: KEY, now: T0, raw: new RawTable() });
      const [failed] = failedByRow(built, page, markedRow("wake-1"), {}) as [Run];
      expect(failed.state).toBe("failed");
    }
  });

  it("the rule alone: a run whose end history only infers, or that failed or stopped, isn't touched", () => {
    const ctx = { sessionKey: KEY, now: T0, raw: new RawTable() };
    // Its last row stops for a tool: its end isn't known from its rows.
    const open = [eventRow("evt-1", 1), toolCallRow("wake-1", 2)];
    const inferred = runsFromHistory(open, null, ctx);
    expect(inferred[0]!.outcomeKnown).toBe(false);
    expect(failedByRow(inferred, open, markedRow("wake-1"), {})).toBe(inferred);
    const errored = [eventRow("evt-1", 1), { ...thinkingRow("wake-1", 2), stopReason: "error" }];
    const failed = runsFromHistory(errored, null, ctx);
    expect(failedByRow(failed, errored, markedRow("wake-1"), {})).toBe(failed);
  });
});

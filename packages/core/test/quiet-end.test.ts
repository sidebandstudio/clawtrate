// A turn no person asked for that the bot answered quietly (#680), with each OpenClaw version's
// frames as a development gateway sent them, names made up. 2026.10.6 ends such a turn (its own
// heartbeat turn, for a wake) with lifecycle `end`, `terminalReply.disposition: "silent"`, and a
// `chat` `final` with no message; the row is `done` and history keeps nothing of it. 2026.11.10
// ends it with lifecycle `error` (`livenessState: "abandoned"`, its "no answer" words,
// `terminalReply.disposition: "empty"`, `suppressErrorNotice: true`), a `chat` `error` with the same
// words and the mark, and a row `status: "failed"` with `lastRunError` and the mark; history keeps
// the event's user row and no row of the run. A turn that ended with reasoning only gets the very
// same end and row on 2026.11.10; only its history tells it apart, with the run's reasoning rows.

import { describe, expect, it } from "vitest";
import {
  answeredNothing,
  quietPending,
  quietToRead,
  RawTable,
  runsFromHistory,
  settleQuietEnds,
  type Run,
} from "../src/runs.ts";
import { quietInHistory } from "../src/quiet-end.ts";
import { mergeSessionRow } from "../src/mapping.ts";
import { KEY } from "./client-harness.ts";

const T0 = 1_795_000_000_000;
const QUIET = "No answer was returned. Ask again if you still need one.";

type Row = Record<string, unknown>;

/** The task's row once such a turn ended: the same on 2026.11.10 for a quiet answer and for none. */
const markedRow = (runId: string, key = KEY): Row => ({
  key,
  agentId: "otto",
  status: "failed",
  hasActiveRun: false,
  lastRunError: QUIET,
  lastRunId: runId,
  suppressErrorNotice: true,
  abortedLastRun: false,
  updatedAt: T0 + 5_000,
});
/** The event the gateway woke the task with, as 2026.11.10 keeps it: a user row of its own. */
const eventRow = {
  role: "user",
  content: "Exec completed (otto-job, code 0) :: the command finished",
  timestamp: T0 + 2_000,
  idempotencyKey: "evt-1",
  provenance: { kind: "internal_system", sourceTool: "cron" },
  __openclaw: {
    senderIsOwner: false,
    transport: { channel: "webchat", messageId: "evt-1" },
    id: "e-1",
    idempotencyKey: "evt-1",
    seq: 3,
  },
};
/** A turn that ended with reasoning only: the row 2026.11.10 keeps for each attempt. */
const thinkingRow = (runId: string, seq: number) => ({
  role: "assistant",
  content: [{ type: "thinking", thinking: "Only thinking, no answer." }],
  stopReason: "stop",
  timestamp: T0 + 2_000 + seq,
  __openclaw: { runId, id: `t-${seq}`, seq },
});
/** A step before the quiet answer: a tool call and its result (the silent row itself is left out). */
const toolRows = (runId: string) => [
  {
    role: "assistant",
    content: [{ type: "toolCall", id: "call-1", name: "read", arguments: { path: "notes.md" } }],
    stopReason: "toolUse",
    timestamp: T0 + 2_100,
    __openclaw: { runId, id: "c-1", seq: 4 },
  },
  {
    role: "toolResult",
    toolCallId: "call-1",
    toolName: "read",
    content: [{ type: "text", text: "Nothing new." }],
    timestamp: T0 + 2_200,
    __openclaw: { runId, id: "r-1", seq: 5 },
  },
];

describe("the rules, alone", () => {
  const run = (over: Partial<Run>): Run =>
    ({
      id: "r",
      state: "completed",
      error: null,
      quietEnd: "pending",
      quietError: { message: QUIET, kind: null, quiet: true },
      ...over,
    }) as Run;

  it("after a reload, a turn of reasoning only is rebuilt from history as completed, its rows marked (#766)", () => {
    const [run] = runsFromHistory([eventRow, thinkingRow("wake-30", 4)], null, {
      sessionKey: KEY,
      now: T0 + 9_000,
      raw: new RawTable(),
    });
    // What the conversation shows after a reload; the sidebar goes by the row and its check.
    expect(run).toMatchObject({ id: "wake-30", state: "completed", unansweredInHistory: true });
    expect(run?.error).toBeNull();
  });

  it("a row answers nothing with no text and no tool call, or when it failed; a silent row is left out by the gateway", () => {
    const row = (content: unknown, stopReason = "stop") => ({
      role: "assistant",
      content,
      stopReason,
    });
    expect(answeredNothing(row([{ type: "thinking", thinking: "…" }]))).toBe(true);
    expect(answeredNothing(row([]))).toBe(true);
    expect(answeredNothing(row([{ type: "text", text: "  " }]))).toBe(true);
    expect(answeredNothing(row(""))).toBe(true);
    expect(answeredNothing(row([{ type: "text", text: "Done." }], "error"))).toBe(true);
    expect(answeredNothing(row([{ type: "text", text: "Done." }]))).toBe(false);
    expect(answeredNothing(row("Done."))).toBe(false);
    expect(answeredNothing(row([{ type: "toolCall", id: "c", name: "read" }], "toolUse"))).toBe(
      false,
    );
    expect(answeredNothing(row([{ type: "tool_use", id: "c", name: "read" }], "toolUse"))).toBe(
      false,
    );
    expect(answeredNothing(row([], "aborted"))).toBe(false);
    expect(answeredNothing({ ...row([]), openclawAbort: { aborted: true } })).toBe(false);
    // Only the bot's own rows: a person's, or a tool's, never.
    expect(answeredNothing({ role: "user", content: "" })).toBe(false);
    expect(answeredNothing({ role: "toolResult", content: [] })).toBe(false);
  });

  it("history holds the run quiet only with no row of it that answered nothing, by its id", () => {
    expect(quietInHistory([eventRow, ...toolRows("r")], "r")).toBe(true);
    expect(quietInHistory([thinkingRow("other", 4)], "r")).toBe(true);
    expect(quietInHistory([thinkingRow("r", 4)], "r")).toBe(false);
    expect(quietInHistory(null, "r")).toBe(true);
  });

  it("a read settles only the ends pending before it was asked; a row that answered nothing fails any", () => {
    expect(settleQuietEnds([run({})], new Set())[0]!.quietEnd).toBe("pending");
    expect(settleQuietEnds([run({})], new Set(["r"]))[0]).toMatchObject({
      quietEnd: "settled",
      state: "completed",
    });
    expect(settleQuietEnds([run({ unansweredInHistory: true })], new Set())[0]).toMatchObject({
      state: "failed",
      error: { message: QUIET },
    });
    expect(settleQuietEnds([run({})], new Set(["r"]), "unread")[0]).toMatchObject({
      state: "failed",
      quietEnd: "unread",
    });
    expect(settleQuietEnds([run({})], new Set(["r"]), "failed")[0]).toMatchObject({
      state: "failed",
      error: { message: QUIET },
    });
    expect(settleQuietEnds([run({})], new Set(["r"]), "failed")[0]!.quietEnd).toBeUndefined();
    expect(settleQuietEnds([run({})], new Set(), "unread")[0]!.quietEnd).toBe("pending");
    const { quietError: _kept, ...base } = run({ quietEnd: "settled" });
    const settled = [base as Run];
    expect(settleQuietEnds(settled, new Set(["r"]), "unread")).toBe(settled);
    expect([...quietPending([run({}), run({ id: "s", quietEnd: "settled" })])]).toEqual(["r"]);
  });

  it("an end a read failed for is the failure until a later read looks, which settles it as a pending one (#767)", () => {
    const unread = run({
      state: "failed",
      error: { message: QUIET, kind: null },
      quietEnd: "unread",
    });
    expect(settleQuietEnds([unread], new Set(["r"]))[0]).toMatchObject({
      state: "completed",
      error: null,
      quietEnd: "settled",
    });
    const answered = settleQuietEnds([{ ...unread, unansweredInHistory: true }], new Set())[0]!;
    expect(answered).toMatchObject({ state: "failed", error: { message: QUIET } });
    expect(answered.quietEnd).toBeUndefined();
    expect(settleQuietEnds([unread], new Set(["r"]), "failed")[0]!.quietEnd).toBeUndefined();
    const same = [unread];
    expect(settleQuietEnds(same, new Set(["r"]), "unread")).toBe(same);
    expect(settleQuietEnds(same, new Set())).toBe(same);
    // A task's own read takes it up again; a card's (`quietPending`) doesn't.
    expect([
      ...quietToRead([unread, run({ id: "s" }), run({ id: "t", quietEnd: "settled" })]),
    ]).toEqual(["r", "s"]);
    expect([...quietPending([unread])]).toEqual([]);
  });

  it("a row that reports its run state whole without the mark has none (as for `status`, #664)", () => {
    const marked = markedRow("wake-1");
    expect(mergeSessionRow(marked, { hasActiveRun: true, status: "running" })).not.toHaveProperty(
      "suppressErrorNotice",
    );
    expect(mergeSessionRow(marked, { updatedAt: T0 + 9_000 })).toMatchObject({
      suppressErrorNotice: true,
    });
  });
});

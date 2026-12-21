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
import {
  coveredRuns,
  historyCoversRun,
  MAX_QUIET_CHECKS,
  QuietChecks,
  quietInHistory,
  runAliases,
} from "../src/quiet-end.ts";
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

describe("a read that doesn't hold the whole run proves nothing (#680)", () => {
  it("the rule alone: a run is held whole under either of its ids", () => {
    const page = (rows: Row[]) => ({ messages: rows, hasMore: true });
    const input = (key: string): Row => ({ role: "user", __openclaw: { idempotencyKey: key } });
    const pairs = { gw: "send" };
    expect(runAliases("gw", pairs)).toEqual(["gw", "send"]);
    expect(runAliases("send", pairs)).toEqual(["send", "gw"]);
    expect(runAliases("other", pairs)).toEqual(["other"]);
    const ids = new Set(["gw", "send"]);
    expect(coveredRuns(page([input("send:user")]), ids, () => null, pairs)).toEqual(ids);
    expect(coveredRuns(page([input("gw:user")]), ids, () => null, pairs)).toEqual(ids);
    expect(coveredRuns(page([input("send:user")]), new Set(["gw"]), () => null)).toEqual(new Set());
  });

  it("the rule alone: the transcript's start or the run's input, and nothing left out", () => {
    const page = (rows: Row[], more?: boolean, extra: Row = {}) => ({
      messages: rows,
      ...(more === undefined ? {} : { hasMore: more }),
      ...extra,
    });
    expect(historyCoversRun(page([], false), "r")).toBe(true);
    expect(historyCoversRun(page([]), "r")).toBe(false);
    expect(historyCoversRun(page([], true), "r")).toBe(false);
    const keyed = { role: "user", __openclaw: { idempotencyKey: "r:user" } };
    expect(historyCoversRun(page([keyed], true), "r")).toBe(true);
    expect(historyCoversRun(page([{ role: "user", idempotencyKey: "r" }], true), "r")).toBe(true);
    expect(historyCoversRun(page([{ role: "user", idempotencyKey: "s:user" }], true), "r")).toBe(
      false,
    );
    expect(historyCoversRun(page([], false, { omission: { omittedCount: 1 } }), "r")).toBe(false);
    expect(historyCoversRun(null, "r")).toBe(false);
    expect(historyCoversRun({ hasMore: false }, "r")).toBe(false);
    expect(historyCoversRun({ messages: null, hasMore: false }, "r")).toBe(false);
  });
});

describe("a long main session: a row of an earlier run shows where this one starts (#680)", () => {
  const longPage = (rows: Row[]) => ({ messages: rows, hasMore: true, totalMessages: 1_201 });

  it("the rule alone: only the run machinery's row of another run, written before this run started", () => {
    const row = (role: string, runId: string, at: number): Row => ({
      role,
      content: [{ type: "text", text: "x" }],
      timestamp: at,
      __openclaw: { runId, id: "z", seq: 1 },
    });
    const covers = (rows: Row[], started: number | null) =>
      historyCoversRun(longPage(rows), "r", started);
    expect(covers([row("assistant", "q", 99)], 100)).toBe(true);
    expect(covers([row("toolResult", "q", 99)], 100)).toBe(true);
    expect(covers([row("assistant", "q", 100)], 100)).toBe(false);
    expect(covers([row("assistant", "q", 99)], null)).toBe(false);
    expect(covers([row("user", "q", 99)], 100)).toBe(false);
    expect(covers([row("custom", "q", 99)], 100)).toBe(false);
    expect(covers([row("assistant", "r", 99)], 100)).toBe(false);
    expect(covers([{ role: "assistant", content: [], timestamp: 99 }], 100)).toBe(false);
    // A run's own input counts only as a person's or a system's row: OpenClaw keys some
    // assistant rows by a run's id too.
    expect(covers([{ role: "assistant", idempotencyKey: "r", timestamp: 200 }], 100)).toBe(false);
    expect(covers([{ role: "assistant", idempotencyKey: "r:user", timestamp: 200 }], 100)).toBe(
      false,
    );
    expect(covers([{ role: "user", idempotencyKey: "r", timestamp: 200 }], 100)).toBe(true);
  });
});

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

  it("the checks keep at most their bound, none giving way, and last while their row reports the run", () => {
    const checks = new QuietChecks();
    const tokens = new Map<string, number>();
    for (let i = 0; i < MAX_QUIET_CHECKS; i += 1) {
      const token = checks.begin(`k${i}`, "r", 1);
      expect(token).not.toBeNull();
      tokens.set(`k${i}`, token!);
    }
    expect(checks.begin("over", "r", 1)).toBeNull();
    // A settled one doesn't give way either: the task it held would be read again at once.
    checks.settle("k3", tokens.get("k3")!, "quiet");
    expect(checks.begin("over", "r", 1)).toBeNull();
    expect(checks.verdict("k3", "r", 1)).toBe("quiet");
    // A task already kept takes its own place again.
    expect(checks.begin("k3", "s", 1)).not.toBeNull();
    // One whose row no longer reports that run's marked failure is let go, and frees its place.
    checks.retain((key, runId) => key !== "k4" && runId === "r");
    expect(checks.verdict("k3", "s", 1)).toBeUndefined();
    expect(checks.verdict("k4", "r", 1)).toBeUndefined();
    expect(checks.verdict("k5", "r", 1)).toBe("pending");
    const over = checks.begin("over", "r", 1)!;
    expect(over).not.toBeNull();
    expect(checks.verdict("over", "r", 1)).toBe("pending");
    // A later run's check replaces the task's; an earlier run's verdict is not taken for it.
    checks.settle("over", over, "failed");
    expect(checks.verdict("over", "s", 1)).toBeUndefined();
    checks.begin("over", "s", 1);
    checks.settle("over", over, "quiet");
    expect(checks.verdict("over", "s", 1)).toBe("pending");
  });

  it("a check on its way or unread on an earlier connection says nothing on the next; a settled one does", () => {
    const checks = new QuietChecks();
    const a = checks.begin("a", "r", 1)!;
    checks.settle("b", checks.begin("b", "r", 1)!, "unread");
    checks.settle("c", checks.begin("c", "r", 1)!, "failed");
    checks.settle("d", checks.begin("d", "r", 1)!, "quiet");
    expect(["a", "b", "c", "d"].map((key) => checks.verdict(key, "r", 2))).toEqual([
      undefined,
      undefined,
      "failed",
      "quiet",
    ]);
    // An earlier connection's read never settles the check begun again on this one.
    checks.begin("a", "r", 2);
    checks.settle("a", a, "quiet");
    expect(checks.verdict("a", "r", 2)).toBe("pending");
  });

  it("a check let go and begun again for the same run on the same connection isn't settled by the first one's answer (#770)", () => {
    const checks = new QuietChecks();
    const first = checks.begin("k", "r", 1)!;
    // The row loses the mark while the first read is on its way, then gets it back.
    checks.retain(() => false);
    const second = checks.begin("k", "r", 1)!;
    checks.settle("k", second, "quiet");
    checks.settle("k", first, "unread");
    expect(checks.verdict("k", "r", 1)).toBe("quiet");
  });
});

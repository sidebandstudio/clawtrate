// An earlier run's line sits with that run, never at the foot under a later run's (#1373). A history
// page that starts inside an earlier run holds its calls and reply but not its message, so history
// rebuilds that run with none. Every name is invented.

import {
  emptyActivity,
  mapHistory,
  mergeHistoryRuns,
  RawTable,
  runsFromHistory,
  type Bot,
  type Task,
  type Transcript,
} from "@clawtrate/core";
import { isValidElement, type ReactNode } from "react";
import { describe, expect, it } from "vitest";
import { buildLive } from "../src/Conversation.tsx";

const KEY = "agent:otto:drives";
const DAY = 24 * 3600_000;
const T0 = 1_795_000_000_000;
const bot = { id: "otto", name: "Otto" } as Bot;
const task = { key: KEY, botId: "otto" } as Task;
const ctx = () => ({ raw: new RawTable(), sessionKey: KEY, now: T0 + 2 * DAY });

const user = (id: string, at: number, runId: string) => ({
  role: "user",
  content: `message ${id}`,
  timestamp: at,
  __openclaw: { id, idempotencyKey: `${runId}:user` },
});
/** `n` calls of a run, its first one failed, then its reply. */
const turn = (runId: string, at: number, n: number) => [
  ...Array.from({ length: n }, (_, i) => [
    {
      role: "assistant",
      content: [{ type: "toolCall", id: `${runId}-c${i}`, name: "read", arguments: {} }],
      stopReason: "toolUse",
      timestamp: at + i * 2,
      __openclaw: { id: `${runId}-a${i}`, runId },
    },
    {
      role: "toolResult",
      toolCallId: `${runId}-c${i}`,
      content: i === 0 ? "no such file" : "ok",
      isError: i === 0,
      timestamp: at + i * 2 + 1,
      __openclaw: { id: `${runId}-r${i}`, runId },
    },
  ]).flat(),
  {
    role: "assistant",
    content: [{ type: "text", text: `reply of ${runId}` }],
    stopReason: "stop",
    timestamp: at + 2 * n,
    __openclaw: { id: `${runId}-reply`, runId },
  },
];

/** Yesterday's turn and today's, as one task's history. */
const yesterday = [user("u1", T0, "run-a"), ...turn("run-a", T0 + 10, 31)];
const today = [user("u2", T0 + DAY, "run-b"), ...turn("run-b", T0 + DAY + 10, 11)];

/** History as a page that starts at `from` of these rows, with more before it. */
function page(rows: unknown[], from: number): Transcript {
  const shown = rows.slice(from);
  return {
    ...emptyActivity,
    sessionKey: KEY,
    status: "ready",
    items: mapHistory(shown),
    runs: runsFromHistory(shown, null, ctx(), { windowCut: from > 0 }),
    error: null,
    hasMore: from > 0,
  } as Transcript;
}

const keys = (nodes: ReactNode): string[] =>
  (Array.isArray(nodes) ? nodes : [nodes]).flatMap((node) =>
    isValidElement(node) && node.key ? [String(node.key)] : [],
  );

/** Where each run's line is drawn: before which history item ("end": after the last), or "foot". */
function lines(transcript: Transcript) {
  const live = buildLive(bot, task, transcript, {
    connected: true,
    current: true,
    interactive: true,
    may: { canApprove: true, canAnswer: true },
    onRequestAccess: null,
    onShowAction: () => false,
    onReview: () => {},
    leaving: null,
  });
  const at: Record<string, string> = {};
  for (const [before, nodes] of live.endingsBefore)
    for (const key of keys(nodes)) if (key.startsWith("line-")) at[key.slice(5)] = before ?? "end";
  for (const key of keys(live.foot)) if (key.startsWith("line-")) at[key.slice(5)] = "foot";
  return {
    at,
    engineRuns: live.engineRuns.map((run) => run.id),
    endings: [...live.endingsBefore.values(), live.foot]
      .flatMap(keys)
      .filter((key) => key.startsWith("end-")),
    incomplete: [...live.incomplete],
  };
}

/** The bot's own rows of a run with no message of the person's: a turn it started itself. */
const botTurn = (runId: string, at: number, calls: number) => turn(runId, at, calls);

/** A run's partial reply, kept by the gateway when it was stopped. */
const stoppedReply = (runId: string, at: number) => ({
  role: "assistant",
  content: [{ type: "text", text: `partial reply of ${runId}` }],
  stopReason: "aborted",
  timestamp: at,
  __openclaw: { id: `${runId}-partial`, runId },
});

describe("#1373: each run's line with its own run, one line at the foot", () => {
  it("a page that starts inside yesterday's run: its line under its own rows, above today's message", () => {
    const transcript = page([...yesterday, ...today], 5);
    const todays = transcript.items.find((item) => item.role === "user")!.id;
    expect(transcript.runs.find((run) => run.id === "run-a")!.anchorItemId).toBeNull();
    // Its calls are drawn from its history rows, not from the engine's record in the foot.
    expect(lines(transcript)).toMatchObject({
      at: { "run-a": todays, "run-b": "end" },
      engineRuns: [],
    });
  });

  it("yesterday's run that a later page no longer holds: no line at the foot", () => {
    const earlier = page([...yesterday, ...today], 5);
    const later = page(today, 0);
    const runs = mergeHistoryRuns(earlier.runs, later.runs, ctx()).runs;
    expect(runs.find((run) => run.id === "run-a")!.anchorItemId).toBeNull();
    expect(lines({ ...later, runs })).toMatchObject({ at: { "run-b": "end" }, engineRuns: [] });
  });

  it("the latest run, its page starting at its stopped partial reply: its Stop note and line stay", () => {
    const rows = [user("u2", T0 + DAY, "run-b"), ...turn("run-b", T0 + DAY + 10, 3).slice(0, -1)];
    const transcript = page([...rows, stoppedReply("run-b", T0 + DAY + 100)], rows.length);
    expect(transcript.runs).toMatchObject([{ id: "run-b", state: "stopped", anchorItemId: null }]);
    const drawn = lines(transcript);
    expect(drawn.endings).toEqual(["end-run-b"]);
    expect(drawn.at["run-b"]).toBe("foot");
  });

  it("the latest run, a later page starting at its reply: its Worked line stays", () => {
    // Its message names no run, so the merge keeps the later page's placement: none.
    const { idempotencyKey: _, ...unkeyed } = today[0]!.__openclaw as Record<string, unknown>;
    const rows = [{ ...today[0]!, __openclaw: unkeyed }, ...today.slice(1)];
    const whole = page([...yesterday, ...rows], 0);
    const later = page(rows, rows.length - 1);
    const runs = mergeHistoryRuns(whole.runs, later.runs, ctx()).runs;
    const latest = runs.find((run) => run.id === "run-b")!;
    expect(latest).toMatchObject({ state: "completed", anchorItemId: null });
    expect(latest.steps.length).toBeGreaterThan(0);
    expect(lines({ ...later, runs }).at["run-b"]).toBe("foot");
  });

  it("an earlier stopped run ends at a turn the bot started: that turn's reply is not its cut reply", () => {
    const rows = [
      ...turn("run-a", T0, 2).slice(0, -1),
      stoppedReply("run-a", T0 + 50),
      ...botTurn("run-r", T0 + 200, 1),
      user("u3", T0 + DAY, "run-c"),
      ...turn("run-c", T0 + DAY + 10, 1),
    ];
    const transcript = page(rows, 0);
    const items = transcript.items;
    const routine = items.find((item) =>
      item.blocks.some((block) => block.kind === "tool-call" && block.callId === "run-r-c0"),
    )!;
    const partial = items.find((item) => item.messageId === "run-a-partial")!;
    const drawn = lines(transcript);
    expect(drawn.at).toMatchObject({ "run-a": routine.id, "run-c": "end" });
    expect(drawn.incomplete).not.toContain(
      items.find((item) => item.messageId === "run-r-reply")!.id,
    );
    expect(drawn.incomplete).toEqual([partial.id]);
  });

  it("two earlier runs with no message on the page: each line under its own turn, not stacked", () => {
    const rows = [
      ...turn("run-a", T0, 2),
      ...botTurn("run-r", T0 + 200, 2),
      user("u3", T0 + DAY, "run-c"),
      ...turn("run-c", T0 + DAY + 10, 1),
    ];
    const transcript = page(rows, 0);
    const routine = transcript.items.find((item) =>
      item.blocks.some((block) => block.kind === "tool-call" && block.callId === "run-r-c0"),
    )!;
    const todays = transcript.items.find((item) => item.role === "user")!.id;
    expect(lines(transcript).at).toEqual({ "run-a": routine.id, "run-r": todays, "run-c": "end" });
  });

  it("a page that starts at yesterday's reply alone: its line under that reply", () => {
    const transcript = page([...yesterday, ...today], yesterday.length - 1);
    const todays = transcript.items.find((item) => item.role === "user")!.id;
    expect(lines(transcript).at).toEqual({ "run-a": todays, "run-b": "end" });
  });
});

// An earlier run's line sits with that run, never at the foot under a later run's (#1373). A history
// page that starts inside an earlier run holds its calls and reply but not its message, so history
// rebuilds that run with none. Nothing here may rest on a row's time: every row has the same one,
// or none. Every name is invented.

import {
  callFromStep,
  emptyActivity,
  mapHistory,
  mergeHistoryRuns,
  RawTable,
  RUN_FAILED_BEFORE_REPLY,
  runLineOf,
  runsFromHistory,
  type Bot,
  type Run,
  type Task,
  type Transcript,
} from "@clawtrate/core";
import { isValidElement, type ReactNode } from "react";
import { describe, expect, it } from "vitest";
import { buildLive } from "../src/Conversation.tsx";

const KEY = "agent:otto:drives";
const T = 1_795_000_000_000;
const bot = { id: "otto", name: "Otto" } as Bot;
const task = { key: KEY, botId: "otto" } as Task;
const ctx = () => ({ raw: new RawTable(), sessionKey: KEY, now: T + 60_000 });

type Row = Record<string, unknown>;
/** Every row at the same time, or with none (`at: null`). */
const time = (at: number | null) => (at === null ? {} : { timestamp: at });

const user = (id: string, runId: string | null, at: number | null = T): Row => ({
  role: "user",
  content: `message ${id}`,
  ...time(at),
  __openclaw: { id, ...(runId ? { idempotencyKey: `${runId}:user` } : {}) },
});
/** `n` calls of a run, the first failed when `failFirst`. */
const calls = (runId: string, n: number, failFirst = false, at: number | null = T): Row[] =>
  Array.from({ length: n }, (_, i) => [
    {
      role: "assistant",
      content: [{ type: "toolCall", id: `${runId}-c${i}`, name: "read", arguments: {} }],
      stopReason: "toolUse",
      ...time(at),
      __openclaw: { id: `${runId}-a${i}`, runId },
    },
    {
      role: "toolResult",
      toolCallId: `${runId}-c${i}`,
      content: failFirst && i === 0 ? "no such file" : "ok",
      isError: failFirst && i === 0,
      ...time(at),
      __openclaw: { id: `${runId}-r${i}`, runId },
    },
  ]).flat();
const reply = (runId: string, at: number | null = T): Row => ({
  role: "assistant",
  content: [{ type: "text", text: `reply of ${runId}` }],
  stopReason: "stop",
  ...time(at),
  __openclaw: { id: `${runId}-reply`, runId },
});
/** A run's partial reply, kept by the gateway when it was stopped. */
const stoppedReply = (runId: string, at: number | null = T): Row => ({
  role: "assistant",
  content: [{ type: "text", text: `partial reply of ${runId}` }],
  stopReason: "aborted",
  ...time(at),
  __openclaw: { id: `${runId}-partial`, runId },
});
/** The gateway's compaction row: it starts no turn. */
const compaction = (id: string): Row => ({
  role: "system",
  content: "",
  ...time(T),
  __openclaw: { id, kind: "compaction" },
});

/** History as a page that starts at `from` of these rows, with more before it. */
function page(rows: Row[], from = 0, inFlight: string | null = null): Transcript {
  const shown = rows.slice(from);
  return {
    ...emptyActivity,
    sessionKey: KEY,
    status: "ready",
    items: mapHistory(shown),
    runs: runsFromHistory(shown, inFlight, ctx(), { windowCut: from > 0 }),
    error: null,
    hasMore: from > 0,
  } as Transcript;
}

/** A later read of `rows` from `from`, merged into what an earlier read from `earlier` left. */
function reread(rows: Row[], from: number, earlier = 0): Transcript {
  const later = page(rows, from);
  return { ...later, runs: mergeHistoryRuns(page(rows, earlier).runs, later.runs, ctx()).runs };
}

const keys = (nodes: ReactNode): string[] =>
  (Array.isArray(nodes) ? nodes : [nodes]).flatMap((node) =>
    isValidElement(node) && node.key ? [String(node.key)] : [],
  );

const live = (transcript: Transcript) =>
  buildLive(bot, task, transcript, {
    connected: true,
    current: true,
    interactive: true,
    may: { canApprove: true, canAnswer: true },
    onRequestAccess: null,
    onShowAction: () => false,
    onReview: () => {},
    leaving: null,
  });

/**
 * Where each run's line is drawn: before which history item ("end": after the last), or "foot";
 * the endings drawn; the runs the engine draws; the items marked cut off.
 */
function lines(transcript: Transcript) {
  const parts = live(transcript);
  const at: Record<string, string> = {};
  for (const [before, nodes] of parts.endingsBefore)
    for (const key of keys(nodes)) if (key.startsWith("line-")) at[key.slice(5)] = before ?? "end";
  for (const key of keys(parts.foot)) if (key.startsWith("line-")) at[key.slice(5)] = "foot";
  return {
    at,
    endings: [...parts.endingsBefore.values(), parts.foot]
      .flatMap(keys)
      .filter((key) => key.startsWith("end-")),
    engineRuns: parts.engineRuns.map((run) => run.id),
    incomplete: [...parts.incomplete],
  };
}

/** The run draws a line wherever it goes: it ended and kept actions. */
function drawsALine(run: Run): boolean {
  const steps = run.steps.filter((step) => step.kind === "tool");
  return (
    runLineOf(
      run,
      steps.map((step) => callFromStep(step, run)),
    ) !== null
  );
}

const itemWithCall = (transcript: Transcript, callId: string) =>
  transcript.items.find((item) =>
    item.blocks.some((block) => block.kind === "tool-call" && block.callId === callId),
  )!.id;
const message = (transcript: Transcript, id: string) =>
  transcript.items.find((item) => item.messageId === id)!.id;

/** Yesterday's turn and today's, as one task's history. */
// Yesterday's message names no run: a merge keeps what the page in hand places, as a cut page has it.
const yesterday = [user("u1", null), ...calls("run-a", 31), reply("run-a")];
const today = [user("u2", "run-b"), ...calls("run-b", 11), reply("run-b")];

describe("#1373: each run's line with its own run, one line at the foot", () => {
  it("a page that starts inside yesterday's run: its line under its own rows, above today's message", () => {
    const transcript = page([...yesterday, ...today], 5);
    expect(transcript.runs.find((run) => run.id === "run-a")!.anchorItemId).toBeNull();
    expect(lines(transcript)).toMatchObject({
      at: { "run-a": message(transcript, "u2"), "run-b": "end" },
      engineRuns: [],
    });
  });

  it("yesterday's run that a later page no longer holds: no line at the foot", () => {
    const transcript = reread([...yesterday, ...today], yesterday.length, 5);
    const earlier = transcript.runs.find((run) => run.id === "run-a")!;
    expect(earlier.anchorItemId).toBeNull();
    expect(drawsALine(earlier)).toBe(true);
    expect(lines(transcript).at).toEqual({ "run-b": "end" });
  });

  it("a page that starts at yesterday's reply alone: no line for yesterday's run", () => {
    const transcript = reread([...yesterday, ...today], yesterday.length - 1);
    expect(drawsALine(transcript.runs.find((run) => run.id === "run-a")!)).toBe(true);
    expect(lines(transcript).at).toEqual({ "run-b": "end" });
  });

  it("a page that starts at yesterday's reply alone, its run keeping a failed action: drawn as always, at the foot", () => {
    // Its rows a while before today's: a time no rule may read, which an earlier one did.
    const failing = [user("u1", null, T - 10), ...calls("run-a", 3, true, T - 10), reply("run-a")];
    const transcript = reread([...failing, ...today], failing.length - 1);
    expect(lines(transcript)).toMatchObject({
      at: { "run-a": "foot", "run-b": "end" },
      engineRuns: ["run-a"],
    });
  });

  it("three runs with the same time: no two lines stacked", () => {
    const transcript = page([
      ...calls("run-a", 2),
      reply("run-a"),
      ...calls("run-r", 2),
      reply("run-r"),
      user("u3", "run-c"),
      ...calls("run-c", 1),
      reply("run-c"),
    ]);
    expect(lines(transcript).at).toEqual({
      "run-a": itemWithCall(transcript, "run-r-c0"),
      "run-r": message(transcript, "u3"),
      "run-c": "end",
    });
  });

  it("a page that starts with a compaction: the earlier run's rows after it keep their line", () => {
    const transcript = page([compaction("k1"), ...calls("run-a", 2), reply("run-a"), ...today]);
    expect(lines(transcript).at).toEqual({ "run-a": message(transcript, "u2"), "run-b": "end" });
  });

  it("a steer it took and a compaction inside it don't end an earlier run", () => {
    const rows = [
      ...calls("run-a", 3).slice(0, 2),
      user("s1", "steer-1"),
      ...calls("run-a", 3).slice(2, 4),
      compaction("k1"),
      ...calls("run-a", 3).slice(4),
      reply("run-a"),
      ...today,
    ];
    const transcript = page(rows);
    expect(transcript.items.find((item) => item.messageId === "s1")!.steered).toBe(true);
    expect(lines(transcript).at).toEqual({ "run-a": message(transcript, "u2"), "run-b": "end" });
  });
});

describe("#1373: the latest run, and what no id settles, drawn where they always were", () => {
  it("the latest run, its page starting at its stopped partial reply: its Stop note and line stay", () => {
    const rows = [...yesterday, user("u2", null), ...calls("run-b", 3), stoppedReply("run-b")];
    const transcript = reread(rows, rows.length - 1);
    const latest = transcript.runs.find((run) => run.id === "run-b")!;
    expect(latest).toMatchObject({ state: "stopped", anchorItemId: null });
    expect(drawsALine(latest)).toBe(true);
    const drawn = lines(transcript);
    expect(drawn.at["run-b"]).toBe("foot");
    expect(drawn.endings).toContain("end-run-b");
  });

  it("the latest run, a later page starting at its reply: its Worked line stays", () => {
    // Its message names no run, so the merge keeps the later page's placement: none.
    const rows = [...yesterday, user("u2", null), ...calls("run-b", 3), reply("run-b")];
    const transcript = reread(rows, rows.length - 1);
    const latest = transcript.runs.find((run) => run.id === "run-b")!;
    expect(latest).toMatchObject({ state: "completed", anchorItemId: null });
    expect(drawsALine(latest)).toBe(true);
    expect(lines(transcript).at["run-b"]).toBe("foot");
  });

  it("the latest run started at an older time and its partial reply has none: its Stop note and line stay", () => {
    const rows = [
      user("u1", "run-a", T + 5_000),
      ...calls("run-a", 2, false, T + 5_000),
      reply("run-a", T + 5_000),
      user("u2", null, T),
      ...calls("run-b", 2, false, T),
      stoppedReply("run-b", null),
    ];
    const transcript = reread(rows, rows.length - 1);
    const latest = transcript.runs.find((run) => run.id === "run-b")!;
    expect(drawsALine(latest)).toBe(true);
    const drawn = lines(transcript);
    expect(drawn.at["run-b"]).toBe("foot");
    expect(drawn.endings).toContain("end-run-b");
  });

  it("an earlier stopped run, a turn the bot started after it at the same time: that turn's reply is never its cut reply", () => {
    const rows = [
      // The stopped run began a while before, and ended at the time the bot's own turn has.
      user("u1", null, T - 10),
      ...calls("run-a", 2, false, T - 10),
      stoppedReply("run-a"),
      reply("run-r"),
      user("u3", "run-c"),
      ...calls("run-c", 1),
      reply("run-c"),
    ];
    // Read first from inside the stopped run, then paged past it to the bot's own turn.
    const from = rows.findIndex((row) => (row.__openclaw as Row).id === "run-r-reply");
    const transcript = reread(rows, from, 1);
    expect(transcript.runs.find((run) => run.id === "run-a")!.anchorItemId).toBeNull();
    const drawn = lines(transcript);
    expect(drawn).toMatchObject({ at: { "run-a": "foot" }, incomplete: [] });
    expect(drawn.endings).toContain("end-run-a");
  });

  it("an earlier stopped run ends at a call of a turn the bot started: only its own reply is cut off", () => {
    const transcript = page([
      ...calls("run-a", 2),
      stoppedReply("run-a"),
      ...calls("run-r", 1),
      reply("run-r"),
      user("u3", "run-c"),
      ...calls("run-c", 1),
      reply("run-c"),
    ]);
    // Its partial reply is its own call item's last text, before the bot's own turn.
    expect(lines(transcript)).toMatchObject({
      at: { "run-a": itemWithCall(transcript, "run-r-c0"), "run-c": "end" },
      incomplete: [itemWithCall(transcript, "run-a-c0")],
    });
  });

  it("an earlier stopped run whose saved partial reply is a row of its own: drawn as always, at the foot", () => {
    const transcript = page([
      ...calls("run-a", 2),
      {
        role: "assistant",
        content: [{ type: "text", text: "partial reply of run-a" }],
        ...time(T),
        openclawAbort: { aborted: true, runId: "run-a" },
        __openclaw: { id: "run-a-abort" },
      },
      ...today,
    ]);
    expect(lines(transcript)).toMatchObject({ at: { "run-a": "foot", "run-b": "end" } });
  });
});

describe("#1373: a task with one run is drawn as before", () => {
  /** What buildLive draws, by key and place, for a task's page. */
  const drawn = (transcript: Transcript) => {
    const parts = live(transcript);
    return {
      before: Object.fromEntries(
        [...parts.endingsBefore].map(([at, nodes]) => [at ?? "end", keys(nodes)]),
      ),
      foot: keys(parts.foot),
      engineRuns: parts.engineRuns.map((run) => run.id),
      incomplete: [...parts.incomplete],
      echoes: [...parts.echoes],
    };
  };
  const notRun = {
    role: "custom",
    customType: RUN_FAILED_BEFORE_REPLY,
    content: "The model is not available.",
    ...time(T),
    __openclaw: { id: "nr", runId: "run-x" },
  };
  const failure = {
    role: "assistant",
    content: "provider down",
    stopReason: "error",
    errorMessage: "provider down",
    ...time(T),
    __openclaw: { id: "e1", runId: "run-x" },
  };
  const cases: Array<[string, Transcript]> = [
    ["running", page([user("u1", "run-x"), ...calls("run-x", 2)], 1, "run-x")],
    ["stopped", page([user("u1", "run-x"), ...calls("run-x", 2), stoppedReply("run-x")], 1)],
    ["failed", page([user("u1", "run-x"), ...calls("run-x", 2), failure], 1)],
    ["not run", page([user("u1", "run-x"), notRun])],
  ];

  // Recorded with this file run against the merge base's `Conversation.tsx` and `live.ts`.
  const before: Record<string, unknown> = {
    running: {
      before: {},
      foot: ["feed-run-x", "status-run-x"],
      engineRuns: ["run-x"],
      incomplete: [],
      echoes: [],
    },
    stopped: {
      before: {},
      foot: ["feed-run-x", "end-run-x", "line-run-x"],
      engineRuns: ["run-x"],
      incomplete: [],
      echoes: [],
    },
    failed: {
      before: {},
      foot: ["feed-run-x", "end-run-x", "line-run-x"],
      engineRuns: ["run-x"],
      incomplete: [],
      echoes: ["e1:4"],
    },
    "not run": {
      before: { end: ["end-run-x", "line-run-x"] },
      foot: [],
      engineRuns: [],
      incomplete: [],
      echoes: [],
    },
  };
  for (const [name, transcript] of cases)
    it(`${name}: the same keys in the same places as before #1373`, () => {
      expect(drawn(transcript)).toEqual(before[name]);
    });
});

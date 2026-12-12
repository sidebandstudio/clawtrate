// An earlier run's line sits with that run, never at the foot under a later run's (#1373). A history
// page that starts inside an earlier run holds its calls and reply but not its message, so history
// rebuilds that run with none, and the foot drew it. Its block, everything the foot draws for it,
// may move whole to before the next run's message, or stays at the foot: nothing of it is ever
// left out. Nothing here may rest on a row's time: rows have the same one, or none, or one a time
// rule would read wrong. Every name and text is invented.

import {
  emptyActivity,
  initialState,
  mapHistory,
  mergeHistoryRuns,
  RawTable,
  readingContextOf,
  RUN_FAILED_BEFORE_REPLY,
  runsFromHistory,
  type Bot,
  type ClawtrateBridge,
  type Run,
  type RunState,
  type Task,
  type Transcript,
} from "@clawtrate/core";
import { createElement, isValidElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ActionScope } from "../src/actions/feed.tsx";
import { BridgeProvider } from "../src/bridge.tsx";
import { CardScope } from "../src/cards/TranscriptCards.tsx";
import { buildLive } from "../src/Conversation.tsx";

// "Show commands" and "Show thinking" read the device's storage, which a markup render has none
// of: off, as by default.
vi.mock("../src/preferences.ts", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useShowCommands: () => [false, () => {}],
  useShowThinking: () => [false, () => {}],
}));

// Nor any task view state: each piece as it is first drawn.
vi.mock("../src/actions/view-state.ts", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useView: (_task: string, _key: string, fallback: unknown) => [fallback, () => {}],
}));

// A markup render has no store to subscribe to: the state the card scope reads.
vi.mock("../src/bridge.tsx", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useClawtrateState: () => initialState,
}));

const KEY = "agent:otto:drives";
const T = 1_795_000_000_000;
const bot = { id: "otto", name: "Otto" } as Bot;
const task = { key: KEY, botId: "otto" } as Task;
const ctx = () => ({ raw: new RawTable(), sessionKey: KEY, now: T + 60_000 });

type Row = Record<string, unknown>;
const time = (at: number | null) => (at === null ? {} : { timestamp: at });

const user = (id: string, runId: string | null, at: number | null = T): Row => ({
  role: "user",
  content: `message ${id}`,
  ...time(at),
  __openclaw: { id, ...(runId ? { idempotencyKey: `${runId}:user` } : {}) },
});
/** `n` calls of a run, the first failed when `failFirst`, by `isError` or by its details. */
const calls = (
  runId: string,
  n: number,
  failFirst: false | "isError" | "details" = false,
  at: number | null = T,
): Row[] =>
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
      isError: failFirst === "isError" && i === 0,
      ...(failFirst === "details" && i === 0 ? { details: { ok: false } } : {}),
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
    live: null,
    linkedRuns: {},
    interSession: [],
    mcpTools: {},
    loadedAt: 1,
  } as Transcript;
}

/** A later read of `rows` from `from`, merged into what an earlier read from `earlier` left. */
function reread(rows: Row[], from: number, earlier = 0): Transcript {
  const later = page(rows, from);
  return { ...later, runs: mergeHistoryRuns(page(rows, earlier).runs, later.runs, ctx()).runs };
}

/** The transcript with one run changed, as the engine keeps it beside history. */
const withRun = (transcript: Transcript, id: string, change: Partial<Run>): Transcript => ({
  ...transcript,
  runs: transcript.runs.map((run) => (run.id === id ? { ...run, ...change } : run)),
});

const keyOf = (node: ReactNode): string =>
  isValidElement(node) && node.key !== null ? String(node.key) : "";

/**
 * Everything `buildLive` adds to what history's rows draw, in the order the conversation draws it,
 * each piece with its place (before which history message, "end" after the last, or "foot"), its
 * key, and the words it shows; with the sets that change how history's own rows are drawn.
 */
function drawing(transcript: Transcript) {
  const parts = buildLive(bot, task, transcript, {
    connected: true,
    current: true,
    interactive: true,
    may: { canApprove: true, canAnswer: true },
    onRequestAccess: null,
    onShowAction: () => false,
    onReview: () => {},
    leaving: null,
  });
  const bridge = {
    invoke: () => Promise.reject(new Error("not in this test")),
    send: () => Promise.reject(new Error("not in this test")),
  } as unknown as ClawtrateBridge;
  const words = (node: ReactNode) =>
    renderToStaticMarkup(
      createElement(BridgeProvider, {
        bridge,
        children: createElement(CardScope, {
          taskKey: KEY,
          transcript,
          children: createElement(ActionScope, {
            taskKey: KEY,
            transcript,
            engineRuns: parts.engineRuns,
            lost: false,
            readOnly: false,
            ctx: readingContextOf(transcript),
            children: node,
          }),
        }),
      }),
    )
      .replace(/<[^>]*>/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  const pieces: Array<[string, string, string]> = [];
  const add = (place: string, nodes: readonly ReactNode[] | undefined) => {
    for (const node of nodes ?? []) if (node) pieces.push([place, keyOf(node), words(node)]);
  };
  // As the conversation draws them: before each message of yours, after the last row, the foot.
  for (const item of transcript.items)
    if (item.role === "user") add(item.id, parts.endingsBefore.get(item.id));
  add("end", parts.endingsBefore.get(null));
  add("foot", parts.foot as ReactNode[]);
  return {
    pieces,
    incomplete: [...parts.incomplete].sort(),
    echoes: [...parts.echoes].sort(),
    folded: [...parts.folded].sort(),
    drawsCards: [...parts.drawsCards].sort(),
    engineRuns: parts.engineRuns.map((run) => run.id),
  };
}
type Drawing = ReturnType<typeof drawing>;

/** The run a piece is drawn for: its key's last part. */
const runOf = (key: string, runs: readonly string[]) =>
  runs.find((id) => key.endsWith(`-${id}`)) ?? null;

/**
 * Everything the merge base draws is drawn here, each piece once with the same words; a moved
 * run's pieces all sit at `moved[run]`, in the order the merge base drew them at the foot; every
 * other piece sits where it did, in the same order.
 */
function expectAsBefore(
  now: Drawing,
  before: Drawing,
  moved: Record<string, string>,
  runs: readonly string[],
) {
  const { pieces: nowPieces, ...nowRest } = now;
  const { pieces: beforePieces, ...beforeRest } = before;
  expect(nowRest).toEqual(beforeRest);
  const unplaced = (pieces: Drawing["pieces"]) =>
    pieces.map(([, key, words]) => `${key}: ${words}`).sort();
  expect(unplaced(nowPieces)).toEqual(unplaced(beforePieces));
  const isMoved = ([, key]: Drawing["pieces"][number]) => {
    const run = runOf(key, runs);
    return run !== null && run in moved;
  };
  expect(nowPieces.filter((piece) => !isMoved(piece))).toEqual(
    beforePieces.filter((piece) => !isMoved(piece)),
  );
  for (const [run, place] of Object.entries(moved)) {
    const own = (pieces: Drawing["pieces"]) => pieces.filter(([, key]) => runOf(key, runs) === run);
    const was = own(beforePieces);
    expect(was.length).toBeGreaterThan(0);
    expect(was.every(([at]) => at === "foot")).toBe(true);
    expect(own(nowPieces)).toEqual(was.map(([, key, words]) => [place, key, words]));
    // In one piece: nothing else between its first piece and its last.
    const at = nowPieces.findIndex(([, key]) => runOf(key, runs) === run);
    expect(nowPieces.slice(at, at + was.length)).toEqual(own(nowPieces));
  }
}

const message = (transcript: Transcript, id: string) =>
  transcript.items.find((item) => item.messageId === id)!.id;

const yesterday = [user("u1", null), ...calls("run-a", 3), reply("run-a")];
const today = [user("u2", "run-b"), ...calls("run-b", 2), reply("run-b")];

type Case = {
  transcript: Transcript;
  /** Each run whose block moves, and before which message's gateway id. */
  moves: Record<string, string>;
  runs: string[];
};

/** The cases, each a made-up task's history as the conversation has it. */
const CASES: Record<string, () => Case> = {
  // The issue's sequence.
  "a page that starts inside yesterday's run, today's turn after it": () => ({
    transcript: page([...yesterday, ...today], 5),
    moves: { "run-a": "u2" },
    runs: ["run-a", "run-b"],
  }),
  "a page that starts with a compaction, then an earlier run's rows": () => ({
    transcript: page([compaction("k1"), ...calls("run-a", 2), reply("run-a"), ...today]),
    moves: { "run-a": "u2" },
    runs: ["run-a", "run-b"],
  }),
  "a steer it took and a compaction inside an earlier run": () => ({
    transcript: page([
      ...calls("run-a", 3).slice(0, 2),
      user("s1", "steer-1"),
      ...calls("run-a", 3).slice(2, 4),
      compaction("k1"),
      ...calls("run-a", 3).slice(4),
      reply("run-a"),
      ...today,
    ]),
    moves: { "run-a": "u2" },
    runs: ["run-a", "run-b"],
  }),
  "an earlier stopped run whose saved partial reply is a row of its own": () => ({
    transcript: page([
      ...calls("run-a", 2),
      {
        role: "assistant",
        content: [{ type: "text", text: "partial reply of run-a" }],
        ...time(T),
        openclawAbort: { aborted: true, runId: "run-a" },
        __openclaw: { id: "run-a-abort" },
      },
      ...today,
    ]),
    moves: { "run-a": "u2" },
    runs: ["run-a", "run-b"],
  }),
  // A preamble the engine kept from the live stream, before a call the page no longer holds.
  "an earlier run's kept preamble, a later call of it on the page": () => ({
    transcript: withRun(page([...yesterday, ...today], 5), "run-a", {
      preambles: [
        { id: "p0", text: "First the folder list.", ended: true, beforeCall: "run-a-c0" },
      ],
    }),
    moves: { "run-a": "u2" },
    runs: ["run-a", "run-b"],
  }),
  // A final reply the engine kept, which history does not hold.
  "an earlier run's kept final reply, which history lacks": () => ({
    transcript: withRun(page([user("u1", null), ...calls("run-a", 3), ...today], 3), "run-a", {
      text: "Moved all three folders.",
      textSource: "chat",
      textComplete: true,
    }),
    moves: { "run-a": "u2" },
    runs: ["run-a", "run-b"],
  }),
  // Two earlier runs with no message, and a run the bot started between them: the bot's turn
  // moves, before the next message; the first run stays at the foot, as it always was.
  "three runs with the same time, the middle one started by the bot": () => ({
    transcript: page([
      ...calls("run-a", 2),
      reply("run-a"),
      ...calls("run-r", 2),
      reply("run-r"),
      user("u3", "run-c"),
      ...calls("run-c", 1),
      reply("run-c"),
    ]),
    moves: { "run-r": "u3" },
    runs: ["run-a", "run-r", "run-c"],
  }),
  "an earlier stopped run ends at a call of a turn the bot started": () => ({
    transcript: page([
      ...calls("run-a", 2),
      stoppedReply("run-a"),
      ...calls("run-r", 1),
      reply("run-r"),
      user("u3", "run-c"),
      ...calls("run-c", 1),
      reply("run-c"),
    ]),
    moves: { "run-r": "u3" },
    runs: ["run-a", "run-r", "run-c"],
  }),
  // Not settled by ids: the bot's reply with no call could be either run's.
  "an earlier stopped run, a turn the bot started after it at the same time": () => {
    const rows = [
      user("u1", null, T - 10),
      ...calls("run-a", 2, false, T - 10),
      stoppedReply("run-a"),
      reply("run-r"),
      user("u3", "run-c"),
      ...calls("run-c", 1),
      reply("run-c"),
    ];
    const from = rows.findIndex((row) => (row.__openclaw as Row).id === "run-r-reply");
    return { transcript: reread(rows, from, 1), moves: {}, runs: ["run-a", "run-r", "run-c"] };
  },
  "an earlier stopped run, a turn the bot started after it, both on the page": () => ({
    transcript: page(
      [
        user("u1", null, T - 10),
        ...calls("run-a", 2, false, T - 10),
        stoppedReply("run-a"),
        reply("run-r"),
        user("u3", "run-c"),
        ...calls("run-c", 1),
        reply("run-c"),
      ],
      1,
    ),
    moves: {},
    runs: ["run-a", "run-r", "run-c"],
  }),
  "a notice naming no run between an earlier run and the next message": () => ({
    transcript: page([
      ...calls("run-a", 2),
      reply("run-a"),
      {
        role: "assistant",
        content: [{ type: "text", text: "The gateway restarted." }],
        ...time(T),
        __openclaw: { id: "notice-1" },
      },
      ...today,
    ]),
    moves: {},
    runs: ["run-a", "run-b"],
  }),
  // With none of its own rows on the page, an earlier run stays at the foot: this does not move.
  "yesterday's run that a later page no longer holds": () => ({
    transcript: reread([...yesterday, ...today], yesterday.length, 5),
    moves: {},
    runs: ["run-a", "run-b"],
  }),
  "a page that starts at yesterday's reply alone": () => ({
    transcript: reread([...yesterday, ...today], yesterday.length - 1),
    moves: {},
    runs: ["run-a", "run-b"],
  }),
  "a page that starts at yesterday's reply alone, its run keeping a failed action": () => {
    const failing = [
      user("u1", null, T - 10),
      ...calls("run-a", 3, "isError", T - 10),
      reply("run-a"),
    ];
    return {
      transcript: reread([...failing, ...today], failing.length - 1),
      moves: {},
      runs: ["run-a", "run-b"],
    };
  },
  "a page that starts at yesterday's reply alone, its failed action said by its details": () => {
    const failing = [user("u1", null), ...calls("run-a", 3, "details"), reply("run-a")];
    return {
      transcript: reread([...failing, ...today], failing.length - 1),
      moves: {},
      runs: ["run-a", "run-b"],
    };
  },
  // The latest run never moves.
  "the latest run's calls, then a person's message no run answers": () => ({
    transcript: page([user("u1", null), ...calls("run-a", 2), user("u2", null)], 1),
    moves: {},
    runs: ["run-a"],
  }),
  "the latest run, its page starting at its stopped partial reply": () => {
    const rows = [...yesterday, user("u2", null), ...calls("run-b", 3), stoppedReply("run-b")];
    return { transcript: reread(rows, rows.length - 1), moves: {}, runs: ["run-a", "run-b"] };
  },
  "the latest run, a later page starting at its reply": () => {
    const rows = [...yesterday, user("u2", null), ...calls("run-b", 3), reply("run-b")];
    return { transcript: reread(rows, rows.length - 1), moves: {}, runs: ["run-a", "run-b"] };
  },
  "the latest run started at an older time, its partial reply with none": () => {
    const rows = [
      user("u1", "run-a", T + 5_000),
      ...calls("run-a", 2, false, T + 5_000),
      reply("run-a", T + 5_000),
      user("u2", null, T),
      ...calls("run-b", 2, false, T),
      stoppedReply("run-b", null),
    ];
    return { transcript: reread(rows, rows.length - 1), moves: {}, runs: ["run-a", "run-b"] };
  },
  // The only run: a steer, a compaction, another call, a stop.
  "the only run, with a steer, a compaction, another call and a stop": () => ({
    transcript: page(
      [
        user("u1", "run-a"),
        ...calls("run-a", 2).slice(0, 2),
        user("s1", "steer-1"),
        compaction("k1"),
        ...calls("run-a", 2).slice(2),
        stoppedReply("run-a"),
      ],
      1,
    ),
    moves: {},
    runs: ["run-a"],
  }),
};

/** A task with one run in each state, its page from its message or from inside it. */
const oneRun = (state: RunState | "not run", from: 0 | 1): Case => {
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
  const started = [user("u1", "run-x"), ...calls("run-x", 2)];
  const transcript =
    state === "failed"
      ? page([...started, failure], from)
      : state === "not run"
        ? page([user("u1", "run-x"), notRun])
        : state === "stopped"
          ? page([...started, stoppedReply("run-x")], from)
          : state === "completed"
            ? page([...started, reply("run-x")], from)
            : withRun(page(started, from, "run-x"), "run-x", { state });
  return { transcript, moves: {}, runs: ["run-x"] };
};
const STATES = [
  "queued",
  "running",
  "waiting",
  "stopping",
  "completed",
  "stopped",
  "failed",
  "cancelled",
] as const;
for (const state of STATES) {
  CASES[`a task with one run, ${state}, its message on the page`] = () => oneRun(state, 0);
  CASES[`a task with one run, ${state}, the page starting inside it`] = () => oneRun(state, 1);
}
CASES["a task with one run, not run"] = () => oneRun("not run", 0);

// Recorded with this file run against the merge base's `Conversation.tsx` and `live.ts`; the status
// line has counted the run's actions since.
const BEFORE: Record<string, Drawing> = {
  "the latest run's calls, then a person's message no run answers": {
    pieces: [
      ["foot", "feed-run-a", ""],
      ["foot", "end-run-a", ""],
      [
        "foot",
        "line-run-a",
        "Worked · 2 actions Read 2 times a file Read a file 1 line Read a file 1 line model not reported · effort not reported · run-a",
      ],
    ],
    incomplete: [],
    echoes: [],
    folded: [],
    drawsCards: ["run-a"],
    engineRuns: ["run-a"],
  },
  "a page that starts inside yesterday's run, today's turn after it": {
    pieces: [
      ["end", "end-run-b", ""],
      [
        "end",
        "line-run-b",
        "Worked · 2 actions Read 2 times a file Read a file 1 line Read a file 1 line model not reported · effort not reported · run-b",
      ],
      ["foot", "feed-run-a", ""],
      ["foot", "end-run-a", ""],
      [
        "foot",
        "line-run-a",
        "Worked · 1 action Read a file 1 line model not reported · effort not reported · run-a",
      ],
    ],
    incomplete: [],
    echoes: [],
    folded: [],
    drawsCards: ["run-a"],
    engineRuns: ["run-a"],
  },
  "a page that starts with a compaction, then an earlier run's rows": {
    pieces: [
      ["end", "end-run-b", ""],
      [
        "end",
        "line-run-b",
        "Worked · 2 actions Read 2 times a file Read a file 1 line Read a file 1 line model not reported · effort not reported · run-b",
      ],
      ["foot", "feed-run-a", ""],
      ["foot", "end-run-a", ""],
      [
        "foot",
        "line-run-a",
        "Worked · 2 actions Read 2 times a file Read a file 1 line Read a file 1 line model not reported · effort not reported · run-a",
      ],
    ],
    incomplete: [],
    echoes: [],
    folded: [],
    drawsCards: ["run-a"],
    engineRuns: ["run-a"],
  },
  "a steer it took and a compaction inside an earlier run": {
    pieces: [
      ["end", "end-run-b", ""],
      [
        "end",
        "line-run-b",
        "Worked · 2 actions Read 2 times a file Read a file 1 line Read a file 1 line model not reported · effort not reported · run-b",
      ],
      ["foot", "feed-run-a", ""],
      ["foot", "end-run-a", ""],
      [
        "foot",
        "line-run-a",
        "Worked · 3 actions Read 3 times a file Read a file 1 line Read a file 1 line Read a file 1 line model not reported · effort not reported · run-a",
      ],
    ],
    incomplete: [],
    echoes: [],
    folded: [],
    drawsCards: ["run-a"],
    engineRuns: ["run-a"],
  },
  "an earlier stopped run whose saved partial reply is a row of its own": {
    pieces: [
      ["end", "end-run-b", ""],
      [
        "end",
        "line-run-b",
        "Worked · 2 actions Read 2 times a file Read a file 1 line Read a file 1 line model not reported · effort not reported · run-b",
      ],
      ["foot", "feed-run-a", ""],
      [
        "foot",
        "end-run-a",
        "Stopped after 0s, with no local Stop confirmed. Completed actions are not undone.",
      ],
      [
        "foot",
        "line-run-a",
        "Stopped · 2 actions Read 2 times a file Read a file 1 line Read a file 1 line model not reported · effort not reported · run-a",
      ],
    ],
    incomplete: [],
    echoes: [],
    folded: [],
    drawsCards: ["run-a"],
    engineRuns: ["run-a"],
  },
  "an earlier run's kept preamble, a later call of it on the page": {
    pieces: [
      ["end", "end-run-b", ""],
      [
        "end",
        "line-run-b",
        "Worked · 2 actions Read 2 times a file Read a file 1 line Read a file 1 line model not reported · effort not reported · run-b",
      ],
      ["foot", "feed-run-a", "First the folder list."],
      ["foot", "end-run-a", ""],
      [
        "foot",
        "line-run-a",
        "Worked · 1 action Read a file 1 line model not reported · effort not reported · run-a",
      ],
    ],
    incomplete: [],
    echoes: [],
    folded: [],
    drawsCards: ["run-a"],
    engineRuns: ["run-a"],
  },
  "an earlier run's kept final reply, which history lacks": {
    pieces: [
      ["end", "end-run-b", ""],
      [
        "end",
        "line-run-b",
        "Worked · 2 actions Read 2 times a file Read a file 1 line Read a file 1 line model not reported · effort not reported · run-b",
      ],
      ["foot", "feed-run-a", "Moved all three folders."],
      ["foot", "end-run-a", ""],
      [
        "foot",
        "line-run-a",
        "Worked · 2 actions Read 2 times a file Read a file 1 line Read a file 1 line model not reported · effort not reported · run-a",
      ],
    ],
    incomplete: [],
    echoes: [],
    folded: [],
    drawsCards: ["run-a"],
    engineRuns: ["run-a"],
  },
  "three runs with the same time, the middle one started by the bot": {
    pieces: [
      ["end", "end-run-c", ""],
      [
        "end",
        "line-run-c",
        "Worked · 1 action Read a file 1 line model not reported · effort not reported · run-c",
      ],
      ["foot", "feed-run-a", ""],
      ["foot", "end-run-a", ""],
      [
        "foot",
        "line-run-a",
        "Worked · 2 actions Read 2 times a file Read a file 1 line Read a file 1 line model not reported · effort not reported · run-a",
      ],
      ["foot", "feed-run-r", ""],
      ["foot", "end-run-r", ""],
      [
        "foot",
        "line-run-r",
        "Worked · 2 actions Read 2 times a file Read a file 1 line Read a file 1 line model not reported · effort not reported · run-r",
      ],
    ],
    incomplete: [],
    echoes: [],
    folded: [],
    drawsCards: ["run-a", "run-r"],
    engineRuns: ["run-a", "run-r"],
  },
  "an earlier stopped run ends at a call of a turn the bot started": {
    pieces: [
      ["end", "end-run-c", ""],
      [
        "end",
        "line-run-c",
        "Worked · 1 action Read a file 1 line model not reported · effort not reported · run-c",
      ],
      ["foot", "feed-run-a", ""],
      [
        "foot",
        "end-run-a",
        "Stopped after 0s, with no local Stop confirmed. Completed actions are not undone.",
      ],
      [
        "foot",
        "line-run-a",
        "Stopped · 2 actions Read 2 times a file Read a file 1 line Read a file 1 line model not reported · effort not reported · run-a",
      ],
      ["foot", "feed-run-r", ""],
      ["foot", "end-run-r", ""],
      [
        "foot",
        "line-run-r",
        "Worked · 1 action Read a file 1 line model not reported · effort not reported · run-r",
      ],
    ],
    incomplete: [],
    echoes: [],
    folded: [],
    drawsCards: ["run-a", "run-r"],
    engineRuns: ["run-a", "run-r"],
  },
  "an earlier stopped run, a turn the bot started after it at the same time": {
    pieces: [
      ["end", "end-run-c", ""],
      [
        "end",
        "line-run-c",
        "Worked · 1 action Read a file 1 line model not reported · effort not reported · run-c",
      ],
      ["foot", "feed-run-r", ""],
      ["foot", "end-run-r", ""],
      ["foot", "line-run-r", ""],
      ["foot", "feed-run-a", ""],
      [
        "foot",
        "end-run-a",
        "Stopped after 0s, with no local Stop confirmed. Completed actions are not undone.",
      ],
      [
        "foot",
        "line-run-a",
        "Stopped · 2 actions Read 2 times a file Read a file 1 line Read a file 1 line model not reported · effort not reported · run-a",
      ],
    ],
    incomplete: [],
    echoes: [],
    folded: [],
    drawsCards: ["run-a", "run-r"],
    engineRuns: ["run-r", "run-a"],
  },
  "an earlier stopped run, a turn the bot started after it, both on the page": {
    pieces: [
      ["end", "end-run-c", ""],
      [
        "end",
        "line-run-c",
        "Worked · 1 action Read a file 1 line model not reported · effort not reported · run-c",
      ],
      ["foot", "feed-run-a", ""],
      [
        "foot",
        "end-run-a",
        "Stopped after 0s, with no local Stop confirmed. Completed actions are not undone.",
      ],
      [
        "foot",
        "line-run-a",
        "Stopped · 2 actions Read 2 times a file Read a file 1 line Read a file 1 line model not reported · effort not reported · run-a",
      ],
      ["foot", "feed-run-r", ""],
      ["foot", "end-run-r", ""],
      ["foot", "line-run-r", ""],
    ],
    incomplete: [],
    echoes: [],
    folded: [],
    drawsCards: ["run-a", "run-r"],
    engineRuns: ["run-a", "run-r"],
  },
  "a notice naming no run between an earlier run and the next message": {
    pieces: [
      ["end", "end-run-b", ""],
      [
        "end",
        "line-run-b",
        "Worked · 2 actions Read 2 times a file Read a file 1 line Read a file 1 line model not reported · effort not reported · run-b",
      ],
      ["foot", "feed-run-a", ""],
      ["foot", "end-run-a", ""],
      [
        "foot",
        "line-run-a",
        "Worked · 2 actions Read 2 times a file Read a file 1 line Read a file 1 line model not reported · effort not reported · run-a",
      ],
    ],
    incomplete: [],
    echoes: [],
    folded: [],
    drawsCards: ["run-a"],
    engineRuns: ["run-a"],
  },
  "yesterday's run that a later page no longer holds": {
    pieces: [
      ["end", "end-run-b", ""],
      [
        "end",
        "line-run-b",
        "Worked · 2 actions Read 2 times a file Read a file 1 line Read a file 1 line model not reported · effort not reported · run-b",
      ],
      ["foot", "feed-run-a", ""],
      ["foot", "end-run-a", ""],
      [
        "foot",
        "line-run-a",
        "Worked · 1 action Read a file 1 line model not reported · effort not reported · run-a",
      ],
    ],
    incomplete: [],
    echoes: [],
    folded: [],
    drawsCards: ["run-a"],
    engineRuns: ["run-a"],
  },
  "a page that starts at yesterday's reply alone": {
    pieces: [
      ["end", "end-run-b", ""],
      [
        "end",
        "line-run-b",
        "Worked · 2 actions Read 2 times a file Read a file 1 line Read a file 1 line model not reported · effort not reported · run-b",
      ],
      ["foot", "feed-run-a", ""],
      ["foot", "end-run-a", ""],
      [
        "foot",
        "line-run-a",
        "Worked · 3 actions Read 3 times a file Read a file 1 line Read a file 1 line Read a file 1 line model not reported · effort not reported · run-a",
      ],
    ],
    incomplete: [],
    echoes: [],
    folded: [],
    drawsCards: ["run-a"],
    engineRuns: ["run-a"],
  },
  "a page that starts at yesterday's reply alone, its run keeping a failed action": {
    pieces: [
      ["end", "end-run-b", ""],
      [
        "end",
        "line-run-b",
        "Worked · 2 actions Read 2 times a file Read a file 1 line Read a file 1 line model not reported · effort not reported · run-b",
      ],
      ["foot", "feed-run-a", ""],
      ["foot", "end-run-a", ""],
      [
        "foot",
        "line-run-a",
        "Worked · 3 actions · 1 failed Read 2 times couldn&#x27;t read a file 1 failed Couldn&#x27;t read a file no such file Failed Read a file 1 line Read a file 1 line model not reported · effort not reported · run-a",
      ],
    ],
    incomplete: [],
    echoes: [],
    folded: [],
    drawsCards: ["run-a"],
    engineRuns: ["run-a"],
  },
  "a page that starts at yesterday's reply alone, its failed action said by its details": {
    pieces: [
      ["end", "end-run-b", ""],
      [
        "end",
        "line-run-b",
        "Worked · 2 actions Read 2 times a file Read a file 1 line Read a file 1 line model not reported · effort not reported · run-b",
      ],
      ["foot", "feed-run-a", ""],
      ["foot", "end-run-a", ""],
      [
        "foot",
        "line-run-a",
        "Worked · 3 actions · 1 failed Read 2 times couldn&#x27;t read a file 1 failed Couldn&#x27;t read a file no such file Failed Read a file 1 line Read a file 1 line model not reported · effort not reported · run-a",
      ],
    ],
    incomplete: [],
    echoes: [],
    folded: [],
    drawsCards: ["run-a"],
    engineRuns: ["run-a"],
  },
  "the latest run, its page starting at its stopped partial reply": {
    pieces: [
      ["end", "end-run-a", ""],
      [
        "end",
        "line-run-a",
        "Worked · 3 actions · 0 shown model not reported · effort not reported · run-a",
      ],
      ["foot", "feed-run-b", ""],
      [
        "foot",
        "end-run-b",
        "Stopped after 0s, with no local Stop confirmed. Completed actions are not undone.",
      ],
      [
        "foot",
        "line-run-b",
        "Stopped · 3 actions Read 3 times a file Read a file 1 line Read a file 1 line Read a file 1 line model not reported · effort not reported · run-b",
      ],
    ],
    incomplete: [],
    echoes: [],
    folded: [],
    drawsCards: ["run-b"],
    engineRuns: ["run-b"],
  },
  "the latest run, a later page starting at its reply": {
    pieces: [
      ["end", "end-run-a", ""],
      [
        "end",
        "line-run-a",
        "Worked · 3 actions · 0 shown model not reported · effort not reported · run-a",
      ],
      ["foot", "feed-run-b", ""],
      ["foot", "end-run-b", ""],
      [
        "foot",
        "line-run-b",
        "Worked · 3 actions Read 3 times a file Read a file 1 line Read a file 1 line Read a file 1 line model not reported · effort not reported · run-b",
      ],
    ],
    incomplete: [],
    echoes: [],
    folded: [],
    drawsCards: ["run-b"],
    engineRuns: ["run-b"],
  },
  "the latest run started at an older time, its partial reply with none": {
    pieces: [
      ["end", "end-run-a", ""],
      [
        "end",
        "line-run-a",
        "Worked · 2 actions · 0 shown model not reported · effort not reported · run-a",
      ],
      ["foot", "feed-run-b", ""],
      [
        "foot",
        "end-run-b",
        "Stopped after 0s, with no local Stop confirmed. Completed actions are not undone.",
      ],
      [
        "foot",
        "line-run-b",
        "Stopped · 2 actions Read 2 times a file Read a file 1 line Read a file 1 line model not reported · effort not reported · run-b",
      ],
    ],
    incomplete: [],
    echoes: [],
    folded: [],
    drawsCards: ["run-b"],
    engineRuns: ["run-b"],
  },
  "the only run, with a steer, a compaction, another call and a stop": {
    pieces: [
      ["foot", "feed-run-a", ""],
      [
        "foot",
        "end-run-a",
        "Stopped after 0s, with no local Stop confirmed. Completed actions are not undone.",
      ],
      [
        "foot",
        "line-run-a",
        "Stopped · 2 actions Read 2 times a file Read a file 1 line Read a file 1 line model not reported · effort not reported · run-a",
      ],
    ],
    incomplete: [],
    echoes: [],
    folded: [],
    drawsCards: ["run-a"],
    engineRuns: ["run-a"],
  },
  "a task with one run, queued, its message on the page": {
    pieces: [
      ["end", "end-run-x", ""],
      ["end", "line-run-x", ""],
    ],
    incomplete: [],
    echoes: [],
    folded: [],
    drawsCards: [],
    engineRuns: [],
  },
  "a task with one run, queued, the page starting inside it": {
    pieces: [],
    incomplete: [],
    echoes: [],
    folded: [],
    drawsCards: [],
    engineRuns: [],
  },
  "a task with one run, running, its message on the page": {
    pieces: [
      ["foot", "feed-run-x", ""],
      ["foot", "status-run-x", "Thinking · 2 actions"],
    ],
    incomplete: [],
    echoes: [],
    folded: [],
    drawsCards: ["run-x"],
    engineRuns: ["run-x"],
  },
  "a task with one run, running, the page starting inside it": {
    pieces: [
      ["foot", "feed-run-x", ""],
      ["foot", "status-run-x", "Thinking · 2 actions"],
    ],
    incomplete: [],
    echoes: [],
    folded: [],
    drawsCards: ["run-x"],
    engineRuns: ["run-x"],
  },
  "a task with one run, waiting, its message on the page": {
    pieces: [
      ["foot", "feed-run-x", ""],
      ["foot", "status-run-x", "Thinking · 2 actions"],
    ],
    incomplete: [],
    echoes: [],
    folded: [],
    drawsCards: ["run-x"],
    engineRuns: ["run-x"],
  },
  "a task with one run, waiting, the page starting inside it": {
    pieces: [
      ["foot", "feed-run-x", ""],
      ["foot", "status-run-x", "Thinking · 2 actions"],
    ],
    incomplete: [],
    echoes: [],
    folded: [],
    drawsCards: ["run-x"],
    engineRuns: ["run-x"],
  },
  "a task with one run, stopping, its message on the page": {
    pieces: [
      ["foot", "feed-run-x", ""],
      ["foot", "status-run-x", "Stopping… · 2 actions"],
    ],
    incomplete: [],
    echoes: [],
    folded: [],
    drawsCards: ["run-x"],
    engineRuns: ["run-x"],
  },
  "a task with one run, stopping, the page starting inside it": {
    pieces: [
      ["foot", "feed-run-x", ""],
      ["foot", "status-run-x", "Stopping… · 2 actions"],
    ],
    incomplete: [],
    echoes: [],
    folded: [],
    drawsCards: ["run-x"],
    engineRuns: ["run-x"],
  },
  "a task with one run, completed, its message on the page": {
    pieces: [
      ["end", "end-run-x", ""],
      [
        "end",
        "line-run-x",
        "Worked · 2 actions Read 2 times a file Read a file 1 line Read a file 1 line model not reported · effort not reported · run-x",
      ],
    ],
    incomplete: [],
    echoes: [],
    folded: [],
    drawsCards: [],
    engineRuns: [],
  },
  "a task with one run, completed, the page starting inside it": {
    pieces: [
      ["foot", "feed-run-x", ""],
      ["foot", "end-run-x", ""],
      [
        "foot",
        "line-run-x",
        "Worked · 2 actions Read 2 times a file Read a file 1 line Read a file 1 line model not reported · effort not reported · run-x",
      ],
    ],
    incomplete: [],
    echoes: [],
    folded: [],
    drawsCards: ["run-x"],
    engineRuns: ["run-x"],
  },
  "a task with one run, stopped, its message on the page": {
    pieces: [
      [
        "end",
        "end-run-x",
        "Stopped after 0s, with no local Stop confirmed. Completed actions are not undone.",
      ],
      [
        "end",
        "line-run-x",
        "Stopped · 2 actions Read 2 times a file Read a file 1 line Read a file 1 line model not reported · effort not reported · run-x",
      ],
    ],
    // Its stop's note says the reply was cut off (#2430).
    incomplete: [],
    echoes: [],
    folded: [],
    drawsCards: [],
    engineRuns: [],
  },
  "a task with one run, stopped, the page starting inside it": {
    pieces: [
      ["foot", "feed-run-x", ""],
      [
        "foot",
        "end-run-x",
        "Stopped after 0s, with no local Stop confirmed. Completed actions are not undone.",
      ],
      [
        "foot",
        "line-run-x",
        "Stopped · 2 actions Read 2 times a file Read a file 1 line Read a file 1 line model not reported · effort not reported · run-x",
      ],
    ],
    incomplete: [],
    echoes: [],
    folded: [],
    drawsCards: ["run-x"],
    engineRuns: ["run-x"],
  },
  "a task with one run, failed, its message on the page": {
    pieces: [
      [
        "end",
        "end-run-x",
        "Otto couldn&#x27;t finish this turn The model&#x27;s provider refused the request. Try again Details",
      ],
      [
        "end",
        "line-run-x",
        "Failed · 2 actions Read 2 times a file Read a file 1 line Read a file 1 line model not reported · effort not reported · run-x",
      ],
    ],
    incomplete: [],
    echoes: ["e1:5"],
    folded: [],
    drawsCards: [],
    engineRuns: [],
  },
  "a task with one run, failed, the page starting inside it": {
    pieces: [
      ["foot", "feed-run-x", ""],
      [
        "foot",
        "end-run-x",
        "Otto couldn&#x27;t finish an earlier turn The model&#x27;s provider refused the request. Details",
      ],
      [
        "foot",
        "line-run-x",
        "Failed · 2 actions Read 2 times a file Read a file 1 line Read a file 1 line model not reported · effort not reported · run-x",
      ],
    ],
    incomplete: [],
    echoes: ["e1:4"],
    folded: [],
    drawsCards: ["run-x"],
    engineRuns: ["run-x"],
  },
  "a task with one run, cancelled, its message on the page": {
    pieces: [
      ["end", "end-run-x", ""],
      ["end", "line-run-x", "2 actions Read 2 times a file Read a file 1 line Read a file 1 line"],
    ],
    incomplete: [],
    echoes: [],
    folded: [],
    drawsCards: [],
    engineRuns: [],
  },
  "a task with one run, cancelled, the page starting inside it": {
    pieces: [],
    incomplete: [],
    echoes: [],
    folded: [],
    drawsCards: [],
    engineRuns: [],
  },
  "a task with one run, not run": {
    pieces: [
      [
        "end",
        "end-run-x",
        "The gateway couldn&#x27;t run this message Try again, or choose another model for this bot. Try again Change model Details",
      ],
      ["end", "line-run-x", ""],
    ],
    incomplete: [],
    echoes: [],
    folded: [],
    drawsCards: [],
    engineRuns: [],
  },
};

describe("#1373: a run's block moves whole to its own rows, or stays; nothing is left out", () => {
  for (const [name, make] of Object.entries(CASES))
    it(`${name}: everything drawn before is drawn, once, with the same words`, () => {
      const { transcript, moves, runs } = make();
      const before = BEFORE[name];
      expect(before).toBeDefined();
      const moved = Object.fromEntries(
        Object.entries(moves).map(([run, id]) => [run, message(transcript, id)]),
      );
      expectAsBefore(drawing(transcript), before!, moved, runs);
    });
});

describe("#1373: what moves", () => {
  it("a page that starts inside yesterday's run: its line under its own rows, above today's message, one line at the foot", () => {
    const transcript = page([...yesterday, ...today], 5);
    expect(transcript.runs.find((run) => run.id === "run-a")!.anchorItemId).toBeNull();
    const { pieces } = drawing(transcript);
    const lines = pieces.filter(([, key]) => key.startsWith("line-"));
    expect(lines.map(([at, key]) => [at, key])).toEqual([
      [message(transcript, "u2"), "line-run-a"],
      ["end", "line-run-b"],
    ]);
  });

  it("an earlier run's kept preamble moves with its block", () => {
    const { pieces } = drawing(
      CASES["an earlier run's kept preamble, a later call of it on the page"]!().transcript,
    );
    expect(pieces.find(([, key]) => key === "feed-run-a")![2]).toContain("First the folder list.");
  });

  it("an earlier run's kept final reply moves with its block", () => {
    const { pieces } = drawing(
      CASES["an earlier run's kept final reply, which history lacks"]!().transcript,
    );
    expect(pieces.find(([, key]) => key === "feed-run-a")![2]).toContain(
      "Moved all three folders.",
    );
  });

  it("a reply-only page keeps a failed action its details say: drawn at the foot", () => {
    const { pieces } = drawing(
      CASES[
        "a page that starts at yesterday's reply alone, its failed action said by its details"
      ]!().transcript,
    );
    expect(pieces.filter(([at, key]) => at === "foot" && key.endsWith("-run-a"))).not.toEqual([]);
  });

  it("the only run's Stop note stays under its partial reply, at the foot", () => {
    const { pieces } = drawing(
      CASES["the only run, with a steer, a compaction, another call and a stop"]!().transcript,
    );
    expect(pieces.filter(([, key]) => key.endsWith("-run-a")).map(([at]) => at)).not.toContain(
      "u1",
    );
    expect(pieces.some(([at, key]) => at === "foot" && key === "end-run-a")).toBe(true);
  });
});

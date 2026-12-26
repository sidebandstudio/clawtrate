// Two runs whose calls share an id, as a provider that numbers its calls afresh in each run gives
// them (#1322): each history row's card reads its own run's call, and so does its opened Raw. Every
// name is invented.

import {
  emptyActivity,
  initialState,
  newRun,
  readingContextOf,
  type ClawtrateBridge,
  type Step,
  type Transcript,
  type TranscriptItem,
} from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { ActionScope, ItemFeed } from "../src/actions/feed.tsx";
import { BridgeProvider } from "../src/bridge.tsx";
import { CardScope } from "../src/cards/TranscriptCards.tsx";

vi.mock("../src/preferences.ts", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useShowCommands: () => [true, () => {}],
  useShowThinking: () => [false, () => {}],
}));

// What a card keeps open lives in the device's store, which a markup render has none of: closed,
// unless the test opens each card on its Raw view.
const opened = vi.hoisted(() => ({ raw: false }));
vi.mock("../src/actions/view-state.ts", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useView: (_task: string, key: string, initial: unknown) => [
    !opened.raw
      ? initial
      : key.startsWith("call:")
        ? true
        : key.startsWith("view:")
          ? "raw"
          : initial,
    () => {},
  ],
}));

vi.mock("../src/bridge.tsx", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useClawtrateState: () => initialState,
  useClawtrateSelector: (select: (state: unknown) => unknown) => select(initialState),
  useEngineMachine: () => undefined,
}));

const KEY = "agent:otto:board";

const step = (name: string, path: string, runId: string): Step => ({
  id: "tool:call_1",
  kind: "tool",
  title: name,
  toolName: name,
  toolCallId: "call_1",
  status: "done",
  startedAt: 1,
  endedAt: 2,
  args: { path },
  argsText: null,
  output: null,
  result: { text: "ok", totalChars: 2 },
  error: null,
  approvalId: null,
  failureKind: null,
  truncated: false,
  replaceable: false,
  correction: 0,
  continuation: null,
  raw: { source: "history", runId, call: { arguments: { path: `${runId}-raw.md` } }, result: "ok" },
  rawSize: null,
});

const said = (
  id: string,
  role: TranscriptItem["role"],
  blocks: TranscriptItem["blocks"],
  runId?: string,
): TranscriptItem => ({
  id,
  role,
  timestamp: null,
  model: null,
  blocks,
  ...(runId ? { runId } : {}),
});

const call = (name: string): TranscriptItem["blocks"][number] => ({
  kind: "tool-call",
  callId: "call_1",
  name,
  argumentsText: "{}",
  result: null,
});

const transcript: Transcript = {
  ...emptyActivity,
  linkedRuns: {},
  interSession: [],
  mcpTools: {},
  sessionKey: KEY,
  status: "ready",
  error: null,
  hasMore: false,
  live: null,
  loadedAt: 1,
  items: [
    said("u1", "user", [{ kind: "text", text: "Run the checks" }]),
    said("a1", "assistant", [call("run_checks")], "r1"),
    said("u2", "user", [{ kind: "text", text: "Show the board" }]),
    said("a2", "assistant", [call("show_board")], "r2"),
  ],
  runs: [
    {
      ...newRun("r1", { state: "completed", origin: "gateway", bound: true }, 1),
      anchorItemId: "u1",
      steps: [step("run_checks", "checks.md", "r1")],
    },
    {
      ...newRun("r2", { state: "completed", origin: "gateway", bound: true }, 3),
      anchorItemId: "u2",
      steps: [step("show_board", "board.md", "r2")],
    },
  ],
};

/** One history row's feed, drawn among the task's. */
function draw(itemId: string): string {
  const bridge = {
    invoke: () => Promise.reject(new Error("not in this test")),
    send: () => Promise.reject(new Error("not in this test")),
  } as unknown as ClawtrateBridge;
  const scope = createElement(ActionScope, {
    taskKey: KEY,
    transcript,
    engineRuns: [],
    lost: false,
    readOnly: true,
    ctx: readingContextOf(transcript),
    children: createElement(ItemFeed, { itemId }),
  });
  return renderToStaticMarkup(
    createElement(BridgeProvider, {
      bridge,
      children: createElement(CardScope, { taskKey: KEY, transcript, children: scope }),
    }),
  );
}

it("#1322: two runs that reuse a call id each draw their own run's call", () => {
  expect(draw("a1")).toContain('title="Call to run checks · checks.md"');
  expect(draw("a2")).toContain('title="Call to show board · board.md"');
});

it("#1322: each card's Raw shows its own run's call, when two runs reuse a call id", () => {
  opened.raw = true;
  // Each card's Raw: its run's arguments as received, and its run's id.
  const raw = (run: string) => [
    `&quot;${run}-raw.md&quot;`,
    `<dt>Run</dt><dd><span class="mono">${run}</span>`,
  ];
  try {
    const older = draw("a1");
    const newer = draw("a2");
    for (const part of raw("r1")) {
      expect(older).toContain(part);
      expect(newer).not.toContain(part);
    }
    for (const part of raw("r2")) {
      expect(newer).toContain(part);
      expect(older).not.toContain(part);
    }
  } finally {
    opened.raw = false;
  }
});

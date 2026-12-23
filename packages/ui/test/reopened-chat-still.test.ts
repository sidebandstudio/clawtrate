// A chat opened again just after its bot answered (#4789): nothing below the answer is drawn only
// to be taken away, which would move the answer and its buttons under a press. The transcript is
// the engine client's fold of the engine's record, drawn by the real Conversation. Every name and
// text is invented.
import { createRequire } from "node:module";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  initialState,
  type Bot,
  type ClawtrateBridge,
  type ClawtrateState,
  type HostInfo,
  type Task,
  type Transcript,
} from "@clawtrate/core";
import { applyEvents, fromSnapshot } from "../../engine-client/src/fold/record.ts";
import { loadingTranscript, transcriptOf } from "../../engine-client/src/fold/transcript.ts";

type Node = { type: unknown; props: Record<string, unknown> };
type Instance = Node & { findAll(test: (node: Node) => boolean): Instance[] };
type Renderer = { root: Instance; update(element: unknown): void; unmount(): void };
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown): Renderer;
  act(work: () => Promise<void> | void): Promise<void>;
};

vi.mock("react-dom", async (actual) => ({
  ...(await actual<object>()),
  createPortal: (children: unknown) => children,
}));
vi.mock("../src/preferences.ts", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useShowCommands: () => [false, () => {}],
  useShowThinking: () => [false, () => {}],
}));
vi.mock("../src/task-model.ts", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useModelChanges: () => [],
  useRunEffortsVersion: () => 0,
}));
vi.mock("../src/actions/view-state.ts", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useView: (_task: string, _key: string, fallback: unknown) => [fallback, () => {}],
}));
const element = () => ({
  style: {},
  dataset: {},
  setAttribute() {},
  removeAttribute() {},
  append() {},
  appendChild() {},
  removeChild() {},
  remove() {},
  addEventListener() {},
  removeEventListener() {},
});
vi.stubGlobal("window", {
  addEventListener() {},
  removeEventListener() {},
  matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  setTimeout: () => 0,
  clearTimeout() {},
  requestAnimationFrame: () => 0,
  cancelAnimationFrame() {},
});
vi.stubGlobal("document", {
  documentElement: element(),
  body: element(),
  head: element(),
  activeElement: null,
  createElement: element,
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener() {},
  removeEventListener() {},
});
const { BridgeProvider } = await import("../src/bridge.tsx");
const { Conversation } = await import("../src/Conversation.tsx");

const T0 = 1_798_000_000_000;
const info: HostInfo = { kind: "desktop", version: "0.1.0" };
const otto = { id: "otto", name: "Otto", role: "", status: "idle" } as unknown as Bot;
const task = {
  key: "t-otto",
  id: "t-otto",
  botId: "otto",
  title: "Notes",
  kind: "direct",
  status: "done",
} as unknown as Task;

/** Otto's turn, which began at `T0`: still going, or answered and ended a second later. */
function turn(ended: boolean): Transcript {
  const event = (sequence: number, at: number, kind: string, payload: Record<string, unknown>) => ({
    taskId: task.key,
    sequence,
    occurredAt: T0 + at,
    kind,
    payload,
  });
  const empty = fromSnapshot({
    t: "task.snapshot",
    task,
    sequence: 0,
    messages: [],
    turns: [],
    requests: [],
    items: [],
    earlier: false,
  } as never);
  const events = [
    event(1, 0, "message.sent", {
      messageId: "m",
      role: "person",
      text: "What is on row 3?",
      ordinal: 1,
      startsTurn: "a",
    }),
    event(2, 0, "turn.began", { turnId: "a", subscriptionId: "codex" }),
    ...(ended
      ? [
          event(3, 1000, "bot.message", {
            turnId: "a",
            messageId: "b",
            ordinal: 2,
            text: "Plums.",
            status: "whole",
          }),
          event(4, 1000, "turn.ended", { turnId: "a", status: "finished" }),
        ]
      : []),
  ];
  return transcriptOf(task.key, applyEvents(empty, events as never), T0);
}

function view(transcript: Transcript) {
  const state = {
    ...initialState,
    connection: {
      ...initialState.connection,
      status: "connected",
      engine: true,
      canOperate: true,
    },
    discovery: { status: "ready", error: null, detail: null, partial: false, tasksRead: null },
    bots: [otto],
    tasksByBot: { otto: [task] },
    transcripts: { [task.key]: transcript },
  } as ClawtrateState;
  const bridge = {
    info,
    getState: () => state,
    subscribe: () => () => {},
    send: async () => {},
    invoke: async () => {},
  } as unknown as ClawtrateBridge;
  return createElement(BridgeProvider, {
    bridge,
    children: createElement(Conversation, {
      task,
      bot: otto,
      taskCount: 1,
      discovery: state.discovery,
      transcript,
      openError: null,
      panelOpen: false,
      onTogglePanel: () => {},
      onOpenPanel: () => {},
      onBack: () => {},
      onReload: () => {},
      strip: null,
      refreshNote: false,
      interactive: true,
      connection: state.connection,
      online: true,
      current: true,
      granted: false,
      machine: "engine-a",
    }),
  });
}

let tree: Renderer | undefined;
const show = (transcript: Transcript) =>
  act(() => {
    if (tree === undefined) tree = create(view(transcript));
    else tree.update(view(transcript));
  });
const drawn = (test: (props: Record<string, unknown>) => boolean) =>
  tree!.root.findAll((node) => typeof node.type === "string" && test(node.props)).length;
const turns = () => drawn((props) => props["data-testid"] === "transcript-turn");
const statusLines = () => drawn((props) => props.className === "status-line");
const leavingLines = () => drawn((props) => props["data-leaving"] === "true");

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  // Half a second after the turn's end.
  vi.setSystemTime(T0 + 1500);
});
afterEach(async () => {
  if (tree) await act(() => tree!.unmount());
  tree = undefined;
  vi.useRealTimers();
});

describe("the status line of a run that has just ended", () => {
  it("#4789: a chat opened just after its bot answered draws no line under the answer to take away", async () => {
    await show(loadingTranscript(task.key));
    await show(turn(true));
    expect(turns()).toBe(2);
    expect(statusLines()).toBe(0);
  });

  it("#4789: a run watched to its end still has its line fade, and then it is gone", async () => {
    await show(turn(false));
    expect(statusLines()).toBe(1);
    expect(leavingLines()).toBe(0);
    await show(turn(true));
    expect(turns()).toBe(2);
    expect(leavingLines()).toBe(1);
    await act(() => void vi.advanceTimersByTime(200));
    expect(statusLines()).toBe(0);
  });
});

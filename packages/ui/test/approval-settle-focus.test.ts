// Where keyboard focus goes when an approval settles on the engine. The transcript is the engine
// client's fold of an engine request and its answer; the conversation draws it as it would on the
// desktop, with "Show commands" on and off. Every name and text is invented.
import { createRequire } from "node:module";
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  initialState,
  type Bot,
  type ClawtrateBridge,
  type ClawtrateState,
  type HostInfo,
  type Task,
} from "@clawtrate/core";
import { applyEvents, fromSnapshot } from "../../engine-client/src/fold/record.ts";
import { transcriptOf } from "../../engine-client/src/fold/transcript.ts";
import { setBotSettingsOpener } from "../src/bots/settings-request.ts";

type Node = { type: string; props: Record<string, unknown> };
type Instance = Node & { findAll(test: (node: Node) => boolean): Instance[] };
type Renderer = { root: Instance; update(element: unknown): void; unmount(): void };
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown, options: { createNodeMock(element: Node): unknown }): Renderer;
  act(work: () => Promise<void> | void): Promise<void>;
};

let commands = true;
vi.mock("react-dom", async (actual) => ({
  ...(await actual<object>()),
  createPortal: (children: unknown) => children,
}));
vi.mock("../src/preferences.ts", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useShowCommands: () => [commands, () => {}],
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
  setTimeout,
  clearTimeout,
  requestAnimationFrame: () => 0,
  cancelAnimationFrame() {},
});
const page = {
  documentElement: element(),
  body: element(),
  head: element(),
  activeElement: null as unknown,
  createElement: element,
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener() {},
  removeEventListener() {},
};
vi.stubGlobal("document", page);
const { BridgeProvider } = await import("../src/bridge.tsx");
const { Conversation } = await import("../src/Conversation.tsx");

const info: HostInfo = { kind: "desktop", version: "0.1.0" };
const otto = { id: "otto", name: "Otto", role: "", status: "working" } as unknown as Bot;
const task = {
  key: "t-otto",
  id: "t-otto",
  botId: "otto",
  title: "Notes",
  kind: "direct",
  status: "waiting",
} as unknown as Task;

/** Otto's turn waiting on an approval, and with `answer`, the engine's record of its answer. */
function transcript(answer?: string, schedule?: Record<string, unknown>) {
  const event = (sequence: number, kind: string, payload: Record<string, unknown>) => ({
    taskId: task.key,
    sequence,
    occurredAt: 1000 + sequence,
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
  const request = { turnId: "a", requestId: "w1" };
  const events = [
    event(1, "message.sent", {
      messageId: "m",
      role: "person",
      text: "Clear the cache",
      ordinal: 1,
      startsTurn: "a",
    }),
    event(2, "turn.began", { turnId: "a", subscriptionId: "codex" }),
    event(3, "bot.message", {
      turnId: "a",
      messageId: "b",
      ordinal: 2,
      text: "I'll clear it.",
      status: "whole",
    }),
    event(4, "request.changed", {
      ...request,
      kind: "approval",
      prompt: "Delete the cache folder?",
      ...(schedule ?? { action: { kind: "file_change", paths: ["cache"] } }),
      options: [
        { id: "allow_once", label: "Allow" },
        { id: "decline", label: "Deny" },
      ],
      status: "open",
    }),
    ...(answer ? [event(5, "request.answered", { ...request, answer: { optionId: answer } })] : []),
  ];
  return transcriptOf(task.key, applyEvents(empty, events as never), 1005);
}

let state: ClawtrateState;
const sent: unknown[] = [];
const bridge = {
  info,
  getState: () => state,
  subscribe: () => () => {},
  send: async () => {},
  invoke: async (command: unknown) => void sent.push(command),
} as unknown as ClawtrateBridge;

function view(answer?: string, schedule?: Record<string, unknown>) {
  const tr = transcript(answer, schedule);
  state = {
    ...initialState,
    connection: {
      ...initialState.connection,
      status: "connected",
      engine: true,
      canOperate: true,
      canApprove: true,
      canAnswer: true,
    },
    discovery: { status: "ready", error: null, detail: null, partial: false, tasksRead: null },
    bots: [otto],
    tasksByBot: { otto: [task] },
    transcripts: { [task.key]: tr },
  } as ClawtrateState;
  return createElement(BridgeProvider, {
    bridge,
    children: createElement(Conversation, {
      task,
      bot: otto,
      taskCount: 1,
      discovery: state.discovery,
      transcript: tr,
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
      machine: "engine-a",
    }),
  });
}

/** A summary, the line a settled card is focused through: focusing it makes it the page's focus. */
type Line = { element: Node; focus(): void };
const lineOf = (node: Node): Line | null =>
  node.type === "summary"
    ? {
        element: node,
        focus() {
          page.activeElement = this;
        },
      }
    : null;

let tree: Renderer | undefined;
const show = (element: unknown) =>
  act(() => {
    if (tree === undefined) tree = create(element, { createNodeMock: lineOf });
    else tree.update(element);
  });
const card = () => {
  const [found] = tree!.root.findAll(
    (node) => typeof node.type === "string" && node.props["data-testid"] === "approval-card",
  );
  return found!;
};
/** The words an element's children say. */
const words = (node: unknown): string =>
  typeof node === "string"
    ? node
    : Array.isArray(node)
      ? node.map(words).join(" ")
      : words((node as { props?: { children?: unknown } } | null)?.props?.children ?? "");

afterEach(async () => {
  if (tree) await act(() => tree!.unmount());
  tree = undefined;
  page.activeElement = null;
  sent.length = 0;
});

describe("an approval settling on the engine", () => {
  for (const shown of [true, false]) {
    it(`#4165: focus on Allow stays on the card's resolved line when the engine records the answer (commands ${shown ? "shown" : "hidden"})`, async () => {
      commands = shown;
      await show(view());
      const pending = card();
      expect(pending.props["data-state"]).toBe("pending");
      const [allow] = pending.findAll((node) => node.type === "button" && words(node) === "Allow");
      // Focus lands on Allow, inside the card, and the person presses it.
      page.activeElement = allow;
      await act(() => (pending.props.onFocus as () => void)());
      await act(() => (allow!.props.onClick as () => void)());
      expect(sent).toMatchObject([{ type: "resolveApproval", decision: "allow-once" }]);

      await show(view("allow_once"));
      const settled = card();
      expect(settled.props["data-state"]).toBe("allowed");
      const focused = (page.activeElement as Partial<Line> | null)?.element;
      expect(focused?.type).toBe("summary");
      expect(words(focused)).toMatch(/^Allowed once /);
    });
  }
});

it("#6762: a schedule approval shows the full team and lead's setting without allowing", async () => {
  const title = "Review of all regional deliveries and outstanding orders for the coming month";
  const opened: string[] = [];
  const stop = setBotSettingsOpener((id) => void opened.push(id));
  try {
    const element = view(undefined, {
      prompt: "Schedule a routine at 8 AM",
      routineTarget: "one-task",
    });
    state.bots = [
      { ...otto, permissions: "ask" },
      { ...otto, id: "june", name: "June" },
    ];
    state.tasksByBot.otto = [
      { ...task, key: "personal", title },
      {
        ...task,
        title,
        teamChat: { teamId: "team", route: "lead", botIds: ["otto", "june"], atWork: true },
      },
    ];
    await show(element);
    const summary = card().findAll((node) => node.props["data-testid"] === "routine-summary")[0]!;
    expect(summary).toBeDefined();
    const text = words(summary);
    expect(text).toContain(title);
    expect(text).toContain("Otto and June");
    expect(text).toContain("Otto asks before changes");
    const [settings] = summary.findAll((node) => node.type === "button");
    await act(() => (settings!.props.onClick as () => void)());
    expect(opened).toEqual(["otto"]);
    expect(sent).toEqual([]);
    await show(view(undefined, { prompt: "Schedule a routine", routineTarget: "new-task" }));
    const fresh = card().findAll((node) => node.props["data-testid"] === "routine-summary")[0]!;
    expect(words(fresh)).toContain("The next answer will be in a new task under Otto.");
    await show(view(undefined, { prompt: "Schedule a routine" }));
    expect(card().findAll((node) => node.props["data-testid"] === "routine-summary")).toEqual([]);
  } finally {
    stop();
  }
});

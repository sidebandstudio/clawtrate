// A chat opened again just after its bot answered (#4789): nothing below the answer is drawn only
// to be taken away, which would move the answer and its buttons under a press. The transcript is
// the engine client's fold of the engine's record, drawn by the real Conversation. Every name and
// text is invented.
import { createRequire } from "node:module";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DRAFT_DISCARD_EMOJI,
  initialState,
  type Bot,
  type ClawtrateBridge,
  type ClawtrateState,
  type HostInfo,
  type Task,
  type Transcript,
} from "@clawtrate/core";
import { liveFlags } from "../src/live-flags.ts";
import { applyEvents, fromSnapshot } from "../../engine-client/src/fold/record.ts";
import { loadingTranscript, transcriptOf } from "../../engine-client/src/fold/transcript.ts";

type Node = { type: unknown; props: Record<string, unknown> };
type Instance = Node & { findAll(test: (node: Node) => boolean): Instance[] };
type Renderer = { root: Instance; update(element: unknown): void; unmount(): void };
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown, options: { createNodeMock(node: Node): unknown }): Renderer;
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
const compare = await import("../src/work/compare.ts");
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

const command = vi.fn(async () => {});

function view(transcript: Transcript, online = true, chat = task) {
  const state = {
    ...initialState,
    connection: {
      ...initialState.connection,
      status: online ? "connected" : "reconnecting",
      engine: true,
      canOperate: true,
    },
    discovery: { status: "ready", error: null, detail: null, partial: false, tasksRead: null },
    bots: [otto],
    tasksByBot: { otto: [chat] },
    transcripts: { [task.key]: transcript },
  } as ClawtrateState;
  const bridge = {
    info,
    getState: () => state,
    subscribe: () => () => {},
    send: command,
    invoke: command,
  } as unknown as ClawtrateBridge;
  return createElement(BridgeProvider, {
    bridge,
    children: createElement(Conversation, {
      task: chat,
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
      online,
      current: liveFlags(state, "none", chat.key).current,
      machine: "engine-a",
    }),
  });
}

const focused = vi.fn();
const createNodeMock = ({ props }: Node) => {
  const label = props["aria-label"];
  return label === "Draft comparison" || label === "Compare drafts"
    ? { focus: () => focused(label) }
    : null;
};
let tree: Renderer | undefined;
const show = (...args: Parameters<typeof view>) =>
  act(() => {
    if (tree === undefined) tree = create(view(...args), { createNodeMock });
    else tree.update(view(...args));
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
  vi.restoreAllMocks();
  focused.mockClear();
  command.mockClear();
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

it("#7894: the team card shows a stop request until that run ends and shows Finished even on reopening", async () => {
  const teamChat = { teamId: "team", route: "open" as const, botIds: ["otto"], atWork: false };
  const card = async (ended: boolean, runId = "a") => {
    const chat = turn(ended);
    chat.items.push({
      id: "stop",
      role: "system",
      timestamp: T0 + 500,
      blocks: [],
      model: null,
      teamStopped: [{ botId: "otto", taskKey: task.key, runId, was: "waiting" }],
    });
    await show(chat, true, { ...task, teamChat });
    return tree!.root
      .findAll((node) => node.props["data-testid"] === "team-stopped")[0]!
      .findAll((node) => node.type === "small")[0]!.props.children;
  };
  expect(await card(false)).toBe("Asked to stop");
  expect(await card(true)).toBe("Finished");
  await act(() => tree!.unmount());
  tree = undefined;
  expect(await card(true)).toBe("Finished");
  expect(await card(true, "earlier")).toBe("Asked to stop");
});

describe("comparing drafts", () => {
  const reply = (id: string, who: string, body = "Yes.") => ({
    id,
    messageId: id,
    role: "assistant" as const,
    timestamp: T0 + 1000,
    model: null,
    blocks: [
      {
        kind: "text" as const,
        messageId: id,
        text: `Draft reply\nIn reply to ${who}\n${body}\nEnd draft`,
      },
    ],
  });
  const one = reply("one", "Sam (@sam)");
  const two = reply("two", "Sam @sam");
  const three = reply("three", "Lee");
  const drafts = { ...turn(true), items: [one, two], runs: [] };
  const discarded = { one: [{ emoji: DRAFT_DISCARD_EMOJI, mine: true, count: 1 }] };
  const buttons = () =>
    tree!.root.findAll(
      (node) => node.type === "button" && node.props["aria-label"] === "Compare drafts",
    );
  const click = (button: Instance) => act(() => (button.props.onClick as () => void)());
  const open = async () => {
    expect(buttons()).toHaveLength(1);
    await click(buttons()[0]!);
  };
  const close = () =>
    click(
      tree!.root.findAll((node) => node.type === "button" && node.props.children === "Close")[0]!,
    );
  const region = () =>
    tree!.root.findAll((node) => node.props["aria-label"] === "Draft comparison")[0];

  it("#6511: reports different line endings without highlighting an invisible word", async () => {
    await show({
      ...drafts,
      items: [reply("one", "Sam", "One\r\nTwo"), reply("two", "Sam", "One\nTwo")],
    });
    await open();
    expect(
      drawn((p) => p.role === "status" && p.children === "Only the line endings differ."),
    ).toBe(1);
  });

  it.each([
    ["One\r\nTwo", "One\nThree", 1],
    ["One\r\nTwo", "One\r\nTwo\r\nThree", 0],
    ["A\r\nB\nC", "X\r\nA\r\nB\nC", 0],
    ["One\r\nTwo", "New\nWords", 1],
  ] as const)(
    "#6511: checks line endings on matching lines of %j and %j",
    async (before, body, notices) => {
      await show({
        ...drafts,
        items: [reply("one", "Sam", before), reply("two", "Sam", body)],
      });
      await open();
      expect(drawn((p) => p["data-testid"] === "compare-lines")).toBe(1);
      expect(drawn((p) => p.children === "Line endings also differ.")).toBe(notices);
    },
  );

  it("#6511: distinguishes a name with a handle from the same words in a name", async () => {
    await show(drafts);
    await open();
    expect(drawn((p) => p["data-testid"] === "compare-lines")).toBe(1);
  });

  it("#6511: compares both answers of one completed run and attaches its files once", async () => {
    const chat = turn(true);
    const run = chat.runs[0]!;
    await show({
      ...chat,
      items: [chat.items[0]!, { ...one, runId: run.id }, { ...two, runId: run.id }],
      runs: [{ ...run, filesRead: [{ name: "Notes", addedAt: T0 }] }],
    });
    expect(drawn((p) => p["data-testid"] === "draft-card")).toBe(2);
    expect(drawn((p) => p["data-testid"] === "answer-files")).toBe(1);
    await open();
    expect(region()).toBeDefined();
  });

  it("#6511: forgets the comparison while the chat is out of sync", async () => {
    await show(drafts);
    await open();
    expect(region()).toBeDefined();
    await show(drafts, false);
    expect(region()).toBeUndefined();
    expect(buttons()).toHaveLength(0);
    await show({ ...drafts, behind: true });
    expect(buttons()).toHaveLength(0);
    await show({ ...drafts, reactions: discarded });
    expect(buttons()).toHaveLength(0);
    await show(drafts);
    expect(buttons()).toHaveLength(1);
    expect(region()).toBeUndefined();
    await open();
    await show({ ...drafts, items: [one, two, three], reactions: discarded });
    expect(buttons()).toHaveLength(1);
    expect(region()).toBeUndefined();
  });

  it("#6511: compares the team lead's drafts without counting a team status row", async () => {
    await show({ ...drafts, items: [one, two, { ...three, teamStopped: [] }] }, true, {
      ...task,
      teamChat: { teamId: "team", route: "open", botIds: ["otto"], atWork: false },
    });
    expect(drawn((p) => p["data-testid"] === "team-stopped")).toBe(1);
    expect(drawn((p) => p["data-testid"] === "draft-card")).toBe(2);
    await open();
    expect(region()).toBeDefined();
  });

  it("#6511: keeps the selected comparison mounted when another draft arrives", async () => {
    const diff = vi.spyOn(compare, "compareTexts");
    await show(drafts);
    expect(drawn((p) => p["data-testid"] === "draft-copy" && p["data-variant"] === "primary")).toBe(
      2,
    );
    expect(diff).not.toHaveBeenCalled();
    await open();
    const selected = region();
    expect(selected).toBeDefined();
    const live = turn(false);
    for (const text of ["Writing", "Writing more"]) {
      await show({ ...live, items: [one, two, ...live.items], runs: [{ ...live.runs[0]!, text }] });
    }
    await show({ ...drafts, items: [one, two, three] });
    expect(buttons()).toHaveLength(1);
    expect(region()).toBe(selected);
    expect(diff).toHaveBeenCalledTimes(1);
    expect(focused.mock.calls).toEqual([["Draft comparison"]]);
    await close();
    expect(focused).toHaveBeenLastCalledWith("Compare drafts");
  });

  it("#6511: copies either compared body after a third draft arrives without sending", async () => {
    const writeText = vi.fn(async () => {});
    vi.stubGlobal("isSecureContext", true);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    vi.stubGlobal("requestAnimationFrame", (run: () => void) => run());
    const first = reply("one", "Sam", "> Original question\n\nYes.  \n  At noon.");
    const second = reply("two", "Sam", "At two, please.");
    await show({ ...drafts, items: [first, second] });
    await open();
    await show({ ...drafts, items: [first, second, three] });
    const dialog = tree!.root.findAll((node) => node.type === "dialog")[0]!;
    const copies = dialog.findAll((node) => node.type === "button" && !!node.props["aria-label"]);
    expect(copies.map((button) => button.props["aria-label"])).toEqual([
      "Copy draft 1",
      "Copy draft 2",
    ]);
    const status = () => dialog.findAll((node) => node.props.role === "status")[0]!.props.children;
    await click(copies[0]!);
    expect(status()).toBe("Copied draft 1");
    await click(copies[1]!);
    expect(status()).toBe("Copied draft 2");
    expect(writeText.mock.calls).toEqual([["Yes.  \n  At noon."], ["At two, please."]]);
    const clipboard = await import("../src/clipboard.ts");
    vi.spyOn(clipboard, "copyText").mockResolvedValueOnce("manual");
    await click(copies[0]!);
    expect(status()).toBe("Couldn't copy.");
    await close();
    const cards = tree!.root.findAll((node) => node.props["data-testid"] === "draft-copy");
    expect(cards).toHaveLength(3);
    for (const card of cards) await click(card);
    expect(writeText.mock.calls.slice(2)).toEqual([
      ["Yes.  \n  At noon."],
      ["At two, please."],
      ["Yes."],
    ]);
    expect(command).not.toHaveBeenCalled();
  });
});

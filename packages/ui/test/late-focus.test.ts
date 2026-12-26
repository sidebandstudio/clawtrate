// A focus move after a press never takes the keyboard from where a key or a link put it straight
// after (#531): the always-allow form of a card, a thread closing in the chat, and Settings' Back to
// its list where a section stands alone. Each frame asked for waits until the test lets it go; a
// drawn control takes the keyboard as the page would. Every name and text is invented.
import { createRequire } from "node:module";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  admitApproval,
  initialAccountsState,
  initialState,
  parseExecApproval,
  type Bot,
  type ClawtrateBridge,
  type ClawtrateState,
  type HostInfo,
  type Task,
} from "@clawtrate/core";
import { applyEvents, fromSnapshot } from "../../engine-client/src/fold/record.ts";
import { transcriptOf } from "../../engine-client/src/fold/transcript.ts";

type Drawn = { type: string; props: Record<string, unknown> };
type Instance = Drawn & { findAll(test: (node: Instance) => boolean): Instance[] };
type Renderer = { root: Instance; unmount(): void };
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown, options: { createNodeMock(drawn: Drawn): unknown }): Renderer;
  act(work: () => Promise<void> | void): Promise<void>;
};

vi.mock("react-dom", async (actual) => ({
  ...(await actual<object>()),
  createPortal: (children: unknown) => children,
  flushSync: (work: () => void) => work(),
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

/** Frames asked for, let go only by the test. */
let frames: (() => void)[] = [];
const nextFrames = () => {
  while (frames.length) frames.splice(0).forEach((run) => run());
};
/** A one-pane window, as Settings asks of the page. */
let narrow = false;
const media = () => ({ matches: narrow, addEventListener() {}, removeEventListener() {} });
vi.stubGlobal("requestAnimationFrame", (run: () => void) => frames.push(run));
vi.stubGlobal("cancelAnimationFrame", () => {});
vi.stubGlobal("matchMedia", media);
vi.stubGlobal("window", {
  addEventListener() {},
  removeEventListener() {},
  matchMedia: media,
  setTimeout,
  clearTimeout,
  requestAnimationFrame: (run: () => void) => frames.push(run),
  cancelAnimationFrame() {},
  localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
});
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
  querySelector: () => null,
  querySelectorAll: () => [],
  contains: () => false,
  getClientRects: () => [],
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
const { ApprovalCardView } = await import("../src/cards/ApprovalCard.tsx");
const { CardEnvContext } = await import("../src/cards/context.tsx");
const { Conversation } = await import("../src/Conversation.tsx");
const { Settings } = await import("../src/Settings.tsx");

/** A control on the page: focusing it gives it the keyboard. */
type Control = Drawn & { isConnected: true; focus(): void; closest(): null };
const control = (drawn: Drawn): Control => ({
  ...element(),
  ...drawn,
  isConnected: true,
  closest: () => null,
  focus() {
    page.activeElement = this;
  },
});
/** Where a key pressed straight after the press put the keyboard. */
const elsewhere = control({ type: "button", props: { "aria-label": "Elsewhere" } });
const words = (node: unknown): string =>
  typeof node === "string"
    ? node
    : Array.isArray(node)
      ? node.map(words).join("")
      : words((node as { props?: { children?: unknown } } | null)?.props?.children ?? "");
const said = (focused: unknown) => (focused as Control | null)?.props;

/** A control for what takes focus; the chat's wrap, where a thread is drawn; nothing else. */
const drawnOf = (drawn: Drawn) =>
  ["button", "textarea"].includes(drawn.type)
    ? control(drawn)
    : drawn.props.className === "transcript-wrap"
      ? element()
      : null;

let tree: Renderer | undefined;
const show = (shown: unknown, mock: (drawn: Drawn) => unknown = drawnOf) =>
  act(() => {
    tree = create(shown, { createNodeMock: mock });
  });
const button = (name: string) =>
  tree!.root.findAll(
    (node) =>
      node.type === "button" &&
      [words(node), node.props["aria-label"], node.props.title].includes(name),
  )[0]!;
const press = (name: string, event: object = {}) =>
  act(() => (button(name).props.onClick as (event: object) => void)(event));

beforeEach(() => {
  frames = [];
  narrow = false;
  page.activeElement = page.body;
});
afterEach(async () => {
  if (tree) await act(() => tree!.unmount());
  tree = undefined;
});

const info: HostInfo = { kind: "desktop", version: "0.1.0" };
const otto = { id: "otto", name: "Otto", role: "", status: "working" } as unknown as Bot;

describe("#531: an approval's Always allow form", () => {
  const card = admitApproval(
    parseExecApproval({
      id: "apr_1",
      request: {
        command: "mv /srv/cache /srv/old-cache",
        commandArgv: ["mv", "/srv/cache", "/srv/old-cache"],
        cwd: "/srv",
        host: "node",
        nodeId: "media-box",
        agentId: "otto",
        sessionKey: "t-otto",
        runId: "run_1",
        toolCallId: "call_1",
        allowedDecisions: ["allow-once", "allow-always", "deny"],
      },
      createdAtMs: Date.now() - 60_000,
      expiresAtMs: Date.now() + 60 * 60_000,
    })!,
  );
  const env = {
    taskKey: "t-otto",
    bot: otto,
    bots: [otto],
    transcript: null,
    connection: { ...initialState.connection, status: "connected", canApprove: true },
    connected: true,
    invoke: async () => {},
    send: async () => {},
    runOf: () => undefined,
    transcripts: {},
    openTask: null,
  };

  it("#531: opened or closed by a press, gives the keyboard on as it is drawn, and a key pressed straight after keeps it", async () => {
    await show(
      createElement(
        CardEnvContext.Provider,
        { value: env as never },
        createElement(ApprovalCardView, { card, domId: "card" }),
      ),
    );
    await press("Always allow…");
    expect(words(page.activeElement)).toBe("Allow and save");
    elsewhere.focus();
    nextFrames();
    expect(page.activeElement).toBe(elsewhere);

    await press("Back");
    expect(said(page.activeElement)?.["data-decision"]).toBe("allow-always");
    elsewhere.focus();
    nextFrames();
    expect(page.activeElement).toBe(elsewhere);
  });
});

describe("#531: a thread in the chat", () => {
  const task = {
    key: "t-otto",
    id: "t-otto",
    botId: "otto",
    title: "Notes",
    kind: "direct",
    status: "idle",
  } as unknown as Task;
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
  const events = [
    event(1, "message.sent", {
      messageId: "m",
      role: "person",
      text: "Is the disk full?",
      ordinal: 1,
      startsTurn: "a",
    }),
    event(2, "turn.began", { turnId: "a", subscriptionId: "codex" }),
    event(3, "bot.message", {
      turnId: "a",
      messageId: "b",
      ordinal: 2,
      text: "Not yet.",
      status: "whole",
    }),
    event(4, "turn.ended", { turnId: "a", status: "done" }),
  ];
  const transcript = transcriptOf(task.key, applyEvents(empty, events as never), 1005);
  const connection = {
    ...initialState.connection,
    status: "connected",
    engine: true,
    canOperate: true,
    canApprove: true,
    canAnswer: true,
  } as ClawtrateState["connection"];
  const state = {
    ...initialState,
    connection,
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

  it("#531: closed, gives the keyboard back to what opened it at once, and a key pressed straight after keeps it", async () => {
    await show(
      createElement(BridgeProvider, {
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
          connection,
          online: true,
          current: true,
          machine: "engine-a",
        }),
      }),
    );
    const reply = control({ type: "button", props: { "aria-label": "Reply in a thread" } });
    await press("Reply in a thread", { currentTarget: reply });
    expect(said(page.activeElement)?.["data-testid"]).toBe("thread-input");
    await press("Close the thread");
    expect(page.activeElement).toBe(reply);
    elsewhere.focus();
    nextFrames();
    expect(page.activeElement).toBe(elsewhere);
  });
});

describe("#531: Settings' Back to its list where a section stands alone", () => {
  const connection = {
    ...initialState.connection,
    status: "connected",
    canOperate: true,
    canManage: true,
    engine: true,
    computer: "this Mac",
  } as ClawtrateState["connection"];
  const state = { ...initialState, connection, turnLimitMinutes: 50 } as ClawtrateState;
  const bridge = {
    info,
    getState: () => state,
    subscribe: () => () => {},
    send: async () => {},
    invoke: () => new Promise(() => {}),
  } as unknown as ClawtrateBridge;
  /** The list's item of the section that was open. */
  const item = control({ type: "a", props: { className: "b-nav-item" } });
  const mock = (drawn: Drawn) =>
    drawn.type === "nav"
      ? {
          ...element(),
          querySelector: (selector: string) => (/b-nav-item/.test(selector) ? item : null),
        }
      : null;
  const open = async () => {
    narrow = true;
    await show(
      createElement(BridgeProvider, {
        bridge,
        children: createElement(Settings, {
          connection,
          info,
          accounts: { ...initialAccountsState, status: "ready" },
          bots: [],
          waitingMessages: "",
          initialSection: "general",
          updateReading: {
            snapshot: null,
            localChoice: null,
            working: false,
            message: null,
            pending: null,
          } as never,
          onClose: () => {},
        }),
      }),
      mock,
    );
    nextFrames();
  };

  it("#531: gives the list the keyboard a frame on, as its button went with it", async () => {
    await open();
    await press("Back to settings");
    nextFrames();
    expect(page.activeElement).toBe(item);
  });

  it("#531: leaves the keyboard where a key pressed straight after moved it", async () => {
    await open();
    await press("Back to settings");
    elsewhere.focus();
    nextFrames();
    expect(page.activeElement).toBe(elsewhere);
  });
});

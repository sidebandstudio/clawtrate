// A chat reopened where it was being read asks for the messages before what it shows, and goes back
// to that line once they are read. A notification chosen meanwhile shows its reply, and keeps it in
// view when they come (#6600). Through the real window; the chat's scroller is a stand-in whose
// messages are all one height. The same in a browser is in visual/reading-kept.visual.spec.ts.
import {
  emptyActivity,
  initialState,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
  type NoticeTarget,
  type TranscriptItem,
} from "@clawtrate/core";
import { createElement } from "react";
import { afterEach, beforeAll, expect, it, onTestFinished, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { draftScopeOf } from "../src/legacy-drafts.ts";
import { chatOn, keepLastRead } from "../src/return-place.ts";
import { Shell } from "../src/Shell.tsx";
import { act, create, setUpRailWorld, storage, waitUntil } from "./rail-harness.ts";

vi.mock("react-dom", async (actual) => ({
  ...(await actual<object>()),
  createPortal: (children: unknown) => children,
}));
setUpRailWorld();

const ROW = 100;
const VIEW = 400;
/** What the page has of an element here: where it is, and nothing in or around it. */
class Part extends EventTarget {
  parentElement = null;
  firstElementChild = null;
  lastElementChild = null;
  isConnected = true;
  closest(_: string): unknown {
    return null;
  }
  querySelector(_: string): unknown {
    return null;
  }
  querySelectorAll() {
    return [];
  }
  getBoundingClientRect() {
    return { top: 0, bottom: VIEW, height: VIEW, width: 600 };
  }
}
class Chat extends Part {
  ids: string[] = [];
  clientHeight = VIEW;
  #top = 0;
  get scrollHeight() {
    return Math.max(VIEW, this.ids.length * ROW);
  }
  get scrollTop() {
    return this.#top;
  }
  set scrollTop(top: number) {
    this.#top = Math.min(Math.max(top, 0), this.scrollHeight - VIEW);
  }
  override querySelector(selector: string) {
    const at = this.ids.findIndex((id) => selector === `[data-item="${id}"]`);
    if (at < 0) return null;
    const top = at * ROW - this.scrollTop;
    return Object.assign(new Part(), {
      getBoundingClientRect: () => ({ top, bottom: top + ROW, height: ROW, width: 600 }),
    });
  }
  /** The messages wholly in view, from the top. */
  shown() {
    return this.ids.filter(
      (_, at) => at * ROW >= this.scrollTop && (at + 1) * ROW <= this.scrollTop + VIEW,
    );
  }
}

beforeAll(() => {
  const element = () => ({ style: {}, dataset: {}, append: () => {}, remove: () => {} });
  Object.assign(globalThis.document, { createElement: element, querySelectorAll: () => [] });
  Object.assign(globalThis.window, { dispatchEvent: () => true });
  vi.stubGlobal("Element", Part);
  vi.stubGlobal("HTMLElement", Part);
  vi.stubGlobal("CSS", { escape: (text: string) => text });
  vi.stubGlobal("cancelAnimationFrame", () => {});
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
});

const ON = "engine-1";
const KEY = "otto-main";
const READ = { gatewayId: ON, target: 1, connectedAt: 9 };
const said = (id: string): TranscriptItem => ({
  ...{ id, messageId: id, role: "assistant", timestamp: 1, model: null },
  blocks: [{ kind: "text", text: `${id} is filed.`, messageId: id }],
});
const named = (name: string) => Array.from({ length: 10 }, (_, n) => said(`${name}-${n}`));

let end = async () => {};
afterEach(() => end());

/** Otto's chat reopened on its newest messages, left before at one that is still to be read. */
async function reopened() {
  storage.set("clawtrate.selection", JSON.stringify({ bot: "otto", task: KEY }));
  let items = named("later");
  let hasMore = true;
  const chat = new Chat();
  const state = (): ClawtrateState => {
    chat.ids = items.map(({ id }) => id);
    return {
      ...initialState,
      connection: {
        ...initialState.connection,
        ...READ,
        ...{ status: "connected", gatewayUrl: "ws://engine.example/ws", serverVersion: "1.5.0" },
        ...{ canOperate: true, engine: true, computer: "this Mac" },
      },
      discovery: {
        ...initialState.discovery,
        ...{ status: "ready", partial: false, tasksRead: READ, botsRead: READ },
      },
      bots: [
        {
          ...{ id: "otto", name: "Otto", emoji: null, avatarUrl: null, theme: null, model: null },
          ...{ isDefault: false, createdAt: 5 },
        },
      ],
      tasksByBot: {
        otto: [
          {
            ...{ key: KEY, botId: "otto", sessionId: KEY, title: "Main", preview: null },
            ...{ updatedAt: 1, status: "idle", unread: false, isMain: true },
          },
        ],
      },
      transcripts: {
        [KEY]: {
          ...emptyActivity,
          ...{ linkedRuns: {}, interSession: [], mcpTools: {}, sessionKey: KEY, status: "ready" },
          ...{ items, error: null, hasMore, live: null, loadedAt: 100 },
        },
      },
    };
  };
  let now = state();
  keepLastRead(chatOn(draftScopeOf(now.connection), KEY), { item: "earlier-3", offset: 0 }, "");
  const listeners = new Set<(state: ClawtrateState) => void>();
  let choose!: (target: NoticeTarget) => void;
  let arrived!: () => void;
  const page = new Promise<void>((done) => (arrived = done));
  let asked = 0;
  let settings: string | null = null;
  const reads: BridgeCommand[] = [];
  const chatOnScreen = vi.fn();
  const showing = vi.fn();
  const bridge = {
    chatOnScreen,
    send: async (command: BridgeCommand) => {
      if (command.type === "markTask" && !command.unread) reads.push(command);
      if (command.type !== "loadEarlier") return;
      asked += 1;
      await page;
    },
    invoke: () => new Promise(() => {}),
    getState: () => now,
    subscribe: (listener: (state: ClawtrateState) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    info: { kind: "desktop", readOnly: false },
    notifications: {
      get: () => new Promise(() => {}),
      subscribe: () => () => {},
      showing,
      onOpen: (listener: typeof choose) => {
        choose = listener;
        return () => {};
      },
    },
  } as unknown as ClawtrateBridge;
  let badge = -1;
  const onUnreadCount = (count: number) => {
    badge = count;
  };
  const draw = () =>
    createElement(BridgeProvider, {
      bridge,
      children: createElement(Shell, {
        ...{ state: now, onUnreadCount, info: { readOnly: false }, theme: "dark", bubbles: "on" },
        ...{ onTheme: () => {}, onBubbles: () => {}, onOpenSettings: () => {} },
        settings,
      } as never),
    });
  let tree!: ReturnType<typeof create>;
  await act(async () => {
    tree = create(draw(), {
      createNodeMock: ({ type, props }: { type: unknown; props: Record<string, unknown> }) =>
        type === "span" && props.hidden === true ? { closest: () => chat } : null,
    });
  });
  end = () => act(async () => tree.unmount());
  const changed = (next = state()) => {
    now = next;
    for (const listener of listeners) listener(now);
    tree.update(draw());
  };
  await waitUntil(() => asked === 1, "the earlier page to be asked for");
  return {
    chatOnScreen,
    showing,
    reads,
    settings: (open: boolean) =>
      act(async () => {
        settings = open ? "Settings" : null;
        changed(now);
      }),
    chat,
    state: now,
    badge: () => badge,
    show: (next: ClawtrateState) => act(async () => changed(next)),
    replies: (id: string) =>
      act(async () => {
        items = [...items, said(id)];
        changed();
      }),
    chooses: () =>
      act(async () =>
        choose({ gatewayId: ON, botId: "otto", taskKey: KEY, sessionId: KEY, card: null }),
      ),
    earlierPage: () =>
      act(async () => {
        items = [...named("earlier"), ...items];
        hasMore = false;
        changed();
        arrived();
      }),
  };
}

it.each(["reply", "question"] as const)(
  "#7243: a %s behind Settings counts on the Dock until the chat is visible again",
  async (news) => {
    const { settings, reads, state, show, badge, chatOnScreen, showing } = await reopened();
    expect(chatOnScreen).toHaveBeenLastCalledWith(KEY);
    await settings(true);
    reads.length = 0;
    const row = {
      ...state.tasksByBot.otto![0]!,
      ...{ updatedAt: 2, readThrough: 2, unread: news === "reply" },
      ...(news === "question" && { status: "waiting" as const, waitingFor: "question" as const }),
    };
    await show({ ...state, tasksByBot: { otto: [row] } });
    expect(chatOnScreen).toHaveBeenLastCalledWith(null);
    expect(showing).toHaveBeenLastCalledWith(null, null);
    expect(reads).toEqual([]);
    expect(badge()).toBe(1);
    // Closing and bringing the Mac window back still leaves Settings over the chat.
    try {
      Object.assign(document, { visibilityState: "hidden" });
      await show({ ...state, tasksByBot: { otto: [row] } });
      expect(badge()).toBe(1);
    } finally {
      Object.assign(document, { visibilityState: "visible" });
    }
    await show({ ...state, tasksByBot: { otto: [row] } });
    expect(reads).toEqual([]);
    expect(badge()).toBe(1);
    await settings(false);
    expect(chatOnScreen).toHaveBeenLastCalledWith(KEY);
    expect(showing).toHaveBeenLastCalledWith("otto", KEY);
    expect(reads).toEqual([expect.objectContaining({ key: KEY, readThrough: 2 })]);
    expect(badge()).toBe(0);
  },
);

it("#7243: a chat visible beside another app reads a reply without keyboard focus", async () => {
  Object.assign(document, { hasFocus: () => false });
  onTestFinished(() => {
    Reflect.deleteProperty(document, "hasFocus");
  });
  const { reads, state, show, badge, chatOnScreen, showing } = await reopened();
  reads.length = 0;
  const row = { ...state.tasksByBot.otto![0]!, updatedAt: 2, readThrough: 2, unread: true };
  await show({ ...state, tasksByBot: { otto: [row] } });
  expect(chatOnScreen).toHaveBeenLastCalledWith(KEY);
  expect(showing).toHaveBeenLastCalledWith("otto", KEY);
  expect(reads).toEqual([expect.objectContaining({ key: KEY, readThrough: 2 })]);
  expect(badge()).toBe(0);
});

it("#7243: closing Settings over a chat with nothing new reads nothing again", async () => {
  const { settings, reads, state, show, chatOnScreen } = await reopened();
  reads.length = 0;
  await settings(true);
  expect(chatOnScreen).toHaveBeenLastCalledWith(null);
  await settings(false);
  expect(chatOnScreen).toHaveBeenLastCalledWith(KEY);
  expect(reads).toEqual([]);
  // The same visit goes on: the next reply is read once.
  const row = { ...state.tasksByBot.otto![0]!, updatedAt: 2, readThrough: 2, unread: true };
  await show({ ...state, tasksByBot: { otto: [row] } });
  expect(reads).toEqual([expect.objectContaining({ key: KEY, readThrough: 2 })]);
});

it.each(["dialog", "hidden window"] as const)(
  "#7243: a reply out of sight in a %s stays unread until the chat returns",
  async (cover) => {
    const { reads, state, show, badge, chatOnScreen } = await reopened();
    const row = { ...state.tasksByBot.otto![0]!, updatedAt: 2, readThrough: 2, unread: true };
    const reply = { ...state, tasksByBot: { otto: [row] } };
    reads.length = 0;
    const covered = vi.spyOn(document.documentElement, "hasAttribute");
    try {
      if (cover === "dialog") covered.mockImplementation((name) => name === "data-chat-covered");
      else Object.assign(document, { visibilityState: "hidden" });
      await show(reply);
      expect(chatOnScreen).toHaveBeenLastCalledWith(null);
      expect(reads).toEqual([]);
      expect(badge()).toBe(1);
    } finally {
      covered.mockRestore();
      Object.assign(document, { visibilityState: "visible" });
    }
    await show({ ...reply });
    expect(chatOnScreen).toHaveBeenLastCalledWith(KEY);
    expect(reads).toEqual([expect.objectContaining({ key: KEY, readThrough: 2 })]);
    expect(badge()).toBe(0);
  },
);

it("#7243: a reply read on another device leaves the Dock while the window is still hidden", async () => {
  const { state, show, badge } = await reopened();
  const at = (updatedAt: number, unread: boolean) =>
    show({
      ...state,
      tasksByBot: { otto: [{ ...state.tasksByBot.otto![0]!, updatedAt, unread }] },
    });
  Object.assign(document, { visibilityState: "hidden" });
  onTestFinished(() => void Object.assign(document, { visibilityState: "visible" }));
  await at(1, false);
  await at(2, true);
  expect(badge()).toBe(1);
  await at(2, false);
  expect(badge()).toBe(0);
  // The next one counts again, also where the engine keeps following the chat as read.
  await at(3, false);
  expect(badge()).toBe(1);
});

it("#6600: a reply's notification chosen in its open chat keeps the reply in view when the earlier messages come", async () => {
  const { chat, replies, chooses, earlierPage } = await reopened();
  await replies("reply");
  await chooses();
  expect(chat.shown()).toContain("reply");
  await earlierPage();
  expect(chat.shown()).toContain("reply");
  // The chat still follows what its bot says next.
  await replies("another");
  expect(chat.shown()).toContain("another");
});

it("#6600: with no notification chosen, the earlier messages bring back the line the chat was left at", async () => {
  const { chat, replies, earlierPage } = await reopened();
  await replies("reply");
  expect(chat.shown()).toContain("reply");
  await earlierPage();
  expect(chat.shown()[0]).toBe("earlier-3");
});

it("#7119: the Dock keeps another computer's unread reply even when its chat key is open here", async () => {
  const { state, badge, show } = await reopened();
  expect(badge()).toBe(0);
  const main = state.tasksByBot.otto![0]!;
  const reply = { ...main, unread: true };
  const other = { ...reply, key: "another", sessionId: "another", isMain: false };
  const here = {
    id: "here",
    name: "This Mac",
    current: true,
    connected: true,
    tasksRead: true as const,
    bots: state.bots,
    tasksByBot: { otto: [main, other] },
  };
  const away = {
    ...here,
    id: "studio",
    name: "Studio",
    current: false,
    tasksByBot: { otto: [reply, other] },
  };
  const windowOn = (front: "here" | "studio", connected: boolean) => ({
    ...state,
    botHomeId: front,
    tasksByBot: front === "studio" ? away.tasksByBot : here.tasksByBot,
    botHomes: [
      { ...here, current: front === "here" },
      { ...away, current: front === "studio", connected },
    ],
  });
  // One other chat here, plus both chats there. Both bots and both pairs of chats share ids.
  await show(windowOn("here", true));
  expect(badge()).toBe(3);
  await show(windowOn("here", false));
  expect(badge()).toBe(1);
  // Opening Studio reads its main chat. Each computer still has one other unread chat.
  await show(windowOn("studio", true));
  expect(badge()).toBe(2);
  await show(windowOn("studio", false));
  expect(badge()).toBe(1);
});

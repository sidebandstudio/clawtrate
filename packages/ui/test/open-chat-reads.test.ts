import {
  emptyActivity,
  initialState,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
  type Task,
  type Transcript,
} from "@clawtrate/core";
import { createElement } from "react";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { Conversation } from "../src/Conversation.tsx";
import { SearchPalette } from "../src/search/SearchPalette.tsx";
import { Shell } from "../src/Shell.tsx";
import { act, create, setUpRailWorld, storage, waitUntil } from "./rail-harness.ts";

vi.mock("react-dom", async (actual) => ({
  ...(await actual<object>()),
  createPortal: (children: unknown) => children,
}));
setUpRailWorld();

beforeAll(() => {
  const element = () => ({ style: {}, dataset: {}, append: () => {}, remove: () => {} });
  Object.assign(globalThis.document, { createElement: element, querySelectorAll: () => [] });
  Object.assign(globalThis.window, { dispatchEvent: () => true });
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
const READ = { gatewayId: ON, target: 1, connectedAt: 9 };
const FIRST = "otto-first";
const SECOND = "otto-second";

let end = async () => {};
afterEach(() => end());

async function mountShell(opts: {
  firstTask: Partial<Task>;
  firstTranscript?: Partial<Transcript>;
  openSessionHandler?: (command: Extract<BridgeCommand, { type: "openSession" }>) => Promise<void>;
}) {
  storage.clear();
  storage.set("clawtrate.bot", "otto");
  storage.set("clawtrate.tasks", JSON.stringify({ otto: SECOND }));
  let choose!: (target: {
    gatewayId: string | null;
    botId: string;
    taskKey: string;
    sessionId: string;
    card: null;
  }) => void;
  const listeners = new Set<(state: ClawtrateState) => void>();
  const reopenListeners = new Set<(key: string, error: string | null) => void>();
  const openSessions: Extract<BridgeCommand, { type: "openSession" }>[] = [];
  const markTasks: Extract<BridgeCommand, { type: "markTask" }>[] = [];

  let firstTask: Task = {
    key: FIRST,
    botId: "otto",
    sessionId: FIRST,
    title: "First chat",
    preview: null,
    updatedAt: 100,
    status: "done",
    unread: true,
    ...opts.firstTask,
  };
  const secondTask: Task = {
    key: SECOND,
    botId: "otto",
    sessionId: SECOND,
    title: "Second chat",
    preview: null,
    updatedAt: 50,
    status: "done",
    unread: false,
    isMain: true,
  };
  let firstTranscript: Transcript | undefined = opts.firstTranscript
    ? {
        ...emptyActivity,
        linkedRuns: {},
        interSession: [],
        mcpTools: {},
        sessionKey: FIRST,
        status: "loading",
        items: [],
        error: null,
        hasMore: false,
        live: null,
        loadedAt: 100,
        ...opts.firstTranscript,
      }
    : undefined;
  let connectionStatus: ClawtrateState["connection"]["status"] = "connected";
  let hello = 1;

  const buildState = (): ClawtrateState => ({
    ...initialState,
    connection: {
      ...initialState.connection,
      ...READ,
      status: connectionStatus,
      hello,
      gatewayUrl: "ws://engine.example/ws",
      serverVersion: "1.5.0",
      canOperate: true,
      engine: true,
      computer: "this Mac",
    },
    discovery: {
      ...initialState.discovery,
      status: "ready",
      partial: false,
      tasksRead: READ,
      botsRead: READ,
    },
    bots: [
      {
        id: "otto",
        name: "Otto",
        emoji: null,
        avatarUrl: null,
        theme: null,
        model: null,
        isDefault: false,
        createdAt: 5,
      },
    ],
    tasksByBot: { otto: [firstTask, secondTask] },
    transcripts: {
      ...(firstTranscript ? { [FIRST]: firstTranscript } : {}),
      [SECOND]: {
        ...emptyActivity,
        linkedRuns: {},
        interSession: [],
        mcpTools: {},
        sessionKey: SECOND,
        status: "ready",
        items: [],
        error: null,
        hasMore: false,
        live: null,
        loadedAt: 100,
      },
    },
  });

  let now = buildState();
  const bridge = {
    send: async (command: BridgeCommand) => {
      if (command.type === "openSession") {
        openSessions.push(command);
        if (opts.openSessionHandler) return opts.openSessionHandler(command);
        return;
      }
      if (command.type === "markTask") markTasks.push(command);
    },
    invoke: () => new Promise(() => {}),
    getState: () => now,
    subscribe: (listener: (state: ClawtrateState) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    onReopen: (listener: (key: string, error: string | null) => void) => {
      reopenListeners.add(listener);
      return () => reopenListeners.delete(listener);
    },
    info: { kind: "desktop", readOnly: false },
    notifications: {
      get: () => new Promise(() => {}),
      subscribe: () => () => {},
      showing: () => {},
      onOpen: (listener: typeof choose) => {
        choose = listener;
        return () => {};
      },
    },
  } as unknown as ClawtrateBridge;

  const draw = () =>
    createElement(BridgeProvider, {
      bridge,
      children: createElement(Shell, {
        ...{ state: now, info: { readOnly: false }, theme: "dark", bubbles: "on" },
        ...{ onTheme: () => {}, onBubbles: () => {}, onOpenSettings: () => {} },
      } as never),
    });

  const transcriptNode = {
    scrollTop: 0,
    scrollHeight: 100,
    clientHeight: 100,
    querySelectorAll: () => [],
    focus: () => {},
    getBoundingClientRect: () => ({ top: 0, bottom: 100 }),
  };
  let tree!: ReturnType<typeof create>;
  await act(async () => {
    tree = create(draw(), {
      createNodeMock: (el: { props?: { className?: unknown } }) =>
        el.props?.className === "main-pane"
          ? {
              clientWidth: 1000,
              getBoundingClientRect: () => ({
                width: 1000,
                height: 900,
                top: 0,
                bottom: 900,
                left: 0,
                right: 1000,
              }),
              querySelector: (selector: string) =>
                selector === ".transcript" ? transcriptNode : null,
              querySelectorAll: () => [],
            }
          : null,
    });
  });
  end = () => act(async () => tree.unmount());

  const pushState = (update: {
    firstTask?: Partial<Task>;
    firstTranscript?: Partial<Transcript>;
    status?: ClawtrateState["connection"]["status"];
    hello?: number;
  }) =>
    act(async () => {
      if (update.firstTask) firstTask = { ...firstTask, ...update.firstTask };
      if (update.firstTranscript) {
        firstTranscript = {
          ...(firstTranscript ?? {
            ...emptyActivity,
            linkedRuns: {},
            interSession: [],
            mcpTools: {},
            sessionKey: FIRST,
            status: "loading",
            items: [],
            error: null,
            hasMore: false,
            live: null,
            loadedAt: 100,
          }),
          ...update.firstTranscript,
        };
      }
      if (update.status !== undefined) connectionStatus = update.status;
      if (update.hello !== undefined) hello = update.hello;
      now = buildState();
      for (const listener of listeners) listener(now);
      tree.update(draw());
    });

  const selectChat = (taskKey: string) =>
    act(async () => {
      choose({ gatewayId: ON, botId: "otto", taskKey, sessionId: taskKey, card: null });
    });

  return {
    openSessions,
    markTasks,
    pushState,
    openFirstChat: () => selectChat(FIRST),
    leaveToSecondChat: () => selectChat(SECOND),
    landOnSecondFromSearch: async () => {
      await act(async () => {
        const conversation = tree.root.findAll((node) => node.type === Conversation)[0];
        const onSearch = conversation?.props.onSearch as ((query: string) => void) | undefined;
        onSearch?.("towpath");
      });
      await act(async () => {
        const palette = tree.root.findAll((node) => node.type === SearchPalette)[0];
        const onOpen = palette?.props.onOpen as
          | ((target: unknown, term?: string) => void)
          | undefined;
        onOpen?.(
          { kind: "message", botId: "otto", key: SECOND, messageId: "m1", said: "towpath" },
          "towpath",
        );
      });
    },
    clickWayBack: () =>
      act(async () => {
        const conversation = tree.root.findAll((node) => node.type === Conversation)[0];
        const wayBack = conversation?.props.wayBack as { go: () => void } | null | undefined;
        if (!wayBack) throw new Error("Expected wayBack to be present");
        wayBack.go();
      }),
    emitReopened: (key: string, error: string | null = null) =>
      act(async () => {
        for (const listener of reopenListeners) listener(key, error);
      }),
  };
}

it("#6586: a chat marked unread while still loading stays unread after loading, replies, and leaving", async () => {
  const { markTasks, pushState, openFirstChat, leaveToSecondChat } = await mountShell({
    firstTask: { unread: true, unreadMarker: null, readThrough: 10 },
    firstTranscript: { status: "loading" },
  });
  await openFirstChat();
  expect(markTasks.filter((m) => m.key === FIRST)).toEqual([]);

  // Another device marks the chat unread while the transcript is still loading.
  await pushState({ firstTask: { unread: true, unreadMarker: 120 } });
  // Transcript finishes loading.
  await pushState({ firstTranscript: { status: "ready" } });
  // A subsequent reply while still open must still preserve the newer manual mark.
  await pushState({ firstTask: { unread: true, unreadMarker: 120, readThrough: 15 } });
  // Leaving the chat must still keep the newer mark unread.
  await leaveToSecondChat();

  expect(markTasks.filter((m) => m.key === FIRST)).toEqual([]);
});

it("#6586: a pre-existing manual unread mark clears once the chat finishes loading", async () => {
  const { markTasks, pushState, openFirstChat } = await mountShell({
    firstTask: { unread: true, unreadMarker: 90, readThrough: 10 },
    firstTranscript: { status: "loading" },
  });
  await openFirstChat();
  expect(markTasks.filter((m) => m.key === FIRST)).toEqual([]);

  await pushState({ firstTranscript: { status: "ready" } });
  await waitUntil(() => markTasks.some((m) => m.key === FIRST), "pre-existing mark cleared");

  expect(markTasks.filter((m) => m.key === FIRST)).toEqual([
    {
      type: "markTask",
      key: FIRST,
      unread: false,
      opened: true,
      unreadMarker: 90,
      readThrough: 10,
    },
  ]);
});

it("#6586: a new reply arriving while a read chat is loading is marked read once shown", async () => {
  const { markTasks, pushState, openFirstChat } = await mountShell({
    firstTask: { unread: false, unreadMarker: null, readThrough: 10 },
    firstTranscript: { status: "loading" },
  });
  await openFirstChat();
  expect(markTasks.filter((m) => m.key === FIRST)).toEqual([]);

  // A bot reply arrives while the transcript is still loading, then finishes loading.
  await pushState({ firstTask: { unread: true, unreadMarker: null, readThrough: 15 } });
  await pushState({ firstTranscript: { status: "ready" } });
  await waitUntil(() => markTasks.some((m) => m.key === FIRST), "reply while loading read");

  expect(markTasks.filter((m) => m.key === FIRST)).toEqual([
    { type: "markTask", key: FIRST, unread: false, opened: true, readThrough: 15 },
  ]);
});

it("#6586: a chat that opens after the connection comes back counts as read once shown", async () => {
  let dropped = true;
  const { markTasks, pushState, openFirstChat, emitReopened, leaveToSecondChat } = await mountShell(
    {
      firstTask: { unread: true, readThrough: 10 },
      firstTranscript: { status: "ready" },
      openSessionHandler: async ({ key }) => {
        if (dropped && key === FIRST) throw new Error("Not connected");
      },
    },
  );
  await openFirstChat();
  expect(markTasks.filter((m) => m.key === FIRST)).toEqual([]);

  // Connection drops, then reconnects and replays openSession on the bridge.
  await pushState({ status: "reconnecting" });
  dropped = false;
  await pushState({ status: "connected", hello: 2 });
  await emitReopened(FIRST);

  await waitUntil(() => markTasks.some((m) => m.key === FIRST), "open reconnect marks task read");
  expect(markTasks.filter((m) => m.key === FIRST)).toEqual([
    {
      type: "markTask",
      key: FIRST,
      unread: false,
      opened: true,
      readThrough: 10,
    },
  ]);

  await leaveToSecondChat();
});

it("#6646: Back from Search reads a reply in the held-open chat even while commands are delayed", async () => {
  let holdOpen = false;
  const {
    openSessions,
    markTasks,
    pushState,
    openFirstChat,
    landOnSecondFromSearch,
    clickWayBack,
  } = await mountShell({
    firstTask: { unread: false, readThrough: 10 },
    firstTranscript: { status: "ready" },
    openSessionHandler: async ({ key }) => {
      if (holdOpen && key === FIRST) return new Promise(() => {});
    },
  });
  await openFirstChat();
  await waitUntil(() => markTasks.some((m) => m.key === FIRST), "initial open read");

  await landOnSecondFromSearch();
  expect(openSessions).toContainEqual({
    type: "openSession",
    key: FIRST,
    preview: true,
    spare: true,
  });
  markTasks.length = 0;

  // Outgoing commands are delayed while a new reply arrives in the held-open chat.
  holdOpen = true;
  await pushState({ firstTask: { unread: true, readThrough: 20, updatedAt: 200 } });
  await clickWayBack();

  await waitUntil(() => markTasks.some((m) => m.key === FIRST), "Back reads held-open chat");
  expect(markTasks.filter((m) => m.key === FIRST)).toEqual([
    { type: "markTask", key: FIRST, unread: false, opened: true, readThrough: 20 },
  ]);
});

it("#6586: a reply that arrives while leaving the chat stays unread", async () => {
  const { markTasks, pushState, openFirstChat, leaveToSecondChat } = await mountShell({
    firstTask: { unread: true, readThrough: 10 },
    firstTranscript: { status: "ready" },
  });
  await openFirstChat();
  await waitUntil(() => markTasks.some((m) => m.key === FIRST), "opening read sent");
  markTasks.length = 0;

  // A newer reply (readThrough: 15) arrives on the row while the transcript is behind,
  // and the viewer leaves before the reply is shown.
  await pushState({
    firstTask: { unread: true, readThrough: 15, updatedAt: 200 },
    firstTranscript: { status: "ready", behind: true },
  });
  await leaveToSecondChat();

  expect(markTasks.filter((m) => m.key === FIRST)).toEqual([]);
});

it("#6586: leaving a chat before it finishes opening does not mark it read", async () => {
  const { markTasks, openFirstChat, leaveToSecondChat } = await mountShell({
    firstTask: { unread: true, readThrough: 10 },
    firstTranscript: { status: "loading" },
  });
  await openFirstChat();
  await leaveToSecondChat();
  expect(markTasks.filter((m) => m.key === FIRST)).toEqual([]);
});

import {
  emptyActivity,
  initialState,
  mapHistory,
  type Bot,
  type ClawtrateBridge,
  type Task,
  type Transcript,
} from "@clawtrate/core";
import { createElement, type ComponentProps } from "react";
import { beforeAll, expect, it, onTestFinished, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { Conversation } from "../src/Conversation.tsx";
import { act, create, setUpRailWorld, textOf, type Renderer } from "./rail-harness.ts";

vi.mock("react-dom", async (actual) => ({
  ...(await actual<object>()),
  createPortal: (child: unknown) => child,
}));
setUpRailWorld();
beforeAll(() => {
  const element = () => ({ style: {}, dataset: {}, append: () => {}, remove: () => {} });
  Object.assign(globalThis.document, {
    createElement: element,
    getElementById: () => null,
    head: { append: () => {} },
  });
  Object.assign(globalThis, { innerHeight: 900, cancelAnimationFrame: () => {} });
});

it("#9324: messages in a chat left open overnight move from Today to Yesterday at midnight", async () => {
  const evening = new Date(2027, 0, 4, 18).getTime();
  vi.useFakeTimers({ now: evening + 60_000 });
  const task = { key: "chat", botId: "otto", title: "Tides", status: "done", updatedAt: evening };
  const bot = { id: "otto", name: "Otto" } as Bot;
  const items = mapHistory([
    { role: "user", content: "Hi", timestamp: evening, __openclaw: { id: "hi", seq: 1 } },
  ]);
  const transcript = {
    ...emptyActivity,
    linkedRuns: {},
    interSession: [],
    mcpTools: {},
    sessionKey: "chat",
    status: "ready",
    items,
    runs: [],
    error: null,
    hasMore: false,
    live: null,
    loadedAt: evening,
  } as unknown as Transcript;
  const connection = {
    ...initialState.connection,
    status: "connected" as const,
    engine: true as const,
    connectedAt: 1,
    gatewayId: "g",
  };
  const state = { ...initialState, connection, bots: [bot], transcripts: { chat: transcript } };
  const bridge = {
    info: { kind: "desktop", version: "1.0.0" },
    getState: () => state,
    subscribe: () => () => {},
    send: async () => {},
    invoke: () => new Promise(() => {}),
  } as unknown as ClawtrateBridge;
  const props = {
    task: task as Task,
    bot,
    taskCount: 1,
    discovery: state.discovery,
    transcript,
    openError: null,
    panelOpen: false,
    strip: null,
    refreshNote: false,
    interactive: true,
    connection,
    online: true,
    current: true,
    onTogglePanel() {},
    onOpenPanel() {},
    onBack() {},
    onReload() {},
  } as unknown as ComponentProps<typeof Conversation>;
  let shown!: Renderer;
  onTestFinished(async () => {
    await act(() => shown.unmount());
    vi.useRealTimers();
  });
  await act(async () => {
    shown = create(
      createElement(BridgeProvider, { bridge, children: createElement(Conversation, props) }),
    );
  });
  const stamps = () =>
    shown.root
      .findAll((node) => node.type === "div" && node.props.className === "stamp")
      .map((node) => textOf(node));
  expect(stamps()).toEqual(["Today 6:00 PM"]);
  await act(async () => void (await vi.advanceTimersByTimeAsync(6 * 3_600_000)));
  expect(stamps()).toEqual(["Yesterday 6:00 PM"]);
});

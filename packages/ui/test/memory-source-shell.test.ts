// The window's part of opening the chat a memory was saved in (#6696), in the real window: it shows
// the very chat named, though another has its title, and tells a newer choice from the one asked for.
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
import { beforeAll, expect, it, onTestFinished, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { useChatOpener, type ChatOpener } from "../src/memory/source-chat.ts";
import { Shell } from "../src/Shell.tsx";
import { act, create, setUpRailWorld, storage } from "./rail-harness.ts";

vi.mock("react-dom", async (actual) => ({
  ...(await actual<object>()),
  createPortal: (children: unknown) => children,
}));
setUpRailWorld();
// The composer is drawn into an element of its own.
beforeAll(() => {
  const element = () => ({ style: {}, dataset: {}, append: () => {}, remove: () => {} });
  Object.assign(globalThis.document, { createElement: element });
});

const READ = { gatewayId: "e1", target: 1, connectedAt: 9 };
const task = (key: string, title: string): Task =>
  ({
    ...{ key, title, botId: "ada", sessionId: key, preview: null },
    ...{ updatedAt: 1, status: "idle", unread: false, isMain: key === "main" },
  }) as Task;
const transcript = (key: string): Transcript => ({
  ...emptyActivity,
  ...{ linkedRuns: {}, interSession: [], mcpTools: {}, sessionKey: key, status: "ready" },
  ...{ items: [], error: null, hasMore: false, live: null, loadedAt: 100 },
});
const KEYS = ["main", "plans-1", "plans-2"];
const state: ClawtrateState = {
  ...initialState,
  connection: {
    ...initialState.connection,
    ...READ,
    ...{ status: "connected", gatewayUrl: "ws://localhost:1/ws", serverVersion: "1.5.0" },
    ...{ canOperate: true, canAnswer: true, canApprove: true, canManage: true },
    ...{ engine: true, computer: "this Mac" },
  },
  discovery: {
    ...initialState.discovery,
    ...{ status: "ready", partial: false, tasksRead: READ, botsRead: READ },
  },
  bots: [
    {
      ...{ id: "ada", name: "Ada", emoji: null, avatarUrl: null, theme: null, model: null },
      ...{ isDefault: false, createdAt: 5 },
    },
  ],
  tasksByBot: {
    ada: [task("main", "Main"), task("plans-1", "Garden plans"), task("plans-2", "Garden plans")],
  },
  transcripts: Object.fromEntries(KEYS.map((key) => [key, transcript(key)])),
};

it("#6696: the window opens the very chat asked for, though another has its title, and not once another was chosen", async () => {
  storage.set("clawtrate.selection", JSON.stringify({ bot: "ada", task: "main" }));
  const sent: BridgeCommand[] = [];
  const bridge = {
    send: async (command: BridgeCommand) => void sent.push(command),
    invoke: () => new Promise(() => {}),
    getState: () => state,
    subscribe: () => () => {},
    info: { kind: "desktop", readOnly: false },
  } as unknown as ClawtrateBridge;
  let opener!: ChatOpener;
  const Asks = () => {
    opener = useChatOpener()!;
    return null;
  };
  let tree!: ReturnType<typeof create>;
  await act(async () => {
    tree = create(
      createElement(BridgeProvider, {
        bridge,
        children: [
          createElement(Asks, { key: "asks" }),
          createElement(Shell, {
            ...{ key: "shell", state, info: { readOnly: false }, theme: "dark", bubbles: "on" },
            ...{ onTheme: () => {}, onBubbles: () => {}, onOpenSettings: () => {} },
          } as never),
        ],
      }),
    );
  });
  onTestFinished(() => act(() => tree.unmount()));
  const opened = () => sent.flatMap((each) => (each.type === "openSession" ? [each.key] : []));
  expect(opened()).toEqual(["main"]);

  const newest = opener.begin();
  const second = opener.begin();
  expect(newest()).toBe(false);
  expect(second()).toBe(true);
  const chat = { botId: "ada", key: "plans-2", messageId: null, said: "" };
  await act(async () => opener.open(chat));
  expect(opened()).toEqual(["main", "plans-2"]);
  // Another chat is shown now than the one it was asked from.
  expect(second()).toBe(false);

  // Let go of a chat that was only read, never of the one on screen.
  await act(async () => opener.done("plans-2"));
  expect(sent).not.toContainEqual({ type: "closeSession", key: "plans-2" });
  await act(async () => opener.done("plans-1"));
  expect(sent).toContainEqual({ type: "closeSession", key: "plans-1" });
});

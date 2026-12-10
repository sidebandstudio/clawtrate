// Task details drawn on its own, on the engine and on a gateway: the Files part when the engine
// refuses the task's files, the same read failing on a gateway, and the line under the title.
// React Native's components are host elements that keep their props, as in settings.test.ts.

import { initialState, type Bot, type BridgeCommand, type ClawtrateState } from "@clawtrate/core";
import { NotAvailable } from "@clawtrate/engine-client";
import { createElement } from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vitest";
import { initialComputerState, type ComputerPane } from "../../../packages/core/src/computer.ts";
import { KeyboardPadding } from "../src/components/KeyboardPadding.tsx";
import { RuntimeContext, type Runtime } from "../src/runtime.ts";
import { TaskInfo } from "../src/screens/TaskInfo.tsx";
import { themeFor, ThemeContext } from "../src/theme/index.ts";

vi.mock("react-native", async () => ({
  ...(await import("./swipe-back-native.ts")).swipeBackNative(),
  View: "View",
  Text: "Text",
  Image: "Image",
  ScrollView: "ScrollView",
  Pressable: "Pressable",
  TextInput: "TextInput",
  ActivityIndicator: "ActivityIndicator",
  KeyboardAvoidingView: "KeyboardAvoidingView",
  Keyboard: { dismiss: () => {}, addListener: () => ({ remove: () => {} }) },
  useWindowDimensions: () => ({ width: 390, height: 844, fontScale: 1, scale: 3 }),
  AppState: { currentState: "active", addEventListener: () => ({ remove: () => {} }) },
  AccessibilityInfo: {
    addEventListener: () => ({ remove: () => {} }),
    isReduceMotionEnabled: async () => true,
    sendAccessibilityEvent: () => {},
    announceForAccessibilityWithOptions: () => {},
  },
}));
vi.mock("react-native-safe-area-context", () => ({
  SafeAreaView: "SafeAreaView",
  SafeAreaListener: "SafeAreaListener",
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
vi.mock("react-native-svg", () => ({ default: "Svg", Circle: "Circle", Path: "Path" }));
vi.mock("expo-clipboard", () => ({ setStringAsync: async () => true }));
vi.mock("../src/components/BotFiles.tsx", () => ({ BotFiles: "BotFiles" }));
vi.mock("../src/components/Markdown.tsx", () => ({ Markdown: "Markdown" }));
vi.mock("../src/host/index.ts", () => ({}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const stamp = { gatewayId: "computer", target: 1 };
const BOT = { id: "ada", name: "Ada" } as Bot;
const TASK = { key: "task-1", botId: "ada", sessionId: "task-1", title: "Water the beds" };
const MAIN = { key: "main-1", botId: "ada", sessionId: "main-1", title: "Ada", isMain: true };
const state: ClawtrateState = {
  ...initialState,
  connection: { ...initialState.connection, status: "connected", ...stamp, connectedAt: 5 },
  discovery: {
    ...initialState.discovery,
    status: "ready",
    tasksRead: { ...stamp, connectedAt: 5 },
  },
};
const VIEWER = "viewer-1";
const drawn: ReactTestRenderer[] = [];

afterEach(() => {
  for (const renderer of drawn.splice(0)) act(() => renderer.unmount());
});

async function draw(
  task: typeof TASK | typeof MAIN,
  listTaskFiles: () => Promise<unknown>,
  engine: boolean,
  shown = state,
) {
  const send = vi.fn(async (command: BridgeCommand) => {
    if (command.type === "listTaskFiles") return listTaskFiles();
    throw new Error(`unexpected ${command.type}`);
  });
  const runtime = {
    send,
    client: { store: { get: () => shown, subscribe: () => () => {} } },
    session: { computerViewer: () => VIEWER },
    redact: (text: string) => text,
    readOn: () => null,
    ...(engine && { engine: true }),
  } as unknown as Runtime;
  let renderer!: ReactTestRenderer;
  await act(async () => {
    renderer = create(
      createElement(
        RuntimeContext.Provider,
        { value: runtime },
        createElement(
          ThemeContext.Provider,
          { value: themeFor("dark") },
          createElement(TaskInfo, {
            state: shown,
            opened: stamp,
            task: { ...task, status: "idle", updatedAt: 1, preview: null, unread: false },
            bot: BOT,
            transcript: undefined,
            onClose: () => {},
            left: 0,
            onPreviewChat: undefined,
          } as Parameters<typeof TaskInfo>[0]),
        ),
      ),
    );
  });
  // The read starts after a turn of the event loop, as the screen's does.
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  drawn.push(renderer);
  return renderer;
}

const textOf = (node: ReactTestInstance | string): string =>
  typeof node === "string" ? node : node.children.map(textOf).join("");
const texts = (renderer: ReactTestRenderer) =>
  renderer.root.findAll((node) => (node.type as unknown) === "Text").map(textOf);
const byId = (renderer: ReactTestRenderer, id: string) =>
  renderer.root.findAll((node) => typeof node.type === "string" && node.props.testID === id);
const buttons = (renderer: ReactTestRenderer) =>
  renderer.root
    .findAll((node) => (node.type as unknown) === "Pressable")
    .map((node) => node.props.accessibilityLabel as string | undefined);

describe("Task details", () => {
  it("keeps the computer's login fields above the keyboard as the chat's composer is kept (#2060)", async () => {
    const signIn: ClawtrateState = {
      ...state,
      computer: {
        ...initialComputerState,
        desktop: true,
        panes: {
          [VIEWER]: {
            key: TASK.key,
            desktop: {
              status: "sign-in",
              n: 0,
              asks: "account",
              refused: false,
              control: false,
            },
          } as ComputerPane,
        },
      },
    };
    const renderer = await draw(TASK, () => Promise.resolve({ files: [] }), false, signIn);
    const padding = renderer.root.findByType(KeyboardPadding);
    const inside = (id: string) =>
      padding.findAll((node) => typeof node.type === "string" && node.props.testID === id);
    expect(inside("phone-computer-name")).toHaveLength(1);
    expect(inside("phone-computer-password")).toHaveLength(1);
  });

  it("says in one grey line that the task's files the engine refuses aren't available yet, with no Try again, Modified, Refresh or Checking…", async () => {
    const renderer = await draw(TASK, () => Promise.reject(new NotAvailable()), true);
    const line = byId(renderer, "task-files-not-yet");
    expect(line.map(textOf)).toEqual(["This task's files aren't available yet."]);
    const muted = themeFor("dark").c["text-muted"];
    expect([line[0]!.props.style].flat(2)).toContainEqual(
      expect.objectContaining({ color: muted }),
    );
    expect(byId(renderer, "task-files-error")).toEqual([]);
    expect(buttons(renderer)).not.toContain("Try again");
    expect(buttons(renderer).some((label) => label?.startsWith("Sorted by"))).toBe(false);
    expect(buttons(renderer)).not.toContain("Refresh");
    expect(texts(renderer)).not.toContain("Checking…");
    // The bot's own folder is still there: the engine answers it.
    expect(texts(renderer)).toContain("Ada's workspace");
  });

  it.each([true, false])(
    "keeps a failed read's words and Try again (on the engine: %s)",
    async (engine) => {
      const renderer = await draw(
        TASK,
        () => Promise.reject(new Error("Not connected to the engine.")),
        engine,
      );
      expect(byId(renderer, "task-files-error").map(textOf)).toEqual([
        "Couldn't load this task's files. Not connected to the engine.Try again",
      ]);
      expect(buttons(renderer)).toContain("Try again");
      expect(buttons(renderer)).toContain("Refresh");
      expect(byId(renderer, "task-files-not-yet")).toEqual([]);
    },
  );

  it.each([true, false])(
    "never says a main conversation's name again under its title (on the engine: %s)",
    async (engine) => {
      const files = () => Promise.reject(new Error("no files"));
      const main = await draw(MAIN, files, engine);
      expect(texts(main).filter((text) => text === "Ada")).toHaveLength(1);
      const other = await draw(TASK, files, engine);
      expect(texts(other)).toEqual(expect.arrayContaining(["Water the beds", "Ada"]));
    },
  );
});

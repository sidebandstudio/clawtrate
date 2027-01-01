// Task details drawn on its own, on the engine and on a gateway: the Files part when the engine
// refuses the task's files, the same read failing on a gateway, and the line under the title.
// React Native's components are host elements that keep their props, as in settings.test.ts.

import { readFileSync } from "node:fs";
import { initialState, type Bot, type BridgeCommand, type ClawtrateState } from "@clawtrate/core";
import { NotAvailable } from "@clawtrate/engine-client";
import { createElement } from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vitest";
import { seenWords } from "../../../packages/ui/src/bots/works-on-words.ts";
import { stampTime } from "../../../packages/ui/src/format.ts";
import type { Viewer } from "../src/host/share.ts";
import { NavBar, NavBarScreen, type NavBarScreenValue } from "../src/components/NavBar.tsx";
import { RuntimeContext, type Runtime } from "../src/runtime.ts";
import { TaskInfo } from "../src/screens/TaskInfo.tsx";
import type { Attachment } from "../src/task-files.ts";
import { themeFor, ThemeContext } from "../src/theme/index.ts";

const appChanges = vi.hoisted(() => new Set<(state: string) => void>());
const sheets = vi.hoisted(
  () => [] as Array<{ options: string[]; choose: (index: number) => void }>,
);

vi.mock("react-native", async () => ({
  ...(await import("./swipe-back-native.ts")).swipeBackNative(),
  View: "View",
  Text: "Text",
  Image: "Image",
  Modal: "Modal",
  ScrollView: "ScrollView",
  Pressable: "Pressable",
  TextInput: "TextInput",
  ActivityIndicator: "ActivityIndicator",
  ActionSheetIOS: {
    showActionSheetWithOptions: (
      { options }: { options: string[] },
      choose: (index: number) => void,
    ) => sheets.push({ options, choose }),
    dismissActionSheet: () => {},
  },
  Keyboard: {
    dismiss: () => {},
    addListener: () => ({ remove: () => {} }),
    metrics: () => undefined,
  },
  useWindowDimensions: () => ({ width: 390, height: 844, fontScale: 1, scale: 3 }),
  AppState: {
    currentState: "active",
    addEventListener: (_event: string, changed: (state: string) => void) => {
      appChanges.add(changed);
      return { remove: () => appChanges.delete(changed) };
    },
  },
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
vi.mock("react-native-keyboard-controller", async () =>
  (await import("./legend-list-native.ts")).keyboardController(),
);
vi.mock("react-native-svg", () => ({ default: "Svg", Circle: "Circle", Path: "Path" }));
vi.mock("expo-clipboard", () => ({ setStringAsync: async () => true }));
vi.mock("../src/components/BotFiles.tsx", () => ({ BotFiles: "BotFiles" }));
vi.mock("../src/components/Markdown.tsx", () => ({ Markdown: "Markdown" }));
vi.mock("../src/host/index.ts", () => ({}));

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
/** What the engine client answers when a task's file is opened. */
let taskFileRead: () => Promise<unknown> = () => new Promise(() => {});
const drawn: ReactTestRenderer[] = [];

afterEach(() => {
  for (const renderer of drawn.splice(0)) act(() => renderer.unmount());
  vi.useRealTimers();
  sheets.length = 0;
});

async function draw(
  task: typeof TASK | typeof MAIN,
  listTaskFiles: () => Promise<unknown>,
  engine: boolean,
  shown = state,
  transcript?: unknown,
  attachment?: Attachment,
  bot: Bot = BOT,
  /** `bar`: pushed on the stack under the system's bar; none, drawn beside the list on the open Duo. */
  { model, bar }: { model?: "task" | "bot"; bar?: NavBarScreenValue } = {},
) {
  const send = vi.fn(async (command: BridgeCommand) => {
    if (command.type === "listTaskFiles") return listTaskFiles();
    if (command.type === "readTaskFile") return taskFileRead();
    if (command.type === "readChatFile")
      return { status: "content", bytes: 3, transfer: { id: null, chunks: 1, data: "AQID" } };
    throw new Error(`unexpected ${command.type}`);
  });
  const open = vi.fn(async (_name: string, _bytes: Uint8Array, _viewer: Viewer) => "closed");
  const shareFile = vi.fn(async () => "dismissed");
  const workFile = vi.fn(async () => ({
    name: "report.pdf",
    size: 3,
    async *pieces() {
      yield Uint8Array.of(1);
      yield Uint8Array.of(2, 3);
    },
  }));
  const runtime = {
    shareFile,
    workFile,
    send,
    previews: { open },
    client: { store: { get: () => shown, subscribe: () => () => {} } },
    redact: (text: string) => text,
    readOn: () => null,
    ...(engine && { engine: true }),
  } as unknown as Runtime;
  const tree = () =>
    createElement(
      RuntimeContext.Provider,
      { value: runtime },
      createElement(
        ThemeContext.Provider,
        { value: themeFor("dark") },
        createElement(
          NavBarScreen.Provider,
          { value: bar ?? null },
          createElement(TaskInfo, {
            attachment,
            besideChat: !!attachment,
            state: shown,
            opened: stamp,
            task: { ...task, status: "idle", updatedAt: 1, preview: null, unread: false },
            bot,
            transcript,
            onClose: () => {},
            left: 0,
            onPreviewChat: undefined,
            model,
          } as Parameters<typeof TaskInfo>[0]),
        ),
      ),
    );
  let renderer!: ReactTestRenderer;
  await act(async () => {
    renderer = create(tree());
  });
  // The read starts after a turn of the event loop, as the screen's does.
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  drawn.push(renderer);
  /** Draws the screen again over a new state, as the app does when the connection changes. */
  const redraw = (now: ClawtrateState, next = task) => {
    shown = now;
    task = next;
    return act(async () => renderer.update(tree()));
  };
  return Object.assign(renderer, {
    redraw,
    open,
    send,
    shareFile,
    workFile,
    change: (next: unknown) => {
      transcript = next;
      return act(async () => renderer.update(tree()));
    },
  });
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
  const attachment: Attachment = {
    source: "attachment",
    artifactId: "map",
    drawnOn: { ...stamp, connectedAt: 5 },
    name: "Map.pdf",
    mimeType: "application/pdf",
    size: 3,
  };
  const preview = (renderer: ReactTestRenderer) =>
    renderer.root.find(
      (node) => String(node.type) === "Pressable" && node.props.accessibilityLabel === "Preview",
    );

  const machine: ClawtrateState = {
    ...state,
    connection: {
      ...state.connection,
      engine: true,
      virtualScreen: true,
      scopes: ["manage"],
      computer: "Garden",
      hello: 7,
    },
  };

  it("#3764: Watch screen requests only live pictures while this task is open in front", async () => {
    const screen = await draw(TASK, listed([]), true, machine);
    const shots = () => byId(screen, "virtual-screen-picture");
    const open = () => byId(screen, "virtual-screen-open");
    expect(open()[0]?.props.accessibilityLabel).toBe("Watch screen, Garden, view only");
    expect(screen.send).not.toHaveBeenCalledWith(expect.objectContaining({ type: "viewMac" }));
    screen.send.mockClear().mockResolvedValueOnce({ status: "frame", jpeg: "picture" });
    await act(async () => open()[0]!.props.onPress({ nativeEvent: {} }));
    expect(screen.send).toHaveBeenCalledExactlyOnceWith({
      type: "viewMac",
      key: TASK.key,
      full: true,
      stamp: { ...stamp, hello: 7 },
    });
    expect(shots()[0]?.props.source.uri).toBe("data:image/jpeg;base64,picture");
    expect(buttons(screen)).not.toContain("Take control");
    await act(async () => appChanges.forEach((change) => change("background")));
    expect(shots()).toHaveLength(0);
    const late = Promise.withResolvers<unknown>();
    screen.send.mockReturnValueOnce(late.promise);
    await act(async () => appChanges.forEach((change) => change("active")));
    expect(screen.send).toHaveBeenCalledTimes(2);
    expect(shots()).toHaveLength(0);
    await screen.redraw({ ...machine, connection: { ...machine.connection, hello: 8 } });
    await act(async () => late.resolve({ status: "frame", jpeg: "late" }));
    expect(shots()).toHaveLength(0);
    expect(byId(screen, "virtual-screen-close")).toHaveLength(0);
    await screen.redraw({ ...machine, connection: { ...machine.connection, scopes: ["read"] } });
    expect(open()).toHaveLength(0);
    await screen.redraw({
      ...machine,
      connection: { ...machine.connection, status: "disconnected" },
    });
    expect(open()).toHaveLength(0);
    await screen.redraw(state);
    expect(open()).toHaveLength(0);
  });

  const mac = {
    ...machine,
    connection: { ...machine.connection, virtualScreen: false, macComputer: true },
  };
  const local = { ...BOT, canUseMac: false };
  const watching = { status: "frame", jpeg: "first", working: true, control: false };
  const held = { ...watching, control: true, frameId: "fresh", validForMs: 1200 };
  const button = (screen: ReactTestRenderer, label: string) =>
    screen.root.find(
      (node) => String(node.type) === "Pressable" && node.props.accessibilityLabel === label,
    );
  const press = (screen: ReactTestRenderer, label: string) =>
    act(async () => {
      button(screen, label).props.onPress({ nativeEvent: {} });
    });
  const tick = () =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(250);
    });
  async function watch() {
    const screen = await draw(TASK, listed([]), true, mac, undefined, undefined, local);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    screen.send.mockClear().mockResolvedValueOnce(watching);
    await press(screen, "Watch screen, Garden");
    const read = screen.send.mock.calls[0]![0];
    expect(read).toEqual({
      type: "viewMac",
      key: TASK.key,
      full: true,
      view: expect.any(String),
      stamp: { ...stamp, hello: 7 },
    });
    if (read.type !== "viewMac") throw new Error("Expected a view");
    const control = {
      type: "controlMac",
      remote: { key: TASK.key, view: read.view },
      stamp: read.stamp,
    };
    const take = async () => {
      screen.send.mockResolvedValueOnce(true).mockResolvedValueOnce(held);
      await press(screen, "Take control");
      expect(screen.send).toHaveBeenCalledWith({ ...control, take: true });
      expect(texts(screen)).toContain("You have control. Bot input is paused.");
    };
    return { screen, read, control, take };
  }

  it("#8489: where the Mac needs Screen Recording for this task, Open Settings opens it there, a refusal says why, and the picture follows by itself", async () => {
    const asking = {
      ...mac,
      connection: { ...mac.connection, canApprove: true },
    };
    const card = {
      id: "ask-1",
      status: "pending",
      allowedDecisions: ["allow-once", "deny"],
      action: { kind: "tool", computer: "recording" },
    };
    const needing = { ...TASK, macNeeds: "recording" };
    const open = async (approvals: unknown[], now = asking) => {
      const screen = await draw(
        needing,
        listed([]),
        true,
        now,
        { items: [], runs: [], approvals, questions: [] },
        undefined,
        local,
      );
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
      screen.send.mockClear().mockResolvedValueOnce({ status: "recording" });
      await press(screen, "Watch screen, Garden");
      vi.mocked(screen.send).mockClear();
      return screen;
    };
    const label = "Open Settings on Garden";
    for (const [approvals, now] of [
      [[]],
      [[{ ...card, status: "allowed" }]],
      [[{ ...card, action: { kind: "tool", computer: "accessibility" } }]],
      [[card], { ...asking, connection: { ...asking.connection, canApprove: false } }],
    ] as const) {
      const screen = await open([...approvals], now);
      expect(texts(screen).join()).toContain("Turn on Screen Recording for Clawtrate on Garden");
      expect(buttons(screen)).not.toContain(label);
      vi.useRealTimers();
    }
    const screen = await open([card]);
    screen.send.mockRejectedValueOnce(new Error("The request is gone."));
    await press(screen, label);
    expect(screen.send).toHaveBeenLastCalledWith({
      type: "resolveApproval",
      key: TASK.key,
      approvalId: "ask-1",
      decision: "allow-once",
      expiresInDays: null,
      shownDigest: null,
    });
    expect(texts(screen)).toContain("The request is gone.");
    screen.send.mockResolvedValueOnce(undefined);
    await press(screen, label);
    expect(texts(screen)).not.toContain("The request is gone.");
    screen.send.mockResolvedValueOnce(watching);
    await screen.redraw(asking, TASK);
    await act(async () => void (await vi.advanceTimersByTimeAsync(1000)));
    expect(byId(screen, "virtual-screen-picture")).toHaveLength(1);
    expect(buttons(screen)).not.toContain(label);
  });

  it("#3350: only a Mac offered to this device for a local bot can be watched and controlled", async () => {
    for (const connection of [
      { ...mac.connection, macComputer: false },
      { ...mac.connection, macAccessOnly: true },
      { ...mac.connection, scopes: ["read", "operate"] },
    ]) {
      const screen = await draw(
        TASK,
        listed([]),
        true,
        { ...mac, connection },
        undefined,
        undefined,
        local,
      );
      expect(byId(screen, "virtual-screen-open")).toHaveLength(0);
      if (connection.scopes.includes("manage"))
        expect(texts(screen).join(" ")).toContain("Screen viewing is unavailable");
    }
    for (const bot of [BOT, { ...local, worksOn: "away" }]) {
      const screen = await draw(TASK, listed([]), true, mac, undefined, undefined, bot);
      expect(byId(screen, "virtual-screen-open")).toHaveLength(0);
    }
  });

  it("#3350: Watching hands back the same view and a picture from before Take control cannot undo it", async () => {
    const { screen, take, control } = await watch();
    const old = Promise.withResolvers<unknown>();
    screen.send.mockReturnValueOnce(old.promise);
    await tick();
    await take();
    await act(async () => old.resolve(watching));
    expect(button(screen, "Take control").props.accessibilityState.checked).toBe(true);
    screen.send.mockResolvedValueOnce(false).mockResolvedValueOnce(watching);
    await press(screen, "Watching");
    expect(screen.send).toHaveBeenCalledWith({ ...control, take: false });
    expect(button(screen, "Watching").props.accessibilityState.checked).toBe(true);
    expect(buttons(screen)).not.toContain("Type");
  });

  it("#3350: locking during Take control releases even a pending claim and foregrounding starts a different view", async () => {
    const { screen, read, control } = await watch();
    const pending = Promise.withResolvers<boolean>();
    screen.send.mockReturnValueOnce(pending.promise);
    await press(screen, "Take control");
    expect(texts(screen)).not.toContain("You have control. Bot input is paused.");
    await act(async () => appChanges.forEach((change) => change("inactive")));
    expect(screen.send).toHaveBeenLastCalledWith({ ...control, take: false });
    expect(byId(screen, "virtual-screen-picture")).toHaveLength(0);
    screen.send.mockResolvedValueOnce(watching);
    await act(async () => appChanges.forEach((change) => change("active")));
    expect(screen.send).toHaveBeenLastCalledWith({
      ...read,
      view: expect.not.stringMatching(read.view!),
    });
    await act(async () => pending.resolve(true));
    expect(buttons(screen)).not.toContain("Type");
  });

  it("#3350: a refused take stays on Watching and points to Accessibility on the Mac", async () => {
    const { screen, control } = await watch();
    screen.send
      .mockRejectedValueOnce(new Error("refused"))
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(watching);
    await press(screen, "Take control");
    expect(screen.send).toHaveBeenCalledWith({ ...control, take: false });
    expect(texts(screen).join(" ")).toContain("Check Accessibility");
    expect(button(screen, "Watching").props.accessibilityState.checked).toBe(true);
    expect(buttons(screen)).not.toContain("Type");
  });

  it("#3350: a failed hand-back stops renewing the old view even when the Mac still reports a pause", async () => {
    const { screen, take, read } = await watch();
    await take();
    screen.send
      .mockRejectedValueOnce(new Error("disconnected"))
      .mockResolvedValueOnce({ ...watching, control: true, occupied: true });
    await press(screen, "Watching");
    expect(screen.send).toHaveBeenLastCalledWith({
      ...read,
      view: expect.not.stringMatching(read.view!),
    });
    expect(texts(screen).join(" ")).toContain("Couldn’t confirm the handoff");
    expect(buttons(screen)).not.toContain("Type");
  });

  it("#3350: a takeover removes typing and closing cannot release the other device", async () => {
    const { screen, take, control } = await watch();
    await take();
    screen.send.mockResolvedValueOnce({ ...watching, control: true, occupied: true, taken: true });
    await tick();
    expect(texts(screen)).toContain("Another device took control. Bot input is paused.");
    expect(buttons(screen)).not.toContain("Type");
    await press(screen, "Close");
    expect(screen.send).not.toHaveBeenCalledWith({ ...control, take: false });
  });

  it("#3350: a stalled refresh drops control and its late picture cannot restore it", async () => {
    const { screen, take, control, read } = await watch();
    await take();
    const slow = Promise.withResolvers<unknown>();
    screen.send.mockReturnValueOnce(slow.promise);
    await tick();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4000);
    });
    expect(screen.send).toHaveBeenLastCalledWith({ ...control, take: false });
    await act(async () => slow.resolve(held));
    expect(byId(screen, "virtual-screen-picture")).toHaveLength(0);
    screen.send.mockResolvedValueOnce(watching);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(screen.send).toHaveBeenLastCalledWith({
      ...read,
      view: expect.not.stringMatching(read.view!),
    });
    expect(buttons(screen)).not.toContain("Type");
  });

  it("#3350: a slow picture doesn’t stretch the time this phone says it has control", async () => {
    const { screen, take, control } = await watch();
    await take();
    const slow = Promise.withResolvers<unknown>();
    screen.send
      .mockReturnValueOnce(slow.promise)
      .mockReturnValueOnce(Promise.withResolvers<unknown>().promise);
    await tick();
    const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
    await wait(3000);
    await act(async () => slow.resolve(held));
    await wait(990);
    expect(texts(screen)).toContain("You have control. Bot input is paused.");
    await wait(10);
    expect(screen.send).toHaveBeenLastCalledWith({ ...control, take: false });
    expect(texts(screen)).not.toContain("You have control. Bot input is paused.");
  });

  it("#3350: a yes that arrives after the lease ended hands control back instead of claiming it", async () => {
    const { screen, control } = await watch();
    const late = Promise.withResolvers<boolean>();
    screen.send.mockReturnValueOnce(late.promise);
    await press(screen, "Take control");
    await act(async () => void (await vi.advanceTimersByTimeAsync(4000)));
    screen.send.mockImplementation(async (command) =>
      command.type === "controlMac" ? false : new Promise(() => {}),
    );
    await act(async () => late.resolve(true));
    expect(screen.send).toHaveBeenCalledWith({ ...control, take: false });
    expect(texts(screen)).not.toContain("You have control. Bot input is paused.");
    expect(texts(screen)).toContain("Couldn’t change control. Check Garden and try again.");
  });

  it("#3350: losing the Mac capability hands back control and discards the screen", async () => {
    const { screen, take, control } = await watch();
    await take();
    await screen.redraw({ ...mac, connection: { ...mac.connection, macAccessOnly: true } });
    expect(screen.send).toHaveBeenCalledWith({ ...control, take: false });
    expect(byId(screen, "virtual-screen-picture")).toHaveLength(0);
    await screen.redraw(mac);
    expect(byId(screen, "virtual-screen-close")).toHaveLength(0);
  });

  it("#3350: a new session in the same chat removes the old picture and hands back control", async () => {
    const { screen, take, control } = await watch();
    await take();
    await screen.redraw(mac, { ...TASK, sessionId: "next" });
    expect(screen.send).toHaveBeenCalledWith({ ...control, take: false });
    expect(byId(screen, "virtual-screen-picture")).toHaveLength(0);
    expect(byId(screen, "virtual-screen-close")).toHaveLength(0);
  });

  it("#3350: disconnecting drops the picture, a pending refresh and this phone’s lease", async () => {
    const { screen, take, control } = await watch();
    await take();
    const late = Promise.withResolvers<unknown>();
    screen.send.mockReturnValueOnce(late.promise);
    await tick();
    await screen.redraw({ ...mac, connection: { ...mac.connection, status: "disconnected" } });
    expect(screen.send).toHaveBeenCalledWith({ ...control, take: false });
    await screen.redraw({ ...mac, connection: { ...mac.connection, hello: 8 } });
    await act(async () => late.resolve(held));
    expect(byId(screen, "virtual-screen-picture")).toHaveLength(0);
    expect(buttons(screen)).not.toContain("Type");
  });

  it("#3350: a locked Mac, sleeping display, missing recording permission or failed view gives the next step without a picture", async () => {
    const { screen } = await watch();
    for (const [status, step] of [
      ["locked", "Unlock it"],
      ["display", "Wake or connect"],
      ["recording", "Screen Recording"],
      ["failed", "Check the connection"],
    ] as const) {
      screen.send.mockResolvedValueOnce({ status, control: false, working: false });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(status === "locked" ? 250 : 1000);
      });
      expect(texts(screen).join(" ")).toContain(step);
      expect(byId(screen, "virtual-screen-picture")).toHaveLength(0);
      expect(buttons(screen)).not.toContain("Take control");
    }
  });

  it("#3350: taps and swipes use the loaded picture, excluding its bars, and keep the frame at touch down", async () => {
    const { screen, take, control } = await watch();
    await take();
    const image = byId(screen, "virtual-screen-picture")[0]!;
    const surface = image.parent!;
    const touch = (y: number) => ({ nativeEvent: { locationX: 150, locationY: y, touches: [{}] } });
    surface.props.onLayout({ nativeEvent: { layout: { width: 200, height: 200 } } });
    surface.props.onTouchStart(touch(100));
    surface.props.onTouchEnd(touch(100));
    image.props.onLoad({
      nativeEvent: { source: { ...image.props.source, width: 800, height: 400 } },
    });
    surface.props.onTouchStart(touch(20));
    surface.props.onTouchEnd(touch(20));
    expect(screen.send).not.toHaveBeenCalledWith(expect.objectContaining({ type: "inputMac" }));
    surface.props.onTouchStart(touch(100));
    screen.send.mockResolvedValueOnce({ ...held, frameId: "newer" });
    await tick();
    screen.send.mockResolvedValueOnce(true).mockResolvedValueOnce({ ...held, frameId: "next" });
    await act(async () => surface.props.onTouchEnd(touch(100)));
    const input = { ...control, type: "inputMac", frameId: "fresh" };
    expect(screen.send).toHaveBeenCalledWith({
      ...input,
      input: { action: "click", x: 0.75, y: 0.5 },
    });
    screen.send.mockResolvedValueOnce("own-window").mockResolvedValueOnce(held);
    surface.props.onTouchStart(touch(100));
    await act(async () => surface.props.onTouchEnd(touch(60)));
    expect(screen.send).toHaveBeenCalledWith({
      ...input,
      frameId: "next",
      input: { action: "scroll", x: 0.75, y: 0.5, direction: "down", amount: 2 },
    });
    expect(texts(screen).join(" ")).toContain("Clawtrate can’t be used through the screen");
  });

  it("#3350: text goes once, never on a stale picture, with a warning if the Mac didn’t answer", async () => {
    const { screen, take, control } = await watch();
    await take();
    const image = byId(screen, "virtual-screen-picture")[0]!;
    image.props.onLoad({ nativeEvent: { source: image.props.source } });
    const field = screen.root.find(
      (node) =>
        String(node.type) === "TextInput" &&
        node.props.accessibilityLabel === "Text to type on Garden",
    );
    await act(async () => field.props.onChangeText("x".repeat(33)));
    expect(button(screen, "Type").props.disabled).toBe(true);
    await act(async () => field.props.onChangeText("hello"));
    screen.send.mockResolvedValueOnce({ ...held, validForMs: 0 });
    await tick();
    await press(screen, "Type");
    expect(texts(screen).join(" ")).toContain("Input wasn’t sent");
    screen.send.mockResolvedValueOnce(held);
    await tick();
    screen.send.mockRejectedValueOnce(new Error("unavailable")).mockResolvedValue(held);
    await press(screen, "Type");
    await tick();
    expect(
      screen.send.mock.calls
        .map(([command]) => command)
        .filter((command) => command.type === "inputMac"),
    ).toEqual([
      { ...control, type: "inputMac", frameId: "fresh", input: { action: "type", text: "hello" } },
    ]);
    expect(texts(screen).join(" ")).toContain("Couldn’t confirm the input");
    expect(field.props.value).toBe("hello");
  });

  it("#2185: the app switcher covers the computer screen being watched", async () => {
    const screen = await draw(TASK, listed([]), true, machine);
    screen.send.mockResolvedValueOnce({ status: "frame", jpeg: "picture" });
    await act(async () =>
      byId(screen, "virtual-screen-open")[0]!.props.onPress({ nativeEvent: {} }),
    );
    const picture = screen.root.find(
      (node) =>
        String(node.type) === "Image" && node.props.accessibilityLabel === "Desktop of Garden",
    );
    // The scene delegate finds the screens it covers by these testIDs as the app leaves the front.
    const swift = readFileSync(
      new URL("../config/switcher-privacy.swift", import.meta.url),
      "utf8",
    );
    const covered = swift.match(/privateViews: Set<String> = \[([^\]]*)\]/)![1];
    expect(covered).toContain(`"${picture.props.testID}"`);
  });

  it("#4316: on the engine, a row names the computer the bot works on and whether it's connected, with when it was last seen", async () => {
    const seen = Date.now() - 9 * 60_000;
    const told: ClawtrateState = {
      ...state,
      connection: { ...state.connection, engine: true, computer: "this Mac" },
      workMachines: [
        { id: "m-air", name: "MacBook Air", connected: true, lastSeenAt: seen },
        { id: "m-spare", name: "Spare laptop", connected: false, lastSeenAt: seen },
      ],
    };
    const row = (renderer: ReactTestRenderer) =>
      byId(renderer, "task-computer").map((each) => each.props.accessibilityLabel);
    expect(row(await draw(TASK, listed([]), true, told))).toEqual(["This Mac, Connected"]);
    const here = await draw(TASK, listed([]), true, told, undefined, undefined, {
      ...BOT,
      worksOn: "m-air",
    });
    expect(row(here)).toEqual(["MacBook Air, Connected"]);
    const away = await draw(TASK, listed([]), true, told, undefined, undefined, {
      ...BOT,
      worksOn: "m-spare",
    });
    expect(row(away)).toEqual([`Spare laptop, Not connected, Last seen ${seenWords(seen)}`]);
    expect(texts(away)).toContain(`Last seen ${seenWords(seen)}`);
    // This device losing the engine can't vouch for a computer it said was connected.
    await here.redraw({ ...told, connection: { ...told.connection, status: "disconnected" } });
    expect(row(here)).toEqual(["MacBook Air, Not connected"]);
    // A connection the engine names no machines to isn't told where its bots work, nor is a gateway.
    const { workMachines: _told, ...untold } = told;
    expect(row(await draw(TASK, listed([]), true, untold))).toEqual([]);
    expect(row(await draw(TASK, listed([]), false, state))).toEqual([]);
  });

  it("F-115: the pane and native preview show when a bot sent a file", async () => {
    const sentAt = 42;
    const renderer = await draw(TASK, vi.fn(), true, state, undefined, { ...attachment, sentAt });
    const time = `Sent ${stampTime(sentAt)}`;
    expect(texts(renderer)).toContain(time);
    expect(texts(renderer).some((text) => text.startsWith("Modified "))).toBe(false);
    await act(async () => preview(renderer).props.onPress({ nativeEvent: {} }));
    expect(renderer.open).toHaveBeenCalledWith(
      "Map.pdf",
      Uint8Array.of(1, 2, 3),
      expect.anything(),
      time,
    );
  });

  it("F-115: a picture drawn beside chat can still open in the native viewer for zoom", async () => {
    const renderer = await draw(TASK, vi.fn(), true, state, undefined, {
      ...attachment,
      name: "Map.png",
      mimeType: "image/png",
    });
    expect(renderer.root.findAll((node) => String(node.type) === "Image")).toHaveLength(1);
    expect(buttons(renderer)).toContain("Preview");
    await act(async () => preview(renderer).props.onPress({ nativeEvent: {} }));
    expect(renderer.open).toHaveBeenCalledWith(
      "Map.png",
      Uint8Array.of(1, 2, 3),
      expect.anything(),
      null,
    );
  });

  it("F-115: Reduce Motion keeps a handed-over GIF out of the native viewer", async () => {
    const renderer = await draw(TASK, vi.fn(), true, state, undefined, {
      ...attachment,
      name: "Map.gif",
      mimeType: "image/gif",
    });
    expect(texts(renderer)).toContain("GIFs play only when Reduce Motion is off.");
    expect(buttons(renderer)).not.toContain("Preview");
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

  const listed = (files: Array<{ name: string; updatedAt: number }>, unchecked?: number) => () =>
    Promise.resolve({
      key: TASK.key,
      files: files.map((file) => ({
        ...file,
        path: file.name,
        workspacePath: file.name,
        kind: "modified",
        missing: false,
        size: 45,
      })),
      omitted: 0,
      ...(unchecked !== undefined && { unchecked }),
      checkedAt: 2,
    });
  const fileRows = (renderer: ReactTestRenderer) =>
    byId(renderer, "task-file-row").map((row) => row.props.accessibilityLabel as string);

  it.each([
    ["This file is gone.", false, []],
    ["The bot isn't allowed to read this file.", false, []],
    ["The file couldn't be read.", undefined, ["Try again"]],
  ])(
    "F-320: a file read refused with %s offers Try again only when asking again may help",
    async (message, retryable, offered) => {
      taskFileRead = async () => ({
        status: "failed",
        message,
        ...(retryable === false && { retryable }),
      });
      const renderer = await draw(TASK, listed([{ name: "a.txt", updatedAt: 1 }]), true);
      const [row] = byId(renderer, "task-file-row");
      await act(async () => row!.props.onPress({ nativeEvent: {} }));
      await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
      const [error] = byId(renderer, "task-files-error");
      expect(textOf(error!)).toBe(`Couldn't open a.txt. ${message}${offered.join("")}`);
      expect(buttons(renderer).filter((label) => label === "Try again")).toEqual(offered);
    },
  );

  it.each([
    ["report.pdf", "application/pdf", "PDF"],
    ["notes.txt", "text/plain; charset=utf-8", "Text"],
    ["dump.bin", "application/octet-stream", "BIN file"],
    ["blob", "application/x-unheard-of", "File"],
  ])(
    "#1525: a workspace file's details name %s's kind as the desktop does, not its media type",
    async (name, mimeType, words) => {
      taskFileRead = async () => ({
        status: "cannot-show",
        facts: { name, path: name, size: 45, updatedAt: 1, mimeType },
        limit: { code: "not-text-or-media", mimeType },
      });
      const renderer = await draw(TASK, listed([{ name, updatedAt: 1 }]), true);
      const [row] = byId(renderer, "task-file-row");
      await act(async () => row!.props.onPress({ nativeEvent: {} }));
      await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
      expect(texts(renderer)).toContain(words);
      expect(texts(renderer).some((text) => text.includes(mimeType))).toBe(false);
    },
  );

  it("#9086: a folder file too large to preview can be saved in pieces when the engine allows it", async () => {
    const name = "report.pdf";
    const size = 10 * 1024 * 1024;
    taskFileRead = async () => ({
      status: "cannot-show",
      facts: { name, path: name, size, updatedAt: 1, mimeType: "application/pdf" },
      limit: { code: "text-too-large", size, limit: 5242880, savable: true },
    });
    const renderer = await draw(TASK, listed([{ name, updatedAt: 1 }]), true);
    await act(async () => byId(renderer, "task-file-row")[0]!.props.onPress({ nativeEvent: {} }));
    const save = renderer.root.find(
      (node) =>
        String(node.type) === "Pressable" && node.props.accessibilityLabel === "Save to Files",
    );
    await act(async () => save.props.onPress({ nativeEvent: {} }));
    expect(renderer.workFile).toHaveBeenCalledWith(stamp, {
      kind: "task",
      key: TASK.key,
      path: name,
    });
    expect(renderer.shareFile).toHaveBeenCalledWith(
      name,
      Uint8Array.of(1, 2, 3),
      expect.anything(),
    );
  });

  it("#9088: Preview, Share and Save wait for a changed file even when the new read fails", async () => {
    const name = "report.pdf";
    taskFileRead = async () => ({
      status: "cannot-show",
      facts: { name, path: name, size: 3, updatedAt: 1, mimeType: "application/pdf" },
      limit: { code: "not-text-or-media", mimeType: null },
      file: { bytes: 3, transfer: { id: null, chunks: 1, data: "AQID" } },
    });
    const renderer = await draw(TASK, listed([{ name, updatedAt: 1 }]), true);
    await act(async () => byId(renderer, "task-file-row")[0]!.props.onPress({ nativeEvent: {} }));
    const disabled = () =>
      renderer.root
        .findAll(
          (node) =>
            String(node.type) === "Pressable" &&
            ["Preview", "Share", "Save to Files"].includes(node.props.accessibilityLabel),
        )
        .map((node) => node.props.disabled);
    expect(disabled()).toEqual([false, false, false]);
    const closed = Promise.withResolvers<string>();
    renderer.open.mockReturnValueOnce(closed.promise);
    await act(async () =>
      renderer.root
        .find(
          (node) =>
            String(node.type) === "Pressable" && node.props.accessibilityLabel === "Preview",
        )
        .props.onPress({ nativeEvent: {} }),
    );
    const next = Promise.withResolvers<unknown>();
    taskFileRead = () => next.promise;
    vi.useFakeTimers();
    await renderer.change({
      items: [],
      runs: [
        {
          id: "run",
          steps: [
            {
              kind: "tool",
              id: "write",
              toolName: "write",
              files: { paths: [name] },
              status: "done",
            },
          ],
        },
      ],
    });
    expect(disabled()).toEqual([true, true, true]);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600);
    });
    expect(texts(renderer)).toContain("Opening…");
    expect(disabled()).toEqual([true, true, true]);
    await act(async () => next.reject(new Error("Read failed.")));
    // The reader the person already has open stays open.
    expect(renderer.open.mock.calls[0]![2].gone()).toBe(false);
    await act(async () => closed.resolve("closed"));
    expect(disabled()).toEqual([true, true, true]);
  });

  it("#8698: a PDF in the bot's folder offers Preview, Share and Save to Files, and isn't called one that can't be shown", async () => {
    const facts = { name: "report.pdf", path: "report.pdf", size: 3, updatedAt: 1 };
    taskFileRead = async () => ({
      status: "cannot-show",
      facts: { ...facts, mimeType: "application/pdf" },
      limit: { code: "not-text-or-media", mimeType: null },
      file: { bytes: 3, transfer: { id: null, chunks: 1, data: "AQID" } },
    });
    const renderer = await draw(TASK, listed([{ name: "report.pdf", updatedAt: 1 }]), true);
    const [row] = byId(renderer, "task-file-row");
    await act(async () => row!.props.onPress({ nativeEvent: {} }));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(buttons(renderer)).toEqual(expect.arrayContaining(["Share", "Save to Files"]));
    expect(texts(renderer)).toContain("PDF");
    expect(texts(renderer).filter((text) => /can't (be shown|preview)/.test(text))).toEqual([]);
    await act(async () => preview(renderer).props.onPress({ nativeEvent: {} }));
    expect(renderer.open).toHaveBeenCalledWith(
      "report.pdf",
      Uint8Array.of(1, 2, 3),
      expect.anything(),
      `Modified ${stampTime(1)}`,
    );
  });

  it("#8699: a folder with more to show names no total, as the engine gives none before its last page", async () => {
    const row = { kind: "file", size: 1, updatedAt: 1 };
    const files = Array.from({ length: 200 }, (_, n) => ({ ...row, name: `${n}`, path: `${n}` }));
    const page = { path: "", entries: files, missing: false, nextOffset: 200, totalEntries: 201 };
    const renderer = await draw(TASK, () => Promise.reject(new NotAvailable()), true);
    renderer.send.mockImplementation(async () => ({ ...page, checkedAt: 2 }));
    const root = renderer.root.find(
      (node) =>
        String(node.type) === "Pressable" &&
        String(node.props.accessibilityLabel).startsWith("Ada's workspace"),
    );
    await act(async () => root.props.onPress({ nativeEvent: {} }));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(buttons(renderer)).toContain("Show more");
    expect(texts(renderer).filter((text) => /\bitems$/.test(text))).toEqual([]);
  });

  it("#9481: a folder of the workspace lists photo 2 before photo 10", async () => {
    const row = { kind: "file", size: 1, updatedAt: 1 };
    const entries = ["photo 10.jpg", "photo 2.jpg"].map((name) => ({ ...row, name, path: name }));
    const page = { path: "", entries, missing: false, nextOffset: 2, totalEntries: 2 };
    const renderer = await draw(TASK, () => Promise.reject(new NotAvailable()), true);
    renderer.send.mockImplementation(async () => ({ ...page, checkedAt: 2 }));
    const root = renderer.root.find(
      (node) =>
        String(node.type) === "Pressable" &&
        String(node.props.accessibilityLabel).startsWith("Ada's workspace"),
    );
    await act(async () => root.props.onPress({ nativeEvent: {} }));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    const photos = buttons(renderer).filter((label) => label?.startsWith("photo"));
    expect(photos.map((label) => label!.split(".")[0])).toEqual(["photo 2", "photo 10"]);
  });

  it("#8861: a folder read on with Show more is as long after a file in it is opened and closed", async () => {
    const at = (n: number) => ({
      kind: "file",
      size: 1,
      updatedAt: 1,
      name: `${n}.md`,
      path: `${n}.md`,
    });
    const all = Array.from({ length: 450 }, (_, n) => at(n));
    const renderer = await draw(TASK, () => Promise.reject(new NotAvailable()), true);
    renderer.send.mockImplementation(async (command: BridgeCommand) => {
      if (command.type !== "listWorkspace") return new Promise(() => {});
      const nextOffset = Math.min(command.offset + 200, 450);
      return {
        path: "",
        entries: all.slice(command.offset, nextOffset),
        missing: false,
        nextOffset,
        totalEntries: 450,
        checkedAt: 2,
      };
    });
    const press = async (label: string) => {
      const target = renderer.root.find(
        (node) =>
          String(node.type) === "Pressable" &&
          String(node.props.accessibilityLabel).startsWith(label),
      );
      await act(async () => target.props.onPress({ nativeEvent: {} }));
      await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    };
    await press("Ada's workspace");
    await press("Show more");
    await press("390.md");
    await press("Back");
    expect(buttons(renderer).some((label) => label?.startsWith("390.md"))).toBe(true);
  });

  it("#9017: Back from a file goes to where the folder was left, and a folder opened anew to its top", async () => {
    const entry = (path: string, kind: string) => ({
      kind,
      size: 1,
      updatedAt: 1,
      name: path.split("/").at(-1),
      path,
    });
    const folder = { missing: false, nextOffset: 1, totalEntries: 1, checkedAt: 2 };
    let answered = true;
    const renderer = await draw(TASK, () => Promise.reject(new NotAvailable()), true);
    renderer.send.mockImplementation(async (command: BridgeCommand) => {
      if (command.type !== "listWorkspace" || !answered) return new Promise(() => {});
      const { path } = command;
      return {
        ...folder,
        path,
        entries: [path === "" ? entry("notes", "directory") : entry("notes/a.md", "file")],
      };
    });
    const press = async (label: string) => {
      const target = renderer.root.find(
        (node) =>
          String(node.type) === "Pressable" &&
          String(node.props.accessibilityLabel).startsWith(label),
      );
      await act(async () => target.props.onPress({ nativeEvent: {} }));
      await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    };
    const list = () => byId(renderer, "task-folder").find((node) => "contentOffset" in node.props)!;
    await press("Ada's workspace");
    await press("notes");
    expect(list().props.contentOffset.y).toBe(0);
    await act(async () => list().props.onScroll({ nativeEvent: { contentOffset: { y: 640 } } }));
    await press("a.md");
    // The rows are there at once, before the folder was read again.
    answered = false;
    await press("Back");
    expect(list().props.contentOffset.y).toBe(640);
    expect(buttons(renderer).some((label) => label?.startsWith("a.md"))).toBe(true);
    answered = true;
    await press("Back");
    await press("notes");
    expect(list().props.contentOffset.y).toBe(0);
  });

  it("#2531: two files called report.md, one changed on another computer, keep their own rows, marks and words", async () => {
    const row = { path: "report.md", name: "report.md", kind: "modified", missing: false };
    const files = () =>
      Promise.resolve({
        key: TASK.key,
        files: [
          { ...row, workspacePath: "report.md", size: 5, updatedAt: 1 },
          { ...row, workspacePath: null, size: null, updatedAt: 2, worksOn: "m1" },
        ],
        omitted: 0,
        checkedAt: 2,
      });
    const write = { kind: "tool", toolName: "write", status: "running" };
    // The one here is being written now.
    const writing = {
      items: [],
      runs: [
        {
          state: "running",
          steps: [{ ...write, files: { paths: ["report.md"], changed: null, created: null } }],
        },
      ],
    };
    const studio = { id: "m1", name: "Studio", connected: true, lastSeenAt: 1 };
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const renderer = await draw(
        TASK,
        files,
        true,
        { ...state, workMachines: [studio] },
        writing,
        undefined,
        { ...BOT, worksOn: "m1" },
      );
      const rows = fileRows(renderer);
      expect(rows).toHaveLength(2);
      expect(rows.filter((label) => label.endsWith("Writing…"))).toHaveLength(1);
      const keys = errors.mock.calls.filter(([said]) => String(said).includes("the same key"));
      expect(keys).toEqual([]);
      const there = byId(renderer, "task-file-row").find(
        (each) => !String(each.props.accessibilityLabel).endsWith("Writing…"),
      );
      await act(async () => there!.props.onPress({ nativeEvent: {} }));
      await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
      expect(textOf(byId(renderer, "task-files-error")[0]!)).toContain(
        "report.md is on Studio. Ask Ada to send it.",
      );
    } finally {
      errors.mockRestore();
    }
  });

  it("F-446: with no files, shows only No files yet and the workspace, with no sort, Refresh or Checked line (#2432)", async () => {
    const renderer = await draw(TASK, listed([]), false);
    expect(texts(renderer)).toContain("No files yet");
    expect(texts(renderer)).toContain("Ada's workspace");
    expect(buttons(renderer).some((label) => label?.startsWith("Sort"))).toBe(false);
    expect(buttons(renderer)).not.toContain("Refresh");
    expect(texts(renderer).some((text) => /Checked|Checking/.test(text))).toBe(false);
  });

  it("#1488: with files handed over and none in the workspace, Files doesn't say No files yet", async () => {
    const handed = {
      items: [
        {
          id: "reply",
          timestamp: 1,
          files: [{ artifactId: "map", name: "Map.pdf", mimeType: "application/pdf", size: 3 }],
        },
      ],
      runs: [],
    };
    const renderer = await draw(TASK, listed([]), false, state, handed);
    expect(byId(renderer, "task-handed-over-files")).toHaveLength(1);
    expect(texts(renderer)).not.toContain("No files yet");
  });

  const uncheckedLine = (renderer: ReactTestRenderer) =>
    byId(renderer, "task-files-unchecked").map(textOf);

  it.each([
    [1, "1 file couldn't be checked."],
    [3, "3 files couldn't be checked."],
  ])(
    "#6063: with every file unchecked (%i), the page says how many and offers Refresh, not No files yet",
    async (count, words) => {
      const renderer = await draw(TASK, listed([], count), true);
      expect(uncheckedLine(renderer)).toEqual([words]);
      expect(texts(renderer)).not.toContain("No files yet");
      expect(fileRows(renderer)).toEqual([]);
      expect(buttons(renderer).some((label) => label?.startsWith("Sort"))).toBe(false);
      // Refresh asks again; once they could all be checked, the line goes.
      renderer.send.mockImplementationOnce(listed([{ name: "a.txt", updatedAt: 1 }]));
      const refresh = renderer.root.find(
        (node) =>
          (node.type as unknown) === "Pressable" && node.props.accessibilityLabel === "Refresh",
      );
      await act(async () => refresh.props.onPress({ nativeEvent: {} }));
      await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
      expect(fileRows(renderer)).toHaveLength(1);
      expect(uncheckedLine(renderer)).toEqual([]);
    },
  );

  it("#6063: with some files unchecked, the page counts them beside the files it lists", async () => {
    const files = [
      { name: "a.txt", updatedAt: 1 },
      { name: "z.txt", updatedAt: 5 },
    ];
    const renderer = await draw(TASK, listed(files, 2), true);
    expect(fileRows(renderer)).toHaveLength(2);
    expect(uncheckedLine(renderer)).toEqual(["2 files couldn't be checked."]);
    expect(texts(renderer)).not.toContain("No files yet");
  });

  it("#6063: with files handed over and the rest unchecked, the page shows both", async () => {
    const handed = {
      items: [
        {
          id: "reply",
          timestamp: 1,
          files: [{ artifactId: "map", name: "Map.pdf", mimeType: "application/pdf", size: 3 }],
        },
      ],
      runs: [],
    };
    const renderer = await draw(TASK, listed([], 1), true, state, handed);
    expect(byId(renderer, "task-handed-over-files")).toHaveLength(1);
    expect(uncheckedLine(renderer)).toEqual(["1 file couldn't be checked."]);
  });

  it("#6063: with nothing unchecked, or an engine that doesn't say, the page has no such line", async () => {
    for (const count of [undefined, 0]) {
      const empty = await draw(TASK, listed([], count), true);
      expect(texts(empty)).toContain("No files yet");
      expect(uncheckedLine(empty)).toEqual([]);
      expect(buttons(empty)).not.toContain("Refresh");
      const some = await draw(TASK, listed([{ name: "a.txt", updatedAt: 1 }], count), true);
      expect(fileRows(some)).toHaveLength(1);
      expect(uncheckedLine(some)).toEqual([]);
    }
  });

  it("F-448: with no files and the connection gone, still says when the list was last checked, with no sort or Refresh (#2432)", async () => {
    const renderer = await draw(TASK, listed([]), false);
    await renderer.redraw({
      ...state,
      connection: { ...state.connection, status: "disconnected", connectedAt: null },
    });
    expect(texts(renderer)).toContain("No files yet");
    expect(texts(renderer).some((text) => text.startsWith("Last checked "))).toBe(true);
    expect(buttons(renderer).some((label) => label?.startsWith("Sort"))).toBe(false);
    expect(buttons(renderer)).not.toContain("Refresh");
    // No empty row of controls leaves a gap above the line.
    expect(byId(renderer, "task-files-controls")).toEqual([]);
  });

  it("F-448: with no files, still offers Refresh once commands ran since the check (#2432)", async () => {
    const commanded = {
      items: [],
      runs: [
        {
          steps: [
            { kind: "tool", toolName: "exec", commandBearing: true, startedAt: 3, endedAt: 4 },
          ],
        },
      ],
    };
    const renderer = await draw(TASK, listed([]), false, state, commanded);
    expect(texts(renderer)).toContain("Commands ran since then. Refresh to see what they changed.");
    expect(buttons(renderer)).toContain("Refresh");
    expect(buttons(renderer).some((label) => label?.startsWith("Sort"))).toBe(false);
  });

  /** A task whose one command step ran over these times; the listing says it was checked at 2. */
  const commandAt = (startedAt: number | null, endedAt: number | null) => ({
    items: [],
    runs: [{ steps: [{ kind: "tool", toolName: "exec", status: "done", startedAt, endedAt }] }],
  });

  it("F-448: with no files, a command that started before the check and ended after it still offers Refresh (#2432)", async () => {
    const renderer = await draw(TASK, listed([]), false, state, commandAt(1, 3));
    expect(texts(renderer)).toContain("Commands ran since then. Refresh to see what they changed.");
    expect(buttons(renderer)).toContain("Refresh");
    // Checked after it ended: nothing since.
    const settled = await draw(TASK, listed([]), false, state, commandAt(1, 1.5));
    expect(buttons(settled)).not.toContain("Refresh");
  });

  it("F-448: on the engine, a command with no time keeps Refresh on an empty list, with no line it can't back (#2504)", async () => {
    const renderer = await draw(TASK, listed([]), true, state, commandAt(null, null));
    expect(buttons(renderer)).toContain("Refresh");
    expect(texts(renderer).some((text) => text.startsWith("Commands ran since then"))).toBe(false);
    expect(buttons(renderer).some((label) => label?.startsWith("Sort"))).toBe(false);
  });

  it("F-446: with files, Sort says its order and its menu sorts by name and back by modified time (#2432)", async () => {
    const renderer = await draw(
      TASK,
      listed([
        { name: "a.txt", updatedAt: 1 },
        { name: "z.txt", updatedAt: 5 },
      ]),
      false,
    );
    expect(buttons(renderer)).toContain("Refresh");
    expect(fileRows(renderer).join()).toMatch(/^z\.txt.*,a\.txt/);
    const choose = async (option: string) => {
      const sort = renderer.root.find(
        (node) =>
          (node.type as unknown) === "Pressable" &&
          String(node.props.accessibilityLabel).startsWith("Sort: "),
      );
      await act(async () => sort.props.onPress({ nativeEvent: {} }));
      const sheet = sheets.at(-1)!;
      expect(sheet.options).toEqual(["Name", "Modified, newest first", "Cancel"]);
      await act(async () => sheet.choose(sheet.options.indexOf(option)));
    };
    expect(buttons(renderer)).toContain("Sort: Modified, newest first");
    await choose("Name");
    expect(buttons(renderer)).toContain("Sort: Name");
    expect(fileRows(renderer).join()).toMatch(/^a\.txt.*,z\.txt/);
    await choose("Cancel");
    expect(fileRows(renderer).join()).toMatch(/^a\.txt.*,z\.txt/);
    await choose("Modified, newest first");
    expect(buttons(renderer)).toContain("Sort: Modified, newest first");
    expect(fileRows(renderer).join()).toMatch(/^z\.txt.*,a\.txt/);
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

  it.each(["task", "bot"] as const)(
    "#1649: a pushed %s Model page has only the bar's Back; beside the list on the open Duo it keeps its own",
    async (model) => {
      const setOptions = vi.fn();
      const bar = { setOptions, holdBack: vi.fn() };
      const pushed = await draw(TASK, listed([]), true, state, undefined, undefined, BOT, {
        model,
        bar,
      });
      expect(byId(pushed, `${model}-model-page`)).toHaveLength(1);
      expect(setOptions).toHaveBeenLastCalledWith(
        expect.objectContaining({ headerBackTitle: "Water the beds" }),
      );
      expect(byId(pushed, "back")).toEqual([]);
      const beside = await draw(TASK, listed([]), true, state, undefined, undefined, BOT, {
        model,
      });
      expect(byId(beside, `${model}-model-page`)).toHaveLength(1);
      expect(buttons(beside)).toContain("Back to task info");
    },
  );
});

it("#9019: a long bot and computer name in the bar stays clear of the buttons beside it", async () => {
  const setOptions = vi.fn<NavBarScreenValue["setOptions"]>();
  const titleView = createElement("Pill");
  let renderer: ReactTestRenderer;
  await act(async () => {
    renderer = create(
      createElement(
        NavBarScreen.Provider,
        { value: { setOptions, holdBack: () => {} } },
        createElement(NavBar, { title: "Ada", titleView }),
      ),
    );
  });
  const { headerTitle } = setOptions.mock.lastCall![0];
  if (typeof headerTitle !== "function") throw new Error("no title view");
  await act(async () => renderer.update(headerTitle({ children: "Ada" }) as never));
  // The window is 390 points wide, and a button takes 72 on each side.
  const [frame] = renderer!.root.findAll((node) => String(node.type) === "View");
  expect(frame!.props.style).toEqual({ maxWidth: 246 });
  expect(frame!.findAll((node) => String(node.type) === "Pill")).toHaveLength(1);
});

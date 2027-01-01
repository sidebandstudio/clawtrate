// #3227: a page a bot published with render_page runs in the iPhone chat. Which file gets the
// live page, the WebView's locks and the shape of what it may send back, and Expand, which
// shows the same running WebView in the native slot so the page keeps its state. The page
// running, its touch controls and the slot itself are checked on the Simulator
// (simulator/ios.test.ts, "#3227:"). #4229: a page the bot revised is drawn in the earlier one's
// place, by the desktop's rules (packages/ui/src/work/page-edits.ts).

import {
  PAGE_CHANGED,
  createStore,
  initialState,
  type AppRecordsPage,
  type AppSummary,
  type ChatFile,
  type BridgeCommand,
  type ClawtrateState,
  type Task,
} from "@clawtrate/core";
import { createElement } from "react";
import { Alert } from "react-native";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { AppPages, AppSlot } from "../src/components/AppPages.tsx";
import AppFrame from "../src/components/AppFrame.tsx";
import { createOpenApps } from "../src/open-apps.ts";
import type { Runtime } from "../src/runtime.ts";
import { deferred, memoryStorage } from "./fixtures/waits.ts";
import { isInteractivePage } from "../src/presentation/bot-files.ts";
import { ShowPageContext } from "../src/file-links.ts";
import InteractivePage, { PAGE_WORDS } from "../src/components/InteractivePage.tsx";
import { refuseNavigation } from "../src/components/PageWebView.tsx";
import { PAGE_EDIT_WORDS } from "../../../packages/ui/src/work/page-edits.ts";

const web = vi.hoisted(() => ({ mounts: 0, unmounts: 0, injected: [] as string[], reloads: 0 }));
// The conversation the pages are in, the versions read, their bytes when not their own id's, and
// those that can't be read. A name with the token in it shows it scrubbed.
const chat = vi.hoisted(() => {
  let state = { transcripts: {} as Record<string, { items: unknown[] }> };
  const listeners = new Set<() => void>();
  return {
    read: [] as string[],
    contents: new Map<string, string>(),
    unreadable: new Set<string>(),
    redact: (text: string) => text.replaceAll("tok-example-123", "•••"),
    get: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    set(items: unknown[]) {
      state = { transcripts: { "task-1": { items } } };
      listeners.forEach((listener) => listener());
    },
  };
});
vi.mock("clawtrate-page-host", () => ({ default: "<!doctype html><title>host</title>" }));
vi.mock("expo", () => ({ requireNativeView: () => "Slot" }));
vi.mock("react-native-webview", async () => {
  const { createElement, forwardRef, useEffect, useImperativeHandle } = await import("react");
  return {
    default: forwardRef((props: object, ref) => {
      useImperativeHandle(ref, () => ({
        injectJavaScript: (code: string) => web.injected.push(code),
        reload: () => web.reloads++,
      }));
      useEffect(() => {
        web.mounts++;
        return () => {
          web.unmounts++;
        };
      }, []);
      return createElement("WebView", props);
    }),
  };
});
vi.mock("../src/bot-files.ts", () => ({
  readBotFile: async (...[, , , , id]: [unknown, unknown, unknown, unknown, string]) => {
    chat.read.push(id);
    return chat.unreadable.has(id)
      ? { status: "failed", message: "Couldn't read it.", retryable: true }
      : {
          status: "content",
          bytes: new TextEncoder().encode(chat.contents.get(id) ?? `<p>${id}</p>`),
        };
  },
}));
const store = createStore<ClawtrateState>({
  ...initialState,
  apps: ["counter", "saved"].map((id) => ({ id, changed: 0 }) as AppSummary),
  connection: {
    ...initialState.connection,
    status: "connected" as const,
    canManage: true,
    gatewayId: "engine",
    target: 1,
  },
});
const client = { store };
const send = vi.fn(async (command: BridgeCommand) => {
  if (command.type === "readApp" && command.appId === "saved")
    return { values: [["name", "Pear"]] };
  if (command.type === "writeApp") return { outcome: "taken" };
  if (command.type === "readAppSource")
    return { source: "<p>Start</p>", n: command.n, collections: [] };
  if (command.type === "readAppRecords")
    return { records: [], next: null, changed: 0 } as AppRecordsPage;
  if (command.type === "readAppChanges") return { records: [], removed: [], changed: 0 };
  return {};
});
const runtime = {
  redact: chat.redact,
  client,
  send,
  openApps: createOpenApps(memoryStorage(), client, send as Runtime["send"]),
};
vi.mock("../src/runtime.ts", async () => {
  const { useSyncExternalStore } = await import("react");
  return {
    useRuntime: () => runtime,
    useClawtrateState: () => ({
      ...store.get(),
      ...useSyncExternalStore(chat.subscribe, chat.get),
    }),
  };
});
vi.mock("react-native-keyboard-controller", () => ({ useKeyboardState: () => false }));
vi.mock("../src/presentation/document-previews.ts", () => ({ samePreviewConnection: () => true }));
vi.mock("../src/theme/index.ts", async (load) => ({
  ...(await load<object>()),
  useTheme: () => ({
    c: { bg: "#000", text: "#fff", "text-muted": "#aaa", accent: "#3ec", border: "#333" },
    scheme: "dark",
  }),
  S: {},
}));
vi.mock("../src/components/AppCard.tsx", () => ({ AppCard: "AppCard" }));
vi.mock("../src/components/ScreenFrame.tsx", () => ({
  useScreenInsets: () => ({ bottom: 20 }),
  ScreenFrame: "ScreenFrame",
  ClockRow: "ClockRow",
}));
vi.mock("../src/components/ui.tsx", () => ({ Button: "Button", Txt: "Txt", SHEET_TURNS: [] }));
const memory = vi.hoisted(() => ({ fontScale: 1, warn: null as (() => void) | null }));
vi.mock("react-native", () => ({
  Alert: { alert: vi.fn() },
  AppState: {
    addEventListener: (_: string, warn: () => void) => {
      memory.warn = warn;
      return {
        remove: () => {
          memory.warn = null;
        },
      };
    },
  },
  ScrollView: "ScrollView",
  AccessibilityInfo: { announceForAccessibility: () => {} },
  ActivityIndicator: "ActivityIndicator",
  useWindowDimensions: () => memory,
  Modal: "Modal",
  View: "View",
}));

const renders: ReactTestRenderer[] = [];
afterEach(async () => {
  await act(() => renders.splice(0).forEach((drawn) => drawn.unmount()));
  Object.assign(web, { mounts: 0, unmounts: 0, injected: [], reloads: 0 });
  memory.fontScale = 1;
  send.mockClear();
  chat.read = [];
  chat.unreadable.clear();
  chat.contents.clear();
  chat.set([]);
});

const PAGE: ChatFile & { artifactId: string } = {
  artifactId: "file-1",
  name: "Counter.html",
  mimeType: "application/vnd.clawtrate.page",
  sizeBytes: 300,
};

/** A version of the page: `updates` names the one it revises. */
const version = (artifactId: string, updates?: string): ChatFile & { artifactId: string } => ({
  ...PAGE,
  artifactId,
  ...(updates === undefined ? {} : { updates }),
});
const items = (...files: ChatFile[]) =>
  files.map((file, n) => ({ id: `item-${n}`, role: "assistant", blocks: [], files: [file] }));
/** What the WebView is handed to draw a version: its bytes as read, its title and its id. */
const opened = (id: string, title = "Counter", bytes = `<p>${id}</p>`) =>
  `window.page?.open(${JSON.stringify({ source: btoa(bytes), title, version: id })}); true;`;
const opens = () => web.injected.filter((code) => code.startsWith("window.page?.open("));
/** The version the WebView was last handed, which the host names in all its frame says. */
const lastOpened = (): string | undefined => {
  const code = opens().at(-1);
  return code && JSON.parse(code.slice("window.page?.open(".length, -"); true;".length)).version;
};

async function mount(
  file = PAGE,
  {
    onSave = () => {},
    onShow = () => {},
  }: {
    onSave?: (file: ChatFile) => void;
    onShow?: (page: string, title: string) => void;
  } = {},
) {
  let drawn: ReactTestRenderer;
  await act(async () => {
    drawn = create(
      createElement(
        ShowPageContext.Provider,
        { value: onShow },
        createElement(InteractivePage, {
          taskKey: "task-1",
          file,
          drawnOn: { gatewayId: "engine", target: 1, connectedAt: 1 } as never,
          onScreen: true,
          onSave,
          saving: false,
          note: null,
        }),
      ),
    );
    renders.push(drawn);
  });
  return controls(drawn!);
}

function controls(drawn: ReactTestRenderer) {
  const view = () => drawn.root.find((node) => String(node.type) === "WebView");
  const say = (data: object, url = "about:blank") =>
    act(async () =>
      view().props.onMessage({
        nativeEvent: { url, data: JSON.stringify({ version: lastOpened(), ...data }) },
      }),
    );
  const button = (id: string) => drawn.root.findByProps({ testID: id });
  const height = () => button("interactive-page-box").props.style.height;
  return { drawn, view, say, button, height };
}

it("#3227: a page published with render_page runs in place, and every other file keeps its row", () => {
  expect(isInteractivePage(PAGE)).toBe(true);
  // A plain HTML file keeps its file row and the ordinary preview's rules.
  expect(isInteractivePage({ ...PAGE, mimeType: "text/html" })).toBe(false);
  expect(isInteractivePage({ ...PAGE, mimeType: "text/plain" })).toBe(false);
  // A page whose bytes the engine didn't keep has nothing to run.
  expect(isInteractivePage({ ...PAGE, artifactId: null })).toBe(false);
});

it("#3227: the page's WebView goes nowhere, keeps nothing, and hears only the page's height", async () => {
  const { view, say, height } = await mount();
  const props = view().props;
  expect(props.source).toEqual({ html: "<!doctype html><title>host</title>" });
  // Every address reaches the handler, so none is handed to the system to open.
  expect(props.originWhitelist).toEqual(["*"]);
  expect(props.onShouldStartLoadWithRequest).toBe(refuseNavigation);
  expect(props).toMatchObject({
    allowFileAccess: false,
    allowFileAccessFromFileURLs: false,
    allowUniversalAccessFromFileURLs: false,
    javaScriptCanOpenWindowsAutomatically: false,
    setSupportMultipleWindows: false,
    allowsLinkPreview: false,
    dataDetectorTypes: "none",
    incognito: true,
    cacheEnabled: false,
    scrollEnabled: false,
  });
  expect(props.injectedJavaScript).toBeUndefined();
  expect(props.injectedJavaScriptBeforeContentLoaded).toBeUndefined();
  const asks = (url: string) => refuseNavigation({ url } as never);
  expect(asks("about:blank")).toBe(true);
  expect(asks("about:srcdoc")).toBe(true);
  for (const url of [
    "https://example.com/",
    "http://127.0.0.1:5341/",
    "file:///etc/hosts",
    "data:text/html,hi",
    "blob:null/1",
    "javascript:alert(1)",
    "clawtrate://file/x",
    "tel:123",
  ])
    expect(asks(url), url).toBe(false);

  // The page is handed over once the host is ready, as data, with its colours after it.
  await say({ ready: true });
  expect(web.injected[0]).toBe(opened("file-1", "Counter"));
  expect(web.injected[1]).toContain('window.page?.look(true,{"--background":"#000"');
  // Its height sizes the WebView; nothing else it says does anything, nor anything its frame says.
  await say({ height: 333 });
  expect(height()).toBe(333);
  await say({ height: 99999 });
  expect(height()).toBe(16000);
  await say({ height: 120 }, "about:srcdoc");
  await say({ height: "40" });
  await say({ open: "https://example.com/" });
  expect(height()).toBe(16000);
  expect(web.injected).toHaveLength(2);
});

it("#4885: a page holds 240 points while it loads, then takes the height it reports", async () => {
  const { say, height, button } = await mount();
  expect(height()).toBe(240);
  expect(button("interactive-page-box").props.style.opacity).toBe(0);
  await say({ ready: true });
  expect(height()).toBe(240);
  await say({ height: 183 });
  expect(height()).toBe(183);
  expect(button("interactive-page-box").props.style.opacity).toBe(1);
  await say({ height: 900 });
  expect(height()).toBe(900);
});

it("#9132: large text puts the title above wrapping tools for both Expand and Close", async () => {
  memory.fontScale = 3.571;
  const { say, button } = await mount();
  await say({ ready: true });
  await say({ height: 240 });
  for (const action of ["expand", "close"]) {
    const control = button("interactive-page-" + action);
    const tools = control.parent!;
    expect(tools.props.style.flexWrap).toBe("wrap");
    expect(tools.findByProps({ children: "Counter" }).props.style.width).toBe("100%");
    await act(async () => control.props.onPress({ nativeEvent: {} }));
  }
});

it("#3227: Expand shows the same running page full screen, and Close brings it back as it was", async () => {
  const { drawn, view, say, button } = await mount();
  await say({ ready: true });
  await say({ height: 240 });
  const id = view().props.testID;
  expect(id).toMatch(/^interactive-page-web-/);
  expect(drawn.root.findAll((node) => String(node.type) === "Modal")).toHaveLength(0);

  await act(async () => button("interactive-page-expand").props.onPress({ nativeEvent: {} }));
  // The slot borrows this very WebView, by its testID: nothing new is mounted or opened.
  const slot = drawn.root.find((node) => String(node.type) === "Slot");
  expect(slot.props.page).toBe(id);
  expect(view().props.testID).toBe(id);
  expect(view().props.scrollEnabled).toBe(true);
  expect(button("interactive-page-close").props.spoken).toBe("Close Counter");

  await act(async () => button("interactive-page-close").props.onPress({ nativeEvent: {} }));
  expect(drawn.root.findAll((node) => String(node.type) === "Slot")).toHaveLength(0);
  expect(view().props.scrollEnabled).toBe(false);
  expect({ mounts: web.mounts, unmounts: web.unmounts }).toEqual({ mounts: 1, unmounts: 0 });
  expect(web.injected.filter((code) => code.includes(".open("))).toHaveLength(1);

  // Restart starts the page over in the same WebView.
  await act(async () => button("interactive-page-restart").props.onPress({ nativeEvent: {} }));
  expect(web.injected.at(-1)).toBe("window.page?.restart(); true;");
  expect(web.mounts).toBe(1);
});

it("#3227: a page that stops says so, closes its full screen, and can be tried again", async () => {
  const { drawn, say, button, height } = await mount();
  await say({ ready: true });
  await say({ height: 240 });
  await act(async () => button("interactive-page-expand").props.onPress({ nativeEvent: {} }));
  await say({ error: true });
  expect(drawn.root.findAll((node) => String(node.type) === "Modal")).toHaveLength(0);
  expect(button("interactive-page-failed").props.children).toBe(PAGE_WORDS.stopped);
  expect(height()).toBe(0);
  await act(async () => button("interactive-page-retry").props.onPress({ nativeEvent: {} }));
  expect(web.reloads).toBe(1);
  expect(drawn.root.findAllByProps({ testID: "interactive-page-failed" })).toHaveLength(0);
});

it("#4288: a page held past the limit says it hasn't started yet, and is shown once it starts", async () => {
  vi.useFakeTimers();
  try {
    const { button, say, height, drawn } = await mount();
    const notes = () =>
      drawn.root.findAllByProps({ testID: "interactive-page-failed" }).map((n) => n.props.children);
    await say({ ready: true });
    expect(button("interactive-page-expand").props.disabled).toBe(true);
    await act(async () => void vi.advanceTimersByTime(10_000));
    expect(notes()).toEqual([PAGE_WORDS.notYet]);
    // Still starting in its place, in the same WebView.
    expect(height()).toBe(240);
    expect({ mounts: web.mounts, unmounts: web.unmounts }).toEqual({ mounts: 1, unmounts: 0 });

    // Try again loads it afresh, with its full time again.
    await act(async () => button("interactive-page-retry").props.onPress({ nativeEvent: {} }));
    expect(web.reloads).toBe(1);
    expect(notes()).toEqual([]);
    await say({ ready: true });
    await act(async () => void vi.advanceTimersByTime(10_000));
    expect(notes()).toEqual([PAGE_WORDS.notYet]);

    await say({ height: 300 });
    expect(notes()).toEqual([]);
    expect(drawn.root.findAllByProps({ testID: "interactive-page-loading" })).toHaveLength(0);
    expect(height()).toBe(300);
    expect(button("interactive-page-box").props.style.opacity).toBe(1);
    expect(button("interactive-page-expand").props.disabled).toBe(false);
  } finally {
    vi.useRealTimers();
  }
});

it("#4229: a page and two revisions of it, one after the other, are drawn as one page, the last, where the first was", async () => {
  const [first, second, third] = [
    version("budget-1"),
    version("budget-2", "budget-1"),
    version("budget-3", "budget-2"),
  ];
  const saved: ChatFile[] = [];
  const shown: [string, string][] = [];
  const show = (page: string, title: string) => void shown.push([page, title]);
  chat.set(items(first));
  const page = await mount(first, { onSave: (file) => saved.push(file) });
  await page.say({ ready: true });
  await page.say({ height: 240 });
  await page.say({ started: true });

  await act(async () => chat.set(items(first, second)));
  const two = await mount(second, { onShow: show });
  // Its message says nothing until it has started in the page's place.
  expect(two.drawn.toJSON()).toBeNull();
  await page.say({ height: 300 });
  await page.say({ started: true });
  const said = (row: typeof two) =>
    row.button("interactive-page-revised").findByType("Txt" as never).props.children;
  expect(said(two)).toBe("Revised “Counter” in place.");
  await act(async () => two.button("interactive-page-show").props.onPress({ nativeEvent: {} }));
  expect(shown).toEqual([["budget-1", "Counter"]]);

  await act(async () => chat.set(items(first, second, third)));
  const three = await mount(third, { onShow: show });
  await page.say({ started: true });
  expect(said(three)).toBe(PAGE_EDIT_WORDS.revisedHere("Counter"));

  // One page, in the first one's place and its WebView, each version drawn there in turn.
  expect(opens()).toEqual([opened("budget-1"), opened("budget-2"), opened("budget-3")]);
  expect({ mounts: web.mounts, unmounts: web.unmounts }).toEqual({ mounts: 1, unmounts: 0 });
  for (const row of [two, three])
    expect(row.drawn.root.findAllByProps({ testID: "interactive-page" })).toHaveLength(0);
  // Save saves the version drawn.
  await act(async () => page.button("interactive-page-save").props.onPress({ nativeEvent: {} }));
  expect(saved.map((file) => file.artifactId)).toEqual(["budget-3"]);
});

it("#4229: a revision that doesn't start leaves the version before it, and says so", async () => {
  const [first, second] = [version("study-1"), version("study-2", "study-1")];
  chat.set(items(first));
  const page = await mount(first);
  await page.say({ ready: true });
  await page.say({ height: 240 });
  await page.say({ started: true });
  await act(async () => chat.set(items(first, second)));
  const row = await mount(second);
  await page.say({ error: true });

  // The version before it is drawn again, from what was read, in the same WebView.
  expect(opens()).toEqual([opened("study-1"), opened("study-2"), opened("study-1")]);
  expect(chat.read).toEqual(["study-1", "study-2"]);
  expect(web.mounts).toBe(1);
  expect(page.button("interactive-page-not-started").props.children).toBe(
    "The revised page didn't start. This is the last version that worked.",
  );
  expect(page.drawn.root.findAllByProps({ testID: "interactive-page-failed" })).toHaveLength(0);
  expect(row.drawn.toJSON()).toBeNull();
});

it("#4229: a revision that hasn't drawn in ten seconds gives way to the version before it", async () => {
  vi.useFakeTimers();
  try {
    const [first, second] = [version("quiz-1"), version("quiz-2", "quiz-1")];
    chat.set(items(first));
    const page = await mount(first);
    await page.say({ ready: true });
    await page.say({ height: 240 });
    await page.say({ started: true });
    await act(async () => chat.set(items(first, second)));
    await act(async () => void vi.advanceTimersByTime(9_999));
    expect(opens()).toEqual([opened("quiz-1"), opened("quiz-2")]);
    await act(async () => void vi.advanceTimersByTime(1));
    expect(opens()).toEqual([opened("quiz-1"), opened("quiz-2"), opened("quiz-1")]);
    expect(page.button("interactive-page-not-started").props.children).toBe(
      PAGE_EDIT_WORDS.notStarted,
    );
    // Not the note of a first version still starting.
    expect(page.drawn.root.findAllByProps({ testID: "interactive-page-failed" })).toHaveLength(0);
  } finally {
    vi.useRealTimers();
  }
});

it("#4229: a revision that can't be read leaves the version before it drawn, says why, and Try again puts it in place", async () => {
  const [first, second] = [version("plan-1"), version("plan-2", "plan-1")];
  chat.unreadable.add("plan-2");
  chat.set(items(first));
  const page = await mount(first);
  await page.say({ ready: true });
  await page.say({ height: 300 });
  await page.say({ started: true });
  await act(async () => chat.set(items(first, second)));

  expect(opens()).toEqual([opened("plan-1")]);
  expect(page.height()).toBe(300);
  expect(page.button("interactive-page-failed").props.children).toBe("Couldn't read it.");
  chat.unreadable.clear();
  await act(async () => page.button("interactive-page-retry").props.onPress({ nativeEvent: {} }));
  expect(opens()).toEqual([opened("plan-1"), opened("plan-2")]);
  expect(page.drawn.root.findAllByProps({ testID: "interactive-page-failed" })).toHaveLength(0);
});

it("#4229: two pages that don't revise each other are each drawn, as before", async () => {
  const [one, other] = [version("notes-1"), { ...version("chart-1"), name: "Chart.html" }];
  chat.set(items(one, other));
  const pages = [await mount(one), await mount(other)];
  for (const page of pages) await page.say({ ready: true });
  expect([...chat.read].sort()).toEqual(["chart-1", "notes-1"]);
  expect(opens().sort()).toEqual([opened("chart-1", "Chart"), opened("notes-1")].sort());
  expect(web.mounts).toBe(2);
  for (const page of pages)
    expect(page.drawn.root.findAllByProps({ testID: "interactive-page-revised" })).toHaveLength(0);
});

it("#4229: what a replaced version says late is never taken as the revision's", async () => {
  const [first, second] = [version("trip-1"), version("trip-2", "trip-1")];
  chat.set(items(first));
  const page = await mount(first);
  await page.say({ ready: true });
  await page.say({ height: 300 });
  await page.say({ started: true });
  await act(async () => chat.set(items(first, second)));
  const row = await mount(second);

  // The first version's frame spoke before it was replaced; its words arrive after.
  await page.say({ started: true, version: "trip-1" });
  await page.say({ error: true, version: "trip-1" });
  await page.say({ height: 500, version: "trip-1" });
  expect(row.drawn.toJSON()).toBeNull();
  expect(opens()).toEqual([opened("trip-1"), opened("trip-2")]);
  expect(page.button("interactive-page-loading").props.children).toBe(PAGE_WORDS.loading);
  expect(page.height()).toBe(300);

  await page.say({ started: true });
  expect(row.button("interactive-page-revised")).toBeTruthy();
});

it("#4229: a revision with the same bytes and name as the version before it is still drawn in its place, and says so", async () => {
  const [first, second] = [version("same-1"), version("same-2", "same-1")];
  chat.contents.set("same-1", "<p>same</p>").set("same-2", "<p>same</p>");
  chat.set(items(first));
  const page = await mount(first);
  await page.say({ ready: true });
  await page.say({ started: true });
  await act(async () => chat.set(items(first, second)));
  const row = await mount(second);

  expect(opens()).toEqual([
    opened("same-1", "Counter", "<p>same</p>"),
    opened("same-2", "Counter", "<p>same</p>"),
  ]);
  await page.say({ started: true });
  expect(row.button("interactive-page-revised")).toBeTruthy();
});

it("#4229: a page's name shows with the credentials this host holds scrubbed out, on every version", async () => {
  const secret = { ...version("key-2", "key-1"), name: "Keys tok-example-123.html" };
  chat.set(items(version("key-1"), secret));
  const page = await mount(version("key-1"));
  await page.say({ ready: true });
  await page.say({ started: true });

  expect(opens()).toEqual([opened("key-2", "Keys •••")]);
  expect(page.button("interactive-page").props.accessibilityLabel).toBe("Keys •••");
  expect(page.button("interactive-page-save").props.spoken).toBe("Save Keys •••.html");
  const row = await mount(secret);
  expect(row.button("interactive-page-revised").findByType("Txt" as never).props.children).toBe(
    "Revised “Keys •••” in place.",
  );
  expect(JSON.stringify(page.drawn.toJSON()) + JSON.stringify(row.drawn.toJSON())).not.toContain(
    "tok-example",
  );
});

it("#4229: after iOS ends the page's process, the next revision loads the page anew and starts there", async () => {
  vi.useFakeTimers();
  try {
    const [first, second] = [version("ended-1"), version("ended-2", "ended-1")];
    chat.set(items(first));
    const page = await mount(first);
    await page.say({ ready: true });
    await page.say({ height: 240 });
    await page.say({ started: true });
    await act(async () => page.view().props.onContentProcessDidTerminate());
    expect(page.button("interactive-page-failed").props.children).toBe(PAGE_WORDS.stopped);

    await act(async () => chat.set(items(first, second)));
    const row = await mount(second);
    // Nothing goes to the page that is gone, and the revision isn't timed while it loads anew.
    expect(web.reloads).toBe(1);
    await act(async () => void vi.advanceTimersByTime(10_000));
    expect(opens()).toEqual([opened("ended-1")]);
    await page.say({ ready: true });
    expect(opens()).toEqual([opened("ended-1"), opened("ended-2")]);
    await page.say({ started: true });
    expect(row.button("interactive-page-revised")).toBeTruthy();
  } finally {
    vi.useRealTimers();
  }
});

it("#4229: a revision that was only slow is tried again when its chat is opened again", async () => {
  vi.useFakeTimers();
  try {
    const [first, second] = [version("again-1"), version("again-2", "again-1")];
    chat.set(items(first));
    const before = await mount(first);
    await before.say({ ready: true });
    await before.say({ height: 240 });
    await before.say({ started: true });
    await act(async () => chat.set(items(first, second)));
    await act(async () => void vi.advanceTimersByTime(10_000));
    expect(opens().at(-1)).toBe(opened("again-1"));

    // The chat is closed, then opened again.
    await act(async () => renders.splice(0).forEach((drawn) => drawn.unmount()));
    web.injected = [];
    const page = await mount(first);
    const row = await mount(second);
    await page.say({ ready: true });
    expect(opens()).toEqual([opened("again-2")]);
    await page.say({ started: true });
    expect(row.button("interactive-page-revised")).toBeTruthy();
  } finally {
    vi.useRealTimers();
  }
});

it("#6634: Save as app takes the current values from the displayed page", async () => {
  const { say, button } = await mount();
  await say({ ready: true });
  await say({ started: true });
  await say({ height: 200, controls: true });
  await act(async () => button("interactive-page-save-app").props.onPress({ nativeEvent: {} }));
  expect(web.injected.at(-1)).toBe("window.page?.keep(); true;");
  expect(send).not.toHaveBeenCalled();
  await say({ kept: [["count", "2"]] });
  expect(send).toHaveBeenCalledWith({
    type: "savePageAsApp",
    key: "task-1",
    artifactId: PAGE.artifactId,
    values: [["count", "2"]],
    stamp: { gatewayId: "engine", target: 1 },
  });
});

it("#6634: Save as app stays out of a chat the person can only read", async () => {
  const state = store.get();
  store.set({ ...state, tasksByBot: { fern: [{ key: "task-1", cantWrite: true } as Task] } });
  try {
    const { say, drawn } = await mount();
    await say({ ready: true });
    await say({ started: true });
    await say({ height: 200, controls: true });
    expect(drawn.root.findAllByProps({ testID: "interactive-page-save-app" })).toHaveLength(0);
  } finally {
    store.set(state);
  }
});

async function recentApps(id = "counter") {
  const state = store.get();
  const apps = ["counter", "saved", "other"].map(
    (id) => ({ id, name: id, changed: 0, version: 2 }) as AppSummary,
  );
  store.set({ ...state, apps });
  onTestFinished(() => {
    store.set(state);
  });
  const screen = (id: string | null) =>
    createElement(AppPages, {
      apps,
      children:
        id &&
        createElement(AppSlot, { key: id, app: apps.find((a) => a.id === id)!, covered: false }),
    });
  await act(async () => {
    renders.push(create(screen(id)));
  });
  const root = renders[0]!;
  const open = async (id: string | null) => act(async () => root.update(screen(id)));
  const views = () => root.root.findAll((node) => String(node.type) === "WebView");
  return { apps, open, views, ...controls(root) };
}

it.each(["records", "started"])(
  "#6634: a measured app waits for its last records or startup (%s)",
  async (first) => {
    const last = deferred<void>();
    const usual = send.getMockImplementation()!;
    await send.withImplementation(
      async (cmd) => {
        if (cmd.type === "readAppRecords") {
          if (cmd.after === undefined) return { records: [], next: "more", changed: 0 };
          await last.promise;
        }
        return usual(cmd);
      },
      async () => {
        const { say, button } = await recentApps();
        await say({ ready: true });
        await say({ opened: true });
        await say({ height: 240, controls: true });
        const opacity = () => button("app-page").props.style.at(-1).opacity;
        expect.soft(opacity()).toBe(0);
        if (first === "started") {
          await say({ started: true });
          expect(opacity()).toBe(1);
        }
        await act(async () => last.resolve());
        expect(opacity()).toBe(1);
      },
    );
  },
);

it("#6634: an entry sent before Back can finish but another sent afterwards drops the page", async () => {
  const { open, say, views } = await recentApps();
  await say({ ready: true });
  await say({ opened: true });
  const entry = (n: number) => ({
    appWrite: { n, ops: [{ op: "add", collection: "sets", values: { reps: n } }] },
  });
  const done = deferred<void>();
  const usual = send.getMockImplementation()!;
  await send.withImplementation(
    async (cmd) => {
      if (cmd.type === "writeApp") await done.promise;
      return usual(cmd);
    },
    async () => {
      await open(null);
      await say({ ...entry(1), sent: Date.now() - 100 });
      expect(views()).toHaveLength(1);
      await say(entry(2));
      await act(async () => done.resolve());
    },
  );
  expect(views()).toHaveLength(0);
  expect(send.mock.calls.filter(([cmd]) => cmd.type === "writeApp")).toHaveLength(1);
  expect(web.injected.some((code) => code.includes('"appReply"'))).toBe(false);
});

it.each([null, { error: true }, { kept: [["name", "Changed"]] }])(
  "#6634: a parked page that stops or changes a saved value is dropped (%j)",
  async (message) => {
    const { open, say, views } = await recentApps("saved");
    await say({ ready: true });
    await say({ opened: true });
    await say({ started: true });
    await open(null);
    if (message) await say({ ...message, sent: Date.now() });
    else await act(async () => views()[0]!.props.onError());
    expect.soft(send.mock.calls.some(([cmd]) => cmd.type === "setAppValues")).toBe(false);
    expect(views()).toHaveLength(0);
  },
);

it("#7032: retrying an empty page after a failed start leaves its saved keys intact", async () => {
  const { say, button } = await recentApps("saved");
  await say({ ready: true });
  await say({ opened: true });
  await say({ error: true });
  await act(async () => button("app-page-retry").props.onPress({ nativeEvent: {} }));
  expect(opens().at(-1)).toContain('"kept":[]');
  const before = opens().length;
  await say({ opened: true });
  expect(opens()).toHaveLength(before);
  await say({ started: true });
  await say({ editing: true });
  await say({ editing: false });
  expect(opens()).toHaveLength(before);
  send.mockImplementationOnce(async () => ({ outcome: "taken" }));
  await say({ kept: [["tab", "notes"]] });
  expect(send).toHaveBeenCalledWith(
    expect.objectContaining({
      type: "setAppValues",
      was: [],
      set: [["tab", "notes"]],
    }),
  );
});

it("#7032: a page that changed between ready and opened shows the new values at once", async () => {
  const { say, apps } = await recentApps("saved");
  await say({ ready: true });
  send.mockImplementationOnce(async () => ({ values: [["name", "Plum"]] }));
  await act(async () =>
    store.set({ ...store.get(), apps: apps.map((app) => ({ ...app, updatedAt: 2 })) }),
  );
  await say({ opened: true });
  expect(opens().at(-1)).toContain('"kept":[["name","Plum"]]');
});

it("#7032: the phone offers Refresh before replacing a field the person edited", async () => {
  const { say, apps, button, drawn } = await recentApps("saved");
  await say({ ready: true });
  await say({ opened: true });
  await say({ started: true });
  await say({ edited: true });
  send.mockImplementationOnce(async () => ({ values: [["name", "Pearl"]] }));
  await act(async () =>
    store.set({ ...store.get(), apps: apps.map((app) => ({ ...app, updatedAt: 2 })) }),
  );
  const held = runtime.openApps.hold("saved");
  (await held.opened).session.state.why = "Too many changes are waiting.";
  held.release();
  await say({ height: 240 });
  const text = JSON.stringify(drawn.toJSON());
  expect(text).toContain("Too many changes are waiting.");
  expect(text).toContain("Another device changed this page.");
  expect(text).toContain("What you typed and didn't save goes when you refresh.");
  await act(async () => button("app-refresh").props.onPress({ nativeEvent: {} }));
  expect(opens().at(-1)).toContain('"kept":[["name","Pearl"]]');
  expect(JSON.stringify(drawn.toJSON())).not.toContain("Another device changed this page.");
});

it("#7032: Discard on the phone leaves another field alone until Refresh", async () => {
  const { say, button } = await mountApp("saved");
  send.mockImplementationOnce(async () => ({ outcome: "refused", why: PAGE_CHANGED }));
  await say({ kept: [["name", "Pearl"]] });
  await say({ edited: true });
  const before = opens().length;
  await act(async () => button("app-unsaved-discard").props.onPress({ nativeEvent: {} }));
  expect(opens()).toHaveLength(before);
  await act(async () => button("app-refresh").props.onPress({ nativeEvent: {} }));
  expect(opens()).toHaveLength(before + 1);
  expect(opens().at(-1)).toContain('"kept":[["name","Pear"]]');
});

it("#7032: a phone retry applies only to the saved values on screen", async () => {
  const { say, drawn, button } = await mountApp("saved");
  send.mockImplementationOnce(async () => ({ outcome: "refused", why: PAGE_CHANGED }));
  await say({ kept: [["name", "Pearl"]] });
  const screen = () => JSON.stringify(drawn.toJSON());
  expect(screen()).toContain("1 entry not saved");
  expect(screen()).toContain("Try again replaces the saved values shown here with yours.");
  expect(screen()).toContain("name · Pear → Pearl");
  const retry = button("app-unsaved-retry").props.onPress;
  const state = store.get();
  send.mockImplementationOnce(async () => ({ values: [["name", "Plum"]] }));
  await act(async () =>
    store.set({ ...state, apps: state.apps!.map((app) => ({ ...app, updatedAt: 2 })) }),
  );
  await act(async () => retry({ nativeEvent: {} }));
  expect(screen()).toContain("name · Plum → Pearl");
  const writes = () => send.mock.calls.filter(([cmd]) => cmd.type === "setAppValues");
  expect(writes()).toHaveLength(1);
  send.mockImplementationOnce(async () => ({ outcome: "taken" }));
  await act(async () => button("app-unsaved-retry").props.onPress({ nativeEvent: {} }));
  expect(writes()[1]?.[0]).toMatchObject({ was: [["name", "Plum"]], set: [["name", "Pearl"]] });
  await act(async () => store.set(state));
});

it("#7032: a parked page keeps a refused edit until the person discards it", async () => {
  const { open, say, drawn, button } = await recentApps("saved");
  await say({ ready: true });
  await say({ opened: true });
  await say({ started: true });
  const state = store.get();
  await act(async () =>
    store.set({ ...state, connection: { ...state.connection, status: "reconnecting" } }),
  );
  await say({ kept: [["name", "Pearl"]] });
  await open(null);
  const usual = send.getMockImplementation()!;
  await send.withImplementation(
    async (cmd) =>
      cmd.type === "setAppValues" ? { outcome: "refused", why: PAGE_CHANGED } : usual(cmd),
    async () => {
      await act(async () => store.set(state));
    },
  );
  await act(async () => memory.warn?.());
  await open("saved");
  expect(JSON.stringify(drawn.toJSON())).toContain(PAGE_CHANGED);
  await open(null);
  await act(async () => memory.warn?.());
  await open("saved");
  expect(JSON.stringify(drawn.toJSON())).toContain(PAGE_CHANGED);
  await act(async () => button("app-unsaved-discard").props.onPress({ nativeEvent: {} }));
  expect(JSON.stringify(drawn.toJSON())).not.toContain(PAGE_CHANGED);
});

it("#6634: storing the same draft in another order keeps the parked page", async () => {
  const { open, say, views } = await recentApps();
  await say({ ready: true });
  await say({ opened: true });
  await say({ started: true });
  const pairs = [
    ["b", "2"],
    ["a", "1"],
  ];
  await say({ kept: pairs });
  await say({ kept: [...pairs].reverse() });
  await open(null);
  await say({ kept: pairs });
  expect(views()).toHaveLength(1);
  await open("counter");
  expect(opens()).toHaveLength(1);
});

it("#6634: returning to the app or its chat picks up the other page's edits", async () => {
  const { open, say } = await recentApps();
  await say({ ready: true });
  await say({ opened: true });
  await say({ started: true });
  await say({ kept: [["name", "P"]] });
  const sent = Date.now() - 1;
  await open(null);
  await say({ kept: [["name", "Pe"]], sent });
  await open("counter");
  expect(opens()).toHaveLength(1);
  await open(null);
  const inline = (onScreen: boolean) =>
    createElement(AppFrame, {
      inline: true,
      onScreen,
      appId: "counter",
      version: 2,
      title: "Counter",
    });
  await act(async () => {
    renders.push(create(inline(true)));
  });
  const chat = controls(renders[1]!);
  await chat.say({ ready: true });
  expect(opens().at(-1)).toContain('"kept":[["name","Pe"]]');
  await chat.say({ opened: true });
  await chat.say({ started: true });
  await chat.say({ kept: [["name", "Pear"]] });
  await act(async () => chat.drawn.update(inline(false)));
  await open("counter");
  expect(opens()).toHaveLength(3);
  expect(opens().at(-1)).toContain('"kept":[["name","Pear"]]');
  await say({ opened: true });
  await say({ started: true });
  await say({ kept: [["name", "Pears"]] });
  await open(null);
  await act(async () => chat.drawn.update(inline(true)));
  expect(opens().at(-1)).toContain('"kept":[["name","Pears"]]');
});

it("#6634: a failed app update is read again after Back", async () => {
  const { open, apps, button, say } = await recentApps();
  await say({ ready: true });
  await say({ opened: true });
  await say({ started: true });
  send.mockRejectedValueOnce(new Error("Unavailable"));
  apps[0]!.version++;
  await open("counter");
  expect(button("app-frame-retry")).toBeDefined();
  expect(lastOpened()).toBe("2.0");
  await open(null);
  await open("counter");
  await say({ ready: true });
  expect(lastOpened()).toBe("3.0");
});

it("#6634: only the two most recently opened pages stay alive, until memory runs low", async () => {
  const { open, views } = await recentApps();
  const first = views()[0]!;
  await open("saved");
  await open("counter");
  expect(web.mounts).toBe(2);
  await open("other");
  expect(views()).toHaveLength(2);
  expect(views()[0]).toBe(first);
  await act(async () => memory.warn?.());
  expect(views()).toHaveLength(1);
  expect(views()[0]).not.toBe(first);
});

it("#6634: a parked page goes when the engine replaces its version or stops listing it", async () => {
  const { apps, open, views } = await recentApps();
  await open("saved");
  await open(null);
  apps[0]!.version++;
  await open(null);
  expect(views()).toHaveLength(1);
  apps.splice(1, 1);
  await open(null);
  expect(views()).toHaveLength(0);
});

it("#6634: a page ended by iOS while away reopens with its last draft", async () => {
  const { open, say, views, drawn } = await recentApps();
  await say({ ready: true });
  await say({ opened: true });
  await say({ started: true });
  await say({ kept: [["name", "Pear"]] });
  await open(null);
  expect(drawn.root.findAll((node) => String(node.type) === "Slot")).toHaveLength(0);
  await act(async () => views()[0]!.props.onContentProcessDidTerminate());
  expect(views()).toHaveLength(0);
  await open("counter");
  await say({ ready: true });
  expect(opens().at(-1)).toContain('"kept":[["name","Pear"]]');
});

async function mountApp(appId = "counter") {
  await act(async () => {
    renders.push(create(createElement(AppFrame, { appId, version: 2, title: "Counter" })));
  });
  const page = controls(renders[0]!);
  await page.say({ ready: true });
  await page.say({ opened: true });
  await page.say({ started: true });
  return page;
}

it("#6634: a stopped app starts again with its draft and ignores the old page", async () => {
  const { say, button, drawn } = await mountApp();
  expect(lastOpened()).toBe("2.0");
  await say({ kept: [["name", "Gro"]] });
  await say({ error: true });
  await act(async () => button("app-page-retry").props.onPress({ nativeEvent: {} }));
  expect(lastOpened()).toBe("2.1");
  expect(opens().at(-1)).toContain('"kept":[["name","Gro"]]');
  await say({ started: true });
  await say({ version: "2.0", error: true });
  expect(drawn.root.findAllByProps({ testID: "app-page-retry" })).toHaveLength(0);
  expect(web.mounts).toBe(1);
});

it("#8301: leaving 40 inline apps offline frees their listeners, and none is read on reconnect", async () => {
  const state = store.get();
  const inline = (appId: string) =>
    createElement(AppFrame, { inline: true, appId, version: 1, title: "Counter" });
  store.set({ ...state, connection: { ...state.connection, status: "reconnecting" } });
  try {
    for (let i = 0; i < 40; i++) {
      await act(async () => {
        renders.push(create(inline(`app-${i}`)));
      });
      await act(async () => renders.pop()!.unmount());
    }
    const stop = store.subscribe(() => {});
    stop();
  } finally {
    await act(async () => store.set(state));
  }
  expect(send).not.toHaveBeenCalled();
});

it("#6634: offline entries wait for the connection and save once without a tap", async () => {
  const { say, drawn } = await mountApp();
  const state = store.get();
  await act(async () => {
    store.set({ ...state, connection: { ...state.connection, status: "reconnecting" } });
  });
  try {
    await say({
      appWrite: { n: 1, ops: [{ op: "add", collection: "sets", values: { reps: 5 } }] },
    });
    const screen = JSON.stringify(drawn.toJSON());
    expect(screen).toContain("1 entry waiting");
    expect(screen).toContain("Saves when you’re back online");
    expect(screen).not.toContain("app-unsaved-retry");
  } finally {
    await act(async () => {
      store.set(state);
    });
  }
  expect(drawn.root.findAllByProps({ testID: "app-unsaved" })).toHaveLength(0);
  expect(send.mock.calls.filter(([command]) => command.type === "writeApp")).toHaveLength(1);
});

it("#6634: discarding a saved page edit reopens the last saved values and ignores the old page", async () => {
  const { say, button } = await mountApp("saved");
  const state = store.get();
  await act(async () => {
    store.set({ ...state, connection: { ...state.connection, status: "reconnecting" } });
  });
  try {
    await say({ kept: [["name", "Pearl"]] });
    expect(opens()).toHaveLength(1);
    const version = lastOpened();
    await act(async () => button("app-unsaved-discard").props.onPress({ nativeEvent: {} }));
    expect(lastOpened()).not.toBe(version);
    expect(opens().at(-1)).toContain('"kept":[["name","Pear"]]');
    await say({ version, kept: [["name", "Pearl"]] });
  } finally {
    await act(async () => {
      store.set(state);
    });
  }
  expect(send.mock.calls.some(([command]) => command.type === "setAppValues")).toBe(false);
});

it("#6634: a failed start retries empty without erasing the stored draft", async () => {
  const hold = runtime.openApps.hold("counter");
  const app = await hold.opened;
  app.keep([["name", "Squ"]]);
  try {
    await act(async () => {
      renders.push(
        create(createElement(AppFrame, { appId: "counter", version: 2, title: "Counter" })),
      );
    });
    const { say, button, view } = controls(renders[0]!);
    await say({ ready: true });
    await say({ opened: true });
    const visible = () => button("app-page").props.style.at(-1).opacity;
    expect(visible()).toBe(0);
    await say({ height: 240, controls: true });
    expect(visible()).toBe(1);
    await say({ kept: [["name", "Broken"]] });
    await say({ error: true });
    expect(visible()).toBe(0);
    await act(async () => button("app-page-retry").props.onPress({ nativeEvent: {} }));
    expect.soft(opens().at(-1)).toContain('"kept":[]');
    await say({ opened: true });
    await say({ kept: [["name", "Broken"]] });
    await say({ error: true });
    expect(app.values()).toEqual([["name", "Squ"]]);
    await act(async () => button("app-page-retry").props.onPress({ nativeEvent: {} }));
    await say({ opened: true });
    // A first interaction can start the page and change a field before the next render.
    await act(async () => {
      for (const data of [{ started: true }, { kept: [["name", "Press"]] }])
        view().props.onMessage({
          nativeEvent: {
            url: "about:blank",
            data: JSON.stringify({ version: lastOpened(), ...data }),
          },
        });
    });
    expect(app.values()).toEqual([["name", "Press"]]);
  } finally {
    hold.release();
  }
});

it("#6634: two open frames keep each other's edits and deliberate removals", async () => {
  const hold = runtime.openApps.hold("counter");
  const app = await hold.opened;
  app.keep([
    ["a", "1"],
    ["b", "1"],
  ]);
  try {
    const first = await mountApp();
    await act(async () => {
      renders.push(
        create(createElement(AppFrame, { appId: "counter", version: 2, title: "Counter" })),
      );
    });
    const second = controls(renders[1]!);
    await second.say({ ready: true });
    await second.say({ opened: true });
    await second.say({ started: true });
    await first.say({
      kept: [
        ["a", "2"],
        ["b", "1"],
      ],
    });
    await second.say({
      kept: [
        ["a", "1"],
        ["b", "3"],
      ],
    });
    expect.soft(app.values()).toEqual([
      ["a", "2"],
      ["b", "3"],
    ]);
    await first.say({ kept: [["b", "1"]] });
    expect(app.values()).toEqual([["b", "3"]]);
  } finally {
    hold.release();
  }
});

it.each(["counter", "saved"])(
  "#7032: the phone keeps an unfinished field in %s until a design switch is confirmed",
  async (appId) => {
    const { say, drawn, button } = await mountApp(appId);
    await say({ edited: true });
    if (appId === "saved") {
      const state = store.get();
      onTestFinished(() => store.set(state));
      send.mockImplementationOnce(async () => ({ values: [["name", "Plum"]] }));
      await act(async () =>
        store.set({ ...state, apps: state.apps!.map((app) => ({ ...app, updatedAt: 2 })) }),
      );
    } else await say({ kept: [["weight", "87,5"]] });
    await act(async () =>
      drawn.update(createElement(AppFrame, { appId, version: 3, title: "Counter" })),
    );
    expect(lastOpened()).toBe("2.0");
    if (appId === "saved") {
      const before = opens().length;
      await act(async () => button("app-refresh").props.onPress({ nativeEvent: {} }));
      expect(opens()).toHaveLength(before + 1);
      expect(lastOpened()).toBe("2.1");
      expect(opens().at(-1)).toContain('"kept":[["name","Plum"]]');
    }
    await act(async () => button("app-switch-design").props.onPress({ nativeEvent: {} }));
    const [, body, choices] = vi.mocked(Alert.alert).mock.lastCall!;
    expect(body).toBe("Switching will discard your unsaved changes.");
    expect(choices![0]!.text).toBe("Keep editing");
    expect(lastOpened()).toBe(appId === "saved" ? "2.1" : "2.0");
    await act(async () => choices![1]!.onPress!());
    expect(lastOpened()).toMatch(/^3[.]/);
  },
);

it("#6634: a failed version read leaves the old page running and offers another try", async () => {
  const { drawn, button } = await mountApp();
  send.mockRejectedValueOnce(new Error("Unavailable"));
  await act(async () =>
    drawn.update(createElement(AppFrame, { appId: "counter", version: 3, title: "Counter" })),
  );
  expect(lastOpened()).toBe("2.0");
  await act(async () => button("app-frame-retry").props.onPress({ nativeEvent: {} }));
  expect(lastOpened()).toBe("3.0");
  expect(web.mounts).toBe(1);
});

it.each(["revision", "termination"])(
  "#6634: Save as app can try again after %s while waiting for values",
  async (what) => {
    const first = version("saving-1");
    chat.set(items(first));
    const { say, button, view } = await mount(first);
    await say({ ready: true });
    await say({ started: true });
    await say({ height: 200, controls: true });
    const save = () => button("interactive-page-save-app");
    await act(async () => save().props.onPress({ nativeEvent: {} }));
    expect(save().props.busy).toBe(true);
    if (what === "termination") {
      await act(async () => view().props.onContentProcessDidTerminate());
      await say({ ready: true });
    } else {
      await act(async () => chat.set(items(first, version("saving-2", "saving-1"))));
    }
    await say({ started: true });
    await say({ height: 200, controls: true });
    expect(save().props.busy).toBe(false);
  },
);

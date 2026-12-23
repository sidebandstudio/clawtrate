// #3227: a page a bot published with render_page runs in the iPhone chat. Which file gets the
// live page, the WebView's locks and the shape of what it may send back, and Expand, which
// shows the same running WebView in the native slot so the page keeps its state. The page
// running, its touch controls and the slot itself are checked on the Simulator
// (simulator/ios.test.ts, "#3227:").

import type { ChatFile } from "@clawtrate/core";
import { createElement } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, expect, it, vi } from "vitest";
import { isInteractivePage } from "../src/presentation/bot-files.ts";
import InteractivePage, {
  PAGE_WORDS,
  refuseNavigation,
} from "../src/components/InteractivePage.tsx";

const web = vi.hoisted(() => ({ mounts: 0, unmounts: 0, injected: [] as string[], reloads: 0 }));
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
  readBotFile: async () => ({ status: "content", bytes: Uint8Array.from([60, 112, 62]) }),
}));
vi.mock("../src/runtime.ts", () => ({
  useRuntime: () => ({
    send: async () => {},
    client: { store: { get: () => ({ connection: {} }), subscribe: () => () => {} } },
  }),
}));
vi.mock("../src/presentation/document-previews.ts", () => ({ samePreviewConnection: () => true }));
vi.mock("../src/theme/index.ts", () => ({
  useTheme: () => ({
    c: { bg: "#000", text: "#fff", "text-muted": "#aaa", accent: "#3ec", border: "#333" },
    scheme: "dark",
  }),
  S: {},
}));
vi.mock("../src/components/ScreenFrame.tsx", () => ({
  ScreenFrame: "ScreenFrame",
  ClockRow: "ClockRow",
}));
vi.mock("../src/components/ui.tsx", () => ({ Button: "Button", Txt: "Txt", SHEET_TURNS: [] }));
vi.mock("react-native", () => ({
  AccessibilityInfo: { announceForAccessibility: () => {} },
  Modal: "Modal",
  View: "View",
}));

const renders: ReactTestRenderer[] = [];
afterEach(async () => {
  await act(() => renders.splice(0).forEach((drawn) => drawn.unmount()));
  Object.assign(web, { mounts: 0, unmounts: 0, injected: [], reloads: 0 });
});

const PAGE: ChatFile & { artifactId: string } = {
  artifactId: "file-1",
  name: "Counter.html",
  mimeType: "application/vnd.clawtrate.page",
  sizeBytes: 300,
};

async function mount() {
  let drawn: ReactTestRenderer;
  await act(async () => {
    drawn = create(
      createElement(InteractivePage, {
        taskKey: "task-1",
        file: PAGE,
        drawnOn: { gatewayId: "engine", target: 1, connectedAt: 1 } as never,
        onScreen: true,
        onSave: () => {},
        saving: false,
        note: null,
      }),
    );
    renders.push(drawn);
  });
  const view = () => drawn.root.find((node) => String(node.type) === "WebView");
  const say = (data: object, url = "about:blank") =>
    act(async () => view().props.onMessage({ nativeEvent: { url, data: JSON.stringify(data) } }));
  const button = (id: string) => drawn.root.findByProps({ testID: id });
  const height = () => button("interactive-page-box").props.style.height;
  return { drawn: drawn!, view, say, button, height };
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
  expect(web.injected[0]).toMatch(
    /^window\.page\?\.open\(\{"source":"PHA\+","title":"Counter"\}\); true;$/,
  );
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

// #3227: the document an iPhone page runs in (scripts/page-host.mts) holds the engine's own page
// runtime, frames it as the desktop does, and lets nothing load.

import { createHash } from "node:crypto";
import { runInNewContext } from "node:vm";
import { expect, it } from "vitest";
import { pageRuntime } from "../../../packages/engine/pages/build.ts";
import { pageHost } from "../scripts/page-host.mts";

const sha = (text: string) => `'sha256-${createHash("sha256").update(text).digest("base64")}'`;

it("#3227: the page's document runs only the runtime's scripts, in a sandboxed frame, with no network", async () => {
  const [html, { frame, worker }] = await Promise.all([pageHost(), pageRuntime()]);
  const policy = /http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(html)?.[1];
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((match) => match[1]!);
  const display = /<script>([\s\S]*)<\/script>/.exec(frame)![1]!;
  expect(scripts).toHaveLength(1);
  // Its own script and the frame's display script, by hash; nothing from anywhere.
  expect(policy).toBe(
    `default-src 'none'; script-src ${sha(scripts[0]!)} ${sha(display)}; worker-src blob:; style-src 'unsafe-inline'; img-src data:; font-src data:; form-action 'none'; base-uri 'none'`,
  );
  expect(html).toContain('<meta name="referrer" content="no-referrer">');
  // The engine's frame and worker, unchanged, and the frame sandboxed as the desktop's is.
  const host = scripts[0]!.replace(/<\\\/script/g, "</script");
  expect(host).toContain(JSON.stringify(frame));
  expect(host).toContain(JSON.stringify(worker));
  expect(host).toContain('view.sandbox = "allow-scripts";');
  expect(host).not.toMatch(/allow-same-origin|allow-top-navigation|allow-popups|allow-forms/);
  expect(frame).toContain("default-src 'none'");
  // Only sizes, readiness, a start, a stop and Escape go back from a chat's page, and only from that
  // frame, each named by the version the app opened it as.
  const own = host.replace(JSON.stringify(frame), "").replace(JSON.stringify(worker), "");
  expect(own.match(/tell\(\{[^}]*\}\)/g)).toEqual([
    "tell({ opened: true, version: page.version })",
    "tell({ field, tapped: data.tapped === true, version: page.version })",
    "tell({ editing: data.editing, version: page.version })",
    "tell({ edited: data.edited, version: page.version })",
    "tell({ appWrite: data.appWrite, sent: Date.now(), version: page.version })",
    "tell({ error: true, version: page.version })",
    "tell({ escape: true })",
    "tell({ kept, full: data.full === true, sent: Date.now(), version: page.version })",
    "tell({ started: true, version: page.version })",
    "tell({ height, controls: data.controls === true, version: page.version })",
    "tell({ kept, version: page.version })",
    "tell({ ready: true })",
  ]);
  expect(host).toContain("event.source !== view.contentWindow");
});

/**
 * The host document's script, run with a stand-in for the WebView and its frames. `open` hands it
 * a version and returns what that version's frame is first handed once it listens.
 */
async function host() {
  const html = await pageHost();
  const script = /<script>([\s\S]*?)<\/script>/.exec(html)![1]!.replace(/<\\\/script/g, "</script");
  type Opened = { kept?: unknown; dark?: unknown; theme?: unknown };
  type Frame = {
    contentWindow: { postMessage: (data: Opened) => void };
    opened?: Opened;
    heard: Opened[];
    style: { width?: string; height?: string; transform?: string };
  };
  const frames: Frame[] = [];
  const told: unknown[] = [];
  const viewport = { content: "" };
  let receive = (_event: { source: unknown; data: object }) => {};
  const window: {
    ReactNativeWebView: object;
    page?: {
      open: (input: object) => void;
      restart: () => void;
      keep: () => void;
      look: (dark: boolean, theme: object, scale?: number) => void;
      tell: (message: object, version: string) => void;
    };
  } = { ReactNativeWebView: { postMessage: (data: string) => told.push(JSON.parse(data)) } };
  let resize = () => {};
  let settle = () => {};
  const context = {
    window,
    atob,
    TextDecoder,
    innerWidth: 400,
    innerHeight: 800,
    setTimeout: (work: () => void) => (settle = work),
    clearTimeout: () => {},
    addEventListener(type: string, listener: typeof receive & (() => void)) {
      if (type === "resize") resize = listener;
      else receive = listener;
    },
    document: {
      body: { append: () => {} },
      querySelector: () => viewport,
      createElement: () => {
        const frame: Frame = {
          contentWindow: {
            postMessage(data) {
              frame.opened ??= data;
              frame.heard.push(data);
            },
          },
          heard: [],
          style: {},
        };
        frames.push(Object.assign(frame, { remove: () => {} }));
        return frame;
      },
    },
  };
  runInNewContext(script, context);
  const page = window.page!;
  const say = (data: object) =>
    receive({ source: frames.at(-1)!.contentWindow, data: { clawtratePage: true, ...data } });
  const open = (version: string) => {
    page.open({ source: btoa(`<p>${version}</p>`), title: "Budget", version });
    say({ listening: true });
    return frames.at(-1)!.opened!;
  };
  return { page, say, open, told, frames, viewport, context, resize, settle: () => settle() };
}

it("#4229: what the person set goes on to the version drawn in its place, back from one that didn't start, and Restart lets it go", async () => {
  const { page, say, open, told, frames } = await host();
  expect(open("budget-1").kept).toEqual([]);
  say({ started: true });
  say({ kept: [["tips", "on"]] });
  expect(open("budget-2").kept).toEqual([["tips", "on"]]);
  // The revision changes what was set, and stops before it starts.
  say({ kept: [["tips", "off"]] });
  say({ error: "The page stopped." });
  expect(open("budget-1").kept).toEqual([["tips", "on"]]);
  say({ started: true });
  page.restart();
  say({ listening: true });
  expect(frames.at(-1)!.opened!.kept).toEqual([]);
  // Each says which version it is of; what the person set never leaves.
  expect(told).toEqual([
    { ready: true },
    { started: true, version: "budget-1" },
    { error: true, version: "budget-2" },
    { started: true, version: "budget-1" },
  ]);
});

it("#4229: a version drawn in place of another keeps the page's colours", async () => {
  const { page, open } = await host();
  open("dark-1");
  page.look(true, { "--background": "#000" });
  expect(open("dark-2")).toMatchObject({ dark: true, theme: { "--background": "#000" } });
});

it("#6634: an app's page has its session's words and gives it its own, and a chat's page neither", async () => {
  const { page, say, open, told, frames } = await host();
  open("chat-1");
  say({ editing: true });
  say({ edited: true });
  say({ appWrite: { n: 1, ops: [] } });
  page.tell({ appConnected: true }, "chat-1");
  expect(frames.at(-1)!.heard).toHaveLength(1);
  expect(told).toEqual([{ ready: true }]);

  const app = { source: btoa("<p>Sets</p>"), title: "Workouts", version: "app-1" };
  page.open({ ...app, app: { connected: true }, fills: true, kept: [["draft", "8"]] });
  say({ listening: true });
  expect(frames.at(-1)!.opened).toMatchObject({
    ...{ app: { connected: true }, fills: true, kept: [["draft", "8"]] },
  });
  say({ height: 300 });
  // It has the whole of its place, whatever it says of its height.
  expect(frames.at(-1)!.style.height).toBe("800px");
  say({ editing: true });
  say({ edited: true });
  say({ appWrite: { n: 1, ops: [] }, sent: -1 });
  say({ kept: [], sent: -1 });
  say({ kept: [], full: true });
  page.tell({ appConnected: false }, "app-1");
  page.tell({ appConnected: true }, "chat-1");
  expect(frames.at(-1)!.heard.slice(1)).toEqual([{ openPage: true, appConnected: false }]);
  expect(JSON.stringify(told)).not.toContain('"sent":-1');
  expect(told.slice(1)).toEqual([
    { opened: true, version: "app-1" },
    { height: 300, controls: false, version: "app-1" },
    { editing: true, version: "app-1" },
    { edited: true, version: "app-1" },
    { appWrite: { n: 1, ops: [] }, sent: expect.any(Number), version: "app-1" },
    { kept: [], full: false, sent: expect.any(Number), version: "app-1" },
    { kept: [], full: true, sent: expect.any(Number), version: "app-1" },
  ]);
});

it("#6634: a page that fills its place is drawn larger with the text, at least 240 points wide, and focus doesn't zoom it", async () => {
  const { page, open, frames, viewport } = await host();
  open("chat-1");
  page.look(true, {}, 2);
  expect(frames[0]!.style).toEqual({});
  expect(viewport.content).toBe("");
  page.open({ source: btoa("<p>Sets</p>"), title: "Workouts", version: "1", fills: true });
  expect(viewport.content).toContain("maximum-scale=1");
  page.look(true, {}, 1.25);
  expect(frames[1]!.style).toEqual({ width: "320px", height: "640px", transform: "scale(1.25)" });
  page.look(true, {}, 3);
  expect(frames[1]!.style.width).toBe("240px");
  page.look(true, {}, 0.8);
  expect(frames[1]!.style).toEqual({ width: "400px", height: "800px", transform: "" });
});

it("#6634: what a person set on a chat's page leaves it only when they save it to Apps", async () => {
  const { page, say, open, told } = await host();
  open("budget-1");
  say({ kept: [["tips", "on"]] });
  expect(told).toEqual([{ ready: true }]);
  page.keep();
  expect(told.at(-1)).toEqual({ kept: [["tips", "on"]], version: "budget-1" });
});

it("#6634: a fold fits the app once the pane settles, skipping the taller display in between", async () => {
  const { page, frames, context, resize, settle } = await host();
  page.open({ source: btoa("<p>Sets</p>"), title: "Workouts", version: "1", fills: true });
  page.look(true, {}, 1);
  context.innerHeight = 950;
  resize();
  page.look(true, {}, 1);
  expect(frames[0]!.style.height).toBe("800px");
  context.innerHeight = 640;
  resize();
  settle();
  expect(frames[0]!.style.height).toBe("640px");
  expect(frames).toHaveLength(1);
});

it("#8311: only an inline app's own frame can report two bounded field edges or a blur", async () => {
  const { page, open, say, told } = await host();
  open("plain");
  say({ field: [20, 68] });
  const input = { app: {}, source: btoa("<input>"), version: "list" };
  page.open({ ...input, fills: true });
  say({ field: [20, 68] });
  page.open({ ...input, fills: false });
  for (const field of [
    [-1, 48],
    [1, 1],
    [50, 30],
    [1, Infinity],
    [NaN, 30],
    ["1", 30],
    [1, 16001],
    [1, 2, 3],
    {},
  ])
    say({ field });
  say({ field: [20, 68], tapped: true, value: "private" });
  say({ field: [21, 69], tapped: "true" });
  say({ field: null });
  expect(told).toEqual([
    { ready: true },
    { version: "list", field: [20, 68], tapped: true },
    { version: "list", field: [21, 69], tapped: false },
    { version: "list", field: null, tapped: false },
  ]);
});

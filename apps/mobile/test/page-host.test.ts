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
  // Only sizes, readiness, a start, a stop and Escape go back to the app, and only from that frame.
  const own = host.replace(JSON.stringify(frame), "").replace(JSON.stringify(worker), "");
  expect(own.match(/tell\(\{[^}]*\}\)/g)).toEqual([
    "tell({ error: true })",
    "tell({ escape: true })",
    "tell({ started: true })",
    "tell({ height })",
    "tell({ ready: true })",
  ]);
  expect(host).toContain("event.source !== view.contentWindow");
});

it("#4229: what the person set goes on to the version drawn in its place, back from one that didn't start, and Restart lets it go", async () => {
  const html = await pageHost();
  const script = /<script>([\s\S]*?)<\/script>/.exec(html)![1]!.replace(/<\\\/script/g, "</script");
  type Frame = {
    contentWindow: { postMessage: (data: { kept?: unknown }) => void };
    kept: unknown;
  };
  const frames: Frame[] = [];
  const told: unknown[] = [];
  let receive = (_event: { source: unknown; data: object }) => {};
  const window: {
    ReactNativeWebView: object;
    page?: { open: (input: object) => void; restart: () => void };
  } = { ReactNativeWebView: { postMessage: (data: string) => told.push(JSON.parse(data)) } };
  runInNewContext(script, {
    window,
    atob,
    TextDecoder,
    addEventListener: (_type: string, listener: typeof receive) => (receive = listener),
    document: {
      body: { append: () => {} },
      createElement: () => {
        const frame: Frame = {
          kept: undefined,
          contentWindow: { postMessage: (data) => void (frame.kept ??= data.kept) },
        };
        frames.push(Object.assign(frame, { style: {}, remove: () => {} }));
        return frame;
      },
    },
  });
  const page = window.page!;
  const say = (data: object) =>
    receive({ source: frames.at(-1)!.contentWindow, data: { clawtratePage: true, ...data } });
  // Each frame is handed what it starts with once it listens.
  const open = (source: string) => {
    page.open({ source: btoa(source), title: "Budget" });
    say({ listening: true });
    return frames.at(-1)!.kept;
  };

  expect(open("<p>1</p>")).toEqual([]);
  say({ started: true });
  say({ kept: [["tips", "on"]] });
  expect(open("<p>2</p>")).toEqual([["tips", "on"]]);
  // The revision changes what was set, and stops before it starts.
  say({ kept: [["tips", "off"]] });
  say({ error: "The page stopped." });
  expect(open("<p>1</p>")).toEqual([["tips", "on"]]);
  say({ started: true });
  page.restart();
  say({ listening: true });
  expect(frames.at(-1)!.kept).toEqual([]);
  expect(told).toEqual([{ ready: true }, { started: true }, { error: true }, { started: true }]);
});

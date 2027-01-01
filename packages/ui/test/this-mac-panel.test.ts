// The panel's buttons while this Mac's update waits, as React draws them.
import { noDesktopUpdates, type ThisMacUpdate } from "@clawtrate/core";
import { createRequire } from "node:module";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, onTestFinished, vi } from "vitest";
import type { ThisMacState } from "../src/this-mac-update.ts";
import { ThisMacButton } from "../src/ThisMacUpdate.tsx";

// The renderer the phone app's tests use, taken from where it is installed.
type Instance = { props: Record<string, (event?: unknown) => void> };
type Renderer = {
  root: { findByProps(props: object): Instance; findByType(type: string): Instance };
  update(element: unknown): void;
  unmount(): void;
};
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(
    element: unknown,
    options: { createNodeMock(element: { type: string }): unknown },
  ): Renderer;
  act(work: () => void): void;
};

function panel(step: ThisMacUpdate["step"], last: ThisMacUpdate["last"] = null) {
  const update: ThisMacUpdate = {
    revision: 1,
    running: { app: "0.2.254", engine: "0.2.254" },
    ready: {
      ...{ id: "offer", version: "0.2.255", app: "0.2.255", engine: "0.2.255" },
      ...{ downloaded: false, blocked: null },
    },
    working: [],
    step,
    last,
  };
  const mac = { update, pressed: false, press() {}, stop() {}, seen() {} } as unknown;
  return createElement(ThisMacButton, {
    ...{ mac: mac as ThisMacState, host: noDesktopUpdates, snapshot: null, waitingMessages: "" },
    onOpenUpdates: () => {},
  });
}

function buttons(step: ThisMacUpdate["step"], last: ThisMacUpdate["last"] = null) {
  const html = renderToStaticMarkup(panel(step, last));
  const foot = html.slice(html.indexOf("<footer"));
  return [...foot.matchAll(/<button[^>]*>([^<]*)/g)].map(([, label]) => label);
}

it("#9097: while the separate engine waits for its bots the panel offers what the engine still takes", () => {
  expect(buttons({ kind: "waiting", for: "bots" })).toEqual(["Not now", "Update now"]);
  expect(buttons({ kind: "waiting", for: "engine-bots" })).toEqual(["Not now", "Update now"]);
  expect(buttons({ kind: "waiting", for: "engine-bots", out: true })).toEqual(["Update now"]);
  expect(buttons({ kind: "waiting", for: "other" })).toEqual(["Updating…"]);
});

it("#9443: an update that goes in at the next quit says so on its button, not that it is updating", () => {
  expect(buttons({ kind: "next-quit", version: "0.2.255" })).toEqual(["Installs when you quit"]);
  expect(buttons({ kind: "restarting", version: "0.2.255" })).toEqual(["Updating…"]);
});

const FAILED: ThisMacUpdate["last"] = {
  kind: "failed",
  at: "download",
  version: "0.2.255",
  reason: "unreachable",
  engineUpdated: null,
  again: true,
};

it.each([
  ["Update", { kind: "idle" }, null],
  ["Try again", { kind: "idle" }, FAILED],
  ["Update now", { kind: "waiting", for: "bots" }, null],
] as const)(
  "#9097: after %s the panel stays as tall as it was until it closes, so a second press lands in it",
  (label, step, last) => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("document", { activeElement: null });
    const node = {
      ...{ style: { minHeight: "" }, offsetHeight: 268 },
      ...{ matches: () => true, contains: () => true },
    };
    let tree!: Renderer;
    act(() => {
      tree = create(panel(step, last), { createNodeMock: () => node });
    });
    onTestFinished(() => {
      act(() => tree.unmount());
      vi.unstubAllGlobals();
    });
    expect(buttons(step, last)).toContain(label);
    expect(node.style.minHeight).toBe("");
    // As the browser brings a press on any of its buttons there.
    act(() => tree.root.findByType("footer").props.onClick!());
    for (const next of [
      { kind: "checking" },
      { kind: "engine", version: "0.2.255", restarting: false, long: false },
      { kind: "downloading", version: "0.2.255", received: 0, expected: 9 },
      { kind: "waiting", for: "bots" },
      { kind: "asking" },
      { kind: "restarting", version: "0.2.255" },
    ] as const) {
      act(() => tree.update(panel(next)));
      expect(node.style.minHeight, next.kind).toBe("268px");
    }
    const closed = { nativeEvent: { newState: "closed" }, currentTarget: node };
    act(() => tree.root.findByProps({ role: "dialog" }).props.onToggle!(closed));
    expect(node.style.minHeight).toBe("");
  },
);

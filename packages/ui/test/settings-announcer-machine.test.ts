// Settings' hidden line across a change of machine (#2701), mounted: the real Settings on its
// General section, the Turn time limit set through the bridge, each write of the line recorded as
// it happens and each animation frame let go by the test. On a confirmed switch the line is
// emptied and nothing is written; an answer held from the machine before, or its frame, says
// nothing after, nor empties or replaces a later line, even back on the same machine. The first
// machine and a reconnect to the same one keep the line.
import { createRequire } from "node:module";
import type * as React from "react";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  initialAccountsState,
  initialState,
  type ClawtrateBridge,
  type ClawtrateState,
  type ConnectionState,
  type HostInfo,
} from "@clawtrate/core";
import { appearance } from "./settings-fixtures.ts";

type Instance = {
  props: Record<string, unknown> & { children?: unknown };
  children: unknown[];
  findAllByProps(props: Record<string, unknown>): Instance[];
};
type Renderer = { root: Instance; update(element: unknown): void; unmount(): void };
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown): Renderer;
  act(work: () => Promise<void> | void): Promise<void>;
};
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// A plain stand-in for the modal: what it holds, under its test id.
vi.mock("../src/bots/Dialog.tsx", async () => {
  const react = await import("react");
  return {
    Dialog: ({ testId, children }: { testId: string; children: React.ReactNode }) =>
      react.createElement("dialog", { "data-testid": testId }, children),
  };
});
vi.mock("react-dom", async (actual) => ({
  ...(await actual<object>()),
  flushSync: (work: () => void) => work(),
}));

// No page here: what Settings asks of one, answered as an empty page would.
const element = () => ({
  style: {},
  dataset: {},
  setAttribute() {},
  removeAttribute() {},
  append() {},
  appendChild() {},
  removeChild() {},
  remove() {},
  addEventListener() {},
  removeEventListener() {},
  querySelector: () => null,
  querySelectorAll: () => [],
  contains: () => true,
  getClientRects: () => [],
});
/** Animation frames asked for, let go only by the test. */
let frames: (() => void)[] = [];
vi.stubGlobal("requestAnimationFrame", (run: () => void) => {
  frames.push(run);
  return frames.length;
});
vi.stubGlobal("cancelAnimationFrame", () => {});
vi.stubGlobal("window", {
  addEventListener() {},
  removeEventListener() {},
  matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  setTimeout,
  clearTimeout,
  requestAnimationFrame: (run: () => void) => frames.push(run),
  localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
});
vi.stubGlobal("document", {
  documentElement: element(),
  body: element(),
  head: element(),
  activeElement: null,
  createElement: element,
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener() {},
  removeEventListener() {},
});
const { BridgeProvider } = await import("../src/bridge.tsx");
const { Settings } = await import("../src/Settings.tsx");

const info = { kind: "desktop", version: "1.0.0", readOnly: false } as HostInfo;
const on = (gatewayId: string | null, hello: number, status = "connected"): ConnectionState =>
  ({
    ...initialState.connection,
    status,
    gatewayUrl: "ws://127.0.0.1:1/ws",
    gatewayId,
    target: 1,
    hello,
    connectedAt: hello,
    canWrite: true,
    canAdmin: true,
    engine: true,
    computer: "this Mac",
  }) as ConnectionState;

let state: ClawtrateState;
/** Each setTurnLimit sent, its answer held until released. */
let sends: { minutes: number; release: () => void }[] = [];
const bridge = {
  info,
  getState: () => state,
  subscribe: () => () => {},
  send: (command: { type: string; minutes?: number }) =>
    command.type === "setTurnLimit"
      ? new Promise<void>((resolve) => sends.push({ minutes: command.minutes!, release: resolve }))
      : Promise.resolve(),
  invoke: () => new Promise(() => {}),
} as unknown as ClawtrateBridge;

const view = (connection: ConnectionState) => {
  state = { ...initialState, connection, turnLimitMinutes: 50 } as ClawtrateState;
  return createElement(BridgeProvider, {
    bridge,
    children: createElement(Settings, {
      ...appearance,
      connection,
      info,
      accounts: { ...initialAccountsState, status: "ready" },
      bots: [],
      waitingMessages: "",
      initialSection: "general",
      updateReading: {
        snapshot: null,
        localChoice: null,
        working: false,
        message: null,
        pending: null,
      } as never,
      onClose: () => {},
    }),
  });
};

let tree: Renderer | undefined;
/** Every value the line held, a change at a time. */
let written: string[] = [];
const line = () => {
  const [found] = tree!.root.findAllByProps({ "data-testid": "b-announcer" });
  return (found?.children ?? []).join("");
};
const note = () => {
  const now = line();
  if (now !== written.at(-1)) written.push(now);
};
const show = async (connection: ConnectionState) => {
  await act(() => {
    if (tree === undefined) tree = create(view(connection));
    else tree.update(view(connection));
  });
  note();
};
/** The Turn time limit set to `minutes` and committed, as typed and Enter. */
const setLimit = async (minutes: number) => {
  const [input] = tree!.root.findAllByProps({ "data-testid": "turn-limit" });
  await act(() =>
    (input!.props.onChange as (event: unknown) => void)({ target: { value: String(minutes) } }),
  );
  await act(() => (input!.props.onKeyDown as (event: unknown) => void)({ key: "Enter" }));
  note();
};
const release = async (index: number) => {
  await act(async () => sends[index]!.release());
  note();
};
const frame = async () => {
  const due = frames;
  frames = [];
  // One at a time, each recorded: a frame that writes and a later one that empties are both seen.
  for (const run of due) {
    await act(() => run());
    note();
  }
  note();
};
const said = (minutes: number) => `Turn time limit set to ${minutes} minutes`;

beforeEach(() => {
  frames = [];
  sends = [];
  written = [];
});
afterEach(async () => {
  if (tree) await act(() => tree!.unmount());
  tree = undefined;
});

describe("Settings' hidden line across a change of machine", () => {
  it("said on A, then B confirmed: the line is emptied and nothing is written", async () => {
    await show(on("engine-a", 1));
    await setLimit(30);
    await release(0);
    await frame();
    expect(line()).toBe(said(30));
    await show(on("engine-b", 2));
    await frame();
    expect(line()).toBe("");
    expect(written).toEqual(["", said(30), ""]);
  });

  it("a Turn time limit sent on A and answered after B is confirmed says nothing", async () => {
    await show(on("engine-a", 1));
    await setLimit(30);
    await show(on("engine-b", 2));
    await release(0);
    await frame();
    expect(line()).toBe("");
    expect(written).toEqual([""]);
  });

  it("a frame asked for on A that comes after B is confirmed says nothing", async () => {
    await show(on("engine-a", 1));
    await setLimit(30);
    await release(0);
    await show(on("engine-b", 2));
    await frame();
    expect(line()).toBe("");
    expect(written).toEqual([""]);
  });

  it("A to B to A: an answer held from the first A neither replaces nor empties the line said on the return", async () => {
    await show(on("engine-a", 1));
    await setLimit(30);
    await show(on("engine-b", 2));
    await show(on("engine-a", 3));
    await setLimit(40);
    await release(1);
    await frame();
    expect(line()).toBe(said(40));
    await release(0);
    await frame();
    expect(line()).toBe(said(40));
    expect(written).toEqual(["", said(40)]);
  });

  it("keeps the line through the first machine verified and a reconnect to the same one", async () => {
    await show(on(null, 0, "connecting"));
    await show(on("engine-a", 1));
    await setLimit(30);
    await release(0);
    await frame();
    await show(on("engine-a", 1, "reconnecting"));
    await show(on("engine-a", 2));
    await frame();
    expect(line()).toBe(said(30));
    expect(written).toEqual(["", said(30)]);
  });
});

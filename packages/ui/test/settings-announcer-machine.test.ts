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
  CHANGED_WHILE_CHOOSING,
  CONNECTION_CHANGED,
  initialAccountsState,
  initialState,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
  type ConnectionState,
  type HostInfo,
} from "@clawtrate/core";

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
// A plain stand-in for the modal: what it holds, under its test id.
vi.mock("../src/bots/Dialog.tsx", async () => {
  const react = await import("react");
  return {
    Dialog: ({ testId, children }: { testId: string; children: React.ReactNode }) =>
      react.createElement("dialog", { "data-testid": testId }, children),
    FromSettings: react.createContext(false),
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
    canOperate: true,
    canManage: true,
    engine: true,
    checksTurnLimit: true,
    computer: "this Mac",
  }) as ConnectionState;

let state: ClawtrateState;
/** Each setTurnLimit sent, its answer held until released. */
let sends: (Extract<BridgeCommand, { type: "setTurnLimit" }> & {
  release: () => void;
  refuse: () => void;
})[] = [];
const bridge = {
  info,
  getState: () => state,
  subscribe: () => () => {},
  send: (command: BridgeCommand) =>
    command.type === "setTurnLimit"
      ? new Promise<void>((resolve, reject) =>
          sends.push({
            ...command,
            release: resolve,
            refuse: () => reject(new Error(CHANGED_WHILE_CHOOSING)),
          }),
        )
      : Promise.resolve(),
  invoke: () => new Promise(() => {}),
} as unknown as ClawtrateBridge;

const view = (connection: ConnectionState, turnLimitMinutes: number) => {
  state = { ...initialState, connection, turnLimitMinutes } as ClawtrateState;
  return createElement(BridgeProvider, {
    bridge,
    children: createElement(Settings, {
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
const show = async (connection: ConnectionState, minutes = 50) => {
  await act(() => {
    if (tree === undefined) tree = create(view(connection, minutes));
    else tree.update(view(connection, minutes));
  });
  note();
};
const field = () => tree!.root.findAllByProps({ "data-testid": "turn-limit" })[0]!.props;
const typeLimit = (value: string) =>
  act(() => (field().onChange as (event: unknown) => void)({ target: { value } }));
const blurLimit = () => act(() => (field().onBlur as () => void)());

/** The Turn time limit set to `minutes` and committed, as typed and Enter. */
const setLimit = async (minutes: number) => {
  await typeLimit(String(minutes));
  await act(() => (field().onKeyDown as (event: unknown) => void)({ key: "Enter" }));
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
const said = (minutes: number) => `Replies stop after ${minutes} minutes`;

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

it("#7943: a reconnect on the same computer keeps the edit if the reply limit still matches", async () => {
  await show(on("engine-a", 1));
  await typeLimit("11");
  await show(on("engine-a", 1, "reconnecting"));
  await show(on("engine-a", 2));
  await blurLimit();
  expect(sends[0]).toMatchObject({
    minutes: 11,
    stamp: { gatewayId: "engine-a", target: 1, hello: 2 },
  });
  await release(0);
  await typeLimit("22");
  await show(on("engine-a", 3), 90);
  await blurLimit();
  expect(sends).toHaveLength(1);
  expect(field().value).toBe("22");
  expect(field()["aria-invalid"]).toBe(true);
});

it("#7943: a pending reply-limit save is displayed only on its computer", async () => {
  await show(on("engine-a", 1));
  await setLimit(11);
  expect(field().value).toBe("11");
  await show(on("engine-b", 2), 90);
  expect(field().value).toBe("90");
  await release(0);
  expect(field().value).toBe("90");
});

it("#7943: a switch while typing or saving keeps the number and says nothing was sent", async () => {
  const refused = () => {
    expect(field().value).toBe("11");
    expect(
      tree!.root
        .findAllByProps({ role: "alert" })
        .some((row) => row.children.includes(CONNECTION_CHANGED)),
    ).toBe(true);
    expect(line()).toBe("");
  };
  await show(on("engine-a", 1));
  await setLimit(11);
  expect(sends[0]!.stamp).toEqual({ gatewayId: "engine-a", target: 1, hello: 1 });
  await show(on("engine-b", 2));
  await act(async () => sends[0]!.refuse());
  refused();
  await act(() =>
    (field().onKeyDown as (event: unknown) => void)({ key: "Escape", preventDefault() {} }),
  );
  expect(field().value).toBe("50");
  await typeLimit("11");
  await show(on("engine-a", 3));
  await blurLimit();
  refused();
  await blurLimit();
  refused();
  expect(sends).toHaveLength(1);
  await typeLimit("12");
  expect(field()["aria-invalid"]).toBeUndefined();
  await blurLimit();
  expect(sends[1]).toMatchObject({
    minutes: 12,
    stamp: { gatewayId: "engine-a", target: 1, hello: 3 },
  });
  await release(1);
});

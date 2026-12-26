// The question before Clawtrate signs in to a computer whose key isn't known here: when it opens,
// what Connect says yes to, and what everything else leaves undone.
import {
  type ClawtrateBridge,
  type ClawtrateState,
  initialState,
  type MachineRun,
} from "@clawtrate/core";
import { createRequire } from "node:module";
import { createElement } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { THIS_WINDOW } from "../src/OtherComputer.tsx";
import { TrustComputer } from "../src/TrustComputer.tsx";

type Node = {
  type: unknown;
  props: Record<string, unknown> & { onClick(): void; onClose(): void };
  children: (Node | string)[];
  findAll(match: (node: Node) => boolean): Node[];
};
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown, options: { createNodeMock(): unknown }): { root: Node; unmount(): void };
  act(work: () => Promise<void> | void): Promise<void>;
};

const KEY = { type: "ssh-ed25519", fingerprint: `SHA256:${"k9".repeat(21)}x` };
const OTHER = { ...KEY, fingerprint: `SHA256:${"z3".repeat(21)}y` };
const stopped = (change: Partial<MachineRun> = {}, key = KEY): MachineRun => ({
  name: "mac-mini",
  step: "connected",
  status: "stopped",
  results: { reach: { state: "host-unknown", key } as never },
  by: THIS_WINDOW,
  ...change,
});

let state: ClawtrateState;
const heard = new Set<() => void>();
const invoke = vi.fn();
const send = vi.fn();
let tree: ReturnType<typeof create>;

const show = (run: MachineRun | null, more: object = {}) =>
  act(() => {
    state = {
      ...state,
      connection: { ...state.connection, machine: { kept: null, run, ...more } },
    };
    for (const listener of heard) listener();
  });
/** The window, drawn from the state as the app draws it. */
function Drawn() {
  return createElement(TrustComputer, { connection: state.connection });
}
const redraw = async (run: MachineRun | null, more?: object) => {
  await show(run, more);
  await act(() => (tree as unknown as { update(element: unknown): void }).update(page()));
};
const page = () =>
  createElement(BridgeProvider, {
    bridge: {
      info: { kind: "desktop", version: "1.0.0" },
      getState: () => state,
      get: () => state,
      subscribe: (listener: () => void) => {
        heard.add(listener);
        return () => heard.delete(listener);
      },
      invoke,
      send,
    } as unknown as ClawtrateBridge,
    children: createElement(Drawn),
  });
const all = (type: string) => tree.root.findAll((node) => node.type === type);
const text = (node: Node | string): string =>
  typeof node === "string" ? node : node.children.map(text).join("");
const words = (type: string) => all(type).map(text);
const button = (name: string) => all("button").find((each) => text(each) === name)!;
const open = () => all("dialog").length === 1;

beforeEach(async () => {
  state = {
    ...initialState,
    connection: { ...initialState.connection, engine: true, computer: "this Mac" },
  };
  invoke.mockReset().mockResolvedValue({ state: "started" });
  send.mockReset();
  vi.stubGlobal("document", { activeElement: null });
  vi.stubGlobal("requestAnimationFrame", (work: () => void) => work());
  await act(() => {
    tree = create(page(), {
      createNodeMock: () => ({
        dataset: {},
        open: false,
        showModal() {},
        close() {},
        focus() {},
        hasAttribute: () => true,
        tabIndex: -1,
        getClientRects: () => [{}],
        querySelectorAll: () => [],
      }),
    });
  });
});
afterEach(async () => {
  await act(() => tree.unmount());
  heard.clear();
  vi.unstubAllGlobals();
});

it("#5442: asks about a new computer by its name, its key out of sight, with Cancel and Connect", async () => {
  expect(open()).toBe(false);
  await redraw(stopped());
  expect(words("h2")).toEqual(["Connect to mac-mini?"]);
  expect(words("p")[0]).toBe(
    "This Mac doesn't know mac-mini yet. Continue only if it's yours or you trust it.",
  );
  expect(words("button")).toEqual(["Cancel", "Connect"]);
  const [details] = all("details");
  expect(details!.props.open).toBeUndefined();
  expect(words("summary")).toEqual(["Show its key"]);
  expect(text(details!)).toContain(`${KEY.type}${KEY.fingerprint}`);
  expect(text(all("dialog")[0]!)).not.toMatch(/terminal|ssh /i);
});

it("#5442: says yes to the very key it shows, once for two presses", async () => {
  await redraw(stopped());
  await act(() => {
    button("Connect").props.onClick();
    button("Connect").props.onClick();
  });
  await act(() => button("Connect").props.onClick());
  expect(invoke.mock.calls).toEqual([
    [{ type: "machineAdd", name: "mac-mini", by: THIS_WINDOW, trust: KEY.fingerprint }],
  ]);
  // Its run is under way: the window goes, and one that stops at another key asks anew.
  await redraw(stopped({ status: "running", results: {} }));
  expect(open()).toBe(false);
  await redraw(stopped({}, OTHER));
  expect(open()).toBe(true);
  await act(() => button("Connect").props.onClick());
  expect(invoke.mock.calls.at(-1)![0]).toMatchObject({ trust: OTHER.fingerprint });
});

it("#5442: does nothing on Cancel or Escape, and stays away until the next run stops there", async () => {
  for (const leave of [
    () => button("Cancel").props.onClick(),
    () =>
      (all("dialog")[0]!.props.onCancel as (event: object) => void)({
        preventDefault() {},
        stopPropagation() {},
      }),
  ]) {
    await redraw(stopped());
    expect(open()).toBe(true);
    await act(leave);
    expect(open()).toBe(false);
    await redraw(stopped());
    expect(open()).toBe(false);
    await redraw(stopped({ status: "running", results: {} }));
  }
  expect(invoke).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});

it("#5442: opens only for a run this window pressed that stopped at a new computer's key", async () => {
  const { by: _, ...unpressed } = stopped();
  for (const [case_, run] of Object.entries({
    "another window's": stopped({ by: "another-window" }),
    "a bot's": unpressed,
    "one under way": stopped({ status: "running" }),
    "one that knew another key": stopped({
      results: { reach: { state: "ssh-failed", hostKey: true } as never },
    }),
    "a key that couldn't be read": stopped({
      results: { reach: { state: "host-unknown", why: "unread" } as never },
    }),
  })) {
    await redraw(run);
    expect(open(), case_).toBe(false);
  }
});

it("#5442: goes with the run it asks about, and asks about the next computer's own key", async () => {
  await redraw(stopped());
  await redraw(stopped({ name: "studio", status: "running", results: {} }));
  expect(open()).toBe(false);
  await redraw(stopped({ name: "studio" }, OTHER));
  expect(words("h2")).toEqual(["Connect to studio?"]);
  await act(() => button("Connect").props.onClick());
  expect(invoke.mock.calls).toEqual([
    [{ type: "machineAdd", name: "studio", by: THIS_WINDOW, trust: OTHER.fingerprint }],
  ]);
});

it("#5442: says why when another change to the computers runs, and Connect can be pressed again", async () => {
  invoke.mockResolvedValueOnce({ state: "busy" });
  await redraw(stopped());
  await act(() => button("Connect").props.onClick());
  expect(words("p")).toContain("A computer is being added or removed. Try again when that's done.");
  expect(open()).toBe(true);
  await act(() => button("Connect").props.onClick());
  expect(invoke).toHaveBeenCalledTimes(2);
  invoke.mockRejectedValueOnce(new Error("gone"));
  await redraw(stopped({ status: "running", results: {} }));
  await redraw(stopped());
  await act(() => button("Connect").props.onClick());
  await act(() => button("Connect").props.onClick());
  expect(invoke).toHaveBeenCalledTimes(4);
});

it("#5442: asks by its name here for one already added whose key is gone, and connects that one again", async () => {
  const home = { name: "Den", current: false, revoked: false, removal: null };
  const list = [{ ...home, id: "home-1", target: "mac-mini" }];
  await redraw(stopped({ again: true, step: "connect" }), { list });
  expect(words("h2")).toEqual(["Connect to Den again?"]);
  expect(words("p")[0]).toBe(
    "This Mac doesn't recognize Den at its current address, so it can't tell if it's the same computer. Continue only if it's yours or you trust it.",
  );
  await act(() => button("Connect").props.onClick());
  expect(invoke.mock.calls).toEqual([
    [
      {
        type: "machineConnectAgain",
        homeId: "home-1",
        by: THIS_WINDOW,
        trust: KEY.fingerprint,
      },
    ],
  ]);
});

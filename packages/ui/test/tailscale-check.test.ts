// Try again on Tailscale's prompt, once a check ended unanswered: what it repeats, and on which
// computer.
import {
  type ClawtrateBridge,
  type ClawtrateState,
  initialState,
  type MachineState,
} from "@clawtrate/core";
import { createRequire } from "node:module";
import { createElement } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { TailscaleCheckProvider, THIS_WINDOW } from "../src/OtherComputer.tsx";
import { MACHINES_WORDS } from "../src/setup/machine-words.ts";

type Node = {
  type: unknown;
  props: { onClick(): void };
  children: (Node | string)[];
  findAll(match: (node: Node) => boolean): Node[];
};
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(
    element: unknown,
    options: { createNodeMock(): unknown },
  ): { root: Node; update(element: unknown): void; unmount(): void };
  act(work: () => Promise<void> | void): Promise<void>;
};

let state: ClawtrateState;
const heard = new Set<() => void>();
const invoke = vi.fn();
const send = vi.fn();
let tree: ReturnType<typeof create>;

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
    children: createElement(TailscaleCheckProvider, {
      connection: state.connection,
      children: null,
    }),
  });
const show = (machine: MachineState) =>
  act(() => {
    state = { ...state, connection: { ...state.connection, machine } };
    for (const listener of heard) listener();
    tree.update(page());
  });
const all = (type: string) => tree.root.findAll((node) => node.type === type);
const text = (node: Node | string): string =>
  typeof node === "string" ? node : node.children.map(text).join("");
const again = () =>
  act(() =>
    all("button")
      .find((each) => text(each) === MACHINES_WORDS.checkAgain)!
      .props.onClick(),
  );
const alerts = () =>
  tree.root
    .findAll((node) => (node.props as { role?: string }).role === "alert" && node.type === "p")
    .map(text);

/** Studio, in use, with `check` held and then ended on the window's prompt. */
async function ended(check: { name: string; id?: string; target?: string }, revoked = false) {
  const kept = { name: "studio", current: true, revoked, removal: null };
  const own = { ...check, key: 1 };
  const machine = (at: "waiting" | "ended"): MachineState => ({
    kept,
    list: [{ ...kept, id: "studio-id", target: "studio" }],
    run: null,
    check: { ...own, state: at },
  });
  await show(machine("waiting"));
  await show(machine("ended"));
  expect(all("h2").map(text)).toEqual([MACHINES_WORDS.checkEnded(check.name)]);
  return machine("ended");
}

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

it("#5651: adds a computer that is still being added again, by the name ssh knows, and leaves the one in use alone", async () => {
  await ended({ name: "mini", target: "sam@mini.local" });
  await again();
  expect(invoke.mock.calls).toEqual([
    [{ type: "machineAdd", name: "sam@mini.local", by: THIS_WINDOW }],
  ]);
  expect(send).not.toHaveBeenCalled();
});

it("#5651: says that another change runs when it turns an Add away, until that change ends", async () => {
  const machine = await ended({ name: "mini", target: "mini.local" });
  await show({ ...machine, setup: { removal: true } });
  invoke.mockResolvedValue({ state: "busy" });
  await again();
  expect(alerts()).toEqual([MACHINES_WORDS.busy]);
  await show(machine);
  expect(alerts()).toEqual([]);
});

it("#5651: connects a listed computer again once its session ended, else retries it, as before", async () => {
  await ended({ name: "studio", id: "studio-id" }, true);
  await again();
  expect(invoke.mock.calls).toEqual([
    [{ type: "machineConnectAgain", homeId: "studio-id", by: THIS_WINDOW }],
  ]);
  expect(send).not.toHaveBeenCalled();
  await ended({ name: "studio", id: "studio-id" });
  await again();
  // One a host names with neither is the one in use.
  await ended({ name: "studio" });
  await again();
  expect(send.mock.calls).toEqual([
    [{ type: "retryBotHome", homeId: "studio-id" }],
    [{ type: "retry" }],
  ]);
  expect(invoke).toHaveBeenCalledOnce();
});

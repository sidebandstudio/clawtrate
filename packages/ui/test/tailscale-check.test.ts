// Try again on Tailscale's prompt, once a check ended unanswered: what it repeats, and on which
// computer.
import {
  type ClawtrateBridge,
  type ClawtrateState,
  initialState,
  type MachineCheck,
  type MachineState,
} from "@clawtrate/core";
import { createRequire } from "node:module";
import { createElement } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { TailscaleCheckProvider, THIS_WINDOW, useCheckLine } from "../src/OtherComputer.tsx";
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

/** A computer's page, which says its own check with the button that opens it or tries again. */
let ownPage: string | null = null;
function OwnLine() {
  const entry = state.connection.machine?.list?.find((each) => each.id === ownPage);
  const line = useCheckLine(state.connection, entry?.check ?? null);
  return line && createElement("a", { onClick: line.press }, line.label);
}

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
      children: createElement(OwnLine),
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
  ownPage = null;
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

/** Mini, listed and not in use, whose Install again stopped at a check nobody approved. */
const installEnded = (change: Partial<MachineState> = {}): MachineState => {
  const kept = { name: "studio", current: true, revoked: false, removal: null };
  const check = { name: "mini", id: "mini-id", target: "sam@mini.local", key: 2, state: "ended" };
  return {
    kept,
    list: [
      { ...kept, id: "studio-id", target: "studio" },
      {
        ...{ ...kept, id: "mini-id", target: "sam@mini.local", name: "mini", current: false },
        ...{ revoked: true, check: check as MachineCheck },
      },
    ],
    run: null,
    check: check as MachineCheck,
    ...change,
  };
};
const installs = [[{ type: "machineAdd", name: "sam@mini.local", by: THIS_WINDOW }]];

it("#5680: Try again on the prompt installs again on a listed computer, in use or not, where an install was asked", async () => {
  await ended({ name: "studio", id: "studio-id", target: "studio" });
  await again();
  await ended({ name: "studio", id: "studio-id", target: "studio" }, true);
  await again();
  expect(invoke.mock.calls).toEqual(
    Array(2).fill([{ type: "machineAdd", name: "studio", by: THIS_WINDOW }]),
  );
  expect(send).not.toHaveBeenCalled();
});

it("#5680: closed with Later, the computer's own page still installs again, and says there when another change runs", async () => {
  ownPage = "mini-id";
  const machine = installEnded();
  await show({ ...machine, check: { ...machine.check!, state: "waiting" } });
  await show(machine);
  await act(() =>
    all("button")
      .find((each) => text(each) === MACHINES_WORDS.later)!
      .props.onClick(),
  );
  expect(all("h2")).toEqual([]);

  invoke.mockResolvedValue({ state: "busy" });
  await act(() => all("a")[0]!.props.onClick());
  expect(invoke.mock.calls).toEqual(installs);
  expect(all("h2").map(text)).toEqual([MACHINES_WORDS.checkEnded("mini")]);
  expect(alerts()).toEqual([MACHINES_WORDS.busy]);
  expect(send).not.toHaveBeenCalled();
});

it("#6056: a listed computer opens Verify even when its check and an earlier Add share a key", async () => {
  await ended({ name: "spare", target: "spare" });
  await act(() =>
    all("button")
      .find((each) => text(each) === MACHINES_WORDS.later)!
      .props.onClick(),
  );
  const machine = installEnded();
  await show({ ...machine, check: { ...machine.check!, key: 1, state: "waiting" } });
  expect(all("h2").map(text)).toEqual([MACHINES_WORDS.checkTitle("mini")]);
  await act(() =>
    all("button")
      .find((each) => text(each) === MACHINES_WORDS.verify)!
      .props.onClick(),
  );
  expect(send.mock.calls).toEqual([[{ type: "machineVerify", homeId: "mini-id", key: 1 }]]);
  expect(all("h2").map(text)).toEqual([]);
});

it("#6056: a listed check that clears closes its prompt even when an older Add still says it ended", async () => {
  const previous = await ended({ name: "spare", target: "spare" });
  const machine = installEnded();
  await show({ ...machine, check: { ...machine.check!, state: "waiting" } });
  expect(all("h2").map(text)).toEqual([MACHINES_WORDS.checkTitle("mini")]);
  await show(previous);
  expect(all("h2").map(text)).toEqual([]);
});

it("#6056: Try again after an expired Add repeats the listed computer's install, Connect again or reconnect", async () => {
  const machine = installEnded();
  for (const way of ["install", "connect", "reconnect"]) {
    await ended({ name: "spare", target: "spare" });
    const check: MachineCheck =
      way === "install" ? machine.check! : { name: "mini", id: "mini-id", key: 2, state: "ended" };
    const list = machine.list!.map((entry) =>
      entry.id === check.id ? { ...entry, revoked: way !== "reconnect" } : entry,
    );
    await show({ ...machine, list, check: { ...check, state: "waiting" } });
    expect(all("h2").map(text)).toEqual([MACHINES_WORDS.checkTitle("mini")]);
    await show({ ...machine, list, check });
    expect(all("h2").map(text)).toEqual([MACHINES_WORDS.checkEnded("mini")]);
    await again();
  }
  expect(invoke.mock.calls).toEqual([
    ...installs,
    [{ type: "machineConnectAgain", homeId: "mini-id", by: THIS_WINDOW }],
  ]);
  expect(send.mock.calls).toEqual([[{ type: "retryBotHome", homeId: "mini-id" }]]);
});

it("#6056: Verify for a first Add sends its target and the key the prompt showed", async () => {
  await show({
    kept: null,
    run: null,
    check: { name: "spare", target: "spare.local", key: 11, state: "waiting" },
  });
  await act(() =>
    all("button")
      .find((each) => text(each) === MACHINES_WORDS.verify)!
      .props.onClick(),
  );
  expect(send.mock.calls).toEqual([[{ type: "machineVerify", target: "spare.local", key: 11 }]]);
});

it.each([
  { when: "while the first check waits", gap: false },
  { when: "between retries in the same wait", gap: true },
])(
  "#6056: Later lasts when another computer takes the prompt $when, and a new wait opens it",
  async ({ gap }) => {
    const machine = installEnded();
    const studio = machine.list![0]!;
    const mini = machine.list![1]!;
    const first = { name: "studio", id: "studio-id", key: 1, state: "waiting" } as const;
    const second = { ...machine.check!, state: "waiting" } as const;
    const waiting = (check: MachineCheck) =>
      show({ ...machine, list: [{ ...studio, check }, mini], check });
    await waiting(first);
    await act(() =>
      all("button")
        .find((each) => text(each) === MACHINES_WORDS.later)!
        .props.onClick(),
    );
    if (gap) await show({ kept: machine.kept, run: null, list: machine.list! });
    await show({
      ...machine,
      list: [gap ? studio : { ...studio, check: first }, { ...mini, check: second }],
      check: second,
    });
    expect(all("h2").map(text)).toEqual([MACHINES_WORDS.checkTitle("mini")]);
    await waiting(first);
    expect(all("h2").map(text)).toEqual([]);
    await waiting({ ...first, key: 3 });
    expect(all("h2").map(text)).toEqual([MACHINES_WORDS.checkTitle("studio")]);
  },
);

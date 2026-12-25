// Settings › Your iPhone, mounted on Computers as Settings mounts it: each press makes one code
// on the computer current at the press, and only from a row offering Make a code. A row that is
// busy, stopped, or not there yet is only shown, and the press never comes back to make a code
// later. Every name is made up.
import { createRequire } from "node:module";
import type * as React from "react";
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  initialState,
  type ClawtrateBridge,
  type ConnectionState,
  type HostInfo,
  type OtherComputerPhoneCode,
} from "@clawtrate/core";

type Instance = {
  type: unknown;
  props: Record<string, unknown> & { children?: unknown };
  children: (Instance | string)[];
  findAll(test: (node: Instance) => boolean): Instance[];
};
type Renderer = {
  root: Instance;
  toJSON(): unknown;
  update(element: unknown): void;
  unmount(): void;
};
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown): Renderer;
  act(work: () => Promise<void> | void): Promise<void>;
};
vi.mock("../src/bots/Dialog.tsx", async () => {
  const react = await import("react");
  return {
    Dialog: ({ testId, children }: { testId: string; children: React.ReactNode }) =>
      react.createElement("dialog", { "data-testid": testId }, children),
  };
});
vi.stubGlobal("document", { activeElement: null });

const { BridgeProvider } = await import("../src/bridge.tsx");
const { OtherPhone } = await import("../src/OtherComputer.tsx");
const { useEngineMachines } = await import("../src/setup/MachinesSection.tsx");

const base: ConnectionState = {
  ...initialState.connection,
  status: "connected",
  gatewayUrl: "ws://127.0.0.1:1/ws",
  gatewayId: "gw",
  serverVersion: "1.0.0",
  canOperate: true,
  canManage: true,
  engine: true,
  computer: "this Mac",
};
/** The bots on a computer added over SSH. */
const onBox = (change: Partial<ConnectionState> = {}): ConnectionState => ({
  ...base,
  computer: "homelab",
  otherComputer: { name: "homelab", host: "homelab", current: true, here: "this Mac" },
  machine: { kept: { name: "homelab", current: true, revoked: false, removal: null }, run: null },
  ...change,
});
/** The bots on a computer added with a setup code. */
const onCode = (): ConnectionState => ({
  ...base,
  computer: "studio",
  otherComputer: {
    name: "studio",
    host: "studio.example.invalid",
    current: true,
    here: "this Mac",
  },
});
const setupRun = { name: "homelab", status: "running" } as NonNullable<
  ConnectionState["machine"]
>["run"];

/** Each code asked for, its answer held until the test gives it. */
let asks: { command: { type: string }; answer: (code: OtherComputerPhoneCode) => void }[] = [];
/** Each command sent, such as Install again's machineAdd. */
let sent: { type: string }[] = [];
let connection = base;
let state = { ...initialState, connection };
const bridge = {
  info: { kind: "desktop", version: "1.0.0" } as HostInfo,
  getState: () =>
    state.connection === connection ? state : (state = { ...initialState, connection }),
  subscribe: () => () => {},
  send: (command: { type: string }) => {
    sent.push(command);
    return Promise.resolve();
  },
  invoke: (command: { type: string }) =>
    command.type === "machinesFound"
      ? Promise.resolve([])
      : new Promise((answer) => asks.push({ command, answer })),
} as unknown as ClawtrateBridge;
const codes = () => asks.filter((each) => each.command.type === "otherComputerPhoneCode");

function Pane({ phoneAsk, active }: { phoneAsk: number; active: boolean }) {
  const view = useEngineMachines({
    active,
    connection,
    hereState: null,
    toNav: null,
    onClose: () => {},
    phoneAsk,
    onPhone: () => {},
  });
  return createElement("main", null, view.body);
}
const element = (phoneAsk: number, active = true) =>
  createElement(BridgeProvider, { bridge, children: createElement(Pane, { phoneAsk, active }) });

let shown: Renderer;
const mount = async (at: ConnectionState) => {
  connection = at;
  await act(async () => {
    shown = create(element(0));
  });
};
/** Settings after `phoneAsk` presses of Your iPhone, on `at` (unchanged if not given). */
const press = async (phoneAsk: number, at: ConnectionState = connection, active = true) => {
  connection = at;
  await act(async () => shown.update(element(phoneAsk, active)));
};
const text = () => JSON.stringify(shown.toJSON());
const textOf = (node: Instance | string): string =>
  typeof node === "string" ? node : node.children.map(textOf).join("");
const button = (label: string) =>
  shown.root.findAll((node) => node.type === "button" && textOf(node).includes(label))[0]!;

afterEach(async () => {
  await act(() => shown?.unmount());
  asks = [];
  sent = [];
});

describe("#3737: Your iPhone makes a code only from a row offering Make a code", () => {
  it("#3737: a computer added with a setup code asks for one code at a time, and again once it is answered", async () => {
    await mount(onCode());
    await press(1);
    expect(codes()).toHaveLength(1);
    await press(2);
    await act(() => (button("Make a code").props.onClick as () => void)());
    expect(codes()).toHaveLength(1);
    await act(async () => codes()[0]!.answer({ kind: "failed" }));
    await press(3);
    expect(codes()).toHaveLength(2);
  });

  it("#3737: while Clawtrate is set up on a computer, the press only shows its row, which says why, and no code follows the setup", async () => {
    await mount(onBox({ machine: { kept: onBox().machine!.kept, run: setupRun } }));
    await press(1);
    expect(codes()).toHaveLength(0);
    expect(text()).toContain("Setting up homelab. Make a code once it's done.");
    await press(1, onBox());
    expect(codes()).toHaveLength(0);
    expect(text()).toContain("Makes a setup code for homelab.");
  });

  it.each<[OtherComputerPhoneCode, string]>([
    [{ kind: "refused", state: "not-installed" }, "Install again"],
    [{ kind: "refused", state: "not-running" }, "Try again"],
  ])(
    "#3737: a row that stopped (%j) keeps its %s for a press of its own",
    async (stopped, label) => {
      await mount(onBox());
      await press(1);
      await act(async () => codes()[0]!.answer(stopped));
      expect(button(label)).toBeDefined();
      await press(2);
      expect(codes()).toHaveLength(1);
      expect(sent.filter((each) => each.type === "machineAdd")).toHaveLength(0);
      expect(button(label)).toBeDefined();
    },
  );
});

describe("#3737: Your iPhone's press belongs to the computer current at the press", () => {
  it("#3737: a computer not connected yet makes no code once it connects", async () => {
    await mount(onBox({ status: "connecting" }));
    await press(1);
    expect(codes()).toHaveLength(0);
    await press(1, onBox());
    expect(codes()).toHaveLength(0);
    expect(text()).toContain("Makes a setup code for homelab.");
  });

  it("#3737: Computers left before the row could take the press makes no code when opened again", async () => {
    await mount(onBox({ status: "connecting" }));
    await press(1, connection, false);
    await press(1, onBox(), false);
    await press(1, onBox(), true);
    expect(codes()).toHaveLength(0);
  });
});

describe("#4124: a phone's code on this Mac's background bots", () => {
  afterEach(() => vi.useRealTimers());

  it("#4124: a code that expired is no longer offered, and Make a code takes its place", async () => {
    vi.useFakeTimers();
    await mount({
      ...base,
      scopes: ["read", "operate", "manage"],
      phoneCodes: true,
      tunnel: { on: true, available: true },
      lan: { on: false, listening: false },
      backgroundEngine: { state: "open", launcher: true, app: "on" },
    });
    await press(1);
    const made = async (link: string) => {
      const { answer } = codes().at(-1)!;
      const expiresAtMs = Date.now() + 5 * 60_000;
      await act(async () => answer({ kind: "made", link, expiresAtMs }));
    };
    const wait = (ms: number) => act(async () => void vi.advanceTimersByTime(ms));
    await made("first-code");
    await wait(5 * 60_000 - 1);
    expect(text()).toContain("first-code");
    expect(button("Make a code")).toBeUndefined();
    await wait(1);
    expect(text()).not.toContain("first-code");
    expect(text()).toContain("This code has expired.");
    await act(() => (button("Make a code").props.onClick as () => void)());
    await made("second-code");
    expect(codes()).toHaveLength(2);
    expect(text()).toContain("second-code");
    expect(text()).not.toContain("This code has expired.");
  });
});

describe("#5146: a phone's code that another program's port stops", () => {
  const taken = { kind: "port-taken", port: 4791 } as const;
  const SENTENCE =
    "Another program on this Mac is in the way (port 4791). Quit it, or restart this Mac, then press Try again.";
  /** A device of this Mac's background engine: its Wi-Fi is on and doesn't listen. */
  const background: ConnectionState = {
    ...base,
    scopes: ["read", "operate", "manage"],
    phoneCodes: true,
    lan: { on: true, listening: false },
    backgroundEngine: { state: "open", launcher: true, app: "on" },
  };
  /** The phone's row on This Mac's page, opened anew. */
  const opened = async () => {
    connection = background;
    const phone = createElement(OtherPhone, { other: { name: "this Mac" }, ask: 0, onAsked() {} });
    await act(async () => {
      shown = create(createElement(BridgeProvider, { bridge, children: phone }));
    });
  };
  const row = () => shown.root.findAll((node) => node.props["data-testid"] === "other-phone")[0]!;
  const labels = () =>
    row()
      .findAll((node) => node.type === "button")
      .map(textOf);
  const pressed = (label: string) => act(() => (button(label).props.onClick as () => void)());
  const answered = (code: OtherComputerPhoneCode) => act(async () => codes().at(-1)!.answer(code));

  it("#5146: the page names the port and its button reads Try again, until a press gives another answer", async () => {
    await opened();
    expect(labels()).toEqual(["Make a code"]);
    await pressed("Make a code");
    await answered(taken);
    expect(textOf(row())).toContain(SENTENCE);
    expect(labels()).toEqual(["Try again"]);

    // Asked again, the button keeps its words, and a second press asks for nothing more.
    await pressed("Try again");
    await pressed("Try again");
    expect(codes()).toHaveLength(2);
    expect(labels()).toEqual(["Try again"]);
    await answered(taken);
    expect(textOf(row())).toContain(SENTENCE);

    for (const other of [{ kind: "failed" }, { kind: "no-key", why: "gone" }] as const) {
      await pressed(labels()[0]!);
      await answered(taken);
      await pressed("Try again");
      await answered(other);
      expect(labels()[0]).toBe("Make a code");
      expect(textOf(row())).not.toContain("port");
    }

    // The port is free: the code takes the button's place.
    await pressed("Make a code");
    await answered(taken);
    await pressed("Try again");
    const expiresAtMs = Date.now() + 5 * 60_000;
    await answered({ kind: "made", link: "made-up-link", expiresAtMs });
    expect(text()).toContain("made-up-link");
    expect(button("Try again")).toBeUndefined();
    expect(textOf(row())).not.toContain("port");
  });

  it("#4124: with no network on this Mac the page says to join one, and its button reads Try again", async () => {
    await opened();
    await pressed("Make a code");
    await answered({ kind: "no-network" });
    expect(textOf(row())).toContain(
      "This Mac isn't on a Wi-Fi or local network right now. Join one, then press Try again.",
    );
    expect(labels()).toEqual(["Try again"]);
    await pressed("Try again");
    const expiresAtMs = Date.now() + 5 * 60_000;
    await answered({ kind: "made", link: "made-up-link", expiresAtMs });
    expect(text()).toContain("made-up-link");
    expect(textOf(row())).not.toContain("network right now");
  });

  it("#5146: the page opened anew says Make a code again", async () => {
    await opened();
    await pressed("Make a code");
    await answered(taken);
    expect(labels()).toEqual(["Try again"]);
    await act(() => shown.unmount());
    await opened();
    expect(labels()).toEqual(["Make a code"]);
    expect(textOf(row())).not.toContain("port");
  });
});

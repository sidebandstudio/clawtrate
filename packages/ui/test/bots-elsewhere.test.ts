// Another computer for the bots is offered only by an engine that says its bots can work on one
// (#2535): Add computer's code, Move bots, Let a computer bring its bots, and Works on. The pages are
// mounted on the state the engine's client folds from a shell; every name is made up.
import {
  initialAccountsState,
  initialState,
  readWorkInvitation,
  type BotHome,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
  type ConnectionState,
  type HostInfo,
} from "@clawtrate/core";
import { createRequire } from "node:module";
import type * as React from "react";
import { createElement } from "react";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { foldAccounts } from "../../engine-client/src/fold/accounts.ts";
import * as clipboard from "../src/clipboard.ts";
import { foldShell } from "../../engine-client/src/fold/shell.ts";

type Instance = {
  type: unknown;
  props: Record<string, unknown>;
  children: (Instance | string)[];
  findAll(test: (node: Instance) => boolean): Instance[];
};
type Renderer = { root: Instance; unmount(): void };
// The renderer the phone app's tests use, taken from where it is installed.
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown): Renderer;
  act(work: () => Promise<void> | void): Promise<void>;
};
vi.mock("../src/bots/Dialog.tsx", async () => {
  const react = await import("react");
  return {
    Dialog: ({
      testId,
      children,
      onClose,
    }: {
      testId: string;
      children: React.ReactNode;
      onClose: () => void;
    }) => react.createElement("dialog", { "data-testid": testId, onClose }, children),
  };
});
vi.stubGlobal("document", { activeElement: null, getElementById: () => null });
vi.stubGlobal("requestAnimationFrame", () => 0);
vi.stubGlobal("cancelAnimationFrame", () => {});
vi.stubGlobal("innerHeight", 900);

const { BridgeProvider } = await import("../src/bridge.tsx");
const { ConnectOtherSheet } = await import("../src/OtherComputer.tsx");
const { BotSettings } = await import("../src/bots/BotSettings.tsx");
const { useEngineMachines } = await import("../src/setup/MachinesSection.tsx");

const connection: ConnectionState = {
  ...initialState.connection,
  status: "connected",
  gatewayUrl: "ws://127.0.0.1:1/ws",
  gatewayId: "gw",
  target: 1,
  connectedAt: 9,
  canOperate: true,
  canManage: true,
  engine: true,
  computer: "this Mac",
  scopes: ["read", "operate", "manage", "owner"],
};
const read = { gatewayId: "gw", target: 1, connectedAt: 9 };

const bot = (id: string, name: string, worksOn?: string) => ({
  id,
  name,
  label: null,
  createdAt: 1,
  checkIns: 0,
  nextCheckInAt: null,
  picture: null,
  agent: "codex",
  model: null,
  effort: null,
  fast: false,
  permissions: "full",
  subscription: "codex",
  status: "ready",
  failure: null,
  nameBy: null,
  previousName: null,
  renameId: null,
  commandsRev: 0,
  pictureRev: 0,
  ...(worksOn && { worksOn }),
});
const machine = (id: string, name: string) => ({
  id,
  name,
  createdAt: 1,
  lastSeenAt: 1,
  connected: true,
});
/** This Mac's engine: Pip works on it, Otto on the MacBook Air, and none on the Studio. */
const SHELL = {
  t: "shell",
  sequence: 1,
  tasks: [],
  bots: [bot("pip", "Pip"), bot("otto", "Otto", "air")],
  machines: [machine("air", "MacBook Air"), machine("studio", "Studio")],
  work: { joined: true, computer: "office.local" },
  subscriptions: [
    { id: "codex", agent: "codex", name: "Codex", isDefault: true, limits: null, out: null },
  ],
  agents: [{ agent: "codex", state: "ready", modelsListed: true, models: [] }],
};

function stateOf(more: object): ClawtrateState {
  const shell = { ...SHELL, ...more } as unknown as Parameters<typeof foldShell>[1];
  const state = foldShell({ ...initialState, connection }, shell, read);
  const { accounts } = foldAccounts(state, shell, read, 9);
  return { ...state, accounts: { ...initialAccountsState, ...accounts, status: "ready" } };
}

let localWork: ClawtrateBridge["localWork"];
let shown: Renderer;
let sent: BridgeCommand[] = [];
let removal: Promise<{ kind: "failed" }> | undefined;
/** The address the work code made comes with. */
let codeHost: string | null = null;
/** How the host answers that this app forgets a computer. */
let forgotten: "removed" | "not-found" = "removed";
/** The pin and the key it comes with. */
const workKey = "A".repeat(43);
const workEngine = "12345678-1234-4567-8901-123456789abc";
let codeKeys: { pin?: string; key?: string } = { key: workKey };
/** Gives what is mounted another state, as the host does when the engine says something new. */
let become: (next: ClawtrateState) => Promise<void>;
async function mount(
  first: ClawtrateState,
  child: React.ReactElement,
  pasteSetupLink?: ClawtrateBridge["pasteSetupLink"],
) {
  let state = first;
  const listeners = new Set<() => void>();
  become = (next) =>
    act(() => {
      state = next;
      for (const listener of listeners) listener();
    });
  const bridge = {
    info: { kind: "desktop", version: "1.0.0", readOnly: false } as HostInfo,
    getState: () => state,
    pasteSetupLink,
    localWork,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    send: () => new Promise(() => {}),
    invoke: (command: BridgeCommand) => {
      sent.push(command);
      // One its SSH settings name, so Add computer goes to that name first (#5715).
      if (command.type === "machinesFound")
        return Promise.resolve([
          { name: "attic", names: ["attic"], from: ["ssh"], windows: false, online: null },
        ]);
      if (command.type === "workMachineRemove")
        return removal ?? Promise.resolve({ kind: "removed" });
      if (command.type === "otherComputerRead")
        return Promise.resolve({ kind: "read", host: command.text, here: false });
      if (command.type === "otherComputerForget") return Promise.resolve({ state: forgotten });
      if (command.type === "workCode")
        return Promise.resolve({
          ...{ kind: "made", code: "MADEUPCODEABCDEFGHIJ", expiresAt: Date.now() + 60_000 },
          ...{ host: codeHost, engineId: workEngine, ...codeKeys },
        });
      return new Promise(() => {});
    },
  } as unknown as ClawtrateBridge;
  await act(async () => {
    shown = create(createElement(BridgeProvider, { bridge, children: child }));
  });
}
afterEach(async () => {
  await act(() => shown.unmount());
  sent = [];
  localWork = undefined;
  removal = undefined;
  codeHost = null;
  codeKeys = { key: workKey };
});

const textOf = (node: Instance | string): string =>
  typeof node === "string" ? node : node.children.map(textOf).join("");
const text = () => textOf(shown.root);
const parts = (testId: string) =>
  shown.root.findAll(
    (node) => typeof node.type === "string" && node.props["data-testid"] === testId,
  );
const buttons = (label: string) =>
  shown.root.findAll((node) => node.type === "button" && textOf(node).startsWith(label));
const press = (label: string) =>
  act(async () => (buttons(label).at(-1)!.props.onClick as () => void)());

/** Settings › Computers, as Settings mounts it. */
function Computers({ connection }: { connection: ConnectionState }) {
  const view = useEngineMachines({
    active: true,
    connection,
    hereState: null,
    toNav: null,
    onClose: () => {},
    phoneAsk: 0,
    onPhone: () => {},
  });
  return createElement("main", null, view.body);
}
const computers = (state: ClawtrateState) =>
  mount(state, createElement(Computers, { connection: state.connection }));
const settingsOf = (state: ClawtrateState, id: string) =>
  mount(
    state,
    createElement(BotSettings, {
      bot: state.bots.find((each) => each.id === id)!,
      accounts: state.accounts,
      bots: state.bots,
      tasks: [],
      transcripts: {},
      connection,
      visible: true,
      announce: () => {},
    }),
  );
/** The computers Works on lists; none where a bot's settings have no Works on. */
const worksOn = () =>
  shown.root
    .findAll((node) => node.props.testId === "works-on" && Array.isArray(node.props.choices))
    .flatMap((node) => (node.props.choices as { label: string }[]).map((each) => each.label));

const YES = { botsElsewhere: true };
/** One that says no, and one that says nothing, as every engine from before it. */
const NOT = [
  ["says no", { botsElsewhere: false }],
  ["says nothing", {}],
] as const;

describe("Add computer with a setup code", () => {
  const field = () =>
    parts("other-computer")[0]!.findAll((node) => node.type === "input")[0]!.props;
  const edit = (value: string) =>
    act(() =>
      (field().onChange as (event: { target: { value: string } }) => void)({ target: { value } }),
    );

  it("#8055: the code stays with the computer being connected until the attempt finishes", async () => {
    const first = Promise.withResolvers<{ kind: "failed"; name: string }>();
    const close = vi.fn();
    const add = vi.fn((text: string, name: string) => ({
      text,
      name,
      answer: text === "studio" ? first.promise : Promise.resolve({ kind: "connected" as const }),
    }));
    await mount(
      stateOf(YES),
      createElement(ConnectOtherSheet, {
        here: "this Mac",
        initial: "studio",
        onAdd: add,
        onClose: close,
      }),
    );
    await press("Connect");
    await edit("office");
    expect(field().value).toBe("studio");
    expect(field().readOnly).toBe(true);
    expect(text()).toContain("It leads to studio");
    await press("Connect");
    expect(add).toHaveBeenCalledTimes(1);
    await act(() => first.resolve({ kind: "failed", name: "studio" }));
    expect(close).not.toHaveBeenCalled();
    expect(text()).toContain("Couldn't connect to studio.");
    expect(field().readOnly).toBe(false);
    await edit("office");
    expect(text()).toContain("It leads to office");
    expect(parts("other-problem")).toHaveLength(0);
    await press("Connect");
    expect(add).toHaveBeenLastCalledWith("office", "office", undefined);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("#8055: a late Paste cannot replace a typed code or put an old error above it", async () => {
    const old = Promise.withResolvers<string | null>();
    const latest = Promise.withResolvers<string | null>();
    const failed = Promise.withResolvers<string | null>();
    const paste = vi
      .fn<() => Promise<string | null>>()
      .mockReturnValueOnce(old.promise)
      .mockReturnValueOnce(latest.promise)
      .mockReturnValueOnce(failed.promise);
    await mount(
      stateOf(YES),
      createElement(ConnectOtherSheet, {
        here: "this Mac",
        initial: "",
        onClose() {},
      }),
      paste,
    );
    await press("Paste");
    await press("Paste");
    await act(() => old.resolve("studio"));
    expect(field().value).toBe("");
    await edit("office");
    await act(() => latest.resolve("studio"));
    expect(field().value).toBe("office");
    await edit("");
    await press("Paste");
    await edit("office");
    await act(() => failed.reject(new Error("clipboard unavailable")));
    expect(field().value).toBe("office");
    expect(parts("other-problem")).toHaveLength(0);
    expect(text()).toContain("It leads to office");
  });
});

describe("an engine that says its bots can work on another computer", () => {
  it("#8679: Leave asks once, Cancel keeps the join and only Stop ends it on this Mac", async () => {
    const home = { id: "local", name: "Office" };
    const answer = Promise.withResolvers<null>();
    const ask = vi.fn<NonNullable<ClawtrateBridge["localWork"]>>(async (request) =>
      request.kind === "read" ? home : answer.promise,
    );
    localWork = ask;
    await computers(stateOf({}));
    await press("Leave");
    expect(text()).toContain("Stop letting bots from Office work on this Mac?");
    expect(text()).toContain("Any runs from Office on this Mac will stop.");
    await press("Cancel");
    expect(parts("leave-work")).toHaveLength(0);
    expect(ask.mock.calls).toEqual([[{ kind: "read" }]]);
    await press("Leave");
    await press("Stop");
    await press("Stopping…");
    expect(ask.mock.calls).toEqual([[{ kind: "read" }], [{ kind: "leave", home }]]);
    expect(buttons("Cancel").at(-1)!.props.disabled).toBe(true);
    await act(async () => answer.resolve(null));
    expect(buttons("Leave")).toHaveLength(0);
    expect(parts("leave-work")).toHaveLength(0);
    expect(sent.some((command) => command.type === "workMachineRemove")).toBe(false);
  });

  it("#8679: an uncertain Stop keeps the computer listed until the app confirms it left", async () => {
    const home = { id: "local", name: "Office" };
    let available = false;
    localWork = async (request) =>
      request.kind === "read" ? home : available ? null : "unavailable";
    await computers(stateOf({}));
    await press("Leave");
    await press("Stop");
    expect(text()).toContain("Couldn’t confirm that this Mac left.");
    expect(buttons("Leave")).toHaveLength(1);
    available = true;
    await press("Stop");
    expect(buttons("Leave")).toHaveLength(0);
  });

  it("#7048: removing a work computer blocks Cancel and Escape until failure and closes on retry", async () => {
    const reply = Promise.withResolvers<{ kind: "failed" }>();
    removal = reply.promise;
    await computers(stateOf(YES));
    await press("Studio");
    await press("Remove Studio");
    await press("Cancel");
    const calls = () => sent.filter((command) => command.type === "workMachineRemove");
    expect(calls()).toHaveLength(0);
    await press("Remove Studio");
    await press("Remove");
    expect(buttons("Cancel").at(-1)!.props.disabled).toBe(true);
    const sheet = () => parts("work-machine-remove")[0];
    await act(() => (sheet()!.props.onClose as () => void)());
    expect(sheet()).toBeDefined();
    await press("Removing…");
    expect(calls()).toHaveLength(1);
    await act(async () => reply.resolve({ kind: "failed" }));
    expect(buttons("Cancel").at(-1)!.props.disabled).toBe(false);
    removal = undefined;
    await press("Try again");
    expect(sheet()).toBeUndefined();
    expect(calls()).toHaveLength(2);
  });

  it("#2535: Add computer offers a code for one to join with, beside SSH", async () => {
    await computers(stateOf(YES));
    await press("Add computer");
    expect(text()).toContain("Run your bots on another computer");
    expect(buttons("Make a code")).toHaveLength(1);
    expect(buttons("Set up over SSH")).toHaveLength(1);
    expect(parts("add-machine")).toHaveLength(0);
  });

  it("#8027: Add computer replaces an expired code and Copy with a way to make a new code", async () => {
    await computers(stateOf(YES));
    await press("Add computer");
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    codeHost = "office.local";
    await press("Make a code");
    await act(() => {
      vi.advanceTimersByTime(59_999);
    });
    expect(buttons("Copy code")).toHaveLength(1);
    await act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(buttons("Copy code")).toHaveLength(0);
    expect(text()).toContain("This code has expired.");
    expect(sent.filter((command) => command.type === "workCode")).toHaveLength(1);
    await press("Make a code");
    expect(sent.filter((command) => command.type === "workCode")).toHaveLength(2);
    expect(buttons("Copy code")).toHaveLength(1);
    expect(text()).not.toContain("This code has expired.");
  });

  it.each([
    ["this Mac", "This Mac", false],
    ["this PC", "This PC", false],
    ["this computer", "This computer", false],
    ["This old Mac", "This old Mac", true],
    ["this old Mac", "this old Mac", true],
  ])("#2531: a sentence names %s so, and %s at its head", async (home, atStart, named) => {
    const shell = stateOf(YES);
    const homes = [
      { id: "here", name: "this Mac", kind: "here", current: false },
      { id: "other", name: home, kind: "code", current: true },
    ].map((each) => ({ ...each, connected: true, gatewayId: each.id, bots: [], tasksByBot: {} }));
    const otherComputer = { name: home, host: "office.local", current: true, here: "this Mac" };
    const state = {
      ...shell,
      ...(named && { botHomeId: "other", botHomes: homes as unknown as BotHome[] }),
      connection: { ...connection, computer: home, ...(named && { otherComputer }) },
    };
    await computers(state);
    await press("Studio");
    expect(buttons(`Remove Studio from ${home}…`)).toHaveLength(1);
    await press("Remove Studio");
    const sheet = () => textOf(parts("work-machine-remove")[0]!);
    expect(sheet()).toContain(`Remove Studio from ${home}?Studio stops running bots for ${home}.`);
    await press("Remove");
    expect(text()).toContain(`Removed Studio from ${home}.`);
    await press("MacBook Air");
    await press("Remove MacBook Air");
    expect(sheet()).toContain(`Otto needs a subscription on ${home} before it can work there.`);
    await act(() => shown.unmount());

    for (const host of [null, "office.local"]) {
      codeHost = host;
      await computers(state);
      await press("Add computer");
      expect(text()).toContain(`Your bots stay on ${home}.`);
      await press("Make a code");
      expect(text()).toContain(
        host === null
          ? `${atStart} has no address another computer can reach yet`
          : `Whoever controls ${home} can then do anything on the other computer that you can.`,
      );
      if (host === null) await act(() => shown.unmount());
    }
  });

  it("#4551: Copy code carries the engine key or the pin for the same Wi-Fi", async () => {
    const pin = "B".repeat(42) + "E";
    const writeText = vi.spyOn(clipboard, "copyText").mockResolvedValue("copied");
    onTestFinished(() => {
      writeText.mockRestore();
    });
    codeHost = "office.example.net";
    for (const [keys, via, fingerprint] of [
      [{}, null, null],
      [{ key: workKey }, "key", workKey],
      [{ key: pin, pin }, "pin", pin],
    ] as const) {
      codeKeys = keys;
      await computers(stateOf(YES));
      await press("Add computer");
      await press("Make a code");
      expect(shown.root.findAll((node) => node.type === "code")).toHaveLength(0);
      if (via === null) {
        expect(buttons("Copy code")).toHaveLength(0);
        expect(text()).toContain("Couldn't make a code");
      } else {
        await press("Copy code");
        expect(readWorkInvitation(writeText.mock.calls.at(-1)?.[0])).toEqual({
          host: codeHost,
          engineId: workEngine,
          code: "MADEUPCODEABCDEFGHIJ",
          via,
          fingerprint,
        });
      }
      if (via !== "pin") await act(() => shown.unmount());
    }
  });

  it("#2531: with the background engine in use, a sentence still says this Mac", async () => {
    const shell = stateOf(YES);
    const homes = [
      { id: "own", name: "This Mac, while Clawtrate is open", kind: "here", current: false },
      { id: "background", name: "This Mac", kind: "code", current: true, thisMac: true },
    ].map((each) => ({ ...each, connected: true, gatewayId: each.id, bots: [], tasksByBot: {} }));
    await computers({
      ...shell,
      botHomeId: "background",
      botHomes: homes as unknown as BotHome[],
      connection: {
        ...connection,
        computer: "this Mac",
        otherComputer: { name: "This Mac", host: "127.0.0.1", current: true, here: "this Mac" },
      },
    });
    await press("Studio");
    expect(buttons("Remove Studio from this Mac…")).toHaveLength(1);
  });

  it.each([
    ["removed", "Removed this Mac from this app."],
    ["not-found", "This Mac isn't on this list anymore."],
  ] as const)("#5163: the background engine's side %s: %s", async (answer, said) => {
    forgotten = answer;
    const shell = stateOf(YES);
    const homes = [
      { id: "own", name: "This Mac, while Clawtrate is open", kind: "here", current: true },
      { id: "background", name: "This Mac", kind: "code", current: false, thisMac: true },
    ].map((each) => ({ ...each, connected: true, gatewayId: each.id, bots: [], tasksByBot: {} }));
    await computers({ ...shell, botHomeId: "own", botHomes: homes as unknown as BotHome[] });
    const rows = shown.root.findAll((node) => node.type === "button");
    const row = rows.filter((node) => /^This Mac(?!, while)/.test(textOf(node)));
    await act(async () => (row[0]!.props.onClick as () => void)());
    await press("Remove this Mac from this app…");
    await press("Remove");
    expect(text()).toContain(said);
  });

  it("#2535: this Mac's page has Move bots and Let a computer bring its bots", async () => {
    await computers(stateOf(YES));
    await press("This Mac");
    expect(buttons("Move bots")).toHaveLength(1);
    expect(buttons("Let a computer bring its bots")).toHaveLength(1);
  });

  it("#2535: every bot's settings have Works on, with each computer that joined", async () => {
    await settingsOf(stateOf(YES), "pip");
    expect(worksOn()).toEqual(["This Mac", "MacBook Air", "Studio"]);
  });

  it("#2535: a computer no bot works on yet says so", async () => {
    await computers(stateOf(YES));
    expect(textOf(buttons("Studio")[0]!)).toContain("No bots work here yet");
    await press("Studio");
    expect(text()).toContain("Bots that work here");
  });
});

describe.each(NOT)("an engine that %s of bots on another computer", (_, says) => {
  it("#2535: Add computer goes straight to SSH and a setup code, with no code to run bots elsewhere", async () => {
    await computers(stateOf(says));
    await press("Add computer");
    expect(parts("add-machine")).toHaveLength(1);
    expect(parts("add-computer")).toHaveLength(0);
    expect(text()).not.toContain("Run your bots on another computer");
  });

  it("#2535: this Mac's page has neither Move bots nor Let a computer bring its bots", async () => {
    await computers(stateOf(says));
    await press("This Mac");
    expect(parts("machine-page")).toHaveLength(1);
    expect(buttons("Move bots")).toHaveLength(0);
    expect(buttons("Let a computer bring its bots")).toHaveLength(0);
  });

  it("#2535: a move that stopped part way still shows, to finish it", async () => {
    const move = {
      id: "move-1",
      bots: [{ id: "wren", name: "Wren" }],
      moved: 0,
      state: "stopped",
      reason: "office hasn't confirmed the move finished. Move the bots again to finish.",
    };
    await computers(stateOf({ ...says, work: { ...SHELL.work, move } }));
    await press("This Mac");
    expect(buttons("Move bots")).toHaveLength(1);
  });

  it("#2535: the open sheet of a stopped move stays once the move ends, until it is closed", async () => {
    const move = { id: "move-1", bots: [{ id: "wren", name: "Wren" }], moved: 0 };
    const as = (more: object) =>
      stateOf({ ...says, work: { ...SHELL.work, move: { ...move, ...more } } });
    await computers(as({ state: "stopped", reason: "office closed." }));
    await press("This Mac");
    await press("Move bots");
    await become(as({ state: "moved", moved: 1 }));
    expect(textOf(parts("move-bots")[0]!)).toContain("Moved");
    await press("Done");
    expect(parts("move-bots")).toHaveLength(0);
    expect(buttons("Move bots")).toHaveLength(0);
  });

  it("#2535: a bot on this Mac has no Works on, and keeps its Runs on", async () => {
    await settingsOf(stateOf(says), "pip");
    expect(worksOn()).toEqual([]);
    expect(text()).not.toContain("Where it works");
    expect(buttons("Runs on")).toHaveLength(1);
  });

  it("#2535: a bot set to work on another computer keeps the way back, and is offered no other", async () => {
    await settingsOf(stateOf(says), "otto");
    expect(worksOn()).toEqual(["This Mac", "MacBook Air"]);
  });

  it("#2535: a computer that joined stays listed with its state, promises nothing, and can be removed", async () => {
    await computers(stateOf(says));
    expect(textOf(buttons("MacBook Air")[0]!)).toContain("Otto works here");
    expect(textOf(buttons("Studio")[0]!)).toContain("Connected");
    await press("Studio");
    expect(textOf(parts("work-machine-page")[0]!)).toBe("ConnectedRemove Studio from this Mac…");
    await press("Remove Studio");
    const sheet = parts("work-machine-remove")[0]!;
    expect(textOf(sheet)).toBe("Remove Studio from this Mac?CancelRemove");
    await press("Remove");
    expect(sent).toContainEqual({ type: "workMachineRemove", machineId: "studio" });
  });
});

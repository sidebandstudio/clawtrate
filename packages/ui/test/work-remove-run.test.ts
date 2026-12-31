// Remove for a computer that runs the bots, while a run is in progress on it: the sheet names the
// bot and says the run can be interrupted, by where the engine says the run is. The sheet is
// mounted on the state the engine's client folds from a shell; every name is made up.
import {
  initialState,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
  type ConnectionState,
  type HostInfo,
} from "@clawtrate/core";
import { createRequire } from "node:module";
import type * as React from "react";
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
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
    Dialog: ({ describedBy, children }: { describedBy?: string; children: React.ReactNode }) =>
      react.createElement("dialog", { "aria-describedby": describedBy }, children),
  };
});
vi.stubGlobal("document", { activeElement: null });

const { BridgeProvider } = await import("../src/bridge.tsx");
const { WorkRemoveSheet } = await import("../src/setup/WorkMachines.tsx");

const connection: ConnectionState = {
  ...initialState.connection,
  status: "connected",
  gatewayId: "gw",
  target: 1,
  connectedAt: 9,
  canOperate: true,
  canManage: true,
  engine: true,
  computer: "Studio West",
  scopes: ["read", "operate", "manage", "owner"],
};
const MINI = { id: "m-mini", name: "Studio West Mini", createdAt: 1, lastSeenAt: 1 };
const SPARE = { id: "m-spare", name: "Studio West Mini 2", createdAt: 1, lastSeenAt: 1 };

const bot = (id: string, name: string, worksOn?: string) => ({
  ...{ id, name, label: null, createdAt: 1, checkIns: 0, nextCheckInAt: null, picture: null },
  ...{ agent: "codex", model: null, effort: null, fast: false, permissions: "full" },
  ...{ subscription: "codex", status: "ready", failure: null, nameBy: null, previousName: null },
  ...{ renameId: null, commandsRev: 0, pictureRev: 0 },
  ...(worksOn && { worksOn }),
});
/** A task of `botId`, as the engine's shell lists it. */
const task = (botId: string, status: string, more: object = {}) => ({
  ...{ id: `${botId}-task`, botId, title: "Inventory", status, preview: "", unread: false },
  ...{ createdAt: 1, updatedAt: 1, lastMessageAt: 1, model: null, effort: null, fast: null },
  ...{ pinned: false, isMain: true, waitingFor: null },
  ...more,
});
const on = (machineId: string | null) => ({ runningOn: machineId });
/** The question it waits on. */
const asks = (more: object = {}) => ({
  waitingFor: "question",
  asking: {
    ...{ requestId: "q", turnId: "t", kind: "question", prompt: "Which?", createdAt: 1 },
    ...more,
  },
});

/** Mira works on Studio West itself, Mira SE and Cedar on its Mini, and Otto on the other Mini. */
const BOTS = [
  bot("mira", "Mira"),
  bot("mira-se", "Mira SE", MINI.id),
  bot("cedar", "Cedar", MINI.id),
  bot("otto", "Otto", SPARE.id),
];
function stateOf(tasks: object[], bots: object[] = BOTS, connected = true): ClawtrateState {
  const machines = [MINI, SPARE].map((each) => ({ ...each, connected }));
  const shell = {
    ...{ t: "shell", sequence: 1, tasks, bots, machines, botsElsewhere: true },
    subscriptions: [],
  } as unknown as Parameters<typeof foldShell>[1];
  const read = { gatewayId: "gw", target: 1, connectedAt: 9 };
  return foldShell({ ...initialState, connection }, shell, read);
}

let shown: Renderer;
let sent: BridgeCommand[] = [];
const closed = vi.fn();
const removed = vi.fn();
let become: (next: ClawtrateState) => Promise<void>;
async function sheet(first: ClawtrateState) {
  let state = first;
  const listeners = new Set<() => void>();
  become = (next) =>
    act(() => {
      state = next;
      for (const listener of listeners) listener();
    });
  const bridge = {
    info: { kind: "desktop", version: "1.0.0" } as HostInfo,
    getState: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    send: (command: BridgeCommand) => {
      sent.push(command);
      return Promise.resolve();
    },
    invoke: (command: BridgeCommand) => {
      sent.push(command);
      return Promise.resolve({ kind: "removed" });
    },
  } as unknown as ClawtrateBridge;
  const machine = first.workMachines!.find((each) => each.id === MINI.id)!;
  await act(() => {
    shown = create(
      createElement(BridgeProvider, {
        bridge,
        children: createElement(WorkRemoveSheet, {
          ...{ machine, home: "Studio West", onRemoved: removed, onClose: closed },
        }),
      }),
    );
  });
}
afterEach(async () => {
  await act(() => shown.unmount());
  sent = [];
  vi.clearAllMocks();
});

const textOf = (node: Instance | string): string =>
  typeof node === "string" ? node : node.children.map(textOf).join("");
const byId = (id: string) => shown.root.findAll((node) => node.props.id === id)[0];
const warning = () => {
  const found = byId("work-remove-run");
  return found && textOf(found);
};
const button = (label: string) =>
  shown.root.findAll((node) => node.type === "button" && textOf(node) === label)[0]!;
const press = (label: string) => act(async () => (button(label).props.onClick as () => void)());

const ONE =
  "Mira SE has a run in progress on Studio West Mini. Removing that computer can interrupt it.";

describe("removing a computer that runs the bots", () => {
  it("#6469: names the bot whose run is in progress there, before what it needs after", async () => {
    await sheet(stateOf([task("mira-se", "running", on(MINI.id)), task("cedar", "done")]));
    expect(warning()).toBe(ONE);
    expect(textOf(byId("work-remove-line")!)).toBe(
      "Mira SE and Cedar need a subscription on Studio West before they can work there. Their working folders stay on Studio West Mini.",
    );
    // Read out with the question, first.
    const [dialog] = shown.root.findAll((node) => node.type === "dialog");
    expect(dialog!.props["aria-describedby"]).toBe("work-remove-run work-remove-line");
    expect(button("Cancel").props["data-b-focus"]).toBe(true);
  });

  it("#6469: a run held by a question or an approval is in progress, and two bots are both named", async () => {
    await sheet(
      stateOf([
        task("mira-se", "waiting", on(MINI.id)),
        task("cedar", "running", on(MINI.id)),
        task("cedar", "running", { id: "cedar-2", ...on(MINI.id) }),
      ]),
    );
    expect(warning()).toBe(
      "Mira SE and Cedar have runs in progress on Studio West Mini. Removing that computer can interrupt them.",
    );
  });

  it.each(["idle", "done", "failed", "stopped", "queued"])(
    "#6469: a bot assigned there whose task is %s is not said to have a run",
    async (status) => {
      await sheet(stateOf([task("mira-se", status)]));
      expect(warning()).toBeUndefined();
      expect(textOf(byId("work-remove-line")!)).toContain("need a subscription on Studio West");
    },
  );

  it("#6469: runs on another computer, by a bot with a like name included, are left out", async () => {
    await sheet(
      stateOf([
        task("mira", "running", on(null)),
        task("otto", "running", on(SPARE.id)),
        // Moved to the Mini while it ran: this run is still where it started.
        task("cedar", "running", on(SPARE.id)),
      ]),
    );
    expect(warning()).toBeUndefined();
  });

  it("#6469: a bot moved away finishes its run there, so it is named and needs no subscription", async () => {
    await sheet(
      stateOf([task("mira-se", "running", on(MINI.id))], [bot("mira-se", "Mira SE", SPARE.id)]),
    );
    expect(warning()).toBe(ONE);
    expect(textOf(byId("work-remove-line")!)).toBe(
      "Studio West Mini stops running bots for Studio West.",
    );
  });

  it("#6469: an engine that doesn't say where a run is gets no more said than that it may be there", async () => {
    await sheet(
      stateOf([
        task("mira", "running"),
        task("mira-se", "running"),
        task("otto", "running"),
        // Its question outlived its run.
        task("cedar", "waiting", asks()),
      ]),
    );
    expect(warning()).toBe(
      "Mira SE has a run in progress, which may be on Studio West Mini. Removing that computer can interrupt it.",
    );
    // This one's run is held by it.
    await become(stateOf([task("cedar", "waiting", asks({ live: true }))]));
    expect(warning()).toBe(
      "Cedar has a run in progress, which may be on Studio West Mini. Removing that computer can interrupt it.",
    );
  });

  it("#6469: with that computer away, a run whose place the engine doesn't say isn't put there", async () => {
    await sheet(stateOf([task("mira-se", "running")], BOTS, false));
    expect(warning()).toBeUndefined();
  });

  it("#6469: the warning comes and goes with the run while the question is open", async () => {
    const idle = stateOf([task("mira-se", "idle")]);
    await sheet(idle);
    await become(stateOf([task("mira-se", "running", on(MINI.id))]));
    expect(warning()).toBe(ONE);
    // It came after the question was read out, so it is said by itself.
    expect(byId("work-remove-run")!.props.role).toBe("alert");
    await become(idle);
    expect(warning()).toBeUndefined();
    expect(sent).toEqual([]);
  });

  it("#6469: a run that ends and another that begins while the question is open is read out again", async () => {
    const running = stateOf([task("mira-se", "running", on(MINI.id))]);
    await sheet(running);
    expect(byId("work-remove-run")!.props.role).toBeUndefined();
    await become(stateOf([task("mira-se", "done")]));
    await become(running);
    expect(warning()).toBe(ONE);
    expect(byId("work-remove-run")!.props.role).toBe("alert");
  });

  it("#6469: while the app has lost the bots, it says it can't tell, and not what it knew before", async () => {
    const running = stateOf([task("mira-se", "running", on(MINI.id))]);
    const lost = (state: ClawtrateState): ClawtrateState => ({
      ...state,
      connection: { ...state.connection, status: "reconnecting" },
    });
    const UNSURE =
      "Clawtrate isn't connected to your bots right now, so it can't tell if a run is in progress on Studio West Mini. Removing that computer can interrupt one.";
    await sheet(running);
    await become(lost(running));
    expect(warning()).toBe(UNSURE);
    await become(lost(stateOf([])));
    expect(warning()).toBe(UNSURE);
    await become(stateOf([]));
    expect(warning()).toBeUndefined();
  });

  it("#6469: a run the engine still has in progress is said while that computer is away too", async () => {
    await sheet(stateOf([task("mira-se", "running", on(MINI.id))], BOTS, false));
    expect(warning()).toBe(ONE);
  });

  it("#6469: Cancel sends the engine nothing, and Remove only what it did before", async () => {
    await sheet(stateOf([task("mira-se", "running", on(MINI.id))]));
    await press("Cancel");
    expect(closed).toHaveBeenCalledOnce();
    expect(sent).toEqual([]);
    await press("Remove");
    expect(sent).toEqual([{ type: "workMachineRemove", machineId: MINI.id }]);
    expect(removed).toHaveBeenCalledOnce();
  });
});

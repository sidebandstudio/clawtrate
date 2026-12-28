// "You haven't opened the last 23 runs." on a routine's page and under its row (#5463): what the
// engine said as the view opened, and what Pause, Edit and Keep do.
import { createRequire } from "node:module";
import { createElement } from "react";
import { expect, it, vi } from "vitest";
import {
  initialState,
  type BridgeCommand,
  type ClawtrateBridge,
  type ConnectionState,
  type Routine,
  type RoutineKeep,
} from "@clawtrate/core";
import { BridgeProvider } from "../src/bridge.tsx";
import type { RailNotice } from "../src/RailActions.tsx";
import { UnreadRunsLine, useUnreadRuns, type UnreadRuns } from "../src/routines/UnreadRuns.tsx";

type Instance = { props: Record<string, unknown>; findAllByType(type: string): Instance[] };
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(
    element: unknown,
    options: { createNodeMock(element: { type: string }): unknown },
  ): { root: Instance; toJSON(): unknown; update(element: unknown): void };
  act(work: () => Promise<void> | void): Promise<void>;
};
/** What has the focus, here a name: the line's own buttons are "in the line". */
const page: { activeElement: unknown; body: unknown } = { activeElement: undefined, body: "body" };
vi.stubGlobal("document", page);
const node = { contains: (each: unknown) => each === "in the line" };

const connection = {
  ...{ ...initialState.connection, status: "connected", engine: true, canOperate: true },
  ...{ gatewayId: "engine-1", target: 1, connectedAt: 1 },
} as ConnectionState;
const { engine: _, ...NO_ENGINE } = connection;
const TIDES = {
  id: "tides",
  botId: "otto",
  name: "Tide check",
  enabled: true,
  change: "c1",
} as Routine;
const LINE = "You haven't opened the last 1,204 runs.";

/** The line of `routine` over a host that says `runs` of Tide check and ends a press with `kept`. */
async function shown(
  given: {
    routine?: Routine;
    on?: ConnectionState;
    admin?: boolean;
    named?: boolean;
    fails?: boolean;
    setEnabled?: () => Promise<boolean>;
    onLeft?: () => void;
  } = {},
  kept: RoutineKeep = { status: "kept" },
) {
  const on = given.on ?? connection;
  const sent: BridgeCommand[] = [];
  const told: RailNotice[] = [];
  const setEnabled = vi.fn(given.setEnabled ?? (async () => true));
  const onEdit = vi.fn();
  let runs = 1204;
  let unread!: UnreadRuns;
  const bridge = {
    getState: () => ({ ...initialState, connection: on, bots: [{ id: "otto", name: "Otto" }] }),
    subscribe: () => () => {},
    invoke: async (command: BridgeCommand) => {
      sent.push(command);
      if (command.type === "keepRoutine") return kept;
      if (given.fails) throw new Error("unknown read");
      return [{ id: "tides", change: "c1", runs }];
    },
  } as unknown as ClawtrateBridge;
  function View({ routine }: { routine: Routine }) {
    unread = useUnreadRuns(on, given.admin !== false, 3, (notice) => void told.push(notice));
    const actions = { pending: {}, setEnabled };
    return createElement(UnreadRunsLine, {
      ...{ routine, unread, actions, onEdit, bot: given.named ? "Otto" : null },
      onLeft: given.onLeft ?? (() => {}),
    });
  }
  const element = (routine: Routine) =>
    createElement(BridgeProvider, { bridge, children: createElement(View, { routine }) });
  let tree!: ReturnType<typeof create>;
  await act(
    async () =>
      void (tree = create(element(given.routine ?? TIDES), { createNodeMock: () => node })),
  );
  const buttons = () => tree.root.findAllByType("button");
  return {
    ...{ sent, told, setEnabled, onEdit },
    text: () => JSON.stringify(tree.toJSON()) ?? "",
    names: () => buttons().map(({ props }) => props["aria-label"] ?? props.children),
    words: () => buttons().map(({ props }) => props.children),
    press: (n: number) => act(async () => (buttons()[n]!.props.onClick as () => void)()),
    count: (now: number) => void (runs = now),
    show: (routine: Routine) => act(async () => tree.update(element(routine))),
    opened: (id: string) => act(async () => unread.opened(id)),
  };
}

it("#5463: names the engine's number, read once, and it holds still while the view is open", async () => {
  const view = await shown();
  expect(view.text()).toContain(LINE);
  expect(view.names()).toEqual(["Pause", "Edit", "Keep it running"]);
  view.count(1300);
  await view.show({ ...TIDES, lastRunAt: 9 });
  expect(view.text()).toContain(LINE);
  expect(view.sent).toEqual([{ type: "readUnreadRoutines" }]);
});

it("#5463: in the list each button names its routine", async () => {
  const view = await shown({ named: true });
  expect(view.names()).toEqual([
    "Pause Tide check, Otto",
    "Edit Tide check, Otto",
    "Keep it running: Tide check, Otto",
  ]);
  expect(view.words()).toEqual(["Pause", "Edit", "Keep"]);
});

it("#5463: says nothing of a routine that was paused, changed or opened since, or that the engine didn't name", async () => {
  const view = await shown();
  for (const now of [{ enabled: false }, { change: "c2" }, { id: "other" }]) {
    await view.show({ ...TIDES, ...now });
    expect(view.text()).toBe("null");
  }
  await view.show(TIDES);
  expect(view.text()).toContain(LINE);
  await view.opened("tides");
  expect(view.text()).toBe("null");
});

it("#5463: asks nothing of an older app's gateway or without the right to change routines, and an engine that can't tell says nothing", async () => {
  for (const given of [{ on: NO_ENGINE }, { admin: false }]) {
    const view = await shown(given);
    expect(view.sent).toEqual([]);
    expect(view.text()).toBe("null");
  }
  const older = await shown({ fails: true });
  expect(older.text()).toBe("null");
  expect(older.told).toEqual([]);
});

it("#5463: Keep keeps the routine with one write, and the line goes; Pause and Edit are the routine's own", async () => {
  const view = await shown();
  await view.press(0);
  expect(view.setEnabled).toHaveBeenCalledExactlyOnceWith(TIDES, false);
  await view.press(1);
  expect(view.onEdit).toHaveBeenCalledOnce();
  await view.press(2);
  expect(view.text()).toBe("null");
  const stamp = { gatewayId: "engine-1", target: 1 };
  expect(view.sent.slice(1)).toEqual([{ type: "keepRoutine", id: "tides", listedOn: 3, stamp }]);
  expect(view.told).toEqual([]);
});

it("#5463: a Keep the engine didn't take says so, and the line is back", async () => {
  const view = await shown({}, { status: "refused", error: "Not now." });
  await view.press(2);
  expect(view.told).toEqual([
    { tone: "danger", text: "Couldn't keep “Tide check” for Otto: Not now." },
  ]);
  expect(view.text()).toContain(LINE);
});

it("#5649: a Pause the engine takes late hands the focus on only while it is in the line or went with it", async () => {
  for (const [then, handsOn] of [
    ["in the line", true],
    ["body", true],
    [null, true],
    ["another field", false],
  ] as const) {
    let taken!: (saved: boolean) => void;
    const onLeft = vi.fn();
    const setEnabled = () => new Promise<boolean>((resolve) => (taken = resolve));
    const view = await shown({ onLeft, setEnabled });
    page.activeElement = "in the line";
    await view.press(0);
    expect(onLeft).not.toHaveBeenCalled();
    page.activeElement = then;
    await act(async () => taken(true));
    expect(onLeft, String(then)).toHaveBeenCalledTimes(handsOn ? 1 : 0);
  }
  page.activeElement = undefined;
});

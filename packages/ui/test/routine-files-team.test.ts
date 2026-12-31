// A routine's files beside its bot team's chat (#6571, #6496): the editor offers a team's routine
// none, also when that is known late, and its page says the hold before a missing file. Made-up
// routines.
import {
  initialState,
  type Bot,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
  type ConnectionState,
  type Routine,
  type RoutineFile,
  type RoutineFilesNamed,
  type Task,
} from "@clawtrate/core";
import { createElement } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { forgetSheets } from "../src/kept-sheets.ts";
import { ROUTINES_HOME, RoutinesView, type RoutinesNav } from "../src/routines/RoutinesView.tsx";
import { act, create, setUpRailWorld, textOf } from "./rail-harness.ts";

// No page here: a dialog is drawn in place.
vi.mock("react-dom", async (actual) => ({
  ...(await actual<object>()),
  createPortal: (children: unknown) => children,
}));
setUpRailWorld();
beforeEach(() => void vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }));
afterEach(() => void vi.useRealTimers());
// An unfinished sheet is kept until the app quits.
afterEach(() => forgetSheets("engine-1"));

const CHANGED =
  "The team or its chat changed. Check the original team chat before running this routine again.";
const MISSING = "Delivery.xlsx is missing. This routine won't run until you choose it again.";
const lost: RoutineFile = { id: "f1", name: "Delivery.xlsx", type: "", size: 5, lost: true };
/** What the state has of it: the page and the editor read the file itself. */
const LOST = { fileIds: [lost.id], lostFiles: 1 };
const routine = (over: Partial<Routine> = {}): Routine => ({
  ...{ id: "r1", botId: "otto", name: "Stock", enabled: true, text: "Count it.", textCut: false },
  schedule: { kind: "every", everyMs: 3_600_000, expr: null, tz: null, at: null, name: null },
  ...{ payload: "agentTurn", canRecreate: false, target: "other", sharedSessionKey: "garden" },
  ...{ delivery: "none", deliveryChannel: null, nextRunAt: null, lastRunAt: null },
  ...{ lastStatus: null, lastError: null, runningAt: null, deleteAfterRun: false, gated: false },
  updatedAt: null,
  ...over,
});
const main = { botId: "otto", key: "main", title: "Otto", isMain: true } as Task;
const garden = { botId: "otto", key: "garden", title: "Garden" } as Task;
const teamChat = {
  id: "t1",
  name: "Review",
  botIds: ["otto", "ada"],
} as unknown as Task["teamChat"];
const TEAM: Task[] = [main, { ...garden, teamChat: teamChat! }];

const stateOf = (one: Routine, tasks: Task[]): ClawtrateState => ({
  ...initialState,
  connection: {
    ...initialState.connection,
    ...{ status: "connected", canOperate: true, canManage: true, engine: true },
    ...{ routineFiles: true, scopes: [], gatewayId: "engine-1", computer: "this Mac" },
  } as ConnectionState,
  bots: [{ id: "otto", name: "Otto", role: "", status: "idle" } as unknown as Bot],
  tasksByBot: { otto: tasks },
  routines: { ...initialState.routines, status: "loaded", schedulerOn: true, routines: [one] },
});

async function shown(
  first: ClawtrateState,
  at: Partial<RoutinesNav> = {},
  files: RoutineFile[] = [lost],
) {
  let state = first;
  let nav: RoutinesNav = { ...ROUTINES_HOME, ...at };
  const sent: BridgeCommand[] = [];
  const looks: ((found: RoutineFilesNamed) => void)[] = [];
  const bridge = {
    info: { kind: "desktop", version: "0.1.0" },
    getState: () => state,
    subscribe: () => () => {},
    invoke: async (command: BridgeCommand) => {
      sent.push(command);
      if (command.type === "readUnreadRoutines") return [];
      if (command.type === "readRoutineRuns") return { runs: [], nextOffset: null };
      if (command.type === "readRoutineTeam") return { status: "unsupported" };
      if (command.type === "readRoutine") return { ...state.routines.routines[0]!, files };
      if (command.type === "readRoutineFiles")
        return new Promise((resolve) => looks.push(resolve as never));
      return new Promise(() => {});
    },
  } as unknown as ClawtrateBridge;
  const element = () =>
    createElement(BridgeProvider, {
      bridge,
      children: createElement(RoutinesView, {
        ...{ state, nav, owner: "engine-1", narrow: false, phone: false },
        onNav: (next: RoutinesNav) => void (nav = next),
        ...{ onClose: () => {}, onOpenTask: () => {} },
        reading: { shown: true, kept: new Set<string>(), read: () => {} },
      }),
    });
  const createNodeMock = () => ({
    ...{ focus: () => {}, contains: () => false, style: {}, dataset: {}, click: () => {} },
    ...{ querySelector: () => null, querySelectorAll: () => [], getClientRects: () => [] },
    closest: () => null,
    matches: () => false,
    getBoundingClientRect: () => ({ width: 0 }),
    ...{ addEventListener: () => {}, removeEventListener: () => {}, hasAttribute: () => false },
    ...{ showModal: () => {}, close: () => {} },
  });
  let tree!: ReturnType<typeof create>;
  await act(async () => void (tree = create(element(), { createNodeMock })));
  const draw = () => act(async () => tree.update(element()));
  const all = (id: string) =>
    tree.root.findAll((node) => typeof node.type === "string" && node.props["data-testid"] === id);
  const named = (name: string) =>
    tree.root.findAll(
      (each) => each.type === "button" && String(each.props["aria-label"] ?? textOf(each)) === name,
    );
  const press = async (name: string) => {
    expect(named(name), name).toHaveLength(1);
    await act(async () => (named(name)[0]!.props.onClick as (event: unknown) => void)({}));
    await draw();
  };
  return {
    ...{ sent, looks, all, named, press },
    close: () => act(() => tree.unmount()),
    duplicate: async () => {
      const [row] = all("routine-row")[0]!.findAll((node) => node.type === "button");
      await act(async () =>
        (row!.props.onContextMenu as (event: unknown) => void)({
          preventDefault() {},
          clientX: 10,
          clientY: 20,
        }),
      );
      await press("Duplicate");
      await act(async () => void vi.advanceTimersByTime(400));
    },
    said: (id: string) => all(id).map(textOf),
    edit: async () => {
      const row = all("routine-row")[0]!.findAll((each) => each.type === "button")[0]!;
      await act(async () => (row.props.onClick as (event: unknown) => void)({}));
      await draw();
    },
    type: async (id: string, value: string) => {
      const [field] = tree.root.findAll(
        (each) => typeof each.type === "string" && each.props.id === id,
      );
      await act(async () =>
        (field!.props.onChange as (event: unknown) => void)({ target: { value } }),
      );
      await act(async () => void vi.advanceTimersByTime(400));
    },
    become: (next: ClawtrateState) => {
      state = next;
      return draw();
    },
    writes: () => sent.filter(({ type }) => type === "updateRoutine"),
  };
}
const NAMES = "Count Delivery.xlsx every day.";

it("#7350: Duplicate restores only that routine's edits and saves its own copy of a namesake file", async () => {
  vi.stubGlobal("innerWidth", 1200);
  vi.stubGlobal("innerHeight", 900);
  const copy = async (id: string) => {
    const files = [{ id: `file-${id}`, name: "Delivery.xlsx", type: "", size: 5 }];
    const fileIds = files.map((file) => file.id);
    const one = routine({ id, fileIds, target: "isolated" });
    const view = await shown(stateOf(one, [main]), {}, files);
    await view.duplicate();
    // The copy's own files are read first, and only then looked for.
    await act(async () => view.looks.at(-1)!({ uses: [], choose: [] }));
    return view;
  };
  try {
    const first = await copy("a");
    await first.type("e-name", "Check supplies");
    await first.close();
    const second = await copy("b");
    await second.press("Create routine");
    expect(second.sent.filter(({ type }) => type === "createRoutine")).toMatchObject([
      { input: { name: "Stock copy", files: [{ id: "file-b" }] } },
    ]);
    await second.close();
    const back = await copy("a");
    await back.press("Create routine");
    expect(back.sent.filter(({ type }) => type === "createRoutine")).toMatchObject([
      { input: { name: "Check supplies", files: [{ id: "file-a" }] } },
    ]);
    await back.close();
  } finally {
    vi.unstubAllGlobals();
  }
});

it("#6571: a team's routine is offered no files, and an edit that names one saves its words alone", async () => {
  const view = await shown(stateOf(routine(), TEAM));
  await view.edit();
  await view.type("e-text", NAMES);
  expect(view.all("files")).toHaveLength(0);
  expect(view.looks).toHaveLength(0);
  await view.press("Save changes");
  expect(view.writes()).toMatchObject([{ edit: { text: NAMES } }]);
  expect(JSON.stringify(view.writes())).not.toContain('"files"');
});

it("#6571: the same edit in a chat that isn't a team's looks for the file", async () => {
  const view = await shown(stateOf(routine(), [main, garden]));
  await view.edit();
  await view.type("e-text", NAMES);
  expect(view.all("files")).toHaveLength(1);
  expect(view.looks).toHaveLength(1);
});

it("#6571: Save pressed before the chat was known as a team's saves nothing by itself, nor its file", async () => {
  const view = await shown(stateOf(routine(), [main, garden]));
  await view.edit();
  await view.type("e-text", NAMES);
  await view.press("Save changes");
  await view.become(stateOf(routine(), TEAM));
  const file = {
    id: "late",
    name: "Delivery.xlsx",
    type: "",
    size: 5,
    at: 1,
    by: "person",
  } as const;
  await act(async () => view.looks[0]!({ uses: [file], choose: [] }));
  await act(async () => void vi.advanceTimersByTime(400));
  expect(view.writes()).toEqual([]);
  expect(view.all("files")).toHaveLength(0);
  await view.press("Save changes");
  expect(JSON.stringify(view.writes())).not.toContain("late");
  expect(view.writes()).toHaveLength(1);
});

it("#6571: a page with a held team and a missing file says the team alone, then the file, which can only be removed", async () => {
  const both = routine({
    ...{ enabled: false, pausedReason: "team", ...LOST, lastRunAt: 1 },
    ...{ lastStatus: "error", lastFailure: "not-started", lastError: CHANGED },
  });
  const view = await shown(stateOf(both, TEAM), { routine: "r1" });
  expect(view.said("routine-state")).toEqual([expect.stringContaining(CHANGED)]);
  expect(view.said("routine-state")[0]).not.toContain("missing");
  expect(view.named("Choose again")).toHaveLength(0);

  // The team is kept: the file is still missing, and the editor takes no other in its place.
  await view.become(stateOf(routine(LOST), TEAM));
  expect(view.said("routine-state")).toEqual([expect.stringContaining(MISSING)]);
  await view.press("Choose again");
  expect(view.named("Choose Delivery.xlsx again")).toHaveLength(0);
  expect(view.named("Remove Delivery.xlsx")).toHaveLength(1);
});

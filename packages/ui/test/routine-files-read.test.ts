// The files a routine keeps, read when its page or its editor opens (#6698): the state every window
// is sent has only their ids. What is still being read, can't be read or is for another routine,
// version or engine is never shown as this one's, and never saved as none. Made-up routines.
import {
  initialState,
  type Bot,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
  type ConnectionState,
  type Routine,
  type RoutineFile,
  type Task,
} from "@clawtrate/core";
import { createElement } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { forgetSheets } from "../src/kept-sheets.ts";
import { draftOf } from "../src/routines/draft.ts";
import { Editor, type EditorTarget } from "../src/routines/Editor.tsx";
import { ROUTINES_HOME, RoutinesView, type RoutinesNav } from "../src/routines/RoutinesView.tsx";
import { act, create, setUpRailWorld, textOf, type Instance } from "./rail-harness.ts";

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

const file = (id: string, name: string, size: number, lost = false): RoutineFile => ({
  ...{ id, name, type: "", size },
  ...(lost && { lost: true as const }),
});
const PLANS = [file("p1", "Plan.pdf", 82_000), file("p2", "Plan.pdf", 91_000)];
const IDS = ["p1", "p2"];
const STAYS = "If you save now, they stay as they are and no new ones are added.";
const routine = (over: Partial<Routine> = {}): Routine => ({
  ...{ id: "r1", botId: "otto", name: "Stock", enabled: true, text: "Count it.", textCut: false },
  schedule: { kind: "every", everyMs: 3_600_000, expr: null, tz: null, at: null, name: null },
  ...{ payload: "agentTurn", canRecreate: true, target: "isolated", change: "c1" },
  ...{ delivery: "none", deliveryChannel: null, nextRunAt: null, lastRunAt: null },
  ...{ lastStatus: null, lastError: null, runningAt: null, deleteAfterRun: false, gated: false },
  updatedAt: null,
  ...over,
});
const stateOf = (
  routines: Routine[],
  connection: Partial<ConnectionState> = {},
): ClawtrateState => ({
  ...initialState,
  connection: {
    ...initialState.connection,
    ...{ status: "connected", canOperate: true, canManage: true, engine: true, scopes: [] },
    ...{ routineFiles: true, routineGuards: true, gatewayId: "engine-1", computer: "this Mac" },
    ...connection,
  } as ConnectionState,
  bots: [{ id: "otto", name: "Otto", role: "", status: "idle" } as unknown as Bot],
  tasksByBot: { otto: [{ botId: "otto", key: "main", title: "Otto", isMain: true } as Task] },
  routines: { ...initialState.routines, status: "loaded", schedulerOn: true, routines },
});

/** The words drawn under a node, in order, also those a component inside it draws. */
const words = (node: Instance | string): string =>
  typeof node === "string"
    ? node
    : (node as Instance & { children: (Instance | string)[] }).children.map(words).join("");

/** Routines at `at`, or its editor alone on `target`; `held`: files its bot can't run with, and why. */
async function shown(
  first: ClawtrateState,
  at: Partial<RoutinesNav> = {},
  target?: EditorTarget,
  held?: { why: string; files: string[] },
) {
  let state = first;
  let nav: RoutinesNav = { ...ROUTINES_HOME, ...at };
  const sent: BridgeCommand[] = [];
  /** Each read of a routine still out, answered by the test in any order. */
  const reads: {
    id: string;
    stamp: unknown;
    answer(files: RoutineFile[], change?: string): Promise<void>;
    fail(reason: string): Promise<void>;
  }[] = [];
  const bridge = {
    info: { kind: "desktop", version: "0.1.0" },
    getState: () => state,
    subscribe: () => () => {},
    invoke: async (command: BridgeCommand) => {
      sent.push(command);
      if (command.type === "readUnreadRoutines") return [];
      if (command.type === "readRoutineRuns") return { runs: [], nextOffset: null };
      if (command.type === "readRoutineFiles")
        return { uses: [], choose: [], ...(held && { held }) };
      if (command.type === "readRoutine")
        return new Promise((resolve, reject) =>
          reads.push({
            ...{ id: command.id, stamp: command.stamp },
            answer: (files, change = "c1") =>
              act(async () =>
                resolve({
                  ...routine({ id: command.id, change }),
                  fileIds: files.map((each) => each.id),
                  files,
                }),
              ),
            fail: (reason) => act(async () => reject(new Error(reason))),
          }),
        );
      return new Promise(() => {});
    },
  } as unknown as ClawtrateBridge;
  const element = () =>
    createElement(BridgeProvider, {
      bridge,
      children: target
        ? createElement(Editor, { state, target, onClose: () => {}, onSaved: () => {} })
        : createElement(RoutinesView, {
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
    ...{ addEventListener: () => {}, removeEventListener: () => {}, hasAttribute: () => false },
    ...{ showModal: () => {}, close: () => {}, scrollTo: () => {} },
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
    expect(named(name)[0]!.props.disabled, name).not.toBe(true);
    await act(async () => (named(name)[0]!.props.onClick as (event: unknown) => void)({}));
    await draw();
  };
  return {
    ...{ sent, reads, named, press },
    said: (id: string) => all(id).map(words).join(" "),
    open: (routineId: string | null) => {
      nav = { ...nav, routine: routineId };
      return draw();
    },
    become: (next: ClawtrateState) => {
      state = next;
      return draw();
    },
    type: (id: string, value: string) =>
      act(async () => {
        const [field] = tree.root.findAll(
          (each) => typeof each.type === "string" && each.props.id === id,
        );
        (field!.props.onChange as (event: unknown) => void)({ target: { value } });
      }),
    writes: (type: string) => sent.filter((each) => each.type === type),
  };
}

/**
 * The person pauses, and the editor asks about the files. Its other timer, the clock of an interval's
 * preview, starts itself again each time, so the timers never all end.
 */
const pause = () => act(async () => void vi.advanceTimersByTime(400));

it("#6698: a routine's page reads its files as it opens, and two of one name are told apart", async () => {
  const view = await shown(stateOf([routine({ fileIds: IDS })]));
  expect(view.reads).toHaveLength(0);
  await view.open("r1");
  expect(view.reads).toMatchObject([{ id: "r1", stamp: { gatewayId: "engine-1" } }]);
  expect(view.said("routine-files")).toBe("Loading files…");
  await view.reads[0]!.answer(PLANS);
  expect(view.said("routine-files")).toBe("Plan.pdf (82 KB), Plan.pdf (91 KB)");
  // Opened again, it shows what the routine has now.
  await view.open(null);
  await view.open("r1");
  expect(view.reads).toHaveLength(2);
  await view.reads[1]!.answer([file("n", "New.csv", 5)]);
  expect(view.said("routine-files")).toBe("New.csv");
});

it("#6698: an answer for another routine, an earlier version or another engine is not shown", async () => {
  const both = [routine({ fileIds: ["a"] }), routine({ id: "r2", name: "Beds", fileIds: ["b"] })];
  const view = await shown(stateOf(both), { routine: "r1" });
  await view.open("r2");
  await view.reads[1]!.answer([file("b", "Beds.csv", 5)]);
  await view.reads[0]!.answer([file("a", "Stock.csv", 5)]);
  expect(view.said("routine-files")).toBe("Beds.csv");

  // Changed since: the files of the version before go, and a late answer that has them is dropped.
  const changed = [both[0]!, { ...both[1]!, change: "c2" }];
  await view.become(stateOf(changed));
  expect(view.said("routine-files")).toBe("Loading files…");
  await view.reads[2]!.answer([file("b", "Beds.csv", 5)], "c1");
  expect(view.said("routine-files")).not.toContain("Beds.csv");

  // The same ids on another engine are other routines.
  await view.become(stateOf(changed, { gatewayId: "engine-2" }));
  const last = view.reads.at(-1)!;
  expect(last.stamp).toMatchObject({ gatewayId: "engine-2" });
  await last.answer([file("c", "Other.csv", 5)], "c2");
  expect(view.said("routine-files")).toBe("Other.csv");
});

it("#6698: files that can't be read are said so, never shown as none, and read again on request", async () => {
  const view = await shown(stateOf([routine({ fileIds: ["a"], lostFiles: 1 })]), { routine: "r1" });
  // That one is missing is known before its name is.
  expect(view.said("routine-state")).toContain("A file is missing.");
  await view.reads[0]!.fail("not allowed");
  expect(view.said("routine-files")).toContain("Couldn't read the files. not allowed");
  await view.press("Try again");
  await view.reads[1]!.answer([file("a", "Stock.csv", 5, true)]);
  expect(view.said("routine-state")).toContain("Stock.csv is missing.");
});

it("#6698: an edit made without the files read leaves them, and names none as removed", async () => {
  const view = await shown(stateOf([routine({ fileIds: IDS })]), { routine: "r1" });
  await view.reads[0]!.answer(PLANS);
  await view.press("Edit");
  // The page's own answer is not the editor's: it reads what the routine has as it opens.
  await view.reads[1]!.fail("not allowed");
  expect(view.said("files")).toContain("Couldn't read the files. not allowed");
  expect(view.said("files")).toContain(STAYS);
  await view.type("e-name", "Daily stock");
  await view.press("Save changes");
  const [write] = view.writes("updateRoutine");
  expect(write).toMatchObject({ edit: { name: "Daily stock", fileIds: IDS } });
  expect(JSON.stringify(write)).not.toContain('"files"');
});

it("#6698: of two files with one name, the editor removes the one pressed", async () => {
  const view = await shown(stateOf([routine({ fileIds: IDS })]), { routine: "r1" });
  await view.press("Edit");
  expect(view.named("Save changes")[0]!.props.disabled).toBe(true);
  await view.reads.at(-1)!.answer(PLANS);
  await view.press("Remove Plan.pdf (91 KB)");
  await view.press("Save changes");
  expect(view.writes("updateRoutine")).toMatchObject([
    { original: { files: PLANS }, edit: { files: [PLANS[0]] } },
  ]);
});

it("#6698: an editor something else closed before its files were read reads them as it opens again, and saves only what was typed", async () => {
  const edited = routine({ fileIds: IDS });
  const target = { mode: "edit", routine: edited } as const;
  const first = await shown(stateOf([edited]), {}, target);
  await first.type("e-name", "Daily stock");
  const again = await shown(stateOf([edited]), {}, target);
  expect(again.named("Save changes")[0]!.props.disabled).toBe(true);
  await again.reads[0]!.answer(PLANS);
  expect(again.said("files")).toContain("Plan.pdf (82 KB)");
  await again.press("Save changes");
  expect(again.writes("updateRoutine")).toMatchObject([
    { original: { name: "Stock", files: PLANS }, edit: { name: "Daily stock", files: PLANS } },
  ]);
});

it("#6698: a copy is made with the files of the routine it copies, never quietly without", async () => {
  const from = routine({ fileIds: IDS });
  const copy = { ...draftOf(from, 0), name: "Stock copy", from: null };
  const target = { mode: "new", botId: "otto", from: copy, copyOf: from } as const;
  const view = await shown(stateOf([from]), {}, target);
  expect(view.named("Create routine")[0]!.props.disabled).toBe(true);
  await view.reads[0]!.fail("not allowed");
  // Nothing of it is made yet, so there is nothing for a save to leave as it is.
  expect(view.said("files")).not.toContain(STAYS);
  await view.press("Create routine");
  expect(view.writes("createRoutine")).toEqual([]);
  expect(view.said("files")).toContain("Read the files again, or leave them out.");
  await view.press("Try again");
  await view.reads[1]!.answer(PLANS);
  // Once read, whether its bot can run with them is asked before a save.
  await pause();
  await view.press("Create routine");
  expect(view.writes("createRoutine")).toMatchObject([
    { input: { name: "Stock copy", files: PLANS } },
  ]);
});

it("#6698: removing files elsewhere while Copy reads them still requires Leave them out", async () => {
  const from = routine({ fileIds: IDS });
  const copy = { ...draftOf(from, 0), name: "Stock copy", from: null };
  const target = { mode: "new", botId: "otto", from: copy, copyOf: from } as const;
  const view = await shown(stateOf([from]), {}, target);
  await view.become(stateOf([routine({ change: "c2" })]));
  expect(view.named("Create routine")[0]!.props.disabled).toBe(true);
  await view.reads[0]!.answer([], "c2");
  expect(view.said("files")).toContain("This routine changed since it was opened.");
  await view.press("Try again");
  // Even a matching version cannot stand in for the files the copy opened with.
  await view.reads[1]!.answer([]);
  await view.press("Create routine");
  expect(view.writes("createRoutine")).toEqual([]);
  expect(view.said("files")).toContain("Read the files again, or leave them out.");
  await view.press("Leave them out");
  await pause();
  await view.press("Create routine");
  expect(view.writes("createRoutine")).toMatchObject([
    { input: { name: "Stock copy", files: [] } },
  ]);
});

it("#6698: Copy keeps the original files when their names arrive after a removal elsewhere", async () => {
  const from = routine({ fileIds: IDS });
  const copy = { ...draftOf(from, 0), name: "Stock copy", from: null };
  const target = { mode: "new", botId: "otto", from: copy, copyOf: from } as const;
  const view = await shown(stateOf([from]), {}, target);
  await view.become(stateOf([routine({ change: "c2" })]));
  await view.reads[0]!.answer(PLANS);
  await pause();
  await view.press("Create routine");
  expect(view.writes("createRoutine")).toMatchObject([
    { input: { name: "Stock copy", files: PLANS } },
  ]);
});

it("#6698: while the engine is away the files read stay, and unread ones aren't said to be loading", async () => {
  const both = [routine({ fileIds: IDS }), routine({ id: "r2", name: "Beds", fileIds: ["b"] })];
  const view = await shown(stateOf(both), { routine: "r1" });
  await view.reads[0]!.answer(PLANS);
  await view.become(stateOf(both, { status: "disconnected" }));
  expect(view.said("routine-files")).toBe("Plan.pdf (82 KB), Plan.pdf (91 KB)");
  await view.open("r2");
  expect(view.said("routine-files")).toContain("Clawtrate isn't connected.");
  expect(view.reads).toHaveLength(1);
});

it("#6698: a deleted routine is made again without its unread files only when the person says so", async () => {
  const deleted = routine({ fileIds: ["a"] });
  const view = await shown(stateOf([deleted]), { routine: "r1" });
  await view.press("Edit");
  await view.reads.at(-1)!.fail("not allowed");
  const now = stateOf([]);
  await view.become({
    ...now,
    routines: { ...now.routines, removed: { id: "r1", ranOnce: false, runAt: null } },
  });
  await view.press("Save as a new routine");
  expect(view.writes("createRoutine")).toEqual([]);
  expect(view.said("files")).toContain("Read the files again, or leave them out.");
  // Only the person's own choice makes one without them.
  await view.press("Leave them out");
  await view.press("Save as a new routine");
  const [write] = view.writes("createRoutine");
  expect(write).toMatchObject({ input: { name: "Stock", files: [] } });
});

it("#6698: a copied file its bot can't run with is asked about once it is read, and stops the copy", async () => {
  const from = routine({ fileIds: IDS });
  const copy = { ...draftOf(from, 0), name: "Stock copy", from: null };
  const target = { mode: "new", botId: "otto", from: copy, copyOf: from } as const;
  const why = "Otto may have seen your Gmail, so it can't run on Free One. Choose another model.";
  const view = await shown(stateOf([from]), {}, target, { why, files: ["p2"] });
  await pause();
  // Nothing of the files is said, or asked, before which they are is known.
  expect(view.writes("readRoutineFiles").filter((each) => "files" in each)).toEqual([]);
  await view.reads[0]!.answer(PLANS);
  await pause();
  expect(view.writes("readRoutineFiles").at(-1)).toMatchObject({ files: ["p1", "p2"] });
  expect(view.said("files")).toContain(why);
  await view.press("Create routine");
  await pause();
  expect(view.writes("createRoutine")).toEqual([]);
  // The one it is about goes, by its id, and the other of that name stays.
  await view.press("Remove Plan.pdf (91 KB)");
  await pause();
  await view.press("Create routine");
  expect(view.writes("createRoutine")).toMatchObject([{ input: { files: [PLANS[0]] } }]);
});

// A routine the engine holds because the bot team or the chat it was made for changed: its row under
// Routines says why, with the way to its page, and its page gives the engine's own words and the
// chat to check, while that chat is among the person's. Here the engine can't check that chat; what
// the page says where it can is in `team-recovery.test.ts`. Made-up routines.
import {
  initialState,
  type Bot,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
  type ConnectionState,
  type Routine,
  type RoutineRun,
  type RoutineRunNow,
  type Task,
} from "@clawtrate/core";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { ROUTINES_HOME, RoutinesView, type RoutinesNav } from "../src/routines/RoutinesView.tsx";
import { TEAM_HOLD } from "../src/routines/words.ts";
import { act, create, drawnText, setUpRailWorld, textOf, type Instance } from "./rail-harness.ts";

// No page here: a dialog is drawn in place.
vi.mock("react-dom", async (actual) => ({
  ...(await actual<object>()),
  createPortal: (children: unknown) => children,
}));
setUpRailWorld();

const CHANGED =
  "The team or its chat changed. Check the original team chat before running this routine again.";
const GONE = "The original team chat is gone. Make a new routine in the team chat you want.";
const UNKNOWN =
  "The original team chat couldn't be confirmed. Make a new routine in the team chat you want.";
const ran = Date.now() - 60_000;
const held: Routine = {
  id: "r1",
  botId: "otto",
  name: "Morning check",
  enabled: false,
  pausedReason: "team",
  schedule: { kind: "every", everyMs: 3_600_000, expr: null, tz: null, at: null, name: null },
  payload: "agentTurn",
  text: "Look at the garden beds.",
  textCut: false,
  canRecreate: false,
  target: "other",
  sharedSessionKey: "garden",
  delivery: "none",
  deliveryChannel: null,
  nextRunAt: null,
  lastRunAt: ran,
  lastStatus: "error",
  lastFailure: "not-started",
  lastError: CHANGED,
  runningAt: null,
  deleteAfterRun: false,
  gated: false,
  updatedAt: null,
};
const { pausedReason: _, ...paused } = held;
const stopped = {
  jobId: "r1",
  runId: "run-1",
  runAt: ran,
  status: "error",
  error: CHANGED,
  sessionKey: null,
  manual: false,
} as RoutineRun;
const garden = { botId: "otto", key: "garden", title: "Private garden plans" } as Task;

function stateOf(routines: Routine[], tasks: Task[] = [garden], admin = true): ClawtrateState {
  return {
    ...initialState,
    connection: {
      ...initialState.connection,
      ...{ status: "connected", canOperate: true, canManage: admin, engine: true },
      ...{ scopes: [], gatewayId: "engine-1", computer: "this Mac" },
    } as ConnectionState,
    bots: [{ id: "otto", name: "Otto", role: "", status: "idle" } as unknown as Bot],
    tasksByBot: { otto: tasks },
    routines: { ...initialState.routines, status: "loaded", schedulerOn: true, routines },
  };
}

/** Routines over a host that has `runs` of any routine. */
async function shown(
  first: ClawtrateState,
  { nav: at = {}, phone = false }: { nav?: Partial<RoutinesNav>; phone?: boolean } = {},
  runs: RoutineRun[] = [stopped],
  review?: () => Promise<unknown>,
  result: RoutineRunNow = { status: "started", runId: "first" },
) {
  let state = first;
  let nav: RoutinesNav = { ...ROUTINES_HOME, ...at };
  const sent: BridgeCommand[] = [];
  const chats: string[] = [];
  const focused: string[] = [];
  const bridge = {
    info: { kind: "desktop", version: "0.1.0" },
    getState: () => state,
    subscribe: () => () => {},
    invoke: async (command: BridgeCommand) => {
      sent.push(command);
      if (command.type === "readRoutine" && command.review && review) return review();
      if (command.type === "readUnreadRoutines") return [];
      if (command.type === "setRoutineEnabled") return { status: "refused", error: CHANGED };
      if (command.type === "readRoutineRuns") return { runs, nextOffset: null };
      if (command.type === "runRoutineNow") return result;
      // An engine from before it could check: the page is as it was then.
      if (command.type === "readRoutineTeam") return { status: "unsupported" };
      // Nothing else is known here: a read of it stays out.
      return new Promise(() => {});
    },
  } as unknown as ClawtrateBridge;
  const element = () =>
    createElement(BridgeProvider, {
      bridge,
      children: createElement(RoutinesView, {
        ...{ state, nav, owner: "engine-1", narrow: phone, phone },
        onNav: (next: RoutinesNav) => void (nav = next),
        onClose: () => {},
        onOpenTask: (botId: string, key: string) => void chats.push(`${botId}:${key}`),
        reading: { shown: true, kept: new Set<string>(), read: () => {} },
      }),
    });
  const createNodeMock = ({ type }: { type: string }) => ({
    ...{ focus: () => void focused.push(type), contains: () => false, style: {}, dataset: {} },
    ...{ closest: () => null, querySelector: () => null, querySelectorAll: () => [] },
    ...{ addEventListener: () => {}, removeEventListener: () => {} },
    ...{ showModal: () => {}, close: () => {}, hasAttribute: () => false },
    getClientRects: () => [],
    getBoundingClientRect: () => ({ right: 320, bottom: 100 }),
    matches: () => false,
  });
  let tree!: ReturnType<typeof create>;
  await act(async () => void (tree = create(element(), { createNodeMock })));
  const draw = () => act(async () => tree.update(element()));
  const all = (id: string) =>
    tree.root.findAll((node) => typeof node.type === "string" && node.props["data-testid"] === id);
  const buttons = (within: Instance = tree.root) => within.findAll(({ type }) => type === "button");
  const nameOf = (button: Instance) => String(button.props["aria-label"] ?? textOf(button));
  return {
    ...{ sent, chats, focused, all, buttons, nameOf, draw },
    nav: () => nav,
    text: () => drawnText(tree.root),
    said: (id: string) => all(id).map(textOf),
    press: async (button: Instance) => {
      const currentTarget = createNodeMock({ type: "button" });
      await act(async () => (button.props.onClick as (event: unknown) => void)({ currentTarget }));
      await draw();
    },
    named: (name: string, within?: Instance) =>
      buttons(within).find((each) => nameOf(each) === name)!,
    fields: () => tree.root.findAll(({ type }) => type === "input" || type === "textarea"),
    become: (next: ClawtrateState, history = runs) => {
      state = next;
      runs = history;
      return draw();
    },
  };
}
const WRITES = /^(?:set|create|update|remove|restore|run|keep)Routine/u;
const page = { nav: { routine: "r1" } };

it("#7753: a weekly routine's page keeps the capital of its day's name", async () => {
  const says = async (expr: string) => {
    const schedule = { ...held.schedule, kind: "cron" as const, everyMs: null, expr, tz: "UTC" };
    const weekly = {
      ...paused,
      schedule,
      enabled: true,
      lastStatus: "ok" as const,
      lastError: null,
    };
    return (await shown(stateOf([weekly]), page, [])).said("routine-state")[0];
  };
  expect(await says("0 17 * * 3")).toContain("Runs Wednesdays at 5:00 PM");
  expect(await says("0 8 * * 1-5")).toContain("Runs weekdays at 8:00 AM");
});

describe("a routine held for its bot team's chat, under Routines", () => {
  it("#6496: its row says why by kind, and Runs and details opens its page, not a chat or the editor", async () => {
    for (const [hold, admin, phone] of [
      ["team", true, false],
      ["team", false, true],
      ["team-lost", true, true],
      ["team-lost", false, false],
    ] as const) {
      const lost = { ...held, pausedReason: hold };
      const view = await shown(stateOf([lost], [garden], admin), { phone });
      const [row] = view.all("routine-held");
      expect(textOf(row!)).toBe(`${TEAM_HOLD[hold].why}Runs and details`);
      const button = view.named("Runs and details for Morning check, Otto", row);
      expect(button.props).toMatchObject({ type: "button" });
      expect([button.props.disabled, button.props.tabIndex]).toEqual([undefined, undefined]);
      await view.press(button);
      expect(view.nav()).toMatchObject({ routine: "r1", run: null });
      expect(view.said("routine-state")[0]).toContain(CHANGED);
      // The keyboard starts at the page's heading, as for any routine.
      expect(view.focused.at(-1)).toBe("h1");
      expect(view.chats).toEqual([]);
      expect(view.text()).toContain(`Paused. ${CHANGED}`);
      expect(view.text()).not.toContain("Save");
      expect(view.sent.filter(({ type }) => WRITES.test(type))).toEqual([]);
    }
  });

  it("#8020: a held one-time team routine keeps Runs and details without a switch after its time", async () => {
    const at = (ms: number): Routine["schedule"] => ({
      ...held.schedule,
      kind: "at",
      everyMs: null,
      at: new Date(ms).toISOString(),
    });
    for (const pausedReason of ["team", "team-lost"] as const) {
      const once = { ...held, pausedReason, schedule: at(ran) };
      const view = await shown(stateOf([once]));
      expect(view.all("routine-switch")).toHaveLength(0);
      await view.press(view.named("Runs and details for Morning check, Otto"));
      expect(view.nav()).toMatchObject({ routine: once.id, run: null });
      expect(view.sent.filter(({ type }) => WRITES.test(type))).toEqual([]);
    }
    const later = await shown(stateOf([{ ...held, schedule: at(Date.now() + 86_400_000) }]));
    expect(later.all("routine-switch")).toHaveLength(1);
  });

  it("#6496: two of the same name keep their own controls, and each opens its own page", async () => {
    const view = await shown(stateOf([held, { ...held, id: "r2" }]));
    const rows = view.all("routine-row");
    expect(rows).toHaveLength(2);
    for (const row of rows)
      expect(view.buttons(row).map(view.nameOf).slice(1)).toEqual([
        "Morning check, Otto, runs on schedule",
        "More for Morning check, Otto",
        "Runs and details for Morning check, Otto",
      ]);
    await view.press(view.named("Runs and details for Morning check, Otto", rows[1]));
    expect(view.nav().routine).toBe("r2");
  });

  it("#6496: its page gives the engine's own words, on it and in its runs", async () => {
    for (const [pausedReason, words] of [
      ["team", CHANGED],
      ["team-lost", GONE],
      ["team-lost", UNKNOWN],
    ] as const) {
      const run = { ...stopped, error: words };
      const state = stateOf([{ ...held, pausedReason, lastError: words }]);
      const view = await shown(state, page, [run]);
      expect(view.said("routine-state")[0]).toContain(`Paused. ${words}`);
      expect(view.said("run-row")[0]).toContain(`Failed: ${words}`);
      expect(
        (await shown(state, { nav: { routine: "r1", run } }, [run])).said("run-summary"),
      ).toEqual([words]);
    }
  });

  it("#6496: the way to the chat to check is there only while that chat is among the person's", async () => {
    const view = await shown(stateOf([held]), page);
    const state = () => view.all("routine-state")[0]!;
    await view.press(view.named("Open chat", state()));
    expect(view.chats).toEqual(["otto:garden"]);
    // Neither the chat's name nor another way to it stands beside the words.
    expect(view.text()).toContain(`Paused. ${CHANGED}`);
    expect(view.text()).not.toContain(garden.title);
    expect(view.said("routine-task")).toEqual([]);
    await view.become(stateOf([held], [{ ...garden, key: "other" }]));
    expect(view.buttons(state())).toEqual([]);
    expect(view.text()).toContain(`Paused. ${CHANGED}`);
    expect(view.text()).not.toContain(garden.title);
    // One whose chat is gone, or isn't the one confirmed, leads to none.
    await view.become(stateOf([{ ...held, pausedReason: "team-lost", lastError: GONE }]));
    expect(view.buttons(state())).toEqual([]);
    expect(view.text()).toContain(`Paused. ${GONE}`);
    expect(view.text()).not.toContain(garden.title);
  });

  it("#6496: another last run's words are never given as why it is paused, nor any on its row", async () => {
    const OTHER = "Something else went wrong.";
    for (const last of [
      { lastFailure: "other" as const },
      { lastStatus: "skipped" as const, lastFailure: undefined },
    ]) {
      const routine = { ...held, ...last, lastError: OTHER } as Routine;
      const { why, next } = TEAM_HOLD.team;
      expect((await shown(stateOf([routine]), page)).said("routine-state")[0]).toContain(
        `Paused. ${why} ${next}`,
      );
    }
    const odd = { ...held, lastError: OTHER };
    const list = (await shown(stateOf([odd]))).text();
    expect(list).toContain(TEAM_HOLD.team.why);
    expect(list).not.toContain(OTHER);
  });

  it("#6496: one paused by the person, brought over, on, or on an engine from before is as it was", async () => {
    for (const [routine, words] of [
      [paused, "Paused. It won't run until resumed."],
      [{ ...held, pausedReason: "imported" as const }, "Paused when it came over."],
      [{ ...held, enabled: true }, "The last run failed."],
    ] as const) {
      const list = await shown(stateOf([routine]));
      expect(list.said("routine-held")).toEqual([]);
      expect(list.text()).toContain("Morning check");
      expect(list.text()).not.toContain(CHANGED);
      const view = await shown(stateOf([routine]), page);
      expect(view.said("routine-state")[0]).toContain(words);
      expect(view.said("routine-task")).toEqual([`Runs in “${garden.title}”`]);
    }
  });

  it("#6496: Resume asks the engine once with no reason, and its refusal leaves the routine held", async () => {
    const view = await shown(stateOf([held]), page);
    await view.press(view.named("Resume"));
    const writes = view.sent.filter(({ type }) => WRITES.test(type));
    expect(writes).toEqual([expect.objectContaining({ id: "r1", enabled: true })]);
    expect(writes[0]).not.toHaveProperty("pausedReason");
    expect(view.said("switch-note")).toEqual(["Nothing changed. It's still paused."]);
    expect(view.said("routine-state")[0]).toContain(`Paused. ${CHANGED}`);
  });

  it("#6496: a hold that comes while its editor is open keeps what was typed", async () => {
    const on = { ...paused, enabled: true, lastStatus: null, lastError: null };
    const view = await shown(stateOf([on]));
    await view.press(view.buttons(view.all("routine-row")[0])[0]!);
    const text = () => view.fields().find(({ props }) => props.id === "e-text")!;
    await act(async () =>
      (text().props.onChange as (event: unknown) => void)({ target: { value: "Water the beds." } }),
    );
    await view.become(stateOf([held]));
    expect(text().props.value).toBe("Water the beds.");
    expect(view.said("routine-held")).toHaveLength(1);
    expect(view.sent.filter(({ type }) => WRITES.test(type))).toEqual([]);
  });

  it("#6496: after a restart it says the same from the record alone", async () => {
    const state = stateOf([held]);
    const again = JSON.parse(JSON.stringify(state)) as ClawtrateState;
    for (const [options, line] of [
      [{}, TEAM_HOLD.team.why],
      [page, `Paused. ${CHANGED}`],
    ] as const) {
      const before = (await shown(state, options)).text();
      expect(before).toContain(line);
      expect((await shown(again, options)).text()).toBe(before);
    }
  });
});

it("#6709: a paused routine explains its new task, then opens the chat made by Run once now", async () => {
  const { sharedSessionKey: _key, lastFailure: _failure, ...rest } = paused;
  const fresh: Routine = {
    ...rest,
    target: "isolated",
    lastRunAt: null,
    lastStatus: null,
    lastError: null,
  };
  const next = "The next answer will be in a new task under Otto.";
  const first: RoutineRun = {
    ...stopped,
    runId: "first",
    status: "ok",
    error: null,
    turnId: "turn-1",
    turn: "done",
    sessionKey: "new",
  };
  // Same title as the fixed conversation, which comes first in the list.
  const tasks = [garden, { ...garden, key: "new" }];
  for (const phone of [false, true]) {
    const view = await shown(stateOf([fresh]), { ...page, phone }, []);
    expect(view.said("routine-next-answer")).toEqual([next]);
    expect(view.named("Open latest chat")).toBeUndefined();
    await view.press(view.named("Run once now"));
    expect(view.sent.filter(({ type }) => WRITES.test(type))).toMatchObject([
      { type: "runRoutineNow", id: fresh.id },
    ]);
    expect(view.named("Open latest chat")).toBeUndefined();

    const done: Routine = { ...fresh, lastRunAt: first.runAt, lastStatus: "ok" };
    await view.become(stateOf([done], tasks), [first]);
    expect(view.said("routine-next-answer")).toEqual([next]);
    expect(view.named("Run once now")).toBeDefined();
    await view.press(view.named("Open latest chat"));
    expect(view.chats).toEqual(["otto:new"]);

    // A later skipped run may name another task, but it did not start a chat.
    const skipped: RoutineRun = {
      ...stopped,
      runAt: ran + 1000,
      status: "skipped",
      sessionKey: garden.key,
    };
    const active: Routine = {
      ...done,
      enabled: true,
      lastRunAt: skipped.runAt,
      lastStatus: "skipped",
    };
    await view.become(stateOf([active], tasks), [skipped, first]);
    expect(view.said("routine-next-answer")).toEqual([next]);
    await view.press(view.named("Open latest chat"));
    expect(view.chats).toEqual(["otto:new", "otto:new"]);

    const fixed: Routine = { ...done, target: "other", sharedSessionKey: garden.key };
    await view.become(stateOf([fixed], tasks));
    expect(view.said("routine-next-answer")).toEqual([]);
    expect(view.named("Open latest chat")).toBeUndefined();
    await view.press(view.named("Runs in “Private garden plans”"));
    expect(view.chats).toEqual(["otto:new", "otto:new", "otto:garden"]);
  }
});

describe("an open routine menu", () => {
  beforeEach(() => {
    vi.stubGlobal("innerWidth", 1200);
    vi.stubGlobal("innerHeight", 900);
  });
  afterEach(() => void vi.unstubAllGlobals());

  const first = { ...paused, enabled: true, nextRunAt: ran + 3_600_000, change: "c1" };
  const guard = "a".repeat(64);
  const rows = (routines: Routine[]) => {
    const state = stateOf(routines);
    state.connection.routineGuards = true;
    state.connection.routineRestore = true;
    return state;
  };
  const more = "More for Morning check, Otto";

  it("#7565: a held routine's menu leads to the team's live check without starting a run", async () => {
    const view = await shown(rows([held]), {}, [], async () => ({ ...held, runGuard: guard }));
    await view.press(view.named(more));
    expect(view.named("Run once now")).toBeUndefined();
    await view.press(view.named("Runs and details"));
    expect(view.nav().routine).toBe(held.id);
    expect(view.sent.some((each) => each.type === "readRoutineTeam")).toBe(true);
    expect(view.sent.filter((each) => WRITES.test(each.type))).toEqual([]);
  });

  it("#7211: the row menu stays for unrelated changes and closes on a new revision or removal", async () => {
    const view = await shown(rows([first]));
    await view.press(view.named(more));
    await view.become(rows([{ ...first }, { ...first, id: "r2", name: "Other" }]));
    expect(!!view.named("Run now")).toBe(true);
    await view.become(rows([{ ...first, change: "c2" }]));
    expect(!!view.named("Run now")).toBe(false);
    await view.press(view.named(more));
    await view.become(rows([]));
    expect(!!view.named("Delete routine")).toBe(false);
  });

  it("#6698: the menu closes when a routine's file changes or goes missing without a revision", async () => {
    const row = { ...paused, fileIds: ["a"] };
    const view = await shown(stateOf([row]));
    await view.press(view.named(more));
    await view.become(stateOf([{ ...row, fileIds: ["a"] }]));
    expect(!!view.named("Run once now")).toBe(true);
    const replaced = { ...row, fileIds: ["b"] };
    await view.become(stateOf([replaced]));
    expect(!!view.named("Run once now")).toBe(false);
    await view.press(view.named(more));
    await view.become(stateOf([{ ...replaced, lostFiles: 1 }]));
    expect(!!view.named("Run once now")).toBe(false);
  });

  it("#7211: without a revision a change of instruction closes More too", async () => {
    const view = await shown(stateOf([paused]));
    await view.press(view.named(more));
    await view.become(stateOf([{ ...paused, text: "Water bed three." }]));
    expect(!!view.named("Run once now")).toBe(false);
  });

  it("#7211: only the row's own review enables Run now and its guard goes with the press", async () => {
    const read = Promise.withResolvers<unknown>();
    const view = await shown(rows([first]), {}, [], () => read.promise);
    await view.press(view.named(more));
    expect(view.named("Run now").props["aria-disabled"]).toBe(true);
    await act(async () => read.resolve({ ...first, runGuard: guard }));
    await view.press(view.named("Run now"));
    expect(view.sent.filter((each) => WRITES.test(each.type))).toMatchObject([
      { type: "runRoutineNow", id: first.id, runGuard: guard },
    ]);
  });

  it("#7211: Run once anyway at the weekly limit keeps the menu's guard", async () => {
    const view = await shown(rows([first]), {}, [], async () => ({ ...first, runGuard: guard }), {
      status: "refused",
      error: "Otto reached its weekly limit.",
      weekLimit: {
        botId: "otto",
        botName: "Otto",
        resetsAt: Date.now() + 86_400_000,
        tokens: 100_000,
        mayChange: true,
      },
    });
    await view.press(view.named(more));
    await view.press(view.named("Run now"));
    await view.press(view.named("Run once anyway"));
    expect(view.sent.filter((each) => each.type === "runRoutineNow")).toMatchObject([
      { runGuard: guard },
      { runGuard: guard, pastWeekLimit: true },
    ]);
  });

  it("#7211: a newer review or one without a guard never starts work", async () => {
    for (const detail of [first, { ...first, text: "Changed", change: "c2", runGuard: guard }]) {
      const view = await shown(rows([first]), {}, [], async () => detail);
      await view.press(view.named(more));
      const run = view.named("Run now");
      expect(run.props["aria-disabled"]).toBe(true);
      expect(run.props.onClick).toBeUndefined();
      // Only Run now waits: the menu is still there, and says why.
      expect(run.props["aria-description"]).toBe(
        detail === first
          ? "The engine on this Mac needs an update to run this routine from here."
          : "This routine just changed.",
      );
      expect(view.named("Delete routine").props.onClick).toBeDefined();
    }
  });

  it("#7211: narrow More closes on change and holds Pause and Delete to the displayed version", async () => {
    const view = await shown(rows([first]), { ...page, phone: true });
    await view.press(view.named("More"));
    await view.become(rows([{ ...first, change: "c2" }]));
    expect(!!view.named("Pause")).toBe(false);
    await view.press(view.named("More"));
    await view.press(view.named("Pause"));
    await view.press(view.named("More"));
    await view.press(view.named("Delete"));
    expect(view.sent.filter((each) => WRITES.test(each.type))).toMatchObject([
      { type: "setRoutineEnabled", enabled: false, ifChange: "c2" },
      { type: "removeRoutine", ifChange: "c2" },
    ]);
  });
});

// The Routines page on the engine: one routine on and one paused; a chosen bot has no check-ins of
// its own above its routines. What the engine doesn't keep isn't drawn, and its own targets,
// outcomes and reasons are. Made-up routines.
import {
  emptyActivity,
  initialState,
  newRun,
  type Run,
  type Transcript,
  type Bot,
  type BotHome,
  type BotTeam,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
  type ConnectionState,
  type HostInfo,
  type Routine,
  type RoutineHistoryRun,
  type RoutineRun,
  type Task,
} from "@clawtrate/core";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { act, create, setUpRailWorld, type Renderer } from "./rail-harness.ts";
import { editorEntry } from "../src/others-chat-words.ts";
import { BridgeProvider } from "../src/bridge.tsx";
import { Editor } from "../src/routines/Editor.tsx";
import { ENGINE_TARGETS, skipGuard } from "../src/routines/draft.ts";
import { ROUTINES_HOME, RoutinesView, type RoutinesNav } from "../src/routines/RoutinesView.tsx";
import { runFailure } from "../src/routines/run-reason.ts";
import { runOutcome } from "../src/routines/schedule.ts";
import { awayWait } from "../src/bots/works-on-words.ts";
import { clockTime } from "../src/format.ts";
import { outcomeOf } from "../src/routines/History.tsx";
import { RunEnding } from "../src/LiveTurn.tsx";
import { shortReason } from "../src/live.ts";

// A read answers at once with what a test gives for its key; any other stays loading, as it does
// on the server renderer, which runs no effects.
const reads = vi.hoisted(() => ({ answer: (_key: string): unknown => undefined }));
vi.mock("../src/routines/read.ts", () => ({
  useKeyedRead: (key: string | null) => {
    const value = key === null ? undefined : reads.answer(key);
    if (value instanceof Error) return [{ status: "error", error: value.message }, () => {}];
    return [value === undefined ? { status: "loading" } : { status: "ready", value }, () => {}];
  },
}));
/** For this test: a routine's runs (its key starts with the host's target) and a run's conversation. */
function answer(runs: RoutineRun[], conversation?: unknown) {
  reads.answer = (key) => (key.startsWith(":0:") ? { runs, nextOffset: null } : conversation);
  onTestFinished(() => void (reads.answer = () => undefined));
}

// The server renderer can't draw a portal: draw it in place.
vi.mock("react-dom", async (actual) => ({
  ...(await actual<object>()),
  createPortal: (children: unknown) => children,
}));

const bot = { id: "otto", name: "Otto", role: "", status: "idle" } as unknown as Bot;
const info: HostInfo = { kind: "desktop", version: "0.1.0" };
const routine = (id: string, name: string, enabled: boolean): Routine => ({
  id,
  botId: "otto",
  name,
  enabled,
  schedule: { kind: "every", everyMs: 3_600_000, expr: null, tz: null, at: null, name: null },
  payload: "agentTurn",
  text: "Look at the garden beds.",
  textCut: false,
  canRecreate: true,
  target: "isolated",
  delivery: "none",
  deliveryChannel: null,
  nextRunAt: enabled ? Date.now() + 3_600_000 : null,
  lastRunAt: null,
  lastStatus: null,
  lastError: null,
  runningAt: null,
  deleteAfterRun: false,
  gated: false,
  updatedAt: null,
});
const run = (over: Partial<RoutineRun>): RoutineRun => ({
  jobId: "r1",
  runId: "run-1",
  runAt: Date.now() - 60_000,
  status: "ok",
  completion: null,
  error: null,
  summary: null,
  durationMs: null,
  model: null,
  provider: null,
  inputTokens: null,
  outputTokens: null,
  totalTokens: null,
  sessionKey: null,
  manual: false,
  ...over,
});

/** The state on the engine, with `routines` listed. */
function stateOf(
  routines: Routine[],
  over: { connection?: Partial<ConnectionState>; tasks?: Task[] } = {},
): ClawtrateState {
  return {
    ...initialState,
    connection: {
      ...initialState.connection,
      status: "connected",
      canOperate: true,
      canManage: true,
      engine: true,
      scopes: ["owner"],
      computer: "this Mac",
      ...over.connection,
    },
    bots: [bot],
    tasksByBot: over.tasks === undefined ? {} : { otto: over.tasks },
    routines: { ...initialState.routines, status: "loaded", schedulerOn: true, routines },
  };
}

function render(state: ClawtrateState, element: ReactElement): string {
  const bridge = {
    info,
    getState: () => state,
    subscribe: () => () => {},
    send: () => new Promise(() => {}),
    invoke: () => new Promise(() => {}),
  } as unknown as ClawtrateBridge;
  return renderToStaticMarkup(createElement(BridgeProvider, { bridge, children: element }));
}

const LISTED = [routine("r1", "Morning check", true), routine("r2", "Brought over", false)];

function view(state: ClawtrateState, nav: Partial<RoutinesNav> = {}): string {
  return render(
    state,
    createElement(RoutinesView, {
      state,
      // The fixture's verified engine.
      owner: state.connection.gatewayId,
      nav: { ...ROUTINES_HOME, ...nav },
      onNav: () => {},
      onClose: () => {},
      onOpenTask: () => {},
      narrow: false,
      phone: false,
      reading: { shown: true, kept: new Set<string>(), read: () => {} },
    }),
  );
}

it("#8929: with several computers the page says whose routines it lists, also when there are none", () => {
  const title = (homes?: Partial<BotHome>[], listed = LISTED) => {
    const page = view({ ...stateOf(listed), ...(homes && { botHomes: homes as BotHome[] }) });
    return /<h1[^>]*>(.*?)<\/h1>/.exec(page)![1]!.replace(/<[^>]+>/g, "");
  };
  const mac: Partial<BotHome> = { id: "here", name: "This Mac", kind: "here", bots: [bot] };
  const studio: Partial<BotHome> = { id: "studio", name: "Studio", kind: "code", bots: [] };
  expect(title()).toBe("Routines");
  expect(title([{ ...mac, current: true }])).toBe("Routines");
  expect(title([{ ...mac, current: true }, studio])).toBe("Routines on this Mac");
  expect(title([mac, { ...studio, current: true }], [])).toBe("Routines on Studio");
});

const draw = (chosen: string | null = null) => view(stateOf(LISTED), { bot: chosen });

const editor = (editing?: Routine, given?: ClawtrateState) => {
  // A dialog notes what had focus as it opens.
  vi.stubGlobal("document", { activeElement: null });
  onTestFinished(() => void vi.unstubAllGlobals());
  const state = given ?? stateOf(editing === undefined ? LISTED : [editing]);
  return render(
    state,
    createElement(Editor, {
      state,
      target:
        editing === undefined ? { mode: "new", botId: "otto" } : { mode: "edit", routine: editing },
      onClose: () => {},
      onSaved: () => {},
    }),
  );
};

/** Each routine row's name and its switch's state, in order. */
const rows = (html: string) =>
  [...html.matchAll(/role="switch" aria-checked="(true|false)"[^>]*aria-label="([^"]+)"/g)].map(
    ([, on, label]) => `${label}: ${on}`,
  );

describe("an open routine page with a skip", () => {
  setUpRailWorld();
  const slot = Date.parse("2026-07-15T10:00:00Z");
  const TICK = 30_000;

  /** The page of a routine skipped at `slot`, on a device whose clock is `ahead` of the engine's. */
  async function open(at: number, ahead: number, list = false) {
    vi.stubGlobal("innerWidth", 1200);
    vi.stubGlobal("innerHeight", 900);
    onTestFinished(() => void vi.unstubAllGlobals());
    vi.useFakeTimers({ now: at });
    onTestFinished(() => void vi.useRealTimers());
    const job = {
      ...routine("garden", "Garden", true),
      nextRunAt: slot + 3_600_000,
      skipAt: slot,
      change: "v1",
    };
    let nav: RoutinesNav = { ...ROUTINES_HOME, routine: list ? null : job.id };
    const writes: BridgeCommand[] = [];
    const read = (): ClawtrateState => {
      const skipAction = Date.now() - ahead >= slot ? "skip" : "undo";
      return stateOf([{ ...job, skipAction }], {
        connection: { gatewayId: "engine", routineSkip: true },
      });
    };
    const engine = { state: read(), asked: 0, error: null as string | null };
    const bridge = {
      info,
      getState: () => engine.state,
      subscribe: () => () => {},
      send: () => new Promise(() => {}),
      invoke: (command: BridgeCommand) => {
        if (command.type === "setRoutineSkip") {
          writes.push(command);
          job.nextRunAt += 3_600_000;
          job.change = "v2";
          engine.state = read();
          return Promise.resolve({
            status: "conflict",
            current: engine.state.routines.routines[0],
          });
        }
        if (command.type !== "refreshRoutines") return new Promise(() => {});
        engine.asked += 1;
        const { error, state } = engine;
        engine.state =
          error === null
            ? read()
            : { ...state, routines: { ...state.routines, status: "error", error } };
        return Promise.resolve();
      },
    } as unknown as ClawtrateBridge;
    const focus = vi.fn();
    const page = () =>
      createElement(BridgeProvider, {
        bridge,
        children: createElement(RoutinesView, {
          state: engine.state,
          owner: "engine",
          nav,
          onNav: (next: RoutinesNav) => void (nav = next),
          onClose: () => {},
          onOpenTask: () => {},
          narrow: false,
          phone: false,
          reading: { shown: true, kept: new Set<string>(), read: () => {} },
        }),
      });
    let tree!: Renderer;
    await act(() => {
      tree = create(page());
    });
    onTestFinished(() => act(() => tree.unmount()));
    const button = (label: string) =>
      tree.root.findAll(
        ({ type, props }) =>
          type === "button" && (props["aria-label"] === label || props.children === label),
      )[0];
    return {
      engine,
      button,
      writes,
      focus,
      async capped(status: "ready" | "loading" | "error", change = "v1") {
        nav = { ...nav, bot: job.botId };
        const { state } = engine;
        const routines = state.routines;
        const value = { routines: [{ ...job, change, skipAction: "undo" }], omitted: 0 };
        reads.answer = (key) => {
          if (!key.includes(":otto:") || status === "loading") return undefined;
          return status === "ready" ? value : new Error("The engine didn't answer.");
        };
        onTestFinished(() => void (reads.answer = () => undefined));
        engine.state = {
          ...state,
          routines: { ...routines, revision: routines.revision + 1, omitted: 1, routines: [] },
        };
        await act(() => tree.update(page()));
      },
      oldTimes: () => tree.root.findAllByProps({ "data-testid": "routine-times-stale" }).length > 0,
      alert: () => {
        const [note] = tree.root.findAll(({ props }) => props["data-testid"] === "switch-note");
        return note && { text: note.props.children, tone: note.props["data-tone"] };
      },
      stale: () =>
        tree.root.findAll(({ props }) => props["data-testid"] === "routines-stale").length > 0,
      async pass(ms: number) {
        for (let left = ms; left > 0; left -= TICK) {
          await act(() => void vi.advanceTimersByTime(Math.min(left, TICK)));
          await act(() => tree.update(page()));
        }
      },
      async press(label: string) {
        const currentTarget = {
          isConnected: true,
          focus,
          getBoundingClientRect: () => ({ right: 320, bottom: 100 }),
        };
        await act(() =>
          (button(label)!.props.onClick as (event: unknown) => void)({ currentTarget }),
        );
        await act(() => tree.update(page()));
      },
    };
  }

  it("#6513: Undo expiring in a focused menu returns focus to More without sending", async () => {
    const { button, pass, press, writes, focus } = await open(slot - 1000, 0, true);
    await press("More for Garden, Otto");
    expect(button("Undo skip")).toBeDefined();
    expect(button("Undo skip")!.props["aria-description"]).toMatch(
      /^Skipping today at \d+:00\s[AP]M$/u,
    );
    vi.stubGlobal("document", { ...document, activeElement: { closest: () => ({}) } });
    await pass(1000);
    expect(button("Undo skip")).toBeUndefined();
    expect(button("Skip next run")).toBeUndefined();
    expect(focus).toHaveBeenCalledTimes(1);
    expect(writes).toEqual([]);
  });

  it("#6513: an edit on another device closes a focused menu and returns focus to More", async () => {
    const { engine, button, pass, press, writes, focus } = await open(slot - 1000, 0, true);
    await press("More for Garden, Otto");
    vi.stubGlobal("document", { ...document, activeElement: { closest: () => ({}) } });
    const { state } = engine;
    const [routine] = state.routines.routines;
    engine.state = {
      ...state,
      routines: { ...state.routines, routines: [{ ...routine!, change: "v2", text: "Weed." }] },
    };
    await pass(1);
    expect(button("Undo skip")).toBeUndefined();
    expect(focus).toHaveBeenCalledTimes(1);
    expect(writes).toEqual([]);
  });

  it("#6513: holding Space or Enter can't submit a changed skip command", async () => {
    const { button, pass, writes, capped } = await open(slot - 1000, 0);
    const key = async (name: string, step: "down" | "up" | "repeat Enter") => {
      const { props } = button(name)!;
      const up = step === "up";
      const repeat = step === "repeat Enter";
      const press = props[up ? "onKeyUp" : "onKeyDown"] as ((event: unknown) => void) | undefined;
      const click = props.onClick as () => void;
      const preventDefault = vi.fn();
      await act(() => {
        press?.({ key: repeat ? "Enter" : " ", repeat, preventDefault });
        // Buttons click on Space up and Enter down unless the handler cancelled it.
        if ((up || repeat) && !preventDefault.mock.calls.length) click();
      });
    };
    await key("Undo", "down");
    await pass(1000);
    await key("Skip next run", "up");
    await key("Skip next run", "repeat Enter");
    await key("Skip next run", "down");
    await capped("ready", "v2");
    await key("Undo", "up");
    await key("Undo", "down");
    await capped("ready", "v3");
    await key("Undo", "up");
    expect(writes).toEqual([]);
    await key("Undo", "down");
    await key("Undo", "up");
    expect(writes).toMatchObject([{ skip: false, slot, ifChange: "v3" }]);
  });

  it("#6513: a pending or failed bot read after a refresh cannot offer the old Undo", async () => {
    const { button, capped, oldTimes } = await open(slot - 1000, 0);
    await capped("ready");
    expect(button("Undo")).toBeDefined();
    for (const status of ["loading", "error"] as const) {
      await capped(status);
      expect(button("Undo")).toBeUndefined();
      expect(oldTimes()).toBe(true);
    }
    await capped("ready");
    expect(oldTimes()).toBe(false);
    expect(button("Undo")).toBeDefined();
  });

  it("#6513: a stale menu choice shows the changed time and waits for another press", async () => {
    const { press, writes, alert } = await open(slot + 1000, 0, true);
    await press("More for Garden, Otto");
    await press("Skip next run");
    expect(writes).toMatchObject([
      { id: "garden", slot: slot + 3_600_000, skip: true, ifChange: "v1" },
    ]);
    // Nothing failed: it is not in red.
    expect(alert()).toEqual({
      text: "This routine changed on another device. Check the new time first.",
      tone: "plain",
    });
    await press("Skip next run");
    expect(writes[1]).toMatchObject({ slot: slot + 7_200_000, ifChange: "v2" });
  });

  it("#6513: on a fast device clock, Undo gives way to Skip once the engine reaches the time", async () => {
    const { engine, button, pass } = await open(slot - 1000, 5 * 60_000);
    await pass(1000);
    expect(button("Undo skip")).toBeDefined();
    await pass(5 * 60_000 + TICK);
    expect(button("Undo skip")).toBeUndefined();
    expect(button("Skip next run")).toBeDefined();
    expect(engine.asked).toBeLessThanOrEqual(14);
  });

  it("#6513: on a slow device clock, Undo gives way to Skip before the device reaches the time", async () => {
    const { button, pass } = await open(slot - 6 * 60_000, -5 * 60_000);
    expect(button("Undo skip")).toBeDefined();
    await pass(60_000 + TICK);
    expect(Date.now()).toBeLessThan(slot);
    expect(button("Undo skip")).toBeUndefined();
    expect(button("Skip next run")).toBeDefined();
  });

  it("#6513: a failed refresh says so with Try again, and nothing asks again until it is pressed", async () => {
    const { engine, button, stale, pass, press } = await open(slot - 6 * 60_000, 0);
    engine.error = "The engine didn't answer.";
    await pass(TICK);
    expect(stale()).toBe(true);
    const { asked } = engine;
    await pass(10 * TICK);
    expect(engine.asked).toBe(asked);
    engine.error = null;
    await press("Try again");
    expect(stale()).toBe(false);
    expect(button("Undo skip")).toBeDefined();
    const retried = engine.asked;
    await pass(TICK);
    expect(engine.asked).toBeGreaterThan(retried);
  });
});

describe("the Routines page on the engine", () => {
  it("#6513: the list and page name the skipped time and the next run even for a Member", () => {
    const now = new Date(2026, 6, 15, 9);
    vi.useFakeTimers({ now });
    onTestFinished(() => void vi.useRealTimers());
    const job = {
      ...routine("garden", "Garden", true),
      skipAt: new Date(2026, 6, 15, 10).getTime(),
      nextRunAt: new Date(2026, 6, 15, 11).getTime(),
      skipAction: "undo" as const,
    };
    const connection = { gatewayId: "engine", routineSkip: true, canManage: false, scopes: [] };
    const state = stateOf([job], { connection });
    const list = view(state);
    expect(list).toMatch(/aria-label="Garden,[^"]*11:00 AM[^"]*, skipping today at 10:00\sAM/u);
    expect(list).toMatch(/>Skipping today at 10:00\sAM</u);
    const tomorrow = { ...job, skipAt: new Date(2026, 6, 16, 10).getTime() };
    expect(view(stateOf([tomorrow], { connection }))).toMatch(
      />Skipping Thu Jul 16 at 10:00\sAM</u,
    );
    const page = view(state, { routine: job.id });
    expect(page).toContain("Skipping");
    expect(page).toContain("10:00 AM");
    expect(page).toContain("11:00 AM");
    expect(page).not.toContain(">Undo<");
    expect(page).not.toContain("Skip next run");
  });

  it("shows the list, its switches and New routine", () => {
    const engine = draw();
    expect(engine).toContain("New routine");
    expect(rows(engine)).toEqual([
      "Morning check, Otto, runs on schedule: true",
      "Brought over, Otto, runs on schedule: false",
    ]);
    expect(engine.match(/data-testid="routine-row"/g)).toHaveLength(2);
  });

  it("#6513: only an owner can replace the pending skip when editing the schedule", () => {
    const job = {
      ...routine("garden", "Garden", true),
      change: "latest",
      skipAt: 100,
      skipAction: "undo" as const,
    };
    const { connection } = stateOf([job], {
      connection: { routineSkip: true, routineGuards: true },
    });
    const manager = { ...connection, scopes: ["read", "operate", "manage"] };
    expect(skipGuard(manager, job)).toBeUndefined();
    expect(skipGuard(connection, job)).toEqual({ clearSkipAt: job.skipAt });
    expect(skipGuard(connection, { ...job, skipAction: "skip" })).toBeUndefined();
  });

  it("#6513: offers one skip or its Undo only to a manager on a current list of repeating routines", () => {
    const connection = { gatewayId: "engine", routineSkip: true };
    const job = { ...routine("garden", "Garden", true), skipAction: "skip" as const };
    const nav = { routine: job.id };
    const state = stateOf([job], { connection });
    const show = (each: Routine) => view(stateOf([each], { connection }), nav);
    expect(show(job)).toContain("Skip next run");
    const pending = { ...job, skipAction: "undo" as const, skipAt: Date.now() - 60_000 };
    const skipped = show(pending);
    expect(skipped).toContain("Skipping");
    expect(skipped).toContain(">Undo<");
    expect(skipped).toContain('aria-label="Undo skip"');
    expect(skipped).not.toContain("Skip next run");
    expect(show({ ...pending, skipAction: "skip" })).toContain("Skipped");
    const paused = show({ ...pending, enabled: false, nextRunAt: null });
    expect(paused).toContain(">Undo<");
    expect(paused).not.toContain("Skip next run");
    for (const change of [
      { enabled: false },
      { nextRunAt: null },
      { purpose: "brief" as const },
      { schedule: { ...job.schedule, kind: "at" as const, at: new Date().toISOString() } },
    ])
      expect(show({ ...job, ...change })).not.toContain("Skip next run");
    for (const change of [
      { routineSkip: false },
      { canManage: false },
      { status: "disconnected" as const },
      { hello: state.routines.listedOn + 1 },
    ])
      expect(view(stateOf([job], { connection: { ...connection, ...change } }), nav)).not.toContain(
        "Skip next run",
      );
    state.routines.status = "error";
    expect(view(state, nav)).not.toContain("Skip next run");
  });

  it("#6513: keeps the recorded hourly start in the editor after a skip and after Undo", () => {
    vi.useFakeTimers({ now: new Date(2026, 6, 15, 9, 37) });
    onTestFinished(() => void vi.useRealTimers());
    const at = new Date(2026, 6, 15, 10).getTime();
    const job = routine("garden", "Garden", true);
    expect(editor({ ...job, nextRunAt: at })).toContain("at 10:00\u202fAM");
    const after = editor({ ...job, nextRunAt: at + 3_600_000, skipAt: at, skipAction: "undo" });
    expect(after).toContain("at 11:00\u202fAM");
    expect(after).toMatch(/Next run · Today at 11:00\sAM<br\/>Skipping · Today at 10:00\sAM</u);
    const day = 24 * 3_600_000;
    const days = (skipAt: number, nextRunAt: number) =>
      editor({
        ...job,
        schedule: { ...job.schedule, kind: "every", everyMs: day, expr: null },
        skipAt,
        nextRunAt,
        skipAction: "undo",
      });
    expect(days(at, at + day)).toMatch(
      /Next run · Tomorrow at 10:00\sAM<br\/>Skipping · Today at 10:00\sAM</u,
    );
    expect(days(at + day, at + 2 * day)).toMatch(
      /Next run · Fri Jul 17 at 10:00\sAM<br\/>Skipping · Tomorrow at 10:00\sAM</u,
    );
  });

  it("leaves out a chosen bot's own check-ins", () => {
    expect(draw("otto")).not.toContain('data-testid="routines-check-ins"');
  });

  it("offers the engine's two targets and no delivery in the editor", () => {
    const engine = editor();
    expect(engine).toContain('aria-label="Runs in: A new task each run"');
    expect(ENGINE_TARGETS).toEqual([
      ["isolated", "A new task each run"],
      ["other", "The same task every time"],
    ]);
    expect(engine).not.toContain('id="e-results"');
    // A new daily routine's zone is shown before Save (F-196).
    expect(engine).toContain('id="e-tz"');
  });

  it("says a run that sent its message started, in no tone of its own", () => {
    expect(runOutcome(run({ status: "ok" }), true)).toEqual({ text: "Started", mark: null });
    const ran = { ...LISTED[0]!, lastRunAt: Date.now() - 60_000, lastStatus: "ok" as const };
    const label = view(stateOf([ran])).match(/aria-label="(Morning check[^"]*)"/)?.[1];
    expect(label).toMatch(/started$/);
  });

  it("#6705: History and run details identify a manual attempt beside the scheduled report at the same time", () => {
    const scheduled = run({ turn: "done", summary: "Watered." });
    const skipped = run({
      runId: "extra",
      runAt: scheduled.runAt,
      manual: true,
      status: "skipped",
      error: "Its last run has not finished.",
    });
    const failed = run({ runId: "retry", manual: true, status: "error", error: "No water." });
    const recovered = run({ runId: "again", manual: true, turn: "done", summary: "Recovered." });
    const rows = [scheduled, skipped, failed, recovered];
    answer(rows.map((each) => ({ ...each, name: "Morning check", botId: "otto" })));
    const state = stateOf(LISTED);
    const routinePage = view(state, { routine: "r1" });
    expect(routinePage.match(/ · Started by hand<\/span>/g)).toHaveLength(3);
    const history = view(state, { mode: "history" });
    expect(history.match(/>Otto · Started by hand · <span/g)).toHaveLength(3);
    const labels = history.match(/aria-label="Morning check, Otto,[^"]+"/g);
    expect(labels).toHaveLength(4);
    expect(labels![0]).not.toContain("Started by hand");
    expect(labels![1]).toContain("Started by hand, Skipped: Its last run has not finished.");
    expect(labels![2]).toContain("Started by hand, Failed: No water.");
    expect(labels![3]).toContain("Started by hand, Recovered.");
    for (const each of rows) {
      const detail = view(state, { routine: "r1", run: each });
      expect(detail.includes(" · Started by hand</p>")).toBe(each.manual);
    }
  });

  it("#6494: a brief routine's run that posted no brief says so in the list, its runs and History", () => {
    const ran = {
      ...LISTED[0]!,
      lastRunAt: Date.now() - 60_000,
      lastStatus: "ok" as const,
      lastTurn: "no-brief" as const,
    };
    const list = view(stateOf([ran]));
    expect(list).toContain("Otto · Every hour · Last run posted no brief");
    expect(list).toMatch(/aria-label="Morning check[^"]*, no brief posted"/);
    expect(list).not.toMatch(/failed/);
    // A run that sent words and no brief keeps them beside it.
    const worded = { turn: "no-brief", summary: "Your brief is ready." } as const;
    const runs = [run({ turn: "no-brief" }), run({ ...worded, runId: "run-2", runAt: 1 })];
    answer(runs.map((each) => ({ ...each, name: "Morning check", botId: "otto" })));
    expect(view(stateOf([ran]), { routine: "r1" }).match(/>No brief posted</g)).toHaveLength(2);
    const history = view(stateOf([ran]), { mode: "history" });
    expect(history).toContain(">No brief posted<");
    expect(history).toContain(">No brief posted · Your brief is ready.<");
    expect(history).not.toContain("Done");
  });

  it("#6493: History shows Stopped before the lead's earlier reply on screen and in its label", () => {
    const summary = "I will check the garden before posting.";
    const stopped = {
      ...run({ turn: "stopped", sessionKey: "garden", summary }),
      name: "Morning check",
      botId: "otto",
    };
    answer([stopped]);
    const state = stateOf(LISTED);
    expect(view(state, { routine: "r1" })).toContain(">Stopped<");
    const history = view(state, { mode: "history" });
    expect(history).toContain(`>Stopped · ${summary}<`);
    expect(history).toContain(`, Stopped · ${summary}"`);
    expect(history).not.toContain("Waiting for you");
  });

  it("#6493: History keeps a silent stop separate from a completed run and a helper wait", () => {
    const runs = [
      run({ turn: "stopped" }),
      run({ turn: "done", runId: "done", summary: "Watered the garden." }),
      run({
        turn: "running",
        runId: "live",
        sessionKey: "garden",
        waiting: true,
        waitingSessionKey: "tools",
      }),
    ];
    answer(runs.map((each) => ({ ...each, name: "Morning check", botId: "otto" })));
    const history = view(stateOf(LISTED), { mode: "history" });
    expect(history).toContain(">Stopped<");
    expect(history).toMatch(/aria-label="Morning check, Otto, [^"]+, Stopped"/);
    expect(history).toContain(">Watered the garden.<");
    expect(history).toContain('data-tone="warn">Waiting for you<');
    expect(history).toMatch(/aria-label="Morning check, Otto, [^"]+, Watered the garden\."/);
    expect(history).toMatch(/aria-label="Morning check, Otto, [^"]+, Waiting for you"/);
  });

  it("#7147: a failed run says what its chat's card says, with the program's words under Details", () => {
    const raw = "claude exited with code 1: spawn /opt/agent/bin/run EACCES";
    const said = (failure: RoutineRun["failure"], error: string | null) => {
      const failed = run({ status: "error", error, ...(failure && { failure, elsewhere: false }) });
      answer([failed]);
      const state = stateOf([LISTED[0]!]);
      const page = view(state, { routine: "r1", run: failed });
      const history = (() => {
        answer([{ ...failed, name: "Morning check", botId: "otto" } as RoutineRun]);
        return view(state, { mode: "history" });
      })();
      return {
        reason: page.match(/data-testid="run-summary">([^<]*)</)?.[1] ?? null,
        details: page.match(/b-disclosure-body">([^<]*)</)?.[1] ?? null,
        row: history.match(/aria-label="Morning check, Otto, [^"]+, (Failed[^"]*)"/)?.[1],
      };
    };
    // The kind the engine recorded says why.
    for (const [failure, reason] of [
      ["process-ended", "The agent program stopped before the turn finished."],
      ["not-signed-in", "The agent program isn&#x27;t signed in on this Mac."],
      ["not-found", "The agent program isn&#x27;t on this Mac."],
      ["auth-required", "This model needs a sign-in with its provider."],
    ] as const)
      expect(said(failure, raw), failure).toEqual({
        reason,
        details: raw,
        row: `Failed: ${reason}`,
      });
    // Where the kind says no more, its own words do, unless they are the system's.
    const plain = "The garden sensor is offline.";
    expect(said("other", plain)).toEqual({ reason: plain, details: null, row: `Failed: ${plain}` });
    expect(said("other", raw)).toEqual({ reason: null, details: raw, row: "Failed" });
    // One whose computer went first isn't said to have failed for a reason.
    const cut = { status: "error", failure: "machine-away", cutOff: true, error: "x".repeat(200) };
    expect(runFailure(cut as RoutineRun, stateOf([]).connection, undefined)).toBeUndefined();
    // One the engine couldn't start keeps the engine's sentence.
    const engines = "That bot is not ready.";
    expect(said(undefined, engines)).toEqual({
      reason: engines,
      details: null,
      row: `Failed: ${engines}`,
    });
  });

  it("#7147: a refused model reads the same in chat, the routine and history, even on an older engine", () => {
    const state = stateOf([LISTED[0]!]);
    state.accounts = {
      ...state.accounts,
      bindings: [{ botId: bot.id, provider: "opencode", model: "different" }],
      models: [{ provider: "opencode", id: "small", name: "Garden Small", available: true }],
    } as ClawtrateState["accounts"];
    const message = "The agent would not run this model or effort. Pick another one.";
    const detail = "Unknown model.";
    for (const choice of ["small", undefined]) {
      const turn: Run = {
        ...newRun("run-1", { state: "running", origin: "local", bound: true }, 11),
        state: "failed",
        outcomeKnown: true,
        anchorItemId: "m1",
        startedAt: 11,
        endedAt: 12,
        error: { kind: "model-refused", message, detail, ...(choice && { choice }) },
      };
      const transcript = {
        ...emptyActivity,
        sessionKey: "garden",
        runs: [turn],
        outbox: [],
        items: [
          {
            id: "m1",
            role: "user",
            timestamp: 9,
            blocks: [],
            model: null,
            sender: "check-in",
            routineId: "r1",
          },
        ],
      } as unknown as Transcript;
      const chat = render(
        state,
        createElement(RunEnding, { run: turn, transcript, taskKey: "garden", bot }),
      );
      const line = chat.match(/class="turn-error-reason">([^<]+)</)?.[1];
      expect(line).toBe(
        choice ? "The agent wouldn&#x27;t run Garden Small for this turn." : message,
      );

      const failed = run({
        status: "error",
        failure: "model-refused",
        error: message,
        failureDetail: detail,
        ...(choice && { failureChoice: choice }),
      });
      answer([{ ...failed, name: "Morning check", botId: "otto" } as RoutineHistoryRun]);
      const page = view(state, { routine: "r1", run: failed });
      expect(page).toContain(`data-testid="run-summary">${line}<`);
      expect(page).toContain(`b-disclosure-body">${detail}<`);
      expect(view(state, { mode: "history" })).toContain(`Failed: ${line}`);
    }
  });

  it("#7147: a run on another computer names that one, never the engine's, or none where it isn't told", () => {
    const { connection } = stateOf([]);
    const machines = [{ id: "laptop", name: "Spare laptop" }];
    const reason = (more: Partial<RoutineRun>, failure: RoutineRun["failure"] = "not-signed-in") =>
      runFailure(
        { ...run({ status: "error" }), ...(failure && { failure }), ...more },
        connection,
        machines,
      )?.reason;
    expect(reason({ elsewhere: false })).toBe("The agent program isn't signed in on this Mac.");
    expect(reason({ elsewhere: true, ranOn: "laptop" })).toBe(
      "The agent program isn't signed in on Spare laptop.",
    );
    expect(reason({ elsewhere: true, ranOn: "laptop" }, "not-found")).toBe(
      "The agent program isn't on Spare laptop.",
    );
    for (const untold of [{}, { ranOn: "gone" }])
      expect(reason({ elsewhere: true, ...untold })).toBe(
        "The agent program isn't signed in on the other computer.",
      );
    // An engine from before it said where.
    for (const failure of ["not-found", "not-signed-in"] as const) {
      expect(reason({}, failure)).toMatch(/ the computer this bot worked on\.$/);
      expect(reason({}, failure)).not.toContain("this Mac");
    }
  });

  it("#9540: a run that failed without internet says so on its page and in the runs, naming the computer it ran on", () => {
    const { connection } = stateOf([]);
    const said = "API Error: Can't reach the API server — check your internet or DNS (ENOTFOUND)";
    const line = (where: string) =>
      `Couldn't reach the model's provider. Check the internet connection on ${where}.`;
    const failed = (more: Partial<RoutineRun>) =>
      run({ status: "error", failure: "other", error: said, ...more });
    const machines = [{ id: "laptop", name: "Spare laptop" }];
    for (const [more, where] of [
      [{ elsewhere: false }, "this Mac"],
      [{ elsewhere: true, ranOn: "laptop" }, "Spare laptop"],
      [{}, "the computer this bot worked on"],
    ] as const)
      expect(runFailure(failed(more), connection, machines)).toEqual({
        reason: line(where),
        details: said,
      });
    const state = stateOf([LISTED[0]!]);
    const here = failed({ elsewhere: false });
    answer([here]);
    const shown = line("this Mac").replaceAll("'", "&#x27;");
    expect(view(state, { routine: "r1", run: here })).toContain(
      `<p data-testid="run-summary">${shown}</p>`,
    );
    answer([{ ...here, name: "Morning check", botId: "otto" } as RoutineHistoryRun]);
    expect(view(state, { mode: "history" })).toContain(`Failed: ${shown}`);
  });

  it("#7147: the engine's own guidance stands in front beside Run now, however long, never under Details", () => {
    const { connection } = stateOf([]);
    const name = "The very long name of a bot that looks after the garden ".repeat(3).trim();
    const guidance = `Codex stopped before Clawtrate could tell whether ${name} got this. Check what ${name} did before you send it again.`;
    const failed = run({
      ...{ status: "error", failure: "process-ended", elsewhere: false },
      ...{ error: guidance, failureDetail: guidance },
    });
    expect(runFailure(failed, connection, undefined)).toEqual({ reason: guidance, details: null });
    answer([failed]);
    const page = view(stateOf([LISTED[0]!]), { routine: "r1", run: failed });
    expect(page).toContain(`<p data-testid="run-summary">${guidance}</p>`);
    expect(page).not.toContain('data-testid="run-details"');
    // Its program's own words, where the engine kept them, are under Details.
    const own = "context_length_exceeded";
    expect(
      runFailure({ ...failed, failure: "other", failureDetail: own }, connection, undefined),
    ).toEqual({ reason: guidance, details: own });
  });

  it("#7147: a system's code or path stays under Details, and a sentence with a slash doesn't", () => {
    for (const system of [
      "EACCES: permission denied, open '/private/garden/bed.txt'",
      "spawn ENOENT",
      "getaddrinfo ENOTFOUND api.garden.example",
      "Can't open /opt/agent/bin/run",
      "Can't open C:\\agent\\run.exe",
    ])
      expect(shortReason(system), system).toBeNull();
    for (const plain of [
      "The garden sensor is offline.",
      "Choose Opus and/or Sonnet, then try again.",
      "Run /login to sign in again.",
      "EASTER beds aren't planted yet.",
    ])
      expect(shortReason(plain), plain).toBe(plain);
  });

  it("#2532: a run whose computer disconnected says so, and isn't said to have failed", () => {
    const error = "Spare laptop disconnected. We couldn't confirm how this run ended.";
    expect(runOutcome(run({ status: "error", error, cutOff: true }), true)).toEqual({
      text: error,
      mark: "stopped",
    });
    const cut = {
      ...LISTED[0]!,
      lastRunAt: Date.now() - 60_000,
      lastStatus: "error" as const,
      lastFailure: "machine-away" as const,
    };
    const list = view(stateOf([cut]));
    expect(list).toContain("Last run disconnected");
    expect(list).toMatch(/aria-label="Morning check[^"]*disconnected"/);
    expect(list).not.toMatch(/failed/);
  });

  it("#6700: a run that hasn't begun says what it waits for in the list, its runs and History, never Running", () => {
    const waits = { waitsOn: "work" as const, waitsIn: "Shelf counts" };
    const waiting = {
      ...LISTED[0]!,
      lastRunAt: Date.now() - 60_000,
      lastStatus: "ok" as const,
      lastTurn: "running" as const,
      ...waits,
    };
    const list = view(stateOf([waiting]));
    expect(list).toContain("Waiting for earlier work in “Shelf counts”");
    expect(list).toMatch(
      /aria-label="Morning check[^"]*waiting for earlier work in “shelf counts”/i,
    );
    expect(list).not.toMatch(/Running/);
    const words = (more: Partial<RoutineRun>) =>
      awayWait([], run({ turn: "running", sessionKey: "t1", ...more }));
    expect(words(waits)).toBe("Waiting for earlier work in “Shelf counts”");
    expect(words({ waitsOn: "work" })).toBe("Waiting for earlier work in its chat");
    expect(words({ ...waits, waitsOn: "answer" })).toBe(
      "Waiting for your answer in “Shelf counts”",
    );
    expect(words({ waitsOn: "approval" })).toBe("Waiting for your approval in its chat");
    expect(words({ waitsOn: "place" })).toBe("Waiting for its turn behind other chats");
    expect(words({ waitsOn: "start" })).toBe("Waiting for its turn");
    expect(words({})).toBeUndefined();
    // After when it was due, for one the schedule started, in each place it is told.
    const due = Date.now();
    const report = { ...waits, waitsDue: due };
    const said = `Due at ${clockTime(due)}. Waiting for earlier work in “Shelf counts”`;
    expect(words(report)).toBe(said);
    expect(view(stateOf([{ ...waiting, waitsDue: due }]))).toContain(said);
    const row = run({ turn: "running", sessionKey: "t1", ...report });
    const inHistory: RoutineHistoryRun = { ...row, name: "Morning check", botId: "otto" };
    answer([inHistory]);
    for (const nav of [{ mode: "history" as const }, { routine: "r1" }]) {
      const html = view(stateOf([waiting]), nav);
      expect(html).toContain(said);
      expect(html).not.toContain(">Running<");
      // Whole on a phone too, where History cuts a run's other words to one line.
      if ("mode" in nav) expect(html).toContain('class="r-row-line" data-waits="true"');
    }
    // The computer it was sent for comes first: nothing else would start it.
    const machine = { id: "laptop", name: "Spare laptop", connected: false, lastSeenAt: 1 };
    expect(awayWait([machine], { ...waits, waitsFor: "laptop" })).toBe("Waiting for Spare laptop");
    expect(
      outcomeOf(run({ turn: "running", ...waits }), words(waits), null, stateOf([]).connection, [
        machine,
      ]),
    ).toEqual({
      text: "Waiting for earlier work in “Shelf counts”",
    });
  });

  it("#2532: a routine whose run waits for a computer that isn't connected says so, and Running now once it is", () => {
    const waits = {
      ...LISTED[0]!,
      lastRunAt: Date.now() - 60_000,
      lastStatus: "ok" as const,
      lastTurn: "running" as const,
      waitsFor: "laptop",
    };
    const machine = { id: "laptop", name: "Spare laptop", connected: false, lastSeenAt: 1 };
    const away = view({ ...stateOf([waits]), workMachines: [machine] });
    expect(away).toContain("Waiting for Spare laptop");
    expect(away).not.toContain("Running now");
    // Also for a screen reader, with a later run skipped and with a one-time one, off once sent.
    const heard = /aria-label="Morning check[^"]*waiting for spare laptop"/;
    const skipped = { ...waits, lastStatus: "skipped" as const, lastSkip: "away" as const };
    const at = { ...waits.schedule, kind: "at" as const, at: new Date().toISOString() };
    const once = { ...waits, enabled: false, nextRunAt: null, schedule: at };
    for (const each of [waits, skipped, once])
      expect(view({ ...stateOf([each]), workMachines: [machine] })).toMatch(heard);
    const here = view({ ...stateOf([waits]), workMachines: [{ ...machine, connected: true }] });
    expect(here).toContain("Running now");
    expect(here).not.toContain("Waiting for Spare laptop");
  });

  it("#6493: Schedule, Runs and the lead's conversation name the helper who needs a decision", () => {
    const pending = run({
      sessionKey: "garden",
      turn: "running",
      waiting: true,
      waitingSessionKey: "tools",
    });
    const routine = {
      ...LISTED[0]!,
      lastRunAt: pending.runAt,
      lastStatus: "ok" as const,
      lastTurn: "running" as const,
      waitingSessionKey: "tools",
      waitingOnHelper: true as const,
    };
    const state = stateOf([routine]);
    state.bots = [bot, { ...bot, id: "fern", name: "Fern" }];
    state.tasksByBot = {
      otto: [{ botId: "otto", key: "garden", status: "running" } as Task],
      fern: [{ botId: "fern", key: "tools", status: "waiting" } as Task],
    };
    const conversation = {
      status: "kept",
      message: "Check the garden",
      items: [],
      omitted: 0,
      waiting: false,
    };
    for (const nav of [{}, { routine: "r1" }, { routine: "r1", run: pending }]) {
      answer([pending], "run" in nav ? conversation : undefined);
      const page = view(state, nav);
      expect(page).toContain("Waiting for you");
      expect(page).toContain("Open Fern&#x27;s chat");
      expect(page).not.toContain("Open Otto&#x27;s chat");
      if ("run" in nav) expect(page).toContain("Check the garden");
    }
    state.tasksByBot = { otto: state.tasksByBot.otto! };
    answer([pending]);
    const missing = view(state);
    expect(missing).toMatch(/<button[^>]*disabled=""[^>]*>Chat unavailable<\/button>/);
    expect(missing).not.toContain("Open chat");
  });

  it("F-190: the routine list points to the chat waiting for you", () => {
    const waiting = {
      ...LISTED[0]!,
      lastRunAt: Date.now(),
      lastStatus: "ok" as const,
      lastTurn: "running" as const,
      waitingSessionKey: "garden",
    };
    const list = view(stateOf([waiting]));
    expect(list).toContain("Waiting for you");
    expect(list).toContain("Open chat");
    expect(list).not.toContain("last today, running");
  });

  it("F-190: Runs shows the waiting chat and keeps each skip's recorded reason", () => {
    answer([
      run({ runId: "a", status: "skipped", error: "the last run is waiting for you." }),
      run({ runId: "b", status: "skipped", error: "Its last run has not finished." }),
      run({ turn: "running", waiting: true, sessionKey: "garden" }),
    ]);
    const runs = view(stateOf(LISTED), { routine: "r1" });
    expect(runs).toContain("Waiting for you");
    expect(runs).toContain("Open chat");
    expect(runs).toContain("Skipped: the last run is waiting for you.");
    expect(runs).toContain("Skipped: Its last run has not finished.");
  });

  it("shows a skipped or failed run's own reason under its outcome", () => {
    const reason = "Its last run has not finished.";
    const skipped = view(stateOf(LISTED), {
      routine: "r1",
      run: run({ status: "skipped", error: reason }),
    });
    expect(skipped).toContain("<strong>Skipped</strong>");
    expect(skipped).toContain(`<p data-testid="run-summary">${reason}</p>`);
    const failed = view(stateOf(LISTED), {
      routine: "r1",
      run: run({ status: "error", error: "That bot is not ready." }),
    });
    expect(failed).toContain("<strong>Failed</strong>");
    expect(failed).toContain("That bot is not ready.");
  });

  it("names a one-task routine's task, or says where it runs, never its id", () => {
    const one = (key?: string): Routine => ({
      ...LISTED[0]!,
      target: "other",
      ...(key === undefined ? {} : { sharedSessionKey: key }),
    });
    const task = { key: "task-7", botId: "otto", title: "Garden" } as unknown as Task;
    const page = (each: Routine) => view(stateOf([each], { tasks: [task] }), { routine: each.id });
    expect(page(one("task-7"))).toMatch(/data-testid="routine-task"[^>]*>Runs in “Garden”</);
    expect(page(one())).toContain("Runs in one task, made at its first run.");
    const gone = page(one("task-9"));
    expect(gone).toContain("Runs in one task.");
    expect(gone).not.toContain("task-9");
  });

  it("#9615: a routine that runs in the bot's main chat says Main, as the sidebar does", () => {
    const task = { key: "task-1", botId: "otto", title: "Call the florist", isMain: true } as Task;
    const routine: Routine = { ...LISTED[0]!, target: "other", sharedSessionKey: task.key };
    const page = view(stateOf([routine], { tasks: [task] }), { routine: routine.id });
    expect(page).toMatch(/data-testid="routine-task"[^>]*>Runs in “Main”</);
    expect(page).not.toContain("Call the florist");
  });

  it("#6709: a new task is explained while runs load, without linking a skipped or missing chat", () => {
    const on = LISTED[0]!;
    const tasks = [{ key: "old", botId: "otto", title: "Garden" } as Task];
    const page = (each: Routine) => view(stateOf([each], { tasks }), { routine: each.id });
    const next = "The next answer will be in a new task under Otto.";
    expect(page(on)).toContain(next);
    const skipped = run({ status: "skipped", sessionKey: "old", error: "Busy." });
    answer([skipped]);
    expect(page(on)).not.toContain("Open latest chat");
    // Never substitute an older chat for a latest one that is gone.
    answer([
      run({ runId: "gone", turnId: "turn-2", sessionKey: "gone" }),
      run({ runId: "old", turnId: "turn-1", sessionKey: "old" }),
    ]);
    expect(page(on)).toContain(next);
    expect(page(on)).not.toContain("Open latest chat");
    const theirs = { ...on, cantReword: true as const };
    expect(page({ ...theirs, whose: { name: "Sam" } })).toContain(
      "The next answer will be in a new task for Sam.",
    );
    expect(page(theirs)).toContain("The next answer will be in a new task.");
    // Not on an engine, which is said by its absence.
    const here = stateOf([on], { tasks });
    const { engine: _, ...connection } = here.connection;
    expect(view({ ...here, connection }, { routine: on.id })).not.toContain("The next answer");
    expect(page({ ...on, enabled: false, pausedReason: "team" })).not.toContain("The next answer");
  });

  it("#7013: a routine that came here off with its bot says so, and never names a program it isn't from", () => {
    const page = (each: Routine) => view(stateOf([each]), { routine: each.id });
    const words = "It came here turned off with its bot. Check its chat before you turn it on.";
    const brought = { ...LISTED[1]!, pausedReason: "imported" as const };
    const came = page({ ...brought, movedHere: true });
    expect(came).toContain(words);
    expect(came).not.toContain("OpenClaw");
    expect(came).toContain("Resume");
    expect(page({ ...LISTED[0]!, movedHere: true })).not.toContain(words);
    // One brought over from another program keeps its own words.
    expect(page(brought)).toContain("once it&#x27;s off in OpenClaw.");
  });

  /** Noon on Wed, Dec 16, 2026 here, a one-time routine due at 9:00 that day, and its bot's folder. */
  const folderGone = () => {
    vi.useFakeTimers({ now: new Date(2026, 11, 16, 12) });
    onTestFinished(() => void vi.useRealTimers());
    answer([]);
    const due = new Date(2026, 11, 16, 9).getTime();
    const schedule = {
      kind: "at" as const,
      at: new Date(due).toISOString(),
      everyMs: null,
      expr: null,
      tz: null,
      name: null,
    };
    const once: Routine = { ...routine("r3", "Water the figs", true), schedule, nextRunAt: due };
    /** The Schedule tab, the routine's page or the calendar, its words with plain spaces. */
    const shown = (each: Routine[], nav: Partial<RoutinesNav> = {}, missing = true) =>
      view(
        {
          ...stateOf(each),
          bots: [missing ? { ...bot, missingFolder: "/Volumes/Work/bots/otto" } : bot],
        },
        nav,
      )
        .replaceAll("&#x27;", "'")
        .replaceAll("\u202f", " ");
    return { once, shown };
  };
  const WAITS = "Was due today at 9:00 AM. It runs once Otto's folder is back.";

  it("#5030: a one-time routine due while its bot's folder is missing says since when it waits, on its row, its page and the calendar", () => {
    const { once, shown } = folderGone();
    const list = shown([once]);
    expect(list).toContain(WAITS);
    expect(list).toContain("Open chat");
    expect(list).toMatch(/aria-label="Water the figs, Otto, [^"]*, was due today at 9:00 AM, /);
    expect(list).not.toContain("next run");
    const page = shown([once], { routine: "r3" });
    expect(page).toContain(WAITS);
    expect(page).toContain("Open chat");
    expect(page).toContain(">No runs yet.<");
    expect(page).not.toContain("Next run");
    const day = shown([once], { mode: "day" });
    expect(day).toMatch(
      /aria-label="Water the figs, Otto, Wed Dec 16 9:00 AM, waits for Otto's folder"/,
    );
    expect(day).toContain(">Not run yet<");
    // One due days ago says its date.
    const old = new Date(2026, 11, 3, 9).getTime();
    expect(shown([{ ...once, nextRunAt: old }])).toContain("Was due Dec 3 at 9:00 AM.");
  });

  it("#5030: the line is gone once the routine ran, its time was moved, or it was paused or deleted", () => {
    const { once, shown } = folderGone();
    expect(shown([once])).toContain(WAITS);
    const later = new Date(2026, 11, 17, 9).getTime();
    const ran = { enabled: false, nextRunAt: null, lastRunAt: Date.now(), lastStatus: "ok" };
    for (const now of [ran, { nextRunAt: later }, { enabled: false, nextRunAt: null }]) {
      const each = { ...once, ...now } as Routine;
      for (const nav of [{}, { routine: "r3" }, { mode: "day" as const }]) {
        const html = shown([each], nav);
        // A day's list has only what ran on it or is to come.
        if (!("mode" in nav)) expect(html).toContain("Water the figs");
        expect(html).not.toMatch(/Was due|waits for|Not run yet/iu);
      }
    }
    expect(shown([])).not.toContain("Was due");
  });

  it("#5030: a repeating routine, and one whose bot has its folder, are as they were", () => {
    const { once, shown } = folderGone();
    expect(shown([once])).toContain(WAITS);
    const { schedule } = routine("r1", "Morning check", true);
    const repeating = { ...once, schedule };
    for (const nav of [{}, { routine: "r3" }, { mode: "day" as const }]) {
      expect(shown([repeating], nav)).toBe(shown([repeating], nav, false));
      expect(shown([once], nav, false)).not.toMatch(/was due|waits for|Not run yet/iu);
    }
    expect(shown([once], { routine: "r3" }, false)).toContain("Next run");
  });

  describe("another person's routine on an engine several people share", () => {
    const sams: Routine = { ...LISTED[0]!, cantReword: true, whose: { name: "Sam" } };
    const ONLY_SAM = "Only Sam can change what this routine says or run it now.";
    const field = (html: string, id: string) =>
      html.match(new RegExp(`<[a-z]+[^>]*id="${id}"[^>]*>`))?.[0] ?? "";

    it("#3617: its editor shows the name and the words to read, with who can change them, and still sets its time", () => {
      const html = editor(sams);
      expect(html).toContain(ONLY_SAM);
      for (const id of ["e-name", "e-text"]) expect(field(html, id)).toMatch(/readonly=""/i);
      expect(html).toContain("Look at the garden beds.");
      expect(field(html, "e-when")).not.toMatch(/disabled|readonly/i);
      expect(html).not.toMatch(/<fieldset[^>]*disabled/);
      expect(html).toContain(">Save changes</button>");
      // One's own has its words to change, and nothing about whose it is.
      const own = editor(LISTED[0]);
      expect(own).not.toContain("can change what this routine says");
      for (const id of ["e-name", "e-text"]) expect(field(own, id)).not.toMatch(/readonly/i);
    });

    it("#3617: on a device nobody marked its editor is only read, and says how to mark the device", () => {
      const html = editor({ ...LISTED[0]!, cantReword: true });
      expect(html).toContain(
        "This device isn&#x27;t marked as yours, so it can&#x27;t change this. Mark it in Settings › Computers on this Mac.",
      );
      expect(html).toMatch(/<fieldset[^>]*disabled/);
      expect(html).not.toContain(">Save changes</button>");
      expect(html).toContain(">Close</button>");
      // Its title promises no edit; one whose time can be set keeps it.
      const title = (drawn: string) => drawn.match(/<h2[^>]*>([^<]+)<\/h2>/)?.[1];
      expect([html, editor(sams), editor(LISTED[0])].map(title)).toEqual([
        "Routine",
        "Edit routine",
        "Edit routine",
      ]);
    });

    it("#3617: its menu opens an editor that is only read as that, and any other to edit", () => {
      expect(editorEntry({ cantReword: true })).toBe("Open routine");
      expect(editorEntry({ cantReword: true, whose: { name: "Sam" } })).toBe("Edit routine");
      expect(editorEntry(LISTED[0]!)).toBe("Edit routine");
    });

    it("#3617: its page has no Run now, and still its pause", () => {
      const page = (each: Routine) => view(stateOf([each]), { routine: each.id });
      expect(page(LISTED[0]!)).toContain("Run now");
      expect(page(sams)).not.toContain("Run now");
      expect(page(sams)).toContain("Pause");
    });
  });

  it("leaves out what the engine doesn't keep on a routine's page", () => {
    const facts = (html: string) => [...html.matchAll(/<dt>([^<]+)<\/dt>/g)].map(([, dt]) => dt);
    expect(facts(view(stateOf(LISTED), { routine: "r1" }))).toEqual(["Schedule", "Next run"]);
  });

  it("says routines run only while the app is open, for an engine on this computer only", () => {
    const line = "Routines on this Mac run only while Clawtrate is open and this Mac is awake.";
    expect(draw()).toContain(line);
    const paired = stateOf(LISTED, { connection: { scopes: [], computer: "Ada's Mac" } });
    expect(view(paired)).not.toContain("only while Clawtrate is open");
  });

  it("#7418: a new routine's form says it runs only while the app is open, where the page does", () => {
    const line = "Routines on this Mac run only while Clawtrate is open and this Mac is awake.";
    expect(editor()).toContain(line);
    // Its page says it for one already there.
    expect(editor(LISTED[0])).not.toContain("only while Clawtrate is open");
    const paired = stateOf(LISTED, { connection: { scopes: [], computer: "Ada's Mac" } });
    const listed = stateOf(LISTED);
    const unread = { ...listed, routines: { ...listed.routines, status: "loading" as const } };
    const copied = { ...listed, engineCopied: { state: "not-here" as const } };
    for (const state of [paired, unread, copied]) {
      expect(view(state)).not.toContain("only while Clawtrate is open");
      expect(editor(undefined, state)).not.toContain("only while Clawtrate is open");
    }
  });

  it("says each sent run by how its turn went, and its last one on its row", () => {
    answer([
      run({ runId: "a", turn: "running" }),
      run({ runId: "b", turn: "done" }),
      run({ runId: "c", turn: "stopped" }),
      run({ runId: "d" }),
      run({ runId: "e", status: "error", error: "It ran out." }),
    ]);
    const outcomes = (html: string) =>
      [...html.matchAll(/class="r-run-how"(?: data-tone="(\w+)")?>([^<]+)</g)].map(
        ([, tone, text]) => (tone === undefined ? text : `${text} (${tone})`),
      );
    expect(outcomes(view(stateOf(LISTED), { routine: "r1" }))).toEqual([
      "Running",
      "Done",
      "Stopped",
      "Started",
      "Failed: It ran out. (danger)",
    ]);

    const last = (over: Partial<Routine>) => {
      const ran = { ...LISTED[0]!, lastRunAt: Date.now() - 60_000, lastStatus: "ok" as const };
      return view(stateOf([{ ...ran, ...over }])).match(
        /aria-label="Morning check[^"]*, (\w+)"/,
      )?.[1];
    };
    expect(last({ lastTurn: "running" })).toBe("running");
    expect(last({ lastTurn: "done" })).toBe("done");
    expect(last({ lastTurn: "stopped" })).toBe("stopped");
    expect(last({})).toBe("started");
    expect(last({ lastStatus: "error", lastError: "It ran out." })).toBe("failed");
  });

  it("#9533: a run the time limit stopped says so in the runs and on its row; one a person stopped only that it stopped", () => {
    answer([run({ runId: "a", turn: "time-limit" }), run({ runId: "b", turn: "stopped" })]);
    const runs = view(stateOf(LISTED), { routine: "r1" });
    expect([...runs.matchAll(/class="r-run-how"[^>]*>([^<]+)</g)].map(([, text]) => text)).toEqual([
      "Stopped at the time limit",
      "Stopped",
    ]);
    const row = (lastTurn: Routine["lastTurn"]) => {
      const ran = { ...LISTED[0]!, lastRunAt: Date.now() - 60_000, lastStatus: "ok" as const };
      return view(stateOf([{ ...ran, lastTurn: lastTurn! }]));
    };
    expect(row("time-limit")).toContain("Last run stopped at the time limit");
    expect(row("time-limit")).toMatch(/aria-label="Morning check[^"]*, stopped at the time limit"/);
    expect(row("stopped")).not.toContain("time limit");
  });

  it("says a routine its bot made was made by it, on its row and its page; a person's says nothing", () => {
    const made = { ...LISTED[0]!, madeBy: "bot" as const };
    const list = view(stateOf([made, LISTED[1]!]));
    expect(list).toMatch(/aria-label="Morning check, Otto, [^"]*, made by Otto"/);
    expect(list.match(/>Made by Otto · /g)).toHaveLength(1);
    expect(view(stateOf([made]), { routine: "r1" })).toMatch(/>Made by Otto<\/p>/);
    const person = view(stateOf(LISTED), { routine: "r1" });
    expect(person).toMatch(/>Otto<\/p>/);
    expect(person).not.toContain("Made by");
  });

  it('says a routine\'s page and runs without "gateway"', () => {
    const cron = {
      ...LISTED[0]!,
      schedule: {
        kind: "cron" as const,
        expr: "*/7 3 * * *",
        tz: "UTC",
        everyMs: null,
        at: null,
        name: null,
      },
    };
    const page = view(stateOf([cron]), { routine: "r1" });
    expect(page).toContain("<small>in cron format</small>");

    // A run's own conversation, read: the routine's message heads it.
    const sent = (() => {
      const each = run({ sessionKey: "task-1" });
      answer([each], {
        status: "kept",
        message: "Look.",
        messageCut: false,
        items: [],
        omitted: 0,
      });
      return view(stateOf(LISTED), { routine: "r1", run: each });
    })();
    expect(sent).toContain("The routine&#x27;s message, as it was sent");

    // A run named by its start that the runs read now don't have.
    answer([run({})]);
    const gone = view(stateOf(LISTED), { routine: "r1", run: { runAt: 5 } });
    expect(gone).toContain("This run isn&#x27;t among the latest 20 runs for this routine now.");

    for (const html of [page, sent, gone]) expect(html).not.toMatch(/gateway/i);
  });

  it("#6427: the editor says a routine changed elsewhere though its fields came back, on an engine that keeps guards", () => {
    vi.stubGlobal("document", { activeElement: null });
    onTestFinished(() => void vi.unstubAllGlobals());
    const opened = { ...LISTED[0]!, change: "change-1" };
    // Renamed and named back elsewhere: the same fields, a later change.
    const now = { ...opened, change: "change-3" };
    const drawn = (routineGuards: boolean) => {
      const state = stateOf([now], { connection: { routineGuards } });
      const target = { mode: "edit", routine: opened } as const;
      return render(
        state,
        createElement(Editor, { state, target, onClose: () => {}, onSaved: () => {} }),
      );
    };
    expect(drawn(true)).toContain('data-testid="editor-changed"');
    // An engine that doesn't hold a write to its change compares the fields, as before.
    expect(drawn(false)).not.toContain('data-testid="editor-changed"');
  });

  it("says what the editor can't change of a schedule it can't edit", () => {
    // Every 90 seconds: no count of minutes or hours the editor offers.
    const odd = { ...LISTED[0]!, schedule: { ...LISTED[0]!.schedule, everyMs: 90_000 } };
    const locked = editor(odd)
      .match(/data-testid="locked">.*?<br\/>([^<]+)<\/div>/)?.[1]
      ?.replaceAll("&#x27;", "'");
    expect(locked).toBe(
      "This schedule can't be changed in this editor. You can rename the routine and change its " +
        "instruction here. To run it at other times, make a new routine and delete this one.",
    );
  });
});

it("#6762: the editor names a reused or missing chat and keeps just the approval for a fresh task", () => {
  const current = routine("garden", "Count the plants", true);
  const state = stateOf([current]);
  state.bots = [{ ...bot, permissions: "ask" }];
  const created = editor(undefined, state);
  expect(created).not.toContain("The next answer will be in a new task");
  const footer = created.match(/<footer[^>]*>(.*?)<\/footer>/)?.[1] ?? "";
  expect(footer).toMatch(/routine-summary.*Otto asks before changes.*Bot settings.*Create routine/);
  expect(editor(current, state)).toContain("Otto asks before changes");
  current.target = "other";
  expect(editor(current, state)).toContain("the same task under Otto");
  current.sharedSessionKey = "not-listed";
  expect(editor(current, state)).toContain("The destination chat isn&#x27;t available");
});

it("#6762: the original chat and its bots are named, with no promise before the engine has checked its team", () => {
  const current = routine("garden", "Weekly count", true);
  current.target = "other";
  current.sharedSessionKey = "original";
  const task = {
    key: "original",
    title: "Review",
    botId: bot.id,
    teamChat: { teamId: "garden", route: "lead", botIds: [bot.id, "june"], atWork: false },
  } as Task;
  const state = stateOf([current], { tasks: [task] });
  state.bots = [bot, { ...bot, id: "june", name: "June" }, { ...bot, id: "pip", name: "Pip" }];
  state.botTeams = [
    {
      id: "garden",
      name: "Review of the garden beds, supplies and planting plan",
      members: [{ botId: bot.id }, { botId: "pip" }],
    } as BotTeam,
  ];
  const html = editor(current, state);
  expect(html).toContain("It uses “Review”, with Otto and June.");
  expect(html).not.toContain("The next answer will be");
});

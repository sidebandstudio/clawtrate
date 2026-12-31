// Calendar on the engine: a past run at the time it was due, saying how it went as History does and
// opening that run; what the days say when their runs were read whole, in part or not at all; and
// one bot's runs asked for by that bot. Made-up routines, on the window's own clock.
import {
  initialState,
  type Bot,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
  type Routine,
  type RoutineRun,
  type Task,
} from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import type * as RoutineReads from "../src/routines/read.ts";
import { scheduleOf } from "../src/routines/draft.ts";
import { Editor, type EditorTarget } from "../src/routines/Editor.tsx";
import { ROUTINES_HOME, RoutinesView, type RoutinesNav } from "../src/routines/RoutinesView.tsx";
import { act, create, setUpRailWorld, type Renderer } from "./rail-harness.ts";

// The calendar's read answers with what a test gives, an Error as a failed read; any other read
// stays loading. Every read's command is kept. With `keyed`, the bridge answers and the real hook
// decides when to read again.
const reads = vi.hoisted(() => ({
  calendar: undefined as unknown,
  /** History's page, and a routine's own runs. */
  runs: undefined as unknown,
  bot: undefined as unknown,
  sent: [] as BridgeCommand[],
  keyed: false,
}));
vi.mock("../src/routines/read.ts", async (actual) => {
  const real = await actual<typeof RoutineReads>();
  return {
    useKeyedRead: (key: string | null, read: () => Promise<unknown>) => {
      if (reads.keyed) return real.useKeyedRead(key, read);
      if (key === null) return [{ status: "loading" }, () => {}];
      const before = reads.sent.length;
      void read();
      const type = reads.sent[before]?.type;
      const listed = type === "readRoutineHistory" || type === "readRoutineRuns";
      const value = type === "readCalendarRuns" ? reads.calendar : listed ? reads.runs : undefined;
      if (value instanceof Error) return [{ status: "error", error: value.message }, () => {}];
      return [value === undefined ? { status: "loading" } : { status: "ready", value }, () => {}];
    },
  };
});
// The server renderer can't draw a portal: draw it in place.
vi.mock("react-dom", async (actual) => ({
  ...(await actual<object>()),
  createPortal: (children: unknown) => children,
}));
setUpRailWorld();

const HOUR = 3_600_000;
/** A time on a day of December 2026, here. */
const at = (day: number, hour: number, minute = 0) =>
  new Date(2026, 11, day, hour, minute).getTime();
// Thursday, Dec 17, 2026 at noon: the week shown is Mon Dec 14 to Sun Dec 20.
const NOW = at(17, 12);

const otto = { id: "otto", name: "Otto", role: "", status: "idle" } as unknown as Bot;
const figs: Routine = {
  id: "r1",
  botId: "otto",
  name: "Water the figs",
  enabled: true,
  schedule: { kind: "every", everyMs: 12 * HOUR, expr: null, tz: null, at: null, name: null },
  payload: "agentTurn",
  text: "Water the figs.",
  textCut: false,
  canRecreate: true,
  target: "isolated",
  delivery: "none",
  deliveryChannel: null,
  nextRunAt: at(17, 18),
  lastRunAt: at(17, 6),
  lastStatus: "ok",
  lastError: null,
  runningAt: null,
  deleteAfterRun: false,
  gated: false,
  updatedAt: null,
};
const run = (over: Partial<RoutineRun>): RoutineRun => ({
  jobId: "r1",
  runId: "run",
  runAt: at(16, 9),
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
// Due at 9:00, decided at 9:20 while the last run went on.
const SKIPPED = run({
  runId: "skipped",
  runAt: at(16, 9, 20),
  dueAt: at(16, 9),
  status: "skipped",
  skip: "busy",
  error: "Its last run has not finished.",
});
// Due at 11 PM, decided past midnight, with a reply only History quotes.
const LATE = run({
  runId: "late",
  runAt: at(17, 0, 30),
  dueAt: at(16, 23),
  turn: "done",
  summary: "All watered.",
});
const FAILED = run({
  runId: "failed",
  runAt: at(16, 3, 30),
  status: "error",
  error: "That bot is not ready.",
});
const EARLIER = run({ runId: "earlier", runAt: at(16, 0, 10), dueAt: at(15, 23), turn: "done" });
const SKIPPED_NAME =
  "Water the figs, Otto, Wed Dec 16 9:00 AM, Skipped: Its last run has not finished.";
const COMING_NAME = "Water the figs, Otto, Thu Dec 17 6:00 PM";

function stateOf(routines: Routine[], manager = true, bots: Bot[] = [otto]): ClawtrateState {
  return {
    ...initialState,
    connection: {
      ...initialState.connection,
      status: "connected",
      canOperate: true,
      canManage: manager,
      engine: true,
      scopes: manager ? ["owner"] : [],
      computer: "this Mac",
    },
    bots,
    routines: { ...initialState.routines, status: "loaded", schedulerOn: true, routines },
  };
}
const bridgeOf = (state: ClawtrateState) =>
  ({
    info: { kind: "desktop", version: "0.1.0" },
    getState: () => state,
    subscribe: () => () => {},
    send: () => new Promise(() => {}),
    invoke: (command: BridgeCommand) => {
      reads.sent.push(command);
      if (
        reads.keyed &&
        (command.type === "readCalendarRuns" || command.type === "readRoutineHistory")
      )
        return reads.calendar instanceof Error
          ? Promise.reject(reads.calendar)
          : Promise.resolve(reads.calendar);
      if (reads.keyed && command.type === "readBotRoutines") return Promise.resolve(reads.bot);
      return new Promise(() => {});
    },
  }) as unknown as ClawtrateBridge;
const calendarReads = () => reads.sent.filter((each) => each.type === "readCalendarRuns");
const WEEK: RoutinesNav = { ...ROUTINES_HOME, mode: "week" };
const page = (
  state: ClawtrateState,
  nav: RoutinesNav,
  onNav: (nav: RoutinesNav) => void,
  bridge = bridgeOf(state),
  shown = true,
) =>
  createElement(BridgeProvider, {
    bridge,
    children: createElement(RoutinesView, {
      state,
      owner: state.connection.gatewayId,
      nav,
      onNav,
      onClose: () => {},
      onOpenTask: () => {},
      narrow: false,
      phone: false,
      reading: { shown, kept: new Set<string>(), read: () => {} },
    }),
  });
/** The week's calendar as drawn, its words with plain spaces. */
const week = (calendar: unknown, routines = [figs], nav = WEEK, bots?: Bot[]) => {
  reads.calendar = calendar;
  return renderToStaticMarkup(page(stateOf(routines, true, bots), nav, () => {}))
    .replaceAll("&#x27;", "'")
    .replaceAll("\u202f", " ");
};

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  reads.sent = [];
  reads.runs = undefined;
  reads.keyed = false;
  reads.bot = undefined;
  return () => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  };
});

it("#7190: three runs and the rest of the day's schedule count as one routine", () => {
  const often = {
    ...figs,
    schedule: { ...figs.schedule, everyMs: HOUR / 2 },
    nextRunAt: at(17, 12, 30),
  };
  const runs = [0, 1, 2].map((n) =>
    run({ runId: `run-${n}`, runAt: at(17, 10, 30 * n), turn: "done" }),
  );
  const html = week({ runs, partial: false, ids: ["r1"] }, [often]);
  expect(html.match(/data-past="true"/gu)).toHaveLength(3);
  expect(html).toContain('aria-label="Every 30 minutes · Water the figs, Thu Dec 17"');
  expect(html).toContain('aria-label="Thursday, December 17, 2026, 1 routine"');
  expect(html).toContain('<strong>17</strong><small aria-hidden="true"><i></i></small>');
});

it("#7190: two routines with the same name count separately even when each runs twice", () => {
  const routines = [figs, { ...figs, id: "r2" }];
  const html = week({ runs: [], partial: false, ids: ["r1", "r2"] }, routines);
  expect(html).toContain('aria-label="Friday, December 18, 2026, 2 routines"');
});

describe("#6703: a computer off for three mornings", () => {
  // All three decided when it was back, Wednesday evening, with another routine's run after them.
  const missed = [16, 15, 14].map((day) =>
    run({
      ...{ runId: `missed-${day}`, runAt: at(16, 18), dueAt: at(day, 8, 15) },
      ...{ status: "skipped", skip: "missed" },
      error: "Its time was missed.",
    }),
  );
  const WORDS = "Didn't run: this Mac was asleep or Clawtrate was closed";

  it("#6703: Calendar has each morning on its own day, History has all three, and both say why", () => {
    const html = week({ runs: missed, partial: false, ids: ["r1"] });
    for (const day of ["Mon Dec 14", "Tue Dec 15", "Wed Dec 16"])
      expect(html).toContain(`aria-label="Water the figs, Otto, ${day} 8:15 AM, ${WORDS}"`);
    const later = run({ runId: "later", runAt: at(16, 19), dueAt: at(16, 19), turn: "done" });
    const named = [later, ...missed].map((each) => ({
      ...{ ...each, name: "Water the figs", botId: "otto" },
    }));
    reads.runs = { runs: named, nextOffset: null };
    const history = week(undefined, [figs], { ...ROUTINES_HOME, mode: "history" });
    const rows = [...history.matchAll(/data-testid="history-row" aria-label="([^"]*)"/gu)];
    expect(rows.map(([, label]) => label)).toEqual([
      "Water the figs, Otto, Yesterday 7:00 PM, Done",
      `Water the figs, Otto, Yesterday Due 8:15 AM, ${WORDS}`,
      `Water the figs, Otto, Due Dec 15 8:15 AM, ${WORDS}`,
      `Water the figs, Otto, Due Dec 14 8:15 AM, ${WORDS}`,
    ]);
  });

  it("#6703: the routine's own runs name each morning, and one opened says it didn't run", () => {
    reads.runs = { runs: missed, nextOffset: null };
    const list = week(undefined, [figs], { ...ROUTINES_HOME, routine: "r1" });
    for (const when of ["due yesterday 8:15 AM", "due Dec 15 8:15 AM", "due Dec 14 8:15 AM"])
      expect(list).toContain(`aria-label="${when}, ${WORDS}"`);
    const one = week(undefined, [figs], { ...ROUTINES_HOME, routine: "r1", run: missed[1]! });
    expect(one).toContain("Otto · Due Dec 15 8:15 AM");
    expect(one).toContain("<strong>Didn't run</strong>");
    expect(one).toContain(
      '<p data-testid="run-summary">This Mac was asleep or Clawtrate was closed.</p>',
    );
  });

  it("#6703: a missed run says asleep, or Clawtrate closed, and names the machine the bots live on", () => {
    const words = (over: Partial<RoutineRun>) => {
      const html = week({ runs: [run({ ...missed[0]!, ...over })], partial: false, ids: ["r1"] });
      return /<small>(Didn't run[^<]*)<\/small>/u.exec(html)?.[1];
    };
    expect(words({ missed: "asleep" })).toBe("Didn't run: this Mac was asleep");
    expect(words({ missed: "closed" })).toBe("Didn't run: Clawtrate was closed");
    expect(words({})).toBe("Didn't run: this Mac was asleep or Clawtrate was closed");
  });
});

describe("#7168: New routine on this day", () => {
  const today = async (now: Date) => {
    vi.setSystemTime(now);
    let tree!: Renderer;
    await act(() => void (tree = create(page(stateOf([figs]), WEEK, () => {}))));
    const name =
      "New routine on " + new Intl.DateTimeFormat("en-US", { dateStyle: "full" }).format(now);
    const add = () => tree.root.findAllByProps({ "aria-label": name })[0];
    const draft = () =>
      tree.root.findAll((node) => node.type === Editor)[0]?.props.target as
        | EditorTarget
        | undefined;
    return { tree, add, draft };
  };

  it.each([
    ["UTC", "2026-12-17", "23:15", "23:59"],
    ["Asia/Kathmandu", "2026-12-17", "13:40", "14:00"],
    ["America/New_York", "2026-03-08", "00:30", "09:00"],
    ["America/New_York", "2026-11-01", "00:30", "09:00"],
  ])("#7168: in %s on %s at %s the form suggests %s that day", async (zone, date, at, time) => {
    vi.stubEnv("TZ", zone);
    const { tree, add, draft } = await today(new Date(`${date}T${at}:00`));
    await act(() => (add()!.props.onClick as () => void)());
    expect(draft()).toMatchObject({ mode: "new", from: { when: "once", date, time } });
    await act(() => tree.unmount());
  });

  it("#7168: the last minute of a repeated final hour is still in the future", async () => {
    vi.stubEnv("TZ", "America/Santiago");
    const late = new Date("2026-04-04T23:15:00-04:00");
    const { tree, add, draft } = await today(late);
    await act(() => (add()!.props.onClick as () => void)());
    const target = draft();
    if (target?.mode !== "new" || !target.from) throw new Error("No new routine");
    expect(target.from).toMatchObject({ date: "2026-04-04", time: "23:59" });
    expect(Date.parse(scheduleOf(target.from).at!)).toBe(Date.parse("2026-04-04T23:59:00-04:00"));
    await act(() => tree.unmount());
  });

  it("#7168: today loses its plus at the last minute and a late press opens nothing", async () => {
    const { tree, add, draft } = await today(new Date(2026, 11, 17, 23, 58, 59));
    const press = add()!.props.onClick as () => void;
    await act(() => void vi.advanceTimersByTime(1_000));
    expect(!!add()).toBe(false);
    await act(() => press());
    expect(draft()).toBeUndefined();
    const [tomorrow] = tree.root.findAllByProps({
      "aria-label": "New routine on Friday, December 18, 2026",
    });
    await act(() => (tomorrow!.props.onClick as () => void)());
    expect(draft()).toMatchObject({ from: { date: "2026-12-18", time: "09:00" } });
    await act(() => tree.unmount());
  });
});

describe("#6385: Calendar's past runs", () => {
  it("#6513: after Undo a fast viewer sees the engine's next run but no past projections", () => {
    const restored = { ...figs, nextRunAt: at(16, 11, 57), skipAction: "skip" as const };
    const read = { runs: [], partial: false, ids: [figs.id] };
    const html = week(read, [restored]);
    expect(html).toContain("Water the figs, Otto, Wed Dec 16 11:57 AM");
    expect(html).not.toContain("Water the figs, Otto, Wed Dec 16 11:57 PM");
    expect(html).not.toContain("Water the figs, Otto, Thu Dec 17 11:57 AM");
    expect(html).toContain("Water the figs, Otto, Thu Dec 17 11:57 PM");
    const hourly = { ...restored, schedule: { ...figs.schedule, everyMs: HOUR } };
    expect(week(read, [hourly])).toContain("Wednesday, December 16, 2026, 1 routine");
    const skipped = week(read, [{ ...hourly, skipAt: hourly.nextRunAt }]);
    expect(skipped).toContain("Wednesday, December 16, 2026, 1 routine");
    expect(skipped).toContain('aria-label="Water the figs, Otto, Wed Dec 16 11:57 AM, Skipped"');
  });

  it("#6513: a skipped run stays on its day as Skipped, and only a day with nothing says so", () => {
    const weekly = { ...figs, schedule: { ...figs.schedule, everyMs: 7 * 24 * HOUR } };
    const read = { runs: [], partial: false, ids: [figs.id] };
    const skip = { ...weekly, skipAt: at(17, 18), nextRunAt: at(24, 18) };
    for (const skipAction of ["undo", "skip"] as const) {
      const html = week(read, [{ ...skip, skipAction }]);
      expect(html).toContain(`aria-label="${COMING_NAME}, Skipped"`);
      expect(html).toContain("<strong>Water the figs</strong><small>Skipped</small>");
      expect(html).toContain("Thursday, December 17, 2026, 1 routine");
      expect(html.match(/data-testid="occurrence"/gu)).toHaveLength(1);
      expect(html.match(/Nothing scheduled\./gu)).toHaveLength(6);
    }
  });

  it("#6513: a manager who presses a skipped run gets the routine's page, where Undo is", async () => {
    reads.calendar = { runs: [], partial: false, ids: [figs.id] };
    const skip = { ...figs, skipAt: at(17, 18), nextRunAt: at(18, 6), skipAction: "undo" as const };
    const onNav = vi.fn();
    let tree!: Renderer;
    await act(() => void (tree = create(page(stateOf([skip]), WEEK, onNav))));
    const skipped = tree.root.findAll(
      ({ type, props }) => type === "button" && String(props["aria-label"]).endsWith(", Skipped"),
    );
    expect(skipped).toHaveLength(1);
    await act(() => (skipped[0]!.props.onClick as () => void)());
    expect(onNav).toHaveBeenCalledWith({ ...WEEK, routine: figs.id, run: null });
    await act(() => tree.unmount());
  });

  it("#6705: Calendar names the manual attempt and keeps its scheduled neighbor at the same time", () => {
    const runs = [
      run({ turn: "done" }),
      { ...SKIPPED, manual: true, runAt: at(16, 9) },
      { ...FAILED, manual: true },
    ];
    const html = week({ runs, partial: false, ids: ["r1"] });
    expect(html).toContain('aria-label="Water the figs, Otto, Wed Dec 16 9:00 AM, Done"');
    const skipped = "Started by hand · Skipped: Its last run has not finished.";
    expect(html).toContain(`aria-label="Water the figs, Otto, Wed Dec 16 9:00 AM, ${skipped}"`);
    expect(html).toContain(`title="9:00 AM, ${skipped}"`);
    const byHand = '<span class="r-faint">Started by hand · </span>';
    expect(html).toContain(`>${byHand}Skipped: Its last run has not finished.</small>`);
    // Only how it went is red.
    expect(html).toContain(
      `<small data-tone="danger">${byHand}Failed: That bot is not ready.</small>`,
    );
  });

  it("#6385: a past run is at the time it was due and says how it went, as History says it", () => {
    const runs = [LATE, SKIPPED, FAILED, EARLIER];
    const html = week({ runs, partial: false, ids: ["r1"] });
    expect(html).toContain(`aria-label="${SKIPPED_NAME}"`);
    expect(html).toContain('title="9:00 AM, Skipped: Its last run has not finished."');
    expect(html).toContain(">Skipped: Its last run has not finished.</small>");
    expect(html).not.toMatch(/9:20 AM|>Ran<|, ran"/u);
    // One decided after midnight is on the day it was due; a reply is History's to quote.
    expect(html).toContain('aria-label="Water the figs, Otto, Wed Dec 16 11:00 PM, Done"');
    expect(html).toContain('aria-label="Water the figs, Otto, Tue Dec 15 11:00 PM, Done"');
    expect(html).not.toMatch(/12:30 AM|12:10 AM|All watered/u);
    expect(html).toContain(
      'aria-label="Water the figs, Otto, Wed Dec 16 3:30 AM, Failed: That bot is not ready."',
    );
    const order = ["Tue Dec 15 11:00 PM", "Wed Dec 16 3:30 AM", "Wed Dec 16 9:00 AM"]
      .concat(["Wed Dec 16 11:00 PM", "Thu Dec 17 6:00 PM"])
      .map((when) => html.indexOf(`Otto, ${when}`));
    expect(order.every((each) => each >= 0)).toBe(true);
    expect(order).toEqual(order.toSorted((a, b) => a - b));
  });

  it("#6385: a run already drawn has no placeholder at its time", () => {
    const due = at(17, 9);
    const schedule = { ...figs.schedule, kind: "at" as const, everyMs: null };
    const once: Routine = {
      ...figs,
      id: "r2",
      name: "Plan the week",
      schedule: { ...schedule, at: new Date(due).toISOString() },
      nextRunAt: due,
    };
    const away = { ...otto, missingFolder: "/Volumes/Work/bots/otto" } as Bot;
    const ran = run({
      jobId: "r2",
      runId: "away",
      runAt: due,
      dueAt: due,
      status: "skipped",
      error: "Its folder is missing.",
    });
    const html = week({ runs: [ran], partial: false, ids: ["r2"] }, [once], WEEK, [away]);
    expect(html.match(/aria-label="Plan the week, Otto, Thu Dec 17 9:00 AM[^"]*"/gu)).toEqual([
      'aria-label="Plan the week, Otto, Thu Dec 17 9:00 AM, Skipped: Its folder is missing."',
    ]);
    // Until it is recorded, it waits there.
    expect(week({ runs: [], partial: false, ids: ["r2"] }, [once], WEEK, [away])).toContain(
      "Plan the week, Otto, Thu Dec 17 9:00 AM, waits for Otto's folder",
    );
  });

  it("#6385: days say Nothing scheduled only after a whole read; else that runs aren't shown, or that the read failed", () => {
    const paused = { ...figs, enabled: false, nextRunAt: null };
    const shown = (calendar: unknown) => week(calendar, [paused]);
    const whole = shown({ runs: [], partial: false, ids: ["r1"] });
    expect(whole.match(/Nothing scheduled\./gu)).toHaveLength(7);
    expect(whole).not.toContain("calendar-partial");
    // Too many routines or runs to read, or a list that changed during the read.
    for (const calendar of [
      { runs: [], partial: true, ids: ["r1"] },
      { runs: [], partial: false, ids: ["r1", "r9"] },
      { runs: [], partial: false, ids: [] },
    ]) {
      const html = shown(calendar);
      expect(html).toContain("Some runs on these days aren't shown.");
      expect(html).not.toMatch(/Nothing scheduled|More ran then/u);
    }
    const failed = shown(new Error("The engine didn't answer in time."));
    expect(failed).toContain("Couldn't load the runs on these days.");
    expect(failed).toContain(">Try again</button>");
    expect(failed).not.toContain("Nothing scheduled.");
    const loading = shown(undefined);
    expect(loading).not.toMatch(/Nothing scheduled|Some runs/u);
  });

  it.each(["week", "history"] as const)(
    "#7498: a chat update leaves the loaded runs alone in %s",
    async (mode) => {
      reads.keyed = true;
      const nav = { ...WEEK, mode };
      const onNav = vi.fn();
      let visits = 0;
      const runs = Array.from({ length: 20 }, (_, i) => ({
        ...LATE,
        botId: otto.id,
        name: figs.name,
        runId: String(i),
        get runAt() {
          visits++;
          return at(16, 9, i);
        },
        dueAt: at(16, 9, i),
      }));
      reads.calendar = { runs, partial: false, ids: [figs.id], nextOffset: null };
      let state = stateOf([figs]);
      const listeners = new Set<(state: ClawtrateState) => void>();
      const bridge = {
        ...bridgeOf(state),
        getState: () => state,
        subscribe: (notify: (state: ClawtrateState) => void) => {
          listeners.add(notify);
          return () => {
            listeners.delete(notify);
          };
        },
      } as ClawtrateBridge;
      let tree!: Renderer;
      const update = () =>
        act(async () => {
          for (const notify of listeners) notify(state);
          tree.update(page(state, nav, onNav, bridge));
        });
      await act(async () => {
        tree = create(page(state, nav, onNav, bridge));
      });
      expect(visits).toBeGreaterThanOrEqual(runs.length);
      visits = 0;
      // The app gives the connection anew with it while bots run in the background or elsewhere.
      const connection = { ...state.connection };
      state = { ...state, connection, transcripts: { ...state.transcripts } };
      await update();
      expect(visits).toBe(0);

      state = { ...state, bots: [{ ...otto, name: "Pip" }] };
      await update();
      expect(visits).toBeGreaterThanOrEqual(runs.length);
      const latest = vi.fn();
      visits = 0;
      await act(async () => tree.update(page(state, nav, latest, bridge)));
      expect(visits).toBe(0);
      const [row] = tree.root.findAll(
        (node) =>
          node.type === "button" &&
          node.props["data-testid"] === (mode === "week" ? "occurrence" : "history-row") &&
          String(node.props["aria-label"]).includes("Pip") &&
          String(node.props["aria-label"]).includes("9:00"),
      );
      await act(async () => (row!.props.onClick as () => void)());
      expect(latest).toHaveBeenCalledWith({ ...nav, routine: figs.id, run: runs[0] });
      expect(onNav).not.toHaveBeenCalled();
    },
  );

  it("#6385: a run that ends, or waits for an answer, while Calendar is open says so", async () => {
    reads.keyed = true;
    const ran = { runId: "now", runAt: at(17, 11), dueAt: at(17, 11) };
    const running: Routine = { ...figs, lastRunAt: at(17, 11), lastTurn: "running" };
    let tree!: Renderer;
    const show = async (routine: Routine, over: Partial<RoutineRun>) => {
      reads.calendar = { runs: [run({ ...ran, ...over })], partial: false, ids: ["r1"] };
      const shown = page(stateOf([routine]), WEEK, () => {});
      await act(async () => void (tree ? tree.update(shown) : (tree = create(shown))));
      return tree.root
        .findAll((node) => node.type === "button" && node.props["data-testid"] === "occurrence")
        .map((node) => String(node.props["aria-label"]).replaceAll("\u202f", " "))
        .find((name) => name.includes("Dec 17 11:00 AM"));
    };
    const name = "Water the figs, Otto, Thu Dec 17 11:00 AM";
    expect(await show(running, { turn: "running" })).toBe(`${name}, Running`);
    const asked = { ...running, waitingSessionKey: "task-1" };
    expect(await show(asked, { turn: "running", waiting: true })).toBe(`${name}, Waiting for you`);
    expect(await show({ ...running, lastTurn: "done" }, { turn: "done" })).toBe(`${name}, Done`);
    await act(() => tree.unmount());
  });

  it("#6385: a run just after midnight is on its own day when the clocks skipped the midnight before", () => {
    vi.stubEnv("TZ", "America/Santiago");
    // Sunday, Sep 6, 2026 starts at 1:00 AM there.
    vi.setSystemTime(new Date(2026, 8, 6, 12));
    const due = new Date(2026, 8, 7, 0, 30).getTime();
    const schedule = { ...figs.schedule, kind: "at" as const, everyMs: null };
    const once: Routine = {
      ...figs,
      schedule: { ...schedule, at: new Date(due).toISOString() },
      nextRunAt: due,
    };
    const html = week({ runs: [], partial: false, ids: ["r1"] }, [once]);
    expect(html).not.toContain("Sun Sep 6 12:30 AM");
    expect(
      week({ runs: [], partial: false, ids: ["r1"] }, [once], { ...WEEK, mode: "3day" }),
    ).toContain('aria-label="Water the figs, Otto, Mon Sep 7 12:30 AM"');
  });

  it("#6385: one bot's calendar asks for that bot's runs", () => {
    const range = { from: at(14, 0), to: at(21, 0) };
    week(undefined, [figs], { ...WEEK, bot: "otto" });
    expect(calendarReads()).toEqual([{ type: "readCalendarRuns", ...range, botId: "otto" }]);
    reads.sent = [];
    week(undefined);
    expect(calendarReads()).toEqual([{ type: "readCalendarRuns", ...range }]);
  });

  it("#6385: a past run opens that run, a skip too, for a manager and a reader; never the editor", async () => {
    reads.calendar = { runs: [SKIPPED], partial: false, ids: ["r1"] };
    for (const manager of [true, false]) {
      const onNav = vi.fn();
      let tree!: Renderer;
      await act(() => void (tree = create(page(stateOf([figs], manager), WEEK, onNav))));
      const press = (name: string) =>
        act(() => {
          const [button] = tree.root.findAll(
            (node) =>
              node.type === "button" &&
              String(node.props["aria-label"]).replaceAll("\u202f", " ") === name,
          );
          (button!.props.onClick as () => void)();
        });
      await press(SKIPPED_NAME);
      expect(onNav).toHaveBeenCalledWith({ ...WEEK, routine: "r1", run: SKIPPED });
      expect(tree.root.findAll((node) => node.type === Editor)).toEqual([]);
      // A time to come opens its routine: a manager's editor, a reader's page.
      onNav.mockClear();
      await press(COMING_NAME);
      if (manager) expect(tree.root.findAll((node) => node.type === Editor)).toHaveLength(1);
      else expect(onNav).toHaveBeenCalledWith({ ...WEEK, routine: "r1", run: null });
      await act(() => tree.unmount());
    }
  });
});

const recorded = (...runs: RoutineRun[]) => ({ runs, partial: false, ids: [figs.id] });

function garden(routine: Routine, status: Task["status"]) {
  const state = stateOf([routine]);
  state.discovery = { ...state.discovery, status: "ready" };
  state.tasksByBot = { otto: [{ key: "garden", botId: "otto", status } as Task] };
  return state;
}

function openCalendar() {
  reads.keyed = true;
  let tree!: Renderer;
  return {
    async show(state: ClawtrateState, nav = WEEK, shown = true) {
      const view = page(state, nav, () => {}, undefined, shown);
      await act(async () => void (tree ? tree.update(view) : (tree = create(view))));
    },
    error: () => tree.root.findAllByProps({ "data-testid": "calendar-error" }).length > 0,
    rows: () =>
      tree.root
        .findAllByProps({ "data-testid": "occurrence" })
        .map((node) => String(node.props["aria-label"]).replaceAll("\u202f", " ")),
    async next() {
      const button = tree.root.findAllByProps({ "aria-label": "Next 7 days" })[0]!;
      await act(async () => (button.props.onClick as () => void)());
    },
  };
}

it.each([null, "otto"])(
  "#6386: Calendar follows a run behind a skip once per task change, then stops (bot %s)",
  async (bot) => {
    const calendar = openCalendar();
    const earlier = run({ sessionKey: "garden", turn: "running", runAt: at(16, 8) });
    const show = async (status: Task["status"], result: RoutineRun) => {
      const state = garden({ ...figs, lastStatus: "skipped", lastRunAt: SKIPPED.runAt }, status);
      reads.calendar = recorded(SKIPPED, result);
      await calendar.show(state, { ...WEEK, bot });
    };
    const name = "Water the figs, Otto, Wed Dec 16 8:00 AM";
    await show("queued", { ...earlier, waitsOn: "work" });
    await show("running", earlier);
    expect(calendar.rows()).toContain(`${name}, Running`);
    await act(() => void vi.advanceTimersByTime(90_000));
    await show("running", earlier);
    expect(calendarReads()).toHaveLength(2);
    const waiting = { ...earlier, waiting: true as const };
    await show("waiting", waiting);
    await show("waiting", waiting);
    expect(calendar.rows()).toContain(`${name}, Waiting for you`);
    expect(calendarReads()).toHaveLength(3);
    const done = { ...earlier, turn: "done" as const };
    await show("done", done);
    expect(calendar.rows()).toContain(`${name}, Done`);
    await show("running", done);
    expect(calendarReads()).toHaveLength(4);
  },
);

it("#6386: a start reads once and keeps the rows only on the same days", async () => {
  const calendar = openCalendar();
  reads.calendar = recorded(SKIPPED);
  const starting = stateOf([{ ...figs, runningAt: NOW }]);
  await calendar.show(stateOf([figs]));
  const next = Promise.withResolvers<unknown>();
  reads.calendar = next.promise;
  await calendar.show(starting);
  expect(calendarReads()).toHaveLength(2);
  expect(calendar.rows()).toContain(SKIPPED_NAME);
  reads.calendar = recorded();
  await calendar.next();
  expect(calendar.rows()).not.toContain(SKIPPED_NAME);
  await act(async () => next.resolve(recorded(SKIPPED)));
  expect(calendar.rows()).not.toContain(SKIPPED_NAME);
  expect(calendarReads()).toHaveLength(3);
});

it("#6386: Calendar drops the previous computer's rows even with the same bot, routine and address", async () => {
  const calendar = openCalendar();
  const state = stateOf([figs]);
  reads.calendar = recorded(SKIPPED);
  await calendar.show(state);
  reads.calendar = new Promise(() => {});
  const one = { ...WEEK, bot: "otto" };
  await calendar.show(state, one);
  expect(calendar.rows()).not.toContain(SKIPPED_NAME);
  reads.calendar = recorded(SKIPPED);
  await calendar.show(state);
  expect(calendar.rows()).toContain(SKIPPED_NAME);
  reads.calendar = new Promise(() => {});
  await calendar.show({ ...state, connection: { ...state.connection, gatewayId: "other" } });
  expect(calendar.rows()).not.toContain(SKIPPED_NAME);
  expect(calendarReads()).toHaveLength(4);
});

it("#6703: after a switch to another computer, Calendar says of that one why nothing ran", async () => {
  const calendar = openCalendar();
  const why = [{ missed: "asleep" }, { missed: "closed" }, {}] as const;
  const runs = why.map((each, index) =>
    run({
      ...{ ...each, runId: `missed-${index}`, status: "skipped", skip: "missed" },
      ...{ runAt: at(16, 18), dueAt: at(14 + index, 8, 15) },
    }),
  );
  const said = () => calendar.rows().flatMap((row) => row.split(", Didn't run: ")[1] ?? []);
  const state = stateOf([figs]);
  reads.calendar = recorded(...runs);
  await calendar.show(state);
  expect(said()).toEqual([
    "this Mac was asleep",
    "Clawtrate was closed",
    "this Mac was asleep or Clawtrate was closed",
  ]);
  const next = Promise.withResolvers<unknown>();
  reads.calendar = next.promise;
  const there = { gatewayId: "other", computer: "Studio", scopes: [], canManage: false };
  await calendar.show({ ...state, connection: { ...state.connection, ...there } });
  // Nothing of the first computer is said of the second.
  expect(said()).toEqual([]);
  await act(async () => next.resolve(recorded(...runs)));
  expect(said()).toEqual([
    "Studio was asleep",
    "Clawtrate wasn't running on Studio",
    "Studio was away",
  ]);
});

it.each(["hidden", "disconnected"])(
  "#6386: Calendar stops reading while %s and catches up on return",
  async (away) => {
    const calendar = openCalendar();
    reads.calendar = recorded();
    await calendar.show(stateOf([figs]));
    const running = stateOf([{ ...figs, lastTurn: "running" }]);
    if (away === "hidden") await calendar.show(running, WEEK, false);
    else
      await calendar.show({
        ...running,
        connection: { ...running.connection, status: "reconnecting" },
      });
    expect(calendarReads()).toHaveLength(1);
    reads.calendar = recorded(LATE);
    await calendar.show(running);
    expect(calendarReads()).toHaveLength(2);
    expect(calendar.rows().some((row) => row.endsWith(", Done"))).toBe(true);
  },
);

it("#6386: refreshing one bot beyond the list limit keeps its Calendar and reads only changed runs", async () => {
  const calendar = openCalendar();
  const one = { ...WEEK, bot: "otto" };
  const show = (revision: number) => {
    const state = stateOf([]);
    return calendar.show({ ...state, routines: { ...state.routines, omitted: 1, revision } }, one);
  };
  reads.bot = { routines: [figs], omitted: 0 };
  reads.calendar = recorded(SKIPPED);
  await show(1);
  expect(calendar.rows()).toContain(SKIPPED_NAME);
  const later = Promise.withResolvers<unknown>();
  reads.bot = later.promise;
  await show(2);
  expect(calendar.rows()).toContain(SKIPPED_NAME);
  await act(async () => later.resolve({ routines: [figs], omitted: 0 }));
  expect(calendarReads()).toHaveLength(1);
  reads.bot = { routines: [{ ...figs, lastTurn: "running" }], omitted: 0 };
  reads.calendar = recorded(SKIPPED, run({ turn: "running" }));
  await show(3);
  expect(calendarReads().map((read) => read.botId)).toEqual(["otto", "otto"]);
  expect(calendar.rows().some((row) => row.endsWith(", Running"))).toBe(true);
});

it.each(["latest", "before a skip"])(
  "#6386: the task and the routine reporting the same wait cause one read without clearing the row (%s)",
  async (when) => {
    const calendar = openCalendar();
    const running = run({ sessionKey: "garden", turn: "running" });
    const routine: Routine = {
      ...figs,
      lastTurn: "running",
      lastRunAt: when === "latest" ? running.runAt : SKIPPED.runAt,
      lastStatus: when === "latest" ? "ok" : "skipped",
    };
    reads.calendar = recorded(running);
    await calendar.show(garden(routine, "running"));
    const later = Promise.withResolvers<unknown>();
    reads.calendar = later.promise;
    await calendar.show(garden(routine, "waiting"));
    await calendar.show(garden({ ...routine, waitingSessionKey: "garden" }, "waiting"));
    expect(calendarReads()).toHaveLength(2);
    expect(calendar.rows().some((row) => row.endsWith(", Running"))).toBe(true);
    await act(async () => later.resolve(recorded({ ...running, waiting: true })));
    expect(calendar.rows().some((row) => row.endsWith(", Waiting for you"))).toBe(true);
    expect(calendarReads()).toHaveLength(2);
  },
);

describe("one bot beyond the routine list's limit", () => {
  const running = run({ sessionKey: "garden", turn: "running" });
  const done = { ...running, turn: "done" as const };
  const routine: Routine = {
    ...figs,
    lastRunAt: running.runAt,
    lastTurn: "running",
    runsToCome: 1,
  };
  const one = { ...WEEK, bot: "otto" };
  const name = "Water the figs, Otto, Wed Dec 16 9:00 AM";
  const state = (status: Task["status"], revision = 1) => {
    const state = garden(routine, status);
    state.routines = { ...state.routines, routines: [], omitted: 1, revision };
    return state;
  };
  beforeEach(() => {
    reads.bot = { routines: [routine], omitted: 0 };
    reads.calendar = recorded(running);
  });

  it("#6386: a first read that still says Running after the task ended catches up once", async () => {
    const calendar = openCalendar();
    const first = Promise.withResolvers<unknown>();
    reads.calendar = first.promise;
    await calendar.show(state("running"), one);
    await calendar.show(state("done"), one);
    reads.calendar = recorded(done);
    await act(async () => first.resolve(recorded(running)));
    expect(calendar.rows()).toContain(`${name}, Done`);
    expect(calendarReads()).toHaveLength(2);
  });

  it("#6386: a failed refresh keeps the row and follows the task to its end", async () => {
    const calendar = openCalendar();
    await calendar.show(state("running"), one);
    reads.calendar = new Error("The engine didn't answer.");
    await calendar.show(state("waiting"), one);
    expect(calendar.error()).toBe(true);
    expect(calendar.rows()).toContain(`${name}, Running`);
    await act(() => void vi.advanceTimersByTime(60_000));
    expect(calendarReads()).toHaveLength(2);
    reads.calendar = recorded(done);
    await calendar.show(state("done"), one);
    expect(calendar.rows()).toContain(`${name}, Done`);
    expect(calendar.error()).toBe(false);
    expect(calendarReads()).toHaveLength(3);
  });

  it.each(["before", "after"])(
    "#6386: a bot's list catching up %s the Calendar answer reads the end only once",
    async (when) => {
      const calendar = openCalendar();
      await calendar.show(state("running"), one);
      const result = Promise.withResolvers<unknown>();
      reads.calendar = result.promise;
      await calendar.show(state("done"), one);
      if (when === "after") await act(async () => result.resolve(recorded(done)));
      reads.bot = { routines: [{ ...figs, lastRunAt: done.runAt, lastTurn: "done" }], omitted: 0 };
      await calendar.show(state("done", 2), one);
      if (when === "before") await act(async () => result.resolve(recorded(done)));
      expect(calendar.rows()).toContain(`${name}, Done`);
      expect(calendarReads()).toHaveLength(2);
    },
  );
});

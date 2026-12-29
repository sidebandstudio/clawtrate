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
      const value = reads.sent[before]?.type === "readCalendarRuns" ? reads.calendar : undefined;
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
      return reads.keyed && command.type === "readCalendarRuns"
        ? Promise.resolve(reads.calendar)
        : new Promise(() => {});
    },
  }) as unknown as ClawtrateBridge;
const WEEK: RoutinesNav = { ...ROUTINES_HOME, mode: "week" };
const page = (state: ClawtrateState, nav: RoutinesNav, onNav: (nav: RoutinesNav) => void) =>
  createElement(BridgeProvider, {
    bridge: bridgeOf(state),
    children: createElement(RoutinesView, {
      state,
      owner: state.connection.gatewayId,
      nav,
      onNav,
      onClose: () => {},
      onOpenTask: () => {},
      narrow: false,
      phone: false,
      reading: { shown: true, kept: new Set<string>(), read: () => {} },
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
  reads.keyed = false;
  return () => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  };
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
    const calendar = () => reads.sent.filter((each) => each.type === "readCalendarRuns");
    const range = { from: at(14, 0), to: at(21, 0) };
    week(undefined, [figs], { ...WEEK, bot: "otto" });
    expect(calendar()).toEqual([{ type: "readCalendarRuns", ...range, botId: "otto" }]);
    reads.sent = [];
    week(undefined);
    expect(calendar()).toEqual([{ type: "readCalendarRuns", ...range }]);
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

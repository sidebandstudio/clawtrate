import { fieldsOf, type BridgeCommand, type Routine } from "@clawtrate/core";
import { createElement } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { draftOf, nextRunLine, nextRuns, problems } from "../src/routines/draft.ts";
import { Editor } from "../src/routines/Editor.tsx";
import { ROUTINES_HOME, RoutinesView } from "../src/routines/RoutinesView.tsx";
import { hasOccurrence, occurrences } from "../src/routines/schedule.ts";
import { act, create, setUpRailWorld, textOf, type Renderer } from "./rail-harness.ts";
import { at, bridgeOf, daily, livesInNewYork, stateOf } from "./schedule-harness.ts";

setUpRailWorld();
livesInNewYork();
const noon = at("2027-03-13T17:00Z");
const sunday = at("2027-03-14T07:30Z");
const monday = at("2027-03-15T06:30Z");
const tuesday = at("2027-03-16T06:30Z");
const timed = (expr: string, nextRunAt: number, tz = "America/New_York") =>
  daily({ schedule: { ...daily().schedule, expr, tz }, nextRunAt });
const spring = timed("30 2 * * *", sunday);
const plain = (words: string) => words.replaceAll("\u202f", " ");

beforeEach(() => {
  vi.useFakeTimers({ now: noon });
  return () => void vi.useRealTimers();
});

async function page(routine: Routine, mode: "list" | "3day") {
  const state = stateOf([routine]);
  const sent: BridgeCommand["type"][] = [];
  const bridge = bridgeOf(state, ({ type }) => {
    sent.push(type);
    if (type === "readCalendarRuns") return { runs: [], partial: false, ids: [routine.id] };
    return new Promise(() => {});
  });
  const children = createElement(RoutinesView, {
    state,
    owner: state.connection.gatewayId,
    nav: { ...ROUTINES_HOME, mode },
    onNav: () => {},
    onClose: () => {},
    onOpenTask: () => {},
    narrow: false,
    phone: false,
    reading: { shown: true, kept: new Set<string>(), read: () => {} },
  });
  let tree!: Renderer;
  await act(async () => {
    tree = create(createElement(BridgeProvider, { bridge, children }));
  });
  const entries = tree.root.findAllByProps(
    mode === "list" ? { className: "r-row-main" } : { "data-testid": "occurrence" },
  );
  return {
    times: entries
      .flatMap((row) => row.findAll((node) => node.type === "time"))
      .map((node) => node.props.dateTime),
    async preview() {
      await act(async () => (entries[0]!.props.onClick as () => void)());
      expect(sent.filter((type) => !type.startsWith("read"))).toEqual([]);
      return plain(textOf(tree.root.findAllByProps({ "data-testid": "preview" })[0]!));
    },
  };
}

it("#6503: Schedule and Calendar open the same Sunday preview without starting work", async () => {
  for (const mode of ["list", "3day"] as const) {
    const shown = await page(spring, mode);
    expect(await shown.preview()).toContain("Next run · Sun Mar 14 at 3:30 AM");
  }
});

it("#6503: Calendar shows the shifted Sunday even with Saturday saved as next", async () => {
  vi.setSystemTime(at("2027-03-12T17:00Z"));
  const first = at("2027-03-13T07:30Z");
  const saved = { ...spring, nextRunAt: first };
  const calendar = await page(saved, "3day");
  expect(calendar.times).toContain(new Date(sunday).toISOString());
  expect(occurrences(saved, first, tuesday, true)).toEqual([first, sunday, monday]);
  expect(occurrences(saved, first, tuesday)).toEqual([first, monday]);
  // The view may start inside the hour to which the missing time moved.
  const afterJump = at("2027-03-14T07:05Z");
  expect(occurrences(saved, afterJump, monday, true)).toEqual([sunday]);
  expect(hasOccurrence(saved, afterJump, sunday, true)).toBe(false);
  expect(hasOccurrence(saved, sunday, sunday + 1, true)).toBe(true);
  const band = timed("5,15,25,35,45 2 * * *", at("2027-03-13T07:05Z"));
  const nextBand = at("2027-03-15T06:05Z");
  expect(occurrences(band, afterJump, nextBand + 1, true)).toEqual([afterJump, nextBand]);
  expect(hasOccurrence(band, afterJump, nextBand, true)).toBe(true);
  expect(hasOccurrence(band, afterJump + 1, nextBand, true)).toBe(false);
});

it("#6503: previewing a new routine uses the connected scheduler without saving", async () => {
  for (const engine of [true, false]) {
    const state = stateOf([]);
    if (!engine) delete state.connection.engine;
    const sent = vi.fn();
    const bridge = bridgeOf(state, sent);
    const from = draftOf(spring, noon);
    const children = createElement(Editor, {
      state,
      target: { mode: "new", botId: spring.botId, from },
      onClose: () => {},
      onSaved: () => {},
    });
    let tree!: Renderer;
    await act(async () => {
      tree = create(createElement(BridgeProvider, { bridge, children }));
    });
    const preview = tree.root.findAllByProps({ "data-testid": "preview" })[0]!;
    expect(plain(textOf(preview))).toContain(
      engine ? "Sun Mar 14 at 3:30 AM" : "Mon Mar 15 at 2:30 AM",
    );
    expect(sent).not.toHaveBeenCalled();
  }
});

it("#6503: new engine schedules shift the missing hour and gateways skip it", () => {
  const draft = draftOf(spring, noon);
  expect(nextRuns(draft, noon, true)).toEqual([sunday, monday, tuesday]);
  expect(nextRuns(draft, noon)[0]).toBe(monday);
  const ordinary = { ...draft, time: "03:45" };
  for (const engine of [true, false])
    expect(nextRuns(ordinary, noon, engine)[0]).toBe(at("2027-03-14T07:45Z"));
  const island = timed("15 2 * * *", at("2027-10-02T15:45Z"), "Australia/Lord_Howe");
  const before = at("2027-10-02T12:00Z");
  expect(nextRuns(draftOf(island, before), before, true)[0]).toBe(island.nextRunAt);
  const london = timed("30 1 * * *", at("2027-03-28T01:30Z"), "Europe/London");
  const now = at("2027-03-27T12:00Z");
  expect(plain(nextRunLine(draftOf(london, now), now, "this Mac", true).text)).toBe(
    "Next run · Sun Mar 28 at 2:30 AM (Sat 9:30 PM your time)",
  );
});

it("#6503: only an unchanged active schedule keeps the engine's exact next instant", async () => {
  const now = at("2027-03-14T07:05Z");
  vi.setSystemTime(now);
  const exact = sunday + 90_000;
  const saved = { ...spring, nextRunAt: exact };
  const schedule = await page(saved, "list");
  expect(await schedule.preview()).toContain("Sun Mar 14 at 3:31 AM");
  expect(occurrences(saved, now, tuesday, true)).toEqual([exact, monday]);
  const draft = { ...draftOf(saved, now), name: "Renamed" };
  const edit = { original: fieldsOf(saved), current: saved };
  expect(nextRuns(draft, now, true, edit)).toEqual([exact, monday, tuesday]);
  expect(nextRuns({ ...draft, time: "03:45" }, now, true, edit)[0]).toBe(at("2027-03-14T07:45Z"));
  const changed = { ...draft, tz: "America/Phoenix" };
  expect(nextRuns(changed, now, true, edit)[0]).toBe(at("2027-03-14T09:30Z"));
  // A fresh search at 3:05 still finds Sunday's shifted 3:30. Only the saved
  // schedule above keeps the more precise 3:31:30 the engine gave us.
  for (const current of [
    { ...saved, nextRunAt: null },
    { ...saved, nextRunAt: now - 1 },
    { ...saved, enabled: false },
    { ...saved, gated: true },
    { ...saved, schedule: daily().schedule },
  ])
    expect(nextRuns(draft, now, true, { ...edit, current })[0]).toBe(sunday);
});

const opened = at("2027-03-13T15:24:55Z");
const halfHour = daily({
  schedule: {
    ...daily().schedule,
    kind: "every",
    everyMs: 1_800_000,
    expr: null,
    tz: null,
    anchorMs: at("2027-03-13T15:00Z"),
  },
  nextRunAt: at("2027-03-13T15:30Z"),
});

it("#7212: Edit and a rename keep the next half hour the engine scheduled", async () => {
  vi.setSystemTime(opened);
  const shown = await page(halfHour, "list");
  expect(await shown.preview()).toContain("10:30 AM");
  const draft = { ...draftOf(halfHour, opened), name: "Renamed" };
  const edit = { original: fieldsOf(halfHour), current: halfHour };
  expect(nextRuns(draft, opened, true, edit)).toEqual([
    at("2027-03-13T15:30Z"),
    at("2027-03-13T16:00Z"),
    at("2027-03-13T16:30Z"),
  ]);
  expect(nextRuns(draft, at("2027-03-13T15:31Z"), true, edit)[0]).toBe(at("2027-03-13T16:00Z"));
  expect(nextRuns({ ...draft, count: "15" }, opened, true, edit)[0]).toBe(opened + 900_000);
  const moved = { ...halfHour, nextRunAt: at("2027-03-13T16:00Z") };
  expect(nextRuns(draft, opened, true, { ...edit, current: moved })[0]).toBe(moved.nextRunAt);
});

it("#7212: a new interval counts from the current minute while the form stays open", async () => {
  vi.setSystemTime(opened);
  const state = stateOf([]);
  const sent = vi.fn();
  const bridge = bridgeOf(state, sent);
  const from = { ...draftOf(halfHour, opened), from: null };
  const children = createElement(Editor, {
    state,
    target: { mode: "new", botId: halfHour.botId, from },
    onClose: () => {},
    onSaved: () => {},
  });
  let tree!: Renderer;
  await act(async () => {
    tree = create(createElement(BridgeProvider, { bridge, children }));
  });
  const preview = () => plain(textOf(tree.root.findAllByProps({ "data-testid": "preview" })[0]!));
  expect(preview()).toContain("10:54 AM");
  await act(async () => void vi.advanceTimersByTime(5_000));
  expect(preview()).toContain("10:55 AM");
  await act(async () => void vi.advanceTimersByTime(120_000));
  expect(preview()).toContain("10:57 AM");
  expect(sent).not.toHaveBeenCalled();
  await act(async () => tree.unmount());
});

it("#9444: a daily routine's form left open past its time names the next run still to come", async () => {
  vi.setSystemTime(at("2027-03-10T12:50Z"));
  const state = stateOf([]);
  const from = draftOf(timed("0 8 * * *", at("2027-03-10T13:00Z")), Date.now());
  const children = createElement(Editor, {
    state,
    target: { mode: "new", botId: spring.botId, from },
    onClose: () => {},
    onSaved: () => {},
  });
  let tree!: Renderer;
  await act(async () => {
    tree = create(createElement(BridgeProvider, { bridge: bridgeOf(state, () => {}), children }));
  });
  const preview = () => plain(textOf(tree.root.findAllByProps({ "data-testid": "preview" })[0]!));
  expect(preview()).toContain("Next run · Wed Mar 10 at 8:00 AM");
  await act(async () => void vi.advanceTimersByTime(75 * 60_000));
  expect(preview()).toContain("Next run · Thu Mar 11 at 8:00 AM");
  await act(async () => tree.unmount());
});

it("#6503: autumn runs once at the first 1:30 and advances past the second hour", () => {
  const first = at("2027-11-06T05:30Z");
  const saved = timed("30 1 * * *", first);
  const draft = draftOf(saved, first);
  const fallSunday = at("2027-11-07T05:30Z");
  const fallMonday = at("2027-11-08T06:30Z");
  expect(occurrences(saved, first, fallMonday + 1, true)).toEqual([first, fallSunday, fallMonday]);
  expect(nextRuns(draft, first, true).slice(0, 2)).toEqual([fallSunday, fallMonday]);
  const repeated = at("2027-11-07T06:10Z");
  const written = { ...draft, cron: "30 1 * * *" };
  expect(nextRuns(written, repeated, true)[0]).toBe(fallMonday);
  expect(problems(written, repeated, true)).toEqual({});
});

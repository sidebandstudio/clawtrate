// A routine in another time zone: what already ran is said in the person's own time, and what is due,
// or was missed, in the routine's with the zone named.
import type { Routine } from "@clawtrate/core";
import { createElement } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { dueClock } from "../src/brief/Repeat.tsx";
import { ROUTINES_HOME, RoutinesView } from "../src/routines/RoutinesView.tsx";
import { rowLabel } from "../src/routines/Schedule.tsx";
import { missedRunWords } from "../src/routines/schedule.ts";
import { deleteLastRunLine } from "../src/routines/words.ts";
import { act, create, setUpRailWorld, textOf, type Renderer } from "./rail-harness.ts";
import { at, bridgeOf, daily, inLondon, list, NOW, stateOf } from "./schedule-harness.ts";

setUpRailWorld();
const plain = (words: string) => words.replaceAll("\u202f", " ");
const livesIn = (zone: string) => vi.stubEnv("TZ", zone);
beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  livesIn("America/New_York");
  return () => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  };
});

async function page(routine: Routine) {
  const state = stateOf([routine]);
  const bridge = bridgeOf(state, ({ type }) =>
    type === "readRoutineRuns" ? { runs: [], nextOffset: null } : new Promise(() => {}),
  );
  const children = createElement(RoutinesView, {
    ...{ state, owner: state.connection.gatewayId, onNav: () => {}, onClose: () => {} },
    ...{ nav: { ...ROUTINES_HOME, routine: routine.id }, onOpenTask: () => {} },
    ...{ narrow: false, phone: false },
    reading: { shown: true, kept: new Set<string>(), read: () => {} },
  });
  let tree!: Renderer;
  await act(async () => {
    tree = create(createElement(BridgeProvider, { bridge, children }));
  });
  const said = (testId: string) =>
    tree.root.findAllByProps({ "data-testid": testId }).map((node) => plain(textOf(node)));
  const words = { state: said("routine-state"), none: said("no-runs") };
  await act(async () => tree.unmount());
  return words;
}

it("#7394: the page names London where the first run is due, and nothing in your own zone", async () => {
  expect((await page(inLondon({ nextRunAt: at("2026-11-17T08:15:00Z") }))).none).toEqual([
    "No runs yet. The first is due tomorrow 8:15 AM London time.",
  ]);
  expect((await page(daily())).none).toEqual(["No runs yet. The first is due tomorrow 8:15 AM."]);
});

it("#7394: a run going on has been running since your own time, on the page and in the list", async () => {
  // 8:30 AM in New York is 1:30 PM in London.
  const running = inLondon({
    nextRunAt: at("2026-11-17T08:15:00Z"),
    runningAt: at("2026-11-16T13:30:00Z"),
  });
  expect((await page(running)).state[0]).toContain("Running since today 8:30 AM");
  expect(plain(list([running]).text)).toContain("Running since 8:30 AM");
});

it("#7394: the last run is on your own day and time, before a delete and for a screen reader", () => {
  // Monday 1:15 AM in New York, Monday 3:15 PM in Tokyo; then Sunday evening, already Monday there.
  const tokyo = (lastRunAt: string) =>
    daily({
      schedule: { ...daily().schedule, tz: "Asia/Tokyo" },
      ...{ lastRunAt: at(lastRunAt), lastStatus: "error" as const },
    });
  expect(plain(deleteLastRunLine(tokyo("2026-11-16T06:15:00Z"), NOW))).toBe(
    "Its last run was today at 1:15 AM.",
  );
  const sunday = tokyo("2026-11-15T23:15:00Z");
  expect(plain(deleteLastRunLine(sunday, NOW))).toBe("Its last run was yesterday at 6:15 PM.");
  expect(rowLabel(sunday, "Otto", NOW)).toContain("last yesterday, failed");
});

it("#7394: a missed routine and a missed brief name the zone of the time they were due", () => {
  const missed = (timeZone: string, wallAt: number) =>
    plain(
      missedRunWords(
        {
          ...{ kind: "routine-missed", routineId: "r1", name: "Daily report", timeZone, wallAt },
          dueAt: at("2026-11-16T03:00:00Z"),
        },
        NOW,
        "Studio was away",
      )!,
    );
  // 3:00 AM UTC is 8:30 AM in Kolkata and the evening before in New York.
  const kolkata = at("2026-11-16T08:30:00Z");
  expect(missed("Asia/Kolkata", kolkata)).toBe(
    "“Daily report” didn't run today: Studio was away at 8:30 AM Kolkata time.",
  );
  const newYork = at("2026-11-15T22:00:00Z");
  expect(missed("America/New_York", newYork)).toBe(
    "“Daily report” didn't run yesterday: Studio was away at 10:00 PM.",
  );
  // A zone this computer doesn't know can't be compared, so it isn't named.
  expect(missed("Unknown/Zone", newYork)).toMatch(/ at 10:00 PM\.$/u);
  expect(plain(dueClock(at("2026-11-16T07:30:00Z"), "Europe/London"))).toBe("7:30 AM London time");
  expect(plain(dueClock(at("2026-11-16T12:30:00Z"), "America/New_York"))).toBe("7:30 AM");
});

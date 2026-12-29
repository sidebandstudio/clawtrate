// Two runs of one routine wait in its chat: one started by hand, and the planned one behind it. When
// the older one begins, a screen that is open says so, though the routine's last run still waits.
import type { BridgeCommand, ClawtrateBridge, ClawtrateState, RoutineRun } from "@clawtrate/core";
import { createElement, useState } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { ROUTINES_HOME, RoutinesView, type RoutinesNav } from "../src/routines/RoutinesView.tsx";
import { act, create, setUpRailWorld, textOf, type Renderer } from "./rail-harness.ts";
import { bridgeOf, daily, livesInNewYork, NOW, stateOf } from "./schedule-harness.ts";

setUpRailWorld();
livesInNewYork();
beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  return () => void vi.useRealTimers();
});

const DUE = NOW - 30 * 60_000;
const waits = { waitsOn: "work", waitsIn: "Shelf counts" } as const;
const routine = (runsToCome: number) =>
  daily({
    ...{ lastRunAt: DUE, lastStatus: "ok", lastTurn: "running", target: "other" },
    ...{ ...waits, waitsDue: DUE, waitsTurn: "t2", runsToCome },
  });
const run = (runId: string, over: Partial<RoutineRun>): RoutineRun => ({
  ...{ jobId: "r1", runId, runAt: DUE, status: "ok", turn: "running" },
  ...{ completion: null, error: null, summary: null, durationMs: null, model: null },
  ...{ provider: null, inputTokens: null, outputTokens: null, totalTokens: null },
  ...{ sessionKey: "shelves", manual: false },
  ...over,
});
const planned = run("planned", { ...waits, dueAt: DUE, waitsDue: DUE });
const byHand = (over: Partial<RoutineRun>) =>
  run("by-hand", { manual: true, runAt: DUE - 60_000, ...over });

it.each<[string, Partial<RoutinesNav>, string, string]>([
  ["History", { mode: "history" }, "history-row", "Running"],
  ["the Calendar", { mode: "day" }, "occurrence", "Running"],
  ["the routine's own runs", { routine: "r1" }, "run-row", "Running"],
])("#6700: %s shows the older run running once it begins", async (_, nav, rows, running) => {
  let state = stateOf([routine(4)]);
  let runs = [planned, byHand(waits)];
  const listeners = new Set<() => void>();
  const bridge = {
    ...bridgeOf(state, ({ type }: BridgeCommand) => {
      if (type === "readRoutineHistory")
        return {
          runs: runs.map((each) => ({ ...each, name: "Daily report", botId: "otto" })),
          nextOffset: null,
        };
      if (type === "readRoutineRuns") return { runs, nextOffset: null };
      if (type === "readCalendarRuns") return { runs, partial: false, ids: ["r1"] };
      return new Promise(() => {});
    }),
    getState: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  } as unknown as ClawtrateBridge;
  let show!: (state: ClawtrateState) => void;
  function View() {
    const [now, setNow] = useState(state);
    const [at, onNav] = useState<RoutinesNav>({ ...ROUTINES_HOME, ...nav });
    show = setNow;
    return createElement(RoutinesView, {
      ...{ state: now, owner: now.connection.gatewayId, nav: at, onNav },
      ...{ onClose: () => {}, onOpenTask: () => {}, narrow: false, phone: false },
      reading: { shown: true, kept: new Set<string>(), read: () => {} },
    });
  }
  let tree!: Renderer;
  await act(async () => {
    tree = create(createElement(BridgeProvider, { bridge, children: createElement(View) }));
  });
  const said = () =>
    tree.root
      .findAllByProps({ "data-testid": rows })
      .filter(({ type }) => typeof type === "string")
      .map((row) => `${String(row.props["aria-label"])} ${textOf(row)}`);
  const waiting = /waiting for earlier work/iu;
  expect(said().filter((words) => waiting.test(words))).toHaveLength(2);

  // Only the number says it: the last run waits as before.
  runs = [planned, byHand({})];
  state = stateOf([routine(3)]);
  await act(async () => {
    show(state);
    for (const listener of listeners) listener();
  });
  const now = said();
  expect(now.filter((words) => waiting.test(words))).toHaveLength(1);
  expect(now.filter((words) => words.includes(running))).toHaveLength(1);
  expect(now.find((words) => words.includes(running))).toContain("Started by hand");
});

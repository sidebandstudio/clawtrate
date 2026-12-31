import type { BridgeCommand, RoutineRun } from "@clawtrate/core";
import { createElement, useState } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { ROUTINES_HOME, RoutinesView, type RoutinesNav } from "../src/routines/RoutinesView.tsx";
import { act, create, setUpRailWorld, textOf, type Renderer } from "./rail-harness.ts";
import { at, bridgeOf, daily, livesInNewYork, NOW, stateOf } from "./schedule-harness.ts";

setUpRailWorld();
livesInNewYork();
beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  return () => void vi.useRealTimers();
});

// The saved schedule has since changed both its time and its zone.
const routine = daily({ schedule: { ...daily().schedule, expr: "5 17 * * *", tz: "Asia/Tokyo" } });
const common = {
  jobId: routine.id,
  runAt: NOW,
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
};
const recovery: RoutineRun = { ...common, runId: "again", status: "ok", turn: "done" };
const missed: RoutineRun = {
  ...common,
  runId: "miss",
  status: "skipped",
  skip: "missed",
  error: "Its time was missed.",
};
const plain = (words: string) => words.replaceAll("\u202f", " ");

async function open(runs: RoutineRun[], history = true) {
  const state = stateOf([routine]);
  const sent: BridgeCommand["type"][] = [];
  const bridge = bridgeOf(state, ({ type }) => {
    sent.push(type);
    if (type === "readRoutineHistory")
      return {
        runs: runs.map((run) => ({ ...run, name: routine.name, botId: routine.botId })),
        nextOffset: null,
      };
    if (type === "readRoutineRuns") return { runs, nextOffset: null };
    return new Promise(() => {});
  });
  function View() {
    const [nav, onNav] = useState<RoutinesNav>({
      ...ROUTINES_HOME,
      ...(history ? { mode: "history" } : { routine: routine.id }),
    });
    return createElement(RoutinesView, {
      state,
      owner: state.connection.gatewayId,
      nav,
      onNav,
      onClose: () => {},
      onOpenTask: () => {},
      narrow: false,
      phone: false,
      reading: { shown: true, kept: new Set<string>(), read: () => {} },
    });
  }
  let tree!: Renderer;
  await act(async () => {
    tree = create(createElement(BridgeProvider, { bridge, children: createElement(View) }));
  });
  const rows = tree.root.findAllByProps({ "data-testid": history ? "history-row" : "run-row" });
  return {
    labels: rows.map((row) => plain(String(row.props["aria-label"]))),
    words: rows.map((row) => plain(textOf(row))),
    async detail(index: number) {
      await act(async () => (rows[index]!.props.onClick as () => void)());
      expect(sent).toContain("readRoutineRuns");
      expect(sent.filter((type) => !type.startsWith("read"))).toEqual([]);
      return plain(textOf(tree.root.findAllByProps({ className: "r-titles" })[0]!));
    },
  };
}

it("#6497: opening the 8:15 miss beside its 8:45 recovery only reads the selected run", async () => {
  const runs = [recovery, { ...missed, dueAt: at("2026-11-16T13:15Z") }];
  const history = await open(runs);
  expect(history.words[0]).toContain("8:45 AM");
  expect(history.words[1]).toContain("Due 8:15 AM");
  expect(history.labels[1]).toContain("Due 8:15 AM");
  expect(await history.detail(1)).toContain("Due today 8:15 AM");
  const list = await open(runs, false);
  expect(list.words[1]).toContain("Due today 8:15 AM");
  expect(list.labels[1]).toContain("due today 8:15 AM");
  expect(await list.detail(0)).toContain("Otto · Today 8:45 AM");
});

it("#6497: a recorded time across midnight stays on the viewer's clock after a zone edit", async () => {
  const history = await open([{ ...missed, dueAt: at("2026-11-16T04:30Z") }]);
  expect(history.words[0]).toContain("Due yesterday 11:30 PM");
  expect(await history.detail(0)).toContain("Due yesterday 11:30 PM");
});

it("#6497: without a slot only the time noticed is known, and actual runs keep their start", async () => {
  const runs = [missed, { ...recovery, dueAt: at("2026-11-16T13:00Z") }];
  const history = await open(runs);
  expect(history.words[0]).toContain("Noticed 8:45 AM");
  expect(history.words[1]).toContain("8:45 AM");
  expect(await history.detail(0)).toContain("Noticed today 8:45 AM");
  const list = await open(runs, false);
  expect(list.words[0]).toContain("Noticed today 8:45 AM");
  expect(await list.detail(1)).toContain("Otto · Today 8:45 AM");
});

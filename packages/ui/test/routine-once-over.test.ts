// A one-time routine whose time has passed: its page and its row say how it went and that nothing
// is scheduled. It isn't called paused, and nothing offers to resume it.
import type { Routine, RoutineRun } from "@clawtrate/core";
import { createElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { ROUTINES_HOME, RoutinesView } from "../src/routines/RoutinesView.tsx";
import { RunReviewCard } from "../src/routines/RunReview.tsx";
import { act, create, setUpRailWorld, textOf, type Renderer } from "./rail-harness.ts";
import { at, bridgeOf, daily, html, list, NOW, stateOf } from "./schedule-harness.ts";

setUpRailWorld();
const plain = (words: string) => words.replaceAll("\u202f", " ");
beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  vi.stubEnv("TZ", "America/New_York");
  return () => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  };
});

/** Today at 8:15 AM in New York, half an hour before now. */
const DUE = "2026-11-16T13:15:00Z";
const once = (over: Partial<Routine> = {}, due = DUE) =>
  daily({
    ...{ name: "Plan the week", enabled: false, nextRunAt: null },
    schedule: { ...{ kind: "at", at: due }, expr: null, tz: null, everyMs: null, name: null },
    ...over,
  });
const ran = { lastRunAt: at(DUE), lastStatus: "ok", lastTurn: "done" } as const;
const done = once(ran);

/** The routine's page: its first line, its next run and its buttons. */
async function page(routine: Routine, narrow = false, runs: Partial<RoutineRun>[] = []) {
  const state = stateOf([routine]);
  const bridge = bridgeOf(state, ({ type }) =>
    type === "readRoutineRuns" ? { runs, nextOffset: null } : new Promise(() => {}),
  );
  const children = createElement(RoutinesView, {
    ...{ state, owner: state.connection.gatewayId, onNav: () => {}, onClose: () => {} },
    ...{ nav: { ...ROUTINES_HOME, routine: routine.id }, onOpenTask: () => {} },
    ...{ narrow, phone: false },
    reading: { shown: true, kept: new Set<string>(), read: () => {} },
  });
  let tree!: Renderer;
  await act(async () => {
    tree = create(createElement(BridgeProvider, { bridge, children }));
  });
  const parts = (testId: string) =>
    tree.root.findAll(
      (node) => typeof node.type === "string" && node.props["data-testid"] === testId,
    );
  const said = (testId: string) => plain(parts(testId).map(textOf).join("\n"));
  const words = {
    state: said("routine-state"),
    next: said("routine-next"),
    buttons: parts("routine-actions")[0]!
      .findAll(({ type }) => type === "button")
      .map((each) => textOf(each) || each.props["aria-label"]),
  };
  await act(async () => tree.unmount());
  return words;
}

describe("a one-time routine's page once its time has passed", () => {
  it("#7400: it says that it's done and when it ran, that nothing is scheduled, and offers no Resume", async () => {
    expect(await page(done)).toEqual({
      state: "Done. It ran today at 8:15 AM.",
      next: "None scheduled",
      buttons: ["Run once now", "Edit", "More"],
    });
    expect((await page(done, true)).buttons).toEqual(["Run once now", "More"]);
  });

  it.each([
    ["stopped", { ...ran, lastTurn: "stopped" }, "Stopped. It ran today at 8:15 AM."],
    [
      "stopped at the time limit",
      { ...ran, lastTurn: "time-limit" },
      "Stopped at the time limit. It ran today at 8:15 AM.",
    ],
    ["still running", { ...ran, lastTurn: "running" }, "Running. It started today at 8:15 AM."],
    [
      "waiting for the person",
      { ...ran, lastTurn: "running", waitingSessionKey: "garden" },
      "Waiting for you. It started today at 8:15 AM.",
    ],
    ["failed", { lastRunAt: at(DUE), lastStatus: "error" }, "The last run failed."],
    [
      "cut off",
      { lastRunAt: at(DUE), lastStatus: "error", lastFailure: "machine-away" },
      "The computer disconnected during the last run.",
    ],
    [
      "missed",
      {
        lastRunAt: at("2026-11-16T13:40:00Z"),
        lastDueAt: at(DUE),
        lastStatus: "skipped",
        lastSkip: "missed",
      },
      "Didn't run today at 8:15 AM: this computer was away.",
    ],
    [
      "at its bot's daily limit",
      {
        lastRunAt: at(DUE),
        lastStatus: "skipped",
        lastSkip: "run-limit",
        notRun: "run-limit",
      },
      "Didn't run: its bot had reached its daily run limit.",
    ],
    ["paused as its time passed", {}, "Its time passed while it was paused."],
  ] as const)("#7400: %s", async (_, last, words) => {
    const { state, next, buttons } = await page(once(last));
    expect(state).toBe(words);
    expect(next).toBe("None scheduled");
    expect(buttons).toEqual(["Run once now", "Edit", "More"]);
  });

  it("#7400: when it ran is in your own time, also at half past in Kolkata and past midnight in Kiritimati", async () => {
    vi.stubEnv("TZ", "Asia/Kolkata");
    expect((await page(done)).state).toBe("Done. It ran today at 6:45 PM.");
    // 8:15 AM in New York is 3:15 AM the next day there.
    vi.stubEnv("TZ", "Pacific/Kiritimati");
    expect((await page(done)).state).toBe("Done. It ran today at 3:15 AM.");
  });

  it("#7400: one paused before its time, and any that repeats, is still paused and can be resumed", async () => {
    for (const paused of [
      once({}, "2026-11-16T13:46:00Z"),
      // It ran by hand, and its own time is still to come.
      once(ran, "2026-11-17T13:15:00Z"),
      daily({ ...ran, enabled: false, nextRunAt: null }),
    ])
      expect(await page(paused)).toEqual({
        state: "Paused. It won't run until resumed.",
        next: "None while paused",
        buttons: ["Run once now", "Resume", "Edit", "More"],
      });
  });
});

describe("its row in Schedule", () => {
  it("#7400: it is under No next run, before the paused ones, with its menu and no switch", () => {
    const paused = daily({ id: "r2", name: "Daily report", enabled: false, nextRunAt: null });
    const { labels, text } = list([paused, done]);
    expect(labels.map(plain)).toEqual([
      "No next run",
      "Plan the week, Otto, Once, Nov 16, 2026 at 8:15 AM, no next run, last today, done",
      "More for Plan the week, Otto",
      "Paused",
      expect.stringMatching(/^Daily report, Otto, paused, /u),
      "Daily report, Otto, runs on schedule",
      "More for Daily report, Otto",
    ]);
    expect(text).not.toContain("Last run failed");
  });

  it("#7400: one that failed says so, and one paused before its time keeps its switch", () => {
    const failed = list([once({ lastRunAt: at(DUE), lastStatus: "error" })]);
    expect(failed.text).toContain("Last run failed");
    expect(failed.labels[1]).toMatch(/, no next run, last today, failed$/u);
    const waiting = list([once({}, "2026-11-17T13:15:00Z")]).labels;
    expect(waiting[0]).toBe("Paused");
    expect(waiting).toContain("Plan the week, Otto, runs on schedule");
  });
});

it("#7400: a missed one's line in a chat doesn't say that a run keeps it paused", () => {
  const said = (routine: Routine) =>
    html(
      stateOf([routine]),
      createElement(RunReviewCard, {
        review: { status: "ready", routine, runGuard: "a" },
        ...{ now: NOW, held: null, tasks: [], taskKey: null, bot: "Otto", button: null },
        ...{ onReveal: () => {}, onAgain: () => {} },
      }),
    );
  expect(said(done)).toContain("Runs the saved routine once and leaves its schedule as it is.");
  expect(said(once({}, "2026-11-17T13:15:00Z"))).toContain("keeps it paused.");
});

it("#9580: the page says at the top why the last run failed, in the words of its row under Runs", async () => {
  const runAt = at(DUE);
  const failed = daily({ lastRunAt: runAt, lastStatus: "error" });
  const run = {
    jobId: failed.id,
    runId: "run-1",
    runAt,
    status: "error",
    elsewhere: false,
  } as const;
  const top = async (more: Partial<RoutineRun>) =>
    (await page(failed, false, [{ ...run, ...more }])).state;
  expect(await top({ failure: "not-found", error: "spawn ENOENT" })).toBe(
    "The last run failed. The agent program isn't on your computer.",
  );
  // One that couldn't start: the engine's own sentence.
  const unready = "Otto wasn't ready to run it.";
  expect(await top({ error: unready })).toBe(`The last run failed. ${unready}`);
  // None to give, or only an earlier run's.
  expect(await top({ error: null })).toBe("The last run failed.");
  expect(await top({ error: unready, runAt: runAt - 1 })).toBe("The last run failed.");
});

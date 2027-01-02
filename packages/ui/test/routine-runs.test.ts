// The rules behind a routine's row (#3011): which runs stand under it, what counts as activity,
// which bot comes first, and what holds still while the person is at the list.
import type { Bot, Task, TaskStatus } from "@clawtrate/core";
import { activityOf, pastFailures, routinesUnder, underRoutine } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { arrange, type RosterPrefs } from "../src/arrangement.ts";
import { heldOrder, inPlace } from "../src/held-order.ts";
import { urgentState } from "../src/run-state.ts";
import { botRowLabel, summarize } from "../src/selection.ts";

const task = (key: string, updatedAt: number, more: Partial<Task> = {}): Task => ({
  key,
  botId: "ada",
  sessionId: key,
  title: key,
  preview: null,
  updatedAt,
  status: "done",
  unread: false,
  ...more,
});
const run = (key: string, at: number, status: TaskStatus = "done", more: Partial<Task> = {}) =>
  task(key, at + 1, {
    status,
    activityAt: null,
    routine: { id: "water", name: "Morning watering", at },
    ...more,
  });
const bot = (id: string, name = id): Bot => ({
  id,
  name,
  emoji: null,
  avatarUrl: null,
  theme: null,
  model: null,
  isDefault: false,
});
const prefs = (change: Partial<RosterPrefs> = {}): RosterPrefs => ({
  pinned: [],
  hidden: [],
  sort: "recent",
  manual: [],
  sections: [],
  ...change,
});

describe("#3011: a routine's runs", () => {
  it("#3011: stand under one row for each routine, newest first; a pinned run and the person's tasks don't", () => {
    const tasks = [
      run("a", 10),
      task("own", 50),
      run("b", 30),
      run("pinned", 40, "done", { pinned: true }),
      run("c", 20, "done", { routine: { id: "prune", name: "Prune", at: 20, deleted: true } }),
    ];
    expect(routinesUnder(tasks)).toMatchObject([
      { id: "water", deleted: false, runs: [{ key: "b" }, { key: "a" }] },
      { id: "prune", deleted: true, runs: [{ key: "c" }] },
    ]);
    expect(tasks.filter((each) => !underRoutine(each)).map((each) => each.key)).toEqual([
      "own",
      "pinned",
    ]);
    expect(botRowLabel(bot("ada", "Ada"), tasks, summarize(tasks, {}, null))).toBe(
      "Ada, 2 tasks, 2 routines",
    );
  });

  it("#3011: a run that failed before a later one went well marks neither its routine nor its bot", () => {
    const tasks = [run("old", 10, "failed"), run("new", 20)];
    expect([...pastFailures(tasks)]).toEqual(["old"]);
    expect(urgentState(tasks, {}, null)).toBeNull();
    expect(summarize(tasks, {}, null).state).toBeNull();
  });

  it("#3011: a run that failed keeps its mark until a later one went well, and only its own routine's", () => {
    const other = run("other", 90, "done", { routine: { id: "prune", name: "Prune", at: 90 } });
    for (const later of [run("new", 20, "running"), run("new", 20, "stopped"), other])
      expect(summarize([run("old", 10, "failed"), later], {}, null).state).toBe("failed");
    expect(summarize([run("new", 20, "failed"), run("old", 10)], {}, null).state).toBe("failed");
  });

  it("#3011: a failed task the person started keeps its mark, whatever went well since", () => {
    const tasks = [task("own", 5, { status: "failed" }), run("a", 10), run("b", 20), task("t", 30)];
    expect(pastFailures(tasks).size).toBe(0);
    expect(summarize(tasks, {}, null).state).toBe("failed");
  });

  it("#3011: a run someone wrote in keeps its mark when their message failed, whatever run went well since", () => {
    const tasks = [run("nine", 9, "failed", { activityAt: 12 }), run("ten", 10)];
    expect(pastFailures(tasks).size).toBe(0);
    expect(urgentState(tasks, {}, null)).toBe("failed");
    expect(summarize(tasks, {}, null).state).toBe("failed");
  });
});

describe("#3011: the order of the bots", () => {
  const bots = [bot("ada"), bot("bea"), bot("cyd")];
  const order = (tasksByBot: Record<string, Task[]>, change: Partial<RosterPrefs> = {}) => {
    const { pinned, list } = arrange(bots, tasksByBot, prefs(change));
    return [...pinned, ...list].map((each) => each.id);
  };

  it("#3011: a bot with a waiting task comes before a bot whose routine just ran", () => {
    const waiting = task("w", 10, { status: "waiting" });
    expect(order({ ada: [run("r", 900)], bea: [task("b", 50)], cyd: [waiting] })).toEqual([
      "cyd",
      "bea",
      "ada",
    ]);
  });

  it("#3011: a routine's run is no activity, what the person wrote in it is, and an engine that doesn't tell counts as before", () => {
    expect(activityOf(run("r", 900))).toBeNull();
    expect(activityOf(run("r", 900, "done", { activityAt: 950 }))).toBe(950);
    expect(activityOf(task("t", 7))).toBe(7);
    expect(order({ ada: [run("r", 900)], bea: [task("b", 50)] })).toEqual(["bea", "ada", "cyd"]);
    const older = task("r", 900);
    expect(order({ ada: [older], bea: [task("b", 50)] })).toEqual(["ada", "bea", "cyd"]);
  });

  it("#3011: by name a waiting bot comes first; pinned bots and the person's own order stay as placed", () => {
    const tasksByBot = { cyd: [task("w", 10, { status: "waiting" as const })] };
    expect(order(tasksByBot, { sort: "name" })).toEqual(["cyd", "ada", "bea"]);
    expect(order(tasksByBot, { sort: "manual", manual: ["bea", "ada", "cyd"] })).toEqual([
      "bea",
      "ada",
      "cyd",
    ]);
    expect(order(tasksByBot, { pinned: ["ada", "cyd"] })).toEqual(["ada", "cyd", "bea"]);
  });

  it("#3011: a failed, blocked, queued or unread task doesn't wait on the person", () => {
    for (const status of ["failed", "blocked", "queued"] as const)
      expect(
        order({ ada: [task("a", 50)], bea: [task("b", 10, { status, unread: true })] }),
      ).toEqual(["ada", "bea", "cyd"]);
  });
});

describe("#3011: the order held while the person is at the list", () => {
  it("#3011: keeps each row where it was, puts one that came since last, and forgets none that may come back", () => {
    const held = heldOrder(["a", "b", "c"], ["c", "new", "a"]);
    expect(held).toEqual(["a", "b", "c", "new"]);
    const places = new Map(held.map((key, at) => [key, at]));
    expect(inPlace(["c", "new", "a"], places, (key) => key)).toEqual(["a", "c", "new"]);
    expect(heldOrder(held, ["b", "a"])).toBe(held);
  });
});

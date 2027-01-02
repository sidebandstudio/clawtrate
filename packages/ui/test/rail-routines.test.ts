// A routine's runs in the bot list (#3011): one row for each routine, its runs a press away, and
// the task just left still in view. The real Rail and useSelection over a real in-process engine.
import type { Routine, Task } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { botRowLabel, summarize } from "../src/selection.ts";
import { bot, engine, peer, until } from "../../engine-client/test/engine.ts";
import {
  act,
  botRow,
  changingRail,
  drawRail,
  pressBot,
  setUpRailWorld,
  storage,
  taskBlock,
  textOf,
  type Instance,
  type Renderer,
} from "./rail-harness.ts";

setUpRailWorld();

const HOUR = 3_600_000;
const NOW = Date.now();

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
const run = (key: string, ago: number, more: Partial<Task> = {}): Task =>
  task(key, NOW - ago, {
    title: "Morning watering",
    activityAt: null,
    routine: { id: "water", name: "Morning watering", at: NOW - ago },
    ...more,
  });
const routine = (more: Partial<Routine> = {}): Routine =>
  ({
    id: "water",
    botId: "ada",
    name: "Morning watering",
    enabled: true,
    schedule: { kind: "cron", expr: "0 8 * * *", tz: null, everyMs: null, at: null, name: null },
    target: "isolated",
    payload: "agentTurn",
    runningAt: null,
    lastRunAt: NOW - HOUR,
    lastStatus: "ok",
    ...more,
  }) as Routine;

/** The rows of the open bot, by key, as drawn. */
const rows = (tree: Renderer) =>
  taskBlock(tree)!
    .findAll((node) => node.type === "li" && node.props["data-row"] !== undefined)
    .map((node) => String(node.props["data-row"]));
const routineRow = (tree: Renderer) =>
  taskBlock(tree)!.findAll(
    (node) => node.type === "button" && node.props["data-testid"] === "routine-runs",
  )[0]!;
const taskRow = (tree: Renderer, key: string) =>
  taskBlock(tree)!.findAll((node) => node.type === "button" && node.props["data-key"] === key)[0]!;
const press = (node: Instance, detail = 1) =>
  act(async () => {
    (node.props.onClick as (event: unknown) => void)({ detail });
  });

/** Ada's list drawn with these tasks, her main conversation open. */
async function list(tasks: Task[], routines: Routine[] = [routine()]) {
  storage.clear();
  const { address } = await engine([]);
  const me = await peer(address);
  const id = await bot(me, "Ada");
  const own = (each: Task) => ({
    ...each,
    botId: id,
    get title() {
      return each.title;
    },
  });
  const main = await until(me.client, (state) => state.tasksByBot[id]?.find((each) => each.isMain));
  const props = (tasks: Task[]) => {
    const tasksByBot = { [id]: [main, ...tasks.map(own)] };
    // The selection reads the engine's own state: it holds the same tasks.
    me.client.store.set({ ...me.client.state, tasksByBot });
    return { tasksByBot, routines: routines.map((each) => ({ ...each, botId: id })) };
  };
  const { tree, change } = await changingRail(me, props(tasks));
  await pressBot(tree, id);
  return { tree, id, me, main: main.key, now: (tasks: Task[]) => change(props(tasks)) };
}

/** The bot list itself, which knows whether the person is at it. */
const listOf = (tree: Renderer) =>
  tree.root.findAll(
    (node) => typeof node.type === "string" && !!node.props.onPointerMove && !!node.props.onFocus,
  )[0]!;
/** The pointer over the list, and away from it. */
const point = (tree: Renderer, over = true) => {
  const { onPointerMove, onPointerLeave } = listOf(tree).props as Record<
    string,
    (event: unknown) => void
  >;
  return act(async () => (over ? onPointerMove : onPointerLeave)!({ pointerType: "mouse" }));
};

describe("#3011: a routine's row", () => {
  it("#3011: stands for its runs after the tasks, which it never pushes out; a press lists the runs by when they ran", async () => {
    const own = ["one", "two", "three"].map((key, at) => task(key, NOW - (at + 50) * HOUR));
    const runs = [1, 2, 3, 4, 5, 6].map((n) => run(`run-${n}`, n * HOUR, { unread: n < 3 }));
    const { tree, main } = await list([...runs, ...own]);
    expect(rows(tree)).toEqual([main, "one", "two", "three", "routine:water"]);
    const row = routineRow(tree);
    expect(row.props["aria-label"]).toBe("Morning watering, routine, 6 runs, 2 unread");
    expect(row.props["aria-expanded"]).toBe(false);
    expect(textOf(row)).toContain("Morning watering");

    await press(row);
    expect(rows(tree).slice(4)).toEqual([
      "routine:water",
      "run-1",
      "run-2",
      "run-3",
      "run-4",
      "more:water",
    ]);
    expect(taskRow(tree, "run-1").props["aria-label"]).toMatch(
      /^Morning watering, (Today|Yesterday) \d+:\d\d [AP]M, unread$/,
    );
    const more = taskBlock(tree)!.findAll(
      (node) => node.type === "button" && textOf(node).includes("Show 2 more"),
    )[0]!;
    await press(more);
    expect(rows(tree)).toContain("run-6");
    await press(routineRow(tree));
    expect(rows(tree)).toEqual([main, "one", "two", "three", "routine:water"]);
  });

  it.each([
    ["none unread", [run("a", HOUR)], routine(), "1 run", undefined],
    ["running", [run("a", 1000, { status: "running" })], routine(), "1 run, working", "working"],
    [
      "waiting, whichever run",
      [run("b", HOUR), run("a", 9 * HOUR, { status: "waiting" })],
      routine(),
      "2 runs, needs you",
      "waiting",
    ],
    [
      "the latest run failed",
      [run("b", HOUR, { status: "failed", unread: true }), run("a", 9 * HOUR)],
      routine(),
      "2 runs, last run failed, 1 unread",
      "failed",
    ],
    [
      "an older run failed",
      [run("b", HOUR), run("a", 9 * HOUR, { status: "failed" })],
      routine(),
      "2 runs",
      undefined,
    ],
    [
      "the last run failed before it made a task",
      [run("a", 9 * HOUR)],
      routine({ lastStatus: "error", lastFailure: "not-started" }),
      "1 run, last run failed",
      "failed",
    ],
    [
      "a failed run was settled",
      [run("a", 9 * HOUR)],
      routine({ lastStatus: "error", lastFailure: "other" }),
      "1 run",
      undefined,
    ],
    ["paused", [run("a", HOUR)], routine({ enabled: false }), "1 run, paused", undefined],
  ] as const)("#3011: %s", async (_, tasks, listed, words, state) => {
    const { tree } = await list([...tasks], [listed]);
    const row = routineRow(tree);
    expect(row.props["aria-label"]).toBe(`Morning watering, routine, ${words}`);
    expect(row.props["data-state"]).toBe(state);
  });

  it("#9532: a run that couldn't start, whose new chat has only why, still marks its routine's row", async () => {
    const { tree } = await list(
      [run("a", HOUR)],
      [routine({ lastStatus: "error", lastFailure: "not-started" })],
    );
    const row = routineRow(tree);
    expect(row.props["aria-label"]).toBe("Morning watering, routine, 1 run, last run failed");
    expect(row.props["data-state"]).toBe("failed");
  });

  it("#7400: a one-time routine isn't called paused once its time has passed, and is while it's to come", async () => {
    const once = (at: number) =>
      routine({
        enabled: false,
        schedule: {
          ...{ kind: "at", at: new Date(at).toISOString() },
          ...{ expr: null, tz: null, everyMs: null, name: null },
        },
      });
    for (const [at, words] of [
      [NOW - HOUR, "1 run"],
      [NOW + 48 * HOUR, "1 run, paused"],
    ] as const) {
      const { tree } = await list([run("a", HOUR)], [once(at)]);
      expect(routineRow(tree).props["aria-label"]).toBe(`Morning watering, routine, ${words}`);
    }
  });

  it("#3011: a deleted routine's row stays while its runs are in the list, and names the runs the person named", async () => {
    const gone = { id: "water", name: "Morning watering", at: NOW - HOUR, deleted: true as const };
    const { tree } = await list(
      [run("a", HOUR, { routine: { ...gone, named: true }, title: "The dry week" })],
      [],
    );
    expect(routineRow(tree).props["aria-label"]).toBe("Morning watering, deleted routine, 1 run");
    await press(routineRow(tree));
    expect(taskRow(tree, "a").props["aria-label"]).toBe("The dry week");
  });

  it("#3011: closed, it keeps the run on screen under it; a pinned run stands with the pinned tasks", async () => {
    const { tree, main } = await list([
      run("a", HOUR),
      run("b", 2 * HOUR),
      run("pinned", 3 * HOUR, { pinned: true }),
      task("one", NOW - 50 * HOUR),
    ]);
    expect(rows(tree)).toEqual([main, "pinned", "one", "routine:water"]);
    await press(routineRow(tree));
    await press(taskRow(tree, "b"));
    await press(routineRow(tree));
    expect(rows(tree)).toEqual([main, "pinned", "one", "routine:water", "b"]);
  });

  it("#3011: a task a routine keeps its runs in stands with the routines until the person writes in it", async () => {
    const own = ["one", "two", "three"].map((key, at) => task(key, NOW - (at + 50) * HOUR));
    const kept = task("log", NOW - 1000, { activityAt: null });
    const { tree, main } = await list([kept, ...own], []);
    expect(rows(tree)).toEqual([main, "one", "two", "three", "log"]);
    const written = await list([{ ...kept, activityAt: NOW - HOUR }, ...own], []);
    expect(rows(written.tree)).toEqual([written.main, "log", "one", "two"]);
  });

  it("#3011: an engine that names no routine lists each run as before", async () => {
    const plain = [1, 2, 3, 4].map((n) => task(`run-${n}`, NOW - n * HOUR));
    const { tree, main } = await list(plain);
    expect(rows(tree)).toEqual([main, "run-1", "run-2", "run-3"]);
  });
});

describe("#3011: the task just left", () => {
  it("#3011: stays in view until another from further down takes its place", async () => {
    const own = [1, 2, 3, 4, 5, 6].map((n) => task(`t${n}`, NOW - n * HOUR));
    const { tree, id, main } = await list(own);
    const showMore = () =>
      taskBlock(tree)!.findAll((node) => node.props.className === "task task-more show-all")[0]!;
    expect(rows(tree)).toEqual([main, "t1", "t2", "t3"]);
    await press(showMore());
    await press(taskRow(tree, "t5"));
    await press(showMore());
    expect(rows(tree)).toEqual([main, "t1", "t2", "t5"]);
    await press(taskRow(tree, "t1"));
    expect(rows(tree)).toEqual([main, "t1", "t2", "t5"]);
    await pressBot(tree, id);
    expect(rows(tree)).toEqual([main, "t1", "t2", "t5"]);
    await press(showMore());
    await press(taskRow(tree, "t6"));
    await press(showMore());
    await press(taskRow(tree, "t1"));
    expect(rows(tree)).toEqual([main, "t1", "t2", "t6"]);
  });
});

describe("#3011: while the person is at the list", () => {
  it("#3011: a routine opened after a new run began lists that run first, and an open one keeps its rows", async () => {
    const runs = [1, 2, 3, 4, 5].map((n) => run(`run-${n}`, n * HOUR));
    const started = run("new", 1000, { status: "running" });
    const { tree, now } = await list(runs);
    await point(tree);
    await now([started, ...runs]);
    expect(routineRow(tree).props["data-state"]).toBe("working");
    await press(routineRow(tree));
    const under = () => rows(tree).slice(rows(tree).indexOf("routine:water") + 1);
    expect(under()).toEqual(["new", "run-1", "run-2", "run-3", "more:water"]);

    const later = run("later", 10, { status: "running" });
    await now([later, started, ...runs]);
    expect(under()).toEqual(["new", "run-1", "run-2", "run-3", "more:water"]);
    await point(tree, false);
    expect(under()).toEqual(["later", "new", "run-1", "run-2", "more:water"]);
  });

  it("#3011: a new task takes its place among the rows not drawn, and is drawn where it belongs once they leave", async () => {
    const own = [1, 2, 3, 4, 5].map((n) => task(`t${n}`, NOW - n * HOUR));
    const { tree, main, now } = await list(own);
    await point(tree);
    await now([task("new", NOW), ...own]);
    expect(rows(tree)).toEqual([main, "t1", "t2", "t3"]);
    await point(tree, false);
    expect(rows(tree)).toEqual([main, "new", "t1", "t2"]);
  });

  it("#3011: a reply in one of two pinned tasks moves no row", async () => {
    const pin = (key: string, ago: number) => task(key, NOW - ago, { pinned: true });
    const own = [1, 2].map((n) => task(`t${n}`, NOW - n * HOUR));
    const { tree, main, now } = await list([pin("a", HOUR), pin("b", 2 * HOUR), ...own]);
    expect(rows(tree)).toEqual([main, "a", "b", "t1"]);
    await point(tree);
    await now([pin("b", 0), pin("a", HOUR), task("t2", NOW), own[0]!]);
    expect(rows(tree)).toEqual([main, "a", "b", "t1"]);
    // The person's own pin is drawn at once.
    await now([pin("b", 0), pin("a", HOUR), { ...own[1]!, pinned: true }, own[0]!]);
    expect(rows(tree)).toEqual([main, "b", "a", "t2"]);
  });

  it("#3011: by keyboard the rows keep their places, until the focused one is removed without a blur", async () => {
    const own = [1, 2, 3].map((n) => task(`t${n}`, NOW - n * HOUR));
    const { tree, main, now } = await list(own);
    const page = document as unknown as { activeElement: unknown };
    page.activeElement = { closest: () => ({}) };
    try {
      const onFocus = listOf(tree).props.onFocus as (event: unknown) => void;
      await act(async () => onFocus({ target: { matches: () => true } }));
      const replied = [own[0]!, task("t2", NOW), own[2]!];
      await now(replied);
      expect(rows(tree)).toEqual([main, "t1", "t2", "t3"]);
      page.activeElement = null;
      await now(replied.slice(0, 2));
      expect(rows(tree)).toEqual([main, "t2", "t1"]);
    } finally {
      page.activeElement = null;
    }
  });

  it("#3011: runs that wait stay drawn as they are answered one after another", async () => {
    const runs = [1, 2, 3, 4, 5, 6].map((n) => run(`run-${n}`, n * HOUR, { status: "waiting" }));
    const { tree, now } = await list(runs);
    await press(routineRow(tree));
    const all = rows(tree);
    expect(all.filter((key) => key.startsWith("run-"))).toHaveLength(6);
    await point(tree);
    const answered = (count: number) =>
      runs.map((each, at) => (at < count ? { ...each, status: "done" as const } : each));
    for (const count of [1, 2, 6]) {
      await press(taskRow(tree, `run-${count}`));
      await now(answered(count));
      expect(rows(tree)).toEqual(all);
    }
    await point(tree, false);
    expect(rows(tree).filter((key) => key.startsWith("run-"))).toHaveLength(4);
  });
});

describe("#3011: an open routine", () => {
  const under = (tree: Renderer) => rows(tree).slice(rows(tree).indexOf("routine:water") + 1);

  it("#3011: lists an older run that waits, works or failed, and not one that failed before a good run or is only unread", async () => {
    const recent = [1, 2, 3, 4].map((n) => run(`run-${n}`, n * HOUR, { status: "stopped" }));
    for (const change of [
      { status: "waiting" },
      { status: "running" },
      { status: "failed" },
    ] as const) {
      const { tree } = await list([...recent, run("old", 9 * HOUR, change)]);
      await press(routineRow(tree));
      expect(under(tree)).toEqual(["run-1", "run-2", "run-3", "old", "more:water"]);
    }
    const well = [run("well", HOUR / 2), ...recent];
    for (const change of [{ status: "failed" }, { unread: true }] as const) {
      const { tree } = await list([...well, run("old", 9 * HOUR, change)]);
      await press(routineRow(tree));
      expect(under(tree)).toEqual(["well", "run-1", "run-2", "run-3", "more:water"]);
    }
  });

  it("#7499: counting a routine on the bot's row never sorts its runs", () => {
    let dates = 0;
    const runs = Array.from({ length: 100 }, (_, i) =>
      run(String(i), i, {
        routine: {
          id: "water",
          name: "Morning watering",
          get at() {
            dates++;
            return NOW - i;
          },
        },
      }),
    );
    const bot = { name: "Ada" } as Parameters<typeof botRowLabel>[0];
    const summary = summarize(runs, {}, null);
    dates = 0;
    expect(botRowLabel(bot, runs, summary)).toBe("Ada, 1 routine");
    expect(dates).toBe(0);
  });

  it("#7499: showing all named runs checks titles in one pass, including hidden duplicates", async () => {
    const runs = Array.from({ length: 100 }, (_, i) =>
      run(`named-${i}`, i * HOUR, {
        title: i === 99 ? "Bed 0" : `Bed ${i}`,
        routine: { id: "water", name: "Morning watering", at: NOW - i * HOUR, named: true },
      }),
    );
    let titles = 0;
    const { tree } = await list(
      runs.map((task) => ({
        ...task,
        get title() {
          titles++;
          return task.title;
        },
      })),
    );
    await press(routineRow(tree));
    expect(taskRow(tree, "named-0").props["aria-label"]).toMatch(/^Morning watering,/);
    titles = 0;
    const [more] = taskBlock(tree)!.findAll(
      (node) => node.type === "button" && textOf(node).includes("Show 96 more"),
    );
    await press(more!);
    expect(taskRow(tree, "named-98").props["aria-label"]).toBe("Bed 98");
    expect(taskRow(tree, "named-99").props["aria-label"]).toMatch(/^Morning watering,/);
    expect(titles).toBeGreaterThan(0);
    expect(titles).toBeLessThan(20 * runs.length);
  });

  it("#3011: tells runs of the same title apart by when they ran", async () => {
    const before = (key: string, ago: number) =>
      run(key, ago, {
        title: "Old name",
        routine: { id: "water", name: "Morning watering", at: NOW - ago, named: true },
      });
    const { tree } = await list([before("a", HOUR), before("b", 2 * HOUR)]);
    await press(routineRow(tree));
    for (const key of ["a", "b"])
      expect(taskRow(tree, key).props["aria-label"]).toMatch(
        /^Morning watering, (Today|Yesterday)/,
      );
  });

  it("#3011: under a folded bot only the open run stays, with its routine's name", async () => {
    const { tree, id } = await list([run("a", HOUR), run("b", 2 * HOUR), task("one", NOW)]);
    await press(routineRow(tree));
    await press(taskRow(tree, "b"));
    const fold = tree.root.findAll(
      (node) => node.type === "button" && node.props["aria-label"] === "Ada's chats",
    )[0]!;
    await press(fold);
    expect(botRow(tree, id)).toBeDefined();
    expect(rows(tree)).toEqual(["b"]);
    expect(taskRow(tree, "b").props["aria-label"]).toBe("Morning watering");
  });
});

describe("#3011: from the engine", () => {
  it("#3011: a routine's runs come as one row from the engine's own record", async () => {
    storage.clear();
    const { address } = await engine([
      [{ type: "say", pieces: ["Watered."] }],
      [{ type: "say", pieces: ["Watered again."] }],
    ]);
    const me = await peer(address);
    const id = await bot(me, "Ada");
    await me.client.command("checkin.create", {
      botId: id,
      name: "Morning watering",
      text: "Water them.",
      schedule: { kind: "every", ms: 24 * HOUR, anchor: NOW + HOUR },
      target: "new-task",
    });
    const { checkIns } = (await me.client.read("checkins.list", { botId: id })) as {
      checkIns: { id: string }[];
    };
    const checkInId = checkIns[0]!.id;
    const done = (count: number) =>
      until(
        me.client,
        (state) =>
          state.tasksByBot[id]!.filter((each) => each.routine && each.status === "done").length ===
          count,
      );
    for (const count of [1, 2]) {
      await me.client.command("checkin.run", { checkInId });
      await done(count);
    }
    const [first] = me.client.state.tasksByBot[id]!.filter((each) => each.routine);
    expect(first).toMatchObject({ activityAt: null, routine: { id: checkInId } });
    expect(first!.routine).not.toHaveProperty("named");
    await me.client.command("task.rename", { taskId: first!.key, title: "The dry week" });
    await until(me.client, (state) =>
      state.tasksByBot[id]!.some((each) => each.routine?.named === true),
    );
    const tree = await drawRail(me);
    await pressBot(tree, id);
    expect(rows(tree)).toHaveLength(2);
    expect(routineRow(tree).props["aria-label"]).toMatch(/^Morning watering, routine, 2 runs/);
  });
});

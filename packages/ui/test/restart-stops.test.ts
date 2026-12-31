// Restarting to update stops this computer's engine, which runs inside the app: the line that says
// the bots go on shows only while none the app shows lives there, and a run going there is said.
import { initialState, type Bot, type BotHome, type Task, type TaskStatus } from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Restarting } from "../src/Restarting.tsx";
import { keepWorkingLine, restartStopsLine } from "../src/update-restart.ts";

const KEEP = "Your bots keep working while Clawtrate updates.";

const bot = (id: string): Bot => ({
  id,
  name: id,
  emoji: null,
  avatarUrl: null,
  theme: null,
  model: null,
  isDefault: false,
});

const task = (botId: string, n: number, status: TaskStatus): Task => ({
  key: `${botId}:${n}`,
  botId,
  sessionId: null,
  title: "t",
  preview: null,
  updatedAt: n,
  status,
  unread: false,
});

/** This computer's own engine, the one the app started, as its owner sees it. */
const own = { ...initialState.connection, engine: true as const, bundledEngine: true as const };

const byBot = (tasks: Task[]): Record<string, Task[]> => {
  const each: Record<string, Task[]> = {};
  for (const t of tasks) (each[t.botId] ??= []).push(t);
  return each;
};

const here = (tasks: Task[], computer = "this Mac") => ({
  connection: { ...own, computer },
  bots: [bot("ada"), bot("otto")],
  tasksByBot: byBot(tasks),
});

const home = (
  kind: NonNullable<BotHome["kind"]>,
  name: string,
  current: boolean,
  tasks: Task[],
): BotHome => ({
  id: `${kind}-home`,
  name,
  kind,
  current,
  connected: true,
  bots: [...new Set(tasks.map((t) => t.botId))].map(bot),
  tasksByBot: byBot(tasks),
});

describe("#4044: what a restart to update does to the bots", () => {
  it("#4044: with no bot on this computer's engine, the line shows and nothing warns", () => {
    // Bots on a gateway.
    const gateway = { connection: initialState.connection, bots: [bot("ada")], tasksByBot: {} };
    expect(keepWorkingLine(gateway)).toBe(KEEP);
    expect(restartStopsLine(gateway)).toBeNull();
    // This computer's engine with no bot yet.
    const empty = { connection: { ...own, computer: "this Mac" }, bots: [], tasksByBot: {} };
    expect(keepWorkingLine(empty)).toBe(KEEP);
    expect(restartStopsLine(empty)).toBeNull();
    // Bots only on another computer: this computer's home has none.
    const away = {
      connection: { ...own, computer: "studio" },
      bots: [bot("otto")],
      tasksByBot: {},
      botHomes: [
        home("here", "this Mac", false, []),
        home("code", "studio", true, [task("otto", 1, "running")]),
      ],
    };
    expect(keepWorkingLine(away)).toBe(KEEP);
    expect(restartStopsLine(away)).toBeNull();
  });

  it("#4044: a bot on this computer's engine with nothing going takes the line away and warns of nothing", () => {
    const idle = here([task("ada", 1, "done"), task("otto", 2, "idle")]);
    expect(keepWorkingLine(idle)).toBeNull();
    expect(restartStopsLine(idle)).toBeNull();
    // A queued run is put back after a restart, and a question left open keeps its answer.
    const held = here([task("ada", 1, "queued"), task("otto", 2, "waiting")]);
    expect(restartStopsLine(held)).toBeNull();
  });

  it("#4044: runs going on this computer's engine are counted, with the verb agreeing", () => {
    expect(restartStopsLine(here([task("ada", 1, "running"), task("otto", 2, "done")]))).toBe(
      "1 run on this Mac stops when Clawtrate restarts.",
    );
    expect(restartStopsLine(here([task("ada", 1, "running"), task("otto", 2, "running")]))).toBe(
      "2 runs on this Mac stop when Clawtrate restarts.",
    );
    // A task of a bot the app doesn't show isn't counted.
    const stray = here([task("ada", 1, "running")]);
    expect(
      restartStopsLine({
        ...stray,
        tasksByBot: { ...stray.tasksByBot, gone: [task("gone", 2, "running")] },
      }),
    ).toBe("1 run on this Mac stops when Clawtrate restarts.");
  });

  it("#6302: a run that waits for approval is counted, and one that only asks a question isn't", () => {
    const waits = (botId: string, kind: "approval" | "question", live = true): Task => ({
      ...task(botId, 1, "waiting"),
      asking: { requestId: "r", kind, prompt: "p", createdAt: 1, ...(live && { live }) },
    });
    for (const computer of ["this Mac", "this PC"])
      expect(restartStopsLine(here([waits("ada", "approval")], computer))).toBe(
        `1 run on ${computer} stops when Clawtrate restarts.`,
      );
    expect(restartStopsLine(here([waits("ada", "approval"), task("otto", 2, "running")]))).toBe(
      "2 runs on this Mac stop when Clawtrate restarts.",
    );
    expect(restartStopsLine(here([waits("ada", "question")]))).toBeNull();
    // Its run ended already.
    expect(restartStopsLine(here([waits("ada", "approval", false)]))).toBeNull();
  });

  it("#7081: Restart counts one run with both a hidden and an ordinary question until the hidden one is answered", () => {
    const waiting: Task = {
      ...task("ada", 1, "waiting"),
      asking: { requestId: "first", kind: "question", prompt: "Which?", createdAt: 1, live: true },
      openRequests: ["first", "second"],
      liveHiddenQuestion: true,
    };
    expect(restartStopsLine(here([waiting]))).toBe(
      "1 run on this Mac stops when Clawtrate restarts.",
    );
    delete waiting.liveHiddenQuestion;
    waiting.openRequests = ["first"];
    expect(restartStopsLine(here([waiting]))).toBeNull();
  });

  it("#4044: the warning names this computer as Settings › Computers does", () => {
    expect(restartStopsLine(here([task("ada", 1, "running")], "this PC"))).toBe(
      "1 run on this PC stops when Clawtrate restarts.",
    );
    // On another computer, a bot here still runs on this computer's engine, said by this one's name.
    const away = {
      connection: { ...own, computer: "studio" },
      bots: [bot("otto")],
      tasksByBot: {},
      botHomes: [
        home("here", "this Mac", false, [task("ada", 1, "running"), task("ada", 2, "running")]),
        home("code", "studio", true, [task("otto", 3, "running")]),
      ],
    };
    expect(keepWorkingLine(away)).toBeNull();
    expect(restartStopsLine(away)).toBe("2 runs on this Mac stop when Clawtrate restarts.");
  });

  it("#4044: an engine the app didn't start goes on through the restart", () => {
    const { bundledEngine: _, ...started } = own;
    const service = {
      ...here([task("ada", 1, "running")]),
      connection: { ...started, computer: "this Mac" },
    };
    expect(keepWorkingLine(service)).toBe(KEEP);
    expect(restartStopsLine(service)).toBeNull();
  });

  it("#4044: the restarting screen draws the line or the warning from the same decision", () => {
    const draw = (state: Parameters<typeof Restarting>[0]["state"]) =>
      renderToStaticMarkup(createElement(Restarting, { state }));
    const going = draw(here([task("ada", 1, "running")]));
    expect(going).toContain("1 run on this Mac stops when Clawtrate restarts.");
    expect(going).not.toContain(KEEP);
    const ended = draw(here([task("ada", 1, "done")]));
    expect(ended).not.toContain("stops when Clawtrate restarts");
    expect(ended).not.toContain(KEEP);
    expect(
      draw({ connection: initialState.connection, bots: [bot("ada")], tasksByBot: {} }),
    ).toContain(KEEP);
  });
});

describe("#8838: what a restart on Windows says about opening Clawtrate meanwhile", () => {
  const WAIT = "Don't open Clawtrate yourself while the update installs. It opens by itself.";
  const others = ["darwin", "linux", undefined];

  it.each(["running", "done"] as const)(
    "#8838: is the Restarting screen's last line on Windows alone, with a run %s",
    (status) => {
      const lines = (platform: string | undefined) => {
        const state = here([task("ada", 1, status)]);
        const drawn = renderToStaticMarkup(createElement(Restarting, { state, platform }));
        return [...drawn.matchAll(/<p>(.*?)<\/p>/g)].map(([, line]) =>
          line!.replaceAll("&#x27;", "'"),
        );
      };
      const before = lines("darwin");
      expect(before).toHaveLength(status === "running" ? 1 : 0);
      for (const platform of others) expect(lines(platform)).toEqual(before);
      expect(lines("win32")).toEqual([...before, WAIT]);
    },
  );
});

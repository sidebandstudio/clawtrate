import { createStore, initialState, type Task, type TaskStatus } from "@clawtrate/core";
import { readFileSync } from "node:fs";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { lostWords, type LostWords } from "../src/main/lost-words.ts";
import {
  caughtUp,
  computerMenuTemplate,
  menuBarOf,
  pausedAndRead,
  quitAsk,
  quitAsker,
  restartQuestion,
  updateRestartQuestion,
  worksWithoutWindow,
  type Background,
  type QuitDialog,
} from "../src/main/menu-bar.ts";

type Engine = NonNullable<Parameters<typeof menuBarOf>[1]>;

/** The engine's state with these bots' tasks, on this Mac or another computer. */
function engine(tasks: Record<string, TaskStatus[]>, otherComputer?: boolean): Engine {
  const tasksByBot = Object.fromEntries(
    Object.entries(tasks).map(([botId, statuses]) => [
      botId,
      statuses.map((status, index) => {
        const key = `${botId}:${index}`;
        return {
          key,
          sessionId: key,
          botId,
          status,
          waitingFor: status === "waiting" ? "question" : undefined,
        } as Task;
      }),
    ]),
  );
  const connection = {
    status: "connected",
    gatewayId: "here",
    ...(otherComputer === undefined
      ? {}
      : {
          otherComputer: { name: "devbox", host: "devbox:1", current: otherComputer, here: "x" },
        }),
  };
  const bots = Object.keys(tasks).map((id) => ({ id, name: id }));
  return { connection, bots, tasksByBot } as unknown as Engine;
}

const words = (state: Engine) => menuBarOf("darwin", state);

it("#4187: a reply that waits for Slack counts as a bot that needs you, and opens its chat at the card", () => {
  const state = engine({ a: ["done"], b: ["done"] });
  const wait = { seq: 7, stands: "post", service: "slack", place: "#rota", at: 1 } as const;
  state.tasksByBot.b![0]!.serviceWaits = [wait];
  expect(words(state)!.lines[0]).toMatchObject({
    label: "b needs you",
    action: { botId: "b", taskKey: "b:0", card: "approval" },
  });
  state.tasksByBot.b![0]!.serviceWaits = [{ ...wait, stands: "posting" }];
  expect(words(state)!.lines[0]).toMatchObject({ kind: "state" });
});

describe("bots on this Mac keep working with the window closed", () => {
  it("F-737: stays in the menu bar when the last window closes, with the design's words", () => {
    const none = engine({ a: ["idle", "done"], b: ["idle"] });
    expect(worksWithoutWindow("darwin", none)).toBe(true);
    expect(words(none)).toEqual({
      count: "",
      lines: [
        { kind: "state", label: "No bots working right now" },
        { kind: "separator" },
        { kind: "action", label: "Open Clawtrate", action: "open" },
        { kind: "action", label: "Quit and stop bots on this Mac", action: "quit" },
      ],
    });

    const one = words(engine({ a: ["running", "running"], b: ["idle"] }));
    expect(one?.count).toBe("1");
    expect(one?.lines[0]).toEqual({ kind: "state", label: "1 bot working on this Mac" });

    const two = words(engine({ a: ["done", "running"], b: ["running"], c: ["queued"] }));
    expect(two?.count).toBe("2");
    expect(two?.lines.map((line) => ("label" in line ? line.label : "—"))).toEqual([
      "2 bots working on this Mac",
      "—",
      "Open Clawtrate",
      "Quit and stop bots on this Mac",
    ]);
  });

  it("F-737: names one waiting bot once, ahead of the working count", () => {
    const bar = words(engine({ Otto: ["idle", "waiting", "waiting"], Pip: ["running"] }));
    expect(bar?.count).toBe("1");
    expect(bar?.lines[0]).toMatchObject({ kind: "action", label: "Otto needs you" });
    expect(bar?.lines[1]).toEqual({ kind: "state", label: "1 bot working on this Mac" });
  });

  it("F-737: counts two waiting bots and offers the first task that needs an answer", () => {
    const bar = words(
      engine({ Ada: ["done"], Otto: ["idle", "waiting", "waiting"], Pip: ["waiting"] }),
    );
    expect(bar?.lines[0]).toEqual({
      kind: "action",
      label: "2 bots need you",
      action: {
        gatewayId: "here",
        botId: "Otto",
        taskKey: "Otto:1",
        sessionId: "Otto:1",
        card: "question",
      },
    });
    expect(bar?.lines[1]).toEqual({ kind: "state", label: "No bots working right now" });
  });

  it("counts a bot while one of its tasks has a turn running", () => {
    expect(words(engine({}))?.count).toBe("");
    expect(words(engine({ a: ["running", "running", "idle"] }))?.count).toBe("1");
    expect(words(engine({ a: ["failed", "stopped"], b: ["running"] }))?.count).toBe("1");
  });

  it("has no menu bar item while bots are on another computer", () => {
    const elsewhere = engine({ a: ["running"] }, true);
    expect(worksWithoutWindow("darwin", elsewhere)).toBe(false);
    expect(menuBarOf("darwin", elsewhere)).toBeNull();
  });

  it("#3348: only a Mac keeps a session going without the usual menu", () => {
    const elsewhere = engine({}, true);
    for (const state of [null, elsewhere]) {
      expect(worksWithoutWindow("darwin", state, true)).toBe(true);
      expect(worksWithoutWindow("darwin", state, false)).toBe(false);
      expect(worksWithoutWindow("linux", state, true)).toBe(false);
      expect(worksWithoutWindow("win32", state, true)).toBe(false);
    }
  });

  it("adds or removes the item as the app switches between this Mac and another computer", () => {
    expect(menuBarOf("darwin", engine({}, false))).not.toBeNull();
    expect(menuBarOf("darwin", engine({}, true))).toBeNull();
    expect(menuBarOf("darwin", engine({}, false))).not.toBeNull();
    expect(worksWithoutWindow("darwin", engine({}, false))).toBe(true);
  });

  it("has nothing to keep going on Windows and Linux, and off the engine", () => {
    for (const platform of ["win32", "linux"]) {
      expect(worksWithoutWindow(platform, engine({ a: ["running"] }))).toBe(false);
      expect(menuBarOf(platform, engine({ a: ["running"] }))).toBeNull();
    }
    expect(worksWithoutWindow("darwin", null)).toBe(false);
    expect(menuBarOf("darwin", null)).toBeNull();
  });

  it("opens a window for a second launch with no link, since only the menu bar item may be up", () => {
    const main = readFileSync(new URL("../src/main/index.ts", import.meta.url), "utf8");
    const second = main.slice(main.indexOf('app.on("second-instance"'));
    expect(second.slice(0, second.indexOf("\n  });"))).toMatch(
      /if \(link === null\) openWindow\(\);\n\s+else openLink\(link\);$/,
    );
  });
});

it.each([
  [{ kind: "bot", name: "Otto" }, "Otto is using this Mac"],
  [{ kind: "watching", name: "Desk" }, "Desk is watching this Mac"],
  [{ kind: "controlling", name: "Studio\nMac" }, "Studio Mac is controlling this Mac"],
  [{ kind: "watching", name: undefined }, "A paired device is watching this Mac"],
  [{ kind: "controlling", name: "  " }, "A paired device is controlling this Mac"],
] as const)("#3348: a windowless session shows %j with a local Stop", (actor, label) => {
  const stop = vi.fn();
  const current = { ...actor, stop };
  const lines = [
    { label, enabled: false },
    { label: "Stop computer use", click: stop },
  ];
  const usual = [{ label: "Open Clawtrate", click: vi.fn() }];
  expect(computerMenuTemplate(current, [])).toEqual(lines);
  expect(computerMenuTemplate(current, usual)).toEqual([...lines, { type: "separator" }, ...usual]);
  expect(computerMenuTemplate(null, usual)).toBe(usual);
  expect(computerMenuTemplate(null, [])).toEqual([]);
  expect(stop).not.toHaveBeenCalled();
});

/** This Mac's background engine with these bots' tasks, joined and answering unless said. */
const behind = (
  tasks: Record<string, TaskStatus[]> = { Pip: ["idle"] },
  { answering = true, joined = true } = {},
): NonNullable<Background> => {
  const state = engine(tasks);
  const connection = {
    ...state.connection,
    status: answering ? "connected" : "reconnecting",
    gatewayId: "behind",
  } as Engine["connection"];
  return { client: { state: { ...state, connection } }, joined };
};

const STOPS = "Notifications on this Mac stop until you open Clawtrate again.";
const ONLY = `On this Mac, only bots that run in the background keep working. ${STOPS}`;
const WORKING = ["Keep working", "Quit and stop", "Cancel"];

/**
 * The app's quits, with no app and no dialog: `answers` are the presses, in order. What `during`
 * does happens while the question of that number is up, and is known here only once caught up. `up`
 * runs in the app itself while one is up, as a second quit does.
 */
function quits(
  now: { own: Engine | null; background: Background; lost?: LostWords },
  answers: number[],
  { during = {}, up }: { during?: Record<number, () => void>; up?: () => void } = {},
) {
  const log: string[] = [];
  const shown: QuitDialog[] = [];
  let changed: (() => void) | undefined;
  const ask = quitAsker({
    now: () => now,
    show(dialog) {
      shown.push(dialog);
      changed = during[shown.length];
      up?.();
      return answers.shift() ?? 2;
    },
    async caughtUp() {
      changed?.();
      changed = undefined;
    },
    quit: () => void log.push(`quit: ${ask()}`),
    stayed: (answer) => void log.push(answer),
  });
  return { ask, log, shown };
}
/** Once a held quit has been decided. */
const decided = () => new Promise((resolve) => setImmediate(resolve));

describe("quitting while bots also run in the background on this Mac", () => {
  it.each([
    [
      "an own bot working",
      engine({ Otto: ["running"] }),
      behind(),
      "Otto is still working. Quit and stop it?",
      ONLY,
    ],
    [
      "two own bots working, the background ones not answering",
      engine({ Otto: ["running"], Ada: ["running"] }),
      behind({}, { answering: false }),
      "2 bots are still working. Quit and stop them?",
      STOPS,
    ],
  ] as const)(
    "#4124: a quit that stops a bot at work asks, word for word: %s",
    (_, own, background, message, detail) => {
      expect(quitAsk(own, background)?.dialog).toEqual({ message, detail, buttons: WORKING });
    },
  );

  /** This engine, with each of these bots' first task waiting on what it asked. */
  const asking = (
    state: Engine,
    asks: Record<string, "approval" | "question" | "hidden" | "ended">,
  ): Engine => {
    for (const [id, kind] of Object.entries(asks))
      Object.assign(state.tasksByBot[id]![0]!, {
        asking: {
          requestId: "r",
          kind: kind === "approval" ? "approval" : "question",
          prompt: "p",
          createdAt: 1,
          ...(kind !== "ended" && { live: true }),
        },
        ...(kind === "hidden" && { liveHiddenQuestion: true }),
      });
    return state;
  };

  it.each([
    [
      "one hidden answer",
      asking(engine({ Otto: ["waiting"] }), { Otto: "hidden" }),
      "Otto is waiting for a hidden answer. Quit and stop it?",
    ],
    [
      "two hidden answers",
      asking(engine({ Otto: ["waiting"], Ada: ["waiting"] }), { Otto: "hidden", Ada: "hidden" }),
      "2 bots are waiting for you. Quit and stop them?",
    ],
    [
      "a hidden answer and an approval",
      asking(engine({ Otto: ["waiting"], Ada: ["waiting"] }), { Otto: "hidden", Ada: "approval" }),
      "2 bots are waiting for you. Quit and stop them?",
    ],
    [
      "a hidden answer and a bot at work",
      asking(engine({ Otto: ["waiting"], Ada: ["running"] }), { Otto: "hidden" }),
      "2 bots are still working or waiting for you. Quit and stop them?",
    ],
  ])("#7081: Quit and Restart to Update ask about %s", (_, own, message) => {
    for (const update of [false, true])
      expect(quitAsk(own, null, update)?.dialog).toEqual({ message, buttons: WORKING });
  });

  it("#7081: Quit checks again if another bot needs a hidden answer while the dialog is up", async () => {
    const now = { own: engine({ Otto: ["running"] }), background: behind() };
    const during = {
      1: () => void (now.own = asking(engine({ Ada: ["waiting"] }), { Ada: "hidden" })),
      2: () => void (now.own = asking(engine({ Ada: ["waiting"] }), { Ada: "question" })),
    };
    const { ask, log, shown } = quits(now, [1, 1], { during });
    ask();
    await decided();
    expect(shown.map(({ message }) => message)).toEqual([
      "Otto is still working. Quit and stop it?",
      "Ada is waiting for a hidden answer. Quit and stop it?",
    ]);
    expect(log).toEqual(["quit: stop"]);
  });

  it.each([
    [
      "one bot waiting for approval",
      asking(engine({ Otto: ["waiting"] }), { Otto: "approval" }),
      "Otto is waiting for approval. Quit and stop it?",
    ],
    [
      "two waiting for approval",
      asking(engine({ Otto: ["waiting"], Ada: ["waiting"] }), {
        Otto: "approval",
        Ada: "approval",
      }),
      "2 bots are waiting for approval. Quit and stop them?",
    ],
    [
      "one waiting for approval and one at work",
      asking(engine({ Otto: ["waiting"], Ada: ["running"] }), { Otto: "approval" }),
      "2 bots are still working or waiting for approval. Quit and stop them?",
    ],
    [
      "one bot with a task of each kind",
      asking(engine({ Otto: ["waiting", "running"] }), { Otto: "approval" }),
      "Otto is still working. Quit and stop it?",
    ],
    [
      "one waiting for approval and one that only asks a question",
      asking(engine({ Otto: ["waiting"], Ada: ["waiting"] }), {
        Otto: "approval",
        Ada: "question",
      }),
      "Otto is waiting for approval. Quit and stop it?",
    ],
  ])("#6302: Quit and Restart to Update ask about a run they stop: %s", (_, own, message) => {
    for (const update of [false, true])
      expect(quitAsk(own, null, update)?.dialog).toEqual({ message, buttons: WORKING });
    expect(quitAsk(own, behind())?.dialog).toEqual({ message, detail: ONLY, buttons: WORKING });
    expect(menuBarOf("darwin", own, behind({}))!.lines.at(-1)).toMatchObject({
      label: "Quit and stop bots on this Mac",
    });
  });

  it("#7403: Quit and Restart warn while a question comes before an open approval", () => {
    const own = asking(engine({ Otto: ["waiting"] }), { Otto: "question" });
    const task = own.tasksByBot.Otto![0]!;
    task.liveApproval = true;
    for (const update of [false, true])
      expect(quitAsk(own, null, update)?.dialog.message).toBe(
        "Otto is waiting for approval. Quit and stop it?",
      );
    delete task.liveApproval;
    expect(quitAsk(own, null)).toBeNull();
  });

  it("#6302: a run that only asks a question, or has ended, brings no question of the app's", () => {
    for (const kind of ["question", "ended"] as const) {
      const own = asking(engine({ Otto: ["waiting"] }), { Otto: kind });
      for (const update of [false, true]) expect(quitAsk(own, null, update)).toBeNull();
      expect(menuBarOf("darwin", own, behind({}))!.lines.at(-1)).toMatchObject({
        label: "Quit Clawtrate",
      });
    }
  });

  it("#6302: a yes given while the app's question is up asks nothing more, and the quit goes ahead", async () => {
    const own = asking(engine({ Otto: ["waiting"] }), { Otto: "approval" });
    const now = { own, background: behind() };
    const during = { 1: () => void (now.own = engine({ Otto: ["running"] })) };
    const { ask, log, shown } = quits(now, [1], { during });
    ask();
    await decided();
    expect(shown).toHaveLength(1);
    expect(log).toEqual(["quit: stop"]);
  });

  it("#4760: a quit that stops no bot at work asks nothing, whatever runs in the background", () => {
    for (const own of [null, engine({}), engine({ Otto: ["idle"] })])
      for (const background of [
        behind(),
        behind({ Pip: ["running"] }),
        behind({}, { answering: false }),
      ]) {
        const { ask, log, shown } = quits({ own, background }, []);
        expect(ask()).toBeUndefined();
        expect(shown).toEqual([]);
        expect(log).toEqual([]);
      }
  });

  it("#7165: Settings words first at risk after the window answered need a fresh yes even with no bot running", () => {
    let keys: string[] = [];
    const say = vi.fn(() => (keys.length === 0 ? undefined : ("stop" as const)));
    const ask = restartQuestion(
      () => null,
      say,
      () => keys,
    );
    expect(ask()).toBeUndefined();
    keys = ["instructions:ada"];
    expect(ask()).toBe("again");
    expect(ask()).toBeUndefined();
    keys = ["instructions:pip"];
    expect(ask()).toBe("again");
    expect(say).toHaveBeenCalledTimes(3);
  });

  it("#8067: moving an idle app asks before losing a team draft and only asks again for new work", () => {
    const now = {
      own: null,
      background: null,
      lost: new Map([['sheet ["here",null,"new-team"]', "a bot team"]]),
      entries: 0,
    };
    const seen: string[] = [];
    const { ask, shown } = quits(now, [1, 0, 1], { up: () => seen.push("question") });
    const move = () =>
      restartQuestion(
        () => null,
        () => ask("move"),
        () => ask.losses("move"),
      );
    const first = move();
    expect(first()).toBe("cancel");
    expect(shown[0]?.detail).toBe("They're in a bot team.");
    const check = move();
    expect(check()).toBeUndefined();
    const hide = () => seen.push("hide");
    expect(check(hide)).toBeUndefined();
    expect(seen).toEqual(["question", "question"]);
    now.entries = 1;
    expect(check(hide)).toBe("cancel");
    expect(seen).toEqual(["question", "question", "hide", "question"]);
    expect(shown[2]?.detail).toContain("1 unsaved app entry");
  });

  it("#8067: Move asks before losing a recording made while Clawtrate copies itself", () => {
    const lost = new Map<string, string>();
    const seen: string[] = [];
    const { ask, shown } = quits({ own: null, background: null, lost }, [1], {
      up: () => seen.push("question"),
    });
    const check = restartQuestion(
      () => null,
      () => ask("move"),
      () => ask.losses("move"),
    );
    expect(check()).toBeUndefined();
    expect(shown).toHaveLength(0);
    lost.set("recording engine:here|one", "A recording is waiting in Ada's chat.");
    expect(check(() => seen.push("hide"))).toBe("cancel");
    expect(seen).toEqual(["hide", "question"]);
    expect([shown[0]?.message, shown[0]?.detail].join(" ")).toContain(
      "A recording is waiting in Ada's chat.",
    );
  });

  it("#9097: a restart for an update asks about each recording since the press, also in the same chat", () => {
    const key = "recording engine:here|one";
    const lost = new Map([[key, "A recording is waiting in Ada's chat."]]);
    let recording: string | null = "one";
    const { ask, shown } = quits({ own: null, background: null, lost }, [1, 0, 1]);
    const press = () =>
      updateRestartQuestion(
        () => recording,
        () => null,
        ask,
        ask.losses,
      );
    const check = press();
    // The window or the menu has just asked about this one.
    expect(check()).toBeUndefined();
    expect(shown).toEqual([]);
    recording = "two";
    expect(check()).toBe("cancel");
    expect(check()).toBe("again");
    expect(check()).toBeUndefined();
    recording = "three";
    expect(check()).toBe("cancel");
    expect(shown.map(({ message }) => message)).toEqual(
      [1, 2, 3].map(() => "A recording is waiting in Ada's chat. Quit and lose it?"),
    );
    // The next press names it.
    expect(press()()).toBeUndefined();
  });

  it("#8067: Move names a waiting recording with an unfinished team and checks again after copying", () => {
    const lost = new Map([
      ['sheet ["here",null,"new-team"]', "a bot team"],
      ["recording engine:here|one", "A recording is waiting in Ada's chat."],
    ]);
    const { ask, shown } = quits({ own: null, background: null, lost }, [0, 1]);
    const check = restartQuestion(
      () => null,
      () => ask("move"),
      () => ask.losses("move"),
    );
    expect(check()).toBeUndefined();
    expect(shown[0]?.detail).toContain("a bot team");
    expect(shown[0]?.detail).toContain("A recording is waiting in Ada's chat.");
    expect(check()).toBeUndefined();
    expect(shown).toHaveLength(1);
    lost.delete("recording engine:here|one");
    lost.set("recording engine:here|two", "A recording is waiting in Pip's chat.");
    expect(check()).toBe("cancel");
    expect(shown[1]?.detail).toContain("A recording is waiting in Pip's chat.");
  });

  it("#7171: Restart names a waiting update once and checks for another computer with the same name", () => {
    const home = {
      id: "desk",
      name: "Office",
      connected: false,
      current: false,
      bots: [],
      tasksByBot: {},
      engineUpdate: { phase: "waiting" as const },
    };
    const now = { own: null, background: null, computers: { botHomes: [home] } };
    const { ask, shown } = quits(now, [0, 1]);
    const restart = restartQuestion(
      () => null,
      () => ask(true),
      ask.losses,
    );
    expect(restart()).toBeUndefined();
    expect(shown[0]?.message).toBe("Quitting cancels the update waiting for Office. Quit anyway?");
    expect(restart()).toBeUndefined();
    expect(shown).toHaveLength(1);
    home.id = "laptop";
    expect(restart()).toBe("cancel");
    expect(shown).toHaveLength(2);
  });

  it("#7171: Quit asks about a busy bot and an unconfirmed update together, without claiming it was cancelled", () => {
    const now = {
      own: engine({ Otto: ["running"] }),
      background: null,
      computers: { engineUpdate: { phase: "updating" as const } },
    };
    const { ask, shown } = quits(now, [2]);
    expect(ask()).toBe("cancel");
    expect(shown).toHaveLength(1);
    expect(shown[0]?.message).toContain("Otto is still working.");
    expect(shown[0]?.detail).toContain("The update on another computer isn't confirmed yet.");
  });

  it("#7165: an app entry typed after the window answered needs a fresh yes, and a saved one doesn't", () => {
    const now = { own: null, background: null, entries: 1 };
    const { ask: askQuit, shown } = quits(now, [1, 1]);
    const ask = restartQuestion(
      () => null,
      () => askQuit(true),
      askQuit.losses,
    );
    expect(ask()).toBeUndefined();
    expect(ask()).toBeUndefined();
    now.entries = 2;
    expect(ask()).toBe("again");
    now.entries = 1;
    expect(ask()).toBeUndefined();
    expect(shown.map(({ message }) => message)).toEqual([
      "Quit and lose 1 unsaved app entry?",
      "Quit and lose 2 unsaved app entries?",
    ]);
  });

  it("#7165: if the pause expired while Restart asked, a new bot needs its own yes", () => {
    let own = engine({ Otto: ["running"] });
    const shown: string[] = [];
    const ask = restartQuestion(
      () => own,
      () => {
        shown.push(quitAsk(own, null, true)!.dialog.message);
        return shown.length === 1 ? "stop" : "cancel";
      },
    );
    expect(ask()).toBeUndefined();
    expect(ask()).toBeUndefined();
    own = engine({ Otto: ["running"], Pip: ["running"] });
    expect(ask()).toBe("cancel");
    expect(shown).toEqual([
      "Otto is still working. Quit and stop it?",
      "2 bots are still working. Quit and stop them?",
    ]);
  });

  it("#4124: a restart for an update asks about a working own bot as ever, and nothing about the background ones", () => {
    expect(quitAsk(null, behind(), true)).toBeNull();
    expect(quitAsk(engine({ Otto: ["idle"] }), behind(), true)).toBeNull();
    const own = engine({ Otto: ["running"] });
    const question = { message: "Otto is still working. Quit and stop it?", buttons: WORKING };
    expect(quitAsk(own, behind(), true)?.dialog).toEqual(question);
    const { ask, log } = quits({ own, background: behind() }, [1]);
    expect(ask(true)).toBe("stop");
    expect(log).toEqual([]);
  });

  it("#4124: with no background bots only a yes holds Quit for the engine", async () => {
    const question = { message: "Otto is still working. Quit and stop it?", buttons: WORKING };
    // No background engine, one the app was removed from, and one with no bots.
    for (const background of [null, behind({ Pip: ["idle"] }, { joined: false }), behind({})]) {
      expect(quitAsk(null, background)).toBeNull();
      const idle = quits({ own: engine({ Otto: ["idle"] }), background }, []);
      expect(idle.ask()).toBeUndefined();
      const working = quits({ own: engine({ Otto: ["running"] }), background }, [0, 2, 1]);
      expect([working.ask(), working.ask(), working.ask()]).toEqual(["keep", "cancel", "cancel"]);
      expect(working.shown).toEqual([question, question, question]);
      expect(working.log).toEqual([]);
      await decided();
      expect(working.log).toEqual(["quit: stop"]);
    }
  });

  it("#7388: with no window or background bots, Quit asks again about a bot that started meanwhile", async () => {
    const now = { own: engine({ Otto: ["running"], Ada: ["idle"] }), background: null };
    const { ask, shown, log } = quits(now, [1, 2], {
      during: {
        1: () => {
          now.own = engine({ Otto: ["running"], Ada: ["running"] });
        },
      },
    });
    expect(ask()).toBe("cancel");
    expect(shown).toHaveLength(1);
    await decided();
    expect(shown.map(({ message }) => message)).toEqual([
      "Otto is still working. Quit and stop it?",
      "2 bots are still working. Quit and stop them?",
    ]);
    expect(log).toEqual(["cancel"]);
  });

  it("#4124: Keep working and Cancel are no quit; Quit and stop is held, then the app quits", async () => {
    const now = { own: engine({ Otto: ["running"] }), background: behind() };
    const { ask, log, shown } = quits(now, [0, 2, 1]);
    expect(ask()).toBe("keep");
    expect(ask()).toBe("cancel");
    // Held, until what was asked is known to be so still.
    expect(ask()).toBe("cancel");
    expect(log).toEqual([]);
    await decided();
    expect(log).toEqual(["quit: stop"]);
    expect(shown).toHaveLength(3);
  });

  it("#4124: a second quit while the question is up, or while its answer is held, asks nothing more", async () => {
    const second: unknown[] = [];
    const up = () => void second.push(ask());
    const now = { own: engine({ Otto: ["running"] }), background: behind() };
    const { ask, log, shown } = quits(now, [2, 1], { up });
    expect(ask()).toBe("cancel");
    expect(second).toEqual(["cancel"]);
    expect(shown).toHaveLength(1);
    // Answered, the next quit asks again.
    ask();
    expect(ask()).toBe("cancel");
    await decided();
    expect(shown).toHaveLength(2);
    expect(log).toEqual(["quit: stop"]);
  });

  it("#4124: a bot that starts working while the question is up is asked about before it is stopped", async () => {
    const now = { own: engine({ Otto: ["running"], Ada: ["idle"] }), background: behind() };
    const starts = (tasks: Record<string, TaskStatus[]>) => () => void (now.own = engine(tasks));
    const during = {
      1: starts({ Otto: ["idle"], Ada: ["running"] }),
      2: starts({ Otto: ["idle"], Ada: ["idle"] }),
    };
    const { ask, log, shown } = quits(now, [1, 1], { during });
    ask();
    await decided();
    expect(shown.map(({ message }) => message)).toEqual([
      "Otto is still working. Quit and stop it?",
      "Ada is still working. Quit and stop it?",
    ]);
    // Ada finished meanwhile: the quit stops no bot at work, so it goes ahead.
    expect(log).toEqual(["quit: stop"]);
  });

  it("#4124: background bots that stop answering while the question is up are no longer said to keep working", async () => {
    const now = { own: engine({ Otto: ["running"] }), background: behind() };
    const during = { 1: () => void (now.background = behind({}, { answering: false })) };
    const { ask, log, shown } = quits(now, [1, 0], { during });
    ask();
    await decided();
    expect(shown.map(({ detail }) => detail)).toEqual([ONLY, STOPS]);
    // Asked again, the person stays.
    expect(log).toEqual(["keep"]);
    ask();
    expect(shown).toHaveLength(3);
  });

  it("#4124: background bots that answer again while the question is up need no second question", async () => {
    const now = {
      own: engine({ Otto: ["running"] }),
      background: behind({}, { answering: false }),
    };
    const during = { 1: () => void (now.background = behind()) };
    const { ask, log, shown } = quits(now, [1], { during });
    ask();
    await decided();
    expect(shown).toHaveLength(1);
    expect(log).toEqual(["quit: stop"]);
  });

  const LOST = new Map([["t1", "Ada's main task"]]);
  const MESSAGE = "Some of your words can't be kept. Quit and lose them?";

  it("#7096: Quit names a waiting recording once, with words or a busy bot in the same question", () => {
    const key = "recording engine:desk|agent:Otto:main";
    const state = {
      ...initialState,
      ...engine({ Otto: ["idle"] }),
      connection: { ...initialState.connection, gatewayId: "desk" },
    };
    const lost = lostWords([key], state);
    const { ask, shown } = quits({ own: null, background: null, lost }, [1]);
    expect(ask()).toBe("cancel");
    expect(shown).toEqual([
      {
        message: "A recording is waiting in Otto's chat. Quit and lose it?",
        buttons: ["Quit anyway", "Cancel"],
      },
    ]);
    expect(ask(true)).toBeUndefined();
    const both = new Map([...LOST, ...lost]);
    const busy = engine({ Otto: ["running"] });
    for (const own of [null, busy]) {
      const detail = quitAsk(own, null, false, both)!.dialog.detail!;
      expect(detail).toContain("They're in Ada's main task.");
      expect(detail).toContain("A recording is waiting in Otto's chat.");
      expect(quitAsk(own, null, true, both)).toEqual(quitAsk(own, null, true, LOST));
    }
    expect(quitAsk(null, null, false, lostWords([key], null))?.dialog.message).toBe(
      "A recording is waiting. Quit and lose it?",
    );
  });

  it("#6988: words that can't be kept are asked about in one question, beside a bot at work's own", () => {
    const own = engine({ Otto: ["running"] });
    const idle = engine({ Otto: ["idle"] });
    const place = "They're in Ada's main task.";
    const also = `You'd also lose words that can't be kept. ${place}`;
    for (const update of [false, true]) {
      // With background bots too: such a quit says nothing of them, as before.
      expect(quitAsk(idle, behind(), update, LOST)?.dialog).toEqual({
        ...{ message: MESSAGE, detail: place, buttons: ["Quit anyway", "Cancel"] },
      });
      const message = "Otto is still working. Quit and stop it?";
      expect(quitAsk(own, null, update, LOST)?.dialog).toEqual({
        ...{ message, detail: also, buttons: WORKING },
      });
      expect(quitAsk(idle, behind(), update, new Map())).toBeNull();
    }
    expect(quitAsk(own, behind(), false, LOST)?.dialog.detail).toBe(`${also} ${ONLY}`);
  });

  it("#6988: Cancel stays with the window as it is, and Quit anyway quits, asked once", async () => {
    const { ask, log, shown } = quits({ own: null, background: null, lost: LOST }, [1, 0]);
    expect(ask()).toBe("cancel");
    expect(ask()).toBe("cancel");
    expect(log).toEqual([]);
    await decided();
    expect(log).toEqual(["quit: stop"]);
    expect(shown).toHaveLength(2);
  });

  it("#6988: Restart to Update goes on with the yes itself, and Cancel ends it", async () => {
    for (const own of [null, engine({ Otto: ["running"] })]) {
      const { ask, log } = quits({ own, background: null, lost: LOST }, own ? [1, 2] : [0, 1]);
      expect(ask(true)).toBe("stop");
      expect(ask(true)).toBe("cancel");
      await decided();
      // No plain quit in its place.
      expect(log).toEqual([]);
    }
  });

  it("#6988: words that can't be kept since the question are asked about too, and fewer aren't", async () => {
    const now = { own: engine({ Otto: ["running"] }), background: behind(), lost: LOST };
    const during = {
      1: () => void (now.lost = new Map([...LOST, ["t2", "New bot"]])),
      2: () => void Object.assign(now, { own: engine({ Otto: ["idle"] }), lost: LOST }),
    };
    const { ask, log, shown } = quits(now, [1, 1], { during });
    ask();
    await decided();
    expect(shown.map(({ detail }) => detail!.split(". ")[1])).toEqual([
      "They're in Ada's main task",
      "They're in Ada's main task and New bot",
    ]);
    expect(log).toEqual(["quit: stop"]);
  });

  /** The app's quits with each question on the window: `answers` are the ones that still stand. */
  function onWindow(now: { own: Engine | null; background: Background }) {
    const log: string[] = [];
    const shown: string[] = [];
    const answers: ((answer: number) => void)[] = [];
    const ask = quitAsker({
      now: () => now,
      show({ message }) {
        shown.push(message);
        return new Promise<number>((resolve) => answers.push(resolve));
      },
      caughtUp: async () => {},
      quit: () => void log.push(`quit: ${ask()}`),
      stayed: (answer) => void log.push(answer),
    });
    const answer = (given: number) => {
      answers.shift()!(given);
      return decided();
    };
    return { ask, answer, log, shown };
  }

  it.each([
    [0, "keep"],
    [1, "quit: stop"],
    [2, "cancel"],
  ])(
    "#6308: a question on the window holds the quit until its answer, and a second quit asks nothing (%s: %s)",
    async (given, becomes) => {
      const { ask, answer, log, shown } = onWindow({
        own: engine({ Otto: ["running"] }),
        background: null,
      });
      expect([ask(), ask()]).toEqual(["cancel", "cancel"]);
      await decided();
      expect([shown.length, log]).toEqual([1, []]);
      await answer(given);
      expect([shown.length, log]).toEqual([1, [becomes]]);
    },
  );

  it.each([
    [0, "keep"],
    [1, "quit: stop"],
    [2, "cancel"],
  ])(
    "#6308: with the run over while its question stands, the answer does what it says (%s: %s)",
    async (given, becomes) => {
      const now = { own: engine({ Otto: ["running"] }), background: null };
      const { ask, answer, log, shown } = onWindow(now);
      ask();
      now.own = engine({ Otto: ["idle"] });
      await answer(given);
      expect([shown.length, log]).toEqual([1, [becomes]]);
    },
  );

  it("#6308: a bot that starts working while the question stands on the window is asked about before it is stopped", async () => {
    const now = { own: engine({ Otto: ["running"], Ada: ["idle"] }), background: null };
    const { ask, answer, log, shown } = onWindow(now);
    ask();
    now.own = engine({ Otto: ["idle"], Ada: ["running"] });
    await answer(1);
    expect(log).toEqual([]);
    expect(shown).toEqual([
      "Otto is still working. Quit and stop it?",
      "Ada is still working. Quit and stop it?",
    ]);
    await answer(2);
    expect(log).toEqual(["cancel"]);
  });

  it("#4124: a held quit waits for each engine's answer, and never past its limit", async () => {
    const engine = (
      status: "connected" | "reconnecting",
      readNow: () => Promise<unknown> | null,
    ) => {
      const { connection } = initialState;
      const store = createStore({ ...initialState, connection: { ...connection, status } });
      return { store, readNow };
    };
    const answer = Promise.withResolvers<void>();
    // Its connection is closing: no read goes on it, though it says connected a moment longer.
    const closing = engine("connected", () => null);
    let done = false;
    const held = caughtUp(
      [engine("connected", () => answer.promise), engine("reconnecting", () => null), closing],
      60_000,
    );
    void held.then(() => (done = true));
    await decided();
    answer.reject(new Error("gone"));
    await decided();
    expect(done).toBe(false);
    closing.store.set({
      ...initialState,
      connection: { ...initialState.connection, status: "reconnecting" },
    });
    expect(await held).toBe(false);
    expect(await caughtUp([engine("connected", () => new Promise(() => {}))], 1)).toBe(false);
  });

  it("#9097: a restart waits for an engine that cut the connection during a long question, up to its limit", async () => {
    vi.useFakeTimers();
    onTestFinished(() => void vi.useRealTimers());
    const pause = vi.fn(async () => true);
    const started = performance.now();
    const back = (ms: number) => async () => performance.now() - started >= ms;
    const after = async (answer: Promise<boolean>) => {
      await vi.runAllTimersAsync();
      return [await answer, performance.now() - started];
    };
    expect(await after(pausedAndRead(pause, back(12_000), 60_000))).toEqual([true, 12_000]);
    expect(await after(pausedAndRead(pause, back(Infinity), 60_000))).toEqual([false, 72_000]);
    // An engine started again meanwhile holds no pause of the last one's.
    expect(pause.mock.calls.length).toBeGreaterThan(200);
  });

  it("#9097: an engine that is gone, or doesn't confirm the pause, isn't waited for", async () => {
    vi.useFakeTimers();
    onTestFinished(() => void vi.useRealTimers());
    const { connection } = initialState;
    const store = createStore({
      ...initialState,
      connection: { ...connection, status: "reconnecting" as const },
    });
    const read = vi.fn(() => caughtUp([{ store, readNow: () => null }], 60_000));
    // No timer runs here: each answer comes at once, as an ordinary quit's does.
    expect(await read()).toBe(false);
    expect(await pausedAndRead(async () => undefined, read, 60_000)).toBe(false);
    expect(read).toHaveBeenCalledTimes(2);
    expect(await pausedAndRead(async () => false, read, 60_000)).toBe(false);
    expect(read).toHaveBeenCalledTimes(2);
  });
});

describe("the menu bar while bots also run in the background on this Mac", () => {
  const last = (
    ...of: Parameters<typeof menuBarOf> extends [string, ...infer Rest] ? Rest : never
  ) => {
    const line = menuBarOf("darwin", ...of)?.lines.at(-1);
    return line && "label" in line ? line.label : line;
  };
  const NOTIFICATIONS = "Quit and stop notifications on this Mac";
  const BOTS = "Quit and stop bots on this Mac";

  it("#4760: the last line says what quitting does, with no question asked before it", () => {
    const idle = engine({ Otto: ["idle"] });
    for (const own of [null, idle]) {
      expect(last(own, behind())).toBe(NOTIFICATIONS);
      expect(last(own, behind({}, { answering: false }))).toBe(NOTIFICATIONS);
      // Removed there, or no bots there: it notifies of nothing.
      expect(last(own, behind({}, { joined: false }))).toBe("Quit Clawtrate");
      expect(last(own, behind({}))).toBe("Quit Clawtrate");
    }
    expect(last(engine({ Otto: ["running"] }), behind())).toBe(BOTS);
    // With no background engine, as before.
    expect(last(idle, null)).toBe(BOTS);
  });

  it("#4124: with only background bots the app stays in the menu bar, and shows their work", () => {
    const background = behind({ Pip: ["running"], Ada: ["waiting"] });
    expect(worksWithoutWindow("darwin", background.client.state)).toBe(true);
    const bar = menuBarOf("darwin", null, background);
    expect(bar?.count).toBe("1");
    expect(bar?.lines.slice(0, 2)).toMatchObject([
      { label: "Ada needs you", action: { gatewayId: "behind", botId: "Ada" } },
      { label: "1 bot working on this Mac" },
    ]);
    for (const platform of ["win32", "linux"])
      expect(menuBarOf(platform, null, background)).toBeNull();
  });

  it("#4124: the count is of both sides' bots, and of none an engine that isn't answering had", () => {
    const own = engine({ Otto: ["running"] });
    const work = { Pip: ["running"], Ada: ["running"] } satisfies Record<string, TaskStatus[]>;
    expect(menuBarOf("darwin", own, behind(work))?.count).toBe("3");
    expect(menuBarOf("darwin", own, behind(work, { answering: false }))?.count).toBe("1");
    expect(menuBarOf("darwin", null, behind(work, { answering: false }))?.lines[0]).toEqual({
      kind: "state",
      label: "No bots working right now",
    });
  });
});

describe("the main process's own part of a quit", () => {
  const main = readFileSync(new URL("../src/main/index.ts", import.meta.url), "utf8");
  const part = (from: string, to: string) => {
    const start = main.indexOf(from);
    expect(start).toBeGreaterThan(-1);
    return main.slice(start, main.indexOf(to, start));
  };

  it("#4124: every quit asks in one place, and shutting the Mac down asks nothing, even while a quit is held", () => {
    // The shortcut, the Dock, the app's menu and the menu bar's Quit all end in `before-quit`.
    // Restart to Update, the update from the chat (#9097) and the move to Applications (#5730) ask
    // there too, before they quit, and on Windows the window as it closes.
    expect(main.match(/confirmQuit\(/g)).toHaveLength(4);
    expect(part('app.on("before-quit", (event)', "\n});")).toContain(
      "const choice = confirmQuit();",
    );
    expect(main.replace(/\s+/g, " ")).toContain(
      "const updateQuestion = () => updateRestartQuestion( () => pageHere()?.recording ?? null, () => thisMac?.state ?? null, confirmQuit, askQuit.losses, pageEdits, askQuit, );",
    );
    expect(main).toContain("updates.askRestart(id, seen, updateQuestion())");
    expect(part("const updateMenu = menuUpdates(", "\n  });")).toContain(
      "question: updateQuestion,",
    );
    expect(part("const mac = thisMacUpdate(", "\n    });")).toContain("question: updateQuestion,");
    const move = part("const moveHost =", "\n};");
    // Shutting the Mac down, it asks nothing and moves nothing, and opens nothing after it.
    expect(move.replace(/\s+/g, " ")).toContain(
      'const check = restartQuestion( () => thisMac?.state ?? null, (edits) => confirmQuit("move", edits), () => askQuit.losses("move"), pageEdits, );',
    );
    expect(move).toMatch(
      /mayGo\(asks\) \{\s+if \(quitting \|\| endingSession\) return false;\s+const choice = check\(asks\);/,
    );
    expect(move).toContain("if (!endingSession) openAfterQuit(");
    // What has asked already quits in one place, where `before-quit` asks no more.
    for (const quits of [move, part("function restartForThisMac(", "\n}")]) {
      expect(quits).toContain("quitNow();");
      expect(quits).not.toMatch(/app\.quit\(|quitting = /);
    }
    expect(part("function quitNow(", "\n}")).toMatch(/quitting = true;[^}]+app\.quit\(\);/);
    const confirm = part("function confirmQuit(", "\n}");
    expect(confirm.indexOf("endingSession) return;")).toBeLessThan(confirm.indexOf("askQuit("));
    expect(confirm).toContain("endingSession) return;");
    expect(part("const askQuit", "\n});")).toContain("show: showQuit,");
    const show = part("function showQuit(", "\n}");
    expect(show).toContain("if (quitting || endingSession) return quit;");
    expect(show.indexOf("return quit;")).toBeLessThan(show.indexOf("dialog"));
  });

  it("#5730: the move's small window closing doesn't quit a start that goes on, nor does one of Clawtrate's own come beside it", () => {
    expect(part('app.on("window-all-closed", () => {\n  // The move', "\n});")).toMatch(
      /if \(askingToMove\) return;[^}]+app\.quit\(\)/,
    );
    expect(part("askingToMove = true;", "askingToMove = false;")).toContain("await askAtStart(");
    const move = part("const moveHost =", "\n};");
    expect(move).toMatch(/moving\(\) \{[^}]+if \(window\) return;/);
  });

  it("#4124: Keep working closes the window as the last close does, also when asked again", () => {
    expect(part("function confirmQuit(", "\n}")).toContain(
      'if (choice === "keep") window?.close();',
    );
    expect(part("const askQuit", "\n});")).toContain('if (choice === "keep") window?.close();');
  });

  it("#9097: every restart for an update, from the chat, the menu or Settings, waits for a lost connection, and an ordinary quit doesn't", () => {
    const pause = part("pauseRuns: async (on, startsOnly", "\n    },").replace(/\s+/g, " ");
    expect(pause).toContain(
      'pausedAndRead( pause, () => caughtUp([local]), afterQuestion && process.platform === "darwin" ? LINK_BACK_MS : 0, () => afterQuestion === true && askQuit.overtaken(), )',
    );
    expect(main.match(/pausedAndRead\(/g)).toHaveLength(1);
    expect(part("const askQuit", "\n});")).toContain("return caughtUp([");
  });

  it("#4760: after an update that installed with no window, an app that was in the Dock stays there, with or without bots here", () => {
    expect(part("const next = afterLoginStart(", ");\n")).toMatch(
      /^const next = afterLoginStart\(\s+openAsked !== null,\s+cameBack === "dock" \|\| /,
    );
  });

  it("#4124: the app opened on the background bots stays for them, at login too", () => {
    expect(part("function menuState()", "\n}")).toContain("inBackground()?.client.state");
    expect(part("const next = afterLoginStart(", ");\n")).toContain("menuState()");
    expect(main).toContain("if (thisMac || backgroundEngine?.engine) {");
  });
});

describe("#6835: Take control in the menu bar", () => {
  /** Otto's first task has this Mac, on a connection that may take control of it. */
  function using(task: Partial<Task> = {}, connection: object = {}) {
    const state = engine({ Otto: ["running"], Pip: ["running"] });
    Object.assign(state.connection, { scopes: ["read", "operate", "owner"], ...connection });
    Object.assign(state.tasksByBot.Otto![0]!, { usesMac: true, ...task });
    return state;
  }

  it("#6835: it is offered only while a bot has this Mac, and says what the bot's task says", () => {
    expect(words(using())?.control).toEqual({ paused: false });
    expect(words(using({ macPaused: true }))?.control).toEqual({ paused: true });
    const without = using({ macPaused: true });
    delete without.tasksByBot.Otto![0]!.usesMac;
    expect(words(without)).not.toHaveProperty("control");
  });

  it.each([
    ["without the owner's scope", { scopes: ["read", "operate", "manage"] }],
    ["where the Mac can't be watched", { macAccessOnly: true }],
    ["on a screen that is only watched", { virtualScreen: true }],
    ["once the engine is gone", { status: "disconnected" }],
  ])(
    "#6835: who can't press it in the computer view isn't offered it here: %s",
    (_, connection) => {
      expect(words(using({}, connection))).not.toHaveProperty("control");
    },
  );

  it("#6835: a background bot's use of the Mac offers none, as its computer view doesn't", () => {
    const bar = menuBarOf("darwin", engine({}), { client: { state: using() }, joined: true });
    expect(bar).not.toBeNull();
    expect(bar).not.toHaveProperty("control");
  });

  it("#6835: one line under the bot's name takes control and, in the same place, gives it back", () => {
    const press = vi.fn();
    const stop = vi.fn();
    const bot = { kind: "bot", name: "Otto", stop } as const;
    const lines = (paused: boolean, actor: Parameters<typeof computerMenuTemplate>[0] = bot) =>
      computerMenuTemplate(actor, [], { paused, press }) as { label: string; click?(): void }[];
    expect(lines(false).map(({ label }) => label)).toEqual([
      "Otto is using this Mac",
      "Take control",
      "Stop computer use",
    ]);
    expect(lines(true).map(({ label }) => label)).toEqual([
      "Otto is paused on this Mac",
      "Watching",
      "Stop computer use",
    ]);
    lines(false)[1]!.click!();
    lines(true)[1]!.click!();
    expect(press.mock.calls).toEqual([[true], [false]]);
    // A paired device at the Mac isn't a bot to take it from.
    const desk = { kind: "controlling", name: "Desk", stop } as const;
    expect(lines(false, desk).map(({ label }) => label)).toEqual([
      "Desk is controlling this Mac",
      "Stop computer use",
    ]);
    expect(stop).not.toHaveBeenCalled();
  });
});

it("#4626: while a bot waits for the person, the Mac's menu says so and keeps Stop", () => {
  const stop = vi.fn();
  const waiting = { kind: "bot", name: "Otto", waiting: true, stop } as const;
  expect(computerMenuTemplate(waiting, [])).toEqual([
    { label: "Waiting while you use the Mac", enabled: false },
    { label: "Stop computer use", click: stop },
  ]);
});

it("#7301: Quit asks about entries held only in memory, even with no bot running", () => {
  expect(quitAsk(null, null, false, undefined, 1)?.dialog).toEqual({
    message: "Quit and lose 1 unsaved app entry?",
    buttons: ["Keep working", "Quit anyway", "Cancel"],
  });
  expect(quitAsk(engine({ Otto: ["running"] }), null, false, undefined, 2)?.dialog).toMatchObject({
    message: "Otto is still working. Quit and stop it?",
    detail: "Quitting now will lose 2 unsaved app entries.",
  });
  expect(quitAsk(null, null, false, undefined, 0)).toBeNull();
  // Words and an entry together are one question, and none of them goes unsaid.
  const words = new Map([["t1", "Ada's main task"]]);
  expect(quitAsk(null, null, false, words, 1)).toMatchObject({
    loses: ["t1"],
    entries: 1,
    dialog: {
      message: "Some of your words can't be kept. Quit and lose them?",
      detail: "They're in Ada's main task. Quitting now will lose 1 unsaved app entry.",
    },
  });
});

it("#7988: Quit names entries, edited pages and unsent attachments together and checks again before stopping a bot", async () => {
  const now = {
    own: engine({ Otto: ["running"] }),
    background: null,
    entries: 1,
    edits: { pages: 2, files: 1 },
  };
  const { ask, shown, log } = quits(now, [1, 2], {
    during: { 1: () => (now.edits = { pages: 1, files: 2 }) },
  });
  expect(ask()).toBe("cancel");
  await decided();
  expect(shown.map(({ detail }) => detail)).toEqual([
    "Quitting now will lose 1 unsaved app entry, 1 unsent attachment and changes on 2 pages.",
    "Quitting now will lose 1 unsaved app entry, 2 unsent attachments and changes on 1 page.",
  ]);
  expect(log).toEqual(["cancel"]);
});

it.each([
  ["words", { lost: new Map([["t1", "Ada's main task"]]) }],
  ["a recording", { lost: new Map([["recording engine:desk|one", "A recording is waiting."]]) }],
  ["pages and attachments", { edits: { pages: 2, files: 1 } }],
  ["another computer's update", { computers: { engineUpdate: { phase: "waiting" as const } } }],
])(
  "#9443: a quit that would lose %s has Cancel last, and each button gives its own answer",
  async (_, more) => {
    const now = { own: null, background: null, ...more };
    // A question taken away has no button: that is Cancel too.
    for (const [answer, becomes] of [
      [0, "quit: stop"],
      [1, "cancel"],
      [2, "cancel"],
      [-1, "cancel"],
    ] as const) {
      const log: string[] = [];
      const shown: string[][] = [];
      const ask = quitAsker({
        now: () => now,
        show: (dialog) => (shown.push(dialog.buttons), Promise.resolve(answer)),
        caughtUp: async () => {},
        quit: () => void log.push(`quit: ${ask()}`),
        stayed: (stays) => void log.push(stays),
      });
      expect(ask()).toBe("cancel");
      await decided();
      expect(shown).toEqual([["Quit anyway", "Cancel"]]);
      expect(log).toEqual([becomes]);
    }
  },
);

it("#7988: Restart only asks again for work the window did not name", () => {
  const now = { own: null, background: null, edits: { pages: 1, files: 0 } };
  const { ask, shown } = quits(now, [0]);
  const restart = restartQuestion(
    () => null,
    (edits) => ask(true, edits),
    ask.losses,
    () => now.edits,
  );
  expect(restart()).toBeUndefined();
  expect(shown).toHaveLength(0);
  now.edits = { pages: 1, files: 1 };
  const hide = vi.fn();
  expect(restart(hide)).toBe("again");
  expect(restart(hide)).toBeUndefined();
  expect(hide).toHaveBeenCalledTimes(1);
  expect(shown.map(({ message }) => message)).toEqual([
    "Quit and lose 1 unsent attachment and changes on 1 page?",
  ]);
});

it.each([
  ["a quit", false],
  ["Restart", true],
])(
  "#8609: when the question of %s fails it is Cancel, and the next one asks again",
  async (_, update) => {
    const show = vi.fn(() => Promise.reject(new Error("no dialog")));
    const stayed = vi.fn();
    const quit = vi.fn();
    const own = engine({ Otto: ["running"] });
    const ask = quitAsker({
      now: () => ({ own, background: null }),
      ...{ show, stayed, quit, caughtUp: async () => {} },
    });
    for (const times of [1, 2]) {
      const answer = ask(update);
      if (update) expect(await answer).toBe("cancel");
      else await vi.waitFor(() => expect(stayed).toHaveBeenCalledTimes(times));
      expect(show).toHaveBeenCalledTimes(times);
    }
    expect(quit).not.toHaveBeenCalled();
  },
);

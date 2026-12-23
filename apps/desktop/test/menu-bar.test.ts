import { createStore, initialState, type Task, type TaskStatus } from "@clawtrate/core";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { addedOnceFile } from "../src/main/login-item.ts";
import {
  caughtUp,
  computerMenuTemplate,
  menuBarOf,
  quitAsk,
  quitAsker,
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
const KEEPS = `Your bots keep working. ${STOPS}`;
const ONLY = `On this Mac, only bots that run in the background keep working. ${STOPS}`;
const FIRST = ["Keep in menu bar", "Quit", "Cancel"];
const WORKING = ["Keep working", "Quit and stop", "Cancel"];

/**
 * The app's quits, with no app and no dialog: `answers` are the presses, in order. What `during`
 * does happens while the question of that number is up, and is known here only once caught up. `up`
 * runs in the app itself while one is up, as a second quit does.
 */
function quits(
  now: { own: Engine | null; background: Background },
  answers: number[],
  {
    during = {},
    asked = false,
    up,
  }: { during?: Record<number, () => void>; asked?: boolean; up?: () => void } = {},
) {
  const log: string[] = [];
  const shown: QuitDialog[] = [];
  let marked = asked;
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
    asked: { added: () => marked, mark: () => (log.push("kept"), (marked = true)) },
    quit: () => void log.push(`quit: ${ask()}`),
    stayed: (answer) => void log.push(answer),
  });
  return { ask, log, shown, isAsked: () => marked };
}
/** Once a held quit has been decided. */
const decided = () => new Promise((resolve) => setImmediate(resolve));

describe("quitting while bots also run in the background on this Mac", () => {
  it.each([
    ["background bots only", null, behind(), "Quit Clawtrate?", KEEPS, FIRST],
    ["an own engine with no bots", engine({}), behind(), "Quit Clawtrate?", KEEPS, FIRST],
    [
      "both, no own bot working",
      engine({ Otto: ["idle"] }),
      behind(),
      "Quit Clawtrate?",
      ONLY,
      FIRST,
    ],
    [
      "both, an own bot working",
      engine({ Otto: ["running"] }),
      behind(),
      "Otto is still working. Quit and stop it?",
      ONLY,
      WORKING,
    ],
    [
      "background bots only, not answering",
      null,
      behind({}, { answering: false }),
      "Quit Clawtrate?",
      STOPS,
      FIRST,
    ],
    [
      "both, not answering, two own bots working",
      engine({ Otto: ["running"], Ada: ["running"] }),
      behind({}, { answering: false }),
      "2 bots are still working. Quit and stop them?",
      STOPS,
      WORKING,
    ],
  ] as const)("#4124: the first quit asks, word for word: %s", (_, own, background, ...words) => {
    const [message, detail, buttons] = words;
    expect(quitAsk(own, background, false)?.dialog).toEqual({ message, detail, buttons });
  });

  it("#4124: once asked, only a working bot of the app's own is asked about, every time", () => {
    expect(quitAsk(null, behind(), true)).toBeNull();
    expect(quitAsk(engine({ Otto: ["idle"] }), behind(), true)).toBeNull();
    expect(quitAsk(engine({ Otto: ["running"] }), behind(), true)?.dialog).toEqual({
      message: "Otto is still working. Quit and stop it?",
      detail: ONLY,
      buttons: WORKING,
    });
  });

  it("#4124: a restart for an update asks about a working own bot as ever, and nothing about the background ones", () => {
    expect(quitAsk(null, behind(), false, true)).toBeNull();
    expect(quitAsk(engine({ Otto: ["idle"] }), behind(), false, true)).toBeNull();
    const own = engine({ Otto: ["running"] });
    const question = { message: "Otto is still working. Quit and stop it?", buttons: WORKING };
    expect(quitAsk(own, behind(), false, true)?.dialog).toEqual(question);
    const { ask, log } = quits({ own, background: behind() }, [1]);
    expect(ask(true)).toBe("stop");
    expect(log).toEqual([]);
  });

  it("#4124: with no background bots quitting is as before: at once, and nothing is kept", () => {
    const question = { message: "Otto is still working. Quit and stop it?", buttons: WORKING };
    // No background engine, one the app was removed from, and one with no bots.
    for (const background of [null, behind({ Pip: ["idle"] }, { joined: false }), behind({})]) {
      expect(quitAsk(null, background, false)).toBeNull();
      const idle = quits({ own: engine({ Otto: ["idle"] }), background }, []);
      expect(idle.ask()).toBeUndefined();
      const working = quits({ own: engine({ Otto: ["running"] }), background }, [0, 2, 1]);
      expect([working.ask(), working.ask(), working.ask()]).toEqual(["keep", "cancel", "stop"]);
      expect(working.shown).toEqual([question, question, question]);
      expect(working.log).toEqual([]);
    }
  });

  it("#4124: Keep in menu bar and Cancel leave it unasked; Quit is kept, then the app quits", async () => {
    const { ask, log, shown, isAsked } = quits({ own: null, background: behind() }, [0, 2, 1]);
    expect(ask()).toBe("keep");
    expect(ask()).toBe("cancel");
    expect(isAsked()).toBe(false);
    // Held, until what was asked is known to be so still.
    expect(ask()).toBe("cancel");
    expect(log).toEqual([]);
    await decided();
    expect(log).toEqual(["kept", "quit: stop"]);
    expect(shown).toHaveLength(3);
  });

  it("#4124: Quit and stop with the same words about the background bots counts as asked too", async () => {
    const own = engine({ Otto: ["running"] });
    const { ask, log } = quits({ own, background: behind() }, [1]);
    ask();
    await decided();
    expect(log).toEqual(["kept", "quit: stop"]);
  });

  it("#4124: that it asked outlives the app, in its data folder", async () => {
    const path = join(tempDir("quit-"), "quit-asked");
    const start = () =>
      quitAsker({
        now: () => ({ own: null, background: behind() }),
        show: () => 1,
        caughtUp: async () => {},
        asked: addedOnceFile(path),
        quit: () => {},
        stayed: () => {},
      });
    expect(start()()).toBe("cancel");
    await decided();
    expect(start()()).toBeUndefined();
  });

  it("#4124: a second quit while the question is up, or while its Quit is held, asks nothing more", async () => {
    const second: unknown[] = [];
    const up = () => void second.push(ask());
    const { ask, log, shown } = quits({ own: null, background: behind() }, [2, 1], { up });
    expect(ask()).toBe("cancel");
    expect(second).toEqual(["cancel"]);
    expect(shown).toHaveLength(1);
    // Answered, the next quit asks again.
    ask();
    expect(ask()).toBe("cancel");
    await decided();
    expect(shown).toHaveLength(2);
    expect(log).toEqual(["kept", "quit: stop"]);
  });

  it("#4124: a bot that starts working while the question is up is asked about before it is stopped", async () => {
    const now = { own: engine({ Otto: ["idle"], Ada: ["idle"] }), background: behind() };
    const starts = (tasks: Record<string, TaskStatus[]>) => () => void (now.own = engine(tasks));
    const during = {
      1: starts({ Otto: ["running"], Ada: ["idle"] }),
      2: starts({ Otto: ["idle"], Ada: ["running"] }),
      3: starts({ Otto: ["idle"], Ada: ["idle"] }),
    };
    const { ask, log, shown } = quits(now, [1, 1, 1], { during });
    ask();
    await decided();
    expect(shown.map(({ message }) => message)).toEqual([
      "Quit Clawtrate?",
      "Otto is still working. Quit and stop it?",
      "Ada is still working. Quit and stop it?",
    ]);
    // Ada finished meanwhile: nothing it said is untrue, so it quits.
    expect(log).toEqual(["kept", "quit: stop"]);
  });

  it("#4124: background bots that stop answering while the question is up are no longer said to keep working", async () => {
    for (const asked of [false, true]) {
      const now = { own: engine({ Otto: ["running"] }), background: behind() };
      const during = { 1: () => void (now.background = behind({}, { answering: false })) };
      const { ask, log, shown } = quits(now, [1, 0], { during, asked });
      ask();
      await decided();
      expect(shown.map(({ detail }) => detail)).toEqual([ONLY, STOPS]);
      // Asked again, the person stays.
      expect(log).toEqual(["keep"]);
      ask();
      expect(shown).toHaveLength(3);
    }
  });

  it("#4124: background bots that answer again while the question is up need no second question", async () => {
    const now = { own: null, background: behind({}, { answering: false }) };
    const during = { 1: () => void (now.background = behind()) };
    const { ask, log, shown } = quits(now, [1], { during });
    ask();
    await decided();
    expect(shown).toHaveLength(1);
    expect(log).toEqual(["kept", "quit: stop"]);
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
    await held;
    await caughtUp([engine("connected", () => new Promise(() => {}))], 1);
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

  it("#4124: the last line says what quitting does, before and after it was asked", () => {
    const idle = engine({ Otto: ["idle"] });
    const working = engine({ Otto: ["running"] });
    for (const own of [null, idle]) {
      expect(last(own, behind(), false)).toBe("Quit Clawtrate");
      expect(last(own, behind(), true)).toBe(NOTIFICATIONS);
      expect(last(own, behind({}, { answering: false }), true)).toBe(NOTIFICATIONS);
      // Removed there: it notifies of nothing.
      expect(last(own, behind({}, { joined: false }), true)).toBe("Quit Clawtrate");
    }
    for (const asked of [false, true]) {
      expect(last(working, behind(), asked)).toBe(BOTS);
      // With no background engine, as before.
      expect(last(idle, null, asked)).toBe(BOTS);
    }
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
    expect(main.match(/confirmQuit\(/g)).toHaveLength(3);
    expect(part('app.on("before-quit", (event)', "\n});")).toContain(
      "const choice = confirmQuit();",
    );
    expect(main).toContain("updates.restart(id, () => confirmQuit(true))");
    const confirm = part("function confirmQuit(", "\n}");
    expect(confirm.indexOf("endingSession) return;")).toBeLessThan(confirm.indexOf("askQuit("));
    expect(confirm).toContain("endingSession) return;");
    expect(part("const askQuit", "\n});")).toMatch(
      /quitting \|\| endingSession\s+\? 1\s+: dialog\.showMessageBoxSync/,
    );
  });

  it("#4124: Keep in menu bar closes the window as the last close does, also when asked again", () => {
    expect(part("function confirmQuit(", "\n}")).toContain(
      'if (choice === "keep") window?.close();',
    );
    expect(part("const askQuit", "\n});")).toContain('if (choice === "keep") window?.close();');
  });

  it("#4760: after an update that installed with no window, an app that was in the Dock stays there, with or without bots here", () => {
    expect(part("const next = afterLoginStart(", ");\n")).toMatch(
      /^const next = afterLoginStart\(\s+openAsked,\s+cameBack === "dock" \|\| /,
    );
  });

  it("#4124: the app opened on the background bots stays for them, at login too", () => {
    expect(part("function menuState()", "\n}")).toContain("inBackground()?.client.state");
    expect(part("const next = afterLoginStart(", ");\n")).toContain("menuState()");
    expect(main).toContain("if (thisMac || backgroundEngine?.engine) {");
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

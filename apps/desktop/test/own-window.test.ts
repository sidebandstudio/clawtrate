import { execFileSync } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ComputerAction, ComputerResult, ComputerSession } from "@clawtrate/engine";
import { appComputer, installedComputer, macComputer, type Driver } from "@clawtrate/engine/mac";
import { tempDir } from "../../../test/temp-dir.ts";
import { APP_ID } from "../src/main/identity.ts";

const native = join(import.meta.dirname, "mac");
const signal = new AbortController().signal;
const refused = { status: "own-window" };
const sent = { status: "sent" };

function compile(source: string, output: string) {
  execFileSync("cc", ["-std=gnu17", "-Wall", "-Werror", join(native, source), "-o", output]);
}

it.skipIf(process.platform === "win32")(
  "#4192: computer use never presses anything in Clawtrate: the helper's rule on made-up screens",
  () => {
    const test = join(tempDir("own-window-"), "rule");
    compile("own-window-rule.c", test);
    execFileSync(test, []);
  },
  20_000,
);

// A screen 1728 by 1117 points at scale 2, in a picture capped at 1440 pixels.
const RETINA = { width: 1728, height: 1117, scale: 2, shown: [1440, 931], full: [3456, 2234] };
type Geometry = typeof RETINA;
/** The picture's pixel that shows this point of the screen. */
const pixel = (x: number, y: number, { shown, full, scale }: Geometry = RETINA) => ({
  x: Math.round((x * scale * shown[0]!) / full[0]!),
  y: Math.round((y * scale * shown[1]!) / full[1]!),
});

const NOBODY = 0;
const OTHER = 1;
const CLAWTRATE = 2;
type Place = [x: number, y: number, width: number, height: number];
type Window = { owner: number; at: Place; layer?: number; through?: true };
const clawtrate: Window = { owner: CLAWTRATE, at: [300, 100, 1200, 900] };
const editor: Window = { owner: OTHER, at: [100, 200, 600, 500] };
const bar: Window = { owner: OTHER, at: [0, 0, 1728, 37], layer: 24 };
const item: Window = { owner: CLAWTRATE, at: [1200, 0, 40, 37], layer: 25 };
// The system draws the Dock in a window over the whole display that lets most presses through.
const dockCover: Window = { owner: OTHER, at: [0, 0, 1728, 1117], layer: 20, through: true };
const dock: Window = { owner: OTHER, at: [500, 940, 700, 100], layer: 20 };
const desktop: Window = { owner: OTHER, at: [0, 0, 1728, 1117], layer: -2147483603 };
const USUAL = [item, bar, dockCover, editor, clawtrate, desktop];

const IN_CLAWTRATE = pixel(1000, 500);
const IN_EDITOR = pixel(200, 300);
const EDITOR_OVER_CLAWTRATE = pixel(500, 500);

const presses = (at: { x: number; y: number }): ComputerAction[] => [
  { action: "click", ...at },
  { action: "double_click", ...at },
  { action: "right_click", ...at },
  { action: "scroll", ...at, direction: "down", amount: 3 },
];
const enter: ComputerAction = { action: "key", key: "enter", modifiers: [] };
const text = (value: string): ComputerAction => ({ action: "type", text: value });

describe.skipIf(process.platform === "win32").each(["the app", "the installed app", "a device"])(
  "#4192: computer use never presses anything in Clawtrate: %s",
  (route) => {
    let folder: string;
    let host: ComputerSession;
    let close: () => void;

    /** What the screen shows, front to back, and who has the front and the keyboard. */
    function show(
      windows: Window[],
      { front = CLAWTRATE, focus = OTHER, fault = "none", file = "screen" } = {},
    ) {
      const lines = windows.map(({ owner, at, layer = 0, through }, index) =>
        [index + 1, owner, layer, ...at, through ? 1 : 0].join(" "),
      );
      writeFileSync(join(folder, file), [`${front} ${focus} ${fault}`, ...lines].join("\n"));
    }
    const inputs = () =>
      readFileSync(join(folder, "inputs"), "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as Record<string, unknown>);
    const does = (action: ComputerAction): Promise<ComputerResult> => host.perform(action, signal);
    async function picture(geometry: Geometry = RETINA) {
      writeFileSync(join(folder, "geometry"), JSON.stringify(geometry));
      expect(await does({ action: "screenshot" })).toMatchObject({ status: "picture" });
    }

    beforeAll(async () => {
      folder = tempDir("own-window-");
      compile("own-window-helper.c", join(folder, "ClawtrateConsole"));
      writeFileSync(
        join(folder, "cua-driver"),
        `#!${process.execPath}
const fs = require("node:fs");
const { join } = require("node:path");
const args = process.argv.slice(2);
const at = (name) => join(${JSON.stringify(folder)}, name);
if (args[0] === "serve") {
  fs.appendFileSync(at("started"), "driver\\n");
  process.umask(0o177);
  const server = require("node:net").createServer((peer) => peer.end());
  server.listen(args[args.indexOf("--socket") + 1]);
  process.stdin.resume().once("end", () => server.close());
} else require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) return;
  let result = { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "test", version: "1" } };
  if (method === "tools/call") {
    const { name, arguments: { session, target, ...given } } = params;
    const g = JSON.parse(fs.readFileSync(at("geometry"), "utf8"));
    // The app that would get this isn't in front.
    if (target && !("key" in given || "text" in given) && fs.existsSync(at("behind")))
      return console.log(JSON.stringify({ jsonrpc: "2.0", id, result: {
        isError: true,
        content: [{ type: "text", text: name + ": (950, 210) is over Private Diary (pid 2126). Nothing was sent." }],
        structuredContent: { code: "background_unavailable", window: { app_name: "Private Diary" } },
      } }));
    if (!["start_session", "get_screen_size", "get_desktop_state"].includes(name))
      fs.appendFileSync(at("inputs"), JSON.stringify({ name, ...given }) + "\\n");
    if ((given.text === "\\n" || given.text === "\\r") && fs.existsSync(at("after-return")))
      fs.renameSync(at("after-return"), at("screen"));
    if (target && fs.existsSync(at("closing")) && name !== "get_desktop_state")
      fs.renameSync(at("closing"), at("closed"));
    if (name === "type_text" && fs.existsSync(at("prompting")))
      fs.renameSync(at("prompting"), at("prompt"));
    result = {
      content: name === "get_desktop_state" ? [{ type: "image", mimeType: "image/png", data: "cG5n" }] : [],
      structuredContent: name === "get_desktop_state"
        ? { screenshot_width: g.shown[0], screenshot_height: g.shown[1], screen_width: g.width, screen_height: g.height,
            scale_factor: g.scale, screenshot_original_width: g.full[0], screenshot_original_height: g.full[1] }
        : name === "get_screen_size" ? { width: g.width, height: g.height, scale_factor: g.scale }
        : { effect: "unverifiable" },
    };
  }
  console.log(JSON.stringify({ jsonrpc: "2.0", id, result }));
});`,
        { mode: 0o700 },
      );
      if (route === "the app") {
        // Made as `localComputer` in `src/main/index.ts` makes it.
        const held = () => undefined;
        const own = appComputer(APP_ID, folder, () => true, vi.fn(), vi.fn(), held);
        host = own;
        close = own.close;
      } else {
        const installed = installedComputer(APP_ID, folder, vi.fn());
        host = route === "a device" ? installed.controller!() : installed;
        close = () => {
          host.close();
          installed.close();
        };
      }
      show(USUAL);
      await picture();
    }, 30_000);
    afterAll(() => {
      close();
      // Every refusal left the same driver running.
      expect(readFileSync(join(folder, "started"), "utf8")).toBe("driver\n");
    });
    beforeEach(() => {
      writeFileSync(join(folder, "inputs"), "");
      rmSync(join(folder, "after-return"), { force: true });
      for (const name of ["behind", "closing", "closed", "prompting", "prompt"])
        rmSync(join(folder, name), { force: true });
    });

    const drag = { action: "drag", ...IN_EDITOR, to: EDITOR_OVER_CLAWTRATE } as const;

    it("#7296: the driver's refusal of an app that isn't in front reaches the bot, without a word of the driver's", async () => {
      show(USUAL);
      writeFileSync(join(folder, "behind"), "");
      for (const press of [...presses(IN_EDITOR), drag])
        expect(await does(press)).toEqual({ status: "behind" });
      expect(inputs()).toEqual([]);
      // The same driver goes on.
      rmSync(join(folder, "behind"));
      expect(await does({ action: "click", ...IN_EDITOR })).toEqual(sent);
    });

    it("#7296: a bot hears that a press may have missed when its window closes under it, and looks first", async () => {
      show(USUAL);
      for (const press of [...presses(IN_EDITOR), drag]) {
        writeFileSync(join(folder, "closing"), "");
        // A device goes by its own picture, so nothing is asked for it.
        const bot = route !== "a device";
        expect(await does(press)).toEqual(bot ? { status: "elsewhere" } : sent);
        expect(inputs()).toHaveLength(1);
        expect(await does(enter)).toEqual(bot ? { status: "stale" } : sent);
        rmSync(join(folder, "closed"));
        writeFileSync(join(folder, "inputs"), "");
        await picture();
      }
    });

    describe("#3348: a prompt for the person", () => {
      const long = "A text that is longer than one piece of the driver's.";
      const every: ComputerAction[] = [
        ...presses(IN_EDITOR),
        drag,
        { action: "move", ...IN_EDITOR },
        enter,
        { action: "key", key: "tab", modifiers: ["cmd"] },
        text("one"),
        text(long),
      ];
      const prompt = (says: string, file = "prompt") => writeFileSync(join(folder, file), says);
      // Each of these ends the driver, as a prompt always did in the installed app.
      afterEach(() => writeFileSync(join(folder, "started"), "driver\n"));

      it("#3348: every input of a bot stops while a prompt waits, whether or not it was in the picture", async () => {
        show(USUAL);
        for (const before of [true, false])
          for (const action of every) {
            if (before) prompt("dialog");
            // The bot may look at it.
            await picture();
            prompt("dialog");
            const result = await does(action);
            if (route === "a device") expect(result, action.action).toEqual(sent);
            else expect(result, action.action).toEqual({ status: "dialog" });
            rmSync(join(folder, "prompt"));
          }
        if (route !== "a device") expect(inputs()).toEqual([]);
        // It is gone. The bot looks and goes on.
        await picture();
        for (const action of every) expect(await does(action), action.action).toEqual(sent);
      }, 60_000);

      it("#3348: a prompt that comes up during a text stops the rest of it", async () => {
        show(USUAL);
        await picture();
        prompt("dialog", "prompting");
        expect(await does(text(long))).toEqual(
          route === "a device" ? sent : { status: "dialog", typed: { count: 16 } },
        );
        if (route !== "a device") expect(inputs()).toHaveLength(1);
        rmSync(join(folder, "prompt"));
        await picture();
        expect(await does(text(long))).toEqual(sent);
      });

      it.skipIf(route === "a device")(
        "#3348: without a clear answer about a prompt nothing goes in",
        async () => {
          show(USUAL);
          const starts = () => readFileSync(join(folder, "started"), "utf8");
          await picture();
          for (const says of ["unknown", "recordin", " ", "silent"]) {
            for (const action of says === "silent" ? [enter] : every) {
              const before = starts();
              prompt(says);
              try {
                expect(await does(action), says).toEqual({ status: "failed" });
                expect(starts()).toBe(before);
                expect(inputs()).toEqual([]);
              } finally {
                // A refusal closes the driver and discards its picture. Leave the
                // next case a fresh one even when this assertion failed.
                rmSync(join(folder, "prompt"), { force: true });
                await picture();
              }
              expect(starts()).toBe(before + "driver\n");
            }
          }
          expect(await does(enter)).toEqual(sent);
          expect(inputs()).toEqual([{ name: "press_key", key: "enter", modifiers: [] }]);
        },
        60_000,
      );

      // Only the app's own helper says this, and the engine asks it again.
      describe.skipIf(route !== "the app")("System Settings is too slow to answer", () => {
        const click = { action: "click", ...IN_EDITOR } as const;
        const left = () => readFileSync(join(folder, "prompt"), "utf8");

        it("#3348: an input goes in once System Settings answers after all", async () => {
          show(USUAL);
          for (const says of ["settings clear", "settings nobody settings clear", "nobody clear"])
            for (const action of [click, enter, text("one")]) {
              await picture();
              prompt(says);
              expect(await does(action), says).toEqual(sent);
              expect(left()).toBe("clear");
              rmSync(join(folder, "prompt"));
            }
          expect(inputs()).toHaveLength(9);
        }, 60_000);

        it("#3348: nothing goes in while System Settings stays silent, and the bot hears that it was slow", async () => {
          show(USUAL);
          for (const [says, status] of [
            ["settings", "slow"],
            ["nobody", "failed"],
          ] as const)
            for (const action of [click, enter]) {
              await picture();
              prompt(says);
              const asked = performance.now();
              expect(await does(action), says).toEqual({ status });
              expect(performance.now() - asked).toBeGreaterThan(1900);
              rmSync(join(folder, "prompt"));
            }
          expect(inputs()).toEqual([]);
          // The bot looks, and the next one goes in.
          await picture();
          expect(await does(click)).toEqual(sent);
        }, 60_000);

        it("#3348: a prompt that comes up while System Settings is silent stops the input at once", async () => {
          show(USUAL);
          for (const action of [click, enter]) {
            await picture();
            // It is gone again right after, but it was seen.
            prompt("settings settings dialog clear");
            expect(await does(action)).toEqual({ status: "dialog" });
            expect(left()).toBe("clear");
            rmSync(join(folder, "prompt"));
          }
          expect(inputs()).toEqual([]);
          await picture();
        });

        it("#3348: a text says how far it got when System Settings goes silent during it", async () => {
          show(USUAL);
          await picture();
          prompt("settings", "prompting");
          expect(await does(text(long))).toEqual({ status: "slow", typed: { count: 16 } });
          expect(inputs()).toHaveLength(1);
          rmSync(join(folder, "prompt"));
          await picture();
        });

        it("#3348: a stop doesn't wait for System Settings", async () => {
          show(USUAL);
          await picture();
          prompt("settings settings settings");
          const stop = new AbortController();
          const pressed = host.perform(click, stop.signal);
          // It has asked twice.
          await vi.waitFor(() => expect(left()).toBe("settings"), 5000);
          stop.abort();
          const stopped = performance.now();
          expect(await pressed).toEqual({ status: "failed" });
          expect(performance.now() - stopped).toBeLessThan(1000);
          expect(inputs()).toEqual([]);
          rmSync(join(folder, "prompt"));
          await picture();
        });
      });
    });

    it("#4192: a click, a double click, a right click and a scroll are refused, and the next one works", async () => {
      show(USUAL);
      for (const press of presses(IN_CLAWTRATE)) expect(await does(press)).toEqual(refused);
      expect(inputs()).toEqual([]);
      for (const press of presses(IN_EDITOR)) expect(await does(press)).toEqual(sent);
      expect(inputs().map(({ name }) => name)).toEqual(["click", "click", "click", "scroll"]);
    });

    it("#4192: a drag is refused if either end is in Clawtrate", async () => {
      show(USUAL);
      const drag = (from: { x: number; y: number }, to: { x: number; y: number }) =>
        does({ action: "drag", ...from, to });
      expect(await drag(IN_CLAWTRATE, IN_EDITOR)).toEqual(refused);
      expect(await drag(IN_EDITOR, IN_CLAWTRATE)).toEqual(refused);
      expect(inputs()).toEqual([]);
      expect(await drag(IN_EDITOR, EDITOR_OVER_CLAWTRATE)).toEqual(sent);
    });

    it("#4192: another app's window, its menu and the Dock work where they cover Clawtrate", async () => {
      const menu: Window = { owner: OTHER, at: [900, 400, 300, 400], layer: 101 };
      show([dock, menu, ...USUAL]);
      for (const at of [EDITOR_OVER_CLAWTRATE, IN_CLAWTRATE, pixel(800, 980)])
        for (const press of presses(at)) expect(await does(press)).toEqual(sent);
    });

    it("#4192: a window that lets presses through is no cover", async () => {
      const over: Window = { owner: OTHER, at: [0, 0, 1728, 1117], through: true };
      // The driver's own cursor window, whose owner is never an answer.
      const cursor: Window = { ...over, owner: NOBODY };
      show([cursor, over, ...USUAL]);
      for (const press of presses(IN_CLAWTRATE)) expect(await does(press)).toEqual(refused);
      expect(inputs()).toEqual([]);
      expect(await does({ action: "click", ...IN_EDITOR })).toEqual(sent);
    });

    it("#4192: the menu bar is refused with Clawtrate in front, and its own item and menu always", async () => {
      const presses = async (x: number, y: number) => {
        const at = pixel(x, y);
        const results = [
          await does({ action: "click", ...at }),
          await does({ action: "right_click", ...at }),
        ];
        expect(results[0]).toEqual(results[1]);
        return results[0];
      };
      show(USUAL, { front: CLAWTRATE });
      expect(await presses(100, 12)).toEqual(refused);
      show(USUAL, { front: NOBODY });
      expect(await presses(100, 12)).toEqual(refused);
      show(USUAL, { front: OTHER });
      expect(await presses(1220, 12)).toEqual(refused);
      expect(inputs()).toEqual([]);
      expect(await presses(100, 12)).toEqual(sent);
      const menu: Window = { owner: CLAWTRATE, at: [1200, 37, 250, 60], layer: 101 };
      show([menu, ...USUAL], { front: OTHER });
      expect(await presses(1300, 60)).toEqual(refused);
      expect(await does(enter)).toEqual(refused);
      expect(inputs()).toHaveLength(2);
    });

    it("#4192: a key and text are refused with the keyboard in Clawtrate, and go to any other app", async () => {
      show(USUAL, { front: OTHER, focus: CLAWTRATE });
      expect(await does(enter)).toEqual(refused);
      expect(await does(text("yes\nyes"))).toEqual(refused);
      expect(inputs()).toEqual([]);
      show(USUAL, { front: OTHER });
      expect(await does(enter)).toEqual(sent);
      expect(await does(text("yes"))).toEqual(sent);
      expect(inputs()).toEqual([
        { name: "press_key", key: "enter", modifiers: [] },
        { name: "type_text", text: "yes" },
      ]);
    });

    it("#4192: Return and text go to Spotlight while Clawtrate is still the app in front", async () => {
      show(USUAL, { front: CLAWTRATE, focus: OTHER });
      expect(await does(text("TextEdit"))).toEqual(sent);
      expect(await does(enter)).toEqual(sent);
      expect(inputs().map(({ name }) => name)).toEqual(["type_text", "press_key"]);
    });

    it("#4192: cmd+space and cmd+tab always work, alone and with only that modifier", async () => {
      const key = (key: string, ...modifiers: string[]) => does({ action: "key", key, modifiers });
      for (const fault of ["none", "exit"]) {
        show(USUAL, { focus: CLAWTRATE, fault });
        expect(await key("space", "cmd")).toEqual(sent);
        expect(await key("tab", "cmd")).toEqual(sent);
      }
      expect(inputs()).toHaveLength(4);
      show(USUAL, { focus: CLAWTRATE });
      for (const other of [["space"], ["tab"], ["space", "cmd", "shift"], ["enter", "cmd"]] as [
        string,
        ...string[],
      ][])
        expect(await key(...other)).toEqual(refused);
      expect(inputs()).toHaveLength(4);
    }, 20_000);

    it("#4192: text stops at a Return that brings Clawtrate to the keyboard", async () => {
      show(USUAL);
      show(USUAL, { focus: CLAWTRATE, file: "after-return" });
      expect(await does(text("one\ntwo\nthree"))).toEqual({ ...refused, typed: { count: 4 } });
      expect(inputs().map(({ text }) => text)).toEqual(["one", "\n"]);
      show(USUAL);
      const long = "A line longer than one piece, with 👩‍🌾 and é.\r\n\tNext.";
      expect(await does(text(long))).toEqual(sent);
      expect(
        inputs()
          .slice(2)
          .map(({ text }) => text)
          .join(""),
      ).toBe(long);
    });

    it("#4192: moving the pointer needs no answer", async () => {
      show(USUAL, { fault: "exit" });
      expect(await does({ action: "move", ...IN_CLAWTRATE })).toEqual(sent);
    });

    it.each(["exit", "blank", "odd", "empty", "unnamed"])(
      "#4192: without a clear answer from the helper (%s), a press and a key are refused",
      async (fault) => {
        const windows = fault === "empty" ? [] : [{ ...editor, owner: NOBODY }, desktop];
        if (fault === "empty" || fault === "unnamed") show(windows, { focus: NOBODY });
        else show(USUAL, { fault });
        for (const press of presses(IN_EDITOR)) expect(await does(press)).toEqual(refused);
        expect(await does(enter)).toEqual(refused);
        expect(inputs()).toEqual([]);
        show(USUAL);
        expect(await does({ action: "click", ...IN_EDITOR })).toEqual(sent);
        expect(await does(enter)).toEqual(sent);
      },
      20_000,
    );

    it("#4192: a helper that never answers is a refusal, for a press and a key", async () => {
      show(USUAL, { fault: "silent" });
      expect(await does({ action: "click", ...IN_EDITOR })).toEqual(refused);
      expect(await does(enter)).toEqual(refused);
      expect(inputs()).toEqual([]);
    }, 30_000);

    it.each([
      ["at scale 2", { width: 640, height: 400, scale: 2, shown: [1280, 800], full: [1280, 800] }],
      ["capped at scale 2", RETINA],
      [
        "capped at scale 1",
        { width: 2880, height: 1800, scale: 1, shown: [1440, 900], full: [2880, 1800] },
      ],
    ] as [string, Geometry][])(
      "#4192: a point in the picture is the same place on the screen (%s)",
      async (_name, geometry) => {
        await picture(geometry);
        const whole: Window = { ...desktop, at: [0, 0, geometry.width, geometry.height] };
        // Clawtrate fills a square around the middle. Just outside each edge is the desktop.
        const [x, y] = [geometry.width / 2, geometry.height / 2];
        show([{ owner: CLAWTRATE, at: [x - 60, y - 60, 120, 120] }, whole], { front: OTHER });
        const click = (dx: number, dy: number) =>
          does({ action: "click", ...pixel(x + dx, y + dy, geometry) });
        for (const [dx, dy] of [
          [0, 0],
          [-56, 0],
          [56, 0],
          [0, -56],
          [0, 56],
        ] as const)
          expect(await click(dx, dy)).toEqual(refused);
        for (const [dx, dy] of [
          [-64, 0],
          [64, 0],
          [0, -64],
          [0, 64],
        ] as const)
          expect(await click(dx, dy)).toEqual(sent);
        await picture();
      },
    );
  },
);

describe.each([
  ["a bot", false],
  ["a device", true],
])("the keyboard can take a moment to leave Clawtrate: %s", (_who, viewer) => {
  beforeEach(() => {
    vi.useFakeTimers();
    return () => vi.useRealTimers();
  });

  function mac() {
    const state = { focus: "Clawtrate", check: "ready" as "ready" | "locked" };
    const landed: [string, unknown][] = [];
    let takes = 0;
    const asked: number[] = [];
    const call = vi.fn<Driver["call"]>(async (name, args) => {
      if (name === "get_desktop_state")
        return {
          details: {
            screenshot_width: 800,
            screenshot_height: 600,
            screen_width: 800,
            screen_height: 600,
            scale_factor: 1,
          },
          png: "cG5n",
        };
      if (name === "get_screen_size")
        return { details: { width: 800, height: 600, scale_factor: 1 } };
      if (takes) await new Promise((resolve) => setTimeout(resolve, takes));
      landed.push([state.focus, args.text ?? args.key]);
      if (args.text === "\n" && state.focus === "Spotlight") {
        state.focus = "Clawtrate";
        setTimeout(() => (state.focus = "TextEdit"), 300);
      }
      return { details: { effect: "unverifiable" } };
    });
    const close = vi.fn();
    const host = macComputer(
      async () => state.check,
      async (where) => {
        asked.push(Date.now());
        return where !== "keyboard" || state.focus !== "Clawtrate";
      },
      async () => ({ call, close }),
      undefined,
      viewer,
    );
    const look = () => host.perform({ action: "screenshot" }, signal);
    const slow = (ms: number) => (takes = ms);
    return { state, landed, asked, host, close, look, slow };
  }
  /** The result, once every timer it waits on has run. */
  async function settled<T>(work: Promise<T>) {
    let done = false;
    void work.finally(() => (done = true)).catch(() => {});
    while (!done) await vi.advanceTimersByTimeAsync(10);
    return work;
  }

  it("#4192: text goes to Spotlight once it has the keyboard", async () => {
    const { state, landed, asked, host, look } = mac();
    await look();
    const start = Date.now();
    setTimeout(() => (state.focus = "Spotlight"), 300);
    expect(await settled(host.perform(text("TextEdit"), signal))).toEqual(sent);
    expect(landed).toEqual([["Spotlight", "TextEdit"]]);
    expect(Date.now() - start).toBeLessThan(400);
    expect(asked.length).toBeGreaterThan(5);
  });

  it("#4192: nothing is typed if it stays for a second, and the session stays open", async () => {
    const { state, landed, host, close, look } = mac();
    await look();
    const start = Date.now();
    expect(await settled(host.perform(text("TextEdit"), signal))).toEqual(refused);
    expect(Date.now() - start).toBeGreaterThanOrEqual(1000);
    expect(Date.now() - start).toBeLessThan(1100);
    expect(await settled(host.perform(enter, signal))).toEqual(refused);
    expect(landed).toEqual([]);
    expect(close).not.toHaveBeenCalled();
    state.focus = "TextEdit";
    expect(await settled(host.perform(enter, signal))).toEqual(sent);
  });

  it("#4192: a click doesn't wait", async () => {
    const state = { asked: 0 };
    const call = vi.fn<Driver["call"]>(async (name) =>
      name === "get_desktop_state"
        ? {
            details: {
              screenshot_width: 8,
              screenshot_height: 6,
              screen_width: 8,
              screen_height: 6,
              scale_factor: 1,
            },
            png: "cG5n",
          }
        : { details: { width: 8, height: 6, scale_factor: 1 } },
    );
    const host = macComputer(
      async () => "ready",
      async () => (state.asked++, false),
      async () => ({ call, close: vi.fn() }),
      undefined,
      viewer,
    );
    await host.perform({ action: "screenshot" }, signal);
    // No timer runs in this test, so a wait would never end.
    expect(await host.perform({ action: "click", x: 1, y: 1 }, signal)).toEqual(refused);
    expect(state.asked).toBe(1);
  });

  it("#4192: Stop and a lock end the wait, and nothing is typed", async () => {
    const { state, landed, host, close, look } = mac();
    await look();
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 200);
    const start = Date.now();
    expect(await settled(host.perform(text("late"), stop.signal))).toEqual({ status: "failed" });
    expect(Date.now() - start).toBeLessThan(250);
    expect(close).toHaveBeenCalledOnce();
    await look();
    // The keyboard moves because the Mac locked. The other checks run again after a wait.
    setTimeout(() => Object.assign(state, { focus: "Login", check: "locked" }), 200);
    expect(await settled(host.perform(text("late"), signal))).toEqual({ status: "locked" });
    expect(landed).toEqual([]);
  });

  it("#4192: a line after Return in Spotlight waits for the app it opens", async () => {
    const { state, landed, host, look } = mac();
    await look();
    state.focus = "Spotlight";
    expect(await settled(host.perform(text("TextEdit\nHello"), signal))).toEqual(sent);
    expect(landed).toEqual([
      ["Spotlight", "TextEdit"],
      ["Spotlight", "\n"],
      ["TextEdit", "Hello"],
    ]);
  });

  it("#4192: a text too long for one answer says how far it got", async () => {
    const { state, landed, host, look, slow } = mac();
    await look();
    state.focus = "TextEdit";
    slow(600);
    const start = Date.now();
    const result = await settled(host.perform(text("abcdefgh".repeat(100)), signal));
    // The app stops waiting for an answer after 30 seconds.
    expect(Date.now() - start).toBeLessThan(28_000);
    const count = landed.length * 16;
    expect(count).toBeGreaterThan(500);
    expect(result).toEqual({ status: "sent", typed: { count } });
  });

  it("#4192: the driver gets every character it is given, with no closing tag at the end of a piece", async () => {
    const { state, landed, host, look } = mac();
    await look();
    state.focus = "TextEdit";
    const value = "a <text>b</text> c</invoke>" + "e\u0301".repeat(9) + "x" + "\u0301".repeat(40);
    expect(await settled(host.perform(text(value), signal))).toEqual(sent);
    const pieces = landed.map(([, piece]) => String(piece));
    expect(pieces.join("")).toBe(value);
    for (const piece of pieces) {
      expect([...piece].length).toBeLessThanOrEqual(16);
      expect(piece).not.toMatch(/<\/\w+>\s*$/);
    }
  });

  it("#4192: the answer comes before the picture expires, and an expired one types nothing", async () => {
    const { state, landed, host, look } = mac();
    await look();
    const now = () => Number(process.hrtime.bigint() / 1_000_000n);
    const until = now() + 900;
    expect(await settled(host.perform(enter, signal, until))).toEqual(refused);
    expect(now()).toBeLessThan(until);
    state.focus = "TextEdit";
    expect(await settled(host.perform(enter, signal, now() - 1))).toEqual({ status: "stale" });
    expect(landed).toEqual([]);
  });
});

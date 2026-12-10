import type { Task, TaskStatus } from "@clawtrate/core";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { menuBarOf, staysOnLastClose, workingBots } from "../src/main/menu-bar.ts";

type Engine = NonNullable<Parameters<typeof menuBarOf>[1]>;

/** The engine's state with these bots' tasks, on this Mac or another computer. */
function engine(tasks: Record<string, TaskStatus[]>, otherComputer?: boolean): Engine {
  const tasksByBot = Object.fromEntries(
    Object.entries(tasks).map(([botId, statuses]) => [
      botId,
      statuses.map((status, index) => ({ key: `${botId}:${index}`, botId, status }) as Task),
    ]),
  );
  const connection = {
    status: "connected",
    ...(otherComputer === undefined
      ? {}
      : {
          otherComputer: { name: "devbox", host: "devbox:1", current: otherComputer, here: "x" },
        }),
  };
  return { connection, tasksByBot } as unknown as Engine;
}

const words = (state: Engine) => menuBarOf("darwin", state);

describe("bots on this Mac keep working with the window closed", () => {
  it("stays in the menu bar when the last window closes, with the design's words", () => {
    const none = engine({ a: ["idle", "done"], b: ["waiting"] });
    expect(staysOnLastClose("darwin", none)).toBe(true);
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

  it("counts a bot while one of its tasks has a turn running", () => {
    expect(workingBots(engine({}))).toBe(0);
    expect(workingBots(engine({ a: ["running", "running", "idle"] }))).toBe(1);
    expect(workingBots(engine({ a: ["failed", "stopped"], b: ["running"] }))).toBe(1);
  });

  it("quits with no menu bar item while bots are on another computer", () => {
    const elsewhere = engine({ a: ["running"] }, true);
    expect(staysOnLastClose("darwin", elsewhere)).toBe(false);
    expect(menuBarOf("darwin", elsewhere)).toBeNull();
  });

  it("adds or removes the item as the app switches between this Mac and another computer", () => {
    expect(menuBarOf("darwin", engine({}, false))).not.toBeNull();
    expect(menuBarOf("darwin", engine({}, true))).toBeNull();
    expect(menuBarOf("darwin", engine({}, false))).not.toBeNull();
    expect(staysOnLastClose("darwin", engine({}, false))).toBe(true);
  });

  it("quits when the last window closes on Windows and Linux, and off the engine", () => {
    for (const platform of ["win32", "linux"]) {
      expect(staysOnLastClose(platform, engine({ a: ["running"] }))).toBe(false);
      expect(menuBarOf(platform, engine({ a: ["running"] }))).toBeNull();
    }
    expect(staysOnLastClose("darwin", null)).toBe(false);
    expect(menuBarOf("darwin", null)).toBeNull();
  });

  it("leaves the main process quitting whenever the app does not stay", () => {
    const main = readFileSync(new URL("../src/main/index.ts", import.meta.url), "utf8");
    const closed = main.slice(main.indexOf('app.on("window-all-closed"'));
    expect(closed.slice(0, closed.indexOf("\n});"))).toMatch(
      /const stays = staysOnLastClose\(process\.platform, [^\n]+\n\s+if \(stays && [^\n]+\n\s+else app\.quit\(\);$/,
    );
  });

  it("opens a window for a second launch with no link, since only the menu bar item may be up", () => {
    const main = readFileSync(new URL("../src/main/index.ts", import.meta.url), "utf8");
    const second = main.slice(main.indexOf('app.on("second-instance"'));
    expect(second.slice(0, second.indexOf("\n  });"))).toMatch(
      /if \(link === null\) openWindow\(\);\n\s+else openLink\(link\);$/,
    );
  });
});

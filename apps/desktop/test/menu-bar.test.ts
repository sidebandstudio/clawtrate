import type { Task, TaskStatus } from "@clawtrate/core";
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { computerMenuTemplate, menuBarOf, staysOnLastClose } from "../src/main/menu-bar.ts";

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

describe("bots on this Mac keep working with the window closed", () => {
  it("F-737: stays in the menu bar when the last window closes, with the design's words", () => {
    const none = engine({ a: ["idle", "done"], b: ["idle"] });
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

  it("quits with no menu bar item while bots are on another computer", () => {
    const elsewhere = engine({ a: ["running"] }, true);
    expect(staysOnLastClose("darwin", elsewhere)).toBe(false);
    expect(menuBarOf("darwin", elsewhere)).toBeNull();
  });

  it("#3348: only a Mac can stay for a session without the usual menu", () => {
    const elsewhere = engine({}, true);
    for (const state of [null, elsewhere]) {
      expect(staysOnLastClose("darwin", state, true)).toBe(true);
      expect(staysOnLastClose("darwin", state, false)).toBe(false);
      expect(staysOnLastClose("linux", state, true)).toBe(false);
      expect(staysOnLastClose("win32", state, true)).toBe(false);
    }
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

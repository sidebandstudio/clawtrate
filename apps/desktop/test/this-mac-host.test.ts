// This Mac's host in the desktop app (src/main/computer.ts): where its helper is, which processes
// are the app's own, and the pill. Electron is a double; the helper is a double that answers as
// the real one checks (mac/computer.swift `windowRefusal`): an event whose point is on a window of
// an excluded process is refused. Nothing captures or posts.

import { describe, expect, it, vi } from "vitest";
import { frameId, ThisComputer, type HandEvent, type Hands } from "@clawtrate/core/computer-node";
import {
  computerHost,
  PILL_FADE,
  PILL_STOP,
  PILL_WINDOW,
  pillHtml,
  SETTINGS_PANES,
  type ComputerElectron,
} from "../src/main/computer.ts";

const MAIN = 4242;

function electron(over: Partial<ComputerElectron> = {}) {
  const pills: { html: string; onStop: () => void; closed: boolean; shown: Promise<boolean> }[] =
    [];
  const opened: string[] = [];
  const double: ComputerElectron = {
    platform: "darwin",
    packaged: true,
    resourcesPath: "/Applications/Clawtrate.app/Contents/Resources",
    mainPid: MAIN,
    appPids: () => [MAIN, 4243, 4244],
    isTrustedAccessibilityClient: () => true,
    openExternal: (url) => void opened.push(url),
    makePill: (html, onStop) => {
      const pill = { html, onStop, closed: false, shown: Promise.resolve(true) };
      pills.push(pill);
      return { close: () => void (pill.closed = true), shown: pill.shown };
    },
    ...over,
  };
  return { double, pills, opened };
}

describe("this Mac's host", () => {
  it("is offered on a Mac only, and has no helper in a development build", () => {
    expect(computerHost(electron({ platform: "win32" }).double, () => {})).toBeNull();
    expect(computerHost(electron({ packaged: false }).double, () => {})!.hands()).toBeNull();
  });

  it("counts the main process, where every window of the app lives, as the app's own", () => {
    const host = computerHost(electron().double, () => {})!;
    expect(host.ownPids()).toEqual([MAIN, 4243, 4244]);
  });

  it("opens the permission's own place in System Settings", () => {
    const e = electron();
    computerHost(e.double, () => {})!.openSettings("screen");
    expect(e.opened).toEqual([SETTINGS_PANES.screen]);
  });

  it("shows the pill while a bot uses the computer, with its name made safe, and its Stop stops", () => {
    const e = electron();
    const stop = vi.fn();
    const host = computerHost(e.double, stop)!;
    // What it returns is the pill's own: the use's input waits until the pill is on the screen.
    expect(host.onUse({ bot: "<Marlow>" })).toBe(e.pills[0]?.shown);
    expect(e.pills).toHaveLength(1);
    expect(e.pills[0]!.html).toContain("&lt;Marlow&gt;");
    expect(e.pills[0]!.html).not.toContain("<Marlow>");
    expect(e.pills[0]!.html).toContain(`href="${PILL_STOP}"`);
    e.pills[0]!.onStop();
    expect(stop).toHaveBeenCalled();
    host.onUse(null);
    expect(e.pills[0]!.closed).toBe(true);
  });

  it("gives the pill a page with no script, which it never asks to run any to leave", () => {
    expect(pillHtml("Pip")).toContain("default-src 'none'");
    expect(pillHtml("Pip")).not.toContain("<script");
    expect(pillHtml("Pip")).not.toContain("data-leaving");
    expect(PILL_FADE.at(-1)).toBe(0);
  });

  it("makes the pill a panel that can never take focus", () => {
    expect(PILL_WINDOW).toMatchObject({ type: "panel", focusable: false, show: false });
  });

  it("lets the first click on the pill reach its Stop, since the pill is never the key window", () => {
    expect(PILL_WINDOW).toMatchObject({ focusable: false, acceptFirstMouse: true });
  });
});

describe("the pill", () => {
  const display = {
    id: 1,
    x: 0,
    y: 0,
    width: 1440,
    height: 900,
    sourceWidth: 1440,
    sourceHeight: 900,
  };
  /** The pill: one of the app's windows, owned by the main process, at the top of the screen. */
  const pillWindow = { pid: MAIN, x: 570, y: 37, width: 300, height: 40 };

  function helper(posted: HandEvent[], captured: number[][]): Hands {
    return {
      status: async () => ({
        screen: true,
        accessibility: true,
        postEvent: true,
        desktop: "unlocked",
      }),
      displays: async () => [display],
      capture: async ({ exclude }) => {
        captured.push(exclude);
        return { base64: "AAAA" };
      },
      cursor: async () => ({ x: 10, y: 10 }),
      post: async (event, { exclude }) => {
        const w = pillWindow;
        const on =
          "x" in event &&
          event.x >= w.x &&
          event.x < w.x + w.width &&
          event.y >= w.y &&
          event.y < w.y + w.height;
        if (on && exclude.includes(w.pid)) return { refused: "own-window" };
        posted.push(event);
        return { refused: null };
      },
      release: async () => {},
      stop: async () => {},
    };
  }

  it("is left out of what the bot sees, and a press on it is refused", async () => {
    const host = computerHost(electron().double, () => {})!;
    const posted: HandEvent[] = [];
    const captured: number[][] = [];
    const computer = new ThisComputer({ hands: helper(posted, captured), ownPids: host.ownPids });
    const use = "55555555-5555-4555-8555-555555555555";
    await computer.snapshot(JSON.stringify({ executionId: use, maxWidth: 1440 }), null);
    expect(captured[0]).toContain(MAIN);
    const press = computer.act(
      JSON.stringify({
        action: "left_click",
        executionId: use,
        x: 700,
        y: 50,
        refWidth: 1440,
        displayFrameId: frameId(display, 1440),
      }),
      null,
    );
    await expect(press).rejects.toThrow(
      "COMPUTER_REFUSED: that point is on Clawtrate's own window",
    );
    expect(posted).toEqual([]);
    await computer.close();
  });
});

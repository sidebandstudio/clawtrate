// This device's wait for a yes (#4124), in words, wherever an add is shown: the setup code's sheet,
// an add over SSH, Connect again and this Mac's own card; and how a wait ended.
import {
  COMPUTERS_BUSY,
  initialState,
  type BackgroundEngine,
  type ClawtrateBridge,
  type ConnectionState,
  type JoinWait,
  type MachineRun,
} from "@clawtrate/core";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { backgroundRow, isBareOffer } from "../src/background-engine.ts";
import { BridgeProvider } from "../src/bridge.tsx";
import {
  againOf,
  connectProblem,
  ConnectOtherBody,
  THIS_WINDOW,
  useBusyLine,
} from "../src/OtherComputer.tsx";
import { stoppedAt, stopWords } from "../src/setup/machine-words.ts";
import { JoinButtons } from "../src/JoinWait.tsx";
import { RunSteps } from "../src/setup/WhereBotsLive.tsx";

const COMMAND = "sudo ~/.local/bin/clawtrate-engine pair --home ~/.clawtrate-engine";
const join: JoinWait = { expiresAt: 1, command: COMMAND };
const WAITING = "Waiting for your yes on another device.";
const PRINTS = "It prints a link. Press Enter link and paste it here.";
const ENDS = [
  ["declined", "The request to connect was turned down."],
  ["expired", "No one answered in time."],
  ["closed", "The connection closed before anyone answered."],
] as const;

const bridge = {
  info: null,
  getState: () => initialState,
  subscribe: () => () => {},
} as unknown as ClawtrateBridge;
/** The words a page shows, as a person reads them. */
const text = (element: ReactElement) =>
  renderToStaticMarkup(createElement(BridgeProvider, { bridge, children: element }))
    .replace(/<\/?span[^>]*>/g, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/\s+/g, " ");

const run = (over: Partial<MachineRun> = {}): MachineRun => ({
  name: "studio",
  step: "connect",
  status: "running",
  results: {},
  ...over,
});
const nothing = () => {};
const sheet = (join?: JoinWait) =>
  text(
    createElement(ConnectOtherBody, {
      here: "this Mac",
      text: "",
      read: null,
      problem: null,
      busy: true,
      wait: join && { join, computer: "studio" },
      where: false,
      fieldId: "field",
      onText: nothing,
      onPaste: nothing,
      onConnect: nothing,
      onWhere: nothing,
      onClose: nothing,
    }),
  );

describe("a wait for a yes, in words", () => {
  it.each([
    ["the setup code's sheet", (join?: JoinWait) => sheet(join)],
    [
      "an add over SSH",
      (join?: JoinWait) => text(createElement(RunSteps, { run: run(), here: "this Mac", join })),
    ],
  ])(
    "#4124: %s says what it waits for, with the engine's command, what to do with its link, Cancel and Enter link",
    (_, drawn) => {
      const shown = drawn(join);
      expect(shown).toContain(WAITING);
      expect(shown).toContain(`No other device? Run this in Terminal on studio:`);
      expect(shown).toContain(COMMAND);
      expect(shown.indexOf(PRINTS)).toBeGreaterThan(shown.indexOf(COMMAND));
      expect(shown).toMatch(/ Cancel +Enter link /);
      // An engine that sent no command: its lines and Enter link are left out.
      const without = drawn({ expiresAt: 1 });
      expect(without).toContain(WAITING);
      expect(without).toContain("Cancel");
      expect(without).not.toMatch(/No other device\?|Enter link/);
      expect(drawn()).not.toContain(WAITING);
    },
  );

  it("#4124: while the setup code's sheet waits, no code can be pasted over it", () => {
    expect(sheet(join)).not.toMatch(/Paste|Connect Paste|Where do I get one/);
  });

  it("#4124: beside a card's own Cancel there is only Enter link, with a command to run", () => {
    const beside = (join: JoinWait) =>
      text(createElement(JoinButtons, { join, onEnter: nothing })).trim();
    expect(beside(join)).toBe("Enter link");
    expect(beside({ expiresAt: 1 })).toBe("");
  });

  it("#4124: a link whose computer can't be reached says so, that its code wasn't sent, and what to do", () => {
    expect(connectProblem({ kind: "not-reached" }, "this Mac")).toEqual({
      line: "Clawtrate can't reach the computer that made this link.",
      reason:
        "The code in it wasn't sent. Connect to that computer over SSH first. While it waits for your yes, press Enter link and paste the link.",
    });
  });

  it.each(ENDS)("#4124: a wait that %s says so on the setup code's sheet", (ended, line) => {
    expect(connectProblem({ kind: "not-let-in", ended }, "this Mac")).toEqual({
      line,
      reason:
        "That code is used up. On that computer, click Clawtrate in the menu bar, then Connect a device. For a team, an Owner can choose that computer in Settings › Computers and click Make a code.",
    });
  });

  it.each(ENDS)("#4124: an add over SSH whose wait %s says so, with Try again", (ended, line) => {
    const stopped = run({
      status: "stopped",
      results: { connect: { state: `join-${ended}` } },
    });
    expect(stopWords(stopped, stoppedAt(stopped)!, "this Mac", false)).toEqual({
      title: "Couldn't connect this Mac to studio.",
      line: [line],
      button: "tryAgain",
    });
  });

  it("#4124: with nobody there to say yes, each place says what helps, with the button it has", () => {
    const here = {
      title: "This app can't be let back in yet",
      line: "It needs a yes on another device, and there isn't one. An administrator of this Mac can make your account an administrator too. Then press Connect again. Your account can be changed back afterwards.",
    };
    const there = (name: string, then: string) =>
      `It needs a yes on another device, and there isn't one. An administrator of ${name} can make your account there an administrator too. Then ${then}. Your account can be changed back afterwards.`;
    for (const app of ["on", "beside"] as const)
      expect(
        backgroundRow(
          { state: "open", app, offer: "unfinished", join: { expiresAt: 1, ended: "nobody" } },
          { read: false, listed: true, app: "1.5.0" },
        ),
      ).toMatchObject({
        ...here,
        main: { send: "connect", label: "Connect again" },
        without: app === "on",
      });
    const nobody = { kind: "not-let-in", ended: "nobody" } as const;
    // Never that the code is used up: it isn't.
    expect(connectProblem(nobody, "this Mac", undefined, null, "127.0.0.1", "darwin")).toEqual({
      line: `${here.title}.`,
      reason: here.line,
    });
    // This Mac's own page, whatever it is called there.
    const own = { homeId: "background", name: "Studio", listed: "Studio", thisMac: true } as const;
    expect(connectProblem(nobody, "this Mac", own)).toEqual({
      line: `${here.title}.`,
      reason: here.line,
    });
    expect(connectProblem(nobody, "this Mac", undefined, null, "studio.example.net")).toEqual({
      line: "This app can't be let in yet.",
      reason: there("studio.example.net", "connect again"),
    });
    const stopped = run({ status: "stopped", results: { connect: { state: "join-nobody" } } });
    expect(stopWords(stopped, stoppedAt(stopped)!, "this Mac", false)).toEqual({
      title: "This app can't be let in yet",
      line: [there("studio", "press Try again")],
      button: "tryAgain",
    });
  });

  it("#4124: Connect again shows its own wait, and never an add's", () => {
    const wait = (over: Partial<MachineRun>) =>
      againOf(
        {
          ...initialState.connection,
          machine: { kept: null, run: run(over), setup: { join } },
        } as ConnectionState,
        { name: "Studio", target: "studio" },
        "this Mac",
      ).join;
    expect(wait({ again: true })).toEqual(join);
    expect(wait({})).toBeUndefined();
    expect(wait({ again: true, name: "attic" })).toBeUndefined();
  });

  it.each([
    ["another window's", { by: "another" }, "A computer is being set up in another window."],
    ["this window's", { by: THIS_WINDOW }, COMPUTERS_BUSY],
    ["this Mac's own card's", {}, COMPUTERS_BUSY],
  ])(
    "#4124: while a setup of %s runs, a press names another window only for one",
    (_, by, line) => {
      const machine = { kept: null, run: null, setup: { ...by, join } };
      const state = { ...initialState, connection: { ...initialState.connection, machine } };
      const Busy = () => useBusyLine();
      expect(
        renderToStaticMarkup(
          createElement(BridgeProvider, {
            bridge: { ...bridge, getState: () => state } as ClawtrateBridge,
            children: createElement(Busy),
          }),
        ).replace(/&#x27;/g, "'"),
      ).toBe(line);
    },
  );

  it("#4124: this Mac's card is about the wait wherever the app is, then says how it ended", () => {
    const at = (engine: Partial<BackgroundEngine>) =>
      backgroundRow(
        { state: "open", sharing: true, app: "on", ...engine },
        { read: false, listed: true, app: "1.5.0" },
      );
    for (const app of ["on", "beside"] as const) {
      const row = at({ app, join });
      expect(row).toMatchObject({ kind: "offer", title: WAITING, main: null, without: false });
      // Not the bare offer, which a press's card keeps on screen.
      expect(isBareOffer(row)).toBe(false);
      for (const [ended, line] of ENDS)
        expect(at({ app, offer: "unfinished", join: { ...join, ended } })).toMatchObject({
          title: "Clawtrate also runs in the background on this Mac",
          line,
          main: { send: "connect", label: "Connect again" },
          without: app === "on",
        });
    }
    expect(at({ offer: "unfinished" })?.line).toBe("The last connection didn't work.");
  });

  it("#4124: the command ends with the way this device came in, and never names an address", () => {
    const line =
      "You set up this computer's address yourself. Add --host and that address to the command.";
    const shown = (way?: JoinWait["way"]) => sheet({ ...join, ...(way && { way }) });
    expect(shown("here")).toContain(`${COMMAND} --here`);
    expect(shown("lan")).toContain(`${COMMAND} --lan`);
    for (const way of [undefined, "own-address"] as const)
      expect(shown(way)).not.toMatch(/--(here|lan)/);
    expect(shown("own-address")).toContain(line);
    for (const way of [undefined, "here", "lan"] as const) expect(shown(way)).not.toContain(line);
    // An engine that sends no command: neither line.
    expect(sheet({ expiresAt: 1, way: "own-address" })).not.toMatch(/--|Terminal/);
  });
});

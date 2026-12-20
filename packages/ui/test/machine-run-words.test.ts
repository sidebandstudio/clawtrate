// A machine's setup reaches the page only as the desk's lines: each result is read for its state
// (and `at`), and nothing else it carries is shown but the SSH user and the package's commands.
import type { ClawtrateBridge, MachineRun } from "@clawtrate/core";
import { readFileSync } from "node:fs";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import {
  MACHINE_WORDS as W,
  MACHINES_WORDS,
  stoppedAt,
  stopWords,
  unknownStop,
} from "../src/setup/machine-words.ts";
import { RunSteps, RunStopped } from "../src/setup/WhereBotsLive.tsx";

const FREE = "Permission denied (publickey) from a box's own text";

const bridge = {
  send: () => Promise.resolve(),
  invoke: () => new Promise(() => {}),
  getState: () => ({}),
  subscribe: () => () => {},
} as unknown as ClawtrateBridge;

/** The words a page shows, as a person reads them. */
const text = (element: ReactElement) =>
  renderToStaticMarkup(createElement(BridgeProvider, { bridge, children: element }))
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ");

const stopped = (results: MachineRun["results"]): MachineRun => ({
  name: "homelab",
  step: "connected",
  status: "stopped",
  results,
});

const page = (run: MachineRun) => {
  const stop = stoppedAt(run);
  const words = stop ? stopWords(run, stop, "this Mac", false) : unknownStop(run.name);
  return text(createElement(RunStopped, { words, titleId: "t", onAgain: () => {} }));
};

it("#312: Settings explains when bots work on this PC in the list and on its page", () => {
  const line = "Bots work here while Clawtrate is open or minimized.";
  expect(MACHINES_WORDS.hereOff("this PC")).toBe(line);
  expect(MACHINES_WORDS.hereOn("this PC")).toBe(line);
  expect(MACHINES_WORDS.hereOff("this Mac")).toBe("Bots here work while this Mac is on.");
  expect(MACHINES_WORDS.hereOn("this Mac")).toBe("Bots work while this Mac is on.");
});

describe("a run's results on the page", () => {
  it("#312: entering a Windows PC's name suggests a Mac or Linux machine for SSH setup", () => {
    const run = stopped({ reach: { state: "reached" }, look: { state: "windows" } });
    for (const here of ["this Mac", "this PC"]) {
      expect(stopWords(run, stoppedAt(run)!, here, false)).toEqual({
        title: "homelab runs Windows. Choose a Mac or Linux machine for setup over SSH.",
        field: "said",
      });
    }
  });

  it("#312: SSH setup lists its macOS and Linux requirements", () => {
    const shown = page(stopped({ look: { state: "unsupported-system" } }));
    expect(shown).toContain(
      "SSH setup supports Macs with Apple silicon or Intel and macOS 13.5 or newer",
    );
    expect(shown).toContain("64-bit Linux (Intel or AMD, or Arm) with glibc 2.28 or newer");
  });

  it("shows a stop as the table's line, and nothing of a field it doesn't know", () => {
    const shown = page(
      stopped({ reach: { state: "sign-in-failed", detail: FREE, at: FREE } as never }),
    );
    expect(shown).toContain(W.signInFailed("homelab"));
    expect(shown).toContain("Check that ssh homelab works in Terminal, then press Try again.");
    expect(shown).not.toContain(FREE);
  });

  it("shows the command the package built to run once, and no other text of the result", () => {
    const shown = page(
      stopped({
        reach: { state: "host-unknown", runOnce: "ssh homelab", stderr: FREE } as never,
      }),
    );
    expect(shown).toContain(W.hostUnknown("homelab"));
    expect(shown).toContain("ssh homelab");
    expect(shown).not.toContain(FREE);
  });

  it("names the machine and the port another program holds there, with Try again", () => {
    const shown = page(
      stopped({ keepRunning: { state: "port-in-use", port: 4790, said: FREE } as never }),
    );
    expect(shown).toContain("Something else on homelab is using port 4790.");
    expect(shown).toContain(
      "Clawtrate needs that port there. Close what's using it, then press Try again.",
    );
    expect(shown).toContain(W.tryAgain);
    expect(shown).not.toContain(FREE);
    expect(shown).not.toContain(W.couldntSetUp("homelab"));
    expect(W.portInUse("this Mac", 4790)).toBe("Something else on this Mac is using port 4790.");
    // A port the package didn't give: no number is made up.
    expect(page(stopped({ keepRunning: { state: "port-in-use" } as never }))).toContain(
      W.couldntSetUp("homelab"),
    );
  });

  it("says it couldn't set the machine up, for a state the table has no line for", () => {
    const shown = page(stopped({ connect: { state: "surprise", at: FREE } as never }));
    expect(shown).toContain("Couldn't set up homelab. Press Try again.");
    expect(shown).not.toContain(FREE);
  });

  it("names the user a running setup was reached as, and nothing else of its results", () => {
    const run: MachineRun = {
      name: "homelab",
      step: "connect",
      status: "running",
      results: {
        reach: { state: "reached", user: "sam", hostName: FREE, port: 22 } as never,
        look: { state: "installed", home: FREE, note: FREE } as never,
        install: { state: "installed", version: FREE } as never,
        keepRunning: {
          state: "running",
          lingering: "off",
          lingerCommand: FREE,
          phone: { host: FREE, port: 1 },
        } as never,
      },
    };
    const shown = text(createElement(RunSteps, { run, here: "this Mac" }));
    expect(shown).toContain(W.connectedLine("sam"));
    expect(shown).toContain(W.phone);
    expect(shown).not.toContain(FREE);
  });
});

describe("a run's steps and a stop, as drawn", () => {
  const html = (element: ReactElement) =>
    renderToStaticMarkup(createElement(BridgeProvider, { bridge, children: element }));
  const at = (step: string): MachineRun => ({
    name: "homelab",
    step,
    status: "running",
    results: {},
  });

  it("shows no Show what runs at any step, and none on a stop", () => {
    for (const step of ["connected", "installing", "keep-running", "connect"])
      expect(text(createElement(RunSteps, { run: at(step), here: "this Mac" }))).not.toMatch(
        /show what runs/i,
      );
    for (const state of ["install-failed", "checksum-mismatch", "no-download"])
      expect(page(stopped({ install: { state, at: "unpack" } as never }))).not.toMatch(
        /show what runs/i,
      );
  });

  it("keeps a stop card's title, line, info and button", () => {
    const shown = page(stopped({ install: { state: "checksum-mismatch" } as never }));
    expect(shown).toContain(W.checksum("homelab"));
    expect(shown).toContain(W.pressTryAgain);
    expect(shown).toContain(W.checksumInfo);
    expect(shown).toContain(W.tryAgain);
  });

  it("lights only the running step's title; the steps done and to come are still", () => {
    const drawn = html(createElement(RunSteps, { run: at("keep-running"), here: "this Mac" }));
    const steps = drawn.split('<li class="fr-step"').slice(1);
    expect(steps.map((step) => /data-at="(\w+)"/.exec(step)?.[1])).toEqual([
      "done",
      "done",
      "now",
      "later",
    ]);
    expect(steps.map((step) => step.includes('class="fr-shim"'))).toEqual([
      false,
      false,
      true,
      false,
    ]);
    expect(steps[2]).toContain(
      `<span class="fr-shim">${W.steps("homelab", "this Mac")[2]!.now}</span>`,
    );
  });

  it("gives plain words with less motion, by the app's setting and the system's", () => {
    const css = readFileSync(new URL("../src/setup/first-run.css", import.meta.url), "utf8");
    const plain = /\.fr-shim \{\s*background: none;\s*-webkit-text-fill-color: currentColor;\s*\}/;
    expect(css).toMatch(new RegExp(`\\[data-motion="reduce"\\] ${plain.source}`));
    const media = css.slice(css.indexOf("@media (prefers-reduced-motion: reduce)"));
    expect(media).toMatch(plain);
    expect(css).toMatch(/\[data-motion="reduce"\] :is\(\.fr-shim, [^)]*\) \{\s*animation: none;/);
  });
});

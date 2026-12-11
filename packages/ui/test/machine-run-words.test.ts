// A machine's setup reaches the page only as the desk's lines: each result is read for its state
// (and `at`), and nothing else it carries is shown but the SSH user and the package's commands.
import type { ClawtrateBridge, MachineRun } from "@clawtrate/core";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import {
  MACHINE_WORDS as W,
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

describe("a run's results on the page", () => {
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

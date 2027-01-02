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

const page = (run: MachineRun, here = "this Mac") => {
  const stop = stoppedAt(run);
  const words = stop ? stopWords(run, stop, here, false) : unknownStop(run.name);
  return text(
    createElement(RunStopped, { words, titleId: "t", onAgain: () => {}, onCheck: () => {} }),
  );
};

describe("a run's results on the page", () => {
  it("#8738: a PC without a key for this computer offers a code and keeps the name editable", () => {
    const reach = { state: "sign-in-failed", why: "keys-only", identity: "none" };
    const shown = page(stopped({ reach }), "this PC");
    expect(shown).toContain("This PC has no SSH key for homelab yet.");
    expect(shown).toContain("Connect with a code");
    expect(shown).toContain("Check name and user");
    expect(shown).not.toMatch(/Copy|Other ways|this Mac/);
  });

  it("#8738: an unverified key still offers a code without the account name", () => {
    const reach = { state: "sign-in-failed", why: "keys-only", identity: "unavailable" };
    const shown = page(stopped({ reach }));
    expect(shown).toContain("Clawtrate couldn't check this Mac's SSH key.");
    expect(shown).toContain("Connect with a code");
    expect(shown).not.toMatch(/Copy|Where does it go|Other ways/);
  });

  it("#8738: when another method is accepted the key refusal keeps Try again and offers no command", () => {
    const reach = { state: "sign-in-failed", why: "other-methods" };
    const shown = page(stopped({ reach }));
    expect(shown).toContain("homelab doesn't know this Mac's SSH key yet.");
    expect(shown).toContain("Try again");
    expect(shown).toContain("Connect with a code");
    expect(shown).not.toMatch(/Copy|Other ways|only takes/);
  });

  it("#7174: a refused sign-in offers to check the name and user or use a code before Other ways", () => {
    for (const state of ["sign-in-failed", "ssh-failed"] as const) {
      const shown = page(stopped({ reach: { state } }));
      const [main, ways] = shown.split("Other ways");
      expect(main).toContain(
        state === "sign-in-failed" ? "homelab refused the sign-in." : W.sshFailed,
      );
      expect(main).toContain("Check name and user");
      expect(main).toContain("Connect with a code");
      expect(main).toContain("Clawtrate has to be running on that computer already.");
      expect(main).not.toMatch(/Terminal|ssh homelab/);
      expect(ways).toContain("ssh homelab");
    }
    const changed = page(stopped({ reach: { state: "ssh-failed", hostKey: true } as never }));
    expect(changed).toContain("This may not be homelab.");
    expect(changed).not.toMatch(/Check name and user|Connect with a code/);
    expect(changed).not.toContain(W.codeRequiresApp);
  });

  it("shows a stop as the table's line, and nothing of a field it doesn't know", () => {
    const shown = page(
      stopped({ reach: { state: "sign-in-failed", detail: FREE, at: FREE } as never }),
    );
    expect(shown).toContain(W.signInFailed("homelab"));
    expect(shown).toContain("Clawtrate tried homelab over SSH.");
    expect(shown).not.toContain(FREE);
  });

  it("#8543: a skipped key check or unreadable system offers a code without a command", () => {
    for (const results of [
      { reach: { state: "key-not-kept" } },
      { look: { state: "look-failed" } },
    ]) {
      const shown = page(stopped(results));
      expect(shown).toContain("Connect with a code");
      expect(shown).toContain("Try again");
      expect(shown).not.toMatch(/Terminal|ssh homelab|SSH settings/);
    }
  });

  it("#5657: says OpenSSH isn't on the PC, and how to add it in Windows' settings", () => {
    const shown = page(
      stopped({ reach: { state: "ssh-failed", why: "no-ssh" } as never }),
      "this PC",
    );
    expect(shown).toContain("Clawtrate couldn't find OpenSSH on this PC.");
    expect(shown).toContain("An administrator can add OpenSSH Client in Optional features.");
    expect(shown).toContain("Adding it takes an administrator of this PC.");
    expect(shown).toContain("Connect with a code");
    expect(shown).not.toContain("Terminal");
  });

  it("#7501 #7863: a locked key offers a code first, with commands only for Windows and only behind Other ways", () => {
    for (const here of ["this Mac", "this PC", "this computer"]) {
      const shown = page(
        stopped({ reach: { state: "sign-in-failed", why: "passphrase", at: FREE } as never }),
        here,
      );
      const [main, ways] = shown.split(W.otherWays);
      expect(main).toContain("Your SSH key for homelab is locked");
      expect(main).toContain("Clawtrate has to be running on that computer already.");
      expect(main).toContain(
        "It needs its passphrase. Connect with a code instead, or unlock the key and press Check again.",
      );
      expect(main!.lastIndexOf(W.connectByCode)).toBeLessThan(main!.lastIndexOf(W.checkAgain));
      expect(main).not.toMatch(/PowerShell|Terminal|ssh-add|ssh-agent/);
      expect(shown).not.toContain(FREE);
      if (here !== "this PC") expect(ways).toBeUndefined();
      else {
        expect(ways).toContain("run this in PowerShell as an administrator. Then run ssh-add");
        expect(ways).toContain(
          "Get-Service ssh-agent | Set-Service -StartupType Automatic; Start-Service ssh-agent",
        );
      }
    }
  });

  it("#5657: claims neither where the reason isn't known, on any computer", () => {
    for (const here of ["this PC", "this Mac", "this computer"])
      for (const [state, title] of [
        ["sign-in-failed", W.signInFailed("homelab")],
        ["ssh-failed", W.sshFailed],
      ] as const) {
        const shown = page(stopped({ reach: { state } }), here);
        expect(shown).toContain(title);
        expect(shown).toContain("Clawtrate tried homelab over SSH.");
        expect(shown).not.toMatch(/OpenSSH|passphrase|agent/);
      }
  });

  it("#5442: says each end of a new computer's key in the app's own words, a step for Terminal only behind Other ways", () => {
    const drawn = (reach: object) =>
      page(stopped({ reach: { state: "host-unknown", stderr: FREE, ...reach } as never }));
    const online = "Make sure it's on and online, then press Try again.";
    for (const [reach, title, then, way] of [
      [
        { key: { type: "ssh-ed25519", fingerprint: FREE } },
        "homelab isn't connected yet.",
        "",
        null,
      ],
      [{ why: "unread" }, "Clawtrate couldn't check homelab.", online, null],
      // Nobody asked for it, as when a bot added it.
      [{}, "homelab isn't connected yet.", "", null],
      [
        { why: "unsaved" },
        "Clawtrate couldn't save homelab's key on this Mac, so it didn't connect.",
        "",
        null,
      ],
      [
        { why: "settings" },
        "This Mac's own SSH settings don't let Clawtrate add homelab.",
        "",
        "Run this once in Terminal and accept homelab's key, then press Try again.",
      ],
      [
        { why: "jump", via: "gate" },
        "homelab is reached through gate, which this Mac doesn't know yet.",
        "",
        "Run this once in Terminal and accept gate's key, then press Try again.",
      ],
      [
        { why: "jump" },
        "homelab is reached through another computer, which this Mac doesn't know yet.",
        "",
        "Run this once in Terminal and accept its key, then press Try again.",
      ],
    ] as const) {
      const [shown = "", behind] = drawn(reach).split(W.otherWays);
      expect(shown).toContain(title);
      expect(shown).toContain(then);
      // Nothing was tried yet where nobody said yes: the way on is Connect.
      const asked = title === "homelab isn't connected yet.";
      expect(shown.includes(W.tryAgain)).toBe(!asked);
      expect(shown.trimEnd().endsWith(` ${W.connect}`)).toBe(asked);
      expect(shown).not.toMatch(/Terminal|ssh /);
      if (way === null) expect(behind).toBeUndefined();
      else {
        expect(behind).toContain(way);
        expect(behind).toContain("ssh homelab");
      }
      expect(shown + (behind ?? "")).not.toContain(FREE);
    }
  });

  it("#5442: is a clear stop for a computer that shows another key than the one known, with Try again alone beside it", () => {
    const drawn = (reach: object) =>
      page(stopped({ reach: { state: "ssh-failed", hostKey: true, ...reach } as never }));
    const [shown, behind] = drawn({ forget: "ssh-keygen -R homelab" }).split(W.otherWays);
    expect(shown).toContain("This may not be homelab.");
    expect(shown).toContain(
      "It shows a different key than the one this Mac knows, so Clawtrate didn't connect. Either homelab was set up again, or another computer answers at its address.",
    );
    expect(shown).toContain(W.tryAgain);
    expect(shown).not.toMatch(/Terminal|trust|accept|ssh-keygen/i);
    expect(behind).toContain("If you set homelab up again, run this in Terminal");
    expect(behind).toContain("ssh-keygen -R homelab");
    // With no line the package built, there is nothing behind it; and none for one on the way.
    expect(drawn({})).not.toContain(W.otherWays);
    const way = drawn({ why: "jump", via: "gate" });
    expect(way).toContain("This may not be the computer on the way to homelab.");
    const line =
      "It shows a different key than the one this Mac knows, so Clawtrate didn't connect.";
    expect(way).toContain(line);
    expect(way).not.toContain("Either");
    expect(way).not.toContain(W.otherWays);
    // A key taken back may be the very one it knew: nothing says it is a different one.
    for (const reach of [{ revoked: true }, { why: "jump", revoked: true }]) {
      expect(drawn(reach)).toContain("This may not be");
      expect(drawn(reach)).not.toContain("different key");
      expect(drawn(reach)).toContain(W.tryAgain);
    }
  });

  it("#9543: an install that stopped says so when the disk there is full, or when another one still runs", () => {
    const shown = (at: string) =>
      page(stopped({ install: { state: "install-failed", at, said: FREE } as never }));
    expect(shown("space")).toContain("The disk is full on homelab.");
    expect(shown("space")).toContain("Make room on homelab, then press Try again.");
    expect(shown("busy")).toContain("Another install or update is already running on homelab.");
    expect(shown("busy")).toContain("It can take up to 30 minutes. Then press Try again.");
    for (const at of ["space", "busy"]) {
      expect(shown(at)).toContain(W.tryAgain);
      expect(shown(at)).not.toContain("Couldn't install");
      expect(shown(at)).not.toContain(FREE);
    }
    expect(shown("unpack")).toContain("Couldn't install Clawtrate on homelab.");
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

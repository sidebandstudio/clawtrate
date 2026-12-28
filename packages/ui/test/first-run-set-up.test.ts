// What Set up says while it runs on the engine's first-run page: "Checking ‹agent›…" until the
// engine's record shows an installer running in that press, the install words from then until it
// settles, and Ready from its look.
import type { ClawtrateBridge, EngineAgent } from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { FirstRun, followSetUp, installEnd, setUpUnderWay } from "../src/setup/FirstRun.tsx";

const row = (
  agent: EngineAgent["agent"],
  state: EngineAgent["state"],
  installing = false,
): EngineAgent => ({
  agent,
  state,
  canInstall: true,
  canSignIn: true,
  installCommand: null,
  installing,
  installUnfinished: false,
  signingIn: false,
  lastSignIn: null,
});

beforeAll(() => vi.stubGlobal("document", { activeElement: null }));

describe("Set up under way", () => {
  const title = (each: EngineAgent, press: Parameters<typeof setUpUnderWay>[1]) =>
    setUpUnderWay(each, press)?.title ?? null;

  it("checks first, and says installing only once the engine's installer runs", () => {
    // Pressed: the engine looks again before any installer, and one already there is never installed.
    expect(title(row("claude", "not-found"), { install: "pending" })).toBe("Checking Claude Code…");
    expect(title(row("codex", "not-found"), { install: "pending" })).toBe("Checking Codex…");
    // Missing: the engine starts its installer, and the record says so.
    expect(title(row("claude", "not-found", true), { install: "pending" })).toBe(
      "Installing Claude Code…",
    );
    // One running in another copy is not this press's: the row says so, with Try again.
    expect(title(row("codex", "not-found"), { install: "busy" })).toBeNull();
    expect(title(row("claude", "not-found"), {})).toBeNull();
  });

  it("keeps the install words once an installer ran, while the engine looks again", () => {
    let press = { install: "pending" };
    for (const installing of [false, true, false])
      press = followSetUp(row("claude", "not-found", installing), press);
    expect(title(row("claude", "not-found"), press)).toBe("Installing Claude Code…");
  });

  it("#5459: a press that was busy, or got no answer, gives the row the last word once it shows that install", () => {
    const running = row("claude", "not-found", true);
    const cutOff = { ...row("claude", "not-found"), installUnfinished: true };
    for (const install of ["busy", "no-answer"] as const) {
      const press: { install?: typeof install | undefined } = { install };
      // Nothing has changed while the row shows no install.
      expect(followSetUp(row("claude", "not-found"), press)).toBe(press);
      const followed = followSetUp(running, press);
      expect(followed.install).toBeUndefined();
      expect(title(running, followed)).toBe("Installing Claude Code…");
      expect(installEnd(cutOff, followed.install)).toBe("unfinished");
      expect(installEnd(row("claude", "not-signed-in"), followed.install)).toBeUndefined();
    }
  });

  it("#5459: a press with no answer says that its install was cut off when the row does, and else that it could not start", () => {
    const quiet = row("codex", "not-found");
    const cutOff = { ...quiet, installUnfinished: true };
    expect(installEnd(cutOff, "no-answer")).toBe("unfinished");
    expect(installEnd(quiet, "no-answer")).toBe("cannot-start");
    // What this page's own press came to says more than the engine's note of an earlier one.
    expect(installEnd(cutOff, "download-failed")).toBe("download-failed");
    expect(installEnd(cutOff, "pending")).toBeUndefined();
    expect(installEnd(cutOff, undefined)).toBe("unfinished");
    expect(installEnd(quiet, undefined)).toBeUndefined();
  });

  it("#5588: a press that took longer than usual says so until the row says its install was cut off, and then Set up is there again", () => {
    const quiet = row("claude", "not-found");
    const slow: { install?: "timed-out" | undefined; installerRan?: true } = {
      install: "timed-out",
      installerRan: true,
    };
    expect(followSetUp(quiet, slow)).toBe(slow);
    const cutOff = { ...quiet, installUnfinished: true };
    const followed = followSetUp(cutOff, slow);
    expect(installEnd(cutOff, followed.install)).toBe("unfinished");
    expect(setUpUnderWay(cutOff, followed)).toBeNull();
  });

  it("never shows a command shown earlier while it checks, where it has no toggle", () => {
    // Show command was pressed during an earlier install; Try again checks first.
    const press = { install: "pending", command: true };
    expect(setUpUnderWay(row("claude", "not-found"), press)).toEqual({
      title: "Checking Claude Code…",
      installer: false,
      command: false,
    });
    expect(setUpUnderWay(row("claude", "not-found", true), press)?.command).toBe(true);
  });

  it("then the engine's look turns the row Ready", () => {
    const bridge = {
      getState: () => ({}),
      subscribe: () => () => {},
      send: () => new Promise(() => {}),
      invoke: () => new Promise(() => {}),
    } as unknown as ClawtrateBridge;
    const html = renderToStaticMarkup(
      createElement(BridgeProvider, {
        bridge,
        children: createElement(FirstRun, {
          agents: [row("claude", "ready"), row("codex", "not-found")],
          accounts: [],
          computer: "this Mac",
          machine: null,
          opened: "claude",
          onStart: () => {},
          onClose: () => {},
        }),
      }),
    );
    expect(html).toContain("Ready");
    expect(html).not.toContain("Checking Claude Code");
    expect(html).not.toContain("Installing Claude Code");
  });
});

// What Set up says while it runs on the engine's first-run page: "Checking ‹agent›…" until the
// engine's record shows an installer running in that press, the install words from then until it
// settles, and Ready from its look.
import type { ClawtrateBridge, EngineAgent } from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { FirstRun, followSetUp, setUpUnderWay } from "../src/setup/FirstRun.tsx";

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

// What Set up says while it runs on the engine's first-run page: "Checking ‹agent›…" until the
// engine's record shows an installer running, the install words only then, and Ready from its look.
import type { ClawtrateBridge, EngineAgent } from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { FirstRun, setUpTitle } from "../src/setup/FirstRun.tsx";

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
  it("checks first, and says installing only while the engine's installer runs", () => {
    // Pressed: the engine looks again before any installer, and one already there is never installed.
    expect(setUpTitle(row("claude", "not-found"), "pending")).toBe("Checking Claude Code…");
    expect(setUpTitle(row("codex", "not-found"), "pending")).toBe("Checking Codex…");
    // Missing: the engine starts its installer, and the record says so.
    expect(setUpTitle(row("claude", "not-found", true), "pending")).toBe("Installing Claude Code…");
    expect(setUpTitle(row("codex", "not-found"), "busy")).toBe("Installing Codex…");
    expect(setUpTitle(row("claude", "not-found"), undefined)).toBeNull();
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

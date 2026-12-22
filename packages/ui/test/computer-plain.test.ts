// What the Computer tab leaves out without the computer plugin (#1243). A gateway with the plugin
// keeps every row as before.

import {
  computerWords,
  initialComputerState,
  initialState,
  newRun,
  type Bot,
  type ClawtrateBridge,
  type ComputerPane,
  type Step,
  type ThisMacStatus,
  type Transcript,
} from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { BridgeProvider } from "../src/bridge.tsx";
import { HelpProvider } from "../src/GetHelp.tsx";
import { availableMac, availableScreen } from "../src/format.ts";
import { ComputerTab, nativeScreen } from "../src/work/ComputerTab.tsx";
import { describe, expect, it } from "vitest";
import { browserReason, withoutPlugin } from "../src/work/computer-plain.ts";

describe("rows with nothing to report (#1243)", () => {
  it("F-141: no plugin only on this connection's explicit answer; unknown is not absent", () => {
    expect(withoutPlugin({ plugin: false })).toBe(true);
    // A hello with the plugin wins over a pane's `absent` from before a reconnect.
    expect(withoutPlugin({ plugin: true })).toBe(false);
    // A hello without a method list, or none yet: unknown.
    expect(withoutPlugin({ plugin: null })).toBe(false);
    expect(withoutPlugin(undefined)).toBe(false);
  });
});

describe("a long reason behind the browser's i (#1296)", () => {
  const failed = (error: string): Step => ({
    id: "tool:f1",
    kind: "tool",
    title: "Browser",
    toolName: "browser",
    toolCallId: "f1",
    status: "failed",
    startedAt: 1_000,
    endedAt: 2_000,
    argsText: null,
    output: null,
    result: null,
    error: null,
    approvalId: null,
    failureKind: null,
    truncated: false,
    replaceable: false,
    correction: 0,
    continuation: null,
    raw: null,
    rawSize: null,
    args: { action: "open", url: "https://example.org/" },
    details: { error },
  });
  const run = newRun("r1", { state: "completed", origin: "history", bound: true }, 1_000);
  // Longer than the step's card line holds (120 characters).
  const long = `The browser couldn't open the page because ${"the profile it was given ".repeat(4)}was locked by another window.`;

  it("the i holds the whole first sentence, not the card line's shortened one", () => {
    expect(long.length).toBeGreaterThan(120);
    const reason = browserReason(failed(`${long} Run \`browser doctor\` to see why.`), run);
    expect(computerWords.reasonDetail(reason)).toBe(long);
  });

  it("a reason the card line holds whole is that line, as before", () => {
    expect(computerWords.reasonDetail(browserReason(failed("No display is attached."), run))).toBe(
      "No display is attached.",
    );
  });
});

describe("the gateway's own route, without the plugin (#28)", () => {
  const pane = (change: Partial<ComputerPane>): ComputerPane =>
    ({
      viewer: "v1",
      key: "agent:pip:trip",
      botId: "pip",
      availability: "ready",
      route: "native",
      error: null,
      browser: "running",
      tabs: [],
      tabsOmitted: 0,
      checkedAt: 1,
      shown: null,
      view: null,
      stop: null,
      ...change,
    }) as ComputerPane;
  const tab = { targetId: "T", url: "http://127.0.0.1:1/p", title: "P", lease: null };

  it("F-140: the screen stands on that route for a task that used the browser, with a tab of its own or the admin sentence", () => {
    expect(nativeScreen({ native: true }, pane({ tabs: [tab], shown: "T" }), true)).toBe(true);
    expect(nativeScreen({ native: true }, pane({ availability: "needs-admin" }), true)).toBe(true);
  });

  it("F-141: otherwise the tab shows what the gateway reports, as before", () => {
    // No route in the hello, a task that never used the browser, or nothing of the task's to show.
    expect(nativeScreen({ native: false }, pane({ tabs: [tab] }), true)).toBe(false);
    expect(nativeScreen({ native: true }, pane({ tabs: [tab] }), false)).toBe(false);
    expect(nativeScreen({ native: true }, pane({ tabs: [] }), true)).toBe(false);
    // The plugin's route is never this one.
    expect(nativeScreen({ native: true }, pane({ route: "plugin", tabs: [tab] }), true)).toBe(
      false,
    );
  });
});

describe("F-690: ComputerTab hides NoScreenControl when This Mac is present", () => {
  const bot: Bot = {
    id: "otto",
    name: "Otto",
    emoji: null,
    avatarUrl: null,
    theme: null,
    model: null,
    isDefault: true,
  };
  it("#3348: a paired manager can grant the service bot Mac access without a Computer tab", () => {
    const connection = {
      ...initialState.connection,
      engine: true as const,
      scopes: ["manage"],
      macComputer: true,
      macAccessOnly: true,
    };
    const managed = { ...bot, canUseMac: false };
    expect(availableMac(connection)).toBeDefined();
    expect(availableScreen(connection, managed)).toBeUndefined();
    expect(availableScreen({ ...connection, macAccessOnly: false }, managed)).toBeDefined();
  });

  const refusedText = JSON.stringify({
    status: "error",
    tool: "computer",
    error: "COMPUTER_DRIVER_UNAVAILABLE: the Gateway desktop provider is unavailable",
  });
  const refusedStep: Step = {
    id: "tool:c1",
    kind: "tool",
    title: "Computer",
    toolName: "computer",
    toolCallId: "c1",
    status: "failed",
    startedAt: 1_000,
    endedAt: 2_000,
    argsText: null,
    output: null,
    result: { text: refusedText, totalChars: refusedText.length },
    error: null,
    approvalId: null,
    failureKind: null,
    truncated: false,
    replaceable: false,
    correction: 0,
    continuation: null,
    raw: null,
    rawSize: null,
    args: { action: "screenshot" },
    details: {
      status: "error",
      tool: "computer",
      error: "COMPUTER_DRIVER_UNAVAILABLE: the Gateway desktop provider is unavailable",
    },
  };
  const transcript: Transcript = {
    key: "agent:otto:main",
    questions: [],
    runs: [
      {
        ...newRun("r1", { state: "completed", origin: "history", bound: true }, 1_000),
        steps: [refusedStep],
      },
    ],
  } as unknown as Transcript;

  function renderTab(thisMacStatus: ThisMacStatus): string {
    const computer = {
      ...initialComputerState,
      thisMac: { status: thisMacStatus, bot: thisMacStatus === "working" ? "Otto" : null },
    };
    const state = { ...initialState, computer };
    const bridge = {
      info: { kind: "desktop", version: "test" },
      getState: () => state,
      subscribe: () => () => {},
      send: async () => {},
      invoke: async () => undefined,
    } as unknown as ClawtrateBridge;
    return renderToStaticMarkup(
      createElement(BridgeProvider, {
        bridge,
        children: createElement(HelpProvider, {
          open: () => {},
          children: createElement(ComputerTab, {
            bridge,
            bot,
            taskKey: "agent:otto:main",
            transcript,
            computer,
            connection: { ...initialState.connection, status: "connected" },
            working: false,
            interactive: true,
            visible: true,
            announce: () => {},
            onShowInChat: () => {},
            onShowQuestion: () => {},
            onRequestAccess: null,
          }),
        }),
      }),
    );
  }

  it("F-690: shows the no-screen-control guidance when This Mac is unavailable, and hides it when This Mac is shown", () => {
    expect(renderTab("unavailable")).toContain('data-testid="computer-no-screen"');
    for (const status of ["off", "awake", "working"] as const) {
      const html = renderTab(status);
      expect(html, status).not.toContain('data-testid="computer-no-screen"');
      expect(html, status).not.toContain("can&#x27;t control its computer&#x27;s screen yet");
    }
  });
});

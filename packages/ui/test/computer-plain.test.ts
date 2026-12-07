// What the Computer tab leaves out without the computer plugin, and what its gateway-desktop line
// says (#1243). A gateway with the plugin keeps every row as before.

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
import { ComputerTab, nativeScreen } from "../src/work/ComputerTab.tsx";
import { describe, expect, it } from "vitest";
import {
  afterRead,
  browserReason,
  desktopLine,
  prepareResult,
  withoutPlugin,
} from "../src/work/computer-plain.ts";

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

describe("the gateway's desktop (F-150, #1243)", () => {
  it("an idle desktop, not prepared and with no reason, says nothing", () => {
    expect(desktopLine({ available: false, error: null }, null)).toBeNull();
    expect(desktopLine({ available: true, error: null }, null)).toBeNull();
    expect(desktopLine(null, null)).toBeNull();
  });

  it("an unavailable desktop with a reason says so, the reason scrubbed behind the i", () => {
    expect(
      desktopLine(
        { available: false, error: "COMPUTER_HOST_BUSY: The desktop is busy. Run x." },
        null,
      ),
    ).toEqual({ kind: "unavailable", detail: "The desktop is busy." });
  });

  it("after a failed prepare: says what it found, with no button until the tab is next opened", () => {
    const failed = prepareResult({ available: false, error: "The display didn't start." });
    expect(failed).toEqual({ reason: "The display didn't start." });
    expect(desktopLine({ available: false, error: null }, failed)).toEqual({
      kind: "prepare-failed",
      detail: "The display didn't start.",
      again: false,
    });
    // A later plain read, with the reason gone, keeps what the prepare found.
    expect(afterRead(failed, { available: false, error: null }, true)).toBe(failed);
    // A prepare that worked says nothing.
    expect(prepareResult({ available: true, error: null })).toBeNull();
    // A refused or rejected prepare is a failed one (core keeps its error as the desktop's).
    expect(prepareResult({ available: false, error: "The desktop is busy." })).toEqual({
      reason: "The desktop is busy.",
    });
    // A failed prepare with no reason still says it failed, with no "i".
    expect(desktopLine(null, { reason: null })).toEqual({
      kind: "prepare-failed",
      detail: null,
      again: false,
    });
  });

  it("F-150: opened again after a failed prepare, the gateway now silent about the reason, the statement stays and Prepare it again is offered", () => {
    const failed = prepareResult({ available: false, error: "The display didn't start." });
    // The gateway retired the desktop: a read on reopening has no reason.
    const kept = afterRead(failed, { available: false, error: null }, true);
    expect(desktopLine({ available: false, error: null }, kept, true)).toEqual({
      kind: "prepare-failed",
      detail: "The display didn't start.",
      again: true,
    });
    // A desktop never tried, idle with no reason, still says nothing, opened again or not.
    expect(desktopLine({ available: false, error: null }, null, true)).toBeNull();
  });

  it("F-150: a read begun while the prepare was out keeps its result, whatever it says", () => {
    const failed = { reason: "The display didn't start." };
    expect(afterRead(failed, { available: false, error: null }, false)).toBe(failed);
    expect(afterRead(failed, { available: true, error: null }, false)).toBe(failed);
    expect(afterRead(failed, null, false)).toBe(failed);
  });

  it("F-150: a newer status that says the desktop is available ends the kept failure", () => {
    const failed = { reason: "The display didn't start." };
    expect(afterRead(failed, { available: true, error: null }, true)).toBeNull();
    // Still not available, with or without a reason: the failure stays said, once.
    expect(afterRead(failed, { available: false, error: "No display is attached." }, true)).toBe(
      failed,
    );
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
      info: { kind: "desktop", version: "test", devGateway: null },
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

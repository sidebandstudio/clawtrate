// F-616: while OpenClaw restarts, every place that says the connection's state says
// "Restarting OpenClaw…", from core's `connection.restart` and its deadline, through one function
// (`connectionAway`); without it each says what it always did, and an update this app follows
// says its own words everywhere instead.
import {
  emptyActivity,
  initialSetupState,
  initialState,
  newRun,
  type ClawtrateState,
  type ConnectionState,
  type OpenClawUpdateState,
  type Run,
  type Step,
  type Transcript,
} from "@clawtrate/core";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { ConnectScreen } from "../src/ConnectScreen.tsx";
import { composerFor, statusLineFor } from "../src/live.ts";
import { presenceWords } from "../src/Rail.tsx";
import { connectionAway, connectionHeard, RESTARTING_WORDS } from "../src/restarting.ts";
import { gatewayDot, gatewayProblem, gatewayState } from "../src/Settings.tsx";
import { SetupFlow } from "../src/setup/Setup.tsx";
import { stripFor } from "../src/StatusStrip.tsx";
import type { ClawtrateBridge, HostInfo } from "@clawtrate/core";

// The wall clock now: a restart's deadline is read against it.
const NOW = Date.now();
const RESTART = { cause: "announced" as const, since: NOW, until: NOW + 180_000 };
const up: ConnectionState = {
  ...initialState.connection,
  status: "connected",
  gatewayUrl: "wss://gateway.example",
  gatewayId: "gw-a",
  target: 1,
};
const down: ConnectionState = { ...up, status: "reconnecting", retryAt: NOW + 4_000 };
const with_ = (connection: ConnectionState, patch: Partial<ClawtrateState> = {}) =>
  ({ ...initialState, connection, ...patch }) as ClawtrateState;
const strip = (s: ClawtrateState) => stripFor(s, "dropped", null);
const footer = (s: ClawtrateState) => presenceWords(s.connection, false, connectionAway(s));

const updating = (run: NonNullable<OpenClawUpdateState["run"]>): OpenClawUpdateState => ({
  run,
  starting: false,
  blocked: null,
  error: null,
  looking: false,
  lookFailed: false,
});

const step: Step = {
  id: "tool:read",
  kind: "tool",
  title: "read",
  toolName: "read",
  toolCallId: "read",
  status: "running",
  startedAt: NOW,
  endedAt: null,
  argsText: { text: '{"path":"/var/log/backup.log"}', totalChars: 30 },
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
};
const reading: Run = newRun(
  "run-1",
  { state: "running", origin: "local", bound: true, reportedStartAt: NOW, steps: [step] },
  NOW,
);
const transcript: Transcript = {
  ...emptyActivity,
  linkedRuns: {},
  interSession: [],
  mcpTools: {},
  sessionKey: "agent:otto:a",
  status: "ready",
  items: [],
  error: null,
  hasMore: false,
  live: null,
  loadedAt: NOW,
  runs: [reading],
};

describe("F-616: the connection strip while OpenClaw restarts", () => {
  it("lost, it says Restarting OpenClaw… with saved messages and Retry, and no countdown", () => {
    for (const status of ["reconnecting", "connecting"] as const) {
      expect(strip(with_({ ...down, status, restart: RESTART }))).toEqual({
        tone: "warn",
        text: "Restarting OpenClaw…",
        more: "showing saved messages",
        action: "retry",
        countdown: false,
      });
    }
  });

  it("announced while the connection is still up, it says so with nothing to press", () => {
    expect(strip(with_({ ...up, restart: RESTART }))).toEqual({
      tone: "warn",
      text: "Restarting OpenClaw…",
      more: null,
      action: null,
      countdown: false,
    });
  });

  it("without a restart, or once its wait ran out, each state reads as it always did", () => {
    expect(strip(with_(down))).toEqual({
      tone: "warn",
      text: "Reconnecting",
      more: "showing saved messages",
      action: "retry",
      countdown: true,
    });
    expect(strip(with_({ ...down, restart: null }))?.text).toBe("Reconnecting");
    expect(stripFor(with_(up), "none", null)).toBeNull();
    // A connection that stopped says why, whatever core last kept.
    const stopped = { ...down, status: "error" as const, restart: RESTART, error: null };
    expect(strip(with_(stopped))?.text).toBe("Can't reach gateway.example");
    expect(strip(with_({ ...down, status: "disconnected", restart: RESTART }))?.text).toBe(
      "Disconnected",
    );
  });

  it("an update this device follows keeps the update's words: the restart is one of its steps", () => {
    const run = {
      runId: "3f2b8c1d-4e5a-4b6c-8d7e-9f0a1b2c3d4e",
      gatewayId: "gw-a",
      mine: true,
      from: "2026.10.6",
      to: "2026.11.10",
      phase: "restarting" as const,
      outcome: "running" as const,
      reason: null,
      note: null,
      reported: null,
    };
    const s = with_({ ...down, restart: RESTART }, { openclawUpdating: updating(run) });
    expect(strip(s)?.text).toBe("Updating OpenClaw to 2026.11.10");
    expect(footer(s)).toBe("Updating OpenClaw…");
  });

  it("past its deadline by the wall clock, a restart core still keeps reads as lost, as any other", () => {
    const lapsed = { ...RESTART, since: NOW - 180_001, until: NOW - 1 };
    const s = with_({ ...down, restart: lapsed });
    expect(connectionAway(s)).toBeNull();
    expect(strip(s)?.text).toBe("Reconnecting");
    expect(footer(s)).toBe("Reconnecting…");
    expect(gatewayState(s.connection)).toBe("Offline");
    expect(connectionHeard(s.connection, connectionAway(s))).toBe("Reconnecting");
  });
});

describe("F-616: the footer, Settings and what is announced", () => {
  it("the footer says Restarting OpenClaw… up or down, and Reconnecting… without one", () => {
    expect(footer(with_({ ...down, restart: RESTART }))).toBe(RESTARTING_WORDS);
    expect(footer(with_({ ...up, restart: RESTART }))).toBe(RESTARTING_WORDS);
    expect(footer(with_(down))).toBe("Reconnecting…");
    expect(footer(with_(up))).toBe("Connected");
  });

  it("Settings › Gateway says Restarting OpenClaw…, not Offline", () => {
    expect(gatewayState({ ...down, restart: RESTART })).toBe("Restarting OpenClaw…");
    expect(gatewayState(down)).toBe("Offline");
    expect(gatewayState({ ...down, retryAt: null })).toBe("Connecting");
    expect(gatewayState({ ...down, status: "error", restart: RESTART })).toBe("Offline");
    // Its dot is the one a connection on its way back has.
    const restarting = { ...down, restart: RESTART };
    expect(gatewayDot(gatewayState(restarting), connectionAway(with_(restarting)))).toBe(
      "connecting",
    );
    expect(gatewayDot(gatewayState(down), null)).toBe("error");
  });

  it("Settings › Gateway shows no Can't reach the gateway alert while it restarts; a stop's reason stays", () => {
    const unreachable = {
      code: "UNREACHABLE",
      message: "Nothing answered at gateway.example.",
      hint: "Check that the gateway is running and that the address is right.",
    };
    // A reconnect attempt during the restart found the port shut: that is the restart.
    expect(gatewayProblem({ ...down, restart: RESTART, error: unreachable })).toBeNull();
    // Without a restart, or past its deadline, the alert is back.
    expect(gatewayProblem({ ...down, error: unreachable })?.title).toBe("Can't reach the gateway");
    const lapsed = { ...RESTART, until: NOW - 1 };
    expect(gatewayProblem({ ...down, restart: lapsed, error: unreachable })?.title).toBe(
      "Can't reach the gateway",
    );
    // What ends a connection stays said, whatever core last kept.
    const mismatch = {
      code: "PROTOCOL_MISMATCH",
      message: "This gateway speaks another protocol.",
      hint: null,
      protocol: { gateway: 2, client: 3 },
    };
    expect(gatewayProblem({ ...down, restart: RESTART, error: mismatch })?.title).toBe(
      "This gateway speaks another protocol",
    );
  });

  it("the conversation announces Restarting OpenClaw before the close and during reconnect", () => {
    for (const status of ["connected", "connecting", "reconnecting"] as const) {
      const connection = { ...up, status, restart: RESTART };
      expect(connectionHeard(connection, connectionAway(with_(connection)))).toBe(
        "Restarting OpenClaw",
      );
    }
    expect(connectionHeard(down, null)).toBe("Reconnecting");
    expect(connectionHeard(up, null)).toBe("Connected");
  });
});

describe("F-616: the run line and the composer while OpenClaw restarts", () => {
  it("the run line says Restarting OpenClaw with what was last seen, before the close too", () => {
    const lost = { connected: false, interactive: true };
    expect(
      statusLineFor(reading, transcript, { ...lost, away: "Restarting OpenClaw" }).phrase,
    ).toBe("Restarting OpenClaw. Last seen reading backup.log");
    expect(statusLineFor(reading, transcript, lost).phrase).toBe(
      "Reconnecting. Last seen reading backup.log",
    );
    // Still connected (announced, not yet closed): the gateway is going away, so what the run
    // last showed is last seen, said the same way.
    expect(
      statusLineFor(reading, transcript, {
        connected: true,
        interactive: true,
        away: "Restarting OpenClaw",
      }).phrase,
    ).toBe("Restarting OpenClaw. Last seen reading backup.log");
    expect(statusLineFor(reading, transcript, { connected: true, interactive: true }).phrase).toBe(
      "Reading backup.log",
    );
  });

  it("the composer says the restart, connected or not", () => {
    const offline = { bot: "Otto", connected: false, chosen: null };
    for (const runs of [[], [reading]]) {
      const shown = { ...transcript, runs };
      expect(composerFor(shown, { ...offline, away: "Restarting OpenClaw" }).placeholder).toBe(
        "Restarting OpenClaw. Messages send when it's back.",
      );
      expect(composerFor(shown, offline).placeholder).toBe(
        "Offline. Messages send when you reconnect.",
      );
      // Announced, not yet closed: a message goes now, and its answer comes once it's back.
      const connected = composerFor(shown, {
        ...offline,
        connected: true,
        away: "Restarting OpenClaw",
      });
      expect(connected.placeholder).toBe("Restarting OpenClaw. Replies come when it's back.");
      expect(connected.offline).toBe(false);
    }
  });
});

/** Every place that says the connection, for one state, as the shell gives each its words. */
function everySurface(s: ClawtrateState) {
  const away = connectionAway(s);
  const connected = s.connection.status === "connected";
  return {
    strip: strip(s)?.text ?? null,
    footer: footer(s),
    settings: gatewayState(s.connection, away),
    heard: connectionHeard(s.connection, away),
    runLine: statusLineFor(reading, transcript, {
      connected,
      interactive: true,
      away: away?.lead ?? null,
    }).phrase,
    composer: composerFor(transcript, {
      bot: "Otto",
      connected,
      chosen: null,
      away: away?.lead ?? null,
    }).placeholder,
  };
}

describe("F-616: one source decides the words for every place", () => {
  it("announced, before the socket closes, every place says the restart", () => {
    const said = everySurface(with_({ ...up, restart: RESTART }));
    for (const [where, words] of Object.entries(said))
      expect(words, where).toMatch(/^Restarting OpenClaw/);
  });

  it("dropped while it restarts, every place says the restart", () => {
    const said = everySurface(with_({ ...down, restart: RESTART }));
    for (const [where, words] of Object.entries(said))
      expect(words, where).toMatch(/^Restarting OpenClaw/);
  });

  it("during an update this device follows, every place says the update, none the restart", () => {
    const run = {
      runId: "3f2b8c1d-4e5a-4b6c-8d7e-9f0a1b2c3d4e",
      gatewayId: "gw-a",
      mine: true,
      from: "2026.10.6",
      to: "2026.11.10",
      phase: "restarting" as const,
      outcome: "running" as const,
      reason: null,
      note: null,
      reported: null,
    };
    const said = everySurface(
      with_({ ...down, restart: RESTART }, { openclawUpdating: updating(run) }),
    );
    expect(said).toEqual({
      strip: "Updating OpenClaw to 2026.11.10",
      footer: "Updating OpenClaw…",
      settings: "Updating OpenClaw…",
      heard: "Updating OpenClaw to 2026.11.10",
      runLine: "Updating OpenClaw. Last seen reading backup.log",
      composer: "Updating OpenClaw. Messages send when it's back.",
    });
  });

  it("without a restart or an update, none of them says either", () => {
    for (const connection of [up, down]) {
      const said = everySurface(with_(connection));
      for (const [where, words] of Object.entries(said))
        expect(words ?? "", where).not.toMatch(/Restarting|Updating/);
    }
  });
});

describe("F-616: first setup's connecting screens say a restart Settings says", () => {
  const info: HostInfo = {
    kind: "desktop",
    version: "test",
    devGateway: null,
    setup: { look: true, pair: true, platform: "darwin", local: true },
  };
  const render = (child: ReactElement) =>
    renderToStaticMarkup(
      createElement(BridgeProvider, { bridge: { info } as ClawtrateBridge, children: child }),
    );
  const setupScreen = (connection: ConnectionState) =>
    render(
      createElement(SetupFlow, {
        view: "here",
        onView: () => {},
        info,
        connection,
        setup: { ...initialSetupState, phase: "connecting", step: 2 },
      }),
    );

  it("setup's Connecting screen, with the first roster still being read, announced and then dropped", () => {
    for (const connection of [
      { ...up, restart: RESTART },
      { ...down, restart: RESTART },
    ]) {
      const html = setupScreen(connection);
      expect(html).toContain("Connecting");
      expect(html).toContain(`data-testid="setup-away">${RESTARTING_WORDS}</p>`);
      expect(gatewayState(connection)).toBe(RESTARTING_WORDS);
    }
    expect(setupScreen(down)).not.toContain("setup-away");
  });

  it("a typed gateway's first connect keeps its steps, saying the restart, with no alert", () => {
    const { setup: _, ...typed } = info;
    const html = render(
      createElement(ConnectScreen, {
        info: typed,
        connection: {
          ...down,
          restart: RESTART,
          error: {
            code: "UNREACHABLE",
            message: "Nothing answered at gateway.example.",
            hint: null,
          },
        },
        discovery: initialState.discovery,
      }),
    );
    expect(html).toContain('data-testid="setup-steps"');
    expect(html).toContain(RESTARTING_WORDS);
    expect(html).not.toContain("Nothing answered");
  });
});

// Settings on the engine: each row whose every command the engine refuses is gone, with nothing
// empty left behind; a row the engine doesn't answer yet is one grey line; on a gateway every
// section is drawn as before.
import {
  initialAccountsState,
  initialState,
  type AccountsState,
  type ClawtrateBridge,
  type ClawtrateState,
  type ConnectionState,
  type GatewayAccount,
  type HostInfo,
} from "@clawtrate/core";
import type * as React from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { Settings, type SettingsSection } from "../src/Settings.tsx";

// Drawn once on the server: a store's snapshot is its current one.
vi.mock("react", async (importOriginal) => {
  const react = await importOriginal<typeof React>();
  return {
    ...react,
    useSyncExternalStore: <T>(
      subscribe: (listener: () => void) => () => void,
      get: () => T,
      server?: () => T,
    ) => react.useSyncExternalStore(subscribe, get, server ?? get),
  };
});

const CODEX: GatewayAccount = {
  id: "codex:codex",
  provider: "codex",
  label: "Default",
  type: null,
  status: "ok",
  expiresAt: null,
  kind: "subscription",
  made: null,
  keptBy: null,
  logoutSupported: false,
  title: "Your ChatGPT plan",
  detail: "Through Codex on this Mac.",
};

const accounts: AccountsState = {
  ...initialAccountsState,
  status: "ready",
  modelsStatus: "ready",
  labels: true,
  accounts: [CODEX],
};

const connectionOf = (engine: boolean): ConnectionState => ({
  ...initialState.connection,
  status: "connected",
  gatewayUrl: "ws://127.0.0.1:1/ws",
  gatewayId: "gw",
  target: 1,
  connectedAt: 9,
  serverVersion: "2026.10.6",
  canWrite: true,
  canAdmin: true,
  ...(engine ? { engine: true as const, computer: "this Mac" } : {}),
});

const info = { kind: "desktop", version: "1.0.0", readOnly: false } as HostInfo;

function draw(section: SettingsSection, engine: boolean): string {
  const connection = connectionOf(engine);
  const state: ClawtrateState = { ...initialState, connection, accounts };
  const bridge = {
    info,
    getState: () => state,
    subscribe: () => () => {},
    send: () => new Promise(() => {}),
    invoke: () => new Promise(() => {}),
  } as unknown as ClawtrateBridge;
  return renderToStaticMarkup(
    createElement(BridgeProvider, {
      bridge,
      children: createElement(Settings, {
        connection,
        info,
        accounts,
        checkIns: undefined,
        bots: [],
        waitingMessages: "",
        initialSection: section,
        updateReading: {
          snapshot: null,
          localChoice: null,
          working: false,
          message: null,
          pending: null,
        } as never,
        onClose: () => {},
      }),
    }),
  ).replaceAll("&#x27;", "'");
}

/** The settings list's sections, by name. */
const nav = (html: string) =>
  [...html.matchAll(/class="b-nav-item"[^>]*>([^<]+)</g)].map(([, name]) => name);

/** Each card's label on the section shown. */
const groups = (html: string) =>
  [...html.matchAll(/<h4 class="b-group[^"]*"[^>]*>(?:<span>)?([^<]+)/g)].map(([, name]) => name);

// The dialog keeps the control that opened it: none here.
beforeAll(() => vi.stubGlobal("document", { activeElement: null }));

describe("Settings on the engine", () => {
  it("has no Computer section; a gateway's list is unchanged", () => {
    const gateway = ["Accounts", "General", "Computer", "Usage", "Gateway", "Updates"];
    expect(nav(draw("general", false))).toEqual(gateway);
    expect(nav(draw("general", true))).toEqual(gateway.filter((name) => name !== "Computer"));
    // A section kept from a gateway's visit opens on Accounts instead.
    expect(draw("computer", true)).toContain('<h3 id="b-section-title" tabindex="-1">Accounts');
  });

  it("General: no other chats, bot voice, skills or bot guides; turn limit and check-ins say they aren't available yet", () => {
    const gateway = draw("general", false);
    for (const row of ["Other chats", "Bot voice", "Skills", "Turn time limit", "Check-ins"])
      expect(gateway).toContain(row);
    expect(gateway).toContain('data-testid="turn-limit"');

    const html = draw("general", true);
    for (const row of ["Other chats", "Bot voice", "Skills", "skill library", "AGENTS.md"])
      expect(html).not.toContain(row);
    expect(html).not.toContain('data-testid="turn-limit"');
    expect(html).toContain("Turn time limit isn't available yet.");
    expect(html).toContain("Check-ins isn't available yet.");
    // The line names the thing itself: no title over it.
    expect(html).not.toContain("<span>Turn time limit</span>");
    expect(html).not.toContain("<span>Check-ins</span>");
    // Every card keeps a row: Conversation's switches, and Bots' Check-ins.
    expect(groups(html)).toEqual(["Conversation", "Bots"]);
  });

  it("Gateway: no device approval, T3 Code, OpenClaw on this Mac or OpenClaw settings", () => {
    const gateway = draw("gateway", false);
    expect(gateway).toContain("OpenClaw settings");
    expect(groups(gateway)).toContain("Advanced");

    const html = draw("gateway", true);
    expect(html).not.toContain("OpenClaw");
    expect(html).not.toContain("T3 Code");
    expect(groups(html)).toEqual(["This gateway"]);
  });

  it("Updates: the app's own updates alone, no OpenClaw", () => {
    expect(draw("updates", true)).not.toContain("OpenClaw");
    expect(groups(draw("updates", true))).toEqual(["Clawtrate on this device"]);
  });

  it("Usage: the limits alone, no counts or budgets", () => {
    const gateway = draw("usage", false);
    for (const part of ["Provider limits", "By bot", "Budgets"]) expect(gateway).toContain(part);
    expect(gateway).toContain('id="limits-note"');

    const html = draw("usage", true);
    expect(groups(html)).toEqual(["Provider limits"]);
    expect(html).not.toContain("Budget");
    expect(html).not.toContain("gateway");
  });

  it("Accounts: no sign-in or Claude plan of the gateway's; connecting and the default model aren't available yet", () => {
    const gateway = draw("accounts", false);
    expect(gateway).toContain('data-open="connect"');
    expect(gateway).toContain('data-testid="existing-sign-in"');
    expect(gateway).toContain('data-page="models"');
    expect(gateway).toContain("Your gateway signs in");
    expect(gateway).toContain("Default · Not used yet");

    const html = draw("accounts", true);
    expect(html).not.toContain('data-open="connect"');
    expect(html).not.toContain('data-testid="existing-sign-in"');
    expect(html).not.toContain('data-page="models"');
    expect(html).not.toContain("gateway");
    expect(html).toContain("Connecting an account isn't available yet.");
    expect(html).toContain("Default model isn't available yet.");
    expect(html).not.toContain("<span>Default model</span>");
    expect(html).not.toContain("Connect an account<");
    // Who uses an account is the gateway's binding: the engine keeps none, so it isn't said.
    expect(html).toContain('<span class="b-choice-sub">Default</span>');
  });
});

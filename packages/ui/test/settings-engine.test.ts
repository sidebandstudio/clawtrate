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

const ready: AccountsState = {
  ...initialAccountsState,
  status: "ready",
  modelsStatus: "ready",
  labels: true,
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

function draw(section: SettingsSection, engine: boolean, list = [CODEX], host = info): string {
  const connection = connectionOf(engine);
  const accounts: AccountsState = { ...ready, accounts: list };
  const state: ClawtrateState = { ...initialState, connection, accounts };
  const bridge = {
    info: host,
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
        info: host,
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
  it("names the Gateway section Machines and Accounts Providers, and opens Machines for the machines' section; a gateway's list is unchanged", () => {
    const gateway = ["Accounts", "General", "Computer", "Usage", "Gateway", "Updates"];
    expect(nav(draw("general", false))).toEqual(gateway);
    expect(nav(draw("general", true))).toEqual([
      "Providers",
      "General",
      "Usage",
      "Machines",
      "Updates",
    ]);
    // A section kept from a gateway's visit, or asked for by name, opens the engine's Machines.
    for (const html of [draw("computer", true), draw("gateway", true)])
      expect(html).toContain('<h3 id="b-section-title" tabindex="-1">Machines');
  });

  it("General: no other chats, bot voice, check-ins, skills or bot guides; the turn limit is set as on a gateway", () => {
    const gateway = draw("general", false);
    for (const row of ["Other chats", "Bot voice", "Skills", "Turn time limit", "Check-ins"])
      expect(gateway).toContain(row);
    expect(gateway).toContain('data-testid="turn-limit"');

    const html = draw("general", true);
    for (const row of [
      "Other chats",
      "Bot voice",
      "Check-ins",
      "Skills",
      "skill library",
      "AGENTS.md",
    ])
      expect(html).not.toContain(row);
    // The engine keeps the limit and stops a turn at it: the same control as a gateway's.
    expect(html).toContain('data-testid="turn-limit"');
    expect(html).not.toContain("Turn time limit isn't available yet.");
    expect(html).not.toContain("Check-ins aren't available yet.");
    // The engine stops every turn at it, whichever device started it.
    expect(html).toContain(
      "Stops any bot's turn that runs this long, whichever device started it.",
    );
    expect(gateway).toContain("Stops a turn started on this device when it runs this long.");
    // The line names the thing itself: no title over it.
    expect(html).not.toContain("<span>Turn time limit</span>");
    // Bots has no row left on the engine, so no card.
    expect(groups(html)).toEqual(["Conversation"]);
  });

  it("Machines: this Mac where the bots live, running, Add a machine and a phone; nothing of a gateway's", () => {
    const gateway = draw("gateway", false);
    for (const part of ["OpenClaw settings", "Use another gateway", ">Switch<", ">Disconnect<"])
      expect(gateway).toContain(part);

    const html = draw("gateway", true);
    expect(html).toContain('This Mac<span class="mh-tag">Your bots</span>');
    // The bots live here, and there are none yet.
    expect(html).toContain("<small>No bots yet. Bots here work while this Mac is on.</small>");
    expect(html).toMatch(/data-testid="gateway-state">.*Running<\/span>/);
    expect(html).toContain("Add a machine");
    expect(html).toContain("Connect a phone to this Mac");
    for (const gone of [">Switch<", ">Disconnect<", "Use another gateway", "pairing", "OpenClaw"])
      expect(html).not.toContain(gone);
    expect(html).not.toContain("T3 Code");
    expect(groups(html)).toEqual([]);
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
    expect(groups(html)).toEqual(["Limits"]);
    expect(html).not.toContain("Budget");
    expect(html).not.toContain("gateway");
  });

  it("Providers: an agent that couldn't be checked says so, with Check again and nothing else to do", () => {
    const html = draw("accounts", true, [{ ...CODEX, status: "unchecked" }]);
    expect(html).toContain("Couldn't check Codex.");
    expect(html).toContain(">Check again</button>");
    expect(html).not.toContain("Connected");
    for (const offer of ["Not on this Mac", "Not signed in", "Needs sign-in", "Install", "Sign in"])
      expect(html).not.toContain(offer);
    // A ready one offers no Check again.
    expect(draw("accounts", true)).not.toContain("Check again");
    // A gateway's status of "unchecked" is nothing of the engine's: the row is as ever.
    const { title: _title, detail: _detail, ...plain } = CODEX;
    const gateway = draw("accounts", false, [{ ...plain, status: "unchecked" }]);
    expect(gateway).not.toContain("Couldn't check");
    expect(gateway).not.toContain("Check again");
    expect(gateway).toBe(draw("accounts", false, [plain]));
  });

  it("Providers: a program that isn't on this Mac says so on its row and its page, not that it needs a sign-in", () => {
    const html = draw("accounts", true, [{ ...CODEX, id: "codex:work", status: "not-found" }]);
    expect(html).toContain("Not on this Mac");
    expect(html).not.toContain("Needs sign-in");
  });

  it("Providers: no sign-in or Claude plan of the gateway's, no connecting or default model", () => {
    // A gateway's account carries no title or line of the engine's.
    const { title: _title, detail: _detail, ...plain } = CODEX;
    const gateway = draw("accounts", false, [plain]);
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
    // Providers: no line about adding, no default model, no New bots card, no group label.
    expect(html).not.toContain("isn't available yet");
    expect(html).not.toContain("Default model");
    expect(groups(html)).toEqual([]);
    // Each subscription by its agent and its own name: the agent alone with no plan reported.
    expect(html).toContain('<span class="b-choice-name">Codex</span>');
    expect(html).toContain('aria-label="Codex, No bots yet. Open."');

    // With no subscriptions: no empty card.
    const none = draw("accounts", true, []);
    expect(none).not.toContain('data-testid="providers"');
    expect(none).not.toContain("No accounts yet");
  });

  it("F-561: a Beta numbered with three numbers says Beta in the list's foot before any update reading", () => {
    const foot = (html: string) => /data-testid="settings-version">([^<]+)</.exec(html)?.[1];
    const beta = { ...info, version: "0.2.2", runningTrack: "nightly" } as const;
    expect(foot(draw("general", true, [CODEX], beta))).toBe("Clawtrate Beta · 0.2.2");
    expect(foot(draw("general", true, [CODEX], { ...beta, runningTrack: "stable" }))).toBe(
      "Clawtrate 0.2.2",
    );
    expect(foot(draw("general", true))).toBe("Clawtrate 1.0.0");
  });
});

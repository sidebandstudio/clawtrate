// Settings › OpenClaw › All OpenClaw settings (docs/design/gateway-settings.md section 5): a row's
// words and control. A switch and a choice are offered, a choice as a button that opens its
// options; a number shows its value; a text, a list, a map and a secret show only "Set" or "Not set"; a setting another part writes says where;
// the help and the key sit behind an "i". Every value is made up.
import {
  initialAccountsState,
  initialState,
  type ClawtrateBridge,
  type ConnectionState,
  type HostInfo,
  type SettingRow,
} from "@clawtrate/core";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { rowValueWords, SettingRowView } from "../src/bots/AllSettings.tsx";
import { readValueWords } from "../src/bots/SettingsFoot.tsx";
import { OPENCLAW_SETTINGS_NAME, useOpenClawPages } from "../src/bots/OpenClawSection.tsx";
import { SETTINGS_PAGES } from "../src/Settings.tsx";

// A choice's button measures the window as it draws, which a static render has none of.
vi.stubGlobal("innerHeight", 900);
vi.stubGlobal("innerWidth", 1440);

const info: HostInfo = { kind: "desktop", version: "test", devGateway: null, fullControl: true };
const connection: ConnectionState = {
  ...initialState.connection,
  status: "connected",
  canWrite: true,
  canAdmin: true,
};

const base: SettingRow = {
  path: "browser.tabCleanup.enabled",
  label: "Close the browser's idle tabs",
  help: "Closes tabs OpenClaw's browser hasn't used for a while.",
  group: "Browser",
  kind: "switch",
  check: {},
  secret: false,
  owner: null,
  set: true,
  value: true,
  reload: "restart",
  offered: true,
};
const choice: Partial<SettingRow> = {
  path: "discovery.mdns.mode",
  label: "Show OpenClaw to nearby devices",
  kind: "choice",
  check: { choices: ["off", "minimal", "full"] },
  value: "off",
  offered: true,
};

const render = (node: ReactNode) =>
  renderToStaticMarkup(
    createElement(BridgeProvider, {
      bridge: {
        info,
        getState: () => ({ connection }),
        subscribe: () => () => {},
      } as unknown as ClawtrateBridge,
      children: node,
    }),
  );

const row = (over: Partial<SettingRow>, admin = true, extra: Record<string, unknown> = {}) =>
  render(
    createElement(SettingRowView, {
      row: { ...base, ...over },
      admin,
      waiting: null,
      problem: null,
      onChange: () => {},
      ...extra,
    }),
  );

describe("F-623: All OpenClaw settings: a row", () => {
  it("a switch is a switch, with Restarts OpenClaw and its help and key behind an i", () => {
    const html = row({});
    expect(html).toContain(
      '<span id="all-browser-tabCleanup-enabled-label">Close the browser&#x27;s idle tabs</span>',
    );
    expect(html).toContain('aria-label="About Close the browser&#x27;s idle tabs"');
    expect(html).toContain('<span class="b-all-tag">Restarts OpenClaw</span>');
    expect(html).toContain('role="switch" aria-checked="true"');
    expect(html).toContain("Closes tabs OpenClaw&#x27;s browser hasn&#x27;t used for a while.");
    expect(html).toContain('<span class="b-all-key">browser.tabCleanup.enabled</span>');
    // Without admin access it can't be pressed.
    expect(row({ value: false }, false)).toMatch(
      /role="switch" aria-checked="false"[^>]*disabled=""/,
    );
  });

  it("a choice is a button that shows its option and opens the others; no native select", () => {
    const html = row(choice);
    expect(html).toMatch(
      /<button[^>]*aria-haspopup="menu"[^>]*aria-expanded="false"[^>]*aria-label="Show OpenClaw to nearby devices: off"[^>]*data-testid="all-discovery-mdns-mode-control"/,
    );
    expect(html).not.toContain("<select");
    // A value that is none of its options shows Set; without admin access it can't be opened.
    const { value: _, ...other } = { ...base, ...choice };
    const set = render(
      createElement(SettingRowView, {
        row: other,
        admin: false,
        waiting: null,
        problem: null,
        onChange: () => {},
      }),
    );
    expect(set).toMatch(/aria-label="Show OpenClaw to nearby devices: Set"[^>]*disabled=""/);
  });

  it("a number outside the closed subtrees is a field with its number and range, and Set only once it differs", () => {
    const html = row({
      path: "media.maxSizeMb",
      label: "Largest file a bot takes, in MB",
      kind: "number",
      check: { integer: true, min: 1, max: 500 },
      value: 25,
      offered: true,
    });
    expect(html).toContain(
      '<span class="b-all-range" id="all-media-maxSizeMb-range">1 to 500</span>',
    );
    expect(html).toMatch(
      /<input type="text" inputMode="decimal"[^>]*aria-describedby="all-media-maxSizeMb-range"[^>]*data-testid="all-media-maxSizeMb-control" value="25"/,
    );
    expect(html).not.toContain('data-testid="all-media-maxSizeMb-set"');
    expect(html).not.toContain('type="number"');
  });

  it("a number under a closed subtree shows its value and offers nothing", () => {
    const port = row({
      path: "gateway.port",
      kind: "number",
      check: { min: 1, max: 65535 },
      value: 18790,
      offered: false,
    });
    expect(port).toContain('data-testid="all-gateway-port-value">18790</span>');
    expect(port).not.toContain("<select");
    expect(port).not.toContain('role="switch"');
  });

  it("a secret shows only whether it is set, never a value", () => {
    const token = row({
      path: "gateway.auth.token",
      label: "Sign-in token",
      kind: "listed",
      check: {},
      secret: true,
      set: true,
      value: "made-up-never-shown",
      offered: false,
    });
    expect(token).toContain(">Set</span>");
    expect(token).not.toContain("made-up-never-shown");
    expect(rowValueWords({ ...base, secret: true, set: false, offered: false })).toBe("Not set");
    // A text, a list or a map comes with no value: only whether it is set.
    const { value: _, ...text } = { ...base, kind: "text" as const, offered: false };
    expect(rowValueWords(text)).toBe("Set");
    // The foot says "something else" for a value it keeps no content of.
    expect(readValueWords({ value: null, set: true, other: true })).toBe("something else");
  });

  it("a setting another part writes says where it is changed", () => {
    const { value: _, ...model } = {
      ...base,
      path: "agents.defaults.model",
      label: "Default model",
      kind: "text" as const,
      owner: "Default model",
      offered: false,
    };
    const html = render(
      createElement(SettingRowView, {
        row: model,
        admin: true,
        waiting: null,
        problem: null,
        onChange: () => {},
      }),
    );
    expect(html).toContain("Changed in Default model");
    expect(html).toContain(">Set</span>");
  });

  it("an unlabeled setting is named by its key; a waiting value and a refusal are said under it", () => {
    const html = row({ label: null }, true, {
      waiting: { value: false },
      problem: "OpenClaw refused this change. Nothing was changed.",
    });
    expect(html).toContain(
      '<span id="all-browser-tabCleanup-enabled-label">browser.tabCleanup.enabled</span>',
    );
    expect(html).toContain('role="switch" aria-checked="false"');
    expect(html).toContain("Waiting to be saved");
    expect(html).toContain("OpenClaw refused this change. Nothing was changed.");
  });
});

describe("#794: All OpenClaw settings, a page of the Gateway", () => {
  it("opens from the Gateway's row OpenClaw settings, with no tabs", () => {
    expect(SETTINGS_PAGES.openclaw).toEqual(["gateway", "OpenClaw settings"]);
    function Page(): ReactNode {
      const pages = useOpenClawPages({
        accounts: { ...initialAccountsState, status: "ready" },
        bots: [],
        connection,
        info,
        announce: () => {},
        allShown: true,
      });
      return createElement("div", null, pages.all.body);
    }
    const html = render(createElement(Page));
    expect(OPENCLAW_SETTINGS_NAME).toBe("OpenClaw settings");
    expect(html).toContain('data-testid="all-settings"');
    expect(html).not.toContain('role="tablist"');
  });
});

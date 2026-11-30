// Settings › OpenClaw › All OpenClaw settings (docs/design/gateway-settings.md section 5): a row's
// words and control. A switch and a choice are offered; every other setting shows its value; a
// secret shows only "Set" or "Not set"; a setting another part writes says where; the help and the
// key sit behind an "i". Every value is made up.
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
import { describe, expect, it } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { ALL_SETTINGS_NAME, rowValueWords, SettingRowView } from "../src/bots/AllSettings.tsx";
import { useOpenClawSection } from "../src/bots/OpenClawSection.tsx";

const info: HostInfo = { kind: "desktop", version: "test", devGateway: null, fullControl: true };
const connection: ConnectionState = {
  ...initialState.connection,
  status: "connected",
  canWrite: true,
  canAdmin: true,
};

const base: SettingRow = {
  path: "gateway.bind",
  label: "Who can reach OpenClaw",
  help: "Which networks can connect to your OpenClaw.",
  group: "Gateway",
  kind: "choice",
  check: { choices: ["loopback", "lan", "tailnet"] },
  secret: false,
  owner: null,
  set: true,
  value: "loopback",
  reload: "restart",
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
  it("a choice is a picker of its values, with Restarts OpenClaw and its help and key behind an i", () => {
    const html = row({});
    expect(html).toContain('<span id="all-gateway-bind-label">Who can reach OpenClaw</span>');
    expect(html).toContain('aria-label="About Who can reach OpenClaw"');
    expect(html).toContain('<span class="b-all-tag">Restarts OpenClaw</span>');
    expect(html).toContain('<option value="loopback" selected="">loopback</option>');
    expect(html).toContain("Which networks can connect to your OpenClaw.");
    expect(html).toContain('<span class="b-all-key">gateway.bind</span>');
  });

  it("a switch is a switch, and without admin access neither can be pressed", () => {
    const on = row({ path: "gateway.tls.enabled", kind: "switch", check: {}, value: true });
    expect(on).toContain('role="switch" aria-checked="true"');
    expect(
      row({ path: "gateway.tls.enabled", kind: "switch", check: {}, value: false }, false),
    ).toMatch(/role="switch" aria-checked="false"[^>]*disabled=""/);
    expect(row({}, false)).toMatch(/<select[^>]*disabled=""/);
  });

  it("every other kind shows its value and offers nothing", () => {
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
  });

  it("a setting another part writes says where it is changed", () => {
    const model = row({
      path: "agents.defaults.model",
      label: "Default model",
      kind: "text",
      owner: "Models",
      value: "acme/swift-1",
      offered: false,
    });
    expect(model).toContain("Changed in Models");
    expect(model).toContain(">acme/swift-1</span>");
  });

  it("an unlabeled setting is named by its key; a waiting value and a refusal are said under it", () => {
    const html = row({ label: null }, true, {
      waiting: { value: "tailnet" },
      problem: "OpenClaw refused this change. Nothing was changed.",
    });
    expect(html).toContain('<span id="all-gateway-bind-label">gateway.bind</span>');
    expect(html).toContain('<option value="tailnet" selected="">tailnet</option>');
    expect(html).toContain("Waiting to be saved");
    expect(html).toContain("OpenClaw refused this change. Nothing was changed.");
  });
});

describe("#794: Settings › OpenClaw with All OpenClaw settings", () => {
  it("brings the parts' tabs into view: Models, then All OpenClaw settings", () => {
    function Section(): ReactNode {
      const view = useOpenClawSection({
        accounts: { ...initialAccountsState, status: "ready" },
        bots: [],
        connection,
        info,
        announce: () => {},
        toNav: null,
      });
      return createElement("div", null, view.body);
    }
    const html = render(createElement(Section));
    expect(ALL_SETTINGS_NAME).toBe("All OpenClaw settings");
    expect(html).toContain('role="tablist"');
    expect(html).toMatch(/role="tab"[^>]*>Models<\/button>/);
    expect(html).toMatch(/role="tab"[^>]*>All OpenClaw settings<\/button>/);
  });
});

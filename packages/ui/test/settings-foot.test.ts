// Settings › OpenClaw's foot (docs/design/gateway-settings.md sections 5 and 7): the changes that
// restart OpenClaw wait together under every part, with the version's words for running work;
// a waiting setting another device changed since shows both values and holds Save until it is
// settled; while OpenClaw restarts and after, one line says what happened.
import {
  initialAccountsState,
  initialState,
  type ClawtrateBridge,
  type ConnectionState,
  type GatewaySettingsState,
  type HostInfo,
  type SettingsSave,
} from "@clawtrate/core";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { useOpenClawPages } from "../src/bots/OpenClawSection.tsx";
import { saveLine, settingValueWords } from "../src/bots/SettingsFoot.tsx";

const info: HostInfo = { kind: "desktop", version: "test", devGateway: null, fullControl: true };
const admin: ConnectionState = {
  ...initialState.connection,
  status: "connected",
  scopes: ["operator.read", "operator.write", "operator.admin"],
  canWrite: true,
  canAdmin: true,
  serverVersion: "2026.11.12",
};

const PORT = {
  path: "gateway.port",
  label: "Port",
  value: 18800,
  baseline: { value: 18790, set: true },
};
const BIND = {
  path: "gateway.bind",
  label: "Who can reach OpenClaw",
  value: "tailnet",
  baseline: { value: "loopback", set: true },
};

const save = (over: Partial<SettingsSave>): SettingsSave => ({
  id: "save-1",
  status: "saved",
  written: [
    { path: BIND.path, label: BIND.label, value: "tailnet" },
    { path: PORT.path, label: PORT.label, value: 18800 },
  ],
  restart: true,
  current: [],
  acknowledged: true,
  revision: "h3",
  error: null,
  at: 1,
  gatewayId: "gateway-a",
  ...over,
});

function render(
  gatewaySettings: GatewaySettingsState | undefined,
  connection: ConnectionState = admin,
  page: "models" | "all" = "models",
): string {
  function Section(): ReactNode {
    const pages = useOpenClawPages({
      accounts: { ...initialAccountsState, status: "ready" },
      bots: [],
      connection,
      info,
      announce: () => {},
      allShown: false,
    });
    return createElement("footer", null, pages[page].foot);
  }
  return renderToStaticMarkup(
    createElement(BridgeProvider, {
      bridge: {
        info,
        getState: () => ({ connection, gatewaySettings }),
        subscribe: () => () => {},
      } as unknown as ClawtrateBridge,
      children: createElement(Section),
    }),
  );
}

const button = (html: string, name: string) =>
  new RegExp(`<button[^>]*>${name}</button>`).exec(html)?.[0] ?? null;

describe("F-620: Settings › OpenClaw's foot", () => {
  it("shows nothing while nothing waits and nothing was written", () => {
    expect(render(undefined)).toBe("<footer></footer>");
    expect(render({ gatewayId: null, staged: [], save: null })).toBe("<footer></footer>");
  });

  it("waits under both pages, Default model and OpenClaw settings, whichever one a change was made on", () => {
    const waiting = { gatewayId: "gateway-a", staged: [BIND, PORT], save: null };
    expect(render(waiting, admin, "all")).toBe(render(waiting));
    expect(render(waiting)).toContain("Save and restart");
  });

  it("counts the waiting changes with the version's words, Discard and Save and restart", () => {
    const html = render({ gatewayId: "gateway-a", staged: [BIND, PORT], save: null });
    expect(html).toContain(
      "<b>2 changes</b> · Saving restarts OpenClaw. Conversations pick up where they left off; tasks a bot started stop and may need starting again.",
    );
    expect(button(html, "Discard")).not.toContain("disabled");
    expect(button(html, "Save and restart")).not.toContain("disabled");
    const older = render(
      { gatewayId: "gateway-a", staged: [PORT], save: null },
      { ...admin, serverVersion: "2026.10.6" },
    );
    expect(older).toContain(
      "<b>1 change</b> · Saving restarts OpenClaw once its bots finish what they&#x27;re doing, which can take up to 5 minutes.",
    );
  });

  it("a setting another device changed since shows both values and holds Save until settled", () => {
    const html = render({
      gatewayId: "gateway-a",
      staged: [BIND, { ...PORT, since: { value: 18810, set: true } }],
      save: null,
    });
    expect(html).toContain("Changed on another device since you started: Port is now 18810.");
    expect(button(html, "Use 18800")).not.toBeNull();
    expect(button(html, "Keep 18810")).not.toBeNull();
    expect(button(html, "Save and restart")).toContain("disabled");
  });

  it("without admin access, Save and restart and the choices can't be pressed", () => {
    const read = { ...admin, canAdmin: false, scopes: ["operator.read"] };
    const html = render(
      {
        gatewayId: "gateway-a",
        staged: [{ ...PORT, since: { value: 18810, set: true } }],
        save: null,
      },
      read,
    );
    expect(button(html, "Save and restart")).toContain("disabled");
    expect(button(html, "Use 18800")).toContain("disabled");
  });

  it("OpenClaw's refusal sits under the setting it names, and the change keeps waiting", () => {
    const html = render({
      gatewayId: "gateway-a",
      staged: [{ ...BIND, value: "everywhere", issue: "Invalid input" }],
      save: save({ status: "failed", error: "OpenClaw refused this change. Nothing was changed." }),
    });
    expect(html).toContain("OpenClaw refused this change. Nothing was changed.");
    expect(html).toContain("Who can reach OpenClaw: Invalid input");
    expect(html).toContain("<b>1 change</b>");
  });

  it("while OpenClaw restarts the line names what it applies, and the buttons wait", () => {
    const html = render({
      gatewayId: "gateway-a",
      staged: [],
      save: save({ status: "restarting" }),
    });
    expect(html).toContain(
      "OpenClaw is restarting to apply Who can reach OpenClaw and Port. Conversations pick up where they left off; tasks a bot started stop and may need starting again.",
    );
    expect(html).toContain('role="status"');
  });

  it("each outcome of the read-back is said as it is", () => {
    const version = "2026.11.12";
    expect(saveLine(save({}), version)).toBe(
      "Who can reach OpenClaw is now tailnet. Port is now 18800.",
    );
    expect(
      saveLine(
        save({
          status: "changedSince",
          current: [{ path: PORT.path, label: "Port", value: 18810, set: true }],
        }),
        version,
      ),
    ).toBe("Saved, but Port is now 18810: it was changed on another device since.");
    // Saved, but no read showed it running: never "is now".
    expect(saveLine(save({ status: "savedUnconfirmed" }), version)).toBe(
      "Saved, but Clawtrate can't confirm OpenClaw applied it yet.",
    );
    expect(saveLine(save({ status: "notApplied" }), version)).toBe(
      "Saved, but OpenClaw hasn't applied it yet.",
    );
    expect(saveLine(save({ status: "unconfirmed" }), version)).toBe(
      "Clawtrate couldn't confirm whether OpenClaw applied the change.",
    );
    expect(saveLine(save({ status: "unreachable" }), version)).toBe(
      "Clawtrate can't reach OpenClaw yet, so it can't confirm the change applied.",
    );
    expect(saveLine(save({ status: "restarting" }), "2026.10.6")).toBe(
      "OpenClaw is restarting to apply Who can reach OpenClaw and Port. It restarts once its bots finish what they're doing, which can take up to 5 minutes.",
    );
  });

  it("says a value in a person's words", () => {
    expect(settingValueWords(true)).toBe("On");
    expect(settingValueWords(false)).toBe("Off");
    expect(settingValueWords(null)).toBe("Not set");
    expect(settingValueWords("x", false)).toBe("Not set");
    expect(settingValueWords("")).toBe("Empty");
    expect(settingValueWords([])).toBe("None");
    expect(settingValueWords(["a", 2])).toBe("a, 2");
  });
});

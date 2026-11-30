// All OpenClaw settings (docs/design/gateway-settings.md section 5): the gateway's schema as a
// list of settings, each with its kind; controls offered only for a switch or a closed choice
// that can hold no secret and that no other part of Clawtrate writes; a secret shown only as set
// or not set, its value in no row; the search, its groups and counts. The schema here is a small
// one in the shape both OpenClaw versions serve (`config.schema`: `schema` and `uiHints`); every
// value and credential is made up.

import { describe, expect, it } from "vitest";
import { AccountsGateway, accountsClient } from "./accounts-fake.ts";
import { gatewayStamp } from "../src/types.ts";
import { parseBridgeCommand } from "../src/bridge.ts";
import {
  MAX_SCHEMA_SETTING_CHARS,
  MAX_SETTING_CHOICES,
  MAX_SETTING_HELP_CHARS,
  MAX_SHOWN_SETTINGS,
  offered,
  rowOf,
  searchSettings,
  settingProblem,
  settingsOfSchema,
  shownValue,
  type SchemaSetting,
} from "../src/gateway-schema.ts";
import {
  MAX_SETTING_LABEL_CHARS,
  MAX_SETTING_PATH_CHARS,
  decidesReach,
  REDACTED_SECRET,
  sensitiveSettingPath,
} from "../src/gateway-settings.ts";

const SCHEMA = {
  schema: {
    type: "object",
    properties: {
      gateway: {
        type: "object",
        properties: {
          port: { type: "integer", minimum: 1, maximum: 65535, title: "Gateway Port" },
          bind: {
            anyOf: [
              { type: "string", const: "loopback" },
              { type: "string", const: "lan" },
              { type: "string", const: "tailnet" },
            ],
            title: "Gateway Bind Mode",
          },
          tls: { type: "object", properties: { enabled: { type: "boolean" } } },
          trustedProxies: { type: "array", items: { type: "string" } },
          auth: {
            type: "object",
            properties: {
              mode: { type: "string", enum: ["token", "password"] },
              token: { type: "string" },
            },
          },
          relay: { type: "object", properties: { endpoint: { type: "string" } } },
          extra: { type: "object", additionalProperties: { type: "string" } },
        },
      },
      messages: {
        type: "object",
        properties: { ackReaction: { type: "string", description: "Emoji reaction." } },
      },
      browser: {
        type: "object",
        properties: { cdpUrl: { type: "string" }, profile: { type: "boolean" } },
      },
      hooks: {
        type: "object",
        properties: {
          mappings: {
            type: "array",
            items: { type: "object", properties: { token: { type: "string" } } },
          },
          header: { type: "string" },
        },
      },
      plugins: {
        type: "object",
        properties: {
          entries: {
            type: "object",
            properties: {
              "clawtrate-bots": { type: "object", properties: { enabled: { type: "boolean" } } },
            },
          },
        },
      },
      agents: {
        type: "object",
        properties: {
          defaults: {
            type: "object",
            properties: {
              model: { type: "string" },
              timeoutSeconds: { type: "integer", minimum: 1 },
            },
          },
        },
      },
    },
  },
  uiHints: {
    gateway: { label: "Gateway", group: "Gateway" },
    "gateway.port": { label: "Port", help: "The number other devices use to reach OpenClaw." },
    "gateway.bind": { label: "Who can reach OpenClaw", help: "Which networks can connect." },
    "gateway.tls.enabled": { label: "Use TLS" },
    "gateway.auth.token": { label: "Sign-in token", sensitive: true },
    // A secret marked on a map's entries, below the setting.
    "gateway.extra.*": { sensitive: true },
    "hooks.header": { label: "Relay header", tags: ["url-secret"] },
    messages: { label: "Messages", group: "Messages" },
    "messages.ackReaction": { label: "Reaction" },
  },
  version: "2026.11.12",
};

const settings = settingsOfSchema(SCHEMA);
const find = (path: string) => settings.find((each) => each.path === path)!;

describe("F-623: All OpenClaw settings: the schema's settings and their kinds", () => {
  it("lists each named setting, down to its value, with its label, help and group", () => {
    expect(settings.map((each) => each.path)).toEqual([
      "gateway.port",
      "gateway.bind",
      "gateway.tls.enabled",
      "gateway.trustedProxies",
      "gateway.auth.mode",
      "gateway.auth.token",
      "gateway.relay.endpoint",
      "gateway.extra",
      "messages.ackReaction",
      "browser.cdpUrl",
      "browser.profile",
      "hooks.mappings",
      "hooks.header",
      "plugins.entries.clawtrate-bots.enabled",
      "agents.defaults.model",
      "agents.defaults.timeoutSeconds",
    ]);
    expect(find("gateway.port")).toMatchObject({
      label: "Port",
      help: "The number other devices use to reach OpenClaw.",
      group: "Gateway",
      kind: "number",
      check: { integer: true, min: 1, max: 65535 },
    });
    expect(find("gateway.bind")).toMatchObject({
      kind: "choice",
      check: { choices: ["loopback", "lan", "tailnet"] },
    });
    expect(find("gateway.auth.mode")).toMatchObject({ kind: "choice", label: null });
    expect(find("messages.ackReaction")).toMatchObject({ kind: "text", group: "Messages" });
    expect(find("gateway.trustedProxies")).toMatchObject({ kind: "list" });
    // A section with no group of its own is named by its key.
    expect(find("browser.profile").group).toBe("browser");
  });

  it("offers a control only for a switch or a choice that holds no secret and no other part writes", () => {
    const offeredPaths = settings.filter(offered).map((each) => each.path);
    expect(offeredPaths).toEqual(["browser.profile"]);
    // A number, a text and a list are shown, not offered.
    for (const path of ["gateway.port", "messages.ackReaction", "gateway.trustedProxies"])
      expect(offered(find(path)), path).toBe(false);
  });

  it("a switch or a choice that decides who can reach OpenClaw is shown with its value and never offered", () => {
    // Each is a switch or a choice by its schema: only the reach rule keeps its control away.
    for (const path of ["gateway.bind", "gateway.tls.enabled", "gateway.auth.mode"]) {
      const setting = find(path);
      expect(["switch", "choice"], path).toContain(setting.kind);
      expect(setting, path).toMatchObject({ secret: false, owner: null });
      expect(offered(setting), path).toBe(false);
      expect(rowOf(setting, { value: "x", set: true }, "restart"), path).toMatchObject({
        value: "x",
        offered: false,
      });
    }
    // The rule covers the whole `gateway` subtree, and what holds it.
    for (const path of [
      "gateway",
      "gateway.mode",
      "gateway.port",
      "gateway.bind",
      "gateway.auth.mode",
      "gateway.auth.allowTailscale",
      "gateway.auth.trustedProxy.allowLoopback",
      "gateway.tls.enabled",
      "gateway.tailscale.mode",
      "gateway.remote.transport",
      "gateway.http.endpoints.responses.enabled",
      "gateway.nodes.pairing.autoApproveLocal",
      "gateway.controlUi.enabled",
      "gateway.controlUi.dangerouslyDisableDeviceAuth",
      "gateway.allowRealIpFallback",
      "gateway.projects.nativeGitHubSearch",
      "gateway.terminal.enabled",
    ])
      expect(decidesReach(path), path).toBe(true);
    // A setting outside it is not.
    for (const path of [
      "discovery.mdns.mode",
      "diagnostics.enabled",
      "gateways.enabled",
      "browser.profile",
    ])
      expect(decidesReach(path), path).toBe(false);
  });

  it("a switch under `gateway` that no version named yet is shown with its value and never offered", () => {
    const made = { ...find("gateway.tls.enabled"), path: "gateway.futureListener.enabled" };
    expect(made).toMatchObject({ kind: "switch", secret: false, owner: null });
    expect(decidesReach(made.path)).toBe(true);
    expect(offered(made)).toBe(false);
    expect(rowOf(made, { value: true, set: true }, "restart")).toMatchObject({
      value: true,
      offered: false,
    });
  });

  it("a setting that can hold a secret is listed and never offered: by its mark, a mark below it, its name, a link's tag", () => {
    for (const path of [
      "gateway.auth.token",
      "gateway.extra",
      "hooks.header",
      "browser.cdpUrl",
      "hooks.mappings",
    ])
      expect(find(path), path).toMatchObject({ secret: true, kind: "listed" });
    // A link can carry a credential whatever its name says: listed, not secret by name.
    expect(find("gateway.relay.endpoint")).toMatchObject({ kind: "listed", secret: false });
    expect(sensitiveSettingPath("browser.cdpUrl")).toBe(true);
    expect(sensitiveSettingPath("models.providers.acme.baseUrl")).toBe(true);
    expect(sensitiveSettingPath("mcp.servers.files.url")).toBe(true);
    expect(sensitiveSettingPath("gateway.port")).toBe(false);
  });

  it("a setting another part writes is read-only here, with where it is changed", () => {
    expect(find("agents.defaults.model")).toMatchObject({ owner: "Models" });
    expect(offered(find("agents.defaults.model"))).toBe(false);
    // A switch another part writes is no more offered than any other of its settings.
    const plugin = find("plugins.entries.clawtrate-bots.enabled");
    expect(plugin).toMatchObject({ kind: "switch", owner: "Plugins" });
    expect(offered(plugin)).toBe(false);
    expect(find("agents.defaults.timeoutSeconds").owner).toBeNull();
  });

  it("a row never carries a secret's value: it says only whether the setting is set", () => {
    const token = rowOf(
      find("gateway.auth.token"),
      { value: REDACTED_SECRET, set: true },
      "restart",
    );
    expect(token).toMatchObject({ set: true, secret: true, offered: false });
    expect("value" in token).toBe(false);
    // A secret OpenClaw holds as plain text is not shown either.
    const plain = rowOf(
      find("gateway.auth.token"),
      { value: "made-up-plain-0000", set: true },
      null,
    );
    expect(JSON.stringify(plain)).not.toContain("made-up-plain-0000");
    const extra = rowOf(
      find("gateway.extra"),
      { value: { key: "made-up-value-0000" }, set: true },
      null,
    );
    expect(JSON.stringify(extra)).not.toContain("made-up-value-0000");
    // A plain value is shown; a value too large or not plain is not.
    expect(rowOf(find("gateway.port"), { value: 18790, set: true }, "restart").value).toBe(18790);
    expect(shownValue({ value: { nested: true }, set: true })).toBeUndefined();
    expect(shownValue({ value: "x".repeat(201), set: true })).toBeUndefined();
    expect(shownValue({ value: ["a", REDACTED_SECRET], set: true })).toBeUndefined();
    expect(rowOf(find("browser.profile"), { value: null, set: false }, "hot")).toMatchObject({
      set: false,
      offered: true,
    });
  });

  it("refuses a value that isn't one the setting takes, in a person's words", () => {
    // The schema's choice and switch, as they would be where nothing decides who can reach OpenClaw.
    const choice = { ...find("gateway.bind"), path: "discovery.mdns.mode" };
    expect(settingProblem(choice, "lan")).toBeNull();
    expect(settingProblem(choice, "everywhere")).toBe(
      "Choose one of the offered values. Nothing was changed.",
    );
    expect(settingProblem(find("browser.profile"), "yes")).toBe(
      "Choose on or off. Nothing was changed.",
    );
    for (const path of ["gateway.port", "gateway.bind"])
      expect(settingProblem(find(path), path === "gateway.bind" ? "lan" : 18800), path).toBe(
        "This setting can't be changed here. Nothing was changed.",
      );
  });
});

describe("#794: All OpenClaw settings: bounds", () => {
  it("one listed setting's bound covers its parts", () => {
    expect(MAX_SCHEMA_SETTING_CHARS).toBeGreaterThanOrEqual(
      MAX_SETTING_PATH_CHARS +
        3 * MAX_SETTING_LABEL_CHARS +
        MAX_SETTING_HELP_CHARS +
        MAX_SETTING_CHOICES * (MAX_SETTING_LABEL_CHARS + 3) +
        200 +
        512,
    );
    const widest = settingsOfSchema({
      schema: {
        type: "object",
        properties: {
          a: {
            type: "object",
            properties: {
              b: {
                anyOf: Array.from({ length: 32 }, (_, i) => ({
                  type: "string",
                  const: `${"x".repeat(78)}${String(i).padStart(2, "0")}`,
                })),
                title: "y".repeat(500),
                description: "z".repeat(900),
              },
            },
          },
        },
      },
      uiHints: { a: { group: "g".repeat(200) } },
    })[0]!;
    expect(JSON.stringify(widest).length).toBeLessThanOrEqual(MAX_SCHEMA_SETTING_CHARS);
  });
});

describe("#794: All OpenClaw settings: search", () => {
  it("finds every word in the label, help or key, in the schema's order, unlabeled ones last, with each group's counts", () => {
    const found = searchSettings(settings, "gateway auth");
    expect(found.shown.map((each) => each.path)).toEqual([
      "gateway.auth.token",
      "gateway.auth.mode",
    ]);
    expect(found.groups).toEqual([{ group: "Gateway", matched: 2, total: 8 }]);
    expect(searchSettings(settings, "emoji").shown.map((each) => each.path)).toEqual([
      "messages.ackReaction",
    ]);
    expect(searchSettings(settings, "").matched).toBe(settings.length);
  });

  it("answers at most a page of settings", () => {
    const many: SchemaSetting[] = Array.from({ length: 100 }, (_, i) => ({
      ...find("browser.profile"),
      path: `browser.flag${i}`,
    }));
    const found = searchSettings(many, "");
    expect(found.shown).toHaveLength(MAX_SHOWN_SETTINGS);
    expect(found.matched).toBe(100);
  });
});

describe("#794: All OpenClaw settings: the engine's search", () => {
  it("reads the schema once per connection and each search's values fresh, with a secret's never in the answer", async () => {
    const fake = new AccountsGateway();
    fake.config.gateway = {
      port: 18790,
      bind: "loopback",
      auth: { mode: "token", token: REDACTED_SECRET },
    };
    fake.gateway.handlers["config.schema"] = () => SCHEMA;
    fake.gateway.handlers["config.schema.lookup"] = (params) => ({
      reloadKind: (params as { path: string }).path.startsWith("gateway") ? "restart" : "hot",
    });
    const { client } = await accountsClient({ gateway: fake });
    const stamp = {
      ...gatewayStamp(client.state.connection),
      hello: client.state.connection.hello,
    };
    const found = await client.searchGatewaySettings("gateway", stamp);
    expect(found.total).toBe(settings.length);
    // A choice that decides who can reach OpenClaw: its value, and no control.
    expect(found.rows.find((each) => each.path === "gateway.bind")).toMatchObject({
      value: "loopback",
      set: true,
      reload: "restart",
      offered: false,
    });
    const token = found.rows.find((each) => each.path === "gateway.auth.token")!;
    expect(token).toMatchObject({ set: true, secret: true, offered: false });
    expect(JSON.stringify(found)).not.toContain(REDACTED_SECRET);
    await client.searchGatewaySettings("port", stamp);
    expect(fake.gateway.calls("config.schema")).toHaveLength(1);
    // Nothing of a search is kept in the state.
    expect(JSON.stringify(client.state)).not.toContain("Who can reach OpenClaw");
    // The bridge takes a bounded search with the screen's connection.
    expect(parseBridgeCommand({ type: "searchGatewaySettings", query: "port", stamp })).toEqual({
      type: "searchGatewaySettings",
      query: "port",
      stamp,
    });
    expect(() =>
      parseBridgeCommand({ type: "searchGatewaySettings", query: "x".repeat(81), stamp }),
    ).toThrow();
  });
});

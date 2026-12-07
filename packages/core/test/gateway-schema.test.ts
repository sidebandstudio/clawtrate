// All OpenClaw settings (docs/design/gateway-settings.md section 5): the gateway's schema as a
// list of settings, each with its kind; a control offered only for a switch that can hold no
// secret, that no other part of Clawtrate writes, outside `gateway`, `hooks` and `plugins`; a row
// carries a value only when it is a boolean, a number or a choice's listed value, and anything
// else only as set or not set; the search, its groups and counts. The schema here is a small
// one in the shape both OpenClaw versions serve (`config.schema`: `schema` and `uiHints`); every
// value and credential is made up.

import { describe, expect, it } from "vitest";
import { AccountsGateway, accountsClient } from "./accounts-fake.ts";
import { gatewayStamp } from "../src/types.ts";
import { parseBridgeCommand } from "../src/bridge.ts";
import {
  changeRefusal,
  choiceWords,
  credentialShaped,
  indexSchema,
  MAX_INDEXED_SETTINGS,
  MAX_SCHEMA_SETTING_CHARS,
  MAX_SETTING_CHOICES,
  MAX_SETTING_HELP_CHARS,
  MAX_SHOWN_SETTINGS,
  offered,
  rangeWords,
  rowOf,
  searchSettings,
  settingControl,
  settingProblem,
  settingsOfSchema,
  type SchemaSetting,
} from "../src/gateway-schema.ts";
import {
  CANT_CHANGE_HERE,
  closedHere,
  controlOf,
  fitsControl,
  MAX_CHOICES,
  MAX_SETTING_LABEL_CHARS,
  MAX_SETTING_PATH_CHARS,
  REDACTED_SECRET,
  SECRET_REFUSED,
  sensitiveSettingPath,
  type SettingValue,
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

  it("offers a control only for a switch, a choice or a number that holds no secret and no other part writes", () => {
    const offeredPaths = settings.filter(offered).map((each) => each.path);
    expect(offeredPaths).toEqual(["browser.profile", "agents.defaults.timeoutSeconds"]);
    // A number under `gateway`, a text and a list are shown, not offered.
    for (const path of ["gateway.port", "messages.ackReaction", "gateway.trustedProxies"])
      expect(offered(find(path)), path).toBe(false);
  });

  it("a number outside the subtrees is offered, with the schema's own bounds and its range in words", () => {
    const numbers = settingsOfSchema({
      schema: {
        type: "object",
        properties: {
          media: {
            type: "object",
            properties: {
              maxMb: { type: "integer", minimum: 1, maximum: 500 },
              ratio: { type: "number", exclusiveMinimum: 0, exclusiveMaximum: 1 },
              step: { type: "integer", minimum: 0, multipleOf: 5 },
              any: { type: "number" },
              // A number whose schema lists its values stays a choice.
              level: { type: "integer", enum: [1, 2, 3] },
              apiKeyDays: { type: "integer", minimum: 1 },
            },
          },
        },
      },
    });
    const at = (path: string) => numbers.find((each) => each.path === path)!;
    expect(at("media.maxMb")).toMatchObject({
      kind: "number",
      check: { integer: true, min: 1, max: 500 },
    });
    expect(at("media.ratio").check).toEqual({
      min: 0,
      minExclusive: true,
      max: 1,
      maxExclusive: true,
    });
    expect(at("media.level")).toMatchObject({ kind: "choice", check: { choices: [1, 2, 3] } });
    for (const path of ["media.maxMb", "media.ratio", "media.step", "media.any"]) {
      expect(offered(at(path)), path).toBe(true);
      expect(changeRefusal(at(path)), path).toBeNull();
    }
    // A number under a key that marks a secret is not offered.
    expect(at("media.apiKeyDays")).toMatchObject({ secret: true, kind: "listed" });
    expect(offered(at("media.apiKeyDays"))).toBe(false);
    expect(rangeWords(at("media.maxMb").check)).toBe("1 to 500");
    expect(rangeWords(at("media.ratio").check)).toBe("more than 0 and less than 1");
    expect(rangeWords(at("media.step").check)).toBe("at least 0, in steps of 5");
    expect(rangeWords(at("media.any").check)).toBeNull();
    // The engine's own control is the one the list keeps.
    expect(settingControl(at("media.maxMb"))).toEqual(
      controlOf({ type: "integer", minimum: 1, maximum: 500 }),
    );
    expect(rowOf(at("media.maxMb"), { value: 25, set: true }, "hot")).toMatchObject({
      value: 25,
      offered: true,
    });
  });

  it("a number that isn't one the setting takes is refused before anything is sent: not a number, a fraction, each bound, an unsafe integer, a text or a boolean", () => {
    const numbers = settingsOfSchema({
      schema: {
        type: "object",
        properties: {
          media: {
            type: "object",
            properties: {
              maxMb: { type: "integer", minimum: 1, maximum: 500 },
              ratio: { type: "number", exclusiveMinimum: 0, exclusiveMaximum: 1 },
              step: { type: "integer", minimum: 0, multipleOf: 5 },
              any: { type: "number" },
            },
          },
        },
      },
    });
    const at = (path: string) => numbers.find((each) => each.path === path)!;
    const fits = (path: string, value: unknown) => fitsControl(settingControl(at(path))!, value);
    expect(settingProblem(at("media.maxMb"), 25)).toBeNull();
    expect(settingProblem(at("media.maxMb"), Number.NaN)).toBe(
      "Use a number. Nothing was changed.",
    );
    expect(settingProblem(at("media.maxMb"), 2.5)).toBe("Use a whole number. Nothing was changed.");
    expect(settingProblem(at("media.maxMb"), 0)).toBe(
      "Use a number from 1 to 500. Nothing was changed.",
    );
    expect(settingProblem(at("media.maxMb"), 501)).toBe(
      "Use a number from 1 to 500. Nothing was changed.",
    );
    expect(settingProblem(at("media.ratio"), 0)).toBe(
      "Use a number that is more than 0 and less than 1. Nothing was changed.",
    );
    expect(settingProblem(at("media.step"), 7)).toBe(
      "Use a number that is at least 0, in steps of 5. Nothing was changed.",
    );
    expect(settingProblem(at("media.any"), 2 ** 60)).toBe(
      "Use a smaller number. Nothing was changed.",
    );
    expect(settingProblem(at("media.maxMb"), "25")).toBe("Use a number. Nothing was changed.");
    expect(settingProblem(at("media.maxMb"), true)).toBe("Use a number. Nothing was changed.");
    // The engine's test, which a change meets: each bound, exclusive ones included.
    for (const [path, value, ok] of [
      ["media.ratio", 0.5, true],
      ["media.ratio", 1, false],
      ["media.step", 10, true],
      ["media.step", 11, false],
      ["media.any", -3.25, true],
      ["media.any", Number.MAX_SAFE_INTEGER + 2, false],
      ["media.any", Number.POSITIVE_INFINITY, false],
      ["media.any", "3", false],
    ] as const)
      expect(fits(path, value), `${path} ${String(value)}`).toBe(ok);
  });

  it("a closed choice outside the subtrees is offered, takes only its own values, and shows the schema's words without control or direction characters", () => {
    // `browser.mode` sits outside every closed subtree: the same rule that offers a switch offers it.
    const choice = { ...find("gateway.bind"), path: "browser.mode" };
    expect(choice).toMatchObject({ kind: "choice", secret: false, owner: null });
    expect(offered(choice)).toBe(true);
    expect(changeRefusal(choice)).toBeNull();
    expect(settingProblem(choice, "lan")).toBeNull();
    expect(settingProblem(choice, "everywhere")).toBe(
      "Choose one of the offered values. Nothing was changed.",
    );
    expect(settingProblem(choice, true)).toBe(
      "Choose one of the offered values. Nothing was changed.",
    );
    expect(rowOf(choice, { value: "lan", set: true }, "restart")).toMatchObject({
      value: "lan",
      offered: true,
    });
    // A value that isn't one of its options is only set: the row offers the options to replace it.
    const other = rowOf(choice, { value: "made-up-other-0000", set: true }, "restart");
    expect(other).toMatchObject({ set: true, offered: true });
    expect("value" in other).toBe(false);
    expect(choiceWords("lo\u202eop\u0007back\u200f")).toBe("loopback");
    expect(choiceWords(18790)).toBe("18790");
  });

  it("an option that looks like a link carrying a credential makes the whole choice read-only, its options never kept", () => {
    const read = settingsOfSchema({
      schema: {
        type: "object",
        properties: {
          relay: {
            type: "object",
            properties: {
              user: { enum: ["off", "https://made-up-user:made-up-pass@relay/"] },
              query: { enum: ["off", "https://relay/feed?access_token=made-up-0000"] },
              plain: { enum: ["off", "https://relay/feed?page=2"] },
            },
          },
        },
      },
    });
    expect(read.map((each) => [each.path, each.kind, each.secret, offered(each)])).toEqual([
      ["relay.user", "listed", true, false],
      ["relay.query", "listed", true, false],
      ["relay.plain", "choice", false, true],
    ]);
    expect(JSON.stringify(read)).not.toContain("made-up");
    expect(credentialShaped("https://relay/?sig=x")).toBe(true);
    expect(credentialShaped("https://relay/?page=2")).toBe(false);
    expect(credentialShaped("minimal")).toBe(false);
  });

  it("C. a made-up switch, choice or number under gateway, hooks or plugins, on no list, is offered nothing", () => {
    for (const path of [
      "gateway.futureListener.enabled",
      "hooks.futureRelay.enabled",
      "plugins.entries.acme.config.futureSwitch",
    ])
      for (const made of [
        { ...find("browser.profile"), path },
        { ...find("gateway.bind"), path: `${path}Mode` },
        { ...find("agents.defaults.timeoutSeconds"), path: `${path}Count` },
      ]) {
        expect(made, made.path).toMatchObject({ secret: false, owner: null });
        expect(closedHere(made.path), made.path).toBe(true);
        expect(offered(made), made.path).toBe(false);
        expect(changeRefusal(made), made.path).toBe(CANT_CHANGE_HERE);
      }
    // The subtrees whole, what holds them, and a setting outside them that decides who can reach
    // OpenClaw; nothing that only shares a prefix.
    for (const path of ["gateway", "hooks", "plugins", "gateway.bind", "mcp.apps.enabled"])
      expect(closedHere(path), path).toBe(true);
    for (const path of [
      "gateways.enabled",
      "discovery.mdns.mode",
      "browser.profile",
      "mcp.servers",
    ])
      expect(closedHere(path), path).toBe(false);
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
    // A mark on a parent covers each setting under it.
    const marked = settingsOfSchema({
      schema: {
        type: "object",
        properties: {
          relay: {
            type: "object",
            properties: { enabled: { type: "boolean" }, mode: { enum: ["a", "b"] } },
          },
        },
      },
      uiHints: { relay: { sensitive: true } },
    });
    expect(marked.map((each) => [each.path, each.secret])).toEqual([
      ["relay.enabled", true],
      ["relay.mode", true],
    ]);
    expect(changeRefusal(marked[0])).toBe(SECRET_REFUSED);
    // A link can carry a credential whatever its name says: listed, not secret by name.
    expect(find("gateway.relay.endpoint")).toMatchObject({ kind: "listed", secret: false });
    expect(sensitiveSettingPath("browser.cdpUrl")).toBe(true);
    expect(sensitiveSettingPath("models.providers.acme.baseUrl")).toBe(true);
    expect(sensitiveSettingPath("mcp.servers.files.url")).toBe(true);
    expect(sensitiveSettingPath("gateway.port")).toBe(false);
  });

  it("a setting another part writes is read-only here, with where it is changed", () => {
    expect(find("agents.defaults.model")).toMatchObject({ owner: "Default model" });
    expect(offered(find("agents.defaults.model"))).toBe(false);
    // A switch another part writes is no more offered than any other of its settings.
    const plugin = find("plugins.entries.clawtrate-bots.enabled");
    expect(plugin).toMatchObject({ kind: "switch", owner: "Plugins" });
    expect(offered(plugin)).toBe(false);
    expect(find("agents.defaults.timeoutSeconds").owner).toBeNull();
    // The Computer Use card writes its own switch.
    expect(
      changeRefusal({
        ...plugin,
        path: "plugins.entries.codex.config.computerUse.enabled",
        owner: null,
      }),
    ).toBe(CANT_CHANGE_HERE);
    expect(
      settingsOfSchema({
        schema: {
          type: "object",
          properties: {
            plugins: {
              type: "object",
              properties: {
                entries: {
                  type: "object",
                  properties: {
                    codex: {
                      type: "object",
                      properties: {
                        config: {
                          type: "object",
                          properties: {
                            computerUse: {
                              type: "object",
                              properties: { enabled: { type: "boolean" } },
                            },
                          },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      })[0],
    ).toMatchObject({ owner: "the Computer Use card" });
  });

  it("A. a row carries a boolean, a number or a choice's listed value; any text, list or map only as set", () => {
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
    // Texts the schema doesn't mark: a link with a user part, a text under an unmarked key, a list
    // of texts, a map. Each is set, with no content.
    for (const [path, value] of [
      ["gateway.relay.endpoint", "https://made-up-user:made-up-pass@relay/"],
      ["messages.ackReaction", "made-up-prompt-0000"],
      ["gateway.trustedProxies", ["made-up-host-0000"]],
      ["gateway.extra", { key: "made-up-value-0000" }],
    ] as Array<[string, SettingValue]>) {
      const row = rowOf(find(path), { value, set: true }, null);
      expect(row, path).toMatchObject({ set: true });
      expect("value" in row, path).toBe(false);
      expect(JSON.stringify(row), path).not.toMatch(/made-up-(pass|prompt|host|value)/);
    }
    // A choice's value is shown only when it is one of the schema's own.
    expect(rowOf(find("gateway.bind"), { value: "loopback", set: true }, null).value).toBe(
      "loopback",
    );
    expect(
      "value" in rowOf(find("gateway.bind"), { value: "made-up-other-0000", set: true }, null),
    ).toBe(false);
    expect(rowOf(find("gateway.port"), { value: 18790, set: true }, "restart").value).toBe(18790);
    expect(rowOf(find("browser.profile"), { value: false, set: true }, "hot").value).toBe(false);
    expect(rowOf(find("browser.profile"), { value: null, set: false }, "hot")).toMatchObject({
      set: false,
      offered: true,
    });
  });

  it("refuses a value that isn't one the setting takes, in a person's words", () => {
    expect(settingProblem(find("browser.profile"), true)).toBeNull();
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
  it("says when the schema names more settings than are kept", () => {
    const wide = (count: number) => ({
      schema: {
        type: "object",
        properties: Object.fromEntries(
          Array.from({ length: count }, (_, i) => [`s${i}`, { type: "boolean" }]),
        ),
      },
    });
    expect(indexSchema(wide(MAX_INDEXED_SETTINGS)).more).toBe(false);
    const cut = indexSchema(wide(MAX_INDEXED_SETTINGS + 1));
    expect(cut.settings).toHaveLength(MAX_INDEXED_SETTINGS);
    expect(cut.more).toBe(true);
  });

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
                anyOf: Array.from({ length: MAX_SETTING_CHOICES }, (_, i) => ({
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
    expect(widest).toMatchObject({ kind: "choice" });
    // As many options as the engine takes; one more and the setting is listed with no control.
    expect(MAX_SETTING_CHOICES).toBe(MAX_CHOICES);
    const past = settingsOfSchema({
      schema: {
        type: "object",
        properties: {
          a: { enum: Array.from({ length: MAX_SETTING_CHOICES + 1 }, (_, i) => `v${i}`) },
        },
      },
    })[0]!;
    expect(past).toMatchObject({ kind: "listed", check: {} });
    expect(offered(past)).toBe(false);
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
    expect(found).toMatchObject({ more: false, stamp });
    // A choice under `gateway`: its listed value, and no control.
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

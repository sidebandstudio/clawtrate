// OpenClaw's own settings (docs/design/gateway-settings.md sections 2, 5 and 7): a change that
// restarts OpenClaw waits in the section's foot with the value its control was drawn from; several
// go in one write with a fresh read's hash; a staged setting another device changed writes nothing
// until the person settles the conflict they saw; one Save at a time, on the connection the screen
// showed; the foot says applied only once a read shows this write's own revision running. The
// frames are the ones OpenClaw 2026.10.6 and 2026.11.12 send: `config.schema.lookup`'s
// `reloadKind` and children, `config.patch`'s `hash` and restart sentinel, and an invalid value's
// `details.issues`. Every credential here is made up.

import { GatewayProtocolRequestError } from "@openclaw/gateway-client/browser";
import { describe, expect, it, vi } from "vitest";
import { GatewayError, until } from "./fake-gateway.ts";
import { AccountsGateway, accountsClient } from "./accounts-fake.ts";
import { gatewayStamp } from "../src/types.ts";
import { createBridgeSession, parseBridgeCommand } from "../src/bridge.ts";
import { enforceState } from "../src/state-bounds.ts";
import { NOT_LISTED, pressOf, settingsOfSchema } from "../src/gateway-schema.ts";
import {
  CANT_CHANGE_HERE,
  CHANGED_SINCE_SHOWN,
  controlOf,
  GatewaySettingsEngine,
  initialGatewaySettings,
  NOT_CHECKED,
  overlapsWaiting,
  ownedElsewhere,
  OTHER_VALUE,
  REFUSED,
  WAITING_CHANGED,
  patchFor,
  REDACTED_SECRET,
  restartingSentence,
  restartSentence,
  restartWaitMs,
  SAVE_UNDER_WAY,
  SECRET_REFUSED,
  SETTLE_OUT_OF_DATE,
  SINCE_CHANGED,
  type GatewaySettingsState,
  type ReadValue,
  type SettingsStamp,
  type SettingValue,
} from "../src/gateway-settings.ts";

type Config = Record<string, unknown>;

/**
 * Each setting's own node as `config.schema.lookup` answers it, with its `reloadKind` (both
 * versions answer these kinds for the real ones). The engine changes only a switch or a choice,
 * so the stand-in declares the values its tests choose as a setting's fixed choices.
 */
const NODES: Record<string, { kind: string | null; schema: Record<string, unknown> }> = {
  "gateway.port": {
    kind: "restart",
    schema: { enum: [18790, 18800, 18801, 18802, 18810, 18820, 18900] },
  },
  "gateway.bind": {
    kind: "restart",
    schema: {
      anyOf: ["auto", "lan", "loopback", "custom", "tailnet", "everywhere"].map((each) => ({
        type: "string",
        const: each,
      })),
    },
  },
  "gateway.controlUi.basePath": {
    kind: "restart",
    schema: { type: "string", enum: ["/", "/c794", "/c794-reach", "/other"] },
  },
  "gateway.tls.enabled": { kind: "restart", schema: { type: "boolean" } },
  "messages.ackReaction": { kind: "hot", schema: { type: "string", enum: ["👀", "✅", "👍"] } },
  "browser.profile": { kind: "hot", schema: { type: "boolean" } },
  "browser.mode": { kind: "hot", schema: { enum: ["a", "b"] } },
  "browser.tabs": { kind: "hot", schema: { type: "integer", minimum: 1, maximum: 10 } },
  "browser.limit": { kind: "hot", schema: { type: "number" } },
  // A path no reload rule matches comes back without a kind.
  "plugins.unknownThing": { kind: null, schema: { type: "boolean" } },
  // Shapes that are not a switch or a choice, each changed here never.
  "hooks.relay": { kind: "restart", schema: { type: "object", additionalProperties: true } },
  "hooks.names": { kind: "restart", schema: { type: "array", items: { type: "string" } } },
  "hooks.note": { kind: "hot", schema: { type: "string" } },
  "hooks.limit": { kind: "hot", schema: { type: "integer", minimum: 1 } },
  "hooks.byName.relay": { kind: "restart", schema: { $ref: "#/$defs/secretInput" } },
  "hooks.either": {
    kind: "restart",
    schema: { anyOf: [{ type: "string", const: "off" }, { type: "object" }] },
  },
  // A boolean the schema limits to one value.
  "gateway.locked": { kind: "restart", schema: { type: "boolean", const: true } },
  // Made-up parent and child, both choices, for the overlap rule.
  "gateway.controlUi": { kind: "restart", schema: { enum: ["on", "off"] } },
};

/** The setting each lookup answers for, when a test makes it answer for another. */
const ANSWERS_FOR: Record<string, string> = {};

/** Paths whose lookup fails as a busy gateway's does: not "no such setting". */
const LOOKUP_FAILS = new Set<string>();

/** A gateway whose writes restart as the real ones do: the answer, then the connection drops. */
function settingsGateway(options: { restartDrops?: boolean } = {}) {
  const fake = new AccountsGateway();
  fake.config.gateway = { port: 18790, bind: "loopback", controlUi: { basePath: "/" } };
  fake.config.messages = { ackReaction: "👀" };
  fake.gateway.handlers["config.schema.lookup"] = (params) => {
    const path = (params as { path: string }).path;
    if (LOOKUP_FAILS.has(path))
      throw new GatewayError({ code: "UNAVAILABLE", message: "schema is loading" });
    const answered = ANSWERS_FOR[path] ?? path;
    if (!Object.hasOwn(NODES, answered))
      throw new GatewayError({ code: "INVALID_REQUEST", message: "config schema path not found" });
    const { kind, schema } = NODES[answered]!;
    return {
      path: answered,
      schema,
      hint: { label: answered === "gateway.port" ? "Gateway Port" : undefined },
      children: [],
      ...(kind === null ? {} : { reloadKind: kind }),
    };
  };
  const patch = fake.gateway.handlers["config.patch"]!;
  fake.gateway.handlers["config.patch"] = (params) => {
    const raw = JSON.parse((params as { raw: string }).raw) as Config;
    patch(params);
    const restart = JSON.stringify(raw).includes('"gateway"');
    if (restart && options.restartDrops !== false) setTimeout(() => fake.gateway.dropAll(), 5);
    return {
      ok: true,
      hash: `h${fake.revision}`,
      sentinel: { payload: { stats: { requiresRestart: restart } } },
    };
  };
  return fake;
}

async function settings(
  options: { fake?: AccountsGateway; scopes?: readonly string[]; restartMs?: number } = {},
) {
  const fake = options.fake ?? settingsGateway();
  const run = await accountsClient({
    gateway: fake,
    ...(options.scopes ? { scopes: options.scopes } : {}),
    settingsWaits: { restartMs: options.restartMs ?? 4_000, pauseMs: 20 },
  });
  /** Where the screen is drawn now: the gateway and the connection. */
  const shownStamp = (): SettingsStamp => ({
    ...gatewayStamp(run.client.state.connection),
    hello: run.client.state.connection.hello,
  });
  const stamp = shownStamp();
  const state = () => run.client.state.gatewaySettings;
  /** What a control for `path` draws now: the gateway's value as the screen last read it. */
  const shownOf = (path: string): ReadValue => {
    let node: unknown = fake.config;
    for (const key of path.split(".")) {
      if (!node || typeof node !== "object" || !Object.hasOwn(node, key))
        return { value: null, set: false };
      node = (node as Config)[key];
    }
    return { value: node as SettingValue, set: true };
  };
  /** An edit from a control drawn now, unless `shown` says what it was drawn from. */
  const change = (path: string, value: SettingValue, shown = shownOf(path), at = stamp) =>
    run.client.changeGatewaySetting(path, value, shown, at);
  /** A press on Use or Keep for the conflict the foot shows now. */
  const settle = (path: string, keep: "mine" | "theirs", at = stamp) => {
    const edit = state()!.staged.find((each) => each.path === path)!;
    run.client.settleGatewaySetting(path, keep, edit.since!, edit.value, at);
  };
  return { ...run, stamp, shownStamp, state, change, settle };
}

const gatewayOf = (fake: AccountsGateway) => fake.config.gateway as Config & { controlUi: Config };

/** Another device writes the config, as an admin client of its own. */
function otherDeviceWrites(fake: AccountsGateway, change: (config: Config) => void) {
  change(fake.config as Config);
  fake.revision += 1;
}

/** A gateway handler that waits until `release` is called. */
function held<T>(handler: (params: unknown) => T) {
  const waiting: Array<() => void> = [];
  return {
    handler: (params: unknown) =>
      new Promise<T>((resume) => waiting.push(() => resume(handler(params)))),
    waiting: () => waiting.length,
    release: () => waiting.splice(0).forEach((go) => go()),
  };
}

describe("F-620: OpenClaw's settings: changes that restart wait for one Save and restart", () => {
  it("a restart change waits in the foot with its baseline; a hot change applies at once", async () => {
    const { change, fake, state } = await settings();
    await expect(change("gateway.controlUi.basePath", "/c794")).resolves.toBe("staged");
    expect(fake.gateway.calls("config.patch")).toHaveLength(0);
    expect(state()?.staged).toEqual([
      {
        path: "gateway.controlUi.basePath",
        label: "basePath",
        value: "/c794",
        baseline: { value: "/", set: true },
      },
    ]);
    await expect(change("messages.ackReaction", "✅")).resolves.toBe("applied");
    expect(fake.gateway.calls("config.patch")).toHaveLength(1);
    expect((fake.config.messages as Config).ackReaction).toBe("✅");
    expect(state()?.save).toMatchObject({ status: "saved", restart: false });
    // The hot change didn't flush the waiting one.
    expect(state()?.staged.map((each) => each.path)).toEqual(["gateway.controlUi.basePath"]);
    expect(gatewayOf(fake).controlUi.basePath).toBe("/");
  });

  it("a setting whose reload kind can't be read waits too, and so does every change with reload off", async () => {
    const { change, fake, state } = await settings();
    await expect(change("plugins.unknownThing", true)).resolves.toBe("staged");
    otherDeviceWrites(fake, (config) => {
      (config.gateway as Config).reload = { mode: "off" };
    });
    await expect(change("messages.ackReaction", "✅")).resolves.toBe("staged");
    expect(fake.gateway.calls("config.patch")).toHaveLength(0);
    expect(state()?.staged.map((each) => each.path)).toEqual([
      "plugins.unknownThing",
      "messages.ackReaction",
    ]);
  });

  it("an edit back to its baseline leaves the foot; a second edit keeps the first baseline", async () => {
    const { change, state } = await settings();
    await change("gateway.port", 18800);
    await change("gateway.port", 18801);
    expect(state()?.staged).toMatchObject([
      { path: "gateway.port", label: "Gateway Port", value: 18801, baseline: { value: 18790 } },
    ]);
    await expect(change("gateway.port", 18790)).resolves.toBe("unstaged");
    expect(state()?.staged).toEqual([]);
  });

  it("a second edit after another device's change keeps the first baseline, so Save still sees it", async () => {
    const { change, client, fake, stamp, state } = await settings();
    await change("gateway.port", 18800);
    otherDeviceWrites(fake, (config) => {
      (config.gateway as Config).port = 18810;
    });
    await change("gateway.port", 18801, { value: 18790, set: true });
    expect(state()?.staged[0]?.baseline).toEqual({ value: 18790, set: true });
    await expect(client.saveGatewaySettings(stamp)).rejects.toThrow(SINCE_CHANGED);
    expect(fake.gateway.calls("config.patch")).toHaveLength(0);
  });

  it("two restart changes go in one write with a fresh hash, and read back applied after the restart", async () => {
    const { change, client, fake, stamp, state } = await settings();
    await change("gateway.controlUi.basePath", "/c794");
    await change("gateway.port", 18800);
    // Another device writes something else meanwhile: the save uses the newer hash.
    otherDeviceWrites(fake, (config) => {
      (config.messages as Config).ackReaction = "👍";
    });
    await client.saveGatewaySettings(stamp);
    const patches = fake.gateway.calls("config.patch") as Array<{ raw: string; baseHash: string }>;
    expect(patches).toHaveLength(1);
    expect(patches[0]!.baseHash).toBe("h2");
    expect(JSON.parse(patches[0]!.raw)).toEqual({
      gateway: { controlUi: { basePath: "/c794" }, port: 18800 },
    });
    expect(state()?.staged).toEqual([]);
    expect(state()?.save).toMatchObject({
      status: "saved",
      restart: true,
      acknowledged: true,
      revision: "h3",
      written: [
        { path: "gateway.controlUi.basePath", value: "/c794" },
        { path: "gateway.port", value: 18800 },
      ],
    });
    expect(gatewayOf(fake)).toMatchObject({ port: 18800, controlUi: { basePath: "/c794" } });
  }, 15_000);

  it("a staged edit whose setting another device changed is refused until settled", async () => {
    const { change, client, fake, settle, stamp, state } = await settings();
    await change("gateway.port", 18800);
    otherDeviceWrites(fake, (config) => {
      (config.gateway as Config).port = 18810;
    });
    await expect(client.saveGatewaySettings(stamp)).rejects.toThrow(SINCE_CHANGED);
    expect(fake.gateway.calls("config.patch")).toHaveLength(0);
    expect(state()?.staged[0]?.since).toEqual({ value: 18810, set: true });
    // Pressed again before settling: still nothing written.
    await expect(client.saveGatewaySettings(stamp)).rejects.toThrow(SINCE_CHANGED);
    expect(fake.gateway.calls("config.patch")).toHaveLength(0);
    settle("gateway.port", "mine");
    expect(state()?.staged[0]).toEqual({
      path: "gateway.port",
      label: "Gateway Port",
      value: 18800,
      baseline: { value: 18810, set: true },
    });
    await client.saveGatewaySettings(stamp);
    expect(fake.gateway.calls("config.patch")).toHaveLength(1);
    expect(gatewayOf(fake).port).toBe(18800);
  }, 15_000);

  it("keeping the other device's value drops the edit and writes nothing", async () => {
    const { change, client, fake, settle, stamp, state } = await settings();
    await change("gateway.port", 18800);
    await change("gateway.bind", "lan");
    otherDeviceWrites(fake, (config) => {
      (config.gateway as Config).port = 18810;
    });
    await expect(client.saveGatewaySettings(stamp)).rejects.toThrow(SINCE_CHANGED);
    // Only the setting that moved is marked.
    expect(state()?.staged.map((each) => [each.path, each.since?.value ?? null])).toEqual([
      ["gateway.port", 18810],
      ["gateway.bind", null],
    ]);
    settle("gateway.port", "theirs");
    expect(state()?.staged.map((each) => each.path)).toEqual(["gateway.bind"]);
    expect(fake.gateway.calls("config.patch")).toHaveLength(0);
    expect(gatewayOf(fake).port).toBe(18810);
  });

  it("an edit staged while a save is under way keeps waiting after it", async () => {
    const fake = settingsGateway({ restartDrops: false });
    const { change, client, stamp, state } = await settings({ fake });
    await change("gateway.port", 18800);
    // The bind edit's read is held, so it stages after the save has started; the save's answer
    // is held until then.
    const get = fake.gateway.handlers["config.get"]!;
    const firstGet = held(get);
    let gets = 0;
    fake.gateway.handlers["config.get"] = (params) =>
      (gets += 1) === 1 ? firstGet.handler(params) : get(params);
    const patch = held(fake.gateway.handlers["config.patch"]!);
    fake.gateway.handlers["config.patch"] = patch.handler;
    const binding = change("gateway.bind", "lan");
    await until(() => firstGet.waiting() === 1);
    const saving = client.saveGatewaySettings(stamp);
    await until(() => patch.waiting() === 1);
    firstGet.release();
    await binding;
    patch.release();
    await saving;
    expect(JSON.parse((fake.gateway.calls("config.patch")[0] as { raw: string }).raw)).toEqual({
      gateway: { port: 18800 },
    });
    expect(state()?.staged.map((each) => [each.path, each.value])).toEqual([
      ["gateway.bind", "lan"],
    ]);
  }, 15_000);

  it("Discard sets every waiting edit aside and writes nothing", async () => {
    const { change, client, fake, state } = await settings();
    await change("gateway.port", 18800);
    client.discardGatewaySettings();
    expect(state()?.staged).toEqual([]);
    expect(fake.gateway.calls("config.patch")).toHaveLength(0);
  });

  it("OpenClaw's refusal is kept under the setting its path names, and the edit keeps waiting", async () => {
    const fake = settingsGateway();
    const { change, client, stamp, state } = await settings({ fake });
    await change("gateway.bind", "everywhere");
    fake.gateway.handlers["config.patch"] = () => {
      throw new GatewayError({
        code: "INVALID_REQUEST",
        message:
          'invalid config: gateway.bind: Invalid input (allowed: "auto", "lan", "loopback", "custom", "tailnet")',
        details: {
          issues: [
            {
              path: "gateway.bind",
              message: 'Invalid input (allowed: "auto", "lan", "loopback", "custom", "tailnet")',
            },
          ],
        },
      });
    };
    await expect(client.saveGatewaySettings(stamp)).rejects.toThrow(
      "OpenClaw refused this change. Nothing was changed.",
    );
    // The setting is named, and the fixed sentence is all that is said of OpenClaw's refusal.
    expect(state()?.staged[0]).toMatchObject({ path: "gateway.bind", issue: REFUSED });
    expect(state()?.save).toMatchObject({
      status: "failed",
      error: "OpenClaw refused this change. Nothing was changed.",
    });
    expect(gatewayOf(fake).bind).toBe("loopback");
  });

  it("a write whose answer was lost is read back, never sent again, and not said as applied", async () => {
    const fake = settingsGateway({ restartDrops: false });
    const { change, client, stamp, state } = await settings({ fake });
    await change("gateway.port", 18800);
    const patch = fake.gateway.handlers["config.patch"]!;
    fake.gateway.handlers["config.patch"] = (params) => {
      patch(params);
      fake.gateway.dropAll();
      return { ok: true };
    };
    await client.saveGatewaySettings(stamp);
    expect(fake.gateway.calls("config.patch")).toHaveLength(1);
    // The settings hold what was sent, but nothing says this write put it there.
    expect(gatewayOf(fake).port).toBe(18800);
    expect(state()?.save).toMatchObject({ status: "unconfirmed", acknowledged: false });
    expect(state()?.staged).toEqual([]);
  }, 15_000);

  it("saved, then changed on another device: said as saved, with what is there now", async () => {
    const fake = settingsGateway({ restartDrops: false });
    const { change, client, stamp, state } = await settings({ fake });
    await change("gateway.port", 18800);
    const patch = fake.gateway.handlers["config.patch"]!;
    fake.gateway.handlers["config.patch"] = (params) => {
      const answer = patch(params);
      otherDeviceWrites(fake, (config) => {
        (config.gateway as Config).port = 18810;
      });
      return answer;
    };
    await client.saveGatewaySettings(stamp);
    expect(state()?.save).toMatchObject({
      status: "changedSince",
      current: [{ path: "gateway.port", value: 18810, set: true }],
    });
  }, 15_000);

  it("saved but not applied, and contact lost, are said as they are", async () => {
    const fake = settingsGateway({ restartDrops: false });
    const get = fake.gateway.handlers["config.get"]!;
    let applied = true;
    fake.gateway.handlers["config.get"] = (params) => {
      const answer = get(params) as Config;
      return applied ? answer : { ...answer, appliedConfigHash: "r-old" };
    };
    const { change, client, shownStamp, state } = await settings({ fake, restartMs: 300 });
    await change("gateway.port", 18800);
    applied = false;
    await client.saveGatewaySettings(shownStamp());
    expect(state()?.save?.status).toBe("notApplied");
    applied = true;

    await change("gateway.port", 18801, undefined, shownStamp());
    fake.gateway.refuseConnections = true;
    const patch = fake.gateway.handlers["config.patch"]!;
    fake.gateway.handlers["config.patch"] = (params) => {
      // The gateway takes it and goes away before answering.
      const answer = patch(params);
      fake.gateway.dropAll();
      return answer;
    };
    await client.saveGatewaySettings(shownStamp());
    expect(state()?.save?.status).toBe("unreachable");
  }, 15_000);

  it("a setting that holds a secret is refused before anything is read back or written", async () => {
    const fake = settingsGateway();
    (fake.config.gateway as Config).auth = { token: REDACTED_SECRET };
    const { change } = await settings({ fake });
    await expect(change("gateway.auth.token", "made-up-token-value")).rejects.toThrow(
      SECRET_REFUSED,
    );
    await expect(change("gateway.port", REDACTED_SECRET)).rejects.toThrow();
    expect(fake.gateway.calls("config.patch")).toHaveLength(0);
  });

  it("nothing is staged or written without admin access", async () => {
    const { change, fake } = await settings({ scopes: ["operator.read", "operator.write"] });
    const reads = fake.gateway.calls("config.get").length;
    await expect(change("gateway.port", 18800)).rejects.toThrow(
      "Changing OpenClaw's settings needs admin access.",
    );
    expect(fake.gateway.calls("config.get")).toHaveLength(reads);
    expect(fake.gateway.calls("config.patch")).toHaveLength(0);
  });

  it("the staged edits are kept within their bounds", async () => {
    const { change, client } = await settings();
    await change("gateway.port", 18800);
    const state = client.state;
    expect(enforceState(state).gatewaySettings).toEqual(state.gatewaySettings);
  });
});

describe("#794: what a change and its save may write, and what the foot may say", () => {
  it("1. an edit made from a value another device has changed since waits with both values", async () => {
    const { change, client, fake, stamp, state } = await settings();
    const shown = { value: 18790, set: true };
    // Another device writes between the draw and the edit.
    otherDeviceWrites(fake, (config) => {
      (config.gateway as Config).port = 18810;
    });
    await expect(change("gateway.port", 18800, shown)).resolves.toBe("staged");
    expect(state()?.staged[0]).toMatchObject({
      value: 18800,
      baseline: { value: 18790, set: true },
      since: { value: 18810, set: true },
    });
    await expect(client.saveGatewaySettings(stamp)).rejects.toThrow(SINCE_CHANGED);
    expect(fake.gateway.calls("config.patch")).toHaveLength(0);
    // One that would apply at once is refused, and nothing is written.
    const reaction = { value: "👀", set: true };
    otherDeviceWrites(fake, (config) => {
      (config.messages as Config).ackReaction = "👍";
    });
    await expect(change("messages.ackReaction", "✅", reaction)).rejects.toThrow(
      CHANGED_SINCE_SHOWN,
    );
    expect(fake.gateway.calls("config.patch")).toHaveLength(0);
    expect((fake.config.messages as Config).ackReaction).toBe("👍");
  });

  it("2. a late press for a conflict that is no longer the one waiting changes nothing", async () => {
    const { change, client, fake, stamp, state } = await settings();
    await change("gateway.port", 18800);
    otherDeviceWrites(fake, (config) => {
      (config.gateway as Config).port = 18810;
    });
    await expect(client.saveGatewaySettings(stamp)).rejects.toThrow(SINCE_CHANGED);
    const first = state()!.staged[0]!.since!;
    expect(first).toEqual({ value: 18810, set: true });
    // "Use 18800" on the first conflict.
    client.settleGatewaySetting("gateway.port", "mine", first, 18800, stamp);
    // A second conflict, which the person hasn't seen yet.
    otherDeviceWrites(fake, (config) => {
      (config.gateway as Config).port = 18820;
    });
    await expect(client.saveGatewaySettings(stamp)).rejects.toThrow(SINCE_CHANGED);
    expect(state()?.staged[0]?.since).toEqual({ value: 18820, set: true });
    // A second press of the first conflict's button arrives late: nothing changes.
    expect(() => client.settleGatewaySetting("gateway.port", "mine", first, 18800, stamp)).toThrow(
      SETTLE_OUT_OF_DATE,
    );
    // Nor does one naming another value of the person's own.
    expect(() =>
      client.settleGatewaySetting(
        "gateway.port",
        "mine",
        { value: 18820, set: true },
        18801,
        stamp,
      ),
    ).toThrow(SETTLE_OUT_OF_DATE);
    expect(state()?.staged[0]).toMatchObject({
      baseline: { value: 18810 },
      since: { value: 18820 },
    });
    expect(fake.gateway.calls("config.patch")).toHaveLength(0);
    // The press on the conflict shown now settles it.
    client.settleGatewaySetting("gateway.port", "mine", { value: 18820, set: true }, 18800, stamp);
    expect(state()?.staged[0]?.baseline).toEqual({ value: 18820, set: true });
  });

  it("3. a Save pressed before a reconnect sends nothing on the connection that replaced it", async () => {
    const fake = settingsGateway({ restartDrops: false });
    const { change, client, shownStamp, state } = await settings({ fake });
    await change("gateway.port", 18800);
    const before = shownStamp();
    fake.gateway.dropAll();
    await until(
      () =>
        client.state.connection.status === "connected" &&
        client.state.connection.hello !== before.hello,
    );
    // The same gateway answers again.
    expect(client.state.connection.gatewayId).toBe(before.gatewayId);
    await expect(client.saveGatewaySettings(before)).rejects.toThrow();
    expect(fake.gateway.calls("config.patch")).toHaveLength(0);
    expect(state()?.staged.map((each) => each.path)).toEqual(["gateway.port"]);
    // Pressed again on the screen as it is now: it is sent.
    await client.saveGatewaySettings(shownStamp());
    expect(fake.gateway.calls("config.patch")).toHaveLength(1);
  }, 15_000);

  it("1. two connections with the same clock value are told apart when staging, settling, pressing Save and after the read", async () => {
    // Every connection starts at the same millisecond.
    const clock = vi.spyOn(Date, "now").mockReturnValue(1_800_000_000_000);
    try {
      const fake = settingsGateway({ restartDrops: false });
      const { change, client, settle, shownStamp, state } = await settings({ fake });
      await change("gateway.port", 18800);
      otherDeviceWrites(fake, (config) => {
        (config.gateway as Config).port = 18810;
      });
      await expect(client.saveGatewaySettings(shownStamp())).rejects.toThrow(SINCE_CHANGED);
      const before = shownStamp();
      const reconnect = async () => {
        const hello = client.state.connection.hello;
        const at = client.state.connection.connectedAt;
        fake.gateway.dropAll();
        await until(
          () =>
            client.state.connection.status === "connected" &&
            client.state.connection.hello !== hello,
        );
        // The new connection's clock value is the old one's.
        expect(client.state.connection.connectedAt).toBe(at);
      };
      await reconnect();
      // Staging, from the screen drawn before.
      await expect(change("gateway.bind", "lan", undefined, before)).rejects.toThrow();
      // Use or Keep, from that screen.
      expect(() => settle("gateway.port", "mine", before)).toThrow();
      expect(state()?.staged[0]?.since).toEqual({ value: 18810, set: true });
      settle("gateway.port", "mine", shownStamp());
      // Save pressed on that screen.
      await expect(client.saveGatewaySettings(before)).rejects.toThrow();
      expect(fake.gateway.calls("config.patch")).toHaveLength(0);
      // A reconnect while the Save reads: nothing leaves on the new connection.
      const plain = fake.gateway.handlers["config.get"]!;
      const get = held(plain);
      fake.gateway.handlers["config.get"] = get.handler;
      const saving = client.saveGatewaySettings(shownStamp()).then(
        () => "sent",
        () => "refused",
      );
      await until(() => get.waiting() === 1);
      fake.gateway.handlers["config.get"] = plain;
      await reconnect();
      get.release();
      expect(await saving).toBe("refused");
      expect(fake.gateway.calls("config.patch")).toHaveLength(0);
      expect(state()?.staged.map((each) => each.path)).toEqual(["gateway.port"]);
    } finally {
      clock.mockRestore();
    }
  }, 20_000);

  it("4. two Saves released together send one config.patch", async () => {
    const fake = settingsGateway({ restartDrops: false });
    const { change, client, stamp } = await settings({ fake });
    await change("gateway.port", 18800);
    const plain = fake.gateway.handlers["config.get"]!;
    const get = held(plain);
    fake.gateway.handlers["config.get"] = get.handler;
    // Both pressed together; each outcome is taken as it comes.
    const settled = Promise.allSettled([
      client.saveGatewaySettings(stamp),
      client.saveGatewaySettings(stamp),
    ]);
    await until(() => get.waiting() >= 1);
    fake.gateway.handlers["config.get"] = plain;
    get.release();
    const outcomes = await settled;
    expect(outcomes.map((each) => each.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(
      outcomes.flatMap((each) => (each.status === "rejected" ? [String(each.reason)] : [])),
    ).toEqual([`Error: ${SAVE_UNDER_WAY}`]);
    expect(fake.gateway.calls("config.patch")).toHaveLength(1);
  }, 15_000);

  it("5. without the gateway's revisions, or with another one running, it is never said as applied", async () => {
    const fake = settingsGateway({ restartDrops: false });
    const get = fake.gateway.handlers["config.get"]!;
    let revisions = false;
    fake.gateway.handlers["config.get"] = (params) => {
      const answer = get(params) as Config;
      if (revisions) return answer;
      const { configRevisionHash: _, appliedConfigHash: __, ...rest } = answer;
      return rest;
    };
    const { change, client, shownStamp, state } = await settings({ fake, restartMs: 300 });
    await change("gateway.port", 18800);
    await client.saveGatewaySettings(shownStamp());
    // The value reads back, but nothing shows it running.
    expect(state()?.save?.status).toBe("savedUnconfirmed");

    // The answer names no revision: the same.
    revisions = true;
    await change("gateway.port", 18801, undefined, shownStamp());
    const patch = fake.gateway.handlers["config.patch"]!;
    fake.gateway.handlers["config.patch"] = (params) => {
      const { hash: _, ...answer } = patch(params) as Config;
      return answer;
    };
    await client.saveGatewaySettings(shownStamp());
    expect(state()?.save?.status).toBe("savedUnconfirmed");

    // Another write saved and running since, with this one's value: not this write's revision.
    fake.gateway.handlers["config.patch"] = (params) => {
      const answer = patch(params);
      otherDeviceWrites(fake, (config) => {
        (config.messages as Config).ackReaction = "👍";
      });
      return answer;
    };
    await change("gateway.port", 18802, undefined, shownStamp());
    await client.saveGatewaySettings(shownStamp());
    expect(state()?.save?.status).toBe("savedUnconfirmed");
    expect(gatewayOf(fake).port).toBe(18802);
  }, 15_000);

  it("9. a setting another part of Clawtrate writes, or one OpenClaw doesn't have, is refused before anything is kept", async () => {
    const { change, client, fake } = await settings();
    for (const path of [
      "agents.defaults.model",
      "agents.defaults.model.primary",
      "agents.defaults",
      "agents",
      "agents.entries.juniper.tools.exec",
      "auth.order",
      "plugins.entries.clawtrate-bots.enabled",
      "channels.telegram",
      "commands.ownerAllowFrom",
      "bindings",
    ])
      await expect(change(path, "x"), path).rejects.toThrow(/This setting is changed in /);
    expect(fake.gateway.calls("config.patch")).toHaveLength(0);
    await expect(change("nothing.here", 1)).rejects.toThrow("OpenClaw doesn't have that setting.");
    expect(client.state.gatewaySettings?.staged ?? []).toEqual([]);
    expect(ownedElsewhere("agents.defaults.timeoutSeconds")).toBeNull();
    expect(ownedElsewhere("plugins.entries.web-search.enabled")).toBeNull();
    expect(ownedElsewhere("gateway.port")).toBeNull();
    expect(ownedElsewhere("agents.defaults.model")).toBe("Default model");
  });
});

describe("#794 round 2: what may wait, what a refusal may say, and what Discard stops", () => {
  it("4. Discard is refused while a Save holds its latch, and that Save sends what waits", async () => {
    const fake = settingsGateway({ restartDrops: false });
    const { change, client, stamp, state } = await settings({ fake });
    await change("gateway.port", 18800);
    const plain = fake.gateway.handlers["config.get"]!;
    const get = held(plain);
    fake.gateway.handlers["config.get"] = get.handler;
    const saving = client.saveGatewaySettings(stamp);
    await until(() => get.waiting() === 1);
    expect(() => client.discardGatewaySettings()).toThrow(SAVE_UNDER_WAY);
    expect(state()?.staged.map((each) => each.path)).toEqual(["gateway.port"]);
    fake.gateway.handlers["config.get"] = plain;
    get.release();
    await saving;
    expect(fake.gateway.calls("config.patch")).toHaveLength(1);
  }, 15_000);

  it("5. a change over or under a setting already waiting is refused, naming it", async () => {
    const { change, fake, state } = await settings();
    await change("gateway.controlUi.basePath", "/c794");
    await expect(change("gateway.controlUi", "on")).rejects.toThrow(overlapsWaiting("basePath"));
    expect(state()?.staged.map((each) => each.path)).toEqual(["gateway.controlUi.basePath"]);
    fake.config.gateway = { ...(fake.config.gateway as Config) };
    const parentless = settingsGateway();
    parentless.config.gateway = { port: 18790, bind: "loopback" };
    const other = await settings({ fake: parentless });
    await other.change("gateway.controlUi", "on");
    await expect(other.change("gateway.controlUi.basePath", "/other")).rejects.toThrow(
      overlapsWaiting("controlUi"),
    );
    expect(other.state()?.staged.map((each) => each.path)).toEqual(["gateway.controlUi"]);
  });

  it("6. a setting whose schema couldn't be read is not staged", async () => {
    const { change, fake, state } = await settings();
    LOOKUP_FAILS.add("gateway.port");
    try {
      await expect(change("gateway.port", 18800)).rejects.toThrow(NOT_CHECKED);
    } finally {
      LOOKUP_FAILS.clear();
    }
    expect(state()?.staged ?? []).toEqual([]);
    expect(fake.gateway.calls("config.patch")).toHaveLength(0);
  });
});

describe("#794 round 3: only a switch or a choice waits, a refusal is a fixed sentence, a setting is named one way", () => {
  it("1. every kind that is not a switch, a choice or a number in its bounds is refused, and nothing of its value is kept anywhere", async () => {
    const { change, client, fake } = await settings();
    const secret = "made-up-secret-7k2";
    const cases: Array<[string, SettingValue]> = [
      // An object, a list, free text, and a number outside its bounds or not whole.
      ["hooks.relay", { endpoint: { header: secret } }],
      ["hooks.names", [secret]],
      ["hooks.note", secret],
      ["hooks.limit", 0],
      ["hooks.limit", 7.5],
      // A value not in the setting's list.
      ["gateway.bind", secret],
      ["gateway.port", 18799],
      // Under a patterned map, a `$ref`, an `anyOf` that isn't only plain values.
      ["hooks.byName.relay", secret],
      ["hooks.either", secret],
    ];
    const errors: string[] = [];
    for (const [path, value] of cases) {
      const refused = await change(path, value).then(
        () => null,
        (error: unknown) => (error as Error).message,
      );
      expect(refused, path).not.toBeNull();
      errors.push(refused!);
    }
    // Each is refused with the one fixed sentence.
    expect(new Set(errors)).toEqual(new Set([CANT_CHANGE_HERE]));
    expect(JSON.stringify(client.state)).not.toContain(secret);
    expect(JSON.stringify(errors)).not.toContain(secret);
    expect(JSON.stringify(fake.gateway.calls("config.patch"))).not.toContain(secret);
    expect(client.state.gatewaySettings?.staged ?? []).toEqual([]);
    // The bridge takes no object, list or long text for a setting at all.
    const stamp = { gatewayId: "gateway-a", target: 1, hello: 1 };
    for (const value of [{ header: secret }, [secret], "x".repeat(81)])
      expect(() =>
        parseBridgeCommand({
          type: "changeGatewaySetting",
          path: "hooks.relay",
          value,
          shown: { value: null, set: false },
          stamp,
        }),
      ).toThrow();
  });

  it("1. a switch and a choice are staged, saved with one patch and read back", async () => {
    const fake = settingsGateway();
    (fake.config.gateway as Config).tls = { enabled: false };
    const { change, client, state, shownStamp } = await settings({ fake });
    await expect(change("gateway.tls.enabled", true)).resolves.toBe("staged");
    await expect(change("gateway.bind", "lan")).resolves.toBe("staged");
    await client.saveGatewaySettings(shownStamp());
    const patches = fake.gateway.calls("config.patch") as Array<{ raw: string }>;
    expect(patches).toHaveLength(1);
    expect(JSON.parse(patches[0]!.raw)).toEqual({
      gateway: { tls: { enabled: true }, bind: "lan" },
    });
    expect(state()?.save?.status).toBe("saved");
  }, 15_000);

  it("2. OpenClaw's refusal is the fixed sentence: a short secret, one split by spaces or over two lines reaches neither the state nor the bridge", async () => {
    const fake = settingsGateway();
    const { change, client, stamp, state } = await settings({ fake });
    await change("gateway.bind", "tailnet");
    // Every made-up part has a letter after "f": the values made at random for each run (a save's
    // id, which is hex, and the connection's target and times, which are digits) can't hold one,
    // so a part found in the state is one that leaked, never a chance match.
    for (const said of ["pw7kq", "madeup 12qx 34wy 56vz", "first line\nzq2-second-line"]) {
      fake.gateway.handlers["config.patch"] = () => {
        throw new GatewayError({
          code: "INVALID_REQUEST",
          message: `invalid config: ${said}`,
          details: { issues: [{ path: "gateway.bind", message: said }] },
        });
      };
      const refused = await client.saveGatewaySettings(stamp).then(
        () => "",
        (error: unknown) => (error as Error).message,
      );
      expect(refused).toBe(REFUSED);
      expect(state()?.staged[0]?.issue).toBe(REFUSED);
      expect(state()?.save?.error).toBe(REFUSED);
      // Each made-up part of the secret, which nothing else in the state says.
      for (const part of said.split(/\s+/).filter((each) => /\d/.test(each)))
        expect(JSON.stringify(client.state), part).not.toContain(part);
    }
  });

  it("3. the lookup's answer must name exactly the setting asked for", async () => {
    const { change, client, fake } = await settings();
    // A switch nobody has set yet, whose lookup answers for a choice that takes "lan".
    ANSWERS_FOR["gateway.tls.enabled"] = "gateway.bind";
    try {
      await expect(change("gateway.tls.enabled", "lan")).rejects.toThrow(CANT_CHANGE_HERE);
    } finally {
      delete ANSWERS_FOR["gateway.tls.enabled"];
    }
    expect(client.state.gatewaySettings?.staged ?? []).toEqual([]);
    expect(fake.gateway.calls("config.patch")).toHaveLength(0);
  });

  it("3. any other spelling of a setting is refused before the gateway is asked", async () => {
    const { change, fake } = await settings();
    const asked = fake.gateway.calls("config.schema.lookup").length;
    for (const path of [
      "gateway[bind]",
      "gateway. bind",
      "gateway.bind ",
      "gateway..bind",
      ".gateway.bind",
      "gateway.*",
      "hooks.mappings.0",
      "gateway\\bind",
    ])
      await expect(change(path, "lan"), path).rejects.toThrow(
        "That isn't a setting Clawtrate can change.",
      );
    expect(fake.gateway.calls("config.schema.lookup")).toHaveLength(asked);
  });

  it("3. a second choice for a setting already waiting replaces the first: one row, the newest", async () => {
    const { change, state } = await settings();
    await change("gateway.bind", "lan");
    await change("gateway.bind", "tailnet");
    expect(state()?.staged.map((each) => [each.path, each.value])).toEqual([
      ["gateway.bind", "tailnet"],
    ]);
  });
});

describe("#794: what a control can make happen, in any order", () => {
  it("1. the newest choice of a setting wins: an older edit that finishes later changes nothing", async () => {
    const fake = settingsGateway();
    const { change, state } = await settings({ fake });
    const lookup = fake.gateway.handlers["config.schema.lookup"]!;
    const first = held(lookup);
    let lookups = 0;
    fake.gateway.handlers["config.schema.lookup"] = (params) =>
      (lookups += 1) === 1 ? first.handler(params) : lookup(params);
    const older = change("gateway.bind", "lan");
    await until(() => first.waiting() === 1);
    await expect(change("gateway.bind", "tailnet")).resolves.toBe("staged");
    first.release();
    await expect(older).resolves.toBe("superseded");
    expect(state()?.staged.map((each) => [each.path, each.value])).toEqual([
      ["gateway.bind", "tailnet"],
    ]);
  });

  it("2. a change that applies at once is said applied only when a read showed it running", async () => {
    const fake = settingsGateway({ restartDrops: false });
    const { change, state } = await settings({ fake, restartMs: 300 });
    await expect(change("messages.ackReaction", "✅")).resolves.toBe("applied");
    const patch = fake.gateway.handlers["config.patch"]!;
    fake.gateway.handlers["config.patch"] = (params) => {
      patch(params);
      // The gateway takes it and the answer is lost.
      fake.gateway.dropAll();
      return { ok: true };
    };
    await expect(change("messages.ackReaction", "👍")).resolves.toBe("unconfirmed");
    expect(state()?.save?.status).not.toBe("saved");
  }, 15_000);

  it("3. a waiting choice the person replaces with one that applies at once is retired with that write", async () => {
    const fake = settingsGateway({ restartDrops: false });
    (fake.config.gateway as Config).reload = { mode: "off" };
    const { change, state } = await settings({ fake });
    // With reload off it waits.
    await expect(change("messages.ackReaction", "✅")).resolves.toBe("staged");
    otherDeviceWrites(fake, (config) => {
      delete (config.gateway as Config).reload;
    });
    // Now it applies at once: the older choice doesn't stay waiting to be sent later.
    await expect(change("messages.ackReaction", "👍")).resolves.toBe("applied");
    expect(state()?.staged).toEqual([]);
    expect((fake.config.messages as Config).ackReaction).toBe("👍");
  }, 15_000);

  it("5. a boolean the schema limits to one value is not a two-way switch", async () => {
    expect(controlOf({ type: "boolean" })).toEqual({ kind: "switch" });
    for (const node of [
      { type: "boolean", const: true },
      { type: "boolean", enum: [true] },
      { type: "boolean", anyOf: [{ const: false }] },
    ])
      expect(controlOf(node), JSON.stringify(node)).toBeNull();
    const { change, fake } = await settings();
    await expect(change("gateway.locked", false)).rejects.toThrow(CANT_CHANGE_HERE);
    expect(fake.gateway.calls("config.patch")).toHaveLength(0);
  });
});

/** An engine on its own, with its context in the test's hands. */
function engineWith(options: {
  request: (method: string, params: unknown) => Promise<unknown>;
  admin?: () => boolean;
  scrub?: (text: string) => string;
}) {
  let state: GatewaySettingsState = initialGatewaySettings;
  let ids = 0;
  const engine = new GatewaySettingsEngine({
    request: options.request,
    get: () => state,
    update: (change) => {
      state = change(state);
    },
    connected: () => true,
    admin: options.admin ?? (() => true),
    gatewayNow: () => "gateway-a",
    socketEpoch: () => 1,
    serverVersion: () => "2026.11.12",
    now: () => Date.now(),
    randomId: () => `save-${(ids += 1)}`,
    scrub: options.scrub ?? ((text) => text),
    waits: () => ({ restartMs: 200, pauseMs: 5 }),
  });
  contexts.set(engine, {
    update: (change) => {
      state = change(state);
    },
  });
  return { engine, state: () => state };
}

const contexts = new WeakMap<
  GatewaySettingsEngine,
  { update(change: (state: GatewaySettingsState) => GatewaySettingsState): void }
>();
/** The engine's state, changed as another part of the client might (a second window). */
const engineState = (engine: GatewaySettingsEngine) => contexts.get(engine)!;

const config = { gateway: { port: 18790 } };
const answers = (patch: () => unknown) => async (method: string, params?: unknown) => {
  if (method === "config.get")
    return { config, hash: "h1", configRevisionHash: "r1", appliedConfigHash: "r1" };
  if (method === "config.schema.lookup")
    return {
      path: (params as { path: string } | undefined)?.path,
      reloadKind: "restart",
      schema: NODES["gateway.port"]!.schema,
    };
  if (method === "config.patch") return patch();
  throw new Error(method);
};

describe("#794: the engine's own guards", () => {
  it("7. a refusal crosses the bridge only as the fixed sentence", async () => {
    const credential = "made-up-credential-1111";
    const raw = `invalid config: gateway.port rejected for ${credential}`;
    const { engine, state } = engineWith({
      request: answers(() => {
        throw new GatewayProtocolRequestError({ code: "INVALID_REQUEST", message: raw });
      }),
      scrub: (text) => text.split(credential).join("[credential]"),
    });
    await engine.change("gateway.port", 18800, { value: 18790, set: true });
    const refused = await engine.save().then(
      () => null,
      (error: unknown) => error,
    );
    expect(refused).toBeInstanceOf(Error);
    expect(refused).not.toBeInstanceOf(GatewayProtocolRequestError);
    // OpenClaw's own words never cross: the fixed sentence does.
    expect((refused as Error).message).toBe(REFUSED);
    expect(JSON.stringify(state())).not.toContain(credential);
  });

  it("8. admin access gone during the fresh read: nothing is sent and the changes keep waiting", async () => {
    let admin = true;
    let patches = 0;
    const plain = answers(() => {
      patches += 1;
      return { ok: true, hash: "h2" };
    });
    const { engine, state } = engineWith({
      request: async (method, params) => {
        // The grant goes while the save reads the config.
        if (method === "config.get" && state().staged.length > 0) admin = false;
        return plain(method, params);
      },
      admin: () => admin,
    });
    await engine.change("gateway.port", 18800, { value: 18790, set: true });
    await expect(engine.save()).rejects.toThrow("Changing OpenClaw's settings needs admin access.");
    expect(patches).toBe(0);
    expect(state().staged.map((each) => each.path)).toEqual(["gateway.port"]);
    expect(state().save).toBeNull();
  });
});

describe("#794 round 2: the engine's guards at Save", () => {
  it("1. the connection is looked at when Save is pressed, after the read and right before the patch leaves", async () => {
    const moments: string[] = [];
    for (let failAt = 1; failAt <= 3; failAt += 1) {
      let patches = 0;
      const { engine, state } = engineWith({
        request: answers(() => {
          patches += 1;
          return { ok: true, hash: "h2" };
        }),
      });
      await engine.change("gateway.port", 18800, { value: 18790, set: true });
      let calls = 0;
      // The connection is gone from the `failAt`-th look on.
      const guard = () => {
        calls += 1;
        if (calls >= failAt) throw new Error("The connection changed before saving.");
      };
      await expect(engine.save(guard)).rejects.toThrow("The connection changed before saving.");
      expect(patches).toBe(0);
      expect(state().staged.map((each) => each.path)).toEqual(["gateway.port"]);
      moments.push(`look ${failAt}`);
    }
    expect(moments).toEqual(["look 1", "look 2", "look 3"]);
  });

  it("1. an edit is staged only while each look at the connection holds, the last as it is kept", async () => {
    let looks = 0;
    {
      const { engine } = engineWith({ request: answers(() => ({ ok: true })) });
      await engine.change("gateway.port", 18800, { value: 18790, set: true }, null, () => {
        looks += 1;
      });
    }
    // Before the read, after it, after the secret check inside the value, and as it is kept.
    expect(looks).toBe(4);
    for (let failAt = 1; failAt <= looks; failAt += 1) {
      const { engine, state } = engineWith({ request: answers(() => ({ ok: true })) });
      let calls = 0;
      await expect(
        engine.change("gateway.port", 18800, { value: 18790, set: true }, null, () => {
          calls += 1;
          if (calls >= failAt) throw new Error("The connection changed before saving.");
        }),
      ).rejects.toThrow("The connection changed before saving.");
      expect(state().staged).toEqual([]);
    }
  });

  it("4. what is sent is what waits when it leaves: a change to the waiting edits meanwhile sends nothing", async () => {
    let patches = 0;
    let during: (() => void) | null = null;
    const plain = answers(() => {
      patches += 1;
      return { ok: true, hash: "h2" };
    });
    const { engine, state } = engineWith({
      request: async (method, params) => {
        if (method === "config.get" && during) during();
        return plain(method, params);
      },
    });
    await engine.change("gateway.port", 18800, { value: 18790, set: true });
    // While the Save reads, the waiting edit becomes another value.
    during = () => {
      during = null;
      engineState(engine).update((current) => ({
        ...current,
        staged: current.staged.map((each) => ({ ...each, value: 18900 })),
      }));
    };
    await expect(engine.save()).rejects.toThrow(WAITING_CHANGED);
    expect(patches).toBe(0);
    expect(state().staged[0]?.value).toBe(18900);
  });

  it("6. at the Save each waiting setting is checked again against the owners, before a patch is built", async () => {
    let patches = 0;
    const { engine, state } = engineWith({
      request: answers(() => {
        patches += 1;
        return { ok: true, hash: "h2" };
      }),
    });
    await engine.change("gateway.port", 18800, { value: 18790, set: true });
    engineState(engine).update((current) => ({
      ...current,
      // A setting Default model writes, which this config doesn't hold yet.
      staged: current.staged.map((each) => ({
        ...each,
        path: "agents.defaults.model",
        baseline: { value: null, set: false },
      })),
    }));
    await expect(engine.save()).rejects.toThrow("This setting is changed in Default model.");
    expect(patches).toBe(0);
    expect(state().staged).toHaveLength(1);
  });
});

/** A made-up schema with every case All OpenClaw settings decides a control for. */
const WALK = {
  schema: {
    type: "object",
    properties: {
      browser: {
        type: "object",
        properties: {
          profile: { type: "boolean" },
          mode: { enum: ["a", "b"] },
          tabs: { type: "integer", minimum: 1, maximum: 10 },
          limit: { type: "number" },
          apiKeyDays: { type: "integer", minimum: 1 },
          note: { type: "string" },
          hosts: { type: "array", items: { type: "string" } },
          env: { type: "object", additionalProperties: { type: "string" } },
          "123": { type: "boolean" },
          secretMode: { type: "boolean" },
        },
      },
      diagnostics: { type: "object", properties: { enabled: { type: "boolean" } } },
      // Marked above, below and by a link's tag.
      relay: {
        type: "object",
        properties: {
          enabled: { type: "boolean" },
          inner: { type: "object", properties: { on: { type: "boolean" } } },
        },
      },
      store: { type: "object", additionalProperties: { type: "boolean" } },
      link: { type: "object", properties: { on: { type: "boolean" } } },
      // A choice with an option shaped like a link carrying a credential.
      feed: {
        type: "object",
        properties: { source: { enum: ["off", "https://relay/feed?token=made-up-0000"] } },
      },
      gateway: {
        type: "object",
        properties: {
          futureListener: {
            type: "object",
            properties: {
              enabled: { type: "boolean" },
              mode: { enum: ["a", "b"] },
              count: { type: "integer" },
            },
          },
        },
      },
      hooks: {
        type: "object",
        properties: {
          futureRelay: {
            type: "object",
            properties: {
              enabled: { type: "boolean" },
              mode: { enum: ["a", "b"] },
              count: { type: "integer" },
            },
          },
        },
      },
      plugins: {
        type: "object",
        properties: {
          entries: {
            type: "object",
            properties: {
              acme: {
                type: "object",
                properties: {
                  config: {
                    type: "object",
                    properties: {
                      futureSwitch: { type: "boolean" },
                      futureChoice: { enum: ["a"] },
                      futureCount: { type: "integer" },
                    },
                  },
                },
              },
              codex: {
                type: "object",
                properties: {
                  config: {
                    type: "object",
                    properties: {
                      computerUse: { type: "object", properties: { enabled: { type: "boolean" } } },
                    },
                  },
                },
              },
            },
          },
        },
      },
      mcp: {
        type: "object",
        properties: { apps: { type: "object", properties: { enabled: { type: "boolean" } } } },
      },
      agents: {
        type: "object",
        properties: {
          defaults: {
            type: "object",
            properties: { model: { type: "string" }, flag: { type: "boolean" } },
          },
        },
      },
      channels: {
        type: "object",
        properties: { acme: { type: "object", properties: { enabled: { type: "boolean" } } } },
      },
    },
  },
  uiHints: {
    relay: { sensitive: true },
    "store.*": { sensitive: true },
    "link.on": { tags: ["url-secret"] },
  },
};

/** The made-up switches and choices under each subtree All OpenClaw settings never changes. */
const CLOSED_SWITCHES = [
  "gateway.futureListener.enabled",
  "hooks.futureRelay.enabled",
  "plugins.entries.acme.config.futureSwitch",
];
const CLOSED_CHOICES = [
  "gateway.futureListener.mode",
  "hooks.futureRelay.mode",
  "plugins.entries.acme.config.futureChoice",
];
const CLOSED_NUMBERS = [
  "gateway.futureListener.count",
  "hooks.futureRelay.count",
  "plugins.entries.acme.config.futureCount",
];

/** A settings client whose gateway serves `WALK`, with each switch's value set. */
async function walking() {
  const fake = settingsGateway();
  fake.gateway.handlers["config.schema"] = () => WALK;
  fake.config.browser = {
    profile: false,
    mode: "a",
    tabs: 4,
    note: "made-up-prompt-0000",
    hosts: ["made-up-host-0000"],
    env: { KEY: "made-up-value-0000" },
  };
  fake.config.relay = { enabled: false };
  (fake.config.gateway as Config).futureListener = { enabled: false };
  fake.config.hooks = { futureRelay: { enabled: false } };
  const run = await settings({ fake });
  return { ...run, fake, viewer: createBridgeSession(run.client) };
}

describe("F-623: All OpenClaw settings: the list and the command", () => {
  it("D. for every setting of a schema, the list offers a control exactly where the command accepts a change", async () => {
    const { client, stamp } = await walking();
    const found = await client.searchGatewaySettings("", stamp);
    expect(found.rows.map((each) => each.path)).toEqual(
      settingsOfSchema(WALK).map((each) => each.path),
    );
    const decided: Array<[string, boolean, string | null]> = [];
    for (const row of found.rows)
      decided.push([row.path, row.offered, await client.gatewaySettingRefusal(row.path, stamp)]);
    for (const [path, offered, refused] of decided) expect(refused === null, path).toBe(offered);
    expect(decided.filter(([, offered]) => offered).map(([path]) => path)).toEqual([
      "browser.profile",
      "browser.mode",
      "browser.tabs",
      "browser.limit",
      "diagnostics.enabled",
      "agents.defaults.flag",
    ]);
    // Neither offers a choice or a number under a closed subtree, a choice with an option shaped
    // like a credential, nor a number under a key that marks a secret.
    for (const path of [...CLOSED_CHOICES, ...CLOSED_NUMBERS, "feed.source", "browser.apiKeyDays"])
      expect(decided.find(([each]) => each === path)?.[1], path).toBe(false);
    // A setting the schema doesn't list is refused.
    expect(await client.gatewaySettingRefusal("browser.unlisted", stamp)).toBe(NOT_LISTED);
  });

  it("C. a made-up switch, choice or number under gateway, hooks or plugins is refused by the bridge's command before anything is changed", async () => {
    const { fake, state, stamp, viewer } = await walking();
    const asked = () =>
      ["config.schema.lookup", "config.patch"].map((method) => fake.gateway.calls(method).length);
    const before = asked();
    for (const [path, value, shown] of [
      ...CLOSED_SWITCHES.map((path) => [path, true, false] as const),
      ...CLOSED_CHOICES.map((path) => [path, "a", "b"] as const),
      ...CLOSED_NUMBERS.map((path) => [path, 2, 1] as const),
    ])
      await expect(
        viewer.apply({
          type: "changeGatewaySetting",
          path,
          value,
          shown: { value: shown, set: true },
          stamp,
        }),
        path,
      ).rejects.toThrow(CANT_CHANGE_HERE);
    expect(asked()).toEqual(before);
    expect(state()?.staged ?? []).toEqual([]);
    viewer.dispose();
  });

  it("a choice outside the subtrees is offered, and the value chosen is the one written", async () => {
    const { fake, stamp, viewer } = await walking();
    const found = await viewer.apply({ type: "searchGatewaySettings", query: "mode", stamp });
    const row = found.rows.find((each) => each.path === "browser.mode")!;
    expect(row).toMatchObject({ kind: "choice", offered: true, value: "a" });
    await expect(viewer.apply(pressOf(row, "b", found.stamp))).resolves.toBe("applied");
    const patches = fake.gateway.calls("config.patch");
    expect(JSON.parse((patches.at(-1) as { raw: string }).raw)).toEqual({
      browser: { mode: "b" },
    });
    expect((fake.config.browser as Config).mode).toBe("b");
    viewer.dispose();
  });

  it("the bridge's command takes a boolean for a switch and a listed value for a choice, and nothing else", async () => {
    const { fake, stamp, viewer } = await walking();
    const asked = () =>
      ["config.get", "config.schema", "config.schema.lookup", "config.patch"].map(
        (method) => fake.gateway.calls(method).length,
      );
    // A value that is neither true, false, a text nor a number: refused before anything is read.
    const before = asked();
    await expect(
      viewer.apply({
        type: "changeGatewaySetting",
        path: "browser.mode",
        value: ["a"],
        shown: { value: "a", set: true },
        stamp,
      }),
    ).rejects.toThrow(CANT_CHANGE_HERE);
    expect(asked()).toEqual(before);
    // A text for a switch, and a value the choice doesn't list: refused before a lookup or a write.
    for (const [path, value, shown] of [
      ["browser.profile", "on", false],
      ["browser.mode", "c", "a"],
    ] as const)
      await expect(
        viewer.apply({
          type: "changeGatewaySetting",
          path,
          value,
          shown: { value: shown, set: true },
          stamp,
        }),
        path,
      ).rejects.toThrow(CANT_CHANGE_HERE);
    expect(fake.gateway.calls("config.schema.lookup")).toHaveLength(before[2]!);
    expect(fake.gateway.calls("config.patch")).toHaveLength(before[3]!);
    viewer.dispose();
  });

  it("a number outside the subtrees is offered, and the number typed is the one written", async () => {
    const { fake, stamp, viewer } = await walking();
    const found = await viewer.apply({ type: "searchGatewaySettings", query: "tabs", stamp });
    const row = found.rows.find((each) => each.path === "browser.tabs")!;
    expect(row).toMatchObject({ kind: "number", offered: true, value: 4 });
    await expect(viewer.apply(pressOf(row, 7, found.stamp))).resolves.toBe("applied");
    const patches = fake.gateway.calls("config.patch");
    expect(JSON.parse((patches.at(-1) as { raw: string }).raw)).toEqual({ browser: { tabs: 7 } });
    expect((fake.config.browser as Config).tabs).toBe(7);
    viewer.dispose();
  });

  it("a number the setting doesn't take is refused by the bridge's command before anything is staged: not finite, a fraction, each bound, unsafe, a text or a boolean", async () => {
    const { fake, state, stamp, viewer } = await walking();
    const written = () => fake.gateway.calls("config.patch").length;
    const before = written();
    for (const [path, value] of [
      ["browser.tabs", Number.NaN],
      ["browser.tabs", 2.5],
      ["browser.tabs", 0],
      ["browser.tabs", 11],
      ["browser.limit", 2 ** 60],
      ["browser.tabs", "7"],
      ["browser.tabs", true],
    ] as const)
      await expect(
        viewer.apply({
          type: "changeGatewaySetting",
          path,
          value,
          shown: path === "browser.tabs" ? { value: 4, set: true } : { value: null, set: false },
          stamp,
        }),
        `${path} ${String(value)}`,
      ).rejects.toThrow(CANT_CHANGE_HERE);
    expect(written()).toBe(before);
    expect(state()?.staged ?? []).toEqual([]);
    // Bounds narrower in the fresh lookup than in the list: the gateway's own decide.
    const node = NODES["browser.tabs"]!;
    const listed = node.schema;
    node.schema = { type: "integer", minimum: 1, maximum: 5 };
    try {
      await expect(
        viewer.apply({
          type: "changeGatewaySetting",
          path: "browser.tabs",
          value: 8,
          shown: { value: 4, set: true },
          stamp,
        }),
      ).rejects.toThrow(CANT_CHANGE_HERE);
    } finally {
      node.schema = listed;
    }
    expect(written()).toBe(before);
    viewer.dispose();
  });

  it("a value the fresh lookup no longer lists is refused, and nothing is written", async () => {
    const { fake, stamp, viewer } = await walking();
    const node = NODES["browser.mode"]!;
    const listed = node.schema;
    // The schema read for the list still names "b"; the gateway's own lookup now doesn't.
    node.schema = { enum: ["a", "c"] };
    try {
      await expect(
        viewer.apply({
          type: "changeGatewaySetting",
          path: "browser.mode",
          value: "b",
          shown: { value: "a", set: true },
          stamp,
        }),
      ).rejects.toThrow(CANT_CHANGE_HERE);
      expect(fake.gateway.calls("config.patch")).toHaveLength(0);
    } finally {
      node.schema = listed;
    }
    viewer.dispose();
  });

  it("a choice whose value is none of its options shows Set, and choosing one replaces it", async () => {
    const { fake, stamp, viewer } = await walking();
    (fake.config.browser as Config).mode = "made-up-other-0000";
    const found = await viewer.apply({ type: "searchGatewaySettings", query: "mode", stamp });
    const row = found.rows.find((each) => each.path === "browser.mode")!;
    expect(row).toMatchObject({ set: true, offered: true });
    expect("value" in row).toBe(false);
    await expect(viewer.apply(pressOf(row, "a", found.stamp))).resolves.toBe("applied");
    expect((fake.config.browser as Config).mode).toBe("a");
    viewer.dispose();
  });

  it("A. no text of the configuration is in the bridge's answer, and the foot keeps only a switch's or a listed choice's value", async () => {
    const { client, fake, shownStamp, stamp, state, viewer } = await walking();
    const found = await viewer.apply({ type: "searchGatewaySettings", query: "browser", stamp });
    expect(JSON.stringify(found)).not.toMatch(/made-up-(prompt|host|value)/);
    for (const path of ["browser.note", "browser.hosts", "browser.env"])
      expect(
        found.rows.find((each) => each.path === path),
        path,
      ).toEqual(expect.not.objectContaining({ value: expect.anything() }));
    expect(found.rows.find((each) => each.path === "browser.mode")?.value).toBe("a");
    // A waiting switch another device set to a text with a credential: the foot keeps a marker.
    (fake.config.gateway as Config).tls = { enabled: false };
    await client.changeGatewaySetting(
      "gateway.tls.enabled",
      true,
      { value: false, set: true },
      shownStamp(),
    );
    otherDeviceWrites(fake, (config) => {
      ((config.gateway as Config).tls as Config).enabled =
        "https://made-up-user:made-up-pass@relay/";
    });
    await expect(client.saveGatewaySettings(shownStamp())).rejects.toThrow(SINCE_CHANGED);
    expect(state()?.staged[0]?.since).toEqual(OTHER_VALUE);
    // A switch written at once that another device changes as it lands: the line keeps a marker.
    const patch = fake.gateway.handlers["config.patch"]!;
    fake.gateway.handlers["config.patch"] = (params) => {
      const answer = patch(params);
      otherDeviceWrites(fake, (config) => {
        (config.browser as Config).profile = "made-up-other-0000";
      });
      return answer;
    };
    await client.changeGatewaySetting(
      "browser.profile",
      true,
      { value: false, set: true },
      shownStamp(),
    );
    await until(() => state()?.save?.status === "changedSince");
    expect(state()?.save?.current).toEqual([
      { path: "browser.profile", label: "profile", ...OTHER_VALUE },
    ]);
    expect(JSON.stringify(client.state)).not.toMatch(/made-up-(pass|other)/);
    viewer.dispose();
  }, 15_000);

  it("E. a row read on one connection, pressed after a reconnect to a gateway with the same value, sends nothing", async () => {
    const { client, fake, shownStamp, stamp, viewer } = await walking();
    const found = await viewer.apply({ type: "searchGatewaySettings", query: "profile", stamp });
    const row = found.rows.find((each) => each.path === "browser.profile")!;
    expect(found.stamp).toEqual(stamp);
    fake.gateway.dropAll();
    await until(
      () =>
        client.state.connection.status === "connected" &&
        client.state.connection.hello !== stamp.hello,
    );
    // The same gateway, holding the same value.
    expect(client.state.connection.gatewayId).toBe(stamp.gatewayId);
    const patches = fake.gateway.calls("config.patch").length;
    await expect(viewer.apply(pressOf(row, true, found.stamp))).rejects.toThrow();
    expect(fake.gateway.calls("config.patch")).toHaveLength(patches);
    // The same press stamped with the connection on screen now would be written: the row's own
    // stamp is what stops it.
    await expect(viewer.apply(pressOf(row, true, shownStamp()))).resolves.toBe("applied");
    expect(fake.gateway.calls("config.patch")).toHaveLength(patches + 1);
    viewer.dispose();
  }, 15_000);
});

describe("#794: an answer from an earlier gateway", () => {
  it("4. never removes a waiting change of this one", async () => {
    let lose: ((error: Error) => void) | null = null;
    const { engine, state } = engineWith({
      request: answers(
        () =>
          new Promise((_, reject) => {
            lose = reject;
          }),
      ),
    });
    await engine.change("gateway.port", 18800, { value: 18790, set: true });
    const saving = engine.save().catch(() => undefined);
    await until(() => lose !== null);
    // Another gateway is here, and the same change waits on it.
    engine.reset();
    await engine.change("gateway.port", 18800, { value: 18790, set: true });
    // The first gateway's answer is lost only now.
    lose!(new Error("The connection closed."));
    await saving;
    expect(state().staged.map((each) => [each.path, each.value])).toEqual([
      ["gateway.port", 18800],
    ]);
  });
});

describe("#794: the words for running work while OpenClaw restarts, by version", () => {
  it("names what each version does, and neutral words for one Clawtrate doesn't know", () => {
    expect(restartSentence("2026.10.6")).toBe(
      "Saving restarts OpenClaw once its bots finish what they're doing, which can take up to 5 minutes.",
    );
    for (const version of ["2026.11.10", "2026.11.12"])
      expect(restartSentence(version)).toBe(
        "Saving restarts OpenClaw. Conversations pick up where they left off; tasks a bot started stop and may need starting again.",
      );
    for (const version of [null, "test", "2026.9.1"])
      expect(restartSentence(version)).toBe(
        "Saving restarts OpenClaw. Work running now may be interrupted.",
      );
    expect(restartingSentence("2026.10.6")).toBe(
      "It restarts once its bots finish what they're doing, which can take up to 5 minutes.",
    );
    expect(restartingSentence("2026.11.12")).toBe(
      "Conversations pick up where they left off; tasks a bot started stop and may need starting again.",
    );
    expect(restartingSentence(null)).toBe("Work running now may be interrupted.");
    expect(restartWaitMs("2026.10.6")).toBe(360_000);
    expect(restartWaitMs("2026.11.12")).toBe(60_000);
  });
});

describe("#794: a settings patch", () => {
  it("writes an object key by key with null for a key it no longer has, and a list whole", () => {
    expect(
      patchFor("hooks.mapping", { value: { a: 1, b: [1] }, set: true }, { b: [2], c: "x" }),
    ).toEqual({
      patch: { hooks: { mapping: { a: null, b: [2], c: "x" } } },
      replacePaths: ["hooks.mapping.b"],
    });
    expect(patchFor("gateway.port", { value: null, set: false }, 1)).toEqual({
      patch: { gateway: { port: 1 } },
      replacePaths: [],
    });
  });

  it("the bridge takes a setting's key, a JSON value, what was shown and the connection, and refuses the secret marker", () => {
    const stamp = { gatewayId: "gateway-a", target: 1, hello: 2 };
    const shown = { value: 18790, set: true };
    expect(
      parseBridgeCommand({
        type: "changeGatewaySetting",
        path: "gateway.port",
        value: 18800,
        shown,
        stamp,
      }),
    ).toEqual({ type: "changeGatewaySetting", path: "gateway.port", value: 18800, shown, stamp });
    for (const bad of [
      { path: "gateway..port", value: 1, shown },
      { path: "__proto__.x", value: 1, shown },
      { path: "gateway.port", value: REDACTED_SECRET, shown },
      { path: "gateway.port", value: { token: REDACTED_SECRET }, shown },
      { path: "gateway.port", value: "x".repeat(2_001), shown },
      { path: "gateway.port", value: 1 },
      { path: "gateway.port", value: 1, shown: { value: REDACTED_SECRET, set: true } },
    ])
      expect(() => parseBridgeCommand({ type: "changeGatewaySetting", ...bad, stamp })).toThrow();
    expect(parseBridgeCommand({ type: "saveGatewaySettings", stamp })).toEqual({
      type: "saveGatewaySettings",
      stamp,
    });
    expect(() =>
      parseBridgeCommand({
        type: "saveGatewaySettings",
        stamp: { ...stamp, hello: "now" },
      }),
    ).toThrow();
    expect(() =>
      parseBridgeCommand({
        type: "settleGatewaySetting",
        path: "gateway.port",
        keep: "both",
        since: shown,
        value: 1,
        stamp,
      }),
    ).toThrow();
    expect(() =>
      parseBridgeCommand({ type: "settleGatewaySetting", path: "gateway.port", keep: "mine" }),
    ).toThrow();
    // A settle names the connection too.
    expect(() =>
      parseBridgeCommand({
        type: "settleGatewaySetting",
        path: "gateway.port",
        keep: "mine",
        since: shown,
        value: 1,
      }),
    ).toThrow();
  });
});

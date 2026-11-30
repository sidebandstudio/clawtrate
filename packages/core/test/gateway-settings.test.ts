// OpenClaw's own settings (docs/design/gateway-settings.md sections 5 and 7): a change that
// restarts OpenClaw waits in the section's foot with its baseline; several go in one write with
// a fresh read's hash; a staged setting another device changed since writes nothing until the
// person settles it; the read-back comes through the restart. The frames are the ones OpenClaw
// 2026.10.6 and 2026.11.12 sent on development gateways: `config.schema.lookup`'s `reloadKind`,
// `config.patch`'s restart sentinel, and an invalid value's `details.issues`.

import { describe, expect, it } from "vitest";
import { GatewayError, until } from "./fake-gateway.ts";
import { AccountsGateway, accountsClient } from "./accounts-fake.ts";
import { gatewayStamp } from "../src/types.ts";
import { parseBridgeCommand } from "../src/bridge.ts";
import { enforceState } from "../src/state-bounds.ts";
import {
  patchFor,
  restartSentence,
  restartingSentence,
  restartWaitMs,
  SINCE_CHANGED,
  REDACTED_SECRET,
} from "../src/gateway-settings.ts";

type Config = Record<string, unknown>;

/** Both versions answered these kinds for these paths. */
const KINDS: Record<string, string | null> = {
  "gateway.controlUi.basePath": "restart",
  "gateway.port": "restart",
  "gateway.bind": "restart",
  "messages.ackReaction": "hot",
  "session.idleMinutes": "hot",
  // A path no reload rule matches comes back without a kind.
  "plugins.unknownThing": null,
};

/** A gateway whose writes restart as the real ones do: the answer, then the connection drops. */
function settingsGateway(options: { restartDrops?: boolean } = {}) {
  const fake = new AccountsGateway();
  fake.config.gateway = { port: 18790, bind: "loopback", controlUi: { basePath: "/" } };
  fake.config.messages = { ackReaction: "👀" };
  fake.gateway.handlers["config.schema.lookup"] = (params) => {
    const path = (params as { path: string }).path;
    if (!Object.hasOwn(KINDS, path))
      throw new GatewayError({ code: "INVALID_REQUEST", message: "config schema path not found" });
    const kind = KINDS[path];
    return {
      path,
      hint: { label: path === "gateway.port" ? "Gateway Port" : undefined },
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
  const stamp = gatewayStamp(run.client.state.connection);
  const state = () => run.client.state.gatewaySettings;
  return { ...run, stamp, state };
}

const gatewayOf = (fake: AccountsGateway) => fake.config.gateway as Config & { controlUi: Config };

/** Another device writes the config, as an admin client of its own. */
function otherDeviceWrites(fake: AccountsGateway, change: (config: Config) => void) {
  change(fake.config as Config);
  fake.revision += 1;
}

describe("#794: OpenClaw's settings: changes that restart wait for one Save and restart", () => {
  it("a restart change waits in the foot with its baseline; a hot change applies at once", async () => {
    const { client, fake, stamp, state } = await settings();
    await expect(
      client.changeGatewaySetting("gateway.controlUi.basePath", "/c794", stamp),
    ).resolves.toBe("staged");
    expect(fake.gateway.calls("config.patch")).toHaveLength(0);
    expect(state()?.staged).toEqual([
      {
        path: "gateway.controlUi.basePath",
        label: "basePath",
        value: "/c794",
        baseline: { value: "/", set: true },
      },
    ]);
    await expect(client.changeGatewaySetting("messages.ackReaction", "✅", stamp)).resolves.toBe(
      "applied",
    );
    expect(fake.gateway.calls("config.patch")).toHaveLength(1);
    expect((fake.config.messages as Config).ackReaction).toBe("✅");
    expect(state()?.save).toMatchObject({ status: "saved", restart: false });
    // The hot change didn't flush the waiting one.
    expect(state()?.staged.map((each) => each.path)).toEqual(["gateway.controlUi.basePath"]);
    expect(gatewayOf(fake).controlUi.basePath).toBe("/");
  });

  it("a setting whose reload kind can't be read waits too, and so does every change with reload off", async () => {
    const { client, fake, stamp, state } = await settings();
    await expect(client.changeGatewaySetting("plugins.unknownThing", true, stamp)).resolves.toBe(
      "staged",
    );
    otherDeviceWrites(fake, (config) => {
      (config.gateway as Config).reload = { mode: "off" };
    });
    await expect(client.changeGatewaySetting("messages.ackReaction", "✅", stamp)).resolves.toBe(
      "staged",
    );
    expect(fake.gateway.calls("config.patch")).toHaveLength(0);
    expect(state()?.staged.map((each) => each.path)).toEqual([
      "plugins.unknownThing",
      "messages.ackReaction",
    ]);
  });

  it("an edit back to its baseline leaves the foot; a second edit keeps the first baseline", async () => {
    const { client, stamp, state } = await settings();
    await client.changeGatewaySetting("gateway.port", 18800, stamp);
    await client.changeGatewaySetting("gateway.port", 18801, stamp);
    expect(state()?.staged).toMatchObject([
      { path: "gateway.port", label: "Gateway Port", value: 18801, baseline: { value: 18790 } },
    ]);
    await expect(client.changeGatewaySetting("gateway.port", 18790, stamp)).resolves.toBe(
      "unstaged",
    );
    expect(state()?.staged).toEqual([]);
  });

  it("a second edit after another device's change keeps the first baseline, so Save still sees it", async () => {
    const { client, fake, stamp, state } = await settings();
    await client.changeGatewaySetting("gateway.port", 18800, stamp);
    otherDeviceWrites(fake, (config) => {
      (config.gateway as Config).port = 18810;
    });
    await client.changeGatewaySetting("gateway.port", 18801, stamp);
    expect(state()?.staged[0]?.baseline).toEqual({ value: 18790, set: true });
    await expect(client.saveGatewaySettings(stamp)).rejects.toThrow(SINCE_CHANGED);
    expect(fake.gateway.calls("config.patch")).toHaveLength(0);
  });

  it("two restart changes go in one write with a fresh hash, and read back applied after the restart", async () => {
    const { client, fake, stamp, state } = await settings();
    await client.changeGatewaySetting("gateway.controlUi.basePath", "/c794", stamp);
    await client.changeGatewaySetting("gateway.port", 18800, stamp);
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
      written: [
        { path: "gateway.controlUi.basePath", value: "/c794" },
        { path: "gateway.port", value: 18800 },
      ],
    });
    expect(gatewayOf(fake)).toMatchObject({ port: 18800, controlUi: { basePath: "/c794" } });
  }, 15_000);

  it("a staged edit whose setting another device changed is refused until settled", async () => {
    const { client, fake, stamp, state } = await settings();
    await client.changeGatewaySetting("gateway.port", 18800, stamp);
    otherDeviceWrites(fake, (config) => {
      (config.gateway as Config).port = 18810;
    });
    await expect(client.saveGatewaySettings(stamp)).rejects.toThrow(SINCE_CHANGED);
    expect(fake.gateway.calls("config.patch")).toHaveLength(0);
    expect(state()?.staged[0]?.since).toEqual({ value: 18810, set: true });
    // Pressed again before settling: still nothing written.
    await expect(client.saveGatewaySettings(stamp)).rejects.toThrow(SINCE_CHANGED);
    expect(fake.gateway.calls("config.patch")).toHaveLength(0);
    client.settleGatewaySetting("gateway.port", "mine");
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

  it("an edit made while Save reads the config keeps waiting after the save", async () => {
    const fake = settingsGateway({ restartDrops: false });
    const { client, stamp, state } = await settings({ fake });
    await client.changeGatewaySetting("gateway.port", 18800, stamp);
    const get = fake.gateway.handlers["config.get"]!;
    let hold: (() => void) | null = null;
    fake.gateway.handlers["config.get"] = (params) =>
      hold === null && fake.gateway.calls("config.patch").length === 0
        ? new Promise((resume) => {
            hold = () => resume(get(params));
          })
        : get(params);
    const saving = client.saveGatewaySettings(stamp);
    await until(() => hold !== null);
    fake.gateway.handlers["config.get"] = get;
    await client.changeGatewaySetting("gateway.bind", "lan", stamp);
    (hold as unknown as () => void)();
    await saving;
    expect(JSON.parse((fake.gateway.calls("config.patch")[0] as { raw: string }).raw)).toEqual({
      gateway: { port: 18800 },
    });
    expect(state()?.staged.map((each) => [each.path, each.value])).toEqual([
      ["gateway.bind", "lan"],
    ]);
  }, 15_000);

  it("keeping the other device's value drops the edit and writes nothing", async () => {
    const { client, fake, stamp, state } = await settings();
    await client.changeGatewaySetting("gateway.port", 18800, stamp);
    await client.changeGatewaySetting("gateway.bind", "lan", stamp);
    otherDeviceWrites(fake, (config) => {
      (config.gateway as Config).port = 18810;
    });
    await expect(client.saveGatewaySettings(stamp)).rejects.toThrow(SINCE_CHANGED);
    // Only the setting that moved is marked.
    expect(state()?.staged.map((each) => [each.path, each.since?.value ?? null])).toEqual([
      ["gateway.port", 18810],
      ["gateway.bind", null],
    ]);
    client.settleGatewaySetting("gateway.port", "theirs");
    expect(state()?.staged.map((each) => each.path)).toEqual(["gateway.bind"]);
    expect(fake.gateway.calls("config.patch")).toHaveLength(0);
    expect(gatewayOf(fake).port).toBe(18810);
  });

  it("Discard sets every waiting edit aside and writes nothing", async () => {
    const { client, fake, stamp, state } = await settings();
    await client.changeGatewaySetting("gateway.port", 18800, stamp);
    client.discardGatewaySettings();
    expect(state()?.staged).toEqual([]);
    expect(fake.gateway.calls("config.patch")).toHaveLength(0);
  });

  it("OpenClaw's refusal is kept under the setting its path names, and the edit keeps waiting", async () => {
    const fake = settingsGateway();
    const { client, stamp, state } = await settings({ fake });
    await client.changeGatewaySetting("gateway.bind", "everywhere", stamp);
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
    await expect(client.saveGatewaySettings(stamp)).rejects.toThrow();
    expect(state()?.staged[0]).toMatchObject({
      path: "gateway.bind",
      issue: 'Invalid input (allowed: "auto", "lan", "loopback", "custom", "tailnet")',
    });
    expect(state()?.save).toMatchObject({
      status: "failed",
      error: "OpenClaw refused this change. Nothing was changed.",
    });
    expect(gatewayOf(fake).bind).toBe("loopback");
  });

  it("a write whose answer was lost is read back and never sent again", async () => {
    const fake = settingsGateway({ restartDrops: false });
    const { client, stamp, state } = await settings({ fake });
    await client.changeGatewaySetting("gateway.port", 18800, stamp);
    const patch = fake.gateway.handlers["config.patch"]!;
    fake.gateway.handlers["config.patch"] = (params) => {
      patch(params);
      fake.gateway.dropAll();
      return { ok: true };
    };
    await client.saveGatewaySettings(stamp);
    expect(fake.gateway.calls("config.patch")).toHaveLength(1);
    expect(state()?.save?.status).toBe("saved");
    expect(state()?.staged).toEqual([]);
  }, 15_000);

  it("applied, but another device's value since: said, with no claim the change holds", async () => {
    const fake = settingsGateway({ restartDrops: false });
    const { client, stamp, state } = await settings({ fake });
    await client.changeGatewaySetting("gateway.port", 18800, stamp);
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
    const { client, stamp, state } = await settings({ fake, restartMs: 300 });
    await client.changeGatewaySetting("gateway.port", 18800, stamp);
    applied = false;
    await client.saveGatewaySettings(stamp);
    expect(state()?.save?.status).toBe("notApplied");
    applied = true;

    await client.changeGatewaySetting("gateway.port", 18801, stamp);
    fake.gateway.refuseConnections = true;
    const patch = fake.gateway.handlers["config.patch"]!;
    fake.gateway.handlers["config.patch"] = (params) => {
      // The gateway takes it and goes away before answering.
      const answer = patch(params);
      fake.gateway.dropAll();
      return answer;
    };
    await client.saveGatewaySettings(stamp);
    expect(state()?.save?.status).toBe("unreachable");
  }, 15_000);

  it("a setting that holds a secret is refused before anything is read back or written", async () => {
    const fake = settingsGateway();
    (fake.config.gateway as Config).auth = { token: REDACTED_SECRET };
    KINDS["gateway.auth.token"] = "restart";
    const { client, stamp } = await settings({ fake });
    await expect(client.changeGatewaySetting("gateway.auth.token", "new", stamp)).rejects.toThrow(
      "A setting that holds a secret can't be changed here.",
    );
    await expect(
      client.changeGatewaySetting("gateway.port", REDACTED_SECRET, stamp),
    ).rejects.toThrow();
    expect(fake.gateway.calls("config.patch")).toHaveLength(0);
    delete KINDS["gateway.auth.token"];
  });

  it("nothing is staged or written without admin access", async () => {
    const { client, fake, stamp } = await settings({
      scopes: ["operator.read", "operator.write"],
    });
    const reads = fake.gateway.calls("config.get").length;
    await expect(client.changeGatewaySetting("gateway.port", 18800, stamp)).rejects.toThrow(
      "Changing OpenClaw's settings needs admin access.",
    );
    expect(fake.gateway.calls("config.get")).toHaveLength(reads);
    expect(fake.gateway.calls("config.patch")).toHaveLength(0);
  });

  it("the staged edits are kept within their bounds", async () => {
    const { client, stamp } = await settings();
    await client.changeGatewaySetting("gateway.port", 18800, stamp);
    const state = client.state;
    expect(enforceState(state).gatewaySettings).toEqual(state.gatewaySettings);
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

  it("the bridge takes a setting's key and a JSON value, and refuses the secret marker", () => {
    const stamp = { gatewayId: "gateway-a", target: 1 };
    expect(
      parseBridgeCommand({
        type: "changeGatewaySetting",
        path: "gateway.port",
        value: 18800,
        stamp,
      }),
    ).toEqual({ type: "changeGatewaySetting", path: "gateway.port", value: 18800, stamp });
    for (const bad of [
      { path: "gateway..port", value: 1 },
      { path: "__proto__.x", value: 1 },
      { path: "gateway.port", value: REDACTED_SECRET },
      { path: "gateway.port", value: { token: REDACTED_SECRET } },
      { path: "gateway.port", value: "x".repeat(2_001) },
    ])
      expect(() => parseBridgeCommand({ type: "changeGatewaySetting", ...bad, stamp })).toThrow();
    expect(() =>
      parseBridgeCommand({ type: "settleGatewaySetting", path: "gateway.port", keep: "both" }),
    ).toThrow();
  });
});

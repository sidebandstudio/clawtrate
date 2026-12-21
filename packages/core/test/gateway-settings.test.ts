// OpenClaw's own settings (docs/design/gateway-settings.md sections 2, 5 and 7): a change that
// restarts OpenClaw waits in the section's foot with the value its control was drawn from; several
// go in one write with a fresh read's hash; a staged setting another device changed writes nothing
// until the person settles the conflict they saw; one Save at a time, on the connection the screen
// showed; the foot says applied only once a read shows this write's own revision running. The
// frames are the ones OpenClaw 2026.10.6 and 2026.11.12 send: `config.schema.lookup`'s
// `reloadKind` and children, `config.patch`'s `hash` and restart sentinel, and an invalid value's
// `details.issues`. Every credential here is made up.

import { GatewayProtocolRequestError } from "@openclaw/gateway-client/browser";
import { describe, expect, it } from "vitest";
import { until } from "./fake-gateway.ts";
import { parseBridgeCommand } from "../src/bridge.ts";
import {
  GatewaySettingsEngine,
  initialGatewaySettings,
  REFUSED,
  WAITING_CHANGED,
  patchFor,
  REDACTED_SECRET,
  restartingSentence,
  restartSentence,
  restartWaitMs,
  type GatewaySettingsState,
} from "../src/gateway-settings.ts";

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

// Refresh in the Model menu (#565, F-588): one press asks the gateway to look
// for a provider's models again, compares the menu's rows before and after, and
// says what the gateway reported for the provider. The answer is given only on
// the gateway and connection it was asked on, a second press shares the first,
// and the config's model list for bots is read with the accounts.

import { describe, expect, it } from "vitest";
import { parseBridgeCommand } from "../src/bridge.ts";
import { effectiveAllowlist, MAX_KEY_PROVIDERS, readModelAllowlist } from "../src/accounts.ts";

type Json = Record<string, unknown>;

describe("F-588: Refresh in the Model menu", () => {
  it("F-588: the bridge takes a provider and the screen's stamp, and refuses anything else", () => {
    const stamp = { gatewayId: "gateway-a", target: 4 };
    expect(parseBridgeCommand({ type: "refreshModels", provider: "acme", stamp })).toEqual({
      type: "refreshModels",
      provider: "acme",
      stamp,
    });
    expect(() => parseBridgeCommand({ type: "refreshModels", provider: "acme" })).toThrow();
    expect(() => parseBridgeCommand({ type: "refreshModels", provider: "", stamp })).toThrow();
  });
});

describe("F-588: the gateway config's model list for bots", () => {
  /** A config with the default policy, the old list, the bot's own policy and the marker given. */
  const config = (parts: {
    policy?: Json;
    legacy?: Json;
    own?: Json;
    migrated?: boolean;
  }): Json => ({
    config: {
      agents: {
        defaults: {
          ...(parts.policy ? { modelPolicy: parts.policy } : {}),
          ...(parts.legacy ? { models: parts.legacy } : {}),
        },
        entries: { main: parts.own ? { modelPolicy: parts.own } : {} },
      },
      ...(parts.migrated ? { meta: { migrations: { modelPolicyAllowlist: true } } } : {}),
    },
  });
  const legacy = { "acme/dev-1": {}, "globex/dev-1": {} };
  const none = { whole: [], wildcards: false, prefixWildcards: false };

  it("F-588: the old agents.defaults.models limits only while the config is unmigrated and has no default policy", () => {
    expect(readModelAllowlist(config({ legacy }))).toEqual(none);
    expect(readModelAllowlist(config({ legacy, migrated: true }))).toBeNull();
    expect(readModelAllowlist(config({ legacy, policy: {} }))).toBeNull();
  });

  it("F-588: agents.defaults.modelPolicy.allow limits, migrated or not; empty or absent limits nothing", () => {
    for (const migrated of [true, false]) {
      expect(
        readModelAllowlist(
          config({ policy: { allow: ["acme/dev-1", "globex/*"] }, legacy, migrated }),
        ),
      ).toEqual({ whole: ["globex"], wildcards: true, prefixWildcards: true });
      expect(readModelAllowlist(config({ policy: { allow: [] }, legacy, migrated }))).toBeNull();
    }
    expect(readModelAllowlist(config({ migrated: true }))).toBeNull();
    expect(readModelAllowlist(config({}))).toBeNull();
  });

  it("F-588: a bot's own modelPolicy.allow replaces the default's for that bot, an empty one included", () => {
    const policy = { allow: ["acme/dev-1"] };
    expect(
      effectiveAllowlist(config({ policy, own: { allow: ["acme/*"] }, migrated: true }), "main"),
    ).toEqual({ whole: ["acme"], wildcards: true, prefixWildcards: true });
    expect(
      effectiveAllowlist(config({ policy, own: { allow: [] }, migrated: true }), "main"),
    ).toBeNull();
    // A policy of its own without `allow` keeps the default's.
    expect(effectiveAllowlist(config({ policy, own: {}, migrated: true }), "main")).toEqual(none);
    // Another bot's policy is not this bot's; a bot with no entry has the default's.
    expect(
      effectiveAllowlist(config({ own: { allow: ["acme/dev-1"] }, migrated: true }), "pip"),
    ).toBeNull();
    expect(effectiveAllowlist(config({ policy, migrated: true }), null)).toEqual(none);
  });

  it("F-588: the menu says a list only when no bot has one of its own, so the default's is every bot's", () => {
    const policy = { allow: ["acme/dev-1"] };
    // The default list alone is the list for every bot, and for a new one.
    expect(readModelAllowlist(config({ policy, migrated: true }))).toEqual(none);
    // The default bot's own list, an empty one beside the default's, another bot's own list.
    expect(
      readModelAllowlist(config({ policy, own: { allow: ["acme/dev-1"] }, migrated: true })),
    ).toBeNull();
    expect(readModelAllowlist(config({ policy, own: { allow: [] }, migrated: true }))).toBeNull();
    const otto = config({ policy, migrated: true }) as { config: { agents: { entries: Json } } };
    otto.config.agents.entries.otto = { modelPolicy: { allow: ["globex/dev-1"] } };
    expect(readModelAllowlist(otto)).toBeNull();
    // A policy of its own without `allow` is no list of its own.
    expect(readModelAllowlist(config({ policy, own: {}, migrated: true }))).toEqual(none);
  });

  it("F-588: only <provider>/* leaves a provider whole: * and */* are not wildcards, and a longer one limits within it", () => {
    expect(
      readModelAllowlist(
        config({ policy: { allow: ["*", "*/*", "openrouter/anthropic/*", "acme/*"] } }),
      ),
    ).toEqual({ whole: ["acme"], wildcards: true, prefixWildcards: true });
    // Both versions trim each segment, so a space before the `*` still allows the provider whole.
    expect(
      readModelAllowlist(config({ policy: { allow: ["openai/ *", "Acme /*", "globex / *"] } })),
    ).toEqual({
      whole: ["openai", "acme", "globex"],
      wildcards: true,
      prefixWildcards: true,
    });
  });

  it("F-588: a list whose whole-provider entries aren't all kept says nothing", () => {
    const others = Array.from({ length: MAX_KEY_PROVIDERS }, (_, i) => `p${i}/*`);
    // OpenAI's whole entry past the providers kept: OpenAI would read as limited, which the
    // gateway never said.
    expect(readModelAllowlist(config({ policy: { allow: [...others, "openai/*"] } }))).toBeNull();
    expect(
      readModelAllowlist(config({ policy: { allow: [`${"x".repeat(300)}/*`, "acme/dev-1"] } })),
    ).toBeNull();
    // All kept: the list.
    expect(readModelAllowlist(config({ policy: { allow: others.slice(1) } }))?.whole).toHaveLength(
      MAX_KEY_PROVIDERS - 1,
    );
  });

  it("F-588: wildcards are read as each version reads them: 2026.11.10 also reads a prefix", () => {
    const read = (allow: string[]) => {
      const list = readModelAllowlist(config({ policy: { allow }, migrated: true }));
      return [list?.wildcards, list?.prefixWildcards];
    };
    expect(read(["acme/dev-1", "globex/dev-1"])).toEqual([false, false]);
    expect(read(["acme/dev-1", "globex/*"])).toEqual([true, true]);
    expect(read(["openrouter/anthropic/*"])).toEqual([true, true]);
    // A prefix: an exact name to 2026.10.6, a wildcard to 2026.11.10, which doesn't allow the
    // provider whole.
    expect(read(["openai/gpt-*"])).toEqual([false, true]);
    expect(read(["acme/dev-1", "acme/ dev-*"])).toEqual([false, true]);
    expect(readModelAllowlist(config({ policy: { allow: ["openai/gpt-*"] } }))?.whole).toEqual([]);
    // Not wildcards to either: no provider before it, a `*` inside a segment, or white space in
    // the prefix.
    expect(read(["acme/dev-1", "*", "*/*", "/*", "acme/*/x", "acme/dev *"])).toEqual([
      false,
      false,
    ]);
  });
});

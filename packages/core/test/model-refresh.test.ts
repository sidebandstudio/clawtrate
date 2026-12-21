// Refresh in the Model menu (#565, F-588): one press asks the gateway to look
// for a provider's models again, compares the menu's rows before and after, and
// says what the gateway reported for the provider. The answer is given only on
// the gateway and connection it was asked on, a second press shares the first,
// and the config's model list for bots is read with the accounts.

import { GatewayProtocolRequestTimeoutError } from "@openclaw/gateway-client/browser";
import { describe, expect, it, vi } from "vitest";
import { parseBridgeCommand } from "../src/bridge.ts";
import { effectiveAllowlist, MAX_KEY_PROVIDERS, readModelAllowlist } from "../src/accounts.ts";
import { AccountsEngine } from "../src/accounts-engine.ts";
import { initialAccountsState, type AccountsState } from "../src/accounts.ts";
import type { ReadStamp } from "../src/types.ts";
import { AccountsGateway } from "./accounts-fake.ts";
import { deferred, GatewayError, until } from "./fake-gateway.ts";

type Json = Record<string, unknown>;
const row = (id: string, provider = "acme"): Json => ({
  id,
  provider,
  thinkingLevels: [],
  available: true,
});
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 20));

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

describe("F-588: Refresh, the engine alone", () => {
  /**
   * The engine on the fake gateway with a connection the test moves: its stamp, and whether a
   * refresh's `models.list` answer is held until the test lets it through. `clock` stands in for
   * the monotonic clock a refresh's deadline is measured on.
   */
  function engineOn(fake: AccountsGateway, refreshMs?: number, clock?: () => number) {
    let state: AccountsState = initialAccountsState;
    // Requests here go straight to the handlers, so the refresh's is noted as it is asked.
    const list = fake.gateway.handlers["models.list"]!;
    fake.gateway.handlers["models.list"] = (params) => {
      if ((params as Json).refresh === true) refreshAsked = true;
      return list(params);
    };
    let stamp: ReadStamp = { gatewayId: "gateway-a", target: 1, connectedAt: 1 };
    // Each request asked, with the time limit it was given.
    const sent: Array<{ method: string; timeoutMs: number | undefined }> = [];
    const engine = new AccountsEngine({
      // A request with a time limit is given up on after it, as a client's is.
      request: (method, params, options) => {
        sent.push({ method, timeoutMs: options?.timeoutMs });
        const answer = Promise.resolve().then(() => fake.gateway.handlers[method]!(params));
        const ms = options?.timeoutMs;
        if (ms === undefined) return answer;
        let timer: ReturnType<typeof setTimeout> | undefined;
        return Promise.race([
          answer,
          new Promise<never>((_, reject) => {
            timer = setTimeout(
              () =>
                reject(
                  new GatewayProtocolRequestTimeoutError({
                    method,
                    timeoutMs: ms,
                    requestSent: true,
                  }),
                ),
              ms,
            );
          }),
        ]).finally(() => clearTimeout(timer));
      },
      ...(refreshMs === undefined ? {} : { refreshMs }),
      ...(clock === undefined ? {} : { clock }),
      get: () => state,
      update: (change) => {
        state = change(state);
      },
      bots: () => [{ id: "main", name: "main", isDefault: true, avatarUrl: null }],
      connected: () => true,
      admin: () => true,
      offers: () => false,
      refreshBots: () => Promise.resolve(),
      gateway: () => Promise.resolve("gateway-a"),
      gatewayNow: () => "gateway-a",
      readStamp: () => stamp,
      target: () => stamp.target,
      createMainTask: () => Promise.resolve(),
      now: () => 0,
      randomId: () => "id",
      log: () => {},
      readAgain: (read) => read(),
      supersededAgain: (read) => read(),
    });
    return {
      engine,
      asked: () => refreshAsked,
      sent,
      state: () => state,
      setState: (next: AccountsState) => (state = next),
      move: (next: Partial<ReadStamp>) => (stamp = { ...stamp, ...next }),
    };
  }
  const press = { gatewayId: "gateway-a", target: 1 };
  let refreshAsked = false;

  it("F-588: an answer given on a connection made since the press is dropped, though the gateway is the same", async () => {
    const fake = new AccountsGateway();
    refreshAsked = false;
    const on = engineOn(fake);
    const asked = on.asked;
    await on.engine.load();
    const held = deferred<void>();
    fake.holdRefresh = held.promise;
    fake.refreshed = { acme: [row("dev-1"), row("dev-9")] };
    const outcome = on.engine.refreshModels("acme", press).then(
      () => "given",
      (error: Error) => error.message,
    );
    await until(asked);
    // Reconnected to the same gateway and target: the answer still comes, on this fake.
    on.move({ connectedAt: 2 });
    held.resolve();
    expect(await outcome).toMatch(/gateway changed/);
    expect(on.state().models.some((m) => m.id === "dev-9")).toBe(false);
  });

  it("F-588: one deadline from the press covers the whole refresh: nothing is asked once it has passed", async () => {
    const fake = new AccountsGateway();
    refreshAsked = false;
    const on = engineOn(fake, 150);
    await on.engine.load();
    const config = fake.gateway.handlers["config.get"]!;
    const late = { status: "error", error: "The gateway didn't answer in time." };
    // The refresh's config read takes longer than the whole press may.
    const held = deferred<void>();
    fake.gateway.handlers["config.get"] = (params) => held.promise.then(() => config(params));
    expect(await on.engine.refreshModels("acme", press)).toEqual(late);
    expect(on.asked()).toBe(false);
    // An account read that takes longer than the whole press: the refresh asks nothing after it.
    const loading = on.engine.load();
    expect(await on.engine.refreshModels("acme", press)).toEqual(late);
    held.resolve();
    await loading;
    await settle();
    expect(on.asked()).toBe(false);
  });

  it("F-588: a config read the deadline ended ends the refresh, though the clock reads time left", async () => {
    const fake = new AccountsGateway();
    refreshAsked = false;
    // The clock never moves, so it reads time left throughout.
    const on = engineOn(fake, 150, () => 0);
    await on.engine.load();
    // The request's timer and the clock can disagree by a millisecond or more: the read is given
    // up on as timed out while the clock still reads time before the deadline.
    fake.gateway.handlers["config.get"] = () => {
      throw new GatewayProtocolRequestTimeoutError({
        method: "config.get",
        timeoutMs: 150,
        requestSent: true,
      });
    };
    expect(await on.engine.refreshModels("acme", press)).toEqual({
      status: "error",
      error: "The gateway didn't answer in time.",
    });
    expect(on.asked()).toBe(false);
  });

  it("F-588: an answer handled after the deadline, before its own timer fires, ends the refresh and changes nothing", async () => {
    const fake = new AccountsGateway();
    refreshAsked = false;
    // The clock moves only when the gateway takes the press's whole time to answer. The request's
    // own timer, also 150 ms, never fires, as when a reply is handled just before it would.
    let clock = 1_000;
    const on = engineOn(fake, 150, () => clock);
    await on.engine.load();
    const late = { status: "error", error: "The gateway didn't answer in time." };
    fake.refreshed = { acme: [row("dev-1"), row("dev-9")] };
    let slow = true;
    let fails = false;
    const list = fake.gateway.handlers["models.list"]!;
    fake.gateway.handlers["models.list"] = (params) => {
      if ((params as Json).refresh === true && slow) {
        clock += 150;
        if (fails) throw new GatewayError({ code: "UNAVAILABLE", message: "Catalog busy." });
      }
      return list(params);
    };
    const before = on.state();
    expect(await on.engine.refreshModels("acme", press)).toEqual(late);
    expect(on.asked()).toBe(true);
    expect(on.state()).toBe(before);
    // A failure handled after the deadline is late too, not the gateway's reason.
    fails = true;
    expect(await on.engine.refreshModels("acme", press)).toEqual(late);
    expect(on.state()).toBe(before);
    // The same answer in time is given.
    slow = false;
    expect(await on.engine.refreshModels("acme", press)).toMatchObject({ status: "done" });
    expect(on.state().models.some((m) => m.id === "dev-9")).toBe(true);
  });

  // Once with the clock the test gives the engine, and once with none, so the clock a refresh
  // uses in the app, `performance.now()`, is the one under test.
  for (const given of [true, false]) {
    const which = given ? "the clock it is given" : "performance.now(), given no clock";
    it(`F-588: the wall clock corrected forward or back during a refresh doesn't move its deadline, on ${which}`, async () => {
      const fake = new AccountsGateway();
      refreshAsked = false;
      const hour = 3_600_000;
      // The refresh's clock moves only by what each request takes. Meanwhile the wall clock is
      // corrected by an hour, as a time sync or a manual change can do.
      let clock = 1_000;
      let wall = 1_000_000_000;
      let steps = { config: { ms: 40, wall: hour }, list: { ms: 30, wall: 0 } };
      const on = engineOn(fake, 150, given ? () => clock : undefined);
      await on.engine.load();
      fake.refreshed = { acme: [row("dev-1"), row("dev-9")] };
      const config = fake.gateway.handlers["config.get"]!;
      fake.gateway.handlers["config.get"] = (params) => {
        clock += steps.config.ms;
        wall += steps.config.wall;
        return config(params);
      };
      const list = fake.gateway.handlers["models.list"]!;
      fake.gateway.handlers["models.list"] = (params) => {
        if ((params as Json).refresh === true) {
          clock += steps.list.ms;
          wall += steps.list.wall;
        }
        return list(params);
      };
      const perf = (globalThis as unknown as { performance: { now(): number } }).performance;
      const realNow = perf.now;
      const now = vi.spyOn(Date, "now").mockImplementation(() => wall);
      // Other readers of `performance.now()` meanwhile, such as the test runner, read the same
      // still clock, and it is put back before the test ends, pass or fail.
      const monotonic = given ? null : vi.spyOn(perf, "now").mockImplementation(() => clock);
      try {
        // Forward an hour during the config read: 70 ms of the press's 150 have passed, so the
        // answer is in time, and the gateway's look is given the 110 ms left.
        on.sent.length = 0;
        expect(await on.engine.refreshModels("acme", press)).toMatchObject({ status: "done" });
        expect(on.sent).toEqual([
          { method: "config.get", timeoutMs: 150 },
          { method: "models.list", timeoutMs: 110 },
        ]);
        expect(on.state().models.some((m) => m.id === "dev-9")).toBe(true);
        // Back an hour while the gateway looks, which takes the press's whole time: it is late.
        steps = { config: { ms: 40, wall: 0 }, list: { ms: 110, wall: -hour } };
        fake.refreshed = { acme: [row("dev-1")] };
        on.sent.length = 0;
        const before = on.state();
        expect(await on.engine.refreshModels("acme", press)).toEqual({
          status: "error",
          error: "The gateway didn't answer in time.",
        });
        expect(on.sent).toEqual([
          { method: "config.get", timeoutMs: 150 },
          { method: "models.list", timeoutMs: 110 },
        ]);
        expect(on.state()).toBe(before);
      } finally {
        now.mockRestore();
        monotonic?.mockRestore();
      }
      expect(perf.now).toBe(realNow);
    });
  }

  it("F-588: no request is sent with no time left: the time left is read once, to decide and as the timeout", async () => {
    const late = { status: "error", error: "The gateway didn't answer in time." };
    const outcomes: unknown[] = [];
    // Each length of press puts the deadline between a different pair of the clock's readings.
    for (let refreshMs = 1; refreshMs <= 20; refreshMs += 1) {
      const fake = new AccountsGateway();
      refreshAsked = false;
      // The clock moves a millisecond each time it is read, so the deadline can pass between
      // two readings made one after the other.
      let clock = 1_000;
      const on = engineOn(fake, refreshMs, () => clock++);
      await on.engine.load();
      on.sent.length = 0;
      outcomes.push(await on.engine.refreshModels("acme", press));
      for (const { method, timeoutMs } of on.sent)
        expect(timeoutMs, `${method} in a ${refreshMs} ms press`).toBeGreaterThan(0);
    }
    // The shortest press asks nothing, and the longest asks both and is answered.
    expect(outcomes[0]).toEqual(late);
    expect(outcomes.at(-1)).toMatchObject({ status: "done" });
  });

  it("F-588: rows go only into the menu read on the same gateway: one read on another meanwhile is left alone", async () => {
    const fake = new AccountsGateway();
    refreshAsked = false;
    const on = engineOn(fake);
    const asked = on.asked;
    await on.engine.load();
    const held = deferred<void>();
    fake.holdRefresh = held.promise;
    fake.refreshed = { acme: [row("dev-1"), row("dev-9")] };
    const outcome = on.engine.refreshModels("acme", press).then(
      () => "given",
      (error: Error) => error.message,
    );
    await until(asked);
    // The menu's rows were read again meanwhile, on another gateway's identity.
    const other = { ...on.state(), readOn: { gatewayId: "gateway-b", target: 1, connectedAt: 1 } };
    on.setState(other);
    held.resolve();
    expect(await outcome).toMatch(/gateway changed/);
    expect(on.state().models.some((m) => m.id === "dev-9")).toBe(false);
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

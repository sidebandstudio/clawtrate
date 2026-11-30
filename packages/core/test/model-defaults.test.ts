// Settings › Models (docs/design/gateway-settings.md sections 4.1, 6 and 7): the default model,
// its backups and the thinking level, written through the accounts engine. The gateway's answers
// are the frames OpenClaw 2026.10.6 and 2026.11.10 sent on development gateways: the stale-hash
// and invalid-value refusals word for word, `config.schema.lookup`'s `reloadKind`, and a restart
// that closes the connection after the write's answer.

import { describe, expect, it } from "vitest";
import { deferred, GatewayError } from "./fake-gateway.ts";
import { AccountsGateway, accountsClient } from "./accounts-fake.ts";
import { gatewayStamp, initialState } from "../src/types.ts";
import { parseBridgeCommand, type BridgeCommand } from "../src/bridge.ts";
import { enforceState } from "../src/state-bounds.ts";
import { NotSentError } from "../src/client.ts";
import { DEFAULTS_NOT_SENT } from "../src/accounts-engine.ts";

/** Both versions answered these for the paths a Models change writes. */
const HOT = { "agents.defaults.model": "hot", "agents.defaults.thinkingDefault": "hot" } as const;

function withLookup(fake: AccountsGateway, kinds: Record<string, string | null> = HOT) {
  fake.gateway.handlers["config.schema.lookup"] = (params) => {
    const path = (params as { path: string }).path;
    const kind = kinds[path];
    if (kind === undefined)
      throw new GatewayError({ code: "INVALID_REQUEST", message: "config schema path not found" });
    return { path, ...(kind === null ? {} : { reloadKind: kind }) };
  };
  return fake;
}

async function models(kinds?: Record<string, string | null>) {
  const fake = withLookup(new AccountsGateway(), kinds);
  const run = await accountsClient({ gateway: fake });
  const stamp = gatewayStamp(run.client.state.connection);
  return { ...run, stamp };
}

const primaryOf = (fake: AccountsGateway) =>
  (fake.config.agents as { defaults: { model: { primary: string } } }).defaults.model.primary;
const fallbacksOf = (fake: AccountsGateway) =>
  (fake.config.agents as { defaults: { model: { fallbacks?: string[] | null } } }).defaults.model
    .fallbacks;

/**
 * The fake's config as another device wrote it, with `${NAME}` substitutions; `config.get` answers
 * with them resolved, and the config as written in `parsed`, as OpenClaw does.
 */
function substitutes(fake: AccountsGateway, values: Record<string, string>) {
  const resolve = (value: unknown): unknown =>
    typeof value === "string"
      ? value.replace(/\$\{(\w+)\}/g, (whole, name: string) => values[name] ?? whole)
      : Array.isArray(value)
        ? value.map(resolve)
        : value && typeof value === "object"
          ? Object.fromEntries(Object.entries(value).map(([key, each]) => [key, resolve(each)]))
          : value;
  const get = fake.gateway.handlers["config.get"]!;
  fake.gateway.handlers["config.get"] = (params) => {
    const answer = get(params) as { config: unknown };
    return { ...answer, config: resolve(answer.config), parsed: answer.config };
  };
}

const sentModel = (fake: AccountsGateway) =>
  (
    JSON.parse((fake.gateway.calls("config.patch").at(-1) as { raw: string }).raw) as {
      agents: { defaults: { model: Record<string, unknown> } };
    }
  ).agents.defaults.model;

/** Every acme account is expired in otto's auth view, so no acme account is usable by all. */
function acmeExpiredForOtto(fake: AccountsGateway) {
  const auth = fake.gateway.handlers["models.authStatus"]!;
  fake.gateway.handlers["models.authStatus"] = async (params) => {
    const result = (await auth(params)) as {
      providers: Array<{ profiles: Array<{ profileId: string; status: string }> }>;
    };
    if ((params as { agentId: string }).agentId === "otto")
      for (const provider of result.providers)
        for (const profile of provider.profiles)
          if (profile.profileId.startsWith("acme:")) profile.status = "expired";
    return result;
  };
}

describe("F-569: Settings › Models: the defaults every bot uses", () => {
  it("reads the default model, its backups, the thinking level and the reload mode", async () => {
    const fake = withLookup(new AccountsGateway());
    fake.config.agents = {
      ...(fake.config.agents as object),
      defaults: {
        model: { primary: "acme/dev-1@acme:work", fallbacks: ["acme/dev-2"] },
        thinkingDefault: "low",
      },
    };
    fake.config.gateway = { reload: { mode: "off" } };
    const { accounts } = await accountsClient({ gateway: fake });
    expect(accounts().defaults).toEqual({
      primary: "acme/dev-1@acme:work",
      fallbacks: ["acme/dev-2"],
      thinking: "low",
      reloadOff: true,
    });
  });

  it("changes the default model with the hash it read, and reads it back as written", async () => {
    const { client, fake, stamp, accounts } = await models();
    await client.setModelDefaults({ primary: "acme/dev-2@acme:home" }, false, stamp);
    expect(primaryOf(fake)).toBe("acme/dev-2@acme:home");
    const sent = fake.gateway.calls("config.patch").at(-1) as { raw: string; baseHash: string };
    expect(sent.baseHash).toBe("h1");
    expect(JSON.parse(sent.raw)).toEqual({
      agents: { defaults: { model: { primary: "acme/dev-2@acme:home" } } },
    });
    expect(accounts().defaultsChange).toMatchObject({
      status: "saved",
      before: { primary: "acme/dev-1" },
      after: { primary: "acme/dev-2@acme:home" },
      restart: false,
    });
    expect(accounts().defaults?.primary).toBe("acme/dev-2@acme:home");
  });

  it("shortens the current backup list, preserving the primary and an unseen addition", async () => {
    const { client, fake, stamp, accounts } = await models();
    const defaults = (fake.config.agents as { defaults: Record<string, unknown> }).defaults;
    defaults.model = {
      primary: "acme/dev-1",
      fallbacks: ["acme/dev-2", "globex/dev-1", "acme/dev-3"],
    };
    fake.revision += 1;
    await client.setModelDefaults({}, false, stamp, { operation: "remove", model: "acme/dev-2" });
    const sent = fake.gateway.calls("config.patch").at(-1) as { replacePaths: string[] };
    expect(sent.replacePaths).toEqual(["agents.defaults.model.fallbacks"]);
    expect((fake.config.agents as { defaults: Record<string, unknown> }).defaults.model).toEqual({
      primary: "acme/dev-1",
      fallbacks: ["globex/dev-1", "acme/dev-3"],
    });
    expect(accounts().defaultsChange?.before.fallbacks).toEqual([
      "acme/dev-2",
      "globex/dev-1",
      "acme/dev-3",
    ]);
  });

  it("a whole backup list is refused, so a page holding an older list can't drop a backup", async () => {
    const { client, fake, stamp, accounts } = await models();
    (fake.config.agents as { defaults: Record<string, unknown> }).defaults.model = {
      primary: "acme/dev-1",
      fallbacks: ["globex/dev-1"],
    };
    fake.revision += 1;
    await client.refreshAccounts();
    // Another device adds one; a page still holding the list without it sends a whole list.
    (
      fake.config.agents as { defaults: { model: { fallbacks: string[] } } }
    ).defaults.model.fallbacks = ["globex/dev-1", "acme/dev-2"];
    fake.revision += 1;
    await client.refreshAccounts();
    await expect(
      client.setModelDefaults({ fallbacks: ["globex/dev-1"] } as never, false, stamp),
    ).rejects.toThrow("Backup models change one at a time.");
    expect(fake.gateway.calls("config.patch")).toHaveLength(0);
    expect(fallbacksOf(fake)).toEqual(["globex/dev-1", "acme/dev-2"]);
    expect(accounts().defaults?.fallbacks).toEqual(["globex/dev-1", "acme/dev-2"]);
  });

  it("turns a string default into an object without dropping its primary", async () => {
    const { client, fake, stamp, accounts } = await models();
    (fake.config.agents as { defaults: Record<string, unknown> }).defaults.model = "acme/dev-1";
    fake.revision += 1;
    await client.setModelDefaults({}, false, stamp, { operation: "add", model: "acme/dev-2" });
    expect(primaryOf(fake)).toBe("acme/dev-1");
    expect(accounts().defaults?.fallbacks).toEqual(["acme/dev-2"]);
    expect(accounts().defaultsChange?.status).toBe("saved");
    await client.putBackModelDefaults(stamp, accounts().defaultsChange?.id);
    expect(primaryOf(fake)).toBe("acme/dev-1");
    expect(accounts().defaults?.fallbacks).toBeNull();
  });

  it("checks the preserved primary when reading back a string default's backup edit", async () => {
    const { client, fake, stamp, accounts } = await models();
    (fake.config.agents as { defaults: Record<string, unknown> }).defaults.model = "acme/dev-1";
    fake.revision += 1;
    const patch = fake.gateway.handlers["config.patch"]!;
    fake.gateway.handlers["config.patch"] = (params) => {
      const reply = patch(params);
      const defaults = (fake.config.agents as { defaults: Record<string, unknown> }).defaults;
      defaults.model = { fallbacks: ["acme/dev-2"] };
      fake.revision += 1;
      return reply;
    };
    await client.setModelDefaults({}, false, stamp, { operation: "add", model: "acme/dev-2" });
    expect(accounts().defaultsChange?.status).toBe("changedSince");
  });

  it("shows a long list whole and sends no patch to shorten it or put back an earlier list", async () => {
    const { client, fake, stamp, accounts } = await models();
    await client.setModelDefaults({}, false, stamp, { operation: "add", model: "acme/dev-2" });
    const fallbacks = ["acme/dev-2", ...Array.from({ length: 16 }, (_, i) => `acme/other-${i}`)];
    (fake.config.agents as { defaults: Record<string, unknown> }).defaults.model = {
      primary: "acme/dev-1",
      fallbacks,
    };
    fake.revision += 1;
    const calls = fake.gateway.calls("config.patch").length;
    await expect(
      client.setModelDefaults({}, false, stamp, { operation: "remove", model: "acme/dev-2" }),
    ).rejects.toThrow("Lists with more than 16 backup models can't be edited here.");
    await expect(
      client.putBackModelDefaults(stamp, accounts().defaultsChange?.id),
    ).rejects.toThrow();
    expect(fake.gateway.calls("config.patch")).toHaveLength(calls);
    expect(accounts().defaults?.fallbacks).toEqual(fallbacks);
  });

  it("offers no Put back for a primary sourced from an environment substitution", async () => {
    const { client, fake, stamp, accounts } = await models();
    const get = fake.gateway.handlers["config.get"]!;
    fake.gateway.handlers["config.get"] = (params) => ({
      ...(get(params) as object),
      parsed: { agents: { defaults: { model: "${MODEL_REF}" } } },
    });
    await client.setModelDefaults({ primary: "acme/dev-2" }, false, stamp);
    expect(accounts().defaultsChange).toMatchObject({ status: "saved", canPutBack: false });
    await expect(
      client.putBackModelDefaults(stamp, accounts().defaultsChange?.id),
    ).rejects.toThrow();
  });

  it("a Put back from an older window cannot reverse the latest thinking change", async () => {
    const { client, fake, stamp, accounts } = await models();
    await client.setModelDefaults({ primary: "acme/dev-1@acme:home" }, false, stamp);
    const old = accounts().defaultsChange?.id;
    await client.setModelDefaults({ thinking: "high" }, false, stamp);
    const count = fake.gateway.calls("config.patch").length;
    await expect(client.putBackModelDefaults(stamp, old)).rejects.toThrow(
      "This change is no longer available",
    );
    expect(fake.gateway.calls("config.patch")).toHaveLength(count);
    expect(accounts().defaults?.thinking).toBe("high");
  });

  it("a formerly hot Put back is held when a fresh read finds reload off", async () => {
    const { client, fake, stamp, accounts } = await models();
    await client.setModelDefaults({ primary: "acme/dev-2" }, false, stamp);
    fake.config.gateway = { reload: { mode: "off" } };
    fake.revision += 1;
    await client.putBackModelDefaults(stamp, accounts().defaultsChange?.id);
    expect(fake.gateway.calls("config.patch")).toHaveLength(1);
    expect(accounts().defaultsChange).toMatchObject({
      status: "held",
      restart: true,
      putBack: true,
    });
    await client.setModelDefaults({}, true, stamp, undefined, accounts().defaultsChange?.id);
    expect(primaryOf(fake)).toBe("acme/dev-1");
  });

  it("settles a no-op on the already applied revision without offering Put back", async () => {
    const { client, fake, stamp, accounts } = await models();
    fake.gateway.handlers["config.patch"] = () => ({ ok: true, noop: true, changedPaths: [] });
    await client.setModelDefaults({ thinking: null }, false, stamp);
    expect(accounts().defaultsChange).toMatchObject({ status: "saved", canPutBack: false });
    expect(fake.gateway.calls("config.patch")).toHaveLength(1);
  });

  it("reconciles a patch saved just before its reply was lost, without sending it again", async () => {
    const { client, fake, stamp, accounts } = await models();
    const patch = fake.gateway.handlers["config.patch"]!;
    fake.gateway.handlers["config.patch"] = (params) => {
      patch(params);
      fake.gateway.dropAll();
      return { ok: true };
    };
    await client.setModelDefaults({ primary: "acme/dev-2" }, false, stamp);
    expect(accounts().defaults?.primary).toBe("acme/dev-2");
    expect(accounts().defaultsChange?.status).toBe("saved");
    expect(fake.gateway.calls("config.patch")).toHaveLength(1);
  }, 15_000);

  it("drops a read-back delivered by a socket that closes with its response", async () => {
    const { client, fake, stamp, accounts } = await models();
    const patch = fake.gateway.handlers["config.patch"]!;
    let dropped = false;
    const savedWhileDisconnected: string[] = [];
    const unsubscribe = client.store.subscribe((state) => {
      if (
        state.connection.status !== "connected" &&
        state.accounts.defaultsChange?.status === "saved"
      )
        savedWhileDisconnected.push(state.connection.status);
    });
    fake.gateway.handlers["config.patch"] = (params) => {
      const socket = fake.gateway.sockets.at(-1)!;
      const receive = socket.onmessage;
      socket.onmessage = (event) => {
        const frame = JSON.parse(String(event.data));
        receive?.(event);
        const last = fake.gateway.requests.at(-1);
        if (!dropped && frame.id === last?.id && last?.method === "config.get") {
          dropped = true;
          fake.gateway.dropAll();
        }
      };
      return patch(params);
    };
    try {
      await client.setModelDefaults({ primary: "acme/dev-2" }, false, stamp);
      expect(dropped).toBe(true);
      expect(savedWhileDisconnected).toEqual([]);
      expect(accounts().defaultsChange?.status).toBe("saved");
    } finally {
      unsubscribe();
    }
  }, 15_000);

  it("a late first save cannot replace the newer change record or its values", async () => {
    const { client, fake, stamp, accounts } = await models();
    const patch = fake.gateway.handlers["config.patch"]!;
    const get = fake.gateway.handlers["config.get"]!;
    const started = deferred<void>();
    const release = deferred<void>();
    fake.gateway.handlers["config.patch"] = (params) => {
      fake.gateway.handlers["config.patch"] = patch;
      const response = patch(params);
      fake.gateway.handlers["config.get"] = async (params) => {
        fake.gateway.handlers["config.get"] = get;
        const old = get(params);
        started.resolve();
        await release.promise;
        return old;
      };
      return response;
    };
    const first = client.setModelDefaults({ primary: "acme/dev-1@acme:home" }, false, stamp);
    await started.promise;
    try {
      await client.setModelDefaults({ thinking: "high" }, false, stamp);
      const second = accounts().defaultsChange?.id;
      expect(second).toBeTruthy();
      release.resolve();
      await first;
      expect(accounts().defaultsChange?.id).toBe(second);
      expect(accounts().defaults?.thinking).toBe("high");
    } finally {
      release.resolve();
      await first;
    }
  });

  it("a save that succeeded shows its values after another tab's save is refused", async () => {
    const { client, fake, stamp, accounts } = await models();
    const patch = fake.gateway.handlers["config.patch"]!;
    const get = fake.gateway.handlers["config.get"]!;
    const started = deferred<void>();
    const release = deferred<void>();
    fake.gateway.handlers["config.patch"] = (params) => {
      fake.gateway.handlers["config.patch"] = patch;
      const response = patch(params);
      // The first save's read-back read is out while the other tab's save is refused.
      fake.gateway.handlers["config.get"] = async (params) => {
        fake.gateway.handlers["config.get"] = get;
        const read = get(params);
        started.resolve();
        await release.promise;
        return read;
      };
      return response;
    };
    const first = client.setModelDefaults({ primary: "acme/dev-2" }, false, stamp);
    await started.promise;
    try {
      fake.failPatch = "invalid config: agents.defaults.model.primary: refused";
      await expect(
        client.setModelDefaults({ primary: "acme/dev-1@acme:work" }, false, stamp),
      ).rejects.toThrow();
      const refused = accounts().defaultsChange;
      expect(refused?.status).toBe("failed");
      expect(accounts().defaults?.primary).toBe("acme/dev-1");
      release.resolve();
      await first;
      expect(primaryOf(fake)).toBe("acme/dev-2");
      expect(accounts().defaults?.primary).toBe("acme/dev-2");
      expect(accounts().defaultsChange).toEqual(refused);
    } finally {
      release.resolve();
      await first;
    }
  });

  it("a save's read-back read before an accounts refresh shows nothing older than it", async () => {
    const { client, fake, stamp, accounts } = await models();
    const patch = fake.gateway.handlers["config.patch"]!;
    const get = fake.gateway.handlers["config.get"]!;
    const started = deferred<void>();
    const release = deferred<void>();
    fake.gateway.handlers["config.patch"] = (params) => {
      fake.gateway.handlers["config.patch"] = patch;
      const response = patch(params);
      fake.gateway.handlers["config.get"] = async (params) => {
        fake.gateway.handlers["config.get"] = get;
        const read = get(params);
        started.resolve();
        await release.promise;
        return read;
      };
      return response;
    };
    const saving = client.setModelDefaults({ primary: "acme/dev-2" }, false, stamp);
    await started.promise;
    try {
      // Another device writes, and a whole accounts read shows it.
      (fake.config.agents as { defaults: Record<string, unknown> }).defaults.model = {
        primary: "acme/dev-3",
      };
      fake.revision += 1;
      await client.refreshAccounts();
      expect(accounts().defaults?.primary).toBe("acme/dev-3");
      release.resolve();
      await saving;
      expect(accounts().defaults?.primary).toBe("acme/dev-3");
      expect(accounts().defaultModel).toBe("acme/dev-3");
    } finally {
      release.resolve();
      await saving;
    }
  });

  it("a change held after its restart lookup shows nothing older than a refresh during it", async () => {
    const { client, fake, stamp, accounts } = await models({
      ...HOT,
      "agents.defaults.model": "restart",
    });
    const lookup = fake.gateway.handlers["config.schema.lookup"]!;
    const started = deferred<void>();
    const release = deferred<void>();
    fake.gateway.handlers["config.schema.lookup"] = async (params) => {
      fake.gateway.handlers["config.schema.lookup"] = lookup;
      started.resolve();
      await release.promise;
      return lookup(params);
    };
    const holding = client.setModelDefaults({ primary: "acme/dev-2" }, false, stamp);
    await started.promise;
    try {
      (fake.config.agents as { defaults: Record<string, unknown> }).defaults.model = {
        primary: "acme/dev-3",
      };
      fake.revision += 1;
      await client.refreshAccounts();
      expect(accounts().defaults?.primary).toBe("acme/dev-3");
      release.resolve();
      await holding;
      expect(accounts().defaultsChange).toMatchObject({ status: "held" });
      expect(accounts().defaults?.primary).toBe("acme/dev-3");
      expect(fake.gateway.calls("config.patch")).toHaveLength(0);
    } finally {
      release.resolve();
      await holding;
    }
  });

  it("an account that stops being usable during the restart lookup is refused before sending", async () => {
    const fake = withLookup(new AccountsGateway());
    const run = await accountsClient({ gateway: fake });
    const stamp = gatewayStamp(run.client.state.connection);
    const lookup = fake.gateway.handlers["config.schema.lookup"]!;
    const started = deferred<void>();
    const release = deferred<void>();
    fake.gateway.handlers["config.schema.lookup"] = async (params) => {
      fake.gateway.handlers["config.schema.lookup"] = lookup;
      started.resolve();
      await release.promise;
      return lookup(params);
    };
    const saving = run.client.setModelDefaults({ primary: "acme/dev-2@acme:work" }, false, stamp);
    await started.promise;
    acmeExpiredForOtto(fake);
    await run.client.refreshAccounts();
    expect(run.accounts().defaultModelAccounts).not.toContain("acme:work");
    release.resolve();
    await expect(saving).rejects.toThrow("Choose a model available to every bot.");
    expect(fake.gateway.calls("config.patch")).toHaveLength(0);
  });

  it("Put back leaves a substitution another device wrote since, though it resolves alike", async () => {
    const { client, fake, stamp, accounts } = await models();
    await client.setModelDefaults({ primary: "acme/dev-2" }, false, stamp);
    const saved = accounts().defaultsChange;
    expect(saved).toMatchObject({ status: "saved", canPutBack: true });
    // The config now says `${MODEL_REF}`, which resolves to the same model.
    const get = fake.gateway.handlers["config.get"]!;
    fake.gateway.handlers["config.get"] = (params) => ({
      ...(get(params) as object),
      parsed: { agents: { defaults: { model: { primary: "${MODEL_REF}" } } } },
    });
    const sent = fake.gateway.calls("config.patch").length;
    await client.putBackModelDefaults(stamp, saved?.id);
    expect(fake.gateway.calls("config.patch")).toHaveLength(sent);
    expect(accounts().defaultsChange).toMatchObject({ status: "changedSince" });
    expect(primaryOf(fake)).toBe("acme/dev-2");
  });

  it("Put back is refused when what the change replaced was cut to its bound", async () => {
    const long = `acme/${"x".repeat(1_100)}`;
    for (const [model, change] of [
      [{ primary: long }, { primary: "acme/dev-2" }],
      [{ primary: "acme/dev-1", fallbacks: [long, "acme/dev-2"] }, null],
    ] as const) {
      const fake = withLookup(new AccountsGateway());
      fake.config.agents = { ...(fake.config.agents as object), defaults: { model } };
      const run = await accountsClient({ gateway: fake });
      const stamp = gatewayStamp(run.client.state.connection);
      if (change) await run.client.setModelDefaults(change, false, stamp);
      else
        await run.client.setModelDefaults({}, false, stamp, { operation: "remove", model: long });
      const saved = run.accounts().defaultsChange;
      expect(saved?.status).toBe("saved");
      expect(saved?.cut?.some((path) => path.startsWith("before"))).toBe(true);
      const sent = fake.gateway.calls("config.patch").length;
      await expect(run.client.putBackModelDefaults(stamp, saved?.id)).rejects.toThrow(
        "What this change replaced is too long for Clawtrate to keep, so it can't be put back.",
      );
      expect(fake.gateway.calls("config.patch")).toHaveLength(sent);
    }
  });

  it("a Put back confirmed with Save and restart leaves a substitution another device wrote since", async () => {
    const { client, fake, stamp, accounts } = await models();
    substitutes(fake, { MODEL_REF: "acme/dev-2" });
    await client.setModelDefaults({ primary: "acme/dev-2" }, false, stamp);
    fake.config.gateway = { reload: { mode: "off" } };
    fake.revision += 1;
    await client.putBackModelDefaults(stamp, accounts().defaultsChange?.id);
    const held = accounts().defaultsChange;
    expect(held).toMatchObject({ status: "held", putBack: true });
    // Another device writes `${MODEL_REF}`, which resolves to the same model.
    (fake.config.agents as { defaults: Record<string, unknown> }).defaults.model = {
      primary: "${MODEL_REF}",
    };
    fake.revision += 1;
    const sent = fake.gateway.calls("config.patch").length;
    await client.setModelDefaults({}, true, stamp, undefined, held?.id);
    expect(fake.gateway.calls("config.patch")).toHaveLength(sent);
    expect(accounts().defaultsChange).toMatchObject({ status: "changedSince" });
    expect(primaryOf(fake)).toBe("${MODEL_REF}");
  });

  it("a backup edit sends every other backup as the config writes it, substitutions untouched", async () => {
    const fake = withLookup(new AccountsGateway());
    fake.config.agents = {
      ...(fake.config.agents as object),
      defaults: { model: { primary: "acme/dev-1", fallbacks: ["acme/dev-2", "${BACKUP_REF}"] } },
    };
    substitutes(fake, { BACKUP_REF: "globex/dev-1" });
    const { client, accounts } = await accountsClient({ gateway: fake });
    const stamp = gatewayStamp(client.state.connection);
    expect(accounts().defaults?.fallbacks).toEqual(["acme/dev-2", "globex/dev-1"]);
    // Removing the first sends the second as written.
    await client.setModelDefaults({}, false, stamp, { operation: "remove", model: "acme/dev-2" });
    expect(sentModel(fake)).toEqual({ fallbacks: ["${BACKUP_REF}"] });
    expect(fallbacksOf(fake)).toEqual(["${BACKUP_REF}"]);
    expect(accounts().defaults?.fallbacks).toEqual(["globex/dev-1"]);
    expect(accounts().defaultsChange?.status).toBe("saved");
    // Adding one keeps it too.
    await client.setModelDefaults({}, false, stamp, { operation: "add", model: "acme/dev-2" });
    expect(sentModel(fake)).toEqual({ fallbacks: ["${BACKUP_REF}", "acme/dev-2"] });
    // Changing the default beside it sends no backup list at all.
    await client.setModelDefaults({ primary: "acme/dev-1@acme:work" }, false, stamp);
    expect(sentModel(fake)).toEqual({ primary: "acme/dev-1@acme:work" });
    expect(fallbacksOf(fake)).toEqual(["${BACKUP_REF}", "acme/dev-2"]);
  });

  it("a backup list OpenClaw supplies as one substitution can't be edited here", async () => {
    const fake = withLookup(new AccountsGateway());
    fake.config.agents = {
      ...(fake.config.agents as object),
      defaults: { model: { primary: "acme/dev-1", fallbacks: ["acme/dev-2"] } },
    };
    const get = fake.gateway.handlers["config.get"]!;
    fake.gateway.handlers["config.get"] = (params) => ({
      ...(get(params) as object),
      parsed: { agents: { defaults: { model: { primary: "acme/dev-1", fallbacks: "${LIST}" } } } },
    });
    const { client } = await accountsClient({ gateway: fake });
    const stamp = gatewayStamp(client.state.connection);
    await expect(
      client.setModelDefaults({}, false, stamp, { operation: "remove", model: "acme/dev-2" }),
    ).rejects.toThrow("OpenClaw supplies the backup list indirectly.");
    expect(fake.gateway.calls("config.patch")).toHaveLength(0);
  });

  it("a backup can't be added where OpenClaw supplies the list indirectly, even an empty one", async () => {
    for (const written of [
      {
        agents: {
          defaults: { model: { primary: "acme/dev-1", fallbacks: { $include: "b.json5" } } },
        },
      },
      { agents: { defaults: { $include: "defaults.json5" } } },
      { $include: "openclaw.json5" },
    ]) {
      const fake = withLookup(new AccountsGateway());
      // The include supplies an empty list: the resolved settings have one, written nowhere here.
      fake.config.agents = {
        ...(fake.config.agents as object),
        defaults: { model: { primary: "acme/dev-1", fallbacks: [] } },
      };
      const get = fake.gateway.handlers["config.get"]!;
      fake.gateway.handlers["config.get"] = (params) => ({
        ...(get(params) as object),
        parsed: written,
      });
      const { client, accounts } = await accountsClient({ gateway: fake });
      const stamp = gatewayStamp(client.state.connection);
      expect(accounts().defaults?.fallbacks ?? []).toEqual([]);
      await expect(
        client.setModelDefaults({}, false, stamp, { operation: "add", model: "acme/dev-2" }),
      ).rejects.toThrow(
        "OpenClaw supplies the backup list indirectly. The backup list can't be edited here.",
      );
      expect(fake.gateway.calls("config.patch")).toHaveLength(0);
    }
  });

  it("a backup listed twice under one name can't be removed: Clawtrate can't tell which", async () => {
    const fake = withLookup(new AccountsGateway());
    fake.config.agents = {
      ...(fake.config.agents as object),
      defaults: {
        model: { primary: "acme/dev-1", fallbacks: ["${BACKUP}", "acme/dev-2", "globex/dev-1"] },
      },
    };
    substitutes(fake, { BACKUP: "acme/dev-2" });
    const { client, accounts } = await accountsClient({ gateway: fake });
    const stamp = gatewayStamp(client.state.connection);
    expect(accounts().defaults?.fallbacks).toEqual(["acme/dev-2", "acme/dev-2", "globex/dev-1"]);
    await expect(
      client.setModelDefaults({}, false, stamp, { operation: "remove", model: "acme/dev-2" }),
    ).rejects.toThrow(
      "This model is in the list more than once, so Clawtrate can't tell which to remove.",
    );
    expect(fake.gateway.calls("config.patch")).toHaveLength(0);
    expect(fallbacksOf(fake)).toEqual(["${BACKUP}", "acme/dev-2", "globex/dev-1"]);
    // Another backup still goes.
    await client.setModelDefaults({}, false, stamp, { operation: "remove", model: "globex/dev-1" });
    expect(sentModel(fake)).toEqual({ fallbacks: ["${BACKUP}", "acme/dev-2"] });
  });

  it("a held change whose Save and restart sent nothing stays held, and the same change saves", async () => {
    const fake = withLookup(new AccountsGateway());
    fake.config.gateway = { reload: { mode: "off" } };
    const run = await accountsClient({ gateway: fake });
    const stamp = gatewayStamp(run.client.state.connection);
    await run.client.setModelDefaults({ primary: "acme/dev-2" }, false, stamp);
    const held = run.accounts().defaultsChange;
    expect(held).toMatchObject({ status: "held" });
    // The client can't send the patch: nothing leaves it.
    const protocol = (
      run.client as unknown as {
        protocol: { request: (method: string, ...rest: unknown[]) => Promise<unknown> };
      }
    ).protocol;
    const request = protocol.request.bind(protocol);
    protocol.request = (method, ...rest) =>
      method === "config.patch" ? Promise.reject(new NotSentError()) : request(method, ...rest);
    await expect(run.client.setModelDefaults({}, true, stamp, undefined, held?.id)).rejects.toThrow(
      DEFAULTS_NOT_SENT,
    );
    protocol.request = request;
    expect(fake.gateway.calls("config.patch")).toHaveLength(0);
    expect(run.accounts().defaultsChange).toEqual(held);
    // Try again: the same change is sent once.
    const patch = fake.gateway.handlers["config.patch"]!;
    fake.gateway.handlers["config.patch"] = (params) => {
      const answer = patch(params);
      setTimeout(() => fake.gateway.dropAll(), 5);
      return answer;
    };
    await run.client.setModelDefaults({}, true, stamp, undefined, held?.id);
    expect(fake.gateway.calls("config.patch")).toHaveLength(1);
    expect(primaryOf(fake)).toBe("acme/dev-2");
  });

  it("a backup whose own account expired stays when another is removed, and none is added", async () => {
    const fake = withLookup(new AccountsGateway());
    fake.config.agents = {
      ...(fake.config.agents as object),
      defaults: {
        model: { primary: "acme/dev-1", fallbacks: ["acme/dev-2@acme:work", "globex/dev-1"] },
      },
    };
    acmeExpiredForOtto(fake);
    const { client } = await accountsClient({ gateway: fake });
    const stamp = gatewayStamp(client.state.connection);
    await client.setModelDefaults({}, false, stamp, { operation: "remove", model: "globex/dev-1" });
    expect(fallbacksOf(fake)).toEqual(["acme/dev-2@acme:work"]);
    const sent = fake.gateway.calls("config.patch").length;
    await expect(
      client.setModelDefaults({}, false, stamp, {
        operation: "add",
        model: "acme/dev-3@acme:home",
      }),
    ).rejects.toThrow("Choose a backup model available to every bot.");
    expect(fake.gateway.calls("config.patch")).toHaveLength(sent);
  });

  it("requires a usable shared account in every bot's auth view", async () => {
    const fake = withLookup(new AccountsGateway());
    const auth = fake.gateway.handlers["models.authStatus"]!;
    fake.gateway.handlers["models.authStatus"] = async (params) => {
      const result = (await auth(params)) as {
        providers: Array<{ profiles: Array<{ profileId: string; status: string }> }>;
      };
      if ((params as { agentId: string }).agentId === "otto") {
        for (const provider of result.providers) {
          for (const profile of provider.profiles) {
            if (profile.profileId === "acme:home") profile.status = "expired";
          }
        }
      }
      return result;
    };
    const { client, accounts } = await accountsClient({ gateway: fake });
    const stamp = gatewayStamp(client.state.connection);
    expect(accounts().defaultModelAccounts).toContain("acme:work");
    expect(accounts().defaultModelAccounts).not.toContain("acme:home");
    await expect(
      client.setModelDefaults({ primary: "acme/dev-2@acme:home" }, false, stamp),
    ).rejects.toThrow("Choose a model available to every bot.");
    await expect(
      client.setModelDefaults({}, false, stamp, {
        operation: "add",
        model: "acme/dev-2@acme:home",
      }),
    ).rejects.toThrow("Choose a backup model available to every bot.");
    expect(fake.gateway.calls("config.patch")).toHaveLength(0);
  });

  it("takes the backup list out with its path in replacePaths, which both versions require", async () => {
    const { client, fake, stamp, accounts } = await models();
    (fake.config.agents as { defaults: Record<string, unknown> }).defaults.model = {
      primary: "acme/dev-1",
    };
    fake.revision += 1;
    await client.setModelDefaults({}, false, stamp, { operation: "add", model: "acme/dev-2" });
    await client.putBackModelDefaults(stamp, accounts().defaultsChange?.id);
    const sent = fake.gateway.calls("config.patch").at(-1) as {
      raw: string;
      replacePaths: string[];
    };
    expect(JSON.parse(sent.raw)).toEqual({ agents: { defaults: { model: { fallbacks: null } } } });
    expect(sent.replacePaths).toEqual(["agents.defaults.model.fallbacks"]);
  });

  it("refuses a model the gateway doesn't list before anything is sent", async () => {
    const { client, fake, stamp } = await models();
    const before = fake.gateway.calls("config.patch").length;
    await expect(
      client.setModelDefaults({ primary: "acme/not-listed" }, false, stamp),
    ).rejects.toThrow("Choose a model available to every bot.");
    await expect(client.setModelDefaults({ thinking: "xhigh" }, false, stamp)).rejects.toThrow(
      "The default model doesn't offer that thinking level.",
    );
    expect(fake.gateway.calls("config.patch").length).toBe(before);
  });

  it("a stale base hash refreshes the values before asking the person to choose again", async () => {
    const { client, fake, stamp, accounts } = await models();
    // Another device wrote between this device's read and its write: OpenClaw's own words for a
    // stale `baseHash`, on both versions.
    const patch = fake.gateway.handlers["config.patch"]!;
    fake.gateway.handlers["config.patch"] = () => {
      fake.gateway.handlers["config.patch"] = patch;
      (fake.config.agents as { defaults: Record<string, unknown> }).defaults.model = {
        primary: "acme/dev-3",
      };
      fake.revision += 1;
      throw new GatewayError({
        code: "INVALID_REQUEST",
        message: "config changed since last load; re-run config.get and retry",
      });
    };
    expect(accounts().defaults?.primary).toBe("acme/dev-1");
    await expect(
      client.setModelDefaults({ primary: "acme/dev-2" }, false, stamp),
    ).rejects.toThrow();
    expect(primaryOf(fake)).toBe("acme/dev-3");
    expect(accounts().defaults?.primary).toBe("acme/dev-3");
    expect(accounts().defaultModel).toBe("acme/dev-3");
    expect(accounts().defaultsChange).toMatchObject({
      status: "failed",
      error: "Changed on another device. Choose the change again to save.",
    });
  });

  it("a bad value the gateway refuses is refused whole, with its words, and nothing changes", async () => {
    const { client, fake, stamp, accounts } = await models();
    fake.failPatch =
      'invalid config: agents.defaults.thinkingDefault: Invalid option: expected one of "off"|"minimal"|"low"|"medium"|"high"|"xhigh"|"adaptive"|"max"|"ultra"';
    await expect(client.setModelDefaults({ thinking: "high" }, false, stamp)).rejects.toThrow();
    expect(accounts().defaultsChange?.status).toBe("failed");
    expect(accounts().defaultsChange?.error).toContain(
      "invalid config: agents.defaults.thinkingDefault",
    );
    expect(
      (fake.config.agents as { defaults: Record<string, unknown> }).defaults.thinkingDefault,
    ).toBeUndefined();
  });

  it("holds a change for Save and restart when reload is off, and sends nothing until pressed", async () => {
    const fake = withLookup(new AccountsGateway());
    fake.config.gateway = { reload: { mode: "off" } };
    const run = await accountsClient({ gateway: fake });
    const stamp = gatewayStamp(run.client.state.connection);
    await run.client.setModelDefaults({ primary: "acme/dev-2" }, false, stamp);
    expect(run.accounts().defaultsChange).toMatchObject({ status: "held", restart: true });
    expect(fake.gateway.calls("config.patch")).toHaveLength(0);
  });

  it("holds a change whose reload kind is restart, or can't be read", async () => {
    for (const kinds of [
      { ...HOT, "agents.defaults.model": "restart" },
      { "agents.defaults.thinkingDefault": "hot" },
      { ...HOT, "agents.defaults.model": null },
    ]) {
      const { client, fake, stamp, accounts } = await models(kinds);
      await client.setModelDefaults({ primary: "acme/dev-2" }, false, stamp);
      expect(accounts().defaultsChange?.status).toBe("held");
      expect(fake.gateway.calls("config.patch")).toHaveLength(0);
    }
  });

  it("Save and restart writes, waits through the restart and reads the value back", async () => {
    const fake = withLookup(new AccountsGateway());
    fake.config.gateway = { reload: { mode: "off" } };
    const run = await accountsClient({ gateway: fake });
    const stamp = gatewayStamp(run.client.state.connection);
    const patch = fake.gateway.handlers["config.patch"]!;
    fake.gateway.handlers["config.patch"] = (params) => {
      const answer = patch(params);
      // The gateway answers, then closes every connection to restart (SIGUSR2), as both versions did.
      setTimeout(() => fake.gateway.dropAll(), 5);
      return answer;
    };
    await run.client.setModelDefaults({ primary: "acme/dev-2" }, true, stamp);
    expect(run.accounts().defaultsChange).toMatchObject({ status: "saved", restart: true });
    expect(primaryOf(fake)).toBe("acme/dev-2");
  });

  it("through a restart, the read-back waits while the gateway isn't named yet, then reads it back", async () => {
    const fake = withLookup(new AccountsGateway());
    fake.config.gateway = { reload: { mode: "off" } };
    const run = await accountsClient({ gateway: fake });
    const stamp = gatewayStamp(run.client.state.connection);
    const patch = fake.gateway.handlers["config.patch"]!;
    const get = fake.gateway.handlers["config.get"]!;
    let restarted = false;
    let name: (answer: unknown) => void = () => {};
    let namedAt: number | null = null;
    fake.gateway.handlers["config.patch"] = (params) => {
      const answer = patch(params);
      const applied = fake.revision - 1;
      // Not applied until the restart: the read-back can't end before the connection drops.
      fake.gateway.handlers["config.get"] = (p) => {
        return {
          ...(get(p) as object),
          ...(restarted ? {} : { appliedConfigHash: `r${applied}` }),
        };
      };
      // The gateway comes back slow to name itself: its identity is held past several polls.
      fake.identityReply = new Promise((done) => (name = done));
      setTimeout(() => {
        restarted = true;
        fake.gateway.dropAll();
        setTimeout(() => {
          namedAt = Date.now();
          fake.identityReply = null;
          name({ deviceId: "gateway-a" });
        }, 1_500);
      }, 5);
      return answer;
    };
    await run.client.setModelDefaults({ primary: "acme/dev-2" }, true, stamp);
    expect(namedAt).not.toBeNull();
    expect(run.accounts().defaultsChange).toMatchObject({ status: "saved", restart: true });
    expect(run.client.state.connection.gatewayId).toBe("gateway-a");
  }, 15_000);

  it("a change left unconfirmed while the gateway was unnamed is gone before another gateway shows", async () => {
    const fake = withLookup(new AccountsGateway());
    fake.config.gateway = { reload: { mode: "off" } };
    const run = await accountsClient({ gateway: fake });
    // A short wait instead of the 60 seconds a restart is given.
    (
      run.client as unknown as { accounts: { ctx: { restartWaitMs?: number } } }
    ).accounts.ctx.restartWaitMs = 1_200;
    const stamp = gatewayStamp(run.client.state.connection);
    const patch = fake.gateway.handlers["config.patch"]!;
    const get = fake.gateway.handlers["config.get"]!;
    let name: (answer: unknown) => void = () => {};
    fake.gateway.handlers["config.patch"] = (params) => {
      const answer = patch(params);
      const applied = fake.revision - 1;
      // Not applied before the restart, so the read-back can't end before the connection drops.
      fake.gateway.handlers["config.get"] = (p) => ({
        ...(get(p) as object),
        appliedConfigHash: `r${applied}`,
      });
      // The address answers again, but names itself only after the wait has run out.
      fake.identityReply = new Promise((done) => (name = done));
      setTimeout(() => fake.gateway.dropAll(), 5);
      return answer;
    };
    const shownOnB: unknown[] = [];
    const unsubscribe = run.client.store.subscribe((state) => {
      if (state.connection.gatewayId === "gateway-b") shownOnB.push(state.accounts.defaultsChange);
    });
    await run.client.setModelDefaults({ primary: "acme/dev-2" }, true, stamp);
    expect(run.accounts().defaultsChange).toMatchObject({
      status: "unconfirmed",
      gatewayId: "gateway-a",
    });
    fake.identity = "gateway-b";
    fake.identityReply = null;
    name({ deviceId: "gateway-b" });
    await expect.poll(() => run.client.state.connection.gatewayId).toBe("gateway-b");
    unsubscribe();
    expect(shownOnB.length).toBeGreaterThan(0);
    expect(shownOnB.every((each) => each === null)).toBe(true);
  });

  it("with reload off, a gateway that saves without restarting leaves it saved, not applied", async () => {
    const fake = withLookup(new AccountsGateway());
    fake.config.gateway = { reload: { mode: "off" } };
    const run = await accountsClient({ gateway: fake });
    // A short wait instead of the 60 seconds a restart is given.
    (
      run.client as unknown as { accounts: { ctx: { restartWaitMs?: number } } }
    ).accounts.ctx.restartWaitMs = 50;
    const stamp = gatewayStamp(run.client.state.connection);
    const get = fake.gateway.handlers["config.get"]!;
    const applied = fake.revision;
    // The gateway confirms the persisted revision while the running revision stays behind.
    fake.gateway.handlers["config.get"] = (params) => ({
      ...(get(params) as object),
      appliedConfigHash: `r${applied}`,
    });
    await run.client.setModelDefaults({ primary: "acme/dev-2" }, true, stamp);
    expect(run.accounts().defaultsChange?.status).toBe("notApplied");
    expect(run.accounts().defaults?.primary).toBe("acme/dev-2");
    expect(run.accounts().defaultModel).toBe("acme/dev-2");
  });

  it("a read-back holding another value is said as another device's change, with no Put back", async () => {
    const { client, fake, stamp, accounts } = await models();
    const patch = fake.gateway.handlers["config.patch"]!;
    fake.gateway.handlers["config.patch"] = (params) => {
      const answer = patch(params);
      // Another device's write lands before this device reads back.
      (fake.config.agents as { defaults: Record<string, unknown> }).defaults.model = {
        primary: "acme/dev-1@acme:work",
      };
      fake.revision += 1;
      return answer;
    };
    await client.setModelDefaults({ primary: "acme/dev-2" }, false, stamp);
    expect(accounts().defaultsChange).toMatchObject({
      status: "changedSince",
      current: { primary: "acme/dev-1@acme:work" },
    });
    await expect(client.putBackModelDefaults(stamp, accounts().defaultsChange?.id)).rejects.toThrow(
      "This change is no longer available to put back.",
    );
  });

  it("Put back writes the earlier value while the setting still holds the one written", async () => {
    const { client, fake, stamp, accounts } = await models();
    await client.setModelDefaults({ primary: "acme/dev-2" }, false, stamp);
    await client.putBackModelDefaults(stamp, accounts().defaultsChange?.id);
    expect(primaryOf(fake)).toBe("acme/dev-1");
    expect(accounts().defaultsChange).toMatchObject({
      status: "saved",
      putBack: true,
      after: { primary: "acme/dev-1" },
    });
  });

  it("Put back is withheld after any other write changed the setting, and nothing is sent", async () => {
    const { client, fake, stamp, accounts } = await models();
    await client.setModelDefaults({ primary: "acme/dev-2" }, false, stamp);
    (fake.config.agents as { defaults: Record<string, unknown> }).defaults.model = {
      primary: "acme/dev-1@acme:home",
    };
    fake.revision += 1;
    const sent = fake.gateway.calls("config.patch").length;
    await client.putBackModelDefaults(stamp, accounts().defaultsChange?.id);
    expect(fake.gateway.calls("config.patch").length).toBe(sent);
    expect(accounts().defaultsChange).toMatchObject({
      status: "changedSince",
      current: { primary: "acme/dev-1@acme:home" },
    });
  });

  it("Put back checks the read whose hash it sends, so a write just after that read isn't overwritten", async () => {
    const { client, fake, stamp, accounts } = await models();
    await client.setModelDefaults({ primary: "acme/dev-2" }, false, stamp);
    const get = fake.gateway.handlers["config.get"]!;
    let reads = 0;
    fake.gateway.handlers["config.get"] = (params) => {
      const answer = get(params);
      // Another device writes just after Put back's read is answered.
      if ((reads += 1) === 1) {
        (fake.config.agents as { defaults: Record<string, unknown> }).defaults.model = {
          primary: "acme/dev-1@acme:home",
        };
        fake.revision += 1;
      }
      return answer;
    };
    await expect(
      client.putBackModelDefaults(stamp, accounts().defaultsChange?.id),
    ).rejects.toThrow();
    expect(primaryOf(fake)).toBe("acme/dev-1@acme:home");
    expect(accounts().defaults?.primary).toBe("acme/dev-1@acme:home");
    expect(accounts().defaultsChange).toMatchObject({
      status: "failed",
      error: "Changed on another device. Choose the change again to save.",
    });
  });

  it("a read-back still running when another gateway is here publishes nothing to it", async () => {
    const { client, fake, stamp, accounts } = await models();
    const engine = (
      client as unknown as {
        accounts: { reset(): void; ctx: { update(f: (a: object) => object): void } };
      }
    ).accounts;
    const patch = fake.gateway.handlers["config.patch"]!;
    fake.gateway.handlers["config.patch"] = (params) => {
      const answer = patch(params);
      // The written gateway is retired before the change is read back: what the next one shows
      // is its own.
      engine.reset();
      engine.ctx.update((a) => ({ ...a, defaultsChange: null }));
      return answer;
    };
    await client.setModelDefaults({ primary: "acme/dev-2" }, false, stamp);
    expect(accounts().defaultsChange).toBeNull();
    expect(accounts().defaults?.primary).toBe("acme/dev-1");
  });

  it("a subscriber that stops the client when the read-back lands sees the whole change, and nothing follows", async () => {
    const { client, stamp, accounts } = await models();
    let atStop: unknown;
    let stopped = false;
    const unsubscribe = client.store.subscribe((state) => {
      if (stopped || state.accounts.defaults?.primary !== "acme/dev-2") return;
      // A new target without a reset of the accounts: the change is no longer this screen's.
      stopped = true;
      atStop = state.accounts.defaultsChange;
      client.stop();
    });
    await client.setModelDefaults({ primary: "acme/dev-2" }, false, stamp);
    unsubscribe();
    expect(stopped).toBe(true);
    // The defaults and the change record land in one update; after the stop, nothing more.
    expect(atStop).toMatchObject({ status: "saved", after: { primary: "acme/dev-2" } });
    expect(accounts().defaultsChange).toBe(atStop);
  });

  it("a change whose client stopped while it was saving publishes nothing more", async () => {
    const { client, stamp, accounts } = await models();
    let atStop: unknown;
    let stopped = false;
    const unsubscribe = client.store.subscribe((state) => {
      if (stopped || state.accounts.defaultsChange?.status !== "saving") return;
      stopped = true;
      atStop = state.accounts.defaultsChange;
      client.stop();
    });
    await client.setModelDefaults({ primary: "acme/dev-2" }, false, stamp).catch(() => {});
    unsubscribe();
    expect(stopped).toBe(true);
    expect(accounts().defaultsChange).toBe(atStop);
  });

  it("refuses an account one bot keeps as every bot's model or backup, before anything is sent", async () => {
    const { client, fake, stamp } = await models();
    const engine = (
      client as unknown as {
        accounts: {
          ctx: {
            update(f: (a: { accounts: Array<{ id: string }> }) => object): void;
          };
        };
      }
    ).accounts;
    engine.ctx.update((a) => ({
      ...a,
      accounts: a.accounts.map((each) =>
        each.id === "acme:home" ? { ...each, keptBy: "juniper" } : each,
      ),
    }));
    const before = fake.gateway.calls("config.patch").length;
    await expect(
      client.setModelDefaults({ primary: "acme/dev-2@acme:home" }, false, stamp),
    ).rejects.toThrow("That account is one bot's own, so the other bots can't use it.");
    await expect(
      client.setModelDefaults({}, false, stamp, {
        operation: "add",
        model: "acme/dev-2@acme:home",
      }),
    ).rejects.toThrow("Choose a backup model available to every bot.");
    expect(fake.gateway.calls("config.patch").length).toBe(before);
  });

  it("a change from a connection without admin is refused before anything is read or sent", async () => {
    const fake = withLookup(new AccountsGateway());
    const run = await accountsClient({
      gateway: fake,
      scopes: ["operator.read", "operator.write"],
    });
    const stamp = gatewayStamp(run.client.state.connection);
    await expect(
      run.client.setModelDefaults({ primary: "acme/dev-2" }, false, stamp),
    ).rejects.toThrow("Changing the default model needs admin access.");
    expect(fake.gateway.calls("config.patch")).toHaveLength(0);
  });

  it("the bridge takes the default model and thinking, never a backup list", () => {
    const stamp = { gatewayId: "gateway-a", target: 1 };
    expect(
      parseBridgeCommand({
        type: "setModelDefaults",
        values: { primary: "acme/dev-2@acme:work", thinking: "low" },
        restart: true,
        stamp,
      }),
    ).toEqual({
      type: "setModelDefaults",
      values: { primary: "acme/dev-2@acme:work", thinking: "low" },
      restart: true,
      stamp,
    });
    for (const values of [
      {},
      { workspace: "/x" },
      { primary: "no-slash" },
      { fallbacks: "acme/dev-2" },
      { fallbacks: [] },
      { fallbacks: null },
      { primary: "acme/dev-2", fallbacks: ["acme/dev-3"] },
    ])
      expect(() =>
        parseBridgeCommand({ type: "setModelDefaults", values, restart: false, stamp }),
      ).toThrow();
  });

  it("a held change saves what it holds and takes no new backup edit", async () => {
    const fake = withLookup(new AccountsGateway());
    fake.config.gateway = { reload: { mode: "off" } };
    const run = await accountsClient({ gateway: fake });
    const stamp = gatewayStamp(run.client.state.connection);
    await run.client.setModelDefaults({ primary: "acme/dev-2" }, false, stamp);
    const held = run.accounts().defaultsChange;
    expect(held).toMatchObject({ status: "held", after: { primary: "acme/dev-2" } });
    await expect(
      run.client.setModelDefaults(
        {},
        true,
        stamp,
        { operation: "add", model: "acme/dev-2" },
        held?.id,
      ),
    ).rejects.toThrow("A change waiting to save can't take another backup edit.");
    expect(fake.gateway.calls("config.patch")).toHaveLength(0);
    expect(run.accounts().defaultsChange).toEqual(held);
  });

  it("a backup no account serves stays when another is removed, but can't be added", async () => {
    const fake = withLookup(new AccountsGateway());
    fake.config.agents = {
      ...(fake.config.agents as object),
      defaults: { model: { primary: "acme/dev-1", fallbacks: ["acme/dev-2", "globex/dev-1"] } },
    };
    acmeExpiredForOtto(fake);
    const { client, accounts } = await accountsClient({ gateway: fake });
    const stamp = gatewayStamp(client.state.connection);
    expect(accounts().defaultModelAccounts?.some((id) => id.startsWith("acme:"))).toBe(false);
    // Removing another backup keeps the one already there.
    await client.setModelDefaults({}, false, stamp, { operation: "remove", model: "globex/dev-1" });
    expect(fallbacksOf(fake)).toEqual(["acme/dev-2"]);
    await client.setModelDefaults({}, false, stamp, { operation: "remove", model: "acme/dev-2" });
    expect(fallbacksOf(fake)).toEqual([]);
    const sent = fake.gateway.calls("config.patch").length;
    // Adding it back needs an account every bot can use.
    await expect(
      client.setModelDefaults({}, false, stamp, { operation: "add", model: "acme/dev-2" }),
    ).rejects.toThrow("Choose a backup model available to every bot.");
    expect(fake.gateway.calls("config.patch")).toHaveLength(sent);
  });

  it("a backup added with an account is written with that account", async () => {
    const { client, fake, stamp, accounts } = await models();
    expect(accounts().defaultModelAccounts).toContain("acme:work");
    await client.setModelDefaults({}, false, stamp, {
      operation: "add",
      model: "acme/dev-2@acme:work",
    });
    expect(fallbacksOf(fake)).toEqual(["acme/dev-2@acme:work"]);
    expect(accounts().defaultsChange).toMatchObject({
      status: "saved",
      after: { fallbacks: ["acme/dev-2@acme:work"] },
    });
  });

  it("an accounts read begun before a backup's save leaves the saved list on the screen", async () => {
    // As in CI with many bots: the whole accounts read, its config read first, lands after the
    // save's own read-back, and its config doesn't have the new backup.
    const { client, fake, stamp, accounts } = await models();
    const held = deferred<void>();
    const prefs = fake.gateway.handlers["users.prefs.get"]!;
    fake.gateway.handlers["users.prefs.get"] = (params) => {
      fake.gateway.handlers["users.prefs.get"] = prefs;
      return held.promise.then(() => prefs(params));
    };
    const reads = fake.gateway.calls("config.get").length;
    const reading = client.refreshAccounts();
    await expect.poll(() => fake.gateway.calls("config.get").length).toBeGreaterThan(reads);
    await client.setModelDefaults({}, false, stamp, { operation: "add", model: "acme/dev-2" });
    expect(accounts().defaults?.fallbacks).toEqual(["acme/dev-2"]);
    held.resolve();
    await reading;
    expect(accounts().defaultsChange?.status).toBe("saved");
    expect(accounts().defaults?.fallbacks).toEqual(["acme/dev-2"]);
    expect(accounts().defaultModel).toBe("acme/dev-1");
    // The next accounts read, begun after the save, is the screen's again.
    await client.refreshAccounts();
    expect(accounts().defaults?.fallbacks).toEqual(["acme/dev-2"]);
  });

  it("a read-back that finds more than 16 backups says its list was cut", () => {
    const found = Array.from({ length: 20 }, (_, i) => `acme/dev-${i + 1}`);
    const kept = enforceState({
      ...initialState,
      accounts: {
        ...initialState.accounts,
        defaultsChange: {
          id: "change-1",
          status: "changedSince",
          before: { fallbacks: [] },
          after: { fallbacks: ["acme/dev-2"] },
          current: { fallbacks: found },
          restart: false,
          putBack: false,
          error: null,
          at: 1,
          gatewayId: "gateway-a",
        },
      },
    });
    expect(kept.accounts.defaultsChange?.current?.fallbacks).toEqual(found.slice(-16));
    expect(kept.accounts.defaultsChange?.cut).toEqual(["current.fallbacks[4<]"]);
    expect(kept.accounts.defaultsChange?.after).toEqual({ fallbacks: ["acme/dev-2"] });
  });

  it("a Put back command names the change it puts back", () => {
    const stamp = { gatewayId: "gateway-a", target: 1 };
    // @ts-expect-error: `changeId` is required, so a caller names the saved change.
    const unnamed: BridgeCommand = { type: "putBackModelDefaults", stamp };
    expect(() => parseBridgeCommand(unnamed)).toThrow("invalid change id");
    const named: BridgeCommand = { type: "putBackModelDefaults", stamp, changeId: "change-1" };
    expect(parseBridgeCommand(named)).toEqual({ ...named, restart: false });
  });

  it("a refused save's re-read shows its values though another change has the line now", async () => {
    const { client, fake, stamp, accounts } = await models();
    const patch = fake.gateway.handlers["config.patch"]!;
    const get = fake.gateway.handlers["config.get"]!;
    const reading = deferred<void>();
    const answer = deferred<void>();
    const sending = deferred<void>();
    const send = deferred<void>();
    fake.gateway.handlers["config.patch"] = () => {
      // Another device wrote since this save's read: its hash is stale.
      (fake.config.agents as { defaults: Record<string, unknown> }).defaults.model = {
        primary: "acme/dev-3",
      };
      fake.revision += 1;
      // The refused save's re-read is out while another save takes the line.
      fake.gateway.handlers["config.get"] = async (params) => {
        fake.gateway.handlers["config.get"] = get;
        const read = get(params);
        reading.resolve();
        await answer.promise;
        return read;
      };
      fake.gateway.handlers["config.patch"] = async (params) => {
        fake.gateway.handlers["config.patch"] = patch;
        sending.resolve();
        await send.promise;
        return patch(params);
      };
      throw new GatewayError({
        code: "INVALID_REQUEST",
        message: "config changed since last load; re-run config.get and retry",
      });
    };
    const refused = expect(
      client.setModelDefaults({ primary: "acme/dev-2" }, false, stamp),
    ).rejects.toThrow();
    await reading.promise;
    const other = client.setModelDefaults({ primary: "acme/dev-1@acme:home" }, false, stamp);
    try {
      await sending.promise;
      const line = accounts().defaultsChange;
      expect(line?.status).toBe("saving");
      answer.resolve();
      await refused;
      // The newest read shown is the re-read: its values, and the other change keeps its line.
      expect(accounts().defaults?.primary).toBe("acme/dev-3");
      expect(accounts().defaultModel).toBe("acme/dev-3");
      expect(accounts().defaultsChange).toEqual(line);
    } finally {
      answer.resolve();
      send.resolve();
      await other;
    }
  });

  it("a save whose read-back read is older than a refresh says what the refresh shows", async () => {
    const { client, fake, stamp, accounts } = await models();
    const patch = fake.gateway.handlers["config.patch"]!;
    const get = fake.gateway.handlers["config.get"]!;
    const started = deferred<void>();
    const release = deferred<void>();
    fake.gateway.handlers["config.patch"] = (params) => {
      fake.gateway.handlers["config.patch"] = patch;
      const response = patch(params);
      fake.gateway.handlers["config.get"] = async (params) => {
        fake.gateway.handlers["config.get"] = get;
        const read = get(params);
        started.resolve();
        await release.promise;
        return read;
      };
      return response;
    };
    const saving = client.setModelDefaults({ primary: "acme/dev-2" }, false, stamp);
    await started.promise;
    try {
      (fake.config.agents as { defaults: Record<string, unknown> }).defaults.model = {
        primary: "acme/dev-3",
      };
      fake.revision += 1;
      await client.refreshAccounts();
      release.resolve();
      await saving;
      // The read that found this save's value is older than the one shown: the line doesn't say
      // "now acme/dev-2" beside acme/dev-3, nor offer to put it back.
      expect(accounts().defaults?.primary).toBe("acme/dev-3");
      expect(accounts().defaultsChange).toMatchObject({
        status: "changedSince",
        current: { primary: "acme/dev-3" },
      });
    } finally {
      release.resolve();
      await saving;
    }
  });

  it("saved but not applied isn't said once a newer read is on screen", async () => {
    const fake = withLookup(new AccountsGateway());
    fake.config.gateway = { reload: { mode: "off" } };
    const run = await accountsClient({ gateway: fake });
    (
      run.client as unknown as { accounts: { ctx: { restartWaitMs?: number } } }
    ).accounts.ctx.restartWaitMs = 50;
    const stamp = gatewayStamp(run.client.state.connection);
    const get = fake.gateway.handlers["config.get"]!;
    const patch = fake.gateway.handlers["config.patch"]!;
    const applied = fake.revision;
    const notApplied = (params: unknown) => ({
      ...(get(params) as object),
      appliedConfigHash: `r${applied}`,
    });
    fake.gateway.handlers["config.get"] = notApplied;
    const readBack = deferred<void>();
    fake.gateway.handlers["config.patch"] = (params) => {
      fake.gateway.handlers["config.patch"] = patch;
      const response = patch(params);
      // The read-back's first read finds it saved and not applied.
      fake.gateway.handlers["config.get"] = (params) => {
        fake.gateway.handlers["config.get"] = get;
        const read = notApplied(params);
        readBack.resolve();
        return read;
      };
      return response;
    };
    const saving = run.client.setModelDefaults({ primary: "acme/dev-2" }, true, stamp);
    await readBack.promise;
    // A refresh shows a newer read before the wait ends: "not applied" would describe an older one.
    await run.client.refreshAccounts();
    await saving;
    expect(run.accounts().defaults?.primary).toBe("acme/dev-2");
    expect(run.accounts().defaultsChange?.status).toBe("unconfirmed");
  });

  it("reads where an indirect backup list comes from, and keeps it through a save", async () => {
    const model = { primary: "acme/dev-1", fallbacks: ["acme/dev-2"] };
    const cases: Array<[unknown, unknown]> = [
      [{ $include: "openclaw.base.json5" }, { kind: "file", from: "openclaw.base.json5" }],
      [
        { agents: { $include: ["agents.json5", "more.json5"] } },
        { kind: "file", from: "agents.json5, more.json5" },
      ],
      [
        { agents: { defaults: { $include: "defaults.json5" } } },
        { kind: "file", from: "defaults.json5" },
      ],
      [
        { agents: { defaults: { model: { $include: "model.json5" } } } },
        { kind: "file", from: "model.json5" },
      ],
      [
        {
          agents: {
            defaults: { model: { primary: "acme/dev-1", fallbacks: { $include: "b.json5" } } },
          },
        },
        { kind: "file", from: "b.json5" },
      ],
      [
        { agents: { defaults: { model: { primary: "acme/dev-1", fallbacks: "${BACKUP_LIST}" } } } },
        { kind: "variable", from: "BACKUP_LIST" },
      ],
      [{ agents: { defaults: { model } } }, undefined],
    ];
    for (const [parsed, from] of cases) {
      const fake = withLookup(new AccountsGateway());
      fake.config.agents = { ...(fake.config.agents as object), defaults: { model } };
      const get = fake.gateway.handlers["config.get"]!;
      fake.gateway.handlers["config.get"] = (params) => ({ ...(get(params) as object), parsed });
      const { client, accounts } = await accountsClient({ gateway: fake });
      expect(accounts().defaults?.backupsFrom).toEqual(from);
      expect(accounts().defaults?.fallbacks).toEqual(["acme/dev-2"]);
      if (from === undefined) continue;
      // A save of the default model reads back with where the list comes from still said.
      await client.setModelDefaults(
        { primary: "acme/dev-1@acme:home" },
        false,
        gatewayStamp(client.state.connection),
      );
      expect(accounts().defaults?.primary).toBe("acme/dev-1@acme:home");
      expect(accounts().defaults?.backupsFrom).toEqual(from);
    }
  });

  it("an included list's card names the file alone, never its path, a redaction or a credential", async () => {
    const at = (path: string) => ({
      agents: { defaults: { model: { primary: "acme/dev-1", fallbacks: { $include: path } } } },
    });
    // A path in a home folder, built here so no such path is written in the repository.
    const home = ["", "Users", "pat", "openclaw", "backups.json5"].join("/");
    const cases: Array<[string, string | null]> = [
      [home, "backups.json5"],
      ["~/openclaw/backups.json5", "backups.json5"],
      ["..\\shared\\team-backups.json5", "team-backups.json5"],
      ["shared/", null],
      ["__OPENCLAW_REDACTED__", null],
      ["shared/__OPENCLAW_REDACTED__.json5", null],
      ["shared/back<ups>.json5", null],
      // The fake client holds the made-up credential `device-token`.
      ["shared/backups-device-token.json5", null],
    ];
    for (const [path, from] of cases) {
      const fake = withLookup(new AccountsGateway());
      fake.config.agents = {
        ...(fake.config.agents as object),
        defaults: { model: { primary: "acme/dev-1", fallbacks: ["acme/dev-2"] } },
      };
      const get = fake.gateway.handlers["config.get"]!;
      fake.gateway.handlers["config.get"] = (params) => ({
        ...(get(params) as object),
        parsed: at(path),
      });
      const { accounts } = await accountsClient({ gateway: fake });
      expect(accounts().defaults?.backupsFrom, path).toEqual({ kind: "file", from });
      expect(JSON.stringify(accounts().defaults)).not.toContain("device-token");
      expect(JSON.stringify(accounts().defaults)).not.toContain("pat");
    }
  });

  it("a list written out at its own place stays editable whatever an enclosing level includes", async () => {
    for (const parsed of [
      {
        $include: "base.json5",
        agents: { defaults: { model: { primary: "acme/dev-1", fallbacks: ["acme/dev-2"] } } },
      },
      {
        agents: {
          defaults: {
            $include: "defaults.json5",
            model: { primary: "acme/dev-1", fallbacks: ["acme/dev-2"] },
          },
        },
      },
    ]) {
      const fake = withLookup(new AccountsGateway());
      fake.config.agents = {
        ...(fake.config.agents as object),
        defaults: { model: { primary: "acme/dev-1", fallbacks: ["acme/dev-2"] } },
      };
      const get = fake.gateway.handlers["config.get"]!;
      fake.gateway.handlers["config.get"] = (params) => ({ ...(get(params) as object), parsed });
      const { client, accounts } = await accountsClient({ gateway: fake });
      expect(accounts().defaults?.backupsFrom).toBeUndefined();
      await client.setModelDefaults({}, false, gatewayStamp(client.state.connection), {
        operation: "remove",
        model: "acme/dev-2",
      });
      expect(fake.gateway.calls("config.patch")).toHaveLength(1);
      expect(fallbacksOf(fake)).toEqual([]);
    }
  });

  it("a refused save's re-read that OpenClaw finds invalid shows nothing, and the last defaults stay", async () => {
    const { client, fake, stamp, accounts } = await models();
    const get = fake.gateway.handlers["config.get"]!;
    const patch = fake.gateway.handlers["config.patch"]!;
    fake.gateway.handlers["config.patch"] = () => {
      fake.gateway.handlers["config.patch"] = patch;
      // The settings became invalid since this save's read: OpenClaw's own shape for that.
      fake.gateway.handlers["config.get"] = () => {
        fake.gateway.handlers["config.get"] = get;
        return { valid: false, config: {}, parsed: null, hash: "h-invalid" };
      };
      throw new GatewayError({
        code: "INVALID_REQUEST",
        message: "config changed since last load; re-run config.get and retry",
      });
    };
    await expect(
      client.setModelDefaults({ primary: "acme/dev-2" }, false, stamp),
    ).rejects.toThrow();
    expect(accounts().defaults?.primary).toBe("acme/dev-1");
    expect(accounts().defaultModel).toBe("acme/dev-1");
    expect(accounts().defaultsChange?.status).toBe("failed");
  });

  it("a press that finds the list has become a variable's shows it read-only at once", async () => {
    const { client, fake, stamp, accounts } = await models();
    (fake.config.agents as { defaults: Record<string, unknown> }).defaults.model = {
      primary: "acme/dev-1",
      fallbacks: ["acme/dev-2"],
    };
    fake.revision += 1;
    await client.refreshAccounts();
    expect(accounts().defaults?.backupsFrom).toBeUndefined();
    const get = fake.gateway.handlers["config.get"]!;
    fake.gateway.handlers["config.get"] = (params) => ({
      ...(get(params) as object),
      parsed: { agents: { defaults: { model: { primary: "acme/dev-1", fallbacks: "${LIST}" } } } },
    });
    await expect(
      client.setModelDefaults({}, false, stamp, { operation: "remove", model: "acme/dev-2" }),
    ).rejects.toThrow("OpenClaw supplies the backup list indirectly.");
    expect(fake.gateway.calls("config.patch")).toHaveLength(0);
    expect(accounts().defaults?.backupsFrom).toEqual({ kind: "variable", from: "LIST" });
  });

  it("a held backup removal ends when a refresh shows the list is a file's, and nothing is sent", async () => {
    const fake = withLookup(new AccountsGateway());
    fake.config.gateway = { reload: { mode: "off" } };
    fake.config.agents = {
      ...(fake.config.agents as object),
      defaults: { model: { primary: "acme/dev-1", fallbacks: ["acme/dev-2"] } },
    };
    const { client, accounts } = await accountsClient({ gateway: fake });
    const stamp = gatewayStamp(client.state.connection);
    await client.setModelDefaults({}, false, stamp, { operation: "remove", model: "acme/dev-2" });
    expect(accounts().defaultsChange?.status).toBe("held");
    const get = fake.gateway.handlers["config.get"]!;
    fake.gateway.handlers["config.get"] = (params) => ({
      ...(get(params) as object),
      parsed: {
        gateway: { reload: { mode: "off" } },
        agents: {
          defaults: { model: { primary: "acme/dev-1", fallbacks: { $include: "b.json5" } } },
        },
      },
    });
    fake.revision += 1;
    await client.refreshAccounts();
    expect(accounts().defaults?.backupsFrom).toEqual({ kind: "file", from: "b.json5" });
    // No held change is left to offer Save and restart for.
    expect(accounts().defaultsChange).toBeNull();
    expect(fake.gateway.calls("config.patch")).toHaveLength(0);
  });
});

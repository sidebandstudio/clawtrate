// The accounts engine (accounts.ts, accounts-engine.ts; bots.md sections 3 to
// 11): the accounts as each bot sees them, the three account states and the
// evidence for a lock, the strict setting and its report, each sign-in kind
// through each ending, the read after a sign-in, the bounds, and a typed key
// leaving no trace.

import { sha256Hex, utf8Bytes } from "../src/bytes.ts";
import { withSection } from "../src/guides.ts";
import { describe, expect, it, vi } from "vitest";
import {
  ACCOUNTS,
  accountWord,
  enforceState,
  evaluateOrder,
  initialState,
  labelProblem,
  lockCommand,
  MAX_ACCOUNTS,
  MAX_CATALOG_MODELS,
  MAX_PROVIDER_MODELS,
  MAX_SECRET_CHARS,
  parseModelRef,
  orderNeedsStoppedGateway,
  readBotView,
  retainedOrder,
  stoppedGatewaySteps,
  unlockCommand,
  unreadEvidence,
  withoutSecret,
  worstCase,
  type ClawtrateState,
} from "../src/index.ts";
import { createBridgeSession, parseBridgeCommand } from "../src/bridge.ts";
import { gatewayStamp, type ReadStamp } from "../src/types.ts";
import { CLIENT_OWNERS } from "../src/owners.ts";
import { ClawtrateClient } from "../src/client.ts";
import { ADMIN_SCOPES, INTERACTIVE_SCOPES, READ_SCOPES } from "../src/scopes.ts";
import { ACCOUNTS_READ_CUT_OFF, AccountsEngine, identityFile } from "../src/accounts-engine.ts";
import {
  FIRST_BOT_PROBE_MS,
  initialAccountsState,
  mergeAccounts,
  modelIdProblem,
  type AccountsState,
} from "../src/accounts.ts";
import { AccountsGateway, accountsClient, CHOICES, IDENTITY_TEMPLATE } from "./accounts-fake.ts";
import { FAST, stampOn, URL_A } from "./client-harness.ts";
import type { helloOk } from "./fake-gateway.ts";
import {
  deferred,
  GatewayError,
  memoryStorage,
  sleep,
  testHost,
  tokenKey,
  until,
} from "./fake-gateway.ts";
import { GatewayProtocolRequestError } from "@openclaw/gateway-client/browser";
import { readAgain, SUPERSEDED_TRIES } from "../src/read-again.ts";

const binding = (state: ClawtrateState["accounts"], botId: string) =>
  state.bindings.find((each) => each.botId === botId)!;

describe("a model id", () => {
  it("F-533: the field's rule and the bridge's are one: an id one refuses, the other refuses", () => {
    const ids = [
      "gpt-6.2-sol",
      "",
      "gpt\u007f9",
      "gpt\u00019",
      "gpt 9",
      "gpt-9@acme:work",
      "x".repeat(513),
    ];
    for (const model of ids) {
      const refused = (() => {
        try {
          parseBridgeCommand({
            type: "setBotModel",
            botId: "otto",
            model,
            effort: null,
            stamp: { gatewayId: "gateway-a", target: 4 },
          });
          return false;
        } catch {
          return true;
        }
      })();
      expect(refused, JSON.stringify(model)).toBe(modelIdProblem(model) !== null);
    }
    expect(modelIdProblem("gpt\u007f9")).toBe("control");
    expect(modelIdProblem("gpt-6.2-sol")).toBeNull();
  });
});

describe("the Model menu's lists", () => {
  const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 20));

  it("F-478: account choices and bindings are published while the default bot's model list is held", async () => {
    const fake = new AccountsGateway();
    const held = deferred<void>();
    fake.holdPicker = held.promise;
    const { client, accounts } = await accountsClient({ gateway: fake, read: false });
    const loading = client.refreshAccounts();
    await until(() => accounts().status === "ready");
    expect(accounts().accounts.map((a) => a.id)).toContain("acme:work");
    expect(accounts().bindings.length).toBeGreaterThan(0);
    expect(accounts().models).toEqual([]);
    expect(accounts().modelsStatus).toBe("loading");
    held.resolve();
    await loading;
    expect(accounts().models.map((m) => m.id)).toEqual(["dev-1", "dev-2", "dev-1"]);
    expect(accounts().modelsStatus).toBe("ready");
    client.stop();
  });

  it("F-504: a failed model list has an error state after the accounts read back", async () => {
    const gateway = new AccountsGateway();
    gateway.pickerCatalog = () => {
      throw new GatewayError({ code: "UNAVAILABLE", message: "No catalogue" });
    };
    const { client, accounts } = await accountsClient({ gateway });
    expect(accounts().status).toBe("ready");
    expect(accounts().modelsStatus).toBe("error");
    client.stop();
  });

  it("F-478: the next account read waits for the model list, so the two never overlap", async () => {
    const fake = new AccountsGateway();
    const held = deferred<void>();
    fake.holdPicker = held.promise;
    const { client, accounts } = await accountsClient({ gateway: fake, read: false });
    const first = client.refreshAccounts();
    await until(() => accounts().status === "ready");
    const configReads = () => fake.gateway.calls("config.get").length;
    const before = configReads();
    const second = client.refreshAccounts();
    await settle();
    // The accounts are shown, and the next read hasn't begun while the list is out.
    expect(configReads()).toBe(before);
    held.resolve();
    await Promise.all([first, second]);
    expect(configReads()).toBe(before + 1);
    expect(accounts().models.length).toBeGreaterThan(0);
  });

  it("F-478: the model list is asked only after the account reads have answered", async () => {
    const fake = new AccountsGateway();
    const log: string[] = [];
    for (const method of ["config.get", "models.authStatus", "users.prefs.get", "models.list"]) {
      const handler = fake.gateway.handlers[method]!;
      fake.gateway.handlers[method] = (params) => {
        log.push(method);
        const answer = handler(params);
        log.push(`${method} answered`);
        return answer;
      };
    }
    const { client } = await accountsClient({ gateway: fake });
    const asked = log.indexOf("models.list");
    expect(asked).toBeGreaterThan(log.lastIndexOf("models.authStatus answered"));
    expect(asked).toBeGreaterThan(log.indexOf("config.get answered"));
    expect(asked).toBeGreaterThan(log.indexOf("users.prefs.get answered"));
    client.stop();
  });

  it("F-478: a picker longer than kept says, for each provider it cut, how many the gateway listed", async () => {
    const fake = new AccountsGateway();
    const rows = (provider: string, n: number) =>
      Array.from({ length: n }, (_, i) => ({ id: `m-${i}`, provider, available: true }));
    fake.pickerCatalog = () => ({ models: [...rows("acme", 100), ...rows("globex", 40)] });
    const { client, accounts } = await accountsClient({ gateway: fake });
    await until(() => accounts().models.length > 0);
    expect(accounts().models).toHaveLength(MAX_CATALOG_MODELS);
    expect(accounts().modelsCut).toEqual([{ provider: "globex", total: 40 }]);
    client.stop();
  });

  it("F-504: setup finds an account provider's model beyond the ordinary picker bound", async () => {
    const fake = new AccountsGateway();
    fake.pickerCatalog = () => ({
      models: [
        ...Array.from({ length: MAX_CATALOG_MODELS }, (_, i) => ({
          id: `m-${i}`,
          provider: "another-provider",
        })),
        { id: "late", provider: "acme" },
      ],
    });
    const { client, accounts } = await accountsClient({ gateway: fake });
    expect(accounts().models.some((model) => model.provider === "acme")).toBe(false);
    expect(accounts().firstBotModels).toContainEqual({ provider: "acme", model: "late" });
    client.stop();
  });

  it("F-478: View more reads the provider's full list for the default bot each time, and keeps nothing", async () => {
    const { client, fake, accounts } = await accountsClient();
    // The account read asks for the picker alone.
    expect(fake.gateway.calls("models.list")).toEqual([{ agentId: "main" }]);
    const before = JSON.stringify(accounts());
    const list = await client.loadModelCatalog("acme");
    expect(list).toEqual({
      status: "ready",
      // Only what the menu uses of each row, and the rows the picker lacks first.
      models: [
        { id: "dev-3", levels: [], defaultLevel: null },
        { id: "dev-1", levels: ["low"], defaultLevel: null },
        { id: "dev-2", levels: [], defaultLevel: null },
      ],
      total: 3,
      partial: false,
    });
    // Nothing of it is in the state, and asking again reads again.
    expect(JSON.stringify(accounts())).toBe(before);
    await client.loadModelCatalog("acme");
    expect(fake.gateway.calls("models.list").slice(1)).toEqual([
      { agentId: "main", view: "all", provider: "acme" },
      { agentId: "main", view: "all", provider: "acme" },
    ]);
    client.stop();
  });

  it("F-478: a refused full list is unsupported, a failed one says why, and a partial one says so", async () => {
    const fake = new AccountsGateway();
    const { client } = await accountsClient({ gateway: fake });
    fake.failFull = { code: "INVALID_REQUEST", message: "invalid models.list params" };
    expect(await client.loadModelCatalog("acme")).toEqual({
      status: "unsupported",
      error: "invalid models.list params",
    });
    fake.failFull = { code: "UNAVAILABLE", message: "catalogue busy" };
    expect(await client.loadModelCatalog("acme")).toEqual({
      status: "error",
      error: "catalogue busy",
    });
    fake.failFull = null;
    fake.fullMarkers = { pendingProviders: ["acme"] };
    expect(await client.loadModelCatalog("acme")).toMatchObject({ status: "ready", partial: true });
    fake.fullMarkers = { refreshFailed: true };
    expect(await client.loadModelCatalog("acme")).toMatchObject({ status: "ready", partial: true });
    fake.fullMarkers = { pendingProviders: ["globex"] };
    expect(await client.loadModelCatalog("acme")).toMatchObject({
      status: "ready",
      partial: false,
    });
    client.stop();
  });

  /** The engine alone on the fake gateway, so a test can reset it while a read is answered. */
  function engineOn(
    fake: AccountsGateway,
    options: {
      connected?: () => boolean;
      readAgain?: <T>(read: () => Promise<T>, current: () => boolean) => Promise<T>;
      readStamp?: () => ReadStamp;
    } = {},
  ) {
    let state: AccountsState = initialAccountsState;
    const engine = new AccountsEngine({
      request: (method, params) =>
        Promise.resolve().then(() => fake.gateway.handlers[method]!(params)),
      readAgain: options.readAgain ?? ((read) => read()),
      supersededAgain: (read) => read(),
      get: () => state,
      update: (change) => {
        state = change(state);
      },
      bots: () => [
        { id: "main", name: "main", isDefault: true, avatarUrl: null },
        { id: "otto", name: "otto", isDefault: false, avatarUrl: null },
      ],
      connected: options.connected ?? (() => true),
      admin: () => true,
      offers: () => false,
      refreshBots: () => Promise.resolve(),
      gateway: () => Promise.resolve("gateway-a"),
      gatewayNow: () => "gateway-a",
      readStamp:
        options.readStamp ?? (() => ({ gatewayId: "gateway-a", target: 1, connectedAt: 1 })),
      target: () => 0,
      createMainTask: () => Promise.resolve(),
      now: () => 0,
      randomId: () => "id",
      log: () => {},
    });
    // Another gateway: the engine is reset and the state starts empty, as the client does.
    const switchGateway = () => {
      engine.reset();
      state = initialAccountsState;
    };
    return { engine, state: () => state, switchGateway };
  }
  const nothingPublished = (state: AccountsState) =>
    expect([state.accounts, state.models, state.modelsCut]).toEqual([[], [], []]);

  it.each([
    ["no identity on the same connection", null, null, 1, "connected"],
    ["an identity named only once the read is under way", null, "gateway-a", 1, "connected"],
    ["another identity on the same connection", "gateway-a", "gateway-b", 1, "checking"],
    ["no identity, on a later connection", null, null, 2, "checking"],
  ] as const)(
    "the read after a sign-in, with %s, ends it only on the same gateway",
    async (_, from, to, connectedAt, stage) => {
      const fake = new AccountsGateway();
      let stamp: ReadStamp = { gatewayId: from, target: 1, connectedAt: 1 };
      const { engine, state } = engineOn(fake, { readStamp: () => stamp });
      await engine.load();
      await engine.startSignIn(CHOICES.device, null);
      // The read after it is held while the gateway's identity, or the connection, changes.
      const status = fake.gateway.handlers["models.authStatus"]!;
      const { promise: held, resolve: release } = Promise.withResolvers<void>();
      let reading = false;
      fake.gateway.handlers["models.authStatus"] = (params) => {
        reading = true;
        return held.then(() => status(params));
      };
      fake.answerDevice();
      await until(() => reading);
      stamp = { gatewayId: to, target: 1, connectedAt };
      release();
      if (stage === "connected") await until(() => state().signIn?.stage === "connected");
      else await new Promise<void>((resolve) => setTimeout(resolve, 20));
      expect(state().signIn).toMatchObject(
        stage === "connected"
          ? { stage, result: { added: ["acme:travel"] } }
          : { stage, result: null },
      );
    },
  );

  it("F-504: after a reconnect, an interrupted sign-in rechecks an earlier failed account read", async () => {
    const fake = new AccountsGateway();
    const status = fake.gateway.handlers["models.authStatus"]!;
    const { engine, state } = engineOn(fake);
    await engine.load();
    await engine.startSignIn(CHOICES.device, null);
    engine.onClose();
    fake.gateway.handlers["models.authStatus"] = () => {
      throw new Error("The gateway did not answer the account read");
    };
    engine.onHello();
    await until(() => state().signIn?.result?.readFailed === true && state().status === "error");
    fake.gateway.handlers["models.authStatus"] = status;
    fake.shared.push({ id: "acme:recovered", provider: "acme", type: "oauth" });
    engine.onHello();
    await until(() => state().signIn?.result?.added.includes("acme:recovered") === true);
    expect(state().signIn).toMatchObject({
      stage: "ended",
      result: { added: ["acme:recovered"], landed: "shared", readFailed: false },
    });
  });

  it.each([
    ["models.authLogin", "The gateway didn’t confirm that the sign-in started."],
    ["wizard.next", "The gateway didn’t confirm that the sign-in finished."],
  ])(
    "F-504: a lost answer to %s is uncertain and checks the accounts again",
    async (method, words) => {
      const fake = new AccountsGateway();
      fake.gateway.handlers[method] = () => {
        throw new Error("gateway request timed out");
      };
      const { engine, state } = engineOn(fake);
      await engine.load();
      await engine.startSignIn(CHOICES.device, null);
      expect(state().signIn).toMatchObject({
        stage: "ended",
        error: words,
        result: { added: [], readFailed: false },
      });
    },
  );

  it("F-478: an account read answered after a gateway switch publishes nothing, and its preferences never reach the next gateway", async () => {
    const fake = new AccountsGateway();
    // The old gateway's record says Clawtrate set an account for otto.
    fake.prefs["clawtrate.bot-account.otto"] = { mode: "account", account: "acme:work" };
    const held = deferred<void>();
    const prefs = fake.gateway.handlers["users.prefs.get"]!;
    fake.gateway.handlers["users.prefs.get"] = (params) => held.promise.then(() => prefs(params));
    const { engine, state, switchGateway } = engineOn(fake);
    const loading = engine.load();
    await settle();
    switchGateway();
    const answered = prefs({});
    held.resolve();
    await loading;
    await settle();
    nothingPublished(state());
    // The next gateway has its own otto, on a model with no account, and no record of one.
    fake.gateway.handlers["users.prefs.get"] = () => ({ status: "ok", entries: {} });
    expect(answered).toBeTruthy();
    const entries = (fake.config.agents as { entries: Record<string, Record<string, unknown>> })
      .entries;
    entries.otto!.model = { primary: "acme/dev-1", fallbacks: [] };
    await engine.load();
    expect(state().bindings.find((b) => b.botId === "otto")).toMatchObject({ suffixLost: false });
  });

  it("#592: a settings read whose connection closes while it waits to be asked again asks nothing more, and publishes none of that connection's words", async () => {
    const fake = new AccountsGateway();
    let connected = true;
    let asked = 0;
    const config = fake.gateway.handlers["config.get"]!;
    fake.gateway.handlers["config.get"] = (params) => {
      asked += 1;
      if (asked === 1)
        throw new GatewayProtocolRequestError({
          code: "UNAVAILABLE",
          message: "busy reading clawtrate-dev-key.acme.work",
        });
      return config(params);
    };
    const { engine, state } = engineOn(fake, {
      connected: () => connected,
      readAgain: (read, current) => readAgain(read, current, { firstMs: 40 }),
    });
    const loading = engine.load();
    await until(() => asked === 1);
    connected = false;
    await loading;
    await sleep(80);
    expect(asked).toBe(1);
    // Not left loading, and nothing the gateway said is shown.
    expect(state()).toMatchObject({ status: "error", error: ACCOUNTS_READ_CUT_OFF });
    expect(JSON.stringify(state())).not.toContain("clawtrate-dev-key");
  });

  it("F-592: a load cut off after one bot's reading was shown leaves that reading, not a failure", async () => {
    const fake = new AccountsGateway();
    let connected = true;
    const { engine, state } = engineOn(fake, { connected: () => connected });
    await engine.load();
    const status = fake.gateway.handlers["models.authStatus"]!;
    const held = deferred<void>();
    fake.gateway.handlers["models.authStatus"] = async (params) => {
      if ((params as { agentId: string }).agentId !== "main") return status(params);
      await held.promise;
      throw new Error("connection closed");
    };
    const otto = () => state().bindings.find((b) => b.botId === "otto")!.evidence;
    const first = otto().readSeq ?? 0;
    const loading = engine.load();
    await until(() => (otto().readSeq ?? 0) > first);
    connected = false;
    held.resolve();
    await loading;
    const main = state().bindings.find((b) => b.botId === "main")!.evidence;
    expect(main).toMatchObject({ status: "failed", error: ACCOUNTS_READ_CUT_OFF });
    expect(otto()).toMatchObject({ error: null, attemptSeq: otto().readSeq });
    expect(otto().status).not.toBe("failed");
  });

  it("F-592: a first load that a bot's read fails publishes no bot's reading before the accounts are read", async () => {
    const fake = new AccountsGateway();
    const { engine, state } = engineOn(fake);
    const status = fake.gateway.handlers["models.authStatus"]!;
    fake.gateway.handlers["models.authStatus"] = async (params) => {
      if ((params as { agentId: string }).agentId === "main") throw new Error("not now");
      return status(params);
    };
    // Otto's reading isn't shown without its gateway's accounts: Clear order and Unlock aren't
    // offered from it, so no press can be stamped as a gateway that answers later.
    await engine.load().catch(() => {});
    expect(state().bindings.find((b) => b.botId === "otto")).toBeUndefined();
  });

  it("F-478: the default bot's model list answered after a gateway switch publishes nothing", async () => {
    const fake = new AccountsGateway();
    const held = deferred<void>();
    fake.holdPicker = held.promise;
    const { engine, state, switchGateway } = engineOn(fake);
    const loading = engine.load();
    await until(() => state().accounts.length > 0);
    switchGateway();
    held.resolve();
    await loading;
    nothingPublished(state());
  });

  it("F-478: a provider's full list answered after a gateway switch is refused, not given", async () => {
    const fake = new AccountsGateway();
    const held = deferred<void>();
    fake.holdFull = held.promise;
    const { engine, state, switchGateway } = engineOn(fake);
    const reading = engine.readModelList("acme");
    await settle();
    switchGateway();
    held.resolve();
    await expect(reading).rejects.toThrow(/gateway changed/);
    nothingPublished(state());
  });

  it("F-034 F-478: Create waits for the picker read under way before it writes anything", async () => {
    const fake = new AccountsGateway();
    const held = deferred<void>();
    fake.holdPicker = held.promise;
    const { client, accounts } = await accountsClient({ gateway: fake, read: false });
    const loading = client.refreshAccounts();
    await until(() => accounts().status === "ready");
    const creating = client.createBot({
      name: "Early",
      account: null,
      provider: "acme",
      model: "dev-1",
      effort: null,
      avatar: null,
    });
    await settle();
    expect(fake.gateway.calls("agents.create")).toEqual([]);
    held.resolve();
    await loading;
    await creating.catch(() => {});
    expect(fake.gateway.calls("agents.create")).toHaveLength(1);
    client.stop();
  });

  it("F-478: a full list longer than kept keeps its bound and says how many it had", async () => {
    const fake = new AccountsGateway();
    fake.fullCatalog = {
      acme: Array.from({ length: 1500 }, (_, i) => ({ id: `m-${i}`, provider: "acme" })),
    };
    const { client } = await accountsClient({ gateway: fake });
    const list = await client.loadModelCatalog("acme");
    expect(list.status === "ready" && [list.models.length, list.total]).toEqual([
      MAX_PROVIDER_MODELS,
      1500,
    ]);
    client.stop();
  });

  it("F-478: a viewer that can receive less gets fewer of the models and the same total", async () => {
    const fake = new AccountsGateway();
    fake.fullCatalog = {
      acme: Array.from({ length: 1000 }, (_, i) => ({ id: `model-${i}`, provider: "acme" })),
    };
    const { client } = await accountsClient({ gateway: fake });
    const viewer = createBridgeSession(client, { maxResultChars: 20_000 });
    const list = await viewer.apply({ type: "loadModelCatalog", provider: "acme" });
    expect(JSON.stringify(list).length).toBeLessThanOrEqual(20_000);
    expect(list.status === "ready" && list.models.length).toBeGreaterThan(0);
    expect(list.status === "ready" && list.models.length).toBeLessThan(1000);
    expect(list.status === "ready" && list.total).toBe(1000);
    client.stop();
  });
});

describe("the accounts as each bot sees them", () => {
  it("F-504: with no listed bots, setup reads the gateway's accounts and models without inventing a bot id", async () => {
    const fake = new AccountsGateway();
    fake.bots = [];
    fake.own.main = fake.shared;
    fake.shared = [];
    fake.gateway.handlers["models.authStatus"] = (params) => {
      expect(params).toEqual({ refresh: true });
      return fake.status("main");
    };
    const { client, accounts } = await accountsClient({ gateway: fake });
    expect(fake.gateway.calls("models.authStatus")).toEqual([{ refresh: true }]);
    expect(fake.gateway.calls("models.list")).toEqual([{}]);
    expect(accounts().accounts.find((account) => account.id === "acme:work")?.keptBy).toBeNull();
    expect(accounts().firstBotModels).toContainEqual({ provider: "acme", model: "dev-1" });
    expect(accounts().bindings).toEqual([]);
    client.stop();
  });

  it("reads every bot's refreshed view, and tells shared accounts from those one bot keeps", async () => {
    const { client, fake, accounts } = await accountsClient();
    const views = fake.gateway.calls("models.authStatus") as Array<{
      agentId: string;
      refresh?: boolean;
    }>;
    // Sharing is decided only from refreshed answers (row 33).
    expect(views.every((each) => each.refresh === true)).toBe(true);
    expect(new Set(views.map((each) => each.agentId))).toEqual(new Set(["main", "otto", "pip"]));
    const byId = Object.fromEntries(accounts().accounts.map((a) => [a.id, a]));
    expect(byId["acme:work"]).toMatchObject({
      provider: "acme",
      label: "Work",
      keptBy: null,
      kind: "gateway",
    });
    expect(byId["acme:home"]).toMatchObject({ label: "Home", keptBy: null });
    expect(byId["acme:studio"]).toMatchObject({ label: "Studio", keptBy: "otto" });
    expect(accounts().labels).toBe(true);
    expect(accounts().mainShared).toBe(true);
    expect(accounts().defaultModel).toBe("acme/dev-1");
    // None of acme's sign-ins is on the list: nothing is known of how it is paid for.
    expect(accounts().methods.map((m) => [m.id, m.flow, m.billing])).toEqual([
      [CHOICES.device, "code", null],
      [CHOICES.browser, "paste", null],
      [CHOICES.key, "key", null],
    ]);
    expect(accounts().keyProviders).toEqual([
      { provider: "acme", hasKey: true, method: CHOICES.key },
      { provider: "globex", hasKey: false, method: null },
    ]);
    expect(accounts().models.find((m) => m.provider === "globex")).toMatchObject({
      available: false,
    });
    client.stop();
  });

  it("below admin the gateway sends no labels, so accounts are told apart by their ids", async () => {
    const { client, accounts } = await accountsClient({ scopes: INTERACTIVE_SCOPES });
    expect(accounts().labels).toBe(false);
    expect(accounts().accounts.map((a) => [a.id, a.label])).toEqual([
      ["acme:home", null],
      ["acme:studio", null],
      ["acme:work", null],
    ]);
    // Reads still work at the read tier: bindings and orders come with them.
    expect(binding(accounts(), "otto")).toMatchObject({ mode: "account", account: "acme:work" });
    client.stop();
  });

  it("with a single bot there is no second view, so its own accounts are kept by it", async () => {
    const fake = new AccountsGateway();
    fake.bots = [{ id: "otto", name: "Otto" }];
    const { client, accounts } = await accountsClient({ gateway: fake });
    expect(accounts().accounts.find((a) => a.id === "acme:studio")?.keptBy).toBe("otto");
    // No `main` bot: a sign-in cannot be shared, and that is known before it starts.
    expect(accounts().mainShared).toBe(false);
    client.stop();
  });

  it.each([
    { dir: null, shared: true },
    { dir: "/fixture/profile/agents/main/agent", shared: true },
    { dir: "/fixture/another-profile/agents/main/agent", shared: false },
  ])("F-504: only canonical main shares its accounts (directory=$dir)", async ({ dir, shared }) => {
    const fake = new AccountsGateway();
    fake.bots = [{ id: "main", name: "Main" }];
    fake.own.main = fake.shared;
    fake.shared = [];
    if (dir) {
      const agents = fake.config.agents as { entries: Record<string, unknown> };
      agents.entries.main = { agentDir: dir };
    }
    const getConfig = fake.gateway.handlers["config.get"]!;
    fake.gateway.handlers["config.get"] = async (params) => ({
      ...((await getConfig(params)) as object),
      path: "/fixture/profile/openclaw.json",
    });
    const { client, accounts } = await accountsClient({ gateway: fake });
    expect(accounts().mainShared).toBe(shared);
    expect(accounts().accounts.find((a) => a.id === "acme:work")?.keptBy).toBe(
      shared ? null : "main",
    );
    client.stop();
  });

  it("an unrefreshed view that lists shared accounts as saved is never read", () => {
    // What the gateway's prepared view can say (row 33). The engine never asks for it.
    const view = readBotView({
      providers: [
        {
          provider: "acme",
          profiles: [{ profileId: "acme:work", source: "saved", type: "api_key" }],
        },
      ],
    });
    expect(view.profiles[0]!.source).toBe("saved");
  });

  it("keeps every owner and its status when several bots save the same profile id", () => {
    const merged = mergeAccounts(
      new Map([
        [
          "beta",
          readBotView({
            providers: [
              {
                provider: "acme",
                profiles: [
                  { profileId: "acme:default", source: "saved", type: "oauth", status: "expired" },
                  { profileId: "acme:work", source: "saved", type: "oauth", status: "expired" },
                  { profileId: "acme:solo", source: "saved", type: "api_key", status: "static" },
                ],
              },
            ],
          }),
        ],
        [
          "alpha",
          readBotView({
            providers: [
              {
                provider: "acme",
                profiles: [
                  { profileId: "acme:default", source: "saved", type: "oauth", status: "ok" },
                  { profileId: "acme:work", source: "inherited", type: "oauth", status: "ok" },
                ],
              },
            ],
          }),
        ],
      ]),
      new Map(),
    );
    const byId = Object.fromEntries(merged.map((each) => [each.id, each]));
    expect(byId["acme:default"]).toMatchObject({
      keptBy: "alpha",
      keptStatuses: { alpha: "ok", beta: "expired" },
    });
    expect(byId["acme:work"]).toMatchObject({
      keptBy: null,
      status: "ok",
      keptStatuses: { beta: "expired" },
    });
    expect(byId["acme:solo"]?.keptBy).toBe("beta");
    expect(byId["acme:solo"]?.keptStatuses).toBeUndefined();
  });
});

describe("a bot's account: bound, locked, and the gateway choosing", () => {
  it("reads each bot's binding from the gateway's config, with its account suffix", async () => {
    const { client, accounts } = await accountsClient();
    expect(binding(accounts(), "otto")).toMatchObject({
      primary: "acme/dev-1@acme:work",
      provider: "acme",
      model: "dev-1",
      account: "acme:work",
      mode: "account",
      fallbacks: [],
    });
    // A bot with no model of its own uses the gateway's default model.
    expect(binding(accounts(), "main")).toMatchObject({ mode: "default-model", account: null });
    expect(accountWord(binding(accounts(), "otto"))).toBe("bound");
    expect(accountWord(binding(accounts(), "main"))).toBe("default-model");
    client.stop();
  });

  it("F-042: a model removal saved but not applied keeps the bot's own model until the gateway applies it", async () => {
    const { client, fake, accounts } = await accountsClient();
    let applied = `r${fake.revision}`;
    const getConfig = fake.gateway.handlers["config.get"]!;
    fake.gateway.handlers["config.get"] = async (params) => ({
      ...((await getConfig(params)) as Record<string, unknown>),
      appliedConfigHash: applied,
    });
    const entries = (fake.config.agents as { entries: Record<string, Record<string, unknown>> })
      .entries;
    delete entries.otto!.model;
    fake.revision += 1;
    const own = { primary: "acme/dev-1@acme:work", account: "acme:work", mode: "account" };
    await client.refreshAccounts();
    expect(binding(accounts(), "otto")).toMatchObject(own);
    // A bot already on the default model in the applied revision keeps showing default-model.
    expect(binding(accounts(), "main")).toMatchObject({ primary: null, mode: "default-model" });
    await client.checkLock("otto");
    expect(binding(accounts(), "otto")).toMatchObject(own);
    applied = `r${fake.revision}`;
    await client.refreshAccounts();
    expect(binding(accounts(), "otto")).toMatchObject({ primary: null, mode: "default-model" });
    client.stop();
  });

  it("F-042: an unapplied save after a removal applied says waiting, not the removed model", async () => {
    const { client, fake, accounts } = await accountsClient();
    let applied = `r${fake.revision}`;
    const getConfig = fake.gateway.handlers["config.get"]!;
    fake.gateway.handlers["config.get"] = async (params) => ({
      ...((await getConfig(params)) as Record<string, unknown>),
      appliedConfigHash: applied,
    });
    const entries = (fake.config.agents as { entries: Record<string, Record<string, unknown>> })
      .entries;
    // Removal r2 applies, then an unrelated r3 is saved but unapplied before the next read.
    delete entries.otto!.model;
    fake.revision += 1;
    applied = `r${fake.revision}`;
    fake.revision += 1;
    const waiting = {
      primary: null,
      provider: null,
      model: null,
      account: null,
      fallbacks: null,
      mode: "waiting",
    };
    await client.refreshAccounts();
    expect(binding(accounts(), "otto")).toMatchObject(waiting);
    expect(accountWord(binding(accounts(), "otto"))).toBe("waiting");
    await client.checkLock("otto");
    expect(binding(accounts(), "otto")).toMatchObject(waiting);
    applied = `r${fake.revision}`;
    await client.refreshAccounts();
    expect(binding(accounts(), "otto")).toMatchObject({ primary: null, mode: "default-model" });
    client.stop();
  });

  it("F-042: the first read after connecting with an unapplied removal says waiting, never the default model", async () => {
    const fake = new AccountsGateway();
    const entries = (fake.config.agents as { entries: Record<string, Record<string, unknown>> })
      .entries;
    delete entries.otto!.model;
    fake.revision = 2;
    let applied = "r1";
    const getConfig = fake.gateway.handlers["config.get"]!;
    fake.gateway.handlers["config.get"] = async (params) => ({
      ...((await getConfig(params)) as Record<string, unknown>),
      appliedConfigHash: applied,
    });
    const { client, accounts } = await accountsClient({ gateway: fake });
    const waiting = {
      primary: null,
      provider: null,
      model: null,
      account: null,
      fallbacks: null,
      mode: "waiting",
    };
    expect(binding(accounts(), "otto")).toMatchObject(waiting);
    expect(accountWord(binding(accounts(), "otto"))).toBe("waiting");
    await client.checkLock("otto");
    expect(binding(accounts(), "otto")).toMatchObject(waiting);
    applied = `r${fake.revision}`;
    await client.refreshAccounts();
    expect(binding(accounts(), "otto")).toMatchObject({ primary: null, mode: "default-model" });
    client.stop();
  });

  it("F-042: a retained binding past the 64-provider cap keeps its account during an unapplied removal", async () => {
    const fake = new AccountsGateway();
    const status = fake.status.bind(fake);
    const fillers = Array.from({ length: 69 }, (_, i) => ({
      provider: `filler${i}`,
      profiles: [{ profileId: `filler${i}:a`, type: "api_key", source: "inherited" }],
    }));
    fake.status = (agentId) => {
      const answer = status(agentId) as { providers: Array<{ provider: string }> };
      const acme = answer.providers.filter((each) => each.provider === "acme");
      return { ...answer, providers: [...fillers, ...acme] };
    };
    let applied = `r${fake.revision}`;
    const getConfig = fake.gateway.handlers["config.get"]!;
    fake.gateway.handlers["config.get"] = async (params) => ({
      ...((await getConfig(params)) as Record<string, unknown>),
      appliedConfigHash: applied,
    });
    const { client, accounts } = await accountsClient({ gateway: fake });
    const entries = (fake.config.agents as { entries: Record<string, Record<string, unknown>> })
      .entries;
    delete entries.pip!.model;
    fake.revision += 1;
    await client.refreshAccounts();
    for (const read of ["refresh", "checkLock"]) {
      const pip = binding(accounts(), "pip");
      expect({ read, missing: pip.accountMissing, word: accountWord(pip) }).toEqual({
        read,
        missing: false,
        word: "bound",
      });
      await client.checkLock("pip");
    }
    applied = `r${fake.revision}`;
    await client.refreshAccounts();
    expect(binding(accounts(), "pip")).toMatchObject({ primary: null, mode: "default-model" });
    client.stop();
  });

  it("is locked only for a stored one-account order naming the bound account, however it arose", async () => {
    const fake = new AccountsGateway();
    fake.orders.otto = { acme: ["acme:work"] };
    const { client, accounts } = await accountsClient({ gateway: fake });
    const otto = () => binding(accounts(), "otto");
    expect(otto().order).toEqual({ ids: ["acme:work"], stored: true, configured: null });
    expect(otto().evidence).toMatchObject({ status: "matched", lostAt: null });
    expect(otto().evidence.checkedAt).not.toBeNull();
    expect(otto().evidence.lastMatchAt).toBe(otto().evidence.checkedAt);
    expect(accountWord(otto())).toBe("locked");

    // The order now lists the bound account and another: not a lock, and the lock is gone.
    fake.orders.otto = { acme: ["acme:work", "acme:home"] };
    await client.checkLock("otto");
    expect(otto().evidence.status).toBe("multi");
    expect(otto().evidence.lostAt).not.toBeNull();
    expect(accountWord(otto())).toBe("bound");

    // Back to one account: locked again.
    fake.orders.otto = { acme: ["acme:work"] };
    await client.checkLock("otto");
    expect(accountWord(otto())).toBe("locked");
    expect(otto().evidence.lostAt).toBeNull();
    client.stop();
  });

  it("an order from the gateway's settings, not the bot's own store, is never a lock, even naming only the bound account", async () => {
    const fake = new AccountsGateway();
    fake.configuredOrders.acme = ["acme:work"];
    const { client, accounts } = await accountsClient({ gateway: fake });
    const otto = binding(accounts(), "otto");
    expect(otto.order).toEqual({ ids: ["acme:work"], stored: false, configured: "auth-config" });
    expect(otto.evidence.status).toBe("configured");
    expect(otto.evidence.lastMatchAt).toBeNull();
    expect(accountWord(otto)).toBe("bound");
    // The bot's own stored order then decides.
    fake.orders.otto = { acme: ["acme:work"] };
    await client.checkLock("otto");
    expect(accountWord(binding(accounts(), "otto"))).toBe("locked");
    client.stop();
  });

  it("an account only another bot can see is not this bot's: no account, never a lock", async () => {
    const fake = new AccountsGateway();
    (
      (fake.config.agents as Record<string, unknown>).entries as Record<
        string,
        Record<string, unknown>
      >
    ).pip!.model = {
      primary: "acme/dev-1@acme:studio",
      fallbacks: [],
    };
    fake.orders.pip = { acme: ["acme:studio"] };
    const { client, accounts } = await accountsClient({ gateway: fake });
    for (const read of ["the first read", "a check of the lock"]) {
      const pip = binding(accounts(), "pip");
      expect({
        read,
        missing: pip.accountMissing,
        word: accountWord(pip),
        status: pip.evidence.status,
      }).toEqual({
        read,
        missing: true,
        word: "no-account",
        status: "none",
      });
      await client.checkLock("pip");
    }
    // The account Otto keeps is listed, as Otto's: Pip's binding does not make it Pip's.
    expect(accounts().accounts.find((a) => a.id === "acme:studio")?.keptBy).toBe("otto");
    client.stop();
  });

  it("a bot's own provider listed 70th, past the read's cap, keeps its account", async () => {
    const fake = new AccountsGateway();
    const status = fake.status.bind(fake);
    const fillers = Array.from({ length: 69 }, (_, i) => ({
      provider: `filler${i}`,
      profiles: [{ profileId: `filler${i}:a`, type: "api_key", source: "inherited" }],
    }));
    fake.status = (agentId) => {
      const answer = status(agentId) as { providers: Array<{ provider: string }> };
      const acme = answer.providers.filter((each) => each.provider === "acme");
      return { ...answer, providers: [...fillers, ...acme] };
    };
    const { client, accounts } = await accountsClient({ gateway: fake });
    for (const read of ["the first read", "a check of the lock"]) {
      const pip = binding(accounts(), "pip");
      expect({ read, missing: pip.accountMissing, word: accountWord(pip) }).toEqual({
        read,
        missing: false,
        word: "bound",
      });
      await client.checkLock("pip");
    }
    client.stop();
  });

  it("an answer that account status is unavailable is not an empty reading: the last good read stands", async () => {
    const fake = new AccountsGateway();
    fake.orders.otto = { acme: ["acme:work"] };
    const { client, accounts } = await accountsClient({ gateway: fake });
    const ids = accounts().accounts.map((a) => a.id);
    const confirmed = binding(accounts(), "otto").evidence.lastMatchAt;
    fake.unavailable = true;
    await client.refreshAccounts();
    expect(accounts()).toMatchObject({ status: "error" });
    expect(accounts().error).toMatch(/unavailable \(PREPARED_MODEL_AUTH_UNAVAILABLE\)/);
    expect(accounts().accounts.map((a) => a.id)).toEqual(ids);
    await client.checkLock("otto");
    const evidence = binding(accounts(), "otto").evidence;
    expect(evidence).toMatchObject({
      status: "unavailable",
      error: "PREPARED_MODEL_AUTH_UNAVAILABLE",
      lastMatchAt: confirmed,
    });
    // The last confirmation stands, as of its time; the page says the status is unavailable.
    expect(accountWord(binding(accounts(), "otto"))).toBe("locked");
    client.stop();
  });

  it("a read that fails keeps the last confirmation, with its time, and says the read failed", async () => {
    const fake = new AccountsGateway();
    fake.orders.otto = { acme: ["acme:work"] };
    const { client, accounts } = await accountsClient({ gateway: fake });
    const confirmed = binding(accounts(), "otto").evidence.lastMatchAt;
    fake.failStatusFor = "otto";
    await client.checkLock("otto");
    const evidence = binding(accounts(), "otto").evidence;
    expect(evidence.status).toBe("failed");
    expect(evidence.error).toMatch(/status unavailable/);
    expect(evidence.lastMatchAt).toBe(confirmed);
    expect(accountWord(binding(accounts(), "otto"))).toBe("locked");
    client.stop();
  });

  it("a one-account order naming another account of the provider is a lock out of date", () => {
    const evidence = evaluateOrder(
      unreadEvidence,
      { account: "acme:home", provider: "acme", mode: "account" },
      { ids: ["acme:work"], stored: true, configured: null },
      true,
      100,
    );
    expect(evidence.status).toBe("other");
    expect(
      accountWord({
        botId: "otto",
        primary: "acme/dev-1@acme:home",
        provider: "acme",
        model: "dev-1",
        account: "acme:home",
        mode: "account",
        fallbacks: [],
        suffixLost: false,
        accountMissing: false,
        effort: null,
        order: { ids: ["acme:work"], stored: true, configured: null },
        evidence,
        fallbacksUnwritten: false,
      }),
    ).toBe("stale");
  });

  it("an account no longer on the gateway is not a lock, whatever the order says", () => {
    const evidence = evaluateOrder(
      unreadEvidence,
      { account: "acme:gone", provider: "acme", mode: "account" },
      { ids: ["acme:gone"], stored: true, configured: null },
      false,
      100,
    );
    expect(evidence.status).not.toBe("matched");
  });

  it("reports a bot whose model lists fallbacks, and one whose account suffix went without Clawtrate", async () => {
    const fake = new AccountsGateway();
    // Clawtrate's own record says it set an account for otto; the gateway's model no longer names one.
    fake.prefs["clawtrate.bot-account.otto"] = { mode: "account", account: "acme:work" };
    (
      (fake.config.agents as Record<string, unknown>).entries as Record<
        string,
        Record<string, unknown>
      >
    ).otto!.model = {
      primary: "acme/dev-1",
      fallbacks: [],
    };
    const { client, accounts } = await accountsClient({ gateway: fake });
    expect(binding(accounts(), "pip").fallbacks).toEqual(["globex/dev-1"]);
    expect(binding(accounts(), "otto")).toMatchObject({ mode: "gateway", suffixLost: true });

    // "Remove fallbacks": the model keeps its account, the list becomes empty.
    await client.removeBotFallbacks("pip");
    const patch = fake.gateway.calls("config.patch").at(-1) as {
      raw: string;
      replacePaths: string[];
    };
    expect(JSON.parse(patch.raw)).toEqual({
      agents: { entries: { pip: { model: { fallbacks: [] } } } },
    });
    expect(patch.replacePaths).toEqual(["agents.entries.pip.model.fallbacks"]);
    expect(binding(accounts(), "pip")).toMatchObject({ fallbacks: [], account: "acme:home" });
    client.stop();
  });

  it("a bot set to let the gateway choose is that, not a difference, and a one-account order still stored is shown", async () => {
    const fake = new AccountsGateway();
    fake.prefs["clawtrate.bot-account.otto"] = { mode: "gateway" };
    fake.orders.otto = { acme: ["acme:work"] };
    const { client, accounts } = await accountsClient({ gateway: fake });
    await client.changeBotAccount("otto", null, "acme", "dev-1", null);
    const otto = binding(accounts(), "otto");
    expect(otto).toMatchObject({
      mode: "gateway",
      account: null,
      fallbacks: [],
      suffixLost: false,
    });
    expect(accountWord(otto)).toBe("gateway");
    // The order is never described as gone until a read shows it gone (row 36).
    expect(retainedOrder(otto)).toBe("acme:work");
    delete fake.orders.otto;
    await client.checkLock("otto");
    expect(retainedOrder(binding(accounts(), "otto"))).toBeNull();
    client.stop();
  });

  it("changing a locked bot to another account of its provider leaves the lock out of date", async () => {
    const fake = new AccountsGateway();
    fake.orders.otto = { acme: ["acme:work"] };
    const { client, accounts } = await accountsClient({ gateway: fake });
    expect(accountWord(binding(accounts(), "otto"))).toBe("locked");
    await client.changeBotAccount("otto", "acme:home", "acme", "dev-1", "high");
    const patch = fake.gateway.calls("config.patch").at(-1) as { raw: string };
    expect(JSON.parse(patch.raw)).toEqual({
      agents: {
        entries: {
          otto: {
            model: { primary: "acme/dev-1@acme:home", fallbacks: [] },
            thinkingDefault: "high",
          },
        },
      },
    });
    expect(accountWord(binding(accounts(), "otto"))).toBe("stale");
    expect(fake.prefs["clawtrate.bot-account.otto"]).toEqual({
      mode: "account",
      account: "acme:home",
    });
    client.stop();
  });

  it("builds the lock and unlock commands in the gateway's own form, with the host's prefix", () => {
    expect(lockCommand("openclaw", { botId: "marlow", provider: "openai" }, "openai:work")).toBe(
      "openclaw models auth order set --provider openai --agent marlow openai:work",
    );
    expect(unlockCommand("openclaw --profile clawtrate-dev-x", "marlow", "openai")).toBe(
      "openclaw --profile clawtrate-dev-x models auth order clear --provider openai --agent marlow",
    );
    expect(parseModelRef("acme/dev-1@acme:home")).toEqual({
      provider: "acme",
      model: "dev-1",
      account: "acme:home",
    });
    expect(parseModelRef("openrouter/openai/gpt-5@openrouter:default")).toEqual({
      provider: "openrouter",
      model: "openai/gpt-5",
      account: "openrouter:default",
    });
    expect(parseModelRef("acme/dev-1")).toEqual({
      provider: "acme",
      model: "dev-1",
      account: null,
    });
  });
});

/** A real 2×2 PNG: a picture the gateway can keep and Clawtrate can read back. */
const PICTURE =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEklEQVR4nGP4z8DAAMIM/4EAAB/uBfsL2WiLAAAAAElFTkSuQmCC";

describe("a bot's lock on a gateway whose command line changes orders only while it is stopped", () => {
  it("is a gateway that reports OpenClaw 2026.10.10 or later", () => {
    for (const version of ["2026.10.10", "2026.10.10-beta.1", "2026.11.10", "2027.1.1"])
      expect(orderNeedsStoppedGateway(version), version).toBe(true);
    for (const version of ["2026.10.9", "2026.10.6", "test", null])
      expect(orderNeedsStoppedGateway(version), String(version)).toBe(false);
  });

  it("gives the order command between stopping the gateway and starting it again, in its own form", () => {
    const lock = lockCommand("openclaw", { botId: "marlow", provider: "openai" }, "openai:work");
    expect(stoppedGatewaySteps("openclaw", lock)).toEqual([
      "openclaw gateway stop",
      "openclaw models auth order set --provider openai --agent marlow openai:work",
      "openclaw gateway start",
    ]);
    expect(
      stoppedGatewaySteps(
        "openclaw --profile clawtrate-dev-x",
        unlockCommand("openclaw --profile clawtrate-dev-x", "marlow", "openai"),
      ),
    ).toEqual([
      "openclaw --profile clawtrate-dev-x gateway stop",
      "openclaw --profile clawtrate-dev-x models auth order clear --provider openai --agent marlow",
      "openclaw --profile clawtrate-dev-x gateway start",
    ]);
  });

  it("is Locked only once the gateway, started again, reports the order; a refused command leaves it Bound", async () => {
    const fake = new AccountsGateway();
    const hello = fake.gateway.connectReply;
    // OpenClaw 2026.11.10's hello: the version is the only sign of how its command line works.
    fake.gateway.connectReply = (params, url) => {
      const reply = hello(params, url);
      if (!reply.ok) return reply;
      const payload = reply.payload as ReturnType<typeof helloOk>;
      return {
        ok: true,
        payload: { ...payload, server: { ...payload.server, version: "2026.11.10" } },
      };
    };
    const { client, accounts } = await accountsClient({ gateway: fake });
    const otto = () => binding(accounts(), "otto");
    expect(client.state.connection.serverVersion).toBe("2026.11.10");
    expect(orderNeedsStoppedGateway(client.state.connection.serverVersion)).toBe(true);
    expect(accountWord(otto())).toBe("bound");
    // The command typed beside the running gateway is refused and changes nothing: still Bound.
    await client.checkLock("otto");
    expect(otto().evidence.status).toBe("none");
    expect(accountWord(otto())).toBe("bound");
    // Stopped, the command run, started again: the gateway's own answer, once it is back.
    fake.gateway.dropAll();
    await until(() => client.state.connection.status !== "connected");
    fake.orders.otto = { acme: ["acme:work"] };
    expect(accountWord(otto())).toBe("bound");
    await until(() => client.state.connection.status === "connected", 8000);
    await client.checkLock("otto");
    expect(otto().order).toEqual({ ids: ["acme:work"], stored: true, configured: null });
    expect(otto().evidence).toMatchObject({ status: "matched", lostAt: null });
    expect(accountWord(otto())).toBe("locked");
    // Unlocked the same way: Bound again, and the lock is gone.
    fake.gateway.dropAll();
    await until(() => client.state.connection.status !== "connected");
    delete fake.orders.otto;
    await until(() => client.state.connection.status === "connected", 8000);
    await client.checkLock("otto");
    expect(otto().evidence.lostAt).not.toBeNull();
    expect(accountWord(otto())).toBe("bound");
    client.stop();
  });
});

describe("creating a bot", () => {
  it("on an account: the model with its suffix, an empty fallback list, and the bot read back", async () => {
    const { client, fake, accounts } = await accountsClient();
    const { botId } = await client.createBot({
      name: "Viral",
      avatar: PICTURE,
      account: "acme:home",
      provider: "acme",
      model: "dev-1",
      effort: "low",
    });
    expect(botId).toBe("viral");
    expect(fake.gateway.calls("agents.create")).toEqual([
      {
        name: "Viral",
        model: "acme/dev-1@acme:home",
        avatar: PICTURE,
      },
    ]);
    const patch = fake.gateway.calls("config.patch").at(-1) as {
      raw: string;
      replacePaths: string[];
    };
    expect(JSON.parse(patch.raw)).toEqual({
      agents: {
        entries: {
          viral: {
            model: { primary: "acme/dev-1@acme:home", fallbacks: [] },
            thinkingDefault: "low",
          },
        },
      },
    });
    expect(client.state.bots.map((b) => b.id)).toContain("viral");
    expect(accounts().creation).toMatchObject({ status: "created", botId: "viral" });
    expect(binding(accounts(), "viral")).toMatchObject({
      mode: "account",
      account: "acme:home",
      fallbacks: [],
    });
    client.stop();
  });

  it("with the gateway choosing: no account suffix and an empty fallback list", async () => {
    const { client, fake, accounts } = await accountsClient();
    await client.createBot({
      name: "",
      avatar: null,
      account: null,
      provider: "acme",
      model: "dev-1",
      effort: null,
    });
    expect(fake.gateway.calls("agents.create")).toEqual([{ name: "New bot", model: "acme/dev-1" }]);
    expect(binding(accounts(), "new-bot")).toMatchObject({
      mode: "gateway",
      account: null,
      fallbacks: [],
    });
    expect(accountWord(binding(accounts(), "new-bot"))).toBe("gateway");
    client.stop();
  });

  it("a create that got no answer is never sent twice: the bot list is read for the one it made", async () => {
    const { client, fake, accounts } = await accountsClient();
    // The gateway makes the bot, and the connection drops before its answer.
    fake.silentCreate = true;
    const original = fake.gateway.handlers["agents.create"]!;
    fake.gateway.handlers["agents.create"] = (params) => {
      const answer = original(params);
      setTimeout(() => fake.gateway.dropAll(), 10);
      return answer;
    };
    const { botId } = await client.createBot({
      name: "Viral",
      avatar: null,
      account: "acme:work",
      provider: "acme",
      model: "dev-1",
      effort: null,
    });
    expect(botId).toBe("viral");
    expect(fake.gateway.calls("agents.create")).toHaveLength(1);
    expect(accounts().creation?.status).toBe("created");
    client.stop();
  });

  it("a refused create fails and keeps nothing; a refused fallback write leaves the bot with the write to try again", async () => {
    const { client, fake, accounts } = await accountsClient();
    fake.gateway.handlers["agents.create"] = () => {
      throw new (class extends Error {})("refused");
    };
    await expect(
      client.createBot({
        name: "Viral",
        avatar: null,
        account: "acme:work",
        provider: "acme",
        model: "dev-1",
        effort: null,
      }),
    ).rejects.toThrow();
    expect(accounts().creation?.status).toBe("failed");

    const fresh = await accountsClient();
    fresh.fake.failPatch = "config is locked";
    await fresh.client.createBot({
      name: "Viral",
      avatar: null,
      account: "acme:work",
      provider: "acme",
      model: "dev-1",
      effort: null,
    });
    expect(binding(fresh.accounts(), "viral").fallbacksUnwritten).toBe(true);
    await fresh.client.removeBotFallbacks("viral");
    expect(binding(fresh.accounts(), "viral").fallbacksUnwritten).toBe(false);
    client.stop();
    fresh.client.stop();
  });
});

describe("a bot left half-made", () => {
  const input = {
    name: "Viral",
    avatar: null,
    account: "acme:work",
    provider: "acme",
    model: "dev-1",
    effort: null,
  } as const;

  it("Finish writes everything Create would have: the model with its empty fallback list and its effort", async () => {
    const { client, fake, accounts } = await accountsClient();
    fake.failPatch = "the gateway refused the patch";
    const made = await client.createBot({ ...input, effort: "high" });
    expect(made).toEqual({ botId: "viral", missing: ["fallbacks"] });
    expect(accounts().creation?.error).toMatch(
      /its model with an empty fallback list and its effort were not written/,
    );
    expect(await client.finishBot("viral")).toEqual({ botId: "viral", missing: [] });
    const entries = (fake.config.agents as { entries: Record<string, Record<string, unknown>> })
      .entries;
    expect(entries.viral).toMatchObject({
      model: { primary: "acme/dev-1@acme:work", fallbacks: [] },
      thinkingDefault: "high",
    });
    client.stop();
  });

  it("a record of the bot's account that is not saved leaves it partial, and Finish saves it", async () => {
    const { client, fake, accounts } = await accountsClient();
    const save = fake.gateway.handlers["users.prefs.set"]!;
    fake.gateway.handlers["users.prefs.set"] = () => {
      throw new GatewayError({ code: "UNAVAILABLE", message: "preferences unavailable" });
    };
    expect(await client.createBot({ ...input })).toEqual({
      botId: "viral",
      missing: ["preference"],
    });
    expect(accounts().creation).toMatchObject({ status: "partial", botId: "viral" });
    expect(fake.prefs["clawtrate.bot-account.viral"]).toBeUndefined();
    fake.gateway.handlers["users.prefs.set"] = save;
    expect(await client.finishBot("viral")).toEqual({ botId: "viral", missing: [] });
    expect(fake.prefs["clawtrate.bot-account.viral"]).toEqual({
      mode: "account",
      account: "acme:work",
    });
    client.stop();
  });

  it("F-504: an unusable subscription writes nothing and the API key can create the bot", async () => {
    const gateway = new AccountsGateway();
    gateway.shared = [
      { id: "acme:home", provider: "acme", type: "oauth" },
      { id: "acme:work", provider: "acme", type: "api_key" },
    ];
    const { client, fake, accounts } = await accountsClient({ gateway });
    fake.gateway.handlers["models.probe"] = (params) => {
      const { profileId } = params as { profileId: string };
      const status = profileId === "acme:work" ? "ok" : "no_model";
      return {
        provider: "acme",
        status,
        results: [{ profileId, status, label: "Profile Work · acme/dev-2" }],
      };
    };
    await expect(
      client.createBot({ ...input, account: "acme:home", verifyAccountModel: true }),
    ).rejects.toThrow("This account can’t run a model here.");
    expect(accounts().creation).toMatchObject({
      status: "failed",
      accountCheck: "unusable",
      accountChecked: "acme:home",
    });
    expect(fake.gateway.calls("agents.create")).toEqual([]);
    expect(fake.gateway.calls("sessions.create")).toEqual([]);
    // The probe's model, not the one asked for, is the one the result names.
    await expect(client.createBot({ ...input, verifyAccountModel: true })).resolves.toEqual({
      botId: "viral",
      missing: [],
      confirmed: { account: "acme:work", provider: "acme", model: "dev-2", effort: null },
    });
    expect(fake.gateway.calls("agents.create")).toEqual([
      expect.objectContaining({ model: "acme/dev-2@acme:work" }),
    ]);
    expect(fake.gateway.calls("sessions.patch")).toEqual([]);
    client.stop();
  });

  it.each(["timeout", "bad-model", "refused"])(
    "F-504: an account check the gateway cannot confirm writes nothing (%s)",
    async (why) => {
      const { client, fake, accounts } = await accountsClient();
      fake.gateway.handlers["models.probe"] = () => {
        if (why === "refused")
          throw new GatewayError({ code: "FORBIDDEN", message: "No permission for models.probe" });
        const status = why === "timeout" ? "timeout" : "ok";
        return {
          provider: "acme",
          status,
          results: [{ profileId: "acme:work", status, label: "Profile Work · acme/unlisted" }],
        };
      };
      await expect(client.createBot({ ...input, verifyAccountModel: true })).rejects.toThrow(
        "Clawtrate couldn’t check this account.",
      );
      expect(accounts().creation).toMatchObject({ status: "failed", accountCheck: "unchecked" });
      expect(fake.gateway.calls("models.probe")).toHaveLength(1);
      expect(fake.gateway.calls("agents.create")).toHaveLength(0);
      expect(fake.gateway.calls("sessions.create")).toHaveLength(0);
      client.stop();
    },
  );

  it("F-504: one Create sends one probe with its account and time limit", async () => {
    const { client, fake } = await accountsClient();
    const answer = deferred<unknown>();
    fake.gateway.handlers["models.probe"] = () => answer.promise;
    const sent = client.createBot({ ...input, verifyAccountModel: true });
    await until(() => fake.gateway.calls("models.probe").length === 1);
    await expect(client.createBot({ ...input, verifyAccountModel: true })).rejects.toThrow(
      "A bot is already being created.",
    );
    expect(fake.gateway.calls("agents.create")).toHaveLength(0);
    answer.resolve({
      provider: "acme",
      status: "ok",
      results: [{ profileId: "acme:work", status: "ok", label: "Profile Work · acme/dev-2" }],
    });
    await sent;
    expect(fake.gateway.calls("models.probe")).toEqual([
      { agentId: "main", provider: "acme", profileId: "acme:work", timeoutMs: FIRST_BOT_PROBE_MS },
    ]);
    client.stop();
  });

  it("F-504: a Create whose account check is cut off by a Disconnect can be pressed again after Reconnect", async () => {
    const { client, fake, accounts } = await accountsClient();
    // The check is under way when the connection is closed, as the Mac going to sleep does.
    const answer = deferred<unknown>();
    fake.gateway.handlers["models.probe"] = () => answer.promise;
    const sent = client.createBot(
      { ...input, verifyAccountModel: true },
      gatewayStamp(client.state.connection),
    );
    await until(() => fake.gateway.calls("models.probe").length === 1);
    await client.suspend();
    await expect(sent).rejects.toThrow("Clawtrate couldn’t check this account.");
    // Nothing was written, and the Create is released: the sheet says the check didn't finish.
    expect(accounts().creation).toMatchObject({
      status: "failed",
      accountCheck: "unchecked",
      accountChecked: "acme:work",
      uncertain: false,
    });
    expect(fake.gateway.calls("agents.create")).toHaveLength(0);
    await client.retryNow();
    await until(
      () =>
        client.state.connection.status === "connected" &&
        client.state.connection.gatewayId !== null,
    );
    fake.gateway.handlers["models.probe"] = () => ({
      provider: "acme",
      status: "ok",
      results: [{ profileId: "acme:work", status: "ok", label: "Profile Work · acme/dev-1" }],
    });
    await expect(
      client.createBot(
        { ...input, verifyAccountModel: true },
        gatewayStamp(client.state.connection),
      ),
    ).resolves.toEqual({
      botId: "viral",
      missing: [],
      confirmed: { account: "acme:work", provider: "acme", model: "dev-1", effort: "low" },
    });
    expect(fake.gateway.calls("agents.create")).toHaveLength(1);
    client.stop();
  });

  it("F-504: without the probe, a catalogue check that didn't complete lets Finish try the same account again", async () => {
    const { client, fake, accounts } = await accountsClient();
    let answering = false;
    taskCatalogue(fake, () => {
      if (!answering)
        throw new GatewayError({ code: "UNAVAILABLE", message: "models.list timed out" });
      return [{ id: "dev-1", provider: "acme", available: true }];
    });
    const made = await client.createBot({ ...input, verifyAccountModel: true });
    expect(made).toEqual({ botId: "viral", missing: ["account-model"] });
    expect(accounts().creation).toMatchObject({ status: "partial", botId: "viral" });
    expect(accounts().creation?.accountChecked).toBeUndefined();
    // The gateway recovers; Finish with the only account checks it again, on the same bot.
    answering = true;
    expect(await client.finishBot("viral", undefined, "acme:work")).toEqual({
      botId: "viral",
      missing: [],
      confirmed: { account: "acme:work", provider: "acme", model: "dev-1", effort: null },
    });
    expect(fake.gateway.calls("agents.create")).toHaveLength(1);
    expect(fake.gateway.calls("sessions.create")).toHaveLength(1);
    client.stop();
  });

  it.each(["pending", "refresh-failed", "no-rows"])(
    "F-504: without the probe, a catalogue answer that isn't complete is no refusal (%s)",
    async (why) => {
      const { client, fake, accounts } = await accountsClient();
      const list = fake.gateway.handlers["models.list"]!;
      let complete = false;
      fake.gateway.handlers["sessions.patch"] = () => ({ ok: true });
      fake.gateway.handlers["models.list"] = (params) => {
        if (!(params as { sessionKey?: string }).sessionKey) return list(params);
        const selection = { kind: "shared", authProfileId: "acme:work" };
        if (complete)
          return {
            accountSelection: selection,
            models: [{ id: "dev-1", provider: "acme", available: true }],
          };
        // The account is projected, but the catalogue hasn't found its model yet.
        return {
          accountSelection: selection,
          models: why === "no-rows" ? [] : [{ id: "other-1", provider: "globex", available: true }],
          ...(why === "pending" ? { pendingProviders: ["acme"] } : {}),
          ...(why === "refresh-failed" ? { refreshFailed: true } : {}),
        };
      };
      const made = await client.createBot({ ...input, verifyAccountModel: true });
      expect(made.missing).toEqual(["account-model"]);
      expect(accounts().creation?.accountChecked).toBeUndefined();
      complete = true;
      expect(await client.finishBot("viral")).toEqual({
        botId: "viral",
        missing: [],
        confirmed: { account: "acme:work", provider: "acme", model: "dev-1", effort: null },
      });
      expect(fake.gateway.calls("agents.create")).toHaveLength(1);
      client.stop();
    },
  );

  it.each([true, false])(
    "F-504: without the probe, setup checks the task catalogue and won't repeat an unusable account (%s)",
    async (projected) => {
      const { client, fake } = await accountsClient();
      const list = fake.gateway.handlers["models.list"]!;
      fake.gateway.handlers["sessions.patch"] = () => ({ ok: true });
      fake.gateway.handlers["models.list"] = (params) => {
        if (!(params as { sessionKey?: string }).sessionKey) return list(params);
        expect(params).toEqual({ sessionKey: "agent:viral:main", provider: "acme" });
        expect(fake.gateway.calls("sessions.patch").at(-1)).toEqual({
          key: "agent:viral:main",
          model: "acme/dev-1@acme:work",
        });
        return {
          accountSelection: projected
            ? { kind: "shared", authProfileId: "acme:work" }
            : { kind: "automatic" },
          models: [
            { id: "dev-1", provider: "acme", available: false },
            { id: "dev-2", provider: "acme", available: true },
          ],
        };
      };
      const made = await client.createBot({ ...input, verifyAccountModel: true });
      expect(made.missing).toEqual(projected ? [] : ["account-model"]);
      // The result names the model the check moved the bot to, before any list read shows it.
      expect(made.confirmed).toEqual(
        projected
          ? { account: "acme:work", provider: "acme", model: "dev-2", effort: null }
          : undefined,
      );
      const created = (fake.config.agents as { entries: Record<string, { model: unknown }> })
        .entries.viral!;
      expect(created.model).toEqual({
        primary: projected ? "acme/dev-2@acme:work" : "acme/dev-1@acme:work",
        fallbacks: [],
      });
      expect(fake.gateway.calls("sessions.patch").at(-1)).toEqual({
        key: "agent:viral:main",
        model: null,
      });
      if (!projected) {
        await expect(client.finishBot("viral")).rejects.toThrow(
          "Choose another account to finish this bot.",
        );
        expect(fake.gateway.calls("agents.create")).toHaveLength(1);
      }
      client.stop();
    },
  );

  it("F-504: without the probe, a refusal stands when the clean-up after it fails too", async () => {
    const { client, fake, accounts } = await accountsClient();
    const list = fake.gateway.handlers["models.list"]!;
    fake.gateway.handlers["sessions.patch"] = (params) => {
      // The conversation's model is projected; putting it back after the read is refused.
      if ((params as { model: string | null }).model === null)
        throw new GatewayError({ code: "UNAVAILABLE", message: "sessions.patch timed out" });
      return { ok: true };
    };
    fake.gateway.handlers["models.list"] = (params) => {
      if (!(params as { sessionKey?: string }).sessionKey) return list(params);
      return {
        accountSelection: { kind: "automatic" },
        models: [
          { id: "dev-1", provider: "acme", available: false },
          { id: "dev-2", provider: "acme", available: true },
        ],
      };
    };
    const made = await client.createBot({ ...input, verifyAccountModel: true });
    expect(made.missing).toEqual(["account-model"]);
    // The catalogue's no is kept: Finish needs another account, not the one it refused.
    expect(accounts().creation).toMatchObject({ status: "partial", accountChecked: "acme:work" });
    await expect(client.finishBot("viral")).rejects.toThrow(
      "Choose another account to finish this bot.",
    );
    expect(fake.gateway.calls("agents.create")).toHaveLength(1);
    client.stop();
  });

  /** The task catalogue as it reads with an account projected into the new conversation. */
  const taskCatalogue = (
    fake: Awaited<ReturnType<typeof accountsClient>>["fake"],
    models: (account: string) => Array<Record<string, unknown>> | null,
  ) => {
    const list = fake.gateway.handlers["models.list"]!;
    fake.gateway.handlers["sessions.patch"] = () => ({ ok: true });
    fake.gateway.handlers["models.list"] = (params) => {
      if (!(params as { sessionKey?: string }).sessionKey) return list(params);
      const patched = fake.gateway.calls("sessions.patch").at(-1) as { model: string };
      const account = patched.model.slice(patched.model.indexOf("@") + 1);
      const rows = models(account);
      return rows
        ? { accountSelection: { kind: "shared", authProfileId: account }, models: rows }
        : { accountSelection: { kind: "automatic" }, models: [] };
    };
  };

  it("F-676: letting go only a failure keeps a bot left to finish", async () => {
    const { client, fake, accounts } = await accountsClient();
    const viewer = createBridgeSession(client);
    const dismiss = parseBridgeCommand({ type: "dismissBotCreation", failedOnly: true });
    expect(dismiss).toEqual({ type: "dismissBotCreation", failedOnly: true });
    fake.failPatch = "the gateway refused the patch";
    expect((await client.createBot(input)).missing).toEqual(["fallbacks"]);
    await viewer.apply(dismiss);
    expect(accounts().creation).toMatchObject({ status: "partial", botId: "viral" });
    fake.failPatch = null;
    expect(await client.finishBot("viral")).toEqual({ botId: "viral", missing: [] });
    client.dismissBotCreation();
    fake.gateway.handlers["agents.create"] = () => {
      throw new GatewayError({ code: "INVALID_REQUEST", message: "name taken" });
    };
    await expect(client.createBot({ ...input, name: "Juniper" })).rejects.toThrow("name taken");
    expect(accounts().creation).toMatchObject({ status: "failed", uncertain: false });
    await viewer.apply(dismiss);
    expect(accounts().creation).toBeNull();
    client.stop();
  });

  it("F-504: Finish writes the effort the account check corrected, not the one it refused", async () => {
    const { client, fake } = await accountsClient();
    taskCatalogue(fake, () => [
      {
        id: "dev-1",
        provider: "acme",
        available: true,
        thinkingLevels: ["low"],
        thinkingDefault: "low",
      },
    ]);
    // The first settings write is refused; the check's own correction lands.
    fake.failPatch = "the gateway refused the patch";
    const made = await client.createBot({ ...input, effort: "high", verifyAccountModel: true });
    expect(made.missing).toEqual(["fallbacks"]);
    expect(await client.finishBot("viral")).toEqual({
      botId: "viral",
      missing: [],
      confirmed: { account: "acme:work", provider: "acme", model: "dev-1", effort: "low" },
    });
    const entries = (fake.config.agents as { entries: Record<string, Record<string, unknown>> })
      .entries;
    expect(entries.viral).toMatchObject({
      model: { primary: "acme/dev-1@acme:work", fallbacks: [] },
      thinkingDefault: "low",
    });
    client.stop();
  });

  it("F-504: Finish on another account removes the effort set for the account it replaced", async () => {
    const { client, fake } = await accountsClient();
    // The first account's model can't be confirmed; the second's can, and it has no effort levels.
    taskCatalogue(fake, (account) =>
      account === "acme:home" ? [{ id: "dev-1", provider: "acme", available: true }] : null,
    );
    const made = await client.createBot({ ...input, effort: "high", verifyAccountModel: true });
    expect(made.missing).toEqual(["account-model"]);
    const entries = () =>
      (fake.config.agents as { entries: Record<string, Record<string, unknown>> }).entries;
    expect(entries().viral?.thinkingDefault).toBe("high");
    // Finish on another account names that account, which the starters made after it use.
    expect(await client.finishBot("viral", undefined, "acme:home")).toEqual({
      botId: "viral",
      missing: [],
      confirmed: { account: "acme:home", provider: "acme", model: "dev-1", effort: null },
    });
    expect(entries().viral?.model).toEqual({ primary: "acme/dev-1@acme:home", fallbacks: [] });
    expect(entries().viral).not.toHaveProperty("thinkingDefault");
    client.stop();
  });

  it("a bot list that can't be read after the write is no proof it was created: partial until a read shows it", async () => {
    const { client, fake, accounts } = await accountsClient();
    const list = fake.gateway.handlers["agents.list"]!;
    fake.gateway.handlers["agents.list"] = () => {
      throw new GatewayError({ code: "UNAVAILABLE", message: "cannot list bots" });
    };
    const made = await client.createBot({ ...input });
    expect(made.missing).toContain("listed");
    expect(accounts().creation).toMatchObject({ status: "partial", botId: "viral" });
    expect(accounts().creation?.error).toMatch(/reading the gateway's bot list afterwards failed/);
    fake.gateway.handlers["agents.list"] = list;
    expect((await client.finishBot("viral")).missing).toEqual([]);
    expect(client.state.bots.some((bot) => bot.id === "viral")).toBe(true);
    expect(fake.gateway.calls("agents.create")).toHaveLength(1);
    client.stop();
  });

  it("a read of the bot list asked before a bot is made and answered after it does not hide the bot", async () => {
    const { client, fake } = await accountsClient();
    const list = fake.gateway.handlers["agents.list"]!;
    const held = deferred<void>();
    let asked = false;
    // The next read takes the list as it is now, and answers only when let go.
    fake.gateway.handlers["agents.list"] = async (params) => {
      fake.gateway.handlers["agents.list"] = list;
      asked = true;
      const before = list(params);
      await held.promise;
      return before;
    };
    const reread = client.retryNow();
    await until(() => asked);
    expect(await client.createBot({ ...input })).toEqual({ botId: "viral", missing: [] });
    expect(client.state.bots.some((bot) => bot.id === "viral")).toBe(true);
    held.resolve();
    await reread;
    expect(client.state.bots.some((bot) => bot.id === "viral")).toBe(true);
    client.stop();
  });

  it("an answer lost to a dropped connection is followed by a look that waits for a list read that succeeds", async () => {
    const { client, fake, accounts } = await accountsClient();
    const create = fake.gateway.handlers["agents.create"]!;
    const list = fake.gateway.handlers["agents.list"]!;
    let refused = 0;
    fake.gateway.handlers["agents.create"] = async (params) => {
      await create(params);
      // The gateway made it, and its answer is lost; the first reads of the list fail too.
      fake.gateway.handlers["agents.list"] = (listParams) => {
        if (refused < 2) {
          refused += 1;
          throw new GatewayError({ code: "UNAVAILABLE", message: "gateway restarting" });
        }
        return list(listParams);
      };
      throw new GatewayError({ code: "UNAVAILABLE", message: "gateway restarting" });
    };
    expect((await client.createBot({ ...input })).botId).toBe("viral");
    expect(refused).toBe(2);
    expect(accounts().creation).toMatchObject({ status: "created", botId: "viral" });
    expect(fake.gateway.calls("agents.create")).toHaveLength(1);
    client.stop();
  });

  it("after an answer in doubt, a retry adopts only a bot that was not there before: never an older one of that name", async () => {
    const { client, fake, accounts } = await accountsClient();
    const create = fake.gateway.handlers["agents.create"]!;
    fake.gateway.handlers["agents.create"] = () => {
      throw new GatewayError({ code: "UNAVAILABLE", message: "gateway restarting" });
    };
    // Otto existed before: a Create named Otto that got no answer cannot have made it.
    await expect(client.createBot({ ...input, name: "Otto" })).rejects.toThrow();
    expect(accounts().creation).toMatchObject({ status: "failed", uncertain: true });
    fake.gateway.handlers["agents.create"] = () => {
      throw new GatewayError({ code: "INVALID_REQUEST", message: "agent already exists" });
    };
    await expect(client.createBot({ ...input, name: "Otto" })).rejects.toThrow();
    expect(fake.gateway.calls("config.patch")).toHaveLength(0);
    expect(fake.gateway.calls("sessions.create")).toHaveLength(0);
    expect(fake.prefs["clawtrate.bot-account.otto"]).toBeUndefined();
    // One the first Create made, absent before it and present now, is the one it made.
    const list = fake.gateway.handlers["agents.list"]!;
    fake.gateway.handlers["agents.create"] = async (params) => {
      await create(params);
      // The gateway made it, its answer is lost, and its list doesn't show it yet.
      fake.gateway.handlers["agents.list"] = (listParams) => {
        const answer = list(listParams) as { agents: Array<{ id: string }> };
        return { ...answer, agents: answer.agents.filter((bot) => bot.id !== "viral") };
      };
      throw new GatewayError({ code: "UNAVAILABLE", message: "gateway restarting" });
    };
    await expect(client.createBot({ ...input })).rejects.toThrow();
    expect(accounts().creation).toMatchObject({ status: "failed", uncertain: true });
    fake.gateway.handlers["agents.list"] = list;
    fake.gateway.handlers["agents.create"] = create;
    expect((await client.createBot({ ...input })).botId).toBe("viral");
    expect(fake.gateway.calls("agents.create")).toHaveLength(3);
    client.stop();
  });

  it("a bot written whose first task fails is reported with what exists and what is missing, and is finished by its id", async () => {
    const { client, fake, accounts } = await accountsClient();
    fake.gateway.handlers["sessions.create"] = () => {
      throw new GatewayError({ code: "UNAVAILABLE", message: "Task write failed" });
    };
    expect(await client.createBot({ ...input })).toEqual({ botId: "viral", missing: ["task"] });
    expect(accounts().creation).toMatchObject({
      status: "partial",
      botId: "viral",
      missing: ["task"],
      error: "Viral was created, but its first task was not made: Task write failed.",
    });
    // Create is not offered again for it: it exists.
    await expect(client.createBot({ ...input })).rejects.toThrow(/exists already/);
    fake.gateway.handlers["sessions.create"] = () => ({ ok: true });
    expect(await client.finishBot("viral")).toEqual({ botId: "viral", missing: [] });
    expect(accounts().creation).toMatchObject({ status: "created", missing: [] });
    expect(fake.gateway.calls("agents.create")).toHaveLength(1);
    expect(fake.gateway.calls("sessions.create")).toEqual([
      { key: "agent:viral:main", agentId: "viral", label: "Main" },
      { key: "agent:viral:main", agentId: "viral", label: "Main" },
    ]);
    client.stop();
  });

  it("an answer that the bot was saved but not applied is followed by a look for it, never by Create again", async () => {
    const { client, fake, accounts } = await accountsClient();
    const create = fake.gateway.handlers["agents.create"]!;
    fake.gateway.handlers["agents.create"] = async (params) => {
      await create(params);
      throw new GatewayError({
        code: "UNAVAILABLE",
        message:
          "Agent configuration was saved but its application to the active Gateway was not confirmed",
      });
    };
    expect(await client.createBot({ ...input })).toEqual({ botId: "viral", missing: [] });
    expect(accounts().creation).toMatchObject({ status: "created", botId: "viral" });
    expect(fake.gateway.calls("agents.create")).toHaveLength(1);
    expect(binding(accounts(), "viral")).toMatchObject({ account: "acme:work", fallbacks: [] });
    client.stop();
  });

  it("an answer that settles nothing, with no bot found, fails; the next Create looks for the bot before asking again", async () => {
    const { client, fake, accounts } = await accountsClient();
    fake.gateway.handlers["agents.create"] = () => {
      throw new GatewayError({ code: "UNAVAILABLE", message: "gateway restarting" });
    };
    await expect(client.createBot({ ...input })).rejects.toThrow();
    expect(accounts().creation).toMatchObject({ status: "failed", uncertain: true });
    expect(accounts().creation?.error).toMatch(/did not say whether Viral was made/);
    // The gateway did make it, as it turns out.
    fake.bots.push({ id: "viral", name: "Viral" });
    fake.seedWorkspace("viral");
    expect(await client.createBot({ ...input })).toEqual({ botId: "viral", missing: [] });
    expect(fake.gateway.calls("agents.create")).toHaveLength(1);
    client.stop();
  });

  it("F-504: first setup's uncertain Create names the account its retry sends, through the retry too", async () => {
    const { client, fake, accounts } = await accountsClient();
    fake.gateway.handlers["models.probe"] = () => ({
      provider: "acme",
      status: "ok",
      results: [{ profileId: "acme:work", status: "ok", label: "Profile Work · acme/dev-1" }],
    });
    fake.gateway.handlers["agents.create"] = () => {
      throw new GatewayError({ code: "UNAVAILABLE", message: "gateway restarting" });
    };
    await expect(client.createBot({ ...input, verifyAccountModel: true })).rejects.toThrow();
    expect(accounts().creation).toMatchObject({ uncertain: true, accountChecked: "acme:work" });
    // A retry that names another account still sends the first attempt's plan, and says so.
    await expect(
      client.createBot({ ...input, account: "acme:home", verifyAccountModel: true }),
    ).rejects.toThrow();
    expect(accounts().creation).toMatchObject({ uncertain: true, accountChecked: "acme:work" });
    expect(fake.gateway.calls("agents.create")).toEqual([
      expect.objectContaining({ model: "acme/dev-1@acme:work" }),
      expect.objectContaining({ model: "acme/dev-1@acme:work" }),
    ]);
    client.stop();
  });

  it("keeps an uncertain Create when every recovery read fails and finishes it once the list returns", async () => {
    const { client, fake, accounts } = await accountsClient();
    const viewer = createBridgeSession(client);
    const command = { type: "createBot", ...input, stamp: stampOn("gateway-a", client) } as const;
    const list = fake.gateway.handlers["agents.list"]!;
    const create = fake.gateway.handlers["agents.create"]!;
    try {
      fake.gateway.handlers["agents.create"] = () => {
        throw new GatewayError({ code: "UNAVAILABLE", message: "create answer unavailable" });
      };
      await expect(viewer.apply(command)).rejects.toThrow("create answer unavailable");
      client.dismissBotCreation();
      await expect(viewer.apply({ ...command, name: "Juniper" })).rejects.toThrow(
        "Check whether Viral was created before making another bot.",
      );
      expect(fake.gateway.calls("agents.create")).toHaveLength(1);
      fake.bots.push({ id: "viral", name: "Viral" });
      fake.seedWorkspace("viral");
      fake.seedWorkspace("viral");
      fake.gateway.handlers["agents.create"] = create;
      fake.gateway.handlers["agents.list"] = () => {
        throw new GatewayError({ code: "UNAVAILABLE", message: "list unavailable" });
      };

      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const retry = viewer.apply(command).catch((error: Error) => error);
      await vi.advanceTimersByTimeAsync(31_000);
      expect(fake.gateway.calls("agents.create")).toHaveLength(1);
      expect(await retry).toMatchObject({ message: "The gateway's bot list could not be read." });
      expect(accounts().creation).toMatchObject({
        status: "failed",
        uncertain: true,
        error: expect.stringContaining("bot list could not be read"),
      });

      vi.useRealTimers();
      fake.gateway.handlers["agents.list"] = list;
      expect(await viewer.apply(command)).toEqual({ botId: "viral", missing: [] });
      expect(fake.gateway.calls("agents.create")).toHaveLength(1);
    } finally {
      vi.useRealTimers();
      client.stop();
    }
  });

  it("a refusal that establishes nothing was written fails at once, and is not uncertain", async () => {
    const { client, fake, accounts } = await accountsClient();
    fake.gateway.handlers["agents.create"] = () => {
      throw new GatewayError({ code: "INVALID_REQUEST", message: 'agent "viral" already exists' });
    };
    await expect(client.createBot({ ...input })).rejects.toThrow(/already exists/);
    expect(accounts().creation).toMatchObject({ status: "failed", uncertain: false });
    client.stop();
  });

  it("a bot Clawtrate set whose model has no fallback list is reported, also after a restart", async () => {
    const fake = new AccountsGateway();
    fake.prefs["clawtrate.bot-account.pip"] = { mode: "account", account: "acme:home" };
    (
      (fake.config.agents as Record<string, unknown>).entries as Record<
        string,
        Record<string, unknown>
      >
    ).pip!.model = "acme/dev-1@acme:home";
    const { client, accounts } = await accountsClient({ gateway: fake });
    expect(binding(accounts(), "pip")).toMatchObject({ fallbacks: null, fallbacksUnwritten: true });
    // A bot Clawtrate never set is not its to report.
    expect(binding(accounts(), "otto").fallbacksUnwritten).toBe(false);
    client.stop();
  });
});

describe("a bot made in New bot starts as itself, without OpenClaw's first-run questions", () => {
  const input = {
    name: "Viral",
    avatar: PICTURE,
    account: "acme:work",
    provider: "acme",
    model: "dev-1",
    effort: null,
  } as const;
  const sha256 = (text: string) => sha256Hex(utf8Bytes(text));
  const sent = (fake: AccountsGateway) =>
    (fake.gateway as unknown as { requests: Array<{ method: string }> }).requests.map(
      (each) => each.method,
    );

  it("gets Clawtrate's guides at the top of its AGENTS.md, on a device that had turned them off too", async () => {
    // What builds before #795 kept for their switch, off included: nothing reads it now.
    for (const stored of [null, { on: true, bots: [] }, { on: false, bots: [] }]) {
      const fake = new AccountsGateway();
      fake.identity = "gw-guides";
      const { client, storage } = await accountsClient({ gateway: fake, guides: true });
      if (stored) await storage.set("clawtrate.guides.gw-guides", JSON.stringify(stored));
      expect(await client.createBot({ ...input })).toEqual({ botId: "viral", missing: [] });
      expect(fake.files.get("viral")!.get("AGENTS.md")).toBe(withSection("# AGENTS.md\n"));
      // Nothing else of the bot's, or of another bot's, was written for it.
      expect(
        fake.gateway
          .calls("agents.files.set")
          .map(
            (call) => `${(call as { agentId: string }).agentId}/${(call as { name: string }).name}`,
          ),
      ).toEqual(["viral/IDENTITY.md", "viral/AGENTS.md"]);
      client.stop();
    }
  });

  it("gets no guides on a connection other than the one it was made on", async () => {
    const fake = new AccountsGateway();
    fake.identity = "gw-guides";
    const { client } = await accountsClient({ gateway: fake, guides: true });
    // As the new bot's AGENTS.md is read for its guides, the connection is replaced by a new one
    // to the same gateway. Once: the new connection's own reads go through as usual.
    let switched = false;
    const get = fake.gateway.handlers["agents.files.get"]!;
    fake.gateway.handlers["agents.files.get"] = async (params) => {
      const { agentId, name } = params as { agentId: string; name: string };
      if (!switched && agentId === "viral" && name === "AGENTS.md") {
        switched = true;
        const was = client.state.connection.connectedAt;
        fake.gateway.dropAll();
        await until(
          () =>
            client.state.connection.status === "connected" &&
            client.state.connection.connectedAt !== was,
        );
      }
      return get(params);
    };
    expect(await client.createBot({ ...input })).toEqual({ botId: "viral", missing: [] });
    expect(switched).toBe(true);
    // As the creation ends: the new connection gets the guides only from its own change after
    // its connect, never from the creation's.
    expect(fake.files.get("viral")!.get("AGENTS.md")).toBe("# AGENTS.md\n");
    expect(
      fake.gateway
        .calls("agents.files.set")
        .filter((call) => (call as { name: string }).name === "AGENTS.md"),
    ).toEqual([]);
    client.stop();
  });

  it("gets no guides when its AGENTS.md is already long enough to be cut from a prompt", async () => {
    const fake = new AccountsGateway();
    fake.identity = "gw-guides";
    const long = `# AGENTS.md\n${"x".repeat(19_000)}\n`;
    const create = fake.gateway.handlers["agents.create"]!;
    fake.gateway.handlers["agents.create"] = (params) => {
      const made = create(params) as { agentId: string };
      fake.files.get(made.agentId)!.set("AGENTS.md", long);
      return made;
    };
    const { client } = await accountsClient({ gateway: fake, guides: true });
    expect(await client.createBot({ ...input })).toEqual({ botId: "viral", missing: [] });
    expect(fake.files.get("viral")!.get("AGENTS.md")).toBe(long);
    client.stop();
  });

  it("is made even when its guides can't be written", async () => {
    const fake = new AccountsGateway();
    fake.identity = "gw-guides";
    const set = fake.gateway.handlers["agents.files.set"]!;
    fake.gateway.handlers["agents.files.set"] = (params) => {
      if ((params as { name: string }).name === "AGENTS.md") throw new Error("disk full");
      return set(params);
    };
    const { client } = await accountsClient({ gateway: fake, guides: true });
    expect(await client.createBot({ ...input })).toEqual({ botId: "viral", missing: [] });
    expect(fake.files.get("viral")!.get("AGENTS.md")).toBe("# AGENTS.md\n");
    client.stop();
  });

  it("right after agents.create, writes its name into IDENTITY.md, held to the template it read, and keeps the other starting files", async () => {
    const { client, fake, accounts } = await accountsClient();
    expect(await client.createBot({ ...input })).toEqual({ botId: "viral", missing: [] });
    expect(fake.gateway.calls("agents.files.set")).toEqual([
      {
        agentId: "viral",
        name: "IDENTITY.md",
        content: identityFile("Viral", true),
        expectedHash: sha256(IDENTITY_TEMPLATE),
      },
    ]);
    // The first write after the bot is made, before any other step.
    const order = sent(fake);
    const after = order.slice(order.indexOf("agents.create") + 1);
    expect(after.slice(0, 3)).toEqual(["agents.files.get", "agents.files.get", "agents.files.set"]);
    const files = fake.files.get("viral")!;
    expect(files.get("IDENTITY.md")).toMatch(/^- \*\*Name:\*\* Viral$/m);
    expect([...files.keys()]).toEqual([
      "AGENTS.md",
      "SOUL.md",
      "IDENTITY.md",
      "USER.md",
      "BOOTSTRAP.md",
    ]);
    expect(files.get("AGENTS.md")).toBe("# AGENTS.md\n");
    // The picture stays where agents.create put it, with the bot; the file is never a copy of it.
    expect(files.get("IDENTITY.md")).not.toContain("data:");
    expect(fake.gateway.calls("agents.update")).toEqual([]);
    expect(accounts().creation).toMatchObject({ status: "created", botId: "viral", missing: [] });
    client.stop();
  });

  it("writes nothing when the new workspace has no first run to end", async () => {
    const { client, fake } = await accountsClient();
    const create = fake.gateway.handlers["agents.create"]!;
    fake.gateway.handlers["agents.create"] = async (params) => {
      const made = (await create(params)) as { agentId: string };
      fake.files.get(made.agentId)!.delete("BOOTSTRAP.md");
      return made;
    };
    expect(await client.createBot({ ...input })).toEqual({ botId: "viral", missing: [] });
    expect(fake.gateway.calls("agents.files.set")).toEqual([]);
    expect(fake.files.get("viral")!.get("IDENTITY.md")).toBe(IDENTITY_TEMPLATE);
    client.stop();
  });

  it("a refused write leaves it partial, with the first run still on, and Finish ends it without creating again", async () => {
    const { client, fake, accounts } = await accountsClient();
    fake.failFileSet = "workspace unavailable";
    expect(await client.createBot({ ...input })).toEqual({ botId: "viral", missing: ["identity"] });
    expect(accounts().creation).toMatchObject({
      status: "partial",
      botId: "viral",
      missing: ["identity"],
    });
    expect(accounts().creation?.error).toMatch(
      /Viral was created, but OpenClaw's first-run questions were not turned off: workspace unavailable/,
    );
    expect(fake.files.get("viral")!.get("IDENTITY.md")).toBe(IDENTITY_TEMPLATE);
    // The later steps still went through.
    expect(fake.gateway.calls("sessions.create")).toHaveLength(1);
    expect(await client.finishBot("viral")).toEqual({ botId: "viral", missing: [] });
    expect(fake.files.get("viral")!.get("IDENTITY.md")).toBe(identityFile("Viral", true));
    expect(fake.gateway.calls("agents.create")).toHaveLength(1);
    expect(fake.gateway.calls("sessions.create")).toHaveLength(1);
    expect(accounts().creation).toMatchObject({ status: "created", botId: "viral" });
    client.stop();
  });

  it("never writes over an IDENTITY.md changed after it was read: partial, and Finish reads it again", async () => {
    const { client, fake } = await accountsClient();
    const get = fake.gateway.handlers["agents.files.get"]!;
    let changed = false;
    fake.gateway.handlers["agents.files.get"] = async (params) => {
      const answer = await get(params);
      const { agentId, name } = params as { agentId: string; name: string };
      if (name === "IDENTITY.md" && !changed) {
        changed = true;
        fake.files.get(agentId)!.set("IDENTITY.md", "# IDENTITY.md\n\n- Name: Someone else\n");
      }
      return answer;
    };
    expect(await client.createBot({ ...input })).toEqual({ botId: "viral", missing: ["identity"] });
    expect(fake.files.get("viral")!.get("IDENTITY.md")).toContain("Someone else");
    expect(await client.finishBot("viral")).toEqual({ botId: "viral", missing: [] });
    expect(fake.gateway.calls("agents.files.set").at(-1)).toMatchObject({
      expectedHash: sha256("# IDENTITY.md\n\n- Name: Someone else\n"),
    });
    client.stop();
  });

  it("a Finish of something else never touches the workspace", async () => {
    const { client, fake } = await accountsClient();
    fake.failPatch = "the gateway refused the patch";
    expect(await client.createBot({ ...input })).toEqual({
      botId: "viral",
      missing: ["fallbacks"],
    });
    const files = fake.gateway.calls("agents.files.get").length;
    expect(await client.finishBot("viral")).toEqual({ botId: "viral", missing: [] });
    expect(fake.gateway.calls("agents.files.get")).toHaveLength(files);
    expect(fake.gateway.calls("agents.files.set")).toHaveLength(1);
    client.stop();
  });

  it("carries only the new name after the gateway renames the bot", async () => {
    const { client, fake } = await accountsClient();
    await client.createBot({ ...input, name: "Maple" });
    await fake.gateway.handlers["agents.update"]!({ agentId: "maple", name: "Juniper" });
    const file = fake.files.get("maple")!.get("IDENTITY.md")!;
    expect(file).toMatch(/^- Name: Juniper$/m);
    expect(file).not.toContain("Maple");
    client.stop();
  });

  it("leaves another bot's identity, settings and files exactly as they were, after Create and after Finish", async () => {
    const { client, fake } = await accountsClient();
    fake.seedWorkspace("otto");
    fake.files.get("otto")!.set("IDENTITY.md", "# IDENTITY.md - Who Am I?\n\n- Name: Otto\n");
    const otto = () =>
      JSON.stringify({
        bot: fake.bots.find((each) => each.id === "otto"),
        entry: (fake.config.agents as { entries: Record<string, unknown> }).entries.otto,
        files: [...fake.files.get("otto")!],
      });
    const before = otto();
    const named = () =>
      [...fake.gateway.calls("agents.files.get"), ...fake.gateway.calls("agents.files.set")].map(
        (call) => (call as { agentId: string }).agentId,
      );
    fake.failFileSet = "workspace unavailable";
    expect(await client.createBot({ ...input })).toEqual({ botId: "viral", missing: ["identity"] });
    expect(otto()).toBe(before);
    expect(await client.finishBot("viral")).toEqual({ botId: "viral", missing: [] });
    expect(otto()).toBe(before);
    expect(new Set(named())).toEqual(new Set(["viral"]));
    client.stop();
  });

  it("names the bot, and names a picture only when one was chosen, in lines the gateway reads", () => {
    expect(identityFile("  Maple \n Leaf ", false)).toBe(
      "# IDENTITY.md - Who Am I?\n\n- **Name:** Maple Leaf\n\nYour name was chosen in Clawtrate when you were made. Keep it unless the person asks for another.\n\nWhen the person gives you a new name, change only the `- Name:` line above. Clawtrate shows it as your name after your turn; there is nothing for the person to confirm. Don't change the gateway's settings for it.\n",
    );
    const withPicture = identityFile("Maple", true);
    expect(withPicture).toMatch(/^- \*\*Picture:\*\* chosen in Clawtrate/m);
    expect(withPicture).toContain("Keep both. Don't make or save another picture");
    // The gateway reads `- Avatar:` as a picture; the file never has one.
    expect(withPicture).not.toMatch(/^- \*{0,2}avatar/im);
  });
});

describe("labels", () => {
  it("a label that reads like another's, differing only in spaces or case, is refused", () => {
    const others = [
      {
        id: "acme:home",
        provider: "acme",
        label: "My  plan",
        type: "oauth",
        status: "ok",
        expiresAt: null,
        kind: "subscription" as const,
        made: "sign-in" as const,
        keptBy: null,
        logoutSupported: true,
      },
    ];
    expect(labelProblem(others, "acme:work", "my plan")).toMatch(/Another Acme account/);
    expect(labelProblem(others, "acme:work", " MY   PLAN ")).toMatch(/Another Acme account/);
    expect(labelProblem(others, "acme:work", "My plans")).toBeNull();
  });
});

describe("how an account was made", () => {
  it("a record that says only key says nothing of where it was entered: it is read as not known", async () => {
    const fake = new AccountsGateway();
    fake.prefs["clawtrate.account-kind.acme:work"] = "key";
    const { client, accounts } = await accountsClient({ gateway: fake });
    expect(accounts().accounts.find((a) => a.id === "acme:work")).toMatchObject({
      kind: "key",
      made: null,
    });
    client.stop();
  });

  it("tells a key typed into Clawtrate from a key a browser sign-in saved", async () => {
    const fake = new AccountsGateway();
    fake.prefs["clawtrate.account-kind.acme:work"] = "typed-key";
    fake.prefs["clawtrate.account-kind.acme:home"] = "sign-in-key";
    const { client, accounts } = await accountsClient({ gateway: fake });
    try {
      const find = (id: string) => accounts().accounts.find((a) => a.id === id);
      expect(find("acme:work")).toMatchObject({ kind: "key", made: "typed" });
      expect(find("acme:home")).toMatchObject({ kind: "key", made: "sign-in" });
      // An account Clawtrate has no record of was added on the gateway.
      expect(find("globex:team") ?? find("acme:studio")).toMatchObject({
        kind: "gateway",
        made: null,
      });
    } finally {
      client.stop();
    }
  });
});

describe("sign-ins, through the gateway's own methods", () => {
  it("F-504: a sign-in carries the id the screen that started it sent, so that screen knows it", async () => {
    const { client, accounts } = await accountsClient({ setupTokenSignIn: false });
    await client.startSignIn(CHOICES.browser, null, "clawtrate-made-up-screen-2");
    expect(accounts().signIn?.request).toBe("clawtrate-made-up-screen-2");
    client.stop();
  });

  it("keeps a reused viewer ID from attaching a failed sign-in's readback to its replacement", async () => {
    const fake = new AccountsGateway();
    fake.nextEnding = { outcome: "refuse" };
    const { client, accounts } = await accountsClient({ gateway: fake, setupTokenSignIn: false });
    const viewerId = "viewer-reused-request";
    const { promise: held, resolve: release } = Promise.withResolvers<void>();
    let reading = false;
    try {
      await client.startSignIn(CHOICES.browser, null, viewerId);
      const first = accounts().signIn!.id;
      const status = fake.gateway.handlers["models.authStatus"]!;
      fake.gateway.handlers["models.authStatus"] = (params) => {
        reading = true;
        return held.then(() => status(params));
      };
      const failure = client.answerSignIn("made-up-refused-code");
      await until(() => reading && accounts().signIn?.stage === "failed");

      fake.nextEnding = { outcome: "approve", account: "travel" };
      await client.startSignIn(CHOICES.browser, null, viewerId);
      const replacement = accounts().signIn;
      expect(replacement).toMatchObject({ stage: "entering", result: null });
      release();
      await failure;
      expect(accounts().signIn).toMatchObject({
        id: replacement?.id,
        stage: "entering",
        result: null,
      });
      expect(replacement?.id).not.toBe(first);

      const code = "made-up-replacement-code";
      await client.answerSignIn(code);
      expect(fake.gateway.calls("wizard.next")).toContainEqual({
        sessionId: replacement?.id,
        answer: { stepId: "paste", value: code },
      });
    } finally {
      release();
      client.stop();
    }
  });

  it("a cancel sent with a reused viewer ID never ends the replacement sign-in", async () => {
    const fake = new AccountsGateway();
    fake.nextEnding = { outcome: "refuse" };
    const { client, accounts } = await accountsClient({ gateway: fake, setupTokenSignIn: false });
    const viewerId = "viewer-reused-cancel";
    try {
      await client.startSignIn(CHOICES.browser, null, viewerId);
      await client.answerSignIn("made-up-refused-code");
      await until(() => accounts().signIn?.stage === "failed" && accounts().signIn?.result != null);
      await client.dismissSignIn();

      fake.nextEnding = { outcome: "approve", account: "travel" };
      await client.startSignIn(CHOICES.browser, null, viewerId);
      const replacement = accounts().signIn!;
      // The first attempt's cancel, arriving late, names the replacement's viewer ID too.
      await expect(client.cancelSignIn(viewerId)).resolves.toEqual({ cancelled: false });
      expect(fake.gateway.calls("wizard.cancel")).toEqual([]);
      expect(accounts().signIn).toMatchObject({ id: replacement.id, stage: "entering" });
      await expect(client.cancelSignIn(replacement.id)).resolves.toEqual({ cancelled: true });
    } finally {
      client.stop();
    }
  });

  it("a step it can't read leaves the sign-in unsure, with the accounts and the bot's model read after it", async () => {
    const fake = new AccountsGateway();
    const { client, accounts } = await accountsClient({ gateway: fake });
    try {
      await client.startSignIn(CHOICES.browser, null);
      const forBot = accounts().signIn!.forBot;
      const entries = (fake.config.agents as { entries: Record<string, Record<string, unknown>> })
        .entries;
      entries[forBot] = { ...entries[forBot], model: { primary: "acme/dev-2" } };
      // The gateway saves the account, then answers with a step that has no id.
      fake.gateway.handlers["wizard.next"] = () => {
        fake.shared.push({ id: "acme:made-up", provider: "acme", type: "oauth" });
        return { done: false, step: { type: "text" } };
      };
      await client.answerSignIn("made-up-code");
      await until(() => accounts().signIn?.result != null);
      expect(accounts().signIn).toMatchObject({
        stage: "failed",
        unsure: true,
        error: "The gateway sent a step Clawtrate can't read.",
        result: { added: ["acme:made-up"], model: "acme/dev-2" },
      });

      // Check again reads the accounts as the gateway has them now, and stays unsure.
      fake.shared = fake.shared.filter((profile) => profile.id !== "acme:made-up");
      await client.recheckSignIn();
      expect(accounts().signIn).toMatchObject({
        stage: "failed",
        unsure: true,
        result: { added: [], model: "acme/dev-2" },
      });
    } finally {
      client.stop();
    }
  });

  it("a step it can't read has its session cancelled on the same gateway, and stays unsure", async () => {
    const fake = new AccountsGateway();
    const { client, accounts } = await accountsClient({ gateway: fake });
    try {
      await client.startSignIn(CHOICES.browser, null);
      const id = accounts().signIn!.id;
      fake.gateway.handlers["wizard.next"] = () => ({ done: false, step: { type: "text" } });
      await client.answerSignIn("made-up-code");
      await until(() => accounts().signIn?.result != null);
      expect(fake.gateway.calls("wizard.cancel")).toEqual([{ sessionId: id }]);
      expect(accounts().signIn).toMatchObject({ id, stage: "failed", unsure: true });
    } finally {
      client.stop();
    }
  });

  it("an unsure ending leaves out a model read back that carries what was typed", async () => {
    const fake = new AccountsGateway();
    const { client, accounts } = await accountsClient({ gateway: fake });
    const code = "made-up-echoed-code";
    try {
      await client.startSignIn(CHOICES.browser, null);
      const forBot = accounts().signIn!.forBot;
      const entries = (fake.config.agents as { entries: Record<string, Record<string, unknown>> })
        .entries;
      // The gateway echoes the submitted value into the bot's primary model.
      fake.gateway.handlers["wizard.next"] = () => {
        entries[forBot] = { ...entries[forBot], model: { primary: `acme/${code}` } };
        return { done: false, step: { type: "text" } };
      };
      await client.answerSignIn(code);
      await until(() => accounts().signIn?.result != null);
      expect(accounts().signIn).toMatchObject({ unsure: true, result: { model: null } });
      expect(JSON.stringify(accounts().signIn)).not.toContain(code);

      // What was typed is forgotten once the sign-in has ended: Check again can't scrub the model,
      // so it leaves it out.
      await client.recheckSignIn();
      expect(accounts().signIn).toMatchObject({ unsure: true, result: { added: [], model: null } });
      expect(JSON.stringify(accounts().signIn)).not.toContain(code);
    } finally {
      client.stop();
    }
  });

  it("a Check again begun while the ending's read finishes keeps the model it reads", async () => {
    const fake = new AccountsGateway();
    const { client, accounts } = await accountsClient({ gateway: fake });
    try {
      await client.startSignIn(CHOICES.browser, null);
      const forBot = accounts().signIn!.forBot;
      const entries = (fake.config.agents as { entries: Record<string, Record<string, unknown>> })
        .entries;
      entries[forBot] = { ...entries[forBot], model: { primary: "acme/dev-2" } };
      fake.gateway.handlers["wizard.next"] = () => ({ done: false, step: { type: "text" } });
      // The ending's model read answers; its accounts read after publishing is held, and so is the
      // Check again's model read, until the ending's read has finished.
      const get = fake.gateway.handlers["config.get"]!;
      const ending = Promise.withResolvers<void>();
      const again = Promise.withResolvers<void>();
      let rechecking = false;
      let endingHeld = false;
      let againHeld = false;
      fake.gateway.handlers["config.get"] = (params) => {
        if (!rechecking && !endingHeld && accounts().signIn?.result != null) {
          endingHeld = true;
          return ending.promise.then(() => get(params));
        }
        if (rechecking && !againHeld) {
          againHeld = true;
          return again.promise.then(() => get(params));
        }
        return get(params);
      };
      const answering = client.answerSignIn("made-up-code");
      await until(() => endingHeld && accounts().signIn?.result != null);
      expect(accounts().signIn).toMatchObject({ unsure: true, result: { model: "acme/dev-2" } });
      rechecking = true;
      const checking = client.recheckSignIn();
      await until(() => againHeld);
      ending.resolve();
      await answering;
      again.resolve();
      await checking;
      // The older read left the finish to the newer one, which says the model it read.
      expect(accounts().signIn).toMatchObject({ unsure: true, result: { model: "acme/dev-2" } });
    } finally {
      client.stop();
    }
  });

  it("two overlapping Check again presses publish only the newer read", async () => {
    const fake = new AccountsGateway();
    const { client, accounts } = await accountsClient({ gateway: fake });
    try {
      // Its first step can't be read: an unsure end with nothing typed, whose model is read.
      fake.gateway.handlers["wizard.next"] = () => {
        fake.shared.push({ id: "acme:made-up", provider: "acme", type: "oauth" });
        return { done: false, step: { type: "text" } };
      };
      await client.startSignIn(CHOICES.browser, null);
      await until(() => accounts().signIn?.result != null);
      const forBot = accounts().signIn!.forBot;
      const entries = (fake.config.agents as { entries: Record<string, Record<string, unknown>> })
        .entries;
      entries[forBot] = { ...entries[forBot], model: { primary: "acme/dev-2" } };

      // The first press's model read is held until the second press has published.
      const get = fake.gateway.handlers["config.get"]!;
      const { promise: held, resolve: release } = Promise.withResolvers<void>();
      let holding = true;
      let waiting = false;
      fake.gateway.handlers["config.get"] = (params) => {
        if (!holding) return get(params);
        holding = false;
        waiting = true;
        return held.then(() => get(params));
      };
      const older = client.recheckSignIn();
      await until(() => waiting);
      fake.shared = fake.shared.filter((profile) => profile.id !== "acme:made-up");
      entries[forBot] = { ...entries[forBot], model: { primary: "acme/dev-3" } };
      await client.recheckSignIn();
      const newer = { added: [], model: "acme/dev-3" };
      expect(accounts().signIn).toMatchObject({ unsure: true, result: newer });
      release();
      await older;
      expect(accounts().signIn).toMatchObject({ stage: "failed", unsure: true, result: newer });
    } finally {
      client.stop();
    }
  });

  it("an unsure read that finishes after its connection closed is dropped, and read again on the next one", async () => {
    const fake = new AccountsGateway();
    const { client, accounts } = await accountsClient({ gateway: fake });
    try {
      await client.startSignIn(CHOICES.browser, null);
      // The gateway saves the account, then answers with a step that has no id.
      fake.gateway.handlers["wizard.next"] = () => {
        fake.shared.push({ id: "acme:made-up", provider: "acme", type: "oauth" });
        return { done: false, step: { type: "text" } };
      };
      // The model read after it is held until the connection has closed.
      const get = fake.gateway.handlers["config.get"]!;
      const { promise: held, resolve: release } = Promise.withResolvers<void>();
      let waiting = false;
      fake.gateway.handlers["config.get"] = (params) => {
        waiting = true;
        return held.then(() => get(params));
      };
      const answering = client.answerSignIn("made-up-code").catch(() => {});
      await until(() => waiting);
      fake.gateway.dropAll();
      await until(() => client.state.connection.status !== "connected");
      release();
      await answering;
      await new Promise<void>((resolve) => setTimeout(resolve, 20));
      // What the closed connection's gateway listed is not published as this sign-in's result.
      expect(accounts().signIn?.result ?? null).toBeNull();
      // The next connection reads it again, and the sign-in stays unsure.
      await until(() => client.state.connection.status === "connected", 8000);
      await until(() => accounts().signIn?.result != null);
      expect(accounts().signIn).toMatchObject({
        stage: "failed",
        unsure: true,
        result: { added: ["acme:made-up"] },
      });
    } finally {
      client.stop();
    }
  });

  it("Check again compares with the accounts the answer was sent against", async () => {
    const fake = new AccountsGateway();
    const { client, accounts } = await accountsClient({ gateway: fake });
    try {
      await client.startSignIn(CHOICES.browser, null);
      // While the sign-in waits for its code, an account appears and the page reads it.
      fake.shared.push({ id: "acme:meanwhile", provider: "acme", type: "oauth" });
      await client.refreshAccounts();
      expect(accounts().accounts.some((a) => a.id === "acme:meanwhile")).toBe(true);
      fake.gateway.handlers["wizard.next"] = () => ({ done: false, step: { type: "text" } });
      await client.answerSignIn("made-up-code");
      await until(() => accounts().signIn?.result != null);
      expect(accounts().signIn).toMatchObject({ unsure: true, result: { added: [] } });

      // Nothing changed on the gateway: Check again finds nothing new either.
      await client.recheckSignIn();
      expect(accounts().signIn).toMatchObject({ unsure: true, result: { added: [] } });
    } finally {
      client.stop();
    }
  });

  it("a sign-in the gateway refused is not unsure, and its read after it has no model", async () => {
    const fake = new AccountsGateway();
    fake.nextEnding = { outcome: "refuse" };
    const { client, accounts } = await accountsClient({ gateway: fake });
    try {
      await client.startSignIn(CHOICES.browser, null);
      await client.answerSignIn("made-up-refused-code");
      await until(() => accounts().signIn?.result != null);
      expect(accounts().signIn).toMatchObject({
        stage: "failed",
        unsure: false,
        result: { model: null },
      });
    } finally {
      client.stop();
    }
  });

  it("F-504: a sign-in on the gateway's only canonical main is shared", async () => {
    const fake = new AccountsGateway();
    fake.bots = [{ id: "main", name: "Main" }];
    fake.shared = [];
    const { client, accounts } = await accountsClient({ gateway: fake });
    await client.startSignIn(CHOICES.device, null);
    fake.answerDevice();
    await until(() => accounts().signIn?.stage === "connected");
    expect(accounts().signIn?.result).toMatchObject({
      added: ["acme:travel"],
      landed: "shared",
      keptBy: null,
    });
    client.stop();
  });

  it("a link and a code: starting, waiting with the code and the link, connected, and where it landed", async () => {
    const fake = new AccountsGateway();
    fake.orders.otto = { acme: ["acme:work"] };
    const { client, accounts } = await accountsClient({ gateway: fake });
    const started = client.startSignIn(CHOICES.device, "pip");
    expect(accounts().signIn).toMatchObject({
      stage: "starting",
      forBot: "main",
      keptOnly: false,
      flow: "code",
    });
    await started;
    expect(accounts().signIn).toMatchObject({
      stage: "waiting",
      step: {
        code: "QK4F-7PZD",
        expiresInMinutes: 15,
        url: "http://127.0.0.1:1/scripted/signin/device?code=QK4F-7PZD",
      },
    });
    const login = fake.gateway.calls("models.authLogin")[0] as {
      agentId: string;
      authChoice: string;
    };
    expect(login).toMatchObject({ agentId: "main", authChoice: CHOICES.device });
    fake.answerDevice();
    await until(() => accounts().signIn?.stage === "connected");
    // The read after it: the target's view and another bot's, refreshed.
    expect(accounts().signIn?.result).toMatchObject({
      added: ["acme:travel"],
      landed: "shared",
      keptBy: null,
      readFailed: false,
    });
    // Otto's lock was checked after the sign-in.
    expect(accounts().signIn?.result?.locks).toEqual([
      { botId: "otto", account: "acme:work", outcome: "kept" },
    ]);
    expect(fake.prefs["clawtrate.account-kind.acme:travel"]).toBe("subscription");
    expect(accounts().accounts.find((a) => a.id === "acme:travel")).toMatchObject({
      kind: "subscription",
      made: "sign-in",
      keptBy: null,
    });
    client.stop();
  });

  it("a sign-in that adds the new account to a locked bot's order says the lock widened", async () => {
    const fake = new AccountsGateway();
    fake.orders.main = { acme: ["acme:work"] };
    (
      (fake.config.agents as Record<string, unknown>).entries as Record<
        string,
        Record<string, unknown>
      >
    ).main!.model = {
      primary: "acme/dev-1@acme:work",
      fallbacks: [],
    };
    const { client, accounts } = await accountsClient({ gateway: fake });
    expect(accountWord(binding(accounts(), "main"))).toBe("locked");
    await client.startSignIn(CHOICES.device, null);
    fake.answerDevice();
    await until(() => accounts().signIn?.stage === "connected");
    expect(accounts().signIn?.result?.locks).toEqual([
      { botId: "main", account: "acme:work", outcome: "widened" },
    ]);
    client.stop();
  });

  it("a lock check that fails after a sign-in is unchecked: it never says the lock widened", async () => {
    const fake = new AccountsGateway();
    fake.orders.pip = { acme: ["acme:home"] };
    const { client, accounts } = await accountsClient({ gateway: fake });
    expect(accountWord(binding(accounts(), "pip"))).toBe("locked");
    await client.startSignIn(CHOICES.device, null);
    // The read after the sign-in reads main and one other bot; only Pip's own check fails.
    fake.failStatusFor = "pip";
    fake.answerDevice();
    await until(() => accounts().signIn?.stage === "connected");
    expect(accounts().signIn?.result?.locks).toEqual([
      { botId: "pip", account: "acme:home", outcome: "unchecked" },
    ]);
    client.stop();
  });

  for (const [outcome, stage] of [
    ["refuse", "failed"],
    ["expire", "expired"],
  ] as const) {
    it(`a link and a code that ends ${stage}: the gateway's words, and a read of what it now has`, async () => {
      const fake = new AccountsGateway();
      fake.nextEnding = { outcome };
      const { client, accounts } = await accountsClient({ gateway: fake });
      await client.startSignIn(CHOICES.device, null);
      fake.answerDevice();
      await until(
        () => accounts().signIn?.result !== null && accounts().signIn?.result !== undefined,
      );
      expect(accounts().signIn).toMatchObject({ stage });
      expect(accounts().signIn?.error).toMatch(outcome === "refuse" ? /refused/ : /expired/);
      expect(accounts().signIn?.result).toMatchObject({ added: [], readFailed: false });
      client.stop();
    });
  }

  it("cancelled: wizard.cancel, then what the gateway now has", async () => {
    const { client, fake, accounts } = await accountsClient();
    await client.startSignIn(CHOICES.device, null);
    await client.cancelSignIn();
    expect(fake.gateway.calls("wizard.cancel")).toHaveLength(1);
    await until(() => accounts().signIn?.result !== null);
    expect(accounts().signIn).toMatchObject({ stage: "cancelled", result: { added: [] } });
    client.stop();
  });

  it("a sign-in whose read afterwards fails is not called connected: it is unverified until a read shows the account", async () => {
    const { client, fake, accounts } = await accountsClient();
    await client.startSignIn(CHOICES.device, null);
    fake.failStatusFor = "main";
    fake.answerDevice();
    await until(() => accounts().signIn?.result != null);
    expect(accounts().signIn).toMatchObject({
      stage: "unverified",
      result: { readFailed: true, added: [] },
    });
    // Read again, now that the gateway answers: the account is there.
    fake.failStatusFor = null;
    await client.recheckSignIn();
    expect(accounts().signIn).toMatchObject({
      stage: "connected",
      result: { readFailed: false, added: ["acme:travel"], landed: "shared" },
    });
    client.stop();
  });

  it("a sign-in's read afterwards that fails for a bot is that bot's newest attempt, as a failed Check now", async () => {
    const { client, fake, accounts } = await accountsClient();
    await client.startSignIn(CHOICES.device, null);
    // Otto's next status read is refused (the sign-in's second read); the load after it is held.
    // A refusal, not an `UNAVAILABLE` with no reason, which is asked again (#1008).
    const status = fake.gateway.handlers["models.authStatus"]!;
    let failOnce = true;
    fake.gateway.handlers["models.authStatus"] = (params) => {
      if ((params as { agentId: string }).agentId === "otto" && failOnce) {
        failOnce = false;
        throw new GatewayError({ code: "INVALID_REQUEST", message: "otto's status down" });
      }
      return status(params);
    };
    const get = fake.gateway.handlers["config.get"]!;
    const held = deferred<void>();
    fake.gateway.handlers["config.get"] = async (params) => {
      const answer = get(params);
      if (!failOnce) await held.promise;
      return answer;
    };
    const before = binding(accounts(), "otto").evidence;
    fake.answerDevice();
    await until(() => binding(accounts(), "otto").evidence.status === "failed");
    expect(binding(accounts(), "otto").evidence).toMatchObject({
      status: "failed",
      error: "otto's status down",
      readSeq: before.readSeq,
    });
    expect(binding(accounts(), "otto").evidence.attemptSeq).toBeGreaterThan(before.readSeq!);
    held.resolve();
    // Main's own read showed the new account: confirmed, with where it landed unsaid (#1008).
    await until(() => accounts().signIn?.result != null);
    expect(accounts().signIn).toMatchObject({
      stage: "connected",
      result: { readFailed: false, added: ["acme:travel"], landed: "unknown" },
    });
    client.stop();
  });

  for (const [shape, answer] of [
    ["no payload", undefined],
    ["a record with no providers list", { ts: 1 }],
  ] as const)
    it(`a sign-in whose read afterwards gets ${shape} is unverified, never refreshed`, async () => {
      const { client, fake, accounts } = await accountsClient();
      await client.startSignIn(CHOICES.device, null);
      fake.blankStatus = { agentId: "main", answer };
      fake.answerDevice();
      await until(() => accounts().signIn?.result != null);
      expect(accounts().signIn).toMatchObject({
        stage: "unverified",
        result: { readFailed: true, added: [] },
      });
      client.stop();
    });

  it("a sign-in that finishes with no new account is refreshed, not connected", async () => {
    const fake = new AccountsGateway();
    fake.nextEnding = { outcome: "approve", account: "work" };
    const { client, accounts } = await accountsClient({ gateway: fake });
    await client.startSignIn(CHOICES.device, null);
    fake.answerDevice();
    await until(() => accounts().signIn?.result != null);
    expect(accounts().signIn).toMatchObject({ stage: "refreshed", result: { added: [] } });
    client.stop();
  });

  it("a cancel the gateway does not confirm is reported as unknown, never as cancelled or saving; the accounts are read again and the sign-in is kept", async () => {
    const { client, fake, accounts } = await accountsClient();
    await client.startSignIn(CHOICES.device, null);
    fake.gateway.handlers["wizard.cancel"] = () => {
      throw new GatewayError({ code: "UNAVAILABLE", message: "Cancel status unavailable" });
    };
    const reads = fake.gateway.calls("models.authStatus").length;
    expect(await client.cancelSignIn()).toEqual({ cancelled: false });
    expect(accounts().signIn).toMatchObject({
      stage: "waiting",
      saving: false,
      cancelUnknown: true,
      error: "Cancel status unavailable",
    });
    await until(() => fake.gateway.calls("models.authStatus").length > reads);
    // Letting it go would hide a sign-in that may still be running on the gateway.
    expect(await client.dismissSignIn()).toEqual({ dismissed: false });
    expect(accounts().signIn?.stage).toBe("waiting");
    client.stop();
  });

  it("a dismissal that names another sign-in leaves the one under way: only the sign-in it means is let go", async () => {
    const { client, fake, accounts } = await accountsClient();
    await client.startSignIn(CHOICES.device, null);
    const current = accounts().signIn!;
    const cancels = fake.gateway.calls("wizard.cancel").length;
    expect(await client.dismissSignIn("clawtrate-an-earlier-one")).toEqual({ dismissed: false });
    expect(accounts().signIn).toMatchObject({ id: current.id, stage: current.stage });
    expect(fake.gateway.calls("wizard.cancel").length).toBe(cancels);
    // Named by its own id, it is let go as before.
    expect(await client.dismissSignIn(current.id)).toEqual({ dismissed: true });
    expect(accounts().signIn).toBeNull();
    client.stop();
  });

  it("a cancel refused for any reason but saving is unknown: never saving, and the accounts are read again", async () => {
    const { client, fake, accounts } = await accountsClient();
    await client.startSignIn(CHOICES.browser, null);
    fake.gateway.handlers["wizard.cancel"] = () => {
      throw new GatewayError({ code: "INVALID_REQUEST", message: "Cannot cancel: too late" });
    };
    const reads = fake.gateway.calls("models.authStatus").length;
    expect(await client.cancelSignIn()).toEqual({ cancelled: false });
    expect(accounts().signIn).toMatchObject({ cancelUnknown: true, saving: false });
    await until(() => fake.gateway.calls("models.authStatus").length > reads);
    client.stop();
  });

  it("two new accounts after a sign-in that names neither: both are named, and the person's choice is its account", async () => {
    const { client, fake, accounts } = await accountsClient();
    const next = fake.gateway.handlers["wizard.next"]!;
    fake.gateway.handlers["wizard.next"] = (params) => {
      if (!(params as { answer?: unknown }).answer) return next(params);
      fake.shared.push(
        { id: "acme:elsewhere", provider: "acme", type: "oauth" },
        { id: "acme:mine", provider: "acme", type: "oauth" },
      );
      return { done: true, status: "done" };
    };
    await client.startSignIn(CHOICES.browser, null);
    await client.answerSignIn("made-up-code-several");
    expect(accounts().signIn).toMatchObject({
      stage: "several",
      result: { added: ["acme:elsewhere", "acme:mine"] },
    });
    // Nothing is recorded of either until the person says which is theirs.
    expect(Object.keys(fake.prefs).filter((key) => key.includes("acme:elsewhere"))).toEqual([]);
    await client.chooseSignInAccount("acme:mine");
    expect(accounts().signIn).toMatchObject({
      stage: "connected",
      result: { added: ["acme:mine"], landed: "shared" },
    });
    expect(fake.prefs["clawtrate.account-kind.acme:mine"]).toBeDefined();
    expect(fake.prefs["clawtrate.account-kind.acme:elsewhere"]).toBeUndefined();
    await expect(client.chooseSignInAccount("acme:work")).rejects.toThrow();
    client.stop();
  });

  it("a key saved directly whose read afterwards fails is not called saved, and names no account", async () => {
    const { client, fake, accounts } = await accountsClient();
    fake.gateway.handlers["models.authSetApiKey"] = () => ({ profileId: "globex:direct" });
    fake.failStatusFor = "main";
    expect(await client.saveApiKey("globex", "made-up-key-direct-0001", null)).toEqual({
      profileId: null,
    });
    expect(accounts().write).toMatchObject({ what: "key", status: "unverified" });
    expect(accounts().write?.error).toMatch(/reading its accounts afterwards failed/);
    expect(fake.prefs["clawtrate.account-kind.globex:direct"]).toBeUndefined();
    client.stop();
  });

  it("too late to cancel: the gateway refuses because it is saving", async () => {
    const { client, fake, accounts } = await accountsClient();
    await client.startSignIn(CHOICES.device, null);
    fake.refuseCancel = true;
    await client.cancelSignIn();
    expect(accounts().signIn).toMatchObject({ stage: "waiting", saving: true });
    fake.answerDevice();
    await until(() => accounts().signIn?.stage === "connected");
    client.stop();
  });

  it("saved, not confirmed: the gateway saved it and said it could not confirm; the account is read", async () => {
    const fake = new AccountsGateway();
    fake.nextEnding = { outcome: "unconfirmed", account: "spare" };
    const { client, accounts } = await accountsClient({ gateway: fake });
    await client.startSignIn(CHOICES.device, null);
    fake.answerDevice();
    await until(() => accounts().signIn?.result != null);
    expect(accounts().signIn).toMatchObject({
      stage: "unconfirmed",
      result: { added: ["acme:spare"] },
    });
    expect(accounts().signIn?.error).toMatch(/could not confirm/);
    client.stop();
  });

  it("the gateway is busy: it runs one sign-in at a time", async () => {
    const { client, fake, accounts } = await accountsClient();
    fake.sessions.set("other", {
      id: "other",
      choice: CHOICES.device,
      agentId: "main",
      phase: "waiting",
      ending: { outcome: "refuse" },
      release: null,
      result: null,
      answers: [],
    });
    await client.startSignIn(CHOICES.device, null);
    expect(accounts().signIn).toMatchObject({ stage: "busy" });
    expect(accounts().signIn?.error).toMatch(/already in progress/);
    client.stop();
  });

  it("the connection dropped: the sign-in ended with it, and the accounts are read after the reconnect", async () => {
    const { client, fake, accounts } = await accountsClient();
    await client.startSignIn(CHOICES.device, null);
    expect(accounts().signIn?.stage).toBe("waiting");
    fake.gateway.dropAll();
    await until(() => accounts().signIn?.stage === "ended");
    await until(() => client.state.connection.status === "connected");
    await until(() => accounts().signIn?.result !== null);
    expect(accounts().signIn?.result).toMatchObject({ added: [] });
    client.stop();
  });

  it("known beforehand that it can't be shared: no main bot with its own store, so it is started for the bot worked on", async () => {
    const fake = new AccountsGateway();
    (
      (fake.config.agents as Record<string, unknown>).entries as Record<
        string,
        Record<string, unknown>
      >
    ).main!.agentDir = "/s/agents/main/own";
    const { client, accounts } = await accountsClient({ gateway: fake });
    expect(accounts().mainShared).toBe(false);
    await client.startSignIn(CHOICES.device, "pip");
    expect(accounts().signIn).toMatchObject({ forBot: "pip", keptOnly: true });
    fake.answerDevice();
    await until(() => accounts().signIn?.stage === "connected");
    expect(accounts().signIn?.result).toMatchObject({
      added: ["acme:travel"],
      landed: "kept",
      keptBy: "pip",
    });
    expect(accounts().accounts.find((a) => a.id === "acme:travel")?.keptBy).toBe("pip");
    client.stop();
  });

  it("in the browser, the code pasted back: sent once in the next step and kept nowhere", async () => {
    const { client, fake, accounts } = await accountsClient();
    await client.startSignIn(CHOICES.browser, null);
    expect(accounts().signIn).toMatchObject({
      stage: "entering",
      step: {
        sensitive: true,
        placeholder: "Code or address",
        url: "http://127.0.0.1:1/scripted/signin/browser?state=s1",
      },
    });
    const code = "one-time-code-7Q2Z";
    await client.answerSignIn(code);
    await until(() => accounts().signIn?.stage === "connected");
    expect(fake.typed).toContain(code);
    expect(JSON.stringify(client.state)).not.toContain(code);
    client.stop();
  });

  it("a choice the gateway asks that Clawtrate does not offer ends the sign-in rather than guessing", async () => {
    const { client, fake, accounts } = await accountsClient();
    fake.gateway.handlers["wizard.next"] = () => ({
      done: false,
      status: "running",
      step: { id: "s", type: "select", options: [] },
    });
    await client.startSignIn(CHOICES.device, null);
    await until(() => accounts().signIn?.result != null);
    expect(accounts().signIn?.stage).toBe("failed");
    expect(fake.gateway.calls("wizard.cancel")).toHaveLength(1);
    client.stop();
  });
});

/** Every string reachable from `root` through own properties, maps, sets and arrays. */
function reachable(root: unknown): string[] {
  const out: string[] = [];
  const seen = new Set<unknown>();
  const visit = (value: unknown, depth: number) => {
    if (depth > 40) return;
    if (typeof value === "string") return void out.push(value);
    if (value === null || typeof value !== "object" || seen.has(value)) return;
    seen.add(value);
    if (value instanceof Map)
      for (const [k, v] of value) {
        visit(k, depth + 1);
        visit(v, depth + 1);
      }
    else if (value instanceof Set || Array.isArray(value))
      for (const v of value) visit(v, depth + 1);
    else
      for (const key of Reflect.ownKeys(value))
        visit((value as Record<string | symbol, unknown>)[key], depth + 1);
  };
  visit(root, 0);
  return out;
}

describe("a typed API key leaves no trace", () => {
  const KEY = "clawtrate-dev-key.acme.made-up-0042";

  async function traceless(
    client: ClawtrateClient,
    storage: { data: Map<string, string> },
    logs: string[],
    key: string,
  ) {
    // The state, what a viewer's snapshot carries, everything the host stores and logs,
    // and every string the client object holds in any field or collection.
    expect(JSON.stringify(client.state)).not.toContain(key);
    expect(JSON.stringify([...storage.data.entries()])).not.toContain(key);
    expect(logs.join("\n")).not.toContain(key);
    expect(reachable(client).some((text) => text.includes(key))).toBe(false);
  }

  async function keyClient(fake = new AccountsGateway()) {
    const logs: string[] = [];
    const storage = memoryStorage({
      connection: JSON.stringify({ url: URL_A, token: null }),
      [tokenKey(URL_A)]: JSON.stringify({
        token: "device-token",
        grantedScopes: ADMIN_SCOPES,
        heldScopes: INTERACTIVE_SCOPES,
        adminHeld: true,
      }),
    });
    const host = {
      ...testHost(fake.gateway, storage),
      log: (_level: string, message: string) => void logs.push(message),
    };
    const client = new ClawtrateClient(host, FAST);
    await client.start();
    await until(() => client.state.discovery.status === "ready");
    await client.refreshAccounts();
    return { client, storage, logs, fake };
  }

  it("F-504: a key's sign-in carries the id the screen sent, and one without an id carries none", async () => {
    const { client } = await keyClient();
    await client.saveApiKey("acme", KEY, null, undefined, "clawtrate-made-up-screen-1");
    expect(client.state.accounts.signIn?.request).toBe("clawtrate-made-up-screen-1");
    await client.dismissSignIn();
    await client.saveApiKey("acme", KEY, null);
    expect(client.state.accounts.signIn).not.toHaveProperty("request");
    client.stop();
  });

  it("through the provider's key sign-in: saved, sent once, and absent afterwards", async () => {
    const { client, storage, logs, fake } = await keyClient();
    const { profileId } = await client.saveApiKey("acme", KEY, null);
    expect(profileId).toBe("acme:travel");
    expect(fake.typed.filter((value) => value === KEY)).toHaveLength(1);
    expect(client.state.accounts.signIn).toMatchObject({ stage: "connected", byKey: true });
    expect(fake.prefs["clawtrate.account-kind.acme:travel"]).toBe("typed-key");
    await traceless(client, storage, logs, KEY);
    client.stop();
  });

  it("through the provider's key sign-in, refused by a gateway that echoes it: absent from the error and everywhere", async () => {
    const fake = new AccountsGateway();
    fake.nextEnding = { outcome: "refuse" };
    fake.echoTyped = true;
    const { client, storage, logs } = await keyClient(fake);
    await client.saveApiKey("acme", KEY, null);
    expect(client.state.accounts.signIn?.stage).toBe("failed");
    expect(client.state.accounts.signIn?.error).toMatch(/refused/);
    await traceless(client, storage, logs, KEY);
    client.stop();
  });

  it("through models.authSetApiKey: saved, and absent afterwards; refused with an echo, absent from the error", async () => {
    const { client, storage, logs, fake } = await keyClient();
    const { profileId } = await client.saveApiKey("globex", KEY, null);
    expect(profileId).toBe("globex:manual");
    await traceless(client, storage, logs, KEY);

    fake.echoTyped = true;
    const refused = `${KEY}-refused`;
    const error = await client
      .saveApiKey("globex", refused, null)
      .catch((e: unknown) => e as Error);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toMatch(/refused/);
    expect((error as Error).message).not.toContain(refused);
    await traceless(client, storage, logs, refused);
    await traceless(client, storage, logs, KEY);
    client.stop();
  });

  it("through the bridge, as a viewer sends it: the command's answer and every snapshot carry none of it", async () => {
    const { client, storage, logs } = await keyClient();
    const viewer = createBridgeSession(client);
    const snapshots: string[] = [];
    const stop = client.store.subscribe((state) => void snapshots.push(JSON.stringify(state)));
    const answer = await viewer.apply({
      type: "saveApiKey",
      provider: "globex",
      key: KEY,
      botId: null,
      stamp: gatewayStamp(client.state.connection),
    });
    stop();
    expect(JSON.stringify(answer)).not.toContain(KEY);
    expect(snapshots.join("")).not.toContain(KEY);
    await traceless(client, storage, logs, KEY);
    viewer.dispose();
    client.stop();
  });

  /** The engine's own copy of what was typed, which must be gone once the sign-in has ended. */
  const held = (client: ClawtrateClient) =>
    (client as unknown as { accounts: { secrets: string[] } }).accounts.secrets;

  it("a later step that echoes a pasted code, in its message or title, shows it to nobody", async () => {
    const { client, storage, logs, fake } = await keyClient();
    const code = "one-time-code-echoed-9Z";
    const next = fake.gateway.handlers["wizard.next"]!;
    fake.gateway.handlers["wizard.next"] = (params) => {
      const { answer } = params as { answer?: { value: string } };
      return answer
        ? {
            done: false,
            status: "running",
            step: {
              id: `retry-${answer.value}`,
              type: "text",
              sensitive: true,
              title: `Code ${answer.value} was not accepted`,
              message: `Code rejected: ${answer.value.trim()}`,
              placeholder: answer.value,
            },
          }
        : next(params);
    };
    await client.startSignIn(CHOICES.browser, null);
    await client.answerSignIn(` ${code} `);
    // Still under way, waiting for another answer: the step is shown, without the code.
    expect(client.state.accounts.signIn).toMatchObject({ stage: "entering" });
    expect(client.state.accounts.signIn?.step?.title).toBe("Code … was not accepted");
    expect(JSON.stringify(client.state)).not.toContain(code);
    // Once the sign-in ends, nothing of it is held.
    await client.dismissSignIn();
    expect(held(client)).toEqual([]);
    await traceless(client, storage, logs, code);
  });

  it("a key echoed by a later step of the key sign-in is shown to nobody, and forgotten when it ends", async () => {
    const { client, storage, logs, fake } = await keyClient();
    const next = fake.gateway.handlers["wizard.next"]!;
    fake.gateway.handlers["wizard.next"] = (params) => {
      const { answer } = params as { answer?: { value: unknown } };
      return answer && typeof answer.value === "string"
        ? {
            done: false,
            status: "running",
            step: {
              id: "again",
              type: "text",
              sensitive: true,
              title: `Key rejected: ${answer.value}`,
            },
          }
        : next(params);
    };
    await client.saveApiKey("acme", KEY, null);
    expect(client.state.accounts.signIn?.step?.title).toBe("Key rejected: …");
    expect(JSON.stringify(client.state)).not.toContain(KEY);
    await client.dismissSignIn();
    expect(held(client)).toEqual([]);
    await traceless(client, storage, logs, KEY);
  });

  it("a failure in the middle that echoes a pasted address's code, decoded, shows none of it", async () => {
    const { client, storage, logs, fake } = await keyClient();
    const address = "http://127.0.0.1:1/callback?code=abc%2Fdef-4417&state=s1";
    const decoded = "abc/def-4417";
    const next = fake.gateway.handlers["wizard.next"]!;
    fake.gateway.handlers["wizard.next"] = (params) => {
      if ((params as { answer?: unknown }).answer)
        throw new GatewayError({
          code: "UNAVAILABLE",
          message: `The provider refused code ${decoded}.`,
        });
      return next(params);
    };
    await client.startSignIn(CHOICES.browser, null);
    await client.answerSignIn(address);
    await until(() => client.state.accounts.signIn?.result != null);
    expect(client.state.accounts.signIn).toMatchObject({
      stage: "failed",
      error: "The provider refused code ….",
    });
    expect(held(client)).toEqual([]);
    for (const form of [address, decoded, "abc%2Fdef-4417"])
      await traceless(client, storage, logs, form);
  });

  it("a pasted address with many query values is held whole first: its pieces never push it out", async () => {
    const { client, storage, logs, fake } = await keyClient();
    const fields = Array.from({ length: 12 }, (_, i) => `f${i}=made-up-value-${i}`).join("&");
    const address = `http://127.0.0.1:1/scripted/back?code=made-up-code-77&${fields}`;
    const next = fake.gateway.handlers["wizard.next"]!;
    fake.gateway.handlers["wizard.next"] = (params) => {
      const { answer } = params as { answer?: { value: string } };
      return answer
        ? {
            done: false,
            status: "running",
            step: { id: "again", type: "text", message: `Got ${answer.value}` },
          }
        : next(params);
    };
    await client.startSignIn(CHOICES.browser, null);
    await client.answerSignIn(address);
    const shown = client.state.accounts.signIn?.step?.message ?? "";
    expect(shown).not.toContain(address);
    expect(shown).not.toContain("made-up-code-77");
    await client.dismissSignIn();
    await traceless(client, storage, logs, address);
  });

  it("the read after a sign-in that fails echoing the pasted code puts none of it in the accounts' error", async () => {
    const { client, fake } = await keyClient();
    const code = "made-up-code-read-after";
    const next = fake.gateway.handlers["wizard.next"]!;
    fake.gateway.handlers["wizard.next"] = (params) => {
      const { answer } = params as { answer?: { value: string } };
      if (!answer) return next(params);
      fake.gateway.handlers["models.authStatus"] = () => {
        throw new GatewayError({
          code: "UNAVAILABLE",
          message: `could not read after ${answer.value}`,
        });
      };
      return { done: true, status: "done" };
    };
    await client.startSignIn(CHOICES.browser, null);
    await client.answerSignIn(code);
    await until(() => client.state.accounts.status === "error");
    expect(client.state.accounts.signIn?.stage).toBe("unverified");
    expect(client.state.accounts.error).toContain("could not read after");
    expect(JSON.stringify(client.state)).not.toContain(code);
  });

  it("a key saved directly holds the key while it lasts: an echoing preference write logs none of it", async () => {
    const { client, storage, logs, fake } = await keyClient();
    const key = "clawtrate-dev-key.globex.made-up-direct";
    fake.gateway.handlers["models.authSetApiKey"] = () => {
      fake.shared.push({ id: "globex:direct", provider: "globex", type: "api_key" });
      return { profileId: "globex:direct" };
    };
    fake.gateway.handlers["users.prefs.set"] = () => {
      throw new GatewayError({ code: "UNAVAILABLE", message: `cannot store ${key}` });
    };
    await client.saveApiKey("globex", key, null);
    expect(logs.some((line) => line.startsWith("could not record an account's kind"))).toBe(true);
    await traceless(client, storage, logs, key);
  });

  it("the safety stop after 64 steps ends the sign-in as failed, says so, and forgets what it was given", async () => {
    const { client, storage, logs, fake } = await keyClient();
    const code = "made-up-code-endless";
    const next = fake.gateway.handlers["wizard.next"]!;
    let answered = false;
    fake.gateway.handlers["wizard.next"] = (params) => {
      answered ||= (params as { answer?: { value: unknown } }).answer?.value === code;
      return answered
        ? { done: false, status: "running", step: { id: "note", type: "note", message: "Noted" } }
        : next(params);
    };
    await client.startSignIn(CHOICES.browser, null);
    await client.answerSignIn(code);
    await until(() => client.state.accounts.signIn?.stage === "failed");
    expect(client.state.accounts.signIn?.error).toMatch(/64 steps/);
    expect(fake.gateway.calls("wizard.cancel")).toHaveLength(1);
    await traceless(client, storage, logs, code);
  });

  it("a log line that echoes the typed key while the sign-in lasts carries none of it", async () => {
    const { client, storage, logs, fake } = await keyClient();
    // The record of how the account was made is written before the sign-in ends; its error echoes the key.
    fake.gateway.handlers["users.prefs.set"] = () => {
      throw new GatewayError({
        code: "UNAVAILABLE",
        message: `cannot store ${String(fake.typed.filter((value) => typeof value === "string").at(-1))}`,
      });
    };
    await client.saveApiKey("acme", KEY, null);
    expect(logs.some((line) => line.startsWith("could not record an account's kind"))).toBe(true);
    await traceless(client, storage, logs, KEY);
  });

  it("withoutSecret takes a key out of anything the gateway answers", () => {
    expect(withoutSecret(`bad key ${KEY} here`, KEY)).toBe("bad key … here");
    expect(withoutSecret(`bad key ${KEY}`, ` ${KEY} `)).toBe("bad key …");
  });
});

describe("labels", () => {
  it("are written as the gateway's display name, and refused when another account of the provider has one", async () => {
    const { client, fake, accounts } = await accountsClient();
    await expect(client.setAccountLabel("acme:home", "work")).rejects.toThrow(
      /Another Acme account is called Work/,
    );
    expect(labelProblem(accounts().accounts, "acme:home", "  ")).toMatch(/another Acme account/);
    await client.setAccountLabel("acme:home", "  Studio  Two ");
    const patch = fake.gateway.calls("config.patch").at(-1) as { raw: string };
    expect(JSON.parse(patch.raw)).toEqual({
      auth: { profiles: { "acme:home": { displayName: "Studio Two" } } },
    });
    expect(accounts().accounts.find((a) => a.id === "acme:home")?.label).toBe("Studio Two");
    client.stop();
  });

  it("a profile the config does not list gets its provider and mode with the label", async () => {
    const { client, fake } = await accountsClient();
    await client.startSignIn(CHOICES.device, null);
    fake.answerDevice();
    await until(() => client.state.accounts.signIn?.stage === "connected");
    await client.setAccountLabel("acme:travel", "Travel");
    const patch = fake.gateway.calls("config.patch").at(-1) as { raw: string };
    expect(JSON.parse(patch.raw)).toEqual({
      auth: {
        profiles: { "acme:travel": { displayName: "Travel", provider: "acme", mode: "oauth" } },
      },
    });
    client.stop();
  });
});

describe("admin access", () => {
  it("is asked for only when the person asks, through the same request, and held once granted", async () => {
    const fake = new AccountsGateway();
    const wait = deferred<unknown>();
    fake.gateway.handlers["device.scopes.requestUpgrade"] = () => ({ requestId: "up-9" });
    fake.gateway.handlers["device.scopes.waitUpgrade"] = () => wait.promise;
    const { client, storage, accounts } = await accountsClient({
      gateway: fake,
      scopes: INTERACTIVE_SCOPES,
    });
    expect(fake.gateway.calls("device.scopes.requestUpgrade")).toEqual([]);
    // A write below admin is refused before anything is sent.
    await expect(
      client.createBot({
        name: "Viral",
        avatar: null,
        account: "acme:work",
        provider: "acme",
        model: "dev-1",
        effort: null,
      }),
    ).rejects.toThrow(/needs admin access/);
    expect(fake.gateway.calls("agents.create")).toEqual([]);
    expect(accounts().accounts.length).toBeGreaterThan(0);

    await client.requestAccess("admin");
    await until(() => client.state.connection.upgrade.status === "pending");
    expect(fake.gateway.calls("device.scopes.requestUpgrade")).toEqual([
      { scopes: [...ADMIN_SCOPES] },
    ]);
    expect(client.state.connection.upgrade.scopes).toEqual([...ADMIN_SCOPES]);
    wait.resolve({
      status: "approved",
      requestId: "up-9",
      deviceToken: "rotated",
      scopes: [...ADMIN_SCOPES],
    });
    await until(() => client.state.connection.canAdmin);
    const stored = JSON.parse(storage.data.get(tokenKey(URL_A))!);
    expect(stored).toMatchObject({ adminHeld: true, heldScopes: [...ADMIN_SCOPES] });
    // Every later connect asks for what was granted.
    fake.gateway.dropAll();
    await until(
      () => client.state.connection.status === "connected" && client.state.connection.canAdmin,
    );
    const connects = fake.gateway.connects as Array<{ scopes: string[] }>;
    expect(connects.at(-1)!.scopes).toEqual([...ADMIN_SCOPES]);
    client.stop();
  });

  it("a read-only connection keeps every account screen's values", async () => {
    const { client, accounts } = await accountsClient({ scopes: READ_SCOPES });
    expect(accounts().status).toBe("ready");
    expect(accounts().bindings.length).toBe(3);
    await expect(client.startSignIn(CHOICES.device, null)).rejects.toThrow(/needs admin access/);
    client.stop();
  });
});

describe("the bounds", () => {
  it("keeps at most the bounded number of accounts, and the state within its schema", async () => {
    const fake = new AccountsGateway();
    for (let i = 0; i < 100; i += 1)
      fake.shared.push({ id: `acme:extra${i}`, provider: "acme", type: "api_key" });
    const { client, accounts } = await accountsClient({ gateway: fake });
    expect(accounts().accounts.length).toBeLessThanOrEqual(MAX_ACCOUNTS);
    expect(JSON.stringify(accounts()).length).toBeLessThanOrEqual(worstCase(ACCOUNTS));
    client.stop();
  });

  it("a state past every account bound is brought within them", () => {
    const huge = "x".repeat(5000);
    const state: ClawtrateState = {
      ...initialState,
      accounts: {
        ...initialState.accounts,
        error: huge,
        accounts: Array.from({ length: 200 }, (_, i) => ({
          id: `acme:${i}`,
          provider: "acme",
          label: huge,
          type: "oauth",
          status: "ok",
          expiresAt: 1,
          kind: "subscription",
          made: "sign-in",
          keptBy: null,
          logoutSupported: true,
        })),
      },
    };
    const enforced = enforceState(state);
    expect(enforced.accounts.accounts.length).toBe(MAX_ACCOUNTS);
    expect(JSON.stringify(enforced.accounts).length).toBeLessThanOrEqual(worstCase(ACCOUNTS));
  });

  it("preference entries Clawtrate did not write are not kept, so each record stays within its registered size", async () => {
    const fake = new AccountsGateway();
    const longId = `acme:${"x".repeat(3_000)}`;
    const largeAccount = `acme:${"y".repeat(3_500)}`;
    fake.prefs[`clawtrate.account-kind.${longId}`] = "subscription";
    fake.prefs["clawtrate.account-kind.acme:fine"] = "key";
    fake.prefs["clawtrate.bot-account.otto"] = { mode: "account", account: largeAccount };
    fake.prefs[`clawtrate.bot-account.${"b".repeat(400)}`] = { mode: "gateway" };
    fake.prefs["clawtrate.bot-account.pip"] = { mode: "account", account: "acme:home" };
    const { client } = await accountsClient({ gateway: fake });
    const engine = (
      client as unknown as {
        accounts: { kinds: Map<string, unknown>; intents: Map<string, unknown> };
      }
    ).accounts;
    expect([...engine.kinds.keys()]).toEqual(["acme:fine"]);
    expect([...engine.intents.keys()]).toEqual(["pip"]);
    for (const [path, map] of [
      ["accounts.kinds", engine.kinds],
      ["accounts.intents", engine.intents],
    ] as const) {
      for (const entry of map) {
        expect(JSON.stringify(entry).length, path).toBeLessThanOrEqual(CLIENT_OWNERS[path]!.each);
      }
    }
    client.stop();
  });

  it("an id that is short but grows when serialized is measured as it is kept, and is not kept", async () => {
    const fake = new AccountsGateway();
    // 125 characters as written, 727 as JSON: each control character is six.
    const grows = `acme:${"\u0002".repeat(120)}`;
    fake.prefs[`clawtrate.account-kind.${grows}`] = "subscription";
    fake.prefs["clawtrate.bot-account.otto"] = { mode: "account", account: grows };
    fake.prefs["clawtrate.bot-account.pip"] = { mode: "account", account: "acme:home" };
    const { client } = await accountsClient({ gateway: fake });
    const engine = (
      client as unknown as {
        accounts: { kinds: Map<string, unknown>; intents: Map<string, unknown> };
      }
    ).accounts;
    expect([...engine.kinds.keys()]).not.toContain(grows);
    expect([...engine.intents.keys()]).toEqual(["pip"]);
    client.stop();
  });

  it("a typed value held for a sign-in fits its registered size however it serializes", async () => {
    const { client, fake } = await accountsClient();
    const engine = (client as unknown as { accounts: { secrets: string[] } }).accounts;
    const next = fake.gateway.handlers["wizard.next"]!;
    fake.gateway.handlers["wizard.next"] = (params) =>
      (params as { answer?: unknown }).answer
        ? { done: false, status: "running", step: { id: "wait", type: "text", message: "Wait" } }
        : next(params);
    await client.startSignIn(CHOICES.browser, null);
    await client.answerSignIn("\u0003".repeat(MAX_SECRET_CHARS));
    expect(engine.secrets).toHaveLength(1);
    expect(JSON.stringify(engine.secrets[0]).length).toBeLessThanOrEqual(
      CLIENT_OWNERS["accounts.secrets"]!.each,
    );
    client.stop();
  });

  it("the engine's own records stay within their counts", async () => {
    const fake = new AccountsGateway();
    for (let i = 0; i < 100; i += 1)
      fake.prefs[`clawtrate.account-kind.acme:k${i}`] = "subscription";
    const { client } = await accountsClient({ gateway: fake });
    const engine = (client as unknown as { accounts: { kinds: Map<string, unknown> } }).accounts;
    expect(engine.kinds.size).toBeLessThanOrEqual(MAX_ACCOUNTS);
    client.stop();
  });
});

describe("#1631: an account read OpenClaw refuses while it rebuilds its catalogue is asked again", () => {
  /** How many `models.authStatus` reads the fake took for `agentId`. */
  const reads = (fake: AccountsGateway, agentId: string) =>
    (fake.gateway.calls("models.authStatus") as Array<{ agentId?: string }>).filter(
      (each) => each.agentId === agentId,
    ).length;

  it("a bot's read refused once is asked again: its accounts are listed and no read failed", async () => {
    const { client, fake, accounts } = await accountsClient();
    const before = reads(fake, "otto");
    fake.supersede = { otto: 1 };
    await client.refreshAccounts();
    expect(reads(fake, "otto") - before).toBe(2);
    expect(binding(accounts(), "otto").evidence.status).not.toBe("failed");
    expect(accounts().accounts.find((each) => each.id === "acme:studio")?.keptBy).toBe("otto");
    client.stop();
  });

  it("Check now refused once is asked again, and confirms the lock", async () => {
    const fake = new AccountsGateway();
    fake.orders.otto = { acme: ["acme:work"] };
    const { client, accounts } = await accountsClient({ gateway: fake });
    fake.supersede = { otto: 1 };
    await client.checkLock("otto");
    expect(binding(accounts(), "otto").evidence.status).toBe("matched");
    client.stop();
  });

  it("a sign-in's lock check refused once is asked again: the lock is kept, never unchecked", async () => {
    const fake = new AccountsGateway();
    fake.orders.pip = { acme: ["acme:home"] };
    const { client, accounts } = await accountsClient({ gateway: fake });
    await client.startSignIn(CHOICES.device, null);
    fake.supersede = { pip: 1 };
    fake.answerDevice();
    await until(() => accounts().signIn?.stage === "connected");
    expect(accounts().signIn?.result?.locks).toEqual([
      { botId: "pip", account: "acme:home", outcome: "kept" },
    ]);
    client.stop();
  });

  it(`refused ${1 + SUPERSEDED_TRIES} times, the read fails with the gateway's words, as any failed read`, async () => {
    const fake = new AccountsGateway();
    fake.orders.otto = { acme: ["acme:work"] };
    const { client, accounts } = await accountsClient({ gateway: fake });
    const before = reads(fake, "otto");
    fake.supersede = { otto: 1 + SUPERSEDED_TRIES };
    await client.checkLock("otto");
    expect(reads(fake, "otto") - before).toBe(1 + SUPERSEDED_TRIES);
    const evidence = binding(accounts(), "otto").evidence;
    expect(evidence.status).toBe("failed");
    expect(evidence.error).toMatch(/catalog generation was superseded/);
    client.stop();
  });

  it("any other refusal is not asked again", async () => {
    const fake = new AccountsGateway();
    fake.orders.otto = { acme: ["acme:work"] };
    const { client, accounts } = await accountsClient({ gateway: fake });
    const before = reads(fake, "otto");
    fake.failStatusFor = "otto";
    await client.checkLock("otto");
    expect(reads(fake, "otto") - before).toBe(1);
    expect(binding(accounts(), "otto").evidence.status).toBe("failed");
    client.stop();
  });
});

describe("#1648: a create refused because a bot of the same id is still being removed", () => {
  const create = (client: Awaited<ReturnType<typeof accountsClient>>["client"]) =>
    client
      .createBot({
        name: "Pip",
        account: null,
        provider: "acme",
        model: "dev-1",
        effort: null,
        avatar: null,
      })
      .catch(() => {});

  it("keeps that id, for Finish removing; the refusal is certain, so nothing is looked for", async () => {
    const { client, fake, accounts } = await accountsClient();
    fake.gateway.handlers["agents.create"] = () => {
      throw new GatewayError({
        code: "INVALID_REQUEST",
        message: 'agent "pip" deletion cleanup is still pending',
      });
    };
    await create(client);
    expect(accounts().creation).toMatchObject({
      status: "failed",
      uncertain: false,
      pendingRemoval: "pip",
    });
    client.stop();
  });

  it("any other refusal keeps none", async () => {
    const { client, fake, accounts } = await accountsClient();
    fake.gateway.handlers["agents.create"] = () => {
      throw new GatewayError({ code: "INVALID_REQUEST", message: "name is taken" });
    };
    await create(client);
    expect(accounts().creation?.status).toBe("failed");
    expect(accounts().creation?.pendingRemoval).toBeUndefined();
    client.stop();
  });
});

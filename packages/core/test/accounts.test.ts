// The accounts engine (accounts.ts, accounts-engine.ts; bots.md sections 3 to
// 11): the accounts as each bot sees them, the three account states and the
// evidence for a lock, the strict setting and its report, each sign-in kind
// through each ending, the read after a sign-in, the bounds, and a typed key
// leaving no trace.

import { describe, expect, it } from "vitest";
import {
  ACCOUNTS,
  accountWord,
  enforceState,
  evaluateOrder,
  initialState,
  labelProblem,
  lockCommand,
  MAX_ACCOUNTS,
  parseModelRef,
  orderNeedsStoppedGateway,
  readBotView,
  stoppedGatewaySteps,
  unlockCommand,
  unreadEvidence,
  worstCase,
  type ClawtrateState,
} from "../src/index.ts";
import { parseBridgeCommand } from "../src/bridge.ts";
import { type ReadStamp } from "../src/types.ts";
import { ACCOUNTS_READ_CUT_OFF, AccountsEngine, identityFile } from "../src/accounts-engine.ts";
import {
  initialAccountsState,
  mergeAccounts,
  modelIdProblem,
  type AccountsState,
} from "../src/accounts.ts";
import { AccountsGateway, CHOICES } from "./accounts-fake.ts";
import { deferred, sleep, until } from "./fake-gateway.ts";
import { GatewayProtocolRequestError } from "@openclaw/gateway-client/browser";
import { readAgain } from "../src/read-again.ts";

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
});

describe("the accounts as each bot sees them", () => {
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
});

describe("a bot made in New bot starts as itself, without OpenClaw's first-run questions", () => {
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

describe("the bounds", () => {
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
});

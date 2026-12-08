// Get help on a bot's failure (#1649, F-654): the bot's account, sign-in and model, the last
// attempt's typed result and a routine's recorded outcome, from what the client already holds.
// Each repair is the app's own, named, never done. The gateway's sentences below are the ones a
// scripted provider answering 401, 402 and 429 made OpenClaw 2026.10.6 and 2026.11.10 write.

import { describe, expect, it } from "vitest";
import {
  initialAccountsState,
  type AccountsState,
  type BotBinding,
  type GatewayAccount,
} from "../src/accounts.ts";
import {
  accountCheck,
  attemptCheck,
  botChecks,
  modelCheck,
  reasonFromWords,
  routineCheck,
  signInCheck,
  type AttemptFacts,
  type BotFacts,
} from "../src/diagnostics-bot.ts";
import { parseBridgeCommand } from "../src/bridge.ts";
import { failoverReasonOf } from "../src/runs.ts";
import { accountsClient } from "./accounts-fake.ts";
import { ADMIN_SCOPES, INTERACTIVE_SCOPES } from "../src/scopes.ts";
import { grantingGateway, KEY, openTask, URL_A } from "./client-harness.ts";
import { memoryStorage, deferred, tokenKey, until } from "./fake-gateway.ts";

/** What each version wrote, live (the run's end) and in history, for each refusal. */
const SAID = {
  auth: [
    "Couldn't sign in to the AI service. Sign in again under Models in the Control UI or run `openclaw configure`.",
    "⚠️ Couldn't sign in to the AI service. Sign in again under Models in the OpenClaw app or run `openclaw configure`.",
    "Your request couldn't be completed: All models failed (1): acme/dev-1: Provider acme has auth issue (skipping all models) (auth)",
  ],
  billing: [
    "⚠️ acme (dev-1) returned a billing error — check your account's balance and usage limits before trying again.",
    "⚠️ The AI service reported a billing problem. Check your account's credit balance and usage limits before trying again.",
  ],
  "rate-limit": [
    "⚠️ Rate limit reached (scripted); Retry-After: 1 seconds",
    "⚠️ The AI service needs a short break. Please try again in a few minutes.",
    "Rate-limit recovery stopped after 15 automatic retries without a completed model response. Check completed work before trying again.",
  ],
} as const;

/** Methods that would reach a provider, sign in, or change something. */
const PROVIDER_OR_WRITE = [
  "models.probe",
  "models.authLogin",
  "models.authSetApiKey",
  "wizard.start",
  "wizard.next",
  "chat.send",
  "agent",
  "config.patch",
  "config.apply",
  "agents.update",
  "update.run",
];

const account = (patch: Partial<GatewayAccount>): GatewayAccount => ({
  id: "acme:work",
  provider: "acme",
  label: "Work",
  type: "api_key",
  status: "static",
  expiresAt: null,
  kind: "key",
  made: null,
  keptBy: null,
  logoutSupported: true,
  ...patch,
});
const binding = (patch: Partial<BotBinding> = {}): BotBinding =>
  ({
    botId: "otto",
    primary: "acme/dev-1@acme:work",
    provider: "acme",
    model: "dev-1",
    account: "acme:work",
    mode: "account",
    fallbacks: [],
    suffixLost: false,
    accountMissing: false,
    effort: null,
    order: null,
    evidence: initialAccountsState.bindings[0]?.evidence ?? ({} as BotBinding["evidence"]),
    fallbacksUnwritten: false,
    ...patch,
  }) as BotBinding;
const accounts = (patch: Partial<AccountsState> = {}): AccountsState => ({
  ...initialAccountsState,
  status: "ready",
  accounts: [account({})],
  bindings: [binding()],
  models: [
    {
      provider: "acme",
      id: "dev-1",
      name: null,
      available: true,
      levels: [],
      defaultLevel: null,
    },
  ],
  ...patch,
});
const attempt = (patch: Partial<AttemptFacts> = {}): AttemptFacts => ({
  state: "failed",
  beforeReply: true,
  cause: "other",
  reason: null,
  timedOut: false,
  words: null,
  ...patch,
});
const facts = (patch: Partial<BotFacts> = {}): BotFacts => ({
  botId: "otto",
  accounts: accounts(),
  attempt: null,
  ...patch,
});

describe("F-654: the bot's checks", () => {
  it("F-654: an account for its model: its own, the gateway's, none, missing, another provider's, unread", () => {
    expect(accountCheck(facts())).toMatchObject({
      outcome: "ok",
      line: "This bot has an account for its model.",
    });
    const gateway = binding({ mode: "gateway", account: null, primary: "acme/dev-1" });
    expect(accountCheck(facts({ accounts: accounts({ bindings: [gateway] }) })).line).toBe(
      "Your gateway has an account for this bot's model.",
    );
    expect(
      accountCheck(facts({ accounts: accounts({ bindings: [gateway], accounts: [] }) })),
    ).toMatchObject({
      outcome: "problem",
      line: "Your gateway has no usable account for this model.",
      fix: "connect",
    });
    expect(
      accountCheck(
        facts({ accounts: accounts({ bindings: [binding({ accountMissing: true })] }) }),
      ),
    ).toMatchObject({
      line: "The account this bot is set to isn't on your gateway.",
      fix: "account",
    });
    expect(
      accountCheck(facts({ attempt: attempt({ cause: "account-other-provider" }) })),
    ).toMatchObject({
      line: "The account this bot is set to isn't for its model's provider.",
      fix: "account",
    });
    expect(accountCheck(facts({ attempt: attempt({ cause: "no-account" }) })).fix).toBe("connect");
    expect(
      accountCheck(facts({ accounts: { ...initialAccountsState, status: "error" } })),
    ).toMatchObject({
      outcome: "unknown",
      line: "Clawtrate couldn't read this bot's accounts.",
      fix: "read-again",
    });
  });

  it("F-654: the sign-in: confirmed, expiring, to sign in again (expired, missing or refused), the wrong kind, not known", () => {
    expect(signInCheck(facts())).toMatchObject({
      outcome: "ok",
      line: "The gateway confirmed the sign-in.",
    });
    expect(
      signInCheck(facts({ accounts: accounts({ accounts: [account({ status: "expiring" })] }) })),
    ).toMatchObject({
      outcome: "note",
      line: "This account's sign-in expires soon.",
      fix: "connect",
    });
    for (const status of ["expired", "missing"])
      expect(
        signInCheck(facts({ accounts: accounts({ accounts: [account({ status })] }) })),
        status,
      ).toMatchObject({ line: "This account needs you to sign in again.", fix: "connect" });
    // The provider refused the sign-in: the account's status alone still says it's saved.
    expect(signInCheck(facts({ attempt: attempt({ reason: "auth" }) }))).toMatchObject({
      line: "This account needs you to sign in again.",
      fix: "connect",
    });
    expect(signInCheck(facts({ attempt: attempt({ cause: "needs-api-key" }) }))).toMatchObject({
      line: "This model needs another kind of account than the one this bot uses.",
      fix: "account",
    });
    expect(
      signInCheck(facts({ accounts: accounts({ accounts: [account({ status: "weird" })] }) })).line,
    ).toBe("The gateway hasn't confirmed the sign-in yet.");
  });

  it("F-654: the model: listed, not listed for the account, not allowed for the bot's tasks, unknown to the gateway, not found", () => {
    expect(modelCheck(facts())).toMatchObject({
      outcome: "ok",
      line: "This model is listed for the bot's account.",
    });
    const unavailable = accounts({
      models: [{ ...accounts().models[0]!, available: false }],
    });
    expect(modelCheck(facts({ accounts: unavailable }))).toMatchObject({
      line: "This model isn't available with this bot's accounts now.",
      fix: "model",
    });
    const refused = accounts({
      modelsRefused: [{ botId: "otto", provider: "acme", model: "dev-1", why: null }],
    });
    expect(modelCheck(facts({ accounts: refused }))).toMatchObject({
      line: "The gateway doesn't allow this model for this bot's tasks.",
      fix: "model",
    });
    expect(modelCheck(facts({ attempt: attempt({ cause: "model-unknown" }) })).line).toBe(
      "The gateway doesn't know this bot's model.",
    );
    expect(modelCheck(facts({ accounts: accounts({ models: [] }) })).line).toBe(
      "Clawtrate couldn't find this model in the gateway's list.",
    );
  });

  it("F-654: the last attempt: refused for its sign-in, for billing, rate limited, timed out, answered, and not known with no paid check", () => {
    const line = (patch: Partial<AttemptFacts>) => attemptCheck(attempt(patch)).line;
    const lines = new Set([
      line({ reason: "auth" }),
      line({ reason: "billing" }),
      line({ reason: "rate-limit" }),
      line({ reason: "timeout" }),
    ]);
    expect(lines.size).toBe(4);
    expect(line({ reason: "auth" })).toBe("The provider refused the last attempt's sign-in.");
    expect(line({ reason: "billing" })).toBe("The provider refused the last attempt for billing.");
    expect(line({ reason: "rate-limit" })).toBe(
      "The provider limited the last attempt's requests.",
    );
    expect(line({ reason: "timeout" })).toBe("The last attempt timed out.");
    expect(line({ timedOut: true })).toBe("The last attempt timed out.");
    expect(line({ state: "completed" })).toBe("The last attempt answered.");
    expect(line({})).toBe("Clawtrate hasn't checked whether this account can answer.");
    expect(attemptCheck(attempt({})).reason).toContain("Help sends none");
  });

  it("F-654: the gateway's words give the reason where the typed one isn't held, as both versions write them", () => {
    for (const [reason, sentences] of Object.entries(SAID))
      for (const said of sentences) {
        expect(reasonFromWords(said), said).toBe(reason);
        expect(attemptCheck(attempt({ words: said })).line, said).toBe(
          attemptCheck(attempt({ reason: reason as AttemptFacts["reason"] })).line,
        );
      }
    expect(reasonFromWords("Something else went wrong.")).toBeNull();
    // A summary of every model failing names its reason in brackets at its end, whatever its words.
    for (const [suffix, reason] of [
      ["(auth)", "auth"],
      ["(auth_permanent)", "auth"],
      ["(billing)", "billing"],
      ["(rate_limit)", "rate-limit"],
      ["(overloaded)", "rate-limit"],
      ["(timeout)", "timeout"],
    ] as const) {
      expect(
        reasonFromWords(`All models failed (1): acme/dev-1: it stopped ${suffix}`),
        suffix,
      ).toBe(reason);
      expect(
        reasonFromWords(
          `Your request couldn't be completed: All models failed (2): acme/dev-1: failed (unknown) | beta/dev-2: it stopped ${suffix}`,
        ),
        `prefixed ${suffix}`,
      ).toBe(reason);
      expect(reasonFromWords(`Run stopped locally ${suffix}`), `unanchored ${suffix}`).toBeNull();
    }
    expect(
      reasonFromWords(
        "All models failed (2): acme/dev-1: 401 (auth) | acme/dev-2: 401 (auth). Re-authenticate with: openclaw models auth login --provider 'acme' --force",
      ),
    ).toBe("auth");
    expect(
      reasonFromWords(
        "All models failed (1): acme/dev-1: it stopped\nRun stopped locally (billing)",
      ),
    ).toBeNull();
    expect(
      attemptCheck(attempt({ state: "stopped", words: "Run stopped locally (billing)" })).line,
    ).toBe("The last attempt was stopped.");
    // The typed reason, as the gateway sends it on a run's end.
    expect(failoverReasonOf({ failoverReason: "auth" })).toBe("auth");
    expect(failoverReasonOf({ failoverReason: "auth_permanent" })).toBe("auth");
    expect(failoverReasonOf({ failoverReason: "billing" })).toBe("billing");
    expect(failoverReasonOf({ failoverReason: "rate_limit" })).toBe("rate-limit");
    expect(failoverReasonOf({ failoverReason: "overloaded" })).toBe("rate-limit");
    expect(failoverReasonOf({ failoverReason: "timeout" })).toBe("timeout");
    expect(failoverReasonOf({ failoverReason: "format" })).toBeNull();
    expect(failoverReasonOf({ failoverReason: "__proto__" })).toBeNull();
  });

  it("F-654: the owner's case: a message the gateway couldn't run, its cause 'other', is a sign-in to do again", () => {
    // Help says what the gateway's words said.
    const checks = botChecks(facts({ attempt: attempt({ words: SAID.auth[1] }) }));
    expect(checks.find((each) => each.id === "sign-in")).toMatchObject({
      outcome: "problem",
      line: "This account needs you to sign in again.",
      fix: "connect",
    });
    expect(checks.find((each) => each.id === "attempt")?.line).toBe(
      "The provider refused the last attempt's sign-in.",
    );
  });

  it("F-654: a routine's last run: finished, skipped, failed with and without its reason, not run, not read", () => {
    expect(routineCheck({ status: "ok", error: null }).line).toBe(
      "The routine's last run finished.",
    );
    expect(routineCheck({ status: "skipped", error: null }).outcome).toBe("note");
    expect(routineCheck({ status: "error", error: null })).toMatchObject({
      outcome: "problem",
      line: "The routine's last run failed. OpenClaw didn't say why.",
      words: null,
    });
    expect(routineCheck({ status: "error", error: SAID.billing[0] }).line).toBe(
      "The routine's last run failed: the provider refused it for billing.",
    );
    expect(routineCheck({ status: "error", error: "Disk full on the media box" })).toMatchObject({
      line: "The routine's last run failed.",
      words: "Disk full on the media box",
    });
    expect(routineCheck({ status: null, error: null }).line).toBe("This routine hasn't run yet.");
    expect(routineCheck(null).line).toBe("Clawtrate couldn't read this routine's runs.");
  });

  it("F-654: a waiting binding waits for the gateway to apply the change instead of checking the default model", () => {
    const waiting = binding({
      primary: null,
      provider: null,
      model: null,
      account: null,
      mode: "waiting",
      fallbacks: null,
    });
    const checks = botChecks(facts({ accounts: accounts({ bindings: [waiting] }) }));
    for (const id of ["account", "sign-in", "model"] as const) {
      expect(checks.find((each) => each.id === id)).toMatchObject({
        outcome: "waiting",
        line: "Waiting for the gateway to apply a change.",
        fix: "read-again",
      });
    }
  });

  it("F-654: a routine whose bot's model its account doesn't list says both", () => {
    const checks = botChecks(
      facts({
        accounts: accounts({ models: [{ ...accounts().models[0]!, available: false }] }),
        routine: { status: "error", error: null },
      }),
    );
    expect(checks.map((each) => each.id)).toEqual(["account", "sign-in", "model", "routine"]);
    expect(checks.find((each) => each.id === "model")?.line).toBe(
      "This model isn't available with this bot's accounts now.",
    );
  });
});

describe("F-654: through the client", () => {
  const provider = (gateway: { requests: Array<{ method: string }> }) =>
    gateway.requests.filter((each) => PROVIDER_OR_WRITE.includes(each.method));

  it("F-654: opened from a bot's failure, Help reads the accounts once with the app's own read, adds the bot's checks, and sends nothing to a provider", async () => {
    const { client, fake } = await accountsClient({ read: false });
    expect(client.state.accounts.status).not.toBe("ready");
    const before = fake.gateway.requests.length;
    await client.checkHelp({ botId: "otto" });
    const sent = fake.gateway.requests.slice(before).map((each) => each.method);
    expect(client.state.accounts.status).toBe("ready");
    expect(client.state.help?.subject).toEqual({ botId: "otto" });
    expect(client.state.help?.checks.map((each) => each.id)).toEqual(
      expect.arrayContaining(["account", "sign-in", "model"]),
    );
    expect(client.state.help?.checks.find((each) => each.id === "account")?.line).toBe(
      "This bot has an account for its model.",
    );
    expect(sent).toContain("gateway.identity.get");
    expect(provider(fake.gateway)).toEqual([]);
    // A bot the accounts read before it was made isn't in them: they are read again for it.
    const read = fake.gateway.requests.length;
    await client.closeHelp();
    fake.bots.push({ id: "fern", name: "Fern" });
    const entries = (fake.config.agents as { entries: Record<string, unknown> }).entries;
    entries.fern = { workspace: "/w/fern", model: { primary: "acme/dev-1@acme:work" } };
    await client.checkHelp({ botId: "fern" });
    expect(
      fake.gateway.requests.slice(read).some((each) => each.method === "models.authStatus"),
    ).toBe(true);
    client.closeHelp();
    await client.checkHelp({ botId: "otto" });
    // Checked again, the accounts held are used: no second read of them.
    const again = fake.gateway.requests.length;
    await client.checkHelp();
    expect(
      fake.gateway.requests.slice(again).filter((each) => each.method === "models.authStatus"),
    ).toEqual([]);
    expect(provider(fake.gateway)).toEqual([]);
    client.stop();
  });

  it("F-654: a run's live end with the gateway's typed reason is what the attempt check says, distinct for each", async () => {
    const lines = new Set<string>();
    for (const [failoverReason, line] of [
      ["auth", "The provider refused the last attempt's sign-in."],
      ["billing", "The provider refused the last attempt for billing."],
      ["rate_limit", "The provider limited the last attempt's requests."],
      ["timeout", "The last attempt timed out."],
    ] as const) {
      const { client, gateway, transcript } = await openTask();
      const runId = `run-${failoverReason}`;
      gateway.emit("chat", {
        runId,
        sessionKey: KEY,
        seq: 1,
        state: "error",
        errorMessage: "A message whose words name no reason.",
        errorDetail: { provider: "acme", model: "dev-1", failoverReason },
      });
      await until(() =>
        transcript().runs.some((each) => each.id === runId && each.state === "failed"),
      );
      await client.checkHelp({ botId: "otto", run: { key: KEY, runId } });
      const check = client.state.help?.checks.find((each) => each.id === "attempt");
      expect(check?.line, failoverReason).toBe(line);
      lines.add(check!.line);
      expect(provider(gateway)).toEqual([]);
      client.stop();
    }
    expect(lines.size).toBe(4);
  });

  it("#1761: when a different gateway answers at the same address, Help sends no account or bot reads, shows no bot rows, and offers no repairs", async () => {
    const BOT_CHECKS = new Set(["account", "sign-in", "model", "attempt", "routine", "desktop"]);
    const { client, fake } = await accountsClient({ read: false });
    expect(client.state.connection.gatewayId).toBe("gateway-a");
    expect(client.state.accounts.status).not.toBe("ready");
    fake.identity = "gateway-b";
    const before = fake.gateway.requests.length;
    await client.checkHelp({ botId: "otto" });
    const sent = fake.gateway.requests.slice(before).map((each) => each.method);
    expect(sent).toContain("gateway.identity.get");
    for (const method of ["models.authStatus", "config.get", "models.list", "agents.list"])
      expect(sent, method).not.toContain(method);
    expect(client.state.accounts.status).not.toBe("ready");
    expect(client.state.help?.checks.find((each) => each.id === "gateway")).toMatchObject({
      outcome: "problem",
      line: "A different gateway answered here.",
    });
    expect(client.state.help?.checks.filter((each) => BOT_CHECKS.has(each.id))).toEqual([]);
    expect(client.state.help?.checks.filter((each) => each.fix !== undefined)).toEqual([]);

    // Same for screen control: no node.list or computer.status goes out to the other gateway.
    client.closeHelp();
    const beforeDesktop = fake.gateway.requests.length;
    await client.checkHelp({ botId: "otto", desktop: true });
    const desktopSent = fake.gateway.requests.slice(beforeDesktop).map((each) => each.method);
    expect(desktopSent).toContain("gateway.identity.get");
    for (const method of ["node.list", "computer.status", "models.authStatus"])
      expect(desktopSent, method).not.toContain(method);
    expect(client.state.help?.checks.filter((each) => BOT_CHECKS.has(each.id))).toEqual([]);

    // An answering gateway that gives no identity isn't read for accounts or shown bot rows either.
    client.closeHelp();
    fake.identity = "";
    const beforeUnnamed = fake.gateway.requests.length;
    await client.checkHelp({ botId: "otto" });
    expect(fake.gateway.requests.slice(beforeUnnamed).map((each) => each.method)).not.toContain(
      "models.authStatus",
    );
    expect(client.state.help?.checks.find((each) => each.id === "gateway")).toMatchObject({
      outcome: "unknown",
      line: "Clawtrate can't tell which gateway answered.",
    });
    expect(client.state.help?.checks.filter((each) => BOT_CHECKS.has(each.id))).toEqual([]);

    // Opened on the right gateway, then checked again after a different gateway answers: bot rows go.
    client.closeHelp();
    fake.identity = "gateway-a";
    await client.checkHelp({ botId: "otto" });
    expect(client.state.help?.checks.some((each) => each.id === "account")).toBe(true);
    fake.identity = "gateway-b";
    const beforeAgain = fake.gateway.requests.length;
    await client.checkHelp();
    expect(fake.gateway.requests.slice(beforeAgain).map((each) => each.method)).not.toContain(
      "models.authStatus",
    );
    expect(client.state.help?.checks.find((each) => each.id === "gateway")).toMatchObject({
      outcome: "problem",
      line: "A different gateway answered here.",
    });
    expect(client.state.help?.checks.filter((each) => BOT_CHECKS.has(each.id))).toEqual([]);
    expect(client.state.help?.checks.filter((each) => each.fix !== undefined)).toEqual([]);
    client.stop();
  });

  it("#1761: if another gateway replaces this one at the same address while Help's reads are under way, Help says so and shows no bot or screen-control rows from it", async () => {
    const GATEWAY_BOT_CHECKS = new Set(["account", "sign-in", "model", "routine", "desktop"]);

    // Case 1: gateway A drops and B comes up while connectAttempts is waiting, after identity answered A.
    {
      const { client, fake, storage } = await accountsClient({ read: false });
      try {
        expect(client.state.connection.gatewayId).toBe("gateway-a");
        const holdHistory = deferred<void>();
        const historyEntered = deferred<void>();
        const origGet = storage.get;
        storage.get = async (key) => {
          if (key === "connect-attempts") {
            storage.get = origGet;
            historyEntered.resolve();
            await holdHistory.promise;
          }
          return origGet(key);
        };
        const beforeCheck = fake.gateway.requests.length;
        const checking = client.checkHelp({ botId: "otto" });
        await historyEntered.promise;
        // Wait for A's identity read to finish, then swap to B at the same address.
        await until(() =>
          fake.gateway.requests
            .slice(beforeCheck)
            .some((each) => each.method === "gateway.identity.get"),
        );
        const beforeSwap = fake.gateway.requests.length;
        fake.identity = "gateway-b";
        fake.gateway.dropAll();
        await until(() => client.state.connection.gatewayId === "gateway-b");
        const afterSwap = fake.gateway.requests.length;
        holdHistory.resolve();
        await checking;
        const sentToB = fake.gateway.requests.slice(afterSwap).map((each) => each.method);
        for (const method of ["models.authStatus", "config.get", "models.list", "agents.list"])
          expect(sentToB, method).not.toContain(method);
        expect(fake.gateway.requests.slice(beforeSwap).map((each) => each.method)).toContain(
          "gateway.identity.get",
        );
        expect(client.state.help?.checks.find((each) => each.id === "gateway")).toMatchObject({
          outcome: "problem",
          line: "A different gateway answered here.",
        });
        expect(client.state.help?.checks.filter((each) => GATEWAY_BOT_CHECKS.has(each.id))).toEqual(
          [],
        );
      } finally {
        client.stop();
      }
    }

    // Case 2: gateway A drops and B comes up at the same address before refreshAccounts finishes.
    {
      const { client, fake } = await accountsClient({ read: false });
      try {
        expect(client.state.connection.gatewayId).toBe("gateway-a");
        const origRefresh = client.refreshAccounts.bind(client);
        client.refreshAccounts = async () => {
          fake.identity = "gateway-b";
          fake.gateway.dropAll();
          await until(() => client.state.connection.gatewayId === "gateway-b");
          await origRefresh();
        };
        await client.checkHelp({ botId: "otto" });
        expect(client.state.accounts.status).toBe("ready");
        expect(client.state.help?.checks.find((each) => each.id === "gateway")).toMatchObject({
          outcome: "problem",
          line: "A different gateway answered here.",
        });
        expect(client.state.help?.checks.filter((each) => GATEWAY_BOT_CHECKS.has(each.id))).toEqual(
          [],
        );
        expect(client.state.help?.checks.filter((each) => each.fix !== undefined)).toEqual([]);
      } finally {
        client.stop();
      }
    }

    // Case 3: gateway A drops while node.list/computer.status is in flight: neither confirmed nor desktop shown.
    {
      const { client, fake } = await accountsClient({ read: false });
      try {
        expect(client.state.connection.gatewayId).toBe("gateway-a");
        const holdNodes = deferred<void>();
        const nodesEntered = deferred<void>();
        fake.gateway.handlers["node.list"] = async () => {
          nodesEntered.resolve();
          await holdNodes.promise;
          return { nodes: [] };
        };
        fake.gateway.handlers["computer.status"] = () => ({
          configured: false,
          available: false,
          error: null,
        });
        const checking = client.checkHelp({ botId: "otto", desktop: true });
        await nodesEntered.promise;
        fake.gateway.refuseConnections = true;
        fake.gateway.dropAll();
        holdNodes.resolve();
        await checking;
        expect(client.state.help?.checks.find((each) => each.id === "gateway")?.outcome).not.toBe(
          "ok",
        );
        expect(client.state.help?.checks.filter((each) => GATEWAY_BOT_CHECKS.has(each.id))).toEqual(
          [],
        );
      } finally {
        client.stop();
      }
    }
  });

  it("#1761: Help opened during a reconnect's identity gap fills in its origin once the same target names itself, so Check again shows the bot rows", async () => {
    const { client, fake } = await accountsClient({ read: false });
    try {
      expect(client.state.connection.gatewayId).toBe("gateway-a");
      // On reconnect, gateway.identity.get fails at first so connection.gatewayId stays null.
      const origIdentity = fake.gateway.handlers["gateway.identity.get"]!;
      const holdReconnectIdentity = deferred<unknown>();
      let firstAfterDrop = true;
      fake.gateway.handlers["gateway.identity.get"] = () => {
        if (firstAfterDrop) {
          firstAfterDrop = false;
          return holdReconnectIdentity.promise;
        }
        return Promise.reject(new Error("temporarily unavailable"));
      };
      const beforeHello = client.state.connection.hello;
      fake.gateway.dropAll();
      await until(
        () =>
          client.state.connection.status === "connected" &&
          client.state.connection.hello > beforeHello &&
          client.state.connection.gatewayId === null,
      );
      // Open Help during the identity gap while gateway.identity.get fails.
      await client.checkHelp({ botId: "otto" });
      expect(client.state.help?.origin.gatewayId).toBeNull();
      expect(client.state.help?.checks.find((each) => each.id === "gateway")).toMatchObject({
        outcome: "unknown",
        line: "Clawtrate can't tell which gateway answered.",
      });
      expect(client.state.help?.checks.some((each) => each.id === "account")).toBe(false);

      // The same target now names itself as gateway-a.
      fake.gateway.handlers["gateway.identity.get"] = origIdentity;
      holdReconnectIdentity.resolve({ deviceId: "gateway-a" });
      await until(() => client.state.connection.gatewayId === "gateway-a");

      // Check again fills in origin.gatewayId and shows the bot rows.
      await client.checkHelp();
      expect(client.state.help?.origin.gatewayId).toBe("gateway-a");
      expect(client.state.help?.checks.find((each) => each.id === "gateway")).toMatchObject({
        outcome: "ok",
        line: "This is the gateway you asked about.",
      });
      expect(client.state.help?.checks.map((each) => each.id)).toEqual(
        expect.arrayContaining(["account", "sign-in", "model"]),
      );

      // Once filled, a different gateway later answering at the same address is caught.
      fake.identity = "gateway-b";
      await client.checkHelp();
      expect(client.state.help?.checks.find((each) => each.id === "gateway")).toMatchObject({
        outcome: "problem",
        line: "A different gateway answered here.",
      });
      expect(client.state.help?.checks.some((each) => each.id === "account")).toBe(false);
    } finally {
      client.stop();
    }
  });

  it("#1761: the attempt row still shows when Help opens from a failed run while disconnected, while gateway-read bot rows wait for confirmation", async () => {
    const { client, gateway, transcript } = await openTask();
    try {
      const runId = "run-offline-attempt";
      gateway.emit("chat", {
        runId,
        sessionKey: KEY,
        seq: 1,
        state: "error",
        errorMessage: "A message whose words name no reason.",
        errorDetail: { provider: "acme", model: "dev-1", failoverReason: "auth" },
      });
      await until(() =>
        transcript().runs.some((each) => each.id === runId && each.state === "failed"),
      );
      gateway.refuseConnections = true;
      gateway.dropAll();
      await until(() => client.state.connection.status === "reconnecting");
      await client.checkHelp({ botId: "otto", run: { key: KEY, runId } });
      const ids = client.state.help?.checks.map((each) => each.id) ?? [];
      expect(ids).toContain("attempt");
      for (const id of ["account", "sign-in", "model", "routine", "desktop"] as const)
        expect(ids, id).not.toContain(id);
      expect(client.state.help?.checks.find((each) => each.id === "attempt")).toMatchObject({
        outcome: "problem",
        line: "The provider refused the last attempt's sign-in.",
      });
      expect(client.state.help?.checks.find((each) => each.id === "attempt")?.fix).toBeUndefined();
    } finally {
      client.stop();
    }
  });
});

describe("F-654: a routine's recorded words and the credential this client holds", () => {
  it("F-654: a skipped run's recorded error that repeats this device's token reaches the information button without it", async () => {
    const HELD = "device-token"; // what the harness's gateway gave this device
    const routine = "b848f781-dd42-4069-ba05-d104990bec2c";
    const gateway = grantingGateway();
    gateway.handlers["cron.status"] = () => ({ enabled: true });
    gateway.handlers["cron.list"] = () => ({
      jobs: [
        {
          id: routine,
          agentId: "otto",
          name: "Morning digest",
          enabled: true,
          createdAtMs: 1,
          updatedAtMs: 2,
          schedule: { kind: "cron", expr: "0 8 * * *", tz: "America/New_York" },
          sessionTarget: "isolated",
          wakeMode: "now",
          payload: { kind: "agentTurn", message: "Summarise yesterday." },
          delivery: { mode: "none" },
          state: { lastRunStatus: "skipped", lastError: `skipped: device ${HELD} is busy` },
        },
      ],
      hasMore: false,
    });
    const storage = memoryStorage({
      connection: JSON.stringify({ url: URL_A, token: null }),
      [tokenKey(URL_A)]: JSON.stringify({
        token: HELD,
        grantedScopes: ADMIN_SCOPES,
        heldScopes: INTERACTIVE_SCOPES,
        adminHeld: true,
      }),
    });
    const { client } = await openTask({ gateway, storage });
    await until(() => client.state.connection.canAdmin);
    await client.refreshRoutines();
    await until(() => client.state.routines.routines.length === 1);
    expect(client.state.routines.routines[0]?.lastStatus).toBe("skipped");
    await client.checkHelp({ botId: "otto", routine });
    const check = client.state.help?.checks.find((each) => each.id === "routine");
    expect(check?.line).toBe("The routine's last run was skipped.");
    expect(check?.words).toBe("skipped: device [removed] is busy");
    expect(JSON.stringify(client.state.help)).not.toContain(HELD);
    client.stop();
  });
});

describe("F-654: the bridge's Get help command", () => {
  it("F-654: a subject is checked as every id and task key is, and the commands beside it keep their own type", () => {
    expect(
      parseBridgeCommand({
        type: "helpCheck",
        subject: { botId: "otto", run: { key: "agent:otto:main", runId: "run-1" }, extra: 1 },
      }),
    ).toEqual({
      type: "helpCheck",
      subject: { botId: "otto", run: { key: "agent:otto:main", runId: "run-1" } },
    });
    expect(parseBridgeCommand({ type: "helpCheck" })).toEqual({ type: "helpCheck" });
    for (const subject of [null, "otto", { botId: "" }, { botId: "otto", run: "x" }])
      expect(
        () => parseBridgeCommand({ type: "helpCheck", subject }),
        JSON.stringify(subject),
      ).toThrow();
    for (const type of ["suspend", "retry", "connectDevGateway", "helpRepair", "helpClose"])
      expect(parseBridgeCommand({ type }).type).toBe(type);
  });
});

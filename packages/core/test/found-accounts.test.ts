// Accounts found for the person: the gateway's finder, `openclaw.setup.detect`. Its answers here
// are built from OpenClaw's source, not from what Clawtrate expects: the result schema
// (`SystemAgentSetupDetectResult` in the protocol package) and the candidates 2026.10.6's
// `detectInferenceBackends` (`dist/onboard-inference-*.mjs`), `detectAmbientInferenceBackends`
// (`dist/onboard-inference-ambient-*.mjs`) and `discoverSetupInference`
// (`dist/setup-inference-*.mjs`) build, with 2026.12.1's Codex row (`credentials`). Nothing here
// runs the finder: it looks into the computer's own tools and apps.
import { describe, expect, it } from "vitest";
import { AccountsEngine } from "../src/accounts-engine.ts";
import { initialAccountsState, type AccountsState } from "../src/accounts.ts";
import {
  activationFor,
  FIND_MS,
  foundOn,
  readFound,
  SETUP_ACTIVATE,
  SETUP_DETECT,
} from "../src/found-accounts.ts";
import { ADMIN_SCOPES, INTERACTIVE_SCOPES } from "../src/scopes.ts";
import { accountsClient, AccountsGateway } from "./accounts-fake.ts";
import { URL_A, URL_B } from "./client-harness.ts";
import { deferred, GatewayError, tokenKey, until } from "./fake-gateway.ts";

type Json = Record<string, unknown>;

/** Every kind 2026.10.6's finder offers, as it words them. */
const CANDIDATES_10_6: Json[] = [
  {
    kind: "existing-model",
    modelRef: "acme/dev-1",
    label: "Current model",
    detail: "acme/dev-1 — already configured",
    credentials: true,
    recommended: false,
    brandId: "acme",
  },
  {
    kind: "anthropic-api-key",
    modelRef: "anthropic/claude-opus-5-5",
    label: "Anthropic API key",
    detail: "ANTHROPIC_API_KEY set",
    credentials: true,
    recommended: false,
    brandId: "anthropic",
  },
  {
    kind: "claude-cli",
    modelRef: "claude-cli/claude-opus-5-5",
    label: "Claude Code",
    detail: "installed; login status unverified",
    recommended: false,
    brandId: "claude",
  },
  {
    kind: "codex-cli",
    modelRef: "openai/gpt-6-astra",
    label: "Codex",
    detail: "installed; stored credentials found; login status unverified",
    recommended: false,
    brandId: "openai",
  },
  {
    kind: "saved-auth:acme:work",
    modelRef: "acme/dev-1",
    brandId: "acme",
    label: "Saved acme sign-in",
    detail: "Verify this saved sign-in to use it. No new sign-in is needed.",
    recommended: false,
    credentials: true,
  },
  {
    kind: "provider-auto:apple-fm",
    modelTarget: "utility",
    modelRef: "apple-fm/system",
    brandId: "apple-fm",
    label: "Apple Foundation Models (on-device)",
    detail: "available locally",
    recommended: false,
    credentials: true,
  },
  {
    kind: "provider-auto:ollama",
    modelRef: "ollama/qwen3:8b",
    brandId: "ollama",
    label: "Ollama",
    detail: "qwen3:8b at http://127.0.0.1:11434",
    recommended: false,
    credentials: true,
  },
];

const detected = (candidates: Json[]) => ({
  candidates,
  unavailableCandidates: [],
  manualProviders: [],
  authOptions: [],
  workspace: "/w/main",
  setupComplete: true,
});

describe("what the finder found", () => {
  it("offers a gateway's key, Codex with a credential saved and a local model, and nothing else", () => {
    expect(readFound(detected(CANDIDATES_10_6))).toEqual([
      {
        kind: "anthropic-api-key",
        provider: "anthropic",
        where: "key",
        model: "anthropic/claude-opus-5-5",
        label: "Anthropic API key",
      },
      {
        kind: "codex-cli",
        provider: "openai",
        where: "codex",
        model: "openai/gpt-6-astra",
        label: "Codex",
      },
      {
        kind: "provider-auto:ollama",
        provider: "ollama",
        where: "local",
        model: "ollama/qwen3:8b",
        label: "Ollama",
      },
    ]);
  });

  it("never offers a Claude Code sign-in, whatever the finder says of it", () => {
    const claude = CANDIDATES_10_6.find((each) => each.kind === "claude-cli")!;
    const answers = [
      detected([claude]),
      detected([{ ...claude, credentials: true, detail: "installed; signed in" }]),
      detected([{ ...claude, recommended: true }]),
    ];
    for (const answer of answers) expect(readFound(answer)).toEqual([]);
  });

  it("offers Codex only with a sign-in saved, as 2026.10.6 and 2026.12.1 say it", () => {
    const codex = CANDIDATES_10_6.find((each) => each.kind === "codex-cli")!;
    const only = { ...codex, detail: "installed; login status unverified" };
    expect(readFound(detected([only]))).toEqual([]);
    // 2026.12.1: `credentials` says whether its sign-in file is there.
    expect(readFound(detected([{ ...only, credentials: false }]))).toEqual([]);
    expect(
      readFound(
        detected([
          {
            ...codex,
            detail: "stored credentials found; runtime installation required",
            credentials: true,
          },
        ]),
      ).map((row) => row.where),
    ).toEqual(["codex"]);
  });

  it("reads nothing from an answer it can't read", () => {
    for (const answer of [null, {}, { candidates: "x" }, { candidates: [{ kind: 1 }] }])
      expect(readFound(answer)).toEqual([]);
  });

  it("shows rows only on the connection they were found on", () => {
    const on = { gatewayId: "gateway-a", target: 7, connectedAt: 100 };
    const found = { on, rows: readFound(detected(CANDIDATES_10_6)) };
    expect(foundOn(found, on)).toHaveLength(3);
    expect(foundOn(found, { ...on, connectedAt: 200 })).toEqual([]);
    expect(foundOn(found, { ...on, gatewayId: "gateway-b" })).toEqual([]);
    expect(foundOn(found, { ...on, gatewayId: null })).toEqual([]);
  });
});

/** The accounts gateway, whose hello lists the finder unless told not to. */
function finderGateway(options: { listed?: boolean; answer?: () => unknown } = {}) {
  const fake = new AccountsGateway();
  const g = fake.gateway;
  const connect = g.connectReply!;
  g.connectReply = (params, url) => {
    const reply = connect(params, url);
    const hello = (reply as { payload?: { features?: { methods: string[] } } }).payload;
    if ((options.listed ?? true) && hello?.features) hello.features.methods = [SETUP_DETECT];
    return reply;
  };
  g.handlers[SETUP_DETECT] = options.answer ?? (() => detected(CANDIDATES_10_6));
  return fake;
}

describe("asking the finder", () => {
  it("asks once a connection, with admin, when the hello lists it", async () => {
    const fake = finderGateway();
    const { client, accounts } = await accountsClient({ gateway: fake });
    await client.findAccounts();
    await client.findAccounts();
    expect(fake.gateway.calls(SETUP_DETECT)).toEqual([{}]);
    expect(accounts().found?.rows.map((row) => row.kind)).toEqual([
      "anthropic-api-key",
      "codex-cli",
      "provider-auto:ollama",
    ]);
    expect(accounts().found?.on.gatewayId).toBe("gateway-a");
    client.stop();
  });

  it("never asks below admin", async () => {
    const fake = finderGateway();
    const { client, accounts } = await accountsClient({
      gateway: fake,
      scopes: INTERACTIVE_SCOPES,
    });
    await client.findAccounts();
    expect(fake.gateway.calls(SETUP_DETECT)).toEqual([]);
    expect(accounts().found ?? null).toBeNull();
    client.stop();
  });

  it("never asks a gateway whose hello doesn't list it", async () => {
    const fake = finderGateway({ listed: false });
    const { client, accounts } = await accountsClient({ gateway: fake, scopes: ADMIN_SCOPES });
    await client.findAccounts();
    expect(fake.gateway.calls(SETUP_DETECT)).toEqual([]);
    expect(accounts().found ?? null).toBeNull();
    client.stop();
  });

  it("a host that doesn't ask never asks any gateway, a second one included", async () => {
    const fake = finderGateway();
    const { client, storage } = await accountsClient({ gateway: fake, findAccounts: false });
    await client.findAccounts();
    // Connected by hand to another gateway with admin: still never asked.
    fake.identity = "gateway-b";
    storage.data.set(tokenKey(URL_B), storage.data.get(tokenKey(URL_A))!);
    await client.connect({ url: URL_B });
    await until(() => client.state.connection.gatewayId === "gateway-b");
    expect(client.state.connection.canAdmin).toBe(true);
    await client.findAccounts();
    expect(fake.gateway.calls(SETUP_DETECT)).toEqual([]);
    client.stop();
  });

  it("holds nothing while the finder is slow, and a failed one says nothing", async () => {
    const held = deferred<unknown>();
    const fake = finderGateway({ answer: () => held.promise });
    const { client, accounts } = await accountsClient({ gateway: fake, read: false });
    const finding = client.findAccounts();
    await until(() => fake.gateway.calls(SETUP_DETECT).length === 1);
    // The accounts read finishes while the finder is still out.
    await client.refreshAccounts();
    expect(accounts().status).toBe("ready");
    expect(accounts().found ?? null).toBeNull();
    held.reject(new GatewayError({ code: "UNAVAILABLE", message: "timed out" }));
    await finding;
    expect(accounts().found ?? null).toBeNull();
    expect(accounts().status).toBe("ready");
    expect(accounts().error).toBeNull();
    client.stop();
  });
});

it("gives the finder its own bound, past the finder's own 30 seconds", async () => {
  let state: AccountsState = initialAccountsState;
  const asked: Array<{ method: string; timeoutMs?: number }> = [];
  const engine = new AccountsEngine({
    request: async (method, _params, options) => {
      asked.push({ method, ...(options?.timeoutMs ? { timeoutMs: options.timeoutMs } : {}) });
      throw new Error("timed out");
    },
    readAgain: (read) => read(),
    supersededAgain: (read) => read(),
    get: () => state,
    update: (change) => (state = change(state)),
    bots: () => [],
    connected: () => true,
    admin: () => true,
    offers: (method) => method === SETUP_DETECT,
    refreshBots: async () => {},
    gateway: async () => "gateway-a",
    gatewayNow: () => "gateway-a",
    readStamp: () => ({ gatewayId: "gateway-a", target: 1, connectedAt: 1 }),
    target: () => 1,
    createMainTask: async () => {},
    now: () => 0,
    randomId: () => "id",
    log: () => {},
  });
  await engine.findAccounts();
  expect(asked).toEqual([{ method: SETUP_DETECT, timeoutMs: FIND_MS }]);
  expect(FIND_MS).toBeGreaterThan(30_000);
  expect(state.found ?? null).toBeNull();
});

/**
 * OpenClaw's activation for one bot, as 2026.10.6's `activateCandidate` and
 * `createSystemAgentModelSelectionUpdater` (`dist/setup-inference-*.mjs`,
 * `dist/setup-model-selection-*.mjs`) write it for an environment key named with an `agentId`:
 * that bot's model, its runtime pin in the bot's own `models`, and the model added to
 * `agents.defaults.models` where that list exists. `ok: false` writes nothing.
 */
function activates(fake: AccountsGateway, answer?: (params: Json) => unknown) {
  fake.gateway.handlers[SETUP_ACTIVATE] = (raw) => {
    const params = raw as Json;
    if (answer) return answer(params);
    const agents = fake.config.agents as Json;
    const entry = (agents.entries as Record<string, Json>)[params.agentId as string]!;
    const modelRef = params.modelRef as string;
    entry.model = { ...(entry.model as Json), primary: modelRef };
    entry.models = { ...(entry.models as Json), [modelRef]: { agentRuntime: { id: "openclaw" } } };
    fake.revision += 1;
    return { ok: true, modelRef, latencyMs: 812, lines: [`Model: ${modelRef}`] };
  };
}

/** A gateway whose finder found an Anthropic key, Codex and Ollama, asked on this connection. */
async function foundClient() {
  const fake = finderGateway();
  const harness = await accountsClient({ gateway: fake });
  await harness.client.findAccounts();
  return harness;
}

const foundKey = {
  name: "Juniper",
  avatar: null,
  account: null,
  provider: "anthropic",
  model: "claude-opus-5-5",
  effort: null,
  verifyAccountModel: true,
  found: "anthropic-api-key",
} as const;

/** Every setup method the client sent, the finder aside. */
const setupCalls = (fake: AccountsGateway) =>
  fake.gateway.requests
    .map((request) => request.method)
    .filter((method) => method.startsWith("openclaw.setup.") && method !== SETUP_DETECT);

describe("one press connects a found key for the bot being made", () => {
  it("makes the bot, then has the gateway activate the key for that bot alone", async () => {
    const { client, fake, accounts } = await foundClient();
    activates(fake);
    await expect(client.createBot(foundKey)).resolves.toEqual({ botId: "juniper", missing: [] });
    const order = fake.gateway.requests.map((request) => request.method);
    expect(order.indexOf("agents.create")).toBeLessThan(order.indexOf(SETUP_ACTIVATE));
    // Named by the new bot's id, with the finder's own kind and model: nothing that saves a
    // credential, and never the automatic ladder or the gateway's default route.
    expect(fake.gateway.calls(SETUP_ACTIVATE)).toEqual([
      { agentId: "juniper", kind: "anthropic-api-key", modelRef: "anthropic/claude-opus-5-5" },
    ]);
    expect(setupCalls(fake)).toEqual([SETUP_ACTIVATE]);
    expect(fake.gateway.calls("models.probe")).toEqual([]);
    expect(accounts().creation).toMatchObject({ status: "created", missing: [] });
    client.stop();
  });

  it("never activates without the bot's id, or for anything but a key", () => {
    const [key, codex, local] = readFound(detected(CANDIDATES_10_6));
    expect(() => activationFor("", key!)).toThrow();
    expect(() => activationFor("juniper", codex!)).toThrow();
    expect(() => activationFor("juniper", local!)).toThrow();
  });

  it.each([
    ["Codex", { provider: "openai", model: "gpt-6-astra", found: "codex-cli" }],
    ["a local model", { provider: "ollama", model: "qwen3:8b", found: "provider-auto:ollama" }],
    ["a key not found on this connection", { found: "openai-api-key" }],
  ])("makes nothing for %s", async (_what, change) => {
    const { client, fake } = await foundClient();
    activates(fake);
    await expect(client.createBot({ ...foundKey, ...change })).rejects.toThrow();
    expect(fake.gateway.calls("agents.create")).toEqual([]);
    expect(setupCalls(fake)).toEqual([]);
    client.stop();
  });

  it.each([
    [
      "the gateway refuses it",
      () => ({ ok: false, status: "auth", error: "401 invalid x-api-key" }),
    ],
    ["it answers for another model", () => ({ ok: true, modelRef: "anthropic/claude-haiku-5-5" })],
  ])(
    "a failed activation (%s) leaves the bot needing another account, nothing connected",
    async (_why, answer) => {
      const { client, fake, accounts } = await foundClient();
      const held = accounts().accounts.map((account) => account.id);
      activates(fake, answer);
      await expect(client.createBot(foundKey)).resolves.toEqual({
        botId: "juniper",
        missing: ["account-model"],
      });
      expect(accounts().creation).toMatchObject({
        status: "partial",
        accountChecked: "anthropic-api-key",
      });
      expect(accounts().accounts.map((account) => account.id)).toEqual(held);
      // Finish needs another account: the refused key is never tried again unasked.
      await expect(client.finishBot("juniper")).rejects.toThrow("Choose another account");
      expect(fake.gateway.calls(SETUP_ACTIVATE)).toHaveLength(1);
      client.stop();
    },
  );

  it("a second press while one is activating sends nothing more", async () => {
    const { client, fake } = await foundClient();
    const held = deferred<unknown>();
    activates(fake, () => held.promise);
    const first = client.createBot(foundKey);
    await until(() => fake.gateway.calls(SETUP_ACTIVATE).length === 1);
    await expect(client.createBot(foundKey)).rejects.toThrow("A bot is already being created.");
    held.resolve({ ok: false, status: "unavailable", error: "Provider login was cancelled." });
    await expect(first).resolves.toMatchObject({ missing: ["account-model"] });
    expect(fake.gateway.calls("agents.create")).toHaveLength(1);
    expect(fake.gateway.calls(SETUP_ACTIVATE)).toHaveLength(1);
    client.stop();
  });
});

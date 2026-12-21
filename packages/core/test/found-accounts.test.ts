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
import { FIND_MS, foundOn, readFound, SETUP_DETECT } from "../src/found-accounts.ts";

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
    const found = { on, rows: readFound(detected(CANDIDATES_10_6)), claudeCode: null };
    expect(foundOn(found, on)).toHaveLength(3);
    expect(foundOn(found, { ...on, connectedAt: 200 })).toEqual([]);
    expect(foundOn(found, { ...on, gatewayId: "gateway-b" })).toEqual([]);
    expect(foundOn(found, { ...on, gatewayId: null })).toEqual([]);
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

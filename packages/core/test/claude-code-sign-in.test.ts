// Switching a bot to Claude Code's sign-in on the gateway's computer (#934): the gateway's finder
// lists Claude Code, and its activation (`openclaw.setup.activate`, kind `claude-cli`) runs one test
// turn through it and, only when that answers, points the bot at it. The answers and the config
// writes here are OpenClaw's, read from 2026.10.6, 2026.11.10 and 2026.12.1
// (docs/research/claude-code-sign-in.md): the finder's Claude Code row is the same on each, as is
// what activation writes. Nothing here runs a finder or a Claude Code.
import { describe, expect, it } from "vitest";
import { readClaudeCode, SETUP_ACTIVATE, SETUP_DETECT } from "../src/found-accounts.ts";
import { INTERACTIVE_SCOPES } from "../src/scopes.ts";
import { gatewayStamp } from "../src/types.ts";
import { accountsClient, AccountsGateway } from "./accounts-fake.ts";
import { GatewayError } from "./fake-gateway.ts";

type Json = Record<string, unknown>;

/** The finder's Claude Code row, as 2026.10.6 through 2026.12.1 word it: installed, nothing more. */
const CLAUDE_CODE_ROW: Json = {
  kind: "claude-cli",
  modelRef: "claude-cli/claude-opus-5-5",
  label: "Claude Code",
  detail: "installed; login status unverified",
  recommended: false,
  brandId: "claude",
};
const MODEL = "anthropic/claude-opus-5-5";

/**
 * The gateway, its hello listing the finder and activation unless told not to. Activation does as
 * OpenClaw's `activateSetupInference` does for `claude-cli` with an `agentId`: on a test turn that
 * answers, the bot's primary model (a string where it had none, its fallbacks kept), that model's
 * `claude-cli` runtime in the bot's `models`, and an empty entry in the gateway's list of models
 * when it has one; otherwise nothing.
 */
function claudeCodeGateway(options: { methods?: string[]; ending?: "ok" | "auth" | "busy" } = {}) {
  const fake = new AccountsGateway();
  const g = fake.gateway;
  const connect = g.connectReply!;
  g.connectReply = (params, url) => {
    const reply = connect(params, url);
    const hello = (reply as { payload?: { features?: { methods: string[] } } }).payload;
    if (hello?.features) hello.features.methods = options.methods ?? [SETUP_DETECT, SETUP_ACTIVATE];
    return reply;
  };
  g.handlers[SETUP_DETECT] = () => ({ candidates: [CLAUDE_CODE_ROW] });
  g.handlers[SETUP_ACTIVATE] = (params) => {
    const { agentId } = params as { agentId: string };
    const ending = options.ending ?? "ok";
    if (ending === "busy")
      throw new GatewayError({
        code: "UNAVAILABLE",
        message: "setup is busy with another session",
      });
    if (ending === "auth")
      return { ok: false, status: "auth", error: "Claude Code is not signed in. Run /login." };
    const agents = fake.config.agents as Json;
    const bot = (agents.entries as Record<string, Json>)[agentId]!;
    const model = bot.model as Json | string | undefined;
    bot.model = model && typeof model === "object" ? { ...model, primary: MODEL } : MODEL;
    const models = (bot.models ?? {}) as Record<string, Json>;
    bot.models = { ...models, [MODEL]: { ...models[MODEL], agentRuntime: { id: "claude-cli" } } };
    const listed = (agents.defaults as Json).models as Json | undefined;
    if (listed && Object.keys(listed).length > 0) listed[MODEL] ??= {};
    fake.revision += 1;
    return { ok: true, modelRef: MODEL, latencyMs: 900, lines: [`Model: ${MODEL}`] };
  };
  return fake;
}

async function found(fake: AccountsGateway, scopes?: readonly string[]) {
  const harness = await accountsClient({ gateway: fake, ...(scopes ? { scopes } : {}) });
  await harness.client.findAccounts();
  return harness;
}

const entry = (fake: AccountsGateway, bot: string) =>
  ((fake.config.agents as Json).entries as Record<string, Json>)[bot]!;

describe("Claude Code on the gateway's computer", () => {
  it("F-676: reads the finder's Claude Code row, which no version words as signed in", () => {
    expect(readClaudeCode({ candidates: [CLAUDE_CODE_ROW] })).toBe("claude-cli/claude-opus-5-5");
    expect(readClaudeCode({ candidates: [{ ...CLAUDE_CODE_ROW, modelRef: "anthropic/x" }] })).toBe(
      null,
    );
    for (const answer of [null, {}, { candidates: [{ kind: "codex-cli", modelRef: "openai/x" }] }])
      expect(readClaudeCode(answer)).toBeNull();
  });

  it("F-676: is offered only where the hello lists activation, and only with admin", async () => {
    const listed = await found(claudeCodeGateway());
    expect(listed.accounts().found?.claudeCode).toBe("claude-cli/claude-opus-5-5");
    listed.client.stop();
    const unlisted = await found(claudeCodeGateway({ methods: [SETUP_DETECT] }));
    expect(unlisted.accounts().found?.claudeCode).toBeNull();
    unlisted.client.stop();
    const fake = claudeCodeGateway();
    const below = await found(fake, INTERACTIVE_SCOPES);
    expect(below.accounts().found ?? null).toBeNull();
    await expect(
      below.client.switchToClaudeCode("pip", gatewayStamp(below.client.state.connection)),
    ).rejects.toThrow();
    expect(fake.gateway.calls(SETUP_ACTIVATE)).toEqual([]);
    below.client.stop();
  });

  it("F-676: switches the bot through the gateway's activation and says what changed", async () => {
    const fake = claudeCodeGateway();
    const { client } = await found(fake);
    const result = await client.switchToClaudeCode("pip", gatewayStamp(client.state.connection));
    expect(fake.gateway.calls(SETUP_ACTIVATE)).toEqual([
      { kind: "claude-cli", agentId: "pip", modelRef: "claude-cli/claude-opus-5-5" },
    ]);
    expect(result).toEqual({
      switched: true,
      problem: null,
      modelChange: { before: "acme/dev-1@acme:home", after: MODEL },
    });
    client.stop();
  });

  it("F-676: Put back restores the model and takes away only what the switch added", async () => {
    const fake = claudeCodeGateway();
    (fake.config.agents as Json).defaults = {
      model: { primary: "acme/dev-1" },
      models: { "acme/dev-1": { alias: "dev" } },
    };
    const before = JSON.parse(JSON.stringify(fake.config)) as Json;
    const { client } = await found(fake);
    const { modelChange } = await client.switchToClaudeCode(
      "pip",
      gatewayStamp(client.state.connection),
    );
    expect(entry(fake, "pip").models).toEqual({ [MODEL]: { agentRuntime: { id: "claude-cli" } } });
    await client.putBackModel(
      "pip",
      modelChange!.before,
      modelChange!.after,
      gatewayStamp(client.state.connection),
    );
    expect(fake.config).toEqual(before);
    client.stop();
  });

  it("F-676: Put back keeps a bot's own entry for the model, with its runtime as it was", async () => {
    const fake = claudeCodeGateway();
    entry(fake, "main").models = { [MODEL]: { params: { effort: "high" } } };
    const { client } = await found(fake);
    const { modelChange } = await client.switchToClaudeCode(
      "main",
      gatewayStamp(client.state.connection),
    );
    expect(modelChange).toEqual({ before: null, after: MODEL });
    expect(entry(fake, "main").model).toBe(MODEL);
    await client.putBackModel("main", null, MODEL, gatewayStamp(client.state.connection));
    expect(entry(fake, "main").model).toBeUndefined();
    expect(entry(fake, "main").models).toEqual({ [MODEL]: { params: { effort: "high" } } });
    client.stop();
  });

  it("F-676: leaves a model changed since as it is", async () => {
    const fake = claudeCodeGateway();
    const { client } = await found(fake);
    const { modelChange } = await client.switchToClaudeCode(
      "pip",
      gatewayStamp(client.state.connection),
    );
    (entry(fake, "pip").model as Json).primary = "globex/dev-1";
    fake.revision += 1;
    await expect(
      client.putBackModel(
        "pip",
        modelChange!.before,
        modelChange!.after,
        gatewayStamp(client.state.connection),
      ),
    ).rejects.toThrow(/changed since/);
    expect((entry(fake, "pip").model as Json).primary).toBe("globex/dev-1");
    client.stop();
  });

  it("F-676: an expired sign-in changes nothing, and says so without the gateway's command", async () => {
    const fake = claudeCodeGateway({ ending: "auth" });
    const before = JSON.parse(JSON.stringify(fake.config)) as Json;
    const { client } = await found(fake);
    const result = await client.switchToClaudeCode("pip", gatewayStamp(client.state.connection));
    expect(result.switched).toBe(false);
    expect(result.modelChange).toBeNull();
    expect(result.problem).toMatch(/isn't signed in, or its sign-in has expired/);
    expect(result.problem).not.toMatch(/login/i);
    expect(fake.config).toEqual(before);
    client.stop();
  });

  it("F-676: a busy gateway changes nothing", async () => {
    const fake = claudeCodeGateway({ ending: "busy" });
    const before = JSON.parse(JSON.stringify(fake.config)) as Json;
    const { client } = await found(fake);
    const result = await client.switchToClaudeCode("pip", gatewayStamp(client.state.connection));
    expect(result.switched).toBe(false);
    expect(result.problem).toMatch(/busy with another setup/);
    expect(result.modelChange).toBeNull();
    expect(fake.config).toEqual(before);
    client.stop();
  });
});

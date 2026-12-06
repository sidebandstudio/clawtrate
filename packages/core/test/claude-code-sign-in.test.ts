// Switching a bot to Claude Code's sign-in on the gateway's computer (#934): the gateway's finder
// lists Claude Code, and its activation (`openclaw.setup.activate`, kind `claude-cli`) runs one test
// turn through it and, only when that answers, points the bot at it. The answers and the config
// writes here are OpenClaw's, read from 2026.10.6, 2026.11.10 and 2026.12.1
// (docs/research/claude-code-sign-in.md): the finder's Claude Code row is the same on each, as is
// what activation writes. Nothing here runs a finder or a Claude Code.
import { describe, expect, it, vi } from "vitest";
import {
  ACTIVATE_MS,
  readClaudeCode,
  SETUP_ACTIVATE,
  SETUP_DETECT,
  SWITCH_NOT_KEPT,
} from "../src/found-accounts.ts";
import { createBridgeSession, parseBridgeCommand } from "../src/bridge.ts";
import type { ClawtrateClient } from "../src/client.ts";
import { INTERACTIVE_SCOPES } from "../src/scopes.ts";
import { gatewayStamp } from "../src/types.ts";
import { accountsClient, AccountsGateway } from "./accounts-fake.ts";
import { type Frame, GatewayError, until } from "./fake-gateway.ts";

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
type Ending = "ok" | "auth" | "busy" | "lost" | "lost-unwritten";

/** What activation writes for `agentId` once its test turn answers. */
function activate(fake: AccountsGateway, agentId: string) {
  const agents = fake.config.agents as Json;
  const bot = (agents.entries as Record<string, Json>)[agentId]!;
  const model = bot.model as Json | string | undefined;
  bot.model = model && typeof model === "object" ? { ...model, primary: MODEL } : MODEL;
  const models = (bot.models ?? {}) as Record<string, Json>;
  bot.models = { ...models, [MODEL]: { ...models[MODEL], agentRuntime: { id: "claude-cli" } } };
  const listed = (agents.defaults as Json).models as Json | undefined;
  if (listed && Object.keys(listed).length > 0) listed[MODEL] ??= {};
  fake.revision += 1;
}

/** `lost`: written, its answer never sent; `lost-unwritten`: neither, as yet. */
function claudeCodeGateway(options: { methods?: string[]; ending?: Ending } = {}) {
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
    if (ending === "lost-unwritten") return new Promise(() => {});
    activate(fake, agentId);
    if (ending === "lost") return new Promise(() => {});
    return { ok: true, modelRef: MODEL, latencyMs: 900, lines: [`Model: ${MODEL}`] };
  };
  return fake;
}

/** A press on Connect, on the connection whose find showed the offer. */
const press = (client: ClawtrateClient, bot: string) =>
  client.switchToClaudeCode(
    bot,
    gatewayStamp(client.state.connection),
    client.state.connection.connectedAt,
  );

/** Undo on the switch's page, naming the switch its answer gave. */
const putBack = (client: ClawtrateClient, bot: string, change: { id: number }) =>
  client.undoSwitchToClaudeCode(bot, change.id, gatewayStamp(client.state.connection));

/** A press whose activation never answers: the client gives up after `ACTIVATE_MS`. */
async function unanswered(client: ClawtrateClient, bot: string) {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const result = press(client, bot);
    await vi.advanceTimersByTimeAsync(ACTIVATE_MS + 1_000);
    return await result;
  } finally {
    vi.useRealTimers();
  }
}

async function found(fake: AccountsGateway, scopes?: readonly string[]) {
  const harness = await accountsClient({ gateway: fake, ...(scopes ? { scopes } : {}) });
  await harness.client.findAccounts();
  return harness;
}

const entry = (fake: AccountsGateway, bot: string) =>
  ((fake.config.agents as Json).entries as Record<string, Json>)[bot]!;

describe("Claude Code on the gateway's computer", () => {
  it("F-679: reads the finder's Claude Code row, which no version words as signed in", () => {
    expect(readClaudeCode({ candidates: [CLAUDE_CODE_ROW] })).toBe("claude-cli/claude-opus-5-5");
    expect(readClaudeCode({ candidates: [{ ...CLAUDE_CODE_ROW, modelRef: "anthropic/x" }] })).toBe(
      null,
    );
    for (const answer of [null, {}, { candidates: [{ kind: "codex-cli", modelRef: "openai/x" }] }])
      expect(readClaudeCode(answer)).toBeNull();
  });

  it("F-679: is offered only where the hello lists activation, and only with admin", async () => {
    const listed = await found(claudeCodeGateway());
    expect(listed.accounts().found?.claudeCode).toBe("claude-cli/claude-opus-5-5");
    listed.client.stop();
    const unlisted = await found(claudeCodeGateway({ methods: [SETUP_DETECT] }));
    expect(unlisted.accounts().found?.claudeCode).toBeNull();
    unlisted.client.stop();
    const fake = claudeCodeGateway();
    const below = await found(fake, INTERACTIVE_SCOPES);
    expect(below.accounts().found ?? null).toBeNull();
    await expect(press(below.client, "pip")).rejects.toThrow();
    expect(fake.gateway.calls(SETUP_ACTIVATE)).toEqual([]);
    below.client.stop();
  });

  it("F-679: switches the bot through the gateway's activation and says what changed", async () => {
    const fake = claudeCodeGateway();
    const { client } = await found(fake);
    const result = await press(client, "pip");
    expect(fake.gateway.calls(SETUP_ACTIVATE)).toEqual([
      { kind: "claude-cli", agentId: "pip", modelRef: "claude-cli/claude-opus-5-5" },
    ]);
    expect(result).toEqual({
      switched: true,
      problem: null,
      modelChange: { before: "acme/dev-1@acme:home", after: MODEL, id: expect.any(Number) },
    });
    client.stop();
  });

  it("F-679: Put back restores the model and takes away only what the switch added", async () => {
    const fake = claudeCodeGateway();
    (fake.config.agents as Json).defaults = {
      model: { primary: "acme/dev-1" },
      models: { "acme/dev-1": { alias: "dev" } },
    };
    const before = JSON.parse(JSON.stringify(fake.config)) as Json;
    const { client } = await found(fake);
    const { modelChange } = await press(client, "pip");
    expect(entry(fake, "pip").models).toEqual({ [MODEL]: { agentRuntime: { id: "claude-cli" } } });
    await putBack(client, "pip", modelChange!);
    expect(fake.config).toEqual(before);
    client.stop();
  });

  it("F-679: Put back keeps a bot's own entry for the model, with its runtime as it was", async () => {
    const fake = claudeCodeGateway();
    entry(fake, "main").models = { [MODEL]: { params: { effort: "high" } } };
    const { client } = await found(fake);
    const { modelChange } = await press(client, "main");
    expect(modelChange).toEqual({ before: null, after: MODEL, id: expect.any(Number) });
    expect(entry(fake, "main").model).toBe(MODEL);
    await putBack(client, "main", modelChange!);
    expect(entry(fake, "main").model).toBeUndefined();
    expect(entry(fake, "main").models).toEqual({ [MODEL]: { params: { effort: "high" } } });
    client.stop();
  });

  it("F-679: leaves a model changed since as it is", async () => {
    const fake = claudeCodeGateway();
    const { client } = await found(fake);
    const { modelChange } = await press(client, "pip");
    (entry(fake, "pip").model as Json).primary = "globex/dev-1";
    fake.revision += 1;
    await expect(putBack(client, "pip", modelChange!)).rejects.toThrow(/changed since/);
    expect((entry(fake, "pip").model as Json).primary).toBe("globex/dev-1");
    client.stop();
  });

  it("F-679: an expired sign-in changes nothing, and says so without the gateway's command", async () => {
    const fake = claudeCodeGateway({ ending: "auth" });
    const before = JSON.parse(JSON.stringify(fake.config)) as Json;
    const { client } = await found(fake);
    const result = await press(client, "pip");
    expect(result.switched).toBe(false);
    expect(result.modelChange).toBeNull();
    expect(result.problem).toMatch(/isn't signed in, or its sign-in has expired/);
    expect(result.problem).not.toMatch(/login/i);
    expect(fake.config).toEqual(before);
    client.stop();
  });

  it("F-679: a press on another connection than the one whose find showed the offer sends nothing", async () => {
    const fake = claudeCodeGateway();
    const { client } = await found(fake);
    const shownOn = client.state.connection.connectedAt! - 1;
    await expect(
      client.switchToClaudeCode("pip", gatewayStamp(client.state.connection), shownOn),
    ).rejects.toThrow();
    expect(fake.gateway.calls(SETUP_ACTIVATE)).toEqual([]);
    client.stop();
  });

  it("F-679: a switch whose read after fails is put back all the same", async () => {
    const fake = claudeCodeGateway();
    const before = JSON.parse(JSON.stringify(fake.config)) as Json;
    const { client } = await found(fake);
    const activation = fake.gateway.handlers[SETUP_ACTIVATE]!;
    const read = fake.gateway.handlers["config.get"]!;
    fake.gateway.handlers[SETUP_ACTIVATE] = (params) => {
      fake.gateway.handlers["config.get"] = () => {
        fake.gateway.handlers["config.get"] = read;
        throw new GatewayError({ code: "UNAVAILABLE", message: "config unavailable" });
      };
      return activation(params);
    };
    const result = await press(client, "pip");
    expect(result.modelChange).toEqual({
      before: "acme/dev-1@acme:home",
      after: MODEL,
      id: expect.any(Number),
    });
    await putBack(client, "pip", result.modelChange!);
    expect(fake.config).toEqual(before);
    client.stop();
  });

  it("F-679: a model another device set before the read is not the switch's to put back", async () => {
    const fake = claudeCodeGateway();
    const { client } = await found(fake);
    const activation = fake.gateway.handlers[SETUP_ACTIVATE]!;
    fake.gateway.handlers[SETUP_ACTIVATE] = (params) => {
      const answer = activation(params);
      (entry(fake, "pip").model as Json).primary = "globex/dev-1";
      fake.revision += 1;
      return answer;
    };
    const result = await press(client, "pip");
    expect(result).toMatchObject({ switched: true, modelChange: null });
    // Its own record, the client's first, went once the read showed the model moved.
    await expect(putBack(client, "pip", { id: 1 })).rejects.toThrow(SWITCH_NOT_KEPT);
    expect((entry(fake, "pip").model as Json).primary).toBe("globex/dev-1");
    client.stop();
  });

  it("F-679: each bot switched keeps its own Put back, and one with none says Undo couldn't run", async () => {
    const fake = claudeCodeGateway();
    const before = JSON.parse(JSON.stringify(fake.config)) as Json;
    const { client } = await found(fake);
    const pip = (await press(client, "pip")).modelChange!;
    const main = (await press(client, "main")).modelChange!;
    await putBack(client, "pip", pip);
    await putBack(client, "main", main);
    expect(fake.config).toEqual(before);
    const revision = fake.revision;
    await expect(putBack(client, "pip", pip)).rejects.toThrow(SWITCH_NOT_KEPT);
    expect(fake.revision).toBe(revision);
    client.stop();
  });

  it("F-679: Put back keeps the runtime's settings added since", async () => {
    const fake = claudeCodeGateway();
    const { client } = await found(fake);
    const { modelChange } = await press(client, "pip");
    const runtime = { id: "claude-cli", args: ["--verbose"] };
    entry(fake, "pip").models = { [MODEL]: { agentRuntime: runtime } };
    fake.revision += 1;
    await putBack(client, "pip", modelChange!);
    expect((entry(fake, "pip").model as Json).primary).toBe("acme/dev-1@acme:home");
    expect(entry(fake, "pip").models).toEqual({ [MODEL]: { agentRuntime: runtime } });
    client.stop();
  });

  it("F-679: an unanswered switch is unconfirmed, and a later press keeps its Put back", async () => {
    const fake = claudeCodeGateway({ ending: "lost" });
    const before = JSON.parse(JSON.stringify(fake.config)) as Json;
    const { client } = await found(fake);
    const lost = await unanswered(client, "pip");
    expect(lost.switched).toBeNull();
    expect(lost.problem).toBe("The gateway didn't answer.");
    expect(lost.modelChange).toEqual({
      before: "acme/dev-1@acme:home",
      after: MODEL,
      id: expect.any(Number),
    });
    fake.gateway.handlers[SETUP_ACTIVATE] = (params) => {
      activate(fake, (params as { agentId: string }).agentId);
      return { ok: true, modelRef: MODEL };
    };
    expect(await press(client, "pip")).toMatchObject({ switched: true, modelChange: null });
    await putBack(client, "pip", lost.modelChange!);
    expect(fake.config).toEqual(before);
    client.stop();
  }, 15_000);

  it("F-679: an unanswered switch that lands after its read is put back from the bot's model before it", async () => {
    const fake = claudeCodeGateway({ ending: "lost-unwritten" });
    const before = JSON.parse(JSON.stringify(fake.config)) as Json;
    const { client } = await found(fake);
    expect(await unanswered(client, "pip")).toMatchObject({ switched: null, modelChange: null });
    // The gateway's test turn answers only now, and it writes the switch.
    activate(fake, "pip");
    fake.gateway.handlers[SETUP_ACTIVATE] = (params) => {
      activate(fake, (params as { agentId: string }).agentId);
      return { ok: true, modelRef: MODEL };
    };
    const again = await press(client, "pip");
    expect(again.modelChange).toEqual({
      before: "acme/dev-1@acme:home",
      after: MODEL,
      id: expect.any(Number),
    });
    await putBack(client, "pip", again.modelChange!);
    expect(fake.config).toEqual(before);
    client.stop();
  }, 15_000);

  it("F-679: a connection lost just after the gateway confirms keeps the switch's Undo across the reconnect", async () => {
    const fake = claudeCodeGateway();
    const before = JSON.parse(JSON.stringify(fake.config)) as Json;
    const { client } = await found(fake);
    const first = client.state.connection.connectedAt;
    const socket = fake.gateway.sockets.at(-1)!;
    const push = socket.push.bind(socket);
    // The gateway's yes arrives, and the connection goes before the client reads the config again.
    socket.push = (frame) => {
      push(frame);
      const activation = fake.gateway.requests.find((each) => each.method === SETUP_ACTIVATE);
      if ((frame as Frame).type === "res" && (frame as Frame).id === activation?.id)
        fake.gateway.dropAll();
    };
    const result = await press(client, "pip");
    expect(result).toEqual({
      switched: true,
      problem: null,
      modelChange: { before: "acme/dev-1@acme:home", after: MODEL, id: expect.any(Number) },
    });
    await until(
      () =>
        client.state.connection.status === "connected" &&
        client.state.connection.connectedAt !== first,
    );
    await putBack(client, "pip", result.modelChange!);
    expect(fake.config).toEqual(before);
    client.stop();
  });

  it("F-679: an Undo of an earlier switch is refused, and the latest restores its own model before", async () => {
    const fake = claudeCodeGateway();
    const { client } = await found(fake);
    const earlier = (await press(client, "pip")).modelChange!;
    (entry(fake, "pip").model as Json).primary = "globex/dev-1";
    fake.revision += 1;
    const latest = (await press(client, "pip")).modelChange!;
    expect(latest).toEqual({ before: "globex/dev-1", after: MODEL, id: expect.any(Number) });
    const revision = fake.revision;
    await expect(putBack(client, "pip", earlier)).rejects.toThrow(SWITCH_NOT_KEPT);
    expect(fake.revision).toBe(revision);
    expect((entry(fake, "pip").model as Json).primary).toBe(MODEL);
    await putBack(client, "pip", latest);
    expect((entry(fake, "pip").model as Json).primary).toBe("globex/dev-1");
    client.stop();
  });

  it("F-679: Undo restores the model its record kept, whatever model the command names", async () => {
    const fake = claudeCodeGateway();
    const before = JSON.parse(JSON.stringify(fake.config)) as Json;
    const { client } = await found(fake);
    const { modelChange } = await press(client, "pip");
    const command = parseBridgeCommand({
      type: "undoSwitchToClaudeCode",
      botId: "pip",
      id: modelChange!.id,
      stamp: gatewayStamp(client.state.connection),
      before: "globex/dev-1",
      after: MODEL,
    });
    await createBridgeSession(client).apply(command);
    expect(fake.config).toEqual(before);
    client.stop();
  });

  it("F-679: with the setup token on, an Undo of a switch with no record sends nothing", async () => {
    const fake = claudeCodeGateway();
    const harness = await accountsClient({ gateway: fake, setupTokenSignIn: true });
    await harness.client.findAccounts();
    const { client } = harness;
    const { modelChange } = await press(client, "pip");
    const revision = fake.revision;
    await expect(putBack(client, "pip", { id: modelChange!.id + 1 })).rejects.toThrow(
      SWITCH_NOT_KEPT,
    );
    expect(fake.revision).toBe(revision);
    expect((entry(fake, "pip").model as Json).primary).toBe(MODEL);
    client.stop();
  });

  it("F-679: a busy gateway changes nothing", async () => {
    const fake = claudeCodeGateway({ ending: "busy" });
    const before = JSON.parse(JSON.stringify(fake.config)) as Json;
    const { client } = await found(fake);
    const result = await press(client, "pip");
    expect(result.switched).toBe(false);
    expect(result.problem).toMatch(/busy with another setup/);
    expect(result.modelChange).toBeNull();
    expect(fake.config).toEqual(before);
    client.stop();
  });

  it("F-679: a busy refusal while another client switches the bot is no change of this one's", async () => {
    const fake = claudeCodeGateway();
    const { client } = await found(fake);
    // Another client's activation of the same bot lands while this one's is refused as busy.
    fake.gateway.handlers[SETUP_ACTIVATE] = (params) => {
      activate(fake, (params as { agentId: string }).agentId);
      throw new GatewayError({
        code: "UNAVAILABLE",
        message: "setup is busy with another session",
      });
    };
    const result = await press(client, "pip");
    expect(result).toEqual({
      switched: false,
      problem: expect.stringMatching(/busy with another setup/),
      modelChange: null,
    });
    const revision = fake.revision;
    await expect(putBack(client, "pip", { id: 1 })).rejects.toThrow(SWITCH_NOT_KEPT);
    expect(fake.revision).toBe(revision);
    expect((entry(fake, "pip").model as Json).primary).toBe(MODEL);
    client.stop();
  });
});

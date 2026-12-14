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
} from "../src/found-accounts.ts";
import { createBridgeSession, parseBridgeCommand } from "../src/bridge.ts";
import type { ClawtrateClient } from "../src/client.ts";
import { INTERACTIVE_SCOPES } from "../src/scopes.ts";
import { CONNECTION_CHANGED_AFTER_SEND, gatewayStamp } from "../src/types.ts";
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
      modelChange: { before: "acme/dev-1@acme:home", after: MODEL },
    });
    expect(entry(fake, "pip").models).toEqual({ [MODEL]: { agentRuntime: { id: "claude-cli" } } });
    const main = await press(client, "main");
    expect(main.modelChange).toEqual({ before: null, after: MODEL });
    client.stop();
  });

  it("F-679: no switch can be undone, so a model saved between the read and activation is never written back", async () => {
    const fake = claudeCodeGateway();
    const { client } = await found(fake);
    // Another admin saves model B after Clawtrate read model A; activation then replaces B.
    const activation = fake.gateway.handlers[SETUP_ACTIVATE]!;
    fake.gateway.handlers[SETUP_ACTIVATE] = (params) => {
      (entry(fake, "pip").model as Json).primary = "globex/dev-1";
      fake.revision += 1;
      return activation(params);
    };
    const result = await press(client, "pip");
    expect(result.modelChange).toEqual({ before: "acme/dev-1@acme:home", after: MODEL });
    expect(() =>
      parseBridgeCommand({
        type: "undoSwitchToClaudeCode",
        botId: "pip",
        id: 1,
        stamp: gatewayStamp(client.state.connection),
      }),
    ).toThrow();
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
    ).rejects.toThrow(/connection changed/);
    expect(fake.gateway.calls(SETUP_ACTIVATE)).toEqual([]);
    client.stop();
  });

  it("F-679: a switch whose read after fails says what the gateway's yes set", async () => {
    const fake = claudeCodeGateway();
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
    expect(await press(client, "pip")).toEqual({
      switched: true,
      problem: null,
      modelChange: { before: "acme/dev-1@acme:home", after: MODEL },
    });
    client.stop();
  });

  it("F-679: a confirmed switch whose read after shows another model says it changed since", async () => {
    const fake = claudeCodeGateway();
    const { client } = await found(fake);
    const activation = fake.gateway.handlers[SETUP_ACTIVATE]!;
    fake.gateway.handlers[SETUP_ACTIVATE] = (params) => {
      const answer = activation(params);
      (entry(fake, "pip").model as Json).primary = "globex/dev-1";
      fake.revision += 1;
      return answer;
    };
    expect(await press(client, "pip")).toEqual({
      switched: true,
      problem: expect.stringMatching(/settings have changed since/),
      modelChange: { before: "acme/dev-1@acme:home", after: "globex/dev-1" },
    });
    client.stop();
  });

  it("F-679: a confirmed switch whose model is no longer run by Claude Code says the settings changed since", async () => {
    const fake = claudeCodeGateway();
    const { client } = await found(fake);
    const activation = fake.gateway.handlers[SETUP_ACTIVATE]!;
    // Another window takes Claude Code's runtime off the model after the test answers.
    fake.gateway.handlers[SETUP_ACTIVATE] = (params) => {
      const answer = activation(params);
      entry(fake, "pip").models = {};
      fake.revision += 1;
      return answer;
    };
    expect(await press(client, "pip")).toEqual({
      switched: true,
      problem: expect.stringMatching(/settings have changed since/),
      modelChange: { before: "acme/dev-1@acme:home", after: MODEL },
    });
    client.stop();
  });

  it("F-679: a confirmed switch whose last read fails says what the refresh after it read", async () => {
    const fake = claudeCodeGateway();
    const { client } = await found(fake);
    const activation = fake.gateway.handlers[SETUP_ACTIVATE]!;
    const read = fake.gateway.handlers["config.get"]!;
    const list = fake.gateway.handlers["models.list"]!;
    // Another admin picks another model after the test answers. The refresh reads it, and the
    // settings read after the refresh fails.
    fake.gateway.handlers[SETUP_ACTIVATE] = (params) => {
      const answer = activation(params);
      (entry(fake, "pip").model as Json).primary = "globex/dev-1";
      fake.revision += 1;
      fake.gateway.handlers["models.list"] = (p) => {
        fake.gateway.handlers["models.list"] = list;
        fake.gateway.handlers["config.get"] = () => {
          fake.gateway.handlers["config.get"] = read;
          throw new GatewayError({ code: "UNAVAILABLE", message: "config unavailable" });
        };
        return list(p);
      };
      return answer;
    };
    expect(await press(client, "pip")).toEqual({
      switched: true,
      problem: expect.stringMatching(/settings have changed since/),
      modelChange: { before: "acme/dev-1@acme:home", after: "globex/dev-1" },
    });
    client.stop();
  });

  it("F-679: an unanswered switch is unconfirmed, and says so where the settings show it made", async () => {
    const fake = claudeCodeGateway({ ending: "lost" });
    const { client } = await found(fake);
    expect(await unanswered(client, "pip")).toEqual({
      switched: null,
      problem: "The gateway didn't answer.",
      modelChange: { before: "acme/dev-1@acme:home", after: MODEL },
    });
    client.stop();
  }, 15_000);

  it("F-679: an unanswered switch that lands during the refresh shows as the latest settings do", async () => {
    const fake = claudeCodeGateway({ ending: "lost-unwritten" });
    const { client } = await found(fake);
    const read = fake.gateway.handlers["config.get"]!;
    // The first settings read after the press still shows the old model; activation lands after it.
    fake.gateway.handlers[SETUP_ACTIVATE] = (params) => {
      fake.gateway.handlers["config.get"] = (p) => {
        fake.gateway.handlers["config.get"] = read;
        const answer = read(p);
        activate(fake, (params as { agentId: string }).agentId);
        return answer;
      };
      return new Promise(() => {});
    };
    expect(await unanswered(client, "pip")).toEqual({
      switched: null,
      problem: "The gateway didn't answer.",
      modelChange: { before: "acme/dev-1@acme:home", after: MODEL },
    });
    // A route already set before the press is still one the page can be done with.
    expect((await unanswered(client, "pip")).modelChange).toEqual({ before: MODEL, after: MODEL });
    client.stop();
  }, 15_000);

  it("F-679: through the bridge, a connection lost after the switch is sent is unconfirmed, and one lost before sends nothing", async () => {
    const fake = claudeCodeGateway({ ending: "lost-unwritten" });
    const { client } = await found(fake);
    const viewer = createBridgeSession(client);
    const command = () =>
      ({
        type: "switchToClaudeCode",
        botId: "pip",
        stamp: gatewayStamp(client.state.connection),
        connectedAt: client.state.connection.connectedAt,
      }) as const;
    const activation = fake.gateway.handlers[SETUP_ACTIVATE]!;
    fake.gateway.handlers[SETUP_ACTIVATE] = (params) => {
      fake.gateway.dropAll();
      return activation(params);
    };
    await expect(viewer.apply(command())).resolves.toEqual({
      switched: null,
      problem: CONNECTION_CHANGED_AFTER_SEND,
      modelChange: null,
    });
    expect(fake.gateway.calls(SETUP_ACTIVATE)).toHaveLength(1);
    // Back on a new connection, its find shows the offer again; this time the connection goes
    // just after the settings read, before activation is sent.
    await until(() => client.state.connection.status === "connected");
    await client.findAccounts();
    const socket = fake.gateway.sockets.at(-1)!;
    const push = socket.push.bind(socket);
    socket.push = (frame) => {
      push(frame);
      if ((frame as Frame).type !== "res") return;
      socket.push = push;
      fake.gateway.dropAll();
    };
    await expect(viewer.apply(command())).resolves.toEqual({
      switched: false,
      problem: "Nothing reached the gateway, so nothing changed.",
      modelChange: null,
    });
    expect(fake.gateway.calls(SETUP_ACTIVATE)).toHaveLength(1);
    viewer.dispose();
    client.stop();
  });

  it("F-679: an unanswered switch the settings don't show made says no model change", async () => {
    const fake = claudeCodeGateway({ ending: "lost-unwritten" });
    const { client } = await found(fake);
    expect(await unanswered(client, "pip")).toEqual({
      switched: null,
      problem: "The gateway didn't answer.",
      modelChange: null,
    });
    client.stop();
  }, 15_000);

  it("F-679: a connection lost just after the gateway confirms still says what changed", async () => {
    const fake = claudeCodeGateway();
    const { client } = await found(fake);
    const socket = fake.gateway.sockets.at(-1)!;
    const push = socket.push.bind(socket);
    // The gateway's yes arrives, and the connection goes before the client reads the config again.
    socket.push = (frame) => {
      push(frame);
      const activation = fake.gateway.requests.find((each) => each.method === SETUP_ACTIVATE);
      if ((frame as Frame).type === "res" && (frame as Frame).id === activation?.id)
        fake.gateway.dropAll();
    };
    expect(await press(client, "pip")).toEqual({
      switched: true,
      problem: null,
      modelChange: { before: "acme/dev-1@acme:home", after: MODEL },
    });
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
    expect(await press(client, "pip")).toEqual({
      switched: false,
      problem: expect.stringMatching(/busy with another setup/),
      modelChange: null,
    });
    client.stop();
  });
});

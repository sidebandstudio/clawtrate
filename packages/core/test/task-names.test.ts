// A task's name (#750, #1673): every task gets one. The gateway's frames here are each version's as
// a development gateway sent them (`sessions.title.prepare`'s answer, `sessions.patch {autoLabel}`'s
// `sessions.changed`), and OpenClaw 2026.12.1's own `agents.list`, `models.authStatus` and
// `config.get` answers for a bot on Codex with a ChatGPT sign-in, with made-up keys and names.

import { describe, expect, it } from "vitest";
import type { CatalogModel } from "../src/accounts.ts";
import { parseBridgeCommand } from "../src/bridge.ts";
import { MAX_NAMED_TASKS, MAX_TEXTLESS_SENDS } from "../src/client.ts";
import { ADMIN_SCOPES, INTERACTIVE_SCOPES } from "../src/scopes.ts";
import { groupTasks, mapSessionRow } from "../src/mapping.ts";
import { readMessageSearch } from "../src/search.ts";
import { mapArchivedRow } from "../src/task-actions.ts";
import {
  conversationSource,
  MAX_NAMING_SOURCE_CHARS,
  MAX_TASK_NAME_CHARS,
  nameTask,
  namingCalls,
  namingSource,
  needsRepair,
  PLAIN_NAME_CHARS,
  PLAIN_NAME_WORDS,
  plainTaskName,
  regenerateTaskName,
  REGENERATE_FAILED,
  repairNaming,
  REPAIR_PATCH,
  REPAIR_PATH,
  sameProviderModel,
  TITLE_ATTEMPTS,
} from "../src/task-names.ts";
import { grantingGateway, openTask, URL_A } from "./client-harness.ts";
import {
  deferred,
  GatewayError,
  memoryStorage,
  sleep,
  tokenKey,
  until,
  type FakeGateway,
} from "./fake-gateway.ts";

const KEY = "agent:main:dashboard:3f2a9c1e-6b7d-4e8f-a0b1-c2d3e4f5a6b7";
const MESSAGE = "Help me plan a four-day trip to Lisbon in May with a small budget";
/** `plainTaskName(MESSAGE)`. */
const PLAIN = "Help me plan a four-day trip";

/** `sessions.list` rows of a task the app named: OpenClaw 2026.10.6, then 2026.11.10. */
const NAMED_1006 = {
  key: KEY,
  sessionId: "9d8c7b6a-5f4e-4d3c-8b2a-1f0e9d8c7b6a",
  label: null,
  autoLabel: "Lisbon trip on a budget",
  displayName: "Four-day Lisbon trip",
  derivedTitle: null,
  updatedAt: 1_700_000_000_000,
};
const NAMED_1110 = { ...NAMED_1006, titlePending: false, derivedTitle: "Four-day Lisbon trip" };

const model = (provider: string, id: string, available = true): CatalogModel => ({
  provider,
  id,
  name: null,
  available,
  levels: ["off", "low"],
  defaultLevel: "low",
});
const CATALOGUE = [
  model("openai", "gpt-6-luna"),
  model("openai", "gpt-6-sol"),
  model("anthropic", "claude-haiku-5-5"),
  model("anthropic", "claude-sonnet-5-5"),
  model("google", "gemini-3-pro"),
];

describe("the floor: a name made with no model, never written", () => {
  it("is the first message's opening words, a few, never a fragment", () => {
    expect(plainTaskName(MESSAGE)).toBe(PLAIN);
    expect(plainTaskName("fix the login bug. Then deploy it")).toBe("Fix the login bug");
    expect(plainTaskName("Summarise this for me and")).toBe("Summarise this for me");
    expect(plainTaskName("Write a short poem about the sea")).toBe("Write a short poem");
    // Never past its bounds, never cut inside a word.
    for (const text of [
      MESSAGE,
      "Supercalifragilistic expialidocious ".repeat(5),
      "a ".repeat(50),
    ]) {
      const name = plainTaskName(text);
      if (name === null) continue;
      expect([...name].length).toBeLessThanOrEqual(PLAIN_NAME_CHARS);
      expect(name.split(" ").length).toBeLessThanOrEqual(PLAIN_NAME_WORDS);
      expect(text.toLowerCase()).toContain(name.toLowerCase().split(" ").at(-1)!);
    }
  });

  it("leaves out markup, code, addresses and anything that looks like a secret", () => {
    expect(plainTaskName("## **Deploy** the `api` [server](https://x.example.com)")).toBe(
      "Deploy the api server",
    );
    expect(plainTaskName("```\nrm -rf /\n```\nClean up the build folder")).toBe(
      "Clean up the build folder",
    );
    expect(plainTaskName("![shot](a.png) What is wrong here?")).toBe("What is wrong here?");
    expect(
      plainTaskName(`Use ${["sk", "proj", "abcdefghijklmnop1234"].join("-")} for billing`),
    ).toBe("Use for billing");
    expect(plainTaskName("Check https://example.com/a?b=c now")).toBe("Check now");
    expect(
      plainTaskName(`Token ${["ghp", "abcdefghijklmnopqrstuvwxyz0123"].join("_")} rotate`),
    ).toBe("Token rotate");
    expect(plainTaskName("Hash 9f86d081884c7d659a2feaa0c55ad015 please")).toBe("Hash please");
  });

  it("names a message that is only code from the code's first line of words", () => {
    expect(plainTaskName("```\ncode only\n```")).toBe("Code only");
    // An unclosed fence: its content is read before the fence goes.
    expect(plainTaskName("```ts\nrefactor the parser\nconst a = 1")).toBe("Refactor the parser");
    expect(plainTaskName("```\nfix it\n```\nClean up the build folder")).toBe(
      "Clean up the build folder",
    );
  });

  it("is none only when no usable word is left, and the first line with words otherwise", () => {
    for (const text of ["", "   ", "```\n```", "https://example.com", "the and of"])
      expect(plainTaskName(text)).toBeNull();
    expect(plainTaskName("\n\n> quoted plan for May\nmore")).toBe("Quoted plan for May");
  });
});

describe("which model writes a name", () => {
  it("for a bot on OpenAI or Anthropic: OpenAI's small model, then Anthropic's, the bot's own among them", () => {
    // The `model` named is a model of that provider other than its small one: the gateway then
    // writes the title with the small one. None (null) is the bot's own provider.
    expect(namingCalls("anthropic/claude-sonnet-5-5", CATALOGUE)).toEqual([
      "openai/gpt-6-sol",
      null,
    ]);
    expect(namingCalls("openai/gpt-6-sol@openai:work", CATALOGUE)).toEqual([
      null,
      "anthropic/claude-sonnet-5-5",
    ]);
  });

  it("for a bot on any other provider: its own provider's alone, naming no OpenAI or Anthropic model", () => {
    // Clawtrate names neither for that task, though both are connected (a utility model set on the
    // gateway would still be used instead of any model named: the person's own setting).
    for (const bot of ["google/gemini-3-pro", "ollama/llama-4", "scripted/dev-1"])
      expect(namingCalls(bot, CATALOGUE)).toEqual([null]);
  });

  it("for a bot whose provider isn't known: as for any other provider", () => {
    for (const bot of [null, "", "no-slash", "/gpt-6-sol", "openai-codex/gpt-6-sol"])
      expect(namingCalls(bot, CATALOGUE)).toEqual([null]);
  });

  it("skips a provider the person hasn't connected, and one whose only model is the small one", () => {
    const unconnected = CATALOGUE.map((each) =>
      each.provider === "openai" ? { ...each, available: false } : each,
    );
    expect(namingCalls("anthropic/claude-sonnet-5-5", unconnected)).toEqual([null]);
    expect(namingCalls("anthropic/x", [model("openai", "gpt-5.6-luna")])).toEqual([null]);
    expect(namingCalls("openai/gpt-6-sol", [])).toEqual([null]);
  });

  it("adds another model of the bot's own provider, so its small model writes though the bot runs on it", () => {
    expect(sameProviderModel("anthropic/claude-sonnet-5-5", CATALOGUE)).toBeNull();
    expect(sameProviderModel("anthropic/claude-haiku-5-5", CATALOGUE)).toBe(
      "anthropic/claude-sonnet-5-5",
    );
    expect(sameProviderModel("openai/gpt-6-luna", CATALOGUE)).toBe("openai/gpt-6-sol");
    for (const bot of [null, "google/gemini-3-pro", "ollama/llama-4", "no-slash"])
      expect(sameProviderModel(bot, CATALOGUE)).toBeNull();
  });

  it("is given the person's own words only, cut to what the gateway takes", () => {
    expect(namingSource(`  ${MESSAGE}\n`)).toBe(MESSAGE);
    const long = "🌿".repeat(MAX_NAMING_SOURCE_CHARS);
    const cut = namingSource(long);
    expect(cut.length).toBeLessThanOrEqual(MAX_NAMING_SOURCE_CHARS);
    expect(cut).toBe("🌿".repeat(MAX_NAMING_SOURCE_CHARS / 2));
  });
});

/**
 * A gateway for `nameTask`: answers each title call in turn, records every request. `fresh` is the
 * task's row as `sessions.describe` answers it, read just before a name is kept.
 */
function namingGateway(answers: Array<unknown | Error>, row: Record<string, unknown> = {}) {
  const asked: Array<{ method: string; params: Record<string, unknown> }> = [];
  const state = {
    row: { key: KEY, ...row } as Record<string, unknown>,
    botModel: "anthropic/claude-sonnet-5-5" as string | null,
    fresh: { key: KEY, sessionId: NAMED_1006.sessionId } as Record<string, unknown> | null,
  };
  let call = 0;
  const ctx = {
    row: () => state.row,
    botModel: () => state.botModel,
    sleep: async () => {},
    request: async (method: string, params: unknown) => {
      asked.push({ method, params: params as Record<string, unknown> });
      if (method === "models.list")
        return { models: CATALOGUE.map(({ provider, id }) => ({ provider, id })) };
      if (method === "sessions.patch") return { ok: true };
      if (method === "sessions.describe") return { session: state.fresh };
      const answer = answers[call++];
      if (answer instanceof Error) throw answer;
      return answer;
    },
  };
  const titleCalls = () =>
    asked.filter((each) => each.method === "sessions.title.prepare").map((each) => each.params);
  const patches = () =>
    asked.filter((each) => each.method === "sessions.patch").map((each) => each.params);
  return { ctx, state, asked, titleCalls, patches };
}

const SESSION = NAMED_1006.sessionId;
const TASK = {
  key: KEY,
  sessionId: SESSION,
  botId: "main",
  text: MESSAGE,
};

describe("making a name", () => {
  it("keeps the first title in the task's autoLabel, with the gateway's exact request", async () => {
    const g = namingGateway([{ title: "Lisbon trip on a budget" }]);
    expect(await nameTask(g.ctx, TASK)).toBe("Lisbon trip on a budget");
    expect(g.titleCalls()).toEqual([{ agentId: "main", message: MESSAGE }]);
    expect(g.patches()).toEqual([
      { key: KEY, autoLabel: "Lisbon trip on a budget", expectedSessionId: SESSION },
    ]);
  });

  it("is bound to the session the creation gave; without one, nothing is asked or kept", async () => {
    // A patch by key alone made a deleted task again (2026.10.6); with the session the
    // gateway refuses it ("changed before patch"). The row's session isn't taken instead: by the
    // time the name is made, the row can be a task made again under the same key.
    const g = namingGateway([{ title: "Lisbon" }], { sessionId: "replacing-session" });
    expect(await nameTask(g.ctx, { ...TASK, sessionId: null })).toBeNull();
    expect(g.titleCalls()).toEqual([]);
    expect(g.patches()).toEqual([]);
  });

  it("asks the gateway's own call again, twice, past a refusal, an empty answer or a timeout", async () => {
    // 2026.11.10 refuses a model the person's policy doesn't allow; any version answers a failed or
    // empty call, or one whose account is out of allowance, with no title; a call can time out.
    for (const first of [
      new GatewayError({ code: "UNAVAILABLE", message: "rate limit exceeded" }),
      { title: null },
      { title: "  " },
      new Error("request timed out"),
    ]) {
      const g = namingGateway([first, { title: null }, { title: "Lisbon on a budget" }]);
      expect(await nameTask(g.ctx, TASK)).toBe("Lisbon on a budget");
      expect(g.titleCalls()).toEqual(
        Array.from({ length: TITLE_ATTEMPTS }, () => ({ agentId: "main", message: MESSAGE })),
      );
    }
  });

  it("doesn't ask again when the gateway's hello doesn't list the title call", async () => {
    const g = namingGateway([{ title: null }, { title: "Lisbon on a budget" }]);
    g.state.botModel = "ollama/llama-4";
    expect(await nameTask({ ...g.ctx, titleListed: false }, TASK)).toBeNull();
    expect(g.titleCalls()).toHaveLength(1);
  });

  it("then names another model of the bot's own provider, then the other provider namingCalls allows", async () => {
    // A bot on OpenAI's small model: the gateway answers its own call with nothing, as the small
    // model is the bot's own; naming Sol makes it answer with Luna; then Anthropic's, on the
    // person's own account.
    const g = namingGateway([]);
    g.state.botModel = "openai/gpt-6-luna";
    expect(await nameTask(g.ctx, TASK)).toBeNull();
    expect(g.titleCalls().map((each) => each.model ?? null)).toEqual([
      null,
      null,
      null,
      "openai/gpt-6-sol",
      "anthropic/claude-sonnet-5-5",
    ]);
    // A bot on any other provider, or an unknown one: its own provider's alone.
    for (const botModel of ["ollama/llama-4", null]) {
      const other = namingGateway([]);
      other.state.botModel = botModel;
      await nameTask(other.ctx, TASK);
      for (const call of other.titleCalls()) expect(call.model).toBeUndefined();
      expect(other.titleCalls()).toHaveLength(TITLE_ATTEMPTS);
      expect(other.asked.some((each) => each.method === "models.list")).toBe(false);
    }
  });

  it("names no other provider once the bot has moved to one outside the list", async () => {
    // To Ollama during the bot's own calls: OpenAI is not asked next.
    const g = namingGateway([]);
    const ctx = {
      ...g.ctx,
      request: async (method: string, params: unknown) => {
        const answer = await g.ctx.request(method, params);
        if (method === "sessions.title.prepare") g.state.botModel = "ollama/llama-4";
        return answer;
      },
    };
    expect(await nameTask(ctx, TASK)).toBeNull();
    for (const call of g.titleCalls()) expect(call.model).toBeUndefined();
  });

  it("keeps no title from a provider the bot moved away from while the call was out", async () => {
    const g = namingGateway([{ title: "From Anthropic" }]);
    const ctx = {
      ...g.ctx,
      request: async (method: string, params: unknown) => {
        const answer = await g.ctx.request(method, params);
        if (method === "sessions.title.prepare") g.state.botModel = "ollama/llama-4";
        return answer;
      },
    };
    expect(await nameTask(ctx, TASK)).toBeNull();
    expect(g.patches()).toEqual([]);
  });

  it("writes nothing when no model writes a name: the row shows the floor", async () => {
    for (const answers of [[], [new Error("closed"), { title: null }, { title: "" }]]) {
      const g = namingGateway(answers);
      expect(await nameTask(g.ctx, TASK)).toBeNull();
      expect(g.patches()).toEqual([]);
    }
    const row = { key: KEY, sessionId: SESSION, label: null, autoLabel: null };
    expect(mapSessionRow(row, { firstMessage: plainTaskName(MESSAGE) })?.title).toBe(PLAIN);
  });

  it("never hides a real title the gateway supplied, nor a model's name or a typed one", () => {
    const floor = { firstMessage: plainTaskName(MESSAGE) };
    const row = { key: KEY, sessionId: SESSION, label: null, autoLabel: null };
    expect(mapSessionRow({ ...row, derivedTitle: "Four-day Lisbon trip" }, floor)?.title).toBe(
      "Four-day Lisbon trip",
    );
    expect(mapSessionRow({ ...row, displayName: "Four-day Lisbon trip" }, floor)?.title).toBe(
      "Four-day Lisbon trip",
    );
    expect(mapSessionRow({ ...row, autoLabel: "Lisbon on a budget" }, floor)?.title).toBe(
      "Lisbon on a budget",
    );
    expect(mapSessionRow({ ...row, label: "Our May trip" }, floor)?.title).toBe("Our May trip");
    // Another tool's task with no title of its own shows the floor too, not its key.
    const other = { ...row, key: "agent:main:node-7c1d" };
    expect(mapSessionRow(other, floor)?.title).toBe(PLAIN);
  });

  it("keeps no name another device kept meanwhile, by the row read once more", async () => {
    for (const fresh of [
      { key: KEY, sessionId: SESSION, autoLabel: "Lisbon trip" },
      { key: KEY, sessionId: SESSION, label: "Our May trip" },
      { key: KEY, sessionId: "s2" },
      null,
    ]) {
      const g = namingGateway([{ title: "Lisbon" }]);
      g.state.fresh = fresh;
      expect(await nameTask(g.ctx, TASK)).toBeNull();
      expect(g.asked.map((each) => each.method)).toContain("sessions.describe");
      expect(g.patches()).toEqual([]);
    }
  });

  it("keeps no name for a task whose session changed while the name was made", async () => {
    // A reset, or a delete and a new task under the same key, during the title call: the key's
    // new session S2 is not the task the first message was sent to (S1).
    const g = namingGateway([{ title: "Lisbon" }], { sessionId: "s1" });
    const ctx = {
      ...g.ctx,
      request: async (method: string, params: unknown) => {
        const answer = await g.ctx.request(method, params);
        if (method === "sessions.title.prepare") g.state.row = { key: KEY, sessionId: "s2" };
        return answer;
      },
    };
    expect(await nameTask(ctx, { ...TASK, sessionId: "s1" })).toBeNull();
    expect(g.titleCalls()).toHaveLength(1);
    expect(g.patches()).toEqual([]);
  });

  it("cuts a name to the gateway's title length", async () => {
    const g = namingGateway([{ title: "A".repeat(80) }]);
    expect(await nameTask(g.ctx, TASK)).toBe("A".repeat(MAX_TASK_NAME_CHARS));
  });
});

/** A bot on Codex with a ChatGPT sign-in, as OpenClaw 2026.12.1 lists it (`agents.list`). */
const CODEX_BOTS = {
  defaultId: "main",
  agents: [
    {
      id: "main",
      name: "Main",
      model: { primary: "openai/gpt-6-sol" },
      agentRuntime: { id: "codex" },
    },
  ],
};
/** Its `models.authStatus {agentId}`: an OpenAI account signed in, with no key. */
const CHATGPT_AUTH = {
  providers: [
    {
      provider: "openai",
      displayName: "OpenAI",
      status: "ok",
      profiles: [{ profileId: "openai:default", type: "oauth", status: "ok", source: "saved" }],
      profileOrder: ["openai:default"],
    },
  ],
};
/** Its `config.get`: no naming model set anywhere. */
const PLAIN_CONFIG = {
  hash: "h1",
  config: {
    agents: { defaults: { model: { primary: "openai/gpt-6-sol" } }, entries: { main: {} } },
  },
};

describe("the gateway's repair (step 2)", () => {
  it("is for a bot on Codex with an active ChatGPT sign-in and no naming model of the person's own", () => {
    expect(needsRepair(CODEX_BOTS, CHATGPT_AUTH, PLAIN_CONFIG, "main")).toBe(true);
    // Not Codex, an OpenAI key instead of an account, or another provider: nothing to repair.
    const onOpenClaw = { agents: [{ ...CODEX_BOTS.agents[0], agentRuntime: { id: "openclaw" } }] };
    expect(needsRepair(onOpenClaw, CHATGPT_AUTH, PLAIN_CONFIG, "main")).toBe(false);
    const keyed = {
      providers: [{ ...CHATGPT_AUTH.providers[0], apiKey: { source: "env" }, profiles: [] }],
    };
    expect(needsRepair(CODEX_BOTS, keyed, PLAIN_CONFIG, "main")).toBe(false);
    const claude = { agents: [{ ...CODEX_BOTS.agents[0], model: { primary: "anthropic/x" } }] };
    expect(needsRepair(claude, CHATGPT_AUTH, PLAIN_CONFIG, "main")).toBe(false);
  });

  it("is not for a sign-in that is saved but not in use", () => {
    const provider = CHATGPT_AUTH.providers[0]!;
    const profile = provider.profiles[0]!;
    for (const auth of [
      // Expired, or not usable.
      { providers: [{ ...provider, profiles: [{ ...profile, status: "expired" }] }] },
      { providers: [{ ...provider, profiles: [{ ...profile, status: "missing" }] }] },
      // Saved, but another profile is first in the provider's order.
      { providers: [{ ...provider, profileOrder: ["openai:work", "openai:default"] }] },
    ])
      expect(needsRepair(CODEX_BOTS, auth, PLAIN_CONFIG, "main")).toBe(false);
  });

  it("never writes over the person's own naming model or entry for the small model, in either place", () => {
    const set = (settings: Record<string, unknown>) => ({ hash: "h1", config: settings });
    for (const config of [
      set({ agents: { defaults: { utilityModel: "anthropic/claude-haiku-5-5" } } }),
      set({ agents: { defaults: { utilityModel: "" } } }),
      set({ agents: { entries: { MAIN: { utilityModel: { primary: "openai/gpt-6-terra" } } } } }),
      set({ agents: { defaults: { models: { "openai/gpt-6-luna": { alias: "luna" } } } } }),
      set({
        agents: {
          defaults: { models: { "openai/gpt-6-luna": { agentRuntime: { id: "codex" } } } },
        },
      }),
      set({
        agents: {
          entries: { main: { models: { "openai/gpt-6-luna": { agentRuntime: { id: "pi" } } } } },
        },
      }),
      set({ models: { providers: { openai: { models: [{ id: "gpt-6-luna", name: "Luna" }] } } } }),
    ])
      expect(needsRepair(CODEX_BOTS, CHATGPT_AUTH, config, "main")).toBe(false);
  });

  it("is not written where it would restart the gateway, or when the read can't tell", () => {
    const off = {
      hash: "h1",
      config: { ...PLAIN_CONFIG.config, gateway: { reload: { mode: "off" } } },
    };
    expect(needsRepair(CODEX_BOTS, CHATGPT_AUTH, off, "main")).toBe(false);
    expect(needsRepair(CODEX_BOTS, CHATGPT_AUTH, { hash: "h1" }, "main")).toBe(false);
  });

  /** A gateway for `repairNaming`, recording each request; `kind` is the path's `reloadKind`. */
  const repairing = (kind: unknown = "hot") => {
    const asked: Array<{ method: string; params: unknown }> = [];
    let config: Record<string, unknown> = PLAIN_CONFIG;
    const request = async (method: string, params: unknown) => {
      asked.push({ method, params });
      if (method === "agents.list") return CODEX_BOTS;
      if (method === "models.authStatus") return CHATGPT_AUTH;
      if (method === "config.get") return config;
      if (method === "config.schema.lookup") return { path: REPAIR_PATH, reloadKind: kind };
      if (method === "config.patch") {
        config = {
          hash: "h2",
          config: {
            agents: {
              ...PLAIN_CONFIG.config.agents,
              defaults: { ...PLAIN_CONFIG.config.agents.defaults, ...REPAIR_PATCH.agents.defaults },
            },
          },
        };
        return { ok: true };
      }
      throw new Error(`unexpected ${method}`);
    };
    return { asked, request };
  };

  it("is one config.patch with the hash it read, read back, and nothing else", async () => {
    const { asked, request } = repairing();
    expect(await repairNaming(request, (_id, send) => send(), "main")).toBe(true);
    expect(asked.filter((each) => each.method === "config.patch")).toEqual([
      {
        method: "config.patch",
        params: {
          raw: '{"agents":{"defaults":{"models":{"openai/gpt-6-luna":{"agentRuntime":{"id":"openclaw"}}}}}}',
          baseHash: "h1",
        },
      },
    ]);
    // Read back once after, then never again: the setting it wrote is its record on the gateway.
    asked.length = 0;
    expect(await repairNaming(request, (_id, send) => send(), "main")).toBe(false);
    expect(asked.some((each) => each.method === "config.patch")).toBe(false);
  });

  it("is not written when the gateway says the path restarts it, or can't say", async () => {
    for (const kind of ["restart", null]) {
      const { asked, request } = repairing(kind);
      expect(await repairNaming(request, (_id, send) => send(), "main")).toBe(false);
      expect(asked.some((each) => each.method === "config.patch")).toBe(false);
    }
  });

  it("asks once more after a repair, and writes nothing when that gives no name either", async () => {
    let repairs = 0;
    const g = namingGateway([]);
    g.state.botModel = "openai/gpt-6-sol";
    const ctx = { ...g.ctx, repair: async () => (repairs += 1) === 1 };
    expect(await nameTask(ctx, TASK)).toBeNull();
    expect(repairs).toBe(1);
    // The gateway's own call three times (Sol is the bot's own, so no other OpenAI model), then
    // Anthropic's, then once more after the repair.
    expect(g.titleCalls().map((each) => each.model ?? null)).toEqual([
      ...Array.from({ length: TITLE_ATTEMPTS }, () => null),
      "anthropic/claude-sonnet-5-5",
      null,
    ]);
    expect(g.patches()).toEqual([]);
  });

  it("names the task with the title the repaired gateway writes", async () => {
    const g = namingGateway([
      { title: null },
      { title: null },
      { title: null },
      { title: null },
      { title: "Lisbon" },
    ]);
    g.state.botModel = "openai/gpt-6-sol";
    const ctx = { ...g.ctx, repair: async () => true };
    expect(await nameTask(ctx, TASK)).toBe("Lisbon");
  });
});

/** A task's history as both versions answer `chat.history`. */
const HISTORY = {
  sessionKey: KEY,
  messages: [
    { role: "user", content: MESSAGE, timestamp: 1 },
    {
      role: "assistant",
      content: [{ type: "text", text: "Here is a plan for Lisbon." }],
      timestamp: 2,
    },
    { role: "user", content: "Add a day trip to Sintra", timestamp: 3 },
  ],
  hasMore: false,
};

describe("Regenerate name", () => {
  /** A gateway for a Regenerate: the history above, then each title call in turn. */
  const regenerating = (answers: Array<unknown | Error>, row: Record<string, unknown> = {}) => {
    const g = namingGateway(answers, { sessionId: SESSION, autoLabel: "Lisbon", ...row });
    const request = g.ctx.request;
    g.ctx.request = async (method: string, params: unknown) => {
      if (method === "chat.history") {
        g.asked.push({ method, params: params as Record<string, unknown> });
        return HISTORY;
      }
      return request(method, params);
    };
    return g;
  };
  const press = (g: ReturnType<typeof regenerating>, current: string | null = "Lisbon") =>
    regenerateTaskName(g.ctx, { key: KEY, botId: "main", sessionId: SESSION, current });

  it("reads the conversation so far, and keeps the new name with the task's session", async () => {
    const g = regenerating([{ title: "Lisbon and Sintra" }]);
    expect(await press(g)).toEqual({ status: "renamed", name: "Lisbon and Sintra" });
    expect(g.titleCalls()).toEqual([{ agentId: "main", message: conversationSource(HISTORY) }]);
    expect(conversationSource(HISTORY)).toBe(
      `USER: ${MESSAGE}\n\nASSISTANT: Here is a plan for Lisbon.\n\nUSER: Add a day trip to Sintra`,
    );
    expect(g.patches()).toEqual([
      { key: KEY, autoLabel: "Lisbon and Sintra", expectedSessionId: SESSION },
    ]);
  });

  it("says when the name already fits, and writes nothing", async () => {
    const g = regenerating([{ title: "lisbon " }]);
    expect(await press(g)).toEqual({ status: "unchanged", name: "Lisbon" });
    expect(g.patches()).toEqual([]);
  });

  it("keeps a name typed while the model worked, and writes nothing", async () => {
    // On any device, during the title call: the person's name wins over the press.
    for (const before of [undefined, "Our May trip"]) {
      const g = regenerating([{ title: "Lisbon and Sintra" }], { label: before });
      const request = g.ctx.request;
      g.ctx.request = async (method: string, params: unknown) => {
        const answer = await request(method, params);
        if (method === "sessions.title.prepare") g.state.row = { ...g.state.row, label: "Typed" };
        return answer;
      };
      expect(await press(g)).toEqual({ status: "failed", reason: REGENERATE_FAILED.renamed });
      expect(g.patches()).toEqual([]);
      expect(g.state.row.label).toBe("Typed");
    }
  });

  it("is refused, nothing read, when the task held now is on another session", async () => {
    const g = regenerating([{ title: "Lisbon and Sintra" }], { sessionId: "s-after-reset" });
    expect(await press(g)).toEqual({ status: "failed", reason: REGENERATE_FAILED.reset });
    expect(g.asked).toEqual([]);
  });

  it("says one fixed line when the write is refused, never the gateway's words", async () => {
    // Shaped like an API key, made here so no key-shaped text sits in the source.
    const token = ["sk", "proj", "abcdefghijklmnopqrstuvwxyz0123456789"].join("-");
    const g = regenerating([{ title: "Lisbon and Sintra" }]);
    const request = g.ctx.request;
    g.ctx.request = async (method: string, params: unknown) => {
      if (method === "sessions.patch")
        throw new GatewayError({ code: "INVALID_REQUEST", message: `rejected: ${token} invalid` });
      return request(method, params);
    };
    expect(await press(g)).toEqual({ status: "failed", reason: REGENERATE_FAILED.notSaved });
    expect(REGENERATE_FAILED.notSaved).toBe("The name couldn't be saved.");
  });

  it("reports a failure once, as one short sentence, after one try per route, writing nothing", async () => {
    for (const row of [{}, { autoLabel: null }]) {
      const g = regenerating([], row);
      const outcome = await press(g, null);
      expect(outcome).toEqual({ status: "failed", reason: REGENERATE_FAILED.noModel });
      // The bot's own once, then OpenAI's once, as `namingCalls` allows for a bot on Anthropic.
      expect(g.titleCalls().map((each) => each.model ?? null)).toEqual([null, "openai/gpt-6-sol"]);
      expect(g.patches()).toEqual([]);
    }
    const empty = namingGateway([]);
    empty.ctx.request = async () => ({ messages: [], hasMore: false });
    expect(
      await regenerateTaskName(empty.ctx, {
        key: KEY,
        botId: "main",
        sessionId: SESSION,
        current: null,
      }),
    ).toEqual({ status: "failed", reason: REGENERATE_FAILED.empty });
  });

  it("replaces a name the person typed only because the person pressed it", async () => {
    const g = regenerating([{ title: "Lisbon and Sintra" }], { label: "Our May trip" });
    expect(await press(g, "Our May trip")).toEqual({
      status: "renamed",
      name: "Lisbon and Sintra",
    });
    expect(g.patches()).toEqual([
      { key: KEY, autoLabel: "Lisbon and Sintra", label: null, expectedSessionId: SESSION },
    ]);
  });

  it("writes no autoLabel or label outside a task Clawtrate made, from any route", async () => {
    // There `autoLabel` is the gateway's own field (a device's name), never a task's name.
    for (const other of [
      "agent:main:main",
      "agent:main:node-7c1d",
      "agent:main:telegram:direct:42",
    ]) {
      const named = namingGateway([{ title: "Lisbon" }]);
      expect(await nameTask(named.ctx, { ...TASK, key: other })).toBeNull();
      expect(named.asked).toEqual([]);
    }
  });

  it("names another model only as namingCalls allows", async () => {
    const g = regenerating([{ title: null }, { title: "Lisbon and Sintra" }]);
    g.state.botModel = "anthropic/claude-haiku-5-5";
    expect(await press(g)).toEqual({ status: "renamed", name: "Lisbon and Sintra" });
    expect(g.titleCalls().map((each) => each.model ?? null)).toEqual([
      null,
      "anthropic/claude-sonnet-5-5",
    ]);
  });
});

describe("a name someone chose", () => {
  it("is never replaced: a task with a label is not named at all", async () => {
    const g = namingGateway([{ title: "Lisbon" }], { label: "Our May trip" });
    expect(await nameTask(g.ctx, TASK)).toBeNull();
    expect(g.asked).toEqual([]);
  });

  it("given while the name is made, wins: nothing is kept", async () => {
    const g = namingGateway([]);
    g.ctx.request = (async (method: string, params: unknown) => {
      g.asked.push({ method, params: params as Record<string, unknown> });
      if (method === "models.list") return { models: [] };
      if (method === "sessions.title.prepare") {
        // The person renames the task while its name is made.
        g.state.row = { ...g.state.row, label: "Our May trip" };
        return { title: "Lisbon" };
      }
      return { ok: true };
    }) as typeof g.ctx.request;
    expect(await nameTask(g.ctx, TASK)).toBeNull();
    expect(g.patches()).toEqual([]);
  });

  it("comes first in every title; the generated name before the gateway's own (both versions)", () => {
    for (const row of [NAMED_1006, NAMED_1110]) {
      expect(mapSessionRow(row)?.title).toBe("Lisbon trip on a budget");
      expect(mapSessionRow({ ...row, label: "Our May trip" })?.title).toBe("Our May trip");
      expect(mapSessionRow({ ...row, autoLabel: null })?.title).toBe("Four-day Lisbon trip");
      expect(mapArchivedRow({ ...row, archived: true }, "main")?.title).toBe(
        "Lisbon trip on a budget",
      );
    }
    // Elsewhere `autoLabel` is a device's name, below the gateway's title: not a task's name.
    const device = { key: "agent:main:node-7c1d", autoLabel: "Pixel", displayName: "Garden plan" };
    expect(mapSessionRow(device)?.title).toBe("Garden plan");
    const search = readMessageSearch({
      results: [{ sessionKey: KEY, messageId: "m1", role: "user", snippet: "Lisbon" }],
      sessions: [NAMED_1110],
    });
    expect(search.titles).toEqual({ [KEY]: "Lisbon trip on a budget" });
  });
});

/** A gateway whose hello lists the title call, as both versions' hellos do. */
function titlingGateway(): FakeGateway {
  const gateway = grantingGateway();
  const connect = gateway.connectReply;
  gateway.connectReply = (params, url) => {
    const reply = connect(params, url);
    if (reply.ok)
      (reply.payload as { features: { methods: string[] } }).features.methods = [
        "sessions.title.prepare",
      ];
    return reply;
  };
  return gateway;
}

/** A gateway whose `sessions.create` makes the task and whose title calls answer from `titles`. */
function creatingGateway(titles: Array<string | null> = ["Lisbon trip on a budget"]) {
  const gateway = titlingGateway();
  let created = false;
  // The task's row as the gateway keeps it: its label from the creation, a patch's fields.
  let stored: Record<string, unknown> = {};
  gateway.handlers["sessions.create"] = (params) => {
    created = true;
    stored = { label: (params as { label?: string }).label ?? null };
    // As both versions answer it: the task's key and its session.
    return { ok: true, key: KEY, sessionId: NAMED_1006.sessionId, runId: "run-create" };
  };
  const row = () => ({ key: KEY, sessionId: NAMED_1006.sessionId, updatedAt: 1, ...stored });
  gateway.handlers["sessions.list"] = () => ({ sessions: created ? [row()] : [], hasMore: false });
  gateway.handlers["sessions.describe"] = () => ({ session: created ? row() : null });
  gateway.handlers["models.list"] = () => ({ models: [] });
  let asked = 0;
  gateway.handlers["sessions.title.prepare"] = () => ({ title: titles[asked++] ?? null });
  gateway.handlers["sessions.patch"] = (params) => {
    const { key: _key, ...fields } = params as Record<string, unknown>;
    stored = { ...stored, ...fields };
    return { ok: true, key: KEY };
  };
  return { gateway, row };
}

/** A one-pixel picture. */
const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
/** A person's row with a picture and no text, as both versions store one sent as `id`. */
const ownPicture = (id: string) => ({
  role: "user",
  content: "",
  timestamp: 1,
  __openclaw: {
    id: `row-${id}`,
    idempotencyKey: `${id}:user`,
    media: [{ kind: "image", fileName: "dot.png", contentType: "image/png" }],
  },
});
const botReply = { role: "assistant", content: [{ type: "text", text: "A dot." }], timestamp: 2 };
const titleCalls = (gateway: FakeGateway) => gateway.calls("sessions.title.prepare");
const patches = (gateway: FakeGateway) => gateway.calls("sessions.patch");

describe("the device that sends the first message", () => {
  it("names the task it creates, and nothing it does shows as a task, a message or a failure", async () => {
    const { gateway } = creatingGateway();
    const { client } = await openTask({ gateway });
    try {
      await client.createTask("main", MESSAGE);
      await until(() => patches(gateway).length === 1);
      expect(titleCalls(gateway)).toEqual([{ agentId: "main", message: MESSAGE }]);
      expect(patches(gateway)).toEqual([
        { key: KEY, autoLabel: "Lisbon trip on a budget", expectedSessionId: SESSION },
      ]);
      // The 2026.10.6 event the patch brings: the name every device shows.
      gateway.emit("sessions.changed", {
        sessionKey: KEY,
        reason: "patch",
        ...NAMED_1006,
        session: NAMED_1006,
      });
      await until(
        () =>
          client.state.tasksByBot.main?.find((task) => task.key === KEY)?.title ===
          "Lisbon trip on a budget",
      );
      // The task list holds the task alone; its outbox holds the person's message alone, not failed.
      expect(client.state.tasksByBot.main!.map((task) => task.key)).toEqual([KEY]);
      const outbox = client.state.transcripts[KEY]?.outbox ?? [];
      expect(outbox.map((each) => each.text)).toEqual([MESSAGE]);
      expect(outbox.some((each) => each.status === "failed")).toBe(false);
      expect(gateway.calls("chat.send")).toHaveLength(1);
      expect(client.state.creations.every((each) => each.status === "created")).toBe(true);
    } finally {
      client.stop();
    }
  });

  it("names a task only once the gateway accepts its first message, and once after a retry", async () => {
    // Refused by the gateway, or no answer at all: the words go to no model. A retry the gateway
    // takes names the task, once. For a task created with its message and for an empty one.
    for (const empty of [false, true]) {
      for (const failure of [
        new GatewayError({ code: "UNAVAILABLE", message: "the bot is busy" }),
        new Error("closed"),
      ]) {
        const { gateway } = creatingGateway(["Garden plan"]);
        const { client } = await openTask({ gateway });
        try {
          const accept = gateway.handlers["chat.send"]!;
          let refuse = true;
          gateway.handlers["chat.send"] = (params) => {
            if (refuse) throw failure;
            return accept(params);
          };
          let key = KEY;
          if (empty) {
            key = await client.newTask("main");
            client.openSession(key);
            await until(() => client.state.transcripts[key]?.status === "ready");
            client.sendMessage(key, MESSAGE);
          } else {
            await client.createTask("main", MESSAGE);
          }
          const failed = () =>
            client.state.transcripts[key]?.outbox.find(
              (each) => each.status === "failed" || each.status === "unconfirmed",
            );
          // Refused: failed at once; no answer: unconfirmed once history doesn't hold it.
          await until(() => failed() !== undefined);
          await sleep(50);
          expect(titleCalls(gateway)).toEqual([]);
          refuse = false;
          client.retryMessage(key, failed()!.id);
          await until(() => patches(gateway).length === 1);
          expect(titleCalls(gateway)).toEqual([{ agentId: "main", message: MESSAGE }]);
          client.sendMessage(key, "and a day in Sintra");
          await sleep(50);
          expect(titleCalls(gateway)).toHaveLength(1);
        } finally {
          client.stop();
        }
      }
    }
  });

  it("names a task from the next message when its refused first message is deleted", async () => {
    // A refused, A deleted, B sent and accepted: named from B. For a task created with A and for
    // an empty one.
    for (const empty of [false, true]) {
      const { gateway } = creatingGateway(["Garden plan"]);
      const { client } = await openTask({ gateway });
      try {
        const accept = gateway.handlers["chat.send"]!;
        let refuse = true;
        gateway.handlers["chat.send"] = (params) => {
          if (refuse) throw new GatewayError({ code: "UNAVAILABLE", message: "the bot is busy" });
          return accept(params);
        };
        let key = KEY;
        if (empty) {
          key = await client.newTask("main");
          client.openSession(key);
          await until(() => client.state.transcripts[key]?.status === "ready");
          client.sendMessage(key, "Plan the spring beds");
        } else {
          await client.createTask("main", "Plan the spring beds");
        }
        const failed = () =>
          client.state.transcripts[key]?.outbox.find((each) => each.status === "failed");
        await until(() => failed() !== undefined);
        client.deleteMessage(key, failed()!.id);
        refuse = false;
        client.sendMessage(key, MESSAGE);
        await until(() => patches(gateway).length === 1);
        expect(titleCalls(gateway)).toEqual([{ agentId: "main", message: MESSAGE }]);
      } finally {
        client.stop();
      }
    }
  });

  it("names a task from the next message when its refused first message is deleted while that one is on its way", async () => {
    // A refused, B sent, A deleted before the gateway answers B, then B accepted: named from B.
    const { gateway } = creatingGateway(["Garden plan"]);
    const { client } = await openTask({ gateway });
    try {
      const accept = gateway.handlers["chat.send"]!;
      const answer = deferred<void>();
      let sends = 0;
      gateway.handlers["chat.send"] = async (params) => {
        sends += 1;
        if (sends === 1)
          throw new GatewayError({ code: "UNAVAILABLE", message: "the bot is busy" });
        await answer.promise;
        return accept(params);
      };
      await client.createTask("main", "Plan the spring beds");
      const failed = () =>
        client.state.transcripts[KEY]?.outbox.find((each) => each.status === "failed");
      await until(() => failed() !== undefined);
      const first = failed()!.id;
      client.sendMessage(KEY, MESSAGE);
      await until(() => sends === 2);
      client.deleteMessage(KEY, first);
      answer.resolve();
      await until(() => patches(gateway).length === 1);
      expect(titleCalls(gateway)).toEqual([{ agentId: "main", message: MESSAGE }]);
    } finally {
      client.stop();
    }
  });

  it("names a task from the next message with text when a picture alone took its refused first message's place", async () => {
    // A refused, a picture B sent, A deleted before the gateway answers B, then B accepted: B
    // names nothing and is one of this client's own, so C, with text, names the task.
    const picture = { type: "image", fileName: "dot.png", mimeType: "image/png", content: PNG };
    const { gateway } = creatingGateway(["Garden plan"]);
    gateway.handlers["gateway.identity.get"] = () => ({ deviceId: "gateway" });
    const { client } = await openTask({ gateway });
    try {
      const accept = gateway.handlers["chat.send"]!;
      const answer = deferred<void>();
      let sends = 0;
      gateway.handlers["chat.send"] = async (params) => {
        sends += 1;
        if (sends === 1)
          throw new GatewayError({ code: "UNAVAILABLE", message: "the bot is busy" });
        if (sends === 2) await answer.promise;
        return accept(params);
      };
      await client.createTask("main", "Plan the spring beds");
      const failed = () =>
        client.state.transcripts[KEY]?.outbox.find((each) => each.status === "failed");
      await until(() => failed() !== undefined);
      const first = failed()!.id;
      const pictureId = client.sendMessage(KEY, "", { attachments: [picture] });
      await until(() => sends === 2);
      client.deleteMessage(KEY, first);
      gateway.handlers["chat.history"] = () => ({
        messages: [ownPicture(pictureId)],
        hasMore: false,
      });
      answer.resolve();
      const sent = () =>
        client.state.transcripts[KEY]?.outbox.find((each) => each.id === pictureId);
      await until(() => sent()?.status !== "sending");
      client.sendMessage(KEY, MESSAGE);
      await until(() => patches(gateway).length === 1);
      expect(titleCalls(gateway)).toEqual([{ agentId: "main", message: MESSAGE }]);
    } finally {
      client.stop();
    }
  });

  it("#1299: names a task when a picture alone the gateway stopped before it ran went again under a new id", async () => {
    // A refused; picture B accepted with no run, Unconfirmed; B's Resend stopped before it ran,
    // then sent again under a new id that history holds; A deleted. B's new id is still this
    // client's own, so C, with text, names the task.
    const picture = { type: "image", fileName: "dot.png", mimeType: "image/png", content: PNG };
    const { gateway } = creatingGateway(["Garden plan"]);
    gateway.handlers["gateway.identity.get"] = () => ({ deviceId: "gateway" });
    const { client } = await openTask({ gateway });
    try {
      const accept = gateway.handlers["chat.send"]!;
      let sends = 0;
      gateway.handlers["chat.send"] = async (params) => {
        sends += 1;
        if (sends === 1)
          throw new GatewayError({ code: "UNAVAILABLE", message: "the bot is busy" });
        if (sends === 2) return { status: "accepted" };
        if (sends === 3)
          throw new GatewayError({
            code: "INVALID_REQUEST",
            message: "Chat input was stopped before it ran. Use a new message ID to send again.",
            details: { reason: "chat-input-cancelled" },
          });
        return accept(params);
      };
      gateway.handlers["chat.history"] = () => ({ messages: [], hasMore: false });
      await client.createTask("main", "Plan the spring beds");
      const outbox = () => client.state.transcripts[KEY]?.outbox ?? [];
      await until(() => outbox().some((each) => each.status === "failed"));
      const first = outbox().find((each) => each.status === "failed")!.id;
      const pictureId = client.sendMessage(KEY, "", { attachments: [picture] });
      await until(() => outbox().find((each) => each.id === pictureId)?.status === "unconfirmed");
      client.retryMessage(KEY, pictureId);
      await until(() => outbox().find((each) => each.id === pictureId)?.status === "not-sent");
      client.retryMessage(KEY, pictureId);
      await until(() => sends === 4);
      const again = (gateway.calls("chat.send")[3] as { idempotencyKey: string }).idempotencyKey;
      expect(again).not.toBe(pictureId);
      gateway.handlers["chat.history"] = () => ({ messages: [ownPicture(again)], hasMore: false });
      await until(() => outbox().find((each) => each.id === again)?.status !== "sending");
      client.deleteMessage(KEY, first);
      client.sendMessage(KEY, MESSAGE);
      await until(() => patches(gateway).length === 1);
      expect(titleCalls(gateway)).toEqual([{ agentId: "main", message: MESSAGE }]);
    } finally {
      client.stop();
    }
  });

  it("names a task from the next message history holds when its refused first message is deleted", async () => {
    // A refused, B sent; history holds B, so it leaves the outbox; then A deleted. B's answer
    // comes before the delete, or after it: named from B either way.
    for (const answerFirst of [true, false]) {
      const { gateway } = creatingGateway(["Garden plan"]);
      gateway.handlers["gateway.identity.get"] = () => ({ deviceId: "gw-a" });
      const { client } = await openTask({ gateway });
      try {
        await until(() => client.state.connection.gatewayId === "gw-a");
        const accept = gateway.handlers["chat.send"]!;
        const answer = deferred<void>();
        let sends = 0;
        gateway.handlers["chat.send"] = async (params) => {
          sends += 1;
          if (sends === 1)
            throw new GatewayError({ code: "UNAVAILABLE", message: "the bot is busy" });
          if (!answerFirst) await answer.promise;
          return accept(params);
        };
        await client.createTask("main", "Plan the spring beds");
        const failed = () =>
          client.state.transcripts[KEY]?.outbox.find((each) => each.status === "failed");
        await until(() => failed() !== undefined);
        const first = failed()!.id;
        const next = client.sendMessage(KEY, MESSAGE);
        await until(() => sends === 2);
        if (answerFirst)
          await until(
            () =>
              client.state.transcripts[KEY]?.outbox.find((each) => each.id === next)?.status ===
              "sent",
          );
        gateway.handlers["chat.history"] = () => ({
          messages: [
            {
              role: "user",
              content: [{ type: "text", text: MESSAGE }],
              timestamp: 1,
              __openclaw: { id: "row-b", idempotencyKey: `${next}:user` },
            },
          ],
          hasMore: false,
        });
        client.closeSession(KEY);
        client.openSession(KEY);
        await until(
          () => client.state.transcripts[KEY]?.outbox.some((each) => each.id === next) === false,
        );
        client.deleteMessage(KEY, first);
        answer.resolve();
        await until(() => patches(gateway).length === 1);
        expect(titleCalls(gateway)).toEqual([{ agentId: "main", message: MESSAGE }]);
      } finally {
        client.stop();
      }
    }
  });

  it("doesn't send a task's next message for its name to another gateway at the same address", async () => {
    // Gateway A refuses A and accepts B; gateway B answers at the same address; A is deleted
    // while B is still in the outbox: nothing goes to gateway B.
    const { gateway } = creatingGateway(["Garden plan"]);
    let identity = "gw-a";
    gateway.handlers["gateway.identity.get"] = () => ({ deviceId: identity });
    const { client } = await openTask({ gateway });
    try {
      await until(() => client.state.connection.gatewayId === "gw-a");
      const accept = gateway.handlers["chat.send"]!;
      let sends = 0;
      gateway.handlers["chat.send"] = (params) => {
        sends += 1;
        if (sends === 1)
          throw new GatewayError({ code: "UNAVAILABLE", message: "the bot is busy" });
        return accept(params);
      };
      await client.createTask("main", "Plan the spring beds");
      const failed = () =>
        client.state.transcripts[KEY]?.outbox.find((each) => each.status === "failed");
      await until(() => failed() !== undefined);
      const first = failed()!.id;
      const next = client.sendMessage(KEY, MESSAGE);
      const sent = () => client.state.transcripts[KEY]?.outbox.find((each) => each.id === next);
      await until(() => sent()?.status === "sent");
      identity = "gw-b";
      // Gateway B's history isn't read yet, so B is still sent, not unconfirmed.
      const history = deferred<unknown>();
      gateway.handlers["chat.history"] = () => history.promise;
      const was = client.state.connection.connectedAt;
      gateway.dropAll();
      await until(
        () =>
          client.state.connection.status === "connected" &&
          client.state.connection.connectedAt !== was &&
          client.state.connection.gatewayId === "gw-b",
      );
      expect(sent()?.status).toBe("sent");
      client.deleteMessage(KEY, first);
      history.resolve({ messages: [], hasMore: false });
      await sleep(50);
      expect(titleCalls(gateway)).toEqual([]);
    } finally {
      client.stop();
    }
  });

  it("doesn't name a task made again under its key from a message the one before sent", async () => {
    // S1's first message is on its way; the key is made again as S2, whose first message, queued
    // behind it, is cancelled; then the gateway accepts S1's message.
    const { gateway } = creatingGateway(["Garden plan"]);
    const accept = gateway.handlers["chat.send"]!;
    const answer = deferred<void>();
    gateway.handlers["chat.send"] = async (params) => {
      await answer.promise;
      return accept(params);
    };
    const { client } = await openTask({ gateway });
    try {
      await client.createTask("main", "Plan the spring beds");
      await until(() => gateway.calls("chat.send").length === 1);
      const create = gateway.handlers["sessions.create"]!;
      gateway.handlers["sessions.create"] = (params) => ({
        ...(create(params) as Record<string, unknown>),
        sessionId: "session-2",
      });
      expect(await client.newTask("main")).toBe(KEY);
      const queued = client.sendMessage(KEY, MESSAGE, { mode: "queue" });
      client.cancelQueued(KEY, queued);
      answer.resolve();
      await until(
        () =>
          client.state.transcripts[KEY]?.outbox.every((each) => each.status !== "sending") === true,
      );
      await sleep(50);
      expect(titleCalls(gateway)).toEqual([]);
      expect(patches(gateway)).toEqual([]);
    } finally {
      client.stop();
    }
  });

  it("names a task from its first message when history confirms it before the gateway answers its send", async () => {
    // A on its way; history holds A, so it leaves the outbox; B sent; then A accepted: named from A.
    const { gateway } = creatingGateway(["Garden plan"]);
    const accept = gateway.handlers["chat.send"]!;
    const answer = deferred<void>();
    gateway.handlers["chat.send"] = async (params) => {
      if (gateway.calls("chat.send").length === 1) await answer.promise;
      return accept(params);
    };
    const { client } = await openTask({ gateway });
    try {
      await client.createTask("main", MESSAGE);
      await until(() => gateway.calls("chat.send").length === 1);
      const first = client.state.transcripts[KEY]!.outbox[0]!.id;
      gateway.handlers["chat.history"] = () => ({
        messages: [
          {
            role: "user",
            content: [{ type: "text", text: MESSAGE }],
            timestamp: 1,
            __openclaw: { id: "row-a", idempotencyKey: `${first}:user` },
          },
        ],
        hasMore: false,
      });
      client.closeSession(KEY);
      client.openSession(KEY);
      await until(
        () => client.state.transcripts[KEY]?.outbox.some((each) => each.id === first) === false,
      );
      client.sendMessage(KEY, "and a day in Sintra");
      answer.resolve();
      await until(() => patches(gateway).length === 1);
      expect(titleCalls(gateway)).toEqual([{ agentId: "main", message: MESSAGE }]);
    } finally {
      client.stop();
    }
  });

  it("names a task from the message after a command the gateway handled", async () => {
    const { gateway } = creatingGateway(["Lisbon"]);
    const send = gateway.handlers["chat.send"]!;
    // `/stop` is answered as a command: handled, with no run and no row in history.
    gateway.handlers["chat.send"] = (params) =>
      (params as { message: string }).message === "/stop"
        ? { ok: true, aborted: false, runIds: [] }
        : send(params);
    const { client } = await openTask({ gateway });
    try {
      const key = await client.newTask("main");
      client.openSession(key);
      await until(() => client.state.transcripts[key]?.status === "ready");
      const stop = client.sendMessage(key, "/stop");
      await until(
        () =>
          client.state.transcripts[key]?.outbox.find((each) => each.id === stop)?.status ===
          "handled",
      );
      const id = client.sendMessage(key, MESSAGE);
      gateway.handlers["chat.history"] = () => ({
        messages: [
          {
            role: "user",
            content: [{ type: "text", text: MESSAGE }],
            timestamp: 1,
            __openclaw: { id: "row-a", idempotencyKey: `${id}:user` },
          },
        ],
        hasMore: false,
      });
      await until(() => patches(gateway).length === 1);
      expect(titleCalls(gateway)).toEqual([{ agentId: "main", message: MESSAGE }]);
    } finally {
      client.stop();
    }
  });

  it("names a task when another device's message came after its first one", async () => {
    const { gateway } = creatingGateway(["Lisbon"]);
    const { client } = await openTask({ gateway });
    try {
      const key = await client.newTask("main");
      client.openSession(key);
      await until(() => client.state.transcripts[key]?.status === "ready");
      const id = client.sendMessage(key, MESSAGE);
      const own = {
        role: "user",
        content: [{ type: "text", text: MESSAGE }],
        timestamp: 1,
        __openclaw: { id: "row-a", idempotencyKey: `${id}:user` },
      };
      const fromB = {
        role: "user",
        content: "and a day in Sintra",
        timestamp: 2,
        __openclaw: { id: "row-b", idempotencyKey: "device-b:user" },
      };
      gateway.handlers["chat.history"] = () => ({ messages: [own, fromB], hasMore: false });
      await until(() => patches(gateway).length === 1);
      expect(titleCalls(gateway)).toEqual([{ agentId: "main", message: MESSAGE }]);
    } finally {
      client.stop();
    }
  });

  it("doesn't name a task it created when another device sent in it first", async () => {
    // Between `sessions.create` and this client's `chat.send`, another device's message reached
    // the new task: the gateway's history holds it before this client's.
    const { gateway } = creatingGateway();
    const fromB = {
      role: "user",
      content: "Plan the spring beds",
      timestamp: 1,
      __openclaw: { id: "row-b", idempotencyKey: "device-b:user" },
    };
    gateway.handlers["chat.history"] = () => ({ messages: [fromB], hasMore: false });
    const { client } = await openTask({ gateway });
    try {
      const reads = gateway.calls("chat.history").length;
      await client.createTask("main", MESSAGE);
      await until(() => gateway.calls("chat.history").length > reads);
      await sleep(50);
      expect(titleCalls(gateway)).toEqual([]);
      expect(patches(gateway)).toEqual([]);
    } finally {
      client.stop();
    }
  });

  it("names nothing it was given a name for, and writes nothing when every call fails", async () => {
    const named = creatingGateway();
    const first = await openTask({ gateway: named.gateway });
    try {
      await first.client.createTask("main", MESSAGE, { label: "Our May trip" });
      await sleep(50);
      expect(titleCalls(named.gateway)).toEqual([]);
      expect(patches(named.gateway)).toEqual([]);
    } finally {
      first.client.stop();
    }
    const failing = creatingGateway([]);
    failing.gateway.handlers["sessions.title.prepare"] = () => {
      throw new GatewayError({ code: "UNAVAILABLE", message: "rate limit exceeded" });
    };
    const second = await openTask({ gateway: failing.gateway });
    try {
      await second.client.createTask("main", MESSAGE);
      await until(() => titleCalls(failing.gateway).length === TITLE_ATTEMPTS);
      await sleep(50);
      expect(patches(failing.gateway)).toEqual([]);
      // The row shows the floor, made from the message this device sent.
      failing.gateway.emit("sessions.changed", {
        sessionKey: KEY,
        reason: "patch",
        ...failing.row(),
        session: failing.row(),
      });
      await until(
        () =>
          second.client.state.tasksByBot.main?.find((task) => task.key === KEY)?.title === PLAIN,
      );
      const outbox = second.client.state.transcripts[KEY]?.outbox ?? [];
      expect(outbox.map((each) => each.text)).toEqual([MESSAGE]);
      expect(outbox.some((each) => each.status === "failed")).toBe(false);
      expect(second.client.state.connection.error ?? null).toBeNull();
    } finally {
      second.client.stop();
    }
  });

  it("is the only one: another device that sees the new task makes no name", async () => {
    const { gateway, row } = creatingGateway();
    const mine = await openTask({ gateway });
    const other = await openTask({ gateway });
    try {
      await mine.client.createTask("main", MESSAGE);
      gateway.emit("sessions.changed", { sessionKey: KEY, reason: "create", session: row() });
      await until(
        () => other.client.state.tasksByBot.main?.some((task) => task.key === KEY) === true,
      );
      await until(() => patches(gateway).length === 1);
      await sleep(50);
      expect(titleCalls(gateway)).toHaveLength(1);
      expect(patches(gateway)).toHaveLength(1);
    } finally {
      mine.client.stop();
      other.client.stop();
    }
  });

  it("names an empty task from the first message sent in it, once", async () => {
    const { gateway } = creatingGateway(["Lisbon trip", "Second"]);
    const { client } = await openTask({ gateway });
    try {
      const key = await client.newTask("main");
      client.openSession(key);
      await until(() => client.state.transcripts[key]?.status === "ready");
      client.sendMessage(key, MESSAGE);
      await until(() => patches(gateway).length === 1);
      client.sendMessage(key, "and a day in Sintra");
      await sleep(50);
      expect(titleCalls(gateway)).toEqual([{ agentId: "main", message: MESSAGE }]);
      expect(patches(gateway)).toEqual([
        { key, autoLabel: "Lisbon trip", expectedSessionId: SESSION },
      ]);
    } finally {
      client.stop();
    }
  });

  it("doesn't name an empty task the person named, nor one another device made", async () => {
    const { gateway } = creatingGateway();
    const { client } = await openTask({ gateway });
    try {
      const key = await client.newTask("main", { label: "Our May trip" });
      client.openSession(key);
      await until(() => client.state.transcripts[key]?.status === "ready");
      client.sendMessage(key, MESSAGE);
      // A task this device didn't make: its first message here is not its first message.
      const other = "agent:main:dashboard:0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
      client.openSession(other);
      await until(() => client.state.transcripts[other]?.status === "ready");
      client.sendMessage(other, MESSAGE);
      await sleep(50);
      expect(titleCalls(gateway)).toEqual([]);
    } finally {
      client.stop();
    }
  });

  /**
   * An empty task this client made, a picture with no text sent in it, then a message with text:
   * with the picture still on its way (`delivered` false) or already in the task's history and row.
   */
  async function pictureThenText(delivered: boolean) {
    const picture = { type: "image", fileName: "dot.png", mimeType: "image/png", content: PNG };
    const { gateway } = creatingGateway(["Garden plan"]);
    const { client } = await openTask({ gateway });
    try {
      const key = await client.newTask("main");
      client.openSession(key);
      await until(() => client.state.transcripts[key]?.status === "ready");
      const id = client.sendMessage(key, "", { attachments: [picture] });
      if (delivered) {
        // The picture is in the task's history, as both versions store it (`<id>:user`, no
        // text), with the bot's reply, and the row's preview is that reply.
        gateway.handlers["chat.history"] = (params) =>
          (params as { sessionKey: string }).sessionKey === key
            ? { messages: [ownPicture(id), botReply], hasMore: false }
            : { messages: [], hasMore: false };
        const row = { key, sessionId: SESSION, lastMessagePreview: "A dot.", updatedAt: 3 };
        gateway.emit("sessions.changed", { sessionKey: key, ...row, session: row });
        client.closeSession(key);
        client.openSession(key);
        await until(() => (client.state.transcripts[key]?.items.length ?? 0) === 2);
      } else {
        expect(client.state.transcripts[key]?.outbox.some((each) => each.id === id)).toBe(true);
      }
      client.sendMessage(key, MESSAGE);
      await until(() => patches(gateway).length === 1);
      expect(titleCalls(gateway)).toEqual([{ agentId: "main", message: MESSAGE }]);
      expect(patches(gateway)).toEqual([
        { key, autoLabel: "Garden plan", expectedSessionId: SESSION },
      ]);
      // Tried once: a later message names nothing.
      client.sendMessage(key, "and a day in Sintra");
      await sleep(50);
      expect(titleCalls(gateway)).toHaveLength(1);
    } finally {
      client.stop();
    }
  }

  it("names a task that began with a picture from its first message with text, the picture still on its way", async () => {
    await pictureThenText(false);
  });

  it("names a task that began with a picture from its first message with text, the picture in its history", async () => {
    await pictureThenText(true);
  });

  it("gives up on a task with more than MAX_TEXTLESS_SENDS messages with no text before one with text", async () => {
    const picture = { type: "image", fileName: "dot.png", mimeType: "image/png", content: PNG };
    for (const sends of [MAX_TEXTLESS_SENDS, MAX_TEXTLESS_SENDS + 1]) {
      const { gateway } = creatingGateway(["Garden plan"]);
      const { client } = await openTask({ gateway });
      try {
        const key = await client.newTask("main");
        client.openSession(key);
        await until(() => client.state.transcripts[key]?.status === "ready");
        for (let i = 0; i < sends; i += 1) client.sendMessage(key, "", { attachments: [picture] });
        client.sendMessage(key, MESSAGE);
        await sleep(50);
        expect(titleCalls(gateway)).toHaveLength(sends === MAX_TEXTLESS_SENDS ? 1 : 0);
      } finally {
        client.stop();
      }
    }
  });

  it("doesn't name a task whose first message from another device reached its row before its history", async () => {
    // Device B sends the first message; this client sends a picture before it sees it; B's row
    // preview arrives, its history row doesn't. The gateway's history holds B's message.
    const picture = { type: "image", fileName: "dot.png", mimeType: "image/png", content: PNG };
    const { gateway } = creatingGateway(["Garden plan"]);
    const { client } = await openTask({ gateway });
    try {
      const key = await client.newTask("main");
      client.openSession(key);
      await until(() => client.state.transcripts[key]?.status === "ready");
      const id = client.sendMessage(key, "", { attachments: [picture] });
      const fromB = {
        role: "user",
        content: "Plan the spring beds",
        timestamp: 1,
        __openclaw: { id: "row-b", idempotencyKey: "device-b:user" },
      };
      gateway.handlers["chat.history"] = (params) =>
        (params as { sessionKey: string }).sessionKey === key
          ? { messages: [fromB, ownPicture(id)], hasMore: false }
          : { messages: [], hasMore: false };
      const row = {
        key,
        sessionId: SESSION,
        lastMessagePreview: "Plan the spring beds",
        updatedAt: 3,
      };
      gateway.emit("sessions.changed", { sessionKey: key, ...row, session: row });
      await until(() => client.state.tasksByBot.main?.some((task) => task.key === key) === true);
      expect(client.state.transcripts[key]?.items.some((item) => item.role === "user")).toBe(false);
      client.sendMessage(key, MESSAGE);
      await until(() => gateway.calls("chat.history").length > 1);
      await sleep(50);
      expect(titleCalls(gateway)).toEqual([]);
      expect(patches(gateway)).toEqual([]);
    } finally {
      client.stop();
    }
  });

  it("doesn't name an empty task when the gateway's history can't be read, or is cut short", async () => {
    for (const answer of [new Error("closed"), { messages: [], hasMore: true }]) {
      const { gateway } = creatingGateway(["Garden plan"]);
      const { client } = await openTask({ gateway });
      try {
        const key = await client.newTask("main");
        client.openSession(key);
        await until(() => client.state.transcripts[key]?.status === "ready");
        const reads = gateway.calls("chat.history").length;
        gateway.handlers["chat.history"] = () => {
          if (answer instanceof Error) throw answer;
          return answer;
        };
        client.sendMessage(key, MESSAGE);
        await until(() => gateway.calls("chat.history").length > reads);
        await sleep(50);
        expect(titleCalls(gateway)).toEqual([]);
      } finally {
        client.stop();
      }
    }
  });

  it("doesn't name a task whose picture before it came from another device", async () => {
    const { gateway } = creatingGateway();
    const { client } = await openTask({ gateway });
    try {
      const key = await client.newTask("main");
      gateway.handlers["chat.history"] = (params) =>
        (params as { sessionKey: string }).sessionKey === key
          ? { messages: [ownPicture("another-device")], hasMore: false }
          : { messages: [], hasMore: false };
      client.openSession(key);
      await until(() => (client.state.transcripts[key]?.items.length ?? 0) === 1);
      client.sendMessage(key, MESSAGE);
      await sleep(50);
      expect(titleCalls(gateway)).toEqual([]);
    } finally {
      client.stop();
    }
  });

  it("names an empty task with the session it was created as, when its row has gone", async () => {
    const { gateway } = creatingGateway(["Lisbon"]);
    const { client } = await openTask({ gateway });
    try {
      const key = await client.newTask("main");
      client.openSession(key);
      await until(() => client.state.transcripts[key]?.status === "ready");
      // The list no longer holds the task's row when the title comes back.
      gateway.emit("sessions.changed", { sessionKey: key, reason: "delete", deleted: true });
      await until(() => client.state.tasksByBot.main?.some((task) => task.key === key) !== true);
      client.sendMessage(key, MESSAGE);
      await until(() => patches(gateway).length === 1);
      expect(patches(gateway)).toEqual([{ key, autoLabel: "Lisbon", expectedSessionId: SESSION }]);
    } finally {
      client.stop();
    }
  });

  it("doesn't name an empty task it made whose first message came from another device", async () => {
    const { gateway } = creatingGateway();
    const { client } = await openTask({ gateway });
    try {
      const key = await client.newTask("main");
      // The other device's message, in the task's history when this one opens it.
      gateway.handlers["chat.history"] = (params) =>
        (params as { sessionKey: string }).sessionKey === key
          ? {
              messages: [
                { role: "user", content: [{ type: "text", text: MESSAGE }], timestamp: 1 },
              ],
              hasMore: false,
            }
          : { messages: [], hasMore: false };
      client.openSession(key);
      await until(() => (client.state.transcripts[key]?.items.length ?? 0) > 0);
      client.sendMessage(key, "and a day in Sintra");
      await sleep(50);
      expect(titleCalls(gateway)).toEqual([]);
    } finally {
      client.stop();
    }
  });

  it("doesn't name it either when only the task's row says it has a message", async () => {
    const { gateway } = creatingGateway();
    const { client } = await openTask({ gateway });
    try {
      const key = await client.newTask("main");
      client.openSession(key);
      await until(() => client.state.transcripts[key]?.status === "ready");
      // 2026.11.10's event for the other device's message, before this one reads the history.
      const row = { key, sessionId: SESSION, lastMessagePreview: MESSAGE, updatedAt: 2 };
      gateway.emit("sessions.changed", { sessionKey: key, reason: "send", ...row, session: row });
      await sleep(30);
      client.sendMessage(key, "and a day in Sintra");
      await sleep(50);
      expect(titleCalls(gateway)).toEqual([]);
    } finally {
      client.stop();
    }
  });

  it("keeps no empty task whose key is too long to open: it takes no place of another's", async () => {
    const { gateway } = creatingGateway(["Lisbon"]);
    let made = 0;
    gateway.handlers["sessions.create"] = () => {
      made += 1;
      const key = made === 1 ? KEY : `agent:main:dashboard:${String(made).padStart(1100, "a")}`;
      return { ok: true, key, sessionId: SESSION };
    };
    const { client } = await openTask({ gateway });
    try {
      const key = await client.newTask("main");
      for (let i = 0; i < MAX_NAMED_TASKS; i += 1) await client.newTask("main");
      client.openSession(key);
      await until(() => client.state.transcripts[key]?.status === "ready");
      client.sendMessage(key, MESSAGE);
      await until(() => titleCalls(gateway).length === 1);
    } finally {
      client.stop();
    }
  });

  it("keeps at most MAX_NAMED_TASKS empty tasks waiting for their first message", async () => {
    const { gateway } = creatingGateway();
    let made = 0;
    // As both versions answer it: each task's key and its session.
    gateway.handlers["sessions.create"] = () => ({
      key: `agent:main:dashboard:task-${(made += 1)}`,
      sessionId: `session-${made}`,
    });
    const { client } = await openTask({ gateway });
    try {
      const keys: string[] = [];
      for (let i = 0; i <= MAX_NAMED_TASKS; i += 1) keys.push(await client.newTask("main"));
      // The oldest gave way: its first message names nothing; the newest's does.
      for (const key of [keys[0]!, keys.at(-1)!]) {
        client.openSession(key);
        await until(() => client.state.transcripts[key]?.status === "ready");
        client.sendMessage(key, MESSAGE);
      }
      await until(() => titleCalls(gateway).length === 1);
      await sleep(50);
      expect(titleCalls(gateway)).toHaveLength(1);
    } finally {
      client.stop();
    }
  });
});

/** A device that holds admin, as the owner's does. */
const adminStorage = () =>
  memoryStorage({
    connection: JSON.stringify({ url: URL_A, token: null }),
    [tokenKey(URL_A)]: JSON.stringify({
      token: "device-token",
      grantedScopes: ADMIN_SCOPES,
      heldScopes: INTERACTIVE_SCOPES,
      adminHeld: true,
    }),
  });

describe("a gateway whose title call answers nothing", () => {
  /** A Codex bot's gateway (`CODEX_BOTS`) whose titles come only once the repair is in. */
  function codexGateway(helps: boolean) {
    const made = creatingGateway([]);
    const { gateway } = made;
    let config: Record<string, unknown> = PLAIN_CONFIG;
    let repaired = false;
    const state = { runtime: "codex" };
    gateway.handlers["agents.list"] = () => ({
      ...CODEX_BOTS,
      agents: [{ ...CODEX_BOTS.agents[0], agentRuntime: { id: state.runtime } }],
    });
    gateway.handlers["models.authStatus"] = () => CHATGPT_AUTH;
    gateway.handlers["config.get"] = () => config;
    gateway.handlers["config.schema.lookup"] = () => ({ path: REPAIR_PATH, reloadKind: "hot" });
    gateway.handlers["config.patch"] = () => {
      repaired = true;
      config = {
        hash: "h2",
        config: {
          agents: { ...PLAIN_CONFIG.config.agents, defaults: REPAIR_PATCH.agents.defaults },
        },
      };
      return { ok: true };
    };
    gateway.handlers["sessions.title.prepare"] = () => ({
      title: repaired && helps ? "Lisbon trip on a budget" : null,
    });
    return { ...made, state };
  }

  /** A second task of the bot, made empty and then sent `text`. */
  async function another(client: Awaited<ReturnType<typeof openTask>>["client"], text: string) {
    const key = await client.newTask("main");
    client.openSession(key);
    await until(() => client.state.transcripts[key]?.status === "ready");
    client.sendMessage(key, text);
  }

  it("is repaired once on an admin connection, and then names the task", async () => {
    const { gateway } = codexGateway(true);
    const { client } = await openTask({ gateway, storage: adminStorage() });
    try {
      await until(() => client.state.connection.canAdmin && client.state.bots.length > 0);
      await client.createTask("main", MESSAGE);
      await until(() => patches(gateway).length === 1, 6000);
      expect(gateway.calls("config.patch")).toHaveLength(1);
      expect(patches(gateway)).toEqual([
        { key: KEY, autoLabel: "Lisbon trip on a budget", expectedSessionId: SESSION },
      ]);
    } finally {
      client.stop();
    }
  });

  it("is never repaired again once written, though it didn't help, and nothing is written for a name", async () => {
    const { gateway } = codexGateway(false);
    const { client } = await openTask({ gateway, storage: adminStorage() });
    try {
      await until(() => client.state.connection.canAdmin && client.state.bots.length > 0);
      await client.createTask("main", MESSAGE);
      // Its own three, then once more after the repair.
      await until(() => titleCalls(gateway).length === TITLE_ATTEMPTS + 1, 6000);
      await another(client, "Book a table for Friday");
      await until(() => titleCalls(gateway).length === 2 * TITLE_ATTEMPTS + 1, 6000);
      await sleep(50);
      expect(gateway.calls("config.patch")).toHaveLength(1);
      expect(patches(gateway)).toEqual([]);
    } finally {
      client.stop();
    }
  });

  it("is not spent by a bot it doesn't fit: the Codex bot after it still gets it", async () => {
    const { gateway, state } = codexGateway(true);
    state.runtime = "openclaw";
    const { client } = await openTask({ gateway, storage: adminStorage() });
    try {
      await until(() => client.state.connection.canAdmin && client.state.bots.length > 0);
      const reads = gateway.calls("agents.list").length;
      await client.createTask("main", MESSAGE);
      // Its own three calls, then the repair's reads, which find a bot it doesn't fit.
      await until(() => titleCalls(gateway).length === TITLE_ATTEMPTS, 6000);
      await until(() => gateway.calls("agents.list").length > reads, 6000);
      await sleep(100);
      expect(gateway.calls("config.patch")).toEqual([]);
      state.runtime = "codex";
      await another(client, "Book a table for Friday");
      await until(() => patches(gateway).length === 1, 6000);
      expect(gateway.calls("config.patch")).toHaveLength(1);
    } finally {
      client.stop();
    }
  });

  it("is not repaired below admin: the chain ends with nothing written", async () => {
    const { gateway } = codexGateway(true);
    const { client } = await openTask({ gateway });
    try {
      await until(() => client.state.bots.length > 0);
      await client.createTask("main", MESSAGE);
      await until(() => titleCalls(gateway).length === TITLE_ATTEMPTS, 6000);
      await sleep(50);
      expect(gateway.calls("config.get")).toEqual([]);
      expect(gateway.calls("config.patch")).toEqual([]);
      expect(patches(gateway)).toEqual([]);
    } finally {
      client.stop();
    }
  });
});

describe("a listed task with no name", () => {
  const UNNAMED = {
    key: KEY,
    sessionId: SESSION,
    updatedAt: 1,
    label: null,
    autoLabel: null,
    lastMessagePreview: MESSAGE,
  };
  /** A gateway listing `rows`, whose title calls answer `title` and whose rows stay unnamed. */
  function listing(
    rows: Record<string, unknown>[],
    title: string | null = "Lisbon trip on a budget",
  ) {
    const gateway = titlingGateway();
    gateway.handlers["sessions.list"] = () => ({ sessions: rows, hasMore: false });
    gateway.handlers["sessions.subscribe"] = () => ({
      subscribed: true,
      list: { sessions: rows, hasMore: false },
    });
    gateway.handlers["sessions.describe"] = (params) => ({
      session: rows.find((row) => row.key === (params as { key: string }).key) ?? null,
    });
    gateway.handlers["chat.history"] = () => HISTORY;
    gateway.handlers["models.list"] = () => ({ models: [] });
    gateway.handlers["sessions.title.prepare"] = () => ({ title });
    gateway.handlers["sessions.patch"] = () => ({ ok: true, key: KEY });
    return gateway;
  }

  /** The history reads of one task. */
  const readsOf = (gateway: FakeGateway, key: string) =>
    gateway
      .calls("chat.history")
      .filter((each) => (each as { sessionKey: string }).sessionKey === key);
  const titleOn = (client: Awaited<ReturnType<typeof openTask>>["client"], key: string) =>
    client.state.tasksByBot.main?.find((task) => task.key === key)?.title;

  it("shows the floor on a device that listed the task while its first run went, once its message comes", async () => {
    // Listed mid-run: no preview yet, so the list read passes it by.
    const working = {
      ...UNNAMED,
      lastMessagePreview: undefined,
      status: "running",
      hasActiveRun: true,
    };
    const gateway = listing([working]);
    const { client } = await openTask({ gateway, held: ["operator.read"] });
    try {
      await until(() => titleOn(client, KEY) === "New task");
      await sleep(50);
      expect(readsOf(gateway, KEY)).toEqual([]);
      const lists = gateway.calls("sessions.list").length;
      // The run ends; the row's event now carries the person's message.
      const after = { ...UNNAMED, status: "failed", updatedAt: 2 };
      gateway.emit("sessions.changed", {
        sessionKey: KEY,
        reason: "patch",
        ...after,
        session: after,
      });
      await until(() => titleOn(client, KEY) === PLAIN);
      expect(gateway.calls("sessions.list")).toHaveLength(lists);
      expect(readsOf(gateway, KEY)).toHaveLength(1);
    } finally {
      client.stop();
    }
  });

  it("names a thirteenth task made later on a long connection", async () => {
    const twelve = Array.from({ length: 12 }, (_, i) => ({
      ...UNNAMED,
      key: `${KEY}-${i}`,
      sessionId: `s-${i}`,
      updatedAt: 10 + i,
    }));
    const rows: Record<string, unknown>[] = [...twelve];
    const gateway = listing(rows);
    const { client } = await openTask({ gateway, held: ["operator.read"] });
    try {
      await until(() => twelve.every((row) => titleOn(client, row.key) === PLAIN));
      // Another device makes one more; this connection reads the list again for it.
      const late = { ...UNNAMED, key: `${KEY}-late`, sessionId: "s-late", updatedAt: 99 };
      rows.push(late);
      gateway.emit("sessions.changed", { sessionKey: late.key, reason: "create", session: late });
      await until(() => titleOn(client, late.key) === PLAIN);
    } finally {
      client.stop();
    }
  });

  it("never reads a task's history again for a floor it already holds", async () => {
    const rows: Record<string, unknown>[] = [UNNAMED];
    const gateway = listing(rows);
    const { client } = await openTask({ gateway, held: ["operator.read"] });
    try {
      await until(() => titleOn(client, KEY) === PLAIN);
      expect(readsOf(gateway, KEY)).toHaveLength(1);
      // Its row changes, and the list is read again for another task.
      const touched = { ...UNNAMED, updatedAt: 5 };
      gateway.emit("sessions.changed", {
        sessionKey: KEY,
        reason: "patch",
        ...touched,
        session: touched,
      });
      const other = { ...UNNAMED, key: `${KEY}-other`, sessionId: "s-other", updatedAt: 6 };
      rows.push(other);
      gateway.emit("sessions.changed", { sessionKey: other.key, reason: "create", session: other });
      await until(() => titleOn(client, other.key) === PLAIN);
      await sleep(50);
      expect(readsOf(gateway, KEY)).toHaveLength(1);
    } finally {
      client.stop();
    }
  });

  it("is asked of a model from the list read, from its first message, and keeps a model's name", async () => {
    const gateway = listing([UNNAMED]);
    const { client } = await openTask({ gateway });
    try {
      await until(() => patches(gateway).length === 1);
      expect(titleCalls(gateway)).toEqual([{ agentId: "main", message: MESSAGE }]);
      expect(patches(gateway)).toEqual([
        { key: KEY, autoLabel: "Lisbon trip on a budget", expectedSessionId: SESSION },
      ]);
    } finally {
      client.stop();
    }
  });

  it("shows the floor and writes nothing when no model names it, and isn't asked again that day after a restart", async () => {
    const gateway = listing([UNNAMED], null);
    const first = await openTask({ gateway });
    try {
      await until(() => titleCalls(gateway).length === TITLE_ATTEMPTS);
      await until(
        () => first.client.state.tasksByBot.main?.find((task) => task.key === KEY)?.title === PLAIN,
      );
      expect(patches(gateway)).toEqual([]);
    } finally {
      first.client.stop();
    }
    // The same device again, with what it keeps: the task isn't asked again today.
    const again = await openTask({ gateway, storage: first.storage });
    try {
      await until(() => again.client.state.tasksByBot.main?.length === 1);
      await sleep(100);
      expect(titleCalls(gateway)).toHaveLength(TITLE_ATTEMPTS);
    } finally {
      again.client.stop();
    }
    // A day later it is, and a model's name then replaces the floor.
    gateway.handlers["sessions.title.prepare"] = () => ({ title: "Lisbon trip on a budget" });
    const stored = JSON.parse(first.storage.data.get("task-names-tried")!) as [string, number][];
    first.storage.data.set(
      "task-names-tried",
      JSON.stringify(stored.map(([id, at]) => [id, at - 25 * 60 * 60_000])),
    );
    const later = await openTask({ gateway, storage: first.storage });
    try {
      await until(() => patches(gateway).length === 1);
      expect(patches(gateway)).toEqual([
        { key: KEY, autoLabel: "Lisbon trip on a budget", expectedSessionId: SESSION },
      ]);
    } finally {
      later.client.stop();
    }
  });

  it("shows the floor on a device that only reads, and asks no model there", async () => {
    const gateway = listing([UNNAMED]);
    const { client } = await openTask({ gateway, client: { readOnly: true } });
    try {
      await until(
        () => client.state.tasksByBot.main?.find((task) => task.key === KEY)?.title === PLAIN,
      );
      await sleep(50);
      expect(titleCalls(gateway)).toEqual([]);
      expect(patches(gateway)).toEqual([]);
    } finally {
      client.stop();
    }
  });

  it("takes no task with no message, nor one with a name, nor another tool's", async () => {
    const gateway = listing([
      { ...UNNAMED, lastMessagePreview: null },
      { ...UNNAMED, key: `${KEY}0`, label: "Our May trip" },
      { ...UNNAMED, key: `${KEY}1`, autoLabel: "Lisbon" },
      { ...UNNAMED, key: "agent:main:telegram:direct:42" },
    ]);
    const { client } = await openTask({ gateway });
    try {
      await until(() => (client.state.tasksByBot.main?.length ?? 0) >= 3);
      await sleep(100);
      // The harness's own open task is read; none of these is.
      const listed = [KEY, `${KEY}0`, `${KEY}1`, "agent:main:telegram:direct:42"];
      expect(
        gateway
          .calls("chat.history")
          .filter((each) => listed.includes((each as { sessionKey: string }).sessionKey)),
      ).toEqual([]);
      expect(titleCalls(gateway)).toEqual([]);
      expect(patches(gateway)).toEqual([]);
    } finally {
      client.stop();
    }
  });

  it("runs one pass at a time, and never asks twice for one task", async () => {
    const answer = deferred<{ title: string }>();
    const gateway = listing([UNNAMED]);
    gateway.handlers["sessions.title.prepare"] = () => answer.promise;
    const { client } = await openTask({ gateway });
    try {
      await until(() => titleCalls(gateway).length === 1);
      // Another list read's pass while the first waits on its call.
      const inside = client as unknown as {
        epoch: number;
        nameUnnamed(epoch: number): Promise<void>;
      };
      await inside.nameUnnamed(inside.epoch);
      await sleep(100);
      const read = () =>
        gateway
          .calls("chat.history")
          .filter((each) => (each as { sessionKey: string }).sessionKey === KEY);
      expect(read()).toHaveLength(1);
      expect(titleCalls(gateway)).toHaveLength(1);
      answer.resolve({ title: "Lisbon trip on a budget" });
      await until(() => patches(gateway).length === 1);
      await sleep(50);
      expect(titleCalls(gateway)).toHaveLength(1);
    } finally {
      client.stop();
    }
  });
});

describe("the press", () => {
  /** A gateway listing one task Clawtrate made, renamed by the person, that sends no event. */
  function renamed() {
    const gateway = titlingGateway();
    const row = {
      key: KEY,
      sessionId: SESSION,
      updatedAt: 1,
      label: "Our May trip",
      autoLabel: "Lisbon",
      lastMessagePreview: MESSAGE,
    };
    gateway.handlers["sessions.list"] = () => ({ sessions: [row], hasMore: false });
    gateway.handlers["sessions.subscribe"] = () => ({
      subscribed: true,
      list: { sessions: [row], hasMore: false },
    });
    gateway.handlers["chat.history"] = () => HISTORY;
    gateway.handlers["models.list"] = () => ({ models: [] });
    gateway.handlers["sessions.title.prepare"] = () => ({ title: "Lisbon and Sintra" });
    gateway.handlers["sessions.patch"] = () => ({ ok: true, key: KEY });
    return { gateway, row };
  }
  const title = (client: Awaited<ReturnType<typeof openTask>>["client"]) =>
    client.state.tasksByBot.main?.find((task) => task.key === KEY)?.title;

  it("shows the new name at once, the typed one gone, before any event", async () => {
    const { gateway } = renamed();
    const { client } = await openTask({ gateway });
    try {
      await until(() => title(client) === "Our May trip");
      expect(await client.regenerateTaskName(KEY, SESSION)).toEqual({
        status: "renamed",
        name: "Lisbon and Sintra",
      });
      expect(title(client)).toBe("Lisbon and Sintra");
      expect(patches(gateway)).toEqual([
        { key: KEY, autoLabel: "Lisbon and Sintra", label: null, expectedSessionId: SESSION },
      ]);
    } finally {
      client.stop();
    }
  });

  it("refuses a press made on an older session, with nothing read or written", async () => {
    const { gateway } = renamed();
    const { client } = await openTask({ gateway });
    try {
      await until(() => title(client) === "Our May trip");
      const reads = gateway.calls("chat.history").length;
      // The menu was opened on the task before it was reset; the row held now is the new session.
      expect(await client.regenerateTaskName(KEY, "s-before-reset")).toEqual({
        status: "failed",
        reason: REGENERATE_FAILED.reset,
      });
      expect(gateway.calls("chat.history")).toHaveLength(reads);
      expect(titleCalls(gateway)).toEqual([]);
      expect(patches(gateway)).toEqual([]);
      expect(title(client)).toBe("Our May trip");
    } finally {
      client.stop();
    }
  });

  it("follows an event whose full row no longer has the typed name", async () => {
    const { gateway, row } = renamed();
    const { client } = await openTask({ gateway });
    try {
      await until(() => title(client) === "Our May trip");
      // The gateway deletes a name patched to null, so its full row leaves it out.
      const { label: _cleared, ...after } = { ...row, autoLabel: "Lisbon and Sintra" };
      gateway.emit("sessions.changed", {
        sessionKey: KEY,
        reason: "patch",
        ...after,
        session: after,
      });
      await until(() => title(client) === "Lisbon and Sintra");
    } finally {
      client.stop();
    }
  });

  it("refuses a task the client doesn't hold from the list, and one Clawtrate didn't make", async () => {
    const other = "agent:main:telegram:direct:42";
    const gateway = titlingGateway();
    const rows = [{ key: other, sessionId: "s-other", updatedAt: 1, lastMessagePreview: "hi" }];
    gateway.handlers["sessions.list"] = () => ({ sessions: rows, hasMore: false });
    gateway.handlers["sessions.subscribe"] = () => ({
      subscribed: true,
      list: { sessions: rows, hasMore: false },
    });
    const { client } = await openTask({ gateway });
    try {
      await until(() => client.state.discovery.tasksRead !== null);
      await sleep(50);
      await expect(client.regenerateTaskName(KEY, SESSION)).rejects.toThrow(
        "This task isn't listed.",
      );
      await expect(client.regenerateTaskName(other, "s-other")).rejects.toThrow(
        "Only a task Clawtrate made can be named again.",
      );
      const pressed = [KEY, other];
      expect(
        gateway
          .calls("chat.history")
          .filter((each) => pressed.includes((each as { sessionKey: string }).sessionKey)),
      ).toEqual([]);
      expect(patches(gateway)).toEqual([]);
    } finally {
      client.stop();
    }
  });
});

describe("the task list", () => {
  it("shows a named task by its name, and a task named by someone by theirs", () => {
    const grouped = groupTasks([
      NAMED_1110,
      { ...NAMED_1006, key: `${KEY}-2`, label: "Our May trip" },
      { key: "agent:main:main" },
    ]);
    expect(grouped.main!.map((task) => task.title).sort()).toEqual([
      "Lisbon trip on a budget",
      "Main",
      "Our May trip",
    ]);
  });
});

describe("the press's command", () => {
  it("carries the session it was pressed on, and is refused without one", () => {
    const stamp = { gatewayId: "gateway-test", target: 1 };
    expect(
      parseBridgeCommand({ type: "regenerateTaskName", key: KEY, sessionId: SESSION, stamp }),
    ).toEqual({ type: "regenerateTaskName", key: KEY, sessionId: SESSION, stamp });
    for (const sessionId of [undefined, "", 42, null])
      expect(() =>
        parseBridgeCommand({ type: "regenerateTaskName", key: KEY, sessionId, stamp }),
      ).toThrow("invalid session");
  });
});

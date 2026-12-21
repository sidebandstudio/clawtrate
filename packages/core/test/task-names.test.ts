// A task's name (#750, #1673): every task gets one. The gateway's frames here are each version's as
// a development gateway sent them (`sessions.title.prepare`'s answer, `sessions.patch {autoLabel}`'s
// `sessions.changed`), and OpenClaw 2026.12.1's own `agents.list`, `models.authStatus` and
// `config.get` answers for a bot on Codex with a ChatGPT sign-in, with made-up keys and names.

import { describe, expect, it } from "vitest";
import type { CatalogModel } from "../src/accounts.ts";
import { parseBridgeCommand } from "../src/bridge.ts";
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
import { GatewayError } from "./fake-gateway.ts";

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

// A bot on the person's Claude plan through Claude Code on the gateway's Mac (#1657): what is read
// of the program's answers and nothing more, the model chosen, the one write and its read-back, Undo
// that puts back only what is still as it was written, and a first reply that counts only when it
// is a real one. The engine runs against a small gateway of the test's own: `config.get` with its
// revision and applied hashes, `config.patch` as a merge patch held to its base hash, and
// `models.list`.
import { GatewayProtocolRequestError } from "@openclaw/gateway-client/browser";
import { describe, expect, it } from "vitest";
import { AccountsEngine } from "../src/accounts-engine.ts";
import { initialAccountsState, type AccountsState } from "../src/accounts.ts";
import { parseBridgeCommand } from "../src/bridge.ts";
import {
  checkedClaudeCode,
  CLAUDE_CODE_SOURCE_REFUSED,
  claudeCodeRoute,
  CLAUDE_CODE_SELECTOR,
  MAX_CLAUDE_CODE_UNDO_CHARS,
  pickClaudeModel,
  readClaudeAuthStatus,
  readClaudeVersion,
  replyCheckOf,
  restoredAsBefore,
  routedAsWritten,
  sameSetting,
  undoClaudeCodeRoute,
  type ClaudeCodeChange,
} from "../src/claude-code.ts";
import { newRun, RawTable, runsFromHistory } from "../src/runs.ts";

type Raw = Record<string, unknown>;

const clone = <T>(value: T): T =>
  value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T);

/** RFC 7386 merge patch, with `replacePaths` replacing a value whole as `config.patch` does. */
function merge(target: unknown, patch: unknown, path: string, replace: Set<string>): unknown {
  if (patch === null || typeof patch !== "object" || Array.isArray(patch) || replace.has(path))
    return clone(patch);
  const out: Raw =
    target && typeof target === "object" && !Array.isArray(target) ? { ...(target as Raw) } : {};
  for (const [key, value] of Object.entries(patch as Raw)) {
    const at = path ? `${path}.${key}` : key;
    if (value === null) delete out[key];
    else out[key] = merge(out[key], value, at, replace);
  }
  return out;
}

/** Every array in `value`, by its dotted path, with its entries. */
function arraysIn(value: unknown, path = "", found = new Map<string, unknown[]>()) {
  if (Array.isArray(value)) found.set(path, value);
  else if (value && typeof value === "object")
    for (const [key, each] of Object.entries(value as Raw))
      arraysIn(each, path ? `${path}.${key}` : key, found);
  return found;
}

/**
 * The arrays a patch would take away or take entries from, unless each is named exactly in
 * `replacePaths`: OpenClaw 2026.11.13 refuses such a patch, an empty array taken away included
 * ("config.patch would remove entries from array path(s)"), and naming a setting that holds it
 * doesn't count.
 */
function arraysLost(before: unknown, after: unknown, replace: Set<string>): string[] {
  const now = arraysIn(after);
  return [...arraysIn(before)]
    .filter(([path, entries]) => {
      if (replace.has(path)) return false;
      const kept = now.get(path);
      return (
        !kept ||
        entries.some(
          (entry) => !kept.some((each) => JSON.stringify(each) === JSON.stringify(entry)),
        )
      );
    })
    .map(([path]) => path);
}

/** A gateway of the test's own: one config with a revision, and Anthropic's models. */
function gateway(
  config: Raw,
  models: Raw[] = [{ provider: "anthropic", id: "claude-sonnet-5-5" }],
  options: { applies?: boolean; readsAfterPatch?: boolean } = {},
) {
  let current = clone(config);
  let revision = 1;
  // The revision the running gateway has applied: held back when it doesn't apply a write.
  let applied = 1;
  const patches: Raw[] = [];
  const handlers: Record<string, (params: Raw) => unknown> = {
    "config.get": () => {
      if (options.readsAfterPatch === false && patches.length > 0)
        throw new Error("the gateway's settings couldn't be read");
      return {
        config: current,
        parsed: current,
        hash: `h${revision}`,
        configRevisionHash: `r${revision}`,
        appliedConfigHash: `r${applied}`,
      };
    },
    "config.patch": (params) => {
      if (params.baseHash !== `h${revision}`) throw new Error("config changed since it was read");
      const replace = new Set((params.replacePaths as string[] | undefined) ?? []);
      const next = merge(current, JSON.parse(params.raw as string), "", replace) as Raw;
      const lost = arraysLost(current, next, replace);
      if (lost.length > 0)
        throw new GatewayProtocolRequestError({
          code: "INVALID_REQUEST",
          message: `config.patch would remove entries from array path(s): ${lost.join(", ")}.`,
        });
      patches.push(params);
      current = next;
      revision += 1;
      if (options.applies !== false) applied = revision;
      return { ok: true };
    },
    "models.list": () => ({ models }),
  };
  return {
    handlers,
    patches,
    config: () => current,
    /** Someone else changes the config meanwhile. */
    change: (next: (config: Raw) => Raw) => {
      current = next(clone(current));
      revision += 1;
      applied = revision;
    },
  };
}

function engineOn(fake: ReturnType<typeof gateway>, admin = true) {
  let state: AccountsState = initialAccountsState;
  // A clock that moves on a few seconds with each look, so a wait for an apply that never comes
  // ends after a few reads rather than the engine's 20 seconds.
  let clock = 0;
  const engine = new AccountsEngine({
    request: (method, params) =>
      Promise.resolve().then(() => fake.handlers[method]!((params ?? {}) as Raw)),
    readAgain: (read) => read(),
    supersededAgain: (read) => read(),
    get: () => state,
    update: (change) => {
      state = change(state);
    },
    bots: () => [{ id: "otto", name: "Otto", isDefault: false, avatarUrl: null }],
    connected: () => true,
    admin: () => admin,
    offers: () => false,
    refreshBots: () => Promise.resolve(),
    gateway: () => Promise.resolve("gateway-a"),
    gatewayNow: () => "gateway-a",
    readStamp: () => ({ gatewayId: "gateway-a", target: 1, connectedAt: 1 }),
    target: () => 0,
    createMainTask: () => Promise.resolve(),
    now: () => (clock += 5_000),
    randomId: () => "id",
    log: () => {},
  });
  return engine;
}

const OTTO_ON_KEY = {
  agents: {
    entries: {
      otto: { name: "Otto", model: { primary: "openai/gpt-5.5@openai:work", fallbacks: [] } },
    },
  },
};

describe("what is read of Claude Code's answers", () => {
  it("F-644: signed in through claude.ai is the plan, with its short name and nothing else", () => {
    const answer = JSON.stringify({
      loggedIn: true,
      authMethod: "claude.ai",
      subscriptionType: "max",
      email: "someone@example.com",
      orgName: "Example",
    });
    expect(readClaudeAuthStatus(answer)).toEqual({ status: "plan", plan: "max" });
    // An address, an organisation or anything else is never kept.
    expect(JSON.stringify(readClaudeAuthStatus(answer))).not.toMatch(/example/);
    expect(
      readClaudeAuthStatus(JSON.stringify({ loggedIn: true, authMethod: "claude.ai" })),
    ).toEqual({
      status: "plan",
      plan: null,
    });
    // A plan name that isn't a short word is dropped.
    expect(
      readClaudeAuthStatus(
        JSON.stringify({
          loggedIn: true,
          authMethod: "claude.ai",
          subscriptionType: "x".repeat(40),
        }),
      ).plan,
    ).toBeNull();
  });

  it("F-644: signed in with an API key, or any other way, isn't the plan; signed out and anything unreadable say so", () => {
    for (const method of ["api_key", "console", "bedrock", undefined])
      expect(
        readClaudeAuthStatus(JSON.stringify({ loggedIn: true, authMethod: method })).status,
      ).toBe("other");
    expect(readClaudeAuthStatus(JSON.stringify({ loggedIn: false }))).toEqual({
      status: "signed-out",
      plan: null,
    });
    for (const answer of ["", "not json", "[]", JSON.stringify({ loggedIn: "yes" })])
      expect(readClaudeAuthStatus(answer).status).toBe("unknown");
  });

  it("F-644: the version is its first x.y.z; a check from the host keeps only its kind, version and plan", () => {
    expect(readClaudeVersion("2.1.120 (Claude Code)\n")).toBe("2.1.120");
    expect(readClaudeVersion("no version here")).toBeNull();
    expect(
      checkedClaudeCode({ status: "plan", version: "2.1.120", plan: "pro", token: "x" }),
    ).toEqual({ status: "plan", version: "2.1.120", plan: "pro" });
    expect(checkedClaudeCode({ status: "signed-out", plan: "pro" })).toEqual({
      status: "signed-out",
      version: null,
      plan: null,
    });
    expect(checkedClaudeCode({ status: "anything" }).status).toBe("unknown");
  });
});

describe("the model and the one write", () => {
  it("F-644: the bot's own Anthropic model when listed, else a listed Sonnet, else the first listed; none without one", () => {
    const catalog = {
      models: [
        { provider: "openai", id: "gpt-5.5" },
        { provider: "anthropic", id: "claude-opus-5-5" },
        { provider: "anthropic", id: "claude-sonnet-5-5" },
      ],
    };
    expect(pickClaudeModel(catalog, "anthropic/claude-opus-5-5")).toBe("claude-opus-5-5");
    expect(pickClaudeModel(catalog, "openai/gpt-5.5")).toBe("claude-sonnet-5-5");
    expect(
      pickClaudeModel({ models: [{ provider: "anthropic", id: "claude-haiku-5-5" }] }, null),
    ).toBe("claude-haiku-5-5");
    expect(pickClaudeModel({ models: [{ provider: "openai", id: "gpt-5.5" }] }, null)).toBeNull();
  });

  it("F-644: the bot's model with no fallbacks and its runtime claude-cli, in one write; Claude Code's own sign-in named where a saved one could be taken", () => {
    const read = { config: OTTO_ON_KEY, parsed: OTTO_ON_KEY };
    const route = claudeCodeRoute(read, "otto", "claude-sonnet-5-5");
    expect(route).toEqual({
      patch: {
        agents: {
          entries: {
            otto: {
              model: { primary: "anthropic/claude-sonnet-5-5", fallbacks: [] },
              models: { "anthropic/claude-sonnet-5-5": { agentRuntime: { id: "claude-cli" } } },
            },
          },
        },
      },
      replacePaths: ["agents.entries.otto.model.fallbacks"],
      change: {
        botId: "otto",
        ref: "anthropic/claude-sonnet-5-5",
        key: "anthropic/claude-sonnet-5-5",
        // Which of the settings the bot had, and what: it had a model and no `models` map.
        before: {
          model: { absent: false, value: OTTO_ON_KEY.agents.entries.otto.model },
          models: "absent",
          entry: "absent",
          runtime: { absent: true },
        },
      },
    });
    // A saved Anthropic sign-in on the gateway: the bot's ref names Claude Code's own.
    const saved = {
      ...OTTO_ON_KEY,
      auth: { profiles: { "anthropic:work": { provider: "anthropic" } } },
    };
    const named = claudeCodeRoute({ config: saved, parsed: saved }, "otto", "claude-sonnet-5-5");
    expect("change" in named && named.change.ref).toBe(
      `anthropic/claude-sonnet-5-5@${CLAUDE_CODE_SELECTOR}`,
    );
  });

  it("F-644: a bot the config hasn't, an id or model that isn't a plain key, or a setting too large to undo, is refused", () => {
    const read = { config: OTTO_ON_KEY, parsed: OTTO_ON_KEY };
    expect(claudeCodeRoute(read, "pip", "claude-sonnet-5-5")).toEqual({ refused: "bot" });
    expect(claudeCodeRoute(read, "otto.x", "claude-sonnet-5-5")).toEqual({ refused: "name" });
    expect(claudeCodeRoute(read, "otto", "a/b")).toEqual({ refused: "name" });
    const large = {
      agents: { entries: { otto: { model: { primary: "x".repeat(MAX_CLAUDE_CODE_UNDO_CHARS) } } } },
    };
    expect(claudeCodeRoute({ config: large, parsed: large }, "otto", "claude-sonnet-5-5")).toEqual({
      refused: "size",
    });
  });

  it("F-644: through the engine, one write held to the config read, applied and read back as written", async () => {
    const fake = gateway(OTTO_ON_KEY);
    const { change, applied } = await engineOn(fake).useClaudeCode("otto");
    expect(applied).toBe("yes");
    expect(fake.patches).toHaveLength(1);
    expect(fake.patches[0]!.baseHash).toBe("h1");
    expect(routedAsWritten({ config: fake.config() }, change)).toBe(true);
    const otto = ((fake.config().agents as Raw).entries as Raw).otto as Raw;
    // Nothing else of the bot is touched.
    expect(otto.name).toBe("Otto");
  });

  it("F-644: a write the gateway took but hasn't applied, or couldn't be read back, keeps its change for Undo and says which", async () => {
    const waiting = await engineOn(
      gateway(OTTO_ON_KEY, undefined, { applies: false }),
    ).useClaudeCode("otto");
    expect(waiting.applied).toBe("no");
    expect(waiting.change.botId).toBe("otto");
    const unread = await engineOn(
      gateway(OTTO_ON_KEY, undefined, { readsAfterPatch: false }),
    ).useClaudeCode("otto");
    expect(unread.applied).toBe("unknown");
    expect(unread.change.key).toBe("anthropic/claude-sonnet-5-5");
  });

  it("F-644: a write the gateway refused leaves nothing to undo", async () => {
    const fake = gateway(OTTO_ON_KEY);
    fake.handlers["config.patch"] = () => {
      throw new GatewayProtocolRequestError({ code: "INVALID_REQUEST", message: "refused" });
    };
    await expect(engineOn(fake).useClaudeCode("otto")).rejects.toThrow("refused");
    // A write whose answer was lost may have been taken: it keeps its change, unknown.
    const lost = gateway(OTTO_ON_KEY);
    lost.handlers["config.patch"] = () => {
      throw new Error("the connection closed");
    };
    expect((await engineOn(lost).useClaudeCode("otto")).applied).toBe("unknown");
  });

  it("F-644: without admin access nothing is sent", async () => {
    const fake = gateway(OTTO_ON_KEY);
    await expect(engineOn(fake, false).useClaudeCode("otto")).rejects.toThrow(/admin/i);
    expect(fake.patches).toHaveLength(0);
  });

  for (const [what, written] of [
    ["an included file", { $include: "./otto.json5" }],
    [
      "a variable",
      {
        name: "Otto",
        model: "${OTTO_MODEL}",
        models: { "anthropic/claude-sonnet-5-5": { agentRuntime: { id: "openclaw" } } },
      },
    ],
  ] as const)
    it(`F-644: a bot whose model is set through ${what} is refused in plain words, and nothing is written`, async () => {
      const resolved = {
        agents: {
          entries: {
            otto: {
              name: "Otto",
              model: "openai/gpt-5.5",
              models: { "anthropic/claude-sonnet-5-5": { agentRuntime: { id: "openclaw" } } },
            },
          },
        },
      };
      const fake = gateway(resolved);
      const get = fake.handlers["config.get"]!;
      // As the gateway answers: `parsed` is the file as written, `config` what it resolves to.
      fake.handlers["config.get"] = (params) => ({
        ...(get(params) as Raw),
        parsed: { agents: { entries: { otto: written } } },
      });
      await expect(engineOn(fake).useClaudeCode("otto")).rejects.toThrow(
        CLAUDE_CODE_SOURCE_REFUSED,
      );
      expect(fake.patches).toHaveLength(0);
    });

  it("F-644: a gateway that lists no Claude model gets no write", async () => {
    const fake = gateway(OTTO_ON_KEY, [{ provider: "openai", id: "gpt-5.5" }]);
    await expect(engineOn(fake).useClaudeCode("otto")).rejects.toThrow(
      "The gateway lists no Claude models for this bot.",
    );
    expect(fake.patches).toHaveLength(0);
  });
});

describe("Undo", () => {
  const otto = (fake: ReturnType<typeof gateway>) =>
    ((fake.config().agents as Raw).entries as Raw).otto as Raw;

  it("F-644: a bot with no models setting gets none back, and its model whole", async () => {
    const fake = gateway(OTTO_ON_KEY);
    const engine = engineOn(fake);
    const { change } = await engine.useClaudeCode("otto");
    expect(await engine.undoClaudeCode(change)).toEqual({ kept: [], restored: true });
    expect(otto(fake)).toEqual(OTTO_ON_KEY.agents.entries.otto);
    expect(Object.hasOwn(otto(fake), "models")).toBe(false);
  });

  it("F-644: a bot's own runtime and the rest of its model entry come back as they were", async () => {
    const before = {
      agents: {
        entries: {
          otto: {
            name: "Otto",
            model: { primary: "anthropic/claude-sonnet-5-5", fallbacks: ["openai/gpt-5.5"] },
            models: {
              "anthropic/claude-sonnet-5-5": { alias: "sonnet", agentRuntime: { id: "openclaw" } },
              "openai/gpt-5.5": { alias: "gpt" },
            },
          },
        },
      },
    };
    const fake = gateway(before);
    const engine = engineOn(fake);
    const { change } = await engine.useClaudeCode("otto");
    expect(await engine.undoClaudeCode(change)).toEqual({ kept: [], restored: true });
    expect(otto(fake)).toEqual(before.agents.entries.otto);
  });

  for (const [what, model] of [
    ["no model of its own (the gateway's default)", undefined],
    ["a model named as a string", "openai/gpt-5.5"],
    ["a model setting with no fallbacks", { primary: "openai/gpt-5.5" }],
  ] as const)
    it(`F-644: a bot with ${what} gets exactly that back, past the gateway's rule on arrays`, async () => {
      const before = {
        agents: { entries: { otto: { name: "Otto", ...(model === undefined ? {} : { model }) } } },
      };
      const fake = gateway(before);
      const engine = engineOn(fake);
      const { change, applied } = await engine.useClaudeCode("otto");
      expect(applied).toBe("yes");
      // The written model's `fallbacks: []` goes: taken away, replaced or removed from an object,
      // with its own path named, which is what the gateway takes.
      expect(await engine.undoClaudeCode(change)).toEqual({ kept: [], restored: true });
      expect(otto(fake)).toEqual(before.agents.entries.otto);
    });

  it("F-644: a model setting whose keys came in another order is still the write's, and comes back", async () => {
    const before = {
      agents: {
        entries: { otto: { model: { fallbacks: [], primary: "openai/gpt-5.5@openai:work" } } },
      },
    };
    const fake = gateway(before);
    const engine = engineOn(fake);
    const { change } = await engine.useClaudeCode("otto");
    // The gateway gives the written model's keys in another order.
    fake.change((config) => {
      const entry = ((config.agents as Raw).entries as Raw).otto as Raw;
      const model = entry.model as Raw;
      entry.model = { fallbacks: model.fallbacks, primary: model.primary };
      return config;
    });
    expect(await engine.undoClaudeCode(change)).toEqual({ kept: [], restored: true });
    expect(sameSetting(otto(fake).model, before.agents.entries.otto.model)).toBe(true);
  });

  it("F-644: a bot changed by someone else since keeps that change, and Undo says which", async () => {
    const fake = gateway(OTTO_ON_KEY);
    const engine = engineOn(fake);
    const { change } = await engine.useClaudeCode("otto");
    fake.change((config) => {
      (((config.agents as Raw).entries as Raw).otto as Raw).model = { primary: "openai/gpt-5.5" };
      return config;
    });
    expect(await engine.undoClaudeCode(change)).toEqual({ kept: ["model"], restored: false });
    expect(otto(fake).model).toEqual({ primary: "openai/gpt-5.5" });
    // The runtime, still as written, goes, with the map the write added.
    expect(Object.hasOwn(otto(fake), "models")).toBe(false);
  });

  it("F-644: settings that have come to sit in an included file since are left, and said to be changed", async () => {
    const fake = gateway(OTTO_ON_KEY);
    const engine = engineOn(fake);
    const { change } = await engine.useClaudeCode("otto");
    const get = fake.handlers["config.get"]!;
    fake.handlers["config.get"] = (params) => ({
      ...(get(params) as Raw),
      parsed: { agents: { entries: { otto: { $include: "./otto.json5" } } } },
    });
    const sent = fake.patches.length;
    expect(await engine.undoClaudeCode(change)).toEqual({
      kept: ["model", "runtime"],
      restored: false,
    });
    expect(fake.patches).toHaveLength(sent);
  });

  it("F-644: an Undo whose apply can't be read back isn't said to be restored", async () => {
    const fake = gateway(OTTO_ON_KEY);
    const { change } = await engineOn(fake).useClaudeCode("otto");
    const later = gateway(fake.config(), undefined, { applies: false });
    expect(await engineOn(later).undoClaudeCode(change)).toEqual({ kept: [], restored: false });
  });

  it("F-644: nothing is the write's any more: nothing is sent", () => {
    const change: ClaudeCodeChange = {
      botId: "otto",
      ref: "anthropic/claude-sonnet-5-5",
      key: "anthropic/claude-sonnet-5-5",
      before: {
        model: { absent: true },
        models: "absent",
        entry: "absent",
        runtime: { absent: true },
      },
    };
    expect(undoClaudeCodeRoute({ config: OTTO_ON_KEY, parsed: OTTO_ON_KEY }, change)).toEqual({
      patch: null,
      replacePaths: [],
      kept: ["model", "runtime"],
    });
    expect(restoredAsBefore({ config: OTTO_ON_KEY }, change)).toBe(false);
  });

  it("F-644: Undo is asked for by the host's id of the move, never with settings from a page", () => {
    const stamp = { gatewayId: "gateway-a", target: 1 };
    expect(parseBridgeCommand({ type: "undoClaudeCode", id: "move-1", stamp })).toEqual({
      type: "undoClaudeCode",
      id: "move-1",
      stamp,
    });
    expect(() => parseBridgeCommand({ type: "undoClaudeCode", stamp })).toThrow();
    // Settings sent along are dropped.
    expect(
      parseBridgeCommand({ type: "undoClaudeCode", id: "move-1", stamp, change: { botId: "pip" } }),
    ).not.toHaveProperty("change");
  });
});

describe("a bot made on the plan", () => {
  it("F-644: is made with a Claude model the gateway lists, as a bot with none of its own is moved", async () => {
    const fake = gateway(OTTO_ON_KEY, [
      { provider: "anthropic", id: "claude-opus-5-5" },
      { provider: "anthropic", id: "claude-sonnet-5-5" },
    ]);
    expect(await engineOn(fake).claudeModelForNewBot()).toBe("claude-sonnet-5-5");
    const none = gateway(OTTO_ON_KEY, [{ provider: "openai", id: "gpt-5.5" }]);
    await expect(engineOn(none).claudeModelForNewBot()).rejects.toThrow(
      "The gateway lists no Claude models for a bot.",
    );
  });

  it("F-644: is asked for with its name, picture and job only, and nowhere but the desktop host", () => {
    const stamp = { gatewayId: "gateway-a", target: 1 };
    const parsed = parseBridgeCommand({
      type: "createClaudeCodeBot",
      name: "Juniper",
      avatar: null,
      job: "Plans trips",
      stamp,
      // An account, a provider or a model sent along is dropped: the host chooses the model.
      account: "anthropic:work",
      provider: "openai",
      model: "gpt-5.5",
    });
    expect(parsed).toEqual({
      type: "createClaudeCodeBot",
      name: "Juniper",
      avatar: null,
      job: "Plans trips",
      stamp,
    });
  });
});

describe("the first reply", () => {
  type Shape = Parameters<typeof newRun>[1];
  /** A run as the transcript has it: its state, its own answer, and what the gateway says answered. */
  const run = (
    id: string,
    state: Shape["state"],
    said: { answered?: boolean; provider?: string | null; origin?: Shape["origin"] } = {},
  ) => ({
    ...newRun(id, { state, origin: said.origin ?? "local" }, 1),
    ...(said.answered === false ? {} : { answeredInHistory: true as const }),
    provider: said.provider === undefined ? "claude-cli" : said.provider,
  });
  const task = (
    runs: ReturnType<typeof run>[],
    change: Partial<{ status: "ready" | "loading" }> = {},
  ) => ({
    status: "ready" as const,
    runs,
    steerAliases: {} as Record<string, string>,
    queueAliases: {} as Record<string, string>,
    ...change,
  });
  const ASKED = "msg-asked";

  it("F-644: counts only the host's own run, once it completed with an answer the Claude Code runtime gave", () => {
    expect(replyCheckOf(task([run(ASKED, "completed")]), ASKED)).toBe("replied");
    // An accepted send, a run still going, or a completed run with no answer of its own is never a reply.
    expect(replyCheckOf(undefined, ASKED)).toBe("waiting");
    expect(replyCheckOf(task([run(ASKED, "completed")]), null)).toBe("waiting");
    expect(replyCheckOf(task([run(ASKED, "completed")], { status: "loading" }), ASKED)).toBe(
      "waiting",
    );
    expect(replyCheckOf(task([]), ASKED)).toBe("waiting");
    expect(replyCheckOf(task([run(ASKED, "running")]), ASKED)).toBe("waiting");
    expect(replyCheckOf(task([run(ASKED, "completed", { answered: false })]), ASKED)).toBe(
      "waiting",
    );
    // The run under another name the gateway gave it is still that run.
    expect(
      replyCheckOf(
        { ...task([run("gw-run", "completed")]), queueAliases: { [ASKED]: "gw-run" } },
        ASKED,
      ),
    ).toBe("replied");
  });

  it("F-644: an unrelated run of the task that finished first is never the reply", () => {
    const first = run("someone-else", "completed", { origin: "gateway" });
    expect(replyCheckOf(task([first, run(ASKED, "running")]), ASKED)).toBe("waiting");
    expect(replyCheckOf(task([first]), ASKED)).toBe("waiting");
  });

  it("F-644: a reply the gateway says another runtime gave (the route put back in between) isn't on the plan", () => {
    expect(replyCheckOf(task([run(ASKED, "completed", { provider: "anthropic" })]), ASKED)).toBe(
      "other",
    );
  });

  it("F-644: a reply the gateway gives no runtime for is only said to have come, not how", () => {
    // Until the gateway's history of the run is read, a live event's silence decides nothing.
    expect(replyCheckOf(task([run(ASKED, "completed", { provider: null })]), ASKED)).toBe(
      "waiting",
    );
    expect(
      replyCheckOf(
        task([{ ...run(ASKED, "completed", { provider: null }), ranInHistory: true as const }]),
        ASKED,
      ),
    ).toBe("unconfirmed");
  });

  it("F-644: a run that failed, stopped or was cancelled fails the check, whatever text it left", () => {
    for (const state of ["failed", "stopped", "cancelled"] as const)
      expect(replyCheckOf(task([run(ASKED, state)]), ASKED)).toBe("failed");
  });

  it("F-644: the gateway's word on what answered a run is kept from its reply row, and wins over a live event's", () => {
    const rows = [
      { role: "user", content: "Hi", __openclaw: { idempotencyKey: `${ASKED}:user` } },
      {
        role: "assistant",
        content: [{ type: "text", text: "Yes." }],
        provider: "claude-cli",
        model: "claude-sonnet-5-5",
        stopReason: "stop",
        __openclaw: { runId: ASKED },
      },
    ];
    const [fromHistory] = runsFromHistory(rows, null, {
      sessionKey: "agent:otto:check",
      now: 5_000,
      raw: new RawTable(),
    });
    expect(fromHistory).toMatchObject({ id: ASKED, provider: "claude-cli", state: "completed" });
  });
});

// The Clawtrate tools of Settings › Subscriptions and a bot's model, run as the tool endpoint runs
// them, on a record of their own and the engine's agents' programs over stand-ins: scripted agents
// whose looks answer what the check says. Nothing is signed in, looked at or started for real.
import { chmodSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ScriptedAgent, type AgentAdapter, type AgentModel } from "@clawtrate/agents";
import { describe, expect, it, onTestFinished } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { createAgentWork } from "../src/agents/setup.ts";
import { botEffectHandlers } from "../src/index.ts";
import { TOOLS_RULES } from "../src/tools/index.ts";
import { TOOLS } from "../src/tools/server.ts";
import {
  listSubscriptions,
  refreshModels,
  setBotModel,
  SETTINGS_TOOLS,
  SUBSCRIPTION_REFUSALS,
} from "../src/tools/subscriptions.ts";
import { ToolRefusal, type Tool, type ToolContext } from "../src/tools/tool.ts";
import { RUNS_ON_CHANGED_SINCE, RUNS_ON_NOTHING_TO_UNDO } from "../src/bots/record.ts";
import { subscriptionDeciders } from "../src/subscriptions/record.ts";
import { recordPath, testRecord } from "./helpers.ts";
import { manualClock } from "./socket.ts";

type Agent = "claude" | "codex" | "kiro";

const model = (id: string, name: string, more: Partial<AgentModel> = {}): AgentModel => ({
  id,
  name,
  isDefault: false,
  efforts: ["low", "medium", "high"],
  defaultEffort: "medium",
  fast: false,
  ...more,
});

/**
 * A record with Ada and Bo on Claude Code and a named Codex subscription, Work; the agents'
 * programs over stand-ins (Kiro's too with `kiro`); and a call of a tool as Ada in a task of hers.
 */
async function settings(
  signedIn: Partial<Record<Agent, boolean>> = { claude: true, codex: true },
  { kiro = false }: { kiro?: boolean } = {},
) {
  const cwd = tempDir("engine-home-");
  const path0 = recordPath();
  const record = testRecord(path0, { deciders: subscriptionDeciders({ engineHome: cwd }) });
  const db = new DatabaseSync(path0);
  db.exec(
    `DELETE FROM bots;
     INSERT INTO bots (id, name, picture_json, agent, permissions, created_at, status, subscription)
     VALUES ('ada', 'Ada', 'null', 'claude', 'full', 0, 'ready', 'claude'),
            ('bo', 'Bo', 'null', 'claude', 'full', 0, 'ready', 'claude')`,
  );
  db.close();
  const path = tempDir("path-");
  for (const program of ["claude", "codex", "kiro"]) {
    writeFileSync(join(path, program), "#!/bin/sh\nexit 3\n");
    chmodSync(join(path, program), 0o755);
  }
  const env = { PATH: path };
  const signed = { ...signedIn };
  const models: Record<Agent, AgentModel[]> = {
    claude: [model("opus", "Opus", { isDefault: true }), model("sonnet", "Sonnet")],
    codex: [model("gpt-a", "GPT A", { isDefault: true }), model("gpt-b", "GPT B")],
    kiro: [model("k-1", "K One", { efforts: [] })],
  };
  /** What a named subscription's look lists; its agent's models while undefined. */
  const named: { models: AgentModel[] | undefined } = { models: undefined };
  /** The agents whose looks fail, as a program that can't be looked at does. */
  const failing = new Set<Agent>();
  /** The agents whose looks say who is signed in but no models, as a model read that failed does. */
  const unlisted = new Set<Agent>();
  const adapterFor = (kind: Agent): AgentAdapter => {
    const scripted = new ScriptedAgent({ turns: [] });
    return {
      kind: "scripted",
      // Kiro's own permissions can't be held to asking first, as its adapter says.
      capabilities: () => ({ ...scripted.capabilities(), ownPermissions: kind === "kiro" }),
      openSession: (input) => scripted.openSession(input),
      look: async (input) => {
        if (failing.has(kind)) throw new Error("The stand-in couldn't be looked at.");
        const answer = { found: true as const, signedIn: signed[kind] === true };
        if (unlisted.has(kind)) return answer;
        const listed = input.home === undefined ? models[kind] : (named.models ?? models[kind]);
        return { ...answer, models: listed };
      },
    };
  };
  const clock = manualClock();
  const kinds: Agent[] = kiro ? ["claude", "codex", "kiro"] : ["claude", "codex"];
  const programs = createAgentWork({
    record,
    agents: new Map<string, AgentAdapter>(kinds.map((kind) => [kind, adapterFor(kind)])),
    env,
    cwd,
    clock,
  });
  onTestFinished(() => programs.close());
  let n = 0;
  const commit = (kind: string, payload: Record<string, unknown>, id = `test-${++n}`) =>
    record.commit({ id, kind, payload, at: 5000 });
  const home = realpathSync(tempDir("work-home-"));
  const work = String(
    commit("subscription.add", { agent: "codex", name: "Work", home }).receipt.made[0],
  );
  const taskId = String(commit("task.create", { botId: "ada" }).events[0]?.taskId);
  /** Every command the tools committed, in order. */
  const committed: { kind: string; payload: Record<string, unknown> }[] = [];
  const context = (signal = new AbortController().signal, own = true): ToolContext =>
    ({
      botId: "ada",
      taskId,
      record,
      ...(own ? { programs } : {}),
      signal,
      commit(kind: string, payload: Record<string, unknown>) {
        committed.push({ kind, payload });
        return record.commit({ id: `effect:tool:${++n}`, kind, payload, at: 6000 });
      },
    }) as unknown as ToolContext;
  /** A tool's answer as the agent reads it: its text, or its refusal as `refused`. */
  const run = async (tool: Tool, input: Record<string, unknown>, given = context()) => {
    try {
      const result = await tool.run(input as never, given);
      return typeof result === "string" ? result : result.text;
    } catch (error) {
      if (error instanceof ToolRefusal) return { refused: error.message };
      throw error;
    }
  };
  /** The lines in Ada's task, as the record keeps them. */
  const lines = () =>
    record
      .snapshot(taskId)
      .messages.flatMap((message) => (message.line == null ? [] : [message.line]));
  const bot = (id: string) => record.view((state) => state.bot(id))!;
  return {
    ...{ record, programs, signed, models, named, failing, unlisted, commit, committed },
    ...{ context, run },
    ...{ lines, bot, work, taskId },
  };
}

describe("a bot's tools for Settings › Subscriptions", () => {
  it("#4093: lists each subscription with its sign-in, its models and the bots on it", async () => {
    const s = await settings({ claude: true, codex: false });
    const text = await s.run(listSubscriptions, {});
    expect(text).toBe(
      [
        "- Codex, id codex: not signed in. Models: default (Codex picks) only; it listed no others. Bots on it: none.",
        "- Claude Code, id claude: signed in. Models: default (Claude Code picks), opus (Opus), sonnet (Sonnet). Bots on it: Ada (Claude Code picks), Bo (Claude Code picks).",
        `- Codex (Work), id ${s.work}: not checked yet. Models: default (Codex picks) only; it listed no others. Bots on it: none.`,
      ].join("\n"),
    );
    // A read: it wrote nothing.
    expect(s.committed).toEqual([]);
    expect(s.lines()).toEqual([]);
  });

  it("#4093: the tools refuse without the agents' programs, and none takes a key", async () => {
    const s = await settings();
    const none = s.context(undefined, false);
    for (const tool of SETTINGS_TOOLS) {
      expect(await s.run(tool, { subscription: "codex", model: "default" }, none)).toEqual({
        refused: SUBSCRIPTION_REFUSALS.noPrograms,
      });
    }
    expect(s.committed).toEqual([]);
    // No tool takes a key, a password or free text beyond a bot's name.
    for (const tool of SETTINGS_TOOLS) {
      expect(Object.keys(tool.input).join(" "), tool.name).not.toMatch(
        /key|password|secret|token/i,
      );
    }
  });

  it("#4093: set_bot_model makes the one bot.update a bot's settings send, with its line, and reads it back", async () => {
    const s = await settings();
    await s.run(listSubscriptions, {});
    expect(await s.run(setBotModel, { subscription: "claude", model: "sonnet" })).toBe(
      "Ada now runs on Claude Code, sonnet (Sonnet), effort medium. Claude Code is signed in.",
    );
    expect(s.committed).toEqual([
      {
        kind: "bot.update",
        payload: { botId: "ada", model: "sonnet", effort: "medium", by: "bot", taskId: s.taskId },
      },
    ]);
    expect(s.bot("ada")).toMatchObject({
      agent: "claude",
      subscription: "claude",
      model: "sonnet",
    });
    // Another bot, by its name, to another agent's named subscription: the agent and subscription
    // go in the same write.
    await s.run(refreshModels, { subscription: s.work });
    expect(await s.run(setBotModel, { bot: "Bo", subscription: s.work, model: "gpt-b" })).toBe(
      "Bo now runs on Codex (Work), gpt-b (GPT B), effort medium. Codex (Work) is signed in.",
    );
    expect(s.committed.at(-1)).toEqual({
      kind: "bot.update",
      payload: {
        botId: "bo",
        agent: "codex",
        subscription: s.work,
        model: "gpt-b",
        effort: "medium",
        by: "bot",
        taskId: s.taskId,
      },
    });
    expect(s.bot("bo")).toMatchObject({ agent: "codex", subscription: s.work, model: "gpt-b" });
    const moved = s.lines().filter((line) => line.kind === "runs-on-changed");
    expect(moved).toEqual([
      {
        kind: "runs-on-changed",
        botId: "ada",
        changeId: expect.any(String),
        bot: "Ada",
        from: {
          agent: "claude",
          subscriptionId: "claude",
          subscription: null,
          modelId: null,
          model: null,
          effort: null,
        },
        to: {
          agent: "claude",
          subscriptionId: "claude",
          subscription: null,
          modelId: "sonnet",
          model: "Sonnet",
          effort: "medium",
        },
        undone: false,
      },
      {
        kind: "runs-on-changed",
        botId: "bo",
        changeId: expect.any(String),
        bot: "Bo",
        from: {
          agent: "claude",
          subscriptionId: "claude",
          subscription: null,
          modelId: null,
          model: null,
          effort: null,
        },
        to: {
          agent: "codex",
          subscriptionId: s.work,
          subscription: "Work",
          modelId: "gpt-b",
          model: "GPT B",
          effort: "medium",
        },
        undone: false,
      },
    ]);
  });

  it("#4093: Undo of a bot's move puts back what it ran on, once, and not after another change", async () => {
    const s = await settings();
    await s.run(listSubscriptions, {});
    await s.run(setBotModel, { subscription: "codex", model: "gpt-b" });
    const [line] = s.lines();
    if (line?.kind !== "runs-on-changed") throw new Error("no line");
    expect(s.bot("ada")).toMatchObject({ agent: "codex", subscription: "codex", model: "gpt-b" });
    const undo = () =>
      s.commit("bot.runs-on.undo", { botId: "ada", changeId: line.changeId }).receipt;
    expect(undo().status).toBe("accepted");
    expect(s.bot("ada")).toMatchObject({
      agent: "claude",
      subscription: "claude",
      model: null,
      effort: null,
    });
    expect(s.lines()[0]).toMatchObject({ kind: "runs-on-changed", undone: true });
    expect(undo()).toMatchObject({ status: "refused", error: RUNS_ON_NOTHING_TO_UNDO });
    // A later move, then a change by the person: its Undo is refused, and nothing moves.
    await s.run(setBotModel, { subscription: "claude", model: "opus" });
    const later = s.lines().at(-1);
    if (later?.kind !== "runs-on-changed") throw new Error("no line");
    s.commit("bot.update", { botId: "ada", model: "sonnet", effort: "low" });
    expect(
      s.commit("bot.runs-on.undo", { botId: "ada", changeId: later.changeId }).receipt,
    ).toMatchObject({ status: "refused", error: RUNS_ON_CHANGED_SINCE });
    expect(s.bot("ada")).toMatchObject({ model: "sonnet", effort: "low" });
  });

  it("#4093: Undo is refused once only the bot's effort changed after the move", async () => {
    const s = await settings();
    await s.run(listSubscriptions, {});
    await s.run(setBotModel, { subscription: "claude", model: "sonnet" });
    const [line] = s.lines();
    if (line?.kind !== "runs-on-changed") throw new Error("no line");
    expect(line.to).toMatchObject({ modelId: "sonnet", effort: "medium" });
    // The person changes the effort alone: agent, subscription and model are still the line's.
    expect(s.commit("bot.update", { botId: "ada", effort: "high" }).receipt.status).toBe(
      "accepted",
    );
    expect(
      s.commit("bot.runs-on.undo", { botId: "ada", changeId: line.changeId }).receipt,
    ).toMatchObject({ status: "refused", error: RUNS_ON_CHANGED_SINCE });
    expect(s.bot("ada")).toMatchObject({ subscription: "claude", model: "sonnet", effort: "high" });
    expect(s.lines()[0]).toMatchObject({ undone: false });
  });

  it("#4093: Undo never reaches a bot made again under the id of the one it moved", async () => {
    const s = await settings();
    const worker = s.record.startWorker({
      handlers: botEffectHandlers(s.record, tempDir("settings-bots-")),
    });
    const made = async (kind: string, payload: Record<string, unknown>) => {
      expect(s.commit(kind, payload).receipt.error, kind).toBeNull();
      await worker.drain();
    };
    await made("bot.create", { name: "Pip", job: "Keeps the notes.", agent: "codex" });
    await s.run(listSubscriptions, {});
    // Ada moves Pip; the line is in Ada's task.
    expect(await s.run(setBotModel, { bot: "Pip", subscription: "claude", model: "sonnet" })).toBe(
      "Pip now runs on Claude Code, sonnet (Sonnet), effort medium. Claude Code is signed in.",
    );
    const [line] = s.lines();
    if (line?.kind !== "runs-on-changed") throw new Error("no line");
    expect(line.botId).toBe("pip");
    // Pip is removed and deleted for good, and a new Pip is made under the same id.
    await made("bot.remove", { botId: "pip" });
    await made("bot.purge", { botId: "pip" });
    expect(s.record.view((state) => state.bot("pip"))).toBeUndefined();
    await made("bot.create", { name: "Pip", job: "Keeps other notes.", agent: "claude" });
    // The new Pip runs on all of what the line set: only its being made later tells it apart.
    await made("bot.update", { botId: "pip", model: "sonnet", effort: "medium" });
    expect(s.bot("pip")).toMatchObject({
      agent: line.to.agent,
      subscription: line.to.subscriptionId,
      model: line.to.modelId,
      effort: line.to.effort,
    });
    expect(
      s.commit("bot.runs-on.undo", { botId: "pip", changeId: line.changeId }).receipt,
    ).toMatchObject({ status: "refused", error: RUNS_ON_NOTHING_TO_UNDO });
    expect(s.bot("pip")).toMatchObject({ agent: "claude", model: "sonnet", effort: "medium" });
    expect(s.lines()[0]).toMatchObject({ undone: false });
  });

  it("#4093: set_bot_model takes only the engine's own choices, and refuses the rest in fixed sentences", async () => {
    const s = await settings();
    await s.run(listSubscriptions, {});
    expect(
      await s.run(setBotModel, { bot: "Nobody", subscription: "claude", model: "opus" }),
    ).toEqual({ refused: SUBSCRIPTION_REFUSALS.noBot });
    expect(await s.run(setBotModel, { subscription: "elsewhere", model: "opus" })).toEqual({
      refused: SUBSCRIPTION_REFUSALS.noSubscription,
    });
    expect(await s.run(setBotModel, { subscription: "claude", model: "gpt-a" })).toEqual({
      refused: SUBSCRIPTION_REFUSALS.noModel,
    });
    expect(await s.run(setBotModel, { subscription: "claude", model: "Opus" })).toEqual({
      refused: SUBSCRIPTION_REFUSALS.noModel,
    });
    expect(await s.run(setBotModel, { subscription: "claude", model: "default" })).toBe(
      "Ada already runs on that: nothing changed.",
    );
    expect(s.committed).toEqual([]);
    expect(s.lines()).toEqual([]);
    // A bot's own `bot.update` line comes from the engine's tools alone: a client's has none.
    s.commit("bot.update", { botId: "ada", model: "opus", by: "bot", taskId: s.taskId });
    expect(s.bot("ada").model).toBe("opus");
    expect(s.lines()).toEqual([]);
  });

  it("#4093: set_bot_model says when the subscription it moved to isn't signed in", async () => {
    const s = await settings({ claude: true, codex: false });
    await s.run(listSubscriptions, {});
    expect(await s.run(setBotModel, { subscription: "codex", model: "default" })).toBe(
      "Ada now runs on Codex, Codex's own choice of model. Codex is not signed in, so Ada can't " +
        "answer until the person signs it in from Settings › Subscriptions.",
    );
  });

  it("#4093: set_bot_model takes default only where a turn runs with no model chosen", async () => {
    const s = await settings({ claude: true, codex: true, kiro: true }, { kiro: true });
    const listed = await s.run(listSubscriptions, {});
    // Kiro needs a model chosen: its list offers no default, and default is refused.
    expect(listed).toContain("- Kiro, id kiro: signed in. Models: k-1 (K One). Bots on it: none.");
    expect(listed).toContain("Models: default (Claude Code picks), opus (Opus), sonnet (Sonnet).");
    expect(await s.run(setBotModel, { subscription: "kiro", model: "default" })).toEqual({
      refused: SUBSCRIPTION_REFUSALS.noModel,
    });
    expect(s.committed).toEqual([]);
    expect(s.bot("ada")).toMatchObject({ agent: "claude", subscription: "claude", model: null });
    expect(s.lines()).toEqual([]);
    // A model from its list moves the bot, and it can answer on it.
    expect(await s.run(setBotModel, { subscription: "kiro", model: "k-1" })).toBe(
      "Ada now runs on Kiro, k-1 (K One). Kiro is signed in.",
    );
  });

  it("#4093: set_bot_model never moves a bot that asks first to an agent that can't be held to it", async () => {
    const s = await settings({ claude: true, codex: true, kiro: true }, { kiro: true });
    s.models.kiro = [
      model("k-1", "K One", { efforts: [] }),
      model("k-2", "K Two", { efforts: [] }),
    ];
    await s.run(listSubscriptions, {});
    for (const botId of ["ada", "bo"]) s.commit("bot.update", { botId, permissions: "ask" });
    // Itself, and another bot, from one that never asks: refused, with nothing written.
    for (const [bot, name] of [
      ["ada", "Ada"],
      ["bo", "Bo"],
    ] as const) {
      if (bot === "bo") s.commit("bot.update", { botId: "ada", permissions: "full" });
      const before = s.bot(bot);
      const input = { ...(bot === "ada" ? {} : { bot }), subscription: "kiro", model: "k-1" };
      expect(await s.run(setBotModel, input)).toEqual({
        refused:
          `${name} asks before changes, and that agent can't be held to it. ` +
          `Only the person can make this move, in ${name}'s settings. Nothing was changed.`,
      });
      expect(s.bot(bot)).toEqual(before);
    }
    expect(s.committed).toEqual([]);
    expect(s.lines()).toEqual([]);
    // Claude Code and Codex can be held to it: a bot that asks moves between them.
    expect(
      await s.run(setBotModel, { bot: "bo", subscription: "codex", model: "gpt-b" }),
    ).toContain("Bo now runs on Codex, gpt-b (GPT B)");
    expect(
      await s.run(setBotModel, { bot: "bo", subscription: "claude", model: "opus" }),
    ).toContain("Bo now runs on Claude Code, opus (Opus)");
    expect(s.bot("bo").permissions).toBe("ask");
    // A bot that doesn't ask goes anywhere. One the person put there already changes its model.
    expect(await s.run(setBotModel, { subscription: "kiro", model: "k-1" })).toContain(
      "Ada now runs on Kiro, k-1 (K One)",
    );
    s.commit("bot.update", { botId: "ada", permissions: "ask" });
    expect(await s.run(setBotModel, { subscription: "kiro", model: "k-2" })).toContain(
      "Ada now runs on Kiro, k-2 (K Two)",
    );
  });

  it("#4093: refresh_models says when a signed-in subscription listed no models this time, and leaves no line", async () => {
    const s = await settings();
    await s.run(listSubscriptions, {});
    s.unlisted.add("codex");
    for (const [subscription, name] of [
      ["codex", "Codex"],
      [s.work, "Codex (Work)"],
    ] as const) {
      expect(await s.run(refreshModels, { subscription })).toBe(
        `${name} is signed in, but it didn't list its models just now. Nothing changed.`,
      );
    }
    expect(s.committed).toEqual([]);
    expect(s.lines()).toEqual([]);
    // A list that is really empty is one: it says so, with its line at 0.
    s.unlisted.clear();
    s.models.codex = [];
    expect(await s.run(refreshModels, { subscription: "codex" })).toContain(
      "Codex is signed in. Models: default (Codex picks) only; it listed no others.",
    );
    expect(s.lines()).toMatchObject([{ kind: "subscription-checked", agent: "codex", models: 0 }]);
  });

  it("#4093: refresh_models reads a subscription's models again, says which are new and gone, and writes its line", async () => {
    const s = await settings();
    await s.run(listSubscriptions, {});
    s.models.claude = [model("opus", "Opus", { isDefault: true }), model("haiku", "Haiku")];
    expect(await s.run(refreshModels, { subscription: "claude" })).toBe(
      "Claude Code is signed in. Models: default (Claude Code picks), opus (Opus), haiku (Haiku). " +
        "New: haiku (Haiku). Gone: sonnet (Sonnet).",
    );
    expect(s.committed).toEqual([
      {
        kind: "subscription.checked",
        payload: { taskId: s.taskId, subscriptionId: "claude", check: "models", models: 2 },
      },
    ]);
    expect(s.lines()).toEqual([
      {
        kind: "subscription-checked",
        check: "models",
        agent: "claude",
        subscription: null,
        models: 2,
      },
    ]);
    s.signed.codex = false;
    expect(await s.run(refreshModels, { subscription: "codex" })).toBe(
      "Codex is not signed in, so it lists no models. Nothing changed.",
    );
    expect(await s.run(refreshModels, { subscription: "elsewhere" })).toEqual({
      refused: SUBSCRIPTION_REFUSALS.noSubscription,
    });
    expect(s.lines()).toHaveLength(1);
  });

  it("#4093: refresh_models fails when its look fails, and leaves no line", async () => {
    const s = await settings();
    await s.run(listSubscriptions, {});
    s.failing.add("claude");
    expect(await s.run(refreshModels, { subscription: "claude" })).toEqual({
      refused: SUBSCRIPTION_REFUSALS.lookFailed,
    });
    // A named one, looked at on its own folder, the same.
    s.failing.add("codex");
    expect(await s.run(refreshModels, { subscription: s.work })).toEqual({
      refused: SUBSCRIPTION_REFUSALS.lookFailed,
    });
    expect(s.committed).toEqual([]);
    expect(s.lines()).toEqual([]);
  });

  it("#4093: refresh_models gives the line the count its reply says, 0 for a named one that lists none", async () => {
    const s = await settings();
    await s.run(listSubscriptions, {});
    s.named.models = [];
    expect(await s.run(refreshModels, { subscription: s.work })).toBe(
      "Codex (Work) is signed in. Models: default (Codex picks) only; it listed no others. " +
        "New: none. Gone: none.",
    );
    expect(s.committed.at(-1)?.payload).toMatchObject({ subscriptionId: s.work, models: 0 });
    expect(s.lines()).toEqual([
      {
        kind: "subscription-checked",
        check: "models",
        agent: "codex",
        subscription: "Work",
        models: 0,
      },
    ]);
  });

  it("#4093: a bot is told it changes these settings itself, and what it leaves to the person", () => {
    const names = TOOLS.map((tool) => tool.name);
    for (const tool of SETTINGS_TOOLS) {
      expect(names).toContain(tool.name);
      expect(TOOLS_RULES).toContain(tool.name);
    }
    expect(TOOLS_RULES).toContain(
      "When the person wants one of these changed, make the change yourself rather than telling " +
        "them where to click.",
    );
    expect(TOOLS_RULES).toContain("typing a password or key (never in the chat)");
    expect(TOOLS_RULES).toContain("tell the person what it found.");
    expect(TOOLS_RULES).not.toContain("add_subscription");
  });
});

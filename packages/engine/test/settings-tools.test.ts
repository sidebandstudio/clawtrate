// The Clawtrate tools of Settings › Providers and a bot's model, run as the tool endpoint runs
// them, on a record of their own and the engine's agents' programs over stand-ins: scripted agents
// whose looks answer what the check says. Nothing is signed in, looked at or started for real.
import { chmodSync, existsSync, readdirSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ScriptedAgent, type AgentAdapter, type AgentModel } from "@clawtrate/agents";
import { describe, expect, it, onTestFinished } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { createAgentWork } from "../src/agents/setup.ts";
import { botEffectHandlers, COMMAND_SCOPES } from "../src/index.ts";
import { installAgent } from "../src/tools/install-agent.ts";
import { TOOLS_RULES } from "../src/tools/index.ts";
import { TOOLS } from "../src/tools/server.ts";
import { createTurnSignIns, signInAgent } from "../src/tools/sign-in.ts";
import {
  ADD_TOOL_REFUSALS,
  addSubscription,
  listSubscriptions,
  refreshModels,
  setBotModel,
  SETTINGS_TOOLS,
  SUBSCRIPTION_REFUSALS,
} from "../src/tools/subscriptions.ts";
import { STOPPED, ToolRefusal, type Tool, type ToolContext } from "../src/tools/tool.ts";
import { RUNS_ON_CHANGED_SINCE, RUNS_ON_NOTHING_TO_UNDO } from "../src/bots/record.ts";
import {
  ADD_REFUSALS,
  ADD_UNDO_REFUSALS,
  subscriptionDeciders,
} from "../src/subscriptions/record.ts";
import { SEVERAL } from "../src/turns/speaker.ts";
import { recordPath, testRecord } from "./helpers.ts";
import { manualClock } from "./socket.ts";

type Agent = "claude" | "codex" | "kiro";

const SHORT = "Tell the person in one short sentence.";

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
 * The engine can start the sign-in of the agents in `canSign` only, and for an app on another
 * computer, of those not in `cantAway` too.
 */
async function settings(
  signedIn: Partial<Record<Agent, boolean>> = { claude: true, codex: true },
  { kiro = false }: { kiro?: boolean } = {},
) {
  const cwd = tempDir("engine-home-");
  const path0 = recordPath();
  // As the engine starts it: an Undo asks the programs' own looks, inside its own commit.
  const record = testRecord(path0, {
    deciders: subscriptionDeciders({
      engineHome: cwd,
      signedIn: (subscription) => programs.foundSignedIn(subscription),
    }),
  });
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
  /** The plan an agent's looks report, for its own subscription. */
  const plans: Partial<Record<Agent, string>> = {};
  /** The agents whose looks fail, as a program that can't be looked at does. */
  const failing = new Set<Agent>();
  /** The agents whose looks say who is signed in but no models, as a model read that failed does. */
  const unlisted = new Set<Agent>();
  /** What happens while the next look is under way, once. */
  const during: { look?: () => void } = {};
  const adapterFor = (kind: Agent): AgentAdapter => {
    const scripted = new ScriptedAgent({ turns: [] });
    return {
      kind: "scripted",
      // Kiro's own permissions can't be held to asking first, as its adapter says.
      capabilities: () => ({ ...scripted.capabilities(), ownPermissions: kind === "kiro" }),
      openSession: (input) => scripted.openSession(input),
      look: async (input) => {
        const happens = during.look;
        delete during.look;
        happens?.();
        if (failing.has(kind)) throw new Error("The stand-in couldn't be looked at.");
        const plan = input.home === undefined ? plans[kind] : undefined;
        const answer = {
          found: true as const,
          signedIn: signed[kind] === true,
          ...(plan === undefined ? {} : { plan }),
        };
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
  // As the tool endpoint keeps them: what each running turn has left of a sign-in.
  const signIns = createTurnSignIns(record);
  onTestFinished(() => signIns.close());
  const canSign = new Set<string>();
  const cantAway = new Set<string>();
  const signing = {
    ...programs,
    list: (away = false) =>
      programs.list().map((row) => ({
        ...row,
        canSignIn: canSign.has(row.agent) && !(away && cantAway.has(row.agent)),
      })),
  };
  let n = 0;
  // What the clock says: each turn `asked` begins later than the one before.
  let at = 5000;
  const commit = (kind: string, payload: Record<string, unknown>, id = `test-${++n}`) =>
    record.commit({ id, kind, payload, at });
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
      // As the endpoint gives it: the turn running when the call came.
      turnId: record.view((state) => state.runningTurn(taskId)?.id),
      record,
      ...(own ? { programs: signing } : {}),
      signal,
      signInsOf: signIns.of,
      commit(kind: string, payload: Record<string, unknown>) {
        committed.push({ kind, payload });
        return record.commit({ id: `effect:tool:${++n}`, kind, payload, at: Math.max(at, 6000) });
      },
    }) as unknown as ToolContext;
  /** Writes to the record as nothing in the engine does. */
  const sql = (text: string) => {
    const written = new DatabaseSync(path0);
    written.exec(text);
    written.close();
  };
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
  /** The engine's own sentence of each of those, as an app that doesn't know the line shows it. */
  const texts = () =>
    record
      .snapshot(taskId)
      .messages.flatMap((message) => (message.line == null ? [] : [message.text]));
  const bot = (id: string) => record.view((state) => state.bot(id))!;
  /**
   * The person's own message in Ada's task, and its turn running, on `subscriptionId` when given;
   * the turn's id. Its turn ends with `ended`.
   */
  const asked = (subscriptionId?: string): string => {
    at += 1000;
    const text = "Add a subscription for my work account.";
    expect(commit("message.send", { taskId, text }).receipt.error).toBeNull();
    const turn = record.snapshot(taskId).turns.at(-1)!;
    const on = subscriptionId === undefined ? {} : { subscriptionId };
    expect(commit("turn.begin", { turnId: turn.id, ...on }).receipt.error).toBeNull();
    at += 1;
    return turn.id;
  };
  const ended = (turnId: string) =>
    expect(commit("turn.end", { turnId, status: "finished" }).receipt.error).toBeNull();
  /** The record opened again, as the engine starts on it, before any look of the programs. */
  const restarted = () => {
    record.close();
    return testRecord(path0, {
      deciders: subscriptionDeciders({ engineHome: cwd, signedIn: () => false }),
    });
  };
  return {
    sql,
    ...{ restarted },
    ...{ record, programs, signed, models, plans, named, failing, unlisted, during },
    ...{ commit, committed, context, run, canSign, cantAway, cwd, asked, ended },
    ...{ lines, texts, bot, work, taskId },
  };
}

/** Runs a tool where the program of `agent` is there and doesn't start. */
const notStarting = (s: Awaited<ReturnType<typeof settings>>, agent: Agent) => {
  const context = s.context();
  const rows = context.programs!.list;
  const off = { state: "unchecked" as const, doesntStart: true as const };
  const list = () => rows().map((row) => ({ ...row, ...(row.agent === agent && off) }));
  const programs = { ...context.programs!, list };
  return (tool: Tool, input: Record<string, unknown>) =>
    s.run(tool, input, { ...context, programs });
};

describe("a bot's tools for Settings › Providers", () => {
  it("#4093: lists each subscription with its sign-in, its models and the bots on it", async () => {
    const s = await settings({ claude: true, codex: false });
    const text = await s.run(listSubscriptions, {});
    expect(text).toBe(
      [
        "- Codex, agent Codex, id codex: not signed in. Models: default (Codex picks) only; it listed no others. Bots on it: none.",
        "- Claude Code, agent Claude Code, id claude: signed in. Models: default (Claude Code picks), opus (Opus), sonnet (Sonnet). Bots on it: Ada (Claude Code picks), Bo (Claude Code picks).",
        `- Codex\u00a0·\u00a0Work, agent Codex, id ${s.work}: not checked yet. Models: default (Codex picks) only; it listed no others. Bots on it: none.`,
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
      `Ada now uses Sonnet. ${SHORT}`,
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
      `Bo now runs on Codex\u00a0·\u00a0Work, with GPT B. ${SHORT}`,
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
      `Pip now runs on Claude Code, with Sonnet. ${SHORT}`,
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

  it("#1649: set_bot_model chooses a model again that was chosen on another subscription, so it counts", async () => {
    const s = await settings();
    await s.run(listSubscriptions, {});
    s.commit("bot.update", { botId: "ada", model: "opus" });
    s.sql("UPDATE bots SET model_subscription = 'codex' WHERE id = 'ada'");
    const again = { subscription: "claude", model: "opus" };
    expect(await s.run(setBotModel, again)).toContain("Ada now uses Opus.");
    expect(s.bot("ada")).toMatchObject({ model: "opus", modelSubscription: "claude" });
    expect(await s.run(setBotModel, again)).toBe("Ada already runs on that: nothing changed.");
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

  it("#4425: a move, its Undo and models read again keep the agent's own plan for the phone, and the engine's sentences name its program", async () => {
    const s = await settings();
    s.plans.codex = "plus";
    await s.run(listSubscriptions, {});
    expect(await s.run(setBotModel, { subscription: "codex", model: "gpt-b" })).toBe(
      `Ada now runs on Codex, with GPT B. ${SHORT}`,
    );
    expect(await s.run(refreshModels, { subscription: "codex" })).toMatch(/^Codex is signed in\./);
    // What the lines keep, and the engine's own sentences, which an older app shows.
    expect(s.lines()).toMatchObject([
      { from: { subscription: null }, to: { subscriptionId: "codex", subscription: "Plus" } },
      { kind: "subscription-checked", agent: "codex", subscription: "Plus" },
    ]);
    expect(s.texts()).toEqual(["Ada now runs on Codex, GPT B.", "Codex's models were read again."]);
  });

  it("#4425: a line keeps its subscription's name once that one is gone, and is no other's", async () => {
    const s = await settings();
    await s.run(listSubscriptions, {});
    await s.run(setBotModel, { subscription: s.work, model: "gpt-a" });
    await s.run(refreshModels, { subscription: s.work });
    const [lines, texts] = [s.lines(), s.texts()];
    s.commit("subscription.remove", { subscriptionId: s.work, moveBotsTo: "codex" });
    expect(s.record.view((state) => state.subscription(s.work))).toBeUndefined();
    expect(s.lines()).toMatchObject(lines);
    expect(lines).toMatchObject([{ to: { subscription: "Work" } }, { subscription: "Work" }]);
    expect(s.texts()).toEqual(texts);
    expect(texts).toEqual([
      "Ada now runs on Codex\u00a0·\u00a0Work, GPT A.",
      "Codex\u00a0·\u00a0Work's models were read again.",
    ]);
    // The agent's own is its program's name, alone or beside another.
    expect(await s.run(refreshModels, { subscription: "codex" })).toMatch(/^Codex is signed in\./);
  });

  it("#9109: set_bot_model looks whether the other subscription is signed in before it changes anything", async () => {
    const s = await settings({ claude: true, codex: false });
    const before = s.bot("ada");
    const move = { subscription: "codex", model: "default" };
    expect(await s.run(setBotModel, move)).toEqual({
      refused: `Codex isn't signed in. Nothing was changed: Ada stays where it is. ${SHORT}`,
    });
    expect(s.bot("ada")).toEqual(before);
    // A named one nobody looked at yet is looked at in the same call.
    const work = { ...move, subscription: s.work };
    expect(await s.run(setBotModel, work)).toMatchObject({
      refused: expect.stringContaining("Codex\u00a0·\u00a0Work isn't signed in."),
    });
    expect([s.committed, s.lines()]).toEqual([[], []]);
  });

  it("#9109: a move to a named subscription not looked at yet is one call with one answer", async () => {
    const s = await settings();
    expect(await s.run(setBotModel, { subscription: s.work, model: "default" })).toBe(
      `Ada now runs on Codex\u00a0·\u00a0Work, with the model Codex picks. ${SHORT}`,
    );
    expect(s.bot("ada")).toMatchObject({ agent: "codex", subscription: s.work });
  });

  it("#9109: nothing changes when the look fails, or the run is stopped while it looks", async () => {
    const s = await settings();
    const move = { subscription: "codex", model: "default" };
    const stop = new AbortController();
    s.during.look = () => stop.abort();
    expect(await s.run(setBotModel, move, s.context(stop.signal))).toEqual({ refused: STOPPED });
    const t = await settings();
    t.failing.add("codex");
    expect(await t.run(setBotModel, move)).toEqual({ refused: SUBSCRIPTION_REFUSALS.lookFailed });
    for (const each of [s, t]) expect([each.committed, each.lines()]).toEqual([[], []]);
  });

  it("#9109: a move to an agent whose program doesn't start is refused, and the bot stays where it was", async () => {
    const s = await settings();
    await s.run(listSubscriptions, {});
    const before = s.bot("ada");
    const run = notStarting(s, "codex");
    for (const subscription of ["codex", s.work])
      expect(await run(setBotModel, { subscription, model: "default" })).toEqual({
        refused: `Codex is installed on the bot's computer, but it doesn't start. Nothing was changed: Ada stays where it is. ${SHORT}`,
      });
    expect(s.bot("ada")).toEqual(before);
    expect([s.committed, s.lines()]).toEqual([[], []]);
  });

  it("#9109: a bot names a level of effort only where the new model has changed it", async () => {
    const s = await settings();
    s.models.claude = [
      model("opus", "Opus", { isDefault: true, efforts: ["low", "medium", "high", "xhigh"] }),
      model("sonnet", "Sonnet"),
    ];
    await s.run(refreshModels, { subscription: "claude" });
    s.commit("bot.update", { botId: "ada", model: "opus", effort: "xhigh" });
    expect(await s.run(setBotModel, { subscription: "claude", model: "sonnet" })).toBe(
      `Ada now uses Sonnet. How hard it thinks is now Medium: this model has no Extra high. ${SHORT}`,
    );
  });

  it("#8570: a move to a missing program says why the bot cannot answer without asking for sign-in", async () => {
    const s = await settings();
    s.canSign.add("codex");
    s.asked();
    const context = s.context();
    const programs = context.programs!;
    const result = await s.run(
      setBotModel,
      { subscription: "codex", model: "default" },
      {
        ...context,
        ownerOnly: () => true,
        programs: {
          ...programs,
          list: () =>
            programs
              .list()
              .map((row) =>
                row.agent === "codex" ? { ...row, state: "not-found" as const } : row,
              ),
        },
      },
    );
    expect(result).toEqual({
      refused: `Codex isn't installed on the bot's computer. Nothing was changed: Ada stays where it is. ${SHORT}`,
    });
  });

  it("#5684: set_bot_model and add_subscription say that Codex is there and can't be started, never that it is missing", async () => {
    const s = await settings();
    s.asked();
    const context = s.context();
    const programs = context.programs!;
    const refused = { state: "not-found", launcherRefused: true } as const;
    const list = () =>
      programs.list().map((row) => (row.agent === "codex" ? { ...row, ...refused } : row));
    const there = { ...context, programs: { ...programs, list } };
    const cant = "Codex is on the bot's computer, but Clawtrate can't start that copy";
    expect(await s.run(setBotModel, { subscription: "codex", model: "default" }, there)).toEqual({
      refused: `${cant}. Nothing was changed: Ada stays where it is. ${SHORT}`,
    });
    expect(await s.run(addSubscription, { agent: "codex", name: "Side" }, there)).toEqual({
      refused: `${cant}, so a subscription can't be added for it.`,
    });
  });

  it("#5402: list_subscriptions says what to know of a free model before it is chosen", async () => {
    const s = await settings({ claude: true, codex: true, kiro: true }, { kiro: true });
    s.models.kiro = [
      { id: "own/new", name: "own/new", isDefault: false, efforts: [], fast: false, free: true },
      { id: "k-2", name: "K Two", isDefault: false, efforts: [], fast: false, free: true },
    ];
    expect(await s.run(listSubscriptions, {})).toContain(
      "Models: own/new (Free. Its maker may use your chats.), " +
        "k-2 (K Two; Free. Its maker may use your chats.).",
    );
  });

  it("#5918: set_bot_model says how many chats went back to the bot's model, on another program alone", async () => {
    const s = await settings({ claude: true, codex: true });
    await s.run(listSubscriptions, {});
    const own = { taskId: s.taskId, model: "sonnet", effort: "low" };
    expect(s.commit("task.model.set", own).receipt.error).toBeNull();
    const stays = await s.run(setBotModel, { subscription: "claude", model: "opus" });
    expect(stays).not.toContain("of its own");
    expect(s.record.view((state) => state.task(s.taskId))).toMatchObject({ model: "sonnet" });
    const moved = await s.run(setBotModel, { subscription: "codex", model: "gpt-b" });
    expect(moved).toContain(
      "Ada now runs on Codex, with GPT B. 1 chat had a model or effort of its own and now uses Ada's.",
    );
    expect(s.record.view((state) => state.task(s.taskId))).toMatchObject({
      ...{ model: null, effort: null },
    });
  });

  it("#8890: set_bot_model says when the chat it was asked in keeps a model of its own", async () => {
    const s = await settings({ claude: true, codex: true });
    await s.run(listSubscriptions, {});
    s.commit("task.model.set", { taskId: s.taskId, model: "sonnet", effort: "low" });
    const kept =
      " This task has its own model, sonnet (Sonnet), and its own effort, Low, which it keeps: Ada's holds in its other tasks and new ones.";
    const opus = { subscription: "claude", model: "opus" };
    const changed = await s.run(setBotModel, opus);
    expect(changed).toContain(kept);
    expect(await s.run(setBotModel, opus)).toBe(
      `Ada already runs on that: nothing changed.${kept}`,
    );
    s.commit("task.model.set", { taskId: s.taskId, model: null, effort: "low" });
    expect(await s.run(setBotModel, { subscription: "claude", model: "sonnet" })).toContain(
      " This task has its own effort, Low, which it keeps:",
    );
    s.commit("task.model.set", { taskId: s.taskId, model: "sonnet", effort: null });
    expect(await s.run(setBotModel, { ...opus, bot: "bo" })).not.toContain("This task");
    expect(await s.run(setBotModel, { subscription: "codex", model: "gpt-b" })).not.toContain(
      "This task",
    );
  });

  it("#9109: asked by the person in a chat with a model of its own, it moves the bot and that chat, with one Undo for both", async () => {
    const s = await settings();
    await s.run(listSubscriptions, {});
    const other = String(s.commit("task.create", { botId: "ada" }).events[0]?.taskId);
    for (const taskId of [s.taskId, other])
      s.commit("task.model.set", { taskId, model: "sonnet", effort: "low" });
    const chat = (taskId: string) => {
      const { model, effort } = s.record.view((state) => state.task(taskId))!;
      return { model, effort };
    };
    s.asked();
    const said = await s.run(setBotModel, { subscription: "claude", model: "opus" });
    expect(said).toContain("This chat had its own model and uses it too now.");
    expect(s.bot("ada").model).toBe("opus");
    // The effort chosen for the chat is none of the model's, and the other chat keeps its own.
    expect(chat(s.taskId)).toEqual({ model: null, effort: "low" });
    expect(chat(other)).toEqual({ model: "sonnet", effort: "low" });
    const [line] = s.lines();
    if (line?.kind !== "runs-on-changed") throw new Error("no line");
    const undo = { botId: "ada", changeId: line.changeId };
    expect(s.commit("bot.runs-on.undo", undo).receipt.error).toBeNull();
    expect(s.bot("ada").model).toBeNull();
    expect(chat(s.taskId)).toEqual({ model: "sonnet", effort: "low" });
  });

  it("#9109: Undo leaves the chat as the person chose it since", async () => {
    const s = await settings();
    await s.run(listSubscriptions, {});
    s.commit("task.model.set", { taskId: s.taskId, model: "sonnet", effort: "low" });
    s.asked();
    await s.run(setBotModel, { subscription: "claude", model: "opus" });
    s.commit("task.model.set", { taskId: s.taskId, model: null, effort: "high" });
    const [line] = s.lines();
    if (line?.kind !== "runs-on-changed") throw new Error("no line");
    const undo = { botId: "ada", changeId: line.changeId };
    expect(s.commit("bot.runs-on.undo", undo).receipt.error).toBeNull();
    const task = s.record.view((state) => state.task(s.taskId));
    expect(task).toMatchObject({ model: null, effort: "high" });
  });

  it("#4093: set_bot_model takes default only where a turn runs with no model chosen", async () => {
    const s = await settings({ claude: true, codex: true, kiro: true }, { kiro: true });
    const listed = await s.run(listSubscriptions, {});
    // Kiro needs a model chosen: its list offers no default, and default is refused.
    expect(listed).toContain(
      "- Kiro, agent Kiro, id kiro: signed in. Models: k-1 (K One). Bots on it: none.",
    );
    expect(listed).toContain("Models: default (Claude Code picks), opus (Opus), sonnet (Sonnet).");
    expect(await s.run(setBotModel, { subscription: "kiro", model: "default" })).toEqual({
      refused: SUBSCRIPTION_REFUSALS.noModel,
    });
    expect(s.committed).toEqual([]);
    expect(s.bot("ada")).toMatchObject({ agent: "claude", subscription: "claude", model: null });
    expect(s.lines()).toEqual([]);
    // A model from its list moves the bot, and it can answer on it.
    expect(await s.run(setBotModel, { subscription: "kiro", model: "k-1" })).toBe(
      `Ada now runs on Kiro, with K One. ${SHORT}`,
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
          `Only the person can make this move. Nothing was changed.`,
      });
      expect(s.bot(bot)).toEqual(before);
    }
    expect(s.committed).toEqual([]);
    expect(s.lines()).toEqual([]);
    // Claude Code and Codex can be held to it: a bot that asks moves between them.
    expect(
      await s.run(setBotModel, { bot: "bo", subscription: "codex", model: "gpt-b" }),
    ).toContain("Bo now runs on Codex, with GPT B.");
    expect(
      await s.run(setBotModel, { bot: "bo", subscription: "claude", model: "opus" }),
    ).toContain("Bo now runs on Claude Code, with Opus.");
    expect(s.bot("bo").permissions).toBe("ask");
    // A bot that doesn't ask goes anywhere. One the person put there already changes its model.
    expect(await s.run(setBotModel, { subscription: "kiro", model: "k-1" })).toContain(
      "Ada now runs on Kiro, with K One.",
    );
    s.commit("bot.update", { botId: "ada", permissions: "ask" });
    expect(await s.run(setBotModel, { subscription: "kiro", model: "k-2" })).toContain(
      "Ada now uses K Two.",
    );
  });

  it("#4093: refresh_models says when a signed-in subscription listed no models this time, and leaves no line", async () => {
    const s = await settings();
    await s.run(listSubscriptions, {});
    s.unlisted.add("codex");
    for (const [subscription, name] of [
      ["codex", "Codex"],
      [s.work, "Codex\u00a0·\u00a0Work"],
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

  it("#8989: the tools say that a program is there and doesn't start, never that it is signed out or not installed", async () => {
    const s = await settings();
    await s.run(listSubscriptions, {});
    s.failing.add("claude");
    s.asked();
    const claude = { subscription: "claude" };
    const run = notStarting(s, "claude");
    const is = "Claude Code is installed on the bot's computer, but it doesn't start.";
    expect(await run(listSubscriptions, {})).toContain(
      "id claude: its program is on the bot's computer, but it doesn't start.",
    );
    expect(await run(refreshModels, claude)).toBe(`${is} Nothing changed.`);
    expect(await run(setBotModel, { ...claude, model: "opus" })).toContain(
      `Ada can't answer. ${is}`,
    );
    expect(await run(installAgent, { agent: "claude" })).toEqual({
      refused: `${is} Only the person can install it again.`,
    });
  });

  it("#4093: refresh_models gives the line the count its reply says, 0 for a named one that lists none", async () => {
    const s = await settings();
    await s.run(listSubscriptions, {});
    s.named.models = [];
    expect(await s.run(refreshModels, { subscription: s.work })).toBe(
      "Codex\u00a0·\u00a0Work is signed in. Models: default (Codex picks) only; it listed no others. " +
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
    expect(TOOLS_RULES).toContain("add_subscription adds a named one of Claude Code or Codex");
  });
});

describe("a bot adds a named subscription", () => {
  /** The `subscription-added` lines in Ada's task. */
  const added = (s: Awaited<ReturnType<typeof settings>>) =>
    s.lines().filter((line) => line.kind === "subscription-added");

  it("#4119: add_subscription adds a named subscription in a new, empty folder the engine makes, with its line, and moves no bot", async () => {
    const s = await settings();
    s.canSign.add("codex");
    const startsBefore = s.record.view((state) => state.newBotSubscription("codex"));
    const turnId = s.asked();
    const text = await s.run(addSubscription, { agent: "codex", name: "Side" });
    const id = String(/, id (\S+), /.exec(String(text))?.[1]);
    expect(text).toBe(
      `Added Codex\u00a0·\u00a0Side, id ${id}, in a new, empty folder Clawtrate made for it. It isn't ` +
        "signed in yet: the person can press Sign in beside it if shown. No bot runs on it.",
    );
    // The one write, as Settings' Add sends it, but with the bot and its task.
    expect(s.committed).toEqual([
      {
        kind: "subscription.add.bot",
        payload: { botId: "ada", taskId: s.taskId, turnId, agent: "codex", name: "Side" },
      },
    ]);
    const subscription = s.record.view((state) => state.subscription(id))!;
    expect(subscription).toMatchObject({ agent: "codex", name: "Side", isDefault: false });
    // Its folder is the engine's own new one, and empty.
    const folder = realpathSync(join(s.cwd, "subscriptions", id));
    expect(subscription.home).toBe(folder);
    expect(statSync(folder).mode & 0o777).toBe(0o700);
    expect(readdirSync(folder)).toEqual([]);
    // Its line, with Undo by its add's id.
    expect(added(s)).toEqual([
      {
        kind: "subscription-added",
        subscriptionId: id,
        addId: expect.stringMatching(/^effect:tool:/),
        agent: "codex",
        name: "Side",
        undone: false,
      },
    ]);
    const said = s.record.snapshot(s.taskId).messages.at(-1);
    expect(said).toMatchObject({
      role: "system",
      text: "Ada added Codex\u00a0·\u00a0Side.",
    });
    // No bot moved, and new bots start where they did.
    expect(s.bot("ada")).toMatchObject({ agent: "claude", subscription: "claude" });
    expect(s.bot("bo")).toMatchObject({ agent: "claude", subscription: "claude" });
    expect(s.record.view((state) => state.newBotSubscription("codex"))).toBe(startsBefore);
  });

  it("#3873: add_subscription in a turn of the owner's own words leads to its sign-in in the same turn", async () => {
    const s = await settings();
    s.canSign.add("codex");
    s.asked();
    // The owner's own words began the turn: sign_in_agent takes them.
    const owners = { ...s.context(), ownerOnly: () => true };
    const text = String(await s.run(addSubscription, { agent: "codex", name: "Side" }, owners));
    const id = String(/, id (\S+), /.exec(text)?.[1]);
    expect(text).toBe(
      `Added Codex\u00a0·\u00a0Side, id ${id}, in a new, empty folder Clawtrate made for it. It isn't ` +
        `signed in yet: open its sign-in page now with sign_in_agent, agent codex and subscription ${id}. ` +
        "No bot runs on it.",
    );
    expect(signInAgent.refusal!({ agent: "codex", subscription: id } as never, owners)).toBe(
      undefined,
    );
  });

  it("#3873: add_subscription leaves the sign-in to the person when this turn can't open it", async () => {
    const s = await settings();
    s.canSign.add("codex");
    s.asked();
    // Words sign_in_agent doesn't take, as a paired device's or a routine's.
    const theirs = { ...s.context(), ownerOnly: () => false };
    const text = String(await s.run(addSubscription, { agent: "codex", name: "Side" }, theirs));
    expect(text).toContain(
      "It isn't signed in yet: the person can press Sign in beside it if shown.",
    );
    expect(text).not.toContain("sign_in_agent");
  });

  it("#2108: on a Windows engine, a bot asked from another device says the person signs in on the bot's computer", async () => {
    const s = await settings({ claude: true, codex: false });
    // The engine starts Codex's sign-in, but only for its own computer's app.
    s.canSign.add("codex");
    s.cantAway.add("codex");
    s.asked();
    const theirs = { ...s.context(), ownerOnly: () => false };
    const text = String(await s.run(addSubscription, { agent: "codex", name: "Side" }, theirs));
    expect(text).toContain("It isn't signed in yet: the person signs it in on the bot's computer.");
    await s.run(listSubscriptions, {});
    expect(
      await s.run(setBotModel, { subscription: "codex", model: "default" }, theirs),
    ).toMatchObject({
      refused: expect.stringContaining("signed in: the person signs it in on the bot's computer."),
    });
    expect(await s.run(installAgent, { agent: "codex" }, theirs)).toBe(
      "Codex is on the bot's computer already. The person signs it in on the bot's computer.",
    );
  });

  it("#3873: set_bot_model on one that was signed out since says to open its sign-in only where this turn can", async () => {
    const s = await settings();
    s.canSign.add("codex");
    s.asked();
    await s.run(listSubscriptions, {});
    await s.run(setBotModel, { subscription: "codex", model: "gpt-b" });
    s.signed.codex = false;
    await s.run(refreshModels, { subscription: "codex" });
    /** Ada, on Codex already, goes from one model to the one Codex picks. */
    const move = async (ownerOnly: boolean) => {
      s.sql("UPDATE bots SET model = 'gpt-b' WHERE id = 'ada'");
      return s.run(
        setBotModel,
        { subscription: "codex", model: "default" },
        { ...s.context(), ownerOnly: () => ownerOnly },
      );
    };
    expect(await move(true)).toMatch(
      /so Ada can't answer until it is signed in: open its sign-in page with sign_in_agent\.$/,
    );
    expect(await move(false)).toMatch(/so Ada can't answer until the person signs it in\.$/);
    // Nor where the engine can't start its sign-in here.
    s.canSign.delete("codex");
    expect(await move(true)).toMatch(/until the person signs it in\.$/);
  });

  it("#4119: add_subscription adds at most one a turn, only in a turn the person's own message started", async () => {
    const s = await settings();
    s.canSign.add("codex");
    // No turn of the person's running: refused, with nothing added.
    expect(await s.run(addSubscription, { agent: "codex", name: "Side" })).toEqual({
      refused: ADD_REFUSALS.notAsked,
    });
    const turn = s.asked();
    expect(await s.run(addSubscription, { agent: "codex", name: "Side" })).toContain(
      "Added Codex\u00a0·\u00a0Side",
    );
    // Again in the same turn, by another name: refused.
    expect(await s.run(addSubscription, { agent: "codex", name: "Other" })).toEqual({
      refused: ADD_REFUSALS.oneATurn,
    });
    s.ended(turn);
    // The next message's turn: a name another of that agent has, any case, is the engine's own
    // refusal, and adds nothing, so another name still can.
    s.asked();
    for (const name of ["side", "work"]) {
      expect(await s.run(addSubscription, { agent: "codex", name })).toEqual({
        refused: "Another subscription of that agent has that name.",
      });
    }
    expect(await s.run(addSubscription, { agent: "codex", name: "Other" })).toContain(
      "Added Codex\u00a0·\u00a0Other",
    );
    const names = s.record.view((state) =>
      state
        .subscriptions()
        .filter((each) => each.agent === "codex")
        .map((each) => each.name),
    );
    expect(names.toSorted()).toEqual(["Default", "Other", "Side", "Work"].toSorted());
    expect(added(s).map((line) => line.kind === "subscription-added" && line.name)).toEqual([
      "Side",
      "Other",
    ]);
  });

  it("#4187: add_subscription adds nothing in a turn of the owner's that is given words from Slack too, and does in the next", async () => {
    const s = await settings();
    s.canSign.add("codex");
    const first = s.asked();
    // Ada asks Bo, and a message from Slack comes into that chat of Bo's.
    const startedBy = { botId: "ada", taskId: s.taskId, turnId: first, tool: "message_bot" };
    const asked = s.commit("task.start", { botId: "bo", text: "Help", startedBy });
    const brief = asked.events.find((event) => event.kind === "message.sent")!;
    const theirTask = String(brief.taskId);
    const turnId = String(brief.payload.startsTurn);
    s.commit("turn.begin", { turnId });
    const slack = { botId: "bo", taskId: theirTask, text: "Add one", via: "slack", waits: false };
    expect(s.commit("chat.message", { ...slack, person: "sam" }).receipt.error).toBeNull();
    // Bo's answer comes back too late for the turn that asked, and is given with the next.
    s.commit("handoff.late", { taskId: theirTask });
    s.ended(first);
    s.commit("turn.message", { turnId, messageId: "r1", text: "Here.", whole: true });
    const back = s
      .commit("turn.end", { turnId, status: "finished" })
      .events.find((event) => event.kind === "message.sent" && event.taskId === s.taskId)!;
    const reply = String(back.payload.messageId);
    expect(s.record.view((state) => state.speakerOf(reply).person)).toBe(SEVERAL);
    const next = s.asked();
    s.commit("turn.hand", { turnId: next, told: [], replies: [reply] });
    const before = s.record.view((state) => state.subscriptions());
    await expect(
      addSubscription.run({ agent: "codex", name: "Side" } as never, s.context()),
    ).rejects.toMatchObject({
      message: ADD_REFUSALS.notTheOwner,
      setting: { place: "add-subscription" },
    });
    expect(await s.run(addSubscription, { agent: "codex", name: "Side" })).toEqual({
      refused: ADD_REFUSALS.notTheOwner,
    });
    expect(s.record.view((state) => state.subscriptions())).toEqual(before);
    expect(added(s)).toEqual([]);
    s.ended(next);
    s.asked();
    expect(await s.run(addSubscription, { agent: "codex", name: "Side" })).toContain(
      "Added Codex\u00a0·\u00a0Side",
    );
  });

  it("#4119: add_subscription adds nothing once its turn is over, though the person's next message began another", async () => {
    const s = await settings();
    s.canSign.add("codex");
    const before = s.record.view((state) => state.subscriptions());
    const turn = s.asked();
    let next = "";
    s.during.look = () => {
      s.ended(turn);
      next = s.asked();
    };
    expect(await s.run(addSubscription, { agent: "codex", name: "Side" })).toEqual({
      refused: ADD_REFUSALS.turnOver,
    });
    expect(ADD_REFUSALS.turnOver).toBe(
      "The turn that asked for this is over or was stopped, so no subscription was added. Add " +
        "one only if the person asks again.",
    );
    expect(s.record.view((state) => state.runningTurn(s.taskId)?.id)).toBe(next);
    expect(s.record.view((state) => state.subscriptions())).toEqual(before);
    expect(added(s)).toEqual([]);
    // The late call spent nothing of the turn running now: its own add still goes.
    expect(await s.run(addSubscription, { agent: "codex", name: "Side" })).toContain(
      "Added Codex\u00a0·\u00a0Side",
    );
  });

  it("#4119: add_subscription adds nothing once the person stopped its turn", async () => {
    const s = await settings();
    s.canSign.add("codex");
    const before = s.record.view((state) => state.subscriptions());
    const turnId = s.asked();
    s.during.look = () => {
      expect(s.commit("turn.stop", { turnId }).receipt.error).toBeNull();
    };
    expect(await s.run(addSubscription, { agent: "codex", name: "Side" })).toEqual({
      refused: ADD_REFUSALS.turnOver,
    });
    // Stopping, and still the running one until its program ends.
    expect(s.record.view((state) => state.runningTurn(s.taskId))).toMatchObject({
      id: turnId,
      stopRequested: true,
    });
    expect(s.record.view((state) => state.subscriptions())).toEqual(before);
    expect(added(s)).toEqual([]);
  });

  it("#4119: add_subscription refuses where Clawtrate can't start the agent's sign-in, and on another computer", async () => {
    const s = await settings();
    // The engine can't start Codex's sign-in here, as on a Windows engine.
    s.asked();
    expect(await s.run(addSubscription, { agent: "codex", name: "Side" })).toEqual({
      refused: ADD_TOOL_REFUSALS.noSignIn("codex"),
    });
    expect(ADD_TOOL_REFUSALS.noSignIn("codex")).toBe(
      "Clawtrate can't start Codex's sign-in on the bot's computer, so a subscription can't be added " +
        "for it here.",
    );
    // Claude Code's it can; Codex's still not.
    s.canSign.add("claude");
    expect(await s.run(addSubscription, { agent: "codex", name: "Side" })).toEqual({
      refused: ADD_TOOL_REFUSALS.noSignIn("codex"),
    });
    // On another computer, never.
    s.canSign.add("codex");
    const away = { ...s.context(), elsewhere: true } as ToolContext;
    expect(await s.run(addSubscription, { agent: "codex", name: "Side" }, away)).toEqual({
      refused: ADD_TOOL_REFUSALS.elsewhere,
    });
    expect(s.committed).toEqual([]);
    expect(added(s)).toEqual([]);
  });

  it("#4119: add_subscription says before its card why it would be refused, and asking makes no folder", async () => {
    const s = await settings();
    const subscriptions = join(s.cwd, "subscriptions");
    const why = (name: string, agent = "codex", given = s.context()) =>
      addSubscription.refusal!({ agent, name } as never, given);
    // No turn the person's message started; one that did may be asked, before any look too.
    s.canSign.add("codex");
    expect(why("Side")).toBe(ADD_REFUSALS.notAsked);
    const turn = s.asked();
    expect(why("Side")).toBeUndefined();
    // A name in use or not one line, and an agent whose sign-in the engine can't start here.
    expect(why("work")).toBe("Another subscription of that agent has that name.");
    expect(why("Si\nde")).toContain("A subscription's name is one line");
    s.canSign.delete("codex");
    expect(() => why("Side")).toThrow(ADD_TOOL_REFUSALS.noSignIn("codex"));
    s.canSign.add("codex");
    expect(why("Side", "codex", s.context(undefined, false))).toBe(
      SUBSCRIPTION_REFUSALS.noPrograms,
    );
    // Asking wrote nothing and made no folder.
    expect(existsSync(subscriptions)).toBe(false);
    expect(s.committed).toEqual([]);
    // One a turn, and none once its turn is over.
    await s.run(addSubscription, { agent: "codex", name: "Side" });
    expect(readdirSync(subscriptions)).toHaveLength(1);
    expect(why("Other")).toBe(ADD_REFUSALS.oneATurn);
    const late = s.context();
    s.ended(turn);
    expect(why("Other", "codex", late)).toBe(ADD_REFUSALS.turnOver);
    expect(readdirSync(subscriptions)).toHaveLength(1);
  });

  it("#4119: a client can't send the tool's own add, which names a bot and its task", async () => {
    expect(COMMAND_SCOPES["subscription.add.bot"]).toBeUndefined();
    expect(COMMAND_SCOPES["subscription.add.undo"]).toBe("manage");
    expect(COMMAND_SCOPES["subscription.add"]).toBe("manage");
  });

  it("#4119: Undo of a bot's add removes the subscription and marks its line, once", async () => {
    const s = await settings();
    s.canSign.add("codex");
    s.asked();
    await s.run(addSubscription, { agent: "codex", name: "Side" });
    const [line] = added(s);
    if (line?.kind !== "subscription-added") throw new Error("no line");
    const undo = () => s.commit("subscription.add.undo", { addId: line.addId });
    expect(undo().receipt.error).toBeNull();
    expect(s.record.view((state) => state.subscription(line.subscriptionId))).toBeUndefined();
    expect(added(s)).toEqual([{ ...line, undone: true }]);
    expect(undo().receipt).toMatchObject({ status: "refused", error: ADD_UNDO_REFUSALS.nothing });
    expect(s.commit("subscription.add.undo", { addId: "none" }).receipt).toMatchObject({
      status: "refused",
      error: ADD_UNDO_REFUSALS.nothing,
    });
  });

  it("#4119: Undo of a bot's add works after a look found it signed out, and while a look of it runs", async () => {
    for (const looking of [false, true]) {
      const s = await settings({ claude: true, codex: false });
      s.canSign.add("codex");
      s.asked();
      await s.run(addSubscription, { agent: "codex", name: "Side" });
      const [line] = added(s);
      if (line?.kind !== "subscription-added") throw new Error("no line");
      const id = line.subscriptionId;
      const undo = () => s.commit("subscription.add.undo", { addId: line.addId }).receipt;
      let undone: ReturnType<typeof undo> | undefined;
      if (looking) s.during.look = () => (undone = undo());
      await s.run(refreshModels, { subscription: id });
      undone ??= undo();
      expect(undone.error).toBeNull();
      expect(s.record.view((state) => state.subscription(id))).toBeUndefined();
      expect(added(s)).toEqual([{ ...line, undone: true }]);
    }
  });

  it("#4119: Undo of a bot's add is refused once a bot is on it, it is signed in, or a turn ran on it", async () => {
    const s = await settings();
    s.canSign.add("codex");
    const turn = s.asked();
    await s.run(addSubscription, { agent: "codex", name: "Side" });
    const [line] = added(s);
    if (line?.kind !== "subscription-added") throw new Error("no line");
    const id = line.subscriptionId;
    const undo = () => s.commit("subscription.add.undo", { addId: line.addId }).receipt;
    const inUse = {
      status: "refused",
      error: ADD_UNDO_REFUSALS.inUse("Codex\u00a0·\u00a0Side"),
    };
    expect(ADD_UNDO_REFUSALS.inUse("Codex\u00a0·\u00a0Side")).toBe(
      "Codex\u00a0·\u00a0Side is signed in or a bot has run on it since, so this can't be undone.",
    );
    // A bot on it.
    const moved = s.commit("bot.update", { botId: "bo", agent: "codex", subscription: id });
    expect(moved.receipt.error).toBeNull();
    expect(undo()).toMatchObject(inUse);
    const back = s.commit("bot.update", { botId: "bo", agent: "claude", subscription: "claude" });
    expect(back.receipt.error).toBeNull();
    // A turn ran on it.
    s.ended(turn);
    s.asked(id);
    expect(undo()).toMatchObject(inUse);
    // Each time, nothing was removed or marked.
    expect(s.record.view((state) => state.subscription(id))).toMatchObject({ name: "Side" });
    expect(added(s)).toEqual([line]);
  });

  it("#4119: Undo of a bot's add is refused once it was signed in, though its look listed no models, a later one found it signed out, or the engine started again", async () => {
    for (const after of ["signed in", "signed out", "restarted"]) {
      const s = await settings();
      s.canSign.add("codex");
      s.asked();
      await s.run(addSubscription, { agent: "codex", name: "Side" });
      const [line] = added(s);
      if (line?.kind !== "subscription-added") throw new Error("no line");
      const id = line.subscriptionId;
      // The looks list no models: kept ones would refuse it by themselves.
      s.unlisted.add("codex");
      await s.run(refreshModels, { subscription: id });
      if (after === "signed out") {
        s.signed.codex = false;
        await s.run(refreshModels, { subscription: id });
      }
      const record = after === "restarted" ? s.restarted() : s.record;
      const undo = { id: "undo", kind: "subscription.add.undo", payload: { addId: line.addId } };
      expect(record.commit({ ...undo, at: 9000 }).receipt, after).toMatchObject({
        status: "refused",
        error: ADD_UNDO_REFUSALS.inUse("Codex\u00a0·\u00a0Side"),
      });
      // Its folder, and any sign-in in it, is still one the record names.
      const { home } = record.view((state) => state.subscription(id))!;
      expect(existsSync(home!), after).toBe(true);
    }
  });
});

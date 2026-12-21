// The Clawtrate tools of Settings › Subscriptions and a bot's model, run as the tool endpoint runs
// them, on a record of their own and the engine's agents' programs over stand-ins: two scripted
// agents whose looks answer what the check says, and a sign-in whose program is a stand-in the
// check ends. Nothing is signed in, looked at or started for real.
import { chmodSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  CLAUDE_SIGN_IN,
  CODEX_SIGN_IN,
  programOnPath,
  ScriptedAgent,
  type AgentAdapter,
  type AgentModel,
} from "@clawtrate/agents";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { createAgentWork, type SetUpEnd } from "../src/agents/setup.ts";
import { TOOLS_RULES } from "../src/tools/index.ts";
import { TOOLS } from "../src/tools/server.ts";
import {
  addSubscription,
  listSubscriptions,
  refreshModels,
  setBotModel,
  SETTINGS_TOOLS,
  SUBSCRIPTION_REFUSALS,
} from "../src/tools/subscriptions.ts";
import { ToolRefusal, type Tool, type ToolContext } from "../src/tools/tool.ts";
import { RUNS_ON_CHANGED_SINCE, RUNS_ON_NOTHING_TO_UNDO } from "../src/bots/record.ts";
import { subscriptionDeciders } from "../src/subscriptions/record.ts";
import { NOT_OFFERED_LINE } from "../src/wire/frames.ts";
import { recordPath, testRecord } from "./helpers.ts";
import { manualClock } from "./socket.ts";

type Agent = "claude" | "codex";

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
 * programs over stand-ins; and a call of a tool as Ada in a task of hers.
 */
async function settings(signedIn: Record<Agent, boolean> = { claude: true, codex: true }) {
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
  for (const program of ["claude", "codex"]) {
    writeFileSync(join(path, program), "#!/bin/sh\nexit 3\n");
    chmodSync(join(path, program), 0o755);
  }
  const env = { PATH: path };
  const signed = { ...signedIn };
  const models: Record<Agent, AgentModel[]> = {
    claude: [model("opus", "Opus", { isDefault: true }), model("sonnet", "Sonnet")],
    codex: [model("gpt-a", "GPT A", { isDefault: true }), model("gpt-b", "GPT B")],
  };
  /** The sign-ins started, in order, each with the end the check gives it. */
  const signIns: { agent: string; end: (signedIn: boolean) => void }[] = [];
  const adapterFor = (kind: Agent): AgentAdapter => {
    const scripted = new ScriptedAgent({ turns: [] });
    return {
      kind: "scripted",
      capabilities: () => scripted.capabilities(),
      openSession: (input) => scripted.openSession(input),
      look: async () => ({ found: true, signedIn: signed[kind], models: models[kind] }),
      async signInLaunch(input) {
        const command = await programOnPath(kind, input.env);
        if (command === undefined) return undefined;
        const args = kind === "claude" ? CLAUDE_SIGN_IN : CODEX_SIGN_IN;
        return { command, args, cwd: input.cwd, env: { ...input.env } };
      },
    };
  };
  const clock = manualClock();
  const programs = createAgentWork({
    record,
    agents: new Map<string, AgentAdapter>([
      ["claude", adapterFor("claude")],
      ["codex", adapterFor("codex")],
    ]),
    env,
    cwd,
    clock,
    setUp: {
      // The sign-in's program: it "opens its page", and ends as the check says.
      start: (launch) => {
        let ended!: (end: SetUpEnd) => void;
        const exited = new Promise<SetUpEnd>((resolve) => (ended = resolve));
        const agent = launch.command.endsWith("claude") ? "claude" : "codex";
        signIns.push({
          agent,
          end: (signedIn) => {
            signed[agent] = signedIn;
            ended({ code: signedIn ? 0 : 1, signal: null, started: true });
          },
        });
        return { exited, end: async () => ended({ code: null, signal: "SIGTERM", started: true }) };
      },
      platform: "darwin",
      home: realpathSync(tempDir("person-")),
      canRun: () => true,
    },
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
    ...{ record, programs, signed, models, signIns, commit, committed, context, run, lines, bot },
    ...{ work, taskId },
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

  it("#4093: add_subscription opens the agent's own sign-in, waits for it, reads it back and writes its line", async () => {
    const s = await settings({ claude: true, codex: false });
    const answer = s.run(addSubscription, { agent: "codex" });
    await vi.waitFor(() => expect(s.signIns).toHaveLength(1));
    expect(s.signIns[0]?.agent).toBe("codex");
    // It waits while the person signs in on the page.
    expect(s.lines()).toEqual([]);
    s.signIns[0]!.end(true);
    expect(await answer).toBe(
      "Codex is signed in. Models: default (Codex picks), gpt-a (GPT A), gpt-b (GPT B).",
    );
    expect(s.committed.map((each) => each.kind)).toEqual(["subscription.checked"]);
    expect(s.lines()).toEqual([
      {
        kind: "subscription-checked",
        check: "signed-in",
        agent: "codex",
        subscription: null,
        models: 2,
      },
    ]);
  });

  it("#4093: add_subscription says a sign-in that didn't finish changed nothing, and one already signed in", async () => {
    const s = await settings({ claude: true, codex: false });
    const answer = s.run(addSubscription, { agent: "codex" });
    await vi.waitFor(() => expect(s.signIns).toHaveLength(1));
    s.signIns[0]!.end(false);
    expect(await answer).toBe(
      "The sign-in didn't finish: Codex is not signed in. Nothing changed.",
    );
    expect(await s.run(addSubscription, { agent: "claude" })).toBe(
      "It was signed in already: nothing changed. Claude Code is signed in. Models: default (Claude Code picks), opus (Opus), sonnet (Sonnet).",
    );
    expect(s.signIns).toHaveLength(1);
    expect(s.lines()).toEqual([]);
  });

  it("#4093: add_subscription refuses an agent it can't sign in, in fixed sentences", async () => {
    const s = await settings();
    expect(await s.run(addSubscription, { agent: "copilot" })).toEqual({
      refused: NOT_OFFERED_LINE,
    });
    expect(await s.run(addSubscription, { agent: "opencode" })).toEqual({
      refused: SUBSCRIPTION_REFUSALS.agentOwnSignIn,
    });
    const none = s.context(undefined, false);
    for (const tool of SETTINGS_TOOLS) {
      expect(
        await s.run(tool, { agent: "codex", subscription: "codex", model: "default" }, none),
      ).toEqual({ refused: SUBSCRIPTION_REFUSALS.noPrograms });
    }
    expect(s.signIns).toEqual([]);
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
        "answer until it is: add_subscription signs it in.",
    );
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
        payload: { taskId: s.taskId, subscriptionId: "claude", check: "models" },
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
  });
});

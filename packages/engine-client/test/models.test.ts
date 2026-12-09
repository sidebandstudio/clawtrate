// Models on the engine: each agent's list folded into the accounts, a task's own model, a bot's
// fast mode, Refresh and a turn the agent refused to run on its model, against a real engine in
// this process.
import type { AgentLook, AgentModel } from "@clawtrate/agents";
import type { ClawtrateState, Transcript } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { LOOK_AGAIN_MS } from "../../engine/src/agents/setup.ts";
import { MODEL_REFUSED_LINE } from "../../engine/src/turns/runner.ts";
import { NO_FAST } from "../src/commands/models.ts";
import { bot, engine, peer, stamp, until } from "./engine.ts";

const LISTED: AgentModel[] = [
  {
    id: "gpt-a",
    name: "GPT A",
    isDefault: true,
    efforts: ["low", "high"],
    defaultEffort: "high",
    fast: true,
  },
  { id: "gpt-b", name: "GPT B", isDefault: false, efforts: [], fast: false },
];

const listing = (models?: AgentModel[]) => ({
  look: async (): Promise<AgentLook> => ({
    found: true,
    signedIn: true,
    ...(models ? { models } : {}),
  }),
});

const codexModels = (state: ClawtrateState) =>
  state.accounts.models.filter((each) => each.provider === "codex");

const replied = (transcript: Transcript | undefined, text: string) =>
  transcript?.items.some(
    (item) =>
      item.role === "assistant" && item.blocks[0]?.kind === "text" && item.blocks[0].text === text,
  ) === true;

describe("models on the engine", () => {
  it("folds an agent's listed models into its accounts, its default first", async () => {
    const { address } = await engine([], listing(LISTED));
    const me = await peer(address);
    await until(me.client, (state) => codexModels(state).length === 3);
    expect(codexModels(me.client.state)).toEqual([
      {
        provider: "codex",
        id: "default",
        name: "Codex's default",
        available: true,
        levels: ["low", "high"],
        defaultLevel: "high",
        supportsFast: true,
        // The model the agent marks as its default, named under its default's row.
        today: "GPT A",
      },
      {
        provider: "codex",
        id: "gpt-a",
        name: "GPT A",
        available: true,
        levels: ["low", "high"],
        defaultLevel: "high",
        supportsFast: true,
      },
      {
        provider: "codex",
        id: "gpt-b",
        name: "GPT B",
        available: true,
        levels: [],
        defaultLevel: null,
        supportsFast: false,
      },
    ]);
  });

  it("names no model under the default of an agent that marks none", async () => {
    const unmarked = LISTED.map((each) => ({ ...each, isDefault: false }));
    const { address } = await engine([], listing(unmarked));
    const me = await peer(address);
    await until(me.client, (state) => codexModels(state).length === 3);
    expect(codexModels(me.client.state)[0]).toEqual({
      provider: "codex",
      id: "default",
      name: "Codex's default",
      available: true,
      levels: [],
      defaultLevel: null,
      supportsFast: false,
    });
  });

  it("keeps the one default entry for an agent that lists none", async () => {
    const { address } = await engine([], listing());
    const me = await peer(address);
    await until(me.client, (state) => state.accounts.status === "ready");
    expect(codexModels(me.client.state)).toEqual([
      {
        provider: "codex",
        id: "default",
        name: "Codex's default",
        available: true,
        levels: [],
        defaultLevel: null,
        supportsFast: false,
      },
    ]);
  });

  it("keeps the same objects through a shell that changes no list", async () => {
    const { address } = await engine([[{ type: "say", pieces: ["One"] }]], listing(LISTED));
    const me = await peer(address);
    await until(me.client, (state) => codexModels(state).length === 3);
    const botId = await bot(me);
    const main = await until(me.client, (state) => state.tasksByBot[botId]?.[0]);
    const { models, bindings } = me.client.state.accounts;

    const { key } = await me.apply({ type: "createTask", botId, text: "Hi", label: "Garden" });
    await until(me.client, (state) => state.tasksByBot[botId]?.some((each) => each.key === key));
    expect(me.client.state.accounts.models).toBe(models);
    expect(me.client.state.accounts.bindings).toBe(bindings);
    expect(me.client.state.tasksByBot[botId]?.find((each) => each.key === main.key)).toBe(main);
  });

  it("changes a task's model from its next turn, and the bot's own puts back null", async () => {
    const { address, agent } = await engine(
      [[{ type: "say", pieces: ["One"] }], [{ type: "say", pieces: ["Two"] }]],
      listing(LISTED),
    );
    const me = await peer(address);
    await until(me.client, (state) => codexModels(state).length === 3);
    const botId = await bot(me);
    const { key } = await me.apply({ type: "createTask", botId, text: "Hi", label: "Garden" });
    await me.apply({ type: "openSession", key });
    await until(me.client, (state) => replied(state.transcripts[key], "One"));
    const task = { key, botId, sessionId: key };
    const row = () => me.client.state.tasksByBot[botId]?.find((each) => each.key === key);

    const listed = await me.apply({ type: "listTaskModels", task, stamp: stamp(me.client) });
    expect(listed.status === "ready" && listed.models.map((each) => each.id)).toEqual([
      "default",
      "gpt-a",
      "gpt-b",
    ]);
    expect(row()).toMatchObject({ inheritedModel: "codex/default", fast: { mode: false } });
    expect(row()?.modelOverride).toBeUndefined();

    const patch = { model: "codex/gpt-b" };
    const receipt = await me.apply({ type: "setTaskModel", task, stamp: stamp(me.client), patch });
    expect(receipt).toMatchObject({ patch, previousEffort: null });
    expect(row()?.modelOverride).toBe("codex/gpt-b");
    expect(agent.started.map((turn) => turn.choice?.model)).toEqual([undefined]);

    await me.apply({ type: "sendMessage", key, text: "Again", mode: "auto", attachmentIds: [] });
    await until(me.client, (state) => replied(state.transcripts[key], "Two"));
    expect(agent.started.map((turn) => turn.choice?.model)).toEqual([undefined, "gpt-b"]);

    // The bot runs on its agent's default: choosing that is the bot's own again.
    await me.apply({
      type: "setTaskModel",
      task,
      stamp: stamp(me.client),
      patch: { model: "codex/default" },
    });
    expect(row()?.modelOverride).toBeUndefined();
    expect(row()?.inheritedModel).toBe("codex/default");
  });

  it("turns a bot's fast mode on, in the bot and its binding", async () => {
    const { address } = await engine([], listing(LISTED));
    const me = await peer(address);
    const botId = await bot(me);
    const binding = () => me.client.state.accounts.bindings.find((each) => each.botId === botId);
    expect(binding()?.fast).toBe(false);

    await me.apply({ type: "setBotFastMode", botId, on: true, stamp: stamp(me.client) });
    await until(me.client, () => me.client.bot(botId)?.fast === true && binding()?.fast === true);
  });

  it("writes only the model when a bot or a task changes it; fast on only where it runs", async () => {
    const { address } = await engine([], listing(LISTED));
    const me = await peer(address);
    await until(me.client, (state) => codexModels(state).length === 3);
    const botId = await bot(me);
    const { key } = await me.apply({ type: "createTask", botId, text: "Hi", label: "Garden" });
    const task = { key, botId, sessionId: key };
    const row = () => me.client.state.tasksByBot[botId]?.find((each) => each.key === key);
    await me.apply({ type: "setBotFastMode", botId, on: true, stamp: stamp(me.client) });
    await me.apply({
      type: "setTaskModel",
      task,
      stamp: stamp(me.client),
      patch: { fastMode: true },
    });

    // Onto a model that can't run fast: no fast in what goes.
    const sent = (kind: string) =>
      me.sockets
        .flatMap((socket) => socket.sent)
        .filter((frame) => frame.kind === kind)
        .map((frame) => frame.payload as Record<string, unknown>);
    const before = { bot: sent("bot.update").length, task: sent("task.model.set").length };
    await me.apply({
      type: "setBotModel",
      botId,
      model: "gpt-b",
      effort: null,
      stamp: stamp(me.client),
    });
    const patch = { model: "codex/gpt-b" };
    await me.apply({ type: "setTaskModel", task, stamp: stamp(me.client), patch });
    expect(sent("bot.update").slice(before.bot)).toEqual([{ botId, model: "gpt-b", effort: null }]);
    expect(sent("task.model.set").slice(before.task)).toEqual([{ taskId: key, model: "gpt-b" }]);

    await until(me.client, () => me.client.bot(botId)?.model === "gpt-b");
    expect(me.client.bot(botId)?.fast).toBe(true);
    expect(row()).toMatchObject({ modelOverride: "codex/gpt-b", fast: { mode: true, own: true } });

    // Back to the bot's model alone: the task's own effort stays.
    await me.apply({
      type: "setTaskModel",
      task,
      stamp: stamp(me.client),
      patch: { thinkingLevel: "low" },
    });
    const mark = sent("task.model.set").length;
    await me.apply({ type: "setTaskModel", task, stamp: stamp(me.client), patch: { model: null } });
    expect(sent("task.model.set").slice(mark)).toEqual([{ taskId: key, model: null }]);
    expect(row()?.modelOverride).toBeUndefined();
    expect(row()?.effort).toBe("low");

    // Fast mode on for a bot whose model can't run fast is refused, and nothing goes; off goes.
    const updates = sent("bot.update").length;
    await expect(
      me.apply({ type: "setBotFastMode", botId, on: true, stamp: stamp(me.client) }),
    ).rejects.toThrow(NO_FAST);
    expect(sent("bot.update").length).toBe(updates);
    await me.apply({ type: "setBotFastMode", botId, on: false, stamp: stamp(me.client) });
    expect(sent("bot.update").slice(updates)).toEqual([{ botId, fast: false }]);
  });

  it("refreshes an agent's models with a look, and says what it found", async () => {
    let models = LISTED.slice(0, 1);
    const { address, clock } = await engine([], {
      look: async () => ({ found: true, signedIn: true, models }),
    });
    const me = await peer(address);
    await until(me.client, (state) => codexModels(state).length === 2);

    models = LISTED;
    clock.advance(LOOK_AGAIN_MS);
    const found = await me.apply({
      type: "refreshModels",
      provider: "codex",
      stamp: stamp(me.client),
    });
    expect(me.sockets[0]?.sent.some((frame) => frame.kind === "agents.look")).toBe(true);
    expect(found).toMatchObject({ status: "done", added: ["GPT B"], addedCount: 1, removed: [] });
    await until(me.client, (state) => codexModels(state).length === 3);
  });

  it("shows the engine's words for a turn the agent would not run on its model", async () => {
    const { address } = await engine([
      [{ type: "end", outcome: "failed", failure: { kind: "model_refused" } }],
    ]);
    const me = await peer(address);
    const botId = await bot(me);
    const { key } = await me.apply({ type: "createTask", botId, text: "Hi", label: "Garden" });
    await me.apply({ type: "openSession", key });
    const run = await until(me.client, (state) =>
      state.transcripts[key]?.runs.find((each) => each.state === "failed"),
    );
    expect(run.error).toEqual({ message: MODEL_REFUSED_LINE, kind: "model-refused" });
  });
});

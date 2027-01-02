// Models on the engine: each agent's list folded into the accounts, a task's own model, a bot's
// fast mode, Refresh and a turn the agent refused to run on its model, against a real engine in
// this process.
import { realpathSync } from "node:fs";
import { join } from "node:path";
import type { AgentLook, AgentModel, LookInput } from "@clawtrate/agents";
import {
  CHANGED_WHILE_CHOOSING,
  NO_FAST_MODE,
  withModelsOf,
  type ClawtrateState,
  type Transcript,
} from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { LOOK_AGAIN_MS } from "../../engine/src/agents/setup.ts";
import { MODEL_REFUSED_LINE } from "../../engine/src/turns/runner.ts";
import { tempDir } from "../../../test/temp-dir.ts";
import { machineCatalog } from "../src/fold/accounts.ts";
import { accountIdOf } from "../src/index.ts";
import { bot, engine, peer, stamp, until, type Peer } from "./engine.ts";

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
  it("#7125: the catalog carries each reported price and leaves an older engine's price absent", () => {
    const model = {
      id: "opencode/demo",
      name: "Demo",
      isDefault: false,
      efforts: [],
      defaultEffort: null,
      fast: false,
    };
    const rows = machineCatalog([
      {
        agent: "opencode",
        models: [
          { ...model, price: "free" },
          { ...model, id: "opencode/paid", price: "paid" },
          { ...model, id: "opencode/unsaid", price: "unknown" },
          { ...model, id: "opencode/older" },
        ],
      },
    ]);
    expect(rows.map((each) => each.price)).toEqual([
      undefined,
      "free",
      "paid",
      "unknown",
      undefined,
    ]);
  });

  it("folds an agent's listed models into its accounts, its default first", async () => {
    const { address } = await engine([], listing(LISTED));
    const me = await peer(address);
    await until(me.client, (state) => codexModels(state).length === 3);
    expect(codexModels(me.client.state)).toEqual([
      {
        provider: "codex",
        id: "default",
        name: "Codex picks",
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

  it("#5402: gives a free model the line to read before it is chosen, and no other", async () => {
    const free = { ...LISTED[1]!, id: "gpt-c", name: "GPT C", free: true };
    const { address } = await engine([], listing([...LISTED, free]));
    const me = await peer(address);
    await until(me.client, (state) => codexModels(state).length === 4);
    expect(codexModels(me.client.state).map((each) => each.note)).toEqual([
      undefined,
      undefined,
      undefined,
      "Free. Its maker may use your chats.",
    ]);
  });

  it("#5402: says so of the agent's own pick too, when that is a free model, whichever it is today", async () => {
    const free = { ...LISTED[0]!, free: true };
    const { address } = await engine([], listing([free]));
    const me = await peer(address);
    await until(me.client, (state) => codexModels(state).length === 2);
    expect(codexModels(me.client.state)[0]).toMatchObject({
      id: "default",
      today: "GPT A",
      note: "Free. The model's maker may use your chats.",
    });
  });

  it("names no model under the default of an agent that marks none", async () => {
    const unmarked = LISTED.map((each) => ({ ...each, isDefault: false }));
    const { address } = await engine([], listing(unmarked));
    const me = await peer(address);
    await until(me.client, (state) => codexModels(state).length === 3);
    expect(codexModels(me.client.state)[0]).toEqual({
      provider: "codex",
      id: "default",
      name: "Codex picks",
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
        name: "Codex picks",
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

  it("F-044: changes the next turn's request without inventing a report and returns to the bot's model", async () => {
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
    // The program received the second request but reported no model for either turn.
    expect(me.client.state.transcripts[key]?.runs.map((run) => run.model)).toEqual([null, null]);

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

  it("#6788: each run names the model it was started with, a message's that waited while the model changed too, also after a restart", async () => {
    const home = join(tempDir("asked-model-"), "home");
    const hold = { type: "ask", id: "go", kind: "question", prompt: "Go on?" } as const;
    const say = (text: string) => [{ type: "say", pieces: [text] }] as const;
    const first = await engine([[hold, ...say("One")], say("Two"), say("Three")], {
      ...{ ...listing(LISTED), home },
    });
    const me = await peer(first.address);
    await until(me.client, (state) => codexModels(state).length === 3);
    const botId = await bot(me);
    const { key } = await me.apply({ type: "createTask", botId, text: "Hi", label: "Garden" });
    await me.apply({ type: "openSession", key });
    const question = await until(me.client, (state) => state.transcripts[key]?.questions[0]);
    const choose = (model: string) =>
      me.apply({
        ...{ type: "setTaskModel", task: { key, botId, sessionId: key } },
        ...{ stamp: stamp(me.client), patch: { model } },
      });
    const send = (text: string, mode: "auto" | "queue") =>
      me.apply({ type: "sendMessage", key, text, mode, attachmentIds: [] });
    // Sent for one model, and waiting as another is chosen.
    await choose("codex/gpt-a");
    await send("Second", "queue");
    await choose("codex/gpt-b");
    const answers = { answer: ["Yes"] };
    await me.apply({ type: "answerQuestion", key, questionId: question.id, answers });
    await until(me.client, (state) => replied(state.transcripts[key], "Two"));
    await send("Third", "auto");
    await until(me.client, (state) => replied(state.transcripts[key], "Three"));
    await choose("codex/gpt-a");

    // What the agent was really given, run by run. The first asked for its own default: none named.
    const given = first.agent.started.map((turn) => turn.choice?.model);
    expect([given[0], given[2]]).toEqual([undefined, "gpt-b"]);
    const shown = given.map((model) =>
      model === undefined ? undefined : { model, unrecorded: true },
    );
    const runs = (peer: Peer) => peer.client.state.transcripts[key]?.runs ?? [];
    await until(me.client, () => runs(me).length === 3 && runs(me)[2]!.state === "completed");
    expect(runs(me).map((run) => run.asked)).toEqual(shown);
    // Asked for is never told as what it ran on.
    expect(runs(me).map((run) => run.model)).toEqual([null, null, null]);

    await first.close();
    const again = await engine([], { ...listing(LISTED), home });
    const later = await peer(again.address);
    await until(later.client, (state) => state.tasksByBot[botId]?.some((each) => each.key === key));
    await later.apply({ type: "openSession", key });
    await until(later.client, () => runs(later).length === 3);
    expect(runs(later).map((run) => run.asked)).toEqual(shown);
    expect(runs(later).map((run) => run.model)).toEqual([null, null, null]);
  });

  it("#6788: a reported model stands as before, beside the one asked for only where they differ, also after a restart", async () => {
    // One with its maker is kept only as the agent's own list has it: another counts as none.
    const listed = [...LISTED, { ...LISTED[1]!, id: "maker/gpt-c", name: "GPT C" }];
    for (const [choice, reported, model, asked] of [
      ["gpt-b", "gpt-b", "gpt-b", undefined],
      ["gpt-b", "gpt-b-2026", "gpt-b-2026", { model: "gpt-b" }],
      ["maker/gpt-c", "maker/gpt-c", "maker/gpt-c", undefined],
      ["gpt-b", "maker/gpt-c", "maker/gpt-c", { model: "gpt-b" }],
      ["maker/gpt-c", "folder/gpt-c", null, { model: "maker/gpt-c", unrecorded: true }],
    ] as const) {
      const home = join(tempDir("reported-model-"), "home");
      const first = await engine([[{ type: "say", pieces: ["One"] }]], {
        ...{ ...listing(listed), home, agent: { sessionId: "s-1", ran: { model: reported } } },
      });
      const me = await peer(first.address);
      await until(me.client, (state) => codexModels(state).length === 4);
      const botId = await bot(me);
      const key = me.client.state.tasksByBot[botId]![0]!.key;
      await me.apply({ type: "openSession", key });
      const task = { key, botId, sessionId: key };
      const patch = { model: `codex/${choice}` };
      await me.apply({ type: "setTaskModel", task, stamp: stamp(me.client), patch });
      await me.apply({ type: "sendMessage", key, text: "Go", mode: "auto", attachmentIds: [] });
      const run = (from: Peer) => from.client.state.transcripts[key]?.runs[0];
      await until(me.client, () => run(me)?.state === "completed");
      expect([run(me)!.model, run(me)!.asked]).toEqual([model, asked]);
      await first.close();
      const later = await peer((await engine([], { ...listing(listed), home })).address);
      await until(later.client, (state) => state.tasksByBot[botId]?.length === 1);
      await later.apply({ type: "openSession", key });
      await until(later.client, () => run(later) !== undefined);
      expect([run(later)!.model, run(later)!.asked]).toEqual([model, asked]);
    }
  });

  it("#7184: a stale Codex picks leaves the task's model alone but the bot's own still works", async () => {
    const { address } = await engine([], listing(LISTED));
    const me = await peer(address);
    const botId = await bot(me);
    const { key } = await me.apply({ type: "createTask", botId, text: "Hi", label: "Garden" });
    const task = { key, botId, sessionId: key };
    const choose = (model: string | null) =>
      me.apply({ type: "setTaskModel", task, stamp: stamp(me.client), patch: { model } });
    const row = () => me.client.state.tasksByBot[botId]?.find((each) => each.key === key);
    await choose("codex/gpt-a");
    const other = await peer(address);
    await until(other.client, () => other.client.bot(botId) !== undefined);
    await other.apply({
      type: "setBotModel",
      botId,
      model: "gpt-b",
      effort: null,
      stamp: stamp(other.client),
    });
    await until(me.client, () => row()?.inheritedModel === "codex/gpt-b");
    await expect(choose("codex/default")).rejects.toThrow(CHANGED_WHILE_CHOOSING);
    expect(row()?.modelOverride).toBe("codex/gpt-a");
    await choose(null);
    expect(row()?.modelOverride).toBeUndefined();
    expect(row()?.inheritedModel).toBe("codex/gpt-b");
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
    expect(sent("bot.update").slice(before.bot)).toEqual([{ botId, model: "gpt-b" }]);
    expect(sent("task.model.set").slice(before.task)).toEqual([{ taskId: key, model: null }]);

    await until(me.client, () => me.client.bot(botId)?.model === "gpt-b");
    expect(me.client.bot(botId)?.fast).toBe(true);
    expect(row()).toMatchObject({ inheritedModel: "codex/gpt-b", fast: { mode: true, own: true } });
    expect(row()?.modelOverride).toBeUndefined();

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
    ).rejects.toThrow(NO_FAST_MODE);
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
    expect(run.error).toEqual({
      message: MODEL_REFUSED_LINE,
      kind: "model-refused",
      subscription: "codex",
    });
  });

  describe("on a named subscription", () => {
    /** Its own list: a default that can't run fast, where the agent's can. */
    const OWN: AgentModel[] = [
      { id: "gpt-c", name: "GPT C", isDefault: true, efforts: [], fast: false },
    ];
    const ownHome = realpathSync(tempDir("engine-client-own-"));
    const bareHome = realpathSync(tempDir("engine-client-bare-"));
    /** The subscription at `ownHome` lists its own models; every other look lists the agent's. */
    const look = async ({ home }: LookInput): Promise<AgentLook> => ({
      found: true,
      signedIn: true,
      ...(home === bareHome ? {} : { models: home === ownHome ? OWN : LISTED }),
    });

    /** A subscription at `home`, looked at, once the shell carries its look: its account id. */
    async function subscription(me: Peer, name: string, home: string, listed: boolean) {
      const { made } = await me.client.command("subscription.add", { agent: "codex", name, home });
      const id = made[0]!;
      await me.client.call("agents.look", { subscription: id });
      // The state leaves out a list that is its agent's too: the shell itself says it came.
      await new Promise<void>((resolve) => {
        const check = () => {
          const row = me.client.subscriptions()?.find((each) => each.id === id);
          if (row === undefined || row.modelsListed !== listed) return;
          stop();
          resolve();
        };
        const stop = me.client.onShell(check);
        check();
      });
      return accountIdOf({ agent: "codex", id });
    }

    const botOn = async (me: Peer, name: string, account: string | null) => {
      const made = await me.apply({
        type: "createBot",
        name,
        avatar: null,
        account,
        provider: "codex",
        model: "",
        effort: null,
        job: "Helps.",
        stamp: stamp(me.client),
      });
      return made.botId;
    };

    it("F-775: gives the designer only the named lists a subscription has supplied", async () => {
      const { address } = await engine([], {
        look,
        agent: { askOnce: async () => ({ answer: "Amber" }) },
      });
      const me = await peer(address);
      await until(me.client, (state) => codexModels(state).length === 3);
      const own = await subscription(me, "Work", ownHome, true);
      const bare = await subscription(me, "Home", bareHome, false);
      const { subscriptions, ownModels } = await me.apply({ type: "listAskableSubscriptions" });
      const idOf = (account: string) =>
        me.client.state.accounts.accounts.find((each) => each.id === account)!.subscription!;
      expect(subscriptions).toEqual(expect.arrayContaining(["codex", idOf(own), idOf(bare)]));
      expect(Object.keys(ownModels!)).toEqual([idOf(own)]);
      expect(ownModels![idOf(own)]).toMatchObject([{ id: "default" }, { id: "gpt-c", levels: [] }]);
    });

    it("#4240: its account carries its own list where that isn't its agent's, and Refresh asks its own program", async () => {
      let own = OWN;
      const { address, clock } = await engine([], {
        look: async (input) => ({
          ...(await look(input)),
          ...(input.home === ownHome && { models: own }),
        }),
      });
      const me = await peer(address);
      await until(me.client, (state) => codexModels(state).length === 3);
      const work = await subscription(me, "Work", ownHome, true);
      const bare = await subscription(me, "Home", bareHome, false);
      // One whose program lists what its agent's does.
      const sameHome = realpathSync(tempDir("engine-client-same-"));
      const same = await subscription(me, "Same", sameHome, true);
      const names = (account: string) =>
        withModelsOf(me.client.state.accounts, account)
          .models.filter((each) => each.provider === "codex")
          .map((each) => each.today ?? each.name);
      expect(names(work)).toEqual(["GPT C", "GPT C"]);
      const agents = ["GPT A", "GPT A", "GPT B"];
      for (const account of [bare, same, "codex:codex"]) {
        expect(names(account)).toEqual(agents);
        const row = me.client.state.accounts.accounts.find((each) => each.id === account);
        expect(row).toBeDefined();
        expect(row).not.toHaveProperty("models");
      }

      own = [...OWN, { id: "gpt-d", name: "GPT D", isDefault: false, efforts: [], fast: false }];
      clock.advance(LOOK_AGAIN_MS);
      const found = await me.apply({
        type: "refreshModels",
        provider: "codex",
        account: work,
        stamp: stamp(me.client),
      });
      expect(found).toMatchObject({ added: ["GPT D"], removed: [] });
      await until(me.client, () => names(work).length === 3);
      expect(names("codex:codex")).toEqual(agents);
    });

    it("gives a bot's fast check and its task's models from its own list, else its agent's", async () => {
      const { address } = await engine([[{ type: "say", pieces: ["One"] }]], { look });
      const me = await peer(address);
      await until(me.client, (state) => codexModels(state).length === 3);
      const { models } = me.client.state.accounts;
      const own = await subscription(me, "Work", ownHome, true);
      const bare = await subscription(me, "Home", bareHome, false);
      const onOwn = await botOn(me, "Ada", own);
      const onBare = await botOn(me, "Marlow", bare);
      const onDefault = await botOn(me, "Juno", null);

      // The accounts keep one list an agent, the same object through the subscriptions' looks.
      expect(me.client.state.accounts.models).toBe(models);

      const taskModels = async (botId: string) => {
        const { key } = await me.apply({ type: "createTask", botId, text: "Hi", label: null });
        const task = { key, botId, sessionId: key };
        const listed = await me.apply({ type: "listTaskModels", task, stamp: stamp(me.client) });
        return listed.status === "ready" ? listed.models.map((each) => each.id) : null;
      };
      expect(await taskModels(onOwn)).toEqual(["default", "gpt-c"]);
      expect(await taskModels(onBare)).toEqual(["default", "gpt-a", "gpt-b"]);
      expect(await taskModels(onDefault)).toEqual(["default", "gpt-a", "gpt-b"]);

      // Its own default can't run fast, though its agent's can.
      const fast = (botId: string) =>
        me.apply({ type: "setBotFastMode", botId, on: true, stamp: stamp(me.client) });
      await expect(fast(onOwn)).rejects.toThrow(NO_FAST_MODE);
      await fast(onBare);
      await until(me.client, () => me.client.bot(onBare)?.fast === true);
    });
  });
});

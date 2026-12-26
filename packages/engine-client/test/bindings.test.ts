// Each bot's account binding on the engine: the account of its subscription and its model, as Settings
// reads them, against a real engine in this process.
import { realpathSync } from "node:fs";
import { ScriptedAgent, type AgentLook, type AgentModel, type ScriptStep } from "@clawtrate/agents";
import { CHANGED_WHILE_CHOOSING, type BotBinding, type ClawtrateState } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { accountIdOf, DEFAULT_MODEL } from "../src/index.ts";
import { bot, connected, engine, peer, stamp, until, type Peer } from "./engine.ts";

const bindingOf = (state: ClawtrateState, botId: string) =>
  state.accounts.bindings.find((each) => each.botId === botId);

/** Resolves with the bot's binding once `done` holds of it. */
const bindingWhen = (me: Peer, botId: string, done: (binding: BotBinding) => boolean) =>
  until(me.client, (state) => {
    const binding = bindingOf(state, botId);
    return binding !== undefined && done(binding) && binding;
  });

/** A subscription on `codex` added to the engine, as its account id. */
async function workAccount(me: Peer): Promise<string> {
  // A write goes only on a connection the engine has let in.
  await connected(me.client);
  const { made } = await me.client.command("subscription.add", {
    agent: "codex",
    name: "Work",
    home: realpathSync(tempDir("engine-client-codex-")),
  });
  const id = accountIdOf({ agent: "codex", id: made[0]! });
  await until(me.client, (state) => state.accounts.accounts.some((each) => each.id === id));
  return id;
}

describe("bots' account bindings on the engine", () => {
  it("binds a new bot to its agent's default account with the default model", async () => {
    const { address } = await engine([]);
    const me = await peer(address);
    const botId = await bot(me);
    const binding = await bindingWhen(me, botId, () => true);
    expect(binding).toMatchObject({
      botId,
      provider: "codex",
      account: "codex:codex",
      model: DEFAULT_MODEL,
      mode: "account",
      accountMissing: false,
      effort: null,
      order: null,
    });
  });

  it("binds a bot made on an added subscription to that account", async () => {
    const { address } = await engine([]);
    const me = await peer(address);
    const work = await workAccount(me);
    const { botId } = await me.apply({
      type: "createBot",
      name: "Ada",
      avatar: null,
      account: work,
      provider: "codex",
      model: DEFAULT_MODEL,
      effort: null,
      job: "Helps with the garden.",
      stamp: stamp(me.client),
    });
    const binding = await bindingWhen(me, botId, () => true);
    expect(binding).toMatchObject({ account: work, model: DEFAULT_MODEL, accountMissing: false });
  });

  it("moves the binding to the account Change account chose once the shell has it", async () => {
    const { address } = await engine([]);
    const me = await peer(address);
    const work = await workAccount(me);
    const botId = await bot(me);
    await bindingWhen(me, botId, (binding) => binding.account === "codex:codex");
    await me.apply({
      type: "changeBotAccount",
      botId,
      account: work,
      provider: "codex",
      model: DEFAULT_MODEL,
      effort: null,
      stamp: stamp(me.client),
    });
    const moved = await bindingWhen(me, botId, (binding) => binding.account === work);
    expect(moved).toMatchObject({ provider: "codex", model: DEFAULT_MODEL, mode: "account" });
  });

  it("#5819: Runs on on the iPhone, with one computer: the bot's next task runs on the subscription chosen, and a run under way finishes on the one it began on", async () => {
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const homes: (string | undefined)[] = [];
    const say: ScriptStep = { type: "say", pieces: ["Done."] };
    // Only the first session pauses, so the move comes while its run is under way.
    const codex = Object.assign(new ScriptedAgent({ turns: [] }), {
      look: async (): Promise<AgentLook> => ({ found: true, signedIn: true }),
      openSession: (input?: Parameters<ScriptedAgent["openSession"]>[0]) => {
        homes.push(input?.home);
        const turns = homes.length === 1 ? [[{ type: "pause", ms: 1 } as const, say]] : [[say]];
        return new ScriptedAgent({ turns, clock: { sleep: () => held } }).openSession(input);
      },
    });
    const { address } = await engine([], { agents: new Map([["codex", codex]]) });
    const me = await peer(address);
    const work = await workAccount(me);
    const botId = await bot(me);
    const binding = await bindingWhen(me, botId, () => true);
    // Nothing has looked at Work's sign-in: the change doesn't wait for a look.
    const workId = await until(me.client, (state) => {
      const found = state.accounts.accounts.find((each) => each.id === work);
      return found?.ownSignIn === "unchecked" && found.subscription;
    });
    const run = async (label: string) => {
      const { key } = await me.apply({ type: "createTask", botId, text: label, label });
      await me.apply({ type: "openSession", key });
      return key;
    };
    const turn = (key: string) => me.client.record(key)?.turns[0];

    const first = await run("Plan");
    await until(me.client, () => turn(first)?.status === "running");
    // What the iPhone's Runs on sends for the same agent, as the Mac's does.
    await me.apply({
      type: "changeBotAccount",
      botId,
      account: work,
      provider: "codex",
      model: binding.model ?? "",
      effort: binding.effort,
      stamp: stamp(me.client),
    });
    await bindingWhen(me, botId, (binding) => binding.account === work);
    expect(turn(first)).toMatchObject({ status: "running", subscriptionId: "codex" });
    release();
    await until(me.client, () => turn(first)?.status === "finished");
    expect(turn(first)).toMatchObject({ subscriptionId: "codex" });

    const next = await run("Water");
    await until(me.client, () => turn(next)?.status === "finished");
    expect(turn(next)).toMatchObject({ subscriptionId: workId });
    // The agent's program was started for the default, then in the chosen subscription's folder.
    expect(homes).toEqual([undefined, expect.any(String)]);
  });

  it("#5918: a change of subscription within a program also invalidates an old model press", async () => {
    const { address } = await engine([]);
    const me = await peer(address);
    const botId = await bot(me);
    const work = await workAccount(me);
    const runsOnWas = { provider: "codex", account: "codex:codex" };
    const source = { agent: "codex", subscription: "codex" };
    const shown = { botId, runsOnWas, stamp: stamp(me.client) };
    await me.apply({
      ...shown,
      type: "changeBotAccount",
      provider: "codex",
      account: work,
      model: DEFAULT_MODEL,
      effort: null,
    });
    await bindingWhen(me, botId, (each) => each.account === work);
    await expect(
      me.apply({ ...shown, type: "setBotModel", model: "small", effort: null }),
    ).rejects.toThrow(CHANGED_WHILE_CHOOSING);
    await expect(
      me.client.command("bot.update", { botId, model: "small", runsOnWas: source }),
    ).rejects.toThrow(CHANGED_WHILE_CHOOSING);
    expect(me.client.bot(botId)?.model).toBeNull();
  });

  it("#5918: a new app can switch on an older engine without sending or promising a chat reset", async () => {
    const { address } = await engine([]);
    const me = await peer(address, {
      reshape(frame) {
        if (frame.t === "welcome") delete frame.programChanges;
        if (frame.t === "shell" && Array.isArray(frame.bots)) {
          for (const bot of frame.bots as Record<string, unknown>[]) {
            delete bot.taskChoices;
            delete bot.tasksAtReset;
          }
        }
      },
    });
    const botId = await bot(me);
    await bindingWhen(me, botId, (each) => each.provider === "codex");
    expect(me.client.state.bots.find((bot) => bot.id === botId)).not.toHaveProperty("taskChoices");
    await me.apply({
      type: "changeBotAccount",
      botId,
      account: "claude:claude",
      provider: "claude",
      runsOnWas: { provider: "codex", account: "codex:codex" },
      model: DEFAULT_MODEL,
      effort: null,
      stamp: stamp(me.client),
    });
    const sent = me.sockets
      .flatMap((socket) => socket.sent)
      .find((frame) => frame.kind === "bot.update");
    expect(sent?.payload).toEqual({
      botId,
      agent: "claude",
      subscription: "claude",
      model: null,
      effort: null,
    });
    await bindingWhen(me, botId, (each) => each.provider === "claude");
  });

  it("#5968: Runs on switches only once the destination has a model", async () => {
    const own = {
      id: "bravo/large",
      name: "Bravo Large",
      isDefault: true,
      efforts: [],
      fast: false,
    };
    const moved = async (models: AgentModel[] | undefined) => {
      const look = async (): Promise<AgentLook> => ({
        found: true,
        signedIn: true,
        ...(models && { models }),
      });
      const { address } = await engine([], {
        agents: new Map([
          ["codex", new ScriptedAgent({ turns: [] })],
          ["opencode", Object.assign(new ScriptedAgent({ turns: [] }), { look })],
        ]),
      });
      const me = await peer(address);
      const botId = await bot(me);
      const ready = (state: ClawtrateState) =>
        state.engineAgents?.some((each) => each.agent === "opencode" && each.state === "ready") &&
        (models === undefined || state.accounts.models.some((each) => each.id === own.id));
      await until(me.client, ready);
      const move = me.apply({
        type: "changeBotAccount",
        botId,
        account: "opencode:opencode",
        provider: "opencode",
        runsOnWas: {
          provider: "codex",
          account: "codex:codex",
          taskChoices: { total: 0, effortOnly: 0, mark: "" },
          tasksAtReset: 0,
        },
        model: DEFAULT_MODEL,
        effort: null,
        stamp: stamp(me.client),
      });
      if (models === undefined) {
        await expect(move).rejects.toThrow(
          "OpenCode needs a model before Ada can switch. Try again once its models have loaded.",
        );
        return bindingOf(me.client.state, botId);
      }
      await move;
      return bindingWhen(me, botId, (binding) => binding.provider === "opencode");
    };
    expect(await moved([own])).toMatchObject({ model: own.id, modelChoice: "made" });
    expect(await moved(undefined)).toMatchObject({ provider: "codex", model: DEFAULT_MODEL });
  });

  it("gives the binding the model set for the bot", async () => {
    const { address } = await engine([]);
    const me = await peer(address);
    const botId = await bot(me);
    await me.apply({
      type: "setBotModel",
      botId,
      model: "gpt-5.5",
      effort: "high",
      stamp: stamp(me.client),
    });
    const binding = await bindingWhen(me, botId, (each) => each.model === "gpt-5.5");
    expect(binding).toMatchObject({ account: "codex:codex", effort: "high" });
  });

  it("keeps the bindings the same object through a shell that changes no bot", async () => {
    const { address } = await engine([]);
    const me = await peer(address);
    const botId = await bot(me);
    await bindingWhen(me, botId, () => true);
    const held = me.client.state.accounts.bindings;
    const { key } = await me.apply({ type: "createTask", botId, text: "Hi", label: "Garden" });
    await until(me.client, (state) => state.tasksByBot[botId]?.some((task) => task.key === key));
    expect(me.client.state.accounts.bindings).toBe(held);
  });
});

describe("a subscription renamed and removed from Settings › Providers", () => {
  it("renames an added one, and refuses the agent's own", async () => {
    const { address } = await engine([]);
    const me = await peer(address);
    const work = await workAccount(me);
    await me.apply({ type: "setAccountLabel", profileId: work, label: "Garden" });
    const renamed = await until(me.client, (state) =>
      state.accounts.accounts.find((each) => each.id === work && each.label === "Garden"),
    );
    expect(renamed).toMatchObject({ provider: "codex", label: "Garden" });
    await expect(
      me.apply({ type: "setAccountLabel", profileId: "codex:codex", label: "Mine" }),
    ).rejects.toThrow("The default subscription cannot be changed.");
  });

  it("refuses a rename from a page read before another device renamed it", async () => {
    const { address } = await engine([]);
    const me = await peer(address);
    const other = await peer(address);
    const work = await workAccount(me);
    await until(other.client, (state) => state.accounts.accounts.some((each) => each.id === work));
    const rename = (who: Peer, label: string, was: string) =>
      who.apply({ type: "setAccountLabel", profileId: work, label, stamp: stamp(who.client), was });
    await rename(other, "Garden", "Work");
    await until(me.client, (state) =>
      state.accounts.accounts.some((each) => each.id === work && each.label === "Garden"),
    );
    await expect(rename(me, "Attic", "Work")).rejects.toThrow(
      "It was renamed to Garden in the meantime.",
    );
    await expect(
      me.apply({
        type: "setAccountLabel",
        profileId: work,
        label: "Attic",
        stamp: { gatewayId: "another-engine", target: 0 },
        was: "Garden",
      }),
    ).rejects.toThrow(CHANGED_WHILE_CHOOSING);
    expect(me.client.state.accounts.accounts.find((each) => each.id === work)?.label).toBe(
      "Garden",
    );
  });

  it("removes one with no bot on it, and refuses while a bot runs on it", async () => {
    const { address } = await engine([]);
    const me = await peer(address);
    const work = await workAccount(me);
    const botId = await bot(me);
    await me.apply({
      type: "changeBotAccount",
      botId,
      account: work,
      provider: "codex",
      model: DEFAULT_MODEL,
      effort: null,
      stamp: stamp(me.client),
    });
    await bindingWhen(me, botId, (binding) => binding.account === work);
    const remove = () =>
      me.apply({ type: "disconnectAccount", profileId: work, stamp: stamp(me.client) });
    await expect(remove()).rejects.toThrow("Move them first.");
    await me.apply({
      type: "changeBotAccount",
      botId,
      account: "codex:codex",
      provider: "codex",
      model: DEFAULT_MODEL,
      effort: null,
      stamp: stamp(me.client),
    });
    await bindingWhen(me, botId, (binding) => binding.account === "codex:codex");
    await remove();
    await until(me.client, (state) => !state.accounts.accounts.some((each) => each.id === work));
    expect(me.client.state.accounts.accounts.map((each) => each.id)).not.toContain(work);
  });
});

describe("where new bots start, and a removal that moves its bots", () => {
  const kinds = (me: Peer, kind: string) =>
    me.sockets.flatMap((socket) => socket.sent.filter((frame) => frame.kind === kind));
  const startsHere = (state: ClawtrateState) =>
    state.accounts.accounts.filter((each) => each.startsHere).map((each) => each.id);

  it("marks the agent's own until another is chosen, chosen in one write", async () => {
    const { address } = await engine([]);
    const me = await peer(address);
    const work = await workAccount(me);
    expect(startsHere(me.client.state)).toEqual([
      "codex:codex",
      "claude:claude",
      "opencode:opencode",
      "kiro:kiro",
    ]);
    await me.apply({ type: "setNewBotsStart", profileId: work });
    await until(me.client, (state) => startsHere(state).includes(work));
    expect(startsHere(me.client.state)).toEqual([
      "claude:claude",
      "opencode:opencode",
      "kiro:kiro",
      work,
    ]);
    expect(kinds(me, "subscription.default.set")).toEqual([
      expect.objectContaining({ payload: { agent: "codex", subscription: work.slice(6) } }),
    ]);
  });

  it("moves its bots and removes it in one write, new bots back on the agent's own", async () => {
    const { address } = await engine([]);
    const me = await peer(address);
    const work = await workAccount(me);
    await me.apply({ type: "setNewBotsStart", profileId: work });
    const botId = await bot(me);
    await bindingWhen(me, botId, (binding) => binding.account === work);
    await me.apply({
      type: "disconnectAccount",
      profileId: work,
      stamp: stamp(me.client),
      moveBotsTo: "codex:codex",
    });
    await bindingWhen(me, botId, (binding) => binding.account === "codex:codex");
    await until(me.client, (state) => !state.accounts.accounts.some((each) => each.id === work));
    expect(startsHere(me.client.state)).toEqual([
      "codex:codex",
      "claude:claude",
      "opencode:opencode",
      "kiro:kiro",
    ]);
    expect(kinds(me, "subscription.remove")).toEqual([
      expect.objectContaining({
        payload: { subscriptionId: work.slice(6), moveBotsTo: "codex" },
      }),
    ]);
    expect(kinds(me, "bot.update")).toEqual([]);
  });

  it("#2990: sends the person's yes with a move to Kiro, and passes on the refusal of one without it", async () => {
    const auto = { id: "auto", name: "Auto", isDefault: true, efforts: [], fast: false };
    const look = async (): Promise<AgentLook> => ({ found: true, signedIn: true, models: [auto] });
    const kiro = new ScriptedAgent({
      turns: [],
      capabilities: { ownPermissions: true, permissionModes: [] },
    });
    const { address } = await engine([], {
      agents: new Map([
        ["codex", new ScriptedAgent({ turns: [] })],
        ["kiro", Object.assign(kiro, { look })],
      ]),
    });
    const me = await peer(address);
    const botId = await bot(me);
    await until(me.client, (state) => state.accounts.models.some((each) => each.id === auto.id));
    const move = (more: { withoutAsking?: string } = {}) =>
      me.apply({
        type: "changeBotAccount",
        ...{ botId, account: "kiro:kiro", provider: "kiro", model: DEFAULT_MODEL, effort: null },
        ...more,
        stamp: stamp(me.client),
      });
    await expect(move()).rejects.toThrow(
      "Ada asks before changes, but Kiro decides that by itself.",
    );
    await expect(move({ withoutAsking: "codex" })).rejects.toThrow("Nothing was changed.");
    await move({ withoutAsking: "kiro" });
    await bindingWhen(me, botId, (binding) => binding.provider === "kiro");
    expect(kinds(me, "bot.update").at(-1)).toMatchObject({ payload: { withoutAsking: "kiro" } });
    // The other two carry it too, each to the engine's own refusal of what isn't there.
    await expect(
      me.apply({
        ...{ type: "moveBot", botId, worksOn: "gone", account: "kiro:kiro" },
        ...{ withoutAsking: "kiro", stamp: stamp(me.client) },
      }),
    ).rejects.toThrow();
    await expect(
      me.apply({
        ...{ type: "undoRunsOn", botId, changeId: "none" },
        ...{ withoutAsking: "kiro", stamp: stamp(me.client) },
      }),
    ).rejects.toThrow();
    for (const kind of ["bot.relocate", "bot.runs-on.undo"])
      expect(kinds(me, kind)).toMatchObject([{ payload: { withoutAsking: "kiro" } }]);
  });

  it("passes on the engine's refusal", async () => {
    const { address } = await engine([]);
    const me = await peer(address);
    const work = await workAccount(me);
    await expect(
      me.apply({
        type: "disconnectAccount",
        profileId: work,
        stamp: stamp(me.client),
        moveBotsTo: "claude:claude",
      }),
    ).rejects.toThrow("Its bots can move only to another subscription of the same agent.");
    await expect(
      me.apply({
        type: "disconnectAccount",
        profileId: work,
        stamp: stamp(me.client),
        moveBotsTo: work,
      }),
    ).rejects.toThrow("Its bots can't move to the subscription being removed.");
  });
});

describe("a subscription's folder confirmed from Settings › Providers", () => {
  const kinds = (me: Peer, kind: string) =>
    me.sockets.flatMap((socket) => socket.sent.filter((frame) => frame.kind === kind));

  it("sends one subscription.home.confirm, and passes on the engine's refusal", async () => {
    const { address } = await engine([]);
    const me = await peer(address);
    const work = await workAccount(me);
    await me.apply({ type: "confirmAccountHome", profileId: work });
    expect(kinds(me, "subscription.home.confirm")).toEqual([
      expect.objectContaining({ payload: { subscriptionId: work.slice(6) } }),
    ]);
    await expect(
      me.apply({ type: "confirmAccountHome", profileId: "codex:codex" }),
    ).rejects.toThrow("The default subscription cannot be changed.");
  });
});

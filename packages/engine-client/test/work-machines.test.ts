// Settings › Computers on the engine: the computers that run its bots, as a real engine in this
// process sends them with the shell, a code for another to join, and Remove.
import { ScriptedAgent, type AgentModel } from "@clawtrate/agents";
import { ENGINE_PROTOCOL } from "@clawtrate/engine";
import { KEY_GONE, KEY_UNREADABLE } from "@clawtrate/engine/key-words";
import { initialState, MAX_MACHINE_MODELS, NO_FAST_MODE } from "@clawtrate/core";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { WebSocket } from "ws";
import { WORK_MACHINE_COMMANDS } from "../src/commands/work-machines.ts";
import { EngineRefusal, RETRY_FIRST_MS } from "../src/index.ts";
import { foldShell } from "../src/fold/shell.ts";
import { createModelsThere } from "../src/machine-models.ts";
import { bot, connected, engine, peer, stamp, until, type Peer } from "./engine.ts";

/** A computer that joins the engine at `address` with `code`, its socket open until the test ends. */
async function join(address: string, code: string) {
  const socket = new WebSocket(address);
  onTestFinished(() => socket.terminate());
  await new Promise((resolve) => socket.once("open", resolve));
  const welcome = new Promise<Record<string, unknown>>((resolve) =>
    socket.once("message", (data) => resolve(JSON.parse(String(data)))),
  );
  socket.send(
    JSON.stringify({ t: "hello", protocol: ENGINE_PROTOCOL, join: { code, name: "MacBook Air" } }),
  );
  return { socket, welcome: await welcome };
}

describe("the computers that run the engine's bots", () => {
  it("F-710 lists a computer that joined with the engine's code, and Remove ends it at once", async () => {
    const { address } = await engine([]);
    const me = await peer(address);
    await connected(me.client);
    await vi.waitFor(() => expect(me.client.state.workMachines).toEqual([]));

    const made = await me.apply({ type: "workCode" });
    expect(made).toMatchObject({
      kind: "made",
      code: expect.any(String),
      engineId: expect.any(String),
    });
    const { socket, welcome } = await join(address, made.kind === "made" ? made.code : "");
    expect(welcome).toMatchObject({ t: "welcome", scopes: ["work"] });

    await vi.waitFor(() =>
      expect(me.client.state.workMachines).toEqual([
        {
          id: expect.any(String),
          name: "MacBook Air",
          lastSeenAt: expect.any(Number),
          connected: true,
        },
      ]),
    );

    const machineId = me.client.state.workMachines![0]!.id;
    const closed = new Promise((resolve) => socket.once("close", resolve));
    expect(await me.apply({ type: "workMachineRemove", machineId })).toEqual({ kind: "removed" });
    await closed;
    await vi.waitFor(() => expect(me.client.state.workMachines).toEqual([]));
    // One that is gone already changes nothing, and says so.
    expect(await me.apply({ type: "workMachineRemove", machineId })).toEqual({ kind: "failed" });
  });

  it("#2535: an engine that runs no bots elsewhere never says it does, while a computer that joined stays listed and can be removed", async () => {
    const on = await engine([], { remoteTurns: true });
    const there = await peer(on.address);
    await vi.waitFor(() => expect(there.client.state.botsElsewhere).toBe(true));

    const { address } = await engine([]);
    const me = await peer(address);
    await connected(me.client);
    const made = await me.apply({ type: "workCode" });
    await join(address, made.kind === "made" ? made.code : "");
    await vi.waitFor(() => expect(me.client.state.workMachines).toHaveLength(1));
    expect(me.client.state).not.toHaveProperty("botsElsewhere");
    const machineId = me.client.state.workMachines![0]!.id;
    expect(await me.apply({ type: "workMachineRemove", machineId })).toEqual({ kind: "removed" });
    await vi.waitFor(() => expect(me.client.state.workMachines).toEqual([]));
  });

  it("F-710 a computer that left is listed as not connected, with when the engine last heard from it", async () => {
    const { address } = await engine([]);
    const me = await peer(address);
    await connected(me.client);
    const made = await me.apply({ type: "workCode" });
    const { socket } = await join(address, made.kind === "made" ? made.code : "");
    socket.terminate();
    await vi.waitFor(() =>
      expect(me.client.state.workMachines).toMatchObject([
        { name: "MacBook Air", connected: false, lastSeenAt: expect.any(Number) },
      ]),
    );
  });
});

describe("#4240: the models of a computer that runs bots", () => {
  const model = (id: string, efforts: string[], fast: boolean): AgentModel => ({
    ...{ id, name: id.toUpperCase(), isDefault: id !== "gpt-y", efforts, fast },
  });

  /** A computer that joined and linked to `address`, which says `there` as its models, asked or told. */
  async function linked(me: Peer, address: string, there: { models?: AgentModel[] }) {
    const made = await me.apply({ type: "workCode" });
    const joined = await join(address, made.kind === "made" ? made.code : "");
    // Joined, it links with the credential it was given.
    const { token: credential } = joined.welcome.machine as { token: string };
    joined.socket.terminate();
    const socket = new WebSocket(address);
    onTestFinished(() => socket.terminate());
    await new Promise((resolve) => socket.once("open", resolve));
    const welcomed = new Promise((resolve) => socket.once("message", resolve));
    socket.send(JSON.stringify({ t: "hello", protocol: ENGINE_PROTOCOL, credential }));
    await welcomed;
    const agents = { codex: new ScriptedAgent({ turns: [] }).capabilities() };
    const say = () => {
      const models = there.models && { codex: there.models };
      const body = {
        kind: "agents",
        agents,
        signIns: { codex: "ready" },
        ...(models && { models }),
      };
      socket.send(JSON.stringify({ t: "work", body }));
    };
    socket.on("message", (data) => {
      const frame = JSON.parse(String(data));
      if (frame.t === "work" && frame.body.kind === "look") say();
    });
    say();
    return socket;
  }

  it("#6247: Duplicate keeps the source computer, including on a retry, or makes nothing if the source moved", async () => {
    const { address } = await engine([], {
      remoteTurns: true,
      look: async () => ({ found: true, signedIn: true }),
    });
    const me = await peer(address);
    const botId = await bot(me);
    await linked(me, address, { models: [] });
    const machine = await until(me.client, (state) =>
      state.workMachines?.find((each) => each.agents?.length),
    );
    await me.client.command("bot.relocate", { botId, worksOn: machine.id, subscription: "codex" });
    await until(me.client, (state) => state.bots[0]?.worksOn === machine.id);
    const { stamp } = await me.apply({ type: "readBotCopy", botId });
    const { createdAt, botSequence } = me.client.bot(botId)!;
    const source = {
      gatewayId: me.client.state.connection.gatewayId,
      createdAt,
      botSequence: botSequence!,
    };

    const press = {
      type: "duplicateBot" as const,
      botId,
      stamp,
      name: "Ada copy",
      copy: [],
      job: "",
      worksOn: machine.id,
      commandId: "first-copy",
      source,
    };
    const made = await me.apply(press);
    expect(made.kind).toBe("made");
    if (made.kind !== "made") throw new Error(JSON.stringify(made));
    expect(me.client.bot(made.plan.botId)?.worksOn).toBe(machine.id);
    expect(machine.canDuplicate).toBe(true);
    const once = vi.spyOn(me.client, "commandOnce");
    const { commandId: _id, ...noId } = press;
    expect(await me.apply({ ...noId, name: "Twin" })).toMatchObject({ kind: "made" });
    expect(once).toHaveBeenCalledWith(
      "bot.duplicate",
      expect.objectContaining({ copySource: source }),
      expect.any(String),
      expect.anything(),
    );
    once.mockClear();
    const { source: _created, ...unguarded } = press;
    expect(await me.apply(unguarded)).toMatchObject({ kind: "not-sent", why: "unsent" });
    const { worksOn: _machine, ...local } = press;
    expect(await me.apply(local)).toMatchObject({ kind: "not-sent", why: "unsent" });
    expect(
      await me.apply({
        ...press,
        commandId: "stale",
        name: "Late",
        source: { ...source, createdAt: createdAt - 1 },
      }),
    ).toMatchObject({ kind: "not-sent" });
    expect(once).not.toHaveBeenCalled();
    await me.client.command("bot.relocate", { botId, worksOn: null, subscription: "codex" });
    await until(me.client, () => !me.client.bot(botId)?.worksOn);
    expect(await me.apply(press)).toMatchObject({ kind: "made", plan: { botId: made.plan.botId } });
    expect(
      await me.apply({ ...press, name: "Another copy", commandId: "second-copy" }),
    ).toMatchObject({ kind: "not-sent" });
    expect(me.client.state.bots).toHaveLength(3);
  });

  it("#6247: a reconnect never carries permission to duplicate to an older engine", async () => {
    const { address } = await engine([], { remoteTurns: true });
    const me = await peer(address);
    const botId = await bot(me);
    await linked(me, address, { models: [] });
    const machine = await until(me.client, (state) =>
      state.workMachines?.find((each) => each.canDuplicate),
    );
    const { stamp } = await me.apply({ type: "readBotCopy", botId });
    const { createdAt, botSequence } = me.client.bot(botId)!;
    const source = {
      gatewayId: me.client.state.connection.gatewayId,
      createdAt,
      botSequence: botSequence!,
    };
    const copy = {
      type: "duplicateBot" as const,
      botId,
      stamp,
      name: "Ada copy",
      copy: [],
      job: "",
      worksOn: machine.id,
      source,
    };
    // The second engine has welcomed this app but has yet to say what it supports.
    me.hold.when = (frame) => frame.t === "shell";
    me.sockets[0]!.socket.terminate();
    await until(me.client, (state) => state.connection.status !== "connected");
    me.clock.advance(RETRY_FIRST_MS);
    await connected(me.client);
    const waiting = me.sockets.at(-1)!.sent;
    const result = await me.apply({
      ...copy,
      commandId: "retry",
      stamp: { ...stamp, connectedAt: me.client.state.connection.connectedAt },
    });
    expect(waiting.filter((frame) => frame.kind === "bot.duplicate")).toEqual([]);
    expect(result).toMatchObject({ kind: "not-sent" });
  });

  it("#6247: an engine that no longer understands the computer never gets a remote retry", async () => {
    const { address } = await engine([]);
    const me = await peer(address);
    const botId = await bot(me);
    const { stamp } = await me.apply({ type: "readBotCopy", botId });
    const { createdAt, botSequence } = me.client.bot(botId)!;
    const source = {
      gatewayId: me.client.state.connection.gatewayId,
      createdAt,
      botSequence: botSequence!,
    };
    const sent = vi.spyOn(me.client, "commandOnce");
    const result = await me.apply({
      type: "duplicateBot",
      botId,
      stamp,
      name: "Ada copy",
      copy: [],
      job: "",
      worksOn: "old-computer",
      source,
      commandId: "retry-copy",
    });
    expect(sent).not.toHaveBeenCalled();
    expect(result.kind).toBe("not-sent");
    expect(me.client.state.bots).toHaveLength(1);
  });

  it("#4240: a bot on another computer goes by that computer's models, and Refresh asks it", async () => {
    const { address } = await engine([], {
      remoteTurns: true,
      look: async () => ({ found: true, signedIn: true, models: [model("gpt-a", ["max"], false)] }),
    });
    const me = await peer(address);
    await connected(me.client);
    const botId = await bot(me);
    const there = { models: [model("gpt-x", ["low"], true)] };
    const socket = await linked(me, address, there);
    const machine = () => me.client.state.workMachines?.[0];
    const names = () => machine()?.models?.map((each) => each.id);
    const { id: machineId } = await until(me.client, () => names()?.includes("gpt-x") && machine());
    expect(names()).toEqual(["default", "gpt-x"]);

    const listed = async () => {
      const task = { key: "task", botId, sessionId: null };
      const answer = await me.apply({ type: "listTaskModels", task, stamp: stamp(me.client) });
      return answer.status === "ready" ? answer.models.map((each) => each.id) : null;
    };
    const levels = () => me.client.state.accounts.bindings[0]?.levels;
    expect(await listed()).toEqual(["default", "gpt-a"]);
    expect(levels()).toEqual(["max"]);
    const to = { botId, worksOn: machineId, subscription: "codex" };
    await me.client.command("bot.relocate", to);
    await until(me.client, () => levels()?.includes("low"));
    expect(levels()).toEqual(["low"]);
    expect(await listed()).toEqual(["default", "gpt-x"]);
    // Its own model there can run fast, though this computer's can't.
    await me.apply({ type: "setBotFastMode", botId, on: true, stamp: stamp(me.client) });

    there.models = [...there.models, model("gpt-y", [], false)];
    const refresh = () =>
      me.apply({
        ...{ type: "refreshModels", provider: "codex", account: "codex:codex" },
        ...{ machine: machineId, stamp: stamp(me.client) },
      });
    expect(await refresh()).toMatchObject({ added: ["GPT-Y"], removed: [] });
    await until(me.client, () => names()?.includes("gpt-y"));
    expect(names()).toEqual(["default", "gpt-x", "gpt-y"]);
    // Read once for each list it said, whatever else sent the shell again.
    const reads = me.sockets[0]!.sent.filter(
      ({ kind, payload }) => kind === "machine.models" && !(payload as { look?: true }).look,
    );
    expect(reads).toHaveLength(2);

    // Away, what it last said stays, and it can't be asked.
    socket.terminate();
    await until(me.client, () => machine()?.connected === false);
    expect(names()).toEqual(["default", "gpt-x", "gpt-y"]);
    await expect(refresh()).rejects.toThrow("MacBook Air isn't connected.");
  });

  it("#4240: while a computer's models aren't known, nothing is said of them by this one's", async () => {
    const { address } = await engine([], {
      remoteTurns: true,
      look: async () => ({ found: true, signedIn: true, models: [model("gpt-a", [], false)] }),
    });
    const me = await peer(address);
    await connected(me.client);
    const botId = await bot(me);
    const there: { models?: AgentModel[] } = {};
    await linked(me, address, there);
    const { id: machine } = await until(me.client, (state) =>
      state.workMachines?.find((each) => each.agents?.some(({ state }) => state === "ready")),
    );
    const fast = () =>
      me.apply({ type: "setBotFastMode", botId, on: true, stamp: stamp(me.client) });
    await expect(fast()).rejects.toThrow(NO_FAST_MODE);
    await me.client.command("bot.relocate", { botId, worksOn: machine, subscription: "codex" });
    await until(me.client, (state) => state.bots[0]?.worksOn === machine);
    // This computer's list says that its model can't run fast: not whether the one there can.
    await fast();
    // Nor were this computer's models ever there, for a first Refresh to miss them.
    there.models = [model("gpt-x", [], false)];
    const ask = {
      type: "refreshModels",
      provider: "codex",
      machine,
      stamp: stamp(me.client),
    } as const;
    expect(await me.apply(ask)).toMatchObject({ added: ["GPT-X"], removed: [], removedIds: [] });
    await until(me.client, (state) => state.workMachines?.[0]?.models);
    await expect(fast()).rejects.toThrow(NO_FAST_MODE);
    // Listed no more, they go with the shell that says so.
    delete there.models;
    await me.apply(ask);
    await until(me.client, (state) => !state.workMachines?.[0]?.models);
  });

  it("#4240: a computer's models are read once for each mark, again after a read that failed, and go with the mark", async () => {
    const reads: { give(id: string, mark: string): void; fail(): void }[] = [];
    const shown = vi.fn();
    const models = createModelsThere(
      () =>
        new Promise((resolve, reject) => {
          const give = (id: string, mark: string) =>
            resolve({
              mark,
              agents: [{ agent: "codex", models: [model(id, [], false)] }],
            } as never);
          reads.push({ give, fail: () => reject(new Error("Gone")) });
        }),
      shown,
    );
    const shell = (modelsMark?: string) =>
      models.follow([{ id: "m", ...(modelsMark && { modelsMark }) } as never]);
    const held = () => models.of("m")?.map((each) => each.id);
    shell("one");
    shell("one");
    expect(reads).toHaveLength(1);
    reads[0]!.fail();
    await vi.waitFor(() => {
      shell("one");
      expect(reads).toHaveLength(2);
    });
    // The first list comes after another mark did: only the newer one is shown.
    shell("two");
    reads[1]!.give("old", "one");
    reads[2]!.give("new", "two");
    await vi.waitFor(() => expect(shown).toHaveBeenCalled());
    expect(held()).toEqual(["default", "new"]);
    expect(shown).toHaveBeenCalledOnce();
    // The state keeps a list whole, or none of it once all of them together would be too many.
    const many = (count: number) => Array.from({ length: count }, () => models.of("m")![0]!);
    const machines = ["a", "b", "c"].map((id) => ({ id, name: id }));
    const kept = foldShell(
      initialState,
      { bots: [], tasks: [], subscriptions: [], machines } as never,
      { gatewayId: null, target: 1, connectedAt: 1 },
      ...[undefined, undefined, undefined],
      (id) => many(id === "b" ? MAX_MACHINE_MODELS : 2),
    ).workMachines;
    expect(kept?.map((each) => each.models?.length)).toEqual([2, undefined, 2]);
    shell();
    expect(held()).toBeUndefined();
    // An answer newer than the shell that asked for it is the one its next shell marks.
    shell("two");
    reads[3]!.give("newer", "three");
    await vi.waitFor(() => expect(held()).toEqual(["default", "newer"]));
    shell("three");
    expect(reads).toHaveLength(4);
    // So is one to an older ask, once it has the mark asked for since.
    shell("four");
    shell("five");
    expect(reads).toHaveLength(6);
    reads[4]!.give("newest", "five");
    await vi.waitFor(() => expect(held()).toEqual(["default", "newest"]));
    shell();
    shell("two");
    expect(reads).toHaveLength(7);
    models.forget();
    reads[6]!.give("new", "two");
    await new Promise((resolve) => setImmediate(resolve));
    expect(held()).toBeUndefined();
  });
});

describe("#4551: a work code while the engine's own key is missing", () => {
  it.each([
    [KEY_GONE, { kind: "no-key", why: "gone" }],
    [KEY_UNREADABLE, { kind: "no-key", why: "unreadable" }],
    ["Something else.", { kind: "failed" }],
  ])("#4551: says so by its kind: %s", async (reason, answer) => {
    const client = {
      state: { connection: { canManage: true } },
      call: () => Promise.reject(new EngineRefusal(reason)),
    };
    const ask = WORK_MACHINE_COMMANDS.workCode as unknown as (
      command: { type: "workCode" },
      session: { client: typeof client },
    ) => Promise<unknown>;
    expect(await ask({ type: "workCode" }, { client })).toEqual(answer);
  });
});

describe("#4551: the engine's key in a work code", () => {
  const KEY = `${"A".repeat(42)}E`;
  const made = { code: "MADEUPCODEABCDEFGHIJ", expiresAt: 1, host: null, engineId: "engine-1" };
  it.each([
    [{}, { kind: "made", ...made }],
    [{ key: KEY }, { kind: "made", ...made, key: KEY }],
    [{ key: "short" }, { kind: "failed" }],
    [{ key: null }, { kind: "failed" }],
  ])("#4551: goes on to the page as the engine writes one: %j", async (key, answer) => {
    const client = {
      state: { connection: { canManage: true } },
      call: () => Promise.resolve({ ...made, ...key }),
    };
    const ask = WORK_MACHINE_COMMANDS.workCode as unknown as (
      command: { type: "workCode" },
      session: { client: unknown },
    ) => Promise<unknown>;
    expect(await ask({ type: "workCode" }, { client })).toEqual(answer);
  });
});

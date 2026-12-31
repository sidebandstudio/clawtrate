// Whatever way a person's message comes to wait, and whatever ends the wait, it runs once, on the
// subscription, model and effort its bot had as the engine took it, with its file, or it asks. A
// real engine in this process, whose agents are scripted. Every plan, model and file is a stand-in.
import { randomUUID } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ScriptedAgent, type ScriptStep } from "@clawtrate/agents";
import { AttachmentStore, validateAttachmentMeta } from "@clawtrate/core";
import type { SetUpEnd } from "@clawtrate/engine";
import { PING_INTERVAL_MS } from "../../engine/src/server.ts";
import { MAX_LANES } from "../../engine/src/worker.ts";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { RETRY_FIRST_MS } from "../src/clock.ts";
import { createEngineSession } from "../src/index.ts";
import { bot, connected, engine, peer, until } from "./engine.ts";
import { otherComputer, SIGNED_IN } from "./other-computer.ts";

const ANSWER: ScriptStep[] = [{ type: "say", pieces: ["Done."] }];
const BUSY: ScriptStep[] = [{ type: "pause", ms: 1 }];
const QUESTION = "Which bed is dry?";
const NOTE = "Bed 3 is dry.\n";
const HOUR = 3_600_000;

class HostStore extends AttachmentStore {
  constructor() {
    super({ newId: randomUUID, maxTotalBytes: 1024 * 1024 });
  }
  override check(meta: { fileName: unknown; mimeType: unknown }) {
    return validateAttachmentMeta(meta.fileName, meta.mimeType);
  }
}

/** The agent's program: a look finds a plan signed in but for those whose folders are in `out`. */
function program(turns: ScriptStep[][], out: Set<string>) {
  const over = Promise.withResolvers<void>();
  const agent = new ScriptedAgent({
    turns,
    clock: { sleep: () => over.promise },
    capabilities: { canSteer: true, asksEveryTime: true, permissionModes: ["ask", "full-access"] },
  });
  const open = agent.openSession.bind(agent);
  const gates = {
    /** Every run that is busy ends. */
    finish: over.resolve,
    /** What a session waits for as it opens. */
    opens: undefined as Promise<void> | undefined,
    /** What a run's program says once it is given a message, and that it was given one. */
    takes: undefined as Promise<void> | undefined,
    taking: Promise.withResolvers<void>(),
    /** What a run's program says once it is given an answer, and that it was given one. */
    hears: undefined as Promise<void> | undefined,
    hearing: Promise.withResolvers<void>(),
    /** What a look at a plan's folder waits for. */
    looks: undefined as ((home: string) => Promise<void>) | undefined,
  };
  Object.assign(agent, {
    look: async ({ home = "" }: { home?: string }) => {
      await gates.looks?.(home);
      return { ...(await SIGNED_IN()), signedIn: !out.has(home) };
    },
    openSession: async (input: Parameters<typeof open>[0]) => {
      await gates.opens;
      const session = await open(input);
      const steer = session.steerTurn.bind(session);
      session.steerTurn = async (given) => {
        gates.taking.resolve();
        await gates.takes;
        return steer(given);
      };
      const respond = session.respond.bind(session);
      session.respond = async (given) => {
        gates.hearing.resolve();
        await gates.hears;
        return respond(given);
      };
      return session;
    },
  });
  return { agent, gates };
}

/** Ada on the plan Work, and a chat with her. */
async function ada() {
  const scripts = [BUSY, ANSWER, ANSWER, ANSWER];
  const out = new Set<string>();
  let { agent, gates } = program(scripts, out);
  const e = await engine([], { remoteTurns: true, agents: new Map([["codex", agent]]) });
  const me = await peer(e.address);
  const botId = await bot(me, "Ada", "Helps with the garden.", "full");
  const look = (id: string) => me.client.call("agents.look", { subscription: id, fresh: true });
  const plan = async (name: string) => {
    const home = join(realpathSync(join(e.home, "..")), name);
    mkdirSync(home);
    const added = await me.client.command("subscription.add", { agent: "codex", name, home });
    await look(added.made[0]!);
    return { id: added.made[0]!, home };
  };
  const [work, spare] = [await plan("Work"), await plan("Spare")];
  const set = (change: object) => me.client.command("bot.update", { botId, ...change });
  await set({ subscription: work.id, model: "first", effort: "high" });
  const store = new HostStore();
  const session = createEngineSession(me.client, { attachments: store });
  const { key } = await session.apply({ type: "newTask", botId, label: "Beds" });
  await session.apply({ type: "openSession", key });
  const bytes = Buffer.from(NOTE);
  const meta = { fileName: "beds.txt", mimeType: "text/plain" };
  const file = store.add(meta, bytes.byteLength, () => bytes.toString("base64")).id;
  /** The chat the rest is about: hers, or the one `goTo` opened. */
  let chat = key;
  const turns = () => me.client.record(chat)?.turns ?? [];
  const send = (text: string, mode: "auto" | "queue", files: string[] = []) =>
    session.apply({ type: "sendMessage", key: chat, text, mode, attachmentIds: files } as never);
  const asked = () => me.client.record(chat)?.messages.find((each) => each.text === QUESTION);
  /** The turn of `QUESTION`. */
  const own = () => {
    const id = asked()?.id;
    return turns().find((each) => each.messageId === id);
  };
  /** What an earlier process of the program was given. */
  const before: ScriptedAgent["started"][number][] = [];
  return {
    ...{ e, me, key, botId, work, spare, out, set, session, turns, look, send, own, asked },
    chats: () => me.client.state.tasksByBot[botId]?.map((task) => task.key) ?? [],
    goTo: (to: string) => session.apply({ type: "openSession", key: (chat = to) }),
    gates: () => gates,
    program: () => agent,
    /** From now on a new session's first run ends at once. */
    quick: () => void (scripts[0] = ANSWER),
    /** `QUESTION` with its file, whose run ends on a limit that resets in an hour. */
    async usedUp() {
      const resetsAt = new Date(e.clock.now() + HOUR).toISOString();
      const failure = { kind: "usage_limit" as const, message: "Used up.", resetsAt };
      scripts[0] = [{ type: "end", outcome: "failed", failure }];
      await send(QUESTION, "auto", [file]);
      await until(me.client, () => turns()[0]?.status === "failed");
      scripts[0] = BUSY;
      return turns()[0]!;
    },
    shown: () => me.client.state.transcripts[chat]?.outbox.at(-1),
    /** `QUESTION` with its file. */
    ask: (mode: "auto" | "queue") => send(QUESTION, mode, [file]),
    /** A run in the chat that stays busy. */
    async busy() {
      await send("Water the beds.", "auto");
      await until(me.client, () => turns()[0]?.status === "running");
      scripts[0] = ANSWER;
    },
    /** A run in the chat that asks something. */
    async asking() {
      scripts[0] = [{ type: "ask", id: "q", kind: "question", prompt: "Which bed?" }];
      await send("Water the beds.", "auto");
      await until(me.client, (state) => state.transcripts[key]?.runs[0]?.pendingCards.length);
      scripts[0] = ANSWER;
    },
    /**
     * Every place the engine has for a run is taken by a run in another chat; their turns. `next`:
     * what a session's first run does from then on.
     */
    async full(next: ScriptStep[] = ANSWER) {
      const others: string[] = [];
      const already = agent.started.length;
      for (let n = 0; n < MAX_LANES; n++) {
        const other = await me.client.command("task.create", { botId, title: `Bed ${n}` });
        const text = "Weed it.";
        const sent = await me.client.command("message.send", { taskId: other.made[0], text });
        others.push(sent.made[1]!);
      }
      await until(me.client, () => agent.started.length === already + MAX_LANES);
      scripts[0] = next;
      return others;
    },
    /** Once `QUESTION` has a turn that waits. */
    queued: () => until(me.client, () => own()?.status === "queued"),
    ended: () =>
      until(me.client, () => ["finished", "failed", "stopped"].includes(own()?.status ?? "")),
    /** What the program was given of `QUESTION`, by every process of it. */
    given: () =>
      [...before, ...agent.started]
        .filter((each) => each.text.includes(QUESTION))
        .map(({ choice, files }) => ({
          ...{ model: choice?.model, effort: choice?.effort },
          files: files.map(({ name, path }) => [name, readFileSync(path, "utf8")]),
        })),
    /** The engine quits and starts again on the same record, with a new process of its agent. */
    async restart(looks?: (home: string) => Promise<void>) {
      const closed = e.close();
      await until(me.client, (state) => state.connection.status !== "connected");
      await closed;
      before.push(...agent.started);
      ({ agent, gates } = program([ANSWER, ANSWER, ANSWER], out));
      gates.looks = looks;
      me.routeTo(
        await engine([], { home: e.home, remoteTurns: true, agents: new Map([["codex", agent]]) }),
      );
      me.clock.advance(RETRY_FIRST_MS);
      await connected(me.client);
      await until(me.client, (state) => state.transcripts[key]?.behind === undefined);
    },
  };
}
type Ada = Awaited<ReturnType<typeof ada>>;
type Turn = ReturnType<Ada["turns"]>[number];

/** Each way `QUESTION` comes to wait, sent while Ada is on Work, and the turns that hold it up. */
const PATHS: Record<string, (at: Ada, change: () => Promise<unknown>) => Promise<string[]>> = {
  async "sent to wait for a run"(at, change) {
    await at.busy();
    await at.ask("queue");
    await at.queued();
    await change();
    return [at.turns()[0]!.id];
  },
  async "sent to an idle chat with every place taken"(at, change) {
    const others = await at.full();
    await at.ask("auto");
    await at.queued();
    await change();
    return others;
  },
  async "sent into a run that refuses it"(at, change) {
    const answer = Promise.withResolvers<void>();
    at.gates().takes = answer.promise;
    await at.busy();
    await at.ask("auto");
    await at.gates().taking.promise;
    await change();
    answer.reject(new Error("Not now."));
    await at.queued();
    return [at.turns()[0]!.id];
  },
  async "told to a run that refuses it"(at, change) {
    const answer = Promise.withResolvers<void>();
    at.gates().takes = answer.promise;
    await at.busy();
    await at.ask("queue");
    await at.queued();
    const { messageId } = at.own()!;
    await at.session.apply({ type: "sendQueuedNow", key: at.key, messageId });
    await at.gates().taking.promise;
    await change();
    answer.reject(new Error("Not now."));
    await at.queued();
    return [at.turns()[0]!.id];
  },
  async "taken by a run whose program still opens"(at, change) {
    const opened = Promise.withResolvers<void>();
    at.gates().opens = opened.promise;
    await at.ask("auto");
    await until(at.me.client, () => at.own()?.status === "running");
    await change();
    setTimeout(opened.resolve, 50);
    return [];
  },
};
/** What ends the wait. */
const ENDS: Record<string, (at: Ada, holdUp: string[]) => Promise<unknown>> = {
  "that ends": async (at) => at.gates().finish(),
  "a Stop": (at, [turnId]) => at.me.client.command("turn.stop", { turnId }),
  "a restart": (at) => at.restart(),
};
const OPENS = "taken by a run whose program still opens";
/** A Stop of the last one is of the message's own run: it has a test of its own. */
const TABLE = Object.keys(PATHS).flatMap((path) =>
  Object.keys(ENDS)
    .filter((end) => path !== OPENS || end !== "a Stop")
    .map((end) => [path, end]),
);

describe("#6726: a message is pinned to what its bot had as the engine took it", () => {
  it.each(TABLE)("%s, its bot changed, then %s", async (path, end) => {
    const at = await ada();
    const change = () => at.set({ subscription: at.spare.id, model: "second", effort: "low" });
    const holdUp = await PATHS[path]!(at, change);
    expect(at.given()).toEqual([]);
    await ENDS[end]!(at, holdUp);
    await at.ended();
    expect(at.own()).toMatchObject({ status: "finished", subscriptionId: at.work.id });
    expect(at.given()).toEqual([{ model: "first", effort: "high", files: [["beds.txt", NOTE]] }]);
  });
});

it("#6726: a message stopped as its program opens, its bot changed, is given to no other", async () => {
  const at = await ada();
  await PATHS[OPENS]!(at, async () => {
    await at.set({ subscription: at.spare.id, model: "second" });
    await at.me.client.command("turn.stop", { turnId: at.own()!.id });
  });
  await at.ended();
  await at.send("And the pots?", "auto");
  await until(at.me.client, () => at.turns()[1]?.status === "running");
  expect(at.own()).toMatchObject({ status: "stopped" });
  expect(at.given()).toEqual([]);
});

it("#6726: after a restart a message waits for a look at its own subscription, whatever another's says", async () => {
  const at = await ada();
  await at.busy();
  await at.ask("queue");
  await at.queued();
  await at.set({ subscription: at.spare.id, model: "second" });
  const looked = Promise.withResolvers<void>();
  const asked: string[] = [];
  await at.restart(async (home) => {
    asked.push(home);
    if (home === at.work.home) await looked.promise;
  });
  await until(at.me.client, () => asked.includes(at.work.home));
  await at.look(at.spare.id);
  expect(at.given()).toEqual([]);
  looked.resolve();
  await at.ended();
  expect(at.given()).toMatchObject([{ model: "first" }]);
});

it("#6726: a message that asks goes on asking after a restart, until its own subscription is found signed in", async () => {
  const at = await ada();
  await at.busy();
  await at.ask("queue");
  await at.queued();
  await at.set({ subscription: at.spare.id, model: "second" });
  at.out.add(at.work.home);
  await at.look(at.work.id);
  at.gates().finish();
  await until(at.me.client, () => at.shown()?.meantFor);
  await at.restart();
  await at.look(at.spare.id);
  expect(at.shown()?.meantFor).toMatchObject({ subscriptionId: at.work.id });
  await at.look(at.work.id);
  expect(at.shown()?.meantFor).toBeDefined();
  expect(at.given()).toEqual([]);
  at.out.clear();
  await at.look(at.work.id);
  await at.ended();
  expect(at.given()).toMatchObject([{ model: "first" }]);
});

it("#6726: a message for a computer that comes back signed out asks, and goes there once that says it is signed in", async () => {
  const at = await ada();
  const mill = await otherComputer(at.e, at.me, [ANSWER, ANSWER]);
  await mill.move(at.botId);
  await at.set({ model: "first", effort: "high" });
  await mill.leave();
  await until(at.me.client, (state) => state.workMachines?.every((each) => !each.connected));
  await at.ask("auto");
  await at.queued();
  await mill.back(at.botId, at.spare.id);
  let signedIn = false;
  Object.assign(mill.agent, { look: async () => ({ found: true, signedIn }) });
  mill.rejoin();
  await until(at.me.client, () => at.shown()?.meantFor);
  expect(mill.agent.started).toEqual([]);
  signedIn = true;
  await mill.leave();
  mill.rejoin();
  await at.ended();
  expect(at.given()).toEqual([]);
  expect(mill.agent.started.map(({ choice }) => choice)).toMatchObject([
    { model: "first", effort: "high" },
  ]);
});

/**
 * `QUESTION` asks where to go: it was sent for another computer, which is connected again and signed
 * out, and Ada works here now. `gone`: whether that computer lost its connection since.
 */
async function asksOfThere() {
  const at = await ada();
  const mill = await otherComputer(at.e, at.me, [ANSWER, ANSWER]);
  await mill.move(at.botId);
  await at.set({ model: "first", effort: "high" });
  await mill.leave();
  const machines = () => at.me.client.state.workMachines ?? [];
  await until(at.me.client, () => machines().every((each) => !each.connected));
  await at.ask("auto");
  await at.queued();
  await mill.back(at.botId, at.spare.id);
  const there = { signedIn: false, looks: 0, gone: false };
  const look = async () => ((there.looks += 1), { found: true, signedIn: there.signedIn });
  Object.assign(mill.agent, { look });
  mill.rejoin();
  await until(at.me.client, () => at.shown()?.meantFor);
  at.me.client.store.subscribe(() => (there.gone ||= machines().some((each) => !each.connected)));
  /** Time passes at the pace of the engine's pings, each of which every connection answers. */
  const pass = async (minutes: number) => {
    for (let beat = 0; beat < minutes * 2; beat++) {
      at.e.clock.advance(PING_INTERVAL_MS);
      await at.look(at.spare.id);
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  };
  return { at, mill, there, pass };
}

it("#6769: a message for a computer that stays connected goes there once it is signed in again, with its file, once", async () => {
  const { at, mill, there, pass } = await asksOfThere();
  // Still signed out as it is looked at again: it goes on asking.
  const before = there.looks;
  await pass(1.5);
  expect(there.looks).toBe(before + 1);
  expect(at.shown()?.meantFor).toBeDefined();
  expect(mill.agent.started).toEqual([]);
  there.signedIn = true;
  await pass(2);
  await at.ended();
  expect(at.own()).toMatchObject({ status: "finished", worksOn: mill.machineId });
  expect(at.given()).toEqual([]);
  const given = mill.agent.started.map(({ choice, files }) => ({
    ...{ model: choice?.model, effort: choice?.effort },
    files: files.map(({ name, path }) => [name, readFileSync(path, "utf8")]),
  }));
  expect(given).toEqual([{ model: "first", effort: "high", files: [["beds.txt", NOTE]] }]);
  // Nothing waits for it any more, so it is left alone.
  const after = there.looks;
  await pass(16);
  expect(there.looks).toBe(after);
  expect(mill.agent.started).toHaveLength(1);
  expect(there.gone).toBe(false);
});

it("#6769: a message that asks of another computer, cancelled, goes nowhere, and that computer is left alone", async () => {
  const { at, mill, there, pass } = await asksOfThere();
  const { messageId } = at.own()!;
  await at.session.apply({ type: "cancelQueued", key: at.key, messageId });
  there.signedIn = true;
  const before = there.looks;
  await pass(16);
  expect(there).toMatchObject({ looks: before, gone: false });
  at.quick();
  await at.send("And the pots?", "auto");
  await until(at.me.client, () => at.turns().at(-1)?.status === "finished");
  expect([...at.given(), ...mill.agent.started]).toEqual([]);
});

it("#6726: a waiting message is neither offered to nor taken by a run on another subscription or model", async () => {
  for (const change of [{ subscription: "spare" }, { model: "second" }, { effort: "low" }]) {
    const at = await ada();
    await at.busy();
    await at.set("subscription" in change ? { subscription: at.spare.id } : change);
    await at.ask("auto");
    await at.queued();
    expect(at.shown()).toMatchObject({ status: "queued", apart: true });
    const { messageId } = at.own()!;
    const told = at.session.apply({ type: "sendQueuedNow", key: at.key, messageId });
    await expect(told).rejects.toThrow("so it waits for a run of its own");
    expect(at.own()).toMatchObject({ status: "queued" });
    at.gates().finish();
    await at.ended();
    expect(at.given()).toHaveLength(1);
  }
});

/** Each way a person has `QUESTION` go again, what starts it, and what takes it back meanwhile. */
const AGAIN: Record<
  string,
  (at: Ada, failed: Turn) => Promise<{ start(): unknown; cancel(): Promise<unknown> }>
> = {
  async "with every place for a run taken"(at, { messageId }) {
    await at.full();
    const again = { type: "sendAgain", key: at.key, messageId } as const;
    const copy = (await at.session.apply(again)).messageId;
    await until(at.me.client, () => at.turns()[1]?.status === "queued");
    return {
      start: () => at.gates().finish(),
      cancel: () => at.session.apply({ type: "cancelQueued", key: at.key, messageId: copy }),
    };
  },
  async "when its limit resets"(at, { id: runId }) {
    at.quick();
    const again = { type: "sendAtReset", key: at.key, runId } as const;
    await at.session.apply(again);
    return {
      start: () => at.e.clock.advance(HOUR),
      cancel: () => at.session.apply({ ...again, cancel: true }),
    };
  },
};

describe("#6769: a message tried again, its bot's model changed before that starts", () => {
  it.each(Object.keys(AGAIN))("%s: goes once with its file, on the model it had", async (way) => {
    const at = await ada();
    const { start } = await AGAIN[way]!(at, await at.usedUp());
    await at.set({ model: "second", effort: "low" });
    expect(at.given()).toHaveLength(1);
    start();
    await until(at.me.client, () => at.turns()[1]?.status === "finished");
    const asSent = { model: "first", effort: "high", files: [["beds.txt", NOTE]] };
    expect(at.given()).toEqual([asSent, asSent]);
    at.quick();
    await at.send("And the pots?", "auto");
    await until(at.me.client, () => at.turns()[2]?.status === "finished");
    expect(at.program().started.at(-1)?.choice).toMatchObject({ model: "second", effort: "low" });
    expect(at.given()).toHaveLength(2);
  });

  it.each(Object.keys(AGAIN))("%s: cancelled, sends nothing", async (way) => {
    const at = await ada();
    const { start, cancel } = await AGAIN[way]!(at, await at.usedUp());
    await cancel();
    start();
    await at.send("And the pots?", "auto");
    await until(at.me.client, () => at.turns().at(-1)?.status === "finished");
    expect(at.given()).toHaveLength(1);
  });
});

/** Once the engine has answered all the client asked by itself, as its routines read again. */
async function answered(at: Ada) {
  const sent = () => at.me.sockets.at(-1)!.sent.length;
  for (let before = -1; before !== sent();) {
    before = sent() + 1;
    // Answered after what went before it, and nothing but this went meanwhile.
    await at.look(at.spare.id);
  }
}

/** A routine of Ada's, run now: it waits in its own chat, as every place is taken. */
async function routineWaits(at: Ada) {
  const made = await at.me.client.command("checkin.create", {
    ...{ botId: at.botId, name: "Rounds", text: "Walk round the beds." },
    ...{ target: "one-task", schedule: { kind: "every", ms: 86_400_000, anchor: 86_400_000 } },
  });
  const before = new Set(at.chats());
  await at.me.client.command("checkin.run", { checkInId: made.made[0] });
  await until(at.me.client, () => at.chats().some((key) => !before.has(key)));
  await at.goTo(at.chats().find((key) => !before.has(key))!);
  await until(at.me.client, () => at.turns()[0]?.status === "queued");
}

it.each(["here, its bot moved to another computer", "there, its bot moved back here"])(
  "#6726: a routine that waited starts %s, and a message sent then never joins it",
  async (where) => {
    const back = where.startsWith("there");
    const at = await ada();
    const ask: ScriptStep[] = [{ type: "ask", id: "q", kind: "question", prompt: "Go on?" }];
    const mill = await otherComputer(at.e, at.me, [back ? ask : ANSWER, ANSWER], "Old mill", true);
    const holdUp = await at.full(BUSY);
    if (back) await mill.move(at.botId);
    await routineWaits(at);
    if (back) await mill.back(at.botId, at.spare.id);
    else await mill.move(at.botId);
    await at.me.client.command("turn.stop", { turnId: holdUp[0] });
    await until(at.me.client, () => at.turns()[0]?.status === "running");
    expect(at.turns()[0]!.worksOn).toBe(back ? mill.machineId : undefined);
    await until(at.me.client, () => at.turns()[0]?.canSteer);
    await at.send(QUESTION, "auto");
    await until(at.me.client, () => at.own() ?? at.asked()?.status === "steered");
    expect(at.asked()).toMatchObject({ status: "sent" });
    expect(at.own()).toMatchObject({ status: "queued" });
    expect(at.shown()).toMatchObject({ apart: true });
    expect([...at.program().steered, ...mill.agent.steered]).toEqual([]);
    at.quick();
    await at.me.client.command("turn.stop", { turnId: at.turns()[0]!.id });
    await at.ended();
    // It ran where its bot worked as it was sent, once.
    const [ran, other] = back ? [at.program(), mill.agent] : [mill.agent, at.program()];
    const asked = (agent: ScriptedAgent) =>
      agent.started.filter(({ text }) => text.includes(QUESTION)).length;
    expect([asked(ran), asked(other)]).toEqual([1, 0]);
    await answered(at);
  },
);

it.each(["by itself", "told to the run, which refuses it too"])(
  "#6726: an answer its run no longer takes goes %s to what its bot had as it was given",
  async (how) => {
    const at = await ada();
    const refused = Promise.withResolvers<void>();
    at.gates().hears = refused.promise;
    await at.asking();
    const [run] = at.turns();
    const answer = { text: "Bed 3." };
    const given = { turnId: run!.id, requestId: "q", answer };
    await at.me.client.command("request.answer", given);
    await at.gates().hearing.promise;
    await at.set({ subscription: at.spare.id, model: "second", effort: "low" });
    refused.reject(new Error("Nothing asks that."));
    await until(at.me.client, () => at.turns()[1]?.status === "queued");
    const { messageId } = at.turns()[1]!;
    if (how !== "by itself") {
      at.gates().takes = Promise.reject(new Error("Not now."));
      at.gates().takes!.catch(() => {});
      await at.session.apply({ type: "sendQueuedNow", key: at.key, messageId });
      await at.gates().taking.promise;
      await until(at.me.client, () => at.turns()[1]?.status === "queued");
    }
    await at.me.client.command("turn.stop", { turnId: run!.id });
    await until(at.me.client, () => at.turns()[1]?.status === "finished");
    expect(at.turns()[1]).toMatchObject({ messageId, subscriptionId: at.work.id });
    const got = at.program().started.filter(({ text }) => text.includes("Bed 3."));
    expect(got.map(({ choice }) => choice)).toMatchObject([{ model: "first", effort: "high" }]);
  },
);

/**
 * Otto on OpenCode, whose copy is too old, and its update: no program is started, `finish` ends the
 * stand-in for its installer. Codex and another computer are there for Otto to move to.
 */
async function updating() {
  const person = tempDir("person-");
  const bin = join(person, ".opencode/bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "opencode"), "#!/bin/sh\nexit 3\n");
  chmodSync(join(bin, "opencode"), 0o755);
  const model = { isDefault: false, efforts: ["low", "high"], fast: true };
  const models = ["maker/first", "maker/second"].map((id) => ({ ...model, id, name: id }));
  let updated = false;
  const permissionModes = ["ask", "full-access"] as const;
  const capabilities = { asksEveryTime: true as const, permissionModes };
  const opencode = Object.assign(new ScriptedAgent({ turns: [ANSWER, ANSWER], capabilities }), {
    look: async () => ({
      ...{ ...(await SIGNED_IN()), models },
      ...(!updated && { needs: "asks" as const, tooOld: "1.14.33\n" }),
    }),
  });
  const codex = Object.assign(new ScriptedAgent({ turns: [ANSWER, ANSWER] }), { look: SIGNED_IN });
  const installers: ((end: SetUpEnd) => void)[] = [];
  const e = await engine([], {
    ...{ remoteTurns: true, env: { PATH: bin } },
    agents: new Map([
      ["opencode", opencode],
      ["codex", codex],
    ]),
    setUp: {
      ...{ home: person, platform: "darwin", canRun: () => true },
      start: () => {
        const { promise: exited, resolve } = Promise.withResolvers<SetUpEnd>();
        installers.push(resolve);
        return { exited, end: async () => {} };
      },
      run: () => {
        throw new Error("npm isn't asked");
      },
      fetch: async () => ({
        ...{ status: 200, location: null, close() {} },
        body: (async function* () {
          yield new TextEncoder().encode("#!/bin/sh\nexit 0\n");
        })(),
      }),
    },
  });
  const me = await peer(e.address);
  const botId = await bot(me, "Otto", "Helps with the garden.", "full");
  await me.client.call("agents.look", {});
  const mill = await otherComputer(e, me, [ANSWER]);
  const set = (change: object) => me.client.command("bot.update", { botId, ...change });
  await set({ agent: "opencode", model: "maker/first" });
  await set({ effort: "high", fast: true });
  const store = new HostStore();
  const session = createEngineSession(me.client, { attachments: store });
  const { key } = await session.apply({ type: "newTask", botId, label: "Beds" });
  await session.apply({ type: "openSession", key });
  const bytes = Buffer.from(NOTE);
  const meta = { fileName: "beds.txt", mimeType: "text/plain" };
  const file = store.add(meta, bytes.byteLength, () => bytes.toString("base64")).id;
  const update = me.client.call("agent.update", { agent: "opencode" });
  await expect.poll(() => installers.length).toBe(1);
  return {
    ...{ me, key, botId, mill, codex, opencode, set, update },
    ask: () => {
      const message = { type: "sendMessage", key, text: QUESTION, mode: "auto" };
      return session.apply({ ...message, attachmentIds: [file] } as never);
    },
    turns: () => me.client.record(key)?.turns ?? [],
    finish: () => {
      updated = true;
      installers[0]!({ code: 0, signal: null, started: true });
      return update;
    },
  };
}
type Updating = Awaited<ReturnType<typeof updating>>;

const SWITCHES: Record<string, (at: Updating) => Promise<unknown>> = {
  "another agent and subscription": (at) => at.set({ agent: "codex", model: "second" }),
  "another computer": (at) => at.mill.move(at.botId),
  "another model, effort and speed": (at) =>
    at.set({ model: "maker/second", effort: "low", fast: false }),
};

it.each(Object.keys(SWITCHES))(
  "#6726: a message taken while its agent's program updates runs as it was sent, once, though its bot is switched to %s meanwhile",
  async (to) => {
    const at = await updating();
    await at.ask();
    // The engine has it, with its file, and its run has begun: only the update holds it up.
    await until(at.me.client, () => at.turns()[0]?.status === "running");
    const taken = at.me.client.record(at.key)!.messages.find((each) => each.text === QUESTION)!;
    expect(at.turns()).toMatchObject([
      { messageId: taken.id, status: "running", subscriptionId: "opencode", handed: false },
    ]);
    expect(taken.files).toMatchObject([{ name: "beds.txt" }]);
    expect(at.opencode.opened).toEqual([]);
    await SWITCHES[to]!(at);
    // Nothing is released by the switch itself.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(at.turns()).toMatchObject([{ messageId: taken.id, status: "running", handed: false }]);
    for (const agent of [at.opencode, at.codex, at.mill.agent]) expect(agent.opened).toEqual([]);

    expect(await at.finish()).toMatchObject({ result: "installed" });
    await until(at.me.client, () => at.turns()[0]?.status === "finished");
    expect(at.turns()).toMatchObject([{ messageId: taken.id, subscriptionId: "opencode" }]);
    expect(at.turns()[0]).not.toHaveProperty("worksOn");
    const given = at.opencode.started.map(({ text, choice, files }) => ({
      ...{ asked: text.includes(QUESTION), choice },
      files: files.map(({ name, path }) => [name, readFileSync(path, "utf8")]),
    }));
    const choice = { model: "maker/first", effort: "high", fast: true };
    expect(given).toEqual([{ asked: true, choice, files: [["beds.txt", NOTE]] }]);
    expect(at.opencode.opened.map(({ home }) => home)).toEqual([undefined]);
    for (const agent of [at.codex, at.mill.agent]) expect(agent.started).toEqual([]);
  },
);

it("#6726: a message taken while its agent's program updates runs as it was sent, under what its bot may do once that ends", async () => {
  const at = await updating();
  await at.ask();
  await until(at.me.client, () => at.turns()[0]?.status === "running");
  await at.set({ permissions: "ask", model: "maker/second" });
  await at.finish();
  await until(at.me.client, () => at.turns()[0]?.status === "finished");
  expect(at.opencode.opened.map((each) => each.permissionMode)).toEqual(["ask"]);
  const choice = { model: "maker/first", effort: "high", fast: true };
  expect(at.opencode.started.map((each) => each.choice)).toEqual([choice]);
});

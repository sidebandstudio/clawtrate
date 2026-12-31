// A message sent with Send when it's done, against a real engine in this process whose agents are
// scripted: it runs on the computer, subscription and model its bot had at Send, whatever the bot
// was changed to while it waited, or it stays and asks. Every person, plan, computer, model and file
// is a stand-in.
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { ScriptedAgent, type ScriptStep } from "@clawtrate/agents";
import { AttachmentStore, validateAttachmentMeta } from "@clawtrate/core";
import { expect, it } from "vitest";
import { RETRY_FIRST_MS } from "../src/clock.ts";
import { createEngineSession } from "../src/index.ts";
import { bot, connected, engine, peer, until } from "./engine.ts";
import { otherComputer, SIGNED_IN } from "./other-computer.ts";

const ANSWER: ScriptStep[] = [{ type: "say", pieces: ["Done."] }];
const WAITS: ScriptStep[] = [{ type: "ask", id: "q", kind: "question", prompt: "Go on?" }];
const QUESTION = "Which bed is dry?";
const NOTE = "Bed 3 is dry.\n";

class HostStore extends AttachmentStore {
  constructor() {
    super({ newId: randomUUID, maxTotalBytes: 1024 * 1024 });
  }
  override check(meta: { fileName: unknown; mimeType: unknown }) {
    return validateAttachmentMeta(meta.fileName, meta.mimeType);
  }
}

/**
 * Its plans are signed in but for those whose folders are in `out`. It takes a message into a run,
 * once the test's own `takes`, when there is one, lets it.
 */
const scripted = (turns: ScriptStep[][], out = new Set<string>(), takes?: () => Promise<void>) => {
  const permissionModes = ["ask", "full-access"] as const;
  const capabilities = { asksEveryTime: true as const, canSteer: true, permissionModes };
  const agent = new ScriptedAgent({ turns, capabilities });
  const open = agent.openSession.bind(agent);
  return Object.assign(agent, {
    look: async ({ home = "" }: { home?: string }) => ({
      ...(await SIGNED_IN()),
      signedIn: !out.has(home),
    }),
    openSession: async (input: Parameters<typeof open>[0]) => {
      const session = await open(input);
      const steer = session.steerTurn.bind(session);
      session.steerTurn = async (given) => {
        await takes?.();
        return steer(given);
      };
      return session;
    },
  });
};

/**
 * Ada on the plan Work with the model `first`, asked something it is still busy with, and `QUESTION`
 * sent with a file to wait for that. With `there`, that one was sent as Ada worked on another
 * computer, which wasn't connected. With `told`, it was sent into the run, whose program hasn't
 * taken it until `refuse`.
 */
async function waiting({ there = false, told = false } = {}) {
  // Each session plays these from the first: only the one busy now waits.
  const scripts = [WAITS, ANSWER, ANSWER, ANSWER];
  const out = new Set<string>();
  const taking = Promise.withResolvers<void>();
  const answer = Promise.withResolvers<void>();
  const codex = scripted(scripts, out, () => (taking.resolve(), answer.promise));
  const e = await engine([], { remoteTurns: true, agents: new Map([["codex", codex]]) });
  const me = await peer(e.address);
  const botId = await bot(me, "Ada", "Helps with the garden.", "full");
  const plan = async (name: string) => {
    const home = join(realpathSync(join(e.home, "..")), name);
    mkdirSync(home);
    const added = await me.client.command("subscription.add", { agent: "codex", name, home });
    await me.client.call("agents.look", { subscription: added.made[0]! });
    return { id: added.made[0]!, home };
  };
  const work = await plan("Work");
  const spare = await plan("Spare");
  const mill = await otherComputer(e, me, [ANSWER, ANSWER, ANSWER]);
  const set = (change: object) => me.client.command("bot.update", { botId, ...change });
  await set({ subscription: work.id, model: "first", effort: "high" });
  const store = new HostStore();
  const session = createEngineSession(me.client, { attachments: store });
  const { key } = await session.apply({ type: "newTask", botId, label: "Beds" });
  await session.apply({ type: "openSession", key });
  const turns = () => me.client.record(key)?.turns ?? [];
  const send = (text: string, mode: "auto" | "queue", attachmentIds: string[] = []) =>
    session.apply({ type: "sendMessage", key, text, mode, attachmentIds } as never);
  await send("Water the beds.", "auto");
  await until(me.client, (state) => state.transcripts[key]?.runs[0]?.pendingCards.length);
  scripts[0] = ANSWER;
  const bytes = Buffer.from(NOTE);
  const meta = { fileName: "beds.txt", mimeType: "text/plain" };
  const file = store.add(meta, bytes.byteLength, () => bytes.toString("base64")).id;
  if (there) {
    await mill.move(botId);
    await mill.leave();
    await until(me.client, (state) => state.workMachines?.every((each) => !each.connected));
    await set({ model: "first", effort: "high" });
  }
  await send(QUESTION, told ? "auto" : "queue", [file]);
  if (told) await taking.promise;
  else await until(me.client, () => turns()[1]?.status === "queued");
  /** The run's program says it won't take what it was sent, which then waits for a run of its own. */
  const refuse = async () => {
    answer.reject(new Error("Not now."));
    await until(me.client, () => turns()[1]?.status === "queued");
  };
  /** What `agent` was given of the message `text`: the plan's folder, the model and the files. */
  const given = (agent: ScriptedAgent, text = QUESTION) =>
    agent.started
      .filter((each) => each.text.includes(text))
      .map(({ choice, files }) => ({
        ...{ model: choice?.model, effort: choice?.effort, home: agent.opened.at(-1)?.home },
        files: files.map(({ name, path }) => [name, readFileSync(path, "utf8")]),
      }));
  const finish = () => me.client.stopTurn(key, turns()[0]!.id);
  const over = (nth: number) =>
    until(me.client, () => !["queued", "running", undefined].includes(turns()[nth]?.status));
  const look = (plan: { id: string }) =>
    me.client.call("agents.look", { subscription: plan.id, fresh: true });
  /** The waiting message as the chat's shelf has it. */
  const shown = () => me.client.state.transcripts[key]?.outbox.at(-1);
  /** Its answer: send it with `account`, on this engine's computer. */
  const sendWith = (account: string) =>
    session.apply({
      type: "sendQueuedWith",
      ...{ key, messageId: turns()[1]!.messageId, account, worksOn: null },
    });
  /** The engine quits and starts again on the same record, with a new process of its agent. */
  const restart = async () => {
    await e.close();
    await until(me.client, (state) => state.connection.status !== "connected");
    const agent = scripted([ANSWER, ANSWER, ANSWER], out);
    const options = { home: e.home, remoteTurns: true, agents: new Map([["codex", agent]]) };
    me.routeTo(await engine([], options));
    me.clock.advance(RETRY_FIRST_MS);
    await connected(me.client);
    await until(me.client, (state) => state.transcripts[key]?.behind === undefined);
    return agent;
  };
  return {
    ...{ e, me, key, botId, codex, mill, work, spare, out, set, send, turns, given, finish, over },
    ...{ session, look, shown, sendWith, restart, refuse, taking },
  };
}

const AS_SENT = { model: "first", effort: "high", files: [["beds.txt", NOTE]] };

it("#6726: a message waiting for a run keeps its subscription, model and file, and a later one takes the new ones", async () => {
  const at = await waiting();
  await at.set({ subscription: at.spare.id, model: "second", effort: "low" });
  await at.finish();
  await at.over(1);
  expect(at.given(at.codex)).toEqual([{ ...AS_SENT, home: at.work.home }]);
  expect(at.turns()[1]).toMatchObject({ status: "finished", subscriptionId: at.work.id });
  await at.send("And the pots?", "auto");
  await at.over(2);
  expect(at.given(at.codex, "And the pots?")).toEqual([
    { model: "second", effort: "low", home: at.spare.home, files: [] },
  ]);
});

it("#6726: a message waiting for a run keeps its computer once its bot works on another", async () => {
  const at = await waiting();
  await at.mill.move(at.botId);
  await at.finish();
  await at.over(1);
  expect(at.given(at.mill.agent)).toEqual([]);
  expect(at.given(at.codex)).toEqual([{ ...AS_SENT, home: at.work.home }]);
});

it("#6726: a message whose subscription was removed while it waited goes to no other by itself", async () => {
  const at = await waiting();
  const remove = { subscriptionId: at.work.id, moveBotsTo: at.spare.id };
  await at.me.client.command("subscription.remove", remove);
  await at.finish();
  await at.over(0);
  // A message sent after it has run by the time the waiting one would have.
  await at.send("And the pots?", "auto");
  await until(at.me.client, () => at.given(at.codex, "And the pots?").length > 0);
  expect(at.given(at.codex)).toEqual([]);
  expect(at.turns()[1]).toMatchObject({ status: "queued" });
});

it("#6726: a message waiting over an engine restart still runs on what it was sent for", async () => {
  const at = await waiting();
  await at.set({ subscription: at.spare.id, model: "second", effort: "low" });
  const agent = await at.restart();
  if (["queued", "running"].includes(at.turns()[0]!.status)) await at.finish();
  await at.over(1);
  expect(at.given(agent)).toEqual([{ ...AS_SENT, home: at.work.home }]);
});

it("#6726: a message sent for a computer that isn't connected waits for it, and runs there as it was sent", async () => {
  const at = await waiting({ there: true });
  await at.mill.back(at.botId, at.spare.id);
  await at.set({ model: "second", effort: "low" });
  await at.finish();
  await at.over(0);
  await at.send("And the pots?", "auto");
  await until(at.me.client, () => at.given(at.codex, "And the pots?").length > 0);
  expect(at.turns()[1]).toMatchObject({ status: "queued", worksOn: at.mill.machineId });
  expect(at.shown()?.meantFor).toBeUndefined();
  at.mill.rejoin();
  await at.over(1);
  expect(at.given(at.mill.agent)).toEqual([{ ...AS_SENT, home: undefined }]);
  expect(at.given(at.codex)).toEqual([]);
});

it("#6726: a message whose subscription was removed asks, also over a restart, and goes once to the one shown", async () => {
  const at = await waiting();
  const remove = { subscriptionId: at.work.id, moveBotsTo: at.spare.id };
  await at.me.client.command("subscription.remove", remove);
  await at.set({ model: "second", effort: "low" });
  await at.finish();
  await until(at.me.client, () => at.shown()?.meantFor);
  const meantFor = { agent: "codex", subscriptionId: at.work.id, name: "Work" };
  expect(at.shown()).toMatchObject({ status: "queued", meantFor });
  const agent = await at.restart();
  expect(at.shown()).toMatchObject({ status: "queued", meantFor });
  const { messageId } = at.turns()[1]!;
  const now = at.session.apply({ type: "sendQueuedNow", key: at.key, messageId });
  await expect(now).rejects.toThrow("This message waits for your answer.");
  // The bot is on Spare: what was shown before it moved there is no longer an answer.
  await expect(at.sendWith("codex:codex")).rejects.toThrow("This bot's setup changed again");
  expect(at.given(agent)).toEqual([]);
  await at.sendWith(`codex:${at.spare.id}`);
  await at.over(1);
  const files = [["beds.txt", NOTE]];
  expect(at.given(agent)).toEqual([{ model: "second", effort: "low", home: at.spare.home, files }]);
  await expect(at.sendWith(`codex:${at.spare.id}`)).rejects.toThrow();
  expect(at.given(agent)).toHaveLength(1);
});

it("#6726: a message whose subscription is signed out asks, and goes there once that is signed in again", async () => {
  const at = await waiting();
  await at.set({ subscription: at.spare.id, model: "second", effort: "low" });
  at.out.add(at.work.home);
  await at.look(at.work);
  await at.finish();
  await until(at.me.client, () => at.shown()?.meantFor);
  expect(at.given(at.codex)).toEqual([]);
  at.out.clear();
  await at.look(at.work);
  await at.over(1);
  expect(at.given(at.codex)).toEqual([{ ...AS_SENT, home: at.work.home }]);
});

it("#6726: a message that asks goes by itself once its bot is back on what it was sent for", async () => {
  const at = await waiting();
  await at.set({ subscription: at.spare.id, model: "second", effort: "low" });
  at.out.add(at.work.home);
  await at.look(at.work);
  await at.finish();
  await until(at.me.client, () => at.shown()?.meantFor);
  await at.set({ subscription: at.work.id });
  await at.over(1);
  expect(at.given(at.codex)).toEqual([{ ...AS_SENT, home: at.work.home }]);
});

it("#6730: after a change the chat's next message uses the new subscription, with the conversation so far; a fresh chat's has none", async () => {
  const at = await waiting();
  await at.finish();
  await at.over(1);
  await at.set({ subscription: at.spare.id });
  const prompt = (words: string) => at.codex.prompts.find((each) => each.includes(words));
  await at.send("And the pots?", "auto");
  await at.over(2);
  expect(at.turns()[2]).toMatchObject({ status: "finished", subscriptionId: at.spare.id });
  expect(prompt("And the pots?")).toContain(QUESTION);
  const fresh = await at.session.apply({ type: "newTask", botId: at.botId, label: "Pots" });
  const first = { type: "sendMessage", key: fresh.key, text: "Any seeds?", mode: "auto" } as const;
  await at.session.apply({ type: "openSession", key: fresh.key });
  await at.session.apply({ ...first, attachmentIds: [] });
  await until(at.me.client, () => at.given(at.codex, "Any seeds?").length > 0);
  expect(at.given(at.codex, "Any seeds?")[0]).toMatchObject({ home: at.spare.home });
  expect(prompt("Any seeds?")).not.toContain(QUESTION);
});

it("#6726: a message the run refused keeps its subscription, model, speed and file, also over a restart, under what its bot may do now", async () => {
  const at = await waiting({ told: true });
  await at.set({ subscription: at.spare.id, model: "second", effort: "low", fast: true });
  await at.refuse();
  expect(at.shown()).toMatchObject({ status: "queued" });
  await at.set({ permissions: "ask" });
  const agent = await at.restart();
  if (["queued", "running"].includes(at.turns()[0]!.status)) await at.finish();
  await at.over(1);
  expect(at.given(agent)).toEqual([{ ...AS_SENT, home: at.work.home }]);
  expect(agent.started.at(-1)?.choice?.fast).not.toBe(true);
  expect(agent.opened.at(-1)?.permissionMode).toBe("ask");
  expect(at.turns()[1]).toMatchObject({ status: "finished", subscriptionId: at.work.id });
});

it("#6726: a message the run refused keeps its computer once its bot works on another", async () => {
  const at = await waiting({ told: true });
  await at.mill.move(at.botId);
  await at.refuse();
  await at.finish();
  await at.over(1);
  expect(at.given(at.mill.agent)).toEqual([]);
  expect(at.given(at.codex)).toEqual([{ ...AS_SENT, home: at.work.home }]);
});

it("#6726: a message the run refused asks once its subscription is gone, and goes only to the one shown", async () => {
  const at = await waiting({ told: true });
  const remove = { subscriptionId: at.work.id, moveBotsTo: at.spare.id };
  await at.me.client.command("subscription.remove", remove);
  await at.set({ model: "second", effort: "low" });
  await at.refuse();
  await at.finish();
  await until(at.me.client, () => at.shown()?.meantFor);
  const meantFor = { agent: "codex", subscriptionId: at.work.id, name: "Work" };
  expect(at.shown()).toMatchObject({ status: "queued", meantFor });
  expect(at.given(at.codex)).toEqual([]);
  await at.sendWith(`codex:${at.spare.id}`);
  await at.over(1);
  const files = [["beds.txt", NOTE]];
  expect(at.given(at.codex)).toEqual([
    { model: "second", effort: "low", home: at.spare.home, files },
  ]);
});

it("#6726: a waiting message told to the run and refused goes back to what it was sent for", async () => {
  const at = await waiting();
  await at.set({ subscription: at.spare.id, model: "second", effort: "low" });
  const { messageId } = at.turns()[1]!;
  await at.session.apply({ type: "sendQueuedNow", key: at.key, messageId });
  await at.taking.promise;
  await at.refuse();
  await at.finish();
  await at.over(1);
  expect(at.given(at.codex)).toEqual([{ ...AS_SENT, home: at.work.home }]);
});

it("#6730: a message sent after a change never joins the run that goes on where it started", async () => {
  const at = await waiting();
  await at.set({ subscription: at.spare.id });
  await at.send("And the pots?", "auto");
  await until(at.me.client, () => at.turns()[2]);
  expect(at.turns()[2]).toMatchObject({ status: "queued" });
  expect(at.codex.steered).toEqual([]);
  await at.finish();
  await at.over(2);
  expect(at.turns().map((each) => each.subscriptionId)).toEqual([
    at.work.id,
    at.work.id,
    at.spare.id,
  ]);
});

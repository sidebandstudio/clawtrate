// With a team, what each person may do and who sent or stopped what, as their app's state has it: what
// the engine says of a chat, a bot, a subscription, a message and a stopped run, live and from
// history alike. On a real engine with stand-in people.
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { ScriptStep } from "@clawtrate/agents";
import type { ClawtrateState } from "@clawtrate/core";
import { enforce } from "../../core/src/bounds.ts";
import { TRANSCRIPT } from "../../core/src/state-bounds.ts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { addDevice, addPerson, testRecord } from "../../engine/test/helpers.ts";
import { EngineLine } from "../../ui/src/EngineLine.tsx";
import type { SubscriptionLimits } from "../src/fold/usage.ts";
import { bot, connected, engine, peer, stamp, until, type Peer } from "./engine.ts";

const WAITS: ScriptStep[] = [{ type: "pause", ms: 600_000 }];
const sleep = () => new Promise<void>(() => {});

/** An engine with one bot, on which the owner has a chat, and the owner's app there. */
async function alone() {
  const e = await engine([[{ type: "say", pieces: ["Done."] }]]);
  const me = await peer(e.address);
  const botId = await bot(me);
  const { key } = await me.apply({ type: "newTask", botId, label: "Plan" });
  await say(me, key, "Go");
  await until(me.client, (state) => state.transcripts[key]?.runs[0]?.state === "completed");
  return { e, me, botId, key };
}

async function say(who: Peer, key: string, text: string) {
  await who.apply({ type: "openSession", key });
  await who.apply({ type: "sendMessage", key, text, mode: "auto", attachmentIds: [] });
}

/**
 * The same engine with a team: the owner's app, and Sam's, a Member, whose own chat is `own`. With
 * `asks` false the bot's program can't be held to ask first, so no Member can use the bot.
 */
async function team(asks = true) {
  const { e, me, botId, key } = await alone();
  me.client.stop();
  await e.close();
  const path = join(e.home, "record.sqlite");
  const record = testRecord(path);
  const db = new DatabaseSync(path);
  addPerson(db);
  const credential = addDevice(record, db, "sam", ["read", "operate"]);
  db.close();
  record.close();
  const agent = { clock: { sleep }, capabilities: { asksEveryTime: asks } };
  const shared = await engine([WAITS, WAITS], { home: e.home, agent });
  const [owner, sam] = [await peer(shared.address), await peer(shared.address, { credential })];
  await connected(owner.client);
  await connected(sam.client);
  const { key: own } = await sam.apply({ type: "newTask", botId, label: "Mine" });
  await until(sam.client, (state) => row(state, own));
  return { address: shared.address, owner, sam, credential, botId, key, own };
}

const row = (state: ClawtrateState, key: string) =>
  Object.values(state.tasksByBot)
    .flat()
    .find((task) => task.key === key);
const said = (state: ClawtrateState, key: string, text: string) => {
  const chat = state.transcripts[key];
  return (
    chat?.outbox.find((each) => each.text === text) ??
    chat?.items.find((each) => each.blocks.some((block) => "text" in block && block.text === text))
  );
};
const stopped = (state: ClawtrateState, key: string) =>
  state.transcripts[key]?.items.find((each) => each.engineLine?.kind === "run-stopped");

it("#3617: a Member's app is told which chats and bots they may not change, start or use, listed and archived alike", async () => {
  const { owner, sam, botId, key, own } = await team(false);
  const mine = sam.client.state;
  expect(row(mine, key)).toMatchObject({ cantChange: true, cantDelete: true });
  expect(row(mine, own)).toMatchObject({ cantDelete: true });
  expect(row(mine, own)).not.toHaveProperty("cantChange");
  // Said once the engine has looked at the bot's program.
  const marked = await until(sam.client, (state) =>
    state.bots.find((each) => each.id === botId && each.cantChat),
  );
  expect(marked).toMatchObject({ cantStartMain: true });

  const archive = { type: "archiveTask", stop: false } as const;
  for (const each of [key, own])
    await owner.apply({ ...archive, key: each, stamp: stamp(owner.client) });
  const marks = async (who: Peer) => {
    const { tasks } = await who.apply({ type: "listArchived", botId });
    return Object.fromEntries(
      tasks.map(({ key: id, cantChange, cantDelete }) => [id, [cantChange, cantDelete]]),
    );
  };
  expect(await marks(sam)).toEqual({ [key]: [true, true], [own]: [undefined, true] });
  expect(Object.values(await marks(owner)).flat()).toEqual(Array(4).fill(undefined));
  expect(JSON.stringify([owner.client.state.bots, owner.client.state.tasksByBot])).not.toMatch(
    /"cant/,
  );
});

it("#3617: a Member's app is told that a plan's use isn't theirs to see, never that it wasn't read yet", async () => {
  const { owner, sam } = await team();
  // A bot they can use says nothing of it.
  expect(sam.client.state.bots.some((each) => each.cantChat)).toBe(false);
  const read = (who: Peer) =>
    who.apply({ type: "readUsageLimits", stamp: stamp(who.client) }) as Promise<SubscriptionLimits>;
  for (const { providers } of [sam.client.state.usage!.limits, await read(sam)]) {
    expect(providers.length).toBeGreaterThan(0);
    expect(providers.every((each) => each.notTold === true && each.windows.length === 0)).toBe(
      true,
    );
  }
  // Nor has a session reported any here to the owner, whose they are to see.
  for (const { providers } of [owner.client.state.usage!.limits, await read(owner)])
    expect(providers.some((each) => "notTold" in each)).toBe(false);
});

it("#3617: everyone's app is told who sent each message and who stopped a run, live and from history alike", async () => {
  const { address, credential, owner, sam, key } = await team();
  await sam.apply({ type: "openSession", key });
  await say(owner, key, "Start");
  const run = await until(sam.client, (state) =>
    state.transcripts[key]?.runs.find((each) => each.state === "running"),
  );
  await owner.apply({
    type: "sendMessage",
    key,
    text: "Later",
    mode: "queue",
    attachmentIds: [],
  });
  const theirs = { from: { owner: true }, cantChange: true };
  await until(sam.client, (state) => said(state, key, "Later"));
  await until(owner.client, (state) => said(state, key, "Later")?.from);
  const both = (state: ClawtrateState) =>
    ["Go", "Start", "Later"].map((text) => said(state, key, text));
  expect(both(sam.client.state)).toMatchObject([theirs, theirs, theirs]);
  const yours = { from: { owner: true, you: true } };
  expect(both(owner.client.state)).toMatchObject([yours, yours, yours]);
  expect(both(owner.client.state).some((each) => "cantChange" in each!)).toBe(false);

  await sam.apply({ type: "stopRun", key, runId: run.id });
  const line = { engineLine: { kind: "run-stopped", turnId: run.id, name: "sam" }, blocks: [] };
  for (const who of [sam, owner])
    expect(await until(who.client, (state) => stopped(state, key))).toMatchObject(line);

  // Opened again, from what the engine kept.
  const again = await peer(address, { credential });
  await connected(again.client);
  await again.apply({ type: "openSession", key });
  const item = await until(again.client, (state) => stopped(state, key));
  expect(item).toEqual(stopped(sam.client.state, key));
  expect(both(again.client.state).map((each) => [each?.from, each?.cantChange])).toEqual(
    both(sam.client.state).map((each) => [each?.from, each?.cantChange]),
  );
  // All of it is within what a chat may hold, and no screen draws the line yet, nor a time for it.
  const kept = enforce(TRANSCRIPT, again.client.state.transcripts[key]!);
  expect(kept.items).toEqual(again.client.state.transcripts[key]!.items);
  expect(item.timestamp).toBeNull();
  expect(
    renderToStaticMarkup(createElement(EngineLine, { line: item.engineLine!, bot: "Ada" })),
  ).toBe("");
});

it("#3617: with one person on the engine nothing of it is in the app's state", async () => {
  const { me, botId, key } = await alone();
  await me.apply({ type: "archiveTask", key, stop: false, stamp: stamp(me.client) });
  const { tasks } = await me.apply({ type: "listArchived", botId });
  const limits = await me.apply({ type: "readUsageLimits", stamp: stamp(me.client) });
  expect(tasks).toHaveLength(1);
  const { bots, tasksByBot, transcripts, usage } = me.client.state;
  expect(JSON.stringify([bots, tasksByBot, transcripts, usage, tasks, limits])).not.toMatch(
    /"(cantChange|cantDelete|cantChat|cantStartMain|notTold|run-stopped)"/,
  );
  expect(JSON.stringify(transcripts)).not.toContain('"from"');
});

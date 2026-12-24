// With a team, what each person may do and who sent or stopped what, as their app's state has it: what
// the engine says of a chat, a bot, a subscription, a message and a stopped run, live and from
// history alike. On a real engine with stand-in people.
import { initialState, type ClawtrateState } from "@clawtrate/core";
import type { Shell } from "@clawtrate/engine/wire";
import { enforce } from "../../core/src/bounds.ts";
import { TRANSCRIPT } from "../../core/src/state-bounds.ts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { EngineLine } from "../../ui/src/EngineLine.tsx";
import { welcomed, type Welcome } from "../src/fold/connection.ts";
import { foldShell } from "../src/fold/shell.ts";
import type { SubscriptionLimits } from "../src/fold/usage.ts";
import { connected, peer, stamp, until, type Peer } from "./engine.ts";
import { alone, row, say, team } from "./team.ts";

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
  // Both go by the bots the engine has, so also with none left to show.
  for (const { id: botId } of owner.client.state.bots)
    await owner.client.command("bot.remove", { botId, stopWork: true });
  await until(sam.client, (state) => state.bots.length === 0);
  for (const { providers } of [sam.client.state.usage!.limits, await read(sam)])
    expect(providers.every((each) => each.notTold === true)).toBe(true);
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
  const line = { kind: "run-stopped", turnId: run.id, name: "sam" };
  for (const [who, engineLine] of [
    [sam, { ...line, you: true }],
    [owner, line],
  ] as const)
    expect(await until(who.client, (state) => stopped(state, key))).toMatchObject({
      engineLine,
      blocks: [],
    });
  expect(stopped(owner.client.state, key)!.engineLine).toEqual(line);

  // Opened again, from what the engine kept.
  const again = await peer(address, { credential });
  await connected(again.client);
  await again.apply({ type: "openSession", key });
  const item = await until(again.client, (state) => stopped(state, key));
  expect(item).toEqual(stopped(sam.client.state, key));
  expect(both(again.client.state).map((each) => [each?.from, each?.cantChange])).toEqual(
    both(sam.client.state).map((each) => [each?.from, each?.cantChange]),
  );
  // All of it is within what a chat may hold, and the line has no time of its own.
  const kept = enforce(TRANSCRIPT, again.client.state.transcripts[key]!);
  expect(kept.items).toEqual(again.client.state.transcripts[key]!.items);
  expect(item.timestamp).toBeNull();
  for (const [who, words] of [
    [again, ">You stopped this.<"],
    [owner, ">sam stopped this.<"],
  ] as const)
    expect(
      renderToStaticMarkup(
        createElement(EngineLine, {
          line: stopped(who.client.state, key)!.engineLine!,
          bot: "Ada",
        }),
      ),
    ).toContain(words);
});

it("#3617: everyone's app is told of a message from a device nobody marked that who sent it isn't known, also as a search finds it", async () => {
  const { address, unmarked, owner, sam, key } = await team(true, "member", "Hidden plums");
  const nobody = await peer(address, { credential: unmarked });
  await connected(nobody.client);
  for (const who of [owner, sam, nobody]) await who.apply({ type: "openSession", key });
  const search = { type: "searchMessages", query: "plums", botId: null } as const;
  for (const who of [owner, sam, nobody]) {
    const from = await until(who.client, (state) => said(state, key, "Hidden plums")?.from);
    expect(from).toEqual({ unknown: true });
    const { hits } = await who.apply(search);
    expect(hits.map((hit) => hit.from)).toEqual([{ unknown: true }]);
  }
  const kept = enforce(TRANSCRIPT, sam.client.state.transcripts[key]!);
  expect(
    said({ transcripts: { [key]: kept } } as unknown as ClawtrateState, key, "Hidden plums"),
  ).toHaveProperty("from", { unknown: true });
});

it("#3617: a Member's app is told that they can't make a bot, also with none left to say so", async () => {
  const { owner, sam } = await team();
  expect(sam.client.state.cantMakeBots).toBe(true);
  expect(owner.client.state).not.toHaveProperty("cantMakeBots");
  for (const { id: botId } of owner.client.state.bots)
    await owner.client.command("bot.remove", { botId, stopWork: true });
  await until(sam.client, (state) => state.bots.length === 0);
  expect(sam.client.state.cantMakeBots).toBe(true);
});

it("#3617: the app on a device nobody marked is told that it only reads, and what that leaves out", async () => {
  const { address, unmarked, owner, key } = await team(true, "member", "Hidden plums");
  const nobody = await peer(address, { credential: unmarked });
  await connected(nobody.client);
  await until(nobody.client, (state) => row(state, key));
  await nobody.apply({ type: "openSession", key });
  await until(nobody.client, (state) => said(state, key, "Hidden plums"));
  const { state } = nobody.client;
  expect(state.connection).toMatchObject({ onlyReads: true, canManage: false, canOperate: true });
  expect(state.cantMakeBots).toBe(true);
  expect(row(state, key)).toMatchObject({ cantWrite: true, cantChange: true, cantDelete: true });
  expect(said(state, key, "Hidden plums")).toMatchObject({ cantChange: true });
  // What a bot's plan used is theirs to see: only a Member isn't told.
  expect(JSON.stringify(state.usage)).not.toContain("notTold");
  expect(owner.client.state.connection).not.toHaveProperty("onlyReads");
  expect(owner.client.state.connection.canManage).toBe(true);
});

it("#3617: once such a device is marked its app may change bots again, and a new connection to that engine doesn't say so before", () => {
  const read = { target: 1, hello: 1 } as unknown as Parameters<typeof foldShell>[2];
  const shell = (more: Partial<Shell>) =>
    ({ sequence: 1, tasks: [], bots: [], subscriptions: [], ...more }) as unknown as Shell;
  const welcome = {
    ...{ t: "welcome", engineId: "one", version: "1.0.0", protocol: 1 },
    scopes: ["read", "operate", "manage"],
  } as unknown as Welcome;
  const start = (from: ClawtrateState, frame = welcome): ClawtrateState => ({
    ...from,
    connection: welcomed(from.connection, frame, 1),
  });
  const reads = foldShell(start(initialState), shell({ onlyReads: true }), read);
  expect(reads.connection).toMatchObject({ onlyReads: true, canManage: false });
  expect(foldShell(reads, shell({ onlyReads: true }), read)).toBe(reads);
  expect(start(reads).connection.canManage).toBe(false);
  expect(start(reads, { ...welcome, engineId: "two" }).connection.canManage).toBe(true);
  const marked = foldShell(start(reads), shell({}), read);
  expect(marked.connection.canManage).toBe(true);
  expect(marked.connection).not.toHaveProperty("onlyReads");
});

it("#3617: a Manager's and a Member's app are told what of the engine is not theirs to change, and the app of its owner nothing", async () => {
  for (const role of ["manager", "member"] as const) {
    const { owner, sam } = await team(true, role);
    expect(sam.client.state.connection, role).toMatchObject({
      ...{ cantRunComputer: true, ownersAlone: true, canManage: role === "manager" },
    });
    for (const word of ["cantRunComputer", "ownersAlone"])
      expect(owner.client.state.connection).not.toHaveProperty(word);
  }
});

it("#3617: what of the engine is not a person's to change follows what it last said, and goes with their new role", () => {
  const read = { target: 1, hello: 1 } as unknown as Parameters<typeof foldShell>[2];
  const shell = (more: Partial<Shell>) =>
    ({ sequence: 1, tasks: [], bots: [], subscriptions: [], ...more }) as unknown as Shell;
  const told = { cantRunComputer: true, ownersAlone: true } as const;
  const manager = foldShell(initialState, shell(told), read);
  expect(manager.connection).toMatchObject(told);
  expect(foldShell(manager, shell(told), read)).toBe(manager);
  const second = foldShell(manager, shell({ ownersAlone: true }), read);
  expect(second.connection).toHaveProperty("ownersAlone", true);
  expect(second.connection).not.toHaveProperty("cantRunComputer");
  expect(foldShell(second, shell({}), read).connection).not.toHaveProperty("ownersAlone");
});

it("#3617: with one person on the engine nothing of it is in the app's state", async () => {
  const { me, botId, key } = await alone();
  await say(me, key, "Ripe plums");
  await until(me.client, (state) => said(state, key, "Ripe plums"));
  const { hits } = await me.apply({ type: "searchMessages", query: "plums", botId: null });
  expect(hits).not.toEqual([]);
  await me.apply({ type: "archiveTask", key, stop: true, stamp: stamp(me.client) });
  const { tasks } = await me.apply({ type: "listArchived", botId });
  const limits = await me.apply({ type: "readUsageLimits", stamp: stamp(me.client) });
  expect(tasks).toHaveLength(1);
  const { bots, tasksByBot, transcripts, usage } = me.client.state;
  expect(JSON.stringify([bots, tasksByBot, transcripts, usage, tasks, limits])).not.toMatch(
    /"(cantChange|cantDelete|cantChat|cantStartMain|notTold|run-stopped)"/,
  );
  expect(me.client.state).not.toHaveProperty("cantMakeBots");
  for (const word of ["onlyReads", "cantRunComputer", "ownersAlone"])
    expect(me.client.state.connection).not.toHaveProperty(word);
  expect(JSON.stringify([transcripts, hits])).not.toContain('"from"');
});

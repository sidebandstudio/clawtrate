// What the iPhone offers on a computer several people share (#3617): the app's own choices over
// the state a real engine in this process gives a stand-in Member, the owner, and the one person
// of an engine with no team. A Member is offered nothing the engine would refuse them: no change to
// a chat that isn't theirs, no Delete, no new main chat, and no plan whose use isn't theirs to see.
// New task's line in place of the message box is drawn in composer.test.ts. Every name is invented.
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { ClawtrateState } from "@clawtrate/core";
import { expect, it } from "vitest";
import { canOperate } from "../../../packages/ui/src/access.ts";
import { plansOf } from "../../../packages/ui/src/usage/words.ts";
import { CANT_ASK_REFUSED } from "../../../packages/engine/src/devices/roles.ts";
import { addDevice, addPerson, testRecord } from "../../../packages/engine/test/helpers.ts";
import {
  bot,
  connected,
  engine,
  peer,
  stamp,
  until,
  type Peer,
} from "../../../packages/engine-client/test/engine.ts";
import { COMPOSER_WORDS } from "../src/presentation/composer.ts";
import {
  archivedTaskActions,
  heldTaskActions,
  mainFollows,
  settleCircle,
} from "../src/presentation/task-actions.ts";
import { taskModelHere } from "../src/presentation/task-model.ts";
import { toldPlans } from "../src/presentation/usage.ts";

const WAITS = [{ type: "pause", ms: 600_000 }] as const;
const sleep = () => new Promise<void>(() => {});

/** An engine with one bot, on which its one person has a chat, and their app there. */
async function alone() {
  const e = await engine([]);
  const me = await peer(e.address);
  const botId = await bot(me);
  const { key } = await me.apply({ type: "newTask", botId, label: "Plan" });
  return { e, me, botId, key };
}

/**
 * The same engine with a team: the owner's app, and Sam's, a Member, whose own chat is `own`. The
 * bot's program can't be held to ask first, so no Member can use the bot.
 */
async function team() {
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
  const agent = { clock: { sleep }, capabilities: { asksEveryTime: false } };
  const shared = await engine([WAITS, WAITS], { home: e.home, agent });
  const [owner, sam] = [await peer(shared.address), await peer(shared.address, { credential })];
  await connected(owner.client);
  await connected(sam.client);
  const { key: own } = await sam.apply({ type: "newTask", botId, label: "Mine" });
  await until(sam.client, (state) => row(state, own));
  return { owner, sam, botId, key, own };
}

const row = (state: ClawtrateState, key: string) =>
  Object.values(state.tasksByBot)
    .flat()
    .find((task) => task.key === key);

/** What holding the chat's row offers, as the list's hook works it out (`useTaskActions`). */
function held(who: Peer, key: string) {
  const { state } = who.client;
  const task = row(state, key)!;
  const { connection } = state;
  const live = connection.status === "connected" && connection.canOperate;
  const listed = state.tasksByBot[task.botId]!;
  return heldTaskActions(task, canOperate(connection), live, listed, connection.engine === true);
}

/** Whether the chat's page offers its model. */
const modelOffered = (who: Peer, key: string) =>
  taskModelHere(
    who.client.state,
    row(who.client.state, key)!,
    stamp(who.client),
    who.client.state.connection.connectedAt,
  );

/** What each of the bot's settled chats offers, held or swiped, by its key. */
async function settled(who: Peer, botId: string) {
  const { tasks } = await who.apply({ type: "listArchived", botId });
  const writes = canOperate(who.client.state.connection);
  return Object.fromEntries(tasks.map((task) => [task.key, archivedTaskActions(task, writes)]));
}

/** The plans Settings lists from the state, and Usage from its own read, with every plan there is. */
async function plans(who: Peer) {
  const { accounts } = who.client.state.accounts;
  const read = await who.apply({ type: "readUsageLimits", stamp: stamp(who.client) });
  return {
    settings: toldPlans(accounts, who.client.state.usage?.limits),
    usage: toldPlans(accounts, read),
    all: plansOf(accounts, read),
  };
}

const EVERYTHING = ["rename", "regenerate", "pin", "mark", "copy", "archive", "delete"];

/** Everything is offered on the chat `key`, its bot and the plans, archived or not. */
async function offersEverything(who: Peer, botId: string, key: string) {
  expect(held(who, key)).toEqual(EVERYTHING);
  expect(settleCircle(row(who.client.state, key)!, held(who, key), false)).toBe("open");
  expect(modelOffered(who, key)).toBe(true);
  const listed = who.client.state.bots.find((each) => each.id === botId)!;
  expect(mainFollows(listed, [], key)).toBe(true);
  expect(listed).not.toHaveProperty("cantChat");
  const { settings, usage, all } = await plans(who);
  expect(all.length).toBeGreaterThan(0);
  expect([settings, usage]).toEqual([all, all]);
  await who.apply({ type: "archiveTask", key, stop: false, stamp: stamp(who.client) });
  expect(await settled(who, botId)).toEqual({ [key]: ["restore", "delete"] });
}

it("#3617: a Member's iPhone offers nothing the engine would refuse them: no change to a chat that isn't theirs, no Delete, no new main chat, no message to a bot they can't use and no plan they can't see", async () => {
  const { owner, sam, botId, key, own } = await team();
  // The owner's chat: Mark as unread and Copy link only, so no swipe and no circle settles it.
  expect(held(sam, key)).toEqual(["mark", "copy"]);
  expect(settleCircle(row(sam.client.state, key)!, held(sam, key), false)).toBeNull();
  expect(modelOffered(sam, key)).toBe(false);
  // Their own: everything but Delete.
  expect(held(sam, own)).toEqual(["rename", "regenerate", "pin", "mark", "copy", "archive"]);
  expect(modelOffered(sam, own)).toBe(true);

  const listed = await until(sam.client, (state) =>
    state.bots.find((each) => each.id === botId && each.cantChat),
  );
  // Nothing asks for a main chat behind their back once the bot's last chat goes.
  expect(mainFollows(listed, [], own)).toBe(false);
  // New task says, in the message box's place, why the engine refuses what they'd send.
  expect(COMPOSER_WORDS.cantChat).toBe(CANT_ASK_REFUSED);
  await sam.apply({ type: "openSession", key: own });
  await expect(
    sam.apply({ type: "sendMessage", key: own, text: "Hi", mode: "auto", attachmentIds: [] }),
  ).rejects.toThrow(COMPOSER_WORDS.cantChat);

  const { settings, usage, all } = await plans(sam);
  expect(all.length).toBeGreaterThan(0);
  expect([settings, usage]).toEqual([[], []]);

  for (const each of [key, own])
    await owner.apply({ type: "archiveTask", key: each, stop: false, stamp: stamp(owner.client) });
  expect(await settled(sam, botId)).toEqual({ [key]: [], [own]: ["restore"] });
});

it("#3617: the owner's iPhone on a computer they share still offers every change, Delete, a new main chat and each plan", async () => {
  const { owner, botId, key } = await team();
  await offersEverything(owner, botId, key);
});

it("#3617: with one person on the engine the iPhone still offers every change, Delete, a new main chat and each plan", async () => {
  const { me, botId, key } = await alone();
  await connected(me.client);
  await offersEverything(me, botId, key);
});

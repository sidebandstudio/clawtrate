// Whose chat it is on iPhone (#3617): the app's own choices over the state a real engine in this
// process gives the owner, a stand-in Member or Manager, a device nobody marked, and the one person
// of an engine with no team. The chat itself is drawn in engine-question-chat.test.ts, and a
// routine's page and editor in routines.test.ts and routine-editor.test.ts. Every name is invented.
import type { ClawtrateState, Routine } from "@clawtrate/core";
import { expect, it } from "vitest";
import {
  connected,
  peer,
  stamp,
  until,
  type Peer,
} from "../../../packages/engine-client/test/engine.ts";
import { alone, row, say, team } from "../../../packages/engine-client/test/team.ts";
import { chatHere } from "../src/presentation/composer.ts";
import { messageActions } from "../src/presentation/message-actions.ts";
import { othersRows, withOutgoing } from "../src/presentation/outbox.ts";
import type { ChatShownRow } from "../src/presentation/questions.ts";
import { othersRoutine, routineActionTarget } from "../src/presentation/routines.ts";

/** What the chat `key` lets this app do there, as Chat works it out. */
const here = (who: Peer, key: string, marks = false) =>
  chatHere(row(who.client.state, key)!, who.client.state.connection, marks);

/** A message's menu in that chat, as Chat hands the message its flags. */
const menu = (who: Peer, key: string) => {
  const may = here(who, key);
  return messageActions({ writes: may.reacts, reacts: true, replies: may.writes });
};

/** What each message that waits in the chat offers, by its words. */
function waiting(who: Peer, key: string) {
  const transcript = who.client.state.transcripts[key]!;
  const rows = withOutgoing([], transcript, true, "Ada", false, false, undefined, "Studio");
  const labels = (shown: readonly ChatShownRow[]) =>
    Object.fromEntries(
      shown.flatMap((each) =>
        each.kind === "outgoing" ? [[each.text, each.actions.map((a) => a.label)]] : [],
      ),
    );
  return { connectionAlone: labels(rows), shown: labels(othersRows(rows)) };
}

/** A routine of the bot's, made by `who`. */
async function routine(who: Peer, botId: string, name: string) {
  const made = await who.apply({
    type: "createRoutine",
    input: {
      botId,
      name,
      text: "Water the beds",
      schedule: { kind: "every", everyMs: 3_600_000, expr: null, tz: null, at: null, name: null },
      target: "isolated",
      delivery: "none",
    },
    key: `draft-${name}`,
    stamp: stamp(who.client),
  });
  if (made.status !== "saved") throw new Error("The routine wasn't saved.");
  return made.routine.id;
}

/** That routine as this app lists it. */
async function listed(who: Peer, id: string): Promise<Routine> {
  await who.apply({ type: "refreshRoutines" });
  return until(who.client, (state: ClawtrateState) =>
    state.routines.routines.find((each) => each.id === id),
  );
}

it("#3617: in someone else's chat the iPhone says whose it is, with New chat, where the message box was, and offers no Reply, Edit, Cancel or Tell it now, but reactions and Copy", async () => {
  const { owner, sam, key, own } = await team();
  expect(here(sam, key)).toEqual({
    writes: false,
    reacts: true,
    bar: {
      words: "This is the owner's chat. Only the owner can write here.",
      newChat: true,
      mark: false,
    },
  });
  expect(here(owner, own).bar?.words).toBe("This is sam's chat. Only sam can write here.");
  for (const [who, chat] of [
    [sam, key],
    [owner, own],
  ] as const)
    expect(menu(who, chat)).toEqual(["react", "copy", "select"]);

  // Sam's message that waits behind the run there: the owner may cancel it, and isn't offered to.
  await say(sam, own, "Water the beds");
  await sam.apply({
    type: "sendMessage",
    key: own,
    text: "Then the roses",
    mode: "queue",
    attachmentIds: [],
  });
  await owner.apply({ type: "openSession", key: own });
  await until(owner.client, (state) =>
    state.transcripts[own]?.outbox.some((each) => each.status === "queued"),
  );
  expect(waiting(owner, own)).toEqual({
    connectionAlone: { "Then the roses": ["Cancel"] },
    shown: { "Then the roses": [] },
  });
  // Their own chats keep all of it.
  expect(here(sam, own)).toEqual({ writes: true, reacts: true, bar: null });
  expect(here(owner, key)).toEqual({ writes: true, reacts: true, bar: null });
});

it("#3617: on an iPhone nobody marked every chat says so, with Mark as yours only where its row can show the code, and no New chat or reactions", async () => {
  const { address, unmarked, key } = await team();
  const nobody = await peer(address, { credential: unmarked });
  await connected(nobody.client);
  await until(nobody.client, (state) => row(state, key));
  expect(nobody.client.state.connection.onlyReads).toBe(true);
  expect(here(nobody, key)).toEqual({
    writes: false,
    reacts: false,
    bar: {
      words:
        "This device isn't marked as yours, so it can't write here. Mark it in Settings › Computers on your computer.",
      newChat: false,
      mark: false,
    },
  });
  expect(here(nobody, key, true).bar).toEqual({
    words: "This device isn't marked as yours, so it can't write here.",
    newChat: false,
    mark: true,
  });
  expect(menu(nobody, key)).toEqual(["copy", "select"]);
});

it("#3617: someone else's routine is read on iPhone with why and no Run now, while its time, pause and Delete stay the Manager's and the owner's", async () => {
  const { address, unmarked, owner, sam, botId } = await team(true, "manager");
  const sams = await routine(sam, botId, "Morning beds");
  const owners = await routine(owner, botId, "Evening beds");
  const seen = await listed(owner, sams);
  expect(othersRoutine(seen, owner.client.state.connection)).toEqual({
    why: "Only sam can change what this routine says or run it now.",
    entry: "Edit routine",
  });
  expect(routineActionTarget(owner.client.state, seen)).not.toBeNull();
  expect(othersRoutine(await listed(sam, owners), sam.client.state.connection)?.why).toBe(
    "Only the owner can change what this routine says or run it now.",
  );
  for (const [who, id] of [
    [sam, sams],
    [owner, owners],
  ] as const)
    expect(othersRoutine(await listed(who, id), who.client.state.connection)).toBeNull();

  const nobody = await peer(address, { credential: unmarked });
  await connected(nobody.client);
  expect(othersRoutine(await listed(nobody, owners), nobody.client.state.connection)).toEqual({
    why: "This device isn't marked as yours, so it can't change this. Mark it in Settings › Computers on your computer.",
    entry: "Open routine",
  });
});

it("#3617: with one person on the engine the iPhone's chats and routines show nothing new", async () => {
  const { me, botId, key } = await alone();
  await connected(me.client);
  expect(here(me, key)).toEqual({ writes: true, reacts: true, bar: null });
  expect(menu(me, key)).toEqual(["reply", "react", "copy", "select"]);
  const id = await routine(me, botId, "Morning beds");
  expect(othersRoutine(await listed(me, id), me.client.state.connection)).toBeNull();
});

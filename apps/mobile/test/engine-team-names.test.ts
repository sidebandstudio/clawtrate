// Who sent and who stopped what, on iPhone, on a computer several people share (#3617): the chat's
// own rows (`chatRows`, `withOutgoing`, `withTeam`) over the state a real engine in this process
// gives the owner, a stand-in Member and a device nobody marked, and the one person of an engine
// with no team. Someone else's name stands over the first of their messages in a row, where
// VoiceOver reads it before the message; a reply's quote names them; Try again is only on one's own
// message, to a bot that takes it; a waiting message the engine says isn't one's to change offers
// no Edit, Cancel or Tell it now; and a stopped run says who stopped it. Every name is invented.
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { isTerminal, type ClawtrateState } from "@clawtrate/core";
import { expect, it } from "vitest";
import { engineMachine } from "../../../packages/ui/src/format.ts";
import { makesBots, NO_BOTS_WORDS } from "../../../packages/ui/src/whose.ts";
import { addDevice, addPerson, testRecord } from "../../../packages/engine/test/helpers.ts";
import {
  bot,
  connected,
  engine,
  peer,
  until,
  type Peer,
} from "../../../packages/engine-client/test/engine.ts";
import { replyTarget } from "../src/presentation/message-actions.ts";
import { outgoingRow, withOutgoing, withTeam, type ShownRow } from "../src/presentation/outbox.ts";
import { listNote } from "../src/presentation/summary.ts";
import { chatRows } from "../src/transcript.ts";

type Turn = Parameters<typeof engine>[0][number];
const FAILS: Turn = [
  { type: "end", outcome: "failed", failure: { kind: "other", message: "It broke." } },
];
const WAITS: Turn = [{ type: "pause", ms: 600_000 }];
const TURNS = [FAILS, WAITS, WAITS, WAITS, WAITS];
const sleep = () => new Promise<void>(() => {});
const agent = { clock: { sleep }, capabilities: { asksEveryTime: true } };

/** An engine with one bot, Ada, on which its one person has a chat, and their app there. */
async function alone(turns: Turn[] = []) {
  const e = await engine(turns, { agent });
  const me = await peer(e.address);
  const botId = await bot(me);
  const { key } = await me.apply({ type: "newTask", botId, label: "Plan" });
  return { e, me, botId, key };
}

/** The same engine with a team: the owner's app, Sam's, a Member's, and one of a device nobody marked. */
async function team() {
  const { e, me, botId, key } = await alone();
  me.client.stop();
  await e.close();
  const path = join(e.home, "record.sqlite");
  const record = testRecord(path);
  const db = new DatabaseSync(path);
  addPerson(db);
  const credential = addDevice(record, db, "sam", ["read", "operate"]);
  const unmarked = addDevice(record, db, null, ["read", "operate"]);
  db.close();
  record.close();
  const shared = await engine(TURNS, { home: e.home, agent });
  const owner = await peer(shared.address);
  const sam = await peer(shared.address, { credential });
  const nobody = await peer(shared.address, { credential: unmarked });
  for (const each of [owner, sam, nobody]) await connected(each.client);
  return { owner, sam, nobody, botId, key };
}

const send = (who: Peer, key: string, text: string, mode: "auto" | "queue" = "auto") =>
  who.apply({ type: "sendMessage", key, text, mode, attachmentIds: [] });

const taskOf = (state: ClawtrateState, key: string) =>
  Object.values(state.tasksByBot)
    .flat()
    .find((each) => each.key === key)!;

/** The chat's rows before what a team changes (`withTeam`). */
function rowsOf(who: Peer, key: string): ShownRow[] {
  const { state } = who.client;
  const task = taskOf(state, key);
  const transcript = state.transcripts[key]!;
  const on = engineMachine(state.connection);
  const link = { connected: true, closed: false };
  const rows = chatRows(task, transcript, "Ada", Date.now(), link, undefined, { writes: true, on });
  return withOutgoing(rows, transcript, true, "Ada", true, false, state.bots, on);
}

/** The chat's rows as the phone draws them, before its credentials are scrubbed. */
function shown(who: Peer, key: string): ShownRow[] {
  const { state } = who.client;
  return withTeam(
    rowsOf(who, key),
    state.bots.find(({ id }) => id === taskOf(state, key).botId)!,
  );
}

/** Each person's message, by its words, with the name over it, or null for none. */
const names = (rows: ShownRow[]) =>
  rows.flatMap((row) =>
    row.kind === "user" || row.kind === "outgoing" ? [[row.text, row.named ?? null]] : [],
  );
/** Each waiting message, by its words, and what it offers: Edit, Tell it now and Cancel. */
const buttons = (rows: ShownRow[]) =>
  rows.flatMap((row) =>
    row.kind === "outgoing" ? [[row.text, row.actions.map((action) => action.command)]] : [],
  );
const ALL = ["takeBackMessage", "sendQueuedNow", "cancelQueued"];
const tryAgain = (rows: ShownRow[]) => rows.find((row) => row.kind === "turn-error")?.tryAgain;
const stopLines = (rows: ShownRow[]) =>
  rows.flatMap((row) =>
    row.kind === "engine-line" && row.before.endsWith("stopped this.") ? [row.before] : [],
  );
/** Who a reply to the message with these words names, as its quote and its bar say it. */
const quoted = (state: ClawtrateState, key: string, text: string) => {
  const transcript = state.transcripts[key]!;
  const item = transcript.items.find((each) =>
    each.blocks.some((block) => block.kind === "text" && block.text === text),
  )!;
  return replyTarget(transcript, item.messageId!, "Ada")?.sender;
};

const failed = (state: ClawtrateState, key: string) =>
  state.transcripts[key]?.runs.some((run) => run.state === "failed");
const running = (state: ClawtrateState, key: string) =>
  state.transcripts[key]?.runs.find((run) => run.state === "running");
/** Every one of these waits behind the run, and says who sent it. */
const behind = (state: ClawtrateState, key: string, texts: string[]) =>
  texts.every((text) =>
    state.transcripts[key]?.outbox.some(
      (message) => message.text === text && message.status === "queued" && message.from,
    ),
  );

/**
 * The owner's message fails; the owner's next one runs; then Sam's two, the owner's one and one from
 * the device nobody marked wait behind it.
 */
async function waiting() {
  const { owner, sam, nobody, key } = await team();
  const everyone = [owner, sam, nobody];
  for (const who of everyone) await who.apply({ type: "openSession", key });
  await send(owner, key, "Start");
  for (const who of everyone) await until(who.client, (state) => failed(state, key));
  await send(owner, key, "Go");
  const run = await until(owner.client, (state) => running(state, key));
  await send(sam, key, "Two", "queue");
  await send(sam, key, "Two more", "queue");
  await send(owner, key, "Three", "queue");
  await send(nobody, key, "Five", "queue");
  const queued = ["Two", "Two more", "Three", "Five"];
  for (const who of everyone) await until(who.client, (state) => behind(state, key, queued));
  return { owner, sam, nobody, key, run };
}

it("#3617: the iPhone names who sent each message that isn't one's own, over the first of theirs in a row, and in a reply's quote; Try again only on one's own; a stopped run says who stopped it", async () => {
  const { owner, sam, nobody, key, run } = await waiting();
  expect(tryAgain(shown(owner, key))).toBe("offered");
  expect(tryAgain(shown(sam, key))).toBeNull();
  expect(tryAgain(shown(nobody, key))).toBeNull();

  // The failed run's card parts the owner's two; Sam's two that wait together are named once.
  expect(names(shown(owner, key))).toEqual([
    ["Start", null],
    ["Go", null],
    ["Two", "sam"],
    ["Two more", null],
    ["Three", null],
    ["Five", "Someone else"],
  ]);
  expect(names(shown(sam, key))).toEqual([
    ["Start", "The owner"],
    ["Go", "The owner"],
    ["Two", null],
    ["Two more", null],
    ["Three", "The owner"],
    ["Five", "Someone else"],
  ]);
  // A message nobody is known to have sent never reads as one's own, on its own device either.
  expect(names(shown(nobody, key))).toEqual([
    ["Start", "The owner"],
    ["Go", "The owner"],
    ["Two", "sam"],
    ["Two more", null],
    ["Three", "The owner"],
    ["Five", "Someone else"],
  ]);
  expect(quoted(sam.client.state, key, "Start")).toBe("The owner");
  expect(quoted(owner.client.state, key, "Start")).toBe("You");

  await sam.apply({ type: "stopRun", key, runId: run.id });
  for (const [who, line] of [
    [sam, "You stopped this."],
    [owner, "sam stopped this."],
    [nobody, "sam stopped this."],
  ] as const) {
    await until(who.client, () => stopLines(shown(who, key)).length > 0);
    const rows = shown(who, key);
    expect(stopLines(rows)).toEqual([line]);
    // It belongs to the run: no time of its own stands over it.
    const at = rows.findIndex((row) => row.kind === "engine-line");
    expect(rows[at - 1]?.kind).not.toBe("stamp");
  }
  // Sam's message, out of the queue once the run stopped, is named in a reply's quote too.
  await until(owner.client, (state) =>
    state.transcripts[key]?.items.some((item) =>
      item.blocks.some((block) => block.kind === "text" && block.text === "Two"),
    ),
  );
  expect(quoted(owner.client.state, key, "Two")).toBe("sam");
});

it("#3617: on iPhone a device nobody marked keeps Edit, Cancel and Tell it now on a waiting message", async () => {
  const { nobody, key } = await waiting();
  // The engine refuses only a Member someone else's message, so it marks none for this device.
  expect(buttons(shown(nobody, key))).toEqual([
    ["Two", ALL],
    ["Two more", ALL],
    ["Three", ALL],
    ["Five", ALL],
  ]);
});

it("#3617: on iPhone a person whose waiting or held message carries cantChange gets no Edit, Cancel or Tell it now", async () => {
  const { sam, key } = await waiting();
  expect(buttons(shown(sam, key))).toEqual([
    ["Two", ALL],
    ["Two more", ALL],
    ["Three", []],
    ["Five", []],
  ]);
  const { outbox } = sam.client.state.transcripts[key]!;
  expect(outbox.filter((each) => each.cantChange).map((each) => each.text)).toEqual([
    "Three",
    "Five",
  ]);
  // Held for an answer, the same message offers the same.
  const held = (text: string) =>
    outgoingRow({ ...outbox.find((each) => each.text === text)!, status: "held" }, true).actions;
  expect(held("Three")).toEqual([]);
  expect(held("Two")).toEqual([
    { label: "Edit", command: "takeBackMessage" },
    { label: "Cancel", command: "cancelQueued" },
  ]);
});

it("#3617: on iPhone Try again is hidden for a bot that takes no message of this person's", async () => {
  const { me, key } = await alone([FAILS]);
  await me.apply({ type: "openSession", key });
  await send(me, key, "Start");
  await until(me.client, (state) => failed(state, key));
  const rows = rowsOf(me, key);
  expect(tryAgain(withTeam(rows, {}))).toBe("offered");
  expect(tryAgain(withTeam(rows, { cantChat: true }))).toBeNull();
});

it("#3617: with one person on the engine the iPhone names nobody, and offers Try again, Edit, Cancel and Tell it now as before", async () => {
  const { me, key } = await alone(TURNS);
  await connected(me.client);
  await me.apply({ type: "openSession", key });
  await send(me, key, "Start");
  await until(me.client, (state) => failed(state, key));
  expect(tryAgain(shown(me, key))).toBe("offered");
  await send(me, key, "One");
  const run = await until(me.client, (state) => running(state, key));
  await send(me, key, "Two", "queue");
  await send(me, key, "Three", "queue");
  await until(me.client, (state) =>
    ["Two", "Three"].every((text) =>
      state.transcripts[key]?.outbox.some((each) => each.text === text && each.status === "queued"),
    ),
  );
  await me.apply({ type: "stopRun", key, runId: run.id });
  await until(me.client, (state) => {
    const stopped = state.transcripts[key]?.runs.find(({ id }) => id === run.id);
    return stopped && isTerminal(stopped.state);
  });

  const { state } = me.client;
  const transcript = state.transcripts[key]!;
  const rows = rowsOf(me, key);
  // The same rows, each the same object, so nothing is drawn again.
  withTeam(rows, state.bots[0]!).forEach((row, at) => expect(row).toBe(rows[at]));
  expect(names(rows).every(([, named]) => named === null)).toBe(true);
  expect(buttons(rows).filter(([text]) => text === "Two" || text === "Three")).toEqual([
    ["Two", ALL],
    ["Three", ALL],
  ]);
  expect(stopLines(rows)).toEqual([]);
  expect(quoted(state, key, "Start")).toBe("You");
  expect(JSON.stringify(transcript)).not.toContain('"from"');
  expect(makesBots(state)).toBe(true);
});

it("#3617: on an engine with no bots the iPhone tells a Member who can make the first, and its owner where it has none", async () => {
  const { owner, sam } = await team();
  for (const { id } of await until(owner.client, (state) => state.bots.length > 0 && state.bots))
    await owner.client.command("bot.remove", { botId: id, stopWork: true });
  await until(sam.client, (state) => state.bots.length === 0 && state.discovery.status === "ready");
  await until(owner.client, (state) => state.bots.length === 0);
  const note = ({ bots, discovery, connection, ...rest }: ClawtrateState) =>
    listNote(bots.length, discovery, engineMachine(connection), makesBots({ bots, ...rest }));
  expect(note(sam.client.state)).toEqual({
    title: NO_BOTS_WORDS.title,
    body: NO_BOTS_WORDS.who,
    state: "empty",
  });
  expect(note(owner.client.state)?.title).not.toBe(NO_BOTS_WORDS.title);
});

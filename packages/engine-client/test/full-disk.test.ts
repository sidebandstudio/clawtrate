// What a person is told when the disk of the engine's computer is full, and when the engine itself
// fails at a request in any other way: in words, never the bare "failed", a path or a system's code.
// The full disk is SQLite's own error, in the transaction that keeps the write: the engine's
// connection may take no more pages. Every name and word is made up.
import type * as Fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import type { ScriptStep } from "@clawtrate/agents";
import { EngineRecord } from "@clawtrate/engine";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { bot, engine, peer, stamp, until, type Peer } from "./engine.ts";

const disk = vi.hoisted(() => ({ folders: false }));
vi.mock("node:fs", async (original) => {
  const real = await original<typeof Fs>();
  return {
    ...real,
    mkdirSync: (...args: Parameters<typeof real.mkdirSync>) => {
      if (disk.folders && String(args[0]).includes("/bots/"))
        throw Object.assign(new Error("ENOSPC: /private/home"), { code: "ENOSPC" });
      return real.mkdirSync(...args);
    },
  };
});

const CHAT = "The computer that keeps this chat is full. Make some room there, then try again.";
const BOTS = "The computer your bots live on is full. Make some room there, then try again.";

/** Whether the engine's disk has no room; its record then takes no write. */
let full = false;
const exec = DatabaseSync.prototype.exec;
beforeEach(() => {
  const writing = new WeakSet<DatabaseSync>();
  vi.spyOn(DatabaseSync.prototype, "exec").mockImplementation(function (
    this: DatabaseSync,
    sql: string,
  ) {
    if (sql === "BEGIN IMMEDIATE") writing.add(this);
    else if (sql === "BEGIN DEFERRED") writing.delete(this);
    else if (sql === "COMMIT" && full && writing.has(this)) {
      exec.call(this, "PRAGMA max_page_count = 1");
      try {
        // More than the pages it has: SQLite says that the disk is full.
        exec.call(this, "CREATE TABLE no_room AS SELECT zeroblob(4000000) AS bytes");
      } finally {
        exec.call(this, "PRAGMA max_page_count = 4294967294");
      }
    }
    return exec.call(this, sql);
  });
});
afterEach(() => {
  full = false;
  disk.folders = false;
  vi.restoreAllMocks();
});

const why = (sent: Promise<unknown>) =>
  sent.then(
    () => null,
    (error: unknown) => (error as Error).message,
  );
/** What the engine keeps of the person's own words in the chat. */
const said = (me: Peer, key: string) =>
  me.client
    .record(key)!
    .messages.filter(({ role }) => role === "person")
    .map(({ text }) => text);

const SAYS: ScriptStep[] = [{ type: "say", pieces: ["Done."] }];
const ASKS: ScriptStep[] = [
  { type: "ask", id: "q", kind: "question", prompt: "Which bed?" },
  {
    ...{ type: "ask", id: "a", kind: "approval", prompt: "Water it?" },
    options: [
      { id: "approved", label: "Allow" },
      { id: "denied", label: "Decline" },
    ],
  },
  ...SAYS,
];

async function chat(turns: ScriptStep[][]) {
  const lines: string[] = [];
  const e = await engine(turns, { log: (line) => void lines.push(line) });
  const me = await peer(e.address);
  const botId = await bot(me);
  const { key } = await me.apply({ type: "createTask", botId, text: "Hello", label: null });
  await until(me.client, (state) => state.transcripts[key]?.runs[0]);
  const send = (text: string) =>
    me.apply({ type: "sendMessage", key, text, mode: "auto", attachmentIds: [] });
  return { e, me, botId, key, send, lines };
}

it("#7094: a message on a full disk says so and isn't kept, and goes once when it is sent again with room", async () => {
  const { me, key, send, lines } = await chat([SAYS, SAYS]);
  await until(me.client, (state) => state.transcripts[key]?.runs[0]?.state === "completed");
  full = true;
  expect(await why(send("Count the beds."))).toBe(CHAT);
  // Nothing of it stands in the chat: the app gives the words back to the box.
  expect(said(me, key)).toEqual(["Hello"]);
  full = false;
  expect(await why(send("Count the beds."))).toBeNull();
  await until(me.client, (state) => state.transcripts[key]?.runs[1]?.state === "completed");
  expect(said(me, key)).toEqual(["Hello", "Count the beds."]);
  // The log says what failed, and neither where nor what was written.
  expect(lines.filter((line) => line.startsWith("message.send"))).toEqual([
    "message.send failed in the engine: Error ERR_SQLITE_ERROR 13.",
  ]);
});

it("#7094: an answer and an approval on a full disk say so, their cards stay open, and each is taken once with room", async () => {
  const { me, key } = await chat([ASKS]);
  const question = await until(me.client, (state) => state.transcripts[key]?.questions[0]);
  const answer = () =>
    me.apply({
      ...{ type: "answerQuestion", key, questionId: question.id },
      answers: { answer: ["The north one"] },
    });
  full = true;
  expect(await why(answer())).toBe(CHAT);
  expect(me.client.state.transcripts[key]?.questions[0]?.status).toBe("pending");
  full = false;
  expect(await why(answer())).toBeNull();
  const approval = await until(me.client, (state) => state.transcripts[key]?.approvals[0]);
  const allow = () =>
    me.apply({
      ...{ type: "resolveApproval", key, approvalId: approval.id },
      ...{ decision: "allow-once", expiresInDays: null },
    });
  full = true;
  expect(await why(allow())).toBe(CHAT);
  expect(me.client.state.transcripts[key]?.approvals[0]?.status).toBe("pending");
  full = false;
  expect(await why(allow())).toBeNull();
  await until(me.client, (state) => state.transcripts[key]?.runs[0]?.state === "completed");
  expect(said(me, key)).toEqual(["Hello", "The north one"]);
});

it("#7094: a new bot on a full disk isn't made, whether its record or its folder has no room", async () => {
  const { me } = await chat([SAYS]);
  const names = () => me.client.state.bots.map(({ name }) => name);
  full = true;
  expect(await why(bot(me, "Moss"))).toBe(BOTS);
  expect(names()).toEqual(["Ada"]);
  full = false;
  disk.folders = true;
  expect(await why(bot(me, "Moss"))).toBe(
    "The computer your bots live on is full. Make some room there. " +
      "Its folder couldn't be made. Try again.",
  );
});

it("#7095: Create pressed again on a full disk lists one bot, and with room makes that one, with the chat it had", async () => {
  const { me } = await chat([SAYS]);
  const moss = () => me.client.state.bots.filter(({ name }) => name === "Moss");
  const chatOf = () => me.client.state.tasksByBot[moss()[0]!.id]?.map(({ key }) => key);
  disk.folders = true;
  expect(await why(bot(me, "Moss"))).not.toBeNull();
  const [failed] = moss();
  const keys = chatOf();
  expect(keys).toHaveLength(1);
  expect(await why(bot(me, "Moss"))).not.toBeNull();
  expect(moss().map(({ id }) => id)).toEqual([failed!.id]);
  disk.folders = false;
  expect(await bot(me, "Moss")).toBe(failed!.id);
  // What an app keeps for that chat, such as words not sent yet, is still its own.
  expect([moss().length, chatOf()]).toEqual([1, keys]);
  expect(await why(bot(me, "Moss"))).toBe("Another bot is already called Moss.");
});

it("#7094: a routine on a full disk isn't saved, and is saved once with room", async () => {
  const { me, botId } = await chat([SAYS]);
  await until(me.client, (state) => state.routines.status === "loaded");
  const save = () =>
    me.apply({
      type: "createRoutine",
      input: {
        ...{ botId, name: "Morning check", text: "Look at the beds." },
        schedule: { kind: "every", everyMs: 3_600_000, expr: null, tz: null, at: null, name: null },
        ...{ target: "isolated", delivery: "none" },
      },
      ...{ key: "morning", stamp: stamp(me.client) },
    });
  full = true;
  expect(await save()).toEqual({ status: "refused", error: BOTS });
  expect(me.client.state.routines.routines).toEqual([]);
  full = false;
  expect(await save()).toMatchObject({ status: "saved" });
  await until(me.client, (state) => state.routines.routines.length > 0);
  expect(me.client.state.routines.routines.map(({ name }) => name)).toEqual(["Morning check"]);
});

it("#7094: an error after a message was kept is no refusal: the message went, once", async () => {
  const { me, key, send } = await chat([SAYS, SAYS]);
  await until(me.client, (state) => state.transcripts[key]?.runs[0]?.state === "completed");
  const { commit } = EngineRecord.prototype;
  let late = 0;
  vi.spyOn(EngineRecord.prototype, "commit").mockImplementation(function (
    this: EngineRecord,
    command,
  ) {
    const kept = commit.call(this, command);
    if (command.kind === "message.send" && late++ === 0) throw new Error("late: /private/home");
    return kept;
  });
  expect(await why(send("Count the beds."))).toBeNull();
  await until(me.client, (state) => state.transcripts[key]?.runs[1]?.state === "completed");
  expect(said(me, key)).toEqual(["Hello", "Count the beds."]);
});

it("#7094: any other fault says nothing was done where that is known, and is told to the log once a minute", async () => {
  const { e, me, key, send, lines } = await chat([SAYS]);
  await until(me.client, (state) => state.transcripts[key]?.runs[0]?.state === "completed");
  const { commit } = EngineRecord.prototype;
  vi.spyOn(EngineRecord.prototype, "commit").mockImplementation(function (
    this: EngineRecord,
    command,
  ) {
    if (command.kind !== "message.send") return commit.call(this, command);
    throw Object.assign(new Error("EIO: /private/home"), { code: "EIO" });
  });
  const said = "Clawtrate couldn't do this. Try again.";
  for (let n = 0; n < 3; n++) expect(await why(send("Count the beds."))).toBe(said);
  const line = "message.send failed in the engine: Error EIO.";
  expect(lines.filter((each) => each.startsWith("message.send"))).toEqual([line]);
  e.clock.advance(60_000);
  expect(await why(send("Count the beds."))).toBe(said);
  expect(lines.filter((each) => each.startsWith("message.send"))).toEqual([line, line]);
});

it("#7094: a call says that it isn't known whether it was done, since it can write outside the record", async () => {
  const { me, key } = await chat([SAYS]);
  const done = await until(
    me.client,
    (state) => state.transcripts[key]?.runs[0]?.state === "completed" && state.transcripts[key],
  );
  const messageId = done.items.find(({ role }) => role === "assistant")!.messageId!;
  const keep = () => me.client.call("message.save", { messageId, saved: true });
  const unknown = "It isn't known whether this was done. Check before you try again.";
  full = true;
  expect(await why(keep())).toBe(`The computer that keeps this chat is full. ${unknown}`);
  full = false;
  vi.spyOn(EngineRecord.prototype, "saveAnswer").mockImplementationOnce(() => {
    throw new Error("EIO: /private/home");
  });
  expect(await why(keep())).toBe(unknown);
  expect(await why(keep())).toBeNull();
});

it("#7094: an engine from before says only that it failed: the app says what it can know of it", async () => {
  const { e, key } = await chat([SAYS]);
  const me = await peer(e.address, {
    reshape(frame) {
      if ((frame.t === "result" || frame.t === "answer") && frame.ok === false)
        frame.reason = "failed";
    },
  });
  await until(me.client, (state) => state.connection.status === "connected");
  const gone = { messageId: "none", taskId: key };
  expect(await why(me.client.command("message.unlink", gone))).toBe(
    "It isn't known whether this was done. Check before you try again.",
  );
  expect(await why(me.client.read("bot.file", { botId: "none", name: "x" }))).toBe(
    "Clawtrate couldn't do this. Try again.",
  );
  // An Undo it couldn't finish keeps its own sentence, and can be pressed again.
  const undo = { botId: "none", changeId: "none", stamp: stamp(me.client) };
  await expect(me.apply({ type: "undoBotSetting", ...undo } as never)).rejects.toMatchObject({
    message: "the change couldn't be saved. Try again.",
    kind: "undo-unfinished",
  });
});

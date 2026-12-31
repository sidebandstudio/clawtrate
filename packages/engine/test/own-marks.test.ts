// What each person on a shared engine has read, and their reactions (#3617). Each person here is a
// stand-in written into the record, and no agent runs.
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { UNREAD_FOR, UNREAD_RUNS } from "../src/checkins/unread.ts";
import { unmarkedChanges } from "../src/devices/writes.ts";
import { ENGINE_PROTOCOL, type EngineRecord } from "../src/index.ts";
import { migrateTo, openDatabase, UNREAD_CHATS_MIGRATION } from "../src/schema.ts";
import type { From } from "../src/turns/speaker.ts";
import { REACTION_TOO_MANY, type Scope } from "../src/wire/frames.ts";
import { addDevice, addPerson, recordPath, testRecord } from "./helpers.ts";
import { connect, manualClock, markOwn, owner, serve, type Frame, type Peer } from "./socket.ts";

const FROM = {
  me: { allowed: "owner", owner: true },
  kit: { allowed: "manage", owner: false, person: "kit" },
  sam: { allowed: "operate", owner: false, person: "sam" },
} satisfies Record<string, From>;
type Person = keyof typeof FROM;
const DEVICES: Scope[] = ["read", "operate", "manage"];

async function until(peer: Peer, match: (frame: Frame) => boolean): Promise<Frame> {
  for (;;) {
    const frame = await peer.next();
    if (match(frame)) return frame;
  }
}

let ids = 0;
async function request(peer: Peer, kind: string, payload: Frame, t = "command") {
  const id = `ask-${++ids}`;
  peer.send({ t, id, kind, payload });
  return until(peer, (frame) => (frame.t === "result" || frame.t === "answer") && frame.id === id);
}

async function chatsOf(peer: Peer): Promise<Frame[]> {
  peer.send({ t: "follow", stream: "shell" });
  const shell = await until(peer, (frame) => frame.t === "shell");
  peer.send({ t: "unfollow", stream: "shell" });
  return shell.tasks as Frame[];
}

/** The chat as the peer is sent it, left followed. */
async function open(peer: Peer, taskId: string): Promise<Frame & { messages: Frame[] }> {
  peer.send({ t: "follow", stream: "task", taskId });
  const frame = await until(peer, (each) => each.t === "task.snapshot" && each.taskId === taskId);
  return frame as Frame & { messages: Frame[] };
}

async function close(peer: Peer, taskId: string): Promise<void> {
  peer.send({ t: "unfollow", stream: "task", taskId });
  // Answered once the engine has taken it.
  await request(peer, "checkins.list", { botId: "ada" }, "read");
}

/** The events the peer was sent of the chat, from its frame `from` on, once it has been answered. */
async function eventsSent(peer: Peer, from = 0): Promise<{ kind: string; payload: Frame }[]> {
  await request(peer, "checkins.list", { botId: "ada" }, "read");
  return peer.texts
    .slice(from)
    .map((text) => JSON.parse(text) as Frame)
    .flatMap(({ t, events }) => (t === "task.events" ? events : []) as never[]);
}

/** A record with two bots, and the apps of the owner, a Manager, a Member and nobody. */
async function engine() {
  const path = recordPath();
  const record: EngineRecord = testRecord(path, { newId: randomUUID });
  onTestFinished(() => record.close());
  const db = new DatabaseSync(path);
  onTestFinished(() => db.close());
  for (const id of ["ada", "bo"])
    db.prepare(
      `INSERT INTO bots (id, name, picture_json, agent, permissions, created_at, status, subscription)
       VALUES (?, ?, 'null', 'codex', 'full', 0, 'ready', 'codex')`,
    ).run(id, id);
  let at = 1000;
  const done = (kind: string, payload: Frame, from?: From) => {
    const command = { id: randomUUID(), kind, payload, at: ++at, ...(from && { from }) };
    const result = record.commit(command);
    expect(result.receipt.status, `${kind}: ${result.receipt.error}`).toBe("accepted");
    return result;
  };
  const chat = (from: From) =>
    String(done("task.create", { botId: "ada" }, from).events[0]!.taskId);
  const send = (taskId: string, from: From) =>
    done("message.send", { taskId, text: "Hello" }, from).receipt.made[0]!;
  const turnOf = (messageId: string) => record.view((state) => state.turnOfMessage(messageId))!.id;
  /** A message there of `from`'s with its turn running. */
  const running = (taskId: string, from: From) => {
    const turnId = turnOf(send(taskId, from));
    done("turn.begin", { turnId, subscriptionId: "codex", canSteer: false });
    return turnId;
  };
  const say = (turnId: string) => {
    const messageId = randomUUID();
    done("turn.message", { turnId, messageId, text: "Here.", whole: true });
    return messageId;
  };
  const end = (turnId: string) => done("turn.end", { turnId, status: "finished" });
  const ask = (turnId: string, kind: "question" | "approval") => {
    const requestId = randomUUID();
    const options = ["allow_once", "decline"].map((id) => ({ id, label: id }));
    done("turn.request", { turnId, requestId, kind, prompt: "Which?", options, status: "open" });
    return requestId;
  };
  /** An answer in a chat of `from`'s, its run over. */
  const answered = (from: From, taskId = chat(from)) => {
    const turnId = running(taskId, from);
    const messageId = say(turnId);
    end(turnId);
    return { taskId, turnId, messageId };
  };
  const tokens = {
    kit: addDevice(record, db, "kit", DEVICES),
    sam: addDevice(record, db, "sam", DEVICES),
    nobody: addDevice(record, db, null, DEVICES),
    marked: addDevice(record, db, null, DEVICES, true),
  };
  const { port } = await serve(record, { readers: record.readers() });
  const enter = async (credential: string) => {
    const peer = await connect(port);
    peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential });
    await until(peer, (frame) => frame.t === "welcome");
    return peer;
  };
  const peers = {
    me: await owner(port),
    marked: await enter(tokens.marked),
    kit: await enter(tokens.kit),
    sam: await enter(tokens.sam),
    nobody: await enter(tokens.nobody),
  };
  const team = () => {
    addPerson(db, "kit", "manager");
    addPerson(db, "sam", "member");
  };
  /** On whose devices the chat shows unread. */
  const unreadFor = async (taskId: string) => {
    const each: string[] = [];
    for (const [name, peer] of Object.entries(peers)) {
      const task = (await chatsOf(peer)).find(({ id }) => id === taskId)!;
      if (task.unread) each.push(name);
      else expect(task).not.toHaveProperty("markedUnreadAt");
    }
    return each;
  };
  const mark = (peer: Peer, taskId: string, unread: boolean) =>
    request(peer, "task.mark", { taskId, unread });
  /** The chat unread for the owner, the Manager and the Member. */
  const unreadForAll = (taskId: string) => {
    for (const who of Object.values(FROM)) done("task.mark", { taskId, unread: true }, who);
  };
  return {
    ...{ record, db, done, chat, send, turnOf, running, say, end, ask, answered },
    ...{ peers, team, unreadFor, mark, unreadForAll },
  };
}

it("#8406: a reply that is only a file leaves the chat unread, and a branch's copy of it doesn't", async () => {
  const e = await engine();
  const taskId = e.chat(FROM.me);
  const turnId = e.running(taskId, FROM.me);
  const file = { name: "chart.png", type: "image/png", size: 10, hash: "a".repeat(64) };
  e.done("file.send", { taskId, ...file, caption: "" });
  e.end(turnId);
  await vi.waitFor(async () => expect(await e.unreadFor(taskId)).toContain("me"));

  const { messageId } = e.answered(FROM.me, taskId);
  const branch = e.done("task.branch", { taskId, messageId }, FROM.me).events[0]!.taskId!;
  expect(await e.unreadFor(branch)).toEqual([]);
});

it("#6512: saved answers exclude running, stopped and progress messages and bound large previews", async () => {
  const e = await engine();
  const { me } = e.peers;
  const taskId = e.chat(FROM.me);
  const save = (messageId: string) => me.call("message.save", { messageId, saved: true });
  const stopped = e.running(taskId, FROM.me);
  const partial = randomUUID();
  e.done("turn.message", { turnId: stopped, messageId: partial, text: "Still", whole: false });
  expect(await save(partial)).toMatchObject({ ok: false });
  const whole = e.say(stopped);
  expect(await save(whole)).toMatchObject({ ok: false });
  e.done("turn.end", { turnId: stopped, status: "stopped" });
  for (const id of [whole, partial]) expect(await save(id)).toMatchObject({ ok: false });

  const turnId = e.running(taskId, FROM.me);
  const note = e.say(turnId);
  e.done("turn.progress", { turnId, messageIds: [note], progress: true });
  const messageId = randomUUID();
  const text = "A\u0000B" + "x".repeat(196) + "𐐀" + "\t".repeat(32567) + "𐐀Last line.";
  e.done("turn.message", { turnId, messageId, text, whole: true });
  e.end(turnId);
  expect(await save(note)).toMatchObject({ ok: false });
  expect(await save(messageId)).toMatchObject({ ok: true });
  const read = (payload: Frame) => request(me, "messages.saved", payload, "read");
  const preview = text.slice(0, 201);
  expect(await read({ limit: 200 })).toMatchObject({
    value: { answers: [{ messageId, text: preview, nextOffset: Buffer.byteLength(preview) }] },
  });
  const first = text.slice(0, -10);
  const offset = Buffer.byteLength(first);
  expect(await read({ messageId })).toMatchObject({
    value: { answers: [{ messageId, text: first, nextOffset: offset }] },
  });
  const rest = await read({ messageId, offset });
  expect(rest).toMatchObject({ value: { answers: [{ messageId, text: "Last line." }] } });
  expect(rest).not.toHaveProperty("value.answers.0.nextOffset");
  for (const offset of [-1, 0.5, null, "1"]) {
    expect(await read({ messageId, offset })).toMatchObject({ ok: false });
  }
  expect(await read({ offset: 1 })).toMatchObject({ ok: false });
  expect(await read({ messageId: note })).toMatchObject({ value: { answers: [] } });
  expect(Object.keys(e.db.prepare("SELECT * FROM saved_answers").get()!)).toEqual([
    "person_id",
    "message_id",
    "saved_at",
    "save_id",
  ]);
});

it("#6512: a saved answer can't be read from inside a character", async () => {
  const e = await engine();
  const { me } = e.peers;
  const turnId = e.running(e.chat(FROM.me), FROM.me);
  const messageId = randomUUID();
  e.done("turn.message", { turnId, messageId, text: "𐐀Here.", whole: true });
  e.end(turnId);
  expect(await me.call("message.save", { messageId, saved: true })).toMatchObject({ ok: true });
  const read = (offset: number) => request(me, "messages.saved", { messageId, offset }, "read");
  for (const offset of [1, 2, 3]) expect(await read(offset)).toMatchObject({ ok: false });
  expect(await read(4)).toMatchObject({ value: { answers: [{ text: "Here." }] } });
  expect(await read(9)).toMatchObject({ value: { answers: [{ text: "" }] } });
});

it("#6512: a bot missing its folder still has readable answers to save and read", async () => {
  const e = await engine();
  const { taskId, messageId } = e.answered(FROM.me);
  const { me } = e.peers;
  e.done("bot.folder", { botId: "ada", missing: true });
  expect(e.record.shell().bots.find((bot) => bot.id === "ada")).toMatchObject({ status: "failed" });
  expect((await open(me, taskId)).messages).toContainEqual(
    expect.objectContaining({ id: messageId }),
  );
  expect(await me.call("message.save", { messageId, saved: true })).toMatchObject({ ok: true });
  for (const payload of [{}, { messageId }])
    expect(await request(me, "messages.saved", payload, "read")).toMatchObject({
      value: { answers: [{ messageId, text: "Here." }] },
    });
});

it("#6512: saved answers stay available when the task is settled without reopening it", async () => {
  const e = await engine();
  const { taskId, messageId } = e.answered(FROM.me);
  const { me } = e.peers;
  expect(await me.call("message.save", { messageId, saved: true })).toMatchObject({ ok: true });
  e.done("task.rename", { taskId, title: "Seed order" }, FROM.me);
  e.done("task.archive", { taskId }, FROM.me);
  for (const payload of [{}, { messageId }])
    expect(await request(me, "messages.saved", payload, "read")).toMatchObject({
      value: { answers: [{ archivedTitle: "Seed order", messageId, text: "Here." }] },
    });
  expect((await chatsOf(me)).some((task) => task.id === taskId)).toBe(false);
});

it("#6512: a saved answer names its chat, and says when it is settled and this person can't restore it", async () => {
  const e = await engine();
  e.team();
  const { me, kit, sam } = e.peers;
  const { taskId, messageId } = e.answered(FROM.me);
  e.done("task.rename", { taskId, title: "Seed order" }, FROM.me);
  for (const peer of [me, kit, sam])
    expect(await peer.call("message.save", { messageId, saved: true })).toMatchObject({ ok: true });
  const read = async (peer: Peer) => {
    const { value } = await request(peer, "messages.saved", {}, "read");
    const { title, archivedTitle, cantChange } = (value as { answers: Frame[] }).answers[0]!;
    return { title, archivedTitle, cantChange };
  };
  for (const peer of [me, kit, sam]) expect(await read(peer)).toEqual({ title: "Seed order" });
  e.done("task.archive", { taskId }, FROM.me);
  const settled = { title: "Seed order", archivedTitle: "Seed order" };
  for (const peer of [me, kit]) expect(await read(peer)).toEqual(settled);
  expect(await read(sam)).toEqual({ ...settled, cantChange: true });
  expect(await request(sam, "task.restore", { taskId })).toMatchObject({ ok: false });
});

it("#6512: saved answers can only be removed by the save the reader saw, including within a clock tick", async () => {
  const e = await engine();
  const { messageId } = e.answered(FROM.me);
  const kinds = new Set(["codex"]);
  const save = () => e.record.saveAnswer(null, kinds, { messageId, saved: true }, 100);
  const remove = (saveId?: string) =>
    e.record.saveAnswer(null, kinds, { messageId, saved: false, saveId }, 100);
  const selected = () => e.record.savedAnswers(null, kinds, { messageId }).value!.answers[0]!;
  save();
  const first = selected();
  expect(first.saveId).toEqual(expect.any(String));
  save();
  expect(selected()).toEqual(first);
  expect(remove()).toHaveProperty("refused");
  expect(remove(first.saveId)).toHaveProperty("value");
  save();
  const again = selected();
  expect(again.saveId).not.toBe(first.saveId);
  expect(remove(first.saveId)).toHaveProperty("refused");
  expect(selected()).toEqual(again);
});

it("#6512: saved answers are private to one person and disappear when access ends", async () => {
  const e = await engine();
  e.team();
  const { me, marked, kit, sam, nobody } = e.peers;
  const { taskId, messageId } = e.answered(FROM.me);
  const list = (peer: Peer) => request(peer, "messages.saved", { personId: "sam" }, "read");
  const save = (peer: Peer, saved: boolean) =>
    peer.call("message.save", { messageId, saved, saveId: "foreign", personId: "sam" });
  const empty = { ok: true, value: { answers: [], next: null } };
  const kept = { ok: true, value: { answers: [{ taskId, messageId, text: "Here." }] } };
  e.unreadForAll(taskId);
  const before = await e.unreadFor(taskId);
  const sequence = e.record.shell().sequence;
  expect(await save(sam, true)).toMatchObject({ ok: true });
  expect(await list(sam)).toMatchObject(kept);
  expect(await list(me)).toMatchObject(empty);
  expect(await list(kit)).toMatchObject(empty);
  expect(
    await request(kit, "messages.saved", { messageId, personId: "sam" }, "read"),
  ).toMatchObject(empty);
  expect(await list(nobody)).toMatchObject({ ok: false });
  expect(await save(kit, false)).toMatchObject({ ok: true });
  expect(await list(sam)).toMatchObject(kept);
  expect(await save(me, true)).toMatchObject({ ok: true });
  expect(await list(marked)).toMatchObject(kept);
  expect(await e.unreadFor(taskId)).toEqual(before);
  expect(e.record.eventsAfter(sequence)).toEqual([]);

  expect(await sam.call("connection.understands", { agents: ["claude"] })).toMatchObject({
    ok: true,
  });
  expect(await list(sam)).toMatchObject(empty);
  expect(await sam.call("connection.understands", { agents: ["codex"] })).toMatchObject({
    ok: true,
  });
  e.db.exec("UPDATE bots SET status = 'removed' WHERE id = 'ada'");
  expect(await list(sam)).toMatchObject(empty);
  expect(await save(kit, true)).toMatchObject({ ok: false });
  e.db.exec("UPDATE bots SET status = 'ready' WHERE id = 'ada'");
  expect(await list(sam)).toMatchObject(kept);
  expect(await request(me, "person.remove", { personId: "sam" })).toMatchObject({ ok: true });
  expect(await until(sam, (each) => each.t === "refused")).toMatchObject({ reason: "revoked" });
  expect(e.db.prepare("SELECT * FROM saved_answers WHERE person_id = 'sam'").all()).toEqual([]);
  expect(await list(me)).toMatchObject(kept);
  expect(await list(kit)).toMatchObject(empty);
});

describe("#3617: each person has their own read marks", () => {
  it("#6366: the task list distinguishes a partial reply from its end at the same time", async () => {
    const e = await engine();
    const taskId = e.chat(FROM.me);
    const turnId = e.running(taskId, FROM.me);
    const messageId = randomUUID();
    const row = () => e.record.shell().tasks.find((task) => task.id === taskId)!;
    e.done("turn.message", { turnId, messageId, text: "Here", whole: false });
    const partial = row();
    expect(partial.replyInProgress).toBe(true);
    e.done("turn.message", { turnId, messageId, text: "Here it is.", whole: true });
    expect(row().replyInProgress).toBeUndefined();
    expect(row().lastMessageAt).toBe(partial.lastMessageAt);
  });

  it.each(["step", "question"])(
    "#6366: a delayed read from a member after a new %s",
    async (what) => {
      const e = await engine();
      e.team();
      const taskId = e.chat(FROM.sam);
      const turnId = e.running(taskId, FROM.sam);
      e.say(turnId);
      const readThrough = e.record.snapshot(taskId).sequence;
      if (what === "question") e.ask(turnId, "question");
      else
        e.done("turn.item", {
          turnId,
          itemId: "step",
          kind: "command",
          title: "List files",
          status: "completed",
        });
      const payload = { taskId, unread: false, ifMarkedAt: null, readThrough };
      const read = e.done("task.mark", payload, FROM.sam);
      expect(read.events).toHaveLength(what === "question" ? 0 : 1);
      expect(await e.unreadFor(taskId)).toEqual(what === "question" ? ["sam"] : []);
    },
  );

  it.each(["me", "sam"] as const)(
    "#6366: an older read in flight preserves a newer unread mark for %s",
    async (who) => {
      const e = await engine();
      e.team();
      const from = FROM[who];
      const taskId = e.chat(from);
      const mark = (unread: boolean) => e.done("task.mark", { taskId, unread }, from);
      const read = (ifMarkedAt: number | null) =>
        e.done("task.mark", { taskId, unread: false, ifMarkedAt }, from);
      const first = mark(true).events[0]!.occurredAt;
      mark(false);
      const latest = mark(true).events[0]!.occurredAt;

      expect(read(null).events).toEqual([]);
      expect(read(first).events).toEqual([]);
      expect(await e.unreadFor(taskId)).toEqual(who === "me" ? ["me", "marked"] : [who]);
      expect(read(latest).events).toHaveLength(1);
      expect(await e.unreadFor(taskId)).toEqual([]);
    },
  );

  it.each(["me", "sam"] as const)(
    "#6366: marking an already unread chat again protects the new mark for %s",
    async (who) => {
      const e = await engine();
      e.team();
      const from = FROM[who];
      const { taskId } = e.answered(from);
      const mark = () => e.done("task.mark", { taskId, unread: true }, from);
      const read = (ifMarkedAt: number | null) =>
        e.done("task.mark", { taskId, unread: false, ifMarkedAt }, from);
      const first = mark().events[0]!.occurredAt;
      expect(read(null).events).toEqual([]);
      const second = mark().events[0]!.occurredAt;
      expect(read(first).events).toEqual([]);
      expect(read(second).events).toHaveLength(1);
    },
  );

  it.each([
    ["me", false],
    ["sam", false],
    ["me", true],
    ["sam", true],
  ] as const)(
    "#6366: two marks in the same millisecond stay distinct for %s (read between marks: %s)",
    async (who, clear) => {
      const e = await engine();
      e.team();
      const from = FROM[who];
      const taskId = e.chat(from);
      const mark = (unread = true) =>
        e.record.commit({
          id: randomUUID(),
          kind: "task.mark",
          payload: { taskId, unread },
          at: 2000,
          from,
        });
      const marker = async () =>
        (await chatsOf(e.peers[who])).find(({ id }) => id === taskId)!.markedUnreadAt;
      const read = (ifMarkedAt: unknown) =>
        e.done("task.mark", { taskId, unread: false, ifMarkedAt }, from);
      mark();
      const first = await marker();
      if (clear) mark(false);
      mark();
      expect(read(first).events).toEqual([]);
      expect(read(await marker()).events).toHaveLength(1);
    },
  );

  it("#3617: an answer, a question and an approval make a chat unread only for the person whose chat it is", async () => {
    const e = await engine();
    e.team();
    expect(await e.unreadFor(e.answered(FROM.sam).taskId)).toEqual(["sam"]);
    expect(await e.unreadFor(e.answered(FROM.kit).taskId)).toEqual(["kit"]);
    expect(await e.unreadFor(e.answered(FROM.me).taskId)).toEqual(["me", "marked"]);
    for (const kind of ["question", "approval"] as const) {
      const taskId = e.chat(FROM.sam);
      e.ask(e.running(taskId, FROM.sam), kind);
      expect(await e.unreadFor(taskId), kind).toEqual(["sam"]);
    }
  });

  it("#3617: a chat open on someone else's device is still unread for its person, and one open on their own isn't", async () => {
    const e = await engine();
    e.team();
    const taskId = e.chat(FROM.sam);
    for (const peer of [e.peers.me, e.peers.kit, e.peers.nobody]) await open(peer, taskId);
    e.answered(FROM.sam, taskId);
    expect(await e.unreadFor(taskId)).toEqual(["sam"]);
    await e.mark(e.peers.sam, taskId, false);
    await open(e.peers.sam, taskId);
    e.answered(FROM.sam, taskId);
    expect(await e.unreadFor(taskId)).toEqual([]);
    await close(e.peers.sam, taskId);
    e.answered(FROM.sam, taskId);
    expect(await e.unreadFor(taskId)).toEqual(["sam"]);
  });

  it("#3617: an answer that comes back from another bot is unread for the person whose chat it comes to", async () => {
    const e = await engine();
    e.team();
    for (const who of ["me", "sam"] as const) {
      const taskId = e.chat(FROM[who]);
      const { events } = e.done("task.handTo", { taskId, botId: "bo", text: "Help" }, FROM[who]);
      const handed = events.find(({ kind }) => kind === "task.created")!.taskId!;
      const [turn] = e.record.view((state) => state.activeTurns(handed));
      e.done("turn.begin", { turnId: turn!.id, subscriptionId: "codex", canSteer: false });
      e.done("turn.hand", { turnId: turn!.id, told: [] });
      e.say(turn!.id);
      e.end(turn!.id);
      expect(e.record.snapshot(taskId).messages.at(-1)).toMatchObject({ fromTask: handed });
      expect(await e.unreadFor(taskId)).toEqual(who === "me" ? ["me", "marked"] : ["sam"]);
    }
  });

  it("#3617: a routine's answer is unread for the person whose chat it lands in, whoever ran it", async () => {
    const e = await engine();
    e.team();
    const schedule = { kind: "once", at: 86_400_000 };
    const routine = { botId: "ada", name: "Morning", text: "Plan", target: "new-task", schedule };
    const checkInId = e.done("checkin.create", routine, FROM.sam).receipt.made[0]!;
    const { events } = e.done("checkin.run", { checkInId }, FROM.me);
    const sent = events.find(({ kind }) => kind === "message.sent")!;
    const turnId = e.turnOf(String(sent.payload.messageId));
    e.done("turn.begin", { turnId, subscriptionId: "codex", canSteer: false });
    e.say(turnId);
    expect(await e.unreadFor(sent.taskId!)).toEqual(["sam"]);
  });

  it("#5365: a Member is offered, and may settle and reopen, the old runs of their own routines alone, and one unread for anyone stays", async () => {
    const e = await engine();
    e.team();
    const schedule = { kind: "once", at: 86_400_000 };
    const routine = { botId: "ada", name: "Morning", text: "Plan", target: "new-task", schedule };
    /** A routine of `who`'s with a run whose answer they have read. */
    const ran = (who: Person) => {
      const checkInId = e.done("checkin.create", routine, FROM[who]).receipt.made[0]!;
      const { events } = e.done("checkin.run", { checkInId }, FROM[who]);
      const { taskId, payload } = events.find(({ kind }) => kind === "message.sent")!;
      const turnId = e.turnOf(String(payload.messageId));
      e.done("turn.begin", { turnId, subscriptionId: "codex", canSteer: false });
      e.say(turnId);
      e.end(turnId);
      e.done("task.mark", { taskId, unread: false }, FROM[who]);
      return { checkInId, taskId: taskId! };
    };
    const old = async (peer: Peer, checkInId: string) =>
      (
        await request(
          peer,
          "checkin.runs.old",
          { checkInId, now: 30 * 86_400_000 + 1_000_000 },
          "read",
        )
      ).value;
    const [sams, mine] = [ran("sam"), ran("me")];
    expect(await old(e.peers.sam, sams.checkInId)).toEqual({ taskIds: [sams.taskId] });
    expect(await old(e.peers.sam, mine.checkInId)).toEqual({ taskIds: [] });
    expect(await old(e.peers.nobody, mine.checkInId)).toEqual({ taskIds: [] });
    for (const peer of [e.peers.me, e.peers.kit])
      expect(await old(peer, sams.checkInId)).toEqual({ taskIds: [sams.taskId] });
    // One chat that isn't theirs among them, and none is settled.
    const both = { taskIds: [sams.taskId, mine.taskId], archivedAt: 1 };
    for (const kind of ["tasks.archive", "tasks.restore"])
      for (const peer of [e.peers.sam, e.peers.nobody])
        expect(await request(peer, kind, both), kind).toMatchObject({ ok: false });
    const own = { taskIds: [sams.taskId] };
    const { at: archivedAt, ...settled } = await request(e.peers.sam, "tasks.archive", own);
    expect(settled).toMatchObject({ ok: true, made: [sams.taskId] });
    const undo = { ...own, archivedAt };
    expect(await request(e.peers.sam, "tasks.restore", undo)).toMatchObject({
      ok: true,
      made: [sams.taskId],
    });
    // The Manager still has it unread: nobody settles it with the rest.
    await e.mark(e.peers.kit, sams.taskId, true);
    expect(await old(e.peers.sam, sams.checkInId)).toEqual({ taskIds: [] });
    expect(await request(e.peers.sam, "tasks.archive", own)).toMatchObject({ ok: true, made: [] });
  });

  it("#5463: each person is told of their own routines' unread runs alone, whoever else read them, and only they can keep one on", async () => {
    const e = await engine();
    e.team();
    const schedule = { kind: "once", at: 86_400_000 };
    const routine = { botId: "ada", name: "Morning", text: "Plan", target: "new-task", schedule };
    const made = (who: Person) => e.done("checkin.create", routine, FROM[who]).receipt.made[0]!;
    /** Its last runs, all left unread by their person; the last one's chat. */
    const ran = (checkInId: string) => {
      let last = "";
      for (let run = 0; run < UNREAD_RUNS; run += 1) {
        const { events } = e.done("checkin.run", { checkInId });
        const { taskId, payload } = events.find(({ kind }) => kind === "message.sent")!;
        const turnId = e.turnOf(String(payload.messageId));
        e.done("turn.begin", { turnId, subscriptionId: "codex", canSteer: false });
        e.say(turnId);
        e.end(turnId);
        last = taskId!;
      }
      return last;
    };
    const [sams, kits, mine] = [made("sam"), made("kit"), made("me")];
    const [chat] = [sams, kits, mine].map(ran);
    const now = { now: UNREAD_FOR + 1_000_000 };
    const told = async (peer: Peer) => {
      const { value } = await request(peer, "checkins.unread", now, "read");
      return (value as { routines: Frame[] }).routines.map((each) => {
        // Whose chats they are stays with the engine.
        expect(Object.keys(each).filter((key) => key !== "changeId")).toEqual([
          "checkInId",
          "runs",
        ]);
        return each.checkInId;
      });
    };
    const each = async () => ({
      ...{ sam: await told(e.peers.sam), kit: await told(e.peers.kit) },
      ...{ me: await told(e.peers.me), nobody: await told(e.peers.nobody) },
    });
    const all = { sam: [sams], kit: [kits], me: [mine], nobody: [] };
    expect(await each()).toEqual(all);
    // The owner reads one of Sam's: nothing changes for Sam, and nobody is told.
    await e.mark(e.peers.me, chat!, false);
    expect(await each()).toEqual(all);
    for (const peer of [e.peers.me, e.peers.sam, e.peers.nobody])
      expect(await request(peer, "checkin.keep", { checkInId: kits })).toMatchObject({ ok: false });
    expect(await request(e.peers.kit, "checkin.keep", { checkInId: kits })).toMatchObject({
      ok: true,
    });
    expect(await each()).toEqual({ ...all, kit: [] });
    await e.mark(e.peers.sam, chat!, false);
    expect(await each()).toEqual({ ...all, kit: [], sam: [] });
  });

  it("#5649: the days count from when the routine's own person last opened or marked one of its chats, whoever marks one since", async () => {
    const e = await engine();
    e.team();
    const schedule = { kind: "once", at: 86_400_000 };
    const routine = { botId: "ada", name: "Morning", text: "Plan", target: "new-task", schedule };
    for (const [who, other] of [
      ["sam", "me"],
      ["sam", "kit"],
      ["me", "kit"],
    ] as const) {
      const checkInId = e.done("checkin.create", routine, FROM[who]).receipt.made[0]!;
      const chats = Array.from({ length: UNREAD_RUNS + 1 }, () => {
        const { events } = e.done("checkin.run", { checkInId });
        const { taskId, payload } = events.find(({ kind }) => kind === "message.sent")!;
        const turnId = e.turnOf(String(payload.messageId));
        e.done("turn.begin", { turnId, subscriptionId: "codex", canSteer: false });
        e.say(turnId);
        e.end(turnId);
        return taskId!;
      });
      const named = (now: number) => {
        const read = e.record.readers()["checkins.unread"]!({ now });
        const { routines } = (read as { value: { routines: Frame[] } }).value;
        return routines.some((each) => each.checkInId === checkInId);
      };
      const from = (at: number, said: string) =>
        expect([named(at + UNREAD_FOR - 1), named(at + UNREAD_FOR)], said).toEqual([false, true]);
      const mark = (by: Person, unread: boolean) =>
        e.done("task.mark", { taskId: chats[0]!, unread }, FROM[by]).events[0]!.occurredAt;
      const opened = mark(who, false);
      from(opened, `${who} opened one`);
      // The other one's own mark of the same chat moves nothing, nor does what they do there.
      mark(other, true);
      mark(other, false);
      e.done("task.pin", { taskId: chats[0]!, pinned: true }, FROM[other]);
      from(opened, `${other} marked it after ${who}`);
      from(mark(who, true), `${who} marked it unread`);
    }
  });

  it("#5463: what someone else writes or answers in a run's chat isn't its person opening it, and what they do themselves is", async () => {
    const e = await engine();
    const schedule = { kind: "once", at: 86_400_000 };
    const routine = { botId: "ada", name: "Morning", text: "Plan", target: "new-task", schedule };
    /** 5 runs of `who`'s that nobody opened, the last asking what `by` answers or skips, and its chat. */
    const ran = (who: Person, press?: "answer" | "skip", by?: From) => {
      const checkInId = e.done("checkin.create", routine, FROM[who]).receipt.made[0]!;
      let last = "";
      for (let run = 0; run < UNREAD_RUNS; run += 1) {
        const { events } = e.done("checkin.run", { checkInId });
        const { taskId, payload } = events.find(({ kind }) => kind === "message.sent")!;
        const turnId = e.turnOf(String(payload.messageId));
        e.done("turn.begin", { turnId, subscriptionId: "codex", canSteer: false });
        if (press !== undefined && run === UNREAD_RUNS - 1) {
          const requestId = e.ask(turnId, "approval");
          const answer = { optionId: "allow_once" };
          e.done(
            `request.${press}`,
            { turnId, requestId, ...(press === "answer" && { answer }) },
            by,
          );
        }
        e.say(turnId);
        e.end(turnId);
        last = taskId!;
      }
      return { checkInId, last };
    };
    const named = async () => {
      const read = e.record.readers()["checkins.unread"]!({ now: UNREAD_FOR + 1_000_000 });
      const { routines } = (read as { value: { routines: Frame[] } }).value;
      return routines.map((each) => each.checkInId);
    };
    // From before there was a team, whatever was written is the owner's, also with no sender kept.
    const before = ran("me");
    const sent = e.done("message.send", { taskId: before.last, text: "Thanks." });
    const turnId = e.turnOf(sent.receipt.made[0]!);
    e.done("turn.begin", { turnId, subscriptionId: "codex", canSteer: false });
    e.say(turnId);
    e.end(turnId);
    e.db.prepare("UPDATE messages SET created_at = 0 WHERE id = ?").run(sent.receipt.made[0]!);
    e.team();
    const mine = ran("me");
    const sams = ran("sam");
    const both = [mine.checkInId, sams.checkInId];
    expect(await named()).toEqual(both);
    e.answered(FROM.kit, mine.last);
    e.answered(FROM.me, sams.last);
    expect(await named()).toEqual(both);
    e.answered(FROM.me, mine.last);
    e.answered(FROM.sam, sams.last);
    expect(await named()).toEqual([]);
    const others = (["answer", "skip"] as const).map((press) => ran("sam", press, FROM.me));
    for (const press of ["answer", "skip"] as const) ran("sam", press, FROM.sam);
    expect(await named()).toEqual(others.map(({ checkInId }) => checkInId));
  });

  it("#3617: Mark as read and Mark as unread are for who pressed, on each of their devices, also of someone else's chat", async () => {
    const e = await engine();
    e.team();
    const { taskId } = e.answered(FROM.sam);
    expect(await e.mark(e.peers.kit, taskId, true)).toMatchObject({ ok: true });
    expect(await e.unreadFor(taskId)).toEqual(["kit", "sam"]);
    const marked = async (peer: Peer) =>
      (await chatsOf(peer)).find(({ id }) => id === taskId)!.markedUnreadAt;
    expect(await marked(e.peers.kit)).toEqual(expect.any(Number));
    expect(await marked(e.peers.sam)).toBeUndefined();
    expect(await e.mark(e.peers.sam, taskId, false)).toMatchObject({ ok: true });
    expect(await e.unreadFor(taskId)).toEqual(["kit"]);
    expect(await e.mark(e.peers.marked, taskId, true)).toMatchObject({ ok: true });
    expect(await e.unreadFor(taskId)).toEqual(["me", "marked", "kit"]);
    expect(await e.mark(e.peers.me, taskId, false)).toMatchObject({ ok: true });
    expect(await e.unreadFor(taskId)).toEqual(["kit"]);
    expect((await open(e.peers.kit, taskId)).task).toMatchObject({ unread: true });
    expect((await open(e.peers.sam, taskId)).task).toMatchObject({ unread: false });
  });

  it("#3617: an open chat's app is told of its own person's marks alone", async () => {
    const e = await engine();
    e.team();
    const taskId = e.chat(FROM.sam);
    await e.mark(e.peers.kit, taskId, true);
    const at: Record<string, { sequence: unknown; frames: number }> = {};
    for (const [name, peer] of Object.entries(e.peers)) {
      const { sequence } = await open(peer, taskId);
      at[name] = { sequence, frames: peer.texts.length };
    }
    await e.mark(e.peers.kit, taskId, false);
    await e.mark(e.peers.me, taskId, true);
    e.done("task.pin", { taskId, pinned: true }, FROM.kit);
    const pinned = { kind: "task.pinned", payload: { pinned: true } };
    const byMe = { kind: "task.marked", payload: { unread: true, byPerson: true } };
    const own: Record<string, unknown[]> = {
      kit: [{ kind: "task.marked", payload: { unread: false } }],
      ...{ me: [byMe], marked: [byMe], sam: [], nobody: [] },
    };
    for (const [name, peer] of Object.entries(e.peers)) {
      const { sequence, frames } = at[name]!;
      const sent = async (from: number) =>
        (await eventsSent(peer, from)).map(({ kind, payload }) => ({ kind, payload }));
      expect(await sent(frames), name).toEqual([...own[name]!, pinned]);
      // The same once it follows again from where it was.
      await close(peer, taskId);
      const again = peer.texts.length;
      peer.send({ t: "follow", stream: "task", taskId, after: sequence });
      expect(await sent(again), name).toEqual([...own[name]!, pinned]);
    }
  });

  it("#3617: a new name, a pin, an archive and bringing back read the chat only for who pressed", async () => {
    const e = await engine();
    e.team();
    const { taskId } = e.answered(FROM.sam);
    for (const [kind, payload] of [
      ["task.rename", { taskId, title: "Plans" }],
      ["task.pin", { taskId, pinned: true }],
      ["task.archive", { taskId }],
    ] as const) {
      e.unreadForAll(taskId);
      expect(await request(e.peers.kit, kind, payload), kind).toMatchObject({ ok: true });
      if (kind !== "task.archive")
        expect(await e.unreadFor(taskId), kind).toEqual(["me", "marked", "sam"]);
    }
    const listed = async (peer: Peer) => {
      const { value } = await request(peer, "tasks.archived", { botId: "ada" }, "read");
      return (value as { tasks: Frame[] }).tasks.map(({ unread }) => unread);
    };
    expect(await listed(e.peers.sam)).toEqual([true]);
    expect(await listed(e.peers.kit)).toEqual([false]);
    expect(await listed(e.peers.nobody)).toEqual([false]);
    expect(await request(e.peers.sam, "task.restore", { taskId })).toMatchObject({ ok: true });
    expect(await e.unreadFor(taskId)).toEqual(["me", "marked"]);
  });

  type Done = [Person, string, Frame];
  /** The chat unread for everyone, then what each did there: it is left unread for all the others. */
  const readsOnlyFor = async (
    e: Awaited<ReturnType<typeof engine>>,
    taskId: string,
    all: Done[],
  ) => {
    for (const [who, kind, payload] of all) {
      e.unreadForAll(taskId);
      expect(await request(e.peers[who], kind, payload), kind).toMatchObject({ ok: true });
      const left = ["me", "marked", "kit", "sam"].filter(
        (name) => name !== who && !(who === "me" && name === "marked"),
      );
      expect(await e.unreadFor(taskId), `${who} ${kind}`).toEqual(left);
    }
  };

  it("#3617: writing, answering, declining, skipping, stopping and taking back read the chat only for who did", async () => {
    const e = await engine();
    e.team();
    const taskId = e.chat(FROM.sam);
    const turnId = e.running(taskId, FROM.sam);
    const waits = e.send(taskId, FROM.sam);
    const card = (kind: "question" | "approval") => ({ turnId, requestId: e.ask(turnId, kind) });
    await readsOnlyFor(e, taskId, [
      ["sam", "message.send", { taskId, text: "And then?" }],
      ["sam", "request.answer", { ...card("question"), answer: { text: "Friday" } }],
      ["sam", "request.skip", card("question")],
      ["kit", "request.answer", { ...card("approval"), answer: { optionId: "allow_once" } }],
      ["me", "request.answer", { ...card("approval"), answer: { optionId: "decline" } }],
      ["sam", "queued.cancel", { messageId: waits }],
      ["kit", "turn.stop", { turnId }],
    ]);
  });

  it("#3617: sending a message now, unlinking one and deleting one read the chat only for who did", async () => {
    const e = await engine();
    e.team();
    const taskId = e.chat(FROM.sam);
    const linked = e.chat(FROM.sam);
    const see = { taskId, text: "See", links: [linked] };
    const messageId = e.done("message.send", see, FROM.sam).receipt.made[0]!;
    // Sent before the run begins, so it waits.
    const joins = e.send(taskId, FROM.sam);
    e.done("turn.begin", { turnId: e.turnOf(messageId), subscriptionId: "codex", canSteer: true });
    await readsOnlyFor(e, taskId, [
      ["sam", "queued.send-now", { messageId: joins }],
      ["kit", "message.unlink", { messageId, taskId: linked }],
    ]);
    // It ends with nothing given to its program, so its message can still be deleted.
    e.end(e.turnOf(messageId));
    const [, last] = [e.send(taskId, FROM.sam), e.send(taskId, FROM.sam)];
    await readsOnlyFor(e, taskId, [
      ["me", "message.delete", { messageId }],
      ["sam", "queued.send-now", { messageId: last }],
    ]);
  });

  it.each([false, true])(
    "#3617 #6366: a run limit stays unread for the chat's person and keeps a manual mark (marked: %s)",
    async (marked) => {
      const e = await engine();
      e.team();
      const taskId = e.done("task.main.new", { botId: "ada" }, FROM.kit).receipt.made[0]!;
      const markedAt = marked
        ? e.done("task.mark", { taskId, unread: true }, FROM.kit).events[0]!.occurredAt
        : null;
      e.done("bot.update", { botId: "ada", runsADay: 1 }, FROM.me);
      const schedule = { kind: "every", ms: 3_600_000, anchor: 60_000 };
      const routine = { botId: "ada", name: "Morning", text: "Plan", target: "new-task", schedule };
      const checkInId = e.done("checkin.create", routine, FROM.sam).receipt.made[0]!;
      const turnId = e.running(e.chat(FROM.sam), FROM.sam);
      e.done("turn.hand", { turnId });
      e.end(turnId);
      const fire = { checkInId, slot: 60_000 };
      const { events } = e.record.commit({
        ...{ id: "fire", kind: "checkin.fire", payload: fire, at: 60_000 },
      });
      const line = events.find(({ kind }) => kind === "message.sent")!;
      expect(line.payload).toMatchObject({ role: "system", runsUsed: 1 });
      expect(await e.unreadFor(line.taskId!)).toEqual(["kit"]);
      expect(e.record.view((state) => state.unreadOf("kit").get(taskId))).toBe(markedAt);
    },
  );

  it("#3617: what the engine or a bot does in a chat reads it for nobody", async () => {
    const e = await engine();
    e.team();
    const taskId = e.chat(FROM.sam);
    const turnId = e.running(taskId, FROM.sam);
    const by = { botId: "ada", taskId, turnId, tool: "start_task" };
    const { events } = e.done("task.start", { botId: "ada", text: "Help", startedBy: by });
    const started = events.find(({ kind }) => kind === "task.created")!.taskId!;
    const everyone = ["me", "marked", "kit", "sam"];
    e.unreadForAll(started);
    const more = { botId: "ada", taskId: started, text: "More", from: { taskId, turnId } };
    e.done("task.write", more);
    expect(await e.unreadFor(started)).toEqual(everyone);
    e.unreadForAll(taskId);
    e.done("turn.limit", { turnId });
    expect(await e.unreadFor(taskId)).toEqual(everyone);
  });

  it("#3617: a device nobody marked shows nothing unread and marks nothing", async () => {
    const e = await engine();
    const { taskId } = e.answered(FROM.me);
    expect(await e.unreadFor(taskId)).toEqual(["me", "marked", "kit", "sam", "nobody"]);
    e.team();
    expect(await e.unreadFor(taskId)).toEqual(["me", "marked"]);
    const refused = { ok: false, reason: unmarkedChanges(undefined) };
    for (const unread of [true, false])
      expect(await e.mark(e.peers.nobody, taskId, unread)).toMatchObject(refused);
    expect((await open(e.peers.nobody, taskId)).task).toMatchObject({ unread: false });
    expect(await e.unreadFor(taskId)).toEqual(["me", "marked"]);
    // Still so once nobody else is left in the team, until the owner marks it.
    for (const personId of ["kit", "sam"]) e.done("person.remove", { personId }, FROM.me);
    expect(await e.mark(e.peers.nobody, taskId, false)).toMatchObject(refused);
    expect((await open(e.peers.nobody, taskId)).task).toMatchObject({ unread: false });
    expect((await open(e.peers.me, taskId)).task).toMatchObject({ unread: true });
  });

  it("#3617: once someone is removed, what is unread in their chats and what comes there is unread for the original owner", async () => {
    const e = await engine();
    e.team();
    const { taskId: unread } = e.answered(FROM.sam);
    const { taskId: read } = e.answered(FROM.sam);
    const { taskId: kits } = e.answered(FROM.kit);
    await e.mark(e.peers.sam, read, false);
    await e.mark(e.peers.sam, kits, true);
    // One of theirs with a run going, which ends with them: the owner marked it, and reads nothing by it.
    const going = e.chat(FROM.sam);
    e.running(going, FROM.sam);
    await e.mark(e.peers.me, going, true);
    expect(await request(e.peers.me, "person.remove", { personId: "sam" })).toMatchObject({
      ok: true,
    });
    expect(e.db.prepare("SELECT person_id, task_id FROM unread_chats").all()).toEqual([
      { person_id: "kit", task_id: kits },
    ]);
    const { me } = e.peers;
    const chats = async () =>
      (await chatsOf(me)).filter((task) => task.unread === true).map(({ id }) => id);
    expect((await chats()).sort()).toEqual([unread, going].sort());
    e.answered(FROM.me, read);
    expect((await chats()).sort()).toEqual([unread, going, read].sort());
  });

  it("#3617: a deleted chat's marks go with it, and a purged bot's too", async () => {
    const e = await engine();
    e.team();
    const rows = () => e.db.prepare("SELECT task_id FROM unread_chats").all().length;
    const [first, second] = [e.answered(FROM.sam), e.answered(FROM.sam)];
    expect(rows()).toBe(2);
    e.done("task.delete", { taskId: first.taskId }, FROM.me);
    expect(e.db.prepare("SELECT task_id FROM unread_chats").all()).toEqual([
      { task_id: second.taskId },
    ]);
    e.db.prepare("UPDATE bots SET status = 'removed' WHERE id = 'ada'").run();
    e.done("bot.settle", { botId: "ada", work: "purge", ok: true });
    expect(rows()).toBe(0);
  });
});

describe("#3617: each person's reactions are their own", () => {
  const react = (peer: Peer, messageId: string, emoji: string, remove = false) =>
    request(peer, "message.react", { messageId, emoji, remove });
  const EVERYONE = (you: string) => [
    {
      emoji: "👍",
      by: [
        { owner: true, ...(["me", "marked"].includes(you) && { you: true }) },
        { name: "sam", ...(you === "sam" && { you: true }) },
      ],
    },
    { emoji: "🎉", by: [{ name: "kit", ...(you === "kit" && { you: true }) }] },
  ];
  const OWN: Record<string, string[]> = {
    ...{ me: ["👍"], marked: ["👍"], kit: ["🎉"], sam: ["👍"], nobody: [] },
  };

  it("#3617: each app is told its own person's reactions, and everyone's by name, in a chat, its history and as they come", async () => {
    const e = await engine();
    e.team();
    const { taskId, messageId } = e.answered(FROM.sam);
    for (const peer of Object.values(e.peers)) await open(peer, taskId);
    expect(await react(e.peers.me, messageId, "👍")).toMatchObject({ ok: true });
    expect(await react(e.peers.kit, messageId, "🎉")).toMatchObject({ ok: true });
    expect(await react(e.peers.sam, messageId, "👍")).toMatchObject({ ok: true });
    const later = e.answered(FROM.sam, taskId).messageId;
    for (const [name, peer] of Object.entries(e.peers)) {
      const came = (await eventsSent(peer)).filter(({ kind }) => kind === "message.reacted");
      const told = { reactions: OWN[name], reactedBy: EVERYONE(name) };
      expect(came, name).toHaveLength(3);
      expect(came.at(-1)!.payload, name).toEqual({ messageId, ...told });
      await close(peer, taskId);
      const { messages } = await open(peer, taskId);
      expect(
        messages.find(({ id }) => id === messageId),
        name,
      ).toMatchObject(told);
      expect(
        messages.find(({ id }) => id === later),
        name,
      ).not.toHaveProperty("reactedBy");
      const { value } = await request(peer, "task.history", { taskId, before: later }, "read");
      const { messages: page } = value as { messages: Frame[] };
      expect(
        page.find(({ id }) => id === messageId),
        name,
      ).toMatchObject(told);
      expect(peer.texts.join("")).not.toMatch(/"person":/);
    }
  });

  it("#3617: someone adds and takes off only their own, and a draft put away is so for them alone", async () => {
    const e = await engine();
    e.team();
    const { taskId, messageId } = e.answered(FROM.sam);
    for (const peer of [e.peers.me, e.peers.sam])
      for (const emoji of ["👍", "🗑️"]) await react(peer, messageId, emoji);
    const own = async (peer: Peer) => {
      await close(peer, taskId);
      const { messages } = await open(peer, taskId);
      return messages.find(({ id }) => id === messageId)!.reactions;
    };
    expect(await react(e.peers.sam, messageId, "👍", true)).toMatchObject({ ok: true });
    expect(await own(e.peers.sam)).toEqual(["🗑️"]);
    expect(await own(e.peers.me)).toEqual(["👍", "🗑️"]);
    expect(await own(e.peers.kit)).toEqual([]);
    // Not theirs, so nothing to take off.
    expect(await react(e.peers.kit, messageId, "👍", true)).toMatchObject({ ok: true });
    expect(await own(e.peers.me)).toEqual(["👍", "🗑️"]);
    expect(await react(e.peers.nobody, messageId, "👍")).toMatchObject({
      ok: false,
      reason: unmarkedChanges(undefined),
    });
  });

  it("#3617: a device marked as the owner's, or no longer, is sent its open chat anew, with whose the reactions and a discarded draft are", async () => {
    const e = await engine();
    e.team();
    const { taskId, messageId } = e.answered(FROM.sam);
    for (const emoji of ["👍", "🗑️"]) await react(e.peers.me, messageId, emoji);
    await react(e.peers.sam, messageId, "👍");
    await open(e.peers.nobody, taskId);
    const ofSnapshot = async (change: () => Promise<unknown>) => {
      const from = e.peers.nobody.texts.length;
      await change();
      await request(e.peers.nobody, "checkins.list", { botId: "ada" }, "read");
      const sent = e.peers.nobody.texts.slice(from).map((text) => JSON.parse(text) as Frame);
      const [chat, ...more] = sent.filter(({ t }) => t === "task.snapshot");
      expect(more).toEqual([]);
      const { reactions, reactedBy } = (chat!.messages as Frame[]).find(
        ({ id }) => id === messageId,
      )!;
      return { reactions, reactedBy };
    };
    const sam = { name: "sam" };
    const given = (mine: object) => [
      { emoji: "👍", by: [{ owner: true, ...mine }, sam] },
      { emoji: "🗑️", by: [{ owner: true, ...mine }] },
    ];
    const rows = e.record.deviceRows().all();
    const deviceId = rows.find((each) => each.personId === null && !each.ownerDevice)!.id;
    expect(await ofSnapshot(() => markOwn(e.peers.me, e.peers.nobody, deviceId))).toEqual({
      reactions: ["👍", "🗑️"],
      reactedBy: given({ you: true }),
    });
    expect(await ofSnapshot(() => markOwn(e.peers.me, e.peers.nobody, deviceId, false))).toEqual({
      reactions: [],
      reactedBy: given({}),
    });
  });

  it("#3617: a message takes eight different emoji from everyone together, and any of them from each", async () => {
    const e = await engine();
    e.team();
    const { messageId } = e.answered(FROM.sam);
    const emoji = ["😀", "😁", "😂", "🤣", "😃", "😄", "😅", "😆"];
    for (const [at, each] of emoji.entries())
      expect(await react(at % 2 ? e.peers.me : e.peers.sam, messageId, each)).toMatchObject({
        ok: true,
      });
    expect(await react(e.peers.kit, messageId, "😉")).toMatchObject({ reason: REACTION_TOO_MANY });
    for (const each of emoji)
      expect(await react(e.peers.kit, messageId, each)).toMatchObject({ ok: true });
    // Someone else still has it there, so taking one's own off makes no room.
    expect(await react(e.peers.kit, messageId, "😀", true)).toMatchObject({ ok: true });
    expect(await react(e.peers.kit, messageId, "😉")).toMatchObject({ reason: REACTION_TOO_MANY });
  });

  it("#3617: those of someone no longer in the team take no place from the others", async () => {
    const e = await engine();
    e.team();
    const { taskId, messageId } = e.answered(FROM.me);
    for (const each of ["😀", "😁", "😂", "🤣", "😃", "😄", "😅", "😆"])
      await react(e.peers.sam, messageId, each);
    expect(await react(e.peers.me, messageId, "🗑️")).toMatchObject({ reason: REACTION_TOO_MANY });
    e.done("person.remove", { personId: "sam" }, FROM.me);
    expect(await react(e.peers.me, messageId, "🗑️")).toMatchObject({ ok: true });
    const { messages } = await open(e.peers.me, taskId);
    const message = messages.find(({ id }) => id === messageId)!;
    expect(message).toMatchObject({ reactions: ["🗑️"] });
    expect(message.reactedBy).toHaveLength(9);
  });

  it("#3617: reactions from before the team are the original owner's, and a removed person's stay under their name", async () => {
    const e = await engine();
    const { taskId, messageId } = e.answered(FROM.me);
    await react(e.peers.nobody, messageId, "👍");
    e.team();
    await react(e.peers.sam, messageId, "👍");
    await request(e.peers.me, "person.remove", { personId: "sam" });
    const on = async (peer: Peer) =>
      (await open(peer, taskId)).messages.find(({ id }) => id === messageId);
    expect(await on(e.peers.me)).toMatchObject({
      reactions: ["👍"],
      reactedBy: [{ emoji: "👍", by: [{ owner: true, you: true }, { name: "sam" }] }],
    });
    expect(await on(e.peers.kit)).toMatchObject({ reactions: [] });
  });
});

it("#3617: with one person on the engine every device is sent the marks and reactions it was, and the record keeps the same", async () => {
  const path = recordPath();
  const record = testRecord(path);
  const db = new DatabaseSync(path);
  onTestFinished(() => db.close());
  const token = addDevice(record, db, null, DEVICES);
  const { port } = await serve(record, { readers: record.readers(), clock: manualClock() });
  const me = await owner(port);
  const phone = await connect(port);
  phone.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: token });
  await until(phone, (frame) => frame.t === "welcome");
  let at = 1000;
  const done = (kind: string, payload: Frame) =>
    record.commit({ id: `c-${++at}`, kind, payload, at });
  const taskId = String(done("task.create", { botId: "bot-1", title: "Plan" }).events[0]!.taskId);
  const messageId = done("message.send", { taskId, text: "Hello" }).receipt.made[0]!;
  const turnId = record.view((state) => state.turnOfMessage(messageId))!.id;
  done("turn.begin", { turnId, subscriptionId: "codex", canSteer: false });
  done("turn.message", { turnId, messageId: "said", text: "Here.", whole: true });
  done("turn.end", { turnId, status: "finished" });
  const first = await chatsOf(phone);
  for (const peer of [me, phone]) await open(peer, taskId);
  const asked: [Peer, string, Frame][] = [
    [phone, "message.react", { messageId: "said", emoji: "👍" }],
    [me, "message.react", { messageId: "said", emoji: "🎉" }],
    [phone, "task.mark", { taskId, unread: false }],
    [me, "task.mark", { taskId, unread: true }],
  ];
  for (const [peer, kind, payload] of asked)
    expect(await request(peer, kind, payload)).toMatchObject({ ok: true });
  const marked = await chatsOf(phone);
  const pin = { taskId, pinned: true };
  expect(await request(phone, "task.pin", pin)).toMatchObject({ ok: true });
  const sent = async (peer: Peer) => {
    const chats = await chatsOf(peer);
    await close(peer, taskId);
    const events = peer.texts
      .map((text) => JSON.parse(text) as Frame)
      .flatMap((frame) => (frame.t === "task.events" ? (frame.events as Frame[]) : []))
      .map(({ kind, payload, sequence }) => ({ kind, payload, sequence }));
    return { chats, events, snapshot: await open(peer, taskId) };
  };
  const mine = await sent(me);
  expect(await sent(phone)).toEqual(mine);
  // As every app is sent them and the record keeps them, written out whole.
  const task = {
    id: "id-1",
    botId: "bot-1",
    title: "Plan",
    status: "done",
    waitingFor: null,
    agentSessionId: null,
    agentSubscription: null,
    titleSource: "person",
    pinned: false,
    unread: true,
    archivedAt: null,
    startedBy: null,
    isMain: false,
    model: null,
    effort: null,
    fast: null,
    fastUnavailable: false,
    createdAt: 1001,
  };
  const listed = {
    ...{ lastMessageAt: 1004, activityAt: 1004, preview: "Here.", changedFiles: 0, filesRev: 0 },
  };
  expect(first).toEqual([{ ...task, ...listed, updatedAt: 1005, lastSequence: 6 }]);
  expect(marked).toEqual([
    { ...task, ...listed, markedUnreadAt: 0, updatedAt: 0, lastSequence: 10 },
  ]);
  const now = { ...task, pinned: true, unread: false, updatedAt: 0, lastSequence: 11 };
  const plain = {
    ...{ taskId, file: null, files: [], links: [], line: null, fromBot: null, checkInId: null },
  };
  const said = { ...plain, id: "said", role: "bot", text: "Here.", status: "whole", turnId };
  const reactions = ["👍", "🎉"];
  expect(mine).toEqual({
    chats: [{ ...now, ...listed }],
    events: [
      { kind: "message.reacted", payload: { messageId: "said", reactions: ["👍"] }, sequence: 7 },
      { kind: "message.reacted", payload: { messageId: "said", reactions }, sequence: 8 },
      { kind: "task.marked", payload: { unread: false }, sequence: 9 },
      { kind: "task.marked", payload: { unread: true, byPerson: true }, sequence: 10 },
      { kind: "task.pinned", payload: { pinned: true }, sequence: 11 },
    ],
    snapshot: {
      ...{ t: "task.snapshot", taskId, sequence: 11, task: now, earlier: false },
      ...{ items: [], requests: [], calls: [] },
      messages: [
        {
          ...{ ...plain, id: messageId, role: "person", text: "Hello", status: "sent" },
          ...{ turnId: null, reactions: [], commandId: "c-1002", createdAt: 1002, ordinal: 1 },
        },
        { ...said, reactions, commandId: null, createdAt: 1004, ordinal: 2, callsBefore: 0 },
      ],
      turns: [
        {
          ...{ id: turnId, taskId, messageId, status: "finished", canSteer: false, handed: false },
          ...{ createdAt: 1002, startedAt: 1003, endedAt: 1005, subscriptionId: "codex" },
          ...{ failureKind: null, failureMessage: null, resetsAt: null },
          ...{ stopReason: null, stopRequested: false },
        },
      ],
    },
  });
  const kept = db.prepare("SELECT reactions_json AS kept FROM messages WHERE id = 'said'").get();
  expect(kept).toEqual({ kept: JSON.stringify(reactions) });
  const events = db.prepare("SELECT payload_json AS payload FROM events WHERE sequence > 4").all();
  expect(events.map(({ payload }) => JSON.parse(String(payload)))).toEqual([
    { unread: true },
    { turnId, status: "finished", subscriptionId: "codex", handed: false },
    ...mine.events.map(({ payload }) => payload),
  ]);
});

describe("#3617: a record from before each person had their own marks", () => {
  const BEFORE = UNREAD_CHATS_MIGRATION - 1;
  /** Four chats of nobody named, Sam, someone removed and Kit; all but Kit's unread. */
  const before = (team: boolean) => {
    const path = recordPath();
    const db = new DatabaseSync(path);
    migrateTo(db, BEFORE);
    if (team) {
      for (const id of ["kit", "sam", "gone"]) addPerson(db, id);
      db.prepare("UPDATE people SET removed_at = 5 WHERE id = 'gone'").run();
    }
    db.prepare(
      `INSERT INTO bots (id, name, picture_json, agent, permissions, created_at, status)
       VALUES ('ada', 'ada', 'null', 'codex', 'full', 0, 'ready')`,
    ).run();
    for (const [id, person, unread, at] of [
      ["mine", null, 1, 7],
      ["sams", "sam", 1, 8],
      ["left", "gone", 1, null],
      ["kits", "kit", 0, null],
    ] as const)
      db.prepare(
        `INSERT INTO tasks (id, bot_id, title, status, created_at, updated_at, last_sequence, main,
           person_id, unread, marked_unread_at) VALUES (?, 'ada', '', 'idle', 1, 1, 1, 0, ?, ?, ?)`,
      ).run(id, team ? person : null, unread, at);
    db.close();
    const opened = openDatabase(path);
    onTestFinished(() => opened.close());
    return {
      chats: opened
        .prepare("SELECT id, unread, marked_unread_at AS at FROM tasks ORDER BY rowid")
        .all(),
      rows: opened.prepare("SELECT * FROM unread_chats").all(),
    };
  };

  it("#3617: what is unread is so for the person whose chat it is, and what is read stays read for everyone", () => {
    expect(before(true)).toEqual({
      chats: [
        { id: "mine", unread: 1, at: 7 },
        { id: "sams", unread: 0, at: null },
        { id: "left", unread: 1, at: null },
        { id: "kits", unread: 0, at: null },
      ],
      rows: [{ person_id: "sam", task_id: "sams", marked_at: 8 }],
    });
  });

  it("#3617: with no team every mark stays as it was", () => {
    expect(before(false)).toEqual({
      chats: [
        { id: "mine", unread: 1, at: 7 },
        { id: "sams", unread: 1, at: 8 },
        { id: "left", unread: 1, at: null },
        { id: "kits", unread: 0, at: null },
      ],
      rows: [],
    });
  });
});

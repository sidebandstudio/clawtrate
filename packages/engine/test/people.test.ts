// Managing the people of a shared engine (#3617): who may invite whom, how someone joins with the
// code made for them, a changed role, a removal and what it ends, and a routine taken as the
// owner's. Every person and device is a stand-in on loopback. No agent runs.
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { asksNotYetLine } from "../src/bots/ask-words.ts";
import { createBot } from "../src/bots/index.ts";
import type { ToldWay } from "../src/devices/mark.ts";
import { MARK_WORDS } from "../src/devices/mark-words.ts";
import { SUDO_KEEP_MS } from "../src/devices/sudo-check.ts";
import { PEOPLE, PEOPLE_OFF, PEOPLE_REQUESTS } from "../src/devices/people-on.ts";
import { ENGINE_PROTOCOL } from "../src/index.ts";
import { asksForWords, willAskForWords, type From } from "../src/turns/speaker.ts";
import type { PeopleList, Scope } from "../src/wire/frames.ts";
import { landedWriter } from "../src/moved-writer.ts";
import { MADE_BY_MIGRATION, migrateTo } from "../src/schema.ts";
import { addDevice, addPerson, recordPath, testRecord } from "./helpers.ts";
import { connect, freePort, manualClock, owner, serve, type Frame, type Peer } from "./socket.ts";

const DEVICES: Scope[] = ["read", "operate", "manage"];
const OWNERS: From = { allowed: "owner", owner: true };
const SAMS: From = { allowed: "operate", owner: false, person: "sam" };
const OWNER_DOES = "Only the owner can do this.";
const OWNER_ADDS = "An Owner can add another device for you.";
const ROUTINE = {
  name: "Digest",
  text: "Digest, please.",
  schedule: { kind: "every", ms: 3_600_000, anchor: 0 },
  target: "new-task",
};

let ids = 0;
async function until(peer: Peer, match: (frame: Frame) => boolean): Promise<Frame> {
  for (;;) {
    const frame = await peer.next();
    if (match(frame)) return frame;
  }
}
async function ask(peer: Peer, t: "command" | "call" | "read", kind: string, payload: Frame = {}) {
  const id = `ask-${++ids}`;
  peer.send({ t, id, kind, payload });
  return until(peer, (frame) => (frame.t === "result" || frame.t === "answer") && frame.id === id);
}
async function welcomed(port: number, hello: Frame) {
  const peer = await connect(port);
  peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, ...hello });
  const first = await peer.next();
  const { id, token } = (first.device ?? {}) as { id: string; token: string };
  return { peer, first, id, token };
}
const pair = (port: number, code: unknown, name = "Phone") =>
  welcomed(port, { pair: { code, name } });

/** A served record with a ready bot, Ada, and the owner's own app connected. */
async function engine(options: Parameters<typeof serve>[1] = {}) {
  const botsRoot = join(tempDir("people-"), "bots");
  mkdirSync(botsRoot);
  const path = recordPath();
  const record = testRecord(path, { newId: randomUUID });
  onTestFinished(() => record.close());
  const db = new DatabaseSync(path);
  onTestFinished(() => db.close());
  const { id: ada } = createBot(botsRoot, { name: "Ada", job: "Plans.", agent: "codex" });
  db.prepare(
    `INSERT INTO bots (id, name, picture_json, agent, permissions, created_at, status, subscription)
     VALUES (?, 'Ada', 'null', 'codex', 'full', 1, 'ready', 'codex')`,
  ).run(ada);
  const commit = (kind: string, payload: Frame, from?: From) => {
    const at = Date.now();
    const result = record.commit({ id: randomUUID(), kind, payload, at, ...(from && { from }) });
    expect(result.receipt.status, `${kind}: ${result.receipt.error}`).toBe("accepted");
    return result;
  };
  const chat = (from: From) => String(commit("task.create", { botId: ada }, from).receipt.made[0]);
  /** `from`'s message in the chat, and its turn, begun unless it `waits`. */
  const send = (taskId: string, from: From, waits = false) => {
    const messageId = commit("message.send", { taskId, text: "Hello", queue: waits }, from).receipt
      .made[0]!;
    const turnId = record.view((state) => state.turnOfMessage(messageId))?.id;
    if (!waits && turnId !== undefined)
      commit("turn.begin", { turnId, subscriptionId: "codex", canSteer: true });
    return { messageId, turnId: turnId! };
  };
  /** The owner's words in the running turn: an answer to its question. */
  const answer = (turnId: string) => {
    const requestId = randomUUID();
    const card = { kind: "question", prompt: "Which day?", options: [], status: "open" };
    commit("turn.request", { turnId, requestId, ...card });
    commit("request.answer", { turnId, requestId, answer: { text: "Friday" } }, OWNERS);
  };
  /** The owner's tap on an option of the running turn's question. */
  const tap = (turnId: string) => {
    const requestId = randomUUID();
    const options = [{ id: "friday", label: "Friday" }];
    const card = { kind: "question", prompt: "Which day?", options, status: "open" };
    commit("turn.request", { turnId, requestId, ...card });
    commit("request.answer", { turnId, requestId, answer: { optionId: "friday" } }, OWNERS);
  };
  const status = (turnId: string) =>
    record.view((state) => {
      const turn = state.turn(turnId);
      return turn?.stopRequested ? "stopping" : turn?.status;
    });
  // Nobody's, from before anyone else was here.
  const old = addDevice(record, db, null, DEVICES);
  // Kept over a restart, as a device is let in only by the address it joined at.
  const port = await freePort();
  let { close: stop } = await serve(record, { ...options, port });
  const me = await owner(port);
  const people = async (peer: Peer = me) =>
    (await ask(peer, "read", "people.list")).value as PeopleList;
  const invite = async (name: string, role: string, peer: Peer = me) =>
    (await ask(peer, "call", "person.invite", { name, role })).value as Frame;
  /** Someone new, joined with a code of their own, on their first device. */
  const joins = async (name: string, role: string) => {
    const joined = await pair(port, (await invite(name, role)).code, `${name}'s phone`);
    const { people: all } = await people();
    return { ...joined, person: all.find((each) => each.name === name)!.id! };
  };
  return {
    record,
    db,
    old,
    ada,
    port,
    me,
    commit,
    chat,
    send,
    answer,
    tap,
    status,
    people,
    invite,
    joins,
    /** The engine closed and started again on its record: its port, the same. */
    restart: async () => {
      await stop();
      ({ close: stop } = await serve(record, { ...options, port }));
      return port;
    },
  };
}

it("#3617: no build lets anyone manage people yet, and with it off the engine offers and does nothing of it", async () => {
  expect(PEOPLE).toBe(false);
  const { me, record, ada, commit } = await engine({ people: PEOPLE });
  const checkInId = commit("checkin.create", { botId: ada, ...ROUTINE }).receipt.made[0];
  me.send({ t: "follow", stream: "shell" });
  expect(await until(me, (frame) => frame.t === "shell")).not.toHaveProperty("people");
  for (const kind of PEOPLE_REQUESTS) {
    const t = kind === "people.list" ? "read" : /invite|code/.test(kind) ? "call" : "command";
    const answer = await ask(me, t, kind, { name: "Sam", role: "member", checkInId });
    expect(answer, kind).toMatchObject({ ok: false, reason: PEOPLE_OFF });
  }
  expect(record.view((state) => state.team())).toBe(false);
  const { value } = await ask(me, "read", "checkin.get", { checkInId });
  expect(value).not.toHaveProperty("nobodys");
});

it("#6762: before any Google account is connected only the owner sees whether reads would ask", async () => {
  const { me, joins } = await engine();
  const sam = await joins("Sam", "member");
  for (const peer of [me, sam.peer]) peer.send({ t: "follow", stream: "shell" });
  expect(await until(me, (frame) => frame.t === "shell")).toMatchObject({
    connections: [],
    connectionReadsAsk: true,
  });
  expect(await until(sam.peer, (frame) => frame.t === "shell")).not.toHaveProperty(
    "connectionReadsAsk",
  );
  me.send({ t: "command", id: "remove", kind: "person.remove", payload: { personId: sam.person } });
  expect(
    await until(me, (frame) => frame.t === "shell" && frame.connectionReadsAsk === false),
  ).toMatchObject({ connections: [] });
});

it("#3617: an Owner invites someone by name and role, and the code brings in that one person, once", async () => {
  const { port, me, people, invite, record } = await engine();
  await ask(me, "command", "owner.name.set", { name: "Robin" });
  me.send({ t: "follow", stream: "shell" });
  const before = await until(me, (frame) => frame.t === "shell" && frame.people !== undefined);
  const { code, codeId, expiresAt, personId } = await invite(" Sam ", "member");
  expect(await people()).toEqual({
    people: [
      { name: "Robin", owner: true, role: "owner", you: true, addsDevice: true, devices: [] },
    ],
    invites: [{ codeId, expiresAt, personId, name: "Sam", role: "member", mine: true }],
    may: { invites: ["owner", "manager", "member"], change: true },
    // The device from before is nobody's.
    unmarked: 1,
  });
  expect(JSON.stringify(await people())).not.toContain(String(code));
  // Nobody is written down before the code is used.
  expect(record.view((state) => state.team())).toBe(false);
  const sam = await pair(port, code, "Sam's phone");
  expect(sam.first).toMatchObject({ t: "welcome", scopes: ["read", "operate"] });
  expect(await until(me, (frame) => frame.t === "device.paired")).toMatchObject({ codeId });
  const after = await until(me, (frame) => frame.t === "shell" && frame.people !== before.people);
  expect(after.people).toBeGreaterThan(before.people as number);
  const now = await people();
  expect(now.invites).toEqual([]);
  expect(now.people[1]).toEqual({
    id: personId,
    name: "Sam",
    role: "member",
    addsDevice: true,
    devices: [{ id: sam.id, name: "Sam's phone" }],
  });
  expect((await pair(port, code)).first).toMatchObject({ t: "refused", reason: "credential" });
  expect((await people()).people).toHaveLength(2);
});

it("#3617: a Manager invites Members only, a Member and a device that is nobody's nobody, and each is told no more than that", async () => {
  const { port, people, joins, old } = await engine();
  const kit = await joins("Kit", "manager");
  const noor = await joins("Noor", "owner");
  const sam = await joins("Sam", "member");
  const may = async (peer: Peer) => {
    const refused: unknown[] = [];
    for (const role of ["owner", "manager", "member"])
      refused.push(
        (await ask(peer, "call", "person.invite", { name: `New ${role}`, role })).reason,
      );
    return refused;
  };
  const membersOnly = "A Manager can invite Members only.";
  expect(await may(kit.peer)).toEqual([membersOnly, membersOnly, undefined]);
  expect(await may(noor.peer)).toEqual([
    undefined,
    undefined,
    "Someone here already has that name.",
  ]);
  expect(await may(sam.peer)).toEqual(Array(3).fill("not allowed"));
  // One from before the team, whose app isn't known: `manage` alone allows none of it.
  const { peer: nobody } = await welcomed(port, { credential: old });
  expect(await may(nobody)).toEqual(Array(3).fill(OWNER_DOES));
  expect(await ask(nobody, "read", "people.list")).toMatchObject({ reason: OWNER_DOES });
  expect(await ask(sam.peer, "read", "people.list")).toMatchObject({ reason: "not allowed" });
  // Only an Owner changes who is here.
  for (const [kind, t] of [
    ["person.role.set", "command"],
    ["person.remove", "command"],
  ] as const) {
    const payload = { personId: sam.person, role: "owner" };
    expect(await ask(kit.peer, t, kind, payload), kind).toMatchObject({ reason: OWNER_DOES });
    expect(await ask(nobody, t, kind, payload), kind).toMatchObject({ reason: OWNER_DOES });
  }
  // Each adds a device of their own.
  for (const { peer, person } of [kit, noor])
    expect(await ask(peer, "call", "person.device.code", { personId: person })).toMatchObject({
      ok: true,
    });
  // A Manager sees and takes back their own invites alone; an Owner every one.
  const theirs = await people(kit.peer);
  expect(theirs.may).toEqual({ invites: ["member"], change: false });
  expect(theirs.invites).toEqual([
    expect.objectContaining({ name: "New member", role: "member" }),
    expect.objectContaining({ personId: kit.person }),
  ]);
  expect(theirs.people.find((each) => each.you)?.name).toBe("Kit");
  const all = (await people()).invites;
  expect(all).toHaveLength(5);
  // Whoever asks is told which of them are their own.
  expect(all.some((each) => each.mine)).toBe(false);
  expect(theirs.invites.every((each) => each.mine)).toBe(true);
  const mine = theirs.invites.map((each) => each.codeId);
  const other = all.find((each) => !mine.includes(each.codeId))!;
  const cancel = (peer: Peer, codeId: string) =>
    ask(peer, "call", "person.invite.cancel", { codeId });
  expect(await cancel(kit.peer, other.codeId)).toMatchObject({ reason: OWNER_DOES });
  expect(await cancel(kit.peer, theirs.invites[0]!.codeId)).toMatchObject({ ok: true });
  expect(await cancel(noor.peer, other.codeId)).toMatchObject({ ok: true });
  expect((await people()).invites).toHaveLength(3);
});

it("#3617: an Owner adds a device for anyone here, a Manager only for themselves, a Member and a device that is nobody's for nobody", async () => {
  const { port, me, joins, people, old, record } = await engine();
  const all = {
    Noor: await joins("Noor", "owner"),
    Mia: await joins("Mia", "owner"),
    Kit: await joins("Kit", "manager"),
    Lee: await joins("Lee", "manager"),
    Sam: await joins("Sam", "member"),
    Ana: await joins("Ana", "member"),
  };
  const { peer: nobody } = await welcomed(port, { credential: old });
  /** What each is told for each: true for a code, taken back at once. */
  const told = async (peer: Peer) => {
    const answers: Record<string, unknown> = {};
    for (const [name, { person: personId }] of Object.entries(all)) {
      const { ok, value, reason } = await ask(peer, "call", "person.device.code", { personId });
      answers[name] = ok || reason;
      const { codeId } = (value ?? {}) as Frame;
      if (ok)
        expect(await ask(peer, "call", "person.invite.cancel", { codeId })).toMatchObject({ ok });
    }
    return answers;
  };
  const each = (answer: unknown) => Object.fromEntries(Object.keys(all).map((n) => [n, answer]));
  expect(await told(me)).toEqual(each(true));
  expect(await told(all.Noor.peer)).toEqual(each(true));
  expect(await told(all.Kit.peer)).toEqual({ ...each(OWNER_DOES), Kit: true });
  expect(await told(all.Sam.peer)).toEqual({ ...each(OWNER_DOES), Sam: OWNER_ADDS });
  expect(await told(nobody)).toEqual(each(OWNER_DOES));
  // The original owner is nobody's to add a device for.
  for (const personId of [undefined, record.view((state) => state.ownerPerson())])
    expect(await ask(all.Noor.peer, "call", "person.device.code", { personId })).toMatchObject({
      reason: "That person isn't here any more.",
    });
  // The list says the same of each person.
  const listed = async (peer: Peer) =>
    (await people(peer)).people.flatMap((one) => (one.addsDevice ? [one.name ?? "owner"] : []));
  expect(await listed(me)).toEqual(["owner", ...Object.keys(all)]);
  expect(await listed(all.Noor.peer)).toEqual(Object.keys(all));
  expect(await listed(all.Kit.peer)).toEqual(["Kit"]);
});

it("#3617: a Manager made a Member while the code for a device of theirs is being made, or open, adds none with it", async () => {
  let looked!: () => void;
  let found!: (host: string) => void;
  const looking = new Promise<void>((resolve) => (looked = resolve));
  const host = new Promise<string>((resolve) => (found = resolve));
  let held = false;
  const shell = { on: false, available: true, looking: false, working: false, command: "" };
  const tunnel = {
    shell: () => shell,
    deviceShell: () => ({ on: false, available: true }),
    subscribe: () => () => {},
    followed() {},
    host: () => "engine.tailnet.example",
    freshHost: async () => (held ? (looked(), host) : undefined),
  };
  const { port, me, joins, people } = await engine({ tunnel });
  const kit = await joins("Kit", "manager");
  const lee = await joins("Lee", "manager");
  const role = (personId: string) =>
    ask(me, "command", "person.role.set", { personId, role: "member" });
  // Open already.
  const { value } = await ask(lee.peer, "call", "person.device.code", { personId: lee.person });
  expect(await role(lee.person)).toMatchObject({ ok: true });
  expect((await pair(port, (value as Frame).code)).first).toMatchObject({ t: "refused" });
  // Still being made, while the engine looks up the host a phone reaches it by.
  held = true;
  const asked = { personId: kit.person, phone: true };
  kit.peer.send({ t: "call", id: "late", kind: "person.device.code", payload: asked });
  await looking;
  expect(await role(kit.person)).toMatchObject({ ok: true });
  found("engine.tailnet.example");
  await kit.peer.closed;
  expect((await people()).invites).toEqual([]);
  expect(kit.peer.texts.join("\n")).not.toContain('"code"');
  expect((await people()).people.map(({ devices }) => devices.length)).toEqual([0, 1, 1]);
});

/** What the peer was told so far of devices that joined as its person. */
const joinedOn = async (peer: Peer) => {
  peer.send({ t: "ping" });
  await until(peer, (frame) => frame.t === "pong");
  return peer.texts
    .map((text) => JSON.parse(text) as Frame)
    .flatMap(({ t, ...rest }) => (t === "device.joined" ? [rest] : []));
};

it("#3617: when a device joins as someone, their other devices are told of it and of who made its code, and nobody else", async () => {
  const { port, me, joins } = await engine();
  const noor = await joins("Noor", "owner");
  const sam = await joins("Sam", "member");
  const add = async (peer: Peer, personId: string, name: string) => {
    const { value } = await ask(peer, "call", "person.device.code", { personId });
    return pair(port, (value as Frame).code, name);
  };
  // Nobody hears of a person's first device.
  for (const peer of [me, noor.peer, sam.peer]) expect(await joinedOn(peer)).toEqual([]);
  const pc = await add(noor.peer, sam.person, "Sam's PC");
  const byNoor = { deviceId: pc.id, name: "Sam's PC", by: { name: "Noor" } };
  expect(await joinedOn(sam.peer)).toEqual([byNoor]);
  const tablet = await add(me, sam.person, "Sam's tablet");
  const byOwner = { deviceId: tablet.id, name: "Sam's tablet", by: { owner: true } };
  expect(await joinedOn(sam.peer)).toEqual([byNoor, byOwner]);
  expect(await joinedOn(pc.peer)).toEqual([byOwner]);
  for (const peer of [me, noor.peer, tablet.peer]) expect(await joinedOn(peer)).toEqual([]);
  // One they added themselves says so.
  const laptop = await add(noor.peer, noor.person, "Laptop");
  expect(await joinedOn(noor.peer)).toEqual([
    { deviceId: laptop.id, name: "Laptop", by: { name: "Noor", you: true } },
  ]);
  for (const { peer } of [laptop, tablet]) expect(await joinedOn(peer)).toEqual([]);
});

it("#3617: each device of a person is told which others of theirs are here, as it connects and once one has ended, and the list says who made the code of each", async () => {
  const { port, me, joins } = await engine();
  const noor = await joins("Noor", "owner");
  const sam = await joins("Sam", "member");
  const add = async (personId: string, name: string) => {
    const { value } = await ask(noor.peer, "call", "person.device.code", { personId });
    return pair(port, (value as Frame).code, name);
  };
  const pc = await add(sam.person, "Sam's PC");
  const laptop = await add(noor.person, "Laptop");
  /** The others the peer was told of last. */
  const others = async (peer: Peer) => {
    peer.send({ t: "ping" });
    await until(peer, (frame) => frame.t === "pong");
    const told = peer.texts.map((text) => JSON.parse(text) as Frame);
    return told.filter(({ t }) => t === "device.others").at(-1)?.deviceIds;
  };
  const again = await welcomed(port, { credential: sam.token });
  expect(await others(again.peer)).toEqual([pc.id]);
  const madeBy = async (peer: Peer) => {
    const { value } = await ask(peer, "read", "devices.list");
    return Object.fromEntries((value as Frame[]).map(({ name, by }) => [name, by]));
  };
  expect(await madeBy(noor.peer)).toMatchObject({
    "Sam's PC": { name: "Noor" },
    Laptop: { name: "Noor", you: true },
  });
  expect((await madeBy(me))["Sam's PC"]).toEqual({ name: "Noor" });
  await ask(me, "call", "device.revoke", { deviceId: pc.id });
  expect(await others(again.peer)).toEqual([]);
  // Nobody else's are named, and the owner's app is told none.
  expect(await others(noor.peer)).toEqual([laptop.id]);
  expect(await others(me)).toBeUndefined();
});

it("#3617: a device that was away is told, once it connects, of each that joined meanwhile and is still here, also once the engine started again", async () => {
  const clock = manualClock();
  const options: NonNullable<Parameters<typeof serve>[1]> = { clock };
  const { port, me, joins, restart } = await engine(options);
  clock.advance(1000);
  const noor = await joins("Noor", "owner");
  const sam = await joins("Sam", "member");
  const add = async (name: string) => {
    clock.advance(1000);
    const { value } = await ask(noor.peer, "call", "person.device.code", { personId: sam.person });
    return pair(port, (value as Frame).code, name);
  };
  const pc = await add("Sam's PC");
  expect(await joinedOn(sam.peer)).toHaveLength(1);
  clock.advance(1000);
  expect(await joinedOn(sam.peer)).toHaveLength(1);
  sam.peer.socket.close();
  await sam.peer.closed;
  const tablet = await add("Sam's tablet");
  const watch = await add("Sam's watch");
  await ask(me, "call", "device.rename", { deviceId: watch.id, name: "Watch" });
  await ask(me, "call", "device.revoke", { deviceId: tablet.id });
  await ask(me, "command", "person.remove", { personId: noor.person });
  clock.advance(1000);
  // Only the watch: the PC was told of before, and the tablet is gone. Whoever made its code is too.
  const said = { deviceId: watch.id, name: "Watch", by: { name: "Noor" } };
  const next = await restart();
  const phone = await welcomed(next, { credential: sam.token });
  expect(await joinedOn(phone.peer)).toEqual([said]);
  phone.peer.socket.close();
  await phone.peer.closed;
  clock.advance(1000);
  // Told once, and the newest is told of none before it.
  for (const { token } of [sam, watch])
    expect(await joinedOn((await welcomed(next, { credential: token })).peer)).toEqual([]);
  expect(pc.id).not.toBe(watch.id);
  // With people off, it is told nothing, and removes no other device.
  const { value } = await ask(await owner(next), "call", "person.device.code", {
    personId: sam.person,
  });
  clock.advance(1000);
  const last = await pair(next, (value as Frame).code, "Last");
  options.people = false;
  const off = await restart();
  const { peer } = await welcomed(off, { credential: watch.token });
  expect(await joinedOn(peer)).toEqual([]);
  expect(await ask(peer, "call", "device.revoke", { deviceId: last.id })).toMatchObject({
    reason: "not allowed",
  });
  expect(await ask(peer, "call", "person.device.code", { personId: sam.person })).toMatchObject({
    reason: "not allowed",
  });
});

it("#3617: a device from before the record kept who made its code stays, and its person hears no maker of it", async () => {
  const path = recordPath();
  const db = new DatabaseSync(path);
  onTestFinished(() => db.close());
  migrateTo(db, MADE_BY_MIGRATION - 1);
  const [phone, pc] = ["a", "b"].map((letter) => letter.repeat(43));
  addPerson(db);
  db.exec("INSERT INTO meta (key, value) VALUES ('sharing', 'on')");
  for (const [at, token] of [phone, pc].entries())
    db.prepare(
      `INSERT INTO devices
         (id, name, scopes_json, token_hash, host, created_at, last_seen_at, claimed, person_id)
       VALUES (?, 'Phone', '["read","operate","manage"]', ?, NULL, ?, 1, 1, 'sam')`,
    ).run(`device-${at}`, createHash("sha256").update(token!).digest("hex"), at + 1);
  // Its own connection each time: one from before the migration reads the columns it knew.
  const devices = () => {
    const read = new DatabaseSync(path);
    try {
      return read.prepare("SELECT * FROM devices ORDER BY created_at, id").all();
    } finally {
      read.close();
    }
  };
  const before = devices();
  const record = testRecord(path);
  onTestFinished(() => record.close());
  const { port } = await serve(record, { clock: manualClock() });
  expect(devices()).toEqual(
    before.map((device) => ({ ...device, made_by: null, shows_widgets: 0 })),
  );
  expect(record.deviceRows().all()).toMatchObject([
    { id: "device-0", madeBy: null },
    { id: "device-1", madeBy: null },
  ]);
  const { peer, first } = await welcomed(port, { credential: phone });
  expect(first).toMatchObject({ t: "welcome" });
  expect(await joinedOn(peer)).toEqual([]);
});

it("#3617: devices that joined at the same moment stay in the order they joined", () => {
  const record = testRecord(recordPath());
  onTestFinished(() => record.close());
  const rows = record.deviceRows();
  for (const id of ["later-by-name", "earlier-by-name"])
    rows.insert({
      id,
      name: "Phone",
      scopes: ["read"],
      tokenHash: id,
      host: null,
      createdAt: 1,
      lastSeenAt: 1,
      claimed: true,
      pushAddress: null,
      pushChoices: null,
      pushKey: null,
    });
  expect(rows.all().map((row) => row.id)).toEqual(["later-by-name", "earlier-by-name"]);
});

it("#3617: with no team yet, only the owner's own app or a device marked as theirs invites someone", async () => {
  const { port, me, record } = await engine();
  const { value } = await ask(me, "call", "device.code.create");
  const phone = await pair(port, (value as Frame).code);
  const asked = { name: "Sam", role: "member" };
  expect(await ask(phone.peer, "call", "person.invite", asked)).toMatchObject({
    reason: OWNER_DOES,
  });
  expect(await ask(phone.peer, "read", "people.list")).toMatchObject({ reason: OWNER_DOES });
  phone.peer.send({ t: "follow", stream: "shell" });
  const shell = await until(phone.peer, (frame) => frame.t === "shell");
  expect(shell).not.toHaveProperty("people");
  expect(record.view((state) => state.team())).toBe(false);
});

it("#3617: a name is one person's: not the owner's, not anyone's here, nor one an open invite holds", async () => {
  const { port, me, invite, people } = await engine();
  await ask(me, "command", "owner.name.set", { name: "Robin" });
  const refused = async (name: unknown, role: unknown = "member") =>
    (await ask(me, "call", "person.invite", { name, role })).reason;
  expect(await refused("robin")).toBe("Someone here already has that name.");
  expect(await refused("  ")).toBe("That name can't be used. Try another.");
  expect(await refused("Sam", "boss")).toBe("Choose what they can do.");
  const { code } = await invite("Sam", "member");
  expect(await refused("SAM")).toBe("Someone here already has that name.");
  // The owner took the name meanwhile: the code brings nobody in.
  await ask(me, "command", "owner.name.set", { name: "Sam" });
  expect((await pair(port, code)).first).toMatchObject({ t: "refused", reason: "credential" });
  expect((await people()).people).toHaveLength(1);
  expect((await ask(me, "read", "devices.list")).value).toHaveLength(1);
});

it("#3617: an invite ends after five minutes, and the list is told so", async () => {
  const clock = manualClock();
  const { port, me, invite, people } = await engine({ clock });
  const { code } = await invite("Sam", "member");
  me.send({ t: "follow", stream: "shell" });
  const { people: before } = await until(me, (frame) => frame.t === "shell");
  clock.advance(5 * 60_000 + 1);
  const { people: after } = await until(
    me,
    (frame) => frame.t === "shell" && frame.people !== before,
  );
  expect(after).not.toBe(before);
  expect((await people()).invites).toEqual([]);
  expect((await pair(port, code)).first).toMatchObject({ t: "refused", reason: "credential" });
});

it("#3617: a code for another device of someone here adds that device and leaves their role", async () => {
  const { port, me, joins, people } = await engine();
  const sam = await joins("Sam", "manager");
  const { value } = await ask(me, "call", "person.device.code", { personId: sam.person });
  expect((await people()).invites).toEqual([
    {
      codeId: (value as Frame).codeId,
      expiresAt: expect.any(Number),
      personId: sam.person,
      mine: true,
    },
  ]);
  const second = await pair(port, (value as Frame).code, "Sam's PC");
  expect(second.first).toMatchObject({ scopes: DEVICES });
  const listed = (await people()).people[1]!;
  expect(listed).toMatchObject({ name: "Sam", role: "manager" });
  expect(listed.devices.map((each) => each.name)).toEqual(["Sam's phone", "Sam's PC"]);
  // The list of devices names whose each is.
  const devices = (await ask(me, "read", "devices.list")).value as Frame[];
  const sams = { name: "Sam" };
  expect(devices.map((each) => each.person)).toEqual([undefined, sams, sams]);
  const owners = { owner: true, you: true };
  expect(devices.map((each) => each.by)).toEqual([undefined, owners, owners]);
  expect(await ask(me, "call", "person.device.code", { personId: "nobody" })).toMatchObject({
    reason: "That person isn't here any more.",
  });
});

it("#3617: once there is a team, a device that joins with a code that names nobody is shown nothing until the owner marks it", async () => {
  const { port, me, joins, people, chat, send, commit } = await engine();
  const taskId = chat(OWNERS);
  send(taskId, OWNERS);
  const noor = await joins("Noor", "owner");
  const plain = async (peer: Peer) => ask(peer, "call", "device.code.create");
  // Another Owner's code has to say whose the device is.
  expect(await plain(noor.peer)).toMatchObject({
    ok: false,
    reason: "To add a device of yours, use Add a device next to your name in Settings › People.",
  });
  const mine = await pair(port, ((await plain(me)).value as Frame).code, "Laptop");
  expect(mine.first).toMatchObject({ t: "welcome", scopes: [] });
  mine.peer.send({ t: "follow", stream: "shell" });
  expect(await until(mine.peer, (frame) => frame.t === "shell")).toEqual({
    t: "shell",
    sequence: expect.any(Number),
    tasks: [],
    bots: [],
    subscriptions: [],
    ...{ cantMakeBots: true, cantRunComputer: true, ownersAlone: true },
  });
  mine.peer.send({ t: "follow", stream: "task", taskId });
  expect(await until(mine.peer, (frame) => frame.t === "task.snapshot")).toMatchObject({
    task: null,
    messages: [],
    turns: [],
  });
  for (const [t, kind, payload] of [
    ["read", "messages.search", { query: "Hello" }],
    ["read", "task.history", { taskId }],
    ["read", "devices.list", {}],
    ["read", "people.list", {}],
    ["read", "checkins.list", {}],
    ["command", "message.send", { taskId, text: "Hello" }],
    ["call", "device.code.create", {}],
    ["call", "device.here", { here: true }],
  ] as const)
    expect(await ask(mine.peer, t, kind, payload), kind).toMatchObject({ reason: "not allowed" });
  // What happens there is told to it in nothing.
  commit("message.send", { taskId, text: "More" }, OWNERS);
  const seen: unknown[] = [];
  mine.peer.send({ t: "ping" });
  await until(mine.peer, (frame) => (seen.push(frame.t), frame.t === "pong"));
  expect(seen).toEqual(["pong"]);

  // It shows its code, hears that it was marked and connects again with all the owner's may do.
  const understood = await ask(mine.peer, "call", "connection.understands", { markCode: true });
  expect(understood).toMatchObject({ ok: true });
  expect(await ask(mine.peer, "call", "device.owner.get")).toMatchObject({
    value: { mine: false },
  });
  const asked = (await ask(mine.peer, "call", "device.owner.ask")).value as Frame;
  const mark = { deviceId: mine.id, ownerDevice: true, code: asked.code };
  expect(await ask(me, "call", "device.owner.set", mark)).toMatchObject({ ok: true });
  expect(await mine.peer.closed).toBe(1001);
  const again = await welcomed(port, { credential: mine.token });
  expect(again.first).toMatchObject({ scopes: DEVICES });
  expect((await people(again.peer)).people[0]).toMatchObject({
    you: true,
    devices: [{ id: mine.id, name: "Laptop" }],
  });
});

it("#3617: a code says that its device will wait to be marked, by the rule it then waits by", async () => {
  const { port, me, joins, people } = await engine();
  const plain = async () => (await ask(me, "call", "device.code.create")).value as Frame;
  // Alone, a new device has all the owner's may do at once.
  const alone = await plain();
  expect(alone).not.toHaveProperty("waitsForMark");
  expect((await pair(port, alone.code)).first).toMatchObject({ scopes: DEVICES });
  await joins("Noor", "owner");
  const shared = await plain();
  expect(shared).toMatchObject({ waitsForMark: true });
  expect((await pair(port, shared.code)).first).toMatchObject({ scopes: [] });
  // One for a person is theirs as it joins, and a computer for work is nobody's device.
  const { id: personId } = (await people()).people[1]!;
  for (const [kind, payload] of [
    ["person.device.code", { personId }],
    ["machine.code.create", {}],
  ] as const)
    expect((await ask(me, "call", kind, payload)).value, kind).not.toHaveProperty("waitsForMark");
});

it("#3617: with several people, no phone's code is made where it is sure that no device can be marked, unless the owner's app is open there", async () => {
  let terminal: ToldWay = "unconfirmable";
  const sudo = async () => (terminal === "not-administrator" ? "yes" : terminal);
  const clock = manualClock();
  const { port, me, joins } = await engine({
    clock,
    markTerminal: sudo,
    markAdministrator: async () => terminal !== "not-administrator",
  });
  // The owner's other computer, marked while the app was open.
  const { value } = await ask(me, "call", "device.code.create");
  const mac = await pair(port, (value as Frame).code, "Laptop");
  const { code } = (await ask(mac.peer, "call", "device.owner.ask")).value as Frame;
  await ask(me, "call", "device.owner.set", { deviceId: mac.id, ownerDevice: true, code });
  const make = (payload = {}) => ask(mac.peer, "call", "device.code.create", payload);
  await joins("Noor", "owner");
  // The app there takes a code itself.
  expect(await make()).toMatchObject({ value: { waitsForMark: true } });
  me.socket.close();
  await me.closed;
  const refusals = [
    ["unconfirmable", MARK_WORDS.unconfirmable],
    ["not-administrator", MARK_WORDS.notAdministrator],
  ] as const;
  for (const [way, reason] of refusals) {
    terminal = way;
    clock.jump(SUDO_KEEP_MS);
    await vi.waitFor(async () => expect(await make()).toMatchObject({ ok: false, reason }));
  }
  // Not sure of it, or able to confirm it: the code is made.
  for (const way of ["no", "yes"] as const) {
    terminal = way;
    clock.jump(SUDO_KEEP_MS);
    expect(await make(), way).toMatchObject({ value: { waitsForMark: true } });
  }
});

it("#3617: a device from before anyone joined keeps what it had, and the owner is told how many aren't marked", async () => {
  const { port, me, old, joins, people } = await engine();
  expect((await people()).unmarked).toBe(1);
  const noor = await joins("Noor", "owner");
  const { value } = await ask(me, "call", "device.code.create");
  const later = await pair(port, (value as Frame).code, "Laptop");
  expect(later.first).toMatchObject({ scopes: [] });
  expect((await people()).unmarked).toBe(1);
  expect(await people(noor.peer)).not.toHaveProperty("unmarked");
  expect((await welcomed(port, { credential: old })).first).toMatchObject({ scopes: DEVICES });
});

it("#3617: a device counts as one from before the team only when it joined before the first person did, by the order they came in", async () => {
  const clock = manualClock();
  const { port, me, invite, joins } = await engine({ clock });
  const plain = async (name: string) => {
    const { value } = await ask(me, "call", "device.code.create");
    return pair(port, (value as Frame).code, name);
  };
  clock.jump(10 * 3_600_000);
  // One from before, and then the clock goes back before the first person joins.
  const before = await plain("Laptop");
  clock.jump(-3_600_000);
  await pair(port, (await invite("Sam", "member")).code, "Sam's phone");
  expect((await welcomed(port, { credential: before.token })).first).toMatchObject({
    scopes: DEVICES,
  });
  // And again, before the next device and the next person.
  clock.jump(-3_600_000);
  expect((await plain("Tablet")).first).toMatchObject({ scopes: [] });
  await joins("Kit", "manager");
  expect((await welcomed(port, { credential: before.token })).first).toMatchObject({
    scopes: DEVICES,
  });
});

it("#3617: the owner's list says which device waits to be marked: one that joined since there was a team", async () => {
  const { port, me, joins } = await engine();
  const code = async () => ((await ask(me, "call", "device.code.create")).value as Frame).code;
  const listed = async (peer: Peer = me) => {
    const { value } = await ask(peer, "read", "devices.list");
    return (value as Frame[]).map(({ name, mayMark, waits }) => [name, mayMark, waits]);
  };
  await pair(port, await code(), "Tablet");
  // Alone on the engine, nothing waits.
  expect(await listed()).toEqual([
    [expect.any(String), "alone", undefined],
    ["Tablet", "alone", undefined],
  ]);
  const noor = await joins("Noor", "owner");
  const laptop = await pair(port, await code(), "Laptop");
  expect(await listed()).toEqual([
    [expect.any(String), "team", undefined],
    ["Tablet", "team", undefined],
    ["Noor's phone", undefined, undefined],
    ["Laptop", "team", true],
  ]);
  // To the owner's own app alone.
  expect((await listed(noor.peer)).map(([, , waits]) => waits)).toEqual(Array(4).fill(undefined));
  const { code: shown } = (await ask(laptop.peer, "call", "device.owner.ask")).value as Frame;
  const mark = { deviceId: laptop.id, ownerDevice: true, code: shown };
  expect(await ask(me, "call", "device.owner.set", mark)).toMatchObject({ ok: true });
  expect((await listed()).at(-1)).toEqual(["Laptop", undefined, undefined]);
});

it("#3617: a computer that bots work on joins a shared engine as before", async () => {
  const { port, me, joins } = await engine();
  await joins("Sam", "member");
  const { value } = await ask(me, "call", "machine.code.create");
  expect(value).toMatchObject({ engineId: expect.any(String) });
  expect(value).not.toHaveProperty("personId");
  const peer = await connect(port);
  const join = { code: (value as Frame).code, name: "Studio" };
  peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, join });
  expect(await peer.next()).toMatchObject({ t: "welcome", scopes: ["work"] });
});

it("#3617: another role counts at once, ends the invites they made and has their devices connect again", async () => {
  const { port, me, invite, joins, people } = await engine();
  const kit = await joins("Kit", "manager");
  const { code } = await invite("Sam", "member", kit.peer);
  const set = (role: string) =>
    ask(me, "command", "person.role.set", { personId: kit.person, role });
  expect(await set("boss")).toMatchObject({ reason: "Choose what they can do." });
  expect(await set("member")).toMatchObject({ ok: true });
  expect(await kit.peer.closed).toBe(1001);
  const again = await welcomed(port, { credential: kit.token });
  expect(again.first).toMatchObject({ t: "welcome", scopes: ["read", "operate"] });
  expect((await people()).invites).toEqual([]);
  expect((await pair(port, code)).first).toMatchObject({ t: "refused", reason: "credential" });
  expect((await people()).people[1]).toMatchObject({ name: "Kit", role: "member" });
});

it.each(["writer", "link", "queued message"])(
  "#5913: a role change replaces an earlier page with a %s",
  async (what) => {
    const { me, chat, send, db, joins, port, commit } = await engine();
    const sam = await joins("Sam", "manager");
    const taskId = chat(OWNERS);
    const queued = what === "queued message";
    const first = send(taskId, OWNERS);
    const { messageId } = queued ? send(taskId, OWNERS, true) : first;
    if (what === "writer") {
      const writer = landedWriter({ who: "person", name: "Ana" }, "Desk", true);
      db.prepare("UPDATE messages SET source = 'moved', line_json = ? WHERE id = ?").run(
        JSON.stringify(writer),
        messageId,
      );
    } else if (what === "link") {
      const links = [{ taskId: chat(OWNERS), name: "Notes" }];
      db.prepare("UPDATE messages SET links_json = ? WHERE id = ?").run(
        JSON.stringify(links),
        messageId,
      );
    }
    if (!queued) commit("turn.end", { turnId: first.turnId, status: "finished" });
    const last = send(taskId, OWNERS, queued);
    const running = queued ? first : last;
    const follow = { t: "follow", stream: "task", taskId };
    sam.peer.send(follow);
    const before = await until(sam.peer, (frame) => frame.t === "task.snapshot");
    if (what === "writer") expect(JSON.stringify(before)).toContain("Ana, on Desk");
    else expect((before.messages as Frame[]).at(-2)).not.toHaveProperty("cantChange");
    sam.peer.socket.terminate();
    await ask(me, "command", "person.role.set", { personId: sam.person, role: "member" });
    for (const itemId of ["a", "b"])
      commit("turn.item", {
        turnId: running.turnId,
        itemId,
        kind: "command",
        status: "completed",
        title: "List",
        detail: "x".repeat(600 * 1024),
      });
    const { peer } = await welcomed(port, { credential: sam.token });
    peer.send({ ...follow, after: before.sequence, limit: 1 });
    const page = await until(peer, (frame) => frame.t === "task.snapshot");
    expect(page.upToDate).toBeUndefined();
    const earlier = await ask(peer, "read", "task.history", {
      taskId,
      before: (page.messages as Frame[])[0]!.id,
      limit: 1,
    });
    if (what === "writer") expect(JSON.stringify(earlier)).toContain("Ana, on another computer");
    else expect(earlier.value).toMatchObject({ messages: [{ id: messageId, cantChange: true }] });
  },
);

it("#5913: a role change while away sends no large chat again that says nothing by role", async () => {
  const { me, chat, send, joins, port, commit } = await engine();
  const sam = await joins("Sam", "manager");
  const taskIds = [1, 2, 3].map(() => {
    const taskId = chat(OWNERS);
    const { turnId } = send(taskId, OWNERS);
    const step = { kind: "command", status: "completed", title: "List" };
    for (const itemId of ["a", "b", "c"])
      commit("turn.item", { turnId, itemId, ...step, detail: "x".repeat(1024 * 1024) });
    commit("turn.end", { turnId, status: "finished" });
    return taskId;
  });
  const cursors = new Map<string, unknown>();
  for (const taskId of taskIds) {
    sam.peer.send({ t: "follow", stream: "task", taskId });
    const { sequence } = await until(sam.peer, (frame) => frame.t === "task.snapshot");
    cursors.set(taskId, sequence);
  }
  sam.peer.socket.terminate();
  await ask(me, "command", "person.role.set", { personId: sam.person, role: "member" });
  const { peer } = await welcomed(port, { credential: sam.token });
  for (const [taskId, after] of cursors) peer.send({ t: "follow", stream: "task", taskId, after });
  peer.send({ t: "ping" });
  await until(peer, (frame) => frame.t === "pong");
  const sent = peer.texts.map((text) => JSON.parse(text) as Frame);
  expect(sent.filter(({ taskId }) => taskIds.includes(String(taskId)))).toEqual(
    taskIds.map((taskId) => ({ t: "task.events", taskId, events: [] })),
  );
});

it.each(["pin", "step", "reaction"])(
  "#5913: a reconnect after a %s and a role change replaces old words before advancing the cursor",
  async (what) => {
    const { me, chat, send, db, joins, port, commit } = await engine();
    const sam = await joins("Sam", "manager");
    const taskId = chat(OWNERS);
    const { messageId, turnId } = send(taskId, OWNERS);
    const line = { kind: "bot-moved", botId: "ada", from: "PC", permissions: "ask", routines: 0 };
    db.prepare("UPDATE messages SET role = 'system', line_json = ? WHERE id = ?").run(
      JSON.stringify(line),
      messageId,
    );
    sam.peer.send({ t: "follow", stream: "task", taskId });
    const { sequence } = await until(sam.peer, (frame) => frame.t === "task.snapshot");
    sam.peer.socket.terminate();
    await ask(me, "command", "person.role.set", { personId: sam.person, role: "member" });
    if (what === "pin") commit("task.pin", { taskId, pinned: true }, OWNERS);
    else if (what === "reaction")
      commit("message.react", { messageId, emoji: "\u{1f44d}" }, OWNERS);
    else
      commit("turn.item", {
        turnId,
        itemId: "step",
        kind: "command",
        status: "completed",
        title: "List",
      });
    const { peer } = await welcomed(port, { credential: sam.token });
    peer.send({ t: "follow", stream: "task", taskId, after: sequence });
    // The socket can close after this first reply and reconnect from its cursor.
    const first = await until(peer, (frame) => frame.taskId === taskId);
    expect(first).toMatchObject({
      t: "task.snapshot",
      task: { pinned: what === "pin" },
      upToDate: true,
    });
    expect(JSON.stringify(first)).toContain("another computer");
    if (what === "reaction")
      expect(first.messages).toMatchObject([{ reactedBy: [{ emoji: "\u{1f44d}" }] }]);
  },
);

it.each(["a run that didn't start", "a bot that moved here"])(
  "a chat with %s is sent anew to someone whose role changed while their app was away, over a restart too, and never as they only connect again",
  async (what) => {
    const { me, chat, send, db, joins, restart, port } = await engine();
    const sam = await joins("Sam", "manager");
    const taskId = chat(OWNERS);
    const { messageId, turnId } = send(taskId, OWNERS);
    if (what === "a bot that moved here") {
      const line = { kind: "bot-moved", botId: "ada", from: "PC", permissions: "ask", routines: 0 };
      db.prepare("UPDATE messages SET role = 'system', line_json = ? WHERE id = ?").run(
        JSON.stringify(line),
        messageId,
      );
    } else
      db.prepare(
        "UPDATE turns SET status = 'failed', failure_kind = 'other', failure_message = ? WHERE id = ?",
      ).run(asksNotYetLine("OpenCode", "Ada"), turnId);
    sam.peer.send({ t: "follow", stream: "task", taskId });
    let after = (await until(sam.peer, (frame) => frame.t === "task.snapshot")).sequence;
    sam.peer.socket.terminate();
    /** The pages it is sent as it connects again and follows the chat from where it was. */
    const pages = async () => {
      const { peer } = await welcomed(port, { credential: sam.token });
      peer.send({ t: "follow", stream: "task", taskId, after });
      peer.send({ t: "read", id: "last", kind: "people.list", payload: {} });
      const got: Frame[] = [];
      await until(peer, (frame) => {
        if (frame.t === "task.snapshot") got.push(frame);
        return frame.id === "last";
      });
      peer.socket.terminate();
      after = got.at(-1)?.sequence ?? after;
      return got.map((page) => JSON.stringify(page));
    };
    const role = (to: string) =>
      ask(me, "command", "person.role.set", { personId: sam.person, role: to });
    for (const _ of [1, 2]) expect(await pages()).toEqual([]);
    expect(await role("member")).toMatchObject({ ok: true });
    const [others, ...more] = await pages();
    expect(others).toMatch(/Ask a Manager or the owner|another computer/u);
    expect(more).toEqual([]);
    expect(await pages()).toEqual([]);
    expect(await role("manager")).toMatchObject({ ok: true });
    await restart();
    const [theirs] = await pages();
    expect(theirs).toMatch(/or give Ada full access|"from":"PC"/u);
    expect(await pages()).toEqual([]);
  },
);

it("#3617: an Owner made a Member or removed has every invite they made and every code made for them ended in the same step", async () => {
  for (const change of ["person.role.set", "person.remove"]) {
    const { port, me, invite, joins, people } = await engine();
    const noor = await joins("Noor", "owner");
    noor.peer.send({ t: "follow", stream: "shell" });
    await until(noor.peer, (frame) => frame.t === "shell" && frame.people !== undefined);
    const theirs = await invite("Ana", "owner", noor.peer);
    const code = async (peer: Peer) =>
      (await ask(peer, "call", "person.device.code", { personId: noor.person })).value as Frame;
    const codes = [theirs, await code(noor.peer), await code(me)];
    const mine = await invite("Sam", "member");
    const payload = { personId: noor.person, role: "member" };
    expect(await ask(me, "command", change, payload), change).toMatchObject({ ok: true });
    expect((await people()).invites.map(({ codeId }) => codeId)).toEqual([mine.codeId]);
    for (const { code: over } of codes)
      expect((await pair(port, over)).first).toMatchObject({ t: "refused", reason: "credential" });
  }
});

it("#3617: with every code open a code for a person is refused, and none that names nobody ends one of theirs", async () => {
  const { port, me, invite, joins, people } = await engine();
  const kit = await joins("Kit", "manager");
  const plain = async () => (await ask(me, "call", "device.code.create")) as Frame;
  const first = (await plain()).value as Frame;
  for (const name of ["Ana", "Ben", "Sam"]) await invite(name, "member");
  const last = (await plain()).value as Frame;
  const full = { reason: "Five codes are open already. Wait until one runs out." };
  const more = { name: "Noor", role: "member" };
  expect(await ask(kit.peer, "call", "person.invite", more)).toMatchObject(full);
  // The owner's next code for a device of theirs ends their oldest such code, as with no team.
  expect((await plain()).ok).toBe(true);
  expect((await pair(port, first.code)).first).toMatchObject({ t: "refused" });
  expect((await people()).invites).toHaveLength(3);
  expect((await pair(port, last.code)).first).toMatchObject({ t: "welcome" });
  await invite("Mia", "member");
  expect((await plain()).ok).toBe(true);
  expect((await people()).invites).toHaveLength(4);
});

it("#3617: a code for another computer ends with the role or the removal of the Owner who made it", async () => {
  for (const change of ["person.role.set", "person.remove"]) {
    const { port, me, joins } = await engine();
    const noor = await joins("Noor", "owner");
    const code = async (peer: Peer) =>
      ((await ask(peer, "call", "machine.code.create")).value as Frame).code;
    const [theirs, mine] = [await code(noor.peer), await code(me)];
    await ask(me, "command", change, { personId: noor.person, role: "manager" });
    const joined = async (given: unknown) => {
      const peer = await connect(port);
      peer.send({
        t: "hello",
        protocol: ENGINE_PROTOCOL,
        join: { code: given, name: "Studio" },
      });
      return peer.next();
    };
    expect(await joined(theirs), change).toMatchObject({ t: "refused" });
    expect(await joined(mine), change).toMatchObject({ t: "welcome" });
  }
});

it("#3617: no client brings a person in without a code, the owner's own app either", async () => {
  const { me, joins, people } = await engine();
  const noor = await joins("Noor", "owner");
  const payload = { personId: "ana", name: "Ana", role: "member" };
  for (const peer of [me, noor.peer])
    for (const t of ["command", "call", "read"] as const)
      expect(await ask(peer, t, "person.join", payload), t).toMatchObject({ ok: false });
  expect((await people()).people).toHaveLength(2);
});

it("#3617: someone made a Member has a Member's rights at once, in a run that is going, a card and what waits", async () => {
  const { me, db, record, chat, send, answer, tap, status, commit, ada } = await engine();
  addPerson(db, "kit", "manager");
  const KITS: From = { allowed: "manage", owner: false, person: "kit" };
  const running = send(chat(KITS), KITS);
  const waiting = send(chat(KITS), KITS, true);
  const mine = send(chat(OWNERS), OWNERS);
  const shared = send(chat(KITS), KITS);
  answer(shared.turnId);
  const tapped = send(chat(KITS), KITS);
  tap(tapped.turnId);
  const routine = commit("checkin.create", { botId: ada, ...ROUTINE }, KITS).receipt.made[0]!;
  const allowed = (messageId: string) => record.view((state) => state.speakerOf(messageId).allowed);
  expect(allowed(running.messageId)).toBe("manage");
  const role = (to: string) => ask(me, "command", "person.role.set", { personId: "kit", role: to });

  // No less for an Owner than for a Manager: nothing of theirs ends.
  expect(await role("owner")).toMatchObject({ ok: true });
  expect(status(running.turnId)).toBe("running");
  expect(await role("member")).toMatchObject({ ok: true });
  // It didn't ask before every change, and can't be made to.
  expect(status(running.turnId)).toBe("stopping");
  expect(status(tapped.turnId)).toBe("stopping");
  expect(status(mine.turnId)).toBe("running");
  // The owner's words are in this one too, so it goes on, with a Member's rights.
  expect(status(shared.turnId)).toBe("running");
  expect(record.view((state) => asksForWords(state, shared.turnId))).toBe(true);
  // What waits is still there, and asks before every change once it begins.
  expect(status(waiting.turnId)).toBe("queued");
  expect(record.view((state) => willAskForWords(state, waiting.turnId))).toBe(true);
  expect(record.view((state) => state.checkInSpeaker(routine).allowed)).toBe("operate");
});

it("#3617: a yes to an open card is a Manager's no more once they are a Member", async () => {
  const { port, me, joins, chat, send, commit } = await engine();
  const kit = await joins("Kit", "manager");
  const taskId = chat(OWNERS);
  const { turnId } = send(taskId, OWNERS);
  const requestId = randomUUID();
  const options = [{ id: "allow_once", label: "Allow" }];
  const card = { kind: "approval", prompt: "Run it?", options, status: "open" };
  commit("turn.request", { turnId, requestId, ...card });
  const follow = { t: "follow", stream: "task", taskId };
  kit.peer.send(follow);
  const page = await until(kit.peer, (frame) => frame.t === "task.snapshot");
  expect(page.requests).toMatchObject([{ you: { answer: true } }]);
  kit.peer.socket.terminate();
  await ask(me, "command", "person.role.set", { personId: kit.person, role: "member" });
  const again = await welcomed(port, { credential: kit.token });
  again.peer.send({ ...follow, after: page.sequence });
  const refreshed = await until(again.peer, (frame) => frame.taskId === taskId);
  expect(refreshed).toMatchObject({
    t: "task.snapshot",
    requests: [{ you: { answer: false } }],
    upToDate: true,
  });
  const yes = { turnId, requestId, answer: { optionId: "allow_once" } };
  expect(await ask(again.peer, "command", "request.answer", yes)).toMatchObject({
    reason: "Only a Manager or the owner can allow this.",
  });
});

it("#3617: nobody can remove the original owner or give them another role", async () => {
  const { joins, people, record } = await engine();
  const noor = await joins("Noor", "owner");
  const owner = (await people(noor.peer)).people[0]!;
  expect(owner).toMatchObject({ owner: true, role: "owner" });
  expect(owner).not.toHaveProperty("id");
  const personId = record.view((state) => state.ownerPerson());
  for (const kind of ["person.remove", "person.role.set"])
    expect(await ask(noor.peer, "command", kind, { personId, role: "member" })).toMatchObject({
      ok: false,
    });
  expect((await people()).people[0]).toEqual({ ...owner, you: true, addsDevice: true });
});

it("#3617: an open card says anew who can answer it as the owner gives themselves another name, and as someone's last device goes or their first joins", async () => {
  const { me, port, joins, chat, send, commit } = await engine();
  const sam = await joins("Sam", "member");
  const kit = await joins("Kit", "manager");
  const taskId = chat(OWNERS);
  const { turnId } = send(taskId, OWNERS);
  const options = [{ id: "allow_once", label: "Allow" }];
  const card = { kind: "approval", prompt: "Run it?", options, status: "open" };
  commit("turn.request", { turnId, requestId: "r1", ...card });
  sam.peer.send({ t: "follow", stream: "task", taskId });
  /** The names on the card of the next whole chat Sam's app is sent. */
  const named = async () => {
    const { requests } = await until(sam.peer, (frame) => frame.t === "task.snapshot");
    return (requests as { canAnswer: Frame[] }[])[0]!.canAnswer.map(({ name }) => name);
  };
  expect(await named()).toEqual([undefined, "Kit"]);
  await ask(me, "command", "owner.name.set", { name: "Robin" });
  expect(await named()).toEqual(["Robin", "Kit"]);
  expect(await ask(me, "call", "device.revoke", { deviceId: kit.id })).toMatchObject({
    ok: true,
  });
  expect(await named()).toEqual(["Robin"]);
  const { value } = await ask(me, "call", "person.device.code", { personId: kit.person });
  const again = await pair(port, (value as Frame).code, "Kit's PC");
  expect(again.first.t).toBe("welcome");
  expect(await named()).toEqual(["Robin", "Kit"]);
  // Another device of somebody who has one changes nothing of it, so nothing is sent.
  const { value: more } = await ask(me, "call", "person.device.code", { personId: kit.person });
  const from = sam.peer.texts.length;
  await pair(port, (more as Frame).code, "Kit's tablet");
  await ask(sam.peer, "read", "checkins.list");
  expect(sam.peer.texts.slice(from).filter((text) => text.includes("task.snapshot"))).toEqual([]);
});

it("#3617: removing someone ends their devices, the runs that are theirs alone and what they sent that waits; chats stay", async () => {
  const { port, me, joins, chat, send, answer, tap, status, commit, record, ada, people } =
    await engine();
  const sam = await joins("Sam", "member");
  const { value: more } = await ask(me, "call", "person.device.code", { personId: sam.person });
  const tablet = await pair(port, (more as Frame).code, "Tablet");
  const SAMS: From = { allowed: "operate", owner: false, person: sam.person };
  const theirs = chat(SAMS);
  const running = send(theirs, SAMS);
  const waiting = send(chat(SAMS), SAMS, true);
  const mine = send(chat(OWNERS), OWNERS);
  // The owner's words are in this one too, so it goes on.
  const both = chat(SAMS);
  const shared = send(both, SAMS);
  answer(shared.turnId);
  // An option the owner tapped in this one says nothing of theirs, so it ends too.
  const tapped = send(chat(SAMS), SAMS);
  tap(tapped.turnId);
  const routine = commit("checkin.create", { botId: ada, ...ROUTINE }, SAMS).receipt.made[0]!;
  const kept = commit("checkin.create", { botId: ada, ...ROUTINE }, OWNERS).receipt.made[0]!;

  expect(await ask(me, "command", "person.remove", { personId: sam.person })).toMatchObject({
    ok: true,
  });
  for (const { peer, token } of [sam, tablet]) {
    const over = { t: "refused", reason: "revoked", removed: true };
    expect(await until(peer, (frame) => frame.t === "refused")).toEqual(over);
    expect((await welcomed(port, { credential: token })).first).toEqual(over);
  }
  expect((await ask(me, "read", "devices.list")).value).toHaveLength(1);
  expect(status(running.turnId)).toBe("stopping");
  expect(status(tapped.turnId)).toBe("stopping");
  expect(status(waiting.turnId)).toBeUndefined();
  expect(record.view((state) => state.message(waiting.messageId))).toBeUndefined();
  expect(status(mine.turnId)).toBe("running");
  expect(status(shared.turnId)).toBe("running");
  // Their chat stays, says who stopped the run, and keeps their name.
  const lines = record.snapshot(theirs).messages.map((message) => message.text);
  expect(lines).toEqual(["Hello", "The owner stopped this."]);
  expect((await people()).people).toHaveLength(1);
  expect(record.view((state) => state.team())).toBe(true);
  const shown = async (checkInId: string) =>
    (await ask(me, "read", "checkin.get", { checkInId })).value as Frame;
  expect(await shown(routine)).toMatchObject({
    enabled: false,
    person: { name: "Sam" },
    offWith: "Sam",
  });
  expect((await shown(kept)).enabled).toBe(true);
  // Again changes nothing, and someone unknown is said to be gone.
  expect(await ask(me, "command", "person.remove", { personId: sam.person })).toMatchObject({
    ok: true,
  });
  expect(await ask(me, "command", "person.remove", { personId: "x" })).toMatchObject({
    reason: "That person isn't here any more.",
  });
});

it("#3617: a removal also ends the tasks their runs started, but for one with someone else's words", async () => {
  const { me, db, chat, send, answer, status, commit, record, ada } = await engine();
  addPerson(db);
  // The owner wrote in this chat before, so what its bot asks another for counts as several people's.
  const taskId = chat(SAMS);
  commit("turn.end", { turnId: send(taskId, OWNERS).turnId, status: "finished" });
  const asker = send(taskId, SAMS);
  const start = () => {
    const startedBy = { botId: ada, taskId, turnId: asker.turnId, tool: "start_task" };
    const { events } = commit("task.start", { botId: ada, text: "Help", startedBy });
    const started = String(events.find((event) => event.kind === "message.sent")!.taskId);
    const { id: turnId } = record.snapshot(started).turns[0]!;
    commit("turn.begin", { turnId, subscriptionId: "codex", canSteer: true });
    return { started, turnId };
  };
  const [alone, joined] = [start(), start()];
  answer(joined.turnId);
  // The run that started them is over; they still go.
  commit("turn.end", { turnId: asker.turnId, status: "finished" });
  await ask(me, "command", "person.remove", { personId: "sam" });
  expect(status(alone.turnId)).toBe("stopping");
  expect(status(joined.turnId)).toBe("running");
});

it("#3617: someone removed is let in no more, on a connection already open, on the next and once the engine starts again, and is told why", async () => {
  const { port, me, joins, people, db, restart } = await engine();
  const sam = await joins("Sam", "member");
  const { value } = await ask(me, "call", "person.device.code", { personId: sam.person });
  await ask(me, "command", "person.remove", { personId: sam.person });
  const over = { t: "refused", reason: "revoked", removed: true };
  expect(await until(sam.peer, (frame) => frame.t === "refused")).toEqual(over);
  expect((await welcomed(port, { credential: sam.token })).first).toEqual(over);
  expect((await pair(port, (value as Frame).code)).first).toMatchObject({ t: "refused" });
  const left = db.prepare("SELECT COUNT(*) AS n FROM devices WHERE person_id IS NOT NULL");
  expect(left.get()?.n).toBe(0);
  // Their name is free again, for them or another.
  expect(await ask(me, "call", "person.invite", { name: "Sam", role: "member" })).toMatchObject({
    ok: true,
  });
  expect((await people()).invites).toHaveLength(1);
  // A device the owner removed is told only that its session is over.
  const { value: plain } = await ask(me, "call", "device.code.create");
  const phone = await pair(port, (plain as Frame).code);
  await ask(me, "call", "device.revoke", { deviceId: phone.id });
  expect(await until(phone.peer, (frame) => frame.t === "refused")).not.toHaveProperty("removed");
  const again = await restart();
  expect((await welcomed(again, { credential: sam.token })).first).toEqual(over);
  expect((await welcomed(again, { credential: phone.token })).first).toEqual({
    t: "refused",
    reason: "credential",
  });
});

it("#3617: the owner takes a routine that is nobody's as theirs, and nobody else can", async () => {
  const { me, joins, commit, ada, record } = await engine();
  const id = commit("checkin.create", { botId: ada, ...ROUTINE }).receipt.made[0]!;
  const shown = async (peer: Peer) =>
    (await ask(peer, "read", "checkin.get", { checkInId: id })).value as Frame;
  const { nobodys, mark } = await shown(me);
  expect({ nobodys, mark }).toEqual({ nobodys: true, mark: expect.any(String) });
  const kit = await joins("Kit", "manager");
  const noor = await joins("Noor", "owner");
  for (const { peer } of [kit, noor]) {
    for (const key of ["nobodys", "mark"]) expect(await shown(peer)).not.toHaveProperty(key);
    expect(await ask(peer, "command", "checkin.claim", { checkInId: id, mark })).toMatchObject({
      reason: OWNER_DOES,
    });
  }
  // The answer can be lost: the same again is no change.
  for (const _ of [1, 2])
    expect(await ask(me, "command", "checkin.claim", { checkInId: id, mark })).toMatchObject({
      ok: true,
    });
  for (const key of ["nobodys", "mark"]) expect(await shown(me)).not.toHaveProperty(key);
  expect(record.view((state) => state.checkInSpeaker(id))).toEqual({
    person: record.view((state) => state.ownerPerson()),
    allowed: "owner",
  });
  // Someone's own stays theirs.
  const from: From = { allowed: "manage", owner: false, person: kit.person };
  const kits = commit("checkin.create", { botId: ada, ...ROUTINE }, from).receipt.made[0]!;
  expect(await ask(me, "command", "checkin.claim", { checkInId: kits })).toMatchObject({
    reason: "This routine belongs to Kit.",
  });
  // Once they are gone the owner may take it, with its mark.
  await ask(me, "command", "person.remove", { personId: kit.person });
  const { value } = await ask(me, "read", "checkin.get", { checkInId: kits });
  const left = { checkInId: kits, mark: (value as Frame).mark };
  expect(await ask(me, "command", "checkin.claim", left)).toMatchObject({ ok: true });
});

it.each([
  ["its message", "checkin.update", { text: "Another digest." }],
  ["the end of a long message", "checkin.update", { text: `${"Digest. ".repeat(500)}And more.` }],
  ["its name", "checkin.update", { name: "News" }],
  ["its time", "checkin.update", { schedule: { kind: "every", ms: 7_200_000, anchor: 0 } }],
  ["where its runs go", "checkin.update", { target: "one-task" }],
  ["whether it is on", "checkin.disable", {}],
  [
    "what it reads",
    "checkin.update",
    { purpose: "brief", reads: [{ kind: "overnight" }], deliver: { chat: true, phone: false } },
  ],
])(
  "#3617: the owner takes a routine only as the list showed it: once %s changed, it is refused and the list has its new mark",
  async (_, kind, change) => {
    const { me, commit, ada, record } = await engine();
    // From a device nobody marked, so it stays nobody's.
    const from: From = { allowed: "manage", owner: false };
    const made = { botId: ada, ...ROUTINE, text: "Digest. ".repeat(500) };
    const checkInId = commit("checkin.create", made, from).receipt.made[0]!;
    const listed = async () => {
      const { value } = await ask(me, "read", "checkins.list", { limit: 50 });
      return (value as { checkIns: Frame[] }).checkIns.find(({ id }) => id === checkInId)!;
    };
    const claim = (mark?: unknown) =>
      ask(me, "command", "checkin.claim", { checkInId, ...(mark !== undefined && { mark }) });
    const { mark } = await listed();
    commit(kind, { checkInId, ...change }, from);
    const now = await listed();
    expect(now).toMatchObject({ nobodys: true, mark: expect.any(String) });
    expect(now.mark).not.toBe(mark);
    // Nor with no mark at all.
    for (const old of [mark, undefined, null])
      expect(await claim(old)).toMatchObject({
        ok: false,
        reason: "the routine has changed since.",
      });
    expect(record.view((state) => state.checkInSpeaker(checkInId)).person).toBeNull();
    expect(await claim(now.mark)).toMatchObject({ ok: true });
    expect(await listed()).not.toHaveProperty("nobodys");
  },
);

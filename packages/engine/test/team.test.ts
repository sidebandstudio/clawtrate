// People on a shared engine (#3617): who the record keeps, whose each chat is, how a reply's words
// count, what of the original owner's stays theirs once the engine has a team, and what each role
// may ask for. No command adds a person yet, so each one here is a stand-in written into the row.
// No agent runs.
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, onTestFinished } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { createBot } from "../src/bots/index.ts";
import { botCallers, botReaders, createBotResolver } from "../src/bots/work.ts";
import { mayAllow, roleRefusal } from "../src/devices/roles.ts";
import { ENGINE_PROTOCOL, type EngineRecord } from "../src/index.ts";
import { listTasks } from "../src/tools/list-tasks.ts";
import {
  forgetTool,
  MEMORY_TOOLS_ELSEWHERE,
  rememberTool,
  replaceMemoryTool,
} from "../src/tools/memory.ts";
import { ToolRefusal, type Tool, type ToolContext } from "../src/tools/tool.ts";
import {
  asksForWords,
  chatMayUseProfile,
  SEVERAL,
  repliesGiven,
  willAskForWords,
  wordsMayJoin,
  wordsMayManage,
  wordsMayUse,
  type From,
  type Speaker,
} from "../src/turns/speaker.ts";
import type { MemoryEntry, Scope } from "../src/wire/frames.ts";
import { CALL_SCOPES, callScope, COMMAND_SCOPES, READ_SCOPES } from "../src/wire/scopes.ts";
import { addPerson, BEFORE_GIVEN_AT, BEFORE_PEOPLE, recordPath, testRecord } from "./helpers.ts";
import { connect, markOwn, owner, serve, type Frame, type Peer } from "./socket.ts";

const OWNERS: From = { allowed: "owner", owner: true };
const PHONES: From = { allowed: "manage", owner: false };
const MANAGERS: From = { allowed: "manage", owner: false, person: "kit" };
const MEMBERS: From = { allowed: "operate", owner: false, person: "sam" };

const TEA = "Likes tea.";
const PLAN = "Keeps a weekly plan.";

/** A record with two ready bots, Ada and Bo, each with its folder, and the owner's profile. */
function engine() {
  const home = tempDir("team-");
  const botsRoot = join(home, "bots");
  const profile = join(home, "profile");
  mkdirSync(botsRoot);
  mkdirSync(profile);
  writeFileSync(join(profile, "USER.md"), `- ${TEA}\n`);
  const path = recordPath();
  const record: EngineRecord = testRecord(path, { newId: randomUUID });
  onTestFinished(() => record.close());
  const db = new DatabaseSync(path);
  onTestFinished(() => db.close());
  const [ada, bo] = ["Ada", "Bo"].map((name) => {
    const { id, createdAt } = createBot(botsRoot, { name, job: "Plans.", agent: "codex" });
    writeFileSync(join(botsRoot, id, "MEMORY.md"), `- ${PLAN}\n`);
    db.prepare(
      `INSERT INTO bots (id, name, picture_json, agent, permissions, created_at, status, subscription)
       VALUES (?, ?, 'null', 'codex', 'full', ?, 'ready', 'codex')`,
    ).run(id, name, createdAt);
    return id;
  }) as [string, string];
  let at = 1000;
  const commit = (kind: string, payload: Frame, from?: From) => {
    const result = record.commit({
      id: randomUUID(),
      kind,
      payload,
      at: ++at,
      ...(from && { from }),
    });
    expect(result.receipt.status, `${kind}: ${result.receipt.error}`).toBe("accepted");
    return result;
  };
  const begin = (turnId: string) =>
    commit("turn.begin", { turnId, subscriptionId: "codex", canSteer: true });
  const end = (turnId: string) => commit("turn.end", { turnId, status: "finished" });
  /** A message of `from`'s in `taskId`, and the turn it started, running, or joined. */
  const send = (taskId: string, from?: From) => {
    const joins = record.view((state) => state.runningTurn(taskId))?.id;
    const messageId = commit("message.send", { taskId, text: "Hello" }, from).receipt.made[0]!;
    const own = record.view((state) => state.turnOfMessage(messageId))?.id;
    if (joins === undefined) begin(own!);
    return { taskId, messageId, turnId: own ?? joins! };
  };
  /** `from`'s words in the running turn: an answer to its question, which with a team can join any. */
  const joins = ({ turnId }: { turnId: string }, from: From) => {
    const requestId = randomUUID();
    const card = { kind: "question", prompt: "Which day?", options: [], status: "open" };
    commit("turn.request", { turnId, requestId, ...card });
    commit("request.answer", { turnId, requestId, answer: { text: "Friday" } }, from);
  };
  const chat = (botId: string, from?: From) =>
    String(commit("task.create", { botId }, from).events[0]?.taskId);
  /** A new chat of `botId`'s with a turn running, started by one message of `from`'s. */
  const working = (botId: string, from?: From) => send(chat(botId, from), from);
  /** What Ada asks of `botId` in the running turn `by`: the task it starts, its turn running. */
  const ask = (
    by: { taskId: string; turnId: string },
    botId: string,
    tool = "message_bot",
    more: Frame = {},
  ) => {
    const startedBy = { botId: ada, taskId: by.taskId, turnId: by.turnId, tool };
    const started = commit("task.start", { botId, text: "Help", startedBy, ...more });
    const brief = started.events.find((event) => event.kind === "message.sent")!;
    const taskId = String(brief.taskId);
    const turnId = record.snapshot(taskId).turns[0]!.id;
    begin(turnId);
    return { taskId, turnId, brief: String(brief.payload.messageId) };
  };
  /** The turn says `Here.` and ends; the messages and files that came back to `asker`'s chat. */
  const answer = (turnId: string, asker: { taskId: string }) => {
    commit("turn.message", { turnId, messageId: randomUUID(), text: "Here.", whole: true });
    return end(turnId).events.filter(
      (event) =>
        event.taskId === asker.taskId && ["message.sent", "file.sent"].includes(event.kind),
    );
  };
  const said = (messageId: string): Speaker => record.view((state) => state.speakerOf(messageId));
  /** Who made a chat, as its row keeps it. */
  const madeBy = (taskId: unknown) =>
    db.prepare("SELECT person_id FROM tasks WHERE id = ?").get(String(taskId))?.person_id;
  const ownerPerson = () => record.view((state) => state.ownerPerson());
  /** Whether the turn's words may use an account the original owner connected. */
  const mayUse = (turnId: string) =>
    record.view((state) => wordsMayUse(state, turnId, state.ownerPerson()));
  /** A call of `tool` in the turn, or with none running, as its bot's session makes it. */
  const call = async (
    by: { taskId: string; turnId?: string },
    tool: Tool,
    input: Frame,
    elsewhere = false,
  ) => {
    const signal = new AbortController().signal;
    const context = { botId: ada, ...by, record, botsRoot, profile, elsewhere, signal };
    try {
      const result = await tool.run(input as never, context as unknown as ToolContext);
      return { text: typeof result === "string" ? result : result.text, refused: false };
    } catch (error) {
      if (error instanceof ToolRefusal) return { text: error.message, refused: true };
      throw error;
    }
  };
  /** The team begins now, with one Member. */
  const teamBegins = () => addPerson(db, "sam", "member", ++at);
  /** Whether the turn's words may use the owner's accounts, and whether its chat may their profile. */
  const uses = ({ taskId, turnId }: { taskId: string; turnId: string }) => ({
    accounts: mayUse(turnId),
    profile: record.view((state) => chatMayUseProfile(state, taskId)),
  });
  /** The turn stopped on a usage limit, and the turn that runs it again, running. */
  const again = ({ taskId, turnId }: { taskId: string; turnId: string }) => {
    commit("turn.end", {
      turnId,
      status: "failed",
      failureKind: "usage-limit",
      failureMessage: "The usage limit was reached.",
      resetsAt: 50_000,
    });
    commit("turn.retry.schedule", { turnId });
    const { events } = commit("turn.retry", { turnId });
    const retry = String(events.find((event) => event.kind === "turn.queued")!.payload.turnId);
    begin(retry);
    return { taskId, turnId: retry };
  };
  const memory = () => readFileSync(join(botsRoot, ada, "MEMORY.md"), "utf8");
  const aboutOwner = () => readFileSync(join(profile, "USER.md"), "utf8");
  return {
    record,
    db,
    path,
    botsRoot,
    profile,
    ada,
    bo,
    commit,
    begin,
    end,
    send,
    joins,
    chat,
    working,
    ask,
    answer,
    said,
    madeBy,
    ownerPerson,
    mayUse,
    teamBegins,
    uses,
    again,
    call,
    memory,
    aboutOwner,
  };
}

let ids = 0;

async function until(peer: Peer, match: (frame: Frame) => boolean): Promise<Frame> {
  for (;;) {
    const frame = await peer.next();
    if (match(frame)) return frame;
  }
}

async function request(peer: Peer, t: "command" | "call" | "read", kind: string, payload: Frame) {
  const id = `ask-${++ids}`;
  peer.send({ t, id, kind, payload });
  return until(peer, (frame) => (frame.t === "result" || frame.t === "answer") && frame.id === id);
}

/** What a device paired with a code may ever do. */
const DEVICES: Scope[] = ["read", "operate", "manage"];

/** A device the record holds as `person`'s or nobody's, and its token: a stand-in, served after. */
function deviceOf(
  e: ReturnType<typeof engine>,
  person: string | null,
  scopes: Scope[],
  ownerDevice = false,
) {
  const token = randomBytes(32).toString("base64url");
  const id = randomUUID();
  const rows = e.record.deviceRows();
  rows.setSharing(true);
  rows.insert({
    id,
    name: "Phone",
    scopes,
    tokenHash: createHash("sha256").update(token).digest("hex"),
    host: null,
    createdAt: Date.now(),
    lastSeenAt: Date.now(),
    claimed: true,
    pushAddress: null,
    pushChoices: null,
    pushKey: null,
  });
  e.db
    .prepare("UPDATE devices SET person_id = ?, owner_device = ? WHERE id = ?")
    .run(person, ownerDevice ? 1 : 0, id);
  return token;
}

async function welcomed(port: number, hello: Frame) {
  const peer = await connect(port);
  peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, ...hello });
  const welcome = await until(peer, (frame) => frame.t === "welcome");
  return { peer, id: (welcome.device as { id: string } | undefined)?.id };
}

describe("#3617: the people of a shared engine", () => {
  it("#3617: an engine has a team from the first person added, and keeps it once they are gone", () => {
    const path = recordPath();
    testRecord(path).close();
    const before = new DatabaseSync(path);
    before.exec(`${BEFORE_PEOPLE} UPDATE meta SET value = '96' WHERE key = 'schema_version';`);
    before.close();
    const record = testRecord(path);
    onTestFinished(() => record.close());
    const db = new DatabaseSync(path);
    onTestFinished(() => db.close());
    const team = () => record.view((state) => state.team());
    expect(team()).toBe(false);
    addPerson(db);
    expect(team()).toBe(true);
    db.exec("UPDATE people SET removed_at = 5");
    expect(team()).toBe(true);
  });

  it("#3617: a message and a chat from a person's device are theirs, also from a device marked as the owner's", async () => {
    const e = engine();
    addPerson(e.db);
    addPerson(e.db, "kit", "manager");
    const members = deviceOf(e, "sam", ["read", "operate"]);
    const marked = deviceOf(e, "kit", ["read", "operate", "manage"], true);
    const server = await serve(e.record);
    const sent = async (peer: Peer) => {
      const made = await request(peer, "command", "task.create", { botId: e.ada });
      const taskId = (made.made as string[])[0]!;
      const result = await request(peer, "command", "message.send", { taskId, text: "Hello" });
      expect(result).toMatchObject({ ok: true });
      return { chat: e.madeBy(taskId), message: e.said((result.made as string[])[0]!) };
    };
    const sam = await welcomed(server.port, { credential: members });
    expect(await sent(sam.peer)).toEqual({
      chat: "sam",
      message: { person: "sam", allowed: "operate" },
    });
    const kit = await welcomed(server.port, { credential: marked });
    expect(await sent(kit.peer)).toEqual({
      chat: "kit",
      message: { person: "kit", allowed: "manage" },
    });
    // The owner's own chat names nobody, and reads as theirs.
    expect(await sent(await owner(server.port))).toEqual({
      chat: null,
      message: { person: e.ownerPerson(), allowed: "owner" },
    });
  });

  it("#3617: a call is its person's on each of their devices, and devices that are nobody's are each on their own", async () => {
    const e = engine();
    addPerson(e.db);
    addPerson(e.db, "kit", "manager");
    const tokens = ["sam", "sam", "kit", null, null].map((who) => deviceOf(e, who, DEVICES));
    const server = await serve(e.record);
    const taskId = e.chat(e.ada);
    const peers: Peer[] = [];
    for (const credential of tokens) peers.push((await welcomed(server.port, { credential })).peer);
    const [phone, laptop, kits, nobodys, others] = peers as [Peer, Peer, Peer, Peer, Peer];
    const called = async (peer: Peer) => {
      const made = await request(peer, "command", "call.start", { taskId, speech: "local" });
      return (made.made as string[])[0]!;
    };
    const end = async (peer: Peer, callId: string) =>
      (await request(peer, "command", "call.end", { callId })).ok;
    const sams = await called(phone);
    for (const peer of [kits, nobodys, await owner(server.port)])
      expect(await end(peer, sams)).toBe(false);
    expect(await end(laptop, sams)).toBe(true);
    const unknown = await called(nobodys);
    expect(await end(others, unknown)).toBe(false);
    expect(await end(nobodys, unknown)).toBe(true);
  });
});

describe("#3617: what each role may ask for", () => {
  const ALLOW = "Only a Manager or the owner can allow this.";
  const ANSWER = "Only a Manager or the owner can answer this.";
  const DELETE = "Only a Manager or the owner can delete a chat.";
  const OWNER_ALLOWS = "Only the owner can allow this.";
  const YES = { optionId: "allow_once" };
  const NO = { optionId: "decline" };

  /** Ada's chat with a turn running, or one she started with Bo there, and the requests it puts up. */
  function asking(e: ReturnType<typeof engine>, from = OWNERS, throughBo = false) {
    const own = e.working(e.ada, from);
    const { taskId, turnId } = throughBo ? e.ask(own, e.bo) : own;
    const ask = (kind: "question" | "approval", more: Frame = {}) => {
      const requestId = randomUUID();
      const options = [
        { id: "allow_once", label: "Allow" },
        { id: "decline", label: "Don't allow" },
      ];
      const card =
        kind === "question"
          ? { prompt: "Which day?", options: [] }
          : { prompt: "Run it?", options };
      e.commit("turn.request", { turnId, requestId, kind, status: "open", ...card, ...more });
      return requestId;
    };
    const answer = (peer: Peer, requestId: string, given: Frame) =>
      request(peer, "command", "request.answer", { turnId, requestId, answer: given });
    const skip = (peer: Peer, requestId: string) =>
      request(peer, "command", "request.skip", { turnId, requestId });
    const status = (requestId: string) =>
      e.record.view((state) => state.request(turnId, requestId)?.status);
    return { taskId, ask, answer, skip, status };
  }

  it("#3617: a person's role is read at each request, so a change of it or their removal counts from the next request on an open connection", async () => {
    const e = engine();
    addPerson(e.db, "kit", "manager");
    const credential = deviceOf(e, "kit", DEVICES);
    const server = await serve(e.record);
    const kit = await welcomed(server.port, { credential });
    let minutes = 60;
    const change = () =>
      request(kit.peer, "command", "settings.set", { turnLimitMinutes: ++minutes });
    expect(await change()).toMatchObject({ ok: true });
    e.db.exec("UPDATE people SET role = 'member'");
    expect(await change()).toMatchObject({ ok: false, reason: "not allowed" });
    // What they write from now on is kept with what they may do now.
    const sent = await request(kit.peer, "command", "message.send", {
      taskId: e.chat(e.ada),
      text: "Hello",
    });
    expect(e.said((sent.made as string[])[0]!)).toEqual({ person: "kit", allowed: "operate" });
    e.db.exec("UPDATE people SET role = 'manager'");
    expect(await change()).toMatchObject({ ok: true });
    e.db.exec("UPDATE people SET removed_at = 5");
    kit.peer.send({ t: "read", id: "late", kind: "bot.files", payload: { botId: e.ada } });
    expect(await until(kit.peer, (frame) => frame.t !== "pong")).toEqual({
      t: "refused",
      reason: "revoked",
    });
    const again = await connect(server.port);
    again.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential });
    expect(await again.next()).toEqual({ t: "refused", reason: "credential" });
  });

  it("#3617: in a turn their own words started a Member may decline a bot's change and answer its question, and only a Manager or the owner may allow it", async () => {
    const e = engine();
    const sams = deviceOf(e, "sam", DEVICES);
    const kits = deviceOf(e, "kit", DEVICES);
    const { ask, answer, status } = asking(e, MEMBERS);
    const server = await serve(e.record, { macComputer: true });
    const early = await welcomed(server.port, { credential: sams });
    // With no team, any paired device may.
    expect(await answer(early.peer, ask("approval"), YES)).toMatchObject({ ok: true });

    addPerson(e.db);
    addPerson(e.db, "kit", "manager");
    const sam = await connect(server.port);
    sam.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: sams });
    expect(await sam.next()).toMatchObject({ t: "welcome", scopes: ["read", "operate"] });
    // Also on the connection that was open before.
    for (const peer of [sam, early.peer])
      for (const given of [YES, { ...YES, always: true }]) {
        const requestId = ask("approval");
        expect(await answer(peer, requestId, given)).toMatchObject({ ok: false, reason: ALLOW });
        expect(status(requestId)).toBe("open");
        expect(await answer(peer, requestId, NO)).toMatchObject({ ok: true });
      }
    expect(await answer(sam, ask("question"), { text: "Friday" })).toMatchObject({ ok: true });
    const kit = await connect(server.port);
    kit.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: kits });
    expect(await kit.next()).toMatchObject({ t: "welcome", scopes: DEVICES });
    expect(await answer(kit, ask("approval"), YES)).toMatchObject({ ok: true });
    // Whether this computer may be used is the owner's, and so is a request only they may allow.
    for (const more of [
      { action: { kind: "access", computer: "consent" } },
      { action: { kind: "access", computer: "consent", macLevel: "view" } },
      { ownerOnly: true },
      { byOwner: true },
    ]) {
      const requestId = ask("approval", more);
      expect(await answer(kit, requestId, YES)).toMatchObject({ ok: false, reason: OWNER_ALLOWS });
      expect(await answer(sam, requestId, YES)).toMatchObject({ ok: false, reason: ALLOW });
      expect(await answer(sam, requestId, NO)).toMatchObject({ ok: true });
    }
    // Also once a Manager answered there.
    expect(await answer(kit, ask("question"), { text: "Friday" })).toMatchObject({ ok: true });
    expect(await answer(sam, ask("question"), { text: "Friday" })).toMatchObject({ ok: true });
  });

  it("#3617: a Member answers, skips and declines nothing in a turn someone else's words started, another Member's too", async () => {
    const e = engine();
    addPerson(e.db);
    addPerson(e.db, "lee");
    addPerson(e.db, "kit", "manager");
    const tokens = ["sam", "kit"].map((person) => deviceOf(e, person, DEVICES));
    const server = await serve(e.record, { macComputer: true });
    const [sam, kit] = await Promise.all(
      tokens.map(async (credential) => (await welcomed(server.port, { credential })).peer),
    );
    const refused = { ok: false, reason: ANSWER };
    // Not in one they started as a Manager either, which makes changes as its bot is set.
    const before: From = { ...MEMBERS, allowed: "manage" };
    const lees: From = { ...MEMBERS, person: "lee" };
    for (const from of [OWNERS, MANAGERS, PHONES, lees, before]) {
      const { ask, answer, skip, status } = asking(e, from);
      const [question, change] = [ask("question"), ask("approval")];
      expect(await answer(sam!, question, { text: "Friday" })).toMatchObject(refused);
      expect(await answer(sam!, change, NO)).toMatchObject(refused);
      expect(await answer(sam!, change, YES)).toMatchObject({ ok: false, reason: ALLOW });
      for (const requestId of [question, change]) {
        expect(await skip(sam!, requestId)).toMatchObject(refused);
        expect(status(requestId)).toBe("open");
      }
      expect(await skip(kit!, question)).toMatchObject({ ok: true });
      expect(await answer(kit!, change, NO)).toMatchObject({ ok: true });
    }
    // One a bot started from their words is theirs.
    const theirs = asking(e, MEMBERS, true);
    expect(await theirs.answer(sam!, theirs.ask("question"), { text: "Friday" })).toMatchObject({
      ok: true,
    });
    expect(await theirs.skip(sam!, theirs.ask("question"))).toMatchObject({ ok: true });
  });

  it("#3617: every id an agent gives its decline is a Member's to choose in their own turn", async () => {
    const e = engine();
    addPerson(e.db);
    const credential = deviceOf(e, "sam", DEVICES);
    const { ask, answer, status } = asking(e, MEMBERS);
    const server = await serve(e.record);
    const sam = await welcomed(server.port, { credential });
    for (const optionId of ["decline", "cancel", "denied", "abort"]) {
      const options = [
        { id: "approved", label: "Allow" },
        { id: optionId, label: "Deny" },
      ];
      const requestId = ask("approval", { options });
      expect(await answer(sam.peer, requestId, { optionId: "approved" })).toMatchObject({
        reason: ALLOW,
      });
      expect(await answer(sam.peer, requestId, { optionId }), optionId).toMatchObject({ ok: true });
      expect(status(requestId)).not.toBe("open");
    }
  });

  it("#3617: whose yes an approval takes, by role", () => {
    const every = [
      undefined,
      "original",
      "owner",
      "manager",
      "unassigned",
      "member",
      "removed",
    ] as const;
    const mail = { to: [], cc: [], bcc: [], subject: "", body: "", from: "", digest: "" };
    const who = (asked: Frame) => every.filter((role) => mayAllow(role, asked as never));
    const all = [undefined, "original", "owner", "manager", "unassigned"];
    expect(who({})).toEqual(all);
    expect(who({ action: { kind: "command", command: "ls" } })).toEqual(all);
    // Another Owner's yes is refused for these, so they aren't told of them either.
    expect(who({ action: { kind: "access", mail } })).toEqual([undefined, "original"]);
    expect(who({ ownerOnly: true })).toEqual([undefined, "original"]);
    expect(who({ byOwner: true })).toEqual([undefined, "original"]);
    const noManager = [undefined, "original", "owner", "unassigned"];
    expect(who({ action: { kind: "access", computer: "consent" } })).toEqual(noManager);
    expect(who({ action: { kind: "access", installClawtrate: true } })).toEqual(noManager);
    // So is a bot's level there: to look, and to look and control.
    const look = { kind: "access", computer: "consent", macLevel: "view" };
    expect(who({ action: look })).toEqual(noManager);
    expect(who({ action: { kind: "access", macControl: "asked" } })).toEqual(noManager);
  });

  it("#3617: a Member can't delete a chat, and a Manager can", async () => {
    const e = engine();
    const sams = deviceOf(e, "sam", DEVICES);
    const kits = deviceOf(e, "kit", DEVICES);
    const server = await serve(e.record);
    const sam = await welcomed(server.port, { credential: sams });
    const kit = await welcomed(server.port, { credential: kits });
    const remove = (peer: Peer, taskId: string) =>
      request(peer, "command", "task.delete", { taskId });
    expect(await remove(sam.peer, e.chat(e.ada))).toMatchObject({ ok: true });
    addPerson(e.db);
    addPerson(e.db, "kit", "manager");
    // Their own too.
    for (const taskId of [e.chat(e.ada, MEMBERS), e.chat(e.ada, OWNERS)]) {
      expect(await remove(sam.peer, taskId)).toMatchObject({ ok: false, reason: DELETE });
      expect(e.record.view((state) => state.task(taskId))).toBeDefined();
      expect(await remove(kit.peer, taskId)).toMatchObject({ ok: true });
    }
  });

  it("#3617: with a team, devices and codes are the owner's, and so are this computer, its programs and subscriptions, but for a device nobody was given; imports are the original owner's alone", async () => {
    const people = [
      ["call", "device.code.create"],
      ["call", "device.revoke"],
      ["call", "device.rename"],
      ["call", "device.join.answer"],
      ["call", "machine.code.create"],
      ["call", "machine.remove"],
      ["call", "machine.move.allow"],
    ] as const;
    const imports = [
      ["command", "import.start"],
      ["command", "import.stop"],
      ["command", "import.settle"],
      ["command", "import.undo.task"],
      ["read", "import.homes"],
      ["read", "import.preview"],
      ["read", "import.result"],
      ["read", "import.started"],
    ] as const;
    const computer = [
      ["command", "subscription.add"],
      ["command", "subscription.rename"],
      ["command", "subscription.remove"],
      ["command", "subscription.default.set"],
      ["read", "subscription.removal"],
      ["call", "agent.install"],
      ["call", "agent.sign-in.away"],
      ["call", "agent.sign-in.code"],
      ["call", "agent.sign-in.away.stop"],
      ["call", "engine.update.check"],
      ["call", "engine.update"],
      ["command", "bot.relocate"],
      ["call", "computer.set"],
      ["call", "computer.level"],
      ["call", "computer.level.undo"],
      ["call", "computer.settings"],
      ["call", "computer.view"],
      ["call", "computer.control"],
      ["call", "computer.input"],
    ] as const;
    // A bot, its routines and the lists stay a Manager's.
    const open = [
      ["read", "devices.list"],
      ["read", "machines.list"],
      ["command", "settings.set"],
      ["command", "bot.update"],
      ["command", "checkin.create"],
      // Whether the asking device itself is marked as the owner's.
      ["call", "device.owner.get"],
    ] as const;
    const e = engine();
    const tokens = {
      manager: deviceOf(e, "kit", DEVICES),
      second: deviceOf(e, "noor", DEVICES),
      nobody: deviceOf(e, null, DEVICES),
      marked: deviceOf(e, null, DEVICES, true),
    };
    const server = await serve(e.record, { macComputer: true });
    const refused = async (peer: Peer) => {
      const kinds: string[] = [];
      for (const [t, kind] of [...people, ...imports, ...computer, ...open]) {
        const { reason } = await request(peer, t, kind, {});
        // In words of their own, but for the kinds released apps know by these two.
        const bare = /^(device\.re|engine\.update)/.test(kind);
        if (reason === (bare ? "not allowed" : "Only the owner can do this.")) kinds.push(kind);
        else expect(reason, kind).not.toBe("not allowed");
      }
      return kinds;
    };
    const peers = {
      manager: (await welcomed(server.port, { credential: tokens.manager })).peer,
      second: (await welcomed(server.port, { credential: tokens.second })).peer,
      nobody: (await welcomed(server.port, { credential: tokens.nobody })).peer,
      marked: (await welcomed(server.port, { credential: tokens.marked })).peer,
    };
    for (const peer of Object.values(peers)) expect(await refused(peer)).toEqual([]);
    addPerson(e.db, "kit", "manager");
    addPerson(e.db, "noor", "owner");
    const kinds = (listed: readonly (readonly [string, string])[]) =>
      listed.map(([, kind]) => kind);
    expect(await refused(peers.manager)).toEqual(kinds([...people, ...imports, ...computer]));
    // Another Owner may add a subscription, but not bring bots over.
    expect(await refused(peers.second)).toEqual(kinds(imports));
    expect(await refused(peers.nobody)).toEqual(kinds([...people, ...imports]));
    expect(await refused(peers.marked)).toEqual([]);
    expect(await refused(await owner(server.port))).toEqual([]);
    // Only an app that may use this Mac is told it can.
    const told = async (credential: string) => {
      const peer = await connect(server.port);
      peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential });
      return (await peer.next()).macComputer;
    };
    expect(await told(tokens.manager)).toBeUndefined();
    expect(await told(tokens.nobody)).toBe(true);
    expect(await told(tokens.marked)).toBe(true);
  });

  it("#3617: only an app that may watch this Mac is told which chat's bot has it, and a Manager's isn't", async () => {
    const e = engine();
    const taskId = e.chat(e.ada);
    const macSession = { task: () => taskId, subscribe: () => () => {} };
    const tools = { listening: () => {}, macSession };
    const manager = deviceOf(e, "kit", DEVICES);
    const second = deviceOf(e, "noor", DEVICES);
    const server = await serve(e.record, { macComputer: true, tools: tools as never });
    const told = async (credential: string) => {
      const { peer } = await welcomed(server.port, { credential });
      peer.send({ t: "follow", stream: "shell" });
      const shell = await until(peer, (frame) => frame.t === "shell");
      return "usesMac" in (shell.tasks as Frame[]).find((task) => task.id === taskId)!;
    };
    expect(await told(manager)).toBe(true);
    addPerson(e.db, "kit", "manager");
    addPerson(e.db, "noor", "owner");
    expect(await told(manager)).toBe(false);
    expect(await told(second)).toBe(true);
  });

  it("#3617: a Member's app isn't told of the other computers bots work on, and a Manager's is", async () => {
    const e = engine();
    addPerson(e.db);
    addPerson(e.db, "kit", "manager");
    deviceOf(e, null, ["work"]);
    e.db.prepare("UPDATE bots SET works_on = (SELECT id FROM devices) WHERE id = ?").run(e.ada);
    const told: Record<string, boolean[]> = {};
    const tokens = ["sam", "kit"].map((id) => [id, deviceOf(e, id, DEVICES)] as const);
    const server = await serve(e.record);
    for (const [id, credential] of tokens) {
      const { peer } = await welcomed(server.port, { credential });
      peer.send({ t: "follow", stream: "shell" });
      const shell = await until(peer, (frame) => frame.t === "shell");
      const ada = (shell.bots as Frame[]).find((bot) => bot.id === e.ada)!;
      told[id] = ["machines" in shell, "worksOn" in ada];
    }
    expect(told).toEqual({ sam: [false, false], kit: [true, true] });
  });

  it("#3617: a Member hands a message only to a bot that can be held to ask first, whatever the bot of the chat they send it from", async () => {
    const e = engine();
    addPerson(e.db);
    const credential = deviceOf(e, "sam", DEVICES);
    e.db.prepare("UPDATE bots SET agent = 'claude' WHERE id = ?").run(e.bo);
    const can = new Set(["codex"]);
    const server = await serve(e.record, { canAskEveryTime: (agent) => can.has(agent) });
    const { peer } = await welcomed(server.port, { credential });
    const from = e.chat(e.ada, MEMBERS);
    const handTo = () =>
      request(peer, "command", "task.handTo", { taskId: from, botId: e.bo, text: "Help" });
    expect(await handTo()).toMatchObject({
      ok: false,
      reason:
        "This bot can't ask before it makes changes, so only Managers and the owner can use it.",
    });
    expect(e.record.snapshot(from).messages).toEqual([]);
    can.clear();
    can.add("claude");
    expect(await handTo()).toMatchObject({ ok: true });
    // Its words are a Member's in both chats.
    const [kept] = e.record.snapshot(from).messages;
    const handed = e.db.prepare("SELECT id FROM tasks WHERE bot_id = ?").get(e.bo)!;
    const [sent] = e.record.snapshot(String(handed.id)).messages;
    for (const { id } of [kept!, sent!])
      expect(e.said(id)).toEqual({ person: "sam", allowed: "operate" });
  });

  it("#3617: a bot's move goes by the role its person has once the other computer has answered", async () => {
    const e = engine();
    addPerson(e.db, "noor", "owner");
    const credential = deviceOf(e, "noor", DEVICES);
    const looking = Promise.withResolvers<void>();
    const looked = Promise.withResolvers<void>();
    const machines = {
      look: () => (looking.resolve(), looked.promise),
      linked: () => false,
      bringing: () => false,
      signIns: () => undefined,
      subscribe: () => () => {},
    };
    const server = await serve(e.record, { machines: machines as never });
    const { peer } = await welcomed(server.port, { credential });
    const move = { botId: e.ada, worksOn: "loft", subscription: "codex" };
    const moved = request(peer, "command", "bot.relocate", move);
    await looking.promise;
    e.db.prepare("UPDATE people SET role = 'member' WHERE id = 'noor'").run();
    looked.resolve();
    expect(await moved).toMatchObject({ ok: false, reason: "not allowed" });
  });

  it("#3617: the use of this Mac in someone else's turn is the owner's to allow, not a device's nobody was given", async () => {
    const e = engine();
    const credentials = [deviceOf(e, null, DEVICES), deviceOf(e, null, DEVICES, true)];
    const mine = asking(e);
    addPerson(e.db);
    const theirs = asking(e, MEMBERS);
    const server = await serve(e.record, { macComputer: true });
    const [nobody, marked] = await Promise.all(
      credentials.map(async (credential) => (await welcomed(server.port, { credential })).peer),
    );
    const consent = { action: { kind: "access", computer: "consent" } };
    expect(await mine.answer(nobody!, mine.ask("approval", consent), YES)).toMatchObject({
      ok: true,
    });
    const requestId = theirs.ask("approval", consent);
    expect(await theirs.answer(nobody!, requestId, YES)).toMatchObject({
      ok: false,
      reason: OWNER_ALLOWS,
    });
    expect(await theirs.answer(marked!, requestId, YES)).toMatchObject({ ok: true });
  });

  it("#3617: control of this Mac for a bot that may only look is the owner's to allow, and anyone's who may answer to decline", async () => {
    const e = engine();
    addPerson(e.db, "kit", "manager");
    addPerson(e.db, "noor", "owner");
    const tokens = ["kit", "noor"].map((person) => deviceOf(e, person, DEVICES));
    const server = await serve(e.record, { macComputer: true });
    const [kit, noor] = await Promise.all(
      tokens.map(async (credential) => (await welcomed(server.port, { credential })).peer),
    );
    e.commit("computer.level", { botId: e.ada, level: "view" });
    const control = {
      action: { kind: "access", macControl: "asked" },
      options: [
        { id: "give_control", label: "Allow" },
        { id: "decline", label: "Don't allow" },
      ],
    };
    const give = { optionId: "give_control" };
    const { ask, answer, status } = asking(e);
    const requestId = ask("approval", control);
    expect(await answer(kit!, requestId, give)).toMatchObject({ ok: false, reason: OWNER_ALLOWS });
    expect(status(requestId)).toBe("open");
    expect(await answer(noor!, requestId, give)).toMatchObject({ ok: true });
    const other = asking(e);
    expect(await other.answer(kit!, other.ask("approval", control), NO)).toMatchObject({
      ok: true,
    });
  });

  it("#3617: a card for one turn that also installs takes a no, and its yes gives the bot nothing more", () => {
    const e = engine();
    const { turnId } = e.working(e.ada, MEMBERS);
    const access = { kind: "access", computer: "consent", macAccess: "checking" };
    const put = (options: Frame[]) => {
      const requestId = randomUUID();
      const card = { kind: "approval", prompt: "Use this Mac?", status: "open", options };
      const action = { ...access, installClawtrate: true };
      e.commit("turn.request", { turnId, requestId, ...card, action });
      return requestId;
    };
    const answer = (requestId: string, optionId: string, more: Frame = {}) =>
      e.record.commit({
        id: randomUUID(),
        kind: "request.answer",
        payload: { turnId, requestId, answer: { optionId }, ...more },
        at: 5000,
        from: OWNERS,
      }).receipt.status;
    const yes = { id: "allow_once", label: "Allow" };
    const once = [yes, { id: "decline", label: "Don't allow" }];
    expect(answer(put(once), "decline")).toBe("accepted");
    const installs = { installClawtrate: true };
    const requestId = put(once);
    expect(answer(requestId, "always_allow", installs)).toBe("refused");
    expect(answer(requestId, "allow_once", installs)).toBe("accepted");
    const confirmed = (id: string) =>
      e
        .commit("computer.confirm", { turnId, requestId: id, verified: true })
        .events.map((event) => event.kind);
    expect(confirmed(requestId)).toEqual(["request.changed"]);
    // The card of the owner's own turn gives what it says.
    const lasting = put([yes, { id: "always_allow", label: "Always allow" }]);
    expect(answer(lasting, "allow_once", installs)).toBe("accepted");
    expect(confirmed(lasting)).toEqual(["computer.changed", "request.changed"]);
  });

  it("#3617: a Member can't run a routine now, and a Manager can", async () => {
    const e = engine();
    const sams = deviceOf(e, "sam", DEVICES);
    const kits = deviceOf(e, "kit", DEVICES);
    const schedule = { kind: "once", at: 86_400_000 };
    const routine = { botId: e.ada, name: "Morning", text: "Plan", target: "new-task", schedule };
    const checkInId = e.commit("checkin.create", routine, OWNERS).receipt.made[0]!;
    const server = await serve(e.record);
    const sam = await welcomed(server.port, { credential: sams });
    const kit = await welcomed(server.port, { credential: kits });
    const run = (peer: Peer) => request(peer, "command", "checkin.run", { checkInId });
    // With no team, any device may.
    expect(await run(sam.peer)).toMatchObject({ ok: true });
    addPerson(e.db);
    addPerson(e.db, "kit", "manager");
    expect(await run(sam.peer)).toMatchObject({
      ok: false,
      reason: "Only a Manager or the owner can run a routine.",
    });
    expect(await run(kit.peer)).toMatchObject({ ok: true });
  });

  it("#3617: with a team, Usage over time and a bot's use this week are a Manager's and the owner's to see, not a Member's", async () => {
    const e = engine();
    const tokens = ["sam", "kit", "noor"].map((person) => deviceOf(e, person, DEVICES));
    const server = await serve(e.record);
    const me = await owner(server.port);
    const enter = async (credential: string) => (await welcomed(server.port, { credential })).peer;
    const [sam, kit, noor] = await Promise.all(tokens.map(enter));
    const see = (peer: Peer) =>
      request(peer, "read", "usage.buckets", { range: "24h", zone: "UTC" });
    const week = (peer: Peer) => request(peer, "read", "bot.week", { botId: e.ada });
    // With no team, any device may.
    for (const read of [see, week]) expect(await read(sam!)).toMatchObject({ ok: true });
    addPerson(e.db);
    addPerson(e.db, "kit", "manager");
    addPerson(e.db, "noor", "owner");
    for (const read of [see, week]) {
      expect(await read(sam!)).toMatchObject({
        ok: false,
        reason: "Only a Manager or the owner can see this.",
      });
      for (const peer of [kit!, noor!, me]) expect(await read(peer)).toMatchObject({ ok: true });
    }
  });

  it("#3617: with a team, a Member who asks for the totals with what was used gets the counts alone", async () => {
    const e = engine();
    addPerson(e.db);
    addPerson(e.db, "kit", "manager");
    const devices = ["sam", "kit"].map((person) => deviceOf(e, person, DEVICES));
    const server = await serve(e.record);
    const me = await owner(server.port);
    const enter = async (credential: string) => (await welcomed(server.port, { credential })).peer;
    const [sam, kit] = await Promise.all(devices.map(enter));
    const { turnId } = e.working(e.ada, OWNERS);
    const tokens = { read: 424_242, reread: 0, written: 7 };
    const count = { tokens, cost: { amount: 31, unit: "USD" } };
    const usage = [{ conversation: null, of: "run", count }];
    e.commit("turn.end", { turnId, status: "finished", usage });
    const rows = async (peer: Peer) => {
      const { value } = await request(peer, "read", "work.counts", { since: 0, use: true });
      return (value as { rows: Frame[] }).rows;
    };
    expect(await rows(sam!)).toEqual([
      { botId: e.ada, checkInId: null, source: "person", runs: 1 },
    ]);
    for (const peer of [kit!, me]) expect(await rows(peer)).toMatchObject([{ used: { tokens } }]);
  });

  it("#3617: with a team, only its owner's devices are told where a subscription's folder is", async () => {
    const e = engine();
    const credentials = [
      deviceOf(e, "sam", DEVICES),
      deviceOf(e, "kit", DEVICES),
      deviceOf(e, null, DEVICES),
      deviceOf(e, null, DEVICES, true),
    ];
    e.db.exec(
      `INSERT INTO subscriptions (id, agent, name, home, created_at) VALUES ('work', 'codex', 'Work', '/stand-in/work', 1)`,
    );
    const server = await serve(e.record);
    const peers = [await owner(server.port)];
    for (const credential of credentials)
      peers.push((await welcomed(server.port, { credential })).peer);
    const told = async (peer: Peer) => {
      peer.send({ t: "follow", stream: "shell" });
      const shell = await until(peer, (frame) => frame.t === "shell");
      peer.send({ t: "unfollow", stream: "shell" });
      const { name, home } = (shell.subscriptions as Frame[]).find((each) => each.id === "work")!;
      return [name, home];
    };
    const all = async () => {
      const said = [];
      for (const peer of peers) said.push(await told(peer));
      return said;
    };
    const whole = ["Work", "/stand-in/work"];
    const named = ["Work", undefined];
    expect(await all()).toEqual([whole, whole, whole, whole, whole]);
    addPerson(e.db);
    addPerson(e.db, "kit", "manager");
    expect(await all()).toEqual([whole, named, named, named, whole]);
  });

  it("#3617: every request below the owner's own is named by the lowest role that may ask for it", () => {
    // A new command, read or call fails here until it is named: below when anyone in the team, a
    // Member or a Manager may ask for it, else in `devices/roles.ts` as refused to them.
    const managers = [
      "bot.create",
      "bot.duplicate",
      "bot.rename",
      "bot.rename.undo",
      "bot.runs-on.undo",
      "bot.run-setting.undo",
      "bot.make.undo",
      "bot.update",
      "bot.picture",
      "bot.remove",
      "bot.restore",
      "bot.purge",
      "checkin.create",
      "checkin.update",
      "checkin.enable",
      "checkin.disable",
      "checkin.remove",
      "checkin.restore",
      "checkin.line.undo",
      "checkin.created",
      "settings.set",
      "devices.list",
      "machines.list",
      "bot.file.write",
      "bot.memory.item",
      "bot.memory.restore",
      "bot.memory.revert",
      "bot.memory.add",
      "bot.reference.add",
      "bot.reference.remove",
      "bot.skill.add",
      "bot.skill.remove",
      "bot.skill.undo",
      "bot.setting.undo",
      "botTeam.create",
      "botTeam.update",
      "botTeam.remove",
      "botTeam.restore",
      "library.share",
      "library.edit",
      "library.rename",
      "library.switch",
      "library.delete",
      "library.restore",
      "library.undo",
    ];
    // A Manager's scopes reach these, and what answers them holds each to whose it is: the profile
    // to the original owner (`seesProfile`), Slack and Discord to an owner, or to whoever linked it.
    const heldThere = [
      "profile.memory.item",
      "profile.memory.add",
      ...Object.keys(CALL_SCOPES).filter((kind) => kind.startsWith("serviceLinks.")),
    ];
    const members = [
      "task.create",
      "message.send",
      "task.handTo",
      "turn.stop",
      "turn.retry.cancel",
      "queued.cancel",
      "queued.send-now",
      "queued.take-back",
      "message.delete",
      "message.unlink",
      "message.react",
      "request.answer",
      "request.skip",
      "task.rename",
      "task.pin",
      "task.mark",
      "task.archive",
      "task.restore",
      "task.model.set",
      "task.main.new",
      "call.start",
      "call.settle",
      "call.end",
      "call.heard",
      "call.feedback",
      "task.files.file",
      "bot.workspace",
      "bot.workspace.file",
      "bot.workspace.search",
      "task.name.again",
      "agent.ask",
      "agent.ask.stop",
      "agent.ask.subscriptions",
      "file.put.begin",
      "file.put.piece",
      "file.put.end",
      "file.keep",
      "file.drop",
      "botTeam.chat",
      "botTeam.stop",
      // It takes back the asking device's own mark alone.
      "device.owner.drop",
    ];
    const everyone = [
      "bot.files",
      "bot.file",
      "bot.memory",
      "bot.memory.change",
      "bot.references",
      "bot.reference",
      "bot.references.check",
      "task.context",
      "bot.picture",
      "tasks.archived",
      "messages.search",
      "task.history",
      "task.handed",
      "task.exchange",
      "task.item",
      "task.file",
      "checkins.list",
      "checkin.get",
      "checkin.removed",
      "checkin.runs",
      "checkins.runs",
      "work.counts",
      "bot.runs",
      "help.check",
      "task.files",
      "bot.commands",
      "skills.inventory",
      "bot.skill",
      "library.skills",
      "library.skill",
      "library.history",
      "library.files",
      "library.own",
      "botTeams.list",
      "botTeam.entries",
      "botTeam.asked",
      "bot.teams",
      // The original owner's alone, as above.
      "profile.memory",
      // It answers nothing: the plans' limits are in the shell.
      "limits.read",
      "device.here",
      // Refused to a device that is a person's (`markable`).
      "device.owner.ask",
      // Of the asking device's own mark alone.
      "device.owner.get",
      // Whether T3 Code is on the engine's computer, and who may turn it on.
      "t3code.look",
      "connection.understands",
      "task.unseen",
      "agents.look",
      "device.push.set",
      "device.push.clear",
      "tunnel.look",
    ];
    const named = (scopes: Readonly<Record<string, Scope>>) =>
      Object.entries(scopes).map(([kind, needs]) => ({ kind, needs }));
    const kinds = [
      ...named(COMMAND_SCOPES),
      ...named(READ_SCOPES),
      // The use of this Mac needs `manage` where the engine offers it.
      ...Object.keys(CALL_SCOPES).map((kind) => ({ kind, needs: callScope(kind, true) })),
    ];
    const open = (scope: Scope, role: "manager" | "member") =>
      kinds.flatMap(({ kind, needs }) =>
        needs === scope && roleRefusal(role, kind) === undefined ? [kind] : [],
      );
    expect(open("manage", "manager").sort()).toEqual([...managers, ...heldThere].sort());
    expect(open("operate", "member").sort()).toEqual(members.sort());
    expect(open("read", "member").sort()).toEqual(everyone.sort());
    // A role is held to a kind by its name alone, so none it names may stand in two tables: only a
    // bot's picture does, which goes by what each table needs of it.
    const every = [COMMAND_SCOPES, READ_SCOPES, CALL_SCOPES].flatMap((scopes) =>
      Object.keys(scopes),
    );
    expect(every.filter((kind, n) => every.indexOf(kind) !== n)).toEqual(["bot.picture"]);
  });

  it("#3617: a Member sees a bot's picture and can't change it, and a Manager can", async () => {
    const e = engine();
    addPerson(e.db);
    addPerson(e.db, "kit", "manager");
    const sams = deviceOf(e, "sam", DEVICES);
    const kits = deviceOf(e, "kit", DEVICES);
    const { record, botsRoot, profile } = e;
    const server = await serve(record, { readers: botReaders({ record, botsRoot, profile }) });
    const sam = await welcomed(server.port, { credential: sams });
    const kit = await welcomed(server.port, { credential: kits });
    const change = (peer: Peer) =>
      request(peer, "command", "bot.picture", {
        botId: e.ada,
        picture: { creature: "owl", colour: "teal" },
      });
    const see = async (peer: Peer) =>
      (await request(peer, "read", "bot.picture", { botId: e.ada })).reason;
    expect(await change(sam.peer)).toMatchObject({ ok: false, reason: "not allowed" });
    expect(await change(kit.peer)).toMatchObject({ ok: true });
    // The read is answered to both alike.
    expect(await see(sam.peer)).toBe(await see(kit.peer));
    expect(await see(sam.peer)).not.toBe("not allowed");
  });

  it("#3617: anyone may remove the device they are on, and only the owner another, also of their own; the person stays", async () => {
    const e = engine();
    addPerson(e.db);
    addPerson(e.db, "kit", "manager");
    const devices = () => e.record.deviceRows().all();
    const tokens = ["sam", "sam", "kit", null].map((person) => {
      const before = devices().map((row) => row.id);
      const credential = deviceOf(e, person, DEVICES);
      return { credential, id: devices().find((row) => !before.includes(row.id))!.id };
    });
    const server = await serve(e.record);
    const all: { id: string; peer: Peer }[] = [];
    for (const { credential, id } of tokens)
      all.push({ id, peer: (await welcomed(server.port, { credential })).peer });
    const revoke = (peer: Peer, deviceId: string) =>
      request(peer, "call", "device.revoke", { deviceId });
    for (const { id, peer } of all)
      for (const other of all)
        if (other.id !== id)
          expect(await revoke(peer, other.id)).toMatchObject({ ok: false, reason: "not allowed" });
    expect(devices()).toHaveLength(4);
    const [sam, ...rest] = all;
    for (const { id, peer } of rest) expect(await revoke(peer, id)).toMatchObject({ ok: true });
    expect(devices().map((row) => row.id)).toEqual([sam!.id]);
    expect(await revoke(sam!.peer, sam!.id)).toMatchObject({ ok: true });
    expect(await until(sam!.peer, (frame) => frame.t === "refused")).toMatchObject({
      reason: "revoked",
    });
    expect(devices()).toEqual([]);
    expect(e.record.view((state) => state.person("sam"))).toMatchObject({ removed: false });
  });

  it("#3617: a Manager may add a bot from a Clawtrate file, and a Member may not", async () => {
    const e = engine();
    addPerson(e.db);
    addPerson(e.db, "kit", "manager");
    const sams = deviceOf(e, "sam", DEVICES);
    const kits = deviceOf(e, "kit", DEVICES);
    const server = await serve(e.record);
    // What an app sends for such a file. The kinds that read another product's home stay the owner's.
    const file = { agent: "codex", soul: "Calm.", instructions: "Tidy up.", label: null };
    const add = async (credential: string, name: string) =>
      request((await welcomed(server.port, { credential })).peer, "command", "bot.create", {
        ...file,
        name,
        model: null,
        effort: null,
        picture: null,
      });
    expect(await add(sams, "Pip")).toMatchObject({ ok: false, reason: "not allowed" });
    expect(await add(kits, "Rae")).toMatchObject({ ok: true });
  });

  it("#3617: another person's device can't be marked as the owner's, and the refusal says whose it is", async () => {
    const e = engine();
    addPerson(e.db);
    e.db.exec("UPDATE people SET name = 'Sam'");
    const credential = deviceOf(e, "sam", DEVICES);
    const server = await serve(e.record);
    const me = await owner(server.port);
    const listed = async () =>
      ((await request(me, "read", "devices.list", {})).value as Frame[]).at(0)!;
    const deviceId = (await listed()).id;
    const mark = { deviceId, ownerDevice: true };
    expect(await request(me, "call", "device.owner.set", mark)).toMatchObject({
      ok: false,
      reason: "This device belongs to Sam.",
    });
    expect(await listed()).not.toHaveProperty("ownerDevice");
    const sam = await connect(server.port);
    sam.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential });
    expect(await sam.next()).toMatchObject({ t: "welcome", scopes: ["read", "operate"] });
  });

  it("#3617: with a team, any device is told of its own mark alone, and one that takes its own back is nobody's at once", async () => {
    const e = engine();
    addPerson(e.db);
    addPerson(e.db, "kit", "manager");
    const member = deviceOf(e, "sam", DEVICES);
    const manager = deviceOf(e, "kit", DEVICES);
    const own = deviceOf(e, null, DEVICES, true);
    const server = await serve(e.record);
    // The owner's app is open on the engine's computer: a person's device isn't told so.
    await owner(server.port);
    for (const credential of [member, manager]) {
      const { peer } = await welcomed(server.port, { credential });
      expect(await request(peer, "call", "device.owner.get", {})).toMatchObject({
        ok: true,
        value: { mine: false, terminal: "no", app: false },
      });
      expect(await request(peer, "call", "device.owner.ask", {})).toMatchObject({ ok: false });
      expect(await request(peer, "call", "device.owner.drop", {})).toMatchObject({ ok: true });
    }
    const { peer: marked } = await welcomed(server.port, { credential: own });
    expect(await request(marked, "call", "device.owner.get", {})).toMatchObject({
      ok: true,
      value: { mine: true },
    });
    const refused = { ok: false, reason: "Only the owner can do this." };
    expect(await request(marked, "call", "device.code.create", {})).not.toMatchObject(refused);
    expect(await request(marked, "call", "device.owner.drop", {})).toMatchObject({ ok: true });
    expect(await request(marked, "call", "device.code.create", {})).toMatchObject(refused);
  });
});

describe("#3617: the tasks a bot lists in a shared chat", () => {
  const listed = async (e: ReturnType<typeof engine>, by: { taskId: string; turnId?: string }) => {
    const { text } = await e.call(by, listTasks, {});
    const { tasks, ...rest } = JSON.parse(text) as { tasks: { id: string }[] } & Frame;
    return { ids: tasks.map((task) => task.id).sort(), ...rest };
  };
  const NOTE = "Only this task, those it started and those linked in it are listed here.";

  it("#3617: list_tasks names only its own task, those started from it and those linked in it when someone else's words are in the turn", async () => {
    const e = engine();
    const mine = e.working(e.ada, OWNERS);
    const plans = e.chat(e.ada, OWNERS);
    const linked = e.chat(e.ada, OWNERS);
    const taskId = e.chat(e.ada, MEMBERS);
    const see = { taskId, text: "See", links: [linked] };
    const messageId = e.commit("message.send", see, MEMBERS).receipt.made[0]!;
    const theirs = { taskId, turnId: e.record.view((state) => state.turnOfMessage(messageId))!.id };
    e.begin(theirs.turnId);
    const started = e.ask(theirs, e.ada, "start_task").taskId;
    const all = [mine.taskId, plans, linked, theirs.taskId, started].sort();
    // With no team, every turn gets every task, and nothing is said of it.
    for (const by of [mine, theirs])
      expect(await listed(e, by)).toEqual({ ids: all, left_out: 0, earlier: null });

    addPerson(e.db);
    const theirsAlone = { ids: [theirs.taskId, started, linked].sort(), left_out: 0, note: NOTE };
    expect(await listed(e, theirs)).toEqual({ ...theirsAlone, earlier: null });
    expect(await listed(e, mine)).toEqual({ ids: all, left_out: 0, earlier: null });
    // A call with no turn running has no words to go by.
    expect(await listed(e, { taskId: plans })).toMatchObject({ ids: [plans], note: NOTE });
    // A link taken back is no way in either.
    e.commit("message.unlink", { messageId, taskId: linked });
    expect((await listed(e, theirs)).ids).toEqual([theirs.taskId, started].sort());
    // One word of theirs in the owner's turn, and it no longer lists every task.
    e.joins(mine, MEMBERS);
    expect(await listed(e, mine)).toMatchObject({ ids: [mine.taskId], left_out: 0 });
  });

  it("#3617: a chat that names nobody as who made it gives no more than its words do", async () => {
    const e = engine();
    addPerson(e.db);
    const both = e.working(e.ada, MEMBERS);
    e.joins(both, OWNERS);
    // Two people's words started it, so it keeps nobody, as a chat of the owner's does.
    const child = e.ask(both, e.ada, "start_task");
    expect(e.madeBy(child.taskId)).toBeNull();
    expect(await listed(e, child)).toMatchObject({ ids: [child.taskId], note: NOTE });
    expect(e.mayUse(child.turnId)).toBe(false);
  });
});

describe("#3617: who made a chat", () => {
  it("#3617: a chat keeps the person who made it, and a new bot's main chat the person who made the bot", () => {
    const e = engine();
    expect(e.madeBy(e.chat(e.ada, MEMBERS))).toBe("sam");
    expect(e.madeBy(e.chat(e.ada, OWNERS))).toBeNull();
    expect(e.madeBy(e.chat(e.ada, PHONES))).toBeNull();
    const main = (from: From, name: string) => {
      const made = e.commit("bot.create", { name, job: "Plans.", agent: "codex" }, from);
      return made.events.find((event) => event.kind === "task.created")!.taskId;
    };
    expect(e.madeBy(main(MANAGERS, "Cy"))).toBe("kit");
    expect(e.madeBy(main(OWNERS, "Dee"))).toBeNull();
  });

  it("#3617: a chat a bot starts is the person's whose words started it, and nobody's when they are several people's", () => {
    const e = engine();
    const theirs = e.working(e.ada, MEMBERS);
    expect(e.madeBy(e.ask(theirs, e.bo).taskId)).toBe("sam");
    const mine = e.working(e.ada, OWNERS);
    expect(e.madeBy(e.ask(mine, e.bo).taskId)).toBeNull();
    e.send(mine.taskId, MEMBERS);
    expect(e.madeBy(e.ask(mine, e.bo).taskId)).toBeNull();
  });

  it("#3617: the main chat of a bot a bot makes is the person's who asked for it", () => {
    const e = engine();
    const theirs = e.working(e.ada, MANAGERS);
    e.db.prepare("UPDATE tasks SET main = 1 WHERE id = ?").run(theirs.taskId);
    const asked = { botId: e.ada, taskId: theirs.taskId, name: "Cy", job: "Keeps the plan." };
    const made = e.commit("bot.make", asked);
    const main = made.events.find((event) => event.kind === "task.created")!;
    expect(e.madeBy(main.taskId)).toBe("kit");
  });

  it("#3617: a routine's new chat is the person's whose routine it is, whoever runs it", () => {
    const e = engine();
    const ran = (made: From, run: From) => {
      const schedule = { kind: "once", at: 86_400_000 };
      const routine = { botId: e.ada, name: "Morning", text: "Plan", target: "new-task", schedule };
      const checkInId = e.commit("checkin.create", routine, made).receipt.made[0]!;
      const { events } = e.commit("checkin.run", { checkInId }, run);
      return e.madeBy(events.find((event) => event.kind === "task.created")!.taskId);
    };
    expect(ran(MANAGERS, OWNERS)).toBe("kit");
    expect(ran(OWNERS, MANAGERS)).toBeNull();
  });
});

describe("#3617: a reply's words count however it comes back", () => {
  it("#3617: a reply a waiting call was given counts among the words of that call's turn", () => {
    const e = engine();
    const mine = e.working(e.ada, OWNERS);
    const asked = e.ask(mine, e.bo);
    // Someone else speaks in Bo's turn, and Ada's call is given Bo's reply.
    e.send(asked.taskId, MEMBERS);
    expect(e.answer(asked.turnId, mine)).toEqual([]);
    expect(e.mayUse(mine.turnId)).toBe(true);
    e.commit("handoff.replied", { taskId: asked.taskId });
    expect(e.mayUse(mine.turnId)).toBe(false);
    // So what Ada asks for next holds both people's words.
    expect(e.said(e.ask(mine, e.bo).brief)).toEqual({ person: SEVERAL, allowed: "operate" });
  });

  it("#3617: a reply that came back between a turn and its retry counts once the retry's call is given it", () => {
    const e = engine();
    const mine = e.working(e.ada, OWNERS);
    const asked = e.ask(mine, e.bo);
    e.send(asked.taskId, MEMBERS);
    e.commit("handoff.late", { taskId: asked.taskId });
    e.commit("turn.end", {
      turnId: mine.turnId,
      status: "failed",
      failureKind: "usage-limit",
      failureMessage: "The usage limit was reached.",
      resetsAt: 50_000,
    });
    const back = e.answer(asked.turnId, mine).find((event) => event.kind === "message.sent")!;
    expect(e.said(String(back.payload.messageId))).toEqual({ person: SEVERAL, allowed: "operate" });
    e.commit("turn.retry.schedule", { turnId: mine.turnId });
    const { events } = e.commit("turn.retry", { turnId: mine.turnId });
    const retry = String(events.find((event) => event.kind === "turn.queued")!.payload.turnId);
    e.begin(retry);
    expect(e.mayUse(retry)).toBe(true);
    e.commit("handoff.take", { taskId: asked.taskId });
    expect(e.mayUse(retry)).toBe(false);
  });

  it("#3617: with a team, a reply that couldn't come back to the chat counts once a retry's call is given it", () => {
    const e = engine();
    const mine = e.working(e.ada, OWNERS);
    const asked = e.ask(mine, e.bo, "message_bot", { replyBack: true });
    e.send(asked.taskId, MEMBERS);
    e.commit("turn.end", {
      turnId: mine.turnId,
      status: "failed",
      failureKind: "usage-limit",
      failureMessage: "The usage limit was reached.",
      resetsAt: 50_000,
    });
    // Nothing comes back to a chat that is archived when the reply is written.
    e.commit("task.archive", { taskId: mine.taskId });
    expect(e.answer(asked.turnId, mine)).toEqual([]);
    e.commit("task.restore", { taskId: mine.taskId });
    e.commit("turn.retry.schedule", { turnId: mine.turnId });
    const { events } = e.commit("turn.retry", { turnId: mine.turnId });
    const retry = String(events.find((event) => event.kind === "turn.queued")!.payload.turnId);
    e.begin(retry);
    e.commit("handoff.take", { taskId: asked.taskId });
    const given = () => e.commit("handoff.replied", { taskId: asked.taskId }).events;
    addPerson(e.db);
    expect(e.mayUse(retry)).toBe(true);
    expect(given()).toHaveLength(1);
    expect(e.mayUse(retry)).toBe(false);
  });

  it("#3617: a started task's result, its words and its file, is from everyone who spoke in that task's turn", () => {
    const e = engine();
    const mine = e.working(e.ada, OWNERS);
    const asked = e.ask(mine, e.ada, "start_task", { handoff: "here" });
    e.send(asked.taskId, MEMBERS);
    e.end(mine.turnId);
    const file = { name: "plan.txt", type: "text/plain", size: 4, hash: "a".repeat(64) };
    e.commit("file.send", { taskId: asked.taskId, ...file });
    const back = e.answer(asked.turnId, mine);
    const results = ["file.sent", "message.sent"].map((kind) =>
      String(back.find((event) => event.kind === kind)!.payload.messageId),
    );
    for (const id of results) expect(e.said(id)).toEqual({ person: SEVERAL, allowed: "operate" });
    // Given to the bot with the owner's next message, it counts in that turn.
    const next = e.send(mine.taskId, OWNERS);
    expect(e.mayUse(next.turnId)).toBe(true);
    e.commit("turn.hand", { turnId: next.turnId, told: [], replies: results });
    expect(e.mayUse(next.turnId)).toBe(false);
  });

  it("#3617: a Manager's answer in the owner's turn counts there from then on, so the rest of it uses none of the owner's accounts, and the chat's next turn neither", () => {
    const e = engine();
    addPerson(e.db, "kit", "manager");
    const mine = e.working(e.ada, OWNERS);
    expect(e.mayUse(mine.turnId)).toBe(true);
    e.joins(mine, MANAGERS);
    expect(e.mayUse(mine.turnId)).toBe(false);
    e.end(mine.turnId);
    expect(e.mayUse(e.send(mine.taskId, OWNERS).turnId)).toBe(false);
  });

  it("#3617: with a team, a reply whose words have no person still counts once the task it came from is deleted", () => {
    const e = engine();
    addPerson(e.db);
    const mine = e.working(e.ada, OWNERS);
    const asked = e.ask(mine, e.bo);
    e.joins(asked, PHONES);
    e.answer(asked.turnId, mine);
    e.commit("handoff.replied", { taskId: asked.taskId });
    e.end(mine.turnId);
    const next = e.send(mine.taskId, OWNERS);
    expect(e.mayUse(next.turnId)).toBe(false);
    e.commit("task.delete", { taskId: asked.taskId });
    expect(e.mayUse(next.turnId)).toBe(false);
  });

  const YES = { accounts: true, profile: true };
  const NO = { accounts: false, profile: false };

  it("#3617: with a team, words since it began from no one the engine knows keep the owner's accounts and profile out of the chat a waited reply brought them to, also from a chat older than the team", () => {
    const e = engine();
    const mine = e.working(e.ada, OWNERS);
    const asked = e.ask(mine, e.bo);
    e.teamBegins();
    expect(e.uses(mine)).toEqual(YES);
    e.send(asked.taskId, PHONES);
    e.answer(asked.turnId, mine);
    e.commit("handoff.replied", { taskId: asked.taskId });
    expect(e.uses(mine)).toEqual(NO);
    e.end(mine.turnId);
    const next = e.send(mine.taskId, OWNERS);
    expect(e.uses(next)).toEqual(NO);
    // Nor does what is said or done later where it came from change it.
    e.end(e.send(asked.taskId, OWNERS).turnId);
    expect(e.uses(next)).toEqual(NO);
    e.commit("task.delete", { taskId: asked.taskId });
    expect(e.uses(next)).toEqual(NO);
    expect(e.uses(e.working(e.ada, OWNERS))).toEqual(YES);
  });

  it("#3617: words from before the team began with no person read as the owner's in a waited reply, given before it or since", () => {
    for (const given of ["before", "since"]) {
      const e = engine();
      const mine = e.working(e.ada, OWNERS);
      const asked = e.ask(mine, e.bo);
      e.send(asked.taskId, PHONES);
      e.answer(asked.turnId, mine);
      const replied = () => e.commit("handoff.replied", { taskId: asked.taskId });
      if (given === "before") replied();
      e.teamBegins();
      if (given === "since") replied();
      expect(e.uses(mine), given).toEqual(YES);
      e.end(mine.turnId);
      const next = e.send(mine.taskId, OWNERS);
      expect(e.uses(next), given).toEqual(YES);
      // What someone says there later isn't in that reply.
      e.end(e.send(asked.taskId, PHONES).turnId);
      e.commit("task.delete", { taskId: asked.taskId });
      expect(e.uses(next), given).toEqual(YES);
    }
  });

  it("#3617: a turn from before the team began with words of no person reads as the owner's when it runs again, and one with such words since doesn't", () => {
    const e = engine();
    e.end(e.working(e.ada, OWNERS).turnId);
    const pressed = (turnId: string, from: From) => {
      const requestId = randomUUID();
      const options = [{ id: "allow_once", label: "Allow" }];
      const card = { requestId, kind: "approval", prompt: "Run it?", options, status: "open" };
      e.commit("turn.request", { turnId, ...card });
      e.commit("request.answer", { turnId, requestId, answer: { optionId: "allow_once" } }, from);
    };
    const old = e.working(e.ada, PHONES);
    const joined = e.working(e.ada, PHONES);
    const allowed = e.working(e.ada, PHONES);
    pressed(old.turnId, PHONES);
    e.teamBegins();
    e.send(joined.taskId, PHONES);
    pressed(allowed.turnId, PHONES);
    const retried = e.again(old);
    expect(e.uses(retried)).toEqual(YES);
    // A fresh message there is held the same.
    e.end(retried.turnId);
    expect(e.uses(e.send(old.taskId, OWNERS))).toEqual(YES);
    // What it asks another bot is the owner's too.
    const asks = e.again(e.send(e.chat(e.ada, OWNERS), OWNERS));
    expect(e.said(e.ask(asks, e.bo).brief).person).toBe(e.ownerPerson());

    expect(e.uses(e.again(joined))).toEqual(NO);
    expect(e.mayUse(e.again(allowed).turnId)).toBe(false);
    expect(e.uses(e.again(e.working(e.ada, PHONES)))).toEqual(NO);
  });

  it("#3617: a reply given before the engine kept when reads as the owner's where its words have no person", () => {
    const e = engine();
    const mine = e.working(e.ada, OWNERS);
    const asked = e.ask(mine, e.bo);
    e.send(asked.taskId, PHONES);
    e.answer(asked.turnId, mine);
    e.commit("handoff.replied", { taskId: asked.taskId });
    e.record.close();
    e.db.exec(`${BEFORE_GIVEN_AT} UPDATE meta SET value = '98' WHERE key = 'schema_version';`);
    const upgraded = testRecord(e.path);
    onTestFinished(() => upgraded.close());
    e.teamBegins();
    const may = () =>
      upgraded.view((state) => wordsMayUse(state, mine.turnId, state.ownerPerson()));
    expect(may()).toBe(true);
  });

  /**
   * With a team, `from` asks Ada, whose call to Bo waits; Kit speaks in Bo's turn; Ada's call is
   * given the answer, and Bo's task is then deleted.
   */
  const answeredAndGone = (e: ReturnType<typeof engine>, from: From) => {
    addPerson(e.db, "kit", "manager");
    const mine = e.working(e.ada, from);
    const asked = e.ask(mine, e.bo);
    e.send(asked.taskId, MANAGERS);
    e.answer(asked.turnId, mine);
    e.commit("handoff.replied", { taskId: asked.taskId });
    e.commit("task.delete", { taskId: asked.taskId });
    expect(e.record.view((state) => state.task(asked.taskId))).toBeUndefined();
    return mine;
  };

  it("#3617: with a team, an answer from a task that was deleted meanwhile counts by the real person who spoke there", () => {
    for (const [from, person] of [
      [MANAGERS, "kit"],
      // The owner's own words asked for it, so two people's are behind the answer.
      [OWNERS, SEVERAL],
    ] as const) {
      const e = engine();
      const mine = answeredAndGone(e, from);
      const answers = e.record.view((state) =>
        state.wordsOf(state.turn(mine.turnId)!, [mine.turnId]).filter((each) => each.late),
      );
      expect(answers).toMatchObject([{ person, allowed: "manage", late: true, pressed: false }]);
      expect(e.said(e.ask(mine, e.bo).brief)).toEqual({ person, allowed: "manage" });
      // Kit may change a bot's settings, so what came of their words may too.
      expect(e.record.view((state) => wordsMayManage(state, mine.turnId))).toBe(true);
    }
  });

  it("#3617: with a team, an answer from a task that was deleted meanwhile never lets another person's connected account be used", () => {
    const may = (e: ReturnType<typeof engine>, turnId: string) =>
      e.record.view((state) => ({
        owners: wordsMayUse(state, turnId, state.ownerPerson()),
        kits: wordsMayUse(state, turnId, "kit"),
        sams: wordsMayUse(state, turnId, "sam"),
        nobodys: wordsMayUse(state, turnId, null),
      }));
    const none = { owners: false, kits: false, sams: false, nobodys: false };
    const shared = engine();
    const mine = answeredAndGone(shared, OWNERS);
    expect(may(shared, mine.turnId)).toEqual(none);
    // The next turn there holds only the owner's words, and its chat still holds the answer.
    shared.end(mine.turnId);
    expect(may(shared, shared.send(mine.taskId, OWNERS).turnId)).toEqual(none);
    // A new chat of the owner's doesn't.
    const fresh = shared.working(shared.ada, OWNERS);
    expect(may(shared, fresh.turnId)).toEqual({ ...none, owners: true });
    // Where Kit alone spoke, an account of Kit's own may be used, and nobody else's.
    const kits = engine();
    const theirs = answeredAndGone(kits, MANAGERS);
    expect(may(kits, theirs.turnId)).toEqual({ ...none, kits: true });
  });

  it("#3617: with a team, a message handed straight to another bot and an answer an archive set aside count as their writer's in the chat they were written in", () => {
    const e = engine();
    addPerson(e.db);
    const handedIn = e.chat(e.ada, OWNERS);
    const handed = { taskId: handedIn, botId: e.bo, text: "Help" };
    const { events } = e.commit("task.handTo", handed, MEMBERS);
    // The other bot's chat is the person's who handed it there.
    expect(e.madeBy(events.find((event) => event.kind === "task.created")!.taskId)).toBe("sam");
    expect(e.mayUse(e.send(handedIn, OWNERS).turnId)).toBe(false);

    const asked = e.working(e.ada, OWNERS);
    const question = { requestId: "q1", kind: "question", prompt: "Which day?", options: [] };
    e.commit("turn.request", { turnId: asked.turnId, status: "open", ...question });
    e.end(asked.turnId);
    const answer = { turnId: asked.turnId, requestId: "q1", answer: { text: "Friday" } };
    e.commit("request.answer", answer, MEMBERS);
    e.commit("task.archive", { taskId: asked.taskId, stop: true });
    e.commit("task.restore", { taskId: asked.taskId });
    expect(e.mayUse(e.send(asked.taskId, OWNERS).turnId)).toBe(false);
  });

  it("#3617: an answer given before the engine kept whose words it holds allows the least where someone who may only send messages spoke for it, and where its task or one it was built on is gone", () => {
    const e = engine();
    const asks = (from: From, gone?: "asked" | "further") => {
      const mine = e.working(e.ada, OWNERS);
      const asked = e.ask(mine, e.bo);
      // Bo asks Ada in turn, whose turn `from` speaks in: Bo's answer holds those words too.
      const further = e.ask(asked, e.ada);
      e.send(further.taskId, from);
      for (const { taskId, turnId } of [further, asked]) {
        e.answer(turnId, mine);
        e.commit("handoff.replied", { taskId });
      }
      // An answer built on one whose task is gone holds those words still.
      const deleted = { asked, further };
      if (gone) e.commit("task.delete", { taskId: deleted[gone].taskId });
      return mine.turnId;
    };
    const turns = [
      asks({ allowed: "operate", owner: false }),
      asks(PHONES),
      asks(PHONES, "asked"),
      asks(PHONES, "further"),
    ];
    e.record.close();
    e.db.exec(`${BEFORE_PEOPLE} UPDATE meta SET value = '96' WHERE key = 'schema_version';`);
    const upgraded = testRecord(e.path);
    onTestFinished(() => upgraded.close());
    const may = (turnId: string) => upgraded.view((state) => wordsMayManage(state, turnId));
    expect(turns.map(may)).toEqual([false, true, false, false]);
  });

  it("#3617: with a team, what a bot passes on from a chat two people wrote in is several people's", () => {
    const e = engine();
    const theirs = e.working(e.ada, MEMBERS);
    e.end(theirs.turnId);
    const mine = e.send(theirs.taskId, OWNERS);
    // The turn's own words are the owner's alone; that is all that counts with no team.
    expect(e.said(e.ask(mine, e.bo).brief).person).toBe(e.ownerPerson());
    addPerson(e.db);
    expect(e.said(e.ask(mine, e.bo).brief).person).toBe(SEVERAL);
  });
});

describe("#3617: a turn that holds a Member's words", () => {
  it("#3617: a reply with them that comes while the owner's run is tried again waits for the next one, which asks", () => {
    const e = engine();
    addPerson(e.db);
    const sams = e.working(e.ada, MEMBERS);
    const asked = e.ask(sams, e.ada, "start_task", { handoff: "here" });
    e.end(sams.turnId);
    const mine = e.send(sams.taskId, OWNERS);
    const limit = { status: "failed", failureKind: "usage-limit", resetsAt: 9_000 };
    e.commit("turn.end", { turnId: mine.turnId, ...limit });
    e.commit("turn.retry.schedule", { turnId: mine.turnId }, OWNERS);
    const { events } = e.commit("turn.retry", { turnId: mine.turnId });
    const again = String(events.find((event) => event.kind === "turn.queued")!.payload.turnId);
    const asks = (turnId: string) => e.record.view((state) => willAskForWords(state, turnId));
    // Its session is opened here, before the reply comes.
    expect(asks(again)).toBe(false);
    e.commit("turn.begin", { turnId: again, subscriptionId: "codex", canSteer: true });
    const back = e.answer(asked.turnId, mine).find((event) => event.kind === "message.sent")!;
    const given = (turnId: string, inAsking: boolean) =>
      e.record.view((state) => repliesGiven(state, turnId, inAsking).map((each) => each.id));
    expect(given(again, false)).toEqual([]);
    e.commit("turn.hand", { turnId: again, told: [] });
    e.end(again);
    const next = e.send(mine.taskId, OWNERS).turnId;
    expect(asks(next)).toBe(true);
    expect(given(next, true)).toEqual([back.payload.messageId]);
  });

  it("#3617: it asks before every change, also when those words are a reply its bot is given as it begins", () => {
    const e = engine();
    const mine = e.working(e.ada, OWNERS);
    const asked = e.ask(mine, e.ada, "start_task", { handoff: "here" });
    e.joins(asked, MEMBERS);
    e.end(mine.turnId);
    const back = e.answer(asked.turnId, mine).find((event) => event.kind === "message.sent")!;
    const next = e.send(mine.taskId, OWNERS);
    const asks = (turnId: string) =>
      e.record.view((state) => [willAskForWords(state, turnId), asksForWords(state, turnId)]);
    expect(asks(asked.turnId)).toEqual([false, false]);
    addPerson(e.db);
    expect(asks(asked.turnId)).toEqual([true, true]);
    expect(asks(next.turnId)).toEqual([true, false]);
    const replies = [String(back.payload.messageId)];
    e.commit("turn.hand", { turnId: next.turnId, told: [], replies });
    expect(asks(next.turnId)).toEqual([true, true]);
    // The next message starts clean.
    e.end(next.turnId);
    expect(asks(e.send(mine.taskId, OWNERS).turnId)).toEqual([false, false]);
  });

  it("#3617: a retry of a Member's turn asks before every change, and one of the owner's doesn't", () => {
    const e = engine();
    addPerson(e.db);
    const retried = (from: From) => {
      const { turnId } = e.working(e.ada, from);
      const failed = { failureKind: "usage-limit", failureMessage: "Limit.", resetsAt: 50_000 };
      e.commit("turn.end", { turnId, status: "failed", ...failed });
      e.commit("turn.retry.schedule", { turnId });
      const { events } = e.commit("turn.retry", { turnId });
      const retry = String(events.find((event) => event.kind === "turn.queued")!.payload.turnId);
      const asks = () => e.record.view((state) => willAskForWords(state, retry));
      const before = asks();
      e.begin(retry);
      return [before, asks()];
    };
    expect(retried(MEMBERS)).toEqual([true, true]);
    expect(retried(OWNERS)).toEqual([false, false]);
  });

  it("#3617: whose message joins a running turn: with a team only its own person's, with no less right than it has", () => {
    const e = engine();
    const [mine, sams, kits, phones] = [OWNERS, MEMBERS, MANAGERS, PHONES].map((from) =>
      e.working(e.ada, from),
    );
    const joined = (said: From | undefined) =>
      [mine, sams, kits, phones].map((turn) =>
        e.record.view((state) => wordsMayJoin(state, turn!.turnId, said)),
      );
    expect(joined(MEMBERS)).toEqual([true, true, true, true]);
    addPerson(e.db);
    addPerson(e.db, "kit", "manager");
    expect(joined(OWNERS)).toEqual([true, false, false, false]);
    expect(joined(MEMBERS)).toEqual([false, true, false, false]);
    expect(joined(MANAGERS)).toEqual([false, false, true, false]);
    // A Manager who is a Member now doesn't join the turn they started as one.
    expect(joined({ ...MANAGERS, allowed: "operate" })).toEqual([false, false, false, false]);
    // A turn another's words joined is nobody's to join.
    e.joins(mine!, MEMBERS);
    expect(joined(OWNERS)).toEqual([false, false, false, false]);
  });
});

describe("#3617: who answered a request", () => {
  it("#3617: a request keeps who answered it, typed, allowed or denied, and nobody for an unmarked device or the engine's own close", () => {
    const e = engine();
    const { taskId, turnId } = e.working(e.ada, OWNERS);
    const options = [
      { id: "allow_once", label: "Allow" },
      { id: "decline", label: "Don't allow" },
    ];
    const ask = (kind: "question" | "approval") => {
      const requestId = randomUUID();
      const card =
        kind === "question"
          ? { prompt: "Which day?", options: [] }
          : { prompt: "Run it?", options };
      e.commit("turn.request", { turnId, requestId, kind, status: "open", ...card });
      return requestId;
    };
    const kept = (requestId: string) => {
      const row = e.db
        .prepare("SELECT answered_by, answered_at IS NOT NULL AS timed FROM requests WHERE id = ?")
        .get(requestId);
      return { by: row?.answered_by, timed: row?.timed };
    };
    const answers = [
      ["question", { text: "Friday" }],
      ["approval", { optionId: "allow_once" }],
      ["approval", { optionId: "decline" }],
    ] as const;
    for (const [from, by] of [
      [MANAGERS, "kit"],
      [OWNERS, e.ownerPerson()],
      [PHONES, null],
    ] as const) {
      for (const [kind, answer] of answers) {
        const requestId = ask(kind);
        e.commit("request.answer", { turnId, requestId, answer }, from);
        expect(kept(requestId)).toEqual({ by, timed: 1 });
      }
    }
    // Closed with its turn, by nobody.
    const open = ask("approval");
    e.end(turnId);
    expect(kept(open)).toEqual({ by: null, timed: 0 });
    // No app is sent it.
    for (const request of e.record.snapshot(taskId).requests)
      expect(request).not.toHaveProperty("answeredBy");
  });
});

describe("#3617: a bot's memory in a shared chat", () => {
  const calls = (scope: string) =>
    [
      ["remember", { scope, text: "Runs on Fridays." }],
      ["replace_memory", { scope, item: PLAN, text: "Keeps no plan." }],
      ["forget", { scope, item: PLAN }],
    ] as const;
  const here: readonly Tool[] = [rememberTool, replaceMemoryTool, forgetTool];
  const REFUSED = {
    refused: true,
    text: "Not everything said in this task is known to be from someone who can change your memory, so you may not change it here. Notes for this task alone still work: use the scope task.",
  };

  for (const [where, tools, elsewhere] of [
    ["on this computer", here, false],
    ["on another computer", MEMORY_TOOLS_ELSEWHERE, true],
  ] as const) {
    it(`#3617: remember, replace_memory and forget are refused in a turn with a Member's words, ${where}`, async () => {
      const e = engine();
      addPerson(e.db);
      const mine = e.working(e.ada, OWNERS);
      const run = (name: string, input: Frame) =>
        e.call(
          mine,
          tools.find((tool) => tool.name === name)!,
          input,
          elsewhere,
        );
      expect(await run("remember", { scope: "bot", text: "Is Ada." })).toMatchObject({
        refused: false,
      });
      const before = e.memory();
      e.joins(mine, MEMBERS);
      for (const [name, input] of calls("bot")) expect(await run(name, input)).toEqual(REFUSED);
      expect(e.memory()).toBe(before);
      // The task's own notes stay open.
      expect(await run("remember", { scope: "task", text: PLAN })).toMatchObject({
        refused: false,
      });
      for (const [name, input] of calls("task").slice(1)) {
        const item = name === "forget" ? "Keeps no plan." : PLAN;
        expect(await run(name, { ...input, item })).toMatchObject({ refused: false });
      }
    });

    it(`#3617: with a team, a call with no turn running changes no memory, ${where}`, async () => {
      const e = engine();
      const { taskId, turnId } = e.working(e.ada, OWNERS);
      e.end(turnId);
      const run = (scope: string, text: string) =>
        e.call(
          { taskId },
          tools.find((tool) => tool.name === "remember")!,
          { scope, text },
          elsewhere,
        );
      expect(await run("bot", "Is Ada.")).toMatchObject({ refused: false });
      addPerson(e.db);
      const before = e.memory();
      for (const scope of ["bot", "task"])
        expect(await run(scope, "Runs on Fridays.")).toEqual({
          refused: true,
          text: "This task has no turn running, so you may not change what is remembered here.",
        });
      expect(e.memory()).toBe(before);
    });
  }
});

describe("#3617: the owner's profile on a shared engine", () => {
  const REFUSED = {
    refused: true,
    text: "Not everything said in this task is known to be from the person the profile is about, so you may not use it here.",
  };

  it("#3617: with a team, a bot neither reads nor changes the owner's profile in a turn with someone else's words", async () => {
    const e = engine();
    const theirs = e.working(e.ada, MANAGERS);
    const coffee = { scope: "personal", text: "Likes coffee." };
    // With no team, any turn may.
    expect(await e.call(theirs, rememberTool, coffee)).toMatchObject({ refused: false });
    addPerson(e.db, "kit", "manager");
    const before = e.aboutOwner();
    expect(before).toContain("Likes coffee.");
    // The tool's answer would say what the profile has, so a repeat is refused too.
    expect(await e.call(theirs, rememberTool, coffee)).toEqual(REFUSED);
    const personal = { scope: "personal", item: TEA };
    expect(await e.call(theirs, replaceMemoryTool, { ...personal, text: "Likes milk." })).toEqual(
      REFUSED,
    );
    expect(await e.call(theirs, forgetTool, personal)).toEqual(REFUSED);
    expect(e.aboutOwner()).toBe(before);
    // Its own memory is still a Manager's to change, and the owner's turn still uses the profile.
    const own = { scope: "bot", text: "Is Ada." };
    expect(await e.call(theirs, rememberTool, own)).toMatchObject({ refused: false });
    const mine = e.working(e.ada, OWNERS);
    expect(await e.call(mine, forgetTool, personal)).toMatchObject({ refused: false });
    expect(e.aboutOwner()).not.toContain(TEA);
  });

  it("#3617: with a team, a bot is given the owner's profile only in a chat where nobody else wrote", async () => {
    const e = engine();
    const { record, botsRoot, profile } = e;
    const resolver = createBotResolver({ record, botsRoot, profile, rules: "" });
    const given = async (taskId: string) =>
      [await resolver(e.ada, taskId), await resolver.preview(e.ada, taskId)].map((setup) =>
        setup!.instructions.includes(TEA),
      );
    const mine = e.working(e.ada, OWNERS);
    const theirs = e.working(e.ada, MEMBERS);
    const phones = e.working(e.ada, PHONES);
    for (const { taskId } of [mine, theirs, phones])
      expect(await given(taskId)).toEqual([true, true]);
    addPerson(e.db);
    expect(await given(mine.taskId)).toEqual([true, true]);
    for (const { taskId } of [theirs, phones]) expect(await given(taskId)).toEqual([false, false]);
    // One message of theirs in the owner's chat, and the next turn there opens without it.
    e.end(mine.turnId);
    e.end(e.send(mine.taskId, MEMBERS).turnId);
    expect(await given(mine.taskId)).toEqual([false, false]);
    expect(e.record.view((state) => chatMayUseProfile(state, undefined))).toBe(false);
  });

  it("#3617: with a team, only the owner's devices show or change the owner's profile", async () => {
    const e = engine();
    const { record, botsRoot, profile } = e;
    const options = { record, botsRoot, profile };
    const server = await serve(record, {
      readers: botReaders(options),
      callers: botCallers(options),
    });
    const me = await owner(server.port);
    const made = await request(me, "call", "device.code.create", {});
    const { code } = made.value as { code: string };
    const phone = await welcomed(server.port, { pair: { code, name: "Phone" } });
    const shown = async (peer: Peer) => {
      const answer = await request(peer, "read", "bot.memory", { botId: e.ada });
      return (answer.value as { items: MemoryEntry[] }).items
        .filter((item) => item.scope === "personal")
        .map((item) => item.text);
    };
    const add = (peer: Peer, scope: string, text: string) =>
      request(peer, "call", "bot.memory.add", { botId: e.ada, scope, text });
    // With no team, every device that may see a bot's memory sees the profile.
    expect(await shown(phone.peer)).toEqual([TEA]);

    addPerson(e.db);
    expect(await shown(phone.peer)).toEqual([]);
    expect(await shown(me)).toEqual([TEA]);
    expect(await add(phone.peer, "personal", "Likes coffee.")).toMatchObject({
      ok: false,
      reason: "Only the owner can change their profile.",
    });
    expect(await add(phone.peer, "bot", "Is Ada.")).toMatchObject({ ok: true });
    expect(e.aboutOwner()).toBe(`- ${TEA}\n`);

    // The phone the owner marks as theirs shows it again.
    await markOwn(me, phone.peer, phone.id!);
    expect(await shown(phone.peer)).toEqual([TEA]);
    expect(await add(phone.peer, "personal", "Likes coffee.")).toMatchObject({ ok: true });
  });

  it("#3617: with a team, a device that isn't the owner's is told so for each change of the owner's profile", async () => {
    const e = engine();
    const { record, botsRoot, profile } = e;
    writeFileSync(join(profile, "USER.md"), `- ${TEA}\n- Likes jazz.\n- Likes chess.\n`);
    const options = { record, botsRoot, profile };
    const server = await serve(record, {
      readers: botReaders(options),
      callers: botCallers(options),
    });
    const me = await owner(server.port);
    const made = await request(me, "call", "device.code.create", {});
    const { code } = made.value as { code: string };
    const { peer } = await welcomed(server.port, { pair: { code, name: "Phone" } });
    const list = async () => {
      const answer = await request(peer, "read", "bot.memory", { botId: e.ada });
      return (answer.value as { items: MemoryEntry[] }).items;
    };
    // Before the team, Ada forgot one item and replaced another, and the phone listed the third.
    const mine = e.working(e.ada, OWNERS);
    const personal = { scope: "personal" };
    await e.call(mine, forgetTool, { ...personal, item: TEA });
    await e.call(mine, replaceMemoryTool, {
      ...personal,
      item: "Likes jazz.",
      text: "Likes folk.",
    });
    e.end(mine.turnId);
    const listed = await list();
    const chess = listed.find((item) => item.text === "Likes chess.")!.id;
    const plan = listed.find((item) => item.text === PLAN)!.id;
    addPerson(e.db);
    const before = e.aboutOwner();
    const { turnId } = mine;
    const shut = { ok: false, reason: "Only the owner can change their profile." };
    for (const [kind, payload] of [
      ["bot.memory.add", { scope: "personal", text: "Likes tennis." }],
      ["bot.memory.item", { id: chess, text: null }],
      ["bot.memory.restore", { turnId, text: TEA }],
      ["bot.memory.revert", { turnId, text: "Likes folk." }],
    ] as const)
      expect(await request(peer, "call", kind, { botId: e.ada, ...payload }), kind).toMatchObject(
        shut,
      );
    expect(e.aboutOwner()).toBe(before);
    // The answer is the same whatever words a device guesses.
    const guess = { botId: e.ada, turnId, text: "Likes golf." };
    expect(await request(peer, "call", "bot.memory.restore", guess)).toMatchObject(shut);
    // The bot's own memory still says when an item changed.
    writeFileSync(join(botsRoot, e.ada, "MEMORY.md"), "- Keeps no plan.\n");
    const stale = { botId: e.ada, id: plan, text: null };
    expect(await request(peer, "call", "bot.memory.item", stale)).toMatchObject({
      ok: false,
      reason: "That memory changed since it was listed.",
    });
  });
});

describe("#4658: the owner's profile read on its own, for Settings", () => {
  /** An engine whose Ada remembers a plan, its owner's profile, the owner and a paired phone. */
  async function setUp() {
    const e = engine();
    const { record, botsRoot, profile } = e;
    const options = { record, botsRoot, profile };
    const server = await serve(record, {
      readers: botReaders(options),
      callers: botCallers(options),
    });
    const me = await owner(server.port);
    const made = await request(me, "call", "device.code.create", {});
    const { code } = made.value as { code: string };
    const phone = await welcomed(server.port, { pair: { code, name: "Phone" } });
    type List = { items: MemoryEntry[]; unread: unknown[] };
    const list = async (peer: Peer) =>
      (await request(peer, "read", "profile.memory", {})).value as List;
    return { ...e, me, phone, list };
  }

  it("#4658: a device that isn't the owner's is refused the list, each change and each addition, and told nothing of what is kept", async () => {
    const e = await setUp();
    const { peer, id } = e.phone;
    // This phone may see it so far, as it may a bot's memory.
    const [tea] = (await e.list(peer)).items;
    expect(tea).toMatchObject({ scope: "personal", text: TEA });
    addPerson(e.db);
    const before = e.aboutOwner();
    const read = await request(peer, "read", "profile.memory", {});
    expect(read).toMatchObject({ ok: false, reason: "Only the owner can see their profile." });
    expect(read).not.toHaveProperty("value");
    const shut = { ok: false, reason: "Only the owner can change their profile." };
    for (const [kind, payload] of [
      ["profile.memory.item", { id: tea!.id, text: null }],
      ["profile.memory.item", { id: tea!.id, text: "Likes milk." }],
      // The same whatever it guesses.
      ["profile.memory.item", { id: "guess", text: null }],
      ["profile.memory.add", { text: TEA }],
    ] as const)
      expect(await request(peer, "call", kind, payload), kind).toMatchObject(shut);
    expect(e.aboutOwner()).toBe(before);
    expect((await e.list(e.me)).items).toHaveLength(1);

    // The phone the owner marks as theirs has all three again.
    await markOwn(e.me, peer, id!);
    expect((await e.list(peer)).items).toHaveLength(1);
    expect(
      await request(peer, "call", "profile.memory.add", { text: "Likes milk." }),
    ).toMatchObject({ ok: true });
  });

  it("#4658: the list never holds a bot's own memory, and changes only the profile's items", async () => {
    const e = await setUp();
    writeFileSync(join(e.botsRoot, e.ada, "USER.md"), "- Calls them Sam.\n");
    const all = await request(e.me, "read", "bot.memory", { botId: e.ada });
    const { items } = all.value as { items: MemoryEntry[] };
    expect(items.map((item) => item.text)).toEqual([TEA, "Calls them Sam.", PLAN]);
    // The very items a bot's Memory page shows under About you, ids and all.
    expect(await e.list(e.me)).toEqual({ items: [items[0]], unread: [] });
    const own = items.find((item) => item.text === PLAN)!.id;
    expect(
      await request(e.me, "call", "profile.memory.item", { id: own, text: null }),
    ).toMatchObject({ ok: false, reason: "That memory changed since it was listed." });
    expect(e.memory()).toContain(PLAN);
  });

  it("#4658: a fact is changed, removed and put back as the person's", async () => {
    const e = await setUp();
    const [tea] = (await e.list(e.me)).items;
    const change = (id: string, text: string | null) =>
      request(e.me, "call", "profile.memory.item", { id, text });
    expect(await change(tea!.id, "Likes green tea.")).toMatchObject({ ok: true });
    const [green] = (await e.list(e.me)).items;
    expect(green).toMatchObject({ text: "Likes green tea.", source: { by: "person" } });
    expect(await change(green!.id, null)).toMatchObject({ ok: true });
    expect(await e.list(e.me)).toEqual({ items: [], unread: [] });
    const add = { text: "Likes green tea." };
    expect(await request(e.me, "call", "profile.memory.add", add)).toMatchObject({ ok: true });
    expect((await e.list(e.me)).items).toMatchObject([
      { id: green!.id, text: "Likes green tea.", source: { by: "person" } },
    ]);
  });

  it("#4658: a profile that can't be read lists nothing and says why", async () => {
    const e = await setUp();
    writeFileSync(join(e.profile, "USER.md"), `- ${TEA}\n`.repeat(100_000));
    expect(await e.list(e.me)).toEqual({
      items: [],
      unread: [{ scope: "personal", file: "USER.md", reason: "The file is too large." }],
    });
  });

  it("#4658: reading needs `read`, and changing it `manage`", () => {
    expect(READ_SCOPES["profile.memory"]).toBe("read");
    expect(CALL_SCOPES["profile.memory.item"]).toBe("manage");
    expect(CALL_SCOPES["profile.memory.add"]).toBe("manage");
  });
});

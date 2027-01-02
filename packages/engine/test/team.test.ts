// People on a shared engine (#3617): who the record keeps, whose each chat is, how a reply's words
// count, what of the original owner's stays theirs once the engine has a team, and what each role
// may ask for. Each person here is a stand-in written into the row; `people.test.ts` has how someone
// joins, is given another role and is removed. No agent runs.
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { linkSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { Socket } from "node:net";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, onTestFinished } from "vitest";
import type { WebSocket } from "ws";
import { tempDir } from "../../../test/temp-dir.ts";
import { hashText } from "../src/bots/files.ts";
import { createBot, taskNotesFile } from "../src/bots/index.ts";
import { macControlRequest } from "../src/bots/mac-level.ts";
import { stopAskingRequest } from "../src/bots/stop-asking.ts";
import { botCallers, botReaders, createBotResolver } from "../src/bots/work.ts";
import { unmarkedChanges, unmarkedWrites } from "../src/devices/writes.ts";
import { createDevices, DEVICE_SESSION_TTL_MS } from "../src/devices/devices.ts";
import { mayAllow, roleRefusal } from "../src/devices/roles.ts";
import { ENGINE_PROTOCOL, EVENT_RETENTION_MS, type EngineRecord } from "../src/index.ts";
import { ONLY_THEIRS } from "../src/chat/work.ts";
import type { GoogleUse } from "../src/connections/accounts.ts";
import { localPerson } from "../src/connections/record.ts";
import { computerTool } from "../src/tools/computer.ts";
import { checkFolder } from "../src/tools/check-folder.ts";
import { connectApp } from "../src/tools/connect-app.ts";
import { createFileStore, taskFileReader } from "../src/tools/files.ts";
import { googleTools } from "../src/tools/google.ts";
import { listTasks } from "../src/tools/list-tasks.ts";
import { setMacAccess } from "../src/tools/mac-access.ts";
import { setMacLevel } from "../src/tools/mac-level.ts";
import {
  forgetTool,
  MEMORY_TOOLS_ELSEWHERE,
  rememberTool,
  replaceMemoryTool,
} from "../src/tools/memory.ts";
import { MANAGING, OWNERS_CHANGES, TOOLS } from "../src/tools/server.ts";
import { T3_CODE_TOOLS } from "../src/tools/t3code.ts";
import { ToolRefusal, type Tool, type ToolContext } from "../src/tools/tool.ts";
import { createUploads } from "../src/tools/uploads.ts";
import { waitsForWords } from "../src/turns/commands.ts";
import {
  askedBy,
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
import type { MemoryEntry, Scope, ShellWork, UsageBuckets } from "../src/wire/frames.ts";
import { CALL_SCOPES, callScope, COMMAND_SCOPES, READ_SCOPES } from "../src/wire/scopes.ts";
import {
  addDevice,
  addPerson,
  BEFORE_GIVEN_AT,
  BEFORE_PEOPLE,
  recordPath,
  testRecord,
} from "./helpers.ts";
import {
  connect,
  manualClock,
  markOwn,
  owner,
  serve,
  until,
  type Frame,
  type Peer,
} from "./socket.ts";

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

async function request(peer: Peer, t: "command" | "call" | "read", kind: string, payload: Frame) {
  const id = `ask-${++ids}`;
  peer.send({ t, id, kind, payload });
  return until(peer, (frame) => (frame.t === "result" || frame.t === "answer") && frame.id === id);
}

/** What a device paired with a code may ever do. */
const DEVICES: Scope[] = ["read", "operate", "manage"];

const deviceOf = (
  { record, db }: ReturnType<typeof engine>,
  person: string | null,
  scopes: Scope[],
  ownerDevice = false,
) => addDevice(record, db, person, scopes, ownerDevice);

async function welcomed(port: number, hello: Frame) {
  const peer = await connect(port);
  peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, ...hello });
  const welcome = await until(peer, (frame) => frame.t === "welcome");
  return { peer, id: (welcome.device as { id: string } | undefined)?.id };
}

describe("#3617: the people of a shared engine", () => {
  it("#7457: only the original owner's devices see and remove widgets, even among team Owners", async () => {
    const e = engine();
    const taskId = e.chat(e.ada);
    const mine = deviceOf(e, null, DEVICES, true);
    const other = deviceOf(e, "noor", DEVICES, true);
    const unmarked = deviceOf(e, null, DEVICES);
    addPerson(e.db, "noor", "owner");
    const { port } = await serve(e.record);
    const peers = [];
    for (const credential of [mine, other, unmarked]) {
      const { peer } = await welcomed(port, { credential });
      peer.send({ t: "follow", stream: "shell", widgets: true });
      const shell = await until(peer, (frame) => frame.t === "shell");
      if (credential === mine) expect(shell.widgets).toEqual([]);
      else expect(shell).not.toHaveProperty("widgets");
      peers.push(peer);
    }
    const design = { name: "Next", sizes: { small: { type: "text", text: "{next}" } } };
    const widgetId = e.commit("widget.make", {
      botId: e.ada,
      taskId,
      design,
      data: { values: { next: "Lunch" } },
    }).receipt.made[0];
    for (const peer of peers) {
      const shell = await until(peer, (frame) => frame.t === "shell");
      if (peer === peers[0]) expect(shell.widgets).toMatchObject([{ id: widgetId }]);
      else {
        expect(shell).not.toHaveProperty("widgets");
        expect(await request(peer, "command", "widget.remove", { widgetId })).toMatchObject({
          ok: false,
        });
      }
    }
    expect(await request(peers[0]!, "command", "widget.remove", { widgetId })).toMatchObject({
      ok: true,
    });
  });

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
    const tokens = ["sam", "sam", "kit", null, null].map((who) => deviceOf(e, who, DEVICES));
    const server = await serve(e.record);
    const peers: Peer[] = [];
    for (const credential of tokens) peers.push((await welcomed(server.port, { credential })).peer);
    const [phone, laptop, kits, nobodys, others] = peers as [Peer, Peer, Peer, Peer, Peer];
    const called = async (peer: Peer, from: From) => {
      const taskId = e.chat(e.ada, from);
      const made = await request(peer, "command", "call.start", { taskId, speech: "local" });
      return (made.made as string[])[0]!;
    };
    const end = async (peer: Peer, callId: string) =>
      (await request(peer, "command", "call.end", { callId })).ok;
    // Begun before the team: a device that is nobody's starts none with one.
    const unknown = await called(nobodys, PHONES);
    addPerson(e.db);
    addPerson(e.db, "kit", "manager");
    expect(await end(others, unknown)).toBe(false);
    expect(await end(nobodys, unknown)).toBe(true);
    const sams = await called(phone, MEMBERS);
    for (const peer of [kits, nobodys, await owner(server.port)])
      expect(await end(peer, sams)).toBe(false);
    expect(await end(laptop, sams)).toBe(true);
  });
});

describe("#3617: what each role may ask for", () => {
  const ALLOW = "Only a Manager or the owner can allow this.";
  const ANSWER = "Only a Manager or the owner can answer this.";
  const DELETE = "Only a Manager or the owner can delete a chat.";
  const OWNER_ALLOWS = "Only the owner can allow this.";
  const chatOf = (name: string) => `This is ${name}'s chat. Only ${name} can write here.`;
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
    let runs = 0;
    const change = () =>
      request(kit.peer, "command", "bot.update", { botId: e.ada, runsADay: ++runs });
    expect(await change()).toMatchObject({ ok: true });
    e.db.exec("UPDATE people SET role = 'member'");
    expect(await change()).toMatchObject({ ok: false, reason: "not allowed" });
    // What they write from now on is kept with what they may do now.
    const sent = await request(kit.peer, "command", "message.send", {
      taskId: e.chat(e.ada, MANAGERS),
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
      removed: true,
    });
    const again = await connect(server.port);
    again.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential });
    expect(await again.next()).toEqual({ t: "refused", reason: "revoked", removed: true });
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
    // A question is the chat's own person's: not a Manager's in it.
    expect(await answer(kit, ask("question"), { text: "Friday" })).toMatchObject({
      ok: false,
      reason: chatOf("sam"),
    });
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
    const lees: From = { ...MEMBERS, person: "lee" };
    for (const [from, asked] of [
      [OWNERS, chatOf("the owner")],
      [MANAGERS, chatOf("kit")],
      [PHONES, chatOf("the owner")],
      [lees, chatOf("lee")],
    ] as const) {
      const { ask, answer, skip, status } = asking(e, from);
      const [question, change] = [ask("question"), ask("approval")];
      const refused = { ok: false, reason: asked };
      expect(await answer(sam!, question, { text: "Friday" })).toMatchObject(refused);
      expect(await answer(sam!, change, NO)).toMatchObject({ ok: false, reason: ANSWER });
      expect(await answer(sam!, change, YES)).toMatchObject({ ok: false, reason: ALLOW });
      for (const requestId of [question, change]) {
        expect(await skip(sam!, requestId)).toMatchObject(
          requestId === question ? refused : { ok: false, reason: ANSWER },
        );
        expect(status(requestId)).toBe("open");
      }
      expect(await skip(kit!, question)).toMatchObject({ ok: from === MANAGERS });
      expect(await answer(kit!, change, NO)).toMatchObject({ ok: true });
    }
    // One from when they were a Manager is theirs too: it asks first now, as a Member's does.
    const before = asking(e, { ...MEMBERS, allowed: "manage" });
    const change = before.ask("approval");
    expect(await before.answer(sam!, change, YES)).toMatchObject({ ok: false, reason: ALLOW });
    expect(await before.answer(sam!, change, NO)).toMatchObject({ ok: true });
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
    const who = (asked: Frame) =>
      every.filter((role) => mayAllow({} as never, role, asked as never));
    const all = [undefined, "original", "owner", "manager"];
    expect(who({})).toEqual(all);
    expect(who({ action: { kind: "command", command: "ls" } })).toEqual(all);
    // Another Owner's yes is refused for these, so they aren't told of them either.
    expect(who({ action: { kind: "access", mail } })).toEqual([undefined, "original"]);
    expect(who({ ownerOnly: true })).toEqual([undefined, "original"]);
    expect(who({ byOwner: true })).toEqual([undefined, "original"]);
    const noManager = [undefined, "original", "owner"];
    expect(who({ action: { kind: "access", computer: "consent" } })).toEqual(noManager);
    expect(who({ action: { kind: "access", installClawtrate: true } })).toEqual(noManager);
    // So is a bot's level there: to look, and to look and control.
    const look = { kind: "access", computer: "consent", macLevel: "view" };
    expect(who({ action: look })).toEqual(noManager);
    expect(who({ action: { kind: "access", macControl: "asked" } })).toEqual(noManager);
    // And one more look at it, which the same people may have the bot take.
    expect(who({ action: { kind: "access", macBlocked: "locked" } })).toEqual(noManager);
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

  it("#6634: a Manager is told of the unsaved app that goes with someone else's chat, and of nothing that waits there", async () => {
    const e = engine();
    const kits = deviceOf(e, "kit", DEVICES);
    addPerson(e.db);
    addPerson(e.db, "kit", "manager");
    const { port } = await serve(e.record, { readers: e.record.readers() });
    const { peer } = await welcomed(port, { credential: kits });
    const taskId = e.chat(e.ada, MEMBERS);
    const read = () => request(peer, "read", "task.waiting", { taskId });
    expect(await read()).toMatchObject({ ok: true, value: { count: 0, last: null } });
    const { receipt } = e.record.commit({
      ...{ id: "make-lifts", kind: "app.make", at: 5_000 },
      payload: {
        ...{ botId: e.ada, taskId, name: "Lifts", icon: "dumbbell", tint: "green" },
        ...{ collections: [], kind: "html", source: "<p>Lifts</p>" },
      },
    });
    expect(receipt.error).toBeNull();
    expect((await read()).value).toEqual({
      ...{ count: 0, last: null, unsavedApps: 1 },
      unsavedAppIds: receipt.made,
    });
  });

  it("#7342: which unsaved apps go with a chat or a bot is told only to who may delete it, also once the bot was removed with its folder kept", async () => {
    const e = engine();
    const { sam, kit, nobody, me } = await apps(e);
    const taskId = e.chat(e.ada, MEMBERS);
    const { receipt } = e.record.commit({
      ...{ id: "make-lifts", kind: "app.make", at: 5_000 },
      payload: {
        ...{ botId: e.ada, taskId, name: "Lifts", icon: "dumbbell", tint: "green" },
        ...{ collections: [], kind: "html", source: "<p>Lifts</p>" },
      },
    });
    const ids = receipt.made;
    // What a device says of itself changes nothing.
    const told = async (peer: Peer) => {
      const said = async (kind: string, payload: Frame) =>
        (await request(peer, "read", kind, { ...payload, mayDelete: true })).value;
      return [
        await said("task.waiting", { taskId }),
        await said("bot.teams", { botId: e.ada, deleting: true }),
      ];
    };
    const check = async () => {
      for (const peer of [sam, nobody]) {
        const said = await told(peer);
        expect(said).toMatchObject([{ unsavedApps: 1 }, { appCount: 1 }]);
        expect(JSON.stringify(said)).not.toContain(ids[0]);
      }
      for (const peer of [kit, me])
        expect(await told(peer)).toMatchObject([{ unsavedAppIds: ids }, { appIds: ids }]);
    };
    await check();
    e.db.prepare("UPDATE bots SET status = 'removed' WHERE id = ?").run(e.ada);
    await check();
  });

  /** Sam, a Member, Kit, a Manager, and the owner, each on their app, once there is a team. */
  async function apps(e: ReturnType<typeof engine>, team = true, callers = {}, readers = {}) {
    const [sams, kits, nobodys] = ["sam", "kit", null].map((each) => deviceOf(e, each, DEVICES));
    const another = deviceOf(e, "sam", DEVICES);
    if (team) {
      addPerson(e.db);
      addPerson(e.db, "kit", "manager");
    }
    const { port } = await serve(e.record, {
      readers: { ...e.record.readers(), ...readers },
      callers,
    });
    const enter = async (credential: unknown) => (await welcomed(port, { credential })).peer;
    return {
      sam: await enter(sams),
      kit: await enter(kits),
      nobody: await enter(nobodys),
      me: await owner(port),
      /** Each again, to follow a chat with, Sam's on another device of theirs. */
      again: async () => ({
        sam: await enter(another),
        kit: await enter(kits),
        nobody: await enter(nobodys),
        me: await owner(port),
      }),
    };
  }
  const shellOf = async (peer: Peer) => {
    peer.send({ t: "follow", stream: "shell" });
    const shell = await until(peer, (frame) => frame.t === "shell");
    peer.send({ t: "unfollow", stream: "shell" });
    return shell as Frame & { tasks: Frame[]; bots: Frame[] };
  };
  const snapshotOf = async (peer: Peer, taskId: string) => {
    peer.send({ t: "follow", stream: "task", taskId });
    const held = await until(
      peer,
      (frame) => frame.t === "task.snapshot" && frame.taskId === taskId,
    );
    peer.send({ t: "unfollow", stream: "task", taskId });
    return held as Frame & { task: Frame; messages: Frame[] };
  };
  const only = (what: string) => ({
    ok: false,
    reason: `Only a Manager or the owner can ${what}.`,
  });
  /** What a person does to a chat, with the words a Member is refused it with. */
  const CHAT_CHANGES: [kind: string, payload: Frame, what: string][] = [
    ["task.rename", { title: "Plans" }, "rename this chat"],
    ["task.pin", { pinned: true }, "pin this chat"],
    ["task.pin", { pinned: false }, "unpin this chat"],
    ["task.model.set", { effort: "low" }, "change this chat's model"],
    ["task.archive", {}, "archive this chat"],
    ["task.restore", {}, "bring back this chat"],
  ];

  it("#3617: a Member changes only a chat they started, and each other is marked in their list", async () => {
    const e = engine();
    const { sam, kit, me } = await apps(e);
    const [own, owners, kits] = [MEMBERS, OWNERS, MANAGERS].map((from) => e.chat(e.ada, from));
    for (const taskId of [owners!, kits!]) {
      for (const [kind, payload, what] of CHAT_CHANGES)
        expect(await request(sam, "command", kind, { taskId, ...payload })).toMatchObject(
          only(what),
        );
      expect(await request(sam, "call", "task.name.again", { taskId })).toMatchObject(
        only("rename this chat"),
      );
    }
    // One that isn't there is refused as for anyone.
    expect(await request(sam, "command", "task.archive", { taskId: "none" })).toMatchObject({
      reason: "That task does not exist.",
    });
    for (const [peer, taskId] of [[sam, own!] as const, [kit, owners!] as const])
      for (const [kind, payload] of CHAT_CHANGES)
        expect(await request(peer, "command", kind, { taskId, ...payload })).toMatchObject({
          ok: true,
        });

    const marks = async (peer: Peer) =>
      Object.fromEntries(
        (await shellOf(peer)).tasks.map(({ id, cantChange, cantDelete }) => [
          id,
          [cantChange, cantDelete],
        ]),
      );
    expect(await marks(sam)).toEqual({
      [own!]: [undefined, true],
      [owners!]: [true, true],
      [kits!]: [true, true],
    });
    expect((await snapshotOf(sam, owners!)).task).toMatchObject({ cantChange: true });
    expect((await snapshotOf(sam, own!)).task).not.toHaveProperty("cantChange");
    for (const peer of [kit, me])
      expect(Object.values(await marks(peer)).flat()).toEqual(Array(6).fill(undefined));
    e.end(e.send(own!, MEMBERS).turnId);
    e.end(e.send(owners!, OWNERS).turnId);
    e.end(e.send(kits!, MANAGERS).turnId);
    // One put away says it too.
    for (const taskId of [own!, owners!]) await request(kit, "command", "task.archive", { taskId });
    const { value } = await request(sam, "read", "tasks.archived", { botId: e.ada });
    const away = (value as { tasks: Frame[] }).tasks.map(({ id, cantChange }) => [id, cantChange]);
    expect(Object.fromEntries(away)).toEqual({ [own!]: undefined, [owners!]: true });
    // So does a message a search finds in one, and only there (#5364).
    const found = async (peer: Peer) => {
      const answer = await request(peer, "read", "messages.search", { text: "hello" });
      const { hits } = answer.value as { hits: Frame[] };
      return Object.fromEntries(hits.map(({ taskId, cantChange }) => [taskId, cantChange]));
    };
    expect(await found(sam)).toEqual({ [own!]: undefined, [owners!]: true, [kits!]: undefined });
    expect(Object.values(await found(kit))).toEqual([undefined, undefined, undefined]);
  });

  it("#3617: a Member's chat stays theirs, also with someone else's answers and messages in it", async () => {
    const e = engine();
    const { sam } = await apps(e);
    const taskId = e.chat(e.ada, MEMBERS);
    const theirs = async () => {
      const { ok } = await request(sam, "command", "task.rename", { taskId, title: randomUUID() });
      const { task } = await snapshotOf(sam, taskId);
      expect(task.cantChange).toBe(ok ? undefined : true);
      return ok;
    };
    const turn = e.send(taskId, MEMBERS);
    expect(await theirs()).toBe(true);
    // An answer to a question, chosen or typed, and a yes on a card, aren't messages sent there.
    e.joins(turn, MANAGERS);
    const options = ["a", "allow_once"].map((id) => ({ id, label: id }));
    const card = { prompt: "Which?", options, status: "open" };
    for (const [kind, optionId] of [
      ["question", "a"],
      ["approval", "allow_once"],
    ]) {
      const requestId = randomUUID();
      const { turnId } = turn;
      e.commit("turn.request", { turnId, requestId, ...card, kind });
      e.commit("request.answer", { turnId, requestId, answer: { optionId } }, MANAGERS);
    }
    expect(await theirs()).toBe(true);
    e.end(turn.turnId);
    e.end(e.send(taskId, MANAGERS).turnId);
    expect(await theirs()).toBe(true);
  });

  it("#3617: a message handed to another bot counts as one sent in the chat it is handed from, and the chat it begins is its sender's", async () => {
    const e = engine();
    const { sam } = await apps(e);
    const own = e.chat(e.ada, MEMBERS);
    const rename = async (taskId: string) => {
      const { ok } = await request(sam, "command", "task.rename", { taskId, title: randomUUID() });
      const { task, messages } = await snapshotOf(sam, taskId);
      expect(task.cantChange).toBe(ok ? undefined : true);
      return [ok, (messages as Frame[]).map(({ from }) => (from as Frame).name)];
    };
    const handTo = (from: From) => {
      const payload = { taskId: own, botId: e.bo, text: "Help" };
      const { receipt } = e.commit("task.handTo", payload, from);
      return receipt.made.find((id) => e.record.view((state) => state.task(id)) !== undefined)!;
    };
    const sams = handTo(MEMBERS);
    expect([await rename(own), await rename(sams)]).toEqual([
      [true, ["sam"]],
      [true, ["sam"]],
    ]);
    const kits = handTo(MANAGERS);
    expect([await rename(own), await rename(kits)]).toEqual([
      [true, ["sam", "kit"]],
      [false, ["kit"]],
    ]);
  });

  it("#3617: a Member's open list marks each chat that isn't theirs as it is made", async () => {
    const e = engine();
    const { sam } = await apps(e);
    const own = e.chat(e.ada, MEMBERS);
    sam.send({ t: "follow", stream: "shell" });
    const marks = async () => {
      const { tasks } = await until(sam, (frame) => frame.t === "shell");
      return Object.fromEntries(
        (tasks as Frame[]).map(({ id, cantChange, cantWrite }) => [
          id,
          [cantChange === true, cantWrite === true],
        ]),
      );
    };
    const [free, held] = [
      [false, false],
      [true, true],
    ];
    expect(await marks()).toEqual({ [own]: free });
    const kits = e.chat(e.ada, MANAGERS);
    expect(await marks()).toEqual({ [own]: free, [kits]: held });
    const another = e.chat(e.ada, MEMBERS);
    expect(await marks()).toEqual({ [own]: free, [kits]: held, [another]: free });
  });

  it("#3617: a Member can't start a new main chat, and is told so on each bot", async () => {
    const e = engine();
    const { sam, kit } = await apps(e);
    const start = (peer: Peer) => request(peer, "command", "task.main.new", { botId: e.ada });
    expect(await start(sam)).toMatchObject(only("start a new main chat"));
    expect(await start(kit)).toMatchObject({ ok: true });
    const told = async (peer: Peer) =>
      new Set((await shellOf(peer)).bots.map(({ cantStartMain }) => cantStartMain));
    expect([await told(sam), await told(kit)]).toEqual([new Set([true]), new Set([undefined])]);
  });

  it("#4443: a bot's list of what it may do without asking goes to the original owner, another Owner, a Manager and a device nobody was given, and no text of it to a Member, by their role as it is now", async () => {
    const e = engine();
    const action = { kind: "command", command: "deploy --quietly" };
    e.db
      .prepare("UPDATE bots SET allowed_json = ?, allowed_at_json = '[5]' WHERE id = ?")
      .run(JSON.stringify([action]), e.ada);
    const tokens = {
      second: deviceOf(e, "noor", DEVICES),
      manager: deviceOf(e, "kit", DEVICES),
      member: deviceOf(e, "sam", DEVICES),
      unmarked: deviceOf(e, null, DEVICES),
      marked: deviceOf(e, null, DEVICES, true),
    };
    const server = await serve(e.record);
    const peers: Record<string, Peer> = { local: await owner(server.port) };
    for (const [who, credential] of Object.entries(tokens))
      peers[who] = (await welcomed(server.port, { credential })).peer;
    /** Who is sent the list in the next shell on their open connection, with the days it was given. */
    const sent = async (next: (peer: Peer) => Promise<Frame>) => {
      const who: string[] = [];
      for (const [name, peer] of Object.entries(peers)) {
        const shell = await next(peer);
        const ada = (shell.bots as Frame[]).find((bot) => bot.id === e.ada)!;
        const told = JSON.stringify(shell).includes("deploy --quietly");
        expect([told, "allowed" in ada, "allowedAt" in ada], name).toEqual(Array(3).fill(told));
        if (told) expect(ada).toMatchObject({ allowed: [action], allowedAt: [5] });
        if (told) who.push(name);
      }
      return who;
    };
    const follow = (peer: Peer) => {
      peer.send({ t: "follow", stream: "shell" });
      return until(peer, (frame) => frame.t === "shell");
    };
    const all = ["local", "second", "manager", "member", "unmarked", "marked"];
    // With no team it is everyone's, as before.
    expect(await sent(follow)).toEqual(all);
    addPerson(e.db, "noor", "owner");
    addPerson(e.db, "kit", "manager");
    addPerson(e.db, "sam", "member");
    const change = (label: string) => {
      e.commit("task.create", { botId: e.ada, title: label });
      return (peer: Peer) =>
        until(
          peer,
          ({ t, tasks }) =>
            t === "shell" && (tasks as Frame[]).some((task) => task.title === label),
        );
    };
    expect(await sent(change("One"))).toEqual(all.filter((who) => who !== "member"));
    e.db.exec("UPDATE people SET role = 'member' WHERE id = 'kit'");
    e.db.exec("UPDATE people SET role = 'manager' WHERE id = 'sam'");
    expect(await sent(change("Two"))).toEqual(all.filter((who) => who !== "manager"));
  });

  it("#3617: a Member changes only their own message, in any chat, and each other is marked for them", async () => {
    const e = engine();
    const { sam, kit } = await apps(e);
    const taskId = e.chat(e.ada, OWNERS);
    const queued = (from: From) =>
      e.commit("message.send", { taskId, text: "Later" }, from).receipt.made[0]!;
    const turnOf = (messageId: string) =>
      e.record.view((state) => state.turnOfMessage(messageId))!.id;
    // This one takes no more messages while it runs, so each after it waits.
    const running = turnOf(queued(OWNERS));
    e.commit("turn.begin", { turnId: running, subscriptionId: "codex", canSteer: false });
    const REFUSED = only("change this message");
    const others = [queued(OWNERS), queued(MANAGERS)];
    const NOT_THEIRS = { ok: false, reason: chatOf("the owner") };
    for (const messageId of others) {
      expect(await request(sam, "command", "queued.cancel", { messageId })).toMatchObject(REFUSED);
      // These two put words there, or take them to be written anew.
      for (const kind of ["queued.take-back", "queued.send-now"])
        expect(await request(sam, "command", kind, { messageId })).toMatchObject(NOT_THEIRS);
      for (const kind of ["message.delete", "message.unlink"])
        expect(
          await request(sam, "command", kind, { messageId, taskId: e.chat(e.ada, MEMBERS) }),
        ).toMatchObject(REFUSED);
      // After a Stop of a run that waits, its message never runs.
      expect(
        await request(sam, "command", "turn.stop", { turnId: turnOf(messageId) }),
      ).toMatchObject(REFUSED);
    }
    const own = [1, 2].map(() => queued(MEMBERS));
    const marked = (await snapshotOf(sam, taskId)).messages.filter((each) => each.cantChange);
    expect(marked.map(({ id }) => id).slice(1)).toEqual(others);
    expect((await snapshotOf(kit, taskId)).messages.some((each) => "cantChange" in each)).toBe(
      false,
    );
    const [first, second] = own;
    for (const [kind, payload] of [
      ["queued.cancel", { messageId: first }],
      ["turn.stop", { turnId: turnOf(second!) }],
    ] as const)
      expect(await request(sam, "command", kind, payload)).toMatchObject({ ok: true });
    for (const messageId of others)
      expect(await request(kit, "command", "queued.cancel", { messageId })).toMatchObject({
        ok: true,
      });
  });

  /** The same apps, and a chat of Ada's they can put files in. */
  async function sharing(team = true) {
    const e = engine();
    const home = tempDir("team-files-");
    const files = createFileStore(home);
    const uploads = createUploads({
      record: e.record,
      files,
      sweep: () => {},
      home,
      clock: manualClock(),
    });
    onTestFinished(() => uploads.close());
    const taskId = e.chat(e.ada, OWNERS);
    const people = await apps(e, team, uploads.callers, {
      "task.file": taskFileReader(e.record, files),
    });
    /**
     * What `peer` asks while the chat is theirs, as only its own person writes in one: files of
     * several people wait in a chat only from before that. A device that is nobody's asks as before
     * the team began.
     */
    const theirs = async <T>(peer: Peer, ask: () => Promise<T>): Promise<T> => {
      const set = (person: string | null) =>
        e.db.prepare("UPDATE tasks SET person_id = ? WHERE id = ?").run(person, taskId);
      const alone = team && peer === people.nobody;
      if (alone)
        e.db.exec(`PRAGMA foreign_keys = OFF; CREATE TEMP TABLE aside AS SELECT * FROM people;
          DELETE FROM people`);
      set(peer === people.sam ? "sam" : peer === people.kit ? "kit" : null);
      const answer = await ask();
      if (alone) e.db.exec("INSERT INTO people SELECT * FROM aside; DROP TABLE aside");
      set(null);
      return answer;
    };
    const put = async (peer: Peer) => {
      const call = async (kind: string, payload: Frame) =>
        (await theirs(peer, () => request(peer, "call", kind, payload))).value as Record<
          string,
          string
        >;
      const bytes = Buffer.from("plan").toString("base64");
      const { uploadId } = await call("file.put.begin", { taskId, name: "plan.txt", size: 4 });
      await call("file.put.piece", { uploadId, offset: 0, bytes });
      return (await call("file.put.end", { uploadId })).fileId!;
    };
    const drop = (peer: Peer, fileId: string) => request(peer, "call", "file.drop", { fileId });
    return { e, taskId, put, drop, theirs, ...people };
  }

  it("#3617: a Member removes only a file they put there themselves before it is sent, and a Manager and the owner any", async () => {
    const { e, put, drop, sam, kit, me, nobody } = await sharing();
    const REFUSED = only("remove this file");
    const others = [await put(me), await put(kit), await put(nobody)];
    for (const fileId of others) expect(await drop(sam, fileId)).toMatchObject(REFUSED);
    expect(e.record.view((state) => others.every((id) => state.storedFile(id)))).toBe(true);
    expect(await drop(sam, await put(sam))).toMatchObject({ ok: true });
    expect(await drop(kit, others[0]!)).toMatchObject({ ok: true });
    expect(await drop(me, others[1]!)).toMatchObject({ ok: true });
    expect(await drop(me, await put(sam))).toMatchObject({ ok: true });
    // One that isn't there is refused as for anyone.
    expect(await drop(sam, "none")).toMatchObject({ reason: "That file does not exist." });
  });

  it("#3617: the files of a message taken back are theirs who took it back, and only theirs to keep", async () => {
    const { e, taskId, put, drop, theirs, sam, kit } = await sharing();
    const queued = async (fileId: string) => {
      const payload = { taskId, text: "Here", files: [fileId] };
      const { made } = await theirs(sam, () => request(sam, "command", "message.send", payload));
      return (made as string[])[0]!;
    };
    const back = (peer: Peer, messageId: string) =>
      theirs(peer, () => request(peer, "command", "queued.take-back", { messageId }));
    const keep = (peer: Peer, fileId: string) =>
      request(peer, "call", "file.keep", { taskId, fileIds: [fileId] });
    const NOT_HERE = { ok: false, reason: "That file is not in this task." };
    // Sent, then taken back by Kit: Kit's draft has it now, and only Kit may keep it for that.
    const first = await put(sam);
    expect(await keep(kit, first)).toMatchObject(NOT_HERE);
    expect(await keep(sam, first)).toMatchObject({ ok: true });
    expect(await back(kit, await queued(first))).toMatchObject({ ok: true });
    expect(await keep(sam, first)).toMatchObject(NOT_HERE);
    expect(await keep(kit, first)).toMatchObject({ ok: true });
    expect(await drop(sam, first)).toMatchObject(only("remove this file"));
    expect(await drop(kit, first)).toMatchObject({ ok: true });
    // One of nobody's, from before the record kept whose each is, is Sam's once Sam has it back.
    const second = await put(sam);
    const sent = await queued(second);
    e.db.prepare("UPDATE files SET person_id = NULL WHERE id = ?").run(second);
    expect(await back(sam, sent)).toMatchObject({ ok: true });
    expect(await drop(sam, second)).toMatchObject({ ok: true });
  });

  it("#3617: nobody's message carries a file someone else is about to send, and that file stays theirs to send", async () => {
    const { e, taskId, put, theirs, sam, kit, me, nobody } = await sharing();
    const send = (peer: Peer, ids: string[]) =>
      theirs(peer, () =>
        request(peer, "command", "message.send", { taskId, text: "Here", files: ids }),
      );
    const messages = () => e.record.view((state) => state.messages(taskId)).length;
    const waits = (id: string) => e.record.view((state) => state.storedFile(id)?.messageId);
    const sams = await put(sam);
    const REFUSED = { ok: false, reason: "That file is not in this task." };
    const [kits, mine, nobodys] = [await put(kit), await put(me), await put(nobody)];
    for (const [by, own, others] of [
      [sam, sams, [kits, mine, nobodys]],
      [kit, kits, [sams, mine]],
      [me, mine, [sams, kits]],
    ] as const)
      for (const id of others) {
        // Beside a file of their own too: nothing of the message is kept.
        for (const ids of [[id], [own, id]]) expect(await send(by, ids)).toMatchObject(REFUSED);
        expect([messages(), waits(id), waits(own)]).toEqual([0, null, null]);
      }
    expect(await send(sam, [sams])).toMatchObject({ ok: true });
    expect(messages()).toBe(1);
    // Sent, it is in the chat, where anyone's message may carry a copy of it.
    expect(await send(kit, [sams])).toMatchObject({ ok: true });
    // One of nobody's is for a Manager and the owner to send.
    expect(await send(kit, [nobodys])).toMatchObject({ ok: true });
    expect(await send(me, [await put(nobody)])).toMatchObject({ ok: true });
  });

  /** Who of those following the chat is told of a file `by` puts there, and who can open it. */
  async function waiting(s: Awaited<ReturnType<typeof sharing>>) {
    const { taskId, put } = s;
    const following = Object.entries(await s.again());
    for (const [, peer] of following) {
      peer.send({ t: "follow", stream: "task", taskId });
      await until(peer, (frame) => frame.t === "task.snapshot");
    }
    const open = async (fileId: string) => {
      const opened = [];
      for (const [who, peer] of following) {
        const read = await request(peer, "read", "task.file", { taskId, fileId });
        if (read.ok) opened.push(who);
        else expect(read.reason).toBe("That file is not in the task.");
      }
      return opened;
    };
    const of = async (by: Peer) => {
      const fileId = await put(by);
      const told: string[] = [];
      let after = 0;
      const tell = async (into: string[], who: string, peer: Peer) => {
        const puts = (frame: Frame) =>
          ((frame.events as Frame[] | undefined) ?? []).filter(({ kind }) => kind === "file.put");
        const event = puts(await until(peer, (frame) => puts(frame).length > 0)).at(-1)!;
        after = Number(event.sequence) - 1;
        const payload = event.payload as Frame;
        if ("file" in payload)
          expect(payload.file).toMatchObject({ id: fileId, name: "plan.txt", size: 4 });
        else expect(payload).toEqual({});
        if ("file" in payload) into.push(who);
      };
      for (const [who, peer] of following) await tell(told, who, peer);
      // And the same when a follow is caught up with it.
      const caught: string[] = [];
      for (const [who, peer] of following) {
        peer.send({ t: "unfollow", stream: "task", taskId });
        peer.send({ t: "follow", stream: "task", taskId, after });
        await tell(caught, who, peer);
      }
      return { fileId, told, caught, opened: await open(fileId) };
    };
    return { of, open };
  }

  it("#3617: a file that waits to be sent is told of and opened on its person's devices alone, and one of nobody's by everyone but Members", async () => {
    const s = await sharing();
    const { of, open } = await waiting(s);
    const { sam, kit, me, nobody, taskId, theirs } = s;
    for (const [by, who] of [
      [sam, ["sam"]],
      [kit, ["kit"]],
      [me, ["me"]],
      [nobody, ["kit", "nobody", "me"]],
    ] as const) {
      const { told, caught, opened } = await of(by);
      expect([caught, opened]).toEqual([who, who]);
      // Nobody's is there from before the team, when each device was told of it as it came.
      expect(told).toEqual(by === nobody ? ["sam", "kit", "nobody", "me"] : who);
    }
    const { fileId } = await of(sam);
    // No chat read whole names it.
    for (const peer of [kit, me])
      expect(JSON.stringify(await snapshotOf(peer, taskId))).not.toContain("plan.txt");
    // Sent, it is everyone's to open; taken back by Kit, it is Kit's alone again.
    const sent = { taskId, text: "Here", files: [fileId] };
    const { made } = await theirs(sam, () => request(sam, "command", "message.send", sent));
    expect(await open(fileId)).toEqual(["sam", "kit", "nobody", "me"]);
    const messageId = (made as string[])[0];
    me.send({ t: "follow", stream: "task", taskId });
    await until(me, (frame) => frame.t === "task.snapshot");
    await theirs(kit, () => request(kit, "command", "queued.take-back", { messageId }));
    const returned = (frame: Frame) =>
      ((frame.events as Frame[] | undefined) ?? []).filter(({ kind }) => kind === "files.returned");
    const back = returned(await until(me, (frame) => returned(frame).length > 0));
    expect(back.map(({ payload }) => payload)).toEqual([{ messageId }]);
    expect(await open(fileId)).toEqual(["kit"]);
  });

  it("#3617: with no team, everyone following a chat is told of a file that waits there, and can open it", async () => {
    const s = await sharing(false);
    const { of } = await waiting(s);
    const all = ["sam", "kit", "nobody", "me"];
    for (const by of [s.sam, s.me]) expect(await of(by)).toMatchObject({ told: all, opened: all });
  });

  it("#3617: a Member takes off only a retry of their own message while it waits, and anyone stops one that runs", async () => {
    const e = engine();
    const { sam, kit } = await apps(e);
    /** A run of `from`'s words that stopped on a limit, its retry set, and queued once `due`. */
    const retrying = (from: From, due: boolean) => {
      const { turnId } = e.working(e.ada, from);
      const limit = { failureKind: "usage-limit", failureMessage: "Limit.", resetsAt: 9e12 };
      e.commit("turn.end", { turnId, status: "failed", ...limit });
      e.commit("turn.retry.schedule", { turnId });
      if (due) e.commit("turn.retry", { turnId });
      const retryTurnId = e.record.view((state) => state.retryOf(turnId))!.retryTurnId;
      expect(retryTurnId !== null).toBe(due);
      return { turnId, ...(retryTurnId !== null && { retryTurnId }) };
    };
    const waits = (turnId: string) =>
      e.record.view((state) => {
        const { messageId } = state.turn(turnId)!;
        return state.pendingRetries({ messageId }).length === 1;
      });
    type Asked = [kind: string, payload: Frame];
    /** Each way a waiting retry is taken off. */
    const ways = ({ turnId, retryTurnId }: { turnId: string; retryTurnId?: string }): Asked[] => [
      ["turn.retry.cancel", { turnId, ...(retryTurnId && { retryTurnId }) }],
      ["turn.stop", { turnId }],
      ...(retryTurnId ? [["turn.stop", { turnId: retryTurnId }] as Asked] : []),
    ];
    for (const due of [false, true])
      for (const way of due ? [0, 1, 2] : [0, 1]) {
        const theirs = retrying(OWNERS, due);
        const [kind, payload] = ways(theirs)[way]!;
        expect(await request(sam, "command", kind, payload)).toMatchObject(
          only("change this message"),
        );
        expect(waits(theirs.turnId)).toBe(true);
        expect(await request(kit, "command", kind, payload)).toMatchObject({ ok: true });
        expect(waits(theirs.turnId)).toBe(false);
        const own = retrying(MEMBERS, due);
        const [, mine] = ways(own)[way]!;
        expect(await request(sam, "command", kind, mine)).toMatchObject({ ok: true });
        expect(waits(own.turnId)).toBe(false);
      }
    const { turnId, retryTurnId } = retrying(OWNERS, true);
    e.begin(retryTurnId!);
    // Its cancel is refused as for anyone, and its Stop is taken, with the line.
    expect(
      await request(sam, "command", "turn.retry.cancel", { turnId, retryTurnId }),
    ).toMatchObject({ reason: "That retry has started. Stop it instead." });
    const stop = { turnId: retryTurnId };
    expect(await request(sam, "command", "turn.stop", stop)).toMatchObject({ ok: true });
    const taskId = e.record.view((state) => state.turn(turnId))!.taskId;
    expect((await snapshotOf(sam, taskId)).messages.at(-1)).toMatchObject({
      text: "sam stopped this.",
    });
  });

  it("#3617: with no team, anyone sends and removes any file that isn't sent yet", async () => {
    const { taskId, put, drop, sam, kit, me } = await sharing(false);
    for (const [by, from] of [
      [sam, me],
      [me, sam],
      [kit, sam],
    ] as const) {
      expect(await drop(by, await put(from))).toMatchObject({ ok: true });
      const payload = { taskId, text: "Here", files: [await put(from)] };
      expect(await request(by, "command", "message.send", payload)).toMatchObject({ ok: true });
    }
  });

  const nextSent = async (peer: Peer) => {
    for (;;) {
      const { events } = await until(peer, (frame) => frame.t === "task.events");
      const sent = (events as { kind: string; payload: Frame }[])
        .filter(({ kind }) => kind === "message.sent")
        .map(({ payload }) => payload);
      if (sent.length) return sent;
    }
  };

  it("#5961: only the writer sees a direct instruction live, on catch-up and in history", async () => {
    const e = engine();
    const { sam, me } = await apps(e);
    const { made } = e.commit("task.create", { botId: e.ada, text: "Plan" }, MEMBERS).receipt;
    const [taskId, first, turnId] = made as [string, string, string];
    const follow = { t: "follow", stream: "task", taskId };
    for (const peer of [sam, me]) {
      peer.send(follow);
      const { messages } = await until(peer, (frame) => frame.t === "task.snapshot");
      expect((messages as Frame[])[0]!.directInstruction).toBe(peer === sam ? true : undefined);
    }
    e.begin(turnId);
    const steer = e.send(taskId, MEMBERS).messageId;
    for (const peer of [sam, me]) {
      const mark = peer === sam ? true : undefined;
      const [live] = await nextSent(peer);
      expect(live).toMatchObject({ messageId: steer, status: "steered" });
      expect(live!.directInstruction).toBe(mark);
      peer.send({ ...follow, after: 0 });
      const caught = await nextSent(peer);
      expect(caught.map((m) => [m.messageId, m.directInstruction])).toEqual([
        [first, mark],
        [steer, mark],
      ]);
      const { value } = await request(peer, "read", "task.history", {
        taskId,
        before: steer,
        limit: 1,
      });
      expect(
        (value as { messages: Frame[] }).messages.map((m) => [m.id, m.directInstruction]),
      ).toEqual([[first, mark]]);
    }
  });

  it("#5913: unmarking a phone paired after the team began sends it no more history", async () => {
    const e = engine();
    addPerson(e.db);
    const credential = addDevice(e.record, e.db, null, DEVICES, true, 2);
    const { port } = await serve(e.record);
    const me = await owner(port);
    const { taskId, turnId } = e.working(e.ada, OWNERS);
    e.end(turnId);
    e.send(taskId, OWNERS);
    const { peer } = await welcomed(port, { credential });
    peer.send({ t: "follow", stream: "task", taskId, limit: 1 });
    const before = await until(peer, (frame) => frame.t === "task.snapshot");
    expect(before.messages).toHaveLength(1);
    const count = peer.texts.length;
    await markOwn(me, peer, e.record.deviceRows().all()[0]!.id, false);
    await peer.closed;
    expect(peer.texts.slice(count).some((line) => JSON.parse(line).t === "task.snapshot")).toBe(
      false,
    );
  });

  it("#5961: unmarking a device refreshes its open chat without dropping older pages", async () => {
    const e = engine();
    const { port } = await serve(e.record);
    const me = await owner(port);
    const made = await request(me, "call", "device.code.create", {});
    const { code } = made.value as { code: string };
    const { peer, id } = await welcomed(port, { pair: { code, name: "Phone" } });
    await markOwn(me, peer, id!);
    const { taskId } = e.working(e.ada, OWNERS);
    peer.send({ t: "follow", stream: "task", taskId });
    const before = await until(peer, (frame) => frame.t === "task.snapshot");
    expect(before.messages).toMatchObject([{ directInstruction: true }]);

    const from = peer.texts.length;
    await markOwn(me, peer, id!, false);
    await peer.call("device.owner.get");
    const sent = peer.texts.slice(from).map((text) => JSON.parse(text) as Frame);
    const after = sent.find((frame) => frame.t === "task.snapshot" && frame.taskId === taskId);
    expect(after?.messages).toMatchObject([{ text: "Hello" }]);
    expect((after!.messages as Frame[])[0]).not.toHaveProperty("directInstruction");
    expect(after?.upToDate).toBe(true);
  });

  it("#5913: draining an open chat does not make a quiet device active again", async () => {
    const e = engine();
    const clock = manualClock();
    const credential = deviceOf(e, null, DEVICES, true);
    const { taskId } = e.working(e.ada, OWNERS);
    let line: WebSocket | undefined;
    let blocked = true;
    const { port } = await serve(e.record, {
      clock,
      bufferedAmount(socket) {
        line ??= socket;
        return blocked && socket === line ? 1024 * 1024 : 0;
      },
    });
    const { peer } = await welcomed(port, { credential });
    clock.jump(1_000);
    peer.send({ t: "follow", stream: "task", taskId });
    await once(line!, "message");
    const opened = clock.now();
    clock.jump(60_000);
    blocked = false;
    (line as unknown as { _socket: Socket })._socket.emit("drain");
    expect(await peer.next()).toMatchObject({ t: "task.snapshot", taskId });
    const me = await owner(port);
    expect((await request(me, "read", "devices.list", {})).value).toMatchObject([
      { activeAt: opened },
    ]);
  });

  it.each([
    ["the owner unmarks the device", true],
    ["the first teammate joins", false],
  ])("#5913: a slow device discards queued history when %s", async (_, marked) => {
    const e = engine();
    const credential = deviceOf(e, null, DEVICES, marked);
    const { taskId, ask } = asking(e);
    const { messageId: before } = e.send(taskId, OWNERS);
    const prompt = "Read calendar: Example";
    ask("approval", { prompt });
    let line: WebSocket | undefined;
    let blocked = false;
    const { port } = await serve(e.record, {
      bufferedAmount(socket) {
        line ??= socket;
        return blocked && socket === line ? 1024 * 1024 : 0;
      },
    });
    const { peer } = await welcomed(port, { credential });
    const history = (app: Peer) => request(app, "read", "task.history", { taskId, before });
    expect(await history(peer)).toMatchObject({ value: { requests: [{ prompt }] } });
    blocked = true;
    peer.send({ t: "follow", stream: "task", taskId });
    await once(line!, "message");
    const page = history(peer).catch(() => undefined);
    await once(line!, "message");
    if (marked) await markOwn(await owner(port), peer, e.record.deviceRows().all()[0]!.id, false);
    else e.commit("person.join", { personId: "sam", name: "Sam", role: "member" });
    blocked = false;
    (line as unknown as { _socket: Socket })._socket.emit("drain");
    expect(await page).toBeUndefined();
    expect(await peer.closed).toBe(1006);

    const again = await welcomed(port, { credential });
    const { value } = await history(again.peer);
    const { messages, requests } = value as { messages: Frame[]; requests: Frame[] };
    expect(messages[0]).not.toHaveProperty("directInstruction");
    if (!marked) expect(requests[0]!.prompt).not.toContain(prompt);
  });

  it("#5961: an old answer without its question and both copies of a handoff are never direct instructions", async () => {
    const e = engine();
    const { me } = await apps(e, false);
    const { taskId, turnId, messageId } = e.working(e.ada, OWNERS);
    const question = {
      turnId,
      requestId: "which",
      kind: "question",
      prompt: "Which?",
      options: [],
      status: "open",
    };
    e.commit("turn.request", question);
    const answer = e.commit(
      "request.answer",
      { turnId, requestId: question.requestId, answer: { text: "Friday" } },
      OWNERS,
    );
    // Before schema 48 neither the row nor the event identified the question.
    e.db
      .prepare("UPDATE messages SET answers_json = NULL WHERE id = ?")
      .run(answer.receipt.made[0]!);
    e.db
      .prepare(
        "UPDATE events SET payload_json = json_remove(payload_json, '$.answers') WHERE command_id = ? AND kind = 'message.sent'",
      )
      .run(answer.receipt.commandId);
    const hand = e.commit("task.handTo", { taskId, botId: e.bo, text: "Friday" }, OWNERS);
    const other = hand.events.find(({ kind }) => kind === "task.created")!.taskId!;
    me.send({ t: "follow", stream: "task", taskId, after: 0 });
    const sent = await nextSent(me);
    const here = (await snapshotOf(me, taskId)).messages;
    const there = (await snapshotOf(me, other)).messages;
    expect(here[1]).toMatchObject({ commandId: answer.receipt.commandId, text: "Friday" });
    expect(there[0]).toMatchObject({ commandId: hand.receipt.commandId, text: "Friday" });
    expect(here[1]).not.toHaveProperty("answers");
    expect(there[0]).not.toHaveProperty("handedTo");
    expect(sent[1]).toMatchObject({ byClient: true, text: "Friday" });
    expect(sent[1]).not.toHaveProperty("answers");
    expect(sent.map((m) => m.directInstruction)).toEqual([true, undefined, undefined]);
    expect([...here, ...there].filter((m) => m.directInstruction).map((m) => m.id)).toEqual([
      messageId,
    ]);
  });

  it("#5961: after pruning only a known writer and an exact accepted receipt prove a direct instruction", async () => {
    const e = engine();
    const { me, nobody } = await apps(e, false);
    const taskId = e.chat(e.ada, OWNERS);
    const send = (text: string, from = OWNERS) =>
      e.commit("message.send", { taskId, text }, from).receipt;
    const kept = send("Kept");
    send("Unmarked", PHONES);
    const empty = send("Before made ids");
    const wrong = send("Wrong message");
    const refused = send("Refused");
    const { made } = e.commit("call.start", { taskId, speech: "local" }, OWNERS).receipt;
    e.commit("message.send", { taskId, text: "Spoken", call: { id: made[0] } }, OWNERS);
    expect(e.record.prune(Date.now() + EVENT_RETENTION_MS + 1)).toBeGreaterThan(0);
    const replace = e.db.prepare("UPDATE receipts SET made_json = ? WHERE command_id = ?");
    replace.run("[]", empty.commandId);
    replace.run(JSON.stringify(kept.made), wrong.commandId);
    e.db
      .prepare("UPDATE receipts SET status = 'refused' WHERE command_id = ?")
      .run(refused.commandId);
    const marked = async (peer: Peer) =>
      (await snapshotOf(peer, taskId)).messages
        .filter((m) => m.directInstruction)
        .map((m) => m.text);
    expect(await marked(me)).toEqual(["Kept", "Spoken"]);
    expect(await marked(nobody)).toEqual([]);
  });

  it("#3617: each app is told whose each message is, as it comes and when the chat is read", async () => {
    const e = engine();
    const { sam, kit, me } = await apps(e);
    const taskId = e.chat(e.ada, OWNERS);
    sam.send({ t: "follow", stream: "task", taskId });
    await until(sam, (frame) => frame.t === "task.snapshot");
    const ids = [OWNERS, MANAGERS, MEMBERS, PHONES].map((from) => e.send(taskId, from).messageId);
    const live = new Map<unknown, unknown>();
    while (live.size < ids.length) {
      const { events } = await until(sam, (frame) => frame.t === "task.events");
      for (const { kind, payload } of events as { kind: string; payload: Frame }[])
        if (kind === "message.sent") live.set(payload.messageId, payload.from);
    }
    // One from a device nobody marked is nobody known to each of them.
    const unknown = { unknown: true };
    const sams = [{ owner: true }, { name: "kit" }, { name: "sam", you: true }, unknown];
    expect(ids.map((id) => live.get(id))).toEqual(sams);
    const read = async (peer: Peer) => {
      const { messages } = await snapshotOf(peer, taskId);
      return ids.map((id) => messages.find((each) => each.id === id)!.from);
    };
    sam.send({ t: "unfollow", stream: "task", taskId });
    expect(await read(sam)).toEqual(sams);
    expect(await read(kit)).toEqual([
      sams[0],
      { name: "kit", you: true },
      { name: "sam" },
      unknown,
    ]);
    const mine = await read(me);
    expect([mine[0], mine[3]]).toEqual([{ owner: true, you: true }, unknown]);
    const { value } = await request(sam, "read", "task.history", { taskId, before: ids[2] });
    expect((value as { messages: Frame[] }).messages.map(({ from }) => from)).toEqual(
      sams.slice(0, 2),
    );
    // One with no person from before the team began is the owner's.
    e.db.exec("UPDATE people SET added_at = 1000000");
    expect((await read(kit))[3]).toEqual({ owner: true });
    // With nobody else there any more it can only be this person's.
    e.db.exec("UPDATE people SET added_at = 0, removed_at = 5");
    expect((await read(me))[3]).toBeUndefined();
  });

  it("#8812: each app is told which messages it can't have sent again at a plan's reset, as they come and when it opens the chat", async () => {
    const e = engine();
    const { kit, me } = await apps(e);
    const taskId = e.chat(e.ada, OWNERS);
    const read = async (peer: Peer) =>
      (await snapshotOf(peer, taskId)).messages.map((each) => each.notAtReset);
    await read(me);
    for (const from of [OWNERS, PHONES]) e.send(taskId, from);
    const came: unknown[] = [];
    while (came.length < 2) {
      const { events } = await until(me, (frame) => frame.t === "task.events");
      for (const { kind, payload } of events as { kind: string; payload: Frame }[])
        if (kind === "message.sent") came.push(payload.notAtReset);
    }
    expect(came).toEqual([undefined, true]);
    me.send({ t: "unfollow", stream: "task", taskId });
    expect(await read(me)).toEqual([undefined, true]);
    expect(await read(kit)).toEqual([true, true]);
  });

  it("#3617: a search tells each app who sent each message it finds", async () => {
    const e = engine();
    const { sam, me } = await apps(e);
    const taskId = e.chat(e.ada, OWNERS);
    const ids = [OWNERS, MEMBERS, PHONES].map((from) => e.send(taskId, from).messageId);
    const found = async (peer: Peer) => {
      const { value } = await request(peer, "read", "messages.search", { text: "Hello" });
      const { hits } = value as { hits: Frame[] };
      return ids.map((id) => hits.find((each) => each.messageId === id)!.from);
    };
    const unknown = { unknown: true };
    expect(await found(sam)).toEqual([{ owner: true }, { name: "sam", you: true }, unknown]);
    expect(await found(me)).toEqual([{ owner: true, you: true }, { name: "sam" }, unknown]);
  });

  it("#3617: a Member is told that they can't make a bot, and nobody else is", async () => {
    const e = engine();
    const { sam, kit, me } = await apps(e);
    const told = async (peer: Peer) => (await shellOf(peer)).cantMakeBots;
    expect([await told(sam), await told(kit), await told(me)]).toEqual([
      true,
      undefined,
      undefined,
    ]);
  });

  it("#3617: anyone stops any run, and the chat says who did, once", async () => {
    const e = engine();
    const { sam, kit, me, nobody } = await apps(e);
    const stopped = async (peer: Peer, from: From) => {
      const { taskId, turnId } = e.working(e.ada, from);
      for (const _ of [1, 2])
        expect(await request(peer, "command", "turn.stop", { turnId })).toMatchObject({ ok: true });
      const { messages } = await snapshotOf(me, taskId);
      return messages.flatMap(({ role, text, line }) =>
        role === "system"
          ? [[text, { ...(line as Frame), turnId: (line as Frame).turnId === turnId }]]
          : [],
      );
    };
    const line = { kind: "run-stopped", turnId: true };
    expect(await stopped(sam, OWNERS)).toEqual([["sam stopped this.", { ...line, name: "sam" }]]);
    expect(await stopped(kit, MEMBERS)).toEqual([["kit stopped this.", { ...line, name: "kit" }]]);
    expect(await stopped(me, MEMBERS)).toEqual([
      ["The owner stopped this.", { ...line, owner: true, you: true }],
    ]);
    expect(await stopped(nobody, OWNERS)).toEqual([]);
    // One person again: only they can have stopped it.
    e.db.exec("UPDATE people SET removed_at = 5");
    expect(await stopped(me, OWNERS)).toEqual([]);
  });

  it("#3617: a stopped run says to its stopper's own devices alone that it was them, live, read again and on an older page, in a bot team's chat too", async () => {
    const e = engine();
    const { sam, kit, me, nobody } = await apps(e);
    const all = { sam, kit, me, nobody };
    const members = [e.ada, e.bo].map((botId) => ({ botId, role: "Plans" }));
    const team = { name: "Trips", leadBotId: e.ada, route: "lead", members };
    const teamId = e.commit("botTeam.create", team).receipt.made[0]!;
    const inTeam = () => {
      const taskId = String(e.commit("botTeam.chat", { teamId }, OWNERS).events[0]?.taskId);
      return e.send(taskId, OWNERS);
    };
    const yours = async (read: (peer: Peer) => Promise<Frame[]>) => {
      const told: Record<string, unknown> = {};
      for (const [who, peer] of Object.entries(all)) {
        const lines = (await read(peer)).flatMap(({ line }) => (line ? [line as Frame] : []));
        expect(lines, who).toHaveLength(1);
        told[who] = lines[0]!.you;
      }
      return told;
    };
    const none = { sam: undefined, kit: undefined, me: undefined, nobody: undefined };
    for (const [stopper, peer, said] of [
      ["sam", sam, "sam stopped this."],
      ["me", me, "The owner stopped this."],
    ] as const)
      for (const [kind, { taskId, turnId }] of [
        ["turn.stop", e.working(e.ada, OWNERS)],
        ["botTeam.stop", inTeam()],
      ] as const) {
        const own = { ...none, [stopper]: true };
        for (const each of Object.values(all)) {
          each.send({ t: "follow", stream: "task", taskId });
          await until(each, (frame) => frame.t === "task.snapshot");
        }
        // Not waited for: the line comes to the stopper's own device before the answer does.
        peer.send({ t: "command", id: `stop-${taskId}`, kind, payload: { taskId, turnId } });
        const live = await yours(async (each) => {
          for (;;) {
            const { events } = await until(each, (frame) => frame.t === "task.events");
            const lines = (events as { kind: string; payload: Frame }[]).filter(
              ({ payload }) => (payload.line as Frame | undefined)?.kind === "run-stopped",
            );
            if (lines.length > 0) {
              // Whose it is goes by the engine's own record, which no app is sent.
              expect(lines[0]!.payload).not.toHaveProperty("speaker");
              return lines.map(({ payload }) => payload);
            }
          }
        });
        expect(live, kind).toEqual(own);
        for (const each of Object.values(all)) each.send({ t: "unfollow", stream: "task", taskId });
        expect(await yours(async (each) => (await snapshotOf(each, taskId)).messages)).toEqual(own);
        // What the chat and its bot have is one text for everyone.
        const { messages } = await snapshotOf(sam, taskId);
        expect(messages.filter(({ role }) => role === "system").map(({ text }) => text)).toEqual([
          said,
        ]);
        const { messageId: before } = e.send(taskId, OWNERS);
        const older = await yours(async (each) => {
          const { value } = await request(each, "read", "task.history", { taskId, before });
          return (value as { messages: Frame[] }).messages;
        });
        expect(older).toEqual(own);
        // A name can change, and another person can have it later.
        if (stopper !== "sam") continue;
        e.db.exec("UPDATE people SET name = 'robin' WHERE name = 'sam'");
        e.db.exec("UPDATE people SET name = 'sam' WHERE name = 'kit'");
        expect(await yours(async (each) => (await snapshotOf(each, taskId)).messages)).toEqual(own);
        e.db.exec("UPDATE people SET name = 'kit' WHERE name = 'sam'");
        e.db.exec("UPDATE people SET name = 'sam' WHERE name = 'robin'");
      }
  });

  it("#6218: a Stop of a run that waits again keeps its message and says who stopped it, and a Member's is refused on someone else's", async () => {
    const e = engine();
    const { sam, kit, me } = await apps(e);
    const { taskId, turnId } = e.working(e.ada, OWNERS);
    e.commit("turn.requeue", { turnId });
    const before = await snapshotOf(me, taskId);
    expect(before.turns).toMatchObject([{ id: turnId, status: "queued" }]);
    expect(await request(sam, "command", "turn.stop", { turnId })).toMatchObject(
      only("change this message"),
    );
    expect(await snapshotOf(me, taskId)).toMatchObject({
      turns: [{ id: turnId, status: "queued" }],
      messages: before.messages.map(({ id }) => ({ id })),
    });
    for (const _ of [1, 2])
      expect(await request(kit, "command", "turn.stop", { turnId })).toMatchObject({ ok: true });
    const { turns, messages } = await snapshotOf(me, taskId);
    expect(turns).toMatchObject([{ id: turnId, status: "stopped" }]);
    expect(messages.map(({ id }) => id).slice(0, -1)).toEqual(before.messages.map(({ id }) => id));
    expect(messages.at(-1)).toMatchObject({ role: "system", text: "kit stopped this." });
  });

  it("#8693: a Stop of a bot team's chat whose run waits again says once who stopped it, and a Member's is refused on someone else's message", async () => {
    const e = engine();
    const { sam, kit, me } = await apps(e);
    const members = [e.ada, e.bo].map((botId) => ({ botId, role: "Plans" }));
    const team = { name: "Trips", leadBotId: e.ada, route: "lead", members };
    const teamId = e.commit("botTeam.create", team).receipt.made[0]!;
    const again = (from: From) => {
      const chat = String(e.commit("botTeam.chat", { teamId }, OWNERS).events[0]?.taskId);
      const { messageId, turnId } = e.send(chat, from);
      e.commit("turn.requeue", { turnId });
      return { chat, messageId, turnId };
    };
    const stop = (peer: Peer, taskId: string) =>
      request(peer, "command", "botTeam.stop", { taskId });
    const owners = again(OWNERS);
    expect(await stop(sam, owners.chat)).toMatchObject(only("change this message"));
    expect((await snapshotOf(me, owners.chat)).turns).toMatchObject([{ status: "queued" }]);
    const own = again(MEMBERS);
    for (const [peer, name, { chat, messageId, turnId }] of [
      [kit, "kit", owners],
      [sam, "sam", own],
    ] as const) {
      expect(await stop(peer, chat)).toMatchObject({ ok: true });
      expect(await stop(me, chat)).toMatchObject({ ok: true });
      const { turns, messages } = await snapshotOf(me, chat);
      expect(turns).toMatchObject([{ id: turnId, status: "stopped" }]);
      expect(messages).toMatchObject([
        { id: messageId, role: "person" },
        { role: "system", text: `${name} stopped this.` },
      ]);
    }
  });

  it("#3617: a Stop of a run its time limit was stopping already says who stopped it, once, in a bot team's chat too", async () => {
    const e = engine();
    const { sam, me } = await apps(e);
    const lines = async (taskId: string) =>
      (await snapshotOf(me, taskId)).messages.flatMap(({ role, text }) =>
        role === "system" ? [text] : [],
      );
    const plain = e.working(e.ada, OWNERS);
    const members = [e.ada, e.bo].map((botId) => ({ botId, role: "Plans" }));
    const team = { name: "Trips", leadBotId: e.ada, route: "lead", members };
    const teamId = e.commit("botTeam.create", team).receipt.made[0]!;
    const chat = String(e.commit("botTeam.chat", { teamId }, OWNERS).events[0]?.taskId);
    const inTeam = e.send(chat, OWNERS);
    for (const [kind, { taskId, turnId }] of [
      ["turn.stop", plain],
      ["botTeam.stop", inTeam],
    ] as const) {
      e.commit("turn.limit", { turnId });
      expect(await lines(taskId), kind).toEqual([]);
      for (const _ of [1, 2])
        expect(await request(sam, "command", kind, { taskId, turnId })).toMatchObject({ ok: true });
      expect(await lines(taskId), kind).toEqual(["sam stopped this."]);
    }
  });

  it("#3617: anyone stops a bot team's chat, which says who did, but a Member no retry of someone else's message that waits there", async () => {
    const e = engine();
    const { sam, kit, me } = await apps(e);
    const members = [e.ada, e.bo].map((botId) => ({ botId, role: "Plans" }));
    const team = { name: "Trips", leadBotId: e.ada, route: "lead", members };
    const teamId = e.commit("botTeam.create", team).receipt.made[0]!;
    const opens = (from: From, of = teamId) => {
      const taskId = String(e.commit("botTeam.chat", { teamId: of }, from).events[0]?.taskId);
      return e.send(taskId, from);
    };
    const stop = (peer: Peer, taskId: string) =>
      request(peer, "command", "botTeam.stop", { taskId });
    const lines = async (taskId: string) =>
      (await snapshotOf(me, taskId)).messages.flatMap(({ role, text }) =>
        role === "system" ? [text] : [],
      );
    // The run and the one it asked for, once each: one line.
    const first = opens(OWNERS);
    e.ask(first, e.bo);
    for (const _ of [1, 2]) expect(await stop(sam, first.taskId)).toMatchObject({ ok: true });
    expect(await lines(first.taskId)).toEqual(["sam stopped this."]);
    // An open chat records the request before the run ends.
    const open = { ...team, name: "Weekend", route: "open" };
    const { taskId: read } = opens(OWNERS, e.commit("botTeam.create", open).receipt.made[0]!);
    expect(await stop(sam, read)).toMatchObject({ ok: true });
    expect(await lines(read)).toEqual([
      "sam stopped this.",
      "Everyone at work in this chat was asked to stop.",
    ]);

    const limited = (from: From) => {
      const { taskId, turnId } = opens(from);
      const limit = { failureKind: "usage-limit", failureMessage: "Limit.", resetsAt: 9e12 };
      e.commit("turn.end", { turnId, status: "failed", ...limit });
      e.commit("turn.retry.schedule", { turnId });
      return taskId;
    };
    const waits = (taskId: string) => e.record.view((state) => state.pendingRetries({ taskId }));
    const owners = limited(OWNERS);
    expect(await stop(sam, owners)).toMatchObject(only("change this message"));
    expect(waits(owners)).toHaveLength(1);
    expect(await stop(kit, owners)).toMatchObject({ ok: true });
    const own = limited(MEMBERS);
    expect(await stop(sam, own)).toMatchObject({ ok: true });
    for (const taskId of [owners, own]) {
      expect(waits(taskId)).toEqual([]);
      // Nothing ran, so nothing was stopped.
      expect(await lines(taskId)).toEqual([]);
    }
  });

  it.each([
    ["waits to run", false],
    ["waits to run again", true],
  ])(
    "#3617: a Member's Stop of a bot team's chat takes back only their own message handed on from it, while it %s",
    async (_, again) => {
      const e = engine();
      const { sam, kit } = await apps(e);
      const members = [e.ada, e.bo].map((botId) => ({ botId, role: "Plans" }));
      const team = { name: "Trips", leadBotId: e.ada, route: "lead", members };
      const teamId = e.commit("botTeam.create", team).receipt.made[0]!;
      /** `from`'s message handed on to Bo in a chat of the team's, where the lead runs. */
      const handed = (from: From) => {
        const chat = String(e.commit("botTeam.chat", { teamId }, OWNERS).events[0]?.taskId);
        const { turnId: lead } = e.send(chat, OWNERS);
        const to = { taskId: chat, botId: e.bo, text: "Check the lease" };
        const made = e.commit("task.handTo", to, from).events;
        const taskId = String(made.find(({ kind }) => kind === "task.created")!.taskId);
        const [turn] = e.record.snapshot(taskId).turns;
        if (again) {
          e.begin(turn!.id);
          const limit = { failureKind: "usage-limit", failureMessage: "Limit.", resetsAt: 9e12 };
          e.commit("turn.end", { turnId: turn!.id, status: "failed", ...limit });
          e.commit("turn.retry.schedule", { turnId: turn!.id });
        }
        return { chat, lead, taskId };
      };
      const waits = (taskId: string) =>
        e.record.view((state) =>
          again
            ? state.pendingRetries({ taskId }).length
            : state.activeTurns(taskId).filter(({ status }) => status === "queued").length,
        );
      const stopping = (turnId: string) =>
        e.record.view((state) => state.turn(turnId))!.stopRequested;
      const stop = (peer: Peer, taskId: string) =>
        request(peer, "command", "botTeam.stop", { taskId });

      const owners = handed(OWNERS);
      expect(await stop(sam, owners.chat)).toMatchObject(only("change this message"));
      expect([waits(owners.taskId), stopping(owners.lead)]).toEqual([1, false]);
      expect(await stop(kit, owners.chat)).toMatchObject({ ok: true });
      expect([waits(owners.taskId), stopping(owners.lead)]).toEqual([0, true]);

      const own = handed(MEMBERS);
      expect(waits(own.taskId)).toBe(1);
      expect(await stop(sam, own.chat)).toMatchObject({ ok: true });
      expect([waits(own.taskId), stopping(own.lead)]).toEqual([0, true]);
    },
  );

  it("#3617: a Member stops a bot team's chat while someone else's own work waits in a helper's task", async () => {
    const e = engine();
    const { sam } = await apps(e);
    const members = [e.ada, e.bo].map((botId) => ({ botId, role: "Plans" }));
    const team = { name: "Trips", leadBotId: e.ada, route: "lead", members };
    const teamId = e.commit("botTeam.create", team).receipt.made[0]!;
    const chat = String(e.commit("botTeam.chat", { teamId }, OWNERS).events[0]?.taskId);
    const lead = e.send(chat, OWNERS);
    const { taskId, turnId } = e.ask(lead, e.bo);
    e.end(turnId);
    // What the owner writes there themselves isn't the chat's, so the Stop leaves it.
    const text = { taskId, text: "Move it to noon" };
    const messageId = e.commit("message.send", text, OWNERS).receipt.made[0]!;
    expect(await request(sam, "command", "botTeam.stop", { taskId: chat })).toMatchObject({
      ok: true,
    });
    const turn = (id: string) => e.record.view((state) => state.turnOfMessage(id));
    expect(turn(messageId)?.status).toBe("queued");
    expect(turn(lead.messageId)?.stopRequested).toBe(true);
  });

  it("#3617: a message that came through Slack or Discord is nobody's own to change in the app", async () => {
    const e = engine();
    const { sam, me } = await apps(e);
    const { taskId, messageId } = e.send(e.chat(e.ada, MEMBERS), MEMBERS);
    const shown = async (peer: Peer) => {
      const { messages } = await snapshotOf(peer, taskId);
      const { from, cantChange } = messages.find(({ id }) => id === messageId)!;
      return { from, message: cantChange };
    };
    expect(await shown(sam)).toMatchObject({ from: { you: true }, message: undefined });
    e.db.prepare("UPDATE messages SET via = 'slack' WHERE id = ?").run(messageId);
    // It says whose account it came from, and is still not theirs to change.
    expect(await shown(sam)).toEqual({ from: { name: "sam", you: true }, message: true });
    expect(await shown(me)).toEqual({ from: { name: "sam" }, message: undefined });
    expect(await request(sam, "command", "message.delete", { messageId })).toMatchObject(
      only("change this message"),
    );
  });

  it("#4187: with a team, each app is told whose account a message from Slack or Discord came from, with no link left to it, also as a search finds it", async () => {
    const e = engine();
    const { sam, kit, me } = await apps(e);
    const came = (person: string, via: string) => {
      const said = { botId: e.ada, person, text: "Hello", via, waits: false };
      const { events } = e.commit("chat.message", said);
      return events.find(({ kind }) => kind === "message.sent")!;
    };
    const sent = [came(localPerson(e.db), "slack"), came("kit", "discord")];
    expect(e.db.prepare("SELECT count(*) AS n FROM chat_links").get()).toEqual({ n: 0 });
    const told = async (peer: Peer) => {
      const { value } = await request(peer, "read", "messages.search", { text: "Hello" });
      const { hits } = value as { hits: Frame[] };
      const shown = [];
      for (const { taskId, payload } of sent) {
        const { messages } = await snapshotOf(peer, taskId!);
        const { from, via } = messages.find(({ id }) => id === payload.messageId)!;
        const hit = hits.find(({ messageId }) => messageId === payload.messageId)!;
        expect({ from: hit.from, via: hit.via }).toEqual({ from, via });
        shown.push({ from, via });
      }
      return shown;
    };
    const as = (owner: Frame, kits: Frame) => [
      { from: owner, via: "slack" },
      { from: kits, via: "discord" },
    ];
    const [mine, kits] = [{ owner: true }, { name: "kit" }];
    expect(await told(me)).toEqual(as({ ...mine, you: true }, kits));
    expect(await told(kit)).toEqual(as(mine, { ...kits, you: true }));
    expect(await told(sam)).toEqual(as(mine, kits));
    // Someone who left the team is still who sent it.
    e.db.exec("UPDATE people SET removed_at = 5 WHERE id = 'kit'");
    expect(await told(me)).toEqual(as({ ...mine, you: true }, kits));
  });

  it("#3617: a Member's device reads a chat, and gets no usage in it, in its list or in the counts", async () => {
    const e = engine();
    const { sam, kit } = await apps(e);
    const { taskId, turnId } = e.working(e.ada, OWNERS);
    const limits = { windows: [{ id: "five_hour", usedPercent: 73 }] };
    e.commit("subscription.limits", { subscriptionId: "codex", limits });
    for (const peer of [sam, kit]) {
      peer.send({ t: "follow", stream: "task", taskId });
      await until(peer, (frame) => frame.t === "task.snapshot");
    }
    const tokens = { read: 424_242, reread: 0, written: 7 };
    e.commit("turn.end", {
      turnId,
      status: "failed",
      failureKind: "usage-limit",
      failureMessage: "The limit was reached.",
      resetsAt: 90_000_000,
      usage: [
        { conversation: null, of: "run", count: { tokens, cost: { amount: 31, unit: "USD" } } },
      ],
    });
    /** All an app is sent of it: as the run ends, on reading the chat, in its list and counts. */
    const told = async (peer: Peer) => {
      const live = await until(
        peer,
        ({ t, events }) =>
          t === "task.events" && (events as Frame[]).some(({ kind }) => kind === "turn.ended"),
      );
      const history = await request(peer, "read", "task.history", {
        taskId,
        before: (await snapshotOf(peer, taskId)).messages.at(-1)!.id,
      });
      const { subscriptions } = await shellOf(peer);
      return {
        chat: [live, await snapshotOf(peer, taskId), history],
        counts: await request(peer, "read", "work.counts", { since: 0, use: true }),
        limits: (subscriptions as Frame[]).find(({ id }) => id === "codex")!.limits,
      };
    };
    const sams = await told(sam);
    expect(sams.limits).toBeNull();
    expect(JSON.stringify(sams)).not.toMatch(/424242|"USD"|usedPercent/);
    // That the plan's limit stopped it, and when it can go on, is in the chat.
    expect((sams.chat[1] as unknown as { turns: Frame[] }).turns[0]).toMatchObject({
      failureKind: "usage-limit",
      resetsAt: 90_000_000,
    });
    const kits = await told(kit);
    expect(kits.limits).toMatchObject(limits);
    // What a run used is read with the counts: nobody is sent it with the chat.
    expect(JSON.stringify(kits.counts)).toMatch(/424242.*"USD"/);
    expect(JSON.stringify(kits.chat)).not.toMatch(/424242|"USD"/);
  });

  it("#3617: with no team, everyone changes any chat and message, and nothing is said of whose each is", async () => {
    const e = engine();
    const { sam, me } = await apps(e, false);
    const { taskId, turnId } = e.working(e.ada, OWNERS);
    const waits = { taskId: e.chat(e.ada, OWNERS), text: "Later" };
    const { made } = e.commit("message.send", waits, OWNERS).receipt;
    expect(await request(sam, "command", "queued.cancel", { messageId: made[0] })).toMatchObject({
      ok: true,
    });
    expect(await request(me, "command", "turn.stop", { turnId })).toMatchObject({ ok: true });
    expect(await request(sam, "command", "task.rename", { taskId, title: "Plans" })).toMatchObject({
      ok: true,
    });
    expect(await request(sam, "command", "task.main.new", { botId: e.ada })).toMatchObject({
      ok: true,
    });
    for (const peer of [sam, me]) {
      const found = await request(peer, "read", "messages.search", { text: "Hello" });
      expect((found.value as { hits: unknown[] }).hits).not.toEqual([]);
      const said = JSON.stringify([await shellOf(peer), await snapshotOf(peer, taskId), found]);
      expect(said).not.toMatch(
        /"(from|cantChange|cantDelete|cantStartMain|cantMakeBots)"|stopped this/,
      );
    }
  });

  it("#3617: with a team, devices and codes are the owner's, and so are this computer, its programs, subscriptions and settings; imports are the original owner's alone", async () => {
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
      ["command", "import.undo.bot"],
      ["command", "import.undo.task"],
      ["read", "import.homes"],
      ["read", "import.preview"],
      ["read", "import.result"],
      ["read", "import.started"],
      // One of the owner's own answers, which Claude Code kept in a bot's folder.
      ["call", "bot.kept-always.remove"],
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
      ["call", "computer.task.end"],
      ["call", "computer.level"],
      ["call", "computer.level.undo"],
      ["call", "computer.settings"],
      ["call", "computer.view"],
      ["call", "computer.control"],
      ["call", "computer.input"],
      ["command", "settings.set"],
    ] as const;
    // A bot, its routines and the lists stay a Manager's.
    const open = [
      ["read", "devices.list"],
      ["read", "machines.list"],
      ["call", "machine.models"],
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
        const words = [
          "Only the owner can do this.",
          unmarkedChanges(undefined),
          unmarkedWrites(undefined),
        ];
        if (bare ? reason === "not allowed" : words.includes(String(reason))) kinds.push(kind);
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
    // A device that is nobody's changes no bot and no routine either.
    const changes = open.filter(([t]) => t === "command");
    expect(await refused(peers.nobody)).toEqual(
      kinds([...people, ...imports, ...computer, ...changes]),
    );
    expect(await request(peers.nobody, "command", "settings.set", {})).toMatchObject({
      reason: unmarkedChanges(undefined),
    });
    expect(await refused(peers.marked)).toEqual([]);
    expect(await refused(await owner(server.port))).toEqual([]);
    // Only an app that may use this Mac is told it can.
    const told = async (credential: string) => {
      const peer = await connect(server.port);
      peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential });
      return (await peer.next()).macComputer;
    };
    expect(await told(tokens.manager)).toBeUndefined();
    expect(await told(tokens.nobody)).toBeUndefined();
    expect(await told(tokens.marked)).toBe(true);
  });

  it("#3617: with a team only the owner sets how long a reply may take, and everyone else's app is told that it can't", async () => {
    const e = engine();
    const tokens = {
      manager: deviceOf(e, "kit", DEVICES),
      member: deviceOf(e, "sam", DEVICES),
      second: deviceOf(e, "noor", DEVICES),
      nobody: deviceOf(e, null, DEVICES),
      marked: deviceOf(e, null, DEVICES, true),
    };
    const server = await serve(e.record);
    const peers: Record<string, Peer> = { owner: await owner(server.port) };
    for (const [who, credential] of Object.entries(tokens))
      peers[who] = (await welcomed(server.port, { credential })).peer;
    let minutes = 60;
    /** Who the limit is set for, each held to what their app was told and to what the record has. */
    const setBy = async () => {
      const able: string[] = [];
      for (const [who, peer] of Object.entries(peers)) {
        peer.send({ t: "follow", stream: "shell" });
        const shell = await until(peer, (frame) => frame.t === "shell");
        peer.send({ t: "unfollow", stream: "shell" });
        const before = e.record.view((state) => state.settings().turnLimitMinutes);
        expect(shell.settings, who).toEqual({ turnLimitMinutes: before });
        const asked = { turnLimitMinutes: ++minutes };
        const { ok } = await request(peer, "command", "settings.set", asked);
        // A device that is nobody's is told how to be marked as it asks.
        expect(shell.cantSetTurnLimit, who).toBe(ok || who === "nobody" ? undefined : true);
        expect(e.record.view((state) => state.settings().turnLimitMinutes)).toBe(
          ok === true ? minutes : before,
        );
        if (ok === true) able.push(who);
      }
      return able;
    };
    // With no team, any device that may change settings sets it.
    expect(await setBy()).toEqual(["owner", "manager", "member", "second", "nobody", "marked"]);
    addPerson(e.db, "kit", "manager");
    addPerson(e.db, "sam");
    addPerson(e.db, "noor", "owner");
    expect(await setBy()).toEqual(["owner", "second", "marked"]);
    // A new role counts on a connection already open.
    e.db.exec("UPDATE people SET role = 'owner' WHERE id = 'kit'");
    expect(await setBy()).toEqual(["owner", "manager", "second", "marked"]);
  });

  it("#3617: only an app that may watch this Mac is told which chat's bot has it, and a Manager's isn't", async () => {
    const e = engine();
    const taskId = e.chat(e.ada);
    const macSession = { task: () => taskId, seen: () => ({}), subscribe: () => () => {} };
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

  for (const [what, t, kind, another] of [
    ["an Owner moves this computer's bots to another engine", "call", "bots.move", true],
    ["the original owner undoes what a bot added", "command", "subscription.add.undo", false],
    ["the original owner undoes a setting a bot changed", "command", "setting.undo", false],
  ] as const) {
    it(`#3617: with a team, only ${what}, not a device nobody was given either`, async () => {
      const e = engine();
      const tokens = {
        kit: deviceOf(e, "kit", DEVICES),
        sam: deviceOf(e, "sam", DEVICES),
        noor: deviceOf(e, "noor", DEVICES),
        nobody: deviceOf(e, null, DEVICES),
        marked: deviceOf(e, null, DEVICES, true),
      };
      const server = await serve(e.record, {
        callers: { "bots.move": async () => ({ value: { moveId: "one" } }) },
      });
      const peers: [string, Peer][] = [["owner", await owner(server.port)]];
      for (const [who, credential] of Object.entries(tokens))
        peers.push([who, (await welcomed(server.port, { credential })).peer]);
      const refused = async () => {
        const who: Record<string, unknown> = {};
        for (const [name, peer] of peers) {
          const { reason } = await request(peer, t, kind, { addId: "none", changeId: "none" });
          if (reason === "not allowed" || reason === "Only the owner can do this.")
            who[name] = reason;
        }
        return who;
      };
      expect(await refused()).toEqual({});
      addPerson(e.db, "kit", "manager");
      addPerson(e.db);
      addPerson(e.db, "noor", "owner");
      const owners = "Only the owner can do this.";
      const others = another ? {} : { noor: owners };
      const expected = { kit: owners, sam: "not allowed", nobody: owners, ...others };
      expect(await refused()).toEqual(expected);
    });
  }

  it("#3617: with a team, only who may move this computer's bots is told that it joined another engine and what moves there, as it changes too", async () => {
    const e = engine();
    const tokens = {
      kit: deviceOf(e, "kit", DEVICES),
      sam: deviceOf(e, "sam", DEVICES),
      noor: deviceOf(e, "noor", DEVICES),
      nobody: deviceOf(e, null, DEVICES),
      marked: deviceOf(e, null, DEVICES, true),
      reader: deviceOf(e, null, ["read", "operate"]),
    };
    let changed = () => {};
    const work: ShellWork = { joined: true };
    const server = await serve(e.record, {
      ownWork: {
        shell: () => work,
        subscribe: (listener) => {
          changed = listener;
          return () => {};
        },
      },
    });
    const peers: [string, Peer][] = [["owner", await owner(server.port)]];
    for (const [who, credential] of Object.entries(tokens))
      peers.push([who, (await welcomed(server.port, { credential })).peer]);
    /** Who the next shell each is sent tells of it. */
    const told = async () => {
      const who: string[] = [];
      for (const [name, peer] of peers) {
        const shell = await until(peer, (frame) => frame.t === "shell");
        if ("work" in shell) who.push(name);
      }
      return who;
    };
    for (const [, peer] of peers) peer.send({ t: "follow", stream: "shell" });
    const all = ["owner", "kit", "sam", "noor", "nobody", "marked", "reader"];
    expect(await told()).toEqual(all);
    addPerson(e.db, "kit", "manager");
    addPerson(e.db);
    addPerson(e.db, "noor", "owner");
    changed();
    expect(await told()).toEqual(["owner", "noor", "marked"]);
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

  async function roleAfterLook(kind: "bot.relocate" | "bot.duplicate") {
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
    const move = {
      botId: e.ada,
      worksOn: "loft",
      ...(kind === "bot.duplicate"
        ? {
            name: "Copy",
            copySource: e.record.view((state) => {
              const { createdAt, botSequence } = state.bot(e.ada)!;
              return { createdAt, botSequence };
            }),
          }
        : { subscription: "codex" }),
    };
    const moved = request(peer, "command", kind, move);
    await looking.promise;
    e.db.prepare("UPDATE people SET role = 'member' WHERE id = 'noor'").run();
    looked.resolve();
    expect(await moved).toMatchObject({ ok: false, reason: "not allowed" });
  }

  it("#3617: a bot's move goes by the role its person has once the other computer has answered", () =>
    roleAfterLook("bot.relocate"));

  it("#6247: a remote copy checks the person's role again once the computer has answered", () =>
    roleAfterLook("bot.duplicate"));

  it("#3617: where this Mac isn't shared, only the owner's own app says no to its use, skipping its card too", async () => {
    const e = engine();
    const credential = deviceOf(e, "kit", DEVICES);
    addPerson(e.db, "kit", "manager");
    const { ask, skip } = asking(e);
    const server = await serve(e.record);
    const { peer: kit } = await welcomed(server.port, { credential });
    const me = await owner(server.port);
    const requestId = ask("approval", { action: { kind: "access", computer: "consent" } });
    expect(await skip(kit, requestId)).toMatchObject({ ok: false, reason: "not allowed" });
    expect(await skip(me, requestId)).toMatchObject({ ok: true });
  });

  it("#3617: the use of this Mac is the owner's to allow, never a device's nobody was given", async () => {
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
    for (const { ask, answer } of [mine, theirs]) {
      const requestId = ask("approval", consent);
      expect(await answer(nobody!, requestId, YES)).toMatchObject({
        ok: false,
        reason: unmarkedChanges(undefined),
      });
      expect(await answer(marked!, requestId, YES)).toMatchObject({ ok: true });
    }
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
    // Nor the yes for one run that a card with no team has: this one is that already (#6463).
    expect(answer(requestId, "allow_run", installs)).toBe("refused");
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

  it("#3617: a Member can't run a routine now, and a Manager can one of their own", async () => {
    const e = engine();
    const sams = deviceOf(e, "sam", DEVICES);
    const kits = deviceOf(e, "kit", DEVICES);
    const schedule = { kind: "once", at: 86_400_000 };
    const routine = { botId: e.ada, name: "Morning", text: "Plan", target: "new-task", schedule };
    const checkInId = e.commit("checkin.create", routine, OWNERS).receipt.made[0]!;
    const server = await serve(e.record);
    const sam = await welcomed(server.port, { credential: sams });
    const kit = await welcomed(server.port, { credential: kits });
    const run = (peer: Peer, of = checkInId) =>
      request(peer, "command", "checkin.run", { checkInId: of });
    // With no team, any device may.
    expect(await run(sam.peer)).toMatchObject({ ok: true });
    addPerson(e.db);
    addPerson(e.db, "kit", "manager");
    expect(await run(sam.peer)).toMatchObject({
      ok: false,
      reason: "Only a Manager or the owner can run a routine.",
    });
    const own = e.commit("checkin.create", { ...routine, name: "Noon" }, MANAGERS).receipt.made[0]!;
    expect(await run(kit.peer, own)).toMatchObject({ ok: true });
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

  it("#6504: usage from other agent kinds takes up neither bytes nor rows in an app's answer", async () => {
    const e = engine();
    const { port } = await serve(e.record);
    const legacy = await owner(port, null);
    const codex = await owner(port, ["codex"]);
    const now = Date.UTC(2026, 9, 29, 12);
    const read = async (peer: Peer) => {
      const answer = await request(peer, "read", "usage.buckets", {
        range: "24h",
        zone: "UTC",
        now,
        kinds: ["opencode", "kiro"],
      });
      expect(answer.ok).toBe(true);
      return answer.value as UsageBuckets;
    };
    const check = async () => {
      const both = await read(legacy);
      expect(both.rows.length).toBe(2);
      expect(both.cut).toBeUndefined();
      expect(both.rows.some((row) => row.agent === "claude")).toBe(true);
      const one = await read(codex);
      expect(one.rows.length).toBe(1);
      expect(one.rows[0]?.agent).toBe("codex");
      expect(one.rows[0]?.tokens.read).toBe(17);
      expect(one.cut).toBeUndefined();
    };
    // Enough newer groups to exceed the byte limit alone, then the row limit alone.
    e.db.exec(`INSERT INTO run_use (turn_id, ended_at, agent, reported, part, tokens_read)
      VALUES ('old', ${now - 3600000}, 'codex', 1, 0, 17), ('other', ${now}, 'claude', 1, 0, 1);
      WITH RECURSIVE groups(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM groups WHERE n<9990)
      INSERT INTO run_use (turn_id, ended_at, agent, bot_id, subscription_id,
        subscription_name, reported, part)
      SELECT n, ${now}, CASE n%2 WHEN 0 THEN 'opencode' ELSE 'kiro' END,
        printf('00000000-0000-4000-8000-%012d', n), '00000000-0000-4000-8000-000000000001',
        '${"界".repeat(60)}', 0, 0 FROM groups`);
    await check();
    e.db.exec(`UPDATE run_use SET subscription_name = NULL;
      WITH RECURSIVE groups(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM groups WHERE n<12)
      INSERT INTO run_use (turn_id, ended_at, agent, bot_id, reported, part)
      SELECT 'extra-' || n, ${now}, 'kiro', 'extra-' || n, 0, 0 FROM groups`);
    await check();
    const none = await read(await owner(port, []));
    expect(none.rows.length).toBe(0);
    expect(none.ran).toBe(true);
    expect(none.cut).toBeUndefined();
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
      // For Members, or a device of their own, which each asks beside its scope (`people.test.ts`).
      "people.list",
      "person.invite",
      "person.invite.cancel",
      "person.device.code",
      "bot.create",
      "bot.duplicate",
      "bot.created",
      "bot.rename",
      "bot.rename.undo",
      "bot.runs-on.undo",
      "bot.run-setting.undo",
      "bot.make.undo",
      "bot.update",
      "bot.picture",
      "bot.remove",
      "bot.restore",
      "bots.removed",
      "bot.purge",
      "checkin.create",
      "checkin.team.create",
      "checkin.team",
      "checkin.update",
      "checkin.enable",
      "checkin.disable",
      "checkin.skip",
      "checkin.keep",
      "checkin.confirmTeam",
      "checkin.remove",
      "checkin.restore",
      "checkin.line.undo",
      "checkin.created",
      // It offers nothing of a chat that isn't theirs (`who-writes.test.ts`).
      "checkin.files",
      "devices.list",
      "machines.list",
      "machine.models",
      "bot.file.write",
      // It answers everyone but the original owner that it can't be told (`kept-always.test.ts`).
      "bot.kept-always",
      "bot.memory.share",
      "bot.memory.unshare",
      "bot.memory.item",
      "bot.memory.edit",
      "bot.memory.remove",
      "bot.memory.put-back",
      "bot.memory.source",
      "bot.memory.restore",
      "bot.memory.revert",
      "bot.memory.add",
      "bot.memory.import",
      "bot.memory.undo-import",
      "bot.memory.write",
      "bot.reference.add",
      "bot.reference.remove",
      "bot.skill.add",
      "bot.skill.remove",
      "bot.skill.remove-checked",
      "bot.skill.undo",
      "bot.setting.undo",
      "botTeam.create",
      "botTeam.update",
      "botTeam.pause",
      "botTeam.remove",
      "botTeam.restore",
      "app.save",
      "app.save-page",
      "app.rename",
      "app.remove",
      "app.restore",
      "app.purge",
      "app.version.use",
      "app.version.setAside",
      "app.access.set",
      "library.share",
      "library.edit",
      "library.rename",
      "library.switch",
      "library.delete",
      "library.delete-checked",
      "library.restore",
      "library.undo",
    ];
    // A Manager's scopes reach these, and what answers them holds each to whose it is: the profile
    // to the original owner (`seesProfile`), Slack and Discord to an owner, or to whoever linked it.
    const heldThere = [
      "profile.memory.item",
      "profile.memory.edit",
      "profile.memory.remove",
      "profile.memory.put-back",
      "profile.memory.source",
      "profile.memory.add",
      "profile.memory.write",
      ...Object.keys(CALL_SCOPES).filter((kind) => kind.startsWith("serviceLinks.")),
    ];
    const members = [
      "app.write",
      "app.undo",
      "app.values.set",
      "app.opened",
      "app.pin",
      "task.create",
      "message.send",
      "message.settle",
      "task.handTo",
      "task.branch",
      "turn.stop",
      "turn.retry.cancel",
      "queued.cancel",
      "queued.send-now",
      "queued.send-with",
      "queued.take-back",
      "message.delete",
      "message.unlink",
      "message.react",
      "message.save",
      // Their own message alone, in a chat of theirs (`whose.ts`).
      "message.at-reset",
      "request.answer",
      "request.skip",
      "task.rename",
      "task.pin",
      "task.suggestions.dismiss",
      "task.mark",
      "task.archive",
      "task.restore",
      // Many chats at once: each has to be theirs, as one alone has.
      "tasks.archive",
      "tasks.restore",
      "task.model.set",
      "call.start",
      "call.settle",
      "call.end",
      "call.heard",
      "call.feedback",
      "task.files.file",
      "bot.workspace",
      "bot.workspace.file",
      "bot.workspace.search",
      "library.files",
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
      "app.get",
      "app.source",
      "app.records",
      "app.changes",
      "app.activity",
      "app.export",
      "apps.removed",
      "bot.files",
      "bot.file",
      "bot.memory",
      "bot.memory.change",
      "bot.memory.remembered",
      // These answer everyone but the owner with nothing, and do nothing (`bot-changes.test.ts`).
      "bot.changes",
      "bots.changers",
      "bots.deleted",
      "bots.deleted.said",
      "bot.references",
      "bot.references.check",
      "bot.reference",
      "task.context",
      "bot.picture",
      "tasks.missing",
      "tasks.archived",
      "messages.search",
      "task.waiting",
      "task.history",
      "task.handed",
      "task.exchange",
      "task.item",
      "task.file",
      "messages.saved",
      "checkins.list",
      "checkin.get",
      "checkin.removed",
      "checkin.runs",
      "checkin.runs.old",
      "checkin.teamRecovery",
      "checkin.nextTeam",
      "checkins.unread",
      "checkins.runs",
      "work.counts",
      "bot.runs",
      "help.check",
      "task.files",
      "bot.commands",
      "bot.skills.unused",
      "skills.inventory",
      "bot.skill",
      "library.skills",
      "library.skill",
      "library.history",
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
      "task.present",
      "agents.look",
      "device.activity.set",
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

  it("#3617: every tool a bot can call is named by whose words in the turn may lead to it", () => {
    // A new tool fails here until it is named. Each check of the words has tests of its own.
    const whose = {
      // The original owner's alone, and what each changes goes by what the run read as well.
      owner: [
        "make_widget",
        "update_widget",
        "add_subscription",
        "install_agent",
        "set_new_bots_start",
        "rename_subscription",
        "remove_subscription",
        "set_run_time_limit",
        "copy_bot",
        "delete_bot",
        "put_back_bot",
        "rename_device",
        "remove_device",
        "turn_sharing_off",
        "update_clawtrate",
        "cancel_update",
        "set_messages_from",
        "set_reads_about_you",
        "ask_again",
        "ask_before_each_use",
        "set_mac_access",
        "set_mac_level",
        "connect_computer_again",
        "rename_computer",
        "add_computer",
        "remove_computer",
        "sign_in_agent",
        "send_to_t3_thread",
        "start_t3_thread",
        "set_t3_code",
      ],
      // The original owner's alone too, and changes nothing.
      ownersReads: [
        "widget_guide",
        "check_for_update",
        "list_computers",
        "list_devices",
        "list_t3_threads",
        "read_t3_thread",
      ],
      // Theirs who wrote every word of the turn, for the app they wrote them in.
      writers: [
        "read_app_settings",
        "change_app_setting",
        "check_app_update",
        "open_voice_settings",
      ],
      // Theirs who wrote every word of the turn, each of what they put in the app (`app-tools.test.ts`).
      apps: [
        "list_apps",
        "read_app",
        "read_app_records",
        "change_app_records",
        "make_app",
        "revise_app",
      ],
      // Theirs who connected the account.
      connected: ["read_calendar", "read_gmail", "save_gmail_draft", "send_gmail"],
      // Refused in a turn with a Member's words, and changes nothing.
      managersReads: ["read_usage"],
      // Refused in a turn with a Member's words: a bot's settings and routines, then its memory.
      managers: [
        "rename_bot",
        "set_bot_picture",
        "schedule_check_in",
        "pause_routine",
        "resume_routine",
        "change_routine_schedule",
        "change_routine_message",
        "remove_routine",
        "make_bot",
        "set_job",
        "set_instructions",
        "set_asking",
        "remove_skill",
        "set_effort",
        "set_fast_mode",
        "set_run_limit",
        "set_week_limit",
        "set_bot_model",
      ],
      memory: ["remember", "forget", "replace_memory"],
      // Anyone's. In a turn with a Member's words each that changes something asks first.
      anyone: [
        "send_file",
        "preview_page",
        "render_page",
        "ask_question",
        "start_task",
        "message_bot",
        "read_task",
        "list_tasks",
        "message_task",
        "list_routines",
        "start_brief",
        "publish_brief",
        "propose_brief",
        "check_bot",
        "list_subscriptions",
        "refresh_models",
        "list_bot_teams",
        "propose_bot_team",
        "connect_google",
        "computer",
        "connect_app",
        "check_folder",
        // Opens nothing for a Member, and says who can.
        "invite_someone",
      ],
    };
    const google = googleTools({ groups: ["calendar", "mail"] } as unknown as GoogleUse);
    const others = [
      ...T3_CODE_TOOLS,
      ...google,
      computerTool(null).tool,
      connectApp({ google: [], chat: [] }),
      checkFolder({ desktop: "", documents: "", downloads: "" }),
      setMacAccess,
      setMacLevel,
    ];
    const every = [...TOOLS, ...others].map((tool) => tool.name);
    expect(Object.values(whose).flat().sort()).toEqual(every.sort());
    // Each that changes something is held to its side, by the words said in the turn and those it read.
    const names = (tools: ReadonlySet<Tool>) =>
      [...new Set([...tools].map((tool) => tool.name))].sort();
    expect(names(OWNERS_CHANGES)).toEqual(whose.owner.sort());
    // The use of this Mac is held to the owner's words besides.
    expect(names(MANAGING)).toEqual(
      [...whose.managers, setMacAccess.name, setMacLevel.name].sort(),
    );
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

  it("#3617: anyone may remove the device they are on and another of theirs, and only the owner any other; the person stays", async () => {
    const e = engine();
    addPerson(e.db);
    addPerson(e.db, "kit", "manager");
    const devices = () => e.record.deviceRows().all();
    const whose = ["sam", "sam", "kit", "kit", null, null];
    const tokens = whose.map((person) => {
      const before = devices().map((row) => row.id);
      const credential = deviceOf(e, person, DEVICES);
      return { person, credential, id: devices().find((row) => !before.includes(row.id))!.id };
    });
    deviceOf(e, null, DEVICES, true);
    const owners = devices().find((row) => row.ownerDevice)!.id;
    const server = await serve(e.record);
    const all: { person: string | null; id: string; peer: Peer }[] = [];
    for (const { person, credential, id } of tokens)
      all.push({ person, id, peer: (await welcomed(server.port, { credential })).peer });
    const revoke = (peer: Peer, deviceId: string) =>
      request(peer, "call", "device.revoke", { deviceId });
    for (const { person, id, peer } of all)
      for (const other of [...all, { person: "owner", id: owners }])
        if (other.id !== id && (person === null || other.person !== person))
          expect(await revoke(peer, other.id)).toMatchObject({ ok: false, reason: "not allowed" });
    expect(devices()).toHaveLength(7);
    const [sam, samsOther, kit, kitsOther, ...rest] = all;
    for (const [one, other] of [
      [sam, samsOther],
      [kit, kitsOther],
    ]) {
      expect(await revoke(one!.peer, other!.id)).toMatchObject({ ok: true });
      expect(await until(other!.peer, (frame) => frame.t === "refused")).toMatchObject({
        reason: "revoked",
      });
    }
    rest.push(kit!);
    for (const { id, peer } of rest) expect(await revoke(peer, id)).toMatchObject({ ok: true });
    expect(devices().map((row) => row.id)).toEqual(expect.arrayContaining([sam!.id, owners]));
    expect(devices()).toHaveLength(2);
    expect(await revoke(sam!.peer, sam!.id)).toMatchObject({ ok: true });
    expect(await until(sam!.peer, (frame) => frame.t === "refused")).toMatchObject({
      reason: "revoked",
    });
    expect(devices().map((row) => row.id)).toEqual([owners]);
    expect(e.record.view((state) => state.person("sam"))).toMatchObject({ removed: false });
  });

  it("#3617: with a team, only the original owner removes or renames a device marked as theirs, not another Owner", async () => {
    const e = engine();
    addPerson(e.db, "noor", "owner");
    const marked = deviceOf(e, null, DEVICES, true);
    const [phone] = e.record.deviceRows().all();
    deviceOf(e, null, DEVICES);
    const unmarked = e.record
      .deviceRows()
      .all()
      .find(({ id }) => id !== phone!.id)!.id;
    const noors = deviceOf(e, "noor", DEVICES);
    const server = await serve(e.record);
    const noor = (await welcomed(server.port, { credential: noors })).peer;
    const own = (await welcomed(server.port, { credential: marked })).peer;
    const rename = (peer: Peer, deviceId: string) =>
      request(peer, "call", "device.rename", { deviceId, name: "Kitchen" });
    const revoke = (peer: Peer, deviceId: string) =>
      request(peer, "call", "device.revoke", { deviceId });
    for (const change of [rename, revoke])
      expect(await change(noor, phone!.id)).toMatchObject({ ok: false, reason: "not allowed" });
    expect(e.record.deviceRows().all()).toContainEqual(expect.objectContaining({ id: phone!.id }));
    // Any other device is an Owner's to change, and the marked one its own person's.
    for (const change of [rename, revoke])
      expect(await change(noor, unmarked)).toMatchObject({ ok: true });
    for (const change of [rename, revoke])
      expect(await change(own, phone!.id)).toMatchObject({ ok: true });
  });

  it("#4146: with a team, only the original owner's marked devices are told of the others' marks and take them back", async () => {
    const e = engine();
    addPerson(e.db, "noor", "owner");
    addPerson(e.db, "kit", "manager");
    const phone = deviceOf(e, null, DEVICES, true);
    const phoneId = e.record.deviceRows().all()[0]!.id;
    const laptop = deviceOf(e, null, DEVICES, true);
    const others = [
      deviceOf(e, "noor", DEVICES),
      deviceOf(e, "kit", DEVICES),
      // One of nobody's yet.
      deviceOf(e, null, DEVICES),
    ];
    const server = await serve(e.record);
    const told = async (peer: Peer) => {
      const rows = (await request(peer, "read", "devices.list", {})).value ?? [];
      return (rows as Frame[]).filter((row) => "mayUnmark" in row).map(({ id }) => id);
    };
    const unmark = (peer: Peer) =>
      request(peer, "call", "device.owner.unmark", { deviceId: phoneId });
    for (const credential of others) {
      const { peer } = await welcomed(server.port, { credential });
      expect(await told(peer)).toEqual([]);
      expect(await unmark(peer)).toMatchObject({ ok: false });
    }
    const its = (await welcomed(server.port, { credential: phone })).peer;
    const mine = async () =>
      ((await request(its, "call", "device.owner.get", {})).value as Frame).mine;
    expect(await mine()).toBe(true);
    const own = (await welcomed(server.port, { credential: laptop })).peer;
    expect(await told(own)).toEqual([phoneId]);
    expect(await unmark(own)).toMatchObject({ ok: true });
    expect(await told(own)).toEqual([]);
  });

  it("#3617: with no team, a device that may change settings removes and renames any device", async () => {
    const e = engine();
    deviceOf(e, null, DEVICES, true);
    const [phone] = e.record.deviceRows().all();
    const other = deviceOf(e, null, DEVICES);
    const server = await serve(e.record);
    const { peer } = await welcomed(server.port, { credential: other });
    const deviceId = phone!.id;
    const named = await request(peer, "call", "device.rename", { deviceId, name: "Kitchen" });
    expect(named).toMatchObject({ ok: true });
    expect(await request(peer, "call", "device.revoke", { deviceId })).toMatchObject({ ok: true });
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
    expect(await listed()).not.toHaveProperty("mayMark");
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

it("#4146: only the owner on the engine's computer is told which devices they may say are theirs, and whether there is a team", async () => {
  const e = engine();
  const phone = deviceOf(e, null, ["read", "operate", "manage"]);
  const server = await serve(e.record);
  const me = await owner(server.port);
  const { peer } = await welcomed(server.port, { credential: phone });
  const marks = async (from: Peer) =>
    ((await request(from, "read", "devices.list", {})).value as Frame[]).map(
      (each) => each.mayMark,
    );
  expect(await marks(me)).toEqual(["alone"]);
  expect(await marks(peer)).toEqual([undefined]);
  deviceOf(e, "sam", DEVICES);
  addPerson(e.db);
  expect(await marks(me)).toEqual(["team"]);
});

describe("#3617: which bots a Member can chat with", () => {
  it("#3617: a Member's app is told of each bot that takes no message of theirs, and one that may invite whether a Member could use any", async () => {
    const e = engine();
    e.db
      .prepare("UPDATE bots SET agent = 'claude', subscription = 'claude' WHERE id = ?")
      .run(e.bo);
    const tokens = ["sam", "kit"].map((id) => [id, deviceOf(e, id, DEVICES)] as const);
    const server = await serve(e.record, { canAskEveryTime: (agent) => agent === "claude" });
    const me = await owner(server.port);
    const entering = tokens.map(async ([id, credential]) => {
      return [id, (await welcomed(server.port, { credential })).peer] as const;
    });
    const peers = Object.entries({ me, ...Object.fromEntries(await Promise.all(entering)) });
    const told = async () => {
      const said: Frame = {};
      for (const [who, peer] of peers) {
        peer.send({ t: "follow", stream: "shell" });
        const shell = await until(peer, (frame) => frame.t === "shell");
        peer.send({ t: "unfollow", stream: "shell" });
        const closed = (shell.bots as Frame[]).filter((bot) => "cantChat" in bot);
        said[who] = [closed.map((bot) => [bot.name, bot.cantChat]), shell.membersCanChat];
      }
      return said;
    };
    // The invite sheet is told before there is a team.
    expect(await told()).toEqual({ me: [[], true], sam: [[], true], kit: [[], true] });
    addPerson(e.db);
    addPerson(e.db, "kit", "manager");
    const closed = ["Bot", "Ada"].map((name) => [name, true]);
    expect(await told()).toEqual({ me: [[], true], sam: [closed, undefined], kit: [[], true] });
    // What it is told is what the engine takes.
    const sam = peers.find(([who]) => who === "sam")![1];
    for (const [botId, ok] of [
      [e.ada, false],
      [e.bo, true],
    ] as const)
      expect(await request(sam, "command", "task.create", { botId, text: "Hi" })).toMatchObject({
        ok,
      });
    e.db.prepare("UPDATE bots SET agent = 'codex', subscription = 'codex' WHERE id = ?").run(e.bo);
    expect(await told()).toMatchObject({ me: [[], false], kit: [[], false] });
  });

  it("#3617: the owner and Managers are told of each bot only an update of its program would open to Members, and Members aren't", async () => {
    const e = engine();
    e.db
      .prepare("UPDATE bots SET agent = 'claude', subscription = 'claude' WHERE id = ?")
      .run(e.bo);
    const [sams, kits] = ["sam", "kit"].map((id) => deviceOf(e, id, DEVICES));
    const claude: { says: boolean | "needs-update" | undefined } = { says: "needs-update" };
    // No version of the other bots' program can.
    const canAskEveryTime = (agent: string) => agent === "claude" && claude.says;
    const { port } = await serve(e.record, { canAskEveryTime });
    const peers = [
      await owner(port),
      (await welcomed(port, { credential: kits })).peer,
      (await welcomed(port, { credential: sams })).peer,
    ];
    const told = async () => {
      const said = [];
      for (const peer of peers) {
        peer.send({ t: "follow", stream: "shell" });
        const { bots } = await until(peer, (frame) => frame.t === "shell");
        peer.send({ t: "unfollow", stream: "shell" });
        said.push(
          (bots as Frame[]).flatMap((bot) =>
            "membersCantChat" in bot ? [[bot.name, bot.membersCantChat]] : [],
          ),
        );
      }
      return said;
    };
    expect(await told()).toEqual([[], [], []]);
    addPerson(e.db);
    addPerson(e.db, "kit", "manager");
    const bo = [["Bo", "needs-update"]];
    expect(await told()).toEqual([bo, bo, []]);
    for (const says of [false, undefined, true] as const) {
      claude.says = says;
      expect(await told()).toEqual([[], [], []]);
    }
  });
});

describe("#3617: a Member's question on a bot that has moved", () => {
  it("#3617: a Member's late answer on a bot since moved to a program they can't use is refused, and its question stays open", async () => {
    const e = engine();
    const programs = new Set(["codex"]);
    const { taskId, turnId } = e.working(e.ada, MEMBERS);
    const requestId = randomUUID();
    const card = { kind: "question", prompt: "Which day?", options: [], status: "open" };
    e.commit("turn.request", { turnId, requestId, ...card });
    e.end(turnId);
    const credential = deviceOf(e, "sam", DEVICES);
    addPerson(e.db);
    addPerson(e.db, "kit", "manager");
    const kits = deviceOf(e, "kit", DEVICES);
    const server = await serve(e.record, { canAskEveryTime: (agent) => programs.has(agent) });
    const { peer: sam } = await welcomed(server.port, { credential });
    const { peer: kit } = await welcomed(server.port, { credential: kits });
    const answer = (peer: Peer) =>
      request(peer, "command", "request.answer", { turnId, requestId, answer: { text: "Friday" } });
    const told = async () => {
      sam.send({ t: "follow", stream: "task", taskId });
      const shown = await until(sam, (frame) => frame.t === "task.snapshot");
      sam.send({ t: "unfollow", stream: "task", taskId });
      const { you, status } = (shown.requests as Frame[]).find(({ id }) => id === requestId)!;
      return { you, status };
    };
    programs.clear();
    expect(await told()).toEqual({
      you: { answer: false, decline: true, team: true },
      status: "open",
    });
    expect(await answer(sam)).toMatchObject({
      ok: false,
      reason:
        "This bot can't ask before it makes changes, so only Managers and the owner can use it.",
    });
    expect(await told()).toMatchObject({ status: "open" });
    // It is Sam's chat, so nobody else answers there.
    expect(await answer(kit)).toMatchObject({
      ok: false,
      reason: "This is sam's chat. Only sam can write here.",
    });
  });

  it("#3617: a Member's late question doesn't show that they can answer it while their bot's program needs an update to ask first", async () => {
    const e = engine();
    const { taskId, turnId } = e.working(e.ada, MEMBERS);
    const requestId = randomUUID();
    const card = { kind: "question", prompt: "Which day?", options: [], status: "open" };
    e.commit("turn.request", { turnId, requestId, ...card });
    e.end(turnId);
    const credential = deviceOf(e, "sam", DEVICES);
    addPerson(e.db);
    const { port } = await serve(e.record, { canAskEveryTime: () => "needs-update" });
    const { peer: sam } = await welcomed(port, { credential });
    sam.send({ t: "follow", stream: "task", taskId });
    const { requests } = await until(sam, (frame) => frame.t === "task.snapshot");
    const { you } = (requests as Frame[]).find(({ id }) => id === requestId)!;
    expect(you).toEqual({ answer: false, decline: true, team: true });
    const answer = { turnId, requestId, answer: { text: "Friday" } };
    expect(await request(sam, "command", "request.answer", answer)).toMatchObject({ ok: false });
  });

  it("#3617: a Member's late answer asks a program not known yet first, and its question shows that they can answer meanwhile", async () => {
    const e = engine();
    const program: { known?: boolean; can: boolean; asked: number } = { can: false, asked: 0 };
    const { taskId, turnId } = e.working(e.ada, MEMBERS);
    const requestId = randomUUID();
    const card = { kind: "question", prompt: "Which day?", options: [], status: "open" };
    e.commit("turn.request", { turnId, requestId, ...card });
    e.end(turnId);
    const credential = deviceOf(e, "sam", DEVICES);
    addPerson(e.db);
    const server = await serve(e.record, {
      canAskEveryTime: () => program.known,
      canAskEveryTimeNow: async () => {
        program.asked += 1;
        return (program.known = program.can);
      },
    });
    const { peer: sam } = await welcomed(server.port, { credential });
    const answer = () =>
      request(sam, "command", "request.answer", { turnId, requestId, answer: { text: "Friday" } });
    const told = async () => {
      sam.send({ t: "follow", stream: "task", taskId });
      const shown = await until(sam, (frame) => frame.t === "task.snapshot");
      sam.send({ t: "unfollow", stream: "task", taskId });
      return (shown.requests as Frame[]).find(({ id }) => id === requestId)!.you;
    };
    expect(await told()).toEqual({ answer: true, decline: true, team: true });
    expect(await answer()).toMatchObject({ ok: false });
    expect(program.asked).toBe(1);
    expect(await told()).toEqual({ answer: false, decline: true, team: true });
    // Its program changed since, so what it can isn't known.
    Object.assign(program, { known: undefined, can: true });
    expect(await answer()).toMatchObject({ ok: true });
    expect(program.asked).toBe(2);
  });
});

describe("#3617: whose device this is", () => {
  it("#3617: with a team, each app is told whose its device is, and a device nobody was given nothing", async () => {
    const e = engine();
    const credentials = [
      deviceOf(e, "sam", DEVICES),
      deviceOf(e, null, DEVICES, true),
      deviceOf(e, null, DEVICES),
    ];
    const server = await serve(e.record);
    const me = await owner(server.port);
    const entered = credentials.map(async (credential) => welcomed(server.port, { credential }));
    const peers = [me, ...(await Promise.all(entered)).map(({ peer }) => peer)];
    const told = () =>
      Promise.all(
        peers.map(async (peer) => {
          peer.send({ t: "follow", stream: "shell" });
          const { you } = await until(peer, (frame) => frame.t === "shell");
          peer.send({ t: "unfollow", stream: "shell" });
          return you;
        }),
      );
    expect(await told()).toEqual([undefined, undefined, undefined, undefined]);
    addPerson(e.db);
    const mine = { owner: true, you: true };
    expect(await told()).toEqual([mine, { name: "sam", you: true }, mine, undefined]);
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

  it("#3617: a chat several people's words started gives no more than its words do, whoever's it is", async () => {
    const e = engine();
    addPerson(e.db);
    const both = e.working(e.ada, MEMBERS);
    e.joins(both, OWNERS);
    // Two people's words started it, from Sam's chat.
    const child = e.ask(both, e.ada, "start_task");
    expect(e.madeBy(child.taskId)).toBe("sam");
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

  it("#3617: a chat a bot starts is the person's whose words started it, and with several people's, whose chat it came from", () => {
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

describe("#6968: whose message waits, said before it is sent", () => {
  /** A device for each of `people`, all following the list of chats. */
  async function lists(
    e: ReturnType<typeof engine>,
    people: (string | null)[],
    scopes: Scope[] = DEVICES,
  ) {
    const tokens = people.map((person) => deviceOf(e, person, scopes));
    const { port } = await serve(e.record);
    const peers = [await owner(port)];
    for (const credential of tokens) peers.push((await welcomed(port, { credential })).peer);
    const last = new Map<Peer, Frame>();
    for (const peer of peers) peer.send({ t: "follow", stream: "shell" });
    /** The chat as each connection was last sent it, by what it was sent on its own. */
    const rows = async (taskId: string) => {
      const found: Frame[] = [];
      for (const peer of peers) {
        peer.send({ t: "ping" });
        await until(peer, (frame) => {
          if (frame.t === "shell") last.set(peer, frame);
          return frame.t === "pong";
        });
        const { tasks } = last.get(peer)!;
        found.push((tasks as Frame[]).find(({ id }) => id === taskId)!);
      }
      return found;
    };
    const waits = async (taskId: string) =>
      (await rows(taskId)).map(({ sendsApart }) => sendsApart === true);
    /** Whether a message sent there now waits. */
    const sent = async (peer: Peer, taskId: string) => {
      const { made } = await request(peer, "command", "message.send", { taskId, text: "And?" });
      const id = (made as string[])[0]!;
      return e.record.view((state) => state.turnOfMessage(id)?.status === "queued");
    };
    return { peers, rows, waits, sent };
  }

  it("#6968: each person is told as the run's words change, on every device of theirs, and only in a chat they can write in", async () => {
    const e = engine();
    addPerson(e.db);
    const sams = e.working(e.ada, MEMBERS);
    const { peers, waits, sent } = await lists(e, ["sam", "sam", null]);
    expect(await waits(sams.taskId)).toEqual([false, false, false, false]);
    expect(await sent(peers[1]!, sams.taskId)).toBe(false);
    // The owner's answer is in the run now: it is nobody's to add to.
    e.joins(sams, OWNERS);
    expect(await waits(sams.taskId)).toEqual([false, true, true, false]);
    expect(await sent(peers[2]!, sams.taskId)).toBe(true);
    e.end(sams.turnId);
    expect(await waits(sams.taskId)).toEqual([false, false, false, false]);
    // The one that waited is all Sam's.
    e.begin(e.record.view((state) => state.activeTurns(sams.taskId))[0]!.id);
    expect(await waits(sams.taskId)).toEqual([false, false, false, false]);
  });

  it("#6968: a Member isn't told that the owner's run holds someone else's words, nor why their own message waits", async () => {
    const e = engine();
    addPerson(e.db);
    const mine = e.working(e.ada, OWNERS);
    const sams = e.working(e.ada, MEMBERS);
    const { rows, waits } = await lists(e, ["sam"]);
    const before = (await rows(sams.taskId))[1]!;
    const seen = (await rows(mine.taskId))[1]!;
    e.joins(mine, MEMBERS);
    e.joins(sams, OWNERS);
    expect(await waits(mine.taskId)).toEqual([true, false]);
    expect(Object.keys((await rows(mine.taskId))[1]!).sort()).toEqual(Object.keys(seen).sort());
    const now = (await rows(sams.taskId))[1]!;
    const { sendsApart, ...rest } = now;
    expect(sendsApart).toBe(true);
    expect(Object.keys(rest).sort()).toEqual(Object.keys(before).sort());
  });

  it("#6968: a message waits beside a run of words nobody is recorded for, and beside one begun with more rights than it is sent with", async () => {
    const e = engine();
    addPerson(e.db);
    addPerson(e.db, "kit", "manager");
    // The owner is known by what they send first.
    e.working(e.ada, OWNERS);
    const carried = e.send(e.chat(e.ada, OWNERS));
    const kits = e.working(e.ada, MANAGERS);
    // A device of Kit's that may only send messages.
    const { peers, waits, sent } = await lists(e, ["kit"], ["read", "operate"]);
    expect(await waits(carried.taskId)).toEqual([true, false]);
    expect(await sent(peers[0]!, carried.taskId)).toBe(true);
    expect(await waits(kits.taskId)).toEqual([false, true]);
    expect(await sent(peers[1]!, kits.taskId)).toBe(true);
    // Once Kit is a Member, so are the words of that run.
    e.db.exec("UPDATE people SET role = 'member' WHERE id = 'kit'");
    e.chat(e.ada, OWNERS);
    expect(await waits(kits.taskId)).toEqual([false, false]);
    expect(await sent(peers[1]!, kits.taskId)).toBe(false);
  });

  it("#8089: a waiting message is said to be kept out of a run while that holds someone else's words, to who may write there", async () => {
    const e = engine();
    addPerson(e.db);
    const mine = e.working(e.ada, OWNERS);
    const { peers, rows } = await lists(e, ["sam"]);
    const later = { taskId: mine.taskId, text: "And?", queue: true };
    const messageId = e.commit("message.send", later, OWNERS).receipt.made[0]!;
    const apart = async () => (await rows(mine.taskId)).map(({ waitingApart }) => waitingApart);
    // The run is all the owner's: it can still be told.
    expect(await apart()).toEqual([undefined, undefined]);
    e.joins(mine, MEMBERS);
    expect(await apart()).toEqual([[messageId], undefined]);
    expect(await request(peers[0]!, "command", "queued.send-now", { messageId })).toMatchObject({
      ok: false,
    });
    // Its own run holds it: nothing waits.
    e.end(mine.turnId);
    e.begin(e.record.view((state) => state.turnOfMessage(messageId))!.id);
    expect(await apart()).toEqual([undefined, undefined]);
  });

  it("#6968: only chats with a run under way are looked at, and none with one person and no call", () => {
    const e = engine();
    for (let n = 0; n < 20; n++) e.chat(e.ada, OWNERS);
    const mine = e.working(e.ada, OWNERS);
    const looked = () =>
      e.record.view((state) => {
        const at: string[] = [];
        const runningTurn = (id: string) => (at.push(id), state.runningTurn(id));
        const sender = { from: OWNERS, isTheirs: () => true };
        expect(waitsForWords({ ...state, runningTurn }, sender)).toEqual([]);
        return at;
      });
    expect(looked()).toEqual([]);
    addPerson(e.db);
    expect(looked()).toEqual([mine.taskId]);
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
    // The record's own snapshot names nobody: a connection is told as it is sent the request.
    for (const request of e.record.snapshot(taskId).requests)
      expect(request).not.toHaveProperty("answeredBy");
  });
});

describe("#3617: whose a card says a turn is", () => {
  it("#3617: it names who started the turn, and else whose chat it is, never one as the other", () => {
    const e = engine();
    const by = (turnId: string) => e.record.view((state) => askedBy(state, turnId));
    addPerson(e.db);
    addPerson(e.db, "kit", "manager");
    expect(by(e.working(e.ada, OWNERS).turnId)).toBeUndefined();
    expect(by(e.working(e.ada, MEMBERS).turnId)).toBe("sam's message");
    // A Manager's answer in the owner's turn makes it no message of theirs.
    const owners = e.working(e.ada, OWNERS);
    e.joins(owners, MANAGERS);
    expect(by(owners.turnId)).toBe("a chat kit wrote in");
    // Nor is a task the owner's own words start from a chat Sam wrote in someone else's message.
    const shared = e.working(e.ada, MEMBERS);
    e.end(shared.turnId);
    const next = e.send(shared.taskId, OWNERS);
    expect(by(e.ask(next, e.bo).turnId)).toBe("a chat someone else wrote in");
    const routine = {
      name: "Plan",
      text: "Plan",
      target: "new-task",
      schedule: { kind: "once", at: 86_400_000 },
    };
    const id = e.commit("checkin.create", { botId: e.ada, ...routine }, MEMBERS).receipt.made[0]!;
    const { events } = e.commit("checkin.run", { checkInId: id });
    const run = events.find((each) => each.kind === "task.created")!.taskId;
    expect(by(e.record.snapshot(String(run)).turns[0]!.id)).toBe("sam's routine");
  });
});

describe("#3617: who answered a card, and who can", () => {
  const YES = { optionId: "allow_once" };

  /** A device each of four people, the owner and nobody; a turn of the owner's puts up cards. */
  async function cards(macComputer: true | "access" = true) {
    const e = engine();
    const tokens = ["sam", "kit", "lee", "noor"].map((person) => deviceOf(e, person, DEVICES));
    const others = [deviceOf(e, null, DEVICES), deviceOf(e, null, DEVICES, true)];
    const { taskId, turnId } = e.working(e.ada, OWNERS);
    const { messageId: later } = e.send(taskId, OWNERS);
    const ask = (kind: "question" | "approval" = "approval", more: Frame = {}, turn = turnId) => {
      const requestId = randomUUID();
      const options = [
        { id: "allow_once", label: "Allow" },
        { id: "decline", label: "Don't allow" },
      ];
      const card =
        kind === "question"
          ? { prompt: "Which day?", options: [] }
          : { prompt: "Run it?", options };
      e.commit("turn.request", { turnId: turn, requestId, kind, status: "open", ...card, ...more });
      return requestId;
    };
    const callers = { "computer.settings": () => ({ value: null }) };
    const server = await serve(e.record, { macComputer, callers });
    const enter = async (credential: string) => (await welcomed(server.port, { credential })).peer;
    const me = await owner(server.port);
    const [sam, kit, lee, noor] = await Promise.all(tokens.map(enter));
    const [phone, marked] = await Promise.all(others.map(enter));
    const people = { sam: sam!, kit: kit!, lee: lee!, noor: noor! };
    const peers = { me, marked: marked!, phone: phone!, ...people };
    const says = ({ answeredBy, you, canAnswer }: Frame) => ({
      ...(answeredBy !== undefined && { answeredBy }),
      ...(you !== undefined && { you }),
      ...(canAnswer !== undefined && { canAnswer }),
    });
    /** What a follow of the chat, and a page of its history, tells `peer` of the request. */
    const told = async (peer: Peer, requestId: string) => {
      peer.send({ t: "follow", stream: "task", taskId });
      const shown = await until(peer, (frame) => frame.t === "task.snapshot");
      peer.send({ t: "unfollow", stream: "task", taskId });
      const { value } = await request(peer, "read", "task.history", {
        taskId,
        before: later,
        limit: 50,
      });
      const [followed, read] = [shown, value as Frame].map((held) =>
        says((held.requests as Frame[]).find((each) => each.id === requestId)!),
      );
      expect(read).toEqual(followed);
      return followed;
    };
    const answer = (peer: Peer, requestId: string, given: Frame = YES) =>
      request(peer, "command", "request.answer", { turnId, requestId, answer: given });
    const name = (peer: Peer, given: unknown) =>
      request(peer, "command", "owner.name.set", { name: given });
    return { e, taskId, turnId, ask, peers, says, told, answer, name };
  }

  it("#6447: in a team chat the record says who gave a private answer and when, and nobody's app or the record has its words", async () => {
    const [words, refused] = ["stand-in-birch-compass-518", "stand-in-otter-lantern-207"];
    const { e, taskId, turnId, ask, peers, told, answer } = await cards();
    const { me, kit } = peers;
    addPerson(e.db, "kit", "manager");
    const requestId = ask("question", { secret: true });
    for (const peer of [me, kit]) peer.send({ t: "follow", stream: "task", taskId });
    // The question is of the person whose chat it is.
    expect(await answer(kit, requestId, { text: refused })).toMatchObject({ ok: false });
    expect(await answer(me, requestId, { text: words })).toMatchObject({ ok: true });
    expect(await told(kit, requestId)).toMatchObject({ answeredBy: { owner: true } });
    expect(await told(me, requestId)).toMatchObject({ answeredBy: { owner: true, you: true } });
    const kept = e.record.view((state) => state.request(turnId, requestId))!;
    expect(kept).toMatchObject({ status: "answered", answer: null, delivery: "sending" });
    expect(kept.answeredAt).toEqual(expect.any(Number));
    for (const each of [words, refused]) {
      for (const peer of Object.values(peers)) expect(peer.texts.join()).not.toContain(each);
      for (const end of ["", "-wal"])
        expect(readFileSync(e.path + end).includes(each), end).toBe(false);
    }
  });

  it("#3617: an answered card says who answered it, and to that person that it was them", async () => {
    const { e, turnId, ask, peers, told, answer, name } = await cards();
    const { me, marked, kit, phone, sam } = peers;
    addPerson(e.db);
    addPerson(e.db, "kit", "manager");
    const mine = ask();
    expect(await answer(me, mine)).toMatchObject({ ok: true });
    // Until the owner gives a name, only that it was the owner.
    expect(await told(kit, mine)).toEqual({ answeredBy: { owner: true } });
    expect(await name(me, " Theo ")).toMatchObject({ ok: true });
    for (const peer of [kit, sam, phone])
      expect(await told(peer, mine)).toEqual({ answeredBy: { name: "Theo", owner: true } });
    for (const peer of [me, marked])
      expect(await told(peer, mine)).toEqual({
        answeredBy: { name: "Theo", owner: true, you: true },
      });
    const kits = ask();
    expect(await answer(kit, kits)).toMatchObject({ ok: true });
    expect(await told(me, kits)).toEqual({ answeredBy: { name: "kit" } });
    expect(await told(kit, kits)).toEqual({ answeredBy: { name: "kit", you: true } });
    // Still by name once they are gone, and by nobody's for a device nobody was given.
    e.db.exec("UPDATE people SET removed_at = 5 WHERE id = 'kit'");
    expect(await told(me, kits)).toEqual({ answeredBy: { name: "kit" } });
    // One answered on such a device before the team began.
    const phones = ask();
    e.commit(
      "request.answer",
      { turnId, requestId: phones, answer: YES },
      { allowed: "manage", owner: false },
    );
    expect(await told(me, phones)).toEqual({});
  });

  const MAY = { you: { answer: true, decline: true, team: true } };
  const MAY_NOT = { answer: false, decline: false, team: true };

  it("#3617: an open card says who can allow or answer it, only to someone who can't", async () => {
    const { e, ask, peers, told, name } = await cards();
    const { me, marked, kit, phone, sam } = peers;
    addPerson(e.db);
    addPerson(e.db, "kit", "manager");
    // One with no device can't answer now.
    addPerson(e.db, "max", "manager");
    await name(me, "Theo");
    const theo = { name: "Theo", owner: true };
    const change = ask();
    const theirs = { you: MAY_NOT, canAnswer: [theo, { name: "kit" }] };
    for (const peer of [sam, phone]) expect(await told(peer, change)).toEqual(theirs);
    for (const peer of [me, marked, kit]) expect(await told(peer, change)).toEqual(MAY);
    const computer = ask("approval", { action: { kind: "access", computer: "consent" } });
    expect(await told(sam, computer)).toEqual({ you: MAY_NOT, canAnswer: [theo] });
    const no = { answer: false, decline: true, team: true };
    expect(await told(kit, computer)).toEqual({ you: no, canAnswer: [theo] });
    // A question only the person whose chat it is.
    const asks = ask("question");
    for (const peer of [sam, kit, phone])
      expect(await told(peer, asks)).toEqual({ you: MAY_NOT, canAnswer: [theo] });
    for (const peer of [me, marked]) expect(await told(peer, asks)).toEqual(MAY);
    e.db.exec("UPDATE people SET role = 'member' WHERE id = 'kit'");
    expect(await told(sam, change)).toEqual({ you: MAY_NOT, canAnswer: [theo] });
  });

  it("#3617: a question in a Member's own turn is theirs to answer, and says so to another Member", async () => {
    const { e, ask, peers } = await cards();
    const { sam: sams, lee: lees } = peers;
    addPerson(e.db);
    addPerson(e.db, "lee");
    const { taskId, turnId } = e.working(e.ada, MEMBERS);
    const [asks, change] = [ask("question", {}, turnId), ask("approval", {}, turnId)];
    const told = async (peer: Peer, requestId: string) => {
      peer.send({ t: "follow", stream: "task", taskId });
      const shown = await until(peer, (frame) => frame.t === "task.snapshot");
      peer.send({ t: "unfollow", stream: "task", taskId });
      const { you, canAnswer } = (shown.requests as Frame[]).find(({ id }) => id === requestId)!;
      return { you, canAnswer };
    };
    const theo = { owner: true };
    expect(await told(sams, asks)).toEqual(MAY);
    expect(await told(lees, asks)).toEqual({ you: MAY_NOT, canAnswer: [{ name: "sam" }] });
    expect(await told(sams, change)).toEqual({
      you: { answer: false, decline: true, team: true },
      canAnswer: [theo],
    });
  });

  it.each([
    ["shown in the app", true],
    ["with access alone", "access"],
  ] as const)(
    "#3617: what a card says a person may do is what the engine takes from them, this Mac %s",
    async (_, macComputer) => {
      const { e, ask, peers } = await cards(macComputer);
      addPerson(e.db);
      addPerson(e.db, "kit", "manager");
      addPerson(e.db, "lee");
      addPerson(e.db, "noor", "owner");
      for (const peer of Object.values(peers))
        await request(peer, "call", "connection.understands", { mail: true, t3Code: true });
      // The accounts the emails go from, connected by the owner here: one from before the engine
      // kept whose each is.
      for (const [id, key] of [
        ["an email", "theo"],
        ["an email from an older account", null],
      ] as const)
        e.db
          .prepare(
            `INSERT INTO connections (id, provider, address, connected_by, state, scopes_json,
               connected_at, revision, reported, subject_key)
             VALUES (?, 'google', ?, ?, 'connected', '[]', 0, 1, 1, ?)`,
          )
          .run(id, `${key}@example.com`, e.ownerPerson(), key);
      const digest = "d".repeat(64);
      const mail = { from: "theo@example.com", to: ["ana@example.com"], cc: [], bcc: [] };
      const email = { ...mail, subject: "Friday", body: "See you.", digest, state: "waiting" };
      const sends = {
        action: { kind: "tool", mail: email },
        options: [
          { id: "send", label: "Send" },
          { id: "decline", label: "Don't send" },
        ],
      };
      type Given = (peer: Peer, to: Frame) => Promise<Frame>;
      const says =
        (answer: Frame, more: Frame = {}): Given =>
        (peer, to) =>
          request(peer, "command", "request.answer", { ...to, answer, ...more });
      const skip: Given = (peer, to) => request(peer, "command", "request.skip", to);
      const open: Given = (peer, to) => request(peer, "call", "computer.settings", to);
      const no = says({ optionId: "decline" });
      const mac = (computer: string) => ({ action: { kind: "access", computer } });
      const cardsOf: [string, "question" | "approval", Frame, Given, Given][] = [
        ["a change", "approval", {}, says(YES), no],
        ["this Mac", "approval", mac("consent"), says(YES), no],
        ["this Mac, skipped", "approval", mac("consent"), says(YES), skip],
        ["Accessibility", "approval", mac("accessibility"), open, skip],
        ["Screen Recording", "approval", mac("recording"), open, skip],
        ["the owner's alone", "approval", { ownerOnly: true }, says(YES), no],
        ["the owner's, also on a device they marked", "approval", { byOwner: true }, says(YES), no],
        ["an email", "approval", sends, says({ optionId: "send" }, { digest }), no],
        [
          "an email from an older account",
          "approval",
          sends,
          says({ optionId: "send" }, { digest }),
          no,
        ],
        ["a question", "question", {}, says({ text: "Friday" }), skip],
      ];
      const seen = new Set<string>();
      for (const from of [OWNERS, MEMBERS])
        for (const [what, kind, given, yes, declines] of cardsOf) {
          // A chat for each kind of card: one refused stays open, and each open one slows the rest.
          const at = e.working(e.ada, from);
          for (const [who, peer] of Object.entries(peers)) {
            const said: Record<string, boolean> = {};
            const taken: Record<string, boolean> = {};
            const ways = ["answer", "decline"] as const;
            const asked = ways.map(() => ask(kind, given, at.turnId));
            for (const id of what.startsWith("an email") ? asked : [])
              e.record.pendingMail.set(id, { turnId: at.turnId, digest, connectionId: what });
            peer.send({ t: "follow", stream: "task", taskId: at.taskId });
            const shown = await until(peer, (frame) => frame.t === "task.snapshot");
            peer.send({ t: "unfollow", stream: "task", taskId: at.taskId });
            for (const [n, way] of ways.entries()) {
              const requestId = asked[n]!;
              const card = (shown.requests as Frame[]).find(({ id }) => id === requestId)!;
              said[way] = (card.you as Record<string, boolean>)[way]!;
              const result = await (way === "answer" ? yes : declines)(peer, {
                turnId: at.turnId,
                requestId,
              });
              taken[way] = result.ok === true;
            }
            const own = from === MEMBERS ? "Sam's turn" : "the owner's turn";
            expect(said, `${who}, ${what} in ${own}`).toEqual(taken);
            seen.add(JSON.stringify(said));
          }
        }
      // Each of the three there is came up.
      expect(seen.size).toBe(3);
    },
  );

  it("#3617: a card for control of this Mac, and one that turns a bot's asking off, say a person may do what the engine takes from them", async () => {
    const e = engine();
    const tokens = {
      sam: deviceOf(e, "sam", DEVICES),
      kit: deviceOf(e, "kit", DEVICES),
      noor: deviceOf(e, "noor", DEVICES),
      phone: deviceOf(e, null, DEVICES),
      marked: deviceOf(e, null, DEVICES, true),
      reader: deviceOf(e, null, ["read", "operate"]),
    };
    addPerson(e.db);
    addPerson(e.db, "kit", "manager");
    addPerson(e.db, "noor", "owner");
    const server = await serve(e.record, { macComputer: true });
    const peers: [string, Peer][] = [["me", await owner(server.port)]];
    for (const [who, credential] of Object.entries(tokens))
      peers.push([who, (await welcomed(server.port, { credential })).peer]);
    const seen = new Set<string>();
    /** One card in a chat of its own, as a bot has one open at a time, and `peer`'s answer to it. */
    const answered = async (
      peer: Peer,
      card: typeof macControlRequest | typeof stopAskingRequest,
      from: From,
      way: "answer" | "decline",
    ) => {
      e.db.prepare("UPDATE bots SET permissions = 'ask' WHERE id = ?").run(e.ada);
      e.commit("computer.level", { botId: e.ada, level: "view" });
      const { taskId, turnId } = e.working(e.ada, from);
      const requestId = randomUUID();
      const given = card(turnId, requestId, "Ada");
      e.commit("turn.request", given);
      peer.send({ t: "follow", stream: "task", taskId });
      const shown = await until(peer, (frame) => frame.t === "task.snapshot");
      peer.send({ t: "unfollow", stream: "task", taskId });
      const { you } = (shown.requests as Frame[]).find(({ id }) => id === requestId)!;
      const answer = { optionId: given.options[way === "answer" ? 0 : 1]!.id };
      const { ok } = await request(peer, "command", "request.answer", {
        turnId,
        requestId,
        answer,
      });
      e.end(turnId);
      return { said: (you as Record<string, boolean>)[way], taken: ok === true };
    };
    for (const card of [macControlRequest, stopAskingRequest])
      for (const from of [OWNERS, MEMBERS])
        for (const [who, peer] of peers)
          for (const way of ["answer", "decline"] as const) {
            const { said, taken } = await answered(peer, card, from, way);
            const whose = from === OWNERS ? "the owner's turn" : "Sam's turn";
            expect(said, `${who}, ${way}, ${card.name} in ${whose}`).toBe(taken);
            seen.add(`${way} ${said}`);
          }
    expect(seen.size).toBe(4);
  });

  it("#3617: a card of real work says only the person who sent it from Slack or Discord can answer it, and nobody once their link is off", async () => {
    const { e, ask, peers } = await cards();
    const { me, kit, noor, sam } = peers;
    addPerson(e.db);
    addPerson(e.db, "kit", "manager");
    addPerson(e.db, "noor", "owner");
    const { taskId, turnId, messageId } = e.working(e.ada, { ...MANAGERS, person: "noor" });
    e.db
      .prepare(
        `INSERT INTO chat_links (id, service, installation_id, workspace_id, place_id, sender_id,
           person_id, bot_id, audience, name, linked_at, work)
         VALUES ('link', 'slack', 'app', 'studio', 'D1', 'U1', 'noor', ?, 'private', 'Noor', 1, 1)`,
      )
      .run(e.ada);
    e.db
      .prepare(
        `INSERT INTO chat_events (link_id, workspace_id, event_id, received_at, provider_at,
           message_id, state)
         VALUES ('link', 'studio', 'one', 1, 1, ?, 'running')`,
      )
      .run(messageId);
    e.db.prepare("UPDATE messages SET via = 'slack', work = 1 WHERE id = ?").run(messageId);
    const asked = [ask("approval", {}, turnId), ask("question", {}, turnId)];
    const told = async (peer: Peer) => {
      peer.send({ t: "follow", stream: "task", taskId });
      const shown = await until(peer, (frame) => frame.t === "task.snapshot");
      peer.send({ t: "unfollow", stream: "task", taskId });
      return asked.map((requestId) => {
        const { you, canAnswer } = (shown.requests as Frame[]).find(({ id }) => id === requestId)!;
        return { you, ...(canAnswer !== undefined && { canAnswer }) };
      });
    };
    const no = { answer: false, decline: true, team: true };
    const canAnswer = [{ name: "noor" }];
    expect(await told(noor)).toEqual([MAY, MAY]);
    // The question is in Noor's chat, so nobody else skips it either.
    for (const peer of [me, kit])
      expect(await told(peer)).toEqual([
        { you: no, canAnswer },
        { you: MAY_NOT, canAnswer },
      ]);
    expect(await told(sam)).toEqual([
      { you: MAY_NOT, canAnswer },
      { you: MAY_NOT, canAnswer },
    ]);
    const yes = (peer: Peer) =>
      request(peer, "command", "request.answer", { turnId, requestId: asked[0], answer: YES });
    expect(await yes(me)).toMatchObject({ ok: false, reason: ONLY_THEIRS });
    e.db.exec("UPDATE chat_links SET work = 2");
    expect(await told(noor)).toEqual([
      { you: no, canAnswer: [] },
      { you: no, canAnswer: [] },
    ]);
    expect(await yes(noor)).toMatchObject({ ok: false });
    e.db.exec("UPDATE chat_links SET work = 1");
    expect(await yes(noor)).toMatchObject({ ok: true });
  });

  it.each([
    ["shows emails", true],
    ["can't show emails", false],
  ])(
    "#3617: the owner's phone is told it may send only from an account known as theirs, on an app that %s",
    async (_, mail) => {
      const { e, ask, turnId, taskId, peers } = await cards();
      addPerson(e.db);
      const { marked } = peers;
      await request(marked, "call", "connection.understands", { mail });
      const digest = "d".repeat(64);
      const sends = {
        from: "theo@example.com",
        to: ["ana@example.com"],
        cc: [],
        bcc: [],
        subject: "Friday",
        body: "See you.",
        digest,
        state: "waiting",
      };
      const asked = ["theo", null].map((key) => {
        const connectionId = `account-${key}`;
        e.db
          .prepare(
            `INSERT INTO connections (id, provider, address, connected_by, state, scopes_json,
               connected_at, revision, reported, subject_key)
             VALUES (?, 'google', ?, ?, 'connected', '[]', 0, 1, 1, ?)`,
          )
          .run(connectionId, `${key}@example.com`, e.ownerPerson(), key);
        const id = ask("approval", {
          action: { kind: "tool", mail: sends },
          options: [
            { id: "send", label: "Send" },
            { id: "decline", label: "Don't send" },
          ],
        });
        e.record.pendingMail.set(id, { turnId, digest, connectionId });
        return id;
      });
      marked.send({ t: "follow", stream: "task", taskId });
      const { requests } = await until(marked, (frame) => frame.t === "task.snapshot");
      const cardsShown = asked.map((id) => (requests as Frame[]).find((each) => each.id === id)!);
      expect(cardsShown.map((card) => "mail" in (card.action as Frame))).toEqual([mail, mail]);
      expect(cardsShown.map((card) => card.you)).toEqual([
        { answer: mail, decline: true, team: true },
        { answer: false, decline: true, team: true },
      ]);
    },
  );

  it("#4146: an email someone else can't send says who can, on the card and to a Send, to another Owner too", async () => {
    const { e, ask, turnId, taskId, peers, told, answer, name } = await cards();
    addPerson(e.db);
    addPerson(e.db, "kit", "manager");
    addPerson(e.db, "noor", "owner");
    e.db
      .prepare(
        `INSERT INTO connections (id, provider, address, connected_by, state, scopes_json,
           connected_at, revision, reported, subject_key)
         VALUES ('desk', 'google', 'desk@example.com', ?, 'connected', '[]', 0, 1, 1, 'desk')`,
      )
      .run(e.ownerPerson());
    const mail = {
      from: "desk@example.com",
      to: ["ana@example.com"],
      cc: [],
      bcc: [],
      subject: "Friday",
      body: "See you.",
      digest: "d".repeat(64),
      state: "waiting",
    };
    const id = ask("approval", {
      action: { kind: "tool", mail },
      options: [
        { id: "send", label: "Send" },
        { id: "decline", label: "Don't send" },
      ],
    });
    e.record.pendingMail.set(id, { turnId, digest: mail.digest, connectionId: "desk" });
    const { me, marked, phone, sam, kit, noor } = peers;
    for (const peer of [me, marked, phone, sam, kit, noor])
      await request(peer, "call", "connection.understands", { mail: true });
    const send = async (peer: Peer) => (await answer(peer, id, { optionId: "send" })).reason;
    // Before the owner gave a name, and after.
    expect(await told(noor, id)).toMatchObject({ canAnswer: [{ owner: true }] });
    expect(await send(noor)).toBe("Only the owner can send this email.");
    await name(me, "Theo");
    for (const [peer, decline] of [
      [sam, false],
      [kit, true],
      [noor, true],
    ] as const) {
      expect(await told(peer, id)).toEqual({
        you: { answer: false, decline, team: true },
        canAnswer: [{ name: "Theo", owner: true }],
      });
      expect(await send(peer)).toBe("Only Theo can send this email.");
    }
    // A device nobody was given may be its owner's own, so it is told how to make it so.
    expect(await told(phone, id)).toEqual({ you: MAY_NOT });
    expect(await send(phone)).toBe(
      "Theo is asked about an email. If that's you, use Clawtrate on this bot's computer, or mark " +
        "this device as yours there.",
    );
    for (const peer of [me, marked]) expect(await told(peer, id)).toEqual(MAY);
    expect(e.record.snapshot(taskId).requests.find((each) => each.id === id)?.status).toBe("open");
  });

  it("#3617: the shell sent as it changes marks a Member's bots for the Member alone, beside a device nobody was given that may do no more", async () => {
    const e = engine();
    const tokens = [deviceOf(e, null, ["read", "operate"]), deviceOf(e, "sam", DEVICES)];
    addPerson(e.db);
    const server = await serve(e.record, { canAskEveryTime: () => false });
    const enter = async (credential: string) => (await welcomed(server.port, { credential })).peer;
    const peers = [await enter(tokens[0]!), await enter(tokens[1]!)];
    const shell = (peer: Peer) => until(peer, (frame) => frame.t === "shell");
    for (const peer of peers) {
      peer.send({ t: "follow", stream: "shell" });
      await shell(peer);
    }
    e.chat(e.ada);
    const marked = (await Promise.all(peers.map(shell))).map((each) =>
      (each.bots as Frame[]).filter((bot) => bot.cantChat).map((bot) => bot.name),
    );
    expect(marked).toEqual([[], ["Bot", "Ada", "Bo"]]);
  });

  it("#3617: whether someone has a device to answer from is only looked up, and ends none whose time is over", () => {
    const e = engine();
    deviceOf(e, "kit", DEVICES);
    const clock = manualClock();
    clock.jump(Date.now() - clock.now());
    const ended: string[] = [];
    const devices = createDevices({
      rows: e.record.deviceRows(),
      clock,
      ended: (ids) => ended.push(...ids),
      sharingChanged: () => {},
    });
    onTestFinished(() => devices.close());
    expect([devices.has("kit"), devices.has("sam")]).toEqual([true, false]);
    clock.jump(DEVICE_SESSION_TTL_MS + 60_000);
    expect(devices.has("kit")).toBe(false);
    expect(ended).toEqual([]);
    expect(e.record.deviceRows().all()).toHaveLength(1);
  });

  it("#3617: a card that comes up or is answered while the chat is open says it to each person", async () => {
    const { e, taskId, turnId, ask, peers, says } = await cards();
    const { me, kit, sam } = peers;
    addPerson(e.db);
    addPerson(e.db, "kit", "manager");
    const all = [me, kit, sam];
    for (const peer of all) {
      peer.send({ t: "follow", stream: "task", taskId });
      await until(peer, (frame) => frame.t === "task.snapshot");
    }
    const next = async (peer: Peer, kind: string) => {
      const events = (frame: Frame) => (frame.events as Frame[] | undefined) ?? [];
      const frame = await until(peer, (each) => events(each).some((event) => event.kind === kind));
      return says(events(frame).find((event) => event.kind === kind)!.payload as Frame);
    };
    const each = async (kind: string) => {
      const said = [];
      for (const peer of all) said.push(await next(peer, kind));
      return said;
    };
    const requestId = ask();
    const canAnswer = [{ owner: true }, { name: "kit" }];
    expect(await each("request.changed")).toEqual([MAY, MAY, { you: MAY_NOT, canAnswer }]);
    e.commit("request.answer", { turnId, requestId, answer: YES }, MANAGERS);
    const answeredBy = { name: "kit" };
    expect(await each("request.answered")).toEqual([
      { answeredBy },
      { answeredBy: { ...answeredBy, you: true } },
      { answeredBy },
    ]);
    // And in the events a follow is caught up with.
    sam.send({ t: "unfollow", stream: "task", taskId });
    sam.send({ t: "follow", stream: "task", taskId, after: 1 });
    expect(await next(sam, "request.answered")).toEqual({ answeredBy });
  });

  it("#3617: with no team, no card says who answered it or who can", async () => {
    const { ask, peers, told, answer, name } = await cards();
    await name(peers.me, "Theo");
    const [open, done] = [ask(), ask()];
    expect(await answer(peers.me, done)).toMatchObject({ ok: true });
    for (const peer of Object.values(peers))
      for (const requestId of [open, done]) expect(await told(peer, requestId)).toEqual({});
  });

  it("#3617: only the owner gives the owner's name, and no two people have the same one", async () => {
    const { e, peers, name } = await cards();
    const { me, marked, kit } = peers;
    addPerson(e.db, "kit", "manager");
    addPerson(e.db, "Noor", "owner");
    const kept = () => e.record.view((state) => state.ownerName());
    // Never filled in from this computer.
    expect(kept()).toBeUndefined();
    for (const peer of [marked, kit])
      expect(await name(peer, "Theo")).toMatchObject({ ok: false, reason: "not allowed" });
    const taken = { ok: false, reason: "Someone here already has that name." };
    const wide = "\uFF4B\uFF49\uFF54";
    const hidden = [
      "k\u200Dit",
      "ki\u034Ft",
      "kit\uFE0F",
      "kit\u3164",
      "k\u00ADit\u2800",
      "\u202Ekit",
    ];
    for (const given of ["kit", " KIT ", "noor", wide, ...hidden])
      expect(await name(me, given)).toMatchObject(taken);
    // A joiner between a letter and its accent, against the one letter it draws as.
    addPerson(e.db, "Ren\u00E9", "owner");
    for (const joiner of ["\u200D", "\uFE0F"])
      expect(await name(me, `Rene${joiner}\u0301`)).toMatchObject(taken);
    const undrawn = ["\u{1D159}", "\u{1D159} \u{1D159}", "\u{13441}", "\u{16FE4}"];
    const gaps = ["", "  ", "\u3164", "\u2800\u2800", "\u200D\uFE0F", "\u115F"];
    const blank = [...gaps, ...undrawn];
    const words = ["you", "You", "the owner", "The  Owner", "OWNER", "own\u200Ber", "Someone else"];
    for (const given of [...blank, ...words, "a\nb", "x".repeat(65), 7])
      expect(await name(me, given), String(given)).toMatchObject({
        ok: false,
        reason: "That name can't be used. Try another.",
      });
    expect(kept()).toBeUndefined();
    expect(await name(me, " Theo ")).toMatchObject({ ok: true });
    expect(await name(me, "Theo")).toMatchObject({ ok: true });
    expect(kept()).toBe("Theo");
    // What doesn't show isn't kept, but for what joins letters or emoji.
    expect(await name(me, "Th\u202Eeo\u3164")).toMatchObject({ ok: true });
    expect(kept()).toBe("Theo");
    expect(await name(me, "Theo \u{1F469}\u200D\u{1F4BB}")).toMatchObject({ ok: true });
    expect(kept()).toBe("Theo \u{1F469}\u200D\u{1F4BB}");
    // The name of someone who left is free again.
    e.db.exec("UPDATE people SET removed_at = 5 WHERE id = 'kit'");
    expect(await name(me, "Kit")).toMatchObject({ ok: true });
    expect(kept()).toBe("Kit");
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

  it("#5363: whether a memory is too long counts exactly what the turn gets", async () => {
    const e = engine();
    const { record, botsRoot, profile } = e;
    const options = { record, botsRoot, profile };
    const resolver = createBotResolver({ ...options, rules: "" });
    addPerson(e.db);
    const mine = e.working(e.ada, OWNERS);
    const theirs = e.working(e.ada, MEMBERS);
    const about = (lines: number) =>
      writeFileSync(join(profile, "USER.md"), `${`- ${"Likes tea ".repeat(100)}\n`.repeat(lines)}`);
    const { signal } = new AbortController();
    /** The tool's answer to one more note of the chat, once the bot's next turn there is as it says. */
    const told = async (taskId: string, turnId: string, text: string, elsewhere = false) => {
      const note = { scope: "task", text };
      const said = (await e.call({ taskId, turnId }, rememberTool, note, elsewhere)).text;
      const setup = await resolver.preview(e.ada, taskId);
      const notes = setup!.parts!.find((part) => part.scope === "task")!;
      expect(notes.text).toContain(text);
      expect(said.includes("too long")).toBe(notes.cut);
      const { value } = botReaders(options)["bot.memory"]!({ botId: e.ada }, signal) as {
        value: { items: MemoryEntry[] };
      };
      const listed = value.items.filter((item) => item.taskId === taskId);
      expect(listed.some((item) => item.leftOut)).toBe(said.includes("too long"));
      return said;
    };
    const chatNotes = (taskId: string) => {
      const file = join(botsRoot, e.ada, taskNotesFile(taskId));
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, `- ${"Book a train ".repeat(90)}\n`.repeat(4));
    };
    // The bot's own memory leaves room for all a chat's notes, or for the profile.
    writeFileSync(join(botsRoot, e.ada, "MEMORY.md"), `- ${"Dry soil ".repeat(160)}\n`.repeat(6));
    chatNotes(mine.taskId);
    chatNotes(theirs.taskId);
    about(0);
    expect(await told(mine.taskId, mine.turnId, "Book on Friday.")).not.toContain("too long");
    const short = await told(theirs.taskId, theirs.turnId, "Water at six.");
    about(4);
    expect(await told(mine.taskId, mine.turnId, "Book on Monday.")).toContain(
      "Shorten your memory",
    );
    expect(await told(theirs.taskId, theirs.turnId, "Water at ten.")).toBe(
      short.replace("six", "ten"),
    );
    // One of theirs in the owner's chat, and its next turn is given no profile to count.
    e.end(mine.turnId);
    const joined = e.send(mine.taskId, MEMBERS);
    expect(await told(mine.taskId, joined.turnId, "Book on Tuesday.")).not.toContain("too long");
    // Nor is any turn of a bot on another computer.
    const own = e.working(e.ada, OWNERS);
    chatNotes(own.taskId);
    expect(await told(own.taskId, own.turnId, "Pack a map.")).toContain("too long");
    e.db.prepare("UPDATE bots SET works_on = 'garden' WHERE id = ?").run(e.ada);
    expect(await told(own.taskId, own.turnId, "Pack a hat.", true)).not.toContain("too long");
  });

  it("#5363: where a turn may not change the bot's memory, the bot is only asked to tell the person that it's too long", async () => {
    const e = engine();
    addPerson(e.db);
    const theirs = e.working(e.ada, MEMBERS);
    writeFileSync(
      join(e.botsRoot, e.ada, "MEMORY.md"),
      `- ${"Dry soil ".repeat(200)}\n`.repeat(10),
    );
    const notes = join(e.botsRoot, e.ada, taskNotesFile(theirs.taskId));
    mkdirSync(dirname(notes), { recursive: true });
    writeFileSync(notes, `- ${"Dry soil ".repeat(200)}\n`.repeat(3));
    const note = { scope: "task", text: "Water at six." };
    expect((await e.call(theirs, rememberTool, note)).text).toBe(
      "Remembered in this task's notes: Water at six. But your memory is too long. At the start of a turn you get only part of it, this note but not every other one. Tell the person that it's too long.",
    );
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

    addPerson(e.db, "sam", "member", Date.now() + 1);
    expect(await shown(phone.peer)).toEqual([]);
    expect(await shown(me)).toEqual([TEA]);
    for (const scope of ["personal", "bot"])
      expect(await add(phone.peer, scope, "Likes coffee.")).toMatchObject({
        ok: false,
        reason: unmarkedChanges(undefined),
      });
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
    const token = deviceOf(e, "kit", ["read", "operate", "manage"]);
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
    const { id: chess, revision } = listed.find((item) => item.text === "Likes chess.")!;
    const plan = listed.find((item) => item.text === PLAN)!.id;
    addPerson(e.db, "sam", "member", Date.now() + 1);
    const before = e.aboutOwner();
    const { turnId } = mine;
    // On a Manager's: a device that is nobody's is refused every change.
    addPerson(e.db, "kit", "manager", Date.now() + 1);
    const kits = (await welcomed(server.port, { credential: token })).peer;
    const shut = { ok: false, reason: "Only the owner can change their profile." };
    for (const [kind, payload] of [
      ["bot.memory.add", { scope: "personal", text: "Likes tennis." }],
      ["bot.memory.write", { scope: "personal", text: "Likes tennis." }],
      ["bot.memory.item", { id: chess, text: null }],
      ["bot.memory.edit", { id: chess, revision, text: "Likes golf." }],
      ["bot.memory.remove", { id: chess, revision }],
      ["bot.memory.restore", { turnId, text: TEA }],
      ["bot.memory.revert", { turnId, text: "Likes folk." }],
    ] as const)
      expect(await request(kits, "call", kind, { botId: e.ada, ...payload }), kind).toMatchObject(
        shut,
      );
    expect(e.aboutOwner()).toBe(before);
    // Nor is it given what the file holds.
    const chessSource = { botId: e.ada, id: chess, revision };
    const read = await request(kits, "read", "bot.memory.source", chessSource);
    expect(read).toMatchObject(shut);
    expect(read).not.toHaveProperty("value");
    // The answer is the same whatever words a device guesses.
    const guess = { botId: e.ada, turnId, text: "Likes golf." };
    expect(await request(kits, "call", "bot.memory.restore", guess)).toMatchObject(shut);
    // The bot's own memory still says when an item changed.
    writeFileSync(join(botsRoot, e.ada, "MEMORY.md"), "- Keeps no plan.\n");
    const stale = { botId: e.ada, id: plan, text: null };
    expect(await request(kits, "call", "bot.memory.item", stale)).toMatchObject({
      ok: false,
      reason: "That memory changed since it was listed.",
    });
  });
});

describe("#3617: a chat's notes on a shared engine", () => {
  it("#3617: only the person whose chat it is changes its notes, and everyone who sees the bot's memory reads them", async () => {
    const e = engine();
    const { record, botsRoot, profile } = e;
    const options = { record, botsRoot, profile };
    const token = deviceOf(e, "kit", ["read", "operate", "manage"]);
    const server = await serve(record, {
      readers: botReaders(options),
      callers: botCallers(options),
    });
    const me = await owner(server.port);
    const kits = (await welcomed(server.port, { credential: token })).peer;
    addPerson(e.db, "kit", "manager", Date.now() + 1);
    const task = { scope: "task" };
    for (const [peer, other, whose, from] of [
      [me, kits, "the owner", OWNERS],
      [kits, me, "kit", MANAGERS],
    ] as const) {
      const { taskId, turnId } = e.working(e.ada, from);
      await e.call({ taskId, turnId }, rememberTool, { ...task, text: "Leave at nine." });
      await e.call({ taskId, turnId }, rememberTool, { ...task, text: "Pack light." });
      await e.call({ taskId, turnId }, rememberTool, { ...task, text: "Call Bo." });
      await e.call({ taskId, turnId }, forgetTool, { ...task, item: "Call Bo." });
      const later = { ...task, item: "Pack light.", text: "Pack for rain." };
      await e.call({ taskId, turnId }, replaceMemoryTool, later);
      e.end(turnId);
      const path = join(botsRoot, e.ada, "memory", "tasks", `${taskId}.md`);
      const notes = () => readFileSync(path, "utf8");
      const listed = async (by: Peer) => {
        const answer = await request(by, "read", "bot.memory", { botId: e.ada });
        return (answer.value as { items: MemoryEntry[] }).items.filter(
          (item) => item.taskId === taskId,
        );
      };
      const items = await listed(other);
      expect(items.map((item) => item.text)).toEqual(["Leave at nine.", "Pack for rain."]);
      const marked = async (by: Peer) => (await listed(by)).map((item) => item.cantChange);
      expect([await marked(other), await marked(peer)]).toEqual([
        [true, true],
        [undefined, undefined],
      ]);
      // So does what the bot's references list of a note saved from one.
      const passage = { ...task, taskId, text: "The gate opens at six." };
      const saved = { botId: e.ada, ...passage, from: { kind: "passage" } };
      expect(await request(peer, "call", "bot.memory.add", saved)).toMatchObject({ ok: true });
      for (const [by, cantChange] of [
        [other, true],
        [peer, undefined],
      ] as const) {
        const { value } = await request(by, "read", "bot.references", { botId: e.ada });
        const { memory } = value as { memory: { taskId?: string; cantChange?: true }[] };
        expect(memory.find((each) => each.taskId === taskId)!.cantChange).toBe(cantChange);
      }
      const before = notes();
      const hash = hashText(before);
      const changes: [kind: string, payload: Frame][] = [
        ["bot.memory.add", { ...task, taskId, text: "Bring snacks." }],
        ["bot.memory.item", { id: items[0]!.id, text: "Leave at ten." }],
        ["bot.memory.item", { id: items[0]!.id, text: null }],
        ["bot.memory.restore", { turnId, text: "Call Bo." }],
        ["bot.memory.revert", { turnId, text: "Pack for rain." }],
        ["bot.file.write", { name: `memory/tasks/${taskId}.md`, text: "- Leave at noon.\n", hash }],
      ];
      for (const [kind, payload] of changes)
        expect(
          await request(other, "call", kind, { botId: e.ada, ...payload }),
          `${kind} in ${whose}'s`,
        ).toMatchObject({
          ok: false,
          reason: `This is ${whose}'s chat. Only ${whose} can write here.`,
        });
      // An edit of the note as it is listed now, and the read it would start from.
      const [note] = await listed(other);
      const about = { botId: e.ada, id: note!.id, revision: note!.revision };
      for (const [t, kind] of [
        ["read", "bot.memory.source"],
        ["call", "bot.memory.edit"],
        ["call", "bot.memory.remove"],
      ] as const)
        expect(
          await request(other, t, kind, { ...about, text: "Leave at ten." }),
          `${kind} in ${whose}'s`,
        ).toMatchObject({
          ok: false,
          reason: `This is ${whose}'s chat. Only ${whose} can write here.`,
        });
      expect(notes()).toBe(before);
      // The bot's own memory is not one chat's.
      const own = { botId: e.ada, scope: "bot", text: `Is ${whose}'s too.` };
      expect(await request(other, "call", "bot.memory.add", own)).toMatchObject({ ok: true });
      for (const [kind, payload] of changes.filter(([, { text }]) => text !== null)) {
        const given = kind === "bot.file.write" ? { ...payload, hash: hashText(notes()) } : payload;
        expect(
          await request(peer, "call", kind, { botId: e.ada, ...given }),
          `${kind} by ${whose}`,
        ).toMatchObject({ ok: true });
      }
      expect(notes()).toBe("- Leave at noon.\n");
    }
  });

  it("#3617: a chat's notes are changed only by those who may change the chat", async () => {
    const e = engine();
    const { record, botsRoot, profile } = e;
    const token = deviceOf(e, "kit", ["read", "operate", "manage"]);
    const server = await serve(record, { callers: botCallers({ record, botsRoot, profile }) });
    const me = await owner(server.port);
    const kits = (await welcomed(server.port, { credential: token })).peer;
    addPerson(e.db, "kit", "manager", Date.now() + 1);
    const { taskId } = e.working(e.ada, OWNERS);
    const text = "- Leave at noon.\n";
    const write = (peer: Peer, name: string, hash: string | null, words = text) =>
      request(peer, "call", "bot.file.write", { botId: e.ada, name, text: words, hash });
    const theirs = { reason: "This is the owner's chat. Only the owner can write here." };
    const paths = [
      `memory/tasks/${taskId}.md`,
      `memory/Tasks/${taskId}.md`,
      `memory/tasks/${taskId.toUpperCase()}.md`,
      `memory/TASKS/${taskId.toUpperCase()}.md`,
      `memory/ta\u017fks/${taskId}.md`,
    ];
    // Before the chat has notes, and once it has.
    for (const path of paths) expect(await write(kits, path, null)).toMatchObject(theirs);
    expect(await write(me, paths[0]!, null)).toMatchObject({ ok: true });
    for (const path of paths) expect(await write(kits, path, hashText(text))).toMatchObject(theirs);
    expect(await write(me, "memory/a\0b.md", null)).toMatchObject({ ok: false });
    const file = (name: string) => join(botsRoot, e.ada, name);
    linkSync(file(paths[0]!), file("memory/other.md"));
    expect(await write(kits, "memory/other.md", hashText(text))).toMatchObject(theirs);
    rmSync(file("memory/other.md"));
    expect(readFileSync(file(paths[0]!), "utf8")).toBe(text);

    // Those who may change the chat still do, and any other note is anyone's who changes the bot.
    expect(await write(me, paths[0]!, hashText(text), "- Leave at ten.\n")).toMatchObject({
      ok: true,
    });
    expect(await write(kits, "memory/plan.md", null)).toMatchObject({ ok: true });
  });

  it("#3617: the notes of a removed person's chat are the original owner's to change, as writing there is", async () => {
    const e = engine();
    const { record, botsRoot, profile } = e;
    const options = { record, botsRoot, profile };
    const token = deviceOf(e, "kit", ["read", "operate", "manage"]);
    const server = await serve(record, { callers: botCallers(options) });
    const me = await owner(server.port);
    const kits = (await welcomed(server.port, { credential: token })).peer;
    addPerson(e.db, "kit", "manager", Date.now() + 1);
    addPerson(e.db, "theo", "manager", Date.now() + 1);
    const { taskId } = e.working(e.ada, { ...MANAGERS, person: "theo" });
    const add = (peer: Peer, text: string) =>
      request(peer, "call", "bot.memory.add", { botId: e.ada, scope: "task", taskId, text });
    expect(await add(me, "Leave at nine.")).toMatchObject({
      reason: "This is theo's chat. Only theo can write here.",
    });
    const typed = { botId: e.ada, scope: "task", taskId, text: "Leave at nine.\nBy bus." };
    expect(await request(me, "call", "bot.memory.write", typed)).toMatchObject({
      reason: "This is theo's chat. Only theo can write here.",
    });
    e.db.exec("UPDATE people SET removed_at = 5 WHERE id = 'theo'");
    expect(await add(kits, "Leave at nine.")).toMatchObject({
      reason: "This is the owner's chat. Only the owner can write here.",
    });
    expect(await add(me, "Leave at nine.")).toMatchObject({ ok: true });
  });

  it("#3617: with one person on the engine any device that may change a bot's memory changes a chat's notes", async () => {
    const e = engine();
    const { record, botsRoot, profile } = e;
    const options = { record, botsRoot, profile };
    const token = deviceOf(e, "kit", ["read", "operate", "manage"]);
    const server = await serve(record, { callers: botCallers(options) });
    const { peer } = await welcomed(server.port, { credential: token });
    const { taskId } = e.working(e.ada, OWNERS);
    const note = { botId: e.ada, scope: "task", taskId, text: "Leave at nine." };
    expect(await request(peer, "call", "bot.memory.add", note)).toMatchObject({ ok: true });
  });
});

describe("#4658: the owner's profile read on its own, for Settings", () => {
  /** An engine whose Ada remembers a plan, its owner's profile, the owner and a paired phone. */
  async function setUp() {
    const e = engine();
    const { record, botsRoot, profile } = e;
    const options = { record, botsRoot, profile };
    const kit = deviceOf(e, "kit", ["read", "operate", "manage"]);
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
    return { ...e, me, phone, kit, port: server.port, list };
  }

  it("#4658: a device that isn't the owner's is refused the list, each change and each addition, and told nothing of what is kept", async () => {
    const e = await setUp();
    const { peer, id } = e.phone;
    // This phone may see it so far, as it may a bot's memory.
    const [tea] = (await e.list(peer)).items;
    expect(tea).toMatchObject({ scope: "personal", text: TEA });
    addPerson(e.db, "sam", "member", Date.now() + 1);
    const before = e.aboutOwner();
    expect(await request(peer, "call", "profile.memory.add", { text: TEA })).toMatchObject({
      ok: false,
      reason: unmarkedChanges(undefined),
    });
    addPerson(e.db, "kit", "manager", Date.now() + 1);
    const kits = (await welcomed(e.port, { credential: e.kit })).peer;
    const read = await request(kits, "read", "profile.memory", {});
    expect(read).toMatchObject({ ok: false, reason: "Only the owner can see their profile." });
    expect(read).not.toHaveProperty("value");
    const shut = { ok: false, reason: "Only the owner can change their profile." };
    for (const [kind, payload] of [
      ["profile.memory.item", { id: tea!.id, text: null }],
      ["profile.memory.item", { id: tea!.id, text: "Likes milk." }],
      // The same whatever it guesses.
      ["profile.memory.item", { id: "guess", text: null }],
      ["profile.memory.edit", { id: tea!.id, revision: tea!.revision, text: "Likes milk." }],
      ["profile.memory.remove", { id: tea!.id, revision: tea!.revision }],
      ["profile.memory.put-back", { undo: "guess", text: TEA }],
      ["profile.memory.add", { text: TEA }],
      ["profile.memory.write", { text: TEA }],
    ] as const)
      expect(await request(kits, "call", kind, payload), kind).toMatchObject(shut);
    const about = { id: tea!.id, revision: tea!.revision };
    const source = await request(kits, "read", "profile.memory.source", about);
    expect(source).toMatchObject({ ok: false, reason: "Only the owner can see their profile." });
    expect(source).not.toHaveProperty("value");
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
    const { items } = await e.list(e.me);
    expect(items).toMatchObject([{ text: "Likes green tea.", source: { by: "person" } }]);
    // The same words again are another fact: nothing asked of the removed one changes it (#6687).
    expect(items[0]!.id).not.toBe(green!.id);
    expect(await change(green!.id, null)).toMatchObject({ ok: false });
    expect((await e.list(e.me)).items).toEqual(items);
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

it("#8114: a Manager can share and stop sharing bot notes, while operate alone allows neither", async () => {
  const e = engine();
  addPerson(e.db, "kit", "manager");
  addPerson(e.db, "sam", "member");
  const kit = deviceOf(e, "kit", DEVICES);
  const sam = deviceOf(e, "sam", ["read", "operate"]);
  const { port } = await serve(e.record, { readers: botReaders(e), callers: botCallers(e) });
  const manager = (await welcomed(port, { credential: kit })).peer;
  const member = (await welcomed(port, { credential: sam })).peer;
  const teamId = e.commit("botTeam.create", {
    name: "Trips",
    leadBotId: e.bo,
    members: [{ botId: e.bo }, { botId: e.ada }],
  }).receipt.made[0]!;
  const list = async (peer: Peer) =>
    (await request(peer, "read", "bot.memory", { botId: e.ada })).value as {
      items: MemoryEntry[];
      shareTeams?: string[];
    };
  expect((await list(member)).shareTeams).toBeUndefined();
  const memory = await list(manager);
  expect(memory.shareTeams).toEqual([teamId]);
  const { id, revision, entryId } = memory.items.find((i) => i.text === PLAN)!;
  const share = { botId: e.ada, teamId, id, revision, entryId };
  expect(await member.call("bot.memory.share", share)).toMatchObject({
    ok: false,
    reason: "not allowed",
  });
  expect(await manager.call("bot.memory.share", share)).toMatchObject({ ok: true });
  expect(await member.call("bot.memory.unshare", { teamId, entryId })).toMatchObject({
    ok: false,
    reason: "not allowed",
  });
  expect((await list(manager)).items.find((i) => i.id === id)?.sharedWith).toEqual([teamId]);
  expect(await manager.call("bot.memory.unshare", { teamId, entryId })).toMatchObject({ ok: true });
  expect((await list(manager)).items.find((i) => i.id === id)?.sharedWith).toBeUndefined();
});

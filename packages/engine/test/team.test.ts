// People on a shared engine (#3617): who the record keeps, whose each chat is, how a reply's words
// count, and what of the original owner's stays theirs once the engine has a team. No command adds
// a person yet, so each one here is a stand-in written into the row. No agent runs.
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, onTestFinished } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { createBot } from "../src/bots/index.ts";
import { botCallers, botReaders, createBotResolver } from "../src/bots/work.ts";
import { CALL_SCOPES, ENGINE_PROTOCOL, READ_SCOPES, type EngineRecord } from "../src/index.ts";
import {
  forgetTool,
  MEMORY_TOOLS_ELSEWHERE,
  rememberTool,
  replaceMemoryTool,
} from "../src/tools/memory.ts";
import { ToolRefusal, type Tool, type ToolContext } from "../src/tools/tool.ts";
import {
  chatMayUseProfile,
  SEVERAL,
  wordsMayManage,
  wordsMayUse,
  type From,
  type Speaker,
} from "../src/turns/speaker.ts";
import type { MemoryEntry, Scope } from "../src/wire/frames.ts";
import { addPerson, BEFORE_GIVEN_AT, BEFORE_PEOPLE, recordPath, testRecord } from "./helpers.ts";
import { connect, owner, serve, type Frame, type Peer } from "./socket.ts";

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
    if (joins !== undefined) return { taskId, messageId, turnId: joins };
    const turnId = record.view((state) => state.turnOfMessage(messageId))!.id;
    begin(turnId);
    return { taskId, messageId, turnId };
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

/** A device the record holds as `person`'s, and its token: a stand-in, served after. */
function deviceOf(
  e: ReturnType<typeof engine>,
  person: string,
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

  it("#3617: with a team, a reply whose words have no person still counts once the task it came from is deleted", () => {
    const e = engine();
    addPerson(e.db);
    const mine = e.working(e.ada, OWNERS);
    const asked = e.ask(mine, e.bo);
    e.send(asked.taskId, PHONES);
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
      e.send(mine.taskId, MEMBERS);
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
    const mark = { deviceId: phone.id, ownerDevice: true };
    expect(await request(me, "call", "device.owner.set", mark)).toMatchObject({ ok: true });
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
    const mark = { deviceId: id, ownerDevice: true };
    expect(await request(e.me, "call", "device.owner.set", mark)).toMatchObject({ ok: true });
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

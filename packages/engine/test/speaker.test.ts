// Who a message or a routine is from, and what they were allowed then (#3617): the engine keeps it
// from the connection that sent it, carries it with what bots and routines say, and sends it to no
// app. Against the record and a socket; no agent runs.
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, onTestFinished } from "vitest";
import { ENGINE_PROTOCOL, type EngineRecord } from "../src/index.ts";
import {
  ownerOnly,
  SEVERAL,
  wordsMayManage,
  type From,
  type Speaker,
} from "../src/turns/speaker.ts";
import { BEFORE_SPEAKERS, recordPath, testRecord } from "./helpers.ts";
import { connect, owner, serve, type Frame, type Peer } from "./socket.ts";

const OWNERS: From = { allowed: "owner", owner: true };
const PHONES: From = { allowed: "manage", owner: false };

/** The original owner's reference, as the record keeps it. */
function localPerson(path: string): string | undefined {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const row = db.prepare("SELECT value FROM meta WHERE key = 'local_person'").get();
    return row === undefined ? undefined : String(row.value);
  } finally {
    db.close();
  }
}

/** A record with two ready bots, Ada and Bo. */
function bots() {
  const path = recordPath();
  let record: EngineRecord = testRecord(path, { newId: randomUUID });
  onTestFinished(() => record.close());
  const db = new DatabaseSync(path);
  for (const id of ["ada", "bo"]) {
    db.prepare(
      `INSERT INTO bots (id, name, picture_json, agent, permissions, created_at, status)
       VALUES (?, ?, 'null', 'codex', 'full', 0, 'ready')`,
    ).run(id, id);
  }
  db.close();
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
  const said = (messageId: string): Speaker => record.view((state) => state.speakerOf(messageId));
  /** A task of `botId`'s whose first turn runs and takes messages, started by one `from` sent. */
  const running = (botId: string, from?: From) => {
    const taskId = String(commit("task.create", { botId }).events[0]?.taskId);
    const messageId = commit("message.send", { taskId, text: "Hello" }, from).receipt.made[0]!;
    const turnId = String(record.snapshot(taskId).turns[0]?.id);
    commit("turn.begin", { turnId, canSteer: true });
    return { taskId, turnId, messageId };
  };
  return {
    path,
    commit,
    said,
    running,
    record: () => record,
    reopen: () => {
      record.close();
      record = testRecord(path, { newId: randomUUID });
    },
  };
}

let ids = 0;

async function until(peer: Peer, match: (frame: Frame) => boolean): Promise<Frame> {
  for (;;) {
    const frame = await peer.next();
    if (match(frame)) return frame;
  }
}

async function send(peer: Peer, t: "command" | "call", kind: string, payload: Frame = {}) {
  const id = `ask-${++ids}`;
  peer.send({ t, id, kind, payload });
  return until(peer, (frame) => (frame.t === "result" || frame.t === "answer") && frame.id === id);
}

/** A device paired through the owner's code, its socket open. */
async function pairDevice(port: number, me: Peer) {
  const made = await send(me, "call", "device.code.create");
  const { code } = made.value as { code: string };
  const peer = await connect(port);
  peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, pair: { code, name: "Phone" } });
  const welcome = await until(peer, (frame) => frame.t === "welcome");
  return { peer, id: (welcome.device as { id: string }).id };
}

describe("#3617: who a message is from", () => {
  it("#3617: a message keeps what the connection that sent it was allowed, and the owner's own device is the owner's", async () => {
    const e = bots();
    const taskId = String(e.commit("task.create", { botId: "ada" }).events[0]?.taskId);
    const server = await serve(e.record());
    const me = await owner(server.port);
    const phone = await pairDevice(server.port, me);
    const sent = async (peer: Peer, text: string, claims: Frame = {}) => {
      const result = await send(peer, "command", "message.send", { taskId, text, ...claims });
      expect(result).toMatchObject({ ok: true });
      return e.said((result.made as string[])[0]!);
    };

    expect(await sent(me, "From the owner")).toEqual({
      person: localPerson(e.path),
      allowed: "owner",
    });
    // A device nobody marked is nobody's, whatever its message says of itself.
    const claims = { speaker: { owner: true, allowed: "owner" }, from: OWNERS };
    expect(await sent(phone.peer, "From a phone", claims)).toEqual({
      person: null,
      allowed: "manage",
    });
    // Marked as the owner's, it is theirs, and still never holds `owner`.
    const marked = await send(me, "call", "device.owner.set", {
      deviceId: phone.id,
      ownerDevice: true,
    });
    expect(marked).toMatchObject({ ok: true });
    expect(await sent(phone.peer, "From the owner's phone")).toEqual({
      person: localPerson(e.path),
      allowed: "manage",
    });
  });

  it("#3617: no event an app is sent carries who said it", async () => {
    const e = bots();
    const taskId = String(e.commit("task.create", { botId: "ada" }).events[0]?.taskId);
    const server = await serve(e.record());
    const me = await owner(server.port);
    me.send({ t: "follow", stream: "task", taskId });
    await until(me, (frame) => frame.t === "task.snapshot");
    const sent = (frame: Frame) =>
      frame.t === "task.events" &&
      (frame.events as { kind: string }[]).some((event) => event.kind === "message.sent");
    me.send({ t: "command", id: "hi", kind: "message.send", payload: { taskId, text: "Hi" } });
    const live = await until(me, sent);
    expect(await until(me, (frame) => frame.id === "hi")).toMatchObject({ ok: true });
    // Read again from the start, as a reconnect does.
    me.send({ t: "follow", stream: "task", taskId, after: 0 });
    const again = await until(me, sent);
    for (const frame of [live, again]) {
      const events = frame.events as { kind: string; payload: Frame }[];
      for (const event of events) expect(event.payload).not.toHaveProperty("speaker");
    }
    expect(me.texts.join("\n")).not.toContain("speaker");
    expect(me.texts.join("\n")).not.toContain(localPerson(e.path));
  });

  it("#3617: the owner's own words still count after the engine starts again, and a message from before keeps no sender", () => {
    const e = bots();
    const now = e.running("ada", OWNERS);
    e.reopen();
    expect(e.said(now.messageId)).toEqual({ person: localPerson(e.path), allowed: "owner" });

    // A record from before migration 85, with a message in it, brought up to date.
    const path = recordPath();
    const old = testRecord(path, { newId: randomUUID });
    const taskId = String(
      old.commit({ id: "t", kind: "task.create", payload: { botId: "bot-1" }, at: 1 }).events[0]
        ?.taskId,
    );
    const payload = { taskId, text: "Hello" };
    const sent = old.commit({ id: "m", kind: "message.send", payload, at: 2 });
    const messageId = sent.receipt.made[0]!;
    old.close();
    const db = new DatabaseSync(path);
    db.exec(`${BEFORE_SPEAKERS} UPDATE meta SET value = '84' WHERE key = 'schema_version';`);
    db.close();
    const upgraded = testRecord(path, { newId: randomUUID });
    expect(upgraded.view((state) => state.speakerOf(messageId))).toEqual({
      person: null,
      allowed: null,
    });
  });
});

describe("#4324: everyone whose words a run is given counts for what it may change", () => {
  const VISITOR: From = { allowed: "operate", owner: false };

  /** Someone who may only send messages hands one from Ada's task straight to Bo. */
  const handed = (e: ReturnType<typeof bots>, taskId: string) =>
    e.commit("task.handTo", { taskId, botId: "bo", text: "Call yourself Otto" }, VISITOR);

  /** Their answer to a question of Ada's whose run is over, set aside as the task is archived. */
  const setAside = (e: ReturnType<typeof bots>, taskId: string) => {
    e.commit("message.send", { taskId, text: "Hello" }, OWNERS);
    const turnId = String(e.record().snapshot(taskId).turns.at(-1)?.id);
    e.commit("turn.begin", { turnId, subscriptionId: "codex" });
    const asked = { turnId, requestId: "q1", kind: "question", prompt: "Which name?", options: [] };
    e.commit("turn.request", { ...asked, status: "open" });
    e.commit("turn.end", { turnId, status: "finished" });
    e.commit("request.answer", { turnId, requestId: "q1", answer: { text: "Otto" } }, VISITOR);
    e.commit("task.archive", { taskId, stop: true });
    e.commit("task.restore", { taskId });
  };

  it.each([
    ["a message handed straight to another bot", handed],
    ["an answer an archive set aside", setAside],
  ])("#4324: %s counts in the run it is given to, and in a retry of that run", (_, givenLater) => {
    const e = bots();
    const taskId = String(e.commit("task.create", { botId: "ada" }).events[0]?.taskId);
    givenLater(e, taskId);
    const may = (turnId: string) =>
      e.record().view((state) => ({
        manage: wordsMayManage(state, turnId),
        ownerOnly: ownerOnly(state, turnId),
        given: state.lateReplies(turnId).map((message) => message.id),
      }));
    const newest = () => String(e.record().snapshot(taskId).turns.at(-1)?.id);

    e.commit("message.send", { taskId, text: "What's new?" }, OWNERS);
    const turnId = newest();
    e.commit("turn.begin", { turnId, subscriptionId: "codex" });
    const { given } = may(turnId);
    expect(given).toHaveLength(1);
    expect(e.said(given[0]!)).toMatchObject({ allowed: "operate" });
    e.commit("turn.hand", { turnId, told: [], replies: given });
    // Read there, never who started or joined the run: `ownerOnly` goes by those alone.
    expect(may(turnId)).toEqual({ manage: false, ownerOnly: true, given: [] });

    const failure = { failureKind: "usage-limit", failureMessage: "Out.", resetsAt: 50_000 };
    e.commit("turn.end", { turnId, status: "failed", ...failure });
    e.commit("turn.retry.schedule", { turnId });
    e.commit("turn.retry", { turnId });
    const retry = newest();
    expect(retry).not.toBe(turnId);
    e.commit("turn.begin", { turnId: retry, subscriptionId: "codex" });
    expect(may(retry)).toMatchObject({ manage: false, given });

    // The next run is given nothing of it.
    e.commit("turn.end", { turnId: retry, status: "finished" });
    e.commit("message.send", { taskId, text: "And now?" }, OWNERS);
    e.commit("turn.begin", { turnId: newest() });
    expect(may(newest())).toEqual({ manage: true, ownerOnly: true, given: [] });
  });
});

describe("#3617: who the engine's own words are from", () => {
  it("#3617: a bot's message carries the one person behind the asking turn's words, never as the owner's", () => {
    const e = bots();
    const ada = e.running("ada", OWNERS);
    const startedBy = { botId: "ada", taskId: ada.taskId, turnId: ada.turnId, tool: "message_bot" };
    const started = e.commit("task.start", { botId: "bo", text: "Help", startedBy });
    const brief = started.events.find((event) => event.kind === "message.sent")!;
    const person = localPerson(e.path);
    expect(e.said(String(brief.payload.messageId))).toEqual({ person, allowed: "manage" });

    // A phone's words joining the asking turn lower what the next one carries, and leave it
    // nobody's: the phone's words have no person.
    const joining: From = { ...PHONES, allowed: "operate" };
    e.commit("message.send", { taskId: ada.taskId, text: "Also this" }, joining);
    const second = e.commit("task.start", { botId: "bo", text: "More", startedBy });
    const more = second.events.find((event) => event.kind === "message.sent")!;
    expect(e.said(String(more.payload.messageId))).toEqual({ person: null, allowed: "operate" });
  });

  it("#3617: a reply coming back carries the one person behind the words of the turn that asked", () => {
    const e = bots();
    const ada = e.running("ada", OWNERS);
    const startedBy = { botId: "ada", taskId: ada.taskId, turnId: ada.turnId, tool: "message_bot" };
    const asked = { botId: "bo", text: "Help", replyBack: true, startedBy };
    const started = e.commit("task.start", asked);
    const boTask = String(started.events[0]?.taskId);
    const boTurn = String(e.record().snapshot(boTask).turns[0]?.id);
    e.commit("turn.begin", { turnId: boTurn });
    e.commit("turn.message", { turnId: boTurn, messageId: "r1", text: "Here.", whole: true });
    const ended = e.commit("turn.end", { turnId: boTurn, status: "finished" });
    const back = ended.events.find(
      (event) => event.kind === "message.sent" && event.taskId === ada.taskId,
    )!;
    expect(back.payload).toMatchObject({ fromTask: boTask });
    expect(e.said(String(back.payload.messageId))).toEqual({
      person: localPerson(e.path),
      allowed: "manage",
    });
  });

  it.each([
    ["before", true],
    ["after", false],
  ])(
    "#3617: a reply to a wait its bot gave up, given up %s the reply came, carries the person whose words started the turn that asked",
    (_, early) => {
      const e = bots();
      const ada = e.running("ada", OWNERS);
      const startedBy = { botId: "ada", ...ada, tool: "message_bot" };
      const started = e.commit("task.start", { botId: "bo", text: "Help", startedBy });
      const boTask = String(started.events[0]?.taskId);
      const boTurn = String(e.record().snapshot(boTask).turns[0]?.id);
      const giveUp = () => e.commit("handoff.late", { taskId: boTask, back: true });
      e.commit("turn.begin", { turnId: boTurn });
      if (early) giveUp();
      e.commit("turn.message", { turnId: boTurn, messageId: "r1", text: "Here.", whole: true });
      const ended = e.commit("turn.end", { turnId: boTurn, status: "finished" });
      const back = (early ? ended : giveUp()).events.find(
        (event) => event.kind === "message.sent" && event.taskId === ada.taskId,
      )!;
      expect(back.payload).toMatchObject({ fromTask: boTask });
      expect(e.said(String(back.payload.messageId))).toEqual({
        person: localPerson(e.path),
        allowed: "manage",
      });
    },
  );

  it("#3617: two people's words carried on to another bot are kept as several people's, and so is what comes of them", () => {
    const e = bots();
    const ada = e.running("ada", OWNERS);
    // Another known person joins the turn: a stand-in written into the row, as no team exists yet.
    const joined = e.commit("message.send", { taskId: ada.taskId, text: "Me too" }, OWNERS);
    const db = new DatabaseSync(e.path);
    db.prepare("UPDATE messages SET person_id = 'someone-else' WHERE id = ?").run(
      joined.receipt.made[0]!,
    );
    db.close();
    const startedBy = { botId: "ada", taskId: ada.taskId, turnId: ada.turnId, tool: "message_bot" };
    const asked = { botId: "bo", text: "Help", replyBack: true, startedBy };
    const started = e.commit("task.start", asked);
    const brief = started.events.find((event) => event.kind === "message.sent")!;
    expect(e.said(String(brief.payload.messageId))).toEqual({ person: SEVERAL, allowed: "manage" });

    // Bo's reply to that brief is still several people's.
    const boTask = String(started.events[0]?.taskId);
    const boTurn = String(e.record().snapshot(boTask).turns[0]?.id);
    e.commit("turn.begin", { turnId: boTurn });
    e.commit("turn.message", { turnId: boTurn, messageId: "r1", text: "Here.", whole: true });
    const ended = e.commit("turn.end", { turnId: boTurn, status: "finished" });
    const back = ended.events.find(
      (event) => event.kind === "message.sent" && event.taskId === ada.taskId,
    )!;
    expect(e.said(String(back.payload.messageId))).toEqual({ person: SEVERAL, allowed: "manage" });
  });
  it("#3617: a bot's change to a routine's words takes the words of the turn that changed it, its Undo puts back who they were from, and a change of its schedule keeps them", () => {
    const e = bots();
    const schedule = { kind: "once", at: 86_400_000 };
    const routine = { botId: "ada", name: "Morning", text: "Plan the day", schedule };
    const checkInId = e.commit("checkin.create", routine, OWNERS).receipt.made[0]!;
    const kept = () => e.record().view((state) => state.checkInSpeaker(checkInId));
    const person = localPerson(e.path);

    // A phone's turn: the bot's new words are the phone's, at most what it was allowed.
    const ada = e.running("ada", PHONES);
    const bot = { botId: "ada", taskId: ada.taskId, checkInId };
    const changed = e.commit("checkin.bot.change", { ...bot, change: "message", text: "Plan" });
    expect(kept()).toEqual({ person: null, allowed: "manage" });

    // The phone's Undo puts back the owner's words as the owner's, not as the phone's.
    const line = changed.events.find((event) => event.kind === "message.sent")!;
    e.commit("checkin.line.undo", { messageId: String(line.payload.messageId) }, PHONES);
    expect(e.record().view((state) => state.checkIn(checkInId)?.text)).toBe("Plan the day");
    expect(kept()).toEqual({ person, allowed: "owner" });

    // The bot moves it to another day in the phone's turn: the words it runs are still the owner's.
    const later = { kind: "once", at: 172_800_000 };
    e.commit("checkin.bot.change", { ...bot, change: "schedule", schedule: later });
    expect(kept()).toEqual({ person, allowed: "owner" });
  });

  it("#3617: an Undo kept by an engine from before puts the words back as the choice of the person who pressed it", () => {
    const e = bots();
    const schedule = { kind: "once", at: 86_400_000 };
    const routine = { botId: "ada", name: "Morning", text: "Plan the day", schedule };
    const checkInId = e.commit("checkin.create", routine, PHONES).receipt.made[0]!;
    const kept = () => e.record().view((state) => state.checkInSpeaker(checkInId));
    const ada = e.running("ada", OWNERS);
    const bot = { botId: "ada", taskId: ada.taskId, checkInId };
    const changed = e.commit("checkin.bot.change", { ...bot, change: "message", text: "Plan" });
    // As an engine from before kept it: the replaced text alone.
    const db = new DatabaseSync(e.path);
    db.prepare(
      "UPDATE check_ins SET undo_json = json_remove(undo_json, '$.speaker') WHERE id = ?",
    ).run(checkInId);
    db.close();
    const line = changed.events.find((event) => event.kind === "message.sent")!;
    e.commit("checkin.line.undo", { messageId: String(line.payload.messageId) }, OWNERS);
    expect(e.record().view((state) => state.checkIn(checkInId)?.text)).toBe("Plan the day");
    expect(kept()).toEqual({ person: localPerson(e.path), allowed: "owner" });
  });

  it("#3617: a change of a routine's time with the same text sent along keeps who wrote its words", () => {
    const e = bots();
    const schedule = { kind: "once", at: 86_400_000 };
    const routine = { botId: "ada", name: "Morning", text: "Plan the day", schedule };
    const checkInId = e.commit("checkin.create", routine, OWNERS).receipt.made[0]!;
    const kept = () => e.record().view((state) => state.checkInSpeaker(checkInId));
    const later = { kind: "once", at: 172_800_000 };
    e.commit("checkin.update", { checkInId, text: "Plan the day", schedule: later }, PHONES);
    expect(e.record().view((state) => state.checkIn(checkInId)?.schedule)).toEqual(later);
    expect(kept()).toEqual({ person: localPerson(e.path), allowed: "owner" });
  });

  it("#3617: the same things a brief reads, sent along in another order, keep who wrote its words", () => {
    const e = bots();
    const checkInId = e.commit(
      "checkin.create",
      {
        botId: "ada",
        name: "Morning",
        text: "Write my brief",
        target: "new-task",
        schedule: { kind: "cron", expression: "30 7 * * *", timeZone: "UTC" },
        purpose: "brief",
        reads: [{ kind: "questions" }, { kind: "tasks" }],
        deliver: { chat: true, phone: false },
      },
      OWNERS,
    ).receipt.made[0]!;
    const kept = () => e.record().view((state) => state.checkInSpeaker(checkInId));
    const reads = [{ kind: "tasks" }, { kind: "questions" }];
    e.commit("checkin.update", { checkInId, reads }, PHONES);
    expect(kept()).toEqual({ person: localPerson(e.path), allowed: "owner" });
    // One thing fewer is another brief.
    e.commit("checkin.update", { checkInId, reads: [{ kind: "tasks" }] }, PHONES);
    expect(kept()).toEqual({ person: null, allowed: "manage" });
  });

  it("#3617: a person's change of only a routine's name or schedule keeps who wrote its words", () => {
    const e = bots();
    // A routine a bot scheduled in a phone's turn.
    const ada = e.running("ada", PHONES);
    const scheduled = e.commit("checkin.schedule", {
      botId: "ada",
      taskId: ada.taskId,
      text: "Check again",
      schedule: { kind: "once", at: 172_800_000 },
      target: "one-task",
    });
    const made = scheduled.events.find((event) => event.kind === "checkin.created")!;
    const checkInId = (made.payload.checkIn as { id: string }).id;
    const kept = () => e.record().view((state) => state.checkInSpeaker(checkInId));
    expect(kept()).toEqual({ person: null, allowed: "manage" });

    // The owner renames it and moves it: the words it runs are still the phone's turn's.
    e.commit("checkin.update", { checkInId, name: "Again" }, OWNERS);
    const schedule = { kind: "once", at: 259_200_000 };
    e.commit("checkin.update", { checkInId, schedule }, OWNERS);
    expect(kept()).toEqual({ person: null, allowed: "manage" });
    // The owner's own words make it the owner's.
    e.commit("checkin.update", { checkInId, text: "Check the tides" }, OWNERS);
    expect(kept()).toEqual({ person: localPerson(e.path), allowed: "owner" });
  });
  it("#3617: a routine keeps who made it or last changed its words, and its runs carry them, never as the owner's", () => {
    const e = bots();
    const schedule = { kind: "once", at: 86_400_000 };
    const routine = { botId: "ada", name: "Morning", text: "Plan the day", schedule };
    const checkInId = e.commit("checkin.create", routine, OWNERS).receipt.made[0]!;
    const kept = () => e.record().view((state) => state.checkInSpeaker(checkInId));
    const person = localPerson(e.path);
    expect(kept()).toEqual({ person, allowed: "owner" });
    const run = () => {
      e.commit("checkin.run", { checkInId }, OWNERS);
      const db = new DatabaseSync(e.path, { readOnly: true });
      try {
        const row = db
          .prepare(
            `SELECT person_id, allowed FROM messages WHERE check_in_id = ?
             ORDER BY ordinal DESC, rowid DESC LIMIT 1`,
          )
          .get(checkInId);
        return { person: row?.person_id ?? null, allowed: row?.allowed ?? null };
      } finally {
        db.close();
      }
    };
    // Run by the owner, it is still the routine's words.
    expect(run()).toEqual({ person, allowed: "manage" });

    // A phone's change of only its name keeps who wrote its words; of its words, the phone's then.
    e.commit("checkin.update", { checkInId, name: "Early" }, PHONES);
    expect(kept()).toEqual({ person, allowed: "owner" });
    e.commit("checkin.update", { checkInId, text: "Plan the week" }, PHONES);
    expect(kept()).toEqual({ person: null, allowed: "manage" });

    // One the bot schedules carries its turn's words.
    const ada = e.running("ada", { ...PHONES, allowed: "operate" });
    const scheduled = e.commit("checkin.schedule", {
      botId: "ada",
      taskId: ada.taskId,
      text: "Check again",
      schedule: { kind: "once", at: 172_800_000 },
      target: "one-task",
    });
    const made = scheduled.events.find((event) => event.kind === "checkin.created")!;
    const own = (made.payload.checkIn as { id: string }).id;
    expect(e.record().view((state) => state.checkInSpeaker(own))).toEqual({
      person: null,
      allowed: "operate",
    });
  });
});

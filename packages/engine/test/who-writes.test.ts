// Who writes in a chat on a shared engine (#3617): each person only in their own, and everyone
// reads. Each person here is a stand-in written into the record, and no agent runs.
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, onTestFinished } from "vitest";
import {
  chatPerson,
  RUN_READ_OTHERS,
  NOT_MANAGING,
  RUN_TAKES_NO_ANSWER,
  unmarkedChanges,
  unmarkedWrites,
} from "../src/devices/writes.ts";
import { readMaterial, type BriefMaterial } from "../src/briefs/state.ts";
import { SOMEONE_ELSES } from "../src/checkins/bot-changes.ts";
import { STARTS, WRITES } from "../src/devices/whose.ts";
import { ENGINE_PROTOCOL, type EngineRecord } from "../src/index.ts";
import { asksForWords, READ_MEMBERS, READ_OTHERS, type From } from "../src/turns/speaker.ts";
import type { Scope } from "../src/wire/frames.ts";
import { CALL_SCOPES, COMMAND_SCOPES } from "../src/wire/scopes.ts";
import { addDevice, addPerson, recordPath, testRecord } from "./helpers.ts";
import { connect, markOwn, owner, serve, type Frame, type Peer } from "./socket.ts";

const FROM = {
  me: { allowed: "owner", owner: true },
  noor: { allowed: "manage", owner: false, person: "noor" },
  kit: { allowed: "manage", owner: false, person: "kit" },
  sam: { allowed: "operate", owner: false, person: "sam" },
  nobody: { allowed: "manage", owner: false },
} satisfies Record<string, From>;
type Who = keyof typeof FROM;
const DEVICES: Scope[] = ["read", "operate", "manage"];
const SCHEDULE = { kind: "once", at: 86_400_000 };

const chatOf = (name: string) => ({
  ok: false,
  reason: `This is ${name}'s chat. Only ${name} can write here.`,
});
const routineOf = (name: string) => ({
  ok: false,
  reason: `Only ${name} can change what this routine says or run it now.`,
});
const UNMARKED = { ok: false, reason: unmarkedWrites(undefined) };
const CHANGES_NOTHING = { ok: false, reason: unmarkedChanges(undefined) };

async function until(peer: Peer, match: (frame: Frame) => boolean): Promise<Frame> {
  for (;;) {
    const frame = await peer.next();
    if (match(frame)) return frame;
  }
}

/** A record with two bots, and the apps of the owner, an Owner, a Manager, a Member and nobody. */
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
  const commit = (kind: string, payload: Frame, from?: From) =>
    record.commit({ id: randomUUID(), kind, payload, at: ++at, ...(from && { from }) });
  const done = (kind: string, payload: Frame, from?: From) => {
    const result = commit(kind, payload, from);
    expect(result.receipt.status, `${kind}: ${result.receipt.error}`).toBe("accepted");
    return result;
  };
  const chat = (from?: From) =>
    String(done("task.create", { botId: "ada" }, from).events[0]!.taskId);
  /** A message there of `from`'s with its turn running. */
  const running = (taskId: string, from: From, canSteer = true) => {
    const messageId = done("message.send", { taskId, text: "Hello" }, from).receipt.made[0]!;
    const turnId = record.view((state) => state.turnOfMessage(messageId))!.id;
    done("turn.begin", { turnId, subscriptionId: "codex", canSteer });
    return { taskId, turnId };
  };
  const end = (turnId: string) => done("turn.end", { turnId, status: "finished" });
  /** A card that comes up in the turn. */
  const ask = (turnId: string, kind: "question" | "approval", more: Frame = {}) => {
    const requestId = randomUUID();
    const options = ["allow_once", "decline"].map((id) => ({ id, label: id }));
    const card = { kind, prompt: "Which?", options, status: "open", ...more };
    done("turn.request", { turnId, requestId, ...card });
    return requestId;
  };
  const routine = (from: From, target = "new-task", botId = "ada") => {
    const payload = { botId, name: "Morning", text: "Plan", target, schedule: SCHEDULE };
    return done("checkin.create", payload, from).receipt.made[0]!;
  };
  type Run = { taskId: string; turnId: string };
  /** The run read a chat someone else wrote in. */
  const read = <T extends Run>(run: T, what = READ_OTHERS): T => {
    db.prepare("UPDATE turns SET read_unproven = ? WHERE id = ?").run(what, run.turnId);
    return run;
  };
  /** A task the run of ada's starts of the bot, or by message, its own turn running. */
  const starts = (by: Run, botId: string, from = "ada"): Run => {
    const tool = botId === from ? "start_task" : "message_bot";
    const startedBy = { botId: from, taskId: by.taskId, turnId: by.turnId, tool };
    const { events } = done("task.start", { botId, text: "Help", startedBy });
    const { taskId, payload } = events.find((event) => event.kind === "message.sent")!;
    const turnId = record.view((state) => state.turnOfMessage(String(payload.messageId)))!.id;
    done("turn.begin", { turnId, subscriptionId: "codex", canSteer: true });
    return { taskId: String(taskId), turnId };
  };
  /** The routine a bot makes in its run, or why not. */
  const schedules = ({ taskId }: Run, botId = "ada") =>
    commit("checkin.schedule", {
      ...{ botId, taskId, name: "Tide", text: "Look" },
      schedule: { kind: "every", ms: 3_600_000 },
      target: "new-task",
    }).receipt;
  /** The chat a run of the routine went to, its turn over. */
  const ran = (checkInId: string, from: From) => {
    const { events } = done("checkin.run", { checkInId }, from);
    const sent = events.find((event) => event.kind === "message.sent")!;
    const messageId = String(sent.payload.messageId);
    const turnId = record.view((state) => state.turnOfMessage(messageId))!.id;
    done("turn.begin", { turnId, subscriptionId: "codex", canSteer: true });
    end(turnId);
    return String(sent.taskId);
  };
  const tokens = {
    noor: addDevice(record, db, "noor", DEVICES),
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
    noor: await enter(tokens.noor),
    kit: await enter(tokens.kit),
    sam: await enter(tokens.sam),
    nobody: await enter(tokens.nobody),
  };
  /** The people of the team, who join after the devices. */
  const team = () => {
    addPerson(db, "noor", "owner");
    addPerson(db, "kit", "manager");
    addPerson(db, "sam", "member");
  };
  return {
    ...{ record, db, commit, done, chat, running, end, ask, routine, ran, peers, team },
    ...{ read, starts, schedules },
    /** That person's app, connected anew, as a change of their role has it do. */
    enter: (who: "noor" | "kit" | "sam") => enter(tokens[who]),
  };
}

let ids = 0;
async function request(peer: Peer, kind: string, payload: Frame, t = "command") {
  const id = `ask-${++ids}`;
  peer.send({ t, id, kind, payload });
  return until(peer, (frame) => (frame.t === "result" || frame.t === "answer") && frame.id === id);
}

async function shellOf(peer: Peer) {
  peer.send({ t: "follow", stream: "shell" });
  const shell = await until(peer, (frame) => frame.t === "shell");
  peer.send({ t: "unfollow", stream: "shell" });
  // Past any list sent before that was read.
  await request(peer, "device.owner.get", {}, "call");
  return shell as Frame & { tasks: Frame[] };
}

describe("#3617: each person writes only in their own chats", () => {
  it("#3617: in each kind of chat only the person whose chat it is writes, whatever their role, and everyone reads it", async () => {
    const e = await engine();
    const before = e.chat();
    e.team();
    addPerson(e.db, "theo", "manager");
    const sams = e.running(e.chat(FROM.sam), FROM.sam);
    const by = { botId: "ada", taskId: sams.taskId, turnId: sams.turnId, tool: "message_bot" };
    const started = e.done("task.start", { botId: "bo", text: "Help", startedBy: by });
    const handed = e.done(
      "task.handTo",
      { taskId: e.chat(FROM.kit), botId: "bo", text: "Help" },
      FROM.kit,
    );
    const made = ({ events }: typeof handed) =>
      String(events.find(({ kind }) => kind === "task.created")!.taskId);
    const main = e.done("task.main.new", { botId: "ada" }, FROM.kit);
    const chats: [what: string, taskId: string, whose: Who, name: string][] = [
      ["from before the team", before, "me", "the owner"],
      ["the owner's", e.chat(FROM.me), "me", "the owner"],
      ["one a device nobody marked began", e.chat(FROM.nobody), "me", "the owner"],
      ["another Owner's", e.chat(FROM.noor), "noor", "noor"],
      ["a Manager's", e.chat(FROM.kit), "kit", "kit"],
      ["a Manager's main chat", made(main), "kit", "kit"],
      ["a Member's", e.chat(FROM.sam), "sam", "sam"],
      ["one a bot started for a Member", made(started), "sam", "sam"],
      ["one a Manager handed on", made(handed), "kit", "kit"],
      ["a routine's of a Manager", e.ran(e.routine(FROM.kit), FROM.kit), "kit", "kit"],
      ["a routine's of the owner", e.ran(e.routine(FROM.me), FROM.me), "me", "the owner"],
      ["of one who left", e.chat({ ...FROM.kit, person: "theo" }), "me", "the owner"],
    ];
    e.db.exec("UPDATE people SET removed_at = 5 WHERE id = 'theo'");
    for (const [what, taskId, whose, name] of chats) {
      for (const [who, peer] of Object.entries(e.peers)) {
        const answer = await request(peer, "message.send", { taskId, text: "Hi" });
        const theirs = who === whose || (who === "marked" && whose === "me");
        expect(answer, `${who} in ${what}`).toMatchObject(
          theirs ? { ok: true } : who === "nobody" ? UNMARKED : chatOf(name),
        );
        peer.send({ t: "follow", stream: "task", taskId });
        const { task } = await until(
          peer,
          (frame) => frame.t === "task.snapshot" && frame.taskId === taskId,
        );
        peer.send({ t: "unfollow", stream: "task", taskId });
        const shown = task as Frame;
        expect([shown.cantWrite, shown.whose], `${who} in ${what}`).toEqual(
          theirs
            ? [undefined, undefined]
            : [
                true,
                who === "nobody" ? undefined : name === "the owner" ? { owner: true } : { name },
              ],
        );
      }
    }
  });

  it("#3617: every request that writes in a chat is held to whose it is, and what a role does with a chat is as before", async () => {
    const e = await engine();
    e.team();
    const { taskId, turnId } = e.running(e.chat(FROM.me), FROM.me, false);
    const queued = () =>
      e.done("message.send", { taskId, text: "Later" }, FROM.me).receipt.made[0]!;
    const writes: [kind: string, payload: Frame, t?: string][] = [
      ["message.send", { taskId, text: "Hi" }],
      ["message.settle", { taskId, commandId: `message-send:${"a".repeat(32)}` }],
      ["task.handTo", { taskId, botId: "bo", text: "Hi" }],
      ["queued.send-now", { messageId: queued() }],
      ["queued.take-back", { messageId: queued() }],
      ["call.start", { taskId }],
      ["file.put.begin", { taskId, name: "a.txt", size: 1 }, "call"],
      [
        "checkin.create",
        {
          ...{ botId: "ada", name: "Brief", text: "Brief", purpose: "brief", taskId },
          ...{ target: "one-task", schedule: SCHEDULE },
        },
      ],
    ];
    for (const [kind, payload, t] of writes) {
      for (const who of ["noor", "kit"] as const)
        expect(await request(e.peers[who], kind, payload, t), kind).toMatchObject(
          chatOf("the owner"),
        );
      expect(await request(e.peers.nobody, kind, payload, t), kind).toMatchObject(UNMARKED);
    }
    const kept = queued();
    const waiting = writes.flatMap(([, { messageId }]) => messageId ?? []);
    const roles: [kind: string, payload: Frame][] = [
      ["task.rename", { taskId, title: "Plans" }],
      ["task.pin", { taskId, pinned: true }],
      ...[...waiting, kept].map((messageId): [string, Frame] => ["queued.cancel", { messageId }]),
      ["turn.stop", { turnId }],
      ["task.archive", { taskId }],
      ["task.restore", { taskId }],
      ["task.delete", { taskId }],
    ];
    for (const [kind, payload] of roles) {
      expect(await request(e.peers.kit, kind, payload), kind).toMatchObject({ ok: true });
      if (kind === "turn.stop") e.done("turn.end", { turnId, status: "stopped" });
    }
  });

  it("#6634: only the chat's writer can attach or clear a page's app", async () => {
    const e = await engine();
    e.team();
    const taskId = e.chat(FROM.kit);
    const { events } = e.done("file.send", {
      taskId,
      name: "Page.html",
      type: "application/vnd.clawtrate.page",
      size: 3,
      hash: "a".repeat(64),
      caption: "",
    });
    const fileId = (events[0]!.payload.file as Frame).id;
    const page = { taskId, fileId };
    const { me, kit } = e.peers;
    expect(await request(me, "app.save-page", page)).toMatchObject(chatOf("kit"));
    const appId = e.done("app.save-page", { ...page, source: "<p>" }, FROM.kit).receipt.made[0];
    const removedAt = e.done("app.remove", { appId }, FROM.kit).events[0]!.occurredAt;
    for (const kind of ["app.restore", "app.purge"])
      expect(await request(me, kind, { appId, taskId: e.chat(FROM.me) })).toMatchObject(
        chatOf("kit"),
      );
    expect(await request(kit, "app.purge", { appId, removedAt })).toMatchObject({ ok: true });
  });

  it("#3617: a new name of the owner's or a person's is in whose chat it is", async () => {
    const e = await engine();
    e.team();
    const taskId = e.chat(FROM.me);
    expect(await request(e.peers.me, "owner.name.set", { name: "Theo" })).toMatchObject({
      ok: true,
    });
    expect(await request(e.peers.kit, "message.send", { taskId, text: "Hi" })).toMatchObject(
      chatOf("Theo"),
    );
    const { tasks } = await shellOf(e.peers.kit);
    expect(tasks.find(({ id }) => id === taskId)).toMatchObject({
      cantWrite: true,
      whose: { owner: true, name: "Theo" },
    });
  });

  it("#3617: a device nobody marked starts nothing with a team, and may again once it is marked", async () => {
    const e = await engine();
    e.team();
    const { nobody, marked } = e.peers;
    const starts: [kind: string, payload: Frame][] = [
      ["task.create", { botId: "ada" }],
      ["task.main.new", { botId: "ada" }],
      ["botTeam.chat", { teamId: "none" }],
      [
        "checkin.create",
        { botId: "ada", name: "A", text: "B", target: "new-task", schedule: SCHEDULE },
      ],
    ];
    for (const [kind, payload] of starts)
      expect(await request(nobody, kind, payload), kind).toMatchObject(UNMARKED);
    expect(await request(marked, "task.create", { botId: "ada" })).toMatchObject({ ok: true });
  });
});

describe("#3617: a bot's next main chat", () => {
  /** What the bot's main chat is made of when `from` starts one. */
  const next = (e: Awaited<ReturnType<typeof engine>>, from: From) => {
    const { events, receipt } = e.done("task.main.new", { botId: "ada" }, from);
    const taskId = receipt.made[0]!;
    const whose = e.record.view((state) => chatPerson(state, taskId));
    const said = events.flatMap(({ kind, taskId: at, payload }) =>
      kind === "message.sent"
        ? [{ here: at === taskId, text: payload.text, line: payload.line }]
        : [],
    );
    return { taskId, whose, said };
  };
  const line = (text: string, more: Frame) => [
    { here: true, text, line: { kind: "main-started", ...more } },
  ];

  it("#3617: it belongs to the person the last one belonged to, whoever starts it, and says who did when it was somebody else", async () => {
    const e = await engine();
    next(e, FROM.me);
    e.team();
    // One from before the team is the original owner's.
    expect(next(e, FROM.kit)).toMatchObject({
      whose: null,
      said: line("kit started a new main chat.", { name: "kit" }),
    });
    expect(next(e, FROM.me)).toMatchObject({ whose: null, said: [] });
    e.db.exec("UPDATE tasks SET person_id = 'kit' WHERE bot_id = 'ada' AND main = 1");
    expect(next(e, FROM.kit)).toMatchObject({ whose: "kit", said: [] });
    const { taskId, ...made } = next(e, FROM.noor);
    expect(made).toEqual({
      whose: "kit",
      said: line("noor started a new main chat.", { name: "noor" }),
    });
    for (const [who, peer] of Object.entries(e.peers)) {
      expect(await request(peer, "message.send", { taskId, text: "Hi" }), who).toMatchObject(
        who === "kit" ? { ok: true } : who === "nobody" ? UNMARKED : chatOf("kit"),
      );
      peer.send({ t: "follow", stream: "task", taskId });
      const { messages } = await until(
        peer,
        (frame) => frame.t === "task.snapshot" && frame.taskId === taskId,
      );
      // Whoever started it is told so on their own devices.
      const you = who === "noor" && { you: true };
      expect((messages as Frame[])[0], who).toMatchObject({ role: "system" });
      expect((messages as Frame[])[0]!.line, who).toEqual({
        ...{ kind: "main-started", name: "noor" },
        ...you,
      });
    }
    // The owner by their name, once they gave one.
    expect(next(e, FROM.me)).toMatchObject({
      whose: "kit",
      said: line("The owner started a new main chat.", { owner: true }),
    });
    await request(e.peers.me, "owner.name.set", { name: "Robin" });
    expect(next(e, FROM.me)).toMatchObject({
      whose: "kit",
      said: line("Robin started a new main chat.", { name: "Robin", owner: true }),
    });
  });

  it("#3617: once that person isn't in the team any more it is the starter's, with nothing said", async () => {
    const e = await engine();
    e.team();
    // The bot had none: it is the starter's.
    expect(next(e, FROM.kit)).toMatchObject({ whose: "kit", said: [] });
    e.db.exec("UPDATE people SET removed_at = 5 WHERE id = 'kit'");
    expect(next(e, FROM.noor)).toMatchObject({ whose: "noor", said: [] });
    e.db.exec("UPDATE people SET removed_at = 5 WHERE id = 'noor'");
    expect(next(e, FROM.me)).toMatchObject({ whose: null, said: [] });
  });

  it("#3617: with one person it is theirs, with nothing said, from any of their devices", async () => {
    const e = await engine();
    for (const from of [FROM.me, FROM.nobody, FROM.me]) {
      const { taskId, whose, said } = next(e, from);
      expect([whose, said]).toEqual([null, []]);
      expect(e.record.snapshot(taskId).messages).toEqual([]);
    }
  });
});

/** What is no words of a person's in a chat, and starts none, by what it is about. */
const WRITES_NOT = [
  // The run, and what waits or is there: whose each is decides (`notTheirs`), and a card has its own
  // rule (`maySettle`).
  ...["turn.stop", "turn.retry.cancel", "queued.cancel", "message.delete", "message.unlink"],
  ...["message.react", "message.save", "request.answer", "request.skip", "botTeam.stop"],
  // A chat's own name, place and model.
  ...["task.rename", "task.name.again", "task.pin", "task.mark", "task.unseen", "task.archive"],
  ...["tasks.archive", "tasks.restore"],
  ...["task.present"],
  ...["task.restore", "task.delete", "task.model.set"],
  // The app's own records, settings and versions leave its chat alone.
  ...["app.save", "app.rename", "app.pin", "app.opened", "app.remove", "app.write", "app.undo"],
  ...["app.values.set", "app.version.use", "app.version.setAside", "app.access.set"],
  "widget.remove",
  // A file on from its first piece, by the person who began it.
  ...["file.put.piece", "file.put.end", "file.keep", "file.drop"],
  // A call on from its start.
  ...["call.settle", "call.end", "call.heard", "call.feedback"],
  // A routine's words and Run now go by whose the routine is, and the rest of it by the role.
  ...["checkin.update", "checkin.line.undo", "checkin.run", "checkin.run.reviewed"],
  ...["checkin.keep", "checkin.claim", "checkin.confirmTeam"],
  ...["checkin.enable", "checkin.disable", "checkin.skip", "checkin.remove", "checkin.restore"],
  // A chat's notes go by whose the chat is, where they are changed.
  ...["bot.memory.share", "bot.memory.unshare"],
  ...["bot.memory.item", "bot.memory.edit", "bot.memory.restore", "bot.memory.revert"],
  ...["bot.memory.import", "bot.memory.undo-import"],
  ...["bot.memory.add", "bot.memory.write", "bot.memory.remove", "bot.memory.put-back"],
  // Bots, and what they have.
  ...["bot.create", "bot.duplicate", "bot.rename", "bot.rename.undo", "bot.runs-on.undo"],
  ...["bot.run-setting.undo", "bot.setting.undo", "bot.make.undo", "bot.update", "bot.relocate"],
  ...["bot.picture", "bot.remove", "bot.restore", "bot.purge", "bots.deleted.said", "bots.move"],
  ...["bot.file.write", "bot.kept-always.remove", "bot.reference.add", "bot.reference.remove"],
  ...["bot.skill.add", "bot.skill.remove", "bot.skill.undo", "botTeam.create", "botTeam.update"],
  "botTeam.pause",
  ...["botTeam.remove", "botTeam.restore", "library.share", "library.edit", "library.rename"],
  ...["library.switch", "library.delete", "library.restore", "library.undo"],
  ...["bot.skill.remove-checked", "library.delete-checked"],
  ...["profile.memory.item", "profile.memory.edit", "profile.memory.add"],
  ...["profile.memory.write", "profile.memory.remove", "profile.memory.put-back"],
  // Bringing bots over is the original owner's alone.
  ...["import.start", "import.stop", "import.settle", "import.undo.bot", "import.undo.task"],
  // Agent programs, subscriptions and the question a bot's page asks one.
  ...["agent.ask", "agent.ask.stop", "agent.ask.subscriptions", "agents.look", "agent.install"],
  ...[
    "agent.update",
    "agent.sign-in",
    "agent.sign-in.stop",
    "agent.sign-in.away",
    "agent.sign-in.code",
  ],
  ...["agent.sign-in.away.stop", "limits.read", "subscription.add", "subscription.rename"],
  ...["subscription.remove", "subscription.add.undo", "subscription.default.set"],
  "subscription.home.confirm",
  // Accounts, and the places in Slack and Discord: only who linked one starts work there.
  ...["grant.set", "grant.remove", "connection.understands", "connection.connect"],
  ...["connection.reconnect", "connection.scope.add", "connection.scope.remove"],
  ...["connection.finish", "connection.cancel", "connection.disconnect.ask"],
  ...["connection.disconnect", "connection.forget", "connection.refresh", "serviceLinks.start"],
  ...["serviceLinks.channel", "serviceLinks.finish", "serviceLinks.confirm", "serviceLinks.cancel"],
  ...["serviceLinks.bot", "serviceLinks.use", "serviceLinks.read", "serviceLinks.unlink"],
  ...["serviceLinks.retry", "serviceLinks.waiting", "serviceLinks.run", "serviceLinks.post"],
  ...["serviceLinks.dismiss", "serviceLinks.again"],
  // The people, their devices, the engine and its computer.
  ...["owner.name.set", "person.role.set", "person.remove", "person.invite"],
  ...["person.invite.cancel", "person.device.code", "device.code.create", "device.revoke"],
  ...["device.join.answer", "device.here", "device.rename", "device.owner.set"],
  ...["device.owner.ask", "device.owner.get", "device.owner.drop", "device.owner.unmark"],
  "device.activity.set",
  "device.push.set",
  ...["device.push.clear", "machine.code.create", "machine.remove", "machine.move.allow"],
  "machine.models",
  ...["settings.set", "setting.undo", "sharing.off", "tunnel.on", "tunnel.off", "tunnel.look"],
  ...["lan.on", "lan.off", "key.renew", "engine.update.check", "engine.update", "computer.set"],
  "computer.task.end",
  "copied.answer",
  ...["computer.level", "computer.level.undo", "computer.settings", "computer.view"],
  ...["computer.control", "computer.input", "computer.stop"],
];

it("#3617: every command and call either writes in a chat, starts one or a routine, or is known to do neither", () => {
  const every = [...Object.keys(COMMAND_SCOPES), ...Object.keys(CALL_SCOPES)];
  // A new one fails here until it is sorted: into `WRITES` or `STARTS` in `whose.ts`, or above.
  expect([...WRITES, ...STARTS, ...WRITES_NOT].sort()).toEqual(every.sort());
});

describe("#3617: a device nobody marked, with a team", () => {
  /** All a device may ask for with these scopes, but for what needs the owner's own app. */
  const asks = (table: Readonly<Record<string, Scope>>) =>
    Object.keys(table).filter((kind) => table[kind] !== "owner");

  it("#3617: it changes nothing, whatever it asks for, and may again once it is marked", async () => {
    const e = await engine();
    const taskId = e.chat(FROM.me);
    e.team();
    const { nobody, marked } = e.peers;
    const at = () => e.db.prepare("SELECT max(sequence) AS at FROM events").get()!.at;
    const before = at();
    const refusals = [
      unmarkedWrites(undefined),
      unmarkedChanges(undefined),
      "Only the owner can do this.",
      "not allowed",
    ];
    const taken: string[] = [];
    for (const [t, table] of [
      ["command", COMMAND_SCOPES],
      ["call", CALL_SCOPES],
    ] as const)
      for (const kind of asks(table)) {
        const { ok, reason } = await request(nobody, kind, { taskId, botId: "ada" }, t);
        if (ok === true || !refusals.includes(String(reason))) taken.push(kind);
      }
    // What is left names no message, run, card or call here, or is about its own mark, place and reading.
    expect(taken.sort()).toEqual([
      "agent.ask.subscriptions",
      "agents.look",
      "botTeam.stop",
      "bots.deleted.said",
      "call.end",
      "call.heard",
      "call.settle",
      "connection.understands",
      "device.activity.set",
      "device.here",
      "device.owner.ask",
      "device.owner.drop",
      "device.owner.get",
      "device.push.clear",
      "device.push.set",
      "limits.read",
      "machine.models",
      "queued.send-now",
      "queued.send-with",
      "queued.take-back",
      "request.answer",
      "task.present",
      "task.unseen",
      "tunnel.look",
      "turn.stop",
    ]);
    expect(at()).toBe(before);
    for (const [kind, payload] of [
      ["task.pin", { taskId, pinned: true }],
      ["bot.update", { botId: "ada", rules: { deny: ["web"] } }],
    ] as const) {
      expect(await request(nobody, kind, payload), kind).toMatchObject(CHANGES_NOTHING);
      expect(await request(marked, kind, payload), kind).toMatchObject({ ok: true });
    }
  });

  it("#3617: its app is told that it only reads, and what it can't change, until it is marked", async () => {
    const e = await engine();
    const { taskId } = e.running(e.chat(FROM.me), FROM.nobody);
    const { nobody, marked, kit, me } = e.peers;
    const told = async (peer: Peer) => {
      const { onlyReads, cantMakeBots, tasks } = await shellOf(peer);
      const { cantChange, cantDelete } = tasks.find(({ id }) => id === taskId)!;
      peer.send({ t: "follow", stream: "task", taskId });
      const { messages } = await until(
        peer,
        (frame) => frame.t === "task.snapshot" && frame.taskId === taskId,
      );
      peer.send({ t: "unfollow", stream: "task", taskId });
      const message = (messages as Frame[])[0]!;
      return [onlyReads, cantMakeBots, cantChange, cantDelete, message.cantChange];
    };
    const [all, nothing] = [true, undefined].map((each) => Array(5).fill(each));
    expect(await told(nobody)).toEqual(nothing);
    e.team();
    expect(await told(nobody)).toEqual(all);
    for (const peer of [me, marked, kit]) expect(await told(peer)).toEqual(nothing);
    // Also once everyone else is gone, and until it is marked.
    for (const personId of ["noor", "kit", "sam"])
      expect(await request(me, "person.remove", { personId })).toMatchObject({ ok: true });
    expect(await told(nobody)).toEqual(all);
    const device = e.db
      .prepare("SELECT id FROM devices WHERE person_id IS NULL AND owner_device = 0")
      .get()!;
    await markOwn(me, nobody, String(device.id));
    expect(await told(nobody)).toEqual(nothing);
  });

  it("#3617: it allows and declines no card, and its app is told so and who can", async () => {
    const e = await engine();
    e.team();
    for (const whose of ["me", "sam"] as const) {
      const { taskId, turnId } = e.running(e.chat(FROM[whose]), FROM[whose]);
      const requestId = e.ask(turnId, "approval");
      e.peers.nobody.send({ t: "follow", stream: "task", taskId });
      const { requests } = await until(
        e.peers.nobody,
        (frame) => frame.t === "task.snapshot" && frame.taskId === taskId,
      );
      const card = (requests as Frame[]).find(({ id }) => id === requestId)!;
      expect(card.you).toEqual({ answer: false, decline: false, team: true });
      expect(card.canAnswer).toEqual([{ owner: true }, { name: "noor" }, { name: "kit" }]);
      for (const answer of [{ optionId: "allow_once" }, { optionId: "decline" }, { text: "Go" }])
        expect(
          await request(e.peers.nobody, "request.answer", { turnId, requestId, answer }),
        ).toMatchObject(CHANGES_NOTHING);
      expect(await request(e.peers.nobody, "request.skip", { turnId, requestId })).toMatchObject(
        CHANGES_NOTHING,
      );
      expect(e.record.view((state) => state.request(turnId, requestId))?.status).toBe("open");
    }
  });

  it("#3617: it stops a run under way, and takes back no message that waits", async () => {
    const e = await engine();
    e.team();
    const { taskId, turnId } = e.running(e.chat(FROM.sam), FROM.sam, false);
    const waits = e.done("message.send", { taskId, text: "And then?" }, FROM.sam).receipt.made[0]!;
    const next = e.record.view((state) => state.turnOfMessage(waits))!.id;
    const { nobody } = e.peers;
    expect(await request(nobody, "turn.stop", { turnId: next })).toMatchObject(CHANGES_NOTHING);
    expect(await request(nobody, "queued.cancel", { messageId: waits })).toMatchObject(
      CHANGES_NOTHING,
    );
    expect(await request(nobody, "turn.stop", { turnId })).toMatchObject({ ok: true });
  });

  it("#3617: it only reads until it is marked also once everyone in the team is removed", async () => {
    const e = await engine();
    e.team();
    const taskId = e.chat(FROM.me);
    for (const personId of ["noor", "kit", "sam"])
      expect(await request(e.peers.me, "person.remove", { personId })).toMatchObject({ ok: true });
    const message = { taskId, text: "Hi" };
    expect(await request(e.peers.nobody, "message.send", message)).toMatchObject(UNMARKED);
    expect(
      await request(e.peers.nobody, "bot.update", { botId: "ada", rules: { deny: ["web"] } }),
    ).toMatchObject(CHANGES_NOTHING);
    const { tasks } = await shellOf(e.peers.nobody);
    expect(tasks.find(({ id }) => id === taskId)).toMatchObject({ cantWrite: true });
    for (const peer of [e.peers.me, e.peers.marked])
      expect(await request(peer, "message.send", message)).toMatchObject({ ok: true });
  });

  it("#3617: with nobody else left it can still be marked, and then writes and changes what it may", async () => {
    const e = await engine();
    e.team();
    const taskId = e.chat(FROM.me);
    for (const personId of ["noor", "kit", "sam"])
      expect(await request(e.peers.me, "person.remove", { personId })).toMatchObject({ ok: true });
    const { nobody, me } = e.peers;
    expect(await nobody.call("device.owner.get")).toMatchObject({
      value: { mine: false, app: true },
    });
    const rules = { botId: "ada", rules: { deny: ["web"] } };
    expect(await request(nobody, "bot.update", rules)).toMatchObject(CHANGES_NOTHING);
    const device = e.db
      .prepare("SELECT id FROM devices WHERE person_id IS NULL AND owner_device = 0")
      .get()!;
    await markOwn(me, nobody, String(device.id));
    expect(await nobody.call("device.owner.get")).toMatchObject({ value: { mine: true } });
    const { tasks } = await shellOf(nobody);
    expect(tasks.find(({ id }) => id === taskId)).not.toHaveProperty("cantWrite");
    const message = { taskId, text: "Hi" };
    expect(await request(nobody, "message.send", message)).toMatchObject({ ok: true });
    expect(await request(nobody, "bot.update", rules)).toMatchObject({ ok: true });
  });

  it("#3617: with one person on the engine it does all it may today", async () => {
    const e = await engine();
    const { nobody } = e.peers;
    const { taskId, turnId } = e.running(e.chat(FROM.me), FROM.me);
    const requestId = e.ask(turnId, "approval");
    for (const [kind, payload] of [
      ["request.answer", { turnId, requestId, answer: { optionId: "allow_once" } }],
      ["task.pin", { taskId, pinned: true }],
      ["bot.update", { botId: "ada", rules: { deny: ["web"] } }],
      ["settings.set", { turnLimitMinutes: 30 }],
    ] as const)
      expect(await request(nobody, kind, payload), kind).toMatchObject({ ok: true });
  });
});

describe("#3617: what waits in a chat, in each app's list", () => {
  /** For whom the chat waits by each list, and for what: "question", "approval" or nobody there. */
  const waits = async (peers: Partial<Record<Who | "marked", Peer>>, taskId: string) => {
    const lists = await Promise.all(
      Object.entries(peers).map(async ([who, peer]) => {
        const task = (await shellOf(peer)).tasks.find(({ id }) => id === taskId)!;
        const kind = (task.asking as { kind: string } | undefined)?.kind;
        // For anyone else it is listed as going on, by an app from before it could wait for others too.
        expect(task, who).toMatchObject(
          kind === undefined
            ? { status: "running", waitingFor: null, waitsForOthers: true }
            : { status: "waiting", waitingFor: kind },
        );
        if (kind !== undefined) expect(task).not.toHaveProperty("waitsForOthers");
        return [who, kind] as const;
      }),
    );
    return Object.fromEntries(lists.map(([who, kind]) => [who, kind]));
  };
  const nobody = { me: undefined, marked: undefined, noor: undefined, kit: undefined };
  const allowing = { me: "approval", marked: "approval", noor: "approval", kit: "approval" };
  const mapped = <T>(whom: object, value: T): Record<string, T> =>
    Object.fromEntries(Object.keys(whom).map((who) => [who, value]));

  it("#3617: a question waits only for the person whose chat it is, and an approval for everyone who may allow it, also beside a question that isn't theirs", async () => {
    const e = await engine();
    e.team();
    const { taskId, turnId } = e.running(e.chat(FROM.sam), FROM.sam);
    e.ask(turnId, "question");
    expect(await waits(e.peers, taskId)).toEqual({ ...nobody, sam: "question", nobody: undefined });
    e.ask(turnId, "approval");
    expect(await waits(e.peers, taskId)).toEqual({
      ...allowing,
      sam: "question",
      nobody: undefined,
    });
    // A Member's chat that waits for the owner alone waits for nothing of the Member's.
    const other = e.running(e.chat(FROM.sam), FROM.sam);
    e.ask(other.turnId, "approval");
    expect(await waits(e.peers, other.taskId)).toEqual({
      ...allowing,
      sam: undefined,
      nobody: undefined,
    });
    // Once Sam is removed, the question is the original owner's.
    e.db.exec("UPDATE people SET removed_at = 5 WHERE id = 'sam'");
    const { me, marked, kit } = e.peers;
    expect(await waits({ me, marked, kit }, taskId)).toEqual({
      me: "question",
      marked: "question",
      kit: "approval",
    });
  });

  it("#3617: a question left from a run that is over leaves the chat idle for everyone else", async () => {
    const e = await engine();
    e.team();
    const { taskId, turnId } = e.running(e.chat(FROM.sam), FROM.sam);
    e.ask(turnId, "question");
    e.end(turnId);
    const listed = async (peer: Peer) =>
      (await shellOf(peer)).tasks.find(({ id }) => id === taskId);
    expect(await listed(e.peers.sam)).toMatchObject({ status: "waiting", waitingFor: "question" });
    for (const who of ["me", "kit"] as const) {
      const task = await listed(e.peers[who]);
      expect(task, who).toMatchObject({ status: "idle", waitingFor: null, waitsForOthers: true });
      expect(task).not.toHaveProperty("asking");
    }
  });

  it("#3617: a question still waits for the person whose chat it is once they are a Member, and says how to go on where its run can't take their answer", async () => {
    const e = await engine();
    e.team();
    // Several people's words began it, with more than a Member's rights.
    const { taskId, turnId } = e.starts(e.read(e.running(e.chat(FROM.kit), FROM.kit)), "bo");
    const requestId = e.ask(turnId, "question");
    const { me, kit, noor } = e.peers;
    expect(await waits({ me, noor, kit }, taskId)).toEqual({
      ...{ me: undefined, noor: undefined, kit: "question" },
    });
    e.done("person.role.set", { personId: "kit", role: "member" }, FROM.me);
    const now = await e.enter("kit");
    expect(await waits({ me, noor, kit: now }, taskId)).toEqual({
      ...{ me: undefined, noor: undefined, kit: "question" },
    });
    const typed = { turnId, requestId, answer: { text: "Friday" } };
    expect(await request(now, "request.answer", typed)).toMatchObject({
      reason: RUN_TAKES_NO_ANSWER,
    });
    // What the refusal says to do is theirs to do.
    expect(await request(now, "turn.stop", { turnId })).toMatchObject({ ok: true });
  });

  it("#3617: an open app is told at once that a removed person's question waits for the original owner", async () => {
    const e = await engine();
    e.team();
    const { taskId, turnId } = e.running(e.chat(FROM.sam), FROM.sam);
    e.ask(turnId, "question");
    const { me } = e.peers;
    me.send({ t: "follow", stream: "shell" });
    const listed = (waitsForOthers: boolean) => (frame: Frame) =>
      frame.t === "shell" &&
      (frame.tasks as Frame[]).some(
        (task) => task.id === taskId && (task.waitsForOthers === true) === waitsForOthers,
      );
    await until(me, listed(true));
    me.send({ t: "command", id: "gone", kind: "person.remove", payload: { personId: "sam" } });
    const { tasks } = await until(me, listed(false));
    expect((tasks as Frame[]).find(({ id }) => id === taskId)).toMatchObject({
      ...{ status: "waiting", waitingFor: "question", asking: { kind: "question" } },
    });
  });

  it("#3617: the owner's other marked device is told also of what only their own app allows", async () => {
    const e = await engine();
    for (const team of [false, true]) {
      if (team) e.team();
      const { taskId, turnId } = e.running(e.chat(FROM.me), FROM.me);
      e.ask(turnId, "approval", { ownerOnly: true });
      const { me, marked } = e.peers;
      expect(await waits({ me, marked }, taskId)).toEqual({ me: "approval", marked: "approval" });
    }
  });

  it("#8155: only the writer sees a helper's unanswered question after Stop, and a secret stays closed", async () => {
    const e = await engine();
    e.team();
    const members = ["ada", "bo"].map((botId) => ({ botId, role: "Plans" }));
    const team = { name: "Trips", leadBotId: "ada", route: "open", members };
    const teamId = e.done("botTeam.create", team).receipt.made[0]!;
    const taskId = String(e.done("botTeam.chat", { teamId }, FROM.kit).events[0]!.taskId);
    const lead = e.running(taskId, FROM.kit);
    for (const secret of [false, true]) {
      const { turnId } = e.starts(lead, "bo");
      e.ask(turnId, "question", { secret });
      e.done("turn.end", { turnId, status: "stopped" });
    }
    for (const [name, peer] of Object.entries(e.peers)) {
      const { value } = await request(peer, "botTeam.asked", { taskId }, "read");
      const { asked } = value as { asked: Frame[] };
      expect(
        asked.map((item) => item.openQuestion),
        name,
      ).toEqual([name === "kit", false]);
    }
  });

  it("#3617: a routine's run and a bot asked in a bot team's chat wait only for whom the list says, and go on for everyone else", async () => {
    const e = await engine();
    e.team();
    const { events, receipt } = e.done("checkin.run", { checkInId: e.routine(FROM.kit) }, FROM.kit);
    const run = String(events.find(({ kind }) => kind === "message.sent")!.payload.messageId);
    const { id, taskId } = e.record.view((state) => state.turnOfMessage(run))!;
    e.done("turn.begin", { turnId: id, subscriptionId: "codex", canSteer: true });
    expect(receipt.status).toBe("accepted");
    const members = ["ada", "bo"].map((botId) => ({ botId, role: "Plans" }));
    const team = { name: "Trips", leadBotId: "ada", route: "lead", members };
    const teamId = e.done("botTeam.create", team).receipt.made[0]!;
    const chat = String(e.done("botTeam.chat", { teamId }, FROM.kit).events[0]!.taskId);
    const asked = e.starts(e.running(chat, FROM.kit), "bo");
    const checkInId = e.record.view((state) => state.message(run))!.checkInId!;
    const told = async () => {
      const each = Object.entries(e.peers).map(async ([who, peer]) => {
        const reads = [
          await request(peer, "checkin.runs", { checkInId }, "read"),
          await request(peer, "checkins.runs", {}, "read"),
        ].map(({ value }) => (value as { runs: { turn: Frame }[] }).runs[0]!.turn);
        // For anyone else it is a run that goes on.
        for (const turn of reads) expect(turn.state, who).toBe("running");
        expect(reads[1], who).toEqual(reads[0]);
        const { value } = await request(peer, "botTeam.asked", { taskId: chat }, "read");
        const [bo] = (value as { asked: Frame[] }).asked;
        return [who, [reads[0]!.waiting, bo!.state]];
      });
      return Object.fromEntries(await Promise.all(each));
    };
    const [on, waiting] = [
      [undefined, "working"],
      [true, "waiting"],
    ];
    const nobodys = { me: on, marked: on, noor: on, kit: on, sam: on, nobody: on };
    expect(await told()).toEqual(nobodys);
    // One that was answered waits for nobody, also beside one that does.
    for (const turnId of [id, asked.turnId]) {
      const requestId = e.ask(turnId, "approval");
      const answer = { turnId, requestId, answer: { optionId: "allow_once" } };
      expect(await request(e.peers.me, "request.answer", answer)).toMatchObject({ ok: true });
      e.ask(turnId, "question");
    }
    expect(await told()).toEqual({ ...nobodys, kit: waiting });
    expect(await waits(e.peers, taskId)).toEqual({
      ...{ ...nobody, nobody: undefined, sam: undefined },
      kit: "question",
    });
    for (const turnId of [id, asked.turnId]) e.ask(turnId, "approval");
    expect(await told()).toEqual({ ...nobodys, ...mapped(allowing, waiting) });
  });

  it("#6700: a routine's run behind one that asks waits for an answer only of whoever may give it, and for earlier work to anyone else", async () => {
    const e = await engine();
    e.team();
    const checkInId = e.routine(FROM.kit, "one-task");
    const taskId = e.ran(checkInId, FROM.kit);
    const { events } = e.done("message.send", { taskId, text: "Count the shelves" }, FROM.kit);
    const sent = events.find(({ kind }) => kind === "message.sent")!.payload.messageId;
    const turnId = e.record.view((state) => state.turnOfMessage(String(sent)))!.id;
    e.done("turn.begin", { turnId, subscriptionId: "codex", canSteer: true });
    e.done("checkin.run", { checkInId }, FROM.kit);
    const told = async () => {
      const each = Object.entries(e.peers).map(async ([who, peer]) => {
        const { value } = await request(peer, "checkin.runs", { checkInId }, "read");
        return [who, (value as { runs: { turn: Frame }[] }).runs[0]!.turn.waitsOn];
      });
      return Object.fromEntries(await Promise.all(each));
    };
    const work = mapped(e.peers, "work");
    expect(await told()).toEqual(work);
    e.ask(turnId, "question");
    expect(await told()).toEqual({ ...work, kit: "answer" });
    e.ask(turnId, "approval");
    expect(await told()).toEqual({ ...work, ...allowing });
  });

  it("#3617: with one person, an email and a card for the owner wait for them on a device that isn't marked too, and with a second person they don't", async () => {
    const e = await engine();
    const { me, marked, nobody } = e.peers;
    const mail = { from: "ada@example.com", to: ["robin@example.com"], subject: "Hi", body: "Hi" };
    const cards = [
      { byOwner: true },
      { action: { kind: "tool", mail: { ...mail, digest: "d", state: "waiting" } } },
    ];
    const both = { me: "approval", marked: "approval" };
    for (const team of [false, true]) {
      if (team) e.team();
      for (const card of cards) {
        const { taskId, turnId } = e.running(e.chat(FROM.me), FROM.me);
        const requestId = e.ask(turnId, "approval", card);
        expect(await waits({ me, marked, nobody }, taskId)).toEqual({
          ...both,
          nobody: team ? undefined : "approval",
        });
        nobody.send({ t: "follow", stream: "task", taskId });
        const { requests } = await until(
          nobody,
          (frame) => frame.t === "task.snapshot" && frame.taskId === taskId,
        );
        const shown = (requests as Frame[]).find(({ id }) => id === requestId)!;
        expect(shown.you).toEqual(
          team ? { answer: false, decline: false, team: true } : { answer: false, decline: true },
        );
        expect(shown).not.toHaveProperty("canAnswer");
      }
    }
  });

  it("#3617: with one person on the engine it waits for every device", async () => {
    const e = await engine();
    const { taskId, turnId } = e.running(e.chat(FROM.me), FROM.me);
    e.ask(turnId, "question");
    const { me, marked, nobody } = e.peers;
    expect(await waits({ me, marked, nobody }, taskId)).toEqual({
      me: "question",
      marked: "question",
      nobody: "question",
    });
  });
});

describe("#3617: what a brief lists as waiting", () => {
  it("#3617: it lists and counts only what waits for the person it is for, and nobody's routine is the owner's", async () => {
    const e = await engine();
    e.db.exec("UPDATE bots SET permissions = 'ask'");
    const daily = (from: From) =>
      e.done(
        "checkin.create",
        {
          ...{ botId: "ada", name: "Brief", text: "Brief", purpose: "brief", target: "new-task" },
          ...{ reads: [{ kind: "questions" }, { kind: "tasks" }], schedule: SCHEDULE },
          deliver: { chat: true, phone: false },
        },
        from,
      ).receipt.made[0]!;
    const nobodys = daily(FROM.nobody);
    const asks = (from: From, ...kinds: ("question" | "approval")[]) => {
      const { taskId, turnId } = e.running(e.chat(from), from);
      return { taskId, ids: kinds.map((kind) => e.ask(turnId, kind)) };
    };
    /** What the brief of the routine's run is handed: its questions, the chats that wait, and counts. */
    const brief = (checkInId: string) => {
      const { events } = e.done("checkin.run", { checkInId });
      const sent = events.find(({ kind }) => kind === "message.sent")!;
      const messageId = String(sent.payload.messageId);
      const { id: turnId, taskId } = e.record.view((state) => state.turnOfMessage(messageId))!;
      e.done("turn.begin", { turnId, subscriptionId: "codex", canSteer: true });
      const read = readMaterial(e.record, { botId: "ada", taskId, turnId, asksChanges: true });
      expect(read).toHaveProperty("value");
      const { questions, tasks, read: counts } = (read as { value: BriefMaterial }).value;
      e.end(turnId);
      return {
        questions: questions!.map(({ requestId }) => requestId),
        tasks: tasks!.map((task) => task.taskId).toSorted(),
        prompts: tasks!.map((task) => task.prompt).filter((prompt) => prompt !== "Which?"),
        totals: [counts.questions?.total, counts.approvals?.total],
      };
    };
    const mine = asks(FROM.me, "question");
    // With one person everything is listed, a chat by what it waits on first.
    const both = asks(FROM.me, "question", "approval");
    expect(brief(nobodys)).toMatchObject({
      ...{ questions: [...mine.ids, both.ids[0]], tasks: [], totals: [2, 0] },
    });
    e.team();
    const sams = asks(FROM.sam, "question", "approval");
    const kits = asks(FROM.kit, "approval");
    const owners = {
      ...{ questions: [...mine.ids, both.ids[0]], totals: [2, 2] },
      tasks: [sams.taskId, kits.taskId].toSorted(),
    };
    expect(brief(nobodys)).toMatchObject(owners);
    expect(brief(daily(FROM.me))).toMatchObject(owners);
    expect(brief(daily(FROM.sam))).toMatchObject({
      ...{ questions: [sams.ids[0]], tasks: [], totals: [1, 0] },
    });
    // A Manager may allow in every chat, also beside someone else's question.
    expect(brief(daily(FROM.kit))).toMatchObject({
      ...{ questions: [], totals: [0, 3] },
      tasks: [both.taskId, sams.taskId, kits.taskId].toSorted(),
    });
    // Where the owner's own card waits too, it is told with the words of the one they may allow.
    const { turnId } = e.running(e.chat(FROM.me), FROM.me);
    e.ask(turnId, "approval", { byOwner: true, prompt: "Send it?" });
    e.ask(turnId, "approval", { prompt: "Run it?" });
    expect(brief(daily(FROM.me)).prompts).toEqual(["Send it?"]);
    expect(brief(daily(FROM.kit)).prompts).toEqual(["Run it?"]);
  });
});

describe("#3617: a card in someone else's chat", () => {
  it("#3617: a question is answered and skipped only by the person whose chat it is, and each app is told so", async () => {
    const e = await engine();
    e.team();
    for (const [whose, name] of [
      ["me", "the owner"],
      ["kit", "kit"],
      ["sam", "sam"],
    ] as const) {
      const { taskId, turnId } = e.running(e.chat(FROM[whose]), FROM[whose]);
      const answer = { text: "Friday" };
      for (const [who, peer] of Object.entries(e.peers)) {
        const theirs = who === whose || (who === "marked" && whose === "me");
        const requestId = e.ask(turnId, "question");
        peer.send({ t: "follow", stream: "task", taskId });
        const { requests } = await until(
          peer,
          (frame) => frame.t === "task.snapshot" && frame.taskId === taskId,
        );
        peer.send({ t: "unfollow", stream: "task", taskId });
        const card = (requests as Frame[]).find(({ id }) => id === requestId)!;
        expect(card.you, `${who} in ${name}'s`).toEqual({
          answer: theirs,
          decline: theirs,
          team: true,
        });
        if (!theirs)
          expect(card.canAnswer).toEqual([name === "the owner" ? { owner: true } : { name }]);
        const said = theirs ? { ok: true } : who === "nobody" ? UNMARKED : chatOf(name);
        if (!theirs)
          expect(await request(peer, "request.skip", { turnId, requestId })).toMatchObject(said);
        expect(
          await request(peer, "request.answer", { turnId, requestId, answer }),
          `${who} in ${name}'s`,
        ).toMatchObject(said);
      }
      e.end(turnId);
    }
  });

  it("#3617: an Owner or a Manager allows or declines there as their role says, and types nothing", async () => {
    const e = await engine();
    e.team();
    const { turnId } = e.running(e.chat(FROM.me), FROM.me);
    for (const who of ["noor", "kit"] as const) {
      for (const optionId of ["allow_once", "decline"]) {
        const requestId = e.ask(turnId, "approval");
        const typed = { turnId, requestId, answer: { text: "Do it later" } };
        expect(await request(e.peers[who], "request.answer", typed)).toMatchObject(
          chatOf("the owner"),
        );
        const chosen = { turnId, requestId, answer: { optionId } };
        expect(await request(e.peers[who], "request.answer", chosen)).toMatchObject({ ok: true });
      }
    }
    const requestId = e.ask(turnId, "approval");
    const typed = { turnId, requestId, answer: { text: "Do it later" } };
    expect(await request(e.peers.me, "request.answer", typed)).toMatchObject({ ok: true });
  });

  it("#3617: an approval there takes typed words only from the person whose chat it is", async () => {
    const e = await engine();
    e.team();
    const { turnId } = e.running(e.chat(FROM.me), FROM.me);
    const requestId = e.ask(turnId, "approval");
    const answers = (peer: Peer, answer: Frame) =>
      request(peer, "request.answer", { turnId, requestId, answer });
    for (const optionId of ["allow_all", "", 1, null])
      expect(
        await answers(e.peers.kit, { optionId, text: "Do it later" }),
        String(optionId),
      ).toMatchObject(chatOf("the owner"));
    expect(e.record.view((state) => state.request(turnId, requestId))?.status).toBe("open");
    // A choice the card offers is only that choice.
    const chosen = { optionId: "allow_once", text: "Do it later" };
    expect(await answers(e.peers.kit, chosen)).toMatchObject({ ok: true });
    expect(e.record.view((state) => state.request(turnId, requestId))?.answer).toEqual({
      optionId: "allow_once",
    });
    const next = e.ask(turnId, "approval");
    const typed = { turnId, requestId: next, answer: { optionId: "allow_all", text: "Later" } };
    expect(await request(e.peers.me, "request.answer", typed)).toMatchObject({ ok: true });
  });

  it("#3617: once their role is a Member's, a question in their chat is still theirs to answer and an approval no longer theirs to allow", async () => {
    const e = await engine();
    e.team();
    const { turnId } = e.running(e.chat(FROM.kit), FROM.kit);
    const [question, approval] = [e.ask(turnId, "question"), e.ask(turnId, "approval")];
    e.db.exec("UPDATE people SET role = 'member' WHERE id = 'kit'");
    const answers = (requestId: string, answer: Frame) =>
      request(e.peers.kit, "request.answer", { turnId, requestId, answer });
    expect(await answers(approval, { optionId: "allow_once" })).toMatchObject({
      reason: "Only a Manager or the owner can allow this.",
    });
    expect(await answers(question, { text: "Friday" })).toMatchObject({ ok: true });
  });

  it("#3617: a Member answers a question of a run in their chat that someone else's words began only once it has ended", async () => {
    const e = await engine();
    e.team();
    const { turnId } = e.running(e.chat(FROM.sam), FROM.kit);
    const requestId = e.ask(turnId, "question");
    const typed = { turnId, requestId, answer: { text: "Friday" } };
    expect(await request(e.peers.sam, "request.answer", typed)).toMatchObject({
      reason: RUN_TAKES_NO_ANSWER,
    });
    // Nobody else's either, so it waits for them.
    expect(await request(e.peers.kit, "request.answer", typed)).toMatchObject(chatOf("sam"));
    e.end(turnId);
    expect(await request(e.peers.sam, "request.answer", typed)).toMatchObject({ ok: true });
  });
});

it("#3617: a Member answers a question in their chat of a run held as a Member's for several people's words, and no approval there", async () => {
  const e = await engine();
  e.team();
  const sams = e.read(e.running(e.chat(FROM.sam), FROM.sam));
  const { taskId, turnId } = e.starts(sams, "bo");
  expect(e.record.view((state) => state.chatFrom(taskId))).toBe("sam");
  const [question, approval] = [e.ask(turnId, "question"), e.ask(turnId, "approval")];
  const answers = (peer: Peer, requestId: string, answer: Frame) =>
    request(peer, "request.answer", { turnId, requestId, answer });
  const typed = { text: "Friday" };
  expect(await answers(e.peers.kit, question, typed)).toMatchObject(chatOf("sam"));
  expect(await answers(e.peers.sam, approval, { optionId: "allow_once" })).toMatchObject({
    reason: "Only a Manager or the owner can allow this.",
  });
  expect(await answers(e.peers.sam, approval, { optionId: "decline" })).toMatchObject({
    ok: false,
  });
  expect(await answers(e.peers.sam, question, typed)).toMatchObject({ ok: true });
  // The run still asks before every change, and changes no settings.
  expect(e.record.view((state) => asksForWords(state, turnId))).toBe(true);
});

describe("#3617: a routine is the person's its words are from", () => {
  it("#3617: only they change what it says or run it now, and a Manager changes its time, pauses and removes it", async () => {
    const e = await engine();
    e.team();
    for (const [whose, name] of [
      ["me", "the owner"],
      ["kit", "kit"],
    ] as const) {
      const checkInId = e.routine(FROM[whose]);
      const words = { checkInId, text: "Plan it all" };
      for (const [who, peer] of Object.entries(e.peers)) {
        if (who === "sam") continue;
        const theirs = who === whose || (who === "marked" && whose === "me");
        const one = (await request(peer, "checkin.get", { checkInId }, "read")).value as Frame;
        const page = await request(peer, "checkins.list", { botId: "ada" }, "read");
        const listed = (page.value as { checkIns: Frame[] }).checkIns.find(
          ({ id }) => id === checkInId,
        )!;
        const shown = theirs
          ? [undefined, undefined]
          : [
              true,
              who === "nobody" ? undefined : whose === "me" ? { owner: true } : { name: whose },
            ];
        for (const each of [one, listed]) expect([each.cantReword, each.whose]).toEqual(shown);
        if (theirs) continue;
        const said = who === "nobody" ? UNMARKED : routineOf(name);
        expect(await request(peer, "checkin.update", words), who).toMatchObject(said);
        expect(await request(peer, "checkin.run", { checkInId }), who).toMatchObject(said);
        // #6571: nor what its runs are given to read.
        const files = { checkInId, files: [] };
        expect(await request(peer, "checkin.update", files), who).toMatchObject(said);
        // The words as they are, sent along with a new time, change nothing of them.
        const time = {
          checkInId,
          text: "Plan",
          schedule: { kind: "once", at: Date.now() + 90_000_000 + ids },
        };
        const may = who === "nobody" ? CHANGES_NOTHING : { ok: true };
        expect(await request(peer, "checkin.update", time), who).toMatchObject(may);
        for (const kind of ["checkin.disable", "checkin.enable"])
          expect(await request(peer, kind, { checkInId }), who).toMatchObject(may);
      }
      const its = e.peers[whose];
      expect(await request(its, "checkin.update", words)).toMatchObject({ ok: true });
      expect(await request(its, "checkin.run", { checkInId })).toMatchObject({ ok: true });
      expect(await request(e.peers.kit, "checkin.remove", { checkInId })).toMatchObject({
        ok: true,
      });
    }
  });

  it("#6571: the files of a chat are offered to a routine only by whom its save takes them from", async () => {
    const e = await engine();
    const NAME = "Delivery.xlsx";
    /** A chat of `from`'s with a file they sent there. */
    const chatWith = (from: From) => {
      const taskId = e.chat(from);
      const { made } = e.done("message.send", { taskId, text: "Here." }, from).receipt;
      const id = randomUUID();
      e.db
        .prepare(
          `INSERT INTO files (id, task_id, message_id, name, type, size, hash, created_at)
           VALUES (?, ?, ?, ?, 'text/plain', 1, ?, 1)`,
        )
        .run(id, taskId, made[0]!, NAME, "a".repeat(64));
      return { taskId, id };
    };
    const find = (peer: Peer, taskId: string) =>
      request(peer, "checkin.files", { taskId, text: `Count ${NAME}.` }, "read");
    const create = (peer: Peer, files: string[]) => {
      const words = { botId: "ada", name: "Stock", text: "Count it.", target: "new-task" };
      const schedule = { kind: "every", ms: 3_600_000, anchor: 0 };
      return request(peer, "checkin.create", { ...words, schedule, files });
    };
    const NOTHING = { ok: true, value: { uses: [], choose: [] } };
    const NOT_HERE = {
      ok: false,
      reason: "A file chosen for this routine isn't here any more. Remove it and add it again.",
    };

    // With no team, every device that may change routines is the one person's.
    const alone = chatWith(FROM.me);
    for (const who of ["me", "kit", "nobody"] as const)
      expect(await find(e.peers[who], alone.taskId), who).toMatchObject({
        value: { uses: [{ id: alone.id, name: NAME }] },
      });

    e.team();
    const chats = { me: alone, noor: chatWith(FROM.noor), kit: chatWith(FROM.kit) };
    const sams = chatWith(FROM.sam);
    for (const [who, peer] of Object.entries(e.peers)) {
      for (const [whose, { taskId, id }] of Object.entries({ ...chats, sam: sams })) {
        const at = `${who} in ${whose}'s`;
        const found = await find(peer, taskId);
        // A Member makes no routine, and so asks for none of this, in their own chat either.
        if (who === "sam") {
          expect(found, at).toMatchObject({ ok: false, reason: "not allowed" });
          continue;
        }
        const theirs = who === whose || (who === "marked" && whose === "me");
        if (!theirs) expect(found, at).toMatchObject(NOTHING);
        else expect(found, at).toMatchObject({ value: { uses: [{ id, name: NAME }], choose: [] } });
        // What isn't offered isn't taken either, also by its id.
        const saved = await create(peer, [id]);
        if (theirs) expect(saved, `${at}: ${String(saved.reason)}`).toMatchObject({ ok: true });
        else expect(saved, at).toMatchObject(who === "nobody" ? UNMARKED : NOT_HERE);
      }
    }
    // Where there is no such chat, it says so, as for anyone.
    expect(await find(e.peers.kit, "none")).toMatchObject({
      ...{ ok: false, reason: "That task does not exist." },
    });

    // Everyone reads what a routine keeps by name, as its words, and only its person copies it.
    const checkInId = String(((await create(e.peers.kit, [chats.kit.id])).made as string[])[0]);
    for (const [who, peer] of Object.entries(e.peers)) {
      const { value } = await request(peer, "checkin.get", { checkInId }, "read");
      const [kept, ...more] = (value as { files: Frame[] }).files;
      expect(more).toEqual([]);
      expect(kept, who).toEqual({
        ...{ id: expect.any(String), name: NAME, type: "text/plain", size: 1 },
        from: chats.kit.id,
      });
      const copy = await create(peer, [String(kept!.id)]);
      if (who === "kit") expect(copy).toMatchObject({ ok: true });
      else expect(copy.ok, who).toBe(false);
    }

    // Whether the bot can run with a file is told in any chat, but only of one that is the asker's.
    const mark = e.db.prepare("INSERT INTO meta (key, value) VALUES (?, 'mail')");
    for (const key of ["-in:" + chats.kit.taskId, "-in:" + checkInId, ":ada"])
      mark.run("google-read" + key);
    e.db.exec("UPDATE bots SET agent = 'opencode', model = NULL WHERE id = 'ada'");
    const [{ id: keptId }] = (await request(e.peers.kit, "checkin.get", { checkInId }, "read").then(
      ({ value }) => (value as { files: { id: string }[] }).files,
    )) as [{ id: string }];
    for (const [who, peer] of Object.entries(e.peers)) {
      for (const { taskId } of [chats.me, chats.kit]) {
        const asked = { taskId, text: "", files: [keptId, chats.kit.id] };
        const { value } = await request(peer, "checkin.files", asked, "read");
        const held = (value as { held?: { why: string; files: string[] } } | undefined)?.held;
        if (who !== "kit") expect(held, who).toBeUndefined();
        else expect(held?.files.sort()).toEqual([keptId, chats.kit.id].sort());
        if (who === "kit")
          expect(held?.why).toMatch(/^\S+ can't run on OpenCode\. Choose another /);
      }
    }
  });

  it("#3617: its runs go on in the chat it keeps while both are one person's, else in a new chat of its person's", async () => {
    const e = await engine();
    const checkInId = e.routine(FROM.me, "one-task");
    const first = e.ran(checkInId, FROM.me);
    e.team();
    expect(e.ran(checkInId, FROM.me)).toBe(first);
    e.done("checkin.update", { checkInId, text: "Plan it all" }, FROM.kit);
    const next = e.ran(checkInId, FROM.kit);
    expect(next).not.toBe(first);
    expect(e.record.view((state) => state.chatFrom(next))).toBe("kit");
    expect(e.ran(checkInId, FROM.kit)).toBe(next);
  });
});

it("#3617: once someone is removed their chats and routines are the original owner's, and each open app says so at once", async () => {
  const e = await engine();
  e.team();
  const taskId = e.chat(FROM.sam);
  const checkInId = e.routine(FROM.sam);
  const { me, kit } = e.peers;
  kit.send({ t: "follow", stream: "shell" });
  /** The next shell that says the chat is `whose`. */
  const says = (whose: Frame) =>
    until(kit, (frame) =>
      ((frame.tasks ?? []) as Frame[]).some(
        (task) => task.id === taskId && JSON.stringify(task.whose) === JSON.stringify(whose),
      ),
    );
  await says({ name: "sam" });
  expect(await request(me, "person.remove", { personId: "sam" })).toMatchObject({ ok: true });
  await says({ owner: true });
  const words = { checkInId, text: "Plan it all" };
  const message = { taskId, text: "Hi" };
  expect(await request(kit, "message.send", message)).toMatchObject(chatOf("the owner"));
  expect(await request(kit, "checkin.update", words)).toMatchObject(routineOf("the owner"));
  expect(await request(me, "message.send", message)).toMatchObject({ ok: true });
  expect(await request(me, "checkin.update", words)).toMatchObject({ ok: true });
  expect(await request(me, "checkin.run", { checkInId })).toMatchObject({ ok: true });
});

it("#3617: a bot's own tools write in another chat, and change what a routine says, only for the person whose it is", async () => {
  const e = await engine();
  e.team();
  const kits = e.running(e.chat(FROM.kit), FROM.kit);
  const mine = e.running(e.chat(FROM.me), FROM.me);
  const by = { botId: "ada", taskId: kits.taskId, turnId: kits.turnId, tool: "start_task" };
  const { events } = e.done("task.start", { botId: "ada", text: "Help", startedBy: by });
  const started = String(events.find(({ kind }) => kind === "task.created")!.taskId);
  const write = ({ taskId, turnId }: typeof kits) =>
    e.commit("task.write", {
      ...{ botId: "ada", taskId: started, text: "More" },
      from: { taskId, turnId },
    }).receipt;
  expect(write(mine).error).toBe(
    "That task is someone else's, so you can't send to it here. Say so in your reply.",
  );
  expect(write(kits).status).toBe("accepted");
  const checkInId = e.routine(FROM.kit);
  const change = ({ taskId }: typeof kits, fields: Frame) =>
    e.commit("checkin.bot.change", { botId: "ada", taskId, checkInId, ...fields }).receipt;
  const words = { change: "message", text: "Plan it all" };
  expect(change(mine, words).error).toBe(SOMEONE_ELSES);
  expect(change(mine, { change: "paused" }).status).toBe("accepted");
  expect(change(kits, words).status).toBe("accepted");
});

it("#3617: several people's words are never the owner's: a bot given them writes in no chat and changes no routine", async () => {
  const e = await engine();
  e.team();
  /** A task of bo's that a run of bo's started in that person's own chat, and theirs so. */
  const own = (from: From) => {
    const lead = e.starts(e.running(e.chat(from), from), "bo");
    return e.starts(lead, "bo", "bo").taskId;
  };
  const [owners, sams] = [own(FROM.me), own(FROM.sam)];
  const mine = e.routine(FROM.me, "new-task", "bo");
  const write = ({ taskId, turnId }: { taskId: string; turnId: string }, to: string) =>
    e.commit("task.write", { botId: "bo", taskId: to, text: "More", from: { taskId, turnId } })
      .receipt;
  const reword = ({ taskId }: { taskId: string }) =>
    e.commit("checkin.bot.change", {
      ...{ botId: "bo", taskId, checkInId: mine },
      ...{ change: "message", text: "Plan it all" },
    }).receipt;
  const ELSEWHERE =
    "That task is someone else's, so you can't send to it here. Say so in your reply.";
  // Sam's second chat read someone else's, and then sent a message to bo.
  const mixed = e.starts(e.read(e.running(e.chat(FROM.sam), FROM.sam)), "bo");
  expect(write(mixed, owners).error).toBe(ELSEWHERE);
  expect(write(mixed, sams).error).toBe(ELSEWHERE);
  expect(reword(mixed).error).toBe(SOMEONE_ELSES);
  // With only Sam's words it writes in Sam's, and still not in the owner's.
  const only = e.starts(e.running(e.chat(FROM.sam), FROM.sam), "bo");
  expect(write(only, owners).error).toBe(ELSEWHERE);
  expect(write(only, sams).status).toBe("accepted");
  expect(reword(only).error).toBe(SOMEONE_ELSES);
  const owns = e.starts(e.running(e.chat(FROM.me), FROM.me), "bo");
  expect(write(owns, owners).status).toBe("accepted");
  expect(reword(owns).status).toBe("accepted");
});

it("#3617: a chat a bot starts with several people's words is the person's whose chat it came from", async () => {
  const e = await engine();
  e.team();
  const from = (taskId: string) => e.record.view((state) => state.chatFrom(taskId));
  for (const [whose, kept] of [
    ["sam", "sam"],
    ["me", null],
  ] as const) {
    const lead = e.read(e.running(e.chat(FROM[whose]), FROM[whose]), READ_MEMBERS);
    const bos = e.starts(lead, "bo");
    expect(from(bos.taskId)).toBe(kept);
    expect(from(e.starts(bos, "bo", "bo").taskId)).toBe(kept);
  }
});

describe("#3617: a routine a bot makes or rewords in a run given several people's words", () => {
  const several = (e: Awaited<ReturnType<typeof engine>>, id: string) =>
    e.record.view((state) => state.checkInSpeaker(id));

  it("#3617: it is the person's whose message the run answers, also once that chat is deleted", async () => {
    const e = await engine();
    e.team();
    const kits = e.read(e.running(e.chat(FROM.kit), FROM.kit));
    const checkInId = e.schedules(kits).made[0]!;
    // Its runs still count as holding several people's words.
    expect(several(e, checkInId)).toMatchObject({ person: "several", allowed: "manage" });
    e.end(kits.turnId);
    e.done("task.delete", { taskId: kits.taskId }, FROM.kit);
    const words = { checkInId, text: "Look twice" };
    const { me, kit } = e.peers;
    expect(await request(me, "checkin.update", words)).toMatchObject(routineOf("kit"));
    expect(await request(me, "checkin.run", { checkInId })).toMatchObject(routineOf("kit"));
    expect(await request(me, "checkin.claim", { checkInId })).toMatchObject({
      reason: "This routine belongs to kit.",
    });
    const { value } = await request(me, "checkin.get", { checkInId }, "read");
    expect(value).toMatchObject({ cantReword: true, whose: { name: "kit" } });
    expect(value).not.toHaveProperty("nobodys");
    const ran = e.ran(checkInId, FROM.kit);
    expect(e.record.view((state) => state.chatFrom(ran))).toBe("kit");
    expect(await request(kit, "checkin.update", words)).toMatchObject({ ok: true });
  });

  it("#3617: it is turned off with that person's others when they are removed", async () => {
    const e = await engine();
    e.team();
    const checkInId = e.schedules(e.read(e.running(e.chat(FROM.kit), FROM.kit))).made[0]!;
    const mine = e.schedules(e.read(e.running(e.chat(FROM.me), FROM.me))).made[0]!;
    e.done("person.remove", { personId: "kit" }, FROM.me);
    const on = (id: string) => e.record.view((state) => state.checkIn(id))!.enabled;
    expect([on(checkInId), on(mine)]).toEqual([false, true]);
    expect(await request(e.peers.me, "checkin.run", { checkInId })).toMatchObject({ ok: true });
  });

  it("#3617: a run with a removed person's words makes none, in a chat still running and in a routine turned on again", async () => {
    const e = await engine();
    e.team();
    const checkInId = e.routine(FROM.kit, "one-task");
    const taskId = e.ran(checkInId, FROM.kit);
    const kits = e.running(e.chat(FROM.kit), FROM.kit);
    e.done("person.remove", { personId: "kit" }, FROM.me);
    const none = { status: "refused", error: NOT_MANAGING };
    expect(e.schedules(kits)).toMatchObject(none);
    e.done("checkin.enable", { checkInId }, FROM.noor);
    const { events } = e.done("checkin.run", { checkInId }, FROM.me);
    const sent = events.find((event) => event.kind === "message.sent")!;
    expect(sent.taskId).toBe(taskId);
    const turnId = e.record.view((state) =>
      state.turnOfMessage(String(sent.payload.messageId)),
    )!.id;
    e.done("turn.begin", { turnId, subscriptionId: "codex", canSteer: true });
    expect(e.schedules({ taskId, turnId })).toMatchObject(none);
    expect(e.db.prepare("SELECT id FROM check_ins").all()).toEqual([{ id: checkInId }]);
    // The original owner's own message there makes one, as in any chat of theirs.
    e.end(turnId);
    expect(e.schedules(e.running(taskId, FROM.me))).toMatchObject({ status: "accepted" });
  });

  it("#3617: once the person whose it is becomes a Member, its runs have no more than a Member's rights", async () => {
    const e = await engine();
    e.team();
    const kits = e.schedules(e.read(e.running(e.chat(FROM.kit), FROM.kit))).made[0]!;
    const mine = e.schedules(e.read(e.running(e.chat(FROM.me), FROM.me))).made[0]!;
    const allowed = () => [kits, mine].map((id) => several(e, id).allowed);
    expect(allowed()).toEqual(["manage", "manage"]);
    e.done("person.role.set", { personId: "kit", role: "member" }, FROM.me);
    expect(allowed()).toEqual(["operate", "manage"]);
    const { events } = e.done("checkin.run", { checkInId: kits }, FROM.kit);
    const sent = events.find((event) => event.kind === "message.sent")!;
    expect(sent.payload.speaker).toMatchObject({ allowed: "operate" });
  });

  it("#3617: the original owner's is theirs, and one nobody's own message led to isn't made", async () => {
    const e = await engine();
    e.team();
    const mine = e.read(e.running(e.chat(FROM.me), FROM.me));
    const checkInId = e.schedules(mine).made[0]!;
    const words = { checkInId, text: "Look twice" };
    expect(await request(e.peers.kit, "checkin.update", words)).toMatchObject(
      routineOf("the owner"),
    );
    expect(await request(e.peers.me, "checkin.update", words)).toMatchObject({ ok: true });
    const bos = e.starts(e.read(e.running(e.chat(FROM.kit), FROM.kit)), "bo");
    expect(e.schedules(bos, "bo")).toMatchObject({ status: "refused", error: RUN_READ_OTHERS });
  });

  it("#3617: one it rewords for them stays theirs, and Undo puts back whose words it had", async () => {
    const e = await engine();
    e.team();
    const checkInId = e.routine(FROM.kit);
    const { taskId } = e.read(e.running(e.chat(FROM.kit), FROM.kit));
    const { events } = e.done("checkin.bot.change", {
      ...{ botId: "ada", taskId, checkInId },
      ...{ change: "message", text: "Plan it all" },
    });
    expect(several(e, checkInId)).toMatchObject({ person: "several" });
    const words = { checkInId, text: "Look" };
    expect(await request(e.peers.me, "checkin.update", words)).toMatchObject(routineOf("kit"));
    const line = events.find(({ kind }) => kind === "message.sent")!;
    const undo = { messageId: String(line.payload.messageId) };
    expect(await request(e.peers.kit, "checkin.line.undo", undo)).toMatchObject({ ok: true });
    expect(several(e, checkInId)).toMatchObject({ person: "kit" });
  });

  it("#3617: with one person on the engine it is made and reworded as before", async () => {
    const e = await engine();
    const lead = e.running(e.chat(FROM.me), FROM.me);
    const bos = e.starts(lead, "bo");
    const checkInId = e.schedules(bos, "bo").made[0]!;
    e.done("checkin.bot.change", {
      ...{ botId: "bo", taskId: bos.taskId, checkInId },
      ...{ change: "message", text: "Plan it all" },
    });
    expect(e.record.view((state) => state.checkIn(checkInId))?.text).toBe("Plan it all");
  });
});

it("#3617: Undo of a bot's change to what a routine says is its person's alone, and of its time or a pause goes by the roles", async () => {
  const e = await engine();
  e.team();
  for (const [whose, name, other] of [
    ["me", "the owner", "kit"],
    ["kit", "kit", "me"],
  ] as const) {
    const checkInId = e.routine(FROM[whose]);
    const hourly = { kind: "every", ms: 3_600_000, anchor: 0 };
    e.done("checkin.update", { checkInId, schedule: hourly }, FROM[whose]);
    const { taskId } = e.running(e.chat(FROM[whose]), FROM[whose]);
    const change = (fields: Frame) => {
      const by = { botId: "ada", taskId, checkInId };
      const { events } = e.done("checkin.bot.change", { ...by, ...fields });
      const line = events.find(({ kind }) => kind === "message.sent")!;
      return { messageId: String(line.payload.messageId) };
    };
    const undo = (who: "me" | "kit" | "nobody", line: Frame) =>
      request(e.peers[who], "checkin.line.undo", line);
    const words = change({ change: "message", text: "Plan it all" });
    expect(await undo(other, words)).toMatchObject(routineOf(name));
    expect(await undo("nobody", words)).toMatchObject(UNMARKED);
    expect(await undo(whose, words)).toMatchObject({ ok: true });
    const time = change({
      change: "schedule",
      schedule: { kind: "every", ms: 7_200_000, anchor: 0 },
    });
    expect(await undo("nobody", time)).toMatchObject(CHANGES_NOTHING);
    expect(await undo(other, time)).toMatchObject({ ok: true });
    expect(await undo(other, change({ change: "paused" }))).toMatchObject({ ok: true });
  }
});

it("#3617: on an engine with one person nothing of whose a chat is shows and nothing is refused, on a marked device or not", async () => {
  const e = await engine();
  for (const peer of [e.peers.me, e.peers.marked, e.peers.nobody]) {
    const { taskId, turnId } = e.running(e.chat(FROM.me), FROM.me);
    const checkInId = e.routine(FROM.me);
    const each: [kind: string, payload: Frame][] = [
      ["message.send", { taskId, text: "Hi" }],
      ["task.handTo", { taskId, botId: "bo", text: "Hi" }],
      ["task.create", { botId: "ada" }],
      ["checkin.update", { checkInId, text: "Plan it all" }],
      ["checkin.run", { checkInId }],
      [
        "request.answer",
        { turnId, requestId: e.ask(turnId, "question"), answer: { text: "Friday" } },
      ],
      [
        "request.answer",
        { turnId, requestId: e.ask(turnId, "approval"), answer: { text: "Later" } },
      ],
      ["request.skip", { turnId, requestId: e.ask(turnId, "question") }],
    ];
    for (const [kind, payload] of each)
      expect(await request(peer, kind, payload), kind).toMatchObject({ ok: true });
    const routines = await request(peer, "checkins.list", { botId: "ada" }, "read");
    const { tasks } = await shellOf(peer);
    expect(JSON.stringify([tasks, routines])).not.toMatch(/"(cantWrite|cantReword|whose)"/);
    e.end(turnId);
  }
});

it("#8156: only the person who can write in the source chat can branch it and write in the new one", async () => {
  const e = await engine();
  e.team();
  const { taskId, turnId } = e.running(e.chat(FROM.sam), FROM.sam);
  e.done("turn.hand", { turnId, told: [] });
  const messageId = randomUUID();
  e.done("turn.message", { turnId, messageId, text: "Here", whole: true });
  e.end(turnId);
  for (const peer of [e.peers.me, e.peers.kit])
    expect(await request(peer, "task.branch", { taskId, messageId })).toMatchObject(chatOf("sam"));
  const result = await request(e.peers.sam, "task.branch", { taskId, messageId });
  expect(result).toMatchObject({ ok: true });
  const [key] = result.made as string[];
  expect(e.record.view((state) => chatPerson(state, key!))).toBe("sam");
});

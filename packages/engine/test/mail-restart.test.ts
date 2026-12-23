// An email card left waiting by an engine that stopped has no call left to send it. The next start
// closes it before any app is let in, so it never takes a Send. Its work waits here for an update
// that has not decided (`activation.ts`): apps are in, and the turn the card belongs to has not yet
// been taken up. Nothing reaches the stand-in for Gmail.
import { mkdirSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ScriptedAgent, type AgentAdapter } from "@clawtrate/agents";
import { expect, it, onTestFinished } from "vitest";
import { signInGoogle } from "../../../apps/desktop/src/host/google.ts";
import { tempDir } from "../../../test/temp-dir.ts";
import { ENGINE_PROTOCOL, openRecord, SESSION_OPEN_WAIT_MS, startEngine } from "../src/index.ts";
import { writeSwitch } from "../src/record-switch.ts";
import { createFileStore } from "../src/tools/files.ts";
import { SCHEMA_VERSION } from "../src/schema.ts";
import { processStartedAt, UPDATE_LOCK } from "../src/update.ts";
import { googleServer } from "./google-server.ts";
import { connect, manualClock, owner, SECRET, type Frame, type Peer } from "./socket.ts";

const DESK = "desk@example.com";
const ENV = { ENGINE_TEST: "yes" };
const CARD_CLOSED = "That question is no longer open.";
/** The card left waiting, closed unanswered: its email never went. */
const CLOSED = { id: "mail-waiting", status: "closed", mail: "waiting" };
/** Both emails once a start settled them: the approved one not confirmed, the other closed. */
const SETTLED = [{ id: "mail-sending", status: "answered", mail: "unconfirmed" }, CLOSED];

async function until(peer: Peer, match: (frame: Frame) => boolean): Promise<Frame> {
  for (;;) {
    const frame = await peer.next();
    if (match(frame)) return frame;
  }
}

let ids = 0;
/** A command on `peer`, and its result. */
async function command(peer: Peer, kind: string, payload: Frame): Promise<Frame> {
  const id = `c-${++ids}`;
  peer.send({ t: "command", id, kind, payload });
  return until(peer, (frame) => frame.t === "result" && frame.id === id);
}

/** A call on `peer`, its value, as the desktop app makes it. */
const calls = (peer: Peer) => ({
  async call(kind: string, payload: Frame) {
    const id = `call-${++ids}`;
    peer.send({ t: "call", kind, payload, id });
    const answer = await until(peer, (frame) => frame.id === id);
    if (!answer.ok) throw new Error(String(answer.reason));
    return answer.value;
  },
});

/** The shell as the engine says it now. */
async function shell(peer: Peer): Promise<Frame> {
  peer.send({ t: "follow", stream: "shell" });
  return until(peer, (frame) => frame.t === "shell");
}

/** A program folder an update switched to 2.0.0, with the update's lock held by this process. */
function heldUpdate(home: string): string {
  const root = join(tempDir("engine-program-"), "program");
  for (const version of ["1.0.0", "2.0.0"]) mkdirSync(join(root, version), { recursive: true });
  symlinkSync("2.0.0", join(root, "current"));
  writeSwitch({
    from: "1.0.0",
    to: "2.0.0",
    kept: undefined,
    home,
    schema: SCHEMA_VERSION,
    migrates: false,
  });
  const startedAt = processStartedAt(process.pid);
  writeFileSync(
    join(root, UPDATE_LOCK),
    `${process.pid}${startedAt === undefined ? "" : ` ${startedAt}`}\n`,
  );
  return root;
}

type Card = { id: string; status: string; mail: string | null };

/** The email cards the home's record keeps, read while no engine holds it. */
function cards(home: string): Card[] {
  const db = new DatabaseSync(join(home, "record.sqlite"), { readOnly: true });
  try {
    return db
      .prepare(
        `SELECT id, status, json_extract(action_json, '$.mail.state') AS mail FROM requests
         ORDER BY rowid`,
      )
      .all() as Card[];
  } finally {
    db.close();
  }
}

/** The ids of the devices paired with the engine, as its list gives them to the owner. */
async function devices(peer: Peer): Promise<string[]> {
  const id = `read-${++ids}`;
  peer.send({ t: "read", id, kind: "devices.list", payload: {} });
  const answer = await until(peer, (frame) => frame.t === "answer" && frame.id === id);
  return (answer.value as Frame[]).map((each) => String(each.id));
}

/** The events about requests the record keeps, read while no engine holds it. */
function requestEvents(home: string): number {
  const db = new DatabaseSync(join(home, "record.sqlite"), { readOnly: true });
  try {
    return Number(
      db.prepare("SELECT COUNT(*) AS n FROM events WHERE kind LIKE 'request.%'").get()?.n,
    );
  } finally {
    db.close();
  }
}

/**
 * A home whose engine stopped while its bot's turn ran with an email card waiting ("mail-waiting")
 * and, when `sending`, one approved and on its way ("mail-sending"). The account is connected by
 * the owner, with Send at Ask for the bot. With `files`, each card has a file of its own. With
 * `ended`, it stopped instead right after each of four emails ended on its card (`ENDS`), and as a
 * fifth had no card yet. Each email's entry in the account's history was still under way.
 */
async function stoppedWithEmail(
  options: { sending?: boolean; files?: boolean; ended?: boolean } = {},
) {
  const remote = await googleServer();
  onTestFinished(remote.close);
  remote.fake.address = DESK;
  const google = { ...remote.google, groups: ["mail"] as const };
  const clock = manualClock();
  clock.jump(1_000_000);
  const home = join(tempDir("mail-restart-"), "h");
  // Its turns begin and never get past opening a session.
  let opening!: () => void;
  const opened = new Promise<void>((resolve) => (opening = resolve));
  const agent = new ScriptedAgent({ turns: [] });
  const stuck: AgentAdapter = {
    kind: agent.kind,
    capabilities: () => agent.capabilities(),
    openSession: () => (opening(), new Promise(() => {})),
  };
  const first = await startEngine({
    home,
    ownerSecret: SECRET,
    agents: new Map([["codex", stuck]]),
    env: ENV,
    clock,
    google,
  });
  onTestFinished(() => first.close());
  const me = await owner(first.port);
  const made = await command(me, "bot.create", { name: "Ada", job: "", agent: "codex" });
  const botId = (made.made as string[])[0]!;
  me.send({ t: "follow", stream: "shell" });
  await until(
    me,
    (frame) =>
      frame.t === "shell" &&
      (frame.bots as Frame[]).some((bot) => bot.id === botId && bot.status === "ready"),
  );
  const task = await command(me, "task.create", { botId });
  const taskId = (task.made as string[])[0]!;
  const asking = await owner(first.port);
  await signInGoogle(
    calls(asking),
    { kind: "connection.connect", groups: ["mail"] },
    { remote: false },
    new AbortController().signal,
    remote.browser,
  );
  const now = await shell(asking);
  const connectionId = (now.connections as Frame[]).find((each) => each.address === DESK)!
    .id as string;
  const ask = { connectionId, botId, capability: "send", mode: "ask", reviewed: now.sequence };
  expect(await command(asking, "grant.set", ask)).toMatchObject({ ok: true });
  expect(await command(me, "message.send", { taskId, text: "Write to the ferry" })).toMatchObject({
    ok: true,
  });
  await opened;
  let closed = false;
  const closing = first.close().then(() => (closed = true));
  while (!closed) {
    clock.advance(SESSION_OPEN_WAIT_MS);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  await closing;

  // The cards its call opened, as the record keeps them: the call itself ended with the process.
  const record = openRecord(join(home, "record.sqlite"));
  const turnId = record.snapshot(taskId).turns.at(-1)!.id;
  const card = (requestId: string, subject: string) => ({
    turnId,
    requestId,
    kind: "approval",
    prompt: `Send this email from ${DESK}?`,
    options: [
      { id: "send", label: "Send" },
      { id: "decline", label: "Don't send" },
    ],
    status: "open",
    action: {
      kind: "access",
      mail: {
        from: DESK,
        to: ["ferry@example.com"],
        cc: [],
        bcc: [],
        subject,
        body: "Open at noon.",
        digest: (requestId === "mail-waiting" ? "a" : "b").repeat(64),
        state: "waiting",
      },
    },
  });
  let n = 0;
  const commit = (kind: string, payload: Frame) =>
    record.commit({ id: `left-${++n}`, kind, payload, at: clock.now() }).receipt.status;
  const store = createFileStore(home);
  /** The card opened, with a file that holds its own id. */
  const opens = (requestId: string, subject: string) => {
    const bytes = Buffer.from(requestId);
    const file = { name: "note.txt", type: "text/plain", size: bytes.length };
    const mailFiles = options.files && [{ ...file, hash: store.hold(bytes) }];
    record.beginConnectionAccess({ connectionId, botId, capability: "send", requestId });
    return commit("turn.request", {
      ...card(requestId, subject),
      ...(mailFiles && { mailFiles }),
    });
  };
  const fileOf = (requestId: string) =>
    record.snapshot(taskId).requests.find(({ id }) => id === requestId)?.action?.mail?.files?.[0]
      ?.id;
  let files: { sending: string | undefined; waiting: string | undefined };
  try {
    expect(record.snapshot(taskId).turns.at(-1)?.status).toBe("running");
    const approves = (requestId: string) => {
      expect(opens(requestId, "Approved")).toBe("accepted");
      const approved = {
        turnId,
        requestId,
        answer: { optionId: "send" },
        digest: "b".repeat(64),
      };
      expect(commit("request.answer", approved)).toBe("accepted");
    };
    if (options.sending) approves("mail-sending");
    if (options.ended) {
      const ends = (requestId: string, state: string, receipt?: string) => {
        approves(requestId);
        const ended = { turnId, requestId, state, ...(receipt && { receipt }) };
        expect(commit("mail.state", ended)).toBe("accepted");
      };
      ends("mail-sent", "sent", "sent-1");
      ends("mail-refused", "not-sent");
      ends("mail-lost", "unconfirmed");
      // Its call still lives as the owner turns sending off, which ends its card with the grant.
      expect(opens("mail-off", "Hours")).toBe("accepted");
      record.pendingMail.set("mail-off", { turnId, connectionId, digest: "b".repeat(64) });
      const { sequence: reviewed } = record.shell();
      expect(commit("grant.set", { ...ask, mode: "off", reviewed })).toBe("accepted");
      const none = { connectionId, botId, requestId: "mail-none" };
      record.beginConnectionAccess({ ...none, capability: "send" });
    } else expect(opens("mail-waiting", "Hours")).toBe("accepted");
    files = { sending: fileOf("mail-sending"), waiting: fileOf("mail-waiting") };
  } finally {
    record.close();
  }
  const root = heldUpdate(home);
  /** The next start of the engine, its work held until the update decides. */
  const start = async () => {
    const engine = await startEngine({
      home,
      ownerSecret: SECRET,
      agents: new Map([["codex", stuck]]),
      env: ENV,
      clock,
      google,
      version: "2.0.0",
      programRoot: root,
    });
    onTestFinished(() => engine.close());
    return engine;
  };
  return { remote, home, taskId, turnId, botId, connectionId, files, start };
}

/** Each email's entry in the account's history, oldest first, read while no engine holds the record. */
function history(home: string) {
  const db = new DatabaseSync(join(home, "record.sqlite"), { readOnly: true });
  try {
    return db
      .prepare(
        "SELECT request_id, outcome, item_count, unconfirmed FROM connection_log ORDER BY id",
      )
      .all()
      .map((row) => Object.values(row));
  } finally {
    db.close();
  }
}

/** The owner's app, which reads emails, as the desktop app says as it connects. */
async function app(port: number): Promise<Peer> {
  const peer = await owner(port);
  peer.send({
    t: "call",
    id: "reads-mail",
    kind: "connection.understands",
    payload: { mail: true, mailFiles: true },
  });
  expect(await until(peer, (frame) => frame.id === "reads-mail")).toMatchObject({ ok: true });
  return peer;
}

/** The task's turns and email cards as an app following it is sent them. */
async function shownTo(peer: Peer, taskId: string) {
  peer.send({ t: "follow", stream: "task", taskId });
  const shown = await until(
    peer,
    (frame) => frame.t === "task.snapshot" && frame.taskId === taskId,
  );
  return {
    turns: (shown.turns as Frame[]).map((turn) => turn.status),
    requests: (shown.requests as Frame[]).map(({ id, status, action }) => ({
      id,
      status,
      mail: (action as { mail?: { state: string } }).mail?.state,
    })),
  };
}

/** Send on the email card waiting when the engine stopped, from `peer`. */
const send = (peer: Peer, turnId: string) =>
  command(peer, "request.answer", {
    turnId,
    requestId: "mail-waiting",
    answer: { optionId: "send" },
    digest: "a".repeat(64),
  });

it("#4348: an engine that stops with an email waiting starts with its card closed before the first app is let in, and a Send on it is refused", async () => {
  const s = await stoppedWithEmail();
  const engine = await s.start();
  const me = await app(engine.port);
  // The turn not yet taken up, and the card already closed unanswered, as the first app is sent
  // it: the request ended before anyone approved it.
  expect(await shownTo(me, s.taskId)).toEqual({
    turns: ["running"],
    requests: [CLOSED],
  });
  expect(await send(me, s.turnId)).toMatchObject({ ok: false, reason: CARD_CLOSED });

  // A paired device, and one marked as the owner's, as a phone is: refused the same.
  const codes = calls(me);
  const pair = async (name: string) => {
    const { code } = (await codes.call("device.code.create", {})) as { code: string };
    const known = new Set(await devices(me));
    const peer = await connect(engine.port);
    peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, pair: { code, name } });
    expect(await peer.next()).toMatchObject({ t: "welcome" });
    const deviceId = (await devices(me)).find((id) => !known.has(id))!;
    return { peer, deviceId };
  };
  const desk = await pair("Desk");
  expect(await send(desk.peer, s.turnId)).toMatchObject({ ok: false, reason: CARD_CLOSED });
  const phone = await pair("Phone");
  await codes.call("device.owner.set", { deviceId: phone.deviceId, ownerDevice: true });
  expect(await send(phone.peer, s.turnId)).toMatchObject({ ok: false, reason: CARD_CLOSED });

  expect((await shownTo(await app(engine.port), s.taskId)).requests).toEqual([CLOSED]);
  expect(s.remote.fake.sent).toEqual([]);
  expect(s.remote.fake.api).toEqual([]);
}, 60_000);

it("#4348: turning Send off after such a start changes nothing about the card it closed", async () => {
  const s = await stoppedWithEmail();
  const engine = await s.start();
  const me = await app(engine.port);
  const { sequence } = await shell(me);
  const off = { connectionId: s.connectionId, botId: s.botId, capability: "send", mode: "off" };
  expect(await command(me, "grant.set", { ...off, reviewed: sequence })).toMatchObject({
    ok: true,
  });
  expect(await shownTo(me, s.taskId)).toEqual({ turns: ["running"], requests: [CLOSED] });
  expect(await send(me, s.turnId)).toMatchObject({ ok: false, reason: CARD_CLOSED });
  expect(s.remote.fake.sent).toEqual([]);
  expect(s.remote.fake.api).toEqual([]);
}, 60_000);

it("#4348: an email recorded as sending when the engine stopped still ends as not confirmed", async () => {
  const s = await stoppedWithEmail({ sending: true });
  const engine = await s.start();
  const me = await app(engine.port);
  expect(await shownTo(me, s.taskId)).toEqual({ turns: ["running"], requests: SETTLED });
  expect(s.remote.fake.sent).toEqual([]);
  expect(s.remote.fake.api).toEqual([]);
}, 60_000);

it("#4348: a second restart changes nothing more about either email", async () => {
  const s = await stoppedWithEmail({ sending: true });
  const engine = await s.start();
  await engine.close();
  expect(cards(s.home)).toEqual(SETTLED);
  const events = requestEvents(s.home);
  const again = await s.start();
  const me = await app(again.port);
  expect(await shownTo(me, s.taskId)).toEqual({ turns: ["running"], requests: SETTLED });
  expect(await send(me, s.turnId)).toMatchObject({ ok: false, reason: CARD_CLOSED });
  await again.close();
  expect(cards(s.home)).toEqual(SETTLED);
  expect(requestEvents(s.home)).toBe(events);
  expect(s.remote.fake.sent).toEqual([]);
  expect(s.remote.fake.api).toEqual([]);
}, 60_000);

it("#4176: an engine that stops with emails that carry files starts with the waiting one's copy gone, and that of the one on its way kept and opening", async () => {
  const s = await stoppedWithEmail({ sending: true, files: true });
  const engine = await s.start();
  const me = await app(engine.port);
  expect((await shownTo(me, s.taskId)).requests).toEqual(SETTLED);
  const read = async (fileId: string | undefined) => {
    const id = `read-${++ids}`;
    me.send({ t: "read", id, kind: "task.file", payload: { taskId: s.taskId, fileId } });
    return until(me, (frame) => frame.t === "answer" && frame.id === id);
  };
  expect(await read(s.files.sending)).toMatchObject({
    ok: true,
    value: { name: "note.txt", bytes: Buffer.from("mail-sending").toString("base64") },
  });
  expect(s.files.waiting).toEqual(expect.any(String));
  expect(await read(s.files.waiting)).toMatchObject({
    ok: false,
    reason: "That file is not in the task.",
  });
  // Its bytes are gone too: the store holds the other's alone.
  expect(readdirSync(join(s.home, "files"))).toHaveLength(1);
}, 60_000);

it("#4177: an engine that stops after an email ended on its card, and before its history did, starts with the history ended as the card: sent, not sent, not confirmed, or refused as sending was turned off", async () => {
  const s = await stoppedWithEmail({ ended: true });
  const ends = [
    ["mail-sent", "sent"],
    ["mail-refused", "not-sent"],
    ["mail-lost", "unconfirmed"],
    ["mail-off", "refused"],
  ];
  const states = () => cards(s.home).map(({ id, mail }) => [id, mail]);
  expect(states()).toEqual(ends);
  expect(history(s.home).map((row) => row[1])).toEqual(Array(5).fill("pending"));
  const settled = [
    ["mail-sent", "ok", 1, 0],
    ["mail-refused", "failed", 0, 0],
    ["mail-lost", "failed", 0, 1],
    ["mail-off", "blocked", 0, 0],
    // No card opened for it, so it never went.
    ["mail-none", "failed", 0, 0],
  ];
  // The second start changes nothing more.
  for (const _start of [1, 2]) {
    const engine = await s.start();
    await engine.close();
    expect(history(s.home)).toEqual(settled);
    expect(states()).toEqual(ends);
  }
  expect(s.remote.fake.sent).toEqual([]);
  expect(s.remote.fake.api).toEqual([]);
}, 60_000);

it("#4177: an email on its way or waiting when its engine stopped ends in the history in the same start as its card", async () => {
  const s = await stoppedWithEmail({ sending: true });
  const engine = await s.start();
  await engine.close();
  expect(cards(s.home)).toEqual(SETTLED);
  expect(history(s.home)).toEqual([
    ["mail-sending", "failed", 0, 1],
    ["mail-waiting", "asked", 0, 0],
  ]);
  expect(s.remote.fake.api).toEqual([]);
}, 60_000);

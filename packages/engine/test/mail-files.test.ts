// The files of an email a bot asks to send, in the record: the engine's own copies, tied to the
// email's card. Nothing asks for one yet, so each card is opened as `send_gmail` will open it, by
// the engine's own `turn.request`, with the files' bytes already in the store. The app that opens
// a file reads it over a real socket.
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { expect, it, onTestFinished } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { MAIL_UNSEEN } from "../src/devices/people.ts";
import {
  createToolEndpoint,
  ENGINE_PROTOCOL,
  MAX_MESSAGE_FILES,
  MAX_TASK_FILE_BYTES,
  PUT_FILE_KEEP_MINUTES,
} from "../src/index.ts";
import { olderMailPrompt } from "../src/older-view.ts";
import { CARD_FILES_MIGRATION } from "../src/schema.ts";
import { createFileStore, sweepUnused } from "../src/tools/files.ts";
import { FILE_NOT_HERE, MAX_MAIL_FILE_BYTES } from "../src/tools/put.ts";
import { createUploads } from "../src/tools/uploads.ts";
import type { MailSend } from "../src/wire/frames.ts";
import { addDevice, addPerson, BEFORE_CARD_FILES, recordPath, testRecord } from "./helpers.ts";
import { connect, manualClock, owner, serve, type Frame, type Peer } from "./socket.ts";

const DESK = "desk@example.com";
const DIGEST = "a".repeat(64);
const MENU = { name: "Harbour menu.txt", bytes: Buffer.from("made-up menu: soup, bread\n") };
const PLAN = { name: "seating.csv", bytes: Buffer.from("table,seats\n1,4\n") };
const NOT_IN_TASK = { refused: "That file is not in the task." };

/**
 * A record with a task whose turn runs, the engine's file store, uploads and socket. The server reads
 * the devices as it starts, so `prepare` adds them before.
 */
async function setup(prepare?: (record: ReturnType<typeof testRecord>, path: string) => void) {
  const path = recordPath();
  const record = testRecord(path, { newId: randomUUID });
  const home = tempDir("mail-files-");
  const clock = manualClock();
  clock.advance(1_000_000);
  const files = createFileStore(home);
  const endpoint = createToolEndpoint({
    record,
    botsRoot: tempDir("bots-"),
    home,
    files,
    clock,
  });
  onTestFinished(() => endpoint.close());
  const uploads = createUploads({
    record,
    files,
    sweep: () => sweepUnused(record, files),
    home,
    clock,
  });
  onTestFinished(() => uploads.close());
  prepare?.(record, path);
  const server = await serve(record, {
    tools: endpoint,
    clock,
    readers: endpoint.readers(),
    callers: uploads.callers,
  });
  const commit = (kind: string, payload: Frame) =>
    record.commit({ id: randomUUID(), kind, payload, at: clock.now() });
  const ok = (kind: string, payload: Frame) => {
    const result = commit(kind, payload);
    expect(result.receipt.status, `${kind}: ${result.receipt.error}`).toBe("accepted");
    return result;
  };
  const taskId = String(ok("task.create", { botId: "bot-1", title: "Supper" }).events[0]?.taskId);
  ok("message.send", { taskId, text: "Write to the ferry" });
  const turnId = record.snapshot(taskId).turns.at(-1)!.id;
  ok("turn.begin", { turnId });

  const card = (requestId: string) => {
    const mail: MailSend = {
      from: DESK,
      to: ["ferry@example.com"],
      cc: [],
      bcc: [],
      subject: "Harbour supper",
      body: "Open at noon.",
      digest: DIGEST,
      state: "waiting",
    };
    return {
      turnId,
      requestId,
      kind: "approval",
      prompt: `Send this email from ${DESK}?`,
      options: [
        { id: "send", label: "Send" },
        { id: "decline", label: "Don't send" },
      ],
      status: "open",
      action: { kind: "access", mail },
    };
  };
  const mailOf = (requestId: string) =>
    record.snapshot(taskId).requests.find((each) => each.id === requestId)?.action?.mail;
  /** An email's card opened with `given`, its bytes in the store before it: the files it shows. */
  const opens = (requestId: string, given = [MENU, PLAN]) => {
    const mailFiles = given.map(({ name, bytes }) => ({
      name,
      type: "text/plain",
      size: bytes.byteLength,
      hash: files.hold(bytes),
    }));
    const { events } = ok("turn.request", { ...card(requestId), mailFiles });
    for (const { hash } of mailFiles) files.release(hash);
    const shown = mailOf(requestId)!.files!;
    return { events, shown, hashes: mailFiles.map(({ hash }) => hash) };
  };
  /** The owner's approval of the card, as it is recorded. */
  const approve = (requestId: string) =>
    ok("request.answer", {
      turnId,
      requestId,
      answer: { optionId: "send" },
      digest: DIGEST,
    });
  const kept = (hashes: string[]) => hashes.map((hash) => existsSync(files.path(hash)));
  return {
    ...{ path, record, clock, files, server, commit, ok, taskId, turnId },
    ...{ card, mailOf, opens, approve, kept },
  };
}

type Setup = Awaited<ReturnType<typeof setup>>;

let ids = 0;
/** What `peer` is answered: a read's or a call's value or refusal, or a command's result. */
async function ask(peer: Peer, t: "read" | "call" | "command", kind: string, payload: Frame) {
  const id = `ask-${++ids}`;
  peer.send({ t, id, kind, payload });
  for (;;) {
    const frame = await peer.next();
    if (frame.id !== id) continue;
    if (t === "command") return frame;
    return frame.ok ? { value: frame.value } : { refused: frame.reason };
  }
}

/** What an app that shows an email's files says it reads. */
const SEES = { mail: true, mailFiles: true };

/** The owner's app, once it said what it reads. */
async function app(s: Setup, understands: Frame) {
  const peer = await owner(s.server.port);
  expect(await ask(peer, "call", "connection.understands", understands)).toMatchObject({
    value: understands,
  });
  return peer;
}

const opened = async (peer: Peer, taskId: string, fileId: string) => {
  const read = await ask(peer, "read", "task.file", { taskId, fileId });
  return "refused" in read
    ? read
    : Buffer.from(String((read.value as Frame).bytes), "base64").toString();
};

it("#4176: an email's card shows the engine's own copy of each file, which opens while it waits, on its way, and once it was sent or may have been", async () => {
  const s = await setup();
  const me = await app(s, SEES);
  for (const [requestId, end] of [
    ["mail-1", { state: "sent", receipt: "gmail-1" }],
    ["mail-2", { state: "unconfirmed" }],
  ] as const) {
    const { events, shown, hashes } = s.opens(requestId);
    // In the record before the card is, in one commit, each with the hash of its bytes.
    expect(events.map(({ kind }) => kind)).toEqual(["file.put", "file.put", "request.changed"]);
    expect(shown).toEqual([
      {
        id: expect.any(String),
        name: MENU.name,
        type: "text/plain",
        size: MENU.bytes.length,
        hash: hashes[0],
      },
      {
        id: expect.any(String),
        name: PLAN.name,
        type: "text/plain",
        size: PLAN.bytes.length,
        hash: hashes[1],
      },
    ]);
    const opens = async () => {
      expect(await opened(me, s.taskId, shown[0]!.id)).toBe(String(MENU.bytes));
      expect(await opened(me, s.taskId, shown[1]!.id)).toBe(String(PLAN.bytes));
    };
    await opens();
    s.approve(requestId);
    expect(s.mailOf(requestId)?.state).toBe("sending");
    await opens();
    s.ok("mail.state", { turnId: s.turnId, requestId, ...end });
    await opens();
    expect(s.mailOf(requestId)).toMatchObject({ state: end.state, files: shown });
    expect(s.kept(hashes)).toEqual([true, true]);
    // The engine's own copies: no person put them.
    const db = new DatabaseSync(s.path, { readOnly: true });
    for (const { id } of shown)
      expect(db.prepare("SELECT person_id FROM files WHERE id = ?").get(id)).toEqual({
        person_id: null,
      });
    db.close();
  }
  // The turn's end takes neither.
  s.ok("turn.end", { turnId: s.turnId, status: "finished" });
  for (const requestId of ["mail-1", "mail-2"])
    expect(await opened(me, s.taskId, s.mailOf(requestId)!.files![0]!.id)).toBe(String(MENU.bytes));
});

const ENDS: [string, (s: Setup, card: { turnId: string; requestId: string }) => unknown][] = [
  [
    "the person declined it",
    (s, card) => s.ok("request.answer", { ...card, answer: { optionId: "decline" } }),
  ],
  ["the person skipped it", (s, card) => s.ok("request.skip", card)],
  ["a newer email replaced it", (s, card) => s.ok("mail.state", { ...card, state: "voided" })],
  ["sending was turned off", (s, card) => s.ok("mail.state", { ...card, state: "refused" })],
  [
    "Gmail refused it",
    (s, card) => {
      s.approve(card.requestId);
      s.ok("mail.state", { ...card, state: "not-sent" });
    },
  ],
  [
    "its call ended",
    (s, card) => s.ok("turn.request", { ...s.card(card.requestId), status: "dismissed" }),
  ],
  [
    "its turn ended",
    (s, { turnId }) =>
      s.ok("turn.end", { turnId, status: "failed", failureKind: "engine-restarted" }),
  ],
  ["its task was archived", (s) => s.ok("task.archive", { taskId: s.taskId, stop: true })],
  ["the engine restarted", (s) => s.ok("mail.restarted", {})],
];

it.each(ENDS)(
  "#4176: a card whose email didn't go keeps the names and sizes of its files and no copy, once %s",
  async (how, end) => {
    const s = await setup();
    const me = await app(s, SEES);
    const { shown, hashes } = s.opens("mail-1");
    expect(s.kept(hashes)).toEqual([true, true]);
    /** Whether the card is over, and its files' rows, as each event is told: after its commit. */
    const told: { over: boolean; bytes: number }[] = [];
    const stop = s.record.subscribe(() =>
      told.push({
        over: s.record.view((state) => state.request(s.turnId, "mail-1"))?.status !== "open",
        bytes: s.record.view((state) => state.taskFileBytes(s.taskId)),
      }),
    );
    end(s, { turnId: s.turnId, requestId: "mail-1" });
    stop();
    // Never a moment when the card was over and its files were not gone, but while one was on its
    // way to Gmail.
    const whole = MENU.bytes.length + PLAN.bytes.length;
    const late = told.filter(({ over, bytes }) => over && bytes !== 0);
    expect(late.length === 0 || how === "Gmail refused it").toBe(true);
    expect(late.every(({ bytes }) => bytes === whole)).toBe(true);
    expect(told.at(-1)).toEqual({ over: true, bytes: 0 });
    expect(s.kept(hashes)).toEqual([false, false]);
    for (const { id } of shown) expect(await opened(me, s.taskId, id)).toEqual(NOT_IN_TASK);
    expect(s.mailOf("mail-1")?.files?.map(({ name, size }) => ({ name, size }))).toEqual([
      { name: MENU.name, size: MENU.bytes.length },
      { name: PLAN.name, size: PLAN.bytes.length },
    ]);
  },
);

it("#4176: each card has its own copies, so one that ends takes nothing from another with the same file", async () => {
  const s = await setup();
  const me = await app(s, SEES);
  const first = s.opens("mail-1", [MENU]);
  const second = s.opens("mail-2", [MENU]);
  expect(first.shown[0]!.id).not.toBe(second.shown[0]!.id);
  s.ok("mail.state", { turnId: s.turnId, requestId: "mail-1", state: "voided" });
  expect(await opened(me, s.taskId, first.shown[0]!.id)).toEqual(NOT_IN_TASK);
  expect(await opened(me, s.taskId, second.shown[0]!.id)).toBe(String(MENU.bytes));
  expect(s.kept(second.hashes)).toEqual([true]);
  // Once no card holds the bytes, they go.
  s.ok("task.archive", { taskId: s.taskId, stop: true });
  expect(s.kept(second.hashes)).toEqual([false]);
});

it("#4176: a waiting card's files stay past the time an unsent upload is kept, and are no upload: they count as none, no message carries them and no app drops them", async () => {
  const s = await setup();
  const me = await app(s, SEES);
  const { shown, hashes } = s.opens("mail-1", [MENU]);
  const fileId = shown[0]!.id;
  // A person's own upload, put at the same time and never sent.
  const { uploadId } = (
    (await ask(me, "call", "file.put.begin", {
      taskId: s.taskId,
      name: PLAN.name,
      size: PLAN.bytes.length,
    })) as { value: { uploadId: string } }
  ).value;
  const bytes = PLAN.bytes.toString("base64");
  await ask(me, "call", "file.put.piece", { uploadId, offset: 0, bytes });
  const put = (await ask(me, "call", "file.put.end", { uploadId })) as { value: Frame };
  expect(s.record.view((state) => state.unsentFileBytes())).toBe(PLAN.bytes.length);

  expect(
    await ask(me, "command", "message.send", { taskId: s.taskId, text: "This", files: [fileId] }),
  ).toMatchObject({ ok: false, reason: FILE_NOT_HERE });
  expect(await ask(me, "call", "file.drop", { fileId })).toEqual({
    refused: "That file does not exist.",
  });

  s.clock.advance((PUT_FILE_KEEP_MINUTES + 2) * 60_000);
  const later = await app(s, SEES);
  expect(await opened(later, s.taskId, String(put.value.fileId))).toEqual(NOT_IN_TASK);
  expect(await opened(later, s.taskId, fileId)).toBe(String(MENU.bytes));
  expect(s.kept(hashes)).toEqual([true]);
});

it("#4176: an email whose files are too many, too large together, badly named or past the task's room opens no card and keeps nothing", async () => {
  const s = await setup();
  const file = (more: Frame = {}) => ({
    name: MENU.name,
    type: "text/plain",
    size: 1,
    hash: "b".repeat(64),
    ...more,
  });
  const refused = (mailFiles: unknown, reason = "Bad files.", more: Frame = {}) => {
    const { receipt } = s.commit("turn.request", { ...s.card("mail-1"), ...more, mailFiles });
    expect(receipt).toMatchObject({ status: "refused", error: reason });
    expect(s.record.snapshot(s.taskId).requests).toEqual([]);
    expect(s.record.view((state) => state.taskFileBytes(s.taskId))).toBe(0);
  };
  refused([]);
  refused(Array.from({ length: MAX_MESSAGE_FILES + 1 }, () => file()));
  refused([file({ size: MAX_MAIL_FILE_BYTES }), file()]);
  refused([file({ name: "menu/../notes.txt" })]);
  refused([file({ hash: "not a hash" })]);
  // Files go with an email that waits, and with nothing else.
  refused([file()], "Bad files.", { action: { kind: "access" } });
  refused([file()], "Bad files.", { status: "dismissed" });

  // The most one email takes, each approved, until the task has no room for another. One still
  // waiting makes none short, as a newer email voids it.
  const most = [file({ size: MAX_MAIL_FILE_BYTES })];
  let opens = 0;
  while ((opens + 1) * MAX_MAIL_FILE_BYTES <= MAX_TASK_FILE_BYTES) {
    s.ok("turn.request", { ...s.card(`mail-${++opens}`), mailFiles: most });
    s.approve(`mail-${opens}`);
  }
  const next = { ...s.card("mail-next"), mailFiles: most };
  expect(s.commit("turn.request", next).receipt).toMatchObject({
    status: "refused",
    error: "This chat can't take more files. Send it in a new task.",
  });
  expect(s.mailOf("mail-next")).toBeUndefined();
  // One that ends without going makes room again.
  s.ok("mail.state", { turnId: s.turnId, requestId: "mail-1", state: "voided" });
  s.ok("turn.request", next);
});

/** The task's cards as `peer`, following it, is sent them. */
async function shownTo(peer: Peer, taskId: string) {
  peer.send({ t: "follow", stream: "task", taskId });
  for (;;) {
    const frame = await peer.next();
    if (frame.t === "task.snapshot") return frame.requests as Frame[];
  }
}

/** The next event of `kind` that `peer` is sent. */
async function eventTo(peer: Peer, kind: string): Promise<Frame> {
  for (;;) {
    const frame = await peer.next();
    if (frame.t !== "task.events") continue;
    const found = (frame.events as Frame[]).find((event) => event.kind === kind);
    if (found) return found;
  }
}

it("#4176: an app that doesn't read an email's files is sent the short card, live and in the task, nothing of its files, and may only decline it", async () => {
  const s = await setup();
  // As every released app that reads emails says it, and one that reads none.
  const older = await app(s, { mail: true });
  const oldest = await app(s, {});
  await shownTo(older, s.taskId);
  await shownTo(oldest, s.taskId);
  const { shown } = s.opens("mail-1");
  const short = {
    prompt: olderMailPrompt(DESK),
    options: [{ id: "decline", label: "Don't send" }],
    action: { kind: "access" },
  };
  expect((await eventTo(older, "request.changed")).payload).toMatchObject(short);
  const again = await app(s, { mail: true, mailFiles: false });
  expect(await shownTo(again, s.taskId)).toMatchObject([short]);
  // Neither the copies' ids nor that there are any; and they don't open from here.
  for (const peer of [older, again, oldest])
    for (const { id } of shown) expect(await opened(peer, s.taskId, id)).toEqual(NOT_IN_TASK);
  const card = { turnId: s.turnId, requestId: "mail-1" };
  const send = { ...card, answer: { optionId: "send" }, digest: DIGEST };
  expect(await ask(older, "command", "request.answer", send)).toMatchObject({
    ok: false,
    reason: MAIL_UNSEEN,
  });
  expect(s.mailOf("mail-1")?.state).toBe("waiting");
  const decline = { ...card, answer: { optionId: "decline" } };
  expect(await ask(older, "command", "request.answer", decline)).toMatchObject({ ok: true });
  expect(s.mailOf("mail-1")?.state).toBe("declined");
  // A later card, so each app was sent all that came before it.
  const { action: _mail, ...later } = s.card("mail-2");
  s.ok("turn.request", { ...later, prompt: "Later" });
  for (const peer of [older, again, oldest]) {
    for (;;) {
      const frame = await peer.next();
      const events = frame.t === "task.events" ? (frame.events as Frame[]) : [];
      if (events.some(({ payload }) => (payload as Frame).requestId === "mail-2")) break;
    }
    const all = peer.texts.join("\n");
    for (const hidden of [MENU.name, PLAN.name, "Harbour supper", "ferry@example.com"])
      expect(all).not.toContain(hidden);
    for (const hidden of [
      '"kind":"file.put"',
      '"kind":"file.dropped"',
      ...shown.map(({ id }) => id),
    ])
      expect(all).not.toContain(hidden);
  }
});

it("#4176: an app that reads an email's files is sent them on the card, and its Send is taken", async () => {
  const s = await setup();
  const me = await app(s, { mail: true, mailFiles: true });
  await shownTo(me, s.taskId);
  const { shown } = s.opens("mail-1");
  expect((await eventTo(me, "request.changed")).payload).toMatchObject({
    prompt: `Send this email from ${DESK}?`,
    action: { mail: { files: shown } },
  });
  const card = { turnId: s.turnId, requestId: "mail-1" };
  const send = { ...card, answer: { optionId: "send" }, digest: DIGEST };
  expect(await ask(me, "command", "request.answer", send)).toMatchObject({ ok: true });
  expect(s.mailOf("mail-1")?.state).toBe("sending");
});

it("#4176: no other way a file goes tells an app that doesn't read an email's files of a card's copy: a drop, the end of unsent uploads, or the task deleted", async () => {
  const s = await setup();
  const older = await app(s, { mail: true });
  const oldest = await app(s, {});
  const me = await app(s, SEES);
  for (const peer of [older, oldest, me]) await shownTo(peer, s.taskId);
  const { shown } = s.opens("mail-1");
  // A drop by its id is refused, as for a file that isn't there, and records nothing.
  expect(await ask(me, "call", "file.drop", { fileId: shown[0]!.id })).toEqual({
    refused: "That file does not exist.",
  });
  // Unsent uploads end; a card's copies are none of them.
  s.ok("files.expire", { before: s.clock.now() + 24 * 60 * 60_000 });
  expect(await opened(me, s.taskId, shown[0]!.id)).toBe(String(MENU.bytes));
  s.ok("task.delete", { taskId: s.taskId });
  // An app that reads them was told of each copy: only the view keeps them from the others.
  await eventTo(me, "task.deleted");
  for (const { id } of shown) expect(me.texts.join("\n")).toContain(id);
  for (const peer of [older, oldest]) {
    await eventTo(peer, "task.deleted");
    const all = peer.texts.join("\n");
    for (const hidden of [
      '"kind":"file.put"',
      '"kind":"file.dropped"',
      MENU.name,
      PLAN.name,
      ...shown.map(({ id }) => id),
    ])
      expect(all).not.toContain(hidden);
  }
});

it("#4176: an email with no files is as before on an app that reads emails and not their files, and its Send is taken", async () => {
  const s = await setup();
  const me = await app(s, { mail: true });
  s.ok("turn.request", s.card("mail-1"));
  const [shown] = await shownTo(me, s.taskId);
  expect(shown).toMatchObject({ action: { mail: { subject: "Harbour supper" } } });
  expect((shown!.action as { mail: object }).mail).not.toHaveProperty("files");
  const card = { turnId: s.turnId, requestId: "mail-1" };
  const send = { ...card, answer: { optionId: "send" }, digest: DIGEST };
  expect(await ask(me, "command", "request.answer", send)).toMatchObject({ ok: true });
});

it("#4176: a file put before this was kept is still an upload nobody sent", () => {
  const path = recordPath();
  const before = testRecord(path, { newId: randomUUID });
  const taskId = String(
    before.commit({ id: "task", kind: "task.create", payload: { botId: "bot-1" }, at: 1 }).events[0]
      ?.taskId,
  );
  const payload = { taskId, name: PLAN.name, type: "text/csv", size: 9, hash: "c".repeat(64) };
  before.commit({ id: "put", kind: "file.put", payload, at: 2 });
  before.close();
  const db = new DatabaseSync(path);
  db.exec(
    `${BEFORE_CARD_FILES} UPDATE meta SET value = '${CARD_FILES_MIGRATION - 1}' WHERE key = 'schema_version';`,
  );
  db.close();
  const record = testRecord(path);
  expect(record.view((state) => state.unsentFileBytes())).toBe(9);
  expect(record.view((state) => state.unsentFiles(3, 3))).toMatchObject([
    { name: PLAN.name, messageId: null, requestId: null },
  ]);
});

it("#3617: with a team, an email card's files go with the card: its person is told of them and opens them, nobody else is or does, and nobody removes one", async () => {
  let devices: string[] = [];
  const s = await setup((record, path) => {
    const before = new DatabaseSync(path);
    devices = ["sam", "kit"].map((person) =>
      addDevice(record, before, person, ["read", "operate", "manage"]),
    );
    before.close();
  });
  const db = new DatabaseSync(s.path);
  onTestFinished(() => db.close());
  addPerson(db, "sam", "member");
  addPerson(db, "kit", "manager");
  const peers = [await app(s, SEES)];
  for (const credential of devices) {
    const peer = await connect(s.server.port);
    peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential });
    expect(await peer.next()).toMatchObject({ t: "welcome" });
    await ask(peer, "call", "connection.understands", SEES);
    peers.push(peer);
  }
  for (const peer of peers) {
    peer.send({ t: "follow", stream: "task", taskId: s.taskId });
    while ((await peer.next()).t !== "task.snapshot");
  }
  const fileId = s.opens("mail-1", [MENU]).shown[0]!.id;
  const [me, ...others] = peers;
  expect(((await eventTo(me!, "file.put")).payload as Frame).file).toMatchObject({
    id: fileId,
    name: MENU.name,
  });
  expect(await opened(me!, s.taskId, fileId)).toBe(String(MENU.bytes));
  for (const peer of others) {
    await eventTo(peer, "request.changed");
    expect(await opened(peer, s.taskId, fileId)).toEqual(NOT_IN_TASK);
    for (const told of [fileId, MENU.name]) expect(peer.texts.join("\n")).not.toContain(told);
  }
  for (const peer of peers)
    expect(await ask(peer, "call", "file.drop", { fileId })).toEqual({
      refused: "That file does not exist.",
    });
});

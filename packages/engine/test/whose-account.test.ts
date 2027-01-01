// With several people on one engine (#3617), whose account an email, a draft or a step is from:
// what each person's device is sent of it. Every person, address and file here is a stand-in, each
// card is opened as its tool opens it, and no agent runs.
import { randomUUID } from "node:crypto";
import type { Socket } from "node:net";
import { DatabaseSync } from "node:sqlite";
import { expect, it, onTestFinished } from "vitest";
import type { WebSocket } from "ws";
import { tempDir } from "../../../test/temp-dir.ts";
import type { BriefMaterial } from "../src/briefs/state.ts";
import { ACCOUNT_CARD, ALLOW_REQUEST, ANSWER_FIRST } from "../src/chat/work.ts";
import { ACCOUNT_TOOLS, accountAsked } from "../src/devices/accounts.ts";
import { createToolEndpoint, ENGINE_PROTOCOL } from "../src/index.ts";
import { createFileStore } from "../src/tools/files.ts";
import { type From, wordsMayUse } from "../src/turns/speaker.ts";
import { googleTools } from "../src/tools/google.ts";
import type { GoogleUse } from "../src/connections/accounts.ts";
import type { Scope } from "../src/wire/frames.ts";
import { addDevice, addPerson, recordPath, testRecord } from "./helpers.ts";
import { standInSender } from "./push-sender.ts";
import { connect, markOwn, serve, SECRET, type Frame, type Peer } from "./socket.ts";

const DESK = "desk@example.com";
const DIGEST = "a".repeat(64);
const LETTER = {
  to: ["ferry@example.com"],
  cc: ["dock@example.com"],
  subject: "Berths for Monday",
  body: "The quay is free from nine.",
};
const MENU = { name: "Harbour menu.txt", bytes: Buffer.from("made-up menu: soup, bread\n") };
const FOUND = "Tide tables for the pier";
/** What only the account's person is sent: its address, the letter, its file and what a read found. */
const WORDS = [
  DESK,
  ...LETTER.to,
  ...LETTER.cc,
  LETTER.subject,
  "The quay is free",
  "Harbour menu",
  "Tide tables",
  "newer_than",
];
const HOST = "harbour-desk";
const HINT = ` If that's you, use Clawtrate on ${HOST}, or mark this device as yours there.`;
const SEES = { mail: true, mailFiles: true, drafts: true, files: true, progress: true };
const DEVICE: Scope[] = ["read", "operate", "manage"];
const YES = { id: "allow_once", label: "Allow" };
const NO = { id: "decline", label: "Decline" };
const MAY = { answer: true, decline: true };
const MAY_DECLINE = { answer: false, decline: true };

/** The other people's devices: another Owner's, a Manager's, a Member's, and one nobody marked. */
const OTHERS = ["noor", "kit", "sam", "phone"] as const;
type Who = (typeof OTHERS)[number] | "me" | "marked";

/**
 * A chat whose run works, the engine's socket, and each person's device. `team`: they are here.
 * `waiting`: how much each socket still has to send.
 */
async function setup({
  team = true,
  named = true,
  waiting = (_socket: WebSocket): number => 0,
} = {}) {
  const path = recordPath();
  const record = testRecord(path, { newId: randomUUID });
  onTestFinished(() => record.close());
  const db = new DatabaseSync(path);
  onTestFinished(() => db.close());
  const home = tempDir("whose-account-");
  const files = createFileStore(home);
  const endpoint = createToolEndpoint({ record, botsRoot: tempDir("bots-"), home, files });
  onTestFinished(() => endpoint.close());
  let at = 1_000_000;
  const ok = (kind: string, payload: Frame, from?: From) => {
    const result = record.commit({
      ...{ id: randomUUID(), kind, payload, at: ++at },
      ...(from && { from }),
    });
    expect(result.receipt.status, `${kind}: ${result.receipt.error}`).toBe("accepted");
    return result;
  };
  if (named) ok("owner.name.set", { name: "Robin" });
  if (team)
    for (const [id, role] of [
      ["noor", "owner"],
      ["kit", "manager"],
      ["sam", "member"],
    ] as const)
      addPerson(db, id, role);
  const credentials: Record<string, string> = {
    me: SECRET,
    marked: addDevice(record, db, null, DEVICE, true),
    phone: addDevice(record, db, null, DEVICE),
    ...(team && {
      noor: addDevice(record, db, "noor", DEVICE),
      kit: addDevice(record, db, "kit", DEVICE),
      sam: addDevice(record, db, "sam", ["read", "operate"]),
    }),
  };
  const sender = await standInSender();
  const server = await serve(record, {
    tools: endpoint,
    readers: endpoint.readers(),
    computer: { host: HOST, os: "darwin", arch: "arm64" },
    push: { url: sender.url },
    bufferedAmount: waiting,
  });

  const taskId = String(ok("task.create", { botId: "bot-1", title: "Supper" }).events[0]!.taskId);
  /** The next message of the chat, its run working. */
  const run = () => {
    ok("message.send", { taskId, text: "Write to the ferry" });
    const turnId = record.snapshot(taskId).turns.at(-1)!.id;
    ok("turn.begin", { turnId, canSteer: true });
    return turnId;
  };
  const turnId = run();
  const request = (requestId: string, more: Frame) => ({
    turnId,
    requestId,
    kind: "approval",
    status: "open",
    ...more,
  });
  const email = (requestId: string, itemId = requestId) =>
    request(requestId, {
      prompt: `Send this email from ${DESK}?`,
      options: [
        { id: "send", label: "Send" },
        { id: "decline", label: "Don't send" },
      ],
      itemId,
      action: {
        kind: "access",
        mail: { from: DESK, ...LETTER, bcc: [], digest: DIGEST, state: "waiting" },
      },
    });
  /** The card of an email, with a file. */
  const asksEmail = (requestId: string) => {
    const hash = files.hold(MENU.bytes);
    const file = { name: MENU.name, type: "text/plain", size: MENU.bytes.length, hash };
    ok("turn.request", { ...email(requestId), mailFiles: [file] });
    files.release(hash);
  };
  const asksDraft = (requestId: string, action: Frame | undefined = undefined) =>
    ok(
      "turn.request",
      request(requestId, {
        prompt: `Save gmail draft: ${DESK}`,
        options: [YES, NO],
        itemId: requestId,
        action: action ?? { kind: "access", draft: { from: DESK, ...LETTER } },
      }),
    );
  /** The card of a reading, which a bot asks with once there is a team. */
  const asksRead = (requestId: string, tool = "Read gmail") =>
    ok(
      "turn.request",
      request(requestId, {
        prompt: `${tool}: ${DESK}`,
        text: `${DESK} newer_than:2d`,
        options: [YES, NO],
        itemId: requestId,
      }),
    );
  /** The card that asks for the account itself, in work from Slack (`tools/work.ts`). */
  const asksAccount = (requestId = `${ACCOUNT_CARD}desk`) =>
    ok(
      "turn.request",
      request(requestId, {
        prompt: `Can Bot use ${DESK} for this request from Slack?`,
        options: [
          { id: ALLOW_REQUEST, label: "Allow for this request" },
          { id: ANSWER_FIRST, label: "Show me the answer first" },
          { id: "decline", label: "Don't allow" },
        ],
        action: { kind: "access" },
      }),
    );
  /** The engine knows an account. */
  const connects = () =>
    db.exec(`INSERT INTO connections (id, provider, address, connected_by, state, scopes_json,
        connected_at, revision, reported)
      VALUES ('desk', 'google', '${DESK}', 'owner', 'connected', '[]', 1, 1, 1)`);
  /** A step that calls `tool`, as its program first reports it, and then as it is done. */
  const step = (itemId: string, tool: string, input: Frame, title = `mcp__clawtrate__${tool}`) => {
    const item = { turnId, itemId, kind: "tool_call", title };
    ok("turn.item", { ...item, status: "running", detail: null, input });
    return (status: string, more: Frame = {}) =>
      ok("turn.item", { ...item, status, detail: FOUND, engineTool: tool, ...more });
  };
  const answers = (requestId: string, optionId: string, more: Frame = {}) =>
    ok("request.answer", { turnId, requestId, answer: { optionId }, ...more });

  /** The device of `who`, its app showing emails, their files and drafts. */
  const enter = async (who: Who, shows: Frame = SEES) => {
    const peer = await connect(server.port);
    peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: credentials[who]! });
    expect(await peer.next()).toMatchObject({ t: "welcome" });
    expect(await peer.call("connection.understands", shows)).toMatchObject({ ok: true });
    return peer;
  };
  return {
    ...{ record, db, ok, run, taskId, turnId, sender },
    ...{ email, asksEmail, asksDraft, asksRead, asksAccount, connects, step, answers, enter },
  };
}
type Setup = Awaited<ReturnType<typeof setup>>;

let ids = 0;
async function until(peer: Peer, match: (frame: Frame) => boolean): Promise<Frame> {
  for (;;) {
    const frame = await peer.next();
    if (match(frame)) return frame;
  }
}
/** What `peer` is answered: a read's or a call's value or refusal, or a command's result. */
async function ask(peer: Peer, t: "read" | "call" | "command", kind: string, payload: Frame) {
  const id = `ask-${++ids}`;
  peer.send({ t, id, kind, payload });
  const { ok, value, reason } = await until(peer, (frame) => frame.id === id);
  return ok ? { ok, value: value as Frame } : { ok, reason };
}
/** The chat as `peer` is sent it when it follows it anew. */
async function chatOf(peer: Peer, taskId: string) {
  peer.send({ t: "unfollow", stream: "task", taskId });
  await ask(peer, "read", "task.item", { taskId, turnId: "", itemId: "" });
  peer.send({ t: "follow", stream: "task", taskId });
  return (await until(peer, (frame) => frame.t === "task.snapshot")) as Frame & {
    messages: Frame[];
    requests: Frame[];
    items: Frame[];
    sequence: number;
  };
}
const cardOf = async (peer: Peer, { taskId }: Setup, requestId: string) =>
  (await chatOf(peer, taskId)).requests.find(({ id }) => id === requestId)!;
/** Everything sent before this answer has come by then. */
const caughtUp = (peer: Peer) => ask(peer, "read", "task.item", {});
const words = (peer: Peer) => {
  const all = peer.texts.join("\n");
  return WORDS.filter((each) => all.includes(each));
};

/**
 * An email sent, one declined, one Gmail refused, one its bot gave up and one Gmail never confirmed;
 * two drafts; two readings; and the account itself.
 */
async function wholeLife(s: Setup, during: () => Promise<void>) {
  const { ok, turnId, asksEmail, asksDraft, asksRead, asksAccount, step, answers } = s;
  const input = { account: DESK, ...LETTER, files: [MENU.name] };
  const sent = step("mail-1", "send_gmail", input);
  asksEmail("mail-1");
  await during();
  answers("mail-1", "send", { digest: DIGEST });
  await during();
  ok("mail.state", { turnId, requestId: "mail-1", state: "sent", receipt: "gmail-1" });
  sent("completed");
  for (const requestId of ["mail-2", "mail-3", "mail-4", "mail-6"]) {
    // As Codex names a call, and as another program does.
    const title = requestId === "mail-2" ? "clawtrate: send_gmail" : "clawtrate_send_gmail";
    const ended = step(requestId, "send_gmail", input, title);
    asksEmail(requestId);
    if (requestId === "mail-2") answers(requestId, "decline");
    if (requestId === "mail-3") {
      answers(requestId, "send", { digest: DIGEST });
      ok("mail.state", { turnId, requestId, state: "not-sent" });
    }
    if (requestId === "mail-4") ok("mail.state", { turnId, requestId, state: "voided" });
    if (requestId === "mail-6") {
      answers(requestId, "send", { digest: DIGEST });
      ok("mail.state", { turnId, requestId, state: "unconfirmed" });
    }
    ended("failed");
    await during();
  }
  const to = `${LETTER.to[0]} and 1 more`;
  const saved = step("draft-1", "save_gmail_draft", { account: DESK, ...LETTER });
  asksDraft("draft-1");
  await during();
  answers("draft-1", "allow_once");
  saved("completed", { engineTitle: to });
  const tried = step("draft-2", "save_gmail_draft", { account: DESK, ...LETTER });
  asksDraft("draft-2");
  answers("draft-2", "allow_once");
  // Gmail never said no to it.
  tried("failed", { engineTitle: to });
  await during();
  for (const [itemId, tool] of [
    ["read-1", "read_gmail"],
    ["read-2", "read_calendar"],
  ] as const) {
    const read = step(itemId, tool, { account: DESK, query: "newer_than:2d" });
    asksRead(itemId, tool === "read_gmail" ? "Read gmail" : "Read calendar");
    await during();
    answers(itemId, "allow_once");
    read("completed");
  }
  asksAccount();
  await during();
  answers(`${ACCOUNT_CARD}desk`, ANSWER_FIRST);
  await during();
  // One more of each still waits as the run ends.
  asksEmail("mail-5");
  asksDraft("draft-3");
  await during();
  ok("turn.end", { turnId, status: "finished" });
  await during();
}

/** What the brief another chat's run writes is told of this one. */
function listed(s: Setup) {
  const other = String(s.ok("task.create", { botId: "bot-1" }).events[0]!.taskId);
  s.ok("message.send", { taskId: other, text: "Brief me" });
  const turnId = s.record.snapshot(other).turns.at(-1)!.id;
  s.ok("turn.begin", { turnId, canSteer: true });
  const by = { botId: "bot-1", taskId: other, turnId, askedIn: "UTC" };
  const material = s.record.readers()["brief.material"]!(by) as { value: BriefMaterial };
  s.ok("turn.end", { turnId, status: "finished" });
  return material.value.tasks?.find((each) => each.taskId === s.taskId);
}

/** All the ways a device asks for the chat: anew, from where it was, its older page, and its parts. */
async function asksForAll(s: Setup, peer: Peer, after: number) {
  const { record, taskId, turnId } = s;
  const { items, requests } = await chatOf(peer, taskId);
  peer.send({ t: "unfollow", stream: "task", taskId });
  peer.send({ t: "follow", stream: "task", taskId, after });
  const [newest] = record.snapshot(taskId).messages.slice(-1);
  await ask(peer, "read", "task.history", { taskId, before: newest!.id, limit: 50 });
  for (const { id } of items)
    expect((await ask(peer, "read", "task.item", { taskId, turnId, itemId: id })).ok).toBe(true);
  for (const text of ["quay", "ferry", "Tide"])
    await ask(peer, "read", "messages.search", { text });
  const opened: boolean[] = [];
  for (const { action } of record.snapshot(taskId).requests)
    for (const { id: fileId } of action?.mail?.files ?? [])
      opened.push((await ask(peer, "read", "task.file", { taskId, fileId })).ok === true);
  return { items, requests, opened };
}

it.each(OTHERS)(
  "#3617: with a team, nothing that is sent to %s over the whole life of an email, a draft and a reading holds the address, a recipient, the subject, the text, a file's name or what was found",
  async (who) => {
    const s = await setup();
    const [me, marked, other] = [await s.enter("me"), await s.enter("marked"), await s.enter(who)];
    for (const peer of [me, marked, other]) {
      peer.send({ t: "follow", stream: "shell" });
      await chatOf(peer, s.taskId);
    }
    const start = s.record.shell().sequence;
    let opened: boolean[] = [];
    await wholeLife(s, async () => {
      ({ opened } = await asksForAll(s, other, start));
      expect(opened.some(Boolean)).toBe(false);
      const brief = JSON.stringify(listed(s) ?? "");
      expect(WORDS.filter((each) => brief.includes(each))).toEqual([]);
    });
    // The chat goes on, so what was asked is on a page before the newest too.
    s.run();
    const { items, requests } = await asksForAll(s, other, start);
    expect(items).toHaveLength(9);
    expect(requests).toHaveLength(12);
    // Only how each email ended is said, and which draft may be there.
    expect(
      requests.flatMap(({ id, mailState }) => (mailState === undefined ? [] : [[id, mailState]])),
    ).toEqual([
      ["mail-1", "sent"],
      ["mail-2", "not-sent"],
      ["mail-3", "not-sent"],
      ["mail-4", "not-sent"],
      ["mail-6", "unconfirmed"],
      ["mail-5", "not-sent"],
    ]);
    expect(items.flatMap(({ id, mayBeSaved }) => (mayBeSaved === true ? [id] : []))).toEqual([
      "draft-2",
    ]);
    await asksForAll(s, me, start);
    await asksForAll(s, marked, start);
    for (const peer of [me, marked, other]) await caughtUp(peer);
    expect(words(other)).toEqual([]);
    expect(other.texts.join("\n")).not.toContain('"kind":"file.');
    // The person themself is sent every one of them, on each device of theirs.
    expect(words(me)).toEqual(WORDS);
    expect(words(marked)).toEqual(WORDS);
    for (const peer of [me, marked])
      expect(peer.texts.filter((text) => /mailState|mayBeSaved/.test(text))).toEqual([]);
  },
);

it("#3617: with one person on the engine, a phone nobody marked is sent an email, a draft and a reading as the record holds them", async () => {
  const s = await setup({ team: false });
  const phone = await s.enter("phone");
  const start = (await chatOf(phone, s.taskId)).sequence;
  await wholeLife(s, async () => {
    const { requests, items } = await asksForAll(s, phone, start);
    const held = s.record.snapshot(s.taskId);
    // Only whether this device may answer goes with a card, and the engine's own `address` never.
    const shown = requests.map(({ you: _you, canAnswer, ...request }) => {
      expect(canAnswer).toBeUndefined();
      return request;
    });
    expect(shown).toEqual(JSON.parse(JSON.stringify(held.requests)));
    expect(items).toEqual(JSON.parse(JSON.stringify(held.items)));
  });
  await caughtUp(phone);
  expect(words(phone)).toEqual(WORDS);
  const events = phone.texts
    .map((text) => JSON.parse(text) as Frame)
    .flatMap((frame) => (frame.t === "task.events" ? (frame.events as Frame[]) : []));
  const { turnId, taskId } = s;
  const { value } = await ask(phone, "read", "task.item", { taskId, turnId, itemId: "mail-1" });
  expect((value as Frame).item).toMatchObject({ input: { ...LETTER, account: DESK } });
  expect(events.find(({ kind }) => kind === "item.changed")!.payload).toMatchObject({
    input: { account: DESK },
  });
  expect(events.some(({ kind }) => kind === "file.put")).toBe(true);
});

it.each([
  { what: "an email", named: true, by: "Robin" },
  { what: "an email", named: false, by: "The owner" },
  { what: "a draft", named: true, by: "Robin" },
  { what: "a draft", named: false, by: "The owner" },
])(
  "#3617: with a team, everyone else reads that $by is asked about $what, then that they were",
  async ({ what, named, by }) => {
    const s = await setup({ named });
    const peers = Object.fromEntries(
      await Promise.all(OTHERS.map(async (who) => [who, await s.enter(who)] as const)),
    ) as Record<(typeof OTHERS)[number], Peer>;
    // An app from before emails is told the same.
    const older = await s.enter("kit", {});
    if (what === "an email") s.asksEmail("card");
    else s.asksDraft("card");
    const is = `${by} is asked about ${what}.`;
    const no = what === "an email" ? { id: "decline", label: "Don't send" } : NO;
    for (const [who, peer] of [...Object.entries(peers), ["older", older] as const]) {
      const card = await cardOf(peer, s, "card");
      expect(card).toEqual({
        id: "card",
        turnId: s.turnId,
        taskId: s.taskId,
        kind: "approval",
        prompt: is,
        options: [no],
        status: "open",
        byOwner: true,
        settledPrompt: `${by} was asked about ${what}.`,
        answer: null,
        createdAt: expect.any(Number),
        itemId: "card",
        you: {
          ...(who === "phone" || who === "sam" ? { answer: false, decline: false } : MAY_DECLINE),
          team: true,
        },
        ...(who !== "phone" && {
          canAnswer: [{ ...(named && { name: "Robin" }), owner: true }],
        }),
      });
    }
    // An app that has the chat open is sent it anew as the wait ends, as it keeps a card's words.
    if (what === "an email") s.answers("card", "send", { digest: DIGEST });
    else s.answers("card", "allow_once");
    for (const peer of [...Object.values(peers), older]) {
      const told = await until(peer, (frame) => frame.t === "task.snapshot");
      expect(told.upToDate).toBe(true);
      const [card] = told.requests as Frame[];
      expect(card).toMatchObject({
        prompt: `${by} was asked about ${what}.`,
        status: "answered",
        answer: { optionId: "allow_once" },
        options: [no],
      });
      for (const key of ["action", "byOwner", "settledPrompt"])
        expect(card).not.toHaveProperty(key);
    }
  },
);

it.each(["drops right after the answer", "stays while the run goes on"])(
  "#5913: an app from before settledPrompt, on a slow connection that %s, reads that the person was asked",
  async (what) => {
    let blocked = false;
    let line: WebSocket | undefined;
    const waiting = (socket: WebSocket) => {
      line = socket;
      return blocked ? 1024 * 1024 : 0;
    };
    const s = await setup({ waiting });
    const { taskId, turnId } = s;
    s.asksEmail("mail");
    let kit = await s.enter("kit");
    const { sequence, requests } = await chatOf(kit, taskId);
    expect(requests).toMatchObject([{ prompt: "Robin is asked about an email." }]);
    const seen = kit.texts.length;
    blocked = true;
    s.answers("mail", "send", { digest: DIGEST });
    const settled = {
      t: "task.snapshot",
      requests: [{ status: "answered", prompt: "Robin was asked about an email." }],
    };
    if (what.startsWith("drops")) {
      kit.socket.close();
      await kit.closed;
      const sent = kit.texts.slice(seen).map((text) => JSON.parse(text) as Frame);
      const events = sent.flatMap((frame) => (frame.events ?? []) as { sequence: number }[]);
      blocked = false;
      kit = await s.enter("kit");
      const after = events.at(-1)?.sequence ?? sequence;
      kit.send({ t: "follow", stream: "task", taskId, after });
      expect(await until(kit, (frame) => frame.taskId === taskId)).toMatchObject({
        ...settled,
        // The older pages the app has loaded stay.
        upToDate: true,
      });
      return;
    }
    s.ok("turn.message", { turnId, messageId: "reply", text: "Sent.", status: "whole" });
    s.ok("turn.end", { turnId, status: "finished" });
    blocked = false;
    (line as unknown as { _socket: Socket })._socket.emit("drain");
    await caughtUp(kit);
    const sent = kit.texts.slice(seen).map((text) => JSON.parse(text) as Frame);
    const [chat, ...more] = sent.filter((frame) => frame.taskId === taskId);
    expect(chat).toMatchObject({ ...settled, turns: [{ status: "finished" }] });
    expect((chat!.messages as Frame[]).at(-1)).toMatchObject({ text: "Sent." });
    expect(more).toEqual([]);
  },
);

it("#5913: a reaction to an older message reaches an app from before settledPrompt whose chat waits when an account card is answered", async () => {
  let blocked = false;
  let line: WebSocket | undefined;
  const waiting = (socket: WebSocket) => {
    line = socket;
    return blocked ? 1024 * 1024 : 0;
  };
  const s = await setup({ waiting });
  const { taskId, turnId } = s;
  for (let i = 0; i < 101; i++)
    s.ok("turn.message", { turnId, messageId: `reply-${i}`, text: "Hi", status: "whole" });
  s.asksEmail("mail");
  const other = String(s.ok("task.create", { botId: "bot-1" }).events[0]!.taskId);
  const kit = await s.enter("kit");
  await chatOf(kit, taskId);
  const seen = kit.texts.length;
  blocked = true;
  kit.send({ t: "follow", stream: "task", taskId: other });
  await new Promise((resolve) => line!.once("message", resolve));
  s.ok(
    "message.react",
    { messageId: "reply-0", emoji: "\u{1f44d}" },
    { allowed: "owner", owner: true },
  );
  s.answers("mail", "send", { digest: DIGEST });
  blocked = false;
  (line as unknown as { _socket: Socket })._socket.emit("drain");
  await caughtUp(kit);
  const sent = kit.texts.slice(seen).map((text) => JSON.parse(text) as Frame);
  const frames = sent.filter((frame) => frame.taskId === taskId);
  const told = frames.some(({ events }) =>
    ((events ?? []) as Frame[]).some(({ kind }) => kind === "message.reacted"),
  );
  const chat = frames.findLast(({ t }) => t === "task.snapshot")!;
  expect(chat.requests).toMatchObject([{ prompt: "Robin was asked about an email." }]);
  // Told of it, or told to load the older pages again, which have it.
  expect(told || chat.upToDate !== true).toBe(true);
});

it.each(["sent", "not-sent", "unconfirmed"] as const)(
  "#3617: with a team, everyone else who has the chat open is told that an email is being sent and then that it ended %s, and is sent the chat anew only for the answer",
  async (state) => {
    const s = await setup();
    const kit = await s.enter("kit");
    await chatOf(kit, s.taskId);
    s.asksEmail("mail");
    const [asked] = (await until(kit, (frame) => frame.t === "task.events")).events as Frame[];
    expect(asked!.payload).not.toHaveProperty("mailState");
    s.answers("mail", "send", { digest: DIGEST });
    const anew = await until(kit, (frame) => frame.t === "task.snapshot");
    expect((anew.requests as Frame[])[0]).toMatchObject({ mailState: "sending" });
    s.ok("mail.state", {
      ...{ turnId: s.turnId, requestId: "mail", state },
      ...(state === "sent" && { receipt: "gmail-1" }),
    });
    await caughtUp(kit);
    const since = kit.texts
      .slice(kit.texts.indexOf(JSON.stringify(anew)) + 1)
      .map((text) => JSON.parse(text) as Frame);
    expect(since.filter(({ t }) => t === "task.snapshot")).toEqual([]);
    const told = since.flatMap((frame) => (frame.t === "task.events" ? frame.events : []));
    expect((told as Frame[]).map(({ kind, payload }) => [kind, payload])).toEqual([
      [
        "request.changed",
        {
          ...{ turnId: s.turnId, requestId: "mail", kind: "approval", status: "answered" },
          ...{ prompt: "Robin was asked about an email.", mailState: state },
          options: [{ id: "decline", label: "Don't send" }],
        },
      ],
    ]);
    expect(await cardOf(kit, s, "mail")).toMatchObject({ mailState: state });
  },
);

it("#3617: with a team, everyone else is told that a failed draft may be there only where it may, also once a later report of the call leaves it out", async () => {
  const s = await setup();
  const [me, kit] = [await s.enter("me"), await s.enter("kit")];
  await chatOf(kit, s.taskId);
  const to = LETTER.to[0]!;
  const input = { account: DESK, ...LETTER };
  const may = s.step("may", "save_gmail_draft", input);
  may("failed", { engineTitle: to });
  may("failed");
  s.step("none", "save_gmail_draft", input)("failed");
  s.step("saved", "save_gmail_draft", input)("completed", { engineTitle: to });
  // Only a draft's title says that: another tool's says what it acted on.
  s.step("read", "read_gmail", input)("failed", { engineTitle: to });
  await caughtUp(kit);
  const live = kit.texts
    .map((text) => JSON.parse(text) as Frame)
    .flatMap((frame) => (frame.t === "task.events" ? (frame.events as Frame[]) : []))
    .map(({ payload }) => payload as Frame)
    .filter(({ status }) => status !== "running");
  expect(live.map(({ itemId, mayBeSaved }) => [itemId, mayBeSaved])).toEqual([
    ["may", true],
    ["may", true],
    ["none", undefined],
    ["saved", undefined],
    ["read", undefined],
  ]);
  const { items } = await chatOf(kit, s.taskId);
  expect(items.map(({ id, mayBeSaved }) => [id, mayBeSaved])).toEqual([
    ["may", true],
    ["none", undefined],
    ["saved", undefined],
    ["read", undefined],
  ]);
  expect(words(kit)).toEqual([]);
  // Its person is told who it is to instead.
  const mine = (await chatOf(me, s.taskId)).items;
  expect(mine.map(({ engineTitle }) => engineTitle)).toEqual([to, undefined, to, to]);
  expect(mine.every((item) => !("mayBeSaved" in item))).toBe(true);
});

it.each([
  { tool: "Read gmail", what: "read mail" },
  { tool: "Read calendar", what: "read the calendar" },
])(
  "#3617: with a team, everyone else reads that the person is asked whether the bot may $what, then that they were",
  async ({ tool, what }) => {
    const s = await setup();
    const [me, kit] = [await s.enter("me"), await s.enter("kit")];
    s.asksRead("read", tool);
    expect(await cardOf(me, s, "read")).toMatchObject({
      prompt: `${tool}: ${DESK}`,
      text: `${DESK} newer_than:2d`,
      options: [YES, NO],
      you: MAY,
    });
    const card = await cardOf(kit, s, "read");
    const bot = s.record.view((state) => state.bot("bot-1"))!.name;
    expect(card).toMatchObject({
      prompt: `Robin is asked whether ${bot} may ${what}.`,
      options: [NO],
      byOwner: true,
      you: MAY_DECLINE,
    });
    expect(card).not.toHaveProperty("text");
    s.answers("read", "allow_once");
    const told = await until(kit, (frame) => frame.t === "task.snapshot");
    expect((told.requests as Frame[])[0]!.prompt).toBe(
      `Robin was asked whether ${bot} may ${what}.`,
    );
  },
);

it("#3617: with a team, everyone else reads that the person is asked whether the bot may use an account, and that it was allowed", async () => {
  const s = await setup();
  const [me, kit] = [await s.enter("me"), await s.enter("kit")];
  s.asksAccount();
  const id = `${ACCOUNT_CARD}desk`;
  expect((await cardOf(me, s, id)).prompt).toContain(DESK);
  const card = await cardOf(kit, s, id);
  expect(card).toMatchObject({
    prompt: "Robin is asked whether Bot may use a connected account.",
    options: [{ id: "decline", label: "Don't allow" }],
    byOwner: true,
  });
  expect(card).not.toHaveProperty("action");
  s.answers(id, ANSWER_FIRST);
  const told = await until(kit, (frame) => frame.t === "task.snapshot");
  expect((told.requests as Frame[])[0]).toMatchObject({
    prompt: "Robin was asked whether Bot may use a connected account.",
    answer: { optionId: "allow_once" },
  });
});

it("#3617: with a team, only the person whose account it is allows a draft or a reading, on their app or a device they marked, and who may decline stays", async () => {
  const s = await setup();
  const answer = async (who: Who, requestId: string, optionId: string) =>
    ask(await s.enter(who), "command", "request.answer", {
      turnId: s.turnId,
      requestId,
      answer: { optionId },
    });
  for (const asks of [s.asksDraft, s.asksRead]) {
    const card = `${asks.name}-1`;
    asks(card);
    for (const who of ["noor", "kit", "sam"] as const)
      expect(await answer(who, card, "allow_once")).toEqual({
        ok: false,
        reason: "Only the owner can allow this.",
      });
    expect((await answer("phone", card, "allow_once")).ok).toBe(false);
    expect((await answer("sam", card, "decline")).ok).toBe(false);
    expect(s.record.view((state) => state.request(s.turnId, card))!.status).toBe("open");
    expect((await answer("marked", card, "allow_once")).ok).toBe(true);
    asks(`${asks.name}-2`);
    expect((await answer("me", `${asks.name}-2`, "allow_once")).ok).toBe(true);
    asks(`${asks.name}-3`);
    expect((await answer("kit", `${asks.name}-3`, "decline")).ok).toBe(true);
  }
});

it("#3617: with one person on the engine, a phone nobody marked still allows a draft", async () => {
  const s = await setup({ team: false });
  s.asksDraft("draft");
  const phone = await s.enter("phone");
  const given = { turnId: s.turnId, requestId: "draft", answer: { optionId: "allow_once" } };
  expect((await ask(phone, "command", "request.answer", given)).ok).toBe(true);
});

it("#3617: with a team, a Send from a device nobody marked is answered with who is asked, and no address", async () => {
  const s = await setup();
  s.asksEmail("mail");
  const phone = await s.enter("phone");
  const send = {
    turnId: s.turnId,
    requestId: "mail",
    answer: { optionId: "send" },
    digest: DIGEST,
  };
  expect(await ask(phone, "command", "request.answer", send)).toEqual({
    ok: false,
    reason: `Robin is asked about an email.${HINT}`,
  });
});

it("#7457: only the original owner's devices see widget calls in shared task events, history and item reads", async () => {
  for (const team of [true, false]) {
    const s = await setup({ team });
    const { taskId, turnId } = s;
    const me = await s.enter("marked");
    const other = await s.enter(team ? "sam" : "phone");
    const { sequence } = await chatOf(other, taskId);
    await chatOf(me, taskId);
    const tools = ["make_widget", "update_widget", "widget_guide"];
    const input = { design: { name: LETTER.subject }, values: { next: DESK } };
    for (const tool of tools) {
      s.step(tool, tool, input, `clawtrate: ${tool}`)("completed", { engineTitle: LETTER.subject });
    }
    s.ok("turn.end", { turnId, status: "finished" });
    s.run();
    const { items } = await asksForAll(s, other, sequence);
    expect(items.map((item) => item.engineTool)).toEqual(tools);
    expect(words(other)).toEqual([]);
    for (const itemId of tools) {
      expect(await ask(me, "read", "task.item", { taskId, turnId, itemId })).toMatchObject({
        value: { item: { input, detail: FOUND, engineTitle: LETTER.subject } },
      });
    }
  }
});

it.each(Object.keys(ACCOUNT_TOOLS))(
  "#3617: with a team, everyone else sees that a step of %s happened, live and when they open it, and nothing it was given or found",
  async (tool) => {
    const s = await setup();
    const [me, kit] = [await s.enter("me"), await s.enter("kit")];
    for (const peer of [me, kit]) await chatOf(peer, s.taskId);
    const done = s.step("call", tool, { account: DESK, ...LETTER }, `clawtrate: ${tool}`);
    done("completed", { engineTitle: LETTER.to[0] });
    const item = { itemId: "call", kind: "tool_call", title: `mcp__clawtrate__${tool}` };
    const live: Frame[] = [];
    while (live.length < 2) {
      const { events } = await until(kit, (frame) => frame.t === "task.events");
      for (const { kind, payload } of events as Frame[])
        if (kind === "item.changed") live.push(payload as Frame);
    }
    expect(live).toEqual([
      { turnId: s.turnId, ...item, status: "running", detail: null },
      { turnId: s.turnId, ...item, status: "completed", detail: null, engineTool: tool },
    ]);
    const read = { taskId: s.taskId, turnId: s.turnId, itemId: "call" };
    const { value } = await ask(kit, "read", "task.item", read);
    const { itemId: id, ...rest } = item;
    expect(value).toEqual({
      item: {
        ...{ id, ...rest, turnId: s.turnId, taskId: s.taskId, status: "completed" },
        ...{ detail: null, ordinal: 1, engineTool: tool },
        ...{ startedAt: expect.any(Number), endedAt: expect.any(Number) },
      },
      cut: false,
    });
    expect(await ask(me, "read", "task.item", read)).toMatchObject({
      value: {
        item: { detail: FOUND, engineTitle: LETTER.to[0], input: { account: DESK, ...LETTER } },
      },
    });
  },
);

it("#3617: with a team, any other step, card and tool's title is sent to everyone as it is", async () => {
  const s = await setup();
  const kit = await s.enter("kit");
  // Another server's tool of the same name is no use of a connected account.
  const other = { turnId: s.turnId, kind: "tool_call", status: "completed", detail: "Six found" };
  s.ok("turn.item", { ...other, itemId: "a", title: "mcp__post__read_gmail", input: { q: "x" } });
  s.ok("turn.item", {
    ...{ ...other, itemId: "b", title: "mcp__clawtrate__remember", input: { text: "Soup" } },
    ...{ engineTool: "remember", engineTitle: "Soup" },
  });
  s.ok("turn.request", {
    ...{ turnId: s.turnId, requestId: "c", kind: "approval", status: "open" },
    ...{ prompt: "Read gmail settings page", options: [YES, NO] },
  });
  const { items, requests } = await chatOf(kit, s.taskId);
  const held = s.record.snapshot(s.taskId);
  expect(items).toEqual(JSON.parse(JSON.stringify(held.items)));
  expect(requests).toMatchObject([{ prompt: "Read gmail settings page", options: [YES, NO] }]);
});

it("#3617: with a team, a command or a search that names such a tool is sent to everyone as it is", async () => {
  const s = await setup();
  s.connects();
  const kit = await s.enter("kit");
  const title = 'rg "clawtrate: read_gmail" src';
  for (const kind of ["command", "search"])
    s.ok("turn.item", {
      ...{ turnId: s.turnId, itemId: kind, kind, status: "completed", title, detail: "Six found" },
      input: { command: title },
    });
  const { items } = await chatOf(kit, s.taskId);
  const [command, search] = JSON.parse(JSON.stringify(s.record.snapshot(s.taskId).items));
  expect(items).toEqual([{ ...command, does: { reads: "rg src" } }, search]);
});

it("#6643: what a command reads goes with the command, and never with a step withheld from someone", async () => {
  const s = await setup();
  s.connects();
  const [me, kit] = [await s.enter("me"), await s.enter("kit")];
  const title = "cat orders/week.txt && rm orders/old.txt";
  const step = (itemId: string, more: Frame = {}) =>
    s.ok("turn.item", {
      ...{ turnId: s.turnId, itemId, kind: "command", status: "completed", title, detail: "Six" },
      ...{ input: { command: title, description: "Read the week's orders" }, ...more },
    });
  const live = async (peer: Peer, itemId: string) => {
    await caughtUp(peer);
    return peer.texts.filter((text) => text.includes(`"${itemId}"`)).join("\n");
  };
  for (const peer of [me, kit]) await chatOf(peer, s.taskId);
  step("open");
  // One the engine proved to be its own tool that uses a connected account.
  step("withheld", { engineTool: "read_gmail" });
  const does = { changes: "Delete orders/old.txt" };
  for (const peer of [me, kit]) expect(await live(peer, "open")).toContain(JSON.stringify(does));
  expect(await live(me, "withheld")).toContain(JSON.stringify(does));
  const sent = await live(kit, "withheld");
  expect(sent).toMatch(/"title":"mcp__clawtrate__read_gmail"/);
  const held = async (peer: Peer) => (await chatOf(peer, s.taskId)).items;
  expect(await held(me)).toMatchObject([{ does }, { does }]);
  const [open, withheld] = await held(kit);
  expect(open).toMatchObject({ title, does });
  expect(withheld).toMatchObject({ title: "mcp__clawtrate__read_gmail", detail: null });
  for (const said of [sent, JSON.stringify(withheld)])
    expect(said).not.toMatch(/"does"|orders|old\.txt|Read the week/);
  // It is worked out as it is sent: the record keeps the call alone.
  expect(JSON.stringify(s.record.eventsAfter(0))).not.toContain('"does"');
});

it("#3617: with a team, a step of a program that titles its calls as it likes is sent to everyone else as a tool call alone, once the engine knows an account", async () => {
  const s = await setup();
  s.db.exec("UPDATE bots SET agent = 'kiro'");
  const [me, kit] = [await s.enter("me"), await s.enter("kit")];
  const input = { account: DESK, ...LETTER };
  const step = (itemId: string, kind: string, title: string) =>
    s.ok("turn.item", {
      ...{ turnId: s.turnId, itemId, kind, status: "completed", title, detail: FOUND, input },
    });
  step("before", "tool_call", "Look around");
  const shown = async (peer: Peer, itemId: string) => {
    const { value } = await ask(peer, "read", "task.item", {
      ...{ taskId: s.taskId, turnId: s.turnId, itemId },
    });
    return (value as Frame).item as Frame;
  };
  expect(await shown(kit, "before")).toMatchObject({ title: "Look around", input });
  s.connects();
  step("mail", "tool_call", "Send an email to the ferry");
  step("find", "search", "Berths for Monday");
  step("run", "command", "ls");
  for (const itemId of ["mail", "find"]) {
    expect(await shown(me, itemId)).toMatchObject({ detail: FOUND, input });
    const item = await shown(kit, itemId);
    expect(item).toMatchObject({ kind: "tool_call", title: "Tool call", detail: null });
    expect(item).not.toHaveProperty("input");
  }
  expect(await shown(kit, "run")).toMatchObject({ title: "ls", detail: FOUND });
});

it("#3617: with a team, a card of such a program is the person's alone to allow where its step may use an account, and says no more to everyone else", async () => {
  const s = await setup();
  s.db.exec("UPDATE bots SET agent = 'kiro', model = 'one', model_subscription = 'kiro'");
  const [me, kit] = [await s.enter("me"), await s.enter("kit")];
  const { turnId } = s;
  const options = [YES, { id: "reject", label: "Deny" }];
  /** The program's card, with its step where it has one of that kind. */
  const asks = (requestId: string, prompt: string, kind?: string) => {
    const step = { turnId, itemId: requestId, status: "running", title: prompt, detail: null };
    if (kind !== undefined) s.ok("turn.item", { ...step, kind });
    s.ok("turn.request", {
      ...{ turnId, requestId, kind: "approval", status: "open", prompt, options },
      ...(kind !== undefined && { itemId: requestId }),
    });
  };
  const answer = async (requestId: string, optionId: string) =>
    ask(kit, "command", "request.answer", { turnId, requestId, answer: { optionId } });
  asks("acp:1", "Look around", "tool_call");
  expect(await cardOf(kit, s, "acp:1")).toMatchObject({ prompt: "Look around", options });
  expect((await answer("acp:1", "allow_once")).ok).toBe(true);
  s.connects();
  const title = `Write to ${LETTER.to[0]}`;
  for (const [id, kind] of [["acp:2", "tool_call"], ["acp:3"]] as const) {
    asks(id, title, kind);
    expect(await cardOf(me, s, id)).toMatchObject({ prompt: title, options });
    const card = await cardOf(kit, s, id);
    expect(card).toMatchObject({
      ...{ prompt: "Robin is asked whether Bot may use a tool.", options: options.slice(1) },
      byOwner: true,
    });
    expect(listed(s)?.prompt).toBe("Use a tool?");
    const refused = { ok: false, reason: "Only the owner can allow this." };
    expect(await answer(id, "allow_once")).toEqual(refused);
    expect((await answer(id, "reject")).ok).toBe(true);
    expect((await cardOf(kit, s, id)).prompt).toBe("Robin was asked whether Bot may use a tool.");
  }
  // A command says what it runs, and the engine's own cards what they are for.
  for (const [id, kind] of [["acp:4", "command"], ["tool-5"]] as const) {
    asks(id, "ls", kind);
    expect(await cardOf(kit, s, id)).toMatchObject({ prompt: "ls", options });
    expect(listed(s)?.prompt).toBe("ls");
    expect((await answer(id, "allow_once")).ok).toBe(true);
  }
  expect(kit.texts.filter((text) => text.includes(LETTER.to[0]!))).toEqual([]);
});

/** Whose words a message is, as the engine is told by the connection it came from. */
const FROM = {
  me: { allowed: "owner", owner: true },
  marked: { allowed: "manage", owner: true, device: "marked" },
  kit: { allowed: "manage", owner: false, person: "kit", device: "kit" },
  phone: { allowed: "manage", owner: false, device: "phone" },
} as const satisfies Record<string, From>;
type Writer = keyof typeof FROM;

/**
 * A new chat of a Kiro bot, once the engine knows an account, with a run for each one's words in
 * turn. It is the first one's chat, or `whose`: the others' words are from before a team, or were
 * carried there.
 */
function chatBy(s: Setup, writers: readonly Writer[], whose = writers[0]): Setup {
  s.db.exec("UPDATE bots SET agent = 'kiro', model = 'one', model_subscription = 'kiro'");
  if (s.record.view((state) => state.connections()).length === 0) s.connects();
  const from = whose && FROM[whose];
  const taskId = String(s.ok("task.create", { botId: "bot-1" }, from).events[0]!.taskId);
  let turnId = "";
  for (const who of writers) {
    if (turnId !== "") s.ok("turn.end", { turnId, status: "finished" });
    s.ok("message.send", { taskId, text: "Look around" }, FROM[who]);
    turnId = s.record.snapshot(taskId).turns.at(-1)!.id;
    s.ok("turn.begin", { turnId, canSteer: true });
  }
  return { ...s, taskId, turnId };
}
const CALL = {
  ...{ kind: "tool_call", status: "completed", title: "Look around" },
  ...{ detail: "Two files", input: { path: "notes" } },
};
/** In the chat, a step of its program's and the card it puts up for the next. */
function works({ ok, turnId }: Setup, requestId = "acp:1", title = CALL.title) {
  ok("turn.item", { ...CALL, turnId, itemId: requestId, title });
  ok("turn.request", {
    ...{ turnId, requestId, itemId: requestId, kind: "approval", status: "open" },
    ...{ prompt: title, options: [YES, NO] },
  });
}

/** Whether the owner's words, and nobody else's, are behind the run, so it may use their account. */
const mayUse = ({ record }: Setup, turnId: string) =>
  record.view((state) => wordsMayUse(state, turnId, state.ownerPerson()));

it("#3617: in a chat a Manager began, the steps and cards of a program that titles its calls as it likes stay as it gives them, and the Manager allows them", async () => {
  const s = await setup();
  expect(mayUse(s, chatBy(s, ["me"]).turnId)).toBe(true);
  // Also once the owner writes in it: no run there may use an account.
  for (const writers of [["kit"], ["kit", "me"]] as const) {
    const chat = chatBy(s, writers);
    const [me, kit] = [await s.enter("me"), await s.enter("kit")];
    expect(mayUse(s, chat.turnId)).toBe(false);
    await chatOf(kit, chat.taskId);
    works(chat);
    const live = (await until(kit, (frame) => frame.t === "task.events")).events as Frame[];
    expect(live[0]!.payload).toMatchObject(CALL);
    for (const peer of [me, kit]) {
      const { items, requests } = await chatOf(peer, chat.taskId);
      expect(items).toMatchObject([{ kind: "tool_call", title: CALL.title, detail: CALL.detail }]);
      expect(requests).toMatchObject([{ prompt: CALL.title, options: [YES, NO], you: MAY }]);
      expect(requests[0]).not.toHaveProperty("byOwner");
    }
    expect(listed(chat)?.prompt).toBe(CALL.title);
    const yes = {
      ...{ turnId: chat.turnId, requestId: "acp:1" },
      answer: { optionId: "allow_once" },
    };
    expect(await ask(kit, "command", "request.answer", yes)).toMatchObject({ ok: true });
    // One that names a tool that uses an account is kept to its person here too.
    works(chat, "acp:2", "clawtrate_read_gmail");
    const { items, requests } = await chatOf(kit, chat.taskId);
    expect(items[1]).toMatchObject({ title: "mcp__clawtrate__read_gmail", detail: null });
    expect(requests[1]).toMatchObject({ byOwner: true, options: [NO] });
    expect(listed(chat)?.prompt).toBe("Read gmail");
  }
});

it("#6256: several options chosen leave a chat its owner's, as one does, and typed words don't", async () => {
  const s = await setup();
  const options = ["North", "South", "East"].map((label, at) => ({ id: `${at + 1}`, label }));
  const after = (answer: Frame) => {
    const { taskId, turnId } = chatBy(s, ["me"]);
    const card = { turnId, requestId: "beds", kind: "question", status: "open" };
    s.ok("turn.request", { ...card, prompt: "Which beds?", options, several: true });
    s.ok("request.answer", { turnId, requestId: "beds", answer }, FROM.kit);
    s.ok("turn.end", { turnId, status: "finished" });
    s.ok("message.send", { taskId, text: "And now?" }, FROM.me);
    return mayUse(s, s.record.snapshot(taskId).turns.at(-1)!.id);
  };
  expect(after({ optionId: "1" })).toBe(true);
  expect(after({ optionIds: ["1", "3"] })).toBe(true);
  expect(after({ text: "North, East" })).toBe(false);
});

it.each([
  ["is a Manager's", undefined],
  ["is of someone who was removed since", undefined],
  ["was carried there as theirs alone", "UPDATE messages SET by_client = 0 WHERE id = :id"],
])(
  "#3617: where such steps and cards stay whole as the message that began the chat %s, the owner's words there can't use their account",
  async (which, change) => {
    const s = await setup();
    const chat = chatBy(s, ["kit", "me"]);
    const { messageId } = s.record.snapshot(chat.taskId).turns[0]!;
    if (change !== undefined) s.db.prepare(change).run({ id: messageId });
    if (which.includes("removed")) s.ok("person.remove", { personId: "kit" }, FROM.me);
    expect(s.record.view((state) => state.begunByOther(chat.taskId))).toBe(true);
    expect(mayUse(s, chat.turnId)).toBe(false);
  },
);

/** That everyone else is sent the chat's step and card with nothing of what they are about. */
async function staysClosed(chat: Setup) {
  works(chat);
  const kit = await chat.enter("kit");
  const { items, requests } = await chatOf(kit, chat.taskId);
  const item = items.find(({ id }) => id === "acp:1");
  expect(item).toMatchObject({ title: "Tool call", detail: null });
  expect(requests.find(({ id }) => id === "acp:1")).toMatchObject({
    prompt: "Robin is asked whether Bot may use a tool.",
    byOwner: true,
  });
  expect(listed(chat)?.prompt).toBe("Use a tool?");
  const answer = { optionId: "allow_once" };
  expect(
    await ask(kit, "command", "request.answer", {
      ...{ turnId: chat.turnId, requestId: "acp:1", answer },
    }),
  ).toEqual({ ok: false, reason: "Only the owner can allow this." });
}

it.each([
  { by: "the owner, on their app", writers: ["me", "kit"] },
  { by: "the owner, on a device they marked", writers: ["marked", "kit"] },
  { by: "the owner, though it is a Manager's", writers: ["me", "kit"], whose: "kit" },
  { by: "a device nobody marked", writers: ["phone", "kit"] },
] as { by: string; writers: Writer[]; whose?: Writer }[])(
  "#3617: in a chat begun by $by, such a step and card stay the person's alone, also where a Manager writes in it",
  async ({ writers, whose }) => {
    await staysClosed(chatBy(await setup(), writers, whose));
  },
);

it("#3617: a chat is judged by the message its first run began with, once a queued one before it is taken back", async () => {
  const s = await setup();
  const { taskId } = chatBy(s, [], "kit");
  const begun = () => s.record.view((state) => state.begunByOther(taskId));
  const sends = (who: Writer) => {
    s.ok("message.send", { taskId, text: "Look around" }, FROM[who]);
    return s.record.snapshot(taskId).messages.at(-1)!.id;
  };
  const takesBack = (messageId: string) => s.ok("queued.take-back", { messageId });
  expect(begun()).toBe(false);
  const first = sends("kit");
  expect(begun()).toBe(true);
  const second = sends("me");
  takesBack(first);
  expect(begun()).toBe(false);
  sends("kit");
  expect(begun()).toBe(false);
  takesBack(second);
  expect(begun()).toBe(true);
});

it.each([
  ["came from Slack", "UPDATE messages SET via = 'slack' WHERE id = :id"],
  ["is several people's", "UPDATE messages SET person_id = 'several' WHERE id = :id"],
  ["is nobody's known", "UPDATE messages SET person_id = NULL WHERE id = :id"],
  [
    "was carried with words that aren't known to be theirs",
    "UPDATE messages SET by_client = 0, unproven = 1 WHERE id = :id",
  ],
  [
    "only chose an option",
    `UPDATE messages SET answers_json = (SELECT json_object('turnId', turn_id, 'requestId', id)
      FROM requests WHERE status = 'answered') WHERE id = :id`,
  ],
  ["is gone", "DELETE FROM messages WHERE id = :id"],
  [
    "is in a chat brought here",
    "UPDATE tasks SET source = 'x' WHERE id = (SELECT task_id FROM messages WHERE id = :id)",
  ],
  [
    "is in a chat that others were brought into",
    `INSERT INTO messages (id, task_id, role, text, status, created_at, ordinal, source)
      SELECT 'brought', task_id, 'person', 'Hi', 'sent', 1, 99, 'x' FROM messages WHERE id = :id`,
  ],
])(
  "#3617: such a step and card stay the person's alone where the message that began the chat %s",
  async (_, change) => {
    const s = await setup();
    s.asksRead("read");
    s.answers("read", "allow_once");
    const chat = chatBy(s, ["kit"]);
    const { messageId } = s.record.snapshot(chat.taskId).turns[0]!;
    s.db.prepare(change).run({ id: messageId });
    await staysClosed(chat);
  },
);

it("#3617: with a team, a step of Claude Code or Codex stays as it is for everyone once its subscription is removed", async () => {
  const s = await setup();
  s.connects();
  const kit = await s.enter("kit");
  const itemId = "find";
  s.ok("turn.item", {
    ...{ turnId: s.turnId, itemId, kind: "search", status: "completed", title: "Ferry times" },
    detail: FOUND,
  });
  s.db.exec("UPDATE bots SET agent = 'kiro'");
  s.db.exec("UPDATE turns SET subscription_id = 'removed'");
  const { value } = await ask(kit, "read", "task.item", {
    ...{ taskId: s.taskId, turnId: s.turnId, itemId },
  });
  expect((value as Frame).item).toMatchObject({ title: "Ferry times", detail: FOUND });
});

it("#3617: with a team, a run's end sends the chat anew only for a card it closed", async () => {
  const s = await setup();
  const kit = await s.enter("kit");
  await chatOf(kit, s.taskId);
  const anew = () => kit.texts.filter((text) => text.includes('"t":"task.snapshot"')).length;
  s.asksDraft("answered");
  s.answers("answered", "allow_once");
  await caughtUp(kit);
  const once = anew();
  s.ok("turn.end", { turnId: s.turnId, status: "finished" });
  await caughtUp(kit);
  expect(anew()).toBe(once);
  const turnId = s.run();
  const draft = { kind: "access", draft: { from: DESK, ...LETTER } };
  s.ok("turn.request", {
    ...{ turnId, requestId: "open", kind: "approval", status: "open", action: draft },
    ...{ prompt: `Save gmail draft: ${DESK}`, options: [YES, NO] },
  });
  s.ok("turn.end", { turnId, status: "finished" });
  await caughtUp(kit);
  expect(anew()).toBe(once + 1);
});

it("#3617: every Google tool a bot has is one whose steps and cards are kept to the account's person", () => {
  const use = { groups: ["calendar", "mail"] } as unknown as GoogleUse;
  const tools = googleTools(use)
    .map(({ name }) => name)
    // It reads no account and names none: the card it brings up is where access is chosen.
    .filter((name) => name !== "connect_google");
  expect(tools.sort()).toEqual(Object.keys(ACCOUNT_TOOLS).sort());
  for (const [prompt, tool] of [
    [`Read gmail: ${DESK}`, "read_gmail"],
    ["Read calendar", "read_calendar"],
    ["Read calendar, with nothing given", "read_calendar"],
    [`Save gmail draft: ${DESK}`, "save_gmail_draft"],
    [`Send gmail: ${DESK}`, "send_gmail"],
    ["Message Otto: Read gmail: all of it", undefined],
  ] as const)
    expect(accountAsked({ kind: "approval", prompt })).toBe(tool);
  // One its agent's program asks about itself, by the tool's own name.
  for (const tool of ["mcp__clawtrate__read_gmail", "clawtrate_read_gmail"]) {
    expect(accountAsked({ kind: "approval", prompt: "x", action: { kind: "tool", tool } })).toBe(
      "read_gmail",
    );
    expect(accountAsked({ kind: "approval", prompt: tool })).toBe("read_gmail");
    const command = { kind: "command", command: tool };
    expect(accountAsked({ kind: "approval", prompt: tool, action: command })).toBeUndefined();
  }
  expect(accountAsked({ kind: "question", prompt: `Read gmail: ${DESK}` })).toBeUndefined();
});

it("#3617: an app that has the chat open when somebody joins is sent it anew, a waiting email with it, and again once its device is marked", async () => {
  const s = await setup({ team: false });
  const [me, phone] = [await s.enter("me"), await s.enter("phone")];
  s.asksEmail("mail");
  expect((await chatOf(phone, s.taskId)).requests).toMatchObject([
    { action: { mail: { from: DESK, ...LETTER } } },
  ]);
  s.ok("person.join", { personId: "kit", name: "Kit", role: "manager" });
  const anew = await until(phone, (frame) => frame.t === "task.snapshot");
  expect(anew).toMatchObject({ upToDate: true, requests: [{ id: "mail" }] });
  expect((anew.requests as Frame[])[0]).toMatchObject({
    prompt: "Robin is asked about an email.",
  });
  const since = phone.texts.indexOf(JSON.stringify(anew));
  expect(since).toBeGreaterThan(0);
  const rows = s.record.deviceRows().all();
  const { id } = rows.find((each) => !each.ownerDevice)!;
  s.asksDraft("draft");
  await caughtUp(phone);
  const later = phone.texts.slice(since).join("\n");
  expect(WORDS.filter((each) => later.includes(each))).toEqual([]);
  await markOwn(me, phone, id);
  const whole = await until(phone, (frame) => frame.t === "task.snapshot");
  expect((whole.requests as Frame[]).at(-1)).toMatchObject({
    action: { draft: { from: DESK, ...LETTER } },
  });
});

it("#3617: a device marked, or no longer, while its app was away is sent a waiting draft anew as it follows the chat from where it was", async () => {
  const s = await setup();
  s.asksDraft("draft");
  for (const [who, whole] of [
    ["marked", true],
    ["phone", false],
  ] as const) {
    const peer = await s.enter(who);
    const { sequence } = s.record.snapshot(s.taskId);
    peer.send({ t: "follow", stream: "task", taskId: s.taskId, after: sequence });
    const { upToDate, requests } = await until(peer, (frame) => frame.t === "task.snapshot");
    expect(upToDate).toBe(true);
    expect("action" in (requests as Frame[])[0]!).toBe(whole);
  }
});

it("#3617: with a team, a notification about an email, a draft or a reading goes to its person's devices alone", async () => {
  const s = await setup();
  for (const who of [...OTHERS, "marked"] as const) {
    const peer = await s.enter(who);
    expect(await peer.call("device.push.set", { address: `at-${who}` })).toMatchObject({
      ok: true,
    });
    peer.socket.close();
    await peer.closed;
  }
  const me = await s.enter("me");
  for (;;) {
    const { value } = await ask(me, "read", "devices.list", {});
    if ((value as unknown as Frame[]).every(({ connected }) => connected !== true)) break;
  }
  s.asksEmail("mail");
  s.asksDraft("draft");
  s.asksRead("read");
  await s.sender.received(3);
  // One the others are told of, so nothing of theirs is still on its way.
  s.ok("turn.request", {
    ...{ turnId: s.turnId, requestId: "c", kind: "approval", status: "open" },
    ...{ prompt: "Run it?", options: [YES, NO] },
  });
  await s.sender.received(6);
  const told = s.sender.bodies.map((body) => /at-(\w+)/.exec(body)?.[1]);
  expect(told.slice(0, 3)).toEqual(["marked", "marked", "marked"]);
  expect(told.slice(3).sort()).toEqual(["kit", "marked", "noor"]);
  const all = s.sender.bodies.join("\n");
  expect(WORDS.filter((each) => all.includes(each))).toEqual([]);
});

it("#3617: with a team, a brief's list says a draft, a reading and the account wait without the address", async () => {
  for (const [team, draft, read, account] of [
    [
      false,
      `Save gmail draft: ${DESK}`,
      `Read gmail: ${DESK}`,
      `Can Bot use ${DESK} for this request from Slack?`,
    ],
    [true, "Save gmail draft", "Read gmail", "Use a connected account?"],
  ] as const) {
    const s = await setup({ team });
    s.asksDraft("draft");
    expect(listed(s)?.prompt).toBe(draft);
    s.answers("draft", "decline");
    s.asksRead("read");
    expect(listed(s)?.prompt).toBe(read);
    s.answers("read", "decline");
    s.asksAccount();
    expect(listed(s)?.prompt).toBe(account);
  }
});

it("#5980: with a team, a page of history is measured by what each person is sent of it", async () => {
  const s = await setup();
  s.step("read-1", "read_gmail", { account: DESK })("completed");
  const command = { turnId: s.turnId, itemId: "ls", kind: "command", title: "ls" };
  s.ok("turn.item", { ...command, status: "completed", detail: "Six files" });
  s.ok("turn.end", { turnId: s.turnId, status: "finished" });
  s.run();
  const before = s.record.snapshot(s.taskId).messages.at(-1)!.id;
  const large = (itemId: string) =>
    s.db
      .prepare("UPDATE items SET detail_json = ? WHERE id = ?")
      .run(JSON.stringify("y".repeat(4 * 1024 * 1024)), itemId);
  const [marked, sam] = [await s.enter("marked"), await s.enter("sam")];
  // What an app says of who asks counts for nothing.
  const read = (peer: Peer) =>
    ask(peer, "read", "task.history", { taskId: s.taskId, before, accountsClosed: true });

  large("read-1");
  expect(await read(marked)).toEqual({ ok: false, reason: "too large" });
  const { ok, value } = await read(sam);
  expect(ok).toBe(true);
  expect(value!.items).toMatchObject([{ id: "read-1", detail: null }, { detail: "Six files" }]);

  large("ls");
  expect(await read(sam)).toEqual({ ok: false, reason: "too large" });
});

it("#8612: that a run went without its bot's accounts is said to the owner, and with a team to nobody else", async () => {
  for (const team of [false, true]) {
    const s = await setup({ team });
    const told = async (who: Who) => {
      const peer = await s.enter(who);
      await chatOf(peer, s.taskId);
      const before = peer.texts.length;
      const { events } = s.ok("turn.notice", { taskId: s.taskId, accountsOff: true });
      // What is kept says nothing of accounts, as an older engine sends it to anyone.
      expect(JSON.stringify(events)).not.toMatch(/account/i);
      await caughtUp(peer);
      // As it happened, and as the chat is sent anew.
      const live = peer.texts.slice(before).join("\n").includes("connected accounts");
      const { messages } = await chatOf(peer, s.taskId);
      const lines = messages.filter(({ text }) => String(text).includes("connected accounts"));
      expect(lines.every(({ line }) => line === null)).toBe(true);
      return [live, lines.length > 0];
    };
    for (const who of ["me", "marked"] as const) expect(await told(who)).toEqual([true, true]);
    for (const who of team ? OTHERS : (["phone"] as const))
      expect(await told(who), who).toEqual([!team, !team]);
  }
});

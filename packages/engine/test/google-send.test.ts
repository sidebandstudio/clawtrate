import { createHash, randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { expect, it, onTestFinished } from "vitest";
import { ScriptedAgent, type ScriptStep } from "@clawtrate/agents";
import { signInGoogle } from "../../../apps/desktop/src/host/google.ts";
import { tempDir } from "../../../test/temp-dir.ts";
import { googleAccounts } from "../src/connections/accounts.ts";
import { connectedAccounts } from "../src/connections/record.ts";
import { briefOf } from "../src/devices/brief.ts";
import {
  botEffectHandlers,
  createBotResolver,
  createToolEndpoint,
  createTurnRunner,
  ENGINE_PROTOCOL,
  Live,
  TOOLS_RULES,
  type EngineRecord,
  type StoredEvent,
} from "../src/index.ts";
import { olderMailPrompt, viewEvent, viewHeld } from "../src/older-view.ts";
import type { AgentRequest, MailSend } from "../src/wire/frames.ts";
import { googleServer } from "./google-server.ts";
import { recordPath, testRecord } from "./helpers.ts";
import { connect, manualClock, owner, serve, type Frame, type Peer } from "./socket.ts";

const DESK = "desk@example.com";
/** Words only the email holds. None may reach the access log. */
const EMAIL_WORDS = ["Harbour supper", "lighthouse-key", "ferry@example.com", "budget.pdf"];

/** A turn that waits until the test lets it go, then says "Done". */
const HOLD: ScriptStep[] = [
  { type: "pause", ms: 1 },
  { type: "say", pieces: ["Done"] },
];

const until = (record: EngineRecord, match: (event: StoredEvent) => boolean) =>
  new Promise<StoredEvent>((resolve) => {
    const stop = record.subscribe((event) => {
      if (!match(event)) return;
      stop();
      resolve(event);
    });
  });

/** An engine with a stand-in Google, one bot ("ada") and its account connected by the owner. */
async function setup() {
  const remote = await googleServer();
  onTestFinished(remote.close);
  const path = recordPath();
  const record = testRecord(path, { newId: randomUUID });
  const root = tempDir("bots-");
  const home = tempDir("engine-home-");
  const clock = manualClock();
  clock.advance(10_000);
  const held: (() => void)[] = [];
  const agent = new ScriptedAgent({
    turns: Array.from({ length: 10 }, () => HOLD),
    clock: { sleep: () => new Promise<void>((resolve) => held.push(resolve)) },
  });
  const accounts = googleAccounts(record, { ...remote.google, groups: ["mail"] });
  onTestFinished(accounts.close);
  const endpoint = createToolEndpoint({
    record,
    botsRoot: root,
    home,
    clock,
    google: accounts.use!,
  });
  onTestFinished(() => endpoint.close());
  const runner = createTurnRunner({
    record,
    agents: new Map([["codex", agent]]),
    resolveBot: createBotResolver({ record, botsRoot: root, rules: TOOLS_RULES }),
    live: new Live(),
    clock,
    tools: endpoint,
  });
  onTestFinished(() => runner.close());
  const worker = record.startWorker({
    handlers: { ...botEffectHandlers(record, root), ...runner.handlers },
    now: clock.now,
  });
  const server = await serve(record, {
    tools: endpoint,
    clock,
    readers: endpoint.readers(),
    callers: accounts.callers,
  });
  let n = 0;
  const commit = (kind: string, payload: Frame) =>
    record.commit({ id: `test-${++n}`, kind, payload, at: 5000 });
  commit("bot.create", { name: "Ada", job: "", agent: "codex" });
  await worker.drain();

  // The owner connects the account, through the owner's own socket, as the desktop app does.
  const me = await owner(server.port);
  let calls = 0;
  const engine = {
    async call(kind: string, payload: Frame) {
      const id = `call-${++calls}`;
      me.send({ t: "call", kind, payload, id });
      for (;;) {
        const answer = await me.next();
        if (answer.id !== id) continue;
        if (!answer.ok) throw new Error(String(answer.reason));
        return answer.value;
      }
    },
  };
  remote.fake.address = DESK;
  const stop = new AbortController().signal;
  await signInGoogle(
    engine,
    { kind: "connection.connect", groups: ["mail"] },
    { remote: false },
    stop,
    remote.browser,
  );
  const desk = record.shell().connections!.find((each) => each.address === DESK)!.id;
  const grant = (mode: string, capability = "send") =>
    commit("grant.set", {
      connectionId: desk,
      botId: "ada",
      capability,
      mode,
      reviewed: record.shell().sequence,
    }).receipt;

  // The token of the session the last turn opened.
  let sessionToken: string | undefined;
  const openSession = agent.openSession.bind(agent);
  agent.openSession = async (input) => {
    sessionToken = input?.toolServer?.bearerToken;
    return openSession(input);
  };

  /** A task of the bot with a turn running, and an MCP client of its session. */
  const working = async () => {
    const taskId = String(commit("task.create", { botId: "ada" }).events[0]?.taskId);
    const began = until(record, (event) => event.kind === "turn.began" && event.taskId === taskId);
    sessionToken = undefined;
    commit("message.send", { taskId, text: "Hello" });
    await began;
    const token = sessionToken;
    if (token === undefined) throw new Error("no tool server was given");
    const mcp = new Client({ name: "test", version: "1" });
    const url = new URL(`http://127.0.0.1:${server.port}/mcp`);
    await mcp.connect(
      new StreamableHTTPClientTransport(url, {
        requestInit: { headers: { Authorization: `Bearer ${token}` } },
      }),
    );
    onTestFinished(() => mcp.close());
    const call = async (args: Frame) => {
      const result = await mcp.callTool({
        name: "send_gmail",
        arguments: { account: DESK, ...args },
      });
      const text = (result.content as { text: string }[])[0]?.text ?? "";
      return { text, error: result.isError === true };
    };
    return { taskId, call };
  };

  /** The next email card the task opens. */
  const asked = (taskId: string) =>
    until(
      record,
      (event) =>
        event.kind === "request.changed" &&
        event.taskId === taskId &&
        event.payload.status === "open" &&
        (event.payload.action as { mail?: unknown } | undefined)?.mail !== undefined,
    );
  const mailOf = (taskId: string, requestId: string): MailSend | undefined =>
    record.snapshot(taskId).requests.find((each) => each.id === requestId)?.action?.mail;
  /** Each send attempt on the account, oldest first: bot, capability, outcome and count. */
  const history = () => {
    const read = record.readers()["connection.log"]!({ connectionId: desk }) as {
      value: { entries: { capability: string; outcome: string; count: number }[] };
    };
    return read.value.entries
      .map(({ capability, outcome, count }) => ({ capability, outcome, count }))
      .reverse();
  };
  const logText = () => {
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      return JSON.stringify(db.prepare("SELECT * FROM connection_log").all());
    } finally {
      db.close();
    }
  };
  /** The command a client sends to answer a card, on `peer`'s socket; its result frame. */
  let sent = 0;
  const answer = async (peer: Peer, kind: string, request: StoredEvent, payload: Frame = {}) => {
    const id = `answer-${++sent}`;
    const { turnId, requestId } = request.payload;
    peer.send({ t: "command", id, kind, payload: { turnId, requestId, ...payload } });
    for (;;) {
      const frame = await peer.next();
      if (frame.t === "result" && frame.id === id) return frame;
    }
  };
  const send = (
    request: StoredEvent,
    digest = (request.payload.action as { mail: MailSend }).mail.digest,
  ) => answer(me, "request.answer", request, { answer: { optionId: "send" }, digest });
  const release = () => {
    for (const resolve of held.splice(0)) resolve();
  };
  return {
    ...remote,
    path,
    record,
    root,
    server,
    me,
    desk,
    commit,
    grant,
    working,
    asked,
    mailOf,
    history,
    logText,
    answer,
    send,
    release,
    worker,
  };
}

const raw = (text: string) => Buffer.from(text, "base64url").toString("utf8");

it("#4108: the email shows whole in one card, and Send sends that exact email once, Sent only on Gmail's receipt", async () => {
  const s = await setup();
  expect(s.grant("ask").status).toBe("accepted");
  writeFileSync(join(s.root, "ada", "budget.pdf"), "%PDF-1.4 the budget");
  const { taskId, call } = await s.working();
  const opened = s.asked(taskId);
  const reply = call({
    to: ["ferry@example.com"],
    cc: ["dock@example.com"],
    bcc: ["keeper@example.com"],
    subject: "Harbour supper",
    body: "Bring the lighthouse-key.\nSee you at six.",
    attachments: ["budget.pdf"],
  });
  const request = await opened;
  // One preview of exactly what goes: account, every recipient, subject, text and each file.
  expect(request.payload).toMatchObject({
    kind: "approval",
    prompt: `Send this email from ${DESK}?`,
    options: [
      { id: "send", label: "Send" },
      { id: "decline", label: "Don't send" },
    ],
    action: {
      kind: "access",
      mail: {
        from: DESK,
        to: ["ferry@example.com"],
        cc: ["dock@example.com"],
        bcc: ["keeper@example.com"],
        subject: "Harbour supper",
        body: "Bring the lighthouse-key.\nSee you at six.",
        attachments: [{ name: "budget.pdf", type: "application/pdf", size: 19 }],
        state: "waiting",
      },
    },
  });
  const mail = (request.payload.action as { mail: MailSend }).mail;
  expect(mail.digest).toMatch(/^[a-f0-9]{64}$/);
  expect(s.record.snapshot(taskId).task?.status).toBe("waiting");
  // Nothing reaches Gmail before the person decides.
  expect(s.fake.sent).toEqual([]);
  // A push says only that it wants to send an email: never who to, or what.
  expect(s.record.view((state) => briefOf(request, state, "approval"))).toBe(
    "Wants to send an email",
  );

  expect(await s.send(request)).toMatchObject({ ok: true });
  expect(await reply).toEqual({
    text: `Sent the email from ${DESK}. Gmail confirmed it.`,
    error: false,
  });
  // Exactly once, and exactly the email shown, Bcc and file included.
  expect(s.fake.sent).toHaveLength(1);
  const message = raw(s.fake.sent[0]!);
  expect(message).toContain(
    `From: ${DESK}\r\nTo: ferry@example.com\r\nCc: dock@example.com\r\nBcc: keeper@example.com\r\nSubject: Harbour supper\r\n`,
  );
  expect(message).toContain('Content-Disposition: attachment; filename="budget.pdf"');
  expect(message).toContain(Buffer.from("%PDF-1.4 the budget").toString("base64"));
  expect(message).toContain(
    Buffer.from("Bring the lighthouse-key.\r\nSee you at six.").toString("base64"),
  );
  expect(createHash("sha256").update(Buffer.from(s.fake.sent[0]!, "base64url")).digest("hex")).toBe(
    mail.digest,
  );
  expect(s.mailOf(taskId, String(request.payload.requestId))).toMatchObject({
    state: "sent",
    sentAt: expect.any(Number),
  });
  // The card can't be answered again, and nothing more goes.
  expect(await s.send(request)).toMatchObject({ ok: false });
  expect(s.fake.sent).toHaveLength(1);
  expect(s.history()).toEqual([{ capability: "send", outcome: "ok", count: 1 }]);
  const log = s.logText();
  for (const words of EMAIL_WORDS) expect(log).not.toContain(words);
});

it("#4108: any change voids the approval: a Send for another version is refused, a changed file sends nothing, a newer email replaces one waiting", async () => {
  const s = await setup();
  expect(s.grant("ask").status).toBe("accepted");
  const notes = join(s.root, "ada", "notes.txt");
  writeFileSync(notes, "Version one.");
  const { taskId, call } = await s.working();
  const email = {
    to: ["ferry@example.com"],
    subject: "Notes",
    body: "Here.",
    attachments: ["notes.txt"],
  };

  // A Send naming any other email is refused, and the card still waits.
  let opened = s.asked(taskId);
  let reply = call(email);
  let request = await opened;
  expect(await s.send(request, "0".repeat(64))).toMatchObject({
    ok: false,
    reason: "This email changed. Review it again before sending.",
  });
  expect(s.mailOf(taskId, String(request.payload.requestId))?.state).toBe("waiting");

  // The file changes after the person saw the email: Send sends nothing, and the email is voided.
  writeFileSync(notes, "Version two.");
  expect(await s.send(request)).toMatchObject({ ok: true });
  expect(await reply).toEqual({
    text: "Something in the email changed after the person saw it, such as an attached file, so it was not sent. Ask again if it should still go.",
    error: true,
  });
  expect(s.fake.sent).toEqual([]);
  expect(s.mailOf(taskId, String(request.payload.requestId))?.state).toBe("voided");

  // Asked again: a new card, with a new digest, which needs its own approval.
  opened = s.asked(taskId);
  const first = call({ ...email, subject: "Notes, first" });
  const older = await opened;
  // Before it is answered, the bot asks to send a changed email: the older one is voided.
  opened = s.asked(taskId);
  reply = call({ ...email, subject: "Notes, second" });
  request = await opened;
  expect(await first).toEqual({
    text: "You asked to send a newer email, so this one was not sent.",
    error: true,
  });
  expect(s.mailOf(taskId, String(older.payload.requestId))?.state).toBe("voided");
  expect(await s.send(older)).toMatchObject({ ok: false });
  const digest = (request.payload.action as { mail: MailSend }).mail.digest;
  expect(digest).not.toBe((older.payload.action as { mail: MailSend }).mail.digest);
  expect(await s.send(request)).toMatchObject({ ok: true });
  expect((await reply).error).toBe(false);
  expect(s.fake.sent).toHaveLength(1);
  expect(raw(s.fake.sent[0]!)).toContain("Subject: Notes, second\r\n");
  expect(s.history()).toEqual([
    { capability: "send", outcome: "denied", count: 0 },
    { capability: "send", outcome: "denied", count: 0 },
    { capability: "send", outcome: "ok", count: 1 },
  ]);
});

it("#4108: only the person who connected the account approves: a paired device, operate alone, a manager and Always allow are refused", async () => {
  const s = await setup();
  expect(s.grant("ask").status).toBe("accepted");
  const { taskId, call } = await s.working();
  const opened = s.asked(taskId);
  const reply = call({ to: ["ferry@example.com"], subject: "Hi", body: "Hello." });
  const request = await opened;

  // A paired device holds every scope a device gets, manage among them: it is not the person.
  s.me.send({ t: "call", id: "code", kind: "device.code.create", payload: {} });
  let made: Frame;
  do made = await s.me.next();
  while (made.id !== "code");
  const { code } = (made as { value: { code: string } }).value;
  const phone = await connect(s.server.port);
  phone.send({ t: "hello", protocol: ENGINE_PROTOCOL, pair: { code, name: "Phone" } });
  expect(await phone.next()).toMatchObject({ t: "welcome", scopes: ["read", "operate", "manage"] });
  const mail = (request.payload.action as { mail: MailSend }).mail;
  const notYours = `Only the person who connected ${DESK} can approve this email.`;
  for (const [kind, payload] of [
    ["request.answer", { answer: { optionId: "send" }, digest: mail.digest }],
    ["request.answer", { answer: { optionId: "decline" } }],
    ["request.skip", {}],
  ] as const)
    expect(await s.answer(phone, kind, request, payload)).toMatchObject({
      ok: false,
      reason: notYours,
    });
  // The rule itself: only the owner's own credential, never a device or a narrower scope.
  expect(connectedAccounts(["read", "operate"], undefined)).toBe(false);
  expect(connectedAccounts(["read", "operate", "manage"], "device-1")).toBe(false);
  expect(connectedAccounts(["read", "operate", "manage", "owner"], "device-1")).toBe(false);
  expect(connectedAccounts(["read", "operate", "manage", "owner"], undefined)).toBe(true);

  // Not even the person may allow it for good.
  expect(
    await s.answer(s.me, "request.answer", request, {
      answer: { optionId: "send", always: true },
      digest: mail.digest,
    }),
  ).toMatchObject({ ok: false, reason: "That approval can't be allowed for good." });
  // Nor answer it in words.
  expect(
    await s.answer(s.me, "request.answer", request, { answer: { text: "send it" } }),
  ).toMatchObject({ ok: false });
  expect(s.fake.sent).toEqual([]);
  expect(s.mailOf(taskId, String(request.payload.requestId))?.state).toBe("waiting");

  // The person who connected it declines: nothing goes.
  expect(
    await s.answer(s.me, "request.answer", request, { answer: { optionId: "decline" } }),
  ).toMatchObject({ ok: true });
  expect(await reply).toEqual({
    text: "The person chose not to send this email. Nothing was sent.",
    error: false,
  });
  expect(s.mailOf(taskId, String(request.payload.requestId))?.state).toBe("declined");
  expect(s.fake.sent).toEqual([]);
  expect(s.history()).toEqual([{ capability: "send", outcome: "denied", count: 0 }]);
});

it("#4108: Send is Off or Ask, never Allow: Off refuses before Gmail, Off while waiting sends nothing, and nothing sets Allow", async () => {
  const s = await setup();
  // A new bot starts with Send Off.
  const { taskId, call } = await s.working();
  const email = { to: ["ferry@example.com"], subject: "Harbour supper", body: "lighthouse-key" };
  expect(await call(email)).toEqual({
    text: `You may not send Gmail from ${DESK}. Only the owner can set it to ask first.`,
    error: true,
  });
  expect(s.fake.api).toEqual([]);

  // Allow is refused on the wire, and the record itself can't hold such a grant.
  expect(s.grant("allow")).toMatchObject({ status: "refused", error: "Invalid grant." });
  const db = new DatabaseSync(s.path);
  expect(() =>
    db
      .prepare(`INSERT INTO connection_grants (connection_id, bot_id, capability, mode, since)
        VALUES (?, 'ada', 'send', 'allow', 1)`)
      .run(s.desk),
  ).toThrow(/CHECK constraint failed/);
  db.close();

  // Ask, then Off while the card waits: Send then sends nothing.
  expect(s.grant("ask").status).toBe("accepted");
  const opened = s.asked(taskId);
  const reply = call(email);
  const request = await opened;
  expect(s.grant("off").status).toBe("accepted");
  expect(await s.send(request)).toMatchObject({ ok: true });
  expect(await reply).toEqual({
    text: `The owner changed your permission to send Gmail from ${DESK} before the email went, so it was not sent.`,
    error: true,
  });
  expect(s.mailOf(taskId, String(request.payload.requestId))?.state).toBe("refused");
  expect(s.fake.sent).toEqual([]);
  expect(s.history()).toEqual([
    { capability: "send", outcome: "blocked", count: 0 },
    { capability: "send", outcome: "blocked", count: 0 },
  ]);
  const log = s.logText();
  for (const words of EMAIL_WORDS) expect(log).not.toContain(words);
});

it("#4108: a refusal from Gmail reads Not sent and an answer without its receipt reads Not confirmed, each sent once", async () => {
  const s = await setup();
  expect(s.grant("ask").status).toBe("accepted");
  const { taskId, call } = await s.working();
  const email = { to: ["ferry@example.com"], subject: "Hi", body: "Hello." };
  const attempt = async () => {
    const opened = s.asked(taskId);
    const reply = call(email);
    const request = await opened;
    expect(await s.send(request)).toMatchObject({ ok: true });
    return {
      result: await reply,
      state: s.mailOf(taskId, String(request.payload.requestId))?.state,
    };
  };

  s.fake.apiStatus = 400;
  expect(await attempt()).toEqual({
    result: {
      text: `Gmail refused to send the email from ${DESK}, so it was not sent.`,
      error: true,
    },
    state: "not-sent",
  });
  s.fake.apiStatus = 200;
  const unconfirmed = {
    result: {
      text: `Gmail did not confirm whether the email from ${DESK} was sent. Don't send it again: ask the person to check the Sent folder in Gmail first.`,
      error: true,
    },
    state: "unconfirmed",
  };
  // Answered, but not with the sent message.
  s.fake.sendAnswer = {};
  expect(await attempt()).toEqual(unconfirmed);
  // No answer at all.
  s.fake.sendAnswer = undefined;
  s.fake.dropSend = true;
  expect(await attempt()).toEqual(unconfirmed);
  s.fake.dropSend = false;
  s.fake.apiStatus = 503;
  expect(await attempt()).toEqual(unconfirmed);
  // Each was tried once, and none again.
  expect(s.fake.api.filter((each) => each.endsWith("/messages/send"))).toHaveLength(4);
  expect(s.fake.sent).toHaveLength(2);

  // The record takes Sent only with Gmail's receipt, and only from sending.
  const request = s.record.snapshot(taskId).requests.at(-1)!;
  const mark = (state: string, receipt?: string) =>
    s.commit("mail.state", {
      turnId: request.turnId,
      requestId: request.id,
      state,
      ...(receipt && { receipt }),
    }).receipt.status;
  expect(mark("sent", "sent-9")).toBe("refused");
  expect(s.history().map((each) => each.outcome)).toEqual(["failed", "failed", "failed", "failed"]);
});

it("#4108: Sent is recorded only from sending, with Gmail's receipt", async () => {
  const s = await setup();
  expect(s.grant("ask").status).toBe("accepted");
  const { taskId, call } = await s.working();
  const opened = s.asked(taskId);
  void call({ to: ["ferry@example.com"], subject: "Hi", body: "Hello." }).catch(() => {});
  const request = await opened;
  const { turnId, requestId } = request.payload;
  const mark = (state: string, receipt?: string) =>
    s.commit("mail.state", { turnId, requestId, state, ...(receipt && { receipt }) }).receipt
      .status;
  // Not from waiting, and never without a receipt.
  expect(mark("sent", "sent-1")).toBe("refused");
  expect(mark("sending")).toBe("accepted");
  expect(mark("sent")).toBe("refused");
  expect(mark("sent", "sent-1")).toBe("accepted");
  expect(s.mailOf(taskId, String(requestId))?.state).toBe("sent");
  expect(mark("unconfirmed")).toBe("refused");
});

it("#4108: an app that doesn't read emails is sent the request without the email, with Don't send alone", () => {
  const mail: MailSend = {
    from: DESK,
    to: ["ferry@example.com"],
    cc: [],
    bcc: ["keeper@example.com"],
    subject: "Harbour supper",
    body: "lighthouse-key",
    attachments: [],
    digest: "a".repeat(64),
    state: "waiting",
  };
  const payload = {
    turnId: "turn",
    requestId: "mail-1",
    kind: "approval",
    prompt: `Send this email from ${DESK}?`,
    options: [
      { id: "send", label: "Send" },
      { id: "decline", label: "Don't send" },
    ],
    status: "open",
    action: { kind: "access", mail },
  };
  const event: StoredEvent = {
    sequence: 1,
    eventId: "e",
    commandId: "c",
    taskId: "task",
    kind: "request.changed",
    occurredAt: 1,
    payload,
  };
  const view = { retries: true, recovery: true, quotes: true, mail: false };
  const older = viewEvent(event, view).payload;
  expect(older).toEqual({
    ...payload,
    prompt: olderMailPrompt(DESK),
    options: [{ id: "decline", label: "Don't send" }],
    action: { kind: "access" },
  });
  expect(olderMailPrompt(DESK)).toBe(
    `A bot wants to send an email from ${DESK}. Update Clawtrate to see the email and decide.`,
  );
  for (const words of EMAIL_WORDS) expect(JSON.stringify(older)).not.toContain(words);
  expect(viewEvent(event, { ...view, mail: true })).toBe(event);
  const request = { ...payload, id: "mail-1", taskId: "task", answer: null, createdAt: 1 };
  const held = viewHeld(
    { turns: [], messages: [], requests: [request as unknown as AgentRequest] },
    view,
  );
  expect(held.requests[0]).toMatchObject({
    prompt: olderMailPrompt(DESK),
    options: [{ id: "decline", label: "Don't send" }],
    action: { kind: "access" },
  });
});

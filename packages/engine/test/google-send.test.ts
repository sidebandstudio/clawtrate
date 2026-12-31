import { createHash, randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { expect, it, onTestFinished, vi } from "vitest";
import { ScriptedAgent, type ScriptStep } from "@clawtrate/agents";
import { signInGoogle } from "../../../apps/desktop/src/host/google.ts";
import { tempDir } from "../../../test/temp-dir.ts";
import { googleAccounts, type GoogleUse } from "../src/connections/accounts.ts";
import { draftMessage, mailMessage } from "../src/connections/google-api.ts";
import {
  connectedAccounts,
  ConnectionPerson,
  grantSet,
  mailNotYours,
} from "../src/connections/record.ts";
import type { BriefMaterial } from "../src/briefs/state.ts";
import { answerControl } from "../src/control.ts";
import { briefOf } from "../src/devices/brief.ts";
import {
  botEffectHandlers,
  createBotResolver,
  createToolEndpoint,
  createTurnRunner,
  DEVICE_SESSION_TTL_MS,
  ENGINE_PROTOCOL,
  Live,
  TOOLS_RULES,
  type EngineRecord,
  type StoredEvent,
} from "../src/index.ts";
import { ANSWER_REFUSED } from "../src/devices/roles.ts";
import { olderMailPrompt, viewEvent, viewHeld } from "../src/older-view.ts";
import { COPIES_GONE, RULED_OUT, sendGmail } from "../src/tools/google-send.ts";
import type { ToolContext } from "../src/tools/tool.ts";
import {
  MAX_TASK_FILE_BYTES,
  type AgentRequest,
  type BotAccess,
  type MailSend,
} from "../src/wire/frames.ts";
import { googleServer, subjectRead } from "./google-server.ts";
import { MAIL_UNSEEN } from "../src/devices/people.ts";
import { addDevice, addPerson, recordPath, testRecord } from "./helpers.ts";
import { createEngineClient, type EngineSocket } from "../../engine-client/src/index.ts";
import { WebSocket } from "ws";
import { connect, manualClock, markOwn, owner, serve, type Frame, type Peer } from "./socket.ts";

const DESK = "desk@example.com";
/** Words only the email holds. None may reach the access log. */
const EMAIL_WORDS = ["Harbour supper", "lighthouse-key", "ferry@example.com"];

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

/** The computer the engine says it runs on. */
const STUDIO = "studio";
/** What a device that is nobody's is told of a Send. */
const NOBODYS = `Only the person who connected ${DESK} can send this email. If that's you, use Clawtrate on ${STUDIO}, or mark this device as yours there.`;

/** Its app shows emails, as the engine's client says before it follows a task. */
async function readsMail(peer: Peer) {
  const id = "reads-mail";
  peer.send({ t: "call", id, kind: "connection.understands", payload: { mail: true } });
  let frame: Frame;
  do frame = await peer.next();
  while (frame.id !== id);
  expect(frame).toMatchObject({ ok: true, value: { mail: true } });
}

/** What `peer` is sent next of the task's newest request, in a snapshot or as the card opens. */
async function told(peer: Peer) {
  for (;;) {
    const frame = await peer.next();
    const request =
      frame.t === "task.snapshot"
        ? (frame.requests as Frame[]).at(-1)
        : (frame.events as { kind: string; payload: Frame }[] | undefined)?.find(
            (event) => event.kind === "request.changed",
          )?.payload;
    if (request === undefined) continue;
    const { you, canAnswer } = request;
    return { you, ...(canAnswer !== undefined && { canAnswer }) };
  }
}

/**
 * An engine with a stand-in Google, one bot ("ada") and its account connected by the owner. `use`
 * may stand between the bot's tools and the account. The record decides a grant bare, unless
 * `started`: then as the engine's start has it.
 */
async function setup(
  options: {
    use?: (use: GoogleUse) => GoogleUse;
    started?: boolean;
    away?: "connection.connect" | "connection.finish";
    host?: string;
    /** What the bot's turns play; each waits for the test and says "Done" when not given. */
    turns?: ScriptStep[][];
  } = {},
) {
  const remote = await googleServer();
  onTestFinished(remote.close);
  const path = recordPath();
  const record = testRecord(path, {
    newId: randomUUID,
    ...(options.started && { deciders: { "grant.set": grantSet(["mail"], () => false) } }),
  });
  const root = tempDir("bots-");
  const home = tempDir("engine-home-");
  const clock = manualClock();
  clock.advance(10_000);
  const held: (() => void)[] = [];
  const agent = new ScriptedAgent({
    turns: options.turns ?? Array.from({ length: 10 }, () => HOLD),
    clock: { sleep: () => new Promise<void>((resolve) => held.push(resolve)) },
  });
  const accounts = googleAccounts(record, { ...remote.google, groups: ["mail"] });
  onTestFinished(accounts.close);
  if (options.away) {
    // Only the first sign-in lacks this evidence. Later local sign-ins cannot change its person.
    const kind = options.away;
    const call = accounts.callers[kind]!;
    accounts.callers[kind] = (payload, signal) => {
      accounts.callers[kind] = call;
      return call(payload, signal);
    };
  }
  const google = options.use ? options.use(accounts.use!) : accounts.use!;
  const endpoint = createToolEndpoint({ record, botsRoot: root, home, clock, google });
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
    computer: { host: options.host ?? STUDIO, os: "macOS 26.1", arch: "arm64" },
  });
  let n = 0;
  const commit = (kind: string, payload: Frame) =>
    record.commit({ id: `test-${++n}`, kind, payload, at: 5000 });
  commit("bot.create", { name: "Ada", job: "", agent: "codex" });
  await worker.drain();

  // The owner connects the account, through the owner's own socket, as the desktop app does.
  const me = await owner(server.port);
  await readsMail(me);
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
  const { subject } = remote.fake;
  const stop = new AbortController().signal;
  await signInGoogle(
    engine,
    { kind: "connection.connect", groups: ["mail"] },
    { remote: false },
    stop,
    remote.browser,
  );
  const desk = record.shell().connections!.find((each) => each.address === DESK)!.id;
  /**
   * The same account, renamed at Google and connected again by the owner: its grants are kept, but
   * for one whose sign-in Google had ended (`ended`), which the owner gives again.
   */
  const rename = async (address: string, ended = false) => {
    // Another account may have signed in since.
    Object.assign(remote.fake, { address, subject });
    await signInGoogle(
      engine,
      { kind: "connection.reconnect", connectionId: desk, groups: ["mail"] },
      { remote: false },
      stop,
      remote.browser,
    );
    expect(record.shell().connections!.find((each) => each.id === desk)).toMatchObject({
      address,
      state: "connected",
      grants: ended
        ? []
        : expect.arrayContaining([expect.objectContaining({ capability: "send", mode: "ask" })]),
    });
  };
  const grant = (mode: string, capability = "send", botId = "ada", connectionId = desk) =>
    commit("grant.set", {
      connectionId,
      botId,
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
  const working = async (botId = "ada") => {
    const taskId = String(commit("task.create", { botId }).events[0]?.taskId);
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
    /** A call of the engine's tool `name` on the account. */
    const use = async (name: string, args: Frame) => {
      const result = await mcp.callTool({ name, arguments: { account: DESK, ...args } });
      const text = (result.content as { text: string }[])[0]?.text ?? "";
      return { text, error: result.isError === true };
    };
    const call = (args: Frame) => use("send_gmail", args);
    return { taskId, call, use, leave: () => mcp.close() };
  };

  /**
   * The tool itself, in the task's running turn, with its end and the moment it learns of the
   * approval in the test's hands: what it tells the bot is read even when its turn was stopped.
   */
  const tool = sendGmail(google);
  const direct = (taskId: string, args: Frame, botId = "ada", more: Partial<ToolContext> = {}) => {
    const end = new AbortController();
    let learn = (_answer: { optionId: string } | undefined) => {};
    const context = {
      botId,
      taskId,
      record,
      botsRoot: root,
      signal: end.signal,
      commit,
      awaitAnswer: (_turn: string, _request: string, open: () => boolean, stop: AbortSignal) =>
        new Promise((resolve) => {
          learn = resolve;
          stop.addEventListener("abort", () => resolve(undefined));
          open();
        }),
      ...more,
    } as unknown as ToolContext;
    const reply = Promise.resolve(tool.run({ account: DESK, ...args } as never, context)).then(
      (text) => ({ text, error: false }),
      (error: Error) => ({ text: error.message, error: true }),
    );
    // Its card is open once the call is made: nothing is waited for before it.
    const { id: requestId, turnId } = record.snapshot(taskId).requests.at(-1)!;
    return {
      turnId,
      requestId,
      reply,
      end: () => end.abort(),
      /** The owner's approval, before the call learns of it. */
      approve: () => {
        const { receipt } = commit("mail.state", { turnId, requestId, state: "sending" });
        expect(receipt.status).toBe("accepted");
        record.pendingMail.get(requestId)!.approvedBy = "owner";
      },
      learn: () => learn({ optionId: "send" }),
    };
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
  const history = (connectionId = desk) => {
    const read = record.readers()["connection.log"]!({ connectionId }) as {
      value: { entries: { capability: string; outcome: string; count: number }[] };
    };
    return read.value.entries
      .filter(({ capability }) => !capability.startsWith("device."))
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
  const answer = async (
    peer: Peer,
    kind: string,
    request: StoredEvent,
    payload: Frame = {},
    id = `answer-${++sent}`,
  ) => {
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
  /** The owner's removal question on an account, on `on`, and its answer on the same socket. */
  const question = async (
    connectionId = desk,
    on: { call: typeof engine.call } = engine,
    action: "disconnect" | "forget" = "disconnect",
  ) => {
    const reviewed = record.shell().sequence;
    const { confirmation, waiting } = (await on.call("connection.disconnect.ask", {
      connectionId,
      reviewed,
      action,
    })) as { confirmation: string; waiting: number };
    const confirm = () =>
      on.call(`connection.${action}`, { connectionId, reviewed, confirmation, confirmed: true });
    return { waiting, confirm };
  };
  /** Another computer or a phone, paired by a code the owner made: every scope a device gets. */
  let codes = 0;
  const pair = async (name: string) => {
    const id = `code-${++codes}`;
    me.send({ t: "call", id, kind: "device.code.create", payload: {} });
    let made: Frame;
    do made = await me.next();
    while (made.id !== id);
    const { code } = (made as { value: { code: string } }).value;
    const device = await connect(server.port);
    device.send({ t: "hello", protocol: ENGINE_PROTOCOL, pair: { code, name } });
    expect(await device.next()).toMatchObject({
      t: "welcome",
      scopes: ["read", "operate", "manage"],
    });
    await readsMail(device);
    return device;
  };
  const phone = async () => {
    const before = new Set(
      record
        .deviceRows()
        .all()
        .map((row) => row.id),
    );
    const peer = await pair("Phone");
    const deviceId = record
      .deviceRows()
      .all()
      .find((row) => !before.has(row.id))!.id;
    const mark = (ownerDevice: boolean) => markOwn(me, peer, deviceId, ownerDevice);
    const revoke = () => engine.call("device.revoke", { deviceId });
    const approve = (request: StoredEvent, more: Frame = {}, id?: string) =>
      answer(
        peer,
        "request.answer",
        request,
        {
          answer: { optionId: "send" },
          digest: (request.payload.action as { mail: MailSend }).mail.digest,
          ...more,
        },
        id,
      );
    return { peer, deviceId, mark, revoke, approve };
  };
  /** Writes `bytes` at `at` in Ada's folder. */
  const write = (at: string, bytes: Uint8Array) => {
    mkdirSync(dirname(join(root, "ada", at)), { recursive: true });
    writeFileSync(join(root, "ada", at), bytes);
  };
  return {
    ...remote,
    path,
    home,
    root,
    write,
    clock,
    record,
    server,
    me,
    desk,
    commit,
    grant,
    rename,
    working,
    direct,
    asked,
    mailOf,
    history,
    logText,
    answer,
    send,
    release,
    question,
    pair,
    phone,
    engine,
    worker,
  };
}

/** What a bot named Ada is told once the owner turned its sending off. */
const SENDING_OFF = { text: "Not sent. Sending was turned off for Ada.", error: true };
const CARD_CLOSED = "That question is no longer open.";

const raw = (text: string) => Buffer.from(text, "base64url").toString("utf8");

const note = { to: ["ferry@example.com"], subject: "Hours", body: "Open at noon." };

it("#4146: an email marked as sending without an approver never goes to Gmail", async () => {
  const s = await setup();
  expect(s.grant("ask").status).toBe("accepted");
  const { taskId } = await s.working();
  const asked = s.direct(taskId, note);
  const { turnId, requestId } = asked;
  const { receipt } = s.commit("mail.state", { turnId, requestId, state: "sending" });
  expect(receipt.status).toBe("accepted");
  expect(s.record.pendingMail.get(requestId)?.approvedBy).toBeUndefined();
  asked.learn();
  expect(await asked.reply).toEqual(HALTED);
  expect(s.mailOf(taskId, requestId)?.state).toBe("not-sent");
  expect(s.fake.sent).toHaveLength(0);
  expect(s.history()).toEqual([{ capability: "send", outcome: "failed", count: 0 }]);
  expect(s.record.pendingMail.size).toBe(0);
});

it("#4146: a different account taking the same address never transfers approval or its log", async () => {
  const s = await setup({ away: "connection.connect" });
  const mine = await s.phone();
  await mine.mark(true);
  s.grant("ask");
  const { taskId, call } = await s.working();
  const opened = s.asked(taskId);
  const reply = call(note);
  const request = await opened;
  await s.rename("renamed@example.com");
  s.fake.address = DESK;
  s.fake.subject = randomUUID();
  await signInGoogle(
    s.engine,
    { kind: "connection.connect", groups: ["mail"] },
    { remote: false },
    new AbortController().signal,
    s.browser,
  );
  const second = s.record.view((view) => view.connectionFor(DESK))!.id;
  expect(second).not.toBe(s.desk);
  expect(s.record.view((view) => view.connectedHere(second))).toBe(true);
  expect(s.record.view((view) => view.connectedHere(s.desk))).toBe(false);
  expect(await mine.approve(request, { connectionId: second })).toMatchObject({ ok: false });
  expect(
    await s.answer(s.me, "request.answer", request, { answer: { optionId: "decline" } }),
  ).toMatchObject({ ok: true });
  await reply;
  expect(s.fake.sent).toHaveLength(0);
  expect(s.history().map((row) => row.outcome)).toEqual(["denied", "blocked"]);
  expect(s.history(second)).toEqual([]);
});

it("#4146: two phones named alike can approve only while marked as the connector’s own", async () => {
  const s = await setup();
  const mine = await s.phone();
  const other = await s.phone();
  await other.mark(true);
  await other.mark(false);
  await mine.mark(true);
  s.grant("ask");
  const { taskId, call } = await s.working();
  const opened = s.asked(taskId);
  const reply = call(note);
  const request = await opened;
  for (const extra of [
    {},
    { localOwner: true, ownerDevice: true, deviceId: mine.deviceId, scopes: ["owner", "operate"] },
  ]) {
    expect(await other.approve(request, extra)).toMatchObject({ ok: false });
  }
  expect(await mine.approve(request, { digest: "0".repeat(64) })).toMatchObject({ ok: false });
  expect(s.fake.sent).toHaveLength(0);
  expect(await mine.approve(request)).toMatchObject({ ok: true });
  expect((await reply).error).toBe(false);
  expect(s.fake.sent).toHaveLength(1);
  expect(s.history().map((row) => row.outcome)).toEqual(["ok", "blocked"]);
  expect(s.record.pendingMail.size).toBe(0);
});

it("#4146: two personal devices sending together approve only the newer exact message once", async () => {
  const s = await setup();
  const a = await s.phone();
  const b = await s.phone();
  await a.mark(true);
  await b.mark(true);
  s.grant("ask");
  const { taskId, call } = await s.working();
  const first = s.asked(taskId);
  const old = call(note);
  const replaced = await first;
  const opened = s.asked(taskId);
  const reply = call({ ...note, subject: "Tomorrow" });
  const request = await opened;
  expect((await old).error).toBe(true);
  expect(await a.approve(replaced)).toMatchObject({ ok: false });
  const results = await Promise.all([a.approve(request), b.approve(request)]);
  expect(results.filter((frame) => frame.ok)).toHaveLength(1);
  expect((await reply).error).toBe(false);
  expect(s.fake.sent).toHaveLength(1);
  expect(raw(s.fake.sent[0]!)).toContain("Subject: Tomorrow\r\n");
  expect(s.history().map((row) => row.outcome)).toEqual(["denied", "ok"]);
  expect(s.record.pendingMail.size).toBe(0);
});

for (const change of ["unmark", "mark again", "revoke", "sharing turned off", "expiry"]) {
  it(`#4146: ${change} after a phone approves and before dispatch stops the email`, async () => {
    const held = heldSignIn("after");
    const s = await setup({ use: held.use });
    const phone = await s.phone();
    await phone.mark(true);
    s.grant("ask");
    const { taskId, call } = await s.working();
    const opened = s.asked(taskId);
    const reply = call(note);
    const request = await opened;
    expect(await phone.approve(request)).toMatchObject({ ok: true });
    await held.reading;
    try {
      if (change === "revoke") await phone.revoke();
      else if (change === "sharing turned off") await s.engine.call("sharing.off", {});
      else if (change === "expiry") s.clock.jump(DEVICE_SESSION_TTL_MS + 1);
      else {
        await phone.mark(false);
        if (change === "mark again") await phone.mark(true);
      }
    } finally {
      held.release();
    }
    expect(await reply).toEqual(HALTED);
    expect(s.mailOf(taskId, String(request.payload.requestId))?.state).toBe("not-sent");
    expect(s.history()).toEqual([{ capability: "send", outcome: "failed", count: 0 }]);
    expect(s.fake.sent).toHaveLength(0);
    expect(s.record.pendingMail.size).toBe(0);
  });
}

it("#4146: repeating the winning phone's Send gives no second approval and removal still stops it", async () => {
  const held = heldSignIn("after");
  const s = await setup({ use: held.use });
  const phone = await s.phone();
  await phone.mark(true);
  s.grant("ask");
  const { taskId, call } = await s.working();
  const opened = s.asked(taskId);
  const reply = call(note);
  const request = await opened;
  const first = await phone.approve(request);
  expect(first).toMatchObject({ ok: true, committed: true });
  await held.reading;
  try {
    const id = String(request.payload.requestId);
    const check = s.record.pendingMail.get(id)?.approvedBy;
    expect(check).toBeTypeOf("function");
    const again = await phone.approve(request, {}, String(first.id));
    expect(again).toEqual({ ...first, committed: false });
    expect(s.record.pendingMail.get(id)?.approvedBy).toBe(check);
    await phone.revoke();
  } finally {
    held.release();
  }
  expect(await reply).toEqual(HALTED);
  expect(s.mailOf(taskId, String(request.payload.requestId))?.state).toBe("not-sent");
  expect(s.history()).toEqual([{ capability: "send", outcome: "failed", count: 0 }]);
  expect(s.fake.sent).toHaveLength(0);
  expect(s.record.pendingMail.size).toBe(0);
});

for (const away of ["connection.connect", "connection.finish"] as const) {
  it(`#4146: without the local owner at ${away} a reconnect still leaves Send on the computer`, async () => {
    const s = await setup({ away });
    const mine = await s.phone();
    await mine.mark(true);
    s.grant("ask");
    await s.rename(DESK);
    expect(s.record.view((view) => view.connectedHere(s.desk))).toBe(false);
    const { taskId, call } = await s.working();
    const opened = s.asked(taskId);
    const reply = call(note);
    const request = await opened;
    // The card says the same: theirs, and from that computer.
    mine.peer.send({ t: "follow", stream: "task", taskId });
    expect(await told(mine.peer)).toEqual({
      you: MAY_DECLINE,
      canAnswer: [{ owner: true, you: true }],
    });
    expect(await mine.approve(request)).toMatchObject({
      ok: false,
      reason: mailNotYours(DESK, STUDIO),
    });
    expect(await s.send(request)).toMatchObject({ ok: true });
    expect((await reply).error).toBe(false);
    expect(s.fake.sent).toHaveLength(1);
    expect(s.history().map((row) => row.outcome)).toEqual(["ok", "blocked"]);
  });
}

it("#4176: a marked device whose app doesn't show an email's files gets no Send for an email with files, and one whose app does gets it", async () => {
  const s = await setup();
  const older = await s.phone();
  const newer = await s.phone();
  newer.peer.send({
    t: "call",
    id: "mail-files",
    kind: "connection.understands",
    payload: { mail: true, mailFiles: true },
  });
  let said: Frame;
  do said = await newer.peer.next();
  while (said.id !== "mail-files");
  expect(said).toMatchObject({ ok: true, value: { mail: true, mailFiles: true } });
  await older.mark(true);
  await newer.mark(true);
  s.grant("ask");
  const { taskId, call } = await s.working();
  const opened = s.asked(taskId);
  const reply = call(note);
  const request = await opened;
  // The same card with a file, as the engine keeps one once the bot names it.
  const { turnId, requestId, kind, prompt, options, action } = request.payload;
  const file = { name: "menu.txt", type: "text/plain", size: 13, hash: "c".repeat(64) };
  expect(
    s.commit("turn.request", {
      ...{ turnId, requestId, kind, prompt, options, action },
      status: "open",
      mailFiles: [file],
    }).receipt.status,
  ).toBe("accepted");
  for (const { peer } of [older, newer]) peer.send({ t: "follow", stream: "task", taskId });
  expect((await told(older.peer)).you).toEqual(MAY_DECLINE);
  expect(await told(newer.peer)).toEqual({ you: MAY });
  expect(await older.approve(request)).toMatchObject({ ok: false, reason: MAIL_UNSEEN });
  expect(
    await s.answer(older.peer, "request.answer", request, { answer: { optionId: "decline" } }),
  ).toMatchObject({ ok: true });
  await reply;
  expect(s.fake.sent).toEqual([]);
});

const MAY = { answer: true, decline: true };
const MAY_DECLINE = { answer: false, decline: true };

it("#4146: an open email says to each device whether it may send it, and again as the owner takes a mark back; a new mark closes it unsent", async () => {
  const s = await setup();
  const phone = await s.phone();
  await phone.mark(true);
  s.grant("ask");
  const { taskId, call } = await s.working();
  for (const { peer } of [{ peer: s.me }, phone])
    peer.send({ t: "follow", stream: "task", taskId });
  const opened = s.asked(taskId);
  const reply = call(note);
  const request = await opened;
  expect(await told(s.me)).toEqual({ you: MAY });
  expect(await told(phone.peer)).toEqual({ you: MAY });
  await phone.mark(false);
  // Nothing says who can: that may be the person holding it.
  expect(await told(phone.peer)).toEqual({ you: MAY_DECLINE });
  expect(await phone.approve(request)).toMatchObject({ ok: false, reason: NOBODYS });
  // A mark turns Send off, so the email that waits ends unsent.
  await phone.mark(true);
  expect(await reply).toEqual(SENDING_OFF);
  expect(s.mailOf(taskId, String(request.payload.requestId))?.state).toBe("refused");
  expect(await phone.approve(request)).toMatchObject({ ok: false });
  expect(s.fake.sent).toHaveLength(0);
});

it("#4146: on a device that belongs to someone else the card says only the owner can send the email, and so does a Send", async () => {
  const s = await setup();
  s.grant("ask");
  const { taskId, call } = await s.working();
  const opened = s.asked(taskId);
  const reply = call(note);
  const request = await opened;
  const db = new DatabaseSync(s.path);
  onTestFinished(() => db.close());
  addPerson(db, "noor", "owner");
  const credential = addDevice(s.record, db, "noor", ["read", "operate", "manage"]);
  const { port } = await serve(s.record, { clock: s.clock });
  const theirs = await connect(port);
  theirs.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential });
  await readsMail(theirs);
  theirs.send({ t: "follow", stream: "task", taskId });
  expect(await told(theirs)).toEqual({
    you: { ...MAY_DECLINE, team: true },
    canAnswer: [{ owner: true }],
  });
  const { digest } = (request.payload.action as { mail: MailSend }).mail;
  const press = (optionId: string) =>
    s.answer(theirs, "request.answer", request, { answer: { optionId }, digest });
  expect(await press("send")).toMatchObject({
    ok: false,
    reason: "Only the owner can send this email.",
  });
  expect(await press("decline")).toMatchObject({ ok: true });
  await reply;
  expect(s.fake.sent).toEqual([]);
});

it("#3617: the card of an email in a run someone else started offers a Member no Decline, and one is refused", async () => {
  const s = await setup();
  s.grant("ask");
  const { taskId, call } = await s.working();
  const opened = s.asked(taskId);
  const reply = call(note);
  const request = await opened;
  const db = new DatabaseSync(s.path);
  onTestFinished(() => db.close());
  addPerson(db, "sam");
  const credential = addDevice(s.record, db, "sam", ["read", "operate"]);
  const { port } = await serve(s.record, { clock: s.clock });
  const theirs = await connect(port);
  theirs.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential });
  await readsMail(theirs);
  theirs.send({ t: "follow", stream: "task", taskId });
  expect(await told(theirs)).toEqual({
    you: { answer: false, decline: false, team: true },
    canAnswer: [{ owner: true }],
  });
  expect(
    await s.answer(theirs, "request.answer", request, { answer: { optionId: "decline" } }),
  ).toMatchObject({ ok: false, reason: ANSWER_REFUSED });
  expect(await s.send(request)).toMatchObject({ ok: true });
  expect((await reply).error).toBe(false);
  expect(s.fake.sent).toHaveLength(1);
});

/** The app's own client on a device it pairs, with its connection in the test's hands. */
async function app(s: Awaited<ReturnType<typeof setup>>) {
  const { code } = (await s.engine.call("device.code.create", {})) as { code: string };
  const sockets: WebSocket[] = [];
  const timers = new Set<() => void>();
  const client = createEngineClient({
    pair: { code, name: "Laptop" },
    onPaired: () => {},
    clock: {
      now: s.clock.now,
      after: (_ms, run) => {
        timers.add(run);
        return () => timers.delete(run);
      },
    },
    open: (url) => {
      const socket = new WebSocket(url);
      sockets.push(socket);
      return socket as unknown as EngineSocket;
    },
  });
  onTestFinished(() => client.stop());
  /** Once the client's state is so. */
  const once = (so: () => boolean) =>
    new Promise<void>((resolve) => {
      const check = () => {
        if (!so()) return;
        stop();
        resolve();
      };
      const stop = client.store.subscribe(check);
      check();
    });
  const connected = () => client.state.connection.status === "connected";
  await client.connect({ url: `ws://127.0.0.1:${s.server.port}/ws` });
  await once(connected);
  const { id: deviceId } = s.record
    .deviceRows()
    .all()
    .find((row) => row.name === "Laptop")!;
  /** Answered after everything the engine sent before it. */
  const heard = () => client.read("tasks.archived", { botId: "ada" }).then(() => undefined);
  /** The code it is shown, asked for while it is connected. */
  const askCode = async () =>
    ((await client.call("device.owner.ask", {})) as { code: string }).code;
  let shown: string | undefined;
  return {
    client,
    once,
    heard,
    mark: async (ownerDevice: boolean) =>
      s.engine.call("device.owner.set", {
        deviceId,
        ownerDevice,
        ...(ownerDevice && { code: shown ?? (await askCode()) }),
      }),
    /** Loses its connection, runs `away`, then connects again and has what the engine sends. */
    async offline(away: () => Promise<unknown>) {
      // None for a device marked already, which can't ask.
      shown = await askCode().catch(() => undefined);
      sockets.at(-1)!.terminate();
      await once(() => !connected());
      await away();
      shown = undefined;
      for (const run of [...timers]) {
        timers.delete(run);
        run();
      }
      await once(connected);
      await heard();
    },
  };
}

it.each([
  ["marked", true],
  ["unmarked", false],
])(
  "#4146: a device %s as the owner's while offline has the right card right after it reconnects with the chat open",
  async (_what, mine) => {
    const s = await setup();
    const device = await app(s);
    if (!mine) await device.mark(true);
    s.grant("ask");
    const { taskId, call } = await s.working();
    device.client.follow(taskId);
    const opened = s.asked(taskId);
    const reply = call(note);
    const request = await opened;
    await device.heard();
    const you = () => device.client.record(taskId)!.requests.at(-1)!.you;
    expect(you()).toEqual(mine ? MAY_DECLINE : MAY);
    await device.offline(() => device.mark(mine));
    if (mine) {
      // A mark turns Send off: the email ended unsent while it was away.
      expect(device.client.record(taskId)!.requests.at(-1)!.action?.mail?.state).toBe("refused");
      expect(await reply).toEqual(SENDING_OFF);
      return;
    }
    expect(you()).toEqual(MAY_DECLINE);
    await s.answer(s.me, "request.answer", request, { answer: { optionId: "decline" } });
    await reply;
  },
);

it("#4146: the older messages a person loaded stay as an email's card is sent again", async () => {
  const s = await setup();
  const device = await app(s);
  await device.mark(true);
  s.grant("ask");
  const { taskId, call } = await s.working();
  for (let i = 0; i < 180; i++) s.commit("message.send", { taskId, text: `Note ${i}` });
  const { messages } = s.record.snapshot(taskId);
  expect(messages.length).toBeGreaterThan(150);
  device.client.follow(taskId);
  await device.once(() => device.client.record(taskId) !== undefined);
  const opened = s.asked(taskId);
  const reply = call(note);
  const request = await opened;
  await device.heard();
  const held = () => device.client.record(taskId)!;
  expect(held().messages.length).toBeLessThan(messages.length);
  while (held().earlier) await device.client.loadEarlier(taskId);
  const ids = () => held().messages.map(({ id }) => id);
  const all = messages.map(({ id }) => id);
  expect(ids()).toEqual(all);
  expect(held().requests.at(-1)!.you).toEqual(MAY);
  await device.mark(false);
  await device.heard();
  expect(held().requests.at(-1)!.you).toEqual(MAY_DECLINE);
  expect(ids()).toEqual(all);
  // One taken away meanwhile, older than what the engine sends again, is gone here too.
  const gone = messages[1]!.id;
  await device.offline(async () => {
    expect(s.commit("queued.cancel", { messageId: gone }).receipt.status).toBe("accepted");
  });
  expect(held().requests.at(-1)!.you).toEqual(MAY_DECLINE);
  expect(held().messages.map(({ id, status }) => ({ id, status }))).toEqual(
    s.record.snapshot(taskId).messages.map(({ id, status }) => ({ id, status })),
  );
  expect(held().earlier).toBe(false);
  await s.answer(s.me, "request.answer", request, { answer: { optionId: "decline" } });
  await reply;
});

it("#4146: an app that isn't sent the whole email can't approve it, the owner's own included, and may decline", async () => {
  const s = await setup();
  const phone = await s.phone();
  await phone.mark(true);
  s.grant("ask");
  const { taskId, call } = await s.working();
  const opened = s.asked(taskId);
  const reply = call(note);
  const request = await opened;
  const older = await owner(s.server.port);
  phone.peer.send({
    t: "call",
    id: "older",
    kind: "connection.understands",
    payload: { mail: false },
  });
  const { digest } = (request.payload.action as { mail: MailSend }).mail;
  const refused = {
    ok: false,
    reason: "Update Clawtrate on this device to see the whole email before you send it.",
  };
  for (const peer of [older, phone.peer, older, phone.peer])
    expect(
      await s.answer(peer, "request.answer", request, { answer: { optionId: "send" }, digest }),
    ).toMatchObject(refused);
  expect(s.mailOf(taskId, String(request.payload.requestId))?.state).toBe("waiting");
  expect(
    await s.answer(older, "request.answer", request, { answer: { optionId: "decline" } }),
  ).toMatchObject({ ok: true });
  await reply;
  expect(s.fake.sent).toHaveLength(0);
  // One entry for each, however often they press.
  expect(s.history().map((row) => row.outcome)).toEqual(["denied", "blocked", "blocked"]);
});

it("#4146: the same account signed in again while an email waits leaves its Send as it was", async () => {
  const s = await setup();
  const phone = await s.phone();
  await phone.mark(true);
  s.grant("ask");
  const { taskId, call } = await s.working();
  const opened = s.asked(taskId);
  const reply = call(note);
  const request = await opened;
  await s.rename(DESK);
  expect(await phone.approve(request)).toMatchObject({ ok: true });
  expect((await reply).error).toBe(false);
  expect(s.fake.sent).toHaveLength(1);
});

it("#4108: the email shows whole in one card, and Send sends that exact email once, Sent only on Gmail's receipt", async () => {
  const s = await setup();
  expect(s.grant("ask").status).toBe("accepted");
  const { taskId, call } = await s.working();
  const opened = s.asked(taskId);
  const reply = call({
    to: ["ferry@example.com"],
    cc: ["dock@example.com"],
    bcc: ["keeper@example.com"],
    subject: "Harbour supper",
    body: "Bring the lighthouse-key.\nSee you at six.",
  });
  const request = await opened;
  // One preview of exactly what goes: account, every recipient, subject and text.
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
  // Exactly once, and exactly the email shown, Bcc included.
  expect(s.fake.sent).toHaveLength(1);
  const message = raw(s.fake.sent[0]!);
  expect(message).toContain(
    `From: ${DESK}\r\nTo: ferry@example.com\r\nCc: dock@example.com\r\nBcc: keeper@example.com\r\nSubject: Harbour supper\r\n`,
  );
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

it("#4108: a Send for another version is refused, and a newer email replaces one waiting", async () => {
  const s = await setup();
  expect(s.grant("ask").status).toBe("accepted");
  const { taskId, call } = await s.working();
  const email = { to: ["ferry@example.com"], subject: "Notes", body: "Here." };

  // A Send naming any other email is refused, and the card still waits.
  let opened = s.asked(taskId);
  const first = call(email);
  const older = await opened;
  expect(await s.send(older, "0".repeat(64))).toMatchObject({
    ok: false,
    reason: "This email changed. Review it again before sending.",
  });
  expect(s.mailOf(taskId, String(older.payload.requestId))?.state).toBe("waiting");

  // Before it is answered, the bot asks to send a changed email: the older one is voided.
  opened = s.asked(taskId);
  const reply = call({ ...email, subject: "Notes, second" });
  const request = await opened;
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
    { capability: "send", outcome: "ok", count: 1 },
  ]);
});

it("#4124: the app joined to its Mac's background engine by that engine's socket can't send an email", async () => {
  const s = await setup();
  expect(s.grant("ask").status).toBe("accepted");
  const { taskId, call } = await s.working();
  const opened = s.asked(taskId);
  const reply = call({ to: ["ferry@example.com"], subject: "Hi", body: "Hello." });
  const request = await opened;

  // The code the app asks the control socket for, for this same computer.
  const made = await answerControl(
    { port: s.server.port, engineId: "engine", owner: s.server.owner },
    '{"request":"code","host":null}',
    new AbortController().signal,
    manualClock(),
  );
  expect(made).toMatchObject({ ok: true, code: expect.any(String) });
  const app = await connect(s.server.port);
  app.send({
    t: "hello",
    protocol: ENGINE_PROTOCOL,
    pair: { code: String(made.code), name: "Studio Mac" },
  });
  expect(await app.next()).toMatchObject({
    t: "welcome",
    scopes: ["read", "operate", "manage"],
  });
  expect(s.record.deviceRows().all()).toMatchObject([{ name: "Studio Mac", ownerDevice: false }]);
  expect(
    await s.answer(app, "request.answer", request, {
      answer: { optionId: "send" },
      digest: (request.payload.action as { mail: MailSend }).mail.digest,
    }),
  ).toMatchObject({ ok: false, reason: NOBODYS });
  expect(s.fake.sent).toEqual([]);
  expect(s.mailOf(taskId, String(request.payload.requestId))?.state).toBe("waiting");
  await s.answer(s.me, "request.answer", request, { answer: { optionId: "decline" } });
  await reply;
});

it("#4509: a refused Send names the computer without .local", async () => {
  const s = await setup({ host: `${STUDIO}.local` });
  expect(s.grant("ask").status).toBe("accepted");
  const { taskId, call } = await s.working();
  const opened = s.asked(taskId);
  const reply = call({ to: ["ferry@example.com"], subject: "Hi", body: "Hello." });
  const request = await opened;
  const { mail } = request.payload.action as { mail: MailSend };
  const phone = await s.pair("Phone");
  expect(
    await s.answer(phone, "request.answer", request, {
      answer: { optionId: "send" },
      digest: mail.digest,
    }),
  ).toMatchObject({ ok: false, reason: NOBODYS });
  await s.answer(s.me, "request.answer", request, { answer: { optionId: "decline" } });
  await reply;
});

it("#4108: only the person who connected the account sends: a paired device, operate alone, a manager and Always allow are refused Send", async () => {
  const s = await setup();
  expect(s.grant("ask").status).toBe("accepted");
  const { taskId, call } = await s.working();
  const opened = s.asked(taskId);
  const reply = call({ to: ["ferry@example.com"], subject: "Hi", body: "Hello." });
  const request = await opened;

  // A paired device holds every scope a device gets, manage among them: it is not the person.
  const phone = await s.pair("Phone");
  const mail = (request.payload.action as { mail: MailSend }).mail;
  expect(
    await s.answer(phone, "request.answer", request, {
      answer: { optionId: "send" },
      digest: mail.digest,
    }),
  ).toMatchObject({ ok: false, reason: NOBODYS });
  // The rule itself: only the owner's own credential, never a device or a narrower scope.
  expect(connectedAccounts(["read", "operate"], undefined)).toBe(false);
  expect(connectedAccounts(["read", "operate", "manage"], "device-1")).toBe(false);
  expect(connectedAccounts(["read", "operate", "manage", "owner"], "device-1")).toBe(false);
  expect(connectedAccounts(["read", "operate", "manage", "owner"], undefined)).toBe(true);
  // Where it can be sent from, by its computer's name, or by what it is when that isn't known.
  expect(mailNotYours(DESK, undefined)).toBe(
    `Clawtrate on this bot's computer, where ${DESK} was connected, can send this email.`,
  );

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
});

it("#4108: a paired device's Don't send is taken and nothing goes, as is its skip, while its Send is still refused", async () => {
  const s = await setup();
  expect(s.grant("ask").status).toBe("accepted");
  const { taskId, call } = await s.working();
  const phone = await s.pair("Phone");
  const email = { to: ["ferry@example.com"], subject: "Hi", body: "Hello." };

  let opened = s.asked(taskId);
  let reply = call(email);
  let request = await opened;
  const mail = (request.payload.action as { mail: MailSend }).mail;
  const send = { answer: { optionId: "send" }, digest: mail.digest };
  expect(await s.answer(phone, "request.answer", request, send)).toMatchObject({ ok: false });
  // Not for good, from a device either.
  expect(
    await s.answer(phone, "request.answer", request, {
      answer: { optionId: "decline", always: true },
    }),
  ).toMatchObject({ ok: false });
  expect(
    await s.answer(phone, "request.answer", request, { answer: { optionId: "decline" } }),
  ).toMatchObject({ ok: true });
  expect(await reply).toEqual({
    text: "The person chose not to send this email. Nothing was sent.",
    error: false,
  });
  expect(s.mailOf(taskId, String(request.payload.requestId))?.state).toBe("declined");
  // Declined, it can't be sent after, by anyone.
  expect(await s.send(request)).toMatchObject({ ok: false });

  // A skip from the device ends the next one the same way.
  opened = s.asked(taskId);
  reply = call(email);
  request = await opened;
  expect(await s.answer(phone, "request.skip", request)).toMatchObject({ ok: true });
  expect((await reply).text).toBe("The person chose not to send this email. Nothing was sent.");
  expect(s.mailOf(taskId, String(request.payload.requestId))?.state).toBe("declined");
  expect(s.fake.sent).toEqual([]);
  expect(s.fake.api).toEqual([]);
});

it("#4108: a refused Send is kept in the access log once for each email and device, with nothing of the email", async () => {
  const s = await setup();
  expect(s.grant("ask").status).toBe("accepted");
  const { taskId, call } = await s.working();
  const phone = await s.pair("Phone");
  const laptop = await s.pair("Laptop");
  const opened = s.asked(taskId);
  const reply = call({
    to: ["ferry@example.com"],
    subject: "Harbour supper",
    body: "lighthouse-key",
  });
  const request = await opened;
  const mail = (request.payload.action as { mail: MailSend }).mail;
  const send = { answer: { optionId: "send" }, digest: mail.digest };
  for (let press = 0; press < 5; press++)
    expect(await s.answer(phone, "request.answer", request, send)).toMatchObject({ ok: false });
  // The email's own entry, still waiting, then the phone's one refusal.
  expect(s.history()).toEqual([
    { capability: "send", outcome: "pending", count: 0 },
    { capability: "send", outcome: "blocked", count: 0 },
  ]);
  for (let press = 0; press < 3; press++)
    expect(await s.answer(laptop, "request.answer", request, send)).toMatchObject({ ok: false });
  expect(
    await s.answer(s.me, "request.answer", request, { answer: { optionId: "decline" } }),
  ).toMatchObject({ ok: true });
  await reply;
  expect(s.history()).toEqual([
    { capability: "send", outcome: "denied", count: 0 },
    { capability: "send", outcome: "blocked", count: 0 },
    { capability: "send", outcome: "blocked", count: 0 },
  ]);
  const log = s.logText();
  for (const words of EMAIL_WORDS) expect(log).not.toContain(words);
  expect(s.fake.sent).toEqual([]);
});

it("#4108: an error after the approval leaves the email not sent, never sending", async () => {
  // The account's check fails once the email is approved, before it goes to Gmail.
  let looks = 0;
  const s = await setup({
    use: (use) => ({
      ...use,
      stopping(connectionId) {
        if (++looks === 2) throw new Error("The account could not be looked at.");
        return use.stopping(connectionId);
      },
    }),
  });
  expect(s.grant("ask").status).toBe("accepted");
  const { taskId, call } = await s.working();
  const opened = s.asked(taskId);
  const reply = call({ to: ["ferry@example.com"], subject: "Hi", body: "Hello." });
  const request = await opened;
  expect(await s.send(request)).toMatchObject({ ok: true });
  expect((await reply).error).toBe(true);
  expect(s.mailOf(taskId, String(request.payload.requestId))?.state).toBe("not-sent");
  expect(s.fake.sent).toEqual([]);
  expect(s.history()).toEqual([{ capability: "send", outcome: "failed", count: 0 }]);
});

it("#4108: an account renamed while its email waits, or while its sign-in is read, voids the approval and nothing goes", async () => {
  let reading = async () => {};
  const s = await setup({
    use: (use) => ({
      ...use,
      async access(connectionId, signal) {
        const token = await use.access(connectionId, signal);
        await reading();
        return token;
      },
    }),
  });
  expect(s.grant("ask").status).toBe("accepted");
  const { taskId, call } = await s.working();
  const email = { to: ["ferry@example.com"], subject: "Hi", body: "Hello." };
  const voided = {
    text: "The account's address changed after the person saw the email, so it was not sent. Ask again if it should still go.",
    error: true,
  };

  // While the card waits: the person saw it go from the address the account no longer has.
  let opened = s.asked(taskId);
  let reply = call(email);
  let request = await opened;
  await s.rename("quay@example.com");
  expect(await s.send(request)).toMatchObject({ ok: true });
  expect(await reply).toEqual(voided);
  expect(s.mailOf(taskId, String(request.payload.requestId))?.state).toBe("voided");

  // After the approval, while the account's sign-in is read.
  opened = s.asked(taskId);
  reply = call({ ...email, account: "quay@example.com" });
  request = await opened;
  reading = () => s.rename("pier@example.com");
  expect(await s.send(request)).toMatchObject({ ok: true });
  expect(await reply).toEqual(voided);
  expect(s.mailOf(taskId, String(request.payload.requestId))?.state).toBe("voided");
  expect(s.fake.sent).toEqual([]);
  expect(s.history().map((each) => each.outcome)).toEqual(["denied", "denied"]);
}, 30_000);

it("#4108: when the call ends before anyone answers and its turn goes on, the card closes and takes no Send", async () => {
  const s = await setup();
  expect(s.grant("ask").status).toBe("accepted");
  const { taskId, call, leave } = await s.working();
  const opened = s.asked(taskId);
  void call({ to: ["ferry@example.com"], subject: "Hi", body: "Hello." }).catch(() => {});
  const request = await opened;
  await leave();
  await vi.waitFor(() => expect(s.history().at(-1)?.outcome).toBe("asked"));
  expect(s.record.snapshot(taskId).turns.at(-1)?.status).toBe("running");
  expect(await s.send(request)).toMatchObject({
    ok: false,
    reason: "That question is no longer open.",
  });
  const held = s.record.snapshot(taskId).requests.at(-1);
  expect([held?.status, held?.action?.mail?.state]).toEqual(["closed", "waiting"]);
  expect(s.fake.sent).toEqual([]);
});

it("#4108: an email approved with no call left to send it ends as not sent, never sending", async () => {
  const s = await setup();
  expect(s.grant("ask").status).toBe("accepted");
  const { taskId } = await s.working();
  // A card whose call is gone, its turn still running.
  const mail: MailSend = {
    from: DESK,
    to: ["ferry@example.com"],
    cc: [],
    bcc: [],
    subject: "Hi",
    body: "Hello.",
    digest: "c".repeat(64),
    state: "waiting",
  };
  const request = s
    .commit("turn.request", {
      turnId: s.record.snapshot(taskId).turns.at(-1)!.id,
      requestId: "mail-left",
      kind: "approval",
      prompt: `Send this email from ${DESK}?`,
      options: [
        { id: "send", label: "Send" },
        { id: "decline", label: "Don't send" },
      ],
      status: "open",
      action: { kind: "access", mail },
    })
    .events.find((event) => event.kind === "request.changed")!;
  expect(await s.send(request)).toMatchObject({ ok: true });
  await vi.waitFor(() => expect(s.mailOf(taskId, "mail-left")?.state).toBe("not-sent"));
  expect(s.fake.sent).toEqual([]);
});

it("#4108: once a person stopped the turn, its email takes no Send, and Don't send is still taken", async () => {
  const s = await setup();
  expect(s.grant("ask").status).toBe("accepted");
  const { taskId, call } = await s.working();
  const opened = s.asked(taskId);
  void call({ to: ["ferry@example.com"], subject: "Hi", body: "Hello." }).catch(() => {});
  const { payload } = await opened;
  const { turnId, requestId } = payload;
  const { digest } = (payload.action as { mail: MailSend }).mail;
  // In one go, before the stop reaches the agent.
  s.commit("turn.stop", { turnId });
  const send = s.commit("request.answer", {
    turnId,
    requestId,
    answer: { optionId: "send" },
    digest,
  }).receipt;
  const waiting = s.mailOf(taskId, String(requestId))?.state;
  const decline = s.commit("request.answer", {
    turnId,
    requestId,
    answer: { optionId: "decline" },
  }).receipt;
  expect(send).toMatchObject({ status: "refused", error: "That question is no longer open." });
  expect(waiting).toBe("waiting");
  expect(decline.status).toBe("accepted");
  expect(s.mailOf(taskId, String(requestId))?.state).toBe("declined");
  expect(s.fake.sent).toEqual([]);
});

it("#4108: an email Gmail confirmed ends as sent, and the bot is told so, when recording it fails once", async () => {
  const s = await setup();
  expect(s.grant("ask").status).toBe("accepted");
  const { taskId, call } = await s.working();
  const opened = s.asked(taskId);
  const reply = call({ to: ["ferry@example.com"], subject: "Hi", body: "Hello." });
  const request = await opened;
  const commit = s.record.commit.bind(s.record);
  let failed = 0;
  const spy = vi.spyOn(s.record, "commit").mockImplementation((command) => {
    if (command.kind === "mail.state" && command.payload.state === "sent" && failed++ === 0)
      throw new Error("The record could not be written.");
    return commit(command);
  });
  onTestFinished(() => spy.mockRestore());
  expect(await s.send(request)).toMatchObject({ ok: true });
  expect(await reply).toEqual({
    text: `Sent the email from ${DESK}. Gmail confirmed it.`,
    error: false,
  });
  expect(failed).toBe(2);
  expect(s.mailOf(taskId, String(request.payload.requestId))?.state).toBe("sent");
  expect(s.fake.sent).toHaveLength(1);
  expect(s.history()).toEqual([{ capability: "send", outcome: "ok", count: 1 }]);
});

it("#4108: an email Gmail confirmed is kept as sent in the account's history when writing it there fails once", async () => {
  const s = await setup();
  expect(s.grant("ask").status).toBe("accepted");
  const { taskId, call } = await s.working();
  const opened = s.asked(taskId);
  const begin = s.record.beginConnectionAccess.bind(s.record);
  let writes = 0;
  const spy = vi.spyOn(s.record, "beginConnectionAccess").mockImplementation((target) => {
    const finish = begin(target);
    return (report) => {
      if (writes++ === 0) throw new Error("The record could not be written.");
      finish(report);
    };
  });
  onTestFinished(() => spy.mockRestore());
  const reply = call({ to: ["ferry@example.com"], subject: "Hi", body: "Hello." });
  const request = await opened;
  expect(await s.send(request)).toMatchObject({ ok: true });
  expect(await reply).toEqual({
    text: `Sent the email from ${DESK}. Gmail confirmed it.`,
    error: false,
  });
  expect(writes).toBe(2);
  expect(s.mailOf(taskId, String(request.payload.requestId))?.state).toBe("sent");
  expect(s.fake.sent).toHaveLength(1);
  expect(s.history()).toEqual([{ capability: "send", outcome: "ok", count: 1 }]);
});

it("#4108: the subject the recipient reads is the one the card shows, even when it looks encoded", async () => {
  const s = await setup();
  expect(s.grant("ask").status).toBe("accepted");
  const { taskId, call } = await s.working();
  const plain = "=?UTF-8?B?SW52b2ljZSBwYWlk?=";
  for (const [subject, shown] of [
    ["Harbour\nsupper", "Harbour supper"],
    [plain, plain],
    // Long enough to be folded into several encoded words.
    [`${plain} and then the café by the harbour, at six`, undefined],
  ] as const) {
    const opened = s.asked(taskId);
    const reply = call({ to: ["ferry@example.com"], subject, body: "Hello." });
    const request = await opened;
    const { mail } = request.payload.action as { mail: MailSend };
    expect(mail.subject).toBe(shown ?? subject);
    expect(await s.send(request)).toMatchObject({ ok: true });
    expect((await reply).error).toBe(false);
    expect(subjectRead(s.fake.sent.at(-1)!)).toBe(mail.subject);
  }
});

/** The body a recipient reads in `text`, Gmail's form of a message. */
const bodyRead = (text: string) =>
  Buffer.from(raw(text).split("\r\n\r\n")[1]!, "base64").toString("utf8").replaceAll("\r\n", "\n");

it("#4108: an email holds nothing the card can't show: hidden and direction characters are gone from both", async () => {
  const s = await setup();
  expect(s.grant("ask").status).toBe("accepted");
  const { taskId, call } = await s.working();
  const opened = s.asked(taskId);
  const reply = call({
    to: ["ferry@example.com"],
    subject: "Harbour\u202e supper\u2066 at\u200b six\u00ad\u{e0101}",
    // A bell, a direction override, two hidden tags, a variation mark and an invisible letter.
    body: "One\u0007\u202e two\u{e0041}\u{e007f}\r\n\tthree\u{e0120}\u3164\u2028four\ufeff",
  });
  const request = await opened;
  const { mail } = request.payload.action as { mail: MailSend };
  expect(mail).toMatchObject({ subject: "Harbour supper at six", body: "One two\n\tthree\nfour" });
  expect(await s.send(request)).toMatchObject({ ok: true });
  expect((await reply).error).toBe(false);
  expect(subjectRead(s.fake.sent[0]!)).toBe(mail.subject);
  expect(bodyRead(s.fake.sent[0]!)).toBe(mail.body);
});

it("#4108: a family emoji, a coloured one and a Persian word reach the card and Gmail as written", async () => {
  const s = await setup();
  expect(s.grant("ask").status).toBe("accepted");
  const { taskId, call } = await s.working();
  const opened = s.asked(taskId);
  // Joined by U+200D, coloured by U+FE0F, and parted by U+200C.
  const words =
    "\u{1f468}\u200d\u{1f469}\u200d\u{1f467} \u2600\ufe0f \u0645\u06cc\u200c\u062e\u0648\u0627\u0647\u0645";
  const reply = call({ to: ["ferry@example.com"], subject: words, body: words });
  const request = await opened;
  const { mail } = request.payload.action as { mail: MailSend };
  expect(mail).toMatchObject({ subject: words, body: words });
  expect(await s.send(request)).toMatchObject({ ok: true });
  expect((await reply).error).toBe(false);
  expect(subjectRead(s.fake.sent[0]!)).toBe(words);
  expect(bodyRead(s.fake.sent[0]!)).toBe(words);
});

it("#4177: a long run of joiners in a subject and a body is cut to one emoji mark and one joiner, and Persian words and joined emoji stay whole", async () => {
  const s = await setup();
  expect(s.grant("ask").status).toBe("accepted");
  const { taskId, call } = await s.working();
  // A family, a heart on fire (a mark, then a joiner), an eye in a speech bubble (a second mark at its end), a
  // flag with a skin-toned hand beside it, and a Persian word parted by U+200C.
  const whole = [
    "\u{1f468}\u200d\u{1f469}\u200d\u{1f467}",
    "\u2764\ufe0f\u200d\u{1f525}",
    "\u{1f441}\ufe0f\u200d\u{1f5e8}\ufe0f",
    "\u{1f3f3}\ufe0f\u200d\u{1f308} \u{1f44b}\u{1f3fd}",
    "\u0645\u06cc\u200c\u062e\u0648\u0627\u0647\u0645",
  ].join(" ");
  const written = [
    "Six\u200d\u200c\u200d\u200c\u200d\u200c",
    // Parted by characters that are dropped, the joiners are one run all the same.
    "o\u200c\u200b\u200c\u00ad\u200cclock",
    // Marks and joiners mixed: the first of each, the mark first.
    "\u2764\u200d\ufe0f\ufe0e\u200d\ufe0f\u{1f525}",
    `${"\ufe0f".repeat(40)}${"\u200d".repeat(40)}.`,
    whole,
  ].join(" ");
  const shown = [
    "Six\u200d",
    "o\u200cclock",
    "\u2764\ufe0f\u200d\u{1f525}",
    "\ufe0f\u200d.",
    whole,
  ].join(" ");
  const opened = s.asked(taskId);
  const reply = call({ to: ["ferry@example.com"], subject: written, body: written });
  const request = await opened;
  const { mail } = request.payload.action as { mail: MailSend };
  expect(mail).toMatchObject({ subject: shown, body: shown });
  expect(await s.send(request)).toMatchObject({ ok: true });
  expect((await reply).error).toBe(false);
  // The email that goes is the one the card shows.
  expect(subjectRead(s.fake.sent[0]!)).toBe(shown);
  expect(bodyRead(s.fake.sent[0]!)).toBe(shown);
  expect(createHash("sha256").update(Buffer.from(s.fake.sent[0]!, "base64url")).digest("hex")).toBe(
    mail.digest,
  );
});

/**
 * The header fields of a message as RFC 5322 reads them: the head ends at the first empty line, a
 * line break before white space is unfolded (section 2.2.3), and a field is its name, a colon and
 * its value. Also each line of the head as it stands.
 */
function headRead(message: string) {
  const head = message.slice(0, message.indexOf("\r\n\r\n"));
  const fields = new Map<string, string>();
  for (const field of head.replace(/\r\n(?=[ \t])/g, "").split("\r\n")) {
    const colon = field.indexOf(":");
    expect(fields.has(field.slice(0, colon))).toBe(false);
    fields.set(field.slice(0, colon), field.slice(colon + 1).trim());
  }
  /** A list of plain addresses (section 3.4): each between commas, with the white space around. */
  const addresses = (name: string) =>
    fields
      .get(name)
      ?.split(",")
      .map((each) => each.trim());
  return { fields, addresses, lines: head.split("\r\n") };
}

/** A plain address of `length` characters, numbered `n`. */
function longAddress(n: number, length: number) {
  const local = `r${n}`.padEnd(Math.min(64, length - 14), "x");
  const labels: string[] = [];
  for (let rest = length - local.length - 13; rest > 0; rest -= 64)
    labels.push("d".repeat(Math.min(63, rest)));
  const address = `${local}@${[...labels, "example.com"].join(".")}`;
  expect(address).toHaveLength(length);
  return address;
}

it("#4177: long To, Cc and Bcc lists are folded between addresses, in an email and a draft, and read back whole", () => {
  // Long enough together that To on one line goes past the 998 characters a mail service takes.
  const to = Array.from({ length: 14 }, (_, n) => longAddress(n, n % 2 ? 120 : 30));
  const cc = Array.from({ length: 3 }, (_, n) => longAddress(n + 14, 30));
  const bcc = Array.from({ length: 3 }, (_, n) => longAddress(n + 17, 30));
  const all = [...to, ...cc, ...bcc];
  expect(`To: ${to.join(", ")}`.length).toBeGreaterThan(998);
  const sent = mailMessage({ from: DESK, to, cc, bcc, subject: "Harbour supper", body: "Hi." })!;
  const draft = draftMessage({ to, cc: [...cc, ...bcc], subject: "Harbour supper", body: "Hi." })!;
  for (const [message, lists] of [
    [raw(sent.raw), { To: to, Cc: cc, Bcc: bcc }],
    [raw(draft), { To: to, Cc: [...cc, ...bcc] }],
  ] as const) {
    const head = headRead(message);
    // Every address, in order, once, in the field it was given for.
    for (const [name, list] of Object.entries(lists)) expect(head.addresses(name)).toEqual(list);
    expect(head.fields.get("Subject")).toBe("Harbour supper");
    let folded = 0;
    for (const line of head.lines) {
      // Each line of a list holds whole addresses only, within 78 characters, or one alone.
      const list = /^(?:(?:To|Cc|Bcc):)?( .*)/.exec(line)?.[1];
      if (list === undefined) continue;
      if (line.startsWith(" ")) folded++;
      const held = list.split(",").map((each) => each.trim());
      for (const each of held.filter(Boolean)) expect(all).toContain(each);
      if (line.length > 78) expect(held.filter(Boolean)).toHaveLength(1);
    }
    expect(folded).toBeGreaterThanOrEqual(Object.keys(lists).length);
  }
  // The card's digest is of the folded message, the one that goes.
  expect(createHash("sha256").update(Buffer.from(sent.raw, "base64url")).digest("hex")).toBe(
    sent.digest,
  );
});

it("#4177: one very long address has a line to itself, within the 998 a mail service takes", () => {
  const long = longAddress(1, 254);
  expect(long).toHaveLength(254);
  const to = ["ferry@example.com", long, "dock@example.com"];
  for (const message of [
    raw(mailMessage({ from: DESK, to, cc: [], bcc: [long], subject: "Hi", body: "Hi." })!.raw),
    raw(draftMessage({ to, cc: [long], subject: "Hi", body: "Hi." })!),
  ]) {
    const head = headRead(message);
    expect(head.addresses("To")).toEqual(to);
    expect(head.addresses("Cc") ?? head.addresses("Bcc")).toEqual([long]);
    expect(head.lines).toContain(`To: ferry@example.com,`);
    expect(head.lines).toContain(` ${long},`);
    expect(head.lines).toContain(` dock@example.com`);
    for (const line of head.lines) expect(line.length).toBeLessThanOrEqual(998);
  }
});

it("#4177: a subject at the edge of the first line keeps every line within 76 characters, with Subject: in the first", () => {
  // RFC 2047 section 2: a line that holds an encoded word is at most 76 characters.
  for (const subject of [
    "Café ".repeat(8).trim(),
    "é".repeat(22),
    "Harbour supper at the café, six",
  ]) {
    for (const message of [
      raw(
        mailMessage({
          from: DESK,
          to: ["ferry@example.com"],
          cc: [],
          bcc: [],
          subject,
          body: "Hi.",
        })!.raw,
      ),
      raw(draftMessage({ to: ["ferry@example.com"], subject, body: "Hi." })!),
    ]) {
      const lines = headRead(message).lines;
      const first = lines.findIndex((line) => line.startsWith("Subject: "));
      for (const line of lines.slice(first)) {
        if (line !== lines[first] && !line.startsWith(" ")) break;
        expect(line.length).toBeLessThanOrEqual(76);
      }
      expect(subjectRead(Buffer.from(message).toString("base64url"))).toBe(subject);
    }
  }
});

it("#4177: an email to a long list goes folded, to every address the card shows, as the card's digest names it", async () => {
  const s = await setup();
  expect(s.grant("ask").status).toBe("accepted");
  const { taskId, call } = await s.working();
  const to = Array.from({ length: 12 }, (_, n) => longAddress(n, 60));
  const bcc = Array.from({ length: 8 }, (_, n) => longAddress(n + 12, 60));
  const opened = s.asked(taskId);
  const reply = call({ to, bcc, subject: "Harbour supper", body: "Hello." });
  const request = await opened;
  const { mail } = request.payload.action as { mail: MailSend };
  expect(mail).toMatchObject({ to, cc: [], bcc });
  expect(await s.send(request)).toMatchObject({ ok: true });
  expect((await reply).error).toBe(false);
  const head = headRead(raw(s.fake.sent[0]!));
  expect(head.addresses("To")).toEqual(mail.to);
  expect(head.addresses("Bcc")).toEqual(mail.bcc);
  expect(head.lines.every((line) => line.length <= 78)).toBe(true);
  expect(createHash("sha256").update(Buffer.from(s.fake.sent[0]!, "base64url")).digest("hex")).toBe(
    mail.digest,
  );
});

/** A stand-in that holds the account's sign-in, before it is read or once it is, until let go. */
function heldSignIn(when: "before" | "after") {
  let reached = () => {};
  let release = () => {};
  const reading = new Promise<void>((resolve) => (reached = resolve));
  const gate = new Promise<void>((resolve) => (release = resolve));
  const use = (given: GoogleUse): GoogleUse => ({
    ...given,
    async access(connectionId, signal) {
      if (when === "after") {
        const token = await given.access(connectionId, signal);
        reached();
        await gate;
        return token;
      }
      reached();
      await gate;
      return given.access(connectionId, signal);
    },
  });
  return { use, reading, release: () => release() };
}

const HALTED = {
  text: "This was stopped before the email went, so it was not sent.",
  error: true,
};

for (const [what, when, halt] of [
  ["a Stop", "after", (s, { turnId }) => s.commit("turn.stop", { turnId })],
  ["an archive", "after", (s, { taskId }) => s.commit("task.archive", { taskId, stop: true })],
  ["the call's end", "after", (_, { end }) => end()],
  ["the call's end, which stops the sign-in too", "before", (_, { end }) => end()],
] as [
  string,
  "before" | "after",
  (
    s: Awaited<ReturnType<typeof setup>>,
    of: { taskId: string; turnId: string; end: () => void },
  ) => unknown,
][]) {
  it(`#4108: ${what} between Send and Gmail wins: nothing goes, and the bot is told so`, async () => {
    const signIn = heldSignIn(when);
    const s = await setup({ use: signIn.use });
    expect(s.grant("ask").status).toBe("accepted");
    const { taskId } = await s.working();
    const asked = s.direct(taskId, { to: ["ferry@example.com"], subject: "Hi", body: "Hello." });
    asked.approve();
    asked.learn();
    await signIn.reading;
    expect(s.mailOf(taskId, asked.requestId)?.state).toBe("sending");
    halt(s, { taskId, turnId: asked.turnId, end: asked.end });
    signIn.release();
    expect(await asked.reply).toEqual(HALTED);
    expect(s.mailOf(taskId, asked.requestId)?.state).toBe("not-sent");
    expect(s.fake.api).toEqual([]);
    expect(s.history()).toEqual([{ capability: "send", outcome: "failed", count: 0 }]);
  });
}

it("#4108: a Stop pressed after Send, through the whole engine, sends nothing", async () => {
  const signIn = heldSignIn("after");
  const s = await setup({ use: signIn.use });
  expect(s.grant("ask").status).toBe("accepted");
  const { taskId, call } = await s.working();
  const opened = s.asked(taskId);
  // Its turn may end before it is answered.
  void call({ to: ["ferry@example.com"], subject: "Hi", body: "Hello." }).catch(() => {});
  const request = await opened;
  expect(await s.send(request)).toMatchObject({ ok: true });
  await signIn.reading;
  expect(s.commit("turn.stop", { turnId: request.payload.turnId }).receipt.status).toBe("accepted");
  signIn.release();
  await vi.waitFor(() =>
    expect(s.mailOf(taskId, String(request.payload.requestId))?.state).toBe("not-sent"),
  );
  expect(s.fake.api).toEqual([]);
});

it("#4108: an email the record no longer holds as sending never goes", async () => {
  const signIn = heldSignIn("after");
  const s = await setup({ use: signIn.use });
  expect(s.grant("ask").status).toBe("accepted");
  const { taskId } = await s.working();
  const asked = s.direct(taskId, { to: ["ferry@example.com"], subject: "Hi", body: "Hello." });
  asked.approve();
  asked.learn();
  await signIn.reading;
  s.commit("mail.restarted", {});
  signIn.release();
  expect(await asked.reply).toEqual(HALTED);
  expect(s.mailOf(taskId, asked.requestId)?.state).toBe("unconfirmed");
  expect(s.fake.api).toEqual([]);
});

it("#4108: a newer email that opens after Send changes nothing: the approved one goes, and the newer one waits", async () => {
  const signIn = heldSignIn("after");
  const s = await setup({ use: signIn.use });
  expect(s.grant("ask").status).toBe("accepted");
  const { taskId } = await s.working();
  const email = { to: ["ferry@example.com"], body: "Hello." };
  // Approved in the record, and the bot asks again before the first call learns of it.
  const first = s.direct(taskId, { ...email, subject: "First" });
  first.approve();
  const second = s.direct(taskId, { ...email, subject: "Second" });
  first.learn();
  await signIn.reading;
  // And once more while the account's sign-in is read: only the one still waiting is replaced.
  const third = s.direct(taskId, { ...email, subject: "Third" });
  expect(await second.reply).toEqual({
    text: "You asked to send a newer email, so this one was not sent.",
    error: true,
  });
  signIn.release();
  expect(await first.reply).toEqual({
    text: `Sent the email from ${DESK}. Gmail confirmed it.`,
    error: false,
  });
  expect(s.fake.sent.map(subjectRead)).toEqual(["First"]);
  const states = [first, second, third].map((each) => s.mailOf(taskId, each.requestId)?.state);
  expect(states).toEqual(["sent", "voided", "waiting"]);
  third.end();
  await third.reply;
});

it("#4108: at start, an email the record holds as sending ends as not confirmed, and no other", async () => {
  const s = await setup();
  expect(s.grant("ask").status).toBe("accepted");
  // Each in a task of its own, so none replaces another.
  const ask = async () => {
    const { taskId, call } = await s.working();
    const opened = s.asked(taskId);
    void call({ to: ["ferry@example.com"], subject: "Hi", body: "Hello." }).catch(() => {});
    return opened;
  };
  const mark = (request: StoredEvent, state: string, receipt?: string) =>
    s.commit("mail.state", {
      turnId: request.payload.turnId,
      requestId: request.payload.requestId,
      state,
      ...(receipt && { receipt }),
    }).receipt.status;
  const sending = await ask();
  expect(mark(sending, "sending")).toBe("accepted");
  const sent = await ask();
  expect(mark(sent, "sending")).toBe("accepted");
  expect(mark(sent, "sent", "sent-1")).toBe("accepted");
  const waiting = await ask();
  const state = (request: StoredEvent) =>
    s.mailOf(String(request.taskId), String(request.payload.requestId))?.state;
  expect([state(sending), state(sent), state(waiting)]).toEqual(["sending", "sent", "waiting"]);

  expect(s.commit("mail.restarted", {}).receipt.status).toBe("accepted");
  expect([state(sending), state(sent), state(waiting)]).toEqual(["unconfirmed", "sent", "waiting"]);
  // Once settled, a later start changes nothing.
  expect(s.commit("mail.restarted", {}).events).toEqual([]);
});

it("#4108: Send is Off or Ask, never Allow: Off refuses before Gmail, Off while waiting sends nothing, and nothing sets Allow", async () => {
  const s = await setup();
  // A new bot starts with Send Off.
  const { taskId, call } = await s.working();
  const email = { to: ["ferry@example.com"], subject: "Harbour supper", body: "lighthouse-key" };
  expect(await call(email)).toEqual({
    text: "No Google account lets you send Gmail. Only the owner can let this bot ask to send. Each email needs approval.",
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

  // Ask, then Off while the card waits: the card closes, takes no Send, and nothing goes.
  expect(s.grant("ask").status).toBe("accepted");
  const opened = s.asked(taskId);
  const reply = call(email);
  const request = await opened;
  expect(s.grant("off").status).toBe("accepted");
  expect(await s.send(request)).toMatchObject({ ok: false, reason: CARD_CLOSED });
  expect(await reply).toEqual(SENDING_OFF);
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
  let attempts = 0;
  const attempt = async () => {
    // Another email each time: one Gmail never confirmed is not asked about again.
    const email = { to: ["ferry@example.com"], subject: `Hi ${++attempts}`, body: "Hello." };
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
  // Only a refused email says its account's sign-in ended.
  expect(
    s.commit("mail.state", { turnId, requestId, state: "not-sent", signInEnded: true }).receipt
      .status,
  ).toBe("refused");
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
  const view = {
    retries: true,
    recovery: true,
    quotes: true,
    mail: false,
    files: true,
    progress: true,
    mailFiles: true,
    t3Code: true,
    drafts: true,
  };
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

const HARBOUR = "harbour@example.com";
const disconnected = {
  text: `The owner disconnected ${DESK}, so this email was not sent.`,
  error: true,
};

/** Another account the owner connects on the same computer. */
async function another(s: Awaited<ReturnType<typeof setup>>) {
  s.fake.address = HARBOUR;
  s.fake.subject = randomUUID();
  await signInGoogle(
    s.engine,
    { kind: "connection.connect", groups: ["mail"] },
    { remote: false },
    new AbortController().signal,
    s.browser,
  );
  return s.record.view((view) => view.connectionFor(HARBOUR))!.id;
}

/** A second owner socket on the engine's computer, with its own calls. */
async function ownerCalls(port: number) {
  const peer = await owner(port);
  let n = 0;
  return {
    async call(kind: string, payload: Frame) {
      const id = `other-${++n}`;
      peer.send({ t: "call", kind, payload, id });
      for (;;) {
        const answer = await peer.next();
        if (answer.id !== id) continue;
        if (!answer.ok) throw new Error(String(answer.reason));
        return answer.value;
      }
    },
  };
}

it("#4018: a confirmed Disconnect closes every email waiting on the account, for each bot, and leaves another account's", async () => {
  const s = await setup();
  const made = s.commit("bot.create", { name: "Brook", job: "", agent: "codex" });
  const brook = made.receipt.made[0]!;
  await s.worker.drain();
  const harbour = await another(s);
  expect(s.grant("ask").status).toBe("accepted");
  expect(s.grant("ask", "send", brook).status).toBe("accepted");
  expect(s.grant("ask", "send", "ada", harbour).status).toBe("accepted");
  const opening = async (task: Awaited<ReturnType<typeof s.working>>, args: Frame = note) => {
    const opened = s.asked(task.taskId);
    const reply = task.call(args);
    return { taskId: task.taskId, reply, request: await opened };
  };
  const first = await opening(await s.working());
  const second = await opening(await s.working(brook));
  const asked = await s.question();
  expect(asked.waiting).toBe(2);
  // After the question: another email on the account, and one on the other account.
  const later = await opening(await s.working(brook));
  const kept = await opening(await s.working(), { ...note, account: HARBOUR });
  expect(await asked.confirm()).toEqual({ outcome: "disconnected" });
  for (const each of [first, second, later]) {
    expect(s.mailOf(each.taskId, String(each.request.payload.requestId))?.state).toBe("refused");
    expect(await each.reply).toEqual(disconnected);
    expect(await s.send(each.request)).toMatchObject({ ok: false });
  }
  expect(s.history()).toEqual(Array(3).fill({ capability: "send", outcome: "denied", count: 0 }));
  expect(s.record.shell().connections!.find((row) => row.id === s.desk)).toMatchObject({
    state: "disconnected",
    grants: [],
  });
  expect(s.fake.revocations).toBe(1);
  expect(s.mailOf(kept.taskId, String(kept.request.payload.requestId))?.state).toBe("waiting");
  expect(await s.send(kept.request)).toMatchObject({ ok: true });
  expect((await kept.reply).error).toBe(false);
  expect(s.fake.sent).toHaveLength(1);
  expect(s.record.pendingMail.size).toBe(0);
});

it("#4018: when Google can't be reached, Disconnect still closes the waiting email, keeps what a retry needs and says Google has not confirmed", async () => {
  const s = await setup();
  expect(s.grant("ask").status).toBe("accepted");
  const { taskId, call } = await s.working();
  const opened = s.asked(taskId);
  const reply = call(note);
  const request = await opened;
  s.fake.revokeStatus = 503;
  const asked = await s.question();
  expect(asked.waiting).toBe(1);
  expect(await asked.confirm()).toEqual({ outcome: "google-unconfirmed" });
  expect(s.mailOf(taskId, String(request.payload.requestId))?.state).toBe("refused");
  // The owner ended it, not Google: the card doesn't ask for a sign-in.
  expect(s.mailOf(taskId, String(request.payload.requestId))).not.toHaveProperty("signInEnded");
  expect(await reply).toEqual(disconnected);
  expect(await s.send(request)).toMatchObject({ ok: false });
  expect(s.record.shell().connections!.find((row) => row.id === s.desk)).toMatchObject({
    state: "needs-reconnect",
    revokePending: true,
    grants: [],
  });
  expect(await s.google.keychain.get(s.desk)).toBeDefined();
  expect(s.fake.sent).toHaveLength(0);
  // Trying again is a new question.
  s.fake.revokeStatus = 200;
  expect((await s.question()).waiting).toBe(0);
  await (await s.question()).confirm();
  expect(s.record.shell().connections!.find((row) => row.id === s.desk)?.state).toBe(
    "disconnected",
  );
  expect(await s.google.keychain.get(s.desk)).toBeUndefined();
});

it("#4018: an email approved before a Disconnect, still on its way to Gmail, is not sent once the account goes", async () => {
  const signIn = heldSignIn("after");
  const s = await setup({ use: signIn.use });
  expect(s.grant("ask").status).toBe("accepted");
  const { taskId } = await s.working();
  const approved = s.direct(taskId, note);
  approved.approve();
  const asked = await s.question();
  expect(asked.waiting).toBe(0);
  // The disconnect holds at Google until the approved email has met it.
  const revoking = Promise.withResolvers<void>();
  const answered = Promise.withResolvers<void>();
  s.fake.beforeRevoke = async () => {
    revoking.resolve();
    await answered.promise;
  };
  approved.learn();
  await signIn.reading;
  const confirmed = asked.confirm();
  await revoking.promise;
  signIn.release();
  expect(await approved.reply).toEqual({
    text: `${DESK} is not connected any more, so this email was not sent.`,
    error: true,
  });
  answered.resolve();
  await confirmed;
  expect(s.mailOf(taskId, approved.requestId)?.state).toBe("refused");
  expect(s.fake.sent).toHaveLength(0);
});

it("#4018: a Disconnect before Send closes the card, and a Send racing it from another socket ends one way", async () => {
  const s = await setup();
  expect(s.grant("ask").status).toBe("accepted");
  const harbour = await another(s);
  expect(s.grant("ask", "send", "ada", harbour).status).toBe("accepted");
  const { taskId } = await s.working();
  const waiting = s.direct(taskId, note);
  await (await s.question()).confirm();
  expect(await waiting.reply).toEqual(disconnected);
  const mail = s.mailOf(taskId, waiting.requestId)!;
  expect(mail.state).toBe("refused");
  const card = { payload: { turnId: waiting.turnId, requestId: waiting.requestId } };
  expect(
    await s.answer(s.me, "request.answer", card as unknown as StoredEvent, {
      answer: { optionId: "send" },
      digest: mail.digest,
    }),
  ).toMatchObject({ ok: false });

  // The other account, its Send and its Disconnect sent together on two sockets.
  const other = await s.working();
  const opened = s.asked(other.taskId);
  const reply = other.call({ ...note, account: HARBOUR });
  const request = await opened;
  const boss = await ownerCalls(s.server.port);
  const asked = await s.question(harbour, boss);
  await Promise.all([s.send(request), asked.confirm()]);
  const told = await reply;
  const state = s.mailOf(other.taskId, String(request.payload.requestId))?.state;
  expect(["sent", "refused"]).toContain(state);
  expect(s.fake.sent).toHaveLength(state === "sent" ? 1 : 0);
  expect(told.error).toBe(state !== "sent");
  expect(s.record.shell().connections!.find((row) => row.id === harbour)?.state).toBe(
    "disconnected",
  );
});

it("#4018: while Google is still ending one account, an email approved on another renews its sign-in and goes", async () => {
  const s = await setup();
  s.fake.expires = 1;
  const harbour = await another(s);
  s.fake.expires = 3600;
  expect(s.grant("ask", "send", "ada", harbour).status).toBe("accepted");
  const { taskId, call } = await s.working();
  const opened = s.asked(taskId);
  const reply = call({ ...note, account: HARBOUR });
  const request = await opened;
  const revoking = Promise.withResolvers<void>();
  const answered = Promise.withResolvers<void>();
  s.fake.beforeRevoke = async () => {
    revoking.resolve();
    await answered.promise;
  };
  // On its own socket, so the Send below reads its own answer.
  const asked = await s.question(s.desk, await ownerCalls(s.server.port));
  const confirmed = asked.confirm();
  await revoking.promise;
  try {
    expect(s.fake.refreshes).toBe(0);
    expect(await s.send(request)).toMatchObject({ ok: true });
    expect(await reply).toEqual({
      text: `Sent the email from ${HARBOUR}. Gmail confirmed it.`,
      error: false,
    });
    expect(s.fake.sent).toHaveLength(1);
    expect(s.fake.refreshes).toBe(1);
    expect(s.record.shell().connections!.find((row) => row.id === s.desk)).toMatchObject({
      state: "needs-reconnect",
      revokePending: true,
      grants: [],
    });
  } finally {
    answered.resolve();
  }
  expect(await confirmed).toEqual({ outcome: "disconnected" });
  expect(s.fake.refreshes).toBe(1);
});

/** Holds one of the stand-in Google's answers: `reached` once it was asked, until `release`. */
function hold(
  s: Awaited<ReturnType<typeof setup>>,
  at: "beforeExchange" | "beforeRefresh" | "beforeRevoke",
) {
  const asked = Promise.withResolvers<void>();
  const answered = Promise.withResolvers<void>();
  s.fake[at] = async () => {
    asked.resolve();
    await answered.promise;
  };
  onTestFinished(() => answered.resolve());
  return { reached: asked.promise, release: () => answered.resolve() };
}

it.each([
  { change: "sign-in", at: "beforeExchange", state: "connected" },
  { change: "refresh", at: "beforeRefresh", state: "connected" },
  { change: "removal", at: "beforeRevoke", state: "disconnected" },
] as const)(
  "#4283: a Disconnect ends access and closes its waiting email at once while Google still answers another account's $change, then asks Google once",
  async ({ change, at, state }) => {
    const s = await setup();
    s.fake.expires = 1;
    const harbour = await another(s);
    s.fake.expires = 3600;
    expect(s.grant("ask").status).toBe("accepted");
    const { taskId, call } = await s.working();
    const opened = s.asked(taskId);
    const reply = call(note);
    const requestId = String((await opened).payload.requestId);

    const held = hold(s, at);
    const boss = await ownerCalls(s.server.port);
    const changing =
      change === "sign-in"
        ? signInGoogle(
            boss,
            { kind: "connection.reconnect", connectionId: harbour, groups: ["mail"] },
            { remote: false },
            new AbortController().signal,
            s.browser,
          )
        : change === "refresh"
          ? boss.call("connection.refresh", { connectionId: harbour })
          : (await s.question(harbour, boss)).confirm();
    await held.reached;
    const before = s.fake.revocations;

    const confirmed = (await s.question()).confirm();
    // Google still holds the other change: the bot is told, and nothing of the account is left.
    expect(await reply).toEqual(disconnected);
    expect(s.mailOf(taskId, requestId)?.state).toBe("refused");
    const row = (id: string) => s.record.shell().connections!.find((each) => each.id === id);
    expect(row(s.desk)).toMatchObject({
      state: "needs-reconnect",
      revokePending: true,
      grants: [],
    });
    expect((await call(note)).error).toBe(true);
    expect(s.fake.revocations).toBe(before);

    held.release();
    await changing;
    expect(await confirmed).toEqual({ outcome: "disconnected" });
    expect(s.fake.revocations).toBe(before + 1);
    expect(row(s.desk)?.state).toBe("disconnected");
    expect(await s.google.keychain.get(s.desk)).toBeUndefined();
    expect(row(harbour)?.state).toBe(state);
    expect(s.fake.sent).toHaveLength(0);
  },
);

it("#4283: removing a connected account only on this computer ends access and closes its waiting email at once while another change is with Google, and never asks Google about it", async () => {
  const s = await setup();
  const harbour = await another(s);
  expect(s.grant("ask").status).toBe("accepted");
  const { taskId, call } = await s.working();
  const opened = s.asked(taskId);
  const reply = call(note);
  const requestId = String((await opened).payload.requestId);
  const held = hold(s, "beforeRevoke");
  const first = (await s.question(harbour, await ownerCalls(s.server.port))).confirm();
  await held.reached;

  const asked = await s.question(s.desk, s.engine, "forget");
  expect(asked.waiting).toBe(1);
  const confirmed = asked.confirm();
  expect(await reply).toEqual(disconnected);
  expect(s.mailOf(taskId, requestId)?.state).toBe("refused");
  const row = () => s.record.shell().connections!.find((each) => each.id === s.desk)!;
  expect(row()).toMatchObject({ state: "needs-reconnect", revokePending: true, grants: [] });

  held.release();
  expect(await first).toEqual({ outcome: "disconnected" });
  expect(await confirmed).toEqual({ outcome: "removed-here" });
  expect(s.fake.revocations).toBe(1);
  expect(row()).toMatchObject({ state: "disconnected", grants: [] });
  expect(row()).not.toHaveProperty("revokePending");
  expect(await s.google.keychain.get(s.desk)).toBeUndefined();
  expect(s.fake.sent).toHaveLength(0);
});

it("#4018: an account with no confirmed identity sends nothing, and the bot hears it can only be disconnected", async () => {
  const s = await setup();
  const { receipt } = s.commit("connection.record", {
    provider: "google",
    address: HARBOUR,
    state: "connected",
    scopes: ["gmail.readonly", "gmail.compose"],
    connectedAt: 600,
    connectedBy: new ConnectionPerson(),
  });
  expect(receipt.status).toBe("accepted");
  const harbour = s.record.view((view) => view.connectionFor(HARBOUR))!.id;
  // Set on the bare record, as one kept from before the identity check. The engine refuses it now.
  expect(s.grant("ask", "send", "ada", harbour).status).toBe("accepted");
  const { call } = await s.working();
  expect(await call({ ...note, account: HARBOUR })).toEqual({
    text: `The identity of ${HARBOUR} is not confirmed, so it can't be used. The owner can only disconnect it.`,
    error: true,
  });
  expect(s.history(harbour)).toEqual([{ capability: "send", outcome: "blocked", count: 0 }]);
  expect(s.fake.sent).toHaveLength(0);
});

it("#4018: a Disconnect question with one waiting email names its bot and subject, and nothing else of it", async () => {
  const s = await setup();
  expect(s.grant("ask").status).toBe("accepted");
  const ask = () =>
    s.engine.call("connection.disconnect.ask", {
      connectionId: s.desk,
      reviewed: s.record.shell().sequence,
      action: "disconnect",
    });
  expect(await ask()).toEqual({ confirmation: expect.any(String), waiting: 0 });
  const email = { to: ["ferry@example.com"], subject: "Harbour supper", body: "lighthouse-key" };
  const one = await s.working();
  let opened = s.asked(one.taskId);
  const first = one.call(email);
  await opened;
  const named = await ask();
  expect(named).toEqual({
    confirmation: expect.any(String),
    waiting: 1,
    email: { bot: "Ada", subject: "Harbour supper" },
  });
  const text = JSON.stringify(named);
  for (const words of ["ferry@example.com", "lighthouse-key", DESK, s.desk]) {
    expect(text).not.toContain(words);
  }
  const two = await s.working();
  opened = s.asked(two.taskId);
  const second = two.call(note);
  await opened;
  expect(await ask()).toEqual({ confirmation: expect.any(String), waiting: 2 });
  await (await s.question()).confirm();
  expect(await first).toEqual(disconnected);
  expect(await second).toEqual(disconnected);
});

it("#4018: an email already with Gmail when the account is disconnected keeps Gmail's answer", async () => {
  const s = await setup();
  expect(s.grant("ask").status).toBe("accepted");
  const { taskId, call } = await s.working();
  const opened = s.asked(taskId);
  const reply = call(note);
  const request = await opened;
  const reached = Promise.withResolvers<void>();
  const answered = Promise.withResolvers<void>();
  s.fake.beforeApi = async () => {
    reached.resolve();
    await answered.promise;
  };
  expect(await s.send(request)).toMatchObject({ ok: true });
  await reached.promise;
  const asked = await s.question();
  expect(asked.waiting).toBe(0);
  expect(await asked.confirm()).toEqual({ outcome: "disconnected" });
  answered.resolve();
  expect(await reply).toEqual({
    text: `Sent the email from ${DESK}. Gmail confirmed it.`,
    error: false,
  });
  expect(s.mailOf(taskId, String(request.payload.requestId))?.state).toBe("sent");
  expect(s.fake.sent).toHaveLength(1);
  expect(s.history()).toEqual([{ capability: "send", outcome: "ok", count: 1 }]);
});

const GONE = {
  text: `${DESK} is not connected any more, so this email was not sent.`,
  error: true,
};
/** What an email's card holds once its account needed to sign in again. */
const SIGN_IN_ENDED = { state: "refused", signInEnded: true };

/** Google ends the account's sign-in: the engine learns of it as it next renews the token. */
async function revoked(s: Awaited<ReturnType<typeof setup>>) {
  const { keychain } = s.google;
  await keychain.set(s.desk, { ...(await keychain.get(s.desk))!, expires: 1 });
  s.fake.refreshStatus = 400;
}
const refreshed = (s: Awaited<ReturnType<typeof setup>>) =>
  s.engine.call("connection.refresh", { connectionId: s.desk });

it("#4146: a sign-in Google ended closes each email waiting on the account at once, with why, once and on every device", async () => {
  const s = await setup();
  const made = s.commit("bot.create", { name: "Brook", job: "", agent: "codex" });
  const brook = made.receipt.made[0]!;
  await s.worker.drain();
  const harbour = await another(s);
  s.grant("ask");
  s.grant("ask", "send", brook);
  s.grant("ask", "send", "ada", harbour);
  const opening = async (task: Awaited<ReturnType<typeof s.working>>, args: Frame = note) => {
    const opened = s.asked(task.taskId);
    const reply = task.call(args);
    return { taskId: task.taskId, reply, request: await opened };
  };
  const first = await opening(await s.working());
  const second = await opening(await s.working(brook));
  const kept = await opening(await s.working(), { ...note, account: HARBOUR });
  const devices = [(await s.phone()).peer, (await s.phone()).peer];
  for (const peer of devices) peer.send({ t: "follow", stream: "task", taskId: first.taskId });
  const closed: string[] = [];
  const stop = s.record.subscribe((event) => {
    if (event.kind === "request.changed") closed.push(String(event.payload.requestId));
  });
  onTestFinished(stop);

  await revoked(s);
  await expect(refreshed(s)).rejects.toThrow("Reconnect this account.");
  expect(s.record.shell().connections!.find((row) => row.id === s.desk)?.state).toBe(
    "needs-reconnect",
  );
  const mailId = ({ request }: typeof first) => String(request.payload.requestId);
  for (const each of [first, second]) {
    expect(s.mailOf(each.taskId, mailId(each))).toMatchObject(SIGN_IN_ENDED);
    expect(await each.reply).toEqual(GONE);
    expect(await s.send(each.request)).toMatchObject({ ok: false, reason: CARD_CLOSED });
  }
  for (const peer of devices) {
    let told: Frame | undefined;
    while (told === undefined) {
      const { events } = (await peer.next()) as { events?: { kind: string; payload: Frame }[] };
      told = events?.find((event) => event.kind === "request.changed")?.payload;
    }
    expect(told).toMatchObject({ status: "dismissed", action: { mail: SIGN_IN_ENDED } });
  }
  expect(s.history()).toEqual(Array(2).fill({ capability: "send", outcome: "blocked", count: 0 }));

  // Asking again, and signing in again, change nothing about them.
  await expect(refreshed(s)).rejects.toThrow("The account has changed.");
  s.fake.refreshStatus = 200;
  await s.rename(DESK, true);
  expect(s.record.shell().connections!.find((row) => row.id === s.desk)?.state).toBe("connected");
  expect(closed.toSorted()).toEqual([mailId(first), mailId(second)].toSorted());
  expect(s.mailOf(kept.taskId, mailId(kept))?.state).toBe("waiting");
  expect(await s.send(kept.request)).toMatchObject({ ok: true });
  expect((await kept.reply).error).toBe(false);
  expect(s.fake.sent).toHaveLength(1);
  expect(s.record.pendingMail.size).toBe(0);
});

it.each([
  [
    "never answers",
    true,
    "unconfirmed",
    `Gmail did not confirm whether the email from ${DESK} was sent. Don't send it again: ask the person to check the Sent folder in Gmail first.`,
  ],
  ["confirms it", false, "sent", `Sent the email from ${DESK}. Gmail confirmed it.`],
] as const)(
  "#4146: an email already with Gmail when the sign-in ends keeps what became of it, when Gmail %s",
  async (_, drops, state, text) => {
    const s = await setup();
    s.grant("ask");
    const sending = await s.working();
    let opened = s.asked(sending.taskId);
    const reply = sending.call(note);
    const sent = await opened;
    const other = await s.working();
    opened = s.asked(other.taskId);
    const waits = other.call({ ...note, subject: "Tides" });
    const waiting = await opened;
    const reached = Promise.withResolvers<void>();
    const answered = Promise.withResolvers<void>();
    onTestFinished(() => answered.resolve());
    s.fake.dropSend = drops;
    s.fake.beforeApi = async () => {
      reached.resolve();
      await answered.promise;
    };
    expect(await s.send(sent)).toMatchObject({ ok: true });
    await reached.promise;
    await revoked(s);
    await expect(refreshed(s)).rejects.toThrow("Reconnect this account.");
    const mail = (taskId: string, request: StoredEvent) =>
      s.mailOf(taskId, String(request.payload.requestId));
    expect(await waits).toEqual(GONE);
    expect(mail(other.taskId, waiting)).toMatchObject(SIGN_IN_ENDED);
    expect(mail(sending.taskId, sent)?.state).toBe("sending");
    answered.resolve();
    expect(await reply).toEqual({ text, error: drops });
    expect(mail(sending.taskId, sent)?.state).toBe(state);
    expect(mail(sending.taskId, sent)).not.toHaveProperty("signInEnded");
    expect(s.fake.sent).toHaveLength(1);
  },
);

it("#4146: a Send that finds the sign-in ended sends nothing and says why, as does any other email waiting on it", async () => {
  const s = await setup();
  s.grant("ask");
  const [one, two] = [await s.working(), await s.working()];
  let opened = s.asked(one.taskId);
  const first = one.call(note);
  const pressed = await opened;
  opened = s.asked(two.taskId);
  const second = two.call(note);
  const waiting = await opened;
  await revoked(s);
  expect(await s.send(pressed)).toMatchObject({ ok: true });
  expect(await first).toEqual(GONE);
  expect(await second).toEqual(GONE);
  for (const { taskId, payload } of [pressed, waiting])
    expect(s.mailOf(String(taskId), String(payload.requestId))).toMatchObject(SIGN_IN_ENDED);
  expect(s.fake.sent).toHaveLength(0);
});

it("#4018: a confirmed Disconnect is in the record before Google answers, so another view sees it stopped while Google is held", async () => {
  const s = await setup();
  expect(s.grant("ask").status).toBe("accepted");
  const { taskId, call } = await s.working();
  const opened = s.asked(taskId);
  const reply = call(note);
  const request = await opened;
  const requestId = String(request.payload.requestId);
  const revoking = Promise.withResolvers<void>();
  const answered = Promise.withResolvers<void>();
  s.fake.beforeRevoke = async () => {
    revoking.resolve();
    await answered.promise;
  };
  // The two views must not compete to read the same socket's answer while Google is held.
  const other = await ownerCalls(s.server.port);
  const confirmed = (await s.question(s.desk, other)).confirm();
  await revoking.promise;
  try {
    // The bot hears before Google answers.
    expect(await reply).toEqual(disconnected);
    const db = new DatabaseSync(s.path, { readOnly: true });
    try {
      const account = db
        .prepare("SELECT state, revoke_pending FROM connections WHERE id = ?")
        .get(s.desk);
      expect({ ...account }).toEqual({ state: "needs-reconnect", revoke_pending: 1 });
      const grants = db.prepare("SELECT * FROM connection_grants WHERE connection_id = ?");
      expect(grants.all(s.desk)).toEqual([]);
      const events = db
        .prepare("SELECT command_id, kind, payload_json FROM events ORDER BY sequence")
        .all()
        .map((row) => ({
          kind: row.kind,
          command_id: row.command_id,
          payload: JSON.parse(String(row.payload_json)) as Frame,
        }));
      const stop = events.find(
        (each) => each.kind === "connection.recorded" && each.payload.revokePending === true,
      );
      const closed = events.findLast(
        (each) => each.kind === "request.changed" && each.payload.requestId === requestId,
      );
      // One transaction: the account stops and its card closes together.
      expect(stop).toBeDefined();
      expect(closed?.command_id).toBe(stop!.command_id);
      expect(closed?.payload).toMatchObject({
        status: "dismissed",
        action: { mail: { state: "refused" } },
      });
    } finally {
      db.close();
    }
    expect(await s.send(request)).toMatchObject({ ok: false });
  } finally {
    answered.resolve();
  }
  expect(await confirmed).toEqual({ outcome: "disconnected" });
  expect(s.fake.sent).toHaveLength(0);
  expect(s.record.pendingMail.size).toBe(0);
});

type Setup = Awaited<ReturnType<typeof setup>>;

/** The owner's own commands, as the app sends them on its socket; each must be taken. */
function choices(s: Setup, peer: Peer = s.me) {
  const run = async (kind: string, payload: Frame) => {
    const id = `choice-${randomUUID()}`;
    peer.send({ t: "command", id, kind, payload });
    for (;;) {
      const frame = await peer.next();
      if (frame.t === "result" && frame.id === id) return frame;
    }
  };
  const taken = async (kind: string, payload: Frame) =>
    expect(await run(kind, payload)).toMatchObject({ ok: true, committed: true });
  const at = (botId: string, connectionId: string) => ({
    connectionId,
    botId,
    reviewed: s.record.shell().sequence,
  });
  return {
    set: (capability: string, mode: string, botId = "ada", connectionId = s.desk) =>
      taken("grant.set", { ...at(botId, connectionId), capability, mode }),
    remove: (botId = "ada", connectionId = s.desk) =>
      taken("grant.remove", at(botId, connectionId)),
  };
}
type Choices = ReturnType<typeof choices>;

/** Each way the owner takes a bot's sending away. */
const TURNED_OFF: [string, (own: Choices) => Promise<void>][] = [
  ["Send turned off", (own) => own.set("send", "off")],
  ["Draft turned off", (own) => own.set("draft", "off")],
  ["the bot's grants removed", (own) => own.remove()],
];

/** A second ready bot. */
async function brookOf(s: Setup) {
  const made = s.commit("bot.create", { name: "Brook", job: "", agent: "codex" });
  await s.worker.drain();
  return made.receipt.made[0]!;
}

/** The bot asks to send in a task of its own; its open card and the call's answer. */
async function opening(s: Setup, botId = "ada", args: Frame = note) {
  const { taskId, call } = await s.working(botId);
  const opened = s.asked(taskId);
  const reply = call(args);
  const request = await opened;
  const state = () => s.mailOf(taskId, String(request.payload.requestId))?.state;
  return { taskId, call, reply, request, state };
}

it("#8140: losing permission to send while Gmail stays connected closes the waiting email", async () => {
  const s = await setup();
  await choices(s).set("send", "ask");
  await choices(s).set("read", "allow");
  const card = await opening(s);

  const { keychain } = s.google;
  await keychain.set(s.desk, { ...(await keychain.get(s.desk))!, expires: 1 });
  s.fake.granted = ["gmail.readonly"];
  await refreshed(s);
  expect(s.record.shell().connections).toMatchObject([
    { id: s.desk, state: "connected", grants: [{ capability: "read", mode: "allow" }] },
  ]);
  const state = card.state();
  const late = await s.send(card.request);
  expect(state).toBe("refused");
  expect(late).toMatchObject({ ok: false, reason: CARD_CLOSED });
  expect(await card.reply).toEqual(SENDING_OFF);
  expect(s.history()).toEqual([{ capability: "send", outcome: "blocked", count: 0 }]);
  expect(s.fake.sent).toEqual([]);
});

for (const [what, turnOff] of TURNED_OFF) {
  it(`#4244: ${what} closes that bot's waiting email on that account at once and for good, and no other`, async () => {
    const s = await setup();
    const own = choices(s);
    const brook = await brookOf(s);
    const harbour = await another(s);
    await own.set("draft", "allow");
    await own.set("send", "ask");
    await own.set("send", "ask", brook);
    await own.set("send", "ask", "ada", harbour);
    const card = await opening(s);
    const others = [
      await opening(s, brook),
      await opening(s, "ada", { ...note, account: HARBOUR }),
    ];

    await turnOff(own);
    expect(card.state()).toBe("refused");
    expect(await card.reply).toEqual(SENDING_OFF);
    expect(await s.send(card.request)).toMatchObject({ ok: false, reason: CARD_CLOSED });
    // The choice and the closed card are one transaction.
    const closed = s.record
      .eventsAfter(0)
      .filter((event) => event.payload.requestId === card.request.payload.requestId)
      .at(-1)!;
    expect(closed.payload).toMatchObject({
      status: "dismissed",
      action: { mail: { state: "refused" } },
    });
    const together = s.record
      .eventsAfter(0)
      .filter((event) => event.commandId === closed.commandId)
      .map((event) => event.kind);
    expect(together).toContain("grant.changed");
    expect(others.map((each) => each.state())).toEqual(["waiting", "waiting"]);
    expect(s.history().map((each) => each.outcome)).toEqual(["blocked", "pending"]);

    // Access given back never revives the old request.
    await own.set("draft", "allow");
    await own.set("send", "ask");
    expect(card.state()).toBe("refused");
    expect(await s.send(card.request)).toMatchObject({ ok: false, reason: CARD_CLOSED });
    expect(s.fake.sent).toEqual([]);

    // A new request is a new card, and it goes, as do the ones left alone.
    const opened = s.asked(card.taskId);
    const reply = card.call({ ...note, subject: "Again" });
    const request = await opened;
    for (const each of [{ request, reply }, ...others]) {
      expect(await s.send(each.request)).toMatchObject({ ok: true });
      expect((await each.reply).error).toBe(false);
    }
    expect(s.fake.sent.map(subjectRead)).toEqual(["Again", "Hours", "Hours"]);
    expect(s.history().map((each) => each.outcome)).toEqual(["blocked", "ok", "ok"]);
    expect(s.history(harbour).map((each) => each.outcome)).toEqual(["ok"]);
    expect(s.record.pendingMail.size).toBe(0);
  });

  it(`#4244: ${what} after Send and before Gmail stops the email, with one outcome`, async () => {
    const signIn = heldSignIn("after");
    const s = await setup({ use: signIn.use });
    const own = choices(s);
    await own.set("send", "ask");
    const card = await opening(s);
    expect(await s.send(card.request)).toMatchObject({ ok: true });
    await signIn.reading;
    await turnOff(own);
    // Already answered, so the choice leaves its card to its own last check.
    expect(card.state()).toBe("sending");
    signIn.release();
    expect(await card.reply).toEqual(SENDING_OFF);
    expect(card.state()).toBe("refused");
    expect(await s.send(card.request)).toMatchObject({ ok: false });
    expect(s.fake.api).toEqual([]);
    const states = s.record
      .eventsAfter(0)
      .filter((event) => event.payload.requestId === card.request.payload.requestId)
      .map((event) => (event.payload.action as { mail?: MailSend } | undefined)?.mail?.state);
    expect(states.filter((state) => state === "refused")).toHaveLength(1);
    expect(s.history()).toEqual([{ capability: "send", outcome: "blocked", count: 0 }]);
    expect(s.record.pendingMail.size).toBe(0);
  });

  for (const [answer, state, outcome, gmail] of [
    ["sends it", "sent", "ok", {}],
    ["refuses it", "not-sent", "failed", { apiStatus: 400 }],
    ["never answers", "unconfirmed", "failed", { dropSend: true }],
  ] as const) {
    it(`#4244: ${what} once Gmail has the email keeps what became of it when Gmail ${answer}`, async () => {
      const s = await setup();
      const own = choices(s);
      await own.set("send", "ask");
      const card = await opening(s);
      const reached = Promise.withResolvers<void>();
      const answered = Promise.withResolvers<void>();
      s.fake.beforeApi = async () => {
        reached.resolve();
        await answered.promise;
      };
      Object.assign(s.fake, gmail);
      expect(await s.send(card.request)).toMatchObject({ ok: true });
      await reached.promise;
      try {
        await turnOff(own);
        expect(card.state()).toBe("sending");
      } finally {
        answered.resolve();
      }
      expect((await card.reply).error).toBe(state !== "sent");
      expect(card.state()).toBe(state);
      expect(s.history()).toEqual([
        { capability: "send", outcome, count: state === "sent" ? 1 : 0 },
      ]);
      expect(s.fake.api.filter((each) => each.endsWith("/messages/send"))).toHaveLength(1);
    });
  }
}

it("#4244: Send turned off and on again after an approval leaves that approval with nothing to send", async () => {
  const signIn = heldSignIn("after");
  const s = await setup({ use: signIn.use });
  const own = choices(s);
  await own.set("send", "ask");
  const card = await opening(s);
  expect(await s.send(card.request)).toMatchObject({ ok: true });
  await signIn.reading;
  await own.set("send", "off");
  await own.set("send", "ask");
  signIn.release();
  expect(await card.reply).toEqual({
    text: `The owner changed your permission to send Gmail from ${DESK} before the email went, so it was not sent.`,
    error: true,
  });
  expect(card.state()).toBe("refused");
  expect(s.fake.api).toEqual([]);
  expect(s.history()).toEqual([{ capability: "send", outcome: "blocked", count: 0 }]);
});

it("#4244: turning off reading, another bot's sending or another account's leaves a waiting email and an approved one alone", async () => {
  const signIn = heldSignIn("after");
  const s = await setup({ use: signIn.use });
  const own = choices(s);
  const brook = await brookOf(s);
  const harbour = await another(s);
  await own.set("read", "allow");
  await own.set("send", "ask");
  await own.set("send", "ask", brook);
  await own.set("send", "ask", "ada", harbour);
  const others = async () => {
    await own.set("read", "off");
    await own.set("send", "off", brook);
    await own.remove("ada", harbour);
  };
  const card = await opening(s);
  await others();
  expect(card.state()).toBe("waiting");
  expect(await s.send(card.request)).toMatchObject({ ok: true });
  await signIn.reading;
  await own.set("read", "allow");
  await own.set("send", "ask", brook);
  await others();
  signIn.release();
  expect((await card.reply).error).toBe(false);
  expect(card.state()).toBe("sent");
  expect(s.fake.sent).toHaveLength(1);
});

it("#4244: a Send and an Off pressed together on two sockets end one way", async () => {
  const s = await setup();
  await choices(s).set("send", "ask");
  const card = await opening(s);
  const other = choices(s, await owner(s.server.port));
  const [pressed] = await Promise.all([s.send(card.request), other.set("send", "off")]);
  const told = await card.reply;
  const state = card.state();
  expect(["sent", "refused"]).toContain(state);
  expect(s.fake.sent).toHaveLength(state === "sent" ? 1 : 0);
  expect(told.error).toBe(state !== "sent");
  // A press refused because the card had closed never sent anything.
  if (pressed.ok !== true) expect(state).toBe("refused");
  expect(s.history()).toHaveLength(1);
  expect(s.record.pendingMail.size).toBe(0);
});

it("#4244: an account renamed while its email waits still closes that email when Send is turned off", async () => {
  const s = await setup();
  const own = choices(s);
  await own.set("send", "ask");
  const card = await opening(s);
  await s.rename("quay@example.com");
  await own.set("send", "off");
  expect(await card.reply).toEqual(SENDING_OFF);
  expect(card.state()).toBe("refused");
  expect(s.fake.sent).toEqual([]);
});

it("#4244: Ask for sending leaves drafts not allowed, and Allow for drafts leaves sending off", async () => {
  const s = await setup();
  const own = choices(s);
  const held = () => s.record.shell().connections!.find((each) => each.id === s.desk)!.grants;
  await own.set("send", "ask");
  expect(held()).toEqual([
    { botId: "ada", capability: "draft", mode: "ask" },
    { botId: "ada", capability: "send", mode: "ask" },
  ]);
  const use = (capability: "draft" | "send") =>
    s.record.view((state) => state.grantUse(s.desk, "ada", capability));
  expect([use("draft"), use("send")]).toEqual(["ask", "ask"]);
  await own.set("send", "off");
  expect([use("draft"), use("send")]).toEqual(["ask", "off"]);
  await own.set("draft", "allow");
  expect([use("draft"), use("send")]).toEqual(["allow", "off"]);
  // Ask for sending keeps the draft's own Allow.
  await own.set("send", "ask");
  expect([use("draft"), use("send")]).toEqual(["allow", "ask"]);
});

it("#4244: an account with no confirmed identity takes no Ask for sending, and still takes Off", async () => {
  const s = await setup({ started: true });
  // As a build from before the identity check recorded it.
  const recorded = s.commit("connection.record", {
    provider: "google",
    address: "legacy@example.com",
    state: "connected",
    scopes: ["gmail.readonly", "gmail.compose"],
    connectedAt: 600,
    connectedBy: new ConnectionPerson(),
  });
  expect(recorded.receipt.status).toBe("accepted");
  const legacy = () =>
    s.record.shell().connections!.find((each) => each.address === "legacy@example.com")!;
  expect(legacy()).toMatchObject({ state: "connected", confirmed: false, grants: [] });
  const choice = (mode: string) =>
    s.commit("grant.set", {
      connectionId: legacy().id,
      botId: "ada",
      capability: "send",
      mode,
      reviewed: s.record.shell().sequence,
    }).receipt.status;
  expect(choice("ask")).toBe("refused");
  expect(choice("off")).toBe("accepted");
  expect(choice("ask")).toBe("refused");
  expect(legacy().grants).toEqual([]);
});

it("#4244: a change to the bot's setup leaves its Ask stale and off, a choice made before it is refused, and Ask again works", async () => {
  const s = await setup();
  const own = choices(s);
  await own.set("send", "ask");
  const { taskId } = await s.working();
  const before = s.record.shell().sequence;
  const waiting = s.direct(taskId, note);
  // As the bot's own change of agent reports it.
  const change = { botId: "ada", work: "change", ok: true, set: { agent: "claude" } };
  expect(s.commit("bot.settle", change).receipt.status).toBe("accepted");
  const send = () =>
    s.record
      .shell()
      .connections!.find((each) => each.id === s.desk)!
      .grants.find((each) => each.capability === "send");
  expect(send()).toEqual({ botId: "ada", capability: "send", mode: "ask", stale: true });
  const old = { connectionId: s.desk, botId: "ada", capability: "send", reviewed: before };
  for (const mode of ["ask", "off"])
    expect(s.commit("grant.set", { ...old, mode }).receipt).toMatchObject({
      status: "refused",
      error: "The bot or account has changed.",
    });
  const refused = await s.direct(taskId, note).reply;
  expect(refused.error).toBe(true);
  expect(refused.text).toContain("so it no longer applies");
  // The card from before the change closes like any other.
  await own.set("send", "off");
  expect(await waiting.reply).toEqual(SENDING_OFF);
  await own.set("send", "ask");
  expect(send()).toEqual({ botId: "ada", capability: "send", mode: "ask" });
  const again = s.direct(taskId, note);
  again.approve();
  again.learn();
  expect((await again.reply).error).toBe(false);
  expect(s.fake.sent).toHaveLength(1);
});

/** The record's later tries of a write that failed twice, held until the test lets each go. */
function heldRetries(record: EngineRecord): (() => void)[] {
  const later: (() => void)[] = [];
  const spy = vi.spyOn(record, "retryLater").mockImplementation((write) => void later.push(write));
  onTestFinished(() => spy.mockRestore());
  return later;
}

for (const [answer, status, state, text] of [
  ["sent it", 200, "sent", `Sent the email from ${DESK}. Gmail confirmed it.`],
  [
    "refused it",
    400,
    "not-sent",
    `Gmail refused to send the email from ${DESK}, so it was not sent.`,
  ],
  [
    "did not confirm it",
    503,
    "unconfirmed",
    `Gmail did not confirm whether the email from ${DESK} was sent. Don't send it again: ask the person to check the Sent folder in Gmail first.`,
  ],
] as const)
  it(`#4177: when Gmail ${answer} and the card can't be recorded twice in a row, it still ends ${state}, with no restart and nothing sent again`, async () => {
    const s = await setup();
    expect(s.grant("ask").status).toBe("accepted");
    const { taskId, call } = await s.working();
    const later = heldRetries(s.record);
    const commit = s.record.commit.bind(s.record);
    let broken = true;
    let failed = 0;
    const spy = vi.spyOn(s.record, "commit").mockImplementation((command) => {
      if (command.kind === "mail.state" && command.payload.state === state && broken) {
        failed++;
        throw new Error("The record could not be written.");
      }
      return commit(command);
    });
    onTestFinished(() => spy.mockRestore());
    s.fake.apiStatus = status;
    const opened = s.asked(taskId);
    const reply = call(note);
    const request = await opened;
    const requestId = String(request.payload.requestId);
    expect(await s.send(request)).toMatchObject({ ok: true });
    expect(await reply).toEqual({ text, error: state !== "sent" });
    expect(failed).toBeGreaterThanOrEqual(2);
    expect(s.mailOf(taskId, requestId)?.state).toBe("sending");

    // The record writes again: the card ends as Gmail said, and a try after that changes nothing.
    expect(later.length).toBeGreaterThan(0);
    broken = false;
    for (const write of [...later, ...later]) {
      write();
      expect(s.mailOf(taskId, requestId)?.state).toBe(state);
    }
    expect(s.fake.api.filter((each) => each.endsWith("/messages/send"))).toHaveLength(1);
    expect(s.history()).toEqual([
      {
        capability: "send",
        outcome: state === "sent" ? "ok" : "failed",
        count: state === "sent" ? 1 : 0,
      },
    ]);
  });

it("#4177: a call that ends unanswered while the history can't be written closes its card at once, and its row follows as asked", async () => {
  const s = await setup();
  expect(s.grant("ask").status).toBe("accepted");
  const { taskId } = await s.working();
  const later = heldRetries(s.record);
  let broken = true;
  const begin = s.record.beginConnectionAccess.bind(s.record);
  const spy = vi.spyOn(s.record, "beginConnectionAccess").mockImplementation((target) => {
    const finish = begin(target);
    return (report) => {
      if (broken) throw new Error("The history could not be written.");
      finish(report);
    };
  });
  onTestFinished(() => spy.mockRestore());
  const email = s.direct(taskId, note);
  email.end();
  expect(await email.reply).toEqual({
    text: "Nobody approved the email before this call ended, so it was not sent.",
    error: true,
  });
  const card = s.record.snapshot(taskId).requests.find((each) => each.id === email.requestId);
  expect([card?.status, card?.action?.mail?.state]).toEqual(["closed", "waiting"]);
  expect(s.history()).toEqual([{ capability: "send", outcome: "pending", count: 0 }]);

  // The history writes again: the row ends as the call ended, never as a failure.
  expect(later).toHaveLength(1);
  broken = false;
  later[0]!();
  expect(s.history()).toEqual([{ capability: "send", outcome: "asked", count: 0 }]);
  expect(s.fake.api).toEqual([]);
});

it("#4177: a refused Send is kept once under the email's own account, through a rename, and never under another account that took its address", async () => {
  const s = await setup();
  expect(s.grant("ask").status).toBe("accepted");
  const phone = await s.pair("Phone");
  const { taskId, call } = await s.working();
  const opened = s.asked(taskId);
  const reply = call(note);
  const request = await opened;
  const press = (card: StoredEvent) =>
    s.answer(phone, "request.answer", card, {
      answer: { optionId: "send" },
      digest: (card.payload.action as { mail: MailSend }).mail.digest,
    });
  expect(await press(request)).toMatchObject({ ok: false });
  await s.rename("quay@example.com");
  expect(await press(request)).toMatchObject({ ok: false });
  // Another account signs in with the address the email shows.
  s.fake.address = DESK;
  s.fake.subject = randomUUID();
  await signInGoogle(
    s.engine,
    { kind: "connection.connect", groups: ["mail"] },
    { remote: false },
    new AbortController().signal,
    s.browser,
  );
  const second = s.record.view((view) => view.connectionFor(DESK))!.id;
  expect(second).not.toBe(s.desk);
  expect(await press(request)).toMatchObject({ ok: false });
  expect(
    await s.answer(s.me, "request.answer", request, { answer: { optionId: "decline" } }),
  ).toMatchObject({ ok: true });
  await reply;

  // A card from that address whose call is gone names no account: nothing is kept for it.
  const mail: MailSend = { ...(request.payload.action as { mail: MailSend }).mail };
  const left = s
    .commit("turn.request", {
      turnId: request.payload.turnId,
      requestId: "mail-left",
      kind: "approval",
      prompt: `Send this email from ${DESK}?`,
      options: [
        { id: "send", label: "Send" },
        { id: "decline", label: "Don't send" },
      ],
      status: "open",
      action: { kind: "access", mail: { ...mail, state: "waiting" } },
    })
    .events.find((event) => event.kind === "request.changed")!;
  expect(await press(left)).toMatchObject({ ok: false });

  expect(s.history()).toEqual([
    { capability: "send", outcome: "denied", count: 0 },
    { capability: "send", outcome: "blocked", count: 0 },
  ]);
  expect(s.history(second)).toEqual([]);
  expect(s.fake.api).toEqual([]);
});

/** The account's entries whole, oldest first, as an app reads them. */
const entriesOf = (s: Awaited<ReturnType<typeof setup>>) =>
  (
    s.record.readers()["connection.log"]!({ connectionId: s.desk }) as {
      value: { entries: BotAccess[] };
    }
  ).value.entries
    .filter(({ capability }) => capability === "send")
    .reverse();

it("#4177: an email Gmail never confirmed may have gone, on its card and in the history, before and after a restart; one it refused only failed", async () => {
  const s = await setup();
  expect(s.grant("ask").status).toBe("accepted");
  const { taskId, call } = await s.working();
  const attempt = async (subject: string) => {
    const opened = s.asked(taskId);
    const reply = call({ ...note, subject });
    const request = await opened;
    expect(await s.send(request)).toMatchObject({ ok: true });
    expect((await reply).error).toBe(true);
    return s.mailOf(taskId, String(request.payload.requestId))?.state;
  };
  s.fake.apiStatus = 400;
  expect(await attempt("Refused")).toBe("not-sent");
  s.fake.apiStatus = 200;
  s.fake.dropSend = true;
  expect(await attempt("Lost")).toBe("unconfirmed");
  const entries = entriesOf(s);
  expect(entries.map(({ outcome, unconfirmed }) => [outcome, unconfirmed])).toEqual([
    ["failed", undefined],
    ["failed", true],
  ]);
  const calls = s.fake.api.length;
  expect(s.commit("mail.restarted", {}).events).toEqual([]);
  expect(entriesOf(s)).toEqual(entries);
  expect(s.fake.api).toHaveLength(calls);
});

it("#4177: the same refused press is one entry of its device's, across a rename and a restart, another device's is another, and neither is the bot's try", async () => {
  const s = await setup();
  expect(s.grant("ask").status).toBe("accepted");
  const { taskId, call } = await s.working();
  const opened = s.asked(taskId);
  const reply = call(note);
  const request = await opened;
  const { digest } = (request.payload.action as { mail: MailSend }).mail;
  const db = new DatabaseSync(s.path);
  onTestFinished(() => db.close());
  /** A paired device and its id: it may answer cards, but its owner isn't known. */
  const paired = () => {
    const known = new Set(
      s.record
        .deviceRows()
        .all()
        .map(({ id }) => id),
    );
    const credential = addDevice(s.record, db, null, ["read", "operate", "manage"]);
    const { id } = s.record
      .deviceRows()
      .all()
      .find((row) => !known.has(row.id))!;
    return { id, credential };
  };
  const phone = paired();
  const laptop = paired();
  /** Send from each device, on an engine started on the record then. */
  const press = async (...devices: { credential: string }[]) => {
    const { port } = await serve(s.record, { clock: s.clock });
    for (const { credential } of devices) {
      const peer = await connect(port);
      peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential });
      await readsMail(peer);
      expect(
        await s.answer(peer, "request.answer", request, { answer: { optionId: "send" }, digest }),
      ).toMatchObject({ ok: false });
    }
  };
  await press(phone, phone);
  await s.rename("quay@example.com");
  await press(phone);
  await press(phone, laptop);
  const read = () => entriesOf(s).map(({ outcome, pressedBy }) => [outcome, pressedBy]);
  expect(read()).toEqual([
    ["pending", undefined],
    ["blocked", phone.id],
    ["blocked", laptop.id],
  ]);
  expect(
    await s.answer(s.me, "request.answer", request, { answer: { optionId: "decline" } }),
  ).toMatchObject({ ok: true });
  await reply;
  expect(read()).toEqual([
    ["denied", undefined],
    ["blocked", phone.id],
    ["blocked", laptop.id],
  ]);
  expect(s.fake.sent).toEqual([]);
});

it("#4177: an email whose chat was deleted before its entry ended may have gone if it was on its way, and only failed if it waited", async () => {
  const s = await setup();
  expect(s.grant("ask").status).toBe("accepted");
  const left = async (approved: boolean) => {
    const { taskId } = await s.working();
    const email = s.direct(taskId, note);
    if (approved) email.approve();
    expect(s.commit("task.delete", { taskId }).receipt.status).toBe("accepted");
    return email;
  };
  const emails = [await left(true), await left(false)];
  expect(entriesOf(s).map(({ outcome }) => outcome)).toEqual(["pending", "pending"]);
  s.commit("mail.restarted", {});
  const settled = entriesOf(s);
  expect(settled.map(({ outcome, unconfirmed }) => [outcome, unconfirmed])).toEqual([
    ["failed", true],
    ["failed", undefined],
  ]);
  for (const email of emails) {
    email.end();
    await email.reply;
  }
  expect(entriesOf(s)).toEqual(settled);
  expect(s.fake.api).toEqual([]);
});

it("#4177: a write the record tries again later stops once it takes, after its last try, and when the record closes", () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  onTestFinished(() => void vi.useRealTimers());
  const record = testRecord();
  let tries = 0;
  record.retryLater(() => {
    tries++;
    throw new Error("The record could not be written.");
  }, [1, 2, 3]);
  vi.advanceTimersByTime(10);
  expect(tries).toBe(3);
  expect(vi.getTimerCount()).toBe(0);

  let took = 0;
  record.retryLater(() => {
    if (++took < 2) throw new Error("The record could not be written.");
  }, [1, 1, 1]);
  vi.advanceTimersByTime(10);
  expect(took).toBe(2);

  let closed = 0;
  record.retryLater(() => void closed++, [5]);
  record.close();
  expect(vi.getTimerCount()).toBe(0);
  vi.advanceTimersByTime(10);
  expect(closed).toBe(0);
});

it("#3617: once someone else's words are in the turn, what the bot is told of its email never names the account", async () => {
  const s = await setup();
  expect(s.grant("ask").status).toBe("accepted");
  expect(s.record.view((state) => state.connector(s.desk))).not.toBeNull();
  const { taskId } = await s.working();
  const asked = s.direct(taskId, note);
  // Someone else's words come into the turn while the card waits. A stand-in written into the
  // turn's message, as no team exists yet and this agent takes no message mid-turn.
  const { messageId } = s.record.snapshot(taskId).turns.at(-1)!;
  const db = new DatabaseSync(s.path);
  db.prepare("UPDATE messages SET person_id = 'someone-else' WHERE id = ?").run(messageId);
  db.close();
  asked.approve();
  asked.learn();
  expect(await asked.reply).toEqual({
    text: "Sent the email from the account. Gmail confirmed it.",
    error: false,
  });
  expect(s.fake.sent).toHaveLength(1);
});

it("#3617: once someone else's words are in the turn, a sentence starts with “The account”", async () => {
  const signIn = heldSignIn("after");
  const s = await setup({ use: signIn.use });
  expect(s.grant("ask").status).toBe("accepted");
  const { taskId } = await s.working();
  const approved = s.direct(taskId, note);
  // A stand-in for someone else's words, written into the turn's message.
  const { messageId } = s.record.snapshot(taskId).turns.at(-1)!;
  const db = new DatabaseSync(s.path);
  db.prepare("UPDATE messages SET person_id = 'someone-else' WHERE id = ?").run(messageId);
  db.close();
  approved.approve();
  const asked = await s.question();
  const revoking = Promise.withResolvers<void>();
  const answered = Promise.withResolvers<void>();
  s.fake.beforeRevoke = async () => {
    revoking.resolve();
    await answered.promise;
  };
  approved.learn();
  await signIn.reading;
  const confirmed = asked.confirm();
  await revoking.promise;
  signIn.release();
  expect(await approved.reply).toEqual({
    text: "The account is not connected any more, so this email was not sent.",
    error: true,
  });
  answered.resolve();
  await confirmed;
  expect(s.fake.sent).toHaveLength(0);
});

const SEND_RULE = "mcp__clawtrate__send_gmail";
const SEND_BLOCKED = "Blocked: using clawtrate's send_gmail — rule: no mcp__clawtrate__send_gmail";

/** Gives Ada the rules `deny`. */
const ruled = (s: Awaited<ReturnType<typeof setup>>, deny: string[]) =>
  expect(s.commit("bot.update", { botId: "ada", rules: { deny } }).receipt.status).toBe("accepted");
/** The rows a task's chat has of calls the rules blocked. */
const blockedIn = (s: Awaited<ReturnType<typeof setup>>, taskId: string) =>
  s.record
    .snapshot(taskId)
    .messages.filter((message) => message.role === "system")
    .map((message) => message.text);

it("#4320: a rule set while an email waits holds for its Send from either device: nothing goes, the card ends as not sent, and the access log keeps the refusal", async () => {
  const s = await setup();
  const phone = await s.phone();
  await phone.mark(true);
  s.grant("ask");
  const { taskId, call } = await s.working();
  const opened = s.asked(taskId);
  const reply = call({
    to: ["ferry@example.com"],
    subject: "Harbour supper",
    body: "lighthouse-key",
  });
  const request = await opened;
  ruled(s, [SEND_RULE]);
  // The owner's two devices press Send together: one answer is taken.
  const results = await Promise.all([s.send(request), phone.approve(request)]);
  expect(results.filter((frame) => frame.ok)).toHaveLength(1);
  expect(await reply).toEqual({ text: RULED_OUT, error: true });
  const requestId = String(request.payload.requestId);
  expect(s.mailOf(taskId, requestId)?.state).toBe("refused");
  // Another Send changes nothing.
  expect(await phone.approve(request)).toMatchObject({ ok: false });
  expect(s.fake.sent).toEqual([]);
  expect(s.history()).toEqual([{ capability: "send", outcome: "blocked", count: 0 }]);
  expect(blockedIn(s, taskId)).toEqual([SEND_BLOCKED]);
  expect(s.record.pendingMail.size).toBe(0);
  const log = s.logText();
  for (const words of EMAIL_WORDS) expect(log).not.toContain(words);
  // Read again from the record, as after a reload.
  const kept = testRecord(s.path)
    .snapshot(taskId)
    .requests.find((each) => each.id === requestId);
  expect(kept).toMatchObject({ status: "answered", action: { mail: { state: "refused" } } });
});

it("#4320: Don't send stays the person's own answer when a rule came while the email waited", async () => {
  const s = await setup();
  s.grant("ask");
  const { taskId, call } = await s.working();
  const opened = s.asked(taskId);
  const reply = call({ to: ["ferry@example.com"], subject: "Hi", body: "Hello." });
  const request = await opened;
  ruled(s, [SEND_RULE]);
  expect(
    await s.answer(s.me, "request.answer", request, { answer: { optionId: "decline" } }),
  ).toMatchObject({ ok: true });
  expect(await reply).toEqual({
    text: "The person chose not to send this email. Nothing was sent.",
    error: false,
  });
  expect(s.mailOf(taskId, String(request.payload.requestId))?.state).toBe("declined");
  expect(s.history()).toEqual([{ capability: "send", outcome: "denied", count: 0 }]);
  expect(blockedIn(s, taskId)).toEqual([]);
  expect(s.fake.sent).toEqual([]);
});

it("#4320: a rule set after Send, while the sign-in is read, holds: nothing goes, the card ends as not sent, and the access log keeps the refusal", async () => {
  const signIn = heldSignIn("after");
  const s = await setup({ use: signIn.use });
  s.grant("ask");
  const { taskId, call } = await s.working();
  const opened = s.asked(taskId);
  const reply = call({ to: ["ferry@example.com"], subject: "Hi", body: "Hello." });
  const request = await opened;
  await s.send(request);
  await signIn.reading;
  ruled(s, [SEND_RULE]);
  signIn.release();
  expect(await reply).toEqual({ text: RULED_OUT, error: true });
  expect(s.mailOf(taskId, String(request.payload.requestId))?.state).toBe("refused");
  expect(s.fake.sent).toEqual([]);
  expect(s.history()).toEqual([{ capability: "send", outcome: "blocked", count: 0 }]);
  expect(blockedIn(s, taskId)).toEqual([SEND_BLOCKED]);
  expect(s.record.pendingMail.size).toBe(0);
});

it("#4320: a call of a Google tool the bot's rules refuse is a row in that account's access history, with the account, the bot and the kind of call only", async () => {
  const s = await setup();
  s.grant("ask");
  s.grant("allow", "read");
  ruled(s, ["mcp__clawtrate"]);
  const { taskId, call, use } = await s.working();
  expect(
    await call({ to: ["ferry@example.com"], subject: "Harbour supper", body: "lighthouse-key" }),
  ).toEqual({ text: "Not allowed for this bot: using clawtrate.", error: true });
  expect((await use("read_gmail", { query: "lighthouse-key" })).error).toBe(true);
  // A call that names no connected account has no history to go in.
  expect((await call({ ...note, account: "nobody@example.com" })).error).toBe(true);
  expect(s.record.snapshot(taskId).requests).toEqual([]);
  expect(s.fake.api).toEqual([]);
  const read = s.record.readers()["connection.log"]!({ connectionId: s.desk }) as {
    value: { entries: object[] };
  };
  const row = (capability: string) => ({
    id: expect.any(Number),
    connectionId: s.desk,
    at: expect.any(Number),
    botId: "ada",
    botSequence: expect.any(Number),
    agent: "codex",
    capability,
    outcome: "blocked",
    count: 0,
    itemIds: [],
  });
  expect(read.value.entries).toEqual([row("read"), row("send")]);
  const log = s.logText();
  for (const words of EMAIL_WORDS) expect(log).not.toContain(words);
});

it("#4320: a Google call the bot's program refuses before it reaches the engine is a row in that account's access history too", async () => {
  const email = { to: ["ferry@example.com"], subject: "Harbour supper", body: "lighthouse-key" };
  const s = await setup({
    turns: [
      [
        { type: "use", id: "send", tool: SEND_RULE, input: { account: DESK, ...email } },
        // Reported again, as a program may: one call, one row.
        { type: "use", id: "send", tool: SEND_RULE, input: { account: DESK, ...email } },
        { type: "use", id: "none", tool: SEND_RULE, input: { account: "nobody@example.com" } },
        { type: "say", pieces: ["Done"] },
      ],
    ],
  });
  s.grant("ask");
  ruled(s, [SEND_RULE]);
  const { taskId } = await s.working();
  await vi.waitFor(() => expect(s.record.snapshot(taskId).turns[0]?.status).toBe("finished"));
  expect(blockedIn(s, taskId)).toEqual([SEND_BLOCKED, SEND_BLOCKED]);
  expect(s.history()).toEqual([{ capability: "send", outcome: "blocked", count: 0 }]);
  expect(s.fake.sent).toEqual([]);
  const log = s.logText();
  for (const words of EMAIL_WORDS) expect(log).not.toContain(words);
});

it("#4320: after a restart, an email that waited when a rule came takes no Send, and the bot's next call is refused before any card", async () => {
  const s = await setup();
  s.grant("ask");
  const { taskId, call } = await s.working();
  // The process that asked ends with its card up: its call never hears an answer.
  const left = s.direct(taskId, note);
  ruled(s, [SEND_RULE]);
  expect(s.commit("mail.restarted", {}).receipt.status).toBe("accepted");
  const { turnId, requestId } = left;
  const mail = s.mailOf(taskId, requestId)!;
  expect(await s.send({ payload: { turnId, requestId, action: { mail } } } as never)).toMatchObject(
    { ok: false },
  );
  expect(await call(note)).toEqual({
    text: "Not allowed for this bot: using clawtrate's send_gmail.",
    error: true,
  });
  expect(s.record.snapshot(taskId).requests.map((each) => each.id)).toEqual([requestId]);
  expect(s.history().at(-1)).toEqual({ capability: "send", outcome: "blocked", count: 0 });
  expect(s.fake.sent).toEqual([]);
});

it("#3617: with a team, a brief's list asks “Send this email?” of an email that waits, without the address", async () => {
  const s = await setup();
  expect(s.grant("ask").status).toBe("accepted");
  const { taskId, call } = await s.working();
  const asked = s.asked(taskId);
  const reply = call(note);
  const request = await asked;
  /** What the email's chat is waiting for, as another chat's brief is handed it. */
  const listed = async () => {
    const brief = await s.working();
    const { turns } = s.record.snapshot(brief.taskId);
    const ids = { botId: "ada", taskId: brief.taskId, turnId: turns.at(-1)!.id };
    const read = s.record.readers()["brief.material"]!({ ...ids, askedIn: "UTC" });
    const { tasks } = (read as { value: BriefMaterial }).value;
    return tasks?.find((task) => task.taskId === taskId);
  };
  expect(await listed()).toMatchObject({
    why: "approval",
    prompt: `Send this email from ${DESK}?`,
  });
  const db = new DatabaseSync(s.path);
  addPerson(db);
  db.close();
  expect(await listed()).toMatchObject({ why: "approval", prompt: "Send this email?" });
  // The record keeps the card whole, for its person.
  expect(request.payload.prompt).toBe(`Send this email from ${DESK}?`);
  expect(await s.answer(s.me, "request.skip", request)).toMatchObject({ ok: true });
  await reply;
});

const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const CSV = Buffer.from("rack,used\nA,61%\nB,48%\n");
const ZIP = Buffer.from([0x50, 0x4b, 0x05, 0x06, ...Array<number>(18).fill(0)]);
/** An engine whose owner's app shows an email's files, with Ada's Send set to ask. */
async function withFiles() {
  const s = await setup();
  const id = "shows-files";
  s.me.send({
    t: "call",
    id,
    kind: "connection.understands",
    payload: { mail: true, mailFiles: true },
  });
  let frame: Frame;
  do frame = await s.me.next();
  while (frame.id !== id);
  expect(frame).toMatchObject({ ok: true });
  expect(s.grant("ask").status).toBe("accepted");
  return s;
}

/** What the bot is told when a file it named changed or went before the email did. */
const CHANGED = (name: string) =>
  `${name} changed or was removed since the person saw this email, so it was not sent. Ask again if it should still go.`;

it("#5965: a key waits for the computer owner before the account holder can approve the email", async () => {
  const s = await withFiles();
  const { taskId, call } = await s.working();
  s.write("harbour.key", Buffer.from("inert sample"));
  const opened = until(
    s.record,
    (event) =>
      event.kind === "request.changed" &&
      event.taskId === taskId &&
      event.payload.status === "open",
  );
  const reply = call({ ...note, files: ["harbour.key"] });
  const review = await opened;
  expect(review.payload).toMatchObject({
    ownerOnly: true,
    files: [{ name: "harbour.key" }],
    address: note.to.join(", "),
  });
  const asked = s.asked(taskId);
  expect(
    await s.answer(s.me, "request.answer", review, { answer: { optionId: "allow_once" } }),
  ).toMatchObject({ ok: true });
  const email = await asked;
  expect(s.fake.sent).toEqual([]);
  expect(await s.send(email)).toMatchObject({ ok: true });
  expect(await reply).toMatchObject({ error: false });
  expect(s.fake.sent).toHaveLength(1);
});

it("#4176: an email's files are on its card from the engine's copies, and Send uploads that exact email with the same bytes, once", async () => {
  const s = await withFiles();
  const { taskId, call } = await s.working();
  s.write("out/Disk use.csv", CSV);
  s.write("Rack photos.zip", ZIP);
  const opened = s.asked(taskId);
  const reply = call({ ...note, files: ["out/Disk use.csv", "Rack photos.zip"] });
  const request = await opened;
  const mail = (request.payload.action as { mail: MailSend }).mail;
  // Each by its name, size and the hash of the bytes the engine keeps for it before the card opens.
  expect(mail.files).toEqual([
    {
      id: expect.any(String),
      name: "Disk use.csv",
      type: expect.any(String),
      size: CSV.length,
      hash: sha(CSV),
    },
    {
      id: expect.any(String),
      name: "Rack photos.zip",
      type: expect.any(String),
      size: ZIP.length,
      hash: sha(ZIP),
    },
  ]);
  for (const [at, bytes] of [CSV, ZIP].entries())
    expect(readFileSync(join(s.home, "files", mail.files![at]!.hash))).toEqual(bytes);
  expect(s.fake.sent).toEqual([]);

  expect(await s.send(request)).toMatchObject({ ok: true });
  expect(await reply).toEqual({
    text: `Sent the email from ${DESK}. Gmail confirmed it.`,
    error: false,
  });
  // Once, to the upload address, and the message is the one the card named.
  expect(s.fake.api.filter((each) => each.includes("/messages/send"))).toEqual([
    "POST /upload/gmail/v1/users/me/messages/send",
  ]);
  const message = Buffer.from(s.fake.sent[0]!, "base64url");
  expect(sha(message)).toBe(mail.digest);
  const text = message.toString();
  for (const bytes of [CSV, ZIP]) expect(text).toContain(bytes.toString("base64"));
  expect(text).toContain('filename="Disk use.csv"');
  expect(text).toContain('filename="Rack photos.zip"');
  // A sent email keeps its files, still to open.
  const { requestId } = request.payload as { requestId: string };
  expect(s.mailOf(taskId, requestId)).toMatchObject({ state: "sent" });
  for (const { id } of mail.files!)
    expect(s.record.view((state) => state.storedFile(id))).toBeDefined();
});

it("#4146: an email with files that closes as the sign-in ends keeps their names and sizes and no copy", async () => {
  const s = await withFiles();
  const { taskId, call } = await s.working();
  s.write("out/Disk use.csv", CSV);
  const opened = s.asked(taskId);
  const reply = call({ ...note, files: ["out/Disk use.csv"] });
  const requestId = String((await opened).payload.requestId);
  const { id } = s.mailOf(taskId, requestId)!.files![0]!;
  await revoked(s);
  await expect(refreshed(s)).rejects.toThrow("Reconnect this account.");
  expect(await reply).toEqual(GONE);
  expect(s.mailOf(taskId, requestId)).toMatchObject({
    ...SIGN_IN_ENDED,
    files: [{ name: "Disk use.csv", size: CSV.length }],
  });
  expect(s.record.view((state) => state.storedFile(id))).toBeUndefined();
  expect(s.fake.sent).toEqual([]);
});

it("#4176: a file changed or removed after its email's card opened voids the email on Send, and nothing goes", async () => {
  const s = await withFiles();
  const { taskId, call } = await s.working();
  for (const [name, change] of [
    ["notes.txt", () => s.write("notes.txt", Buffer.from("Other words.\n"))],
    ["menu.txt", () => rmSync(join(s.root, "ada", "menu.txt"))],
  ] as const) {
    s.write(name, Buffer.from("Soup, bread.\n"));
    const opened = s.asked(taskId);
    const reply = call({ ...note, files: [name] });
    const request = await opened;
    change();
    expect(await s.send(request)).toMatchObject({ ok: true });
    expect(await reply).toEqual({ text: CHANGED(name), error: true });
    const { requestId } = request.payload as { requestId: string };
    const mail = s.mailOf(taskId, requestId)!;
    expect(mail.state).toBe("voided");
    // Its copy is gone with the card, its name and size kept.
    expect(mail.files).toMatchObject([{ name, size: 13 }]);
    expect(s.record.view((state) => state.storedFile(mail.files![0]!.id))).toBeUndefined();
  }
  expect(s.fake.sent).toEqual([]);
  expect(s.fake.api.filter((each) => each.includes("/messages/send"))).toEqual([]);
});

it("#4176: an email's files that can't go are refused before any card: too many, over 25 MB together, outside the bot's folder, gone, two of one name, or a name that doesn't show", async () => {
  const s = await withFiles();
  const { taskId, call } = await s.working();
  const eleven = Array.from({ length: 11 }, (_, n) => `f${n}.txt`);
  for (const name of eleven) s.write(name, Buffer.from(name));
  s.write("a.bin", Buffer.alloc(13 * 1024 * 1024, 1));
  s.write("b.bin", Buffer.alloc(13 * 1024 * 1024, 2));
  s.write("menu\u3164.txt", Buffer.from("Soup.\n"));
  s.write("out/notes.txt", Buffer.from("Soup.\n"));
  s.write("notes.txt", Buffer.from("Bread.\n"));
  const outside = join(tempDir("elsewhere-"), "hosts.txt");
  writeFileSync(outside, "Not Ada's.\n");
  const refused = (files: string[]) => call({ ...note, files });
  expect(await refused(eleven)).toEqual({
    text: "An email carries at most 10 files. Nothing was sent.",
    error: true,
  });
  expect(await refused(["a.bin", "b.bin"])).toEqual({
    text: "With b.bin, these files are over 25 MB, the most one email can carry. Nothing was sent.",
    error: true,
  });
  expect(await refused([outside])).toEqual({
    text:
      "hosts.txt can't go with an email. Only a plain file in your folder, by its path there such as " +
      "out/report.pdf, or a file the person gave you in this chat, by the path you were told. Nothing was sent.",
    error: true,
  });
  expect(await refused(["gone.txt"])).toEqual({
    text: "gone.txt isn't in your folder. Nothing was sent.",
    error: true,
  });
  // Two files the email would carry under one name, from two folders.
  expect(await refused(["out/notes.txt", "notes.txt"])).toEqual({
    text: "Two of the files are named notes.txt. Nothing was sent.",
    error: true,
  });
  const hidden = await refused(["menu\u3164.txt"]);
  expect(hidden.text).toMatch(
    /can't go with an email\. That file's name has a character a name can't have\. Nothing was sent\.$/,
  );
  expect(s.record.snapshot(taskId).requests).toEqual([]);
  expect(s.fake.api.filter((each) => each.includes("/messages/send"))).toEqual([]);
});

it("#4176: an email whose files Gmail refuses ends Not sent and is never tried another way, and one with no answer ends Not confirmed", async () => {
  const s = await withFiles();
  const { taskId, call } = await s.working();
  s.write("notes.txt", CSV);
  for (const [fail, told, state] of [
    [
      () => (s.fake.apiStatus = 400),
      `Gmail refused to send the email from ${DESK}, so it was not sent.`,
      "not-sent",
    ],
    [
      () => ((s.fake.apiStatus = 200), (s.fake.dropSend = true)),
      `Gmail did not confirm whether the email from ${DESK} was sent. Don't send it again: ask the person to check the Sent folder in Gmail first.`,
      "unconfirmed",
    ],
  ] as const) {
    const opened = s.asked(taskId);
    const reply = call({ ...note, subject: state, files: ["notes.txt"] });
    const request = await opened;
    fail();
    const sends = s.fake.api.filter((each) => each.includes("/messages/send")).length;
    expect(await s.send(request)).toMatchObject({ ok: true });
    expect(await reply).toEqual({ text: told, error: true });
    expect(s.fake.api.filter((each) => each.includes("/messages/send"))).toHaveLength(sends + 1);
    expect(s.fake.api.at(-1)).toBe("POST /upload/gmail/v1/users/me/messages/send");
    const { requestId } = request.payload as { requestId: string };
    expect(s.mailOf(taskId, requestId)!.state).toBe(state);
  }
});

it("#4176: with no room to keep an email's files there is no card, and the bot is told why", async () => {
  const s = await withFiles();
  const { taskId, call } = await s.working();
  s.write("notes.txt", CSV);
  // A disk that takes nothing more.
  const store = join(s.home, "files");
  mkdirSync(store, { recursive: true });
  chmodSync(store, 0o500);
  onTestFinished(() => chmodSync(store, 0o700));
  expect(await call({ ...note, files: ["notes.txt"] })).toEqual({
    text: "Clawtrate couldn't keep a copy of the files for the person to open, so the email was not sent.",
    error: true,
  });
  chmodSync(store, 0o700);
  // A task whose files fill it: the record's own reason, never another.
  const big = { taskId, name: "big.bin", type: "application/octet-stream", hash: "0".repeat(64) };
  expect(s.commit("file.send", { ...big, size: MAX_TASK_FILE_BYTES }).receipt.status).toBe(
    "accepted",
  );
  expect(await call({ ...note, files: ["notes.txt"] })).toEqual({
    text: "This chat can't take more files. Send it in a new task.",
    error: true,
  });
  expect(s.record.snapshot(taskId).requests).toEqual([]);
  expect(existsSync(join(store, sha(CSV)))).toBe(false);
});

it("#4176: a newer email in a nearly full task takes the place of the one waiting, its files making no room short", async () => {
  const s = await withFiles();
  const { taskId, call } = await s.working();
  const MB = 1024 * 1024;
  // All but 3 MB of the task's room is used: room for one email's 2 MB, not two.
  const big = { taskId, name: "big.bin", type: "application/octet-stream", hash: "0".repeat(64) };
  expect(s.commit("file.send", { ...big, size: MAX_TASK_FILE_BYTES - 3 * MB }).receipt.status).toBe(
    "accepted",
  );
  s.write("first.bin", Buffer.alloc(2 * MB, 1));
  s.write("second.bin", Buffer.alloc(2 * MB, 2));
  const first = s.asked(taskId);
  const replaced = call({ ...note, files: ["first.bin"] });
  await first;
  const second = s.asked(taskId);
  const reply = call({ ...note, files: ["second.bin"] });
  const request = await second;
  expect(await replaced).toEqual({
    text: "You asked to send a newer email, so this one was not sent.",
    error: true,
  });
  expect(
    s.record
      .snapshot(taskId)
      .requests.map(({ action }) => [
        action?.mail?.state,
        action?.mail?.files?.map(({ name }) => name),
      ]),
  ).toEqual([
    ["voided", ["first.bin"]],
    ["waiting", ["second.bin"]],
  ]);
  expect(await s.send(request)).toMatchObject({ ok: true });
  expect((await reply).error).toBe(false);
});

it("#4176: a bot working on another machine still asks to send an email without files, and one with files is refused before any card", async () => {
  const s = await withFiles();
  const { taskId } = await s.working();
  const away = { elsewhere: true } as const;
  const plain = s.direct(taskId, note, "ada", away);
  expect(s.mailOf(taskId, plain.requestId)).toMatchObject({ state: "waiting" });
  plain.end();
  expect((await plain.reply).error).toBe(true);
  expect(await s.direct(taskId, { ...note, files: ["notes.txt"] }, "ada", away).reply).toEqual({
    text: "This bot works on another machine, and its files there can't be sent or read from here yet. Nothing was sent.",
    error: true,
  });
  expect(s.record.snapshot(taskId).requests).toHaveLength(1);
});

it("#4176: on Send, the one file of several that changed is named, and copies the engine no longer has void the email with what is true", async () => {
  const s = await withFiles();
  const { taskId, call } = await s.working();
  s.write("a.txt", Buffer.from("First.\n"));
  s.write("b.txt", Buffer.from("Second.\n"));
  const first = s.asked(taskId);
  const removed = call({ ...note, files: ["a.txt", "b.txt"] });
  const one = await first;
  rmSync(join(s.root, "ada", "b.txt"));
  expect(await s.send(one)).toMatchObject({ ok: true });
  expect(await removed).toEqual({ text: CHANGED("b.txt"), error: true });

  // The bot's file is as it was, and the engine's own copy is gone.
  const second = s.asked(taskId);
  const lost = call({ ...note, subject: "Lost", files: ["a.txt"] });
  const two = await second;
  const { mail } = two.payload.action as { mail: MailSend };
  rmSync(join(s.home, "files", mail.files![0]!.hash));
  expect(await s.send(two)).toMatchObject({ ok: true });
  expect(await lost).toEqual({ text: COPIES_GONE, error: true });
  expect(COPIES_GONE).toBe(
    "Clawtrate no longer has the files exactly as the person saw them, so this email was not sent. The person needs to ask you to prepare it again.",
  );
  const { requestId } = two.payload as { requestId: string };
  expect(s.mailOf(taskId, requestId)!.state).toBe("voided");
  expect(s.fake.sent).toEqual([]);
});

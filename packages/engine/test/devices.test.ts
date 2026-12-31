// Devices: one-time codes, device sessions, revoking them and turning sharing off.
import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { Socket } from "node:net";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import {
  botEffectHandlers,
  DEVICE_SESSION_TTL_MS,
  ENGINE_PROTOCOL,
  LAST_SEEN_WRITE_MS,
  PAIR_CODE_TTL_MS,
  UNCLAIMED_SESSION_MS,
  SCHEMA_VERSION,
  type EngineRecord,
  type Scope,
} from "../src/index.ts";
import {
  addDevice,
  addPerson,
  BEFORE_MESSAGE_FILES,
  createTask,
  recordAt,
  recordPath,
  sendMessage,
  taskIdOf,
  testConnection,
  testRecord,
} from "./helpers.ts";
import { computerView } from "../src/tools/computer-view.ts";
import { virtualScreen } from "../src/tools/virtual-screen.ts";
import { ConnectionItem } from "../src/connections/log.ts";
import { createDevices, MAX_LIVE_CODES } from "../src/devices/devices.ts";
import { KNOWN_AGENTS } from "../src/wire/frames.ts";
import { connect, manualClock, owner, SECRET, serve, type Frame, type Peer } from "./socket.ts";

const DEVICE_SCOPES = ["read", "operate", "manage"];
/** A code's id, as the engine makes one: a random UUID. */
const CODE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
let ids = 0;

async function ask(peer: Peer, t: "call" | "read", kind: string, payload: Frame = {}) {
  const id = `ask-${++ids}`;
  peer.send({ t, id, kind, payload });
  for (;;) {
    const frame = await peer.next();
    if (frame.t === "answer" && frame.id === id) {
      return frame.ok === true ? { value: frame.value } : { refused: frame.reason };
    }
  }
}

async function makeCode(peer: Peer, payload: Frame = {}) {
  const answer = await ask(peer, "call", "device.code.create", payload);
  if (!("value" in answer)) throw new Error(`no code: ${String(answer.refused)}`);
  return answer.value as { code: string; codeId: string; expiresAt: number; host: string | null };
}

/** Says a pairing hello and returns the socket and what it was answered. */
async function pair(port: number, code: string, options: { name?: string; host?: string } = {}) {
  const { name = "Ada's phone", host } = options;
  const peer = await connect(port, host === undefined ? {} : { host });
  peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, pair: { code, name } });
  return { peer, frame: await peer.next() };
}

async function paired(port: number, code: string, options: { name?: string; host?: string } = {}) {
  const { frame } = await pair(port, code, options);
  expect(frame).toMatchObject({ t: "welcome", scopes: DEVICE_SCOPES });
  return (frame as { device: { id: string; token: string } }).device;
}

async function hello(port: number, credential: string, host?: string) {
  const peer = await connect(port, host === undefined ? {} : { host });
  peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential });
  return { peer, frame: await peer.next() };
}

const REFUSED = { t: "refused", reason: "credential" };

async function setUp(record: EngineRecord = testRecord()) {
  const clock = manualClock();
  const server = await serve(record, { clock });
  return { record, clock, port: server.port, me: await owner(server.port) };
}

const lastSeen = (path: string, id: string) => {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return db.prepare("SELECT last_seen_at FROM devices WHERE id = ?").get(id)?.last_seen_at;
  } finally {
    db.close();
  }
};

describe("one-time codes", () => {
  it("is used once, and a used or wrong code is refused as a wrong credential is", async () => {
    const { port, me, clock } = await setUp();
    const made = await makeCode(me);
    expect(made.code).toMatch(/^[A-Z2-7]{20}$/);
    expect(made.codeId).toMatch(CODE_ID);
    expect(made).toEqual({
      code: made.code,
      codeId: made.codeId,
      expiresAt: clock.now() + PAIR_CODE_TTL_MS,
      host: null,
    });
    const device = await paired(port, made.code);
    expect(device.token.length).toBeGreaterThanOrEqual(43);
    expect((await pair(port, made.code)).frame).toEqual(REFUSED);
    expect((await pair(port, "WRONGWRONGWRONGWRONG")).frame).toEqual(REFUSED);
    expect((await hello(port, "not-a-credential")).frame).toEqual(REFUSED);
  });

  it("expires five minutes after it is made", async () => {
    const { port, me, clock } = await setUp();
    const early = await makeCode(me);
    const late = await makeCode(me);
    clock.advance(PAIR_CODE_TTL_MS - 1);
    await paired(port, early.code);
    clock.advance(1);
    expect((await pair(port, late.code)).frame).toEqual(REFUSED);
  });

  it("takes a name as a bot's: one line, emoji joined or not, at least one visible character", async () => {
    const { port, me } = await setUp();
    const { code } = await makeCode(me);
    const bad = ["", "   ", "x".repeat(61), "two\nlines", "bell\u0007", "hidden\u200b", "\u0301"];
    for (const name of bad) {
      expect((await pair(port, code, { name })).frame).toEqual({
        t: "refused",
        reason: "malformed",
      });
    }
    for (const name of [
      "\u{1f469}\u200d\u{1f4bb} Ada",
      "\u{1f3f3}\ufe0f\u200d\u{1f308}",
      "é".repeat(60),
    ]) {
      await paired(port, (await makeCode(me)).code, { name });
    }
    await paired(port, code);
  });

  it("is not dropped by wrong guesses, so no other program can keep the owner from pairing", async () => {
    const { port, me } = await setUp();
    const live = await makeCode(me);
    for (let failure = 0; failure < 20; failure += 1) {
      expect((await pair(port, `GUESS${failure}`)).frame).toEqual(REFUSED);
    }
    await paired(port, live.code);
  });

  it("appears, as does the token, in no table, event, receipt, log line or frame but the one answer that carries each", async () => {
    const path = recordPath();
    const record = testRecord(path);
    const logged: string[] = [];
    onTestFinished(() => void vi.restoreAllMocks());
    for (const method of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, method).mockImplementation((...args) => void logged.push(args.join(" ")));
    }
    const { port, me } = await setUp(record);
    me.send({ t: "follow", stream: "shell" });
    const { code } = await makeCode(me);
    const { peer: phone, frame } = await pair(port, code);
    const { id, token } = (frame as { device: { id: string; token: string } }).device;
    phone.send({ t: "follow", stream: "shell" });
    phone.send({ t: "command", id: "phone-1", kind: "task.create", payload: { botId: "bot-1" } });
    await ask(phone, "call", "device.rename", { deviceId: id, name: "Kitchen" });
    const listed = await ask(phone, "read", "devices.list");
    expect(listed).toEqual({
      value: [{ id, name: "Kitchen", createdAt: 0, lastSeenAt: 0, connected: true, activeAt: 0 }],
    });
    const again = await hello(port, token);
    await ask(again.peer, "call", "device.revoke", { deviceId: id });

    const peers = [me, phone, again.peer];
    const texts = peers.flatMap((peer) => peer.texts);
    expect(texts.filter((text) => text.includes(code))).toHaveLength(1);
    expect(texts.filter((text) => text.includes(token))).toHaveLength(1);
    expect(logged.join("\n")).not.toContain(code);
    expect(logged.join("\n")).not.toContain(token);
    const db = new DatabaseSync(path, { readOnly: true });
    onTestFinished(() => db.close());
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all()
      .map((row) => String(row.name));
    expect(tables).toEqual(expect.arrayContaining(["events", "receipts", "devices", "meta"]));
    for (const table of tables) {
      const rows = JSON.stringify(db.prepare(`SELECT * FROM "${table}"`).all());
      expect(rows, table).not.toContain(code);
      expect(rows, table).not.toContain(token);
    }
  });
});

describe("device sessions", () => {
  it("#3616: only the owner sees connected accounts, changes grants or reads their log", async () => {
    const { me, peer, record, account, frame, connectionId } = await grantPeers();
    me.send({ t: "command", id: "write", kind: "connection.record", payload: account });
    expect(await me.next()).toMatchObject({ ok: false, reason: "unknown command" });
    expect(frame).not.toHaveProperty("connections");
    // Both followers see the same agent kinds. No LAN information distinguishes their shells.
    expect(
      await ask(peer, "call", "connection.understands", { agents: [...KNOWN_AGENTS] }),
    ).toHaveProperty("value");
    for (const viewer of [me, peer]) viewer.send({ t: "follow", stream: "shell" });
    expect((await me.next()).connections).toEqual([
      { ...account, id: connectionId, confirmed: false, grants: [] },
    ]);
    expect(await peer.next()).not.toHaveProperty("connections");
    const grant = { botId: "bot-1", capability: "read", mode: "allow" };
    const command = {
      t: "command",
      id: "set",
      kind: "grant.set",
      payload: { ...grant, connectionId, reviewed: record.shell().sequence },
    };
    peer.send(command);
    expect(await peer.next()).toMatchObject({ t: "result", ok: false, reason: "not allowed" });
    expect(await ask(peer, "read", "connection.log", { connectionId })).toEqual({
      refused: "not allowed",
    });
    me.send(command);
    expect(await me.next()).toMatchObject({ t: "result", ok: true });
    expect((await me.next()).connections).toEqual([
      { ...account, id: connectionId, confirmed: false, grants: [grant] },
    ]);
    expect(await peer.next()).not.toHaveProperty("connections");
    expect(peer.texts.join("")).not.toContain(account.address);
    const item = new ConnectionItem();
    const target = { botId: grant.botId, connectionId, capability: "read" } as const;
    const result = { outcome: "ok", count: 1, itemIds: [item] } as const;
    record.beginConnectionAccess(target)(result);
    const entry = {
      ...target,
      ...result,
      itemIds: [ConnectionItem.idOf(item)],
      id: 1,
      at: expect.any(Number),
      agent: "codex",
      botSequence: 0,
    };
    expect(await ask(me, "read", "connection.log", { connectionId })).toEqual({
      value: { entries: [entry] },
    });
    expect(me.texts.join("")).not.toMatch(/"(token|password|cookie|session|body)":/i);
  });

  const macCalls = [
    "computer.set",
    "computer.task.end",
    "computer.level",
    "computer.level.undo",
    "computer.settings",
    "computer.view",
    "computer.control",
    "computer.input",
  ];

  it("#3753: a paired manager can only watch the virtual screen on this machine", async () => {
    const record = testRecord();
    const taskId = taskIdOf(createTask(record));
    expect(virtualScreen({ DISPLAY: ":1", XAUTHORITY: "/tmp/auth" }, record)).toBeUndefined();
    expect(
      virtualScreen(
        { CLAWTRATE_VIRTUAL_SCREEN: "other:0", DISPLAY: "other:0", XAUTHORITY: "/tmp/auth" },
        record,
      ),
    ).toBeUndefined();
    const unavailable = virtualScreen(
      {
        CLAWTRATE_VIRTUAL_SCREEN: ":99",
        DISPLAY: ":99",
        XAUTHORITY: `${tempDir("screen-")}/missing`,
      },
      record,
    );
    expect(await unavailable!({ taskId, full: true }, new AbortController().signal)).toEqual({
      value: { status: "display", working: false, control: false },
    });
    const preview = vi.fn(async () => ({ status: "frame" as const, jpeg: "test" }));
    const callers = computerView({ preview }, () => undefined).callers(record, () => false);
    const { port } = await serve(record, { virtualScreen: true, callers });
    const { peer, frame } = await pair(port, (await makeCode(await owner(port))).code);
    expect(frame).toMatchObject({ t: "welcome", virtualScreen: true });
    expect(frame).not.toHaveProperty("macComputer");
    for (const kind of macCalls.filter((kind) => kind !== "computer.view")) {
      expect(await ask(peer, "call", kind)).toEqual({ refused: "not allowed" });
    }
    expect(
      await ask(peer, "call", "computer.view", { taskId: "missing", full: true }),
    ).toHaveProperty("refused");
    expect(preview).not.toHaveBeenCalled();
    expect(await ask(peer, "call", "computer.view", { taskId, full: false })).toEqual({
      value: { status: "frame", jpeg: "test", working: false, control: false },
    });
    expect(preview).toHaveBeenCalledWith(false);
  });

  it("F-721 a paired device gets the same refusal when Mac access is unavailable", async () => {
    const { port, me } = await setUp();
    const { peer } = await pair(port, (await makeCode(me)).code);
    for (const kind of macCalls) {
      expect(await ask(peer, "call", kind)).toEqual({ refused: "not allowed" });
      expect(await ask(me, "call", kind)).toEqual({ refused: "unknown call" });
    }
    expect(await ask(peer, "call", "no.such.call")).toEqual({ refused: "unknown call" });
  });

  it("F-721 a paired device cannot grant access, open settings, see or control the Mac", async () => {
    const record = testRecord();
    const taskId = taskIdOf(createTask(record));
    sendMessage(record, taskId, "send");
    const turnId = record.snapshot(taskId).turns[0]!.id;
    record.commit({ id: "begin", kind: "turn.begin", payload: { turnId }, at: 3000 });
    record.commit({
      id: "ask",
      kind: "turn.request",
      payload: {
        turnId,
        requestId: "mac",
        status: "open",
        kind: "approval",
        prompt: "Use this Mac",
        action: { kind: "access", computer: "consent" },
        options: [{ id: "always_allow", label: "Always allow" }],
      },
      at: 4000,
    });
    const available = () => ({ value: null });
    const { port } = await serve(record, {
      callers: Object.fromEntries(macCalls.map((kind) => [kind, available])),
    });
    const me = await owner(port);
    const { peer } = await pair(port, (await makeCode(me)).code);
    for (const kind of macCalls) {
      expect(await ask(peer, "call", kind)).toEqual({ refused: "not allowed" });
    }
    peer.send({
      t: "command",
      kind: "request.answer",
      id: "give-access",
      payload: { requestId: "mac", turnId, answer: { optionId: "always_allow" } },
    });
    expect(await peer.next()).toMatchObject({ ok: false, reason: "not allowed" });
  });
  it("#3348: the installed Mac accepts a paired bot grant without giving a viewer or input access", async () => {
    const record = testRecord();
    const taskId = taskIdOf(createTask(record));
    sendMessage(record, taskId, "start");
    const turnId = record.snapshot(taskId).turns[0]!.id;
    record.commit({ id: "begin", kind: "turn.begin", payload: { turnId }, at: 3000 });
    record.commit({
      id: "access",
      kind: "turn.request",
      at: 4000,
      payload: {
        turnId,
        requestId: "mac",
        kind: "approval",
        status: "open",
        prompt: "Mac access",
        action: { kind: "access", computer: "consent" },
        options: [{ id: "allow_once", label: "Allow for this task" }],
      },
    });
    const { port } = await serve(record, {
      macComputer: "access",
      callers: Object.fromEntries(macCalls.map((kind) => [kind, () => ({ value: null })])),
    });
    const me = await owner(port);
    const { peer, frame } = await pair(port, (await makeCode(me)).code);
    expect(frame).toMatchObject({ macComputer: true, macAccessOnly: true });
    peer.send({
      t: "command",
      kind: "request.answer",
      id: "yes",
      payload: { turnId, requestId: "mac", answer: { optionId: "allow_once" } },
    });
    expect(await peer.next()).toMatchObject({ ok: true });
    for (const kind of [
      "computer.set",
      "computer.task.end",
      "computer.level",
      "computer.level.undo",
      "computer.settings",
    ])
      expect(await ask(peer, "call", kind)).toEqual({ value: null });
    for (const kind of ["computer.view", "computer.control", "computer.input"])
      expect(await ask(peer, "call", kind)).toEqual({ refused: "not allowed" });
  });

  it("#3348: Mac access allows a paired manager to grant consent but only the Mac can settle a privacy card", async () => {
    const record = testRecord();
    const taskId = taskIdOf(createTask(record));
    sendMessage(record, taskId, "start");
    const turnId = record.snapshot(taskId).turns[0]!.id;
    record.commit({ id: "begin", kind: "turn.begin", payload: { turnId }, at: 3000 });
    const called: string[] = [];
    const { port } = await serve(record, {
      macComputer: true,
      callers: Object.fromEntries(
        macCalls.map((kind) => [
          kind,
          () => {
            called.push(kind);
            return { value: null };
          },
        ]),
      ),
    });
    const me = await owner(port);
    const { peer, frame } = await pair(port, (await makeCode(me)).code, { name: "Office" });
    expect(frame).toMatchObject({ t: "welcome", scopes: DEVICE_SCOPES, macComputer: true });
    for (const kind of macCalls) expect(await ask(peer, "call", kind)).toEqual({ value: null });
    expect(called).toEqual(macCalls);
    expect(await ask(peer, "call", "agent.sign-in")).toEqual({ refused: "not allowed" });
    for (const computer of ["consent", "accessibility", "recording"]) {
      record.commit({
        id: computer,
        kind: "turn.request",
        at: 4000,
        payload: {
          turnId,
          requestId: computer,
          kind: "approval",
          status: "open",
          prompt: "Mac access",
          action: { kind: "access", computer },
          options: [{ id: "allow_once", label: "Allow for this task" }],
        },
      });
      const payload = { turnId, requestId: computer, answer: { optionId: "allow_once" } };
      peer.send({ t: "command", kind: "request.answer", id: `answer-${computer}`, payload });
      if (computer === "consent") expect(await peer.next()).toMatchObject({ ok: true });
      else {
        expect(await peer.next()).toMatchObject({ ok: false, reason: "not allowed" });
        me.send({ t: "command", kind: "request.answer", id: `owner-${computer}`, payload });
        expect(await me.next()).toMatchObject({ ok: false, reason: "not allowed" });
      }
    }
  });

  it("may install an agent but never start or stop its sign-in: that is the owner's", async () => {
    const calls: string[] = [];
    const answer = (kind: string) => () => {
      calls.push(kind);
      return { value: null };
    };
    const kinds = ["agent.install", "agent.sign-in", "agent.sign-in.stop"];
    const callers = Object.fromEntries(kinds.map((kind) => [kind, answer(kind)]));
    const server = await serve(testRecord(), { clock: manualClock(), callers });
    const me = await owner(server.port);
    const { token } = await paired(server.port, (await makeCode(me)).code);
    const { peer: phone } = await hello(server.port, token);

    expect(await ask(phone, "call", "agent.install", { agent: "codex" })).toEqual({ value: null });
    for (const kind of ["agent.sign-in", "agent.sign-in.stop"]) {
      expect(await ask(phone, "call", kind, { agent: "codex" })).toEqual({
        refused: "not allowed",
      });
      expect(await ask(me, "call", kind, { agent: "codex" })).toEqual({ value: null });
    }
    // The device reached the install only; the owner reached both sign-in calls.
    expect(calls).toEqual(["agent.install", "agent.sign-in", "agent.sign-in.stop"]);
  });

  it("say hello with their token, hold read, operate and manage but never owner, and may let another device in by their own host", async () => {
    const { port, me } = await setUp();
    const { token } = await paired(port, (await makeCode(me)).code);
    const { peer: phone, frame } = await hello(port, token);
    expect(frame).toMatchObject({ t: "welcome", scopes: DEVICE_SCOPES });
    expect(frame).not.toHaveProperty("device");
    expect(await ask(phone, "call", "sharing.off")).toEqual({ refused: "not allowed" });
    phone.send({ t: "command", id: "confirm", kind: "subscription.home.confirm", payload: {} });
    for (let frame = await phone.next(); ; frame = await phone.next()) {
      if (frame.t !== "result") continue;
      expect(frame).toEqual({ t: "result", id: "confirm", ok: false, reason: "not allowed" });
      break;
    }
    const own = `127.0.0.1:${port}`;
    expect(await makeCode(phone)).toMatchObject({ host: own });
    expect(await ask(phone, "call", "device.code.create", { host: "elsewhere.example" })).toEqual({
      refused: "A device can only name the host it came in by.",
    });
    expect(await makeCode(phone, { host: own })).toMatchObject({ host: own });
  });

  it("expire 30 days after their last use and not before, and write when they were seen only once in a while", async () => {
    const path = recordPath();
    const { port, me, clock } = await setUp(testRecord(path));
    const { id, token } = await paired(port, (await makeCode(me)).code);
    (await hello(port, token)).peer.socket.close();
    clock.advance(DEVICE_SESSION_TTL_MS - 1);
    const { peer: phone } = await hello(port, token);
    const used = clock.now();
    expect(lastSeen(path, id)).toBe(used);
    for (let ping = 0; ping < 5; ping += 1) {
      clock.advance(1000);
      phone.send({ t: "ping" });
      expect(await phone.next()).toEqual({ t: "pong" });
    }
    expect(lastSeen(path, id)).toBe(used);
    clock.advance(LAST_SEEN_WRITE_MS);
    phone.send({ t: "ping" });
    await phone.next();
    const written = clock.now();
    expect(lastSeen(path, id)).toBe(written);
    clock.advance(1000);
    phone.send({ t: "ping" });
    await phone.next();
    phone.socket.close();
    // Measured from its last use, not from the last time that was written.
    clock.advance(DEVICE_SESSION_TTL_MS - 1);
    expect(clock.now() - written).toBeGreaterThan(DEVICE_SESSION_TTL_MS);
    const { peer: last } = await hello(port, token);
    last.socket.close();
    clock.advance(DEVICE_SESSION_TTL_MS + 1);
    expect((await hello(port, token)).frame).toEqual(REFUSED);
  });

  it("write their last use when their last socket closes and when the engine closes, so a restart keeps it", async () => {
    const path = recordPath();
    const record = testRecord(path);
    const clock = manualClock();
    const server = await serve(record, { clock });
    const me = await owner(server.port);
    const pairing = await pair(server.port, (await makeCode(me)).code);
    const { id, token } = (pairing.frame as { device: { id: string; token: string } }).device;
    pairing.peer.socket.close();
    await pairing.peer.closed;
    const pairedAt = clock.now();
    const first = (await hello(server.port, token)).peer;
    const second = (await hello(server.port, token)).peer;
    clock.advance(10 * 60_000);
    expect(await untilPong(first)).toEqual([]);
    first.socket.close();
    await first.closed;
    // Another socket is still open: nothing is written yet.
    expect(await untilPong(me)).toEqual([]);
    expect(lastSeen(path, id)).toBe(pairedAt);
    second.socket.close();
    await vi.waitFor(() => expect(lastSeen(path, id)).toBe(clock.now()));

    const third = (await hello(server.port, token)).peer;
    clock.advance(10 * 60_000);
    expect(await untilPong(third)).toEqual([]);
    const used = clock.now();
    await server.close();
    expect(lastSeen(path, id)).toBe(used);

    const again = await serve(record, { clock });
    const listed = await ask(await owner(again.port), "read", "devices.list");
    expect(listed).toMatchObject({ value: [{ id, lastSeenAt: used }] });
  });

  it("a revoke closes the device's open sockets at once, and its token is refused after", async () => {
    const { port, me } = await setUp();
    const phone = await paired(port, (await makeCode(me)).code);
    const other = await paired(port, (await makeCode(me)).code);
    const first = (await hello(port, phone.token)).peer;
    const second = (await hello(port, phone.token)).peer;
    const others = (await hello(port, other.token)).peer;
    expect(await ask(me, "call", "device.revoke", { deviceId: phone.id })).toEqual({ value: null });
    for (const peer of [first, second]) {
      expect(await peer.next()).toEqual({ t: "refused", reason: "revoked" });
      expect(await peer.closed).toBe(1008);
    }
    expect((await hello(port, phone.token)).frame).toEqual(REFUSED);
    expect(await ask(me, "call", "device.revoke", { deviceId: phone.id })).toEqual({
      refused: "No such device.",
    });
    // A device may revoke itself: it is answered, then closed.
    expect(await ask(others, "call", "device.revoke", { deviceId: other.id })).toEqual({
      value: null,
    });
    expect(await others.next()).toEqual({ t: "refused", reason: "revoked" });
  });

  it("sharing off ends every device and code; with it off an unexpired token is refused, and a new code turns it on", async () => {
    const record = testRecord();
    const { port, me } = await setUp(record);
    const sharing = async () => {
      const peer = await owner(port);
      peer.send({ t: "follow", stream: "shell" });
      const frame = await peer.next();
      peer.socket.close();
      return frame.sharing;
    };
    expect(await sharing()).toEqual({ on: false, devices: 0 });
    const phone = await paired(port, (await makeCode(me)).code);
    const open = (await hello(port, phone.token)).peer;
    const waiting = await makeCode(me);
    expect(await sharing()).toEqual({ on: true, devices: 1 });
    expect(await ask(me, "call", "sharing.off")).toEqual({ value: null });
    expect(await open.next()).toEqual({ t: "refused", reason: "revoked" });
    expect((await pair(port, waiting.code)).frame).toEqual(REFUSED);
    expect((await hello(port, phone.token)).frame).toEqual(REFUSED);
    expect(await sharing()).toEqual({ on: false, devices: 0 });

    // A session left in the record while sharing is off is refused until sharing is on again.
    const kept = await paired(port, (await makeCode(me)).code);
    const rows = record.deviceRows();
    const row = rows.all()[0]!;
    rows.setSharing(false);
    rows.insert(row);
    const restarted = await serve(record, { clock: manualClock() });
    expect((await hello(restarted.port, kept.token)).frame).toEqual(REFUSED);
    await makeCode(await owner(restarted.port));
    expect((await hello(restarted.port, kept.token)).frame).toMatchObject({ t: "welcome" });
  });

  it("#4317: are listed with when each last sent anything but a ping", async () => {
    const { port, me, clock } = await setUp();
    const { id, token } = await paired(port, (await makeCode(me)).code);
    const activeAt = async () =>
      ((await ask(me, "read", "devices.list")) as { value: Frame[] }).value[0]?.activeAt;
    expect(await activeAt()).toBeUndefined();
    const { peer: phone } = await hello(port, token);
    const said = clock.now();
    clock.advance(60_000);
    phone.send({ t: "ping" });
    expect(await phone.next()).toEqual({ t: "pong" });
    expect(await activeAt()).toBe(said);
    clock.advance(60_000);
    await ask(phone, "read", "devices.list");
    expect(await activeAt()).toBe(clock.now());
    expect(((await ask(me, "read", "devices.list")) as { value: Frame[] }).value[0]?.id).toBe(id);
  });

  it("are listed with no token or hash, and renamed by a caller with manage", async () => {
    const { port, me } = await setUp();
    // Its pairing socket is still open.
    const phone = await paired(port, (await makeCode(me)).code, { name: "Phone" });
    expect(await ask(me, "call", "device.rename", { deviceId: phone.id, name: "a\nb" })).toEqual({
      refused: "That name can't be used.",
    });
    expect(await ask(me, "call", "device.rename", { deviceId: "nobody", name: "Tablet" })).toEqual({
      refused: "No such device.",
    });
    await ask(me, "call", "device.rename", { deviceId: phone.id, name: "Tablet" });
    const { value } = (await ask(me, "read", "devices.list")) as { value: Frame[] };
    expect(value).toEqual([
      {
        id: phone.id,
        name: "Tablet",
        createdAt: 0,
        lastSeenAt: 0,
        connected: true,
        mayMark: "alone",
      },
    ]);
  });
});

describe("a code's host", () => {
  const HOST = "engine.tailnet.example:8443";

  it("lets device sessions in by it, nothing else, and is forgotten when nothing uses it", async () => {
    const { port, me, clock } = await setUp();
    // Not answered before a code names it.
    await expect(connect(port, { host: HOST })).rejects.toThrow("403");
    const made = await makeCode(me, { host: "Engine.Tailnet.example:8443" });
    expect(made.host).toBe(HOST);
    const phone = await paired(port, made.code, { host: HOST });
    await expect(connect(port, { host: "other.example:8443" })).rejects.toThrow("403");
    expect((await hello(port, phone.token, HOST)).frame).toMatchObject({ t: "welcome" });
    // The owner is checked as before: its secret is not taken by a device's host.
    expect((await hello(port, SECRET, HOST)).frame).toEqual(REFUSED);
    // A code alone holds the host until it expires.
    const lone = await makeCode(me, { host: "lone.example" });
    expect(lone.host).toBe("lone.example");
    await connect(port, { host: "lone.example" });
    clock.advance(PAIR_CODE_TTL_MS);
    await expect(connect(port, { host: "lone.example" })).rejects.toThrow("403");
    await ask(me, "call", "device.revoke", { deviceId: phone.id });
    await expect(connect(port, { host: HOST })).rejects.toThrow("403");
  });

  it("binds its code and its session: each is refused, as a wrong credential is, through any other host", async () => {
    const { port, me } = await setUp();
    const loopback = `127.0.0.1:${port}`;
    const other = "other.example:8443";
    await makeCode(me, { host: other });
    const made = await makeCode(me, { host: HOST });
    // Through another host the code is refused and not used up.
    expect((await pair(port, made.code)).frame).toEqual(REFUSED);
    expect((await pair(port, made.code, { host: other })).frame).toEqual(REFUSED);
    const far = await paired(port, made.code, { host: HOST });
    for (const via of [loopback, other]) {
      expect((await hello(port, far.token, via)).frame).toEqual(REFUSED);
    }
    expect((await hello(port, far.token, HOST)).frame).toMatchObject({ t: "welcome" });
    // A code and a session with no host are for the owner's own hosts only.
    const near = await makeCode(me);
    expect((await pair(port, near.code, { host: HOST })).frame).toEqual(REFUSED);
    const local = await paired(port, near.code);
    expect((await hello(port, local.token, HOST)).frame).toEqual(REFUSED);
    expect((await hello(port, local.token, loopback)).frame).toMatchObject({ t: "welcome" });
  });

  it("is a host name or an address, with an optional port, and nothing else", async () => {
    const { me } = await setUp();
    for (const host of ["studio", "127.0.0.1:4100", "[2001:db8::1]:8443", "a-b.c.example"]) {
      expect(await makeCode(me, { host })).toMatchObject({ host });
    }
    // As a client sends it: lower case, and without the secure default port.
    expect(await makeCode(me, { host: "Box.Example:443" })).toMatchObject({ host: "box.example" });
    expect(await makeCode(me, { host: "[2001:db8::1]:443" })).toMatchObject({
      host: "[2001:db8::1]",
    });
    const bad = ["", "a b", "x:0", "x:65536", "http://x", "[::1", "x:1:2", "x/y", "-x", "1.2.3", 5];
    for (const host of bad) {
      expect(await ask(me, "call", "device.code.create", { host })).toEqual({
        refused: "The host is not a name or address with a port.",
      });
    }
  });
});

/** The owner's app says whether a device is theirs, for a mark with the `code` it shows. */
const markDevice = (peer: Peer, deviceId: string, ownerDevice: boolean, code?: string) =>
  ask(peer, "call", "device.owner.set", { deviceId, ownerDevice, ...(code && { code }) });
/** The code the device of `peer` is shown. */
const shownCode = async (peer: Peer) =>
  ((await peer.call("device.owner.ask")).value as { code: string }).code;

describe("the owner's devices", () => {
  it("#4146: an Owner role alone, a read-only phone and an expired pairing cannot approve mail", () => {
    const record = testRecord();
    narrowSession(record, ["read", "operate", "owner"]);
    narrowSession(record, ["read"]);
    const rows = record.deviceRows();
    const read = rows.all().find((row) => !row.scopes.includes("operate"))!.id;
    const other = rows.all().find((row) => row.id !== read)!.id;
    const clock = manualClock();
    const devices = createDevices({ rows, clock, ended: () => {}, sharingChanged: () => {} });
    onTestFinished(() => devices.close());
    expect(devices.ownerApproval(other)()).toBe(false);
    expect(devices.setOwnerDevice(read, true)).toBe(true);
    expect(devices.ownerApproval(read)()).toBe(false);
    expect(devices.setOwnerDevice(other, true)).toBe(true);
    const current = devices.ownerApproval(other);
    expect(current()).toBe(true);
    clock.jump(DEVICE_SESSION_TTL_MS + 1);
    expect(current()).toBe(false);
  });

  it("#3617: an existing pairing keeps its token and scopes through the upgrade and starts unmarked", async () => {
    const path = recordPath();
    const before = testRecord(path);
    const token = narrowSession(before, ["read", "operate"]);
    const id = before.deviceRows().all()[0]!.id;
    before.close();
    const raw = new DatabaseSync(path);
    try {
      recordAt(raw, 79);
      expect(
        raw
          .prepare("PRAGMA table_info(devices)")
          .all()
          .map((column) => column.name),
      ).not.toContain("owner_device");
    } finally {
      raw.close();
    }
    const { port, me, record } = await setUp(testRecord(path));
    expect(record.deviceRows().all()).toMatchObject([{ id, ownerDevice: false }]);
    expect(await ask(me, "read", "devices.list")).toEqual({
      value: [
        {
          id,
          name: "read operate",
          createdAt: 0,
          lastSeenAt: 0,
          connected: false,
          mayMark: "alone",
        },
      ],
    });
    const { peer, frame } = await hello(port, token);
    expect(frame).toMatchObject({ t: "welcome", scopes: ["read", "operate"] });
    expect(await markDevice(me, id, true, await shownCode(peer))).toEqual({ value: null });
    expect(await ask(peer, "read", "devices.list")).toEqual({ refused: "not allowed" });
    expect(await markDevice(peer, id, false)).toEqual({ refused: "not allowed" });
    expect((await hello(port, token)).frame).toMatchObject({ scopes: ["read", "operate"] });
  });

  it("#4146: only the owner on the engine's computer is told which devices they may say are theirs, and whether there is a team", async () => {
    const path = recordPath();
    const record = testRecord(path);
    const db = new DatabaseSync(path);
    onTestFinished(() => db.close());
    const phone = addDevice(record, db, null, ["read", "operate", "manage"]);
    addDevice(record, db, "sam", ["read", "operate"]);
    const { port } = await serve(record);
    const me = await owner(port);
    const { peer } = await hello(port, phone);
    const marks = async (from: Peer) => {
      const { value } = (await ask(from, "read", "devices.list")) as { value: Frame[] };
      return value.map((each) => each.mayMark).toSorted();
    };
    // Never one that belongs to someone else.
    expect(await marks(me)).toEqual(["alone", undefined]);
    expect(await marks(peer)).toEqual([undefined, undefined]);
    addPerson(db);
    expect(await marks(me)).toEqual(["team", undefined]);
  });

  it("#4146: an iPhone nobody marked is told apart by the name its app gives, or by its address for notifications", async () => {
    const { port, me } = await setUp();
    const pair = async (name: string) => paired(port, (await makeCode(me)).code, { name });
    const iphone = await pair("iPhone 17 Pro");
    const renamed = await pair("iPhone Air");
    await pair("Studio");
    const { peer } = await hello(port, renamed.token);
    await ask(peer, "call", "device.push.set", { address: "address-1" });
    await ask(me, "call", "device.rename", { deviceId: renamed.id, name: "Pocket" });
    const iphones = async (from: Peer) =>
      ((await ask(from, "read", "devices.list")) as { value: Frame[] }).value
        .filter((device) => device.iphone)
        .map((device) => device.name);
    expect(await iphones(me)).toEqual(["iPhone 17 Pro", "Pocket"]);
    expect(await iphones((await hello(port, iphone.token)).peer)).toEqual([]);
  });

  it("#7085: the owner is told of an iPhone also once it is marked as theirs and has another name, and no other device is", async () => {
    const { port, me } = await setUp();
    const pair = async (name: string) => paired(port, (await makeCode(me)).code, { name });
    const phone = await pair("iPhone Air");
    const mac = await pair("Studio");
    const { peer } = await hello(port, phone.token);
    await ask(peer, "call", "device.push.set", { address: "address-1" });
    await ask(peer, "call", "connection.understands", { markCode: true });
    const listed = async (from: Peer) =>
      ((await ask(from, "read", "devices.list")) as { value: Frame[] }).value;
    const code = await shownCode(peer);
    expect(await markDevice(me, phone.id, true, code)).toEqual({ value: null });
    await ask(me, "call", "device.rename", { deviceId: phone.id, name: "Kitchen" });
    const told = async (from: Peer, id: string) =>
      (await listed(from)).find((each) => each.id === id)!;
    const kitchen = await told(me, phone.id);
    expect(kitchen).toMatchObject({ name: "Kitchen", iphone: true, ownerDevice: true });
    expect(kitchen).not.toHaveProperty("markCode");
    expect(await told(me, mac.id)).not.toHaveProperty("iphone");
    const other = (await hello(port, mac.token)).peer;
    expect(await told(other, phone.id)).not.toHaveProperty("iphone");
  });

  it("#4146: the owner is told whether an iPhone's app can show a code, as it last said since the engine started", async () => {
    const record = testRecord();
    const first = await serve(record);
    const me = await owner(first.port);
    const pair = async (name: string) => paired(first.port, (await makeCode(me)).code, { name });
    const iphone = await pair("iPhone Air");
    await pair("iPhone 17 Pro");
    await pair("Studio");
    const told = async (from: Peer) =>
      Object.fromEntries(
        ((await ask(from, "read", "devices.list")) as { value: Frame[] }).value.map((device) => [
          device.name,
          device.markCode,
        ]),
      );
    const unsaid = { "iPhone Air": false, "iPhone 17 Pro": false, Studio: undefined };
    expect(await told(me)).toEqual(unsaid);
    const { peer } = await hello(first.port, iphone.token);
    expect(await ask(peer, "call", "connection.understands", { markCode: "yes" })).toEqual({
      refused: "Bad call.",
    });
    expect(await told(me)).toEqual(unsaid);
    expect(await ask(peer, "call", "connection.understands", { markCode: true })).toHaveProperty(
      "value",
    );
    // It speaks for itself alone, and only the owner is told.
    expect(await told(me)).toEqual({ ...unsaid, "iPhone Air": true });
    expect(await told(peer)).toEqual({
      "iPhone Air": undefined,
      "iPhone 17 Pro": undefined,
      Studio: undefined,
    });
    // Saying something else leaves it, and so does going away; saying no takes it back.
    await ask(peer, "call", "connection.understands", { computers: true });
    peer.socket.close();
    await peer.closed;
    expect(await told(me)).toEqual({ ...unsaid, "iPhone Air": true });
    const again = (await hello(first.port, iphone.token)).peer;
    await ask(again, "call", "connection.understands", { markCode: false });
    expect(await told(me)).toEqual(unsaid);
    await ask(again, "call", "connection.understands", { markCode: true });
    await first.close();
    const next = await serve(record);
    expect(await told(await owner(next.port))).toEqual(unsaid);
  });

  it("#4146: an iPhone marked before devices showed a code stays marked, and the owner takes it back without one", async () => {
    const path = recordPath();
    const record = testRecord(path);
    const first = await serve(record);
    const { id, token } = await paired(first.port, (await makeCode(await owner(first.port))).code, {
      name: "iPhone Air",
    });
    await first.close();
    // As an engine from before left it.
    const db = new DatabaseSync(path);
    db.prepare("UPDATE devices SET owner_device = 1 WHERE id = ?").run(id);
    db.close();
    const { port } = await serve(record);
    const me = await owner(port);
    const listed = async () =>
      ((await ask(me, "read", "devices.list")) as { value: Frame[] }).value[0]!;
    expect(await listed()).toMatchObject({ id, ownerDevice: true });
    expect(await listed()).not.toHaveProperty("mayMark");
    const { peer } = await hello(port, token);
    expect(await ask(peer, "call", "device.owner.get")).toEqual({ value: { mine: true } });
    expect(await markDevice(me, id, false)).toEqual({ value: null });
    expect(await listed()).toMatchObject({ id, mayMark: "alone", iphone: true });
    expect(await listed()).not.toHaveProperty("ownerDevice");
  });

  it("#3617: only the local owner can see or change the mark, even after a rename and restart", async () => {
    const record = testRecord();
    const clock = manualClock();
    const first = await serve(record, { clock });
    const me = await owner(first.port);
    const phone = await paired(first.port, (await makeCode(me)).code, { name: "Phone" });
    const device = (await hello(first.port, phone.token)).peer;
    expect(await markDevice(device, phone.id, true)).toEqual({ refused: "not allowed" });
    expect(
      await ask(device, "call", "device.owner.set", {
        deviceId: phone.id,
        ownerDevice: true,
        localOwner: true,
      }),
    ).toEqual({ refused: "not allowed" });
    expect(await markDevice(me, phone.id, true, await shownCode(device))).toEqual({
      value: null,
    });
    expect(
      await ask(device, "call", "device.rename", { deviceId: phone.id, name: "Renamed" }),
    ).toEqual({ value: null });
    const shown = {
      id: phone.id,
      name: "Renamed",
      createdAt: 0,
      lastSeenAt: 0,
      connected: true,
      activeAt: 0,
    };
    expect(await ask(device, "read", "devices.list", { localOwner: true })).toEqual({
      value: [shown],
    });
    expect(await ask(me, "read", "devices.list")).toEqual({
      value: [{ ...shown, ownerDevice: true }],
    });
    expect(await markDevice(device, phone.id, false)).toEqual({ refused: "not allowed" });
    expect(await ask(device, "call", "sharing.off")).toEqual({ refused: "not allowed" });
    await first.close();

    const next = await serve(record, { clock });
    const again = await owner(next.port);
    expect((await hello(next.port, phone.token)).frame).toMatchObject({ scopes: DEVICE_SCOPES });
    expect(await ask(again, "read", "devices.list")).toEqual({
      value: [{ ...shown, ownerDevice: true }],
    });
    expect(await markDevice(again, phone.id, false)).toEqual({ value: null });
    expect(record.deviceRows().all()).toMatchObject([{ id: phone.id, ownerDevice: false }]);
    expect(await ask(again, "read", "devices.list")).toEqual({
      value: [{ ...shown, mayMark: "alone" }],
    });
    expect((await hello(next.port, phone.token)).frame).toMatchObject({ scopes: DEVICE_SCOPES });
  });

  it("#3617: an owner credential through a custom host cannot set or read the mark", async () => {
    const record = testRecord();
    const token = narrowSession(record, ["read"]);
    const id = record.deviceRows().all()[0]!.id;
    record.markDevice(id, true);
    const host = "engine.example.com";
    const { port } = await serve(record, { clock: manualClock(), allowedHosts: [host] });
    const { peer, frame } = await hello(port, SECRET, host);
    expect(frame).toMatchObject({ t: "welcome", scopes: expect.arrayContaining(["owner"]) });
    expect(await markDevice(peer, id, false)).toEqual({ refused: "not allowed" });
    expect((await hello(port, token, host)).frame).toMatchObject({ scopes: ["read"] });
    expect(await ask(peer, "read", "devices.list")).toEqual({
      value: [{ id, name: "read", createdAt: 0, lastSeenAt: 0, connected: true, activeAt: 0 }],
    });
    expect(record.deviceRows().all()).toMatchObject([{ id, ownerDevice: true }]);
  });

  it("#3617: a listener on all addresses cannot mark a phone even with a loopback host", async () => {
    const record = testRecord();
    narrowSession(record, ["read", "operate"]);
    const id = record.deviceRows().all()[0]!.id;
    record.markDevice(id, true);
    const ownerSecret = SECRET + randomBytes(32).toString("base64url");
    const server = await serve(record, { clock: manualClock(), host: "0.0.0.0", ownerSecret });
    const { peer, frame } = await hello(server.port, ownerSecret);
    expect(frame).toMatchObject({ t: "welcome", scopes: expect.arrayContaining(["owner"]) });
    expect(await markDevice(peer, id, false)).toEqual({ refused: "not allowed" });
    expect(await ask(peer, "read", "devices.list")).toEqual({
      value: [{ id, name: "read operate", createdAt: 0, lastSeenAt: 0, connected: false }],
    });
    expect(record.deviceRows().all()).toMatchObject([{ id, ownerDevice: true }]);
  });

  it("#3617: a second hello cannot turn a paired socket into the owner", async () => {
    const { port, me, record } = await setUp();
    const { peer, frame } = await pair(port, (await makeCode(me)).code);
    const { id } = (frame as { device: { id: string } }).device;
    expect(await markDevice(me, id, true, await shownCode(peer))).toEqual({ value: null });
    // A read already on the socket is answered before the refusal, without the mark.
    const stream = (peer.socket as unknown as { _socket: Socket })._socket;
    stream.cork();
    peer.send({ t: "read", id: "list", kind: "devices.list", payload: {} });
    peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: SECRET });
    stream.uncork();
    const list = await peer.next();
    expect(list).toMatchObject({ t: "answer", id: "list", ok: true, value: [{ id }] });
    expect((list.value as Frame[])[0]).not.toHaveProperty("ownerDevice");
    expect(await peer.next()).toEqual({ t: "refused", reason: "malformed" });
    await peer.closed;
    expect(record.deviceRows().all()).toMatchObject([{ id, ownerDevice: true }]);
  });

  it("#3617: a mark needs a live device, an explicit choice and no extra claims", async () => {
    const record = testRecord();
    narrowSession(record, ["work"]);
    const machine = record.deviceRows().all()[0]!;
    const { port, me } = await setUp(record);
    expect(await markDevice(me, machine.id, true, "ABCDEFGH")).toEqual({
      refused: "No such device.",
    });
    const { id } = await paired(port, (await makeCode(me)).code);
    expect(await markDevice(me, "missing", true, "ABCDEFGH")).toEqual({
      refused: "No such device.",
    });
    for (const fields of [
      {},
      { ownerDevice: 1 },
      { ownerDevice: "true" },
      { ownerDevice: true },
      { ownerDevice: true, scopes: ["owner"] },
    ]) {
      expect(await ask(me, "call", "device.owner.set", { deviceId: id, ...fields })).toHaveProperty(
        "refused",
      );
    }
    expect(
      record
        .deviceRows()
        .all()
        .every((row) => !row.ownerDevice),
    ).toBe(true);
  });

  it("#3617: revocation, expiry and sharing off erase the mark and pairing again never inherits it", async () => {
    const { record, me, clock, port } = await setUp();
    const add = async () => {
      const { peer, frame } = await pair(port, (await makeCode(me)).code, { name: "Phone" });
      const { id } = (frame as { device: { id: string } }).device;
      expect(record.deviceRows().all()).toMatchObject([{ id, ownerDevice: false }]);
      expect(await markDevice(me, id, true, await shownCode(peer))).toEqual({ value: null });
      return id;
    };
    const revoked = await add();
    await ask(me, "call", "device.revoke", { deviceId: revoked });
    expect(record.deviceRows().all()).toEqual([]);
    // Marked in the record: a phone that asks for its code has used its session.
    const { id: expired } = await paired(port, (await makeCode(me)).code, { name: "Phone" });
    record.markDevice(expired, true);
    expect(record.deviceRows().all()).toMatchObject([{ id: expired, ownerDevice: true }]);
    expect(expired).not.toBe(revoked);
    // The owner's choice does not claim the session or count as the phone's use.
    clock.jump(UNCLAIMED_SESSION_MS + 1);
    expect(await markDevice(me, expired, true, "ABCDEFGH")).toEqual({ refused: "No such device." });
    expect(record.deviceRows().all()).toEqual([]);
    await add();
    await ask(me, "call", "sharing.off");
    expect(record.deviceRows().all()).toEqual([]);
  });
});

describe("migration 13", () => {
  it("adds the device sessions to a record that holds bots, tasks and turns, and changes nothing else", () => {
    const path = recordPath();
    const record = testRecord(path);
    const taskId = taskIdOf(createTask(record));
    sendMessage(record, taskId, "send-1");
    record.close();
    const tables = ["bots", "tasks", "messages", "turns", "events", "receipts"];
    const db = new DatabaseSync(path);
    db.exec("UPDATE meta SET value = '11' WHERE key = 'schema_version'");
    const read = (from: DatabaseSync) =>
      Object.fromEntries(
        tables.map((table) => [table, from.prepare(`SELECT * FROM ${table}`).all()]),
      );
    // A record from before the client's mark has none: the column comes back at its default. Nor
    // was it kept then whether carried words are known to be one person's.
    db.exec("UPDATE messages SET by_client = 0, command_id = NULL, unproven = NULL");
    const before = read(db);
    // The later migrations' columns of the devices' table go with it.
    db.exec(`${BEFORE_MESSAGE_FILES} DROP TABLE devices;`);
    db.close();
    expect(before.turns).toHaveLength(1);

    testRecord(path).close();
    const after = new DatabaseSync(path, { readOnly: true });
    onTestFinished(() => after.close());
    expect(read(after)).toEqual(before);
    expect(after.prepare("SELECT * FROM devices").all()).toEqual([]);
    const version = after.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get();
    expect(Number(version?.value)).toBe(SCHEMA_VERSION);
  });
});

/** The kinds of the frames a peer gets before the answer to a ping it sends now. */
async function untilPong(peer: Peer): Promise<unknown[]> {
  peer.send({ t: "ping" });
  const kinds: unknown[] = [];
  for (let frame = await peer.next(); frame.t !== "pong"; frame = await peer.next()) {
    kinds.push(frame.t === "shell" ? frame.sharing : frame.t);
  }
  return kinds;
}

describe("a session's end", () => {
  it("comes a few minutes after pairing to a session no device took up: its welcome was lost", async () => {
    const { port, me, clock } = await setUp();
    const lost = await pair(port, (await makeCode(me)).code);
    const { token } = (lost.frame as { device: { token: string } }).device;
    const pinged = await pair(port, (await makeCode(me)).code);
    expect(await untilPong(pinged.peer)).toEqual([]);
    const said = await paired(port, (await makeCode(me)).code, { name: "Said hello" });
    (await hello(port, said.token)).peer.socket.close();
    clock.advance(UNCLAIMED_SESSION_MS);
    expect(await ask(me, "read", "devices.list")).toMatchObject({ value: [{}, {}, {}] });
    clock.advance(1);
    expect(await lost.peer.next()).toEqual({ t: "refused", reason: "revoked" });
    expect((await hello(port, token)).frame).toEqual(REFUSED);
    const { value } = (await ask(me, "read", "devices.list")) as { value: Frame[] };
    expect(value.map((each) => each.name)).toEqual(["Ada's phone", "Said hello"]);
  });

  it("comes at its time: an idle open socket is closed with revoked, and nothing more reaches it", async () => {
    const { port, me, clock, record } = await setUp();
    const { token } = await paired(port, (await makeCode(me)).code);
    const { peer: phone } = await hello(port, token);
    phone.send({ t: "follow", stream: "shell" });
    expect(await phone.next()).toMatchObject({ t: "shell" });
    clock.advance(DEVICE_SESSION_TTL_MS + 1);
    expect(await phone.next()).toEqual({ t: "refused", reason: "revoked" });
    expect(await phone.closed).toBe(1008);
    const seen = phone.texts.length;
    createTask(record, "after-end");
    expect(await ask(me, "read", "devices.list")).toEqual({ value: [] });
    expect(phone.texts).toHaveLength(seen);
  });

  it("is moved by a frame before it: a ping at 30 days less a second keeps the session", async () => {
    const { port, me, clock } = await setUp();
    const { token } = await paired(port, (await makeCode(me)).code);
    const { peer: phone } = await hello(port, token);
    clock.advance(DEVICE_SESSION_TTL_MS - 1000);
    expect(await untilPong(phone)).toEqual([]);
    clock.advance(1001);
    expect(await untilPong(phone)).toEqual([]);
    expect(await makeCode(phone)).toMatchObject({ host: `127.0.0.1:${port}` });
  });

  it("is served nothing once past its time, even before anything ends it", async () => {
    const { port, me, clock } = await setUp();
    const { token } = await paired(port, (await makeCode(me)).code);
    const { peer: phone } = await hello(port, token);
    // Moved past its time without the timers running: the frame itself ends it.
    clock.jump(DEVICE_SESSION_TTL_MS + 1);
    phone.send({ t: "call", id: "late", kind: "device.code.create", payload: {} });
    expect(await phone.next()).toEqual({ t: "refused", reason: "revoked" });
    expect(await phone.closed).toBe(1008);
  });

  it("sharing off closes a socket whose session has already gone by", async () => {
    const { port, me, clock } = await setUp();
    const { token } = await paired(port, (await makeCode(me)).code);
    const { peer: phone } = await hello(port, token);
    clock.advance(DEVICE_SESSION_TTL_MS + 1);
    await ask(me, "read", "devices.list");
    await ask(me, "call", "sharing.off");
    expect(phone.texts.map((text) => JSON.parse(text) as Frame)).toContainEqual({
      t: "refused",
      reason: "revoked",
    });
    expect(await phone.closed).toBe(1008);
  });

  it("tells the shell, and the shell is sent again only when sharing changed", async () => {
    const { port, me, clock } = await setUp();
    const watcher = await owner(port);
    watcher.send({ t: "follow", stream: "shell" });
    expect(await watcher.next()).toMatchObject({ sharing: { on: false, devices: 0 } });
    const first = await makeCode(me);
    expect(await untilPong(watcher)).toEqual([{ on: true, devices: 0 }]);
    await makeCode(me);
    expect(await untilPong(watcher)).toEqual([]);
    clock.advance(PAIR_CODE_TTL_MS);
    expect(await untilPong(watcher)).toEqual([]);
    const fresh = await makeCode(me);
    expect(first.code).not.toBe(fresh.code);
    const { token } = await paired(port, fresh.code);
    // The notice of the pairing, then the shell's new count.
    expect(await untilPong(watcher)).toEqual(["device.paired", { on: true, devices: 1 }]);
    await hello(port, token);
    clock.advance(DEVICE_SESSION_TTL_MS + 1);
    expect(await untilPong(watcher)).toEqual([{ on: true, devices: 0 }]);
  });
});

/** An engine served with a tunnel whose host is `host()`, looked up as each code is made. */
async function withTunnel(host: () => string | undefined | Promise<string | undefined>) {
  const record = testRecord();
  const shell = { on: false, available: true, looking: false, working: false, command: "" };
  const server = await serve(record, {
    clock: manualClock(),
    tunnel: {
      shell: () => shell,
      deviceShell: () => ({ on: false, available: true }),
      subscribe: () => () => {},
      followed() {},
      host: () => "engine.tailnet.example",
      freshHost: async () => host(),
    },
  });
  return { port: server.port, me: await owner(server.port) };
}

describe("a phone's code asked for on the engine's own computer", () => {
  const NONE = "No phone can reach this computer yet.";

  it("#4124: names the tunnel's host once it serves the engine, and is refused before", async () => {
    let host: string | undefined;
    const { port, me } = await withTunnel(() => host);
    const app = await paired(port, (await makeCode(me)).code, { name: "Studio Mac" });
    const { peer, frame } = await hello(port, app.token);
    expect(frame).toMatchObject({ t: "welcome", phoneCodes: true });
    const phone = { phone: true };
    expect(await ask(peer, "call", "device.code.create", phone)).toEqual({ refused: NONE });
    host = "engine.tailnet.example";
    expect(await ask(peer, "call", "device.code.create", phone)).toMatchObject({ value: { host } });
    // Asked for without it, a code is for the host the device came in by, as ever.
    expect(await makeCode(peer)).toMatchObject({ host: `127.0.0.1:${port}` });
    // It goes with nothing else, and makes no work code.
    for (const [kind, payload] of [
      ["device.code.create", { phone: true, host }],
      ["device.code.create", { phone: "yes" }],
      ["machine.code.create", phone],
    ] as const)
      expect(await ask(peer, "call", kind, payload)).toEqual({
        refused: "Only a host may be given.",
      });
  });

  it("#4124: a device in by another host is told of no such codes, and gets one for its own host alone", async () => {
    const host = "engine.tailnet.example";
    const { port, me } = await withTunnel(() => "other.tailnet.example");
    const far = await paired(port, (await makeCode(me, { host })).code, { host });
    const { peer, frame } = await hello(port, far.token, host);
    expect(frame).toMatchObject({ t: "welcome" });
    expect(frame).not.toHaveProperty("phoneCodes");
    expect(await ask(peer, "call", "device.code.create", { phone: true })).toMatchObject({
      value: { host },
    });
  });

  it("#4124: the owner and a device that may not manage are told of no such codes", async () => {
    const record = testRecord();
    const reader = narrowSession(record, ["read"]);
    const { port } = await setUp(record);
    expect((await hello(port, reader)).frame).not.toHaveProperty("phoneCodes");
    expect((await hello(port, SECRET)).frame).not.toHaveProperty("phoneCodes");
  });

  it("#4124: a device removed while the host was looked up gets no code, and none is made", async () => {
    let looked!: () => void;
    let found!: (host: string) => void;
    const looking = new Promise<void>((resolve) => (looked = resolve));
    const answer = new Promise<string>((resolve) => (found = resolve));
    const { port, me } = await withTunnel(() => (looked(), answer));
    const app = await paired(port, (await makeCode(me, { host: null })).code);
    const { peer } = await hello(port, app.token);
    peer.send({ t: "call", id: "late", kind: "device.code.create", payload: { phone: true } });
    await looking;
    await ask(me, "call", "device.revoke", { deviceId: app.id });
    // As many codes as may be alive: one more would push out the oldest.
    const oldest = await makeCode(me, { host: null });
    for (let more = 1; more < MAX_LIVE_CODES; more++) await makeCode(me, { host: null });
    found("engine.tailnet.example");
    await peer.closed;
    // The late ask is over by the time the engine answers another.
    await ask(me, "read", "devices.list");
    expect(peer.texts.join("\n")).not.toContain('"code"');
    await paired(port, oldest.code);
  });
});

/** The `device.paired` frames a peer gets before the answer to a ping it sends now. */
async function noticesUntilPong(peer: Peer): Promise<Frame[]> {
  peer.send({ t: "ping" });
  const notices: Frame[] = [];
  for (let frame = await peer.next(); frame.t !== "pong"; frame = await peer.next()) {
    if (frame.t === "device.paired") notices.push(frame);
  }
  return notices;
}

/** A peer that follows the shell, once its first shell has come. */
async function following(peer: Peer): Promise<Peer> {
  peer.send({ t: "follow", stream: "shell" });
  while ((await peer.next()).t !== "shell");
  return peer;
}

/**
 * A session the record holds with only `scopes`, as a device given fewer would have it, and its
 * token. The record must be served after, as a start reads the sessions.
 */
function narrowSession(record: EngineRecord, scopes: Scope[]): string {
  const token = randomBytes(32).toString("base64url");
  const rows = record.deviceRows();
  rows.setSharing(true);
  rows.insert({
    id: randomUUID(),
    name: scopes.join(" "),
    scopes,
    tokenHash: createHash("sha256").update(token).digest("hex"),
    host: null,
    createdAt: 0,
    lastSeenAt: 0,
    claimed: true,
    pushAddress: null,
    pushChoices: null,
    pushKey: null,
  });
  return token;
}

describe("device.paired", () => {
  it("goes to the owner and every manage device that follows the shell, never a narrower one or the device that paired", async () => {
    const record = testRecord();
    const readOnly = narrowSession(record, ["read"]);
    const operateOnly = narrowSession(record, ["read", "operate"]);
    const { port, me } = await setUp(record);
    await following(me);
    const manager = await paired(port, (await makeCode(me)).code, { name: "Tablet" });
    const tablet = await following((await hello(port, manager.token)).peer);
    const reader = await hello(port, readOnly);
    expect(reader.frame).toMatchObject({ t: "welcome", scopes: ["read"] });
    const narrow = [await following(reader.peer)];
    const operator = await hello(port, operateOnly);
    expect(operator.frame).toMatchObject({ t: "welcome", scopes: ["read", "operate"] });
    narrow.push(await following(operator.peer));
    // The owner's socket that follows nothing is told nothing.
    const quiet = await owner(port);

    const made = await makeCode(me);
    const { peer: phone, frame } = await pair(port, made.code, { name: "Ada's phone" });
    const { id } = (frame as { device: { id: string } }).device;
    const notice = {
      t: "device.paired",
      codeId: made.codeId,
      deviceId: id,
      name: "Ada's phone",
      pairedAt: 0,
    };
    expect(await noticesUntilPong(me)).toEqual([notice]);
    expect(await noticesUntilPong(tablet)).toEqual([notice]);
    for (const peer of [...narrow, quiet, phone]) expect(await noticesUntilPong(peer)).toEqual([]);
    // The list says the same, for a client that was not there.
    const { value } = (await ask(me, "read", "devices.list")) as { value: Frame[] };
    expect(value).toContainEqual(
      expect.objectContaining({ id, name: "Ada's phone", createdAt: 0 }),
    );
  });

  it("names each code by its own id, and carries the code in no field and no log line", async () => {
    const logged: string[] = [];
    onTestFinished(() => void vi.restoreAllMocks());
    for (const method of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, method).mockImplementation((...args) => void logged.push(args.join(" ")));
    }
    const { port, me, clock } = await setUp();
    await following(me);
    const first = await makeCode(me);
    const second = await makeCode(me);
    expect(first.codeId).not.toBe(second.codeId);
    clock.advance(1000);
    const later = await paired(port, second.code, { name: "Second" });
    const earlier = await paired(port, first.code, { name: "First" });
    const notices = await noticesUntilPong(me);
    expect(notices).toEqual([
      {
        t: "device.paired",
        codeId: second.codeId,
        deviceId: later.id,
        name: "Second",
        pairedAt: 1000,
      },
      {
        t: "device.paired",
        codeId: first.codeId,
        deviceId: earlier.id,
        name: "First",
        pairedAt: 1000,
      },
    ]);
    const told = me.texts.filter((text) => text.includes('"device.paired"'));
    expect(told).toHaveLength(2);
    for (const { code } of [first, second]) {
      for (const text of told) expect(text).not.toContain(code);
      expect(logged.join("\n")).not.toContain(code);
    }
  });

  it("is the same for a code redeemed through a host the code names, as the tunnel's", async () => {
    const host = "engine.tailnet.example:8443";
    const { port, me } = await setUp();
    await following(me);
    const made = await makeCode(me, { host });
    const far = await paired(port, made.code, { host, name: "Far" });
    expect(await noticesUntilPong(me)).toEqual([
      { t: "device.paired", codeId: made.codeId, deviceId: far.id, name: "Far", pairedAt: 0 },
    ]);
    // A device in by that host that follows the shell is told of the next, which it let in.
    const watcher = await following((await hello(port, far.token, host)).peer);
    const next = await ask(watcher, "call", "device.code.create");
    const { code, codeId } = (next as { value: { code: string; codeId: string } }).value;
    expect(codeId).toMatch(CODE_ID);
    const near = await paired(port, code, { host, name: "Near" });
    const notice = { t: "device.paired", codeId, deviceId: near.id, name: "Near", pairedAt: 0 };
    expect(await noticesUntilPong(watcher)).toEqual([notice]);
    expect(await noticesUntilPong(me)).toEqual([notice]);
  });
});

async function grantPeers() {
  const { port, me, record } = await setUp();
  const send = async (who: Peer, id: string, kind: string, payload: Frame) => {
    who.send({ t: "command", id, kind, payload });
    return who.next();
  };
  const botId = "bot-1";
  const { account, connectionId } = testConnection(record);
  const { peer, frame } = await pair(port, (await makeCode(me)).code);
  const grant = (id: string, mode: string, reviewed = record.shell().sequence, target = botId) =>
    send(me, id, "grant.set", { connectionId, botId: target, capability: "read", mode, reviewed });
  const settings = (id: string) => send(peer, id, "settings.set", { turnLimitMinutes: 50 });
  return { me, peer, frame, account, connectionId, record, grant, send, settings };
}

it("#3616: another command's receipt cannot report a successful revocation", async () => {
  const { grant, settings, record } = await grantPeers();
  expect(await grant("allow", "allow")).toMatchObject({ ok: true });
  expect(await settings("taken")).toMatchObject({ ok: true });
  expect(await grant("taken", "off")).toMatchObject({ ok: false, reason: "Command id conflict." });
  expect(record.shell().connections?.[0]?.grants).toHaveLength(1);
  expect(await grant("revoke", "off")).toMatchObject({ ok: true });
  expect(record.shell().connections?.[0]?.grants).toEqual([]);
});

it("#3616: a paired manager cannot recover a grant refusal through another command", async () => {
  const { grant, settings } = await grantPeers();
  const refused = await grant("taken", "bad");
  expect(refused.ok).toBe(false);
  const collision = await settings("taken");
  expect(collision.reason).not.toBe(refused.reason);
  expect(collision).toMatchObject({ ok: false, reason: "Command id conflict." });
});

it("#3616: no grant can start while the owner's removal is pending", async () => {
  const { grant, me, record, send } = await grantPeers();
  expect(await send(me, "remove", "bot.remove", { botId: "bot-1" })).toMatchObject({ ok: true });
  expect(await grant("late", "allow")).toMatchObject({ ok: false });
  expect(record.shell().connections?.[0]?.grants).toEqual([]);
});

it("#3616: a paired manager cannot recover the account id through a creation receipt", async () => {
  const { settings } = await grantPeers();
  expect(await settings("add")).toMatchObject({ ok: false, reason: "Command id conflict." });
});

it("#3616: saving the same agent cannot invalidate a revocation the owner already reviewed", async () => {
  const { grant, record, peer, send } = await grantPeers();
  expect(await grant("allow", "allow")).toMatchObject({ ok: true });
  const reviewed = record.shell().sequence;
  const saved = await send(peer, "same", "bot.update", { botId: "bot-1", agent: "codex" });
  expect(saved.ok).toBe(true);
  expect((await grant("off", "off", reviewed)).ok).toBe(true);
  expect(record.shell().connections?.[0]?.grants).toEqual([]);
});

async function removeMaple(allow: boolean, ownerRemoves = false) {
  const f = await grantPeers();
  const { record, send, me, peer, connectionId, grant } = f;
  const worker = record.startWorker({
    handlers: botEffectHandlers(record, tempDir("account-bots-")),
  });
  const botId = "maple";
  const create = { name: "Maple", job: "Files notes", agent: "codex" };
  expect((await send(me, "create", "bot.create", create)).ok).toBe(true);
  await worker.drain();
  expect((await grant("keep", "allow")).ok).toBe(true);
  const set = await grant("set", allow ? "allow" : "off", record.shell().sequence, botId);
  expect(set.ok).toBe(true);
  const reviewed = record.shell().sequence;
  const who = ownerRemoves ? me : peer;
  expect((await send(who, "remove", "bot.remove", { botId, removedBy: "spoof" })).ok).toBe(true);
  const answer = who.texts.at(-1);
  await worker.drain();
  expect(record.view((s) => s.bot(botId)?.status)).toBe("removed");
  const kept = [{ botId: "bot-1", capability: "read", mode: "allow" }];
  expect(record.shell().connections).toEqual([
    { ...f.account, id: connectionId, confirmed: false, grants: kept },
  ]);
  return { ...f, worker, botId, reviewed, answer, kept };
}

it("#3616: a manager gets the same removal bytes with and without grants", async () => {
  const granted = await removeMaple(true);
  const off = await removeMaple(false);
  expect(granted.answer).toContain('"ok":true');
  expect(granted.answer).toBe(off.answer);
});

for (const by of ["manager", "owner"]) {
  it(`#3616: restoration by the ${by} leaves every grant off even after a late write`, async () => {
    const { record, worker, me, peer, send, botId, reviewed, grant, kept } =
      await removeMaple(true);
    expect((await send(by === "owner" ? me : peer, "restore", "bot.restore", { botId })).ok).toBe(
      true,
    );
    await worker.drain();
    expect(record.view((s) => s.bot(botId)?.status)).toBe("ready");
    expect((await grant("late", "allow", reviewed, botId)).ok).toBe(false);
    expect(record.shell().connections?.[0]?.grants).toEqual(kept);
  });

  it(`#3616: only the owner sees a removal by the ${by} in account history`, async () => {
    const { me, peer, frame, botId, connectionId } = await removeMaple(true, by === "owner");
    const removedBy = by === "owner" ? "owner" : (frame.device as Frame).id;
    expect(await ask(peer, "read", "connection.log", { connectionId })).toEqual({
      refused: "not allowed",
    });
    expect(await ask(me, "read", "connection.log", { connectionId })).toMatchObject({
      value: { entries: [{ botId, capability: "bot.remove", outcome: "ok", removedBy }] },
    });
  });
}

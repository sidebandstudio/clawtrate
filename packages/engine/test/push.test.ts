// Notifications to a closed phone: the push address a device keeps with its choices, the five kinds
// sent to a stand-in sender, and the ping that ends a socket that stopped answering.
import { createECDH, randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { createServer as createTcpServer, type Socket } from "node:net";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ScriptedAgent, type AgentAdapter, type ScriptStep } from "@clawtrate/agents";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { WebSocket } from "ws";
import { tempDir } from "../../../test/temp-dir.ts";
import {
  ENGINE_PROTOCOL,
  PING_INTERVAL_MS,
  PUSH_ADDRESS_MAX_CHARS,
  PUSH_BODY_MAX_BYTES,
  PUSH_CHOICES_MAX,
  PUSH_FAILED_LINE,
  PUSH_MAX_IN_FLIGHT,
  PUSH_RETRY_MS,
  PUSH_URL_UNUSABLE_LINE,
  pushBody,
  pushUrlFrom,
  startEngine,
  type EngineRecord,
} from "../src/index.ts";
import {
  answerableApproval,
  botCodeOf,
  createPushNotifier,
  pushAllowed,
  pushKindOf,
  pushUrlAllowed,
} from "../src/devices/push.ts";
import {
  BRIEF_MAX_BYTES,
  BRIEF_MAX_CHARS,
  briefOf,
  pushKeyFrom,
  sealBrief,
  type PushKey,
} from "../src/devices/brief.ts";
import type { From } from "../src/turns/speaker.ts";
import type { StateView, StoredEvent } from "../src/types.ts";
import { appSetUp } from "./app-record.ts";
import { BOT_CODE_EXAMPLE } from "./bot-code-example.ts";
import { addDevice, addPerson, BEFORE_PUSH_KEY, recordPath, testRecord } from "./helpers.ts";
import { openBrief } from "./open-brief.ts";
import { standInSender, type StandInSender } from "./push-sender.ts";
import {
  connect,
  freePort,
  manualClock,
  markOwn,
  owner,
  SECRET,
  serve,
  type Frame,
  type Peer,
} from "./socket.ts";

const ADDRESS = "sealed-push-address-7f3a9c";
const NO_DEVICE = "Only a paired device can keep a push address.";
const BAD_ADDRESS = "That push address can't be used.";
const BAD_CHOICES = "Those notification choices can't be used.";
const BAD_KEY = "That notification key can't be used.";

/** A phone's key pair for its briefs, made for the test: the key it gives, and what opens a brief. */
function phoneKey(): { key: PushKey; open(sealed: string, compressed?: boolean): string } {
  const own = createECDH("prime256v1");
  own.generateKeys();
  const auth = randomBytes(16);
  return {
    key: { p256dh: own.getPublicKey().toString("base64url"), auth: auth.toString("base64url") },
    open: (sealed, compressed) => openBrief(sealed, own.getPrivateKey(), auth, compressed),
  };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/** Long enough for a send that was going to happen to have come. */
const settle = () => sleep(150);

let ids = 0;

async function until(peer: Peer, match: (frame: Frame) => boolean): Promise<Frame> {
  for (;;) {
    const frame = await peer.next();
    if (match(frame)) return frame;
  }
}

async function ask(peer: Peer, t: "call" | "read", kind: string, payload: Frame = {}) {
  const id = `ask-${++ids}`;
  peer.send({ t, id, kind, payload });
  const frame = await until(peer, (each) => each.t === "answer" && each.id === id);
  return frame.ok === true ? { value: frame.value } : { refused: frame.reason };
}

async function command(peer: Peer, kind: string, payload: Frame): Promise<Frame> {
  const id = `c-${++ids}`;
  peer.send({ t: "command", id, kind, payload });
  const result = await until(peer, (frame) => frame.t === "result" && frame.id === id);
  expect(result).toMatchObject({ ok: true });
  return result;
}

/** A device paired through the owner's code, its socket open. */
async function pairDevice(port: number, me: Peer, name = "Phone") {
  const made = await ask(me, "call", "device.code.create");
  const { code } = (made as { value: { code: string } }).value;
  const peer = await connect(port);
  peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, pair: { code, name } });
  const welcome = await peer.next();
  const says = { pushKinds: true, pushOffUntil: true, pushBotCode: true, routineRestore: true };
  expect(welcome).toMatchObject({ t: "welcome", ...says });
  return { peer, ...(welcome as { device: { id: string; token: string } }).device };
}

/** Closes the device's socket and waits until the engine no longer counts it connected. */
async function closeDevice(me: Peer, device: { peer: Peer; id: string }) {
  device.peer.socket.close();
  await device.peer.closed;
  for (;;) {
    const listed = await ask(me, "read", "devices.list");
    const devices = (listed as { value: { id: string; connected: boolean }[] }).value;
    if (!devices.some((each) => each.id === device.id && each.connected)) return;
    await sleep(5);
  }
}

/** Ends the interval the devices went quiet in, then the one they don't answer: they are cut. */
async function cutOff(me: Peer, clock: ReturnType<typeof manualClock>, ...cut: string[]) {
  for (let pings = 0; pings < 2; pings += 1) {
    const pinged = new Promise((resolve) => me.socket.once("ping", resolve));
    clock.advance(PING_INTERVAL_MS);
    await pinged;
    await ask(me, "read", "devices.list");
  }
  const { value } = (await ask(me, "read", "devices.list")) as {
    value: { id: string; connected: boolean }[];
  };
  for (const id of cut) expect(value.find((each) => each.id === id)?.connected).toBe(false);
}

/** A device that keeps `address`, with `choices`, and has no socket open. */
async function closedDevice(port: number, me: Peer, address = ADDRESS, choices: Frame = {}) {
  const device = await pairDevice(port, me);
  if (choices.widgets) await markOwn(me, device.peer, device.id);
  expect(await ask(device.peer, "call", "device.push.set", { address, ...choices })).toEqual({
    value: null,
  });
  await closeDevice(me, device);
  return device;
}

describe("a device's push address", () => {
  async function setUp(record: EngineRecord = testRecord()) {
    const clock = manualClock();
    const server = await serve(record, { clock });
    return { record, clock, port: server.port, me: await owner(server.port) };
  }

  it("is set and cleared by the device's own socket alone, and refused for the owner's", async () => {
    const path = recordPath();
    const record = testRecord(path);
    const rows = record.deviceRows();
    const setPush = vi.fn(rows.setPush);
    vi.spyOn(record, "deviceRows").mockReturnValue({ ...rows, setPush });
    const { port, me } = await setUp(record);
    expect(await ask(me, "call", "device.push.set", { address: ADDRESS })).toEqual({
      refused: NO_DEVICE,
    });
    expect(await ask(me, "call", "device.push.clear")).toEqual({ refused: NO_DEVICE });
    const device = await pairDevice(port, me);
    const kept = () => {
      const db = new DatabaseSync(path, { readOnly: true });
      try {
        return db.prepare("SELECT push_address FROM devices WHERE id = ?").get(device.id);
      } finally {
        db.close();
      }
    };
    expect(kept()).toEqual({ push_address: null });
    expect(await ask(device.peer, "call", "device.push.set", { address: ADDRESS })).toEqual({
      value: null,
    });
    expect(kept()).toEqual({ push_address: ADDRESS });
    // The same address again writes nothing.
    expect(await ask(device.peer, "call", "device.push.set", { address: ADDRESS })).toEqual({
      value: null,
    });
    expect(setPush).toHaveBeenCalledTimes(1);
    expect(await ask(device.peer, "call", "device.push.clear")).toEqual({ value: null });
    expect(kept()).toEqual({ push_address: null });
    expect(await ask(device.peer, "call", "device.push.clear")).toEqual({ value: null });
    expect(setPush).toHaveBeenCalledTimes(2);
  });

  it("refuses an address that is not 1 to 512 printable ASCII characters", async () => {
    const { port, me } = await setUp();
    const device = await pairDevice(port, me);
    const bad = ["", "x".repeat(PUSH_ADDRESS_MAX_CHARS + 1), "two\nlines", "tab\there", "é", 42];
    for (const address of [...bad, undefined]) {
      expect(await ask(device.peer, "call", "device.push.set", { address })).toEqual({
        refused: BAD_ADDRESS,
      });
    }
    const longest = "~".repeat(PUSH_ADDRESS_MAX_CHARS);
    for (const address of ["a", " !\"#$%&'()*+,-./:;<=>?@[\\]^_`{|}~", longest]) {
      expect(await ask(device.peer, "call", "device.push.set", { address })).toEqual({
        value: null,
      });
    }
  });

  it("refuses choices that can't be used or hold a key it doesn't read, leaving those kept, until a set replaces them", async () => {
    const path = recordPath();
    const { port, me } = await setUp(testRecord(path));
    const device = await pairDevice(port, me);
    const at = (hour: number, minute = 0) => ({ hour, minute });
    const quiet = { from: at(22), to: at(8), timeZone: "Europe/Paris" };
    const bad: Frame[] = [
      { quiet: { ...quiet, from: at(24) } },
      { quiet: { ...quiet, to: at(8, 1.5) } },
      { quiet: { ...quiet, timeZone: "Mars/Base" } },
      { quiet: { from: at(22), to: at(8) } },
      { quiet: null },
      { quiet: { ...quiet, on: "yes" } },
      { quiet: { ...quiet, days: [1, 2] } },
      { quiet: { ...quiet, from: { ...at(22), second: 0 } } },
      { quiet: { ...quiet, to: [8, 0] } },
      { showWords: true },
      { offKinds: "finished" },
      { offKinds: ["finished", "finished"] },
      { offKinds: ["message"] },
      { offKinds: [null] },
      { offUntil: { device: "later", bots: [] } },
      { offUntil: { device: null, bots: [{ id: "bot", until: 1.5 }] } },
      { offUntil: { device: null, bots: [{ id: "", until: 1 }] } },
      { offUntil: { device: null, bots: [], tasks: [] } },
      { off: "bot" },
      { off: [42] },
      { off: ["two words"] },
      { off: Array.from({ length: PUSH_CHOICES_MAX + 1 }, (_, n) => `bot-${n}`) },
      { tasks: [{ taskId: "task" }] },
      { tasks: [{ taskId: "", on: true }] },
      { tasks: { taskId: "task", on: true } },
      { tasks: [{ taskId: "task", on: true, until: 0 }] },
      { botCode: false },
      { botCode: "yes" },
    ];
    const kept = () => {
      const db = new DatabaseSync(path, { readOnly: true });
      try {
        return db
          .prepare("SELECT push_address, push_choices_json FROM devices WHERE id = ?")
          .get(device.id);
      } finally {
        db.close();
      }
    };
    expect(kept()).toEqual({ push_address: null, push_choices_json: null });
    const choices = {
      quiet: { on: true, ...quiet },
      offKinds: ["finished", "routine"],
      off: ["bot-1"],
      tasks: [{ taskId: "task-1", on: true }],
    };
    expect(
      await ask(device.peer, "call", "device.push.set", { address: ADDRESS, ...choices }),
    ).toEqual({ value: null });
    const saved = { push_address: ADDRESS, push_choices_json: JSON.stringify(choices) };
    expect(kept()).toEqual(saved);
    for (const choices of bad) {
      expect(
        await ask(device.peer, "call", "device.push.set", { address: "other", ...choices }),
      ).toEqual({ refused: BAD_CHOICES });
    }
    expect(kept()).toEqual(saved);
    // An address alone, as a phone from before choices sends it, keeps none.
    expect(await ask(device.peer, "call", "device.push.set", { address: ADDRESS })).toEqual({
      value: null,
    });
    expect(kept()).toEqual({ push_address: ADDRESS, push_choices_json: null });
  });

  it("F-709: upgrades schema 40, keeps the key given with the address, refuses one that can't be used, and drops it with an address alone", async () => {
    const path = recordPath();
    testRecord(path).close();
    const before = new DatabaseSync(path);
    before.exec(`${BEFORE_PUSH_KEY} UPDATE meta SET value = '40' WHERE key = 'schema_version';`);
    before.close();

    const { port, me } = await setUp(testRecord(path));
    const device = await pairDevice(port, me);
    const kept = () => {
      const db = new DatabaseSync(path, { readOnly: true });
      try {
        return db.prepare("SELECT push_key_json FROM devices WHERE id = ?").get(device.id);
      } finally {
        db.close();
      }
    };
    const { key } = phoneKey();
    expect(await ask(device.peer, "call", "device.push.set", { address: ADDRESS, key })).toEqual({
      value: null,
    });
    expect(kept()).toEqual({ push_key_json: JSON.stringify(key) });
    for (const bad of [{ p256dh: key.p256dh }, { ...key, auth: "short" }, "key", null]) {
      expect(
        await ask(device.peer, "call", "device.push.set", { address: ADDRESS, key: bad }),
      ).toEqual({ refused: BAD_KEY });
    }
    expect(kept()).toEqual({ push_key_json: JSON.stringify(key) });
    expect(await ask(device.peer, "call", "device.push.set", { address: ADDRESS })).toEqual({
      value: null,
    });
    expect(kept()).toEqual({ push_key_json: null });
  });

  it("is in no stored event, receipt, effect or answer, and goes with a revoked device or sharing off", async () => {
    const path = recordPath();
    const { port, me } = await setUp(testRecord(path));
    const first = await pairDevice(port, me);
    const second = await pairDevice(port, me);
    for (const device of [first, second]) {
      await ask(device.peer, "call", "device.push.set", { address: ADDRESS });
    }
    const listed = await ask(me, "read", "devices.list");
    expect(JSON.stringify(listed)).not.toContain(ADDRESS);
    const db = new DatabaseSync(path, { readOnly: true });
    onTestFinished(() => db.close());
    const holding = (table: string, column: string) =>
      db.prepare(`SELECT count(*) AS n FROM ${table} WHERE ${column} LIKE ?`).get(`%${ADDRESS}%`)
        ?.n;
    expect(holding("devices", "push_address")).toBe(2);
    expect(holding("events", "payload_json")).toBe(0);
    expect(holding("effects", "payload_json")).toBe(0);
    expect(holding("receipts", "made_json || COALESCE(error, '')")).toBe(0);
    for (const peer of [me, first.peer, second.peer]) {
      expect(peer.texts.join("\n")).not.toContain(ADDRESS);
    }
    expect(await ask(me, "call", "device.revoke", { deviceId: first.id })).toEqual({ value: null });
    expect(holding("devices", "push_address")).toBe(1);
    expect(await ask(me, "call", "sharing.off")).toEqual({ value: null });
    expect(holding("devices", "push_address")).toBe(0);
  });
});

describe("the ping", () => {
  it("ends a socket that does not answer by the next ping, and keeps one that does", async () => {
    const clock = manualClock();
    const server = await serve(testRecord(), { clock });
    const me = await owner(server.port);
    const silent = new WebSocket(`ws://127.0.0.1:${server.port}/ws`, { autoPong: false });
    onTestFinished(() => silent.terminate());
    await new Promise((resolve) => silent.once("open", resolve));
    silent.send(JSON.stringify({ t: "hello", protocol: ENGINE_PROTOCOL, credential: SECRET }));
    await new Promise((resolve) => silent.once("message", resolve));
    const silentClosed = new Promise<void>((resolve) => silent.once("close", () => resolve()));
    const pinged = (socket: WebSocket) => new Promise((resolve) => socket.once("ping", resolve));

    let pings = [pinged(me.socket), pinged(silent)];
    clock.advance(PING_INTERVAL_MS - 1);
    clock.advance(1);
    await Promise.all(pings);
    // The owner's client has answered by the time a frame sent after the ping comes back.
    me.send({ t: "ping" });
    expect(await me.next()).toEqual({ t: "pong" });
    pings = [pinged(me.socket)];
    clock.advance(PING_INTERVAL_MS);
    await silentClosed;
    await Promise.all(pings);
    me.send({ t: "ping" });
    expect(await me.next()).toEqual({ t: "pong" });
    clock.advance(PING_INTERVAL_MS);
    me.send({ t: "ping" });
    expect(await me.next()).toEqual({ t: "pong" });
    expect(me.socket.readyState).toBe(WebSocket.OPEN);
  });

  /** A client that never answers a ping by itself, said hello as the owner. */
  async function silentClient(port: number) {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`, { autoPong: false });
    onTestFinished(() => socket.terminate());
    await new Promise((resolve) => socket.once("open", resolve));
    socket.send(JSON.stringify({ t: "hello", protocol: ENGINE_PROTOCOL, credential: SECRET }));
    await new Promise((resolve) => socket.once("message", resolve));
    const closed = new Promise<void>((resolve) => socket.once("close", () => resolve()));
    return { socket, closed };
  }

  it("keeps a socket still taking a large frame of ours over two intervals, and ends it once nothing drains", async () => {
    const clock = manualClock();
    // What waits to go out to the one socket, as the test sets it.
    let waiting = 1000;
    const server = await serve(testRecord(), { clock, bufferedAmount: () => waiting });
    const slow = await silentClient(server.port);
    const tick = async () => {
      const pinged = new Promise((resolve) => slow.socket.once("ping", resolve));
      clock.advance(PING_INTERVAL_MS);
      await pinged;
    };
    await tick();
    waiting = 500;
    await tick();
    waiting = 200;
    await tick();
    expect(slow.socket.readyState).toBe(WebSocket.OPEN);
    // Nothing came back and nothing more drained.
    clock.advance(PING_INTERVAL_MS);
    await slow.closed;
  });

  it("counts any frame from the socket as an answer", async () => {
    const clock = manualClock();
    const server = await serve(testRecord(), { clock });
    const talking = await silentClient(server.port);
    const tick = async () => {
      const pinged = new Promise((resolve) => talking.socket.once("ping", resolve));
      clock.advance(PING_INTERVAL_MS);
      await pinged;
    };
    await tick();
    const pong = new Promise((resolve) => talking.socket.once("message", resolve));
    talking.socket.send(JSON.stringify({ t: "ping" }));
    await pong;
    await tick();
    expect(talking.socket.readyState).toBe(WebSocket.OPEN);
    clock.advance(PING_INTERVAL_MS);
    await talking.closed;
  });
});

describe("pushKindOf", () => {
  /** A routine's turn that started at 100 and finished, in a task holding `messages`. */
  const routineEnd = (
    messages: Frame[],
    routine: Frame = {},
    status = "finished",
    requests: Frame[] = [],
  ) => {
    const turn = { id: "turn", taskId: "task", messageId: "start", startedAt: 100 };
    const start = { id: "start", role: "person", checkInId: "routine", turnId: null, file: null };
    const state = {
      turn: (id: string) => (id === turn.id ? turn : undefined),
      message: (id: string) => (id === start.id ? start : undefined),
      messages: () => [start, ...messages],
      requestsOf: () => requests,
      checkIn: (id: string) => (id === "routine" ? { id, ...routine } : undefined),
      briefHandoff: () =>
        routine.purpose === "brief" ? { turnId: turn.id, checkInId: start.checkInId } : undefined,
    } as unknown as StateView;
    const event = { kind: "turn.ended", payload: { turnId: "turn", status } };
    return pushKindOf(event as unknown as StoredEvent, state);
  };
  const file = { id: "file", name: "report.pdf", type: "application/pdf", size: 3 };
  const bot = (fields: Frame) => ({ role: "bot", text: "", file: null, createdAt: 150, ...fields });

  it("counts a routine's run as `routine` when it left words or a file, and nothing else", () => {
    expect(routineEnd([bot({ turnId: "turn", text: "Done." })])).toBe("routine");
    // A file handed with `send_file` names no turn.
    expect(routineEnd([bot({ turnId: null, file })])).toBe("routine");
    expect(routineEnd([bot({ turnId: "turn", file })])).toBe("routine");
    expect(routineEnd([])).toBeUndefined();
    expect(routineEnd([bot({ turnId: "turn", text: " \n" })])).toBeUndefined();
    // A file handed before the run started, or words of another turn, are not its own.
    expect(routineEnd([bot({ turnId: null, file, createdAt: 50 })])).toBeUndefined();
    expect(routineEnd([bot({ turnId: "earlier", text: "Done." })])).toBeUndefined();
  });

  it("#3537: a brief routine reaches the phone only when its delivery includes the phone", () => {
    const reply = [bot({ turnId: "turn", text: "Monday brief" })];
    const brief = (phone: boolean) => ({ purpose: "brief", deliver: { chat: true, phone } });
    expect(routineEnd(reply, brief(true))).toBe("routine");
    expect(routineEnd(reply, brief(false))).toBeUndefined();
    // A failed run is its own kind and still says so; a plain routine is as before.
    expect(routineEnd(reply, brief(false), "failed")).toBe("failed");
    expect(routineEnd(reply, { deliver: { chat: true, phone: false } })).toBe("routine");
  });

  it("#5349: a routine's run that ended with its question unanswered sends nothing more than the question did", () => {
    const reply = [bot({ turnId: "turn", text: "I need to know the day." })];
    const asked = (kind: string, status: string) =>
      routineEnd(reply, {}, "finished", [{ kind, status }]);
    expect(asked("question", "open")).toBeUndefined();
    // The next run asked anew, which closed it.
    expect(asked("question", "closed")).toBeUndefined();
    expect(asked("question", "answered")).toBe("routine");
    expect(asked("question", "skipped")).toBe("routine");
    expect(asked("approval", "closed")).toBe("routine");
    // A brief is there to read, whatever it asked beside it.
    const brief = { purpose: "brief", deliver: { chat: true, phone: true } };
    const open = [{ kind: "question", status: "open" }];
    expect(routineEnd(reply, brief, "finished", open)).toBe("routine");
  });

  it("#7370: a run stopped at the turn limit is told as failed, and one a person stopped isn't told", () => {
    const state = {} as StateView;
    const ends = (payload: object) =>
      pushKindOf({ kind: "turn.ended", payload } as unknown as StoredEvent, state);
    expect(ends({ turnId: "turn", status: "stopped", stopReason: "limit" })).toBe("failed");
    expect(ends({ turnId: "turn", status: "stopped" })).toBeUndefined();
  });

  it("#2532: a run its machine cut off notifies as disconnected, never as failed, and goes off with failures", () => {
    const ended = (failureKind: string) =>
      pushKindOf(
        {
          kind: "turn.ended",
          payload: { turnId: "turn", status: "failed", failureKind },
        } as unknown as StoredEvent,
        {} as StateView,
      );
    expect(ended("machine-away")).toBe("disconnected");
    expect(ended("process-ended")).toBe("failed");
    expect(pushAllowed({ offKinds: ["failed"] }, "disconnected", "bot", "task", 0)).toBe(false);
    expect(pushAllowed({ offKinds: ["finished"] }, "disconnected", "bot", "task", 0)).toBe(true);
  });
});

it("#6093: a message that had failed already isn't told of again when its program refuses it late", () => {
  const ended = (more: Record<string, unknown>) =>
    pushKindOf(
      {
        kind: "turn.ended",
        payload: { turnId: "turn", status: "failed", failureKind: "other", ...more },
      } as unknown as StoredEvent,
      {} as StateView,
    );
  expect(ended({})).toBe("failed");
  expect(ended({ late: true })).toBeUndefined();
});

describe("sealBrief", () => {
  it("F-709: seals RFC 8291's example to the RFC's own bytes", () => {
    // RFC 8291, section 5: the example's keys, salt and words, published for this check.
    const own = createECDH("prime256v1");
    own.setPrivateKey(Buffer.from("yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw", "base64url"));
    const sealed = sealBrief(
      {
        p256dh:
          "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
        auth: "BTBZMqHH6r4Tts7J_aSIgg",
      },
      "When I grow up, I want to be a watermelon",
      own,
      Buffer.from("DGv6ra1nlYgDCS1FRnbzlw", "base64url"),
    );
    expect(sealed).toBe(
      "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN",
    );
  });

  it("F-709: seals each brief afresh, and only the phone's own key opens it", () => {
    const phone = phoneKey();
    const other = phoneKey();
    const first = sealBrief(phone.key, "Cleared the cache.");
    expect(sealBrief(phone.key, "Cleared the cache.")).not.toBe(first);
    expect(phone.open(first)).toBe("Cleared the cache.");
    expect(() => other.open(first)).toThrow();
  });
});

describe("pushKeyFrom", () => {
  it("F-709: takes a P-256 point and a 16-byte auth secret, base64url, and nothing else", () => {
    const { key } = phoneKey();
    expect(pushKeyFrom(key)).toEqual(key);
    const notOnCurve = Buffer.alloc(65, 1);
    notOnCurve[0] = 4;
    for (const bad of [
      null,
      "key",
      [key.p256dh, key.auth],
      { p256dh: key.p256dh },
      { ...key, extra: 1 },
      { ...key, auth: randomBytes(15).toString("base64url") },
      { ...key, auth: `${key.auth}=` },
      { ...key, p256dh: notOnCurve.toString("base64url") },
      { ...key, p256dh: Buffer.from(key.p256dh, "base64url").toString("base64") },
    ]) {
      expect(pushKeyFrom(bad)).toBeUndefined();
    }
  });
});

describe("briefOf", () => {
  const turn = { id: "turn", taskId: "task", messageId: "start" };
  /** The brief of a finished turn whose reply is `text`, in a routine's run when `routine` names one. */
  const finished = (text: string, routine?: string) => {
    const start = { id: "start", role: "person", checkInId: routine ? "routine" : null };
    const reply = { role: "bot", turnId: "turn", text, file: null };
    const state = {
      turn: () => turn,
      message: () => start,
      saidIn: () => [reply],
      checkIn: () => (routine ? { name: routine } : undefined),
    } as unknown as StateView;
    const event = { kind: "turn.ended", payload: { turnId: "turn", status: "finished" } };
    return briefOf(event as unknown as StoredEvent, state, routine ? "routine" : "finished");
  };
  const asked = (prompt: string, kind: "question" | "approval" = "question", action?: object) =>
    briefOf(
      { kind: "request.changed", payload: { prompt, action } } as unknown as StoredEvent,
      {} as StateView,
      kind,
    );

  it("F-709: keeps the whole reply or question, with line breaks and without Markdown", () => {
    const digest = "Two notes need an answer. One can wait.\nFollow up tomorrow.\n"
      .repeat(10)
      .trim();
    expect(finished(digest, "Morning digest")).toBe("Morning digest: " + digest);
    expect(
      finished(
        "## Done  \r\n\n  \n**Cleared** `14.5 GB`, see [the log](https://example.invalid).\n- *One*\n- _Two_",
      ),
    ).toBe("Done\n\nCleared 14.5 GB, see the log.\nOne\nTwo");
    expect(finished("![hide](photo.png)\n```ts\nconst a = 1;\nconst b = 2;\n```\nDone.")).toBe(
      "const a = 1;\nconst b = 2;\nDone.",
    );
    expect(asked("\n  Which **route** on Saturday?\nThe coast or the hills.")).toBe(
      "Which route on Saturday?\nThe coast or the hills.",
    );
    expect(asked("a\0b\u2028c\u2029d\u202ae\u202ef\u2066g\u2069h")).toBe("a b c d e f g h");
    expect(finished("[unfinished [the log](https://example.invalid).")).toBe(
      "[unfinished the log.",
    );
    expect(finished("![hide](photo.png)", "Morning digest")).toBeUndefined();
    expect(finished(" \n ")).toBeUndefined();
  });

  it("#4731: a question's notification has a link's words and never its address", () => {
    const address = `https://plants.example.com/${"seedlings".repeat(70)}`;
    expect(asked(`Read [the guide](${address}). Move the pots?`)).toBe(
      "Read the guide. Move the pots?",
    );
  });

  it("F-709: fits whole graphemes and adds an ellipsis only when cut", () => {
    expect(finished("\n".repeat(8185) + "First e\u0301 and more")).toBe("First…");
    expect(finished("[".repeat(30_000))).toBe("[".repeat(BRIEF_MAX_CHARS - 1) + "…");
    const full = "é".repeat(BRIEF_MAX_BYTES - BRIEF_MAX_CHARS).padEnd(BRIEF_MAX_CHARS, "a");
    expect(finished(full)).toBe(full);
    const cluster = "e\u0301";
    const kept = cluster.repeat(Math.floor((BRIEF_MAX_BYTES - 3) / Buffer.byteLength(cluster)));
    expect(finished(kept + cluster.repeat(2))).toBe(kept + "…");
  });

  it("F-709: describes approvals without the prompt, command, arguments, reason or folder", () => {
    const approval = (action?: object) => asked("Private arguments", "approval", action);
    expect(approval({ kind: "command", command: "echo private", reason: "Private" })).toBe(
      "Wants to run a command",
    );
    for (const path of ["/outside/notes.md", "C:\\outside\\notes.md"]) {
      expect(approval({ kind: "file_change", paths: [path] })).toBe("Wants to edit notes.md");
    }
    expect(approval({ kind: "file_change", paths: ["a", "b"] })).toBe("Wants to change 2 files");
    expect(approval({ kind: "file_change", paths: ["a\u202eb"] })).toBe("Wants to edit a file");
    expect(approval({ kind: "tool", tool: "Private arguments" })).toBe("Wants to use a tool");
    expect(approval()).toBe("Needs your approval.");
  });

  it("#4445: a request to use the Mac says it is the one the bot runs on", () => {
    const mac = { kind: "access", computer: "consent" };
    expect(asked("Ada wants to use this Mac", "approval", mac)).toBe(
      "Wants to use the Mac it runs on",
    );
  });

  it("#7166: a notification only opens the task when an approval has extra text to review", () => {
    const request = {
      kind: "approval",
      options: [{ id: "accept", label: "Allow" }],
      action: { kind: "file_change", paths: ["notes.txt"] },
      text: "Count the ferns by the pond.",
    };
    const event = { payload: { turnId: "u1", requestId: "r1" } } as unknown as StoredEvent;
    const state = { request: () => request } as unknown as StateView;
    expect(answerableApproval(event, state)).toBeUndefined();
  });

  it("#4325: a notification offers no answer to a card that lists files", () => {
    const request = {
      kind: "approval",
      options: [{ id: "allow", label: "Allow" }],
      files: [{ name: "report.pdf", size: 12 }],
    };
    const event = { payload: { turnId: "u1", requestId: "r1" } } as unknown as StoredEvent;
    const state = { request: () => request } as unknown as StateView;
    expect(answerableApproval(event, state)).toBeUndefined();
  });

  it("F-709: sends no brief for a failure", () => {
    const failed = { kind: "turn.ended", payload: { turnId: "turn", status: "failed" } };
    expect(briefOf(failed as unknown as StoredEvent, {} as StateView, "failed")).toBeUndefined();
  });
});

describe("pushAllowed", () => {
  it("#6376: choices kept with the mark for the bot's code decide as they do without it", () => {
    // All that an engine from before it does with them.
    for (const choices of [{}, { off: ["ada"] }, { offKinds: ["finished" as const] }]) {
      const told = (each: Parameters<typeof pushAllowed>[0]) =>
        pushAllowed(each, "finished", "ada", "task-1", 0);
      expect(told({ ...choices, botCode: true })).toBe(told(choices));
    }
  });

  const at = (hour: number, minute = 0) => ({ hour, minute });
  const paris = { from: at(22), to: at(8), timeZone: "Europe/Paris" };

  it("reads quiet hours by the device's time zone on each side of a clock change", () => {
    // Paris moves from UTC+1 to UTC+2 at 01:00 UTC on 29 March 2026: 06:30 UTC is 07:30 the
    // day before, inside, and 08:30 the day of, outside.
    expect(
      pushAllowed({ quiet: paris }, "finished", "bot", "task", Date.UTC(2026, 2, 28, 6, 30)),
    ).toBe(false);
    expect(
      pushAllowed({ quiet: paris }, "finished", "bot", "task", Date.UTC(2026, 2, 29, 6, 30)),
    ).toBe(true);
    // And back at 01:00 UTC on 25 October 2026: 06:30 UTC is 08:30 the day before, outside, and
    // 07:30 the day of, inside.
    expect(
      pushAllowed({ quiet: paris }, "finished", "bot", "task", Date.UTC(2026, 9, 24, 6, 30)),
    ).toBe(true);
    expect(
      pushAllowed({ quiet: paris }, "finished", "bot", "task", Date.UTC(2026, 9, 25, 6, 30)),
    ).toBe(false);
  });

  it("takes quiet hours switched off as none, as the desktop's `inQuietHours` does", () => {
    const night = Date.UTC(2026, 0, 10, 23, 0);
    expect(pushAllowed({ quiet: paris }, "finished", "bot", "task", night)).toBe(false);
    expect(pushAllowed({ quiet: { on: true, ...paris } }, "finished", "bot", "task", night)).toBe(
      false,
    );
    expect(pushAllowed({ quiet: { on: false, ...paris } }, "finished", "bot", "task", night)).toBe(
      true,
    );
  });

  it("drops a kind switched off, over a task switched on, and sends every kind with none", () => {
    const noon = Date.UTC(2026, 0, 10, 12, 0);
    const choices = { offKinds: ["finished" as const], tasks: [{ taskId: "task", on: true }] };
    expect(pushAllowed(choices, "finished", "bot", "task", noon)).toBe(false);
    expect(pushAllowed(choices, "question", "bot", "task", noon)).toBe(true);
    expect(pushAllowed({ offKinds: [] }, "routine", "bot", "task", noon)).toBe(true);
    expect(pushAllowed({ off: ["bot"] }, "approval", "bot", "task", noon)).toBe(false);
  });
});

describe("pushBody", () => {
  it("F-709: keeps the empty name older senders require with or without a sealed brief", () => {
    const moment = {
      kind: "finished" as const,
      engineId: "e".repeat(36),
      botId: "b".repeat(36),
      taskId: "t".repeat(36),
    };
    const fields = ["address", "kind", "engineId", "botId", "taskId", "botName"];
    const phone = phoneKey();
    expect(Object.keys(JSON.parse(pushBody("a", moment, phone.key)))).toEqual(fields);
    // The longest address, all of it characters JSON escapes, and the longest brief in bytes.
    const address = '"'.repeat(PUSH_ADDRESS_MAX_CHARS);
    const brief = briefOf(
      {
        kind: "request.changed",
        payload: { prompt: "\u{1f469}‍\u{1f4bb}".repeat(10_000) },
      } as never,
      {} as StateView,
      "question",
    )!;
    const body = pushBody(address, { ...moment, brief }, phone.key);
    expect(Buffer.byteLength(body)).toBeLessThanOrEqual(PUSH_BODY_MAX_BYTES);
    const parsed = JSON.parse(body) as Record<string, string>;
    expect(Object.keys(parsed)).toEqual([...fields, "brief"]);
    expect(parsed.botName).toBe("");
    expect(phone.open(parsed.brief!)).toBe(brief);
    for (const key of [null, phone.key]) {
      const id = '"'.repeat(256);
      const long = { ...moment, botId: id, taskId: id };
      const fixed = pushBody(address, { ...long, brief }, key);
      expect(Buffer.byteLength(fixed)).toBeLessThanOrEqual(PUSH_BODY_MAX_BYTES);
      expect(JSON.parse(fixed)).toEqual({ address, ...long, botName: "" });
    }
  });

  it("#6376: a device that takes a code for the bot gets it with a key and the task's id without one, and any other the bot's id", () => {
    const { auth, engineId, botId, code } = BOT_CODE_EXAMPLE;
    expect(botCodeOf(auth, engineId, botId)).toBe(code);
    const key = { ...phoneKey().key, auth };
    const moment = { kind: "finished" as const, engineId, botId, taskId: "task-1", brief: "Done" };
    const sentAs = (...how: [PushKey | null, boolean?]) =>
      (JSON.parse(pushBody("a", moment, ...how)) as { botId: string }).botId;
    expect([sentAs(key, true), sentAs(null, true)]).toEqual([code, "task-1"]);
    expect([sentAs(key), sentAs(null), sentAs(key, false)]).toEqual([botId, botId, botId]);
  });

  it("#6376: one bot has another code on each iPhone, on each computer and beside each other bot", () => {
    const { auth, engineId, botId, code } = BOT_CODE_EXAMPLE;
    const codes = [
      code,
      botCodeOf(phoneKey().key.auth, engineId, botId),
      botCodeOf(auth, "3f0c2b9e-5d14-4a67-8b21-9e7d6c5a4f31", botId),
      botCodeOf(auth, engineId, "ben"),
    ];
    expect(new Set(codes).size).toBe(codes.length);
    for (const each of codes) expect(each).toMatch(/^[A-Za-z0-9_-]{22}$/);
  });

  it("takes the sender's address from the environment, https only, and says when one set can't be used", () => {
    expect(pushUrlFrom({})).toEqual({});
    expect(pushUrlFrom({ CLAWTRATE_ENGINE_PUSH_URL: " " })).toEqual({});
    expect(pushUrlFrom({ CLAWTRATE_ENGINE_PUSH_URL: "https://push.example/notify" })).toEqual({
      url: "https://push.example/notify",
    });
    for (const url of ["http://push.example/notify", "https://push.example/notify#here", "nope"]) {
      expect(pushUrlFrom({ CLAWTRATE_ENGINE_PUSH_URL: url })).toEqual({ unusable: true });
    }
  });

  it("takes http for the sender only to a loopback address literal", async () => {
    expect(pushUrlAllowed("http://127.0.0.1:9/notify")).toBe(true);
    expect(pushUrlAllowed("http://[::1]:9/notify")).toBe(true);
    expect(pushUrlAllowed("https://push.example/notify")).toBe(true);
    for (const url of ["http://localhost:9/notify", "http://push.example/notify", "ftp://x/"]) {
      expect(pushUrlAllowed(url)).toBe(false);
    }
    const home = join(tempDir("engine-push-"), "home");
    await expect(
      startEngine({
        home,
        ownerSecret: SECRET,
        agents: new Map(),
        env: {},
        pushUrl: "http://localhost:9/notify",
      }),
    ).rejects.toThrow("must be an https address");
  });

  it("sends at most PUSH_MAX_IN_FLIGHT at once, dropping one more with the fixed line", async () => {
    const held: Socket[] = [];
    const silent = createTcpServer((socket) => held.push(socket));
    await new Promise<void>((resolve) => silent.listen(0, "127.0.0.1", resolve));
    onTestFinished(() => {
      for (const socket of held) socket.destroy();
      silent.close();
    });
    const { port } = silent.address() as { port: number };
    const lines: string[] = [];
    const notifier = createPushNotifier({
      url: `http://127.0.0.1:${port}/notify`,
      clock: manualClock(),
      gone: () => {},
      kept: () => undefined,
      log: (line) => lines.push(line),
    });
    onTestFinished(() => notifier.close());
    const moment = {
      kind: "finished" as const,
      engineId: "e",
      botId: "b",
      taskId: "t",
    };
    const targets = (count: number, from = 0) =>
      Array.from({ length: count }, (_, at) => ({
        id: `d${from + at}`,
        address: `a${from + at}`,
        key: null,
      }));
    notifier.notify(targets(PUSH_MAX_IN_FLIGHT), moment);
    while (held.length < PUSH_MAX_IN_FLIGHT) await sleep(5);
    expect(lines).toEqual([]);
    notifier.notify(targets(1, PUSH_MAX_IN_FLIGHT), moment);
    await settle();
    expect(held).toHaveLength(PUSH_MAX_IN_FLIGHT);
    expect(lines).toEqual([PUSH_FAILED_LINE]);
  });
});

const say = (text: string): ScriptStep[] => [{ type: "say", pieces: [text] }];
const FAIL: ScriptStep[] = [
  { type: "say", pieces: ["Private words"] },
  { type: "end", outcome: "failed", failure: { kind: "other", message: "Private failure" } },
];
const QUESTION: ScriptStep[] = [
  { type: "ask", id: "q1", kind: "question", prompt: "Private question?" },
];
const APPROVAL: ScriptStep[] = [
  {
    type: "ask",
    id: "a1",
    kind: "approval",
    prompt: "Private change?",
    action: { kind: "command", command: "echo private" },
  },
];
/** An approval the phone can answer from its notification: it offers Allow once and Deny. */
const ANSWERABLE: ScriptStep[] = [
  {
    ...APPROVAL[0]!,
    options: [
      { id: "accept", label: "Allow" },
      { id: "decline", label: "Deny" },
    ],
  } as ScriptStep,
  ...say("Went on"),
];
/** A request to use this Mac. */
const CONSENT: ScriptStep[] = [
  {
    ...ANSWERABLE[0]!,
    action: { kind: "access", computer: "consent" },
  } as unknown as ScriptStep,
];
/** The same approval for a connector tool, which can go out as the person. */
const CONNECTOR: ScriptStep[] = [
  {
    ...ANSWERABLE[0]!,
    action: { kind: "tool", tool: "mcp__mail__send" },
  } as ScriptStep,
  ...say("Went on"),
];
/** A Codex connector tool's approval: its name carries no `mcp__`. */
const BARE_TOOL: ScriptStep[] = [
  {
    ...ANSWERABLE[0]!,
    action: { kind: "tool", tool: "send_email" },
  } as ScriptStep,
  ...say("Went on"),
];
/** Runs until it is stopped. */
const HOLD: ScriptStep[] = [{ type: "pause", ms: 60_000 }];

/**
 * The scripted agent, each session it opens playing the next of `sessions`: a task's session opens
 * with its first turn. A pause never ends by itself: such a turn runs until it is stopped.
 */
function scriptedSessions(sessions: ScriptStep[][][]): AgentAdapter {
  const clock = { sleep: () => new Promise<void>(() => {}) };
  const agent = new ScriptedAgent({ turns: [], clock });
  let opened = 0;
  return {
    kind: agent.kind,
    capabilities: () => agent.capabilities(),
    openSession: (input) =>
      new ScriptedAgent({ turns: sessions[opened++] ?? [], clock }).openSession(input),
  };
}

/** An engine on the scripted agent with the stand-in as its sender, and the owner's socket. */
async function engineWith(
  sessions: ScriptStep[][][],
  options: { pushUrl?: string; home?: string; pushUnusable?: boolean } = {},
) {
  const home = options.home ?? join(tempDir("engine-push-"), "home");
  const clock = manualClock();
  const lines: string[] = [];
  const engine = await startEngine({
    home,
    ownerSecret: SECRET,
    agents: new Map([["codex", scriptedSessions(sessions)]]),
    env: {},
    clock,
    ...(options.pushUrl === undefined ? {} : { pushUrl: options.pushUrl }),
    ...(options.pushUnusable === undefined ? {} : { pushUnusable: options.pushUnusable }),
    // The port it keeps for a paired device is one no other test's server is given meanwhile.
    ...(!existsSync(home) && { port: await freePort() }),
    log: (line) => lines.push(line),
  });
  onTestFinished(() => engine.close());
  const me = await owner(engine.port);
  return { engine, clock, lines, me, home };
}

/** A bot made over the socket and ready, and a task of it the owner follows. */
async function botAndTask(me: Peer) {
  me.send({ t: "follow", stream: "shell" });
  const { made } = await command(me, "bot.create", { name: "Ada", job: "Helps.", agent: "codex" });
  const botId = (made as string[])[0] as string;
  await until(
    me,
    (frame) =>
      frame.t === "shell" &&
      (frame.bots as Frame[]).some((bot) => bot.id === botId && bot.status === "ready"),
  );
  return { botId, taskId: await newTask(me, botId) };
}

async function newTask(me: Peer, botId: string) {
  const task = await command(me, "task.create", { botId, title: "Plan" });
  const taskId = (task.made as string[])[0] as string;
  me.send({ t: "follow", stream: "task", taskId });
  await until(me, (frame) => frame.t === "task.snapshot" && frame.taskId === taskId);
  return taskId;
}

/** The first event of `kind` in the task, once it comes. */
async function eventOf(me: Peer, taskId: string, kind: string) {
  const frame = await until(
    me,
    (each) =>
      each.t === "task.events" &&
      each.taskId === taskId &&
      (each.events as { kind: string }[]).some((event) => event.kind === kind),
  );
  return (frame.events as { kind: string; payload: Frame }[]).find((event) => event.kind === kind)!;
}

/** Sends a message and waits for what `kind` names in the task. */
async function message(me: Peer, taskId: string, kind = "turn.ended") {
  await command(me, "message.send", { taskId, text: "Hi" });
  return eventOf(me, taskId, kind);
}

const activityKey = phoneKey();
const parsed = (sender: StandInSender) =>
  sender.bodies.map((body) => {
    const request = JSON.parse(body) as Record<string, string>;
    if (request.route) Object.assign(request, JSON.parse(activityKey.open(request.route)));
    return request;
  });

describe("notifications to a closed device", () => {
  it("#7457: a bot's update_widget reaches only the original owner's phone as a sealed layout", async () => {
    const sender = await standInSender();
    const design = { name: "Next", sizes: { small: { type: "text", text: "{next}" } } };
    const input = { design, values: { next: "Plant seeds" } };
    const update = { widget: "", values: { next: "Water" } };
    const { engine, me, clock } = await engineWith(
      [
        [
          [{ type: "tool", id: "make", tool: "make_widget", input }],
          [{ type: "tool", id: "change", tool: "update_widget", input: update }],
        ],
      ],
      { pushUrl: sender.url },
    );
    const { taskId, botId } = await botAndTask(me);
    const mine = await pairDevice(engine.port, me);
    await markOwn(me, mine.peer, mine.id);
    const other = await pairDevice(engine.port, me);
    const own = phoneKey();
    for (const phone of [mine, other]) {
      phone.peer.send({ t: "follow", stream: "shell", widgets: true });
      const address = phone === mine ? "mine" : "other";
      const key = phone === mine ? own.key : phoneKey().key;
      expect(
        await ask(phone.peer, "call", "device.push.set", {
          address,
          key,
          widgets: address + "-widgets",
        }),
      ).toEqual({ value: null });
    }
    await message(me, taskId);
    await sender.received(1);
    const open = (index: number) => {
      const body = parsed(sender)[index]!;
      expect(body).toEqual({
        address: "mine-widgets",
        engineId: expect.not.stringMatching(engine.engineId),
        startedAt: expect.any(Number),
        revision: expect.any(Number),
        sealed: expect.any(String),
      });
      return JSON.parse(own.open(body.sealed!, true)).widgets;
    };
    update.widget = open(0)[0].id;
    await message(me, taskId);
    clock.advance(60_000);
    await sender.received(2);
    expect(open(1)).toMatchObject([
      {
        id: update.widget,
        botId,
        taskId,
        widget: { name: "Next", moments: [{ sizes: { small: { text: "Water" } } }] },
      },
    ]);
    await command(me, "task.delete", { taskId });
    clock.advance(60_000);
    await vi.waitFor(() => expect(sender.bodies).toHaveLength(3));
    expect(open(2)[0].taskId).not.toBe(taskId);
    await command(me, "widget.remove", { widgetId: update.widget });
    await markOwn(me, mine.peer, mine.id, false);
    clock.advance(60_000);
    await settle();
    expect(sender.bodies).toHaveLength(3);
    expect(sender.bodies.join("")).not.toContain("Water");
  });

  it("#108: a phone's coded activity survives switching off and restarting without exposing ids", async () => {
    const { begin, attach, sender, server, record, options, commit } = await activityPhone({
      botCode: true,
    });
    const { taskId, turnId } = begin();
    await sender.received(1);
    const peer = await attach(turnId, "live", true);
    await ask(peer, "call", "device.push.clear");
    await server.close();
    await serve(record, options);
    commit("turn.end", { turnId, status: "finished" });
    await vi.waitFor(() => expect(sender.bodies).toHaveLength(2));
    for (const id of ["bot-1", taskId, turnId, record.engineId])
      expect(sender.bodies.join("")).not.toContain(id);
    const [start, end] = parsed(sender);
    expect(start?.route).toBeTruthy();
    expect(end).toMatchObject({ event: "end", route: start!.route });
    expect(JSON.parse(activityKey.open(start!.route!))).toEqual({
      engineId: record.engineId,
      botId: "bot-1",
      taskId,
      turnId,
    });
  });

  it("#108: without a key no activity identifiers go to the sender", async () => {
    const { begin, sender } = await activityPhone({ key: undefined });
    begin();
    await settle();
    expect(sender.bodies).toEqual([]);
  });

  it("#7457: re-registering while a widget post is outstanding waits for it and the whole minute", async () => {
    const sender = await standInSender();
    const clock = manualClock();
    const record = testRecord(undefined, {
      deciders: {
        change: () => ({ events: [{ kind: "widget.changed", payload: {} }], effects: [] }),
      },
      projectors: { "widget.changed": () => {} },
    });
    const { port } = await serve(record, { clock, push: { url: sender.url, widgets: () => [] } });
    const me = await owner(port);
    const phone = await pairDevice(port, me);
    await markOwn(me, phone.peer, phone.id);
    const after = clock.after;
    clock.after = (ms, fn) => after(ms === 10_000 ? 90_000 : ms, fn);
    const pending = Promise.withResolvers<void>();
    sender.answerNext(pending.promise);
    const post = async () => {
      await ask(phone.peer, "call", "device.push.set", { widgets: "widget", key: activityKey.key });
      record.commit({ id: String(++ids), kind: "change", payload: {}, at: clock.now() });
    };
    await post();
    await sender.received(1);
    await ask(phone.peer, "call", "device.push.clear");
    await post();
    clock.advance(60_000);
    await settle();
    pending.resolve();
    expect(sender.bodies).toHaveLength(1);
    await vi.waitFor(() => expect(sender.bodies).toHaveLength(2));
    await ask(phone.peer, "call", "device.push.clear");
    await post();
    clock.advance(59_999);
    await settle();
    expect(sender.bodies).toHaveLength(2);
    clock.advance(1);
    await vi.waitFor(() => expect(sender.bodies).toHaveLength(3));
  });

  async function activityPhone(choices: Frame = {}) {
    const sender = await standInSender();
    const clock = manualClock();
    const record = testRecord(undefined, {
      deciders: {
        change: () => ({ events: [{ kind: "widget.changed", payload: {} }], effects: [] }),
      },
      projectors: { "widget.changed": () => {} },
    });
    const options = { clock, push: { url: sender.url, widgets: () => [] } };
    const server = await serve(record, options);
    const me = await owner(server.port);
    const phone = await closedDevice(server.port, me, ADDRESS, {
      activityStart: "start",
      key: activityKey.key,
      offKinds: ["finished", "failed"],
      ...choices,
    });
    const commit = (kind: string, payload: Frame) => {
      const result = record.commit({ id: String(++ids), kind, payload, at: clock.now() });
      expect(result.receipt.status, result.receipt.error ?? kind).toBe("accepted");
      return result;
    };
    const begin = (taskId = commit("task.create", { botId: "bot-1" }).receipt.made[0]!) => {
      const messageId = commit("message.send", { taskId, text: "Hi" }).receipt.made[0]!;
      const turnId = record.view((state) => state.turnOfMessage(messageId))!.id;
      const on = { turnId, subscriptionId: "codex", folder: "folder" };
      commit("turn.begin", on);
      clock.advance(30_000);
      return { taskId, turnId, on };
    };
    const attach = async (turnId: string, address = "live", stay = false) => {
      const peer = await connect(server.port);
      peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: phone.token });
      expect(await peer.next()).toMatchObject({ t: "welcome" });
      expect(await ask(peer, "call", "device.activity.set", { turnId, address })).toEqual({
        value: null,
      });
      if (!stay) await closeDevice(me, { peer, id: phone.id });
      return peer;
    };
    return { begin, attach, sender, server, clock, record, commit, options };
  }

  it("#7457: a restart waits out the phone's remaining minute before posting a change", async () => {
    const { sender, server, clock, record, commit, options } = await activityPhone({
      widgets: "widget",
      key: phoneKey().key,
    });
    // Hold the reply past the refresh timer even if the request timeout would normally run first.
    const after = clock.after;
    clock.after = (ms, fn) => after(ms === 10_000 ? 90_000 : ms, fn);
    const pending = Promise.withResolvers<void>();
    sender.answerNext(pending.promise);
    commit("change", {});
    await sender.received(1);
    commit("change", {});
    clock.advance(60_000);
    await settle();
    expect(sender.bodies).toHaveLength(1);
    pending.resolve();
    await sender.received(2);
    await settle();
    await server.close();
    await serve(record, options);
    commit("change", {});
    clock.advance(59_999);
    await settle();
    expect(sender.bodies).toHaveLength(2);
    clock.advance(1);
    await vi.waitFor(() => expect(sender.bodies).toHaveLength(3));
  });

  it.each(["device.push.clear", "device.push.set"])(
    "#108: %s without a start address still ends a running activity",
    async (command) => {
      const { begin, attach, sender, commit } = await activityPhone();
      const { turnId } = begin();
      await sender.received(1);
      const peer = await attach(turnId, "live", true);
      const choices =
        command === "device.push.clear" ? {} : { widgets: "widget", key: phoneKey().key };
      expect(await ask(peer, "call", command, choices)).toEqual({ value: null });
      commit("turn.end", { turnId, status: "finished" });
      await vi.waitFor(() =>
        expect(parsed(sender)).toContainEqual(
          expect.objectContaining({ event: "end", address: "live", turnId }),
        ),
      );
    },
  );

  it("#108: a resumed run keeps its activity and an end during recovery reaches it", async () => {
    const { begin, attach, sender, server, clock, record, commit, options } = await activityPhone();
    const first = begin();
    await sender.received(1);
    await attach(first.turnId);
    const second = begin();
    await sender.received(2);
    await attach(second.turnId, "second");
    commit("turn.hand", { turnId: second.turnId });
    await server.close();
    commit("turns.recover", {});
    expect(record.view((state) => state.turn(second.turnId)?.status)).toBe("stopped");
    await serve(record, options);
    expect(commit("turn.resume", first.on).events[0]?.kind).toBe("turn.resumed");
    await vi.waitFor(() =>
      expect(parsed(sender)[2]).toMatchObject({
        address: "second",
        turnId: second.turnId,
        event: "end",
        state: "stopped",
      }),
    );
    clock.advance(30_000);
    commit("turn.end", { turnId: first.turnId, status: "finished" });
    await vi.waitFor(() =>
      expect(parsed(sender)[3]).toMatchObject({
        address: "live",
        turnId: first.turnId,
        event: "end",
        state: "done",
      }),
    );
    expect(parsed(sender).filter((body) => body.event === "start")).toHaveLength(2);
  });

  it("#108: late tokens for successive runs in one chat attach to their own turns", async () => {
    const { begin, attach, sender, commit } = await activityPhone();
    const first = begin();
    await sender.received(1);
    commit("turn.end", { turnId: first.turnId, status: "finished" });
    const second = begin(first.taskId);
    await sender.received(2);
    await attach(second.turnId, "second");
    await attach(first.turnId, "first");
    await vi.waitFor(() =>
      expect(parsed(sender)[2]).toMatchObject({
        turnId: first.turnId,
        address: "first",
        event: "end",
      }),
    );
    commit("turn.end", { turnId: second.turnId, status: "finished" });
    await vi.waitFor(() =>
      expect(parsed(sender)[3]).toMatchObject({
        turnId: second.turnId,
        address: "second",
        event: "end",
      }),
    );
  });

  it("#108: losing a start address leaves an earlier run's update address usable", async () => {
    const { begin, attach, sender, record, commit } = await activityPhone();
    const { turnId } = begin();
    await sender.received(1);
    await attach(turnId);
    sender.answerNext(410);
    begin();
    await vi.waitFor(() =>
      expect(record.deviceRows().all()[0]!.pushChoices?.activityStart).toBeUndefined(),
    );
    commit("turn.end", { turnId, status: "finished" });
    await vi.waitFor(() =>
      expect(parsed(sender)[2]).toMatchObject({ address: "live", event: "end", turnId }),
    );
  });

  it("#7457: losing the alert address leaves widgets and running activities working across restart", async () => {
    const key = activityKey;
    const { begin, attach, sender, record, commit, server, options } = await activityPhone({
      widgets: "widget",
      key: key.key,
      offKinds: [],
    });
    const { turnId } = begin();
    await sender.received(1);
    await attach(turnId);
    const taskId = commit("task.create", { botId: "bot-1" }).receipt.made[0]!;
    const messageId = commit("message.send", { taskId, text: "Hi" }).receipt.made[0]!;
    const short = record.view((state) => state.turnOfMessage(messageId))!.id;
    commit("turn.begin", { turnId: short });
    sender.answerNext(410);
    commit("turn.end", { turnId: short, status: "finished" });
    await vi.waitFor(() => expect(record.deviceRows().all()[0]!.pushAddress).toBeNull());
    expect(record.deviceRows().all()[0]).toMatchObject({
      pushKey: key.key,
      pushChoices: {
        widgets: "widget",
        activityStart: "start",
        activities: [{ turnId, address: "live" }],
      },
    });
    await server.close();
    await serve(record, options);
    commit("change", {});
    commit("turn.end", { turnId, status: "finished" });
    await settle();
    options.clock.advance(60_000);
    await vi.waitFor(() => expect(sender.bodies).toHaveLength(5));
    const bodies = parsed(sender);
    expect(bodies.filter((body) => body.address === ADDRESS)).toHaveLength(1);
    expect(bodies).toContainEqual(
      expect.objectContaining({ address: "live", event: "end", turnId }),
    );
    expect(
      JSON.parse(key.open(bodies.find((body) => body.address === "widget")!.sealed!, true)),
    ).toMatchObject({
      engineId: record.engineId,
      widgets: [],
    });
  });

  it("#108: a gone update address waits for a replacement without starting twice", async () => {
    const { begin, attach, sender, record, commit } = await activityPhone();
    const { turnId } = begin();
    await sender.received(1);
    await attach(turnId, "live", true);
    sender.answerNext(410);
    commit("turn.request", {
      turnId,
      requestId: "wait",
      kind: "question",
      status: "open",
      prompt: "Which?",
      options: [],
    });
    await vi.waitFor(() =>
      expect(parsed(sender).some((body) => body.state === "needsYou")).toBe(true),
    );
    await vi.waitFor(() =>
      expect(record.deviceRows().all()[0]!.pushChoices?.activities?.[0]).toEqual({
        turnId,
        route: expect.any(String),
        since: 0,
        sent: "working",
      }),
    );
    await attach(turnId, "fresh", true);
    await vi.waitFor(() =>
      expect(parsed(sender).at(-1)).toMatchObject({ address: "fresh", state: "needsYou" }),
    );
  });

  it("#108: the end supersedes a failed update and is retried after throttling", async () => {
    const { begin, attach, sender, clock, commit } = await activityPhone();
    const { turnId } = begin();
    await sender.received(1);
    await attach(turnId, "live", true);
    sender.answerNext(503);
    commit("turn.request", {
      turnId,
      requestId: "wait",
      kind: "question",
      status: "open",
      prompt: "Which?",
      options: [],
    });
    await settle();
    expect(parsed(sender).some((body) => body.state === "needsYou")).toBe(true);
    sender.answerNext(429);
    commit("turn.end", { turnId, status: "finished" });
    await settle();
    clock.advance(60_000);
    await settle();
    expect(
      parsed(sender)
        .filter((body) => body.event)
        .map((body) => body.state),
    ).toEqual(["working", "needsYou", "done", "done"]);
  });

  it.each(["during", "after"])(
    "#108: an end %s the last failed update gets its own retries",
    async (when) => {
      const { begin, attach, sender, clock, commit } = await activityPhone();
      const { turnId } = begin();
      await sender.received(1);
      await attach(turnId, "live", true);
      const pending = Promise.withResolvers<Response>();
      const events: string[] = [];
      const fetch = vi.spyOn(globalThis, "fetch").mockImplementation((_, init) => {
        events.push(JSON.parse(String(init?.body)).event);
        if (events.length === 6) return pending.promise;
        return Promise.resolve(new Response(null, { status: events.length === 8 ? 200 : 503 }));
      });
      onTestFinished(() => fetch.mockRestore());
      commit("turn.request", {
        turnId,
        requestId: "wait",
        kind: "question",
        status: "open",
        prompt: "Which?",
        options: [],
      });
      for (const delay of [1000, 2000, 4000, 8000, 16000]) {
        await sleep(0);
        clock.advance(delay);
      }
      expect(events).toEqual(Array(6).fill("update"));
      const end = () => commit("turn.end", { turnId, status: "finished" });
      if (when === "during") end();
      expect(events).toHaveLength(6);
      pending.resolve(new Response(null, { status: 503 }));
      await sleep(0);
      if (when === "after") end();
      await sleep(0);
      clock.advance(1000);
      expect(events.slice(6)).toEqual(["end", "end"]);
    },
  );

  it("#108: simultaneous ends that find the activity pool busy are delivered later", async () => {
    const { begin, attach, sender, clock, commit } = await activityPhone();
    const turns: string[] = [];
    for (let n = 0; n < 5; n++) {
      const { turnId } = begin();
      turns.push(turnId);
      await sender.received(n + 1);
      await attach(turnId, "live-" + n);
    }
    for (const turnId of turns) commit("turn.end", { turnId, status: "finished" });
    const ends = () =>
      parsed(sender)
        .filter((body) => body.event === "end")
        .map((body) => body.turnId);
    await vi.waitFor(() => expect(ends()).toHaveLength(4));
    clock.advance(1000);
    await vi.waitFor(() => expect(ends().sort()).toEqual([...turns].sort()));
  });

  it("#108: a lost start response never causes a second start, even after restart", async () => {
    const { begin, sender, clock, server, record, commit, options } = await activityPhone();
    sender.answerNext("lost");
    const { on } = begin();
    await sender.received(1);
    await settle();
    clock.advance(60_000);
    await server.close();
    commit("turns.recover", {});
    await serve(record, options);
    commit("turn.resume", on);
    clock.advance(30_000);
    await settle();
    expect(sender.bodies).toHaveLength(1);
  });

  it("#108: a full pool of widget pushes leaves every alert slot free", async () => {
    const bodies: Frame[] = [];
    const fetch = vi.spyOn(globalThis, "fetch").mockImplementation((_, init) => {
      bodies.push(JSON.parse(String(init?.body)) as Frame);
      return new Promise<Response>(() => {});
    });
    onTestFinished(() => fetch.mockRestore());
    const notifier = createPushNotifier({
      url: "https://sender.invalid",
      clock: manualClock(),
      gone: () => {},
      kept: () => undefined,
    });
    onTestFinished(() => notifier.close());
    for (let i = 0; i < PUSH_MAX_IN_FLIGHT; i++) void notifier.post({ address: "widget" });
    notifier.notify(
      Array.from({ length: PUSH_MAX_IN_FLIGHT }, (_, i) => ({
        id: String(i),
        address: "alert",
        key: null,
      })),
      { engineId: "engine", taskId: "task", botId: "bot", kind: "approval" },
    );
    expect(bodies.filter((body) => body.kind === "approval")).toHaveLength(PUSH_MAX_IN_FLIGHT);
  });

  it("#7457: one App write reaches a closed phone in one snapshot of both widgets", async () => {
    const s = await appSetUp();
    const id = s.make();
    s.ok("app.save", { appId: id });
    for (const name of ["First", "Second"]) {
      s.ok("widget.make", {
        botId: "pip",
        taskId: s.taskId,
        design: { name, sizes: { small: { type: "text", text: "{n}" } } },
        data: { values: {} },
        app: { id, values: { n: { in: "sets", take: "count" } } },
      });
    }
    const sender = await standInSender();
    const clock = manualClock();
    const key = phoneKey();
    const { port } = await serve(s.record(), {
      clock,
      push: { url: sender.url, widgets: (state) => state.shellWidgets() },
    });
    await closedDevice(port, await owner(port), ADDRESS, { widgets: "widget", key: key.key });
    s.add(id, "one");
    await sender.received(1);
    const snapshot = JSON.parse(key.open(parsed(sender)[0]!.sealed!, true));
    const changed = { widget: { moments: [{ sizes: { small: { text: "1" } } }] } };
    expect(snapshot.widgets).toMatchObject([changed, changed]);
    await settle();
    clock.advance(60_000);
    await settle();
    expect(sender.bodies).toHaveLength(1);
  });

  it("#7457: retries only the newest widget snapshot after throttling, failure or a lost answer", async () => {
    const sender = await standInSender();
    const record = testRecord(undefined, {
      deciders: {
        change: () => ({ events: [{ kind: "widget.changed", payload: {} }], effects: [] }),
      },
      projectors: { "widget.changed": () => {} },
    });
    const clock = manualClock();
    const key = phoneKey();
    let name = "First";
    const widgets = () => [
      {
        id: "one",
        botId: "bot-1",
        taskId: "task",
        appId: "water",
        widget: {
          name,
          tint: "green" as const,
          fill: "plain" as const,
          asOf: 0,
          moments: [],
        },
      },
    ];
    const { port } = await serve(record, { clock, push: { url: sender.url, widgets } });
    const me = await owner(port);
    const phone = await pairDevice(port, me);
    await markOwn(me, phone.peer, phone.id);
    expect(
      await ask(phone.peer, "call", "device.push.set", {
        address: ADDRESS,
        widgets: "widget",
        key: key.key,
      }),
    ).toEqual({ value: null });
    await closeDevice(me, phone);
    const change = () =>
      record.commit({ id: String(++ids), kind: "change", payload: {}, at: clock.now() });
    for (const answer of [429, 503, "lost"] as const) {
      const before = sender.bodies.length;
      sender.answerNext(answer);
      change();
      await sender.received(before + 1);
      await settle();
      name = String(answer);
      clock.advance(59_999);
      expect(sender.bodies).toHaveLength(before + 1);
      clock.advance(1);
      await vi.waitFor(() => expect(sender.bodies).toHaveLength(before + 2));
      expect(JSON.parse(key.open(parsed(sender).at(-1)!.sealed!, true))).toEqual({
        engineId: record.engineId,
        sequence: record.sequence,
        startedAt: 0,
        asOf: clock.now(),
        revision: expect.any(Number),
        widgets: widgets(),
        working: [],
      });
      await settle();
      clock.advance(60_000);
    }
  });

  it("#7457: a long chart fits and an oversized set still sends current widgets", async () => {
    const sender = await standInSender();
    const clock = manualClock();
    const key = phoneKey();
    const record = testRecord();
    const { port } = await serve(record, { clock, push: { url: sender.url } });
    const me = await owner(port);
    await closedDevice(port, me, ADDRESS, { widgets: "widget", key: key.key });
    const botId = "bot-1";
    const taskId = await newTask(me, botId);
    const make = (name: string, labels: string[]) => {
      const design = { name, sizes: { small: { type: "chart", points: "{points}" } } };
      const values = { points: labels.map((label, i) => [label, i]) };
      const later = Array.from({ length: 16 }, (_, i) => ({ at: 2e12 + i, values: {} }));
      const payload = { botId, taskId, design, data: { values, later } };
      expect(
        record.commit({ id: String(++ids), kind: "widget.make", payload, at: clock.now() }).receipt
          .error,
      ).toBeNull();
    };
    make("First", Array(120).fill("Monday morning"));
    await vi.waitFor(() => expect(sender.bodies).toHaveLength(1));
    const read = () => JSON.parse(key.open(parsed(sender).at(-1)!.sealed!, true)).widgets;
    expect(read()[0].widget.moments).toHaveLength(17);
    for (let i = 0; i < 11; i++)
      make(
        String(i),
        Array.from({ length: 120 }, () => randomBytes(40).toString("base64url")),
      );
    clock.advance(60_000);
    await vi.waitFor(() => expect(sender.bodies).toHaveLength(2));
    expect(read()[0].widget.name).toBe("First");
    expect(read()[0].widget.moments).toHaveLength(1);
    expect(read().length).toBeLessThan(12);
  });

  it("#7457: clearing or revoking a phone cancels its pending widget timer", async () => {
    const sender = await standInSender();
    const record = testRecord(undefined, {
      deciders: {
        change: () => ({ events: [{ kind: "widget.changed", payload: {} }], effects: [] }),
      },
      projectors: { "widget.changed": () => {} },
    });
    const clock = manualClock();
    const after = clock.after;
    const cancellations: ReturnType<typeof vi.fn>[] = [];
    clock.after = (ms, fn) => {
      const cancel = vi.fn(after(ms, fn));
      if (ms === 60_000) cancellations.push(cancel);
      return cancel;
    };
    const { port } = await serve(record, { clock, push: { url: sender.url, widgets: () => [] } });
    const me = await owner(port);
    const phone = await pairDevice(port, me);
    await markOwn(me, phone.peer, phone.id);
    for (const clear of [true, false]) {
      await ask(phone.peer, "call", "device.push.set", {
        address: ADDRESS,
        widgets: "widget",
        key: phoneKey().key,
      });
      const before = cancellations.length;
      record.commit({ id: String(++ids), kind: "change", payload: {}, at: clock.now() });
      if (clear) await ask(phone.peer, "call", "device.push.clear");
      else await ask(me, "call", "device.revoke", { deviceId: phone.id });
      expect(cancellations[before]).toHaveBeenCalledOnce();
    }
  });

  it("#7457: an old sender pauses new pushes for this phone until it registers again", async () => {
    const sender = await standInSender();
    const record = testRecord(undefined, {
      deciders: {
        change: () => ({ events: [{ kind: "widget.changed", payload: {} }], effects: [] }),
      },
      projectors: { "widget.changed": () => {} },
    });
    const clock = manualClock();
    const { port } = await serve(record, { clock, push: { url: sender.url, widgets: () => [] } });
    const me = await owner(port);
    const { peer, id } = await pairDevice(port, me);
    await markOwn(me, peer, id);
    const registration = {
      address: ADDRESS,
      widgets: "widgets",
      activityStart: "start",
      key: phoneKey().key,
    };
    for (const bad of [
      { widgets: "" },
      { activityStart: 1 },
      { key: null },
      { widgets: "x".repeat(513) },
    ]) {
      expect(
        await ask(peer, "call", "device.push.set", { ...registration, ...bad }),
      ).toHaveProperty("refused");
    }
    const change = () =>
      record.commit({ id: String(++ids), kind: "change", payload: {}, at: clock.now() });
    for (const status of [400, 404] as const) {
      expect(await ask(peer, "call", "device.push.set", registration)).toEqual({ value: null });
      sender.answerNext(status);
      const before = sender.bodies.length;
      change();
      await vi.waitFor(() =>
        expect(record.deviceRows().all()[0]).toMatchObject({
          pushAddress: ADDRESS,
          pushKey: registration.key,
          pushChoices: { widgetSentAt: clock.now() },
        }),
      );
      change();
      clock.advance(60_000);
      await settle();
      expect(sender.bodies).toHaveLength(before + 1);
    }
  });

  it("#7457: a closed phone hears which bots work once a run has lasted, and that it ended, not of a short one", async () => {
    const sender = await standInSender();
    const { engine, me, clock } = await engineWith([[HOLD, HOLD, HOLD, HOLD]], {
      pushUrl: sender.url,
    });
    const { taskId } = await botAndTask(me);
    const { key, open } = phoneKey();
    const phone = await pairDevice(engine.port, me);
    await markOwn(me, phone.peer, phone.id);
    await ask(phone.peer, "call", "device.push.set", { widgets: "widget", key });
    const run = async () => (await message(me, taskId, "turn.began")).payload.turnId as string;
    const stop = async (turnId: string) => {
      await command(me, "turn.stop", { turnId });
      await eventOf(me, taskId, "turn.ended");
    };
    const working = async (count: number) => {
      await sender.received(count);
      await settle();
      return JSON.parse(open(parsed(sender)[count - 1]!.sealed!, true)).working;
    };

    // It ends on a phone that showed it, however short it was.
    const seen = await run();
    clock.advance(61_000);
    await closeDevice(me, phone);
    await settle();
    expect(sender.bodies).toHaveLength(0);
    await stop(seen);
    expect(await working(1)).toEqual([]);
    clock.advance(60_000);

    await stop(await run());
    clock.advance(31_000);
    await settle();
    expect(sender.bodies).toHaveLength(1);

    const long = await run();
    clock.advance(31_000);
    expect(await working(2)).toEqual([
      {
        botId: expect.any(String),
        taskId,
        turnId: long,
        state: "working",
        since: expect.any(Number),
      },
    ]);
    await stop(long);
    clock.advance(60_000);
    expect(await working(3)).toEqual([]);
    // Heard from, so the clock's next minute doesn't end this connection as a quiet one.
    await ask(me, "read", "devices.list");
    clock.advance(60_000);

    // The app showed this one before it closed, though no list ever named it.
    const again = await connect(engine.port);
    again.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: phone.token });
    expect(await again.next()).toMatchObject({ t: "welcome" });
    const short = await run();
    await closeDevice(me, { peer: again, id: phone.id });
    await stop(short);
    expect(await working(4)).toEqual([]);
  });

  it("#108: a long run waits for the phone to disconnect and a late token gets its end", async () => {
    const sender = await standInSender();
    const { engine, me, clock } = await engineWith([[HOLD]], { pushUrl: sender.url });
    const { taskId } = await botAndTask(me);
    const phone = await pairDevice(engine.port, me);
    expect(
      await ask(phone.peer, "call", "device.push.set", {
        address: ADDRESS,
        activityStart: "start",
        key: activityKey.key,
        offKinds: ["finished"],
        botCode: true,
      }),
    ).toEqual({ value: null });
    const { payload } = await message(me, taskId, "turn.began");
    clock.advance(31_000);
    await settle();
    expect(sender.bodies).toHaveLength(0);
    await closeDevice(me, phone);
    await sender.received(1);
    expect(parsed(sender)[0]).toMatchObject({
      address: "start",
      event: "start",
      state: "working",
      taskId,
    });
    await command(me, "turn.stop", { turnId: payload.turnId });
    await eventOf(me, taskId, "turn.ended");
    const again = await connect(engine.port);
    again.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: phone.token });
    expect(await again.next()).toMatchObject({ t: "welcome" });
    expect(
      await ask(again, "call", "device.activity.set", { taskId, address: "live" }),
    ).toHaveProperty("refused");
    expect(
      await ask(again, "call", "device.activity.set", { turnId: payload.turnId, address: "live" }),
    ).toEqual({
      value: null,
    });
    await sender.received(2);
    expect(parsed(sender)[1]).toMatchObject({ address: "live", event: "end", state: "stopped" });
  });

  it("sends each kind once, with an empty bot name, to a device with an address and no socket", async () => {
    const sender = await standInSender();
    const { engine, me, lines } = await engineWith([[say("Done"), FAIL, APPROVAL], [QUESTION]], {
      pushUrl: sender.url,
    });
    const { botId, taskId } = await botAndTask(me);
    await closedDevice(engine.port, me);
    const expected = (kind: string, task = taskId) => ({
      address: ADDRESS,
      kind,
      engineId: engine.engineId,
      botId,
      taskId: task,
      botName: "",
    });

    await message(me, taskId);
    await sender.received(1);
    expect(parsed(sender)).toEqual([expected("finished")]);
    expect((await message(me, taskId)).payload.status).toBe("failed");
    await sender.received(2);
    expect(parsed(sender)[1]).toEqual(expected("failed"));
    await message(me, taskId, "request.changed");
    await sender.received(3);
    expect(parsed(sender)[2]).toEqual(expected("approval"));
    const other = await newTask(me, botId);
    await message(me, other, "request.changed");
    await sender.received(4);
    expect(parsed(sender)[3]).toEqual(expected("question", other));
    await settle();
    expect(sender.bodies).toHaveLength(4);
    for (const words of ["Done", "Private", "Hi", "Ada"]) {
      expect(sender.bodies.join("\n")).not.toContain(words);
    }
    expect(lines.join("\n")).not.toContain(ADDRESS);
  });

  it("F-709: seals each brief to the device's own key, with no word of it nor the bot's name in the body", async () => {
    const sender = await standInSender();
    const reply = "Cleared 14 GB of old transcodes on the media box. Then I slept.";
    const sessions = [[say(reply), FAIL, APPROVAL], [QUESTION]];
    const { engine, me } = await engineWith(sessions, { pushUrl: sender.url });
    const { botId, taskId } = await botAndTask(me);
    const phone = phoneKey();
    const device = await pairDevice(engine.port, me);
    await ask(device.peer, "call", "device.push.set", { address: ADDRESS, key: phone.key });
    await closeDevice(me, device);
    // A device that gave no key gets the same moments with no brief.
    await closedDevice(engine.port, me, "keyless-address");

    await message(me, taskId);
    await sender.received(2);
    // Each notification goes over its own request. Let both devices receive this
    // event before starting the next one so the assertions can follow the turns.
    await message(me, taskId);
    await sender.received(4);
    await message(me, taskId, "request.changed");
    await sender.received(6);
    const other = await newTask(me, botId);
    await message(me, other, "request.changed");
    await sender.received(8);
    await settle();
    expect(sender.bodies).toHaveLength(8);
    for (const address of [ADDRESS, "keyless-address"]) {
      const bodies = parsed(sender).filter((body) => body.address === address);
      const base = { address, engineId: engine.engineId, botId, taskId, botName: "" };
      const keyed = address === ADDRESS;
      expect(bodies).toEqual([
        { ...base, kind: "finished", ...(keyed && { brief: expect.any(String) }) },
        { ...base, kind: "failed" },
        { ...base, kind: "approval", ...(keyed && { brief: expect.any(String) }) },
        { ...base, kind: "question", taskId: other, ...(keyed && { brief: expect.any(String) }) },
      ]);
      if (keyed) {
        expect(phone.open(bodies[0]!.brief!)).toBe(reply);
        expect(phone.open(bodies[2]!.brief!)).toBe("Wants to run a command");
        expect(phone.open(bodies[3]!.brief!)).toBe("Private question?");
      }
    }
  });

  it("#6376: a device that asked for it is sent a code for the bot, also after a restart, and nothing it gave the engine to make that from", async () => {
    const sender = await standInSender();
    const home = join(tempDir("engine-push-"), "home");
    const options = { pushUrl: sender.url, home };
    const first = await engineWith([[ANSWERABLE]], options);
    const { botId, taskId } = await botAndTask(first.me);
    const phones = { one: phoneKey(), two: phoneKey() };
    const { engineId } = first.engine;
    const devices = [
      { address: "one", key: phones.one.key, botCode: true },
      { address: "two", key: phones.two.key, botCode: true },
      { address: "keyless", botCode: true },
      { address: "before", key: phoneKey().key },
      { address: "before-keyless" },
    ];
    const texts: string[] = [];
    for (const { address, ...given } of devices) {
      const device = await closedDevice(first.engine.port, first.me, address, given);
      texts.push(...device.peer.texts);
    }
    const codes = [phones.one, phones.two].map(({ key }) => botCodeOf(key.auth, engineId, botId));
    const expected = {
      ...{ one: codes[0], two: codes[1], keyless: taskId },
      ...{ before: botId, "before-keyless": botId },
    };
    /** By address, what stands for the bot in the last body sent there. */
    const sentAs = () =>
      Object.fromEntries(parsed(sender).map((body) => [body.address, body.botId] as const));

    await message(first.me, taskId, "request.changed");
    await sender.received(5);
    expect(sentAs()).toEqual(expected);
    const listed = await ask(first.me, "read", "devices.list");
    await first.engine.close();

    const second = await engineWith([[say("Again")]], options);
    second.me.send({ t: "follow", stream: "task", taskId });
    await until(second.me, (frame) => frame.t === "task.snapshot" && frame.taskId === taskId);
    await message(second.me, taskId);
    await sender.received(10);
    expect(parsed(sender).slice(5)).toHaveLength(5);
    expect(sentAs()).toEqual(expected);
    await second.engine.close();

    // What it is made from is in no part of what was sent, the sealed words among them.
    for (const [address, { key, open }] of Object.entries(phones)) {
      const briefs = parsed(sender).flatMap((body) =>
        body.address === address && body.brief !== undefined ? [open(body.brief)] : [],
      );
      expect(briefs).toEqual(["Wants to run a command", "Again"]);
      expect([...sender.bodies, ...briefs].join("\n")).not.toContain(key.auth);
    }
    // Nor is it, or the code, in what the engine says, logs or keeps of what happened.
    const db = new DatabaseSync(join(home, "record.sqlite"), { readOnly: true });
    onTestFinished(() => db.close());
    const kept = ["events", "effects", "receipts"].flatMap((table) =>
      db.prepare(`SELECT * FROM ${table}`).all(),
    );
    const said = [first.me.texts, second.me.texts, texts, first.lines, second.lines].flat();
    const all = JSON.stringify([kept, said, listed]);
    for (const secret of [phones.one.key.auth, phones.two.key.auth, ...codes])
      expect(all).not.toContain(secret);
  });

  it("#3754: names an answerable approval to a device that may answer it, whose answer resolves it as the card's does", async () => {
    const sender = await standInSender();
    const { engine, me } = await engineWith([[ANSWERABLE], [ANSWERABLE], [APPROVAL]], {
      pushUrl: sender.url,
    });
    const { botId, taskId } = await botAndTask(me);
    const made = await ask(me, "call", "device.code.create");
    const { code } = (made as { value: { code: string } }).value;
    const phone = await connect(engine.port);
    phone.send({ t: "hello", protocol: ENGINE_PROTOCOL, pair: { code, name: "Phone" } });
    const { device } = (await phone.next()) as { device: { id: string; token: string } };
    await ask(phone, "call", "device.push.set", { address: ADDRESS, key: phoneKey().key });
    await closeDevice(me, { peer: phone, id: device.id });

    const raised = await message(me, taskId, "request.changed");
    await sender.received(1);
    const { turnId, requestId } = raised.payload as { turnId: string; requestId: string };
    expect(parsed(sender)[0]).toEqual({
      address: ADDRESS,
      kind: "approval",
      engineId: engine.engineId,
      botId,
      taskId,
      botName: "",
      turnId,
      requestId,
      brief: expect.any(String),
    });
    // An approval that can't be allowed once is not named: its notification only opens the task.
    const plain = await newTask(me, botId);
    const other = await newTask(me, botId);
    await message(me, plain, "request.changed");
    await message(me, other, "request.changed");
    await sender.received(3);
    expect(parsed(sender).map((body) => [body.taskId, "requestId" in body])).toEqual([
      [taskId, true],
      [plain, true],
      [other, false],
    ]);

    // The notification's "Don't allow", from the phone's own session, and the card's on the Mac.
    const again = await connect(engine.port);
    again.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: device.token });
    expect(await again.next()).toMatchObject({ t: "welcome" });
    const answer = { optionId: "decline" };
    await command(again, "request.answer", { turnId, requestId, answer });
    const card = parsed(sender)[1]!;
    await command(me, "request.answer", { turnId: card.turnId, requestId: card.requestId, answer });
    /** The approval's answer and its turn's end, once the turn has ended, as a snapshot shows them. */
    const outcome = async (task: string) => {
      for (;;) {
        const view = await owner(engine.port);
        view.send({ t: "follow", stream: "task", taskId: task });
        const shown = await until(view, (f) => f.t === "task.snapshot" && f.taskId === task);
        view.socket.close();
        const [request] = shown.requests as { status: string; answer: unknown }[];
        const [turn] = shown.turns as { status: string }[];
        if (turn?.status !== "running") return [request?.status, request?.answer, turn?.status];
        await sleep(5);
      }
    };
    expect(await outcome(taskId)).toEqual(["answered", answer, "finished"]);
    expect(await outcome(plain)).toEqual(await outcome(taskId));
  });

  it("#3754: never names a tool's approval to a phone, connector or Codex's bare name, so its notification only opens the task", async () => {
    const sender = await standInSender();
    const { engine, me } = await engineWith([[CONNECTOR], [BARE_TOOL]], { pushUrl: sender.url });
    const { botId, taskId } = await botAndTask(me);
    const made = await ask(me, "call", "device.code.create");
    const { code } = (made as { value: { code: string } }).value;
    const phone = await connect(engine.port);
    phone.send({ t: "hello", protocol: ENGINE_PROTOCOL, pair: { code, name: "Phone" } });
    const { device } = (await phone.next()) as { device: { id: string; token: string } };
    await ask(phone, "call", "device.push.set", { address: ADDRESS, key: phoneKey().key });
    await closeDevice(me, { peer: phone, id: device.id });

    await message(me, taskId, "request.changed");
    const other = await newTask(me, botId);
    await message(me, other, "request.changed");
    await sender.received(2);
    const bodies = parsed(sender);
    expect(bodies.map((body) => body.taskId)).toEqual([taskId, other]);
    for (const body of bodies) {
      expect(body).toMatchObject({ kind: "approval", brief: expect.any(String) });
      expect(body).not.toHaveProperty("turnId");
      expect(body).not.toHaveProperty("requestId");
    }
  });

  it("#3754: names an approval only to a device that may answer it and is sent the words of what it allows", async () => {
    const sender = await standInSender();
    const home = join(tempDir("engine-push-"), "home");
    const first = await engineWith([], { pushUrl: sender.url, home });
    const { botId, taskId } = await botAndTask(first.me);
    const words = phoneKey();
    const devices: Record<string, string> = {};
    for (const [address, key] of [
      ["read-only", phoneKey().key],
      ["no-words", null],
      ["answers", words.key],
    ] as const) {
      const device = await pairDevice(first.engine.port, first.me);
      await ask(device.peer, "call", "device.push.set", { address, ...(key && { key }) });
      await closeDevice(first.me, device);
      devices[address] = device.id;
    }
    await first.engine.close();
    // A device kept from before with a session that reads and nothing more.
    const db = new DatabaseSync(join(home, "record.sqlite"));
    db.prepare("UPDATE devices SET scopes_json = ? WHERE id = ?").run(
      JSON.stringify(["read"]),
      devices["read-only"]!,
    );
    db.close();

    const second = await engineWith([[ANSWERABLE]], { pushUrl: sender.url, home });
    second.me.send({ t: "follow", stream: "task", taskId });
    await until(second.me, (frame) => frame.t === "task.snapshot" && frame.taskId === taskId);
    const raised = await message(second.me, taskId, "request.changed");
    const { turnId, requestId } = raised.payload as { turnId: string; requestId: string };
    await sender.received(3);
    const by = Object.fromEntries(parsed(sender).map((body) => [body.address, body]));
    const base = { kind: "approval", engineId: second.engine.engineId, botId, taskId, botName: "" };
    expect(by["read-only"]).toEqual({ ...base, address: "read-only", brief: expect.any(String) });
    expect(by["no-words"]).toEqual({ ...base, address: "no-words" });
    expect(by.answers).toEqual({
      ...base,
      address: "answers",
      turnId,
      requestId,
      brief: expect.any(String),
    });
    expect(words.open(by.answers!.brief!)).toBe("Wants to run a command");
  });

  it("#3617: on a team, an approval goes only to those who may allow it, a question to the person whose chat it is, and neither to a device the owner has yet to mark", async () => {
    const sender = await standInSender();
    const home = join(tempDir("engine-push-"), "home");
    const first = await engineWith([], { pushUrl: sender.url, home });
    const { botId } = await botAndTask(first.me);
    const devices: Record<string, string> = {};
    for (const address of ["marked", "nobody", "unclaimed", "manager", "member", "removed"]) {
      const device = await closedDevice(first.engine.port, first.me, address, {
        key: phoneKey().key,
      });
      devices[address] = device.id;
    }
    // The Member's other device, which they write from.
    const other = await pairDevice(first.engine.port, first.me);
    await first.engine.close();
    const db = new DatabaseSync(join(home, "record.sqlite"));
    db.prepare("UPDATE devices SET owner_device = 1 WHERE id = ?").run(devices.marked!);
    for (const role of ["manager", "member", "removed"]) {
      addPerson(db, role, role === "removed" ? "manager" : role);
      db.prepare("UPDATE devices SET person_id = ? WHERE id = ?").run(role, devices[role]!);
    }
    db.prepare("UPDATE devices SET person_id = 'member' WHERE id = ?").run(other.id);
    db.exec("UPDATE people SET removed_at = 5 WHERE id = 'removed'");
    // One that joined once there was a team, with a code that names nobody: it is told of nothing.
    const joined = db.prepare("UPDATE devices SET created_at = ? WHERE id = ?");
    for (const [address, id] of Object.entries(devices))
      joined.run(address === "unclaimed" ? 2 : 0, id);
    db.close();

    const second = await engineWith([[ANSWERABLE], [CONSENT], [QUESTION], [QUESTION]], {
      pushUrl: sender.url,
      home,
    });
    let sent = 0;
    const member = await connect(second.engine.port);
    member.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: other.token });
    await until(member, (frame) => frame.t === "welcome");
    /** Who is told of the next request, in a chat of `by`'s, once as many were as should be. */
    const told = async (count: number, by = second.me) => {
      const taskId = await newTask(by, botId);
      await command(by, "message.send", { taskId, text: "Hi" });
      await eventOf(by, taskId, "request.changed");
      await sender.received((sent += count));
      await settle();
      return parsed(sender)
        .filter((body) => body.taskId === taskId)
        .map((body) => body.address)
        .sort();
    };
    expect(await told(2)).toEqual(["manager", "marked"]);
    // The use of this Mac isn't a Manager's to allow.
    expect(await told(1)).toEqual(["marked"]);
    expect(await told(1)).toEqual(["marked"]);
    expect(await told(1, member)).toEqual(["member"]);
  });

  it("#3617: on a team, a card of real work from Slack or Discord goes only to the person who sent it", async () => {
    const sender = await standInSender();
    const path = recordPath();
    const record = testRecord(path);
    const db = new DatabaseSync(path);
    onTestFinished(() => db.close());
    for (const [person, role] of [
      ["noor", "owner"],
      ["kit", "manager"],
      ["sam", "member"],
    ] as const) {
      addPerson(db, person, role);
      addDevice(record, db, person, ["read", "operate", "manage"]);
    }
    addDevice(record, db, null, ["read", "operate", "manage"], true);
    addDevice(record, db, null, ["read", "operate", "manage"]);
    db.exec(`UPDATE devices SET push_address =
      CASE WHEN owner_device = 1 THEN 'marked' ELSE ifnull(person_id, 'nobody') END`);
    await serve(record, { clock: manualClock(), push: { url: sender.url } });
    const commit = (kind: string, payload: Frame) => {
      const from = { allowed: "owner", owner: true } as const;
      const { receipt } = record.commit({ id: `c-${++ids}`, kind, payload, at: 1, from });
      expect(receipt.status, `${kind}: ${receipt.error}`).toBe("accepted");
      return receipt.made[0]!;
    };
    const taskId = commit("task.create", { botId: "bot-1", title: "Plan" });
    const messageId = commit("message.send", { taskId, text: "Hi" });
    const turnId = record.snapshot(taskId).turns[0]!.id;
    commit("turn.begin", { turnId });
    /** Who is told of a new card in the turn, once as many were as should be. */
    const told = async (requestId: string, count: number) => {
      const before = sender.bodies.length;
      const { id: _, type: __, ...card } = ANSWERABLE[0] as unknown as Frame;
      commit("turn.request", { turnId, requestId, ...card, status: "open" });
      await sender.received(before + count);
      await settle();
      return parsed(sender)
        .slice(before)
        .map((body) => body.address)
        .sort();
    };
    expect(await told("typed", 3)).toEqual(["kit", "marked", "noor"]);
    // The same turn, once its message is one the owner sent from their private chat there.
    db.prepare(
      `INSERT INTO chat_links (id, service, installation_id, workspace_id, place_id, sender_id,
         person_id, bot_id, audience, name, linked_at, work)
       SELECT 'link', 'slack', 'app', 'studio', 'D1', 'U1', person_id, 'bot-1', 'private', 'Theo',
         1, 1 FROM messages WHERE id = ?`,
    ).run(messageId);
    db.prepare(
      `INSERT INTO chat_events (link_id, workspace_id, event_id, received_at, provider_at,
         message_id, state)
       VALUES ('link', 'studio', 'one', 1, 1, ?, 'running')`,
    ).run(messageId);
    db.prepare("UPDATE messages SET via = 'slack', work = 1 WHERE id = ?").run(messageId);
    expect(await told("sent-there", 1)).toEqual(["marked"]);
  });

  describe("#3617: who is told of what happens in a chat", () => {
    const FROM = {
      me: { allowed: "owner", owner: true },
      noor: { allowed: "manage", owner: false, person: "noor" },
      kit: { allowed: "manage", owner: false, person: "kit" },
      sam: { allowed: "operate", owner: false, person: "sam" },
    } satisfies Record<string, From>;

    /** An engine with a closed device of each person's, one marked as the owner's and one nobody's. */
    async function people(team = true) {
      const sender = await standInSender();
      const path = recordPath();
      const record = testRecord(path);
      const db = new DatabaseSync(path);
      onTestFinished(() => db.close());
      const tokens = new Map<string, string>();
      for (const [person, role] of [
        ["noor", "owner"],
        ["kit", "manager"],
        ["sam", "member"],
      ] as const) {
        if (!team) break;
        addPerson(db, person, role);
        tokens.set(person, addDevice(record, db, person, ["read", "operate", "manage"]));
      }
      addDevice(record, db, null, ["read", "operate", "manage"], true);
      addDevice(record, db, null, ["read", "operate", "manage"]);
      db.exec(`UPDATE devices SET push_address =
        CASE WHEN owner_device = 1 THEN 'marked' ELSE ifnull(person_id, 'nobody') END`);
      const clock = manualClock();
      const { port } = await serve(record, { clock, push: { url: sender.url } });
      const commit = (kind: string, payload: Frame, from: From = FROM.me) => {
        const done = record.commit({ id: `w-${++ids}`, kind, payload, at: ids, from });
        expect(done.receipt.status, `${kind}: ${done.receipt.error}`).toBe("accepted");
        return done;
      };
      const chat = (from: From) => commit("task.create", { botId: "bot-1" }, from).receipt.made[0]!;
      /** The turn of a message there of `from`'s, or of the message given, running. */
      const runs = (taskId: string, from: From, said?: string) => {
        const messageId =
          said ?? commit("message.send", { taskId, text: "Hi" }, from).receipt.made[0]!;
        const turnId = record.view((state) => state.turnOfMessage(messageId))!.id;
        commit("turn.begin", { turnId });
        return turnId;
      };
      /** Who is told of what `happens`, each with its kind, once as many were as should be. */
      const told = async (count: number, happens: () => unknown) => {
        const before = sender.bodies.length;
        happens();
        await sender.received(before + count);
        await settle();
        return parsed(sender)
          .slice(before)
          .map((body) => `${body.kind} ${body.address}`)
          .sort();
      };
      const end = (turnId: string, more: Frame = { status: "finished" }) =>
        commit("turn.end", { turnId, ...more });
      const ask = (turnId: string, kind: "question" | "approval", more: Frame = {}) => {
        const options = ["allow_once", "decline"].map((id) => ({ id, label: id }));
        const card = { kind, prompt: "Which?", options, status: "open", ...more };
        commit("turn.request", { turnId, requestId: `r-${++ids}`, ...card });
      };
      return { record, db, commit, chat, runs, told, end, ask, clock, port, tokens, sender };
    }

    it("#8894: a phone whose network went is told of a reply unread for its own person", async () => {
      const { db, chat, runs, told, end, clock, port, tokens } = await people();
      const me = await owner(port);
      const phone = await connect(port);
      phone.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: tokens.get("sam") });
      expect(await phone.next()).toMatchObject({ t: "welcome" });
      phone.socket.pause();
      const turnId = runs(chat(FROM.sam), FROM.sam);
      expect(await told(0, () => end(turnId))).toEqual([]);
      const { id } = db.prepare("SELECT id FROM devices WHERE person_id = 'sam'").get()!;
      expect(await told(1, () => cutOff(me, clock, String(id)))).toEqual(["finished sam"]);
    });

    it("#7276: a retry goes only to people who can still answer this approval", async () => {
      const { chat, runs, ask, commit, sender, clock } = await people();
      const turn = runs(chat(FROM.sam), FROM.sam);
      const timers = vi.spyOn(clock, "after");
      for (let i = 0; i < 3; i++) sender.answerNext(503);
      ask(turn, "approval");
      await expect
        .poll(() => timers.mock.calls.filter(([ms]) => ms === PUSH_RETRY_MS).length)
        .toBe(3);
      commit("person.role.set", { personId: "kit", role: "member" });
      clock.advance(PUSH_RETRY_MS);
      await sender.received(5);
      await settle();
      const addresses = parsed(sender).map((body) => body.address);
      expect(addresses.slice(0, 3).sort()).toEqual(["kit", "marked", "noor"]);
      expect(addresses.slice(3).sort()).toEqual(["marked", "noor"]);
    });

    it("#7276: a question is sent again while it still waits, also once its run ended, and not once it was skipped", async () => {
      for (const skipped of [false, true]) {
        const { chat, runs, ask, end, commit, sender, clock } = await people();
        const turnId = runs(chat(FROM.sam), FROM.sam);
        const timers = vi.spyOn(clock, "after");
        sender.answerNext(503);
        ask(turnId, "question", { requestId: "q1" });
        await expect.poll(() => timers.mock.calls.map(([ms]) => ms)).toContain(PUSH_RETRY_MS);
        const skip = { turnId, requestId: "q1", answer: { optionId: "decline" } };
        if (skipped) commit("request.answer", skip, FROM.sam);
        else end(turnId);
        clock.advance(PUSH_RETRY_MS);
        if (!skipped) await sender.received(3);
        await settle();
        const questions = parsed(sender).filter((body) => body.kind === "question");
        expect(questions).toHaveLength(skipped ? 1 : 2);
        for (const each of questions) {
          expect(each).not.toHaveProperty("requestId");
          expect(each).not.toHaveProperty("waiting");
        }
      }
    });

    it("#7276: an approval isn't sent again once its run was stopped or ended", async () => {
      for (const how of ["stopped", "ended"]) {
        const { chat, runs, ask, end, commit, sender, clock } = await people();
        const turnId = runs(chat(FROM.sam), FROM.sam);
        const timers = vi.spyOn(clock, "after");
        for (let i = 0; i < 3; i++) sender.answerNext(503);
        ask(turnId, "approval");
        await expect
          .poll(() => timers.mock.calls.filter(([ms]) => ms === PUSH_RETRY_MS).length)
          .toBe(3);
        if (how === "stopped") commit("turn.stop", { turnId }, FROM.sam);
        else end(turnId);
        clock.advance(PUSH_RETRY_MS);
        await settle();
        const approvals = parsed(sender).filter((body) => body.kind === "approval");
        expect(approvals, how).toHaveLength(3);
      }
    });

    it("#3617: how a run ended is told only to the person whose chat it is, and a removed person's chat is the original owner's", async () => {
      const { db, chat, runs, told, end } = await people();
      const failed = { status: "failed", failureKind: "other", failureMessage: "No." };
      const away = { ...failed, failureKind: "machine-away" };
      const chats = {
        me: [chat(FROM.me), "marked"],
        noor: [chat(FROM.noor), "noor"],
        kit: [chat(FROM.kit), "kit"],
        sam: [chat(FROM.sam), "sam"],
      } as const;
      for (const who of ["me", "noor", "kit", "sam"] as const) {
        const [taskId, address] = chats[who];
        for (const [kind, how] of [
          ["finished", { status: "finished" }],
          ["failed", failed],
          ["disconnected", away],
        ] as const) {
          const turnId = runs(taskId, FROM[who]);
          expect(await told(1, () => end(turnId, how)), who).toEqual([`${kind} ${address}`]);
        }
      }
      const [sams] = chats.sam;
      const turnId = runs(sams, FROM.sam);
      db.exec("UPDATE people SET removed_at = 5 WHERE id = 'sam'");
      expect(await told(1, () => end(turnId))).toEqual(["finished marked"]);
    });

    it("#3617: a routine's result is told to the person whose chat it lands in, whoever changed its time", async () => {
      const { record, commit, runs, told, end } = await people();
      const schedule = { kind: "once", at: 86_400_000 };
      const made = { botId: "bot-1", name: "Tide", text: "Look", target: "new-task", schedule };
      const checkInId = commit("checkin.create", made, FROM.kit).receipt.made[0]!;
      const later = { checkInId, schedule: { kind: "once", at: 90_000_000 } };
      commit("checkin.update", later, FROM.noor);
      const { events } = commit("checkin.run", { checkInId }, FROM.kit);
      const sent = events.find((event) => event.kind === "message.sent")!;
      const turnId = runs(String(sent.taskId), FROM.kit, String(sent.payload.messageId));
      record.commit({
        id: `w-${++ids}`,
        kind: "turn.message",
        payload: { turnId, messageId: `${turnId}/a`, text: "High at six.", whole: true },
        at: ids,
      });
      expect(await told(1, () => end(turnId))).toEqual(["routine kit"]);
    });

    it("#3617: a question is told only to the person whose chat it is, and an approval there to everyone who may allow it", async () => {
      const { chat, runs, told, ask } = await people();
      const turnId = runs(chat(FROM.sam), FROM.sam);
      expect(await told(1, () => ask(turnId, "question"))).toEqual(["question sam"]);
      expect(await told(3, () => ask(turnId, "approval"))).toEqual([
        "approval kit",
        "approval marked",
        "approval noor",
      ]);
    });

    it("#3617: a question is told to the person whose chat it is also once they are a Member, whoever's words began its run", async () => {
      const { commit, chat, runs, told, ask } = await people();
      const turnId = runs(chat(FROM.kit), FROM.me);
      commit("person.role.set", { personId: "kit", role: "member" });
      expect(await told(1, () => ask(turnId, "question"))).toEqual(["question kit"]);
    });

    it("#3617: once everyone in the team is removed the original owner is told of everything again", async () => {
      const { commit, chat, runs, told, end, ask } = await people();
      const turns = [FROM.me, FROM.kit, FROM.sam].map((from) => runs(chat(from), from));
      for (const personId of ["noor", "kit", "sam"]) commit("person.remove", { personId });
      const [mine, ...theirs] = turns;
      for (const kind of ["question", "approval"] as const) {
        expect(await told(1, () => ask(mine!, kind))).toEqual([`${kind} marked`]);
        // Their runs were asked to stop as they were removed, so these ask nothing new (#6144).
        for (const turnId of theirs) expect(await told(0, () => ask(turnId, kind))).toEqual([]);
      }
      for (const turnId of turns)
        expect(await told(1, () => end(turnId))).toEqual(["finished marked"]);
    });

    it("#3617: with one person on the engine every device is told of all of it", async () => {
      const { chat, runs, told, end, ask } = await people(false);
      const turnId = runs(chat(FROM.me), FROM.me);
      for (const kind of ["question", "approval"] as const)
        expect(await told(2, () => ask(turnId, kind))).toEqual([
          `${kind} marked`,
          `${kind} nobody`,
        ]);
      // Also of what only their own computer, or a device they marked, allows.
      const mail = {
        from: "ada@example.com",
        to: ["robin@example.com"],
        subject: "Hi",
        body: "Hi",
      };
      const email = { kind: "tool", mail: { ...mail, digest: "d", state: "waiting" } };
      for (const owners of [{ byOwner: true }, { action: email }])
        expect(await told(2, () => ask(turnId, "approval", owners))).toEqual([
          "approval marked",
          "approval nobody",
        ]);
      expect(await told(2, () => end(turnId))).toEqual(["finished marked", "finished nobody"]);
    });
  });

  it("sends nothing while the device has a socket open, nor with no sender set", async () => {
    const sender = await standInSender();
    const { engine, me } = await engineWith([[say("One"), say("Two")]], { pushUrl: sender.url });
    const { taskId } = await botAndTask(me);
    const device = await pairDevice(engine.port, me);
    await ask(device.peer, "call", "device.push.set", { address: ADDRESS });
    await message(me, taskId);
    await settle();
    expect(sender.bodies).toEqual([]);
    await closeDevice(me, device);
    await message(me, taskId);
    await sender.received(1);
    await settle();
    expect(parsed(sender).map((body) => body.kind)).toEqual(["finished"]);

    const unset = await engineWith([[say("Three")]]);
    const task = await botAndTask(unset.me);
    await closedDevice(unset.engine.port, unset.me);
    await message(unset.me, task.taskId);
    await settle();
    expect(sender.bodies).toHaveLength(1);
  });

  describe("a phone whose network went while its socket still looked open", () => {
    const setUp = async (steps: ScriptStep[][]) => {
      const sender = await standInSender();
      const { engine, me, clock } = await engineWith([steps], { pushUrl: sender.url });
      const { taskId } = await botAndTask(me);
      const device = await pairDevice(engine.port, me);
      await ask(device.peer, "call", "device.push.set", { address: ADDRESS });
      const kinds = () => parsed(sender).map((body) => body.kind);
      const open = async (peer: Peer) => {
        peer.send({ t: "follow", stream: "task", taskId });
        return (await until(peer, (frame) => frame.t === "task.snapshot")).task;
      };
      /** A message sent and answered with the chat out of the sending app's sight. */
      const answered = async () => {
        me.send({ t: "unfollow", stream: "task", taskId });
        await command(me, "message.send", { taskId, text: "Hi" });
        await settle();
      };
      return { sender, engine, me, clock, taskId, device, kinds, open, answered };
    };

    it("#8894: is told of a question asked meanwhile once its socket is cut, and once only", async () => {
      const { sender, me, clock, taskId, device, kinds } = await setUp([QUESTION]);
      device.peer.socket.pause();
      await message(me, taskId, "request.changed");
      await settle();
      expect(kinds()).toEqual([]);
      await cutOff(me, clock, device.id);
      await sender.received(1);
      await settle();
      expect(kinds()).toEqual(["question"]);
    });

    it("#8894: isn't told of a question answered before its socket is cut", async () => {
      const { me, clock, taskId, device, kinds } = await setUp([QUESTION]);
      device.peer.socket.pause();
      const { turnId, requestId } = (await message(me, taskId, "request.changed")).payload;
      const answer = { text: "Blue" };
      await command(me, "request.answer", { turnId, requestId, answer });
      await eventOf(me, taskId, "turn.ended");
      await cutOff(me, clock, device.id);
      await settle();
      expect(kinds()).toEqual([]);
    });

    it("#8894: isn't told once its quiet hours end of what came during them", async () => {
      const { me, clock, taskId, device, kinds } = await setUp([QUESTION]);
      const quiet = {
        from: { hour: 23, minute: 0 },
        to: { hour: 0, minute: 1 },
        timeZone: "UTC",
      };
      await ask(device.peer, "call", "device.push.set", { address: ADDRESS, quiet });
      device.peer.socket.pause();
      await message(me, taskId, "request.changed");
      await cutOff(me, clock, device.id);
      expect(clock.now()).toBe(60_000);
      await settle();
      expect(kinds()).toEqual([]);
    });

    it("#8894: isn't told of a question it was still there for", async () => {
      const { me, clock, taskId, device, kinds } = await setUp([QUESTION]);
      await message(me, taskId, "request.changed");
      await ask(device.peer, "read", "devices.list");
      device.peer.socket.pause();
      await cutOff(me, clock, device.id);
      await settle();
      expect(kinds()).toEqual([]);
    });

    it("#8894: is told of a reply in the chat it had open, which is unread then", async () => {
      const { sender, me, clock, device, kinds, open, answered } = await setUp([say("One")]);
      await open(device.peer);
      device.peer.socket.pause();
      await answered();
      expect(kinds()).toEqual([]);
      await cutOff(me, clock, device.id);
      await sender.received(1);
      expect(kinds()).toEqual(["finished"]);
      expect(await open(me)).toMatchObject({ unread: true });
    });

    it("#8894: isn't told of a reply in the chat it had open that was seen on another device since, which stays read", async () => {
      const { me, clock, taskId, device, kinds, open, answered } = await setUp([say("One")]);
      await open(device.peer);
      device.peer.socket.pause();
      await answered();
      await open(me);
      me.send({ t: "unfollow", stream: "task", taskId });
      await cutOff(me, clock, device.id);
      await settle();
      expect(kinds()).toEqual([]);
      expect(await open(me)).toMatchObject({ unread: false });
    });

    it("#8894: is told of a reply in a chat another device only holds out of sight", async () => {
      const { sender, me, clock, taskId, device, kinds, open, answered } = await setUp([
        say("One"),
      ]);
      await open(device.peer);
      device.peer.socket.pause();
      await answered();
      const unseen = { taskId, unseen: true };
      me.send({ t: "follow", stream: "task", taskId });
      expect(await ask(me, "call", "task.unseen", unseen)).toEqual({ value: null });
      await cutOff(me, clock, device.id);
      await sender.received(1);
      expect(kinds()).toEqual(["finished"]);
      expect(await open(me)).toMatchObject({ unread: true });
    });

    it("#8894: isn't told of a reply once a chat held out of sight on another device comes into sight", async () => {
      const { me, clock, taskId, device, kinds, open, answered } = await setUp([say("One")]);
      await open(device.peer);
      device.peer.socket.pause();
      await answered();
      me.send({ t: "follow", stream: "task", taskId });
      for (const unseen of [true, false, true])
        await ask(me, "call", "task.unseen", { taskId, unseen });
      await cutOff(me, clock, device.id);
      await settle();
      expect(kinds()).toEqual([]);
    });

    it("#8894: is told of a question that was seen on another device and not answered", async () => {
      const { sender, me, clock, taskId, device, kinds, open, answered } = await setUp([QUESTION]);
      device.peer.socket.pause();
      await answered();
      await open(me);
      me.send({ t: "unfollow", stream: "task", taskId });
      await cutOff(me, clock, device.id);
      await sender.received(1);
      expect(kinds()).toEqual(["question"]);
    });

    it("#8894: two devices that had the chat open and lost their network are both told, and it is unread", async () => {
      const { sender, engine, me, clock, device, open, answered } = await setUp([say("One")]);
      const other = await pairDevice(engine.port, me, "Tablet");
      await ask(other.peer, "call", "device.push.set", { address: "tablet" });
      for (const { peer } of [device, other]) {
        await open(peer);
        peer.socket.pause();
      }
      await answered();
      await cutOff(me, clock, device.id, other.id);
      await sender.received(2);
      const told = parsed(sender).map((body) => `${body.kind} ${body.address}`);
      expect(told.sort()).toEqual([`finished ${ADDRESS}`, "finished tablet"]);
      expect(await open(me)).toMatchObject({ unread: true });
    });

    it("#8894: a closed phone is told of a reply in the chat somebody was at on a device that lost its network", async () => {
      const { sender, engine, me, clock, taskId, device, open, answered } = await setUp([
        say("One"),
      ]);
      await closedDevice(engine.port, me, "closed-phone");
      await open(device.peer);
      await ask(device.peer, "call", "task.present", { taskId });
      device.peer.socket.pause();
      await answered();
      expect(sender.bodies).toEqual([]);
      await cutOff(me, clock, device.id);
      await sender.received(2);
      await settle();
      const told = parsed(sender).map((body) => body.address);
      expect(told.sort()).toEqual([ADDRESS, "closed-phone"].sort());
    });

    it("#8894: isn't told of a reply that a device still there had open as it came", async () => {
      const { engine, me, clock, device, kinds, open, answered } = await setUp([say("One")]);
      const other = await pairDevice(engine.port, me, "Tablet");
      for (const { peer } of [device, other]) await open(peer);
      device.peer.socket.pause();
      await answered();
      await cutOff(me, clock, device.id);
      await settle();
      expect(kinds()).toEqual([]);
      expect(await open(me)).toMatchObject({ unread: false });
    });

    it("#8894: is told only of the reply not read on another device before its socket is cut", async () => {
      const { sender, me, clock, taskId, device, kinds, answered } = await setUp([
        say("One"),
        say("Two"),
      ]);
      device.peer.socket.pause();
      await answered();
      await command(me, "task.mark", { taskId, unread: false });
      await answered();
      await cutOff(me, clock, device.id);
      await sender.received(1);
      await settle();
      expect(kinds()).toEqual(["finished"]);
    });
  });

  it("#5276: an answer in the chat somebody is at isn't sent to their phone, until they leave or the app says nothing more; a failure, a question and another chat's answer are", async () => {
    const sender = await standInSender();
    const { engine, me, clock } = await engineWith(
      [[say("One"), FAIL, say("Two"), say("Three"), say("Four"), QUESTION], [say("Five")]],
      { pushUrl: sender.url },
    );
    const { botId, taskId } = await botAndTask(me);
    await closedDevice(engine.port, me);
    const other = await newTask(me, botId);
    const present = (payload: Frame) => ask(me, "call", "task.present", payload);
    /** Each notification so far, by whether it is of the chat they are at. */
    const told = async (count: number) => {
      await sender.received(count);
      return parsed(sender).map((body) => [body.kind, body.taskId === taskId]);
    };

    // Not for a task it doesn't follow.
    expect(await present({ taskId: "none" })).toEqual({ refused: "not followed" });
    expect(await present({})).toEqual({ refused: "Bad call." });
    expect(await present({ taskId })).toEqual({ value: null });
    await message(me, taskId);
    await message(me, other);
    const sent: [string, boolean][] = [["finished", false]];
    expect(await told(1)).toEqual(sent);
    await message(me, taskId);
    expect(await told(2)).toEqual([...sent, ["failed", true]]);
    clock.jump(45_000);
    await message(me, taskId);
    expect(await told(3)).toEqual([...sent, ["failed", true], ["finished", true]]);
    await present({ taskId });
    await present({ taskId: null });
    await message(me, taskId);
    expect((await told(4)).at(-1)).toEqual(["finished", true]);
    // The chat closed, and opened again without a word of anybody there.
    await present({ taskId });
    me.send({ t: "unfollow", stream: "task", taskId });
    me.send({ t: "follow", stream: "task", taskId });
    await until(me, (frame) => frame.t === "task.snapshot" && frame.taskId === taskId);
    await message(me, taskId);
    expect((await told(5)).at(-1)).toEqual(["finished", true]);
    await present({ taskId });
    await message(me, taskId, "request.changed");
    expect((await told(6)).at(-1)).toEqual(["question", true]);
  });

  it("#5276: on a team, somebody at a chat keeps only their own phones quiet", async () => {
    const sender = await standInSender();
    const home = join(tempDir("engine-push-"), "home");
    const first = await engineWith([], { pushUrl: sender.url, home });
    const { botId } = await botAndTask(first.me);
    const phone = await closedDevice(first.engine.port, first.me, "member-phone");
    const mac = await pairDevice(first.engine.port, first.me);
    const manager = await pairDevice(first.engine.port, first.me);
    await first.engine.close();
    const db = new DatabaseSync(join(home, "record.sqlite"));
    for (const [person, role, ids] of [
      ["member", "member", [phone.id, mac.id]],
      ["manager", "manager", [manager.id]],
    ] as const) {
      addPerson(db, person, role);
      for (const id of ids)
        db.prepare("UPDATE devices SET person_id = ? WHERE id = ?").run(person, id);
    }
    db.close();
    const second = await engineWith([[say("One"), say("Two")], [say("Three")]], {
      pushUrl: sender.url,
      home,
    });
    const back = async (token: string) => {
      const peer = await connect(second.engine.port);
      peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: token });
      await until(peer, (frame) => frame.t === "welcome");
      return peer;
    };
    const theirs = await back(mac.token);
    const others = [second.me, await back(manager.token)];
    const taskId = await newTask(theirs, botId);
    const elsewhere = await newTask(theirs, botId);
    for (const peer of others) {
      peer.send({ t: "follow", stream: "task", taskId });
      await until(peer, (frame) => frame.t === "task.snapshot" && frame.taskId === taskId);
      expect(await ask(peer, "call", "task.present", { taskId })).toEqual({
        value: null,
      });
    }
    await message(theirs, taskId);
    await sender.received(1);
    expect(parsed(sender).map((body) => body.taskId)).toEqual([taskId]);
    await ask(theirs, "call", "task.present", { taskId });
    await message(theirs, taskId);
    await message(theirs, elsewhere);
    await sender.received(2);
    expect(parsed(sender).map((body) => body.taskId)).toEqual([taskId, elsewhere]);
  });

  it("sends nothing to a device after its address is cleared, it is revoked, or sharing is off", async () => {
    const sender = await standInSender();
    const { engine, me } = await engineWith([[say("One"), say("Two")]], { pushUrl: sender.url });
    const { taskId } = await botAndTask(me);
    const cleared = await pairDevice(engine.port, me);
    await ask(cleared.peer, "call", "device.push.set", { address: "cleared-address" });
    expect(await ask(cleared.peer, "call", "device.push.clear")).toEqual({ value: null });
    await closeDevice(me, cleared);
    const revoked = await closedDevice(engine.port, me, "revoked-address");
    expect(await ask(me, "call", "device.revoke", { deviceId: revoked.id })).toEqual({
      value: null,
    });
    await closedDevice(engine.port, me, "kept-address");
    await message(me, taskId);
    await sender.received(1);
    await settle();
    expect(parsed(sender).map((body) => body.address)).toEqual(["kept-address"]);

    expect(await ask(me, "call", "sharing.off")).toEqual({ value: null });
    await closedDevice(engine.port, me, "paired-again");
    await message(me, taskId);
    await sender.received(2);
    await settle();
    expect(parsed(sender).map((body) => body.address)).toEqual(["kept-address", "paired-again"]);
  });

  it("#6091: a routine's reply in the chat somebody is at isn't sent to their phone, and is once they leave", async () => {
    const sender = await standInSender();
    const { engine, me } = await engineWith([[say("One"), say("Two"), say("Three")]], {
      pushUrl: sender.url,
    });
    const { botId } = await botAndTask(me);
    await closedDevice(engine.port, me);
    const { made } = await command(me, "checkin.create", {
      botId,
      name: "Inbox",
      text: "Check the inbox.",
      schedule: { kind: "every", ms: 3_600_000, anchor: 0 },
      target: "one-task",
    });
    const checkInId = (made as string[])[0]!;
    const run = () => command(me, "checkin.run", { checkInId });
    await run();
    await sender.received(1);
    const runs = await ask(me, "read", "checkin.runs", { checkInId });
    const { taskId } = (runs as { value: { runs: { taskId: string }[] } }).value.runs[0]!;
    me.send({ t: "follow", stream: "task", taskId });
    await until(me, (frame) => frame.t === "task.snapshot" && frame.taskId === taskId);

    expect(await ask(me, "call", "task.present", { taskId })).toEqual({ value: null });
    await run();
    await eventOf(me, taskId, "turn.ended");
    await settle();
    expect(sender.bodies).toHaveLength(1);
    await ask(me, "call", "task.present", { taskId: null });
    await run();
    await sender.received(2);
    expect(parsed(sender).map((body) => [body.kind, body.taskId])).toEqual([
      ["routine", taskId],
      ["routine", taskId],
    ]);
  });

  it("#5276: sends nothing for a routine's runs skipped while its bot's plan is used up", async () => {
    const sender = await standInSender();
    const HALF = 1_800_000;
    const failure = {
      kind: "usage_limit" as const,
      message: "Used up.",
      resetsAt: new Date(4 * HALF - 1).toISOString(),
    };
    const out: ScriptStep[] = [{ type: "end", outcome: "failed", failure }];
    const sessions = [[out], [say("Checked")]];
    const { engine, me, clock } = await engineWith(sessions, { pushUrl: sender.url });
    const { botId } = await botAndTask(me);
    await closedDevice(engine.port, me);
    const { made } = await command(me, "checkin.create", {
      botId,
      name: "Inbox",
      text: "Check the inbox.",
      schedule: { kind: "every", ms: HALF, anchor: 0 },
    });
    clock.advance(HALF);
    await sender.received(1);
    for (let n = 0; n < 3; n++) clock.advance(HALF);
    await sender.received(2);
    const runs = await ask(me, "read", "checkin.runs", { checkInId: (made as string[])[0] });
    const listed = (runs as { value: { runs: { status: string }[] } }).value.runs;
    expect(listed.map((run) => run.status)).toEqual([
      "sent",
      "skipped-run-limit",
      "skipped-run-limit",
      "sent",
    ]);
    // The run that found the plan used up, and the first after its reset.
    expect(parsed(sender).map(({ kind }) => kind)).toEqual(["failed", "routine"]);
  });

  it("#8850: says that a reminder due while its bot's plan is used up failed", async () => {
    const sender = await standInSender();
    const HALF = 1_800_000;
    const failure = {
      kind: "usage_limit" as const,
      message: "Used up.",
      resetsAt: new Date(4 * HALF).toISOString(),
    };
    const out: ScriptStep[] = [{ type: "end", outcome: "failed", failure }];
    const { engine, me, clock } = await engineWith([[out], [out]], { pushUrl: sender.url });
    const { botId } = await botAndTask(me);
    await closedDevice(engine.port, me);
    for (const at of [HALF, 2 * HALF])
      await command(me, "checkin.create", {
        botId,
        name: "Pills",
        text: "Remind me to take my pills.",
        schedule: { kind: "once", at },
      });
    clock.advance(HALF);
    await sender.received(1);
    clock.advance(HALF);
    await sender.received(2);
    expect(parsed(sender).map(({ kind }) => kind)).toEqual(["failed", "failed"]);
  });

  it("sends a routine's reply once, and its question, approval and failure; a routine with no reply and a stopped turn send nothing", async () => {
    const sender = await standInSender();
    // Each run is a task of its own, its session the next; the person's task opens last.
    const sessions = [
      [[]],
      [say("Checked")],
      [FAIL],
      [QUESTION],
      [APPROVAL],
      [HOLD, say("Person's")],
    ];
    const { engine, me } = await engineWith(sessions, { pushUrl: sender.url });
    const { botId, taskId } = await botAndTask(me);
    await closedDevice(engine.port, me);
    const routine = async () => {
      const { made } = await command(me, "checkin.create", {
        botId,
        name: "Inbox",
        text: "Check the inbox.",
        schedule: { kind: "every", ms: 3_600_000, anchor: 0 },
      });
      return (made as string[])[0] as string;
    };
    const seen = new Set<string>();
    /** Runs the routine now; the task of the run, new each time. */
    const runOf = async (checkInId: string) => {
      await command(me, "checkin.run", { checkInId });
      const runs = await ask(me, "read", "checkin.runs", { checkInId });
      const listed = (runs as { value: { runs: { taskId: string }[] } }).value.runs;
      const task = listed.map((run) => run.taskId).find((id) => !seen.has(id))!;
      seen.add(task);
      return task;
    };
    /** Waits until a turn of the task has ended. */
    const ended = async (task: string) => {
      me.send({ t: "follow", stream: "task", taskId: task });
      const shown = await until(
        me,
        (frame) => frame.t === "task.snapshot" && frame.taskId === task,
      );
      const turnsShown = shown.turns as { status: string }[];
      if (turnsShown.some((turn) => ["finished", "failed", "stopped"].includes(turn.status)))
        return;
      await eventOf(me, task, "turn.ended");
    };

    const first = await routine();
    await ended(await runOf(first));
    await settle();
    expect(sender.bodies).toEqual([]);
    const replied = await runOf(first);
    await ended(replied);
    await sender.received(1);
    await ended(await runOf(first));
    await sender.received(2);
    const asked = await runOf(first);
    await sender.received(3);
    const second = await routine();
    await runOf(second);
    await sender.received(4);
    expect(parsed(sender).map((body) => body.kind)).toEqual([
      "routine",
      "failed",
      "question",
      "approval",
    ]);
    expect(parsed(sender)[0]).toMatchObject({ taskId: replied, botId });
    expect(parsed(sender)[2]?.taskId).toBe(asked);
    expect(sender.bodies.join("\n")).not.toContain("Checked");

    // A person's turn, stopped while it runs.
    const began = await message(me, taskId, "turn.began");
    await command(me, "turn.stop", { turnId: began.payload.turnId });
    expect((await eventOf(me, taskId, "turn.ended")).payload.status).toBe("stopped");
    await message(me, taskId);
    await sender.received(5);
    await settle();
    expect(parsed(sender).map((body) => body.kind)).toEqual([
      "routine",
      "failed",
      "question",
      "approval",
      "finished",
    ]);
  });

  it("#7632: a phone and a bot stay off through restart and receive the next finish and question at the end", async () => {
    const sender = await standInSender();
    const first = await engineWith([[say("Done")]], { pushUrl: sender.url });
    const { botId, taskId } = await botAndTask(first.me);
    const end = 3_600_000;
    await closedDevice(first.engine.port, first.me, "phone", {
      offUntil: { device: end, bots: [] },
    });
    await closedDevice(first.engine.port, first.me, "bot", {
      offUntil: { device: null, bots: [{ id: botId, until: end }] },
    });
    await message(first.me, taskId);
    await settle();
    expect(sender.bodies).toEqual([]);
    await first.engine.close();

    const { me, clock } = await engineWith(
      [
        [say("Done"), APPROVAL],
        [say("Done"), QUESTION],
      ],
      {
        home: first.home,
        pushUrl: sender.url,
      },
    );
    clock.jump(end - 1);
    const before = await newTask(me, botId);
    await message(me, before);
    const waiting = await message(me, before, "request.changed");
    expect(waiting.payload).toMatchObject({ kind: "approval", status: "open" });
    await settle();
    expect(sender.bodies).toEqual([]);

    clock.jump(1);
    const after = await newTask(me, botId);
    await message(me, after);
    await message(me, after, "request.changed");
    await sender.received(4);
    for (const address of ["phone", "bot"]) {
      expect(
        parsed(sender)
          .filter((body) => body.address === address)
          .map((body) => body.kind)
          .sort(),
      ).toEqual(["finished", "question"]);
    }
  });

  it("skips a device inside its quiet hours, or with the kind, the bot or the task switched off, and keeps nothing for later", async () => {
    const sender = await standInSender();
    const { engine, me, clock } = await engineWith([[say("One"), say("Two")]], {
      pushUrl: sender.url,
    });
    const { botId, taskId } = await botAndTask(me);
    const at = (hour: number, minute = 0) => ({ hour, minute });
    // The engine's clock starts at midnight UTC, 19:00 the evening before in New York.
    const devices: [string, Frame][] = [
      ["plain", {}],
      ["quiet", { quiet: { from: at(0), to: at(1), timeZone: "UTC" } }],
      ["across-midnight", { quiet: { from: at(23), to: at(0, 30), timeZone: "UTC" } }],
      ["quiet-elsewhere", { quiet: { from: at(0), to: at(1), timeZone: "America/New_York" } }],
      ["equal-ends", { quiet: { from: at(0), to: at(0), timeZone: "UTC" } }],
      ["quiet-on", { quiet: { on: true, from: at(0), to: at(1), timeZone: "UTC" } }],
      ["quiet-switched-off", { quiet: { on: false, from: at(0), to: at(1), timeZone: "UTC" } }],
      ["bot-off", { off: [botId] }],
      ["task-off", { tasks: [{ taskId, on: false }] }],
      ["task-on", { off: [botId], tasks: [{ taskId, on: true }] }],
      ["other-task-on", { off: [botId], tasks: [{ taskId: "another", on: true }] }],
      ["finished-off", { offKinds: ["finished"] }],
      ["others-off", { offKinds: ["question", "approval", "failed", "routine"] }],
    ];
    for (const [address, choices] of devices) {
      await closedDevice(engine.port, me, address, choices);
    }
    const sentTo = () => parsed(sender).map((body) => body.address);

    await message(me, taskId);
    await sender.received(6);
    await settle();
    expect(sentTo().sort()).toEqual([
      "equal-ends",
      "others-off",
      "plain",
      "quiet-elsewhere",
      "quiet-switched-off",
      "task-on",
    ]);

    // Quiet hours end at their end's minute; what they silenced is not sent now.
    clock.jump(60 * 60_000);
    await message(me, taskId);
    await sender.received(15);
    await settle();
    expect(sentTo().slice(6).sort()).toEqual([
      "across-midnight",
      "equal-ends",
      "others-off",
      "plain",
      "quiet",
      "quiet-elsewhere",
      "quiet-on",
      "quiet-switched-off",
      "task-on",
    ]);
  });

  it("tries once more after a 5xx and drops the notification after a second, with a fixed line", async () => {
    const sender = await standInSender();
    const { engine, me, clock, lines } = await engineWith([[say("One"), say("Two")]], {
      pushUrl: sender.url,
    });
    const { taskId } = await botAndTask(me);
    await closedDevice(engine.port, me);
    /** Moves the clock until the sender has had `count` bodies: the retry waits on it. */
    const retried = async (count: number) => {
      while (sender.bodies.length < count) {
        clock.advance(PUSH_RETRY_MS);
        await sleep(10);
      }
    };

    sender.answerNext(503);
    await message(me, taskId);
    await sender.received(1);
    await retried(2);
    await settle();
    expect(sender.bodies).toHaveLength(2);
    expect(sender.bodies[0]).toBe(sender.bodies[1]);
    expect(lines).toEqual([]);

    sender.answerNext(503);
    sender.answerNext(503);
    await message(me, taskId);
    await sender.received(3);
    await retried(4);
    clock.advance(PUSH_RETRY_MS);
    await settle();
    expect(sender.bodies).toHaveLength(4);
    expect(lines).toEqual([PUSH_FAILED_LINE]);
  });

  it("#7276: a retry drops the approval answered on the Mac while the phone was away", async () => {
    const sender = await standInSender();
    const { engine, me, clock } = await engineWith([[ANSWERABLE]], { pushUrl: sender.url });
    const { taskId } = await botAndTask(me);
    await closedDevice(engine.port, me, ADDRESS, { key: phoneKey().key });
    const timers = vi.spyOn(clock, "after");
    sender.answerNext(503);
    await message(me, taskId, "request.changed");
    await expect.poll(() => timers.mock.calls.map(([ms]) => ms)).toContain(PUSH_RETRY_MS);
    const { turnId, requestId } = parsed(sender)[0]!;
    await command(me, "request.answer", { turnId, requestId, answer: { optionId: "decline" } });
    clock.advance(PUSH_RETRY_MS);
    await settle();
    expect(parsed(sender).filter((body) => body.kind === "approval")).toHaveLength(1);
  });

  for (const change of ["quiet hours start", "finished is switched off", "nothing changes"]) {
    it(`#7118: after a 503 the sender checks again when ${change}`, async () => {
      const sender = await standInSender();
      const { engine, me, clock, lines } = await engineWith([[say("One")]], {
        pushUrl: sender.url,
      });
      const { taskId } = await botAndTask(me);
      const quiet = { from: { hour: 0, minute: 1 }, to: { hour: 1, minute: 0 }, timeZone: "UTC" };
      const device = await closedDevice(engine.port, me, ADDRESS, { quiet });
      if (change === "quiet hours start") clock.jump(60_000 - PUSH_RETRY_MS);

      const timers = vi.spyOn(clock, "after");
      sender.answerNext(503);
      await message(me, taskId);
      await sender.received(1);
      // The sender has answered, but the engine may not have read the 503 yet.
      await expect.poll(() => timers.mock.calls.map(([ms]) => ms)).toContain(PUSH_RETRY_MS);
      if (change === "finished is switched off") {
        const peer = await connect(engine.port);
        peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: device.token });
        await until(peer, ({ t }) => t === "welcome");
        expect(
          await ask(peer, "call", "device.push.set", {
            address: ADDRESS,
            quiet,
            offKinds: ["finished"],
          }),
        ).toEqual({ value: null });
        await closeDevice(me, { peer, id: device.id });
      }
      clock.advance(PUSH_RETRY_MS);
      if (change === "nothing changes") await sender.received(2);
      else await settle();
      expect(sender.bodies).toHaveLength(change === "nothing changes" ? 2 : 1);
      expect(lines).toEqual([]);
    });
  }

  it("sends no retry to a device revoked since the first attempt", async () => {
    const sender = await standInSender();
    const { engine, me, clock, lines } = await engineWith([[say("One")]], { pushUrl: sender.url });
    const { taskId } = await botAndTask(me);
    const device = await closedDevice(engine.port, me);
    sender.answerNext(503);
    await message(me, taskId);
    await sender.received(1);
    expect(await ask(me, "call", "device.revoke", { deviceId: device.id })).toEqual({
      value: null,
    });
    for (let tries = 0; tries < 5; tries += 1) {
      clock.advance(PUSH_RETRY_MS);
      await sleep(20);
    }
    await settle();
    expect(sender.bodies).toHaveLength(1);
    expect(lines).toEqual([]);
  });

  it("#6376: a retry carries a code for the bot when the device asked for one since the first attempt", async () => {
    const sender = await standInSender();
    const { engine, me, clock, lines } = await engineWith([[say("One")]], { pushUrl: sender.url });
    const { botId, taskId } = await botAndTask(me);
    const device = await closedDevice(engine.port, me);
    sender.answerNext(503);
    await message(me, taskId);
    await sender.received(1);
    const peer = await connect(engine.port);
    peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: device.token });
    await until(peer, ({ t }) => t === "welcome");
    const { key } = phoneKey();
    expect(
      await ask(peer, "call", "device.push.set", { address: ADDRESS, key, botCode: true }),
    ).toEqual({ value: null });
    while (sender.bodies.length < 2) {
      clock.advance(PUSH_RETRY_MS);
      await sleep(10);
    }
    const [first, retry] = sender.bodies.map((body) => JSON.parse(body) as Record<string, string>);
    expect(first!.botId).toBe(botId);
    expect(retry).toEqual({ ...first, botId: botCodeOf(key.auth, first!.engineId!, botId) });
    expect(lines).toEqual([]);
  });

  it("says once at the start that notifications are off when the set address can't be used", async () => {
    const sender = await standInSender();
    const { engine, me, lines } = await engineWith([[say("One")]], { pushUnusable: true });
    expect(lines).toEqual([PUSH_URL_UNUSABLE_LINE]);
    const { taskId } = await botAndTask(me);
    await closedDevice(engine.port, me);
    await message(me, taskId);
    await settle();
    expect(sender.bodies).toEqual([]);
    expect(lines).toEqual([PUSH_URL_UNUSABLE_LINE]);
  });

  it("drops the device's address when the sender answers 410", async () => {
    const sender = await standInSender();
    const { engine, me, home } = await engineWith([[say("One"), say("Two")]], {
      pushUrl: sender.url,
    });
    const { taskId } = await botAndTask(me);
    const device = await closedDevice(engine.port, me);
    sender.answerNext(410);
    await message(me, taskId);
    await sender.received(1);
    await settle();
    await message(me, taskId);
    await settle();
    expect(sender.bodies).toHaveLength(1);
    await engine.close();
    const db = new DatabaseSync(join(home, "record.sqlite"), { readOnly: true });
    try {
      expect(db.prepare("SELECT id, push_address FROM devices").all()).toEqual([
        { id: device.id, push_address: null },
      ]);
    } finally {
      db.close();
    }
  });

  it("ends a turn on time when the sender never answers", async () => {
    const held: Socket[] = [];
    const silent = createTcpServer((socket) => held.push(socket));
    await new Promise<void>((resolve) => silent.listen(0, "127.0.0.1", resolve));
    onTestFinished(() => {
      for (const socket of held) socket.destroy();
      silent.close();
    });
    const { port } = silent.address() as { port: number };
    const { engine, me } = await engineWith([[say("One"), say("Two")]], {
      pushUrl: `http://127.0.0.1:${port}/notify`,
    });
    const { taskId } = await botAndTask(me);
    await closedDevice(engine.port, me);
    expect((await message(me, taskId)).payload.status).toBe("finished");
    expect((await message(me, taskId)).payload.status).toBe("finished");
    while (held.length === 0) await sleep(5);
    await engine.close();
  });

  it("never sends a moment again after a restart", async () => {
    const sender = await standInSender();
    const home = join(tempDir("engine-push-"), "home");
    const first = await engineWith([[QUESTION]], { pushUrl: sender.url, home });
    const { taskId } = await botAndTask(first.me);
    await closedDevice(first.engine.port, first.me);
    await message(first.me, taskId, "request.changed");
    await sender.received(1);
    await first.engine.close();

    // The open question's turn is stopped at the start; the next turn's end is a moment of its own.
    const second = await engineWith([[say("Again")]], { pushUrl: sender.url, home });
    second.me.send({ t: "follow", stream: "task", taskId });
    await until(second.me, (frame) => frame.t === "task.snapshot" && frame.taskId === taskId);
    await message(second.me, taskId);
    await sender.received(2);
    await settle();
    expect(parsed(sender).map((body) => body.kind)).toEqual(["question", "finished"]);
  });
});

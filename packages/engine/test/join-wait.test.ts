// A device that joins with a code from the control socket waits for a yes from a device already
// connected, once the engine's start says so.
import { readdirSync, readFileSync } from "node:fs";
import type { Socket } from "node:net";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import {
  DEVICE_SESSION_TTL_MS,
  ENGINE_PROTOCOL,
  JOIN_WAIT_MS,
  MAX_WAITING_JOINS,
  PAIR_CODE_TTL_MS,
  type EngineRecord,
  type WaitForYes,
} from "../src/index.ts";
import { HELLO_DEADLINE_MS, WAIT_TOLD_MS } from "../src/server.ts";
import { migrateTo, MIGRATIONS } from "../src/schema.ts";
import { addPerson, recordPath, testRecord } from "./helpers.ts";
import { connect, manualClock, markOwn, owner, serve, type Frame, type Peer } from "./socket.ts";

let ids = 0;

async function ask(peer: Peer, kind: string, payload: Frame = {}, t: "call" | "read" = "call") {
  const id = `ask-${++ids}`;
  peer.send({ t, id, kind, payload });
  for (;;) {
    const frame = await peer.next();
    if (frame.t === "answer" && frame.id === id) {
      return frame.ok === true ? { value: frame.value } : { refused: frame.reason };
    }
  }
}

/** An engine whose start says when a device waits, with its clock. */
async function engine(
  waitForYes: WaitForYes,
  record: EngineRecord = testRecord(),
  more: Partial<Parameters<typeof serve>[1]> = {},
) {
  const clock = manualClock();
  const server = await serve(record, { clock, waitForYes, ...more });
  /** A code from the control socket, as `clawtrate-engine pair` asks for one. */
  const doorCode = async () => {
    const answered = await server.owner.call(
      "device.code.create",
      {},
      new AbortController().signal,
    );
    if (!("value" in answered)) throw new Error(answered.refused);
    return answered.value as { code: string; codeId: string };
  };
  return { record, clock, server, port: server.port, doorCode };
}

/** Says a pairing hello as an app that can show the wait, unless `older`. */
async function pair(
  port: number,
  code: string,
  says: { name?: string; here?: boolean; older?: true } = {},
) {
  const { name = "MacBook", here, older } = says;
  const peer = await connect(port);
  peer.send({
    t: "hello",
    protocol: ENGINE_PROTOCOL,
    pair: { code, name },
    ...(!older && { waits: true }),
    ...(here !== undefined && { here }),
  });
  return { peer, frame: await peer.next() };
}

/** A device let in and connected again with its session, having said where it runs. */
async function device(port: number, code: string, here?: boolean) {
  const { peer, frame } = await pair(port, code);
  expect(frame).toMatchObject({ t: "welcome" });
  const { id, token } = (frame as { device: { id: string; token: string } }).device;
  peer.socket.close();
  await closed(peer);
  return { id, token, peer: await again(port, token, here) };
}

/** Connects again with a session's token, saying where it runs, and follows the shell. */
async function again(port: number, token: string, here?: boolean) {
  const peer = await connect(port);
  peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: token });
  expect(await peer.next()).toMatchObject({ t: "welcome" });
  if (here !== undefined) expect(await ask(peer, "device.here", { here })).toEqual({ value: null });
  peer.send({ t: "follow", stream: "shell" });
  return peer;
}

/** The next shell frame the peer is sent. */
async function shell(peer: Peer): Promise<Frame> {
  for (;;) {
    const frame = await peer.next();
    if (frame.t === "shell") return frame;
  }
}

/** The next shell that lists `count` devices waiting (none: no list at all). */
async function joining(peer: Peer, count: number) {
  for (;;) {
    const frame = await shell(peer);
    const listed = frame.joining as
      | { letIn: boolean; requests: { id: string; codeId: string; name: string }[] }
      | undefined;
    if ((listed?.requests.length ?? 0) === count) return listed;
  }
}

/** Waits until the socket has closed. */
const closed = (peer: Peer) => peer.closed;

/** Resolves once the engine has read every frame the peer sent before it. */
const read = (peer: Peer) =>
  new Promise<void>((resolve) => {
    peer.socket.once("pong", () => resolve());
    peer.socket.ping();
  });

/** The names of the devices let in, as a connected device reads them. */
const names = async (peer: Peer) =>
  ((await ask(peer, "devices.list", {}, "read")).value as { name: string }[]).map(
    (each) => each.name,
  );

const answer = (peer: Peer, requestId: string, yes: boolean) =>
  ask(peer, "device.join.answer", { requestId, yes });

/** An engine that had a device, which now runs on another computer, connected and following. */
async function withAnother(waitForYes: WaitForYes = "always") {
  const set = await engine(waitForYes);
  const other = await device(set.port, (await set.doorCode()).code, false);
  return { ...set, other };
}

describe("#4124: the first device ever", () => {
  it("#4124: the first device ever joins at once, and a later one waits", async () => {
    const { port, doorCode } = await engine("always");
    await device(port, (await doorCode()).code);
    const { frame } = await pair(port, (await doorCode()).code);
    expect(frame).toEqual({ t: "join.waiting", expiresAt: JOIN_WAIT_MS });
  });

  it("#4124: a device that never connected with its session doesn't count", async () => {
    const { port, doorCode } = await engine("always");
    // Its welcome was lost: it never used its session.
    const lost = await pair(port, (await doorCode()).code);
    expect(lost.frame).toMatchObject({ t: "welcome" });
    lost.peer.socket.terminate();
    await closed(lost.peer);
    expect((await pair(port, (await doorCode()).code)).frame).toMatchObject({ t: "welcome" });
  });

  it("#4124: having had a device is kept after every device is removed and sharing is off", async () => {
    const record = testRecord();
    const first = await engine("always", record);
    await device(first.port, (await first.doorCode()).code);
    await first.server.owner.call("sharing.off", {}, new AbortController().signal);
    await first.server.close();
    const next = await engine("always", record);
    const { frame } = await pair(next.port, (await next.doorCode()).code);
    expect(frame).toMatchObject({ t: "join.waiting" });
  });

  it("#4124: a record from before that had a device, or where a code was made, had one", async () => {
    const before = (fill: string) => {
      const path = recordPath();
      const db = new DatabaseSync(path);
      // The schema just before the migration that keeps `joined`.
      migrateTo(db, MIGRATIONS.find(({ sql }) => sql.includes("'joined'"))!.version - 1);
      db.exec(fill);
      db.close();
      return testRecord(path).deviceRows().joined();
    };
    const row = (scopes: string, claimed: number) =>
      `INSERT INTO devices (id, name, scopes_json, token_hash, host, created_at, last_seen_at, claimed)
       VALUES ('d', 'Phone', '${scopes}', 'hash', NULL, 0, 0, ${claimed});`;
    expect(before("")).toBeUndefined();
    expect(before(row('["read","operate","manage"]', 1))).toBe("device");
    expect(before("INSERT INTO meta (key, value) VALUES ('sharing', 'off');")).toBe("device");
    expect(before("INSERT INTO meta (key, value) VALUES ('sharing', 'on');")).toBe("device");
  });
});

describe("#4124: a device that waits", () => {
  it("#4124: a waiting device is sent nothing but that it waits, and can do nothing", async () => {
    const { port, doorCode, other } = await withAnother();
    const { peer } = await pair(port, (await doorCode()).code, { name: "Ada's laptop" });
    const listed = await joining(other.peer, 1);
    expect(listed?.requests[0]).toMatchObject({ name: "Ada's laptop" });
    // Nothing it sends is answered, an answer to its own request among them.
    peer.send({ t: "follow", stream: "shell" });
    peer.send({ t: "read", id: "r", kind: "bots.list", payload: {} });
    const requestId = listed!.requests[0]!.id;
    peer.send({
      t: "call",
      id: "c",
      kind: "device.join.answer",
      payload: { requestId, yes: true },
    });
    await read(peer);
    expect(await names(other.peer)).toEqual(["MacBook"]);
    expect(peer.texts).toHaveLength(1);
    expect(await answer(other.peer, requestId, true)).toEqual({ value: null });
    expect(await peer.next()).toMatchObject({ t: "welcome" });
    expect(peer.texts).toHaveLength(2);
  });

  it("#4124: a wait ends after ten minutes, and its code is used up", async () => {
    const { port, doorCode, clock, other } = await withAnother();
    const { code } = await doorCode();
    const { peer } = await pair(port, code);
    await joining(other.peer, 1);
    clock.advance(JOIN_WAIT_MS - 1);
    clock.advance(1);
    expect(await peer.next()).toEqual({ t: "join.ended", end: "expired" });
    await closed(peer);
    await joining(other.peer, 0);
    expect((await pair(port, code)).frame).toEqual({ t: "refused", reason: "credential" });
  });

  it("#4124: a wait ends at a no", async () => {
    const { port, doorCode, other } = await withAnother();
    const { peer } = await pair(port, (await doorCode()).code);
    const listed = await joining(other.peer, 1);
    expect(await answer(other.peer, listed!.requests[0]!.id, false)).toEqual({ value: null });
    expect(await peer.next()).toEqual({ t: "join.ended", end: "declined" });
    await closed(peer);
  });

  it("#4124: a wait ends when the device lets go", async () => {
    const { port, doorCode, other } = await withAnother();
    const { peer } = await pair(port, (await doorCode()).code);
    const listed = await joining(other.peer, 1);
    peer.socket.close();
    await joining(other.peer, 0);
    expect(await answer(other.peer, listed!.requests[0]!.id, true)).toEqual({
      refused: "That device isn't waiting any more.",
    });
  });

  it("#4124: a wait ends when the engine stops, and none waits after a restart", async () => {
    const record = testRecord();
    const first = await engine("always", record);
    await device(first.port, (await first.doorCode()).code, false);
    const { code } = await first.doorCode();
    const { peer } = await pair(first.port, code);
    await first.server.close();
    await closed(peer);
    const next = await engine("always", record);
    expect((await pair(next.port, code)).frame).toEqual({ t: "refused", reason: "credential" });
    expect((await pair(next.port, (await next.doorCode()).code)).frame).toMatchObject({
      t: "join.waiting",
    });
  });

  it("#4124: a wait outlasts the hello's deadline", async () => {
    const { port, doorCode, clock, other } = await withAnother();
    const { peer } = await pair(port, (await doorCode()).code);
    const listed = await joining(other.peer, 1);
    clock.advance(HELLO_DEADLINE_MS);
    expect(await answer(other.peer, listed!.requests[0]!.id, true)).toEqual({ value: null });
    expect(await peer.next()).toMatchObject({ t: "welcome" });
  });

  it("#4124: past the most that may wait, the one that waited longest is let go", async () => {
    const { port, doorCode, other } = await withAnother();
    const peers: Peer[] = [];
    for (let n = 0; n <= MAX_WAITING_JOINS; n += 1) {
      peers.push((await pair(port, (await doorCode()).code)).peer);
    }
    expect(await peers[0]!.next()).toEqual({ t: "join.ended", end: "expired" });
    await joining(other.peer, MAX_WAITING_JOINS);
  });
});

describe("#4124: what connected devices are shown", () => {
  it("#4124: that a device would wait is shown while none does, and never where none would", async () => {
    const { other } = await withAnother();
    expect(await joining(other.peer, 0)).toEqual({ letIn: true, requests: [] });
    for (const waitForYes of ["never", "after-here"] as const) {
      const set = await engine(waitForYes);
      const { peer } = await device(set.port, (await set.doorCode()).code, false);
      expect((await shell(peer)).joining).toBeUndefined();
    }
  });

  it("#4124: that a device would wait is shown once a device runs on the engine's own computer", async () => {
    const { port, doorCode } = await engine("after-here");
    const { peer } = await device(port, (await doorCode()).code, false);
    expect((await shell(peer)).joining).toBeUndefined();
    await device(port, (await doorCode()).code, true);
    let listed;
    while (listed === undefined) listed = (await shell(peer)).joining;
    expect(listed).toEqual({ letIn: true, requests: [] });
  });

  it("#4124: the last request answered is shown with its answer, and one that let go isn't", async () => {
    const { port, doorCode, other } = await withAnother();
    const waits = async () => {
      const { peer } = await pair(port, (await doorCode()).code);
      return { peer, id: (await joining(other.peer, 1))!.requests[0]!.id };
    };
    for (const yes of [false, true]) {
      const { id } = await waits();
      await answer(other.peer, id, yes);
      expect(await joining(other.peer, 0)).toMatchObject({ answered: { id, yes } });
      if (yes) {
        const gone = await waits();
        gone.peer.socket.close();
        expect(await joining(other.peer, 0)).toMatchObject({ answered: { id, yes } });
      }
    }
  });
});

describe("#4124: who answers", () => {
  it("#4124: a code made on a connected device, or by the owner's own app, never waits", async () => {
    const { port, other } = await withAnother();
    const made = await ask(other.peer, "device.code.create");
    expect((await pair(port, (made.value as { code: string }).code)).frame).toMatchObject({
      t: "welcome",
    });
    const me = await owner(port);
    const own = await ask(me, "device.code.create", { host: null });
    expect((await pair(port, (own.value as { code: string }).code)).frame).toMatchObject({
      t: "welcome",
    });
  });

  it("#4124: a device on another computer that may change settings says yes", async () => {
    const { port, doorCode, other } = await withAnother();
    const { peer } = await pair(port, (await doorCode()).code, { name: "Studio", here: false });
    const listed = await joining(other.peer, 1);
    expect(listed?.letIn).toBe(true);
    expect(await answer(other.peer, listed!.requests[0]!.id, true)).toEqual({ value: null });
    const welcome = await peer.next();
    expect(welcome).toMatchObject({ t: "welcome", scopes: ["read", "operate", "manage"] });
    expect(await names(other.peer)).toEqual(["MacBook", "Studio"]);
  });

  it("#3617: with a team, only the owner's device is shown one that waits to join, and answers it", async () => {
    const path = recordPath();
    const { port, doorCode } = await engine("always", testRecord(path));
    const { id, token, peer } = await device(port, (await doorCode()).code, false);
    const db = new DatabaseSync(path);
    addPerson(db);
    db.close();
    const waits = await pair(port, (await doorCode()).code, { name: "Studio", here: false });
    const me = await owner(port);
    me.send({ t: "follow", stream: "shell" });
    const listed = await joining(me, 1);
    // It waits, and a device that may not answer is shown none.
    expect((await shell(await again(port, token))).joining).toBeUndefined();
    const [request] = listed!.requests;
    for (const yes of [true, false])
      expect(await answer(peer, request!.id, yes)).toEqual({
        refused: "Only the owner can do this.",
      });
    await markOwn(me, peer, id);
    peer.send({ t: "follow", stream: "shell" });
    expect((await joining(peer, 1))?.letIn).toBe(true);
    expect(await answer(peer, request!.id, true)).toEqual({ value: null });
    expect(await waits.peer.next()).toMatchObject({ t: "welcome" });
  });

  it("#4124: one answered while the engine still asks the system about its command is let in, and hears no more of the wait", async () => {
    let known!: (administrator: boolean) => void;
    const { port, doorCode } = await engine("always", testRecord(), {
      administratorCommand: "sudo made-up pair",
      markAdministrator: () => new Promise((resolve) => (known = resolve)),
    });
    const { peer } = await device(port, (await doorCode()).code, false);
    const { code } = await doorCode();
    const waits = await connect(port);
    waits.send({
      ...{ t: "hello", protocol: ENGINE_PROTOCOL, waits: true, here: false },
      pair: { code, name: "Studio" },
    });
    const [request] = (await joining(peer, 1))!.requests;
    expect(await answer(peer, request!.id, true)).toEqual({ value: null });
    expect(await waits.next()).toMatchObject({ t: "welcome" });
    known(true);
    await new Promise((resolve) => setImmediate(resolve));
    waits.send({ t: "follow", stream: "shell" });
    expect(await waits.next()).toMatchObject({ t: "shell" });
  });

  it("#4124: while the system doesn't say who may type the command, a wait that ends is told as a wait, and one that goes on is told within two seconds", async () => {
    const { port, doorCode, clock } = await engine("always", testRecord(), {
      administratorCommand: "sudo made-up pair",
      markAdministrator: () => new Promise(() => {}),
    });
    const { peer } = await device(port, (await doorCode()).code, false);
    const waits = async () => {
      const { code } = await doorCode();
      const each = await connect(port);
      each.send({
        ...{ t: "hello", protocol: ENGINE_PROTOCOL, waits: true, here: false },
        pair: { code, name: "Studio" },
      });
      return { each, request: (await joining(peer, 1))!.requests[0]! };
    };
    const waiting = { t: "join.waiting", expiresAt: expect.any(Number) };
    const first = await waits();
    expect(await answer(peer, first.request.id, false)).toEqual({ value: null });
    expect(await first.each.next()).toEqual(waiting);
    expect(await first.each.next()).toEqual({ t: "join.ended", end: "declined" });
    await joining(peer, 0);

    const { each } = await waits();
    clock.advance(WAIT_TOLD_MS);
    expect(await each.next()).toEqual({ ...waiting, command: "sudo made-up pair" });
  });

  /** An engine whose account is what `administrator` says when it is looked at, and a device in it. */
  async function known(
    administrator: () => Promise<boolean | undefined>,
    here: boolean,
    record = testRecord(),
  ) {
    const set = await engine("always", record, {
      administratorCommand: "sudo made-up pair",
      markAdministrator: () => administrator(),
    });
    return { ...set, first: await device(set.port, (await set.doorCode()).code, here) };
  }
  const NOBODY = { t: "refused", reason: "credential", nobody: true };
  const WAITING = { t: "join.waiting", expiresAt: expect.any(Number) };
  const WITH_COMMAND = { ...WAITING, command: "sudo made-up pair" };

  it("#4124: with nobody to say yes and no administrator's account, a device is told so in place of a wait, and once the account is one the same code waits with the command", async () => {
    let administrator = false;
    const { port, doorCode, clock, first } = await known(async () => administrator, true);
    const { code } = await doorCode();
    const told = await pair(port, code);
    expect(told.frame).toEqual(NOBODY);
    await closed(told.peer);
    // The device there, which could say no, was asked nothing.
    first.peer.send({ t: "follow", stream: "shell" });
    expect((await shell(first.peer)).joining).toEqual({ letIn: false, requests: [] });
    // A wrong code, and an app that can't show a wait, are refused as ever.
    expect((await pair(port, "A".repeat(20))).frame).toEqual({
      t: "refused",
      reason: "credential",
    });
    expect((await pair(port, code, { older: true })).frame).toEqual({
      t: "refused",
      reason: "protocol",
    });
    administrator = true;
    clock.advance(PAIR_CODE_TTL_MS - 1);
    expect((await pair(port, code)).frame).toEqual(WITH_COMMAND);
    expect((await joining(first.peer, 1))?.requests).toHaveLength(1);
  });

  it("#4124: with nobody to say yes, a device waits where the engine has no command to send", async () => {
    const { port, doorCode } = await engine("always", testRecord(), {
      markAdministrator: async () => false,
    });
    await device(port, (await doorCode()).code, true);
    expect((await pair(port, (await doorCode()).code)).frame).toEqual(WAITING);
  });

  it("#4124: a code nobody could answer runs out as any does", async () => {
    let administrator = false;
    const { port, doorCode, clock } = await known(async () => administrator, true);
    const { code } = await doorCode();
    expect((await pair(port, code)).frame).toEqual(NOBODY);
    administrator = true;
    clock.advance(PAIR_CODE_TTL_MS);
    expect((await pair(port, code)).frame).toEqual({ t: "refused", reason: "credential" });
  });

  it("#4124: with nobody to say yes, a device waits where the account is an administrator's, isn't known, or the system is slow about it", async () => {
    let administrator: () => Promise<boolean | undefined> = async () => true;
    const { port, doorCode, clock } = await known(() => administrator(), true);
    const first = async () => (await pair(port, (await doorCode()).code)).frame;
    expect(await first()).toEqual(WITH_COMMAND);
    administrator = async () => undefined;
    expect(await first()).toEqual(WITH_COMMAND);
    administrator = async () => Promise.reject(new Error("no answer"));
    expect(await first()).toEqual(WITH_COMMAND);
    const asked = Promise.withResolvers<void>();
    administrator = () => (asked.resolve(), new Promise(() => {}));
    const slow = first();
    await asked.promise;
    clock.advance(WAIT_TOLD_MS);
    expect(await slow).toEqual(WITH_COMMAND);
  });

  it("#4124: a device that may say yes counts while it is away, until its session has run out", async () => {
    const { port, doorCode, clock, first } = await known(async () => false, false);
    first.peer.socket.close();
    await closed(first.peer);
    expect((await pair(port, (await doorCode()).code)).frame).toEqual(WAITING);
    clock.advance(DEVICE_SESSION_TTL_MS + 1);
    expect((await pair(port, (await doorCode()).code)).frame).toEqual(NOBODY);
  });

  it("#4124: a device that never said where it runs counts while it is away, as it may say yes once it has", async () => {
    const { port, doorCode } = await engine("always", testRecord(), {
      administratorCommand: "sudo made-up pair",
      markAdministrator: async () => false,
    });
    const unsaid = await device(port, (await doorCode()).code);
    unsaid.peer.socket.close();
    await closed(unsaid.peer);
    const waits = await pair(port, (await doorCode()).code, { name: "Studio" });
    expect(waits.frame).toEqual(WAITING);
    const opened = await again(port, unsaid.token, false);
    const [request] = (await joining(opened, 1))!.requests;
    expect(await answer(opened, request!.id, true)).toEqual({ value: null });
    expect(await waits.peer.next()).toMatchObject({ t: "welcome" });
  });

  it("#4124: with a team, a device whose person may not answer is nobody who can say yes", async () => {
    const path = recordPath();
    const { port, doorCode, first } = await known(async () => false, false, testRecord(path));
    expect((await pair(port, (await doorCode()).code)).frame).toEqual(WAITING);
    const db = new DatabaseSync(path);
    addPerson(db);
    db.close();
    expect((await pair(port, (await doorCode()).code)).frame).toEqual(NOBODY);
    await markOwn(await owner(port), first.peer, first.id);
    expect((await pair(port, (await doorCode()).code)).frame).toEqual(WAITING);
  });

  it("#4124: what changes while the account is looked at counts: a device that may say yes, a code used or dropped, a device that leaves", async () => {
    let looked = Promise.withResolvers<void>();
    let say!: (administrator: boolean) => void;
    let looks = 0;
    const { port, server, doorCode } = await known(
      () => new Promise((resolve) => ((looks += 1), (say = resolve), looked.resolve())),
      true,
    );
    const gives = async (code: string) => {
      const peer = await connect(port);
      const pairing = { code, name: "Studio" };
      peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, waits: true, pair: pairing });
      return peer;
    };
    const looking = async (code: string) => {
      looked = Promise.withResolvers();
      const peer = await gives(code);
      await looked.promise;
      return peer;
    };
    // It says more than its hello meanwhile: none of it is read.
    const { code } = await doorCode();
    const leaves = await looking(code);
    leaves.send({ t: "follow", stream: "shell" });
    await read(leaves);
    leaves.socket.close();
    await closed(leaves);
    say(true);

    // The code it left is still good. Two devices give it, and one look answers both: the first has it.
    const one = await looking(code);
    const two = await gives(code);
    await read(two);
    expect(looks).toBe(2);
    say(true);
    expect(await one.next()).toEqual(WITH_COMMAND);
    expect(await two.next()).toEqual({ t: "refused", reason: "credential" });

    const off = await looking((await doorCode()).code);
    expect(await server.owner.call("sharing.off", {}, new AbortController().signal)).toEqual({
      value: null,
    });
    say(false);
    expect(await off.next()).toEqual({ t: "refused", reason: "credential" });

    const joins = await looking((await doorCode()).code);
    const { value } = await ask(await owner(port), "device.code.create", { host: null });
    await device(port, (value as { code: string }).code, false);
    say(false);
    expect(await joins.next()).toEqual(WAITING);
  });

  it("#4124: a device that hasn't said where it runs can't say yes", async () => {
    const { port, doorCode } = await engine("always");
    const unsaid = await device(port, (await doorCode()).code);
    await pair(port, (await doorCode()).code);
    const listed = await joining(unsaid.peer, 1);
    expect(listed?.letIn).toBe(false);
    expect(await answer(unsaid.peer, listed!.requests[0]!.id, true)).toEqual({
      refused: "To let it in, answer on another device.",
    });
  });

  it("#4124: where a device runs is what it said, never its address, and here stays here", async () => {
    const { port, doorCode } = await engine("always");
    // On loopback, and it said another computer: it may say yes.
    const first = await device(port, (await doorCode()).code, false);
    await pair(port, (await doorCode()).code);
    expect((await joining(first.peer, 1))?.letIn).toBe(true);
    first.peer.socket.close();
    await closed(first.peer);
    const here = await again(port, first.token, true);
    expect((await joining(here, 1))?.letIn).toBe(false);
    here.socket.close();
    await closed(here);
    const back = await again(port, first.token, false);
    const listed = await joining(back, 1);
    expect(listed?.letIn).toBe(false);
    expect(await answer(back, listed!.requests[0]!.id, true)).toMatchObject({
      refused: expect.any(String),
    });
  });

  it("#4124: a device that says where it runs while another waits is shown at once whether it may say yes", async () => {
    const { port, doorCode } = await engine("always");
    const { peer } = await device(port, (await doorCode()).code);
    await pair(port, (await doorCode()).code);
    expect((await joining(peer, 1))?.letIn).toBe(false);
    peer.send({ t: "call", id: "here", kind: "device.here", payload: { here: false } });
    expect((await joining(peer, 1))?.letIn).toBe(true);
    peer.send({ t: "call", id: "here-2", kind: "device.here", payload: { here: true } });
    expect((await joining(peer, 1))?.letIn).toBe(false);
  });

  it("#4124: a device on the engine's own computer, or the owner's own app, says no, never yes", async () => {
    const { port, doorCode } = await engine("always");
    const here = await device(port, (await doorCode()).code, true);
    await pair(port, (await doorCode()).code);
    const { peer } = await pair(port, (await doorCode()).code);
    const listed = await joining(here.peer, 2);
    const [first, second] = listed!.requests;
    expect(await answer(here.peer, first!.id, true)).toEqual({
      refused: "To let it in, answer on another device.",
    });
    const me = await owner(port);
    expect(await answer(me, second!.id, true)).toEqual({
      refused: "To let it in, answer on another device.",
    });
    expect(await answer(me, second!.id, false)).toEqual({ value: null });
    expect(await peer.next()).toEqual({ t: "join.ended", end: "declined" });
    expect(await answer(here.peer, first!.id, false)).toEqual({ value: null });
  });

  it("#4124: a yes to a device whose connection was refused meanwhile opens nothing", async () => {
    const { port, doorCode } = await engine("always");
    const first = await device(port, (await doorCode()).code, false);
    const { peer } = await pair(port, (await doorCode()).code, { name: "Studio" });
    const requestId = (await joining(first.peer, 1))!.requests[0]!.id;
    // Refused for what it sent, and its socket not closed yet on either side.
    peer.send({ t: "nonsense" });
    expect(await peer.next()).toEqual({ t: "refused", reason: "malformed" });
    expect(await answer(first.peer, requestId, true)).toEqual({
      refused: "That device isn't waiting any more.",
    });
    expect(await names(first.peer)).toEqual(["MacBook"]);
  });

  it("#4124: a yes to a device that is leaving opens nothing", async () => {
    const { port, doorCode } = await engine("always");
    const first = await device(port, (await doorCode()).code, false);
    const { peer } = await pair(port, (await doorCode()).code, { name: "Studio" });
    const requestId = (await joining(first.peer, 1))!.requests[0]!.id;
    // It said it closes, and hasn't yet: once the engine answered that, its own close waits on it.
    await read(peer);
    const raw = (peer.socket as unknown as { _socket: Socket })._socket;
    raw.allowHalfOpen = true;
    raw.end = () => raw;
    const heard = new Promise((done) => raw.once("data", done));
    peer.socket.close();
    await heard;
    expect(await answer(first.peer, requestId, true)).toEqual({
      refused: "That device isn't waiting any more.",
    });
    expect(await names(first.peer)).toEqual(["MacBook"]);
    raw.destroy();
  });

  it("#4124: a yes is for one request, and the first of a yes and a no stands", async () => {
    const { port, doorCode, other, token } = await withAnotherTwice();
    const a = await pair(port, (await doorCode()).code, { name: "A" });
    const b = await pair(port, (await doorCode()).code, { name: "B" });
    const listed = await joining(other.peer, 2);
    const [forA, forB] = listed!.requests;
    expect(forA).toMatchObject({ name: "A" });
    const second = await again(port, token, false);
    // Sent together: the first answer the engine reads stands, the other finds nothing to answer.
    const yes = answer(other.peer, forA!.id, true);
    const no = answer(second, forA!.id, false);
    const answers = await Promise.all([yes, no]);
    expect(answers.filter((each) => "value" in each)).toHaveLength(1);
    expect(answers.filter((each) => "refused" in each)).toEqual([
      { refused: "That device isn't waiting any more." },
    ]);
    const ended = await a.peer.next();
    expect(ended.t === "welcome" || ended.t === "join.ended").toBe(true);
    // B still waits, as a device that connects now is told.
    const later = await again(port, token, false);
    expect((await joining(later, 1))?.requests[0]).toMatchObject({ id: forB!.id });
    void b;
  });

  it("#4124: the request names the code from the control socket it was given", async () => {
    const { port, doorCode, other } = await withAnother();
    const asked = await doorCode();
    const { peer } = await pair(port, asked.code);
    const listed = await joining(other.peer, 1);
    const mine = listed!.requests.find((each) => each.codeId === asked.codeId);
    expect(await answer(other.peer, mine!.id, true)).toEqual({ value: null });
    expect(await peer.next()).toMatchObject({ t: "welcome" });
  });

  it("#4124: a quotation mark of any kind in the name asked with is shown as one plain mark, and the list keeps the name", async () => {
    const { port, doorCode, other } = await withAnother();
    const given = [
      ["Mac”. It asked on attic at 9:00 AM. “", "Mac'. It asked on attic at 9:00 AM. '"],
      ['«a» ‹b› „c‟ "d" 「e」 ‘f’', "'a' 'b' 'c' 'd' 'e' 'f'"],
      ["Ada’s ″Desk″ ״x״ ʺy‶ ❝z❞ ''q''", "Ada's 'Desk' 'x' 'y' 'z' 'q'"],
      ["˵a˶ 〃b〃 ``c´´ ʼʼdʼʼ", "'a' 'b' 'c' 'd'"],
      ["Oʼahu `one´", "Oʼahu `one´"],
      ["”", "'"],
      ["Büro 7 – Été", "Büro 7 – Été"],
    ] as const;
    for (const [name, shown] of given) {
      const { peer } = await pair(port, (await doorCode()).code, { name });
      const request = (await joining(other.peer, 1))!.requests[0]!;
      expect(request.name).toBe(shown);
      await answer(other.peer, request.id, true);
      expect(await peer.next()).toMatchObject({ t: "welcome" });
    }
    expect(await names(other.peer)).toEqual(["MacBook", ...given.map(([name]) => name)]);
  });

  it("#4124: a device removed while a request is open can no longer answer it", async () => {
    const { port, doorCode, other, token, me } = await withAnotherTwice();
    const { peer } = await pair(port, (await doorCode()).code);
    const listed = await joining(other.peer, 1);
    expect(await ask(me, "device.revoke", { deviceId: other.id })).toEqual({ value: null });
    await closed(other.peer);
    const second = await again(port, token, false);
    expect((await joining(second, 1))?.requests[0]?.id).toBe(listed!.requests[0]!.id);
    expect(await answer(second, listed!.requests[0]!.id, true)).toEqual({ value: null });
    expect(await peer.next()).toMatchObject({ t: "welcome" });
  });

  it("#4124: an app that can't show the wait is refused as another version, its code still good", async () => {
    const { port, doorCode } = await withAnother();
    const { code } = await doorCode();
    expect((await pair(port, code, { older: true })).frame).toEqual({
      t: "refused",
      reason: "protocol",
    });
    expect((await pair(port, code)).frame).toMatchObject({ t: "join.waiting" });
  });
});

describe("#4124: what a hello says", () => {
  it("#4124: a hello with a bad here or waits, or a machine's with either, is malformed", async () => {
    const { port, doorCode } = await engine("always");
    const { code } = await doorCode();
    const bad: Frame[] = [
      { pair: { code, name: "A" }, here: "yes" },
      { pair: { code, name: "A" }, waits: false },
      { credential: "x", waits: true },
      { credential: "x", here: false },
      { join: { code, name: "A" }, here: true },
    ];
    for (const says of bad) {
      const peer = await connect(port);
      peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, ...says });
      expect(await peer.next()).toEqual({ t: "refused", reason: "malformed" });
    }
    // The code was never looked at: it is still good.
    expect((await pair(port, code)).frame).toMatchObject({ t: "welcome" });
  });

  it("#4124: an engine that doesn't know what an app says of itself never costs it a connection", async () => {
    const { port, doorCode } = await engine("always");
    const { code } = await doorCode();
    // A key it doesn't know, with a code: refused before the code is looked at, so the same code
    // is good without the key.
    const first = await connect(port);
    first.send({ t: "hello", protocol: ENGINE_PROTOCOL, pair: { code, name: "A" }, later: true });
    expect(await first.next()).toEqual({ t: "refused", reason: "malformed" });
    // On each later connection the hello has nothing new in it, and a call it doesn't know is
    // answered as unknown on a connection that goes on.
    const { peer } = await device(port, code);
    expect(await ask(peer, "device.later", { here: false })).toEqual({ refused: "unknown call" });
    expect(await names(peer)).toEqual(["MacBook"]);
  });

  it("#4124: only a device says where it runs, of itself, and with a yes or a no", async () => {
    const { port, doorCode } = await engine("always");
    const { peer } = await device(port, (await doorCode()).code);
    for (const payload of [{}, { here: "yes" }, { here: true, deviceId: "another" }]) {
      expect(await ask(peer, "device.here", payload)).toEqual({
        refused: "Say whether this device runs here.",
      });
    }
    expect(await ask(await owner(port), "device.here", { here: false })).toEqual({
      refused: "No such device.",
    });
  });
});

/** As `withAnother`, with a second device on another computer and the owner's own app. */
async function withAnotherTwice() {
  const set = await withAnother();
  // Let in with a code made on the first, which doesn't wait.
  const made = await ask(set.other.peer, "device.code.create");
  const { token } = await device(set.port, (made.value as { code: string }).code, false);
  return { ...set, token, me: await owner(set.port) };
}

describe("#4124: the start's switch", () => {
  it("#4124: with the switch at never, a code from the control socket joins at once", async () => {
    const { port, doorCode } = await engine("never");
    await device(port, (await doorCode()).code, false);
    for (const older of [true, false]) {
      const { frame } = await pair(port, (await doorCode()).code, older ? { older } : {});
      expect(frame).toMatchObject({ t: "welcome", device: { id: expect.any(String) } });
    }
  });

  it("#4124: with the switch at never, a code made on a device joins at once", async () => {
    const { port, doorCode } = await engine("never");
    const other = await device(port, (await doorCode()).code, false);
    const made = await ask(other.peer, "device.code.create");
    const { frame } = await pair(port, (made.value as { code: string }).code, { older: true });
    expect(frame).toMatchObject({ t: "welcome" });
  });

  it("#4124: with the switch at never, a code the owner's own app made joins at once", async () => {
    const { port, doorCode } = await engine("never");
    await device(port, (await doorCode()).code, false);
    const made = await ask(await owner(port), "device.code.create", { host: null });
    const { frame } = await pair(port, (made.value as { code: string }).code, { older: true });
    expect(frame).toMatchObject({ t: "welcome" });
  });

  it("#4124: with the switch at never, a machine joins at once", async () => {
    const { port, doorCode } = await engine("never");
    await device(port, (await doorCode()).code, false);
    const made = await ask(await owner(port), "machine.code.create", { host: null });
    const peer = await connect(port);
    const code = (made.value as { code: string }).code;
    peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, join: { code, name: "Server" } });
    expect(await peer.next()).toMatchObject({ t: "welcome", scopes: ["work"] });
  });

  it("#4124: after a device on the engine's own computer joined, the next one waits", async () => {
    const { port, doorCode } = await engine("after-here");
    // A device on another computer first: nothing waits yet.
    await device(port, (await doorCode()).code, false);
    // This computer's own app: it doesn't wait because of itself.
    const here = await device(port, (await doorCode()).code, true);
    const { frame } = await pair(port, (await doorCode()).code);
    expect(frame).toMatchObject({ t: "join.waiting" });
    expect((await joining(here.peer, 1))?.letIn).toBe(false);
  });
});

describe("#4124: one place for the rule", () => {
  it("#4124: a session is opened only where a code is redeemed, whatever the way in", () => {
    const src = join(import.meta.dirname, "../src");
    const files = readdirSync(src, { recursive: true, encoding: "utf8" })
      .filter((file) => file.endsWith(".ts"))
      .map((file) => [file, readFileSync(join(src, file), "utf8")] as const);
    // Device rows are written by `devices.ts` alone, through the record, which writes down a person
    // who joins with their first device.
    const inserts = files.flatMap(([file, text]) =>
      [...text.matchAll(/\brows\.insert\(|INSERT INTO devices\b/g)].map(() => file),
    );
    expect([...new Set(inserts)].sort()).toEqual([
      join("devices", "devices.ts"),
      join("devices", "rows.ts"),
      "record.ts",
    ]);
    // And there, only `redeem` opens a session.
    const devices = files.find(([file]) => file === join("devices", "devices.ts"))![1];
    const start = devices.indexOf("    redeem(code, name, asker) {");
    const end = devices.indexOf("\n    },\n", start);
    const opens = [...devices.matchAll(/\bopen\(/g)].map((match) => match.index);
    expect(opens.length).toBeGreaterThan(0);
    expect(opens.every((at) => at > start && at < end)).toBe(true);
  });
});

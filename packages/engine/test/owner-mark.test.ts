// A device marked as the owner's own, with the code only that device is shown: given in the app on
// the engine's computer, or in the administrator's Terminal (`pair --mine`), here with stand-ins for
// `sudo` and the Terminal. Only root can own `pair`'s folder for real; here the engine takes this
// user's own.
import { once } from "node:events";
import { connect as dial } from "node:net";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Writable } from "node:stream";
import { ScriptedAgent } from "@clawtrate/agents";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { startControlSocket } from "../src/control.ts";
import { ENGINE_PROTOCOL, type EngineRecord } from "../src/index.ts";
import { ConnectionPerson } from "../src/connections/record.ts";
import { MARK_WORDS } from "../src/devices/mark-words.ts";
import { MARK_WRONG_TRIES, markRequests, type MarkTalk } from "../src/devices/mark.ts";
import {
  administratorsGroup,
  sharedCheck,
  SUDO_KEEP_MS,
  sudoTerminal,
  type RunFile,
} from "../src/devices/sudo-check.ts";
import { DEVICE_MARK_MIGRATION } from "../src/schema.ts";
import { runPair } from "../src/serve.ts";
import { startEngine } from "../src/start.ts";
import type { TerminalWay } from "../src/devices/mark.ts";
import { addDevice, addPerson, recordAt, recordPath, testRecord } from "./helpers.ts";
import {
  connect,
  manualClock,
  markOwn,
  owner,
  SECRET,
  serve,
  type Frame,
  type Peer,
} from "./socket.ts";

const me = process.getuid!();
let ids = 0;

/** The frames `peer` was sent before the answer to a read asked now. */
async function framesOf(peer: Peer) {
  await ask(peer, "read", "devices.list");
  return peer.texts.map((text) => JSON.parse(text) as Frame);
}

async function ask(peer: Peer, t: "call" | "read", kind: string, payload: Frame = {}) {
  const id = `ask-${++ids}`;
  peer.send({ t, id, kind, payload });
  for (;;) {
    const frame = await peer.next();
    if (frame.t === "answer" && frame.id === id)
      return frame.ok === true ? { value: frame.value as Frame } : { refused: frame.reason };
  }
}

/** A device paired by the owner, its socket and its id. */
async function device(port: number, by: Peer, name = "MacBook") {
  const made = await ask(by, "call", "device.code.create", { host: null });
  const peer = await connect(port);
  peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, pair: { code: made.value!.code, name } });
  const welcome = await peer.next();
  expect(welcome).toMatchObject({ t: "welcome" });
  const { id, token } = welcome.device as { id: string; token: string };
  return { peer, id, token };
}

/** An account the owner connected, with Send on Ask for the record's bot. */
function sending(record: EngineRecord) {
  let n = 0;
  const commit = (kind: string, payload: Frame) =>
    record.commit({ id: `acct-${++n}`, kind, payload, at: 1000 + n });
  const account = {
    provider: "google",
    address: "desk@example.com",
    state: "connected",
    scopes: ["gmail.readonly", "gmail.compose"],
    connectedAt: 500,
  };
  const connectionId = commit("connection.record", {
    ...account,
    connectedBy: new ConnectionPerson(),
  }).receipt.made[0]!;
  const grant = (capability: string) =>
    commit("grant.set", {
      connectionId,
      botId: "bot-1",
      capability,
      mode: "ask",
      reviewed: record.shell().sequence,
    });
  expect(grant("send").receipt.status).toBe("accepted");
  const send = () =>
    record
      .shell()
      .connections!.find((each) => each.id === connectionId)!
      .grants.filter((each) => each.capability === "send");
  const log = () =>
    (record.readers()["connection.log"]!({ connectionId }) as { value: { entries: Frame[] } }).value
      .entries;
  return { connectionId, send, log };
}

async function server(
  terminal?: () => Promise<TerminalWay>,
  record = testRecord(),
  administrator?: () => Promise<boolean | undefined>,
) {
  const clock = manualClock();
  const started = await serve(record, {
    clock,
    ...(terminal && {
      markTerminal: terminal,
      markProgram: "/usr/local/bin/clawtrate-engine",
    }),
    ...(administrator && { markAdministrator: administrator }),
  });
  return { record, clock, started, port: started.port, me: await owner(started.port) };
}

describe("#4146: a device asks to be marked as the owner's own", () => {
  it("#4146: a device is shown its own code, and whether the administrator's Terminal can confirm it", async () => {
    const s = await server(async () => "yes");
    const mac = await device(s.port, s.me);
    const asked = await ask(mac.peer, "call", "device.owner.ask");
    expect(asked).toEqual({
      value: {
        code: expect.stringMatching(/^[A-Z2-7]{8}$/),
        expiresAt: expect.any(Number),
        terminal: "yes",
        app: true,
        name: "MacBook",
        program: "/usr/local/bin/clawtrate-engine",
      },
    });
    // Nobody else is sent it.
    expect(s.me.texts.join("\n")).not.toContain(String(asked.value!.code));
  });

  it.each([
    ["no password", (async () => "unconfirmable") as () => Promise<TerminalWay>, "unconfirmable"],
    ["no Terminal way", undefined, "no"],
  ])(
    "#4146: with %s, the device is told the Terminal can't confirm it, and given no program",
    async (_, terminal, said) => {
      const s = await server(terminal);
      const mac = await device(s.port, s.me);
      const asked = await ask(mac.peer, "call", "device.owner.ask");
      expect(asked.value).toEqual({
        code: expect.any(String),
        expiresAt: expect.any(Number),
        terminal: said,
        app: true,
        name: "MacBook",
      });
    },
  );

  it("#4146: the owner's own app, a team person's device and one already marked can't ask", async () => {
    const path = recordPath();
    const record = testRecord(path);
    const db = new DatabaseSync(path);
    onTestFinished(() => db.close());
    // Sam joins after the computer below is marked.
    const token = addDevice(record, db, "sam", ["read", "operate", "manage"]);
    const s = await server(undefined, record);
    expect(await ask(s.me, "call", "device.owner.ask")).toEqual({
      refused: MARK_WORDS.onlyDevice,
    });
    const mac = await device(s.port, s.me);
    expect(await ask(mac.peer, "call", "device.owner.ask", { code: "X" })).toEqual({
      refused: MARK_WORDS.askNothing,
    });
    await markOwn(s.me, mac.peer, mac.id);
    expect(await ask(mac.peer, "call", "device.owner.ask")).toEqual({
      refused: MARK_WORDS.notMarkable,
    });
    addPerson(db, "sam");
    const sams = await connect(s.port);
    sams.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: token });
    expect(await sams.next()).toMatchObject({ t: "welcome" });
    expect(await ask(sams, "call", "device.owner.ask")).toEqual({
      refused: MARK_WORDS.notMarkable,
    });
  });
});

describe("#4146: the owner marks a device with its code", () => {
  it("#4146: a code given with a mark has to be the one that device shows", async () => {
    const s = await server();
    const mac = await device(s.port, s.me);
    const phone = await device(s.port, s.me, "iPhone");
    const { code } = (await ask(mac.peer, "call", "device.owner.ask")).value as { code: string };
    await ask(phone.peer, "call", "device.owner.ask");
    const mark = (deviceId: string, given: string) =>
      ask(s.me, "call", "device.owner.set", { deviceId, ownerDevice: true, code: given });
    // Another device's code, or the right one for another device, changes nothing.
    expect(await mark(phone.id, code)).toEqual({ refused: MARK_WORDS.wrongCode });
    expect(await mark(mac.id, code.toLowerCase().replace(/(....)/, "$1-"))).toEqual({
      value: null,
    });
    const listed = (await ask(s.me, "read", "devices.list")).value as unknown as Frame[];
    expect(listed.find((each) => each.id === mac.id)).toMatchObject({ ownerDevice: true });
    expect(listed.find((each) => each.id === phone.id)).not.toHaveProperty("ownerDevice");
    // Used once.
    await ask(s.me, "call", "device.owner.set", { deviceId: mac.id, ownerDevice: false });
    expect(await mark(mac.id, code)).toEqual({ refused: MARK_WORDS.wrongCode });
    // A code with no mark is no answer.
    expect(
      await ask(s.me, "call", "device.owner.set", {
        deviceId: phone.id,
        ownerDevice: false,
        code,
      }),
    ).toEqual({ refused: "Choose whether this is your device." });
  });

  it("#4146: a few wrong codes end every request, and each device is told to ask again", async () => {
    const s = await server();
    const mac = await device(s.port, s.me);
    const { code } = (await ask(mac.peer, "call", "device.owner.ask")).value as { code: string };
    for (let i = 0; i < MARK_WRONG_TRIES; i++)
      expect(
        await ask(s.me, "call", "device.owner.set", {
          deviceId: mac.id,
          ownerDevice: true,
          code: "AAAAAAAA",
        }),
      ).toEqual({ refused: MARK_WORDS.wrongCode });
    expect(await framesOf(mac.peer)).toContainEqual({ t: "device.mark.ended", end: "wrong" });
    // The right one is no good now.
    expect(
      await ask(s.me, "call", "device.owner.set", { deviceId: mac.id, ownerDevice: true, code }),
    ).toEqual({ refused: MARK_WORDS.wrongCode });
  });

  it("#4146: a request ends after five minutes, and when another takes its place", async () => {
    const s = await server();
    const mac = await device(s.port, s.me);
    const first = (await ask(mac.peer, "call", "device.owner.ask")).value as { code: string };
    const second = (await ask(mac.peer, "call", "device.owner.ask")).value as { code: string };
    s.clock.advance(5 * 60_000);
    const ends = (await framesOf(mac.peer)).filter((frame) => frame.t === "device.mark.ended");
    expect(ends).toEqual([
      { t: "device.mark.ended", end: "replaced" },
      { t: "device.mark.ended", end: "expired" },
    ]);
    for (const { code } of [first, second])
      expect(
        await ask(s.me, "call", "device.owner.set", { deviceId: mac.id, ownerDevice: true, code }),
      ).toEqual({ refused: MARK_WORDS.wrongCode });
  });
});

describe("#4146: a device and its own mark", () => {
  /** What the device of `peer` is told of its own mark. */
  const own = (peer: Peer, payload: Frame = {}) => ask(peer, "call", "device.owner.get", payload);

  const shell = async (peer: Peer) => {
    peer.send({ t: "follow", stream: "shell" });
    for (;;) {
      const frame = await peer.next();
      if (frame.t === "shell") return frame;
    }
  };

  it.each([
    ["Windows with the app closed", "win32", "no"],
    ["a Mac with the app closed", "darwin", "no"],
    ["a Mac that can confirm the owner", "darwin", "yes"],
    ["a Mac that asks for no password", "darwin", "unconfirmable"],
    ["a Mac without an administrator", "darwin", "not-administrator"],
    ["Linux with a Terminal that could confirm the owner", "linux", "yes"],
  ] as const)("#9081: %s keeps its own answer", async (_, platform, terminal) => {
    const s = await serve(testRecord(), {
      platform,
      ...(terminal !== "no" && {
        markTerminal: async () => (terminal === "not-administrator" ? "yes" : terminal),
        markAdministrator: async () => terminal !== "not-administrator",
      }),
    });
    const app = await owner(s.port);
    const { peer } = await device(s.port, app);
    app.socket.close();
    await app.closed;
    await vi.waitFor(async () => {
      expect(await own(peer)).toEqual({ value: { mine: false, terminal, app: false } });
    });
    expect((await shell(peer)).noDeviceMark).toBeUndefined();
  });

  it("#9081: Linux tells only an unmarked device, never a Member or an already marked device", async () => {
    const path = recordPath();
    const record = testRecord(path);
    const db = new DatabaseSync(path);
    onTestFinished(() => db.close());
    const token = addDevice(record, db, "sam", ["read", "operate"]);
    const earlier = addDevice(record, db, null, ["read", "operate", "manage"]);
    const s = await serve(record, { platform: "linux" });
    const app = await owner(s.port);
    const marked = await device(s.port, app);
    await markOwn(app, marked.peer, marked.id);
    const unmarked = await device(s.port, app, "Laptop");
    addPerson(db, "sam");
    const member = await connect(s.port);
    member.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: token });
    expect(await member.next()).toMatchObject({ t: "welcome" });
    app.socket.close();
    await app.closed;
    await vi.waitFor(async () => {
      expect(await own(unmarked.peer)).toEqual({
        value: { mine: false, terminal: "no", app: false },
      });
    });
    expect(await shell(unmarked.peer)).toMatchObject({ noDeviceMark: true, bots: [], tasks: [] });
    const shared = await connect(s.port);
    shared.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: earlier });
    expect(await shared.next()).toMatchObject({ t: "welcome" });
    expect(await shell(shared)).toMatchObject({ noDeviceMark: true, onlyReads: true });
    expect(await ask(shared, "read", "subscription.removal")).toEqual({
      refused:
        "This device isn't marked as yours, so it can't change this. No device can be marked as yours on this computer yet.",
    });
    expect((await shell(member)).noDeviceMark).toBeUndefined();
    expect((await shell(marked.peer)).noDeviceMark).toBeUndefined();
    expect(await own(marked.peer)).toEqual({ value: { mine: true } });
    expect(await ask(member, "call", "device.owner.ask")).toEqual({
      refused: MARK_WORDS.notMarkable,
    });
  });

  it("#4146: a device is told its own mark, and no other device's", async () => {
    const s = await server();
    const mac = await device(s.port, s.me);
    const laptop = await device(s.port, s.me, "Laptop");
    await markOwn(s.me, mac.peer, mac.id);
    expect(await own(mac.peer)).toEqual({ value: { mine: true } });
    expect(await own(laptop.peer)).toEqual({ value: { mine: false, terminal: "no", app: true } });
    // It can't ask about another, and its list says nothing of a mark.
    expect(await own(laptop.peer, { deviceId: mac.id })).toEqual({
      refused: MARK_WORDS.askNothing,
    });
    expect(JSON.stringify(await ask(laptop.peer, "read", "devices.list"))).not.toMatch(
      /owner|mine/,
    );
    // The owner's app is no device.
    expect(await own(s.me)).toEqual({ refused: MARK_WORDS.onlyDevice });
  });

  it("#4146: a device is told where its code can be given: in the Terminal, in the owner's app while it is open, or nowhere", async () => {
    let terminal: TerminalWay = "yes";
    const s = await server(async () => terminal);
    const mac = await device(s.port, s.me);
    expect(await own(mac.peer)).toEqual({ value: { mine: false, terminal: "yes", app: true } });
    s.me.socket.close();
    await s.me.closed;
    await vi.waitFor(async () =>
      expect(await own(mac.peer)).toEqual({ value: { mine: false, terminal: "yes", app: false } }),
    );
    terminal = "unconfirmable";
    s.clock.jump(SUDO_KEEP_MS);
    expect(await own(mac.peer)).toEqual({
      value: { mine: false, terminal: "unconfirmable", app: false },
    });
    // Asking this makes no code: nothing ends when it is asked again.
    expect(await framesOf(mac.peer)).not.toContainEqual(
      expect.objectContaining({ t: "device.mark.ended" }),
    );
  });

  it.each([
    ["is no administrator", "yes", false, "not-administrator"],
    ["is an administrator", "yes", true, "yes"],
    ["can't be told", "yes", undefined, "yes"],
    ["is no administrator and sudo needs no password", "unconfirmable", false, "unconfirmable"],
  ] as const)(
    "#4146: where the bots' account %s, a device that asks is told so",
    async (_, terminal, administrator, told) => {
      const s = await server(
        async () => terminal,
        testRecord(),
        async () => administrator,
      );
      const mac = await device(s.port, s.me);
      expect(await own(mac.peer)).toEqual({ value: { mine: false, terminal: told, app: true } });
      const { value } = await ask(mac.peer, "call", "device.owner.ask");
      expect(value!.terminal).toBe(told);
      // A line to run is given only where the Terminal takes the code.
      expect("program" in value!).toBe(told === "yes");
    },
  );

  it("#4146: a mark sudo let through is made, whatever the bots' account is", async () => {
    const s = await server(
      async () => "yes",
      testRecord(),
      async () => false,
    );
    const mac = await device(s.port, s.me);
    const pair = talking({ code: await codeOf(mac.peer) }, { yes: true });
    s.started.owner.markFromTerminal(pair.talk);
    await pair.done;
    expect(await own(mac.peer)).toEqual({ value: { mine: true } });
  });

  it("#4146: a device of a person of the team is offered no mark", async () => {
    const path = recordPath();
    const record = testRecord(path);
    const db = new DatabaseSync(path);
    onTestFinished(() => db.close());
    const token = addDevice(record, db, "sam", ["read", "operate"]);
    const s = await server(async () => "yes", record);
    const sams = await connect(s.port);
    sams.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: token });
    expect(await sams.next()).toMatchObject({ t: "welcome" });
    expect(await own(sams)).toEqual({ value: { mine: false, terminal: "no", app: false } });
  });

  it("#4146: a device takes back its own mark, and only its own", async () => {
    const s = await server();
    const mac = await device(s.port, s.me);
    const laptop = await device(s.port, s.me, "Laptop");
    for (const each of [mac, laptop]) await markOwn(s.me, each.peer, each.id);
    expect(await ask(mac.peer, "call", "device.owner.drop", { deviceId: laptop.id })).toEqual({
      refused: MARK_WORDS.askNothing,
    });
    expect(await ask(mac.peer, "call", "device.owner.drop")).toEqual({ value: null });
    expect(await own(mac.peer)).toMatchObject({ value: { mine: false } });
    expect(await own(laptop.peer)).toEqual({ value: { mine: true } });
    expect(await ask(s.me, "call", "device.owner.drop")).toEqual({
      refused: MARK_WORDS.onlyDevice,
    });
  });

  it("#4146: a device that manages the others is told which are marked, and takes that back, and never gives a mark", async () => {
    const s = await server();
    const mac = await device(s.port, s.me);
    const laptop = await device(s.port, s.me, "Laptop");
    const seen = async (peer: Peer) => {
      const rows = (await ask(peer, "read", "devices.list")).value as unknown as Frame[];
      return rows.filter((row) => "mayUnmark" in row).map(({ id }) => id);
    };
    const unmark = (peer: Peer, payload: Frame) =>
      ask(peer, "call", "device.owner.unmark", payload);
    expect(await seen(laptop.peer)).toEqual([]);
    for (const each of [mac, laptop]) await markOwn(s.me, each.peer, each.id);
    // Its own mark is told and taken back apart; and an app from before is told nothing it would draw.
    expect(await seen(laptop.peer)).toEqual([mac.id]);
    expect(await seen(mac.peer)).toEqual([laptop.id]);
    expect(await seen(s.me)).toEqual([]);
    expect(JSON.stringify(await ask(laptop.peer, "read", "devices.list"))).not.toContain(
      "ownerDevice",
    );
    // Exactly one device, and one that is there.
    for (const payload of [
      {},
      { deviceId: "device-none" },
      { deviceId: mac.id, ownerDevice: true },
      { deviceId: mac.id, code: "ABCD2345" },
    ])
      expect(await unmark(laptop.peer, payload)).toEqual({ refused: "No such device." });
    expect(await own(mac.peer)).toEqual({ value: { mine: true } });
    expect(await unmark(laptop.peer, { deviceId: mac.id })).toEqual({ value: null });
    expect(await own(mac.peer)).toMatchObject({ value: { mine: false } });
    expect(await own(laptop.peer)).toEqual({ value: { mine: true } });
    expect(await seen(laptop.peer)).toEqual([]);
  });

  it("#4146: a mark from the app needs the code that device shows", async () => {
    const s = await server();
    const mac = await device(s.port, s.me);
    const mark = () =>
      ask(s.me, "call", "device.owner.set", { deviceId: mac.id, ownerDevice: true });
    expect(await mark()).toEqual({ refused: MARK_WORDS.needsCode });
    // The same while it shows one, and that code is still good.
    const { code } = (await ask(mac.peer, "call", "device.owner.ask")).value as { code: string };
    expect(await mark()).toEqual({ refused: MARK_WORDS.needsCode });
    expect(await own(mac.peer)).toMatchObject({ value: { mine: false } });
    expect(
      await ask(s.me, "call", "device.owner.set", { deviceId: mac.id, ownerDevice: true, code }),
    ).toEqual({ value: null });
  });
});

describe("#4146: what a mark sets off", () => {
  it("#4146: a mark turns every bot's Send off and logs it in each account in one write; taking it back keeps Send and is logged", async () => {
    const s = await server();
    const account = sending(s.record);
    const mac = await device(s.port, s.me);
    const laptop = await device(s.port, s.me, "Laptop");
    await markOwn(s.me, laptop.peer, laptop.id);
    expect(account.send()).toEqual([]);
    // Send on again, then the Mac is marked with its code.
    s.record.commit({
      id: "again",
      kind: "grant.set",
      payload: {
        connectionId: account.connectionId,
        botId: "bot-1",
        capability: "send",
        mode: "ask",
        reviewed: s.record.shell().sequence,
      },
      at: 9000,
    });
    expect(account.send()).toHaveLength(1);
    const { code } = (await ask(mac.peer, "call", "device.owner.ask")).value as { code: string };
    await ask(s.me, "call", "device.owner.set", { deviceId: mac.id, ownerDevice: true, code });
    expect(account.send()).toEqual([]);
    // The owner's other marked device is told, by name, and not the app that marked it; the Mac
    // itself is told its request ended.
    expect(await framesOf(laptop.peer)).toContainEqual({
      t: "device.marked",
      deviceId: mac.id,
      name: "MacBook",
      app: true,
    });
    const macs = await framesOf(mac.peer);
    expect(macs).toContainEqual({ t: "device.mark.ended", end: "marked" });
    expect(macs.some((frame) => frame.t === "device.marked")).toBe(false);
    expect((await framesOf(s.me)).some((frame) => frame.t === "device.marked")).toBe(false);
    // Taking it back changes no grant.
    await ask(s.me, "call", "device.owner.set", { deviceId: mac.id, ownerDevice: false });
    expect(account.send()).toEqual([]);
    expect(account.log().map(({ capability, deviceId }) => ({ capability, deviceId }))).toEqual([
      { capability: "device.unmark", deviceId: mac.id },
      { capability: "device.mark", deviceId: mac.id },
      { capability: "device.mark", deviceId: laptop.id },
    ]);
    // The owner reads those lines too, though they name no agent.
    const read = await ask(s.me, "read", "connection.log", { connectionId: account.connectionId });
    expect((read.value!.entries as Frame[]).map((each) => each.capability)).toEqual([
      "device.unmark",
      "device.mark",
      "device.mark",
    ]);
  });

  it("#4146: a marked device that was closed is told, once it connects, of the marks since it was last seen", async () => {
    const s = await server();
    // Marks are logged at the real time.
    s.clock.jump(Date.now());
    sending(s.record);
    const laptop = await device(s.port, s.me, "Laptop");
    await markOwn(s.me, laptop.peer, laptop.id);
    const phone = await device(s.port, s.me, "iPhone");
    const mac = await device(s.port, s.me);
    const old = await device(s.port, s.me, "Old Mac");
    for (const each of [laptop, phone]) {
      each.peer.socket.close();
      await each.peer.closed;
    }
    await markOwn(s.me, mac.peer, mac.id);
    // One no longer marked by then isn't named.
    await markOwn(s.me, old.peer, old.id);
    await markOwn(s.me, old.peer, old.id, false);
    s.clock.jump(60_000);
    const back = async (token: string) => {
      const peer = await connect(s.port);
      peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: token });
      const told = (await framesOf(peer)).filter((frame) => frame.t === "device.marked");
      peer.socket.close();
      await peer.closed;
      return told;
    };
    expect(await back(laptop.token)).toEqual([
      { t: "device.marked", deviceId: mac.id, name: "MacBook", app: true },
    ]);
    // Not again, and never to a device that isn't marked.
    expect(await back(laptop.token)).toEqual([]);
    expect(await back(phone.token)).toEqual([]);
  });

  it("#4146: a mark that can't be written turns nothing off and logs nothing", () => {
    const record = testRecord();
    const account = sending(record);
    expect(record.markDevice("no-such-device", true)).toBe(false);
    expect(account.send()).toHaveLength(1);
    expect(account.log()).toEqual([]);
  });

  it("#4146: marking a device already marked writes nothing again", async () => {
    const s = await server();
    const account = sending(s.record);
    const mac = await device(s.port, s.me);
    await markOwn(s.me, mac.peer, mac.id);
    // Neither with a code nor without one.
    for (const more of [{}, { code: "ABCDEFGH" }])
      expect(
        await ask(s.me, "call", "device.owner.set", {
          deviceId: mac.id,
          ownerDevice: true,
          ...more,
        }),
      ).toHaveProperty("refused");
    expect(account.log()).toHaveLength(1);
  });

  it("#4146: an access log from before keeps its lines and their ids, and takes a device's", () => {
    const path = recordPath();
    const record = testRecord(path);
    const account = sending(record);
    record.beginConnectionAccess({
      connectionId: account.connectionId,
      botId: "bot-1",
      capability: "read",
    })({ outcome: "ok", count: 0, itemIds: [] });
    const before = account.log();
    record.close();
    const db = new DatabaseSync(path);
    recordAt(db, DEVICE_MARK_MIGRATION - 1);
    db.close();
    const after = testRecord(path);
    const log = () =>
      (
        after.readers()["connection.log"]!({ connectionId: account.connectionId }) as {
          value: { entries: Frame[] };
        }
      ).value.entries;
    expect(log()).toEqual(before);
    const rows = after.deviceRows();
    rows.setSharing(true);
    rows.insert({
      id: "mac",
      name: "MacBook",
      scopes: ["read", "operate", "manage"],
      tokenHash: "00",
      host: null,
      createdAt: 1,
      lastSeenAt: 1,
      claimed: true,
      pushAddress: null,
      pushChoices: null,
      pushKey: null,
    });
    expect(after.markDevice("mac", true)).toBe(true);
    expect(log()[0]).toMatchObject({ capability: "device.mark", deviceId: "mac" });
    expect(Number(log()[0]!.id)).toBeGreaterThan(Number(before[0]!.id));
  });
});

/** The answers typed in a stand-in Terminal, one per question, and what it was asked. */
function typing(...answers: (string | undefined)[]) {
  const asked: string[] = [];
  return {
    asked,
    question: async (prompt: string) => {
      asked.push(prompt);
      return answers.shift();
    },
  };
}

/** An engine that takes this user's own socket for root's, with `terminal` for its `sudo`. */
async function standalone(terminal: () => Promise<TerminalWay> = async () => "yes") {
  const folder = tempDir("mrk-", "/tmp");
  const home = join(tempDir("mrk-"), "h");
  const lines: string[] = [];
  const started = await startEngine({
    home,
    ownerSecret: SECRET,
    agents: new Map([["codex", new ScriptedAgent({ turns: [] })]]),
    env: {},
    control: { platform: process.platform, terminal: { folder, owner: me } },
    log: (line) => void lines.push(line),
    markTerminal: terminal,
    people: true,
  });
  onTestFinished(() => started.close());
  /** `pair --here --json` as the person, for a device to join with. */
  const code = async () => {
    let text = "";
    const stdout = new Writable({ write: (chunk, _, done) => done(void (text += String(chunk))) });
    await runPair({
      argv: ["--home", home, "--here", "--json"],
      personHome: home,
      platform: process.platform,
      stdout,
      euid: 1,
    });
    return (JSON.parse(text) as { code: string }).code;
  };
  const joined = async (name: string) => {
    const peer = await connect(started.port);
    peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, pair: { code: await code(), name } });
    const welcome = await peer.next();
    return { peer, id: (welcome.device as { id: string }).id };
  };
  /** `sudo clawtrate-engine pair --mine`, typing `answers`: what it printed, and how it ended. */
  const mine = async (...answers: (string | undefined)[]) => {
    let text = "";
    const stdout = new Writable({ write: (chunk, _, done) => done(void (text += String(chunk))) });
    const terminal = typing(...answers);
    const ended = await runPair({
      argv: ["--home", home, "--mine"],
      personHome: home,
      platform: "darwin",
      stdout,
      euid: 0,
      terminalFolder: folder,
      question: terminal.question,
    }).then(
      () => undefined,
      (error: Error) => error.message,
    );
    return { text, ended, asked: terminal.asked };
  };
  /** The device the owner sees marked as theirs, by name. */
  const app = await owner(started.port);
  const marked = async () =>
    ((await ask(app, "read", "devices.list")).value as unknown as Frame[]).find(
      (each) => each.ownerDevice === true,
    )?.name;
  return { folder, home, lines, port: started.port, app, joined, mine, marked };
}

/** A stand-in for `pair --mine`'s end of the talk: each answer in turn, and what it was told. */
function talking(...answers: (object | (() => object | Promise<object>))[]) {
  const gone = new AbortController();
  const said: object[] = [];
  let finish = (): void => {};
  const done = new Promise<void>((resolve) => (finish = resolve));
  const talk: MarkTalk = {
    gone: gone.signal,
    say: (each) => void said.push(each),
    async hear() {
      const next = answers.shift();
      return next && JSON.stringify(typeof next === "function" ? await next() : next);
    },
    done: finish,
  };
  return { talk, said, done, close: () => gone.abort() };
}

const endsOf = async (peer: Peer) =>
  (await framesOf(peer)).filter((frame) => frame.t === "device.mark.ended").map(({ end }) => end);
const codeOf = async (peer: Peer) =>
  (await ask(peer, "call", "device.owner.ask")).value!.code as string;
const isMarked = async (by: Peer, id: string) =>
  ((await ask(by, "read", "devices.list")).value as unknown as Frame[]).find(
    (each) => each.id === id,
  )?.ownerDevice === true;

it("#3617: pair says that its device will wait to be marked, and makes no code where none can be", async () => {
  const e = await standalone(async () => "unconfirmable");
  const pair = async (...argv: string[]) => {
    let text = "";
    const stdout = new Writable({ write: (chunk, _, done) => done(void (text += String(chunk))) });
    const { platform } = process;
    await runPair({ argv: ["--home", e.home, ...argv], personHome: e.home, platform, stdout });
    return JSON.parse(text) as Frame;
  };
  const phones = ["--host", "studio.example.invalid", "--json"];
  expect(await pair(...phones)).not.toHaveProperty("waitsForMark");
  const invite = await ask(e.app, "call", "person.invite", {
    name: "Sam",
    role: "member",
    host: null,
  });
  const sam = await connect(e.port);
  const code = { code: invite.value!.code, name: "Sam's phone" };
  sam.send({ t: "hello", protocol: ENGINE_PROTOCOL, pair: code });
  expect(await sam.next()).toMatchObject({ t: "welcome" });
  // The owner's app is open there, and takes a code itself.
  expect(await pair(...phones)).toMatchObject({ waitsForMark: true });
  e.app.socket.close();
  await e.app.closed;
  await vi.waitFor(() =>
    expect(pair(...phones)).rejects.toMatchObject({
      reason: "mark-unconfirmable",
      message: `${MARK_WORDS.unconfirmable} No code was made.`,
    }),
  );
  // One for this computer itself, as an app that comes in over SSH uses, is still made.
  expect(await pair("--here", "--json")).toMatchObject({ code: expect.any(String) });
});

describe("#4146: at the yes in the Terminal", () => {
  it("#4146: nothing is marked when pair has gone by the time sudo has answered", async () => {
    let atYes = (): void => {};
    const s = await server(async () => {
      atYes();
      return "yes";
    });
    const account = sending(s.record);
    const mac = await device(s.port, s.me);
    const pair = talking({ code: await codeOf(mac.peer) }, { yes: true });
    atYes = pair.close;
    s.started.owner.markFromTerminal(pair.talk);
    await pair.done;
    expect(await isMarked(s.me, mac.id)).toBe(false);
    expect(await endsOf(mac.peer)).toEqual(["declined"]);
    expect(account.send()).toHaveLength(1);
    expect(account.log()).toEqual([]);
  });

  it("#4146: the question says that sending email turns off, only while a bot may send", async () => {
    const s = await server(async () => "yes");
    const mac = await device(s.port, s.me);
    const asked = async () => {
      const pair = talking({ code: await codeOf(mac.peer) }, { yes: false });
      s.started.owner.markFromTerminal(pair.talk);
      await pair.done;
      const { name, sends } = (pair.said[0] as { device: { name: string; sends: boolean } }).device;
      return MARK_WORDS.question(name, sends);
    };
    expect(await asked()).toBe("Mark “MacBook” as yours? [y/N] ");
    sending(s.record);
    expect(await asked()).toBe(
      "Mark “MacBook” as yours? Sending email turns off for all your bots until you turn it on again. [y/N] ",
    );
  });

  it("#4146: a mark that can't be written is said to the device and in the Terminal, and the engine goes on", async () => {
    const path = recordPath();
    const s = await server(async () => "yes", testRecord(path));
    const account = sending(s.record);
    const mac = await device(s.port, s.me);
    const db = new DatabaseSync(path);
    onTestFinished(() => db.close());
    // The last thing a mark writes fails, as on a full disk.
    db.exec(`CREATE TRIGGER full BEFORE INSERT ON connection_log
      BEGIN SELECT RAISE(ABORT, 'disk full'); END`);
    const pair = talking({ code: await codeOf(mac.peer) }, { yes: true });
    s.started.owner.markFromTerminal(pair.talk);
    await pair.done;
    expect(pair.said.at(-1)).toEqual({ end: "failed" });
    expect(await endsOf(mac.peer)).toEqual(["failed"]);
    expect(String(s.started.lastError)).toContain("disk full");
    // The same with the code given in the app.
    const code = await codeOf(mac.peer);
    expect(
      await ask(s.me, "call", "device.owner.set", { deviceId: mac.id, ownerDevice: true, code }),
    ).toEqual({ refused: "The engine couldn't mark “MacBook” as yours. Nothing changed." });
    expect(await endsOf(mac.peer)).toEqual(["failed", "failed"]);
    expect(String(s.started.lastError)).toContain("disk full");
    expect(await isMarked(s.me, mac.id)).toBe(false);
    expect(account.send()).toHaveLength(1);
    // That request is over; a new one works once there is room.
    db.exec("DROP TRIGGER full");
    const again = talking({ code: await codeOf(mac.peer) }, { yes: true });
    s.started.owner.markFromTerminal(again.talk);
    await again.done;
    expect(again.said.at(-1)).toEqual({ marked: true });
    expect(await isMarked(s.me, mac.id)).toBe(true);
  });

  it("#7094: a mark that can't be taken back is said to be there still, wherever that is asked", async () => {
    const path = recordPath();
    const s = await server(async () => "yes", testRecord(path));
    sending(s.record);
    const mac = await device(s.port, s.me);
    await markOwn(s.me, mac.peer, mac.id);
    const db = new DatabaseSync(path);
    onTestFinished(() => db.close());
    db.exec(`CREATE TRIGGER full BEFORE INSERT ON connection_log
      BEGIN SELECT RAISE(ABORT, 'disk full'); END`);
    const still = { refused: "“MacBook” is still marked as yours. Nothing changed." };
    const off = { deviceId: mac.id, ownerDevice: false };
    expect(await ask(s.me, "call", "device.owner.set", off)).toEqual(still);
    expect(await ask(s.me, "call", "device.owner.unmark", { deviceId: mac.id })).toEqual(still);
    expect(await ask(mac.peer, "call", "device.owner.drop")).toEqual(still);
    expect(await isMarked(s.me, mac.id)).toBe(true);
    db.exec("DROP TRIGGER full");
    expect(await ask(mac.peer, "call", "device.owner.drop")).toEqual({ value: null });
    expect(await isMarked(s.me, mac.id)).toBe(false);
  });

  it.each([true, false])(
    "#4146: a device the app marks while the Terminal asks is told it is marked, whatever is typed there (yes: %s)",
    async (yes) => {
      const s = await server(async () => "yes");
      const mac = await device(s.port, s.me);
      const pair = talking({ code: await codeOf(mac.peer) }, async () => {
        await markOwn(s.me, mac.peer, mac.id);
        return { yes };
      });
      s.started.owner.markFromTerminal(pair.talk);
      await pair.done;
      expect(await endsOf(mac.peer)).toEqual(["replaced", "marked"]);
      expect(await isMarked(s.me, mac.id)).toBe(true);
      if (yes) expect(pair.said.at(-1)).toEqual({ marked: true });
    },
  );

  /** `pair --mine` against an engine that takes a code and a yes, then does `then`. */
  const answered = async (then: (talk: MarkTalk) => void) => {
    const folder = tempDir("mrk-", "/tmp");
    const home = tempDir("mrk-", "/tmp");
    const control = await startControlSocket(
      home,
      {
        port: 1,
        engineId: "engine",
        owner: {
          call: async () => ({ refused: "no" }),
          sharing: () => ({ on: false, devices: 0 }),
          tunnel: () => undefined,
          tunnelHost: async () => undefined,
          lan: () => undefined,
          codeWaits: () => false,
          codeInstead: async () => undefined,
          noKey: () => undefined,
          async markFromTerminal(talk) {
            await talk.hear(60_000);
            talk.say({ device: { name: "MacBook", joinedAt: 1, sends: false } });
            await talk.hear(60_000);
            then(talk);
          },
        },
      },
      {
        clock: { after: () => () => {} },
        platform: process.platform,
        terminal: { folder, owner: me },
      },
    );
    onTestFinished(() => control.close());
    return runPair({
      argv: ["--home", home, "--mine"],
      personHome: home,
      platform: "darwin",
      stdout: new Writable({ write: (_c, _, done) => done() }),
      euid: 0,
      terminalFolder: folder,
      question: typing("AAAAAAAA", "y").question,
    }).then(
      () => undefined,
      (error: Error) => error.message,
    );
  };

  it("#4146: with no answer after the yes, as when the engine stops, pair says to look at the device", async () => {
    const ended = await answered((talk) => talk.done());
    expect(ended).toBe(MARK_WORDS.unheard("MacBook"));
    expect(ended).not.toContain(MARK_WORDS.nothingChanged);
  });

  it("#4146: pair says when the mark couldn't be written", async () => {
    const ended = await answered((talk) => {
      talk.say({ end: "failed" });
      talk.done();
    });
    expect(ended).toBe(MARK_WORDS.failed("MacBook"));
  });
});

describe("#4146: wrong codes are counted for those who wait", () => {
  const requests = () => {
    const clock = manualClock();
    return { clock, marks: markRequests(clock, () => {}) };
  };
  const miss = { left: MARK_WRONG_TRIES - 1 };

  it("#4146: they start again once nobody waits, however that came", () => {
    const { clock, marks } = requests();
    marks.ask("mac");
    expect(marks.take("AAAAAAAA")).toEqual(miss);
    clock.advance(5 * 60_000);
    marks.ask("mac");
    expect(marks.take("AAAAAAAA")).toEqual(miss);
    marks.end("mac", "gone");
    // Given while nobody waits, it doesn't count against who asks next.
    marks.take("AAAAAAAA");
    marks.ask("phone");
    expect(marks.take("AAAAAAAA")).toEqual(miss);
  });

  it("#4146: they start again with a new code when it is the only one, and not while another waits", () => {
    const { marks } = requests();
    marks.ask("mac");
    marks.take("AAAAAAAA");
    marks.ask("mac");
    expect(marks.take("AAAAAAAA")).toEqual(miss);
    marks.ask("phone");
    expect(marks.take("AAAAAAAA")).toEqual({ left: MARK_WRONG_TRIES - 2 });
  });
});

describe("#4146: pair --mine in the administrator's Terminal", () => {
  it("#4146: pair --mine names the device whose code is typed and when it joined, and marks it only at a yes", async () => {
    const e = await standalone();
    const mac = await e.joined("MacBook");
    await e.joined("iPhone");
    const { code } = (await ask(mac.peer, "call", "device.owner.ask")).value as { code: string };
    const said = await e.mine(code, "y");
    expect(said.ended).toBeUndefined();
    expect(said.asked).toEqual([MARK_WORDS.typeCode, MARK_WORDS.question("MacBook", false)]);
    // The name in quotation marks, and when it joined on a line of its own.
    expect(said.text).toMatch(/^“MacBook”\nJoined .+\.\n/);
    expect(said.text).toContain(MARK_WORDS.marked("MacBook"));
    expect(await e.marked()).toBe("MacBook");
    expect(readdirSync(e.folder)).toEqual([]);
    // Again in the app on the engine's computer: neither code is in any log of the engine's.
    const app = await owner(e.port);
    await ask(app, "call", "device.owner.set", { deviceId: mac.id, ownerDevice: false });
    const again = (await ask(mac.peer, "call", "device.owner.ask")).value as { code: string };
    expect(
      await ask(app, "call", "device.owner.set", {
        deviceId: mac.id,
        ownerDevice: true,
        code: again.code,
      }),
    ).toEqual({ value: null });
    expect(await e.marked()).toBe("MacBook");
    for (const each of [code, again.code]) expect(e.lines.join("\n")).not.toContain(each);
    // `pair --mine` never prints it back either.
    expect(said.text).not.toContain(code);
  });

  it("#4146: anything but a yes marks nothing", async () => {
    const e = await standalone();
    const mac = await e.joined("MacBook");
    for (const answer of ["", "n", "yes please", undefined]) {
      const { code } = (await ask(mac.peer, "call", "device.owner.ask")).value as {
        code: string;
      };
      const said = await e.mine(code, answer);
      expect(said.text).toContain(MARK_WORDS.nothingChanged);
      expect(await e.marked()).toBeUndefined();
    }
  });

  it("#4146: a code no device waits with is said so, and after a few none is left to mark", async () => {
    const e = await standalone();
    const mac = await e.joined("MacBook");
    const { code } = (await ask(mac.peer, "call", "device.owner.ask")).value as { code: string };
    const said = await e.mine("AAAAAAAA", "BBBBBBBB", "CCCCCCCC", code, "y");
    expect(said.ended).toBe(MARK_WORDS.noneWaiting);
    expect(said.text.split(MARK_WORDS.noneWaiting)).toHaveLength(MARK_WRONG_TRIES);
    expect(said.asked).toEqual(Array(MARK_WRONG_TRIES).fill(MARK_WORDS.typeCode));
    // The right code came too late: the device asks again for a new one.
    expect((await e.mine(code)).text).toContain(MARK_WORDS.noneWaiting);
    expect(await e.marked()).toBeUndefined();
  });

  it("#4146: a computer that can't confirm its owner at the yes marks nothing", async () => {
    let way: TerminalWay = "yes";
    const e = await standalone(async () => way);
    const mac = await e.joined("MacBook");
    const { code } = (await ask(mac.peer, "call", "device.owner.ask")).value as { code: string };
    way = "unconfirmable";
    expect((await e.mine(code, "y")).ended).toBe(MARK_WORDS.unconfirmable);
    expect(await e.marked()).toBeUndefined();
  });

  it("#4146: a device removed or renamed before the yes isn't marked", async () => {
    const e = await standalone();
    const mac = await e.joined("MacBook");
    const { code } = (await ask(mac.peer, "call", "device.owner.ask")).value as { code: string };
    let text = "";
    const stdout = new Writable({ write: (chunk, _, done) => done(void (text += String(chunk))) });
    const answers = [code];
    const ended = await runPair({
      argv: ["--home", e.home, "--mine"],
      personHome: e.home,
      platform: "darwin",
      stdout,
      euid: 0,
      terminalFolder: e.folder,
      question: async (prompt) => {
        if (prompt !== MARK_WORDS.typeCode)
          expect(
            await ask(mac.peer, "call", "device.rename", { deviceId: mac.id, name: "Mine" }),
          ).toEqual({ value: null });
        return prompt === MARK_WORDS.typeCode ? answers.shift() : "y";
      },
    }).then(
      () => undefined,
      (error: Error) => error.message,
    );
    expect(ended).toBe(MARK_WORDS.gone("MacBook"));
    expect(await e.marked()).toBeUndefined();
  });

  it("#4146: a second connection to pair --mine's socket ends the talk, and nothing is marked", async () => {
    const e = await standalone();
    const mac = await e.joined("MacBook");
    const { code } = (await ask(mac.peer, "call", "device.owner.ask")).value as { code: string };
    let text = "";
    const stdout = new Writable({ write: (chunk, _, done) => done(void (text += String(chunk))) });
    const ended = await runPair({
      argv: ["--home", e.home, "--mine"],
      personHome: e.home,
      platform: "darwin",
      stdout,
      euid: 0,
      terminalFolder: e.folder,
      question: async (prompt) => {
        if (prompt === MARK_WORDS.typeCode) return code;
        // While the question is asked, someone else connects to the socket.
        const [dir] = readdirSync(e.folder);
        const stranger = dial(join(e.folder, dir!, "s"));
        stranger.on("error", () => {});
        onTestFinished(() => void stranger.destroy());
        await once(stranger, "connect");
        await new Promise((resolve) => setTimeout(resolve, 50));
        return "y";
      },
    }).then(
      () => undefined,
      (error: Error) => error.message,
    );
    expect(ended).toMatch(/couldn't confirm that the computer's administrator ran this/);
    expect(await e.marked()).toBeUndefined();
  });

  it("#4146: pair --mine needs sudo, a Mac, and nothing else asked of it", async () => {
    const run = (argv: string[], euid: number, platform: NodeJS.Platform = "darwin") =>
      runPair({
        argv,
        personHome: tempDir("mrk-"),
        platform,
        stdout: new Writable({ write: (_c, _, done) => done() }),
        euid,
        question: async () => "AAAAAAAA",
      }).then(
        () => undefined,
        (error: Error) => error.message,
      );
    expect(await run(["--mine"], 501)).toBe(MARK_WORDS.needsSudo("clawtrate-engine"));
    expect(MARK_WORDS.needsSudo("~/.local/bin/clawtrate-engine")).toContain(
      "sudo ~/.local/bin/clawtrate-engine pair --mine",
    );
    expect(await run(["--mine"], 0, "linux")).toBe(MARK_WORDS.unavailable);
    for (const more of [["--here"], ["--lan"], ["--json"], ["--host", "a.example"]])
      expect(await run(["--mine", ...more], 0)).toBe(MARK_WORDS.mineAlone);
  });
});

describe("#4146: sudo is asked without a password", () => {
  /** A stand-in `sudo` that ends as `ended` says, and what it was run with. */
  const standIn = (ended: (Error & { code?: unknown }) | null) => {
    const ran: { file: string; args: readonly string[] }[] = [];
    let closed = false;
    const run: RunFile = (file, args, done) => {
      ran.push({ file, args });
      queueMicrotask(() => done(ended));
      return { stdin: { end: () => void (closed = true) } };
    };
    return { run, ran, closed: () => closed };
  };

  it.each([
    ["asks for a password", Object.assign(new Error("a password is required"), { code: 1 }), "yes"],
    ["runs with none", null, "unconfirmable"],
    ["is missing", Object.assign(new Error("not found"), { code: "ENOENT" }), "unconfirmable"],
    ["is stopped", Object.assign(new Error("killed"), { code: null }), "unconfirmable"],
  ])("#4146: where sudo %s, the Terminal can confirm: %s", async (_, ended, way) => {
    const sudo = standIn(ended);
    expect(await sudoTerminal(sudo.run)()).toBe(way);
    // Never prompts, never takes a password remembered from before, and is given nothing to read.
    expect(sudo.ran).toEqual([{ file: "/usr/bin/sudo", args: ["-n", "-k", "/usr/bin/true"] }]);
    expect(sudo.closed()).toBe(true);
  });

  it.each([
    ["in the administrators' group", null, true],
    ["not in it", Object.assign(new Error("not a member"), { code: 67 }), false],
    ["not found", Object.assign(new Error("no such user"), { code: 64 }), undefined],
    ["not looked up in time", Object.assign(new Error("killed"), { code: null }), undefined],
  ])("#4146: an account %s: administrator %s", async (_, ended, administrator) => {
    const group = standIn(ended);
    expect(await administratorsGroup("robin", group.run)()).toBe(administrator);
    expect(group.ran).toEqual([
      { file: "/usr/sbin/dseditgroup", args: ["-o", "checkmember", "-m", "robin", "admin"] },
    ]);
    expect(group.closed()).toBe(true);
  });

  it("#4146: one check runs for all the devices that ask, and its answer is kept a short while", async () => {
    let time = 0;
    const waiting: ((way: TerminalWay) => void)[] = [];
    let ran = 0;
    const check = sharedCheck(
      () => {
        ran += 1;
        return new Promise((resolve) => waiting.push(resolve));
      },
      () => time,
    );
    const both = [check(), check()];
    expect(ran).toBe(1);
    waiting.shift()!("yes");
    expect(await Promise.all(both)).toEqual(["yes", "yes"]);
    time += SUDO_KEEP_MS - 1;
    expect(await check()).toBe("yes");
    expect(ran).toBe(1);
    time += 1;
    const later = check();
    expect(ran).toBe(2);
    waiting.shift()!("unconfirmable");
    expect(await later).toBe("unconfirmable");
  });

  it("#4146: a yes in the Terminal has its own check, whatever was kept for the devices that ask", async () => {
    let ran = 0;
    const s = await server(async () => {
      ran += 1;
      return "yes";
    });
    const mac = await device(s.port, s.me);
    const phone = await device(s.port, s.me, "iPhone");
    const code = await codeOf(mac.peer);
    await codeOf(phone.peer);
    expect(ran).toBe(1);
    const pair = talking({ code }, { yes: true });
    s.started.owner.markFromTerminal(pair.talk);
    await pair.done;
    expect(ran).toBe(2);
  });
});

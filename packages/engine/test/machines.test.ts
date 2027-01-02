// A machine bots work on: it joins an engine, its home, with a work code and its own switch; either
// side ends it; and it keeps its own rules. Two engines on one computer, each in a home of its own.
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { getEventListeners } from "node:events";
import {
  existsSync,
  readdirSync,
  readFileSync,
  statSync,
  utimesSync,
  watch,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:https";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { PassThrough, Readable, Writable } from "node:stream";
import {
  ScriptedAgent,
  type AgentAdapter,
  type AgentSession,
  type PermissionMode,
} from "@clawtrate/agents";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { WebSocketServer, type WebSocket } from "ws";
import { tempDir } from "../../../test/temp-dir.ts";
import { answerControl } from "../src/control.ts";
import { createDevices, deviceCalls } from "../src/devices/devices.ts";
import { lanMaterial } from "../src/lan/key.ts";
import { runServe } from "../src/serve.ts";
import {
  DEVICE_SESSION_TTL_MS,
  ENGINE_PROTOCOL,
  PAIR_CODE_TTL_MS,
  PING_INTERVAL_MS,
  startEngine,
  UNCLAIMED_SESSION_MS,
} from "../src/index.ts";
import {
  BUSY,
  desktopHome,
  markLeaving,
  JOIN_MEANS,
  JOINED_FILE,
  joinHome,
  LINK_QUIET_MS,
  LOCK_FILE,
  leaveHome,
  MAX_SESSIONS,
  NOT_JOINED,
  readWork,
  RECONNECT_FIRST_MS,
  RECONNECT_MAX_MS,
  runWorkCommand,
  setWork,
  startWork,
  stricter,
  SWITCH_OFF,
  TOO_MANY_SESSIONS,
  type WorkClock,
} from "../src/work.ts";
import { CALL_SCOPES, COMMAND_SCOPES, READ_SCOPES } from "../src/wire/scopes.ts";
import { ARCHIVED } from "../src/turns/commands.ts";
import { createTask, recordPath, sendMessage, taskIdOf, testRecord } from "./helpers.ts";
import {
  connect,
  freePort,
  manualClock,
  owner,
  SECRET,
  serve,
  until,
  type Frame,
  type Peer,
} from "./socket.ts";

const NAME = "Spare laptop";
const PIN = `${"p".repeat(42)}A`;
const DEVICE_SCOPES = ["read", "operate", "manage"];
const REFUSED = { t: "refused", reason: "credential" };
/** Ids and a token in the forms a home makes them, for what stands in for one. */
const FAKE_ENGINE = "00000000-0000-4000-8000-00000000000f";
const ANOTHER_ENGINE = "00000000-0000-4000-8000-00000000000a";
const SESSION = { id: "00000000-0000-4000-8000-000000000001", token: `${"A".repeat(42)}E` };
let ids = 0;

async function ask(peer: Peer, t: "call" | "read", kind: string, payload: Frame = {}) {
  const id = `ask-${++ids}`;
  peer.send({ t, id, kind, payload });
  const frame = await until(peer, (each) => each.t === "answer" && each.id === id);
  return frame.ok === true ? { value: frame.value } : { refused: frame.reason };
}

async function command(peer: Peer, kind: string, payload: Frame): Promise<Frame> {
  const id = `c-${++ids}`;
  peer.send({ t: "command", id, kind, payload });
  return until(peer, (frame) => frame.t === "result" && frame.id === id);
}

async function codeOf(peer: Peer, kind: "device.code.create" | "machine.code.create") {
  const answer = await ask(peer, "call", kind);
  if (!("value" in answer)) throw new Error(`no code: ${String(answer.refused)}`);
  return (answer.value as { code: string }).code;
}

/** Says hello with `asked`, a credential or a code to join or pair with. */
async function hello(port: number, asked: Frame) {
  const peer = await connect(port);
  peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, ...asked });
  return { peer, frame: await peer.next() };
}

const joinWith = (port: number, code: string) => hello(port, { join: { code, name: NAME } });
const pair = (port: number, code: string) => hello(port, { pair: { code, name: "Ada's phone" } });

/** The home: an engine's server and its owner. */
async function home(record = testRecord(), clock = manualClock(), port?: number) {
  // A home that starts again on its port finds it: no other test's server is given it meanwhile.
  const server = await serve(record, { clock, port: port ?? (await freePort()) });
  const me = await owner(server.port);
  return { record, clock, server, me, port: server.port, address: `ws://127.0.0.1:${server.port}` };
}

type Home = Awaited<ReturnType<typeof home>>;

/** Where a home is, as its work code came: its address and its engine's id. */
const homeAt = (at: Home) => ({ address: at.address, engineId: at.record.engineId });

/**
 * Something at a loopback address that answers as `answer` says, standing in for a home that
 * misbehaves; it counts the hellos it is sent.
 */
async function fakeHome(answer: (frame: Frame, socket: WebSocket) => void) {
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await new Promise((resolve) => server.once("listening", resolve));
  onTestFinished(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const seen = { hellos: 0 };
  server.on("connection", (socket) => {
    socket.on("message", (data) => {
      const frame = JSON.parse(String(data)) as Frame;
      if (frame.t === "hello") seen.hellos += 1;
      answer(frame, socket);
    });
  });
  const { port } = server.address() as { port: number };
  return { seen, address: `ws://127.0.0.1:${port}`, engineId: FAKE_ENGINE };
}

/** A welcome as a home's own engine says it to a machine. */
const welcomeAs = (engineId: string, more: Frame = {}) =>
  JSON.stringify({ t: "welcome", protocol: ENGINE_PROTOCOL, engineId, scopes: ["work"], ...more });

/** The joining computer's own home for this work, kept as if it had joined `at`. */
function keptJoined(at: { address: string; engineId: string }): string {
  const work = join(tempDir("engine-work-"), "work");
  setWork(work, { on: true });
  const joined = { address: at.address, engineId: at.engineId, ...SESSION };
  writeFileSync(join(work, JOINED_FILE), JSON.stringify(joined), { mode: 0o600 });
  return work;
}

/** Resolves once the session has closed. */
const closing = (session: AgentSession) =>
  new Promise<void>((resolve) => {
    session.subscribe((event) => {
      if (event.type === "session" && event.status === "closed") resolve();
    });
  });

/**
 * A whole engine in `engineHome`, whose scripted agents are kept in `agents`, and its owner. Codex
 * is signed in there, and Claude Code is signed out.
 */
async function engineAt(
  engineHome: string,
  agents: ScriptedAgent[] = [],
  named: string[] = [],
  remoteTurns = true,
  computer?: { host: string; os: string; arch: string },
) {
  const adapter = (signedIn: boolean): AgentAdapter => ({
    kind: "scripted",
    capabilities: () => new ScriptedAgent({ turns: [] }).capabilities(),
    look: async () => ({ found: true, signedIn }),
    nameTask: async ({ text }) => (named.push(text), "Named"),
    openSession: (input) => {
      const agent = new ScriptedAgent({ turns: [[{ type: "say", pieces: ["Done"] }]] });
      agents.push(agent);
      return agent.openSession(input);
    },
  });
  const clock = manualClock();
  const running = await startEngine({
    home: engineHome,
    remoteTurns,
    ownerSecret: SECRET,
    agents: new Map([
      ["codex", adapter(true)],
      ["claude", adapter(false)],
    ]),
    env: {},
    clock,
    ...(computer && { computer }),
    ...(!existsSync(engineHome) && { port: await freePort() }),
  });
  onTestFinished(() => running.close());
  return { running, clock, me: await owner(running.port) };
}

const machines = async (me: Peer) => (await ask(me, "read", "machines.list")).value as Frame[];

/**
 * The joining computer's own home for this work, with its switch on, joined to `at`, once the home
 * has let go of the socket it joined on: a later `connected` is the link's.
 */
async function joined(at: Home, work = join(tempDir("engine-work-"), "work")): Promise<string> {
  setWork(work, { on: true });
  await joinHome(work, homeAt(at), await codeOf(at.me, "machine.code.create"), NAME);
  const { id } = readWork(work).home!;
  await vi.waitFor(async () =>
    expect(await machines(at.me)).toContainEqual(expect.objectContaining({ id, connected: false })),
  );
  return work;
}

/** `work` running for the joining computer until the test ends, with its own agents. */
function working(
  work: string,
  options: { clock?: WorkClock; agents?: ReadonlyMap<string, AgentAdapter> } = {},
) {
  const stop = new AbortController();
  const { clock, agents = new Map() } = options;
  const running = startWork({
    home: work,
    agents,
    env: { PATH: "/usr/bin", HOME: "/machine/own" },
    signal: stop.signal,
    ...(clock && { clock }),
  });
  onTestFinished(async () => {
    stop.abort();
    await running.done;
  });
  return { ...running, signal: stop.signal, stop: () => stop.abort() };
}

/** Keeps `work` linked to its home until the test ends; resolves when the work ends for good. */
const linked = (work: string, clock?: WorkClock): Promise<void> =>
  working(work, clock && { clock }).done;

const connected = (me: Peer) =>
  vi.waitFor(async () => expect(await machines(me)).toMatchObject([{ connected: true }]));

function lines() {
  const said: string[] = [];
  const stdout = new Writable({
    write(chunk, _encoding, done) {
      said.push(String(chunk).trimEnd());
      done();
    },
  });
  return { said, stdout };
}

describe("a machine joins a home", () => {
  it("F-710 joins with a work code and its own switch, and is listed apart from paired devices", async () => {
    const at = await home();
    const work = join(tempDir("engine-work-"), "work");
    const { said, stdout } = lines();
    const stop = new AbortController();
    const run = (argv: string[], stdin = "") =>
      runWorkCommand({
        argv: [...argv, "--home", work],
        personHome: tempDir("engine-person-"),
        agents: new Map(),
        env: {},
        stdin: Readable.from([stdin]),
        stdout,
        signal: stop.signal,
      });
    await run(["on"]);
    // A work code comes with the engine's id, which the joining computer checks; a device code
    // has none.
    const made = await ask(at.me, "call", "machine.code.create");
    expect(made.value).toMatchObject({ engineId: at.record.engineId });
    expect((await ask(at.me, "call", "device.code.create")).value).not.toHaveProperty("engineId");
    const { code } = made.value as { code: string };
    const engine = at.record.engineId;
    await run(["join", "--address", at.address, "--engine", engine, "--name", NAME], `${code}\n`);
    expect(said.slice(-2)).toEqual([
      JOIN_MEANS,
      "This computer joined the engine. Keep it connected with: clawtrate-engine work",
    ]);
    const { home: place } = readWork(work);
    expect(place).toEqual({
      address: at.address,
      engineId: engine,
      id: expect.any(String),
      token: expect.any(String),
    });
    // Joining took its session up: it lasts past the 10 minutes one never taken up has.
    at.clock.advance(UNCLAIMED_SESSION_MS + 1);
    expect(await machines(at.me)).toMatchObject([{ id: place!.id }]);

    const running = run([]);
    onTestFinished(async () => {
      stop.abort();
      await running;
    });
    await connected(at.me);
    expect(await machines(at.me)).toEqual([
      {
        id: place!.id,
        name: NAME,
        createdAt: expect.any(Number),
        lastSeenAt: expect.any(Number),
        connected: true,
      },
    ]);
    // Its session has `work` alone.
    expect((await hello(at.port, { credential: place!.token })).frame).toMatchObject({
      t: "welcome",
      scopes: ["work"],
    });

    const { frame } = await pair(at.port, await codeOf(at.me, "device.code.create"));
    const phone = (frame as { device: { id: string } }).device.id;
    expect((await ask(at.me, "read", "devices.list")).value).toMatchObject([{ id: phone }]);
    expect(await machines(at.me)).toMatchObject([{ id: place!.id }]);
    at.me.send({ t: "follow", stream: "shell" });
    expect(await until(at.me, (each) => each.t === "shell")).toMatchObject({
      sharing: { on: true, devices: 1 },
    });
  });

  it("F-710 a code without the joining computer's switch is refused there, and stays good", async () => {
    const at = await home();
    const work = join(tempDir("engine-work-"), "work");
    const code = await codeOf(at.me, "machine.code.create");
    await expect(joinHome(work, homeAt(at), code, NAME)).rejects.toThrow(SWITCH_OFF);
    expect(readWork(work)).toEqual({ on: false, limit: null });
    expect(await machines(at.me)).toEqual([]);

    setWork(work, { on: true });
    await joinHome(work, homeAt(at), code, NAME);
    expect(await machines(at.me)).toMatchObject([{ name: NAME }]);
  });

  it("F-710 joins only the engine its code came from, and never in plain text to another computer", async () => {
    const at = await home();
    const work = join(tempDir("engine-work-"), "work");
    setWork(work, { on: true });
    const code = await codeOf(at.me, "machine.code.create");
    const pin = "A".repeat(42) + "E";
    for (const address of [
      `ws://192.0.2.10:${at.port}`,
      "ws://example.invalid:8080",
      "ws://127.0.0.1",
      "http://127.0.0.1:8080",
    ]) {
      await expect(joinHome(work, { ...homeAt(at), address }, code, NAME)).rejects.toThrow(
        "The home's address is wss://",
      );
    }
    // A pin is for the local network's encrypted address, never a plain one.
    await expect(joinHome(work, { ...homeAt(at), pin }, code, NAME)).rejects.toThrow(
      "The home's address is wss://",
    );
    // Another engine at the address: nothing is kept, and the session it gave is ended there.
    await expect(
      joinHome(work, { ...homeAt(at), engineId: ANOTHER_ENGINE }, code, NAME),
    ).rejects.toThrow("That address answered as another engine than the code's.");
    expect(readWork(work).home).toBeUndefined();
    expect(await machines(at.me)).toEqual([]);
  });

  it("F-710 a welcome that isn't a home's, or a session it can't keep, is not joined", async () => {
    const answers = [
      "null",
      "[]",
      welcomeAs(FAKE_ENGINE, { scopes: ["read", "operate", "manage"], machine: SESSION }),
      welcomeAs(FAKE_ENGINE, { scopes: "work", machine: SESSION }),
      welcomeAs(FAKE_ENGINE, { protocol: ENGINE_PROTOCOL + 1, machine: SESSION }),
      welcomeAs(ANOTHER_ENGINE, { machine: SESSION }),
      welcomeAs(FAKE_ENGINE, { machine: { id: 5, token: null } }),
      welcomeAs(FAKE_ENGINE, { machine: { id: SESSION.id } }),
      welcomeAs(FAKE_ENGINE, { machine: { ...SESSION, id: "machine-1" } }),
      welcomeAs(FAKE_ENGINE, { machine: { ...SESSION, token: "token-1" } }),
    ];
    for (const said of answers) {
      const fake = await fakeHome((_frame, socket) => socket.send(said));
      const work = join(tempDir("engine-work-"), "work");
      setWork(work, { on: true });
      await expect(joinHome(work, fake, "ABCDEFGHIJKLMNOPQRST", NAME)).rejects.toThrow();
      expect(readWork(work)).toEqual({ on: true, limit: null });
    }
  });

  it("F-710 a switch turned off while joining keeps nothing, and the session is ended there", async () => {
    const at = await home();
    const work = join(tempDir("engine-work-"), "work");
    setWork(work, { on: true });
    const joining = joinHome(work, homeAt(at), await codeOf(at.me, "machine.code.create"), NAME);
    setWork(work, { on: false });
    await expect(joining).rejects.toThrow(SWITCH_OFF);
    expect(readWork(work).home).toBeUndefined();
    expect(await machines(at.me)).toEqual([]);
  });

  it("F-710 a join says it joined only once the home confirms it, and one the home ends as it joins keeps nothing", async () => {
    const run = (at: { address: string; engineId: string }) => {
      const work = join(tempDir("engine-work-"), "work");
      setWork(work, { on: true });
      const { said, stdout } = lines();
      const ran = runWorkCommand({
        argv: [
          "join",
          "--address",
          at.address,
          "--engine",
          at.engineId,
          "--name",
          NAME,
          "--home",
          work,
        ],
        personHome: tempDir("engine-person-"),
        agents: new Map(),
        env: {},
        stdin: Readable.from(["ABCDEFGHIJKLMNOPQRST\n"]),
        stdout,
        signal: new AbortController().signal,
      });
      return { work, said, ran };
    };
    // A home that welcomes it, then closes at its first word: kept, for `work` to link or forget.
    const quiet = await fakeHome((frame, socket) => {
      if (frame.t === "hello") return socket.send(welcomeAs(FAKE_ENGINE, { machine: SESSION }));
      socket.close();
    });
    const kept = run(quiet);
    await kept.ran;
    expect(kept.said).toEqual([
      JOIN_MEANS,
      "The engine didn't confirm this computer joined it. clawtrate-engine work links it once the engine answers, or forgets it if the engine ended it.",
    ]);
    expect(readWork(kept.work).home).toEqual({
      address: quiet.address,
      engineId: FAKE_ENGINE,
      ...SESSION,
    });

    // One that ends the session at its first word.
    const ending = await fakeHome((frame, socket) => {
      if (frame.t === "hello") return socket.send(welcomeAs(FAKE_ENGINE, { machine: SESSION }));
      const ended = { engineId: FAKE_ENGINE, machineId: SESSION.id };
      socket.send(JSON.stringify({ t: "refused", reason: "revoked", ended }));
      socket.close();
    });
    const none = run(ending);
    await expect(none.ran).rejects.toThrow("Nothing was joined.");
    expect(readWork(none.work)).toEqual({ on: true, limit: null });
  });

  it("F-710 its files change one process at a time, each replaced whole and kept private", async () => {
    const at = await home();
    const work = join(tempDir("engine-work-"), "work");
    setWork(work, { on: true });
    const path = join(work, "work.json");
    const before = statSync(path).ino;
    setWork(work, { limit: "ask" });
    expect(statSync(path).ino).not.toBe(before);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(readWork(work)).toEqual({ on: true, limit: "ask" });

    // Another process is changing them: nothing here is written meanwhile, and a session the home
    // gave a join is ended there.
    const lock = join(work, LOCK_FILE);
    writeFileSync(lock, "");
    expect(() => setWork(work, { on: false })).toThrow(BUSY);
    await expect(
      joinHome(work, homeAt(at), await codeOf(at.me, "machine.code.create"), NAME),
    ).rejects.toThrow(BUSY);
    expect(readWork(work)).toEqual({ on: true, limit: "ask" });
    expect(await machines(at.me)).toEqual([]);
    // A lock left by a process that stopped holding it is taken over.
    utimesSync(lock, new Date(Date.now() - 60_000), new Date(Date.now() - 60_000));
    setWork(work, { on: false });
    expect(readWork(work).on).toBe(false);
    expect(readdirSync(work).filter((name) => name !== "bots")).toEqual(["work.json"]);
  });

  it("F-710 of two joins at once, one keeps its home and the other's session is ended there", async () => {
    const first = await home();
    const second = await home();
    const work = join(tempDir("engine-work-"), "work");
    setWork(work, { on: true });
    const codes = [
      await codeOf(first.me, "machine.code.create"),
      await codeOf(second.me, "machine.code.create"),
    ];
    const results = await Promise.allSettled([
      joinHome(work, homeAt(first), codes[0]!, NAME),
      joinHome(work, homeAt(second), codes[1]!, NAME),
    ]);
    expect(results.map((result) => result.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(results.find((result) => result.status === "rejected")).toMatchObject({
      reason: {
        message: "This computer joined another engine meanwhile. Nothing else was joined.",
      },
    });
    const kept = readWork(work).home!;
    expect([...(await machines(first.me)), ...(await machines(second.me))]).toEqual([
      expect.objectContaining({ id: kept.id }),
    ]);
  });

  it("F-710 a code whose tunnel host comes after sharing is turned off is never made", async () => {
    const devices = createDevices({
      rows: testRecord().deviceRows(),
      clock: manualClock(),
      ended: () => {},
      sharingChanged: () => {},
    });
    let found = (_host: string | undefined): void => {};
    const calls = deviceCalls(
      devices,
      FAKE_ENGINE,
      () => {},
      () => new Promise((resolve) => (found = resolve)),
    );
    const owner = { deviceId: undefined, host: "127.0.0.1:4317" };
    for (const kind of ["machine.code.create", "device.code.create"]) {
      const asking = calls[kind]!({}, owner);
      devices.off();
      found("box.example.invalid");
      expect(await asking).toEqual({ refused: "Sharing was turned off. No code was made." });
      expect(devices.sharing()).toEqual({ on: false, devices: 0 });
    }
    // Asked after, it is made, and sharing is on.
    const asking = calls["machine.code.create"]!({}, owner);
    found("box.example.invalid");
    expect(await asking).toMatchObject({ value: { host: "box.example.invalid" } });
    expect(devices.sharing().on).toBe(true);
  });

  it("F-710 a device code never joins, and a work code never pairs a device", async () => {
    const at = await home();
    const device = await codeOf(at.me, "device.code.create");
    const work = await codeOf(at.me, "machine.code.create");
    expect((await joinWith(at.port, device)).frame).toEqual(REFUSED);
    expect((await pair(at.port, work)).frame).toEqual(REFUSED);

    // Neither was used up: each is still good for its own kind.
    const machine = (await joinWith(at.port, work)).frame;
    expect(machine).toMatchObject({
      t: "welcome",
      scopes: ["work"],
      machine: { id: expect.any(String) },
    });
    expect(machine).not.toHaveProperty("device");
    const phone = (await pair(at.port, device)).frame;
    expect(phone).toMatchObject({
      t: "welcome",
      scopes: DEVICE_SCOPES,
      device: { id: expect.any(String) },
    });
    expect(phone).not.toHaveProperty("machine");
  });

  it("F-710 SSH access alone grants nothing: the control socket makes no work code, and its code can't join", async () => {
    const at = await home();
    const engine = { port: at.port, engineId: at.record.engineId, owner: at.server.owner };
    const control = (line: string) =>
      answerControl(engine, line, new AbortController().signal, at.clock);
    for (const line of [
      '{"request":"code","work":true}',
      '{"request":"work-code"}',
      '{"request":"machine-code"}',
    ]) {
      expect(await control(line)).toEqual({ ok: false, reason: "unknown request" });
    }
    // What `pair --here` asks for, over SSH or at the computer.
    const here = (await control('{"request":"code","host":null}')) as unknown as { code: string };
    expect((await joinWith(at.port, here.code)).frame).toEqual(REFUSED);
    const { peer, frame } = await pair(at.port, here.code);
    expect(frame).toMatchObject({ t: "welcome", scopes: DEVICE_SCOPES });
    // A device's session can't leave as a machine does.
    peer.send({ t: "leave" });
    expect(await peer.next()).toEqual(REFUSED);
    expect(await machines(at.me)).toEqual([]);
  });

  it("F-710 a used or five-minute-old work code is refused", async () => {
    const at = await home();
    const first = await codeOf(at.me, "machine.code.create");
    const second = await codeOf(at.me, "machine.code.create");
    expect((await joinWith(at.port, first)).frame).toMatchObject({
      t: "welcome",
      scopes: ["work"],
    });
    expect((await joinWith(at.port, first)).frame).toEqual(REFUSED);
    at.clock.advance(PAIR_CODE_TTL_MS);
    expect((await joinWith(at.port, second)).frame).toEqual(REFUSED);
    expect(await machines(at.me)).toHaveLength(1);
  });

  it("F-710 a machine's session is refused every command, read and call, and the shell", async () => {
    const { running, me } = await engineAt(join(tempDir("engine-home-"), "home"));
    const { peer, frame } = await joinWith(running.port, await codeOf(me, "machine.code.create"));
    const { token } = (frame as { machine: { token: string } }).machine;
    for (const kind of Object.keys(COMMAND_SCOPES)) {
      expect(await command(peer, kind, {})).toMatchObject({ ok: false, reason: "not allowed" });
    }
    for (const [t, table] of [
      ["read", READ_SCOPES],
      ["call", CALL_SCOPES],
    ] as const) {
      for (const kind of Object.keys(table)) {
        expect(await ask(peer, t, kind)).toEqual({ refused: "not allowed" });
      }
    }
    peer.send({ t: "ping" });
    expect(await peer.next()).toEqual({ t: "pong" });
    for (const follow of [{ stream: "shell" }, { stream: "task", taskId: "task-1" }]) {
      const again = (await hello(running.port, { credential: token })).peer;
      again.send({ t: "follow", ...follow });
      expect(await again.next()).toEqual(REFUSED);
    }
  });
});

describe("either side ends it", () => {
  it("F-710 Leave on the machine ends its session on the home at once", async () => {
    const at = await home();
    const work = await joined(at);
    const { id, token } = readWork(work).home!;
    const link = linked(work);
    await connected(at.me);
    expect(await leaveHome(work)).toBe(true);
    await link;
    expect(readWork(work)).toEqual({ on: true, limit: null });
    expect(await machines(at.me)).toEqual([]);
    // Its token is refused, and the home says which engine ended which session, over a restart too.
    const ended = { engineId: at.record.engineId, machineId: id };
    expect((await hello(at.port, { credential: token })).frame).toEqual({
      t: "refused",
      reason: "revoked",
      ended,
    });
  });

  it("F-710 a Leave the home can't hear yet keeps the session, and `work` tells the home once it can, with the switch off too", async () => {
    const record = testRecord();
    const first = await home(record);
    const work = await joined(first);
    const { id, token } = readWork(work).home!;
    await first.server.close();
    expect(await leaveHome(work)).toBe(false);
    expect(readWork(work).home).toMatchObject({ id, token, leaving: true });
    // Nothing else is joined, and no session opens, until the home has heard it.
    await expect(joinHome(work, homeAt(first), "ABCDEFGHIJKLMNOPQRST", NAME)).rejects.toThrow(
      "This computer works for another engine already.",
    );
    const early = working(work);
    await expect(early.open({ botId: "pip", agent: "codex", instructions: "" })).rejects.toThrow(
      NOT_JOINED,
    );
    early.stop();
    await early.done;
    setWork(work, { on: false });

    const again = await home(record, manualClock(), first.port);
    expect(await machines(again.me)).toMatchObject([{ id }]);
    await linked(work);
    expect(readWork(work).home).toBeUndefined();
    expect(await machines(again.me)).toEqual([]);
  });

  it("F-710 a running `work` tells the home of a Leave it finds kept", async () => {
    const at = await home();
    const work = await joined(at);
    const running = working(work);
    await connected(at.me);
    // As a Leave whose own word to the home was lost leaves it, while this link stays up.
    const kept = JSON.parse(readFileSync(join(work, JOINED_FILE), "utf8")) as Frame;
    writeFileSync(join(work, JOINED_FILE), JSON.stringify({ ...kept, leaving: true }));
    running.refresh();
    await running.done;
    expect(readWork(work).home).toBeUndefined();
    expect(await machines(at.me)).toEqual([]);
  });

  it("F-710 a refusal that doesn't name this session at its own engine ends nothing here", async () => {
    const refusals = [
      { t: "refused", reason: "credential" },
      { t: "refused", reason: "revoked" },
      {
        t: "refused",
        reason: "revoked",
        ended: { engineId: ANOTHER_ENGINE, machineId: SESSION.id },
      },
      { t: "refused", reason: "revoked", ended: { engineId: FAKE_ENGINE, machineId: "machine-2" } },
    ];
    for (const refusal of refusals) {
      // Another engine at the address, which never had this session.
      const fake = await fakeHome((_frame, socket) => {
        socket.send(JSON.stringify(refusal));
        socket.close();
      });
      const work = keptJoined(fake);
      expect(await leaveHome(work)).toBe(false);
      expect(readWork(work).home).toMatchObject({ ...SESSION, leaving: true });
      const clock = manualClock();
      working(work, { clock });
      await vi.waitFor(() => {
        clock.advance(RECONNECT_FIRST_MS);
        expect(fake.seen.hellos).toBeGreaterThanOrEqual(3);
      });
      expect(readWork(work).home).toMatchObject(SESSION);
    }
  });

  it("F-710 Leave says the machine left only once the home confirms it", async () => {
    // A home that welcomes the machine, then closes without ending its session.
    const fake = await fakeHome((frame, socket) => {
      if (frame.t === "hello") return socket.send(welcomeAs(FAKE_ENGINE));
      socket.close();
    });
    const work = keptJoined(fake);
    expect(await leaveHome(work)).toBe(false);
    expect(readWork(work).home).toMatchObject({ id: SESSION.id, leaving: true });
    const { said, stdout } = lines();
    await runWorkCommand({
      argv: ["leave", "--home", work],
      personHome: tempDir("engine-person-"),
      agents: new Map(),
      env: {},
      stdin: Readable.from([]),
      stdout,
      signal: new AbortController().signal,
    });
    expect(said).toEqual([
      "This computer works for that engine no more, but couldn't tell it yet. clawtrate-engine work tells it once it can be reached.",
    ]);
  });

  it.each([
    ["on the web", ["--address", "wss://studio.example", "--name", NAME]],
    ["on another port", ["--address", "wss://studio.example:8443", "--name", NAME]],
    ["on the local network", ["--address", "wss://studio.local:4791", "--pin", PIN]],
    ["through a forward", ["--address", "ws://127.0.0.1:4790", "--name", NAME]],
    ["through a forward by name", ["--address", "ws://localhost:4790"]],
    ["through a forward over IPv6", ["--address", "ws://[::1]:4790"]],
    ["with a home of its own", ["--address", "wss://studio.example", "--home"]],
  ])(
    "#2531: before it asks for the code, work join says what whoever controls the engine's computer can then do: %s",
    async (_way, given) => {
      const { said, stdout } = lines();
      const code = new PassThrough();
      const stop = new AbortController();
      const argv = ["join", ...given, "--engine", FAKE_ENGINE];
      const at = argv.indexOf("--home");
      if (at !== -1) argv.splice(at + 1, 0, join(tempDir("engine-work-"), "work"));
      const joining = runWorkCommand({
        argv,
        personHome: tempDir("engine-person-"),
        agents: new Map(),
        env: {},
        stdin: code,
        stdout,
        signal: stop.signal,
      });
      // No code was given yet.
      await vi.waitFor(() =>
        expect(said).toEqual([
          "Whoever controls that computer can then do anything on this one that you can.",
        ]),
      );
      stop.abort();
      await expect(joining).rejects.toThrow("aborted");
      expect(said).toHaveLength(1);
    },
  );

  it("F-710 Ctrl-C ends a join or a Leave still waiting, and a join it ends keeps nothing", async () => {
    // A home that never answers.
    const fake = await fakeHome(() => {});
    const work = join(tempDir("engine-work-"), "work");
    setWork(work, { on: true });
    const { said, stdout } = lines();
    const run = (argv: string[], stdin: Readable, signal: AbortSignal) =>
      runWorkCommand({
        argv: [...argv, "--home", work],
        personHome: tempDir("engine-person-"),
        agents: new Map(),
        env: {},
        stdin,
        stdout,
        signal,
      });
    const joining = ["join", "--address", fake.address, "--engine", fake.engineId, "--name", NAME];
    const code = "ABCDEFGHIJKLMNOPQRST\n";

    // While it waits for the code: one typed after is never sent.
    const typing = new PassThrough();
    const early = new AbortController();
    const waiting = run(joining, typing, early.signal);
    early.abort();
    typing.end(code);
    await expect(waiting).rejects.toThrow("aborted");
    // While it dials.
    const late = new AbortController();
    const dialling = run(joining, Readable.from([code]), late.signal);
    await vi.waitFor(() => expect(fake.seen.hellos).toBe(1));
    late.abort();
    await expect(dialling).rejects.toThrow("aborted");
    expect(readWork(work)).toEqual({ on: true, limit: null });

    // A Leave the home doesn't answer is kept, for `work` to tell it.
    writeFileSync(
      join(work, JOINED_FILE),
      JSON.stringify({ address: fake.address, engineId: FAKE_ENGINE, ...SESSION }),
      { mode: 0o600 },
    );
    const stop = new AbortController();
    const leaving = run(["leave"], Readable.from([]), stop.signal);
    await vi.waitFor(() => expect(fake.seen.hellos).toBe(2));
    stop.abort();
    await leaving;
    expect(said).toEqual([
      ...[JOIN_MEANS, JOIN_MEANS],
      "This computer works for that engine no more, but couldn't tell it yet. clawtrate-engine work tells it once it can be reached.",
    ]);
    expect(readWork(work).home).toMatchObject({ ...SESSION, leaving: true });
  });

  it("F-710 Remove on the home ends it at once, and the machine forgets the home", async () => {
    const at = await home();
    const work = await joined(at);
    const { id } = readWork(work).home!;
    const link = linked(work);
    await connected(at.me);
    // A machine and a device are removed each by their own call.
    expect(await ask(at.me, "call", "device.revoke", { deviceId: id })).toEqual({
      refused: "No such device.",
    });
    const { frame } = await pair(at.port, await codeOf(at.me, "device.code.create"));
    const phone = (frame as { device: { id: string } }).device.id;
    expect(await ask(at.me, "call", "machine.remove", { machineId: phone })).toEqual({
      refused: "No such machine.",
    });
    expect(await ask(at.me, "call", "machine.remove", { machineId: id })).toEqual({ value: null });
    await link;
    expect(readWork(work).home).toBeUndefined();
    expect(await machines(at.me)).toEqual([]);
    expect((await ask(at.me, "read", "devices.list")).value).toMatchObject([{ id: phone }]);
  });

  it("F-710 Remove takes effect while the machine is away, and it forgets the home when it dials", async () => {
    const at = await home();
    const work = await joined(at);
    const { id } = readWork(work).home!;
    expect(await ask(at.me, "call", "machine.remove", { machineId: id })).toEqual({ value: null });
    expect(await machines(at.me)).toEqual([]);
    await linked(work);
    expect(readWork(work).home).toBeUndefined();
  });

  it("F-710 turning sharing off on the home ends it too", async () => {
    const at = await home();
    const work = await joined(at);
    const link = linked(work);
    await connected(at.me);
    expect(await ask(at.me, "call", "sharing.off")).toEqual({ value: null });
    await link;
    expect(readWork(work).home).toBeUndefined();
  });

  it("F-710 an ended session found on dialling forgets only that session, never a later join", async () => {
    const at = await home();
    const work = await joined(at);
    const { id } = readWork(work).home!;
    expect(await ask(at.me, "call", "machine.remove", { machineId: id })).toEqual({ value: null });
    const later = readFileSync(join(await joined(at), JOINED_FILE), "utf8");
    // `work` dials with the ended session, and the computer joins again before the home answers.
    working(work);
    writeFileSync(join(work, JOINED_FILE), later);
    await vi.waitFor(async () =>
      expect(await machines(at.me)).toMatchObject([{ id: JSON.parse(later).id, connected: true }]),
    );
    expect(readFileSync(join(work, JOINED_FILE), "utf8")).toBe(later);
  });

  it("F-710 a connected machine is in use however quiet it is, and its session outlasts 30 days", async () => {
    const at = await home();
    const work = await joined(at);
    void linked(work);
    await connected(at.me);
    const { id } = readWork(work).home!;
    const now = DEVICE_SESSION_TTL_MS - PING_INTERVAL_MS;
    at.clock.advance(now);
    // The home's ping, which the machine answers on its session.
    await vi.waitFor(async () =>
      expect(await machines(at.me)).toMatchObject([{ id, lastSeenAt: now }]),
    );
    at.clock.advance(2 * PING_INTERVAL_MS);
    expect(await machines(at.me)).toMatchObject([{ id, connected: true }]);
  });

  it("F-710 a home that answers what can't be read is not linked, and is dialled again", async () => {
    const fake = await fakeHome((_frame, socket) => socket.send("null"));
    const work = keptJoined(fake);
    const clock = manualClock();
    const running = working(work, { clock });
    await vi.waitFor(() => {
      clock.advance(RECONNECT_MAX_MS);
      expect(fake.seen.hellos).toBeGreaterThanOrEqual(3);
    });
    expect(readWork(work).home).toMatchObject({ id: SESSION.id });
    // Each wait to dial again lets go of the work's signal once it ends.
    expect(getEventListeners(running.signal, "abort").length).toBeLessThanOrEqual(1);
  });

  it("F-710 a link that sends what can't be read once linked is ended, and dialled again", async () => {
    const fake = await fakeHome((frame, socket) => {
      if (frame.t !== "hello") return;
      socket.send(welcomeAs(FAKE_ENGINE));
      socket.send("null");
    });
    const work = keptJoined(fake);
    const clock = manualClock();
    working(work, { clock });
    // Sooner than a quiet link is cut.
    await vi.waitFor(() => {
      clock.advance(RECONNECT_FIRST_MS);
      expect(fake.seen.hellos).toBeGreaterThanOrEqual(2);
    });
    expect(readWork(work).home).toMatchObject({ id: SESSION.id });
  });

  it("F-710 on the local network, only the home whose key matches the pin hears anything", async () => {
    const made = lanMaterial(tempDir("engine-lan-"), true);
    if ("refused" in made) throw new Error(made.refused);
    const server = createServer({ key: made.key, cert: made.cert });
    const sockets = new WebSocketServer({ server });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    onTestFinished(async () => {
      sockets.close();
      await new Promise((resolve) => server.close(resolve));
    });
    const heard = { dials: 0, connections: 0, frames: 0 };
    server.on("connection", () => (heard.dials += 1));
    sockets.on("connection", (socket) => {
      heard.connections += 1;
      socket.on("message", () => (heard.frames += 1));
    });
    const address = `wss://127.0.0.1:${(server.address() as { port: number }).port}`;
    const joinedAt = (pin: string) => {
      const work = keptJoined({ address, engineId: FAKE_ENGINE });
      const kept = JSON.parse(readFileSync(join(work, JOINED_FILE), "utf8")) as Frame;
      writeFileSync(join(work, JOINED_FILE), JSON.stringify({ ...kept, pin }));
      return work;
    };

    // Another key: each dial is ended before even the request for the socket is sent.
    const clock = manualClock();
    const other = working(joinedAt(`${"B".repeat(42)}E`), { clock });
    await vi.waitFor(() => {
      clock.advance(RECONNECT_MAX_MS);
      expect(heard.dials).toBeGreaterThanOrEqual(2);
    });
    other.stop();
    await other.done;
    expect(heard).toMatchObject({ connections: 0, frames: 0 });
    // Its own key: the hello is sent.
    working(joinedAt(made.pin));
    await vi.waitFor(() => expect(heard.frames).toBe(1));
  });

  it("F-710 the machine dials its home again by itself while it is kept", async () => {
    const record = testRecord();
    const first = await home(record);
    const work = await joined(first);
    const clock = manualClock();
    void linked(work, clock);
    await connected(first.me);
    await first.server.close();
    const again = await home(record, manualClock(), first.port);
    await vi.waitFor(async () => {
      clock.advance(RECONNECT_FIRST_MS);
      expect(await machines(again.me)).toMatchObject([{ connected: true }]);
    });
    expect(readWork(work).home?.address).toBe(first.address);
  });

  /**
   * Until the system tells of each change in `folder`, and of all that was changed before. It can set
   * a watch up a moment after it was opened, and then never tells of a change made in between.
   */
  async function tellsOfChanges(folder: string): Promise<void> {
    const heard = new Set<string | null>();
    const watcher = watch(folder, (_, name) => void heard.add(name));
    onTestFinished(() => watcher.close());
    const hears = (check: () => void) => vi.waitFor(check, { timeout: 50_000, interval: 100 });
    await hears(() => {
      writeFileSync(join(folder, "first.txt"), "");
      expect(heard.size).toBeGreaterThan(0);
    });
    // They come in order: with this one, every earlier one has come.
    writeFileSync(join(folder, "last.txt"), "");
    await hears(() => expect(heard).toContain("last.txt"));
  }

  it("#2531: a change in its folder makes the machine dial at once, and only a wait it waited out makes the next one longer", async () => {
    const first = await home();
    const work = await joined(first);
    const clock = manualClock();
    const waits: number[] = [];
    let dials = 0;
    let scheduled = Promise.withResolvers<number>();
    const running = working(work, {
      clock: {
        after(ms, fn) {
          if (ms === LINK_QUIET_MS) dials++;
          if (ms <= RECONNECT_MAX_MS) {
            waits.push(ms);
            scheduled.resolve(ms);
          }
          return clock.after(ms, fn);
        },
      },
    });
    await connected(first.me);
    await tellsOfChanges(work);
    await first.server.close();
    await scheduled.promise;
    for (let changes = 1; changes <= 4; changes += 1) {
      const before = dials;
      scheduled = Promise.withResolvers<number>();
      // The system is waited for once. The others are what its notice calls.
      if (changes === 1) writeFileSync(join(work, "note.txt"), "");
      else running.refresh();
      await scheduled.promise;
      expect(dials).toBeGreaterThan(before);
    }
    expect(waits.length).toBeGreaterThanOrEqual(5);
    expect(new Set(waits)).toEqual(new Set([RECONNECT_FIRST_MS]));
    scheduled = Promise.withResolvers<number>();
    clock.advance(RECONNECT_FIRST_MS);
    expect(await scheduled.promise).toBe(2 * RECONNECT_FIRST_MS);
    scheduled = Promise.withResolvers<number>();
    running.refresh();
    expect(await scheduled.promise).toBe(2 * RECONNECT_FIRST_MS);
  }, 60_000);
});

describe("what the machine keeps for itself", () => {
  const botId = "pip";
  const asked = { botId, agent: "codex", instructions: "Helps." };

  it("#8679: the app cannot list or leave a join made outside it", async () => {
    const at = await home();
    const work = await joined(at);
    const current = readWork(work);
    expect(desktopHome(current.home)).toBeNull();
    const expected = desktopHome({ ...current.home!, desktop: true })!;
    expect(() => markLeaving(work, expected)).toThrow();
    expect(readWork(work)).toEqual(current);
  });

  it("#8679: Stop closes an active session and removes this Mac from the other computer", async () => {
    const at = await home();
    const work = join(tempDir("engine-work-"), "work");
    await joinHome(
      work,
      homeAt(at),
      await codeOf(at.me, "machine.code.create"),
      NAME,
      undefined,
      true,
    );
    const agent = new ScriptedAgent({ turns: [] });
    const running = working(work, { agents: new Map([["codex", agent]]) });
    await connected(at.me);
    const { session } = await running.open(asked);
    const closed = closing(session);
    const current = desktopHome(readWork(work).home)!;
    markLeaving(work, current);
    running.refresh();
    await closed;
    await running.done;
    expect(readWork(work)).toEqual({ on: false, limit: null });
    expect(await machines(at.me)).toEqual([]);
    await expect(running.open(asked)).rejects.toThrow(NOT_JOINED);
  });

  it("F-710 a session opens only once the machine has joined with its switch on, in its own bot folder with its own environment, and the switch ends it at once", async () => {
    const agent = new ScriptedAgent({ turns: [] });
    const agents = new Map([["codex", agent]]);
    const work = join(tempDir("engine-work-"), "work");
    setWork(work, { on: true });
    await expect(working(work, { agents }).open(asked)).rejects.toThrow(NOT_JOINED);

    const at = await home();
    await joined(at, work);
    const running = working(work, { agents });
    await connected(at.me);
    const { session } = await running.open(asked);
    // Under the home's own id: a bot of another home with the same id has a folder of its own.
    const cwd = join(work, "bots", readWork(work).home!.engineId, botId);
    expect(agent.opened).toEqual([
      {
        cwd,
        instructions: "Helps.",
        env: { PATH: "/usr/bin", HOME: "/machine/own" },
        beforeActing: expect.any(Function),
        workSettings: expect.objectContaining({ folder: cwd }),
      },
    ]);
    expect(agent.opened[0]!.workSettings!.path(join(work, "work.json"))).toBe(true);
    expect(statSync(cwd).isDirectory()).toBe(true);
    for (const other of ["../pip", "pip/files", "", "Pip", "con"]) {
      await expect(running.open({ ...asked, botId: other })).rejects.toThrow(
        "That is not a bot's id.",
      );
    }

    // Off: the session ends and the link with it, and nothing more opens.
    const closed = closing(session);
    setWork(work, { on: false });
    running.refresh();
    await closed;
    await vi.waitFor(async () =>
      expect(await machines(at.me)).toMatchObject([{ connected: false }]),
    );
    await expect(running.open(asked)).rejects.toThrow(SWITCH_OFF);
    expect(agent.opened).toHaveLength(1);
    // On again: the machine kept its session, and dials again by itself.
    setWork(work, { on: true });
    running.refresh();
    await connected(at.me);
  });

  it("#2531: holds a place for each session still opening, whichever link asked, and frees it when its open fails", async () => {
    const at = await home();
    const work = await joined(at);
    const program = new ScriptedAgent({ turns: [] });
    const waits: { reject(error: Error): void }[] = [];
    const agent: AgentAdapter = {
      kind: "scripted",
      capabilities: () => program.capabilities(),
      openSession: () => new Promise<AgentSession>((_, reject) => void waits.push({ reject })),
    };
    onTestFinished(() => {
      for (const wait of waits) wait.reject(new Error("Ended."));
    });
    const running = working(work, { agents: new Map([["codex", agent]]) });
    const opens = Array.from({ length: MAX_SESSIONS }, () => running.open(asked));
    for (const each of opens) void each.catch(() => {});
    await vi.waitFor(() => expect(waits).toHaveLength(MAX_SESSIONS));
    await expect(running.open(asked)).rejects.toThrow(TOO_MANY_SESSIONS);
    waits[0]!.reject(new Error("Couldn't start."));
    await expect(opens[0]).rejects.toThrow("Couldn't start.");
    void running.open(asked).catch(() => {});
    await vi.waitFor(() => expect(waits).toHaveLength(MAX_SESSIONS + 1));
  });

  it("#2531: the last session slot is taken before its program starts opening", async () => {
    const work = await joined(await home());
    const program = new ScriptedAgent({ turns: [] });
    const running = working(work, { agents: new Map([["codex", program]]) });
    for (let i = 1; i < MAX_SESSIONS; i++) await running.open(asked);
    const open = program.openSession.bind(program);
    vi.spyOn(program, "openSession").mockImplementationOnce(async (input) => {
      await expect(running.open(asked)).rejects.toThrow(TOO_MANY_SESSIONS);
      return open(input);
    });
    await running.open(asked);
    expect(program.opened).toHaveLength(MAX_SESSIONS);
  });

  it("#2531: a restart fails an unhanded steer in an archived machine task", () => {
    const path = recordPath();
    const record = testRecord(path);
    const taskId = taskIdOf(createTask(record));
    const db = new DatabaseSync(path);
    db.exec("UPDATE bots SET works_on = 'machine-1', subscription = 'codex' WHERE id = 'bot-1'");
    db.close();
    let n = 0;
    const commit = (kind: string, payload: Frame) =>
      record.commit({ id: `c-${++n}`, kind, payload, at: 1000 });
    const turnId = commit("message.send", { taskId, text: "First" }).events[0]!.payload.startsTurn;
    commit("turn.begin", { turnId, canSteer: true, subscriptionId: "codex" });
    const [id] = commit("message.send", { taskId, text: "Steered" }).receipt.made;
    const message = () => record.view((state) => state.message(id!));
    expect(message()?.status).toBe("steered");
    commit("task.archive", { taskId, stop: true });
    commit("turns.recover", { remoteTurns: true });
    expect(message()?.text).toBe("Steered");
    expect(record.view((state) => state.turnOfMessage(id!))).toMatchObject({
      status: "failed",
      handed: false,
      failureMessage: ARCHIVED,
    });
  });

  it("a computer that doesn't allow full access starts no bot on an agent that can't ask there yet, and says so", async () => {
    const work = await joined(await home());
    const agent = new ScriptedAgent({
      turns: [],
      capabilities: { permissionModes: ["full-access"] },
    });
    const running = working(work, { agents: new Map([["opencode", agent]]) });
    const open = (permissionMode: PermissionMode) =>
      running.open({ ...asked, agent: "opencode", permissionMode });
    const cant = "Asking before changes doesn't work with OpenCode on Windows yet.";
    await expect(open("ask")).rejects.toThrow(
      `${cant} Choose another agent, or give this bot full access.`,
    );
    await (await open("full-access")).session.close();
    // Only full access would do there, whatever the bot is set to.
    for (const limit of ["ask", "auto-edit"] as const) {
      setWork(work, { limit });
      for (const mode of ["ask", "full-access"] as const)
        await expect(open(mode)).rejects.toThrow(
          `${cant} This computer doesn't allow full access, so choose another agent for this bot.`,
        );
    }
    expect(agent.opened).toHaveLength(1);
    setWork(work, { limit: "full-access" });
    await (await open("full-access")).session.close();
    await expect(open("ask")).rejects.toThrow(`${cant} Choose another agent, or give`);
    expect(agent.opened).toHaveLength(2);
  });

  /** A computer linked to its home, and each time it said there whether full access isn't allowed. */
  async function saysItsLimit() {
    const said: unknown[] = [];
    const at = await fakeHome((frame, socket) => {
      if (frame.t === "hello") return socket.send(welcomeAs(FAKE_ENGINE));
      const body = frame.body as Frame | undefined;
      if (body?.kind === "agents") said.push(body.fullNotAllowed);
    });
    const work = keptJoined(at);
    const { refresh } = working(work, {
      agents: new Map([["codex", new ScriptedAgent({ turns: [] })]]),
    });
    await vi.waitFor(() => expect(said).toContain(undefined));
    return { said, work, refresh };
  }

  it("a computer tells its home when its limit stops allowing full access, and when it allows it again", async () => {
    const { said, work, refresh } = await saysItsLimit();
    const limit = (to: PermissionMode) => {
      setWork(work, { limit: to });
      refresh();
    };
    limit("auto-edit");
    await vi.waitFor(() => expect(said.at(-1)).toBe(true), 5_000);
    const count = said.length;
    // Lower still says nothing new.
    limit("ask");
    limit("full-access");
    await vi.waitFor(() => expect(said.at(-1)).toBeUndefined(), 5_000);
    expect(said).toHaveLength(count + 1);
  });

  it("#9327: a computer notices by itself that its limit changed, and tells its home", async () => {
    const { said, work } = await saysItsLimit();
    // A Mac can miss a change made just as the watch begins, so it is saved again until it is noticed.
    const saved = () => {
      setWork(work, { limit: "auto-edit" });
      expect(said.at(-1)).toBe(true);
    };
    await vi.waitFor(saved, { timeout: 50_000, interval: 1_000 });
  }, 60_000);

  it("F-156 the most a bot may do here starts at no limit, and the stricter of it and the bot's own setting wins", async () => {
    const at = await home();
    const work = await joined(at);
    expect(readWork(work).limit).toBeNull();
    const modes: PermissionMode[] = ["read-only", "ask", "auto-edit", "full-access"];
    const agent = new ScriptedAgent({ turns: [], capabilities: { permissionModes: modes } });
    // As Codex offers them: no `auto-edit`. Each under an agent kind a build offers.
    const fewer = new ScriptedAgent({
      turns: [],
      capabilities: { permissionModes: ["read-only", "ask", "full-access"] },
    });
    const none = new ScriptedAgent({ turns: [] });
    const running = working(work, {
      agents: new Map([
        ["codex", agent],
        ["claude", fewer],
        ["opencode", none],
      ]),
    });
    const open = async (permissionMode?: PermissionMode, on = "codex") => {
      const opened = await running.open({
        ...asked,
        agent: on,
        ...(permissionMode && { permissionMode }),
      });
      await opened.session.close();
      return [opened.permissionMode, opened.limited];
    };
    expect(await open("full-access")).toEqual(["full-access", false]);
    expect(await open()).toEqual([undefined, false]);

    const { said, stdout } = lines();
    const run = (argv: string[]) =>
      runWorkCommand({
        argv: [...argv, "--home", work],
        personHome: tempDir("engine-person-"),
        agents: new Map(),
        env: {},
        stdin: Readable.from([]),
        stdout,
        signal: new AbortController().signal,
      });
    await run(["limit", "ask"]);
    expect(said.slice(-2)).toEqual([
      "The most a bot may do here: ask.",
      "A command you allow can still change anything on this computer.",
    ]);
    expect(await open("full-access")).toEqual(["ask", true]);
    expect(await open("auto-edit")).toEqual(["ask", true]);
    expect(await open("read-only")).toEqual(["read-only", false]);
    expect(await open()).toEqual(["ask", true]);
    expect(agent.opened.map((input) => input.permissionMode)).toEqual([
      "full-access",
      undefined,
      "ask",
      "ask",
      "read-only",
      "ask",
    ]);
    // An agent that doesn't offer the mode opens at the most it offers below it, or not at all.
    await run(["limit", "auto-edit"]);
    expect(said.at(-1)).toBe("A command you allow can still change anything on this computer.");
    expect(await open("full-access", "claude")).toEqual(["ask", true]);
    expect(await open(undefined, "claude")).toEqual(["ask", true]);
    expect(await open("read-only", "claude")).toEqual(["read-only", false]);
    expect(fewer.opened.map((input) => input.permissionMode)).toEqual(["ask", "ask", "read-only"]);
    await expect(open("ask", "opencode")).rejects.toThrow(
      `"opencode" on the machine this bot works on offers no mode within ask.`,
    );
    expect(none.opened).toEqual([]);
    await run(["limit", "ask"]);
    await expect(run(["limit", "everything"])).rejects.toThrow("Use: clawtrate-engine work");
    expect(readWork(work).limit).toBe("ask");
    await run(["limit", "none"]);
    expect(readWork(work).limit).toBeNull();
    expect(await open("full-access")).toEqual(["full-access", false]);

    for (const [i, asked] of modes.entries()) {
      for (const [j, limit] of modes.entries())
        expect(stricter(asked, limit)).toBe(modes[Math.min(i, j)]);
    }
  });
});

describe("after a machine is removed", () => {
  const newBot = async (me: Peer, name: string, agent = "codex") => {
    const made = await command(me, "bot.create", { name, job: "Helps.", agent });
    const botId = (made.made as string[])[0]!;
    await vi.waitFor(async () => {
      me.send({ t: "follow", stream: "shell" });
      const shell = await until(me, (frame) => frame.t === "shell");
      me.send({ t: "unfollow", stream: "shell" });
      expect(shell.bots).toContainEqual(expect.objectContaining({ id: botId, status: "ready" }));
    });
    const task = await command(me, "task.create", { botId, title: "Plan" });
    return { botId, taskId: (task.made as string[])[0]! };
  };

  it("#2531: serve takes no work link and explains why waiting and new turns cannot run on another computer", async () => {
    const personHome = tempDir("serve-", process.platform === "darwin" ? "/tmp" : undefined);
    const home = join(personHome, "home");
    const first = await engineAt(home);
    first.clock.jump(Date.now());
    const joined = await joinWith(
      first.running.port,
      await codeOf(first.me, "machine.code.create"),
    );
    const { id, token } = joined.frame.machine as { id: string; token: string };
    const { botId, taskId } = await newBot(first.me, "Pip");
    await first.running.close();
    const db = new DatabaseSync(join(home, "record.sqlite"));
    db.prepare("UPDATE bots SET works_on = ? WHERE id = ?").run(id, botId);
    db.close();
    const enabled = await engineAt(home);
    await command(enabled.me, "message.send", { taskId, text: "Before" });
    await enabled.running.close();

    const stop = new AbortController();
    const agent = new ScriptedAgent({ turns: [] });
    const serving = await runServe({
      argv: ["--home", home],
      personHome,
      platform: process.platform,
      agents: new Map([["codex", agent]]),
      env: {},
      setUp: {
        home: personHome,
        start: () => {
          throw new Error("No program here.");
        },
      },
      stdout: lines().stdout,
      stop: stop.signal,
      makeSecret: () => SECRET,
    });
    onTestFinished(async () => {
      stop.abort();
      await serving.closed;
    });
    const { port } = serving.engine;
    const { peer, frame } = await hello(port, { credential: token });
    expect(frame).toMatchObject({ t: "welcome", scopes: ["work"] });
    peer.send({ t: "work", body: { kind: "agents", agents: { codex: agent.capabilities() } } });
    // A work link would answer an unknown session's tool call with a 401 before the pong.
    peer.send({ t: "work", body: { kind: "tool", id: "probe" } });
    peer.send({ t: "ping" });
    expect(await peer.next()).toEqual({ t: "pong" });

    const me = await owner(port);
    await command(me, "message.send", { taskId, text: "After" });
    const failed = {
      worksOn: id,
      status: "failed",
      failureMessage: "Running a bot on another computer isn't turned on yet.",
    };
    await vi.waitFor(async () => {
      me.send({ t: "follow", stream: "task", taskId });
      const shown = await until(me, (frame) => frame.t === "task.snapshot");
      me.send({ t: "unfollow", stream: "task", taskId });
      expect(shown.turns).toMatchObject([failed, failed]);
    });
  });

  it("#3610: skills show only the assigned worker to a manager and never admit a work session", async () => {
    const engineHome = join(tempDir("engine-home-"), "home");
    const { me, running } = await engineAt(engineHome);
    const { peer, frame } = await joinWith(running.port, await codeOf(me, "machine.code.create"));
    const { id: machineId, token } = frame.machine as { id: string; token: string };
    expect(frame.skillInventory).toBeUndefined();
    expect(await ask(peer, "read", "skills.inventory")).toEqual({ refused: "not allowed" });
    const { botId } = await newBot(me, "Leaf");
    const read = async (from: Peer) => (await ask(from, "read", "skills.inventory")).value as Frame;
    expect(await read(me)).toMatchObject({ bots: [{ botId, machine: { kind: "home" } }] });
    const phone = await pair(running.port, await codeOf(me, "device.code.create"));
    const device = phone.frame.device as { id: string; token: string };
    await running.close();
    const db = new DatabaseSync(join(engineHome, "record.sqlite"));
    try {
      db.prepare("UPDATE bots SET works_on = ? WHERE id = ?").run(machineId, botId);
      db.prepare("UPDATE devices SET scopes_json = ? WHERE id = ?").run(
        JSON.stringify(["read"]),
        device.id,
      );
    } finally {
      db.close();
    }
    const again = await engineAt(engineHome);
    const port = again.running.port;
    const reader = await hello(port, { credential: device.token });
    expect(reader.frame).toMatchObject({ skillInventory: true, scopes: ["read"] });
    const hidden = await read(reader.peer);
    expect(hidden.bots).toMatchObject([{ machine: { kind: "hidden" } }]);
    expect(JSON.stringify(hidden)).not.toContain(machineId);
    expect(JSON.stringify(hidden)).not.toContain(NAME);
    expect(await read(again.me)).toMatchObject({
      bots: [{ machine: { kind: "worker", id: machineId, connected: false } }],
    });
    await hello(port, { credential: token });
    const page = await read(again.me);
    expect(page.bots).toMatchObject([
      { machine: { kind: "worker", id: machineId, connected: true } },
    ]);
    expect(JSON.stringify(page)).not.toContain(NAME);
    expect((await read(reader.peer)).revision).toBe(hidden.revision);
  });

  it("F-710 this engine's agent never names a task from what was sent for another machine", async () => {
    const engineHome = join(tempDir("engine-home-"), "home");
    const named: string[] = [];
    const first = await engineAt(engineHome, [], named);
    const { frame } = await joinWith(
      first.running.port,
      await codeOf(first.me, "machine.code.create"),
    );
    const machineId = (frame as { machine: { id: string } }).machine.id;
    const pip = await newBot(first.me, "Pip");
    const otto = await newBot(first.me, "Otto");
    await first.running.close();
    const db = new DatabaseSync(join(engineHome, "record.sqlite"));
    db.prepare("UPDATE bots SET works_on = ? WHERE id = ?").run(machineId, pip.botId);
    db.close();

    const { me } = await engineAt(engineHome, [], named);
    const again = (taskId: string) => ask(me, "call", "task.name.again", { taskId });
    await command(me, "message.send", { taskId: pip.taskId, text: "Plan the launch." });
    expect(await again(pip.taskId)).toEqual({ value: { status: "failed", reason: "noModel" } });
    // At home, the same asks this engine's agent.
    await command(me, "message.send", { taskId: otto.taskId, text: "Plan the party." });
    expect(await again(otto.taskId)).toEqual({ value: { status: "renamed", name: "Named" } });
    expect(named).toEqual([expect.stringContaining("Plan the party.")]);
  });

  it("F-710 a machine whose end the engine didn't keep is ended at its next start", async () => {
    const engineHome = join(tempDir("engine-home-"), "home");
    const first = await engineAt(engineHome);
    const { frame } = await joinWith(
      first.running.port,
      await codeOf(first.me, "machine.code.create"),
    );
    const machineId = (frame as { machine: { id: string } }).machine.id;
    const { botId } = await newBot(first.me, "Pip");
    await first.running.close();
    // Pip worked there, and the engine stopped once the machine's session was gone, before it kept
    // the machine's end.
    const db = new DatabaseSync(join(engineHome, "record.sqlite"));
    db.prepare("UPDATE bots SET works_on = ? WHERE id = ?").run(machineId, botId);
    db.prepare("DELETE FROM devices WHERE id = ?").run(machineId);
    db.close();

    await (await engineAt(engineHome)).running.close();
    const after = new DatabaseSync(join(engineHome, "record.sqlite"), { readOnly: true });
    onTestFinished(() => after.close());
    expect(
      after.prepare("SELECT works_on, subscription_chosen FROM bots WHERE id = ?").get(botId),
    ).toEqual({ works_on: null, subscription_chosen: 0 });
    // Neither computer's name is known here.
    expect(after.prepare("SELECT text FROM messages").all()).toEqual([
      {
        text: "Pip is back on the computer your bots live on. Its instructions, memory and routines may have been changed on the other computer. Check them before you choose a subscription.",
      },
    ]);
  });

  it("#2531: what was allowed on a machine whose end the engine didn't keep leaves the list at its next start, also of a bot at home", async () => {
    const engineHome = join(tempDir("engine-home-"), "home");
    const first = await engineAt(engineHome);
    const { frame } = await joinWith(
      first.running.port,
      await codeOf(first.me, "machine.code.create"),
    );
    const machineId = (frame as { machine: { id: string } }).machine.id;
    const { botId } = await newBot(first.me, "Pip");
    await first.running.close();
    const action = { kind: "command", command: "git status" };
    const record = (change: (db: DatabaseSync) => void) => {
      const db = new DatabaseSync(join(engineHome, "record.sqlite"));
      change(db);
      db.close();
    };
    const allow = (db: DatabaseSync) =>
      void db
        .prepare("UPDATE bots SET allowed_json = ? WHERE id = ?")
        .run(JSON.stringify([action, { ...action, on: machineId }]), botId);
    const allowed = async () => {
      const at = await engineAt(engineHome);
      const bot = (await shellOf(at.me)).bots.find((each) => each.id === botId)!;
      await at.running.close();
      return { allowed: bot.allowed, allowedOn: bot.allowedOn };
    };
    record(allow);
    expect((await allowed()).allowedOn).toEqual([null, machineId]);
    record((db) => void db.prepare("DELETE FROM devices WHERE id = ?").run(machineId));
    expect(await allowed()).toEqual({ allowed: [action], allowedOn: undefined });
    // Kept once more after that, it goes again.
    record(allow);
    expect(await allowed()).toEqual({ allowed: [action], allowedOn: undefined });
  });

  it("F-710 #2531: a bot back from a machine starts nothing until a subscription is chosen here, one chosen before included, and its waiting message stays bound", async () => {
    const engineHome = join(tempDir("engine-home-"), "home");
    const agents: ScriptedAgent[] = [];
    const start = () => engineAt(engineHome, agents);
    const first = await start();
    const machine = (
      await joinWith(first.running.port, await codeOf(first.me, "machine.code.create"))
    ).frame as { machine: { id: string } };
    const machineId = machine.machine.id;
    const pip = await newBot(first.me, "Pip");
    const otto = await newBot(first.me, "Otto");
    const rue = await newBot(first.me, "Rue", "claude");
    const quince = await newBot(first.me, "Quince", "claude");
    await first.running.close();
    // All work on the machine; Otto, Rue and Quince had a subscription chosen here before they went
    // there.
    const db = new DatabaseSync(join(engineHome, "record.sqlite"));
    db.prepare("UPDATE bots SET works_on = ?, subscription_chosen = 0 WHERE id = ?").run(
      machineId,
      pip.botId,
    );
    for (const { botId } of [otto, rue, quince]) {
      db.prepare("UPDATE bots SET works_on = ? WHERE id = ?").run(machineId, botId);
    }
    db.close();

    const again = await start();
    const { me } = again;
    // This engine has looked at each subscription: Rue's is signed out now.
    await vi.waitFor(async () => {
      me.send({ t: "follow", stream: "shell" });
      const shell = await until(me, (frame) => frame.t === "shell");
      me.send({ t: "unfollow", stream: "shell" });
      expect(shell.subscriptions).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: "codex", state: "ready" }),
          expect.objectContaining({ id: "claude", state: "not-signed-in" }),
        ]),
      );
    });
    expect(await command(me, "message.send", { taskId: pip.taskId, text: "Before" })).toMatchObject(
      { ok: true },
    );
    const created = await command(me, "checkin.create", {
      botId: pip.botId,
      name: "Morning",
      text: "Plan the day.",
      schedule: { kind: "every", ms: 3_600_000, anchor: 0 },
    });
    const checkInId = (created.made as string[])[0]!;
    // Quince can't move to Codex, which is signed in here, but by a move: it stays on Claude Code.
    expect(await command(me, "bot.update", { botId: quince.botId, agent: "codex" })).toMatchObject({
      ok: false,
      reason: "Quince works on another machine. Only the person can change what it runs on there.",
    });

    expect(await ask(me, "call", "machine.remove", { machineId })).toEqual({ value: null });
    expect(await command(me, "message.send", { taskId: pip.taskId, text: "After" })).toMatchObject({
      ok: false,
      reason: "Pip needs a subscription chosen here before it can work.",
    });
    expect(await command(me, "checkin.run", { checkInId })).toMatchObject({
      ok: false,
      reason: "Pip needs a subscription chosen here before it can work.",
    });
    again.clock.advance(3_600_000);
    expect((await ask(me, "read", "checkin.runs", { checkInId })).value).toMatchObject({
      runs: [{ status: "skipped-no-subscription", turn: null }],
    });
    for (const [bot, name] of [
      [rue, "Rue"],
      [quince, "Quince"],
    ] as const) {
      expect(await command(me, "message.send", { taskId: bot.taskId, text: "Go" })).toMatchObject({
        ok: false,
        reason: `${name} needs a subscription chosen here before it can work.`,
      });
    }
    // A new agent's own subscription is none the person chose, and the message Pip was sent
    // before stays bound to the subscription it was sent for.
    const turns = async (peer: Peer, taskId: string) => {
      peer.send({ t: "follow", stream: "task", taskId });
      const shown = await until(
        peer,
        (frame) => frame.t === "task.snapshot" && frame.taskId === taskId,
      );
      peer.send({ t: "unfollow", stream: "task", taskId });
      return shown.turns as Frame[];
    };
    const waiting = async (peer: Peer) =>
      (await turns(peer, pip.taskId)).filter((turn) => turn.status === "queued");
    const update = (agent: string) => command(me, "bot.update", { botId: pip.botId, agent });
    expect(await update("claude")).toMatchObject({ ok: true });
    expect(await command(me, "message.send", { taskId: pip.taskId, text: "After" })).toMatchObject({
      ok: false,
      reason: "Pip needs a subscription chosen here before it can work.",
    });
    const [held] = await waiting(me);
    expect(held).toMatchObject({
      worksOn: machineId,
      subscriptionId: "codex",
      messageId: expect.any(String),
    });
    expect(await update("codex")).toMatchObject({ ok: true });

    // Otto works on this engine once its subscription, still signed in here, is chosen again.
    const chosen = { botId: otto.botId, subscription: "codex" };
    expect(await command(me, "message.send", { taskId: otto.taskId, text: "Go" })).toMatchObject({
      ok: false,
      reason: "Otto needs a subscription chosen here before it can work.",
    });
    expect(await command(me, "bot.update", chosen)).toMatchObject({ ok: true });
    await command(me, "message.send", { taskId: otto.taskId, text: "Go" });
    await vi.waitFor(async () =>
      expect(await turns(me, otto.taskId)).toMatchObject([{ status: "finished" }]),
    );
    expect(agents).toHaveLength(1);
    // Pip works here once a subscription is chosen for it.
    expect(
      await command(me, "bot.update", { botId: pip.botId, subscription: "codex" }),
    ).toMatchObject({ ok: true });
    await command(me, "message.send", { taskId: pip.taskId, text: "Again" });
    await vi.waitFor(() => expect(agents).toHaveLength(2));
    // The message it sent before still waits for the machine it was sent for, over a restart too,
    // and can be cancelled.
    expect(await waiting(me)).toEqual([held]);
    await again.running.close();
    const last = await start();
    expect(await waiting(last.me)).toEqual([held]);
    expect(await command(last.me, "queued.cancel", { messageId: held!.messageId })).toMatchObject({
      ok: true,
    });
    expect(await waiting(last.me)).toEqual([]);
    expect(agents).toHaveLength(2);
  });

  it("#2531: a bot back from a removed computer says so once in its chat, and its routines and its copy wait with it for a subscription", async () => {
    const engineHome = join(tempDir("engine-home-"), "home");
    const agents: ScriptedAgent[] = [];
    const computer = { host: "studio.local", os: "macOS", arch: "arm64" };
    const start = () => engineAt(engineHome, agents, [], true, computer);
    const first = await start();
    const joined = await joinWith(
      first.running.port,
      await codeOf(first.me, "machine.code.create"),
    );
    const machineId = (joined.frame as { machine: { id: string } }).machine.id;
    const { botId } = await newBot(first.me, "Otto");
    const { tasks } = await shellOf(first.me);
    const taskId = tasks.find((task) => task.isMain)!.id as string;
    const created = await command(first.me, "checkin.create", {
      botId,
      name: "Morning",
      text: "Plan the day.",
      schedule: { kind: "cron", expression: "0 * * * *", timeZone: "UTC" },
    });
    const checkInId = (created.made as string[])[0]!;
    await first.running.close();
    const db = new DatabaseSync(join(engineHome, "record.sqlite"));
    db.prepare("UPDATE bots SET works_on = ? WHERE id = ?").run(machineId, botId);
    db.close();

    let at = await start();
    const shown = async () => {
      at.me.send({ t: "follow", stream: "task", taskId });
      const task = await until(
        at.me,
        (frame) => frame.t === "task.snapshot" && frame.taskId === taskId,
      );
      at.me.send({ t: "unfollow", stream: "task", taskId });
      return (task.messages as Frame[]).map(({ role, text }) => [role, text]);
    };
    const bots = async () => (await shellOf(at.me)).bots;
    expect(await shown()).toEqual([]);
    expect(await ask(at.me, "call", "machine.remove", { machineId })).toEqual({ value: null });
    const back = [
      "system",
      `Otto is back on studio. Its instructions, memory and routines may have been changed on ${NAME}. Check them before you choose a subscription.`,
    ];
    expect(await shown()).toEqual([back]);
    expect(await bots()).toMatchObject([{ id: botId, needsSubscription: true }]);

    // One due, then one missed by hours: both wait for the subscription, and neither is a miss.
    at.clock.advance(3_600_000);
    at.clock.advance(5 * 3_600_000 + 30 * 60_000);
    const { value } = await ask(at.me, "read", "checkin.runs", { checkInId });
    const statuses = (value as { runs: Frame[] }).runs.map((run) => run.status);
    expect(statuses.length).toBeGreaterThan(1);
    expect(new Set(statuses)).toEqual(new Set(["skipped-no-subscription"]));

    expect(await command(at.me, "bot.duplicate", { botId, name: "Rue" })).toMatchObject({
      ok: true,
    });
    await vi.waitFor(async () =>
      expect(await bots()).toContainEqual(
        expect.objectContaining({ name: "Rue", status: "ready", needsSubscription: true }),
      ),
    );

    // Said once, over a restart too, and nothing ran.
    await at.running.close();
    at = await start();
    expect(await shown()).toEqual([back]);
    expect(agents).toEqual([]);
    expect(await command(at.me, "bot.update", { botId, subscription: "codex" })).toMatchObject({
      ok: true,
    });
    expect(await command(at.me, "message.send", { taskId, text: "Go" })).toMatchObject({
      ok: true,
    });
    await vi.waitFor(() => expect(agents).toHaveLength(1));
  });

  const shellOf = async (me: Peer) => {
    me.send({ t: "follow", stream: "shell" });
    const shell = await until(me, (frame) => frame.t === "shell");
    me.send({ t: "unfollow", stream: "shell" });
    return shell as Frame &
      Record<"bots" | "tasks" | "subscriptions", Frame[]> & { machines?: Frame[] };
  };

  /**
   * Pip at home on Codex, and a machine joined and linked: there Claude Code is signed in and Codex
   * isn't (`codexThere`: is too), and at home Codex is and Claude Code isn't. `signedIn` is what a
   * look finds there from then on; with `looks` false the machine never looks, as an older build.
   * `opened` names each agent a session opened on there.
   */
  async function movable(options: { codexThere?: boolean; looks?: boolean } = {}) {
    const engineHome = join(tempDir("engine-home-"), "home");
    const at = await engineAt(engineHome);
    const work = join(tempDir("engine-work-"), "work");
    setWork(work, { on: true });
    const address = `ws://127.0.0.1:${at.running.port}`;
    const code = await codeOf(at.me, "machine.code.create");
    await joinHome(work, { address, engineId: at.running.engineId }, code, NAME);
    const machineId = readWork(work).home!.id;
    const opened: string[] = [];
    const permissionModes: PermissionMode[] = ["read-only", "ask", "auto-edit", "full-access"];
    const signedIn: Record<string, boolean> = { claude: true, codex: options.codexThere === true };
    const capabilities = { permissionModes, askFirst: true, asksShellAndWeb: true } as const;
    const there = (agent: string): AgentAdapter => ({
      kind: agent,
      capabilities: () => new ScriptedAgent({ turns: [], capabilities }).capabilities(),
      ...(options.looks !== false && {
        look: async () => ({ found: true, signedIn: signedIn[agent] === true }),
      }),
      openSession: (input) => {
        opened.push(agent);
        const turns = [[{ type: "say" as const, pieces: ["There"] }]];
        return new ScriptedAgent({ turns }).openSession(input);
      },
    });
    const agents = new Map([
      ["claude", there("claude")],
      ["codex", there("codex")],
    ]);
    const run = working(work, { agents });
    const pip = await newBot(at.me, "Pip");
    const move = (subscription: string, worksOn: string | null = machineId) =>
      command(at.me, "bot.relocate", { botId: pip.botId, worksOn, subscription });
    const bot = async () => (await shellOf(at.me)).bots.find((each) => each.id === pip.botId)!;
    // Linked, with each of its agents' own sign-ins said.
    const codex = options.codexThere === true ? "ready" : "not-signed-in";
    await vi.waitFor(async () =>
      expect((await shellOf(at.me)).machines).toEqual([
        {
          id: machineId,
          name: NAME,
          createdAt: expect.any(Number),
          lastSeenAt: expect.any(Number),
          sendsFiles: true,
          canDuplicate: true,
          connected: true,
          moveLink: { id: expect.any(String) },
          ...(options.looks !== false && {
            agents: [
              { agent: "claude", state: "ready" },
              { agent: "codex", state: codex },
            ],
          }),
        },
      ]),
    );
    // This engine has looked at its own.
    await vi.waitFor(async () =>
      expect((await shellOf(at.me)).subscriptions).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: "codex", state: "ready" }),
          expect.objectContaining({ id: "claude", state: "not-signed-in" }),
        ]),
      ),
    );
    return { ...at, ...pip, engineHome, work, run, machineId, opened, signedIn, move, bot };
  }

  it("F-046: a bot moves onto a sign-in on the machine itself, never one that only shares its name, from its next task", async () => {
    const at = await movable();
    expect(await at.move("codex")).toMatchObject({
      ok: false,
      reason: "Codex isn't signed in on Spare laptop now, so Pip stayed where it was.",
    });
    expect(await at.bot()).not.toHaveProperty("worksOn");
    expect(await at.move("claude")).toMatchObject({ ok: true });
    const moved = await at.bot();
    expect(moved).toMatchObject({ worksOn: at.machineId, agent: "claude", subscription: "claude" });
    expect(moved).not.toHaveProperty("needsSubscription");
    expect(await at.move("claude")).toMatchObject({ ok: false, reason: "Nothing to change." });
    // Its next task's turn runs there.
    await command(at.me, "message.send", { taskId: at.taskId, text: "Plan the launch." });
    await vi.waitFor(() => expect(at.opened).toEqual(["claude"]));
    // Home again only onto a subscription signed in here.
    expect(await at.move("claude", null)).toMatchObject({
      ok: false,
      reason: "Claude Code isn't signed in here now, so Pip stayed where it was.",
    });
    expect(await at.move("codex", null)).toMatchObject({ ok: true });
    expect(await at.bot()).toMatchObject({ agent: "codex", subscription: "codex" });
    expect(await at.bot()).not.toHaveProperty("worksOn");
  });

  it("F-046: a move to a machine that stopped being connected, or was removed, changes nothing and says why", async () => {
    const at = await movable();
    at.run.stop();
    await at.run.done;
    await vi.waitFor(async () =>
      expect((await shellOf(at.me)).machines).toEqual([
        expect.objectContaining({ connected: false, lastSeenAt: expect.any(Number) }),
      ]),
    );
    expect((await shellOf(at.me)).machines![0]).not.toHaveProperty("agents");
    expect(await at.move("claude")).toMatchObject({
      ok: false,
      reason: "Spare laptop isn't connected, so Pip stayed where it was.",
    });
    expect(await ask(at.me, "call", "machine.remove", { machineId: at.machineId })).toEqual({
      value: null,
    });
    expect(await at.move("claude")).toMatchObject({
      ok: false,
      reason: "That machine no longer works for this engine.",
    });
    expect(await at.bot()).not.toHaveProperty("worksOn");
    expect((await shellOf(at.me)).machines).toEqual([]);
  });

  it("F-046: a bot back from a removed machine with nothing signed in here for it needs a subscription chosen, and one chosen lets it work", async () => {
    const at = await movable();
    expect(await at.move("claude")).toMatchObject({ ok: true });
    expect(await ask(at.me, "call", "machine.remove", { machineId: at.machineId })).toEqual({
      value: null,
    });
    const returned = await at.bot();
    expect(returned).toMatchObject({ needsSubscription: true });
    expect(returned).not.toHaveProperty("worksOn");
    expect(await command(at.me, "message.send", { taskId: at.taskId, text: "Go" })).toMatchObject({
      ok: false,
      reason: "Pip needs a subscription chosen here before it can work.",
    });
    expect(
      await command(at.me, "bot.update", {
        botId: at.botId,
        agent: "codex",
        subscription: "codex",
      }),
    ).toMatchObject({ ok: true });
    expect(await at.bot()).not.toHaveProperty("needsSubscription");
  });

  it("F-046: a bot back from a machine needs a subscription chosen here, though one here has the name of the one it ran on there, and naming that one chooses it", async () => {
    const at = await movable({ codexThere: true });
    expect(await at.move("codex")).toMatchObject({ ok: true });
    expect(await at.bot()).toMatchObject({ worksOn: at.machineId, subscription: "codex" });
    expect(await ask(at.me, "call", "machine.remove", { machineId: at.machineId })).toEqual({
      value: null,
    });
    expect(await at.bot()).toMatchObject({ needsSubscription: true });
    expect(await command(at.me, "message.send", { taskId: at.taskId, text: "Go" })).toMatchObject({
      ok: false,
      reason: "Pip needs a subscription chosen here before it can work.",
    });
    expect(await at.move("codex", null)).toMatchObject({ ok: true });
    expect(await at.bot()).not.toHaveProperty("needsSubscription");
    expect(await at.move("codex", null)).toMatchObject({ ok: false, reason: "Nothing to change." });
  });

  it("F-046: what a bot on a machine runs on changes only by a move, which checks the sign-in there", async () => {
    const at = await movable();
    expect(await at.move("claude")).toMatchObject({ ok: true });
    const update = (payload: Frame) =>
      command(at.me, "bot.update", { botId: at.botId, ...payload });
    const refused = {
      ok: false,
      reason: "Pip works on another machine. Only the person can change what it runs on there.",
    };
    expect(await update({ agent: "codex", subscription: "codex" })).toMatchObject(refused);
    expect(await update({ agent: "codex" })).toMatchObject(refused);
    // The one it runs on, named again, changes nothing.
    expect(await update({ subscription: "claude" })).toMatchObject({
      ok: false,
      reason: "Nothing to change.",
    });
    expect(await at.bot()).toMatchObject({
      worksOn: at.machineId,
      agent: "claude",
      subscription: "claude",
    });
  });

  it("F-046: a machine that hasn't said what is signed in there, as one on an older build, takes no move, and isn't shown with nothing signed in", async () => {
    const at = await movable({ looks: false });
    await vi.waitFor(async () =>
      expect(await at.move("claude")).toMatchObject({
        ok: false,
        reason: "Spare laptop hasn't said what is signed in there, so Pip stayed where it was.",
      }),
    );
    expect((await shellOf(at.me)).machines![0]).not.toHaveProperty("agents");
    expect(await at.bot()).not.toHaveProperty("worksOn");
  });

  it("F-046: a move asks the machine to look at its sign-ins again first, so one signed out there since is seen", async () => {
    const at = await movable();
    at.signedIn.claude = false;
    expect(await at.move("claude")).toMatchObject({
      ok: false,
      reason: "Claude Code isn't signed in on Spare laptop now, so Pip stayed where it was.",
    });
    expect((await shellOf(at.me)).machines![0]!.agents).toEqual([
      { agent: "claude", state: "not-signed-in" },
      { agent: "codex", state: "not-signed-in" },
    ]);
    at.signedIn.claude = true;
    expect(await at.move("claude")).toMatchObject({ ok: true });
  });

  it("#1649: Get help on a bot on a machine says its program's sign-in there, and Check again has the machine look again", async () => {
    const at = await movable();
    expect(await at.move("claude")).toMatchObject({ ok: true });
    const computer = async (payload: Frame = {}) => {
      const { value } = await ask(at.me, "read", "help.check", { botId: at.botId, ...payload });
      return (value as { bot: Frame }).bot.computer;
    };
    expect(await computer()).toEqual({ name: NAME, connected: true, program: "ready" });
    // Signed out there since: opening says what the machine last said, Check again what it finds.
    at.signedIn.claude = false;
    expect(await computer()).toEqual({ name: NAME, connected: true, program: "ready" });
    expect(await computer({ fresh: true })).toEqual({
      name: NAME,
      connected: true,
      program: "not-signed-in",
    });
  });

  it("F-046: a message sent to a bot on a machine names the machine its turn is bound to", async () => {
    const at = await movable();
    expect(await at.move("claude")).toMatchObject({ ok: true });
    at.me.send({ t: "follow", stream: "task", taskId: at.taskId });
    await until(at.me, (frame) => frame.t === "task.snapshot" && frame.taskId === at.taskId);
    at.me.send({
      t: "command",
      id: "c-bound",
      kind: "message.send",
      payload: { taskId: at.taskId, text: "Plan the launch." },
    });
    const events = await until(
      at.me,
      (frame) =>
        frame.t === "task.events" &&
        (frame.events as Frame[]).some((event) => event.kind === "message.sent"),
    );
    const sent = (events.events as Frame[]).find((event) => event.kind === "message.sent")!;
    expect(sent.payload).toMatchObject({ startsTurn: expect.any(String), worksOn: at.machineId });
  });

  /** The shells `peer` is sent until a ping of its own is answered, once `machine`'s one is. */
  const shellsAfter = async (machine: Peer, peer: Peer) => {
    machine.send({ t: "ping" });
    await until(machine, (frame) => frame.t === "pong");
    peer.send({ t: "ping" });
    const shells: Frame[] = [];
    for (let frame = await peer.next(); frame.t !== "pong"; frame = await peer.next())
      if (frame.t === "shell") shells.push(frame);
    return shells;
  };
  /** A machine's own word on its agents: Claude Code, signed in there as `claude` says. */
  const agentsSaid = (machine: Peer, claude: string) => {
    const capabilities = { askFirst: true, asksShellAndWeb: true } as const;
    const agents = { claude: new ScriptedAgent({ turns: [], capabilities }).capabilities() };
    machine.send({ t: "work", body: { kind: "agents", agents, signIns: { claude } } });
  };

  it("F-046: what a machine says of its agents sends the shell again only when its sign-ins change, and only so often", async () => {
    const at = await movable();
    at.run.stop();
    await at.run.done;
    await vi.waitFor(async () =>
      expect((await shellOf(at.me)).machines).toMatchObject([{ connected: false }]),
    );
    at.me.send({ t: "follow", stream: "shell" });
    const { peer: machine } = await hello(at.running.port, {
      credential: readWork(at.work).home!.token,
    });
    await shellsAfter(machine, at.me);
    const claudeIs = (state: string) => [
      expect.objectContaining({
        machines: [expect.objectContaining({ agents: [{ agent: "claude", state }] })],
      }),
    ];
    agentsSaid(machine, "ready");
    expect(await shellsAfter(machine, at.me)).toEqual(claudeIs("ready"));
    for (let i = 0; i < 5; i++) agentsSaid(machine, "ready");
    expect(await shellsAfter(machine, at.me)).toEqual([]);
    agentsSaid(machine, "not-signed-in");
    expect(await shellsAfter(machine, at.me)).toEqual(claudeIs("not-signed-in"));
    // Every list changes it now: only so many a minute are taken.
    for (let i = 0; i < 60; i++) agentsSaid(machine, i % 2 === 0 ? "ready" : "not-signed-in");
    const shells = await shellsAfter(machine, at.me);
    expect(shells.length).toBeGreaterThan(0);
    expect(shells.length).toBeLessThan(30);
  });

  it("F-046: with remote turns off, a bot on a machine still has its machine listed and can be brought back here, and nothing the machine says sends the shell", async () => {
    const at = await movable();
    expect(await at.move("claude")).toMatchObject({ ok: true });
    at.run.stop();
    await at.run.done;
    await at.running.close();
    const off = await engineAt(at.engineHome, [], [], false);
    const shell = await shellOf(off.me);
    expect(shell.machines).toEqual([expect.objectContaining({ id: at.machineId, name: NAME })]);
    expect(shell.bots.find((bot) => bot.id === at.botId)).toMatchObject({
      worksOn: at.machineId,
    });
    off.me.send({ t: "follow", stream: "shell" });
    const { peer: machine } = await hello(off.running.port, {
      credential: readWork(at.work).home!.token,
    });
    expect((await shellsAfter(machine, off.me)).at(-1)).toMatchObject({
      machines: [{ id: at.machineId, connected: true }],
    });
    for (const claude of ["ready", "not-signed-in", "ready"]) agentsSaid(machine, claude);
    expect(await shellsAfter(machine, off.me)).toEqual([]);
    off.me.send({ t: "unfollow", stream: "shell" });
    expect(
      await command(off.me, "bot.relocate", {
        botId: at.botId,
        worksOn: null,
        subscription: "codex",
      }),
    ).toMatchObject({ ok: true });
    expect((await shellOf(off.me)).bots.find((bot) => bot.id === at.botId)).not.toHaveProperty(
      "worksOn",
    );
  });

  it("F-046 #2531: which machine a bot works on, was allowed something on, or a run waits for, goes only to a connection that manages", async () => {
    const path = recordPath();
    const record = testRecord(path);
    const token = randomBytes(32).toString("base64url");
    record.deviceRows().setSharing(true);
    record.deviceRows().insert({
      id: randomUUID(),
      name: "Operator",
      scopes: ["read", "operate"],
      tokenHash: createHash("sha256").update(token).digest("hex"),
      host: null,
      createdAt: 0,
      lastSeenAt: 0,
      claimed: true,
      pushAddress: null,
      pushChoices: null,
      pushKey: null,
    });
    // A machine that works for it, so the bot on it isn't taken back as from one gone.
    record.deviceRows().insert({
      id: SESSION.id,
      name: NAME,
      scopes: ["work"],
      tokenHash: createHash("sha256").update(SESSION.token).digest("hex"),
      host: null,
      createdAt: 0,
      lastSeenAt: 0,
      claimed: true,
      pushAddress: null,
      pushChoices: null,
      pushKey: null,
    });
    const db = new DatabaseSync(path);
    db.prepare("UPDATE bots SET works_on = ?, subscription_chosen = 1 WHERE id = 'bot-1'").run(
      SESSION.id,
    );
    const action = { kind: "command", command: "git status" };
    db.prepare("UPDATE bots SET allowed_json = ? WHERE id = 'bot-1'").run(
      JSON.stringify([{ ...action, on: SESSION.id }]),
    );
    db.close();
    const taskId = taskIdOf(createTask(record));
    expect(sendMessage(record, taskId, "send-1").receipt.status).toBe("accepted");
    const server = await serve(record, { clock: manualClock() });
    const me = await owner(server.port);
    const { peer: operator } = await hello(server.port, { credential: token });
    const shellTo = async (peer: Peer) => {
      peer.send({ t: "follow", stream: "shell" });
      return (await until(peer, (frame) => frame.t === "shell")) as Frame & {
        bots: Frame[];
        tasks: Frame[];
      };
    };
    const managed = await shellTo(me);
    expect(managed.bots).toContainEqual(
      expect.objectContaining({
        ...{ id: "bot-1", worksOn: SESSION.id },
        ...{ allowed: [action], allowedOn: [SESSION.id] },
      }),
    );
    expect(managed.tasks).toContainEqual(
      expect.objectContaining({ id: taskId, waitsFor: SESSION.id }),
    );
    const operated = await shellTo(operator);
    const shown = operated.bots.find((bot) => bot.id === "bot-1");
    expect(shown).not.toHaveProperty("worksOn");
    expect(shown).toMatchObject({ allowed: [action] });
    expect(shown).not.toHaveProperty("allowedOn");
    expect(operated.tasks.find((task) => task.id === taskId)).not.toHaveProperty("waitsFor");
    expect(operated).not.toHaveProperty("machines");
  });
});

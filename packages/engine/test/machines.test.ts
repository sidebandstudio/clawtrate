// A machine bots work on: it joins an engine, its home, with a work code and its own switch; either
// side ends it; and it keeps its own rules. Two engines on one computer, each in a home of its own.
import { statSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Readable, Writable } from "node:stream";
import { ScriptedAgent, type AgentAdapter, type PermissionMode } from "@clawtrate/agents";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { answerControl } from "../src/control.ts";
import {
  ENGINE_PROTOCOL,
  PAIR_CODE_TTL_MS,
  startEngine,
  UNCLAIMED_SESSION_MS,
} from "../src/index.ts";
import {
  joinHome,
  leaveHome,
  openWorkSession,
  readWork,
  RECONNECT_FIRST_MS,
  runWork,
  runWorkCommand,
  setWork,
  stricter,
  SWITCH_OFF,
  type WorkClock,
  type WorkMachine,
} from "../src/work.ts";
import { CALL_SCOPES, COMMAND_SCOPES, READ_SCOPES } from "../src/wire/scopes.ts";
import { testRecord } from "./helpers.ts";
import { connect, manualClock, owner, SECRET, serve, type Frame, type Peer } from "./socket.ts";

const NAME = "Spare laptop";
const DEVICE_SCOPES = ["read", "operate", "manage"];
const REFUSED = { t: "refused", reason: "credential" };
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
  const server = await serve(record, { clock, ...(port !== undefined && { port }) });
  const me = await owner(server.port);
  return { record, clock, server, me, port: server.port, address: `ws://127.0.0.1:${server.port}` };
}

type Home = Awaited<ReturnType<typeof home>>;

/** A whole engine in `engineHome`, whose scripted agents are kept in `agents`, and its owner. */
async function engineAt(engineHome: string, agents: ScriptedAgent[] = []) {
  const adapter: AgentAdapter = {
    kind: "scripted",
    capabilities: () => new ScriptedAgent({ turns: [] }).capabilities(),
    openSession: (input) => {
      const agent = new ScriptedAgent({ turns: [[{ type: "say", pieces: ["Done"] }]] });
      agents.push(agent);
      return agent.openSession(input);
    },
  };
  const clock = manualClock();
  const running = await startEngine({
    home: engineHome,
    ownerSecret: SECRET,
    agents: new Map([["codex", adapter]]),
    env: {},
    clock,
  });
  onTestFinished(() => running.close());
  return { running, clock, me: await owner(running.port) };
}

const machines = async (me: Peer) => (await ask(me, "read", "machines.list")).value as Frame[];

/** The joining computer's own home for this work, with its switch on, joined to `at`. */
async function joined(at: Home): Promise<string> {
  const work = join(tempDir("engine-work-"), "work");
  setWork(work, { on: true });
  await joinHome(work, at.address, await codeOf(at.me, "machine.code.create"), NAME);
  return work;
}

/** Keeps `work` linked to its home until the test ends; resolves when the link ends for good. */
function linked(work: string, clock?: WorkClock): Promise<void> {
  const stop = new AbortController();
  const running = runWork({ home: work, signal: stop.signal, ...(clock && { clock }) });
  onTestFinished(async () => {
    stop.abort();
    await running;
  });
  return running;
}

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
        stdin: Readable.from([stdin]),
        stdout,
        signal: stop.signal,
      });
    await run(["on"]);
    const code = await codeOf(at.me, "machine.code.create");
    await run(["join", "--address", at.address, "--name", NAME], `${code}\n`);
    expect(said.at(-1)).toBe(
      `This computer joined the engine at ${at.address}. Keep it connected with: clawtrate-engine work`,
    );
    const { home: place } = readWork(work);
    expect(place).toEqual({
      address: at.address,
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
    await expect(joinHome(work, at.address, code, NAME)).rejects.toThrow(SWITCH_OFF);
    expect(readWork(work)).toEqual({ on: false, limit: null });
    expect(await machines(at.me)).toEqual([]);

    setWork(work, { on: true });
    await joinHome(work, at.address, code, NAME);
    expect(await machines(at.me)).toMatchObject([{ name: NAME }]);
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
    const { token } = readWork(work).home!;
    const link = linked(work);
    await connected(at.me);
    expect(await leaveHome(work)).toBe(true);
    await link;
    expect(readWork(work)).toEqual({ on: true, limit: null });
    expect(await machines(at.me)).toEqual([]);
    expect((await hello(at.port, { credential: token })).frame).toEqual(REFUSED);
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
});

describe("what the machine keeps for itself", () => {
  const botId = "pip";
  const machineOf = (work: string) => {
    const agent = new ScriptedAgent({ turns: [] });
    const env = { PATH: "/usr/bin", HOME: "/machine/own" };
    const machine: WorkMachine = { home: work, agents: new Map([["codex", agent]]), env };
    return { agent, machine };
  };

  it("F-710 its switch is checked before every session, which opens in its own bot folder with its own environment", async () => {
    const work = join(tempDir("engine-work-"), "work");
    const { agent, machine } = machineOf(work);
    const asked = { botId, agent: "codex", instructions: "Helps." };
    await expect(openWorkSession(machine, asked)).rejects.toThrow(SWITCH_OFF);
    setWork(work, { on: true });
    const { session } = await openWorkSession(machine, asked);
    await session.close();
    const cwd = join(work, "bots", botId);
    expect(agent.opened).toEqual([{ cwd, instructions: "Helps.", env: machine.env }]);
    expect(statSync(cwd).isDirectory()).toBe(true);

    setWork(work, { on: false });
    await expect(openWorkSession(machine, asked)).rejects.toThrow(SWITCH_OFF);
    setWork(work, { on: true });
    for (const other of ["../pip", "pip/files", "", "Pip", "con"]) {
      await expect(openWorkSession(machine, { ...asked, botId: other })).rejects.toThrow(
        "That is not a bot's id.",
      );
    }
    expect(agent.opened).toHaveLength(1);
  });

  it("F-156 the most a bot may do here starts at no limit, and the stricter of it and the bot's own setting wins", async () => {
    const work = join(tempDir("engine-work-"), "work");
    expect(readWork(work).limit).toBeNull();
    setWork(work, { on: true });
    const { agent, machine } = machineOf(work);
    const open = async (permissionMode?: PermissionMode) => {
      const asked = {
        botId,
        agent: "codex",
        instructions: "",
        ...(permissionMode && { permissionMode }),
      };
      const opened = await openWorkSession(machine, asked);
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
        stdin: Readable.from([]),
        stdout,
        signal: new AbortController().signal,
      });
    await run(["limit", "ask"]);
    expect(said.at(-1)).toBe("The most a bot may do here: ask.");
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
    await expect(run(["limit", "everything"])).rejects.toThrow("Use: clawtrate-engine work");
    expect(readWork(work).limit).toBe("ask");
    await run(["limit", "none"]);
    expect(readWork(work).limit).toBeNull();
    expect(await open("full-access")).toEqual(["full-access", false]);

    const modes: PermissionMode[] = ["read-only", "ask", "auto-edit", "full-access"];
    for (const [i, asked] of modes.entries()) {
      for (const [j, limit] of modes.entries())
        expect(stricter(asked, limit)).toBe(modes[Math.min(i, j)]);
    }
  });
});

describe("after a machine is removed", () => {
  it("F-710 a bot with no subscription chosen here starts nothing, and its waiting message stays bound", async () => {
    const engineHome = join(tempDir("engine-home-"), "home");
    const agents: ScriptedAgent[] = [];
    const start = () => engineAt(engineHome, agents);
    const newBot = async (me: Peer, name: string) => {
      const made = await command(me, "bot.create", { name, job: "Helps.", agent: "codex" });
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
    const turns = async (me: Peer, taskId: string) => {
      me.send({ t: "follow", stream: "task", taskId });
      const shown = await until(
        me,
        (frame) => frame.t === "task.snapshot" && frame.taskId === taskId,
      );
      me.send({ t: "unfollow", stream: "task", taskId });
      return shown.turns as Frame[];
    };

    const first = await start();
    const machine = (
      await joinWith(first.running.port, await codeOf(first.me, "machine.code.create"))
    ).frame as { machine: { id: string } };
    const machineId = machine.machine.id;
    const pip = await newBot(first.me, "Pip");
    const otto = await newBot(first.me, "Otto");
    await first.running.close();
    // Both work on the machine; Otto had a subscription chosen here before it went there.
    const db = new DatabaseSync(join(engineHome, "record.sqlite"));
    db.prepare("UPDATE bots SET works_on = ?, subscription_chosen = 0 WHERE id = ?").run(
      machineId,
      pip.botId,
    );
    db.prepare("UPDATE bots SET works_on = ? WHERE id = ?").run(machineId, otto.botId);
    db.close();

    const again = await start();
    const { me } = again;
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

    // Otto works on this engine from its next task.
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
    const waiting = async (peer: Peer) =>
      (await turns(peer, pip.taskId)).filter((turn) => turn.status === "queued");
    const [held] = await waiting(me);
    expect(held).toMatchObject({ worksOn: machineId, messageId: expect.any(String) });
    await again.running.close();
    const last = await start();
    expect(await waiting(last.me)).toEqual([held]);
    expect(await command(last.me, "queued.cancel", { messageId: held!.messageId })).toMatchObject({
      ok: true,
    });
    expect(await waiting(last.me)).toEqual([]);
    expect(agents).toHaveLength(2);
  });
});

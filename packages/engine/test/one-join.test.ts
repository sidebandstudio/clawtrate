// Each computer joins with a code of its own. A home engine and the `work` of the computers that
// joined it, each in a temporary home of its own on one computer, with the scripted agent.
import { spawn } from "node:child_process";
import { cpSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { connect as connectTcp, createServer, type AddressInfo, type Socket } from "node:net";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";
import { ScriptedAgent, type ScriptStep } from "@clawtrate/agents";
import { expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { ENGINE_PROTOCOL, startEngine } from "../src/index.ts";
import { copyRecord, restoreRecord } from "../src/record-copy.ts";
import { SCHEMA_VERSION } from "../src/schema.ts";
import {
  HOLDER_FILE,
  joinHome,
  LINK_QUIET_MS,
  readWork,
  RECONNECT_MAX_MS,
  setWork,
  startWork,
  WORK_HELD,
} from "../src/work.ts";
import { connect, manualClock, owner, SECRET, type Frame, type Peer } from "./socket.ts";

// Two engines and their links on one computer: more than `waitFor`'s second, on a busy one.
const settle = <T>(check: () => T) => vi.waitFor(check, { timeout: 10_000, interval: 10 });

const NAME = "Studio";
const HOUR = 3_600_000;
let ids = 0;

/** The scripted agent, signed in. */
const signedIn = (...turns: ScriptStep[][]) => {
  const agent = new ScriptedAgent({
    turns,
    capabilities: {
      canSteer: true,
      permissionModes: ["read-only", "ask", "auto-edit", "full-access"],
    },
  });
  const look = vi.fn(async () => ({ found: true, signedIn: true }) as const);
  return Object.assign(agent, { look });
};
const says = (text: string): ScriptStep[] => [{ type: "say", pieces: [text] }];

async function until(peer: Peer, match: (frame: Frame) => boolean): Promise<Frame> {
  for (;;) {
    const frame = await peer.next();
    if (match(frame)) return frame;
  }
}

async function command(me: Peer, kind: string, payload: Frame): Promise<Frame> {
  const id = `c-${++ids}`;
  me.send({ t: "command", id, kind, payload });
  return until(me, (frame) => frame.t === "result" && frame.id === id);
}

const read = async (me: Peer, kind: string, payload: Frame = {}) => {
  const id = `r-${++ids}`;
  me.send({ t: "read", id, kind, payload });
  return (await until(me, (frame) => frame.t === "answer" && frame.id === id)).value;
};

async function follow(me: Peer, stream: Frame, t: string): Promise<Frame> {
  me.send({ t: "follow", ...stream });
  const shown = await until(me, (frame) => frame.t === t);
  me.send({ t: "unfollow", ...stream });
  return shown;
}

const shellOf = (me: Peer) => follow(me, { stream: "shell" }, "shell");
const listOf = async (me: Peer) => (await read(me, "machines.list")) as Frame[];
const turnsOf = async (me: Peer, taskId: string) =>
  (await follow(me, { stream: "task", taskId }, "task.snapshot")).turns as Frame[];

/** A computer's work folder, joined to the engine at `port` with a code of its own. */
async function joinAs(me: Peer, port: number, engineId: string, work: string) {
  setWork(work, { on: true });
  const { code } = (await me.call("machine.code.create")).value as { code: string };
  await joinHome(work, { address: `ws://127.0.0.1:${port}`, engineId }, code, NAME);
  return readWork(work).home!;
}

/**
 * Starts `clawtrate-engine work` on the folder `work`, until `stop` or the test's end. `goes` is
 * told as it dials and hears from the home, and once it has closed.
 */
function program(work: string, agent: ScriptedAgent, goes = (_what: "on" | "closed") => {}) {
  const stop = new AbortController();
  const { done } = startWork({
    home: work,
    agents: new Map([["codex", agent]]),
    env: { PATH: "/usr/bin" },
    signal: stop.signal,
    // It dials again soon, and waits for all else as long as ever.
    clock: {
      after(ms, fn) {
        if (ms === LINK_QUIET_MS) goes("on");
        const timer = setTimeout(fn, ms <= RECONNECT_MAX_MS ? 5 : ms);
        return () => clearTimeout(timer);
      },
    },
  });
  void done.then(() => goes("closed"));
  onTestFinished(async () => {
    stop.abort();
    await done;
  });
  return {
    stop: () => stop.abort(),
    end: async () => {
      stop.abort();
      await done;
    },
  };
}

/** `clawtrate-engine work` in a process of its own, with no agents, once its link is up. */
async function programApart(work: string) {
  const source = [
    "const { runWorkCommand } = await import(process.env.CLAWTRATE_WORK_SOURCE);",
    "await runWorkCommand({",
    '  argv: ["--home", process.env.CLAWTRATE_WORK],',
    "  personHome: process.env.CLAWTRATE_WORK,",
    "  agents: new Map(),",
    "  env: {},",
    "  stdin: process.stdin,",
    "  stdout: process.stdout,",
    "  signal: new AbortController().signal,",
    "});",
  ].join("\n");
  const engineFolder = fileURLToPath(new URL("..", import.meta.url));
  const child = spawn(process.execPath, ["--input-type=module", "-e", source], {
    cwd: engineFolder,
    env: {
      ...process.env,
      CLAWTRATE_WORK_SOURCE: pathToFileURL(join(engineFolder, "src", "work.ts")).href,
      CLAWTRATE_WORK: work,
    },
    stdio: ["ignore", "pipe", "ignore"],
  });
  const ended = new Promise((resolve) => child.once("close", resolve));
  const kill = async () => {
    child.kill("SIGKILL");
    await ended;
  };
  onTestFinished(kill);
  let said = "";
  child.stdout.on("data", (data: Buffer) => (said += String(data)));
  await settle(() => expect(said).toContain("Connected"));
  return { pid: child.pid!, kill };
}

/** A home with the bot Otto, and a computer that joined it, not connected yet. */
async function homeAndComputer() {
  const engineHome = join(tempDir("engine-home-"), "home");
  const atHome = signedIn(says("At home."));
  const clock = manualClock();
  const start = async () => {
    const running = await startEngine({
      home: engineHome,
      remoteTurns: true,
      ownerSecret: SECRET,
      agents: new Map([["codex", atHome]]),
      env: {},
      clock,
    });
    onTestFinished(() => running.close());
    return { running, me: await owner(running.port) };
  };
  const { running, me } = await start();
  const work = join(tempDir("engine-work-"), "work");
  const { id: machineId, token } = await joinAs(me, running.port, running.engineId, work);
  const made = await command(me, "bot.create", { name: "Otto", job: "Helps.", agent: "codex" });
  const botId = (made.made as string[])[0]!;
  const task = await settle(async () => {
    const created = await command(me, "task.create", { botId, title: "Plan" });
    expect(created.ok).toBe(true);
    return created;
  });
  const taskId = (task.made as string[])[0]!;
  const sendThere = (to: Peer, worksOn: string | null) =>
    command(to, "bot.relocate", { botId, worksOn, subscription: "codex" });
  const sentThere = (to: Peer, worksOn: string) =>
    settle(async () => expect(await sendThere(to, worksOn)).toMatchObject({ ok: true }));
  const isListed = (to: Peer, is: Frame) =>
    settle(async () => expect(await listOf(to)).toMatchObject([is]));
  return {
    engineHome,
    atHome,
    clock,
    start,
    running,
    me,
    work,
    machineId,
    token,
    botId,
    taskId,
    sendThere,
    sentThere,
    isListed,
    say: (to: Peer, text: string) => command(to, "message.send", { taskId, text }),
  };
}

type Home = Awaited<ReturnType<typeof homeAndComputer>>;

/**
 * The home with a computer connected, and a second one on its join once told. Otto works there,
 * but with no `turns` stays at home.
 */
async function twoComputers(...turns: ScriptStep[][]) {
  const at = await homeAndComputer();
  const agents = [signedIn(...turns), signedIn(...turns)] as const;
  const first = program(at.work, agents[0]);
  await (turns.length === 0
    ? at.isListed(at.me, { connected: true })
    : at.sentThere(at.me, at.machineId));
  const other = join(tempDir("engine-work-"), "work");
  cpSync(at.work, other, { recursive: true });
  const joinSecond = async () => {
    const second = program(other, agents[1]);
    await at.isListed(at.me, { twoConnected: true });
    return second;
  };
  return { ...at, agents, first, other, joinSecond };
}

/** A connection of the test's own on the computer's join, that lists its agents when told to. */
async function rawLink(at: Home) {
  const peer = await connect(at.running.port);
  peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: at.token });
  expect(await peer.next()).toMatchObject({ t: "welcome" });
  const pinged: string[] = [];
  peer.socket.on("ping", (value) => pinged.push(String(value)));
  const lists = async (more: Frame) => {
    const agents = { codex: signedIn().capabilities() };
    peer.send({ t: "work", body: { kind: "agents", agents, ...more } });
    peer.send({ t: "ping" });
    await until(peer, (frame) => frame.t === "pong");
  };
  return { peer, pinged, lists };
}

/** Long enough for a ping of the home's to be answered on this computer. */
const answered = () => new Promise((resolve) => setTimeout(resolve, 300));

it("#2531: two computers on one join are noticed, listed so, and both stay connected", async () => {
  const at = await twoComputers();
  expect((await listOf(at.me))[0]).not.toHaveProperty("twoConnected");
  await at.joinSecond();
  const listed = { id: at.machineId, name: NAME, connected: true, twoConnected: true };
  expect(await listOf(at.me)).toMatchObject([listed]);
  expect((await shellOf(at.me)).machines).toMatchObject([listed]);
  // One of them goes: the other was left connected, and the list says what it said.
  await at.first.end();
  await answered();
  expect(await listOf(at.me)).toMatchObject([listed]);
});

it("#2531: once two computers are on one join nothing new starts there, also after the home starts again with one of them", async () => {
  const at = await twoComputers(says("Done."));
  await at.joinSecond();
  await at.say(at.me, "Plan the day.");
  await answered();
  const waits = [{ status: "queued", worksOn: at.machineId }];
  expect(await turnsOf(at.me, at.taskId)).toMatchObject(waits);

  await at.first.end();
  await at.running.close();
  const again = await at.start();
  const work = join(tempDir("engine-work-"), "work");
  cpSync(at.work, work, { recursive: true });
  const kept = JSON.parse(readFileSync(join(work, "joined.json"), "utf8")) as Frame;
  const address = `ws://127.0.0.1:${again.running.port}`;
  writeFileSync(join(work, "joined.json"), JSON.stringify({ ...kept, address }), { mode: 0o600 });
  program(work, at.agents[0]);
  await at.isListed(again.me, { connected: true, twoConnected: true });
  await answered();
  expect(await turnsOf(again.me, at.taskId)).toMatchObject(waits);
  expect([...at.agents[0].started, ...at.agents[1].started, ...at.atHome.started]).toEqual([]);
});

it("#2531: a run that is going when a second computer connects ends once, and the next one waits", async () => {
  const at = await twoComputers([
    { type: "say", pieces: ["Started."] },
    { type: "ask", id: "q1", kind: "question", prompt: "Which day?" },
    { type: "say", pieces: ["Planned."] },
  ]);
  await at.say(at.me, "Plan the day.");
  const open = async () =>
    (await follow(at.me, { stream: "task", taskId: at.taskId }, "task.snapshot"))
      .requests as Frame[];
  await settle(async () => expect(await open()).toMatchObject([{ status: "open" }]));
  await at.joinSecond();
  const [turn] = await turnsOf(at.me, at.taskId);
  expect(
    await command(at.me, "request.answer", {
      turnId: turn!.id,
      requestId: "q1",
      answer: { text: "Monday" },
    }),
  ).toMatchObject({ ok: true });
  await settle(async () =>
    expect(await turnsOf(at.me, at.taskId)).toMatchObject([{ status: "finished" }]),
  );
  await at.say(at.me, "And the week.");
  await answered();
  const shown = await follow(at.me, { stream: "task", taskId: at.taskId }, "task.snapshot");
  expect(shown.turns).toMatchObject([{ status: "finished" }, { status: "queued" }]);
  const replies = (shown.messages as Frame[]).filter((each) => each.text === "Planned.");
  expect(replies).toHaveLength(1);
  expect(at.agents[0].started).toHaveLength(1);
  expect(at.agents[1].started).toEqual([]);
});

it("#2531: a run whose session is still opening as a second computer connects waits", async () => {
  const at = await twoComputers(says("Done."));
  let open = (): void => {};
  const opens = new Promise<void>((resolve) => (open = resolve));
  const asked = at.agents.map((agent) => {
    const openSession = agent.openSession.bind(agent);
    return vi.spyOn(agent, "openSession").mockImplementation(async (input) => {
      await opens;
      return openSession(input);
    });
  });
  await at.say(at.me, "Plan the day.");
  await settle(() => expect(asked[0]).toHaveBeenCalled());
  await at.joinSecond();
  open();
  await answered();
  expect(await turnsOf(at.me, at.taskId)).toMatchObject([{ status: "queued" }]);
  expect([...at.agents[0].started, ...at.agents[1].started]).toEqual([]);
});

it("#2531: a routine due while two computers are on one join is skipped at once, and says so", async () => {
  const at = await twoComputers(says("Done."));
  const made = await command(at.me, "checkin.create", {
    botId: at.botId,
    name: "Morning",
    text: "Plan the day.",
    schedule: { kind: "every", ms: HOUR, anchor: 0 },
  });
  const checkInId = (made.made as string[])[0]!;
  await at.joinSecond();
  const skipped = {
    status: "skipped-away",
    reason: "Two computers had connected as Studio.",
    taskId: null,
    turn: null,
  };
  const runs = async () => ((await read(at.me, "checkin.runs", { checkInId })) as Frame).runs;
  at.clock.advance(HOUR);
  await settle(async () => expect(await runs()).toMatchObject([skipped]));

  // Nor does it wait for the computer to dial again once the home has started anew.
  await at.running.close();
  const again = await at.start();
  at.clock.advance(HOUR);
  await settle(async () =>
    expect(((await read(again.me, "checkin.runs", { checkInId })) as Frame).runs).toMatchObject([
      skipped,
      skipped,
    ]),
  );
});

it("#2531: no bot is sent to a join two computers are on, and none may be brought from it", async () => {
  const at = await twoComputers();
  await at.joinSecond();
  expect(await at.sendThere(at.me, at.machineId)).toMatchObject({
    ok: false,
    reason: "Two computers have connected as Studio, so Otto stayed where it was.",
  });
  const allow = { machineId: at.machineId, bots: 1 };
  expect(await at.me.call("machine.move.allow", allow)).toMatchObject({
    ok: false,
    reason:
      "Two computers have connected as Studio. Remove it here, then connect the one you want to keep.",
  });
});

it("#2531: a computer that loses its connection ten times in a minute is still one computer", async () => {
  const at = await homeAndComputer();
  // What the home still holds open of each connection the computer lost.
  const held: Socket[] = [];
  const near = new Set<Socket>();
  // Those the home pinged with a value of its own, as a newer one was ready.
  const pinged = new Set<Socket>();
  const relay = createServer((socket) => {
    const far = connectTcp(at.running.port, "127.0.0.1");
    held.push(far);
    near.add(socket);
    // The home takes a connection only by its own address.
    socket.once("data", (hello) => {
      const port = String((relay.address() as AddressInfo).port);
      far.write(String(hello).replace(`127.0.0.1:${port}`, `127.0.0.1:${at.running.port}`));
      socket.pipe(far, { end: false });
    });
    socket.on("error", () => {});
    far.on("error", () => {});
    // Read on once the computer's side is gone too, which a pipe wouldn't.
    far.on("data", (chunk: Buffer) => {
      if (!socket.destroyed) socket.write(chunk);
      if (chunk.includes(Buffer.from([0x89, 36]))) pinged.add(far);
    });
    socket.on("close", () => near.delete(socket));
  });
  await new Promise<void>((resolve) => relay.listen(0, "127.0.0.1", resolve));
  onTestFinished(() => {
    for (const socket of [...held, ...near]) socket.destroy();
    relay.close();
  });
  const kept = JSON.parse(readFileSync(join(at.work, "joined.json"), "utf8")) as Frame;
  const address = `ws://127.0.0.1:${(relay.address() as AddressInfo).port}`;
  writeFileSync(join(at.work, "joined.json"), JSON.stringify({ ...kept, address }), {
    mode: 0o600,
  });
  const agent = signedIn(says("Done."));
  program(at.work, agent);
  await at.sentThere(at.me, at.machineId);
  for (let lost = 1; lost <= 10; lost += 1) {
    for (const socket of near) socket.destroy();
    // Back, with its agents listed: a run there ends as ever.
    await settle(() => expect(pinged.has(held[lost - 1]!)).toBe(true));
    await at.say(at.me, `Again ${lost}.`);
    await settle(async () =>
      expect((await turnsOf(at.me, at.taskId)).map((turn) => turn.status)).toEqual(
        Array.from({ length: lost }, () => "finished"),
      ),
    );
  }
  expect(held).toHaveLength(11);
  expect(held.filter((socket) => socket.destroyed)).toEqual([]);
  await answered();
  expect((await listOf(at.me))[0]).not.toHaveProperty("twoConnected");
});

it("#2531: a program that takes over a computer's work from another there is still one computer", async () => {
  const at = await homeAndComputer();
  const agent = signedIn(says("Done."));
  const went = new Set<string>();
  const start = (nth: number) => program(at.work, agent, (what) => void went.add(`${nth} ${what}`));
  let running = start(0);
  await at.sentThere(at.me, at.machineId);
  for (let each = 1; each <= 3; each += 1) {
    // The next starts in the moment the one before is told to end, before it says it has.
    running.stop();
    const looks = agent.look.mock.calls.length;
    running = start(each);
    await settle(() => expect(agent.look.mock.calls.length).toBeGreaterThan(looks));
    await answered();
    await at.say(at.me, `Go ${each}.`);
    await settle(async () =>
      expect((await turnsOf(at.me, at.taskId)).map((turn) => turn.status)).toEqual(
        Array.from({ length: each }, () => "finished"),
      ),
    );
  }
  expect(existsSync(join(at.work, HOLDER_FILE))).toBe(true);
  const each = (nth: number) => [`${nth} on`, `${nth} closed`];
  expect([...went]).toEqual([...each(0), ...each(1), ...each(2), "3 on"]);
  await answered();
  expect((await listOf(at.me))[0]).not.toHaveProperty("twoConnected");
});

it("#2531: a computer's work is one program's at a time, whatever start its work.pid holds, and the next one's once that program was killed", async () => {
  const at = await homeAndComputer();
  const first = await programApart(at.work);
  const agent = signedIn(says("Done."));
  expect(() => program(at.work, agent)).toThrow(WORK_HELD);
  const { startedAt } = JSON.parse(readFileSync(join(at.work, HOLDER_FILE), "utf8")) as Frame;
  const holder = { pid: first.pid, startedAt: (startedAt as number) - HOUR };
  writeFileSync(join(at.work, HOLDER_FILE), JSON.stringify(holder));
  expect(() => program(at.work, agent)).toThrow(WORK_HELD);

  await first.kill();
  const next = program(at.work, agent);
  await at.sentThere(at.me, at.machineId);
  expect(() => program(at.work, agent)).toThrow(WORK_HELD);
  await next.end();
  expect(existsSync(join(at.work, HOLDER_FILE))).toBe(false);
  await programApart(at.work);
});

it("#2531: the connection a computer leaves on doesn't count, before or after its work connects", async () => {
  const at = await homeAndComputer();
  const before = await rawLink(at);
  const agent = signedIn(says("Done."));
  program(at.work, agent);
  await at.sentThere(at.me, at.machineId);
  const after = await rawLink(at);
  await answered();
  expect([before, after].map(({ peer }) => peer.socket.readyState)).toEqual([1, 1]);
  expect((await listOf(at.me))[0]).not.toHaveProperty("twoConnected");
});

it("#2531: only an answer to the home's own ping on the older of two links counts", async () => {
  const at = await homeAndComputer();
  const older = await rawLink(at);
  const newer = await rawLink(at);
  await newer.lists({ oneLink: true });
  expect(older.pinged).toEqual([]);
  older.peer.socket.pong("another value");
  older.peer.send({ t: "ping" });
  await until(older.peer, (frame) => frame.t === "pong");
  expect((await listOf(at.me))[0]).not.toHaveProperty("twoConnected");
  await older.lists({ oneLink: true });
  await at.isListed(at.me, { twoConnected: true });
  expect(older.pinged).toHaveLength(1);
  expect(newer.pinged).toEqual([]);
});

it("#2531: two links of a computer that doesn't say it keeps one at a time work as ever", async () => {
  const at = await homeAndComputer();
  const older = await rawLink(at);
  await older.lists({ takesFiles: true });
  const newer = await rawLink(at);
  await newer.lists({ takesFiles: true });
  await answered();
  expect([...older.pinged, ...newer.pinged]).toEqual([]);
  expect((await listOf(at.me))[0]).not.toHaveProperty("twoConnected");
});

it("#2531: a computer removed after two connected on its join works again once it joins with a new code", async () => {
  const at = await twoComputers(says("Done."));
  const second = await at.joinSecond();
  expect(await at.me.call("machine.remove", { machineId: at.machineId })).toMatchObject({
    ok: true,
  });
  await settle(() => expect(readWork(at.work).home ?? readWork(at.other).home).toBeUndefined());
  await Promise.all([at.first.end(), second.end()]);
  expect(await listOf(at.me)).toEqual([]);
  const { id } = await joinAs(at.me, at.running.port, at.running.engineId, at.work);
  program(at.work, at.agents[0]);
  await at.sentThere(at.me, id);
  await at.say(at.me, "Plan the day.");
  await settle(async () =>
    expect(await turnsOf(at.me, at.taskId)).toMatchObject([{ status: "finished" }]),
  );
  expect((await listOf(at.me))[0]).not.toHaveProperty("twoConnected");
  await at.running.close();
  const db = new DatabaseSync(join(at.engineHome, "record.sqlite"));
  expect(db.prepare("SELECT key FROM meta WHERE key LIKE 'two-connected%'").all()).toEqual([]);
  db.close();
});

it("#2531: a bot finds its folder and its files again on a computer that was removed and joined anew", async () => {
  const at = await homeAndComputer();
  const agent = signedIn(says("Saved the plan."), says("Found it."), says("Still here."));
  const first = program(at.work, agent);
  await at.sentThere(at.me, at.machineId);
  const ends = async (count: number) =>
    settle(async () =>
      expect((await turnsOf(at.me, at.taskId)).map((turn) => turn.status)).toEqual(
        Array.from({ length: count }, () => "finished"),
      ),
    );
  await at.say(at.me, "Save the plan.");
  await ends(1);
  const folder = agent.opened[0]!.cwd;
  writeFileSync(join(folder, "plan.md"), "The plan.");

  expect(await at.me.call("machine.remove", { machineId: at.machineId })).toMatchObject({
    ok: true,
  });
  await settle(() => expect(readWork(at.work).home).toBeUndefined());
  await first.end();
  const { id } = await joinAs(at.me, at.running.port, at.running.engineId, at.work);
  expect(id).not.toBe(at.machineId);
  program(at.work, agent);
  await at.sentThere(at.me, id);
  await at.say(at.me, "Where is the plan?");
  await ends(2);

  expect(agent.opened.map(({ cwd }) => cwd)).toEqual([folder, folder]);
  expect(existsSync(join(folder, "plan.md"))).toBe(true);
  expect(readFileSync(join(folder, "plan.md"), "utf8")).toBe("The plan.");
  // The program's own conversation is a new one, given what was said in the chat before.
  expect(agent.opened[1]!.resumeSessionId).toBeUndefined();
  expect(agent.prompts[1]).toContain("Save the plan.");
  expect(agent.prompts[1]).toContain("Saved the plan.");
});

it("#2531: a copy of the record put back keeps which joins two computers are on, and none removed since", async () => {
  const at = await homeAndComputer();
  await at.running.close();
  const path = join(at.engineHome, "record.sqlite");
  const meta = (change?: string) => {
    const db = new DatabaseSync(path);
    if (change !== undefined) db.exec(change);
    const keys = db.prepare("SELECT key FROM meta WHERE key LIKE 'two-connected%'").all();
    db.close();
    return keys.map(({ key }) => key);
  };
  meta("INSERT INTO meta (key, value) VALUES ('two-connected:gone', '1')");
  const copy = copyRecord(at.engineHome, Date.now());
  const noticed = `two-connected:${at.machineId}`;
  meta(
    `DELETE FROM meta WHERE key = 'two-connected:gone'; INSERT INTO meta (key, value) VALUES ('${noticed}', '1')`,
  );
  restoreRecord(at.engineHome, copy.name, SCHEMA_VERSION, Date.now(), () => {});
  expect(meta()).toEqual([noticed]);
});

it("a copy of the record put back keeps which computers' agents can't ask before changes yet as they last said", async () => {
  const at = await homeAndComputer();
  await at.running.close();
  const path = join(at.engineHome, "record.sqlite");
  const kept = (change?: string) => {
    const db = new DatabaseSync(path);
    if (change !== undefined) db.exec(change);
    const rows = db.prepare("SELECT key, value FROM meta WHERE key LIKE 'asks-not-yet:%'").all();
    db.close();
    return rows.map(({ key, value }) => [key, value]);
  };
  const [mine, one, other] = [`asks-not-yet:${at.machineId}`, '{"agents":["opencode"]}', "{}"];
  // What it said then: one that has said since that it can ask, or that was removed, says nothing.
  kept(
    `INSERT INTO meta (key, value) VALUES ('${mine}', '${other}'), ('asks-not-yet:gone', '${one}')`,
  );
  const copy = copyRecord(at.engineHome, Date.now());
  kept(`DELETE FROM meta WHERE key = 'asks-not-yet:gone'`);
  kept(`UPDATE meta SET value = '${one}' WHERE key = '${mine}'`);
  restoreRecord(at.engineHome, copy.name, SCHEMA_VERSION, Date.now(), () => {});
  expect(kept()).toEqual([[mine, one]]);
});

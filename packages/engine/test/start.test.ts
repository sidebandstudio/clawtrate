import { existsSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { ScriptedAgent, type AgentAdapter, type ScriptStep } from "@clawtrate/agents";
import { describe, expect, it, onTestFinished } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { MAX_SECRET_BYTES, parseEngineArgs, readSecret, runEngine } from "../src/bin.ts";
import {
  ENGINE_RULES,
  HomeInUseError,
  LOCK_FILE,
  LOCK_STALE_MS,
  RESTARTED_LINE,
  startEngine,
  type StartEngineOptions,
} from "../src/index.ts";
import { manualClock, owner, SECRET, type Frame, type Peer } from "./socket.ts";

/** A home that does not exist yet, in a folder this test owns. */
const newHome = (): string => join(tempDir("engine-start-"), "home");

/** The scripted agent as the bots' `codex`, counting the sessions it closed. */
function scripted(turns: (readonly ScriptStep[])[]) {
  const agent = new ScriptedAgent({ turns });
  const counts = { closed: 0 };
  const adapter: AgentAdapter = {
    kind: agent.kind,
    capabilities: () => agent.capabilities(),
    async openSession(input) {
      const session = await agent.openSession(input);
      session.subscribe((event) => {
        if (event.type === "session" && event.status === "closed") counts.closed += 1;
      });
      return session;
    },
  };
  return { agent, counts, agents: new Map([["codex", adapter]]) };
}

async function start(home: string, agents: ReadonlyMap<string, AgentAdapter>, port?: number) {
  const engine = await startEngine({
    home,
    ownerSecret: SECRET,
    agents,
    clock: manualClock(),
    ...(port === undefined ? {} : { port }),
  });
  onTestFinished(() => engine.close());
  return engine;
}

/** The next frame `match` takes; the others are skipped. */
async function until(peer: Peer, match: (frame: Frame) => boolean): Promise<Frame> {
  for (;;) {
    const frame = await peer.next();
    if (match(frame)) return frame;
  }
}

let ids = 0;
async function command(peer: Peer, kind: string, payload: Frame): Promise<Frame> {
  const id = `c-${++ids}`;
  peer.send({ t: "command", id, kind, payload });
  const result = await until(peer, (frame) => frame.t === "result" && frame.id === id);
  expect(result).toMatchObject({ ok: true });
  return result;
}

/** A bot made over the socket and ready, and a task of it. */
async function botAndTask(peer: Peer) {
  peer.send({ t: "follow", stream: "shell" });
  const { made } = await command(peer, "bot.create", {
    name: "Ada",
    job: "Helps.",
    agent: "codex",
  });
  const botId = (made as string[])[0] as string;
  await until(
    peer,
    (frame) =>
      frame.t === "shell" &&
      (frame.bots as Frame[]).some((bot) => bot.id === botId && bot.status === "ready"),
  );
  const task = await command(peer, "task.create", { botId, title: "Plan" });
  const taskId = (task.made as string[])[0] as string;
  peer.send({ t: "follow", stream: "task", taskId });
  await until(peer, (frame) => frame.t === "task.snapshot");
  return { botId, taskId };
}

const sent = (peer: Peer, taskId: string, text: string) =>
  command(peer, "message.send", { taskId, text });

const eventOf = (peer: Peer, kind: string) =>
  until(
    peer,
    (frame) =>
      frame.t === "task.events" &&
      (frame.events as { kind: string }[]).some((event) => event.kind === kind),
  );

async function snapshot(peer: Peer, taskId: string) {
  peer.send({ t: "follow", stream: "task", taskId });
  return until(peer, (frame) => frame.t === "task.snapshot" && frame.taskId === taskId) as Promise<{
    messages: { role: string; text: string }[];
    turns: { status: string; failureKind: string | null }[];
  }>;
}

const say = (text: string): ScriptStep[] => [{ type: "say", pieces: [text] }];
const ASK: ScriptStep[] = [{ type: "ask", id: "q1", kind: "question", prompt: "Which one?" }];

describe("starting the engine", () => {
  it("starts on an empty folder, answers over its socket and keeps everything for the next start", async () => {
    const home = newHome();
    const first = scripted([say("Hello there")]);
    const engine = await start(home, first.agents);
    let peer = await owner(engine.port);
    const { botId, taskId } = await botAndTask(peer);
    await sent(peer, taskId, "Hi");
    await eventOf(peer, "turn.ended");
    expect((await snapshot(peer, taskId)).messages.at(-1)).toMatchObject({
      role: "bot",
      text: "Hello there",
    });
    expect(existsSync(join(home, "bots", botId, "SOUL.md"))).toBe(true);
    expect(first.agent.opened[0]?.cwd).toBe(join(home, "bots", botId));
    expect(first.agent.opened[0]?.instructions.endsWith(`\n${ENGINE_RULES}`)).toBe(true);
    await engine.close();

    const second = scripted([say("Again")]);
    const again = await start(home, second.agents);
    expect(again.engineId).toBe(engine.engineId);
    peer = await owner(again.port);
    peer.send({ t: "follow", stream: "shell" });
    const shell = await until(peer, (frame) => frame.t === "shell");
    expect(shell.bots).toMatchObject([{ id: botId, status: "ready" }]);
    expect(shell.tasks).toMatchObject([{ id: taskId }]);
    expect((await snapshot(peer, taskId)).messages.at(-1)?.text).toBe("Hello there");
    await sent(peer, taskId, "Still there?");
    await eventOf(peer, "turn.ended");
    expect((await snapshot(peer, taskId)).messages.at(-1)).toMatchObject({
      role: "bot",
      text: "Again",
    });
  });

  it("closes with a turn in flight by ending its session; the next start stops it with its line and runs nothing by itself", async () => {
    const home = newHome();
    const first = scripted([ASK]);
    const engine = await start(home, first.agents);
    let peer = await owner(engine.port);
    const { taskId } = await botAndTask(peer);
    await sent(peer, taskId, "Choose");
    await eventOf(peer, "request.changed");
    await engine.close();
    await engine.close();
    expect(first.counts.closed).toBe(1);

    const second = scripted([say("Back")]);
    const again = await start(home, second.agents);
    peer = await owner(again.port);
    let shown = await snapshot(peer, taskId);
    expect(shown.turns).toMatchObject([{ status: "stopped", failureKind: "engine-restarted" }]);
    expect(shown.messages.at(-1)).toMatchObject({ role: "system", text: RESTARTED_LINE });
    expect(second.agent.opened).toHaveLength(0);

    await sent(peer, taskId, "And now?");
    await eventOf(peer, "turn.ended");
    shown = await snapshot(peer, taskId);
    expect(shown.turns.map((turn) => turn.status)).toEqual(["stopped", "finished"]);
    expect(shown.messages.at(-1)).toMatchObject({ role: "bot", text: "Back" });
    expect(second.agent.opened).toHaveLength(1);
  });

  it("refuses a second engine in a home in use, takes it once closed, and takes over a stale lock", async () => {
    const home = newHome();
    const clock = manualClock();
    const options = { home, ownerSecret: SECRET, agents: scripted([]).agents, clock };
    const engine = await startEngine(options);
    onTestFinished(() => engine.close());
    // Its heartbeat keeps the lock fresh however long it runs.
    clock.advance(LOCK_STALE_MS * 2);
    await expect(startEngine(options)).rejects.toThrow(HomeInUseError);
    await engine.close();
    const next = await startEngine(options);
    await next.close();

    const lock = join(home, LOCK_FILE);
    const gone = { pid: 1, startedAt: 0, token: "gone" };
    writeFileSync(lock, JSON.stringify({ ...gone, beat: clock.now() - LOCK_STALE_MS }));
    await expect(startEngine(options)).rejects.toThrow(HomeInUseError);
    writeFileSync(lock, JSON.stringify({ ...gone, beat: clock.now() - LOCK_STALE_MS - 1 }));
    const taken = await startEngine(options);
    expect(JSON.parse(readFileSync(lock, "utf8"))).toMatchObject({ pid: process.pid });
    await taken.close();
    expect(existsSync(lock)).toBe(false);
  });

  it("closes the record and releases the lock when it fails half-way", async () => {
    const taken = createServer();
    await new Promise<void>((resolve) => taken.listen(0, "127.0.0.1", resolve));
    onTestFinished(() => void taken.close());
    const address = taken.address();
    if (address === null || typeof address === "string") throw new Error("no port");
    const home = newHome();
    await expect(start(home, scripted([]).agents, address.port)).rejects.toThrow(/EADDRINUSE/);
    expect(existsSync(join(home, LOCK_FILE))).toBe(false);
    // The write-ahead file goes when the record's last connection closes.
    expect(existsSync(join(home, "record.sqlite"))).toBe(true);
    expect(existsSync(join(home, "record.sqlite-wal"))).toBe(false);
    const engine = await start(home, scripted([]).agents);
    await engine.close();
  });

  it("is refused without its agents before anything is opened", async () => {
    const home = newHome();
    const options = { home, ownerSecret: SECRET } as unknown as StartEngineOptions;
    await expect(startEngine(options)).rejects.toThrow("The engine needs its agents.");
    expect(existsSync(home)).toBe(false);
  });
});

describe("the engine's command", () => {
  it("takes a home and the descriptor of the owner's secret, and nothing else", () => {
    expect(parseEngineArgs(["--home", "/engine", "--secret-fd", "3"])).toEqual({
      home: "/engine",
      secretFd: 3,
    });
    expect(() => parseEngineArgs(["--secret-fd", "3"])).toThrow("--home");
    expect(() => parseEngineArgs(["--home", "/engine"])).toThrow("--secret-fd");
    expect(() => parseEngineArgs(["--home", "/engine", "--secret-fd", "0"])).toThrow("3 or more");
    expect(() => parseEngineArgs(["--home", "/engine", "--secret-fd", "x"])).toThrow();
    expect(() => parseEngineArgs(["--home", "/e", "--secret-fd", "3", "--secret", "s"])).toThrow();
    expect(() => parseEngineArgs(["--home", "/e", "--secret-fd", "3", "extra"])).toThrow();
  });

  it("reads the owner's secret from a descriptor up to its first line break, and refuses a long one", async () => {
    const folder = tempDir("engine-secret-");
    const fdOf = (text: string) => {
      const path = join(folder, `secret-${++ids}`);
      writeFileSync(path, text);
      return openSync(path, "r");
    };
    expect(await readSecret(fdOf(`${SECRET}\r\nleft unread`))).toBe(SECRET);
    expect(await readSecret(fdOf(SECRET))).toBe(SECRET);
    await expect(readSecret(fdOf("s".repeat(MAX_SECRET_BYTES + 1)))).rejects.toThrow("too long");
  });

  it("starts with the agents it is given, prints where it listens and closes when its input ends", async () => {
    const folder = tempDir("engine-bin-");
    const home = join(folder, "home");
    writeFileSync(join(folder, "secret"), `${SECRET}\n`);
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const engine = await runEngine({
      argv: ["--home", home, "--secret-fd", String(openSync(join(folder, "secret"), "r"))],
      agents: scripted([]).agents,
      stdin,
      stdout,
    });
    onTestFinished(() => engine.close());
    const printed = String(stdout.read());
    expect(printed).toBe(`${JSON.stringify({ port: engine.port, engineId: engine.engineId })}\n`);
    const peer = await owner(engine.port);
    stdin.end();
    expect(await peer.closed).toBe(1001);
    await engine.close();
    expect(existsSync(join(home, LOCK_FILE))).toBe(false);
  });
});

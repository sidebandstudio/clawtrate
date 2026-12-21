// A bot's turn on the machine it works on: the home runs it through a remote adapter, the machine
// runs its own program with its own sign-in, and what it reports lands in the home's record. A home
// engine and the machine's `work`, each in a temporary home of its own on one computer, with the
// scripted agent.
import type * as nodeFs from "node:fs";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  ScriptedAgent,
  type AgentAdapter,
  type AgentEvent,
  type OpenSessionInput,
  type ScriptStep,
} from "@clawtrate/agents";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { WebSocketServer, type WebSocket } from "ws";
import { tempDir } from "../../../test/temp-dir.ts";
import { ENGINE_PROTOCOL, startEngine } from "../src/index.ts";
import { carriedOnLine } from "../src/turns/runner.ts";
import {
  createMachineHub,
  NAME_CHARS,
  NO_FILES_THERE,
  OUTSIDE_A_TURN_A_MINUTE,
} from "../src/remote.ts";
import { HARD_FRAME_BYTES } from "../src/server.ts";
import type { Payload } from "../src/types.ts";
import {
  CONVERSATIONS_FILE,
  COULD_NOT_START,
  JOINED_FILE,
  joinHome,
  MAX_SESSIONS,
  NO_SUCH_SUBSCRIPTION,
  readWork,
  setWork,
  startWork,
  SWITCH_OFF,
  TOO_MANY_SESSIONS,
} from "../src/work.ts";
import { connect, manualClock, owner, SECRET, type Frame, type Peer } from "./socket.ts";

// The switch is read again as each of the home's frames comes, as well as when the machine's home
// folder changes. With no watcher, the frame is all that reads it, which these tests need.
vi.mock("node:fs", async (original) => ({
  ...(await original<typeof nodeFs>()),
  watch: () => {
    throw new Error("no watcher here");
  },
}));

// Two engines and the machine's link on one computer: more than `waitFor`'s second, on a busy one.
const settle = <T>(check: () => T) => vi.waitFor(check, { timeout: 10_000, interval: 10 });

const MACHINE_ENV = { PATH: "/usr/bin", HOME: "/machine/own" };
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

async function snapshot(peer: Peer, taskId: string) {
  peer.send({ t: "follow", stream: "task", taskId });
  const shown = await until(
    peer,
    (frame) => frame.t === "task.snapshot" && frame.taskId === taskId,
  );
  peer.send({ t: "unfollow", stream: "task", taskId });
  return shown as Frame & {
    turns: Frame[];
    messages: Frame[];
    requests: Frame[];
    items: Frame[];
  };
}

/** What the home's record holds on disk, its write-ahead log included. */
const kept = (engineHome: string): string[] =>
  readdirSync(engineHome)
    .filter((name) => name.startsWith("record.sqlite"))
    .map((name) => readFileSync(join(engineHome, name)).toString("latin1"));

/**
 * The home's own agent, which never runs a turn bound to a machine: every session is kept. It
 * carries a conversation on whenever it is asked to.
 */
function homeAgent(opened: OpenSessionInput[]): AgentAdapter {
  return {
    kind: "scripted",
    capabilities: () =>
      new ScriptedAgent({
        turns: [],
        capabilities: { canResumeAfterRestart: true },
      }).capabilities(),
    look: async () => ({ found: true, signedIn: true }),
    openSession: (input) => {
      opened.push(input);
      return new ScriptedAgent({ turns: [[{ type: "say", pieces: ["At home"] }]] }).openSession(
        input,
      );
    },
  };
}

/**
 * A home with Pip, which works on a machine that joined it, and that machine's `work` running with
 * `machineAgent` as its own Codex. `set` is written to Pip's row while the home is stopped; `before`
 * runs while Pip still works at home.
 */
async function machineAndHome(
  machineAgent: AgentAdapter,
  set = "subscription_chosen = 1",
  before?: (me: Peer, taskId: string) => Promise<void>,
) {
  const engineHome = join(tempDir("engine-home-"), "home");
  const atHome: OpenSessionInput[] = [];
  const start = async () => {
    const running = await startEngine({
      home: engineHome,
      ownerSecret: SECRET,
      agents: new Map([["codex", homeAgent(atHome)]]),
      env: { ONLY_AT_HOME: "home-value" },
      clock: manualClock(),
    });
    onTestFinished(() => running.close());
    return { running, me: await owner(running.port) };
  };
  const first = await start();
  const work = join(tempDir("engine-work-"), "work");
  setWork(work, { on: true });
  const code = await ask(first.me, "call", "machine.code.create");
  const address = `ws://127.0.0.1:${first.running.port}`;
  const engineId = first.running.engineId;
  await joinHome(
    work,
    { address, engineId },
    (code.value as { code: string }).code,
    "Spare laptop",
  );
  const machineId = readWork(work).home!.id;
  const made = await command(first.me, "bot.create", {
    name: "Pip",
    job: "Helps.",
    agent: "codex",
  });
  const botId = (made.made as string[])[0]!;
  await settle(async () => {
    first.me.send({ t: "follow", stream: "shell" });
    const shell = await until(first.me, (frame) => frame.t === "shell");
    first.me.send({ t: "unfollow", stream: "shell" });
    expect(shell.bots).toContainEqual(expect.objectContaining({ id: botId, status: "ready" }));
  });
  const task = await command(first.me, "task.create", { botId, title: "Plan" });
  const taskId = (task.made as string[])[0]!;
  await before?.(first.me, taskId);
  await first.running.close();
  const db = new DatabaseSync(join(engineHome, "record.sqlite"));
  db.prepare(`UPDATE bots SET works_on = ?, ${set} WHERE id = ?`).run(machineId, botId);
  db.close();

  const home = await start();
  const stop = new AbortController();
  const running = startWork({
    home: work,
    agents: new Map([["codex", machineAgent]]),
    env: MACHINE_ENV,
    signal: stop.signal,
  });
  onTestFinished(async () => {
    stop.abort();
    await running.done;
  });
  await settle(async () =>
    expect((await ask(home.me, "read", "machines.list")).value).toMatchObject([
      { connected: true },
    ]),
  );
  const send = (text: string) => command(home.me, "message.send", { taskId, text });
  const turns = async () => (await snapshot(home.me, taskId)).turns;
  return { ...home, engineHome, work, botId, taskId, machineId, atHome, send, turns };
}

const MODES = ["read-only", "ask", "auto-edit", "full-access"] as const;
const scripted = (...turns: ScriptStep[][]) =>
  new ScriptedAgent({ turns, capabilities: { canSteer: true, permissionModes: [...MODES] } });

const FAKE_ENGINE = "00000000-0000-4000-8000-00000000000f";
const SESSION = { id: "00000000-0000-4000-8000-000000000001", token: `${"A".repeat(42)}E` };

/**
 * A machine's `work` with `machineAgent`, linked to something on loopback that welcomes it as its
 * home would and then says what the test says: a home that misbehaves. A tool request is answered
 * 200 and kept.
 */
async function machineAndFakeHome(machineAgent: AgentAdapter) {
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await new Promise((resolve) => server.once("listening", resolve));
  onTestFinished(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const heard: Payload[] = [];
  const ends: number[] = [];
  let socket: WebSocket | undefined;
  server.on("connection", (each) => {
    socket = each;
    each.on("close", (code) => ends.push(code));
    each.on("message", (data) => {
      const frame = JSON.parse(String(data)) as Frame;
      if (frame.t === "hello") {
        const welcome = { t: "welcome", protocol: ENGINE_PROTOCOL, engineId: FAKE_ENGINE };
        each.send(JSON.stringify({ ...welcome, scopes: ["work"] }));
      }
      if (frame.t !== "work") return;
      const body = frame.body as Payload;
      heard.push(body);
      if (body.kind === "tool") {
        const answer = { kind: "tool.answer", id: body.id, status: 200, body: "taken" };
        each.send(JSON.stringify({ t: "work", body: answer }));
      }
    });
  });
  const { port } = server.address() as { port: number };
  const work = join(tempDir("engine-work-"), "work");
  setWork(work, { on: true });
  const joined = { address: `ws://127.0.0.1:${port}`, engineId: FAKE_ENGINE, ...SESSION };
  writeFileSync(join(work, JOINED_FILE), JSON.stringify(joined), { mode: 0o600 });
  const stop = new AbortController();
  const running = startWork({
    home: work,
    agents: new Map([["codex", machineAgent]]),
    env: MACHINE_ENV,
    signal: stop.signal,
  });
  onTestFinished(async () => {
    stop.abort();
    await running.done;
  });
  await settle(() => expect(heard).toContainEqual(expect.objectContaining({ kind: "agents" })));
  const say = (body: Payload) => socket!.send(JSON.stringify({ t: "work", body }));
  const answerTo = (id: string) =>
    settle(() => {
      const answer = heard.find((body) => body.kind === "answer" && body.id === id);
      expect(answer).toBeDefined();
      return answer!;
    });
  /** Sends an open for Pip as `sid` now; its answer comes when awaited. */
  const open = (sid: string, more: Payload = {}) => {
    const id = `open-${++ids}`;
    const asked = { botId: "pip", agent: "codex", subscription: "codex", instructions: "Hi." };
    say({ kind: "open", id, sid, ...asked, ...more });
    return () => answerTo(id);
  };
  const call = (sid: string, name: string, input?: object) => {
    const id = `call-${++ids}`;
    say({ kind: "call", id, sid, call: name, ...(input && { input }) });
    return answerTo(id);
  };
  return { work, heard, ends, say, open, call, socket: () => socket! };
}

// Each starts two engines, one twice, and links them.
describe("a turn on the machine a bot works on", { timeout: 60_000 }, () => {
  it("#2531: runs there, on that machine's own program and sign-in, and its events land at home", async () => {
    // It names the file it made by its whole path on the machine, as a program does.
    const opened: OpenSessionInput[] = [];
    const programs: ScriptedAgent[] = [];
    const agent: AgentAdapter = {
      kind: "scripted",
      capabilities: () => scripted().capabilities(),
      openSession: async (input) => {
        opened.push(input);
        const made = { path: join(input.cwd, "notes.md"), kind: "made" as const };
        const script: ScriptStep[] = [
          {
            type: "work",
            id: "w1",
            kind: "file_change",
            title: "Edit",
            status: "completed",
            changes: [made],
          },
          { type: "say", pieces: ["Planned ", "on the laptop."] },
        ];
        const program = new ScriptedAgent({ turns: [script] });
        programs.push(program);
        return program.openSession(input);
      },
    };
    const at = await machineAndHome(agent);
    expect(await at.send("Plan the launch.")).toMatchObject({ ok: true });
    await settle(async () => expect(await at.turns()).toMatchObject([{ status: "finished" }]));
    const shown = await snapshot(at.me, at.taskId);
    expect(shown.messages.at(-1)).toMatchObject({ role: "bot", text: "Planned on the laptop." });
    expect(shown.turns[0]).toMatchObject({ worksOn: at.machineId, subscriptionId: "codex" });
    expect(programs.flatMap((program) => program.started.map((turn) => turn.text))).toEqual([
      expect.stringContaining("Plan the launch."),
    ]);
    const item = await ask(at.me, "read", "task.item", {
      taskId: at.taskId,
      turnId: shown.turns[0]!.id,
      itemId: "w1",
    });
    // Named in the bot's folder there, not as a file outside it.
    const { changes } = (item.value as { item: { changes: unknown[] } }).item;
    expect(changes).toEqual([{ path: "notes.md", kind: "made" }]);

    // The machine's own folder, environment and sign-in: nothing of the home's.
    const [first] = opened;
    expect(first!.cwd).toBe(join(at.work, "bots", at.botId));
    expect(first!.env).toEqual(MACHINE_ENV);
    expect(first!.home).toBeUndefined();
    expect(first!.instructions).not.toContain(at.engineHome);
    expect(first!.instructions).toContain("Every turn starts in your folder.");
    expect(new URL(first!.toolServer!.url).host).not.toBe(`127.0.0.1:${at.running.port}`);
    expect(at.atHome).toEqual([]);
    // And nothing of the machine's is kept at home: neither its folder nor its environment.
    for (const bytes of kept(at.engineHome)) {
      expect(bytes).not.toContain(at.work);
      expect(bytes).not.toContain(MACHINE_ENV.HOME);
    }
  });

  it("#2531: Stop ends a turn running there", async () => {
    const agent = scripted([
      { type: "say", pieces: ["Starting"] },
      { type: "ask", id: "q1", kind: "question", prompt: "Which day?" },
      { type: "say", pieces: ["Never said"] },
    ]);
    const at = await machineAndHome(agent);
    await at.send("Plan the launch.");
    await settle(async () => expect(await at.turns()).toMatchObject([{ status: "running" }]));
    const [turn] = await at.turns();
    expect(await command(at.me, "turn.stop", { turnId: turn!.id })).toMatchObject({ ok: true });
    await settle(async () => expect(await at.turns()).toMatchObject([{ status: "stopped" }]));
    const shown = await snapshot(at.me, at.taskId);
    expect(shown.messages.map((message) => message.text)).not.toContain("Never said");
  });

  it("#2531: an approval waits for the person there, and their answer reaches the machine", async () => {
    const agent = scripted([
      {
        type: "ask",
        id: "a1",
        kind: "approval",
        prompt: "Run the tests?",
        options: [
          { id: "allow", label: "Allow" },
          { id: "deny", label: "Deny" },
        ],
      },
      { type: "say", pieces: ["Ran them."] },
    ]);
    const at = await machineAndHome(agent);
    await at.send("Check it.");
    await settle(async () =>
      expect((await snapshot(at.me, at.taskId)).requests).toMatchObject([
        { id: "a1", kind: "approval", status: "open" },
      ]),
    );
    // It waits for the person.
    expect(await at.turns()).toMatchObject([{ status: "running" }]);
    const [turn] = await at.turns();
    const answered = await command(at.me, "request.answer", {
      turnId: turn!.id,
      requestId: "a1",
      answer: { optionId: "allow" },
    });
    expect(answered).toMatchObject({ ok: true });
    await settle(async () => expect(await at.turns()).toMatchObject([{ status: "finished" }]));
    expect((await snapshot(at.me, at.taskId)).messages.at(-1)).toMatchObject({ text: "Ran them." });
  });

  it("#2531: the bot's tools reach the home through the machine's loopback proxy", async () => {
    const agent = scripted([
      { type: "tool", id: "t1", tool: "rename_bot", input: { name: "Pip the Second" } },
      { type: "say", pieces: ["Renamed."] },
    ]);
    const at = await machineAndHome(agent);
    await at.send("Take a new name.");
    await settle(async () => expect(await at.turns()).toMatchObject([{ status: "finished" }]));
    at.me.send({ t: "follow", stream: "shell" });
    const shell = await until(at.me, (frame) => frame.t === "shell");
    expect(shell.bots).toContainEqual(
      expect.objectContaining({ id: at.botId, name: "Pip the Second" }),
    );
    const shown = await snapshot(at.me, at.taskId);
    expect(shown.messages.at(-1)).toMatchObject({ text: "Renamed." });
    // The machine's ticket for the call was swapped for the home's own: the call is the engine's.
    expect(shown.items).toContainEqual(
      expect.objectContaining({ id: "t1", engineTool: "rename_bot" }),
    );
  });

  it("#2531: the proxy takes only its session's secret, by its own loopback host, while the turn it serves runs", async () => {
    const agent = scripted([
      { type: "ask", id: "q1", kind: "question", prompt: "Which day?" },
      { type: "say", pieces: ["Done."] },
    ]);
    const at = await machineAndHome(agent);
    await at.send("Plan the launch.");
    await settle(async () => expect(await at.turns()).toMatchObject([{ status: "running" }]));
    const server = agent.opened[0]!.toolServer!;
    const url = new URL(server.url);
    expect(url.hostname).toBe("127.0.0.1");
    // Nothing answers at the same port on this computer's other addresses.
    const outside = Object.values(networkInterfaces())
      .flat()
      .filter((each) => each !== undefined && !each.internal && each.family === "IPv4");
    for (const { address } of outside.slice(0, 1) as { address: string }[]) {
      await expect(
        fetch(`http://${address}:${url.port}/mcp`, { method: "POST" }),
      ).rejects.toThrow();
    }
    const initialize = JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "t", version: "0" },
      },
    });
    const post = (token: string, headers: Record<string, string> = {}) =>
      fetch(server.url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          authorization: `Bearer ${token}`,
          ...headers,
        },
        body: initialize,
      }).then((response) => response.status);
    expect(await post(server.bearerToken)).toBe(200);
    expect(await post(`${server.bearerToken}x`)).toBe(401);
    expect(await post(server.bearerToken, { origin: "http://example.invalid" })).toBe(401);
    // A name that only resolves to loopback now, as a page rebinding its own name would ask.
    const asHost = (host: string) =>
      new Promise<number | undefined>((resolve, reject) => {
        const headers = {
          host,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          authorization: `Bearer ${server.bearerToken}`,
        };
        const asked = request(server.url, { method: "POST", headers }, (response) => {
          response.resume();
          resolve(response.statusCode);
        });
        asked.on("error", reject);
        asked.end(initialize);
      });
    expect(await asHost(`rebound.example.invalid:${url.port}`)).toBe(401);
    // The secret is the machine's own: the home neither keeps nor sees it.
    expect(kept(at.engineHome).some((bytes) => bytes.includes(server.bearerToken))).toBe(false);

    const [turn] = await at.turns();
    await command(at.me, "request.answer", {
      turnId: turn!.id,
      requestId: "q1",
      answer: { text: "Friday" },
    });
    await settle(async () => expect(await at.turns()).toMatchObject([{ status: "finished" }]));
    // No turn runs now, so nothing is taken, whatever the secret.
    await settle(async () => expect(await post(server.bearerToken)).toBe(403));
  });

  it("#2531: the proxy's secret goes to the machine's program to hide, and never home, even when the program says it", async () => {
    const programs: ScriptedAgent[] = [];
    const agent: AgentAdapter = {
      kind: "scripted",
      capabilities: () => scripted().capabilities(),
      openSession: (input) => {
        const said = `Told ${input.toolServer!.bearerToken}`;
        const program = new ScriptedAgent({ turns: [[{ type: "say", pieces: [said] }]] });
        programs.push(program);
        return program.openSession(input);
      },
    };
    const at = await machineAndHome(agent);
    await at.send("Say it.");
    await settle(async () => expect(await at.turns()).toMatchObject([{ status: "finished" }]));
    const given = programs[0]!.opened[0]!;
    const secret = given.toolServer!.bearerToken;
    expect(given.secrets).toContain(secret);
    const shown = await snapshot(at.me, at.taskId);
    expect(shown.messages.at(-1)).toMatchObject({ text: "Told [hidden]" });
    expect(kept(at.engineHome).some((bytes) => bytes.includes(secret))).toBe(false);
  });

  it("#2531: a program that can't start there is told home in a fixed line, never in its own words", async () => {
    const agent: AgentAdapter = {
      kind: "scripted",
      capabilities: () => scripted().capabilities(),
      openSession: async () => {
        throw new Error(`${MACHINE_ENV.HOME}/.codex/auth.json can't be read`);
      },
    };
    const at = await machineAndHome(agent);
    await at.send("Plan the launch.");
    await settle(async () =>
      expect(await at.turns()).toMatchObject([
        { status: "failed", failureMessage: COULD_NOT_START },
      ]),
    );
    for (const bytes of kept(at.engineHome)) expect(bytes).not.toContain(MACHINE_ENV.HOME);
  });

  it("#2531: a session there is told only of the bots its bot can message", async () => {
    const agent = scripted([{ type: "say", pieces: ["Hi."] }]);
    const at = await machineAndHome(agent);
    const made = async (name: string) =>
      (
        (await command(at.me, "bot.create", { name, job: "Helps.", agent: "codex" }))
          .made as string[]
      )[0]!;
    const ada = await made("Ada");
    await made("Otto");
    const closed = await command(at.me, "bot.update", { botId: ada, closedTo: [at.botId] });
    expect(closed).toMatchObject({ ok: true });
    await at.send("Hello.");
    await settle(async () => expect(await at.turns()).toMatchObject([{ status: "finished" }]));
    const card = agent.opened[0]!.engineToolCard!;
    expect(card("message_bot", { bot: "Otto", message: "Hi" })).toContain("Otto");
    expect(card("message_bot", { bot: "Ada", message: "Hi" })).toBeUndefined();
    expect(card("message_bot", { bot: "Pip", message: "Hi" })).toBeUndefined();
  });

  it("#2531: a conversation made there doesn't go on once the bot works at home", async () => {
    const agent = new ScriptedAgent({
      turns: [[{ type: "say", pieces: ["There."] }]],
      sessionId: "conversation-there",
      capabilities: { canResumeAfterRestart: true, permissionModes: [...MODES] },
    });
    const at = await machineAndHome(agent);
    await at.send("One.");
    await settle(async () => expect(await at.turns()).toMatchObject([{ status: "finished" }]));
    const removed = await ask(at.me, "call", "machine.remove", { machineId: at.machineId });
    expect(removed.refused).toBeUndefined();
    const chosen = { botId: at.botId, subscription: "codex" };
    expect(await command(at.me, "bot.update", chosen)).toMatchObject({ ok: true });
    expect(await at.send("Two.")).toMatchObject({ ok: true });
    await settle(() => expect(at.atHome).toHaveLength(1));
    expect(at.atHome[0]!.resumeSessionId).toBeUndefined();
  });

  it("#2531: a task moved onto a machine hands its conversation so far to the new conversation there", async () => {
    const agent = new ScriptedAgent({
      turns: [[{ type: "say", pieces: ["There."] }]],
      sessionId: "conversation-there",
      capabilities: { canResumeAfterRestart: true, permissionModes: [...MODES] },
    });
    const at = await machineAndHome(agent, undefined, async (me, taskId) => {
      await command(me, "message.send", { taskId, text: "Remember the launch is on Friday." });
      await settle(async () =>
        expect((await snapshot(me, taskId)).turns).toMatchObject([{ status: "finished" }]),
      );
    });
    await at.send("When is the launch?");
    await settle(async () =>
      expect(await at.turns()).toMatchObject([{ status: "finished" }, { status: "finished" }]),
    );
    // A new conversation there, never the home's resumed.
    expect(agent.opened[0]).not.toHaveProperty("resumeSessionId");
    const prompt = agent.prompts[0]!;
    const said = ["Remember the launch is on Friday.", "At home"].map((text) =>
      prompt.indexOf(text),
    );
    expect(said.every((at) => at >= 0)).toBe(true);
    expect(said[0]).toBeLessThan(said[1]!);
    // The person's newest message last.
    expect(prompt.endsWith("When is the launch?")).toBe(true);
    const lines = (await snapshot(at.me, at.taskId)).messages
      .filter((message) => message.role === "system")
      .map((message) => message.text);
    expect(lines).toEqual([carriedOnLine("codex")]);
  });

  it("#2531: the bot's rules go with its session, for the machine's own program to hold", async () => {
    const agent = scripted([{ type: "say", pieces: ["Held."] }]);
    const at = await machineAndHome(agent);
    const rules = { deny: ["shell"] };
    expect(await command(at.me, "bot.update", { botId: at.botId, rules })).toMatchObject({
      ok: true,
    });
    await at.send("Plan the launch.");
    await settle(async () => expect(await at.turns()).toMatchObject([{ status: "finished" }]));
    expect(agent.opened[0]!.rules).toEqual(rules);
  });

  it("#2531: runs only on the subscription it was sent for, which the machine must have: the home picks none", async () => {
    const agent = scripted([{ type: "say", pieces: ["Never"] }]);
    const at = await machineAndHome(agent, "subscription_chosen = 1, subscription = 'codex-work'");
    await at.send("Plan the launch.");
    await settle(async () =>
      expect(await at.turns()).toMatchObject([
        { status: "failed", subscriptionId: "codex-work", failureMessage: NO_SUCH_SUBSCRIPTION },
      ]),
    );
    expect(agent.opened).toEqual([]);
    expect(at.atHome).toEqual([]);
  });

  it("#2531: the machine's own subscription's limits and usage mark none of the home's", async () => {
    const agent = scripted([
      { type: "limits", limits: { windows: [{ id: "five-hour", usedPercent: 100 }] } },
      { type: "end", outcome: "failed", failure: { kind: "usage_limit" } },
    ]);
    const at = await machineAndHome(agent);
    await at.send("Plan the launch.");
    await settle(async () => expect(await at.turns()).toMatchObject([{ status: "failed" }]));
    at.me.send({ t: "follow", stream: "shell" });
    const shell = await until(at.me, (frame) => frame.t === "shell");
    expect(shell.subscriptions).toContainEqual(
      expect.objectContaining({ id: "codex", limits: null, out: null }),
    );
  });

  it("#2531: nothing runs on a machine whose own switch is off, whatever the home asks", async () => {
    const agent = scripted(
      [{ type: "say", pieces: ["First"] }],
      [{ type: "say", pieces: ["Never"] }],
    );
    const at = await machineAndHome(agent);
    await at.send("One.");
    await settle(async () => expect(await at.turns()).toMatchObject([{ status: "finished" }]));
    setWork(at.work, { on: false });
    // The session the home keeps for the task is refused a turn.
    await at.send("Two.");
    await settle(async () =>
      expect((await at.turns()).at(-1)).toMatchObject({
        status: "failed",
        failureMessage: SWITCH_OFF,
      }),
    );
    expect(agent.started).toHaveLength(1);
    expect(at.atHome).toEqual([]);
  });

  it("#2531: a machine that loses its home ends the turn it ran for it", async () => {
    const program = scripted([{ type: "ask", id: "q1", kind: "question", prompt: "Which day?" }]);
    const ended: string[] = [];
    const agent: AgentAdapter = {
      kind: "scripted",
      capabilities: () => program.capabilities(),
      openSession: async (input) => {
        const session = await program.openSession(input);
        session.subscribe((event) => {
          if (event.type === "session" && event.status === "closed") ended.push("closed");
        });
        return session;
      },
    };
    const at = await machineAndHome(agent);
    await at.send("Plan the launch.");
    await settle(async () => expect(await at.turns()).toMatchObject([{ status: "running" }]));
    expect(ended).toEqual([]);
    await at.running.close();
    await settle(() => expect(ended).toEqual(["closed"]));
  });

  it("#2531: only a machine's own session sends `work` frames", async () => {
    const at = await machineAndHome(scripted());
    at.me.send({ t: "work", body: { kind: "agents", agents: {} } });
    expect(await at.me.next()).toEqual({ t: "refused", reason: "credential" });
    // A device that paired with the home is refused the same.
    const code = await ask(await owner(at.running.port), "call", "device.code.create");
    const device = await connect(at.running.port);
    device.send({
      t: "hello",
      protocol: ENGINE_PROTOCOL,
      pair: { code: (code.value as { code: string }).code, name: "Ada's phone" },
    });
    expect(await device.next()).toMatchObject({ t: "welcome" });
    device.send({ t: "work", body: { kind: "agents", agents: {} } });
    expect(await until(device, (frame) => frame.t === "refused")).toEqual({
      t: "refused",
      reason: "credential",
    });
  });
});

describe("the home's remote adapter", () => {
  /** A hub linked to one machine, with every frame it sent kept. */
  const linked = () => {
    const hub = createMachineHub({ names: () => [{ id: "otto", name: "Otto" }] });
    const sent: Payload[] = [];
    const link = hub.link("machine-1", (body) => sent.push(body));
    const adapter = hub.adapter("machine-1", {
      botId: "pip",
      agent: "codex",
      subscription: "codex",
    })!;
    return { hub, sent, link, adapter };
  };
  const input: OpenSessionInput = {
    cwd: "/home-engine/bots/pip",
    instructions: "You are Pip.",
    env: { HOME_ONLY: "home-secret-value" },
    home: "/home-engine/subscriptions/codex-work",
    toolServer: { url: "http://127.0.0.1:1/mcp", bearerToken: "home-token-value" },
    secrets: ["home-token-value"],
    filesFolder: "/home-engine/task-files/t1",
    engineToolCard: () => "card",
    model: "gpt",
  };

  it("#2531: sends the machine no folder, environment, program home or token of the home's", async () => {
    const { sent, link, adapter } = linked();
    const opening = adapter.openSession(input);
    const [open] = sent;
    expect(Object.keys(open!).sort()).toEqual(
      [
        "agent",
        "botId",
        "id",
        "instructions",
        "kind",
        "model",
        "names",
        "sid",
        "subscription",
      ].sort(),
    );
    const text = JSON.stringify(open);
    for (const value of ["/home-engine", "home-secret-value", "home-token-value"]) {
      expect(text).not.toContain(value);
    }
    link.receive({ kind: "answer", id: open!.id, ok: true });
    const session = await opening;
    await expect(
      session.startTurn({
        turnId: "t1",
        text: "Hi",
        files: [{ path: "/home-engine/task-files/t1/a.txt" }],
      }),
    ).rejects.toThrow(NO_FILES_THERE);
  });

  it("#2531: answers a tool request only for a session it opened there, in the turn it runs", async () => {
    const { sent, link, adapter } = linked();
    const opening = adapter.openSession(input);
    const open = sent[0]!;
    link.receive({ kind: "answer", id: open.id, ok: true });
    const session = await opening;
    const seen: AgentEvent[] = [];
    session.subscribe((event) => seen.push(event));
    const answered = (id: string) =>
      sent.find((body) => body.kind === "tool.answer" && body.id === id);
    link.receive({
      kind: "tool",
      id: "x1",
      sid: "not-opened",
      turnId: "t1",
      headers: {},
      body: "{}",
    });
    link.receive({ kind: "tool", id: "x2", sid: open.sid, turnId: "t1", headers: {}, body: "{}" });
    await settle(() => {
      expect(answered("x1")).toMatchObject({ status: 401 });
      expect(answered("x2")).toMatchObject({ status: 403 });
    });
    // An event for a session it didn't open is dropped, and one that doesn't fit too.
    link.receive({
      kind: "event",
      sid: "not-opened",
      event: { type: "turn_started", turnId: "t1" },
    });
    link.receive({ kind: "event", sid: open.sid, event: { type: "message", turnId: 1 } });
    link.receive({ kind: "event", sid: open.sid, event: { type: "turn_started", turnId: "t2" } });
    expect(seen).toEqual([
      { type: "session", status: "starting" },
      { type: "turn_started", turnId: "t2" },
    ]);
  });

  it("#2531: keeps what a machine says outside a turn small: one conversation a session, short names, few reports a minute", async () => {
    const { sent, link, adapter } = linked();
    const opening = adapter.openSession(input);
    const open = sent[0]!;
    link.receive({ kind: "answer", id: open.id, ok: true });
    const session = await opening;
    const seen: AgentEvent[] = [];
    session.subscribe((event) => seen.push(event));
    const event = (body: object) => link.receive({ kind: "event", sid: open.sid, event: body });
    const long = "n".repeat(NAME_CHARS + 1);
    event({ type: "session", status: "ready", agentSessionId: long });
    event({ type: "session", status: "ready", agentSessionId: "first" });
    event({ type: "session", status: "ready", agentSessionId: "second", model: "gpt" });
    event({ type: "commands", commands: [{ name: long, kind: "command" }] });
    event({ type: "notice", notice: { kind: "tool_server_failed", name: long } });
    for (let n = 0; n <= OUTSIDE_A_TURN_A_MINUTE; n += 1) {
      event({ type: "notice", notice: { kind: "tool_server_failed", name: `server-${n}` } });
    }
    expect(seen.slice(1, 3)).toEqual([
      { type: "session", status: "ready", agentSessionId: "first" },
      { type: "session", status: "ready", model: "gpt" },
    ]);
    expect(seen.some((each) => each.type === "commands")).toBe(false);
    const named = seen.flatMap((each) => (each.type === "notice" ? [each.notice] : []));
    expect(named).toEqual(
      Array.from({ length: OUTSIDE_A_TURN_A_MINUTE }, (_, n) => ({
        kind: "tool_server_failed",
        name: `server-${n}`,
      })),
    );
  });

  it("#2531: a machine that disconnects closes its sessions, and opens none until it is back", async () => {
    const { hub, sent, link, adapter } = linked();
    const opening = adapter.openSession(input);
    link.receive({ kind: "answer", id: sent[0]!.id, ok: true });
    const session = await opening;
    const seen: string[] = [];
    session.subscribe((event) => event.type === "session" && seen.push(event.status));
    expect(hub.linked("machine-1")).toBe(true);
    link.close();
    expect(seen.at(-1)).toBe("closed");
    expect(hub.linked("machine-1")).toBe(false);
    expect(
      hub.adapter("machine-1", { botId: "pip", agent: "codex", subscription: "codex" }),
    ).toBeUndefined();
  });
});

describe("a machine's own checks, whatever its home asks", () => {
  it("#2531: takes each session's id once, and at most its limit of sessions", async () => {
    const agent = scripted();
    const at = await machineAndFakeHome(agent);
    const first = at.open("s1");
    const again = at.open("s1");
    expect(await first()).toMatchObject({ ok: true });
    expect(await again()).toMatchObject({ ok: false });
    expect(agent.opened).toHaveLength(1);
    const more = Array.from({ length: MAX_SESSIONS }, (_, n) => at.open(`more-${n}`));
    const answers = await Promise.all(more.map((answer) => answer()));
    expect(answers.filter((answer) => answer.ok === true)).toHaveLength(MAX_SESSIONS - 1);
    expect(answers.at(-1)).toMatchObject({ ok: false, reason: TOO_MANY_SESSIONS });
    expect(agent.opened).toHaveLength(MAX_SESSIONS);
  });

  it("#2531: carries on only a conversation one of its own sessions reported for that bot", async () => {
    const agent = new ScriptedAgent({
      turns: [],
      sessionId: "conversation-there",
      capabilities: { canResumeAfterRestart: true },
    });
    const at = await machineAndFakeHome(agent);
    expect(await at.open("s1", { resumeSessionId: "someone-elses" })()).toMatchObject({ ok: true });
    expect(agent.opened[0]!.resumeSessionId).toBeUndefined();
    await settle(() =>
      expect(readFileSync(join(at.work, CONVERSATIONS_FILE), "utf8")).toContain(
        "conversation-there",
      ),
    );
    const resumed = at.open("s2", { resumeSessionId: "conversation-there" });
    expect(await resumed()).toMatchObject({ ok: true });
    expect(agent.opened[1]!.resumeSessionId).toBe("conversation-there");
    // Not another bot's.
    const ada = at.open("s3", { botId: "ada", resumeSessionId: "conversation-there" });
    expect(await ada()).toMatchObject({ ok: true });
    expect(agent.opened[2]!.resumeSessionId).toBeUndefined();
  });

  it("#2531: its proxy takes a tool request only while the turn it serves runs, whatever the home answers", async () => {
    const agent = scripted([{ type: "ask", id: "q1", kind: "question", prompt: "Which day?" }]);
    const at = await machineAndFakeHome(agent);
    expect(await at.open("s1", { names: [] })()).toMatchObject({ ok: true });
    const server = agent.opened[0]!.toolServer!;
    const post = () =>
      fetch(server.url, {
        method: "POST",
        headers: { authorization: `Bearer ${server.bearerToken}` },
        body: "{}",
      }).then((response) => response.status);
    expect(await post()).toBe(403);
    expect(at.heard.some((body) => body.kind === "tool")).toBe(false);
    const started = await at.call("s1", "start", { turnId: "t1", text: "Hi", files: [] });
    expect(started).toMatchObject({ ok: true });
    expect(await post()).toBe(200);
  });

  it("#2531: ends a link whose home sends a frame larger than a home ever sends", async () => {
    const at = await machineAndFakeHome(scripted());
    at.socket().send("x".repeat(HARD_FRAME_BYTES + 1));
    await settle(() => expect(at.ends).toContain(1009));
  });
});

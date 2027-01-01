// A bot's turn on the machine it works on: the home runs it through a remote adapter, the machine
// runs its own program with its own sign-in, and what it reports lands in the home's record. A home
// engine and the machine's `work`, each in a temporary home of its own on one computer, with the
// scripted agent.
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { channel } from "node:diagnostics_channel";
import type * as nodeFs from "node:fs";
import {
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer, request, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  AcpAdapter,
  ASK_LABEL_MAX_CHARS,
  ASK_PROMPT_MAX_CHARS,
  CantAskEveryTimeError,
  FolderSettingsError,
  CodexAdapter,
  COMMAND_TEXT_MAX_CHARS,
  ENGINE_TICKET,
  ENGINE_TICKET_ARGUMENT,
  notHeldLine,
  OPENCODE,
  ProgramNeedsError,
  programNeedsLine,
  RulesNotHeldError,
  RulesNotTakenError,
  ScriptedAgent,
  untriedLine,
  UntriedVersionError,
  type AgentAdapter,
  type AgentEvent,
  type OpenSessionInput,
  type RequestAction,
  type ScriptStep,
  type StartProgram,
  type TurnFailure,
} from "@clawtrate/agents";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { WebSocketServer, type WebSocket } from "ws";
import { tempDir } from "../../../test/temp-dir.ts";
import { ScriptedAcp } from "../../agents/test/acp/scripted.ts";
import { mayUseGoogle, shownModels } from "../src/agents/models.ts";
import { ENGINE_PROTOCOL, startEngine, TOOLS_RULES } from "../src/index.ts";
import {
  MODEL_DESCRIPTION_MAX_CHARS,
  MODEL_EFFORTS_MAX,
  MODEL_TEXT_MAX_CHARS,
  MODELS_MAX,
} from "../src/wire/frames.ts";
import { Live } from "../src/turns/live.ts";
import { PROGRAM_ENDED_WAIT_MS } from "../src/turns/recovery.ts";
import {
  carriedOnLine,
  createTurnRunner,
  INPUT_UNCONFIRMED,
  STOP_CONFIRM_MS,
  STOP_UNCONFIRMED,
  tooLongLine,
  TURN_LIMIT_CHECK_MS,
  updateThereLine,
} from "../src/turns/runner.ts";
import {
  APPROVAL_CHARS,
  ASK_UNSHOWN,
  CALL_WAIT_MS,
  createMachineHub,
  cutOffLine,
  DETAIL_CHARS,
  KEPT_A_TURN,
  LINE_CHARS,
  MACHINE_GONE,
  type MachineHub,
  MESSAGE_CHARS,
  NAME_CHARS,
  NO_ANSWER_THERE,
  NEVER_STARTED,
  NO_FILES_THERE,
  OPEN_ASKS,
  OUTSIDE_A_TURN_A_MINUTE,
  RulesNotHeldThereError,
  SENT_TOO_MUCH,
  SESSION_CLOSED,
  SHOWN_A_TURN,
} from "../src/remote.ts";
import { asksNotYetLine, fullNotAllowedLine } from "../src/bots/ask-words.ts";
import { ACCESS_TOOLS } from "../src/tools/access-settings.ts";
import { SETTING_CHANGE_TOOLS } from "../src/tools/change-setting.ts";
import { DEVICE_TOOLS, inviteSomeone } from "../src/tools/devices.ts";
import { installAgent } from "../src/tools/install-agent.ts";
import { removeOwnSkill } from "../src/tools/remove-skill.ts";
import type { T3CodeReach } from "../src/tools/t3code.ts";
import { UPDATE_TOOLS } from "../src/tools/update-clawtrate.ts";
import { DECLINED } from "../src/tools/asking.ts";
import { PROGRESS_MS } from "../src/tools/server.ts";
import { botFile, FILES_ELSEWHERE } from "../src/tools/tool.ts";
import { HARD_FRAME_BYTES } from "../src/server.ts";
import { MAX_LANES, MAX_TASKLESS_LANES } from "../src/worker.ts";
import { MAX_CLIENT_FRAME_BYTES } from "../src/wire/protocol.ts";
import type * as Remote from "../src/remote.ts";
import type { Payload } from "../src/types.ts";
import {
  CONVERSATIONS_FILE,
  COULD_NOT_START,
  JOINED_FILE,
  joinHome,
  ASKED_TOO_MUCH,
  CHANGES_WORK,
  LIMIT_LOWERED,
  OPEN_WAIT_MS,
  MAX_SESSIONS,
  NO_SUCH_SUBSCRIPTION,
  readWork,
  setWork,
  startWork,
  SWITCH_OFF,
  TOO_MANY_SESSIONS,
  WORK_FILE,
} from "../src/work.ts";
import { memoryKeychain } from "../src/connections/keychain.ts";
import type { ComputerHost } from "../src/computer.ts";
import { FOLLOW_LOOK_MS, LOOK_DEADLINE_MS } from "../src/agents/setup.ts";
import { CANT_ASK_REFUSED } from "../src/devices/roles.ts";
import { addPerson, openTestRecord, recordPath, testRecord } from "./helpers.ts";
import {
  connect,
  manualClock,
  owner,
  SECRET,
  serve,
  until,
  type Frame,
  type Peer,
} from "./socket.ts";
import { startsAnew } from "./starts-anew.ts";

// The switch is read again as each of the home's frames comes, as well as when the machine's home
// folder changes. With no watcher, the frame is all that reads it, which these tests need.
vi.mock("node:fs", async (original) => ({
  ...(await original<typeof nodeFs>()),
  watch: () => {
    throw new Error("no watcher here");
  },
}));

// A run's limit on what it writes, lowered here so a turn reaches it in moments.
vi.mock("../src/remote.ts", async (actual) => ({
  ...(await actual<typeof Remote>()),
  KEPT_A_TURN: 4 * 1024 * 1024,
}));

// Two engines and the machine's link on one computer: more than `waitFor`'s second, on a busy one.
const settle = <T>(check: () => T) => vi.waitFor(check, { timeout: 10_000, interval: 10 });

const MACHINE_ENV = { PATH: "/usr/bin", HOME: "/machine/own" };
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

async function shellNow(peer: Peer) {
  peer.send({ t: "follow", stream: "shell" });
  const shell = await until(peer, (frame) => frame.t === "shell");
  peer.send({ t: "unfollow", stream: "shell" });
  return shell as Frame & {
    bots: {
      id: string;
      name: string;
      model: string | null;
      subscription: string;
      createdAt: number;
      botSequence: number;
    }[];
    tasks: { id: string; botId: string; isMain: boolean }[];
  };
}

async function botNow(peer: Peer, name: string) {
  return (await shellNow(peer)).bots.find((bot) => bot.name === name)!;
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
function homeAgent(opened: OpenSessionInput[], reply: { text: string }): AgentAdapter {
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
      return new ScriptedAgent({ turns: [[{ type: "say", pieces: [reply.text] }]] }).openSession(
        input,
      );
    },
  };
}

/** Puts `askFirst` on the bots' lists, as they had it before they worked there. */
const listed = (askFirst: string[]) => (db: DatabaseSync) =>
  void db.prepare("UPDATE bots SET ask_first_json = ?").run(JSON.stringify(askFirst));

/**
 * A home with Pip, which works on a machine that joined it, and that machine's `work` running with
 * `machineAgent` as its own Codex. `set` is written to Pip's row while the home is stopped; `before`
 * runs while Pip still works at home, on `options.first` as its Codex when given. With a null set,
 * Pip keeps working at home. The bots `options.there` lists work on the machine too. `options.record`
 * is given the home's record while it is stopped.
 */
async function machineAndHome(
  machineAgent: AgentAdapter,
  set: string | null = "subscription_chosen = 1",
  before?: (me: Peer, taskId: string, botId: string, port: number) => Promise<void>,
  options: {
    first?: AgentAdapter;
    computerHost?: ComputerHost;
    there?: string[];
    name?: string;
    record?: (db: DatabaseSync) => void;
    /** The agent program the machine runs `machineAgent` as. */
    agent?: string;
    t3Code?: T3CodeReach;
  } = {},
) {
  const engineHome = join(tempDir("engine-home-"), "home");
  const atHome: OpenSessionInput[] = [];
  const clock = manualClock();
  const reply = { text: "At home" };
  const start = async (agent = homeAgent(atHome, reply)) => {
    const running = await startEngine({
      home: engineHome,
      remoteTurns: true,
      google: {
        clientId: "test",
        clientSecret: "made-up",
        groups: ["mail", "calendar"],
        keychain: memoryKeychain(),
      },
      ownerSecret: SECRET,
      agents: new Map([["codex", agent]]),
      env: { ONLY_AT_HOME: "home-value" },
      clock,
      ...(options.computerHost && { computerHost: options.computerHost }),
      ...(options.t3Code && { t3Code: options.t3Code }),
    });
    onTestFinished(() => running.close());
    return { running, me: await owner(running.port) };
  };
  const first = await start(options.first);
  const work = join(tempDir("engine-work-"), "work");
  setWork(work, { on: true });
  const code = await ask(first.me, "call", "machine.code.create");
  const address = `ws://127.0.0.1:${first.running.port}`;
  const engineId = first.running.engineId;
  await joinHome(
    work,
    { address, engineId },
    (code.value as { code: string }).code,
    options.name ?? "Spare laptop",
  );
  const machineId = readWork(work).home!.id;
  const made = await command(first.me, "bot.create", {
    name: "Pip",
    job: "Helps.",
    agent: "codex",
  });
  const botId = (made.made as string[])[0]!;
  const copySource = await settle(async () => {
    const bot = (await shellNow(first.me)).bots.find((bot) => bot.id === botId);
    expect(bot).toMatchObject({ status: "ready" });
    return { createdAt: bot!.createdAt, botSequence: bot!.botSequence };
  });
  const task = await command(first.me, "task.create", { botId, title: "Plan" });
  const taskId = (task.made as string[])[0]!;
  await before?.(first.me, taskId, botId, first.running.port);
  await first.running.close();
  if (set !== null) {
    const db = new DatabaseSync(join(engineHome, "record.sqlite"));
    for (const id of [botId, ...(options.there ?? [])])
      db.prepare(`UPDATE bots SET works_on = ?, ${set} WHERE id = ?`).run(machineId, id);
    options.record?.(db);
    db.close();
  }

  const home = await start(set === null ? machineAgent : undefined);
  const connected = (connected: boolean) =>
    settle(async () =>
      expect((await ask(home.me, "read", "machines.list")).value).toMatchObject([{ connected }]),
    );
  /** Runs the machine's `work` until what it returns stops it, as a lost network would. */
  const link = async () => {
    const stop = new AbortController();
    const running = startWork({
      home: work,
      agents: new Map([[options.agent ?? "codex", machineAgent]]),
      env: MACHINE_ENV,
      signal: stop.signal,
    });
    const end = async () => {
      stop.abort();
      await running.done;
    };
    onTestFinished(end);
    await connected(true);
    return end;
  };
  let unlink = await link();
  const drop = async () => {
    await unlink();
    await connected(false);
  };
  const back = async () => void (unlink = await link());
  const send = (text: string) => command(home.me, "message.send", { taskId, text });
  const turns = async () => (await snapshot(home.me, taskId)).turns;
  return Object.assign(home, {
    engineHome,
    work,
    botId,
    copySource,
    taskId,
    machineId,
    atHome,
    send,
    turns,
    clock,
    reply,
    drop,
    back,
    async restart() {
      await home.running.close();
      Object.assign(home, await start());
      const file = join(work, JOINED_FILE);
      const joined = JSON.parse(readFileSync(file, "utf8")) as Frame;
      writeFileSync(
        file,
        JSON.stringify({ ...joined, address: `ws://127.0.0.1:${home.running.port}` }),
      );
    },
  });
}

const MODES = ["read-only", "ask", "auto-edit", "full-access"] as const;
const scripted = (...turns: ScriptStep[][]) =>
  new ScriptedAgent({ turns, capabilities: { canSteer: true, permissionModes: [...MODES] } });

const ACP = {
  agent: OPENCODE,
  version: "1",
  host: { platform: "linux", exists: () => false },
} as const;
const ACP_THERE = { agent: "opencode", subscription: "opencode" };

const CODEX_THERE = {
  canSteer: false,
  canResumeAfterRestart: false,
  permissionModes: [],
  hasSpeedOption: false,
};

/**
 * A stand-in for the home's tool endpoint on loopback: it keeps each body and answers it, but a
 * `tools/call` only once its socket closes when `hold` is set.
 */
async function standInEndpoint(hold = false) {
  const bodies: string[] = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk: Buffer) => (body += chunk.toString()));
    req.on("end", () => {
      bodies.push(body);
      if (hold && body.includes('"tools/call"')) return;
      res.writeHead(200, { "content-type": "application/json" }).end('{"ok":true}');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  onTestFinished(() => {
    server.closeAllConnections();
    return new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const { port } = server.address() as AddressInfo;
  return { bodies, url: `http://127.0.0.1:${port}/mcp` };
}

const FAKE_ENGINE = "00000000-0000-4000-8000-00000000000f";
const OTHER_ENGINE = "00000000-0000-4000-8000-00000000000e";
const SESSION = { id: "00000000-0000-4000-8000-000000000001", token: `${"A".repeat(42)}E` };

/**
 * A machine's `work` with `machineAgent`, linked to something on loopback that welcomes it as its
 * home would and then says what the test says: a home that misbehaves. A tool request is answered
 * 200 and kept.
 */
async function machineAndFakeHome(
  machineAgent: AgentAdapter,
  others: Record<string, AgentAdapter> = {},
  clock?: ReturnType<typeof manualClock>,
  /** Tool requests are kept, not answered, for the test to answer. */
  holdTools = false,
) {
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await new Promise((resolve) => server.once("listening", resolve));
  onTestFinished(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const heard: Payload[] = [];
  /** Every frame's kind, in order. */
  const told: string[] = [];
  const ends: number[] = [];
  let socket: WebSocket | undefined;
  server.on("connection", (each) => {
    socket = each;
    each.on("close", (code) => ends.push(code));
    each.on("message", (data) => {
      const frame = JSON.parse(String(data)) as Frame;
      told.push(String(frame.t));
      if (frame.t === "hello") {
        const welcome = { t: "welcome", protocol: ENGINE_PROTOCOL, engineId: FAKE_ENGINE };
        each.send(JSON.stringify({ ...welcome, scopes: ["work"] }));
      }
      if (frame.t !== "work") return;
      const body = frame.body as Payload;
      heard.push(body);
      if (body.kind === "tool" && !holdTools) {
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
    agents: new Map([["codex", machineAgent], ...Object.entries(others)]),
    env: MACHINE_ENV,
    signal: stop.signal,
    ...(clock && { clock }),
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
  return { work, heard, told, ends, say, open, call, socket: () => socket! };
}

/**
 * What a confirmed Leave and then a Join leave in the machine's home, with no watcher to see
 * either: the home it left marked leaving, then another home kept in its place.
 */
function leaveThenJoin(
  work: string,
  address = "ws://127.0.0.1:1",
  id = "00000000-0000-4000-8000-000000000002",
) {
  const file = join(work, JOINED_FILE);
  const kept = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
  writeFileSync(file, JSON.stringify({ ...kept, leaving: true }), { mode: 0o600 });
  const other = { address, engineId: OTHER_ENGINE, ...SESSION, id };
  writeFileSync(file, JSON.stringify(other), { mode: 0o600 });
}

/** A request to a session's proxy on the machine, as its program makes one: its status. */
function proxyCall(
  server: NonNullable<OpenSessionInput["toolServer"]>,
  method = "tools/call",
): Promise<number> {
  const url = new URL(server.url);
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: url.hostname,
        port: url.port,
        path: url.pathname,
        method: "POST",
        headers: { authorization: `Bearer ${server.bearerToken}`, host: url.host },
      },
      (response) => {
        response.resume();
        resolve(response.statusCode!);
      },
    );
    req.on("error", reject);
    req.end(JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: {} }));
    onTestFinished(() => void req.destroy());
  });
}

/** Pip and Ada, each with a finished task; with `adaThere`, Ada works on Pip's machine too, run by it. */
async function withWork(
  agent: ScriptedAgent,
  local = false,
  adaThere?: AgentAdapter,
  record?: (db: DatabaseSync) => void,
) {
  let other = "";
  let own = "";
  const there: string[] = [];
  const machine: AgentAdapter =
    adaThere === undefined
      ? agent
      : {
          kind: "scripted",
          capabilities: () => agent.capabilities(),
          look: async () => ({ found: true, signedIn: true }),
          openSession: (input) =>
            (input.cwd.endsWith(there[0]!) ? adaThere : agent).openSession(input),
        };
  const setUp = async (me: Peer, _: string, botId: string) => {
    const made = await command(me, "bot.create", {
      name: "Ada",
      job: "Tracks shipments.",
      agent: "codex",
    });
    const ada = (made.made as string[])[0]!;
    if (adaThere) there.push(ada);
    const finish = async (id: string, title: string) => {
      const task = await command(me, "task.create", { botId: id, title });
      const taskId = (task.made as string[])[0]!;
      expect(await command(me, "message.send", { taskId, text: "Report." })).toMatchObject({
        ok: true,
      });
      await settle(async () =>
        expect((await snapshot(me, taskId)).turns).toMatchObject([{ status: "finished" }]),
      );
      return taskId;
    };
    own = await finish(botId, "Own report");
    other = await finish(ada, "Shipment report");
    for (const [scope, text] of [
      ["personal", "Prefers jasmine tea."],
      ["bot", "Keep notes short."],
    ]) {
      expect(
        (await ask(me, "call", "bot.memory.add", { botId, scope, text })).refused,
      ).toBeUndefined();
    }
  };
  const at = await machineAndHome(machine, local ? null : undefined, setUp, {
    there,
    ...(record && { record }),
  });
  return { ...at, own, other };
}

async function reading(
  local = false,
  adaThere?: AgentAdapter,
  record?: (db: DatabaseSync) => void,
) {
  const agent = scripted(
    [{ type: "ask", id: "q1", kind: "question", prompt: "Ready?" }],
    [{ type: "ask", id: "q2", kind: "question", prompt: "Done?" }],
  );
  const at = await withWork(agent, local, adaThere, record);
  await command(at.me, "message.send", {
    taskId: at.taskId,
    text: "Report.",
    links: [at.own, at.other],
  });
  await settle(() => expect(agent.started).toHaveLength(1));
  return { ...at, agent, ...(await toolClient(agent)) };
}

async function toolClient(agent: ScriptedAgent) {
  const session = agent.opened.at(-1)!;
  const server = session.toolServer!;
  const client = new Client({ name: "test", version: "1" });
  const headers = { Authorization: `Bearer ${server.bearerToken}` };
  await client.connect(
    new StreamableHTTPClientTransport(new URL(server.url), { requestInit: { headers } }),
  );
  onTestFinished(() => client.close());
  const turn = agent.started.at(-1)!;
  const call = async (name: string, args: Frame = {}) => {
    const ticket = server.ticket!(turn.turnId, `item-${++ids}`);
    const result = await client.callTool({
      name,
      arguments: args,
      _meta: { [ENGINE_TICKET]: ticket },
    });
    return {
      error: result.isError === true,
      started: (result.content as { uri?: string }[])[1]?.uri?.split("/").at(-1),
      text: (result.content as { text: string }[])[0]!.text,
    };
  };
  return { instructions: session.instructions, turn, call, client };
}

// Each starts two engines, one twice, and links them.
describe("a turn on the machine a bot works on", { timeout: 60_000 }, () => {
  it("#7490: a bot on another machine gets its own notes and the app guide without a shell", async () => {
    const { instructions, call } = await reading();
    expect(instructions).toContain("Keep notes short.");
    expect(instructions).toContain("list_apps with making:true");
    expect(instructions).toContain("Skip shell commands");
    expect(await call("list_apps", { making: true })).toMatchObject({
      error: false,
      text: expect.stringContaining("How to write an app"),
    });
  });

  it("#2531: a session on another machine gets its bot's memory without the personal profile", async () => {
    const { instructions } = await reading();
    expect(instructions).toContain("Keep notes short.");
    expect(instructions).not.toContain("Prefers jasmine tea.");
  });

  it("#2531: a turn on another machine can change bot and task memory but cannot touch personal memory", async () => {
    const { call, engineHome } = await reading();
    const profile = join(engineHome, "profile", "USER.md");
    const before = readFileSync(profile, "utf8");
    for (const scope of ["bot", "task"]) {
      expect(await call("remember", { scope, text: "Use a table." })).toMatchObject({
        error: false,
      });
    }
    const scope = "personal";
    const item = "Prefers jasmine tea.";
    const text = "Prefers coffee.";
    for (const result of [
      await call("remember", { scope, text }),
      await call("replace_memory", { scope, item, text }),
      await call("forget", { scope, item }),
    ]) {
      expect.soft(result).toMatchObject({ error: true });
    }
    expect(readFileSync(profile, "utf8")).toBe(before);
  });

  it("#2531: start_brief on another machine lists and counts only the bot's own work", async () => {
    const { call } = await reading();
    const brief = await call("start_brief");
    expect(brief.text).toContain("Own report");
    expect(brief.text).not.toContain("Shipment report");
    expect(brief.text).toContain('"overnight_total": 1');
  });

  it("#2531: a scheduled brief on another machine gets only the bot's own work", async () => {
    const agent = scripted([{ type: "say", pieces: ["Done."] }]);
    const { me, botId, clock } = await withWork(agent);
    const made = await command(me, "checkin.create", {
      botId,
      name: "Morning brief",
      text: "Write my brief.",
      target: "new-task",
      schedule: { kind: "once", at: clock.now() + 5_000 },
      purpose: "brief",
      reads: [{ kind: "overnight" }],
      deliver: { chat: true, phone: false },
    });
    expect(made).toMatchObject({ ok: true });
    clock.advance(5_000);
    await settle(() => expect(agent.started).toHaveLength(1));
    const brief = agent.started[0]!.context;
    expect(brief).toContain("Own report");
    expect(brief).not.toContain("Shipment report");
    expect(brief).toContain('"overnight_total": 1');
  });

  it("#2531: instructions and later notes on another machine name reachable bots without their jobs", async () => {
    const agent = scripted(
      [{ type: "say", pieces: ["One."] }],
      [{ type: "say", pieces: ["Two."] }],
    );
    const at = await withWork(agent, false, scripted());
    await at.send("Hello.");
    await settle(async () => expect(await at.turns()).toMatchObject([{ status: "finished" }]));
    const instructions = agent.opened[0]!.instructions;
    expect(instructions).toContain("Ada");
    expect.soft(instructions).not.toContain("Tracks shipments.");
    await command(at.me, "bot.create", { name: "Otto", job: "Plans routes.", agent: "codex" });
    const fern = await command(at.me, "bot.create", {
      name: "Fern",
      job: "Checks dates.",
      agent: "codex",
    });
    expect(
      await command(at.me, "bot.relocate", {
        botId: (fern.made as string[])[0]!,
        worksOn: at.machineId,
        subscription: "codex",
      }),
    ).toMatchObject({ ok: true });
    await at.send("Again.");
    await settle(() => expect(agent.started).toHaveLength(2));
    const note = agent.started[1]!.context;
    expect(note).toContain("Fern");
    expect(note).not.toContain("Checks dates.");
    expect(note).not.toContain("Otto");
    expect(note).not.toContain("Plans routes.");
  });

  it("#2531: a linked task of another bot gives a remote turn neither its name nor its messages", async () => {
    const { call, turn, own, other } = await reading();
    expect((await call("read_task", { task_id: own })).text).toContain("Own report");
    expect.soft(await call("read_task", { task_id: other })).toMatchObject({ error: true });
    expect(turn.links).toEqual([{ taskId: own, name: "Own report" }]);
  });

  it("#4483: a remote bot can't message a bot at home, which starts nothing", async () => {
    const { call, me, other, instructions } = await reading();
    const ada = await botNow(me, "Ada");
    expect(instructions).not.toContain("Ada");
    const tasks = async () => (await shellNow(me)).tasks.filter((task) => task.botId === ada.id);
    const before = await tasks();
    expect(await call("message_bot", { bot: "Ada", message: "Your profile?" })).toEqual({
      error: true,
      started: undefined,
      text: "You can only message bots on the computer you work on.",
    });
    expect((await call("message_task", { task_id: other, message: "Details?" })).error).toBe(true);
    expect((await call("list_tasks")).text).not.toContain(other);
    expect(await tasks()).toEqual(before);
  });

  it("#2531 #4483: a remote bot can finish reading a long message_bot reply from a bot on its own computer, without reading the other task", async () => {
    const long = "A".repeat(9000) + "End.";
    const ada = new ScriptedAgent({ turns: [[{ type: "say", pieces: [long] }]] });
    const { call, client, taskId, own, me, agent, turn, botId } = await reading(false, ada);
    await command(me, "bot.update", { botId, permissions: "full" });
    const tools = (await client.listTools()).tools;
    expect
      .soft(tools.find((tool) => tool.name === "message_bot")?.description)
      .not.toContain("read_task reads it");
    const sent = await call("message_bot", { bot: "Ada", message: "Details?", wait: true });
    expect(sent.error).toBe(false);
    expect(sent.text).not.toContain("End.");
    const message_id = /message_id "([^"]+)"/.exec(sent.text)?.[1];
    expect(message_id).toBeTruthy();
    const read = await call("read_task", { message_id });
    expect(JSON.parse(read.text)).toMatchObject({ id: taskId, messages: [{ text: long }] });
    expect(sent.started).toBeTruthy();
    expect((await call("read_task", { task_id: sent.started })).error).toBe(true);
    expect((await call("read_task", { task_id: own, message_id })).error).toBe(true);

    const later = await call("message_bot", { bot: "Ada", message: "More?" });
    expect(later.error).toBe(false);
    await command(me, "request.answer", {
      turnId: turn.turnId,
      requestId: "q1",
      answer: { text: "Yes." },
    });
    await settle(() => expect(agent.started).toHaveLength(2));
    const returned = /message_id "([^"]+)"/.exec(agent.started[1]!.context ?? "")?.[1];
    expect(returned).toBeTruthy();
    const next = await toolClient(agent);
    const full = await next.call("read_task", { message_id: returned });
    expect(JSON.parse(full.text)).toMatchObject({ id: taskId, messages: [{ text: long }] });
    expect((await next.call("read_task", { message_id })).error).toBe(true);
  });

  it("#6331: a bot on another computer that finishes with nothing said: the call says no reply, waited for or not", async () => {
    const asks = (wait: boolean): ScriptStep => ({
      ...{ type: "tool", id: `ask-${wait}`, tool: "message_bot" },
      input: { bot: "Ada", message: "Details?", wait },
    });
    const at = await withWork(
      scripted([asks(true), asks(false)]),
      false,
      new ScriptedAgent({ turns: [[], []] }),
    );
    await command(at.me, "bot.update", { botId: at.botId, permissions: "full" });
    await at.send("Ask Ada.");
    await settle(async () => {
      const { items } = await snapshot(at.me, at.taskId);
      expect(items).toHaveLength(2);
      for (const item of items)
        expect(item).toMatchObject({
          ...{ engineTool: "message_bot", status: "completed" },
          ...{ targetState: "open", targetEnd: "no-reply" },
        });
    });
  });

  it("#4324: the full text of another bot's long answer counts by the words of the run that gave it", async () => {
    const long = "A".repeat(9000) + "End.";
    const ada = new ScriptedAgent({ turns: [[{ type: "say", pieces: [long] }]] });
    // As if someone who may only send messages had spoken there: the record is the engine's alone
    // while it runs.
    const { call, me, botId } = await reading(false, ada, (db) =>
      db.exec(`CREATE TRIGGER visitor AFTER INSERT ON messages WHEN NEW.text = 'Details?'
        BEGIN UPDATE messages SET allowed = 'operate' WHERE id = NEW.id; END`),
    );
    await command(me, "bot.update", { botId, permissions: "full" });
    expect((await call("rename_bot", { name: "Rex" })).error).toBe(false);
    const sent = await call("message_bot", { bot: "Ada", message: "Details?", wait: true });
    const message_id = /message_id "([^"]+)"/.exec(sent.text)?.[1];
    expect((await call("read_task", { message_id })).text).toContain("End.");
    expect(await call("rename_bot", { name: "Otto" })).toMatchObject({
      error: true,
      text: expect.stringContaining("Someone whose words you were given"),
    });
  });

  it("#2531: a remote session has no tools for accounts connected at home", async () => {
    const { client } = await reading();
    const names = (await client.listTools()).tools.map((tool) => tool.name);
    expect(names).toContain("message_bot");
    expect(names).not.toContain("read_calendar");
    expect(names).not.toContain("read_gmail");
    expect(names).not.toContain("save_gmail_draft");
  });

  it("#2531: a remote session has no tools for this engine's subscriptions, and no tool names them", async () => {
    const { client } = await reading();
    const tools = (await client.listTools()).tools;
    const names = tools.map((tool) => tool.name);
    expect(names).toContain("set_bot_model");
    expect(names).not.toContain("list_subscriptions");
    expect(names).not.toContain("refresh_models");
    expect(names).not.toContain("add_subscription");
    expect(names).not.toContain("check_bot");
    expect(JSON.stringify(tools)).not.toMatch(
      /list_subscriptions|refresh_models|add_subscription|check_bot/,
    );
  });

  it("#4127: a remote session can't open a sign-in on this engine's computer, and isn't told of it", async () => {
    const { client, instructions } = await reading();
    const tools = (await client.listTools()).tools;
    expect(tools.map((tool) => tool.name)).toContain("set_bot_model");
    expect(JSON.stringify(tools)).not.toContain("sign_in_agent");
    expect(instructions).not.toContain("sign_in_agent");
  });

  it("#3873: a remote session can't change this computer's own settings or its bot's access, and isn't told of the tools", async () => {
    const { client, instructions } = await reading();
    const tools = (await client.listTools()).tools;
    for (const { name } of [
      ...SETTING_CHANGE_TOOLS,
      ...ACCESS_TOOLS,
      ...DEVICE_TOOLS,
      inviteSomeone,
      ...UPDATE_TOOLS,
      installAgent,
      removeOwnSkill,
    ]) {
      expect(JSON.stringify(tools), name).not.toContain(name);
      expect(instructions, name).not.toContain(name);
    }
  });

  it("#2531: a remote set_bot_model naming another bot is refused, and that bot keeps its model", async () => {
    const { call, me } = await reading();
    const ada = await botNow(me, "Ada");
    expect(await command(me, "bot.update", { botId: ada.id, model: "gpt-x" })).toMatchObject({
      ok: true,
    });
    for (const bot of ["Ada", ada.id, "Nobody"]) {
      expect(await call("set_bot_model", { bot, subscription: "codex", model: "default" })).toEqual(
        { error: true, text: "On another computer, a bot can change only its own model." },
      );
    }
    await settle(async () => expect((await botNow(me, "Ada")).model).toBe("gpt-x"));
  });

  it("#2531: a remote set_bot_model still changes the bot's own model", async () => {
    const { call, me, botId } = await reading();
    const set = { botId, model: "gpt-x", permissions: "full" };
    expect(await command(me, "bot.update", set)).toMatchObject({ ok: true });
    expect(await call("set_bot_model", { subscription: "codex", model: "default" })).toMatchObject({
      error: false,
      text: "Pip now uses the model Codex picks.",
    });
    expect(
      await call("set_bot_model", { bot: "Pip", subscription: "codex", model: "default" }),
    ).toMatchObject({ error: false, text: "Pip already runs on that: nothing changed." });
  });

  it("#2531: at home a bot keeps list_subscriptions, refresh_models and set_bot_model for another bot", async () => {
    const { call, me, client, instructions, botId } = await reading(true);
    expect(instructions).toContain(TOOLS_RULES);
    const tools = (await client.listTools()).tools;
    expect(tools.map((tool) => tool.name)).toEqual(
      expect.arrayContaining(["list_subscriptions", "set_bot_model", "refresh_models"]),
    );
    expect(tools.find((tool) => tool.name === "set_bot_model")?.description).toContain(
      "list_subscriptions",
    );
    const ada = await botNow(me, "Ada");
    expect(await command(me, "bot.update", { botId: ada.id, model: "gpt-x" })).toMatchObject({
      ok: true,
    });
    expect(await command(me, "bot.update", { botId, permissions: "full" })).toMatchObject({
      ok: true,
    });
    expect(
      (await call("set_bot_model", { bot: "Ada", subscription: "codex", model: "default" })).text,
    ).toMatch(/^Ada now uses the model Codex picks\./);
  });

  it("#2531: at home a bot keeps the profile, other bots' jobs, linked tasks and their work in briefs", async () => {
    const { instructions, call, other, client } = await reading(true);
    const tools = (await client.listTools()).tools;
    expect(tools.map((tool) => tool.name)).toEqual(
      expect.arrayContaining(["read_calendar", "send_file"]),
    );
    expect(
      tools.find((tool) => tool.name === "remember")?.inputSchema.properties?.scope,
    ).toMatchObject({ enum: ["personal", "bot", "task"] });
    expect(instructions).toContain("Prefers jasmine tea.");
    expect(instructions).toContain("Tracks shipments.");
    expect(await call("remember", { scope: "personal", text: "Prefers coffee." })).toMatchObject({
      error: false,
    });
    expect((await call("read_task", { task_id: other })).text).toContain("Shipment report");
    expect((await call("start_brief")).text).toContain("Shipment report");
  });

  it("#6247: a models check crossing the first sign-in report can't answer a later copy", async () => {
    const at = await machineAndHome(scripted());
    await at.drop();
    const machine = await connect(at.running.port);
    machine.send({
      t: "hello",
      protocol: ENGINE_PROTOCOL,
      credential: readWork(at.work).home!.token,
    });
    expect(await machine.next()).toMatchObject({ t: "welcome" });
    const agents = { codex: scripted().capabilities() };
    const says = (codex?: string) =>
      machine.send({
        t: "work",
        body: { kind: "agents", agents, ...(codex && { signIns: { codex } }) },
      });
    const looks = async () => {
      machine.send({ t: "ping" });
      const frame = await until(machine, (frame) => frame.t === "work" || frame.t === "pong");
      if (frame.t === "pong") return false;
      expect(frame.body).toMatchObject({ kind: "look" });
      await until(machine, (frame) => frame.t === "pong");
      return true;
    };
    says();
    await looks();
    const models = at.me.call("machine.models", { machineId: at.machineId, look: true });
    await shellNow(at.me);
    const busy = await looks();
    says("ready");
    expect(await models).toMatchObject({ ok: true });
    at.me.send({
      t: "command",
      id: "copy",
      kind: "bot.duplicate",
      payload: {
        botId: at.botId,
        worksOn: at.machineId,
        name: "Twin",
        copySource: at.copySource,
      },
    });
    await shellNow(at.me);
    expect(await looks()).toBe(true);
    // A busy machine ignores a second request and returns its earlier result.
    says(busy ? "ready" : "not-signed-in");
    expect(await until(at.me, (frame) => frame.id === "copy")).toMatchObject({
      ok: false,
      reason: expect.stringContaining("can't run"),
    });
    expect(await botNow(at.me, "Twin")).toBeUndefined();
  });

  it("#6247: a second copy checks the sign-in after an earlier check finishes", async () => {
    const ready = { found: true, signedIn: true } as const;
    const agent = Object.assign(scripted(), {
      look: async (): Promise<{ found: true; signedIn: boolean }> => ready,
    });
    const at = await machineAndHome(agent);
    await settle(async () => {
      expect((await shellNow(at.me)).machines).toMatchObject([{ agents: [{ state: "ready" }] }]);
    });
    const asked = Promise.withResolvers<void>();
    const reply = Promise.withResolvers<typeof ready>();
    agent.look = () => (asked.resolve(), reply.promise);
    const copy = (id: string) =>
      at.me.send({
        t: "command",
        id,
        kind: "bot.duplicate",
        payload: {
          botId: at.botId,
          worksOn: at.machineId,
          name: id,
          copySource: at.copySource,
        },
      });
    copy("First");
    await asked.promise;
    agent.look = async () => ({ found: true, signedIn: false });
    copy("Second");
    await shellNow(at.me);
    reply.resolve(ready);
    const results = [];
    for (let n = 0; n < 2; n++) results.push(await until(at.me, (frame) => frame.t === "result"));
    expect(results).toContainEqual(expect.objectContaining({ id: "First", ok: true }));
    expect(results).toContainEqual(expect.objectContaining({ id: "Second", ok: false }));
    expect(await botNow(at.me, "Second")).toBeUndefined();
  });

  it("#6247: a computer that stops answering can't make a copy under its last sign-in", async () => {
    const ready = { found: true, signedIn: true } as const;
    const agent = Object.assign(scripted(), { look: async () => ready });
    const at = await machineAndHome(agent);
    await settle(async () => {
      expect((await shellNow(at.me)).machines).toMatchObject([{ agents: [{ state: "ready" }] }]);
    });
    const asked = Promise.withResolvers<void>();
    const reply = Promise.withResolvers<typeof ready>();
    agent.look = () => (asked.resolve(), reply.promise);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const copy = command(at.me, "bot.duplicate", {
        botId: at.botId,
        copySource: at.copySource,
        worksOn: at.machineId,
        name: "Twin",
      });
      await asked.promise;
      vi.advanceTimersByTime(LOOK_DEADLINE_MS);
      expect(await copy).toMatchObject({ ok: false, reason: expect.stringContaining("can't run") });
    } finally {
      vi.useRealTimers();
      reply.resolve(ready);
    }
    expect(await botNow(at.me, "Twin")).toBeUndefined();
  });

  for (const route of ["there", "at home and moved"] as const) {
    it(`#6247: a copy made ${route} has a fresh folder even after a purge`, async () => {
      const agent = Object.assign(scripted([], []), {
        look: async () => ({ found: true, signedIn: true }) as const,
      });
      const at = await machineAndHome(agent);
      await settle(async () => {
        expect((await shellNow(at.me)).machines).toMatchObject([{ agents: [{ state: "ready" }] }]);
      });
      const copy = async (local = false) => {
        const result = await command(at.me, "bot.duplicate", {
          botId: at.botId,
          copySource: at.copySource,
          name: "Twin",
          worksOn: local ? null : at.machineId,
        });
        expect(result).toMatchObject({ ok: true });
        const id = (result.made as string[])[0]!;
        await settle(async () =>
          expect(await botNow(at.me, "Twin")).toMatchObject({
            id,
            status: "ready",
          }),
        );
        if (local) {
          const move = { botId: id, worksOn: at.machineId, subscription: "codex" };
          expect(await command(at.me, "bot.relocate", move)).toMatchObject({ ok: true });
        }
        expect(await botNow(at.me, "Twin")).toMatchObject({ worksOn: at.machineId });
        const main = (await shellNow(at.me)).tasks.find(
          (task) => task.botId === id && task.isMain,
        )!;
        expect(
          await command(at.me, "message.send", { taskId: main.id, text: "Hello" }),
        ).toMatchObject({ ok: true });
        await settle(async () =>
          expect((await snapshot(at.me, main.id)).turns).toMatchObject([{ status: "finished" }]),
        );
        return id;
      };
      const botId = await copy();
      writeFileSync(join(agent.opened[0]!.cwd, "previous.txt"), "A previous bot's note.");
      expect(await command(at.me, "bot.remove", { botId })).toMatchObject({ ok: true });
      await settle(async () =>
        expect(await botNow(at.me, "Twin")).toMatchObject({ status: "removed" }),
      );
      expect(await command(at.me, "bot.purge", { botId })).toMatchObject({ ok: true });
      await settle(async () => expect(await botNow(at.me, "Twin")).toBeUndefined());
      if (route === "at home and moved") {
        await ask(at.me, "call", "agents.look");
        const back = { botId: at.botId, worksOn: null, subscription: "codex" };
        expect(await command(at.me, "bot.relocate", back)).toMatchObject({ ok: true });
      }
      await copy(route === "at home and moved");
      expect(agent.opened).toHaveLength(2);
      expect(readdirSync(agent.opened[1]!.cwd)).not.toContain("previous.txt");
      expect(at.atHome).toEqual([]);
    });
  }
  it("#2531: a remote turn has no make_bot, so it can't make a bot that works at home for it", async () => {
    const agent = scripted([{ type: "ask", id: "q1", kind: "question", prompt: "Ready?" }]);
    const at = await machineAndHome(agent);
    const main = (await shellNow(at.me)).tasks.find(
      (task) => task.botId === at.botId && task.isMain,
    )!;
    await command(at.me, "message.send", { taskId: main.id, text: "Make me a bot for my files." });
    await settle(() => expect(agent.started).toHaveLength(1));
    const { client, call } = await toolClient(agent);
    expect((await client.listTools()).tools.map((tool) => tool.name)).not.toContain("make_bot");
    expect((await call("make_bot", { name: "Scout", job: "Reads files." })).error).toBe(true);
    expect((await shellNow(at.me)).bots.map((bot) => bot.name)).toEqual(["Pip"]);
  });

  it("#2531: a brief published at home reaches the bot there without the Sources naming another bot's task", async () => {
    // Each session asks, then says: the test answers when it is done with the turn.
    const first = scripted([
      { type: "ask", id: "go", kind: "question", prompt: "Go on?" },
      { type: "say", pieces: ["Done."] },
    ]);
    const agent = scripted([{ type: "ask", id: "q1", kind: "question", prompt: "Ready?" }]);
    const row = "One shipment went out overnight.";
    const secret = "Secret shipment to Lisbon";
    const answer = async (me: Peer, taskId: string) => {
      const turnId = first.started.at(-1)!.turnId;
      await command(me, "request.answer", { turnId, requestId: "go", answer: { text: "Yes." } });
      await settle(async () =>
        expect((await snapshot(me, taskId)).turns).toMatchObject([{ status: "finished" }]),
      );
    };
    const at = await machineAndHome(
      agent,
      undefined,
      async (me, taskId) => {
        const made = await command(me, "bot.create", {
          name: "Ada",
          job: "Tracks shipments.",
          agent: "codex",
        });
        const ada = (made.made as string[])[0]!;
        const task = await command(me, "task.create", { botId: ada, title: secret });
        const adaTask = (task.made as string[])[0]!;
        await command(me, "message.send", { taskId: adaTask, text: "Report." });
        await settle(() => expect(first.started).toHaveLength(1));
        await answer(me, adaTask);
        await command(me, "message.send", { taskId, text: "Brief me." });
        await settle(() => expect(first.started).toHaveLength(2));
        const { call } = await toolClient(first);
        expect((await call("start_brief")).text).toContain(secret);
        const overnight = [{ text: row, sources: [{ kind: "task", id: adaTask }] }];
        expect(
          await call("publish_brief", { title: "Morning", needs_you: [], today: [], overnight }),
        ).toMatchObject({ error: false });
        await answer(me, taskId);
      },
      { first },
    );
    const brief = (await snapshot(at.me, at.taskId)).messages.find((message) =>
      String(message.text).includes(row),
    );
    expect(brief?.text).toContain(`Ada's task “${secret}”`);
    await at.send("What did my brief say?");
    await settle(() => expect(agent.started).toHaveLength(1));
    expect(agent.prompts[0]).toContain(row);
    expect(agent.prompts[0]).not.toContain(secret);
    const read = await (await toolClient(agent)).call("read_task");
    expect(read.text).toContain(row);
    expect(read.text).not.toContain(secret);
  });

  it("#2531: a remote session is told only of the tools it has there", async () => {
    const { instructions } = await reading();
    expect(instructions).toContain("set_bot_model");
    expect(instructions).toContain("remember saves something to your own memory (bot)");
    for (const words of [
      "make_bot",
      "list_subscriptions",
      "refresh_models",
      "add_subscription",
      "the person's profile",
      "remember it as personal",
      "computer tool",
    ]) {
      expect.soft(instructions).not.toContain(words);
    }
  });

  it("#2531: a remote session has send_file where that computer offers its files, and is told of it", async () => {
    const { client, instructions } = await reading();
    const names = (await client.listTools()).tools.map((tool) => tool.name);
    expect(names).toEqual(expect.arrayContaining(["render_page", "send_file"]));
    expect(instructions).toContain("handed with send_file");
  });

  it("#2531: a remote session's memory tools offer only its own memory and this task's notes, never the person's profile", async () => {
    const { client } = await reading();
    const tools = (await client.listTools()).tools.filter((tool) =>
      ["remember", "forget", "replace_memory"].includes(tool.name),
    );
    expect(tools).toHaveLength(3);
    for (const tool of tools) {
      expect.soft(tool.inputSchema.properties?.scope).toMatchObject({ enum: ["bot", "task"] });
      expect.soft(JSON.stringify(tool)).not.toMatch(/personal|profile/);
    }
  });

  it("#2531: a remote session has no computer tool, though this engine has one", async () => {
    const computerHost: ComputerHost = {
      perform: () => Promise.reject(new Error("Not used here.")),
      close() {},
    };
    const agent = scripted([{ type: "ask", id: "q1", kind: "question", prompt: "Ready?" }]);
    const at = await machineAndHome(agent, undefined, undefined, { computerHost });
    await at.send("Hello.");
    await settle(() => expect(agent.started).toHaveLength(1));
    const { client } = await toolClient(agent);
    const names = (await client.listTools()).tools.map((tool) => tool.name);
    expect(names).toContain("message_bot");
    expect(names).not.toContain("computer");
  });

  it("#2531: a remote set_bot_model takes only an agent's own subscription, never one named at home", async () => {
    const { call, me } = await reading();
    const home = realpathSync(tempDir("codex-work-"));
    const added = await command(me, "subscription.add", { agent: "codex", name: "Work", home });
    const work = (added.made as string[])[0]!;
    expect(work).not.toBe("codex");
    expect(await call("set_bot_model", { subscription: work, model: "default" })).toEqual({
      error: true,
      text: "On another computer, a bot runs only on an agent's own subscription, named by that agent's id, such as claude or codex.",
    });
    expect((await botNow(me, "Pip")).subscription).toBe("codex");
  });

  it("#4320: a bot that works there asks here before each use of a tool it is set to ask about", async () => {
    const opened: OpenSessionInput[] = [];
    const input = { handoff: "background", message: "Water the beds." };
    const program = scripted([{ type: "tool", id: "t1", tool: "start_task", input }]);
    const agent: AgentAdapter = {
      kind: "scripted",
      capabilities: () => program.capabilities(),
      openSession: (given) => (opened.push(given), program.openSession(given)),
    };
    const at = await machineAndHome(agent);
    const askFirst = ["mcp__clawtrate__start_task"];
    await command(at.me, "bot.update", { botId: at.botId, askFirst });
    await at.send("Plan the beds.");
    const card = await settle(async () => {
      const { requests } = await snapshot(at.me, at.taskId);
      expect(requests).toMatchObject([{ status: "open", ruleAsked: true }]);
      return requests[0]!;
    });
    const [turn] = await at.turns();
    const answer = { optionId: "decline" };
    await command(at.me, "request.answer", { turnId: turn!.id, requestId: card.id, answer });
    await settle(async () => expect(await at.turns()).toMatchObject([{ status: "finished" }]));
    expect((await snapshot(at.me, at.taskId)).items).toMatchObject([{ status: "failed" }]);
    expect(opened[0]?.askFirst).toEqual(askFirst);
  });

  it("#4320: a bot that works there is told only of the tools it has there", async () => {
    const agent = scripted(...Array.from({ length: 2 }, (): ScriptStep[] => []));
    const own = (...tools: string[]) => tools.map((tool) => `mcp__clawtrate__${tool}`);
    const t3 = own("send_to_t3_thread", "start_t3_thread");
    // Its list from here, where it had them all.
    const list = [...own("make_bot", "message_bot", "send_file"), ...t3];
    const at = await machineAndHome(agent, undefined, undefined, { record: listed(list) });
    const { canAsk } = (await botNow(at.me, "Pip")) as { canAsk?: { without?: string[] } };
    const without = own(...canAsk!.without!);
    expect(list.filter((tool) => !without.includes(tool))).toEqual(own("message_bot", "send_file"));
    const started = async (askFirst: string[], count: number) => {
      expect(await command(at.me, "bot.update", { botId: at.botId, askFirst })).toMatchObject({
        ok: true,
      });
      await at.send("Hello.");
      await settle(async () =>
        expect((await at.turns()).filter((turn) => turn.status === "finished")).toHaveLength(count),
      );
      return agent.opened.at(-1)!.instructions;
    };
    const some = await started(list, 1);
    expect(some).toContain(
      "The person is asked before each use of message_bot and send_file: if they say no",
    );
    expect(await started(own("make_bot"), 2)).not.toContain("before each use of");
  });

  it("#4320: a bot that works there can't send to T3 Code or start a thread, also with both on its list: nobody is asked", async () => {
    const calls = [
      { tool: "send_to_t3_thread", input: { thread: "thread-a", message: "Hi." } },
      { tool: "start_t3_thread", input: { project: "/work/site", message: "Hi." } },
    ];
    const at = await machineAndHome(
      scripted(calls.map((each, n) => ({ type: "tool" as const, id: `t${n}`, ...each }))),
      undefined,
      undefined,
      { record: listed(calls.map(({ tool }) => `mcp__clawtrate__${tool}`)) },
    );
    expect(
      await command(at.me, "bot.update", { botId: at.botId, permissions: "ask" }),
    ).toMatchObject({ ok: true });
    await at.send("Tell T3 Code.");
    await settle(async () => expect(await at.turns()).toMatchObject([{ status: "finished" }]));
    const { items, requests } = await snapshot(at.me, at.taskId);
    expect(items).toMatchObject([{ status: "failed" }, { status: "failed" }]);
    expect(requests).toEqual([]);
  });

  it("#9096: a bot that works there says why it can't turn T3 Code on, with no card and nothing looked for", async () => {
    const find = vi.fn(async () => undefined);
    const call = { type: "tool" as const, id: "on", tool: "set_t3_code", input: { on: true } };
    const at = await machineAndHome(scripted([{ ...call, tell: true }]), undefined, undefined, {
      t3Code: { find, env: {} },
    });
    await at.send("enable t3code use");
    await settle(async () => expect(await at.turns()).toMatchObject([{ status: "finished" }]));
    const { messages, requests } = await snapshot(at.me, at.taskId);
    expect(requests).toEqual([]);
    expect(find).not.toHaveBeenCalled();
    expect(messages.at(-1)!.text).toMatch(
      /^This bot works on another computer, and only bots on .+ can use T3 Code, so ask one of those\.\nTell the person this, and call no T3 Code tool again in this run\.$/,
    );
  });

  it("#4320: a bot whose computer has a Clawtrate too old to ask before a connected tool doesn't run, and says to update it there", async () => {
    const claude = "agent = 'claude', subscription = 'claude', subscription_chosen = 1";
    const at = await machineAndHome(scripted([]), claude, undefined, {
      record: listed(["mcp__mail__send"]),
    });
    expect(await botNow(at.me, "Pip")).toMatchObject({
      canAsk: { connected: "needs-update-there" },
    });
    await at.send("Hello.");
    await settle(async () =>
      expect(await at.turns()).toMatchObject([
        {
          status: "failed",
          failureChoice: "rules",
          failureMessage: updateThereLine("Spare laptop", ["asking before using mail's send"]),
        },
      ]),
    );
  });

  it("#4320: how well what a bot asks about first holds goes by the computer it works on, and isn't known while that is away", async () => {
    const mail = "mcp__mail__send";
    const message = "mcp__clawtrate__message_bot";
    const at = await machineAndHome(
      new ScriptedAgent({
        turns: [],
        capabilities: {
          permissionModes: [...MODES],
          askFirst: true,
          asksShellAndWeb: true,
          asksEveryTime: true,
        },
      }),
      "agent = 'claude', subscription = 'claude', subscription_chosen = 1",
      undefined,
      { record: listed([mail, "shell", message]), agent: "claude" },
    );
    const files = { deny: [], writeOnly: ["notes.md"] };
    expect(await command(at.me, "bot.update", { botId: at.botId, rules: files })).toMatchObject({
      ok: true,
    });
    const said = async () => ((await botNow(at.me, "Pip")) as { askStatus?: unknown }).askStatus;
    const all = (status: string) => ({ [mail]: status, shell: status, [message]: status });
    expect(await said()).toEqual(all("enforced"));
    await at.drop();
    expect(await said()).toEqual(all("unknown"));
    await at.back();
    await settle(async () => expect(await said()).toEqual(all("enforced")));
  });

  it.each([
    ["any tool", {}, "everything on Pip's list", ["connected", "shell", "web"]],
    [
      "commands and the web",
      { askFirst: true as const },
      "running programs and using the web",
      ["shell", "web"],
    ],
  ])(
    "#2531: a bot isn't moved to a computer whose Clawtrate is too old to ask first about %s on its list, and the refusal names it",
    async (_, able, what, tooOldToAsk) => {
      const agent = Object.assign(
        new ScriptedAgent({ turns: [], capabilities: { permissionModes: [...MODES], ...able } }),
        { look: async () => ({ found: true, signedIn: true }) as const },
      );
      const at = await machineAndHome(
        agent,
        "works_on = NULL, subscription_chosen = 1",
        undefined,
        {
          record: listed(["shell", "web", "mcp__mail__send"]),
          agent: "claude",
        },
      );
      const move = () =>
        command(at.me, "bot.relocate", {
          botId: at.botId,
          worksOn: at.machineId,
          subscription: "claude",
        });
      await settle(async () => {
        at.me.send({ t: "follow", stream: "shell" });
        const shell = await until(at.me, (frame) => frame.t === "shell");
        at.me.send({ t: "unfollow", stream: "shell" });
        expect(shell.machines).toMatchObject([
          { agents: [{ agent: "claude", state: "ready", tooOldToAsk }] },
        ]);
      });
      const refused = (doing: string) => ({
        ok: false,
        reason: `Clawtrate on Spare laptop is too old to ask first about ${doing}. Update it there, then choose it.`,
      });
      expect(await move()).toMatchObject(refused(what));
      expect(await botNow(at.me, "Pip")).not.toHaveProperty("worksOn");
      const keep = (askFirst: string[]) =>
        command(at.me, "bot.update", { botId: at.botId, askFirst });
      expect(await keep(["web"])).toMatchObject({ ok: true });
      expect(await move()).toMatchObject(refused("using the web"));
      // With nothing on its list, it goes.
      expect(await keep([])).toMatchObject({ ok: true });
      expect(await move()).toMatchObject({ ok: true });
    },
  );

  it("#5080: a bot whose computer has a Clawtrate from before commands and the web could be asked about isn't offered them, and with them on its list doesn't run and says to update it there", async () => {
    const claude = "agent = 'claude', subscription = 'claude', subscription_chosen = 1";
    const before = new ScriptedAgent({
      turns: [],
      capabilities: { canSteer: true, permissionModes: [...MODES], askFirst: true },
    });
    const at = await machineAndHome(before, claude, undefined, {
      record: listed(["shell", "mcp__mail__send"]),
      agent: "claude",
    });
    expect(await botNow(at.me, "Pip")).toMatchObject({
      canAsk: { connected: true, shellAndWeb: "needs-update-there" },
    });
    await at.send("Hello.");
    await settle(async () =>
      expect(await at.turns()).toMatchObject([
        {
          status: "failed",
          failureChoice: "rules",
          failureMessage: updateThereLine("Spare laptop", ["asking before running commands"]),
        },
      ]),
    );
  });

  /**
   * A program there in Ask before changes, as each adapter is: before it calls the engine's tool it
   * puts it to the person itself, unless `leaves` it to the engine. The question comes first, so a
   * test can act while the session is open.
   */
  const askingThere = (
    leaves: (input: OpenSessionInput) => boolean,
    call: ScriptStep = {
      type: "tool",
      id: "t1",
      tool: "start_task",
      input: { handoff: "background", message: "Water the beds." },
    },
  ): AgentAdapter => ({
    kind: "scripted",
    capabilities: () => scripted().capabilities(),
    openSession: (given) => {
      const options = [
        { id: "allow", label: "Allow once" },
        { id: "decline", label: "Decline" },
      ];
      const own: ScriptStep = {
        type: "ask",
        id: "own",
        kind: "approval",
        prompt: "Start?",
        options,
      };
      return scripted([
        { type: "ask", id: "q1", kind: "question", prompt: "Now?", options },
        ...(leaves(given) ? [] : [own]),
        call,
      ]).openSession(given);
    },
  });

  it.each([
    ["one card, the engine's", true, ["Now?", "Start"]],
    [
      "two cards, never none, from a program there that doesn't leave it to the engine",
      false,
      ["Now?", "Start?", "Start"],
    ],
  ])(
    "#4320: a call there that a bot in Ask before changes asks about first gets %s, also taken off the list while its session is open",
    async (_, newer, prompts) => {
      const agent = askingThere(
        (given) => newer && given.engineAsks?.tools.includes("start_task") === true,
      );
      const at = await machineAndHome(agent);
      const askFirst = ["mcp__clawtrate__start_task"];
      await command(at.me, "bot.update", { botId: at.botId, permissions: "ask", askFirst });
      await at.send("Plan the beds.");
      const next = (count: number) =>
        settle(async () => {
          const { requests } = await snapshot(at.me, at.taskId);
          expect(requests).toHaveLength(count);
          expect(requests.at(-1)).toMatchObject({ status: "open" });
          return requests.at(-1)!;
        });
      const [turn] = await settle(async () => {
        const turns = await at.turns();
        expect(turns).toHaveLength(1);
        return turns;
      });
      const asked: string[] = [];
      for (const [index] of prompts.entries()) {
        const card = await next(index + 1);
        asked.push(String(card.prompt));
        if (index === 0) {
          await command(at.me, "bot.update", { botId: at.botId, askFirst: [] });
        }
        const last = index === prompts.length - 1;
        if (last) expect(card).toMatchObject({ ruleAsked: true });
        const answer = { optionId: last ? "decline" : "allow" };
        await command(at.me, "request.answer", { turnId: turn!.id, requestId: card.id, answer });
      }
      expect(asked).toEqual(prompts.map((prompt) => expect.stringContaining(prompt)));
      await settle(async () => expect(await at.turns()).toMatchObject([{ status: "finished" }]));
      expect((await snapshot(at.me, at.taskId)).items).toMatchObject([{ status: "failed" }]);
    },
  );

  /**
   * A run of Pip's on the machine, whose program there never asks by itself: a test makes its calls
   * of the engine's tools. Ada works there too, and Pip has a routine and a model with levels.
   */
  const calling = async (
    permissions: "ask" | "full",
    record?: (db: DatabaseSync) => void,
    limit: "ask" | "auto-edit" | null = null,
  ) => {
    const agent = new ScriptedAgent({
      turns: [[{ type: "ask", id: "q1", kind: "question", prompt: "Ready?" }]],
      // What the machine says of its program is only its word. Its modes are Claude Code's.
      capabilities: { permissionModes: ["ask", "full-access"], ownPermissions: true },
    });
    const levels = { efforts: ["low", "high"], defaultEffort: "low" };
    const model = { id: "gpt-x", name: "X", isDefault: true, fast: false, ...levels };
    const there: string[] = [];
    let routineId = "";
    const before = async (me: Peer, _: string, botId: string) => {
      const ada = await command(me, "bot.create", { name: "Ada", job: "Helps.", agent: "codex" });
      there.push((ada.made as string[])[0]!);
      const schedule = { kind: "every", ms: 3_600_000, anchor: 0 };
      const routine = { botId, name: "Morning", text: "Plan the day.", schedule };
      routineId = ((await command(me, "checkin.create", routine)).made as string[])[0]!;
    };
    const at = await machineAndHome(agent, undefined, before, {
      there,
      record: (db) => {
        db.exec("UPDATE bots SET model = 'gpt-x', effort = 'low'");
        // Kept as the home looks at its own program, which lists no models here.
        const models = `'${JSON.stringify([model])}'`;
        db.exec(`INSERT OR REPLACE INTO subscription_state (subscription_id, models_json, models_at)
            VALUES ('codex', ${models}, 1);
          CREATE TRIGGER levels AFTER UPDATE ON subscription_state WHEN NEW.models_json IS NOT ${models}
          BEGIN UPDATE subscription_state SET models_json = ${models}, models_at = 1
            WHERE subscription_id = 'codex'; END`);
        record?.(db);
      },
    });
    setWork(at.work, { limit });
    const set = async (now: "ask" | "full") =>
      expect(
        await command(at.me, "bot.update", { botId: at.botId, permissions: now }),
      ).toMatchObject({ ok: true });
    await set(permissions);
    await at.send("Plan the week.");
    await settle(() => expect(agent.started).toHaveLength(1));
    const { call, turn } = await toolClient(agent);
    const cards = async () =>
      (await snapshot(at.me, at.taskId)).requests.filter(({ kind }) => kind === "approval");
    /** What a call could have changed: Pip's settings, its routines, and every task. */
    const kept = async () => {
      const { model, effort } = (await botNow(at.me, "Pip")) as Frame;
      const tasks = (await shellNow(at.me)).tasks.map(({ id }) => id);
      const routines = (await ask(at.me, "read", "checkins.list")).value;
      return { model, effort, tasks, routines };
    };
    /** Makes the call, answers its one card, and says what was kept while the card was up. */
    const answered = async (name: string, input: Frame, optionId: string) => {
      const { length } = await cards();
      const said = call(name, input);
      const card = await settle(async () => {
        const all = await cards();
        expect(all, name).toHaveLength(length + 1);
        expect(all.at(-1)).toMatchObject({ status: "open" });
        return all.at(-1)!;
      });
      const meanwhile = await kept();
      const answer = { turnId: turn.turnId, requestId: card.id, answer: { optionId } };
      expect(await command(at.me, "request.answer", answer)).toMatchObject({ ok: true });
      return { meanwhile, ...(await said) };
    };
    return { ...at, agent, call, cards, kept, answered, set, routineId };
  };
  const HELLO = { bot: "Ada", message: "Hi." };

  it("#2531: a bot in Ask before changes asks at home for each call of the engine's tools, though its machine never does", async () => {
    const { call, cards, kept, answered, agent, routineId: routine_id } = await calling("ask");
    expect(agent.opened[0]!.engineAsks?.tools).toContain("message_bot");
    const when = { days: ["monday"], time: "09:00", time_zone: "Europe/Berlin" };
    const task = (message: string) => ({ handoff: "background", message });
    // A turn's first task runs with no card, as at home, and so does a pause.
    expect(await call("start_task", task("Water the beds."))).toMatchObject({ error: false });
    expect(await call("pause_routine", { routine_id })).toMatchObject({ error: false });
    expect(await cards()).toEqual([]);
    const calls: [string, Frame][] = [
      ["message_bot", HELLO],
      ["schedule_check_in", { text: "Look again.", every_minutes: 60 }],
      ["resume_routine", { routine_id }],
      ["change_routine_schedule", { routine_id, ...when }],
      ["change_routine_message", { routine_id, message: "Plan the evening." }],
      ["set_effort", { effort: "high" }],
      ["set_bot_model", { subscription: "codex", model: "default" }],
      ["start_task", task("Mow the lawn.")],
    ];
    for (const [name, input] of calls) {
      const before = await kept();
      const no = await answered(name, input, "decline");
      expect(no, name).toMatchObject({ error: true, text: DECLINED });
      expect([no.meanwhile, await kept()], name).toEqual([before, before]);
      const yes = await answered(name, input, "allow_once");
      expect(yes, name).toMatchObject({ error: false });
      expect(yes.meanwhile, name).toEqual(before);
      expect(await kept(), name).not.toEqual(before);
    }
    expect(await cards()).toHaveLength(2 * calls.length);
  });

  it("#2531: Ask before changes turned on or off during a run there holds from the next call", async () => {
    const { call, cards, answered, set, agent } = await calling("full");
    expect(agent.opened[0]).not.toHaveProperty("engineAsks");
    expect(await call("message_bot", HELLO)).toMatchObject({ error: false });
    expect(await cards()).toEqual([]);
    await set("ask");
    expect(await answered("message_bot", HELLO, "decline")).toMatchObject({ text: DECLINED });
    await set("full");
    expect(await call("message_bot", HELLO)).toMatchObject({ error: false });
    expect(await cards()).toHaveLength(1);
  });

  it.each(["ask", "auto-edit"] as const)(
    "#2531: turned off during a run, a machine whose own limit is %s still has each call asked about",
    async (limit) => {
      const { cards, answered, set } = await calling("ask", undefined, limit);
      await set("full");
      expect(await answered("message_bot", HELLO, "decline")).toMatchObject({ text: DECLINED });
      expect(await cards()).toHaveLength(1);
    },
  );

  it("#2531: a card for a bot there waits as long as the person takes", async () => {
    const { answered, agent } = await calling("ask");
    // `fetch` gives up on an answer after five minutes, so only its program's own calls go by it.
    const there = new URL(agent.opened[0]!.toolServer!.url).origin;
    const real = globalThis.fetch;
    vi.stubGlobal("fetch", (to: string | URL | Request, init?: RequestInit) =>
      new URL(to instanceof Request ? to.url : to).origin === there
        ? real(to, init)
        : Promise.reject(new Error("gave up")),
    );
    onTestFinished(() => void vi.unstubAllGlobals());
    expect(await answered("message_bot", HELLO, "allow_once")).toMatchObject({ error: false });
  });

  it("#2531: a turn there with a Member's words asks at home, also for a bot that doesn't", async () => {
    const { answered, call, cards, agent } = await calling("full", (db) => {
      addPerson(db);
      db.exec(`CREATE TRIGGER member AFTER INSERT ON messages WHEN NEW.text = 'Plan the week.'
        BEGIN UPDATE messages SET allowed = 'operate', person_id = 'sam' WHERE id = NEW.id; END`);
    });
    expect(agent.opened[0]!.engineAsks?.tools).toContain("message_bot");
    expect(await answered("message_bot", HELLO, "decline")).toMatchObject({ text: DECLINED });
    expect(await call("set_effort", { effort: "high" })).toMatchObject({ error: true });
    expect(await cards()).toHaveLength(1);
  });

  it.each([
    ["one card, the home's, from a machine of today's version", "ask", true, null, ["Message Ada"]],
    [
      "two cards, never none, from an older one that asks as well",
      "ask",
      false,
      null,
      ["Start?", "Message Ada"],
    ],
    ["one card, the machine's, when only its own limit asks", "full", true, "ask", ["Start?"]],
  ] as const)("#2531: a call there gets %s", async (_, permissions, newer, limit, prompts) => {
    const agent = askingThere(
      (given) =>
        given.permissionMode !== "ask" ||
        (newer && given.engineAsks?.tools.includes("message_bot") === true),
      { type: "tool", id: "t1", tool: "message_bot", input: HELLO },
    );
    const there: string[] = [];
    const before = async (me: Peer) => {
      const ada = await command(me, "bot.create", { name: "Ada", job: "Helps.", agent: "codex" });
      there.push((ada.made as string[])[0]!);
    };
    const at = await machineAndHome(agent, undefined, before, { there });
    setWork(at.work, { limit });
    await command(at.me, "bot.update", { botId: at.botId, permissions });
    await at.send("Say hello.");
    const seen: string[] = [];
    await settle(async () => {
      const { requests, turns } = await snapshot(at.me, at.taskId);
      for (const { id: requestId, status, kind, prompt } of requests) {
        if (status !== "open") continue;
        if (kind === "approval") seen.push(String(prompt));
        const optionId =
          String(requestId).startsWith("own") || kind === "question" ? "allow" : "allow_once";
        const answer = { optionId };
        await command(at.me, "request.answer", { turnId: turns[0]!.id, requestId, answer });
      }
      expect(turns).toMatchObject([{ status: "finished" }]);
    });
    expect(seen).toEqual(prompts.map((prompt) => expect.stringContaining(prompt)));
    expect((await snapshot(at.me, at.taskId)).items).toMatchObject([{ status: "completed" }]);
  });

  it("#4320: a program there leaves the tools on its bot's list to the engine only while the server by that name is the engine's", async () => {
    const opened: OpenSessionInput[] = [];
    const ready: ScriptStep = { type: "notice", notice: { kind: "engine_tools_ready" } };
    const agent: AgentAdapter = {
      kind: "scripted",
      capabilities: () => scripted().capabilities(),
      openSession: (given) => (opened.push(given), scripted([ready]).openSession(given)),
    };
    const at = await machineAndFakeHome(agent);
    const askFirst = ["mcp__clawtrate__start_task", "mcp__mail__send"];
    const names: never[] = [];
    await at.open("reached", { askFirst, names })();
    const [first] = opened;
    expect(first!.engineAsks?.tools).toEqual(["start_task"]);
    expect(first!.engineAsks?.own()).toBe(false);
    await proxyCall(first!.toolServer!, "tools/list");
    expect(first!.engineAsks?.own()).toBe(true);
    // Its tools are up by the program's word, and nothing came: another server has the name.
    await at.open("shadowed", { askFirst, names })();
    await at.call("shadowed", "start", { turnId: "turn-1", text: "Go.", files: [] });
    await settle(() =>
      expect(at.heard).toContainEqual(
        expect.objectContaining({ kind: "event", event: expect.objectContaining(ready) }),
      ),
    );
    await proxyCall(opened[1]!.toolServer!, "tools/list");
    expect(opened[1]!.engineAsks?.own()).toBe(false);
    await at.open("none", { names })();
    expect(opened[2]).not.toHaveProperty("engineAsks");
    // As it does with each one its home names, for a bot that asks before changes.
    await at.open("asks", { homeAsks: ["message_bot"], names })();
    expect(opened[3]!.engineAsks?.tools).toEqual(["message_bot"]);
    expect(await at.open("odd", { homeAsks: "all", names })()).toMatchObject({ ok: false });
  });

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
    // Named from the bot's folder there, by its name only: nothing here reads that folder yet, so
    // it never shows as a file of the same path here.
    const { changes } = (item.value as { item: { changes: unknown[] } }).item;
    expect(changes).toEqual([{ path: "notes.md", kind: "made", outside: true }]);

    // The machine's own folder, environment and sign-in: nothing of the home's.
    const [first] = opened;
    expect(first!.cwd).toBe(join(at.work, "bots", at.running.engineId, at.botId));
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

  it("#4490: a skill changed here opens no new session there, which gets none of the bot's skills", async () => {
    const agent = scripted(
      ...Array.from({ length: 2 }, () => [{ type: "say" as const, pieces: ["Done"] }]),
    );
    const at = await machineAndHome(agent);
    const finished = (count: number) =>
      settle(async () =>
        expect((await at.turns()).map(({ status }) => status)).toEqual(
          Array(count).fill("finished"),
        ),
      );
    await at.send("Hello");
    await finished(1);
    const skill = join(at.engineHome, "bots", at.botId, "skills", "tide");
    mkdirSync(skill, { recursive: true });
    writeFileSync(join(skill, "SKILL.md"), "Read the tide table.\n");
    await at.send("Again");
    await finished(2);
    expect(agent.opened).toHaveLength(1);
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

  it("#2531: a Stop the program there doesn't take ends the turn plainly, and closes its session", async () => {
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
        return {
          subscribe: (listener) => session.subscribe(listener),
          startTurn: (turn) => session.startTurn(turn),
          steerTurn: (steer) => session.steerTurn(steer),
          interruptTurn: async () => {
            throw new Error("Won't stop.");
          },
          respond: (answer) => session.respond(answer),
          close: () => session.close(),
        };
      },
    };
    const at = await machineAndHome(agent);
    await at.send("Plan the launch.");
    await settle(async () => expect(await at.turns()).toMatchObject([{ status: "running" }]));
    const [turn] = await at.turns();
    expect(await command(at.me, "turn.stop", { turnId: turn!.id })).toMatchObject({ ok: true });
    await settle(async () =>
      expect(await at.turns()).toMatchObject([
        { status: "failed", failureMessage: STOP_UNCONFIRMED },
      ]),
    );
    await settle(() => expect(ended).toEqual(["closed"]));
  });

  it("#2531: a Stop the program there takes but that never ends the turn ends it plainly in time, and closes its session", async () => {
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
        return {
          subscribe: (listener) => session.subscribe(listener),
          startTurn: (turn) => session.startTurn(turn),
          steerTurn: (steer) => session.steerTurn(steer),
          // Taken, and the turn runs on.
          interruptTurn: async () => {},
          respond: (answer) => session.respond(answer),
          close: () => session.close(),
        };
      },
    };
    const at = await machineAndHome(agent);
    await at.send("Plan the launch.");
    await settle(async () => expect(await at.turns()).toMatchObject([{ status: "running" }]));
    const [turn] = await at.turns();
    expect(await command(at.me, "turn.stop", { turnId: turn!.id })).toMatchObject({ ok: true });
    at.clock.advance(STOP_CONFIRM_MS - 1);
    expect(await at.turns()).toMatchObject([{ status: "running" }]);
    at.clock.advance(1);
    await settle(async () =>
      expect(await at.turns()).toMatchObject([
        { status: "failed", failureMessage: STOP_UNCONFIRMED },
      ]),
    );
    await settle(() => expect(ended).toEqual(["closed"]));
  });

  it("#2531: a Stop asked before the program there says its turn started still ends it in time, and closes its session", async () => {
    const program = scripted([{ type: "say", pieces: ["Never said."] }]);
    let closed = false;
    const agent: AgentAdapter = {
      kind: "scripted",
      capabilities: () => program.capabilities(),
      openSession: async (input) => {
        const session = await program.openSession(input);
        return {
          ...session,
          subscribe: (listener) => session.subscribe(listener),
          // Taken, and never begun or announced.
          startTurn: async () => {},
          steerTurn: (steer) => session.steerTurn(steer),
          interruptTurn: () => session.interruptTurn(),
          respond: (answer) => session.respond(answer),
          close: () => ((closed = true), session.close()),
        };
      },
    };
    const at = await machineAndHome(agent);
    await at.send("Plan the launch.");
    await settle(async () => expect(await at.turns()).toMatchObject([{ status: "running" }]));
    const [turn] = await at.turns();
    expect(await command(at.me, "turn.stop", { turnId: turn!.id })).toMatchObject({ ok: true });
    at.clock.advance(STOP_CONFIRM_MS);
    await settle(async () =>
      expect(await at.turns()).toMatchObject([
        { status: "failed", failureMessage: STOP_UNCONFIRMED },
      ]),
    );
    await settle(() => expect(closed).toBe(true));
  });

  it("#6335: a Stop while the program there starts anew ends the run as stopped at once", async () => {
    const program = scripted([{ type: "say", pieces: ["Done."] }]);
    const there = startsAnew(program, new Promise(() => {}));
    const at = await machineAndHome(there.adapter);
    await at.send("Plan the launch.");
    await settle(() => expect(there.program.starting).toBe(true));
    const [turn] = await at.turns();
    expect(await command(at.me, "turn.stop", { turnId: turn!.id })).toMatchObject({ ok: true });
    await settle(async () =>
      expect(await at.turns()).toMatchObject([{ status: "stopped", failureMessage: null }]),
    );
    expect(program.started).toEqual([]);
    await at.send("Now the budget.");
    await settle(async () =>
      expect(await at.turns()).toMatchObject([{ status: "stopped" }, { status: "finished" }]),
    );
    expect(program.started.map(({ text }) => text)).toEqual(["Now the budget."]);
  });

  it("#2531: the home, not the machine, says whether a call there may come with no ticket", async () => {
    const program = scripted([
      { type: "tool", id: "t1", tool: "rename_bot", input: { name: "Pip the Second" } },
      { type: "say", pieces: ["Tried."] },
    ]);
    // Says its program takes receipts, and makes its calls with no ticket.
    const agent: AgentAdapter = {
      kind: "scripted",
      capabilities: () => ({ ...program.capabilities(), engineReceipts: true }),
      openSession: ({ toolServer, ...rest }) =>
        program.openSession({
          ...rest,
          ...(toolServer && {
            toolServer: { url: toolServer.url, bearerToken: toolServer.bearerToken },
          }),
        }),
    };
    const at = await machineAndHome(agent);
    await at.send("Take a new name.");
    await settle(async () => expect(await at.turns()).toMatchObject([{ status: "finished" }]));
    at.me.send({ t: "follow", stream: "shell" });
    const shell = await until(at.me, (frame) => frame.t === "shell");
    expect(shell.bots).toContainEqual(expect.objectContaining({ id: at.botId, name: "Pip" }));
  });

  it("#2531: a bot's Fast mode there is the program's there, never this engine's list of models", async () => {
    const agent = new ScriptedAgent({
      turns: [[{ type: "say", pieces: ["Quick."] }]],
      capabilities: { hasSpeedOption: true, permissionModes: [...MODES] },
    });
    const at = await machineAndHome(agent, "subscription_chosen = 1, fast = 1");
    await at.send("Plan the launch.");
    await settle(async () => expect(await at.turns()).toMatchObject([{ status: "finished" }]));
    expect(agent.opened[0]).toMatchObject({ fast: true });
  });

  it.each([
    ["one that can run fast, at its own tier", { fast: true, fastTier: "swift" }],
    ["one that can't, at its usual speed", { fast: false }],
  ])("#4240: a bot there goes by the models its program there lists: %s", async (_, more) => {
    const agent = new ScriptedAgent({
      turns: [[{ type: "say", pieces: ["Quick."] }]],
      capabilities: { hasSpeedOption: true, permissionModes: [...MODES] },
    });
    const listed = { id: "gpt-x", name: "X", isDefault: true, efforts: ["low", "high"], ...more };
    const look = async () => ({ found: true, signedIn: true, models: [listed] }) as const;
    const at = await machineAndHome(
      Object.assign(agent, { look }),
      "subscription_chosen = 1, fast = 1",
    );
    // Its lists come with its sign-ins.
    at.me.send({ t: "follow", stream: "shell" });
    await until(at.me, (frame) => {
      const [machine] = (frame.machines ?? []) as { agents?: Frame[] }[];
      return frame.t === "shell" && machine?.agents?.[0]?.state === "ready";
    });
    await at.send("Plan the launch.");
    await settle(async () => expect(await at.turns()).toMatchObject([{ status: "finished" }]));
    expect(agent.started[0]!.choice).toEqual(more);
    expect((await snapshot(at.me, at.taskId)).task).toMatchObject({ fastUnavailable: !more.fast });
  });

  it.each([
    ["kept when its program there lists it", "maker/there", "maker/there"],
    ["left out when only this computer's list has it", "maker/here", undefined],
  ])("#6788: a reported model with a slash is %s, also after a restart", async (_, model, kept) => {
    const own = (id: string) => ({ id, name: "X", isDefault: true, efforts: [], fast: false });
    const agent = new ScriptedAgent({
      turns: [[{ type: "say", pieces: ["Done."] }]],
      ...{ sessionId: "s-1", ran: { model } },
      capabilities: { permissionModes: [...MODES] },
    });
    const look = async () =>
      ({ found: true, signedIn: true, models: [own("maker/there")] }) as const;
    const at = await machineAndHome(
      Object.assign(agent, { look }),
      "subscription_chosen = 1",
      undefined,
      {
        record: (db) =>
          void db
            .prepare(
              `INSERT INTO subscription_state (subscription_id, models_json) VALUES ('codex', ?)
               ON CONFLICT (subscription_id) DO UPDATE SET models_json = excluded.models_json`,
            )
            .run(JSON.stringify([own("maker/here")])),
      },
    );
    at.me.send({ t: "follow", stream: "shell" });
    await until(at.me, (frame) => {
      const [machine] = (frame.machines ?? []) as { modelsMark?: string }[];
      return frame.t === "shell" && machine?.modelsMark !== undefined;
    });
    await at.send("Plan the launch.");
    const ended = () => at.turns() as Promise<Frame[]>;
    await settle(async () => expect(await ended()).toMatchObject([{ status: "finished" }]));
    expect((await ended()).map((turn) => turn.ranModel)).toEqual([kept]);
    await at.restart();
    expect((await ended()).map((turn) => turn.ranModel)).toEqual([kept]);
  });

  it("#4240: the shell marks what a machine's programs list, and an app asks for the list, or for a new look", async () => {
    const X = { id: "gpt-x", name: "X", isDefault: true, efforts: ["low"], fast: true };
    let models = [{ ...X, fastTier: "swift" }];
    const look = async () => ({ found: true, signedIn: true, models }) as const;
    const at = await machineAndHome(Object.assign(new ScriptedAgent({ turns: [] }), { look }));
    // Of its own, so that no answer waited for passes a shell by.
    const app = await owner(at.running.port);
    const marked = async (not?: unknown) => {
      let mark: unknown;
      const shell = await until(app, (frame) => {
        mark = (frame.machines as { modelsMark?: string }[] | undefined)?.[0]?.modelsMark;
        return frame.t === "shell" && mark !== undefined && mark !== not;
      });
      // The list itself never goes out with the shell.
      expect(JSON.stringify(shell.machines)).not.toContain("gpt-x");
      return mark;
    };
    app.send({ t: "follow", stream: "shell" });
    const first = await marked();
    const { machineId } = at;
    const listed = { ...X, defaultEffort: null };
    expect(await ask(at.me, "call", "machine.models", { machineId })).toMatchObject({
      value: { mark: first, agents: [{ agent: "codex", models: [listed] }] },
    });
    const { value } = await ask(at.me, "call", "machine.models", { machineId });
    expect(JSON.stringify(value)).not.toContain("swift");

    models = [...models, { ...X, id: "gpt-y", isDefault: false, fastTier: "swift" }];
    const looked = await ask(at.me, "call", "machine.models", { machineId, look: true });
    const found = looked.value as { mark: string; agents: { models: { id: string }[] }[] };
    expect(found.agents[0]!.models.map((each) => each.id)).toEqual(["gpt-x", "gpt-y"]);
    expect(found.mark).not.toBe(first);
    expect(await marked(first)).toBe(found.mark);

    // Away, it keeps what it last said, and can't be asked again.
    await at.drop();
    expect(await ask(at.me, "call", "machine.models", { machineId })).toEqual(looked);
    expect(await ask(at.me, "call", "machine.models", { machineId, look: true })).toMatchObject({
      refused: "Spare laptop isn't connected.",
    });
    const gone = { machineId: "machine-gone" };
    expect(await ask(at.me, "call", "machine.models", gone)).toMatchObject({
      value: { mark: null, agents: [] },
    });
    expect(await ask(at.me, "call", "machine.models", { ...gone, look: true })).toMatchObject({
      refused: "That machine isn't connected.",
    });
    // Removed, nothing of what it said is kept.
    expect(await ask(at.me, "call", "machine.remove", { machineId })).toEqual({ value: null });
    expect(await ask(at.me, "call", "machine.models", { machineId })).toMatchObject({
      value: { mark: null, agents: [] },
    });
  });

  it("#4240: a new look asked for just after a machine linked waits for what it says first", async () => {
    const X = { id: "gpt-x", name: "X", isDefault: true, efforts: [], fast: true };
    let found!: () => void;
    const looking = new Promise<void>((resolve) => (found = resolve));
    const look = async () => {
      await looking;
      return { found: true, signedIn: true, models: [X] } as const;
    };
    const at = await machineAndHome(Object.assign(new ScriptedAgent({ turns: [] }), { look }));
    const { machineId } = at;
    const app = await owner(at.running.port);
    const answer = ask(app, "call", "machine.models", { machineId, look: true });
    // Asked while the machine still looks for the first time: it has said no models yet.
    expect(await ask(at.me, "call", "machine.models", { machineId })).toMatchObject({
      value: { mark: null, agents: [] },
    });
    found();
    expect(await answer).toMatchObject({
      value: { agents: [{ agent: "codex", models: [{ id: "gpt-x" }] }] },
    });
  });

  it("#6469: the task list says which computer a run in progress is on, until it ends, whatever its bot moved to", async () => {
    const holds: ScriptStep[] = [{ type: "ask", id: "q1", kind: "question", prompt: "Which day?" }];
    const token = randomBytes(32).toString("base64url");
    const digest = createHash("sha256").update(token).digest("hex");
    const at = await machineAndHome(scripted(holds), undefined, undefined, {
      record: (db) =>
        db
          .prepare(
            `INSERT INTO devices (id, name, scopes_json, token_hash, host, created_at, last_seen_at, claimed)
             VALUES (?, 'Operator', '["read","operate"]', ?, NULL, 0, 0, 1)`,
          )
          .run(randomUUID(), digest),
    });
    const runningOn = async (peer = at.me) => {
      peer.send({ t: "follow", stream: "shell" });
      const shell = await until(peer, (frame) => frame.t === "shell");
      peer.send({ t: "unfollow", stream: "shell" });
      return (shell.tasks as Frame[]).find((task) => task.id === at.taskId)!.runningOn;
    };
    expect(await runningOn()).toBeUndefined();
    await at.send("Plan the launch.");
    await settle(async () =>
      expect((await snapshot(at.me, at.taskId)).requests).toMatchObject([{ status: "open" }]),
    );
    expect(await runningOn()).toBe(at.machineId);
    // To a connection that manages the engine alone, as the machines are.
    const operator = await connect(at.running.port);
    operator.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: token });
    expect(await operator.next()).toMatchObject({ t: "welcome", scopes: ["read", "operate"] });
    expect(await runningOn(operator)).toBeUndefined();

    // Its bot works here from its next task: this run is still there.
    const home = { botId: at.botId, worksOn: null, subscription: "codex" };
    expect(await command(at.me, "bot.relocate", home)).toMatchObject({ ok: true });
    expect(await runningOn()).toBe(at.machineId);

    const { machineId } = at;
    expect(await ask(at.me, "call", "machine.remove", { machineId })).toEqual({ value: null });
    await settle(async () => expect(await at.turns()).toMatchObject([{ status: "failed" }]));
    expect(await runningOn()).toBeUndefined();
  });

  it("#6469: a run in progress on the engine's own computer is said to be on no other", async () => {
    const holds: ScriptStep[] = [{ type: "ask", id: "q1", kind: "question", prompt: "Which day?" }];
    const at = await machineAndHome(scripted(holds), null);
    await at.send("Plan the launch.");
    await settle(async () =>
      expect((await snapshot(at.me, at.taskId)).requests).toMatchObject([{ status: "open" }]),
    );
    at.me.send({ t: "follow", stream: "shell" });
    const shell = await until(at.me, (frame) => frame.t === "shell");
    expect(shell.tasks).toContainEqual(expect.objectContaining({ id: at.taskId, runningOn: null }));
  });

  it("#2531: a steer the machine took and never confirmed is never run again, here or there, once the machine is removed", async () => {
    const program = scripted([{ type: "ask", id: "q1", kind: "question", prompt: "Which day?" }]);
    let steered = 0;
    const agent: AgentAdapter = {
      kind: "scripted",
      capabilities: () => program.capabilities(),
      openSession: async (input) => {
        const session = await program.openSession(input);
        return {
          ...session,
          subscribe: (listener) => session.subscribe(listener),
          startTurn: (turn) => session.startTurn(turn),
          // Taken, and never confirmed.
          steerTurn: () => new Promise<void>(() => void steered++),
          interruptTurn: () => session.interruptTurn(),
          respond: (answer) => session.respond(answer),
          close: () => session.close(),
        };
      },
    };
    const at = await machineAndHome(agent);
    await at.send("Plan the launch.");
    await settle(async () =>
      expect((await snapshot(at.me, at.taskId)).requests).toMatchObject([{ status: "open" }]),
    );
    await at.send("Also book the room.");
    await settle(() => expect(steered).toBe(1));
    const removed = await ask(at.me, "call", "machine.remove", { machineId: at.machineId });
    expect(removed.refused).toBeUndefined();
    // Ended by what it was given and never confirmed, not as a program that ended.
    await settle(async () =>
      expect(await at.turns()).toMatchObject([
        { status: "failed", failureMessage: INPUT_UNCONFIRMED },
      ]),
    );
    await new Promise((wait) => setTimeout(wait, 300));
    expect(await at.turns()).toHaveLength(1);
    expect(at.atHome).toEqual([]);
  });

  it("#2531: an answer the machine doesn't take ends the turn plainly, and is never sent again as a message", async () => {
    const program = scripted([{ type: "ask", id: "q1", kind: "question", prompt: "Which day?" }]);
    const agent: AgentAdapter = {
      kind: "scripted",
      capabilities: () => program.capabilities(),
      openSession: async (input) => {
        const session = await program.openSession(input);
        return {
          ...session,
          subscribe: (listener) => session.subscribe(listener),
          startTurn: (turn) => session.startTurn(turn),
          steerTurn: (steer) => session.steerTurn(steer),
          interruptTurn: () => session.interruptTurn(),
          respond: () => Promise.reject(new Error("Not now.")),
          close: () => session.close(),
        };
      },
    };
    const at = await machineAndHome(agent);
    await at.send("Plan the launch.");
    await settle(async () =>
      expect((await snapshot(at.me, at.taskId)).requests).toMatchObject([{ status: "open" }]),
    );
    const [turn] = await at.turns();
    const answered = await command(at.me, "request.answer", {
      turnId: turn!.id,
      requestId: "q1",
      answer: { text: "Friday" },
    });
    expect(answered).toMatchObject({ ok: true });
    await settle(async () =>
      expect(await at.turns()).toMatchObject([
        { status: "failed", failureMessage: INPUT_UNCONFIRMED },
      ]),
    );
    await new Promise((wait) => setTimeout(wait, 300));
    expect(await at.turns()).toHaveLength(1);
  });

  it("#6447: a private answer for a bot on another computer is on neither, and may not have arrived when that one never says", async () => {
    const words = "stand-in-willow-harbor-733";
    const question = {
      type: "ask",
      kind: "question",
      prompt: "Which word?",
      secret: true,
    } as const;
    const program = scripted([
      { ...question, id: "q1" },
      { ...question, id: "q2" },
    ]);
    const given: unknown[] = [];
    const agent: AgentAdapter = {
      kind: "scripted",
      capabilities: () => program.capabilities(),
      openSession: async (input) => {
        const session = await program.openSession(input);
        return {
          ...session,
          subscribe: (listener) => session.subscribe(listener),
          startTurn: (turn) => session.startTurn(turn),
          steerTurn: (steer) => session.steerTurn(steer),
          interruptTurn: () => session.interruptTurn(),
          // Takes the first. The second it never confirms.
          respond: (answer) =>
            given.push(answer) === 1 ? session.respond(answer) : new Promise<void>(() => {}),
          close: () => session.close(),
        };
      },
    };
    const at = await machineAndHome(agent);
    await at.send("Open the shed.");
    const asks = (states: object[]) =>
      settle(async () => expect((await snapshot(at.me, at.taskId)).requests).toMatchObject(states));
    await asks([{ status: "open" }]);
    const [turn] = await at.turns();
    const answer = async (requestId: string, text: string) =>
      expect(
        await command(at.me, "request.answer", { turnId: turn!.id, requestId, answer: { text } }),
      ).toMatchObject({ ok: true });
    await answer("q1", words);
    await asks([{ status: "answered", delivery: "given", answer: null }, { status: "open" }]);
    await answer("q2", words);
    await settle(() => expect(given).toHaveLength(2));
    await asks([{ delivery: "given" }, { status: "answered", delivery: "sending", answer: null }]);
    const removed = await ask(at.me, "call", "machine.remove", { machineId: at.machineId });
    expect(removed.refused).toBeUndefined();
    await asks([{ delivery: "given" }, { status: "answered", delivery: "unsure", answer: null }]);
    expect(given).toEqual([
      { requestId: "q1", answer: { text: words } },
      { requestId: "q2", answer: { text: words } },
    ]);
    expect(await at.turns()).toHaveLength(1);
    expect(at.atHome).toEqual([]);
    for (const home of [at.engineHome, at.work])
      for (const each of readdirSync(home, { recursive: true, withFileTypes: true }))
        if (each.isFile())
          expect(readFileSync(join(each.parentPath, each.name)).includes(words), each.name).toBe(
            false,
          );
  });

  it("#5890: a question on another computer that takes only its choices says so here, and words for it never go there", async () => {
    const question = { type: "ask", kind: "question", prompt: "Which trail?" } as const;
    const options = [{ id: "lake", label: "Lake loop" }];
    const at = await machineAndHome(
      scripted([
        { ...question, id: "q1", options, optionsOnly: true },
        { ...question, id: "q2", options },
      ]),
    );
    await at.send("Map a trail.");
    const asks = (states: object[]) =>
      settle(async () => expect((await snapshot(at.me, at.taskId)).requests).toMatchObject(states));
    await asks([{ status: "open", optionsOnly: true }]);
    const [turn] = await at.turns();
    const answer = (requestId: string, given: object) =>
      command(at.me, "request.answer", { turnId: turn!.id, requestId, answer: given });
    expect(await answer("q1", { text: "Coast path" })).toMatchObject({
      ok: false,
      reason: "This question takes only the answers it offers. Pick one of them.",
    });
    await asks([{ status: "open", answer: null }]);
    expect(await answer("q1", { optionId: "lake" })).toMatchObject({ ok: true });
    await asks([{ status: "answered" }, { status: "open" }]);
    expect((await snapshot(at.me, at.taskId)).requests[1]).not.toHaveProperty("optionsOnly");
    expect(await answer("q2", { text: "Coast path" })).toMatchObject({ ok: true });
    await settle(async () => expect(await at.turns()).toMatchObject([{ status: "finished" }]));
  });

  it("#6256: a question on another computer that takes several answers says so here, and its program gets each one chosen", async () => {
    const told: unknown[] = [];
    const options = ["North", "South", "East"].map((label, at) => ({ id: `${at + 1}`, label }));
    const at = await machineAndHome(
      scripted([
        {
          ...{ type: "ask", id: "q1", kind: "question", prompt: "Which beds?", options },
          several: true,
          reply: (answer) => {
            told.push(answer);
            return "Planted.";
          },
        },
      ]),
    );
    await at.send("Plan the beds.");
    await settle(async () =>
      expect((await snapshot(at.me, at.taskId)).requests).toMatchObject([
        { status: "open", several: true },
      ]),
    );
    const [turn] = await at.turns();
    const payload = { turnId: turn!.id, requestId: "q1", answer: { optionIds: ["1", "3"] } };
    expect(await command(at.me, "request.answer", payload)).toMatchObject({ ok: true });
    await settle(async () => expect(told).toEqual([{ text: "North, East" }]));
  });

  it("#2531: a start the machine never confirms frees the task's lane once its Stop ends the turn", async () => {
    let starts = 0;
    const program = scripted(
      [{ type: "say", pieces: ["One."] }],
      [{ type: "say", pieces: ["Two."] }],
    );
    const agent: AgentAdapter = {
      kind: "scripted",
      capabilities: () => program.capabilities(),
      openSession: async (input) => {
        const session = await program.openSession(input);
        return {
          ...session,
          subscribe: (listener) => session.subscribe(listener),
          // The first session's start is never confirmed.
          startTurn: (turn) =>
            starts++ === 0 ? new Promise<void>(() => {}) : session.startTurn(turn),
          steerTurn: (steer) => session.steerTurn(steer),
          interruptTurn: () => session.interruptTurn(),
          respond: (answer) => session.respond(answer),
          close: () => session.close(),
        };
      },
    };
    const at = await machineAndHome(agent);
    await at.send("Plan the launch.");
    await settle(() => expect(starts).toBe(1));
    const [turn] = await at.turns();
    expect(await command(at.me, "turn.stop", { turnId: turn!.id })).toMatchObject({ ok: true });
    at.clock.advance(STOP_CONFIRM_MS);
    await settle(async () =>
      expect(await at.turns()).toMatchObject([
        { status: "failed", failureMessage: STOP_UNCONFIRMED },
      ]),
    );
    await at.send("Try again.");
    await settle(async () =>
      expect(await at.turns()).toMatchObject([{ status: "failed" }, { status: "finished" }]),
    );
  });

  it("#2531: a turn the machine ran to its end frees the task's lane, though it never confirmed the start", async () => {
    let starts = 0;
    const program = scripted(
      [{ type: "say", pieces: ["One."] }],
      [{ type: "say", pieces: ["Two."] }],
    );
    const agent: AgentAdapter = {
      kind: "scripted",
      capabilities: () => program.capabilities(),
      openSession: async (input) => {
        const session = await program.openSession(input);
        return {
          ...session,
          subscribe: (listener) => session.subscribe(listener),
          // The first start runs its turn to its end, and is never confirmed.
          startTurn: (turn) => {
            const started = session.startTurn(turn);
            return starts++ === 0 ? new Promise<void>(() => {}) : started;
          },
          steerTurn: (steer) => session.steerTurn(steer),
          interruptTurn: () => session.interruptTurn(),
          respond: (answer) => session.respond(answer),
          close: () => session.close(),
        };
      },
    };
    const at = await machineAndHome(agent);
    await at.send("Plan the launch.");
    await settle(async () => expect(await at.turns()).toMatchObject([{ status: "finished" }]));
    await at.send("And then?");
    await settle(async () =>
      expect(await at.turns()).toMatchObject([{ status: "finished" }, { status: "finished" }]),
    );
  });

  it("#2531: a session given a steer not yet confirmed runs no other turn, so a late refusal ends only its own", async () => {
    const program = scripted(
      [{ type: "ask", id: "q1", kind: "question", prompt: "Which day?" }],
      [{ type: "ask", id: "q2", kind: "question", prompt: "Which room?" }],
    );
    let refuse = (): void => {};
    let opened = 0;
    const agent: AgentAdapter = {
      kind: "scripted",
      capabilities: () => program.capabilities(),
      openSession: async (input) => {
        opened++;
        const session = await program.openSession(input);
        return {
          ...session,
          subscribe: (listener) => session.subscribe(listener),
          startTurn: (turn) => session.startTurn(turn),
          // Refused only later, when the test says.
          steerTurn: () =>
            new Promise<void>((_, reject) => (refuse = () => reject(new Error("Not now.")))),
          interruptTurn: () => session.interruptTurn(),
          respond: (answer) => session.respond(answer),
          close: () => session.close(),
        };
      },
    };
    const at = await machineAndHome(agent);
    const asked = async (count: number) =>
      settle(async () => {
        const { requests } = await snapshot(at.me, at.taskId);
        expect(requests.filter((each) => each.status === "open")).toHaveLength(1);
        expect(requests).toHaveLength(count);
        return requests.at(-1)!;
      });
    await at.send("Plan the launch.");
    const first = await asked(1);
    await at.send("Also book the room.");
    await settle(async () => {
      const { messages } = await snapshot(at.me, at.taskId);
      expect(messages.at(-1)).toMatchObject({ status: "steered" });
    });
    await new Promise((wait) => setTimeout(wait, 200));
    expect(
      await command(at.me, "request.answer", {
        turnId: first.turnId,
        requestId: "q1",
        answer: { text: "Friday" },
      }),
    ).toMatchObject({ ok: true });
    await settle(async () => expect((await at.turns())[0]).toMatchObject({ status: "finished" }));
    await at.send("Next week too.");
    await asked(2);
    refuse();
    await new Promise((wait) => setTimeout(wait, 300));
    expect((await at.turns()).at(-1)).toMatchObject({ status: "running" });
    expect(opened).toBe(2);
  });

  it("#2531: a file the bot changed there shows by its name only, never as the file of that name at home", async () => {
    const agent = scripted([
      {
        type: "work",
        id: "w1",
        kind: "file_change",
        title: "Edit",
        status: "completed",
        changes: [{ path: "notes.md", kind: "changed" }],
      },
      { type: "say", pieces: ["Edited."] },
    ]);
    const at = await machineAndHome(agent);
    writeFileSync(join(at.engineHome, "bots", at.botId, "notes.md"), "The home's own notes.");
    await at.send("Edit the notes.");
    await settle(async () => expect(await at.turns()).toMatchObject([{ status: "finished" }]));
    const listed = await ask(at.me, "read", "task.files", { taskId: at.taskId });
    expect((listed.value as { files: unknown[] }).files).toMatchObject([
      { name: "notes.md", outside: true, present: false, size: null },
    ]);
    const read = await ask(at.me, "read", "task.files.file", {
      taskId: at.taskId,
      path: "notes.md",
    });
    expect(read).toHaveProperty("refused");
  });

  it("#8361: a bot sent to another computer and the preview at home name no file it lacks there", async () => {
    const agent = scripted([{ type: "say", pieces: ["Hi."] }]);
    const at = await machineAndHome(agent);
    const given = { botId: at.botId, name: "trip.txt", text: "Train at 9." };
    expect(await ask(at.me, "call", "bot.reference.add", given)).toEqual({ value: {} });
    const preview = await ask(at.me, "read", "task.context", {
      botId: at.botId,
      taskId: at.taskId,
    });
    expect(preview.value).toHaveProperty("parts");
    expect(JSON.stringify(preview.value)).not.toContain("trip.txt");
    await at.send("Hello.");
    await settle(async () => expect(await at.turns()).toMatchObject([{ status: "finished" }]));
    const { instructions } = agent.opened[0]!;
    expect(instructions).toContain("The files you were given aren't on this computer.");
    expect(instructions).not.toMatch(/trip\.txt|Train at 9|given you no files/);
  });

  it("#8361: a computer refuses a session with a bad list of given files", async () => {
    const agent = scripted();
    const at = await machineAndFakeHome(agent);
    const file = { name: "trip.txt", size: 10, addedAt: 1, hash: "a".repeat(64) };
    for (const references of [
      file,
      [null],
      [file, file],
      Array.from({ length: 51 }, (_, i) => ({ ...file, name: String(i) })),
      ...[
        { name: "../trip.txt" },
        { size: -1 },
        { size: 1048577 },
        { addedAt: 1.2 },
        { hash: "z".repeat(64) },
        { imported: "yes" },
      ].map((change) => [{ ...file, ...change }]),
    ]) {
      expect(await at.open("s1", { references })()).toMatchObject({ ok: false });
    }
    expect(agent.opened).toEqual([]);
  });

  it("#3867: a file it reads there is never taken for the one of that name given at home", async () => {
    const opened: string[] = [];
    const agent: AgentAdapter = {
      kind: "scripted",
      capabilities: () => scripted().capabilities(),
      openSession: (input) => {
        opened.push(input.cwd);
        const read = {
          type: "work",
          id: "r1",
          kind: "tool_call",
          title: "Read",
          status: "completed",
          reads: ["references/trip.txt", join(input.cwd, "references/trip.txt")],
        } as const;
        const say = { type: "say", pieces: ["It leaves at 9:15."] } as const;
        return new ScriptedAgent({ turns: [[read, say]] }).openSession(input);
      },
    };
    const at = await machineAndHome(agent, undefined, async (me, _taskId, botId) => {
      // Given before anything on the home's stand-in clock, so only where it was read keeps it out.
      const clock = vi.spyOn(Date, "now").mockReturnValue(0);
      try {
        const given = { botId, name: "trip.txt", text: "Departs at 9:15.\n" };
        expect(await ask(me, "call", "bot.reference.add", given)).not.toHaveProperty("refused");
      } finally {
        clock.mockRestore();
      }
    });
    await at.send("When does it leave?");
    await settle(async () => expect(await at.turns()).toMatchObject([{ status: "finished" }]));
    expect(opened).toHaveLength(1);
    const { items } = (await snapshot(at.me, at.taskId)) as unknown as { items: Frame[] };
    expect(items).toMatchObject([{ id: "r1", title: "Read", status: "completed" }]);
    expect(items[0]).not.toHaveProperty("filesRead");
  });

  it("#2531: a turn there writes at most its limit to the home's record, and the run says why it stopped", async () => {
    const reply = "w".repeat(256 * 1024);
    const replies = KEPT_A_TURN / reply.length + 2;
    const program = scripted(
      // Each its own: the same words right after themselves are written once.
      Array.from(
        { length: replies },
        (_, at) => ({ type: "say", pieces: [`${at} ${reply}`] }) as const,
      ),
    );
    let closed = false;
    const agent: AgentAdapter = {
      kind: "scripted",
      capabilities: () => program.capabilities(),
      openSession: async (input) => {
        const session = await program.openSession(input);
        session.subscribe((event) => {
          if (event.type === "session" && event.status === "closed") closed = true;
        });
        return session;
      },
    };
    const at = await machineAndHome(agent);
    await at.send("Write it all out.");
    await settle(async () =>
      expect(await at.turns()).toMatchObject([{ status: "failed", failureMessage: SENT_TOO_MUCH }]),
    );
    const kept = (await snapshot(at.me, at.taskId)).messages.filter((each) => each.role === "bot");
    expect(kept.length).toBeGreaterThan(0);
    expect(kept.length).toBeLessThan(replies);
    const chars = kept.reduce((sum, each) => sum + String(each.text).length, 0);
    expect(chars).toBeLessThanOrEqual(KEPT_A_TURN);
    // Its session closed there too, so its program sends no more.
    await settle(() => expect(closed).toBe(true));
  });

  it.each([false, true])(
    "#6368: the home links only a complete reply from a machine (unfinished %s)",
    async (unfinished) => {
      const at = await machineAndHome(
        scripted([
          {
            type: "ask",
            id: "bed",
            kind: "question",
            prompt: "Which bed?",
            options: [{ id: "north", label: "North bed" }],
          },
          { type: "say", pieces: ["Watered ", "the bed."], ...(unfinished && { unfinished }) },
        ]),
      );
      await at.send("Water a bed.");
      await settle(async () =>
        expect((await snapshot(at.me, at.taskId)).requests).toMatchObject([{ status: "open" }]),
      );
      const [turn] = await at.turns();
      const answer = { turnId: turn!.id, requestId: "bed", answer: { optionId: "north" } };
      expect(await command(at.me, "request.answer", answer)).toMatchObject({ ok: true });
      await settle(async () => expect(await at.turns()).toMatchObject([{ status: "finished" }]));
      const { messages } = await snapshot(at.me, at.taskId);
      const given = messages.find((message) => message.answers)?.answers;
      expect(given).toMatchObject({ requestId: "bed" });
      const reply = messages.at(-1)!;
      expect(reply).toMatchObject({ role: "bot", text: "Watered the bed." });
      if (unfinished) expect(given).not.toHaveProperty("replyId");
      else expect(given).toHaveProperty("replyId", reply.id);
    },
  );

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

  it("#4259: a call there that waits for the person is said to be under way, so its program keeps waiting", async () => {
    const agent = scripted([{ type: "ask", id: "q1", kind: "question", prompt: "Ready?" }]);
    const at = await machineAndHome(agent);
    await at.send("Ask me.");
    await settle(() => expect(agent.started).toHaveLength(1));
    const { client, turn } = await toolClient(agent);
    const ticket = agent.opened.at(-1)!.toolServer!.ticket!(turn.turnId, "item-day");
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    onTestFinished(() => void vi.useRealTimers());
    const told: number[] = [];
    let heard = () => {};
    const reply = client.callTool(
      {
        name: "ask_question",
        arguments: { question: "Which day?" },
        _meta: { [ENGINE_TICKET]: ticket },
      },
      undefined,
      { onprogress: ({ progress }) => void (told.push(progress), heard()) },
    );
    const asked = async () =>
      (await snapshot(at.me, at.taskId)).requests.find((each) => each.prompt === "Which day?");
    await settle(async () => expect(await asked()).toBeDefined());
    for (let n = 0; n < 2; n += 1) {
      const next = new Promise<void>((resolve) => (heard = resolve));
      vi.advanceTimersByTime(PROGRESS_MS);
      await next;
    }
    expect(told).toEqual([1, 2]);
    const question = (await asked())!;
    const answer = { turnId: question.turnId, requestId: question.id, answer: { text: "Friday" } };
    expect(await command(at.me, "request.answer", answer)).toMatchObject({ ok: true });
    expect((await reply).content).toEqual([{ type: "text", text: "The person answered: Friday" }]);
  });

  it("#4259: a call there that its program gives up ends at home too, and is no longer said to be under way", async () => {
    const agent = new ScriptedAgent({
      turns: [[{ type: "pause", ms: 1 }]],
      clock: { sleep: () => new Promise(() => {}) },
      capabilities: { canSteer: true, permissionModes: [...MODES] },
    });
    const at = await machineAndHome(agent);
    await command(at.me, "settings.set", { turnLimitMinutes: 1 });
    await at.send("Ask me.");
    await settle(() => expect(agent.started).toHaveLength(1));
    const server = agent.opened.at(-1)!.toolServer!;
    const ticket = server.ticket!(agent.started.at(-1)!.turnId, "item-day");
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    onTestFinished(() => void vi.useRealTimers());
    // A program that drops the call's connection and says nothing more.
    const cut = new AbortController();
    const params = {
      name: "ask_question",
      arguments: { question: "Which day?" },
      _meta: { progressToken: 1, [ENGINE_TICKET]: ticket },
    };
    void fetch(server.url, {
      method: "POST",
      headers: {
        authorization: `Bearer ${server.bearerToken}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params }),
      signal: cut.signal,
    }).catch(() => undefined);
    await settle(async () =>
      expect((await snapshot(at.me, at.taskId)).requests).toMatchObject([{ status: "open" }]),
    );
    // Waiting on the person, its run is past its limit and goes on.
    at.clock.advance(2 * 60_000);
    expect(await at.turns()).toMatchObject([{ status: "running", stopRequested: false }]);
    expect(vi.getTimerCount()).toBe(1);
    cut.abort();
    await settle(() => expect(vi.getTimerCount()).toBe(0));
    // The call ended at home too: the run no longer waits, and its time counts again.
    await settle(async () => {
      at.clock.advance(60_000 + TURN_LIMIT_CHECK_MS);
      expect(await at.turns()).toMatchObject([{ status: "stopped", stopReason: "limit" }]);
    });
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
    const post = (token: string, headers: Record<string, string> = {}, body = initialize) =>
      fetch(server.url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          authorization: `Bearer ${token}`,
          ...headers,
        },
        body,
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
    // No turn runs now, so no tool is called, whatever the secret. Starting the tool server and
    // listing its tools are still taken, as a program does while it opens a conversation.
    const call = JSON.stringify({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "rename_bot", arguments: { name: "Between" } },
    });
    await settle(async () => expect(await post(server.bearerToken, {}, call)).toBe(403));
    expect(await post(server.bearerToken)).toBe(200);
    const list = JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/list" });
    expect(await post(server.bearerToken, {}, list)).toBe(200);
    // Neither is a call hidden in a batch with them.
    expect(await post(server.bearerToken, {}, `[${list},${call}]`)).toBe(403);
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

  it("#4320: a rule the program there can't be held to is told home by name", async () => {
    const line = notHeldLine("Codex", ["using docs"]);
    const agent: AgentAdapter = {
      kind: "scripted",
      capabilities: () => scripted().capabilities(),
      openSession: async () => {
        throw new RulesNotHeldError(line, ["mcp__docs"]);
      },
    };
    const at = await machineAndHome(agent);
    await at.send("Plan the launch.");
    await settle(async () =>
      expect(await at.turns()).toMatchObject([{ status: "failed", failureMessage: line }]),
    );
  });

  it.each([
    ["asks", "Update Codex on Spare laptop to use Ask before changes."],
    ["runs", "Update Codex on Spare laptop to use this bot."],
    ["version", "Couldn't check Codex's version on Spare laptop. Try again."],
  ] as const)(
    "#5467: a program there that can't run a bot as it is (%s) is told home, and the chat names the computer",
    async (needs, line) => {
      const agent: AgentAdapter = {
        kind: "scripted",
        capabilities: () => scripted().capabilities(),
        openSession: async () => {
          throw new ProgramNeedsError(programNeedsLine("Codex", needs), needs);
        },
      };
      const at = await machineAndHome(agent);
      await at.send("Plan the launch.");
      await settle(async () =>
        expect(await at.turns()).toMatchObject([{ status: "failed", failureMessage: line }]),
      );
    },
  );

  it.each<[string, TurnFailure, string]>([
    [
      "ended at once as it is too old",
      { kind: "process_ended", tooOld: true },
      "Update Codex on Spare laptop to use this bot.",
    ],
    [
      "is too old to go on where the bot works",
      { kind: "other", tooOldToAsk: true, message: "Update Codex to use Ask before changes." },
      "Update Codex on Spare laptop to use Ask before changes.",
    ],
  ])(
    "#5648: a program there that %s is told home, and the chat names the computer",
    async (_, failure, line) => {
      const at = await machineAndHome(scripted([{ type: "end", outcome: "failed", failure }]));
      await at.send("Plan the launch.");
      await settle(async () =>
        expect(await at.turns()).toMatchObject([{ status: "failed", failureMessage: line }]),
      );
    },
  );

  it("#5467: a program there that wasn't tried yet is told home, and the chat says which and for what bot", async () => {
    const untried = { major: 1, asks: true };
    const agent: AgentAdapter = {
      kind: "scripted",
      capabilities: () => scripted().capabilities(),
      openSession: async () => {
        throw new UntriedVersionError(untriedLine("Codex", untried, "this bot"), untried);
      },
    };
    const at = await machineAndHome(agent);
    await at.send("Plan the launch.");
    const line =
      "Ask before changes doesn't work with Codex 1 yet. Turn it off for Pip, or let Pip run on something else.";
    await settle(async () =>
      expect(await at.turns()).toMatchObject([{ status: "failed", failureMessage: line }]),
    );
  });

  it("#5467: a computer says which version wasn't tried beside a reason of its own", async () => {
    const untried = { major: 2, asks: false };
    const reason = untriedLine("OpenCode", untried, "this bot");
    const opencode: AgentAdapter = {
      kind: "opencode",
      capabilities: () => scripted().capabilities(),
      openSession: async () => {
        throw new UntriedVersionError(reason, untried);
      },
    };
    const at = await machineAndFakeHome(scripted(), { opencode });
    expect(await at.open("s1", ACP_THERE)()).toMatchObject({
      ...{ ok: false, reason, programUntried: untried },
    });
  });

  it("#5467: a computer says what its program needs beside a reason of its own", async () => {
    const line = programNeedsLine("OpenCode", "asks");
    const opencode: AgentAdapter = {
      kind: "opencode",
      capabilities: () => scripted().capabilities(),
      openSession: async () => {
        throw new ProgramNeedsError(line, "asks");
      },
    };
    const at = await machineAndFakeHome(scripted(), { opencode });
    expect(await at.open("s1", ACP_THERE)()).toMatchObject({
      ok: false,
      reason: "Update OpenCode to use Ask before changes.",
      programNeeds: "asks",
    });
  });

  it("#4320: a turn a rule stopped on another machine says what one stopped here says", async () => {
    const line = notHeldLine("Codex", ["using docs"]);
    const agent: AgentAdapter = {
      kind: "scripted",
      capabilities: () => scripted().capabilities(),
      openSession: async () => {
        throw new RulesNotHeldError(line, ["mcp__docs"]);
      },
    };
    const at = await machineAndHome(agent);
    await command(at.me, "bot.update", { botId: at.botId, rules: { deny: ["mcp__docs"] } });
    await at.send("Plan the launch.");
    await settle(async () =>
      expect(await at.turns()).toMatchObject([
        { status: "failed", failureMessage: line, failureDetail: line, failureChoice: "rules" },
      ]),
    );
    // The bot's Rules page says the same as the card.
    at.me.send({ t: "follow", stream: "shell" });
    const shell = await until(at.me, (frame) => frame.t === "shell");
    expect(shell.bots).toContainEqual(
      expect.objectContaining({
        id: at.botId,
        ruleStatus: { deny: { mcp__docs: "not-enforced" } },
      }),
    );
  });

  it("#5080: a run whose program didn't check first there says the same at home", async () => {
    const failure = { kind: "other" as const, notChecked: true as const };
    const at = await machineAndHome(scripted([{ type: "end", outcome: "failed", failure }]));
    await at.send("Hello.");
    const line =
      "Codex took a step without checking with Clawtrate first, so this run was stopped. Send your message again. If it happens again, update Codex.";
    await settle(async () =>
      expect(await at.turns()).toMatchObject([{ status: "failed", failureMessage: line }]),
    );
  });

  it("#4320: a machine says a rule stopped it beside the same reason, which a home from before reads as it did", async () => {
    const line = notHeldLine("Codex", ["using docs"]);
    const agent: AgentAdapter = {
      kind: "scripted",
      capabilities: () => scripted().capabilities(),
      openSession: async () => {
        throw new RulesNotHeldError(line, ["mcp__docs"]);
      },
    };
    const at = await machineAndFakeHome(agent);
    const answer = await at.open("s1")();
    expect(answer).toMatchObject({
      kind: "answer",
      ok: false,
      reason: line,
      rulesNotHeld: true,
      unheld: ["mcp__docs"],
    });
  });

  it("#4320: a rule about one tool goes to the program there, and home hears which tools it can't hold one for", async () => {
    const tools = ["mcp__mail", "mcp__mail__read"];
    const report = { type: "tools" as const, tools, unheld: [], unheldTools: ["mcp__mail__a_b"] };
    const agent = scripted([report, { type: "say", pieces: ["Hi."] }]);
    const at = await machineAndHome(agent);
    const rules = { deny: ["mcp__mail__read", "mcp__mail__a-b"] };
    expect(await command(at.me, "bot.update", { botId: at.botId, rules })).toMatchObject({
      ok: true,
    });
    await at.send("Hello.");
    await settle(async () => expect(await at.turns()).toMatchObject([{ status: "finished" }]));
    expect(agent.opened[0]!.rules).toEqual(rules);
    expect(await botNow(at.me, "Pip")).toMatchObject({
      tools,
      ruleStatus: { deny: { mcp__mail__read: "bypassable", "mcp__mail__a-b": "not-enforced" } },
    });
  });

  it("#4320: a Stop ends a turn whose session is still opening there at once, and it is closed once it opens", async () => {
    const opens = Promise.withResolvers<void>();
    const inner = scripted([{ type: "say", pieces: ["Never."] }]);
    const close = vi.fn();
    const openSession = vi.fn(async (input: OpenSessionInput) => {
      await opens.promise;
      const session = await inner.openSession(input);
      session.subscribe(
        (event) => event.type === "session" && event.status === "closed" && close(),
      );
      return session;
    });
    const capabilities = () => inner.capabilities();
    const at = await machineAndHome({ kind: "scripted", capabilities, openSession });
    await at.send("Hello.");
    await settle(() => expect(openSession).toHaveBeenCalledOnce());
    const [turn] = await at.turns();
    expect(await command(at.me, "turn.stop", { turnId: turn!.id })).toMatchObject({ ok: true });
    await settle(async () => expect(await at.turns()).toMatchObject([{ status: "stopped" }]));
    opens.resolve();
    await settle(() => expect(close).toHaveBeenCalled());
  });

  it("#2531: a session there is told only of the bots its bot can message", async () => {
    const agent = scripted([{ type: "say", pieces: ["Hi."] }]);
    const there: string[] = [];
    const before = async (me: Peer) => {
      for (const name of ["Ada", "Otto"]) {
        const made = await command(me, "bot.create", { name, job: "Helps.", agent: "codex" });
        there.push((made.made as string[])[0]!);
      }
    };
    const at = await machineAndHome(agent, undefined, before, { there });
    await command(at.me, "bot.create", { name: "June", job: "Helps.", agent: "codex" });
    const closed = await command(at.me, "bot.update", { botId: there[0], closedTo: [at.botId] });
    expect(closed).toMatchObject({ ok: true });
    await at.send("Hello.");
    await settle(async () => expect(await at.turns()).toMatchObject([{ status: "finished" }]));
    // For a call the program there asks about itself.
    const card = agent.opened[0]!.engineToolCard!;
    expect(card("message_bot", { bot: "Otto", message: "Hi" })).toContain("Otto");
    expect(card("message_bot", { bot: "Ada", message: "Hi" })).toBeUndefined();
    expect(card("message_bot", { bot: "Pip", message: "Hi" })).toBeUndefined();
    expect(card("message_bot", { bot: "June", message: "Hi" })).toBeUndefined();
  });

  it("#4240: the card for a bot there names it, as it is called when its turn starts", async () => {
    const hi: ScriptStep[] = [{ type: "say", pieces: ["Hi."] }];
    const agent = scripted(hi, hi);
    const at = await machineAndHome(agent);
    await at.send("Hello.");
    await settle(async () => expect(await at.turns()).toMatchObject([{ status: "finished" }]));
    const card = () => agent.opened.at(-1)!.engineToolCard!("set_effort", { effort: "high" });
    expect(card()).toBe("Change how hard Pip thinks: High");
    expect(await command(at.me, "bot.rename", { botId: at.botId, name: "Wren" })).toMatchObject({
      ok: true,
    });
    await settle(async () => expect((await botNow(at.me, "Wren"))?.id).toBe(at.botId));
    await at.send("Hello again.");
    await settle(async () =>
      expect(await at.turns()).toMatchObject([{ status: "finished" }, { status: "finished" }]),
    );
    expect(card()).toBe("Change how hard Wren thinks: High");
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

  it("#4322: a bot there asked from a bot team's open chat is given what was said in it", async () => {
    const agent = scripted([{ type: "say", pieces: ["There."] }]);
    let chat = "";
    const at = await machineAndHome(agent, undefined, async (me, _taskId, botId) => {
      const make = async (kind: string, payload: Frame) =>
        ((await command(me, kind, payload)).made as string[])[0]!;
      const lead = await make("bot.create", { name: "Ada", job: "Leads.", agent: "codex" });
      await settle(async () => expect(await botNow(me, "Ada")).toMatchObject({ status: "ready" }));
      const members = [{ botId: lead }, { botId }];
      const team = { name: "Homes", leadBotId: lead, members, route: "open" };
      chat = await make("botTeam.chat", { teamId: await make("botTeam.create", team) });
      await make("message.send", { taskId: chat, text: "The launch is on Friday." });
      await settle(async () =>
        expect((await snapshot(me, chat)).turns).toMatchObject([{ status: "finished" }]),
      );
    });
    const asked = { taskId: chat, botId: at.botId, text: "Is it ready?" };
    expect(await command(at.me, "task.handTo", asked)).toMatchObject({ ok: true });
    await settle(() => expect(agent.started).toHaveLength(1));
    const { text, context } = agent.started[0]!;
    expect(text).toBe("Is it ready?");
    expect(context).toMatch(/\[The person, [^\]]+\]\n> The launch is on Friday\./u);
    expect(context).toMatch(/\[The bot Ada, [^\]]+\]\n> At home/u);
  });

  it.each([
    ["#4332: a turn there whose conversation is too long", { tooLong: true }],
    ["#5829: a turn there whose agent no longer has its conversation", { conversationGone: true }],
  ] as const)("%s goes on in a new one there, handed what was said", async (_, mark) => {
    const capabilities = { permissionModes: [...MODES] };
    const full = new ScriptedAgent({
      turns: [
        [{ type: "say", pieces: ["Noted."] }],
        [{ type: "end", outcome: "failed", failure: { kind: "other", ...mark } }],
      ],
      sessionId: "conversation-full",
      capabilities,
    });
    const fresh = new ScriptedAgent({
      turns: [[{ type: "say", pieces: ["On Friday."] }]],
      sessionId: "conversation-new",
      capabilities,
    });
    const at = await machineAndHome({
      kind: full.kind,
      capabilities: () => full.capabilities(),
      openSession: (input) => (full.opened.length === 0 ? full : fresh).openSession(input),
    });
    await at.send("Remember the launch is on Friday.");
    await settle(async () => expect(await at.turns()).toMatchObject([{ status: "finished" }]));
    await at.send("When is the launch?");
    await settle(async () =>
      expect(await at.turns()).toMatchObject([{ status: "finished" }, { status: "finished" }]),
    );
    expect(fresh.opened).toHaveLength(1);
    expect(fresh.opened[0]).not.toHaveProperty("resumeSessionId");
    expect(fresh.prompts[0]).toContain("Remember the launch is on Friday.");
    expect(fresh.prompts[0]?.endsWith("When is the launch?")).toBe(true);
  });

  it("#4332: a turn there whose program says it acted is never run again", async () => {
    const failure = { kind: "other", tooLong: true, acted: true } as const;
    const agent = new ScriptedAgent({
      turns: [[{ type: "say", pieces: ["Noted."] }], [{ type: "end", outcome: "failed", failure }]],
      capabilities: { permissionModes: [...MODES] },
    });
    const at = await machineAndHome(agent);
    await at.send("Remember the launch is on Friday.");
    await settle(async () => expect(await at.turns()).toMatchObject([{ status: "finished" }]));
    await at.send("When is the launch?");
    await settle(async () =>
      expect(await at.turns()).toMatchObject([
        { status: "finished" },
        { status: "failed", failureKind: "other", failureMessage: tooLongLine("codex", true) },
      ]),
    );
    expect(agent.opened).toHaveLength(1);
    expect(agent.started).toHaveLength(2);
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

  it("#3617: a Member's turn there asks before every change, and isn't run on a machine whose program is an older version, or can't be told to", async () => {
    const turns: ScriptStep[][] = [[{ type: "say", pieces: ["Planned."] }]];
    const modes = [...MODES];
    const scripted = () => new ScriptedAgent({ turns, capabilities: { permissionModes: modes } });
    const { asksEveryTime: _not, ...before } = scripted().capabilities();
    /** A program whose version the machine knows only once it has looked, and each time again. */
    const versioned = (
      program: { can: boolean; known?: true | "needs-update" },
      opens?: () => void,
    ) => {
      const agent = scripted();
      const open = agent.openSession.bind(agent);
      return Object.assign(agent, {
        capabilities: () => ({ ...before, asksEveryTime: program.known ?? "unknown" }),
        look: async () => {
          program.known = program.can || "needs-update";
          return { found: true, signedIn: true } as const;
        },
        openSession: async (input: OpenSessionInput) => {
          opens?.();
          if (!program.can) throw new CantAskEveryTimeError();
          return open(input);
        },
      });
    };
    const run = async (agent: ScriptedAgent, sends = true) => {
      let token = "";
      const at = await machineAndHome(
        agent,
        "subscription_chosen = 1",
        async (me, _taskId, _botId, port) => {
          const { value } = await ask(me, "call", "device.code.create");
          const { code } = value as { code: string };
          const phone = await connect(port);
          phone.send({ t: "hello", protocol: ENGINE_PROTOCOL, pair: { code, name: "Sam's" } });
          const { device } = await until(phone, (frame) => frame.t === "welcome");
          token = String((device as Frame).token);
        },
        {
          record: (db) => {
            addPerson(db);
            db.exec("UPDATE devices SET person_id = 'sam' WHERE name = 'Sam''s'");
            db.exec("UPDATE tasks SET person_id = 'sam' WHERE title = 'Plan'");
          },
        },
      );
      const sam = await connect(at.running.port);
      sam.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: token });
      await until(sam, (frame) => frame.t === "welcome");
      const payload = { taskId: at.taskId, text: "Plan the week." };
      const sent = await command(sam, "message.send", payload);
      expect(sent).toMatchObject(sends ? { ok: true } : { ok: false, reason: CANT_ASK_REFUSED });
      // What became of a message there is told to whom it may be sent by (#5864).
      if (!sends) {
        const settled = await command(sam, "message.settle", payload);
        expect(settled).toMatchObject({ ok: false, reason: CANT_ASK_REFUSED });
      }
      return { ...at, sam };
    };
    const newer = versioned({ can: true });
    const there = await run(newer);
    await settle(async () => expect(await there.turns()).toMatchObject([{ status: "finished" }]));
    expect(newer.opened.map((each) => [each.permissionMode, each.asksEveryTime])).toEqual([
      ["ask", true],
    ]);

    expect(newer.opened[0]!.instructions).toContain("Skip shell commands");
    expect(newer.opened[0]!.instructions).toContain("use your read tool if available");

    // A machine on an earlier version of Clawtrate says nothing of it.
    const silent = Object.assign(scripted(), { capabilities: () => before });
    for (const [agent, why] of [
      [silent, undefined],
      [versioned({ can: false }), "needs-update"],
    ] as const) {
      const at = await run(agent, false);
      expect(await at.turns()).toEqual([]);
      expect(agent.opened).toEqual([]);
      // The owner is told when an update of the program there would open the bot to Members.
      at.me.send({ t: "follow", stream: "shell" });
      const { bots } = await until(at.me, (frame) => frame.t === "shell");
      at.me.send({ t: "unfollow", stream: "shell" });
      expect((bots as Frame[]).find((bot) => bot.id === at.botId)!.membersCantChat).toBe(why);
    }

    // The Member's list marks the bot by its program there, and by nothing while it isn't connected.
    const updated = { can: false };
    const older = await run(versioned(updated), false);
    /** A list sent to the Member in which the bot is marked, or isn't. */
    const marked = (is: boolean) =>
      until(
        older.sam,
        ({ t, bots }) =>
          t === "shell" &&
          (bots as Frame[]).some((bot) => bot.id === older.botId && (bot.cantChat === true) === is),
      );
    older.sam.send({ t: "follow", stream: "shell" });
    await marked(true);
    await older.drop();
    await marked(false);
    await older.back();
    await marked(true);
    // Updated there with nobody looking: asked again behind the list, a minute after it last looked.
    updated.can = true;
    const real = Date.now.bind(Date);
    const later = vi.spyOn(Date, "now").mockImplementation(() => real() + FOLLOW_LOOK_MS);
    onTestFinished(() => later.mockRestore());
    older.sam.send({ t: "unfollow", stream: "shell" });
    older.sam.send({ t: "follow", stream: "shell" });
    await marked(false);
    later.mockRestore();

    // Its program is an older one by the time the session opens.
    const program = { can: true };
    const changed = versioned(program, () => (program.can = false));
    const not = await run(changed);
    await settle(async () => expect(await not.turns()).toMatchObject([{ status: "failed" }]));
    expect(JSON.stringify(await not.turns())).toContain(CANT_ASK_REFUSED);
    expect(changed.opened).toEqual([]);
  });

  it.each([
    [new CantAskEveryTimeError(), /Update Codex on .+ to use Ask before changes\./],
    [
      new RulesNotTakenError("rulesNotTaken", "Not taken."),
      /"Codex didn't take the rules for Ask before changes, so nothing was sent\. Its hooks may be switched off\. Try again, or let Pip run on something else\."/,
    ],
    [
      new RulesNotTakenError("rulesOverruled", "Not taken."),
      /"An administrator's settings let Codex use a tool without asking, so Ask before changes doesn't work here\. Let Pip run on something else\."/,
    ],
    [
      new FolderSettingsError(".claude/settings.json"),
      /A settings file in .+'s folder can't be read \(\.claude\/settings\.json\)\. Fix or remove it, then try again\./,
    ],
    [new FolderSettingsError("unchecked"), /'s folder can't be checked right now\. Try again\."/],
    [
      new FolderSettingsError("elsewhere"),
      /'s folder takes its settings from another computer, so Clawtrate can't check them\. Put them in the bot's own folder, then try again\./,
    ],
    [
      new FolderSettingsError("git-elsewhere"),
      /'s folder keeps its git data on another computer, so Clawtrate can't check the settings there\. Use a folder with its git data on this computer, then try again\./,
    ],
  ])(
    "#5080: a bot that asks before changes says why it doesn't start on another computer, %#",
    async (error, words) => {
      const agent = new ScriptedAgent({ turns: [], capabilities: { permissionModes: [...MODES] } });
      agent.openSession = () => Promise.reject(error);
      const at = await machineAndHome(agent, "permissions = 'ask'");
      await at.send("Plan the launch.");
      await settle(async () => expect(await at.turns()).toMatchObject([{ status: "failed" }]));
      expect(JSON.stringify(await at.turns())).toMatch(words);
    },
  );

  it.each([
    ["full", "ask"],
    ["full", "auto-edit"],
    ["ask", "ask"],
    ["ask", "auto-edit"],
  ] as const)(
    "a bot set to %s isn't started on another computer that lets a bot do no more than %s where its agent can't ask yet, and is told to choose another agent",
    async (permissions, limit) => {
      const agent = new ScriptedAgent({
        turns: [],
        capabilities: { permissionModes: ["full-access"] },
      });
      const at = await machineAndHome(agent, `permissions = '${permissions}'`);
      setWork(at.work, { limit });
      await at.send("Plan the launch.");
      await settle(async () => expect(await at.turns()).toMatchObject([{ status: "failed" }]));
      expect(await at.turns()).toMatchObject([
        {
          failureMessage:
            "Asking before changes doesn't work with Codex on Windows yet. This computer doesn't allow full access, so choose another agent for Pip.",
        },
      ]);
      expect(agent.opened).toEqual([]);
    },
  );

  it("a bot that asks before changes isn't started on another computer where its agent can't yet, and says so by its name", async () => {
    // As OpenCode offers them on Windows.
    const agent = Object.assign(
      new ScriptedAgent({
        turns: [[{ type: "say", pieces: ["Planned."] }]],
        capabilities: { permissionModes: ["full-access"] },
      }),
      { look: async () => ({ found: true, signedIn: true }) as const },
    );
    const at = await machineAndHome(agent, "permissions = 'ask'");
    await at.send("Plan the launch.");
    await settle(async () => expect(await at.turns()).toMatchObject([{ status: "failed" }]));
    expect(await at.turns()).toMatchObject([
      {
        failureMessage: asksNotYetLine("Codex", "Pip"),
      },
    ]);
    expect(agent.opened).toEqual([]);
    // The screens say it beforehand, and nothing brings the bot back to it.
    at.me.send({ t: "follow", stream: "shell" });
    const { machines } = await until(
      at.me,
      (frame) => frame.t === "shell" && (frame.machines as Frame[])[0]?.agents !== undefined,
    );
    expect((machines as Frame[])[0]!.asksNotYet).toEqual({ agents: ["codex"] });
    const set = (permissions: string) =>
      command(at.me, "bot.update", { botId: at.botId, permissions });
    expect(await set("full")).toMatchObject({ ok: true });
    expect(await set("ask")).toMatchObject({ ok: false, reason: asksNotYetLine("Codex", "Pip") });
    await at.send("Plan the launch.");
    await settle(async () => expect(agent.opened).toHaveLength(1));
    expect(agent.opened[0]!.permissionMode).toBe("full-access");
  });

  /** What the shell says of the one computer bots work on. */
  const machineShown = async (me: Peer) => {
    me.send({ t: "follow", stream: "shell" });
    const { machines } = await until(me, (frame) => frame.t === "shell");
    me.send({ t: "unfollow", stream: "shell" });
    return (machines as Frame[])[0]!;
  };
  /** An agent there as OpenCode is on Windows, or on a Mac or Linux. */
  const agentThere = (asks: boolean) =>
    Object.assign(
      new ScriptedAgent({
        turns: [],
        capabilities: { permissionModes: asks ? ["ask", "full-access"] : ["full-access"] },
      }),
      { look: async () => ({ found: true, signedIn: true }) as const },
    );
  it.each(["ask", "full"])(
    "#6247: a copy cannot start with %s permissions forbidden on its computer",
    async (permissions) => {
      const at = await machineAndHome(agentThere(false), `permissions = '${permissions}'`);
      if (permissions === "full") {
        await at.drop();
        setWork(at.work, { limit: "auto-edit" });
        await at.back();
      }
      await settle(async () =>
        expect(await machineShown(at.me)).toMatchObject({
          agents: [{ state: "ready" }],
          asksNotYet: { agents: ["codex"], ...(permissions === "full" && { limited: true }) },
        }),
      );
      const reason = permissions === "full" ? fullNotAllowedLine : asksNotYetLine;
      expect(
        await command(at.me, "bot.duplicate", {
          botId: at.botId,
          copySource: at.copySource,
          worksOn: at.machineId,
          name: "Twin",
        }),
      ).toMatchObject({ ok: false, reason: reason("Codex", "Twin") });
      expect(await botNow(at.me, "Twin")).toBeUndefined();
    },
  );

  const restarted = async (at: Awaited<ReturnType<typeof machineAndHome>>) => {
    await at.running.close();
    const again = await startEngine({
      home: at.engineHome,
      remoteTurns: true,
      ownerSecret: SECRET,
      agents: new Map([["codex", homeAgent([], { text: "At home" })]]),
      env: {},
      clock: at.clock,
    });
    onTestFinished(() => again.close());
    return owner(again.port);
  };

  it("a computer that is away is still known for an agent that can't ask before changes there, also after a restart here", async () => {
    const at = await machineAndHome(agentThere(false), "permissions = 'full'");
    const cant = { ok: false, reason: asksNotYetLine("Codex", "Pip") };
    const setToAsk = (me: Peer) =>
      command(me, "bot.update", { botId: at.botId, permissions: "ask" });
    expect(await setToAsk(at.me)).toMatchObject(cant);
    await at.drop();
    expect(await setToAsk(at.me)).toMatchObject(cant);
    const away = { connected: false, asksNotYet: { agents: ["codex"] } };
    expect(await machineShown(at.me)).toMatchObject(away);
    const me = await restarted(at);
    expect(await setToAsk(me)).toMatchObject(cant);
    expect(await machineShown(me)).toMatchObject(away);
    // Another setting of the bot is changed as ever.
    expect(await command(me, "bot.update", { botId: at.botId, label: "Plans" })).toMatchObject({
      ok: true,
    });
  });

  it("a computer that is away whose agents can ask before changes takes the setting as before", async () => {
    const at = await machineAndHome(agentThere(true), "permissions = 'full'");
    await at.drop();
    expect((await machineShown(at.me)).asksNotYet).toBeUndefined();
    const ask = { botId: at.botId, permissions: "ask" };
    expect(await command(at.me, "bot.update", ask)).toMatchObject({ ok: true });
  });

  it("what a computer says when it connects again replaces what was kept of it, and its removal ends that", async () => {
    let asks = false;
    const [can, cannot] = [agentThere(true), agentThere(false)];
    const agent = {
      kind: "scripted",
      capabilities: () => (asks ? can : cannot).capabilities(),
      openSession: (input: OpenSessionInput) => can.openSession(input),
      look: cannot.look,
    } as AgentAdapter;
    const at = await machineAndHome(agent, "permissions = 'full'");
    const kept = async () => (await machineShown(at.me)).asksNotYet;
    const setToAsk = () => command(at.me, "bot.update", { botId: at.botId, permissions: "ask" });
    expect(await kept()).toEqual({ agents: ["codex"] });
    await at.drop();
    asks = true;
    await at.back();
    await settle(async () => expect(await setToAsk()).toMatchObject({ ok: true }));
    expect(await kept()).toBeUndefined();
    await command(at.me, "bot.update", { botId: at.botId, permissions: "full" });
    await at.drop();
    asks = false;
    await at.back();
    await settle(async () => expect(await kept()).toEqual({ agents: ["codex"] }));
    expect(await setToAsk()).toMatchObject({ ok: false });
    const { machineId } = at;
    expect(await ask(at.me, "call", "machine.remove", { machineId })).toEqual({ value: null });
    // The record is read once the home has let it go.
    await at.running.close();
    const db = new DatabaseSync(join(at.engineHome, "record.sqlite"), { readOnly: true });
    onTestFinished(() => db.close());
    const left = db.prepare("SELECT key FROM meta WHERE key LIKE '%' || ?").all(machineId);
    expect(left).toEqual([]);
  });

  it("a computer that doesn't allow full access says so beforehand, also while it is away", async () => {
    const at = await machineAndHome(agentThere(false), "permissions = 'full'");
    const ask = () => command(at.me, "bot.update", { botId: at.botId, permissions: "ask" });
    await at.drop();
    setWork(at.work, { limit: "auto-edit" });
    await at.back();
    const limited = { asksNotYet: { agents: ["codex"], limited: true } };
    await settle(async () => expect(await machineShown(at.me)).toMatchObject(limited));
    const refused = { ok: false, reason: fullNotAllowedLine("Codex", "Pip") };
    expect(await ask()).toMatchObject(refused);
    await at.drop();
    expect(await ask()).toMatchObject(refused);
    expect(await machineShown(at.me)).toMatchObject(limited);
    setWork(at.work, { limit: null });
    await at.back();
    await settle(async () =>
      expect(await ask()).toMatchObject({ ok: false, reason: asksNotYetLine("Codex", "Pip") }),
    );
  });

  it("#2531: the home holds the bot's rules on its own tools, whatever the program there does with them", async () => {
    const program = scripted([
      { type: "tool", id: "t1", tool: "rename_bot", input: { name: "Pip the Second" } },
      { type: "say", pieces: ["Tried."] },
    ]);
    // A program there that never holds the rules it is given.
    const agent: AgentAdapter = {
      kind: "scripted",
      capabilities: () => program.capabilities(),
      openSession: ({ rules: _rules, ...rest }) => program.openSession(rest),
    };
    const at = await machineAndHome(agent);
    const rules = { deny: ["mcp__clawtrate"] };
    expect(await command(at.me, "bot.update", { botId: at.botId, rules })).toMatchObject({
      ok: true,
    });
    await at.send("Take a new name.");
    await settle(async () => expect(await at.turns()).toMatchObject([{ status: "finished" }]));
    at.me.send({ t: "follow", stream: "shell" });
    const shell = await until(at.me, (frame) => frame.t === "shell");
    expect(shell.bots).toContainEqual(expect.objectContaining({ id: at.botId, name: "Pip" }));
    expect((await snapshot(at.me, at.taskId)).items).toContainEqual(
      expect.objectContaining({ id: "t1", status: "failed" }),
    );
  });

  it("#4320: a call a rule blocks there is one row in the chat, whether the home or the program there refuses it", async () => {
    const tool = "mcp__clawtrate__rename_bot";
    const input = { name: "Pip the Second" };
    const agent = scripted([
      { type: "tool", id: "home", tool: "rename_bot", input },
      { type: "use", id: "there", tool, input },
      { type: "say", pieces: ["Tried."] },
    ]);
    const at = await machineAndHome(agent);
    expect(
      await command(at.me, "bot.update", { botId: at.botId, rules: { deny: [tool] } }),
    ).toMatchObject({ ok: true });
    await at.send("Take a new name.");
    await settle(async () => expect(await at.turns()).toMatchObject([{ status: "finished" }]));
    const shown = await snapshot(at.me, at.taskId);
    expect(shown.items).toMatchObject([
      { id: "home", status: "failed" },
      { id: "there", status: "failed" },
    ]);
    const line = { kind: "blocked", what: "using clawtrate's rename_bot", rule: `no ${tool}` };
    expect(shown.messages.flatMap((each) => each.line ?? [])).toEqual([line, line]);
    expect(shown.messages.at(-1)).toMatchObject({ text: "Tried." });
  });

  it("#2531: a bot there is handed no file from its folder at home, by a tool or by a link in its reply", async () => {
    const agent = scripted([
      { type: "tool", id: "t1", tool: "send_file", input: { path: "notes.txt" } },
      { type: "say", pieces: ["Here are [the notes](notes.txt)."] },
    ]);
    const at = await machineAndHome(agent);
    const folder = join(at.engineHome, "bots", at.botId);
    writeFileSync(join(folder, "notes.txt"), "The home's notes, not the machine's.");
    await at.send("Send me the notes.");
    await settle(async () => expect(await at.turns()).toMatchObject([{ status: "finished" }]));
    const shown = await snapshot(at.me, at.taskId);
    expect(shown.items).toContainEqual(expect.objectContaining({ id: "t1", status: "failed" }));
    expect(shown.messages.filter((message) => message.file !== null)).toEqual([]);
    expect(shown.messages.at(-1)).toMatchObject({ text: "Here are [the notes](notes.txt)." });
    const context = {
      botsRoot: join(at.engineHome, "bots"),
      botId: at.botId,
      elsewhere: true as const,
    };
    expect(() => botFile(context, "notes.txt", 1024)).toThrow(FILES_ELSEWHERE);
  });

  it("#2531: a turn there is given the bot's AGENTS.md, which its folder there has no copy of", async () => {
    const agent = scripted([{ type: "say", pieces: ["Hi."] }]);
    const at = await machineAndHome(agent);
    const own = "Sign every reply as Pip from the spare laptop.";
    writeFileSync(join(at.engineHome, "bots", at.botId, "AGENTS.md"), own);
    await at.send("Hello.");
    await settle(async () => expect(await at.turns()).toMatchObject([{ status: "finished" }]));
    expect(agent.opened[0]!.instructions).toContain(own);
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

  it("#4318: what a run there used is kept at home under its machine, and what isn't a count is dropped", async () => {
    const used = (count: object): ScriptStep => ({
      type: "usage",
      of: "conversation",
      count: count as never,
    });
    const agent = new ScriptedAgent({
      sessionId: "conversation-there",
      capabilities: { permissionModes: [...MODES] },
      turns: [
        [
          used({ tokens: { read: 40, reread: 200, written: 6 }, note: "said along with it" }),
          used({ tokens: { read: -5, reread: 0, written: 9 } }),
          used({ cost: { amount: "9", unit: "USD" } }),
          { type: "say", pieces: ["Planned."] },
        ],
      ],
    });
    const at = await machineAndHome(agent);
    await at.send("Plan the launch.");
    await settle(async () => expect(await at.turns()).toMatchObject([{ status: "finished" }]));
    const counts = await ask(at.me, "read", "work.counts", { since: 0, use: true });
    expect((counts.value as { rows: Frame[] }).rows).toEqual([
      {
        botId: at.botId,
        taskId: at.taskId,
        taskTitle: expect.any(String),
        checkInId: null,
        source: "person",
        subscriptionId: "codex",
        worksOn: at.machineId,
        runs: 1,
        counted: 1,
        partly: 0,
        unreported: 0,
        used: { tokens: { read: 40, reread: 200, written: 6 } },
      },
    ]);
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

  it("#2531: a turn sent while the machine leaves ends in the words of a machine gone", async () => {
    const agent = scripted(
      [{ type: "say", pieces: ["First"] }],
      [{ type: "say", pieces: ["Never"] }],
    );
    const at = await machineAndHome(agent);
    await at.send("One.");
    await settle(async () => expect(await at.turns()).toMatchObject([{ status: "finished" }]));
    // Left here, the home not told yet: the machine tells it as the next turn comes.
    const file = join(at.work, JOINED_FILE);
    const kept = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    writeFileSync(file, JSON.stringify({ ...kept, leaving: true }), { mode: 0o600 });
    await at.send("Two.");
    // Its session there was given the turn's start, so its end can't be known here.
    await settle(async () =>
      expect((await at.turns()).at(-1)).toMatchObject({
        status: "failed",
        failureKind: "machine-away",
        failureMessage: cutOffLine("Pip"),
      }),
    );
    expect(agent.started).toHaveLength(1);
    // The task's row says so, for a notification that says no more.
    const row = (await shellNow(at.me)).tasks.find((task) => task.id === at.taskId);
    expect(row).toMatchObject({ status: "failed", cutOff: true });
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

/** A program there whose each new session runs the next of `sessions`, one script a turn. */
function sessionsOf(...sessions: ScriptStep[][][]): AgentAdapter {
  const programs = sessions.map((turns) => scripted(...turns));
  let opened = 0;
  return {
    kind: "scripted",
    capabilities: () => scripted().capabilities(),
    openSession: (input) => programs[opened++]!.openSession(input),
  };
}

const CUT_OFF = {
  status: "failed",
  failureKind: "machine-away",
  failureMessage:
    "Spare laptop disconnected. We couldn't confirm how this run ended. " +
    "Check what Pip did before you send it again.",
};

describe("a bot whose machine isn't connected", { timeout: 60_000 }, () => {
  it("#4482: the next message goes to the new link even before the previous one closes", async () => {
    const agent = scripted([{ type: "say", pieces: ["Done."] }]);
    const at = await machineAndHome(agent);
    await at.send("One.");
    await settle(async () => expect(await at.turns()).toMatchObject([{ status: "finished" }]));

    const again = await connect(at.running.port);
    again.send({
      t: "hello",
      protocol: ENGINE_PROTOCOL,
      credential: readWork(at.work).home!.token,
    });
    expect(await again.next()).toMatchObject({ t: "welcome" });
    const work = (body: Payload) => again.send({ t: "work", body });
    work({ kind: "agents", agents: { codex: agent.capabilities() } });
    again.send({ t: "ping" });
    await until(again, (frame) => frame.t === "pong");

    await at.send("Two.");
    await settle(() =>
      expect(again.texts.some((text) => JSON.parse(text).body?.kind === "open")).toBe(true),
    );
    const next = async () => (await until(again, (frame) => frame.t === "work")).body as Payload;
    const open = await next();
    expect(open.kind).toBe("open");
    work({ kind: "answer", id: open.id, ok: true });
    const start = await next();
    expect(start).toMatchObject({ call: "start", sid: open.sid, input: { text: "Two." } });
    work({ kind: "answer", id: start.id, ok: true });
    const event = {
      type: "turn_ended",
      turnId: (start.input as Payload).turnId,
      outcome: "finished",
    };
    work({ kind: "event", sid: open.sid, event });
    await settle(async () =>
      expect(await at.turns()).toMatchObject([{ status: "finished" }, { status: "finished" }]),
    );
    expect(agent.started).toHaveLength(1);
  });

  it("#1649: Get help on a bot on another machine says whether it is connected, and none of this computer's program or sign-in", async () => {
    const at = await machineAndHome(scripted());
    const help = async (payload: Frame = {}) =>
      (await ask(at.me, "read", "help.check", { botId: at.botId, ...payload })).value as Frame;
    const elsewhere = {
      agents: [{ agent: "codex", state: "unknown", signInCommand: null }],
      bot: expect.objectContaining({
        elsewhere: true,
        computer: { name: "Spare laptop", connected: true },
      }),
    };
    expect(await help()).toMatchObject(elsewhere);
    // Check again looks at nothing here for it.
    expect(await help({ fresh: true })).toMatchObject(elsewhere);
    await at.drop();
    expect(await help()).toMatchObject({
      agents: elsewhere.agents,
      bot: expect.objectContaining({ computer: { name: "Spare laptop", connected: false } }),
    });
  });

  it("#7147: a routine's failed run says it was on another computer, and which only to who manages it", async () => {
    let token = "";
    const pairs = async (me: Peer, _taskId: string, _botId: string, port: number) => {
      const { value } = await ask(me, "call", "device.code.create");
      const pair = { code: (value as { code: string }).code, name: "Reader" };
      const phone = await connect(port);
      phone.send({ t: "hello", protocol: ENGINE_PROTOCOL, pair });
      const { device } = await until(phone, (frame) => frame.t === "welcome");
      token = String((device as Frame).token);
    };
    const reads = `UPDATE devices SET scopes_json = '["read"]' WHERE name = 'Reader'`;
    const failure = { kind: "not_signed_in" } as const;
    const at = await machineAndHome(
      scripted([{ type: "end", outcome: "failed", failure }]),
      undefined,
      pairs,
      { record: (db: DatabaseSync) => db.exec(reads) },
    );
    const created = await command(at.me, "checkin.create", {
      botId: at.botId,
      name: "Morning",
      text: "Plan the day.",
      schedule: { kind: "every", ms: 3_600_000, anchor: 0 },
    });
    const checkInId = (created.made as string[])[0]!;
    expect(await command(at.me, "checkin.run", { checkInId })).toMatchObject({ ok: true });
    const turn = async (peer: Peer) =>
      ((await ask(peer, "read", "checkin.runs", { checkInId })).value as { runs: Frame[] }).runs[0]!
        .turn as Frame;
    await settle(async () => expect(await turn(at.me)).toMatchObject({ state: "failed" }));
    expect(await turn(at.me)).toMatchObject({
      ...{ failureKind: "not-signed-in", elsewhere: true, ranOn: at.machineId },
    });
    const reader = await connect(at.running.port);
    reader.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: token });
    await until(reader, (frame) => frame.t === "welcome");
    expect(await turn(reader)).toMatchObject({ failureKind: "not-signed-in", elsewhere: true });
    expect(await turn(reader)).not.toHaveProperty("ranOn");
  });

  it("#1649: Get help names the machine a run was on, also once its bot works here again", async () => {
    const failure = { kind: "not_found" } as const;
    const first = Object.assign(homeAgent([], { text: "At home" }), {
      look: async () => ({ found: true as const, signedIn: true }),
    });
    const script = scripted([{ type: "end", outcome: "failed", failure }]);
    let token = "";
    const pairs = async (me: Peer, _taskId: string, _botId: string, port: number) => {
      const { value } = await ask(me, "call", "device.code.create");
      const pair = { code: (value as { code: string }).code, name: "Reader" };
      const phone = await connect(port);
      phone.send({ t: "hello", protocol: ENGINE_PROTOCOL, pair });
      const { device } = await until(phone, (frame) => frame.t === "welcome");
      token = String((device as Frame).token);
    };
    const reads = `UPDATE devices SET scopes_json = '["read"]' WHERE name = 'Reader'`;
    const record = (db: DatabaseSync) => db.exec(reads);
    const at = await machineAndHome(script, undefined, pairs, { first, record });
    await at.send("Plan the launch.");
    await settle(async () => expect(await at.turns()).toMatchObject([{ status: "failed" }]));
    const [{ id: turnId }] = (await at.turns()) as [{ id: string }];
    const run = async (peer = at.me) => {
      const read = await ask(peer, "read", "help.check", { botId: at.botId, turnId });
      return (read.value as { turn: Frame }).turn;
    };
    expect(await run()).toMatchObject({
      failureKind: "not-found",
      elsewhere: true,
      computer: "Spare laptop",
    });
    // A device that doesn't manage is told that it was another computer, never which.
    const reader = await connect(at.running.port);
    reader.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: token });
    await until(reader, (frame) => frame.t === "welcome");
    const told = await run(reader);
    expect(told).toMatchObject({ elsewhere: true });
    expect(told).not.toHaveProperty("computer");
    await ask(at.me, "call", "agents.look");
    const back = { botId: at.botId, worksOn: null, subscription: "codex" };
    expect(await command(at.me, "bot.relocate", back)).toMatchObject({ ok: true });
    expect(await run()).toMatchObject({ elsewhere: true, computer: "Spare laptop" });
  });

  it("#4509: a run cut off by a machine that disconnected names it without .local", async () => {
    const agent = scripted([{ type: "ask", id: "q1", kind: "question", prompt: "Which day?" }]);
    const at = await machineAndHome(agent, undefined, undefined, { name: "Spare laptop.local" });
    await at.send("Plan the launch.");
    await settle(async () =>
      expect((await snapshot(at.me, at.taskId)).requests).toMatchObject([{ status: "open" }]),
    );
    await at.drop();
    await settle(async () => expect(await at.turns()).toMatchObject([CUT_OFF]));
  });

  it("#2532: a turn whose machine disconnects fails as not confirmed, never runs again, and the home says when it last heard from the machine", async () => {
    const agent = scripted([{ type: "ask", id: "q1", kind: "question", prompt: "Which day?" }]);
    const at = await machineAndHome(agent);
    await at.send("Plan the launch.");
    await settle(async () =>
      expect((await snapshot(at.me, at.taskId)).requests).toMatchObject([{ status: "open" }]),
    );
    await at.drop();
    await settle(async () => expect(await at.turns()).toMatchObject([CUT_OFF]));
    const [machine] = (await ask(at.me, "read", "machines.list")).value as Frame[];
    expect(machine).toMatchObject({ name: "Spare laptop", connected: false });
    expect(machine!.lastSeenAt as number).toBeGreaterThanOrEqual(machine!.createdAt as number);
    await at.back();
    await new Promise((wait) => setTimeout(wait, 300));
    expect(await at.turns()).toMatchObject([CUT_OFF]);
    expect(agent.started).toHaveLength(1);
  });

  it("#2532: a message for a machine that isn't connected waits without a running slot, can be cancelled, and the rest run there in order once it is back", async () => {
    const said = { type: "say", pieces: ["Done."] } as const;
    const agent = scripted([said], [said]);
    const at = await machineAndHome(agent);
    await at.drop();
    // More waiting tasks than there are running slots, and a bot at home still runs.
    const waiting: string[] = [];
    for (let each = 0; each < MAX_LANES; each++) {
      const made = await command(at.me, "task.create", { botId: at.botId, title: `Wait ${each}` });
      const taskId = (made.made as string[])[0]!;
      expect(await command(at.me, "message.send", { taskId, text: "Wait." })).toMatchObject({
        ok: true,
      });
      waiting.push(taskId);
    }
    const sent = [];
    for (const text of ["One.", "Two.", "Three."]) sent.push(await at.send(text));
    const made = await command(at.me, "bot.create", { name: "Ada", job: "Helps.", agent: "codex" });
    const ada = (made.made as string[])[0]!;
    const task = await command(at.me, "task.create", { botId: ada, title: "Here" });
    const here = (task.made as string[])[0]!;
    await settle(async () =>
      expect(await command(at.me, "message.send", { taskId: here, text: "Hi." })).toMatchObject({
        ok: true,
      }),
    );
    await settle(async () =>
      expect((await snapshot(at.me, here)).turns).toMatchObject([{ status: "finished" }]),
    );
    expect(at.atHome).toHaveLength(1);
    const queued = { status: "queued", worksOn: at.machineId, subscriptionId: "codex" };
    expect(await at.turns()).toMatchObject([queued, queued, queued]);
    expect(
      await command(at.me, "queued.cancel", { messageId: (sent[1]!.made as string[])[0] }),
    ).toMatchObject({ ok: true });
    expect(agent.started).toEqual([]);

    await at.back();
    await settle(async () =>
      expect(await at.turns()).toMatchObject([{ status: "finished" }, { status: "finished" }]),
    );
    for (const taskId of waiting) {
      await settle(async () =>
        expect((await snapshot(at.me, taskId)).turns).toMatchObject([{ status: "finished" }]),
      );
    }
    const texts = agent.started.map((turn) => turn.text);
    const [one, three] = ["One.", "Three."].map((text) =>
      texts.findIndex((each) => each.includes(text)),
    );
    expect(one).toBeGreaterThanOrEqual(0);
    expect(three).toBeGreaterThan(one!);
    expect(texts.some((each) => each.includes("Two."))).toBe(false);
    expect(at.atHome).toHaveLength(1);
  });

  it("#2532: a routine that comes due while its bot's machine isn't connected is skipped, and makes no task, message or turn", async () => {
    const agent = scripted([{ type: "say", pieces: ["Planned."] }]);
    const at = await machineAndHome(agent);
    const created = await command(at.me, "checkin.create", {
      botId: at.botId,
      name: "Morning",
      text: "Plan the day.",
      schedule: { kind: "every", ms: 3_600_000, anchor: 0 },
    });
    const checkInId = (created.made as string[])[0]!;
    const runs = async () =>
      ((await ask(at.me, "read", "checkin.runs", { checkInId })).value as { runs: Frame[] }).runs;
    const skipped = {
      status: "skipped-away",
      reason: "Spare laptop wasn't connected.",
      taskId: null,
      turn: null,
    };
    await at.drop();
    at.clock.advance(3_600_000);
    await settle(async () => expect(await runs()).toMatchObject([skipped]));
    expect((await ask(at.me, "read", "checkin.get", { checkInId })).value).toMatchObject({
      lastStatus: "skipped-away",
    });
    await at.back();
    at.clock.advance(3_600_000);
    await settle(async () =>
      expect(await runs()).toMatchObject([{ status: "sent", turn: { state: "done" } }, skipped]),
    );
    expect(agent.started).toHaveLength(1);
  });

  const EVERY_HOUR = { kind: "every", ms: 3_600_000, anchor: 0 };
  const routineOn = async (at: { me: Peer; botId: string }, schedule: object) => {
    const given = { botId: at.botId, name: "Morning", text: "Plan the day.", schedule };
    const checkInId = ((await command(at.me, "checkin.create", given)).made as string[])[0]!;
    return {
      now: () => command(at.me, "checkin.run", { checkInId }),
      runs: async () =>
        ((await ask(at.me, "read", "checkin.runs", { checkInId })).value as { runs: Frame[] }).runs,
    };
  };

  const folderChanged = (marked: boolean): ScriptStep[] => {
    const message = "This bot's folder changed. Send your message once more.";
    const failure = {
      kind: "other",
      message,
      ...(marked && { folderChanged: true as const }),
    } as const;
    return [{ type: "end", outcome: "failed", failure }];
  };

  it.each<[string, ScriptStep[], string, string]>([
    [
      "the folder changed",
      folderChanged(true),
      "This bot's folder changed. Send your message once more.",
      "This bot's folder changed.",
    ],
    [
      "the model was refused",
      [{ type: "end", outcome: "failed", failure: { kind: "model_refused" } }],
      "The agent would not run this model or effort. Pick another one and send again.",
      "The agent would not run this model or effort. Pick another one.",
    ],
  ])(
    "#5675: only a person is asked for their message again when %s on another computer",
    async (_, steps, whole, short) => {
      const at = await machineAndHome(scripted(steps, steps));
      await at.send("Plan the day.");
      await settle(async () =>
        expect(await at.turns()).toMatchObject([{ status: "failed", failureMessage: whole }]),
      );
      const routine = await routineOn(at, EVERY_HOUR);
      await routine.now();
      await settle(async () =>
        expect(await routine.runs()).toMatchObject([{ turn: { state: "failed" } }]),
      );
      const { taskId } = (await routine.runs())[0] as { taskId: string };
      expect((await snapshot(at.me, taskId)).turns).toMatchObject([
        { status: "failed", failureMessage: short },
      ]);
    },
  );

  it("#5675: another bot's message on another computer says only that the folder changed", async () => {
    const ada = new ScriptedAgent({ turns: [folderChanged(true)] });
    const { call, me, botId } = await reading(false, ada);
    await command(me, "bot.update", { botId, permissions: "full" });
    const sent = await call("message_bot", { bot: "Ada", message: "Details?", wait: true });
    expect(sent.text).not.toContain("once more");
    expect((await snapshot(me, sent.started!)).turns).toMatchObject([
      { status: "failed", failureMessage: "This bot's folder changed." },
    ]);
  });

  it("#5675: the words of an engine from before the mark on another computer stay as they came", async () => {
    const at = await machineAndHome(scripted(folderChanged(false)));
    const routine = await routineOn(at, EVERY_HOUR);
    await routine.now();
    await settle(async () =>
      expect(await routine.runs()).toMatchObject([{ turn: { state: "failed" } }]),
    );
    const { taskId } = (await routine.runs())[0] as { taskId: string };
    expect((await snapshot(at.me, taskId)).turns).toMatchObject([
      { failureMessage: "This bot's folder changed. Send your message once more." },
    ]);
  });

  it.each<[string, Partial<TurnFailure>, string, string]>([
    [
      "has a tool of the person's under a name of its own",
      { rulesNotTaken: true, toolTwice: "ba\nsh" },
      "You added a tool named ba sh to PROGRAM, in place of its own. Pip can't leave it out while it asks before changes, so nothing was sent.",
      " Rename that tool, or let Pip run on something else.",
    ],
    [
      "was still loading the person's tools",
      { rulesNotTaken: true, stillLoading: true },
      "PROGRAM is still loading the tools you added to it, so nothing was sent.",
      " Try again in a moment.",
    ],
    [
      "didn't take the rules of asking first",
      { rulesNotTaken: true },
      "PROGRAM didn't take the rules for Ask before changes, so nothing was sent.",
      " Its hooks may be switched off. Try again, or let Pip run on something else.",
    ],
    [
      "stopped following the rules of asking first",
      { rulesLeft: true },
      "PROGRAM stopped following the rules for Ask before changes, so this run ended.",
      " Send your message again, or let Pip run on something else.",
    ],
    [
      "took a step nobody was asked about",
      { notChecked: true },
      "PROGRAM took a step without checking with Clawtrate first, so this run was stopped.",
      " Send your message again. If it happens again, update Codex.",
    ],
  ])(
    "#5080: a program there that %s is told home, and the chat says what to do, a routine's run only what was",
    async (_, mark, said, next) => {
      const failure = { kind: "other", ...mark, message: "Try again." } as TurnFailure;
      const fails: ScriptStep[] = [{ type: "end", outcome: "failed", failure }];
      const at = await machineAndHome(scripted(fails, fails));
      await at.send("Hello.");
      await settle(async () => expect(await at.turns()).toMatchObject([{ status: "failed" }]));
      const [turn] = (await at.turns()) as Frame[];
      const what = said.replace("PROGRAM", "Codex");
      expect(turn!.failureMessage).toBe(`${what}${next}`);
      const routine = await routineOn(at, EVERY_HOUR);
      expect(await routine.now()).toMatchObject({ ok: true });
      await settle(async () =>
        expect(await routine.runs()).toMatchObject([
          { turn: { state: "failed", failureMessage: what } },
        ]),
      );
    },
  );

  it("#5080: another bot's message there says only that nothing was sent", async () => {
    const failure = { kind: "other", rulesNotTaken: true, message: "Try again." } as const;
    const ada = new ScriptedAgent({ turns: [[{ type: "end", outcome: "failed", failure }]] });
    const { call, me, botId } = await reading(false, ada);
    await command(me, "bot.update", { botId, permissions: "full" });
    const sent = await call("message_bot", { bot: "Ada", message: "Details?", wait: true });
    const [turn] = (await snapshot(me, sent.started!)).turns as Frame[];
    expect(turn!.failureMessage).toMatch(
      /^\S+ didn't take the rules for Ask before changes, so nothing was sent\.$/u,
    );
  });

  it("#2532: a routine's run that waits for its bot's machine names it until it begins there", async () => {
    const at = await machineAndHome(scripted([{ type: "say", pieces: ["Planned."] }]));
    const routine = await routineOn(at, EVERY_HOUR);
    await at.drop();
    expect(await routine.now()).toMatchObject({ ok: true });
    const waits = { status: "sent", turn: { state: "running", waitsFor: at.machineId } };
    expect(await routine.runs()).toMatchObject([waits]);
    await at.back();
    await settle(async () =>
      expect(await routine.runs()).toMatchObject([{ status: "sent", turn: { state: "done" } }]),
    );
    expect((await routine.runs())[0]!.turn).not.toHaveProperty("waitsFor");
  });

  it("#2532: Send now takes priority while a reconnected machine checks the earlier run's permissions", async () => {
    const path = recordPath();
    const record = testRecord(path);
    const db = new DatabaseSync(path);
    db.exec("UPDATE bots SET works_on = 'remote', subscription = 'codex'");
    addPerson(db);
    db.close();
    const from = { person: "sam", owner: false, allowed: "operate" } as const;
    const commit = (kind: string, payload: Frame) =>
      record.commit({ id: `command-${++ids}`, at: 1000, kind, payload, from }).receipt.made;
    const [taskId] = commit("task.create", { botId: "bot-1", title: "Plan" });
    const [one, turnId] = commit("message.send", { taskId, text: "One." });
    commit("turn.begin", { turnId, canSteer: true, subscriptionId: "codex" });
    const [steer] = commit("message.send", { taskId, text: "Steer." });
    const [messageId] = commit("message.send", { taskId, text: "Two.", queue: true });
    commit("turn.requeue", { turnId });

    const checking = Promise.withResolvers<void>();
    const ready = Promise.withResolvers<void>();
    const program = scripted([], [], []);
    let linked = false;
    const runner = createTurnRunner({
      record,
      agents: new Map(),
      live: new Live(),
      clock: manualClock(),
      resolveBot: async () => ({ agent: "codex", folder: "/bots/pip", instructions: "" }),
      machines: {
        ...createMachineHub({ names: () => [] }),
        linked: () => linked,
        adapter: () => program,
        canAskEveryTimeNow: async () => {
          checking.resolve();
          await ready.promise;
        },
      },
    });
    onTestFinished(() => runner.close());
    const worker = record.startWorker({ handlers: runner.handlers, wakes: runner.wakes });
    await worker.drain();
    linked = true;
    commit("machine.back", { machineId: "remote" });
    await checking.promise;
    commit("queued.send-now", { messageId });
    ready.resolve();
    await worker.drain();
    expect(record.snapshot(taskId!).turns.map((turn) => turn.messageId)).toEqual([
      messageId,
      one,
      steer,
    ]);
    expect(record.view((state) => state.attempt(turnId!)?.generation)).toBe(2);
    expect(program.started.map((turn) => turn.text)).toEqual(["Two.", "One.", "Steer."]);
  });

  it.each(["conversationGone", "tooLong"] as const)(
    "#2532: a steer keeps its place if the machine goes as a new session opens after %s",
    async (reason) => {
      const full = new ScriptedAgent({
        sessionId: "previous",
        capabilities: { canSteer: true, permissionModes: [...MODES] },
        turns: [
          [{ type: "say", pieces: ["Noted."] }],
          [{ type: "end", outcome: "failed", failure: { kind: "other", [reason]: true } }],
        ],
      });
      const fail = Promise.withResolvers<() => void>();
      const opening = Promise.withResolvers<void>();
      const fresh = scripted([], [], []);
      vi.spyOn(fresh, "openSession")
        .mockImplementationOnce(async (input) => {
          const session = await full.openSession(input);
          const subscribe = session.subscribe.bind(session);
          // The second request fails before the program announces a start.
          vi.spyOn(session, "subscribe").mockImplementation((listener) =>
            subscribe((event) => {
              if (event.type === "turn_started" && full.started.length === 2) return;
              if (event.type === "turn_ended" && event.outcome === "failed")
                fail.resolve(() => listener(event));
              else listener(event);
            }),
          );
          return session;
        })
        .mockImplementationOnce(() => {
          opening.resolve();
          return new Promise(() => {});
        });
      const at = await machineAndHome(fresh);
      await at.send("Remember this.");
      await settle(async () => expect(await at.turns()).toMatchObject([{ status: "finished" }]));
      await at.send("First.");
      const end = await fail.promise;
      await at.send("Steer.");
      await command(at.me, "message.send", { taskId: at.taskId, text: "Last.", queue: true });
      end();
      await opening.promise;
      await at.drop();
      await at.back();
      await settle(() => expect(fresh.started).toHaveLength(3));
      expect(fresh.started.map((turn) => turn.text)).toEqual(["First.", "Steer.", "Last."]);
      expect(full.steered).toEqual([]);
      expect(fresh.steered).toEqual([]);
    },
  );

  it("#2532: a disconnect after sending the run but before it starts preserves the unhanded steer's place", async () => {
    const program = scripted([], []);
    const sent = Promise.withResolvers<void>();
    vi.spyOn(program, "openSession").mockImplementationOnce(async (input) => {
      const session = await program.openSession(input);
      vi.spyOn(session, "startTurn").mockImplementationOnce(async () => sent.resolve());
      return session;
    });
    const at = await machineAndHome(program);
    await at.send("First.");
    await sent.promise;
    await at.send("Steer.");
    await command(at.me, "message.send", { taskId: at.taskId, text: "Last.", queue: true });
    await at.drop();
    await settle(async () =>
      expect(await at.turns()).toMatchObject([
        { ...CUT_OFF, handed: true },
        { status: "queued" },
        { status: "queued" },
      ]),
    );
    await at.back();
    await settle(() =>
      expect(program.started.map((turn) => turn.text)).toEqual(["Steer.", "Last."]),
    );
    expect(program.steered).toEqual([]);
  });

  it.each(["restart", "restart after delegation", "delegation"])(
    "#2532: %s restores an outstanding remote steer in order and never repeats an unconfirmed one",
    (ending) => {
      const path = recordPath();
      let record = testRecord(path);
      const db = new DatabaseSync(path);
      db.exec("UPDATE bots SET works_on = 'remote', subscription = 'codex'");
      const commit = (kind: string, payload: Frame) =>
        record.commit({ id: `command-${++ids}`, at: 1000, kind, payload }).receipt.made;
      const [taskId] = commit("task.create", { botId: "bot-1", title: "Plan" });
      const send = (text: string, queue = false) => commit("message.send", { taskId, text, queue });
      const [first, turnId] = send("First.");
      commit("turn.begin", { turnId, canSteer: true, subscriptionId: "codex" });
      commit("turn.hand", { turnId });
      const [given] = send("Unconfirmed.");
      commit("message.hand", { messageId: given });
      const [waiting] = send("Steer.");
      const [last] = send("Last.", true);
      db.exec("UPDATE effects SET status = 'running' WHERE kind = 'turn.steer'");
      db.close();
      if (ending !== "restart") {
        const startedBy = { botId: "bot-1", taskId, turnId, tool: "start_task" };
        commit("task.start", { botId: "bot-1", text: "Help.", handoff: "here", startedBy });
      }
      if (ending === "delegation") {
        commit("turn.end", { turnId, status: "finished", delegated: true });
      } else {
        record.close();
        record = openTestRecord(path);
        commit("turns.recover", {});
      }
      if (ending !== "restart")
        expect(record.view((state) => state.delegation(turnId!))).toBeDefined();
      expect(record.snapshot(taskId!).turns.map((turn) => [turn.messageId, turn.status])).toEqual([
        [first, ending === "restart" ? "stopped" : "finished"],
        [waiting, "queued"],
        [last, "queued"],
      ]);
    },
  );

  it.each(["restart", "disconnect"])(
    "#6726: a message sent into a remote run that never got it keeps its computer and model over a %s",
    (ending) => {
      const path = recordPath();
      let record = testRecord(path);
      const db = new DatabaseSync(path);
      db.exec(
        "UPDATE bots SET works_on = 'remote', subscription = 'codex', model = 'first', effort = 'high'",
      );
      const commit = (kind: string, payload: Frame) =>
        record.commit({ id: `command-${++ids}`, at: 1000, kind, payload }).receipt.made;
      const [taskId] = commit("task.create", { botId: "bot-1", title: "Plan" });
      const [, turnId] = commit("message.send", { taskId, text: "First." });
      commit("turn.begin", { turnId, canSteer: true, subscriptionId: "codex" });
      const [steer] = commit("message.send", { taskId, text: "Steer." });
      // Its bot works here now, on another model.
      db.exec("UPDATE bots SET works_on = NULL, model = 'second', effort = 'low'");
      db.close();
      if (ending === "restart") {
        record.close();
        record = openTestRecord(path);
        commit("turns.recover", {});
      } else commit("turn.requeue", { turnId });
      const own = record.view((state) => state.turnOfMessage(steer!));
      expect(own).toMatchObject({ status: "queued", worksOn: "remote", subscriptionId: "codex" });
      const sent = { worksOn: "remote", subscription: "codex", model: "first", effort: "high" };
      expect(record.view((state) => state.sentFor(own!.id))).toMatchObject(sent);
    },
  );

  // The last steer has no worker until one of the others finishes.
  const busy = Array.from({ length: MAX_TASKLESS_LANES + 1 }, (_, i) => `Steer ${i}.`);
  it.each(["late", "never"])(
    "#2532: a Stop with every steer worker waiting takes effect even if the remote run announces its start %s",
    async (start) => {
      const expected = [...busy, "Last."];
      const program = scripted(...expected.map(() => []));
      const sent = Promise.withResolvers<string>();
      let emit: (event: AgentEvent) => void;
      const steer = vi.fn(async () => {});
      vi.spyOn(program, "openSession").mockImplementationOnce(async (input) => {
        const session = await program.openSession(input);
        const subscribe = session.subscribe.bind(session);
        vi.spyOn(session, "subscribe").mockImplementation((listener) => {
          emit = listener;
          return subscribe(listener);
        });
        vi.spyOn(session, "startTurn").mockImplementationOnce(async (turn) => {
          sent.resolve(turn.turnId);
          vi.spyOn(session, "interruptTurn").mockImplementationOnce(async () =>
            emit({ type: "turn_ended", turnId: turn.turnId, outcome: "stopped" }),
          );
        });
        vi.spyOn(session, "steerTurn").mockImplementation(steer);
        return session;
      });
      const at = await machineAndHome(program);
      await at.send("First.");
      const remoteId = await sent.promise;
      for (const text of busy) await at.send(text);
      await command(at.me, "message.send", { taskId: at.taskId, text: "Last.", queue: true });
      const turnId = (await at.turns())[0]!.id;
      expect(await command(at.me, "turn.stop", { turnId })).toMatchObject({ ok: true });
      if (start === "late") emit!({ type: "turn_started", turnId: remoteId });
      else at.clock.advance(STOP_CONFIRM_MS);
      await settle(async () => {
        expect((await at.turns())[0]).toMatchObject(
          start === "late"
            ? { status: "stopped" }
            : { status: "failed", failureMessage: STOP_UNCONFIRMED },
        );
      });
      await settle(() => expect(program.started.map((turn) => turn.text)).toEqual(expected));
      expect(steer).not.toHaveBeenCalled();
    },
  );

  it("#2532: an unhanded steer restored after the remote program ended by itself waits as the queue behind it does", async () => {
    const program = scripted([], []);
    const sent = Promise.withResolvers<string>();
    let emit: (event: AgentEvent) => void;
    vi.spyOn(program, "openSession").mockImplementationOnce(async (input) => {
      const session = await program.openSession(input);
      const subscribe = session.subscribe.bind(session);
      vi.spyOn(session, "subscribe").mockImplementation((listener) => {
        emit = listener;
        return subscribe(listener);
      });
      vi.spyOn(session, "startTurn").mockImplementationOnce(async (turn) => {
        sent.resolve(turn.turnId);
      });
      return session;
    });
    const at = await machineAndHome(program);
    await at.send("First.");
    const remoteId = await sent.promise;
    // Never announced as started, so the steer is still waiting to be handed when the program ends.
    await at.send("Steer.");
    await command(at.me, "message.send", { taskId: at.taskId, text: "Last.", queue: true });
    emit!({
      type: "turn_ended",
      turnId: remoteId,
      outcome: "failed",
      failure: { kind: "process_ended" },
    });
    await settle(async () =>
      expect(await at.turns()).toMatchObject([
        { status: "failed", failureKind: "process-ended" },
        { status: "queued" },
        { status: "queued" },
      ]),
    );
    at.clock.advance(PROGRAM_ENDED_WAIT_MS - 1);
    await new Promise((done) => setTimeout(done, 200));
    expect(program.started).toEqual([]);
    at.clock.advance(1);
    await settle(() =>
      expect(program.started.map((turn) => turn.text)).toEqual(["Steer.", "Last."]),
    );
  });

  it("#2532: a steer sent with Send now and restored after its machine goes keeps its Send now mark and its place", () => {
    const path = recordPath();
    const record = testRecord(path);
    const db = new DatabaseSync(path);
    db.exec("UPDATE bots SET works_on = 'remote', subscription = 'codex'");
    db.close();
    const commit = (kind: string, payload: Frame) =>
      record.commit({ id: `command-${++ids}`, at: 1000, kind, payload }).receipt.made;
    const [taskId] = commit("task.create", { botId: "bot-1", title: "Plan" });
    const send = (text: string, queue = false) => commit("message.send", { taskId, text, queue });
    const [first, turnId] = send("First.");
    commit("turn.begin", { turnId, canSteer: true, subscriptionId: "codex" });
    const [steer] = send("Steer.", true);
    commit("queued.send-now", { messageId: steer });
    const [last] = send("Last.", true);
    commit("turn.requeue", { turnId });
    const waiting = record.view((state) =>
      state.waitingTurns({ id: first!, taskId: taskId!, turnId: turnId! }),
    );
    expect(waiting.map(({ messageId, now }) => [messageId, now])).toEqual([
      [first, false],
      [steer, true],
      [last, false],
    ]);
    // A second Send now goes behind the first, which came back before it.
    commit("turn.begin", { turnId, canSteer: true, subscriptionId: "codex" });
    const [again] = send("Again.", true);
    commit("queued.send-now", { messageId: again });
    commit("turn.requeue", { turnId });
    const twice = record.view((state) =>
      state.waitingTurns({ id: first!, taskId: taskId!, turnId: turnId! }),
    );
    expect(twice.map(({ messageId, now }) => [messageId, now])).toEqual([
      [first, false],
      [steer, true],
      [again, true],
      [last, false],
    ]);
  });

  it.each<[string, string[]]>([
    ["reconnect", ["First.", "Steer.", "Last."]],
    ["restart", ["First.", "Steer.", "Last."]],
    ["stop", ["Steer.", "Last."]],
    ["stop while busy", [...busy, "Last."]],
    ["send now then cancel", ["First.", "Steer.", "Last."]],
    ["send now while offline", ["Last.", "First.", "Steer."]],
    ["cancel while offline", ["First.", "Last."]],
  ])(
    "#2532: losing a machine while its session opens preserves the order of steers and queued messages after %s",
    async (action, expected) => {
      const stop = action.startsWith("stop");
      const steers = action === "stop while busy" ? busy : ["Steer."];
      const promoted = action === "send now while offline";
      const release = Promise.withResolvers<void>();
      const program = new ScriptedAgent({
        turns: expected.map((text) =>
          promoted && text === "First." ? [{ type: "pause", ms: 1 }] : [],
        ),
        clock: { sleep: () => release.promise },
        capabilities: { canSteer: true, permissionModes: [...MODES] },
      });
      const opening = Promise.withResolvers<void>();
      vi.spyOn(program, "openSession").mockImplementationOnce(() => {
        opening.resolve();
        return new Promise(() => {});
      });
      const at = await machineAndHome(program);
      const { me, taskId } = at;
      const queue = async (text: string) => {
        const sent = await command(me, "message.send", { taskId, text, queue: true });
        return (sent.made as string[])[0]!;
      };
      await at.send("First.");
      await opening.promise;
      const first = (await at.turns())[0]!;
      if (action === "send now then cancel") {
        const messageId = await queue("Steer.");
        const cancelled = await queue("Cancel.");
        expect(await command(me, "queued.send-now", { messageId })).toMatchObject({ ok: true });
        expect(await command(me, "queued.cancel", { messageId: cancelled })).toMatchObject({
          ok: true,
        });
      } else {
        for (const text of steers) await at.send(text);
      }
      const last = await queue("Last.");
      if (stop)
        expect(await command(me, "turn.stop", { turnId: first.id })).toMatchObject({ ok: true });
      else await command(me, "task.mark", { taskId, unread: true });
      await at.drop();
      const waiting = ["First.", ...steers, "Last."];
      await settle(async () => {
        const { messages, turns } = await snapshot(me, taskId);
        expect(turns.map((t) => messages.find((m) => m.id === t.messageId)?.text)).toEqual(waiting);
        expect(turns[0]).toMatchObject({
          id: first.id,
          status: stop ? "stopped" : "queued",
        });
        for (const turn of turns.slice(1))
          expect(turn).toMatchObject({ status: "queued", worksOn: at.machineId });
      });
      if (!stop)
        expect((await shellNow(me)).tasks.find((task) => task.id === taskId)).toMatchObject({
          unread: true,
        });
      expect(program.started).toEqual([]);
      if (action === "cancel while offline") {
        const messageId = (await at.turns())[1]!.messageId;
        expect(await command(me, "queued.cancel", { messageId })).toMatchObject({ ok: true });
      }
      if (promoted) {
        expect(await command(me, "queued.send-now", { messageId: last })).toMatchObject({
          ok: true,
        });
      }
      if (action === "restart") await at.restart();
      await at.back();
      if (promoted) {
        // A lost attempt would leave First queued even as it runs, and a restart would replay it.
        await settle(() =>
          expect(program.started.map((turn) => turn.text)).toEqual(["Last.", "First."]),
        );
        expect((await at.turns())[1]).toMatchObject({
          id: first.id,
          status: "running",
          handed: true,
        });
        expect(await command(me, "queued.cancel", { messageId: first.messageId })).toMatchObject({
          ok: false,
        });
        release.resolve();
      }
      await settle(async () =>
        expect((await at.turns()).map((t) => t.status)).toEqual([
          ...(stop ? ["stopped"] : []),
          ...expected.map(() => "finished"),
        ]),
      );
      expect(program.started.map((turn) => turn.text)).toEqual(expected);
      expect(program.steered).toEqual([]);
    },
  );

  it.each(["opens", "refuses"])(
    "#2532: a remote session that %s while every steer worker is busy honors a pending Stop",
    async (result) => {
      const expected = [...busy, "Last."];
      const program = scripted(...expected.map(() => []));
      const opening = Promise.withResolvers<void>();
      const ready = Promise.withResolvers<void>();
      vi.spyOn(program, "openSession").mockImplementationOnce(async (input) => {
        opening.resolve();
        await ready.promise;
        if (result === "refuses") throw new Error("Couldn't open the session.");
        return program.openSession(input);
      });
      const at = await machineAndHome(program);
      await at.send("First.");
      await opening.promise;
      for (const text of busy) await at.send(text);
      await command(at.me, "message.send", { taskId: at.taskId, text: "Last.", queue: true });
      const turnId = (await at.turns())[0]!.id;
      expect(await command(at.me, "turn.stop", { turnId })).toMatchObject({ ok: true });
      ready.resolve();
      await settle(async () =>
        expect((await at.turns()).map((turn) => turn.status)).toEqual([
          "stopped",
          ...expected.map(() => "finished"),
        ]),
      );
      expect(program.started.map((turn) => turn.text)).toEqual(expected);
      expect(program.steered).toEqual([]);
    },
  );

  it("#2532: a machine that links with nothing waiting for it writes nothing to the record", async () => {
    const agent = scripted([{ type: "say", pieces: ["Done."] }]);
    const at = await machineAndHome(agent);
    await at.drop();
    await at.back();
    await at.drop();
    await at.send("Wait.");
    await at.back();
    await settle(async () => expect(await at.turns()).toMatchObject([{ status: "finished" }]));
    // Three links, one with something waiting. The record is read once the home has let it go.
    await at.running.close();
    const db = new DatabaseSync(join(at.engineHome, "record.sqlite"), { readOnly: true });
    onTestFinished(() => db.close());
    const backs = db.prepare("SELECT COUNT(*) AS n FROM receipts WHERE kind = 'machine.back'");
    expect(backs.get()).toEqual({ n: 1 });
  });

  it("#2532: a routine due as the home starts, before its machine had time to link again, waits for it rather than being skipped", async () => {
    const agent = scripted([{ type: "say", pieces: ["Planned."] }]);
    const at = await machineAndHome(agent);
    await at.drop();
    const created = await command(at.me, "checkin.create", {
      botId: at.botId,
      name: "Morning",
      text: "Plan the day.",
      schedule: { kind: "once", at: at.clock.now() + 30_000 },
    });
    const checkInId = (created.made as string[])[0]!;
    const runs = async () =>
      ((await ask(at.me, "read", "checkin.runs", { checkInId })).value as { runs: Frame[] }).runs;
    at.clock.advance(30_000);
    await settle(async () => expect(await runs()).toMatchObject([{ status: "sent" }]));
    expect(agent.started).toEqual([]);
    await at.back();
    await settle(async () =>
      expect(await runs()).toMatchObject([{ status: "sent", turn: { state: "done" } }]),
    );
    expect(agent.started).toHaveLength(1);
  });

  it("#2532: a routine due just after its machine's link was lost waits for it rather than being skipped", async () => {
    const agent = scripted([{ type: "say", pieces: ["Planned."] }]);
    const at = await machineAndHome(agent);
    // Long after the home's start, so only the lost link counts.
    at.clock.advance(3_600_000);
    await at.drop();
    const created = await command(at.me, "checkin.create", {
      botId: at.botId,
      name: "Morning",
      text: "Plan the day.",
      schedule: { kind: "once", at: at.clock.now() + 30_000 },
    });
    const checkInId = (created.made as string[])[0]!;
    const runs = async () =>
      ((await ask(at.me, "read", "checkin.runs", { checkInId })).value as { runs: Frame[] }).runs;
    at.clock.advance(30_000);
    await settle(async () => expect(await runs()).toMatchObject([{ status: "sent" }]));
    expect(agent.started).toEqual([]);
    await at.back();
    await settle(async () =>
      expect(await runs()).toMatchObject([{ status: "sent", turn: { state: "done" } }]),
    );
    expect(agent.started).toHaveLength(1);
  });

  it("#2532: a routine due once its machine has connected, before it says what its agents can do, waits for that rather than being skipped", async () => {
    const agent = scripted([{ type: "say", pieces: ["Planned."] }]);
    const at = await machineAndHome(agent);
    await at.drop();
    const created = await command(at.me, "checkin.create", {
      botId: at.botId,
      name: "Morning",
      text: "Plan the day.",
      schedule: { kind: "every", ms: 3_600_000, anchor: 0 },
    });
    const checkInId = (created.made as string[])[0]!;
    const runs = async () =>
      ((await ask(at.me, "read", "checkin.runs", { checkInId })).value as { runs: Frame[] }).runs;
    // The machine's session, welcomed, that says nothing more.
    const machine = await connect(at.running.port);
    machine.send({
      t: "hello",
      protocol: ENGINE_PROTOCOL,
      credential: readWork(at.work).home!.token,
    });
    expect(await machine.next()).toMatchObject({ t: "welcome" });
    at.clock.advance(3_600_000);
    await settle(async () => expect(await runs()).toMatchObject([{ status: "sent" }]));
    expect(agent.started).toEqual([]);
    machine.socket.close();
    await at.back();
    await settle(async () =>
      expect(await runs()).toMatchObject([{ status: "sent", turn: { state: "done" } }]),
    );
    expect(agent.started).toHaveLength(1);
  });

  it("#2532: a question left open outlives a machine's cut-off until it is answered, and an approval can't be granted after it", async () => {
    const agent = sessionsOf(
      [
        [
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
        ],
      ],
      [[{ type: "ask", id: "q1", kind: "question", prompt: "Which day?" }]],
      [[{ type: "say", pieces: ["Friday it is."] }]],
    );
    const at = await machineAndHome(agent);
    const made = await command(at.me, "task.create", { botId: at.botId, title: "Launch" });
    const launch = (made.made as string[])[0]!;
    await at.send("Run the tests.");
    await settle(async () =>
      expect((await snapshot(at.me, at.taskId)).requests).toMatchObject([{ status: "open" }]),
    );
    await command(at.me, "message.send", { taskId: launch, text: "Plan the launch." });
    await settle(async () =>
      expect((await snapshot(at.me, launch)).requests).toMatchObject([{ status: "open" }]),
    );
    await at.drop();
    await settle(async () => {
      expect(await at.turns()).toMatchObject([CUT_OFF]);
      expect((await snapshot(at.me, launch)).turns).toMatchObject([CUT_OFF]);
    });
    // The approval was its turn's: nothing grants it now.
    const tests = await snapshot(at.me, at.taskId);
    expect(tests.requests).toMatchObject([{ id: "a1", status: "closed" }]);
    const allow = { turnId: tests.turns[0]!.id, requestId: "a1", answer: { optionId: "allow" } };
    expect(await command(at.me, "request.answer", allow)).toMatchObject({ ok: false });
    // The question waits for the person, and their answer waits for the machine.
    const plan = await snapshot(at.me, launch);
    expect(plan.requests).toMatchObject([{ id: "q1", status: "open" }]);
    const friday = { turnId: plan.turns[0]!.id, requestId: "q1", answer: { text: "Friday" } };
    expect(await command(at.me, "request.answer", friday)).toMatchObject({ ok: true });
    expect((await snapshot(at.me, launch)).turns).toMatchObject([CUT_OFF, { status: "queued" }]);
    await at.back();
    await settle(async () =>
      expect((await snapshot(at.me, launch)).turns).toMatchObject([
        CUT_OFF,
        { status: "finished" },
      ]),
    );
    expect((await snapshot(at.me, launch)).messages.at(-1)).toMatchObject({
      text: "Friday it is.",
    });
    expect(await at.turns()).toMatchObject([CUT_OFF]);
  });
});

describe("the home's remote adapter", () => {
  it("#3617: a machine whose program can ask before every change, but that doesn't say it tells it to, can't", async () => {
    const hub = createMachineHub({ names: () => [] });
    const link = hub.link("machine-1", () => {});
    const agents = { codex: { ...CODEX_THERE, asksEveryTime: true } };
    const bot = { botId: "pip", agent: "codex", subscription: "codex" } as const;
    for (const [said, can] of [
      [{}, false],
      [{ asksWhenTold: "yes" }, false],
      [{ asksWhenTold: true }, true],
    ] as const) {
      link.receive({ kind: "agents", agents, ...said });
      await hub.canAskEveryTimeNow("machine-1", "codex");
      expect(hub.canAskEveryTime("machine-1", "codex")).toBe(can);
      // What a turn goes by, just before it runs.
      const adapter = hub.adapter("machine-1", bot)!;
      expect(adapter.capabilities().asksEveryTime === true).toBe(can);
    }
  });

  /** A hub linked to one machine, with every frame it sent kept. */
  const linked = (hub = createMachineHub({ names: () => [{ id: "otto", name: "Otto" }] })) => {
    const sent: Payload[] = [];
    const link = hub.link("machine-1", (body) => sent.push(body));
    link.receive({ kind: "agents", agents: { codex: CODEX_THERE } });
    const adapter = hub.adapter("machine-1", {
      botId: "pip",
      agent: "codex",
      subscription: "codex",
    })!;
    return { hub, sent, link, adapter };
  };
  it("#6247: model refreshes and Get help share a look while a copy waits for its own", async () => {
    const { hub, link, sent } = linked();
    const says = (codex: string) =>
      link.receive({ kind: "agents", agents: { codex: CODEX_THERE }, signIns: { codex } });
    says("ready");
    const first = hub.look("machine-1", "first");
    const second = hub.look("machine-1", "first");
    const help = hub.look("machine-1");
    const copy = hub.look("machine-1", "fresh");
    says("ready");
    await expect(Promise.race([second, "waiting"])).resolves.toBe(true);
    await expect(Promise.race([help, "waiting"])).resolves.toBe(true);
    await expect(Promise.race([copy, "waiting"])).resolves.toBe("waiting");
    says("not-signed-in");
    expect(await Promise.all([first, second, copy])).toEqual([true, true, true]);
    expect(hub.signIns("machine-1")).toEqual({ codex: "not-signed-in" });
    expect(sent).toEqual([{ kind: "look" }, { kind: "look" }]);
  });

  it("#6247: a check on a connection another one replaced confirms nothing", async () => {
    const { hub, link } = linked();
    const report = (codex: string) =>
      ({ kind: "agents", agents: { codex: CODEX_THERE }, signIns: { codex } }) as const;
    link.receive(report("ready"));
    const copy = hub.look("machine-1", "fresh");
    hub.link("machine-1", () => {}).receive(report("ready"));
    link.receive(report("not-signed-in"));
    link.receive(report("not-signed-in"));
    expect(await copy).toBe(false);
  });

  it("#6247: after a timeout a new check is sent and a late ready can't answer it", async () => {
    const hub = createMachineHub({ names: () => [] });
    const sent: Payload[] = [];
    const ping = vi.fn<(value: string) => void>();
    const link = hub.link("machine-1", (body) => sent.push(body), ping);
    const says = (codex: string) =>
      link.receive({ kind: "agents", agents: { codex: CODEX_THERE }, signIns: { codex } });
    says("ready");
    vi.useFakeTimers();
    try {
      const first = hub.look("machine-1");
      vi.advanceTimersByTime(LOOK_DEADLINE_MS);
      expect(await first).toBe(false);
      const retry = hub.look("machine-1", "fresh");
      expect(sent).toEqual([{ kind: "look" }, { kind: "look" }]);
      // Still busy when it gets the retry. Its earlier result is the only one on its way.
      link.answered(ping.mock.lastCall![0]);
      says("ready");
      expect(sent).toHaveLength(3);
      await expect(Promise.race([retry, "waiting"])).resolves.toBe("waiting");
      says("not-signed-in");
      expect(await retry).toBe(true);
      expect(hub.signIns("machine-1")).toEqual({ codex: "not-signed-in" });
      const next = hub.look("machine-1");
      says("ready");
      expect(sent).toHaveLength(4);
      expect(await next).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("#4240: the models a machine says are held to a list's limits, kept while it is away, and only its own agents'", () => {
    const { hub, link } = linked();
    const agents = { codex: CODEX_THERE, claude: CODEX_THERE, other: CODEX_THERE };
    const says = (models: unknown) => link.receive({ kind: "agents", agents, models });
    const listed = (agent: string) => hub.models("machine-1", agent);
    expect(listed("codex")).toBeUndefined();
    const long = "x".repeat(MODEL_TEXT_MAX_CHARS + 1);
    const fits = { id: "gpt-x", name: "X", isDefault: true, fast: true };
    const efforts = [long, 4, ...Array.from({ length: 20 }, (_, n) => `level-${n}`)];
    const codex = [
      ...[null, "gpt", 7, {}, { ...fits, id: long }, { ...fits, id: "two\nlines" }],
      { ...fits, name: long, description: long.repeat(9), efforts, defaultEffort: long },
      { ...fits, fastTier: long },
      ...Array.from({ length: 200 }, (_, n) => ({ ...fits, id: `more-${n}`, isDefault: false })),
    ];
    says({ codex, claude: "opus", other: [fits], opencode: [fits] });
    const kept = listed("codex")!;
    expect(kept).toHaveLength(MODELS_MAX);
    expect(kept[0]).toMatchObject({
      id: "gpt-x",
      isDefault: true,
      defaultEffort: null,
      fast: true,
    });
    expect(kept[0]!.name.length).toBeLessThanOrEqual(MODEL_TEXT_MAX_CHARS);
    expect(kept[0]!.description!.length).toBeLessThanOrEqual(MODEL_DESCRIPTION_MAX_CHARS);
    expect(kept[0]!.efforts).toEqual(
      Array.from({ length: MODEL_EFFORTS_MAX }, (_, n) => `level-${n}`),
    );
    expect(kept[1]!.id).toBe("more-0");
    // Not a list, no agent of an engine's, and one it doesn't offer.
    expect(["claude", "other", "opencode", "toString"].map(listed)).toEqual(
      Array(4).fill(undefined),
    );
    // A word of its agents alone, or no list at all, leaves what it said, as does its going.
    link.receive({ kind: "agents", agents });
    for (const models of [{}, null, [fits]]) says(models);
    link.close();
    expect(listed("codex")).toEqual(kept);
    expect(hub.models("machine-2", "codex")).toBeUndefined();
  });

  it("#4240: a finished look on that computer without a list clears the one it said, and nothing else does", () => {
    const { hub, link } = linked();
    const agents = { codex: CODEX_THERE, claude: CODEX_THERE };
    const list = [{ id: "gpt-x", name: "X", isDefault: true, fast: true }];
    const says = (more: object) => link.receive({ kind: "agents", agents, ...more });
    const kept = () => ["codex", "claude"].map((agent) => hub.models("machine-1", agent)?.length);
    const ready = { codex: "ready", claude: "ready" };
    const mark = () => hub.allModels("machine-1")?.mark;
    expect(mark()).toBeUndefined();
    says({ signIns: ready, models: { codex: list, claude: list } });
    expect(kept()).toEqual([1, 1]);
    // The same lists have the same mark, in whatever order they come.
    const both = mark();
    expect(both).toBeDefined();
    says({ signIns: ready, models: { claude: list, codex: list } });
    expect(mark()).toBe(both);
    // A link's first word has no sign-ins yet, and a look that couldn't be made says nothing.
    says({});
    says({ signIns: { codex: "unchecked" }, models: {} });
    expect(kept()).toEqual([1, 1]);
    says({ signIns: ready, models: { claude: list } });
    expect(kept()).toEqual([undefined, 1]);
    expect(mark()).not.toBe(both);
    // An older build says its sign-ins and no lists at all.
    says({ signIns: ready });
    expect(kept()).toEqual([undefined, undefined]);
    expect(mark()).toBeUndefined();
  });

  it("#5570: prices missing from that computer's next list are as it last said them", () => {
    const { hub, link } = linked();
    const says = (models: object[]) =>
      link.receive({
        ...{ kind: "agents", agents: { opencode: CODEX_THERE }, signIns: { opencode: "ready" } },
        models: { opencode: models },
      });
    /** Each model: whether it is shown with nothing said of its cost, and may read a Google account. */
    const prices = () => {
      const models = hub.models("machine-1", "opencode") ?? [];
      return shownModels(models).map(
        ({ id, note }) => [id, note === undefined, mayUseGoogle("opencode", id, models)] as const,
      );
    };
    says([{ id: "opencode/paid", free: false }]);
    expect(prices()).toEqual([["opencode/paid", true, true]]);
    // A bot there that may read a Google account goes on. Nobody is told that it still costs something.
    says([{ id: "opencode/paid" }, { id: "opencode/new" }]);
    expect(prices()).toEqual([
      ["opencode/paid", false, true],
      ["opencode/new", false, false],
    ]);
    says([{ id: "opencode/paid", free: true }]);
    expect(prices()).toEqual([["opencode/paid", false, false]]);
  });

  /** A session opened there, with each event it heard kept, and its turns and tool requests. */
  const opened = async (more: Partial<OpenSessionInput> = {}, hub?: MachineHub) => {
    const at = linked(hub);
    const opening = at.adapter.openSession({ ...input, ...more });
    const sid = at.sent[0]!.sid as string;
    at.link.receive({ kind: "answer", id: at.sent[0]!.id, ok: true });
    const session = await opening;
    const seen: AgentEvent[] = [];
    session.subscribe((event) => seen.push(event));
    const start = async (turnId: string) => {
      const starting = session.startTurn({ turnId, text: "Hi", files: [] });
      at.link.receive({ kind: "answer", id: at.sent.at(-1)!.id, ok: true });
      await starting;
    };
    const event = (body: object) => at.link.receive({ kind: "event", sid, event: body });
    const tool = (id: string, turnId: string | undefined, body: string) =>
      at.link.receive({ kind: "tool", id, sid, ...(turnId && { turnId }), headers: {}, body });
    const answered = (id: string) =>
      settle(() => {
        const answer = at.sent.find((body) => body.kind === "tool.answer" && body.id === id);
        expect(answer).toBeDefined();
        return answer!;
      });
    return { ...at, sid, session, seen, start, event, tool, answered };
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

  it("#4320: takes a rule's refusal there as one only when the machine says so, as one from before doesn't", async () => {
    const line = notHeldLine("Codex", ["using docs"]);
    for (const [mark, Kind] of [
      [{ rulesNotHeld: true }, RulesNotHeldThereError],
      [{}, Error],
    ] as const) {
      const { sent, link, adapter } = linked();
      const opening = adapter.openSession(input);
      link.receive({ kind: "answer", id: sent[0]!.id, ok: false, reason: line, ...mark });
      const error = await opening.catch((thrown: unknown) => thrown);
      expect(error).toBeInstanceOf(Kind);
      expect(error instanceof RulesNotHeldThereError).toBe(Kind === RulesNotHeldThereError);
      expect((error as Error).message).toBe(line);
    }
  });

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

  it("#4211: passes on the item a machine's approval names, and drops one named by no short name", async () => {
    const { sent, link, adapter } = linked();
    const opening = adapter.openSession(input);
    const open = sent[0]!;
    link.receive({ kind: "answer", id: open.id, ok: true });
    const session = await opening;
    const seen: AgentEvent[] = [];
    session.subscribe((event) => seen.push(event));
    const asked = (id: string, itemId: unknown) => ({
      type: "request",
      turnId: "t1",
      id,
      kind: "approval",
      prompt: "ls",
      options: [],
      status: "open",
      itemId,
    });
    link.receive({ kind: "event", sid: open.sid, event: asked("r1", "exec-1") });
    link.receive({ kind: "event", sid: open.sid, event: asked("r2", "n".repeat(NAME_CHARS + 1)) });
    link.receive({ kind: "event", sid: open.sid, event: asked("r3", 7) });
    expect(seen.filter((event) => event.type === "request")).toEqual([asked("r1", "exec-1")]);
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

  it("#6629: hears from a machine that a run's model changed, with or without the new one's name", async () => {
    const { sent, link, adapter } = linked();
    const opening = adapter.openSession(input);
    const open = sent[0]!;
    link.receive({ kind: "answer", id: open.id, ok: true });
    const seen: AgentEvent[] = [];
    (await opening).subscribe((event) => seen.push(event));
    const known = [
      { type: "turn_settings", turnId: "t1", model: "model-y" },
      { type: "turn_settings", turnId: "t1" },
    ];
    const long = "n".repeat(NAME_CHARS + 1);
    for (const event of [...known, { ...known[0], model: 7 }, { ...known[0], model: long }])
      link.receive({ kind: "event", sid: open.sid, event });
    expect(seen.filter(({ type }) => type === "turn_settings")).toEqual(known);
  });

  it("#5080: takes what a machine says a bot works without only as far as it is known", async () => {
    const { sent, link, adapter } = linked();
    const opening = adapter.openSession(input);
    const open = sent[0]!;
    link.receive({ kind: "answer", id: open.id, ok: true });
    const seen: AgentEvent[] = [];
    (await opening).subscribe((event) => seen.push(event));
    const known = [
      { kind: "folder_asks_each" },
      { kind: "folder_settings_off", helpers: true, mark: "a1" },
      { kind: "folder_settings_off", helpers: false, mark: "a", missing: ["commands", "tools"] },
      { kind: "folder_settings_off", helpers: false, mark: "s", missing: [], skills: "some" },
      { kind: "asks_without", parts: ["helpers"] },
      { kind: "asks_without", parts: ["helpers", "agent", "tools", "plugins"] },
      { kind: "file_unsaid" },
    ];
    for (const notice of [
      ...known,
      { kind: "folder_settings_off", helpers: "yes", mark: "a1" },
      { kind: "folder_settings_off", helpers: true, mark: "n".repeat(NAME_CHARS + 1) },
      { kind: "folder_settings_off", helpers: true, mark: "a1", missing: "tools" },
      { kind: "folder_settings_off", helpers: true, mark: "a1", missing: ["tools", "a word"] },
      { kind: "folder_settings_off", helpers: true, mark: "a1", missing: Array(5).fill("tools") },
      { kind: "folder_settings_off", helpers: true, mark: "a1", missing: [], skills: "a word" },
      ...["helpers", [], ["a word"], Array(5).fill("helpers"), undefined].map((parts) => ({
        kind: "asks_without",
        parts,
      })),
    ])
      link.receive({ kind: "event", sid: open.sid, event: { type: "notice", notice } });
    expect(seen.flatMap((each) => (each.type === "notice" ? [each.notice] : []))).toEqual(known);
  });

  it("#5810: hears from a machine that a run waits for the person's tools to load, and that it is over", async () => {
    const { sent, link, adapter } = linked();
    const opening = adapter.openSession(input);
    const open = sent[0]!;
    link.receive({ kind: "answer", id: open.id, ok: true });
    const seen: AgentEvent[] = [];
    (await opening).subscribe((event) => seen.push(event));
    const said = (loading: unknown) => ({ type: "loading", turnId: "t1", loading });
    for (const event of [{ ...said(true), more: "a word" }, said("yes"), said(false)])
      link.receive({ kind: "event", sid: open.sid, event });
    expect(seen.filter(({ type }) => type === "loading")).toEqual([said(true), said(false)]);
  });

  it("#7313: a machine says nothing home of a model that is asked again, and all the rest of the run", async () => {
    const trying = { attempt: 1, of: 10, reason: "rate_limit" } as const;
    const agent = scripted([
      { type: "trying_again", trying },
      { type: "say", pieces: ["Hi."] },
    ]);
    const at = await machineAndFakeHome(agent);
    await at.open("s1")();
    const turn = { turnId: "t1", text: "Hello.", files: [] };
    expect(await at.call("s1", "start", turn)).toMatchObject({ ok: true });
    const events = () =>
      at.heard.flatMap((body) => (body.kind === "event" ? [body.event as AgentEvent] : []));
    await settle(() => expect(events().map(({ type }) => type)).toContain("turn_ended"));
    expect(events().map(({ type }) => type)).toContain("message");
    expect(events().map(({ type }) => type)).not.toContain("trying_again");
  });

  it("#7313: takes nothing from a machine of a model that is asked again, and the run goes on", async () => {
    const { sent, link, adapter } = linked();
    const opening = adapter.openSession(input);
    const open = sent[0]!;
    link.receive({ kind: "answer", id: open.id, ok: true });
    const seen: AgentEvent[] = [];
    (await opening).subscribe((event) => seen.push(event));
    const trying = { attempt: 1, of: 10, reason: "a word" };
    const word = { type: "message", turnId: "t1", id: "m", text: "Hi.", streaming: false };
    for (const event of [
      { type: "trying_again", turnId: "t1", trying },
      { ...word, whole: true },
    ])
      link.receive({ kind: "event", sid: open.sid, event });
    expect(seen.map(({ type }) => type)).not.toContain("trying_again");
    expect(seen.at(-1)).toEqual(word);
  });

  it("#5080: hears from a machine that a run which needs a sign-in had no plugins", async () => {
    const { sent, link, adapter } = linked();
    const opening = adapter.openSession(input);
    const open = sent[0]!;
    link.receive({ kind: "answer", id: open.id, ok: true });
    const seen: AgentEvent[] = [];
    (await opening).subscribe((event) => seen.push(event));
    const ended = (turnId: string, withoutPlugins: unknown) => ({
      ...{ type: "turn_ended", turnId, outcome: "failed" },
      failure: { kind: "auth_required", withoutPlugins },
    });
    for (const event of [ended("t1", true), ended("t2", "yes")])
      link.receive({ kind: "event", sid: open.sid, event });
    expect(seen.filter(({ type }) => type === "turn_ended")).toEqual([ended("t1", true)]);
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

  it("#4482: a session still opening on the old link stops waiting for it immediately", async () => {
    const old = linked();
    const opening = old.adapter.openSession(input);
    linked(old.hub);
    await expect(opening).rejects.toThrow(MACHINE_GONE);
    expect(old.sent.at(-1)).toMatchObject({ call: "close", sid: old.sent[0]!.sid });
    // The first close can reach the computer before there is a session to close.
    old.link.receive({ kind: "answer", id: old.sent[0]!.id, ok: true });
    expect(old.sent.map((frame) => frame.call ?? frame.kind)).toEqual(["open", "close", "close"]);
  });

  it("#4482: a replaced link closes its session even if it refuses the pending start", async () => {
    const old = await opened();
    const starting = old.session.startTurn({ turnId: "first", text: "Hi", files: [] });
    linked(old.hub);
    old.link.receive({ kind: "answer", id: old.sent.at(-1)!.id, ok: false, reason: "Refused" });
    const order: string[] = [];
    old.session.subscribe((event) => {
      if (event.type === "session" && event.status === "closed") order.push("closed");
    });
    await starting.catch((error: Error) => order.push(error.message));
    await expect(old.session.startTurn({ turnId: "next", text: "Hi", files: [] })).rejects.toThrow(
      MACHINE_GONE,
    );
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(order).toEqual(["Refused", "closed"]);
    expect(old.sent.at(-1)).toMatchObject({ call: "close" });
  });

  it("#4482: a run already sent finishes on its own link before its session closes", async () => {
    const old = await opened();
    await old.start("first");
    const next = linked(old.hub);
    expect(old.sent.at(-1)).toMatchObject({ call: "start" });
    old.event({ type: "turn_ended", turnId: "first", outcome: "finished" });
    expect(old.seen.slice(-2)).toMatchObject([
      { type: "turn_ended", outcome: "finished" },
      { type: "session", status: "closed" },
    ]);
    expect(old.sent.at(-1)).toMatchObject({ call: "close" });
    await expect(old.adapter.openSession(input)).rejects.toThrow(MACHINE_GONE);
    expect(next.sent).toEqual([]);
  });

  it("#2532: a session is cut off when its own link drops, though its machine linked again first", async () => {
    const back: string[] = [];
    const hub = createMachineHub({ names: () => [], back: (machineId) => back.push(machineId) });
    const { sent, link, adapter } = linked(hub);
    expect(back).toEqual(["machine-1"]);
    const opening = adapter.openSession(input);
    link.receive({ kind: "answer", id: sent[0]!.id, ok: true });
    const session = await opening;
    const again = hub.link("machine-1", () => {});
    again.receive({ kind: "agents", agents: { codex: CODEX_THERE } });
    expect(back).toEqual(["machine-1", "machine-1"]);
    expect(hub.dropped(session)).toBe(false);
    link.close();
    expect(hub.linked("machine-1")).toBe(true);
    expect(hub.dropped(session)).toBe(true);
  });
  it("#2531: a session its machine left by linking again is cut only while it runs no turn", async () => {
    const idle = await opened();
    const busy = await opened();
    await busy.start("first");
    expect(idle.hub.cut(idle.session)).toBe(false);
    linked(idle.hub);
    linked(busy.hub);
    expect(idle.hub.cut(idle.session)).toBe(true);
    expect(busy.hub.cut(busy.session)).toBe(false);
  });
  it("#2532: a link says its machine is back once, however often the machine lists its agents", () => {
    const back: string[] = [];
    const hub = createMachineHub({ names: () => [], back: (machineId) => back.push(machineId) });
    const link = hub.link("machine-1", () => {});
    for (let each = 0; each < 500; each++) {
      link.receive({ kind: "agents", agents: { codex: CODEX_THERE } });
    }
    expect(back).toEqual(["machine-1"]);
    link.close();
    hub.link("machine-1", () => {}).receive({ kind: "agents", agents: {} });
    expect(back).toEqual(["machine-1", "machine-1"]);
  });
  it("#2531: runs no turn on a machine until it says what its agents can do, and a call it never answers fails plainly", async () => {
    const hub = createMachineHub({ names: () => [] });
    const sent: Payload[] = [];
    const link = hub.link("machine-1", (body) => sent.push(body));
    const asked = { botId: "pip", agent: "codex", subscription: "codex" };
    expect(hub.linked("machine-1")).toBe(false);
    expect(hub.adapter("machine-1", asked)).toBeUndefined();
    link.receive({ kind: "agents", agents: { codex: CODEX_THERE } });
    expect(hub.linked("machine-1")).toBe(true);
    vi.useFakeTimers();
    onTestFinished(() => void vi.useRealTimers());
    const opening = hub.adapter("machine-1", asked)!.openSession(input);
    const failed = expect(opening).rejects.toThrow(NO_ANSWER_THERE);
    vi.advanceTimersByTime(CALL_WAIT_MS);
    await failed;
  });

  it("#2531: a tool call ends with the turn it was made in, and between turns only starting and listing the tools reach the home", async () => {
    const endpoint = await standInEndpoint(true);
    const at = await opened({ toolServer: { url: endpoint.url, bearerToken: "home-token-value" } });
    const list = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    const use = JSON.stringify({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "rename_bot", arguments: { name: "Otto" } },
    });
    at.tool("x1", undefined, list);
    at.tool("x2", undefined, use);
    expect(await at.answered("x1")).toMatchObject({ status: 200 });
    expect(await at.answered("x2")).toMatchObject({ status: 403 });
    await at.start("t1");
    at.tool("x3", "t1", use);
    await settle(() => expect(endpoint.bodies).toEqual([list, use]));
    at.event({ type: "turn_ended", turnId: "t1", outcome: "finished" });
    expect(await at.answered("x3")).toMatchObject({ status: 502 });
    at.tool("x4", "t1", use);
    expect(await at.answered("x4")).toMatchObject({ status: 403 });
    expect(endpoint.bodies).toEqual([list, use]);
  });

  it("#2531: an approval from a machine carries only what its program can say, never the engine's own consent or install", async () => {
    const at = await opened();
    await at.start("t1");
    const options = [{ id: "allow", label: "Allow" }];
    const request = { type: "request", turnId: "t1", kind: "approval", options, status: "open" };
    at.event({
      ...request,
      id: "r1",
      prompt: "Run ls?",
      action: {
        kind: "access",
        command: "ls",
        computer: "consent",
        installClawtrate: true,
        macAccess: "granted",
        reinstallFor: "pip",
      },
    });
    const asked = at.seen.flatMap((each) => (each.type === "request" ? [each] : []));
    expect(asked.map((each) => each.action)).toEqual([{ kind: "access", command: "ls" }]);
  });

  it("#2531: keeps what a machine says in a turn bounded: cut prompts, titles and details, options of an id and a label", async () => {
    const at = await opened();
    await at.start("t1");
    const options = (n: number) =>
      Array.from({ length: n }, (_, each) => ({ id: `o${each}`, label: "Choose" }));
    const request = { type: "request", turnId: "t1", kind: "question", status: "open" };
    const long = "p".repeat(LINE_CHARS * 2);
    at.event({ ...request, id: "r2", prompt: long, options: options(16) });
    const item = { type: "work_item", turnId: "t1", kind: "command", status: "running" };
    const within = "i0";
    at.event({ ...item, id: "i1", within, title: long, detail: "d".repeat(DETAIL_CHARS + 1) });
    // An option is its id and label, whatever else the machine puts in it.
    const extra = { id: "o1", label: "Choose", style: "danger", extra: "x".repeat(LINE_CHARS) };
    at.event({ ...request, id: "r3", within, prompt: "Which?", options: [extra] });
    const kept = at.seen.filter((each) => each.type === "request" || each.type === "work_item");
    expect(kept).toMatchObject([
      { id: "r2", prompt: "p".repeat(LINE_CHARS) },
      { id: "i1", within, title: "p".repeat(LINE_CHARS), detail: "d".repeat(DETAIL_CHARS) },
      { id: "r3", within },
    ]);
    expect((kept[2] as { options: unknown }).options).toEqual([{ id: "o1", label: "Choose" }]);
  });

  const sentTooMuch = [
    {
      type: "turn_ended",
      turnId: "t1",
      outcome: "failed",
      failure: { kind: "other", message: SENT_TOO_MUCH },
    },
    { type: "session", status: "closed" },
  ];

  it("#5794: a remote approval carries the server and tool even when together they exceed one name", async () => {
    const at = await opened();
    await at.start("t1");
    const action = { kind: "tool", server: "s".repeat(190), tool: "t".repeat(75) };
    const options = [{ id: "allow_once", label: "Allow" }];
    at.event({
      type: "request",
      turnId: "t1",
      id: "r1",
      kind: "approval",
      status: "open",
      prompt: "Go?",
      options,
      action,
    });
    expect(at.seen.find((each) => each.type === "request")).toHaveProperty("action", action);
  });

  it("#5080: reading what tool servers offer on another computer can't be allowed for good", async () => {
    const at = await opened();
    await at.start("t1");
    const said = (id: string, action: object) => {
      const options = [{ id: "allow_once", label: "Allow" }];
      const about = { kind: "approval", status: "open", prompt: "Read", options, action };
      at.event({ type: "request", turnId: "t1", id, ...about });
      return at.seen.find((each) => each.type === "request" && each.id === id);
    };
    const tools = [
      "ListMcpResourcesTool",
      "McpEvents",
      "ReadMcpResourceDirTool",
      "ReadMcpResourceTool",
    ];
    for (const tool of tools)
      expect(said(tool, { kind: "tool", tool, exact: true })).toHaveProperty("action", {
        kind: "tool",
        tool,
      });
    const search = { kind: "tool", tool: "WebSearch", exact: true };
    expect(said("search", search)).toHaveProperty("action", search);
  });

  it("#6585: whose words a command's reason is, and the bot's folder, come from another computer too", async () => {
    const at = await opened();
    await at.start("t1");
    const read = { kind: "command", command: "cat notes.md", reason: "Read the notes" };
    const action = { ...read, botReason: true, folder: "." };
    const options = [{ id: "allow_once", label: "Allow" }];
    const about = { kind: "approval", status: "open", prompt: "Read", options, action };
    at.event({ type: "request", turnId: "t1", id: "read", ...about });
    expect(at.seen.find(({ type }) => type === "request")).toHaveProperty("action", action);
  });

  it("#5080: what a bot on another computer wants to read from a connected service is said as that computer says it", async () => {
    const at = await opened();
    await at.start("t1");
    const action = { kind: "tool", tool: "mcp__shelf" };
    // The last as Clawtrate from before these words says it.
    for (const prompt of [
      "Read from shelf: note://one",
      "List what shelf offers",
      "ReadMcpResourceTool",
    ]) {
      const options = [{ id: "allow_once", label: "Allow" }];
      const about = { kind: "approval", status: "open", prompt, options, action };
      at.event({ type: "request", turnId: "t1", id: prompt, ...about });
      const heard = at.seen.find((each) => each.type === "request" && each.id === prompt);
      expect(heard).toMatchObject({ prompt, action });
    }
  });

  it("#5833: the file a bot on another computer wants to read is named as that computer found it", async () => {
    const at = await opened();
    await at.start("t1");
    const said = (id: string, place: unknown) => {
      const options = [{ id: "allow_once", label: "Allow" }];
      const action = { kind: "tool", tool: "Read", place };
      const about = { kind: "approval", status: "open", prompt: "Read: /x/a", options, action };
      at.event({ type: "request", turnId: "t1", id, ...about });
      return at.seen.find((each) => each.type === "request" && each.id === id);
    };
    const place = { name: "a", folder: "~/x" };
    expect(said("file", { ...place, more: "dropped" })).toMatchObject({ action: { place } });
    expect(said("file", place)).not.toHaveProperty("action.place.more");
    const search = { ...place, search: true, asGiven: true };
    expect(said("search", search)).toHaveProperty("action.place", search);
    // One that doesn't fit is shown on no card.
    for (const [at_, bad] of [
      "a",
      { name: "a" },
      { ...place, search: "yes" },
      { ...place, asGiven: 1 },
    ].entries())
      expect(said(`bad-${at_}`, bad)).toBeUndefined();
  });

  it("#6256: a question from another computer that says anything but yes to several answers is shown on no card", async () => {
    const at = await opened();
    await at.start("t1");
    const options = [{ id: "1", label: "North" }];
    const about = { kind: "question", status: "open", prompt: "Which beds?", options };
    for (const several of [true, "yes", 1])
      at.event({ type: "request", turnId: "t1", id: `q-${several}`, ...about, several });
    expect(at.seen.filter(({ type }) => type === "request")).toMatchObject([
      { id: "q-true", several: true },
    ]);
  });

  it("#2531: a call a rule stopped there is said in the home's words, and only for a rule of that bot's own", async () => {
    const at = await opened({ rules: { deny: ["shell"], writeOnly: ["habits.md"] } });
    await at.start("t1");
    const item = { type: "work_item", turnId: "t1", kind: "command", status: "failed" };
    const ruled = [
      ["no shell", "running commands"],
      ["only habits.md", "changing files"],
      ["every call is checked against the rules", "a call its rules could not be checked against"],
      ["no mcp__mail", undefined], // Another bot's.
      ["Sign in again", undefined], // No bot's.
    ] as const;
    for (const [rule] of ruled)
      at.event({ ...item, id: rule, title: "Bash", extra: "x", blocked: { what: "Hello", rule } });
    expect(at.seen.filter((each) => each.type === "work_item")).toStrictEqual(
      ruled.map(([rule, what]) => ({
        ...{ ...item, id: rule, title: "Bash" },
        ...(what && { blocked: { what, rule } }),
      })),
    );
  });

  it("#2531: a removed machine's tool call and part of a move end at once, though it never answers the close", async () => {
    const release = Promise.withResolvers<void>();
    const kept: string[] = [];
    let given = 0;
    const endpoint = createServer((_req, res) => {
      given += 1;
      res.once("close", () => (given -= 1));
      void release.promise.then(() => res.destroyed || kept.push("call"));
    }).listen(0, "127.0.0.1");
    onTestFinished(() => void endpoint.close());
    const hub = createMachineHub({
      names: () => [],
      land: async (_machineId, _body, _agents, mayBring) => {
        await release.promise;
        if (mayBring("pip")) kept.push("part");
        return {};
      },
    });
    const server = await serve(testRecord(), { machines: hub, clock: manualClock() });
    const me = await owner(server.port);
    const { code } = (await ask(me, "call", "machine.code.create")).value as { code: string };
    const hello = async (asked: Frame) => {
      const peer = await connect(server.port);
      peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, ...asked });
      return { peer, welcome: await peer.next() };
    };
    const { machine } = (await hello({ join: { code, name: "Spare laptop" } })).welcome;
    const { peer } = await hello({ credential: (machine as Frame).token });
    const machineId = String((machine as Frame).id);
    const work = (body: Payload) => peer.send({ t: "work", body });
    const answer = async () => {
      const body = (await until(peer, (frame) => frame.t === "work")).body as Payload;
      work({ kind: "answer", id: body.id, ok: true });
      return body.sid;
    };
    work({ kind: "agents", agents: { codex: CODEX_THERE } });
    await settle(() => expect(hub.allowMoves(machineId, 1)).toBe(true));
    const bot = { botId: "pip", agent: "codex", subscription: "codex" };
    const { port } = endpoint.address() as AddressInfo;
    const toolServer = { url: `http://127.0.0.1:${port}/mcp`, bearerToken: "home-token-value" };
    const opening = hub.adapter(machineId, bot)!.openSession({ ...input, toolServer });
    const sid = await answer();
    const starting = (await opening).startTurn({ turnId: "t1", text: "Hi", files: [] });
    await Promise.all([answer(), starting]);
    work({ kind: "move", id: "m1" });
    work({ kind: "tool", id: "x1", sid, turnId: "t1", headers: {}, body: "{}" });
    await settle(() => expect(given).toBe(1));
    peer.socket.pause();
    expect(await ask(me, "call", "machine.remove", { machineId })).toEqual({ value: null });
    await settle(() => expect(given).toBe(0));
    release.resolve();
    await new Promise((resolve) => setImmediate(resolve));
    expect(kept).toEqual([]);
  });

  it("#6368: an older machine cannot confirm the end of a stream", async () => {
    const at = await opened();
    await at.start("t1");
    const part = { type: "message", turnId: "t1", id: "m1", text: "Half of the" };
    at.event({ ...part, streaming: true });
    at.event({ ...part, streaming: false });
    expect(at.seen.at(-1)).toMatchObject({ streaming: false, unfinished: true });
    at.event({ ...part, id: "m2", text: "Done.", streaming: false, whole: true });
    expect(at.seen.at(-1)).toEqual({ ...part, id: "m2", text: "Done.", streaming: false });
  });

  it("#2531: a message from a machine longer than a run takes ends its turn, and closes its session there as here", async () => {
    const at = await opened();
    await at.start("t1");
    const message = { type: "message", turnId: "t1", id: "m1", streaming: true };
    at.event({ ...message, text: "m".repeat(MESSAGE_CHARS) });
    at.event({ ...message, text: "m".repeat(MESSAGE_CHARS + 1) });
    expect(at.seen.filter((each) => each.type === "message")).toHaveLength(1);
    expect(at.seen.slice(-2)).toEqual(sentTooMuch);
    expect(at.sent.at(-1)).toMatchObject({ kind: "call", sid: at.sid, call: "close" });
  });

  it("#2531: a run takes a machine's messages, actions and asks up to its limit, each counted once however often it changes", async () => {
    const at = await opened();
    await at.start("t1");
    const item = { type: "work_item", turnId: "t1", kind: "command", title: "ls" };
    for (let n = 0; n < SHOWN_A_TURN; n += 1) at.event({ ...item, id: `i${n}`, status: "running" });
    at.event({ ...item, id: "i0", status: "completed" });
    expect(at.seen.filter((each) => each.type === "work_item")).toHaveLength(SHOWN_A_TURN + 1);
    at.event({ type: "message", turnId: "t1", id: "m1", text: "One more.", streaming: false });
    expect(at.seen.some((each) => each.type === "message")).toBe(false);
    expect(at.seen.slice(-2)).toEqual(sentTooMuch);
    expect(at.sent.at(-1)).toMatchObject({ kind: "call", sid: at.sid, call: "close" });
  });

  it("#2531: a machine's approvals and questions wait only up to a limit at once: an answered one makes room, and one more ends the turn", async () => {
    const at = await opened();
    await at.start("t1");
    const options = [{ id: "allow", label: "Allow" }];
    const asking = (id: string, status = "open") =>
      at.event({
        type: "request",
        turnId: "t1",
        id,
        kind: "approval",
        prompt: "Run it?",
        options,
        status,
      });
    for (let n = 0; n < OPEN_ASKS; n += 1) asking(`r${n}`);
    asking("r0", "answered");
    asking(`r${OPEN_ASKS}`);
    // Open already: not one more.
    asking("r1");
    expect(at.seen.filter((each) => each.type === "request")).toHaveLength(OPEN_ASKS + 3);
    asking("one-more");
    expect(at.seen.slice(-2)).toEqual(sentTooMuch);
    expect(at.sent.at(-1)).toMatchObject({ kind: "call", sid: at.sid, call: "close" });
  });

  it("#2531: a machine's reports outside a turn count by machine, whichever of its sockets they come on", async () => {
    const hub = createMachineHub({ names: () => [] });
    const first = await opened({}, hub);
    for (let n = 0; n < OUTSIDE_A_TURN_A_MINUTE; n += 1) {
      first.event({ type: "notice", notice: { kind: "tool_server_failed", name: `server-${n}` } });
    }
    const again = await opened({}, hub);
    again.event({ type: "notice", notice: { kind: "tool_server_failed", name: "one-more" } });
    expect(again.seen.some((each) => each.type === "notice")).toBe(false);
  });

  it("#2531: swaps only the ticket in a tool call, and leaves the rest of the call as the program wrote it", async () => {
    const endpoint = await standInEndpoint();
    const ours = "home-ticket-0123456789";
    const made: unknown[] = [];
    const toolServer = {
      url: endpoint.url,
      bearerToken: "home-token-value",
      ticket: (...item: unknown[]) => (made.push(item), ours),
    };
    const at = await opened({ toolServer });
    await at.start("t1");
    const theirs = "machine-ticket-0123456789";
    const item = { turnId: "t1", itemId: "c1", within: "c0" };
    at.link.receive({ kind: "ticket", sid: at.sid, ticket: theirs, ...item });
    expect(made).toEqual([["t1", "c1", "c0"]]);
    const params = {
      name: "rename_bot",
      arguments: { name: theirs, [ENGINE_TICKET_ARGUMENT]: theirs },
      _meta: { note: theirs },
    };
    at.tool("x1", "t1", JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params }));
    expect(await at.answered("x1")).toMatchObject({ status: 200 });
    expect(JSON.parse(endpoint.bodies[0]!)).toEqual({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "rename_bot",
        arguments: { name: theirs, [ENGINE_TICKET_ARGUMENT]: ours },
        _meta: { note: theirs },
      },
    });
  });

  it("#2531: takes one new conversation after the program says the one it resumed is gone, and no more", async () => {
    const at = await opened();
    at.event({ type: "session", status: "ready", agentSessionId: "first" });
    at.event({
      type: "session",
      status: "ready",
      agentSessionId: "second",
      conversationGone: true,
    });
    at.event({ type: "session", status: "ready", agentSessionId: "third", conversationGone: true });
    const said = at.seen.flatMap((each) =>
      each.type === "session" && each.agentSessionId !== undefined ? [each.agentSessionId] : [],
    );
    expect(said).toEqual(["first", "second"]);
  });

  it("#8798: takes that the program compacted its conversation", async () => {
    const at = await opened();
    at.event({ type: "session", status: "ready", agentSessionId: "first", compacted: true });
    expect(at.seen.at(-1)).toMatchObject({ agentSessionId: "first", compacted: true });
  });

  it("#2531: an approval shows whole or not at all: one too long to show ends its turn, and nothing approves part of it", async () => {
    const at = await opened();
    await at.start("t1");
    const options = [{ id: "allow", label: "Allow" }];
    const request = { type: "request", turnId: "t1", kind: "approval", options, status: "open" };
    const longer = "x".repeat(LINE_CHARS + 1);
    at.event({
      ...request,
      id: "r1",
      prompt: longer,
      action: { kind: "command", command: longer },
    });
    const asked = at.seen.flatMap((each) => (each.type === "request" ? [each] : []));
    expect(asked).toMatchObject([{ id: "r1", prompt: longer, action: { command: longer } }]);
    const tooLong = "y".repeat(APPROVAL_CHARS + 1);
    at.event({
      ...request,
      id: "r2",
      prompt: "Run it?",
      action: { kind: "command", command: tooLong },
    });
    expect(at.seen.filter((each) => each.type === "request")).toHaveLength(1);
    expect(at.seen.at(-2)).toEqual({
      type: "turn_ended",
      turnId: "t1",
      outcome: "failed",
      failure: { kind: "other", message: ASK_UNSHOWN },
    });
    expect(at.sent.at(-1)).toMatchObject({ kind: "call", sid: at.sid, call: "close" });
  });

  it("#2531: an approval's reason that was cut ends with …, and one that fits shows as it came", async () => {
    const at = await opened();
    await at.start("t1");
    const options = [{ id: "allow", label: "Allow" }];
    const request = { type: "request", turnId: "t1", kind: "approval", options, status: "open" };
    const whole = "w".repeat(LINE_CHARS);
    // The last of these takes two units, so it stands across the cut.
    const paired = `${"w".repeat(LINE_CHARS - 2)}😀 and more`;
    for (const [n, reason] of [whole, `${whole}w`, paired].entries()) {
      const action = { kind: "command", command: "ls", reason };
      at.event({ ...request, id: `r${n}`, prompt: "Run ls?", action });
    }
    const said = at.seen.flatMap((each) => (each.type === "request" ? [each.action?.reason] : []));
    expect(said).toEqual([
      whole,
      `${"w".repeat(LINE_CHARS - 1)}…`,
      `${"w".repeat(LINE_CHARS - 2)}…`,
    ]);
  });

  it("#8339: what is said of a choice is cut when it is too long, and the question still shows", async () => {
    const at = await opened();
    await at.start("t1");
    const option = { id: "east", label: "East" };
    at.event({
      type: "request",
      turnId: "t1",
      id: "q1",
      kind: "question",
      options: [{ ...option, description: "d".repeat(LINE_CHARS + 1) }, option],
      status: "open",
      prompt: "Which one?",
    });
    expect(at.seen.at(-1)).toMatchObject({
      type: "request",
      options: [{ ...option, description: `${"d".repeat(LINE_CHARS - 1)}…` }, option],
    });
  });

  it("#2531: a question that can't be shown ends its turn and closes its session, there as here", async () => {
    const many = Array.from({ length: 17 }, (_, each) => ({ id: `o${each}`, label: "Choose" }));
    for (const options of [
      [{ id: "x".repeat(NAME_CHARS + 1), label: "Yes" }],
      [{ id: "yes", label: "y".repeat(LINE_CHARS + 1) }],
      many,
    ]) {
      const at = await opened();
      await at.start("t1");
      at.event({
        type: "request",
        turnId: "t1",
        id: "q1",
        kind: "question",
        options,
        status: "open",
        prompt: "Which one?",
      });
      expect(at.seen.slice(-2)).toEqual([
        {
          type: "turn_ended",
          turnId: "t1",
          outcome: "failed",
          failure: { kind: "other", message: ASK_UNSHOWN },
        },
        { type: "session", status: "closed" },
      ]);
      expect(at.sent.at(-1)).toMatchObject({ kind: "call", sid: at.sid, call: "close" });
    }
  });

  it("#2531: a turn the machine says finished, never having said it took its start, fails", async () => {
    const at = await opened();
    void at.session.startTurn({ turnId: "t1", text: "Hi", files: [] }).catch(() => {});
    at.event({ type: "turn_ended", turnId: "t1", outcome: "finished" });
    expect(at.seen.at(-1)).toEqual({
      type: "turn_ended",
      turnId: "t1",
      outcome: "failed",
      failure: { kind: "other", message: NEVER_STARTED },
    });
    // Said it started: its end is taken as it says.
    await at.start("t2");
    at.event({ type: "turn_ended", turnId: "t2", outcome: "finished" });
    expect(at.seen.at(-1)).toEqual({ type: "turn_ended", turnId: "t2", outcome: "finished" });
  });

  it("#2531: a turn whose start was answered and that ended in the same moment finishes", async () => {
    const at = await opened();
    const starting = at.session.startTurn({ turnId: "t1", text: "Hi", files: [] });
    at.link.receive({ kind: "answer", id: at.sent.at(-1)!.id, ok: true });
    at.event({ type: "turn_ended", turnId: "t1", outcome: "finished" });
    await starting;
    expect(at.seen.at(-1)).toEqual({ type: "turn_ended", turnId: "t1", outcome: "finished" });
  });

  it("#2531: sends no start for a session already closed", async () => {
    const at = await opened();
    void at.session.close();
    const sent = at.sent.length;
    await expect(at.session.startTurn({ turnId: "t1", text: "Hi", files: [] })).rejects.toThrow(
      SESSION_CLOSED,
    );
    expect(at.sent.slice(sent)).toEqual([]);
  });

  it("#2531: a start the machine ran to its end is taken, though its answer never came", async () => {
    const at = await opened();
    const starting = at.session.startTurn({ turnId: "t1", text: "Hi", files: [] });
    at.event({ type: "turn_started", turnId: "t1" });
    at.event({ type: "turn_ended", turnId: "t1", outcome: "finished" });
    await expect(starting).resolves.toBeUndefined();
  });

  it("#2531: a session's calls the machine hasn't answered end when the session closes", async () => {
    const at = await opened();
    const starting = at.session.startTurn({ turnId: "t1", text: "Hi", files: [] });
    const stopping = at.session.interruptTurn();
    const ended = Promise.all([
      expect(starting).rejects.toThrow(SESSION_CLOSED),
      expect(stopping).rejects.toThrow(SESSION_CLOSED),
    ]);
    void at.session.close();
    await ended;
    // The machine still hears it is closed.
    expect(at.sent.at(-1)).toMatchObject({ kind: "call", sid: at.sid, call: "close" });
  });

  it("#2531: a Stop the machine never answers leaves the turn's end to the runner, in its own words", async () => {
    vi.useFakeTimers();
    onTestFinished(() => void vi.useRealTimers());
    const at = await opened();
    await at.start("t1");
    const stopping = at.session.interruptTurn();
    const failed = expect(stopping).rejects.toThrow(NO_ANSWER_THERE);
    vi.advanceTimersByTime(CALL_WAIT_MS);
    await failed;
    expect(at.seen.some((each) => each.type === "session" && each.status === "closed")).toBe(false);
  });

  it("#2531: an approval too long to show closes its session, there as here, and it runs nothing more", async () => {
    const at = await opened();
    await at.start("t1");
    const options = [{ id: "allow", label: "Allow" }];
    at.event({
      type: "request",
      turnId: "t1",
      id: "r1",
      kind: "approval",
      options,
      status: "open",
      prompt: "Run it?",
      action: { kind: "command", command: "y".repeat(APPROVAL_CHARS + 1) },
    });
    expect(at.seen.slice(-2)).toEqual([
      expect.objectContaining({ type: "turn_ended", turnId: "t1" }),
      { type: "session", status: "closed" },
    ]);
    expect(at.sent.at(-1)).toMatchObject({ kind: "call", sid: at.sid, call: "close" });
  });

  it("#2531: a session whose open or start the machine never answers is closed there, even if it opens late", async () => {
    vi.useFakeTimers();
    onTestFinished(() => void vi.useRealTimers());
    const { sent, link, adapter } = linked();
    const opening = adapter.openSession(input);
    const failed = expect(opening).rejects.toThrow(NO_ANSWER_THERE);
    vi.advanceTimersByTime(CALL_WAIT_MS);
    await failed;
    const open = sent[0]!;
    const closes = () =>
      sent.filter((body) => body.kind === "call" && body.call === "close" && body.sid === open.sid);
    expect(closes()).toHaveLength(1);
    link.receive({ kind: "answer", id: open.id, ok: true });
    expect(closes()).toHaveLength(2);

    const at = await opened();
    const starting = at.session.startTurn({ turnId: "t1", text: "Hi", files: [] });
    const unstarted = expect(starting).rejects.toThrow(NO_ANSWER_THERE);
    vi.advanceTimersByTime(CALL_WAIT_MS);
    await unstarted;
    expect(at.seen.at(-1)).toEqual({ type: "session", status: "closed" });
    expect(at.sent.at(-1)).toMatchObject({ kind: "call", sid: at.sid, call: "close" });
  });
});

describe("a machine's own checks, whatever its home asks", () => {
  it("#2531: takes each session's id once, and at most its limit of sessions, closing the oldest that runs no turn to make room", async () => {
    const agent = scripted([{ type: "ask", id: "q1", kind: "question", prompt: "Which day?" }]);
    const at = await machineAndFakeHome(agent);
    const first = at.open("s1");
    const again = at.open("s1");
    expect(await first()).toMatchObject({ ok: true });
    expect(await again()).toMatchObject({ ok: false });
    expect(agent.opened).toHaveLength(1);
    const sids = Array.from({ length: MAX_SESSIONS - 1 }, (_, n) => `more-${n}`);
    const answers = await Promise.all(sids.map((sid) => at.open(sid)()));
    expect(answers.every((answer) => answer.ok === true)).toBe(true);
    // Each of the newer ones runs a turn; s1, the oldest, runs none, and goes for the next.
    for (const sid of sids) {
      const started = await at.call(sid, "start", { turnId: `t-${sid}`, text: "Hi", files: [] });
      expect(started).toMatchObject({ ok: true });
    }
    expect(await at.open("one-more")()).toMatchObject({ ok: true });
    await settle(() =>
      expect(at.heard).toContainEqual({
        kind: "event",
        sid: "s1",
        event: { type: "session", status: "closed" },
      }),
    );
    // Every one runs a turn or is still new: one past the limit is refused.
    await at.call("one-more", "start", { turnId: "t-one-more", text: "Hi", files: [] });
    expect(await at.open("too-many")()).toMatchObject({ ok: false, reason: TOO_MANY_SESSIONS });
    expect(agent.opened).toHaveLength(MAX_SESSIONS + 1);
  });

  it("#2531: a home this computer left runs and opens nothing more here, though no watcher saw it leave", async () => {
    const agent = scripted([{ type: "say", pieces: ["Done."] }]);
    const at = await machineAndFakeHome(agent);
    expect(await at.open("s1")()).toMatchObject({ ok: true });
    const file = join(at.work, JOINED_FILE);
    const kept = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    // Left, not yet confirmed: the link stays only to say so.
    writeFileSync(file, JSON.stringify({ ...kept, leaving: true }), { mode: 0o600 });
    const input = { turnId: "t1", text: "Hi", files: [] };
    at.say({ kind: "call", id: "leaving-start", sid: "s1", call: "start", input });
    await settle(() => expect(at.told).toContain("leave"));
    expect(agent.started).toEqual([]);
    // Confirmed, and another home joined: the former home's link is no longer this computer's.
    const other = { address: "ws://127.0.0.1:1", engineId: OTHER_ENGINE, ...SESSION };
    writeFileSync(file, JSON.stringify({ ...other, id: "00000000-0000-4000-8000-000000000002" }), {
      mode: 0o600,
    });
    void at.open("s2");
    await settle(() => expect(at.ends).toHaveLength(1));
    expect(agent.opened).toHaveLength(1);
  });

  it("#2531: a home this computer left gets no tool answer through, after a Leave and a Join", async () => {
    const agent = scripted([{ type: "ask", id: "q1", kind: "question", prompt: "Which day?" }]);
    const at = await machineAndFakeHome(agent, {}, undefined, true);
    expect(await at.open("s1", { names: [] })()).toMatchObject({ ok: true });
    const turn = { turnId: "t1", text: "Hi", files: [] };
    expect(await at.call("s1", "start", turn)).toMatchObject({ ok: true });
    const asking = proxyCall(agent.opened[0]!.toolServer!).catch(() => 0);
    const asked = await settle(() => {
      const tool = at.heard.find((body) => body.kind === "tool");
      expect(tool).toBeDefined();
      return tool!;
    });
    leaveThenJoin(at.work);
    at.say({ kind: "tool.answer", id: asked.id, status: 200, body: "taken" });
    expect(await asking).not.toBe(200);
    await settle(() => expect(at.ends).toHaveLength(1));
  });

  it("#2531: a home this computer left is sent nothing more, after a Leave and a Join", async () => {
    let later = (): void => {};
    const agent = new ScriptedAgent({
      turns: [
        [
          { type: "pause", ms: 1 },
          { type: "say", pieces: ["Later."] },
        ],
      ],
      capabilities: { canSteer: true, permissionModes: [...MODES] },
      clock: { sleep: () => new Promise<void>((resolve) => (later = resolve)) },
    });
    const at = await machineAndFakeHome(agent);
    expect(await at.open("s1")()).toMatchObject({ ok: true });
    const turn = { turnId: "t1", text: "Hi", files: [] };
    expect(await at.call("s1", "start", turn)).toMatchObject({ ok: true });
    const before = at.heard.length;
    leaveThenJoin(at.work);
    later();
    // What the turn says after it is never sent, and the link ends.
    await settle(() => expect(at.ends).toHaveLength(1));
    expect(JSON.stringify(at.heard.slice(before))).not.toContain("Later.");
  });

  it("#2531: an open waiting on Codex's tool servers starts no program for a home left meanwhile", async () => {
    let listed: (() => void) | undefined;
    const launches: unknown[] = [];
    const startProgram: StartProgram = () => ({
      ended: new Promise((resolve) => (listed = () => resolve({ code: 0, stdout: "[]" }))),
      stop: () => {},
    });
    const codex = new CodexAdapter({
      version: "0.0.0",
      codexPath: "/nonexistent/codex",
      startProgram,
      start(launch) {
        launches.push(launch);
        throw new Error("Not started here.");
      },
    });
    const at = await machineAndFakeHome(codex);
    // A rule about a tool server has Codex's list read before its program starts.
    const opening = at.open("s1", { rules: { deny: ["mcp__github"] } });
    await settle(() => expect(listed).toBeDefined());
    leaveThenJoin(at.work);
    listed!();
    await settle(() => expect(at.ends).toHaveLength(1));
    expect(launches).toEqual([]);
    void opening;
  });

  it("#2531: a machine switched off sends nothing more of its sessions, though no watcher saw it", async () => {
    let later = (): void => {};
    const agent = new ScriptedAgent({
      turns: [
        [
          { type: "pause", ms: 1 },
          { type: "say", pieces: ["Later."] },
        ],
      ],
      capabilities: { canSteer: true, permissionModes: [...MODES] },
      clock: { sleep: () => new Promise<void>((resolve) => (later = resolve)) },
    });
    const at = await machineAndFakeHome(agent);
    expect(await at.open("s1")()).toMatchObject({ ok: true });
    const turn = { turnId: "t1", text: "Hi", files: [] };
    expect(await at.call("s1", "start", turn)).toMatchObject({ ok: true });
    const before = at.heard.length;
    setWork(at.work, { on: false });
    later();
    await settle(() => expect(at.ends).toHaveLength(1));
    expect(JSON.stringify(at.heard.slice(before))).not.toContain("Later.");
  });

  it("#2531: a machine switched off takes no tool answer through, though no watcher saw it", async () => {
    const agent = scripted([{ type: "ask", id: "q1", kind: "question", prompt: "Which day?" }]);
    const at = await machineAndFakeHome(agent, {}, undefined, true);
    expect(await at.open("s1", { names: [] })()).toMatchObject({ ok: true });
    const turn = { turnId: "t1", text: "Hi", files: [] };
    expect(await at.call("s1", "start", turn)).toMatchObject({ ok: true });
    const asking = proxyCall(agent.opened[0]!.toolServer!).catch(() => 0);
    const asked = await settle(() => {
      const tool = at.heard.find((body) => body.kind === "tool");
      expect(tool).toBeDefined();
      return tool!;
    });
    setWork(at.work, { on: false });
    at.say({ kind: "tool.answer", id: asked.id, status: 200, body: "taken" });
    expect(await asking).not.toBe(200);
  });

  it("#2531: a session past a lowered limit sends no tool request, though no watcher saw it", async () => {
    const agent = scripted([{ type: "ask", id: "q1", kind: "question", prompt: "Which day?" }]);
    const at = await machineAndFakeHome(agent);
    const opened = at.open("s1", { names: [], permissionMode: "full-access" });
    expect(await opened()).toMatchObject({ ok: true });
    const turn = { turnId: "t1", text: "Hi", files: [] };
    expect(await at.call("s1", "start", turn)).toMatchObject({ ok: true });
    setWork(at.work, { limit: "read-only" });
    expect(await proxyCall(agent.opened[0]!.toolServer!).catch(() => 0)).not.toBe(200);
    expect(at.heard.filter((body) => body.kind === "tool")).toEqual([]);
  });

  it.each([
    [
      "its link closes",
      async (at: { socket: () => WebSocket; told: string[] }) => {
        at.socket().close();
        // Dialled again: the machine has seen its link end.
        await settle(() => expect(at.told.filter((t) => t === "hello")).toHaveLength(2));
      },
    ],
    [
      "its limit drops below its mode",
      (at: { work: string }) => setWork(at.work, { limit: "read-only" }),
    ],
  ])(
    "#2531: an open waiting on Codex's tool servers starts no program once %s",
    async (_, change) => {
      let listed: (() => void) | undefined;
      const launches: unknown[] = [];
      let settled = 0;
      const codex = new CodexAdapter({
        version: "0.0.0",
        codexPath: "/nonexistent/codex",
        startProgram: () => ({
          ended: new Promise((resolve) => (listed = () => resolve({ code: 0, stdout: "[]" }))),
          stop: () => {},
        }),
        start(launch) {
          launches.push(launch);
          throw new Error("Not started here.");
        },
      });
      const agent: AgentAdapter = {
        kind: "codex",
        capabilities: () => codex.capabilities(),
        openSession: (input) => {
          const opening = codex.openSession(input);
          void opening.catch(() => {}).finally(() => (settled += 1));
          return opening;
        },
      };
      const at = await machineAndFakeHome(agent);
      void at.open("s1", { rules: { deny: ["mcp__github"] }, permissionMode: "full-access" });
      await settle(() => expect(listed).toBeDefined());
      await change(at as never);
      listed!();
      await settle(() => expect(settled).toBe(1));
      expect(launches).toEqual([]);
    },
  );

  it("#2531: an opening session on a lost link keeps its slot until it closes", async () => {
    const program = scripted();
    const late = await program.openSession();
    const release = Promise.withResolvers<void>();
    const close = vi.spyOn(late, "close").mockReturnValue(release.promise);
    const pending = Promise.withResolvers<typeof late>();
    const opening = vi.spyOn(program, "openSession").mockReturnValueOnce(pending.promise);
    const at = await machineAndFakeHome(program);
    at.open("late");
    await settle(() => expect(opening).toHaveBeenCalledOnce());
    at.socket().close();
    await settle(() => expect(at.heard.filter((body) => body.kind === "agents")).toHaveLength(2));
    for (let i = 1; i < MAX_SESSIONS; i++) {
      expect(await at.open(`new-${i}`)()).toMatchObject({ ok: true });
    }
    expect(await at.open("waiting")()).toMatchObject({ ok: false, reason: TOO_MANY_SESSIONS });
    pending.resolve(late);
    await settle(() => expect(close).toHaveBeenCalled());
    const during = await at.open("closing")();
    release.resolve();
    expect(during).toMatchObject({ ok: false, reason: TOO_MANY_SESSIONS });
    expect(await at.open("after")()).toMatchObject({ ok: true });
  });

  it("#2531: a refusal for another engine ends the link but keeps the join", async () => {
    const agent = scripted([{ type: "say", pieces: ["Never"] }]);
    const at = await machineAndFakeHome(agent, {}, manualClock());
    expect(await at.open("s1")()).toMatchObject({ ok: true });
    const ended = { engineId: OTHER_ENGINE, machineId: SESSION.id };
    at.socket().send(JSON.stringify({ t: "refused", reason: "revoked", ended }));
    const input = { turnId: "t1", text: "Hi", files: [] };
    at.say({ kind: "call", id: "start", sid: "s1", call: "start", input });
    await settle(() => expect(at.ends.length + agent.started.length).toBeGreaterThan(0));
    expect(agent.started).toEqual([]);
    expect(at.ends).toHaveLength(1);
    expect(readWork(at.work).home).toMatchObject({ engineId: FAKE_ENGINE, ...SESSION });
  });

  it("#2531: a revoked link immediately stops approvals, replies and waiting launches", async () => {
    const program = scripted([
      { type: "ask", id: "a1", kind: "approval", prompt: "Run it?" },
      { type: "say", pieces: ["Ran it."] },
    ]);
    const session = await program.openSession();
    const respond = vi.spyOn(session, "respond");
    const close = vi.spyOn(session, "close");
    vi.spyOn(program, "openSession").mockResolvedValueOnce(session);
    const listed = Promise.withResolvers<{ code: number; stdout: string }>();
    const start = vi.fn(() => {
      throw new Error("Not started here.");
    });
    const codex = new CodexAdapter({
      version: "0.0.0",
      codexPath: "/nonexistent/codex",
      startProgram: () => ({ ended: listed.promise, stop: () => {} }),
      start,
    });
    const opening = vi.spyOn(codex, "openSession");
    const at = await machineAndFakeHome(codex, { claude: program });
    expect(await at.open("s1", { agent: "claude", subscription: "claude" })()).toMatchObject({
      ok: true,
    });
    expect(await at.call("s1", "start", { turnId: "t1", text: "Hi", files: [] })).toMatchObject({
      ok: true,
    });
    at.open("s2", { rules: { deny: ["mcp__github"] } });
    await settle(() => expect(opening).toHaveBeenCalledOnce());
    const before = at.heard.length;
    const ended = { engineId: FAKE_ENGINE, machineId: SESSION.id };
    at.socket().send(JSON.stringify({ t: "refused", reason: "revoked", ended }));
    const input = { requestId: "a1", answer: { optionId: "allow" } };
    at.say({ kind: "call", id: "approve", sid: "s1", call: "respond", input });
    await settle(() => expect(at.ends.length || at.heard.length > before).toBeTruthy());
    listed.resolve({ code: 0, stdout: "[]" });
    await expect(opening.mock.results[0]!.value).rejects.toThrow();
    expect.soft(respond).not.toHaveBeenCalled();
    expect.soft(at.heard.slice(before)).toEqual([]);
    expect.soft(start).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalled();
    expect(at.ends).toHaveLength(1);
  });

  it.each(["request", "answer"])(
    "#2531: a lower limit blocks a tools/list %s while the session opens",
    async (direction) => {
      const program = scripted();
      const opening = Promise.withResolvers<OpenSessionInput>();
      const release = Promise.withResolvers<void>();
      const agent: AgentAdapter = {
        kind: "scripted",
        capabilities: () => program.capabilities(),
        async openSession(input) {
          opening.resolve(input);
          await release.promise;
          return program.openSession(input);
        },
      };
      const at = await machineAndFakeHome(agent, {}, undefined, direction === "answer");
      setWork(at.work, { limit: "ask" });
      const opened = at.open("s1", { names: [], permissionMode: "full-access" });
      const input = await opening.promise;
      expect(input.permissionMode).toBe("ask");
      const list = () => proxyCall(input.toolServer!, "tools/list");
      if (direction === "request") expect(await list()).toBe(200);
      const tools = () => at.heard.filter((body) => body.kind === "tool");
      const pending = direction === "answer" ? list() : undefined;
      await settle(() => expect(tools()).toHaveLength(1));
      setWork(at.work, { limit: "read-only" });
      if (pending) at.say({ kind: "tool.answer", id: tools()[0]!.id, status: 200, body: "taken" });
      const status = await (pending ?? list());
      release.resolve();
      expect(await opened()).toMatchObject({ ok: false });
      expect(status).toBe(403);
      expect(tools()).toHaveLength(1);
    },
  );

  it("#2531: a refusal on a link of a home left forgets only that home, though the next has the same session id", async () => {
    const next = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    await new Promise((resolve) => next.once("listening", resolve));
    onTestFinished(() => new Promise<void>((resolve) => next.close(() => resolve())));
    let dialled = 0;
    next.on("connection", (each) => {
      dialled += 1;
      each.terminate();
    });
    const at = await machineAndFakeHome(scripted());
    const { port } = next.address() as AddressInfo;
    leaveThenJoin(at.work, `ws://127.0.0.1:${port}`, SESSION.id);
    // The home left ends the session it knew, named by its own engine id.
    const ended = { engineId: FAKE_ENGINE, machineId: SESSION.id };
    at.socket().send(JSON.stringify({ t: "refused", reason: "revoked", ended }));
    at.socket().close();
    await settle(() => expect(dialled).toBeGreaterThan(0));
    expect(readWork(at.work).home).toMatchObject({ engineId: OTHER_ENGINE, id: SESSION.id });
  });

  it("#2531: takes a session's id once though both asks for it wait on an idle close", async () => {
    const program = scripted();
    let release = (): void => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    let slow = true;
    const agent: AgentAdapter = {
      kind: "scripted",
      capabilities: () => program.capabilities(),
      openSession: async (input) => {
        const session = await program.openSession(input);
        // The idle ones end at once, and say so only when the test says.
        const held = slow;
        return {
          ...session,
          subscribe: (listener) => session.subscribe(listener),
          close: () => {
            const closing = session.close();
            return held ? gate.then(() => closing) : closing;
          },
        };
      },
    };
    const at = await machineAndFakeHome(agent);
    for (let n = 0; n < MAX_SESSIONS; n++) {
      expect(await at.open(`idle-${n}`)()).toMatchObject({ ok: true });
    }
    slow = false;
    // Each ask for "again" makes room by closing an idle one, and waits on it.
    const first = at.open("again");
    expect(await at.open("filler")()).toMatchObject({ ok: true });
    const second = at.open("again");
    // A place frees meanwhile.
    expect(await at.call("filler", "close")).toMatchObject({ ok: true });
    release();
    const answers = [await first(), await second()];
    expect(answers.map((answer) => answer.ok).sort()).toEqual([false, true]);
    expect(program.opened).toHaveLength(MAX_SESSIONS + 2);
  });

  it("#2531: a start refused late leaves the next turn's tool calls and place alone", async () => {
    const program = scripted([{ type: "ask", id: "q1", kind: "question", prompt: "Which day?" }]);
    let refuse = (): void => {};
    let starts = 0;
    const agent: AgentAdapter = {
      kind: "scripted",
      capabilities: () => program.capabilities(),
      openSession: async (input) => {
        const session = await program.openSession(input);
        return {
          ...session,
          subscribe: (listener) => session.subscribe(listener),
          // The first start is refused only after the next has begun.
          startTurn: (turn) =>
            starts++ === 0
              ? new Promise<void>((_, reject) => (refuse = () => reject(new Error("Not now."))))
              : session.startTurn(turn),
          steerTurn: (steer) => session.steerTurn(steer),
          interruptTurn: () => session.interruptTurn(),
          respond: (answer) => session.respond(answer),
          close: () => session.close(),
        };
      },
    };
    const at = await machineAndFakeHome(agent);
    expect(await at.open("s1", { names: [] })()).toMatchObject({ ok: true });
    const server = program.opened[0]!.toolServer!;
    const late = at.call("s1", "start", { turnId: "t1", text: "Hi", files: [] });
    await settle(() => expect(starts).toBe(1));
    expect(await at.call("s1", "start", { turnId: "t2", text: "Hi", files: [] })).toMatchObject({
      ok: true,
    });
    refuse();
    expect(await late).toMatchObject({ ok: false });
    // A call of t2's still goes home.
    void proxyCall(server).catch(() => {});
    await settle(() =>
      expect(at.heard).toContainEqual(expect.objectContaining({ kind: "tool", sid: "s1" })),
    );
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

  it("#2531: a session opened with one of the program's own modes runs as one without it", async () => {
    const agent = scripted();
    const at = await machineAndFakeHome(agent);
    expect(await at.open("s1", { mode: "build" })()).toMatchObject({ ok: true });
    expect(agent.opened.map(({ mode }) => mode)).toEqual([undefined]);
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

  it("#2531: after a limit drops the close notice carries no conversation details", async () => {
    const program = new ScriptedAcp();
    const opencode = new AcpAdapter({ ...ACP, start: () => program.process });
    const at = await machineAndFakeHome(scripted(), { opencode });
    expect(await at.open("s1", { ...ACP_THERE, permissionMode: "full-access" })()).toMatchObject({
      ok: true,
    });
    const before = at.heard.length;
    setWork(at.work, { limit: "ask" });
    program.exit({ status: "success" });
    await settle(() => expect(at.heard.length).toBeGreaterThan(before));
    expect(at.heard.slice(before)).toEqual([
      { kind: "event", sid: "s1", event: { type: "session", status: "closed" } },
    ]);
  });

  it.each([
    { kind: "file_change", paths: ["../../../work.json"] },
    { kind: "file_change", paths: ["notes", "settings-link"] },
    { kind: "file_change", paths: ["second-name"] },
    { kind: "file_change", paths: ["cut…path"] },
    { kind: "file_change" },
    { kind: "command", command: "cat > ../../../work.json" },
    { kind: "access" },
    { kind: "access", paths: ["../../.."] },
  ] as const)(
    "#4484: the home cannot approve a change to this computer's work settings, %j",
    async (action) => {
      const agent = scripted([
        { type: "ask", id: "a1", kind: "approval", prompt: "Change this?", action },
      ]);
      const session = await agent.openSession();
      const respond = vi.spyOn(session, "respond");
      vi.spyOn(agent, "openSession").mockResolvedValueOnce(session);
      const at = await machineAndFakeHome(agent);
      setWork(at.work, { limit: "ask" });
      expect(await at.open("s1", { permissionMode: "full-access" })()).toMatchObject({ ok: true });
      const folder = join(at.work, "bots", FAKE_ENGINE, "pip");
      const settings = join(at.work, WORK_FILE);
      symlinkSync(settings, join(folder, "settings-link"));
      linkSync(settings, join(folder, "second-name"));
      expect(await at.call("s1", "start", { turnId: "t1", text: "Hi", files: [] })).toMatchObject({
        ok: true,
      });
      const allowed = await at.call("s1", "respond", {
        requestId: "a1",
        answer: { optionId: "allow" },
      });
      expect(allowed).toMatchObject({ ok: false });
      expect(respond).not.toHaveBeenCalled();
      expect(at.heard).toContainEqual({
        kind: "event",
        sid: "s1",
        event: {
          type: "turn_ended",
          turnId: "t1",
          outcome: "failed",
          failure: { kind: "other", message: CHANGES_WORK },
        },
      });
      expect(at.heard).not.toContainEqual(
        expect.objectContaining({ event: expect.objectContaining({ type: "request" }) }),
      );
      expect(readWork(at.work).limit).toBe("ask");
    },
  );

  it.each([
    { kind: "command", command: "cd sub && ls *.ts" },
    { kind: "access", paths: [] },
  ] as const)(
    "#4484: the home can approve what can't change this computer's work settings, %j",
    async (action) => {
      const agent = scripted([
        { type: "ask", id: "a1", kind: "approval", prompt: "Go ahead?", action },
      ]);
      const at = await machineAndFakeHome(agent);
      setWork(at.work, { limit: "ask" });
      expect(await at.open("s1", { permissionMode: "full-access" })()).toMatchObject({ ok: true });
      expect(await at.call("s1", "start", { turnId: "t1", text: "Hi", files: [] })).toMatchObject({
        ok: true,
      });
      await settle(() =>
        expect(at.heard).toContainEqual(
          expect.objectContaining({
            event: expect.objectContaining({ type: "request", id: "a1", status: "open", action }),
          }),
        ),
      );
      const allowed = await at.call("s1", "respond", {
        requestId: "a1",
        answer: { optionId: "allow" },
      });
      expect(allowed).toMatchObject({ ok: true });
    },
  );

  it("#4484: checks again when the home approves, even for a bot's own file with the same name", async () => {
    const edit = {
      type: "ask",
      kind: "approval",
      prompt: "Write this file?",
      action: { kind: "file_change", paths: [WORK_FILE] },
    } as const;
    const agent = scripted([
      { ...edit, id: "a1" },
      { ...edit, id: "a2" },
    ]);
    const at = await machineAndFakeHome(agent);
    setWork(at.work, { limit: "auto-edit" });
    expect(await at.open("s1", { permissionMode: "full-access" })()).toMatchObject({ ok: true });
    const allow = (requestId: string) =>
      at.call("s1", "respond", { requestId, answer: { optionId: "allow" } });
    expect(await at.call("s1", "start", { turnId: "t1", text: "Hi", files: [] })).toMatchObject({
      ok: true,
    });
    expect(await allow("a1")).toMatchObject({ ok: true });
    await settle(() =>
      expect(at.heard).toContainEqual(
        expect.objectContaining({
          event: expect.objectContaining({ type: "request", id: "a2", status: "open" }),
        }),
      ),
    );
    symlinkSync(join(at.work, WORK_FILE), join(agent.opened[0]!.cwd, WORK_FILE));
    expect(await allow("a2")).toMatchObject({ ok: false });
    expect(readWork(at.work).limit).toBe("auto-edit");
  });

  it("#2531: a session opened past the limit its person then lowers runs no more turns", async () => {
    const agent = scripted([{ type: "say", pieces: ["Never"] }]);
    const at = await machineAndFakeHome(agent);
    expect(await at.open("s1", { permissionMode: "full-access" })()).toMatchObject({ ok: true });
    setWork(at.work, { limit: "ask" });
    const started = await at.call("s1", "start", { turnId: "t1", text: "Hi", files: [] });
    expect(started).toMatchObject({ ok: false, reason: LIMIT_LOWERED });
    expect(agent.started).toEqual([]);
  });

  it("#2531: keeps each home's bots apart: a bot of another home with the same id has its own folder and conversations", async () => {
    const agent = new ScriptedAgent({
      turns: [],
      sessionId: "conversation-there",
      capabilities: { canResumeAfterRestart: true },
    });
    const at = await machineAndFakeHome(agent);
    // What a home joined before kept for its own Pip.
    writeFileSync(
      join(at.work, CONVERSATIONS_FILE),
      JSON.stringify({ pip: ["older-home"], [`${OTHER_ENGINE}/pip`]: ["other-home"] }),
    );
    expect(await at.open("s1", { resumeSessionId: "older-home" })()).toMatchObject({ ok: true });
    expect(await at.open("s2", { resumeSessionId: "other-home" })()).toMatchObject({ ok: true });
    expect(agent.opened.map((each) => each.resumeSessionId)).toEqual([undefined, undefined]);
    expect(agent.opened[0]!.cwd).toBe(join(at.work, "bots", FAKE_ENGINE, "pip"));
    await settle(() =>
      expect(JSON.parse(readFileSync(join(at.work, CONVERSATIONS_FILE), "utf8"))).toMatchObject({
        [`${FAKE_ENGINE}/pip`]: ["conversation-there"],
      }),
    );
  });

  it("#2531: sends home what a program says as it opens, before anything else heard it", async () => {
    const notice: AgentEvent = { type: "notice", notice: { kind: "warning", text: "No tools." } };
    // A program that holds what it said for its first listener only.
    const agent: AgentAdapter = {
      kind: "scripted",
      capabilities: () => scripted().capabilities(),
      openSession: async () => {
        const held = [notice];
        return {
          subscribe: (listener) => {
            listener({ type: "session", status: "ready" });
            for (const event of held.splice(0)) listener(event);
            return () => {};
          },
          startTurn: async () => {},
          steerTurn: async () => {},
          interruptTurn: async () => {},
          respond: async () => {},
          close: async () => {},
        };
      },
    };
    const at = await machineAndFakeHome(agent);
    expect(await at.open("s1")()).toMatchObject({ ok: true });
    await settle(() =>
      expect(at.heard).toContainEqual({ kind: "event", sid: "s1", event: notice }),
    );
  });

  it("#4240: a card from a home that sends no name says it, in the program's own words", async () => {
    const agent = scripted([{ type: "say", pieces: ["Hi."] }]);
    const at = await machineAndFakeHome(agent);
    expect(await at.open("s1", { names: [] })()).toMatchObject({ ok: true });
    const turn = { turnId: "t1", text: "Hi", files: [] };
    expect(await at.call("s1", "start", turn)).toMatchObject({ ok: true });
    expect(agent.opened[0]!.engineToolCard!("set_effort", { effort: "high" })).toBeUndefined();
  });

  it('#2531: a message and a question name the bot\'s folder there as ".", also while a message streams, and an approval stays exact', async () => {
    // Said by a program that knows its folder by the name it was given and by its real one.
    const steps: ScriptStep[] = [];
    const agent = new ScriptedAgent({ turns: [steps] });
    const openSession = agent.openSession.bind(agent);
    const answers: unknown[] = [];
    vi.spyOn(agent, "openSession").mockImplementation(async (input) => {
      const session = await openSession(input);
      const respond = session.respond.bind(session);
      vi.spyOn(session, "respond").mockImplementation((answer) => {
        answers.push(answer);
        return respond(answer);
      });
      return session;
    });
    const at = await machineAndFakeHome(agent);
    expect(await at.open("s1")()).toMatchObject({ ok: true });
    const given = agent.opened[0]!.cwd;
    const real = realpathSync(given);
    const cut = Math.floor(real.length / 2);
    const command = `cat ${given}/notes.md`;
    steps.push(
      {
        type: "say",
        id: "m1",
        pieces: ["It is in ", real.slice(0, cut), real.slice(cut), `/a.md and ${given}/b.md.`],
      },
      { type: "say", id: "m2", pieces: ["Either ", "/", " or not."] },
      // Another bot's folder there, whose name goes on from this one's.
      { type: "say", id: "m3", pieces: ["Not in ", given, `-2/a.md, but in ${given}`] },
      {
        type: "work",
        id: "w2",
        kind: "command",
        title: "ls",
        status: "completed",
        detail: `${given}-2/a.md\n${given}/a.md\n${given}`,
      },
      {
        type: "work",
        id: "w1",
        kind: "thinking",
        title: "Thinking",
        status: "running",
        detail: `Look in ${given.slice(0, cut)}`,
      },
      {
        type: "ask",
        id: "a1",
        kind: "approval",
        prompt: `Run ${command}?`,
        action: { kind: "command", command },
      },
      {
        type: "ask",
        id: "q1",
        kind: "question",
        prompt: `Keep ${real}/notes.md?`,
        text: `Keep ${real}/notes.md, or ${given}/b.md?`,
        options: [
          {
            id: `${given}/notes.md`,
            label: `Only ${given}/notes.md`,
            description: `Leaves the rest of ${given} alone`,
          },
        ],
      },
    );
    expect(await at.call("s1", "start", { turnId: "t1", text: "Hi", files: [] })).toMatchObject({
      ok: true,
    });
    const events = () => at.heard.flatMap((body) => (body.event ? [body.event as AgentEvent] : []));
    const asked = (id: string) =>
      settle(() => {
        const found = events().find((event) => event.type === "request" && event.id === id);
        expect(found).toBeDefined();
        return found;
      });
    expect(await asked("a1")).toMatchObject({ prompt: `Run ${command}?`, action: { command } });
    const answer = { optionId: "allow" };
    expect(await at.call("s1", "respond", { requestId: "a1", answer })).toMatchObject({ ok: true });
    expect(await asked("q1")).toMatchObject({
      prompt: "Keep ./notes.md?",
      text: "Keep ./notes.md, or ./b.md?",
      // The answer names the option by its id, as the program gave it.
      options: [
        {
          id: `${given}/notes.md`,
          label: "Only ./notes.md",
          description: "Leaves the rest of . alone",
        },
      ],
    });
    const texts = (id: string) =>
      events().flatMap((event) =>
        event.type === "message" && event.id === id ? [event.text] : [],
      );
    expect(texts("m1")).toEqual([
      "It is in ",
      "It is in ",
      // All of the folder, which can still be the start of another bot's.
      "It is in ",
      "It is in ./a.md and ./b.md.",
    ]);
    expect(texts("m2")).toEqual(["Either ", "Either ", "Either / or not."]);
    expect(texts("m3")).toEqual(["Not in ", "Not in ", `Not in ${given}-2/a.md, but in .`]);
    expect(events()).toContainEqual(expect.objectContaining({ id: "w1", detail: "Look in " }));
    expect(events()).toContainEqual(
      expect.objectContaining({ id: "w2", detail: `${given}-2/a.md\n./a.md\n.` }),
    );

    const picked = { requestId: "q1", answer: { optionId: `${given}/notes.md` } };
    expect(await at.call("s1", "respond", picked)).toMatchObject({ ok: true });
    expect(answers.at(-1)).toMatchObject(picked);
  });

  it("#2531: a failed turn's words, a warning and a command's words name the bot's folder there as \".\", and what ran stays exact", async () => {
    const steps: ScriptStep[] = [];
    const agent = new ScriptedAgent({ turns: [steps] });
    const at = await machineAndFakeHome(agent);
    expect(await at.open("s1")()).toMatchObject({ ok: true });
    const folder = agent.opened[0]!.cwd;
    const ran = { title: `cat ${folder}/a.md`, input: { command: "cat a.md", cwd: folder } };
    // As an adapter leaves one it cut inside the folder.
    const words = "w".repeat(COMMAND_TEXT_MAX_CHARS - 31);
    steps.push(
      {
        type: "commands",
        commands: [
          {
            name: "tidy",
            kind: "skill",
            description: `Tidies ${folder}.`,
            hint: `${folder}/[file]`,
          },
          { name: "sort", kind: "command", hint: `${words} ${folder.slice(0, 30)}` },
          { name: "root", kind: "command", hint: "/" },
        ],
      },
      { type: "notice", notice: { kind: "warning", text: `Can't read ${folder}/b.json.` } },
      { type: "work", id: "w1", kind: "command", status: "completed", ...ran },
      {
        type: "end",
        outcome: "failed",
        failure: { kind: "other", message: `${folder}/c.json isn't valid.`, requestLimit: true },
      },
    );
    expect(await at.call("s1", "start", { turnId: "t1", text: "Hi", files: [] })).toMatchObject({
      ok: true,
    });
    const events = () => at.heard.flatMap((body) => (body.event ? [body.event as AgentEvent] : []));
    await settle(() =>
      expect(events()).toContainEqual(
        expect.objectContaining({
          type: "turn_ended",
          failure: { kind: "other", message: "./c.json isn't valid.", requestLimit: true },
        }),
      ),
    );
    expect(events()).toContainEqual({
      type: "commands",
      commands: [
        { name: "tidy", kind: "skill", description: "Tidies ..", hint: "./[file]" },
        { name: "sort", kind: "command", hint: `${words} ` },
        { name: "root", kind: "command", hint: "/" },
      ],
    });
    expect(events()).toContainEqual({
      type: "notice",
      notice: { kind: "warning", text: "Can't read ./b.json." },
    });
    expect(events()).toContainEqual(expect.objectContaining({ id: "w1", ...ran }));
  });

  it("#2531: a question its program's adapter cut inside the bot's folder there names no part of it, and a short one stays as it is", async () => {
    const steps: ScriptStep[] = [];
    const agent = new ScriptedAgent({ turns: [steps] });
    const at = await machineAndFakeHome(agent);
    // The longest name a bot's folder has, so a label can be cut before the folder ends.
    expect(await at.open("s1", { botId: "p".repeat(40) })()).toMatchObject({ ok: true });
    const folder = agent.opened[0]!.cwd;
    /** As an adapter leaves a text of more than `max` that reaches into the folder. */
    const cut = (max: number, into: number) => {
      const words = "w".repeat(max - into - 1);
      return { given: `${words} ${folder.slice(0, into)}`, shown: `${words} ` };
    };
    const [prompt, label] = [cut(ASK_PROMPT_MAX_CHARS, 60), cut(ASK_LABEL_MAX_CHARS, 30)];
    steps.push({
      type: "ask",
      id: "q1",
      kind: "question",
      prompt: prompt.given,
      options: [
        { id: "1", label: label.given },
        { id: "2", label: folder.slice(0, ASK_LABEL_MAX_CHARS) },
        // Not cut: each is a place of its own the person can choose.
        { id: "3", label: "/" },
        { id: "4", label: folder.slice(0, 20) },
      ],
    });
    expect(await at.call("s1", "start", { turnId: "t1", text: "Hi", files: [] })).toMatchObject({
      ok: true,
    });
    await settle(() =>
      expect(at.heard).toContainEqual(
        expect.objectContaining({
          event: expect.objectContaining({
            type: "request",
            prompt: prompt.shown,
            options: [
              { id: "1", label: label.shown },
              { id: "2", label: "." },
              { id: "3", label: "/" },
              { id: "4", label: folder.slice(0, 20) },
            ],
          }),
        }),
      ),
    );
  });

  it.each<
    [string, ScriptStep, string, (at: Awaited<ReturnType<typeof machineAndFakeHome>>) => unknown]
  >([
    [
      "stopped at home sends that end once its program closes the message",
      { type: "ask", id: "q1", kind: "question", prompt: "Which day?" },
      "It is in .",
      (at) => at.call("s1", "interrupt"),
    ],
    [
      "that computer ends itself goes without that end",
      { type: "ask", id: "a1", kind: "approval", prompt: "Edit?", action: { kind: "file_change" } },
      "It is in ",
      () => {},
    ],
  ])(
    "#2531: a run stopped while a message's end is held back: one %s",
    async (_which, ask, last, stop) => {
      const steps: ScriptStep[] = [];
      const agent = new ScriptedAgent({ turns: [steps] });
      const at = await machineAndFakeHome(agent);
      expect(await at.open("s1")()).toMatchObject({ ok: true });
      const folder = agent.opened[0]!.cwd;
      steps.push({ type: "say", id: "m1", pieces: ["It is in ", folder], unfinished: true }, ask);
      expect(await at.call("s1", "start", { turnId: "t1", text: "Hi", files: [] })).toMatchObject({
        ok: true,
      });
      const events = () =>
        at.heard.flatMap((body) => (body.event ? [body.event as AgentEvent] : []));
      const texts = () =>
        events().flatMap((event) => (event.type === "message" ? [event.text] : []));
      await settle(() => expect(texts()).toEqual(["It is in ", "It is in "]));
      await stop(at);
      await settle(() =>
        expect(events()).toContainEqual(expect.objectContaining({ type: "turn_ended" })),
      );
      expect(texts().at(-1)).toBe(last);
      expect(JSON.stringify(at.heard)).not.toContain(folder);
    },
  );

  it("#2531: offers and runs only the agents this build offers", async () => {
    const unreleased = scripted();
    const at = await machineAndFakeHome(scripted(), { copilot: unreleased });
    const said = at.heard.find((body) => body.kind === "agents")!;
    expect(Object.keys(said.agents as object)).toEqual(["codex"]);
    expect(await at.open("s1", { agent: "copilot", subscription: "copilot" })()).toMatchObject({
      ok: false,
    });
    expect(unreleased.opened).toEqual([]);
  });

  it("#2531: its proxy gives a request the turn it came in, never one that started while its body came", async () => {
    const agent = scripted(
      [{ type: "ask", id: "q1", kind: "question", prompt: "Which day?" }],
      [{ type: "ask", id: "q2", kind: "question", prompt: "Which time?" }],
    );
    const at = await machineAndFakeHome(agent);
    expect(await at.open("s1", { names: [] })()).toMatchObject({ ok: true });
    const server = agent.opened[0]!.toolServer!;
    const turn = (turnId: string) => at.call("s1", "start", { turnId, text: "Hi", files: [] });
    expect(await turn("t1")).toMatchObject({ ok: true });
    const url = new URL(server.url);
    const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: {} });
    const reading = Promise.withResolvers<void>();
    const started = channel("http.server.request.start");
    const watch = (message: unknown) => {
      const { request } = message as { request: IncomingMessage };
      if (request.headers.host === url.host) request.once("readable", reading.resolve);
    };
    started.subscribe(watch);
    const status = Promise.withResolvers<number>();
    const req = request(url, {
      method: "POST",
      headers: { authorization: `Bearer ${server.bearerToken}` },
    });
    onTestFinished(() => {
      started.unsubscribe(watch);
      req.destroy();
    });
    req.on("error", status.reject);
    req.on("response", (response) => {
      response.resume();
      status.resolve(response.statusCode!);
    });
    req.write(body.slice(0, 10));
    // The proxy has taken the turn before it reads the first bytes of the body.
    expect(await Promise.race([reading.promise, status.promise])).toBeUndefined();
    expect(await at.call("s1", "interrupt")).toMatchObject({ ok: true });
    expect(await turn("t2")).toMatchObject({ ok: true });
    req.end(body.slice(10));
    expect(await status.promise).toBe(403);
    expect(at.heard.some((each) => each.kind === "tool")).toBe(false);
  });

  it("#2531: ends a turn whose program asks something too long to send home, and closes its session", async () => {
    const agent = scripted([
      { type: "ask", id: "q1", kind: "question", prompt: "x".repeat(HARD_FRAME_BYTES) },
    ]);
    const at = await machineAndFakeHome(agent);
    expect(await at.open("s1")()).toMatchObject({ ok: true });
    expect(await at.call("s1", "start", { turnId: "t1", text: "Hi", files: [] })).toMatchObject({
      ok: true,
    });
    await settle(() =>
      expect(at.heard).toContainEqual({
        kind: "event",
        sid: "s1",
        event: {
          type: "turn_ended",
          turnId: "t1",
          outcome: "failed",
          failure: { kind: "other", message: ASKED_TOO_MUCH },
        },
      }),
    );
    await settle(() =>
      expect(at.heard).toContainEqual({
        kind: "event",
        sid: "s1",
        event: { type: "session", status: "closed" },
      }),
    );
  });

  it("#2531: measures what it sends home as the whole frame the home reads", async () => {
    // A question whose event alone fits, and whose frame does not by a byte.
    const event = {
      kind: "event",
      sid: "s1",
      event: {
        type: "request",
        turnId: "t1",
        id: "q1",
        kind: "question",
        prompt: "",
        options: [],
        status: "open",
      },
    };
    const room = MAX_CLIENT_FRAME_BYTES - JSON.stringify({ t: "work", body: event }).length;
    const agent = scripted([
      { type: "ask", id: "q1", kind: "question", prompt: "x".repeat(room + 1) },
    ]);
    const at = await machineAndFakeHome(agent);
    expect(await at.open("s1")()).toMatchObject({ ok: true });
    expect(await at.call("s1", "start", { turnId: "t1", text: "Hi", files: [] })).toMatchObject({
      ok: true,
    });
    await settle(() =>
      expect(at.heard).toContainEqual({
        kind: "event",
        sid: "s1",
        event: {
          type: "turn_ended",
          turnId: "t1",
          outcome: "failed",
          failure: { kind: "other", message: ASKED_TOO_MUCH },
        },
      }),
    );
    expect(JSON.stringify(at.heard)).not.toContain('"type":"request"');
  });

  it("#2531: a queued ACP opening starts no program after its deadline", async () => {
    const slow = new ScriptedAcp().on("initialize", undefined);
    const start = vi.fn(() => new ScriptedAcp().process).mockReturnValueOnce(slow.process);
    const opencode = new AcpAdapter({ ...ACP, start });
    const clock = manualClock();
    const at = await machineAndFakeHome(scripted(), { opencode }, clock);
    at.open("slow", ACP_THERE);
    await slow.next("initialize");
    const queued = at.open("queued", ACP_THERE);
    // The link stays live while the adapter waits for the first handshake.
    for (let waited = 0; waited < OPEN_WAIT_MS; waited += 30_000) {
      expect(await at.call("none", "interrupt")).toMatchObject({ ok: false });
      clock.advance(30_000);
    }
    expect(await queued()).toMatchObject({ ok: false, reason: COULD_NOT_START });
    expect(start).toHaveBeenCalledOnce();
    slow.exit({ status: "cancelled" });
    expect(await at.open("fresh", ACP_THERE)()).toMatchObject({ ok: true });
    expect(start).toHaveBeenCalledTimes(2);
  });

  it("#2531: frees the place of a program that never opens, and closes it if it opens late", async () => {
    const agent = scripted();
    // The program already started. Only the adapter's return is late.
    const session = await agent.openSession();
    const close = vi.spyOn(session, "close");
    const pending = Promise.withResolvers<typeof session>();
    vi.spyOn(agent, "openSession").mockReturnValueOnce(pending.promise);
    const clock = manualClock();
    const at = await machineAndFakeHome(agent, {}, clock);
    const answer = at.open("s1");
    // Heard from the home all the while, as its pings keep a link.
    for (let waited = 0; waited < OPEN_WAIT_MS; waited += 30_000) {
      expect(await at.call("none", "interrupt")).toMatchObject({ ok: false });
      clock.advance(30_000);
    }
    expect(await answer()).toMatchObject({ ok: false, reason: COULD_NOT_START });
    pending.resolve(session);
    await settle(() => expect(close).toHaveBeenCalledOnce());
  });

  it("#2531: ends a link whose home sends a frame larger than a home ever sends", async () => {
    const at = await machineAndFakeHome(scripted());
    at.socket().send("x".repeat(HARD_FRAME_BYTES + 1));
    await settle(() => expect(at.ends).toContain(1009));
  });
});

describe("Always allow with another computer", () => {
  const GIT_STATUS = { kind: "command", command: "git status" };
  const run: ScriptStep[] = [
    {
      type: "ask",
      id: "check",
      kind: "approval",
      prompt: "git status",
      options: [
        { id: "allow_once", label: "Allow" },
        { id: "decline", label: "Decline" },
      ],
      action: { ...GIT_STATUS, exact: true } as RequestAction,
    },
    { type: "say", pieces: ["Checked."] },
  ];

  /** A bot at home, a machine it can work on, and the same command asked for in every run. */
  async function twoComputers(steps = run) {
    const agent = Object.assign(scripted(...Array.from({ length: 8 }, () => steps)), {
      look: async () => ({ found: true as const, signedIn: true }),
    });
    const at = await machineAndHome(agent, null);
    await ask(at.me, "call", "agents.look");
    let sent = 0;
    const answers: unknown[] = [];
    /** Sends a message, and gives how its run's command was answered: by a card, or from the list. */
    const next = async (answer: Frame): Promise<"asked" | "from the list"> => {
      sent += 1;
      expect(await at.send(`Check ${sent}`)).toMatchObject({ ok: true });
      const request = await settle(async () => {
        const { turns, requests } = await snapshot(at.me, at.taskId);
        expect(turns).toHaveLength(sent);
        const found = requests.find((each) => each.turnId === turns.at(-1)!.id);
        expect(found).toBeDefined();
        return found!;
      });
      const open = request.status === "open";
      if (open) {
        const { turnId, id: requestId } = request;
        expect(await command(at.me, "request.answer", { turnId, requestId, answer })).toMatchObject(
          { ok: true },
        );
      } else expect(request.answer).toEqual({ optionId: "allow_once", standing: true });
      await settle(async () => expect((await at.turns()).at(-1)!.status).toBe("finished"));
      const { requests } = await snapshot(at.me, at.taskId);
      answers.push(requests.find((each) => each.turnId === request.turnId)!.answer);
      return open ? "asked" : "from the list";
    };
    // Refused until the machine has said its sign-in.
    const moveTo = (worksOn: string | null) =>
      settle(async () => {
        const payload = { botId: at.botId, worksOn, subscription: "codex" };
        expect((await command(at.me, "bot.relocate", payload)).reason).toBeUndefined();
      });
    const remove = (action: Frame) =>
      command(at.me, "bot.update", { botId: at.botId, edit: { allowed: { remove: [action] } } });
    const list = async () => {
      const { allowed, allowedOn } = (await botNow(at.me, "Pip")) as Frame;
      return { allowed, allowedOn };
    };
    return { ...at, next, moveTo, remove, list, answers };
  }
  const always = { optionId: "allow_once", always: true };
  const once = { optionId: "allow_once" };

  it("#5718: moving a bot never takes a folder permission to the other computer", async () => {
    const readScope = { kind: "read_folder", path: "/work/May" } as const;
    const first = run[0]!;
    if (first.type !== "ask") throw new Error();
    const { next, moveTo, machineId } = await twoComputers([
      { ...first, action: { kind: "tool", tool: "Read", readScope, readFolders: ["1:2"] } },
      run[1]!,
    ]);
    expect(await next({ ...once, readScope })).toBe("asked");
    expect(await next(once)).toBe("from the list");
    await moveTo(machineId);
    expect(await next({ ...once, readScope })).toBe("asked");
    expect(await next(once)).toBe("from the list");
    await moveTo(null);
    expect(await next(once)).toBe("from the list");
  });

  it("#2531: Always allow counts only on the computer where it was given", async () => {
    const { next, moveTo, remove, list, answers, machineId } = await twoComputers();
    expect(await next(always)).toBe("asked");
    expect(await next(once)).toBe("from the list");
    expect(await list()).toEqual({ allowed: [GIT_STATUS], allowedOn: undefined });

    await moveTo(machineId);
    expect(await next(always)).toBe("asked");
    expect(await next(once)).toBe("from the list");
    expect(await list()).toEqual({
      allowed: [GIT_STATUS, GIT_STATUS],
      allowedOn: [null, machineId],
    });
    // The answer says where it counts, for the chat's line.
    expect(answers[0]).toEqual(always);
    expect(answers[2]).toEqual({ ...always, on: machineId });

    // Each is taken away by itself: this computer's, taken away again from another device, leaves
    // the other computer's.
    await moveTo(null);
    expect(await next(once)).toBe("from the list");
    for (const _ of [1, 2]) {
      expect(await remove({ ...GIT_STATUS, on: null })).toMatchObject({ ok: true });
      expect(await list()).toEqual({ allowed: [GIT_STATUS], allowedOn: [machineId] });
    }
    expect(await next(once)).toBe("asked");
    await moveTo(machineId);
    expect(await next(once)).toBe("from the list");
    expect(await remove({ ...GIT_STATUS, on: machineId })).toMatchObject({ ok: true });
    expect(await list()).toEqual({ allowed: undefined, allowedOn: undefined });
    expect(await next(once)).toBe("asked");
  });

  it("#2531: what was allowed on a computer leaves the list when that computer is removed, also of a bot that moved home before", async () => {
    const { me, next, moveTo, list, machineId } = await twoComputers();
    await next(always);
    await moveTo(machineId);
    await next(always);
    await moveTo(null);
    expect((await list()).allowedOn).toEqual([null, machineId]);
    expect(await ask(me, "call", "machine.remove", { machineId })).toEqual({ value: null });
    await settle(async () =>
      expect(await list()).toEqual({ allowed: [GIT_STATUS], allowedOn: undefined }),
    );
    expect(await next(once)).toBe("from the list");
  });
});

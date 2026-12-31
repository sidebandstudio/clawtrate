// A Member's words in a shared engine's turns (#3617), against a whole engine on the scripted agent:
// the turn asks before every change, waits for its own turn instead of joining someone else's, and
// what was allowed for good doesn't count in it. The people are stand-ins written into the record,
// each with a device paired as any is. A turn is held by what it asks, never by time.
import {
  AcpAdapter,
  CantAskEveryTimeError,
  ClaudeAdapter,
  CodexAdapter,
  COPILOT,
  KIRO,
  OPENCODE,
  ScriptedAgent,
  type AgentAdapter,
  type AgentCapabilities,
  type OpenSessionInput,
  type ScriptStep,
  type TurnInput,
} from "@clawtrate/agents";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { canAskEveryTime, canAskEveryTimeNow, canAskFirst } from "../src/agents/setup.ts";
import type * as Writes from "../src/devices/writes.ts";
import { ENGINE_PROTOCOL, startEngine } from "../src/index.ts";
import { RUNS_PAUSED_MS } from "../src/start.ts";
import { addPerson } from "./helpers.ts";
import { connect, manualClock, owner, SECRET, type Frame, type Peer } from "./socket.ts";

/** Whose each chat is now: a stand-in for the record, which an engine that runs keeps to itself. */
const chatsOf = vi.hoisted(() => new Map<string, string | null>());
vi.mock("../src/devices/writes.ts", async (original) => {
  const real = await original<typeof Writes>();
  const chatPerson: typeof Writes.chatPerson = (state, taskId) =>
    chatsOf.has(taskId) ? chatsOf.get(taskId)! : real.chatPerson(state, taskId);
  const writesIn: typeof Writes.writesIn = (state, writer, taskId) =>
    !state.team() || real.isTheirs(writer, chatPerson(state, taskId));
  return { ...real, chatPerson, writesIn };
});

const CANT_ASK =
  "This bot can't ask before it makes changes, so only Managers and the owner can use it.";
const OWNERS_CHAT = "This is the owner's chat. Only the owner can write here.";
const WAITS = "The running turn can't take a message now. This one waits for it.";

let ids = 0;
async function until(peer: Peer, match: (frame: Frame) => boolean): Promise<Frame> {
  for (;;) {
    const frame = await peer.next();
    if (match(frame)) return frame;
  }
}
async function request(peer: Peer, t: "read" | "command" | "call", kind: string, payload: Frame) {
  const id = `ask-${++ids}`;
  peer.send({ t, id, kind, payload });
  return until(peer, (frame) => (frame.t === "result" || frame.t === "answer") && frame.id === id);
}
const command = (peer: Peer, kind: string, payload: Frame) =>
  request(peer, "command", kind, payload);
const made = (result: Frame) => (result.made as string[])[0]!;

const say = (words: string): ScriptStep => ({ type: "say", pieces: [words] });
const question = (id: string): ScriptStep => ({
  type: "ask",
  id,
  kind: "question",
  prompt: "Which day?",
});
/** An exact command, with a yes the agent's program goes on using for its session. */
const status = (id: string): ScriptStep => ({
  type: "ask",
  id,
  kind: "approval",
  prompt: "git status",
  options: [
    { id: "accept", label: "Allow" },
    { id: "acceptForSession", label: "Allow for this session" },
    { id: "decline", label: "Decline" },
  ],
  action: { kind: "command", command: "git status", exact: true },
});

/**
 * An agent whose sessions each play the next of `sessions`, what each was opened with, and what
 * their turns were `given`. `open`
 * is waited on before each opens.
 */
function playing(
  sessions: ScriptStep[][][],
  capabilities: Partial<AgentCapabilities> = {},
  open?: () => Promise<void>,
) {
  const opened: OpenSessionInput[] = [];
  const given: TurnInput[] = [];
  const agent: AgentAdapter = {
    kind: "scripted",
    capabilities: () => new ScriptedAgent({ turns: [], capabilities }).capabilities(),
    async openSession(input) {
      const turns = sessions[opened.length] ?? [];
      opened.push(input);
      await open?.();
      const session = await new ScriptedAgent({ turns, capabilities }).openSession(input);
      const start = session.startTurn.bind(session);
      session.startTurn = (turn) => {
        given.push(turn);
        return start(turn);
      };
      return session;
    },
    // Looked at, as a real program is.
    look: async () => ({ found: true, signedIn: true }) as const,
  };
  return { agent, opened, given };
}

/**
 * An engine with the bots Ada, on `claude`, and Bo, on `codex`, and a chat of Ada's: the owner's
 * app, and a device each of Sam, a Member, and Kit, a Manager. With `team` off they are devices of
 * the owner's engine as any other.
 */
async function shared(
  { claude, codex = playing([]) }: Record<string, Pick<ReturnType<typeof playing>, "agent">>,
  {
    permissions = "full",
    team = true,
    accounts = false,
    clock,
  }: {
    permissions?: "ask" | "full";
    team?: boolean;
    /** The owner connected an account Ada may read the Calendar of. */
    accounts?: boolean;
    clock?: ReturnType<typeof manualClock>;
  } = {},
) {
  const home = join(tempDir("members-turn-"), "home");
  const start = async () => {
    // A port of its own each time: another test may have taken the last one by now.
    const path = join(home, "record.sqlite");
    if (existsSync(path)) {
      const kept = new DatabaseSync(path);
      kept.exec("DELETE FROM meta WHERE key = 'port'");
      kept.close();
    }
    const agents = new Map([
      ["claude", claude!.agent],
      ["codex", codex.agent],
    ]);
    const engine = await startEngine({
      home,
      ownerSecret: SECRET,
      agents,
      env: {},
      ...(clock && { clock }),
    });
    onTestFinished(() => engine.close());
    return engine;
  };
  const first = await start();
  const early = await owner(first.port);
  const bot = async (name: string, agent: string) =>
    made(await command(early, "bot.create", { name, job: "Plans.", agent, permissions }));
  const botId = await bot("Ada", "claude");
  await bot("Bo", "codex");
  const taskId = made(await command(early, "task.create", { botId, title: "Plan" }));
  const pair = async (name: string) => {
    const { value } = await request(early, "call", "device.code.create", {});
    const peer = await connect(first.port);
    const { code } = value as { code: string };
    peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, pair: { code, name } });
    return (await until(peer, (frame) => frame.t === "welcome")).device as Record<
      "id" | "token",
      string
    >;
  };
  const devices = { sam: await pair("Sam's phone"), kit: await pair("Kit's phone") };
  await first.close();
  const db = new DatabaseSync(join(home, "record.sqlite"));
  if (team) {
    addPerson(db);
    addPerson(db, "kit", "manager");
    for (const [person, { id }] of Object.entries(devices))
      db.prepare("UPDATE devices SET person_id = ? WHERE id = ?").run(person, id);
  }
  if (accounts) {
    // The owner's own reference, which the engine has made by now.
    db.exec(`INSERT INTO connections (id, provider, address, connected_by, state, scopes_json,
               connected_at, revision, reported)
             SELECT 'desk', 'google', 'desk@example.com', value, 'connected', '[]', 0, 1, 1
             FROM meta WHERE key = 'local_person'`);
    db.prepare(
      `INSERT INTO connection_grants (connection_id, bot_id, capability, mode, since)
       VALUES ('desk', ?, 'calendar-read', 'allow', 9999)`,
    ).run(botId);
  }
  db.close();

  const enterAll = () => entered({ start, devices, botId, taskId });
  return { ...(await enterAll()), enterAll };
}

/** The engine started again, and everyone's app back on it. */
async function entered({
  start,
  devices,
  botId,
  taskId,
}: {
  start: () => ReturnType<typeof startEngine>;
  devices: Record<"sam" | "kit", Record<"id" | "token", string>>;
  botId: string;
  taskId: string;
}) {
  const engine = await start();
  const me = await owner(engine.port);
  const enter = async (credential: string) => {
    const peer = await connect(engine.port);
    peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential });
    await until(peer, (frame) => frame.t === "welcome");
    return peer;
  };
  const sam = await enter(devices.sam.token);
  const kit = await enter(devices.kit.token);
  /** A chat as the engine holds it, once `done` holds of it. */
  const when = async (done: (shown: Shown) => boolean, of = taskId): Promise<Shown> => {
    for (;;) {
      me.send({ t: "follow", stream: "task", taskId: of });
      const shown = await until(me, (each) => each.t === "task.snapshot" && each.taskId === of);
      me.send({ t: "unfollow", stream: "task", taskId: of });
      if (done(shown as Shown)) return shown as Shown;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  };
  /**
   * Makes a chat the person's whose app `peer` is: with a team only they write in it, and one with
   * several people's words is from before that.
   */
  const theirs = (peer: Peer, of = taskId) =>
    chatsOf.set(of, peer === sam ? "sam" : peer === kit ? "kit" : null);
  /** A message in the chat, which is its sender's from then on. */
  const send = (peer: Peer, text: string) => {
    theirs(peer);
    return command(peer, "message.send", { taskId, text });
  };
  /** The request `id` once it is up. */
  const asked = async (id: string, of = taskId) =>
    (await when((shown) => openIn(shown, id) !== undefined, of)).requests.find(
      (each) => each.id === id,
    )!;
  const answer = (peer: Peer, asks: Frame, given: Frame) =>
    command(peer, "request.answer", { turnId: asks.turnId, requestId: asks.id, answer: given });
  /** The task a bot was started in by another, once the owner's list of chats has it. */
  const startedTask = async (): Promise<string> => {
    for (;;) {
      me.send({ t: "follow", stream: "shell" });
      const { tasks } = await until(me, (frame) => frame.t === "shell");
      me.send({ t: "unfollow", stream: "shell" });
      const found = (tasks as Frame[]).find(
        (task) => (task.startedBy as Frame | null)?.botId === botId,
      );
      if (found !== undefined) return String(found.id);
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  };
  return { engine, me, sam, kit, botId, taskId, when, theirs, send, asked, answer, startedTask };
}

type Shown = Frame & Record<"turns" | "requests" | "messages", Frame[]>;
const openIn = (shown: Shown, id: string) =>
  shown.requests.find((each) => each.id === id && each.status === "open");
const ended = (count: number) => (shown: Shown) =>
  shown.turns.filter((turn) => turn.status === "finished").length === count;
const modes = (opened: OpenSessionInput[]) => opened.map((each) => each.permissionMode);
/** Whether each session was opened to ask before every change. */
const everyTime = (opened: OpenSessionInput[]) => opened.map((each) => each.asksEveryTime === true);

/** Whether the engine's tools still take a session's token. */
async function takesCalls({ toolServer }: OpenSessionInput): Promise<boolean> {
  const { url, bearerToken } = toolServer!;
  const headers = { Authorization: `Bearer ${bearerToken}` };
  const answered = await fetch(url, { method: "GET", headers });
  await answered.arrayBuffer();
  return answered.status !== 401;
}

/** What the engine's tool `name` answers a session that calls it. */
async function calls({ toolServer }: OpenSessionInput, name: string, input: Frame) {
  const { url, bearerToken } = toolServer!;
  const mcp = new Client({ name: "test", version: "1" });
  const headers = { Authorization: `Bearer ${bearerToken}` };
  await mcp.connect(
    new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers } }) as never,
  );
  const answered = await mcp.callTool({ name, arguments: input });
  await mcp.close();
  return {
    refused: answered.isError === true,
    text: (answered.content as { text: string }[])[0]!.text,
  };
}

const reads = (session: OpenSessionInput, taskId: string) =>
  calls(session, "read_task", { task_id: taskId });

describe("#3617: a Member's turn asks before every change", () => {
  it("#3617: a run reads a chat with a Member's words only if its session was opened to ask and its bot still is to", async () => {
    const claude = playing([[[say("One")]], [[question("q1")]], [[question("q2")]]]);
    const e = await shared({ claude });
    await e.send(e.sam, "Plan the week");
    await e.when(ended(1));
    const set = (permissions: string) =>
      command(e.me, "bot.update", { botId: e.botId, permissions });
    const chat = made(await command(e.me, "task.create", { botId: e.botId, title: "Mine" }));
    const run = async (id: string) => {
      await command(e.me, "message.send", { taskId: chat, text: "Read it" });
      return e.asked(id, chat);
    };
    const first = await run("q1");
    const unasked = "This run changes things without asking, so it can't read a chat sam wrote in.";
    expect(await reads(claude.opened[1]!, e.taskId)).toEqual({
      refused: true,
      text: `${unasked} The person can ask you in that chat or turn on Ask before changes.`,
    });
    expect(await set("ask")).toMatchObject({ ok: true });
    expect(await reads(claude.opened[1]!, e.taskId)).toEqual({
      refused: true,
      text: `${unasked} The next message can.`,
    });
    await e.answer(e.me, first, { text: "Friday" });
    await e.when(ended(1), chat);
    await run("q2");
    expect(modes(claude.opened)).toEqual(["ask", "full-access", "ask"]);
    expect(await reads(claude.opened[2]!, e.taskId)).toMatchObject({ refused: false });
    expect(await set("full")).toMatchObject({ ok: true });
    expect(await reads(claude.opened[2]!, e.taskId)).toMatchObject({ refused: true });
  });

  it("#3617: a reply given to the owner's call that waited, with words someone else typed, ends the chat's use of the owner's accounts", async () => {
    const claude = playing([[[question("q1")]]]);
    const codex = playing([[[question("b1"), say("Friday it is.")]]]);
    const e = await shared({ claude, codex }, { accounts: true });
    await e.send(e.me, "Ask Bo");
    await e.asked("q1");
    const reply = calls(claude.opened[0]!, "message_bot", {
      bot: "Bo",
      message: "When?",
      wait: true,
    });
    const boTask = await e.startedTask();
    const asks = await e.asked("b1", boTask);
    const lines = async () =>
      (await e.when(() => true)).messages.flatMap(({ line }) => (line === null ? [] : [line]));
    expect(await lines()).toEqual([]);
    e.theirs(e.kit, boTask);
    expect(await e.answer(e.kit, asks, { text: "Friday" })).toMatchObject({ ok: true });
    expect(await reply).toMatchObject({ refused: false });
    expect(await lines()).toEqual([{ kind: "accounts-ended" }]);
  });

  it("#3617: a run of a bot that can't ask first reads no chat with a Member's words, and isn't told to turn asking on", async () => {
    const program: Partial<AgentCapabilities> = {};
    const claude = playing([[[say("One")]], [[question("q1")]]], program);
    const e = await shared({ claude }, { permissions: "ask" });
    await e.send(e.sam, "Plan the week");
    await e.when(ended(1));
    // Its program asks as its own settings say from now on. The bot's setting is as it was.
    Object.assign(program, { ownPermissions: true });
    const chat = made(await command(e.me, "task.create", { botId: e.botId, title: "Mine" }));
    await command(e.me, "message.send", { taskId: chat, text: "Read it" });
    await e.asked("q1", chat);
    expect(await reads(claude.opened[1]!, e.taskId)).toEqual({
      refused: true,
      text: "This bot can't ask before it makes changes, so it can't read a chat sam wrote in. Tell the person they can ask you in that chat itself.",
    });
  });

  it.each([
    { permissions: "ask", set: "to ask", does: "is given", gives: true },
    { permissions: "full", set: "not to ask", does: "isn't given", gives: false },
    {
      permissions: "ask",
      since: "full",
      set: "not to ask as it opens",
      does: "isn't given",
      gives: false,
    },
  ] as const)(
    "#3617: a brief routine's run on a bot set $set $does the chats with a Member's words",
    async ({ permissions, gives, ...more }) => {
      // Told of each session as it opens, which waits for `go`.
      const opening = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
      const go = Promise.withResolvers<void>();
      const claude = playing([[[say("One")]], [[say("Two")]]], {}, async () => {
        opening.shift()!.resolve();
        if (opening.length === 0) await go.promise;
      });
      const brief = opening[1]!.promise;
      const e = await shared({ claude }, { permissions });
      await e.send(e.sam, "Plan the week");
      await e.when(ended(1));
      const routine = {
        botId: e.botId,
        name: "Brief",
        text: "Write it.",
        purpose: "brief",
        target: "new-task",
        reads: [{ kind: "overnight" }],
        deliver: { chat: true, phone: false },
        schedule: { kind: "cron", expression: "30 7 * * *", timeZone: "UTC" },
      };
      const checkInId = made(await command(e.me, "checkin.create", routine));
      expect(await command(e.me, "checkin.run", { checkInId })).toMatchObject({ ok: true });
      await brief;
      if ("since" in more) {
        const set = { botId: e.botId, permissions: more.since };
        expect(await command(e.me, "bot.update", set)).toMatchObject({ ok: true });
      }
      go.resolve();
      await vi.waitFor(() => expect(claude.given).toHaveLength(2));
      // What its agent is handed, as the run hands it.
      const handed = JSON.stringify(claude.given[1]);
      expect(handed).toContain("<brief-material>");
      expect(handed.includes(e.taskId)).toBe(gives);
    },
  );

  it("#3617: a bot with full access asks first in a Member's turn, in a session of its own, and not in the owner's next one", async () => {
    const claude = playing([[[say("One")]], [[say("Two")]], [[say("Three")], [say("Four")]]]);
    const e = await shared({ claude });
    for (const [n, peer] of [e.me, e.sam, e.me, e.kit].entries()) {
      expect(await e.send(peer, "Plan the week")).toMatchObject({ ok: true });
      await e.when(ended(n + 1));
    }
    expect(modes(claude.opened)).toEqual(["full-access", "ask", "full-access"]);
    expect(everyTime(claude.opened)).toEqual([false, true, false]);
    // What a Member's session left running can't call the engine's tools in a later turn.
    expect(await Promise.all(claude.opened.map(takesCalls))).toEqual([false, false, true]);
  });

  it("#3617: with no team, every device's messages go on in the bot's one session, as it is set", async () => {
    const claude = playing([[[say("One")], [say("Two")]]]);
    const e = await shared({ claude }, { team: false });
    await e.send(e.me, "Plan the week");
    await e.when(ended(1));
    await e.send(e.sam, "And the weekend");
    await e.when(ended(2));
    expect(modes(claude.opened)).toEqual(["full-access"]);
  });

  it("#3617: a bot that can't ask first takes no message from a Member, and one from a Manager", async () => {
    const claude = playing([[[say("One")]]], { ownPermissions: true });
    const e = await shared({ claude });
    const refused = { ok: false, reason: CANT_ASK };
    expect(await e.send(e.sam, "Plan the week")).toMatchObject(refused);
    const chat = { botId: e.botId, text: "Plan the week" };
    expect(await command(e.sam, "task.create", chat)).toMatchObject(refused);
    expect((await e.when(() => true)).messages).toEqual([]);
    expect(await e.send(e.kit, "Plan the week")).toMatchObject({ ok: true });
    await e.when(ended(1));
  });

  it("#3617: a Member can use a bot only on a program that can be held to ask before every change", async () => {
    const env = { version: "0.0.0-test" };
    // A stand-in's file and version: nothing of it is started.
    const claudePath = join(tempDir("members-turn-"), "claude");
    writeFileSync(claudePath, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    const version = { code: 0, stdout: "2.1.337 (Claude Code)\n" };
    const startProgram = () => ({ ended: Promise.resolve(version), stop() {} });
    const agents = new Map<string, AgentAdapter>([
      ["claude", new ClaudeAdapter({ claudePath, startProgram })],
      ["codex", new CodexAdapter(env)],
      ["opencode", new AcpAdapter({ ...env, agent: OPENCODE })],
      ["kiro", new AcpAdapter({ ...env, agent: KIRO })],
      ["copilot", new AcpAdapter({ ...env, agent: COPILOT })],
    ]);
    const kinds = [...agents.keys()];
    // None until its version is known.
    expect(kinds.filter((kind) => canAskEveryTime(agents, kind))).toEqual([]);
    const now = kinds.map((kind) => canAskEveryTimeNow(agents, kind, { env: {}, cwd: "/tmp" }));
    expect(await Promise.all(now)).toEqual([true, false, false, false, false]);
    expect(kinds.filter((kind) => canAskEveryTime(agents, kind))).toEqual(["claude"]);
    // What a bot may be set to for everyone else stays.
    expect(kinds.filter((kind) => canAskFirst(agents, kind))).toEqual([
      "claude",
      "codex",
      "opencode",
    ]);

    const claude = playing([[[say("One")]]], { asksEveryTime: false });
    const e = await shared({ claude }, { permissions: "ask" });
    expect(await e.send(e.sam, "Plan the week")).toMatchObject({ ok: false, reason: CANT_ASK });
    await e.send(e.me, "Plan the week");
    await e.when(ended(1));
    expect(modes(claude.opened)).toEqual(["ask"]);
  });

  /** `playing`, on a program whose version decides it, and which is asked it only by `ask`. */
  function versioned(sessions: ScriptStep[][][], opens?: () => void | Promise<void>) {
    const { agent, opened } = playing(sessions);
    const program: { can: boolean; known?: boolean; asked: number; folder?: string } = {
      can: false,
      asked: 0,
    };
    const versions: AgentAdapter = {
      ...agent,
      capabilities: () => ({ ...agent.capabilities(), asksEveryTime: program.known ?? "unknown" }),
      asksEveryTimeNow: async ({ cwd }) => {
        program.asked += 1;
        program.folder = cwd;
        return (program.known = program.can);
      },
      async openSession(input) {
        await opens?.();
        if (input.asksEveryTime && !program.can) throw new CantAskEveryTimeError();
        return agent.openSession(input);
      },
    };
    return { agent: versions, opened, program };
  }

  it("#3617: a bot on an older version of its program takes no message from a Member, and one once it is updated, with nobody looking at it again", async () => {
    const claude = versioned([[[say("One")]], [[say("Two")]]]);
    const e = await shared({ claude });
    const refused = { ok: false, reason: CANT_ASK };
    expect(await e.send(e.sam, "Plan the week")).toMatchObject(refused);
    const chat = { botId: e.botId, text: "Plan the week" };
    expect(await command(e.sam, "task.create", chat)).toMatchObject(refused);
    // It is asked where the bot runs.
    expect(basename(claude.program.folder!)).toBe(e.botId);
    // Nothing is asked for a new chat with no words, or for anyone else's.
    const { asked } = claude.program;
    const empty = { botId: e.botId, title: "Later" };
    expect(await command(e.sam, "task.create", empty)).toMatchObject({ ok: true });
    await e.send(e.me, "Plan the week");
    await e.when(ended(1));
    expect(claude.program.asked).toBe(asked);

    claude.program.can = true;
    expect(await e.send(e.sam, "Plan the week")).toMatchObject({ ok: true });
    await e.when(ended(2));
    expect(everyTime(claude.opened)).toEqual([false, true]);
  });

  it("#3617: Claude Code updates itself, and a Member can still write to the bot", async () => {
    const claude = versioned([[[say("One")]]]);
    const { agent, program } = claude;
    agent.look = async () => {
      program.known = program.can;
      return { found: true, signedIn: true };
    };
    program.can = true;
    const e = await shared({ claude, codex: playing([], { ownPermissions: true }) });
    /** Whether Ada is marked in Sam's list, and what the owner is told of a Member's use of any bot. */
    const shown = async () => {
      const [sams, mine] = await Promise.all(
        [e.sam, e.me].map(async (peer) => {
          peer.send({ t: "follow", stream: "shell" });
          const shell = await until(peer, (frame) => frame.t === "shell");
          peer.send({ t: "unfollow", stream: "shell" });
          return shell;
        }),
      );
      const ada = (sams!.bots as Frame[]).find((bot) => bot.id === e.botId)!;
      return { cantChat: ada.cantChat === true, membersCanChat: mine!.membersCanChat };
    };
    const open = { cantChat: false, membersCanChat: true };
    // Nobody has looked yet.
    expect(program.known).toBeUndefined();
    expect(await shown()).toEqual(open);
    await vi.waitFor(() => expect(program.known).toBe(true));
    expect(await shown()).toEqual(open);
    // What was looked at is no longer the program there.
    delete program.known;
    expect(await shown()).toEqual(open);
    expect(await e.send(e.sam, "Plan the week")).toMatchObject({ ok: true });
    await e.when(ended(1));

    // Known to be too old, it is marked, until a look finds another.
    program.can = false;
    delete program.known;
    e.sam.send({ t: "follow", stream: "shell" });
    const marked = async (is: boolean) =>
      until(
        e.sam,
        ({ t, bots }) =>
          t === "shell" &&
          (bots as Frame[]).some((bot) => bot.id === e.botId && (bot.cantChat === true) === is),
      );
    await marked(false);
    expect(await e.send(e.sam, "And the weekend")).toMatchObject({ ok: false, reason: CANT_ASK });
    e.sam.send({ t: "unfollow", stream: "shell" });
    expect(await shown()).toEqual({ cantChat: true, membersCanChat: false });
    e.sam.send({ t: "follow", stream: "shell" });
    await marked(true);
    program.can = true;
    await request(e.me, "call", "agents.look", { fresh: true });
    await marked(false);
  });

  it("#3617: a bot a Member couldn't write to opens to them once its program is updated in place, asked at most once a minute", async () => {
    const claude = versioned([]);
    const { program } = claude;
    program.known = false;
    const clock = manualClock();
    const e = await shared({ claude }, { clock });
    /** Whether the bot is marked in the list Sam is sent next. */
    const next = async () => {
      const shell = await until(e.sam, (frame) => frame.t === "shell");
      return (shell.bots as Frame[]).find((bot) => bot.id === e.botId)!.cantChat === true;
    };
    const opened = async () => {
      e.sam.send({ t: "unfollow", stream: "shell" });
      e.sam.send({ t: "follow", stream: "shell" });
      return next();
    };
    expect(await opened()).toBe(true);
    await vi.waitFor(() => expect(program.asked).toBe(1));
    program.can = true;
    clock.advance(59_000);
    expect(await opened()).toBe(true);
    expect(await opened()).toBe(true);
    expect(program.asked).toBe(1);
    clock.advance(1_000);
    expect(await opened()).toBe(true);
    // The new answer sends the list again.
    while (await next());
    expect(program.asked).toBe(2);
  });

  it("#3617: a Member's turn isn't run on a program that is an older version once it starts, and says why", async () => {
    // It changes after it was asked, as the session opens.
    const claude = versioned([], () => {
      claude.program.can = false;
    });
    claude.program.can = true;
    const e = await shared({ claude });
    expect(await e.send(e.sam, "Plan the week")).toMatchObject({ ok: true });
    const { turns } = await e.when((shown) => shown.turns.some((turn) => turn.status === "failed"));
    expect(JSON.stringify(turns)).toContain(CANT_ASK);
    expect(claude.opened).toEqual([]);
  });

  it("#3617: a Member's turn a restart puts back asks before every change", async () => {
    let release = () => {};
    let opening = () => {};
    const opens = new Promise<void>((resolve) => (opening = resolve));
    const held = new Promise<void>((resolve) => (release = resolve));
    const claude = versioned([[], [[say("One")]]], () => {
      opening();
      return held;
    });
    claude.program.can = true;
    const e = await shared({ claude });
    await e.send(e.sam, "Plan the week");
    await opens;
    const closed = e.engine.close();
    release();
    await closed;
    // An engine that has just started has looked at no program yet.
    delete claude.program.known;
    const { turns } = await (await e.enterAll()).when(ended(1));
    expect(turns).toHaveLength(1);
    expect(modes(claude.opened)).toEqual(["ask", "ask"]);
    expect(everyTime(claude.opened)).toEqual([true, true]);
  });

  it("#3617: in a Member's turn the engine's own tools ask, and a bot they reach that can't ask first isn't run", async () => {
    const input = { bot: "Bo", message: "Help Sam plan." };
    const claude = playing([
      [[{ type: "tool", id: "t1", tool: "message_bot", input }, say("Asked Bo.")]],
    ]);
    const codex = playing([[[say("Never said")]]], { ownPermissions: true });
    const e = await shared({ claude, codex });
    await e.send(e.sam, "Ask Bo");
    const open = (shown: Shown) => shown.requests.find((each) => each.status === "open");
    const card = open(await e.when((shown) => open(shown) !== undefined))!;
    expect(await e.answer(e.kit, card, { optionId: "allow_once" })).toMatchObject({ ok: true });
    await e.when(ended(1));
    const last = await e.when(
      (shown) => shown.turns.some((turn) => turn.status === "failed"),
      await e.startedTask(),
    );
    expect(JSON.stringify(last.turns.at(-1))).toContain(CANT_ASK);
    expect(codex.opened).toEqual([]);
  });

  it("#3617: what a bot may always do still asks in a Member's turn, with no yes that lasts, and not in the owner's next one", async () => {
    const claude = playing([[[status("first")]], [[status("theirs")]], [[status("mine")]]]);
    const e = await shared({ claude }, { permissions: "ask" });
    await e.send(e.me, "Check the repo");
    const always = { optionId: "accept", always: true };
    expect(await e.answer(e.me, await e.asked("first"), always)).toMatchObject({ ok: true });
    await e.when(ended(1));

    await e.send(e.sam, "Check it again");
    const theirs = await e.asked("theirs");
    expect((theirs.options as Frame[]).map((each) => each.id)).toEqual(["accept", "decline"]);
    // Nor from an app that still offers it.
    expect(await e.answer(e.kit, theirs, { optionId: "acceptForSession" })).toMatchObject({
      ok: false,
    });
    expect(await e.answer(e.kit, theirs, { optionId: "accept" })).toMatchObject({ ok: true });
    await e.when(ended(2));

    await e.send(e.me, "And once more");
    const { requests } = await e.when(ended(3));
    expect(requests.find((each) => each.id === "mine")).toMatchObject({
      status: "answered",
      answer: { optionId: "accept" },
    });
  });
});

describe("#7965: Restart to Update while a claimed run checks its program", () => {
  async function pausedAtCheck(startsOnly: boolean) {
    const clock = manualClock();
    const claude = playing([[[say("Done")]]], { asksEveryTime: true });
    const checking = Promise.withResolvers<void>();
    const checked = Promise.withResolvers<boolean>();
    // The send already knows the program can ask. The run checks it again before it begins.
    claude.agent.asksEveryTimeNow = () => {
      checking.resolve();
      return checked.promise;
    };
    const e = await shared({ claude }, { clock });
    const messageId = made(await e.send(e.sam, "Plan the week"));
    await checking.promise;
    e.engine.pauseRuns!(true, startsOnly);
    try {
      // The app can catch up without waiting for the program.
      expect(await request(e.me, "read", "devices.list", {})).toMatchObject({ ok: true });
    } finally {
      checked.resolve(true);
    }
    const { turns } = await e.when(() => true);
    expect(turns).toMatchObject([{ messageId, status: "queued" }]);
    expect(claude.opened).toEqual([]);
    return { e, clock, claude, messageId, turnId: turns[0]!.id };
  }

  it.each(["cancel", "expiry", "restart"])(
    "#7965: a run checked during the pause stays queued and starts once after %s",
    async (end) => {
      const { e, clock, claude, messageId, turnId } = await pausedAtCheck(end !== "restart");
      let when = e.when;
      if (end === "restart") {
        await e.engine.close();
        expect(claude.given).toEqual([]);
        when = (await e.enterAll()).when;
      } else if (end === "expiry") clock.advance(RUNS_PAUSED_MS);
      else e.engine.pauseRuns!(false);
      const { turns } = await when(ended(1));
      expect(turns).toMatchObject([{ id: turnId, messageId, status: "finished" }]);
      expect(claude.given).toHaveLength(1);
      expect(everyTime(claude.opened)).toEqual([true]);
    },
  );

  it.each(["turn.stop", "task.delete"])(
    "#7965: %s during the pause keeps a claimed message from reaching the bot",
    async (kind) => {
      const { e, claude, turnId } = await pausedAtCheck(true);
      const result =
        kind === "turn.stop"
          ? await command(e.sam, kind, { turnId })
          : await command(e.me, kind, { taskId: e.taskId });
      expect(result).toMatchObject({ ok: true });
      e.engine.pauseRuns!(false);
      const taskId = made(await command(e.me, "task.create", { botId: e.botId, title: "Next" }));
      await command(e.me, "message.send", { taskId, text: "Plan the weekend" });
      await e.when(ended(1), taskId);
      expect(claude.given).toHaveLength(1);
      expect(claude.given[0]!.text).toContain("Plan the weekend");
    },
  );
});

describe("#3617: a message waits behind someone else's turn", () => {
  it("#3617: with a team, only the same person's message joins the running turn; anyone else's gets its own reply after it", async () => {
    const claude = playing([[[question("q"), say("One")]], [[say("Two")]], [[say("Three")]]], {
      canSteer: true,
    });
    const e = await shared({ claude });
    const mine = made(await e.send(e.me, "Plan the week"));
    const asks = await e.asked("q");
    const sams = made(await e.send(e.sam, "And mine"));
    const kits = made(await e.send(e.kit, "And mine too"));
    const more = made(await e.send(e.me, "With the weekend"));
    const shown = await e.when((each) =>
      each.messages.some((message) => message.id === more && message.status === "steered"),
    );
    expect(shown.turns.map((turn) => [turn.messageId, turn.status])).toEqual([
      [mine, "running"],
      [sams, "queued"],
      [kits, "queued"],
    ]);
    // Not by Send now either, whoever presses it.
    for (const peer of [e.sam, e.me]) {
      e.theirs(peer);
      expect(await command(peer, "queued.send-now", { messageId: sams })).toMatchObject({
        ok: false,
        reason: WAITS,
      });
    }
    expect(await e.answer(e.me, asks, { text: "Friday" })).toMatchObject({ ok: true });
    const { turns, messages } = await e.when(ended(3));
    expect(turns.map((turn) => turn.messageId)).toEqual([mine, sams, kits]);
    expect(messages.filter((each) => each.role === "bot").map((each) => each.text)).toEqual([
      "One",
      "Two",
      "Three",
    ]);
  });

  it("#3617: with no team, another device's message joins the running turn", async () => {
    const claude = playing([[[question("q"), say("One")]]], { canSteer: true });
    const e = await shared({ claude }, { team: false });
    await e.send(e.me, "Plan the week");
    const asks = await e.asked("q");
    const joined = made(await e.send(e.sam, "And the weekend"));
    await e.when(({ messages }) =>
      messages.some((each) => each.id === joined && each.status === "steered"),
    );
    await e.answer(e.sam, asks, { text: "Friday" });
    expect((await e.when(ended(1))).turns).toHaveLength(1);
  });
});

describe("#3617: a Member's answer to a bot's question", () => {
  const refused = { ok: false, reason: OWNERS_CHAT };

  it.each(["full", "ask"] as const)(
    "#3617: it is refused in the owner's chat, as a Manager's is, with the bot set to %s",
    async (permissions) => {
      const e = await shared({ claude: playing([[[question("q"), say("One")]]]) }, { permissions });
      await e.send(e.me, "Plan the week");
      const asks = await e.asked("q");
      expect(await e.answer(e.sam, asks, { text: "Friday" })).toMatchObject(refused);
      expect(openIn(await e.when(() => true), "q")).toBeDefined();
      expect(await e.answer(e.kit, asks, { text: "Friday" })).toMatchObject(refused);
      expect(await e.answer(e.me, asks, { text: "Friday" })).toMatchObject({ ok: true });
      await e.when(ended(1));
    },
  );

  it("#3617: it is taken in a turn their own message started, also once that turn has ended, when it starts one that asks before every change", async () => {
    const claude = playing([[[question("q"), question("last")]], [[say("Two")]]]);
    const e = await shared({ claude });
    await e.send(e.sam, "Plan the week");
    const friday = { text: "Friday" };
    expect(await e.answer(e.sam, await e.asked("q"), friday)).toMatchObject({ ok: true });
    const last = await e.asked("last");
    await e.engine.close();
    const again = await e.enterAll();
    await again.when((shown) => shown.turns[0]?.status === "stopped");
    expect(await again.answer(again.sam, last, friday)).toMatchObject({ ok: true });
    await again.when(ended(1));
    expect(modes(claude.opened)).toEqual(["ask", "ask"]);
    expect(everyTime(claude.opened)).toEqual([true, true]);
  });

  it("#3617: it is refused once the owner's turn has ended too", async () => {
    const claude = playing([[[question("q")]], [[say("Two")]]]);
    const e = await shared({ claude });
    await e.send(e.me, "Plan the week");
    const asks = await e.asked("q");
    await e.engine.close();
    const again = await e.enterAll();
    await again.when((shown) => shown.turns[0]?.status === "stopped");
    expect(await again.answer(again.sam, asks, { text: "Friday" })).toMatchObject(refused);
    expect(await again.answer(again.me, asks, { text: "Friday" })).toMatchObject({ ok: true });
    await again.when(ended(1));
  });
});

describe("#3617: who changed a bot, from whole turns", () => {
  const changes = async (peer: Peer, botId: string) =>
    (await request(peer, "read", "bot.changes", { botId })).value as Frame[];
  const tool = (id: string, name: string, input: Frame): ScriptStep => ({
    type: "tool",
    id,
    tool: name,
    input,
  });

  it("#3617: what a Manager's turn changes with the bot's tools, and what its agent writes itself, is theirs, and Undo is whose it is", async () => {
    const claude = playing([
      [
        [
          tool("t1", "remember", { scope: "bot", text: "Copy Kit." }),
          tool("t2", "set_instructions", { text: "Be kind." }),
          question("q1"),
        ],
      ],
    ]);
    const e = await shared({ claude }, { accounts: true });
    await e.send(e.kit, "Be kind from now on");
    const asks = await e.asked("q1");
    // A tool's change is kept at once.
    expect(await changes(e.me, e.botId)).toMatchObject([
      { what: "instructions", by: { name: "kit" } },
      { what: "memory", by: { name: "kit" } },
    ]);
    writeFileSync(join(claude.opened[0]!.cwd, ".mcp.json"), "{}\n");
    await e.answer(e.kit, asks, { text: "Friday" });
    const { messages } = await e.when(ended(1));
    expect((await changes(e.me, e.botId))[0]).toMatchObject({
      what: "allowed",
      run: { by: { name: "kit" } },
    });
    const { changeId } = messages
      .map(({ line }) => line as Frame | null)
      .find((line) => line?.kind === "bot-setting-changed")!;
    const undone = await request(e.me, "call", "bot.setting.undo", { botId: e.botId, changeId });
    expect(undone).toMatchObject({ ok: true });
    expect((await changes(e.me, e.botId))[0]).toMatchObject({
      what: "instructions",
      by: { owner: true, you: true },
    });
  });

  it.each(["", ", after a restart"])(
    "#8819: what a run wrote is shown after the owner's save also when a run whose message was sent before began later%s",
    async (how) => {
      const restarts = how !== "";
      const gate = () => {
        let open = () => {};
        const opened = new Promise<void>((resolve) => (open = resolve));
        return { open, opened };
      };
      const [opening, closed, looks, looked] = [gate(), gate(), gate(), gate()];
      const runs = [[[question("writes")]], [[question("waited")]]];
      const { agent, opened } = playing(restarts ? [[], [], ...runs] : runs, {}, async () => {
        if (!restarts || opened.length > 2) return;
        if (opened.length === 2) opening.open();
        await closed.opened;
      });
      // A Member's run begins only once its program was asked whether it can be held to ask.
      let answers = restarts;
      agent.asksEveryTimeNow = async () => {
        if (!answers) {
          looks.open();
          await looked.opened;
        }
        return true;
      };
      let e = await shared({ claude: { agent } });
      const says = async (peer: Peer) => {
        const taskId = made(await command(e.me, "task.create", { botId: e.botId }));
        e.theirs(peer, taskId);
        const sent = await command(peer, "message.send", { taskId, text: "Hello" });
        expect(sent).toMatchObject({ ok: true });
        return taskId;
      };
      const sams = await says(e.sam);
      if (!restarts) await looks.opened;
      const kits = await says(e.kit);
      if (restarts) {
        await opening.opened;
        const ends = e.engine.close();
        closed.open();
        await ends;
        answers = false;
        e = { ...e, ...(await e.enterAll()) };
        await looks.opened;
      }
      const writes = await e.asked("writes", kits);
      const file = (name: string) => join(opened[0]!.cwd, name);
      writeFileSync(file("CLAUDE.md"), "By the run.\n");
      looked.open();
      await e.asked("waited", sams);
      const hash = createHash("sha256")
        .update(readFileSync(file("AGENTS.md")))
        .digest("hex");
      const given = { botId: e.botId, name: "AGENTS.md", text: "By the owner.\n", hash };
      expect(await request(e.me, "call", "bot.file.write", given)).toMatchObject({ ok: true });
      await e.answer(e.kit, writes, { text: "Friday" });
      await e.when(ended(1), kits);
      // The last change of its instructions, and either run may have made it.
      expect(await changes(e.me, e.botId)).toEqual([
        { what: "instructions", at: expect.any(Number), run: {} },
      ]);
    },
  );

  it("#3617: a shared skill's new version, put in the bot's folder as the owner's turn starts, stays the change of the Manager who made it", async () => {
    const claude = playing([[[say("Done.")]]]);
    const e = await shared({ claude });
    const asked = async (peer: Peer, kind: string, payload: Frame) => {
      const answer = await request(peer, "call", kind, payload);
      expect(answer, kind).toMatchObject({ ok: true });
      return answer.value as Frame;
    };
    const given = { name: "invoices", description: "How to.", text: "Do it.", botIds: [e.botId] };
    const { skillId, versionId } = await asked(e.me, "library.share", given);
    const text = "---\nname: invoices\ndescription: How to.\n---\n\nDo more.\n";
    await asked(e.kit, "library.edit", { skillId, versionId, text });
    await e.send(e.me, "Hello");
    await e.when(ended(1));
    const copy = join(claude.opened[0]!.cwd, "skills/invoices/SKILL.md");
    expect(readFileSync(copy, "utf8")).toBe(text);
    expect(await changes(e.me, e.botId)).toMatchObject([
      { what: "skill", name: "invoices", by: { name: "kit" } },
    ]);
  });

  it("#3617: a Manager's Always allow is their change of what the bot may do without asking", async () => {
    const e = await shared({ claude: playing([[[status("s1")]]]) }, { permissions: "ask" });
    await e.send(e.kit, "Look at the folder");
    const asks = await e.asked("s1");
    const answered = await e.answer(e.kit, asks, { optionId: "accept", always: true });
    expect(answered).toMatchObject({ ok: true });
    expect(await changes(e.me, e.botId)).toMatchObject([{ what: "allowed", by: { name: "kit" } }]);
  });
});

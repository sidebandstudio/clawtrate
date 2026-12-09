import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  ScriptedAgent,
  type AgentAdapter,
  type AgentCommand,
  type ScriptStep,
  type TurnInput,
} from "@clawtrate/agents";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { ENGINE_PROTOCOL, startEngine } from "../src/index.ts";
import type * as Scopes from "../src/wire/scopes.ts";
import { BEFORE_AGENT_COMMANDS, testRecord } from "./helpers.ts";
import { connect, manualClock, owner, SECRET, type Frame, type Peer } from "./socket.ts";

// A caller given only some scopes, for the test that needs one.
const scopes = vi.hoisted(() => ({ only: null as string[] | null }));
vi.mock("../src/wire/scopes.ts", async (importOriginal) => {
  const original = await importOriginal<typeof Scopes>();
  return {
    ...original,
    credentialScopes(credential: string, ownerSecret: string) {
      const given = original.credentialScopes(credential, ownerSecret);
      const { only } = scopes;
      return only === null ? given : given?.filter((scope) => only.includes(scope));
    },
  };
});

const SAY: ScriptStep = { type: "say", pieces: ["Done"] };
const offers = (commands: readonly AgentCommand[]): ScriptStep => ({ type: "commands", commands });
const REVIEW: AgentCommand = {
  name: "review",
  kind: "command",
  description: "Review the changes",
  hint: "<branch>",
};
const PDF: AgentCommand = { name: "pdf", kind: "skill", description: "Fill in a PDF form" };

/**
 * An engine in `home` whose agent plays the next of `scripts` in each session it opens, keeping
 * each turn it was given; and the owner connected to it.
 */
async function engine(home = join(tempDir("engine-agent-commands-"), "home")) {
  const scripts: ScriptStep[][][] = [];
  const agents: ScriptedAgent[] = [];
  const adapter: AgentAdapter = {
    kind: "scripted",
    capabilities: () => new ScriptedAgent({ turns: [] }).capabilities(),
    openSession: (input) => {
      const agent = new ScriptedAgent({ turns: scripts.shift() ?? [[SAY]] });
      agents.push(agent);
      return agent.openSession(input);
    },
  };
  const started = (): TurnInput[] => agents.flatMap((agent) => agent.started);
  const clock = manualClock();
  const running = await startEngine({
    home,
    ownerSecret: SECRET,
    agents: new Map([["codex", adapter]]),
    env: {},
    clock,
  });
  onTestFinished(() => running.close());
  const peer = await owner(running.port);
  return { home, running, peer, scripts, started, clock };
}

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
  return until(peer, (frame) => frame.t === "result" && frame.id === id);
}

async function read(peer: Peer, kind: string, payload: Frame): Promise<Frame> {
  const id = `r-${++ids}`;
  peer.send({ t: "read", id, kind, payload });
  const answer = await until(peer, (frame) => frame.t === "answer" && frame.id === id);
  return answer.ok === true ? (answer.value as Frame) : { refused: answer.reason };
}

/** The bots of the first shell frame that passes `match`. */
async function bots(peer: Peer, match: (bots: Frame[]) => boolean = () => true): Promise<Frame[]> {
  peer.send({ t: "follow", stream: "shell" });
  const frame = await until(peer, (each) => each.t === "shell" && match(each.bots as Frame[]));
  peer.send({ t: "unfollow", stream: "shell" });
  return frame.bots as Frame[];
}

const revOf = async (peer: Peer, botId: string) =>
  (await bots(peer)).find((bot) => bot.id === botId)?.commandsRev;

async function newBot(peer: Peer): Promise<{ botId: string; taskId: string }> {
  const made = await command(peer, "bot.create", { name: "Ada", job: "Helps.", agent: "codex" });
  const botId = (made.made as string[])[0] as string;
  await bots(peer, (all) => all.some((bot) => bot.id === botId && bot.status === "ready"));
  const task = await command(peer, "task.create", { botId, title: "Plan" });
  return { botId, taskId: (task.made as string[])[0] as string };
}

/** Sends `text` to the task and waits until `count` of its turns have finished. */
async function turn(peer: Peer, taskId: string, count: number, text = "Go"): Promise<void> {
  await command(peer, "message.send", { taskId, text });
  for (;;) {
    peer.send({ t: "follow", stream: "task", taskId });
    const shown = await until(peer, (each) => each.t === "task.snapshot" && each.taskId === taskId);
    peer.send({ t: "unfollow", stream: "task", taskId });
    const turns = shown.turns as Frame[];
    if (turns.filter((each) => each.status === "finished").length === count) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

describe("what a bot's agent offers by name", () => {
  it("is kept per bot, replaced by each report, kept over a restart and gone with the bot", async () => {
    const e = await engine();
    const { botId, taskId } = await newBot(e.peer);
    const other = await newBot(e.peer);
    expect(await read(e.peer, "bot.commands", { botId })).toEqual({ commands: [], at: null });
    expect(await revOf(e.peer, botId)).toBe(0);

    // The engine cleans what it keeps as an adapter does: a name of two words is left out.
    const hostile = { name: "two words", kind: "command" } as AgentCommand;
    e.scripts.push([
      [offers([REVIEW, hostile]), SAY],
      [offers([REVIEW]), SAY],
      [offers([REVIEW, PDF]), SAY],
    ]);
    await turn(e.peer, taskId, 1);
    const first = await read(e.peer, "bot.commands", { botId });
    expect(first).toEqual({ commands: [REVIEW], at: expect.any(Number) });
    expect(await revOf(e.peer, botId)).toBe(1);
    // Another bot's list is its own.
    expect(await read(e.peer, "bot.commands", { botId: other.botId })).toEqual({
      commands: [],
      at: null,
    });

    // The same list again leaves the revision where it was; another moves it.
    await turn(e.peer, taskId, 2);
    expect(await revOf(e.peer, botId)).toBe(1);
    await turn(e.peer, taskId, 3);
    expect(await read(e.peer, "bot.commands", { botId })).toMatchObject({
      commands: [REVIEW, PDF],
    });
    expect(await revOf(e.peer, botId)).toBe(2);

    await e.running.close();
    const again = await engine(e.home);
    expect(await read(again.peer, "bot.commands", { botId })).toMatchObject({
      commands: [REVIEW, PDF],
      at: expect.any(Number),
    });
    expect(await revOf(again.peer, botId)).toBe(2);

    await command(again.peer, "bot.remove", { botId });
    await bots(again.peer, (all) =>
      all.some((bot) => bot.id === botId && bot.status === "removed"),
    );
    await command(again.peer, "bot.purge", { botId });
    await bots(again.peer, (all) => !all.some((bot) => bot.id === botId));
    expect(await read(again.peer, "bot.commands", { botId })).toEqual({
      refused: "That bot does not exist.",
    });
  });

  it("writes nothing for a report of the list it keeps, from whichever session", async () => {
    const e = await engine();
    const { botId, taskId } = await newBot(e.peer);
    const second = await command(e.peer, "task.create", { botId, title: "Two" });
    const third = await command(e.peer, "task.create", { botId, title: "Three" });
    const tasks = [taskId, ...[second, third].map((made) => (made.made as string[])[0] as string)];
    e.scripts.push(...tasks.map(() => [[offers([REVIEW]), SAY]]));
    for (const each of tasks) {
      await turn(e.peer, each, 1);
      e.clock.jump(60_000);
    }
    const kept = await read(e.peer, "bot.commands", { botId });
    expect(kept).toEqual({ commands: [REVIEW], at: expect.any(Number) });
    expect(await revOf(e.peer, botId)).toBe(1);

    await e.running.close();
    const db = new DatabaseSync(join(e.home, "record.sqlite"));
    onTestFinished(() => db.close());
    const count = (sql: string) => Number(db.prepare(sql).get()?.count);
    expect(count("SELECT COUNT(*) AS count FROM events WHERE kind = 'bot.commands.seen'")).toBe(1);
    expect(count("SELECT COUNT(*) AS count FROM receipts WHERE kind = 'bot.commands.report'")).toBe(
      1,
    );
    // When the list last changed: the first report, a minute before the next.
    const first = db.prepare("SELECT occurred_at FROM events WHERE kind = 'bot.commands.seen'");
    expect(kept.at).toBe(Number(first.get()?.occurred_at));
  });

  it("is forgotten when the bot's agent changes, and refused to a caller without read", async () => {
    const e = await engine();
    const { botId, taskId } = await newBot(e.peer);
    e.scripts.push([[offers([REVIEW]), SAY]]);
    await turn(e.peer, taskId, 1);
    expect(await revOf(e.peer, botId)).toBe(1);

    await command(e.peer, "bot.update", { botId, agent: "claude" });
    await bots(e.peer, (all) => all.some((bot) => bot.id === botId && bot.agent === "claude"));
    expect(await read(e.peer, "bot.commands", { botId })).toEqual({ commands: [], at: null });
    expect(await revOf(e.peer, botId)).toBe(2);

    onTestFinished(() => void (scopes.only = null));
    scopes.only = ["operate", "manage"];
    const peer = await connect(e.running.port);
    peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: SECRET });
    expect(await peer.next()).toMatchObject({ t: "welcome", scopes: ["operate", "manage"] });
    expect(await read(peer, "bot.commands", { botId })).toEqual({ refused: "not allowed" });
  });

  it("sends a message that runs a listed name as written, with no note ahead", async () => {
    const e = await engine();
    const { taskId } = await newBot(e.peer);
    e.scripts.push([[offers([REVIEW, PDF]), SAY], [SAY], [SAY], [SAY]]);
    await turn(e.peer, taskId, 1);
    await turn(e.peer, taskId, 2, "/review main");
    await turn(e.peer, taskId, 3, "/pdf");
    await turn(e.peer, taskId, 4, "/deploy now");
    const [, command, skill, unlisted] = e.started();
    expect(command).toMatchObject({ text: "/review main" });
    expect(command?.context).toBeUndefined();
    expect(skill).toMatchObject({ text: "/pdf" });
    expect(skill?.context).toBeUndefined();
    // A name the agent did not list is the person's words, with the note ahead as always.
    expect(unlisted).toMatchObject({ text: "/deploy now", context: expect.any(String) });
  });
});

describe("a record from before the agents' lists", () => {
  it("opens with every bot's list empty", async () => {
    const e = await engine();
    const { botId } = await newBot(e.peer);
    await e.running.close();
    const db = new DatabaseSync(join(e.home, "record.sqlite"));
    db.exec(`${BEFORE_AGENT_COMMANDS} UPDATE meta SET value = '17' WHERE key = 'schema_version';`);
    db.close();
    const again = await engine(e.home);
    expect(await read(again.peer, "bot.commands", { botId })).toEqual({ commands: [], at: null });
    expect(await revOf(again.peer, botId)).toBe(0);
  });
});

describe("the shell", () => {
  it("reads each bot's row by its columns, never its agent's list", () => {
    const record = testRecord();
    const prepared: string[] = [];
    const prepare = DatabaseSync.prototype.prepare;
    const spy = vi.spyOn(DatabaseSync.prototype, "prepare").mockImplementation(function (
      this: DatabaseSync,
      sql: string,
    ) {
      prepared.push(sql);
      return prepare.call(this, sql);
    });
    onTestFinished(() => spy.mockRestore());
    expect(record.shell().bots).toMatchObject([{ id: "bot-1", commandsRev: 0 }]);
    record.view((state) => state.bot("bot-1"));
    const bots = prepared.filter((sql) => /\bFROM bots\b/.test(sql));
    expect(bots.length).toBeGreaterThan(0);
    for (const sql of bots) {
      expect(sql).not.toMatch(/SELECT \*/);
      expect(sql).not.toContain("commands_json");
    }
  });
});

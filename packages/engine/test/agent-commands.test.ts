import { randomUUID } from "node:crypto";
import {
  existsSync,
  linkSync,
  mkdirSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  COMMANDS_MAX,
  ScriptedAgent,
  type AgentAdapter,
  type AgentCommand,
  type OfferedCommand,
  type ScriptStep,
  type TurnInput,
} from "@clawtrate/agents";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import {
  createTurnRunner,
  ENGINE_PROTOCOL,
  Live,
  startEngine,
  type EngineRecord,
  type StoredEvent,
} from "../src/index.ts";
import { BotError, ownSkills, readBotSkill } from "../src/bots/index.ts";
import type * as Scopes from "../src/wire/scopes.ts";
import {
  BEFORE_AGENT_COMMANDS,
  BEFORE_CLOSED_TO,
  createTask,
  taskIdOf,
  testRecord,
} from "./helpers.ts";
import { briefTurnText } from "../src/turns/handoff.ts";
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
    // A record from before opens at once: what it stays closed for is held-start.test.ts's.
    closedMs: 0,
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

async function newBot(peer: Peer, name = "Ada"): Promise<{ botId: string; taskId: string }> {
  const made = await command(peer, "bot.create", { name, job: "Helps.", agent: "codex" });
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
    const other = await newBot(e.peer, "Bo");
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
    expect(first).toEqual({ commands: [{ ...REVIEW, source: "agent" }], at: expect.any(Number) });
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
    expect(kept).toEqual({ commands: [{ ...REVIEW, source: "agent" }], at: expect.any(Number) });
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

  it("keeps none of the program's own commands it is not told to, and sends such a name as words", async () => {
    const e = await engine();
    const { botId, taskId } = await newBot(e.peer);
    // The program's own, as an adapter marks them: kept only on that program's named list.
    const MODEL: OfferedCommand = { name: "model", kind: "command", builtin: true };
    e.scripts.push([[offers([REVIEW, MODEL, PDF]), SAY], [SAY], [SAY]]);
    await turn(e.peer, taskId, 1);
    expect(await read(e.peer, "bot.commands", { botId })).toEqual({
      commands: [
        { ...REVIEW, source: "agent" },
        { ...PDF, source: "agent" },
      ],
      at: expect.any(Number),
    });
    await turn(e.peer, taskId, 2, "/model x");
    await turn(e.peer, taskId, 3, "/review main");
    const [, words, kept] = e.started();
    expect(words).toMatchObject({ text: "/model x", context: expect.any(String) });
    expect(words?.command).toBeUndefined();
    expect(kept).toMatchObject({ text: "/review main", command: true });
  });
});

describe("a tool server's prompts", () => {
  const prompt = (name: string): AgentCommand => ({ name, kind: "command", description: "Greets" });
  const MAIL = prompt("mcp__mail__greet");
  const DOCS = prompt("mcp__docs__greet");

  it("#5080: are not offered or run by name while the bot's rules turn the server off", async () => {
    const e = await engine();
    const { botId, taskId } = await newBot(e.peer);
    const listed = async () =>
      ((await read(e.peer, "bot.commands", { botId })).commands as AgentCommand[]).map(
        ({ name }) => name,
      );
    const all = offers([REVIEW, MAIL, DOCS]);
    // Each change of the rules opens a session of its own.
    e.scripts.push([[all, SAY]], [[SAY], [all, SAY], [SAY]], [[all, SAY], [SAY]]);
    await turn(e.peer, taskId, 1);
    expect(await listed()).toEqual(["review", MAIL.name, DOCS.name]);

    await command(e.peer, "bot.update", {
      botId,
      rules: { deny: ["mcp__mail", "mcp__docs__greet"] },
    });
    // From the first message on, before a session has reported again.
    await turn(e.peer, taskId, 2, `/${MAIL.name} Bo`);
    await turn(e.peer, taskId, 3, "Go");
    expect(await listed()).toEqual(["review", DOCS.name]);
    await turn(e.peer, taskId, 4, `/${DOCS.name} Bo`);

    await command(e.peer, "bot.update", { botId, rules: null });
    await turn(e.peer, taskId, 5);
    expect(await listed()).toEqual(["review", MAIL.name, DOCS.name]);
    await turn(e.peer, taskId, 6, `/${MAIL.name} Bo`);

    const [, words, , other, , again] = e.started();
    expect(words).toMatchObject({ text: `/${MAIL.name} Bo`, context: expect.any(String) });
    expect(words?.command).toBeUndefined();
    expect(other).toMatchObject({ text: `/${DOCS.name} Bo`, command: true });
    expect(again).toMatchObject({ text: `/${MAIL.name} Bo`, command: true });
  });
});

describe("a listed skill's source, and a bot's own skill read", () => {
  const NOTES: AgentCommand = { name: "notes", kind: "skill", description: "Keeps notes" };
  const LINKED: AgentCommand = { name: "linked", kind: "skill" };
  const AGENTS = "That skill is the agent's own; its text stays with the agent.";
  const TEXT = "---\nname: notes\ndescription: Keeps notes\n---\nWrite it down.\n";

  /** A bot whose folder holds the skill `notes`, and `linked`, a link to a skill outside it. */
  async function withSkills() {
    const e = await engine();
    const { botId, taskId } = await newBot(e.peer);
    const folder = join(e.home, "bots", botId);
    mkdirSync(join(folder, "skills", "notes"), { recursive: true });
    writeFileSync(join(folder, "skills", "notes", "SKILL.md"), TEXT);
    const outside = tempDir("outside-skill-");
    writeFileSync(join(outside, "SKILL.md"), "the agent's own words");
    symlinkSync(outside, join(folder, "skills", "linked"));
    e.scripts.push([[offers([REVIEW, PDF, NOTES, LINKED]), SAY]]);
    await turn(e.peer, taskId, 1);
    return { ...e, botId, folder, outside };
  }

  it("is the bot's for a skill in its own folder, which reads whole, and the agent's otherwise, refused", async () => {
    const e = await withSkills();
    expect(await read(e.peer, "bot.commands", { botId: e.botId })).toEqual({
      commands: [
        { ...REVIEW, source: "agent" },
        { ...PDF, source: "agent" },
        { ...NOTES, source: "bot" },
        { ...LINKED, source: "agent" },
      ],
      at: expect.any(Number),
    });
    expect(await read(e.peer, "bot.skill", { botId: e.botId, name: "notes" })).toEqual({
      name: "notes",
      description: "Keeps notes",
      text: TEXT,
      hash: expect.any(String),
      file: "skills/notes/SKILL.md",
      made: expect.any(String),
    });
    for (const name of ["pdf", "review", "linked"]) {
      expect(await read(e.peer, "bot.skill", { botId: e.botId, name })).toEqual({
        refused: AGENTS,
      });
    }
    for (const name of ["missing", "..", "../notes", "skills/notes", "notes/../notes"]) {
      expect(await read(e.peer, "bot.skill", { botId: e.botId, name })).toEqual({
        refused: "That bot has no such skill.",
      });
    }

    // Removed from the folder after the list was kept: it is the agent's.
    rmSync(join(e.folder, "skills", "notes"), { recursive: true });
    const after = await read(e.peer, "bot.commands", { botId: e.botId });
    expect((after.commands as Frame[]).find((each) => each.name === "notes")).toEqual({
      ...NOTES,
      source: "agent",
    });
    expect(await read(e.peer, "bot.skill", { botId: e.botId, name: "notes" })).toEqual({
      refused: AGENTS,
    });
  });

  it("is the agent's for a skill the read would refuse: a hard-linked file, or another case", async () => {
    const e = await engine();
    const { botId, taskId } = await newBot(e.peer);
    const folder = join(e.home, "bots", botId);
    mkdirSync(join(folder, "skills", "notes"), { recursive: true });
    writeFileSync(join(folder, "skills", "notes", "SKILL.md"), TEXT);
    // A file of the bot's skill that is also a file outside the bot's folder.
    const outside = join(tempDir("outside-skill-"), "SKILL.md");
    writeFileSync(outside, "the agent's own words");
    mkdirSync(join(folder, "skills", "hard"));
    linkSync(outside, join(folder, "skills", "hard", "SKILL.md"));
    const HARD: AgentCommand = { name: "hard", kind: "skill" };
    // On a file system that ignores case this reaches the folder `notes`, but is not its name.
    const CASED: AgentCommand = { name: "NOTES", kind: "skill" };
    const caseless = existsSync(join(folder, "SKILLS"));
    expect(existsSync(join(folder, "skills", "NOTES", "SKILL.md"))).toBe(caseless);
    e.scripts.push([[offers([NOTES, HARD, CASED]), SAY]]);
    await turn(e.peer, taskId, 1);
    expect(await read(e.peer, "bot.commands", { botId })).toEqual({
      commands: [
        { ...NOTES, source: "bot" },
        { ...HARD, source: "agent" },
        { ...CASED, source: "agent" },
      ],
      at: expect.any(Number),
    });
    for (const name of ["hard", "NOTES"]) {
      expect(await read(e.peer, "bot.skill", { botId, name })).toEqual({ refused: AGENTS });
    }
  });

  it("opens nothing outside the bot's folder, whatever the name and whatever is linked", async () => {
    const e = await withSkills();
    const root = join(e.home, "bots");
    // A skill's own file that is a link to one outside.
    mkdirSync(join(e.folder, "skills", "file-linked"));
    symlinkSync(join(e.outside, "SKILL.md"), join(e.folder, "skills", "file-linked", "SKILL.md"));
    // A skill folder of another bot beside this one, and the outside folder by its path.
    const other = await newBot(e.peer, "Bo");
    mkdirSync(join(root, other.botId, "skills", "theirs"), { recursive: true });
    writeFileSync(join(root, other.botId, "skills", "theirs", "SKILL.md"), "another bot's");
    const names = [
      "linked",
      "file-linked",
      "..",
      `../${other.botId}/skills/theirs`,
      `../../${other.botId}`,
      "notes/../../x",
      e.outside,
      "skills\\notes",
    ];
    expect(ownSkills(root, e.botId, names)).toEqual(names.map(() => false));
    // None is read: no text, or a refusal of the file work.
    const text = (name: string) => {
      try {
        return readBotSkill(root, e.botId, name);
      } catch (error) {
        if (error instanceof BotError) return undefined;
        throw error;
      }
    };
    for (const name of names) expect(text(name), name).toBeUndefined();
    expect(readBotSkill(root, e.botId, "notes")).toBe(TEXT);
  });

  it("is the bot's for a skill linked into a program's place and for one the agent wrote there, read from where it is", async () => {
    const e = await engine();
    const { botId, taskId } = await newBot(e.peer);
    const folder = join(e.home, "bots", botId);
    mkdirSync(join(folder, "skills", "notes"), { recursive: true });
    writeFileSync(join(folder, "skills", "notes", "SKILL.md"), TEXT);
    // The agent's own skill, written where its program looks.
    const MADE: AgentCommand = { name: "made", kind: "skill", description: "The agent's" };
    const made = "---\nname: made\ndescription: The agent's\n---\nDo it.\n";
    mkdirSync(join(folder, ".claude", "skills", "made"), { recursive: true });
    writeFileSync(join(folder, ".claude", "skills", "made", "SKILL.md"), made);
    // A clash: the bot's `notes` and a folder of the agent's at that name in the other place.
    mkdirSync(join(folder, ".agents", "skills", "notes"), { recursive: true });
    writeFileSync(join(folder, ".agents", "skills", "notes", "SKILL.md"), "the agent's notes");
    // In a program's place, a link to a skill outside and a hard-linked file are not the bot's.
    const outside = tempDir("outside-skill-");
    writeFileSync(join(outside, "SKILL.md"), "the agent's own words");
    symlinkSync(outside, join(folder, ".claude", "skills", "via-link"));
    mkdirSync(join(folder, ".agents", "skills", "hard"));
    linkSync(join(outside, "SKILL.md"), join(folder, ".agents", "skills", "hard", "SKILL.md"));
    const VIA: AgentCommand = { name: "via-link", kind: "skill" };
    const HARD: AgentCommand = { name: "hard", kind: "skill" };
    e.scripts.push([[offers([NOTES, MADE, PDF, VIA, HARD]), SAY]]);
    await turn(e.peer, taskId, 1);
    // The engine linked the bot's skill into the place it was free in, and the agent's into the other.
    // On Windows the link is a junction, which holds the whole path its target resolves to.
    const linked = (link: string, target: string) =>
      process.platform === "win32" ? join(folder, link, "..", target) : target;
    expect(readlinkSync(join(folder, ".claude", "skills", "notes"))).toBe(
      linked(".claude/skills/notes", "../../skills/notes"),
    );
    expect(readlinkSync(join(folder, ".agents", "skills", "made"))).toBe(
      linked(".agents/skills/made", "../../.claude/skills/made"),
    );
    expect(await read(e.peer, "bot.commands", { botId })).toEqual({
      commands: [
        { ...NOTES, source: "bot" },
        { ...MADE, source: "bot" },
        { ...PDF, source: "agent" },
        { ...VIA, source: "agent" },
        { ...HARD, source: "agent" },
      ],
      at: expect.any(Number),
    });
    // The clash reads the bot's own source, in `skills/`.
    expect(await read(e.peer, "bot.skill", { botId, name: "notes" })).toEqual({
      name: "notes",
      description: "Keeps notes",
      text: TEXT,
      hash: expect.any(String),
      file: "skills/notes/SKILL.md",
      made: expect.any(String),
    });
    expect(await read(e.peer, "bot.skill", { botId, name: "made" })).toEqual({
      name: "made",
      description: "The agent's",
      text: made,
      hash: expect.any(String),
      file: expect.stringMatching(/^\.(claude|agents)\/skills\/made\/SKILL\.md$/),
      made: expect.any(String),
    });
    for (const name of ["pdf", "via-link", "hard"]) {
      expect(await read(e.peer, "bot.skill", { botId, name })).toEqual({ refused: AGENTS });
    }
  });

  it("is refused to a caller without read", async () => {
    const e = await withSkills();
    onTestFinished(() => void (scopes.only = null));
    scopes.only = ["operate", "manage"];
    const peer = await connect(e.running.port);
    peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: SECRET });
    expect(await peer.next()).toMatchObject({ t: "welcome", scopes: ["operate", "manage"] });
    expect(await read(peer, "bot.skill", { botId: e.botId, name: "notes" })).toEqual({
      refused: "not allowed",
    });
  });
});

describe("a bot made again with a purged bot's name", () => {
  it("runs its turns without a restart", async () => {
    const e = await engine();
    const first = await newBot(e.peer);
    await turn(e.peer, first.taskId, 1);
    await command(e.peer, "bot.remove", { botId: first.botId });
    await bots(e.peer, (all) =>
      all.some((bot) => bot.id === first.botId && bot.status === "removed"),
    );
    await command(e.peer, "bot.purge", { botId: first.botId });
    await bots(e.peer, (all) => !all.some((bot) => bot.id === first.botId));

    const again = await newBot(e.peer);
    expect(again.botId).toBe(first.botId);
    await command(e.peer, "message.send", { taskId: again.taskId, text: "Go" });
    for (;;) {
      e.peer.send({ t: "follow", stream: "task", taskId: again.taskId });
      const shown = await until(
        e.peer,
        (each) => each.t === "task.snapshot" && each.taskId === again.taskId,
      );
      e.peer.send({ t: "unfollow", stream: "task", taskId: again.taskId });
      const [only] = shown.turns as Frame[];
      if (only?.status === "queued" || only?.status === "running") {
        await new Promise((resolve) => setTimeout(resolve, 5));
        continue;
      }
      expect(only).toMatchObject({ status: "finished" });
      break;
    }
    expect(e.started()).toHaveLength(2);
  });
});

/**
 * A record whose bot `bot-1` offers `/review`, with a turn runner whose agent can steer but takes
 * no steer, so a steered message gets a turn of its own; its first turn waits for `release`.
 */
function runnerWithReview() {
  const record = testRecord(join(tempDir("engine-command-turns-"), "record.sqlite"), {
    newId: randomUUID,
  });
  const clock = manualClock();
  clock.advance(10_000);
  let released = false;
  const held: (() => void)[] = [];
  const agent = new ScriptedAgent({
    turns: [[{ type: "pause", ms: 1 }, SAY], ...Array.from({ length: 9 }, () => [SAY])],
    clock: {
      sleep: () =>
        released ? Promise.resolve() : new Promise<void>((resolve) => held.push(resolve)),
    },
  });
  const adapter: AgentAdapter = {
    kind: agent.kind,
    capabilities: () => ({ ...agent.capabilities(), canSteer: true }),
    async openSession(input) {
      const session = await agent.openSession(input);
      return {
        subscribe: (listener) => session.subscribe(listener),
        startTurn: (turn) => session.startTurn(turn),
        steerTurn: () => Promise.reject(new Error("not now")),
        interruptTurn: () => session.interruptTurn(),
        respond: (answer) => session.respond(answer),
        close: () => session.close(),
      };
    },
  };
  const runner = createTurnRunner({
    record,
    agents: new Map([["scripted", adapter]]),
    resolveBot: async () => ({ folder: "/bots/ada", agent: "scripted", instructions: "Hi." }),
    live: new Live(),
    clock,
  });
  onTestFinished(() => runner.close());
  const worker = record.startWorker({ handlers: runner.handlers, now: clock.now });
  let n = 0;
  const commit = (kind: string, payload: Frame) =>
    record.commit({ id: `test-${++n}`, kind, payload, at: 5000 });
  commit("bot.commands.report", {
    botId: "bot-1",
    agent: "codex",
    subscription: "codex",
    commands: [REVIEW],
  });
  const release = () => {
    released = true;
    for (const resolve of held.splice(0)) resolve();
  };
  return { record, agent, worker, commit, release };
}

const once = (record: EngineRecord, match: (event: StoredEvent) => boolean) =>
  new Promise<void>((resolve) => {
    const stop = record.subscribe((event) => {
      if (match(event)) {
        stop();
        resolve();
      }
    });
  });

describe("a turn that runs one of the agent's commands", () => {
  it("is only a message a client sent: queued, steered or first, never a bot's, a check-in's or an import's", async () => {
    const { record, agent, worker, commit, release } = runnerWithReview();
    const taskId = taskIdOf(createTask(record));
    const began = once(record, (event) => event.kind === "turn.began");
    commit("message.send", { taskId, text: "/review first" });
    // Queued behind the first.
    commit("message.send", { taskId, text: "/review queued" });
    await began;
    // Steered into the running turn, which does not take it: it gets a turn of its own.
    const requeued = once(record, (event) => event.kind === "turn.queued");
    expect(commit("message.send", { taskId, text: "/review steered" }).events).toMatchObject([
      { kind: "message.sent", payload: { status: "steered", byClient: true } },
    ]);
    await requeued;

    // A task a client made with its first message is the person's too.
    commit("task.create", { botId: "bot-1", text: "/review a new task" });
    // A task the bot started for itself, and one another bot's message started.
    commit("task.start", {
      botId: "bot-1",
      text: "/review started",
      startedBy: { botId: "bot-1", taskId },
    });
    commit("task.start", {
      botId: "bot-1",
      text: "/review from a bot",
      startedBy: { botId: "bot-2", taskId },
    });
    // A check-in's run, and an imported message, which starts no turn.
    const made = commit("checkin.create", {
      botId: "bot-1",
      name: "Review",
      text: "/review checked in",
      schedule: { kind: "once", at: 99_000_000 },
    });
    const checkIn = made.events[0]?.payload.checkIn as { id: string };
    commit("checkin.run", { checkInId: checkIn.id });
    const imported = taskIdOf(createTask(record, "create-imported"));
    const entries = [
      { type: "message", source: "s:1", role: "person", text: "/review imported", at: 1 },
    ];
    commit("import.messages", { taskId: imported, entries });
    release();
    await worker.drain();

    // Each task's turns run in its own lane: in order within a task, in any order across them.
    const ran = agent.started
      .map((turn) => [turn.text.replace(/\n[^]*$/, "…"), turn.command])
      .sort(([a], [b]) => String(a).localeCompare(String(b)));
    expect(ran).toEqual([
      ["/review a new task", true],
      ["/review checked in", undefined],
      ["/review first", true],
      ["/review queued", true],
      ["/review started", undefined],
      ["/review steered", true],
      [briefTurnText, undefined],
    ]);
    // Another bot's message is its brief, given as that bot's, here one since removed: never run.
    const brief = agent.started.find((turn) => turn.text === briefTurnText)?.context ?? "";
    expect(brief).toContain("A bot since removed started this task for you");
    expect(brief).toMatch(/\[A bot since removed, [^\]]+\]\n\/review from a bot/);
    const marks = record.view((state) =>
      [taskId, imported].flatMap((id) =>
        state.messages(id).map((message) => [message.text, state.sentByClient(message.id)]),
      ),
    );
    expect(marks.filter(([text]) => String(text).startsWith("/review"))).toEqual([
      ["/review first", true],
      ["/review queued", true],
      ["/review steered", true],
      ["/review imported", false],
    ]);
  });
});

describe("a record from before only the kept kinds were kept", () => {
  it("opens with every bot's list forgotten, so a name it held goes as words", async () => {
    const e = await engine();
    const { botId, taskId } = await newBot(e.peer);
    // A list stored as reported, with no marks: the program's own "model" in it.
    const MODEL: AgentCommand = { name: "model", kind: "command", description: "Set the model" };
    e.scripts.push([[offers([REVIEW, MODEL]), SAY]]);
    await turn(e.peer, taskId, 1);
    expect(await read(e.peer, "bot.commands", { botId })).toMatchObject({
      commands: [REVIEW, MODEL],
    });
    expect(await revOf(e.peer, botId)).toBe(1);
    await e.running.close();
    const db = new DatabaseSync(join(e.home, "record.sqlite"));
    // Back to 26: what the versions after 27 added is taken off too, so each can run again.
    db.exec(`${BEFORE_CLOSED_TO} UPDATE meta SET value = '26' WHERE key = 'schema_version';`);
    db.close();

    const again = await engine(e.home);
    expect(await read(again.peer, "bot.commands", { botId })).toEqual({ commands: [], at: null });
    expect(await revOf(again.peer, botId)).toBe(2);
    // The first message after it is the person's words: no list is there to run it from.
    again.scripts.push([[SAY]]);
    await turn(again.peer, taskId, 2, "/model x");
    const [words] = again.started();
    expect(words).toMatchObject({ text: "/model x", context: expect.any(String) });
    expect(words?.command).toBeUndefined();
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

describe("skills.inventory", () => {
  const inventory = (peer: Peer, payload: Frame = {}) => read(peer, "skills.inventory", payload);

  it("#3610: keeps each bot's files apart from its last report, including before a first run", async () => {
    const e = await engine();
    const first = await newBot(e.peer, "Lime");
    const second = await newBot(e.peer, "Pear");
    const skill = (id: string, name: string) => {
      const folder = join(e.home, "bots", id, "skills", name);
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, "SKILL.md"), "Private instructions");
      return folder;
    };
    const file = skill(first.botId, "pdf");
    skill(second.botId, "pdf");
    skill(first.botId, "print");
    e.scripts.push([[offers([REVIEW, PDF, { kind: "skill", name: "plugin:sort" }]), SAY]]);
    await turn(e.peer, first.taskId, 1);
    const page = await inventory(e.peer);
    expect(page).toMatchObject({
      engineId: expect.any(String),
      sequence: expect.any(Number),
      partial: false,
      next: null,
      bots: [
        { botId: first.botId, reportedAt: expect.any(Number), scan: "complete" },
        { botId: second.botId, reportedAt: null, scan: "complete" },
      ],
      skills: [
        {
          botId: first.botId,
          name: "pdf",
          source: "both",
          description: PDF.description,
          editable: true,
        },
        {
          botId: first.botId,
          name: "plugin:sort",
          source: "reported",
          fileVersion: null,
          editable: false,
        },
        { botId: first.botId, name: "print", source: "local", reported: false },
        { botId: second.botId, name: "pdf", source: "local", reported: null },
      ],
    });
    expect(new Set((page.skills as Frame[]).map((s) => s.id)).size).toBe(4);
    expect(JSON.stringify(page)).not.toContain("Private instructions");
    const limited = await owner(e.running.port, ["claude"]);
    expect(await inventory(limited)).toMatchObject({ bots: [], skills: [], partial: false });
    const cursor = (await inventory(e.peer, { limit: 1 })).next;
    rmSync(file, { recursive: true });
    expect(await inventory(e.peer, { after: cursor })).toHaveProperty("refused");
    expect((await inventory(e.peer)).skills).toContainEqual(
      expect.objectContaining({
        botId: first.botId,
        name: "pdf",
        source: "reported",
        editable: false,
        fileVersion: null,
      }),
    );
    await command(e.peer, "bot.update", { botId: first.botId, agent: "claude" });
    await bots(e.peer, (all) =>
      all.some((bot) => bot.id === first.botId && bot.agent === "claude"),
    );
    expect((await inventory(e.peer)).skills).toMatchObject([
      { name: "print", reported: null },
      { name: "pdf", reported: null },
    ]);
    rmSync(join(e.home, "bots", second.botId), { recursive: true });
    expect(await inventory(e.peer)).toMatchObject({
      partial: true,
      bots: [{}, { botId: second.botId, scan: "missing" }],
    });
  });

  it("#3610: an inaccessible second skill root leaves the reported description separate", async () => {
    const e = await engine();
    const { botId, taskId } = await newBot(e.peer);
    const bot = join(e.home, "bots", botId);
    const skill = join(bot, "skills", "pdf");
    mkdirSync(skill, { recursive: true });
    writeFileSync(join(skill, "SKILL.md"), "First");
    e.scripts.push([[offers([PDF]), SAY]]);
    await turn(e.peer, taskId, 1);
    const other = join(bot, ".agents");
    renameSync(other, join(bot, "saved"));
    const outside = tempDir("other-place-");
    mkdirSync(join(outside, "skills", "pdf"), { recursive: true });
    writeFileSync(join(outside, "skills", "pdf", "SKILL.md"), "Second");
    symlinkSync(outside, other);
    expect(await inventory(e.peer)).toMatchObject({
      partial: true,
      skills: [
        {
          name: "pdf",
          place: "skills",
          source: "local",
          description: null,
          reported: null,
          editable: false,
        },
        {
          name: "pdf",
          place: null,
          source: "reported",
          description: PDF.description,
          reported: true,
          editable: false,
        },
      ],
    });
  });

  it("#3610: a full report keeps matching evidence separate through the last page", async () => {
    const e = await engine();
    const { botId, taskId } = await newBot(e.peer);
    const folder = join(e.home, "bots", botId, "skills", "pdf");
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "SKILL.md"), "Print.");
    const rest = Array.from({ length: COMMANDS_MAX - 1 }, (_, i): AgentCommand => ({
      name: "topic" + i,
      kind: "skill",
    }));
    e.scripts.push([[offers([PDF, ...rest]), SAY]]);
    await turn(e.peer, taskId, 1);
    const rows: Frame[] = [];
    let page = await inventory(e.peer);
    for (let part = 0; part < 3; part++) {
      expect(page).toMatchObject({ offset: 100 * part, partial: true });
      rows.push(...(page.skills as Frame[]));
      if (page.next === null) break;
      page = await inventory(e.peer, { after: page.next });
    }
    expect(page.next).toBeNull();
    expect(rows).toHaveLength(COMMANDS_MAX + 1);
    expect(rows.filter((row) => row.name === "pdf")).toMatchObject([
      { place: "skills", reported: null, description: null, editable: false },
      { place: null, reported: true, description: PDF.description },
    ]);
  });

  it("#3610: fileVersion identifies metadata and cannot stand in for the file's content hash", async () => {
    const e = await engine();
    const { botId } = await newBot(e.peer);
    const folder = join(e.home, "bots", botId, "skills", "print");
    mkdirSync(folder, { recursive: true });
    const path = join(folder, "SKILL.md");
    writeFileSync(path, "Print.");
    const before = (await inventory(e.peer)).skills as Frame[];
    expect(before[0]?.fileVersion).toEqual(expect.any(String));
    expect(before[0]).not.toHaveProperty("fileHash");
    const file = await read(e.peer, "bot.file", { botId, name: "skills/print/SKILL.md" });
    expect(file.hash).toEqual(expect.any(String));
    expect(before[0]?.fileVersion).not.toBe(file.hash);
    renameSync(path, join(folder, "previous"));
    writeFileSync(path, "Print.");
    const after = (await inventory(e.peer)).skills as Frame[];
    expect(after[0]?.fileVersion).not.toBe(before[0]?.fileVersion);
    expect(after[0]?.id).toBe(before[0]?.id);
  });

  it("#3610: a cursor covers the whole snapshot and expires on another connection or a file edit", async () => {
    const e = await engine();
    const { botId } = await newBot(e.peer);
    const folder = join(e.home, "bots", botId, "skills", "alpha");
    mkdirSync(folder, { recursive: true });
    const path = join(folder, "SKILL.md");
    writeFileSync(path, "first");
    const first = await inventory(e.peer, { limit: 1 });
    expect(first).toMatchObject({ offset: 0, next: expect.any(String), skills: [] });
    const after = first.next;
    const last = await inventory(e.peer, { after });
    expect(last).toMatchObject({
      offset: 1,
      revision: first.revision,
      next: null,
      skills: [{ name: "alpha", fileVersion: expect.any(String) }],
    });
    expect(await inventory(e.peer, { after })).toEqual(last);
    expect(await inventory(await owner(e.running.port), { after })).toHaveProperty("refused");
    expect(await inventory(e.peer, { after: String(after).replace(/^1\./, "2.") })).toHaveProperty(
      "refused",
    );
    for (const payload of [{ after: "junk" }, { limit: 0 }, { limit: 1.2 }, { limit: 101 }])
      expect(await inventory(e.peer, payload)).toHaveProperty("refused");
    writeFileSync(path, "longer edit");
    expect(await inventory(e.peer, { after })).toHaveProperty("refused");
    const changed = await inventory(e.peer);
    expect(changed.revision).not.toBe(first.revision);
    const original = (last.skills as Frame[])[0]!;
    expect(changed.skills).toMatchObject([{ id: original.id, fileVersion: expect.any(String) }]);
    expect((changed.skills as Frame[])[0]!.fileVersion).not.toBe(original.fileVersion);
    const other = await engine();
    const copy = await newBot(other.peer);
    const elsewhere = join(other.home, "bots", copy.botId, "skills", "alpha");
    mkdirSync(elsewhere, { recursive: true });
    writeFileSync(join(elsewhere, "SKILL.md"), "other");
    const another = await inventory(other.peer);
    expect(another.engineId).not.toBe(first.engineId);
    expect((another.skills as Frame[])[0]!.id).not.toBe(original.id);
    expect(await inventory(other.peer, { after })).toHaveProperty("refused");
  });

  it("#3610: only readers see the capability and only managers can edit an owned file", async () => {
    const e = await engine();
    const { botId } = await newBot(e.peer);
    const folder = join(e.home, "bots", botId, "skills", "ink");
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "SKILL.md"), "Ink");
    onTestFinished(() => void (scopes.only = null));
    for (const scope of ["manage", "read"]) {
      scopes.only = [scope];
      const peer = await connect(e.running.port);
      peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: SECRET });
      const welcome = await peer.next();
      expect(welcome.skillInventory).toBe(scope === "read" ? true : undefined);
      const page = await inventory(peer, { manage: true });
      if (scope === "read") {
        expect(page).toMatchObject({ skills: [{ name: "ink", editable: false }] });
        expect(await read(peer, "machines.list", {})).toEqual({ refused: "not allowed" });
      } else expect(page).toEqual({ refused: "not allowed" });
    }
  });
});

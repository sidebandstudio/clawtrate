// A bot removes one of its own skills, or puts one back, when the person asks (#3873). Bots run on
// the scripted agent; the skills, people and devices here are made up.
import {
  ScriptedAgent,
  type AgentAdapter,
  type AgentLook,
  type ScriptStep,
} from "@clawtrate/agents";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { NO_REMOVED_SKILL, skillBackTaken } from "../src/bots/skill-edits.ts";
import { ENGINE_PROTOCOL, startEngine, type EngineRecord } from "../src/index.ts";
import { SETTING_CHANGE_CHANGED_SINCE } from "../src/setting-changes.ts";
import { APP_SETTINGS_TOOL_WORDS } from "../src/tools/app-settings.ts";
import { DECLINED } from "../src/tools/asking.ts";
import { REMOVE_SKILL_WORDS as W } from "../src/tools/remove-skill.ts";
import { KNOWN_AGENTS } from "../src/wire/frames.ts";
import { addDevice, addPerson, testRecord } from "./helpers.ts";
import { connect, manualClock, owner, SECRET, type Frame, type Peer } from "./socket.ts";

const REMOVE = "Remove that skill";
const BACK = "Put it back";
/** The words of a run that goes on until the test lets it go. */
const LONG = "Take your time";
const REMOVED = "Ada removed its skill tide-table.";
const THERE = "Ada put its skill tide-table back.";
const TIDE = { name: "tide-table", description: "Read the tide table", text: "Steps." };

const SIGNED_IN: AgentLook = {
  found: true,
  signedIn: true,
  models: [{ id: "model-1", name: "Model 1", isDefault: true, efforts: [], fast: false }],
};
const tool = (name: string, input: Frame = {}, id = name): ScriptStep => ({
  ...{ type: "tool", id, tool: name, input, tell: true },
});
const remove = (skill = "tide-table") => tool("remove_skill", { skill }, `remove-${skill}`);
const back = (skill = "tide-table") =>
  tool("remove_skill", { skill, restore: true }, `back-${skill}`);

async function until(peer: Peer, match: (frame: Frame) => boolean): Promise<Frame> {
  for (;;) {
    const frame = await peer.next();
    if (match(frame)) return frame;
  }
}
let ids = 0;
async function send(peer: Peer, t: "command" | "call" | "read", kind: string, payload: Frame) {
  const own = `s-${++ids}`;
  peer.send({ t, id: own, kind, payload });
  return until(peer, (frame) => frame.id === own && (frame.t === "result" || frame.t === "answer"));
}
const madeBy = (result: Frame) => (result.made as string[])[0]!;
const messages = (shown: Frame, role: string) =>
  (shown.messages as Frame[]).filter((each) => each.role === role);
const lines = (shown: Frame) => messages(shown, "system").map((each) => each.text);
const openCard = (shown: Frame) =>
  (shown.requests as Frame[]).find((each) => each.status === "open");

/** An engine with one bot, Ada, who has the skill tide-table; each turn plays `plays` by its text. */
async function engineWith(
  permissions = "full",
  before?: (record: EngineRecord, db: DatabaseSync) => void,
  agent = "claude",
) {
  const home = join(tempDir("remove-skill-"), "h");
  mkdirSync(home, { mode: 0o700 });
  if (before !== undefined) {
    const path = join(home, "record.sqlite");
    const record = testRecord(path);
    const db = new DatabaseSync(path);
    before(record, db);
    db.close();
    record.close();
  }
  const plays: Record<string, ScriptStep[]> = {
    ...{ [REMOVE]: [remove()], [BACK]: [back()] },
    [LONG]: [
      { type: "pause", ms: 1 },
      { type: "say", pieces: ["Done."] },
    ],
  };
  const paused: (() => void)[] = [];
  const clock = { sleep: () => new Promise<void>((resolve) => paused.push(resolve)) };
  let sessions = 0;
  const capabilities = { canSteer: true };
  const adapter: AgentAdapter = {
    kind: "scripted",
    capabilities: () => new ScriptedAgent({ turns: [], capabilities }).capabilities(),
    look: async () => SIGNED_IN,
    async openSession(input) {
      sessions += 1;
      const turns: ScriptStep[][] = [];
      const session = await new ScriptedAgent({ turns, capabilities, clock }).openSession(input);
      return {
        subscribe: (listener) => session.subscribe(listener),
        startTurn(turn) {
          const played = Object.keys(plays).find((text) => turn.text.includes(text));
          turns.push(played === undefined ? [{ type: "say", pieces: ["Noted."] }] : plays[played]!);
          return session.startTurn(turn);
        },
        steerTurn: (steer) => session.steerTurn(steer),
        interruptTurn: () => session.interruptTurn(),
        respond: (answer) => session.respond(answer),
        close: () => session.close(),
      };
    },
  };
  const engine = await startEngine({
    ...{ home, env: {}, ownerSecret: SECRET, clock: manualClock() },
    agents: new Map(KNOWN_AGENTS.map((kind) => [kind, adapter] as const)),
    computer: { host: "Studio.local", os: "darwin", arch: "arm64" },
    // The owner removes someone from the team.
    people: true,
  });
  onTestFinished(() => engine.close());
  const peer = await owner(engine.port);
  const bot = { name: "Ada", job: "Plans.", agent, permissions };
  const botId = madeBy(await send(peer, "command", "bot.create", bot));
  const shell = async () => {
    peer.send({ t: "follow", stream: "shell" });
    const shown = await until(peer, (each) => each.t === "shell");
    peer.send({ t: "unfollow", stream: "shell" });
    return shown;
  };
  const ready = (each: Frame) => each.id === botId && each.status === "ready";
  while (!((await shell()).bots as Frame[]).some(ready))
    await new Promise((resolve) => setTimeout(resolve, 5));
  const taskId = madeBy(await send(peer, "command", "task.create", { botId, title: "Chores" }));
  const call = async (kind: string, payload: Frame) => {
    const answer = await send(peer, "call", kind, { botId, ...payload });
    expect(answer, `${kind}: ${String(answer.reason)}`).toMatchObject({ ok: true });
    return answer.value as Frame;
  };
  await call("bot.skill.add", TIDE);
  const shownWhen = async (done: (shown: Frame) => boolean, of = taskId) => {
    for (;;) {
      peer.send({ t: "follow", stream: "task", taskId: of });
      const shown = await until(peer, (each) => each.t === "task.snapshot" && each.taskId === of);
      peer.send({ t: "unfollow", stream: "task", taskId: of });
      if (done(shown)) return shown;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  };
  const over = ({ status }: Frame) => status !== "running" && status !== "queued";
  /** How many turns each task has once what was said in it has run. */
  const turns = new Map([[taskId, 0]]);
  const ended = (of = taskId) =>
    shownWhen((shown) => (shown.turns as Frame[]).filter(over).length >= turns.get(of)!, of);
  const say = async (text: string, to = taskId) => {
    const before = turns.get(to) ?? ((await shownWhen(() => true, to)).turns as Frame[]).length;
    turns.set(to, before + 1);
    const said = await send(peer, "command", "message.send", { taskId: to, text });
    expect(said, String(said.reason)).toMatchObject({ ok: true });
  };
  const folder = join(home, "bots", botId);
  return {
    ...{ engine, peer, botId, taskId, plays, folder, call, say, ended, shell, shownWhen, over },
    now: () => shownWhen(() => true),
    /** What the bot said last once the turn `text` begins has ended. */
    async told(text: string, to = taskId) {
      await say(text, to);
      return messages(await ended(to), "bot").at(-1)!.text;
    },
    /** Runs a turn to its end, with `during` while it goes. */
    async run(during: () => unknown) {
      await say(LONG);
      await vi.waitFor(() => expect(paused).toHaveLength(1));
      await during();
      paused.pop()!();
      await ended();
    },
    sessions: () => sessions,
    async answerCard(optionId: string) {
      const card = openCard(await shownWhen((shown) => openCard(shown) !== undefined))!;
      const payload = { turnId: card.turnId, requestId: card.id, answer: { optionId } };
      expect(await send(peer, "command", "request.answer", payload)).toMatchObject({ ok: true });
      return card;
    },
    /** Presses Undo on the task's line `n`, the last one unless given. */
    async undo(n = -1, by: Peer = peer) {
      const { change } = messages(await shownWhen(() => true), "system").at(n)!;
      return send(by, "command", "setting.undo", { changeId: (change as Frame).changeId });
    },
    /** Someone else's app, by its device's token. */
    async as(credential: string) {
      const other = await connect(engine.port);
      other.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential });
      expect(await other.next()).toMatchObject({ t: "welcome" });
      return other;
    },
    /** Whether the skill is in the bot's folder, and where its agent's program looks. */
    has: (name = "tide-table") => {
      const places = ["skills", ".claude/skills", ".agents/skills"];
      const found = places.map((place) => existsSync(join(folder, place, name, "SKILL.md")));
      expect(new Set(found).size, String(found)).toBe(1);
      return found[0];
    },
    archive: () => {
      const kept = join(folder, "archive/skills");
      return existsSync(kept) ? readdirSync(kept) : [];
    },
  };
}

describe("#3873: a bot removes its own skill when the person asks", () => {
  it("#3873: it goes to the bot's archive at once with a line, and Undo puts it back as it was", async () => {
    const e = await engineWith();
    const text = readFileSync(join(e.folder, "skills/tide-table/SKILL.md"), "utf8");
    expect(await e.told(REMOVE)).toBe(W.done(REMOVED));
    expect(e.has()).toBe(false);
    expect(e.archive()).toEqual([expect.stringMatching(/^tide-table-\d+$/u)]);
    const shown = await e.now();
    expect(shown.requests).toEqual([]);
    expect(lines(shown)).toEqual([REMOVED]);
    expect(await e.undo()).toMatchObject({ ok: true });
    expect(e.has()).toBe(true);
    expect(e.archive()).toEqual([]);
    expect(readFileSync(join(e.folder, "skills/tide-table/SKILL.md"), "utf8")).toBe(text);
    expect(messages(await e.now(), "system")).toMatchObject([
      { change: { undone: true, undoneText: "Ada has its skill tide-table again." } },
    ]);
    // Once.
    expect(await e.undo()).toMatchObject({ ok: false });
  });

  it("#3873: one that was removed is put back with a line of its own and none that it was learned, and Undo removes it again", async () => {
    const e = await engineWith();
    await e.told(REMOVE);
    expect(await e.told(BACK)).toBe(W.done(THERE));
    expect(e.has()).toBe(true);
    // The bot's own next run has nothing to say of it either.
    expect(await e.told("Hello")).toBe("Noted.");
    const [older, newer, ...more] = messages(await e.now(), "system");
    expect([older!.text, newer!.text, more]).toEqual([REMOVED, THERE, []]);
    expect((older!.change as Frame).replacedBy).toBe((newer!.change as Frame).changeId);
    expect(await e.undo(0)).toMatchObject({ ok: false, reason: SETTING_CHANGE_CHANGED_SINCE });
    expect(await e.undo()).toMatchObject({ ok: true });
    expect(e.has()).toBe(false);
    expect(messages(await e.now(), "system").at(-1)).toMatchObject({
      change: { undone: true, undoneText: "Ada's skill tide-table was removed again." },
    });
  });

  it("#3873: of several removed under one name, the last one is put back", async () => {
    const e = await engineWith();
    await e.told(REMOVE);
    await e.call("bot.skill.add", { ...TIDE, text: "Newer steps." });
    await e.told(REMOVE);
    await e.told(BACK);
    expect(readFileSync(join(e.folder, "skills/tide-table/SKILL.md"), "utf8")).toContain(
      "Newer steps.",
    );
    expect(e.archive()).toHaveLength(1);
  });

  it("#3873: a bot that asks first shows a card for each, and Don't allow leaves the skill", async () => {
    const e = await engineWith("ask");
    await e.say(REMOVE);
    const card = await e.answerCard("decline");
    expect(card).toMatchObject({
      ...{ kind: "approval", prompt: W.removeCard("Ada", "tide-table") },
    });
    expect(card.prompt).toBe("Remove Ada's skill tide-table? It's kept in Ada's archive.");
    expect(messages(await e.ended(), "bot").at(-1)!.text).toBe(DECLINED);
    expect(e.has()).toBe(true);
    await e.say(REMOVE);
    await e.answerCard("allow_once");
    await e.ended();
    expect(e.has()).toBe(false);
    await e.say(BACK);
    expect((await e.answerCard("allow_once")).prompt).toBe("Put Ada's skill tide-table back?");
    expect(lines(await e.ended())).toEqual([REMOVED, THERE]);
    expect(e.has()).toBe(true);
  });

  it("#3873: a skill it doesn't have, a name that is no skill's, or none to put back changes nothing", async () => {
    const e = await engineWith();
    for (const name of ["tide", "Tide-Table", "../skills/tide-table", ""]) {
      e.plays[REMOVE] = [remove(name)];
      expect(await e.told(REMOVE), name).toBe(W.none(name));
    }
    for (const name of ["tide-table", "../archive"]) {
      e.plays[BACK] = [back(name)];
      expect(await e.told(BACK), name).toBe(NO_REMOVED_SKILL);
    }
    expect(e.has()).toBe(true);
    // One of that name again: neither is overwritten.
    e.plays[REMOVE] = [remove()];
    e.plays[BACK] = [back()];
    await e.told(REMOVE);
    await e.call("bot.skill.add", TIDE);
    expect(await e.told(BACK)).toBe(skillBackTaken("tide-table"));
    expect(e.archive()).toHaveLength(1);
    expect(lines(await e.now())).toEqual([REMOVED]);
  });

  it("#7432: one an installer put where its program looks goes too, and Undo puts it in the bot's skills", async () => {
    const e = await engineWith();
    const at = join(e.folder, ".claude", "skills", "notes");
    mkdirSync(at, { recursive: true });
    writeFileSync(join(at, "SKILL.md"), "---\ndescription: Takes notes\n---\n\nWrite.\n");
    e.plays[REMOVE] = [remove("notes")];
    expect(await e.told(REMOVE)).toContain("notes");
    expect(e.has("notes")).toBe(false);
    expect(e.has()).toBe(true);
    expect(await e.undo()).toMatchObject({ ok: true });
    expect(e.has("notes")).toBe(true);
    expect(readFileSync(join(e.folder, "skills/notes/SKILL.md"), "utf8")).toContain("Takes notes");
  });

  it("#8064: a Codex bot names the retained copy and keeps its command when removing the other", async () => {
    const e = await engineWith("full", undefined, "codex");
    for (const place of [".claude", ".agents"]) {
      const at = join(e.folder, place, "skills", "notes");
      mkdirSync(at, { recursive: true });
      writeFileSync(join(at, "SKILL.md"), place);
    }
    e.plays[REMOVE] = [
      { type: "commands", commands: [{ kind: "skill", name: "notes" }] },
      remove("notes"),
    ];
    const line = "Ada removed one copy of its skill notes. Codex still has its copy.";
    const told = await e.told(REMOVE);
    expect.soft(told).toBe(W.done(line));
    expect.soft(lines(await e.now())).toEqual([line]);
    expect(await send(e.peer, "read", "bot.commands", { botId: e.botId })).toMatchObject({
      value: { commands: [{ name: "notes", kind: "skill" }] },
    });
    expect(await e.undo()).toMatchObject({ ok: true });
    for (const place of [".claude", ".agents"])
      expect(readFileSync(join(e.folder, place, "skills", "notes", "SKILL.md"), "utf8")).toBe(
        place,
      );
  });

  it.each(["first press", "after the move"])(
    "#8064: Undo of a bot’s restoration keeps the Codex command and names the remaining copy (%s)",
    async (when) => {
      const e = await engineWith("full", undefined, "codex");
      const file = (place: string) => join(e.folder, place, "skills", "notes", "SKILL.md");
      for (const place of [".claude", ".agents"]) {
        mkdirSync(join(e.folder, place, "skills", "notes"), { recursive: true });
        writeFileSync(file(place), place);
      }
      const commands = [{ kind: "skill" as const, name: "notes" }];
      e.plays[REMOVE] = [{ type: "commands", commands }, remove("notes")];
      e.plays[BACK] = [back("notes")];
      const retained = "Ada removed one copy of its skill notes. Codex still has its copy.";
      expect(await e.told(REMOVE)).toBe(W.done(retained));
      const archived = e.archive()[0]!;
      expect(await e.told(BACK)).toBe(W.done("Ada put its skill notes back."));
      expect(readFileSync(file(".claude"), "utf8")).toBe(".claude");
      const reported = () => send(e.peer, "read", "bot.commands", { botId: e.botId });
      expect(await reported()).toMatchObject({ value: { commands } });
      // The engine stopped after archiving the first copy, before marking the line undone.
      if (when === "after the move")
        renameSync(
          join(e.folder, ".claude", "skills", "notes"),
          join(e.folder, "archive/skills", archived),
        );
      expect(await e.undo()).toMatchObject({ ok: true });
      expect(e.archive()).toEqual([archived]);
      expect(existsSync(file(".claude"))).toBe(false);
      expect(readFileSync(file(".agents"), "utf8")).toBe(".agents");
      expect.soft(await reported()).toMatchObject({ value: { commands } });
      expect(messages(await e.now(), "system").at(-1)).toMatchObject({
        change: { undone: true, undoneText: retained },
      });
    },
  );

  it.each(["between moves", "changed suffix"])(
    "#8064: retrying Undo finishes a matching pair and keeps a newer Codex copy (%s)",
    async (stop) => {
      const e = await engineWith("full", undefined, "codex");
      const first = join(e.folder, ".claude", "skills", "notes");
      const other = join(e.folder, ".agents", "skills", "notes");
      for (const dir of [first, other]) {
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, "SKILL.md"), "Notes.");
      }
      e.plays[REMOVE] = [remove("notes")];
      e.plays[BACK] = [back("notes")];
      await e.told(REMOVE);
      const pair = e.archive().find((key) => key.endsWith("-both"))!;
      await e.told(BACK);
      const changed = stop === "changed suffix";
      if (changed) writeFileSync(join(other, "SKILL.md"), "Newer.");
      const key = changed ? pair.replace(/-both$/, "-claude") : pair;
      renameSync(first, join(e.folder, "archive/skills", key));
      expect(await e.undo()).toMatchObject({ ok: true });
      if (changed) {
        expect(e.archive()).toEqual([key]);
        expect(readFileSync(join(other, "SKILL.md"), "utf8")).toBe("Newer.");
        expect(messages(await e.now(), "system").at(-1)).toMatchObject({
          change: {
            undoneText: "Ada removed one copy of its skill notes. Codex still has its copy.",
          },
        });
      } else {
        expect(e.archive().sort()).toEqual([pair, pair.replace(/-both$/, "-other")]);
        expect(existsSync(other)).toBe(false);
      }
    },
  );

  it("#8064: a bot can put both installed copies back from the same removal", async () => {
    const e = await engineWith();
    const places = [".claude", ".agents"].map((place) => join(e.folder, place, "skills", "notes"));
    for (const place of places) {
      mkdirSync(place, { recursive: true });
      writeFileSync(join(place, "SKILL.md"), "Notes.");
    }
    e.plays[REMOVE] = [remove("notes")];
    e.plays[BACK] = [back("notes")];
    expect(await e.told(REMOVE)).toContain("notes");
    expect(e.archive()).toHaveLength(2);
    expect(await e.told(BACK)).toContain("notes");
    for (const place of places) expect(lstatSync(place).isDirectory()).toBe(true);
    expect(e.archive()).toEqual([]);
  });

  it("#5249: of two skills whose names differ in a space at the end, the one it names goes and comes back", async () => {
    // No folder's name ends in a space there.
    if (process.platform === "win32") return;
    const e = await engineWith("ask");
    const spaced = "tide-table ";
    const at = join(e.folder, "skills", spaced);
    const did = async (said: string, play: ScriptStep) => {
      e.plays[said] = [play];
      await e.say(said);
      const { prompt } = await e.answerCard("allow_once");
      return [prompt, messages(await e.ended(), "bot").at(-1)!.text];
    };
    const has = () => readdirSync(join(e.folder, "skills")).toSorted();
    await e.run(() => {
      mkdirSync(at);
      writeFileSync(join(at, "SKILL.md"), "Other steps.\n");
    });
    expect(await did(REMOVE, remove(spaced))).toEqual([
      "Remove Ada's skill \u201ctide-table \u201d? It's kept in Ada's archive.",
      W.done("Ada removed its skill \u201ctide-table \u201d."),
    ]);
    expect(has()).toEqual(["tide-table"]);
    // Now it has only the other: a space too many still finds that one, and the card says which.
    expect(await did(REMOVE, remove(spaced))).toEqual([
      W.removeCard("Ada", "tide-table"),
      W.done(REMOVED),
    ]);
    expect(await did(BACK, back(spaced))).toEqual([
      "Put Ada's skill \u201ctide-table \u201d back?",
      W.done("Ada put its skill \u201ctide-table \u201d back."),
    ]);
    expect(has()).toEqual([spaced]);
    // With only the one with the space there, its name without it is no skill's.
    e.plays[REMOVE] = [remove("tide-table")];
    expect(await e.told(REMOVE)).toBe(W.none("tide-table"));
    expect(await did(REMOVE, remove(spaced))).toContain(
      W.done("Ada removed its skill \u201ctide-table \u201d."),
    );
    expect(has()).toEqual([]);
    expect(await did(BACK, back())).toEqual([W.backCard("Ada", "tide-table"), W.done(THERE)]);
    expect(has()).toEqual(["tide-table"]);
  });

  it("#3873, #7434: a skill the person shares with it is theirs to turn off, where the bot says, and stays", async () => {
    expect(W.shared("invoices")).toBe(
      "invoices is a shared skill. Only the person can turn it off for you. Nothing was changed.",
    );
    const e = await engineWith();
    await e.call("library.share", {
      ...{ name: "invoices", description: "How to bill.", text: "Bill.", botIds: [e.botId] },
    });
    for (const [said, play] of [
      [REMOVE, remove("invoices")],
      [BACK, back("invoices")],
    ] as const) {
      e.plays[said] = [play];
      const told = String(await e.told(said));
      expect(told.split("\n")[0]).toBe(W.shared("invoices"));
      // The bot is given the link to that very switch.
      expect(told).toMatch(
        /\[Open Shared skill\]\(clawtrate-setting:shared-skill\/[^/]+\/[^/]+\/invoices\)$/,
      );
    }
    expect(e.has("invoices")).toBe(true);
    expect(lines(await e.now())).toEqual([]);
  });

  it("#3873: Undo is gone once the person removes or puts back that skill in its settings, and changes nothing without its folder", async () => {
    const e = await engineWith();
    const last = async () => messages(await e.now(), "system").at(-1)!.change as Frame;
    await e.told(REMOVE);
    await e.call("bot.skill.undo", { archived: e.archive()[0] });
    expect((await last()).replacedBy).toEqual(expect.any(String));
    expect(await e.undo()).toMatchObject({ ok: false, reason: SETTING_CHANGE_CHANGED_SINCE });
    await e.told(REMOVE);
    await e.told(BACK);
    await e.call("bot.skill.remove", { name: "tide-table" });
    expect((await last()).replacedBy).toEqual(expect.any(String));
    expect(await e.undo()).toMatchObject({ ok: false, reason: SETTING_CHANGE_CHANGED_SINCE });
    expect(e.has()).toBe(false);
    // Taken out of the archive by hand.
    await e.call("bot.skill.add", TIDE);
    await e.told(REMOVE);
    renameSync(join(e.folder, "archive/skills"), join(e.folder, "archive/away"));
    expect(await e.undo()).toMatchObject({ ok: false, reason: NO_REMOVED_SKILL });
    expect((await last()).undone).toBe(false);
  });

  it("#3873: a run nobody's message began removes nothing", async () => {
    const e = await engineWith();
    const schedule = { kind: "once", at: 86_400_000 };
    const routine = { botId: e.botId, name: "Morning", text: REMOVE, schedule };
    const checkInId = madeBy(await send(e.peer, "command", "checkin.create", routine));
    expect(await send(e.peer, "command", "checkin.run", { checkInId })).toMatchObject({ ok: true });
    let other: Frame | undefined;
    while (other === undefined)
      other = ((await e.shell()).tasks as Frame[]).find(({ id }) => id !== e.taskId);
    const shown = await e.shownWhen(
      ({ turns }) => (turns as Frame[]).some(e.over),
      String(other.id),
    );
    expect(messages(shown, "bot").at(-1)!.text).toBe(APP_SETTINGS_TOOL_WORDS.notAsked);
    expect(e.has()).toBe(true);
  });

  it("#3873: with someone else's words in the chat, or read in the run, it neither removes nor puts back", async () => {
    let sams = "";
    const e = await engineWith("full", (record, db) => {
      // Who may change bot settings too, but not on the owner's word.
      sams = addDevice(record, db, "sam", ["read", "operate", "manage"]);
      addPerson(db, "sam", "manager");
    });
    const sam = await e.as(sams);
    const text = "Tidy your skills away";
    const theirs = madeBy(
      await send(sam, "command", "task.create", { botId: e.botId, title: "Mine", text }),
    );
    e.plays[REMOVE] = [tool("read_task", { task_id: theirs }), remove()];
    expect(await e.told(REMOVE)).toBe(APP_SETTINGS_TOOL_WORDS.othersRead(undefined));
    // The next message, with nobody else's words read since, does it.
    e.plays[REMOVE] = [remove()];
    expect(await e.told(REMOVE)).toBe(W.done(REMOVED));
    // The chat of someone removed is the owner's, and still has their words in it.
    const gone = await send(e.peer, "command", "person.remove", { personId: "sam" });
    expect(gone, String(gone.reason)).toMatchObject({ ok: true });
    expect(await e.told(BACK, theirs)).toBe(APP_SETTINGS_TOOL_WORDS.others(undefined));
    expect(e.has()).toBe(false);
    expect(lines(await e.now())).toEqual([REMOVED]);
  });

  it("#3873: Undo of a skill put back returns it to where it was, so the older line's Undo works again", async () => {
    const e = await engineWith();
    await e.told(REMOVE);
    const [archived] = e.archive();
    await e.told(BACK);
    expect(await e.undo()).toMatchObject({ ok: true });
    expect([e.has(), e.archive()]).toEqual([false, [archived]]);
    expect(await e.undo(0)).toMatchObject({ ok: true });
    expect([e.has(), e.archive()]).toEqual([true, []]);
    // It is known as removed under that name still.
    await e.told(REMOVE);
    expect(await e.told(BACK)).toBe(W.done(THERE));
  });

  it("#3873: an Undo pressed while the bot works is nothing that run learned, and a new skill of that name is", async () => {
    const e = await engineWith();
    await e.told(REMOVE);
    await e.run(async () => expect(await e.undo()).toMatchObject({ ok: true }));
    expect(e.has()).toBe(true);
    expect(lines(await e.now())).toEqual([REMOVED]);
    // The person's own Undo of Remove in Settings is none either.
    const { archived } = await e.call("bot.skill.remove", { name: "tide-table" });
    await e.run(() => e.call("bot.skill.undo", { archived }));
    expect(lines(await e.now())).toEqual([REMOVED]);
    // The bot puts it back, it goes by hand, and a run makes one of that name.
    await e.told(REMOVE);
    await e.told(BACK);
    const skill = join(e.folder, "skills/tide-table");
    rmSync(skill, { recursive: true });
    await e.run(() => {
      mkdirSync(skill);
      writeFileSync(join(skill, "SKILL.md"), "New steps.\n");
    });
    const learned = "Learned a skill: tide-table";
    expect(lines(await e.now())).toEqual([REMOVED, REMOVED, THERE, learned]);
  });

  it("#7308: a run claims neither a skill the person adds nor one they edit while it works", async () => {
    const e = await engineWith();
    await e.run(async () => {
      await e.call("bot.skill.add", { ...TIDE, name: "moon" });
      const read = await send(e.peer, "read", "bot.skill", { botId: e.botId, name: TIDE.name });
      const { file: name, hash } = read.value as Frame;
      await e.call("bot.file.write", { name, hash, text: "My own steps." });
    });
    expect(lines(await e.now())).toEqual([]);
  });

  it("#7308: a person's save leaves the bot's earlier script edits for Undo alone", async () => {
    const e = await engineWith();
    const skill = join(e.folder, "skills/tide-table");
    const prior = join(skill, "script.sh");
    const added = join(skill, "extra.sh");
    writeFileSync(prior, "before");
    await e.run(async () => {
      writeFileSync(prior, "after");
      writeFileSync(added, "new");
      const read = await send(e.peer, "read", "bot.skill", { botId: e.botId, name: TIDE.name });
      const { file: name, hash } = read.value as Frame;
      await e.call("bot.file.write", { name, hash, text: "My own steps." });
    });
    const [message] = messages(await e.now(), "system");
    expect(message?.line).toMatchObject({ kind: "skill-learned", change: "changed" });
    const { changeId } = message!.line as Frame;
    await e.run(() => e.call("bot.skill.undo", { changeId }));
    expect(readFileSync(prior, "utf8")).toBe("before");
    expect(existsSync(added)).toBe(false);
    expect(readFileSync(join(skill, "SKILL.md"), "utf8")).toBe("My own steps.");
    expect(messages(await e.now(), "system")).toHaveLength(1);
  });

  it("#7308: Undo of a bot's later change restores the person's save during that run", async () => {
    const e = await engineWith();
    const file = join(e.folder, "skills/tide-table/SKILL.md");
    await e.run(async () => {
      const read = await send(e.peer, "read", "bot.skill", { botId: e.botId, name: TIDE.name });
      const { file: name, hash } = read.value as Frame;
      await e.call("bot.file.write", { name, hash, text: "My own steps." });
      writeFileSync(file, "The bot's steps.");
    });
    const [message] = messages(await e.now(), "system");
    expect(message?.line).toMatchObject({ kind: "skill-learned", change: "changed" });
    const { changeId } = message!.line as Frame;
    await e.run(() => e.call("bot.skill.undo", { changeId }));
    expect(readFileSync(file, "utf8")).toBe("My own steps.");
    expect(messages(await e.now(), "system")).toHaveLength(1);
  });

  it("#7308: a skill made after the person removes one of that name is new to the run", async () => {
    const e = await engineWith();
    const skill = join(e.folder, "skills/tide-table");
    await e.run(async () => {
      await e.call("bot.skill.remove", { name: TIDE.name });
      mkdirSync(skill);
      writeFileSync(join(skill, "SKILL.md"), "New steps.");
    });
    expect(lines(await e.now())).toEqual(["Learned a skill: tide-table"]);
  });

  it("#3873: only a skill removed whole is put back, never the files an Undo of a change replaced", async () => {
    const e = await engineWith();
    const file = join(e.folder, "skills/tide-table/SKILL.md");
    await e.run(() => writeFileSync(file, "Other steps.\n"));
    const line = messages(await e.now(), "system").at(-1)!.line as Frame;
    expect(line).toMatchObject({ kind: "skill-learned", change: "changed" });
    await e.call("bot.skill.undo", { changeId: line.changeId });
    expect(e.archive()).toHaveLength(1);
    rmSync(join(e.folder, "skills/tide-table"), { recursive: true });
    expect(await e.told(BACK)).toBe(NO_REMOVED_SKILL);
    expect(e.archive()).toHaveLength(1);
  });

  it("#3873: a skill whose learning the person undid is put back when they ask", async () => {
    const e = await engineWith();
    const skill = join(e.folder, "skills/moon");
    await e.run(() => {
      mkdirSync(skill);
      writeFileSync(join(skill, "SKILL.md"), "Look up.\n");
    });
    const line = messages(await e.now(), "system").at(-1)!.line as Frame;
    expect(line).toMatchObject({ kind: "skill-learned", change: "made" });
    await e.call("bot.skill.undo", { changeId: line.changeId });
    e.plays[BACK] = [back("moon")];
    expect(await e.told(BACK)).toBe(W.done("Ada put its skill moon back."));
    expect(readFileSync(join(skill, "SKILL.md"), "utf8")).toBe("Look up.\n");
  });

  it("#3873: an Undo whose folder had moved already, as the engine stopped, says so on its line", async () => {
    const e = await engineWith();
    const skill = join(e.folder, "skills/tide-table");
    await e.told(REMOVE);
    const archived = join(e.folder, "archive/skills", e.archive()[0]!);
    await e.told(BACK);
    renameSync(skill, archived);
    expect(await e.undo()).toMatchObject({ ok: true });
    renameSync(archived, skill);
    expect(await e.undo(0)).toMatchObject({ ok: true });
    expect(messages(await e.now(), "system")).toMatchObject([
      { change: { undone: true, undoneText: "Ada has its skill tide-table again." } },
      { change: { undone: true, undoneText: "Ada's skill tide-table was removed again." } },
    ]);
  });

  it("#3873: Undo is gone once the person adds or changes that skill in its settings", async () => {
    const e = await engineWith();
    const refused = { ok: false, reason: SETTING_CHANGE_CHANGED_SINCE };
    await e.told(REMOVE);
    await e.call("bot.skill.add", TIDE);
    expect(await e.undo()).toMatchObject(refused);
    await e.told(REMOVE);
    await e.told(BACK);
    const read = await send(e.peer, "read", "bot.skill", { botId: e.botId, name: "tide-table" });
    const { file: name, hash } = read.value as Frame;
    await e.call("bot.file.write", { name, text: "Newer steps.", hash });
    expect(await e.undo()).toMatchObject(refused);
    expect(e.has()).toBe(true);
  });

  it("#3873: Undo names a renamed bot as it is now, leaves a skill that was renamed since, and is nothing once the bot is deleted", async () => {
    const e = await engineWith();
    const rename = { botId: e.botId, name: "Bea" };
    await e.told(REMOVE);
    expect(await send(e.peer, "command", "bot.rename", rename)).toMatchObject({ ok: true });
    await vi.waitFor(async () => {
      const bots = (await e.shell()).bots as Frame[];
      expect(bots).toMatchObject([{ name: "Bea", status: "ready" }]);
    });
    expect(await e.undo(0)).toMatchObject({ ok: true });
    expect(messages(await e.now(), "system")[0]).toMatchObject({
      change: { undoneText: "Bea has its skill tide-table again." },
    });
    await e.told(REMOVE);
    await e.told(BACK);
    renameSync(join(e.folder, "skills/tide-table"), join(e.folder, "skills/tides"));
    expect(await e.undo()).toMatchObject({ ok: false, reason: SETTING_CHANGE_CHANGED_SINCE });
    expect(existsSync(join(e.folder, "skills/tides/SKILL.md"))).toBe(true);
    const { change } = messages(await e.now(), "system").at(-1)!;
    expect(await send(e.peer, "command", "bot.remove", { botId: e.botId })).toMatchObject({
      ok: true,
    });
    const { changeId } = change as Frame;
    expect(await send(e.peer, "command", "setting.undo", { changeId })).toMatchObject({
      ok: false,
    });
  });

  it("#3873: Undo is for whoever may remove that skill in its settings: a Manager too, and no Member", async () => {
    const tokens: Record<string, string> = {};
    const e = await engineWith("full", (record, db) => {
      for (const role of ["manager", "member"]) {
        tokens[role] = addDevice(record, db, role, ["read", "operate", "manage"]);
        addPerson(db, role, role);
      }
    });
    await e.told(REMOVE);
    expect(await e.undo(-1, await e.as(tokens.member!))).toMatchObject({ ok: false });
    expect(e.has()).toBe(false);
    const manager = await e.as(tokens.manager!);
    expect(await e.undo(-1, manager)).toMatchObject({ ok: true });
    expect(e.has()).toBe(true);
    expect(messages(await e.now(), "system")).toMatchObject([{ change: { undone: true } }]);
  });

  it("#3873: a skill it removed is gone from the bot's next run, which opens its program anew once", async () => {
    const e = await engineWith();
    await e.told("Hello");
    await e.told(REMOVE);
    expect(e.sessions()).toBe(1);
    await e.told("Hello");
    expect(e.sessions()).toBe(2);
    await e.told("Hello");
    expect(e.sessions()).toBe(2);
    await e.undo(0);
    await e.told("Hello");
    expect(e.sessions()).toBe(3);
  });
});

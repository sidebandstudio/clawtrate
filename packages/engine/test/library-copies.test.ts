// The skills bots share, in the bots' own folders: put, updated and taken out as a run starts, and
// never over what a bot or a person changed. Real folders; the runs are the scripted agent's.
import type * as fs from "node:fs";
import {
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ScriptedAgent, type AgentAdapter, type ScriptStep } from "@clawtrate/agents";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { createBot, linkBotSkills, readBotFile } from "../src/bots/index.ts";
import { learnedSkills, readSkills } from "../src/bots/learned.ts";
import { NO_REMOVED_SKILL, skillBackTaken } from "../src/bots/skill-edits.ts";
import { botCallers } from "../src/bots/work.ts";
import { createTurnRunner, Live, startEngine } from "../src/index.ts";
import {
  LIBRARY_COPY_CHANGING,
  LIBRARY_COPY_DISK_FULL,
  LIBRARY_COPY_LATER,
  LIBRARY_COPY_MISSING,
  LIBRARY_COPY_NAME,
  LIBRARY_COPY_UNWRITABLE,
  LIBRARY_PLACE_MAX_MS,
  libraryCopyTaken,
  type OwnSkill,
} from "../src/library/copies.ts";
import { forgetLibraryBot, libraryLeftKey } from "../src/library/forget.ts";
import { createLibrary, libraryOwnSkill, type SkillStanding } from "../src/library/library.ts";
import { LIBRARY_KEEP_MS } from "../src/library/rows.ts";
import { createFileStore } from "../src/tools/files.ts";
import { createTask, sendMessage, taskIdOf, testRecord } from "./helpers.ts";
import { manualClock, owner, SECRET, type Frame, type Peer } from "./socket.ts";

/** Called before each change the engine makes to the disk, when a test says so. */
const disk = vi.hoisted(() => ({
  before: undefined as ((what: string, path: string, to?: string) => void) | undefined,
}));
vi.mock("node:fs", async (original) => {
  const real = await original<typeof fs>();
  const watched = (what: "renameSync" | "rmSync" | "mkdirSync" | "openSync" | "unlinkSync") =>
    ((...args: [string, string]) => {
      disk.before?.(what, String(args[0]), String(args[1]));
      return (real[what] as (...args: unknown[]) => unknown)(...args);
    }) as never;
  return {
    ...real,
    renameSync: watched("renameSync"),
    rmSync: watched("rmSync"),
    mkdirSync: watched("mkdirSync"),
    openSync: watched("openSync"),
    unlinkSync: watched("unlinkSync"),
  };
});

const DAY = 24 * 60 * 60 * 1000;
const main = (text: string, name = "tide") =>
  `---\nname: ${name}\ndescription: Reads the tide table.\n---\n\n${text}\n`;
const PLACES = [".claude/skills", ".agents/skills"];

/** Every entry under `path`, by path: a file's text and whether it runs, or what a link says. */
function tree(path: string, below = ""): Record<string, string> {
  if (!existsSync(path)) return {};
  return Object.assign(
    {},
    ...readdirSync(path).map((name) => {
      const at = join(path, name);
      const entry = lstatSync(at);
      if (entry.isDirectory()) return tree(at, `${below}${name}/`);
      const runs = (entry.mode & 0o111) !== 0 ? "runs:" : "";
      const text = entry.isSymbolicLink() ? "link" : runs + readFileSync(at, "utf8");
      return { [below + name]: text };
    }),
  ) as Record<string, string>;
}

type Answer = { value: unknown } | { refused: string };
const valueOf = <T = Record<string, string>>(answer: Answer): T => {
  if ("refused" in answer) throw new Error(`refused: ${answer.refused}`);
  return answer.value as T;
};

/** The library over `home`, whose record has the bots `bot-1` and `bot-2`, as a start opens it. */
function open(home: string) {
  const record = testRecord(join(home, "record.sqlite"));
  const db = new DatabaseSync(join(home, "record.sqlite"));
  onTestFinished(() => {
    if (db.isOpen) db.close();
  });
  const botsRoot = join(home, "bots");
  const clock = { now: 1_000_000 };
  const library = createLibrary({
    record,
    botsRoot,
    store: createFileStore(home, { under: "library" }),
    now: () => clock.now,
  });
  onTestFinished(() => library.close());
  const call = (kind: string, payload: Record<string, unknown>) =>
    library.callers[kind]!(payload) as Answer;
  const app = botCallers({ record, botsRoot, shared: library.copies });
  let turns = 0;
  const run = async (botId = "bot-2", beside = false) => {
    await library.copies.place(botId, `turn-${++turns}`, beside);
    linkBotSkills(botsRoot, botId);
  };
  const folder = (botId = "bot-2") => join(botsRoot, botId);
  const put = (path: string, text: string, mode = 0o644, botId = "bot-2") => {
    mkdirSync(join(folder(botId), path, ".."), { recursive: true });
    writeFileSync(join(folder(botId), path), text);
    chmodSync(join(folder(botId), path), mode);
  };
  return {
    ...{ home, record, db, library, clock, call, run, folder, put, turns: () => `turn-${turns}` },
    fromApp: (kind: string, payload: Record<string, unknown>) =>
      app[kind]!({ botId: "bot-2", ...payload }) as Answer,
    skills: (botId = "bot-2") => tree(join(folder(botId), "skills")),
    archived: (botId = "bot-2") => tree(join(folder(botId), "archive/skills")),
    row: (skillId: string, botId = "bot-2") =>
      db
        .prepare("SELECT * FROM library_copies WHERE skill_id = ? AND bot_id = ?")
        .get(skillId, botId),
    /** Why the skill isn't in the bot's folder as it should be, as the record keeps it. */
    why: (skillId: string, botId = "bot-2") => {
      const row = db.prepare("SELECT value FROM meta WHERE key = ?").get(libraryLeftKey(botId));
      return row && (JSON.parse(String(row.value)) as Record<string, string>)[skillId];
    },
    /** How the skill stands with each bot, as the list says it. */
    stands: async (skillId: string) => {
      const answer = await library.readers["library.skills"]({});
      const { skills } = valueOf<{ skills: { id: string; bots: SkillStanding[] }[] }>(answer);
      return skills.find((skill) => skill.id === skillId)!.bots;
    },
    /** The bots' own skills, as `bot/name`. */
    owns: async (payload: Record<string, unknown> = {}) => {
      const answer = await library.readers["library.own"](payload);
      return valueOf<{ skills: OwnSkill[] }>(answer).skills;
    },
    on: (skillId: string) =>
      valueOf<{ on: string[] }>(library.readers["library.skill"]!({ skillId }) as Answer).on,
  };
}

/** Two bots, and `tide` shared from `bot-1`'s own skill, with a script, and switched on for `bot-2`. */
function setUp() {
  const home = tempDir("library-copies-");
  const made = testRecord(join(home, "record.sqlite"));
  made.close();
  const db = new DatabaseSync(join(home, "record.sqlite"));
  db.exec(`INSERT INTO bots (id, name, picture_json, agent, permissions, created_at, status)
    VALUES ('bot-2', 'Two', 'null', 'codex', 'full', 0, 'ready')`);
  db.close();
  mkdirSync(join(home, "bots"));
  for (const id of ["bot-1", "bot-2"]) {
    createBot(join(home, "bots"), { id, name: id, agent: "codex" });
  }
  const at = open(home);
  at.put("skills/tide/SKILL.md", main("One."), 0o644, "bot-1");
  at.put("skills/tide/scripts/read.sh", "echo tide\n", 0o755, "bot-1");
  const shared = valueOf(
    at.call("library.share", { botId: "bot-1", name: "tide", botIds: ["bot-2"] }),
  );
  const tide = { id: shared.skillId!, version: shared.versionId! };
  const change = (kind: "library.edit" | "library.rename", what: Record<string, string>) => {
    const next = valueOf(at.call(kind, { skillId: tide.id, versionId: tide.version, ...what }));
    tide.version = next.versionId!;
  };
  return {
    ...{ ...at, tide },
    edit: (text: string) => change("library.edit", { text: main(text) }),
    rename: (name: string) => change("library.rename", { name }),
    off: () => valueOf(at.call("library.switch", { skillId: tide.id, botId: "bot-2", on: false })),
    on1: () => at.on(tide.id),
  };
}

const copy = (text: string, name = "tide") => ({
  [`${name}/SKILL.md`]: main(text, name),
  [`${name}/scripts/read.sh`]: "runs:echo tide\n",
});

describe("a shared skill in the folder of each bot it is on for", () => {
  it("#4321: it is there, whole and with its run marks, as the run starts; an edit and a rename reach the next one, and off or deleted it leaves", async () => {
    const { run, skills, archived, folder, edit, rename, off, call, tide, row } = setUp();
    await run();
    expect(skills()).toEqual(copy("One."));
    for (const place of PLACES) expect(tree(join(folder(), place))).toEqual({ tide: "link" });
    edit("Two.");
    expect(skills()).toEqual(copy("One."));
    await run();
    expect(skills()).toEqual(copy("Two."));
    rename("tides");
    await run();
    expect(skills()).toEqual(copy("Two.", "tides"));
    for (const place of PLACES) expect(tree(join(folder(), place))).toEqual({ tides: "link" });
    off();
    await run();
    expect(skills()).toEqual({});
    for (const place of PLACES) expect(tree(join(folder(), place))).toEqual({});
    expect(row(tide.id)).toBeUndefined();
    valueOf(call("library.switch", { skillId: tide.id, botId: "bot-2", on: true }));
    await run();
    valueOf(call("library.delete", { skillId: tide.id }));
    await run();
    expect(skills()).toEqual({});
    // An unchanged copy never goes to the archive.
    expect(archived()).toEqual({});
  });

  it("#4321: stopped after any step, the folder holds the old skill, the new one or none, never half, and the next run finishes it", async () => {
    type At = ReturnType<typeof setUp>;
    const scenes: [string, (at: At) => void, Record<string, string>, string[]][] = [
      ["an edit", (at) => at.edit("Two."), copy("Two."), []],
      ["a rename", (at) => at.rename("tides"), copy("One.", "tides"), []],
      ["off", (at) => at.off(), {}, []],
      [
        "off, with a changed copy",
        (at) => (at.put("skills/tide/SKILL.md", "Mine.\n"), at.off()),
        {},
        ["Mine.\n"],
      ],
    ];
    for (const [what, change, after, kept] of scenes) {
      const at = setUp();
      await at.run();
      change(at);
      const old = at.skills();
      const stops: string[] = [];
      const snap = () => {
        const watching = disk.before;
        disk.before = undefined;
        const to = tempDir("library-stop-");
        cpSync(at.home, to, { recursive: true, verbatimSymlinks: true });
        stops.push(to);
        disk.before = watching;
      };
      onTestFinished(() => (disk.before = undefined));
      // Before each change; a look at a stored file changes nothing.
      disk.before = (what, path) => {
        if (what !== "openSync" || path.endsWith("skills") || path.endsWith(".sh")) snap();
      };
      await at.library.copies.place("bot-2", "turn-stopped", false);
      disk.before = undefined;
      snap();
      expect(stops.length, what).toBeGreaterThan(3);
      for (const [step, home] of stops.entries()) {
        const where = `${what}, stop ${step}`;
        const shown = Object.fromEntries(
          Object.entries(tree(join(home, "bots/bot-2/skills"))).filter(([p]) => p[0] !== "."),
        );
        expect([old, after, {}], where).toContainEqual(shown);
        const next = open(home);
        await next.run();
        expect(next.skills(), where).toEqual(after);
        expect(readdirSync(join(next.folder(), "skills")), where).toEqual(
          Object.keys(after).length === 0 ? [] : [Object.keys(after)[0]!.split("/")[0]],
        );
        const linked = [...new Set(Object.keys(after).map((path) => path.split("/")[0]!))];
        for (const place of PLACES) {
          expect(Object.keys(tree(join(next.folder(), place))), where).toEqual(linked);
        }
        const mains = Object.entries(next.archived()).filter(([path]) => path.endsWith(".md"));
        expect(
          mains.map(([, text]) => text),
          where,
        ).toEqual(kept);
        const row = next.row(at.tide.id);
        if (Object.keys(after).length > 0) {
          expect(row, where).toMatchObject({ version_id: at.tide.version, placing_id: null });
        } else expect(row?.version_id ?? null, where).toBeNull();
      }
    }
  });

  it("#4321: a copy that can't be placed leaves the old one whole and the run going, and the record says why until it can", async () => {
    const at = setUp();
    await at.run();
    at.edit("Two.");
    const fails = async (why: string) => {
      await at.run();
      expect(at.skills()).toEqual(copy("One."));
      expect(at.row(at.tide.id)).toMatchObject({ placing_id: null, ran_changed: 0 });
      expect(at.why(at.tide.id)).toBe(why);
    };
    onTestFinished(() => (disk.before = undefined));
    // Full as the copy is written, and as the new one is renamed into place.
    for (const step of [/^openSync .*new-tide.*read\.sh/, /^renameSync .*new-tide/]) {
      disk.before = (what, path) => {
        if (step.test(`${what} ${path}`))
          throw Object.assign(new Error("full"), { code: "ENOSPC" });
      };
      await fails(LIBRARY_COPY_DISK_FULL);
    }
    disk.before = undefined;
    chmodSync(join(at.folder(), "skills"), 0o555);
    await fails(LIBRARY_COPY_UNWRITABLE);
    chmodSync(join(at.folder(), "skills"), 0o755);
    const { hash } = at.db
      .prepare("SELECT hash FROM library_files WHERE version_id = ? AND path = 'SKILL.md'")
      .get(at.tide.version)!;
    const stored = join(at.home, "library", String(hash));
    const bytes = readFileSync(stored);
    rmSync(stored);
    await fails(LIBRARY_COPY_MISSING);
    writeFileSync(stored, bytes);
    await at.run();
    expect(at.skills()).toEqual(copy("Two."));
    expect(at.why(at.tide.id)).toBeUndefined();
  });

  it("#4321: a copy written to as it is replaced or taken out keeps what was written", async () => {
    for (const how of ["edit", "off"] as const) {
      const at = setUp();
      await at.run();
      if (how === "edit") at.edit("Two.");
      else at.off();
      onTestFinished(() => (disk.before = undefined));
      disk.before = (what, _path, to) => {
        if (what !== "renameSync" || !to!.includes(".old-tide")) return;
        disk.before = undefined;
        at.put("skills/tide/SKILL.md", "Mine.\n");
      };
      await at.run();
      expect(at.skills()["tide/SKILL.md"]).toBe("Mine.\n");
      expect(readdirSync(join(at.folder(), "skills"))).toEqual(["tide"]);
      expect(at.why(at.tide.id)).toBe(how === "off" ? LIBRARY_COPY_CHANGING : undefined);
    }
  });

  it("#4321: past the time a run's start has for copies the rest wait for the next run, and none is lost", async () => {
    const { run, skills, why, call, tide } = setUp();
    const other = valueOf(
      call("library.share", { name: "moon", description: "x", text: "Up.", botIds: ["bot-2"] }),
    );
    let now = 0;
    const time = vi.spyOn(performance, "now").mockImplementation(() => now);
    onTestFinished(() => time.mockRestore());
    onTestFinished(() => (disk.before = undefined));
    disk.before = () => void (now = LIBRARY_PLACE_MAX_MS + 1);
    await run();
    disk.before = undefined;
    expect(Object.keys(skills())).toEqual(["moon/SKILL.md"]);
    expect([why(other.skillId!), why(tide.id)]).toEqual([undefined, LIBRARY_COPY_LATER]);
    await run();
    expect(Object.keys(skills())).toHaveLength(3);
  });

  it("#4321: with another run of the bot going nothing is copied or taken out, and what the run began with is kept", async () => {
    const { run, skills, edit, off, row, tide, turns } = setUp();
    await run("bot-2", true);
    expect(skills()).toEqual({});
    await run();
    const { version } = tide;
    edit("Two.");
    await run("bot-2", true);
    expect(skills()).toEqual(copy("One."));
    expect(row(tide.id)).toMatchObject({ ran_version_id: version, ran_turn_id: turns() });
    off();
    await run("bot-2", true);
    expect(skills()).toEqual(copy("One."));
    await run();
    expect(skills()).toEqual({});
  });

  it("#4321: a copy the bot or a person changed in any file is never updated, and once off or deleted it moves to the archive", async () => {
    const changes: Record<string, (at: ReturnType<typeof setUp>) => void> = {
      "its text": (at) => at.put("skills/tide/SKILL.md", "Mine.\n"),
      "a script": (at) => at.put("skills/tide/scripts/read.sh", "echo mine\n", 0o755),
      "who may run it": (at) => chmodSync(join(at.folder(), "skills/tide/scripts/read.sh"), 0o644),
      "a file more": (at) => at.put("skills/tide/notes.txt", "Mine.\n"),
      "a file less": (at) => rmSync(join(at.folder(), "skills/tide/SKILL.md")),
    };
    for (const [what, change] of Object.entries(changes)) {
      const at = setUp();
      await at.run();
      change(at);
      const mine = at.skills();
      at.edit("Two.");
      await at.run();
      expect(at.skills(), what).toEqual(mine);
      expect(at.row(at.tide.id), what).toMatchObject({ ran_changed: 1, placing_id: null });
      if (what === "its text") valueOf(at.call("library.delete", { skillId: at.tide.id }));
      else at.off();
      await at.run();
      expect(at.skills(), what).toEqual({});
      const { archived_as: name } = at.row(at.tide.id)!;
      expect(
        Object.fromEntries(
          Object.entries(at.archived()).map(([p, text]) => [p.replace(String(name), "tide"), text]),
        ),
        what,
      ).toEqual(mine);
    }
    // Put back as it was, it is the shared one's again.
    const at = setUp();
    await at.run();
    at.put("skills/tide/SKILL.md", "Mine.\n");
    at.edit("Two.");
    await at.run();
    at.put("skills/tide/SKILL.md", main("One."));
    await at.run();
    expect(at.skills()).toEqual(copy("Two."));
  });

  it("#4321: the bot a skill was shared from has its own folder as its copy, and once it changed the old text isn't kept for it", async () => {
    const at = setUp();
    const { version } = at.tide;
    const kept = () =>
      at.db.prepare("SELECT 1 FROM library_files WHERE version_id = ?").all(version).length > 0;
    await at.run("bot-1");
    expect(at.row(at.tide.id, "bot-1")).toMatchObject({ version_id: version, ran_changed: 0 });
    at.put("skills/tide/SKILL.md", "Mine.\n", 0o644, "bot-1");
    at.edit("Two.");
    at.clock.now += LIBRARY_KEEP_MS + DAY;
    at.library.clean();
    expect(kept()).toBe(true);
    await at.run("bot-1");
    expect(at.skills("bot-1")["tide/SKILL.md"]).toBe("Mine.\n");
    expect(at.row(at.tide.id, "bot-1")).toMatchObject({ ran_changed: 1 });
    at.library.clean();
    expect(kept()).toBe(false);
    // Unchanged, it is updated like any other.
    at.put("skills/tide/SKILL.md", main("One."), 0o644, "bot-1");
    await at.run("bot-1");
    expect(at.skills("bot-1")).toEqual(copy("Two."));
  });

  it("#4321: a bot that works on another computer gets no copy and isn't listed, and gets the skill again once it is back", async () => {
    const { run, skills, db, on1 } = setUp();
    db.exec("UPDATE bots SET works_on = 'machine-1' WHERE id = 'bot-2'");
    await run();
    expect(skills()).toEqual({});
    expect(on1()).toEqual(["bot-1"]);
    db.exec("UPDATE bots SET works_on = NULL WHERE id = 'bot-2'");
    expect(on1()).toEqual(["bot-1", "bot-2"]);
    await run();
    expect(skills()).toEqual(copy("One."));
  });

  it("#4321: in an app from before, Save changes that bot's copy alone, Remove switches the skill off for that bot, and Restore puts an unchanged copy back on and a changed one back as the bot's own", async () => {
    const at = setUp();
    await at.run();
    const { value } = at.fromApp("bot.skill.remove", { name: "tide" }) as {
      value: { archived: string };
    };
    expect([at.skills(), at.archived(), at.on1()]).toEqual([{}, {}, ["bot-1"]]);
    for (const place of PLACES) expect(tree(join(at.folder(), place))).toEqual({});
    at.edit("Two.");
    expect(at.fromApp("bot.skill.undo", value)).toEqual({ value: { name: "tide" } });
    expect([at.skills(), at.on1()]).toEqual([copy("Two."), ["bot-1", "bot-2"]]);
    expect(at.fromApp("bot.skill.undo", value)).toEqual({ refused: NO_REMOVED_SKILL });

    const { hash } = readBotFile(join(at.home, "bots"), "bot-2", "skills/tide/SKILL.md");
    const save = { name: "skills/tide/SKILL.md", text: "Mine.\n", hash };
    valueOf(at.fromApp("bot.file.write", save));
    at.edit("Three.");
    await at.run();
    await at.run("bot-1");
    expect(at.skills()["tide/SKILL.md"]).toBe("Mine.\n");
    expect(at.skills("bot-1")).toEqual(copy("Three."));
    const changed = valueOf(at.fromApp("bot.skill.remove", { name: "tide" }));
    expect(at.on1()).toEqual(["bot-1"]);
    expect(at.archived()[`${changed.archived}/SKILL.md`]).toBe("Mine.\n");
    valueOf(at.fromApp("bot.skill.undo", changed));
    // The bot's own from here on: off for it, and nothing touches it.
    expect(at.on1()).toEqual(["bot-1"]);
    await at.run();
    expect(at.skills()["tide/SKILL.md"]).toBe("Mine.\n");
    expect(at.row(at.tide.id)).toBeUndefined();
  });

  it("#4321: a skill shared again from a bot that still has the deleted one: its folder is the new one's, with what is changed in it, its Remove and its Undo", async () => {
    const at = setUp();
    valueOf(at.call("library.delete", { skillId: at.tide.id }));
    const share = { botId: "bot-1", name: "tide", botIds: [] };
    const { skillId } = valueOf(at.call("library.share", share));
    expect(at.row(at.tide.id, "bot-1")).toBeUndefined();
    at.put("skills/tide/SKILL.md", "Mine.\n", 0o644, "bot-1");
    await at.run("bot-1");
    expect(at.skills("bot-1")["tide/SKILL.md"]).toBe("Mine.\n");
    expect(at.archived("bot-1")).toEqual({});
    const bot = { botId: "bot-1" };
    const removed = valueOf(at.fromApp("bot.skill.remove", { ...bot, name: "tide" }));
    expect(at.on(skillId!)).toEqual([]);
    await at.run("bot-1");
    expect(at.skills("bot-1")).toEqual({});
    valueOf(at.fromApp("bot.skill.undo", { ...bot, ...removed }));
    expect(at.skills("bot-1")["tide/SKILL.md"]).toBe("Mine.\n");
  });

  it("#4321: a folder with the current version, beside a row that names an older one, is up to date and stays so", async () => {
    const at = setUp();
    await at.run();
    const older = at.tide.version;
    at.edit("Two.");
    await at.run();
    // As after a record put back from a copy made before the edit reached the bot.
    at.db.prepare("UPDATE library_copies SET version_id = ? WHERE bot_id = 'bot-2'").run(older);
    await at.run();
    expect(at.row(at.tide.id)).toMatchObject({ version_id: at.tide.version, ran_changed: 0 });
    at.edit("Three.");
    await at.run();
    expect(at.skills()).toEqual(copy("Three."));
    expect(at.archived()).toEqual({});
  });

  it("#4321: Undo of a skill the bot made, shared since, archives it and switches it off for that bot alone", async () => {
    const at = setUp();
    const taskId = taskIdOf(createTask(at.record));
    const [made] = learnedSkills(new Map(), readSkills(join(at.home, "bots"), "bot-1"));
    const payload = { taskId, turnId: "turn-1", botId: "bot-1", ...made };
    at.record.commit({ id: "learned", kind: "turn.skill.learned", payload, at: 3000 });
    const line = at.record.snapshot(taskId).messages.find((each) => each.line)!.line as unknown;
    const { changeId } = line as { changeId: string };
    valueOf(at.fromApp("bot.skill.undo", { botId: "bot-1", changeId }));
    expect(at.on1()).toEqual(["bot-2"]);
    await at.run("bot-1");
    expect(at.skills("bot-1")).toEqual({});
    expect(Object.values(at.archived("bot-1"))).toEqual(Object.values(copy("One.")));
  });

  it("#4321: Restore never takes the place of a skill the bot has under that name by then, nor brings back a deleted one", async () => {
    const at = setUp();
    await at.run();
    const removed = valueOf(at.fromApp("bot.skill.remove", { name: "tide" }));
    at.put("skills/Tide/SKILL.md", "Mine.\n");
    expect(at.fromApp("bot.skill.undo", removed)).toEqual({ refused: skillBackTaken("tide") });
    expect(at.on1()).toEqual(["bot-1"]);
    rmSync(join(at.folder(), "skills/Tide"), { recursive: true });
    valueOf(at.call("library.delete", { skillId: at.tide.id }));
    expect(at.fromApp("bot.skill.undo", removed)).toEqual({ refused: NO_REMOVED_SKILL });
  });

  it("#4321: a skill of the bot's own under the shared one's name, in any case and either kind of folder, stays as it is, and the shared one comes once it goes", async () => {
    for (const own of ["skills/tide", "skills/Tide", ...PLACES.map((place) => `${place}/tide`)]) {
      const at = setUp();
      at.put(`${own}/SKILL.md`, "Mine.\n");
      await at.run();
      expect(readFileSync(join(at.folder(), own, "SKILL.md"), "utf8"), own).toBe("Mine.\n");
      expect(at.skills()["tide/scripts/read.sh"], own).toBeUndefined();
      expect(at.why(at.tide.id), own).toBe(libraryCopyTaken("tide"));
      // Off again, the bot's own is no copy: it stays.
      at.off();
      await at.run();
      expect(existsSync(join(at.folder(), own, "SKILL.md")), own).toBe(true);
      expect(at.why(at.tide.id), own).toBeUndefined();
      rmSync(join(at.folder(), own), { recursive: true });
      valueOf(at.call("library.switch", { skillId: at.tide.id, botId: "bot-2", on: true }));
      await at.run();
      expect(at.skills(), own).toEqual(copy("One."));
    }
  });

  it("#4321: a link in a copy's place, in it or in place of the skills folder is never followed or written through", async () => {
    const outside = tempDir("library-outside-");
    writeFileSync(join(outside, "SKILL.md"), "Outside.\n");
    const links: Record<string, string> = {
      "the skill": "skills/tide",
      "a file": "skills/tide/SKILL.md",
      "the skills folder": "skills",
    };
    for (const [what, path] of Object.entries(links)) {
      const at = setUp();
      await at.run();
      rmSync(join(at.folder(), path), { recursive: true });
      symlinkSync(what === "a file" ? join(outside, "SKILL.md") : outside, join(at.folder(), path));
      for (const change of [() => at.edit("Two."), at.off]) {
        change();
        await at.run();
        expect(tree(outside), what).toEqual({ "SKILL.md": "Outside.\n" });
      }
      if (what === "the skills folder") {
        expect(at.why(at.tide.id)).toBe(LIBRARY_COPY_UNWRITABLE);
        expect(lstatSync(join(at.folder(), path)).isSymbolicLink()).toBe(true);
      } else expect(Object.values(at.archived()), what).toContain("link");
    }
  });

  it("#4321: a skill with a file name this computer can't keep, a device's or one too long, isn't copied, and the old copy stays", async () => {
    for (const name of ["aux.txt", `${"n".repeat(300)}.txt`]) {
      const at = setUp();
      await at.run();
      at.edit("Two.");
      at.db
        .prepare("UPDATE library_files SET path = ? WHERE version_id = ? AND path LIKE '%.sh'")
        .run(name, at.tide.version);
      await at.run();
      expect(at.skills()).toEqual(copy("One."));
      expect(at.why(at.tide.id)).toBe(LIBRARY_COPY_NAME);
      expect(readdirSync(join(at.folder(), "skills"))).toEqual(["tide"]);
    }
  });

  it("#4321: an engine that closes between two copies stops there, and the next one's run finishes", async () => {
    for (const recordToo of [false, true]) {
      const at = setUp();
      const moon = { name: "moon", description: "x", text: "Up.", botIds: ["bot-2"] };
      valueOf(at.call("library.share", moon));
      const placing = at.library.copies.place("bot-2", "turn-1", false);
      await Promise.resolve().then(() => at.library.close());
      if (recordToo) at.record.close();
      await placing;
      expect(Object.keys(at.skills()).length).toBeLessThan(3);
      const next = open(at.home);
      await next.run();
      expect(next.skills()).toEqual({ ...copy("One."), "moon/SKILL.md": expect.any(String) });
    }
  });

  it("#4321: a bot nothing is shared with is given nothing and waits for nothing, and a bot deleted for good leaves no word behind", async () => {
    const at = setUp();
    at.put("skills/tide/SKILL.md", "Mine.\n");
    await at.run();
    expect(at.why(at.tide.id)).toBeTypeOf("string");
    at.db.exec("DELETE FROM library_switches; DELETE FROM library_copies;");
    rmSync(join(at.folder(), "skills"), { recursive: true });
    const before = readdirSync(at.folder(), { recursive: true });
    expect(at.library.copies.place("bot-2", "turn-1", false)).toBeUndefined();
    expect(readdirSync(at.folder(), { recursive: true })).toEqual(before);
    forgetLibraryBot(at.db, "bot-2");
    expect(at.why(at.tide.id)).toBeUndefined();
  });
});

describe("a bot's own skill of a shared one's name", () => {
  it("#4321: switching on, or sharing, is refused with the bots that have one, wherever it is kept and alike or not, and changes nothing", async () => {
    for (const own of ["skills/tide", "skills/Tide", ...PLACES.map((place) => `${place}/tide`)]) {
      for (const text of ["Mine.\n", main("One.")]) {
        const at = setUp();
        at.off();
        await at.run();
        at.put(`${own}/SKILL.md`, text);
        if (text !== "Mine.\n") at.put(`${own}/scripts/read.sh`, "echo tide\n", 0o755);
        linkBotSkills(join(at.home, "bots"), "bot-2");
        const refused = { refused: libraryOwnSkill(["Two"], "tide"), kind: "own-skill" };
        const on = { skillId: at.tide.id, botId: "bot-2", on: true };
        expect(at.call("library.switch", on), own).toEqual({ ...refused, botIds: ["bot-2"] });
        expect(at.on(at.tide.id), own).toEqual(["bot-1"]);
        valueOf(at.call("library.delete", { skillId: at.tide.id }));
        const share = { botId: "bot-1", name: "tide", botIds: ["bot-2"] };
        expect(at.call("library.share", share), own).toEqual({ ...refused, botIds: ["bot-2"] });
        expect((await at.library.readers["library.skills"]({})) as Answer).toEqual({
          value: { skills: [] },
        });
        await at.run();
        expect(readFileSync(join(at.folder(), own, "SKILL.md"), "utf8"), own).toBe(text);
        expect(at.archived(), own).toEqual({});
        // Once it is gone, nothing is in the way.
        rmSync(join(at.folder(), own), { recursive: true });
        expect(at.call("library.share", share), own).toHaveProperty("value");
      }
    }
  });

  it("#4321: the question names every bot that has one", () => {
    const rule = "own skill named tide. A bot can have only one skill of that name.";
    expect(libraryOwnSkill(["Wren"], "tide")).toBe(`Wren already has its ${rule}`);
    expect(libraryOwnSkill(["Wren", "Otto"], "tide")).toBe(
      `Wren and Otto already have their ${rule}`,
    );
    expect(libraryOwnSkill(["Wren", "Otto", "Pip"], "tide")).toBe(
      `Wren, Otto and Pip already have their ${rule}`,
    );
  });

  it("#4321: an old shared copy the bot still has is no skill of its own: after delete and new, and after a rename, nothing is asked", async () => {
    for (const how of ["delete", "rename"] as const) {
      const at = setUp();
      await at.run();
      if (how === "delete") valueOf(at.call("library.delete", { skillId: at.tide.id }));
      else at.rename("boat");
      const fresh = { name: "tide", description: "Another.", text: "New.", botIds: ["bot-2"] };
      expect(at.call("library.share", fresh), how).toHaveProperty("value");
      await at.run();
      expect(at.skills()["tide/SKILL.md"], how).toContain("New.");
    }
  });
});

describe("what an app is told of each bot and the shared skills", () => {
  it("#4321: a skill is on from the bot's next run until its folder has the current version, and a copy not yet taken out is still listed, off", async () => {
    const at = setUp();
    const two = async () => (await at.stands(at.tide.id)).find((each) => each.botId === "bot-2");
    expect(await two()).toEqual({ botId: "bot-2", on: true, current: false, changed: false });
    await at.run();
    expect(await two()).toMatchObject({ on: true, current: true });
    at.edit("Two.");
    expect(await two()).toMatchObject({ on: true, current: false });
    await at.run();
    at.off();
    expect(await two()).toEqual({ botId: "bot-2", on: false, current: true, changed: false });
    // Off, its copy is still no skill of the bot's own.
    expect(await at.owns()).toEqual([]);
    await at.run();
    expect(await two()).toBeUndefined();
  });

  it("#4321: past what one read looks at, whether a copy was changed isn't known, and the next read goes on from there", async () => {
    const at = setUp();
    await at.run();
    const room = at.library.copies.lookRoom();
    room.read.files = 0;
    const has = { id: at.tide.version, name: "tide", hash: "x" };
    expect(at.library.copies.isChanged("bot-2", { has, placing: null }, room)).toBeNull();
    // Looked at once, it is known again from its listing alone, until a file of it changes.
    expect((await at.stands(at.tide.id))[1]).toMatchObject({ changed: false });
    const known = {
      ...has,
      hash: String(at.db.prepare("SELECT hash FROM library_versions").get()!.hash),
    };
    expect(at.library.copies.isChanged("bot-2", { has: known, placing: null }, room)).toBe(false);
    at.put("skills/tide/scripts/read.sh", "echo another\n", 0o755);
    expect(at.library.copies.isChanged("bot-2", { has: known, placing: null }, room)).toBeNull();
    expect((await at.stands(at.tide.id))[1]).toMatchObject({ changed: true });
  });

  it("#4321: the bots' own skills come in one read, with where each is and what it's for, for one bot if asked, and none of a bot on another computer", async () => {
    const at = setUp();
    at.put("skills/moon/SKILL.md", main("Up.", "moon"), 0o644, "bot-1");
    at.put(`${PLACES[0]}/sun/SKILL.md`, "Shines.\n");
    mkdirSync(join(at.folder(), "skills/empty"), { recursive: true });
    // No skills: a loose file, and a link to one.
    writeFileSync(join(at.folder(), "skills/README.md"), "Read me.\n");
    symlinkSync(join(at.folder("bot-1"), "skills/moon"), join(at.folder(), "skills/moon"));
    const hash = expect.stringMatching(/^[0-9a-f]{64}$/);
    const moon = { botId: "bot-1", name: "moon", editable: true, hash };
    const sun = { botId: "bot-2", name: "sun", editable: false, description: "", hash };
    expect(await at.owns()).toEqual([expect.objectContaining(moon), sun]);
    expect((await at.owns())[0]!.description).not.toBe("");
    expect(await at.owns({ botId: "bot-2" })).toEqual([sun]);
    expect(await at.library.readers["library.own"]({ botId: "bot-9" })).toEqual({
      refused: "No such bot.",
    });
    at.db.exec("UPDATE bots SET works_on = 'there' WHERE id = 'bot-2'");
    expect((await at.owns()).map((each) => each.botId)).toEqual(["bot-1"]);
    expect((await at.stands(at.tide.id)).map((each) => each.botId)).toEqual(["bot-1"]);
  });

  it("#4321: a run that starts while the skills are read gives no false word of a change, nor a copy as the bot's own", async () => {
    for (const kind of ["library.skills", "library.own"] as const) {
      const at = setUp();
      await at.run();
      at.edit("Two.");
      at.put("skills/a/SKILL.md", "First.\n");
      at.put("skills/b/SKILL.md", "Second.\n");
      const reading = at.library.readers[kind]({});
      await at.run();
      const { skills } = valueOf<{ skills: { name: string; bots?: SkillStanding[] }[] }>(
        await reading,
      );
      if (kind === "library.own") expect(skills.map(({ name }) => name)).toEqual(["a", "b"]);
      else expect(skills[0]!.bots!.map(({ changed }) => changed)).toEqual([false, false]);
    }
  });
});

const DONE: ScriptStep[] = [{ type: "say", pieces: ["Done"] }];
let ids = 0;

/** A whole engine on the scripted agent; `seen` is what the bot's skill said as each session opened. */
async function engineAt(home: string) {
  const seen: (string | undefined)[] = [];
  const as = { opens: async () => {}, during: () => {} };
  const agent = new ScriptedAgent({
    turns: Array.from({ length: 12 }, () => [{ type: "pause", ms: 1 }, ...DONE] as ScriptStep[]),
    capabilities: { canResumeAfterRestart: true },
    clock: { sleep: async () => as.during() },
  });
  const adapter: AgentAdapter = {
    kind: "scripted",
    capabilities: () => agent.capabilities(),
    async openSession(input) {
      const file = join(input.cwd, ".claude/skills/tide/SKILL.md");
      seen.push(existsSync(file) ? /\n\n(.*)\n$/.exec(readFileSync(file, "utf8"))?.[1] : undefined);
      await as.opens();
      return agent.openSession(input);
    },
  };
  const engine = await startEngine({
    ...{ home, ownerSecret: SECRET, agents: new Map([["claude", adapter]]), env: {} },
  });
  let ended: Promise<void> | undefined;
  const close = () => (ended ??= engine.close());
  onTestFinished(close);
  const peer: Peer = await owner(engine.port);
  const ask = async (t: "command" | "call" | "read", kind: string, payload: Frame) => {
    const id = `c-${++ids}`;
    peer.send({ t, id, kind, payload });
    for (;;) {
      const frame = await peer.next();
      if ((frame.t !== "result" && frame.t !== "answer") || frame.id !== id) continue;
      expect(frame, JSON.stringify(frame)).toMatchObject({ ok: true });
      return frame;
    }
  };
  const made = async (kind: string, payload: Frame) =>
    ((await ask("command", kind, payload)).made as string[])[0]!;
  const shown = async (taskId: string) => {
    peer.send({ t: "follow", stream: "task", taskId });
    for (;;) {
      const frame = await peer.next();
      if (frame.t !== "task.snapshot" || frame.taskId !== taskId) continue;
      peer.send({ t: "unfollow", stream: "task", taskId });
      return frame as Frame & { turns: Frame[]; messages: Frame[] };
    }
  };
  const statuses = async (taskId: string, wanted: string[]) =>
    vi.waitFor(
      async () => expect((await shown(taskId)).turns.map((turn) => turn.status)).toEqual(wanted),
      5000,
    );
  const call = async (kind: string, payload: Frame) =>
    (await ask("call", kind, payload)).value as Record<string, string>;
  return { agent, seen, as, close, ask, made, shown, statuses, call };
}

const newBot = { name: "Ada", job: "Plans.", agent: "claude" };
const tideFor = (botIds: string[], text = "One.") => ({
  ...{ name: "tide", description: "Reads the tide table.", text, botIds },
});

describe("shared skills and the runs of a bot", () => {
  it("#4321: every way a run starts has the skill as it is then: a new bot's first message, a routine, one put back by a restart, and a bot back from the trash", async () => {
    const home = join(tempDir("library-runs-"), "home");
    const first = await engineAt(home);
    const botId = await first.made("bot.create", newBot);
    const taskId = await first.made("task.create", { botId, title: "Chores" });
    let { skillId, versionId } = await first.call("library.share", tideFor([botId]));
    const edit = async (at: typeof first, text: string) => {
      ({ versionId } = await at.call("library.edit", { skillId, versionId, text: main(text) }));
    };
    await first.ask("command", "message.send", { taskId, text: "Go" });
    await first.statuses(taskId, ["finished"]);
    await edit(first, "Two.");
    const checkInId = await first.made("checkin.create", {
      ...{ botId, name: "Morning", text: "Look." },
      schedule: { kind: "every", ms: 3_600_000, anchor: 0 },
    });
    await first.ask("command", "checkin.run", { checkInId });
    await vi.waitFor(() => expect(first.seen).toEqual(["One.", "Two."]), 5000);
    // Closed as its session opens, before its input went: the restart runs it again.
    let opening = () => {};
    const opened = new Promise<void>((resolve) => (opening = resolve));
    let letGo = () => {};
    first.as.opens = () => (opening(), new Promise((resolve) => (letGo = resolve)));
    await edit(first, "Three.");
    const other = await first.made("task.create", { botId, title: "More" });
    await vi.waitFor(async () => {
      const read = await first.ask("read", "checkin.runs", { checkInId });
      expect(JSON.stringify(read.value)).toContain('"state":"done"');
    }, 5000);
    await first.ask("command", "message.send", { taskId: other, text: "Go" });
    await opened;
    await edit(first, "Four.");
    const closed = first.close();
    letGo();
    await closed;
    const second = await engineAt(home);
    await second.statuses(other, ["finished"]);
    expect([first.seen.at(-1), second.seen]).toEqual(["Three.", ["Four."]]);
    await second.ask("command", "bot.remove", { botId });
    await edit(second, "Five.");
    await vi.waitFor(() => second.ask("command", "bot.restore", { botId }), 5000);
    await vi.waitFor(() => second.ask("command", "message.send", { taskId: other, text: "Go" }));
    await second.statuses(other, ["finished", "finished"]);
    expect(second.seen).toEqual(["Four.", "Five."]);
  });

  it("#4321: a run tried again after its usage limit has the skill as it is then", async () => {
    const at = setUp();
    const { record, library, folder } = at;
    const resets = 1_000_000_000_000;
    const failure = { kind: "usage_limit", resetsAt: new Date(resets).toISOString() } as const;
    const agent = new ScriptedAgent({
      turns: [[{ type: "end", outcome: "failed", failure }], DONE],
    });
    const clock = manualClock();
    const runner = createTurnRunner({
      ...{ record, clock, agents: new Map([["codex", agent]]), live: new Live() },
      resolveBot: async () => ({ folder: folder("bot-1"), agent: "codex", instructions: "" }),
      skills: { link: () => [], place: library.copies.place },
    });
    onTestFinished(() => runner.close());
    const worker = record.startWorker({ handlers: runner.handlers, now: () => resets });
    onTestFinished(() => worker.stop());
    const taskId = taskIdOf(createTask(record));
    const ends = (wanted: string[]) =>
      vi.waitFor(() =>
        expect(record.snapshot(taskId).turns.map((turn) => turn.status)).toEqual(wanted),
      );
    sendMessage(record, taskId, "m-1");
    await ends(["failed"]);
    expect(at.skills("bot-1")).toEqual(copy("One."));
    at.edit("Two.");
    const turnId = record.snapshot(taskId).turns[0]!.id;
    for (const [kind, when] of [
      ["turn.retry.schedule", 3000],
      ["turn.retry", resets],
    ] as const) {
      const { receipt } = record.commit({ id: kind, kind, payload: { turnId }, at: when });
      expect(receipt.error).toBeNull();
    }
    await ends(["failed", "finished"]);
    expect(at.skills("bot-1")).toEqual(copy("Two."));
  });

  it("#4321: a skill put, updated or taken out is nothing the bot learned; what the bot changes in its copy is, with Undo, and Undo makes it the shared one's again", async () => {
    const home = join(tempDir("library-learned-"), "home");
    const at = await engineAt(home);
    const botId = await at.made("bot.create", newBot);
    const taskId = await at.made("task.create", { botId, title: "Chores" });
    let sent = 0;
    const run = async () => {
      await at.ask("command", "message.send", { taskId, text: "Go" });
      await at.statuses(taskId, Array(++sent).fill("finished"));
    };
    const lines = async () =>
      (await at.shown(taskId)).messages.flatMap((each) => (each.line ? [each.line as Frame] : []));
    const { skillId, versionId } = await at.call("library.share", tideFor([botId]));
    await run();
    const edited = { skillId: skillId!, versionId: versionId!, text: main("Two.") };
    await at.call("library.edit", edited);
    await run();
    expect(await lines()).toEqual([]);
    const file = join(home, "bots", botId, ".agents/skills/tide/SKILL.md");
    at.as.during = () => writeFileSync(file, main("Mine."));
    await run();
    at.as.during = () => {};
    const [line] = await lines();
    expect(line).toMatchObject({ kind: "skill-learned", name: "tide", change: "changed" });
    await at.call("bot.skill.undo", { botId, changeId: line!.changeId as string });
    expect(readFileSync(file, "utf8")).toBe(main("Two."));
    await at.call("library.delete", { skillId: skillId! });
    await run();
    expect(statSync(file, { throwIfNoEntry: false })).toBeUndefined();
    expect(await lines()).toHaveLength(1);
    await at.close();
    const db = new DatabaseSync(join(home, "record.sqlite"));
    onTestFinished(() => db.close());
    expect(db.prepare("SELECT change FROM skill_changes").all()).toEqual([{ change: "changed" }]);
  });

  it("#4321: two tasks of one bot at once: the second starts with what is there, and the first's skill doesn't change under it", async () => {
    const home = join(tempDir("library-two-"), "home");
    const at = await engineAt(home);
    const botId = await at.made("bot.create", newBot);
    const [one, two] = [
      await at.made("task.create", { botId, title: "One" }),
      await at.made("task.create", { botId, title: "Two" }),
    ];
    const { skillId, versionId } = await at.call("library.share", tideFor([botId]));
    let letGo = () => {};
    const held = new Promise<void>((resolve) => (letGo = resolve));
    at.as.opens = () => held;
    await at.ask("command", "message.send", { taskId: one, text: "Go" });
    await vi.waitFor(() => expect(at.seen).toEqual(["One."]), 5000);
    await at.call("library.edit", { skillId: skillId!, versionId: versionId!, text: main("Two.") });
    await at.ask("command", "message.send", { taskId: two, text: "Go" });
    await vi.waitFor(() => expect(at.seen).toEqual(["One.", "One."]), 5000);
    letGo();
    for (const taskId of [one, two]) await at.statuses(taskId, ["finished"]);
    await at.ask("command", "message.send", { taskId: two, text: "Go" });
    await at.statuses(two, ["finished", "finished"]);
    expect(at.seen.at(-1)).toBe("Two.");
    for (const taskId of [one, two])
      expect((await at.shown(taskId)).messages.some((m) => m.line)).toBe(false);
  });
});

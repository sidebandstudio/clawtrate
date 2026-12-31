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
  readlinkSync,
  renameSync,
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
import type * as Junctions from "../src/bots/junctions.ts";
import { createBot, linkBotSkills, readBotFile, removeBot, restoreBot } from "../src/bots/index.ts";
import { learnedSkills, readSkills } from "../src/bots/learned.ts";
import { NO_REMOVED_SKILL, skillBackTaken } from "../src/bots/skill-edits.ts";
import * as skills from "../src/bots/skills.ts";
import { botCallers, botEffectHandlers, botReaders } from "../src/bots/work.ts";
import { createTurnRunner, Live, startEngine } from "../src/index.ts";
import {
  LIBRARY_COPY_CHANGING,
  LIBRARY_COPY_DISK_FULL,
  LIBRARY_COPY_LATER,
  LIBRARY_COPY_MISSING,
  LIBRARY_COPY_NAME,
  LIBRARY_COPY_UNWRITABLE,
  LIBRARY_PLACE_MAX_MS,
  LIBRARY_COPY_TAKEN,
  libraryBackUnchecked,
  libraryCopyBlocked,
  libraryCopyUnchecked,
  libraryOnUnchecked,
  libraryOwnUnchecked,
  libraryOwnCopy,
  libraryOwnShared,
  libraryOwnWaits,
  inShort,
  LIBRARY_OWN_KEPT,
  LIBRARY_OWN_NEXT_RUN,
  type OwnSkill,
  type OwnWaiting,
} from "../src/library/copies.ts";
import { forgetLibraryBot, libraryLeftKey, libraryOwnKey } from "../src/library/forget.ts";
import {
  createLibrary,
  LIBRARY_COPY_AS_GIVEN,
  LIBRARY_COPY_CHANGED,
  libraryNoOwnSkill,
  libraryOwnSkill,
  type SkillStanding,
} from "../src/library/library.ts";
import type * as SharedLink from "../src/library/shared-link.ts";
import {
  LIBRARY_COPY_GONE,
  LIBRARY_KEEP_MS,
  LIBRARY_NOTHING_TO_UNDO,
  LIBRARY_SHARE_CHANGED,
  LIBRARY_STALE,
} from "../src/library/rows.ts";
import { createFileStore } from "../src/tools/files.ts";
import { createTask, sendMessage, taskIdOf, testRecord } from "./helpers.ts";
import { manualClock, owner, SECRET, type Frame, type Peer } from "./socket.ts";

/** Called before each change the engine makes to the disk, when a test says so. */
const disk = vi.hoisted(() => ({
  before: undefined as ((what: string, path: string, to?: string) => void) | undefined,
  /** Called once a rename is done, so before the record says so. */
  renamed: undefined as (() => void) | undefined,
  /** Called before each check of a link that stands where one of the bot's own did. */
  looking: undefined as ((path: string) => void) | undefined,
  /** A link that can't be read, and an entry whose volume gives it these ids. */
  unread: undefined as string | undefined,
  ids: undefined as { path: string; dev?: bigint; ino?: bigint } | undefined,
  /** A folder that can't be listed, or one whose entries can't be looked at, or both. */
  shut: undefined as { path: string; what: "readdirSync" | "lstatSync" | "both" } | undefined,
  /** A name a folder's listing still has, though nothing is there any more. */
  stale: undefined as { path: string; name: string } | undefined,
  /** The folder in which each call that goes through a link is kept, and those calls. */
  through: undefined as { root: string; calls: string[] } | undefined,
}));
vi.mock("node:fs", async (original) => {
  const real = await original<typeof fs>();
  const watched = (what: "renameSync" | "rmSync" | "mkdirSync" | "openSync" | "unlinkSync") =>
    ((...args: [string, string]) => {
      for (const path of what === "renameSync" ? args : [args[0]]) reaching(what, path);
      disk.before?.(what, String(args[0]), String(args[1]));
      const done = (real[what] as (...args: unknown[]) => unknown)(...args);
      if (what === "renameSync") disk.renamed?.();
      return done;
    }) as never;
  /** Whether the path in `root`, or a folder on its way, is a link: these calls go through it. */
  const isLinked = (root: string, path: string): boolean =>
    path.startsWith(`${root}/`) &&
    (real.lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() === true ||
      isLinked(root, join(path, "..")));
  /** These calls take a link itself, so only one on the way to it counts. */
  const reaching = (what: string, path: string) => {
    const { through } = disk;
    if (through && isLinked(through.root, join(String(path), "..")))
      through.calls.push(`${what} ${path}`);
  };
  const refusing = (what: string, path: string) => {
    if (path === disk.shut?.path && ["both", what].includes(disk.shut.what))
      throw Object.assign(new Error("Not allowed."), { code: "EACCES" });
  };
  const following = (what: "statSync" | "existsSync" | "readdirSync") =>
    ((...args: [string]) => {
      refusing(what, String(args[0]));
      const { through } = disk;
      if (through && isLinked(through.root, String(args[0])))
        through.calls.push(`${what} ${args[0]}`);
      const found = (real[what] as (...args: unknown[]) => unknown)(...args);
      if (what !== "readdirSync" || args[0] !== disk.stale?.path) return found;
      return [...(found as string[]), disk.stale.name];
    }) as never;
  return {
    ...real,
    renameSync: watched("renameSync"),
    rmSync: watched("rmSync"),
    mkdirSync: watched("mkdirSync"),
    openSync: watched("openSync"),
    unlinkSync: watched("unlinkSync"),
    // As on Windows, where a junction is a folder to this call.
    rmdirSync: ((path: string) => {
      disk.before?.("rmdirSync", String(path));
      if (real.lstatSync(path).isSymbolicLink()) real.unlinkSync(path);
      else real.rmdirSync(path);
    }) as never,
    statSync: following("statSync"),
    existsSync: following("existsSync"),
    readdirSync: following("readdirSync"),
    readlinkSync: ((path: string) => {
      reaching("readlinkSync", path);
      if (path === disk.unread) throw new Error("Not now.");
      return real.readlinkSync(path);
    }) as never,
    lstatSync: ((path: string, how?: { bigint?: boolean }) => {
      reaching("lstatSync", path);
      refusing("lstatSync", join(path, ".."));
      const entry = real.lstatSync(path, how as never);
      if (path === disk.ids?.path && how?.bigint) Object.assign(entry, disk.ids);
      return entry;
    }) as never,
  };
});

vi.mock("../src/library/shared-link.ts", async (original) => {
  const real = await original<typeof SharedLink>();
  const linkTo: typeof real.linkTo = (path, to) => {
    disk.looking?.(path);
    return real.linkTo(path, to);
  };
  return { ...real, linkTo };
});

/** Windows PowerShell makes the junctions there: here each is a link to the same whole path. */
vi.mock("../src/bots/junctions.ts", async (original) => ({
  ...(await original<typeof Junctions>()),
  makeJunctions: (async (bot, _id, places) =>
    places.map(({ parts, links }) => {
      for (const { from, name } of links) {
        symlinkSync(join(bot, from.replace("\\", "/"), name), join(bot, ...parts, name));
      }
      return { made: links.map(({ name }) => name), taken: [], stopped: false };
    })) satisfies typeof Junctions.makeJunctions,
}));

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
    await linkBotSkills(botsRoot, botId);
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
      const skill = db.prepare("SELECT version_id FROM library_skills WHERE id = ?").get(skillId)!;
      return (
        row && (JSON.parse(String(row.value)) as Record<string, string>)[`${skill.version_id}`]
      );
    },
    /** How the skill stands with each bot, as the list says it. */
    stands: async (skillId: string, payload: Record<string, unknown> = {}) => {
      const answer = await library.readers["library.skills"](payload);
      const { skills } = valueOf<{ skills: { id: string; bots: SkillStanding[] }[] }>(answer);
      return skills.find((skill) => skill.id === skillId)!.bots;
    },
    /** The bots' own skills, as `bot/name`. */
    owns: async (payload: Record<string, unknown> = {}) => {
      const answer = await library.readers["library.own"](payload);
      return valueOf<{ skills: OwnSkill[] }>(answer).skills;
    },
    /** The bot's own skills said to wait in its archive, on `system`. */
    waits: async (system = "win32") => {
      vi.stubGlobal("process", Object.create(process, { platform: { value: system } }));
      try {
        // Asked by a person who may change the bot: anyone else isn't told where.
        const caller = { from: { deviceId: "d1", allowed: "manage" } } as never;
        const answer = await library.readers["library.own"]({ botId: "bot-2" }, undefined, caller);
        return valueOf<{ waiting?: OwnWaiting[] }>(answer).waiting;
      } finally {
        vi.unstubAllGlobals();
      }
    },
    on: (skillId: string) =>
      valueOf<{ on: string[] }>(library.readers["library.skill"]!({ skillId }) as Answer).on,
  };
}

/** A junction to `target` at `path`, in place of the link there, as Windows reads one: the whole path. */
function junction(target: string, path: string) {
  rmSync(path, { force: true });
  symlinkSync(target, path, "junction");
}
/** A skill in a folder that isn't the bot's. */
function otherSkill() {
  const folder = tempDir("other-skill-");
  writeFileSync(join(folder, "SKILL.md"), "Other.\n");
  return folder;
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
    createBot(join(home, "bots"), { id, name: id, agent: "codex", at: 0 });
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

/** The bot `botId` duplicated as Duplicate does, ready under the name's id. */
async function duplicate({ record, home }: ReturnType<typeof setUp>, botId: string) {
  const worker = record.startWorker({ handlers: botEffectHandlers(record, join(home, "bots")) });
  record.commit({
    ...{ id: "dup", kind: "bot.duplicate", payload: { botId, name: "Copy" }, at: 1000 },
    from: { allowed: "owner", owner: true },
  });
  await worker.drain();
  expect(record.view((state) => state.bot("copy")?.status)).toBe("ready");
  return "copy";
}

const copy = (text: string, name = "tide") => ({
  [`${name}/SKILL.md`]: main(text, name),
  [`${name}/scripts/read.sh`]: "runs:echo tide\n",
});

/**
 * The home as it is before each change `bot-2`'s next run makes to the disk, after each rename and
 * after the last: a rename's stop comes before its record is written.
 */
async function stopsOf(at: { home: string; library: ReturnType<typeof createLibrary> }) {
  const stops: string[] = [];
  const snap = () => {
    const watching = { ...disk };
    disk.before = disk.renamed = undefined;
    const to = tempDir("library-stop-");
    cpSync(at.home, to, { recursive: true, verbatimSymlinks: true });
    stops.push(to);
    Object.assign(disk, watching);
  };
  onTestFinished(() => void (disk.before = disk.renamed = undefined));
  disk.renamed = snap;
  // Before each change; a look at a stored file changes nothing.
  disk.before = (what, path) => {
    if (what !== "openSync" || path.endsWith("skills") || path.endsWith(".sh")) snap();
  };
  await at.library.copies.place("bot-2", "turn-stopped", false);
  disk.before = disk.renamed = undefined;
  snap();
  return stops;
}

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

  it("#4321: on for two bots both have it, an edit reaches both at their next run, off for one leaves the other's, and deleted it leaves both", async () => {
    const { run, skills, edit, off, call, tide } = setUp();
    const both = async () => {
      for (const botId of ["bot-1", "bot-2"]) await run(botId);
      return [skills("bot-1"), skills("bot-2")];
    };
    expect(await both()).toEqual([copy("One."), copy("One.")]);
    edit("Two.");
    expect(await both()).toEqual([copy("Two."), copy("Two.")]);
    off();
    expect(await both()).toEqual([copy("Two."), {}]);
    // The one it is still on for goes on getting its edits.
    edit("Three.");
    expect(await both()).toEqual([copy("Three."), {}]);
    valueOf(call("library.switch", { skillId: tide.id, botId: "bot-2", on: true }));
    expect(await both()).toEqual([copy("Three."), copy("Three.")]);
    valueOf(call("library.delete", { skillId: tide.id }));
    expect(await both()).toEqual([{}, {}]);
  });

  it("#8904: a duplicated bot shares what its source shares: an edit reaches it, and off for it leaves its source's", async () => {
    const at = setUp();
    await at.run();
    const id = await duplicate(at, "bot-2");
    expect(at.on1()).toContain(id);
    expect(at.skills(id)).toEqual(copy("One."));
    at.edit("Two.");
    for (const botId of ["bot-2", id]) await at.run(botId);
    expect([at.skills("bot-2"), at.skills(id)]).toEqual([copy("Two."), copy("Two.")]);
    valueOf(at.call("library.switch", { skillId: at.tide.id, botId: id, on: false }));
    for (const botId of ["bot-2", id]) await at.run(botId);
    expect([at.skills("bot-2"), at.skills(id)]).toEqual([copy("Two."), {}]);
  });

  it("#8904: a duplicated bot gets a shared skill its source waits for, and loses one that is off for it", async () => {
    const waits = setUp();
    const early = await duplicate(waits, "bot-2");
    await waits.run(early);
    expect(waits.skills(early)).toEqual(copy("One."));

    const leaves = setUp();
    await leaves.run();
    leaves.off();
    const late = await duplicate(leaves, "bot-2");
    await leaves.run(late);
    expect(leaves.skills(late)).toEqual({});
    expect(leaves.archived(late)).toEqual({});
  });

  it("#8904: the skill's history says who duplicated the bot it is on for", async () => {
    const at = setUp();
    const id = await duplicate(at, "bot-2");
    const read = at.library.readers["library.history"]!({ skillId: at.tide.id }) as Answer;
    const { entries } = valueOf<{ entries: { botId?: string }[] }>(read);
    expect(entries.find((each) => each.botId === id)).toMatchObject({
      ...{ change: "on", owner: true, allowed: "owner" },
    });
  });

  it("#8903: a shared skill that is off for a bot isn't one it has, though its next run has yet to remove it", async () => {
    const at = setUp();
    at.db.prepare("UPDATE bots SET agent = 'claude' WHERE id = 'bot-2'").run();
    await at.run();
    const { "bot.commands": read } = botReaders({
      ...{ record: at.record, botsRoot: join(at.home, "bots") },
    });
    const names = () => {
      const answer = (read as (payload: object) => Answer)({ botId: "bot-2" });
      return valueOf<{ commands: { name: string }[] }>(answer).commands.map(({ name }) => name);
    };
    expect(names()).toEqual(["tide"]);
    const told: (string | null)[] = [];
    onTestFinished(at.record.onFilesChanged((botId) => told.push(botId)));
    at.off();
    expect(names()).toEqual([]);
    expect(at.skills()).toEqual(copy("One."));
    // An app that has read the menu reads it again.
    expect(told).toEqual(["bot-2"]);
  });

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
  // A test for each: every stop copies the whole home and runs again, and all of them in one test
  // passed a test's time on a busy machine.
  for (const [what, change, after, kept] of scenes)
    it(`#4321: stopped after any step, the folder holds the old skill, the new one or none, never half, and the next run finishes it (${what})`, async () => {
      const at = setUp();
      await at.run();
      change(at);
      const old = at.skills();
      const stops = await stopsOf(at);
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
    });

  /** `tide` with six files, two of them in folders of their own, and an edit `bot-2` hasn't got. */
  const large = async (first: boolean) => {
    const at = setUp();
    if (!first) await at.run();
    for (const path of ["a.md", "b.md", "notes/c.md", "notes/more/d.md"]) {
      at.put(`skills/tide/${path}`, `${path}\n`, 0o644, "bot-1");
    }
    const { hash } = valueOf(
      at.library.readers["library.files"]!({ botId: "bot-1", skillId: at.tide.id }) as Answer,
    ) as unknown as { hash: string };
    const ask = { skillId: at.tide.id, versionId: at.tide.version, botId: "bot-1", hash };
    at.tide.version = valueOf(at.call("library.edit", ask)).versionId!;
    return { ...at, old: at.skills(), whole: at.skills("bot-1") };
  };
  /** Runs `then` in the engine's next turn after file `nth` of a new copy began to be written. */
  const afterFile = (nth: number, then: (path: string) => void) => {
    let files = 0;
    onTestFinished(() => (disk.before = undefined));
    disk.before = (what, path) => {
      if (what !== "openSync" || !/\.new-[^/]+\//.test(path) || !/\.(md|sh)$/.test(path)) return;
      // The copy is read back once every file is written.
      if (existsSync(path) || files++ !== nth) return;
      setImmediate(() => then(path));
    };
  };

  it("#4861: other work of the engine goes on between two files of a shared skill", async () => {
    const at = await large(true);
    const seen: Record<string, string>[] = [];
    for (let nth = 0; nth < 6; nth++) {
      const each = await large(true);
      afterFile(nth, (path) => {
        const temp = path.slice(0, path.indexOf("/", path.indexOf(".new-")));
        seen.push(tree(temp));
      });
      await each.run();
      expect(each.skills()).toEqual(each.whole);
    }
    // What was written as the other work ran: a file more each time, and never yet in its place.
    expect(seen.map((files) => Object.keys(files).length)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(Object.keys(at.whole)).toHaveLength(6);
  });

  /** What happens; what `skills/` holds then; and what it holds after the bot's next run. */
  type Happens = (at: Awaited<ReturnType<typeof large>>) => { then: object; next: () => object };
  const betweenFiles: [string, Happens][] = [
    ["the skill is switched off", (at) => (at.off(), { then: {}, next: () => ({}) })],
    [
      "the skill is deleted",
      (at) => {
        valueOf(at.call("library.delete", { skillId: at.tide.id }));
        return { then: {}, next: () => ({}) };
      },
    ],
    [
      "the skill is edited",
      (at) => {
        at.edit("Two.");
        const after = { ...at.whole, "tide/SKILL.md": main("Two.") };
        return { then: after, next: () => after };
      },
    ],
    [
      "the skill is renamed",
      (at) => {
        at.rename("tides");
        const after = Object.fromEntries(
          Object.entries(at.whole).map(([path, text]) => [path.replace("tide/", "tides/"), text]),
        );
        after["tides/SKILL.md"] = main("One.", "tides");
        return { then: after, next: () => after };
      },
    ],
    ["the engine closes", (at) => (at.library.close(), { then: at.old, next: () => at.whole })],
    [
      "the engine closes with its record",
      (at) => {
        at.library.close();
        at.record.close();
        return { then: at.old, next: () => at.whole };
      },
    ],
    [
      "the bot moves to another computer",
      (at) => {
        at.db.exec("UPDATE bots SET works_on = 'machine-1' WHERE id = 'bot-2'");
        const back = () => at.db.exec("UPDATE bots SET works_on = NULL WHERE id = 'bot-2'");
        return { then: at.old, next: () => (back(), at.whole) };
      },
    ],
  ];
  // A test for each: every file makes a home of its own, and both in one test passed a test's time on
  // a busy machine.
  for (const [which, first] of [
    ["first", true],
    ["newer", false],
  ] as const)
    it.each(betweenFiles)(
      `#4861: %s between two files of a ${which} copy: no half copy stays, and the bot has the old skill, the new one or none`,
      async (_what, happens) => {
        for (let nth = 0; nth < 6; nth++) {
          const where = `after file ${nth}`;
          const at = await large(first);
          let after: ReturnType<Happens> | undefined;
          afterFile(nth, () => (after = happens(at)));
          await at.run();
          disk.before = undefined;
          expect(at.skills(), where).toEqual(after!.then);
          const wanted = after!.next();
          const next = open(at.home);
          await next.run();
          expect(next.skills(), where).toEqual(wanted);
          expect(next.why(at.tide.id), where).toBeUndefined();
        }
      },
    );

  it.each([
    ["and the record says so", true],
    ["and the record doesn't say so yet", false],
  ])(
    "#4861: the bot is deleted between two files, %s: nothing is written where its folder was, and it can be brought back",
    async (_what, said) => {
      for (let nth = 0; nth < 6; nth++) {
        const where = `after file ${nth}`;
        const at = await large(false);
        const bots = join(at.home, "bots");
        const status = (to: string) =>
          at.db.exec(`UPDATE bots SET status = '${to}' WHERE id = 'bot-2'`);
        const row = at.row(at.tide.id);
        let entry = "";
        afterFile(nth, () => {
          entry = removeBot(bots, "bot-2", 5);
          if (said) status("removed");
        });
        await at.library.copies.place("bot-2", "turn-gone", false);
        disk.before = undefined;
        expect(existsSync(at.folder()), where).toBe(false);
        expect(at.row(at.tide.id), where).toMatchObject({ version_id: row!.version_id });
        expect(at.why(at.tide.id), where).toBeUndefined();
        restoreBot(bots, entry);
        status("ready");
        const shown = Object.entries(at.skills()).filter(([path]) => path[0] !== ".");
        expect(Object.fromEntries(shown), where).toEqual(at.old);
        // Also with the skill off by then, nothing of the half copy stays.
        if (nth % 2 === 1) at.off();
        await at.run();
        expect(at.skills(), where).toEqual(nth % 2 === 1 ? {} : at.whole);
      }
    },
  );

  it("#4861: a bot deleted for good between two files leaves no word behind, and another bot under its id is left alone", async () => {
    const at = await large(true);
    afterFile(2, () => {
      const entry = removeBot(join(at.home, "bots"), "bot-2", 5);
      rmSync(join(at.home, "bots/.removed", entry), { recursive: true });
      at.db.exec("DELETE FROM bots WHERE id = 'bot-2'");
      forgetLibraryBot(at.db, "bot-2");
      createBot(join(at.home, "bots"), { id: "bot-2", name: "Another", agent: "codex" });
    });
    await at.library.copies.place("bot-2", "turn-gone", false);
    disk.before = undefined;
    expect(existsSync(at.folder())).toBe(true);
    expect([at.skills(), at.row(at.tide.id), at.why(at.tide.id)]).toEqual([
      {},
      undefined,
      undefined,
    ]);
  });

  it("#4861: a skill of the bot's own that takes the name between two files keeps it, and gives way only if a person said so", async () => {
    for (let nth = 0; nth < 6; nth++) {
      const at = await large(true);
      afterFile(nth, () => at.put("skills/Tide/SKILL.md", MINE));
      await at.run();
      disk.before = undefined;
      expect(at.skills(), `file ${nth}`).toEqual({ "Tide/SKILL.md": MINE });
      expect(at.why(at.tide.id)).toBe(LIBRARY_COPY_TAKEN);
      const use = { skillId: at.tide.id, botId: "bot-2", on: true, archiveOwn: true };
      // Agreed to as the next run writes its copy: that run does it.
      rmSync(join(at.folder(), "skills/Tide"), { recursive: true });
      afterFile(nth, () => {
        at.put("skills/Tide/SKILL.md", MINE);
        valueOf(at.call("library.switch", use));
      });
      await at.run();
      disk.before = undefined;
      expect(at.skills(), `file ${nth}`).toEqual(at.whole);
      expect(Object.values(at.archived())).toEqual([MINE]);
      valueOf(at.call("library.undo", { skillId: at.tide.id, botId: "bot-2" }));
      await at.run();
      expect(at.skills(), `file ${nth}`).toEqual({ "Tide/SKILL.md": MINE });
    }
  });

  it("#4861: a copy the bot changes between two files, or a link put in the way, is left as it is", async () => {
    for (let nth = 0; nth < 6; nth++) {
      const at = await large(false);
      afterFile(nth, () => at.put("skills/tide/SKILL.md", "Mine.\n"));
      await at.run();
      disk.before = undefined;
      expect(at.skills(), `file ${nth}`).toEqual({ ...at.old, "tide/SKILL.md": "Mine.\n" });
      const linked = await large(true);
      const outside = tempDir("library-outside-");
      afterFile(nth, (path) => {
        const temp = path.slice(0, path.indexOf("/", path.indexOf(".new-")));
        rmSync(join(temp, "scripts"), { recursive: true, force: true });
        symlinkSync(outside, join(temp, "scripts"));
      });
      await linked.run();
      disk.before = undefined;
      expect(readdirSync(outside), `file ${nth}`).toEqual([]);
      expect(linked.skills(), `file ${nth}`).toEqual({});
    }
  });

  it("#4861: the first skill a run brings is finished however long it takes, and one after it stops at the limit and comes with the next run", async () => {
    const at = await large(true);
    const moon = { name: "moon", description: "x", text: "Up.", botIds: ["bot-2"] };
    const zinc = { name: "zinc", description: "x", text: "Zn.", botIds: ["bot-2"] };
    valueOf(at.call("library.share", moon));
    let now = 0;
    const time = vi.spyOn(performance, "now").mockImplementation(() => now);
    onTestFinished(() => time.mockRestore());
    // Slow from its first look at the folder on: still, one comes.
    onTestFinished(() => (disk.before = undefined));
    disk.before = () => void (now += LIBRARY_PLACE_MAX_MS + 1);
    await at.run();
    expect(Object.keys(at.skills())).toEqual(["moon/SKILL.md"]);
    expect(at.why(at.tide.id)).toBe(LIBRARY_COPY_LATER);
    const { skillId } = valueOf(at.call("library.share", zinc));
    await at.run();
    expect(at.skills()).toEqual({ ...at.whole, "moon/SKILL.md": expect.any(String) });
    expect([at.why(at.tide.id), at.why(skillId!)]).toEqual([undefined, LIBRARY_COPY_LATER]);
    await at.run();
    expect(Object.keys(at.skills())).toHaveLength(8);

    // The second begins in time and is over it after its third file.
    const two = await large(true);
    valueOf(two.call("library.share", moon));
    disk.before = undefined;
    afterFile(3, () => void (now += LIBRARY_PLACE_MAX_MS + 1));
    await two.run();
    disk.before = undefined;
    expect(Object.keys(two.skills())).toEqual(["moon/SKILL.md"]);
    expect(two.why(two.tide.id)).toBe(LIBRARY_COPY_LATER);
    await two.run();
    expect(Object.keys(two.skills())).toHaveLength(7);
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
    disk.before = (what) => {
      if (what !== "openSync") now = LIBRARY_PLACE_MAX_MS + 1;
    };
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

  it("#2112: if a restored shared skill disappears during linking, the next run puts it back", async () => {
    const at = setUp();
    await at.run();
    const removed = valueOf(at.fromApp("bot.skill.remove", { name: "tide" }));
    const link = vi.spyOn(skills, "linkSkills").mockImplementationOnce(() => {
      rmSync(join(at.folder(), "skills", "tide"), { recursive: true });
      throw Object.assign(new Error("Skill missing"), { code: "ENOENT" });
    });
    onTestFinished(() => void link.mockRestore());
    expect(at.fromApp("bot.skill.undo", removed)).toEqual({ value: { name: "tide" } });
    expect(link).toHaveBeenCalledOnce();
    expect(at.row(at.tide.id)?.version_id ?? null).toBeNull();
    await at.run();
    expect(at.skills()).toEqual(copy("One."));
    expect(at.row(at.tide.id)?.version_id).toBe(at.tide.version);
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
      expect(at.why(at.tide.id), own).toBe(LIBRARY_COPY_TAKEN);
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

const MINE = "---\nname: tide\ndescription: My own table.\n---\n\nMine.\n";

describe("a bot's own skill of a shared one's name", () => {
  /** `tide` off for `bot-2`, which has another one of its own at `own`. */
  const withOwn = async (own = "skills/tide") => {
    const at = setUp();
    at.off();
    await at.run();
    at.put(`${own}/SKILL.md`, MINE);
    await linkBotSkills(join(at.home, "bots"), "bot-2");
    const ask = { skillId: at.tide.id, botId: "bot-2", on: true };
    return {
      ...at,
      ask,
      give: () => valueOf(at.call("library.switch", { ...ask, archiveOwn: true })),
      undo: () => valueOf(at.call("library.undo", { skillId: at.tide.id, botId: "bot-2" })),
      mine: () => {
        const path = join(at.folder(), own, "SKILL.md");
        return existsSync(path) ? readFileSync(path, "utf8") : undefined;
      },
    };
  };

  it("#4321: switching on is refused with the bots that have one and changes nothing; once a person agrees, one write does it, and the next run archives it", async () => {
    for (const own of ["skills/tide", "skills/Tide", ...PLACES.map((place) => `${place}/tide`)]) {
      const at = await withOwn(own);
      const refused = { refused: libraryOwnSkill(["Two"], "tide"), kind: "own-skill" };
      expect(at.call("library.switch", at.ask), own).toEqual({ ...refused, botIds: ["bot-2"] });
      expect(at.on(at.tide.id), own).toEqual(["bot-1"]);
      at.give();
      expect(at.on(at.tide.id), own).toEqual(["bot-1", "bot-2"]);
      expect(at.mine(), own).toBe(MINE);
      expect((await at.stands(at.tide.id))[1], own).toEqual({
        ...{ botId: "bot-2", on: true, current: false, changed: false },
      });
      expect(await at.owns(), own).toEqual([]);
      await at.run();
      expect(at.skills(), own).toEqual(copy("One."));
      expect(Object.values(at.archived()), own).toEqual([MINE]);
      expect(at.why(at.tide.id), own).toBeUndefined();
      for (const place of PLACES) {
        expect(tree(join(at.folder(), place)), own).toEqual({ tide: "link" });
      }
      expect((await at.stands(at.tide.id))[1], own).toMatchObject({ current: true });

      at.undo();
      expect(at.on(at.tide.id), own).toEqual(["bot-1"]);
      await at.run();
      expect(at.mine(), own).toBe(MINE);
      expect(at.skills()["tide/scripts/read.sh"], own).toBeUndefined();
      expect(at.archived(), own).toEqual({});
      expect(
        (await at.owns()).map(({ name }) => name),
        own,
      ).toEqual([own.split("/").at(-1)]);
      const again = { skillId: at.tide.id, botId: "bot-2" };
      expect(at.call("library.undo", again)).toEqual({ refused: LIBRARY_NOTHING_TO_UNDO });
    }
  });

  it("#4321: undone or switched off before the bot's next run, its own skill never left", async () => {
    for (const how of ["undo", "off"] as const) {
      const at = await withOwn();
      at.give();
      at[how]();
      expect(at.on(at.tide.id), how).toEqual(["bot-1"]);
      expect(
        (await at.owns()).map(({ botId }) => botId),
        how,
      ).toEqual(["bot-2"]);
      await at.run();
      expect(at.skills(), how).toEqual({ "tide/SKILL.md": MINE });
      expect(at.archived(), how).toEqual({});
    }
  });

  it("#4321: switched on again before its own came back, it keeps the shared one, and Undo still brings its own back", async () => {
    const at = await withOwn();
    at.give();
    await at.run();
    at.undo();
    valueOf(at.call("library.switch", at.ask));
    await at.run();
    expect(at.skills()).toEqual(copy("One."));
    at.undo();
    await at.run();
    expect(at.skills()).toEqual({ "tide/SKILL.md": MINE });
  });

  // A test for each: every stop copies the whole home and runs twice, and all of them in one test
  // passed a test's time on a busy machine. Each alone takes about 4 s, but up to 23 s in a full run.
  for (const kind of ["its own", "the very same one", "its changed copy"])
    for (const what of ["gives way", "comes back"])
      it(`#4321: stopped after any step, the bot has its own or the shared one, neither is lost, and the next run finishes it (${kind} ${what})`, async () => {
        const at = kind === "its changed copy" ? setUp() : await withOwn();
        if (kind === "its changed copy") await at.run();
        const text = kind === "the very same one" ? main("One.") : MINE;
        at.put("skills/tide/SKILL.md", text);
        if (kind !== "its own") at.put("skills/tide/scripts/read.sh", "echo tide\n", 0o755);
        const own = at.skills();
        const ask = { skillId: at.tide.id, botId: "bot-2" };
        valueOf(at.call("library.switch", { ...ask, on: true, archiveOwn: true }));
        if (what === "comes back") {
          await at.run();
          valueOf(at.call("library.undo", ask));
        }
        const [old, after] = what === "gives way" ? [own, copy("One.")] : [copy("One."), own];
        const stops = await stopsOf(at);
        expect(stops.length, `${kind} ${what}`).toBeGreaterThan(3);
        for (const [step, home] of stops.entries()) {
          const where = `${kind} ${what}, stop ${step}`;
          const shown = Object.fromEntries(
            Object.entries(tree(join(home, "bots/bot-2/skills"))).filter(([p]) => p[0] !== "."),
          );
          expect([old, after, {}], where).toContainEqual(shown);
          const next = open(home);
          for (let runs = 0; runs < 2; runs += 1) {
            await next.run();
            expect(next.skills(), where).toEqual(after);
            const mains = Object.entries(next.archived()).filter(([path]) => path.endsWith(".md"));
            expect(
              mains.map(([, said]) => said),
              where,
            ).toEqual(what === "gives way" ? [text] : []);
          }
          expect((await next.stands(at.tide.id)).at(-1), where).toMatchObject(
            what === "gives way"
              ? { botId: "bot-2", on: true, current: true, changed: false }
              : kind === "its changed copy"
                ? { botId: "bot-2", on: true, changed: true }
                : { botId: "bot-1" },
          );
        }
      }, 60_000);

  it("#4321: whatever takes the shared one away, before or after the bot's run, its own skill is there again, listed, and gone from the archive", async () => {
    for (const how of ["off", "delete", "rename", "undo"] as const) {
      for (const ran of [false, true]) {
        for (const same of [false, true]) {
          const where = `${how}${ran ? ", after its run" : ""}${same ? ", the very same one" : ""}`;
          const at = await withOwn();
          if (same) {
            at.put("skills/tide/SKILL.md", main("One."));
            at.put("skills/tide/scripts/read.sh", "echo tide\n", 0o755);
          }
          const own = at.skills();
          at.give();
          if (ran) await at.run();
          if (how === "delete") valueOf(at.call("library.delete", { skillId: at.tide.id }));
          else if (how === "rename") at.rename("boat");
          else at[how]();
          if (!ran)
            expect(
              (await at.owns()).map(({ name }) => name),
              where,
            ).toEqual(["tide"]);
          await at.run();
          const shared = how === "rename" ? copy("One.", "boat") : {};
          expect(at.skills(), where).toEqual({ ...own, ...shared });
          expect(at.archived(), where).toEqual({});
          expect(at.why(at.tide.id), where).toBeUndefined();
          expect(
            (await at.owns()).map(({ name }) => name),
            where,
          ).toEqual(["tide"]);
        }
      }
    }
  });

  it("#4321: renamed to a name the bot has too, neither of its own is hidden or lost", async () => {
    for (const ran of [false, true]) {
      const at = await withOwn();
      at.put("skills/boat/SKILL.md", "Boats.\n");
      at.give();
      if (ran) await at.run();
      at.rename("boat");
      const listed = async () => (await at.owns()).map(({ name }) => name);
      expect(await listed()).toEqual(ran ? ["boat"] : ["boat", "tide"]);
      await at.run();
      expect(at.why(at.tide.id)).toBe(LIBRARY_COPY_TAKEN);
      expect(at.skills()["boat/SKILL.md"]).toBe("Boats.\n");
      expect(ran ? Object.values(at.archived()) : at.mine()).toEqual(ran ? [MINE] : MINE);
      at.off();
      await at.run();
      expect(at.skills()).toEqual({ "boat/SKILL.md": "Boats.\n", "tide/SKILL.md": MINE });
      expect(at.archived()).toEqual({});
    }
  });

  it("#4321: its own skill of the old name is back once that place is free, also while the new name is taken", async () => {
    const at = await withOwn();
    at.give();
    await at.run();
    at.put("skills/boat/SKILL.md", "Boats.\n");
    at.rename("boat");
    rmSync(join(at.folder(), "skills/tide"), { recursive: true });
    await at.run();
    const own = { "boat/SKILL.md": "Boats.\n", "tide/SKILL.md": MINE };
    expect(at.skills()).toEqual(own);
    expect(at.archived()).toEqual({});
    expect(at.why(at.tide.id)).toBe(LIBRARY_COPY_TAKEN);
    expect((await at.owns()).map(({ name }) => name)).toEqual(["boat", "tide"]);
    at.off();
    await at.run();
    expect(at.skills()).toEqual(own);
    expect(at.archived()).toEqual({});
  });

  it("#4321: once a person agrees for the new name too, the one of the old name is back, and Undo gives back the other", async () => {
    const at = await withOwn();
    at.put("skills/boat/SKILL.md", "Boats.\n");
    at.give();
    await at.run();
    at.rename("boat");
    at.give();
    await at.run();
    expect(at.skills()).toEqual({ ...copy("One.", "boat"), "tide/SKILL.md": MINE });
    expect(Object.values(at.archived())).toEqual(["Boats.\n"]);
    expect(at.why(at.tide.id)).toBeUndefined();
    at.undo();
    await at.run();
    expect(at.on(at.tide.id)).toEqual(["bot-1", "bot-2"]);
    expect(at.skills()).toEqual({ "boat/SKILL.md": "Boats.\n", "tide/SKILL.md": MINE });
    expect(at.archived()).toEqual({});
    expect(at.why(at.tide.id)).toBe(LIBRARY_COPY_TAKEN);
  });

  it("#4321: Undo of a skill that was on but not there leaves it on and gives the bot its own back", async () => {
    for (const how of ["made before its first run", "after a rename"]) {
      for (const ran of [false, true]) {
        const where = `${how}${ran ? ", after its run" : ""}`;
        const at = setUp();
        const name = how === "after a rename" ? "boat" : "tide";
        if (name === "boat") await at.run();
        at.put(`skills/${name}/SKILL.md`, MINE);
        if (name === "boat") at.rename("boat");
        await at.run();
        expect(at.why(at.tide.id), where).toBe(LIBRARY_COPY_TAKEN);
        const ask = { skillId: at.tide.id, botId: "bot-2" };
        valueOf(at.call("library.switch", { ...ask, on: true, archiveOwn: true }));
        if (ran) {
          await at.run();
          expect(at.skills(), where).toEqual(copy("One.", name));
        }
        valueOf(at.call("library.undo", ask));
        if (ran) {
          expect((await at.stands(at.tide.id))[1], where).toEqual({
            ...{ botId: "bot-2", on: true, current: false, changed: false },
          });
          // Before it is back, too, it is the bot's own.
          expect(at.call("library.switch", { ...ask, on: true }), where).toMatchObject({
            kind: "own-skill",
          });
        }
        for (let runs = 0; runs < 2; runs += 1) {
          await at.run();
          expect(at.skills()[`${name}/SKILL.md`], where).toBe(MINE);
          expect(at.skills()[`${name}/scripts/read.sh`], where).toBeUndefined();
          expect(at.archived(), where).toEqual({});
          expect(at.why(at.tide.id), where).toBe(LIBRARY_COPY_TAKEN);
          expect(at.on(at.tide.id), where).toEqual(["bot-1", "bot-2"]);
        }
        expect(at.call("library.undo", ask), where).toEqual({ refused: LIBRARY_NOTHING_TO_UNDO });
      }
    }
  });

  it("#4321: stopped after any step of an Undo that leaves the skill on, the bot has the shared one or its own, and the next run finishes it", async () => {
    const at = setUp();
    at.put("skills/tide/SKILL.md", MINE);
    const ask = { skillId: at.tide.id, botId: "bot-2" };
    valueOf(at.call("library.switch", { ...ask, on: true, archiveOwn: true }));
    await at.run();
    valueOf(at.call("library.undo", ask));
    const stops = await stopsOf(at);
    expect(stops.length).toBeGreaterThan(3);
    for (const [step, home] of stops.entries()) {
      const next = open(home);
      for (let runs = 0; runs < 2; runs += 1) {
        await next.run();
        expect(next.skills(), `stop ${step}`).toEqual({ "tide/SKILL.md": MINE });
        expect(next.archived(), `stop ${step}`).toEqual({});
        expect(next.why(at.tide.id), `stop ${step}`).toBe(LIBRARY_COPY_TAKEN);
      }
    }
  });

  it("#4321: one in a program's own folder stands aside for a shared one already there, and Undo leaves both as they were", async () => {
    const at = setUp();
    await at.run();
    const own = join(at.folder(), PLACES[0]!, "tide");
    rmSync(own); // The engine's link.
    at.put(`${PLACES[0]}/tide/SKILL.md`, MINE);
    const ask = { skillId: at.tide.id, botId: "bot-2" };
    valueOf(at.call("library.switch", { ...ask, on: true, archiveOwn: true }));
    await at.run();
    expect(Object.values(at.archived())).toEqual([MINE]);
    expect(lstatSync(own).isSymbolicLink()).toBe(true);
    valueOf(at.call("library.undo", ask));
    await at.run();
    expect(at.skills()).toEqual(copy("One."));
    expect(readFileSync(join(own, "SKILL.md"), "utf8")).toBe(MINE);
    expect(at.archived()).toEqual({});
    expect(at.why(at.tide.id)).toBeUndefined();
  });

  it("#4321: Undo puts back what gave way last alone, and the one before it once the skill is off", async () => {
    const at = await withOwn();
    at.give();
    await at.run();
    at.put("skills/tide/SKILL.md", "Changed.\n");
    at.give();
    await at.run();
    expect(Object.values(at.archived()).filter((text) => !text.startsWith("runs:"))).toEqual([
      ...[MINE, "Changed.\n"],
    ]);
    at.undo();
    await at.run();
    expect(at.skills()).toEqual({ ...copy("One."), "tide/SKILL.md": "Changed.\n" });
    expect(Object.values(at.archived())).toEqual([MINE]);
    expect((await at.stands(at.tide.id))[1]).toMatchObject({ on: true, changed: true });
    at.off();
    await at.run();
    expect(at.skills()).toEqual({ "tide/SKILL.md": MINE });
    expect(Object.values(at.archived())).toContain("Changed.\n");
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

  it("#2112: Windows Undo recognizes a shared copy installed just before a restart", async () => {
    const at = await withOwn();
    at.give();
    const stops = await stopsOf(at);
    const installed = stops.find((home) =>
      existsSync(join(home, "bots/bot-2/skills/tide/scripts/read.sh")),
    );
    expect(installed).toBeDefined();
    const next = open(installed!);
    expect(next.row(at.tide.id)).toMatchObject({ version_id: null, placing_id: at.tide.version });
    expect(Object.values(next.archived())).toEqual([MINE]);
    valueOf(next.call("library.undo", { skillId: at.tide.id, botId: "bot-2" }));
    vi.stubGlobal("process", Object.create(process, { platform: { value: "win32" } }));
    onTestFinished(() => void vi.unstubAllGlobals());
    await next.library.copies.place("bot-2", "undo", false);
    expect(next.why(at.tide.id)).toBeUndefined();
    expect(next.skills()).toEqual({ "tide/SKILL.md": MINE });
    expect(next.archived()).toEqual({});
  });

  it.each(["skills", ".agents/skills"])(
    "#2112: Windows Undo leaves the shared copy's replacement junction and the original from %s alone",
    async (place) => {
      const at = await withOwn(`${place}/tide`);
      at.give();
      await at.library.copies.place("bot-2", "share", false);
      const archived = at.archived();
      expect(Object.values(archived)).toEqual([MINE]);
      const link = join(at.folder(), "skills/tide");
      const target = tempDir("other-skill-");
      writeFileSync(join(target, "SKILL.md"), "Other.\n");
      rmSync(link, { recursive: true });
      symlinkSync(target, link, "junction");
      const before = lstatSync(link).ino;
      at.undo();
      vi.stubGlobal("process", Object.create(process, { platform: { value: "win32" } }));
      onTestFinished(() => void vi.unstubAllGlobals());
      await at.library.copies.place("bot-2", "undo", false);
      expect(at.why(at.tide.id)).toBe(libraryOwnWaits("skills/tide"));
      expect(at.archived()).toEqual(archived);
      expect(lstatSync(link).ino).toBe(before);
      expect(readlinkSync(link)).toBe(target);
      expect(tree(target)).toEqual({ "SKILL.md": "Other.\n" });
      at.off();
      await at.library.copies.place("bot-2", "off", false);
      expect(lstatSync(link).ino).toBe(before);
      expect(at.archived()).toEqual(archived);
    },
  );

  it.each([
    ["Off", "directly"],
    ["Delete", "directly"],
    ["Off", "after a blocked Undo"],
    ["Delete", "after a blocked Undo"],
  ])(
    "#2112: Windows %s removes the shared copy %s despite a retained junction",
    async (action, when) => {
      const at = await withOwn(".agents/skills/tide");
      at.give();
      await at.run();
      const target = otherSkill();
      const link = join(at.folder(), ".agents/skills/tide");
      junction(join(at.folder(), "skills/tide"), join(at.folder(), PLACES[0]!, "tide"));
      junction(target, link);
      const before = lstatSync(link).ino;
      const archived = at.archived();
      expect(Object.values(archived)).toEqual([MINE]);
      if (when !== "directly") at.undo();
      const next = open(at.home);
      vi.stubGlobal("process", Object.create(process, { platform: { value: "win32" } }));
      onTestFinished(() => void vi.unstubAllGlobals());
      if (when !== "directly") {
        await next.library.copies.place("bot-2", "undo", false);
        expect(next.why(at.tide.id)).toBe(libraryOwnWaits(".agents/skills/tide"));
        expect(next.skills()).toEqual(copy("One."));
        expect(next.archived()).toEqual(archived);
      }
      if (action === "Off") valueOf(next.call("library.switch", { ...at.ask, on: false }));
      else valueOf(next.call("library.delete", { skillId: at.tide.id }));
      await next.library.copies.place("bot-2", "remove", false);
      expect(next.skills()).toEqual({});
      expect(next.why(at.tide.id)).toBe(libraryOwnWaits(".agents/skills/tide"));
      expect(next.archived()).toEqual(archived);
      expect(lstatSync(link).ino).toBe(before);
      expect(readlinkSync(link)).toBe(target);
      expect(tree(target)).toEqual({ "SKILL.md": "Other.\n" });
      rmSync(link);
      await next.library.copies.place("bot-2", "restore", false);
      expect(next.why(at.tide.id)).toBeUndefined();
      expect(next.archived()).toEqual({});
      expect(at.mine()).toBe(MINE);
    },
  );

  it.each(["Off", "Delete"])(
    "#2112: %s reports a shared skill still in use only to readers of that skill until removal succeeds",
    async (action) => {
      const at = setUp();
      await at.run();
      const skillId = at.tide.id;
      const botId = "bot-2";
      const deleted = action === "Delete";
      if (deleted) valueOf(at.call("library.delete", { skillId }));
      else at.off();
      const owner = {
        deviceId: undefined,
        host: "",
        from: { allowed: "owner", owner: true },
      } as const;
      const read = () => at.library.readers["library.skills"]({ deleted, botId }, undefined, owner);
      onTestFinished(() => void (disk.before = undefined));
      disk.before = (what, path) => {
        if (what === "renameSync" && path === join(at.folder(), "skills/tide"))
          throw new Error("Held open.");
      };
      await at.run();
      expect(at.skills()).toEqual(copy("One."));
      const left =
        "Clawtrate couldn't remove this skill from the bot's folder, so the bot can still use it. The next run tries again.";
      expect(await read()).toMatchObject({
        value: { skills: [{ bots: [{ botId, on: false, left }] }] },
      });
      if (deleted)
        expect(await at.library.readers["library.skills"]({ deleted, botId })).toEqual({
          value: { skills: [] },
        });
      disk.before = undefined;
      await at.run();
      expect(at.skills()).toEqual({});
      expect(JSON.stringify(await read())).not.toContain(left);
    },
  );

  it("#2112: when archiving a changed copy fails the next run tries again", async () => {
    const at = setUp();
    await at.run();
    at.put("skills/tide/SKILL.md", "Edited.");
    at.off();
    onTestFinished(() => void (disk.before = undefined));
    disk.before = (what, path) => {
      if (what === "renameSync" && path === join(at.folder(), "skills/tide"))
        throw new Error("Held open.");
    };
    await at.run();
    expect(at.skills()["tide/SKILL.md"]).toBe("Edited.");
    expect((await at.stands(at.tide.id))[1]?.left).toBe(
      "Clawtrate couldn't remove this skill from the bot's folder, so the bot may still be able to use it. The next run tries again.",
    );
    disk.before = undefined;
    await at.run();
    expect(at.skills()).toEqual({});
    expect(Object.values(at.archived())).toContain("Edited.");
    expect(await at.stands(at.tide.id)).toHaveLength(1);
  });

  it("#2112: a retained Windows junction blocks Undo before either original moves", async () => {
    const at = await withOwn();
    const link = join(at.folder(), ".agents/skills/tide");
    rmSync(link);
    at.put(".agents/skills/tide/SKILL.md", "The other.\n");
    at.give();
    await at.run();
    const archived = at.archived();
    expect(Object.values(archived).sort()).toEqual([MINE, "The other.\n"]);
    const target = otherSkill();
    junction(join(at.folder(), "skills/tide"), join(at.folder(), PLACES[0]!, "tide"));
    junction(target, link);
    const before = lstatSync(link).ino;
    at.undo();
    vi.stubGlobal("process", Object.create(process, { platform: { value: "win32" } }));
    onTestFinished(() => void vi.unstubAllGlobals());
    await at.library.copies.place("bot-2", "undo", false);
    expect(at.why(at.tide.id)).toBe(libraryOwnWaits(".agents/skills/tide"));
    expect(at.archived()).toEqual(archived);
    expect(at.skills()).toEqual(copy("One."));
    expect(lstatSync(link).ino).toBe(before);
    expect(readlinkSync(link)).toBe(target);
  });

  const ACTIONS = ["Undo", "Off", "Delete"] as const;
  /** Which check of a link comes right before it goes: a rename builds a copy between two of them. */
  const lastLook = (action: string): number => (action === "Rename" ? 3 : 2);
  /** The bot's own skill in each of `places`, aside for the shared one, with a junction to it in both. */
  const aside = async (...places: string[]) => {
    const at = await withOwn(`${places[0]}/tide`);
    at.put(`${places[0]}/tide/notes/moon.md`, "Full.\n");
    for (const place of places.slice(1)) {
      rmSync(join(at.folder(), place, "tide")); // The engine's link.
      at.put(`${place}/tide/SKILL.md`, "The other.\n");
    }
    at.give();
    await at.run();
    return { ...at, ...linked(at) };
  };
  const linked = (
    at: Pick<ReturnType<typeof setUp>, "folder" | "call" | "library" | "tide" | "off" | "rename">,
  ) => {
    const shared = join(at.folder(), "skills/tide");
    const paths = PLACES.map((place) => join(at.folder(), place, "tide"));
    for (const path of paths) junction(shared, path);
    return {
      shared,
      paths,
      own: (place: string) => tree(join(at.folder(), place, "tide")),
      /** The bot's next run on Windows, after `action` if one is given. */
      next: async (action?: (typeof ACTIONS)[number] | "Rename", system = "win32") => {
        const skillId = at.tide.id;
        if (action === "Undo") valueOf(at.call("library.undo", { skillId, botId: "bot-2" }));
        else if (action === "Off") at.off();
        else if (action === "Rename") at.rename("tides");
        else if (action === "Delete") valueOf(at.call("library.delete", { skillId }));
        vi.stubGlobal("process", Object.create(process, { platform: { value: system } }));
        try {
          await at.library.copies.place("bot-2", `after ${action}`, false);
        } finally {
          vi.unstubAllGlobals();
        }
      },
    };
  };
  const OWN = { "SKILL.md": MINE, "notes/moon.md": "Full.\n" };

  it.each(ACTIONS.flatMap((action) => PLACES.map((place) => [action, place] as const)))(
    "#2112: Windows %s takes the junction to the shared copy away and brings the bot's own skill back to %s",
    async (action, place) => {
      const at = await aside(place);
      const other = at.paths[PLACES.indexOf(place) === 0 ? 1 : 0]!;
      const before = lstatSync(other).ino;
      for (const what of [action, undefined]) {
        await at.next(what);
        expect(at.why(at.tide.id)).toBeUndefined();
        expect(at.own(place)).toEqual(OWN);
        expect(at.archived()).toEqual({});
        expect(at.skills()).toEqual({});
        // The same junction where none of its own stood stays.
        expect(lstatSync(other).ino).toBe(before);
        expect(readlinkSync(other)).toBe(at.shared);
      }
    },
  );

  it.each(ACTIONS)(
    "#2112: Windows %s brings two of the bot's own back, each to its place",
    async (action) => {
      const at = await aside(...PLACES);
      await at.next(action);
      expect(at.why(at.tide.id)).toBeUndefined();
      expect(PLACES.map(at.own)).toEqual([OWN, { "SKILL.md": "The other.\n" }]);
      expect(at.archived()).toEqual({});
    },
  );

  it("#2112: Windows Undo moves neither original and takes no junction away when only the second place is blocked", async () => {
    for (const first of ["free", "a junction to the shared copy"]) {
      const at = await aside(...PLACES);
      const target = otherSkill();
      junction(target, at.paths[1]!);
      if (first === "free") rmSync(at.paths[0]!);
      const seen = () => at.paths.map((path) => lstatSync(path, { throwIfNoEntry: false })?.ino);
      const [before, archived] = [seen(), at.archived()];
      await at.next("Undo");
      expect(at.why(at.tide.id), first).toBe(libraryOwnWaits(".agents/skills/tide"));
      expect(at.archived(), first).toEqual(archived);
      expect(at.skills(), first).toEqual(copy("One."));
      expect(seen(), first).toEqual(before);
      expect(tree(target), first).toEqual({ "SKILL.md": "Other.\n" });
    }
  });

  it.each([
    ["Off", 0],
    ["Off", 1],
    ["Delete", 0],
    ["Delete", 1],
    ["Rename", 0],
    ["Rename", 1],
  ] as const)(
    "#2112: Windows %s brings an original back to its free place while the other place (%i) is blocked",
    async (action, blocked) => {
      for (const how of ["blocked", "blocked before the last check"]) {
        const at = await aside(...PLACES);
        const path = at.paths[blocked]!;
        const target = otherSkill();
        let looks = 0;
        onTestFinished(() => void (disk.looking = undefined));
        if (how === "blocked") junction(target, path);
        else {
          disk.looking = (looked) => {
            if (looked === path && ++looks === lastLook(action)) junction(target, path);
          };
        }
        await at.next(action);
        disk.looking = undefined;
        const texts = [OWN, { "SKILL.md": "The other.\n" }];
        expect(at.why(at.tide.id), how).toBe(libraryOwnWaits(`${PLACES[blocked]}/tide`));
        expect(at.own(PLACES[1 - blocked]!), how).toEqual(texts[1 - blocked]);
        expect(readlinkSync(path), how).toBe(target);
        expect(Object.values(at.archived()), how).toEqual(Object.values(texts[blocked]!));
        expect(at.skills(), how).toEqual(action === "Rename" ? copy("One.", "tides") : {});
        rmSync(path);
        await at.next();
        expect(at.why(at.tide.id), how).toBeUndefined();
        expect(PLACES.map(at.own), how).toEqual(texts);
        expect(at.archived(), how).toEqual({});
        expect(tree(target), how).toEqual({ "SKILL.md": "Other.\n" });
      }
    },
  );

  it.each(["free", "blocked"])(
    "#2112: after a rename on Windows the bot has the shared skill under its new name, with later edits, and its own under the old one, with that place %s",
    async (place) => {
      for (const own of PLACES) {
        const at = await aside(own);
        const path = join(at.folder(), own, "tide");
        const other = at.paths.find((each) => each !== path)!;
        const target = otherSkill();
        if (place === "blocked") junction(target, path);
        await at.next("Rename");
        const said = place === "blocked" ? libraryOwnWaits(`${own}/tide`) : undefined;
        expect(at.why(at.tide.id), own).toBe(said);
        expect(at.skills(), own).toEqual(copy("One.", "tides"));
        if (place === "blocked") expect(readlinkSync(path), own).toBe(target);
        else expect(at.own(own), own).toEqual(OWN);
        expect(readlinkSync(other), own).toBe(at.shared);
        const [skillId, versionId] = [at.tide.id, at.tide.version];
        const text = main("Two.", "tides");
        const edited = valueOf(at.call("library.edit", { skillId, versionId, text }));
        await at.next();
        expect(at.row(skillId), own).toMatchObject({ version_id: edited.versionId });
        expect(at.skills(), own).toEqual(copy("Two.", "tides"));
        if (place === "blocked") rmSync(path);
        await at.next();
        expect(at.why(skillId), own).toBeUndefined();
        expect(at.own(own), own).toEqual(OWN);
        expect(at.archived(), own).toEqual({});
      }
    },
  );

  it("#2112: after Windows Off, Delete or a rename with the bot's newer skill in the other place, that is all the person has to move", async () => {
    for (const action of ["Off", "Delete", "Rename", "Undo"] as const) {
      for (const place of PLACES) {
        const at = await aside(place);
        const other = PLACES.find((each) => each !== place)!;
        const [path, taken] = [place, other].map((each) => join(at.folder(), each, "tide"));
        rmSync(taken!); // Or the newer one is written through it.
        at.put(`${other}/tide/SKILL.md`, "Newer.\n");
        const said = `${action}, ${place}`;
        await at.next(action);
        expect(at.why(at.tide.id), said).toBe(libraryOwnWaits(`${other}/tide`));
        expect(at.own(other), said).toEqual({ "SKILL.md": "Newer.\n" });
        expect(Object.values(at.archived()), said).toEqual(Object.values(OWN));
        // An Undo touches nothing until every place is free.
        if (action === "Undo") {
          expect(readlinkSync(path!), said).toBe(at.shared);
          expect(at.skills(), said).toEqual(copy("One."));
        } else expect(lstatSync(path!, { throwIfNoEntry: false }), said).toBeUndefined();
        rmSync(taken!, { recursive: true });
        await at.next();
        expect(at.why(at.tide.id), said).toBeUndefined();
        expect(at.own(place), said).toEqual(OWN);
        expect(at.archived(), said).toEqual({});
      }
    }
  });

  it("#2112: a person's own link where the original stood stays while the other place is taken too, on Windows", async () => {
    for (const action of ["Off", "Delete", "Rename", "Undo"] as const) {
      for (const place of PLACES) {
        const at = await aside(place);
        const target = otherSkill();
        const other = PLACES.find((each) => each !== place)!;
        const [path, newer] = [place, other].map((each) => join(at.folder(), each, "tide"));
        junction(target, path!);
        rmSync(newer!);
        at.put(`${other}/tide/SKILL.md`, "Newer.\n");
        const said = `${action}, ${place}`;
        const stays = () => {
          expect(readlinkSync(path!), said).toBe(target);
          expect(tree(target), said).toEqual({ "SKILL.md": "Other.\n" });
          expect(Object.values(at.archived()), said).toEqual(Object.values(OWN));
        };
        await at.next(action);
        // Of the two, the first is named.
        expect(at.why(at.tide.id), said).toBe(libraryOwnWaits(`${PLACES[0]}/tide`));
        stays();
        rmSync(newer!, { recursive: true });
        await at.next();
        expect(at.why(at.tide.id), said).toBe(libraryOwnWaits(`${place}/tide`));
        stays();
      }
    }
  });

  it("#2112: a rename on Windows leaves the junction where the copy of the old name stays: one the bot changed, or while the new name is taken", async () => {
    for (const what of ["changed", "taken"]) {
      const at = await aside(PLACES[0]!);
      if (what === "changed") at.put("skills/tide/SKILL.md", "Edited.\n");
      else at.put("skills/tides/SKILL.md", "Another.\n");
      const before = at.skills();
      await at.next("Rename");
      expect(at.why(at.tide.id), what).toBe(
        what === "taken" ? LIBRARY_COPY_TAKEN : libraryOwnWaits(".claude/skills/tide"),
      );
      expect(at.skills(), what).toEqual(before);
      expect(readlinkSync(at.paths[0]!), what).toBe(at.shared);
      expect(Object.values(at.archived()), what).toEqual(Object.values(OWN));
    }
  });

  it.each(["a run", "a skill added", "a skill put back"])(
    "#2112: %s puts no link on Windows where an original still waits to go back, and the next run brings it back",
    async (how) => {
      const at = await aside(...PLACES);
      at.put("skills/reef/SKILL.md", main("Reefs.", "reef"));
      const { archived } = valueOf(at.fromApp("bot.skill.remove", { name: "reef" }));
      onTestFinished(() => void (disk.before = undefined));
      disk.before = (what, _path, to) => {
        if (what === "renameSync" && to === at.paths[1]) throw new Error("Held open.");
      };
      await at.next("Off");
      disk.before = undefined;
      expect(at.why(at.tide.id)).toBe(LIBRARY_COPY_UNWRITABLE);
      expect(at.own(PLACES[0]!)).toEqual(OWN);
      const added = { name: "reef", description: "Reads reefs.", text: "Reefs." };
      vi.stubGlobal("process", Object.create(process, { platform: { value: "win32" } }));
      onTestFinished(() => void vi.unstubAllGlobals());
      if (how === "a run") {
        at.put("skills/reef/SKILL.md", main("Reefs.", "reef"));
        const waiting = () => at.library.copies.waiting("bot-2");
        await linkBotSkills(join(at.home, "bots"), "bot-2", {}, undefined, waiting);
      } else if (how === "a skill added") valueOf(at.fromApp("bot.skill.add", added));
      else valueOf(at.fromApp("bot.skill.undo", { archived }));
      const linked = () => PLACES.map((place) => readdirSync(join(at.folder(), place)).sort());
      await vi.waitFor(() => expect(linked()).toEqual([["reef", "tide"], ["reef"]]));
      vi.unstubAllGlobals();
      await at.next();
      expect(at.why(at.tide.id)).toBeUndefined();
      expect(PLACES.map(at.own)).toEqual([OWN, { "SKILL.md": "The other.\n" }]);
      expect(at.library.copies.waiting("bot-2")).toEqual([]);
    },
  );

  it.each([".claude", ".claude/skills"])(
    "#2112: a junction at %s itself stops no Off, Delete or rename on Windows, nothing goes through it, and nothing there is said to be in the way",
    async (link) => {
      for (const action of [...ACTIONS, "Rename"] as const) {
        const at = await aside(...PLACES);
        const target = tempDir("other-place-");
        mkdirSync(join(target, link === ".claude" ? "skills" : "."), { recursive: true });
        const theirs = join(target, link === ".claude" ? "skills/tide" : "tide");
        junction(at.shared, theirs);
        const kept = at.archived();
        renameSync(join(at.folder(), link), join(at.home, "moved"));
        junction(target, join(at.folder(), link));
        await at.next(action);
        expect(at.why(at.tide.id), action).toBe(libraryOwnUnchecked(link));
        expect(readlinkSync(theirs), action).toBe(at.shared);
        if (action === "Undo") {
          expect(at.skills()).toEqual(copy("One."));
          expect(at.archived()).toEqual(kept);
        } else {
          expect(at.skills(), action).toEqual(action === "Rename" ? copy("One.", "tides") : {});
          expect(at.own(PLACES[1]!), action).toEqual({ "SKILL.md": "The other.\n" });
          expect(Object.values(at.archived()), action).toEqual(Object.values(OWN));
        }
        // The next run tries again, as it says.
        rmSync(join(at.folder(), link));
        await at.next();
        expect(at.why(at.tide.id), action).toBeUndefined();
        expect(PLACES.map(at.own), action).toEqual([OWN, { "SKILL.md": "The other.\n" }]);
        expect(at.archived(), action).toEqual({});
      }
    },
  );

  it.each(["readdirSync", "lstatSync"] as const)(
    "#2112: where a folder can't be opened on Windows (%s), nothing in it is said to be in the way, and the next run tries again",
    async (what) => {
      onTestFinished(() => void (disk.shut = undefined));
      for (const place of PLACES) {
        for (const action of ACTIONS) {
          const at = await aside(place);
          const kept = at.archived();
          const path = join(at.folder(), place);
          disk.shut = { path, what };
          await at.next(action);
          disk.shut = undefined;
          expect(at.why(at.tide.id), action).toBe(libraryOwnUnchecked(place));
          expect(at.archived(), action).toEqual(kept);
          expect(at.skills(), action).toEqual(action === "Undo" ? copy("One.") : {});
          expect(readlinkSync(join(path, "tide")), action).toBe(at.shared);
          if (action !== "Undo") rmSync(join(path, "tide"));
          await at.next();
          expect(at.why(at.tide.id), action).toBeUndefined();
          expect(at.own(place), action).toEqual(OWN);
        }
      }
    },
  );

  it.each(
    ["win32", "linux"].flatMap((system) =>
      ACTIONS.flatMap((action) => PLACES.map((place) => [system, action, place] as const)),
    ),
  )(
    "#2112: on %s, %s with %s that can't be listed keeps back only the original of that folder, and an Undo on Windows both",
    async (system, action, place) => {
      onTestFinished(() => void (disk.shut = undefined));
      const at = await aside(...PLACES);
      const [shut, open] = place === PLACES[0] ? [0, 1] : [1, 0];
      const texts = [OWN, { "SKILL.md": "The other.\n" }];
      if (system === "linux") for (const path of at.paths) rmSync(path);
      const kept = at.archived();
      disk.shut = { path: join(at.folder(), place), what: "readdirSync" };
      await at.next(action, system);
      disk.shut = undefined;
      expect(at.why(at.tide.id)).toBe(libraryOwnUnchecked(place));
      if (system === "win32" && action === "Undo") {
        expect(at.archived()).toEqual(kept);
        expect(at.skills()).toEqual(copy("One."));
        for (const path of at.paths) expect(readlinkSync(path)).toBe(at.shared);
      } else {
        expect(at.own(PLACES[open]!)).toEqual(texts[open]);
        expect(Object.values(at.archived())).toEqual(Object.values(texts[shut]!));
        expect(at.skills()).toEqual({});
        if (system === "win32") {
          // Nothing in that folder was changed, and now something is seen there.
          expect(readlinkSync(at.paths[shut]!)).toBe(at.shared);
          await at.next();
          expect(at.why(at.tide.id)).toBe(libraryOwnWaits(`${place}/tide`));
          rmSync(at.paths[shut]!);
        }
      }
      await at.next(undefined, system);
      expect(at.why(at.tide.id)).toBeUndefined();
      expect(PLACES.map(at.own)).toEqual(texts);
      expect(at.archived()).toEqual({});
    },
  );

  it("#2112: while the other agent's folder can't be listed on Windows an original waits, and the next run brings it back with nothing to delete", async () => {
    onTestFinished(() => void (disk.shut = undefined));
    for (const place of PLACES) {
      for (const action of ACTIONS) {
        const at = await aside(place);
        const other = PLACES.find((each) => each !== place)!;
        disk.shut = { path: join(at.folder(), other), what: "readdirSync" };
        await at.next(action);
        disk.shut = undefined;
        expect(at.why(at.tide.id), action).toBe(libraryOwnUnchecked(other));
        expect(Object.values(at.archived()), action).toEqual(Object.values(OWN));
        expect(readlinkSync(join(at.folder(), other, "tide")), action).toBe(at.shared);
        await at.next();
        expect(at.why(at.tide.id), action).toBeUndefined();
        expect(at.own(place), action).toEqual(OWN);
      }
    }
  });

  it.each(["win32", "linux"])(
    "#2112: what has gone since its folder was listed is in nobody's way (%s)",
    async (system) => {
      onTestFinished(() => void (disk.stale = undefined));
      for (const action of [...ACTIONS, "Rename"] as const) {
        for (const name of ["tide", "tides"]) {
          const at = await aside(PLACES[0]!);
          rmSync(at.paths[1]!);
          if (system === "linux") rmSync(at.paths[0]!);
          disk.stale = { path: join(at.folder(), PLACES[1]!), name };
          await at.next(action, system);
          disk.stale = undefined;
          expect(at.why(at.tide.id), `${action}, ${name}`).toBeUndefined();
          expect(at.own(PLACES[0]!), `${action}, ${name}`).toEqual(OWN);
          expect(at.skills(), `${action}, ${name}`).toEqual(
            action === "Rename" ? copy("One.", "tides") : {},
          );
        }
      }
    },
  );

  it("#2112: a rename whose new name can't be checked names the folder, says that one of the bot's own waits only while one does, and goes on at the next run", async () => {
    onTestFinished(() => void (disk.shut = undefined));
    for (const place of PLACES) {
      for (const what of ["readdirSync", "lstatSync"] as const) {
        const at = await aside(PLACES[0]!);
        const kept = at.archived();
        // Only an entry under the new name is looked at.
        if (what === "lstatSync") at.put(`${place}/tides/SKILL.md`, "Another.\n");
        disk.shut = { path: join(at.folder(), place), what };
        await at.next("Rename");
        disk.shut = undefined;
        expect(at.why(at.tide.id), `${place}, ${what}`).toBe(libraryOwnUnchecked(place));
        expect(at.archived(), `${place}, ${what}`).toEqual(kept);
        expect(at.skills(), `${place}, ${what}`).toEqual(copy("One."));
        expect(at.paths.map((path) => readlinkSync(path))).toEqual([at.shared, at.shared]);
        if (what === "lstatSync") rmSync(join(at.folder(), place, "tides"), { recursive: true });
        await at.next();
        expect(at.why(at.tide.id), `${place}, ${what}`).toBeUndefined();
        expect(at.skills(), `${place}, ${what}`).toEqual(copy("One.", "tides"));
        expect(at.own(PLACES[0]!), `${place}, ${what}`).toEqual(OWN);
      }
    }
    // With none of its own in the archive, nothing is said of one.
    const at = setUp();
    await at.run();
    const { next } = linked(at);
    disk.shut = { path: join(at.folder(), PLACES[1]!), what: "readdirSync" };
    for (const system of ["win32", "linux"]) {
      await next(system === "win32" ? "Rename" : undefined, system);
      expect(at.why(at.tide.id), system).toBe(libraryCopyUnchecked(PLACES[1]!));
      expect(at.skills(), system).toEqual(copy("One."));
    }
    disk.shut = undefined;
    await next();
    expect(at.why(at.tide.id)).toBeUndefined();
    expect(at.skills()).toEqual(copy("One.", "tides"));
  });

  it.each(["win32", "linux"])(
    "#2112: on %s the first folder on the way that is a file, a link or can't be opened is the one named, and the next run tries again",
    async (system) => {
      onTestFinished(() => void (disk.shut = undefined));
      const place = PLACES[0]!;
      const ways = [
        ...["a file", "a link"].flatMap((what) => [
          { what, at: ".claude", named: ".claude" },
          { what, at: place, named: place },
        ]),
        { what: "both", at: ".claude", named: ".claude" },
        { what: "both", at: place, named: place },
        // Windows can refuse a look at the folder inside while the outer one opens.
        { what: "lstatSync", at: ".claude", named: system === "win32" ? place : ".claude" },
      ] as const;
      for (const { what, at: way, named } of ways) {
        for (const action of [...ACTIONS, "Rename"] as const) {
          const at = await aside(place);
          const said = `${action}, ${what} at ${way}`;
          if (system === "linux") for (const path of at.paths) rmSync(path);
          const [path, moved] = [join(at.folder(), way), join(at.home, "moved")];
          const kept = at.archived();
          if (what === "both" || what === "lstatSync") disk.shut = { path, what };
          else {
            renameSync(path, moved);
            if (what === "a file") writeFileSync(path, "Mine.\n");
            else junction(tempDir("other-place-"), path);
          }
          await at.next(action, system);
          disk.shut = undefined;
          expect(at.why(at.tide.id), said).toBe(libraryOwnUnchecked(named));
          expect(at.archived(), said).toEqual(kept);
          if (existsSync(moved)) {
            rmSync(path);
            renameSync(moved, path);
          }
          rmSync(at.paths[0]!, { force: true });
          await at.next(undefined, system);
          expect(at.why(at.tide.id), said).toBeUndefined();
          expect(at.own(place), said).toEqual(OWN);
        }
      }
    },
  );

  it.each(["win32", "linux"])(
    "#2112: on %s a taken place is told before a folder that can't be checked, whatever the person did",
    async (system) => {
      for (const action of [...ACTIONS, "Rename"] as const) {
        const at = await aside(PLACES[0]!);
        for (const path of at.paths) rmSync(path);
        at.put(`${PLACES[1]}/tide/SKILL.md`, "Newer.\n");
        const place = join(at.folder(), PLACES[0]!);
        renameSync(place, join(at.home, "moved"));
        writeFileSync(place, "Mine.\n");
        await at.next(action, system);
        expect(at.why(at.tide.id), action).toBe(libraryOwnWaits(`${PLACES[1]}/tide`));
        expect(readFileSync(place, "utf8"), action).toBe("Mine.\n");
        expect(Object.values(at.archived()), action).toEqual(Object.values(OWN));
      }
    },
  );

  /** What an app is told of one of `bot-2`'s own named `tide`. */
  const waits = (at: { tide: { id: string } }, why: string, more = {}) => [
    { botId: "bot-2", skillId: at.tide.id, name: "tide", why, ...more },
  ];

  it.each(["win32", "linux"])(
    "#2112: on %s an app is told of each of a bot's own skills that waits after a run, and why, until it is back or no longer in the archive",
    async (system) => {
      for (const end of ["back", "deleted"]) {
        for (const action of [...ACTIONS, "Rename"] as const) {
          const at = await aside(PLACES[0]!);
          if (system === "linux") for (const path of at.paths) rmSync(path);
          // On for the bot, or off and waiting for its next run alone: nothing to say.
          expect(await at.waits(system), action).toBeUndefined();
          rmSync(at.paths[1]!, { force: true }); // Or the newer one is written through it.
          at.put(`${PLACES[1]}/tide/SKILL.md`, "Newer.\n");
          await at.next(action, system);
          const said = waits(at, libraryOwnWaits(`${PLACES[1]}/tide`));
          expect(await at.waits(system), action).toEqual(said);
          if (end === "deleted") {
            rmSync(join(at.folder(), "archive/skills"), { recursive: true });
            expect(await at.waits(system), action).toBeUndefined();
            continue;
          }
          rmSync(join(at.folder(), PLACES[1]!, "tide"), { recursive: true });
          // As it is now, not as the run left it.
          expect(await at.waits(system), action).toEqual(
            system === "win32" && action === "Undo" ? undefined : waits(at, LIBRARY_OWN_NEXT_RUN),
          );
          await at.next(undefined, system);
          expect(await at.waits(system), action).toBeUndefined();
          expect(at.own(PLACES[0]!), action).toEqual(OWN);
        }
      }
    },
  );

  it("#2112: an app is told of a file in the shared copy's place in the way of a bot's own skill, of the engine's own link only once nothing else is, and of a folder that can't be checked", async () => {
    onTestFinished(() => void (disk.shut = undefined));
    const at = await aside(PLACES[0]!);
    rmSync(at.shared, { recursive: true });
    writeFileSync(at.shared, "Mine.\n");
    await at.next("Undo");
    expect(await at.waits()).toEqual(waits(at, libraryOwnWaits("skills/tide")));
    rmSync(at.shared);
    expect(await at.waits()).toEqual(waits(at, libraryOwnWaits(`${PLACES[0]}/tide`)));
    // Whether it is still in the archive isn't known.
    disk.shut = { path: join(at.folder(), "archive/skills"), what: "lstatSync" };
    expect(await at.waits()).toBeUndefined();
    rmSync(at.paths[0]!);
    disk.shut = { path: join(at.folder(), PLACES[0]!), what: "readdirSync" };
    expect(await at.waits()).toEqual(waits(at, libraryOwnUnchecked(PLACES[0]!)));
    disk.shut = undefined;
    await at.next();
    expect(await at.waits()).toBeUndefined();
    expect(at.own(PLACES[0]!)).toEqual(OWN);
  });

  it("#2112: an app is told of all a person has in the way of a bot's own skill at once, on every system", async () => {
    for (const system of ["win32", "linux"]) {
      const at = await aside(PLACES[0]!);
      for (const path of at.paths) rmSync(path);
      for (const place of PLACES) at.put(`${place}/tide/SKILL.md`, "Newer.\n");
      await at.next("Off", system);
      const both = PLACES.map((place) => `${place}/tide`);
      expect(libraryOwnWaits(...both)).toContain(
        "something else is at .claude/skills/tide and at .agents/skills/tide in the bot's folder. Move or delete them,",
      );
      expect(await at.waits(system), system).toEqual(waits(at, libraryOwnWaits(...both)));
      for (const path of at.paths) rmSync(path, { recursive: true });
      await at.next(undefined, system);
      expect(await at.waits(system), system).toBeUndefined();
      expect(at.own(PLACES[0]!), system).toEqual(OWN);
    }
  });

  it.each(["win32", "linux"])(
    "#2112: on %s a shared skill's copy in the way of a bot's own skill is said to be on, never to be deleted, and off or renamed the bot's own comes back, a copy the bot changed only once off",
    async (system) => {
      for (const changed of [false, true]) {
        for (const end of ["off", "renamed"]) {
          const at = await withOwn("skills/tide");
          at.give();
          await at.run();
          const bot = { ...at, ...linked(at) };
          if (system === "linux") for (const path of bot.paths) rmSync(path);
          rmSync(bot.paths[1]!, { force: true });
          at.put(`${PLACES[1]}/tide/SKILL.md`, "Newer.\n");
          await bot.next("Rename", system);
          const second = {
            name: "tide",
            description: "Tides.",
            text: "Second.",
            botIds: ["bot-2"],
          };
          const { skillId, versionId } = valueOf(
            at.call("library.share", { ...second, archiveOwn: true }),
          );
          await bot.next(undefined, system);
          if (changed) at.put("skills/tide/SKILL.md", main("Changed."));
          const said = `${changed} ${end}`;
          const why = (changed ? libraryOwnCopy : libraryOwnShared)("tide");
          expect(await at.waits(system), said).toEqual(waits(at, why));
          expect(at.why(at.tide.id), said).toBe(libraryOwnShared("tide"));
          if (end === "renamed") {
            valueOf(at.call("library.rename", { skillId, versionId, name: "tidal" }));
            if (changed) {
              // It keeps its place under the old name, also after a run.
              await bot.next(undefined, system);
              expect(await at.waits(system), said).toEqual(waits(at, libraryOwnCopy("tidal")));
            }
          }
          if (end === "off" || changed)
            valueOf(at.call("library.switch", { skillId, botId: "bot-2", on: false }));
          // Renamed, the newer one came back with that run, and is in the way now.
          const isBack = end === "renamed" && changed;
          const now = isBack ? libraryOwnWaits(`${PLACES[1]}/tide`) : LIBRARY_OWN_NEXT_RUN;
          expect(await at.waits(system), said).toEqual(waits(at, now));
          // The newer one, which stood aside for the second, comes back as that one goes.
          await bot.next(undefined, system);
          rmSync(join(at.folder(), PLACES[1]!, "tide"), { recursive: true });
          await bot.next(undefined, system);
          expect(at.mine(), said).toBe(MINE);
          expect(await at.waits(system), said).toBeUndefined();
        }
      }
    },
  );

  it.each(["win32", "linux"])(
    "#2112: on %s a renamed skill's copy that the bot changed is said to be in the place of the bot's own skill, which comes back once that one is off",
    async (system) => {
      const at = await aside("skills");
      if (system === "linux") for (const path of at.paths) rmSync(path);
      at.put("skills/tide/SKILL.md", main("Changed."));
      await at.next("Rename", system);
      for (const when of ["after the rename", "after another run"]) {
        expect(await at.waits(system), when).toEqual(waits(at, libraryOwnCopy("tides")));
        // The run says the same.
        expect(at.why(at.tide.id), when).toBe(libraryOwnCopy("tides"));
        await at.next(undefined, system);
      }
      await at.next("Off", system);
      expect(await at.waits(system)).toBeUndefined();
      expect(at.own("skills")).toEqual(OWN);
      expect(Object.values(at.archived())).toContain(main("Changed."));

      // One it didn't change stays only while the new name is taken: the run says that instead.
      const other = await aside("skills");
      if (system === "linux") for (const path of other.paths) rmSync(path);
      other.put("skills/tides/SKILL.md", "Another.\n");
      await other.next("Rename", system);
      expect(other.why(other.tide.id)).toBe(LIBRARY_COPY_TAKEN);
      expect(await other.waits(system)).toBeUndefined();
    },
  );

  it.each(["readdirSync", "lstatSync", "both"] as const)(
    "#2112: on Windows what waits is still said while `skills` can't be looked in (%s), and that it can't be checked when nothing else is known",
    async (what) => {
      onTestFinished(() => void (disk.shut = undefined));
      for (const places of [[PLACES[0]!], ["skills", PLACES[0]!]]) {
        const at = await aside(...places);
        at.off();
        const shut = { path: join(at.folder(), "skills"), what };
        disk.shut = shut;
        expect(await at.waits(), what).toEqual(waits(at, libraryOwnUnchecked("skills")));
        disk.shut = undefined;
        rmSync(at.paths[1]!);
        at.put(`${PLACES[1]}/tide/SKILL.md`, "Newer.\n");
        disk.shut = shut;
        expect(await at.waits(), what).toEqual(waits(at, libraryOwnWaits(`${PLACES[1]}/tide`)));
        disk.shut = undefined;
      }
    },
  );

  it("#2112: what waits is still said when it can't be told whether the bot's program sees the newer skill", async () => {
    for (const how of ["a link", "shut"]) {
      onTestFinished(() => void (disk.shut = undefined));
      const at = await aside(PLACES[1]!);
      for (const path of at.paths) rmSync(path);
      const agents = join(at.folder(), PLACES[1]!);
      if (how === "a link") {
        rmSync(agents, { recursive: true });
        symlinkSync(tempDir("elsewhere-"), agents);
      }
      // Something in its place holds it back while the shared one takes its new name.
      else at.put(`${PLACES[1]}/tide/SKILL.md`, "Newer.\n");
      await at.next("Rename", "linux");
      if (how === "shut") rmSync(join(agents, "tide"), { recursive: true });
      at.put("skills/tide/SKILL.md", main("Newer."));
      if (how === "shut") disk.shut = { path: agents, what: "both" };
      expect(await at.waits("linux"), how).toEqual(waits(at, libraryOwnWaits("skills/tide")));
    }
  });

  it("#2112: two of a bot's own with one name that wait are said once, with all that is in the way", async () => {
    const at = await aside(...PLACES);
    for (const path of at.paths) rmSync(path);
    for (const place of PLACES) at.put(`${place}/tide/SKILL.md`, "Newer.\n");
    await at.next("Off");
    const both = PLACES.map((place) => `${place}/tide`);
    expect(await at.waits()).toEqual(waits(at, libraryOwnWaits(...both)));
  });

  it("#2112: on Windows the engine's own link is named only when nothing else is in the way", async () => {
    const at = await aside(PLACES[0]!);
    rmSync(at.paths[1]!);
    disk.before = (what, path) => {
      if (what === "renameSync" && path.includes("archive")) throw new Error("Held open.");
    };
    onTestFinished(() => void (disk.before = undefined));
    await at.next("Off");
    disk.before = undefined;
    at.put("skills/tide/SKILL.md", main("Newer."));
    junction(at.shared, at.paths[0]!);
    expect(await at.waits()).toEqual(waits(at, libraryOwnWaits("skills/tide")));
    rmSync(at.shared, { recursive: true });
    expect(await at.waits()).toEqual(waits(at, libraryOwnWaits(`${PLACES[0]}/tide`)));
  });

  it("#2112: who may not change the bot is told that its own skill waits, with no path, and not what a deleted one was called", async () => {
    for (const action of ["Off", "Delete"] as const) {
      const at = await aside(PLACES[1]!);
      for (const path of at.paths) rmSync(path);
      at.put(`${PLACES[1]}/tide/SKILL.md`, "Newer.\n");
      await at.next(action, "linux");
      const ask = async (allowed: "operate" | "manage") => {
        const caller = { from: { deviceId: "d1", allowed } } as never;
        const read = at.library.readers["library.own"];
        return valueOf<{ waiting?: unknown }>(await read({ botId: "bot-2" }, undefined, caller))
          .waiting;
      };
      expect(await ask("manage"), action).toEqual(waits(at, libraryOwnWaits(`${PLACES[1]}/tide`)));
      const known = action === "Delete" ? {} : { skillId: at.tide.id, name: "tide" };
      expect(await ask("operate"), action).toEqual([
        { botId: "bot-2", ...known, why: LIBRARY_OWN_KEPT },
      ]);
    }
  });

  it("#2112: who may not change the bot is told in short why a shared skill waits, and also whether that is about the bot's own", async () => {
    const both = async (at: Pick<ReturnType<typeof setUp>, "library" | "tide">) => {
      const as = async (allowed: "operate" | "manage") => {
        const caller = { from: { deviceId: "d1", allowed } } as never;
        const answer = await at.library.readers["library.skills"]({}, undefined, caller);
        const { skills } = valueOf<{ skills: { id: string; bots: SkillStanding[] }[] }>(answer);
        const { bots } = skills.find(({ id }) => id === at.tide.id)!;
        return bots.find(({ botId }) => botId === "bot-2");
      };
      return [await as("manage"), await as("operate")];
    };
    // Its own can't go back, so the shared one is still there too.
    const own = await aside(PLACES[1]!);
    rmSync(own.paths[1]!);
    own.put(`${PLACES[1]}/tide/SKILL.md`, "Newer.\n");
    await own.next("Undo");
    const waiting = { on: false, leftOwn: true };
    expect(await both(own)).toMatchObject([
      { ...waiting, left: libraryOwnWaits(`${PLACES[1]}/tide`) },
      { ...waiting, left: LIBRARY_OWN_KEPT },
    ]);
    // Something else is where its copy was.
    const off = setUp();
    await off.run();
    rmSync(join(off.folder(), "skills/tide"), { recursive: true });
    writeFileSync(join(off.folder(), "skills/tide"), "Newer.\n");
    await linked(off).next("Off");
    const [told, short] = await both(off);
    expect(told?.left).not.toContain("because");
    expect(short).toEqual(told);
    // A reason with no path is the same for everyone.
    expect(inShort(LIBRARY_COPY_DISK_FULL)).toBe(LIBRARY_COPY_DISK_FULL);
    expect(inShort(LIBRARY_OWN_NEXT_RUN)).toBe(LIBRARY_OWN_NEXT_RUN);
    expect(inShort(libraryCopyBlocked("skills/tide"))).toBe("This skill couldn't be removed.");
    expect(inShort(libraryOwnCopy("moon"))).toBe(LIBRARY_OWN_KEPT);
    expect(inShort(libraryOwnShared("moon"))).toBe(LIBRARY_OWN_KEPT);
  });

  it("#2112: an app is told that a newer skill isn't seen only when the bot's own program can't see it", async () => {
    for (const [place, unseen] of [
      [PLACES[0]!, {}],
      [PLACES[1]!, { unseenBy: "codex" }],
    ] as const) {
      const at = await aside(place);
      for (const path of at.paths) rmSync(path);
      onTestFinished(() => void (disk.before = undefined));
      disk.before = (what, _path, to) => {
        if (what === "renameSync" && to === join(at.folder(), place, "tide"))
          throw new Error("Held open.");
      };
      await at.next("Off");
      disk.before = undefined;
      expect(await at.waits()).toEqual(waits(at, LIBRARY_OWN_NEXT_RUN));
      at.put("skills/tide/SKILL.md", main("Newer."));
      expect(await at.waits()).toEqual(waits(at, libraryOwnWaits("skills/tide"), unseen));
      // The next run links it elsewhere, and a junction to it shows it to the program.
      expect(await at.waits("linux")).toEqual(waits(at, libraryOwnWaits("skills/tide")));
      junction(at.shared, join(at.folder(), place, "tide"));
      expect(await at.waits()).toEqual([
        expect.not.objectContaining({ unseenBy: expect.anything() }),
      ]);
    }
  });

  it("#2112: a bot's own skill found in one folder is asked about though another can't be listed, also with the shared copy still there, and the yes is kept", async () => {
    onTestFinished(() => void (disk.shut = undefined));
    for (const copyThere of [false, true]) {
      for (const place of PLACES) {
        const at = copyThere ? setUp() : await withOwn(`${place}/tide`);
        const own = join(at.folder(), place, "tide");
        if (copyThere) {
          await at.run();
          // Off, and on again before the bot's next run.
          at.off();
          rmSync(own, { recursive: true, force: true });
          at.put(`${place}/tide/SKILL.md`, MINE);
        }
        const said = `${place}, ${copyThere}`;
        const path = join(
          at.folder(),
          PLACES.find((each) => each !== place)!,
        );
        const ask = { skillId: at.tide.id, botId: "bot-2", on: true };
        disk.shut = { path, what: "readdirSync" };
        const refused = { refused: libraryOwnSkill(["Two"], "tide"), kind: "own-skill" };
        expect(at.call("library.switch", ask), said).toEqual({ ...refused, botIds: ["bot-2"] });
        expect(at.on(at.tide.id), said).toEqual(["bot-1"]);
        valueOf(at.call("library.switch", { ...ask, archiveOwn: true }));
        await at.library.copies.place("bot-2", "shut", false);
        expect(readFileSync(join(own, "SKILL.md"), "utf8"), said).toBe(MINE);
        disk.shut = undefined;
        await at.run();
        expect(at.why(at.tide.id), said).toBeUndefined();
        expect(at.skills(), said).toEqual(copy("One."));
        expect(Object.values(at.archived()), said).toEqual([MINE]);
      }
    }
  });

  it("#2112: while a folder can't be looked in and no skill of the name was found, a switch on is refused with the folder, a yes included, and changes nothing", async () => {
    onTestFinished(() => void (disk.shut = undefined));
    const shut = [
      ...PLACES.map((at) => ({ at, what: "readdirSync", place: at }) as const),
      ...PLACES.map((at) => ({ at, what: "lstatSync", place: at }) as const),
      { at: ".agents", what: "both", place: PLACES[1]! },
    ] as const;
    for (const { at: way, what, place } of shut) {
      for (const archiveOwn of [false, true]) {
        const at = await withOwn(`${place}/tide`);
        const said = `${what} at ${way}, ${archiveOwn}`;
        disk.shut = { path: join(at.folder(), way), what };
        const ask = { ...at.ask, ...(archiveOwn && { archiveOwn }) };
        const refused = { refused: libraryOnUnchecked("Two", way) };
        expect(at.call("library.switch", ask), said).toEqual(refused);
        expect(at.on(at.tide.id), said).toEqual(["bot-1"]);
        await at.library.copies.place("bot-2", "shut", false);
        disk.shut = undefined;
        expect(at.skills(), said).toEqual({});
        expect(at.mine(), said).toBe(MINE);
        // Then it is asked as ever, and a yes is enough once.
        expect(at.call("library.switch", at.ask), said).toHaveProperty("kind", "own-skill");
        at.give();
        await at.run();
        expect(at.skills(), said).toEqual(copy("One."));
        expect(Object.values(at.archived()), said).toEqual([MINE]);
      }
    }
  });

  it("#2112: while `skills` itself can't be looked in, the shared copy still there, a switch on is refused with that folder, a yes included, and nothing is touched", async () => {
    onTestFinished(() => void (disk.shut = undefined));
    const shut = [
      { way: "skills", what: "readdirSync", yes: [false, true] },
      // Its list says that nothing else of the name is there: only a yes asks what became of the copy.
      { way: "skills", what: "lstatSync", yes: [true] },
      { way: ".", what: "both", yes: [false, true] },
    ] as const;
    for (const { way, what, yes } of shut) {
      for (const archiveOwn of yes) {
        const at = setUp();
        await at.run();
        // Off, and on again before the bot's next run.
        at.off();
        const said = `${what} at ${way}, ${archiveOwn}`;
        disk.shut = { path: join(at.folder(), way), what };
        const ask = { skillId: at.tide.id, botId: "bot-2", on: true };
        const refused = { refused: libraryOnUnchecked("Two", "skills") };
        expect(
          at.call("library.switch", { ...ask, ...(archiveOwn && { archiveOwn }) }),
          said,
        ).toEqual(refused);
        expect(at.on(at.tide.id), said).toEqual(["bot-1"]);
        disk.shut = undefined;
        expect(at.skills(), said).toEqual(copy("One."));
        expect(at.call("library.switch", ask), said).toHaveProperty("value");
        await at.run();
        expect(at.skills(), said).toEqual(copy("One."));
        expect(at.archived(), said).toEqual({});
      }
    }
  });

  it("#2112: with a file or a link in place of `skills`, a switch on asks about the bot's own skill beside it, and with none names the folder", async () => {
    for (const kind of ["file", "link"] as const) {
      for (const place of PLACES) {
        const at = await withOwn(`${place}/tide`);
        const said = `${kind}, ${place}`;
        const own = join(at.folder(), place, "tide");
        const skills = join(at.folder(), "skills");
        const elsewhere = join(at.home, "elsewhere");
        mkdirSync(elsewhere);
        rmSync(skills, { recursive: true, force: true });
        if (kind === "file") writeFileSync(skills, "Not a folder.");
        else symlinkSync(elsewhere, skills);
        const refused = { refused: libraryOwnSkill(["Two"], "tide"), kind: "own-skill" };
        expect(at.call("library.switch", at.ask), said).toEqual({ ...refused, botIds: ["bot-2"] });
        expect(at.on(at.tide.id), said).toEqual(["bot-1"]);
        // The yes is kept, and nothing moves until the folder is one again.
        at.give();
        await at.run();
        expect(at.why(at.tide.id), said).toBe(LIBRARY_COPY_UNWRITABLE);
        expect(readFileSync(join(own, "SKILL.md"), "utf8"), said).toBe(MINE);
        expect(readdirSync(elsewhere), said).toEqual([]);
        rmSync(skills);
        await at.run();
        expect(at.why(at.tide.id), said).toBeUndefined();
        expect(at.skills(), said).toEqual(copy("One."));
        expect(Object.values(at.archived()), said).toEqual([MINE]);
      }
      const at = await withOwn(".claude/skills/other");
      const skills = join(at.folder(), "skills");
      rmSync(skills, { recursive: true, force: true });
      if (kind === "file") writeFileSync(skills, "Not a folder.");
      else symlinkSync(at.home, skills);
      for (const archiveOwn of [false, true])
        expect(at.call("library.switch", { ...at.ask, archiveOwn }), kind).toEqual({
          refused: libraryOnUnchecked("Two", "skills"),
        });
      expect(at.on(at.tide.id), kind).toEqual(["bot-1"]);
    }
  });

  it("#2112: a switch on for a bot whose folder has gone asks nothing and makes no folder, and a skill of its own is still there once the folder is back", async () => {
    for (const archiveOwn of [false, true]) {
      const at = await withOwn();
      const bots = join(at.home, "bots");
      const entry = removeBot(bots, "bot-2", 5);
      expect(at.call("library.switch", { ...at.ask, archiveOwn })).toHaveProperty("value");
      expect(at.on(at.tide.id)).toEqual(["bot-1", "bot-2"]);
      expect(existsSync(at.folder())).toBe(false);
      restoreBot(bots, entry);
      await at.run();
      // Nobody was asked about it, so the name stays the bot's own.
      expect(at.mine()).toBe(MINE);
      expect(at.why(at.tide.id)).toBe(LIBRARY_COPY_TAKEN);
      expect(at.archived()).toEqual({});
    }
  });

  it("#2112: a run puts no shared copy beside a skill of the bot's own in a folder that can't be looked in, and says which folder that is", async () => {
    onTestFinished(() => void (disk.shut = undefined));
    const shut = [
      ...PLACES.map((way, at) => ({ way, what: "lstatSync", place: PLACES[at]! }) as const),
      { way: ".claude", what: "both", place: PLACES[0]! },
      { way: ".agents", what: "both", place: PLACES[1]! },
    ] as const;
    for (const { way, what, place } of shut) {
      const said = `${what} at ${way}`;
      const at = await withOwn(".claude/skills/other");
      // On while nothing of its name is there; the bot makes its own before the run.
      valueOf(at.call("library.switch", at.ask));
      at.put(`${place}/tide/SKILL.md`, MINE);
      disk.shut = { path: join(at.folder(), way), what };
      await at.library.copies.place("bot-2", "shut", false);
      disk.shut = undefined;
      expect(at.skills(), said).toEqual({});
      expect(at.why(at.tide.id), said).toBe(libraryCopyUnchecked(way));
      await at.run();
      expect(at.skills(), said).toEqual({});
      expect(at.why(at.tide.id), said).toBe(LIBRARY_COPY_TAKEN);
      expect(readFileSync(join(at.folder(), place, "tide/SKILL.md"), "utf8"), said).toBe(MINE);
    }
  });

  it("#2112: a removed skill that can't be brought back while a folder can't be checked says which, changes nothing, and comes back after", async () => {
    onTestFinished(() => void (disk.shut = undefined));
    const cases = [
      ...(["readdirSync", "lstatSync"] as const).flatMap((what) =>
        ["skills", ...PLACES].map((place) => ({ what, place, named: place })),
      ),
      { what: "both", place: "archive", named: "archive" },
      { what: "both", place: "archive/skills", named: "archive/skills" },
    ] as const;
    for (const { what, place, named } of cases) {
      const at = setUp();
      await at.run();
      const { archived } = valueOf(at.fromApp("bot.skill.remove", { name: "tide" }));
      mkdirSync(join(at.folder(), "archive/skills"), { recursive: true });
      // One entry of the name, which is all that is looked at in a folder.
      const entry = place.startsWith("archive") ? undefined : join(at.folder(), place, "tide");
      if (entry) mkdirSync(entry, { recursive: true });
      const said = `${what} in ${place}`;
      disk.shut = { path: join(at.folder(), place), what };
      const answer = at.fromApp("bot.skill.undo", { archived });
      disk.shut = undefined;
      expect(answer, said).toMatchObject({ refused: libraryBackUnchecked(named) });
      expect(at.on(at.tide.id), said).toEqual(["bot-1"]);
      if (entry) rmSync(entry, { recursive: true });
      expect(at.skills(), said).toEqual({});
      valueOf(at.fromApp("bot.skill.undo", { archived }));
      expect(at.skills(), said).toEqual(copy("One."));
    }
  });

  it("#2112: one that is the shared skill in every file gives way without a question only when every folder could be looked in", async () => {
    onTestFinished(() => void (disk.shut = undefined));
    const at = await withOwn(".claude/skills/tide");
    const shared = at.skills("bot-1");
    for (const [path, text] of Object.entries(shared))
      at.put(
        `.claude/skills/${path}`,
        text.replace(/^runs:/, ""),
        text.startsWith("runs:") ? 0o755 : 0o644,
      );
    disk.shut = { path: join(at.folder(), PLACES[1]!), what: "readdirSync" };
    const refused = { refused: libraryOnUnchecked("Two", PLACES[1]!) };
    expect(at.call("library.switch", at.ask)).toEqual(refused);
    disk.shut = undefined;
    expect(at.call("library.switch", at.ask)).toHaveProperty("value");
  });

  it("#2112: a share names the first bot and folder that can't be looked in, and nothing is shared", async () => {
    onTestFinished(() => void (disk.shut = undefined));
    const at = setUp();
    await at.run();
    const list = () => at.db.prepare("SELECT count(*) AS n FROM library_skills").get()!.n;
    const before = list();
    disk.shut = { path: join(at.folder(), PLACES[0]!), what: "readdirSync" };
    const moon = { name: "moon", description: "x", text: "Up.", botIds: ["bot-1", "bot-2"] };
    const refused = { refused: libraryOnUnchecked("Two", PLACES[0]!) };
    expect(refused.refused).toBe(
      "Clawtrate can't turn this skill on for Two yet, because it can't check .claude/skills in the bot's folder. It may be a file, a link, or a folder that can't be opened. Nothing was changed. Try again once Clawtrate can open that folder.",
    );
    expect(at.call("library.share", moon)).toEqual(refused);
    expect(list()).toBe(before);
    disk.shut = undefined;
    expect(at.call("library.share", moon)).toHaveProperty("value");
  });

  it("#2112: turned on again before an Undo brought the bot's own skill back, a shared one is refused while a folder can't be looked in, and the next run still brings it back", async () => {
    onTestFinished(() => void (disk.shut = undefined));
    for (const place of PLACES) {
      const at = await withOwn(`${PLACES[0]}/tide`);
      at.give();
      await at.run();
      at.undo();
      disk.shut = { path: join(at.folder(), place), what: "readdirSync" };
      const refused = { refused: libraryOnUnchecked("Two", place) };
      expect(at.call("library.switch", at.ask), place).toEqual(refused);
      disk.shut = undefined;
      expect(at.on(at.tide.id), place).toEqual(["bot-1"]);
      await at.run();
      expect(at.mine(), place).toBe(MINE);
      expect(at.skills(), place).toEqual({});
      expect(at.archived(), place).toEqual({});
    }
  });

  it("#2112: a skill is turned off, and its copy goes, also while a folder can't be looked in", async () => {
    onTestFinished(() => void (disk.shut = undefined));
    for (const what of ["readdirSync", "lstatSync"] as const) {
      for (const place of PLACES) {
        const at = setUp();
        await at.run();
        disk.shut = { path: join(at.folder(), place), what };
        at.off();
        expect(at.on(at.tide.id), `${place}, ${what}`).toEqual(["bot-1"]);
        await at.library.copies.place("bot-2", "shut", false);
        disk.shut = undefined;
        expect(at.skills(), `${place}, ${what}`).toEqual({});
      }
    }
  });

  it("#2112: when the place changes right before the junction goes, Windows says what is known of it then", async () => {
    onTestFinished(() => void (disk.looking = undefined));
    for (const action of ACTIONS) {
      for (const what of ["a link", "nothing"]) {
        const at = await aside(PLACES[0]!);
        const [path, kept] = [at.paths[0]!, at.archived()];
        const place = join(at.folder(), PLACES[0]!);
        let looks = 0;
        disk.looking = (looked) => {
          if (looked !== path || ++looks !== 2) return;
          if (what === "nothing") return rmSync(path);
          renameSync(place, join(at.home, "moved"));
          junction(tempDir("other-place-"), place);
        };
        await at.next(action);
        disk.looking = undefined;
        expect(looks).toBe(2);
        if (what === "a link") {
          expect(at.why(at.tide.id), action).toBe(libraryOwnUnchecked(PLACES[0]!));
          expect(at.archived(), action).toEqual(kept);
          expect(tree(place), action).toEqual({});
          rmSync(place);
        } else if (action === "Undo") {
          expect(at.why(at.tide.id)).toBe(LIBRARY_COPY_CHANGING);
          expect(at.skills()).toEqual(copy("One."));
        }
        await at.next();
        expect(at.why(at.tide.id), `${action}, ${what}`).toBeUndefined();
        expect(at.own(PLACES[0]!), `${action}, ${what}`).toEqual(OWN);
      }
    }
  });

  it.each(
    ["win32", "linux"].flatMap((system) =>
      ([...ACTIONS, "Rename"] as const).flatMap((action) =>
        PLACES.map((place) => [system, action, place] as const),
      ),
    ),
  )(
    "#2112: on %s, %s brings the bot's other original back though the one in %s is held open, and the next run brings that one",
    async (system, action, place) => {
      onTestFinished(() => void (disk.before = undefined));
      onTestFinished(() => void vi.unstubAllGlobals());
      const at = await aside(...PLACES);
      const [held, free] = place === PLACES[0] ? [0, 1] : [1, 0];
      const texts = [OWN, { "SKILL.md": "The other.\n" }];
      // A junction with a whole path is no link of the engine's there.
      if (system === "linux") for (const path of at.paths) rmSync(path);
      disk.before = (what, _path, to) => {
        if (what === "renameSync" && to === at.paths[held]) throw new Error("Held open.");
      };
      await at.next(action, system);
      disk.before = undefined;
      const skills = action === "Rename" ? copy("One.", "tides") : {};
      expect(at.why(at.tide.id)).toBe(LIBRARY_COPY_UNWRITABLE);
      expect(at.skills()).toEqual(skills);
      expect(at.own(PLACES[free]!)).toEqual(texts[free]);
      expect(Object.values(at.archived())).toEqual(Object.values(texts[held]!));
      // The record says so too: that one alone still waits.
      const { value } = at.db
        .prepare("SELECT value FROM meta WHERE key = ?")
        .get(libraryOwnKey("bot-2")) as { value: string };
      const { entries } = JSON.parse(value)[at.tide.id] as { entries: { at: string }[] };
      expect(entries.map((entry) => entry.at)).toEqual([`${place}/tide`]);
      // The engine's links, as the run goes on.
      vi.stubGlobal("process", Object.create(process, { platform: { value: system } }));
      const waiting = () => at.library.copies.waiting("bot-2");
      await linkBotSkills(join(at.home, "bots"), "bot-2", {}, undefined, waiting);
      vi.unstubAllGlobals();
      if (system === "win32") expect(existsSync(at.paths[held]!)).toBe(false);
      await at.next(undefined, system);
      expect(at.why(at.tide.id)).toBeUndefined();
      expect(PLACES.map(at.own)).toEqual(texts);
      expect(at.paths.map((path) => lstatSync(path).isDirectory())).toEqual([true, true]);
      expect(at.archived()).toEqual({});
      expect(at.skills()).toEqual(skills);
    },
  );

  it.each(["win32", "linux"])(
    "#2112: when the copy the bot changed can't go back, its older original doesn't take that place (%s)",
    async (system) => {
      onTestFinished(() => void (disk.before = undefined));
      const at = await withOwn();
      at.give();
      await at.run();
      at.put("skills/tide/SKILL.md", main("Edited."));
      at.give();
      await at.run();
      expect(Object.values(at.archived()).sort()).toEqual(
        [MINE, main("Edited."), "runs:echo tide\n"].sort(),
      );
      // Under another name, the shared one keeps neither of them aside.
      at.rename("tides");
      at.undo();
      const { next } = linked(at);
      for (const place of PLACES) rmSync(join(at.folder(), place, "tide"));
      const kept = at.archived();
      const tried: string[] = [];
      const own = join(at.folder(), "skills/tide");
      disk.before = (what, from, to) => {
        if (what !== "renameSync" || to !== own || !from.includes("/archive/")) return;
        tried.push(readFileSync(join(from, "SKILL.md"), "utf8"));
        if (tried.length === 1) throw new Error("Held open.");
      };
      await next(undefined, system);
      disk.before = undefined;
      expect(tried).toEqual([main("Edited.")]);
      expect(at.archived()).toEqual(kept);
      expect(existsSync(own)).toBe(false);
      await next(undefined, system);
      expect(readFileSync(join(own, "SKILL.md"), "utf8")).toBe(main("Edited."));
      expect(Object.values(at.archived())).toEqual([MINE]);
    },
  );

  it("#2112: of an original whose place is taken and one that can't be moved, the first is told, whichever comes first", async () => {
    onTestFinished(() => void (disk.before = undefined));
    for (const action of ["Off", "Delete", "Rename"] as const) {
      for (const [held, taken] of [
        [0, 1],
        [1, 0],
      ] as const) {
        const at = await aside(...PLACES);
        junction(otherSkill(), at.paths[taken]!);
        const kept = at.archived();
        disk.before = (what, _path, to) => {
          if (what === "renameSync" && to === at.paths[held]) throw new Error("Held open.");
        };
        await at.next(action);
        disk.before = undefined;
        expect(at.why(at.tide.id), action).toBe(libraryOwnWaits(`${PLACES[taken]}/tide`));
        expect(at.archived(), action).toEqual(kept);
        rmSync(at.paths[taken]!);
        await at.next();
        expect(at.why(at.tide.id), action).toBeUndefined();
        expect(PLACES.map(at.own), action).toEqual([OWN, { "SKILL.md": "The other.\n" }]);
      }
    }
  });

  it("#2112: Windows says what to delete when something else is where the copy of a skill that is off was", async () => {
    const at = setUp();
    await at.run();
    const path = join(at.folder(), "skills/tide");
    rmSync(path, { recursive: true });
    writeFileSync(path, "Newer.\n");
    await linked(at).next("Off");
    expect(at.why(at.tide.id)).toBe(libraryCopyBlocked("skills/tide"));
    expect(readFileSync(path, "utf8")).toBe("Newer.\n");
    rmSync(path);
    await linked(at).next();
    expect(at.why(at.tide.id)).toBeUndefined();
    expect(at.row(at.tide.id)).toBeUndefined();
  });

  it.each(["a junction to the other agent's folder", "a junction elsewhere", "a file", "a folder"])(
    "#2112: Windows leaves %s where the bot's own skill stood, and that one waits in the archive",
    async (what) => {
      for (const action of ACTIONS) {
        const at = await aside(PLACES[1]!);
        const [other, path] = at.paths as [string, string];
        const target = what === "a junction elsewhere" ? otherSkill() : other;
        // The other agent's leads on to the shared copy, so its folder is the very same.
        if (what.startsWith("a junction")) junction(target, path);
        else {
          rmSync(path);
          if (what === "a folder") mkdirSync(path);
          writeFileSync(what === "a folder" ? join(path, "SKILL.md") : path, "Newer.\n");
        }
        const [before, archived] = [lstatSync(path).ino, at.archived()];
        await at.next(action);
        expect(at.why(at.tide.id), action).toBe(libraryOwnWaits(".agents/skills/tide"));
        expect(at.archived(), action).toEqual(archived);
        expect(at.skills(), action).toEqual(action === "Undo" ? copy("One.") : {});
        expect(lstatSync(path).ino, action).toBe(before);
        if (what === "a file") expect(readFileSync(path, "utf8"), action).toBe("Newer.\n");
        else if (what === "a folder")
          expect(tree(path), action).toEqual({ "SKILL.md": "Newer.\n" });
        else expect(readlinkSync(path), action).toBe(target);
        if (what === "a junction elsewhere") {
          expect(tree(target), action).toEqual({ "SKILL.md": "Other.\n" });
        }
      }
    },
  );

  it("#2112: Windows never looks through a link where the bot's own skill stood, only at the link", async () => {
    onTestFinished(() => void (disk.through = disk.looking = undefined));
    for (const action of [...ACTIONS, "Rename"] as const) {
      for (const what of ["the shared copy", "elsewhere", "elsewhere before the last check"]) {
        const at = await aside(PLACES[0]!);
        const path = at.paths[0]!;
        const target = otherSkill();
        if (what === "elsewhere") junction(target, path);
        let looks = 0;
        disk.looking = (looked) => {
          if (looked !== path) return;
          looks += 1;
          if (looks === lastLook(action) && what === "elsewhere before the last check")
            junction(target, path);
        };
        disk.through = { root: at.folder(), calls: [] };
        await at.next(action);
        const { calls } = disk.through;
        disk.through = disk.looking = undefined;
        expect(calls, `${action}, ${what}`).toEqual([]);
        // One that says it leads elsewhere is told by that alone.
        expect(looks, `${action}, ${what}`).toBe(what === "elsewhere" ? 0 : lastLook(action));
        expect(at.why(at.tide.id) === undefined, what).toBe(what === "the shared copy");
      }
    }
  });

  it.each(["win32", "linux"])(
    "#2112: after a rename that was cut short, nothing looks through a link at the shared skill's old name (%s)",
    async (system) => {
      onTestFinished(() => void (disk.through = undefined));
      onTestFinished(() => void vi.unstubAllGlobals());
      const at = setUp();
      await at.run();
      at.rename("tides");
      let cut = 0;
      for (const home of await stopsOf(at)) {
        const next = open(home);
        const old = join(next.folder(), "skills/tide");
        // The new name is there, and the old one is out of its place.
        if (existsSync(old) || !existsSync(join(next.folder(), "skills/tides"))) continue;
        cut += 1;
        const target = otherSkill();
        junction(target, old);
        vi.stubGlobal("process", Object.create(process, { platform: { value: system } }));
        disk.through = { root: next.folder(), calls: [] };
        await next.library.copies.place("bot-2", "next", false);
        const { calls } = disk.through;
        disk.through = undefined;
        vi.unstubAllGlobals();
        expect(calls).toEqual([]);
        expect(next.why(at.tide.id)).toBeUndefined();
        expect(next.skills()).toEqual({ ...copy("One.", "tides"), tide: "link" });
        expect(readlinkSync(old)).toBe(target);
        expect(tree(target)).toEqual({ "SKILL.md": "Other.\n" });
        // The engine's own links to the old name go with it; on Windows they stay.
        if (system === "win32") continue;
        for (const place of PLACES) expect(tree(join(next.folder(), place))).toEqual({});
      }
      expect(cut).toBeGreaterThan(0);
    },
  );

  it.each(
    ["win32", "linux"].flatMap((system) => [
      [system, "archive"],
      [system, "archive/skills"],
    ]),
  )(
    "#2112: on %s nothing looks through a link at %s, and the bot's own skill there isn't forgotten",
    async (system, link) => {
      onTestFinished(() => void (disk.through = undefined));
      onTestFinished(() => void vi.unstubAllGlobals());
      for (const action of [...ACTIONS, "Rename"] as const) {
        const at = await aside(PLACES[0]!);
        const [archive, kept, target] = [
          join(at.folder(), link),
          join(at.home, "kept"),
          tempDir("other-archive-"),
        ];
        const archived = at.archived();
        for (const path of at.paths) rmSync(path);
        mkdirSync(join(target, "skills"));
        renameSync(archive, kept);
        junction(target, archive);
        disk.through = { root: at.folder(), calls: [] };
        await at.next(action, system);
        // A newer one of that name, which an original that waits keeps out of its own place.
        // An Undo does nothing by halves.
        const whole = action === "Undo";
        if (whole) expect(at.skills()).toEqual(copy("One."));
        else at.put("skills/tide/SKILL.md", main("Newer."));
        vi.stubGlobal("process", Object.create(process, { platform: { value: system } }));
        const waiting = () => at.library.copies.waiting("bot-2");
        await linkBotSkills(join(at.home, "bots"), "bot-2", {}, undefined, waiting);
        vi.unstubAllGlobals();
        const { calls } = disk.through;
        disk.through = undefined;
        expect(calls, action).toEqual([]);
        expect(at.why(at.tide.id), action).toBeDefined();
        expect(tree(target), action).toEqual({});
        expect(existsSync(at.paths[1]!), action).toBe(true);
        if (system === "win32") expect(existsSync(at.paths[0]!), action).toBe(false);
        // With the archive back, so is the skill.
        rmSync(archive);
        renameSync(kept, archive);
        expect(at.archived(), action).toEqual(archived);
        if (!whole) rmSync(at.shared, { recursive: true });
        for (const path of at.paths) rmSync(path, { force: true });
        await at.next(undefined, system);
        expect(at.why(at.tide.id), action).toBeUndefined();
        expect(at.own(PLACES[0]!), action).toEqual(OWN);
        expect(at.archived(), action).toEqual({});
      }
    },
  );

  it("#2112: a removed skill isn't looked for through a link at the archive, and comes back as the bot had it once that is gone", async () => {
    onTestFinished(() => void (disk.through = undefined));
    for (const link of ["archive", "archive/skills"]) {
      const at = setUp();
      await at.run();
      at.put("skills/tide/SKILL.md", main("Edited."));
      const { archived } = valueOf(at.fromApp("bot.skill.remove", { name: "tide" }));
      const [archive, kept] = [join(at.folder(), link), join(at.home, "kept")];
      renameSync(archive, kept);
      junction(tempDir("other-archive-"), archive);
      disk.through = { root: at.folder(), calls: [] };
      const answer = at.fromApp("bot.skill.undo", { archived });
      const { calls } = disk.through;
      disk.through = undefined;
      expect(calls, link).toEqual([]);
      expect(answer, link).toMatchObject({ refused: libraryBackUnchecked(link) });
      expect(at.on(at.tide.id), link).toEqual(["bot-1"]);
      expect(at.skills(), link).toEqual({});
      rmSync(archive);
      renameSync(kept, archive);
      valueOf(at.fromApp("bot.skill.undo", { archived }));
      expect(at.skills(), link).toEqual(copy("Edited."));
    }
  });

  it("#2112: Windows leaves a junction when the volume keeps no id for it or for the shared copy", async () => {
    onTestFinished(() => void (disk.ids = undefined));
    for (const ids of [{ dev: 0n }, { ino: 0n }, { ino: 0xffff_ffff_ffff_ffffn }]) {
      for (const which of ["the junction", "the shared copy"]) {
        const at = await aside(PLACES[0]!);
        const path = at.paths[0]!;
        disk.ids = { path: which === "the junction" ? path : at.shared, ...ids };
        const archived = at.archived();
        await at.next("Undo");
        disk.ids = undefined;
        expect(at.why(at.tide.id), which).toBe(libraryOwnWaits(".claude/skills/tide"));
        expect(at.archived(), which).toEqual(archived);
        expect(at.skills(), which).toEqual(copy("One."));
        expect(readlinkSync(path), which).toBe(at.shared);
        await at.next();
        expect(at.own(PLACES[0]!), which).toEqual(OWN);
      }
    }
  });

  it.each(["changed", "led to another folder", "unreadable", "held open"])(
    "#2112: Windows leaves a junction that is %s after the first check, and the bot's own skill in the archive",
    async (what) => {
      onTestFinished(() => void (disk.before = disk.looking = disk.unread = undefined));
      for (const action of ACTIONS) {
        const at = await aside(PLACES[0]!);
        const path = at.paths[0]!;
        const target = otherSkill();
        const moved = join(at.home, "moved");
        const archived = at.archived();
        let [looks, before] = [0, lstatSync(path).ino];
        disk.looking = (looked) => {
          if (looked !== path || ++looks !== 2) return;
          if (what === "changed") {
            junction(target, path);
            before = lstatSync(path).ino;
          } else if (what === "led to another folder") {
            renameSync(at.shared, moved);
            cpSync(moved, at.shared, { recursive: true });
          } else if (what === "unreadable") disk.unread = path;
        };
        disk.before = (call, removed) => {
          if (what === "held open" && call === "rmdirSync" && removed === path)
            throw new Error("Held open.");
        };
        await at.next(action);
        disk.before = disk.looking = disk.unread = undefined;
        expect(looks, action).toBe(2);
        expect(at.why(at.tide.id), action).toBe(libraryOwnWaits(".claude/skills/tide"));
        expect(at.archived(), action).toEqual(archived);
        expect(at.skills(), action).toEqual(action === "Undo" ? copy("One.") : {});
        expect(lstatSync(path).ino, action).toBe(before);
        expect(readlinkSync(path), action).toBe(what === "changed" ? target : at.shared);
        expect(tree(target), action).toEqual({ "SKILL.md": "Other.\n" });
        if (what === "led to another folder") {
          expect(Object.keys(tree(moved)).sort(), action).toEqual(["SKILL.md", "scripts/read.sh"]);
        }
        if (action !== "Undo" || what === "changed") continue;
        await at.next();
        expect(at.why(at.tide.id)).toBeUndefined();
        expect(at.own(PLACES[0]!)).toEqual(OWN);
        expect(at.archived()).toEqual({});
      }
    },
  );

  it.each(ACTIONS)(
    "#2112: after Windows %s, an original that can't go back stays in the archive, and the next run brings it back once",
    async (action) => {
      const at = await aside(PLACES[0]!);
      const archived = at.archived();
      onTestFinished(() => void (disk.before = undefined));
      disk.before = (what, _path, to) => {
        if (what === "renameSync" && to === at.paths[0]) throw new Error("Held open.");
      };
      await at.next(action);
      disk.before = undefined;
      expect(at.why(at.tide.id)).toBe(LIBRARY_COPY_UNWRITABLE);
      expect(at.archived()).toEqual(archived);
      expect(lstatSync(at.paths[0]!, { throwIfNoEntry: false })).toBeUndefined();
      for (const _ of [1, 2]) {
        await at.next();
        expect(at.why(at.tide.id)).toBeUndefined();
        expect(at.own(PLACES[0]!)).toEqual(OWN);
        expect(at.archived()).toEqual({});
      }
    },
  );

  it("#2112: Windows Undo that leaves the skill on brings the bot's own back where the shared copy makes room, and waits where it stays", async () => {
    const place = PLACES[1]!;
    for (const had of ["nothing", "a changed copy", "the shared copy"]) {
      const at = setUp();
      if (had !== "nothing") {
        await at.run();
        rmSync(join(at.folder(), place, "tide")); // The engine's link.
      }
      if (had === "a changed copy") at.put("skills/tide/SKILL.md", "Edited.\n");
      at.put(`${place}/tide/SKILL.md`, MINE);
      const ask = { skillId: at.tide.id, botId: "bot-2", on: true, archiveOwn: true };
      valueOf(at.call("library.switch", ask));
      await at.run();
      expect(at.skills(), had).toEqual(copy("One."));
      const { next, own, paths, shared } = linked(at);
      await next("Undo");
      if (had === "the shared copy") {
        expect(at.why(at.tide.id), had).toBe(libraryOwnWaits(".agents/skills/tide"));
        expect(at.skills(), had).toEqual(copy("One."));
        expect(Object.values(at.archived()), had).toEqual([MINE]);
        expect(readlinkSync(paths[1]!), had).toBe(shared);
        continue;
      }
      expect(own(place), had).toEqual({ "SKILL.md": MINE });
      expect(at.archived(), had).toEqual({});
      expect(at.skills()["tide/SKILL.md"], had).toBe(had === "nothing" ? undefined : "Edited.\n");
    }
  });

  it("#2112: Windows leaves the junction to a shared copy the bot changed, which goes to the archive beside the bot's own", async () => {
    for (const action of ACTIONS) {
      const at = await aside(PLACES[1]!);
      at.put("skills/tide/SKILL.md", "Edited.\n");
      await at.next(action);
      expect(at.why(at.tide.id), action).toBe(libraryOwnWaits(".agents/skills/tide"));
      expect(readlinkSync(at.paths[1]!), action).toBe(at.shared);
      const kept = Object.values(at.archived());
      expect(kept, action).toContain(MINE);
      expect(kept.includes("Edited.\n"), action).toBe(action !== "Undo");
      expect(at.skills()["tide/SKILL.md"], action).toBe(
        action === "Undo" ? "Edited.\n" : undefined,
      );
    }
  });

  it("#4321: two folders of the name that stood side by side both go back to where they were", async () => {
    for (const [first, second] of [PLACES, ["skills", PLACES[1]!]] as [string, string][]) {
      const at = await withOwn(`${first}/tide`);
      rmSync(join(at.folder(), second, "tide"), { force: true }); // The engine's link.
      at.put(`${second}/tide/SKILL.md`, "The other.\n");
      at.give();
      await at.run();
      expect(at.skills(), first).toEqual(copy("One."));
      expect(Object.values(at.archived()).sort(), first).toEqual([MINE, "The other.\n"]);
      at.undo();
      await at.run();
      expect(at.mine(), first).toBe(MINE);
      expect(readFileSync(join(at.folder(), second, "tide/SKILL.md"), "utf8")).toBe("The other.\n");
      expect(at.archived(), first).toEqual({});
    }
  });

  it("#4321: of two that stood side by side, each goes back once its own place is free, whatever became of the other's", async () => {
    for (const again of [0, 1]) {
      const at = await withOwn();
      const places = ["skills/tide", `${PLACES[1]}/tide`];
      rmSync(join(at.folder(), places[1]!)); // The engine's link.
      at.put(`${places[1]}/SKILL.md`, "The other.\n");
      const texts = [MINE, "The other.\n"];
      const main = (place: number) =>
        readFileSync(join(at.folder(), places[place]!, "SKILL.md"), "utf8");
      at.give();
      await at.run();
      at.off();
      // The bot has a new one where one of them stood.
      rmSync(join(at.folder(), places[again]!), { recursive: true, force: true });
      if (again === 0) rmSync(join(at.folder(), places[1]!), { force: true });
      at.put(`${places[again]}/SKILL.md`, "Newer.\n");
      for (let runs = 0; runs < 2; runs += 1) {
        await at.run();
        // At a shared one's place it is that one, changed: off, it is archived and the place is free.
        if (again === 0) expect([main(0), main(1)]).toEqual(texts);
        else {
          expect([main(0), main(1)]).toEqual([MINE, "Newer.\n"]);
          expect(Object.values(at.archived())).toEqual(["The other.\n"]);
          expect(at.why(at.tide.id)).toBe(libraryOwnWaits(".agents/skills/tide"));
        }
      }
      if (again === 0) continue;
      rmSync(join(at.folder(), places[1]!), { recursive: true });
      await at.run();
      expect([main(0), main(1)]).toEqual(texts);
      expect(at.archived()).toEqual({});
      expect(at.why(at.tide.id)).toBeUndefined();
    }
  });

  it("#4321: a skill the bot made at the name meanwhile stays, and its earlier one waits in the archive until the name is free", async () => {
    const at = await withOwn();
    at.give();
    await at.run();
    at.undo();
    const newer = join(at.folder(), PLACES[0]!, "tide");
    rmSync(newer); // The engine's link.
    at.put(`${PLACES[0]}/tide/SKILL.md`, "Newer.\n");
    await at.run();
    expect(at.skills()).toEqual({});
    expect(Object.values(at.archived())).toEqual([MINE]);
    expect(at.why(at.tide.id)).toBe(libraryOwnWaits(".claude/skills/tide"));
    expect(readFileSync(join(newer, "SKILL.md"), "utf8")).toBe("Newer.\n");
    rmSync(newer, { recursive: true });
    await at.run();
    expect(at.skills()).toEqual({ "tide/SKILL.md": MINE });
    expect(at.archived()).toEqual({});
    expect(at.why(at.tide.id)).toBeUndefined();
  });

  it("#4321: when the shared one can't be put, the bot runs with its own, and a later run does both", async () => {
    const at = await withOwn();
    at.give();
    onTestFinished(() => (disk.before = undefined));
    disk.before = (what, path, to) => {
      if (what === "renameSync" && /\.new-tide/.test(path) && to?.endsWith("tide")) {
        throw Object.assign(new Error("full"), { code: "ENOSPC" });
      }
    };
    await at.run();
    disk.before = undefined;
    expect(at.skills()).toEqual({ "tide/SKILL.md": MINE });
    expect(at.archived()).toEqual({});
    expect(at.why(at.tide.id)).toBe(LIBRARY_COPY_DISK_FULL);
    await at.run();
    expect(at.skills()).toEqual(copy("One."));
    expect(Object.values(at.archived())).toEqual([MINE]);
  });

  it("#4861: its own skill of the old name is back after a rename, also when the renamed one can't be copied", async () => {
    for (const own of ["skills/tide", ".claude/skills/tide"]) {
      const at = await withOwn(own);
      at.give();
      await at.run();
      expect([at.mine() === MINE, Object.keys(at.archived()).length]).toEqual([false, 1]);
      at.rename("boat");
      // The place in `skills/` is free once no copy stands there.
      if (own === "skills/tide") rmSync(join(at.folder(), own), { recursive: true });
      onTestFinished(() => (disk.before = undefined));
      disk.before = (what, path) => {
        if (what === "openSync" && path.includes(".new-boat"))
          throw Object.assign(new Error("full"), { code: "ENOSPC" });
      };
      await at.run();
      expect(at.why(at.tide.id), own).toBe(LIBRARY_COPY_DISK_FULL);
      expect([at.mine(), at.archived()], own).toEqual([MINE, {}]);
      disk.before = undefined;
      await at.run();
      expect(Object.keys(at.skills()), own).toContain("boat/SKILL.md");
      expect(at.mine(), own).toBe(MINE);
    }
  });

  it("#8904: a bot duplicated before its own skill gave way as agreed gets the shared one too, its own in its archive", async () => {
    const at = await withOwn();
    at.give();
    const id = await duplicate(at, "bot-2");
    for (const botId of ["bot-2", id]) await at.run(botId);
    for (const botId of ["bot-2", id]) {
      expect(at.skills(botId), botId).toEqual(copy("One."));
      expect(Object.values(at.archived(botId)), botId).toEqual([MINE]);
    }
    // Off, the copy has its own back, as its source would.
    valueOf(at.call("library.switch", { skillId: at.tide.id, botId: id, on: false }));
    await at.run(id);
    expect(at.skills(id)).toEqual({ "tide/SKILL.md": MINE });
  });

  it("#4321: only a skill of the name a person agreed to gives way: after a rename the bot's other one stays", async () => {
    const at = await withOwn();
    at.put("skills/tides/SKILL.md", "Another.\n");
    at.give();
    at.rename("tides");
    await at.run();
    expect(at.skills()).toEqual({ "tide/SKILL.md": MINE, "tides/SKILL.md": "Another.\n" });
    expect(at.why(at.tide.id)).toBe(LIBRARY_COPY_TAKEN);
  });

  it("#4321: a skill that is the shared one in every file gives way with no question, and one with another script doesn't", async () => {
    const at = await withOwn();
    at.put("skills/tide/SKILL.md", main("One."));
    at.put("skills/tide/scripts/read.sh", "echo tide!\n", 0o755);
    expect(at.call("library.switch", at.ask)).toMatchObject({ kind: "own-skill" });
    at.put("skills/tide/scripts/read.sh", "echo tide\n", 0o755);
    valueOf(at.call("library.switch", at.ask));
    expect(await at.owns()).toEqual([]);
    at.edit("Two.");
    await at.run();
    expect(at.skills()).toEqual(copy("Two."));
    at.off();
    await at.run();
    expect(at.skills()).toEqual(copy("One."));
    expect(at.archived()).toEqual({});
  });

  it("#4321: a bot that changed its copy follows the shared one again, and Undo gives it its own text back, still on", async () => {
    const at = setUp();
    await at.run();
    at.put("skills/tide/SKILL.md", MINE);
    const mine = at.skills();
    const changed = { botId: "bot-2", on: true, current: true, changed: true };
    // Said at once, not from its next run on.
    expect((await at.stands(at.tide.id))[1]).toEqual(changed);
    const ask = { skillId: at.tide.id, botId: "bot-2" };
    valueOf(at.call("library.switch", { ...ask, on: true, archiveOwn: true }));
    expect((await at.stands(at.tide.id))[1]).toMatchObject({ current: false, changed: false });
    expect(at.skills()).toEqual(mine);
    await at.run();
    expect(at.skills()).toEqual(copy("One."));
    valueOf(at.call("library.undo", ask));
    expect((await at.stands(at.tide.id))[1]).toMatchObject({ on: true, changed: true });
    await at.run();
    expect(at.skills()).toEqual(mine);
    expect(at.archived()).toEqual({});
    expect((await at.stands(at.tide.id))[1]).toMatchObject({ on: true, changed: true });

    // Asked for once more after an Undo the bot's run hasn't followed yet.
    const use = () => valueOf(at.call("library.switch", { ...ask, on: true, archiveOwn: true }));
    use();
    await at.run();
    valueOf(at.call("library.undo", ask));
    use();
    await at.run();
    expect(at.skills()).toEqual(copy("One."));
    // Off, a changed copy is where one goes.
    at.off();
    await at.run();
    expect(at.skills()).toEqual({});
    expect(at.archived()).toMatchObject({ [`${Object.keys(at.archived())[0]}`]: MINE });
    expect(at.call("library.undo", ask)).toEqual({ refused: LIBRARY_NOTHING_TO_UNDO });
  });

  it("#4321: Undo after a rename brings a changed copy back once its old place is free, and never takes the bot's own skill there for it", async () => {
    for (const how of ["nothing there", "its own is back there", "one made there since"]) {
      const own = how === "its own is back there";
      const at = own ? await withOwn() : setUp();
      const ask = { skillId: at.tide.id, botId: "bot-2", on: true, archiveOwn: true };
      const undo = () => valueOf(at.call("library.undo", { skillId: at.tide.id, botId: "bot-2" }));
      if (own) valueOf(at.call("library.switch", ask));
      await at.run();
      at.put("skills/tide/SKILL.md", main("Mine."));
      const changed = at.skills();
      at.rename("boat");
      valueOf(at.call("library.switch", ask));
      await at.run();
      const boat = copy("One.", "boat");
      expect(at.skills(), how).toEqual(own ? { ...boat, "tide/SKILL.md": MINE } : boat);
      if (how === "one made there since") at.put("skills/tide/SKILL.md", MINE);
      undo();
      if (how !== "nothing there") {
        for (let runs = 0; runs < 2; runs += 1) {
          expect(
            (await at.owns()).map(({ name }) => name),
            how,
          ).toEqual(["tide"]);
          expect((await at.stands(at.tide.id))[1], how).toEqual({
            ...{ botId: "bot-2", on: true, current: true, changed: false },
          });
          await at.run();
          expect(at.skills(), how).toEqual({ ...boat, "tide/SKILL.md": MINE });
          expect(Object.values(at.archived()).sort(), how).toEqual(Object.values(changed).sort());
          expect(at.why(at.tide.id), how).toBe(libraryOwnWaits("skills/tide"));
        }
        rmSync(join(at.folder(), "skills/tide"), { recursive: true });
      }
      for (let runs = 0; runs < 2; runs += 1) {
        await at.run();
        expect(at.skills(), how).toEqual(changed);
        expect(at.archived(), how).toEqual({});
        expect(at.why(at.tide.id), how).toBeUndefined();
        expect((await at.stands(at.tide.id))[1], how).toMatchObject({ on: true, changed: true });
      }
    }
  });

  it("#4321: of a changed copy and one of its own that gave way together, the copy is back and stays while the other's name is taken", async () => {
    const at = setUp();
    await at.run();
    at.put("skills/tide/SKILL.md", main("Mine."));
    const changed = at.skills();
    at.put("skills/boat/SKILL.md", "Boats.\n");
    at.rename("boat");
    const ask = { skillId: at.tide.id, botId: "bot-2" };
    valueOf(at.call("library.switch", { ...ask, on: true, archiveOwn: true }));
    await at.run();
    expect(at.skills()).toEqual(copy("One.", "boat"));
    const newer = join(at.folder(), PLACES[0]!, "boat");
    rmSync(newer); // The engine's link.
    at.put(`${PLACES[0]}/boat/SKILL.md`, "Newer.\n");
    valueOf(at.call("library.undo", ask));
    for (let runs = 0; runs < 2; runs += 1) {
      await at.run();
      expect(at.skills()).toEqual(changed);
      expect(Object.values(at.archived())).toEqual(["Boats.\n"]);
      expect(at.why(at.tide.id)).toBe(libraryOwnWaits(".claude/skills/boat"));
    }
    rmSync(newer, { recursive: true });
    await at.run();
    expect(at.skills()).toEqual({ ...changed, "boat/SKILL.md": "Boats.\n" });
    expect(at.archived()).toEqual({});
  });

  it("#4321: what a person agreed to is done also where the folder has the current files under an older version", async () => {
    for (const how of ["the same files again", "newer than its record"]) {
      const at = setUp();
      await at.run();
      const own = join(at.folder(), PLACES[0]!, "tide");
      rmSync(own); // The engine's link.
      at.put(`${PLACES[0]}/tide/SKILL.md`, MINE);
      at.edit("Two.");
      if (how === "the same files again") at.edit("One.");
      else at.put("skills/tide/SKILL.md", main("Two."));
      const now = at.skills();
      const ask = { skillId: at.tide.id, botId: "bot-2" };
      valueOf(at.call("library.switch", { ...ask, on: true, archiveOwn: true }));
      await at.run();
      expect(at.skills(), how).toEqual(now);
      expect(Object.values(at.archived()), how).toEqual([MINE]);
      expect(lstatSync(own).isSymbolicLink(), how).toBe(true);
      expect((await at.stands(at.tide.id))[1], how).toMatchObject({
        current: true,
        changed: false,
      });
      valueOf(at.call("library.undo", ask));
      await at.run();
      expect(at.skills(), how).toEqual(now);
      expect(readFileSync(join(own, "SKILL.md"), "utf8"), how).toBe(MINE);
      expect(at.archived(), how).toEqual({});
    }
  });

  it("#4321: undone after a rename, its own is back at the old name and the shared one is there under the new one, in one run", async () => {
    const at = setUp();
    at.put("skills/tide/SKILL.md", MINE);
    const ask = { skillId: at.tide.id, botId: "bot-2" };
    valueOf(at.call("library.switch", { ...ask, on: true, archiveOwn: true }));
    await at.run();
    at.rename("boat");
    valueOf(at.call("library.undo", ask));
    await at.run();
    expect(at.skills()).toEqual({ ...copy("One.", "boat"), "tide/SKILL.md": MINE });
    expect(at.archived()).toEqual({});
    expect(at.why(at.tide.id)).toBeUndefined();
  });

  it("#4321: what a bot changed in its copy can be read beside the shared one, every file, and so can a skill of its own", async () => {
    const at = setUp();
    await at.run();
    at.put("skills/tide/scripts/read.sh", "echo tides\n", 0o755);
    at.put("skills/tide/table.bin", "a\0b");
    at.put(".claude/skills/boat/SKILL.md", "Boats.\n");
    type Files = { hash: string | null; files: { path: string; text: string | null }[] };
    const read = (payload: Record<string, unknown>) =>
      at.library.readers["library.files"]!(payload) as Answer;
    const texts = (payload: Record<string, unknown>) =>
      valueOf<Files>(read(payload)).files.map(({ path, text }) => [path, text]);
    expect(texts({ skillId: at.tide.id })).toEqual([
      ["SKILL.md", main("One.")],
      ["scripts/read.sh", "echo tide\n"],
    ]);
    expect(texts({ skillId: at.tide.id, botId: "bot-2" }).sort()).toEqual([
      ["SKILL.md", main("One.")],
      ["scripts/read.sh", "echo tides\n"],
      ["table.bin", null],
    ]);
    expect(texts({ botId: "bot-2", name: "boat" })).toEqual([["SKILL.md", "Boats.\n"]]);
    // The same files give the same hash, from the record and from a folder.
    const hashOf = (payload: Record<string, unknown>) => valueOf<Files>(read(payload)).hash;
    expect(hashOf({ skillId: at.tide.id, botId: "bot-1" })).toBe(hashOf({ skillId: at.tide.id }));
    expect(hashOf({ skillId: at.tide.id, botId: "bot-2" })).not.toBe(
      hashOf({ skillId: at.tide.id }),
    );
    for (const name of ["kite", "../bot-1/skills/tide"]) {
      expect(read({ botId: "bot-2", name })).toEqual({ refused: libraryNoOwnSkill(name) });
    }
  });

  it("#4321: a bot's changed copy becomes the shared one, scripts too, and Undo leaves the skill and that copy as they were", async () => {
    for (const how of ["at once", "after every bot's run", "renamed", "renamed, after its run"]) {
      const at = setUp();
      await at.run();
      at.put("skills/tide/SKILL.md", main("Mine."));
      at.put("skills/tide/scripts/read.sh", "echo tides\n", 0o755);
      const mine = at.skills();
      const name = how.startsWith("renamed") ? "boat" : "tide";
      if (name === "boat") at.rename(name);
      const hash = valueOf<{ hash: string }>(
        at.library.readers["library.files"]!({ skillId: at.tide.id, botId: "bot-2" }) as Answer,
      ).hash;
      const ask = { skillId: at.tide.id, versionId: at.tide.version, botId: "bot-2", hash };
      const taken = valueOf(at.call("library.edit", ask)).versionId!;
      const has = {
        [`${name}/SKILL.md`]: main("Mine.", name),
        [`${name}/scripts/read.sh`]: "runs:echo tides\n",
      };
      expect((await at.stands(at.tide.id))[1], how).toEqual({
        ...{ botId: "bot-2", on: true, current: name === "tide", changed: false },
      });
      expect(at.skills(), how).toEqual(mine);
      const ran = how.includes("after");
      if (ran) {
        for (const botId of ["bot-1", "bot-2"]) {
          await at.run(botId);
          expect(at.skills(botId), how).toEqual(has);
        }
      }

      const undo = { skillId: at.tide.id, versionId: taken };
      valueOf(at.call("library.undo", undo));
      expect((await at.stands(at.tide.id))[1], how).toMatchObject({ on: true, changed: true });
      for (const botId of ["bot-1", "bot-2"]) await at.run(botId);
      expect(at.skills("bot-1"), how).toEqual(copy("One.", name));
      expect(at.skills(), how).toEqual(ran ? has : mine);
      expect(at.archived(), how).toEqual({});
      expect(at.call("library.undo", undo), how).toEqual({ refused: LIBRARY_STALE });
    }
  });

  it("#4321: once the skill left the bot whose copy became the shared one, Undo waits until that bot has it again, so its changes are never lost", async () => {
    const at = setUp();
    await at.run();
    at.put("skills/tide/SKILL.md", main("Mine."));
    const { hash } = valueOf<{ hash: string }>(
      at.library.readers["library.files"]!({ skillId: at.tide.id, botId: "bot-2" }) as Answer,
    );
    const ask = { skillId: at.tide.id, versionId: at.tide.version, botId: "bot-2", hash };
    const versionId = valueOf(at.call("library.edit", ask)).versionId!;
    const undo = () => at.call("library.undo", { skillId: at.tide.id, versionId });
    at.off();
    await at.run();
    expect(at.skills()).toEqual({});
    expect(undo()).toEqual({ refused: LIBRARY_COPY_GONE });
    valueOf(at.call("library.switch", { skillId: at.tide.id, botId: "bot-2", on: true }));
    expect(undo()).toEqual({ refused: LIBRARY_COPY_GONE });
    await at.run();
    expect(undo()).toHaveProperty("value");
    for (const botId of ["bot-1", "bot-2"]) await at.run(botId);
    expect(at.skills("bot-1")).toEqual(copy("One."));
    expect(at.skills()).toEqual(copy("Mine."));
  });

  it("#4321: a bot's copy isn't taken once it or the skill changed since it was read, and an edit of a person's has no such Undo", async () => {
    const at = setUp();
    await at.run();
    at.put("skills/tide/SKILL.md", main("Mine."));
    const { hash } = valueOf<{ hash: string }>(
      at.library.readers["library.files"]!({ skillId: at.tide.id, botId: "bot-2" }) as Answer,
    );
    const ask = () => ({
      ...{ skillId: at.tide.id, versionId: at.tide.version, botId: "bot-2", hash },
    });
    const before = ask();
    at.put("skills/tide/scripts/read.sh", "echo more\n", 0o755);
    expect(at.call("library.edit", before)).toEqual({ refused: LIBRARY_COPY_CHANGED });
    at.put("skills/tide/scripts/read.sh", "echo tide\n", 0o755);
    at.edit("Two.");
    expect(at.call("library.edit", before)).toEqual({ refused: LIBRARY_STALE });
    expect(at.call("library.undo", { skillId: at.tide.id, versionId: at.tide.version })).toEqual({
      refused: LIBRARY_NOTHING_TO_UNDO,
    });
    valueOf(at.call("library.edit", ask()));
    await at.run("bot-1");
    expect(at.skills("bot-1")).toEqual(copy("Mine."));
  });

  it("#4321: a copy that is only out of date doesn't become the shared one, so the last edit stays", async () => {
    const at = setUp();
    await at.run();
    const { hash } = valueOf<{ hash: string }>(
      at.library.readers["library.files"]!({ skillId: at.tide.id, botId: "bot-2" }) as Answer,
    );
    at.edit("Two.");
    const ask = () =>
      at.call("library.edit", {
        ...{ skillId: at.tide.id, versionId: at.tide.version, botId: "bot-2", hash },
      });
    expect(ask()).toEqual({ refused: LIBRARY_COPY_AS_GIVEN });
    for (const botId of ["bot-1", "bot-2"]) {
      await at.run(botId);
      expect(at.skills(botId)).toEqual(copy("Two."));
    }
    // The bot's own change back to the old text is a change.
    at.put("skills/tide/SKILL.md", main("One."));
    expect(ask()).toHaveProperty("value");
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

  it("#4321: bots that each have the skill share one in one call, and Undo gives each its own again with nothing under Deleted", async () => {
    for (const ran of [false, true]) {
      const at = setUp();
      for (const [bot, text] of [
        ["bot-1", "Same.\n"],
        ["bot-2", "Same.\n"],
      ] as const) {
        at.put("skills/moon/SKILL.md", text, 0o644, bot);
      }
      at.put("skills/sun/SKILL.md", "One's.\n", 0o644, "bot-1");
      at.put("skills/sun/SKILL.md", "Two's.\n");
      await at.run();
      const before = [at.skills("bot-1"), at.skills()];
      const hashes = new Map(
        (await at.owns()).map(({ botId, name, hash }) => [`${botId} ${name}`, hash]),
      );
      expect(hashes.get("bot-1 moon")).toBe(hashes.get("bot-2 moon"));
      expect(hashes.get("bot-1 sun")).not.toBe(hashes.get("bot-2 sun"));
      const share = (name: string, more = {}) =>
        at.call("library.share", { botId: "bot-1", name, botIds: ["bot-2"], ...more });
      const { skillId: moonId } = valueOf(share("moon"));
      expect(share("sun")).toMatchObject({ kind: "own-skill", botIds: ["bot-2"] });
      const { skillId: sunId } = valueOf(share("sun", { archiveOwn: true }));
      expect(await at.owns()).toEqual([]);
      if (ran) {
        await at.run();
        await at.run("bot-1");
        expect(at.skills()["sun/SKILL.md"]).toBe("One's.\n");
      }
      for (const skillId of [moonId, sunId]) valueOf(at.call("library.undo", { skillId }));
      const deleted = await at.library.readers["library.skills"]({ deleted: true });
      expect(valueOf<{ skills: unknown[] }>(deleted).skills).toEqual([]);
      await at.run();
      await at.run("bot-1");
      expect([at.skills("bot-1"), at.skills()]).toEqual(before);
      expect(await at.owns()).toHaveLength(4);
      expect(at.archived()).toEqual({});
      // Nor once the bot it was shared from is deleted for good.
      forgetLibraryBot(at.db, "bot-1");
      const after = await at.library.readers["library.skills"]({ deleted: true });
      expect(valueOf<{ skills: unknown[] }>(after).skills).toEqual([]);
    }
  });

  it("#4321: a share that was edited or switched since isn't undone", () => {
    for (const what of ["edited", "switched", "written here"]) {
      const at = setUp();
      at.clock.now += 1;
      let { id: skillId } = at.tide;
      if (what === "edited") at.edit("Two.");
      else if (what === "switched") at.off();
      else {
        const sun = { name: "sun", description: "x", text: "Up." };
        skillId = valueOf(at.call("library.share", sun)).skillId!;
      }
      const refused = { refused: LIBRARY_SHARE_CHANGED };
      expect(at.call("library.undo", { skillId }), what).toEqual(refused);
    }
  });

  it("#4321: a deleted bot leaves no word of its own skills behind", async () => {
    const at = await withOwn();
    at.give();
    const key = libraryOwnKey("bot-2");
    const kept = () => at.db.prepare("SELECT value FROM meta WHERE key = ?").get(key);
    expect(kept()).toBeDefined();
    forgetLibraryBot(at.db, "bot-2");
    expect(kept()).toBeUndefined();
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

  it("#4860: a skill that didn't reach a bot says why, in one sentence, until a run brought it or what kept it out is gone", async () => {
    const at = setUp();
    const two = async () => (await at.stands(at.tide.id)).find((each) => each.botId === "bot-2");
    const waits = { botId: "bot-2", on: true, current: false, changed: false };
    onTestFinished(() => (disk.before = undefined));
    const full = () =>
      (disk.before = (what, path) => {
        if (what === "openSync" && path.includes(".new-tide"))
          throw Object.assign(new Error("full"), { code: "ENOSPC" });
      });
    // No run tried yet: nothing to say. Then one did, to a bot that never had it.
    expect(await two()).toEqual(waits);
    full();
    await at.run();
    expect(await two()).toEqual({ ...waits, left: LIBRARY_COPY_DISK_FULL });
    disk.before = undefined;
    await at.run();
    expect(await two()).toEqual({ ...waits, current: true });

    // A newer version didn't come; what kept that one out says nothing of the version after it.
    at.edit("Two.");
    full();
    await at.run();
    expect(await two()).toEqual({ ...waits, left: LIBRARY_COPY_DISK_FULL });
    at.edit("Three.");
    expect(await two()).toEqual(waits);
    await at.run();
    expect(await two()).toEqual({ ...waits, left: LIBRARY_COPY_DISK_FULL });
    // Off, or with changes of its own, the bot waits for nothing.
    at.off();
    expect(await two()).toEqual({ ...waits, on: false });
    valueOf(at.call("library.switch", { skillId: at.tide.id, botId: "bot-2", on: true }));
    at.put("skills/tide/SKILL.md", "Mine.\n");
    expect(await two()).toEqual({ ...waits, changed: true });
  });

  it("#7333: a skill name clash suggests removal only to people who can change the bot", async () => {
    const at = setUp();
    at.put("skills/tide/SKILL.md", MINE);
    await at.run();
    const why = async (allowed: "operate" | "manage" | "owner") => {
      const caller = { deviceId: "d1", host: "", from: { allowed, owner: allowed === "owner" } };
      const read = at.library.readers["library.skills"];
      const answer = await read({ botId: "bot-2" }, undefined, caller);
      const { skills } = valueOf<{ skills: { bots: SkillStanding[] }[] }>(answer);
      return skills[0]!.bots[0]!.left;
    };
    expect(await why("operate")).toBe("This bot has its own skill with this name.");
    expect(await why("manage")).toBe(LIBRARY_COPY_TAKEN);
    expect(await why("owner")).toBe(LIBRARY_COPY_TAKEN);
  });

  it("#4860: that a bot has its own skill of the name is said only while it has, and not once a person said it gives way", async () => {
    const at = setUp();
    const two = async () => (await at.stands(at.tide.id)).find((each) => each.botId === "bot-2");
    const clash = { current: false, left: inShort(LIBRARY_COPY_TAKEN) };
    at.put("skills/Tide/SKILL.md", MINE);
    await at.run();
    expect(await two()).toMatchObject(clash);
    const use = { skillId: at.tide.id, botId: "bot-2", on: true, archiveOwn: true };
    valueOf(at.call("library.switch", use));
    expect(await two()).not.toHaveProperty("left");
    valueOf(at.call("library.undo", { skillId: at.tide.id, botId: "bot-2" }));
    await at.run();
    expect(await two()).toMatchObject(clash);
    rmSync(join(at.folder(), "skills/Tide"), { recursive: true });
    expect(await two()).not.toHaveProperty("left");

    // One it made since says more than what kept the shared one out as the run started.
    onTestFinished(() => (disk.before = undefined));
    disk.before = (what, path) => {
      if (what === "openSync" && path.includes(".new-tide"))
        throw Object.assign(new Error("full"), { code: "ENOSPC" });
    };
    await at.run();
    expect(await two()).toMatchObject({ current: false, left: LIBRARY_COPY_DISK_FULL });
    at.put("skills/tide/SKILL.md", MINE);
    expect(await two()).toMatchObject(clash);
  });

  it("#4860: the reason is about the version that didn't come: not one edited later in that run, and not as the next run copies it", async () => {
    const at = setUp();
    const two = async () => (await at.stands(at.tide.id)).find((each) => each.botId === "bot-2");
    valueOf(
      at.call("library.share", {
        ...{ name: "wave", description: "Says how high.", text: "High.", botIds: ["bot-2"] },
      }),
    );
    onTestFinished(() => (disk.before = undefined));
    /** Refuses each file of `tide`, and does `then` after the first file of the skill copied next. */
    const refused = (then?: () => void) => {
      let done = false;
      disk.before = (what, path) => {
        if (what !== "openSync" || existsSync(path)) return;
        if (path.includes(".new-tide")) throw Object.assign(new Error("name"), { code: "EINVAL" });
        if (!path.includes(".new-wave") || done) return;
        done = true;
        if (then) setImmediate(then);
      };
    };
    refused(() => at.edit("Two."));
    await at.run();
    expect(at.tide.version).not.toBe(at.row(at.tide.id)?.version_id);
    expect(await two()).toMatchObject({ on: true, current: false });
    expect(await two()).not.toHaveProperty("left");

    refused();
    await at.run();
    expect(await two()).toMatchObject({ current: false, left: LIBRARY_COPY_NAME });
    // Read as the next run copies it: it is on its way or there, whichever the read finds.
    let read: ReturnType<typeof two> | undefined;
    disk.before = (what, path) => {
      if (what === "openSync" && path.includes(".new-tide") && !existsSync(path))
        setImmediate(() => (read ??= two()));
    };
    await at.run();
    expect(await read!).toMatchObject({ on: true });
    expect(await read!).not.toHaveProperty("left");
    expect(await two()).toMatchObject({ current: true });
  });

  it("#4860: asked about one bot, the list looks in no other bot's folder", async () => {
    const at = setUp();
    await at.run();
    rmSync(at.folder("bot-1"), { recursive: true });
    const one = await at.stands(at.tide.id, { botId: "bot-2" });
    expect(one).toEqual([{ botId: "bot-2", on: true, current: true, changed: false }]);
    expect(await at.library.readers["library.skills"]({ botId: "bot-9" })).toHaveProperty(
      "refused",
    );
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

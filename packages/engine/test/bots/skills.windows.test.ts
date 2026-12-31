// A bot's skill links on Windows, made in temporary folders of the test's own. There a link needs
// Developer Mode or an administrator, so the stand-in for `node:fs` below refuses every link but a
// junction, as Windows refuses one to an account without that right; the engine makes its own
// through Windows PowerShell (junctions.ts), which sets only junctions, which need no such right.
// Folders that cannot be made or listed come from Windows' own means, a folder held open sharing
// nothing, as another program can hold one. Skipped elsewhere.
import type * as fs from "node:fs";
import {
  closeSync,
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../../test/temp-dir.ts";
import { folderLook } from "../../../agents/src/claude/plain.ts";
import {
  JUNCTIONS_TIMEOUT_MS,
  type Lacking,
  makeJunctions,
  type SeenId,
} from "../../src/bots/junctions.ts";
import { removeSkill, restoreSkill } from "../../src/bots/skill-edits.ts";
import { linkSkills, type SkillCalls } from "../../src/bots/skills.ts";
import {
  addSkillFile,
  checkBots,
  createBot,
  linkBotSkills,
  listBotFolder,
} from "../../src/index.ts";
import { testRecord } from "../helpers.ts";

/**
 * What the stand-in runs: the file id an `lstat` of a path gives, by how often it was asked; the
 * folder the kernel's link to Windows' own folder resolves to, when set; and what runs as a folder
 * is opened to be listed by its path, just before it is. And the system's own `symlinkSync`, for a
 * link an account with the right may make.
 */
const hooks = vi.hoisted(() => ({
  ino: null as ((path: string, asked: number) => bigint | undefined) | null,
  systemRoot: null as string | null,
  realSymlink: null as typeof fs.symlinkSync | null,
  opendir: null as ((path: string) => void) | null,
}));
vi.mock("node:fs", async (importOriginal) => {
  const original = await importOriginal<typeof fs>();
  hooks.realSymlink = original.symlinkSync;
  const symlinkSync = ((target: fs.PathLike, path: fs.PathLike, type?: fs.symlink.Type | null) => {
    // As Windows answers an account that may not make links: ERROR_PRIVILEGE_NOT_HELD.
    if (type !== "junction") {
      throw Object.assign(new Error("EPERM: operation not permitted, symlink"), { code: "EPERM" });
    }
    original.symlinkSync(target, path, type);
  }) as typeof fs.symlinkSync;
  const asked = new Map<string, number>();
  const lstatSync = ((path: fs.PathLike, options?: fs.StatSyncOptions) => {
    const entry = original.lstatSync(path, options);
    const count = (asked.get(String(path)) ?? 0) + 1;
    asked.set(String(path), count);
    const ino = entry === undefined ? undefined : hooks.ino?.(String(path), count);
    if (ino === undefined) return entry;
    // The same entry with another file id: whole as a bigint, rounded as a number.
    const given = options?.bigint === true ? ino : Number(ino);
    return Object.assign(Object.create(Object.getPrototypeOf(entry)), entry, { ino: given });
  }) as typeof fs.lstatSync;
  const realpathSync = Object.assign(
    (path: fs.PathLike, options?: fs.EncodingOption) => original.realpathSync(path, options),
    {
      native: (path: fs.PathLike, options?: fs.EncodingOption) =>
        hooks.systemRoot !== null && path === "\\\\?\\GLOBALROOT\\SystemRoot"
          ? hooks.systemRoot
          : original.realpathSync.native(path, options),
    },
  ) as typeof fs.realpathSync;
  const opendirSync = ((path: fs.PathLike, options?: fs.OpenDirOptions) => {
    hooks.opendir?.(String(path));
    return original.opendirSync(path, options);
  }) as typeof fs.opendirSync;
  return {
    ...original,
    symlinkSync,
    lstatSync,
    realpathSync,
    opendirSync,
    default: { ...original, symlinkSync, lstatSync, realpathSync, opendirSync },
  };
});

const PLACES = [".claude/skills", ".agents/skills"];

/** What a folder holds: each plain file by its path and text, each folder and link by its path. */
function contentsOf(folder: string): Map<string, string> {
  const found = new Map<string, string>();
  const visit = (at: string, path: string) => {
    for (const name of readdirSync(at)) {
      const entry = lstatSync(join(at, name));
      const below = `${path}/${name}`;
      if (entry.isSymbolicLink()) found.set(below, `link ${readlinkSync(join(at, name))}`);
      else if (entry.isDirectory()) {
        found.set(below, "folder");
        visit(join(at, name), below);
      } else found.set(below, `file ${readFileSync(join(at, name), "utf8")}`);
    }
  };
  visit(folder, "");
  return found;
}

/** A bot with the skills `skills` and, beside the bots root, a folder nothing may change. */
function setUp(skills: string[] = ["alpha", "beta"]) {
  const parent = tempDir("bot-skills-windows-");
  const root = join(parent, "bots");
  const outside = join(parent, "outside");
  mkdirSync(root);
  mkdirSync(join(outside, "elsewhere"), { recursive: true });
  writeFileSync(join(outside, "elsewhere", "SKILL.md"), "not the bot's");
  const { id } = createBot(root, { name: "Ada", job: "Job.", agent: "codex" });
  const folder = join(root, id);
  for (const name of skills) {
    addSkillFile(root, id, ["skills", name, "SKILL.md"], new TextEncoder().encode(`# ${name}\n`));
  }
  const before = contentsOf(outside);
  onTestFinished(() => {
    hooks.ino = null;
    hooks.systemRoot = null;
    hooks.opendir = null;
    expect(contentsOf(outside)).toEqual(before);
  });
  return { root, id, folder, outside };
}

/** Holds `path` open sharing nothing, as another program can, until the test ends. */
function holdOpen(path: string): void {
  const fd = openSync(path, constants.O_RDONLY | 0x10000000);
  onTestFinished(() => closeSync(fd));
}

/** Puts a junction to `target` in place of the folder at `path`, which goes to `path`-away. */
function swapForJunction(path: string, target: string): void {
  renameSync(path, `${path}-away`);
  symlinkSync(target, path, "junction");
}

/** The engine's own calls, with `before` run just before the junctions are made. */
const beforeMaking = (before: () => void): Partial<SkillCalls> => ({
  junctions: (bot, id, places) => {
    before();
    return makeJunctions(bot, id, places);
  },
});

/** An entry as it is: what it is, its file id, and its target or contents. */
function entryOf(path: string): string {
  const entry = lstatSync(path, { bigint: true });
  if (entry.isSymbolicLink()) return `link ${entry.ino} ${readlinkSync(path)}`;
  if (entry.isDirectory()) return `folder ${entry.ino} [${readdirSync(path).join(",")}]`;
  return `file ${entry.ino} ${readFileSync(path, "utf8")}`;
}

const shape = (left: { reason: string; name: string | null; path: string }[]) =>
  left.map(({ reason, name, path }) => [reason, name, path]).sort();

/** Start the helper only when its competitor is watching. Stop the child even if the helper fails. */
async function compete<T>(script: string, args: string[], stop: string, run: () => Promise<T>) {
  const child = spawn(process.execPath, ["-e", script, ...args, stop], {
    stdio: ["ignore", "pipe", "inherit", "ipc"],
  });
  let out = "";
  child.stdout!.on("data", (chunk) => (out += String(chunk)));
  const ready = Promise.withResolvers<void>();
  child.once("message", (message) => {
    if (message === "ready") ready.resolve();
  });
  child.once("error", ready.reject);
  const ended = new Promise<number | null>((resolve) => {
    child.once("close", (code) => {
      ready.reject(new Error("The other program ended before it was ready."));
      resolve(code);
    });
  });
  let result: T;
  try {
    await ready.promise;
    result = await run();
  } finally {
    writeFileSync(stop, "");
    const code = await ended;
    rmSync(stop);
    expect(code).toBe(0);
  }
  return { result, out };
}

describe.runIf(process.platform === "win32")("a bot's skills on Windows, links refused", () => {
  it("#2112: links each skill with a junction that opens to it, and makes nothing more after", async () => {
    const { root, id, folder } = setUp();
    const runs: number[] = [];
    const counted: Partial<SkillCalls> = {
      junctions: (bot, seen, places) => {
        runs.push(places.length);
        return makeJunctions(bot, seen, places);
      },
    };
    // A session opening as a settings edit makes the links waits for that same helper.
    const edit = linkBotSkills(root, id, counted);
    const opening = linkBotSkills(root, id, counted, new AbortController().signal);
    expect(await Promise.all([edit, opening])).toEqual([[], []]);
    for (const place of PLACES) {
      for (const name of ["alpha", "beta"]) {
        const at = join(folder, place, name);
        expect(lstatSync(at).isSymbolicLink(), `${place}/${name}`).toBe(true);
        expect(readlinkSync(at)).toBe(join(folder, "skills", name));
        expect(readFileSync(join(at, "SKILL.md"), "utf8")).toBe(`# ${name}\n`);
      }
    }
    // Both places in one run of Windows PowerShell, and none when nothing is missing.
    expect(runs).toEqual([2]);
    const seen = lstatSync(join(folder, ".claude", "skills", "alpha"), { bigint: true }).ino;
    expect(await linkBotSkills(root, id, counted)).toEqual([]);
    expect(runs).toEqual([2]);
    expect(lstatSync(join(folder, ".claude", "skills", "alpha"), { bigint: true }).ino).toBe(seen);
    const listed = await listBotFolder(root, id, ".claude/skills", null, 10);
    expect(listed.entries.map((entry) => [entry.name, entry.engine])).toEqual([
      ["alpha", true],
      ["beta", true],
    ]);
    // What the program reads through the junction is the skill as it is now.
    writeFileSync(join(folder, "skills", "alpha", "SKILL.md"), "# alpha, changed\n");
    expect(readFileSync(join(folder, ".agents", "skills", "alpha", "SKILL.md"), "utf8")).toBe(
      "# alpha, changed\n",
    );
  });

  it("#2112: archiving a skill leaves its junction without changing Ask before changes", async () => {
    const { root, id, folder } = setUp(["alpha"]);
    const env = { USERPROFILE: root, HOME: root };
    expect(await linkBotSkills(root, id)).toEqual([]);
    const link = join(folder, ".claude", "skills", "alpha");
    const before = entryOf(link);
    expect(await folderLook(folder, env)).toBe("plain");
    const archived = removeSkill(root, id, "alpha", 1000);
    expect(existsSync(join(folder, "archive", "skills", archived, "SKILL.md"))).toBe(true);
    expect(existsSync(join(folder, "skills", "alpha"))).toBe(false);
    expect(entryOf(link)).toBe(before);
    expect(await folderLook(folder, env)).toBe("plain");
  });

  it("#2112: links a skill with spaces and non-ASCII letters in its name", async () => {
    const { root, id, folder } = setUp([]);
    const name = "Caf\u00e9 orders (new)";
    mkdirSync(join(folder, "skills", name), { recursive: true });
    writeFileSync(join(folder, "skills", name, "SKILL.md"), "Ask first.");
    expect(await linkBotSkills(root, id)).toEqual([]);
    for (const place of PLACES) {
      expect(readFileSync(join(folder, place, name, "SKILL.md"), "utf8")).toBe("Ask first.");
    }
  });

  it("#8064: Undo replaces the junction from a run with the original skill and leaves its target alone", async () => {
    const { root, id, folder } = setUp([]);
    const first = join(folder, ".claude", "skills", "notes");
    const other = join(folder, ".agents", "skills", "notes");
    for (const dir of [first, other]) mkdirSync(dir, { recursive: true });
    writeFileSync(join(first, "SKILL.md"), "First copy");
    writeFileSync(join(other, "SKILL.md"), "Other copy");
    const archived = removeSkill(root, id, "notes", 1000);
    expect(archived).toBe("notes-1000-claude");
    expect(await linkBotSkills(root, id)).toEqual([]);
    expect(readlinkSync(first)).toBe(other);
    expect(restoreSkill(root, id, archived)).toBe("notes");
    expect(lstatSync(first).isDirectory()).toBe(true);
    expect(readFileSync(join(first, "SKILL.md"), "utf8")).toBe("First copy");
    expect(readFileSync(join(other, "SKILL.md"), "utf8")).toBe("Other copy");
  });

  it("links the agent's own skill into the other place, and leaves what is in the way as it was", async () => {
    const { root, id, folder, outside } = setUp(["alpha", "beta", "gamma"]);
    const claude = join(folder, ".claude", "skills");
    const agents = join(folder, ".agents", "skills");
    mkdirSync(join(claude, "made"), { recursive: true });
    writeFileSync(join(claude, "made", "SKILL.md"), "the agent's\n");
    mkdirSync(join(agents, "alpha"), { recursive: true });
    writeFileSync(join(agents, "alpha", "notes.md"), "the agent's notes");
    writeFileSync(join(agents, "beta"), "a file");
    // Junctions the agent made, as an account that may not make links can: one at a skill's name,
    // one at a name of its own.
    symlinkSync(join(outside, "elsewhere"), join(agents, "gamma"), "junction");
    symlinkSync(join(outside, "elsewhere"), join(claude, "other"), "junction");
    expect(shape(await linkBotSkills(root, id))).toEqual([
      ["in-the-way", "alpha", ".agents/skills/alpha"],
      ["in-the-way", "beta", ".agents/skills/beta"],
      ["in-the-way", "gamma", ".agents/skills/gamma"],
    ]);
    expect(readlinkSync(join(agents, "made"))).toBe(join(claude, "made"));
    expect(readFileSync(join(agents, "made", "SKILL.md"), "utf8")).toBe("the agent's\n");
    expect(readFileSync(join(agents, "alpha", "notes.md"), "utf8")).toBe("the agent's notes");
    expect(readdirSync(join(agents, "alpha"))).toEqual(["notes.md"]);
    expect(readFileSync(join(agents, "beta"), "utf8")).toBe("a file");
    expect(readlinkSync(join(agents, "gamma"))).toBe(join(outside, "elsewhere"));
    expect(readlinkSync(join(claude, "other"))).toBe(join(outside, "elsewhere"));
    for (const name of ["alpha", "beta", "gamma"]) {
      expect(readlinkSync(join(claude, name))).toBe(join(folder, "skills", name));
    }
    const engine = async (place: string) =>
      (await listBotFolder(root, id, place, null, 10)).entries.map((each) => [
        each.name,
        each.engine,
      ]);
    expect(await engine(".claude/skills")).toEqual([
      ["alpha", true],
      ["beta", true],
      ["gamma", true],
      ["made", false],
      ["other", false],
    ]);
    expect(await engine(".agents/skills")).toEqual([
      ["alpha", false],
      ["beta", false],
      ["gamma", false],
      ["made", true],
    ]);
  });

  it("changes, moves and removes nothing put at a name between the read and the make", async () => {
    const names = ["empty", "full", "file", "junction", "link", "lookalike"];
    const { root, id, folder, outside } = setUp(names);
    const place = join(folder, ".agents", "skills");
    mkdirSync(place, { recursive: true });
    const elsewhere = join(outside, "elsewhere");
    // What an agent can put at each name once the place is read: an empty folder, a folder with a
    // file, a file, a junction elsewhere, a link to a folder elsewhere where it may make one, and a
    // junction just like the engine's, which is harmless and stays as it is too.
    const put: Record<string, (at: string) => void> = {
      empty: (at) => mkdirSync(at),
      full: (at) => {
        mkdirSync(at);
        writeFileSync(join(at, "a.md"), "the agent's");
      },
      file: (at) => writeFileSync(at, "a file"),
      junction: (at) => symlinkSync(elsewhere, at, "junction"),
      link: (at) => {
        try {
          hooks.realSymlink?.(elsewhere, at, "dir");
        } catch {
          // This account may not make one: the name stays free, and the engine's link goes there.
        }
      },
      lookalike: (at) => symlinkSync(join(folder, "skills", "lookalike"), at, "junction"),
    };
    const before = new Map<string, string>();
    const left = await linkSkills(
      folder,
      beforeMaking(() => {
        for (const [name, make] of Object.entries(put)) make(join(place, name));
        for (const name of readdirSync(place)) before.set(name, entryOf(join(place, name)));
      }),
    );
    expect(before.size).toBeGreaterThanOrEqual(names.length - 1);
    for (const [name, was] of before) expect(entryOf(join(place, name)), name).toBe(was);
    expect(shape(left)).toEqual(
      [...before.keys()]
        .filter((name) => name !== "lookalike")
        .map((name) => ["in-the-way", name, `.agents/skills/${name}`])
        .sort(),
    );
    expect(readdirSync(elsewhere)).toEqual(["SKILL.md"]);
    // The other place got every link in the same run.
    expect(readdirSync(join(folder, ".claude", "skills")).sort()).toEqual([...names].sort());
    // The lookalike reads as the engine's, as it leads where the engine's would.
    const listed = await listBotFolder(root, id, ".agents/skills", null, 10);
    expect(listed.entries.find((entry) => entry.name === "lookalike")?.engine).toBe(true);
    // The workspace label does not give the engine ownership of this junction.
    removeSkill(root, id, "lookalike", 1000);
    expect(entryOf(join(place, "lookalike"))).toBe(before.get("lookalike"));
  });

  it("gives a place another program holds open no links, says so once, and fills the other", async () => {
    const { root, id, folder } = setUp(["alpha"]);
    const place = join(folder, ".claude", "skills");
    mkdirSync(place, { recursive: true });
    holdOpen(place);
    const first = await linkBotSkills(root, id);
    expect(shape(first)).toEqual([["place", null, ".claude/skills"]]);
    expect(() => lstatSync(join(place, "alpha"))).toThrow(/ENOENT/);
    expect(readlinkSync(join(folder, ".agents", "skills", "alpha"))).toBe(
      join(folder, "skills", "alpha"),
    );
    // Asked again while it is held: the same place, by the same key, so it is said once.
    expect(await linkBotSkills(root, id)).toEqual(first);
  });

  it("links a place another program watches", async () => {
    const { root, id, folder } = setUp(["alpha"]);
    const place = join(folder, ".claude", "skills");
    mkdirSync(place, { recursive: true });
    // As a program that watches a folder opens it: to read, sharing everything.
    const fd = openSync(place, constants.O_RDONLY);
    onTestFinished(() => closeSync(fd));
    expect(await linkBotSkills(root, id)).toEqual([]);
    for (const at of PLACES) {
      expect(readlinkSync(join(folder, at, "alpha"))).toBe(join(folder, "skills", "alpha"));
    }
  });

  it("makes nothing in a place whose folder above another program holds open, and says so", async () => {
    const { root, id, folder } = setUp(["alpha"]);
    mkdirSync(join(folder, ".claude"));
    holdOpen(join(folder, ".claude"));
    expect(shape(await linkBotSkills(root, id))).toEqual([["place", null, ".claude/skills"]]);
    // Its folder could not be held, so nothing was made in it.
    expect(() => lstatSync(join(folder, ".claude", "skills"))).toThrow(/ENOENT/);
    expect(readlinkSync(join(folder, ".agents", "skills", "alpha"))).toBe(
      join(folder, "skills", "alpha"),
    );
  });

  for (const [swapped, made] of [
    [".claude", "neither"],
    [".claude", "missing"],
    [".claude/skills", "neither"],
  ] as const) {
    it(`makes nothing outside when ${swapped} becomes a junction there before the make (place ${made === "missing" ? "missing" : "there"})`, async () => {
      const { folder, outside } = setUp(["alpha"]);
      const path = join(folder, swapped);
      if (made === "missing") mkdirSync(join(folder, ".claude"));
      else mkdirSync(join(folder, ".claude", "skills"), { recursive: true });
      const elsewhere = join(outside, "elsewhere");
      const left = await linkSkills(
        folder,
        beforeMaking(() => swapForJunction(path, elsewhere)),
      );
      expect(shape(left)).toEqual([["place", null, ".claude/skills"]]);
      // Nothing was made through the junction, and the folder it took the place of is as it was.
      expect(readdirSync(elsewhere)).toEqual(["SKILL.md"]);
      expect(readdirSync(`${path}-away`)).toEqual(
        swapped === ".claude" && made === "neither" ? ["skills"] : [],
      );
      expect(readlinkSync(join(folder, ".agents", "skills", "alpha"))).toBe(
        join(folder, "skills", "alpha"),
      );
      rmdirSync(path);
      renameSync(`${path}-away`, path);
    });
  }

  it("refuses a place's folder another real folder took the place of before the make", async () => {
    const { folder } = setUp(["alpha"]);
    const top = join(folder, ".claude");
    mkdirSync(join(top, "skills"), { recursive: true });
    const left = await linkSkills(
      folder,
      beforeMaking(() => {
        renameSync(top, `${top}-away`);
        mkdirSync(join(top, "skills"), { recursive: true });
      }),
    );
    expect(shape(left)).toEqual([["place", null, ".claude/skills"]]);
    expect(readdirSync(join(top, "skills"))).toEqual([]);
    expect(readdirSync(join(`${top}-away`, "skills"))).toEqual([]);
  });

  // A junction's target, read as a real folder: the bot's skill, the bot's `skills/` above it, or
  // the agent's skill in the other place. Between the read and the run, a junction out of the bot's
  // folder, or another real folder, takes its place.
  for (const [what, kind] of [
    ["skills/alpha", "junction"],
    ["skills/alpha", "folder"],
    ["skills", "junction"],
    ["skills", "folder"],
    [".claude/skills/made", "junction"],
    [".claude/skills/made", "folder"],
  ] as const) {
    it(`makes no junction to ${what} once a ${kind} takes its place before the make`, async () => {
      const { folder } = setUp(["alpha", "beta"]);
      mkdirSync(join(folder, ".claude", "skills", "made"), { recursive: true });
      writeFileSync(join(folder, ".claude", "skills", "made", "SKILL.md"), "the agent's");
      const elsewhere = tempDir("skills-elsewhere-");
      for (const name of ["alpha", "beta", "made"]) {
        mkdirSync(join(elsewhere, name));
        writeFileSync(join(elsewhere, name, "SKILL.md"), "not the bot's");
      }
      const was = contentsOf(elsewhere);
      const path = join(folder, ...what.split("/"));
      const target = what === "skills" ? elsewhere : join(elsewhere, "alpha");
      const left = await linkSkills(
        folder,
        beforeMaking(() => {
          if (kind === "junction") return swapForJunction(path, target);
          renameSync(path, `${path}-away`);
          mkdirSync(path);
          for (const name of what === "skills" ? ["alpha", "beta"] : []) {
            mkdirSync(join(path, name));
            writeFileSync(join(path, name, "SKILL.md"), `# ${name}\n`);
          }
          if (what !== "skills") writeFileSync(join(path, "SKILL.md"), "another folder");
        }),
      );
      expect(left).toEqual([]);
      const gone =
        what === "skills" ? ["alpha", "beta"] : what === "skills/alpha" ? ["alpha"] : ["made"];
      for (const [place, name, target] of [
        [".claude/skills", "alpha", "skills/alpha"],
        [".claude/skills", "beta", "skills/beta"],
        [".agents/skills", "alpha", "skills/alpha"],
        [".agents/skills", "beta", "skills/beta"],
        [".agents/skills", "made", ".claude/skills/made"],
      ] as const) {
        const at = join(folder, place, name);
        if (gone.includes(name))
          expect(lstatSync(at, { throwIfNoEntry: false }), at).toBeUndefined();
        else expect(readlinkSync(at), at).toBe(join(folder, ...target.split("/")));
      }
      expect(contentsOf(elsewhere)).toEqual(was);
      // The folder that took its place, and the one it took the place of, are as they were.
      if (kind === "junction") {
        expect(readlinkSync(path)).toBe(target);
        rmdirSync(path);
      } else rmSync(path, { recursive: true, maxRetries: 8 });
      renameSync(`${path}-away`, path);
    });
  }

  it("holds each junction's target while its place's junctions are made, so another cannot take its path", async () => {
    const { folder } = setUp([]);
    const names = Array.from({ length: 300 }, (_, n) => `s-${n}`);
    skillFolders(folder, names);
    const place = join(folder, ".agents", "skills");
    mkdirSync(place, { recursive: true });
    const elsewhere = tempDir("skills-elsewhere-");
    const target = join(folder, "skills", names[0] as string);
    const stop = `${folder}-stop`;
    // Another program waits for the place's first junction, the first name's, whose target is held
    // from then on. Then, until the place's last junction is made, it tries over and over to put a
    // junction out of the bot's folder in place of that target.
    const { result: made, out } = await compete(
      `const fs = require("node:fs");
         const [first, target, away, elsewhere, last, stop] = process.argv.slice(1);
         const there = (path) => fs.lstatSync(path, { throwIfNoEntry: false }) !== undefined;
         let said = "kept", tries = 0;
         process.send("ready");
         while (!there(stop) && !there(last)) {
           if (!there(first)) continue;
           tries += 1;
           try { fs.renameSync(target, away); said = "renamed"; fs.symlinkSync(elsewhere, target, "junction"); break; }
           catch (error) { said = error.code; }
         }
         process.stdout.write(JSON.stringify({ said, tries }));`,
      [join(place, names[0]!), target, `${target}-away`, elsewhere, join(place, names.at(-1)!)],
      stop,
      () => makeJunctions(folder, idOf(folder), [lackingAt(folder, PLACE_PARTS[1], names)]),
    );
    expect(made).toEqual([{ made: names, taken: [], stopped: false }]);
    const { said, tries } = JSON.parse(out) as { said: string; tries: number };
    console.log(
      `swapping the first junction's target while its place was made: ${tries} tries, ${said}`,
    );
    expect(said).not.toBe("renamed");
    expect(tries).toBeGreaterThan(0);
    expect(lstatSync(target).isSymbolicLink()).toBe(false);
    expect(readdirSync(elsewhere)).toEqual([]);
  });

  it("takes two folders whose file ids round to one number for two, and refuses the place", async () => {
    const { root, id, folder } = setUp(["alpha"]);
    mkdirSync(join(folder, ".claude", "skills"), { recursive: true });
    const top = join(folder, ".claude");
    // As if `.claude` were swapped, between each look and the next, with a folder whose file id
    // differs by one, past 2^53: the two are one number, two bigints. So the engine's own check
    // after each step of its walk refuses it, before Windows PowerShell is started.
    expect(Number(10414574138338632n)).toBe(Number(10414574138338633n));
    const started: number[] = [];
    hooks.ino = (path, asked) =>
      path === top ? (asked % 2 === 1 ? 10414574138338632n : 10414574138338633n) : undefined;
    const counted: Partial<SkillCalls> = {
      junctions: (bot, id, places) => {
        started.push(places.length);
        return makeJunctions(bot, id, places);
      },
    };
    expect(shape(await linkBotSkills(root, id, counted))).toEqual([
      ["place", null, ".claude/skills"],
    ]);
    // Only the other place was handed on.
    expect(started).toEqual([1]);
    hooks.ino = null;
    expect(readdirSync(join(folder, ".claude", "skills"))).toEqual([]);
    expect(readlinkSync(join(folder, ".agents", "skills", "alpha"))).toBe(
      join(folder, "skills", "alpha"),
    );
  });

  for (const ino of [0n, 0xffff_ffff_ffff_ffffn]) {
    it(`refuses a place's folder with the file id ${ino}, which a volume gives one it keeps none for, before anything is made`, async () => {
      const { root, id, folder } = setUp(["alpha"]);
      const top = join(folder, ".claude");
      mkdirSync(join(top, "skills"), { recursive: true });
      const away = `${top}-away`;
      // `.claude` is swapped for another real folder just after its first look: two folders, each
      // with the same id where a volume keeps none, so the second look takes the new one for it.
      hooks.ino = (path, asked) => {
        if (path !== top) return undefined;
        if (asked === 1) {
          renameSync(top, away);
          mkdirSync(join(top, "skills"), { recursive: true });
        }
        return ino;
      };
      const started: number[] = [];
      const calls: Partial<SkillCalls> = {
        junctions: (bot, seen, places) => {
          started.push(places.length);
          return makeJunctions(bot, seen, places);
        },
      };
      expect(shape(await linkBotSkills(root, id, calls))).toEqual([
        ["place", null, ".claude/skills"],
      ]);
      // Only the other place was handed on; neither `.claude` got anything.
      expect(started).toEqual([1]);
      hooks.ino = null;
      expect(readdirSync(join(top, "skills"))).toEqual([]);
      expect(readdirSync(join(away, "skills"))).toEqual([]);
      expect(readlinkSync(join(folder, ".agents", "skills", "alpha"))).toBe(
        join(folder, "skills", "alpha"),
      );
    });
  }

  it("makes nothing in either folder when another takes the bot's path while its places are read", async () => {
    const { folder } = setUp(["alpha"]);
    mkdirSync(join(folder, ".claude", "skills"), { recursive: true });
    const away = `${folder}-away`;
    const trees = new Map<string, Map<string, string>>();
    const started: number[] = [];
    // As the place that is there is listed, the bot's folder goes, and a real folder, another bot's,
    // takes its path. `.agents` is missing in both, so its plan holds no folder's ids.
    const calls: Partial<SkillCalls> = {
      list: (path, max) => {
        const names = readdirSync(path).slice(0, max);
        if (path === join(folder, ".claude", "skills") && !existsSync(away)) {
          renameSync(folder, away);
          mkdirSync(join(folder, "skills", "beta"), { recursive: true });
          writeFileSync(join(folder, "skills", "beta", "SKILL.md"), "# the other bot's beta\n");
          for (const tree of [folder, away]) trees.set(tree, contentsOf(tree));
        }
        return names;
      },
      junctions: (bot, seen, places) => {
        started.push(places.length);
        return makeJunctions(bot, seen, places);
      },
    };
    expect(shape(await linkSkills(folder, calls))).toEqual([
      ["place", null, ".agents/skills"],
      ["place", null, ".claude/skills"],
    ]);
    expect(trees.size).toBe(2);
    for (const [tree, was] of trees) expect(contentsOf(tree), tree).toEqual(was);
    expect(started).toEqual([]);
  });

  it("holds the bot's folder while it makes junctions, so another cannot take its path between places", async () => {
    const { folder } = setUp([]);
    const names = Array.from({ length: 400 }, (_, n) => `s-${n}`);
    skillFolders(folder, ["alpha", ...names]);
    mkdirSync(join(folder, ".claude", "skills"), { recursive: true });
    // The second place is the bot's folder itself. Windows refuses to rename a folder while one
    // below it is open, so between two of its junctions only the run's hold on the bot's folder
    // keeps another program from taking its path.
    const second = () => readdirSync(folder).filter((name) => name.startsWith("s-"));
    const away = `${folder}-away`;
    // Try to rename the bot between the first junction in the second place and the halfway mark.
    const { out } = await compete(
      `const fs = require("node:fs"); const { join } = require("node:path");
         const [folder, away, half, stop] = process.argv.slice(1);
         const there = (path) => fs.lstatSync(path, { throwIfNoEntry: false }) !== undefined;
         let said = "kept", tries = 0;
         process.send("ready");
         while (!there(stop) && !there(join(folder, half))) {
           if (!there(join(folder, "s-0"))) continue;
           tries += 1;
           try { fs.renameSync(folder, away); fs.mkdirSync(join(folder, "skills"), { recursive: true }); said = "renamed"; break; }
           catch (error) { said = error.code; }
         }
         process.stdout.write(JSON.stringify({ said, tries }));`,
      [folder, away, `s-${names.length / 2}`],
      `${folder}-stop`,
      () =>
        makeJunctions(folder, idOf(folder), [
          lackingAt(folder, PLACE_PARTS[0], ["alpha"]),
          lackingAt(folder, [], names),
        ]),
    );
    const { said: renamed, tries } = JSON.parse(out) as { said: string; tries: number };
    // Each junction, in whichever folder it is now, leads into that folder.
    for (const tree of [folder, away]) {
      if (!existsSync(tree)) continue;
      const first = join(tree, ".claude", "skills");
      const links = [
        ...(existsSync(first) ? readdirSync(first).map((name) => join(first, name)) : []),
        ...readdirSync(tree)
          .filter((name) => name.startsWith("s-"))
          .map((name) => join(tree, name)),
      ];
      for (const link of links) {
        const name = link.slice(link.lastIndexOf("\\") + 1);
        expect(readlinkTarget(link), link).toBe(join(tree, "skills", name));
      }
    }
    console.log(`renaming the bot's folder during linking: ${tries} tries, ${renamed}`);
    expect(tries).toBeGreaterThan(0);
    expect(renamed).not.toBe("renamed");
    expect(second()).toHaveLength(names.length);
  });

  for (const [which, scriptOf] of [
    ["junctions", () => HELPER_SCRIPT],
    ["places", () => SCAN_SCRIPT()],
  ] as const) {
    it(`takes a folder in its ${which} script only with ids its volume keeps, whole`, () => {
      // The script's own check of a folder, run against a stand-in for Windows' answers about it.
      const isSeen = /^function IsSeen[\s\S]*?^\}$/m.exec(scriptOf())?.[0];
      expect(isSeen).toBeDefined();
      const NONE = "18446744073709551615";
      const cases: [string, Record<string, string>, string, string][] = [
        ["a folder as seen", {}, "305419896", "281474976710913"],
        ["another index", {}, "305419896", "281474976710914"],
        ["a new folder", {}, "-", "-"],
        ["an index of all ones on two folders", { index: NONE, low: NONE }, "305419896", NONE],
        ["an index of 0", { index: "0", low: "0" }, "305419896", "0"],
        ["a serial number of 0", { serial: "0" }, "0", "281474976710913"],
        ["a file id past 64 bits", { high: "1" }, "305419896", "281474976710913"],
        ["a file id that is not the index", { low: "7" }, "305419896", "281474976710913"],
        [
          "a volume that keeps no file ids",
          { flags: "0x00000080" },
          "305419896",
          "281474976710913",
        ],
        ["a junction", { kind: "0x410" }, "305419896", "281474976710913"],
      ];
      const run = cases.map(([, set, dev, ino]) => {
        const fields = { ...FOLDER, ...set };
        return (
          Object.entries(fields)
            .map(([name, value]) => `[FakeNt]::${name} = ${value}`)
            .join("; ") + `; "$(IsSeen ([IntPtr]1) '${dev}' '${ino}')"`
        );
      });
      const script = [
        "$ProgressPreference = 'SilentlyContinue'",
        FAKE_NT,
        "$Nt = [FakeNt]",
        isSeen,
        ...run,
      ].join("\n");
      const answered = spawnSync(
        join(
          process.env.SystemRoot ?? "C:\\Windows",
          "System32",
          "WindowsPowerShell",
          "v1.0",
          "powershell.exe",
        ),
        [
          "-NoProfile",
          "-NonInteractive",
          "-EncodedCommand",
          Buffer.from(script, "utf16le").toString("base64"),
        ],
        { encoding: "utf8", windowsHide: true },
      );
      expect(answered.stderr).toBe("");
      const said = answered.stdout.trim().split(/\r?\n/);
      expect(Object.fromEntries(cases.map(([name], at) => [name, said[at]]))).toEqual({
        "a folder as seen": "True",
        "another index": "False",
        "a new folder": "True",
        "an index of all ones on two folders": "False",
        "an index of 0": "False",
        "a serial number of 0": "False",
        "a file id past 64 bits": "False",
        "a file id that is not the index": "False",
        "a volume that keeps no file ids": "False",
        "a junction": "False",
      });
    });
  }

  it("lets the place's folders go once the links are made", async () => {
    const { root, id, folder } = setUp(["alpha"]);
    expect(await linkBotSkills(root, id)).toEqual([]);
    for (const top of [".claude", ".agents"]) {
      renameSync(join(folder, top), join(folder, `${top}-moved`));
      renameSync(join(folder, `${top}-moved`), join(folder, top));
    }
    expect(existsSync(join(folder, ".claude", "skills", "alpha", "SKILL.md"))).toBe(true);
  });

  it("waits for Windows PowerShell without holding up the engine's other work", async () => {
    const { root, id } = setUp(["alpha"]);
    let ticks = 0;
    const timer = setInterval(() => (ticks += 1), 5);
    onTestFinished(() => clearInterval(timer));
    const started = performance.now();
    expect(await linkBotSkills(root, id)).toEqual([]);
    const took = performance.now() - started;
    clearInterval(timer);
    // It took as long as a run does, and the engine's timers kept running all through it.
    expect(took).toBeGreaterThan(100);
    expect(ticks).toBeGreaterThanOrEqual(Math.floor(took / 100));
  });

  it("starts Windows PowerShell from the folder the kernel names, whatever the environment says", async () => {
    const { root, id, folder } = setUp(["alpha"]);
    const saved = { SystemRoot: process.env.SystemRoot, PSModulePath: process.env.PSModulePath };
    onTestFinished(() => {
      for (const [name, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    });
    // A Windows folder with no PowerShell in it, and a module path PowerShell 5.1 cannot load.
    process.env.SystemRoot = tempDir("not-windows-");
    process.env.PSModulePath = tempDir("not-modules-");
    expect(await linkBotSkills(root, id)).toEqual([]);
    expect(readlinkSync(join(folder, ".claude", "skills", "alpha"))).toBe(
      join(folder, "skills", "alpha"),
    );
  });

  it("says each place and makes nothing when Windows PowerShell cannot be started", async () => {
    const { root, id, folder } = setUp(["alpha"]);
    // The kernel's Windows folder, as if it held no PowerShell.
    hooks.systemRoot = tempDir("no-windows-");
    expect(shape(await linkBotSkills(root, id))).toEqual([
      ["place", null, ".agents/skills"],
      ["place", null, ".claude/skills"],
    ]);
    expect(existsSync(join(folder, ".claude"))).toBe(false);
    expect(existsSync(join(folder, ".agents"))).toBe(false);
  });

  it("stops a run past its time and answers each place as stopped", async () => {
    const { folder } = setUp(["alpha"]);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    onTestFinished(() => void vi.useRealTimers());
    const run = makeJunctions(folder, idOf(folder), [lackingAt(folder, PLACE_PARTS[0], ["alpha"])]);
    vi.advanceTimersByTime(JUNCTIONS_TIMEOUT_MS);
    expect(await run).toEqual([STOPPED]);
  });

  it("leaves only whole junctions when it is stopped part way, never a new folder of its own", async () => {
    const { folder } = setUp([]);
    const place = join(folder, ".agents", "skills");
    mkdirSync(place, { recursive: true });
    const names = Array.from({ length: 300 }, (_, n) => `s-${n}`);
    skillFolders(folder, names);
    const kept: number[] = [];
    const seen: number[] = [];
    for (let attempt = 0; attempt < 5; attempt++) {
      const stop = new AbortController();
      const run = makeJunctions(
        folder,
        idOf(folder),
        [lackingAt(folder, PLACE_PARTS[1], names)],
        stop.signal,
      );
      // Stopped once it has begun to make them.
      await vi.waitFor(() => expect(readdirSync(place).length).toBeGreaterThan(0), {
        timeout: 30_000,
        interval: 2,
      });
      seen.push(readdirSync(place).length);
      stop.abort();
      expect(await run).toEqual([STOPPED]);
      const left = readdirSync(place);
      for (const name of left) {
        expect(lstatSync(join(place, name)).isSymbolicLink(), name).toBe(true);
        expect(readlinkSync(join(place, name))).toBe(join(folder, "skills", name));
        rmdirSync(join(place, name));
      }
      kept.push(left.length);
    }
    console.log(
      `stopped part way 5 times, with ${seen.join(", ")} entries there as it was stopped, ` +
        `${kept.join(", ")} of ${names.length} left, each a whole junction`,
    );
    expect(kept.every((count) => count < names.length)).toBe(true);
  });

  it("answers every place as stopped when a run fails part way; what it made stays whole", async () => {
    const { root, id, folder } = setUp(["alpha"]);
    const second = lackingAt(folder, PLACE_PARTS[1], ["alpha"]);
    const made = await makeJunctions(folder, idOf(folder), [
      lackingAt(folder, PLACE_PARTS[0], ["alpha"]),
      // Not a name the script takes: it stops there, as on anything it does not expect.
      { ...second, links: second.links.map((link) => ({ ...link, name: ".invalid" })) },
    ]);
    expect(made).toEqual([STOPPED, STOPPED]);
    expect(readlinkSync(join(folder, ".claude", "skills", "alpha"))).toBe(
      join(folder, "skills", "alpha"),
    );
    expect(readdirSync(join(folder, ".agents", "skills"))).toEqual([]);
    // The next step takes the one made as the engine's, and makes the other.
    expect(await linkBotSkills(root, id)).toEqual([]);
    expect(readlinkSync(join(folder, ".agents", "skills", "alpha"))).toBe(
      join(folder, "skills", "alpha"),
    );
  });

  it("makes no folder where the bot's folder or a place's is not the one seen, by one in its id", async () => {
    const { folder } = setUp(["alpha"]);
    const bot = idOf(folder);
    for (const ino of [bot.ino - 1n, bot.ino + 1n]) {
      const made = await makeJunctions(folder, { dev: bot.dev, ino }, [
        lackingAt(folder, PLACE_PARTS[0], ["alpha"]),
      ]);
      expect(made).toEqual([STOPPED]);
      // The bot's folder is checked before anything is made in it.
      expect(existsSync(join(folder, ".claude"))).toBe(false);
    }
    mkdirSync(join(folder, ".claude"));
    const top = idOf(join(folder, ".claude"));
    for (const ino of [top.ino - 1n, top.ino + 1n]) {
      const lacking = lackingAt(folder, PLACE_PARTS[0], ["alpha"]);
      const off = { ...lacking, seen: [{ dev: top.dev, ino }, null] };
      expect(await makeJunctions(folder, bot, [off])).toEqual([STOPPED]);
      expect(readdirSync(join(folder, ".claude"))).toEqual([]);
    }
    const rounded = [bot.ino, top.ino].filter((ino) => Number(ino + 1n) === Number(ino)).length;
    console.log(`file ids ${bot.ino} and ${top.ino}: ${rounded} of 2 one number with the next`);
    // With the ids as they are, it makes the link.
    expect(
      await makeJunctions(folder, bot, [lackingAt(folder, PLACE_PARTS[0], ["alpha"])]),
    ).toEqual([{ made: ["alpha"], taken: [], stopped: false }]);
  });

  it("makes no junction to a target that is not the one seen, by one in its id or its folder's", async () => {
    const { folder } = setUp(["alpha"]);
    const seen = lackingAt(folder, PLACE_PARTS[0], ["alpha"]);
    const [skills, alpha] = seen.links[0]?.source as [SeenId, SeenId];
    for (const source of [
      [{ ...skills, ino: skills.ino + 1n }, alpha],
      [skills, { ...alpha, ino: alpha.ino - 1n }],
    ]) {
      const off = { ...seen, links: [{ from: "skills" as const, name: "alpha", source }] };
      expect(await makeJunctions(folder, idOf(folder), [off])).toEqual([
        { made: [], taken: [], stopped: false },
      ]);
      expect(readdirSync(join(folder, ".claude", "skills"))).toEqual([]);
    }
    expect(await makeJunctions(folder, idOf(folder), [seen])).toEqual([
      { made: ["alpha"], taken: [], stopped: false },
    ]);
  });

  it("at start writes nothing in a found folder it holds back for a link out of it, though it lacks the engine's files", async () => {
    const { root, id, folder, outside } = setUp(["alpha"]);
    // A junction out of the folder where the agent's program looks, no CLAUDE.md, and its bot.json
    // as a person saved it: a repair would write both.
    mkdirSync(join(folder, ".claude", "skills"), { recursive: true });
    symlinkSync(
      join(outside, "elsewhere"),
      join(folder, ".claude", "skills", "elsewhere"),
      "junction",
    );
    rmSync(join(folder, "CLAUDE.md"));
    const json = readFileSync(join(folder, "bot.json"), "utf8");
    writeFileSync(join(folder, "bot.json"), JSON.stringify(JSON.parse(json)));
    const bytes = readFileSync(join(folder, "bot.json"));
    const was = [contentsOf(folder), entryOf(join(folder, "bot.json"))];
    const record = testRecord();
    for (let start = 0; start < 2; start++) {
      await checkBots({ record, botsRoot: root });
      expect(record.shell().bots.map((bot) => bot.id)).not.toContain(id);
      expect([contentsOf(folder), entryOf(join(folder, "bot.json"))]).toEqual(was);
      expect(readFileSync(join(folder, "bot.json")).equals(bytes)).toBe(true);
    }
  });

  // A found folder whose place holds a junction out of it. Just as its place is opened to be listed
  // by its path, the place, or the folder above it, is swapped for a junction to a folder with no
  // links in it, whose listing would hide the link out.
  for (const swapped of [".claude/skills", ".claude"] as const) {
    it(`at start holds back a folder with a link out of it, though ${swapped} is swapped for a junction as its place is read`, async () => {
      const { root, id, folder, outside } = setUp(["alpha"]);
      const place = join(folder, ".claude", "skills");
      mkdirSync(place, { recursive: true });
      symlinkSync(join(outside, "elsewhere"), join(place, "out"), "junction");
      const clean = tempDir("skills-clean-");
      const cleanPlace = swapped === ".claude" ? join(clean, "skills") : clean;
      mkdirSync(join(cleanPlace, "beta"), { recursive: true });
      writeFileSync(join(cleanPlace, "beta", "SKILL.md"), "# not the bot's\n");
      const was = contentsOf(clean);
      const before = contentsOf(folder);
      const path = join(folder, ...swapped.split("/"));
      // Each folder of the bot's listed by its path while it is checked.
      const listed: string[] = [];
      hooks.opendir = (at) => {
        if (!at.startsWith(folder)) return;
        listed.push(at);
        if (at === place && !existsSync(`${path}-away`)) swapForJunction(path, clean);
      };
      const record = testRecord();
      await checkBots({ record, botsRoot: root });
      hooks.opendir = null;
      const adopted = record.shell().bots.some((bot) => bot.id === id);
      if (existsSync(`${path}-away`)) {
        rmdirSync(path);
        renameSync(`${path}-away`, path);
      }
      expect({ adopted, listed }).toEqual({ adopted: false, listed: [] });
      expect(contentsOf(folder)).toEqual(before);
      expect(contentsOf(clean)).toEqual(was);
    });
  }

  it("reads no place through a junction in its place, or in the place of the folder above it", async () => {
    const { scanPlaces } = await import("../../src/bots/scan.ts");
    const { carriesLinksOut } = await import("../../src/bots/skills.ts");
    const { folder, outside } = setUp(["alpha"]);
    // Where each junction leads: a folder holding a junction, which a read through it would list.
    const clean = tempDir("skills-clean-");
    mkdirSync(join(clean, "skills"));
    for (const at of [clean, join(clean, "skills")]) {
      symlinkSync(join(outside, "elsewhere"), join(at, "inner"), "junction");
    }
    symlinkSync(clean, join(folder, ".claude"), "junction");
    mkdirSync(join(folder, ".agents"));
    symlinkSync(clean, join(folder, ".agents", "skills"), "junction");
    const was = contentsOf(clean);
    expect(await scanPlaces(folder, idOf(folder), PLACE_PARTS, 1001)).toEqual([
      { state: "link" },
      { state: "link" },
    ]);
    expect(await carriesLinksOut(folder, false, idOf(folder))).toBe(true);
    expect(contentsOf(clean)).toEqual(was);
  });

  it("holds the folders it reads, so neither a place nor the folder above it can be renamed meanwhile", () => {
    const { folder } = setUp(["alpha"]);
    mkdirSync(join(folder, ".claude", "skills"), { recursive: true });
    // The script's own calls and opens, holding the place as it does, then a rename of each.
    const script = SCAN_SCRIPT();
    const calls = /^\$type = [\s\S]*?^\$M = .*$/m.exec(script)?.[0];
    const open = /^function Open[\s\S]*?^\}$/m.exec(script)?.[0];
    const hold = /^function Hold[\s\S]*?^\}$/m.exec(script)?.[0];
    expect([calls, open, hold].every((part) => part !== undefined)).toBe(true);
    const bot = folder.replaceAll("'", "''");
    const probe = [
      "$ErrorActionPreference = 'Stop'",
      calls,
      open,
      hold,
      "$held = [Collections.Generic.List[IntPtr]]::new()",
      `$top = (Open ([IntPtr]::Zero) ('\\??\\' + '${bot}') 0x001000A0 3 1 0x00200021)[1]`,
      "$above = (Hold $top '.claude' 0x001000A1)[1]",
      "$place = (Hold $above 'skills' 0x001000A1)[1]",
      "function Moved([string]$from) {",
      "  try { [IO.Directory]::Move($from, $from + '-away'); [IO.Directory]::Move($from + '-away', $from); 'moved' } catch { 'held' }",
      "}",
      `Moved '${bot}\\.claude\\skills'`,
      `Moved '${bot}\\.claude'`,
      "foreach ($handle in $held) { $null = $Nt::NtClose($handle) }",
      `Moved '${bot}\\.claude\\skills'`,
      `Moved '${bot}\\.claude'`,
    ].join("\n");
    const answered = spawnSync(
      join(
        process.env.SystemRoot ?? "C:\\Windows",
        "System32",
        "WindowsPowerShell",
        "v1.0",
        "powershell.exe",
      ),
      [
        "-NoProfile",
        "-NonInteractive",
        "-EncodedCommand",
        Buffer.from(probe, "utf16le").toString("base64"),
      ],
      { encoding: "utf8", windowsHide: true },
    );
    expect(answered.stderr).toBe("");
    expect(answered.stdout.trim().split(/\r?\n/)).toEqual(["held", "held", "moved", "moved"]);
  });

  it("at start adopts in place a found folder with the engine's own junctions and an agent's own skill", async () => {
    const { root, id, folder } = setUp(["alpha"]);
    expect(await linkBotSkills(root, id)).toEqual([]);
    mkdirSync(join(folder, ".claude", "skills", "made"));
    writeFileSync(join(folder, ".claude", "skills", "made", "SKILL.md"), "the agent's");
    const before = contentsOf(folder);
    const record = testRecord();
    await checkBots({ record, botsRoot: root });
    expect(record.shell().bots.map((bot) => bot.id)).toContain(id);
    expect(contentsOf(folder)).toEqual(before);
  });

  it("keeps everything another program puts at a name while the links are made", async () => {
    const names = Array.from({ length: 120 }, (_, n) => `s-${n}`);
    const { root, id, folder, outside } = setUp(names);
    const first = join(folder, ".claude", "skills");
    const place = join(folder, ".agents", "skills");
    mkdirSync(first, { recursive: true });
    mkdirSync(place, { recursive: true });
    const stop = `${folder}-stop`;
    // Once the first place gets links, it goes through the other's names from the last, over and
    // over: a folder at every fourth name, a junction elsewhere at the next, and at the next a file
    // put in whatever folder is there, the helper's new one included. It removes nothing.
    const { out } = await compete(
      `const fs = require("node:fs"); const { join } = require("node:path");
         const [first, place, elsewhere, count, stop] = process.argv.slice(1);
         const put = [];
         let during = false;
         const log = (kind, at) => {
           put.push({ kind, at, ino: String(fs.lstatSync(at, { bigint: true }).ino) });
           if (put.length === 1) during = fs.readdirSync(place).length < Number(count);
         };
         process.send("ready");
         while (fs.readdirSync(first).length === 0 && !fs.existsSync(stop));
         while (!fs.existsSync(stop)) {
           for (let n = Number(count) - 1; n >= 0; n--) {
             const at = join(place, "s-" + n);
             try {
               if (n % 4 === 0) { fs.mkdirSync(at); log("folder", at); }
               if (n % 4 === 1) { fs.symlinkSync(elsewhere, at, "junction"); log("junction", at); }
               if (n % 4 === 2) { fs.writeFileSync(join(at, "agent.md"), "the agent's", { flag: "wx" }); log("file", join(at, "agent.md")); }
             } catch {}
           }
         }
         process.stdout.write(JSON.stringify({ put, during }));`,
      [first, place, join(outside, "elsewhere"), String(names.length)],
      stop,
      async () => {
        for (let step = 0; step < 3; step++) await linkBotSkills(root, id);
      },
    );
    const { put, during } = JSON.parse(out) as {
      put: { kind: string; at: string; ino: string }[];
      during: boolean;
    };
    expect(during).toBe(true);
    expect(put.length).toBeGreaterThan(0);
    // What it put is all there as it was.
    for (const { at, ino } of put) {
      expect(lstatSync(at, { bigint: true }).ino, at).toBe(BigInt(ino));
    }
    const counts = { engine: 0, folder: 0, junction: 0, kept: 0 };
    for (const name of readdirSync(place)) {
      const at = join(place, name);
      const own = put.find((each) => each.at === at);
      if (own !== undefined) counts[own.kind as "folder" | "junction"] += 1;
      else if (readlinkTarget(at) === join(folder, "skills", name)) counts.engine += 1;
      else {
        // The helper's new folder, which a file put in it kept from becoming a junction.
        expect(readdirSync(at)).toEqual(["agent.md"]);
        counts.kept += 1;
      }
    }
    console.log(
      `${counts.engine} junctions made, ${counts.folder} folders and ${counts.junction} junctions ` +
        `put first, ${counts.kept} new folders kept by a file put in them, ` +
        `${put.filter((each) => each.kind === "file").length} files put`,
    );
    expect(counts.engine).toBeGreaterThan(0);
  });
});

/** The folders of each place below the bot's. */
const PLACE_PARTS = [
  [".claude", "skills"],
  [".agents", "skills"],
];

const STOPPED = { made: [], taken: [], stopped: true };

/** An entry's ids, whole. */
function idOf(path: string): SeenId {
  const entry = lstatSync(path, { bigint: true });
  return { dev: entry.dev, ino: entry.ino };
}

/**
 * What the place at `parts` lacks, as the engine hands it on: each folder as it is, or missing, and
 * a link to each of the bot's skills `names`, which are there, with each one's folders as they are.
 */
function lackingAt(folder: string, parts: string[] | undefined, names: string[]): Lacking {
  const at = parts ?? [];
  const skills = idOf(join(folder, "skills"));
  return {
    parts: at,
    seen: at.map((_, index) => {
      const path = join(folder, ...at.slice(0, index + 1));
      return existsSync(path) ? idOf(path) : null;
    }),
    links: names.map((name) => ({
      from: "skills",
      name,
      source: [skills, idOf(join(folder, "skills", name))],
    })),
  };
}

/** A folder for each of `names` in the bot's `skills/`, each as an empty skill's. */
function skillFolders(folder: string, names: string[]): void {
  for (const name of names) mkdirSync(join(folder, "skills", name), { recursive: true });
}

/** The helper's PowerShell script, as its source holds it. */
const HELPER_SCRIPT =
  /String\.raw`([\s\S]*?)`;/.exec(
    readFileSync(new URL("../../src/bots/junctions.ts", import.meta.url), "utf8"),
  )?.[1] ?? "";

/** The script that reads a bot's places (scan.ts), as its source holds it. */
const SCAN_SCRIPT = (): string =>
  /String\.raw`([\s\S]*?)`;/.exec(
    readFileSync(new URL("../../src/bots/scan.ts", import.meta.url), "utf8"),
  )?.[1] ?? "";

/**
 * Windows' answers about an open folder, as the script asks for them, from fields a test sets: its
 * attributes, its 64-bit file index, the two halves of its 128-bit file id, its volume's serial
 * number and the volume's traits. Any other question is refused.
 */
const FAKE_NT = `Add-Type -TypeDefinition @'
using System;
public static class FakeNt {
  public static uint kind; public static ulong index; public static ulong low; public static ulong high;
  public static uint serial; public static uint flags;
  static int Put(byte[] buffer, int at, byte[] bytes) {
    Array.Copy(bytes, 0, buffer, at, Math.Min(bytes.Length, buffer.Length - at));
    return 0;
  }
  public static int NtQueryInformationFile(IntPtr handle, byte[] io, byte[] buffer, uint length, uint asked) {
    if (asked == 35) return Put(buffer, 0, BitConverter.GetBytes(kind));
    if (asked == 6) return Put(buffer, 0, BitConverter.GetBytes(index));
    if (asked == 59) {
      Put(buffer, 0, BitConverter.GetBytes((ulong)serial));
      Put(buffer, 8, BitConverter.GetBytes(low));
      return Put(buffer, 16, BitConverter.GetBytes(high));
    }
    return -1073741821;
  }
  public static int NtQueryVolumeInformationFile(IntPtr handle, byte[] io, byte[] buffer, uint length, uint asked) {
    if (asked == 1) return Put(buffer, 8, BitConverter.GetBytes(serial));
    if (asked == 5) return Put(buffer, 0, BitConverter.GetBytes(flags));
    return -1073741821;
  }
}
'@`;

/** A folder on NTFS, with made-up ids: its 64-bit index is its whole file id. */
const FOLDER: Record<string, string> = {
  kind: "0x10",
  index: "281474976710913",
  low: "281474976710913",
  high: "0",
  serial: "305419896",
  flags: "0x03E72EFF",
};

/** The target of the link at `path`, or undefined when it is not one. */
function readlinkTarget(path: string): string | undefined {
  try {
    return readlinkSync(path);
  } catch {
    return undefined;
  }
}

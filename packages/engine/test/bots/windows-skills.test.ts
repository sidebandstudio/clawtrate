// A bot's skill links on Windows, made in temporary folders of the test's own. There a link needs
// Developer Mode or an administrator, so the stand-in for `node:fs` below refuses every link but a
// junction, as Windows refuses one to an account without that right: what passes here passes on
// such an account. Folders that cannot be made or listed come from Windows' own means, a folder
// held open sharing nothing, as another program can hold one. Skipped elsewhere.
import type * as fs from "node:fs";
import {
  closeSync,
  constants,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmdirSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../../test/temp-dir.ts";
import { linkSkills } from "../../src/bots/skills.ts";
import { addSkillFile, createBot, linkBotSkills, listBotFolder } from "../../src/index.ts";

/** What the stand-in runs: before each junction is made, and around each open. */
const hooks = vi.hoisted(() => ({
  linking: null as ((path: string) => void) | null,
  opening: null as ((path: string) => (() => void) | undefined) | null,
}));
vi.mock("node:fs", async (importOriginal) => {
  const original = await importOriginal<typeof fs>();
  const symlinkSync = ((target: fs.PathLike, path: fs.PathLike, type?: fs.symlink.Type | null) => {
    // As Windows answers an account that may not make links: ERROR_PRIVILEGE_NOT_HELD.
    if (type !== "junction") {
      throw Object.assign(new Error("EPERM: operation not permitted, symlink"), { code: "EPERM" });
    }
    const linking = hooks.linking;
    hooks.linking = null;
    try {
      linking?.(String(path));
    } finally {
      hooks.linking = linking;
    }
    original.symlinkSync(target, path, type);
  }) as typeof fs.symlinkSync;
  const openSync = ((path: fs.PathLike, ...rest: unknown[]) => {
    const after = hooks.opening?.(String(path));
    try {
      return (original.openSync as (...args: unknown[]) => number)(path, ...rest);
    } finally {
      after?.();
    }
  }) as typeof fs.openSync;
  return {
    ...original,
    symlinkSync,
    openSync,
    default: { ...original, symlinkSync, openSync },
  };
});

const PLACES = [".claude/skills", ".agents/skills"];
const codeOf = (error: unknown) => (error as { code?: string }).code;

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
    hooks.linking = null;
    hooks.opening = null;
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

const shape = (left: { reason: string; name: string | null; path: string }[]) =>
  left.map(({ reason, name, path }) => [reason, name, path]).sort();

describe.runIf(process.platform === "win32")("a bot's skills on Windows, links refused", () => {
  it("links each skill with a junction that opens to it, and makes nothing more after", async () => {
    const { root, id, folder } = setUp();
    expect(linkBotSkills(root, id)).toEqual([]);
    for (const place of PLACES) {
      for (const name of ["alpha", "beta"]) {
        const at = join(folder, place, name);
        expect(lstatSync(at).isSymbolicLink(), `${place}/${name}`).toBe(true);
        expect(readlinkSync(at)).toBe(join(folder, "skills", name));
        expect(readFileSync(join(at, "SKILL.md"), "utf8")).toBe(`# ${name}\n`);
      }
    }
    const seen = lstatSync(join(folder, ".claude", "skills", "alpha"), { bigint: true }).ino;
    expect(linkBotSkills(root, id)).toEqual([]);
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
    expect(shape(linkBotSkills(root, id))).toEqual([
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

  it("gives a place another program holds open no links, says so, and fills the other", () => {
    const { root, id, folder } = setUp(["alpha"]);
    const place = join(folder, ".claude", "skills");
    mkdirSync(place, { recursive: true });
    holdOpen(place);
    expect(shape(linkBotSkills(root, id))).toEqual([["place", null, ".claude/skills"]]);
    expect(() => lstatSync(join(place, "alpha"))).toThrow(/ENOENT/);
    expect(readlinkSync(join(folder, ".agents", "skills", "alpha"))).toBe(
      join(folder, "skills", "alpha"),
    );
  });

  it("makes no link in a place whose folder above another program holds open, and says so", () => {
    const { root, id, folder } = setUp(["alpha"]);
    mkdirSync(join(folder, ".claude"));
    holdOpen(join(folder, ".claude"));
    expect(shape(linkBotSkills(root, id))).toEqual([["place", null, ".claude/skills"]]);
    // Its folder was made, as a place's may be; nothing is in it.
    expect(readdirSync(join(folder, ".claude", "skills"))).toEqual([]);
    expect(readlinkSync(join(folder, ".agents", "skills", "alpha"))).toBe(
      join(folder, "skills", "alpha"),
    );
  });

  it("keeps the folders above a junction where they are while it is made, and lets them go after", () => {
    const { root, id, folder, outside } = setUp(["alpha"]);
    const tried: string[] = [];
    // While each junction is made: swap the place for a junction to the folder outside, so that a
    // junction made by path would land there; failing that, move the folder above the place.
    hooks.linking = (path) => {
      const place = dirname(path);
      const top = dirname(place);
      try {
        swapForJunction(place, join(outside, "elsewhere"));
        tried.push("skills: swapped");
        return;
      } catch (error) {
        tried.push(`skills: ${codeOf(error)}`);
      }
      try {
        renameSync(top, `${top}-away`);
        tried.push(`${basename(top)}: moved`);
      } catch (error) {
        tried.push(`${basename(top)}: ${codeOf(error)}`);
      }
    };
    expect(linkBotSkills(root, id)).toEqual([]);
    expect(tried).toEqual(["skills: EBUSY", ".claude: EBUSY", "skills: EBUSY", ".agents: EBUSY"]);
    for (const place of PLACES) {
      expect(readlinkSync(join(folder, place, "alpha"))).toBe(join(folder, "skills", "alpha"));
    }
    // Let go once the links are made.
    for (const top of [".claude", ".agents"]) {
      renameSync(join(folder, top), join(folder, `${top}-moved`));
      renameSync(join(folder, `${top}-moved`), join(folder, top));
    }
  });

  it("holds no folder but the one it saw: one swapped and back around the hold's open is refused", () => {
    const { folder, outside } = setUp(["alpha"]);
    const top = join(folder, ".claude");
    mkdirSync(join(top, "skills"), { recursive: true });
    // `.claude` a junction to the folder outside while it is opened, and itself again after: the
    // open holds the folder outside, and the path shows the folder the walk saw.
    hooks.opening = (path) => {
      if (path !== top) return undefined;
      swapForJunction(top, join(outside, "elsewhere"));
      return () => {
        rmdirSync(top);
        renameSync(`${top}-away`, top);
      };
    };
    expect(shape(linkSkills(folder))).toEqual([["place", null, ".claude/skills"]]);
    expect(readdirSync(join(top, "skills"))).toEqual([]);
    expect(readlinkSync(join(folder, ".agents", "skills", "alpha"))).toBe(
      join(folder, "skills", "alpha"),
    );
  });
});

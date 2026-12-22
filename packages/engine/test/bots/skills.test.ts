import { spawn, spawnSync } from "node:child_process";
import type * as fs from "node:fs";
import {
  chmodSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ScriptedAgent, type ScriptStep } from "@clawtrate/agents";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../../test/temp-dir.ts";
import {
  addSkillFile,
  BotError,
  createBot,
  createTurnRunner,
  linkBotSkills,
  listBotFiles,
  PLACE_ENTRIES_MAX,
  listBotFolder,
  Live,
  readBotFile,
  SESSION_IDLE_MS,
  readBot,
  writeBot,
  writeBotFile,
  type SkillCalls,
} from "../../src/index.ts";
import { readSkills } from "../../src/bots/learned.ts";
import {
  BOT_FILE_MAX_BYTES,
  SKILL_LINES_A_TURN,
  type SkillInventory,
} from "../../src/wire/frames.ts";
import { createTask, sendMessage, taskIdOf, testRecord } from "../helpers.ts";
import { manualClock, owner, serve, type Frame } from "../socket.ts";

// Observe the actual descriptors used by the inventory, including calls within a file helper.
interface Probe {
  refuseReference?: boolean;
  opened?: (stat: fs.Stats) => void;
  read?: (stat: fs.Stats) => void;
  listed?: (dir: fs.Dir) => void;
  beforeOpen?: (path: string) => void;
  beforeList?: () => void;
  afterStat?: (path: string) => void;
}
const probe = vi.hoisted(() => ({ current: undefined as Probe | undefined }));
vi.mock("node:fs", async (original) => {
  const actual = await original<typeof fs>();
  const wrapped: Record<string, unknown> = { ...actual };
  for (const key of [
    "openSync",
    "opendirSync",
    "readSync",
    "readFileSync",
    "lstatSync",
    "readdirSync",
  ] as const) {
    const run = actual[key] as (...args: unknown[]) => unknown;
    wrapped[key] = (...args: unknown[]) => {
      const check = probe.current;
      if (!check) return run(...args);
      if (check.refuseReference && /^\/(?:\.vol|proc\/self\/fd)\//.test(String(args[0])))
        throw new Error("No directory reference");
      if (key === "openSync") check.beforeOpen?.(String(args[0]));
      if (key === "opendirSync") check.beforeList?.();
      const result = run(...args);
      const target = args[0] as number | string;
      if (key === "openSync") check.opened?.(actual.fstatSync(result as number));
      if (key === "readSync" || key === "readFileSync")
        check.read?.(
          typeof target === "number" ? actual.fstatSync(target) : actual.statSync(target),
        );
      if (key === "opendirSync" || key === "readdirSync") {
        check.opened?.(actual.statSync(String(target)));
        if (key === "opendirSync") check.listed?.(result as fs.Dir);
      }
      if (key === "lstatSync") check.afterStat?.(String(target));
      return result;
    };
  }
  return { ...wrapped, default: wrapped };
});

async function observe(read: () => Promise<SkillInventory>, check: Probe) {
  probe.current = check;
  try {
    return await read();
  } finally {
    probe.current = undefined;
  }
}

const PLACES = [".claude/skills", ".agents/skills"];
const SYSTEM: SkillCalls = {
  link: (target, path) => symlinkSync(target, path),
  list: (path) => readdirSync(path),
};

const SOURCE = readFileSync(new URL("../../src/bots/skills.ts", import.meta.url), "utf8");

/** What each module may give the skills code: the names it uses today, none renamed. */
const ALLOWED_IMPORTS: Record<string, string[]> = {
  "node:fs": ["mkdirSync", "opendirSync", "readlinkSync", "symlinkSync"],
  "node:path": ["join"],
  "./files.ts": [
    "BotError",
    "codeOf",
    "confirmFolders",
    "entryAt",
    "isDeviceName",
    "PLAIN_NAME",
    "type Folder",
    "walk",
  ],
};

/** Each call of `name` in `code`, by its arguments as written, nested brackets kept. */
function callsOf(code: string, name: string): string[] {
  const found: string[] = [];
  for (const match of code.matchAll(new RegExp(`(?<![.\\w])${name}\\s*\\(`, "g"))) {
    let depth = 1;
    let at = (match.index ?? 0) + match[0].length;
    const from = at;
    for (; at < code.length && depth > 0; at++) {
      if (code[at] === "(") depth += 1;
      if (code[at] === ")") depth -= 1;
    }
    found.push(code.slice(from, at - 1));
  }
  return found;
}

/**
 * What in the skills code's source is not on the list: an import from another module, of another
 * name, renamed or whole; a `require` or a dynamic import; a call of `walk` whose last argument is
 * not the literal `false`.
 */
function scanSkillsSource(source: string): string[] {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
  const problems: string[] = [];
  const imports = [...code.matchAll(/^\s*import\s+([\s\S]*?)\s+from\s+"([^"]+)";?/gm)];
  const allImports = code.match(/^\s*import\b/gm)?.length ?? 0;
  if (imports.length !== allImports) problems.push("an import that is not read as one");
  for (const [, what, from] of imports) {
    const allowed = ALLOWED_IMPORTS[from as string];
    const names = /^\{([\s\S]*)\}$/.exec((what as string).trim())?.[1];
    if (allowed === undefined || names === undefined) {
      problems.push(`import ${what} from ${from}`);
      continue;
    }
    for (const name of names.split(",").map((each) => each.trim().replace(/\s+/g, " "))) {
      if (name !== "" && !allowed.includes(name)) problems.push(`${name} from ${from}`);
    }
  }
  if (/\brequire\s*\(|\bimport\s*\(|process\.binding/.test(code)) problems.push("a loaded module");
  for (const args of callsOf(code, "walk")) {
    if (!/,\s*false\s*$/.test(args)) problems.push(`walk(${args})`);
  }
  return problems;
}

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

/**
 * Throws unless `folder` holds what `before` held, as it was. A race may only have added an empty
 * folder or a link (the module's two leftovers); anything else added, changed or gone fails.
 */
function onlyLeftovers(before: Map<string, string>, folder: string): string[] {
  const after = contentsOf(folder);
  for (const [path, what] of before) expect(after.get(path), path).toBe(what);
  const added = [...after].filter(([path]) => !before.has(path));
  // A folder made by the race may hold links the race made in it too.
  const leftoverAt = (path: string): boolean => {
    const what = after.get(path) ?? "";
    if (what.startsWith("link ")) return true;
    return (
      what === "folder" &&
      readdirSync(join(folder, path)).every((name) => leftoverAt(`${path}/${name}`))
    );
  };
  for (const [path, what] of added) {
    const leftover = leftoverAt(path);
    expect(leftover, `${path} is ${what}`).toBe(true);
  }
  return added.map(([path]) => path);
}

/** A bot with the skills `skills` and, beside the bots root, a folder nothing may change. */
function setUp(skills: string[] = ["alpha", "beta"]) {
  const parent = tempDir("bot-skills-");
  const root = join(parent, "bots");
  const outside = join(parent, "outside");
  mkdirSync(root);
  mkdirSync(join(outside, "elsewhere"), { recursive: true });
  writeFileSync(join(outside, "elsewhere", "SKILL.md"), "not the bot's");
  writeFileSync(join(outside, "alpha"), "a file outside, at a skill's name");
  const { id } = createBot(root, { name: "Ada", job: "Job.", agent: "codex" });
  const folder = join(root, id);
  for (const name of skills) addSkill(root, id, name);
  const before = contentsOf(outside);
  onTestFinished(() => expect(contentsOf(outside)).toEqual(before));
  return { root, id, folder, outside };
}

const addSkill = (root: string, id: string, name: string, text = `# ${name}\n`) =>
  addSkillFile(root, id, ["skills", name, "SKILL.md"], new TextEncoder().encode(text));

/** A folder holding a `SKILL.md`, as an agent writes one where its program looks. */
function agentSkill(at: string, text = "the agent's\n"): void {
  mkdirSync(at, { recursive: true });
  writeFileSync(join(at, "SKILL.md"), text);
}

const linkAt = (folder: string, path: string): string | undefined => {
  try {
    return lstatSync(join(folder, path)).isSymbolicLink()
      ? readlinkSync(join(folder, path))
      : undefined;
  } catch {
    return undefined;
  }
};

const shape = (left: { reason: string; name: string | null; path: string }[]) =>
  left.map(({ reason, name, path }) => [reason, name, path]).sort();

const refusal = (run: () => unknown): string | undefined => {
  try {
    run();
  } catch (error) {
    if (error instanceof BotError) return error.code;
    throw error;
  }
  return undefined;
};

describe("the module that links a bot's skills", () => {
  it("imports only what it reads with, and makes folders and links", () => {
    expect(scanSkillsSource(SOURCE)).toEqual([]);
  });

  it("fails on each harmful spelling put into a copy of its source", () => {
    const spellings = [
      'import * as fs from "node:fs";\nfs.unlinkSync("x");',
      'import { rmSync as clear } from "fs";',
      'import { writeFile as put } from "./files.ts";',
      "walk(folder, parts, make);",
      'import { renameSync as move } from "node:fs";',
    ];
    for (const spelling of spellings) {
      expect(scanSkillsSource(`${SOURCE}\n${spelling}\n`), spelling).not.toEqual([]);
    }
  });
});

describe("a bot's skills where its agent finds them", () => {
  it("links each skill in both places and keeps them across an agent change", async () => {
    const { root, id, folder } = setUp();
    expect(linkBotSkills(root, id)).toEqual([]);
    for (const place of PLACES) {
      expect(linkAt(folder, `${place}/alpha`)).toBe("../../skills/alpha");
      expect(linkAt(folder, `${place}/beta`)).toBe("../../skills/beta");
      expect(readFileSync(join(folder, place, "alpha", "SKILL.md"), "utf8")).toBe("# alpha\n");
    }
    const seen = lstatSync(join(folder, ".claude/skills/alpha")).ino;
    linkBotSkills(root, id);
    expect(lstatSync(join(folder, ".claude/skills/alpha")).ino).toBe(seen);
    addSkill(root, id, "gamma");
    writeBot(root, id, { ...readBot(root, id), agent: "claude" });
    linkBotSkills(root, id);
    for (const place of PLACES) {
      expect(readdirSync(join(folder, place)).sort()).toEqual(["alpha", "beta", "gamma"]);
    }
    const listed = await listBotFolder(root, id, ".claude/skills", null, 10);
    expect(listed.entries.every((entry) => entry.engine)).toBe(true);
  });

  it("leaves a link whose skill is gone, and says nothing of it", () => {
    const { root, id, folder } = setUp();
    linkBotSkills(root, id);
    rmSync(join(folder, "skills", "beta"), { recursive: true });
    expect(linkBotSkills(root, id)).toEqual([]);
    for (const place of PLACES) expect(linkAt(folder, `${place}/beta`)).toBe("../../skills/beta");
    // The skill back under that name: the link is right again.
    addSkill(root, id, "beta");
    expect(readFileSync(join(folder, ".agents/skills/beta/SKILL.md"), "utf8")).toBe("# beta\n");
  });

  it("leaves a link to elsewhere at a skill's name, says so, and leaves one at another name alone", () => {
    const { root, id, folder, outside } = setUp();
    const place = join(folder, ".claude", "skills");
    mkdirSync(place, { recursive: true });
    symlinkSync(join(outside, "elsewhere"), join(place, "alpha"));
    symlinkSync(join(outside, "elsewhere"), join(place, "other"));
    expect(shape(linkBotSkills(root, id))).toEqual([
      ["in-the-way", "alpha", ".claude/skills/alpha"],
    ]);
    expect(linkAt(folder, ".claude/skills/alpha")).toBe(join(outside, "elsewhere"));
    expect(linkAt(folder, ".claude/skills/other")).toBe(join(outside, "elsewhere"));
  });

  it("leaves a folder or a file at a skill's name as it is, and says so", () => {
    const { root, id, folder } = setUp(["alpha", "beta", "gamma"]);
    const place = join(folder, ".claude", "skills");
    mkdirSync(join(place, "alpha"), { recursive: true });
    writeFileSync(join(place, "alpha", "notes.md"), "the agent's notes");
    writeFileSync(join(place, "beta"), "a file");
    expect(shape(linkBotSkills(root, id))).toEqual([
      ["in-the-way", "alpha", ".claude/skills/alpha"],
      ["in-the-way", "beta", ".claude/skills/beta"],
    ]);
    expect(readFileSync(join(place, "alpha", "notes.md"), "utf8")).toBe("the agent's notes");
    expect(readFileSync(join(place, "beta"), "utf8")).toBe("a file");
    expect(linkAt(folder, ".claude/skills/gamma")).toBe("../../skills/gamma");
  });

  it("makes no place for a bot with no skills", () => {
    const { root, id, folder } = setUp([]);
    expect(linkBotSkills(root, id)).toEqual([]);
    expect(readdirSync(folder)).not.toContain(".claude");
    expect(readdirSync(folder)).not.toContain(".agents");
  });

  it("puts nothing through a place that is a link or a file, and says so", () => {
    const { root, id, folder, outside } = setUp();
    mkdirSync(join(folder, ".claude"));
    symlinkSync(join(outside, "elsewhere"), join(folder, ".claude", "skills"));
    writeFileSync(join(folder, ".agents"), "a file");
    expect(shape(linkBotSkills(root, id))).toEqual([
      ["place", null, ".agents/skills"],
      ["place", null, ".claude/skills"],
    ]);
    rmSync(join(folder, ".claude"), { recursive: true });
    symlinkSync(outside, join(folder, ".claude"));
    expect(linkBotSkills(root, id)[0]).toMatchObject({ reason: "place", path: ".claude/skills" });
  });

  it("fills one place when the other cannot be made, and says which", () => {
    const { root, id, folder } = setUp();
    mkdirSync(join(folder, ".claude"));
    chmodSync(join(folder, ".claude"), 0o555);
    onTestFinished(() => chmodSync(join(folder, ".claude"), 0o755));
    expect(shape(linkBotSkills(root, id))).toEqual([["place", null, ".claude/skills"]]);
    expect(linkAt(folder, ".agents/skills/alpha")).toBe("../../skills/alpha");
  });

  it.skipIf(process.getuid?.() === 0)(
    "skips a skill folder it cannot read in a place, says so, and still lists the rest",
    () => {
      const { root, id, folder } = setUp(["alpha"]);
      const closed = join(folder, ".claude", "skills", "closed");
      agentSkill(closed);
      agentSkill(join(folder, ".claude", "skills", "made"));
      chmodSync(closed, 0o000);
      onTestFinished(() => chmodSync(closed, 0o755));
      expect(shape(linkBotSkills(root, id))).toEqual([
        ["in-the-way", "closed", ".claude/skills/closed"],
      ]);
      expect(linkAt(folder, ".agents/skills/made")).toBe("../../.claude/skills/made");
      expect(linkAt(folder, ".agents/skills/alpha")).toBe("../../skills/alpha");
      const names = listBotFiles(root, id).map((file) => file.name);
      expect(names).toContain(".claude/skills/made/SKILL.md");
      expect(names).not.toContain(".claude/skills/closed/SKILL.md");
    },
  );

  for (const mode of [0o000, 0o300]) {
    it.skipIf(process.getuid?.() === 0)(
      `reports a place of mode ${mode.toString(8).padStart(3, "0")} and fills the other`,
      () => {
        const { root, id, folder } = setUp(["alpha"]);
        const place = join(folder, ".claude", "skills");
        mkdirSync(place, { recursive: true });
        chmodSync(place, mode);
        onTestFinished(() => chmodSync(place, 0o755));
        expect(shape(linkBotSkills(root, id))).toEqual([["place", null, ".claude/skills"]]);
        expect(linkAt(folder, ".agents/skills/alpha")).toBe("../../skills/alpha");
        expect(listBotFiles(root, id).map((file) => file.name)).toContain("skills/alpha/SKILL.md");
      },
    );
  }

  it("reads a place up to its bound: past it, the place gets no links and is said", () => {
    const { root, id, folder } = setUp(["alpha"]);
    const place = join(folder, ".claude", "skills");
    mkdirSync(place, { recursive: true });
    for (let n = 0; n <= PLACE_ENTRIES_MAX; n++) writeFileSync(join(place, `note-${n}`), "");
    const listed: number[] = [];
    const counting: SkillCalls = {
      ...SYSTEM,
      list: (path, max) => {
        const names = readdirSync(path).slice(0, max);
        listed.push(names.length);
        return names;
      },
    };
    expect(shape(linkBotSkills(root, id, counting))).toEqual([["place", null, ".claude/skills"]]);
    expect(Math.max(...listed)).toBe(PLACE_ENTRIES_MAX + 1);
    expect(linkAt(folder, ".claude/skills/alpha")).toBeUndefined();
    expect(linkAt(folder, ".agents/skills/alpha")).toBe("../../skills/alpha");
  });

  it("makes nothing more where a link is refused, and says so once a place", () => {
    const { root, id, folder } = setUp();
    const refused: SkillCalls = {
      ...SYSTEM,
      link: () => {
        throw Object.assign(new Error("links are refused here"), { code: "EPERM" });
      },
    };
    expect(shape(linkBotSkills(root, id, refused))).toEqual([
      ["place", null, ".agents/skills"],
      ["place", null, ".claude/skills"],
    ]);
    // The place's folder may have been made; nothing is in it.
    for (const place of PLACES) expect(readdirSync(join(folder, place))).toEqual([]);
  });

  it("says a name the file system takes as another one is in the way, and fills the rest", () => {
    const { root, id, folder } = setUp(["class", "alpha"]);
    // As a system that folds `ß` would: `claß` is there, so `class` cannot be made.
    mkdirSync(join(folder, ".claude", "skills"), { recursive: true });
    writeFileSync(join(folder, ".claude", "skills", "class"), "what the system calls claß");
    const folds: SkillCalls = {
      ...SYSTEM,
      list: (path) =>
        readdirSync(path).map((name) =>
          name === "class" && path.endsWith(".claude/skills") ? "claß" : name,
        ),
    };
    expect(shape(linkBotSkills(root, id, folds))).toEqual([
      ["in-the-way", "class", ".claude/skills/class"],
    ]);
    expect(linkAt(folder, ".claude/skills/alpha")).toBe("../../skills/alpha");
    expect(linkAt(folder, ".agents/skills/class")).toBe("../../skills/class");
  });
});

// Two names that differ only by case are one entry where case is ignored and two where it is kept,
// so no test here makes two such names on the real disk: the listing's stand-in plays each system,
// and each asserts the same.
describe("names that differ only in case or form", () => {
  it("leaves an agent's folder at another case of a skill's name, and takes it for no skill of its own", () => {
    const { root, id, folder } = setUp(["pdf"]);
    // Only `PDF` is made, before any link, so the disk holds one name either way.
    const theirs = join(folder, ".claude", "skills", "PDF");
    agentSkill(theirs);
    writeFileSync(join(theirs, "form.md"), "fields");
    expect(shape(linkBotSkills(root, id))).toEqual([["in-the-way", "PDF", ".claude/skills/PDF"]]);
    expect(readdirSync(theirs).sort()).toEqual(["SKILL.md", "form.md"]);
    expect(linkAt(folder, ".agents/skills/pdf")).toBe("../../skills/pdf");
    expect(readdirSync(join(folder, ".agents", "skills"))).toEqual(["pdf"]);
    expect(listBotFiles(root, id).map((file) => file.name)).not.toContain(
      ".claude/skills/PDF/SKILL.md",
    );
  });

  // What an `lstat` of `PDF` finds differs: where case is ignored it is the `pdf` link, where it is
  // kept the agent's own entry, here nothing at all. The line does not depend on it.
  for (const [system, extra] of [
    ["keeps case", ["PDF"]],
    ["ignores case and lists another form", []],
  ] as const) {
    it(`removes nothing at a name in another case or form, as a system that ${system} lists it`, () => {
      const { root, id, folder } = setUp(["pdf"]);
      linkBotSkills(root, id);
      const place = join(folder, ".claude", "skills");
      mkdirSync(join(place, "ｐｄｆ"));
      const listing: SkillCalls = {
        ...SYSTEM,
        list: (path) => (path === place ? [...extra, ...readdirSync(path)] : readdirSync(path)),
      };
      expect(shape(linkBotSkills(root, id, listing))).toEqual([
        ...extra.map((name) => ["in-the-way", name, `.claude/skills/${name}`]),
        ["in-the-way", "ｐｄｆ", ".claude/skills/ｐｄｆ"],
      ]);
      expect(linkAt(folder, ".claude/skills/pdf")).toBe("../../skills/pdf");
      expect(readdirSync(join(folder, ".agents", "skills"))).toEqual(["pdf"]);
    });
  }
});

describe("a skill the agent wrote where its program looks", () => {
  it("stays where it is: listed, read, linked into the other place, and never written", () => {
    const { root, id, folder } = setUp(["alpha"]);
    agentSkill(join(folder, ".claude", "skills", "made"), "# made\n");
    expect(linkBotSkills(root, id)).toEqual([]);
    expect(linkAt(folder, ".agents/skills/made")).toBe("../../.claude/skills/made");
    expect(readFileSync(join(folder, ".agents/skills/made/SKILL.md"), "utf8")).toBe("# made\n");
    const names = listBotFiles(root, id).map((file) => file.name);
    expect(names).toContain(".claude/skills/made/SKILL.md");
    expect(names).not.toContain(".agents/skills/made/SKILL.md");
    expect(readBotFile(root, id, ".claude/skills/made/SKILL.md").text).toBe("# made\n");
    expect(refusal(() => writeBotFile(root, id, ".claude/skills/made/SKILL.md", "x", null))).toBe(
      "invalid",
    );
    // The bot's own folder is not moved or changed.
    expect(readdirSync(join(folder, "skills"))).toEqual(["alpha"]);
  });

  it("does not list a linked folder or a hard-linked SKILL.md", () => {
    const { root, id, folder } = setUp(["alpha"]);
    const place = join(folder, ".agents", "skills");
    agentSkill(join(folder, "kept"));
    mkdirSync(place, { recursive: true });
    symlinkSync("../../kept", join(place, "linked"));
    mkdirSync(join(place, "hard"));
    linkSync(join(folder, "kept", "SKILL.md"), join(place, "hard", "SKILL.md"));
    const names = listBotFiles(root, id).map((file) => file.name);
    expect(names.filter((name) => name.startsWith(".agents"))).toEqual([]);
    expect(refusal(() => readBotFile(root, id, ".agents/skills/linked/SKILL.md"))).toBe("invalid");
  });

  it("is in the way, once said, when the bot has a skill of that name", () => {
    const { root, id, folder } = setUp(["alpha"]);
    agentSkill(join(folder, ".agents", "skills", "alpha"));
    expect(shape(linkBotSkills(root, id))).toEqual([
      ["in-the-way", "alpha", ".agents/skills/alpha"],
    ]);
    expect(linkAt(folder, ".claude/skills/alpha")).toBe("../../skills/alpha");
    expect(readFileSync(join(folder, ".agents/skills/alpha/SKILL.md"), "utf8")).toBe(
      "the agent's\n",
    );
  });
});

/**
 * Starts a process that swaps `a` and `b` (a folder and a link beside it) over and over, each swap
 * one atomic call: `renamex_np` with its swap flag on macOS, `renameat2` with its exchange flag on
 * Linux. Elsewhere, or with no Python, it renames twice in a tight loop. Stopped by its handle.
 */
function startSwapper(a: string, b: string): { stop: () => Promise<number>; atomic: boolean } {
  const script = `
import ctypes, sys, os
a, b = sys.argv[1].encode(), sys.argv[2].encode()
libc = ctypes.CDLL(None, use_errno=True)
if sys.platform == "darwin":
    swap = lambda: libc.renamex_np(a, b, 2)
else:
    swap = lambda: libc.renameat2(-100, a, -100, b, 2)
n = 0
while True:
    if swap() == 0:
        n += 1
    if n % 1000 == 0 and os.path.exists(sys.argv[3]):
        break
if n % 2 == 1:
    swap()
print(n)
`;
  const stopFile = `${a}.stop-swapper`;
  const python = spawnSync("python3", ["-c", "import ctypes"], { stdio: "ignore" }).status === 0;
  const child = python
    ? spawn("python3", ["-c", script, a, b, stopFile])
    : spawn(process.execPath, [
        "-e",
        `const fs = require("node:fs"); const [a, b, stop] = process.argv.slice(1); let n = 0;
         while (!fs.existsSync(stop)) { try { fs.renameSync(a, a + ".x"); fs.renameSync(b, a); fs.renameSync(a + ".x", b); n += 1; } catch {} }
         console.log(n);`,
        a,
        b,
        stopFile,
      ]);
  let out = "";
  child.stdout?.on("data", (data) => (out += String(data)));
  const ended = new Promise<number>((resolve) =>
    child.on("exit", () => resolve(Number(out.trim()))),
  );
  return {
    atomic: python,
    stop: async () => {
      writeFileSync(stopFile, "");
      const swaps = await ended;
      rmSync(stopFile);
      return swaps;
    },
  };
}

describe("a folder on the way swapped for a link while the engine makes links", () => {
  for (const swapped of [".claude/skills", ".claude", "skills"]) {
    it(`leaves the folder outside as it was when ${swapped} is swapped`, async () => {
      const { root, id, folder, outside } = setUp(["alpha"]);
      if (swapped === "skills") {
        for (let n = 0; n < 50; n++) addSkill(root, id, `kept-${n}`);
      }
      linkBotSkills(root, id);
      const before = contentsOf(outside);
      const path = join(folder, swapped);
      const beside = `${path}-link`;
      symlinkSync(join(outside, "elsewhere"), beside);
      const swapper = startSwapper(path, beside);
      let places = 0;
      try {
        for (let round = 0; round < 300; round++) {
          if (swapped === "skills") {
            // `skills/` is what is swapped: the test writes nothing there while it is, and takes
            // the links out of the places (which stay put) so each round makes them again.
            for (const place of PLACES) {
              for (const name of readdirSync(join(folder, place))) {
                if (lstatSync(join(folder, place, name)).isSymbolicLink()) {
                  unlinkSync(join(folder, place, name));
                }
              }
            }
          } else {
            // A new skill each round, so each round makes links.
            addSkill(root, id, `round-${round}`);
          }
          try {
            places += linkBotSkills(root, id).filter((each) => each.reason === "place").length;
          } catch {
            // The bot's folder could not be read at that moment.
          }
          if (round % 25 === 0) await new Promise((resolve) => setTimeout(resolve, 1));
        }
      } finally {
        const swaps = await swapper.stop();
        const added = onlyLeftovers(before, outside);
        console.log(
          `${swapped}: 300 rounds, ${swaps} ${swapper.atomic ? "atomic swaps" : "two-rename swaps"}, ` +
            `${places} places refused, leftovers outside: ${added.length}`,
        );
        rmSync(beside, { force: true });
      }
      // Only what a race may leave was added outside; the check at the test's end allows none.
      // Each leftover is removed once: one inside another leftover goes with it.
      const leftovers = onlyLeftovers(before, outside);
      for (const leftover of leftovers) {
        if (leftovers.some((each) => leftover.startsWith(`${each}/`))) continue;
        rmSync(join(outside, leftover), { recursive: true, force: true });
      }
    }, 120_000);
  }
});

/** A turn that waits until the test lets it go, then says "Done". */
const HOLD: ScriptStep[] = [
  { type: "pause", ms: 1 },
  { type: "say", pieces: ["Done"] },
];

/** A record, a turn runner whose scripted agent holds each turn, and the bot `bot-1`'s folder. */
function runnerWith(skills: string[]) {
  const parent = tempDir("bot-skills-runner-");
  const root = join(parent, "bots");
  mkdirSync(root);
  createBot(root, { id: "bot-1", name: "Bot", job: "Job.", agent: "codex" });
  for (const name of skills) addSkill(root, "bot-1", name);
  const folder = join(root, "bot-1");
  const record = testRecord();
  const clock = manualClock();
  // Past every command's time, so what they queue is due.
  clock.advance(10_000);
  const held: (() => void)[] = [];
  const agent = new ScriptedAgent({
    turns: Array.from({ length: 4 }, () => HOLD),
    clock: { sleep: () => new Promise<void>((resolve) => held.push(resolve)) },
  });
  const runner = createTurnRunner({
    record,
    agents: new Map([["codex", agent]]),
    resolveBot: async () => ({ folder, agent: "codex", instructions: "" }),
    live: new Live(),
    clock,
    skills: {
      link: (botId) => linkBotSkills(root, botId),
      read: (botId) => readSkills(root, botId),
    },
  });
  onTestFinished(() => runner.close());
  const worker = record.startWorker({ handlers: runner.handlers, now: clock.now });
  onTestFinished(() => worker.stop());
  const taskId = taskIdOf(createTask(record));
  let sent = 0;
  /** Sends a message, waits for its turn to hold, runs `during`, then lets the turn end. */
  const turn = async (during: () => void = () => {}) => {
    sent += 1;
    sendMessage(record, taskId, `m-${sent}`, 2000 + sent);
    await vi.waitFor(() => expect(held).toHaveLength(1));
    during();
    held.shift()?.();
    await vi.waitFor(() =>
      expect(
        record.snapshot(taskId).turns.filter((each) => each.status === "finished"),
      ).toHaveLength(sent),
    );
  };
  const lines = () =>
    record
      .snapshot(taskId)
      .messages.filter(
        (each) => each.line?.kind === "skill-left" || each.line?.kind === "skills-left",
      );
  const learned = () =>
    record.snapshot(taskId).messages.filter((each) => each.line?.kind === "skill-learned");
  return { folder, turn, lines, learned, clock };
}

describe("the turn runner and a bot's skills", () => {
  it("links before the session, links an agent's skill after the turn, and says a clash once", async () => {
    const { folder, turn, lines } = runnerWith(["alpha"]);
    await turn(() => {
      for (const place of PLACES) {
        expect(linkAt(folder, `${place}/alpha`)).toBe("../../skills/alpha");
      }
      agentSkill(join(folder, ".claude", "skills", "made"));
      rmSync(join(folder, ".agents", "skills", "alpha"));
      agentSkill(join(folder, ".agents", "skills", "alpha"));
    });
    expect(linkAt(folder, ".agents/skills/made")).toBe("../../.claude/skills/made");
    expect(lines().map((each) => [each.text, each.line])).toEqual([
      [
        ".agents/skills/alpha was left as it is: it is not a link to one of the bot's skills.",
        { kind: "skill-left", reason: "in-the-way", name: "alpha", path: ".agents/skills/alpha" },
      ],
    ]);
    await turn();
    expect(lines()).toHaveLength(1);
  });

  it("says at most five things a turn, cleaned, then how many more, and names those later", async () => {
    const { folder, turn, lines, clock } = runnerWith([]);
    const names = ["odd‮name\nwith break", ...Array.from({ length: 7 }, (_, n) => `s-${n}`)];
    const own = join(folder, "skills");
    mkdirSync(own);
    const place = join(folder, ".claude", "skills");
    mkdirSync(place, { recursive: true });
    for (const name of names.slice(1)) {
      agentSkill(join(own, name));
      writeFileSync(join(place, name), "in the way");
    }
    // The odd name is not a skill's: a link the agent made at another name is its own and not said.
    symlinkSync(join(folder, "SOUL.md"), join(place, names[0] as string));
    await turn();
    const first = lines();
    expect(first.map((each) => each.line?.kind)).toEqual([
      ...Array.from({ length: SKILL_LINES_A_TURN }, () => "skill-left"),
      "skills-left",
    ]);
    expect(first.at(-1)?.line).toEqual({ kind: "skills-left", count: 2 });
    expect(first.at(-1)?.text).toBe(
      "2 more things were left as they were in the bot's skill folders.",
    );
    for (const each of first) expect(each.text).not.toMatch(/[\p{Cc}\p{Cf}]/u);
    // The next session leaves out what was said: the two left are named, with no count.
    clock.advance(SESSION_IDLE_MS + 1);
    await turn();
    const second = lines().slice(first.length);
    expect(second.map((each) => (each.line as { name?: string }).name).sort()).toEqual([
      "s-5",
      "s-6",
    ]);
    clock.advance(SESSION_IDLE_MS + 1);
    await turn();
    expect(lines()).toHaveLength(first.length + 2);
  });

  it("#4491: says in the task that a turn changed another file of a skill than its SKILL.md, and nothing of a skill it left alone", async () => {
    const { folder, turn, learned } = runnerWith(["alpha", "beta"]);
    writeFileSync(join(folder, "skills/alpha/read.sh"), "echo old\n");
    await turn();
    expect(learned()).toEqual([]);
    await turn(() => writeFileSync(join(folder, "skills/alpha/read.sh"), "echo new\n"));
    expect(learned().map((each) => each.text)).toEqual(["Updated the skill alpha"]);
    await turn();
    expect(learned()).toHaveLength(1);
  });

  it("cleans a name and a path with breaks and marks", () => {
    const record = testRecord();
    const taskId = taskIdOf(createTask(record));
    const odd = "Alpha\u202E\nx";
    record.commit({
      id: "effect:skill-left:odd",
      kind: "turn.skill.left",
      payload: { taskId, reason: "in-the-way", name: odd, path: `.claude/skills/${odd}` },
      at: 3000,
    });
    const said = record.snapshot(taskId).messages.at(-1);
    expect(said?.line).toEqual({
      kind: "skill-left",
      reason: "in-the-way",
      name: "Alpha x",
      path: ".claude/skills/Alpha x",
    });
    expect(said?.text).toBe(
      ".claude/skills/Alpha x was left as it is: it is not a link to one of the bot's skills.",
    );
  });
});

describe("skill metadata", () => {
  async function reader(
    root: string,
    id: string,
    extra: string[] = [],
    seed?: (db: DatabaseSync) => void,
  ) {
    const path = join(tempDir("inventory-"), "record.sqlite");
    const record = testRecord(path, { botsRoot: root });
    const db = new DatabaseSync(path);
    try {
      db.prepare("UPDATE bots SET id = ?, created_at = ? WHERE id = 'bot-1'").run(
        id,
        readBot(root, id).createdAt,
      );
      for (const other of extra) {
        db.prepare(`INSERT INTO bots (id,name,picture_json,agent,permissions,created_at,status)
          VALUES (?,?,'null','codex','full',?,'ready')`).run(
          other,
          other,
          readBot(root, other).createdAt,
        );
      }
      seed?.(db);
    } finally {
      db.close();
    }
    const peer = await owner((await serve(record)).port);
    return async (payload: Frame = {}) => {
      peer.send({ t: "read", kind: "skills.inventory", id: "page", payload });
      const answer = await peer.next();
      expect(answer.ok).toBe(true);
      return answer.value as SkillInventory;
    };
  }

  it("#3610: lists program folders once and reads no skill text or unrelated bot files", async () => {
    const { root, id, folder } = setUp(["alpha"]);
    agentSkill(join(folder, ".agents/skills/native"));
    linkBotSkills(root, id);
    mkdirSync(join(folder, "memory"), { recursive: true });
    writeFileSync(join(folder, "memory", "note.md"), "Private note");
    const read = await reader(root, id);
    const opened: number[] = [];
    const reads: number[] = [];
    const memory = lstatSync(join(folder, "memory")).ino;
    const page = await observe(read, {
      opened: (stat) => {
        if (!stat.isDirectory() || stat.ino === memory) opened.push(stat.ino);
      },
      read: (stat) => reads.push(stat.ino),
    });
    expect(page.skills).toMatchObject([
      { name: "alpha", place: "skills", source: "local", editable: true },
      { name: "native", place: ".agents/skills", source: "local", editable: false },
    ]);
    const identity = lstatSync(join(folder, "bot.json")).ino;
    expect(reads).toEqual([identity]);
    expect(opened).toEqual([identity]);
  });

  it("#3610: a group read bit does not make the owner's unreadable skill editable", async () => {
    const { root, id, folder } = setUp(["alpha"]);
    const path = join(folder, "skills", "alpha", "SKILL.md");
    const read = await reader(root, id);
    chmodSync(path, 0o040);
    onTestFinished(() => chmodSync(path, 0o600));
    expect(await read()).toMatchObject({
      partial: true,
      bots: [{ scan: "partial" }],
      skills: [{ name: "alpha", source: "unreadable", fileVersion: null, editable: false }],
    });
    chmodSync(path, 0o400);
    expect(await read()).toMatchObject({
      partial: false,
      bots: [{ scan: "complete" }],
      skills: [{ name: "alpha", source: "local", fileVersion: expect.any(String), editable: true }],
    });
  });

  it("#3610: an inaccessible skill folder leaves its readable neighbors in the list", async () => {
    const { root, id } = setUp(["alpha", "beta", "gamma"]);
    const read = await reader(root, id);
    let refused = false;
    const page = await observe(read, {
      beforeOpen(path) {
        if (!path.endsWith("/beta")) return;
        refused = true;
        throw Object.assign(new Error("Permission denied"), { code: "EACCES" });
      },
    });
    expect(refused).toBe(true);
    expect(page).toMatchObject({
      partial: true,
      bots: [{ scan: "partial" }],
      skills: ["alpha", "gamma"].map((name) => ({
        name,
        place: "skills",
        source: "local",
        editable: false,
        reported: null,
      })),
    });
    expect((await read()).skills.map((row) => row.name)).toEqual(["alpha", "beta", "gamma"]);
  });

  it("#3610: no verified directory reference means no fallback through a mutable path", async () => {
    const { root, id } = setUp(["alpha"]);
    const read = await reader(root, id);
    const page = await observe(read, { refuseReference: true });
    expect(page).toMatchObject({ partial: true, bots: [{ scan: "unavailable" }], skills: [] });
  });

  it("#3610: a swap just before listing cannot open the outside directory", async () => {
    const { root, id, folder, outside } = setUp(["alpha"]);
    const read = await reader(root, id);
    const opened: number[] = [];
    const at = join(folder, "skills");
    let swapped = false;
    const page = await observe(read, {
      beforeList() {
        if (swapped) return;
        swapped = true;
        renameSync(at, at + "-old");
        symlinkSync(outside, at);
      },
      opened: (stat) => opened.push(stat.ino),
    });
    expect(swapped).toBe(true);
    expect(opened).not.toContain(lstatSync(outside).ino);
    expect(page).toMatchObject({ partial: true, skills: [] });
  });

  it("#3610: a skill folder swapped after inspecting its file cannot redirect a file open", async () => {
    const { root, id, folder, outside } = setUp(["alpha"]);
    const read = await reader(root, id);
    const at = join(folder, "skills", "alpha");
    const target = join(outside, "elsewhere");
    let swapped = false;
    const opened: number[] = [];
    const page = await observe(read, {
      afterStat(path) {
        if (swapped || !path.endsWith("/SKILL.md")) return;
        swapped = true;
        renameSync(at, at + "-old");
        symlinkSync(target, at);
      },
      opened: (stat) => opened.push(stat.ino),
    });
    expect(swapped).toBe(true);
    expect(opened).not.toContain(lstatSync(join(target, "SKILL.md")).ino);
    expect(page).toMatchObject({ partial: true, skills: [] });
  });

  it("#3610: replacing a bot after its identity read discards all local evidence", async () => {
    const { root, id, folder } = setUp(["alpha"]);
    const read = await reader(root, id);
    const replacement = tempDir("other-bot-");
    createBot(replacement, {
      id,
      name: "Pear",
      agent: "codex",
      job: "Helps.",
      at: readBot(root, id).createdAt + 1,
    });
    addSkill(replacement, id, "different");
    const identity = lstatSync(join(folder, "bot.json")).ino;
    let swapped = false;
    const page = await observe(read, {
      read(stat) {
        if (swapped || stat.ino !== identity) return;
        swapped = true;
        renameSync(folder, folder + "-old");
        renameSync(join(replacement, id), folder);
      },
    });
    expect(swapped).toBe(true);
    expect(page).toMatchObject({ partial: true, bots: [{ scan: "unavailable" }], skills: [] });
  });

  it("#3610: replacing bot.json during a scan invalidates the local rows", async () => {
    const { root, id, folder } = setUp(["alpha"]);
    const read = await reader(root, id);
    const identity = join(folder, "bot.json");
    const bot = readBot(root, id);
    const page = await observe(read, {
      beforeList() {
        renameSync(identity, identity + ".old");
        writeFileSync(identity, JSON.stringify({ ...bot, createdAt: bot.createdAt + 1 }));
      },
    });
    expect(page).toMatchObject({ partial: true, bots: [{ scan: "unavailable" }], skills: [] });
  });

  it("#3610: a root changed during inspection contributes no file rows", async () => {
    const { root, id, folder } = setUp(["alpha", "beta"]);
    const read = await reader(root, id);
    const at = join(folder, "skills");
    let inspected = 0;
    let swapped = false;
    const page = await observe(read, {
      afterStat(path) {
        if (swapped || !path.endsWith("/SKILL.md")) return;
        if (++inspected < 2) return;
        swapped = true;
        renameSync(at, at + "-old");
        mkdirSync(at);
      },
    });
    expect(swapped).toBe(true);
    expect(page).toMatchObject({ partial: true, skills: [] });
  });

  it("#3610: even a discarded listing spends the global name budget and later roots stay closed", async () => {
    const { root, id, folder } = setUp([]);
    const others = ["Berry", "Cherry"].map(
      (name) => createBot(root, { name, agent: "codex", job: "Helps." }).id,
    );
    for (const bot of [id, ...others])
      for (const place of ["skills", ...PLACES])
        mkdirSync(join(root, bot, place), { recursive: true });
    const read = await reader(root, id, others);
    let names = 0;
    let roots = 0;
    const page = await observe(read, {
      listed(dir) {
        roots++;
        let count = 0;
        // Supply an overfull directory without making thousands of files.
        dir.readSync = () => {
          if (++count > 1001) return null;
          if (++names === 1) renameSync(join(folder, "skills"), join(folder, "old"));
          return { name: ".ignored-" + count } as fs.Dirent;
        };
      },
    });
    expect(names).toBe(4096);
    expect(roots).toBe(5);
    expect(page).toMatchObject({ partial: true, next: null, skills: [] });
    expect(page.bots.map((bot) => bot.scan)).toEqual(["partial", "partial", "partial"]);
  });

  it("#3610: blocks duplicate, case and Unicode clashes and refuses linked or oversized files", async () => {
    const { root, id, folder, outside } = setUp(["alpha", "beta", "gamma"]);
    const place = join(folder, ".agents/skills");
    for (const name of ["alpha", "Beta", "ｇamma"]) agentSkill(join(place, name));
    const skills = join(folder, "skills");
    for (const name of ["hard", "soft", "large"]) mkdirSync(join(skills, name));
    linkSync(join(outside, "alpha"), join(skills, "hard", "SKILL.md"));
    symlinkSync(join(outside, "alpha"), join(skills, "soft", "SKILL.md"));
    writeFileSync(join(skills, "large", "SKILL.md"), Buffer.alloc(BOT_FILE_MAX_BYTES + 1));
    const linked = tempDir("outside-place-");
    agentSkill(join(linked, "skills", "external"));
    symlinkSync(linked, join(folder, ".claude"));
    const read = await reader(root, id);
    const opened: number[] = [];
    const page = await observe(read, { opened: (stat) => opened.push(stat.ino) });
    for (const path of [linked, join(linked, "skills"), join(outside, "alpha")])
      expect(opened).not.toContain(lstatSync(path).ino);
    expect(page.partial).toBe(true);
    expect(
      page.skills
        .filter((s) => s.source === "conflict")
        .map((s) => s.name)
        .sort(),
    ).toEqual(["Beta", "alpha", "alpha", "beta", "gamma"]);
    expect(new Set(page.skills.map((s) => s.id)).size).toBe(8);
    expect(page.skills.filter((s) => s.source === "unreadable")).toMatchObject([
      { name: "hard", fileVersion: null },
      { name: "large", fileVersion: null },
      { name: "soft", fileVersion: null },
    ]);
    expect(page.skills.every((s) => s.editable === false)).toBe(true);
  });

  it("#3610: the bot and skill limits hold to the last page without matching a cut bot's files", async () => {
    const { root, id } = setUp(["alpha"]);
    const read = await reader(root, id, [], (db) => {
      // 255 earlier bots, then this one and one beyond the bot limit. The first twenty
      // reports leave 116 skill rows for this bot, fewer than its complete report.
      const insert =
        db.prepare(`INSERT INTO bots (id,name,picture_json,agent,permissions,created_at,status)
        VALUES (?,?,'null','codex','full',1,'failed')`);
      const commands = JSON.stringify([
        { kind: "skill", name: "alpha", description: "Reported" },
        ...Array.from({ length: 198 }, (_, i) => ({ kind: "skill", name: "topic" + i })),
      ]);
      const report = db.prepare(
        "UPDATE bots SET commands_json=?,commands_at=1,commands_under=? WHERE id=?",
      );
      const under = JSON.stringify(["codex", "codex"]);
      db.exec("BEGIN");
      for (let i = 0; i < 255; i++) {
        const name = "a-" + i;
        insert.run(name, name);
        if (i < 20) report.run(commands, under, name);
      }
      insert.run("z-last", "Last");
      report.run(commands, under, id);
      db.exec("COMMIT");
    });
    let bots = 0;
    let skills = 0;
    const matches: SkillInventory["skills"] = [];
    let page = await read();
    for (let part = 0; part < 44; part++) {
      expect(page.partial).toBe(true);
      expect(page.offset).toBe(bots + skills);
      bots += page.bots.length;
      skills += page.skills.length;
      matches.push(...page.skills.filter((skill) => skill.botId === id && skill.name === "alpha"));
      if (page.next === null) break;
      page = await read({ after: page.next });
    }
    expect(page.next).toBeNull();
    expect([bots, skills]).toEqual([256, 4096]);
    expect(matches).toMatchObject([
      { place: "skills", reported: null, description: null, editable: false },
      { place: null, reported: true, description: "Reported" },
    ]);
  });

  it("#3610: an overfull skill root marks the scan partial and pages stay bounded", async () => {
    const { root, id, folder } = setUp([]);
    for (let i = 0; i <= PLACE_ENTRIES_MAX; i++) agentSkill(join(folder, "skills", "ink" + i));
    const read = await reader(root, id);
    const page = await read();
    expect(page.partial).toBe(true);
    expect(page.skills.length + page.bots.length).toBe(100);
    expect(page.next).toEqual(expect.any(String));
    expect(page.skills.every((s) => s.editable === false)).toBe(true);
  });
});

import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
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
  listBotFolder,
  Live,
  readBotFile,
  SESSION_IDLE_MS,
  updateBot,
  writeBotFile,
  type SkillCalls,
} from "../../src/index.ts";
import { SKILL_LINES_A_TURN } from "../../src/wire/frames.ts";
import { createTask, sendMessage, taskIdOf, testRecord } from "../helpers.ts";
import { manualClock } from "../socket.ts";

const PLACES = [".claude/skills", ".agents/skills"];
const SYSTEM: SkillCalls = {
  link: (target, path) => symlinkSync(target, path),
  list: (path) => readdirSync(path),
};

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
  it("holds no call that removes, renames, copies or writes", () => {
    const source = readFileSync(new URL("../../src/bots/skills.ts", import.meta.url), "utf8");
    const code = source.replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");
    const harmful =
      /(?<![.\w])(unlink|rm|rmdir|rename|renamex|copyFile|cp|link|writeFile|appendFile|truncate|ftruncate|open|write|writeNewFile|makeFolder|utimes|lutimes|chmod|lchmod|chown|lchown|createWriteStream|mkdtemp)(Sync)?\s*\(/;
    expect(code.match(harmful)?.[0]).toBeUndefined();
    const fromFs = /import\s*\{([^}]*)\}\s*from\s*"node:fs"/.exec(code)?.[1] ?? "";
    expect(
      fromFs
        .split(",")
        .map((each) => each.trim())
        .filter(Boolean)
        .sort(),
    ).toEqual(["mkdirSync", "readdirSync", "readlinkSync", "symlinkSync"]);
    // `walk` makes folders by a rename when asked to; here it is only asked to look.
    expect(code).not.toMatch(/walk\([^)]*true/);
    expect(code).not.toMatch(/fs\/promises|from "node:fs\/|require\(/);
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
    updateBot(root, id, { agent: "claude" });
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

describe("names that differ only in case or form", () => {
  it("leaves an agent's folder at a skill's name in another case, on a system that ignores case", () => {
    const { root, id, folder } = setUp(["pdf"]);
    const theirs = join(folder, ".claude", "skills", "PDF");
    agentSkill(theirs);
    writeFileSync(join(theirs, "form.md"), "fields");
    expect(shape(linkBotSkills(root, id))).toEqual([["in-the-way", "PDF", ".claude/skills/PDF"]]);
    expect(readdirSync(theirs).sort()).toEqual(["SKILL.md", "form.md"]);
    expect(linkAt(folder, ".agents/skills/pdf")).toBe("../../skills/pdf");
  });

  it("removes nothing at a name in another case or form, as a system that keeps case lists it", () => {
    const { root, id, folder } = setUp(["pdf"]);
    linkBotSkills(root, id);
    const place = join(folder, ".claude", "skills");
    mkdirSync(join(place, "ｐｄｆ"));
    const keepsCase: SkillCalls = {
      ...SYSTEM,
      list: (path) => (path === place ? ["PDF", ...readdirSync(path)] : readdirSync(path)),
    };
    expect(shape(linkBotSkills(root, id, keepsCase))).toEqual([
      ["in-the-way", "PDF", ".claude/skills/PDF"],
      ["in-the-way", "ｐｄｆ", ".claude/skills/ｐｄｆ"],
    ]);
    expect(linkAt(folder, ".claude/skills/pdf")).toBe("../../skills/pdf");
  });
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
      for (const leftover of onlyLeftovers(before, outside)) {
        rmSync(join(outside, leftover), { recursive: true });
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
    skills: { link: (botId) => linkBotSkills(root, botId) },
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
  return { folder, turn, lines, clock };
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

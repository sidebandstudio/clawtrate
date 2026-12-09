import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { ScriptedAgent, type ScriptStep } from "@clawtrate/agents";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../../test/temp-dir.ts";
import {
  addSkillFile,
  createBot,
  createTurnRunner,
  gatherBotSkills,
  GATHER_ENTRIES,
  linkBotSkills,
  listBotFiles,
  listBotFolder,
  Live,
  newSkillMemory,
  SESSION_IDLE_MS,
  SKILL_MAX_BYTES,
  updateBot,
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
const NO_LINKS: SkillCalls = {
  ...SYSTEM,
  link: () => {
    throw Object.assign(new Error("links are refused here"), { code: "EPERM" });
  },
};

/** Every entry under `folder`, links read as links and files by their bytes, as one hash. */
function hashOf(folder: string): string {
  const hash = createHash("sha256");
  const visit = (at: string, path: string) => {
    for (const name of readdirSync(at).sort()) {
      const entry = lstatSync(join(at, name));
      hash.update(`${path}/${name}:${entry.mode}:${entry.mtimeMs}\0`);
      if (entry.isSymbolicLink()) hash.update(readlinkSync(join(at, name)));
      else if (entry.isDirectory()) visit(join(at, name), `${path}/${name}`);
      else hash.update(readFileSync(join(at, name)));
    }
  };
  visit(folder, "");
  return hash.digest("hex");
}

/** A bot with the skills `skills` and, beside the bots root, a folder nothing may touch. */
function setUp(skills: string[] = ["alpha", "beta"]) {
  const parent = tempDir("bot-skills-");
  const root = join(parent, "bots");
  const outside = join(parent, "outside");
  mkdirSync(root);
  mkdirSync(join(outside, "elsewhere"), { recursive: true });
  writeFileSync(join(outside, "elsewhere", "SKILL.md"), "not the bot's");
  const { id } = createBot(root, { name: "Ada", job: "Job.", agent: "codex" });
  const folder = join(root, id);
  for (const name of skills) addSkill(root, id, name);
  const before = hashOf(outside);
  // Nothing outside the bot's folder is written, whatever the test did.
  onTestFinished(() => expect(hashOf(outside)).toBe(before));
  return { root, id, folder, outside };
}

const addSkill = (root: string, id: string, name: string, text = `# ${name}\n`) =>
  addSkillFile(root, id, ["skills", name, "SKILL.md"], new TextEncoder().encode(text));

/** A folder holding a `SKILL.md`, as an agent makes one, with `files` beside it. */
function agentSkill(at: string, files: Record<string, string> = {}): void {
  mkdirSync(at, { recursive: true });
  writeFileSync(join(at, "SKILL.md"), "the agent's\n");
  for (const [name, text] of Object.entries(files)) writeFileSync(join(at, name), text);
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

const isRealFolder = (path: string): boolean => {
  try {
    return lstatSync(path).isDirectory();
  } catch {
    return false;
  }
};

const shape = (left: { reason: string; name: string | null; path: string }[]) =>
  left.map(({ reason, name, path }) => [reason, name, path]).sort();

describe("a bot's skills where its agent finds them", () => {
  it("links each skill in both places, follows the bot's skills/ and keeps them across an agent change", async () => {
    const { root, id, folder } = setUp();
    expect(linkBotSkills(root, id)).toEqual([]);
    for (const place of PLACES) {
      expect(linkAt(folder, `${place}/alpha`)).toBe("../../skills/alpha");
      expect(linkAt(folder, `${place}/beta`)).toBe("../../skills/beta");
      expect(readFileSync(join(folder, place, "alpha", "SKILL.md"), "utf8")).toBe("# alpha\n");
    }
    // Nothing differs, so nothing is written.
    const seen = lstatSync(join(folder, ".claude/skills/alpha")).ino;
    linkBotSkills(root, id);
    expect(lstatSync(join(folder, ".claude/skills/alpha")).ino).toBe(seen);

    rmSync(join(folder, "skills", "beta"), { recursive: true });
    addSkill(root, id, "gamma");
    linkBotSkills(root, id);
    for (const place of PLACES) {
      expect(readdirSync(join(folder, place)).sort()).toEqual(["alpha", "gamma"]);
      expect(linkAt(folder, `${place}/gamma`)).toBe("../../skills/gamma");
    }

    updateBot(root, id, { agent: "claude" });
    linkBotSkills(root, id);
    for (const place of PLACES) {
      expect(readdirSync(join(folder, place)).sort()).toEqual(["alpha", "gamma"]);
    }
    const listed = await listBotFolder(root, id, ".claude/skills", null, 10);
    expect(listed.entries.map(({ name, engine }) => [name, engine])).toEqual([
      ["alpha", true],
      ["gamma", true],
    ]);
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
    expect(readFileSync(join(folder, ".agents"), "utf8")).toBe("a file");

    rmSync(join(folder, ".claude"), { recursive: true });
    symlinkSync(outside, join(folder, ".claude"));
    expect(linkBotSkills(root, id)[0]).toMatchObject({ reason: "place", path: ".claude/skills" });
  });

  // Item 3. Before: the failure stopped the step, `.agents/skills` stayed empty and nothing was said.
  it("fills one place when the other cannot be made, and says which", () => {
    const { root, id, folder } = setUp();
    mkdirSync(join(folder, ".claude"));
    chmodSync(join(folder, ".claude"), 0o555);
    onTestFinished(() => chmodSync(join(folder, ".claude"), 0o755));
    expect(shape(linkBotSkills(root, id))).toEqual([["place", null, ".claude/skills"]]);
    expect(linkAt(folder, ".agents/skills/alpha")).toBe("../../skills/alpha");
    expect(linkAt(folder, ".agents/skills/beta")).toBe("../../skills/beta");
  });

  it("replaces a link to elsewhere under a skill's name, and leaves one under another name", () => {
    const { root, id, folder, outside } = setUp();
    mkdirSync(join(folder, ".claude", "skills"), { recursive: true });
    symlinkSync(join(outside, "elsewhere"), join(folder, ".claude", "skills", "alpha"));
    symlinkSync(join(outside, "elsewhere"), join(folder, ".claude", "skills", "other"));
    expect(shape(linkBotSkills(root, id))).toEqual([
      ["in-the-way", "other", ".claude/skills/other"],
    ]);
    expect(linkAt(folder, ".claude/skills/alpha")).toBe("../../skills/alpha");
    expect(linkAt(folder, ".claude/skills/other")).toBe(join(outside, "elsewhere"));
  });

  it("skips a skill in skills/ that is a link", () => {
    const { root, id, folder, outside } = setUp(["alpha"]);
    symlinkSync(join(outside, "elsewhere"), join(folder, "skills", "linked"));
    linkBotSkills(root, id);
    for (const place of PLACES) expect(readdirSync(join(folder, place))).toEqual(["alpha"]);
  });

  // Decision A. Before: a copy with a mark file was made in each place.
  it("makes nothing where a link is refused, and says so once a place", () => {
    const { root, id, folder } = setUp();
    expect(shape(linkBotSkills(root, id, NO_LINKS))).toEqual([
      ["place", null, ".agents/skills"],
      ["place", null, ".claude/skills"],
    ]);
    for (const place of PLACES) expect(readdirSync(join(folder, place))).toEqual([]);
  });

  // Decision B. Before: a folder or file at a skill's name was moved aside and removed whole.
  it("removes only links: what is not one, where a link goes, is left and said", () => {
    const { root, id, folder } = setUp(["alpha", "beta", "gamma"]);
    const place = join(folder, ".claude", "skills");
    mkdirSync(join(place, "alpha"), { recursive: true });
    writeFileSync(join(place, "alpha", "notes.md"), "the agent's notes");
    writeFileSync(join(place, "beta"), "a file");
    agentSkill(join(place, "gone"));
    const left = linkBotSkills(root, id);
    expect(shape(left)).toEqual([
      ["in-the-way", "alpha", ".claude/skills/alpha"],
      ["in-the-way", "beta", ".claude/skills/beta"],
    ]);
    expect(readFileSync(join(place, "alpha", "notes.md"), "utf8")).toBe("the agent's notes");
    expect(readFileSync(join(place, "beta"), "utf8")).toBe("a file");
    expect(linkAt(folder, ".claude/skills/gamma")).toBe("../../skills/gamma");
    // A skill taken out of skills/ takes only its link: the agent's folder at its name stays.
    rmSync(join(folder, "skills", "alpha"), { recursive: true });
    rmSync(join(folder, "skills", "gamma"), { recursive: true });
    linkBotSkills(root, id);
    expect(readdirSync(place).sort()).toEqual(["alpha", "beta", "gone"]);
    expect(readFileSync(join(place, "alpha", "notes.md"), "utf8")).toBe("the agent's notes");
  });

  // Item 7. This build makes no entry under a temporary name; one an earlier build left is dealt with.
  it("removes a link left under a temporary name and says what else is there", async () => {
    const { root, id, folder } = setUp(["alpha"]);
    const place = join(folder, ".claude", "skills");
    const stranded = ".alpha.0b0c6f9e-5d1e-4f5e-9a3b-1c2d3e4f5a6b.tmp";
    const strandedFolder = ".beta.0b0c6f9e-5d1e-4f5e-9a3b-1c2d3e4f5a6c.tmp";
    mkdirSync(place, { recursive: true });
    symlinkSync("../../skills/alpha", join(place, stranded));
    mkdirSync(join(place, strandedFolder));
    expect(shape(linkBotSkills(root, id))).toEqual([
      ["in-the-way", strandedFolder, `.claude/skills/${strandedFolder}`],
    ]);
    expect(readdirSync(place).sort()).toEqual([strandedFolder, "alpha"]);
    await gatherBotSkills(root, id, newSkillMemory());
    for (const at of PLACES) {
      expect(readdirSync(join(folder, at)).filter((name) => name.endsWith(".tmp"))).toEqual(
        at === ".claude/skills" ? [strandedFolder] : [],
      );
    }
  });
});

// Block 1. Before: the link step removed the agent's `PDF` folder whole, as `pdf` on this system.
describe("names that differ only in case or form", () => {
  it("leaves an agent's folder whose name is a skill's in another case, on a system that ignores case", async () => {
    const { root, id, folder } = setUp(["pdf"]);
    const theirs = join(folder, ".claude", "skills", "PDF");
    agentSkill(theirs, { "form.md": "fields" });
    linkBotSkills(root, id);
    const left = await gatherBotSkills(root, id, newSkillMemory());
    expect(shape(left)).toEqual([["agent-skill", "PDF", ".claude/skills/PDF"]]);
    expect(readdirSync(theirs).sort()).toEqual(["SKILL.md", "form.md"]);
    expect(readFileSync(join(theirs, "form.md"), "utf8")).toBe("fields");
    expect(linkAt(folder, ".agents/skills/pdf")).toBe("../../skills/pdf");
  });

  it("removes nothing at a name in another case or form, as a system that keeps case lists it", async () => {
    const { root, id, folder } = setUp(["pdf"]);
    linkBotSkills(root, id);
    const place = join(folder, ".claude", "skills");
    mkdirSync(join(place, "ｐｄｆ"));
    // A system that keeps case lists the link and an agent's entry beside it.
    const keepsCase: SkillCalls = {
      ...SYSTEM,
      list: (path) => (path === place ? ["PDF", ...readdirSync(path)] : readdirSync(path)),
    };
    expect(shape(linkBotSkills(root, id, keepsCase))).toEqual([
      ["in-the-way", "PDF", ".claude/skills/PDF"],
      ["in-the-way", "ｐｄｆ", ".claude/skills/ｐｄｆ"],
    ]);
    expect(linkAt(folder, ".claude/skills/pdf")).toBe("../../skills/pdf");
    expect(await gatherBotSkills(root, id, newSkillMemory(), keepsCase)).toEqual([]);
    expect(readdirSync(join(folder, "skills"))).toEqual(["pdf"]);
  });
});

// Block 2. A place swapped for a link to outside, over and over, while the engine writes in it.
describe("a place swapped for a link while the engine writes", () => {
  it("leaves the folder outside untouched", async () => {
    const { root, id, folder, outside } = setUp(["alpha", "beta"]);
    const place = join(folder, ".claude", "skills");
    const aside = join(folder, ".claude", "skills-real");
    linkBotSkills(root, id);
    const swapper = spawn(
      process.execPath,
      [
        "-e",
        `const fs = require("node:fs");
         const [place, aside, outside, ms] = process.argv.slice(1);
         const end = Date.now() + Number(ms);
         while (Date.now() < end) {
           try { fs.renameSync(place, aside); fs.symlinkSync(outside, place); } catch {}
           try { fs.unlinkSync(place); fs.renameSync(aside, place); } catch {}
         }
         try { fs.unlinkSync(place); } catch {}
         try { fs.renameSync(aside, place); } catch {}`,
        place,
        aside,
        join(outside, "elsewhere"),
        "1500",
      ],
      { stdio: "ignore" },
    );
    const ended = new Promise((resolve) => swapper.on("exit", resolve));
    for (let round = 0; round < 400; round++) {
      // Take the links out of the real place, wherever it is now, so each round writes again.
      for (const at of [place, aside]) {
        for (const name of ["alpha", "beta"]) {
          try {
            if (lstatSync(join(at, name)).isSymbolicLink() && isRealFolder(at)) {
              rmSync(join(at, name));
            }
          } catch {
            // Not there now.
          }
        }
      }
      try {
        linkBotSkills(root, id);
      } catch {
        // The bot's folder moved under the step: tried again next round.
      }
      if (round % 20 === 0) await new Promise((resolve) => setImmediate(resolve));
    }
    await ended;
    expect(readdirSync(join(outside, "elsewhere"))).toEqual(["SKILL.md"]);
    expect(readdirSync(outside)).toEqual(["elsewhere"]);
  });
});

describe("a skill the agent made comes back to the bot", () => {
  it("moves a skill folder from a place into skills/ and links it in both", async () => {
    const { root, id, folder } = setUp(["alpha"]);
    linkBotSkills(root, id);
    const made = join(folder, ".claude", "skills", "made");
    mkdirSync(join(made, "scripts"), { recursive: true });
    writeFileSync(join(made, "SKILL.md"), "# made\n");
    writeFileSync(join(made, "scripts", "run.sh"), "echo hi\n");
    expect(await gatherBotSkills(root, id, newSkillMemory())).toEqual([]);
    expect(readFileSync(join(folder, "skills", "made", "scripts", "run.sh"), "utf8")).toBe(
      "echo hi\n",
    );
    for (const place of PLACES) expect(linkAt(folder, `${place}/made`)).toBe("../../skills/made");
    expect(listBotFiles(root, id).map((file) => file.name)).toContain("skills/made/SKILL.md");
  });

  it("leaves a clash, a refused name, a link inside and one past the limit where they are", async () => {
    const { root, id, folder, outside } = setUp(["alpha"]);
    linkBotSkills(root, id);
    const place = join(folder, ".agents", "skills");
    rmSync(join(place, "alpha"));
    agentSkill(join(place, "alpha"));
    agentSkill(join(place, "bad name"));
    agentSkill(join(place, "linked"));
    symlinkSync(join(outside, "elsewhere"), join(place, "linked", "more"));
    agentSkill(join(place, "large"));
    truncateSync(writeAndPath(join(place, "large", "data.bin")), SKILL_MAX_BYTES + 1);
    expect(shape(await gatherBotSkills(root, id, newSkillMemory()))).toEqual([
      ["agent-skill", "alpha", ".agents/skills/alpha"],
      ["agent-skill", "bad name", ".agents/skills/bad name"],
      ["agent-skill", "large", ".agents/skills/large"],
      ["agent-skill", "linked", ".agents/skills/linked"],
    ]);
    // Nothing is lost: each is where it was, as it was, and the bot's own is unchanged.
    expect(readFileSync(join(place, "alpha", "SKILL.md"), "utf8")).toBe("the agent's\n");
    expect(readdirSync(join(folder, "skills"))).toEqual(["alpha"]);
    expect(readFileSync(join(folder, "skills", "alpha", "SKILL.md"), "utf8")).toBe("# alpha\n");
    for (const name of ["bad name", "large", "linked"]) {
      expect(isRealFolder(join(place, name))).toBe(true);
    }
  });

  // Item 5. Before: a skill holding a link counted as nothing, so this one came in past 64 MiB.
  it("counts a skill holding a link, or past a limit, towards the bot's total", async () => {
    const { root, id, folder, outside } = setUp([]);
    for (let n = 0; n < 8; n++) {
      addSkill(root, id, `big-${n}`);
      const at = join(folder, "skills", `big-${n}`);
      truncateSync(writeAndPath(join(at, "data.bin")), SKILL_MAX_BYTES - 16);
      symlinkSync(join(outside, "elsewhere"), join(at, "more"));
    }
    agentSkill(join(folder, ".claude", "skills", "small"), { "notes.md": "x".repeat(200) });
    expect(shape(await gatherBotSkills(root, id, newSkillMemory()))).toEqual([
      ["agent-skill", "small", ".claude/skills/small"],
    ]);
    expect(isRealFolder(join(folder, ".claude", "skills", "small"))).toBe(true);
  });

  // Item 6. Before: every refused folder was walked again at each turn's end, all at once.
  it("walks a refused folder once until it changes, within a budget, letting other work run", async () => {
    const { root, id, folder } = setUp([]);
    const place = join(folder, ".claude", "skills");
    const folders = Math.ceil(GATHER_ENTRIES / 1000) + 2;
    for (let n = 0; n < folders; n++) {
      const at = join(place, `wide-${n}`);
      agentSkill(at);
      for (let file = 0; file < 1000; file++) writeFileSync(join(at, `f${file}`), "");
    }
    const listed = new Map<string, number>();
    const counting: SkillCalls = {
      ...SYSTEM,
      list: (path) => {
        listed.set(path, (listed.get(path) ?? 0) + 1);
        return readdirSync(path);
      },
    };
    const memory = newSkillMemory();
    const order: string[] = [];
    setImmediate(() => order.push("other work"));
    const first = await gatherBotSkills(root, id, memory, counting);
    order.push("gathered");
    expect(order).toEqual(["other work", "gathered"]);
    // Not all in one turn's end: the budget stopped it; the next picks up the rest.
    expect(first.length).toBeGreaterThan(0);
    expect(first.length).toBeLessThan(folders);
    const second = await gatherBotSkills(root, id, memory, counting);
    expect(new Set([...first, ...second].map((each) => each.name)).size).toBe(folders);
    // A third walks none of them again; one that changes is walked again.
    listed.clear();
    expect(await gatherBotSkills(root, id, memory, counting)).toEqual([]);
    expect([...listed.keys()].filter((path) => path.includes("wide-"))).toEqual([]);
    writeFileSync(join(place, "wide-0", "f-new"), "");
    expect(shape(await gatherBotSkills(root, id, memory, counting))).toEqual([
      ["agent-skill", "wide-0", ".claude/skills/wide-0"],
    ]);
  }, 60_000);
});

function writeAndPath(path: string): string {
  writeFileSync(path, "");
  return path;
}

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
  const memory = newSkillMemory();
  const runner = createTurnRunner({
    record,
    agents: new Map([["codex", agent]]),
    resolveBot: async () => ({ folder, agent: "codex", instructions: "" }),
    live: new Live(),
    clock,
    skills: {
      link: (botId) => linkBotSkills(root, botId),
      gather: (botId) => gatherBotSkills(root, botId, memory),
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
  return { record, folder, taskId, turn, lines, clock };
}

describe("the turn runner and a bot's skills", () => {
  it("links before the session, brings a made skill back after the turn and says a clash once", async () => {
    const { folder, turn, lines } = runnerWith(["alpha"]);
    await turn(() => {
      // The session opened on the bot's skills linked in both places.
      for (const place of PLACES) {
        expect(linkAt(folder, `${place}/alpha`)).toBe("../../skills/alpha");
      }
      agentSkill(join(folder, ".claude", "skills", "made"));
      rmSync(join(folder, ".agents", "skills", "alpha"));
      agentSkill(join(folder, ".agents", "skills", "alpha"));
    });
    await vi.waitFor(() => expect(linkAt(folder, ".agents/skills/made")).toBeDefined());
    expect(readFileSync(join(folder, "skills", "made", "SKILL.md"), "utf8")).toBe("the agent's\n");
    expect(linkAt(folder, ".claude/skills/made")).toBe("../../skills/made");
    await vi.waitFor(() => expect(lines()).toHaveLength(1));
    expect(lines().map((each) => [each.text, each.line])).toEqual([
      [
        "The skill alpha that the agent made was left in .agents/skills/alpha: it could not be moved into the bot's skills.",
        { kind: "skill-left", reason: "agent-skill", name: "alpha", path: ".agents/skills/alpha" },
      ],
    ]);
    // The next turn ends with the clash still there: the line is not written again.
    await turn();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(lines()).toHaveLength(1);
  });

  // Item 4. Before: one line each, with the name as the agent wrote it.
  it("says at most five things a turn, cleaned, then how many more", async () => {
    const { folder, turn, lines, clock } = runnerWith(["alpha"]);
    const place = join(folder, ".claude", "skills");
    mkdirSync(place, { recursive: true });
    const odd = "odd‮name\nwith break";
    for (const name of [odd, ...Array.from({ length: 7 }, (_, n) => `other-${n}`)]) {
      symlinkSync(join(folder, "SOUL.md"), join(place, name));
    }
    await turn();
    expect(lines()).toHaveLength(SKILL_LINES_A_TURN + 1);
    const said = lines().map((each) => each.line);
    expect(said.at(-1)).toEqual({ kind: "skills-left", count: 3 });
    expect(lines().at(-1)?.text).toBe(
      "3 more things were left as they were in the bot's skill folders.",
    );
    for (const line of said.slice(0, -1)) expect(line).toMatchObject({ reason: "in-the-way" });
    for (const each of lines()) {
      expect(each.text).not.toMatch(/[\p{Cc}\p{Cf}]/u);
      expect(JSON.stringify(each.line)).not.toMatch(/\\n|\\u202e/i);
    }
    // A later session finds the same things: nothing more is said.
    clock.advance(SESSION_IDLE_MS + 1);
    await turn();
    expect(lines()).toHaveLength(SKILL_LINES_A_TURN + 1);
  });
});

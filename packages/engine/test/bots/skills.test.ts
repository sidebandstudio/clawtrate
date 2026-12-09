import { createHash } from "node:crypto";
import {
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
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
  linkBotSkills,
  listBotFiles,
  listBotFolder,
  Live,
  SKILL_COPY_MARK,
  SKILL_MAX_BYTES,
  updateBot,
  type SkillCalls,
} from "../../src/index.ts";
import { createTask, sendMessage, taskIdOf, testRecord } from "../helpers.ts";
import { manualClock } from "../socket.ts";

const PLACES = [".claude/skills", ".agents/skills"];
const NO_LINKS: SkillCalls = {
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
    // The app sees the links as the engine's.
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
    expect(linkBotSkills(root, id)).toEqual([
      expect.objectContaining({ name: null, path: ".claude/skills" }),
      expect.objectContaining({ name: null, path: ".agents/skills" }),
    ]);
    expect(readFileSync(join(folder, ".agents"), "utf8")).toBe("a file");

    rmSync(join(folder, ".claude"), { recursive: true });
    symlinkSync(outside, join(folder, ".claude"));
    expect(linkBotSkills(root, id)[0]).toMatchObject({ name: null, path: ".claude/skills" });
  });

  it("replaces a link to elsewhere under a skill's name, and leaves one under another name", () => {
    const { root, id, folder, outside } = setUp();
    mkdirSync(join(folder, ".claude", "skills"), { recursive: true });
    symlinkSync(join(outside, "elsewhere"), join(folder, ".claude", "skills", "alpha"));
    symlinkSync(join(outside, "elsewhere"), join(folder, ".claude", "skills", "other"));
    expect(linkBotSkills(root, id)).toEqual([
      expect.objectContaining({ name: "other", path: ".claude/skills/other" }),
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

  it("copies a skill where a link is refused, with the engine's mark, and keeps the copy current", async () => {
    const { root, id, folder } = setUp();
    expect(linkBotSkills(root, id, NO_LINKS)).toEqual([]);
    const copy = join(folder, ".agents", "skills", "alpha");
    expect(isRealFolder(copy)).toBe(true);
    expect(readFileSync(join(copy, "SKILL.md"), "utf8")).toBe("# alpha\n");
    expect(readdirSync(copy).sort()).toEqual([SKILL_COPY_MARK, "SKILL.md"]);
    const listed = await listBotFolder(root, id, ".agents/skills", null, 10);
    expect(listed.entries.every((entry) => entry.engine)).toBe(true);

    // The same source writes nothing; a changed one is copied again.
    const seen = lstatSync(copy).ino;
    linkBotSkills(root, id, NO_LINKS);
    expect(lstatSync(copy).ino).toBe(seen);
    writeFileSync(join(folder, "skills", "alpha", "SKILL.md"), "# alpha, changed\n");
    linkBotSkills(root, id, NO_LINKS);
    expect(readFileSync(join(copy, "SKILL.md"), "utf8")).toBe("# alpha, changed\n");

    // A skill gone from skills/ takes its copy with it.
    rmSync(join(folder, "skills", "beta"), { recursive: true });
    linkBotSkills(root, id, NO_LINKS);
    expect(readdirSync(join(folder, ".agents", "skills"))).toEqual(["alpha"]);
  });

  it("treats a real folder without the mark as the agent's own", () => {
    const { root, id, folder } = setUp(["alpha"]);
    const own = join(folder, ".claude", "skills", "alpha");
    mkdirSync(own, { recursive: true });
    writeFileSync(join(own, "SKILL.md"), "the agent's");
    linkBotSkills(root, id, NO_LINKS);
    linkBotSkills(root, id);
    expect(readdirSync(own)).toEqual(["SKILL.md"]);
    expect(readFileSync(join(own, "SKILL.md"), "utf8")).toBe("the agent's");
  });
});

describe("a skill the agent made comes back to the bot", () => {
  it("moves a skill folder from a place into skills/ and links it in both", () => {
    const { root, id, folder } = setUp(["alpha"]);
    linkBotSkills(root, id);
    const made = join(folder, ".claude", "skills", "made");
    mkdirSync(join(made, "scripts"), { recursive: true });
    writeFileSync(join(made, "SKILL.md"), "# made\n");
    writeFileSync(join(made, "scripts", "run.sh"), "echo hi\n");
    expect(gatherBotSkills(root, id)).toEqual([]);
    expect(readFileSync(join(folder, "skills", "made", "scripts", "run.sh"), "utf8")).toBe(
      "echo hi\n",
    );
    for (const place of PLACES) expect(linkAt(folder, `${place}/made`)).toBe("../../skills/made");
    expect(listBotFiles(root, id).map((file) => file.name)).toContain("skills/made/SKILL.md");
  });

  it("leaves a clash, a refused name, a link inside and one past the limit where they are", () => {
    const { root, id, folder, outside } = setUp(["alpha"]);
    linkBotSkills(root, id);
    const place = join(folder, ".agents", "skills");
    const make = (name: string, extra?: (at: string) => void) => {
      const at = join(place, name);
      rmSync(at, { force: true });
      mkdirSync(at);
      writeFileSync(join(at, "SKILL.md"), `# ${name}\n`);
      extra?.(at);
    };
    make("alpha");
    make("bad name");
    make("linked", (at) => symlinkSync(join(outside, "elsewhere"), join(at, "more")));
    make("large", (at) => writeFileSync(join(at, "data.bin"), Buffer.alloc(SKILL_MAX_BYTES + 1)));
    const left = gatherBotSkills(root, id);
    expect(left.map((each) => [each.name, each.path]).sort()).toEqual([
      ["alpha", ".agents/skills/alpha"],
      ["bad name", ".agents/skills/bad name"],
      ["large", ".agents/skills/large"],
      ["linked", ".agents/skills/linked"],
    ]);
    // Nothing is lost: each is where it was, as it was, and the bot's own is unchanged.
    expect(readFileSync(join(place, "alpha", "SKILL.md"), "utf8")).toBe("# alpha\n");
    expect(readdirSync(join(folder, "skills"))).toEqual(["alpha"]);
    expect(readFileSync(join(folder, "skills", "alpha", "SKILL.md"), "utf8")).toBe("# alpha\n");
    for (const name of ["bad name", "large", "linked"]) {
      expect(isRealFolder(join(place, name))).toBe(true);
    }
  });
});

/** A turn that waits until the test lets it go, then says "Done". */
const HOLD: ScriptStep[] = [
  { type: "pause", ms: 1 },
  { type: "say", pieces: ["Done"] },
];

describe("the turn runner and a bot's skills", () => {
  it("links before the session, brings a made skill back after the turn and says a clash once", async () => {
    const parent = tempDir("bot-skills-runner-");
    const root = join(parent, "bots");
    mkdirSync(root);
    createBot(root, { id: "bot-1", name: "Bot", job: "Job.", agent: "codex" });
    addSkill(root, "bot-1", "alpha");
    const folder = join(root, "bot-1");
    const record = testRecord();
    const clock = manualClock();
    // Past every command's time, so what they queue is due.
    clock.advance(10_000);
    const held: (() => void)[] = [];
    const agent = new ScriptedAgent({
      turns: [HOLD, HOLD],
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
        gather: (botId) => gatherBotSkills(root, botId),
      },
    });
    onTestFinished(() => runner.close());
    const worker = record.startWorker({ handlers: runner.handlers, now: clock.now });
    onTestFinished(() => worker.stop());
    const taskId = taskIdOf(createTask(record));
    const finished = (count: number) =>
      vi.waitFor(() =>
        expect(
          record.snapshot(taskId).turns.filter((turn) => turn.status === "finished"),
        ).toHaveLength(count),
      );

    sendMessage(record, taskId, "m-1");
    await vi.waitFor(() => expect(held).toHaveLength(1));
    // The session opened on the bot's skills linked in both places.
    for (const place of PLACES) expect(linkAt(folder, `${place}/alpha`)).toBe("../../skills/alpha");
    // During the turn the agent makes a skill, and one under a name the bot has.
    const made = join(folder, ".claude", "skills", "made");
    mkdirSync(made);
    writeFileSync(join(made, "SKILL.md"), "# made\n");
    rmSync(join(folder, ".agents", "skills", "alpha"));
    mkdirSync(join(folder, ".agents", "skills", "alpha"));
    writeFileSync(join(folder, ".agents", "skills", "alpha", "SKILL.md"), "the agent's alpha");
    held.shift()?.();
    await finished(1);

    expect(readFileSync(join(folder, "skills", "made", "SKILL.md"), "utf8")).toBe("# made\n");
    for (const place of PLACES) expect(linkAt(folder, `${place}/made`)).toBe("../../skills/made");
    expect(readFileSync(join(folder, ".agents/skills/alpha/SKILL.md"), "utf8")).toBe(
      "the agent's alpha",
    );
    const lines = () =>
      record.snapshot(taskId).messages.filter((each) => each.line?.kind === "skill-left");
    expect(lines().map((each) => [each.text, each.line])).toEqual([
      [
        "The skill alpha was left in .agents/skills/alpha, outside this bot's skills.",
        { kind: "skill-left", name: "alpha", path: ".agents/skills/alpha" },
      ],
    ]);

    // The next turn ends with the clash still there: the line is not written again.
    sendMessage(record, taskId, "m-2", 3000);
    await vi.waitFor(() => expect(held).toHaveLength(1));
    held.shift()?.();
    await finished(2);
    expect(lines()).toHaveLength(1);
  });
});

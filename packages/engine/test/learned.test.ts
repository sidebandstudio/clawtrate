import {
  chmodSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { hashText } from "../src/bots/files.ts";
import {
  BOT_COPY_DEPTH_MAX,
  BOT_COPY_FILES_MAX,
  createBot,
  linkBotSkills,
  SKILL_MAX_BYTES,
} from "../src/bots/index.ts";
import {
  learnedSkills,
  readSkills,
  SKILL_CHANGE_MAX_BYTES,
  SKILL_CHANGED_SINCE,
  SKILLS_LISTED_MAX,
  type LearnedSkill,
  SKILL_NOTHING_TO_UNDO,
  undoLearned,
} from "../src/bots/learned.ts";
import type * as SkillFiles from "../src/bots/skill-files.ts";
import { SKILL_LISTED_MAX } from "../src/bots/skill-files.ts";
import { botCallers } from "../src/bots/work.ts";
import { createTask, taskIdOf, testRecord } from "./helpers.ts";

/** Fewer files and folders than `SKILLS_LISTED_MAX` listed of a bot's skills, when a test says so. */
const listing = vi.hoisted(() => ({ most: undefined as number | undefined }));
vi.mock("../src/bots/skill-files.ts", async (original) => {
  const real = await original<typeof SkillFiles>();
  const readSkillFiles: typeof real.readSkillFiles = (skill, room, ...more) => {
    if (room?.listed === SKILLS_LISTED_MAX) room.listed = listing.most ?? room.listed;
    return real.readSkillFiles(skill, room, ...more);
  };
  return { ...real, readSkillFiles };
});

/** A bot's folder `bot-1`, as the test record's ready bot, with a skill `put` writes. */
function setUp() {
  const botsRoot = join(tempDir("learned-"), "bots");
  mkdirSync(botsRoot);
  createBot(botsRoot, { id: "bot-1", name: "Bot", agent: "codex", at: 0 });
  const folder = join(botsRoot, "bot-1");
  const put = (path: string, text: string) => {
    mkdirSync(join(folder, path, ".."), { recursive: true });
    writeFileSync(join(folder, path), text);
  };
  return { botsRoot, folder, put };
}

describe("skills a bot learns in a turn", () => {
  it("#3559: finds a skill made or changed by any writer, and not one left as it was or removed", () => {
    const { botsRoot, put } = setUp();
    put("skills/kept/SKILL.md", "Kept.\n");
    put("skills/edited/SKILL.md", "First.\n");
    put("skills/gone/SKILL.md", "Gone.\n");
    const before = readSkills(botsRoot, "bot-1");
    expect([...before.keys()].sort()).toEqual(["edited", "gone", "kept"]);

    put("skills/edited/SKILL.md", "Second.\n");
    put("skills/new/SKILL.md", "New.\n");
    // One the agent wrote where its own program looks is a skill of the bot's too.
    put(".claude/skills/own/SKILL.md", "Own.\n");
    put("skills/gone/SKILL.md", "Gone.\n");
    const learned = learnedSkills(before, readSkills(botsRoot, "bot-1"));
    expect(
      learned.map(({ name, path, change, before }) => ({ name, path, change, before })),
    ).toEqual([
      {
        name: "edited",
        path: "skills/edited/SKILL.md",
        change: "changed",
        before: expect.any(String),
      },
      { name: "new", path: "skills/new/SKILL.md", change: "made", before: null },
      { name: "own", path: ".claude/skills/own/SKILL.md", change: "made", before: null },
    ]);
  });

  it("#3559: Undo archives a new skill, out of every place the agent's program loads skills from", () => {
    const { botsRoot, folder, put } = setUp();
    const before = readSkills(botsRoot, "bot-1");
    put("skills/tide/SKILL.md", "Read the tide table.\n");
    linkBotSkills(botsRoot, "bot-1");
    expect(existsSync(join(folder, ".claude/skills/tide/SKILL.md"))).toBe(true);
    const [made] = learnedSkills(before, readSkills(botsRoot, "bot-1"));

    undoLearned(botsRoot, "bot-1", made!, 1234);
    for (const place of ["skills", ".claude/skills", ".agents/skills"]) {
      expect(existsSync(join(folder, place, "tide"))).toBe(false);
    }
    expect(readSkills(botsRoot, "bot-1").has("tide")).toBe(false);
    expect(readFileSync(join(folder, "archive/skills/tide-1234/SKILL.md"), "utf8")).toBe(
      "Read the tide table.\n",
    );
    // Linked again later, it stays archived.
    linkBotSkills(botsRoot, "bot-1");
    expect(readdirSync(join(folder, ".claude/skills"))).toEqual([]);
  });

  it("#3559: Undo puts back a changed skill's earlier text and archives the text it replaced", () => {
    const { botsRoot, folder, put } = setUp();
    put("skills/tide/SKILL.md", "Old way.\n");
    const before = readSkills(botsRoot, "bot-1");
    put("skills/tide/SKILL.md", "New way.\n");
    const [changed] = learnedSkills(before, readSkills(botsRoot, "bot-1"));

    undoLearned(botsRoot, "bot-1", changed!, 99);
    expect(readFileSync(join(folder, "skills/tide/SKILL.md"), "utf8")).toBe("Old way.\n");
    expect(readFileSync(join(folder, "archive/skills/tide-99/SKILL.md"), "utf8")).toBe(
      "New way.\n",
    );
  });

  it("#3559: Undo refuses a skill that changed again since, and changes nothing", () => {
    const { botsRoot, folder, put } = setUp();
    const before = readSkills(botsRoot, "bot-1");
    put("skills/tide/SKILL.md", "First.\n");
    const [made] = learnedSkills(before, readSkills(botsRoot, "bot-1"));
    put("skills/tide/SKILL.md", "Changed again.\n");

    expect(() => undoLearned(botsRoot, "bot-1", made!, 5)).toThrow(/changed after this/);
    expect(readFileSync(join(folder, "skills/tide/SKILL.md"), "utf8")).toBe("Changed again.\n");
    expect(existsSync(join(folder, "archive/skills/tide-5"))).toBe(false);
  });

  it("#3559: a line in the turn's task with its source, which Undo marks undone once", () => {
    const { botsRoot, folder, put } = setUp();
    const record = testRecord();
    const taskId = taskIdOf(createTask(record));
    const before = readSkills(botsRoot, "bot-1");
    put("skills/tide/SKILL.md", "Read the tide table.\n");
    const [made] = learnedSkills(before, readSkills(botsRoot, "bot-1"));
    const learned = record.commit({
      id: "turn-1:learned:tide",
      kind: "turn.skill.learned",
      payload: { taskId, turnId: "turn-1", botId: "bot-1", ...made },
      at: 3000,
    });
    // What it keeps, the earlier text among it, goes to no task, so to no app.
    expect(learned.events.find((event) => event.kind === "skill.learned")?.taskId).toBeNull();
    const lineOf = () => record.snapshot(taskId).messages.find((m) => m.line)?.line;
    const line = lineOf();
    expect(line).toMatchObject({
      kind: "skill-learned",
      botId: "bot-1",
      turnId: "turn-1",
      name: "tide",
      change: "made",
      undone: false,
    });
    const changeId = line?.kind === "skill-learned" ? line.changeId : "";

    const undo = botCallers({ record, botsRoot })["bot.skill.undo"]!;
    expect(undo({ botId: "bot-1", changeId })).toEqual({ value: {} });
    expect(lineOf()).toMatchObject({ undone: true });
    expect(existsSync(join(folder, "skills/tide"))).toBe(false);
    expect(undo({ botId: "bot-1", changeId })).toEqual({ refused: SKILL_NOTHING_TO_UNDO });
  });

  it("#3559: Undo through the engine refuses in plain words once the skill changed again", () => {
    const { botsRoot, put } = setUp();
    const record = testRecord();
    const taskId = taskIdOf(createTask(record));
    const before = readSkills(botsRoot, "bot-1");
    put("skills/tide/SKILL.md", "First.\n");
    const [made] = learnedSkills(before, readSkills(botsRoot, "bot-1"));
    record.commit({
      id: "turn-1:learned:tide",
      kind: "turn.skill.learned",
      payload: { taskId, turnId: "turn-1", botId: "bot-1", ...made },
      at: 3000,
    });
    const line = record.snapshot(taskId).messages.find((m) => m.line)?.line;
    put("skills/tide/SKILL.md", "Changed again.\n");
    const undo = botCallers({ record, botsRoot })["bot.skill.undo"]!;
    const changeId = line?.kind === "skill-learned" ? line.changeId : "";
    expect(undo({ botId: "bot-1", changeId })).toEqual({ refused: SKILL_CHANGED_SINCE });
  });
});

/** Everything in the folder at `at`, by path: a file's text and who may run it, or a link's target. */
function treeOf(at: string, below = ""): Record<string, string> {
  return Object.fromEntries(
    readdirSync(join(at, below), { withFileTypes: true }).flatMap((entry): [string, string][] => {
      const path = `${below}${entry.name}`;
      if (entry.isDirectory()) {
        return [[`${path}/`, "folder"], ...Object.entries(treeOf(at, `${path}/`))];
      }
      if (entry.isSymbolicLink()) return [[path, `link to ${readlinkSync(join(at, path))}`]];
      const runs = (lstatSync(join(at, path)).mode & 0o111).toString(8);
      return [[path, `${runs} ${readFileSync(join(at, path), "utf8")}`]];
    }),
  );
}

/** A skill `tide` of several files, and what a run (`during`) made of it. */
function aRun(at = "skills/tide") {
  const made = setUp();
  const { botsRoot, folder, put } = made;
  put(`${at}/SKILL.md`, "Run scripts/read.sh.\n");
  put(`${at}/scripts/read.sh`, "echo old\n");
  put(`${at}/scripts/lib/parse.py`, "old = 1\n");
  put(`${at}/.config`, "port=1\n");
  put(`${at}/My notes.md`, "Notes.\n");
  mkdirSync(join(folder, at, "output"));
  chmodSync(join(folder, at, "scripts/read.sh"), 0o755);
  const skill = join(folder, at);
  const run = (during: () => void): LearnedSkill[] => {
    const before = readSkills(botsRoot, "bot-1");
    during();
    return learnedSkills(before, readSkills(botsRoot, "bot-1"));
  };
  const undo = (change: LearnedSkill | undefined, time = 7) =>
    undoLearned(botsRoot, "bot-1", change!, time);
  return { ...made, skill, run, undo, archived: join(folder, "archive/skills/tide-7") };
}

describe("every file of a skill a bot changes", () => {
  it("#4491: a run that changes, adds and removes files and leaves SKILL.md alone is said, and Undo brings every file back", () => {
    for (const at of ["skills/tide", ".claude/skills/tide"]) {
      const { put, skill, run, undo, archived } = aRun(at);
      const was = treeOf(skill);
      const learned = run(() => {
        put(`${at}/scripts/read.sh`, "echo new\n");
        chmodSync(join(skill, "scripts/read.sh"), 0o644);
        put(`${at}/.config`, "port=2\n");
        chmodSync(join(skill, ".config"), 0o755);
        put(`${at}/extra/more/new.py`, "new = 1\n");
        put(`${at}/output/today.txt`, "today\n");
        rmSync(join(skill, "scripts/lib"), { recursive: true });
        rmSync(join(skill, "My notes.md"));
      });
      expect(learned).toMatchObject([{ name: "tide", path: `${at}/SKILL.md`, change: "changed" }]);
      undo(learned[0]);
      expect(treeOf(skill)).toEqual(was);
      // What the run left is archived, and nothing else of the skill.
      expect(treeOf(archived)).toEqual({
        ".config": "111 port=2\n",
        "extra/": "folder",
        "extra/more/": "folder",
        "extra/more/new.py": "0 new = 1\n",
        "output/": "folder",
        "output/today.txt": "0 today\n",
        "scripts/": "folder",
        "scripts/read.sh": "0 echo new\n",
      });
    }
  });

  it("#4491: a file that only stops or starts being one that runs is a change, and Undo turns it back", () => {
    const { skill, run, undo } = aRun();
    const was = treeOf(skill);
    const learned = run(() => chmodSync(join(skill, "scripts/read.sh"), 0o644));
    expect(learned).toHaveLength(1);
    undo(learned[0]);
    expect(treeOf(skill)).toEqual(was);
    expect(run(() => chmodSync(join(skill, "SKILL.md"), 0o600))).toEqual([]);
  });

  it("#4491: Undo puts back a folder that became a file and a file whose name changed case, and a file that became a folder is said without Undo", () => {
    const { put, skill, run, undo } = aRun();
    const was = treeOf(skill);
    const learned = run(() => {
      rmSync(join(skill, "scripts"), { recursive: true });
      put("skills/tide/scripts", "One file now.\n");
      renameSync(join(skill, "My notes.md"), join(skill, "my notes.md"));
    });
    undo(learned[0]);
    expect(treeOf(skill)).toEqual(was);

    const swapped = run(() => {
      rmSync(join(skill, "My notes.md"));
      put("skills/tide/My notes.md/one.md", "One.\n");
    });
    expect(swapped).toMatchObject([{ change: "changed", noUndo: true }]);
    expect(() => undo(swapped[0], 8)).toThrow(/^that change can't be undone$/);
  });

  it("#4491: Undo refuses once any file of the skill changed, came or went since, and changes nothing", () => {
    const later: ((at: { skill: string; put: (path: string, text: string) => void }) => void)[] = [
      ({ put }) => put("skills/tide/scripts/read.sh", "echo newer\n"),
      ({ put }) => put("skills/tide/scripts/lib/parse.py", "newer = 1\n"),
      ({ put }) => put("skills/tide/later.md", "Later.\n"),
      ({ skill }) => rmSync(join(skill, "My notes.md")),
      ({ skill }) => chmodSync(join(skill, "SKILL.md"), 0o755),
      ({ skill }) => symlinkSync("SKILL.md", join(skill, "link.md")),
    ];
    for (const change of ["changed", "made"] as const) {
      for (const since of later) {
        const { folder, put, skill, run, undo } = aRun();
        if (change === "made") renameSync(skill, join(folder, "aside"));
        const learned = run(() => {
          if (change === "made") renameSync(join(folder, "aside"), skill);
          else put("skills/tide/scripts/read.sh", "echo new\n");
        });
        expect(learned).toMatchObject([{ change }]);
        since({ skill, put });
        const left = treeOf(folder);
        expect(() => undo(learned[0])).toThrow(/changed after this/);
        expect(treeOf(join(folder, "skills"))).toEqual(
          Object.fromEntries(
            Object.entries(left).flatMap(([path, what]) =>
              path.startsWith("skills/") && path !== "skills/" ? [[path.slice(7), what]] : [],
            ),
          ),
        );
        expect(existsSync(join(folder, "archive/skills/tide-7"))).toBe(false);
      }
    }
  });

  /**
   * What a run's change is said as, and that Undo of it, which an app from before `noUndo` still
   * offers, is refused in these words with nothing changed.
   */
  function saidWithoutUndo({ botsRoot, folder }: ReturnType<typeof aRun>, learned: LearnedSkill[]) {
    const record = testRecord();
    const taskId = taskIdOf(createTask(record));
    for (const each of learned) {
      record.commit({
        id: `turn-1:learned:${each.name}`,
        kind: "turn.skill.learned",
        payload: { taskId, turnId: "turn-1", botId: "bot-1", ...each },
        at: 3000,
      });
    }
    const said = record.snapshot(taskId).messages.filter((each) => each.line);
    const undo = botCallers({ record, botsRoot })["bot.skill.undo"]!;
    const names = () => readdirSync(folder, { recursive: true }).sort();
    for (const { line } of said) {
      if (line?.kind !== "skill-learned" || line.noUndo !== true) continue;
      const before = names();
      expect(undo({ botId: "bot-1", changeId: line.changeId })).toEqual({
        refused: "That skill is too large to undo.",
      });
      expect(names()).toEqual(before);
    }
    // Refused, a line stays as it was.
    expect(record.snapshot(taskId).messages.filter((each) => each.line)).toEqual(said);
    return said.map(({ text, line }) => [
      text,
      line?.kind === "skill-learned" && line.noUndo === true ? "no Undo" : "Undo",
    ]);
  }

  /** Runs on a skill `fill` makes too large, by the file it changes. */
  function pastALimit(fill: (skill: string) => void) {
    const at = aRun();
    const { put, skill, run } = at;
    put("skills/small/SKILL.md", "Small.\n");
    // The run that takes it past the limit, one that leaves it alone, and one that changes a file.
    expect(
      saidWithoutUndo(
        at,
        run(() => fill(skill)),
      ),
    ).toEqual([["Updated the skill tide", "no Undo"]]);
    expect(run(() => {})).toEqual([]);
    const learned = run(() => {
      put("skills/tide/scripts/read.sh", "echo new\n");
      put("skills/small/SKILL.md", "New.\n");
    });
    // Another skill of the bot's keeps its Undo.
    expect(saidWithoutUndo(at, learned)).toEqual([
      ["Updated the skill small", "Undo"],
      ["Updated the skill tide", "no Undo"],
    ]);
    // Read by another program, or given another label, it did not change.
    const looked = run(() => {
      readFileSync(join(skill, "SKILL.md"));
      chmodSync(join(skill, "SKILL.md"), 0o600);
    });
    expect(looked).toEqual([]);
    const made = run(() => renameSync(skill, join(at.folder, "skills/new")));
    expect(saidWithoutUndo(at, made)).toEqual([["Learned a skill: new", "Undo"]]);
    // Back within the limit in a run: what it was is not known.
    const shrunk = run(() => {
      rmSync(join(at.folder, "skills/new"), { recursive: true });
      put("skills/new/SKILL.md", "Small now.\n");
    });
    expect(saidWithoutUndo(at, shrunk)).toEqual([["Updated the skill new", "no Undo"]]);
    expect(existsSync(join(at.folder, "archive"))).toBe(false);
  }

  it("#4491: a change to a skill of too many files is said without Undo, and one left alone is not said", () => {
    pastALimit((skill) => {
      mkdirSync(join(skill, "many"));
      for (let i = 0; i < BOT_COPY_FILES_MAX; i++) writeFileSync(join(skill, "many", `${i}`), "");
    });
  });

  it("#4491: a change to a skill whose folders go too deep is said without Undo, and one left alone is not said", () => {
    pastALimit((skill) => {
      const deep = Array.from({ length: BOT_COPY_DEPTH_MAX + 1 }, () => "in");
      mkdirSync(join(skill, ...deep), { recursive: true });
    });
  });

  it("#4491: a change to a skill of too many bytes is said without Undo, and one left alone is not said", () => {
    pastALimit((skill) => writeFileSync(join(skill, "big.bin"), Buffer.alloc(SKILL_MAX_BYTES)));
  });

  it("#4491: a new skill too large to read keeps its Undo, which moves all of it to the archive unless a file in it changed since", () => {
    const { botsRoot, folder, put, run, undo } = aRun();
    const skill = join(folder, "skills/new");
    const [learned] = run(() => {
      put("skills/new/SKILL.md", "New.\n");
      put("skills/new/scripts/read.sh", "echo 1\n");
      utimesSync(join(skill, "scripts/read.sh"), 1000, 1000);
      writeFileSync(join(skill, "big.bin"), Buffer.alloc(SKILL_MAX_BYTES));
      symlinkSync(join(botsRoot, "elsewhere.md"), join(skill, "out"));
    });
    linkBotSkills(botsRoot, "bot-1");
    expect(learned).toMatchObject({ name: "new", change: "made", before: null });
    expect(learned).not.toHaveProperty("noUndo");

    // Changed since, each then put back as the listing has it.
    const read = join(skill, "scripts/read.sh");
    const changes: [change: () => void, back: () => void][] = [
      [() => writeFileSync(read, "echo 2\n"), () => utimesSync(read, 1000, 1000)],
      [() => chmodSync(read, 0o755), () => chmodSync(read, 0o644)],
      [() => put("skills/new/more.md", "More.\n"), () => rmSync(join(skill, "more.md"))],
      [
        () => mkdirSync(join(skill, "more")),
        () => rmSync(join(skill, "more"), { recursive: true }),
      ],
      [() => renameSync(read, `${read}.old`), () => renameSync(`${read}.old`, read)],
    ];
    for (const [change, back] of changes) {
      change();
      const left = readdirSync(folder, { recursive: true }).sort();
      expect(() => undo(learned)).toThrow(/changed after this/);
      expect(readdirSync(folder, { recursive: true }).sort()).toEqual(left);
      back();
    }

    const was = readdirSync(skill, { recursive: true }).sort();
    undo(learned);
    expect(existsSync(skill)).toBe(false);
    for (const place of [".claude/skills", ".agents/skills"]) {
      expect(readdirSync(join(folder, place))).toEqual(["tide"]);
    }
    const archived = join(folder, "archive/skills/new-7");
    expect(readdirSync(archived, { recursive: true }).sort()).toEqual(was);
    expect(readlinkSync(join(archived, "out"))).toBe(join(botsRoot, "elsewhere.md"));
    // An engine from before this takes what it kept for the hash of a `SKILL.md`, and refuses it.
    expect(learned!.hash).toMatch(/^listed:[0-9a-f]{64}$/);
  });

  it("#4491: a new skill that can't be listed whole is said without Undo", () => {
    const { put, skill, run, undo } = aRun();
    const [named] = run(() => {
      put("skills/named/SKILL.md", "Named.\n");
      put("skills/named/con/one.md", "One.\n");
    });
    expect(named).toMatchObject({ name: "named", change: "made", noUndo: true });
    expect(() => undo(named)).toThrow(/^that change can't be undone$/);
    const [many] = run(() => {
      put("skills/many/SKILL.md", "Many.\n");
      const files = join(skill, "../many/files");
      mkdirSync(files);
      for (let i = 0; i < SKILL_LISTED_MAX; i++) writeFileSync(join(files, `${i}`), "");
    });
    expect(many).toMatchObject({ name: "many", change: "made", noUndo: true });
    expect(() => undo(many)).toThrow(/^that skill is too large to undo$/);
  }, 30_000);

  it("#4491: a run that changed more of a skill than the record keeps is said without Undo, and a large file left alone costs no Undo", () => {
    const at = aRun();
    const { put, skill, run, undo } = at;
    const half = Buffer.alloc(SKILL_CHANGE_MAX_BYTES / 2 + 1);
    writeFileSync(join(skill, "large.bin"), Buffer.alloc(SKILL_CHANGE_MAX_BYTES + 1));
    writeFileSync(join(skill, "one.bin"), half);
    writeFileSync(join(skill, "two.bin"), half);
    const [learned] = run(() => {
      put("skills/tide/scripts/read.sh", "echo new\n");
      put("skills/tide/one.bin", "small now");
    });
    expect(learned).not.toHaveProperty("noUndo");
    undo(learned);
    expect(readFileSync(join(skill, "scripts/read.sh"), "utf8")).toBe("echo old\n");
    expect(readFileSync(join(skill, "one.bin")).equals(half)).toBe(true);

    const one = run(() => put("skills/tide/large.bin", "small now"));
    expect(saidWithoutUndo(at, one)).toEqual([["Updated the skill tide", "no Undo"]]);
    const both = run(() => {
      rmSync(join(skill, "one.bin"));
      put("skills/tide/two.bin", "small now");
    });
    expect(saidWithoutUndo(at, both)).toEqual([["Updated the skill tide", "no Undo"]]);
  });

  it("#4491: a skill past what is read of all the bot's skills is not said for another one's growth", () => {
    const { folder, put, skill, run } = aRun();
    const fill = (name: string) => {
      put(`skills/${name}/SKILL.md`, "Filled.\n");
      writeFileSync(join(folder, "skills", name, "big.bin"), Buffer.alloc(SKILL_MAX_BYTES - 100));
    };
    writeFileSync(join(skill, "some.bin"), Buffer.alloc(1000));
    for (const name of ["a", "b", "c", "d"]) fill(name);
    expect(typeof readSkills(join(folder, ".."), "bot-1").get("tide")?.whole).toBe("object");
    // `tide` was read whole before the run, and is past the room after it.
    expect(run(() => fill("e")).map(({ name }) => name)).toEqual(["e"]);
    expect(readSkills(join(folder, ".."), "bot-1").get("tide")?.whole).toBe("large");
    expect(run(() => put("skills/tide/SKILL.md", "New.\n"))).toMatchObject([
      { name: "tide", noUndo: true },
    ]);
  });

  it("#4491: a skill with a folder whose name the engine can't write is said without Undo once it changed", () => {
    const { put, run, undo } = aRun();
    put("skills/tide/con/one.md", "One.\n");
    expect(run(() => put("skills/tide/con/one.md", "Two.\n"))).toEqual([]);
    const [learned] = run(() => put("skills/tide/SKILL.md", "New.\n"));
    expect(learned).toMatchObject({ change: "changed", noUndo: true });
    expect(() => undo(learned)).toThrow(/^that change can't be undone$/);
  });

  it("#4491: a change to a skill with a folder that can't be read is said without Undo, and one left alone is not said", () => {
    const { folder, put, skill, run, undo } = aRun();
    put("skills/tide/locked/one.md", "One.\n");
    // One that gives nothing, and one that gives its names alone.
    for (const mode of [0o000, 0o444]) {
      chmodSync(join(skill, "locked"), mode);
      expect(run(() => {})).toEqual([]);
      for (const file of ["SKILL.md", "scripts/read.sh"]) {
        const [learned] = run(() => put(`skills/tide/${file}`, `${mode}, another.\n`));
        expect(learned, file).toMatchObject({ change: "changed", noUndo: true });
        expect(() => undo(learned)).toThrow(/^that change can't be undone$/);
      }
      const [made] = run(() => renameSync(skill, join(folder, "skills/new")));
      expect(made).toMatchObject({ name: "new", change: "made", noUndo: true });
      renameSync(join(folder, "skills/new"), skill);
    }
    chmodSync(join(skill, "locked"), 0o755);
  });

  it("#4491: a skill past what is listed of all the bot's skills is said once its SKILL.md changed, and not for another one's growth", () => {
    const { put, run, undo } = aRun();
    // As 20,000 files and folders would, with a few: `tide` has 8 of its own.
    listing.most = 20;
    onTestFinished(() => (listing.most = undefined));
    const fill = (name: string) => {
      for (let i = 0; i < 9; i++) put(`skills/${name}/${i}`, "");
      put(`skills/${name}/SKILL.md`, "Filled.\n");
    };
    fill("a");
    // `tide` was read whole before this run, and is past the listing after it.
    expect(run(() => fill("b")).map(({ name }) => name)).toEqual(["b"]);
    expect(run(() => {})).toEqual([]);
    const [learned, ...others] = run(() => put("skills/tide/SKILL.md", "New.\n"));
    expect(learned).toMatchObject({ name: "tide", change: "changed", noUndo: true });
    expect(others).toEqual([]);
    expect(() => undo(learned)).toThrow(/^that skill is too large to undo$/);
  });

  it("#4491: what a program leaves in a skill's folder by itself is no change, and Undo does not touch it", () => {
    const { put, skill, run, undo } = aRun();
    const leave = (text: string) => {
      put("skills/tide/scripts/lib/__pycache__/parse.cpython-312.pyc", text);
      put("skills/tide/.pytest_cache/README.md", text);
      put("skills/tide/.DS_Store", text);
    };
    expect(run(() => leave("one"))).toEqual([]);
    const [learned] = run(() => {
      leave("two");
      put("skills/tide/scripts/lib/parse.py", "new = 1\n");
    });
    leave("three");
    undo(learned);
    expect(readFileSync(join(skill, "scripts/lib/parse.py"), "utf8")).toBe("old = 1\n");
    expect(readFileSync(join(skill, ".DS_Store"), "utf8")).toBe("three");
    expect(readdirSync(join(skill, "scripts/lib/__pycache__"))).toHaveLength(1);
  });

  it("#4491: a link or a file with another name elsewhere is never opened, followed or removed, and a change to one is said without Undo", () => {
    const { folder, put, skill, run, undo } = aRun();
    const outside = tempDir("learned-outside-");
    mkdirSync(join(outside, "inside"));
    writeFileSync(join(outside, "secret.md"), "Secret.\n");
    writeFileSync(join(outside, "inside/other.md"), "Other.\n");
    symlinkSync(join(outside, "inside"), join(skill, "folder"));
    symlinkSync(join(outside, "secret.md"), join(skill, "file.md"));
    linkSync(join(outside, "secret.md"), join(skill, "hard.md"));
    const beside = treeOf(outside);
    const was = treeOf(skill);

    const [learned] = run(() => put("skills/tide/scripts/read.sh", "echo new\n"));
    expect(Buffer.from(learned!.before!).includes("hard.md")).toBe(false);
    undo(learned);
    expect(treeOf(skill)).toEqual(was);
    expect(treeOf(outside)).toEqual(beside);

    // What the link leads to is not the skill's.
    expect(run(() => writeFileSync(join(outside, "inside/other.md"), "New.\n"))).toEqual([]);
    const changes: (() => void)[] = [
      () => rmSync(join(skill, "folder")),
      () => symlinkSync(outside, join(skill, "folder")),
      () => {
        rmSync(join(skill, "file.md"));
        symlinkSync(join(outside, "inside/other.md"), join(skill, "file.md"));
      },
      () => writeFileSync(join(outside, "secret.md"), "Another secret.\n"),
    ];
    for (const [index, change] of changes.entries()) {
      // With a file Undo could bring back changed too: not all of it, so no Undo.
      const changed = run(() => {
        change();
        put("skills/tide/.config", `port=${index + 2}\n`);
      });
      expect(changed).toMatchObject([{ change: "changed", noUndo: true }]);
      expect(() => undo(changed[0], 20 + index)).toThrow(/^that change can't be undone$/);
    }

    // A new skill with a link in it moves whole, and the link with it.
    const [made] = run(() => {
      put("skills/new/SKILL.md", "New.\n");
      symlinkSync(outside, join(folder, "skills/new/out"));
    });
    const kept = treeOf(outside);
    undo(made);
    expect(readlinkSync(join(folder, "archive/skills/new-7/out"))).toBe(outside);
    expect(treeOf(outside)).toEqual(kept);

    // The skill's own folder, or one in it, now a link to a copy outside: left alone.
    const copy = join(outside, "copy");
    for (const each of ["scripts", ""]) {
      const [changed] = run(() => put("skills/tide/scripts/read.sh", `echo ${each}!\n`));
      const at = join(skill, each);
      renameSync(at, copy);
      symlinkSync(copy, at);
      const there = treeOf(outside);
      expect(() => undo(changed, 8)).toThrow(/changed after this/);
      expect(treeOf(outside)).toEqual(there);
      rmSync(at);
      renameSync(copy, at);
      undo(changed, each === "" ? 10 : 9);
    }
  });

  it("#4491: an Undo cut short leaves a copy of all it replaced, and pressed again it finishes", () => {
    const { folder, put, skill, run, undo, archived } = aRun();
    const was = treeOf(skill);
    const [learned] = run(() => {
      put("skills/tide/.config", "port=2\n");
      put("skills/tide/added.md", "Added.\n");
      put("skills/tide/scripts/lib/parse.py", "new = 1\n");
      rmSync(join(skill, "My notes.md"));
    });
    // The last folder takes no new file, so the Undo stops there, part of it done.
    chmodSync(join(skill, "scripts/lib"), 0o555);
    expect(() => undo(learned)).toThrow();
    chmodSync(join(skill, "scripts/lib"), 0o755);
    expect(readFileSync(join(skill, "scripts/lib/parse.py"), "utf8")).toBe("new = 1\n");
    expect(existsSync(join(skill, "added.md"))).toBe(false);
    expect(treeOf(archived)).toEqual({
      ".config": "0 port=2\n",
      "added.md": "0 Added.\n",
      "scripts/": "folder",
      "scripts/lib/": "folder",
      "scripts/lib/parse.py": "0 new = 1\n",
    });
    // A half-written file, as an engine that stopped in the middle of a write leaves one.
    const half = ".parse.py.6f0c0a52-6f1c-4f0a-9d5c-0a3e5b1c2d3e.tmp";
    put(`skills/tide/scripts/lib/${half}`, "ol");
    undo(learned, 8);
    rmSync(join(skill, "scripts/lib", half));
    expect(treeOf(skill)).toEqual(was);
    expect(treeOf(join(folder, "archive/skills/tide-8"))).toEqual({
      "scripts/": "folder",
      "scripts/lib/": "folder",
      "scripts/lib/parse.py": "0 new = 1\n",
    });
  });

  it("#4491: an Undo cut short that leaves more than a skill may hold finishes when it is pressed again", () => {
    const { put, skill, run, undo } = aRun();
    const part = Buffer.alloc(SKILL_CHANGE_MAX_BYTES - 1000);
    writeFileSync(join(skill, "large.bin"), Buffer.alloc(SKILL_MAX_BYTES - part.length - 1000));
    writeFileSync(join(skill, "first.bin"), part);
    put("skills/tide/scripts/lib/last.bin", "");
    const was = treeOf(skill);
    const [learned] = run(() => {
      put("skills/tide/first.bin", "");
      writeFileSync(join(skill, "scripts/lib/last.bin"), part);
    });
    chmodSync(join(skill, "scripts/lib"), 0o555);
    expect(() => undo(learned)).toThrow();
    chmodSync(join(skill, "scripts/lib"), 0o755);
    // Both large files at once: one back, the other still as the run left it.
    for (const file of ["first.bin", "scripts/lib/last.bin"]) {
      expect(lstatSync(join(skill, file)).size).toBe(part.length);
    }
    undo(learned, 8);
    expect(treeOf(skill)).toEqual(was);
  });

  it("#4491: the record keeps only the files a change needs, sends them to no app, and drops them with the task", () => {
    const { botsRoot, put, skill, run } = aRun();
    const record = testRecord();
    const taskId = taskIdOf(createTask(record));
    const was = treeOf(skill);
    const [learned] = run(() => put("skills/tide/scripts/read.sh", "echo new\n"));
    const { files } = JSON.parse(learned!.before!) as { files: { path: string }[] };
    expect(files.map(({ path }) => path)).toEqual(["scripts/read.sh"]);
    const { events } = record.commit({
      id: "turn-1:learned:tide",
      kind: "turn.skill.learned",
      payload: { taskId, turnId: "turn-1", botId: "bot-1", ...learned },
      at: 3000,
    });
    const holding = events.filter((event) => JSON.stringify(event).includes("base64"));
    expect(holding.map(({ kind, taskId }) => ({ kind, taskId }))).toEqual([
      { kind: "skill.learned", taskId: null },
    ]);
    // The line an app from before this reads, word for word and field for field.
    const message = record.snapshot(taskId).messages.find((each) => each.line)!;
    expect(message.text).toBe("Updated the skill tide");
    const { changeId } = message.line as { changeId: string };
    expect(message.line).toEqual({
      kind: "skill-learned",
      botId: "bot-1",
      turnId: "turn-1",
      changeId,
      name: "tide",
      change: "changed",
      undone: false,
    });
    const undo = botCallers({ record, botsRoot })["bot.skill.undo"]!;
    expect(undo({ botId: "bot-1", changeId })).toEqual({ value: {} });
    expect(treeOf(skill)).toEqual(was);

    // Deleted with its task, a change that was not undone too.
    const [again] = run(() => put("skills/tide/scripts/read.sh", "echo again\n"));
    const kept = record.commit({
      id: "turn-2:learned:tide",
      kind: "turn.skill.learned",
      payload: { taskId, turnId: "turn-2", botId: "bot-1", ...again },
      at: 4000,
    });
    const changeOf = () =>
      record.readers()["skill.change"]!({ changeId: kept.events[0]!.payload.changeId });
    expect(changeOf()).toMatchObject({ value: { change: { before: again!.before } } });
    record.commit({ id: "delete-1", kind: "task.delete", payload: { taskId }, at: 5000 });
    expect(changeOf()).toEqual({ refused: SKILL_NOTHING_TO_UNDO });
  });

  it("#4491: a change kept by an engine before this is undone as it was then", () => {
    const { put, skill, undo, archived } = aRun();
    put("skills/tide/SKILL.md", "New.\n");
    undo({
      name: "tide",
      path: "skills/tide/SKILL.md",
      change: "changed",
      hash: hashText("New.\n"),
      before: '{"files":[]}',
    });
    expect(readFileSync(join(skill, "SKILL.md"), "utf8")).toBe('{"files":[]}');
    expect(treeOf(archived)).toEqual({ "SKILL.md": "0 New.\n" });
  });
});

/** Commits each of `learned` as the runner does, and answers each line's text and Undo. */
function said(botsRoot: string, learned: LearnedSkill[], record = testRecord()) {
  const taskId = taskIdOf(createTask(record));
  for (const [index, each] of learned.entries()) {
    record.commit({
      id: `turn-${index}:learned:${each.name}`,
      kind: "turn.skill.learned",
      payload: { taskId, turnId: `turn-${index}`, botId: "bot-1", ...each },
      at: 3000 + index,
    });
  }
  const undo = botCallers({ record, botsRoot })["bot.skill.undo"]!;
  return record
    .snapshot(taskId)
    .messages.filter((each) => each.line?.kind === "skill-learned")
    .map(({ text, line }) => ({
      text,
      undo: () =>
        undo({ botId: "bot-1", changeId: line?.kind === "skill-learned" ? line.changeId : "" }),
    }));
}

describe("a skill that loses its SKILL.md", () => {
  it("#4505: a run that takes SKILL.md away and changes a script is said, the run that puts it back updated the skill, and Undo of either never archives the skill", () => {
    const { botsRoot, folder, put, skill, run, undo } = aRun();
    const was = treeOf(skill);
    const taken = run(() => {
      rmSync(join(skill, "SKILL.md"));
      put("skills/tide/scripts/read.sh", "echo new\n");
    });
    expect(taken).toMatchObject([
      { name: "tide", path: "skills/tide/SKILL.md", change: "changed" },
    ]);
    const back = run(() => put("skills/tide/SKILL.md", "Run scripts/read.sh twice.\n"));
    expect(back).toMatchObject([{ name: "tide", path: "skills/tide/SKILL.md", change: "changed" }]);
    expect(said(botsRoot, [...taken, ...back]).map(({ text }) => text)).toEqual([
      "Updated the skill tide",
      "Updated the skill tide",
    ]);

    // The first is refused while the second stands; the second takes back only the file it put back.
    expect(() => undo(taken[0], 6)).toThrow(/changed after this/);
    undo(back[0]);
    expect(existsSync(join(skill, "SKILL.md"))).toBe(false);
    expect(readFileSync(join(skill, "scripts/read.sh"), "utf8")).toBe("echo new\n");
    expect(treeOf(join(folder, "archive/skills/tide-7"))).toEqual({
      "SKILL.md": "0 Run scripts/read.sh twice.\n",
    });
    undo(taken[0], 8);
    expect(treeOf(skill)).toEqual(was);
    expect(existsSync(join(folder, "archive/skills/tide-8/scripts/read.sh"))).toBe(true);
  });

  it("#4505: Undo of a run that put SKILL.md back through the engine keeps the skill's folder", () => {
    const { botsRoot, put, skill, run } = aRun();
    rmSync(join(skill, "SKILL.md"));
    const back = run(() => put("skills/tide/SKILL.md", "Back.\n"));
    const [line] = said(botsRoot, back);
    expect(line?.text).toBe("Updated the skill tide");
    expect(line?.undo()).toEqual({ value: {} });
    expect(existsSync(join(skill, "scripts/read.sh"))).toBe(true);
    expect(existsSync(join(skill, "SKILL.md"))).toBe(false);
  });

  it("#4491: a skill removed whole, or left with no file, is not said, nor a folder that never had SKILL.md", () => {
    const { folder, put, skill, run } = aRun();
    put("skills/notes/draft.md", "Draft.\n");
    expect(run(() => put("skills/notes/draft.md", "Draft 2.\n"))).toEqual([]);
    expect(run(() => rmSync(skill, { recursive: true }))).toEqual([]);
    put("skills/moon/SKILL.md", "Moon.\n");
    expect(
      run(() => {
        rmSync(join(folder, "skills/moon/SKILL.md"));
      }),
    ).toEqual([]);
  });
});

describe("a skill with a real folder in both places", () => {
  /** A bot's folder, with what a run (`during`) made of its skills. */
  function bot() {
    const made = setUp();
    const run = (during: () => void): LearnedSkill[] => {
      const before = readSkills(made.botsRoot, "bot-1");
      during();
      return learnedSkills(before, readSkills(made.botsRoot, "bot-1"));
    };
    return { ...made, run };
  }

  /** A skill `twin` written by hand in both places the agents' programs look. */
  function twins() {
    const made = bot();
    for (const place of [".claude", ".agents"]) {
      made.put(`${place}/skills/twin/SKILL.md`, `Twin in ${place}.\n`);
      made.put(`${place}/skills/twin/run.sh`, "echo old\n");
    }
    const tree = (place: string) => treeOf(join(made.folder, place, "skills/twin"));
    return { ...made, tree };
  }

  it("#4541: a change to the second copy is said once, and Undo puts back that copy alone", () => {
    const { botsRoot, put, run, tree } = twins();
    const [claude, agents] = [tree(".claude"), tree(".agents")];
    const learned = run(() => put(".agents/skills/twin/run.sh", "echo new\n"));
    expect(learned).toMatchObject([
      { name: "twin", path: ".agents/skills/twin/SKILL.md", change: "changed" },
    ]);
    const [line] = said(botsRoot, learned);
    expect(line?.text).toBe("Updated the skill twin");
    expect(line?.undo()).toEqual({ value: {} });
    expect(tree(".agents")).toEqual(agents);
    expect(tree(".claude")).toEqual(claude);
  });

  it("#4541: both copies changed in one run are one line, whose Undo puts back both or, once either changed again, neither", () => {
    for (const later of [false, true]) {
      const { botsRoot, folder, put, run, tree } = twins();
      const [claude, agents] = [tree(".claude"), tree(".agents")];
      const learned = run(() => {
        put(".claude/skills/twin/run.sh", "echo new\n");
        put(".agents/skills/twin/run.sh", "echo new\n");
      });
      expect(learned).toHaveLength(1);
      const [line, ...more] = said(botsRoot, learned);
      expect(more).toEqual([]);
      expect(line?.text).toBe("Updated the skill twin");
      if (later) {
        put(".agents/skills/twin/run.sh", "echo newer\n");
        expect(line?.undo()).toEqual({ refused: SKILL_CHANGED_SINCE });
        expect(readFileSync(join(folder, ".claude/skills/twin/run.sh"), "utf8")).toBe("echo new\n");
        continue;
      }
      expect(line?.undo()).toEqual({ value: {} });
      expect([tree(".claude"), tree(".agents")]).toEqual([claude, agents]);
      expect(line?.undo()).toEqual({ refused: SKILL_NOTHING_TO_UNDO });
    }
  });

  it("#4541: a copy a run adds to a skill updates it, and Undo archives only that copy; a copy removed is not said", () => {
    const { botsRoot, folder, put, run } = bot();
    put(".claude/skills/twin/SKILL.md", "Twin.\n");
    linkBotSkills(botsRoot, "bot-1");
    expect(lstatSync(join(folder, ".agents/skills/twin")).isSymbolicLink()).toBe(true);
    const learned = run(() => {
      rmSync(join(folder, ".agents/skills/twin"));
      put(".agents/skills/twin/SKILL.md", "Another twin.\n");
    });
    const [line] = said(botsRoot, learned);
    expect(line?.text).toBe("Updated the skill twin");
    expect(line?.undo()).toEqual({ value: {} });
    expect(existsSync(join(folder, ".agents/skills/twin"))).toBe(false);
    expect(readFileSync(join(folder, ".claude/skills/twin/SKILL.md"), "utf8")).toBe("Twin.\n");

    put(".agents/skills/twin/SKILL.md", "Another twin.\n");
    expect(run(() => rmSync(join(folder, ".agents/skills/twin"), { recursive: true }))).toEqual([]);
  });

  it("#4541: an Undo cut short with one copy added and one changed finishes when it is pressed again", () => {
    const { botsRoot, folder, put, run } = bot();
    const [added, changed] = [".claude", ".agents"].map((at) => join(folder, at, "skills/twin"));
    put(".agents/skills/twin/SKILL.md", "Twin.\n");
    put(".agents/skills/twin/lib/run.sh", "echo old\n");
    const was = treeOf(changed!);
    const [learned] = run(() => {
      put(".claude/skills/twin/SKILL.md", "Another twin.\n");
      put(".agents/skills/twin/lib/run.sh", "echo new\n");
    });
    // The changed copy's folder takes no new file, so the Undo stops there.
    chmodSync(join(changed!, "lib"), 0o555);
    expect(() => undoLearned(botsRoot, "bot-1", learned!, 6)).toThrow();
    chmodSync(join(changed!, "lib"), 0o755);
    expect(existsSync(added!)).toBe(true);
    undoLearned(botsRoot, "bot-1", learned!, 8);
    expect(treeOf(changed!)).toEqual(was);
    expect(existsSync(added!)).toBe(false);
    expect(treeOf(join(folder, "archive/skills/twin-9"))).toEqual({
      "SKILL.md": "0 Another twin.\n",
    });
  });

  it("#4491: a skill with one copy and a link is said as one change, with no copies", () => {
    const { botsRoot, folder, put, run } = bot();
    put(".claude/skills/twin/SKILL.md", "Twin.\n");
    linkBotSkills(botsRoot, "bot-1");
    const learned = run(() => put(".claude/skills/twin/SKILL.md", "Twin 2.\n"));
    expect(learned).toEqual([
      expect.objectContaining({ path: ".claude/skills/twin/SKILL.md", change: "changed" }),
    ]);
    expect(learned[0]).not.toHaveProperty("copies");
    expect(readlinkSync(join(folder, ".agents/skills/twin"))).toBe("../../.claude/skills/twin");
  });
});

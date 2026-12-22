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
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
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
  type LearnedSkill,
  SKILL_NOTHING_TO_UNDO,
  undoLearned,
} from "../src/bots/learned.ts";
import { botCallers } from "../src/bots/work.ts";
import { createTask, taskIdOf, testRecord } from "./helpers.ts";

/** A bot's folder `bot-1`, as the test record's ready bot, with a skill `put` writes. */
function setUp() {
  const botsRoot = join(tempDir("learned-"), "bots");
  mkdirSync(botsRoot);
  createBot(botsRoot, { id: "bot-1", name: "Bot", agent: "codex" });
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

  it("#4491: Undo puts back a folder that became a file and a file whose name changed case, and a file that became a folder gets no line", () => {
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
    expect(swapped).toEqual([]);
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

  it("#4491: a skill with too many files, too many bytes or folders too deep gets no line, and neither does a change too large to keep", () => {
    const tooMuch: ((skill: string) => void)[] = [
      (skill) => {
        mkdirSync(join(skill, "many"));
        for (let i = 0; i < BOT_COPY_FILES_MAX; i++) writeFileSync(join(skill, "many", `${i}`), "");
      },
      (skill) => writeFileSync(join(skill, "big.bin"), Buffer.alloc(SKILL_MAX_BYTES)),
      (skill) =>
        mkdirSync(join(skill, ...Array.from({ length: BOT_COPY_DEPTH_MAX + 1 }, () => "in")), {
          recursive: true,
        }),
    ];
    for (const fill of tooMuch) {
      const { folder, put, skill, run } = aRun();
      put("skills/small/SKILL.md", "Small.\n");
      fill(skill);
      const learned = run(() => {
        put("skills/tide/SKILL.md", "New.\n");
        put("skills/small/SKILL.md", "New.\n");
      });
      // Another skill of the bot's is followed all the same.
      expect(learned.map(({ name }) => name)).toEqual(["small"]);
      // Nor one that was within the limits before the run, or is after it, or that is new.
      const grown = aRun();
      expect(grown.run(() => fill(grown.skill))).toEqual([]);
      const shrunk = run(() => {
        rmSync(skill, { recursive: true });
        put("skills/tide/SKILL.md", "Small now.\n");
      });
      expect(shrunk).toEqual([]);
      expect(existsSync(join(folder, "archive"))).toBe(false);
    }

    const { put, skill, run, undo } = aRun();
    writeFileSync(join(skill, "large.bin"), Buffer.alloc(SKILL_CHANGE_MAX_BYTES + 1));
    // One left alone is no reason for no line: Undo leaves it where it is.
    const [learned] = run(() => put("skills/tide/scripts/read.sh", "echo new\n"));
    undo(learned);
    expect(readFileSync(join(skill, "scripts/read.sh"), "utf8")).toBe("echo old\n");
    expect(run(() => writeFileSync(join(skill, "large.bin"), "small now"))).toEqual([]);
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

  it("#4491: a link or a file with another name elsewhere is never opened, followed or removed, and a change to one gets no line", () => {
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
      // With a file Undo could bring back changed too: not all of it, so no line.
      const changed = run(() => {
        change();
        put("skills/tide/.config", `port=${index + 2}\n`);
      });
      expect(changed).toEqual([]);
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

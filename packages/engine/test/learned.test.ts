import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { createBot, linkBotSkills } from "../src/bots/index.ts";
import {
  learnedSkills,
  readSkills,
  SKILL_CHANGED_SINCE,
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
      { name: "edited", path: "skills/edited/SKILL.md", change: "changed", before: "First.\n" },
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

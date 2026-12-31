// A bot's notes and skills under names in any language, with spaces and signs, as a person or a bot
// may give a file: every place that lists, opens or changes one takes it.
import { existsSync, mkdirSync, readFileSync, readlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { createBot, linkBotSkills } from "../src/bots/index.ts";
import { learnedSkills, learnedText, readSkills } from "../src/bots/learned.ts";
import { OWN_SKILL_WORDS } from "../src/bots/skill-changes.ts";
import { botCallers, botReaders } from "../src/bots/work.ts";
import { createFileStore } from "../src/tools/files.ts";
import { createLibrary } from "../src/library/library.ts";
import { REMOVE_SKILL_WORDS } from "../src/tools/remove-skill.ts";
import { createTask, taskIdOf, testRecord } from "./helpers.ts";

const NOTE = "memory/Reisen/Caf\u00e9 & \u65c5\u884c notes.md";
/** One in the bot's own folder, and one its agent wrote where its program looks. */
const SKILL = "Caf\u00e9 orders (new)";
const AGENTS = "\u6f6e\u6c50 table";

function setUp() {
  const home = tempDir("own-names-");
  const botsRoot = join(home, "bots");
  mkdirSync(botsRoot);
  createBot(botsRoot, { id: "bot-1", name: "Bot", agent: "codex", at: 0 });
  const folder = join(botsRoot, "bot-1");
  const put = (path: string, text: string) => {
    mkdirSync(join(folder, path, ".."), { recursive: true });
    writeFileSync(join(folder, path), text);
  };
  const record = testRecord();
  const calls = botCallers({ record, botsRoot });
  const reads = botReaders({ record, botsRoot });
  const call = (kind: string, payload: Record<string, unknown>) =>
    calls[kind]!({ botId: "bot-1", ...payload });
  const read = async (kind: string, payload: Record<string, unknown> = {}) =>
    (await reads[kind]!({ botId: "bot-1", ...payload }, new AbortController().signal)) as {
      value: Record<string, unknown>;
    };
  return { home, botsRoot, folder, put, record, call, read };
}

describe("notes and skills under names in any language", () => {
  it("#5249: they are listed and opened under the names they have, and an edit saves", async () => {
    const { put, call, read } = setUp();
    put(NOTE, "Trains.");
    put(`skills/${SKILL}/SKILL.md`, "---\ndescription: Orders.\n---\n\nAsk first.\n");
    put(`.claude/skills/${AGENTS}/SKILL.md`, "Read it.");
    put("memory/.draft.md", "Hidden.");
    const { files } = (await read("bot.files")).value as { files: { name: string }[] };
    const names = files.map(({ name }) => name).filter((name) => name.includes("/"));
    const all = [NOTE, `skills/${SKILL}/SKILL.md`, `.claude/skills/${AGENTS}/SKILL.md`];
    expect(names).toEqual(all);
    for (const [name, text] of [
      [NOTE, "Trains."],
      [`.claude/skills/${AGENTS}/SKILL.md`, "Read it."],
    ] as const)
      expect((await read("bot.file", { name })).value).toMatchObject({ text });
    const skill = (await read("bot.skill", { name: SKILL })).value;
    expect(skill).toMatchObject({ name: SKILL, description: "Orders.", file: all[1] });
    expect((await read("bot.skill", { name: AGENTS })).value).toMatchObject({ text: "Read it." });
    call("bot.file.write", { name: skill.file, text: "Another way.", hash: skill.hash });
    expect((await read("bot.skill", { name: SKILL })).value).toMatchObject({
      text: "Another way.",
    });
  });

  it("#5249: such a skill is linked where the agents' programs look, and the other place has the agent's own", async () => {
    const { botsRoot, folder, put } = setUp();
    put(`skills/${SKILL}/SKILL.md`, "Ask first.");
    put(`.claude/skills/${AGENTS}/SKILL.md`, "Read it.");
    expect(await linkBotSkills(botsRoot, "bot-1")).toEqual([]);
    for (const place of [".claude/skills", ".agents/skills"])
      expect(readFileSync(join(folder, place, SKILL, "SKILL.md"), "utf8")).toBe("Ask first.");
    if (process.platform !== "win32")
      expect(readlinkSync(join(folder, ".agents/skills", AGENTS))).toBe(
        `../../.claude/skills/${AGENTS}`,
      );
    expect(readFileSync(join(folder, ".agents/skills", AGENTS, "SKILL.md"), "utf8")).toBe(
      "Read it.",
    );
  });

  it.each([`skills/${SKILL}`, `.claude/skills/${AGENTS}`])(
    "#5249: %s made or changed in a turn is said in its chat, and Undo there takes it back",
    (at) => {
      const { botsRoot, folder, put, record, call } = setUp();
      const taskId = taskIdOf(createTask(record));
      const turn = (turnId: string, text: string) => {
        const before = readSkills(botsRoot, "bot-1");
        put(`${at}/SKILL.md`, text);
        const [learned] = learnedSkills(before, readSkills(botsRoot, "bot-1"));
        const payload = { taskId, turnId, botId: "bot-1", ...learned };
        record.commit({ id: turnId, kind: "turn.skill.learned", payload, at: 3000 });
        const lines = record.snapshot(taskId).messages.flatMap(({ line }) => line ?? []);
        return lines.at(-1) as { name: string; change: string; changeId: string };
      };
      const name = at.split("/").at(-1);
      const made = turn("turn-1", "First.");
      expect(made).toMatchObject({ kind: "skill-learned", name, change: "made" });
      const changed = turn("turn-2", "Second.");
      expect(changed).toMatchObject({ name, change: "changed" });
      const file = join(folder, at, "SKILL.md");
      expect(call("bot.skill.undo", { changeId: changed.changeId })).toEqual({ value: {} });
      expect(readFileSync(file, "utf8")).toBe("First.");
      expect(call("bot.skill.undo", { changeId: made.changeId })).toEqual({ value: {} });
      expect(existsSync(file)).toBe(false);
    },
  );

  it("#5249: Remove archives such a skill, and Undo puts it back", () => {
    const { folder, put, call } = setUp();
    put(`skills/${SKILL}/SKILL.md`, "Ask first.");
    const { value } = call("bot.skill.remove", { name: SKILL }) as { value: { archived: string } };
    expect(existsSync(join(folder, "skills", SKILL))).toBe(false);
    expect(call("bot.skill.undo", value)).toEqual({ value: { name: SKILL } });
    expect(existsSync(join(folder, "skills", SKILL, "SKILL.md"))).toBe(true);
  });

  it("#5249: the Skills page has them, with every file of each", async () => {
    const { home, botsRoot, put, record } = setUp();
    put(`skills/${SKILL}/SKILL.md`, "Ask first.");
    put(`skills/${SKILL}/What to buy.md`, "Beans.");
    put(`.agents/skills/${AGENTS}/SKILL.md`, "Read it.");
    const store = createFileStore(home, { under: "library" });
    const library = createLibrary({ record, botsRoot, store, now: () => 1000 });
    onTestFinished(() => library.close());
    const signal = new AbortController().signal;
    const owner = {
      deviceId: undefined,
      host: "",
      from: { allowed: "owner", owner: true },
    } as const;
    const own = await library.readers["library.own"]({}, signal, owner);
    expect(JSON.stringify(own)).toContain(JSON.stringify(SKILL).slice(1, -1));
    expect(JSON.stringify(own)).toContain(AGENTS);
    const files = (name: string) =>
      library.readers["library.files"]({ botId: "bot-1", name }, signal, owner);
    expect(files(SKILL)).toMatchObject({
      value: { files: [{ path: "SKILL.md" }, { path: "What to buy.md", text: "Beans." }] },
    });
    expect(files(AGENTS)).toMatchObject({ value: { files: [{ path: "SKILL.md" }] } });
  });

  it("#5249: each sentence about a skill shows what its name hides, and quotes one with a space at an end", () => {
    const say = (name: string) => [
      REMOVE_SKILL_WORDS.removeCard("Ada", name),
      REMOVE_SKILL_WORDS.backCard("Ada", name),
      ...Object.values(OWN_SKILL_WORDS).map((words) => words("Ada", name)),
      learnedText(name, "made"),
      learnedText(name, "changed"),
    ];
    for (const [name, shown] of [
      [SKILL, SKILL],
      ["tide\u202eelbat", "tide[U+202E]elbat"],
      ["ti\u200bde", "ti[U+200B]de"],
      ["tide ", "\u201ctide \u201d"],
    ] as const)
      for (const line of say(name)) {
        expect(line).toContain(` ${shown}`);
        if (name !== shown) expect(line).not.toContain(` ${name}`);
      }
  });
});

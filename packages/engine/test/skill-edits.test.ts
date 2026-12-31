import {
  existsSync,
  lstatSync,
  rmSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { createBot, linkAfterSkillEdit, ownSkillsSince } from "../src/bots/index.ts";
import {
  NO_REMOVED_SKILL,
  removeSkill,
  restoreSkill,
  SKILL_DESCRIPTION_REFUSED,
  SKILL_NAME_REFUSED,
  skillBackTaken,
  skillTaken,
} from "../src/bots/skill-edits.ts";
import * as skills from "../src/bots/skills.ts";
import { createOwnSkills } from "../src/bots/own-skills.ts";
import { botCallers, botReaders } from "../src/bots/work.ts";
import { CALL_SCOPES } from "../src/wire/scopes.ts";
import { testRecord } from "./helpers.ts";

/** The test record's ready bot `bot-1`, its folder, and its skill calls and reads. */
function setUp() {
  const botsRoot = join(tempDir("skill-edits-"), "bots");
  mkdirSync(botsRoot);
  createBot(botsRoot, { id: "bot-1", name: "Bot", agent: "codex", at: 0 });
  const record = testRecord();
  const calls = botCallers({ record, botsRoot });
  const reads = botReaders({ record, botsRoot });
  const call = (kind: string, payload: Record<string, unknown>) =>
    calls[kind]!({ botId: "bot-1", ...payload });
  const read = (kind: string, payload: Record<string, unknown>) =>
    (reads[kind] as (payload: Record<string, unknown>) => unknown)({ botId: "bot-1", ...payload });
  const report = (names: string[]) =>
    record.commit({
      id: `report-${names.join(",")}`,
      kind: "bot.commands.report",
      payload: {
        botId: "bot-1",
        agent: "codex",
        subscription: "codex",
        commands: names.map((name) => ({ name, kind: "skill" })),
      },
      at: 1000,
    });
  const commandsRev = () => record.view((state) => state.bot("bot-1")?.commandsRev);
  return { botsRoot, folder: join(botsRoot, "bot-1"), record, call, read, report, commandsRev };
}

const TIDE = { name: "tide-table", description: "Read the harbour's tide table", text: "Steps." };

describe("a bot's own skills, changed from its settings", () => {
  it.each([
    ["user-invocable: false", false],
    ['user-invocable: "false" # the agent alone', false],
    ["user-invocable: true", true],
    ["description: user-invocable: false", true],
  ])("#8903: a skill with `%s` is offered by name: %s", (line, offered) => {
    const { botsRoot, folder } = setUp();
    mkdirSync(join(folder, "skills/tide"), { recursive: true });
    const text = `---\nname: tide\n${line}\n---\n\nuser-invocable: false\n`;
    writeFileSync(join(folder, "skills/tide/SKILL.md"), text);
    expect(ownSkillsSince(botsRoot, "bot-1", null)).toHaveLength(offered ? 1 : 0);
  });

  it("#8903: those that came, changed or were put back since a time are told from the others", async () => {
    const { botsRoot, call } = setUp();
    const since = (at: number | null) => ownSkillsSince(botsRoot, "bot-1", at);
    const later = async () => {
      const at = Date.now();
      await new Promise((resolve) => setTimeout(resolve, 20));
      return at;
    };
    call("bot.skill.add", TIDE);
    const first = [{ name: TIDE.name, kind: "skill", description: TIDE.description }];
    expect(since(null)).toEqual(first);
    await later();
    const added = await later();
    expect(since(added)).toEqual([]);

    call("bot.skill.add", { ...TIDE, name: "moon" });
    expect(since(added).map(({ name }) => name)).toEqual(["moon"]);
    const { value } = call("bot.skill.remove", { name: TIDE.name }) as { value: object };
    await later();
    const removed = await later();
    call("bot.skill.undo", { ...value });
    expect(since(removed)).toEqual(first);
  });

  function beforeEdit(action: string) {
    const { call, folder, commandsRev } = setUp();
    const link = vi.spyOn(skills, "linkSkills").mockReturnValue([]);
    onTestFinished(() => {
      link.mockRestore();
      vi.unstubAllGlobals();
    });
    let edit = () => call("bot.skill.add", TIDE);
    if (action === "restore") {
      expect(edit()).toEqual({ value: {} });
      const removed = call("bot.skill.remove", { name: TIDE.name }) as {
        value: { archived: string };
      };
      edit = () => call("bot.skill.undo", removed.value);
    }
    link.mockClear();
    const file = join(folder, "skills", TIDE.name, "SKILL.md");
    return { edit, link, file, commandsRev };
  }

  it.each(["add", "restore"])(
    "#2112: %s reports a synchronous linking error to the caller",
    (action) => {
      const { edit, link, file, commandsRev } = beforeEdit(action);
      vi.stubGlobal("process", Object.create(process, { platform: { value: "linux" } }));
      const rev = commandsRev();
      link.mockImplementationOnce(() => {
        throw Object.assign(new Error("link failed"), { code: "EACCES" });
      });
      expect(edit()).toEqual({ refused: "Bot bot-1: EACCES." });
      expect(link).toHaveBeenCalledOnce();
      expect(existsSync(file)).toBe(true);
      expect(commandsRev()).toBe(rev);
    },
  );

  it.each(["add", "restore"])(
    "#2112: Windows %s succeeds before a background link fails",
    async (action) => {
      const { edit, link, file } = beforeEdit(action);
      vi.stubGlobal("process", Object.create(process, { platform: { value: "win32" } }));
      const pending = Promise.withResolvers<skills.LeftSkill[]>();
      link.mockReturnValueOnce(pending.promise);
      expect(edit()).toEqual({ value: action === "restore" ? { name: TIDE.name } : {} });
      expect(link).toHaveBeenCalledOnce();
      pending.reject(Object.assign(new Error("link failed"), { code: "EACCES" }));
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(existsSync(file)).toBe(true);
    },
  );

  it("#3651: Add makes skills/<name>/SKILL.md with its name and description, linked where the agents' programs look", () => {
    const { folder, call, read } = setUp();
    expect(call("bot.skill.add", TIDE)).toEqual({ value: {} });
    const file = readFileSync(join(folder, "skills/tide-table/SKILL.md"), "utf8");
    expect(file).toBe(
      '---\nname: tide-table\ndescription: "Read the harbour\'s tide table"\n---\n\nSteps.\n',
    );
    expect(existsSync(join(folder, ".claude/skills/tide-table/SKILL.md"))).toBe(true);
    expect(existsSync(join(folder, ".agents/skills/tide-table/SKILL.md"))).toBe(true);
    // Read before its agent has reported it, with what a save is held to.
    expect(read("bot.skill", { name: "tide-table" })).toEqual({
      value: {
        name: "tide-table",
        description: "Read the harbour's tide table",
        text: file,
        hash: expect.any(String),
        file: "skills/tide-table/SKILL.md",
        made: expect.any(String),
      },
    });
  });

  it("#4124: a skill read again is the same one after an edit, and after Remove and Undo, and one made later under its name is another", () => {
    const { call, read } = setUp();
    const seen = () =>
      (read("bot.skill", { name: "tide-table" }) as { value: Record<string, string> }).value;
    const remove = () =>
      (call("bot.skill.remove", { name: "tide-table" }) as { value: { archived: string } }).value;
    call("bot.skill.add", TIDE);
    const { made, file, hash } = seen();
    call("bot.file.write", { name: file, text: "Another way.", hash });
    expect(seen()).toMatchObject({ made, text: "Another way." });
    call("bot.skill.undo", remove());
    expect(seen().made).toBe(made);
    remove();
    call("bot.skill.add", TIDE);
    expect(seen().made).not.toBe(made);
  });

  it("#3651: Add refuses a name not plain, a name taken in any case or by the agent, and a description of more than one line", () => {
    const { folder, call, report } = setUp();
    for (const name of ["", "../x", ".hidden", "a/b", "con"]) {
      expect(call("bot.skill.add", { ...TIDE, name })).toEqual({ refused: SKILL_NAME_REFUSED });
    }
    for (const description of ["", "  ", "One.\nTwo.", "x".repeat(1025)]) {
      expect(call("bot.skill.add", { ...TIDE, description })).toEqual({
        refused: SKILL_DESCRIPTION_REFUSED,
      });
    }
    call("bot.skill.add", TIDE);
    expect(call("bot.skill.add", { ...TIDE, name: "Tide-Table" })).toEqual({
      refused: skillTaken("Tide-Table"),
    });
    // One its agent wrote where its program looks, and one its agent reported.
    mkdirSync(join(folder, ".claude/skills/notes"), { recursive: true });
    writeFileSync(join(folder, ".claude/skills/notes/SKILL.md"), "Notes.\n");
    expect(call("bot.skill.add", { ...TIDE, name: "notes" })).toEqual({
      refused: skillTaken("notes"),
    });
    report(["weather"]);
    expect(call("bot.skill.add", { ...TIDE, name: "weather" })).toEqual({
      refused: skillTaken("weather"),
    });
    expect(readdirSync(join(folder, "skills"))).toEqual(["tide-table"]);
  });

  it("#3651: an edit saves through bot.file.write held to the hash it read, and the description follows the file", () => {
    const { call, read } = setUp();
    call("bot.skill.add", TIDE);
    const { value } = read("bot.skill", { name: "tide-table" }) as {
      value: { text: string; hash: string; file: string };
    };
    const edited = value.text.replace("harbour's tide table", "river's tides");
    expect(call("bot.file.write", { name: value.file, text: edited, hash: value.hash })).toEqual({
      value: { hash: expect.any(String) },
    });
    expect(read("bot.skill", { name: "tide-table" })).toMatchObject({
      value: { description: "Read the river's tides", text: edited },
    });
    expect(call("bot.file.write", { name: value.file, text: "Again.", hash: value.hash })).toEqual({
      refused: "stale",
    });
  });

  it("#3651: Remove archives the skill out of every place, the kept list drops it, and Undo puts it back", () => {
    const { folder, call, report, commandsRev, read } = setUp();
    call("bot.skill.add", TIDE);
    report(["tide-table", "weather"]);
    const rev = commandsRev();
    const removed = call("bot.skill.remove", { name: "tide-table" }) as {
      value: { archived: string };
    };
    expect(removed.value.archived).toMatch(/^tide-table-\d+$/);
    for (const place of ["skills", ".claude/skills", ".agents/skills"]) {
      expect(existsSync(join(folder, place, "tide-table")), place).toBe(false);
    }
    expect(existsSync(join(folder, "archive/skills", removed.value.archived, "SKILL.md"))).toBe(
      true,
    );
    expect(commandsRev()).toBe((rev ?? 0) + 1);
    expect(read("bot.commands", {})).toMatchObject({
      value: { commands: [{ name: "weather", source: "agent" }] },
    });

    expect(call("bot.skill.undo", { archived: removed.value.archived })).toEqual({
      value: { name: "tide-table" },
    });
    expect(existsSync(join(folder, "skills/tide-table/SKILL.md"))).toBe(true);
    expect(existsSync(join(folder, ".claude/skills/tide-table/SKILL.md"))).toBe(true);
    expect(call("bot.skill.undo", { archived: removed.value.archived })).toEqual({
      refused: NO_REMOVED_SKILL,
    });
  });

  it("#3651: Undo of a removal leaves it archived when the name is taken again, and Remove refuses the agent's skills", () => {
    const { folder, call } = setUp();
    call("bot.skill.add", TIDE);
    const { value } = call("bot.skill.remove", { name: "tide-table" }) as {
      value: { archived: string };
    };
    call("bot.skill.add", { ...TIDE, name: "Tide-table" });
    expect(call("bot.skill.undo", { archived: value.archived })).toEqual({
      refused: skillBackTaken("tide-table"),
    });
    expect(existsSync(join(folder, "archive/skills", value.archived))).toBe(true);
    for (const archived of ["..", "../skills", "tide-table", "x-1/../../y-2"]) {
      expect(call("bot.skill.undo", { archived })).toEqual({ refused: NO_REMOVED_SKILL });
    }
    expect(call("bot.skill.remove", { name: "notes" })).toEqual({
      refused: "That bot has no such skill.",
    });
  });

  it.each([
    ["one place", [join(".claude", "skills")]],
    ["the other place", [join(".agents", "skills")]],
  ])(
    "#7432: a skill installed where the agents' programs look is removed from %s, whole, and Undo puts it in the bot's skills",
    (_, places) => {
      const { folder, call } = setUp();
      const all = ["skills", join(".claude", "skills"), join(".agents", "skills")];
      const has = () => all.map((place) => existsSync(join(folder, place, "notes/SKILL.md")));
      for (const place of places) {
        mkdirSync(join(folder, place, "notes/scripts"), { recursive: true });
        writeFileSync(join(folder, place, "notes/SKILL.md"), `Notes in ${place}.\n`);
        writeFileSync(join(folder, place, "notes/scripts/run.sh"), "echo hi\n");
      }
      // Another one beside it stays.
      mkdirSync(join(folder, places[0]!, "plans"), { recursive: true });
      writeFileSync(join(folder, places[0]!, "plans/SKILL.md"), "Plans.\n");
      const { value } = call("bot.skill.remove", { name: "notes" }) as {
        value: { archived: string };
      };
      expect(has()).toEqual([false, false, false]);
      const kept = readdirSync(join(folder, "archive/skills"));
      expect(kept).toHaveLength(places.length);
      const texts = kept.map((name) =>
        readFileSync(join(folder, "archive/skills", name, "SKILL.md"), "utf8"),
      );
      expect(texts.sort()).toEqual(places.map((place) => `Notes in ${place}.\n`).sort());
      expect(existsSync(join(folder, places[0]!, "plans/SKILL.md"))).toBe(true);
      expect(call("bot.skill.undo", { archived: value.archived })).toEqual({
        value: { name: "notes" },
      });
      // Its links lead there where the system makes them at once.
      if (process.platform !== "win32") expect(has()).toEqual([true, true, true]);
      expect(readFileSync(join(folder, "skills/notes/SKILL.md"), "utf8")).toBe(
        `Notes in ${places[0]}.\n`,
      );
      expect(readFileSync(join(folder, "skills/notes/scripts/run.sh"), "utf8")).toBe("echo hi\n");
    },
  );

  it.each(["Notes.", "Other."])(
    "#8064: Undo restores the full 238-character name of a skill with two copies (%s)",
    (text) => {
      const { botsRoot, folder } = setUp();
      const name = "a".repeat(238);
      const first = join(folder, ".claude", "skills", name);
      const other = join(folder, ".agents", "skills", name);
      for (const dir of [first, other]) mkdirSync(dir, { recursive: true });
      writeFileSync(join(first, "SKILL.md"), "Notes.");
      writeFileSync(join(other, "SKILL.md"), text);
      const key = removeSkill(botsRoot, "bot-1", name, 1800000000000);
      expect(Buffer.byteLength(key)).toBeLessThanOrEqual(255);
      expect(existsSync(other)).toBe(text !== "Notes.");
      expect(restoreSkill(botsRoot, "bot-1", key)).toBe(name);
      expect(readFileSync(join(first, "SKILL.md"), "utf8")).toBe("Notes.");
      expect(readFileSync(join(other, "SKILL.md"), "utf8")).toBe(text);
    },
  );

  function pair(otherText = "Notes.", otherScript = "echo hi") {
    const { folder, call, read, botsRoot, record, report } = setUp();
    report(["notes"]);
    const install = (place: string, text: string, script: string) => {
      const at = join(folder, place, "skills/notes");
      mkdirSync(join(at, "scripts"), { recursive: true });
      writeFileSync(join(at, "SKILL.md"), text);
      writeFileSync(join(at, "scripts/run.sh"), script);
      return at;
    };
    const first = install(".claude", "Notes.", "echo hi");
    const second = install(".agents", otherText, otherScript);
    const { value } = read("bot.skill", { name: "notes" }) as {
      value: { hash: string; made?: string };
    };
    const remove = () =>
      (
        call("bot.skill.remove-checked", { name: "notes", hash: value.hash, made: value.made }) as {
          value: { archived: string; keptOther?: true };
        }
      ).value;
    // Recreate the callers so Undo has only the archive name and the record to go on.
    const undo = (archived: string) =>
      botCallers({ record, botsRoot })["bot.skill.undo"]!({ botId: "bot-1", archived });
    return { first, second, folder, botsRoot, remove, undo, read, record };
  }

  it.each([
    ["Other notes.", "echo hi"],
    ["Notes.", "echo bye"],
  ])(
    "#8064: removing the shown copy leaves different instructions or scripts in place (%s, %s)",
    (text, script) => {
      const { first, second, botsRoot, remove, undo, folder, read } = pair(text, script);
      const { archived, keptOther } = remove();
      expect(existsSync(first)).toBe(false);
      expect(readFileSync(join(second, "SKILL.md"), "utf8")).toBe(text);
      expect(readFileSync(join(second, "scripts/run.sh"), "utf8")).toBe(script);
      expect(keptOther).toBe(true);
      expect(read("bot.commands", {})).toMatchObject({ value: { commands: [{ name: "notes" }] } });
      expect(readdirSync(join(folder, "archive/skills"))).toEqual([archived]);
      if (process.platform !== "win32") linkAfterSkillEdit(botsRoot, "bot-1");
      expect(undo(archived)).toEqual({ value: { name: "notes" } });
      expect(lstatSync(first).isDirectory()).toBe(true);
      expect(readFileSync(join(first, "SKILL.md"), "utf8")).toBe("Notes.");
      expect(readFileSync(join(first, "scripts/run.sh"), "utf8")).toBe("echo hi");
      expect(readFileSync(join(second, "SKILL.md"), "utf8")).toBe(text);
      expect(readFileSync(join(second, "scripts/run.sh"), "utf8")).toBe(script);
    },
  );

  it("#8064: Settings records the paired removal before either move", () => {
    const { first, second, record, remove } = pair();
    const commit = record.commit.bind(record);
    const present: boolean[][] = [];
    vi.spyOn(record, "commit").mockImplementation((command) => {
      if (command.kind === "skill.removing") present.push([existsSync(first), existsSync(second)]);
      return commit(command);
    });
    remove();
    expect(present).toEqual([[true, true]]);
  });

  it.each(["first", "second"])(
    "#8064: after an interruption with only the %s copy archived one Undo restores the pair",
    (half) => {
      const { first, second, folder, botsRoot, record, remove, undo } = pair();
      const original = [first, second].map((path) => lstatSync(path, { bigint: true }).ino);
      const { archived } = remove();
      const archive = join(folder, "archive/skills");
      // The engine stopped between the two moves of Remove or of Undo.
      const installed = half === "first" ? second : first;
      renameSync(
        join(archive, half === "first" ? archived.replace(/-both$/, "-other") : archived),
        installed,
      );
      writeFileSync(join(installed, "scripts/run.sh"), "newer");
      const own = createOwnSkills({
        record,
        botsRoot,
        shared: { isShared: () => false, tookOut: () => false, waiting: () => [] },
        moved() {},
      });
      expect.soft(own.lastRemoved("bot-1", "notes")).toBe(archived);
      expect.soft(own.inArchive("bot-1", archived)).toBe(true);
      if (process.platform !== "win32") linkAfterSkillEdit(botsRoot, "bot-1");
      expect(undo(archived)).toEqual({ value: { name: "notes" } });
      expect([first, second].map((path) => lstatSync(path, { bigint: true }).ino)).toEqual(
        original,
      );
      expect(readFileSync(join(installed, "scripts/run.sh"), "utf8")).toBe("newer");
      expect(readdirSync(archive)).toEqual([]);
      expect(undo(archived)).toEqual({ refused: NO_REMOVED_SKILL });
    },
  );

  it("#8064: Undo restores both identical folders in place and refuses a new occupant before moving either", () => {
    const { first, second, folder, remove, undo } = pair();
    const original = [first, second].map((path) => lstatSync(path, { bigint: true }).ino);
    const { archived, keptOther } = remove();
    expect(keptOther).toBeUndefined();
    expect([first, second].map((path) => existsSync(path))).toEqual([false, false]);
    const archive = join(folder, "archive/skills");
    expect(readdirSync(archive)).toHaveLength(2);
    mkdirSync(second);
    writeFileSync(join(second, "SKILL.md"), "Newer.");
    expect(undo(archived)).toEqual({ refused: skillBackTaken("notes") });
    expect(readFileSync(join(second, "SKILL.md"), "utf8")).toBe("Newer.");
    expect(existsSync(first)).toBe(false);
    expect(readdirSync(archive)).toHaveLength(2);
    rmSync(second, { recursive: true });
    expect(undo(archived)).toEqual({ value: { name: "notes" } });
    expect(readdirSync(archive)).toEqual([]);
    expect([first, second].map((path) => lstatSync(path, { bigint: true }).ino)).toEqual(original);
    for (const path of [first, second])
      expect(readFileSync(join(path, "scripts/run.sh"), "utf8")).toBe("echo hi");
    expect(existsSync(join(folder, "skills/notes"))).toBe(false);
  });

  it("#3651: add, remove and undo are refused while the bot's folder is missing, and need manage", () => {
    const { botsRoot, folder, call } = setUp();
    call("bot.skill.add", TIDE);
    renameSync(folder, join(botsRoot, "..", "moved"));
    expect(call("bot.skill.add", { ...TIDE, name: "other" })).toHaveProperty("refused");
    expect(call("bot.skill.remove", { name: "tide-table" })).toHaveProperty("refused");
    expect(call("bot.skill.undo", { archived: "tide-table-1" })).toHaveProperty("refused");
    expect(existsSync(folder)).toBe(false);
    for (const kind of ["bot.skill.add", "bot.skill.remove", "bot.skill.undo"]) {
      expect(CALL_SCOPES[kind]).toBe("manage");
    }
  });
});

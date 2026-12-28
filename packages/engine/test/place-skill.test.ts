// A skill an import copies is in its place whole or not at all, also when the engine ends between
// any two of its steps on the disk.
import {
  cpSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
} from "node:fs";
import type * as Fs from "node:fs";
import { join, relative } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { write } from "../../import/test/make-home.ts";
import { createBot } from "../src/bots/index.ts";
import { seeFolder } from "../src/bots/files.ts";
import { newSkill, tidyImported } from "../src/import/place-skill.ts";
import { tidyImports } from "../src/import/work.ts";
import { recordPath, testRecord } from "./helpers.ts";

const disk = vi.hoisted(() => ({
  /** Told of each change to the disk just before it is made. */
  before: undefined as ((what: string, path: string) => void) | undefined,
  /** Told of each once it is made. */
  after: undefined as (() => void) | undefined,
  /** Told of each look at the disk once it is done, and of each change. */
  step: undefined as (() => void) | undefined,
  caseless: [] as string[],
}));
type Change = "mkdirSync" | "renameSync" | "rmSync" | "openSync";
type Look = "lstatSync" | "readdirSync" | "opendirSync" | "readFileSync" | "fstatSync" | "readSync";
vi.mock("node:fs", async (importOriginal) => {
  const { caselessFs } = await import("../../import/test/caseless-disk.ts");
  const fs = caselessFs(await importOriginal<typeof Fs>(), disk.caseless);
  const LOOKS: Look[] = [
    ...(["lstatSync", "readdirSync", "opendirSync"] as const),
    ...(["readFileSync", "fstatSync", "readSync"] as const),
  ];
  const told =
    (what: Change | Look) =>
    (...args: unknown[]) => {
      const isChange =
        !LOOKS.includes(what as Look) &&
        (what !== "openSync" || (Number(args[1]) & fs.constants.O_CREAT) !== 0);
      if (isChange) disk.before?.(what, String(args[0]));
      const made = (fs[what] as (...given: unknown[]) => unknown)(...args);
      if (isChange) disk.after?.();
      disk.step?.();
      return made;
    };
  return {
    ...fs,
    mkdirSync: told("mkdirSync"),
    renameSync: told("renameSync"),
    rmSync: told("rmSync"),
    openSync: told("openSync"),
    ...Object.fromEntries(LOOKS.map((look) => [look, told(look)])),
  };
});
beforeEach(() => {
  disk.before = disk.after = disk.step = undefined;
  disk.caseless.splice(0);
});

type Files = Record<string, string>;
const HALF: Files = { "SKILL.md": "# Brew\n", "docs/a.md": "Grind.\n" };
const WHOLE: Files = { ...HALF, "docs/b.md": "Pour.\n", "notes.md": "Slowly.\n" };

const filesIn = (folder: string): Files =>
  Object.fromEntries(
    readdirSync(folder, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name))
      .sort()
      .map((path) => [relative(folder, path).replaceAll("\\", "/"), readFileSync(path, "utf8")]),
  );

/** A bot's folder with the skill `brew` of these files, or with none. */
function botWith(files?: Files): string {
  const bot = join(tempDir("place-skill-"), "bot");
  mkdirSync(join(bot, "skills"), { recursive: true });
  for (const [name, text] of Object.entries(files ?? {}))
    write(join(bot, "skills/brew", name), text);
  return bot;
}

/** The folder's ids, as an import takes them once the folder is shown to be the bot's. */
const idsOf = (bot: string) => seeFolder(bot)!.whole!;

function build(bot: string, files: Files) {
  const skill = newSkill(bot, "brew", idsOf(bot));
  for (const [name, text] of Object.entries(files))
    expect(skill.add(name.split("/"), Buffer.from(text))).toBe("added");
  return skill;
}

/** The system's refusal of a move. */
const held = () => Object.assign(new Error("held"), { code: "EPERM", syscall: "rename" });

const brewOf = (bot: string) => filesIn(join(bot, "skills/brew"));
const skillsOf = (bot: string) => readdirSync(join(bot, "skills"));

describe("a skill the import puts in a bot", () => {
  it("#2112: has every file at once, and nothing else is left beside it", () => {
    const bot = botWith();
    const skill = build(bot, WHOLE);
    expect(skillsOf(bot)).toEqual([expect.stringMatching(/^\.import-new-brew\./)]);
    expect(skill.place()).toBe("placed");
    expect(skillsOf(bot)).toEqual(["brew"]);
    expect(brewOf(bot)).toEqual(WHOLE);
  });

  it("#2112: is gone with the next tidy when it isn't put in its place", () => {
    const bot = botWith();
    build(bot, HALF);
    tidyImported(bot, 1, idsOf(bot));
    expect(skillsOf(bot)).toEqual([]);
  });

  it("#2112: takes the place of one that has nothing else, and leaves one that has all of it", () => {
    const bot = botWith(HALF);
    const more = build(bot, WHOLE);
    expect(more.place()).toBe("placed");
    expect(brewOf(bot)).toEqual(WHOLE);
    const again = build(bot, WHOLE);
    expect(again.place()).toBe("same");
    tidyImported(bot, 1, idsOf(bot));
    expect(skillsOf(bot)).toEqual(["brew"]);
    expect(brewOf(bot)).toEqual(WHOLE);
  });

  it.each<[what: string, change: (brew: string) => void]>([
    ["a file that differs", (brew) => write(join(brew, "docs/a.md"), "Grind it fine.\n")],
    ["a file of its own", (brew) => write(join(brew, "own.md"), "Mine.\n")],
    ["a folder of its own", (brew) => mkdirSync(join(brew, "own"))],
    [
      "a link",
      (brew) => {
        unlinkSync(join(brew, "docs/a.md"));
        symlinkSync(join(brew, "SKILL.md"), join(brew, "docs/a.md"));
      },
    ],
  ])("#2112: leaves the bot's own alone, with %s", (_what, change) => {
    const bot = botWith(HALF);
    const brew = join(bot, "skills/brew");
    change(brew);
    const had = [filesIn(brew), readdirSync(brew, { recursive: true }).sort()];
    const skill = build(bot, WHOLE);
    // Not even for a moment out of its place.
    const moved: string[] = [];
    disk.before = (what, path) => void (what === "renameSync" && moved.push(path));
    expect(skill.place()).toBe("kept");
    expect(moved).toEqual([]);
    tidyImported(bot, 1, idsOf(bot));
    expect(skillsOf(bot)).toEqual(["brew"]);
    expect([filesIn(brew), readdirSync(brew, { recursive: true }).sort()]).toEqual(had);
  });

  it("#2112: is put back when it was changed just before it moved aside", () => {
    const bot = botWith(HALF);
    const skill = build(bot, WHOLE);
    const changed = { ...HALF, "docs/a.md": "Grind it fine.\n" };
    disk.before = (what, path) => {
      if (what !== "renameSync" || path !== join(bot, "skills/brew")) return;
      disk.before = undefined;
      write(join(path, "docs/a.md"), changed["docs/a.md"]);
    };
    expect(skill.place()).toBe("kept");
    expect(disk.before).toBeUndefined();
    tidyImported(bot, 1, idsOf(bot));
    expect(skillsOf(bot)).toEqual(["brew"]);
    expect(brewOf(bot)).toEqual(changed);
  });

  it("#2112: is put back when the new one can't be moved in", () => {
    const bot = botWith(HALF);
    const skill = build(bot, WHOLE);
    disk.before = (what, path) => {
      if (what !== "renameSync" || !path.includes(".import-new-")) return;
      disk.before = undefined;
      throw Object.assign(new Error("held"), { code: "EPERM", syscall: "rename" });
    };
    expect(() => skill.place()).toThrow("held");
    expect(brewOf(bot)).toEqual(HALF);
    // As the import does on Windows, a moment later.
    expect(skill.place()).toBe("placed");
    expect(skillsOf(bot)).toEqual(["brew"]);
    expect(brewOf(bot)).toEqual(WHOLE);
  });

  it.each(["one more try", "the next import"])(
    "#2112: is kept with %s when it was changed just before it moved aside and couldn't be put back",
    (then) => {
      const bot = botWith(HALF);
      const changed = { ...HALF, "docs/a.md": "Grind it fine.\n" };
      const skill = build(bot, WHOLE);
      disk.before = (what, path) => {
        if (what !== "renameSync") return;
        if (path.includes(".import-old-")) throw held();
        write(join(path, "docs/a.md"), changed["docs/a.md"]);
      };
      expect(() => skill.place()).toThrow("held");
      expect(() => skill.place()).toThrow("held");
      expect(() => tidyImported(bot, 1, idsOf(bot))).toThrow("held");
      expect(skillsOf(bot)).not.toContain("brew");
      disk.before = undefined;
      const next = then === "one more try" ? skill : build(bot, WHOLE);
      expect(next.place()).toBe("kept");
      tidyImported(bot, 1, idsOf(bot));
      expect(skillsOf(bot)).toEqual(["brew"]);
      expect(brewOf(bot)).toEqual(changed);
      expect(readdirSync(bot)).toEqual(["skills"]);
    },
  );

  it("#2112: goes to the archive when another took its place before it could be put back", () => {
    const bot = botWith(HALF);
    const skill = build(bot, WHOLE);
    disk.before = (what, path) => {
      if (what === "renameSync" && path.includes(".import-")) throw held();
    };
    expect(() => skill.place()).toThrow("held");
    disk.before = undefined;
    // One the new skill could take the place of.
    const other = { "SKILL.md": "# Brew\n" };
    write(join(bot, "skills/brew/SKILL.md"), other["SKILL.md"]);
    expect(skill.place()).toBe("kept");
    tidyImported(bot, 1, idsOf(bot));
    expect(skillsOf(bot)).toEqual(["brew"]);
    expect(brewOf(bot)).toEqual(other);
    expect(filesIn(join(bot, "archive/skills/brew-1"))).toEqual(HALF);
  });

  it("#2112: stays away once the new one was in its place, also when it couldn't be removed", () => {
    const bot = botWith(HALF);
    const skill = build(bot, WHOLE);
    disk.before = (what, path) => {
      if (what !== "rmSync" || !path.includes(".import-old-")) return;
      if (readdirSync(path).includes("SKILL.md")) unlinkSync(join(path, "SKILL.md"));
      throw held();
    };
    expect(skill.place()).toBe("placed");
    tidyImported(bot, 1, idsOf(bot));
    expect(skillsOf(bot)).toHaveLength(2);
    expect(brewOf(bot)).toEqual(WHOLE);
    disk.before = undefined;
    // The person removes the skill.
    rmSync(join(bot, "skills/brew"), { recursive: true });
    tidyImported(bot, 1, idsOf(bot));
    expect(skillsOf(bot)).toEqual([]);
    expect(readdirSync(bot)).toEqual(["skills"]);
  });

  it("#2112: names a file the disk can't keep beside another, or that the system keeps for a device", () => {
    const bot = botWith();
    disk.caseless.push(bot);
    const skill = newSkill(bot, "brew", idsOf(bot));
    const add = (name: string) => skill.add(name.split("/"), Buffer.from(`${name}\n`));
    expect(
      ["Notes.md", "notes.md", "notes.md/a.md", "Docs/a.md", "docs/A.md", "docs"].map(add),
    ).toEqual(["added", "taken", "taken", "added", "taken", "taken"]);
    expect(add("nul.md")).toBe("unfit");
    expect(skill.place()).toBe("placed");
    expect(brewOf(bot)).toEqual({ "Docs/a.md": "Docs/a.md\n", "Notes.md": "Notes.md\n" });
  });
});

describe("an engine that ends while a skill is put in a bot", () => {
  /** Does the work, and gives the bot's folder as it was before each change to the disk, and after. */
  function atEachStep(had: Files | undefined): { step: string; bot: string }[] {
    const bot = botWith(had);
    const steps: { step: string; bot: string }[] = [];
    const keep = (step: string) => {
      const { before } = disk;
      disk.before = undefined;
      const copy = join(tempDir("step-"), "bot");
      cpSync(bot, copy, { recursive: true });
      steps.push({ step, bot: copy });
      disk.before = before;
    };
    disk.before = (what, path) => {
      keep(`${what} ${relative(bot, path)}`);
      // One half removed, too.
      if (what === "rmSync" && path.includes(".import-old-")) {
        unlinkSync(join(steps.at(-1)!.bot, relative(bot, path), "SKILL.md"));
        keep(`${what} whole`);
      }
    };
    const skill = build(bot, WHOLE);
    expect(skill.place()).toBe("placed");
    tidyImported(bot, 1, idsOf(bot));
    disk.before = undefined;
    keep("done");
    return steps;
  }

  it("#2112: leaves the bot without it or with all of it, and the next start tidies up", () => {
    const steps = atEachStep(undefined);
    expect(steps.length).toBeGreaterThan(6);
    const after = steps.map(({ bot }) => {
      const seen = skillsOf(bot).includes("brew") ? brewOf(bot) : undefined;
      if (seen !== undefined) expect(seen).toEqual(WHOLE);
      tidyImported(bot, 1, idsOf(bot));
      expect(skillsOf(bot)).toEqual(seen === undefined ? [] : ["brew"]);
      return seen !== undefined;
    });
    expect(new Set(after)).toEqual(new Set([false, true]));
  });

  it("#2112: leaves the skill it had or the new one whole, and the next start puts it in its place", () => {
    const steps = atEachStep(HALF);
    const seen = steps.map(({ step, bot }) => {
      const whole = skillsOf(bot)
        .map((name) => JSON.stringify(filesIn(join(bot, "skills", name))))
        .filter((files) =>
          [HALF, WHOLE].map((each) => JSON.stringify(sorted(each))).includes(files),
        );
      expect(whole.length, step).toBeGreaterThan(0);
      const isAway = !skillsOf(bot).includes("brew");
      tidyImported(bot, 1, idsOf(bot));
      expect(skillsOf(bot), step).toEqual(["brew"]);
      expect([HALF, WHOLE], step).toContainEqual(brewOf(bot));
      expect(readdirSync(bot), step).toEqual(["skills"]);
      return `${isAway} ${Object.keys(brewOf(bot)).length}`;
    });
    // Before, with the old one aside, and after.
    expect(new Set(seen)).toEqual(new Set(["false 2", "true 2", "false 4"]));
  });
  const sorted = (files: Files) =>
    Object.fromEntries(Object.entries(files).sort(([a], [b]) => (a < b ? -1 : 1)));

  it("#2112: loses nothing of a skill to put back when another has its place, and touches no other name", () => {
    const id = "0f8fad5b-d9cb-469f-a165-70867728950e";
    const bot = botWith(HALF);
    const skills = join(bot, "skills");
    write(join(skills, `.import-old-brew.${id}.tmp`, "SKILL.md"), "# Another\n");
    write(join(skills, `.import-new-brew.${id}.tmp`, "SKILL.md"), "# Not whole\n");
    const others = [`.new-brew.${id}.tmp`, `.old-brew.${id}.tmp`, `.import-new-brew.tmp`, "tea"];
    for (const name of others) write(join(skills, name, "SKILL.md"), "# Tea\n");
    write(join(skills, `.import-new-tea.${id}.tmp`), "No folder.\n");
    tidyImported(bot, 1, idsOf(bot));
    expect(skillsOf(bot).sort()).toEqual([...others, "brew", `.import-new-tea.${id}.tmp`].sort());
    expect(filesIn(join(bot, "archive/skills"))).toEqual({ "brew-1/SKILL.md": "# Another\n" });
    expect(brewOf(bot)).toEqual(HALF);
  });
});

it("#2112: an old skill that can't go to the archive stays, and holds up no other", () => {
  const ids = [
    "0f8fad5b-d9cb-469f-a165-70867728950e",
    "1f8fad5b-d9cb-469f-a165-70867728950e",
    "2f8fad5b-d9cb-469f-a165-70867728950e",
  ];
  const bot = botWith(HALF);
  const skills = join(bot, "skills");
  write(join(bot, "archive"), "A file.\n");
  const aside = [`.import-new-brew.${ids[0]}.tmp`, `.import-old-brew.${ids[0]}.tmp`];
  for (const name of aside) write(join(skills, name, "SKILL.md"), "# Another\n");
  write(join(skills, `.import-old-tea.${ids[1]}.tmp`, "SKILL.md"), "# Tea\n");
  write(join(skills, `.import-new-tea.${ids[1]}.tmp`, "SKILL.md"), "# Not whole\n");
  write(join(skills, `.import-new-cake.${ids[2]}.tmp`, "SKILL.md"), "# Not whole\n");
  expect(() => tidyImported(bot, 1, idsOf(bot))).toThrow();
  expect(skillsOf(bot).sort()).toEqual([...aside, "brew", "tea"].sort());
  expect(filesIn(join(skills, "tea"))).toEqual({ "SKILL.md": "# Tea\n" });
  unlinkSync(join(bot, "archive"));
  tidyImported(bot, 2, idsOf(bot));
  expect(skillsOf(bot).sort()).toEqual(["brew", "tea"]);
  expect(filesIn(join(bot, "archive/skills"))).toEqual({ "brew-2/SKILL.md": "# Another\n" });
});

describe("a bot's folder that another takes the place of", () => {
  type All = [Files, string[]];
  const all = (bot: string): All => [
    filesIn(bot),
    readdirSync(bot, { recursive: true, encoding: "utf8" }).sort(),
  ];
  /** The same, with a skill that was aside there under its own name again. */
  const putBack = ([files, names]: All): All => {
    const back = (name: string) => name.replace(/\.import-old-(brew)\.[^/\\]+/, "$1");
    const entries = Object.entries(files).map(([name, text]) => [back(name), text]);
    return [Object.fromEntries(entries) as Files, names.map(back).sort()];
  };

  it("#2112: a tidy looks at the folder again right before it removes what an import left", () => {
    const rest = ".import-new-tea.0f8fad5b-d9cb-469f-a165-70867728950e.tmp";
    let [steps, lost] = [-1, 0];
    for (let swapped = true; swapped;) {
      const bot = botWith(HALF);
      write(join(bot, "skills", rest, "SKILL.md"), "# Tea\n");
      const ids = idsOf(bot);
      let left = ++steps;
      let had = false;
      swapped = false;
      disk.step = () => {
        if (left-- > 0) return;
        disk.step = undefined;
        swapped = true;
        renameSync(bot, join(bot, "..", "own"));
        cpSync(join(bot, "..", "own"), bot, { recursive: true });
        had = skillsOf(bot).includes(rest);
      };
      try {
        tidyImported(bot, 1, ids);
      } catch (error) {
        expect(error).toMatchObject({ code: expect.stringMatching(/invalid|not-found/) });
      }
      disk.step = undefined;
      const isThere = skillsOf(bot).includes(rest);
      expect(brewOf(bot)).toEqual(HALF);
      if (!swapped) expect(isThere).toBe(false);
      else if (had && !isThere) lost += 1;
    }
    expect(steps).toBeGreaterThan(4);
    // Only when it comes after the very last look.
    expect(lost).toBeLessThanOrEqual(1);
  });

  it("#2112: a tidy looks at the folder again before it puts each skill back", () => {
    const bot = botWith();
    const skills = join(bot, "skills");
    for (const [name, digit] of Object.entries({ brew: 0, tea: 1 })) {
      const id = `${digit}f8fad5b-d9cb-469f-a165-70867728950e`;
      write(join(skills, `.import-old-${name}.${id}.tmp`, "SKILL.md"), `# ${name}\n`);
      mkdirSync(join(skills, `.import-new-${name}.${id}.tmp`));
    }
    const ids = idsOf(bot);
    const own = join(bot, "..", "own");
    let found: All = [{}, []];
    // Another folder comes once the first is back: a copy, so the second waits in it too.
    disk.after = () => {
      disk.after = undefined;
      renameSync(bot, own);
      cpSync(own, bot, { recursive: true });
      found = all(bot);
    };
    expect(() => tidyImported(bot, 1, ids)).toThrow(expect.objectContaining({ code: "invalid" }));
    expect(found[1].filter((name) => name.includes(".import-old-"))).toHaveLength(2);
    expect(all(bot)).toEqual(found);
    renameSync(bot, join(bot, "..", "other"));
    renameSync(own, bot);
    tidyImported(bot, 1, ids);
    expect(all(bot)[0]).toEqual({
      "skills/brew/SKILL.md": "# brew\n",
      "skills/tea/SKILL.md": "# tea\n",
    });
    expect(skillsOf(bot).sort()).toEqual(["brew", "tea"]);
  });

  it.each<[string, Files | undefined]>([
    ["a new skill", undefined],
    ["the rest of a skill", HALF],
  ])("#2112: gets nothing of %s, whichever step it is swapped after", (_what, had) => {
    let steps = -1;
    for (let swapped = true; swapped;) {
      const bot = botWith(had);
      const ids = idsOf(bot);
      const own = join(bot, "..", "own");
      let left = ++steps;
      let found: All = [{}, []];
      swapped = false;
      // A copy, so all that the import made so far is in it by the same names.
      disk.after = () => {
        if (left-- > 0) return;
        disk.after = undefined;
        swapped = true;
        renameSync(bot, own);
        cpSync(own, bot, { recursive: true });
        found = all(bot);
      };
      disk.after();
      try {
        const skill = newSkill(bot, "brew", ids);
        for (const [name, text] of Object.entries(WHOLE))
          skill.add(name.split("/"), Buffer.from(text));
        skill.place();
      } catch (error) {
        expect(error).toMatchObject({ code: "invalid" });
      }
      try {
        tidyImported(bot, 1, ids);
      } catch (error) {
        expect(error).toMatchObject({ code: expect.stringMatching(/invalid|not-found/) });
      }
      disk.after = undefined;
      if (swapped) {
        const isAside = found[1].some((name) => /[/\\]\.import-old-/.test(name));
        const right = isAside ? [found, putBack(found)] : [found];
        expect(right, `after step ${steps}`).toContainEqual(all(bot));
      } else expect(brewOf(bot)).toEqual(WHOLE);
    }
    expect(steps).toBeGreaterThan(7);
  });

  it.each<[string, Files | undefined]>([
    ["a new skill", undefined],
    ["the rest of a skill", HALF],
  ])(
    "#2112: with another folder in its place after any look or step, that one keeps all it has, for %s",
    (_what, had) => {
      const theirs = { "SKILL.md": "# Another brew\n", "own.md": "Theirs.\n" };
      let steps = -1;
      for (let swapped = true; swapped;) {
        const bot = botWith(had);
        const other = botWith(theirs);
        const [ids, found] = [idsOf(bot), all(other)];
        const own = join(bot, "..", "own");
        let left = ++steps;
        swapped = false;
        disk.step = () => {
          if (left-- > 0) return;
          disk.step = undefined;
          swapped = true;
          renameSync(bot, own);
          renameSync(other, bot);
        };
        let said: string | undefined;
        try {
          const skill = newSkill(bot, "brew", ids);
          for (const [name, text] of Object.entries(WHOLE))
            skill.add(name.split("/"), Buffer.from(text));
          said = skill.place();
        } catch {
          // The folder isn't the bot's, or what was built isn't in it.
        }
        disk.step = undefined;
        const at = `after step ${steps}`;
        // Only its own is said to be there already.
        if (said !== undefined) expect(said, at).toBe("placed");
        if (!swapped) {
          expect(said).toBe("placed");
          continue;
        }
        tidyImported(bot, 1, idsOf(bot));
        expect(all(bot), at).toEqual(found);
        // The bot's own has the old skill or the new one, whole.
        tidyImported(own, 1, ids);
        expect([had ?? {}, WHOLE], at).toContainEqual(
          skillsOf(own).includes("brew") ? brewOf(own) : {},
        );
        expect(
          skillsOf(own).filter((name) => name !== "brew"),
          at,
        ).toEqual([]);
      }
      expect(steps).toBeGreaterThan(had === undefined ? 30 : 100);
    },
  );

  it("#2112: a skill that came to the old one's place right before the move goes back there", () => {
    const bot = botWith(HALF);
    const skill = build(bot, WHOLE);
    const brew = join(bot, "skills/brew");
    // The same files, so only the folder itself tells them apart.
    const theirs = join(botWith(HALF), "skills/brew");
    const { ino } = statSync(theirs);
    disk.before = (what, path) => {
      if (what !== "renameSync" || path !== brew) return;
      disk.before = undefined;
      renameSync(brew, join(bot, "../aside"));
      renameSync(theirs, brew);
    };
    expect(skill.place()).toBe("kept");
    expect(disk.before).toBeUndefined();
    tidyImported(bot, 1, idsOf(bot));
    expect(skillsOf(bot)).toEqual(["brew"]);
    expect(statSync(brew).ino).toBe(ino);
    expect(brewOf(bot)).toEqual(HALF);
  });

  it.each(["the bot's own folder", "another folder that came to its path"])(
    "#2112: a skill moved by mistake is kept in the archive when its place in %s is taken by then",
    (where) => {
      const bot = botWith(HALF);
      const ids = idsOf(bot);
      const skill = build(bot, WHOLE);
      const brew = join(bot, "skills/brew");
      const mine = { "SKILL.md": "# Another brew\n", "own.md": "Mine.\n" };
      const later = { "SKILL.md": "# A later brew\n" };
      const other = botWith(mine);
      const isOwn = where === "the bot's own folder";
      disk.before = (what, path) => {
        if (what !== "renameSync" || path !== brew) return;
        disk.before = undefined;
        if (isOwn) {
          renameSync(brew, join(bot, "../aside"));
          renameSync(join(other, "skills/brew"), brew);
        } else {
          renameSync(bot, join(bot, "../own"));
          renameSync(other, bot);
        }
        disk.after = () => {
          disk.after = undefined;
          for (const [name, text] of Object.entries(later)) write(join(brew, name), text);
        };
      };
      if (isOwn) expect(skill.place()).toBe("kept");
      else expect(() => skill.place()).toThrow("a folder changed while it was in use");
      expect(disk.after).toBeUndefined();
      // No start tidies up in another's folder, so nothing of the import's is left there.
      if (!isOwn) expect(skillsOf(bot)).toEqual(["brew"]);
      for (const time of [1, 2]) tidyImported(bot, time, idsOf(bot));
      expect(skillsOf(bot)).toEqual(["brew"]);
      expect(brewOf(bot)).toEqual(later);
      const kept = readdirSync(join(bot, "archive/skills"));
      expect(kept).toEqual([expect.stringMatching(/^brew-\d+$/)]);
      expect(filesIn(join(bot, "archive/skills", kept[0]!))).toEqual(mine);
      if (isOwn) return;
      const own = join(bot, "../own");
      tidyImported(own, 1, ids);
      expect(skillsOf(own)).toEqual(["brew"]);
      expect(brewOf(own)).toEqual(HALF);
    },
  );

  it.each<[why: string, isTaken: boolean, isRefused: boolean]>([
    ["the system refuses to move it back", false, true],
    ["its place is taken and the system refuses to move it", true, true],
    ["its place is taken and the archive is a file", true, false],
  ])(
    "#2112: another folder's skill, moved as that folder came to the bot's path, is kept when %s",
    (_why, isTaken, isRefused) => {
      const bot = botWith(HALF);
      const ids = idsOf(bot);
      const skill = build(bot, WHOLE);
      const brew = join(bot, "skills/brew");
      const mine = { "SKILL.md": "# Another brew\n", "own.md": "Mine.\n" };
      const later = { "SKILL.md": "# A later brew\n" };
      const other = botWith(mine);
      if (!isRefused) write(join(other, "archive"), "A file.\n");
      disk.before = (what, path) => {
        if (what !== "renameSync") return;
        if (path.includes(".import-old-")) throw held();
        if (path !== brew) return;
        if (!isRefused) disk.before = undefined;
        renameSync(bot, join(bot, "../own"));
        renameSync(other, bot);
        if (!isTaken) return;
        disk.after = () => {
          disk.after = undefined;
          write(join(brew, "SKILL.md"), later["SKILL.md"]);
        };
      };
      expect(() => skill.place()).toThrow();
      expect(disk.after).toBeUndefined();
      // As long as it can't go, no tidy removes it.
      for (const time of [1, 2]) {
        expect(() => tidyImported(bot, time, idsOf(bot))).toThrow();
        expect(skillsOf(bot).map((name) => filesIn(join(bot, "skills", name)))).toContainEqual(
          mine,
        );
      }
      disk.before = undefined;
      if (!isRefused) unlinkSync(join(bot, "archive"));
      for (const time of [3, 4]) tidyImported(bot, time, idsOf(bot));
      expect(skillsOf(bot)).toEqual(["brew"]);
      expect(brewOf(bot)).toEqual(isTaken ? later : mine);
      if (isTaken) expect(filesIn(join(bot, "archive/skills/brew-3"))).toEqual(mine);
      const own = join(bot, "../own");
      tidyImported(own, 1, ids);
      expect(brewOf(own)).toEqual(HALF);
    },
  );

  it("#2112: a start tidies up in the bot's own folder, and touches nothing in another's", () => {
    for (const createdAt of [0, 5]) {
      const root = tempDir("bots-");
      createBot(root, { id: "bot-1", name: "Bot", job: "", agent: "codex", at: createdAt });
      const skills = join(root, "bot-1", "skills");
      const rest = ".import-new-brew.0f8fad5b-d9cb-469f-a165-70867728950e.tmp";
      write(join(skills, rest, "SKILL.md"), "# Not whole\n");
      // The record's bot-1 was made at 0.
      tidyImports(testRecord(recordPath()), root, 1);
      expect(readdirSync(skills).includes(rest)).toBe(createdAt !== 0);
    }
  });
});

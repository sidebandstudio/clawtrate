// A skill an import puts in a bot on a real Windows disk, where a folder is moved into its place, a
// name has no capitals of its own, and a program may hold a file open.
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { seeFolder } from "../src/bots/files.ts";
import { newSkill, tidyImported } from "../src/import/place-skill.ts";

function botWith(files: Record<string, string>) {
  const bot = join(tempDir("place-skill-"), "bot");
  const brew = join(bot, "skills", "brew");
  mkdirSync(join(bot, "skills"), { recursive: true });
  if (Object.keys(files).length > 0) mkdirSync(join(brew, "docs"), { recursive: true });
  for (const [name, text] of Object.entries(files)) writeFileSync(join(brew, name), text);
  return { bot, brew };
}

const idsOf = (bot: string) => seeFolder(bot)!.whole!;

function build(bot: string) {
  const skill = newSkill(bot, "brew", idsOf(bot));
  expect(skill.add(["SKILL.md"], Buffer.from("# Brew\n"))).toBe("added");
  expect(skill.add(["docs", "a.md"], Buffer.from("Grind.\n"))).toBe("added");
  return skill;
}

describe.runIf(process.platform === "win32")("a skill the import puts in a bot on Windows", () => {
  it("#2112: is put in an empty place, and takes the one of a skill not finished", () => {
    for (const had of [{}, { "SKILL.md": "# Brew\n" }]) {
      const { bot, brew } = botWith(had);
      const skill = build(bot);
      expect(skill.place()).toBe("placed");
      tidyImported(bot, 1, idsOf(bot));
      expect(readdirSync(join(bot, "skills"))).toEqual(["brew"]);
      expect(readFileSync(join(brew, "docs", "a.md"), "utf8")).toBe("Grind.\n");
    }
  });

  it("#2112: leaves one that differs as it is", () => {
    const { bot, brew } = botWith({ "SKILL.md": "# Mine\n" });
    const skill = build(bot);
    expect(skill.place()).toBe("kept");
    tidyImported(bot, 1, idsOf(bot));
    expect(readdirSync(join(bot, "skills"))).toEqual(["brew"]);
    expect(readFileSync(join(brew, "SKILL.md"), "utf8")).toBe("# Mine\n");
  });

  it("#2112: names a file whose name differs from another's only in capitals", () => {
    const { bot } = botWith({});
    const skill = build(bot);
    expect(skill.add(["skill.md"], Buffer.from("# Another\n"))).toBe("taken");
    expect(skill.add(["DOCS", "A.md"], Buffer.from("Another.\n"))).toBe("taken");
    expect(skill.add(["con.md"], Buffer.from("No device.\n"))).toBe("unfit");
    tidyImported(bot, 1, idsOf(bot));
    expect(readdirSync(join(bot, "skills"))).toEqual([]);
  });

  it("#2112: loses nothing while a program holds a file of the old one open", () => {
    const { bot, brew } = botWith({ "SKILL.md": "# Brew\n" });
    const skill = build(bot);
    const held = openSync(join(brew, "SKILL.md"), "r");
    try {
      // Windows may refuse to move the folder now; either way one of the two is whole.
      try {
        skill.place();
      } catch (error) {
        expect((error as NodeJS.ErrnoException).syscall).toBe("rename");
      }
      expect(readFileSync(join(brew, "SKILL.md"), "utf8")).toBe("# Brew\n");
    } finally {
      closeSync(held);
    }
    tidyImported(bot, 1, idsOf(bot));
    // Where the move was refused, the old one is still there, and the next try takes its place.
    if (!existsSync(join(brew, "docs", "a.md"))) expect(build(bot).place()).toBe("placed");
    tidyImported(bot, 1, idsOf(bot));
    expect(readdirSync(join(bot, "skills"))).toEqual(["brew"]);
    expect(readFileSync(join(brew, "docs", "a.md"), "utf8")).toBe("Grind.\n");
  });

  it("#2112: puts back every skill that waits, and one with a file held open once it is let go", () => {
    const { bot } = botWith({});
    const skills = join(bot, "skills");
    const aside = Object.entries({ brew: 0, tea: 1 }).map(([name, digit]) => {
      const id = `${digit}f8fad5b-d9cb-469f-a165-70867728950e`;
      const old = join(skills, `.import-old-${name}.${id}.tmp`);
      mkdirSync(old);
      writeFileSync(join(old, "SKILL.md"), `# ${name}\n`);
      mkdirSync(join(skills, `.import-new-${name}.${id}.tmp`));
      return old;
    });
    const held = openSync(join(aside[0]!, "SKILL.md"), "r");
    try {
      // Windows may refuse to move that folder now.
      try {
        tidyImported(bot, 1, idsOf(bot));
      } catch (error) {
        expect((error as NodeJS.ErrnoException).syscall).toBe("rename");
        expect(readFileSync(join(aside[0]!, "SKILL.md"), "utf8")).toBe("# brew\n");
      }
      expect(readFileSync(join(skills, "tea", "SKILL.md"), "utf8")).toBe("# tea\n");
    } finally {
      closeSync(held);
    }
    tidyImported(bot, 1, idsOf(bot));
    expect(readdirSync(skills).sort()).toEqual(["brew", "tea"]);
    expect(readFileSync(join(skills, "brew", "SKILL.md"), "utf8")).toBe("# brew\n");
  });
});

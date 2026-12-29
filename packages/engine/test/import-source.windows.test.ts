// What the import reads from another product's home, on a real Windows disk: the folders and files
// it copies are the ones it listed. A junction needs no right to make, so it stands for every link.
// Elsewhere these cases are skipped; import-skill-files.test.ts checks the same rules there.
import { linkSync, mkdirSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import type * as Files from "node:fs/promises";
import { join } from "node:path";
import { readOpenClawHome } from "@clawtrate/import";
import { describe, expect, it, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { readSource, skillFiles } from "../src/import/source.ts";

const MAX = 1024 * 1024;

// Runs between the check of a file's folders and its open.
const beforeOpen = vi.hoisted(() => ({ act: undefined as (() => void) | undefined }));
vi.mock("node:fs/promises", async (importOriginal) => {
  const original = await importOriginal<typeof Files>();
  return {
    ...original,
    open(...args: Parameters<typeof original.open>) {
      const act = beforeOpen.act;
      beforeOpen.act = undefined;
      act?.();
      return original.open(...args);
    },
  };
});

/** An OpenClaw home with one bot, its skill and a note, as the import's reader gives it. */
function madeUpHome() {
  const root = tempDir("import-source-");
  const dir = join(root, ".openclaw");
  const workspace = join(dir, "workspace");
  const skill = join(workspace, "skills", "brew");
  mkdirSync(join(skill, "docs"), { recursive: true });
  mkdirSync(join(workspace, "memory"));
  writeFileSync(join(dir, "openclaw.json"), "{}");
  writeFileSync(join(skill, "SKILL.md"), "---\nname: brew\ndescription: Makes coffee\n---\n");
  writeFileSync(join(skill, "docs", "notes.md"), "Grind.\n");
  writeFileSync(join(workspace, "memory", "garden.md"), "Tomatoes.\n");
  const elsewhere = join(root, "elsewhere");
  mkdirSync(join(elsewhere, "docs"), { recursive: true });
  for (const name of ["SKILL.md", "docs/notes.md", "notes.md", "garden.md"])
    writeFileSync(join(elsewhere, name), "Not this one.\n");
  const bot = readOpenClawHome(dir, { home: root }).bots[0]!;
  const found = bot.skills.find((each) => each.name === "brew")!;
  return { workspace, skill, elsewhere, bot, seen: { path: found.dir, id: found.id } };
}

/** Moves the folder at `path` away and puts a junction to `target` in its place. */
function replaceWithJunction(path: string, target: string): void {
  renameSync(path, `${path}-before`);
  symlinkSync(target, path, "junction");
}

const never = (code: string, where: string) => {
  throw new Error(`Left behind: ${code} ${where}`);
};

describe.runIf(process.platform === "win32")("what the import copies on a Windows disk", () => {
  it("#2112: a skill's files are read whole when nothing changed", async () => {
    const { seen } = madeUpHome();
    const files = skillFiles(seen, never);
    expect(files.map((file) => file.parts)).toEqual([["SKILL.md"], ["docs", "notes.md"]]);
    const notes = files[1]!;
    expect(await readSource(notes.path, MAX, notes.id, notes.folders)).toEqual(
      Buffer.from("Grind.\n"),
    );
  });

  it("#2112: a skill's folder with a junction in its place is not listed", () => {
    const { seen, skill, elsewhere } = madeUpHome();
    replaceWithJunction(skill, elsewhere);
    expect(() => skillFiles(seen, never)).toThrow("changed while it was listed");
  });

  it("#2112: a junction inside a skill's folder is named and not followed", () => {
    const { seen, skill, elsewhere } = madeUpHome();
    symlinkSync(elsewhere, join(skill, "more"), "junction");
    const left: string[] = [];
    const files = skillFiles(seen, (code, where) => left.push(`${code} ${where}`));
    expect(files).toHaveLength(2);
    expect(left).toEqual([`skillLinks ${join(skill, "more")}`]);
  });

  it("#2112: a file is not read through a junction put in its folder's place just before its open", async () => {
    const { seen, skill, elsewhere } = madeUpHome();
    const notes = skillFiles(seen, never)[1]!;
    beforeOpen.act = () => replaceWithJunction(join(skill, "docs"), join(elsewhere, "docs"));
    expect(await readSource(notes.path, MAX, notes.id, notes.folders)).toBe("changed");
  });

  it("#2112: a bot's own file is not read through a junction put in its folder's place", async () => {
    const { workspace, elsewhere, bot } = madeUpHome();
    const file = bot.files.find((each) => each.path.endsWith("garden.md"))!;
    expect(await readSource(file.path, MAX, file.id)).toEqual(Buffer.from("Tomatoes.\n"));
    beforeOpen.act = () => replaceWithJunction(join(workspace, "memory"), elsewhere);
    expect(await readSource(file.path, MAX, file.id)).toBe("changed");
  });

  it("#2112: a skill's file is not read through a junction in the place of the folder all skills are in", async () => {
    const { workspace, seen, elsewhere } = madeUpHome();
    const notes = skillFiles(seen, never)[1]!;
    const other = join(elsewhere, "brew", "docs");
    mkdirSync(other, { recursive: true });
    writeFileSync(join(other, "notes.md"), "Not this one.\n");
    beforeOpen.act = () => replaceWithJunction(join(workspace, "skills"), elsewhere);
    expect(await readSource(notes.path, MAX, notes.id, notes.folders)).toBe("changed");
    expect(() => skillFiles(seen, never)).toThrow("changed while it was listed");
  });

  // Such a link needs a right to make, which CI's Windows machine has.
  it("#2112: a link put in a file's place just before its open is not followed", async () => {
    const { seen, elsewhere, bot } = madeUpHome();
    const notes = skillFiles(seen, never)[1]!;
    const garden = bot.files.find((each) => each.path.endsWith("garden.md"))!;
    for (const { path, id } of [notes, garden]) {
      beforeOpen.act = () => {
        renameSync(path, `${path}-before`);
        symlinkSync(join(elsewhere, "notes.md"), path, "file");
      };
      expect(await readSource(path, MAX, id)).toBe("not-plain");
    }
  });

  it("#2112: another file in a listed file's place, or one with a second name, is not read", async () => {
    const { workspace, bot } = madeUpHome();
    const file = bot.files.find((each) => each.path.endsWith("garden.md"))!;
    linkSync(file.path, join(workspace, "second.md"));
    expect(await readSource(file.path, MAX, file.id)).toBe("not-plain");
    renameSync(file.path, `${file.path}-before`);
    writeFileSync(file.path, "Not this one.\n");
    expect(await readSource(file.path, MAX, file.id)).toBe("changed");
  });
});

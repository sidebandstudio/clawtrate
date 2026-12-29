// The guard that keeps the unit tests from the person's own instruction files (`test/own-folders.ts`).
// All of it runs on every system, and the Windows job runs it by this file's name: only there has a
// folder a short name.
import { execFileSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { afterAll, expect, it, onTestFinished } from "vitest";
import { keepBelow, looksMessage } from "../../../../test/own-folders.ts";
import { tempDir } from "../../../../test/temp-dir.ts";
import { heldFolder, isFolderSkill } from "../../src/claude/plain.ts";
import { claude, put } from "./harness.ts";

afterAll(() => claude.remove());

const STAND_IN = "stand-in words of a person's own";

/** A stand-in for a person's home, with files of theirs, and a bot's folder in a folder below it. */
function below() {
  const home = join(tempDir("own-folders-"), "A person with a long name");
  const temp = join(home, "temp");
  const folder = join(temp, "bots", "ada");
  mkdirSync(folder, { recursive: true });
  put(home, {
    "CLAUDE.md": STAND_IN,
    [join(".claude", "CLAUDE.md")]: STAND_IN,
    [join(".claude", "skills", "mine", "SKILL.md")]: STAND_IN,
  });
  const settings = join(".claude", "settings.json");
  put(folder, { "CLAUDE.md": "Be brief.", [settings]: '{"env":{}}' });
  // The search ends above the stand-in, and not at it.
  return { home, temp, folder, env: { HOME: tmpdir(), USERPROFILE: tmpdir() } };
}

it("#6935: a test finds no instruction file above its temporary folder, and is told of the look", async () => {
  const { home, temp, folder, env } = below();
  // Without the guard for this folder the search finds them, as it should for a person.
  expect((await heldFolder(folder, env)).instructions).toContain(STAND_IN);
  expect(await isFolderSkill(folder, env, "mine")).toBe(true);

  const { looks, restore } = keepBelow(temp);
  onTestFinished(restore);
  const { instructions } = await heldFolder(folder, env);
  expect(instructions).toContain("Be brief.");
  expect(instructions).not.toContain(STAND_IN);
  expect(await isFolderSkill(folder, env, "mine")).toBe(false);
  // The search reads them where the folder leads, not as its temporary folder is spelled.
  const theirs = realpathSync.native(home);
  expect(looks).toEqual(
    expect.arrayContaining([
      join(theirs, "CLAUDE.md"),
      join(theirs, ".claude", "CLAUDE.md"),
      join(theirs, ".claude", "skills", "mine", "SKILL.md"),
    ]),
  );
  const said = looksMessage(looks);
  expect(said).toContain("looked for instruction files above its temporary folder");
  expect(said).toContain(join(theirs, "CLAUDE.md"));
  expect(said).not.toContain(STAND_IN);
});

it("#6935: a search that ends at a home in the temporary folder is no look above it", async () => {
  const { home, temp, folder } = below();
  const { looks, restore } = keepBelow(temp);
  onTestFinished(restore);
  const setup = await heldFolder(folder, { HOME: temp, USERPROFILE: temp });
  expect(setup.instructions).toContain("Be brief.");
  expect(looks).toEqual([]);
  // One beside the temporary folder isn't above it.
  expect(await isFolderSkill(join(home, "other"), { HOME: home, USERPROFILE: home }, "a")).toBe(
    false,
  );
  expect(looks).toEqual([]);
});

/** The same folder spelled as the search never spells it: by its short name, or in capitals. */
function otherSpelling(folder: string): string {
  if (process.platform === "win32") {
    const script =
      "(New-Object -ComObject Scripting.FileSystemObject).GetFolder($env:OWN_FOLDER).ShortPath";
    const env = { ...process.env, OWN_FOLDER: folder };
    const given = ["-NoProfile", "-NonInteractive", "-Command", script];
    return execFileSync("powershell.exe", given, { env, encoding: "utf8" }).trim();
  }
  const capitals = join(dirname(folder), basename(folder).toUpperCase());
  // On a disk that tells capitals apart there is one spelling only.
  return existsSync(capitals) ? capitals : folder;
}

it("#6935: a temporary folder named by its short name, or in capitals, is guarded the same", async () => {
  const { home, folder, env } = below();
  const spelled = otherSpelling(home);
  if (process.platform === "win32") expect(basename(spelled)).toMatch(/~\d/u);
  const { looks, restore } = keepBelow(join(spelled, "temp"));
  onTestFinished(restore);
  for (const from of [folder, join(spelled, "temp", "bots", "ada")]) {
    const { instructions } = await heldFolder(from, env);
    expect(instructions).toContain("Be brief.");
    expect(instructions).not.toContain(STAND_IN);
  }
  expect(looks.map((path) => basename(path))).toContain("CLAUDE.md");
});

it("#6935: a look with a call that doesn't wait finds nothing there either", () => {
  const { home, temp, folder } = below();
  const { looks, restore } = keepBelow(temp);
  onTestFinished(restore);
  const theirs = join(home, "CLAUDE.md");
  const missing = expect.objectContaining({ code: "ENOENT" }) as Error;
  expect(existsSync(theirs)).toBe(false);
  expect(lstatSync(theirs, { throwIfNoEntry: false })).toBeUndefined();
  expect(() => statSync(theirs)).toThrow(missing);
  expect(() => readFileSync(theirs, "utf8")).toThrow(missing);
  expect(() => readdirSync(join(home, ".claude"))).toThrow(missing);
  expect(looks).toEqual([theirs, theirs, theirs, theirs, join(home, ".claude")]);
  // Its own are there as ever.
  expect(readFileSync(join(folder, "CLAUDE.md"), "utf8")).toBe("Be brief.");
});

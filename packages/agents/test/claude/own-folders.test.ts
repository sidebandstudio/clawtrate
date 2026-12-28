// The guard that keeps the unit tests from the person's own instruction files (`test/own-folders.ts`).
import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, it, onTestFinished } from "vitest";
import { keepBelow, looksMessage } from "../../../../test/own-folders.ts";
import { tempDir } from "../../../../test/temp-dir.ts";
import { heldFolder, isFolderSkill } from "../../src/claude/plain.ts";
import { claude, put } from "./harness.ts";

afterAll(() => claude.remove());

const STAND_IN = "stand-in words of a person's own";

/** A stand-in for a person's home, with files of theirs, and a bot's folder in a folder below it. */
function below() {
  const home = tempDir("own-folders-");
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
  expect(looks).toEqual(
    expect.arrayContaining([
      join(home, "CLAUDE.md"),
      join(home, ".claude", "CLAUDE.md"),
      join(home, ".claude", "skills", "mine", "SKILL.md"),
    ]),
  );
  const said = looksMessage(looks);
  expect(said).toContain("looked for instruction files above its temporary folder");
  expect(said).toContain(join(home, "CLAUDE.md"));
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

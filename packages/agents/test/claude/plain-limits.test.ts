// How much one look at a bot's folder takes (`src/claude/plain.ts`). Its other cases, which run on
// Windows too, are in `plain.windows.test.ts`: these write thousands of files for a count alone.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { folderLook, heldFolder } from "../../src/claude/plain.ts";
import { FolderSettingsError } from "../../src/index.ts";
import { bot, claude, put } from "./harness.ts";

// Loading the harness makes its stand-in `claude`.
afterAll(() => claude.remove());

const SHARED = ".claude/settings.json";
const without = async (at: { folder: string; env: Record<string, string> }) =>
  heldFolder(at.folder, at.env).then(
    (setup) => setup.without,
    (error: unknown) =>
      error instanceof FolderSettingsError ? error.refusal : { failed: String(error) },
  );

function fill(folder: string, count: number) {
  mkdirSync(folder, { recursive: true });
  for (let i = 0; i < count; i++) writeFileSync(join(folder, String(i)), "");
}

describe("what a bot that asks first works with", () => {
  it("#5080: is looked at whole up to 10,000 entries, and not at all past that", async () => {
    const { folder, env } = bot({
      ".claude/skills/menus/SKILL.md": "---\nname: menus\n---\n\nPlan a menu.\n",
    });
    const at = join(folder, ".claude", "skills", "menus", "parts");
    fill(join(folder, ".claude", "agents"), 4000);
    expect(await folderLook(folder, env)).toBe("set-up");
    expect(await without({ folder, env })).toEqual([]);
    put(at, { a: "" });
    fill(join(folder, ".claude", "agents", "more"), 4000);
    expect(await without({ folder, env })).toEqual([]);
    put(folder, { [SHARED]: '{"env":{}}' });
    expect(await without({ folder, env })).toEqual(["project"]);
    fill(join(folder, ".claude", "agents", "most"), 4000);
    expect(await without({ folder, env })).toBe("unchecked");
  });

  it("#5080: its rules count toward what one look takes", async () => {
    const { folder, env } = bot({ [SHARED]: '{"env":{}}' });
    fill(join(folder, ".claude", "rules", "one"), 5000);
    expect(await without({ folder, env })).toEqual(["project"]);
    fill(join(folder, ".claude", "rules", "two"), 5000);
    expect(await without({ folder, env })).toBe("unchecked");
  });
});

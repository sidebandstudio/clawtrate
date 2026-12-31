// How much one look at a bot's folder takes (`src/claude/plain.ts`). Its other cases, which run on
// Windows too, are in `plain.windows.test.ts`: these write thousands of files for a count alone.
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

describe("what a bot that asks first works with", () => {
  it("#5080: is looked at whole up to 10,000 entries, and not at all past that", async () => {
    const { folder, env } = bot({
      ".claude/skills/menus/SKILL.md": "---\nname: menus\n---\n\nPlan a menu.\n",
    });
    const at = join(folder, ".claude", "skills", "menus", "parts");
    const some = Object.fromEntries(Array.from({ length: 4000 }, (_, n) => [`${n}`, ""]));
    put(join(folder, ".claude", "agents"), some);
    expect(await folderLook(folder, env)).toBe("set-up");
    expect(await without({ folder, env })).toEqual([]);
    put(at, { a: "" });
    put(join(folder, ".claude", "agents", "more"), { ...some });
    expect(await without({ folder, env })).toEqual([]);
    put(folder, { [SHARED]: '{"env":{}}' });
    expect(await without({ folder, env })).toEqual(["project"]);
    put(join(folder, ".claude", "agents", "most"), { ...some });
    expect(await without({ folder, env })).toBe("unchecked");
  });

  it("#5080: its rules count toward what one look takes", async () => {
    const { folder, env } = bot({ [SHARED]: '{"env":{}}' });
    const some = Object.fromEntries(Array.from({ length: 5000 }, (_, n) => [`${n}`, ""]));
    put(join(folder, ".claude", "rules", "one"), some);
    expect(await without({ folder, env })).toEqual(["project"]);
    put(join(folder, ".claude", "rules", "two"), some);
    expect(await without({ folder, env })).toBe("unchecked");
  });
});

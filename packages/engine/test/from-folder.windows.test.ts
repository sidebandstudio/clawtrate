import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { readProjectFolder } from "../src/bots/from-folder.ts";

it.runIf(process.platform === "win32")(
  "#8115: a skills junction on Windows stays out of a project preview",
  async () => {
    const home = realpathSync.native(tempDir("folder-junction-"));
    const project = join(home, "Project");
    const outside = join(home, "Elsewhere");
    mkdirSync(project);
    mkdirSync(join(outside, "private"), { recursive: true });
    writeFileSync(join(outside, "private", "SKILL.md"), "Private");
    writeFileSync(join(project, "AGENTS.md"), "Check the figures.");
    symlinkSync(outside, join(project, "skills"), "junction");
    const result = await readProjectFolder(project, { home, env: {}, excluded: [] });
    expect(result?.left).toEqual(["skills is a link, so it was left out."]);
    expect(result?.instructions).toBe("Check the figures.\n\nThe project is in " + project + ".");
  },
);

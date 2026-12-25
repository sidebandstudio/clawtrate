import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  linkSync,
  mkdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join, win32 } from "node:path";
import { describe, expect, it } from "vitest";
import { findClaude } from "../src/claude/launch.ts";
import { tempDir } from "../../../test/temp-dir.ts";
import { npmGlobal, pnpm11Global, UNINSTALLED } from "./windows-installs.ts";

// On this computer's own disk: installs made as npm and pnpm lay them out, with a copy of Node in
// the program's place, since a stand-in has to be a real Windows program to start. Only Windows.
describe.runIf(process.platform === "win32")("#2108: on Windows' own disk", () => {
  /** A copy of this Node at `path`: a second name for it where the disk allows, else a copy. */
  const standIn = (path: string) => {
    mkdirSync(win32.dirname(path), { recursive: true });
    try {
      linkSync(process.execPath, path);
    } catch {
      copyFileSync(process.execPath, path);
    }
  };
  const ARGS = ["a & b", "100%PATH%", "^caret^", 'say "hi"', "ユーザー", "trailing\\"];

  it("#2108: finds npm's install under a profile with spaces, &, %, ^ and non-Latin letters, and starts the program itself with every argument intact", async () => {
    const profile = join(tempDir("windows-find-"), "Zoë & Ünal 100% ^ユーザー");
    const npm = npmGlobal(profile);
    mkdirSync(npm.folder, { recursive: true });
    writeFileSync(`${npm.folder}\\claude.cmd`, npm.files[`${npm.folder}\\claude.cmd`]!);
    standIn(npm.program);
    const found = await findClaude({ Path: `C:\\Windows\\System32;${npm.folder}` });
    expect(found).toBe(realpathSync.native(npm.program));
    // Started as the SDK starts it: the program itself, with no shell.
    const started = spawnSync(
      found,
      ["-e", "process.stdout.write(JSON.stringify(process.argv.slice(1)))", ...ARGS],
      { shell: false, encoding: "utf8", windowsHide: true },
    );
    expect(started.error).toBeUndefined();
    expect(JSON.parse(started.stdout)).toEqual(ARGS);
  });

  it("#2108: finds pnpm 11's install through its junctions, in its store", async () => {
    const profile = join(tempDir("windows-find-"), "Zoë & Ünal");
    const pnpm = pnpm11Global(profile);
    mkdirSync(pnpm.folder, { recursive: true });
    writeFileSync(`${pnpm.folder}\\claude.cmd`, pnpm.files[`${pnpm.folder}\\claude.cmd`]!);
    standIn(pnpm.program);
    for (const [from, to] of Object.entries(pnpm.links)) {
      mkdirSync(win32.dirname(from), { recursive: true });
      symlinkSync(to, from, "junction");
    }
    const found = await findClaude({ Path: pnpm.folder });
    expect(found).toBe(realpathSync.native(pnpm.program));
  });

  it("#2108: refuses npm's install whose install script never put the program in place", async () => {
    const npm = npmGlobal(join(tempDir("windows-find-"), "sam"));
    mkdirSync(win32.dirname(npm.program), { recursive: true });
    writeFileSync(`${npm.folder}\\claude.cmd`, npm.files[`${npm.folder}\\claude.cmd`]!);
    writeFileSync(npm.program, UNINSTALLED);
    await expect(findClaude({ Path: npm.folder })).rejects.toThrow("Claude Code is not installed");
    // The setup is sound: with the program in place, it is found.
    rmSync(npm.program);
    standIn(npm.program);
    expect(await findClaude({ Path: npm.folder })).toBe(realpathSync.native(npm.program));
  });
});

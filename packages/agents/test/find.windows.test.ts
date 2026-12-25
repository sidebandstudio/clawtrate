// Finding Claude Code and Codex on Windows' own disk (#2108): installs made there as npm and pnpm
// lay them out, with a copy of Node in each program's place, since a stand-in has to be a real
// Windows program to start. Every case runs on Windows, and none anywhere else.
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
import {
  codexProgramLaunch,
  codexToStart,
  findCodex,
  findCodexProgram,
  THIS_CODEX_HOST,
} from "../src/codex/launch.ts";
import { ProgramNotFoundError } from "../src/find.ts";
import { tempDir } from "../../../test/temp-dir.ts";
import {
  npmCodex,
  npmGlobal,
  pnpm11Codex,
  pnpm11Global,
  PROGRAM,
  UNINSTALLED,
} from "./windows-installs.ts";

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
  /** Each made-up file of `files` written to the disk, with a stand-in for each program. */
  const write = (files: Record<string, string | Uint8Array>) => {
    for (const [path, content] of Object.entries(files)) {
      if (content === PROGRAM) standIn(path);
      else {
        mkdirSync(win32.dirname(path), { recursive: true });
        writeFileSync(path, content);
      }
    }
  };
  /** Codex's look on this computer, as an x64 one. */
  const host = { ...THIS_CODEX_HOST, arch: "x64" };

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

  it("#2108: Codex from npm under a profile with spaces, &, %, ^ and non-Latin letters is started itself, every argument intact, with its launcher's environment", async () => {
    const profile = join(tempDir("windows-find-"), "Zoë & Ünal 100% ^ユーザー");
    const npm = npmCodex(profile);
    write(npm.files);
    // The one PATH, however this computer spells its own.
    const env = Object.fromEntries(
      Object.entries(process.env).filter(([name]) => !/^path$/i.test(name)),
    ) as Record<string, string>;
    env.Path = `C:\\Windows\\System32;${npm.folder}`;
    const found = (await findCodexProgram(env, undefined, host))!;
    expect(found.path).toBe(realpathSync.native(npm.program));
    const script =
      "process.stdout.write(JSON.stringify([process.argv.slice(1), process.env.CODEX_MANAGED_PACKAGE_ROOT, process.env.CODEX_MANAGED_BY_NPM]))";
    const launch = codexProgramLaunch(found, ["-e", script, ...ARGS], { env, cwd: profile });
    const started = spawnSync(launch.command, [...launch.args], {
      cwd: launch.cwd,
      env: launch.env,
      shell: false,
      encoding: "utf8",
      windowsHide: true,
    });
    expect(started.error).toBeUndefined();
    expect(JSON.parse(started.stdout)).toEqual([ARGS, realpathSync.native(npm.root), "1"]);
  });

  it("#2108: Codex from pnpm 11 is found through its junctions, in its store", async () => {
    const pnpm = pnpm11Codex(join(tempDir("windows-find-"), "Zoë & Ünal"));
    write(pnpm.files);
    for (const [from, to] of Object.entries(pnpm.links)) {
      mkdirSync(win32.dirname(from), { recursive: true });
      symlinkSync(to, from, "junction");
    }
    const found = await findCodexProgram({ Path: pnpm.folder }, undefined, host);
    expect(found).toEqual({
      path: realpathSync.native(pnpm.program),
      managed: { root: realpathSync.native(pnpm.root), by: "pnpm" },
    });
  });

  it("#2108: a codex.exe in a bot's folder is never found or started, by a relative PATH folder or by name", async () => {
    const bot = join(tempDir("windows-find-"), "bot");
    standIn(join(bot, "codex.exe"));
    standIn(join(bot, "bin", "codex.exe"));
    const env = { Path: ".;bin" };
    expect(await findCodex(env, undefined, host)).toBeUndefined();
    await expect(codexToStart(env, undefined, host)).rejects.toThrow(ProgramNotFoundError);
    // The setup is sound: the same program, named in full, is found.
    expect(await findCodex({ Path: join(bot, "bin") }, undefined, host)).toBe(
      join(bot, "bin", "codex.exe"),
    );
  });
});

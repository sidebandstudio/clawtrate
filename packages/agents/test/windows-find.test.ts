// Finding Claude Code and Codex on Windows when npm or pnpm installed them (#2108). The cases pass
// the platform in and look at made-up files, so they run on any system and nothing is ever run.
// The same installs on a Windows disk are checked in find.windows.test.ts.
import { spawnSync } from "node:child_process";
import { open } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { writeFileSync } from "node:fs";
import { join, win32 } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { AgentLook } from "../src/adapter.ts";
import { acpFileOnWindows, findAcpProgram } from "../src/acp/launch.ts";
import { OPENCODE } from "../src/acp/opencode.ts";
import { ClaudeAdapter } from "../src/claude/adapter.ts";
import { findClaude } from "../src/claude/launch.ts";
import { CodexAdapter } from "../src/codex/adapter.ts";
import {
  CODEX_NOT_INSTALLED,
  CODEX_SIGN_IN,
  codexAskCall,
  type CodexHost,
  codexLaunch,
  codexNameCall,
  codexProgramLaunch,
  codexStartEnv,
  codexToolServerList,
  codexToolServerSettings,
  codexToStart,
  findCodex,
  findCodexProgram,
  imageLaunch,
} from "../src/codex/launch.ts";
import {
  LAUNCHER_MAX_BYTES,
  ProgramNotFoundError,
  THESE_FILES,
  type WindowsFiles,
} from "../src/find.ts";
import { tempDir } from "../../../test/temp-dir.ts";
import {
  PROGRAM,
  UNINSTALLED,
  npmLauncher,
  pnpmLauncher,
  PACKAGE,
  PROGRAM_IN_PACKAGE,
  npmGlobal,
  pnpm11Global,
  pnpm10Global,
  npmScriptLauncher,
  npm12ScriptLauncher,
  pnpmScriptLauncher,
  CODEX_PACKAGE,
  CODEX_SCRIPT,
  X64_PROGRAM,
  ARM64_PROGRAM,
  npmCodex,
  pnpm11Codex,
  pnpm10Codex,
} from "./windows-installs.ts";
import { ManualClock } from "./acp/scripted.ts";

/**
 * Made-up files on a made-up Windows computer. A name matches in any case, and the file system
 * gives it as written here. Each of `links`, a junction or a link from its path to its target's, is
 * followed as Windows follows one. `asked` keeps every path a look gave, in order, and `heads` each
 * file read with how much of it was asked for.
 */
function madeUp(
  files: Readonly<Record<string, string | Uint8Array>>,
  links: Readonly<Record<string, string>> = {},
): WindowsFiles & { readonly asked: string[]; readonly heads: [string, number][] } {
  const asked: string[] = [];
  const heads: [string, number][] = [];
  const key = (path: string) => path.toLowerCase();
  const named = new Map<string, string>();
  for (const file of Object.keys(files)) {
    for (let at = file; !named.has(key(at)); at = win32.dirname(at)) named.set(key(at), at);
  }
  const real = (path: string): string | undefined => {
    if (!/^[A-Za-z]:\\/u.test(path)) return undefined;
    let at = win32.normalize(path);
    for (let hops = 0; hops < 8; hops += 1) {
      const from = Object.keys(links).find(
        (link) => key(at) === key(link) || key(at).startsWith(`${key(link)}\\`),
      );
      if (from === undefined) break;
      at = links[from]! + at.slice(from.length);
    }
    return named.get(key(at));
  };
  const file = (path: string) => {
    const found = real(path);
    return found !== undefined && Object.hasOwn(files, found) ? files[found]! : undefined;
  };
  return {
    asked,
    heads,
    isFile: async (path) => {
      asked.push(path);
      return file(path) !== undefined;
    },
    real: async (path) => {
      asked.push(path);
      return real(path);
    },
    head: async (path, length) => {
      asked.push(path);
      heads.push([path, length]);
      const found = file(path);
      if (found === undefined) return undefined;
      const bytes = typeof found === "string" ? Buffer.from(found, "utf8") : found;
      return bytes.subarray(0, length);
    },
  };
}

const PROFILES = [
  ["a plain profile", "C:\\Users\\sam"],
  ["spaces, &, %, ^ and non-Latin letters", "C:\\Users\\Zoë & Ünal 100% ^ユーザー"],
] as const;

const look = (path: string, files: WindowsFiles) =>
  findClaude({ Path: path }, undefined, "win32", files);

describe("#2108: Claude Code installed with npm or pnpm on Windows", () => {
  it.each(PROFILES)(
    "#2108: is found through npm's global launcher, as the program in its package, for %s",
    async (_, profile) => {
      const npm = npmGlobal(profile);
      const files = madeUp(npm.files);
      expect(await look(npm.folder, files)).toBe(npm.program);
      // The launcher is never what is started.
      expect(npm.program.endsWith(".exe")).toBe(true);
    },
  );

  it.each(PROFILES)(
    "#2108: is found through pnpm 11's global launcher, in pnpm's store, for %s",
    async (_, profile) => {
      const pnpm = pnpm11Global(profile);
      expect(await look(pnpm.folder, madeUp(pnpm.files, pnpm.links))).toBe(pnpm.program);
    },
  );

  it("#2108: is found through pnpm 10's global launcher, which sets NODE_PATH", async () => {
    const pnpm = pnpm10Global("C:\\Users\\sam");
    expect(await look(pnpm.folder, madeUp(pnpm.files, pnpm.links))).toBe(pnpm.program);
  });

  it("#2108: is found when npm's own folder is reached through a junction, as nvm-windows sets it up", async () => {
    const npm = npmGlobal("C:\\Users\\sam");
    const files = madeUp(npm.files, { "C:\\nvm4w\\nodejs": npm.folder });
    expect(await look("C:\\nvm4w\\nodejs", files)).toBe(npm.program);
  });

  it("#2108: takes a PATH folder written in quotes", async () => {
    const npm = npmGlobal("C:\\Users\\Zoë & Ünal");
    expect(await look(`"${npm.folder}"`, madeUp(npm.files))).toBe(npm.program);
  });

  it("#2108: goes by the PATH's order, a claude.exe and a launcher alike", async () => {
    const npm = npmGlobal("C:\\Users\\sam");
    const native = "C:\\Users\\sam\\.local\\bin\\claude.exe";
    const files = madeUp({ ...npm.files, [native]: PROGRAM });
    expect(await look(`${npm.folder};C:\\Users\\sam\\.local\\bin`, files)).toBe(npm.program);
    expect(await look(`C:\\Users\\sam\\.local\\bin;${npm.folder}`, files)).toBe(native);
    // In one folder, claude.exe comes first, as Windows' own order of extensions has it.
    const both = madeUp({ ...npm.files, [`${npm.folder}\\claude.exe`]: PROGRAM });
    expect(await look(npm.folder, both)).toBe(`${npm.folder}\\claude.exe`);
  });

  it("#2108: is not found, as on main, when there is neither a claude.exe nor a launcher", async () => {
    const npm = npmGlobal("C:\\Users\\sam");
    const { [`${npm.folder}\\claude.cmd`]: _, ...rest } = npm.files;
    await expect(look(npm.folder, madeUp(rest))).rejects.toThrow(
      "Claude Code is not installed: there is no `claude` on the PATH",
    );
  });
});

describe("#2108: a launcher that doesn't lead to Claude Code's own program", () => {
  const npm = npmGlobal("C:\\Users\\sam");
  const launcher = `${npm.folder}\\claude.cmd`;
  const later = pnpm11Global("C:\\Users\\sam");

  /** The look with `changed` over npm's files, first with pnpm's install after it, then alone. */
  async function refused(
    changed: Record<string, string | Uint8Array>,
    links: Record<string, string> = {},
  ) {
    const both = madeUp({ ...npm.files, ...later.files, ...changed }, { ...later.links, ...links });
    expect(await look(`${npm.folder};${later.folder}`, both)).toBe(later.program);
    const alone = madeUp({ ...npm.files, ...changed }, links);
    await expect(look(npm.folder, alone)).rejects.toThrow("Claude Code is not installed");
  }

  it("#2108: the setup is sound: npm's install alone is found", async () => {
    expect(await look(npm.folder, madeUp(npm.files))).toBe(npm.program);
  });

  it("#2108: is passed over when the package's install script never put the program in place", async () => {
    await refused({ [npm.program]: UNINSTALLED });
  });

  it("#2108: is passed over when the program is cut short or empty", async () => {
    await refused({ [npm.program]: PROGRAM.subarray(0, 70) });
    await refused({ [npm.program]: "" });
  });

  it("#2108: is passed over when the launcher leads nowhere", async () => {
    const { [npm.program]: _, ...rest } = npm.files;
    const both = madeUp({ ...rest, ...later.files }, later.links);
    expect(await look(`${npm.folder};${later.folder}`, both)).toBe(later.program);
  });

  it.each([
    ["out of its folder", `..\\..\\Local\\Temp\\${PROGRAM_IN_PACKAGE}`],
    ["into another package", "node_modules\\other\\bin\\claude.exe"],
    ["to a program named otherwise", `${PACKAGE}\\bin\\claude-other.exe`],
    ["to a Node script", `${PACKAGE}\\cli.js`],
    ["to a path with forward slashes", PROGRAM_IN_PACKAGE.replaceAll("\\", "/")],
    ["to a full path", `C:\\Users\\sam\\AppData\\Roaming\\npm\\${PROGRAM_IN_PACKAGE}`],
  ])("#2108: is passed over when it points %s", async (_, target) => {
    const files = { [launcher]: npmLauncher(target) };
    // Each target has a program there to find, so only the rule refuses it.
    const out = /^[A-Za-z]:/u.test(target) ? target : win32.join(npm.folder, target);
    await refused({ ...files, [out]: PROGRAM });
  });

  it("#2108: is passed over when pnpm's ..\\global lead is in a folder not named bin", async () => {
    const target = `..\\global\\v11\\34d722-1a2aaffa73f\\${PROGRAM_IN_PACKAGE}`;
    await refused({
      [launcher]: pnpmLauncher(target),
      [win32.join(npm.folder, target)]: PROGRAM,
    });
  });

  it("#2108: is passed over when pnpm's ..\\global lead goes out of its home's global and store folders", async () => {
    const pnpm = pnpm11Global("C:\\Users\\sam");
    const home = win32.dirname(pnpm.folder);
    const launcher = `${pnpm.folder}\\claude.cmd`;
    // The setup is sound: pnpm's own install is found, in its store.
    expect(await look(pnpm.folder, madeUp(pnpm.files, pnpm.links))).toBe(pnpm.program);
    for (const elsewhere of ["cache", "bin", "global-other"]) {
      const target = `..\\global\\..\\${elsewhere}\\${PROGRAM_IN_PACKAGE}`;
      const files = {
        [launcher]: pnpmLauncher(target),
        [win32.join(pnpm.folder, target)]: PROGRAM,
      };
      await expect(look(pnpm.folder, madeUp(files))).rejects.toThrow(
        "Claude Code is not installed",
      );
    }
    // Nor when its install's package is a junction to a folder of the home beside those two.
    const install = Object.keys(pnpm.links)[0]!;
    const cache = `${home}\\cache\\${PACKAGE}`;
    const files = madeUp(
      { ...pnpm.files, [`${cache}\\bin\\claude.exe`]: PROGRAM },
      { [install]: cache },
    );
    await expect(look(pnpm.folder, files)).rejects.toThrow("Claude Code is not installed");
  });

  it("#2108: is passed over when its package is a link to a folder outside the install, such as a bot's", async () => {
    const bot = "C:\\Users\\sam\\Clawtrate\\bots\\helper\\node_modules\\@anthropic-ai\\claude-code";
    await refused({ [`${bot}\\bin\\claude.exe`]: PROGRAM }, { [`${npm.folder}\\${PACKAGE}`]: bot });
  });

  it("#2108: is passed over when the package's program is a link to another file", async () => {
    const platform = `${npm.folder}\\node_modules\\@anthropic-ai\\claude-code-win32-x64\\claude.exe`;
    await refused({ [platform]: PROGRAM }, { [npm.program]: platform });
  });

  it.each([
    ["has a command after its own", npmLauncher(PROGRAM_IN_PACKAGE) + "calc.exe\r\n"],
    [
      "starts something before the program",
      npmLauncher(PROGRAM_IN_PACKAGE).replace("SETLOCAL", "calc.exe"),
    ],
    [
      "has a line of its own changed",
      npmLauncher(PROGRAM_IN_PACKAGE).replace("%*", "%* & calc.exe"),
    ],
    ["is not a launcher", "@echo off\r\nclaude.exe %*\r\n"],
  ])("#2108: is passed over when it %s", async (_, text) => {
    await refused({ [launcher]: text });
  });

  it("#2108: is passed over when it has a command past the most a launcher is read, and no more of it is read", async () => {
    // pnpm's launcher with a NODE_PATH that makes it exactly as long as a launcher is read.
    const shape = pnpmLauncher(PROGRAM_IN_PACKAGE, "");
    const padded = pnpmLauncher(
      PROGRAM_IN_PACKAGE,
      "x".repeat((LAUNCHER_MAX_BYTES - shape.length) / 2),
    );
    expect(padded.length).toBe(LAUNCHER_MAX_BYTES);
    // The setup is sound: that launcher alone is taken.
    expect(await look(npm.folder, madeUp({ ...npm.files, [launcher]: padded }))).toBe(npm.program);
    const files = madeUp({ ...npm.files, [launcher]: `${padded}calc.exe\r\n` });
    await expect(look(npm.folder, files)).rejects.toThrow("Claude Code is not installed");
    expect(files.heads.filter(([path]) => path === launcher)).toEqual([
      [launcher, LAUNCHER_MAX_BYTES + 1],
    ]);
  });
});

describe("#2108: never a program from the current folder or a bot's", () => {
  it("#2108: skips each PATH folder that doesn't name its drive or share, and reads nothing there", async () => {
    const relative = [".", "", "bin", "\\Users\\sam\\npm", "C:Users\\sam\\npm", "..\\npm"];
    const files = madeUp({
      ...npmGlobal("C:\\Users\\sam").files,
      "C:\\Users\\sam\\npm\\claude.exe": PROGRAM,
    });
    await expect(look(relative.join(";"), files)).rejects.toThrow("Claude Code is not installed");
    expect(files.asked).toEqual([]);
    // The setup is sound: the same folders, written in full, are found.
    expect(await look("C:\\Users\\sam\\npm", files)).toBe("C:\\Users\\sam\\npm\\claude.exe");
  });

  it("#2108: looks only for claude.exe and claude.cmd, never claude.bat, claude.ps1 or claude", async () => {
    const folder = "C:\\Users\\sam\\AppData\\Roaming\\npm";
    const files = madeUp({
      [`${folder}\\claude.bat`]: npmLauncher(PROGRAM_IN_PACKAGE),
      [`${folder}\\claude.ps1`]: "made up",
      [`${folder}\\claude`]: "made up",
      [`${folder}\\claude.com`]: PROGRAM,
      [`${folder}\\${PROGRAM_IN_PACKAGE}`]: PROGRAM,
    });
    await expect(look(folder, files)).rejects.toThrow("Claude Code is not installed");
    expect(new Set(files.asked)).toEqual(
      new Set([`${folder}\\claude.exe`, `${folder}\\claude.cmd`]),
    );
  });
});

describe("#2108: on macOS and Linux", () => {
  it.each(["darwin", "linux"] as const)(
    "#2108: %s looks for claude on the PATH as before, and never at a Windows launcher",
    async (platform) => {
      const dir = tempDir("windows-find-posix-");
      const npm = npmGlobal("C:\\Users\\sam");
      const files = madeUp(npm.files);
      await expect(findClaude({ PATH: dir }, undefined, platform, files)).rejects.toThrow(
        "Claude Code is not installed",
      );
      writeFileSync(join(dir, "claude.cmd"), npmLauncher(PROGRAM_IN_PACKAGE), { mode: 0o755 });
      await expect(findClaude({ PATH: dir }, undefined, platform, files)).rejects.toThrow(
        "Claude Code is not installed",
      );
      writeFileSync(join(dir, "claude"), "#!/bin/sh\n", { mode: 0o755 });
      expect(await findClaude({ PATH: dir }, undefined, platform, files)).toBe(join(dir, "claude"));
      expect(files.asked).toEqual([]);
    },
  );
});

// Codex on Windows (#2108): npm's or pnpm's `codex.cmd` starts Codex's own Node script, which
// starts the program in Codex's package for this processor. The look follows the same way and
// starts that program directly, with what the script would set. Made-up files, as above.

/** A made-up Windows computer for Codex, with an x64 processor unless another is named. */
const codexHost = (files: WindowsFiles, arch = "x64"): CodexHost => ({
  platform: "win32",
  arch,
  files,
});

const lookForCodex = (path: string, files: WindowsFiles, arch = "x64") =>
  findCodexProgram({ Path: path }, undefined, codexHost(files, arch));

const BOT = "C:\\Users\\sam\\Clawtrate\\bots\\helper";
const codexInput = (env: Record<string, string>) => ({ cwd: BOT, instructions: "", env });

describe("#2108: Codex installed with npm or pnpm on Windows", () => {
  it.each(PROFILES)(
    "#2108: Codex is found through npm's global launcher, as the program in its x64 package, for %s",
    async (_, profile) => {
      const npm = npmCodex(profile);
      expect(await lookForCodex(npm.folder, madeUp(npm.files))).toEqual({
        path: npm.program,
        managed: { root: npm.root, by: "npm" },
      });
    },
  );

  it.each(PROFILES)(
    "#2108: Codex is found through npm 12's global launcher, which cmd-shim 9 writes, for %s",
    async (_, profile) => {
      const npm = npmCodex(profile);
      const files = {
        ...npm.files,
        [`${npm.folder}\\codex.cmd`]: npm12ScriptLauncher(CODEX_SCRIPT),
      };
      expect(await lookForCodex(npm.folder, madeUp(files))).toEqual({
        path: npm.program,
        managed: { root: npm.root, by: "npm" },
      });
    },
  );

  it.each(PROFILES)(
    "#2108: Codex is found through pnpm 11's or 12's global launcher, in pnpm's store, for %s",
    async (_, profile) => {
      const pnpm = pnpm11Codex(profile);
      expect(await lookForCodex(pnpm.folder, madeUp(pnpm.files, pnpm.links))).toEqual({
        path: pnpm.program,
        managed: { root: pnpm.root, by: "pnpm" },
      });
    },
  );

  it("#2108: Codex is found through pnpm 10's global launcher, which sets NODE_PATH", async () => {
    const pnpm = pnpm10Codex("C:\\Users\\sam");
    expect(await lookForCodex(pnpm.folder, madeUp(pnpm.files, pnpm.links))).toEqual({
      path: pnpm.program,
      managed: { root: pnpm.root, by: "pnpm" },
    });
  });

  it("#2108: Codex's package for this processor is the one taken, as Codex's own launcher takes it", async () => {
    const npm = npmCodex("C:\\Users\\sam");
    const arm = `${npm.root}\\node_modules\\@openai\\codex-win32-arm64`;
    const both = {
      ...npm.files,
      [`${arm}\\package.json`]: "{}",
      [`${arm}\\${ARM64_PROGRAM}`]: PROGRAM,
    };
    expect((await lookForCodex(npm.folder, madeUp(both), "arm64"))?.path).toBe(
      `${arm}\\${ARM64_PROGRAM}`,
    );
    expect((await lookForCodex(npm.folder, madeUp(both), "x64"))?.path).toBe(npm.program);
    // Only x64's package: an arm64 computer has none of its own, and a processor Codex has no
    // program for has none at all.
    expect(await lookForCodex(npm.folder, madeUp(npm.files), "arm64")).toBeUndefined();
    expect(await lookForCodex(npm.folder, madeUp(npm.files), "ia32")).toBeUndefined();
  });

  it("#2108: Codex that carries its program in its own package is found there when no package for this processor is", async () => {
    const npm = npmCodex("C:\\Users\\sam");
    const own = `${npm.root}\\${X64_PROGRAM}`;
    const files = Object.fromEntries(
      Object.entries(npm.files).filter(([path]) => !path.includes("codex-win32-x64")),
    );
    expect((await lookForCodex(npm.folder, madeUp({ ...files, [own]: PROGRAM })))?.path).toBe(own);
    // With a package for this processor there, as Codex's launcher, only that one counts, even
    // when its program is missing.
    const { [npm.program]: _, ...missing } = npm.files;
    expect(await lookForCodex(npm.folder, madeUp({ ...missing, [own]: PROGRAM }))).toBeUndefined();
  });

  it("#2108: Codex from the publisher's installer is codex.exe, taken as it is, with nothing added", async () => {
    const folder = "C:\\Users\\sam\\AppData\\Local\\Programs\\OpenAI\\Codex\\bin";
    const env = { Path: folder, HOME: "C:\\Users\\sam" };
    const files = madeUp({ [`${folder}\\codex.exe`]: PROGRAM });
    const found = await findCodexProgram(env, undefined, codexHost(files));
    expect(found).toEqual({ path: `${folder}\\codex.exe` });
    expect(
      codexLaunch(codexInput(env), await codexToStart(env, undefined, codexHost(files))),
    ).toEqual({
      command: `${folder}\\codex.exe`,
      args: ["app-server"],
      cwd: BOT,
      env,
    });
  });

  it("#2108: Codex goes by the PATH's order, a codex.exe and a launcher alike", async () => {
    const npm = npmCodex("C:\\Users\\sam");
    const native = "C:\\Users\\sam\\AppData\\Local\\Programs\\OpenAI\\Codex\\bin";
    const files = madeUp({ ...npm.files, [`${native}\\codex.exe`]: PROGRAM });
    expect((await lookForCodex(`${npm.folder};${native}`, files))?.path).toBe(npm.program);
    expect((await lookForCodex(`${native};${npm.folder}`, files))?.path).toBe(
      `${native}\\codex.exe`,
    );
    // In one folder, codex.exe comes first, as Windows' own order of extensions has it.
    const both = madeUp({ ...npm.files, [`${npm.folder}\\codex.exe`]: PROGRAM });
    expect(await lookForCodex(npm.folder, both)).toEqual({ path: `${npm.folder}\\codex.exe` });
  });

  it("#2108: Codex is started as the program itself, its arguments as they are, with what its own launcher sets", async () => {
    const npm = npmCodex("C:\\Users\\sam");
    const env = {
      Path: npm.folder,
      CODEX_MANAGED_BY_PNPM: "1",
      CODEX_MANAGED_BY_NPM: "0",
      OSC7577_TOKEN: "pane",
      PROGRAM_RESUME_TOKEN: "resume",
    };
    const input = {
      ...codexInput(env),
      home: "C:\\Users\\sam\\Clawtrate\\homes\\codex-2",
      toolServer: { url: "http://127.0.0.1:1/mcp?a=1&b=2", bearerToken: "secret" },
    };
    const launch = codexLaunch(
      input,
      await codexToStart(env, undefined, codexHost(madeUp(npm.files))),
    );
    expect(launch.command).toBe(npm.program);
    expect(launch).not.toHaveProperty("windowsVerbatimArguments");
    expect(launch.args).toContain('mcp_servers.clawtrate.url="http://127.0.0.1:1/mcp?a=1&b=2"');
    expect(launch.cwd).toBe(BOT);
    expect(launch.env).toEqual({
      Path: npm.folder,
      CODEX_HOME: input.home,
      CODEX_MANAGED_PACKAGE_ROOT: npm.root,
      CODEX_MANAGED_BY_NPM: "1",
      CLAWTRATE_TOOL_SERVER_TOKEN: "secret",
    });
    const pnpm = pnpm11Codex("C:\\Users\\sam");
    const viaPnpm = codexLaunch(
      codexInput({ Path: pnpm.folder }),
      await codexToStart(
        { Path: pnpm.folder },
        undefined,
        codexHost(madeUp(pnpm.files, pnpm.links)),
      ),
    );
    expect(viaPnpm.command).toBe(pnpm.program);
    expect(viaPnpm.env).toEqual({
      Path: pnpm.folder,
      CODEX_MANAGED_PACKAGE_ROOT: pnpm.root,
      CODEX_MANAGED_BY_PNPM: "1",
    });
  });

  it("#2108: Codex's look, sign-in and one-call programs start the same program, with the same environment", async () => {
    const npm = npmCodex("C:\\Users\\sam");
    const host = codexHost(madeUp(npm.files));
    const env = { Path: npm.folder };
    const input = { ...codexInput(env), home: "C:\\Users\\sam\\Clawtrate\\homes\\codex-2" };
    const found = (await findCodexProgram(env, undefined, host))!;
    const started = await codexToStart(env, undefined, host);
    expect(started).toEqual(found);
    const expected = {
      Path: npm.folder,
      CODEX_HOME: input.home,
      CODEX_MANAGED_PACKAGE_ROOT: npm.root,
      CODEX_MANAGED_BY_NPM: "1",
    };
    expect(codexStartEnv(found, env, input.home)).toEqual(expected);
    const ask = { ...input, prompt: "?", model: "m" };
    for (const launch of [
      codexProgramLaunch(found, CODEX_SIGN_IN, input),
      codexProgramLaunch(found, ["app-server"], input),
      codexToolServerList(input, started),
      codexToolServerSettings(input, "notes", started),
      codexNameCall({ ...input, text: "hi" }, [], started),
      codexAskCall(ask, [], started),
      imageLaunch(ask, [], started),
    ]) {
      expect(launch.command).toBe(npm.program);
      expect(launch.env).toEqual(expected);
      expect(launch).not.toHaveProperty("windowsVerbatimArguments");
    }
  });
});

describe("#2108: a codex.cmd that doesn't lead to Codex's own program", () => {
  const npm = npmCodex("C:\\Users\\sam");
  const launcher = `${npm.folder}\\codex.cmd`;
  const later = pnpm11Codex("C:\\Users\\sam");

  /** The look with `changed` over npm's files, first with pnpm's install after it, then alone. */
  async function refused(
    changed: Record<string, string | Uint8Array>,
    links: Record<string, string> = {},
  ) {
    const both = madeUp({ ...npm.files, ...later.files, ...changed }, { ...later.links, ...links });
    expect((await lookForCodex(`${npm.folder};${later.folder}`, both))?.path).toBe(later.program);
    const alone = madeUp({ ...npm.files, ...changed }, links);
    expect(await lookForCodex(npm.folder, alone)).toBeUndefined();
  }

  it("#2108: the setup is sound: npm's install of Codex alone is found", async () => {
    expect((await lookForCodex(npm.folder, madeUp(npm.files)))?.path).toBe(npm.program);
  });

  it("#2108: Codex's launcher is passed over when its package's program is not a Windows program", async () => {
    await refused({ [npm.program]: "made-up text" });
    await refused({ [npm.program]: PROGRAM.subarray(0, 70) });
  });

  it("#2108: Codex's launcher is passed over when its script or program is missing", async () => {
    const { [`${npm.folder}\\${CODEX_SCRIPT}`]: _, ...noScript } = npm.files;
    const both = madeUp({ ...noScript, ...later.files }, later.links);
    expect((await lookForCodex(`${npm.folder};${later.folder}`, both))?.path).toBe(later.program);
    const { [npm.program]: __, ...noProgram } = npm.files;
    expect(await lookForCodex(npm.folder, madeUp(noProgram))).toBeUndefined();
  });

  it.each([
    ["out of its folder", `..\\..\\Local\\Temp\\${CODEX_SCRIPT}`],
    ["into another package", "node_modules\\other\\bin\\codex.js"],
    ["to a script named otherwise", `${CODEX_PACKAGE}\\bin\\codex-other.js`],
    [
      "to the program itself",
      `${CODEX_PACKAGE}\\node_modules\\@openai\\codex-win32-x64\\${X64_PROGRAM}`,
    ],
    ["to a path with forward slashes", CODEX_SCRIPT.replaceAll("\\", "/")],
    ["to a full path", `C:\\Users\\sam\\AppData\\Roaming\\npm\\${CODEX_SCRIPT}`],
  ])("#2108: Codex's launcher is passed over when it points %s", async (_, target) => {
    const out = /^[A-Za-z]:/u.test(target) ? target : win32.join(npm.folder, target);
    // Each target has a file there, and a program where Codex's script would lead, so only the rule refuses it.
    const near = win32.join(
      win32.dirname(win32.dirname(out)),
      "node_modules\\@openai\\codex-win32-x64",
    );
    await refused({
      [launcher]: npmScriptLauncher(target),
      [out]: "made-up script",
      [`${near}\\package.json`]: "{}",
      [`${near}\\${X64_PROGRAM}`]: PROGRAM,
    });
  });

  it("#2108: Codex's launcher is passed over when it starts Codex's script itself, not with Node, or the program itself", async () => {
    // cmd.exe would open the script as its file type says, not with Node.
    await refused({ [launcher]: npmLauncher(CODEX_SCRIPT) });
    const direct = `${CODEX_PACKAGE}\\node_modules\\@openai\\codex-win32-x64\\${X64_PROGRAM}`;
    await refused({ [launcher]: npmLauncher(direct) });
  });

  it("#2108: Codex's launcher is passed over when pnpm's starts two scripts", async () => {
    await refused({
      [launcher]: pnpmScriptLauncher(CODEX_SCRIPT, undefined, "node_modules\\other\\bin\\codex.js"),
      [`${npm.folder}\\node_modules\\other\\bin\\codex.js`]: "made-up script",
    });
  });

  it.each([
    ["has a command after its own", npmScriptLauncher(CODEX_SCRIPT) + "calc.exe\r\n"],
    [
      "starts something before Node",
      npmScriptLauncher(CODEX_SCRIPT).replace("SETLOCAL", "calc.exe"),
    ],
    [
      "has a line of its own changed",
      npmScriptLauncher(CODEX_SCRIPT).replace('"_prog=node"', '"_prog=calc"'),
    ],
    [
      "sets a variable of its own",
      npmScriptLauncher(CODEX_SCRIPT).replace(
        "CALL :find_dp0",
        "CALL :find_dp0\r\nSET CODEX_HOME=C:\\x",
      ),
    ],
  ])("#2108: Codex's launcher is passed over when it %s", async (_, text) => {
    await refused({ [launcher]: text });
  });

  it("#2108: Codex's package for this processor is passed over when it is a link to a folder outside the install, such as a bot's", async () => {
    const bot = `${BOT}\\node_modules\\@openai\\codex-win32-x64`;
    await refused(
      { [`${bot}\\package.json`]: "{}", [`${bot}\\${X64_PROGRAM}`]: PROGRAM },
      { [`${npm.root}\\node_modules\\@openai\\codex-win32-x64`]: bot },
    );
  });

  it("#2108: Codex's package for this processor is passed over when pnpm's is a link out of its home's global and store folders", async () => {
    const pnpm = pnpm11Codex("C:\\Users\\sam");
    const home = win32.dirname(pnpm.folder);
    const [script, platform] = Object.keys(pnpm.links) as [string, string];
    const cache = `${home}\\cache\\codex-win32-x64`;
    const files = madeUp(
      { ...pnpm.files, [`${cache}\\package.json`]: "{}", [`${cache}\\${X64_PROGRAM}`]: PROGRAM },
      { [script]: pnpm.links[script]!, [platform]: cache },
    );
    expect(await lookForCodex(pnpm.folder, files)).toBeUndefined();
    // The setup is sound: with the link into its store, it is found.
    expect((await lookForCodex(pnpm.folder, madeUp(pnpm.files, pnpm.links)))?.path).toBe(
      pnpm.program,
    );
  });

  it("#2108: Codex's program is passed over when it is a link to another file in the install", async () => {
    const other = `${npm.folder}\\node_modules\\other\\codex.exe`;
    await refused({ [other]: PROGRAM }, { [npm.program]: other });
  });
});

describe("#2108: Codex never from the current folder or a bot's, and never by its bare name", () => {
  it("#2108: Codex is never looked for in a PATH folder that doesn't name its drive or share, and nothing there is read", async () => {
    const relative = [".", "", "bin", "\\Users\\sam\\npm", "C:Users\\sam\\npm", "..\\npm"];
    const files = madeUp({
      ...npmCodex("C:\\Users\\sam").files,
      "C:\\Users\\sam\\npm\\codex.exe": PROGRAM,
      "bin\\codex.exe": PROGRAM,
    });
    const env = { Path: relative.join(";") };
    expect(await findCodex(env, undefined, codexHost(files))).toBeUndefined();
    await expect(codexToStart(env, undefined, codexHost(files))).rejects.toThrow(
      ProgramNotFoundError,
    );
    expect(files.asked).toEqual([]);
    // The setup is sound: the same folder, written in full, is found.
    expect(await findCodex({ Path: "C:\\Users\\sam\\npm" }, undefined, codexHost(files))).toBe(
      "C:\\Users\\sam\\npm\\codex.exe",
    );
  });

  it("#2108: Codex not found is said so, and no start of it is ever the bare name codex", async () => {
    const env = { Path: "C:\\Windows\\System32" };
    const host = codexHost(madeUp({}));
    expect(await findCodex(env, undefined, host)).toBeUndefined();
    // Every start of Codex takes the program this gives.
    await expect(codexToStart(env, undefined, host)).rejects.toThrow(
      new ProgramNotFoundError(CODEX_NOT_INSTALLED),
    );
  });

  it("#2108: Codex looks only for codex.exe and codex.cmd, never codex.bat, codex.com, codex.ps1 or codex", async () => {
    const folder = "C:\\Users\\sam\\AppData\\Roaming\\npm";
    const npm = npmCodex("C:\\Users\\sam");
    const files = madeUp({
      ...Object.fromEntries(
        Object.entries(npm.files).filter(([path]) => !path.endsWith("codex.cmd")),
      ),
      [`${folder}\\codex.bat`]: npmScriptLauncher(CODEX_SCRIPT),
      [`${folder}\\codex.com`]: PROGRAM,
    });
    const env = { Path: folder, PATHEXT: ".COM;.EXE;.BAT;.CMD;.PS1" };
    expect(await findCodex(env, undefined, codexHost(files))).toBeUndefined();
    expect(new Set(files.asked)).toEqual(new Set([`${folder}\\codex.exe`, `${folder}\\codex.cmd`]));
  });

  it("#2108: Codex's own path, when given, is taken only when it names its drive or share", async () => {
    // Every path is a file here, a relative one too.
    const host = codexHost({
      isFile: async () => true,
      real: async (path) => path,
      head: async () => PROGRAM,
    });
    expect(await findCodex({}, "C:\\Tools\\codex.exe", host)).toBe("C:\\Tools\\codex.exe");
    expect(await findCodex({}, "Tools\\codex.exe", host)).toBeUndefined();
    expect(await findCodex({}, "codex", host)).toBeUndefined();
    await expect(codexToStart({}, "codex", host)).rejects.toThrow(ProgramNotFoundError);
  });

  it("#2108: Codex's own path, when given, is taken only when it is a program, never a launcher cmd.exe would run", async () => {
    // Every path is a file here, and a program.
    const host = codexHost({
      isFile: async () => true,
      real: async (path) => path,
      head: async () => PROGRAM,
    });
    expect(await findCodex({}, "C:\\Tools\\Codex.EXE", host)).toBe("C:\\Tools\\Codex.EXE");
    for (const path of ["C:\\Tools\\codex.cmd", "C:\\Tools\\codex.bat", "C:\\Tools\\codex"]) {
      expect(await findCodex({}, path, host)).toBeUndefined();
      await expect(codexToStart({}, path, host)).rejects.toThrow(ProgramNotFoundError);
    }
  });
});

describe("#2108: a PATH folder that doesn't answer", () => {
  /** `files`, with every read under `share` held until `release`, and none after it. */
  function held(files: WindowsFiles, share: string) {
    const waiting: (() => void)[] = [];
    let answers = false;
    const hold =
      <A extends unknown[], R>(read: (...args: A) => Promise<R>) =>
      async (...args: A) => {
        if (!answers && String(args[0]).toLowerCase().startsWith(share.toLowerCase()))
          await new Promise<void>((resolve) => waiting.push(resolve));
        return read(...args);
      };
    return {
      files: { isFile: hold(files.isFile), real: hold(files.real), head: hold(files.head) },
      waiting,
      release: () => {
        answers = true;
        for (const resolve of waiting.splice(0)) resolve();
      },
    };
  }

  it("#2108: a look for Claude Code or Codex on a share that doesn't answer holds up only itself, and finds the same, in the same order, once it answers", async () => {
    const share = "\\\\server\\tools";
    const claude = npmGlobal("C:\\Users\\sam");
    const codex = npmCodex("C:\\Users\\sam");
    const files = madeUp({ ...claude.files, ...codex.files });
    const slow = held(files, share);
    const claudeFound = look(`${share};${claude.folder}`, slow.files);
    const codexFound = lookForCodex(`${share};${codex.folder}`, slow.files);
    let settled = 0;
    for (const found of [claudeFound, codexFound]) void found.then(() => (settled += 1));
    // The engine's other work goes on: a timer fires, and the looks are still waiting.
    let ticked = false;
    setTimeout(() => (ticked = true), 10);
    await sleep(50);
    expect(ticked).toBe(true);
    expect(settled).toBe(0);
    expect(slow.waiting.length).toBe(2);
    slow.release();
    // Nothing is on the share, so each is found in the next folder, as with no wait.
    expect(await claudeFound).toBe(claude.program);
    expect((await codexFound)?.path).toBe(codex.program);
    // Each looked in the PATH's order, the share first.
    for (const [name, folder] of [
      ["claude", claude.folder],
      ["codex", codex.folder],
    ])
      expect(files.asked.filter((path) => path.includes(`\\${name}.`)).slice(0, 4)).toEqual([
        `${share}\\${name}.exe`,
        `${share}\\${name}.cmd`,
        `${folder}\\${name}.exe`,
        `${folder}\\${name}.cmd`,
      ]);
  });

  it.runIf(process.platform !== "win32")(
    "#2108: this computer's files are read without holding up the engine, also when a read never ends",
    async () => {
      // A named pipe with no writer: opening it waits until one comes, as a dead share would.
      const pipe = join(tempDir("windows-find-pipe-"), "codex.exe");
      expect(spawnSync("mkfifo", [pipe]).status).toBe(0);
      const reading = THESE_FILES.head(pipe, 16);
      let ticked = false;
      setTimeout(() => (ticked = true), 10);
      await sleep(50);
      expect(ticked).toBe(true);
      // The setup is sound: the read was waiting, and ends once something writes.
      const writer = await open(pipe, "w");
      await writer.write("MZ");
      await writer.close();
      expect(Buffer.from((await reading)!).toString("latin1")).toBe("MZ");
    },
  );
});

describe("#5684: a launcher on Windows that Clawtrate doesn't start", () => {
  const FOLDER = "C:\\Tools\\bin";
  const SHARE = "\\\\server\\tools";

  /** `made`, where a question for a `.bat` waits until a test answers it. */
  function slowBats(made: WindowsFiles) {
    const bats: { path: string; answer: () => void }[] = [];
    const files: WindowsFiles = {
      ...made,
      isFile: async (path) => {
        if (path.endsWith(".bat")) await new Promise<void>((answer) => bats.push({ path, answer }));
        return made.isFile(path);
      },
    };
    return { files, bats };
  }

  /** Each agent's look with `path` over `files`; it fails the test when it would start anything. */
  function looks(
    files: WindowsFiles,
    path = FOLDER,
    platform: NodeJS.Platform = "win32",
    clock = new ManualClock(),
  ) {
    let started = 0;
    const never = () => {
      started += 1;
      throw new Error("nothing may be started");
    };
    const adapters = {
      claude: new ClaudeAdapter({ platform, files, startProgram: never, clock }),
      codex: new CodexAdapter({
        version: "0.0.0",
        host: { ...codexHost(files), platform },
        start: never,
        clock,
      }),
    };
    return async (name: "claude" | "codex", signal = new AbortController().signal) => {
      const answer = await adapters[name].look({ env: { Path: path }, cwd: BOT, signal });
      expect(started).toBe(0);
      return answer;
    };
  }

  for (const name of ["claude", "codex"] as const) {
    it(`#5684: ${name}: a .cmd someone else wrote is said to be there, with nothing asked twice and nothing started`, async () => {
      const files = madeUp({ [`${FOLDER}\\${name}.cmd`]: "@echo made up\r\n" });
      const path = `${FOLDER};C:\\Other`;
      expect(await looks(files, path)(name)).toEqual({ found: false, launcherRefused: true });
      // What the search for the program asks anyway, and nothing for the launcher on top of it: the
      // second time its .cmd is opened, to see whether npm or pnpm wrote it.
      expect(files.asked).toEqual([
        `${FOLDER}\\${name}.exe`,
        `${FOLDER}\\${name}.cmd`,
        `${FOLDER}\\${name}.cmd`,
        `C:\\Other\\${name}.exe`,
        `C:\\Other\\${name}.cmd`,
      ]);
      expect(files.heads.map(([path]) => path)).toEqual([`${FOLDER}\\${name}.cmd`]);
    });

    it(`#9023: ${name}: a .bat alone is said to be there too, and is never opened or started`, async () => {
      const files = madeUp({ [`${FOLDER}\\${name}.bat`]: "@echo made up\r\n" });
      expect(await looks(files, `C:\\Other;${FOLDER}`)(name)).toEqual({
        found: false,
        launcherRefused: true,
      });
      // Asked for once the whole search has found nothing.
      expect(files.asked.map((path) => path.split(".").at(-1))).toEqual([
        ...["exe", "cmd", "exe", "cmd", "bat", "bat"],
      ]);
      expect(files.heads).toEqual([]);
    });

    it(`#9023: ${name}: a .bat that never answers doesn't hide the program in a folder after it`, async () => {
      const npm = name === "claude" ? npmGlobal("C:\\Users\\sam") : npmCodex("C:\\Users\\sam");
      const made = madeUp(npm.files);
      const { files, bats } = slowBats(made);
      const started: unknown[] = [];
      const start = (...given: unknown[]) => {
        started.push(given);
        throw new Error("nothing is started here");
      };
      const adapter =
        name === "claude"
          ? new ClaudeAdapter({ platform: "win32", files, startProgram: start })
          : new CodexAdapter({ version: "0.0.0", host: codexHost(files), start });
      const env = { Path: `${SHARE};${npm.folder}` };
      const { signal } = new AbortController();
      await adapter.look({ env, cwd: BOT, signal }).catch(() => {});
      expect(JSON.stringify(started)).toContain(JSON.stringify(npm.program).slice(1, -1));
      expect(bats).toEqual([]);
    });

    it(`#9023: ${name}: with no program anywhere, a .bat that never answers is waited for two seconds in all, and the look says not found`, async () => {
      const { files, bats } = slowBats(madeUp({ [`${FOLDER}\\${name}.bat`]: "made up" }));
      const clock = new ManualClock();
      let answer: AgentLook | undefined;
      void looks(
        files,
        `${SHARE};${FOLDER}`,
        "win32",
        clock,
      )(name).then((found) => (answer = found));
      await vi.waitFor(() => expect(bats).toHaveLength(1));
      await sleep(5);
      // One question at a time, so a look never waits on more than one file.
      expect(bats.map(({ path }) => path)).toEqual([`${SHARE}\\${name}.bat`]);
      expect(answer).toBeUndefined();
      clock.pass(2_000);
      await vi.waitFor(() => expect(answer).toEqual({ found: false }));
      // An answer after that asks for nothing more.
      bats[0]!.answer();
      await sleep(5);
      expect(bats).toHaveLength(1);
    });

    it(`#5684: ${name}: npm's own launcher whose program is gone is said to be there`, async () => {
      const npm = name === "claude" ? npmGlobal("C:\\Users\\sam") : npmCodex("C:\\Users\\sam");
      const { [npm.program]: _, ...rest } = npm.files as Record<string, string | Uint8Array>;
      expect(await looks(madeUp(rest), npm.folder)(name)).toEqual({
        found: false,
        launcherRefused: true,
      });
    });

    it(`#5684: ${name}: with no launcher at all it is only not found, as before`, async () => {
      const other = name === "claude" ? "codex" : "claude";
      const files = madeUp({
        [`${FOLDER}\\${other}.cmd`]: "made up",
        [`${FOLDER}\\${other}.bat`]: "made up",
        [`${FOLDER}\\${name}.ps1`]: "made up",
        [`${FOLDER}\\${name}`]: "made up",
        [`C:\\Elsewhere\\${name}.cmd`]: "made up",
      });
      expect(await looks(files)(name)).toEqual({ found: false });
    });

    it(`#5684: ${name}: a launcher in a folder that doesn't name its drive or share is never looked for`, async () => {
      const files = madeUp({ [`${BOT}\\${name}.cmd`]: "made up" });
      expect(await looks(files, ".;bin;\\tools")(name)).toEqual({ found: false });
      expect(files.asked).toEqual([]);
    });
  }

  it("#5684: a program that can be started, in a folder after it, is the one found", async () => {
    const claude = npmGlobal("C:\\Users\\sam");
    const codex = npmCodex("C:\\Users\\sam");
    const files = madeUp({
      [`${FOLDER}\\claude.cmd`]: "made up",
      [`${FOLDER}\\codex.cmd`]: "made up",
      ...claude.files,
      ...codex.files,
    });
    expect(await look(`${FOLDER};${claude.folder}`, files)).toBe(claude.program);
    expect((await lookForCodex(`${FOLDER};${codex.folder}`, files))?.path).toBe(codex.program);
  });

  it("#5684: macOS and Linux never look for one", async () => {
    const files = madeUp({
      [`${FOLDER}\\claude.cmd`]: "made up",
      [`${FOLDER}\\codex.cmd`]: "made up",
    });
    for (const platform of ["darwin", "linux"] as const) {
      const on = looks(files, FOLDER, platform);
      expect(await on("claude")).toEqual({ found: false });
      expect(await on("codex")).toEqual({ found: false });
    }
    expect(files.asked).toEqual([]);
  });
});

describe("#2108: Codex on macOS and Linux", () => {
  it.each(["darwin", "linux"] as const)(
    "#2108: %s finds Codex as before, starts that program, and never reads a Windows launcher",
    async (platform) => {
      const dir = tempDir("windows-find-posix-");
      const files = madeUp(npmCodex("C:\\Users\\sam").files);
      const host: CodexHost = { platform, arch: "x64", files };
      expect(await findCodex({ PATH: dir }, undefined, host)).toBeUndefined();
      writeFileSync(join(dir, "codex.cmd"), npmScriptLauncher(CODEX_SCRIPT), { mode: 0o755 });
      expect(await findCodex({ PATH: dir }, undefined, host)).toBeUndefined();
      await expect(codexToStart({ PATH: dir }, undefined, host)).rejects.toThrow(
        new ProgramNotFoundError(CODEX_NOT_INSTALLED),
      );
      writeFileSync(join(dir, "codex"), "#!/bin/sh\n", { mode: 0o755 });
      expect(await findCodexProgram({ PATH: dir }, undefined, host)).toEqual({
        path: join(dir, "codex"),
      });
      // #5623: a start is of the program found, never of its bare name, with nothing added.
      const program = join(dir, "codex");
      const env = { PATH: dir, CODEX_MANAGED_BY_NPM: "0", OSC7577_TOKEN: "pane" };
      const codex = await codexToStart(env, undefined, host);
      expect(codex).toEqual({ path: program });
      expect(codexLaunch(codexInput(env), codex)).toEqual({
        command: program,
        args: ["app-server"],
        cwd: BOT,
        env,
      });
      expect(codexToolServerList(codexInput(env), codex).command).toBe(program);
      expect(imageLaunch({ ...codexInput(env), prompt: "?", model: "m" }, [], codex).command).toBe(
        program,
      );
      expect(files.asked).toEqual([]);
    },
  );
});

describe("#3024: OpenCode installed with npm or pnpm on Windows", () => {
  const NPM = "C:\\Users\\sam\\AppData\\Roaming\\npm";
  const LAUNCHER = `${NPM}\\opencode.cmd`;
  const IN_PACKAGE = "node_modules\\opencode-ai\\bin\\opencode.exe";
  const PROGRAM_PATH = `${NPM}\\${IN_PACKAGE}`;
  const ALONE = "D:\\tools";
  /** What is started for `opencode` with `Path`, on a computer with these files. */
  const found = async (
    files: Readonly<Record<string, string | Uint8Array>>,
    Path = NPM,
    env: Readonly<Record<string, string>> = {},
  ) => {
    const names = new Set(Object.keys(files).map((name) => name.toLowerCase()));
    const exists = (path: string) => names.has(path.toLowerCase());
    const host = { platform: "win32" as const, exists };
    return findAcpProgram(OPENCODE, { Path, ...env }, undefined, host, madeUp(files));
  };

  it("#3024: is started itself where npm's or pnpm's own launcher only starts it", async () => {
    const text = npmLauncher(IN_PACKAGE);
    expect(await found({ [LAUNCHER]: text, [PROGRAM_PATH]: PROGRAM })).toBe(PROGRAM_PATH);
    const pnpm = "C:\\Users\\sam\\AppData\\Local\\pnpm";
    const program = `${pnpm}\\global\\5\\${IN_PACKAGE}`;
    const files = {
      [`${pnpm}\\opencode.cmd`]: pnpmLauncher(`global\\5\\${IN_PACKAGE}`),
      [program]: PROGRAM,
    };
    expect(await found(files, pnpm)).toBe(program);
  });

  it.each([
    ["sets something up first", npmLauncher(IN_PACKAGE).replace("SETLOCAL", "SETLOCAL\r\nSET A=b")],
    ["gives it more", npmLauncher(IN_PACKAGE).replace("%*", "--print-logs %*")],
    ["does more after it", `${npmLauncher(IN_PACKAGE)}echo done\r\n`],
    ["starts another program", npmLauncher("node_modules\\other\\bin\\opencode.exe")],
  ])("#3024: a launcher that %s is started as it is", async (_, text) => {
    const files = {
      [LAUNCHER]: text,
      [PROGRAM_PATH]: PROGRAM,
      [`${NPM}\\node_modules\\other\\bin\\opencode.exe`]: PROGRAM,
    };
    expect((await found(files))?.toLowerCase()).toBe(LAUNCHER.toLowerCase());
  });

  it("#8992: its file is found through npm's launcher of its Node script, and never through another's", async () => {
    const script = `${NPM}\\node_modules\\opencode-ai\\bin\\opencode`;
    const fileOf = async (launcher: string, more: Record<string, string | Uint8Array> = {}) => {
      const files = { [LAUNCHER]: launcher, [script]: "made up", ...more };
      return acpFileOnWindows((await found(files))!, madeUp(files));
    };
    const launcher = npmScriptLauncher("node_modules\\opencode-ai\\bin\\opencode");
    expect(await fileOf(launcher)).toBe(script);
    expect(await fileOf(npmLauncher(IN_PACKAGE), { [PROGRAM_PATH]: PROGRAM })).toBe(PROGRAM_PATH);
    expect((await fileOf(`${launcher}echo more\r\n`))?.toLowerCase()).toBe(LAUNCHER.toLowerCase());
  });

  it("#3024: a launcher given by its path leads to it too", async () => {
    const files = { [LAUNCHER]: npmLauncher(IN_PACKAGE), [PROGRAM_PATH]: PROGRAM };
    const host = { platform: "win32" as const, exists: (path: string) => path in files };
    expect(await findAcpProgram(OPENCODE, {}, LAUNCHER, host, madeUp(files))).toBe(PROGRAM_PATH);
  });

  it("#3024: npm's launcher is started as it is when its program was never put in place", async () => {
    const text = npmLauncher(IN_PACKAGE);
    for (const files of [{ [LAUNCHER]: text }, { [LAUNCHER]: text, [PROGRAM_PATH]: UNINSTALLED }])
      expect((await found(files))?.toLowerCase()).toBe(LAUNCHER.toLowerCase());
  });

  it("#3024: the one Windows would start first stays the one started", async () => {
    const files = {
      [LAUNCHER]: npmLauncher(IN_PACKAGE),
      [PROGRAM_PATH]: PROGRAM,
      [`${ALONE}\\opencode.exe`]: PROGRAM,
      ["D:\\own\\opencode.cmd"]: "@echo off\r\nother %*\r\n",
    };
    const env = { PATHEXT: ".exe;.cmd" };
    expect(await found(files, `${ALONE};${NPM}`, env)).toBe(`${ALONE}\\opencode.exe`);
    expect(await found(files, `${NPM};${ALONE}`, env)).toBe(PROGRAM_PATH);
    expect(await found(files, `D:\\own;${NPM}`, env)).toBe("D:\\own\\opencode.cmd");
  });
});

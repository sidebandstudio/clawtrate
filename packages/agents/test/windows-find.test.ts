// Finding Claude Code and Codex on Windows when npm or pnpm installed them (#2108). Most cases pass
// the platform in and look at made-up files, so they run on any system and nothing is ever run.
// The ones on this computer's disk make the same installs there and run only on Windows.
import { spawnSync } from "node:child_process";
import { open } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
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
  THIS_CODEX_HOST,
} from "../src/codex/launch.ts";
import {
  LAUNCHER_MAX_BYTES,
  ProgramNotFoundError,
  THESE_FILES,
  type WindowsFiles,
} from "../src/find.ts";
import { tempDir } from "../../../test/temp-dir.ts";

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

/**
 * The start of a Windows program as a look reads it, made up and inert: `MZ`, then at 0x40 where it
 * points `PE\0\0`, an empty file header and a 64-bit optional header's magic. Nothing could run it.
 */
const PROGRAM = (() => {
  const image = Buffer.alloc(64 + 26 + 32);
  image.write("MZ", 0, "latin1");
  image.writeUInt32LE(64, 0x3c);
  image.write("PE", 64, "latin1");
  image.writeUInt16LE(0x20b, 64 + 24);
  image.write("made up, not a program", 64 + 26, "latin1");
  return image;
})();

/** What Claude Code's package holds at `bin\claude.exe` until its install script replaces it. */
const UNINSTALLED = 'echo "Error: claude native binary not installed." >&2\nexit 126\n';

/** npm's launcher for a package's program, as cmd-shim 8 (npm 11) writes it. */
const npmLauncher = (target: string) =>
  [
    "@ECHO off",
    "GOTO start",
    ":find_dp0",
    "SET dp0=%~dp0",
    "EXIT /b",
    ":start",
    "SETLOCAL",
    "CALL :find_dp0",
    `"%dp0%\\${target}"   %*`,
    "",
  ].join("\r\n");

/** pnpm's, as @zkochan/cmd-shim writes it: pnpm 11's global one sets no NODE_PATH. */
const pnpmLauncher = (target: string, nodePath?: string) =>
  [
    "@SETLOCAL",
    ...(nodePath === undefined
      ? []
      : [
          "@IF NOT DEFINED NODE_PATH (",
          `  @SET "NODE_PATH=${nodePath}"`,
          ") ELSE (",
          `  @SET "NODE_PATH=${nodePath};%NODE_PATH%"`,
          ")",
        ]),
    `@"%~dp0\\${target}"   %*`,
    "",
  ].join("\r\n");

const PACKAGE = "node_modules\\@anthropic-ai\\claude-code";
const PROGRAM_IN_PACKAGE = `${PACKAGE}\\bin\\claude.exe`;

/** npm's global install under `profile`: its launcher, and the program in its package. */
function npmGlobal(profile: string) {
  const folder = `${profile}\\AppData\\Roaming\\npm`;
  return {
    folder,
    program: `${folder}\\${PROGRAM_IN_PACKAGE}`,
    files: {
      [`${folder}\\claude.cmd`]: npmLauncher(PROGRAM_IN_PACKAGE),
      [`${folder}\\claude.ps1`]: "made-up PowerShell launcher",
      [`${folder}\\claude`]: "made-up sh launcher",
      [`${folder}\\${PROGRAM_IN_PACKAGE}`]: PROGRAM,
    } as Record<string, string | Uint8Array>,
  };
}

/**
 * pnpm 11's global install under `profile`: its launcher in its home's `bin`, the install's folder
 * in `global\v11`, and the package itself in the home's store, where a junction leads.
 */
function pnpm11Global(profile: string) {
  const home = `${profile}\\AppData\\Local\\pnpm`;
  const install = `${home}\\global\\v11\\34d722-1a2aaffa73f`;
  const stored = `${home}\\store\\v11\\links\\@anthropic-ai\\claude-code\\2.1.358\\e4885ec6\\${PACKAGE}`;
  return {
    folder: `${home}\\bin`,
    program: `${stored}\\bin\\claude.exe`,
    files: {
      [`${home}\\bin\\claude.cmd`]: pnpmLauncher(
        `..\\global\\v11\\34d722-1a2aaffa73f\\${PROGRAM_IN_PACKAGE}`,
      ),
      [`${install}\\package.json`]: "{}",
      [`${stored}\\bin\\claude.exe`]: PROGRAM,
    } as Record<string, string | Uint8Array>,
    links: { [`${install}\\${PACKAGE}`]: stored },
  };
}

/** pnpm 10's: launchers in its home, packages in `global\5`, each a junction into `.pnpm`. */
function pnpm10Global(profile: string) {
  const home = `${profile}\\AppData\\Local\\pnpm`;
  const modules = `${home}\\global\\5\\node_modules`;
  const stored = `${modules}\\.pnpm\\@anthropic-ai+claude-code@2.1.358\\${PACKAGE}`;
  return {
    folder: home,
    program: `${stored}\\bin\\claude.exe`,
    files: {
      [`${home}\\claude.cmd`]: pnpmLauncher(
        `global\\5\\${PROGRAM_IN_PACKAGE}`,
        `${modules}\\.pnpm\\node_modules`,
      ),
      [`${stored}\\bin\\claude.exe`]: PROGRAM,
    } as Record<string, string | Uint8Array>,
    links: { [`${modules}\\@anthropic-ai\\claude-code`]: stored },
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

// Codex on Windows (#2108): npm's or pnpm's `codex.cmd` starts Codex's own Node script, which
// starts the program in Codex's package for this processor. The look follows the same way and
// starts that program directly, with what the script would set. Made-up files, as above.

/** npm's launcher for a package's Node script, as cmd-shim 8 (npm 11) writes it. */
const npmScriptLauncher = (target: string) =>
  [
    "@ECHO off",
    "GOTO start",
    ":find_dp0",
    "SET dp0=%~dp0",
    "EXIT /b",
    ":start",
    "SETLOCAL",
    "CALL :find_dp0",
    "",
    'IF EXIST "%dp0%\\node.exe" (',
    '  SET "_prog=%dp0%\\node.exe"',
    ") ELSE (",
    '  SET "_prog=node"',
    "  SET PATHEXT=%PATHEXT:;.JS;=;%",
    ")",
    "",
    `endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\${target}" %*`,
    "",
  ].join("\r\n");

/**
 * npm 12's, as cmd-shim 9.0.2 writes it: the same, but PATHEXT is set on the last line, for the
 * one command it starts.
 */
const npm12ScriptLauncher = (target: string) =>
  [
    "@ECHO off",
    "GOTO start",
    ":find_dp0",
    "SET dp0=%~dp0",
    "EXIT /b",
    ":start",
    "SETLOCAL",
    "CALL :find_dp0",
    "",
    'IF EXIST "%dp0%\\node.exe" (',
    '  SET "_prog=%dp0%\\node.exe"',
    ") ELSE (",
    '  SET "_prog=node"',
    ")",
    "",
    `endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & set PATHEXT=%PATHEXT:;.JS;=;% & "%_prog%"  "%dp0%\\${target}" %*`,
    "",
  ].join("\r\n");

/**
 * pnpm's, as @zkochan/cmd-shim 9 (pnpm 11) writes it, with or without `NODE_PATH`. pnpm 12 writes
 * the same text for a target with no `%`, `!` or letter outside ASCII, as a global one is.
 */
const pnpmScriptLauncher = (target: string, nodePath?: string, other = target) =>
  [
    "@SETLOCAL",
    ...(nodePath === undefined
      ? []
      : [
          "@IF NOT DEFINED NODE_PATH (",
          `  @SET "NODE_PATH=${nodePath}"`,
          ") ELSE (",
          `  @SET "NODE_PATH=${nodePath};%NODE_PATH%"`,
          ")",
        ]),
    '@IF EXIST "%~dp0\\node.exe" (',
    `  "%~dp0\\node.exe"  "%~dp0\\${target}" %*`,
    ") ELSE (",
    "  @SET PATHEXT=%PATHEXT:;.JS;=;%",
    `  node  "%~dp0\\${other}" %*`,
    ")",
    "",
  ].join("\r\n");

const CODEX_PACKAGE = "node_modules\\@openai\\codex";
const CODEX_SCRIPT = `${CODEX_PACKAGE}\\bin\\codex.js`;
const X64_PROGRAM = "vendor\\x86_64-pc-windows-msvc\\bin\\codex.exe";
const ARM64_PROGRAM = "vendor\\aarch64-pc-windows-msvc\\bin\\codex.exe";

/** A made-up Windows computer for Codex, with an x64 processor unless another is named. */
const codexHost = (files: WindowsFiles, arch = "x64"): CodexHost => ({
  platform: "win32",
  arch,
  files,
});

/**
 * npm's global install of Codex under `profile`: its launcher, Codex's script, and its platform
 * package for x64 inside Codex's own package, as npm puts a global package's dependencies.
 */
function npmCodex(profile: string) {
  const folder = `${profile}\\AppData\\Roaming\\npm`;
  const root = `${folder}\\${CODEX_PACKAGE}`;
  const platform = `${root}\\node_modules\\@openai\\codex-win32-x64`;
  return {
    folder,
    root,
    program: `${platform}\\${X64_PROGRAM}`,
    files: {
      [`${folder}\\codex.cmd`]: npmScriptLauncher(CODEX_SCRIPT),
      [`${folder}\\codex.ps1`]: "made-up PowerShell launcher",
      [`${folder}\\codex`]: "made-up sh launcher",
      [`${folder}\\${CODEX_SCRIPT}`]: "made-up script",
      [`${root}\\package.json`]: "{}",
      [`${platform}\\package.json`]: "{}",
      [`${platform}\\${X64_PROGRAM}`]: PROGRAM,
    } as Record<string, string | Uint8Array>,
  };
}

/**
 * pnpm 11's: its launcher in its home's `bin`, the install's folder in `global\v11`, and both
 * packages in its store, a junction leading to Codex's and another, beside it, to the platform's.
 */
function pnpm11Codex(profile: string) {
  const home = `${profile}\\AppData\\Local\\pnpm`;
  const install = `${home}\\global\\v11\\3880d7-1a2ab3e9cf5`;
  const root = `${home}\\store\\v11\\links\\@openai\\codex\\0.180.0\\44583ad5\\${CODEX_PACKAGE}`;
  const platform = `${home}\\store\\v11\\links\\@openai\\codex\\0.180.0-win32-x64\\4e63ec4e\\${CODEX_PACKAGE}`;
  return {
    folder: `${home}\\bin`,
    root,
    program: `${platform}\\${X64_PROGRAM}`,
    files: {
      [`${home}\\bin\\codex.cmd`]: pnpmScriptLauncher(
        `..\\global\\v11\\3880d7-1a2ab3e9cf5\\${CODEX_SCRIPT}`,
      ),
      [`${install}\\node_modules\\.modules.yaml`]: "made up",
      [`${root}\\bin\\codex.js`]: "made-up script",
      [`${platform}\\package.json`]: "{}",
      [`${platform}\\${X64_PROGRAM}`]: PROGRAM,
    } as Record<string, string | Uint8Array>,
    links: {
      [`${install}\\${CODEX_PACKAGE}`]: root,
      [`${win32.dirname(root)}\\codex-win32-x64`]: platform,
    },
  };
}

/** pnpm 10's: its launcher in its home, setting NODE_PATH, and each package a junction into `.pnpm`. */
function pnpm10Codex(profile: string) {
  const home = `${profile}\\AppData\\Local\\pnpm`;
  const modules = `${home}\\global\\5\\node_modules`;
  const root = `${modules}\\.pnpm\\@openai+codex@0.180.0\\${CODEX_PACKAGE}`;
  const platform = `${modules}\\.pnpm\\@openai+codex@0.180.0-win32-x64\\${CODEX_PACKAGE}`;
  return {
    folder: home,
    root,
    program: `${platform}\\${X64_PROGRAM}`,
    files: {
      [`${home}\\codex.cmd`]: pnpmScriptLauncher(
        `global\\5\\${CODEX_SCRIPT}`,
        `${modules}\\.pnpm\\node_modules`,
      ),
      [`${root}\\bin\\codex.js`]: "made-up script",
      [`${platform}\\package.json`]: "{}",
      [`${platform}\\${X64_PROGRAM}`]: PROGRAM,
    } as Record<string, string | Uint8Array>,
    links: {
      [`${modules}\\@openai\\codex`]: root,
      [`${win32.dirname(root)}\\codex-win32-x64`]: platform,
    },
  };
}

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

describe("#2108: Codex on macOS and Linux", () => {
  it.each(["darwin", "linux"] as const)(
    "#2108: %s finds and starts Codex as before, and never reads a Windows launcher",
    async (platform) => {
      const dir = tempDir("windows-find-posix-");
      const files = madeUp(npmCodex("C:\\Users\\sam").files);
      const host: CodexHost = { platform, arch: "x64", files };
      expect(await findCodex({ PATH: dir }, undefined, host)).toBeUndefined();
      writeFileSync(join(dir, "codex.cmd"), npmScriptLauncher(CODEX_SCRIPT), { mode: 0o755 });
      expect(await findCodex({ PATH: dir }, undefined, host)).toBeUndefined();
      writeFileSync(join(dir, "codex"), "#!/bin/sh\n", { mode: 0o755 });
      expect(await findCodexProgram({ PATH: dir }, undefined, host)).toEqual({
        path: join(dir, "codex"),
      });
      // A start leaves the name to the system's own search of the PATH, with nothing added.
      const env = { PATH: dir, CODEX_MANAGED_BY_NPM: "0", OSC7577_TOKEN: "pane" };
      const codex = await codexToStart(env, undefined, host);
      expect(codex).toEqual({ path: "codex" });
      expect(codexLaunch(codexInput(env), codex)).toEqual({
        command: "codex",
        args: ["app-server"],
        cwd: BOT,
        env,
      });
      expect(codexToolServerList(codexInput(env), codex).command).toBe("codex");
      expect(imageLaunch({ ...codexInput(env), prompt: "?", model: "m" }, [], codex).command).toBe(
        "codex",
      );
      expect(files.asked).toEqual([]);
    },
  );
});

// On this computer's own disk, with a copy of Node in Codex's program's place, since a stand-in
// has to be a real Windows program to start. Only Windows.
describe.runIf(process.platform === "win32")("#2108: Codex on Windows' own disk", () => {
  const standIn = (path: string) => {
    mkdirSync(win32.dirname(path), { recursive: true });
    try {
      linkSync(process.execPath, path);
    } catch {
      copyFileSync(process.execPath, path);
    }
  };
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
  const ARGS = ["a & b", "100%PATH%", "^caret^", 'say "hi"', "ユーザー", "trailing\\"];
  const host = { ...THIS_CODEX_HOST, arch: "x64" };

  it("#2108: Codex from npm under a profile with spaces, &, %, ^ and non-Latin letters is started itself, every argument intact, with its launcher's environment", async () => {
    const profile = join(tempDir("windows-find-"), "Zoë & Ünal 100% ^ユーザー");
    const npm = npmCodex(profile);
    write(npm.files);
    const env = { ...process.env, Path: `C:\\Windows\\System32;${npm.folder}` } as Record<
      string,
      string
    >;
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

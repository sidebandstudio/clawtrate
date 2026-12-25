// Finding Claude Code on Windows when npm or pnpm installed it (#2108). Most cases pass the
// platform in and look at made-up files, so they run on any system and nothing is ever run. The
// last ones make the same installs on this computer's disk and run only on Windows.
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
import { LAUNCHER_MAX_BYTES, type WindowsFiles } from "../src/find.ts";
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
    isFile: (path) => {
      asked.push(path);
      return file(path) !== undefined;
    },
    real: (path) => {
      asked.push(path);
      return real(path);
    },
    head: (path, length) => {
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

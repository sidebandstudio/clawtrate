// Finding Claude Code on Windows when npm or pnpm installed it (#2108). The cases pass the
// platform in and look at made-up files, so they run on any system and nothing is ever run.
// find.windows.test.ts makes the same installs on Windows' own disk.
import { writeFileSync } from "node:fs";
import { join, win32 } from "node:path";
import { describe, expect, it } from "vitest";
import { findClaude } from "../src/claude/launch.ts";
import { LAUNCHER_MAX_BYTES, type WindowsFiles } from "../src/find.ts";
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
} from "./windows-installs.ts";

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

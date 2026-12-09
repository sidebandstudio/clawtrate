// Finding Claude Code and Codex on a made-up Windows computer: only the files given exist, and
// nothing on this one is looked at. Names match whatever their case, as Windows' do.
import { describe, expect, it } from "vitest";
import { findClaude } from "../src/claude/launch.ts";
import type { LaunchHost } from "../src/find.ts";
import { sameProgram, signInProgram } from "../src/sign-in.ts";

const windows = (files: Record<string, string> = {}): LaunchHost => {
  const at = (path: string) =>
    Object.entries(files).find(([file]) => file.toLowerCase() === path.toLowerCase());
  return {
    platform: "win32",
    exists: (path) => at(path) !== undefined,
    read: (path) => at(path)?.[1],
  };
};

const NPM = "C:\\made\\up\\person\\AppData\\Roaming\\npm";
const LINKS = "C:\\made\\up\\person\\AppData\\Local\\Microsoft\\WinGet\\Links";
const PNPM = "C:\\made\\up\\person\\AppData\\Local\\pnpm";
const env = { Path: `C:\\Tools;${NPM};${LINKS};${PNPM}`, PATHEXT: ".COM;.EXE;.BAT;.CMD" };
const PACKAGE = "node_modules\\@anthropic-ai\\claude-code";

describe("Claude Code on Windows", () => {
  it("is the native claude.exe on the PATH", async () => {
    const host = windows({ "C:\\Tools\\claude.EXE": "", [`${NPM}\\claude.cmd`]: "" });
    expect(await findClaude(env, undefined, host)).toBe("C:\\Tools\\claude.EXE");
  });

  it("takes each kind of launcher to the program in its package, never the launcher", async () => {
    const npmProgram = `${NPM}\\${PACKAGE}\\bin\\claude.exe`;
    const npmScript = `${NPM}\\${PACKAGE}\\cli.js`;
    const winget = `C:\\made\\up\\person\\AppData\\Local\\Microsoft\\WinGet\\Packages\\Anthropic.ClaudeCode_Microsoft.Winget.Source_8wekyb3d8bbwe\\claude.exe`;
    const pnpmProgram = `C:\\made\\up\\person\\AppData\\Local\\global\\v11\\a1b2\\${PACKAGE}\\bin\\claude.exe`;
    const pnpmLine = `@SETLOCAL\r\n@"%~dp0\\..\\global\\v11\\a1b2\\${PACKAGE}\\bin\\claude.exe"   %*\r\n`;
    const cases: [Record<string, string>, string][] = [
      [{ [`${NPM}\\claude.cmd`]: "", [npmProgram]: "", [npmScript]: "" }, npmProgram],
      [{ [`${NPM}\\claude.cmd`]: "", [npmScript]: "" }, npmScript],
      [{ [`${LINKS}\\claude.cmd`]: "", [winget]: "" }, winget],
      [{ [`${PNPM}\\claude.CMD`]: pnpmLine, [pnpmProgram]: "" }, pnpmProgram],
    ];
    for (const [files, program] of cases) {
      expect(await findClaude(env, undefined, windows(files))).toBe(program);
    }
    // An explicit launcher is taken to its program the same way.
    const explicit = windows({ [`${NPM}\\claude.cmd`]: "", [npmProgram]: "" });
    expect(await findClaude(env, `${NPM}\\claude.cmd`, explicit)).toBe(npmProgram);
  });

  it("finds nothing for a launcher that points outside its folder, or at nothing", async () => {
    const outside = `C:\\made\\elsewhere\\${PACKAGE}\\bin\\claude.exe`;
    const cases: Record<string, string>[] = [
      // Out of the folder the launcher's folder sits in.
      {
        [`${PNPM}\\claude.cmd`]: `@"%~dp0\\..\\..\\..\\..\\elsewhere\\${PACKAGE}\\bin\\claude.exe" %*\r\n`,
        [outside]: "",
      },
      // Inside it, but another program.
      {
        [`${PNPM}\\claude.cmd`]: `@"%~dp0\\..\\tools\\other.exe" %*\r\n`,
        "C:\\made\\up\\person\\AppData\\Local\\tools\\other.exe": "",
      },
      // A listed entry that is not there.
      { [`${NPM}\\claude.cmd`]: "" },
      { [`${PNPM}\\claude.cmd`]: `@"%~dp0\\..\\global\\${PACKAGE}\\bin\\claude.exe" %*\r\n` },
    ];
    for (const files of cases) {
      await expect(findClaude(env, undefined, windows(files))).rejects.toThrow(
        "Claude Code is not installed: there is no `claude` on the PATH",
      );
    }
  });
});

describe("a sign-in's program", () => {
  it("is the program a session starts, and on Windows never a launcher", async () => {
    const npmProgram = `${NPM}\\${PACKAGE}\\bin\\claude.exe`;
    const both = windows({ [`${NPM}\\claude.cmd`]: "", [npmProgram]: "" });
    expect(await signInProgram("claude", env, both)).toBe(npmProgram);
    // A script the SDK runs with Node is no program a sign-in starts.
    const script = windows({ [`${NPM}\\claude.cmd`]: "", [`${NPM}\\${PACKAGE}\\cli.js`]: "" });
    expect(await signInProgram("claude", env, script)).toBeUndefined();
    expect(await signInProgram("codex", env, windows({ [`${NPM}\\codex.cmd`]: "" }))).toBe(
      undefined,
    );
    expect(await signInProgram("codex", env, windows({ "C:\\Tools\\codex.exe": "" }))).toBe(
      // As PATHEXT spells it.
      "C:\\Tools\\codex.EXE",
    );
    expect(await signInProgram("codex", env, windows())).toBeUndefined();
  });

  it("is compared as Windows compares paths, and exactly elsewhere", () => {
    const program = "C:\\Tools\\claude.exe";
    expect(sameProgram("c:/tools/CLAUDE.EXE", program, "win32")).toBe(true);
    expect(sameProgram("C:\\Tools\\.\\claude.exe", program, "win32")).toBe(true);
    expect(sameProgram("C:\\Tools\\claude.exe.cmd", program, "win32")).toBe(false);
    expect(sameProgram("C:\\Tools\\other.exe", program, "win32")).toBe(false);
    expect(sameProgram("/usr/bin/Claude", "/usr/bin/claude", "linux")).toBe(false);
    expect(sameProgram("/usr/bin/claude", "/usr/bin/claude", "darwin")).toBe(true);
  });
});

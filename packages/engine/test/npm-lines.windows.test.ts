// The lines Clawtrate shows on Windows for programs npm installs (#8657), run as a person would in
// Windows' own PowerShell with its default rule, which blocks every script. That rule is set for
// each PowerShell started here and for nothing else. npm and the programs are made-up files in a
// temporary folder on the PATH, laid out as npm leaves them: a `.ps1` and a `.cmd` beside each
// other. The folder PowerShell is in has files of the same names, as a downloaded project could,
// and none of them may run. No real npm runs. Elsewhere these cases are skipped.
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { installLine, signInCommand } from "../src/agents/installers.ts";

const SYSTEM = join(process.env.SystemRoot ?? "C:\\Windows", "System32");
const NAMES = ["npm", "opencode", "copilot", "claude", "codex"];

/** Each program in `folder` as npm leaves it, saying `who` it is and the words it was given. */
function place(folder: string, who: string) {
  for (const name of NAMES) {
    writeFileSync(join(folder, `${name}.ps1`), `"script of ${who} ${name} $args"\r\n`);
    writeFileSync(join(folder, `${name}.cmd`), `@echo off\r\necho ${who} ${name} %*\r\n`);
  }
}

/**
 * What `line` prints in that PowerShell, in a folder with its own files of the programs' names, with
 * only the folder that `fill` fills and Windows' own on the PATH, and `more` in its environment.
 */
function run(
  line: string,
  fill = (folder: string) => place(folder, "program"),
  more: Record<string, string> = {},
) {
  const folder = tempDir("npm-lines-");
  fill(folder);
  const here = tempDir("project-");
  place(here, "the project's");
  // What a copy of Node.js under a program's name runs for its first word.
  writeFileSync(join(here, "auth"), 'console.log("exe auth", ...process.argv.slice(2));');
  const { stdout, stderr, error } = spawnSync(
    join(SYSTEM, "WindowsPowerShell", "v1.0", "powershell.exe"),
    ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Restricted", "-Command", line],
    {
      cwd: here,
      encoding: "utf8",
      env: {
        SystemRoot: process.env.SystemRoot,
        ComSpec: join(SYSTEM, "cmd.exe"),
        Path: `${folder};${SYSTEM}`,
        PATHEXT: ".COM;.EXE;.BAT;.CMD",
        ...more,
      },
      timeout: 60_000,
    },
  );
  expect(error).toBeUndefined();
  // PowerShell breaks its error's lines anywhere to fit a window's width.
  return { stdout: stdout.trim(), stderr: stderr.replace(/\s/gu, "") };
}

/** Where the look finds a program that npm installed. */
const NPM = "C:\\npm\\node_modules\\made-up\\program.exe";

describe.runIf(process.platform === "win32")(
  "npm's lines in PowerShell with its default rule",
  () => {
    it.each([
      [
        installLine("opencode", "win32")!,
        "npm install -g --allow-scripts=opencode-ai opencode-ai@1",
      ],
      [installLine("copilot", "win32")!, "npm install -g @github/copilot@1"],
      [signInCommand("opencode", "win32"), "opencode auth login"],
      [signInCommand("copilot", "win32"), "copilot login"],
      [signInCommand("claude", "win32", NPM), "claude auth login"],
      [signInCommand("codex", "win32", NPM), "codex login"],
    ])(
      "#8657: `%s` starts the program, with every word as shown",
      (line, started) => {
        expect(run(line)).toEqual({ stdout: `program ${started}`, stderr: "" });
      },
      90_000,
    );

    it("#8657: OpenCode's sign-in line starts an `.exe` that is alone on the PATH, never the `.cmd` in the current folder", () => {
      const line = signInCommand("opencode", "win32");
      const exe = (folder: string) => copyFileSync(process.execPath, join(folder, "opencode.exe"));
      expect(run(line, exe)).toEqual({ stdout: "exe auth login", stderr: "" });
    }, 90_000);

    it.each(["npm install -g opencode-ai@1", "opencode auth login"])(
      "#8657: `%s`, the plain line, is blocked there and starts nothing",
      (line) => {
        const { stdout, stderr } = run(line);
        expect(stdout).toBe("");
        expect(stderr).toContain(".ps1");
      },
      90_000,
    );

    it("#8994: Claude Code's line starts the program in the person's own folder, which isn't on the PATH, with its words", () => {
      const USERPROFILE = join(tempDir("person-"), "Zoë Ünal & 100%");
      const bin = join(USERPROFILE, ".local", "bin");
      mkdirSync(bin, { recursive: true });
      const program = join(bin, "claude.exe");
      copyFileSync(process.execPath, program);
      const line = signInCommand("claude", "win32", program, { USERPROFILE });
      expect(line).not.toContain(USERPROFILE);
      expect(run(line, undefined, { USERPROFILE })).toEqual({
        stdout: "exe auth login",
        stderr: "",
      });
    }, 90_000);
  },
);

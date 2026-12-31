// The lines Clawtrate shows on Windows for programs npm installs (#8657), and those that update a
// program there (#8992), run as a person would in Windows' own PowerShell with its default rule,
// which blocks every script. That rule is set for each PowerShell started here and for nothing else.
// npm and the programs are made-up files in a temporary folder, laid out as npm leaves them: a `.ps1`
// and a `.cmd` beside each other. No real npm runs. Elsewhere these cases are skipped.
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { installLine, signInCommand } from "../src/agents/installers.ts";
import { copyOnWindows } from "../src/agents/update.ts";

const SYSTEM = join(process.env.SystemRoot ?? "C:\\Windows", "System32");
const NAMES = ["npm", "opencode", "copilot", "claude", "codex"];

/** The line that updates the copy of `agent` at `program`, for a person whose folder is `home`. */
const updateLine = async (
  agent: "claude" | "codex" | "opencode",
  program: string,
  home = "C:\\made-up",
) => {
  const env = { USERPROFILE: home, APPDATA: `${home}\\Roaming`, LOCALAPPDATA: `${home}\\Local` };
  const real = { realpath: async (path: string) => path };
  return (await copyOnWindows(agent, "1.0.0", `${home}\\${program}`, env, home, real))!.line!;
};
const NPM = "Roaming\\npm\\node_modules";

/** What `line` prints in that PowerShell, with only the made-up files and Windows' own on the PATH. */
function run(line: string, folder = tempDir("npm-lines-")) {
  for (const name of NAMES) {
    writeFileSync(join(folder, `${name}.ps1`), `"script ${name} $args"\r\n`);
    writeFileSync(join(folder, `${name}.cmd`), `@echo off\r\necho program ${name} %*\r\n`);
  }
  // WinGet has no script of its name.
  writeFileSync(join(folder, "winget.cmd"), "@echo off\r\necho program winget %*\r\n");
  const { stdout, stderr, error } = spawnSync(
    join(SYSTEM, "WindowsPowerShell", "v1.0", "powershell.exe"),
    ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Restricted", "-Command", line],
    {
      cwd: folder,
      encoding: "utf8",
      env: {
        SystemRoot: process.env.SystemRoot,
        ComSpec: join(SYSTEM, "cmd.exe"),
        Path: `${folder};${SYSTEM}`,
        PATHEXT: ".COM;.EXE;.BAT;.CMD",
        USERPROFILE: folder,
        APPDATA: join(folder, "Roaming"),
      },
      timeout: 60_000,
    },
  );
  expect(error).toBeUndefined();
  // PowerShell breaks its error's lines anywhere to fit a window's width.
  return { stdout: stdout.trim(), stderr: stderr.replace(/\s/gu, "") };
}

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
      [signInCommand("claude", "win32"), "claude auth login"],
      [signInCommand("codex", "win32"), "codex login"],
    ])(
      "#8657: `%s` starts the program, with every word as shown",
      (line, started) => {
        expect(run(line).stdout).toBe(`program ${started}`);
      },
      90_000,
    );

    it("#8992: the lines that update a copy from npm or WinGet start the program, with every word as shown", async () => {
      const winget =
        "Local\\Microsoft\\WinGet\\Packages\\Anthropic.ClaudeCode_Microsoft.Winget.Source_8wekyb3d8bbwe";
      // npm's folder is one word there, with a space in the person's name too.
      const folder = join(tempDir("npm-lines-"), "Made Up");
      mkdirSync(folder);
      const install = `npm install -g --prefix "${folder}\\Roaming\\npm"`;
      for (const [line, started] of [
        [
          await updateLine("claude", `${NPM}\\@anthropic-ai\\claude-code\\bin\\claude.exe`),
          `${install} --allow-scripts=@anthropic-ai/claude-code @anthropic-ai/claude-code@2`,
        ],
        [
          await updateLine("codex", `${NPM}\\@openai\\codex\\made-up\\codex.exe`),
          `${install} @openai/codex@0`,
        ],
        [
          await updateLine("opencode", `${NPM}\\opencode-ai\\bin\\opencode.exe`),
          `${install} --allow-scripts=opencode-ai opencode-ai@1`,
        ],
        [
          await updateLine("claude", `${winget}\\claude.exe`),
          "winget upgrade Anthropic.ClaudeCode",
        ],
      ] as const)
        expect(run(line, folder).stdout).toBe(`program ${started}`);
    }, 240_000);

    // Node.js stands in for the program: it runs `update.js` for the word `update`.
    it("#8992: the line for Claude Code from its installer starts the one in the person's folder", async () => {
      const folder = tempDir("npm-lines-");
      const bin = join(folder, ".local", "bin");
      mkdirSync(bin, { recursive: true });
      copyFileSync(process.execPath, join(bin, "claude.exe"));
      writeFileSync(join(folder, "update.js"), "console.log(process.execPath);");
      const line = await updateLine("claude", ".local\\bin\\claude.exe");
      expect(run(line, folder).stdout.toLowerCase()).toMatch(/\\\.local\\bin\\claude\.exe$/u);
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
  },
);

// The lines Clawtrate shows on Windows for programs npm installs (#8657), run as a person would in
// Windows' own PowerShell with its default rule, which blocks every script. That rule is set for
// each PowerShell started here and for nothing else. npm and the programs are made-up files in a
// temporary folder, laid out as npm leaves them: a `.ps1` and a `.cmd` beside each other. No real
// npm runs. Elsewhere these cases are skipped.
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { installLine, signInCommand } from "../src/agents/installers.ts";

const SYSTEM = join(process.env.SystemRoot ?? "C:\\Windows", "System32");
const NAMES = ["npm", "opencode", "copilot", "claude", "codex"];

/** What `line` prints in that PowerShell, with only the made-up files and Windows' own on the PATH. */
function run(line: string) {
  const folder = tempDir("npm-lines-");
  for (const name of NAMES) {
    writeFileSync(join(folder, `${name}.ps1`), `"script ${name} $args"\r\n`);
    writeFileSync(join(folder, `${name}.cmd`), `@echo off\r\necho program ${name} %*\r\n`);
  }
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

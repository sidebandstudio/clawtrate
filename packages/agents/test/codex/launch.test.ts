import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../../../test/temp-dir.ts";
import {
  CODEX_NOT_INSTALLED,
  codexLaunch,
  codexToStart,
  resolveOnWindows,
  TOOL_SERVER_TOKEN_VARIABLE,
  windowsCommand,
  type CodexHost,
  type LaunchHost,
} from "../../src/codex/launch.ts";
import type { WindowsFiles } from "../../src/find.ts";

/**
 * A made-up Windows computer: only these files exist, and nothing on this one is looked at. Its
 * names match whatever their case, as Windows' do.
 */
const windows = (...files: string[]): LaunchHost => ({
  platform: "win32",
  exists: (path) => files.some((file) => file.toLowerCase() === path.toLowerCase()),
});
const NPM = "C:\\Users\\person\\AppData\\Roaming\\npm";
const env = {
  Path: `C:\\Tools;${NPM}`,
  PATHEXT: ".COM;.EXE;.BAT;.CMD",
  ComSpec: "C:\\Windows\\System32\\cmd.exe",
};
const input = { cwd: "C:\\work", instructions: "", env };

/** The same made-up computer as Codex reads it, an x64 one. */
const codexWindows = (...files: string[]): CodexHost => {
  const found = (path: string) => files.find((file) => file.toLowerCase() === path.toLowerCase());
  const read: WindowsFiles = {
    isFile: async (path) => found(path) !== undefined,
    real: async (path) => found(path),
    head: async () => undefined,
  };
  return { platform: "win32", arch: "x64", files: read };
};

describe("starting Codex", () => {
  it("escapes what cmd.exe would read in an ACP agent's launcher's argument", () => {
    const resolved = resolveOnWindows("opencode", env, windows("C:\\Tools\\opencode.bat"));
    const launch = windowsCommand(
      resolved,
      ["acp", "-c", 'mcp_servers.clawtrate.url="http://127.0.0.1:1/mcp?a=1&b=2"'],
      env,
    );
    expect(launch.command).toBe("C:\\Windows\\System32\\cmd.exe");
    expect(launch.windowsVerbatimArguments).toBe(true);
    const line = launch.args[3]!;
    expect(line.startsWith('"C:\\Tools\\opencode.BAT ^"acp^" ^"-c^"')).toBe(true);
    expect(line).toContain("a=1^&b=2");
    expect(line).not.toMatch(/[^^][&|<>]/);
  });

  it("#2108: an ACP agent's program is looked for only in PATH folders that name their drive or share", () => {
    const relative = {
      ...env,
      Path: `.;bin;\\Tools;C:Tools;"C:\\Program Files\\OpenCode";C:\\Tools`,
    };
    const files = [
      "opencode.exe",
      "bin\\opencode.exe",
      "\\Tools\\opencode.exe",
      "C:Tools\\opencode.exe",
    ];
    expect(
      resolveOnWindows("opencode", relative, windows(...files, "C:\\Tools\\opencode.cmd")),
    ).toBe("C:\\Tools\\opencode.CMD");
    // A folder written in quotes is taken without them, as for Codex.
    expect(
      resolveOnWindows(
        "opencode",
        relative,
        windows(...files, "C:\\Program Files\\OpenCode\\opencode.exe"),
      ),
    ).toBe("C:\\Program Files\\OpenCode\\opencode.EXE");
    expect(resolveOnWindows("opencode", relative, windows(...files))).toBe("opencode");
  });

  it("starts a codex.exe directly", async () => {
    const codex = await codexToStart(env, undefined, codexWindows("C:\\Tools\\codex.EXE"));
    const launch = codexLaunch(input, codex);
    expect(launch).toEqual({
      command: "C:\\Tools\\codex.exe",
      args: ["app-server"],
      cwd: "C:\\work",
      env,
    });
  });

  it("#5623: starts the program found on the PATH elsewhere, never its bare name", async () => {
    const read = (): never => {
      throw new Error("a file was read");
    };
    const mac: CodexHost = {
      platform: "darwin",
      arch: "arm64",
      files: { isFile: read, real: read, head: read },
    };
    const folder = tempDir("codex-launch-");
    const program = join(folder, "codex");
    await expect(codexToStart({ PATH: folder }, undefined, mac)).rejects.toThrow(
      CODEX_NOT_INSTALLED,
    );
    writeFileSync(program, "#!/bin/sh\n", { mode: 0o755 });
    const codex = await codexToStart({ PATH: folder }, undefined, mac);
    expect(codexLaunch(input, codex).command).toBe(program);
  });

  it("hides the tool server's token from the commands the agent runs", () => {
    const launch = codexLaunch(
      { ...input, toolServer: { url: "http://127.0.0.1:1/mcp", bearerToken: "secret" } },
      { path: "codex" },
    );
    expect(launch.args).toContain(`shell_environment_policy.set.${TOOL_SERVER_TOKEN_VARIABLE}=""`);
    expect(launch.args.join(" ")).not.toContain("secret");
    expect(launch.env[TOOL_SERVER_TOKEN_VARIABLE]).toBe("secret");
  });
});

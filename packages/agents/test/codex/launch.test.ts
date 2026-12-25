import { describe, expect, it } from "vitest";
import {
  codexLaunch,
  resolveOnWindows,
  THIS_CODEX_HOST,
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
    isFile: (path) => found(path) !== undefined,
    real: found,
    head: () => undefined,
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

  it("starts a codex.exe directly", () => {
    const launch = codexLaunch(input, undefined, codexWindows("C:\\Tools\\codex.EXE"));
    expect(launch).toEqual({
      command: "C:\\Tools\\codex.exe",
      args: ["app-server"],
      cwd: "C:\\work",
      env,
    });
  });

  it("leaves the command to the system elsewhere", () => {
    const mac: CodexHost = { ...THIS_CODEX_HOST, platform: "darwin" };
    expect(codexLaunch(input, undefined, mac).command).toBe("codex");
  });

  it("hides the tool server's token from the commands the agent runs", () => {
    const launch = codexLaunch(
      { ...input, toolServer: { url: "http://127.0.0.1:1/mcp", bearerToken: "secret" } },
      undefined,
      { ...THIS_CODEX_HOST, platform: "darwin" },
    );
    expect(launch.args).toContain(`shell_environment_policy.set.${TOOL_SERVER_TOKEN_VARIABLE}=""`);
    expect(launch.args.join(" ")).not.toContain("secret");
    expect(launch.env[TOOL_SERVER_TOKEN_VARIABLE]).toBe("secret");
  });
});

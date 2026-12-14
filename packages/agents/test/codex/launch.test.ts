import { describe, expect, it } from "vitest";
import {
  codexLaunch,
  TOOL_SERVER_TOKEN_VARIABLE,
  type LaunchHost,
} from "../../src/codex/launch.ts";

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

describe("starting Codex", () => {
  it("runs an npm-installed codex.cmd through cmd.exe, every argument quoted", () => {
    const launch = codexLaunch(input, undefined, windows(`${NPM}\\codex.cmd`));
    expect(launch).toMatchObject({
      command: "C:\\Windows\\System32\\cmd.exe",
      args: ["/d", "/s", "/c", `"${NPM}\\codex.CMD ^^^"app-server^^^""`],
      windowsVerbatimArguments: true,
    });
  });

  it("escapes what cmd.exe would read in an argument", () => {
    const launch = codexLaunch(
      { ...input, toolServer: { url: "http://127.0.0.1:1/mcp?a=1&b=2", bearerToken: "t" } },
      undefined,
      windows("C:\\Tools\\codex.bat"),
    );
    const line = launch.args[3]!;
    expect(line.startsWith('"C:\\Tools\\codex.BAT ^"app-server^" ^"-c^"')).toBe(true);
    expect(line).toContain("a=1^&b=2");
    expect(line).not.toMatch(/[^^][&|<>]/);
  });

  it("starts a codex.exe directly", () => {
    const launch = codexLaunch(input, undefined, windows("C:\\Tools\\codex.EXE"));
    expect(launch).toEqual({
      command: "C:\\Tools\\codex.EXE",
      args: ["app-server"],
      cwd: "C:\\work",
      env,
    });
  });

  it("leaves the command to the system elsewhere, and when nothing is found", () => {
    const mac: LaunchHost = { platform: "darwin", exists: () => expect.fail("looked") };
    expect(codexLaunch(input, undefined, mac).command).toBe("codex");
    expect(codexLaunch(input, undefined, windows()).command).toBe("codex");
  });

  it("hides the tool server's token from the commands the agent runs", () => {
    const launch = codexLaunch(
      { ...input, toolServer: { url: "http://127.0.0.1:1/mcp", bearerToken: "secret" } },
      undefined,
      { platform: "darwin", exists: () => false },
    );
    expect(launch.args).toContain(`shell_environment_policy.set.${TOOL_SERVER_TOKEN_VARIABLE}=""`);
    expect(launch.args.join(" ")).not.toContain("secret");
    expect(launch.env[TOOL_SERVER_TOKEN_VARIABLE]).toBe("secret");
  });
});

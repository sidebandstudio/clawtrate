import { describe, expect, it } from "vitest";
import { codexLaunch, TOOL_SERVER_TOKEN_VARIABLE } from "../../src/codex/launch.ts";

const NPM = "C:\\Users\\person\\AppData\\Roaming\\npm";
const env = {
  Path: `C:\\Tools;${NPM}`,
  PATHEXT: ".COM;.EXE;.BAT;.CMD",
  ComSpec: "C:\\Windows\\System32\\cmd.exe",
};
const input = { cwd: "C:\\work", instructions: "", env };

describe("starting Codex", () => {
  it("starts the program it is given as it is, never through cmd.exe", () => {
    expect(codexLaunch(input, "C:\\Tools\\codex.exe")).toEqual({
      command: "C:\\Tools\\codex.exe",
      args: ["app-server"],
      cwd: "C:\\work",
      env,
    });
  });

  it("gives a recording's transport the name, which it never looks for", () => {
    expect(codexLaunch(input).command).toBe("codex");
  });

  it("hides the tool server's token from the commands the agent runs", () => {
    const launch = codexLaunch({
      ...input,
      toolServer: { url: "http://127.0.0.1:1/mcp", bearerToken: "secret" },
    });
    expect(launch.args).toContain(`shell_environment_policy.set.${TOOL_SERVER_TOKEN_VARIABLE}=""`);
    expect(launch.args.join(" ")).not.toContain("secret");
    expect(launch.env[TOOL_SERVER_TOKEN_VARIABLE]).toBe("secret");
  });
});

// A program npm installs on Windows while the engine runs (#8657), on a made-up computer: npm's own
// folder and Node.js's are on the PATH the engine gives its agents, after the person's own, so Check
// again finds the program with no restart. So are WinGet's two folders for Claude Code (#8990). Nothing is installed or started here. The lines a person
// copies are run in Windows' own PowerShell in npm-lines.windows.test.ts.
import { join } from "node:path";
import { AcpAdapter, findClaude, OPENCODE } from "@clawtrate/agents";
import { describe, expect, it, onTestFinished } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { ScriptedAcp } from "../../agents/test/acp/scripted.ts";
import { windowsSignInProgram } from "../src/agents/windows-sign-in.ts";
import { startEngine, type ShellAgent } from "../src/index.ts";
import { ownEnvironment } from "../src/real.ts";
import { manualClock, owner, SECRET, type Frame } from "./socket.ts";

const HOME = "D:\\People\\sam";
/** The folders after the person's own `D:\Tools` on the PATH, with these variables. */
const added = (variables: Record<string, string>, Path = "D:\\Tools") =>
  ownEnvironment({ Path, ...variables }, "win32", HOME).Path!.split(";");
const INSTALLERS = [
  `${HOME}\\.local\\bin`,
  `${HOME}\\AppData\\Local\\Programs\\OpenAI\\Codex\\bin`,
];

describe("npm's and Node.js's folders on the agents' PATH on Windows", () => {
  it("#8657: come last, after the person's own PATH, from the variables that name them", () => {
    const variables = { AppData: "E:\\Roaming", ProgramFiles: "C:\\Program Files" };
    const both = ["E:\\Roaming\\npm", "C:\\Program Files\\nodejs"];
    expect(added(variables)).toEqual(["D:\\Tools", ...INSTALLERS, ...both]);
    // One the person's PATH has stays where it is there, once.
    expect(added(variables, "c:\\program files\\nodejs\\;D:\\Tools")).toEqual([
      "c:\\program files\\nodejs\\",
      "D:\\Tools",
      ...INSTALLERS,
      both[0],
    ]);
  });

  it.each(["", "  ", "Roaming", ".\\Roaming", "\\Roaming", "E:Roaming"])(
    "#8657: a folder whose variable is %j is left out, and so is one with no variable",
    (value) => {
      const alone = ["D:\\Tools", ...INSTALLERS];
      expect(added({})).toEqual(alone);
      expect(added({ APPDATA: value, ProgramFiles: value })).toEqual(alone);
      expect(added({ APPDATA: value, ProgramFiles: "C:\\Programs" })).toEqual([
        ...alone,
        "C:\\Programs\\nodejs",
      ]);
    },
  );

  it.each(["darwin", "linux"] as const)("#8657: are on no PATH on %s", (platform) => {
    const env = { PATH: "/a", APPDATA: "/roaming", ProgramFiles: "/programs" };
    expect(ownEnvironment(env, platform, "/people/sam").PATH).toBe(
      "/a:/people/sam/.local/bin:/people/sam/.opencode/bin",
    );
  });
});

describe("WinGet's folders on the agents' PATH on Windows", () => {
  const LOCAL = "E:\\Local";
  const LINKS = `${LOCAL}\\Microsoft\\WinGet\\Links`;
  const PACKAGE = `${LOCAL}\\Microsoft\\WinGet\\Packages\\Anthropic.ClaudeCode_Microsoft.Winget.Source_8wekyb3d8bbwe`;

  it("#8990: they come last, after the person's own PATH, from their variable alone", () => {
    const codex = `${LOCAL}\\Programs\\OpenAI\\Codex\\bin`;
    const npm = "E:\\Roaming\\npm";
    expect(added({ LocalAppData: LOCAL, APPDATA: "E:\\Roaming" })).toEqual([
      "D:\\Tools",
      INSTALLERS[0],
      codex,
      npm,
      LINKS,
      PACKAGE,
    ]);
    expect(added({ LocalAppData: LOCAL }, `${LINKS.toLowerCase()}\\`)).toEqual([
      `${LINKS.toLowerCase()}\\`,
      INSTALLERS[0],
      codex,
      PACKAGE,
    ]);
    for (const value of ["", "Local", "\\Local", "E:Local"])
      expect(added({ LOCALAPPDATA: value }).join()).not.toContain("WinGet");
    const env = { PATH: "/a", LOCALAPPDATA: "/local" };
    expect(ownEnvironment(env, "darwin", "/people/sam").PATH).not.toContain("WinGet");
  });

  it.each([
    ["through WinGet's link to it", `${LINKS}\\claude.exe`],
    ["in its own folder, where WinGet could make no link", `${PACKAGE}\\claude.exe`],
  ])("#8990: a Claude Code there is found %s, and its sign-in may start it", async (_, start) => {
    const program = `${PACKAGE}\\claude.exe`;
    const env = ownEnvironment({ Path: "D:\\Tools", LOCALAPPDATA: LOCAL }, "win32", HOME);
    const real = (path: string) => (path === start ? program : undefined);
    const files = {
      isFile: async (path: string) => real(path) !== undefined,
      real: async (path: string) => real(path),
      head: async () => undefined,
    };
    expect(await findClaude(env, undefined, "win32", files)).toBe(start);
    const started = await windowsSignInProgram("claude", env, {
      find: async (_agent, given) => ({
        path: await findClaude(given, undefined, "win32", files),
        env: given,
      }),
      realpath: async (path) => real(path)!,
    });
    expect(started?.path).toBe(start);
  });
});

it("#8657: Check again finds an OpenCode npm installed since the engine started on Windows, with no restart", async () => {
  const launcher = "E:\\Roaming\\npm\\opencode.cmd";
  const env = ownEnvironment({ Path: "D:\\Tools", APPDATA: "E:\\Roaming" }, "win32", HOME);
  let installed = false;
  const started: string[] = [];
  const engine = await startEngine({
    home: join(tempDir("engine-npm-"), "home"),
    ownerSecret: SECRET,
    agents: new Map([
      [
        "opencode",
        new AcpAdapter({
          agent: OPENCODE,
          version: "1",
          host: {
            platform: "win32",
            exists: (file) => installed && file.toLowerCase() === launcher.toLowerCase(),
          },
          start: () => new ScriptedAcp().process,
          startProgram(call) {
            started.push([call.command, ...call.args].join(" "));
            const said: Record<string, string> = {
              "--version": "1.19.6",
              auth: "x  Credentials\nx  0 credentials",
              models: "",
            };
            const stdout = said[call.args.find((arg) => arg in said)!] ?? "";
            return { ended: Promise.resolve({ code: 0, stdout }), stop() {} };
          },
        }),
      ],
    ]),
    env,
    clock: manualClock(),
    setUp: {
      start: () => {
        throw new Error("nothing is installed or signed in to here");
      },
      platform: "win32",
      home: tempDir("person-"),
    },
  });
  onTestFinished(() => engine.close());
  const peer = await owner(engine.port);
  const checkAgain = async (id: string) => {
    peer.send({ t: "call", id, kind: "agents.look", payload: { fresh: true } });
    for (;;) {
      const frame = await peer.next();
      if (frame.t !== "answer" || frame.id !== id) continue;
      expect(frame).toMatchObject({ ok: true });
      return ((frame.value as Frame).agents as ShellAgent[]).find(
        ({ agent }) => agent === "opencode",
      );
    }
  };
  expect(await checkAgain("before")).toMatchObject({ state: "not-found", canInstall: false });
  expect(started).toEqual([]);
  installed = true;
  // There, with nothing said of a sign-in: the app's row says Installed.
  expect(await checkAgain("after")).toMatchObject({ state: "unknown", modelsListed: true });
  expect(started[0]?.toLowerCase()).toContain(launcher.toLowerCase());
});

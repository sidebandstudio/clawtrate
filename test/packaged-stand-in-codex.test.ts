// The packaged console check's Codex stand-in is the only `codex` its launch can find, and the
// launch keeps nothing of the run's own environment beyond the run's folders, whatever that
// environment holds (#312). The person's programs here are decoys: files a stand-in for the file
// system answers for, made up and inert, which nothing runs.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, win32 } from "node:path";
import { expect, it } from "vitest";
import { findCodex, type CodexHost } from "../packages/agents/src/codex/launch.ts";
import { withInstallerFolders } from "../packages/engine/src/agents/installers.ts";
import { launchPlace } from "../e2e-packaged/global-setup.ts";
import { standInEnvironment } from "../e2e-packaged/stand-in-codex.ts";

const SYSTEM = "C:\\Windows";
const RUN = "C:\\Temp\\clawtrate console-1";
const BIN = `${RUN}\\bin`;
const CODEX_HOME = `${RUN}\\codex-home`;
const STAND_IN = `${BIN}\\codex.exe`;

/** A parent that names a person's programs, Codex home and settings, in each case Windows reads. */
const PARENT = {
  Path: "C:\\Users\\someone\\AppData\\Roaming\\npm;C:\\Program Files\\Codex",
  path: "C:\\decoy\\lower",
  PATHEXT: ".EXE",
  pathext: ".COM",
  CODEX_HOME: "C:\\Users\\someone\\.codex",
  codex_home: "C:\\Users\\someone\\.codex-lower",
  OPENAI_API_KEY: "decoy-key",
  ComSpec: "C:\\decoy\\cmd.exe",
  NODE_OPTIONS: "--require C:\\decoy\\preload.js",
  ELECTRON_RUN_AS_NODE: "1",
  CLAWTRATE_REAL_AGENTS: "claude",
  SystemRoot: "C:\\decoy\\windows",
  USERPROFILE: "C:\\Users\\someone",
};

/** The run's own place, as `launchPlace` gives it on Windows. */
const PLACE = {
  USERPROFILE: `${RUN}\\home`,
  HOMEDRIVE: "C:",
  HOMEPATH: "\\Temp\\clawtrate console-1\\home",
  APPDATA: `${RUN}\\home\\AppData\\Roaming`,
  LOCALAPPDATA: `${RUN}\\home\\AppData\\Local`,
  HOME: `${RUN}\\home`,
  TEMP: `${RUN}\\tmp`,
  TMP: `${RUN}\\tmp`,
  TMPDIR: `${RUN}\\tmp`,
};

/**
 * The start of a Windows program as a look reads it, made up and inert: `MZ`, then at 0x40 where it
 * points `PE\0\0`, an empty file header and a 64-bit optional header's magic.
 */
const PROGRAM = (() => {
  const image = Buffer.alloc(64 + 26);
  image.write("MZ", 0, "latin1");
  image.writeUInt32LE(64, 0x3c);
  image.write("PE", 64, "latin1");
  image.writeUInt16LE(0x20b, 64 + 24);
  return image;
})();

/** npm's `codex.cmd`, as cmd-shim 8 (npm 11) writes it for Codex's Node script. */
const LAUNCHER = [
  "@ECHO off",
  "GOTO start",
  ":find_dp0",
  "SET dp0=%~dp0",
  "EXIT /b",
  ":start",
  "SETLOCAL",
  "CALL :find_dp0",
  "",
  'IF EXIST "%dp0%\\node.exe" (',
  '  SET "_prog=%dp0%\\node.exe"',
  ") ELSE (",
  '  SET "_prog=node"',
  "  SET PATHEXT=%PATHEXT:;.JS;=;%",
  ")",
  "",
  'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*',
  "",
].join("\r\n");

/** Where npm puts Codex's x64 program, from its folder of launchers. */
const NPM_PROGRAM =
  "node_modules\\@openai\\codex\\node_modules\\@openai\\codex-win32-x64\\vendor\\x86_64-pc-windows-msvc\\bin\\codex.exe";

/**
 * A `codex` of every kind Windows runs, in every folder a PATH could name, and the stand-in. Each
 * `codex.cmd` is npm's, with Codex's script and program behind it, so it would be taken if looked
 * at; with `programs` off, the folders hold no `codex.exe` or `codex.com`.
 */
function decoys(env: Record<string, string>, programs = true): CodexHost {
  const folders = [
    ...PARENT.Path.split(";"),
    PARENT.path,
    `${SYSTEM}\\System32`,
    SYSTEM,
    `${SYSTEM}\\System32\\WindowsPowerShell\\v1.0`,
    `${PLACE.USERPROFILE}\\.local\\bin`,
    `${PLACE.LOCALAPPDATA}\\Programs\\OpenAI\\Codex\\bin`,
    ...(env.PATH ?? "").split(";"),
  ].filter((folder) => folder.toLowerCase() !== BIN.toLowerCase());
  const files = new Map<string, string | Uint8Array>([
    [STAND_IN.toLowerCase(), PROGRAM],
    ...folders.flatMap((folder) =>
      Object.entries({
        ...(programs ? { "codex.com": PROGRAM, "codex.exe": PROGRAM } : {}),
        "codex.bat": LAUNCHER,
        "codex.cmd": LAUNCHER,
        "node_modules\\@openai\\codex\\bin\\codex.js": "made-up script",
        "node_modules\\@openai\\codex\\node_modules\\@openai\\codex-win32-x64\\package.json": "{}",
        [NPM_PROGRAM]: PROGRAM,
      }).map(([name, content]) => [win32.join(folder, name).toLowerCase(), content] as const),
    ),
  ]);
  const real = async (path: string) => {
    const key = path.toLowerCase();
    return files.has(key) || [...files.keys()].some((file) => file.startsWith(`${key}\\`))
      ? path
      : undefined;
  };
  return {
    platform: "win32",
    arch: "x64",
    files: {
      isFile: async (path) => files.has(path.toLowerCase()),
      real,
      head: async (path, length) => {
        const content = files.get(path.toLowerCase());
        return content === undefined ? undefined : Buffer.from(content).subarray(0, length);
      },
    },
  };
}

it("#312: a console launch keeps the run's folders, Windows' own and the stand-in, and nothing of its parent", () => {
  const dir = mkdtempSync(join(tmpdir(), "clawtrate-stand-in-env-"));
  try {
    const place = launchPlace(dir, "win32", PARENT);
    const env = standInEnvironment(place.env, {
      systemRoot: SYSTEM,
      bin: BIN,
      codexHome: CODEX_HOME,
    });
    expect(Object.keys(env).sort()).toEqual(
      [
        ...Object.keys(PLACE),
        "SystemRoot",
        "windir",
        "SystemDrive",
        "ComSpec",
        "PATH",
        "PATHEXT",
        "CODEX_HOME",
      ].sort(),
    );
    expect(env).toMatchObject({
      USERPROFILE: place.env.USERPROFILE,
      LOCALAPPDATA: place.env.LOCALAPPDATA,
      TEMP: place.env.TEMP,
      SystemRoot: SYSTEM,
      windir: SYSTEM,
      SystemDrive: "C:",
      ComSpec: "C:\\Windows\\System32\\cmd.exe",
      PATH: `${BIN};C:\\Windows\\System32;C:\\Windows;C:\\Windows\\System32\\WindowsPowerShell\\v1.0`,
      PATHEXT: ".COM;.EXE;.BAT;.CMD",
      CODEX_HOME,
    });
    const values = Object.values(env).join("\n");
    expect(values).not.toMatch(/someone|decoy/i);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it("#312: a place without one of its folders is refused rather than passed on short", () => {
  const { TEMP: _missing, ...short } = PLACE;
  expect(() =>
    standInEnvironment(short, { systemRoot: SYSTEM, bin: BIN, codexHome: CODEX_HOME }),
  ).toThrow("the run's place has no TEMP");
});

it("#312: the engine finds the stand-in, never a codex its parent's PATH or Windows' folders hold", async () => {
  const env = standInEnvironment(PLACE, { systemRoot: SYSTEM, bin: BIN, codexHome: CODEX_HOME });
  // As the engine gives it to Codex: its PATH, then the installers' folders (`ownEnvironment`).
  const engine = withInstallerFolders(env, "win32", PARENT.USERPROFILE);
  expect((await findCodex(engine, undefined, decoys(engine)))?.toLowerCase()).toBe(
    STAND_IN.toLowerCase(),
  );

  // The parent's own PATH finds a person's codex.exe, or with none, the program its codex.cmd
  // leads to: each decoy would be taken where the stand-in is not first.
  const inherited = { ...PARENT, ...PLACE };
  const npm = "C:\\Users\\someone\\AppData\\Roaming\\npm";
  expect(await findCodex(inherited, undefined, decoys(inherited))).toBe(`${npm}\\codex.exe`);
  expect(await findCodex(inherited, undefined, decoys(inherited, false))).toBe(
    `${npm}\\${NPM_PROGRAM}`,
  );
  expect((await findCodex(engine, undefined, decoys(engine, false)))?.toLowerCase()).toBe(
    STAND_IN.toLowerCase(),
  );
});

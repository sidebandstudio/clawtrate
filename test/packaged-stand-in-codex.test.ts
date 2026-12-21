// The packaged console check's Codex stand-in is the only `codex` its launch can find, and the
// launch keeps nothing of the run's own environment beyond the run's folders, whatever that
// environment holds (#312). The person's programs here are decoys: names a stand-in for the file
// system answers for, which nothing runs.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, win32 } from "node:path";
import { expect, it } from "vitest";
import {
  findCodex,
  resolveOnWindows,
  type LaunchHost,
} from "../packages/agents/src/codex/launch.ts";
import { withInstallerFolders } from "../packages/engine/src/agents/installers.ts";
import { launchPlace } from "../e2e-packaged/global-setup.ts";
import { standInEnvironment } from "../e2e-packaged/stand-in-codex.ts";

const SYSTEM = "C:\\Windows";
const RUN = "C:\\Temp\\clawtrate console-1";
const BIN = `${RUN}\\bin`;
const CODEX_HOME = `${RUN}\\codex-home`;
const STAND_IN = `${BIN}\\codex.cmd`;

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

/** A `codex` of every kind Windows runs, in every folder a PATH could name, and the stand-in. */
function decoys(env: Record<string, string>): LaunchHost {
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
  const files = new Set([
    STAND_IN.toLowerCase(),
    ...folders.flatMap((folder) =>
      ["codex.com", "codex.exe", "codex.bat", "codex.cmd"].map((name) =>
        win32.join(folder, name).toLowerCase(),
      ),
    ),
  ]);
  return { platform: "win32", exists: (path) => files.has(path.toLowerCase()) };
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
  const host = decoys(engine);
  expect(resolveOnWindows("codex", engine, host).toLowerCase()).toBe(STAND_IN.toLowerCase());
  expect((await findCodex(engine, undefined, host))?.toLowerCase()).toBe(STAND_IN.toLowerCase());

  // The parent's own PATH after the stand-in, with its extensions, finds a person's codex.exe.
  const inherited = { ...PARENT, ...PLACE, Path: `${BIN};${PARENT.Path}` };
  expect(resolveOnWindows("codex", inherited, decoys(inherited)).toLowerCase()).toBe(
    "c:\\users\\someone\\appdata\\roaming\\npm\\codex.exe",
  );
});

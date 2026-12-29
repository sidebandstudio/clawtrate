// The names Windows itself takes for one folder: other capitals, a short name, the drive's letter
// either way, `\\?\`, and a dot or a space at the end.
import { spawnSync } from "node:child_process";
import { mkdirSync, realpathSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import {
  chosenHomeKind,
  findHermesHomes,
  findOpenClawHomes,
  homeIds,
  readOpenClawHome,
} from "../src/index.ts";
import { write } from "./make-home.ts";

/** The names of the folder at `path` that Windows gives or takes, its own aside. */
function namesOf(path: string): string[] {
  const drive = path[0] as string;
  const otherDrive = drive === drive.toLowerCase() ? drive.toUpperCase() : drive.toLowerCase();
  // `path` has no character cmd reads as its own: it is the test's temporary folder.
  const short = spawnSync("cmd.exe", ["/d", "/c", `for %I in ("${path}") do @echo %~sI`], {
    encoding: "utf8",
    windowsVerbatimArguments: true,
  }).stdout.trim();
  return [
    path.toUpperCase(),
    join(dirname(path), basename(path).toUpperCase()),
    otherDrive + path.slice(1),
    `\\\\?\\${path}`,
    ...(short === path ? [] : [short]),
  ];
}

function person(workspace?: string) {
  const root = realpathSync.native(tempDir("names-"));
  const home = join(root, ".openclaw");
  const settings = (at?: string) =>
    write(
      join(home, "openclaw.json"),
      JSON.stringify({ agents: { entries: { main: at === undefined ? {} : { workspace: at } } } }),
    );
  settings(workspace);
  write(join(home, "credentials", "AGENTS.md"), "Not a bot's.\n");
  write(join(home, "workspace", "AGENTS.md"), "# Pebble\n");
  return { root, home, settings };
}

describe.runIf(process.platform === "win32")("a folder's names on Windows", () => {
  it("#2112: a bot's folder keeps its place by each of its names", () => {
    const { home, settings } = person();
    for (const name of namesOf(join(home, "workspace"))) {
      settings(name);
      const files = readOpenClawHome(home).bots[0]?.files.map((file) => file.name);
      expect(files, name).toEqual(["AGENTS.md"]);
    }
    const credentials = join(home, "credentials");
    for (const name of [...namesOf(credentials), `${credentials}.`, `${credentials} `]) {
      settings(name);
      const bot = readOpenClawHome(home).bots[0];
      expect([bot?.workspace, bot?.files], name).toEqual([undefined, []]);
    }
  });

  it("#2112: a home is listed once, by its own name", () => {
    const { root, home } = person();
    for (const name of namesOf(home)) {
      const found = findOpenClawHomes({ home: root, env: { OPENCLAW_STATE_DIR: name } });
      expect(
        found.map(({ dir }) => dir),
        name,
      ).toEqual([home]);
    }
    const hermes = join(root, ".hermes");
    mkdirSync(hermes);
    for (const name of namesOf(hermes)) {
      const env = { HERMES_HOME: name, LOCALAPPDATA: join(root, "none") };
      const found = findHermesHomes({ home: root, env, platform: "win32" });
      expect(
        found.map(({ dir }) => dir),
        name,
      ).toEqual([hermes]);
    }
  });

  it("#2112: a home has its own id among those of each of its names", () => {
    const { home } = person();
    const [own] = homeIds(home, []);
    for (const name of namesOf(home)) {
      expect(homeIds(name, []).at(-1), name).toBe(own);
      expect(homeIds(name, []), name).toContain(readOpenClawHome(name).id);
    }
  });

  it("#2112: a folder the caller keeps out is out by each of its names", () => {
    const { home } = person();
    expect(chosenHomeKind(home, [])).toBe("openclaw");
    for (const name of namesOf(home)) expect(chosenHomeKind(name, [home]), name).toBeUndefined();
  });
});

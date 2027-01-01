// A folder reached by a name in other capitals, on a disk that ignores them: a stand-in here, the
// real thing in folder-names.windows.test.ts.
import { cpSync, mkdirSync, realpathSync, symlinkSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import {
  chosenHomeKind,
  findHermesHomes,
  findOpenClawHomes,
  homeIds,
  readOpenClawHome,
} from "../src/index.ts";
import { lastingPath } from "../src/home-ids.ts";
import { foldersOf, isWithin } from "../src/same-folder.ts";
import { write } from "./make-home.ts";

const disk = vi.hoisted(() => ({
  folders: [] as string[],
  looks: 0,
  /** A folder, and a copy of it whose entries have the same numbers. */
  copied: undefined as [folder: string, copy: string] | undefined,
  /** What it gives for each entry's number when it keeps none. */
  noNumber: undefined as bigint | undefined,
  /** A folder it gives another path for altogether, and that path. */
  gives: undefined as [folder: string, path: string] | undefined,
}));
vi.mock("node:fs", async (importOriginal) => {
  const { caselessFs } = await import("./caseless-disk.ts");
  const mocked = caselessFs(await importOriginal(), disk.folders);
  const lstatSync = mocked.lstatSync as (...args: unknown[]) => unknown;
  const counted = (...args: unknown[]) => {
    disk.looks += 1;
    const [folder, copy] = disk.copied ?? [];
    const [path, ...rest] = args;
    if (copy !== undefined && String(path).startsWith(copy))
      return lstatSync(folder + String(path).slice(copy.length), ...rest);
    return lstatSync(...args);
  };
  const numbered =
    (stat: (...args: never[]) => unknown) =>
    (...args: unknown[]) => {
      const found = stat(...(args as never[])) as { ino: unknown } | undefined;
      if (found && disk.noNumber !== undefined && typeof found.ino === "bigint")
        found.ino = disk.noNumber;
      return found;
    };
  const { native } = mocked.realpathSync;
  mocked.realpathSync.native = ((path: string) => {
    const real = native(path);
    const [folder, other] = disk.gives ?? [];
    return folder !== undefined && real.startsWith(folder)
      ? other + real.slice(folder.length)
      : real;
  }) as typeof native;
  return {
    ...mocked,
    lstatSync: numbered(counted),
    statSync: numbered(mocked.statSync),
    fstatSync: numbered(mocked.fstatSync),
  };
});

/** A person's folder with an OpenClaw home, whose settings put the bot's workspace at `workspace`. */
function person(workspace?: (home: string) => string) {
  const root = realpathSync.native(tempDir("names-"));
  const home = join(root, ".openclaw");
  const settings = workspace === undefined ? {} : { workspace: workspace(home) };
  write(join(home, "openclaw.json"), JSON.stringify({ agents: { entries: { main: settings } } }));
  write(join(home, "credentials", "AGENTS.md"), "Not a bot's.\n");
  write(join(home, "workspace", "AGENTS.md"), "# Pebble\n");
  return { root, home };
}

const inCapitals = (path: string) => join(dirname(path), basename(path).toUpperCase());

describe("on a disk that ignores capitals", () => {
  const onIt = (made: { root: string; home: string }) => {
    disk.folders.push(made.root);
    return made;
  };
  beforeEach(() => void disk.folders.splice(0));

  it("#2112: a Hermes home is listed once when its profile is named in other capitals", () => {
    const { root, home } = onIt(person());
    const hermes = join(dirname(home), ".hermes");
    mkdirSync(join(hermes, "profiles", "work"), { recursive: true });
    for (const name of ["Profiles/work", "profiles/Work"])
      expect(findHermesHomes({ home: root, env: { HERMES_HOME: join(hermes, name) } })).toEqual([
        { dir: hermes, from: "hermes-home", profile: "work" },
      ]);
  });

  it("#2112: a bot's folder keeps its place whatever capitals the settings write it in", () => {
    const { home } = onIt(person((dir) => join(dir, "WORKSPACE")));
    const read = readOpenClawHome(home);
    expect(read.bots[0]?.files.map((file) => file.name)).toEqual(["AGENTS.md"]);
    const kept = onIt(person((dir) => join(dir, "Credentials")));
    const bot = readOpenClawHome(kept.home).bots[0];
    expect(bot?.workspace).toBeUndefined();
    expect(bot?.files).toEqual([]);
    const whole = onIt(person((dir) => inCapitals(dir)));
    expect(readOpenClawHome(whole.home).bots[0]?.workspace).toBeUndefined();
  });

  it("#2112: a bot's own folder is read once when the settings name it in other capitals", () => {
    const { home } = onIt(person());
    const agent = join(home, "agents", "main", "agent");
    write(join(agent, "openclaw-agent.sqlite"), "No database.\n");
    const read = (settings: object) => {
      write(
        join(home, "openclaw.json"),
        JSON.stringify({ agents: { entries: { main: settings } } }),
      );
      return readOpenClawHome(home).skipped;
    };
    const once = read({});
    expect(once.length).toBeGreaterThan(0);
    expect(read({ agentDir: inCapitals(agent) })).toHaveLength(once.length);
  });

  it("#2112: a home named in other capitals is listed once, by its own name", () => {
    const { root, home } = onIt(person());
    const env = { OPENCLAW_STATE_DIR: inCapitals(home) };
    expect(findOpenClawHomes({ home: root, env }).map(({ dir }) => dir)).toEqual([home]);
    const hermes = join(root, ".hermes");
    mkdirSync(join(hermes, "profiles", "work"), { recursive: true });
    const named = { HERMES_HOME: join(inCapitals(hermes), "profiles", "work") };
    expect(findHermesHomes({ home: root, env: named })).toEqual([
      { dir: hermes, from: "hermes-home", profile: "work", names: [inCapitals(hermes)] },
    ]);
  });

  it("#2112: a home's ids begin with the one of the path it is reached by and end with the disk's own", () => {
    const { root, home } = onIt(person());
    const [own] = homeIds(home, []);
    expect(homeIds(home, [home])).toEqual([own]);
    const typed = inCapitals(home);
    expect(homeIds(typed, [])).toEqual([readOpenClawHome(typed).id, own]);
    expect(homeIds(home, [typed])).toEqual([readOpenClawHome(typed).id, own]);
    const link = join(tempDir("link-"), "home");
    symlinkSync(home, link);
    expect(homeIds(link, [join(root, "none")])).toEqual([own]);
  });

  it("#2112: a chosen folder is the caller's own in any capitals", () => {
    const { root, home } = onIt(person());
    expect(chosenHomeKind(home, [])).toBe("openclaw");
    expect(chosenHomeKind(inCapitals(home), [home])).toBeUndefined();
    expect(chosenHomeKind(inCapitals(home), [root])).toBeUndefined();
  });
});

it("#2112: a new home's id is from the path as the disk writes it, unless that is another path altogether", () => {
  const disk = "C:\\Users\\Ada Lovelace\\.openclaw";
  const long = "\\\\?\\";
  for (const own of [
    disk,
    disk.toUpperCase(),
    disk.replace("C:", "c:"),
    "C:\\Users\\ADALOV~1\\OPENCL~1",
    long + disk,
    `${long}c:\\users\\ADALOV~1\\.openclaw`,
  ])
    expect(lastingPath(own, disk), own).toBe(disk);
  // A letter for a folder on another computer or on another drive, another computer's own name, and
  // paths of another system.
  for (const [own, onDisk] of [
    ["Z:\\.openclaw", "\\\\server\\people\\.openclaw"],
    [`${long}Z:\\.openclaw`, "\\\\server\\people\\.openclaw"],
    [`${long}UNC\\server\\people\\.openclaw`, "\\\\server\\people\\.openclaw"],
    ["S:\\.openclaw", disk],
    ["/people/ada/.openclaw", "/disks/people/ada/.openclaw"],
  ] as const)
    expect(lastingPath(own, onDisk), own).toBe(own);
  expect(lastingPath("/people/ada/.OpenClaw", "/people/ada/.openclaw")).toBe(
    "/people/ada/.openclaw",
  );
});

it("#2112: a folder kept out by its path stays out when it is made after that", () => {
  const { home } = person();
  const later = join(home, "later");
  const folders = foldersOf([later]);
  mkdirSync(join(later, "inside"), { recursive: true });
  expect(isWithin(join(later, "inside"), folders)).toBe(true);
  expect(isWithin(join(home, "workspace"), folders)).toBe(false);
});

describe("on a disk that keeps no number for a folder", () => {
  beforeEach(() => {
    disk.folders.splice(0);
    onTestFinished(() => void (disk.noNumber = disk.gives = undefined));
  });

  it.each([0n, -1n, 0xffff_ffff_ffff_ffffn])(
    "#2112: two folders stay two, when it gives %s",
    (n) => {
      const { root, home } = person((dir) => join(dir, "workspace"));
      disk.noNumber = n;
      expect(readOpenClawHome(home).bots[0]?.files.map((file) => file.name)).toEqual(["AGENTS.md"]);
      expect(chosenHomeKind(home, [join(root, "engine")])).toBe("openclaw");
      expect(homeIds(home, [root])).toHaveLength(1);
    },
  );

  it.each([0n, -1n])(
    "#2112: the home is no bot's folder, whatever path the disk gives for it",
    (n) => {
      const { root, home } = person((dir) => dir);
      write(join(home, "AGENTS.md"), "Not a bot's.\n");
      disk.noNumber = n;
      disk.gives = [realpathSync.native(root), "/another/share"];
      const bot = readOpenClawHome(home).bots[0];
      expect([bot?.workspace, bot?.files]).toEqual([undefined, []]);
    },
  );
});

it("#2112: a home on a drive and the one on its copy stay two on Windows", () => {
  const { root, home } = person();
  const copy = join(tempDir("copy-"), "person");
  mkdirSync(join(root, ".hermes"));
  cpSync(root, copy, { recursive: true });
  disk.folders.splice(0);
  disk.copied = [root, copy];
  const { platform } = process;
  Object.defineProperty(process, "platform", { value: "win32" });
  onTestFinished(() => {
    disk.copied = undefined;
    Object.defineProperty(process, "platform", { value: platform });
  });
  const [other, hermes] = [join(copy, ".openclaw"), join(copy, ".hermes")];
  const dirs = (found: { dir: string }[]) => found.map(({ dir }) => dir).sort();
  expect(dirs(findOpenClawHomes({ home: root, env: { OPENCLAW_STATE_DIR: other } }))).toEqual(
    [other, home].sort(),
  );
  expect(dirs(findHermesHomes({ home: root, env: { HERMES_HOME: hermes } }))).toEqual(
    [hermes, join(root, ".hermes")].sort(),
  );
  expect(homeIds(home, [other])).toEqual(homeIds(home, []));
});

it("#2112: a home with many bots takes no more looks at the disk for each of them", () => {
  const looksFor = (bots: number) => {
    const { home } = person();
    const entries: Record<string, object> = {};
    for (let at = 0; at < bots; at++) {
      const bot = `bot-${at}`;
      const workspace = join(home, `workspace-${bot}`);
      entries[bot] = { workspace };
      write(join(workspace, "AGENTS.md"), "# Pebble\n");
      mkdirSync(join(home, "agents", bot, "agent", "codex-home"), { recursive: true });
    }
    write(join(home, "openclaw.json"), JSON.stringify({ agents: { entries } }));
    disk.looks = 0;
    expect(readOpenClawHome(home).bots).toHaveLength(bots);
    return disk.looks;
  };
  disk.folders.splice(0);
  const [few, more] = [looksFor(10), looksFor(40)];
  expect(more).toBeLessThan(few * 5);
});

describe.runIf(process.platform === "linux")("on a disk that tells capitals apart", () => {
  it("#2112: two folders whose names differ in capitals stay two", () => {
    disk.folders.splice(0);
    const { root, home } = person((dir) => join(dir, "CREDENTIALS"));
    write(join(home, "CREDENTIALS", "AGENTS.md"), "# Pebble\n");
    expect(readOpenClawHome(home).bots[0]?.files.map((file) => file.name)).toEqual(["AGENTS.md"]);
    const other = inCapitals(home);
    write(join(other, "openclaw.json"), "{}");
    const env = { OPENCLAW_STATE_DIR: other };
    expect(findOpenClawHomes({ home: root, env }).map(({ dir }) => dir)).toEqual([other, home]);
    expect(chosenHomeKind(other, [home])).toBe("openclaw");
    expect(homeIds(home, [other])).toEqual([readOpenClawHome(home).id]);
  });
});

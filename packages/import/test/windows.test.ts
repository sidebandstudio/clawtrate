// What Windows changes for the reader: no O_NOFOLLOW, junctions any account can make, a folder
// named in another letter case or by its short (8.3) name, `~\` for the home folder, paths in
// Windows forms in a home's settings, and network shares and devices. Made-up homes under a
// temporary folder only: a path to a share or a device never reaches the system (`fake.remote`).
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  closeSync,
  cpSync,
  existsSync,
  linkSync,
  mkdirSync,
  realpathSync,
  renameSync,
  rmdirSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import type * as Fs from "node:fs";
import { dirname, join, parse, relative, resolve, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { chosenHomeKind } from "../src/chosen.ts";
import { MAX_SETTINGS_BYTES } from "../src/config.ts";
import { withDatabase } from "../src/database.ts";
import {
  WHY,
  fileFacts,
  findInside,
  openNoFollow,
  readText,
  seeInside,
  seeRoot,
  stillLeads,
  within,
} from "../src/files.ts";
import { HERMES_WHY } from "../src/hermes/why.ts";
import type { OpenClawChat, RootSeen } from "../src/types.ts";
import {
  findHermesHomes,
  findOpenClawHomes,
  readHermesHome,
  readOpenClawHome,
  whyCantReadHermesHome,
  whyCantReadOpenClawHome,
  type OpenClawHome,
} from "../src/index.ts";
import { builtRoot, checkRoot, homePolicy } from "../src/roots.ts";
import { openInside } from "../src/streams.ts";
import {
  makeHermesHome,
  makeStateDatabase as makeHermesDatabase,
} from "./hermes/make-hermes-home.ts";
import {
  DECOY,
  agentDatabase,
  all,
  message,
  treeHash,
  write,
  writeArchive,
  writeChat,
  type Row,
} from "./make-home.ts";

// What the tests have the file system do, and what it was asked. A call naming a path to a share
// or a device throws before the system sees it, and the path is kept in `remote`.
const fake = vi.hoisted(() => ({
  /** Runs once, just after the next lstat of `path`: a file changed between a look and an open. */
  lstat: undefined as { path: string; run: () => void } | undefined,
  /** Runs once, just after the next stat of `path`: a folder changed once the reader saw it. */
  stat: undefined as { path: string; run: () => void } | undefined,
  /** The code lstat throws for a path here, as for a name in a folder where letter case counts. */
  lstatFails: new Map<string, string>(),
  /** Runs once, just after the next listing of the folder `path`. */
  readdir: undefined as { path: string; run: () => void } | undefined,
  /** What readlink answers for a link here, in place of where it leads. */
  links: new Map<string, string>(),
  /** The code realpath throws for a path here. */
  realpathFails: new Map<string, string>(),
  /** What realpath answers for a path here, as for a folder where letter case counts. */
  realpaths: new Map<string, string>(),
  /** Where realpath goes on to from a path here, as through a link put there: asked as well. */
  follows: new Map<string, string>(),
  /** The code readdir throws for a folder here. */
  readdirFails: new Map<string, string>(),
  /**
   * fstat of a descriptor opened at `path` throws EIO once it has answered `after` times; with
   * `run`, that answer is given and `run` runs just after it.
   */
  fstat: undefined as { path: string; after: number; run?: () => void } | undefined,
  /** Each call that named a path: what was asked, and the path. */
  calls: [] as [string, string][],
  remote: [] as string[],
  /** Each descriptor opened, with its path, and whether it was closed. */
  opens: [] as { fd: number; path: string; closed: boolean }[],
  /** The path each read of a descriptor (`readSync`) was opened at. */
  reads: [] as string[],
  /**
   * The file id a bigint lstat answers for a path here, asked each time: another entry, as one
   * named in another letter case is where case counts, or another file each look.
   */
  inos: new Map<string, () => bigint>(),
}));
vi.mock("node:fs", async (importOriginal) => {
  const original = await importOriginal<typeof Fs>();
  const asked = (call: string, path: unknown) => {
    const text = String(path);
    fake.calls.push([call, text]);
    if (/^[\\/]{2}/.test(text)) {
      fake.remote.push(text);
      throw Object.assign(new Error(`${call} of ${text} in a test`), { code: "EACCES" });
    }
  };
  const failing = (path: unknown) => {
    const via = fake.follows.get(String(path));
    if (via !== undefined) asked("realpath", via);
    const code = fake.realpathFails.get(String(path));
    if (code) throw Object.assign(new Error(`realpath of ${String(path)} in a test`), { code });
  };
  const failingList = (path: unknown) => {
    const code = fake.readdirFails.get(String(path));
    if (code) throw Object.assign(new Error(`readdir of ${String(path)} in a test`), { code });
  };
  const openOf = (fd: number) => fake.opens.findLast((open) => open.fd === fd && !open.closed);
  const fs = {
    lstatSync: ((path: Fs.PathLike, ...rest: never[]) => {
      asked("lstat", path);
      const code = fake.lstatFails.get(String(path));
      if (
        code === "ENOENT" &&
        (rest[0] as Fs.StatSyncOptions | undefined)?.throwIfNoEntry === false
      )
        return undefined;
      if (code) throw Object.assign(new Error(`lstat of ${String(path)} in a test`), { code });
      const stat = original.lstatSync(path, ...rest);
      const ino = fake.inos.get(String(path));
      if (ino && typeof stat?.ino === "bigint") (stat as unknown as Fs.BigIntStats).ino = ino();
      const armed = fake.lstat;
      if (armed?.path === String(path)) {
        fake.lstat = undefined;
        armed.run();
      }
      return stat;
    }) as typeof original.lstatSync,
    statSync: ((path: Fs.PathLike, ...rest: never[]) => {
      asked("stat", path);
      const stat = original.statSync(path, ...rest);
      const armed = fake.stat;
      if (armed?.path === String(path)) {
        fake.stat = undefined;
        armed.run();
      }
      return stat;
    }) as typeof original.statSync,
    realpathSync: Object.assign(
      ((path: Fs.PathLike, ...rest: never[]) => {
        asked("realpath", path);
        failing(path);
        return fake.realpaths.get(String(path)) ?? original.realpathSync(path, ...rest);
      }) as typeof original.realpathSync,
      {
        native: ((path: Fs.PathLike, ...rest: never[]) => {
          asked("realpath", path);
          failing(path);
          return fake.realpaths.get(String(path)) ?? original.realpathSync.native(path, ...rest);
        }) as typeof original.realpathSync.native,
      },
    ),
    readlinkSync: ((path: Fs.PathLike, ...rest: never[]) => {
      asked("readlink", path);
      return fake.links.get(String(path)) ?? original.readlinkSync(path, ...rest);
    }) as typeof original.readlinkSync,
    readdirSync: ((path: Fs.PathLike, ...rest: never[]) => {
      asked("readdir", path);
      failingList(path);
      const listed = original.readdirSync(path, ...rest);
      const armed = fake.readdir;
      if (armed?.path === String(path)) {
        fake.readdir = undefined;
        armed.run();
      }
      return listed;
    }) as typeof original.readdirSync,
    readFileSync: ((path: Fs.PathOrFileDescriptor, ...rest: never[]) => {
      if (typeof path !== "number") asked("readFile", path);
      return original.readFileSync(path, ...rest);
    }) as typeof original.readFileSync,
    openSync: ((path: Fs.PathLike, flags: Fs.OpenMode, mode?: Fs.Mode | null) => {
      asked("open", path);
      const fd = original.openSync(path, flags, mode);
      fake.opens.push({ fd, path: String(path), closed: false });
      return fd;
    }) as typeof original.openSync,
    readSync: ((...args: Parameters<typeof original.readSync>) => {
      fake.reads.push(openOf(args[0])?.path ?? "");
      return original.readSync(...args);
    }) as typeof original.readSync,
    closeSync: ((fd: number) => {
      const open = openOf(fd);
      if (open) open.closed = true;
      original.closeSync(fd);
    }) as typeof original.closeSync,
    fstatSync: ((fd: number, ...rest: never[]) => {
      const failing = fake.fstat;
      if (failing && openOf(fd)?.path === failing.path) {
        if (failing.after === 0) {
          fake.fstat = undefined;
          if (failing.run === undefined)
            throw Object.assign(new Error("fstat in a test"), { code: "EIO" });
          const stat = original.fstatSync(fd, ...rest);
          failing.run();
          return stat;
        }
        failing.after -= 1;
      }
      return original.fstatSync(fd, ...rest);
    }) as typeof original.fstatSync,
  };
  return { ...original, ...fs, default: { ...original, ...fs } };
});

beforeEach(() => {
  fake.lstat = undefined;
  fake.stat = undefined;
  fake.lstatFails.clear();
  fake.readdir = undefined;
  fake.links.clear();
  fake.realpathFails.clear();
  fake.realpaths.clear();
  fake.follows.clear();
  fake.readdirFails.clear();
  fake.fstat = undefined;
  fake.calls.length = 0;
  fake.remote.length = 0;
  fake.opens.length = 0;
  fake.reads.length = 0;
  fake.inos.clear();
});
afterEach(() => expect(fake.remote).toEqual([]));

const isWindows = process.platform === "win32";

/** Each folder on the way to `path`, from the first below its root, and `path` itself. */
const prefixes = (path: string): string[] => {
  const { root } = parse(path);
  const parts = path.slice(root.length).split(sep);
  return parts.map((_, index) => join(root, ...parts.slice(0, index + 1)));
};

/** The calls since the last `fake.calls.length = 0` that named `path` or a path inside it. */
const callsAt = (path: string) =>
  fake.calls.filter(([, each]) => each === path || each.startsWith(`${path}${sep}`));

/** What `run` threw, or undefined. */
function thrown(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  return undefined;
}
const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

/** Where the folder at `path` leads now (`seeRoot`), as a reader sees a root. */
function seenAt(path: string): RootSeen {
  const seen = seeRoot(path);
  if (seen === undefined) throw new Error(`${path} is not a folder`);
  return seen;
}

/** What a read returns, its chats' messages included, as one text to search. */
async function everything(home: OpenClawHome): Promise<string> {
  const chats = home.bots.flatMap((bot) => bot.chats.map((chat) => all(chat.messages())));
  return JSON.stringify([home, await Promise.all(chats)]);
}

/** A home whose one bot, `main`, has `entry`'s settings and a workspace, with a file outside. */
function homeWith(entry: object) {
  const root = realpathSync.native(tempDir("oc-win-"));
  const dir = join(root, "openclaw");
  write(
    join(dir, "openclaw.json"),
    JSON.stringify({ agents: { list: [{ id: "main", default: true, ...entry }] } }),
  );
  write(join(dir, "workspace", "SOUL.md"), "# Soul\n");
  write(join(root, "outside", "secret.md"), `${DECOY} outside the home\n`);
  return { root, dir, workspace: join(dir, "workspace"), outside: join(root, "outside") };
}

/**
 * The folder's short (8.3) name as Windows gives it, the path itself where none is made. The path
 * goes to PowerShell as a value, never as code.
 */
const shortOf = (folder: string): string =>
  execFileSync(
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      "(New-Object -ComObject Scripting.FileSystemObject).GetFolder($env:FOLDER).ShortPath",
    ],
    { encoding: "utf8", env: { ...process.env, FOLDER: folder } },
  ).trim();

describe.runIf(isWindows)("a home's files on Windows", () => {
  it("reads no file a link took the place of between the reader's look and its open", () => {
    const made = homeWith({});
    const soul = join(made.workspace, "SOUL.md");
    const secret = join(made.outside, "secret.md");
    fake.lstat = {
      path: soul,
      run() {
        unlinkSync(soul);
        symlinkSync(secret, soul, "file");
      },
    };
    onTestFinished(() => void (fake.lstat = undefined));
    const home = readOpenClawHome(made.dir);
    expect(fake.lstat).toBeUndefined();
    expect(home.bots[0]?.files).toEqual([]);
    expect(home.skipped).toContainEqual(expect.objectContaining({ where: soul, why: "a link" }));
    expect(JSON.stringify(home)).not.toContain(sha256(`${DECOY} outside the home\n`));
  });

  it("reads nothing through a junction where it builds a path, and says each is a link", async () => {
    const made = homeWith({});
    const away = (name: string) => {
      const folder = join(made.outside, name);
      mkdirSync(folder, { recursive: true });
      return folder;
    };
    write(join(away("memory"), "notes.md"), `${DECOY} memory\n`);
    write(join(away("skills"), "k", "SKILL.md"), `---\nname: k\ndescription: ${DECOY}\n---\n`);
    write(join(away("pics"), "pic.png"), DECOY);
    write(join(away("sessions"), "sessions.json"), JSON.stringify({ k: { sessionId: DECOY } }));
    write(join(away("other"), "AGENTS.md"), `${DECOY} other\n`);
    write(
      join(made.dir, "openclaw.json"),
      JSON.stringify({
        agents: {
          list: [
            {
              id: "main",
              default: true,
              identity: { avatar: "pics_dir::$INDEX_ALLOCATION\\pic.png" },
            },
            { id: "other" },
          ],
        },
      }),
    );
    const junction = (target: string, at: string) => {
      mkdirSync(join(at, ".."), { recursive: true });
      symlinkSync(target, at, "junction");
    };
    junction(join(made.outside, "memory"), join(made.workspace, "memory"));
    junction(join(made.outside, "skills"), join(made.workspace, "skills"));
    junction(join(made.outside, "pics"), join(made.workspace, "pics_dir"));
    junction(join(made.outside, "sessions"), join(made.dir, "agents", "main", "sessions"));
    junction(join(made.outside, "other"), join(made.dir, "workspace-other"));
    const before = treeHash(made.root);
    const home = readOpenClawHome(made.dir);
    expect(await everything(home)).not.toContain(DECOY);
    expect(
      home.bots.map((bot) => [bot.id, bot.files.map((file) => file.name), bot.skills]),
    ).toEqual([
      ["main", ["SOUL.md"], []],
      ["other", [], []],
    ]);
    expect(home.bots[0]?.picture).toBeUndefined();
    const links = home.skipped.filter((each) => each.why === "a link").map((each) => each.where);
    expect(links).toEqual(
      expect.arrayContaining([
        join(made.workspace, "memory"),
        join(made.workspace, "skills"),
        join(made.workspace, "pics_dir::$INDEX_ALLOCATION\\pic.png"),
        join(made.dir, "workspace-other"),
      ]),
    );
    expect(treeHash(made.root)).toEqual(before);
  });

  it("reads no folder it never opens when the settings name it in another letter case or by its short name", () => {
    const made = homeWith({});
    const codex = join(made.dir, "agents", "main", "agent", "codex-home");
    write(join(codex, "AGENTS.md"), `${DECOY} codex\n`);
    write(join(codex, "skills", "k", "SKILL.md"), `---\nname: k\ndescription: ${DECOY}\n---\n`);
    const credentials = join(made.dir, "credentials");
    write(join(credentials, "SOUL.md"), `${DECOY} credentials\n`);
    const spellings = [
      codex,
      ...caseAliases(codex),
      shortOf(codex),
      credentials,
      ...caseAliases(credentials),
      `${shortOf(credentials)}\\`,
    ];
    for (const workspace of spellings) {
      write(
        join(made.dir, "openclaw.json"),
        JSON.stringify({ agents: { list: [{ id: "main", default: true, workspace }] } }),
      );
      const home = readOpenClawHome(made.dir);
      expect(JSON.stringify(home), workspace).not.toContain(DECOY);
      expect(home.bots[0]?.files, workspace).toEqual([]);
      expect(home.skipped, workspace).toContainEqual(
        expect.objectContaining({ what: "bot workspace", why: "a folder that is never read" }),
      );
    }
  });
});

describe.runIf(isWindows)("where homes are on Windows", () => {
  it("takes `~\\` for the home folder, as OpenClaw and Hermes do", () => {
    const made = homeWith({ workspace: "~\\work" });
    write(join(made.root, "work", "AGENTS.md"), "# Work\n");
    const home = readOpenClawHome(made.dir, { home: made.root });
    expect(home.bots[0]).toMatchObject({ workspace: join(made.root, "work") });
    expect(home.bots[0]?.files.map((file) => file.name)).toEqual(["AGENTS.md"]);

    mkdirSync(join(made.root, "hermes-here"));
    expect(
      findHermesHomes({
        home: made.root,
        env: { HERMES_HOME: "~\\hermes-here" },
        platform: "win32",
      }),
    ).toEqual([{ dir: join(made.root, "hermes-here"), from: "hermes-home" }]);
  });

  it("takes `HERMES_HOME` in another letter case as the folder on the disk, and finds that folder once", () => {
    const root = realpathSync.native(tempDir("oc-find-"));
    const dir = join(root, ".hermes");
    const coder = join(dir, "profiles", "coder");
    mkdirSync(coder, { recursive: true });
    const find = (value: string) =>
      findHermesHomes({ home: root, env: { HERMES_HOME: value }, platform: "win32" });
    const upper = join(dir, "PROFILES", "CODER");
    const other = join(root, ".HERMES");
    const paths: [string, string][] = [[coder, dir]];
    const rootAlias = !caseCounts(root);
    const profilesAlias = !caseCounts(dir);
    if (profilesAlias && !caseCounts(dirname(coder))) paths.push([upper, dir]);
    if (rootAlias && profilesAlias) paths.push([join(other, "Profiles", "coder"), other]);
    for (const [value, at] of paths) {
      const found = find(value);
      expect(found, value).toEqual([{ dir: at, from: "hermes-home", profile: "coder" }]);
      const home = readHermesHome(at, { activeProfile: found[0]?.profile ?? "missing" });
      expect(home.bots.filter((bot) => bot.active).map((bot) => bot.id)).toEqual(["coder"]);
    }
    expect(find(dir)).toEqual([{ dir, from: "hermes-home" }]);
    if (rootAlias) expect(find(other)).toEqual([{ dir: other, from: "hermes-home" }]);
    // Where letter case counts, `PROFILES` is another folder, and `PROFILES\CODER` a home of its own.
    mkdirSync(upper, { recursive: true });
    fake.realpaths.set(join(dir, "PROFILES"), join(dir, "PROFILES"));
    fake.realpaths.set(upper, upper);
    fake.inos.set(join(dir, "PROFILES"), () => 1n);
    expect(find(upper)).toEqual([
      { dir: upper, from: "hermes-home" },
      { dir, from: "default" },
    ]);
  });

  it("takes `HERMES_HOME` as a profile of its root when the folder that holds it is spelled `Profiles` on the disk", () => {
    const root = realpathSync.native(tempDir("oc-find-"));
    const dir = join(root, ".hermes");
    const coder = join(dir, "Profiles", "coder");
    mkdirSync(coder, { recursive: true });
    const find = (value: string) =>
      findHermesHomes({ home: root, env: { HERMES_HOME: value }, platform: "win32" });
    if (caseCounts(dir)) {
      // Only a folder called `profiles` holds profiles here.
      expect(find(coder)).toEqual([
        { dir: coder, from: "hermes-home" },
        { dir, from: "default" },
      ]);
      expect(find(join(dir, "profiles", "coder"))).toEqual([{ dir, from: "default" }]);
      return;
    }
    const paths = [coder, join(dir, "profiles", "coder")];
    if (!caseCounts(dirname(coder))) paths.push(join(dir, "PROFILES", "CODER"));
    for (const value of paths) {
      const found = find(value);
      expect(found, value).toEqual([{ dir, from: "hermes-home", profile: "coder" }]);
      const home = readHermesHome(dir, { activeProfile: found[0]?.profile ?? "missing" });
      expect(home.bots.map((bot) => [bot.id, bot.active])).toEqual([
        ["default", false],
        ["coder", true],
      ]);
    }
  });

  it("finds the folder OPENCLAW_STATE_DIR names once, as the variable names it, in another letter case or by its short name", () => {
    const root = realpathSync.native(tempDir("oc-find-"));
    const dir = join(root, ".openclaw-synthetic");
    mkdirSync(dir);
    const upper = join(root, ".OPENCLAW-SYNTHETIC");
    for (const value of [dir, shortOf(dir), ...(caseCounts(root) ? [] : [upper])]) {
      expect(findOpenClawHomes({ home: root, env: { OPENCLAW_STATE_DIR: value } }), value).toEqual([
        { dir: value, from: "state-dir" },
      ]);
    }
    // Where letter case counts, the two spellings are two folders, and each is a home.
    mkdirSync(upper, { recursive: true });
    fake.realpaths.set(upper, upper);
    expect(findOpenClawHomes({ home: root, env: { OPENCLAW_STATE_DIR: upper } })).toEqual([
      { dir: upper, from: "state-dir" },
      { dir, from: "profile" },
    ]);
  });

  it("takes no chosen folder inside one kept out when it is named in another letter case or by its short name", () => {
    const root = realpathSync.native(tempDir("oc-chosen-"));
    const engine = join(root, "engine-home");
    const inside = join(engine, "bots", "a-bot");
    write(join(inside, "openclaw.json"), "{}");
    write(join(root, "elsewhere", "openclaw.json"), "{}");
    expect(chosenHomeKind(join(root, "elsewhere"), [engine])).toBe("openclaw");
    for (const path of [inside, ...caseAliases(inside), join(shortOf(engine), "bots", "a-bot")]) {
      expect(chosenHomeKind(path, [engine]), path).toBeUndefined();
    }
  });

  it("refuses a chosen folder on a share or a device by its text, before anything is looked at", () => {
    const root = realpathSync.native(tempDir("oc-chosen-"));
    const claw = join(root, "claw");
    write(join(claw, "openclaw.json"), "{}");
    const admin = claw.replace(/^([A-Za-z]):/, "\\\\localhost\\$1$");
    for (const path of [
      "\\\\server\\share\\claw",
      "//server/share/claw",
      "\\/server\\share\\claw",
      "/\\server/share/claw",
      admin,
      `\\\\?\\${claw}`,
      `//?/${claw}`,
      `\\\\.\\${claw}`,
      "\\\\?\\UNC\\server\\share\\claw",
      "\\\\?\\GLOBALROOT\\Device\\Mup\\server\\share\\claw",
      // Incomplete: resolving would make each a drive's path.
      "\\\\synthetic",
      "\\/synthetic",
      "/\\synthetic",
      "//./",
      "//?/",
    ]) {
      fake.calls.length = 0;
      expect(chosenHomeKind(path, []), path).toBeUndefined();
      expect(fake.calls, path).toEqual([]);
    }
    // A local folder in any spelling the system takes is still a home.
    for (const path of [claw, ...caseAliases(claw), join(shortOf(root), "claw")]) {
      expect(chosenHomeKind(path, []), path).toBe("openclaw");
    }
  });

  it("looks at each part of a chosen folder before it resolves it, and resolves none through a junction", () => {
    const root = realpathSync.native(tempDir("oc-chosen-"));
    write(join(root, "real", "claw", "openclaw.json"), "{}");
    symlinkSync(join(root, "real"), join(root, "via"), "junction");
    const keepOut = [join(root, "engine")];
    fake.calls.length = 0;
    expect(chosenHomeKind(join(root, "via", "claw"), keepOut)).toBe("link");
    expect(fake.calls).toEqual(prefixes(join(root, "via")).map((path) => ["lstat", path]));

    fake.calls.length = 0;
    const claw = join(root, "real", "claw");
    expect(chosenHomeKind(claw, keepOut)).toBe("openclaw");
    const resolved = fake.calls.findIndex(([call]) => call === "realpath");
    expect(fake.calls.slice(0, resolved)).toEqual(prefixes(claw).map((path) => ["lstat", path]));
    expect(fake.calls[resolved]).toEqual(["realpath", claw]);
  });

  it("takes a chosen home whose settings are a link that stays local, and refuses one that leads to a share without following it", () => {
    const root = realpathSync.native(tempDir("oc-chosen-"));
    write(join(root, "kept", "openclaw.json"), "{}");
    const claw = join(root, "claw");
    mkdirSync(claw);
    const settings = join(claw, "openclaw.json");
    symlinkSync(join("..", "kept", "openclaw.json"), settings, "file");
    expect(chosenHomeKind(claw, [])).toBe("openclaw");
    // A link on the way to one that leads to a share.
    const hop = join(root, "hop");
    symlinkSync(join(root, "kept", "openclaw.json"), hop, "file");
    unlinkSync(settings);
    symlinkSync(hop, settings, "file");
    expect(chosenHomeKind(claw, [])).toBe("openclaw");
    for (const [link, target] of [
      [settings, "\\\\server\\share\\openclaw.json"],
      [settings, "//server/share/openclaw.json"],
      [settings, "\\??\\UNC\\server\\share\\openclaw.json"],
      [settings, "\\??\\GLOBALROOT\\Device\\Mup\\server\\share\\openclaw.json"],
      [settings, "\\openclaw.json"],
      [hop, "\\\\server\\share\\openclaw.json"],
    ] as const) {
      fake.links.set(link, target);
      fake.calls.length = 0;
      expect(chosenHomeKind(claw, []), target).toBeUndefined();
      const looked = callsAt(settings).concat(link === hop ? callsAt(hop) : []);
      expect(
        looked.every(([call]) => call === "lstat" || call === "readlink"),
        target,
      ).toBe(true);
      expect(callsAt(join(root, "kept")), target).toEqual([]);
      fake.links.clear();
    }
  });

  it("refuses a workspace or agent folder the settings name on a share or a device, before anything is looked at", () => {
    const made = homeWith({});
    const notLocal = "on a network share or a device";
    for (const path of [
      "\\\\server\\share\\work",
      "//server/share/work",
      "\\/server/share\\work",
      "\\\\?\\UNC\\server\\share\\work",
      `\\\\?\\${made.workspace}`,
      `//./${made.workspace.replaceAll("\\", "/")}`,
      // Incomplete: resolving would make each a drive's path.
      "\\\\synthetic",
      "\\/synthetic",
      "/\\synthetic\\work",
      "//./",
      "//?/",
    ]) {
      const read = (settings: object, workspaceDir?: string) => {
        write(join(made.dir, "openclaw.json"), JSON.stringify({ agents: settings }));
        fake.calls.length = 0;
        const home = readOpenClawHome(made.dir, workspaceDir ? { workspaceDir } : {});
        expect(callsAt(made.workspace), path).toEqual([]);
        expect(
          fake.calls.filter(([, each]) => each.startsWith(path)),
          path,
        ).toEqual([]);
        expect(
          home.bots.map((bot) => [bot.workspace, bot.agentDir, bot.files]),
          path,
        ).toEqual(home.bots.map(() => [undefined, undefined, []]));
        return home.skipped;
      };
      expect(
        read({ list: [{ id: "main", default: true, workspace: path, agentDir: path }] }),
      ).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ what: "bot workspace", where: path, why: notLocal }),
          expect.objectContaining({ what: "agent folder", where: "main", why: notLocal }),
        ]),
      );
      expect(
        read({
          defaults: { workspace: path },
          list: [{ id: "main", default: true }, { id: "other" }],
        }),
      ).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ what: "bot workspace", where: path, why: notLocal }),
        ]),
      );
      expect(read({ list: [{ id: "main", default: true }] }, path)).toContainEqual(
        expect.objectContaining({ what: "bot workspace", where: path, why: notLocal }),
      );
    }
  });

  it("reads a folder the settings name by the spelling it checked, never as written", () => {
    const made = homeWith({});
    const written = made.workspace.replaceAll("\\", "/");
    write(
      join(made.dir, "openclaw.json"),
      JSON.stringify({ agents: { list: [{ id: "main", default: true, workspace: written }] } }),
    );
    fake.calls.length = 0;
    const home = readOpenClawHome(made.dir);
    expect(home.bots[0]).toMatchObject({ workspace: made.workspace });
    expect(home.bots[0]?.files.map((file) => file.name)).toEqual(["SOUL.md"]);
    expect(fake.calls.filter(([, path]) => path.startsWith(written))).toEqual([]);
  });

  it("refuses a folder the settings name when a link on the way leads to a share, without following it", () => {
    const made = homeWith({});
    write(join(made.outside, "work", "AGENTS.md"), "# Work\n");
    mkdirSync(join(made.root, "inner-target"));
    symlinkSync(join(made.root, "inner-target"), join(made.outside, "inner"), "junction");
    const linked = join(made.root, "linked");
    symlinkSync(made.outside, linked, "junction");
    const read = (workspace: string) => {
      write(
        join(made.dir, "openclaw.json"),
        JSON.stringify({ agents: { list: [{ id: "main", default: true, workspace }] } }),
      );
      fake.calls.length = 0;
      return readOpenClawHome(made.dir);
    };
    // Links that stay local lead to a root as before.
    const work = join(linked, "work");
    expect(read(work).bots[0]).toMatchObject({ workspace: work });
    expect(read(work).bots[0]?.files.map((file) => file.name)).toEqual(["AGENTS.md"]);

    fake.links.set(linked, "\\\\server\\share");
    let home = read(work);
    expect(home.bots[0]?.workspace).toBeUndefined();
    expect(home.skipped).toContainEqual(
      expect.objectContaining({ what: "bot workspace", where: work, why: WHY.notLocal }),
    );
    expect(callsAt(linked)).toEqual([
      ["lstat", linked],
      ["readlink", linked],
    ]);
    expect(callsAt(made.outside)).toEqual([]);
    fake.links.clear();

    // The second link on the way, inside where the first leads.
    fake.links.set(join(made.outside, "inner"), "//server/share");
    const deeper = join(linked, "inner", "work");
    home = read(deeper);
    expect(home.bots[0]?.workspace).toBeUndefined();
    expect(home.skipped).toContainEqual(
      expect.objectContaining({ what: "bot workspace", where: deeper, why: WHY.notLocal }),
    );
    expect(callsAt(join(made.outside, "inner"))).toEqual([
      ["lstat", join(made.outside, "inner")],
      ["readlink", join(made.outside, "inner")],
    ]);
    expect(callsAt(join(made.root, "inner-target"))).toEqual([]);
  });
});

describe.runIf(isWindows)("a home's own folders that lead to a share on Windows", () => {
  /** `rel` in a new home, a junction to a local folder that the test says leads to `target`. */
  function linkedHome(rel: string, target?: string) {
    const made = homeWith({});
    write(join(made.root, "work", "AGENTS.md"), "# Work\n");
    const link = join(made.dir, rel);
    const there = join(made.root, "there");
    mkdirSync(there);
    mkdirSync(join(link, ".."), { recursive: true });
    symlinkSync(there, link, "junction");
    if (target !== undefined) fake.links.set(link, target);
    return { ...made, link, there, work: join(made.root, "work") };
  }

  const read = (made: { dir: string }, workspace: string) => {
    write(
      join(made.dir, "openclaw.json"),
      JSON.stringify({ agents: { list: [{ id: "main", default: true, workspace }] } }),
    );
    fake.calls.length = 0;
    return readOpenClawHome(made.dir);
  };

  it("refuses every folder, and resolves none of them, when where the sign-ins, state, agents or a Codex home is leads to a share", () => {
    for (const rel of [
      "credentials",
      "state",
      "agents",
      join("agents", "main"),
      join("agents", "main", "agent", "codex-home"),
    ]) {
      const made = linkedHome(rel, "\\\\server\\share\\there");
      for (const workspace of [made.work, join(made.dir, "workspace")]) {
        const home = read(made, workspace);
        expect(
          callsAt(made.link).filter(([call]) => call !== "lstat" && call !== "readlink"),
          rel,
        ).toEqual([]);
        expect(callsAt(made.there), rel).toEqual([]);
        expect(home.bots[0]?.workspace, rel).toBeUndefined();
        expect(home.bots[0]?.files, rel).toEqual([]);
        expect(home.skipped, rel).toContainEqual(
          expect.objectContaining({ what: "bot workspace", where: workspace, why: WHY.unsure }),
        );
      }
    }
  });

  it("still refuses what such a folder leads to when it stays local, and reads every other folder", () => {
    for (const rel of ["credentials", join("agents", "main", "agent", "codex-home")]) {
      const made = linkedHome(rel);
      write(join(made.there, "AGENTS.md"), `${DECOY} private\n`);
      const refused = read(made, made.there);
      expect(JSON.stringify(refused), rel).not.toContain(DECOY);
      expect(refused.skipped, rel).toContainEqual(
        expect.objectContaining({ what: "bot workspace", why: WHY.neverRead }),
      );
      expect(
        read(made, made.work).bots[0]?.files.map((file) => file.name),
        rel,
      ).toEqual(["AGENTS.md"]);
    }
  });

  it("does not resolve the default agent folder when it has become a link to a share", () => {
    const made = homeWith({});
    const agent = join(made.dir, "agents", "main", "agent");
    mkdirSync(agent, { recursive: true });
    const there = join(made.root, "there");
    mkdirSync(there);
    const given = join(made.root, "agent-elsewhere");
    mkdirSync(given);
    const settings = join(made.dir, "openclaw.json");
    write(
      settings,
      JSON.stringify({ agents: { list: [{ id: "main", default: true, agentDir: given }] } }),
    );
    // Once the reader has looked at the home's own folders and turns to its settings, the
    // default agent folder becomes a link to a share.
    fake.lstat = {
      path: settings,
      run() {
        rmSync(agent, { recursive: true });
        symlinkSync(there, agent, "junction");
        fake.links.set(agent, "\\\\server\\share\\agent");
        fake.calls.length = 0;
      },
    };
    onTestFinished(() => void (fake.lstat = undefined));
    const home = readOpenClawHome(made.dir);
    expect(fake.lstat).toBeUndefined();
    expect(home.bots[0]?.agentDir).toBe(given);
    expect(callsAt(agent).filter(([call]) => call !== "lstat" && call !== "readlink")).toEqual([]);
    expect(callsAt(there)).toEqual([]);
  });

  it("finds no home on a share or a device, from a variable or the home folder, and looks at nothing there", () => {
    const root = realpathSync.native(tempDir("oc-find-"));
    mkdirSync(join(root, ".openclaw"));
    mkdirSync(join(root, ".hermes"));
    const linked = join(root, "linked");
    mkdirSync(join(root, "there", "hermes"), { recursive: true });
    symlinkSync(join(root, "there"), linked, "junction");
    fake.links.set(linked, "\\\\server\\share");
    /** The home folder, a folder above it or one inside it. */
    const nearHome = (path: string) =>
      path === root || path.startsWith(`${root}${sep}`) || prefixes(root).includes(path);
    const only = {
      openclaw: [{ dir: join(root, ".openclaw"), from: "default" }],
      hermes: [{ dir: join(root, ".hermes"), from: "default" }],
    };
    for (const value of [
      "\\\\server\\share\\x",
      "//server/share/x",
      "\\\\synthetic",
      "\\/synthetic",
      "/\\synthetic",
      "//./",
      "//?/",
      "\\\\.\\C:\\x",
      "\\\\?\\UNC\\server\\share",
      linked,
    ]) {
      fake.calls.length = 0;
      expect(findOpenClawHomes({ home: root, env: { OPENCLAW_STATE_DIR: value } }), value).toEqual(
        only.openclaw,
      );
      const env = { HERMES_HOME: value, LOCALAPPDATA: value };
      expect(findHermesHomes({ home: root, env, platform: "win32" }), value).toEqual(only.hermes);
      expect(
        fake.calls.filter(([, path]) => !nearHome(path)),
        value,
      ).toEqual([]);
      expect(
        callsAt(linked).filter(([call]) => call !== "lstat" && call !== "readlink"),
        value,
      ).toEqual([]);
    }
    fake.calls.length = 0;
    for (const home of ["\\\\server\\share\\me", "\\\\synthetic\\me", "//./me"]) {
      expect(findOpenClawHomes({ home, env: {} }), home).toEqual([]);
      expect(findHermesHomes({ home, env: {}, platform: "win32" }), home).toEqual([]);
      expect(
        thrown(() => readOpenClawHome(home)),
        home,
      ).toBeInstanceOf(Error);
      expect(
        thrown(() => readHermesHome(home)),
        home,
      ).toBeInstanceOf(Error);
      expect(whyCantReadOpenClawHome(home), home).toBe("folder");
      expect(whyCantReadHermesHome(home), home).toBe("folder");
    }
    expect(fake.calls).toEqual([]);
  });
});

describe.runIf(isWindows)("a folder taken as given on Windows", () => {
  it("leads where it did while its links stay as they were, and a link to a share is never followed", () => {
    const root = realpathSync.native(tempDir("oc-root-"));
    const real = join(root, "real");
    mkdirSync(join(real, "work"), { recursive: true });
    mkdirSync(join(root, "other", "work"), { recursive: true });
    const via = join(root, "via");
    symlinkSync(real, via, "junction");
    const work = join(via, "work");
    const seen = seeRoot(work);
    expect(seen?.real).toBe(join(real, "work"));
    expect(stillLeads(work, seen)).toBe(true);

    // The link above it now leads to a share: looked at, never followed.
    fake.links.set(via, "\\\\server\\share");
    fake.calls.length = 0;
    expect(stillLeads(work, seen)).toBe(false);
    expect(callsAt(via)).toEqual([
      ["lstat", via],
      ["readlink", via],
    ]);
    fake.links.clear();

    // The link above it, or the folder itself, made again to lead to another folder.
    rmdirSync(via);
    symlinkSync(join(root, "other"), via, "junction");
    expect(stillLeads(work, seen)).toBe(false);
    rmdirSync(via);
    mkdirSync(via);
    symlinkSync(join(root, "other", "work"), work, "junction");
    expect(stillLeads(work, seen)).toBe(false);
    expect(stillLeads(work, undefined)).toBe(false);
  });
});

describe.runIf(isWindows)("a home's settings that are a link on Windows", () => {
  /** A home whose settings are a link, through another, to `kept`, a roster of one bot. */
  function linkedSettings() {
    const root = realpathSync.native(tempDir("oc-settings-"));
    const kept = join(root, "kept", "openclaw.json");
    write(kept, JSON.stringify({ agents: { list: [{ id: "kept", default: true }] } }));
    const hop = join(root, "hop");
    symlinkSync(kept, hop, "file");
    const dir = join(root, "claw");
    mkdirSync(dir);
    const settings = join(dir, "openclaw.json");
    symlinkSync(hop, settings, "file");
    return { root, dir, settings, hop, kept };
  }

  it("reads where a link that stays local leads, and opens only that file", () => {
    const made = linkedSettings();
    expect(chosenHomeKind(made.dir, [])).toBe("openclaw");
    fake.opens.length = 0;
    expect(readOpenClawHome(made.dir).bots.map((bot) => bot.id)).toEqual(["kept"]);
    const opened = fake.opens.map((open) => open.path);
    expect(opened).toContain(made.kept);
    expect(opened.filter((path) => path === made.settings || path === made.hop)).toEqual([]);
  });

  it("opens nothing when the settings of a home found or chosen now lead to a share", () => {
    const made = linkedSettings();
    expect(chosenHomeKind(made.dir, [])).toBe("openclaw");
    for (const link of [made.settings, made.hop]) {
      fake.links.set(link, "\\\\server\\share\\openclaw.json");
      fake.calls.length = 0;
      const home = readOpenClawHome(made.dir);
      expect(home.bots).toEqual([]);
      expect(home.skipped).toContainEqual(
        expect.objectContaining({ what: "settings", why: WHY.unreadable }),
      );
      expect(whyCantReadOpenClawHome(made.dir)).toBe("settings");
      const looked = callsAt(made.settings).concat(callsAt(made.hop));
      expect(
        looked.filter(([call]) => call !== "lstat" && call !== "readlink"),
        link,
      ).toEqual([]);
      expect(callsAt(made.kept), link).toEqual([]);
      fake.links.clear();
    }
  });

  it("reads no byte where the link leads once the home is a link to another, with the file open", () => {
    const made = linkedSettings();
    const other = join(made.root, "other");
    mkdirSync(other);
    // On Windows the open looks at its descriptor once itself, before the reader does.
    fake.fstat = { path: made.kept, after: 1, run: junctionFor(made.dir, other) };
    expect(thrown(() => readOpenClawHome(made.dir))).toBeInstanceOf(Error);
    expect(fake.fstat).toBeUndefined();
    expect(fake.reads.filter((path) => path === made.kept)).toEqual([]);
    const opens = fake.opens.filter((open) => open.path === made.kept);
    expect(opens.length).toBeGreaterThan(0);
    expect(opens.every((open) => open.closed)).toBe(true);
  });

  it("opens nothing when plain settings become a link to a share between the look and the read", () => {
    const made = homeWith({});
    const settings = join(made.dir, "openclaw.json");
    write(
      join(made.outside, "openclaw.json"),
      JSON.stringify({ agents: { list: [{ id: "decoy", name: DECOY }] } }),
    );
    fake.lstat = {
      path: settings,
      run() {
        unlinkSync(settings);
        symlinkSync(join(made.outside, "openclaw.json"), settings, "file");
        fake.links.set(settings, "\\\\server\\share\\openclaw.json");
      },
    };
    onTestFinished(() => void (fake.lstat = undefined));
    fake.calls.length = 0;
    const home = readOpenClawHome(made.dir);
    expect(fake.lstat).toBeUndefined();
    expect(JSON.stringify(home)).not.toContain(DECOY);
    expect(home.skipped).toContainEqual(
      expect.objectContaining({ what: "settings", why: WHY.unreadable }),
    );
    expect(callsAt(settings).filter(([call]) => call !== "lstat" && call !== "readlink")).toEqual(
      [],
    );
  });
});

describe.runIf(isWindows)("a file opened without following a link on Windows", () => {
  it("is closed again when its descriptor can't be looked at, and is the caller's when it can", () => {
    const made = homeWith({});
    const soul = join(made.workspace, "SOUL.md");
    const opensAt = () => fake.opens.filter((open) => open.path === soul);
    fake.fstat = { path: soul, after: 0 };
    expect(thrown(() => openNoFollow(soul))).toMatchObject({ code: "EIO" });
    fake.fstat = { path: soul, after: 0 };
    const workspace = seenAt(made.workspace);
    expect(fileFacts("SOUL.md", made.workspace, workspace, "SOUL.md")).toEqual({
      why: WHY.unreadable,
    });
    expect(fake.fstat).toBeUndefined();
    expect(opensAt().map((open) => open.closed)).toEqual([true, true]);

    const fd = openNoFollow(soul);
    expect(opensAt().at(-1)).toEqual({ fd, path: soul, closed: false });
    closeSync(fd);
    expect(fileFacts("SOUL.md", made.workspace, workspace, "SOUL.md")).toMatchObject({
      name: "SOUL.md",
      size: 7,
    });
    expect(opensAt().every((open) => open.closed)).toBe(true);
  });
});

describe("a picture path in Windows forms", () => {
  it("is taken only inside the workspace, with either separator", () => {
    const made = homeWith({});
    write(join(made.workspace, "avatars", "pebble.png"), "png");
    const picture = (avatar: string) => {
      write(
        join(made.dir, "openclaw.json"),
        JSON.stringify({ agents: { list: [{ id: "main", default: true, identity: { avatar } }] } }),
      );
      const home = readOpenClawHome(made.dir);
      return home.bots[0]?.picture ?? home.skipped.find((each) => each.what === "picture")?.why;
    };
    const inside = { kind: "file", path: join(made.workspace, "avatars", "pebble.png") };
    expect(picture("avatars\\pebble.png")).toEqual(inside);
    expect(picture("avatars/pebble.png")).toEqual(inside);
    for (const avatar of [
      "..\\outside\\secret.md",
      "avatars\\..\\..\\..\\outside\\secret.md",
      "C:\\outside.png",
      "C:outside.png",
      "\\outside.png",
      "\\\\server\\share\\pebble.png",
      "\\\\?\\C:\\pebble.png",
      "\\\\.\\C:\\pebble.png",
      "//server/share/pebble.png",
    ]) {
      expect(picture(avatar), avatar).toBe("outside the workspace");
    }
  });
});

describe("a chosen folder's keep-out check", () => {
  it("refuses the folder when it or a folder kept out can't be resolved, and passes a kept-out folder that is not there", () => {
    const root = realpathSync.native(tempDir("oc-chosen-"));
    const claw = join(root, "claw");
    write(join(claw, "openclaw.json"), "{}");
    const engine = join(root, "engine");
    mkdirSync(engine);
    expect(chosenHomeKind(claw, [engine, join(root, "gone")])).toBe("openclaw");
    for (const [path, code] of [
      [claw, "EACCES"],
      [claw, "ENOENT"],
      [engine, "EACCES"],
      [engine, "EPERM"],
    ] as const) {
      fake.realpathFails.set(path, code);
      expect(chosenHomeKind(claw, [engine]), `${path} ${code}`).toBeUndefined();
      fake.realpathFails.clear();
    }
  });
});

describe("an agents folder that is a link", () => {
  /** A home whose `agents` is a link to a folder beside it that holds a bot's Codex home. */
  function linkedAgents() {
    const made = homeWith({});
    const target = join(made.root, "agents-real");
    const codex = join(target, "main", "agent", "codex-home");
    write(join(codex, "AGENTS.md"), `${DECOY} codex\n`);
    write(join(codex, "skills", "k", "SKILL.md"), `---\nname: k\ndescription: ${DECOY}\n---\n`);
    symlinkSync(target, join(made.dir, "agents"), "junction");
    return { ...made, target, codex };
  }

  const read = (made: { dir: string }, workspace: string) => {
    write(
      join(made.dir, "openclaw.json"),
      JSON.stringify({ agents: { list: [{ id: "main", default: true, workspace }] } }),
    );
    return readOpenClawHome(made.dir);
  };

  /** The calls that named a path below the home's `agents` link, or where it leads. */
  const belowLink = (made: { dir: string; target: string }) => [
    ...callsAt(made.target),
    ...callsAt(join(made.dir, "agents")).filter(([, path]) => path !== join(made.dir, "agents")),
  ];

  it("is never listed nor looked below, and no folder the settings name is read", () => {
    const made = linkedAgents();
    write(join(made.target, "main", "notes", "AGENTS.md"), `${DECOY} notes\n`);
    write(join(made.root, "work", "AGENTS.md"), `${DECOY} work\n`);
    // A Codex home where the link leads and named through it, another folder there, which a plain
    // `agents` folder's listing would show to be no Codex home, and a folder elsewhere, which a
    // link below where it leads could make one.
    for (const workspace of [
      join(made.dir, "agents", "main", "agent", "codex-home"),
      made.codex,
      join(made.codex, "skills"),
      join(made.target, "main", "notes"),
      join(made.dir, "agents", "main", "notes"),
      join(made.root, "work"),
    ]) {
      fake.calls.length = 0;
      const home = read(made, workspace);
      expect(belowLink(made), workspace).toEqual([]);
      expect(JSON.stringify(home), workspace).not.toContain(DECOY);
      expect(home.bots[0]?.workspace, workspace).toBeUndefined();
      expect(home.skipped, workspace).toContainEqual(
        expect.objectContaining({ what: "bot workspace", where: workspace, why: WHY.unsure }),
      );
    }
  });

  it("refuses the workspace and the home's skills the reader finds by their own names too", () => {
    const made = linkedAgents();
    write(join(made.dir, "skills", "k", "SKILL.md"), skillText("k", DECOY));
    fake.readdirFails.set(made.target, "EACCES");
    const home = readOpenClawHome(made.dir);
    expect(belowLink(made)).toEqual([]);
    expect(home.bots[0]?.workspace).toBeUndefined();
    expect(home.bots[0]).toMatchObject({ files: [], skills: [] });
    expect(JSON.stringify(home)).not.toContain(DECOY);
    expect(home.skipped).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ what: "bot workspace", where: made.workspace, why: WHY.unsure }),
        expect.objectContaining({
          what: "skills",
          where: join(made.dir, "skills"),
          why: WHY.unsure,
        }),
      ]),
    );
  });

  it("hashes no file of a Codex home it makes of a folder in the workspace, and reads that file in a home whose `agents` is a plain folder", () => {
    const made = homeWith({});
    const note = join(made.workspace, "memory", "agent", "codex-home", "note.md");
    write(note, "# A note\n");
    write(join(made.dir, "skills", "k", "SKILL.md"), skillText("k", "kept"));
    // A plain `agents` folder: the same file is a memory note, and the home's skills are read.
    mkdirSync(join(made.dir, "agents", "main"), { recursive: true });
    const plain = readOpenClawHome(made.dir);
    expect(plain.bots[0]?.files.map((file) => file.name)).toEqual([
      "SOUL.md",
      "memory/agent/codex-home/note.md",
    ]);
    expect(plain.bots[0]?.skills.map((skill) => skill.name)).toEqual(["k"]);

    // `agents` a link to the workspace: `agents/memory/agent/codex-home` is that folder.
    rmSync(join(made.dir, "agents"), { recursive: true });
    symlinkSync(made.workspace, join(made.dir, "agents"), "junction");
    const home = readOpenClawHome(made.dir);
    expect(JSON.stringify(home)).not.toContain(sha256("# A note\n"));
    expect(home.bots[0]?.workspace).toBeUndefined();
    expect(home.bots[0]).toMatchObject({ files: [], skills: [] });
    expect(home.skipped).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ what: "bot workspace", where: made.workspace, why: WHY.unsure }),
        expect.objectContaining({
          what: "skills",
          where: join(made.dir, "skills"),
          why: WHY.unsure,
        }),
      ]),
    );
  });

  it("refuses the workspace the reader builds for a bot that is not the default", () => {
    const made = linkedAgents();
    const helper = join(made.dir, "workspace-helper");
    write(join(helper, "SOUL.md"), "# Helper\n");
    write(
      join(made.dir, "openclaw.json"),
      JSON.stringify({ agents: { list: [{ id: "main", default: true }, { id: "helper" }] } }),
    );
    const home = readOpenClawHome(made.dir);
    expect(home.bots.map((bot) => [bot.id, bot.workspace, bot.files])).toEqual([
      ["main", undefined, []],
      ["helper", undefined, []],
    ]);
    expect(home.skipped).toContainEqual(
      expect.objectContaining({ what: "bot workspace", where: helper, why: WHY.unsure }),
    );
  });
});

describe("an agents folder that is a plain folder", () => {
  it("is listed, so a Codex home a link below it leads to stays sealed and a folder elsewhere is read", () => {
    const made = homeWith({});
    const codex = join(made.root, "codex-real");
    write(join(codex, "AGENTS.md"), `${DECOY} codex\n`);
    mkdirSync(join(made.dir, "agents", "main", "agent"), { recursive: true });
    symlinkSync(codex, join(made.dir, "agents", "main", "agent", "codex-home"), "junction");
    write(join(made.root, "work", "AGENTS.md"), "# Work\n");
    const read = (workspace: string) => {
      write(
        join(made.dir, "openclaw.json"),
        JSON.stringify({ agents: { list: [{ id: "main", default: true, workspace }] } }),
      );
      return readOpenClawHome(made.dir);
    };
    const sealed = read(codex);
    expect(JSON.stringify(sealed)).not.toContain(DECOY);
    expect(sealed.skipped).toContainEqual(
      expect.objectContaining({ what: "bot workspace", where: codex, why: WHY.neverRead }),
    );
    const work = read(join(made.root, "work"));
    expect(work.bots[0]?.files.map((file) => file.name)).toEqual(["AGENTS.md"]);
  });

  it("is taken as a link when a link takes its place while it is listed, and nothing below that link is looked at", () => {
    const made = homeWith({});
    const agents = join(made.dir, "agents");
    mkdirSync(join(agents, "main"), { recursive: true });
    const target = join(made.root, "agents-real");
    write(join(target, "main", "agent", "codex-home", "AGENTS.md"), `${DECOY} codex\n`);
    const work = join(made.root, "work");
    write(join(work, "AGENTS.md"), "# Work\n");
    write(
      join(made.dir, "openclaw.json"),
      JSON.stringify({ agents: { list: [{ id: "main", default: true, workspace: work }] } }),
    );
    afterListing(agents, junctionFor(agents, target));
    const home = readOpenClawHome(made.dir);
    expect(fake.readdir).toBeUndefined();
    expect(callsAt(target)).toEqual([]);
    expect(home.bots[0]?.workspace).toBeUndefined();
    expect(home.skipped).toContainEqual(
      expect.objectContaining({ what: "bot workspace", where: work, why: WHY.unsure }),
    );
  });
});

describe("a protected folder inside a workspace", () => {
  /** A workspace holding the Codex home a link in the home's agents folder leads to. */
  function withCodexInside() {
    const made = homeWith({});
    const work = join(made.root, "work");
    const hidden = join(work, "private");
    write(join(hidden, "auth.json"), `${DECOY} codex\n`);
    write(join(work, "notes", "plan.md"), "# Plan\n");
    mkdirSync(join(made.dir, "agents", "main", "agent"), { recursive: true });
    symlinkSync(hidden, join(made.dir, "agents", "main", "agent", "codex-home"), "junction");
    const root = checkRoot(homePolicy(made.dir, seeRoot(made.dir)!), work);
    if ("why" in root) throw new Error(root.why);
    return { work, hidden, seen: root.seen };
  }

  it("is told by each folder's id from its own look, so a folder made a link since is never resolved", () => {
    const { work, seen } = withCodexInside();
    const notes = join(work, "notes");
    // Once looked at, `notes` is taken by a link to a share, which resolving it would follow.
    fake.lstat = { path: notes, run: () => fake.follows.set(notes, "\\\\server\\share\\notes") };
    expect(readText(work, seen, "notes/plan.md", 100)).toBe("# Plan\n");
    expect(fake.lstat).toBeUndefined();
    expect(
      fake.calls.filter(([call, path]) => call === "realpath" && path.startsWith(`${work}${sep}`)),
    ).toEqual([]);
  });

  it("stays shut by its id, in any spelling the volume takes, and by its place once replaced", () => {
    const { work, hidden, seen } = withCodexInside();
    expect(seen.sealed).toEqual([{ path: hidden, id: expect.stringMatching(/^\d+:\d+$/) }]);
    expect(findInside(work, "private/auth.json", seen)).toEqual({ why: WHY.neverRead });
    // Where letter case doesn't count, `PRIVATE` is the same folder by its id.
    const folded = existsSync(join(work, "PRIVATE"));
    expect(findInside(work, "PRIVATE/auth.json", seen)).toEqual({
      why: folded ? WHY.neverRead : WHY.missing,
    });
    // Moved, it keeps its id; another folder put in its place has another, and keeps its place.
    renameSync(hidden, join(work, "was-private"));
    write(join(hidden, "auth.json"), `${DECOY} again\n`);
    expect(findInside(work, "was-private/auth.json", seen)).toEqual({ why: WHY.neverRead });
    expect(findInside(work, "private/auth.json", seen)).toEqual({ why: WHY.neverRead });
  });
});

describe("a folder at the root of a drive", () => {
  it.runIf(isWindows)("holds every folder on its drive and none beside it, on Windows", () => {
    expect(within("C:\\", "C:\\")).toBe(true);
    expect(within("C:\\work", "C:\\")).toBe(true);
    expect(within("D:\\work", "C:\\")).toBe(false);
    expect(within("C:\\work\\notes", "C:\\work")).toBe(true);
    expect(within("C:\\work2", "C:\\work")).toBe(false);
  });

  it.runIf(!isWindows)("holds every folder and none beside one below it, elsewhere", () => {
    expect(within("/", "/")).toBe(true);
    expect(within("/work", "/")).toBe(true);
    expect(within("/work/notes", "/work")).toBe(true);
    expect(within("/work2", "/work")).toBe(false);
  });

  it("is sealed with everything on it when a home's sign-in folder leads there", () => {
    const made = homeWith({});
    const work = join(made.root, "work");
    write(join(work, "AGENTS.md"), "# Work\n");
    write(
      join(made.dir, "openclaw.json"),
      JSON.stringify({ agents: { list: [{ id: "main", default: true, workspace: work }] } }),
    );
    // As the system would answer for a link there; the root itself is never looked at.
    const { root } = parse(made.root);
    fake.realpaths.set(join(made.dir, "credentials"), root);
    const home = readOpenClawHome(made.dir);
    expect(home.bots[0]?.workspace).toBeUndefined();
    expect(home.skipped).toContainEqual(
      expect.objectContaining({ what: "bot workspace", where: work, why: WHY.neverRead }),
    );
    expect(fake.calls.filter(([, path]) => path === root)).toEqual([]);
  });
});

describe("a file opened inside a folder", () => {
  it("is closed again when its descriptor can't be looked at, and is the caller's when it can", () => {
    const root = tempDir("oc-open-");
    const path = join(root, "chat.jsonl");
    write(path, "{}\n");
    const opensAt = () => fake.opens.filter((open) => open.path === path);
    // On Windows the open looks at its descriptor once itself, before `openInside` does.
    fake.fstat = { path, after: isWindows ? 1 : 0 };
    const seen = seenAt(root);
    expect(openInside(root, seen, "chat.jsonl")).toEqual({ why: WHY.unreadable });
    expect(fake.fstat).toBeUndefined();
    expect(opensAt().map((open) => open.closed)).toEqual([true]);

    const opened = openInside(root, seen, "chat.jsonl");
    expect(opened).toMatchObject({ path, size: 3 });
    expect(opensAt().map((open) => open.closed)).toEqual([true, false]);
    if ("fd" in opened) closeSync(opened.fd);
  });
});

describe("a small text file", () => {
  it("is read no further than its limit when it grows after the look, and is closed whatever happens", () => {
    const root = tempDir("oc-text-");
    const path = join(root, "SKILL.md");
    write(path, "small\n");
    fake.lstat = { path, run: () => writeFileSync(path, "x".repeat(2048)) };
    onTestFinished(() => void (fake.lstat = undefined));
    const seen = seenAt(root);
    expect(readText(root, seen, "SKILL.md", 1024)).toBeUndefined();
    expect(fake.lstat).toBeUndefined();
    expect(readText(root, seen, "SKILL.md", 4096)).toBe("x".repeat(2048));
    // On Windows the open looks at its descriptor once itself, before the read does.
    fake.fstat = { path, after: isWindows ? 1 : 0 };
    expect(thrown(() => readText(root, seen, "SKILL.md", 4096))).toMatchObject({ code: "EIO" });
    expect(fake.fstat).toBeUndefined();
    expect(fake.opens.filter((open) => open.path === path).map((open) => open.closed)).toEqual([
      true,
      true,
      true,
    ]);
  });

  it("is a home's settings read no further than their limit when they grow once their size is looked at", () => {
    const made = homeWith({});
    const settings = join(made.dir, "openclaw.json");
    // On Windows the open looks at its descriptor once itself, before the read does.
    fake.fstat = {
      path: settings,
      after: isWindows ? 1 : 0,
      run: () => appendFileSync(settings, " ".repeat(MAX_SETTINGS_BYTES)),
    };
    const home = readOpenClawHome(made.dir);
    expect(fake.fstat).toBeUndefined();
    expect(home.bots).toEqual([]);
    expect(home.skipped).toContainEqual(
      expect.objectContaining({ what: "settings", why: WHY.unreadable }),
    );
    expect(fake.opens.filter((open) => open.path === settings).every((open) => open.closed)).toBe(
      true,
    );
  });
});

describe("a Hermes profile that is a link", () => {
  it("is a profile of its root when `HERMES_HOME` names it, and the read leaves it out as a link", () => {
    const root = realpathSync.native(tempDir("oc-find-"));
    const dir = join(root, ".hermes");
    const away = join(root, "away");
    write(join(away, "SOUL.md"), `${DECOY} away\n`);
    mkdirSync(join(dir, "profiles"), { recursive: true });
    const coder = join(dir, "profiles", "coder");
    symlinkSync(away, coder, "junction");
    const found = findHermesHomes({ home: root, env: { HERMES_HOME: coder } });
    expect(found).toEqual([{ dir, from: "hermes-home", profile: "coder" }]);
    const home = readHermesHome(dir, { activeProfile: "coder" });
    expect(home.bots.map((bot) => bot.id)).toEqual(["default"]);
    expect(home.skipped).toContainEqual({ what: "profile", where: coder, why: WHY.link });
    expect(JSON.stringify(home)).not.toContain(DECOY);
  });

  it("is a profile of the home `HERMES_HOME` names it under when that home's `profiles` is a link to a folder named otherwise, and the read leaves `profiles` out as a link", () => {
    const root = realpathSync.native(tempDir("oc-find-"));
    const dir = join(root, ".hermes");
    const elsewhere = join(root, "elsewhere");
    write(join(elsewhere, "coder", "SOUL.md"), `${DECOY} elsewhere\n`);
    mkdirSync(dir);
    symlinkSync(elsewhere, join(dir, "profiles"), "junction");
    const find = (value: string) =>
      findHermesHomes({ home: root, env: { HERMES_HOME: value }, platform: process.platform });
    // In another letter case too on Windows, where case does not count in the folder.
    const cased = isWindows && !caseCounts(dir) && !caseCounts(elsewhere);
    const upper = join(dir, "PROFILES", "CODER");
    for (const value of [join(dir, "profiles", "coder"), ...(cased ? [upper] : [])]) {
      expect(find(value), value).toEqual([{ dir, from: "hermes-home", profile: "coder" }]);
      const home = readHermesHome(dir, { activeProfile: "coder" });
      expect(home.bots.map((bot) => bot.id)).toEqual(["default"]);
      expect(home.skipped).toContainEqual({
        what: "profiles",
        where: join(dir, "profiles"),
        why: WHY.link,
      });
      expect(JSON.stringify(home)).not.toContain(DECOY);
    }
    if (!cased) return;
    // Where letter case counts, `PROFILES` is another folder, and `PROFILES\CODER` a home of its own.
    fake.realpaths.set(join(dir, "PROFILES"), join(dir, "PROFILES"));
    fake.realpaths.set(upper, upper);
    fake.inos.set(join(dir, "PROFILES"), () => 1n);
    expect(find(upper)).toEqual([
      { dir: upper, from: "hermes-home" },
      { dir, from: "default" },
    ]);
  });
});

describe("a folder `profiles` is a link to", () => {
  it("is a home of its own when `HERMES_HOME` names a folder in it by its own name, and a profile when named through the link", () => {
    const root = realpathSync.native(tempDir("oc-find-"));
    const dir = join(root, ".hermes");
    const relocated = join(dir, "relocated");
    mkdirSync(join(relocated, "coder"), { recursive: true });
    symlinkSync(relocated, join(dir, "profiles"), "junction");
    const find = (value: string) =>
      findHermesHomes({ home: root, env: { HERMES_HOME: value }, platform: process.platform });
    const cased = isWindows && !caseCounts(dir);
    // Named by its own name, in another letter case or by a short (8.3) name where case does not
    // count: the folder holding it is not the root's `profiles` entry, which is a link.
    for (const value of [
      join(relocated, "coder"),
      ...(cased ? [join(dir, "RELOCATED", "coder"), join(shortOf(relocated), "coder")] : []),
    ]) {
      expect(find(value), value).toEqual([
        { dir: value, from: "hermes-home" },
        { dir, from: "default" },
      ]);
    }
    // Named through the link, in either letter case: the root's profile, which the read leaves
    // out with `profiles`, as a link.
    for (const value of [
      join(dir, "profiles", "coder"),
      ...(cased && !caseCounts(relocated) ? [join(dir, "PROFILES", "CODER")] : []),
    ]) {
      expect(find(value), value).toEqual([{ dir, from: "hermes-home", profile: "coder" }]);
      const home = readHermesHome(dir, { activeProfile: "coder" });
      expect(home.bots.map((bot) => bot.id)).toEqual(["default"]);
      expect(home.skipped).toContainEqual({
        what: "profiles",
        where: join(dir, "profiles"),
        why: WHY.link,
      });
    }
  });
});

describe("a text file a link takes the place of between the reader's look and its read", () => {
  /** Runs `swap` once, just after the next lstat of `path`. */
  const swapAfterLook = (path: string, swap: () => void) => {
    fake.lstat = { path, run: swap };
    onTestFinished(() => void (fake.lstat = undefined));
  };
  /** Puts a junction to `target` in place of `folder`. */
  const junction = (folder: string, target: string) => () => {
    rmSync(folder, { recursive: true });
    symlinkSync(target, folder, "junction");
  };
  /** Puts a link to `target` in place of `file`. */
  const fileLink = (file: string, target: string) => () => {
    unlinkSync(file);
    symlinkSync(target, file, "file");
  };

  it("is not read in an OpenClaw home: a bot's identity, or a skill below a folder made a junction", () => {
    const made = homeWith({});
    const identity = join(made.workspace, "IDENTITY.md");
    write(identity, "- Theme: calm\n");
    write(join(made.outside, "IDENTITY.md"), `- Theme: ${DECOY}\n`);
    swapAfterLook(identity, fileLink(identity, join(made.outside, "IDENTITY.md")));
    let home = readOpenClawHome(made.dir);
    expect(fake.lstat).toBeUndefined();
    expect(home.bots[0]?.theme).toBeUndefined();
    expect(JSON.stringify(home)).not.toContain(DECOY);

    const skill = join(made.workspace, "skills", "k");
    write(join(skill, "SKILL.md"), "---\nname: k\ndescription: kept\n---\n");
    write(join(made.outside, "k", "SKILL.md"), `---\nname: k\ndescription: ${DECOY}\n---\n`);
    swapAfterLook(join(skill, "SKILL.md"), junction(skill, join(made.outside, "k")));
    home = readOpenClawHome(made.dir);
    expect(fake.lstat).toBeUndefined();
    expect(home.bots[0]?.skills).toEqual([]);
    expect(JSON.stringify(home)).not.toContain(DECOY);
  });

  it("is not read in a Hermes home: the active profile, settings, or a skill or schedules below a folder made a junction", () => {
    const made = makeHermesHome();
    const away = join(made.root, "away");
    write(join(away, "active_profile"), "coder\n");
    write(join(away, "profile.yaml"), `display_name: ${DECOY}\n`);
    write(join(away, "house", "tidy", "SKILL.md"), `---\nname: tidy\ndescription: ${DECOY}\n---\n`);
    const job = { id: "j-away", prompt: DECOY, schedule: { kind: "interval", minutes: 5 } };
    write(join(away, "cron", "jobs.json"), JSON.stringify({ jobs: [job] }));
    const read = (path: string, swap: () => void) => {
      swapAfterLook(path, swap);
      const home = readHermesHome(made.dir);
      expect(fake.lstat, path).toBeUndefined();
      expect(JSON.stringify(home), path).not.toContain(DECOY);
      return home;
    };
    const active = join(made.dir, "active_profile");
    let home = read(active, fileLink(active, join(away, "active_profile")));
    expect(home.bots.filter((bot) => bot.active).map((bot) => bot.id)).toEqual(["default"]);
    const profile = join(made.dir, "profile.yaml");
    home = read(profile, fileLink(profile, join(away, "profile.yaml")));
    expect(home.skipped).toContainEqual({ what: "settings", where: profile, why: WHY.unreadable });
    const house = join(made.dir, "skills", "house");
    home = read(join(house, "tidy", "SKILL.md"), junction(house, join(away, "house")));
    expect(home.bots[0]?.skills.map((skill) => skill.name)).toEqual(["brew"]);
    const cron = join(made.dir, "cron");
    home = read(join(cron, "jobs.json"), junction(cron, join(away, "cron")));
    expect(home.skipped).toContainEqual({
      what: "schedules",
      where: join(cron, "jobs.json"),
      why: WHY.unreadable,
    });
  });
});

/** Runs `run` once, just after the next lstat of `path`. */
function afterLstat(path: string, run: () => void): void {
  fake.lstat = { path, run };
  onTestFinished(() => void (fake.lstat = undefined));
}

/** Runs `run` once, just after the next stat of `path`. */
function afterStat(path: string, run: () => void): void {
  fake.stat = { path, run };
  onTestFinished(() => void (fake.stat = undefined));
}

/** Runs `run` once, just after the next listing of the folder `path`. */
function afterListing(path: string, run: () => void): void {
  fake.readdir = { path, run };
  onTestFinished(() => void (fake.readdir = undefined));
}

/** Puts a junction to `target` in place of `folder`. */
const junctionFor = (folder: string, target: string) => () => {
  rmSync(folder, { recursive: true });
  symlinkSync(target, folder, "junction");
};

const skillText = (name: string, description: string) =>
  `---\nname: ${name}\ndescription: ${description}\n---\n`;

describe("a folder that disappears while the reader lists it", () => {
  it.each(["lstat", "readdir"])("keeps the other skills when %s loses the folder", (call) => {
    const made = homeWith({});
    const skills = join(made.workspace, "skills");
    write(join(skills, "one", "SKILL.md"), skillText("one", "first"));
    write(join(made.dir, "skills", "two", "SKILL.md"), skillText("two", "second"));
    const names = () => readOpenClawHome(made.dir).bots[0]?.skills.map((skill) => skill.name);
    expect(names()).toEqual(["one", "two"]);
    if (call === "lstat") afterLstat(skills, () => renameSync(skills, join(made.root, "saved")));
    else fake.readdirFails.set(skills, "ENOENT");
    const home = readOpenClawHome(made.dir);
    expect(fake.lstat).toBeUndefined();
    expect(home.bots[0]?.skills.map((skill) => skill.name)).toEqual(["two"]);
    expect(home.skipped.some((skip) => skip.where === skills)).toBe(false);
  });

  it("still reports a listing failure other than a missing folder", () => {
    const made = homeWith({});
    const skills = join(made.workspace, "skills");
    mkdirSync(skills);
    fake.readdirFails.set(skills, "EIO");
    expect(thrown(() => readOpenClawHome(made.dir))).toMatchObject({ code: "EIO" });
  });
});

describe("protected folders inside a workspace", () => {
  it.each(["credentials", "state", "agents/main/agent/codex-home"])(
    "never lists, hashes or previews a picture below %s in memory",
    (rel) => {
      const made = homeWith({ identity: { avatar: "memory/private/avatar.png" } });
      const hidden = join(made.workspace, "memory/private");
      write(join(hidden, "note.md"), DECOY);
      write(join(hidden, "avatar.png"), DECOY);
      write(join(made.workspace, "memory/public/note.md"), "kept");
      const link = join(made.dir, rel);
      mkdirSync(dirname(link), { recursive: true });
      symlinkSync(hidden, link, "junction");

      const bot = readOpenClawHome(made.dir).bots[0];
      expect(
        callsAt(hidden).filter(([call, path]) => call === "readdir" || path !== hidden),
      ).toEqual([]);
      expect(bot?.files.map((file) => file.name)).toEqual(["SOUL.md", "memory/public/note.md"]);
      expect(bot?.picture).toBeUndefined();
    },
  );

  it("does not read a skill in a protected folder beside an allowed skill", () => {
    const made = homeWith({});
    const hidden = join(made.workspace, "skills/private");
    write(join(hidden, "SKILL.md"), skillText("private", DECOY));
    write(join(made.workspace, "skills/public/SKILL.md"), skillText("public", "kept"));
    symlinkSync(hidden, join(made.dir, "credentials"), "junction");
    const home = readOpenClawHome(made.dir);
    expect(home.bots[0]?.skills.map((skill) => skill.name)).toEqual(["public"]);
    expect(fake.opens.map((open) => open.path)).not.toContain(join(hidden, "SKILL.md"));
  });
});

describe("an OpenClaw workspace replaced during picture lookup", () => {
  it.each(["IDENTITY.md", "avatar.png"])("refuses the picture after the look at %s", (file) => {
    const made = homeWith({ identity: { avatar: "avatar.png" } });
    write(join(made.workspace, "avatar.png"), "original");
    afterLstat(join(made.workspace, file), () => {
      renameSync(made.workspace, join(made.root, "old"));
      write(join(made.workspace, "avatar.png"), DECOY);
    });
    const home = readOpenClawHome(made.dir);
    expect(fake.lstat).toBeUndefined();
    expect(home.bots[0]?.picture).toBeUndefined();
    expect(home.skipped).toContainEqual({
      what: "picture",
      where: join(made.workspace, "avatar.png"),
      why: WHY.outside,
    });
    if (file === "IDENTITY.md") expect(callsAt(join(made.workspace, "avatar.png"))).toEqual([]);
  });
});

describe("a memory file below a folder a link takes the place of", () => {
  it("is not hashed in an OpenClaw workspace, once its folder is listed or once it is first looked at", () => {
    // Just after the folder holding it is listed, or just after the file's first look.
    for (const [arm, at] of [
      [afterListing, ""],
      [afterLstat, "day.md"],
    ] as const) {
      const made = homeWith({});
      const notes = join(made.workspace, "memory", "notes");
      write(join(notes, "day.md"), "# Day\n");
      write(join(made.outside, "notes", "day.md"), `${DECOY} day\n`);
      arm(join(notes, at), junctionFor(notes, join(made.outside, "notes")));
      const home = readOpenClawHome(made.dir);
      expect(fake.readdir, arm.name).toBeUndefined();
      expect(fake.lstat, arm.name).toBeUndefined();
      expect(
        home.bots[0]?.files.map((file) => file.name),
        arm.name,
      ).toEqual(["SOUL.md"]);
      expect(JSON.stringify(home), arm.name).not.toContain(sha256(`${DECOY} day\n`));
    }
  });

  it("is not hashed in a Hermes profile once the folder above it is a link after the reader's look", () => {
    const made = makeHermesHome();
    const memories = join(made.dir, "memories");
    const away = join(made.root, "away-memories");
    write(join(away, "MEMORY.md"), `${DECOY} memory\n`);
    write(join(away, "USER.md"), `${DECOY} user\n`);
    afterLstat(join(memories, "MEMORY.md"), junctionFor(memories, away));
    const home = readHermesHome(made.dir);
    expect(fake.lstat).toBeUndefined();
    expect(home.bots[0]?.files.map((file) => file.name)).toEqual(["SOUL.md", "AGENTS.md"]);
    expect(home.skipped).toContainEqual({
      what: "file",
      where: join(memories, "MEMORY.md"),
      why: WHY.link,
    });
    expect(JSON.stringify(home)).not.toContain(sha256(`${DECOY} memory\n`));
    expect(JSON.stringify(home)).not.toContain(sha256(`${DECOY} user\n`));
  });

  it("is not hashed when its own folder is a link after the look, below a root that still leads where it did", () => {
    const made = homeWith({});
    const notes = join(made.workspace, "memory", "notes");
    write(join(notes, "day.md"), "# Day\n");
    write(join(made.outside, "notes", "day.md"), `${DECOY} day\n`);
    const seen = seenAt(made.workspace);
    afterLstat(join(notes, "day.md"), junctionFor(notes, join(made.outside, "notes")));
    expect(fileFacts("day.md", made.workspace, seen, "memory/notes/day.md")).toEqual({
      why: WHY.link,
    });
    expect(fake.lstat).toBeUndefined();
    expect(stillLeads(made.workspace, seen)).toBe(true);
  });
});

describe("a Hermes profile that changes during discovery", () => {
  it("still finds both default homes when the configured profile disappears", () => {
    const root = realpathSync.native(tempDir("oc-find-"));
    const local = join(root, "local");
    const dir = join(root, "configured");
    const coder = join(dir, "profiles", "coder");
    mkdirSync(coder, { recursive: true });
    mkdirSync(join(local, "hermes"), { recursive: true });
    mkdirSync(join(root, ".hermes"));
    const find = () =>
      findHermesHomes({
        home: root,
        env: { HERMES_HOME: coder, LOCALAPPDATA: local },
        platform: "win32",
      });
    const defaults = [
      { dir: join(local, "hermes"), from: "local-app-data" },
      { dir: join(root, ".hermes"), from: "default" },
    ];
    expect(find()).toEqual([{ dir, from: "hermes-home", profile: "coder" }, ...defaults]);
    afterStat(coder, () => rmdirSync(coder));
    expect(find()).toEqual(defaults);
    expect(fake.stat).toBeUndefined();
    expect(find()).toEqual(defaults);
  });

  it.each(["profile.yaml", "assets/avatar.png"])(
    "refuses the picture when the profile changes after the look at %s",
    (entry) => {
      const dir = realpathSync.native(tempDir("oc-picture-"));
      const coder = join(dir, "profiles", "coder");
      const path = join(coder, "assets", "avatar.png");
      write(path, "original");
      expect(readHermesHome(dir).bots[1]?.picture).toEqual({ kind: "file", path });
      afterLstat(join(coder, entry), () => {
        renameSync(coder, join(dir, "saved"));
        write(path, DECOY);
        fake.calls.length = 0;
      });
      const home = readHermesHome(dir);
      expect(fake.lstat).toBeUndefined();
      expect(home.bots[1]?.picture).toBeUndefined();
      expect(home.skipped).toContainEqual({ what: "picture", where: path, why: WHY.outside });
      expect(callsAt(path)).toEqual([]);
    },
  );
});

describe("a root a link takes the place of", () => {
  /** A folder outside the home with a decoy in each file a bot's folder can have. */
  function away(at: string): string {
    write(join(at, "IDENTITY.md"), `- Theme: ${DECOY}\n`);
    write(join(at, "SOUL.md"), `${DECOY} soul\n`);
    write(join(at, "profile.yaml"), `display_name: ${DECOY}\n`);
    write(join(at, "memory", "night.md"), `${DECOY} memory\n`);
    write(join(at, "memories", "MEMORY.md"), `${DECOY} memory\n`);
    write(join(at, "skills", "k", "SKILL.md"), skillText("k", DECOY));
    const job = { id: "j-away", prompt: DECOY, schedule: { kind: "interval", minutes: 5 } };
    write(join(at, "cron", "jobs.json"), JSON.stringify({ jobs: [job] }));
    return at;
  }

  it("is no Hermes profile when the link takes its place between the listing of profiles and the look at where it leads", () => {
    const made = makeHermesHome();
    const there = away(join(made.root, "away"));
    afterListing(join(made.dir, "profiles"), junctionFor(made.coder, there));
    fake.calls.length = 0;
    const home = readHermesHome(made.dir);
    expect(fake.readdir).toBeUndefined();
    // The profile is found to be a link below the home before it is resolved or looked at there.
    expect(callsAt(there)).toEqual([]);
    expect(callsAt(made.coder).map(([call]) => call)).toEqual(["lstat"]);
    expect(JSON.stringify(home)).not.toContain(DECOY);
    expect(home.bots.map((bot) => bot.id)).toEqual(["default", "writer"]);
    expect(home.skipped).toContainEqual({ what: "profile", where: made.coder, why: WHY.link });
    expect(Object.keys(home.roots)).not.toContain(made.coder);
  });

  it("is no workspace when the link takes the place of one the reader names between its look and where it leads", () => {
    const made = homeWith({});
    afterLstat(made.workspace, junctionFor(made.workspace, away(join(made.outside, "ws"))));
    const home = readOpenClawHome(made.dir);
    expect(fake.lstat).toBeUndefined();
    expect(JSON.stringify(home)).not.toContain(DECOY);
    expect(home.bots[0]?.workspace).toBeUndefined();
    expect(home.skipped).toContainEqual(
      expect.objectContaining({ what: "bot workspace", where: made.workspace, why: WHY.link }),
    );
  });

  it("gives no settings, schedules, files or skills once it is a link after the reader saw it", () => {
    const made = homeWith({});
    write(join(made.workspace, "IDENTITY.md"), "- Theme: calm\n");
    write(join(made.workspace, "skills", "k", "SKILL.md"), skillText("k", "kept"));
    const there = away(join(made.outside, "ws"));
    afterLstat(join(made.workspace, "IDENTITY.md"), junctionFor(made.workspace, there));
    const home = readOpenClawHome(made.dir);
    expect(fake.lstat).toBeUndefined();
    expect(JSON.stringify(home)).not.toContain(DECOY);
    expect(home.bots[0]).toMatchObject({ files: [], skills: [] });
    expect(home.bots[0]?.theme).toBeUndefined();

    const hermes = makeHermesHome();
    afterLstat(
      join(hermes.coder, "profile.yaml"),
      junctionFor(hermes.coder, away(join(hermes.root, "away"))),
    );
    const read = readHermesHome(hermes.dir);
    expect(fake.lstat).toBeUndefined();
    expect(JSON.stringify(read)).not.toContain(DECOY);
    expect(read.bots.find((bot) => bot.id === "coder")).toMatchObject({
      name: "coder",
      files: [],
      skills: [],
    });
    expect(read.schedules.filter((each) => each.agentId === "coder")).toEqual([]);
    expect(read.skipped).toContainEqual({
      what: "settings",
      where: join(hermes.coder, "profile.yaml"),
      why: WHY.unreadable,
    });
  });

  it("is an OpenClaw home that gives no settings once it is a link after the reader saw it", () => {
    const made = homeWith({});
    const other = join(made.root, "other");
    write(
      join(other, "openclaw.json"),
      JSON.stringify({ agents: { list: [{ id: "decoy", name: DECOY }] } }),
    );
    afterLstat(join(made.dir, "openclaw.json"), junctionFor(made.dir, other));
    expect(thrown(() => readOpenClawHome(made.dir))).toBeInstanceOf(Error);
    expect(fake.lstat).toBeUndefined();
  });
});

describe("a folder the reader names below a root", () => {
  it("is not looked at, nor resolved, below the root or where it leads once a link takes the root's place", () => {
    const made = homeWith({});
    mkdirSync(join(made.dir, "agents", "main", "agent"), { recursive: true });
    const seen = seenAt(made.dir);
    const policy = homePolicy(made.dir, seen);
    const other = join(made.root, "other");
    cpSync(made.dir, other, { recursive: true });
    replaceFolder(made.dir, other);
    fake.calls.length = 0;
    const rel = join("agents", "main", "agent");
    expect(seeInside(made.dir, seen, rel)).toEqual({ why: WHY.outside });
    expect(builtRoot(policy, made.dir, seen, rel)).toEqual({ why: WHY.outside });
    expect(builtRoot(policy, made.dir, seen, "workspace")).toEqual({ why: WHY.outside });
    for (const below of ["agents", "workspace"]) {
      expect(callsAt(join(made.dir, below)), below).toEqual([]);
      expect(callsAt(join(other, below)), below).toEqual([]);
    }
  });

  it("is not resolved, nor where it leads looked at, once a link takes its own place", () => {
    const made = homeWith({});
    const agent = join(made.dir, "agents", "main");
    mkdirSync(agent, { recursive: true });
    const seen = seenAt(made.dir);
    junctionFor(agent, made.outside)();
    fake.calls.length = 0;
    expect(seeInside(made.dir, seen, join("agents", "main"))).toEqual({ why: WHY.link });
    expect(callsAt(agent).map(([call]) => call)).toEqual(["lstat"]);
    expect(callsAt(made.outside)).toEqual([]);
  });
});

describe("a small text file with a second name elsewhere", () => {
  /** Replaces `path` with a second name for a new file outside, holding `text`. */
  const hardLink = (path: string, outside: string, text: string) => {
    write(outside, text);
    rmSync(path, { force: true });
    mkdirSync(join(path, ".."), { recursive: true });
    linkSync(outside, path);
  };

  it("is not read in an OpenClaw home, and a skill says why", () => {
    const made = homeWith({});
    const skill = join(made.workspace, "skills", "k");
    hardLink(join(skill, "SKILL.md"), join(made.outside, "skill.md"), skillText("k", DECOY));
    hardLink(
      join(made.workspace, "IDENTITY.md"),
      join(made.outside, "identity.md"),
      `- Theme: ${DECOY}\n`,
    );
    const home = readOpenClawHome(made.dir);
    expect(JSON.stringify(home)).not.toContain(DECOY);
    expect(home.bots[0]?.skills).toEqual([]);
    expect(home.bots[0]?.theme).toBeUndefined();
    expect(home.skipped).toContainEqual({ what: "skill", where: skill, why: WHY.hardLink });
  });

  it("is no settings of an OpenClaw home: not a byte of it is read", () => {
    const made = homeWith({});
    const settings = join(made.dir, "openclaw.json");
    const roster = { agents: { list: [{ id: "decoy", name: DECOY }] } };
    hardLink(settings, join(made.outside, "openclaw.json"), JSON.stringify(roster));
    const home = readOpenClawHome(made.dir);
    expect(JSON.stringify(home)).not.toContain(DECOY);
    expect(home.bots).toEqual([]);
    expect(home.skipped).toContainEqual({ what: "settings", where: settings, why: WHY.unreadable });
    expect(fake.reads.filter((path) => path === settings)).toEqual([]);
  });

  it("is not read in a Hermes home: a skill, settings, schedules or the active profile", () => {
    const made = makeHermesHome();
    const outside = (name: string) => join(made.root, "outside", name);
    const tidy = join(made.dir, "skills", "house", "tidy");
    hardLink(join(tidy, "SKILL.md"), outside("tidy.md"), skillText("tidy", DECOY));
    hardLink(join(made.dir, "profile.yaml"), outside("profile.yaml"), `display_name: ${DECOY}\n`);
    const job = { id: "j-away", prompt: DECOY, schedule: { kind: "interval", minutes: 5 } };
    hardLink(join(made.dir, "cron", "jobs.json"), outside("jobs.json"), JSON.stringify([job]));
    hardLink(join(made.dir, "active_profile"), outside("active_profile"), "coder\n");
    const home = readHermesHome(made.dir);
    expect(JSON.stringify(home)).not.toContain(DECOY);
    expect(home.bots.filter((bot) => bot.active).map((bot) => bot.id)).toEqual(["default"]);
    expect(home.bots[0]?.skills.map((skill) => skill.name)).toEqual(["brew"]);
    expect(home.skipped).toEqual(
      expect.arrayContaining([
        { what: "skill", where: tidy, why: WHY.hardLink },
        { what: "settings", where: join(made.dir, "profile.yaml"), why: WHY.unreadable },
        { what: "schedules", where: join(made.dir, "cron", "jobs.json"), why: WHY.unreadable },
      ]),
    );
  });
});

describe("a skill folder a link takes the place of while it is listed", () => {
  it("lists nothing in an OpenClaw place from where the link leads, before the listing or after", () => {
    for (const arm of [afterLstat, afterListing]) {
      const made = homeWith({});
      const skills = join(made.workspace, "skills");
      write(join(skills, "k", "SKILL.md"), skillText("k", "kept"));
      const there = join(made.outside, "skills");
      write(join(there, `${DECOY}-k`, "SKILL.md"), skillText("x", DECOY));
      arm(skills, junctionFor(skills, there));
      const home = readOpenClawHome(made.dir);
      expect(fake.lstat, arm.name).toBeUndefined();
      expect(fake.readdir, arm.name).toBeUndefined();
      expect(JSON.stringify(home), arm.name).not.toContain(DECOY);
      expect(home.bots[0]?.skills, arm.name).toEqual([]);
      expect(home.skipped, arm.name).toContainEqual({
        what: "skills",
        where: skills,
        why: WHY.link,
      });
    }
  });

  it("lists nothing in a Hermes category folder from where the link leads", () => {
    const made = makeHermesHome();
    const house = join(made.dir, "skills", "house");
    const there = join(made.root, "away-house");
    write(join(there, `${DECOY}-x`, "SKILL.md"), skillText("x", DECOY));
    afterLstat(join(house, "SKILL.md"), junctionFor(house, there));
    const home = readHermesHome(made.dir);
    expect(fake.lstat).toBeUndefined();
    expect(JSON.stringify(home)).not.toContain(DECOY);
    expect(home.bots[0]?.skills.map((skill) => skill.name)).toEqual(["brew"]);
    expect(home.skipped).toContainEqual({ what: "skills", where: house, why: WHY.link });
  });
});

/** Whether letter case counts in `folder`: a name in it found by another case is another entry. */
function caseCounts(folder: string): boolean {
  const probe = join(folder, "case-probe");
  write(probe, "");
  try {
    return !existsSync(join(folder, "CASE-PROBE"));
  } finally {
    rmSync(probe);
  }
}

/** A parent can count case even when the folder containing the last entry does not. */
function caseAliases(path: string): string[] {
  if (caseCounts(dirname(path))) return [];
  const real = realpathSync.native(path);
  return [path.toUpperCase(), path.toLowerCase()].filter(
    (alias) => existsSync(alias) && realpathSync.native(alias) === real,
  );
}

describe("a folder the reader leaves out, named in another letter case", () => {
  it("is left out of an OpenClaw workspace's memory where case does not count, and read where it does", () => {
    const made = homeWith({});
    const memory = join(made.workspace, "memory");
    write(join(memory, "day.md"), "A day.\n");
    write(join(memory, ".DREAMS", "upper.md"), "Upper.\n");
    const counts = caseCounts(memory);
    if (counts) write(join(memory, ".dreams", "lower.md"), "Lower.\n");
    const names = () => readOpenClawHome(made.dir).bots[0]?.files.map((file) => file.name);
    if (counts) {
      expect(names()).toEqual(["SOUL.md", "memory/.DREAMS/upper.md", "memory/day.md"]);
      return;
    }
    const home = readOpenClawHome(made.dir);
    expect(home.bots[0]?.files.map((file) => file.name)).toEqual(["SOUL.md", "memory/day.md"]);
    expect(home.skipped).toContainEqual({
      what: "folder",
      where: join(memory, ".DREAMS"),
      why: WHY.notTaken,
    });
    // A folder where case counts, as the system would answer for one: `.dreams` is not there.
    fake.lstatFails.set(join(memory, ".dreams"), "ENOENT");
    expect(names()).toEqual(["SOUL.md", "memory/.DREAMS/upper.md", "memory/day.md"]);
  });

  it("is left out of a Hermes profile's skills where case does not count, and read where it does", () => {
    const made = makeHermesHome();
    const skills = join(made.dir, "skills");
    renameSync(join(skills, "_org"), join(skills, "_ORG"));
    write(join(skills, "NODE_MODULES", "pkg", "SKILL.md"), skillText("pkg", DECOY));
    write(join(skills, "house", "Node_Modules", "dep", "SKILL.md"), skillText("dep", DECOY));
    const names = () =>
      readHermesHome(made.dir)
        .bots[0]?.skills.map((skill) => skill.name)
        .sort();
    const read = ["acme", "brew", "dep", "pkg", "tidy"];
    if (caseCounts(skills)) {
      expect(names()).toEqual(read);
      return;
    }
    const home = readHermesHome(made.dir);
    expect(JSON.stringify(home)).not.toContain(DECOY);
    expect(home.bots[0]?.skills.map((skill) => skill.name)).toEqual(["brew", "tidy"]);
    expect(home.skipped).toEqual(
      expect.arrayContaining([
        { what: "skills", where: join(skills, "_ORG"), why: HERMES_WHY.org },
        { what: "folder", where: join(skills, "NODE_MODULES"), why: WHY.notTaken },
        { what: "folder", where: join(skills, "house", "Node_Modules"), why: WHY.notTaken },
      ]),
    );
    // Folders where case counts, as the system would answer for them.
    for (const reserved of [
      join(skills, "_org"),
      join(skills, "node_modules"),
      join(skills, "house", "node_modules"),
    ])
      fake.lstatFails.set(reserved, "ENOENT");
    expect(names()).toEqual(read);
  });
});

describe("where homes are, from a home folder on a share or a device", () => {
  it.runIf(isWindows)(
    "resolves nothing against it and joins nothing to it, so no part becomes a drive's path",
    () => {
      for (const home of ["//", "\\\\", "\\/", "\\\\synthetic", "\\/synthetic", "//./", "//?/"]) {
        fake.calls.length = 0;
        const env = { OPENCLAW_STATE_DIR: "state", HERMES_HOME: "hermes" };
        expect(findOpenClawHomes({ home, env }), home).toEqual([]);
        expect(findHermesHomes({ home, env, platform: "win32" }), home).toEqual([]);
        const named = { HERMES_HOME: "~\\hermes" };
        expect(findHermesHomes({ home, env: named, platform: "win32" }), home).toEqual([]);
        expect(fake.calls, home).toEqual([]);
      }
      const made = homeWith({ workspace: "~\\work" });
      for (const home of ["//", "\\\\"]) {
        fake.calls.length = 0;
        const read = readOpenClawHome(made.dir, { home });
        expect(read.skipped, home).toContainEqual(
          expect.objectContaining({ what: "bot workspace", where: "~\\work", why: WHY.notLocal }),
        );
        expect(callsAt(resolve("\\work")), home).toEqual([]);
      }
    },
  );

  it("takes HERMES_HOME through a link to a root's `profiles` as that root's profile", () => {
    const base = realpathSync.native(tempDir("oc-find-"));
    const dir = join(base, ".hermes");
    mkdirSync(join(dir, "profiles", "coder"), { recursive: true });
    const alias = join(base, "alias");
    symlinkSync(join(dir, "profiles"), alias, "junction");
    const found = findHermesHomes({
      home: base,
      env: { HERMES_HOME: join(alias, "coder") },
      platform: process.platform,
    });
    expect(found).toEqual([{ dir, from: "hermes-home", profile: "coder" }]);
    const home = readHermesHome(dir, { activeProfile: found[0]?.profile ?? "missing" });
    expect(home.bots.map((bot) => [bot.id, bot.active])).toEqual([
      ["default", false],
      ["coder", true],
    ]);
  });
});

/** A bot database at `path` with one chat, `agent:main:main`, whose one message says `text`. */
function chatDatabase(path: string, text: string, entry: object = {}): void {
  mkdirSync(dirname(path), { recursive: true });
  const db = agentDatabase(path);
  writeChat(db, "agent:main:main", entry, [
    { id: "s-1", rows: [{ seq: 1, event: message("a1", "user", text) }] },
  ]);
  db.close();
}

/** Settings whose one bot, `main`, keeps its agent folder at `agentDir`. */
const movedAgent = (agentDir: string) =>
  JSON.stringify({ agents: { list: [{ id: "main", default: true, agentDir }] } });

/** Puts a junction to `target` in place of the folder `folder`, which is kept beside it. */
function replaceFolder(folder: string, target: string): void {
  renameSync(folder, `${folder}-was`);
  symlinkSync(target, folder, "junction");
}

/**
 * `replaceFolder` once a chat read is over. A read's file stream closes its descriptor on its
 * own time, and until then Windows refuses to rename a folder above the file.
 */
const replaceAfterRead = (folder: string, target: string) =>
  vi.waitFor(() => replaceFolder(folder, target));

/** The texts of `chat`'s messages, read now. */
async function textsOf(chat: OpenClawChat | undefined): Promise<string[]> {
  if (!chat) throw new Error("no chat");
  return (await all(chat.messages())).map((each) => each.text);
}

describe("a replacement under the same home", () => {
  it.each(["database", "agent folder"])(
    "does not reopen a chat from a replacement %s",
    async (part) => {
      const made = homeWith({});
      const folder = join(made.dir, "agents/main/agent");
      const path = join(folder, "openclaw-agent.sqlite");
      chatDatabase(path, "original");
      const chat = readOpenClawHome(made.dir).bots[0]?.chats[0];
      expect(await textsOf(chat)).toEqual(["original"]);
      if (part === "agent folder") {
        // Keep the same database file in a different folder.
        renameSync(folder, folder + "-old");
        mkdirSync(folder);
        renameSync(join(folder + "-old", "openclaw-agent.sqlite"), path);
      } else {
        renameSync(path, path + "-old");
        chatDatabase(path, DECOY);
      }
      expect(await textsOf(chat)).toEqual([]);
      expect(chat?.skipped).toContainEqual(expect.objectContaining({ left: "unreadableChats" }));
    },
  );

  it("does not discover chats in a default agent folder replaced during the read", () => {
    const made = homeWith({});
    const folder = join(made.dir, "agents/main/agent");
    mkdirSync(folder, { recursive: true });
    afterLstat(join(made.workspace, "SOUL.md"), () => {
      renameSync(folder, folder + "-old");
      chatDatabase(join(folder, "openclaw-agent.sqlite"), DECOY, { label: DECOY });
    });
    const home = readOpenClawHome(made.dir);
    expect(fake.lstat).toBeUndefined();
    expect(home.bots[0]?.chats).toEqual([]);
    expect(home.skipped).toContainEqual(expect.objectContaining({ left: "unreadableStores" }));
  });

  it("does not accept another database on a retry", () => {
    const made = homeWith({});
    const path = join(made.dir, "agents/main/agent/openclaw-agent.sqlite");
    chatDatabase(path, "original");
    write(path + "-journal", "busy");
    afterLstat(path + "-journal", () => {
      unlinkSync(path + "-journal");
      renameSync(path, path + "-old");
      chatDatabase(path, DECOY, { label: DECOY });
    });
    const home = readOpenClawHome(made.dir);
    expect(fake.lstat).toBeUndefined();
    expect(home.bots[0]?.chats).toEqual([]);
    expect(home.skipped).toContainEqual(expect.objectContaining({ left: "unreadableStores" }));
  });

  it("does not reopen a replaced Hermes database", async () => {
    const made = makeHermesHome();
    const path = join(made.dir, "state.db");
    const chat = readHermesHome(made.dir).bots[0]?.chats[0];
    renameSync(path, path + "-old");
    makeHermesDatabase(path);
    expect(await textsOf(chat)).toEqual([]);
    expect(chat?.skipped).toContainEqual(expect.objectContaining({ left: "unreadableChats" }));
  });

  it("does not read a replaced transcript after checking its header", async () => {
    const made = homeWith({});
    const folder = join(made.dir, "agents/main/sessions");
    const file = join(folder, "a.jsonl");
    const transcript = (text: string) =>
      [{ type: "session", version: 3, id: "a" }, message("m1", "user", text)]
        .map((line) => JSON.stringify(line))
        .join("\n") + "\n";
    write(join(folder, "sessions.json"), JSON.stringify({ main: { sessionId: "a" } }));
    write(file, transcript("original"));
    const chat = readOpenClawHome(made.dir).bots[0]?.chats[0];
    renameSync(file, file + "-old");
    write(file, transcript(DECOY));
    fake.reads.length = 0;
    expect(await textsOf(chat)).toEqual([]);
    expect(chat?.skipped).toContainEqual(expect.objectContaining({ left: "unreadableChats" }));
    expect(fake.reads).not.toContain(file);
  });
});

describe("a chat read after the folder it is read from is a link to another", () => {
  it("reads no page of a database in an agent folder the settings name", async () => {
    const made = homeWith({});
    const moved = join(made.root, "moved");
    write(join(made.dir, "openclaw.json"), movedAgent(moved));
    chatDatabase(join(moved, "openclaw-agent.sqlite"), "hello from the agent folder");
    const other = join(made.root, "other");
    chatDatabase(join(other, "openclaw-agent.sqlite"), `${DECOY} other database`);
    const chat = readOpenClawHome(made.dir).bots[0]?.chats[0];
    // Read once as it is, then again once the folder is a link to another.
    expect(await textsOf(chat)).toEqual(["hello from the agent folder"]);
    replaceFolder(moved, other);
    expect(await textsOf(chat)).toEqual([]);
    expect(chat?.skipped).toEqual([
      expect.objectContaining({ why: WHY.outside, left: "unreadableChats", count: 1 }),
    ]);
  });

  it("reads no line of a transcript in the home", async () => {
    const made = homeWith({});
    const transcript = (text: string) =>
      [
        { type: "session", version: 3, id: "f-1", timestamp: "2026-11-30T10:00:00.000Z", cwd: "/" },
        message("m1", "user", text),
      ]
        .map((line) => `${JSON.stringify(line)}\n`)
        .join("");
    const sessions = join(made.dir, "agents", "main", "sessions");
    write(
      join(sessions, "sessions.json"),
      JSON.stringify({ "agent:main:x": { sessionId: "f-1" } }),
    );
    write(join(sessions, "f-1.jsonl"), transcript("hello from the transcript"));
    const other = join(made.root, "other");
    cpSync(made.dir, other, { recursive: true });
    write(join(other, "agents", "main", "sessions", "f-1.jsonl"), transcript(`${DECOY} other`));
    const chat = readOpenClawHome(made.dir).bots[0]?.chats[0];
    expect(await textsOf(chat)).toEqual(["hello from the transcript"]);
    await replaceAfterRead(made.dir, other);
    expect(await textsOf(chat)).toEqual([]);
    expect(chat?.skipped).toEqual([
      expect.objectContaining({ why: WHY.outside, left: "unreadableChats", count: 1 }),
    ]);
  });

  it("reads no page of a Hermes profile's database", async () => {
    const made = makeHermesHome();
    makeHermesDatabase(join(made.coder, "state.db"));
    const away = join(made.root, "away");
    cpSync(made.coder, away, { recursive: true });
    const db = new DatabaseSync(join(away, "state.db"));
    db.prepare("UPDATE messages SET content = ?").run(`${DECOY} other profile`);
    db.close();
    const coder = readHermesHome(made.dir).bots.find((bot) => bot.id === "coder");
    const chat = coder?.chats.find((each) => each.key === "s-plain");
    expect((await textsOf(chat)).slice(0, 2)).toEqual(["line 0", "line 1"]);
    replaceFolder(made.coder, away);
    expect(await textsOf(chat)).toEqual([]);
    expect(chat?.skipped).toEqual([
      expect.objectContaining({ why: WHY.outside, left: "unreadableChats", count: 1 }),
    ]);
  });

  it("reads no archive file in the home, for a database in an agent folder the settings name", async () => {
    const made = homeWith({});
    const moved = join(made.root, "moved");
    write(join(made.dir, "openclaw.json"), movedAgent(moved));
    const rows: Row[] = [
      { seq: 1, cold: true, event: message("o1", "user", "Old hello") },
      { seq: 2, event: message("n1", "user", "New hello") },
    ];
    mkdirSync(moved);
    const db = agentDatabase(join(moved, "openclaw-agent.sqlite"));
    writeChat(db, "agent:main:main", {}, [{ id: "s-1", rows }]);
    // The archive file where the home keeps it for this bot, the same bytes in the other folder.
    const [file] = writeArchive(db, join(made.dir, "agents/main/agent/x.sqlite"), "s-1", rows);
    db.close();
    cpSync(made.dir, join(made.root, "other"), { recursive: true });
    const chat = readOpenClawHome(made.dir).bots[0]?.chats[0];
    expect(await textsOf(chat)).toEqual(["Old hello", "New hello"]);
    await replaceAfterRead(made.dir, join(made.root, "other"));
    fake.opens.length = 0;
    expect(await textsOf(chat)).toEqual(["New hello"]);
    expect(fake.opens.filter((open) => open.path === file)).toEqual([]);
    expect(chat?.skipped).toEqual([
      expect.objectContaining({ why: WHY.outside, left: "archivedMessages", count: 1 }),
    ]);
  });

  it("tries no open again in a folder a link took the place of while the reader waited", () => {
    const made = homeWith({});
    const moved = join(made.root, "moved");
    write(join(made.dir, "openclaw.json"), movedAgent(moved));
    const path = join(moved, "openclaw-agent.sqlite");
    chatDatabase(path, "kept");
    const other = join(made.root, "other");
    chatDatabase(join(other, "openclaw-agent.sqlite"), "decoy", { label: DECOY });
    // A write in progress, then, once the reader has seen it and waits, done and the folder replaced.
    write(`${path}-journal`, "a write in progress");
    afterLstat(`${path}-journal`, () => {
      unlinkSync(`${path}-journal`);
      replaceFolder(moved, other);
    });
    const home = readOpenClawHome(made.dir);
    expect(fake.lstat).toBeUndefined();
    expect(JSON.stringify(home)).not.toContain(DECOY);
    expect(home.bots[0]?.chats).toEqual([]);
    expect(home.skipped).toContainEqual(
      expect.objectContaining({ what: "database", where: path, why: WHY.outside }),
    );
  });
});

describe("a database the reader opens by its name", () => {
  const agentDb = (dir: string) => join(dir, "agents", "main", "agent", "openclaw-agent.sqlite");

  it("is not read when it, or a file SQLite keeps beside it, has a second name", () => {
    for (const end of ["", "-wal", "-shm", "-journal"]) {
      const made = homeWith({});
      const path = agentDb(made.dir);
      chatDatabase(path, "kept");
      const elsewhere = join(made.outside, `elsewhere${end}`);
      if (end === "") linkSync(path, elsewhere);
      else {
        write(elsewhere, "");
        linkSync(elsewhere, `${path}${end}`);
      }
      const home = readOpenClawHome(made.dir);
      expect(home.bots[0]?.chats, end).toEqual([]);
      expect(home.skipped, end).toContainEqual(
        expect.objectContaining({ what: "database", where: path, why: WHY.hardLink }),
      );
    }
  });

  it("is not queried once a link takes its place between the reader's look and the open", () => {
    const made = homeWith({});
    const path = agentDb(made.dir);
    chatDatabase(path, "kept");
    const decoy = join(made.outside, "decoy.sqlite");
    chatDatabase(decoy, "decoy", { label: DECOY });
    // Just after the last file beside it is looked at.
    afterLstat(`${path}-journal`, () => {
      renameSync(path, `${path}-was`);
      symlinkSync(decoy, path, "file");
    });
    const home = readOpenClawHome(made.dir);
    expect(fake.lstat).toBeUndefined();
    expect(JSON.stringify(home)).not.toContain(DECOY);
    expect(home.bots[0]?.chats).toEqual([]);
    expect(home.skipped).toContainEqual(
      expect.objectContaining({ what: "database", where: path, why: WHY.link }),
    );
  });

  it("gives the reason, never a throw, when the look once a read is done is refused, and closes the connection", () => {
    for (const end of ["", "-wal", "-shm", "-journal"]) {
      const made = homeWith({});
      const path = agentDb(made.dir);
      chatDatabase(path, "kept");
      let opened: DatabaseSync | undefined;
      let reads = 0;
      const rel = relative(made.dir, path);
      const read = withDatabase(made.dir, seenAt(made.dir), rel, "agent", (db) => {
        opened = db;
        reads += 1;
        // Access denied from now on, to the database or a file beside it.
        fake.lstatFails.set(`${path}${end}`, "EACCES");
        return "read";
      });
      fake.lstatFails.clear();
      expect(read, end).toEqual({ why: WHY.unreadable });
      expect(reads, end).toBe(1);
      expect(opened?.isOpen, end).toBe(false);
    }
  });

  it("ends a chat's page with the reason, never a throw, when the look once it is read is refused", async () => {
    const made = homeWith({});
    const path = agentDb(made.dir);
    chatDatabase(path, "kept");
    const chat = readOpenClawHome(made.dir).bots[0]?.chats[0];
    // The last file beside it is looked at before the open and again with it open; the look once
    // the page is read is refused.
    afterLstat(`${path}-journal`, () =>
      afterLstat(`${path}-journal`, () => fake.lstatFails.set(`${path}-shm`, "EACCES")),
    );
    expect(await textsOf(chat)).toEqual([]);
    expect(fake.lstat).toBeUndefined();
    expect(chat?.skipped).toEqual([
      expect.objectContaining({ why: WHY.unreadable, left: "unreadableChats", count: 1 }),
    ]);
  });

  it("tells apart two file ids a number can't, and is read while its file id stays the same", () => {
    const made = homeWith({});
    const path = agentDb(made.dir);
    chatDatabase(path, "kept");
    // Past 2^53, a number holds these ids as one.
    const big = 2n ** 60n;
    fake.inos.set(path, () => big);
    const keys = (home: OpenClawHome) => home.bots[0]?.chats.map((chat) => chat.key);
    expect(keys(readOpenClawHome(made.dir))).toEqual(["agent:main:main"]);
    let looks = 0n;
    fake.inos.set(path, () => big + (looks += 1n));
    const home = readOpenClawHome(made.dir);
    expect(keys(home)).toEqual([]);
    expect(home.skipped).toContainEqual(
      expect.objectContaining({ what: "database", where: path, why: WHY.notClosed }),
    );
  });
});

describe("a home's settings", () => {
  it("are not read, not a byte, once the home is a link to another between the reader's look and the open", () => {
    const made = homeWith({});
    const settings = join(made.dir, "openclaw.json");
    const other = join(made.root, "other");
    const roster = { agents: { list: [{ id: "decoy", name: DECOY }] } };
    write(join(other, "openclaw.json"), JSON.stringify(roster));
    afterLstat(settings, junctionFor(made.dir, other));
    expect(thrown(() => readOpenClawHome(made.dir))).toBeInstanceOf(Error);
    expect(fake.lstat).toBeUndefined();
    const isSettings = (path: string) => path.endsWith("openclaw.json");
    expect(fake.opens.filter((open) => isSettings(open.path))).toEqual([]);
    expect(fake.reads.filter(isSettings)).toEqual([]);
  });

  it("are not looked for once the home is a link to another after it was seen, whether the other has them or not", () => {
    const roster = { agents: { list: [{ id: "decoy", name: DECOY }] } };
    for (const settings of [undefined, JSON.stringify(roster)]) {
      const made = homeWith({});
      const other = join(made.root, "other");
      mkdirSync(other);
      if (settings !== undefined) write(join(other, "openclaw.json"), settings);
      // Just after the look at where the home leads, before its settings are looked for.
      afterStat(made.dir, () => replaceFolder(made.dir, other));
      fake.calls.length = 0;
      expect(whyCantReadOpenClawHome(made.dir), settings).toBe("settings");
      expect(fake.stat).toBeUndefined();
      expect(callsAt(join(made.dir, "openclaw.json")), settings).toEqual([]);
      expect(callsAt(join(other, "openclaw.json")), settings).toEqual([]);
    }
  });
});

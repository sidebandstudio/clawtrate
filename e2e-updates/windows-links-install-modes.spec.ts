// Clawtrate's links (#103) as the installer leaves them when a person moves between an install for
// themselves and one for every user. The real installer, made by the pinned electron-builder from
// this checkout's installer.nsh and installer settings around a stand-in app that never runs, is
// installed, updated and removed with the arguments a person's install and the app's updater use,
// but without the updater's --force-run, because the stand-in can't start.
// What Windows opens a link with is read back from its merged view, HKEY_CLASSES_ROOT.
//
// The same installs show what an update and an uninstall take out of a folder that holds files of
// the person's own (#8653).
//
// It writes the computer's own registry, under the account and under the machine, so it runs only
// on a disposable GitHub-hosted Windows runner, elevated as those runners are, and only when no
// link registration is there before it. Its installs carry a key of their own, and its folders are
// in the runner's temporary folder.

import { expect, test } from "@playwright/test";
import { execFileSync, spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { builderConfig } from "../apps/desktop/packaging/config.ts";
import { writeInstalledFiles } from "../apps/desktop/packaging/installed-files.ts";
import { runnerRefusal } from "../e2e-packaged/windows-beta/app.ts";

const DESKTOP = join(import.meta.dirname, "../apps/desktop");
const CLASSES = "Software\\Classes\\clawtrate";
const COMMAND = `${CLASSES}\\shell\\open\\command`;
/** What Windows opens a clawtrate: link with, the account's registration over the machine's. */
const OPENS = "HKCR\\clawtrate\\shell\\open\\command";

/** A string value at `key`, or null when the key or the value is not there. */
function value(key: string, name: string | null = null): string | null {
  const read = spawnSync("reg", ["query", key, ...(name === null ? ["/ve"] : ["/v", name])], {
    encoding: "utf8",
  });
  if (read.status !== 0) return null;
  return /\sREG_SZ(?: {4}(.*?))?\r?$/m.exec(read.stdout)?.[1] ?? "";
}

/** The key with everything under it, as reg prints it, or null when it is not there. */
function whole(key: string): string | null {
  const read = spawnSync("reg", ["query", key, "/s"], { encoding: "utf8" });
  return read.status === 0 ? read.stdout : null;
}

/** The command installer.nsh registers for the app at `dir`. */
const opens = (dir: string) => `"${dir}\\Clawtrate.exe" -- "%1"`;

/** Writes files by path under `folder`. */
function put(folder: string, files: Record<string, string>) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(folder, path)), { recursive: true });
    writeFileSync(join(folder, path), text);
  }
}

/**
 * Everything under `folder`: a file's text, or the hash of a long one, a link's target, and
 * "folder". Links aren't entered.
 */
function holds(folder: string, under = ""): Record<string, string> {
  return Object.fromEntries(
    readdirSync(join(folder, under), { withFileTypes: true }).flatMap((entry) => {
      const path = under ? `${under}/${entry.name}` : entry.name;
      if (entry.isSymbolicLink()) return [[path, `link to ${readlinkSync(join(folder, path))}`]];
      if (entry.isDirectory())
        return [[path, "folder"], ...Object.entries(holds(folder, path))] as [string, string][];
      const bytes = readFileSync(join(folder, path));
      const long = bytes.length > 5000;
      return [[path, long ? createHash("sha256").update(bytes).digest("hex") : `${bytes}`]];
    }),
  );
}

/** The stand-in app: 0.0.1 has a file, and a folder, that 0.0.2 no longer has. */
const NEW = {
  "Clawtrate.exe": "new".repeat(1000),
  "locales/en.pak": "new",
  "resources/app.asar": "new",
};
const OLD = {
  "Clawtrate.exe": "old".repeat(1000),
  "locales/en.pak": "old",
  "resources/app.asar": "old",
  "resources/gone/deep.txt": "old",
  "zz-gone.dll": "old",
};
/** What the installer adds to the app: its uninstaller and electron-builder's own helper. */
const ADDED = ["Uninstall Clawtrate.exe", "resources/elevate.exe"];

type Builder = {
  build(options: {
    projectDir: string;
    prepackaged: string;
    targets: unknown;
    config: Record<string, unknown>;
  }): Promise<string[]>;
  Platform: { WINDOWS: { createTarget(type: string, arch: unknown): unknown } };
  Arch: { x64: unknown };
};

/**
 * The installer, from installer.nsh and the app's installer settings, with a key of its own:
 * `guid` names its install and uninstall entries in place of the one the app id gives. `files` are
 * the stand-in app's, by path, each with its text.
 */
async function makeInstaller(
  root: string,
  guid: string,
  files: Record<string, string>,
): Promise<string> {
  const desktop = createRequire(join(DESKTOP, "package.json"));
  const builder = desktop("electron-builder") as Builder;
  const electronVersion = (desktop("electron/package.json") as { version: string }).version;
  const project = join(root, "project");
  mkdirSync(join(project, "packaging"), { recursive: true });
  mkdirSync(join(project, "resources"), { recursive: true });
  for (const file of ["package.json", "packaging/installer.nsh", "resources/icon.ico"])
    cpSync(join(DESKTOP, file), join(project, file));
  // A stand-in for the packaged app: nothing starts it.
  const app = join(root, "win-unpacked");
  put(app, files);
  // As afterPack writes it for the packaged app.
  writeInstalledFiles(app);
  const full = builderConfig({}, electronVersion);
  const output = join(root, "dist");
  await builder.build({
    projectDir: project,
    prepackaged: app,
    targets: builder.Platform.WINDOWS.createTarget("nsis", builder.Arch.x64),
    config: {
      appId: full.appId,
      productName: full.productName,
      electronVersion,
      directories: { output, buildResources: "resources" },
      publish: null,
      compression: "store",
      artifactName: full.artifactName,
      win: { ...full.win, signAndEditExecutable: false },
      nsis: { ...full.nsis, guid },
    },
  });
  const made = readdirSync(output).filter((name) => name.endsWith(".exe"));
  expect(made).toHaveLength(1);
  return join(output, made[0]!);
}

let installer = "";
let older = "";
let guid = "";
let root = "";
/** Whether this run found no link registration, so every one left at the end is its own. */
let started = false;

/** The runner's temporary folder, where every folder of these checks is. */
const TEMP = process.env.RUNNER_TEMP ?? "";
/** Why this computer may not take the installs below, or null on a disposable Windows runner. */
const refusal = runnerRefusal(process.platform, process.env, [join(TEMP, "clawtrate-links")]);

test("#103: the installs below run on a disposable GitHub-hosted Windows runner and nowhere else", () => {
  // On the Windows job they must run: a refusal there would leave the file without them.
  const windowsJob = process.platform === "win32" && process.env.GITHUB_ACTIONS === "true";
  expect(refusal, `refused: ${refusal}`).toEqual(windowsJob ? null : expect.any(String));
});

if (refusal === null)
  test.describe("links after a change between a per-user and an all-users install", () => {
    // One computer's registry: in order, in one worker.
    test.describe.configure({ mode: "default", timeout: 240_000 });

    test.beforeAll(async () => {
      test.setTimeout(300_000);
      root = mkdtempSync(join(TEMP, `clawtrate-links-${randomBytes(4).toString("hex")}-`));
      expect(runnerRefusal(process.platform, process.env, [root])).toBeNull();
      // NSIS takes /D= last and unquoted: no space in any folder.
      expect(root).not.toContain(" ");
      // The all-users install needs an elevated process, as a GitHub-hosted runner has.
      expect(spawnSync("net", ["session"]).status, "an elevated process").toBe(0);
      for (const hive of ["HKCU", "HKLM"])
        expect(whole(`${hive}\\${CLASSES}`), `${hive}\\${CLASSES} before the check`).toBeNull();
      guid = randomUUID();
      started = true;
      installer = await makeInstaller(join(root, "new"), guid, NEW);
      older = await makeInstaller(join(root, "old"), guid, OLD);
    });

    const registered = (hive: "HKCU" | "HKLM") => `${hive}\\Software\\${guid}`;
    const entry = (hive: "HKCU" | "HKLM") =>
      `${hive}\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\${guid}`;

    /** Runs the installer to the end with `args`, as a person or the app's updater starts it. */
    function install(...args: string[]) {
      setup(installer, ...args);
    }
    function setup(program: string, ...args: string[]) {
      const run = spawnSync(program, args, { windowsVerbatimArguments: true, timeout: 120_000 });
      expect(run.status, `the installer with ${args.join(" ")}`).toBe(0);
    }

    /** The plain uninstall of the install under `hive`, with the command its entry gives. */
    async function uninstall(hive: "HKCU" | "HKLM") {
      const quiet = value(entry(hive), "QuietUninstallString");
      const parts = /^"([^"]+)" (.+)$/.exec(quiet ?? "");
      expect(parts, `${entry(hive)}: ${quiet}`).not.toBeNull();
      const run = spawnSync(parts![1]!, parts![2]!.split(" "), { timeout: 120_000 });
      expect(run.status, `the uninstaller under ${hive}`).toBe(0);
      // It carries on from a copy of itself in the temporary folder.
      await expect
        .poll(() => [registered(hive), entry(hive)].filter((key) => whole(key) !== null), {
          timeout: 60_000,
        })
        .toEqual([]);
    }

    /** Folders of this test's own for a per-user and an all-users install. */
    function folders() {
      const base = mkdtempSync(join(root, "installs-"));
      return { user: join(base, "per-user"), machine: join(base, "all-users") };
    }

    test.afterEach(async () => {
      if (!started) return;
      for (const hive of ["HKLM", "HKCU"] as const)
        if (whole(registered(hive)) !== null) await uninstall(hive);
      // Only this run's: none was there before it.
      for (const hive of ["HKCU", "HKLM"])
        if (whole(`${hive}\\${CLASSES}`) !== null)
          spawnSync("reg", ["delete", `${hive}\\${CLASSES}`, "/f"]);
    });

    test.afterAll(() => {
      if (root) rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    });

    test("#103: after a switch to an all-users install, links open the all-users copy", async () => {
      const { user, machine } = folders();
      install("/S", "/currentuser", `/D=${user}`);
      expect(existsSync(join(user, "Clawtrate.exe"))).toBe(true);
      expect(value(`HKCU\\${COMMAND}`)).toBe(opens(user));
      expect(value(OPENS)).toBe(opens(user));

      install("/S", "/allusers", `/D=${machine}`);
      // The installer removed the per-user copy, as electron-builder does on this switch.
      expect(existsSync(join(user, "Clawtrate.exe"))).toBe(false);
      expect(whole(registered("HKCU"))).toBeNull();
      expect(existsSync(join(machine, "Clawtrate.exe"))).toBe(true);
      // Its registration went with it, and links open the copy that is installed.
      expect(whole(`HKCU\\${CLASSES}`)).toBeNull();
      expect(value(`HKLM\\${COMMAND}`)).toBe(opens(machine));
      expect(value(OPENS)).toBe(opens(machine));

      await uninstall("HKLM");
      expect(whole(`HKLM\\${CLASSES}`)).toBeNull();
      expect(whole(OPENS)).toBeNull();
    });

    test("#103: an all-users install into the per-user copy's own folder leaves one registration, the machine's", async () => {
      const { user } = folders();
      install("/S", "/currentuser", `/D=${user}`);
      expect(value(`HKCU\\${COMMAND}`)).toBe(opens(user));

      install("/S", "/allusers", `/D=${user}`);
      expect(whole(registered("HKCU"))).toBeNull();
      expect(existsSync(join(user, "Clawtrate.exe"))).toBe(true);
      expect(whole(`HKCU\\${CLASSES}`)).toBeNull();
      expect(value(OPENS)).toBe(opens(user));

      await uninstall("HKLM");
      expect(whole(OPENS)).toBeNull();
    });

    test("#103: after a per-user copy's folder was deleted by hand, an all-users install takes over its links", async () => {
      const { user, machine } = folders();
      install("/S", "/currentuser", `/D=${user}`);
      expect(value(`HKCU\\${COMMAND}`)).toBe(opens(user));
      rmSync(user, { recursive: true, maxRetries: 10, retryDelay: 200 });

      install("/S", "/allusers", `/D=${machine}`);
      // No uninstaller was left to run, so this account's install entry stays.
      expect(value(registered("HKCU"), "InstallLocation")).toBe(user);
      expect(whole(`HKCU\\${CLASSES}`)).toBeNull();
      expect(value(OPENS)).toBe(opens(machine));

      for (const key of [registered("HKCU"), entry("HKCU")])
        spawnSync("reg", ["delete", key, "/f"]);
      await uninstall("HKLM");
      expect(whole(OPENS)).toBeNull();
    });

    test("#103: a switch to an all-users install leaves a registration that names another program or another Clawtrate", async () => {
      const { user, machine } = folders();
      const others = [
        `"${join(root, "Other", "Other.exe")}" -- "%1"`,
        `"${join(root, "Elsewhere", "Clawtrate.exe")}" -- "%1"`,
        `"C:\\Users\\someone-else\\AppData\\Local\\Programs\\Clawtrate\\Clawtrate.exe" -- "%1"`,
      ];
      for (const [index, other] of others.entries()) {
        // A per-user copy, then, the second time on, beside the all-users one.
        install("/S", "/currentuser", `/D=${user}`);
        expect(value(`HKCU\\${COMMAND}`)).toBe(opens(user));
        // Another program takes the account's registration.
        spawnSync("reg", ["add", `HKCU\\${COMMAND}`, "/ve", "/d", other, "/f"]);
        expect(value(`HKCU\\${COMMAND}`)).toBe(other);
        const before = whole(`HKCU\\${CLASSES}`);

        install("/S", "/allusers", `/D=${machine}`);
        expect(existsSync(join(user, "Clawtrate.exe"))).toBe(false);
        expect(whole(registered("HKCU"))).toBeNull();
        expect(whole(`HKCU\\${CLASSES}`), `the registration for ${other}`).toBe(before);
        expect(value(`HKLM\\${COMMAND}`)).toBe(opens(machine));
        expect(value(OPENS)).toBe(other);
        if (index < others.length - 1) spawnSync("reg", ["delete", `HKCU\\${CLASSES}`, "/f"]);
      }
    });

    test("#103: updates, a per-user install after an all-users one, and plain uninstalls keep links on the copy that stays", async () => {
      const { user, machine } = folders();
      // Per-user: install, the updater's update, and a plain uninstall.
      install("/S", "/currentuser", `/D=${user}`);
      expect(value(OPENS)).toBe(opens(user));
      install("--updated", "/S");
      expect(existsSync(join(user, "Clawtrate.exe"))).toBe(true);
      expect(value(`HKCU\\${COMMAND}`)).toBe(opens(user));
      expect(value(OPENS)).toBe(opens(user));
      await uninstall("HKCU");
      expect(whole(`HKCU\\${CLASSES}`)).toBeNull();
      expect(whole(OPENS)).toBeNull();

      // All users: install and the updater's update.
      install("/S", "/allusers", `/D=${machine}`);
      expect(whole(`HKCU\\${CLASSES}`)).toBeNull();
      expect(value(OPENS)).toBe(opens(machine));
      install("--updated", "/S");
      expect(existsSync(join(machine, "Clawtrate.exe"))).toBe(true);
      expect(value(`HKLM\\${COMMAND}`)).toBe(opens(machine));
      expect(value(OPENS)).toBe(opens(machine));

      // A per-user install after it: links open the person's own copy, and the machine's stays.
      install("/S", "/currentuser", `/D=${user}`);
      expect(existsSync(join(machine, "Clawtrate.exe"))).toBe(true);
      expect(value(`HKLM\\${COMMAND}`)).toBe(opens(machine));
      expect(value(OPENS)).toBe(opens(user));

      // All users again: the per-user copy goes, and links open the machine's.
      install("/S", "/allusers", `/D=${machine}`);
      expect(existsSync(join(user, "Clawtrate.exe"))).toBe(false);
      expect(whole(registered("HKCU"))).toBeNull();
      expect(whole(`HKCU\\${CLASSES}`)).toBeNull();
      expect(value(OPENS)).toBe(opens(machine));

      await uninstall("HKLM");
      expect(whole(`HKLM\\${CLASSES}`)).toBeNull();
      expect(whole(OPENS)).toBeNull();
    });

    /** A made-up folder that says Clawtrate and holds a person's files, a folder and a link. */
    function ownFolder() {
      const base = mkdtempSync(join(root, "own-"));
      const elsewhere = join(base, "Elsewhere");
      put(elsewhere, { "photo.txt": "photo", "resources/app.asar": "theirs" });
      const dir = join(base, "Clawtrate projects");
      put(dir, {
        "notes.txt": "notes",
        "My files/plan.txt": "plan",
        "My files/more/list.txt": "list",
        "My files/zz-gone.dll": "theirs",
      });
      mkdirSync(join(dir, "Empty"));
      symlinkSync(elsewhere, join(dir, "Link"), "junction");
      const mine = holds(dir);
      const theirs = holds(elsewhere);
      return {
        dir,
        elsewhere,
        /** The folder holds the person's things, unchanged, and of Clawtrate's `app` and no more. */
        check(app: Record<string, string>, more: Record<string, string> = {}) {
          const found = holds(dir);
          for (const file of Object.keys(app).length ? ADDED : []) {
            expect(found[file], file).toBeDefined();
            delete found[file];
          }
          const folders = Object.keys(app).flatMap((path) =>
            path
              .split("/")
              .slice(0, -1)
              .map((_, at, all) => [all.slice(0, at + 1).join("/"), "folder"]),
          );
          expect(found).toEqual({ ...mine, ...more, ...app, ...Object.fromEntries(folders) });
          expect(holds(elsewhere)).toEqual(theirs);
        },
      };
    }

    for (const [mode, hive, whose, link] of [
      ["/currentuser", "HKCU", "this account", false],
      ["/allusers", "HKLM", "every user", false],
      ["/currentuser", "HKCU", "this account, through a junction,", true],
    ] as const)
      test(`#8653: an update and an uninstall for ${whose} take only Clawtrate's files out of a folder with others`, async () => {
        const own = ownFolder();
        const way = join(dirname(own.dir), "Clawtrate link");
        if (link) symlinkSync(own.dir, way, "junction");
        const leads = link && readlinkSync(way);
        setup(older, "/S", mode, `/D=${link ? way : own.dir}`);
        own.check(OLD);
        // Also inside Clawtrate's own folders.
        put(own.dir, { "locales/mine.txt": "mine", "resources/gone/mine.txt": "mine" });
        symlinkSync(own.elsewhere, join(own.dir, "resources", "Link"), "junction");
        const more = {
          locales: "folder",
          "locales/mine.txt": "mine",
          resources: "folder",
          "resources/gone": "folder",
          "resources/gone/mine.txt": "mine",
          "resources/Link": holds(own.dir)["resources/Link"]!,
        };
        own.check(OLD, more);

        install("--updated", "/S");
        own.check(NEW, more);

        await uninstall(hive);
        own.check({}, more);
        if (link) expect(readlinkSync(way)).toBe(leads);
      });

    test("#8653: an uninstall removes the folder it was installed into when nothing else is in it", async () => {
      const { user } = folders();
      install("/S", "/currentuser", `/D=${user}`);
      await uninstall("HKCU");
      expect(existsSync(user)).toBe(false);
    });

    /** Puts a link of the person's in the place of one of Clawtrate's files. */
    function linkFile(own: ReturnType<typeof ownFolder>) {
      const file = join(own.dir, "locales", "en.pak");
      rmSync(file);
      symlinkSync(join(own.elsewhere, "photo.txt"), file, "file");
      return { locales: "folder", "locales/en.pak": holds(own.dir)["locales/en.pak"]! };
    }

    test("#8653: an uninstall leaves links in the place of Clawtrate's files and folders, and what they lead to", async () => {
      const own = ownFolder();
      install("/S", "/currentuser", `/D=${own.dir}`);
      const file = linkFile(own);
      rmSync(join(own.dir, "resources"), { recursive: true, maxRetries: 10, retryDelay: 200 });
      symlinkSync(own.elsewhere, join(own.dir, "resources"), "junction");
      const resources = holds(own.dir)["resources"]!;
      await uninstall("HKCU");
      own.check({}, { ...file, resources });
    });

    for (const [what, block] of [
      ["a file no one else may open", (dir) => hold(join(dir, "resources/app.asar"), "None")],
      ["a file others may read", (dir) => hold(join(dir, "resources/app.asar"), "Read")],
      ["the uninstaller in use", (dir) => hold(join(dir, "Uninstall Clawtrate.exe"), "Read")],
      ["a file Windows says nothing about", (dir) => hide(join(dir, "resources/gone/deep.txt"))],
    ] as [string, (dir: string) => Promise<() => Promise<void>>][])
      test(`#8653: with ${what}, the old version's removal for an update puts everything back`, async () => {
        const own = ownFolder();
        setup(older, "/S", "/currentuser", `/D=${own.dir}`);
        const link = linkFile(own);
        // As the installer starts it for an update: from a copy, with the folder last and unquoted.
        const copy = join(dirname(own.dir), "old-uninstaller.exe");
        cpSync(join(own.dir, "Uninstall Clawtrate.exe"), copy);
        const remove = () =>
          spawnSync(copy, ["/S", "/KEEP_APP_DATA", "/currentuser", "--updated", `_?=${own.dir}`], {
            windowsVerbatimArguments: true,
            timeout: 60_000,
          }).status;
        const entries = () => [registered("HKCU"), entry("HKCU")].map(whole);
        const before = { files: holds(own.dir), entries: entries() };
        expect(before.entries).not.toContain(null);

        const release = await block(own.dir);
        try {
          expect(remove()).toBe(2);
        } finally {
          await release();
        }
        expect({ files: holds(own.dir), entries: entries() }).toEqual(before);
        own.check({ ...OLD, "locales/en.pak": link["locales/en.pak"] });

        expect(remove()).toBe(0);
        own.check({}, link);
      });

    test("#8653: the wizard gives Clawtrate a folder of its own inside one that Windows doesn't list", async () => {
      const locked = join(mkdtempSync(join(root, "locked-")), "Clawtrate locked");
      put(locked, { "notes.txt": "notes" });
      const list = await deny(locked, "RD");
      try {
        // The installer makes its folder before anything else.
        await wizard(locked, {
          seen: () =>
            expect
              .poll(() => existsSync(join(locked, "Clawtrate")), { timeout: 60_000 })
              .toBe(true),
        });
      } finally {
        await list();
      }
    });

    test("#8653: the wizard stops before it changes anything when Windows lists none of four folders", async () => {
      const { user } = folders();
      setup(older, "/S", "/currentuser", `/D=${user}`);
      const state = () => [holds(user), whole(registered("HKCU")), whole(entry("HKCU"))];
      const before = state();
      const levels = [join(mkdtempSync(join(root, "locked-")), "Clawtrate locked")];
      while (levels.length < 4) levels.push(join(levels.at(-1)!, "Clawtrate"));
      put(levels[3]!, { "resources/app.asar": "theirs" });
      const theirs = holds(levels[0]!);
      const listed: (() => Promise<void>)[] = [];
      try {
        // From the inside out, and back the other way: icacls lists the folder around its own.
        for (const level of levels.toReversed()) listed.unshift(await deny(level, "RD"));
        await wizard(levels[0]!, {
          says: "choose another folder",
          seen: (child) => expect.poll(() => child.exitCode, { timeout: 60_000 }).toBe(2),
        });
      } finally {
        for (const list of listed) await list();
      }
      expect(holds(levels[0]!)).toEqual(theirs);
      expect(state()).toEqual(before);
    });

    test("#8653: the wizard keeps an install for this account out of a damaged one for all users", async () => {
      const { machine } = folders();
      setup(older, "/S", "/allusers", `/D=${machine}`);
      const lost = join(machine, "Uninstall Clawtrate.exe");
      const kept = join(dirname(machine), "kept.exe");
      cpSync(lost, kept);
      rmSync(lost);
      try {
        const state = () => [holds(machine), whole(registered("HKLM")), whole(entry("HKLM"))];
        const before = state();
        await wizard(machine);
        expect(value(registered("HKCU"), "InstallLocation")).toBe(join(machine, "Clawtrate"));
        await uninstall("HKCU");
        expect(state()).toEqual(before);
      } finally {
        cpSync(kept, lost);
      }
    });

    test("#8653: the wizard gives Clawtrate a folder of its own inside one that holds other files", async () => {
      const own = ownFolder();
      await wizard(own.dir);
      const inside = join(own.dir, "Clawtrate");
      expect(value(registered("HKCU"), "InstallLocation")).toBe(inside);
      own.check(
        {},
        {
          Clawtrate: "folder",
          ...Object.fromEntries(
            Object.entries(holds(inside)).map(([path, text]) => [`Clawtrate/${path}`, text]),
          ),
        },
      );
      // The folder Clawtrate is in already stays its folder, whatever else is there. The installer
      // also repairs a copy that lost files and its uninstaller.
      const complete = holds(inside);
      put(inside, { "mine.txt": "mine" });
      for (const file of ["Uninstall Clawtrate.exe", "Clawtrate.exe", "resources/app.asar"])
        rmSync(join(inside, file));
      await wizard(inside);
      expect(value(registered("HKCU"), "InstallLocation")).toBe(inside);
      expect(holds(inside)).toEqual({ ...complete, "mine.txt": "mine" });
      await uninstall("HKCU");
      own.check({}, { Clawtrate: "folder", "Clawtrate/mine.txt": "mine" });

      // An empty folder is used as it is.
      const empty = join(dirname(own.dir), "Clawtrate empty");
      mkdirSync(empty);
      await wizard(empty);
      expect(value(registered("HKCU"), "InstallLocation")).toBe(empty);
    });

    /** Takes a right on `path` from everybody, until what it returns is called. */
    async function deny(path: string, right: string) {
      const icacls = (...args: string[]) =>
        expect(spawnSync("icacls", [path, ...args]).status, `icacls ${args.join(" ")}`).toBe(0);
      icacls("/deny", `*S-1-1-0:(${right})`);
      return async () => icacls("/remove:d", "*S-1-1-0");
    }

    /** Windows gives a file's attributes to whoever may read them there or list its folder. */
    async function hide(file: string) {
      const read = await deny(file, "RA");
      const list = await deny(dirname(file), "RD");
      return async () => {
        await list();
        await read();
      };
    }

    /** Keeps `file` open with that sharing, until what it returns is called. */
    async function hold(file: string, share: string) {
      const script = `$ErrorActionPreference = 'Stop'; $f = [IO.File]::Open($env:HELD, 'Open', 'Read', '${share}'); 'held'; Start-Sleep 300`;
      const child = spawn("powershell", ["-NoProfile", "-NonInteractive", "-Command", script], {
        env: { ...process.env, HELD: file },
        stdio: ["ignore", "pipe", "inherit"],
      });
      const [said] = await Promise.race([
        once(child.stdout!, "data"),
        once(child, "exit").then(() => ["the file couldn't be opened"]),
      ]);
      expect(String(said).trim()).toBe("held");
      return () => end(child);
    }

    /** Ends a program this test started, by its own handle, and waits for it. */
    async function end(child: ChildProcess) {
      if (child.exitCode !== null || child.signalCode !== null) return;
      const gone = once(child, "exit");
      child.kill();
      await gone;
    }

    /**
     * Installs through the wizard's pages, with `dir` typed as the folder, up to the last page, or
     * only until `seen`. With `says` it waits for a message with those words and closes it.
     */
    async function wizard(
      dir: string,
      { says = "", seen }: { says?: string; seen?: (child: ChildProcess) => Promise<void> } = {},
    ) {
      const child = spawn(installer, ["/currentuser"], { stdio: "ignore" });
      try {
        await once(child, "spawn");
        execFileSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", WIZARD], {
          env: {
            ...process.env,
            WIZARD_PID: String(child.pid),
            WIZARD_FOLDER: dir,
            WIZARD_END: seen ? "" : "1",
            WIZARD_SAYS: says,
          },
          stdio: ["ignore", "inherit", "inherit"],
          timeout: 120_000,
        });
        await seen?.(child);
      } finally {
        await end(child);
      }
    }
  });

/**
 * Types the folder on the wizard's folder page, presses Install, and waits for the last page. The
 * controls are NSIS's own: 1019 the folder, 1 the button that goes on. The last page is there once
 * that button can be pressed again and stays so. Without WIZARD_END it ends once Install is pressed.
 */
const WIZARD = `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class Wizard {
  delegate bool Each(IntPtr window, IntPtr data);
  [DllImport("user32")] static extern bool EnumWindows(Each each, IntPtr data);
  [DllImport("user32")] static extern bool EnumChildWindows(IntPtr parent, Each each, IntPtr data);
  [DllImport("user32")] static extern uint GetWindowThreadProcessId(IntPtr window, out int id);
  [DllImport("user32")] static extern int GetDlgCtrlID(IntPtr window);
  [DllImport("user32")] static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32")] static extern bool IsWindowEnabled(IntPtr window);
  [DllImport("user32", CharSet=CharSet.Unicode)]
  static extern IntPtr SendMessageW(IntPtr window, uint message, IntPtr first, string second);
  [DllImport("user32")] static extern bool PostMessageW(IntPtr window, uint message, IntPtr first, IntPtr second);
  [DllImport("user32")] static extern bool SetWindowPos(IntPtr window, IntPtr after, int x, int y, int width, int height, uint how);
  public static IntPtr Control(int process, int control) {
    IntPtr found = IntPtr.Zero;
    EnumWindows((window, data) => {
      int id;
      GetWindowThreadProcessId(window, out id);
      if (id == process && IsWindowVisible(window)) {
        // Off the screen and behind the rest: the mouse tests press on what is in front.
        SetWindowPos(window, new IntPtr(1), -20000, -20000, 0, 0, 0x0011);
        EnumChildWindows(window, (child, more) => {
          if (GetDlgCtrlID(child) == control && IsWindowVisible(child) && IsWindowEnabled(child)) found = child;
          return found == IntPtr.Zero;
        }, IntPtr.Zero);
      }
      return found == IntPtr.Zero;
    }, IntPtr.Zero);
    return found;
  }
  [DllImport("user32", CharSet=CharSet.Unicode, EntryPoint="SendMessageW")]
  static extern IntPtr Read(IntPtr window, uint message, IntPtr room, System.Text.StringBuilder text);
  public static IntPtr Saying(int process, string words) {
    IntPtr found = IntPtr.Zero;
    EnumWindows((window, data) => {
      int id;
      GetWindowThreadProcessId(window, out id);
      if (id == process && IsWindowVisible(window))
        EnumChildWindows(window, (child, more) => {
          var text = new System.Text.StringBuilder(2000);
          Read(child, 0x000D, new IntPtr(text.Capacity), text);
          if (text.ToString().Contains(words)) found = window;
          return found == IntPtr.Zero;
        }, IntPtr.Zero);
      return found == IntPtr.Zero;
    }, IntPtr.Zero);
    return found;
  }
  public static void Close(IntPtr window) { PostMessageW(window, 0x0010, IntPtr.Zero, IntPtr.Zero); }
  public static void Type(IntPtr control, string text) { SendMessageW(control, 0x000C, IntPtr.Zero, text); }
  public static void Press(IntPtr control) { PostMessageW(control, 0x00F5, IntPtr.Zero, IntPtr.Zero); }
}
'@
$id = [int]$env:WIZARD_PID
$until = [DateTime]::UtcNow.AddSeconds(100)
function Wait-For($what, $ready) {
  while (-not (& $ready)) {
    if ([DateTime]::UtcNow -gt $until) { throw "The wizard never showed $what" }
    Start-Sleep -Milliseconds 100
  }
}
Wait-For 'its folder page' { [Wizard]::Control($id, 1019) -ne [IntPtr]::Zero }
[Wizard]::Type([Wizard]::Control($id, 1019), $env:WIZARD_FOLDER)
Wait-For 'a button for that folder' { [Wizard]::Control($id, 1) -ne [IntPtr]::Zero }
[Wizard]::Press([Wizard]::Control($id, 1))
if ($env:WIZARD_SAYS) {
  Wait-For 'its message' { [Wizard]::Saying($id, $env:WIZARD_SAYS) -ne [IntPtr]::Zero }
  [Wizard]::Close([Wizard]::Saying($id, $env:WIZARD_SAYS))
  exit 0
}
Wait-For 'the installation' { [Wizard]::Control($id, 1019) -eq [IntPtr]::Zero }
if (-not $env:WIZARD_END) { exit 0 }
$script:steady = 0
Wait-For 'its last page' {
  if ([Wizard]::Control($id, 1) -ne [IntPtr]::Zero) { $script:steady++ } else { $script:steady = 0 }
  $script:steady -ge 15
}
`;

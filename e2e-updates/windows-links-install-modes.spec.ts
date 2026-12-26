// Clawtrate's links (#103) and its entry in the account's startup list (#5665) as the installer
// leaves them when a person moves between an install for themselves and one for every user. The real installer, made by the pinned electron-builder from
// this checkout's installer.nsh and installer settings around a stand-in app that never runs, is
// installed, updated and removed with the arguments a person's install and the app's updater use,
// but without the updater's --force-run, because the stand-in can't start.
// What Windows opens a link with is read back from its merged view, HKEY_CLASSES_ROOT.
//
// It writes the computer's own registry, under the account and under the machine, so it runs only
// on a disposable GitHub-hosted Windows runner, elevated as those runners are, and only when no
// link registration and no entry of Clawtrate's is there before it. Its installs carry a key of their own, and its folders are
// in the runner's temporary folder.

import { expect, test } from "@playwright/test";
import { spawnSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { builderConfig } from "../apps/desktop/packaging/config.ts";
import { APP_ID } from "../apps/desktop/src/main/identity.ts";
import {
  SIGN_IN_MARK,
  signInCommand,
  STARTUP_KEYS,
  windowsStartupList,
} from "../apps/desktop/src/main/sign-in-start.ts";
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
 * `guid` names its install and uninstall entries in place of the one the app id gives.
 */
async function makeInstaller(root: string, guid: string): Promise<string> {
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
  mkdirSync(join(app, "resources"), { recursive: true });
  writeFileSync(join(app, "Clawtrate.exe"), Buffer.alloc(4096, 1));
  writeFileSync(join(app, "resources", "app.asar"), Buffer.alloc(1024, 2));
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

/** The account's startup list, the person's choices for it in Windows, and the app's own mark. */
const RUN = `HKCU\\${STARTUP_KEYS.run}`;
const APPROVED = `HKCU\\${STARTUP_KEYS.approved}`;
const MARK = join(process.env.APPDATA ?? "", "Clawtrate", SIGN_IN_MARK);
const OTHER = "ClawtrateTestOther";

let installer = "";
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
      expect(value(RUN, APP_ID), "an entry at sign-in before the check").toBeNull();
      expect(existsSync(MARK), "a mark of one before the check").toBe(false);
      guid = randomUUID();
      started = true;
      installer = await makeInstaller(root, guid);
    });

    const own = (hive: "HKCU" | "HKLM") => `${hive}\\Software\\${guid}`;
    const entry = (hive: "HKCU" | "HKLM") =>
      `${hive}\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\${guid}`;

    /** Runs the installer to the end with `args`, as a person or the app's updater starts it. */
    function install(...args: string[]) {
      const run = spawnSync(installer, args, { windowsVerbatimArguments: true, timeout: 120_000 });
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
        .poll(() => [own(hive), entry(hive)].filter((key) => whole(key) !== null), {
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
        if (whole(own(hive)) !== null) await uninstall(hive);
      // Only this run's: none was there before it.
      for (const hive of ["HKCU", "HKLM"])
        if (whole(`${hive}\\${CLASSES}`) !== null)
          spawnSync("reg", ["delete", `${hive}\\${CLASSES}`, "/f"]);
      for (const [key, name] of [
        [RUN, APP_ID],
        [RUN, OTHER],
        [APPROVED, APP_ID],
      ] as const)
        spawnSync("reg", ["delete", key, "/v", name, "/f"]);
      rmSync(MARK, { force: true });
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
      expect(whole(own("HKCU"))).toBeNull();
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
      expect(whole(own("HKCU"))).toBeNull();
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
      expect(value(own("HKCU"), "InstallLocation")).toBe(user);
      expect(whole(`HKCU\\${CLASSES}`)).toBeNull();
      expect(value(OPENS)).toBe(opens(machine));

      for (const key of [own("HKCU"), entry("HKCU")]) spawnSync("reg", ["delete", key, "/f"]);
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
        expect(whole(own("HKCU"))).toBeNull();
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
      expect(whole(own("HKCU"))).toBeNull();
      expect(whole(`HKCU\\${CLASSES}`)).toBeNull();
      expect(value(OPENS)).toBe(opens(machine));

      await uninstall("HKLM");
      expect(whole(`HKLM\\${CLASSES}`)).toBeNull();
      expect(whole(OPENS)).toBeNull();
    });

    /** The entry the app in `dir` adds, and the mark it keeps of that. */
    function addEntry(dir: string) {
      spawnSync("reg", ["add", RUN, "/v", APP_ID, "/d", signInCommand(dir), "/f"]);
      expect(value(RUN, APP_ID)).toBe(signInCommand(dir));
      mkdirSync(join(MARK, ".."), { recursive: true });
      writeFileSync(MARK, "added");
    }

    test("#5665: an update keeps the entry at sign-in, and an uninstall takes away only its own, with off in Windows left as it was", async () => {
      const { user } = folders();
      install("/S", "/currentuser", `/D=${user}`);
      addEntry(user);
      spawnSync("reg", ["add", RUN, "/v", OTHER, "/d", '"C:\\Other\\Other.exe"', "/f"]);
      const off = ["/v", APP_ID, "/t", "REG_BINARY", "/d", "0300000011223344aabbdc01", "/f"];
      expect(spawnSync("reg", ["add", APPROVED, ...off]).status).toBe(0);
      const choices = whole(APPROVED);
      install("--updated", "/S");
      expect(value(RUN, APP_ID)).toBe(signInCommand(user));
      expect(existsSync(MARK)).toBe(true);

      await uninstall("HKCU");
      expect(value(RUN, APP_ID)).toBeNull();
      expect(existsSync(MARK)).toBe(false);
      expect(value(RUN, OTHER)).toBe('"C:\\Other\\Other.exe"');
      expect(whole(APPROVED)).toBe(choices);

      // Another copy's entry stays, and with it the mark. So it is with none: a person deleted it.
      install("/S", "/currentuser", `/D=${user}`);
      addEntry(join(root, "Elsewhere"));
      await uninstall("HKCU");
      expect(value(RUN, APP_ID)).toBe(signInCommand(join(root, "Elsewhere")));
      expect(existsSync(MARK)).toBe(true);
      expect(whole(APPROVED)).toBe(choices);
    });

    test("#5665: an install moved to another folder, or replaced by one for everyone, leaves no entry for the old app", async () => {
      const { user, machine } = folders();
      const list = windowsStartupList({ ...STARTUP_KEYS, install: `Software\\${guid}` });
      install("/S", "/currentuser", `/D=${user}`);
      addEntry(user);
      const moved = `${user}-moved`;
      install("/S", "/currentuser", `/D=${moved}`);
      expect(existsSync(join(user, "Clawtrate.exe"))).toBe(false);
      expect(value(RUN, APP_ID)).toBeNull();
      expect(existsSync(MARK)).toBe(false);
      // The app reads which install it is from what the installer registered.
      expect(await list.look()).toMatchObject({ entry: null, forOne: moved, forEveryone: null });

      // For everyone, in this account's own folder: the app there is the new one already.
      addEntry(moved);
      install("/S", "/allusers", `/D=${moved}`);
      expect(existsSync(join(moved, "Clawtrate.exe"))).toBe(true);
      expect(value(RUN, APP_ID)).toBeNull();
      expect(existsSync(MARK)).toBe(false);
      expect(await list.look()).toMatchObject({ entry: null, forOne: null, forEveryone: moved });

      install("/S", "/currentuser", `/D=${user}`);
      addEntry(user);
      install("/S", "/allusers", `/D=${machine}`);
      expect(value(RUN, APP_ID)).toBeNull();
      expect(existsSync(MARK)).toBe(false);
      expect(await list.look()).toMatchObject({ entry: null, forOne: null, forEveryone: machine });
    });
  });

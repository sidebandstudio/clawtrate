// The windows-package job already has a running installation and checks its uninstall afterwards.
// Give this installer its own registration, link scheme and cache. It never creates shortcuts.
import { chromium, expect, test } from "@playwright/test";
import { execFileSync, spawn, spawnSync, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import {
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { join, normalize } from "node:path";
import { builderConfig } from "../apps/desktop/packaging/config.ts";
import { writeInstalledFiles } from "../apps/desktop/packaging/installed-files.ts";
import { writeSandbox } from "../e2e/setup-sandbox.ts";
import { debuggingPort } from "./desktop-driver.ts";
import {
  CHECKOUT,
  exitedWithin,
  launchArgs,
  launchPlace,
  packagedExecutable,
  recordExit,
} from "./global-setup.ts";
import { askToClose, mainWindowTitle } from "./windows.ts";

const desktop = join(import.meta.dirname, "../apps/desktop");
const temp = process.env.RUNNER_TEMP ?? "";
const original = Number(process.env.CLAWTRATE_PACKAGED_PID);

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

/** Package the job's actual app again with an isolated installer identity. */
async function makeInstaller(root: string, guid: string) {
  const load = createRequire(join(desktop, "package.json"));
  const builder = load("electron-builder") as Builder;
  const electronVersion = (load("electron/package.json") as { version: string }).version;
  const full = builderConfig({}, electronVersion);
  const name = `clawtrate-${guid}`;
  const project = join(root, "project");
  const output = join(root, "dist");
  mkdirSync(join(project, "resources"), { recursive: true });
  mkdirSync(join(project, "packaging"));
  copyFileSync(join(desktop, "resources/icon.ico"), join(project, "resources/icon.ico"));
  const metadata = JSON.parse(readFileSync(join(desktop, "package.json"), "utf8"));
  writeFileSync(join(project, "package.json"), JSON.stringify({ ...metadata, name }));
  const script = readFileSync(join(desktop, "packaging/installer.nsh"), "utf8");
  // Leave the close check intact. Omit the finish page so no launch can bypass the sandbox.
  writeFileSync(
    join(project, "packaging/installer.nsh"),
    script.replaceAll("Software\\Classes\\clawtrate", `Software\\Classes\\${name}`) +
      "\n!macro customFinishPage\n  AutoCloseWindow true\n!macroend\n",
  );
  const app = join(desktop, "dist/win-unpacked");
  // What the uninstaller may remove, as afterPack writes it for the packaged app.
  writeInstalledFiles(app);
  await builder.build({
    projectDir: project,
    prepackaged: app,
    targets: builder.Platform.WINDOWS.createTarget("nsis", builder.Arch.x64),
    config: {
      appId: `${full.appId}.${guid}`,
      productName: full.productName,
      electronVersion,
      directories: { output, buildResources: "resources" },
      publish: null,
      compression: "store",
      artifactName: full.artifactName,
      win: { ...full.win, signAndEditExecutable: false },
      nsis: {
        ...full.nsis,
        guid,
        createDesktopShortcut: false,
        createStartMenuShortcut: false,
        runAfterFinish: false,
      },
    },
  });
  const made = readdirSync(output).filter((file) => file.endsWith(".exe"));
  expect(made).toHaveLength(1);
  return join(output, made[0]!);
}

/**
 * Waits for the Retry/Cancel dialog of this installer. With `press`, presses Retry as a person's
 * click does and waits for that same dialog to go. The dialog is Windows' own message box: its
 * Retry button is 4 and its Cancel button 2.
 */
function retryDialog(installer: ChildProcess, press: boolean) {
  expect(installer.exitCode).toBeNull();
  execFileSync(
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class Dialog {
  delegate bool Each(IntPtr window, IntPtr data);
  [DllImport("user32")] static extern bool EnumWindows(Each each, IntPtr data);
  [DllImport("user32")] static extern uint GetWindowThreadProcessId(IntPtr window, out int id);
  [DllImport("user32")] static extern IntPtr GetDlgItem(IntPtr window, int id);
  [DllImport("user32")] static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32")] static extern bool IsWindowEnabled(IntPtr window);
  [DllImport("user32", CharSet=CharSet.Unicode)] static extern int GetClassNameW(IntPtr window, StringBuilder name, int size);
  [DllImport("user32")] static extern bool PostMessageW(IntPtr window, uint message, IntPtr first, IntPtr second);
  [DllImport("user32")] public static extern bool IsWindow(IntPtr window);
  static bool Button(IntPtr window, int id) {
    var button = GetDlgItem(window, id);
    var name = new StringBuilder(64);
    return button != IntPtr.Zero && GetClassNameW(button, name, 64) > 0 && name.ToString() == "Button"
      && IsWindowVisible(button) && IsWindowEnabled(button);
  }
  public static IntPtr Find(int process) {
    var found = IntPtr.Zero;
    EnumWindows((window, data) => {
      int id;
      GetWindowThreadProcessId(window, out id);
      if (id == process && IsWindowVisible(window) && Button(window, 4) && Button(window, 2)) found = window;
      return found == IntPtr.Zero;
    }, IntPtr.Zero);
    return found;
  }
  public static void Retry(IntPtr window) { PostMessageW(GetDlgItem(window, 4), 0x00F5, IntPtr.Zero, IntPtr.Zero); }
}
'@
$until = [DateTime]::UtcNow.AddSeconds(60)
while (($dialog = [Dialog]::Find(${installer.pid})) -eq [IntPtr]::Zero) {
  if ([DateTime]::UtcNow -gt $until) { throw 'The installer did not offer Retry and Cancel' }
  Start-Sleep -Milliseconds 100
}
if (-not $${press}) { exit 0 }
[Dialog]::Retry($dialog)
while ([Dialog]::IsWindow($dialog)) {
  if ([DateTime]::UtcNow -gt $until) { throw 'The dialog stayed after Retry was pressed' }
  Start-Sleep -Milliseconds 100
}
`,
    ],
    { timeout: 90_000 },
  );
}

/** What a running copy shows and says, for the report of one that opened no window. */
async function describe(app: ChildProcess, port: number, log: string): Promise<string> {
  let pages = "its debugging connection didn't open";
  try {
    const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, { timeout: 10_000 });
    const open = browser.contexts().flatMap((context) => context.pages());
    pages = `its pages are ${
      (
        await Promise.all(
          open.map(
            async (page) =>
              `${page.url().split(":")[0] || "blank"} "${await page.title().catch(() => "?")}"`,
          ),
        )
      ).join(", ") || "none"
    }`;
    await browser.close();
  } catch {}
  const ended = app.exitCode ?? app.signalCode;
  return `the copy ${ended === null ? "still runs" : `ended with ${ended}`}, ${pages}, and it said:\n${readFileSync(log, "utf8").slice(-8000)}`;
}

/** This environment without a variable, whatever the case of its name. */
const without = (name: string) =>
  Object.fromEntries(
    Object.entries(process.env).filter(([key]) => key.toLowerCase() !== name.toLowerCase()),
  );

/** What a silent installer says on standard error when it stops. */
const STOPPED =
  "Clawtrate may still be open, so nothing was changed. Quit Clawtrate, then try again.";
const NOT_REMOVED =
  "The old version of Clawtrate couldn't be removed, so the new one wasn't installed.";

async function stop(child: ChildProcess) {
  if (child.pid && child.exitCode === null && child.signalCode === null) {
    child.kill();
    expect(await exitedWithin(child, 15_000)).toBe(true);
  }
}

/** Keeps `file` open for itself alone, as another program can, and prints once it has it. */
function holdFile(file: string): ChildProcess {
  const script = "$f = [IO.File]::Open($env:HELD, 'Open', 'Read', 'None'); 'held'; Start-Sleep 300";
  return recordExit(
    spawn("powershell", ["-NoProfile", "-NonInteractive", "-Command", script], {
      env: { ...process.env, HELD: file },
      stdio: ["ignore", "pipe", "inherit"],
    }),
  );
}

const windowsCI = process.platform === "win32" && process.env.GITHUB_ACTIONS === "true";
const canInstall =
  windowsCI &&
  process.env.GITHUB_JOB === "windows-package" &&
  process.env.RUNNER_ENVIRONMENT === "github-hosted" &&
  process.env.RUNNER_OS === "Windows" &&
  /^[A-Za-z]:\\/.test(temp) &&
  normalize(temp) === temp &&
  process.env.CLAWTRATE_PACKAGED_APP === join(temp, "Clawtrate test.app/Contents/MacOS");

test("#4970: only the hosted Windows package job can install the second copy", () => {
  expect(canInstall).toBe(windowsCI);
});

if (canInstall) {
  let root: string;
  let installer: string;
  const guid = randomUUID();

  test.beforeAll(async () => {
    test.setTimeout(300_000);
    await expect.poll(() => mainWindowTitle(original), { timeout: 30_000 }).toBe("Clawtrate");
    root = mkdtempSync(join(temp, "installer-"));
    installer = await makeInstaller(root, guid);
  });

  test.afterAll(() => {
    if (root) rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });

  for (const [what, folder] of [
    ["every apostrophe", "Clawtrate '‘’‚‛ test"],
    ["other symbols", "Clawtrate $x `y [1] ; %TEMP% test"],
  ] as const)
    test(`#4970: an update in a folder with ${what} closes only that copy, also from PowerShell 7`, async () => {
      // A trailing separator, as a folder typed by hand can have.
      await withRunningCopy(folder, "\\", async (copy) => {
        // PowerShell 7 puts its own modules first for what it starts. The installer must not then
        // take PowerShell as missing.
        const modules = Object.entries(process.env).find(([key]) => /^psmodulepath$/i.test(key));
        const env = {
          ...without("PSModulePath"),
          PSModulePath: `C:\\Program Files\\PowerShell\\7\\Modules;${modules?.[1] ?? ""}`,
        };
        const update = spawnSync(installer, ["--updated", "/S"], { env, timeout: 120_000 });
        expect(update.status, String(update.stderr)).toBe(0);
        expect(await exitedWithin(copy.app, 15_000)).toBe(true);
        updated(copy);
      });
    });

  test("#4970: without PowerShell a silent update stops and says why, and Retry waits for a quit", async () => {
    await withRunningCopy("Clawtrate restricted test", "", async (copy) => {
      const env = { ...process.env, PSExecutionPolicyPreference: "Restricted" };
      const silent = spawnSync(installer, ["--updated", "/S"], { env, timeout: 120_000 });
      expect(silent.status).toBe(2);
      expect(String(silent.stderr)).toContain(STOPPED);
      expect(readFileSync(copy.marker, "utf8")).toBe("old");
      expect(mainWindowTitle(copy.pid)).toBe("Clawtrate");
      expect(mainWindowTitle(original)).toBe("Clawtrate");

      const manual = recordExit(spawn(installer, ["--updated", "/currentuser"], { env }));
      try {
        await once(manual, "spawn");
        retryDialog(manual, true);
        // The copy still runs, so the installer asks again and has closed nothing.
        retryDialog(manual, false);
        expect(mainWindowTitle(copy.pid)).toBe("Clawtrate");
        expect(readFileSync(copy.marker, "utf8")).toBe("old");
        expect(askToClose(copy.pid)).toBeNull();
        expect(await exitedWithin(copy.app, 15_000)).toBe(true);
        retryDialog(manual, true);
        expect(await exitedWithin(manual, 120_000)).toBe(true);
        expect(manual.exitCode).toBe(0);
      } finally {
        await stop(manual);
      }
      updated(copy);
    });
  });

  test("#4970: a silent update that can't remove the old version ends by itself, keeps it and opens it again", async () => {
    await withRunningCopy("Clawtrate file test", "", async (copy) => {
      expect(askToClose(copy.pid)).toBeNull();
      expect(await exitedWithin(copy.app, 15_000)).toBe(true);
      // The installer starts the app as Windows' own shell does, without this check's sandbox. So
      // a stand-in takes its place, which only says that it was opened.
      const opened = join(root, "opened.txt");
      standIn(packagedExecutable(copy.dir));
      const files = ["Clawtrate.exe", "chrome_100_percent.pak", "resources/app.asar"];
      const read = () => files.map((file) => readFileSync(join(copy.dir, file)));
      const before = read();
      const kept = () => {
        expect(readFileSync(copy.marker, "utf8")).toBe("old");
        expect(read().map((bytes, at) => bytes.equals(before[at]!))).toEqual(files.map(() => true));
      };

      const holder = holdFile(join(copy.dir, "chrome_100_percent.pak"));
      try {
        await once(holder.stdout!, "data");
        const update = spawnSync(installer, ["--updated", "/S", "--force-run"], {
          timeout: 180_000,
        });
        expect(update.status).toBe(2);
        expect(String(update.stderr)).toContain(NOT_REMOVED);
      } finally {
        await stop(holder);
      }
      kept();
      await expect.poll(() => existsSync(opened), { timeout: 30_000 }).toBe(true);

      // An old uninstaller that is there but doesn't start, as a company's policy can have it.
      const uninstaller = join(copy.dir, "Uninstall Clawtrate.exe");
      const good = readFileSync(uninstaller);
      writeFileSync(uninstaller, "not a program");
      try {
        const update = spawnSync(installer, ["--updated", "/S"], { timeout: 180_000 });
        expect(update.status).toBe(2);
        expect(String(update.stderr)).toContain(NOT_REMOVED);
        kept();
      } finally {
        writeFileSync(uninstaller, good);
      }
    });
  });

  /** Puts a program at `file` that writes opened.txt beside its folder and ends. */
  function standIn(file: string) {
    rmSync(file);
    const source =
      'public static class StandIn { public static void Main() { System.IO.File.WriteAllText(System.IO.Path.Combine(System.AppDomain.CurrentDomain.BaseDirectory, "..", "opened.txt"), "opened"); } }';
    const make = `$ErrorActionPreference = 'Stop'; Add-Type -OutputAssembly $env:STAND_IN -OutputType ConsoleApplication -TypeDefinition $env:STAND_IN_SOURCE`;
    execFileSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", make], {
      env: { ...process.env, STAND_IN: file, STAND_IN_SOURCE: source },
      timeout: 60_000,
    });
  }

  type Copy = { dir: string; marker: string; app: ChildProcess; pid: number };

  /** The new version took the old one's place, and the job's first copy never closed. */
  function updated({ dir, marker }: Copy) {
    expect(readFileSync(marker, "utf8")).not.toBe("old");
    expect(existsSync(packagedExecutable(dir))).toBe(true);
    expect(existsSync(join(dir, "resources/app.asar"))).toBe(true);
    expect(mainWindowTitle(original)).toBe("Clawtrate");
  }

  /** Installs a second copy in `folder`, starts it, and uninstalls it after `check`. */
  async function withRunningCopy(
    folder: string,
    ending: string,
    check: (copy: Copy) => Promise<void>,
  ) {
    test.setTimeout(420_000);
    const dir = join(root, folder);
    const uninstaller = join(dir, "Uninstall Clawtrate.exe");
    // One of the installed files, changed: the new version brings its own.
    const marker = join(dir, "LICENSE.electron.txt");
    const profile = mkdtempSync(join(root, "profile-"));
    const sandbox = writeSandbox({ instance: "e2e-installer", parent: profile });
    const place = launchPlace(profile);
    const log = join(profile, "app.log");
    let app: ChildProcess | undefined;
    try {
      // NSIS takes /D last, without quotes even when the folder contains a space.
      const installed = spawnSync(installer, ["/S", "/currentuser", `/D=${dir}${ending}`], {
        windowsVerbatimArguments: true,
        timeout: 120_000,
      });
      expect(installed.status, String(installed.stderr)).toBe(0);
      expect(existsSync(uninstaller)).toBe(true);
      expect(existsSync(marker)).toBe(true);
      writeFileSync(marker, "old");
      const output = openSync(log, "w");
      app = recordExit(
        spawn(packagedExecutable(dir), launchArgs(sandbox.appData, sandbox.file, CHECKOUT), {
          cwd: place.cwd,
          env: place.env,
          stdio: ["ignore", output, output],
        }),
      );
      closeSync(output);
      await once(app, "spawn");
      const port = await debuggingPort(sandbox.appData, app);
      const pid = app.pid!;
      try {
        await expect.poll(() => mainWindowTitle(pid), { timeout: 30_000 }).toBe("Clawtrate");
      } catch (error) {
        throw new Error(await describe(app, port, log), { cause: error });
      }
      expect(mainWindowTitle(original)).toBe("Clawtrate");
      await check({ dir, marker, app, pid });
    } finally {
      if (app) await stop(app);
      if (existsSync(uninstaller)) {
        const result = spawnSync(uninstaller, ["/S", "/currentuser"], { timeout: 120_000 });
        expect(result.status).toBe(0);
        const key = `HKCU\\Software\\${guid}`;
        await expect
          .poll(() => spawnSync("reg", ["query", key, "/reg:64"]).status, { timeout: 60_000 })
          .toBe(1);
        expect(existsSync(dir)).toBe(false);
      }
      expect(mainWindowTitle(original)).toBe("Clawtrate");
    }
  }
}

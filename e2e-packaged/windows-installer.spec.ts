// The windows-package job already has a running installation and checks its uninstall afterwards.
// Give this installer its own registration, link scheme and cache. It never creates shortcuts.
import { expect, test } from "@playwright/test";
import { execFileSync, spawn, spawnSync, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { join, normalize } from "node:path";
import { builderConfig } from "../apps/desktop/packaging/config.ts";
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
  await builder.build({
    projectDir: project,
    prepackaged: join(desktop, "dist/win-unpacked"),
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

/** Select Retry only on the Retry/Cancel dialog of this installer. */
function retry(installer: ChildProcess) {
  expect(installer.exitCode).toBeNull();
  execFileSync(
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
$ae = [Windows.Automation.AutomationElement]
$owner = New-Object Windows.Automation.PropertyCondition($ae::ProcessIdProperty, [int]${installer.pid})
$children = [Windows.Automation.TreeScope]::Children
$all = [Windows.Automation.TreeScope]::Descendants
$retry = New-Object Windows.Automation.PropertyCondition($ae::AutomationIdProperty, '4')
$cancel = New-Object Windows.Automation.PropertyCondition($ae::AutomationIdProperty, '2')
$until = [DateTime]::UtcNow.AddSeconds(30)
do {
  foreach ($window in $ae::RootElement.FindAll($children, $owner)) {
    $button = $window.FindFirst($all, $retry)
    if ($button -and $window.FindFirst($all, $cancel)) {
      $button.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke()
      exit 0
    }
  }
  Start-Sleep -Milliseconds 100
} while ([DateTime]::UtcNow -lt $until)
throw 'The installer did not offer Retry and Cancel'
`,
    ],
    { timeout: 45_000 },
  );
}

async function stop(child: ChildProcess) {
  if (child.pid && child.exitCode === null && child.signalCode === null) {
    child.kill();
    expect(await exitedWithin(child, 15_000)).toBe(true);
  }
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

  test("#4970: updating in a folder with all five apostrophes closes only that copy", async () => {
    await checkUpdate("Clawtrate '‘’‚‛ $`[ test", false);
  });

  test("#4970: without PowerShell a silent update stops and Retry waits for a quit", async () => {
    await checkUpdate("Clawtrate $`[ test", true);
  });

  async function checkUpdate(folder: string, blocked: boolean) {
    test.setTimeout(300_000);
    const dir = join(root, folder);
    const uninstaller = join(dir, "Uninstall Clawtrate.exe");
    const marker = join(dir, "old-install.txt");
    const profile = mkdtempSync(join(root, "profile-"));
    const sandbox = writeSandbox({ instance: "e2e-installer", parent: profile });
    const place = launchPlace(profile);
    let app: ChildProcess | undefined;
    try {
      // NSIS takes /D last, without quotes even when the folder contains a space.
      const installed = spawnSync(installer, ["/S", "/currentuser", `/D=${dir}`], {
        windowsVerbatimArguments: true,
        timeout: 120_000,
      });
      expect(installed.status).toBe(0);
      expect(existsSync(uninstaller)).toBe(true);
      writeFileSync(marker, "old");
      app = recordExit(
        spawn(packagedExecutable(dir), launchArgs(sandbox.appData, sandbox.file, CHECKOUT), {
          cwd: place.cwd,
          env: place.env,
          stdio: "ignore",
        }),
      );
      await once(app, "spawn");
      await debuggingPort(sandbox.appData, app);
      const pid = app.pid!;
      await expect.poll(() => mainWindowTitle(pid), { timeout: 30_000 }).toBe("Clawtrate");
      expect(mainWindowTitle(original)).toBe("Clawtrate");

      const env = blocked
        ? { ...process.env, PSExecutionPolicyPreference: "Restricted" }
        : process.env;
      const update = spawnSync(installer, ["--updated", "/S"], { env, timeout: 120_000 });
      expect(update.status).toBe(blocked ? 2 : 0);
      if (blocked) {
        expect(readFileSync(marker, "utf8")).toBe("old");
        expect(mainWindowTitle(pid)).toBe("Clawtrate");
        expect(mainWindowTitle(original)).toBe("Clawtrate");
        const manual = recordExit(spawn(installer, ["--updated", "/currentuser"], { env }));
        try {
          await once(manual, "spawn");
          retry(manual);
          expect(mainWindowTitle(pid)).toBe("Clawtrate");
          expect(askToClose(pid)).toBeNull();
          expect(await exitedWithin(app, 15_000)).toBe(true);
          retry(manual);
          expect(await exitedWithin(manual, 120_000)).toBe(true);
          expect(manual.exitCode).toBe(0);
        } finally {
          await stop(manual);
        }
      }
      expect(await exitedWithin(app, 15_000)).toBe(true);
      expect(existsSync(marker)).toBe(false);
      expect(existsSync(packagedExecutable(dir))).toBe(true);
      expect(existsSync(join(dir, "resources/app.asar"))).toBe(true);
      expect(mainWindowTitle(original)).toBe("Clawtrate");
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

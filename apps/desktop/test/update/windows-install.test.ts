// The Windows installer's handoff, with the PowerShell helper replaced: what it is given and how
// its answer becomes the restart's outcome. The helper's install guard runs on Windows in
// windows-install-guard.test.ts, and the whole update in the upgrade trial.

import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, win32 } from "node:path";
import { expect, it, vi } from "vitest";
import { APP_ID, builderConfig } from "../../packaging/config.ts";
import type { VerifiedArtifact } from "../../src/main/update/install.ts";
import {
  WINDOWS_INSTALLER_ARGUMENTS,
  windowsInstaller,
  type RunScript,
} from "../../src/main/windows-install.ts";

const file: VerifiedArtifact = {
  offerId: "nightly-1",
  track: "nightly",
  version: "0.3.0",
  path: "C:\\Users\\Example\\AppData\\Roaming\\Clawtrate\\updates\\nightly-1\\Clawtrate-0.3.0-win-x64.exe",
  identity: "1.2.3",
  sha512: "A".repeat(86) + "==",
  size: 1234,
};

function runner(stdout: string) {
  return vi.fn<RunScript>(async () => ({ stdout }));
}

it("#4005: the Windows installer starts the verified file with the update arguments", async () => {
  const run = runner("started\r\n");
  const installer = windowsInstaller(run);
  expect(installer.unavailable).toBeNull();
  expect(installer.completesOnQuit).toBeUndefined();
  expect(await installer.inspect(file)).toBeNull();
  const signal = new AbortController().signal;
  expect(await installer.launch(file, signal, () => {})).toBeNull();
  expect(run).toHaveBeenCalledTimes(1);
  const [script, values, , passed] = run.mock.calls[0]!;
  expect(values).toEqual({
    CLAWTRATE_UPDATE_FILE: file.path,
    CLAWTRATE_UPDATE_SIZE: "1234",
    CLAWTRATE_UPDATE_IDENTITY: "1.2.3",
    CLAWTRATE_UPDATE_SHA512: file.sha512,
    CLAWTRATE_UPDATE_ARGUMENTS: "--updated /S --force-run",
    CLAWTRATE_UPDATE_KEY: expect.any(String),
    CLAWTRATE_UPDATE_APP: win32.dirname(process.execPath),
  });
  expect(WINDOWS_INSTALLER_ARGUMENTS).toEqual(["--updated", "/S", "--force-run"]);
  expect(passed).toBe(signal);
  // The helper holds the file shared for reading only while it checks the bytes and starts it.
  expect(script).toContain("CreateFileW(path, 0x80000000, 1,");
  expect(script).toContain("SHA512.Create()");
  expect(script.indexOf("ComputeHash")).toBeLessThan(script.indexOf("Process.Start"));
});

it("#308: the update helper checks an installer's bytes and reads no publisher signature", async () => {
  const run = runner("started");
  const installer = windowsInstaller(run);
  expect(await installer.inspect(file)).toBeNull();
  expect(await installer.launch(file, new AbortController().signal, () => {})).toBeNull();
  const [script] = run.mock.calls[0]!;
  // The size and SHA-512 the signed feed named decide, so a signature the installer carries is
  // neither needed nor refused.
  expect(script).toContain("SHA512.Create()");
  expect(script).not.toMatch(/Authenticode|WinVerifyTrust|wintrust|X509|signtool/i);
});

it.each([
  ["changed", "artifact-changed"],
  ["failed", "installer-failed"],
  ["", "installer-failed"],
] as const)(
  "#4005: the Windows installer reports %j from its helper as %s",
  async (answer, outcome) => {
    const installer = windowsInstaller(runner(answer));
    expect(await installer.launch(file, new AbortController().signal, () => {})).toBe(outcome);
  },
);

it("#4005: the Windows installer starts nothing that is not an installer or after shutdown", async () => {
  const run = runner("started");
  const installer = windowsInstaller(run);
  const zip = { ...file, path: file.path.replace(/\.exe$/, ".zip") };
  expect(await installer.inspect(zip)).toBe("no-installer-path");
  expect(await installer.launch(zip, new AbortController().signal, () => {})).toBe(
    "no-installer-path",
  );
  expect(await installer.launch(file, AbortSignal.abort(), () => {})).toBe("installer-failed");
  expect(run).not.toHaveBeenCalled();
});

// The pinned packager, as packaging.test.ts loads it. Nothing is built or run.
const builder = createRequire(join(import.meta.dirname, "../../package.json")).resolve(
  "electron-builder",
);
const builderLib = join(createRequire(builder).resolve("app-builder-lib/package.json"), "..");
const nsis = (name: string) => readFileSync(join(builderLib, "templates", "nsis", name), "utf8");

/** Where a per-user install made by the default choice runs from. */
const perUser = "C:\\Users\\Example\\AppData\\Local\\Programs\\Clawtrate\\Clawtrate.exe";

it("#309: the pinned installer picks its destination from its own key, elevating for a per-machine one", () => {
  // Each line the guard relies on, in app-builder-lib 26.18.1's templates.
  expect(nsis("multiUser.nsh")).toContain(
    '!define /ifndef INSTALL_REGISTRY_KEY "Software\\${APP_GUID}"',
  );
  expect(nsis("multiUser.nsh")).toMatch(
    /ReadRegStr \$perUserInstallationFolder HKCU "\$\{INSTALL_REGISTRY_KEY\}" InstallLocation\s+\$\{if\} \$perUserInstallationFolder != ""\s+StrCpy \$INSTDIR \$perUserInstallationFolder/,
  );
  expect(nsis("assistedInstaller.nsh")).toMatch(
    /ReadRegStr \$perMachineInstallationFolder HKLM "\$\{INSTALL_REGISTRY_KEY\}" InstallLocation\s+\$\{if\} \$perMachineInstallationFolder != ""\s+StrCpy \$hasPerMachineInstallation "1"/,
  );
  expect(nsis("installer.nsi")).toMatch(
    /\$\{if\} \$hasPerMachineInstallation == "1".*\s+\$\{andIf\} \$\{Silent\}\s+\$\{ifNot\} \$\{UAC_IsAdmin\}\s+ShowWindow \$HWNDPARENT \$\{SW_HIDE\}\s+!insertmacro UAC_RunElevated/,
  );
  // Both keys are read in the 64-bit view, as the helper reads them.
  expect(nsis("common.nsh")).toMatch(/!ifdef APP_64\s+\$\{If\} \$\{RunningX64\}\s+SetRegView 64/);
  const config = builderConfig({}, "45.3.2");
  expect(config.nsis).toMatchObject({ oneClick: false, perMachine: false });
  expect(config.nsis).not.toHaveProperty("guid");
  expect(config.win?.target).toEqual([{ target: "nsis", arch: ["x64"] }]);
  // The key comes from the app id alone: no Windows app id of its own, and the include defines no key.
  expect(config.win).not.toHaveProperty("appId");
  expect(config.nsis).toMatchObject({ include: "packaging/installer.nsh" });
  expect(
    readFileSync(join(import.meta.dirname, "../../packaging/installer.nsh"), "utf8"),
  ).not.toMatch(/!define\b[^\n]*\b(?:INSTALL_REGISTRY_KEY|APP_GUID)\b/);
});

it("#309: the pinned installer finds the app to close by a prefix of its folder, in single quotes", () => {
  // What the guard's spelling and quote checks stand on, in app-builder-lib 26.18.1. The guard's
  // Windows test runs the same check against two stand-ins started by each spelling.
  const nsh = nsis("include/allowOnlyOneInstallerInstance.nsh");
  const filter = "? {$$_.Path -and $$_.Path.StartsWith('$INSTDIR', 'CurrentCultureIgnoreCase')}";
  expect(nsh).toContain(
    'StrCpy $PowerShellPath "$SYSDIR\\WindowsPowerShell\\v1.0\\powershell.exe"',
  );
  expect(nsh).toContain(
    `nsExec::Exec \`"$PowerShellPath" -NoProfile -NonInteractive -C "if ((Get-CimInstance -ClassName Win32_Process | ${filter}).Count -gt 0) { exit 0 } else { exit 1 }"\``,
  );
  expect(nsh).toContain(`Get-CimInstance -ClassName Win32_Process | ${filter} | % { Stop-Process`);
});

it("#309: the helper reads the key the pinned installer registers, for the folder the app runs from", async () => {
  const target = readFileSync(join(builderLib, "out", "targets", "nsis", "NsisTarget.js"), "utf8");
  expect(target).toContain(
    "const guid = options.guid || builder_util_runtime_1.UUID.v5(appInfo.id, ELECTRON_BUILDER_NS_UUID);",
  );
  const namespace =
    /const ELECTRON_BUILDER_NS_UUID = builder_util_runtime_1\.UUID\.parse\("([0-9a-f-]{36})"\);/.exec(
      target,
    )?.[1];
  const { UUID } = createRequire(join(builderLib, "package.json"))("builder-util-runtime") as {
    UUID: { v5(name: string, namespace: unknown): string; parse(text: string): unknown };
  };
  expect(builderConfig({}, "45.3.2").appId).toBe(APP_ID);
  const guid = UUID.v5(APP_ID, UUID.parse(namespace!));

  // A custom folder with spaces and symbols goes to the helper as a value, never into the script.
  const custom = "D:\\Program Files (x86)\\Tools & Apps\\Claw+trate #1 $x 'q'\\Clawtrate.exe";
  const scripts: string[] = [];
  for (const app of [perUser, custom]) {
    const run = runner("started");
    expect(
      await windowsInstaller(run, app).launch(file, new AbortController().signal, () => {}),
    ).toBeNull();
    const [script, values] = run.mock.calls[0]!;
    expect(values.CLAWTRATE_UPDATE_KEY).toBe(`Software\\${guid}`);
    expect(values.CLAWTRATE_UPDATE_APP).toBe(win32.dirname(app));
    scripts.push(script);
  }
  expect(win32.dirname(custom)).toBe("D:\\Program Files (x86)\\Tools & Apps\\Claw+trate #1 $x 'q'");
  expect(scripts[1]).toBe(scripts[0]);
  expect(scripts[0]).not.toContain("Tools & Apps");
  expect(scripts[0]).toContain("$env:CLAWTRATE_UPDATE_KEY, $env:CLAWTRATE_UPDATE_APP)");
});

it("#309: the helper checks the registration last, with the bytes held, before it starts anything", async () => {
  const run = runner("started");
  await windowsInstaller(run, perUser).launch(file, new AbortController().signal, () => {});
  const [script] = run.mock.calls[0]!;
  const guard = script.indexOf(
    "var refused = Refusal(machine, user, key, app);\n          if (refused != null) return refused;",
  );
  expect(guard).toBeGreaterThan(script.indexOf("ComputeHash"));
  expect(guard).toBeLessThan(script.indexOf("Process.Start"));
  // The guard gets the computer's two hives in the installer's view. What it decides from them
  // runs on Windows against hives of the test's own in windows-install-guard.test.ts.
  expect(script).toContain(
    "using (var machine = RegistryKey.OpenBaseKey(RegistryHive.LocalMachine, RegistryView.Registry64))",
  );
  expect(script).toContain(
    "using (var user = RegistryKey.OpenBaseKey(RegistryHive.CurrentUser, RegistryView.Registry64))",
  );
  // Those are the only hives it opens, and it is handed them in that order.
  expect(script.match(/RegistryHive\.|RegistryView\.|Refusal\(/g)).toEqual([
    "Refusal(",
    "RegistryHive.",
    "RegistryView.",
    "RegistryHive.",
    "RegistryView.",
    "Refusal(",
  ]);
  expect(script).toContain(
    "public static string Refusal(RegistryKey machine, RegistryKey user, string key, string app)",
  );
});

it("#309: a copy the installer wouldn't update in place is refused before anything starts or quits", async () => {
  const run = runner("elsewhere\r\n");
  const handed = vi.fn();
  const installer = windowsInstaller(run, perUser);
  // Nothing about the destination is known at inspection, so a registration that changes after it
  // is still refused at the launch.
  expect(await installer.inspect(file)).toBeNull();
  expect(run).not.toHaveBeenCalled();
  expect(await installer.launch(file, new AbortController().signal, handed)).toBe(
    "no-installer-path",
  );
  expect(run).toHaveBeenCalledTimes(1);
  expect(handed).not.toHaveBeenCalled();
  expect(installer.completesOnQuit).toBeUndefined();
});

it.each([
  ["elsewhere", "no-installer-path"],
  ["quoted", "windows-folder-quote"],
  ["started", null],
  ["Elsewhere", "installer-failed"],
  ["elsewhere started", "installer-failed"],
  ["started\nelsewhere", "installer-failed"],
] as const)(
  "#309: the Windows installer reports %j from its helper as %s",
  async (answer, outcome) => {
    const installer = windowsInstaller(runner(answer), perUser);
    expect(await installer.launch(file, new AbortController().signal, () => {})).toBe(outcome);
    // Only the folder's quote holds for as long as this copy runs.
    expect(installer.unavailable).toBe(answer === "quoted" ? outcome : null);
  },
);

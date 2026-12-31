// The Windows installer's handoff, with the PowerShell helper replaced: what it is given and how
// its answer becomes the restart's outcome. The helper's install guard runs on Windows in
// windows-install-guard.test.ts, and the whole update in the upgrade trial.

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, win32 } from "node:path";
import { expect, it, vi } from "vitest";
import { APP_ID, builderConfig } from "../../packaging/config.ts";
import { WINDOWS_INSTALL_KEY } from "../../src/main/update/build-info.ts";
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

const include = () =>
  readFileSync(join(import.meta.dirname, "../../packaging/installer.nsh"), "utf8");
/** The body of an NSIS macro. */
const macro = (text: string, name: string) =>
  new RegExp(`^!macro ${name}\\b[^\\n]*\\n([\\s\\S]*?)^!macroend`, "m").exec(text)?.[1];

it("#4998: the installer keeps electron-builder's prompt and retries for a known running copy", () => {
  const template = nsis("include/allowOnlyOneInstallerInstance.nsh");
  // installer.nsh copies from app-builder-lib 26.18.1's template. When it changes, copy again.
  expect(createHash("sha256").update(template).digest("hex")).toBe(
    "23af250b7a6d29890b1b51432f8c718d5c2e1bdfce412cfaf97f5c1a72f7f74b",
  );
  expect(macro(template, "CHECK_APP_RUNNING")).toMatch(
    /StrCpy \$PowerShellPath "\$SYSDIR\\WindowsPowerShell\\v1\.0\\powershell\.exe"\s+!ifmacrodef customCheckAppRunning\s+!insertmacro customCheckAppRunning\s+!else\s+!insertmacro IS_POWERSHELL_AVAILABLE\s+!insertmacro _CHECK_APP_RUNNING\s+!endif/,
  );
  // The template's close sequence, with this file's steps, and a reason after the last failed retry.
  const copied = macro(template, "_CHECK_APP_RUNNING")!
    .replaceAll("!insertmacro FIND_PROCESS ", "!insertmacro CLAWTRATE_FIND_PROCESS ")
    .replaceAll("!insertmacro KILL_PROCESS ", "!insertmacro CLAWTRATE_KILL_PROCESS ")
    .replace("IDRETRY loop\n          Quit", "IDRETRY loop\n          Goto clawtrateCancel");
  expect(macro(include(), "customCheckAppRunning")).toContain(copied);
});

it("#4970: the installer looks for a running copy only when Windows says its program is in use", () => {
  const nsh = include();
  // Opened for writing, shared with everyone, and only if it is there: never created or changed.
  expect(macro(nsh, "CLAWTRATE_IN_USE")).toBe(
    `  StrCpy $0 "$INSTDIR\\\${APP_EXECUTABLE_FILENAME}"
  System::Call 'kernel32::CreateFileW(w r0, i 0x40000000, i 7, p 0, i 3, i 0, p 0) p.r1 ?e'
  Pop $2
  StrCpy \${_RETURN} 1
  \${if} $1 <> -1
    System::Call 'kernel32::CloseHandle(p r1)'
    StrCpy \${_RETURN} 0
  \${elseif} $2 == 2
  \${orIf} $2 == 3
    StrCpy \${_RETURN} 0
  \${elseif} $2 == 5
    StrCpy \${_RETURN} 2
  \${endIf}
`,
  );
  // An update gives the app that started it time to close by itself.
  expect(macro(nsh, "customCheckAppRunning")).toMatch(
    /\n {2}\$\{if\} \$\{isUpdated\}\s+; The app's own quit can take twelve seconds\.\s+!insertmacro CLAWTRATE_WAIT_CLOSED 30 \$R0\s+\$\{else\}\s+!insertmacro CLAWTRATE_IN_USE \$R0\s+\$\{endIf\}\s+StrCmp \$R0 0 clawtrateClosed\n/,
  );
});

it("#4970: the installer's PowerShell, and the old uninstaller's, finds its own modules when PowerShell 7 started the update", () => {
  // Before the check can end early: the old version's uninstaller gets the same environment.
  expect(macro(include(), "customCheckAppRunning")).toMatch(
    /^(?:(?!StrCmp|Goto|CLAWTRATE_)[\s\S])*SetEnvironmentVariable\(t "PSModulePath", p 0\)'\n[\s\S]*!insertmacro CLAWTRATE_FIND_PROCESS /,
  );
});

it("#4970: an installer that can't tell asks for a manual quit, and a silent one says why and stops before any file changes", () => {
  const nsh = include();
  const check = macro(nsh, "customCheckAppRunning")!;
  // A failed or stuck search never means that nothing runs, and nothing is ended by name alone.
  expect(macro(nsh, "CLAWTRATE_POWERSHELL")).toContain("nsExec::Exec /TIMEOUT=60000 ");
  expect(macro(nsh, "CLAWTRATE_FIND_PROCESS")).toMatch(
    /\$\{if\} \$\{_RETURN\} == 3\s+StrCpy \$\{_RETURN\} 1\s+\$\{elseif\} \$\{_RETURN\} == 0\s+StrCpy \$clawtrateSeen 1\s+\$\{elseif\} \$\{_RETURN\} == 4\s+Goto clawtrateAsk\s+\$\{else\}\s+Goto clawtrateUnknown/,
  );
  expect(macro(nsh, "CLAWTRATE_KILL_PROCESS")).toContain("StrCmp $R0 0 +2\n    Goto clawtrateAsk");
  expect(nsh).not.toMatch(/!insertmacro (?:FIND|KILL)_PROCESS|taskkill|tasklist/i);
  // Nor does the template's own look for PowerShell run, which has no time limit.
  expect(nsh).not.toContain("IS_POWERSHELL_AVAILABLE");
  for (const line of nsh.split("\n").filter((l) => l.includes("nsExec::")))
    expect(line).toContain("nsExec::Exec /TIMEOUT=60000 ");
  // Once the search finds nothing, a program still in use asks too. Retry waits for the quit.
  expect(check).toMatch(
    /\n {2}!insertmacro CLAWTRATE_WAIT_CLOSED 10 \$R0\s+StrCmp \$R0 1 clawtrateAsk clawtrateClosed\n[\s\S]*\n {2}clawtrateAsk:\s+MessageBox MB_RETRYCANCEL\|MB_ICONEXCLAMATION "\$\(appCannotBeClosed\)" \/SD IDCANCEL IDRETRY clawtrateRetry\s+clawtrateCancel:\s+!insertmacro CLAWTRATE_STOP "Clawtrate may still be open, so nothing was changed\. Quit Clawtrate, then try again\."\s+clawtrateRetry:\s+!insertmacro CLAWTRATE_WAIT_CLOSED 10 \$R0\s+StrCmp \$R0 1 clawtrateAsk\s+StrCmp \$R0 2 clawtrateSearch\s+clawtrateClosed:\n$/,
  );
  // Without the right to write the program, its answer says nothing: the search decides.
  expect(macro(nsh, "CLAWTRATE_IN_USE")).toMatch(/\$2 == 5\s+StrCpy \$\{_RETURN\} 2\n/);
  expect(check).toMatch(
    /StrCmp \$R0 0 clawtrateClosed\n[\s\S]*\n {2}clawtrateSearch:\n[\s\S]*!insertmacro CLAWTRATE_FIND_PROCESS /,
  );
  expect(macro(nsh, "CLAWTRATE_STOP")).toMatch(
    /\$\{if\} \$\{Silent\}\s+System::Call 'kernel32::GetStdHandle\(i -12\) p\.r0'\s+FileWrite \$0 "\$\{_WHY\}[\s\S]*\n {2}SetErrorLevel 2\s+Quit\n$/,
  );
  expect(nsis("installSection.nsh")).toMatch(
    /!insertmacro CHECK_APP_RUNNING[\s\S]*!insertmacro uninstallOldVersion SHELL_CONTEXT[\s\S]*!insertmacro installApplicationFiles/,
  );
});

it("#4970: only a silent uninstall for every user, without an administrator, leaves an unknown answer to the uninstaller Windows starts next", () => {
  const block =
    /\n {2}clawtrateUnknown:\n {2}!ifdef BUILD_UNINSTALLER\n([\s\S]*?) {2}!endif\n {2}clawtrateAsk:/.exec(
      macro(include(), "customCheckAppRunning")!,
    )![1]!;
  // What each line of the one question before the way on asks, all of them joined by "and".
  const [, question] = /((?:^ {4}\$\{\w+\} .*\n)+) {6}Goto clawtrateClosed\n/m.exec(block)!;
  const facts = {
    '${if} $clawtrateSeen == ""': "no search found the copy running",
    "${andIf} ${Silent}": "silent",
    "${andIfNot} ${UAC_IsAdmin}": "not an administrator",
    "${andIf} $R0 == 2": "the file denied",
    "${andIf} $R1 == $INSTDIR": "registered for every user",
    '${andIf} $R2 == ""': "this uninstall is for every user",
  };
  const asked = question!
    .trimEnd()
    .split("\n")
    .map((line) => line.trim());
  const goesOn = (missing?: string) =>
    asked.every((line) => {
      expect(Object.keys(facts)).toContain(line);
      return facts[line as keyof typeof facts] !== missing;
    });
  expect(goesOn()).toBe(true);
  for (const fact of Object.values(facts)) expect(goesOn(fact), `without: ${fact}`).toBe(false);
  // What those registers hold.
  expect(block).toMatch(
    /!insertmacro CLAWTRATE_IN_USE \$R0\s+ReadRegStr \$R1 HKLM "\$\{INSTALL_REGISTRY_KEY\}" InstallLocation\n/,
  );
  expect(block).toMatch(
    /ReadRegStr \$R2 HKCU "\$\{INSTALL_REGISTRY_KEY\}" InstallLocation\s+\$\{if\} \$\{isForAllUsers\}\s+StrCpy \$R2 ""\s+\$\{endIf\}\s+\$\{if\} \$\{isForCurrentUser\}\s+StrCpy \$R2 "\/currentuser"\s+\$\{endIf\}/,
  );
  // The template then asks for an administrator and ends this run whatever the answer, before
  // anything is removed. The run with those rights is silent too, and looks first.
  expect(nsis("multiUser.nsh")).toMatch(
    /!ifdef BUILD_UNINSTALLER\s+\$\{IfNot\} \$\{UAC_IsAdmin\}\s+ShowWindow \$HWNDPARENT \$\{SW_HIDE\}\s+!insertmacro UAC_RunElevated\s+Quit\s+\$\{endif\}/,
  );
  expect(nsis("uninstaller.nsh")).toMatch(
    /Function un\.onInit[\s\S]*\$\{If\} \$\{Silent\}\s+call un\.checkAppRunning[\s\S]*!insertmacro initMultiUser[\s\S]*Section "un\./,
  );
});

it("#4970: a silent update that can't remove the old version ends instead of waiting for an answer", () => {
  const template = nsis("include/installUtil.nsh");
  // The template's own message has no silent answer. These hooks run in its place.
  expect(template).toMatch(
    /!ifmacrodef customUnInstallCheck\s+!insertmacro customUnInstallCheck\s+Return[\s\S]*!ifmacrodef customUnInstallCheckCurrentUser\s+!insertmacro customUnInstallCheckCurrentUser\s+Return/,
  );
  expect(template).toContain('MessageBox MB_OK|MB_ICONEXCLAMATION "$(uninstallFailed): $R0"\n');
  const nsh = include();
  for (const [hook, root] of [
    ["customUnInstallCheck", "SHELL_CONTEXT"],
    ["customUnInstallCheckCurrentUser", "HKCU"],
  ] as const)
    expect(macro(nsh, hook)).toBe(`  !insertmacro CLAWTRATE_UNINSTALL_RESULT ${root}\n`);
  expect(macro(nsh, "CLAWTRATE_UNINSTALL_RESULT")).toMatch(
    /\n {2}\$\{if\} \$R0 != 0\s+MessageBox MB_OK\|MB_ICONEXCLAMATION "\$\(uninstallFailed\): \$R0" \/SD IDOK\s+!insertmacro CLAWTRATE_STOP "The old version of Clawtrate couldn't be removed/,
  );
  // No message of this file waits in a silent run.
  for (const line of nsh.split("\n").filter((l) => /^\s*MessageBox/.test(l)))
    expect(line).toContain(" /SD ");
});

it("#4970: an old uninstaller that is there but doesn't start stops the install, and a missing one doesn't", () => {
  // The template sets the error flag for both, and goes on.
  expect(nsis("include/installUtil.nsh")).toMatch(/DoesNotExist:\s+SetErrors\s+FunctionEnd/);
  expect(macro(include(), "CLAWTRATE_UNINSTALL_RESULT")).toMatch(
    /^ {2}\$\{if\} \$\{Errors\}\s+StrCpy \$R0 0\s+ReadRegStr \$R1 \$\{_ROOT\} "\$\{UNINSTALL_REGISTRY_KEY\}" UninstallString\s+!insertmacro GetInQuotes \$R1 "\$R1"\s+\$\{if\} \$R1 != ""\s+\$\{andIf\} \$\{FileExists\} "\$R1"\s+StrCpy \$R0 "\$R1"/,
  );
});

it("#4970: a stopped update opens the old version again only when nothing holds it and its main files are there", () => {
  expect(macro(include(), "CLAWTRATE_STOP")).toMatch(
    /!insertmacro CLAWTRATE_IN_USE \$R0\s+\$\{if\} \$\{isForceRun\}\s+\$\{andIf\} \$R0 == 0\s+\$\{andIf\} \$\{FileExists\} "\$INSTDIR\\\$\{APP_EXECUTABLE_FILENAME\}"\s+\$\{andIf\} \$\{FileExists\} "\$INSTDIR\\\$\{UNINSTALL_FILENAME\}"\s+\$\{andIf\} \$\{FileExists\} "\$INSTDIR\\resources\\app\.asar"\s+\$\{StdUtils\.ExecShellAsUser\}/,
  );
  // Only the app's own update asks for that, and it alone closed the app.
  expect(WINDOWS_INSTALLER_ARGUMENTS).toContain("--force-run");
});

it("#4970 #4998: the installer hands PowerShell its folder in a variable, so no name can change the command", () => {
  const nsh = include();
  const running = /^!define CLAWTRATE_RUNNING "(.*)"$/m.exec(nsh)![1]!;
  const shell = macro(nsh, "CLAWTRATE_POWERSHELL")!;
  // The folder goes from a register into the environment: the System plugin never parses it.
  expect(shell).toMatch(
    /StrCpy \$0 \$INSTDIR\s+System::Call 'kernel32::SetEnvironmentVariable\(t "CLAWTRATE_INSTALL_DIR", t r0\) i.r0'\s+\$\{if\} \$0 == 0\s+Pop \$0\s+Push 2\s+\$\{else\}\s+Pop \$0\s+nsExec::Exec \/TIMEOUT=60000 `"\$PowerShellPath" -NoProfile -NonInteractive -C "try \{ if \(\(Get-ExecutionPolicy -Scope Process\) -eq 'Restricted'\) \{ exit 2 \}; \$\{CLAWTRATE_RUNNING\}; \$\{COMMAND\} \} catch \{ exit 2 \}"`\s+System::Call 'kernel32::SetEnvironmentVariable\(t "CLAWTRATE_INSTALL_DIR", p 0\)'/,
  );
  const commands = [...nsh.matchAll(/!insertmacro CLAWTRATE_POWERSHELL "(.*)"/g)].map((m) => m[1]!);
  expect(commands).toEqual([
    "if ($$found.Count -gt 0) { exit 0 } else { exit 3 }",
    "$$found | % { if (-not $$_.HasExited) { Stop-Process -InputObject $$_ $0 -ErrorAction Stop } }",
  ]);
  // Apart from PowerShell's own path and the kill's -Force, no NSIS value reaches the command.
  const text = [running, ...commands].join(" ").replaceAll("$$", "");
  expect(new Set(text.match(/\$\w+/g))).toEqual(new Set(["$0"]));
  expect(macro(nsh, "CLAWTRATE_KILL_PROCESS")).toMatch(
    /StrCpy \$0 "-Force"\s+\$\{else\}\s+StrCpy \$0 ""/,
  );
  // The whole path and this account's SID, checked with the process held open. A process that ends
  // meanwhile is left out; one whose owner can't be read, or is another, fails the search. So does
  // a Clawtrate.exe of this account whose path can't be read.
  expect(running).toBe(
    "$$d = $$env:CLAWTRATE_INSTALL_DIR.TrimEnd('\\') + '\\Clawtrate.exe'; " +
      "$$me = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value; " +
      "$$found = @(Get-CimInstance Win32_Process -ErrorAction Stop | ? { " +
      "[string]::Equals($$_.ExecutablePath, $$d, 'OrdinalIgnoreCase') -or " +
      "(-not $$_.ExecutablePath -and $$_.Name -eq 'Clawtrate.exe') } | % { " +
      "$$i = $$_; $$p = Get-Process -Id $$i.ProcessId -ErrorAction SilentlyContinue; " +
      "if ($$p -and -not $$i.ExecutablePath) { " +
      "$$o = Invoke-CimMethod -InputObject $$i -MethodName GetOwnerSid -ErrorAction SilentlyContinue; " +
      "if ($$o.ReturnValue -eq 0 -and $$o.Sid -eq $$me -and -not $$p.HasExited) { throw } } " +
      "elseif ($$p) { try { if (-not $$p.Handle) { throw }; " +
      "$$c = Get-CimInstance -InputObject $$i -ErrorAction Stop; " +
      "if ([string]::Equals($$c.ExecutablePath, $$d, 'OrdinalIgnoreCase')) { " +
      "if (-not [string]::Equals($$c.ExecutablePath, $$d, 'Ordinal')) { exit 4 }; " +
      "$$o = Invoke-CimMethod -InputObject $$c -MethodName GetOwnerSid -ErrorAction Stop; " +
      "if ($$o.ReturnValue -ne 0 -or $$o.Sid -ne $$me) { throw }; $$p } " +
      "} catch { if (-not $$p.HasExited) { throw } } } })",
  );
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
  expect(WINDOWS_INSTALL_KEY).toBe(`Software\\${guid}`);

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

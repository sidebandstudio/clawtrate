// An agent's installer on Windows: the maker's own PowerShell script, fetched by `fetchInstaller`
// and saved by `prepareAttempt` with the mark a browser gives a download, then run by a fixed
// piece of Windows PowerShell (`holderCode`) in the attempt's folder. Nothing goes to a shell from
// the network, and nothing of the engine's environment goes to the installer.
//
// The holder, before it runs a byte of the installer:
// - refuses a session that isn't in full language mode: a policy limits it (`POLICY_REFUSED`);
// - refuses to run with administrator rights (`NOT_HELD`): the install is the person's own;
// - puts itself in a job that Windows closes when the holder ends, however it ends, ending every
//   process the installer started with it (`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`);
// - takes a mutex named for the agent and the person, which Windows frees when the holder ends,
//   a crash too; one held elsewhere ends it with `LOCK_BUSY`, having run nothing.
// Then it runs the saved file, so the PC's PowerShell policy decides whether it may run. A refusal
// ends it with `POLICY_REFUSED`. It never sets, asks for or works around that policy.
import { isDeepStrictEqual } from "node:util";
import { basename, dirname, win32 } from "node:path";
import type { ProgramLaunch } from "@clawtrate/agents";
import { ATTEMPT, LOCK_BUSY, type InstallerSpec } from "./install.ts";
import { windowsPlaces } from "./installers.ts";

/** The agents the engine installs on Windows, each from its maker's own Windows script. */
export const WINDOWS_INSTALLERS: Readonly<
  Record<"claude" | "codex", Pick<InstallerSpec, "url" | "hosts" | "env">>
> = {
  claude: {
    url: "https://claude.ai/install.ps1",
    hosts: ["claude.ai", "downloads.claude.ai"],
    env: {},
  },
  codex: {
    url: "https://chatgpt.com/codex/install.ps1",
    hosts: ["chatgpt.com", "releases.openai.com"],
    env: { CODEX_NON_INTERACTIVE: "1" },
  },
};

/** The saved installer's name in its attempt's folder. */
export const WINDOWS_SCRIPT = "install.ps1";
/** The mark a browser leaves on a file from the internet. Windows' policies read it. */
export const INTERNET_ZONE = "[ZoneTransfer]\r\nZoneId=3\r\n";
/** Windows refused the installer under the PC's PowerShell policy, or a policy limits the session. */
export const POLICY_REFUSED = 77;
/** The holder could not hold the install (no job, no mutex, or administrator rights): nothing ran. */
export const NOT_HELD = 78;

/** A path on a local drive, plain: no `..`, no stream, nothing PowerShell or a list would split. */
const plainDrivePath = (path: string): boolean =>
  /^[a-z]:\\[^;:"<>|?*]+$/iu.test(path) &&
  win32.normalize(path) === path &&
  ![...path].some((char) => char.charCodeAt(0) < 0x20);

/** What every Windows install runs with: its PowerShell and its fixed variables. */
export interface WindowsInstaller {
  readonly powershell: string;
  readonly env: Readonly<Record<string, string>>;
}

/**
 * The PowerShell and the fixed environment an install runs with on this PC; none where Windows'
 * own folder, the profile or the local application data is not a plain path on a drive, or
 * PowerShell can't be run. libuv gives a child the engine's own value of each logon variable that
 * its environment lacks, so every one of them is named here, the unused ones empty.
 */
export function windowsInstaller(
  env: Readonly<Record<string, string>>,
  home: string,
  canRun: (path: string) => boolean,
  arch: string = process.arch,
): WindowsInstaller | undefined {
  const { profile, local, system: root } = windowsPlaces(env, home);
  if (![root, profile, local].every(plainDrivePath)) return undefined;
  const system = win32.join(root, "System32");
  const shell = win32.join(system, "WindowsPowerShell", "v1.0");
  const powershell = win32.join(shell, "powershell.exe");
  if (!canRun(powershell)) return undefined;
  const temp = win32.join(local, "Temp");
  return {
    powershell,
    env: {
      SYSTEMROOT: root,
      WINDIR: root,
      SYSTEMDRIVE: root.slice(0, 2),
      USERPROFILE: profile,
      HOMEDRIVE: profile.slice(0, 2),
      HOMEPATH: profile.slice(2),
      USERNAME: "",
      USERDOMAIN: "",
      LOGONSERVER: "",
      APPDATA: win32.join(profile, "AppData", "Roaming"),
      LOCALAPPDATA: local,
      TEMP: temp,
      TMP: temp,
      PATH: `${system};${shell}`,
      PSModulePath: win32.join(shell, "Modules"),
      COMSPEC: win32.join(system, "cmd.exe"),
      // Codex's script runs only where this says Windows.
      OS: "Windows_NT",
      PROCESSOR_ARCHITECTURE: arch === "arm64" ? "ARM64" : "AMD64",
    },
  };
}

const kernel32 = (name: string, returns: string, takes: string) =>
  `$t.DefinePInvokeMethod('${name}','kernel32.dll','Public, Static, PinvokeImpl','Standard',${returns},[Type[]]@(${takes}),'Winapi','Unicode').SetImplementationFlags('PreserveSig')`;

/** The holder's code: fixed text with single quotes only, the same for every attempt of `agent`. */
export const holderCode = (agent: keyof typeof WINDOWS_INSTALLERS): string =>
  [
    "$ErrorActionPreference='Stop'",
    `if ($ExecutionContext.SessionState.LanguageMode -ne 'FullLanguage') {exit ${POLICY_REFUSED}}`,
    "$me=[Security.Principal.WindowsIdentity]::GetCurrent()",
    `if ([Security.Principal.WindowsPrincipal]::new($me).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {exit ${NOT_HELD}}`,
    "try {",
    "$t=[AppDomain]::CurrentDomain.DefineDynamicAssembly([Reflection.AssemblyName]::new('ClawtrateInstall'),'Run').DefineDynamicModule('ClawtrateInstall').DefineType('Job','Public, Class')",
    kernel32("CreateJobObjectW", "[IntPtr]", "[IntPtr],[IntPtr]"),
    kernel32("SetInformationJobObject", "[Boolean]", "[IntPtr],[Int32],[IntPtr],[UInt32]"),
    kernel32("AssignProcessToJobObject", "[Boolean]", "[IntPtr],[IntPtr]"),
    kernel32("GetCurrentProcess", "[IntPtr]", ""),
    "$k=$t.CreateType()",
    "$m=[Runtime.InteropServices.Marshal]",
    // JOBOBJECT_EXTENDED_LIMIT_INFORMATION, its LimitFlags at offset 16: kill on job close.
    "$size=if ([IntPtr]::Size -eq 8) {144} else {112}",
    "$limits=$m::AllocHGlobal($size)",
    "for ($i=0; $i -lt $size; $i++) {$m::WriteByte($limits,$i,0)}",
    "$m::WriteInt32($limits,16,0x2000)",
    "$job=$k::CreateJobObjectW([IntPtr]::Zero,[IntPtr]::Zero)",
    `if ($job -eq [IntPtr]::Zero -or !$k::SetInformationJobObject($job,9,$limits,$size) -or !$k::AssignProcessToJobObject($job,$k::GetCurrentProcess())) {exit ${NOT_HELD}}`,
    "$held=$false",
    `$lock=[Threading.Mutex]::new($true,'Global\\Clawtrate.install.${agent}.'+$me.User.Value,[ref]$held)`,
    `} catch {exit ${NOT_HELD}}`,
    `if (!$held) {exit ${LOCK_BUSY}}`,
    "$file=$env:CLAWTRATE_INSTALLER",
    "Remove-Item Env:CLAWTRATE_INSTALLER",
    "try {",
    // As the maker's own line runs it: an error the script doesn't stop on doesn't stop it.
    "$ErrorActionPreference='Continue'",
    "$global:LASTEXITCODE=0",
    "& $file",
    "if ($LASTEXITCODE -ne 0) {exit 1}",
    "exit 0",
    "} catch {",
    // Windows' refusal comes before the file runs: its record names no script and no command.
    // An error the script throws names the script.
    `if ($_.Exception -is [Management.Automation.PSSecurityException] -and $_.FullyQualifiedErrorId -eq 'UnauthorizedAccess' -and !$_.InvocationInfo.ScriptName -and !$_.InvocationInfo.MyCommand) {exit ${POLICY_REFUSED}}`,
    "exit 1",
    "}",
  ].join("\n");

/** The start of an attempt's saved script `script`, as it must be: nothing else is started. */
export const windowsInstallLaunch = (
  installer: WindowsInstaller,
  agent: keyof typeof WINDOWS_INSTALLERS,
  script: string,
): ProgramLaunch => ({
  command: installer.powershell,
  args: ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", holderCode(agent)],
  env: { ...installer.env, ...WINDOWS_INSTALLERS[agent].env, CLAWTRATE_INSTALLER: script },
  cwd: dirname(script),
});

/**
 * The check of an install's start on Windows: exactly what `windowsInstallLaunch` builds for
 * `agent`, its script an attempt's own of that agent in `root`, run in its folder. It throws before
 * anything starts.
 */
export const windowsInstallCheck =
  (installer: WindowsInstaller, agent: keyof typeof WINDOWS_INSTALLERS, root: string) =>
  (launch: ProgramLaunch): void => {
    const script = launch.env.CLAWTRATE_INSTALLER;
    const fine =
      script !== undefined &&
      basename(script) === WINDOWS_SCRIPT &&
      ATTEMPT.exec(basename(dirname(script)))?.[1] === agent &&
      dirname(dirname(script)) === root &&
      launch.windowsVerbatimArguments === undefined &&
      isDeepStrictEqual(launch, windowsInstallLaunch(installer, agent, script));
    if (!fine) throw new Error("refusing a command the install doesn't start");
  };

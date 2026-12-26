// An agent's installer on Windows: the maker's own PowerShell script, fetched by `fetchInstaller`
// and saved by `prepareAttempt` with the mark a browser gives a download, then run by a fixed
// piece of Windows PowerShell (`holderCode`) in the attempt's folder. Nothing goes to a shell from
// the network, and nothing of the engine's environment goes to the installer.
//
// The holder, before it runs a byte of the installer:
// - refuses a session that isn't in full language mode: a policy limits it (`POLICY_REFUSED`);
// - refuses to run with administrator rights (`AS_ADMINISTRATOR`): the install is the person's own;
// - puts itself in a job that Windows closes when the holder ends, however it ends, ending every
//   process the installer started with it (`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`);
// - takes a mutex named for the agent and the person, which Windows frees when the holder ends,
//   a crash too; one held elsewhere ends it with `LOCK_BUSY`, having run nothing;
// - opens the saved file so that nobody can write to it, rename it or delete it until the holder
//   ends, and refuses one whose SHA-256 isn't that of the bytes the engine fetched (`NOT_HELD`);
// - asks Windows' application control whether the file may run, whatever the PowerShell policy
//   is: PowerShell itself skips that question under `Bypass`;
// - reads the PC's PowerShell policy in every place one can be set.
//
// Where anyone set a policy, in any scope, it decides whether the saved file may run, as it would
// for any download. Only where none is set does the holder give its own process, and nothing that
// it starts, `Bypass`: Windows' own default, which nobody chose, then runs neither installer, and
// the makers' own line (`irm ... | iex`) isn't asked about it. On Windows 10 and 11 the default runs
// no script file at all. On Windows Server it is `RemoteSigned`, which refuses both: Claude Code's
// has no signature, and the signer of Codex's isn't a publisher the PC trusts, so PowerShell would
// ask, in a window nobody sees. `docs/decisions.md` has the reasons.
//
// Any refusal, and any answer the holder doesn't expect, ends it with `POLICY_REFUSED`. It writes
// no policy to a scope that lasts, takes no mark off a file and tries nothing a second way.
//
// Codex's script puts its folder on the person's PATH, and writes the whole of it back with every
// %VARIABLE% filled in. It leaves the PATH alone where the folder is on it. So for Codex the holder
// puts the folder there first, with nothing else changed (`PATH_ADD`), once PowerShell has let the
// script through and before its first line. A PATH that can't be read or added to ends the holder
// with `PATH_REFUSED`, the script not run. What was there is kept in the attempt's folder. After the
// installer has ended, however it ended, the engine starts one more fixed piece of PowerShell that
// puts right what has to be (`settlePathLaunch`).
//
// Once the
// installer has run, its failure is `INSTALLER_FAILED`, never 1: PowerShell itself ends with 1 where
// it runs none of the holder, as when an antivirus refuses its code.
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { basename, dirname, win32 } from "node:path";
import type { ProgramLaunch } from "@clawtrate/agents";
import { ATTEMPT, LOCK_BUSY, type InstallerSpec } from "./install.ts";
import { windowsPlaces } from "./installers.ts";

/** The agents the engine installs on Windows, each from its maker's own Windows script. A person is
 * told its `maker` and its `url` before anything is fetched, and with `onPath` that its folder is put
 * on their PATH. */
export const WINDOWS_INSTALLERS: Readonly<
  Record<
    "claude" | "codex",
    Pick<InstallerSpec, "url" | "hosts" | "env"> & { maker: string; onPath?: true }
  >
> = {
  claude: {
    maker: "Anthropic",
    url: "https://claude.ai/install.ps1",
    hosts: ["claude.ai", "downloads.claude.ai"],
    env: {},
  },
  codex: {
    maker: "OpenAI",
    url: "https://chatgpt.com/codex/install.ps1",
    hosts: ["chatgpt.com", "releases.openai.com"],
    env: { CODEX_NON_INTERACTIVE: "1" },
    onPath: true,
  },
};

/** The saved installer's name in its attempt's folder. */
export const WINDOWS_SCRIPT = "install.ps1";
/** The mark a browser leaves on a file from the internet. Windows' policies read it. */
export const INTERNET_ZONE = "[ZoneTransfer]\r\nZoneId=3\r\n";
/** A setting of the PC refused the installer or limits the session, or couldn't be read. */
export const POLICY_REFUSED = 77;
/** The holder could not hold the install (no job, no mutex, or not the file fetched): nothing ran. */
export const NOT_HELD = 78;
/** The installer ran and ended with an error. */
export const INSTALLER_FAILED = 79;
/** The session has administrator rights: nothing ran. */
export const AS_ADMINISTRATOR = 80;
/** The person's PATH can't be read, or Codex's folder can't be put on it: nothing ran. */
export const PATH_REFUSED = 81;
/** `settlePathLaunch`: something but the holder changed the person's PATH, and that was left. */
export const PATH_CHANGED = 82;
/** The person's PATH as it was before Codex's folder was put on it, in its attempt's folder. */
export const WINDOWS_PATH_KEPT = "path.txt";

/** A path on a local drive, plain: no `..`, no stream, nothing PowerShell or a list would split. */
const plainDrivePath = (path: string): boolean =>
  /^[a-z]:\\[^;:"<>|?*]+$/iu.test(path) &&
  win32.normalize(path) === path &&
  ![...path].some((char) => char.charCodeAt(0) < 0x20);

/** What every Windows install runs with: its PowerShell and its fixed variables. */
export interface WindowsInstaller {
  readonly powershell: string;
  /** Windows' own tool for a folder's permissions. */
  readonly icacls: string;
  readonly env: Readonly<Record<string, string>>;
}

/**
 * The PowerShell and the fixed environment an install runs with on this PC; none where Windows'
 * own folder, the profile or the local application data is not a plain path on a drive, or
 * PowerShell or `icacls` can't be run. libuv gives a child the engine's own value of each logon variable that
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
  const icacls = win32.join(system, "icacls.exe");
  if (!canRun(powershell) || !canRun(icacls)) return undefined;
  const temp = win32.join(local, "Temp");
  return {
    powershell,
    icacls,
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
      // Without it Windows PowerShell finds no program by its name alone, and starts one given by
      // its full path in a window of its own, without waiting for it.
      PATHEXT: ".COM;.EXE;.BAT;.CMD",
      PSModulePath: win32.join(shell, "Modules"),
      COMSPEC: win32.join(system, "cmd.exe"),
      // Codex's script runs only where this says Windows.
      OS: "Windows_NT",
      PROCESSOR_ARCHITECTURE: arch === "arm64" ? "ARM64" : "AMD64",
    },
  };
}

const native = (dll: string, name: string, returns: string, takes: string) =>
  `$t.DefinePInvokeMethod('${name}','${dll}.dll','Public, Static, PinvokeImpl','Standard',${returns},[Type[]]@(${takes}),'Winapi','Unicode').SetImplementationFlags('PreserveSig')`;

/** The scopes of a PowerShell policy, as `Get-ExecutionPolicy -List` names and orders them. */
const SCOPES = "MachinePolicy UserPolicy Process CurrentUser LocalMachine";
/** Where Windows PowerShell keeps a policy that lasts, for the PC and for the person. */
const POLICY_KEYS = [
  "Software\\Policies\\Microsoft\\Windows\\PowerShell",
  "Software\\Microsoft\\PowerShell\\1\\ShellIds\\Microsoft.PowerShell",
];

/** The longest value Windows lets an environment variable have. */
const PATH_MAX_CHARS = 32_766;

/**
 * The person's own PATH in the registry (`HKEY_CURRENT_USER\\Environment`), never the PC's: read as
 * it is stored, with its %VARIABLES% and its kind, and written the same way. `Kind` is empty where
 * there is none. Every read is of the registry, and each write comes right after one.
 */
const PATH_CODE = [
  // One backslash between the two, as the script joins them, also where the first ends in one.
  "$bin=$env:LOCALAPPDATA.TrimEnd('\\')+'\\Programs\\OpenAI\\Codex\\bin'",
  "$key=[Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment',$true)",
  "function Read-Path {",
  "if ($key.GetValueNames() -notcontains 'Path') {return @{Text='';Kind=''}}",
  "$kind=[string]$key.GetValueKind('Path')",
  "if ('String','ExpandString' -notcontains $kind) {throw 'not text'}",
  "@{Text=[string]$key.GetValue('Path','','DoNotExpandEnvironmentNames');Kind=$kind}",
  "}",
  "function Write-Path($to) {",
  "if ($to.Kind -eq '') {$key.DeleteValue('Path')} else {$key.SetValue('Path',$to.Text,$to.Kind)}",
  // Tells every window that the environment changed, as the script's own write would: .NET does
  // with any variable set for the person. This one is never there, and nothing is written for it.
  "try {[Environment]::SetEnvironmentVariable('CLAWTRATE_PATH_CHANGED',$null,'User')} catch {}",
  "}",
  "function Test-Text($one,$other) {[string]::Equals($one,$other,'Ordinal')}",
  "function Test-Same($one,$other) {$one.Kind -eq $other.Kind -and (Test-Text $one.Text $other.Text)}",
  // As the script reads it: with the variables of this process filled in.
  "function Get-Filled($of) {if ($of.Kind -eq 'ExpandString') {[Environment]::ExpandEnvironmentVariables($of.Text)} else {$of.Text}}",
  // The folder in front, and every character after it as it was.
  "function Add-Bin($to) {@{Text=$bin+$(if ($to.Text -ne '') {';'+$to.Text});Kind=$(if ($to.Kind) {$to.Kind} else {'ExpandString'})}}",
];

/** The lock an install of `agent` holds. The person's id ends its name: every copy they run has it. */
const lockName = (agent: keyof typeof WINDOWS_INSTALLERS): string =>
  `'Global\\Clawtrate.install.${agent}.'`;

/**
 * Puts Codex's folder on the person's PATH, unless it is there by the script's own measure. The
 * write comes last. Where anything before it fails, or the write itself, nothing was added: what was
 * kept goes, so that nobody takes the folder out for it.
 */
const PATH_ADD = [
  "try {",
  ...PATH_CODE,
  "if ($bin -match '[%;]') {throw 'a folder no PATH can hold'}",
  "$kept=[IO.Path]::GetDirectoryName($file)+'\\" + WINDOWS_PATH_KEPT + "'",
  "for ($try=0; ; $try++) {",
  "if ($try -eq 5) {throw 'it keeps changing'}",
  "$was=Read-Path",
  "$there=@((Get-Filled $was).Split(';') | Where-Object {$_.TrimEnd('\\') -eq $bin}).Count -gt 0",
  "$ours=if ($there) {$was} else {Add-Bin $was}",
  `if ($ours.Text.Length -gt ${PATH_MAX_CHARS} -or (Get-Filled $ours).Length -gt ${PATH_MAX_CHARS}) {throw 'too long'}`,
  "$text=[string][int]!$there+'|'+$was.Kind+'|'+$was.Text",
  "[IO.File]::WriteAllText($kept,$text,[Text.Encoding]::Unicode)",
  "if (!(Test-Text ([IO.File]::ReadAllText($kept)) $text)) {throw 'not kept whole'}",
  // Read again: what another program wrote meanwhile isn't lost.
  "if (Test-Same (Read-Path) $was) {break}",
  "}",
  "if (!$there) {Write-Path $ours}",
  `} catch {try {[IO.File]::Delete($kept)} catch {}; exit ${PATH_REFUSED}}`,
];

/**
 * `settlePathLaunch`'s code: what `PATH_ADD` kept against what is there now. It holds the install's
 * lock, so no other copy's install begins or runs meanwhile. One under way is waited for, for as long
 * as the engine lets this run (`PATH_SETTLE_MS`), with nothing changed before.
 */
const PATH_SETTLE = [
  "$ErrorActionPreference='Stop'",
  "try {",
  "$me=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value",
  "for ($held=$false; !$held; ) {",
  `$lock=[Threading.Mutex]::new($true,${lockName("codex")}+$me,[ref]$held)`,
  "if (!$held) {$lock.Dispose(); [Threading.Thread]::Sleep(200)}",
  "}",
  ...PATH_CODE,
  "$added,$kind,$text=[IO.File]::ReadAllText($env:CLAWTRATE_PATH_KEPT).Split([char[]]'|',3)",
  "$was=@{Text=$text;Kind=$kind}",
  "$ours=if ($added -eq '1') {Add-Bin $was} else {$was}",
  // The folder goes again only where the holder put it and Codex isn't in it.
  "$out=$added -eq '1' -and ![IO.File]::Exists($bin+'\\codex.exe')",
  "$want=if ($out) {$was} else {$ours}",
  "$now=Read-Path",
  "if ((Test-Same $now $was) -or (Test-Same $now $want)) {exit 0}",
  // As the holder left it, or exactly what the script writes, that text filled in and stored as
  // plain text: put as it should be. Any other text or kind is somebody's edit, also one that
  // comes to the same folders.
  "if ((Test-Same $now $ours) -or ($now.Kind -eq 'String' -and (Test-Text $now.Text (Get-Filled $ours)))) {Write-Path $want; exit 0}",
  // Something else changed it: that stays. Only the holder's own entry is taken out of it.
  "if ($out) {",
  "$left=[Collections.Generic.List[string]]$now.Text.Split(';')",
  "if ($left.Remove($bin)) {Write-Path @{Text=$left -join ';';Kind=$now.Kind}}",
  "}",
  `exit ${PATH_CHANGED}`,
  "} catch {exit 1} finally {if ($lock) {$lock.Dispose()}}",
].join("\n");

/** The holder's code: fixed text with single quotes only, the same for every attempt of `agent`. */
export const holderCode = (agent: keyof typeof WINDOWS_INSTALLERS): string =>
  [
    "$ErrorActionPreference='Stop'",
    `if ($ExecutionContext.SessionState.LanguageMode -ne 'FullLanguage') {exit ${POLICY_REFUSED}}`,
    "$me=[Security.Principal.WindowsIdentity]::GetCurrent()",
    `if ([Security.Principal.WindowsPrincipal]::new($me).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {exit ${AS_ADMINISTRATOR}}`,
    "try {",
    "$t=[AppDomain]::CurrentDomain.DefineDynamicAssembly([Reflection.AssemblyName]::new('ClawtrateInstall'),'Run').DefineDynamicModule('ClawtrateInstall').DefineType('Job','Public, Class')",
    native("kernel32", "CreateJobObjectW", "[IntPtr]", "[IntPtr],[IntPtr]"),
    native(
      "kernel32",
      "SetInformationJobObject",
      "[Boolean]",
      "[IntPtr],[Int32],[IntPtr],[UInt32]",
    ),
    native("kernel32", "AssignProcessToJobObject", "[Boolean]", "[IntPtr],[IntPtr]"),
    native("kernel32", "GetCurrentProcess", "[IntPtr]", ""),
    native(
      "advapi32",
      "SaferIdentifyLevel",
      "[Boolean]",
      "[UInt32],[IntPtr],[IntPtr].MakeByRefType(),[String]",
    ),
    native(
      "advapi32",
      "SaferComputeTokenFromLevel",
      "[Boolean]",
      "[IntPtr],[IntPtr],[IntPtr].MakeByRefType(),[UInt32],[IntPtr]",
    ),
    native(
      "advapi32",
      "RegOpenKeyExW",
      "[Int32]",
      "[IntPtr],[String],[UInt32],[UInt32],[IntPtr].MakeByRefType()",
    ),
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
    `$lock=[Threading.Mutex]::new($true,${lockName(agent)}+$me.User.Value,[ref]$held)`,
    `} catch {exit ${NOT_HELD}}`,
    `if (!$held) {exit ${LOCK_BUSY}}`,
    "$file=$env:CLAWTRATE_INSTALLER",
    "$sum=$env:CLAWTRATE_INSTALLER_SHA256",
    "Remove-Item Env:CLAWTRATE_INSTALLER,Env:CLAWTRATE_INSTALLER_SHA256",
    // Read by others, written, renamed or deleted by nobody, until this process ends. A file that
    // can't be opened is one something on the PC blocks or took away.
    `try {$open=[IO.File]::Open($file,'Open','Read','Read')} catch {exit ${POLICY_REFUSED}}`,
    `try {$found=[BitConverter]::ToString([Security.Cryptography.SHA256CryptoServiceProvider]::new().ComputeHash($open)).Replace('-','')} catch {exit ${NOT_HELD}}`,
    `if ($found -ne $sum) {exit ${NOT_HELD}}`,
    "try {",
    // Windows' application control on this very file: first as PowerShell asks it (WLDP), then
    // AppLocker and software restriction policies themselves, which PowerShell leaves out where
    // WLDP only audits. SAFER_CODE_PROPERTIES: its size, what to check, the path, and no window.
    // A null token says nothing restricts the file.
    `if ('None','Audit' -notcontains [string][Management.Automation.Security.SystemPolicy]::GetLockdownPolicy($file,$null)) {exit ${POLICY_REFUSED}}`,
    "$wide=[IntPtr]::Size -eq 8",
    "$size=if ($wide) {136} else {112}",
    "$code=$m::AllocHGlobal($size)",
    "for ($i=0; $i -lt $size; $i++) {$m::WriteByte($code,$i,0)}",
    "$m::WriteInt32($code,0,$size)",
    "$m::WriteInt32($code,4,13)",
    "$m::WriteIntPtr($code,8,$m::StringToHGlobalUni($file))",
    "$m::WriteInt32($code,$(if ($wide) {128} else {108}),2)",
    "$level=[IntPtr]::Zero",
    "$token=[IntPtr]::Zero",
    `if (!$k::SaferIdentifyLevel(1,$code,[ref]$level,'SCRIPT') -or !$k::SaferComputeTokenFromLevel($level,[IntPtr]::Zero,[ref]$token,1,[IntPtr]::Zero) -or $token -ne [IntPtr]::Zero) {exit ${POLICY_REFUSED}}`,
    // Every scope by PowerShell's own reading. It calls a value it can't read or doesn't know
    // unset, so the places they are kept in are read here too: there, any value is one set.
    "$scopes=@(Get-ExecutionPolicy -List)",
    `if (($scopes.ForEach({[string]$_.Scope}) -join ' ') -ne '${SCOPES}') {exit ${POLICY_REFUSED}}`,
    "$unset=@($scopes | Where-Object {[string]$_.ExecutionPolicy -ne 'Undefined'}).Count -eq 0",
    // HKEY_LOCAL_MACHINE and HKEY_CURRENT_USER, to read. Only "no such key" (2, 3) is none there.
    "foreach ($hive in -2147483646,-2147483647) {",
    `foreach ($at in ${POLICY_KEYS.map((key) => `'${key}'`).join(",")}) {`,
    "$key=[IntPtr]::Zero",
    "$opened=$k::RegOpenKeyExW([IntPtr]::new($hive),$at,0,0x20019,[ref]$key)",
    "if (2,3 -contains $opened) {continue}",
    `if ($opened -ne 0) {exit ${POLICY_REFUSED}}`,
    "$names=[Microsoft.Win32.RegistryKey]::FromHandle([Microsoft.Win32.SafeHandles.SafeRegistryHandle]::new($key,$true)).GetValueNames()",
    "if (@($names | Where-Object {'EnableScripts','ExecutionPolicy' -contains $_}).Count -gt 0) {$unset=$false}",
    "}",
    "}",
    // This process alone, and only here. PowerShell throws where a group policy outranks it.
    "if ($unset) {Set-ExecutionPolicy Bypass -Scope Process -Force}",
    `} catch {exit ${POLICY_REFUSED}}`,
    "try {",
    // As the maker's own line runs it: an error the script doesn't stop on doesn't stop it.
    "$ErrorActionPreference='Continue'",
    "$global:LASTEXITCODE=0",
    // PowerShell asks its policy as it puts this pipeline together; then the first command runs,
    // before a line of the installer. The policy is an environment variable, so what the
    // installer starts would get it: it goes first. A script that is refused changes no PATH.
    "& {begin {",
    "if ($unset) {Remove-Item Env:PSExecutionPolicyPreference}",
    ...(WINDOWS_INSTALLERS[agent].onPath ? PATH_ADD : []),
    "}} | & $file",
    `if ($LASTEXITCODE -ne 0) {exit ${INSTALLER_FAILED}}`,
    "exit 0",
    "} catch {",
    // Windows' refusal comes before the file runs: its record names no script and no command.
    // An error the script throws names the script.
    `if ($_.Exception -is [Management.Automation.PSSecurityException] -and $_.FullyQualifiedErrorId -eq 'UnauthorizedAccess' -and !$_.InvocationInfo.ScriptName -and !$_.InvocationInfo.MyCommand) {exit ${POLICY_REFUSED}}`,
    // The antivirus refused what the file says.
    `if ($_.FullyQualifiedErrorId -like 'ScriptContainedMaliciousContent*') {exit ${POLICY_REFUSED}}`,
    `exit ${INSTALLER_FAILED}`,
    "}",
  ].join("\n");

/** What `bytes` must hash to when the holder reads them back. */
export const installerSum = (bytes: Uint8Array): string =>
  createHash("sha256").update(bytes).digest("hex");

/**
 * The start of an attempt's saved script `script`, whose SHA-256 must be `sum`, as it must be:
 * nothing else is started.
 */
export const windowsInstallLaunch = (
  installer: WindowsInstaller,
  agent: keyof typeof WINDOWS_INSTALLERS,
  script: string,
  sum: string,
): ProgramLaunch => ({
  command: installer.powershell,
  args: ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", holderCode(agent)],
  env: {
    ...installer.env,
    ...WINDOWS_INSTALLERS[agent].env,
    CLAWTRATE_INSTALLER: script,
    CLAWTRATE_INSTALLER_SHA256: sum,
  },
  cwd: dirname(script),
});

/**
 * The check of an install's start on Windows: exactly what `windowsInstallLaunch` builds for
 * `agent`, its script an attempt's own of that agent in `root`, run in its folder, and its sum
 * that of the bytes fetched. It throws before anything starts.
 */
export const windowsInstallCheck =
  (
    installer: WindowsInstaller,
    agent: keyof typeof WINDOWS_INSTALLERS,
    root: string,
    bytes: Uint8Array,
  ) =>
  (launch: ProgramLaunch): void => {
    const script = launch.env.CLAWTRATE_INSTALLER;
    const fine =
      script !== undefined &&
      basename(script) === WINDOWS_SCRIPT &&
      ATTEMPT.exec(basename(dirname(script)))?.[1] === agent &&
      dirname(dirname(script)) === root &&
      launch.windowsVerbatimArguments === undefined &&
      isDeepStrictEqual(
        launch,
        windowsInstallLaunch(installer, agent, script, installerSum(bytes)),
      );
    if (!fine) throw new Error("refusing a command the install doesn't start");
  };

/**
 * The start that closes an attempt's empty folder to everyone but the person, with the system's
 * own tool: nothing is inherited from the folder above any more; whoever owns it (the person: the
 * engine just made it) has everything, and the system, which checks files for viruses, may read.
 * Both go for what is put in it. Names are given as SIDs: Windows translates the others.
 */
export const closeFolderLaunch = (installer: WindowsInstaller, folder: string): ProgramLaunch => ({
  command: installer.icacls,
  args: [folder, "/inheritance:r", "/grant:r", "*S-1-3-4:(OI)(CI)F", "*S-1-5-18:(OI)(CI)RX", "/q"],
  env: { ...installer.env },
  cwd: dirname(folder),
});

/**
 * The start that puts the person's PATH right once Codex's installer has ended, from what the holder
 * kept in `kept`. It ends with 0, or with `PATH_CHANGED` where something else changed the PATH.
 */
export const settlePathLaunch = (installer: WindowsInstaller, kept: string): ProgramLaunch => ({
  command: installer.powershell,
  args: ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", PATH_SETTLE],
  env: { ...installer.env, CLAWTRATE_PATH_KEPT: kept },
  cwd: dirname(kept),
});

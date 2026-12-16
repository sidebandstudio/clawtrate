// The Windows PowerShell that runs a saved installer and holds its install until every process
// the installer started has ended. Only fixed code goes on its command line.
import { LOCK_BUSY } from "./install.ts";
import { windowsInstallLine, type WINDOWS_SOURCES } from "./installers.ts";

type Program = keyof typeof WINDOWS_SOURCES;

/** The program was already there when the lock was taken. */
export const ALREADY = 76;
/** Windows refused to run the file: its execution policy, or a session limited by policy. */
export const REFUSED = 77;
export const REQUIRE_FULL_LANGUAGE =
  "if ($ExecutionContext.SessionState.LanguageMode -ne 'FullLanguage') {exit " + REFUSED + "}";
/** No job could hold the installer's processes. Nothing ran. */
export const UNHELD = 78;
/** An earlier attempt's folder that is unchanged this long and in use by nothing is removed. */
export const RECLAIM_QUIET_MS = 5 * 60_000;

/** Each attempt's private folder in the person's profile, named for its program. */
export const attemptPrefix = (agent: Program) => ".clawtrate-install-" + agent + "-";

const kernel32 = (name: string, returns: string, takes: string) =>
  `$k.DefinePInvokeMethod('${name}','kernel32.dll','Public, Static, PinvokeImpl','Standard',${returns},[Type[]]@(${takes}),'Winapi','Unicode').SetImplementationFlags('PreserveSig')`;

// A job with JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE (0x2000) and no breakaway holds this process and
// everything the installer starts. The job is made before the lock, so when this process ends,
// however it ends, Windows closes the job first and ends the installer's processes with it.
// Waiting for the job to hold only this process means every one of them has exited.
// Another attempt's folder in use, such as by a process an ended attempt started, makes this one
// wait its turn. One that is idle and old is removed, links unfollowed.
export function holderScript(agent: Program): string {
  const prefix = attemptPrefix(agent);
  return [
    "$ErrorActionPreference='Stop'",
    REQUIRE_FULL_LANGUAGE,
    "$k=[AppDomain]::CurrentDomain.DefineDynamicAssembly([Reflection.AssemblyName]::new('ClawtrateInstall'),'Run').DefineDynamicModule('ClawtrateInstall').DefineType('Kernel32','Public, Class')",
    kernel32("CreateJobObjectW", "[IntPtr]", "[IntPtr],[IntPtr]"),
    kernel32("SetInformationJobObject", "[Boolean]", "[IntPtr],[Int32],[IntPtr],[UInt32]"),
    kernel32(
      "QueryInformationJobObject",
      "[Boolean]",
      "[IntPtr],[Int32],[IntPtr],[UInt32],[IntPtr]",
    ),
    kernel32("AssignProcessToJobObject", "[Boolean]", "[IntPtr],[IntPtr]"),
    kernel32("GetCurrentProcess", "[IntPtr]", ""),
    kernel32(
      "CreateFileW",
      "[IntPtr]",
      "[String],[UInt32],[UInt32],[IntPtr],[UInt32],[UInt32],[IntPtr]",
    ),
    kernel32("CloseHandle", "[Boolean]", "[IntPtr]"),
    "$k=$k.CreateType()",
    "$m=[Runtime.InteropServices.Marshal]",
    "$job=$k::CreateJobObjectW([IntPtr]::Zero,[IntPtr]::Zero)",
    "if ($job -eq [IntPtr]::Zero) {exit " + UNHELD + "}",
    // JOBOBJECT_EXTENDED_LIMIT_INFORMATION, with LimitFlags at offset 16.
    "$size=if ([IntPtr]::Size -eq 8) {144} else {112}",
    "$limits=$m::AllocHGlobal($size)",
    "for ($i=0; $i -lt $size; $i++) {$m::WriteByte($limits,$i,0)}",
    "$m::WriteInt32($limits,16,0x2000)",
    "if (!$k::SetInformationJobObject($job,9,$limits,$size) -or !$k::AssignProcessToJobObject($job,$k::GetCurrentProcess())) {exit " +
      UNHELD +
      "}",
    "$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User",
    "$created=$false",
    "$lock=[Threading.Mutex]::new($true,('Global\\Clawtrate.install." +
      agent +
      ".'+$sid.Value),[ref]$created)",
    "if (!$created) {exit " + LOCK_BUSY + "}",
    "function Clear-Folder($dir) {",
    "foreach ($e in [IO.DirectoryInfo]::new($dir).GetFileSystemInfos()) {",
    "if ($e.Attributes -band [IO.FileAttributes]::ReparsePoint) {if ($e -is [IO.DirectoryInfo]) {[IO.Directory]::Delete($e.FullName)} else {[IO.File]::Delete($e.FullName)}}",
    "elseif ($e -is [IO.DirectoryInfo]) {Clear-Folder $e.FullName; [IO.Directory]::Delete($e.FullName)}",
    "else {$e.Attributes='Normal'; [IO.File]::Delete($e.FullName)}",
    "}}",
    "try {",
    "foreach ($dir in [IO.Directory]::GetDirectories($env:USERPROFILE)) {",
    "$name=[IO.Path]::GetFileName($dir)",
    "if (!$name.StartsWith('" +
      prefix +
      "','Ordinal') -or $name -eq $env:CLAWTRATE_ATTEMPT) {continue}",
    "$seen=[IO.DirectoryInfo]::new($dir)",
    "if ($seen.Attributes -band [IO.FileAttributes]::ReparsePoint) {continue}",
    "if ($seen.GetAccessControl().GetOwner([Security.Principal.SecurityIdentifier]) -ne $sid) {continue}",
    // DELETE access, without sharing delete: refused while a process works in the folder.
    "$h=$k::CreateFileW($dir,0x10000,3,[IntPtr]::Zero,3,0x02200000,[IntPtr]::Zero)",
    "if ($h -eq [IntPtr](-1)) {if ([IO.Directory]::Exists($dir)) {exit " +
      LOCK_BUSY +
      "}; continue}",
    "[void]$k::CloseHandle($h)",
    "if (([DateTime]::UtcNow-$seen.LastWriteTimeUtc).TotalMilliseconds -gt " +
      RECLAIM_QUIET_MS +
      ") {try {Clear-Folder $dir; [IO.Directory]::Delete($dir)} catch {}}",
    "}",
    // A competing install may have finished while PowerShell started.
    "if ([IO.File]::Exists($env:CLAWTRATE_PROGRAM)) {exit " + ALREADY + "}",
    "Remove-Item Env:CLAWTRATE_PROGRAM, Env:CLAWTRATE_ATTEMPT",
    "$ended=1",
    "try {",
    // As the publisher's own line runs: a script's non-terminating errors don't stop it.
    "$ErrorActionPreference='Continue'",
    windowsInstallLine(agent),
    "$ended=[int](!$?)",
    "} catch {",
    // Windows' refusal comes before the file runs, so its record names no script or command.
    // An error the script throws itself names the script.
    "if ($_.Exception -is [Management.Automation.PSSecurityException] -and $_.FullyQualifiedErrorId -eq 'UnauthorizedAccess' -and !$_.InvocationInfo.ScriptName -and !$_.InvocationInfo.MyCommand) {exit " +
      REFUSED +
      "}",
    "}",
    "$ErrorActionPreference='Stop'",
    "$count=$m::AllocHGlobal(48)",
    // JOBOBJECT_BASIC_ACCOUNTING_INFORMATION's ActiveProcesses, at offset 40. A count that can't
    // be read keeps the lock until the engine's limit ends the job.
    "while (!($k::QueryInformationJobObject($job,1,$count,48,[IntPtr]::Zero) -and $m::ReadInt32($count,40) -le 1)) {Start-Sleep -Milliseconds 200}",
    "exit $ended",
    "} finally {$lock.Dispose()}",
  ].join("\n");
}

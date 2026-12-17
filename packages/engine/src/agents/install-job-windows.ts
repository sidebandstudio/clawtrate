// The Windows PowerShell that runs a saved installer and holds its install until every process
// the installer started has ended. Only fixed code goes on its command line.
import { MARKER } from "./install-attempt-windows.ts";
import { INSTALLER_MAX_BYTES, LOCK_BUSY } from "./install.ts";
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

// Preparation records the IDs on the handles that created the files. Reclamation reads
// them the same way. BY_HANDLE_FILE_INFORMATION gives attributes, link count and file ID.
const FILE_HANDLES = [
  "$k=[AppDomain]::CurrentDomain.DefineDynamicAssembly([Reflection.AssemblyName]::new('ClawtrateInstall'),'Run').DefineDynamicModule('ClawtrateInstall').DefineType('Kernel32','Public, Class')",
  kernel32(
    "CreateFileW",
    "[IntPtr]",
    "[String],[UInt32],[UInt32],[IntPtr],[UInt32],[UInt32],[IntPtr]",
  ),
  kernel32("GetFileInformationByHandle", "[Boolean]", "[IntPtr],[byte[]]"),
  kernel32("CloseHandle", "[Boolean]", "[IntPtr]"),
];
const FILE_ID = [
  "function File-Id($h) {",
  "$info=[byte[]]::new(52)",
  "if (!$k::GetFileInformationByHandle($h,$info) -or ([BitConverter]::ToUInt32($info,0) -band 0x400) -or [BitConverter]::ToUInt32($info,40) -ne 1) {throw 'not an attempt'}",
  "([uint64][BitConverter]::ToUInt32($info,44) -shl 32) -bor [BitConverter]::ToUInt32($info,48)",
  "}",
];

// The token's default owner can be Administrators. Create both files for the user explicitly,
// so a later attempt can require that exact owner. Never take ownership of an existing file.
export const PREPARE_FILES = [
  ...FILE_HANDLES,
  "$k=$k.CreateType()",
  ...FILE_ID,
  "$security=[Security.AccessControl.FileSecurity]::new()",
  "$security.SetOwner($sid)",
  "$security.SetAccessRuleProtection($true,$false)",
  "$security.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid,'FullControl','Allow'))",
  "function New-PrivateFile($name) {",
  "$rights=[Security.AccessControl.FileSystemRights]'Read, Write'",
  "[IO.FileStream]::new([IO.Path]::Combine($path,$name),'CreateNew',$rights,'None',4096,'None',$security)",
  "}",
  "$h=$k::CreateFileW($path,0x80,3,[IntPtr]::Zero,3,0x02200000,[IntPtr]::Zero)",
  "if ($h -eq [IntPtr](-1)) {exit 1}",
  "$mark=$scriptFile=$null",
  "try {",
  "$folderId=File-Id $h",
  "$scriptFile=New-PrivateFile 'install.ps1'",
  "$mark=New-PrivateFile '" + MARKER + "'",
  "foreach ($f in $mark,$scriptFile) {if ($f.GetAccessControl().GetOwner([Security.Principal.SecurityIdentifier]) -ne $sid) {exit 1}}",
  "$ids=$dir.Name,$folderId,(File-Id $scriptFile.SafeFileHandle.DangerousGetHandle()),(File-Id $mark.SafeFileHandle.DangerousGetHandle())",
  "$bytes=[Text.Encoding]::ASCII.GetBytes(($ids+$env:CLAWTRATE_SHA256) -join '|')",
  "$mark.Write($bytes,0,$bytes.Length)",
  "} finally {if ($scriptFile) {$scriptFile.Dispose()}; if ($mark) {$mark.Dispose()}; [void]$k::CloseHandle($h)}",
];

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
    ...FILE_HANDLES,
    kernel32("CreateJobObjectW", "[IntPtr]", "[IntPtr],[IntPtr]"),
    kernel32("SetInformationJobObject", "[Boolean]", "[IntPtr],[Int32],[IntPtr],[UInt32]"),
    kernel32(
      "QueryInformationJobObject",
      "[Boolean]",
      "[IntPtr],[Int32],[IntPtr],[UInt32],[IntPtr]",
    ),
    kernel32("AssignProcessToJobObject", "[Boolean]", "[IntPtr],[IntPtr]"),
    kernel32("GetCurrentProcess", "[IntPtr]", ""),
    kernel32("SetFileInformationByHandle", "[Boolean]", "[IntPtr],[Int32],[byte[]],[UInt32]"),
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
    // Keep the folder and both files open without sharing deletion. Compare and delete by
    // those same handles.
    ...FILE_ID,
    "function Remove-Attempt($dir,$name) {",
    "$seen=[IO.DirectoryInfo]::new($dir)",
    "if ($seen.Attributes -band [IO.FileAttributes]::ReparsePoint) {return}",
    "$acl=$seen.GetAccessControl()",
    "if (!$acl.AreAccessRulesProtected -or $acl.GetOwner([Security.Principal.SecurityIdentifier]) -ne $sid) {return}",
    "$files=$seen.GetFileSystemInfos()",
    "if ($files.Count -ne 2 -or $files.Name -cnotcontains '" +
      MARKER +
      "' -or $files.Name -cnotcontains 'install.ps1') {return}",
    "foreach ($f in $files) {if ($f.Attributes -band 0x410) {return}}",
    // DELETE access, without sharing delete: refused while a process works in the folder.
    "$h=$k::CreateFileW($dir,0x10000,3,[IntPtr]::Zero,3,0x02200000,[IntPtr]::Zero)",
    "if ($h -eq [IntPtr](-1)) {if ([IO.Directory]::Exists($dir)) {exit " + LOCK_BUSY + "}; return}",
    "$mark=$scriptFile=$null",
    "try {",
    "if (([DateTime]::UtcNow-$seen.LastWriteTimeUtc).TotalMilliseconds -le " +
      RECLAIM_QUIET_MS +
      ") {return}",
    "$rights=[Security.AccessControl.FileSystemRights]'Read, Delete'",
    "$mark=[IO.FileStream]::new([IO.Path]::Combine($dir,'" +
      MARKER +
      "'),'Open',$rights,'Read',4096,'None')",
    "$scriptFile=[IO.FileStream]::new([IO.Path]::Combine($dir,'install.ps1'),'Open',$rights,'Read',4096,'None')",
    "if ($mark.Length -gt 256 -or $scriptFile.Length -gt " + INSTALLER_MAX_BYTES + ") {return}",
    "foreach ($f in $mark,$scriptFile) {if ($f.GetAccessControl().GetOwner([Security.Principal.SecurityIdentifier]) -ne $sid) {return}}",
    "$mh=$mark.SafeFileHandle.DangerousGetHandle()",
    "$sh=$scriptFile.SafeFileHandle.DangerousGetHandle()",
    "$ids=$name,(File-Id $h),(File-Id $sh),(File-Id $mh)",
    "$bytes=[byte[]]::new($mark.Length)",
    "if ($mark.Read($bytes,0,$bytes.Length) -ne $bytes.Length) {return}",
    "$hash=[BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash($scriptFile)).Replace('-','').ToLowerInvariant()",
    "if ([Text.Encoding]::ASCII.GetString($bytes) -cne (($ids+$hash) -join '|')) {return}",
    // FileDispositionInfo. Even if a new entry appears, the directory must be empty to go.
    "foreach ($f in $scriptFile,$mark) {",
    "if (!$k::SetFileInformationByHandle($f.SafeFileHandle.DangerousGetHandle(),4,[byte[]]@(1),1)) {return}",
    "$f.Dispose()",
    "}",
    "[void]$k::SetFileInformationByHandle($h,4,[byte[]]@(1),1)",
    "} finally {if ($scriptFile) {$scriptFile.Dispose()}; if ($mark) {$mark.Dispose()}; [void]$k::CloseHandle($h)}",
    "}",
    "try {",
    "foreach ($dir in [IO.Directory]::GetDirectories($env:USERPROFILE,'" + prefix + "*')) {",
    "$name=[IO.Path]::GetFileName($dir)",
    "if ($name -eq $env:CLAWTRATE_ATTEMPT -or $name -cnotmatch '^\\" +
      prefix +
      "[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$') {continue}",
    "try {Remove-Attempt $dir $name} catch {}",
    "}",
    // A competing install may have finished while PowerShell started.
    "if ([IO.File]::Exists($env:CLAWTRATE_PROGRAM)) {exit " + ALREADY + "}",
    // Keep a second handle while the job runs, even if its engine is already closing.
    "$pin=[IO.File]::Open($env:CLAWTRATE_HOLD,'Open','Read','ReadWrite, Delete')",
    "Remove-Item Env:CLAWTRATE_HOLD, Env:CLAWTRATE_PROGRAM, Env:CLAWTRATE_ATTEMPT",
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

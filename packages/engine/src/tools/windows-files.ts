// Files kept by serve on Windows. Node can check an open file, but renameSync looks up the
// source again and overwrites an existing destination. Windows can rename the handle itself.
import { lstatSync, type BigIntStats } from "node:fs";
import { runWindowsPowerShell, runWindowsPowerShellSync } from "../control-windows.ts";

const identity = (found: BigIntStats): string => String(found.dev) + ":" + String(found.ino);

// Keep each directory open for reading without sharing deletes. Open the reparse
// point itself so a junction is refused, even one installed after Node checked the folder.
// BY_HANDLE_FILE_INFORMATION gives the volume serial at 28 and both halves of the file index
// at 44 and 48. Compare those as integers, never as floating point numbers.
const HANDLES = String.raw`
$ErrorActionPreference = 'Stop'
$assembly = [AppDomain]::CurrentDomain.DefineDynamicAssembly([Reflection.AssemblyName]::new('Files'), 'Run')
$api = $assembly.DefineDynamicModule('Files').DefineType('Files', 'Public')
function Declare($name, $result, [type[]]$parameters) {
  $method = $api.DefinePInvokeMethod($name,'kernel32.dll','Public,Static,PinvokeImpl','Standard',$result,$parameters,'Winapi','Unicode')
  $method.SetImplementationFlags('PreserveSig')
}
Declare CreateFileW ([IntPtr]) @([string],[int],[int],[IntPtr],[int],[int],[IntPtr])
Declare GetFinalPathNameByHandleW ([int]) @([IntPtr],[Text.StringBuilder],[int],[int])
Declare GetFileInformationByHandle ([bool]) @([IntPtr],[byte[]])
Declare SetFileInformationByHandle ([bool]) @([IntPtr],[int],[byte[]],[int])
$kernel = $api.CreateType()
function Check($handle, $id, $directory) {
  $info = [byte[]]::new(52)
  if (-not $kernel::GetFileInformationByHandle($handle, $info)) { throw 'No file information' }
  $flags = [BitConverter]::ToUInt32($info,0)
  if (($flags -band 0x400) -or [bool]($flags -band 0x10) -ne $directory) { throw 'Wrong kind' }
  if (-not $directory -and [BitConverter]::ToUInt32($info,40) -ne 1) { throw 'Extra name' }
  $volume = [BitConverter]::ToUInt32($info,28)
  $index = ([uint64][BitConverter]::ToUInt32($info,44) -shl 32) -bor [BitConverter]::ToUInt32($info,48)
  if ($id -and $id -cne ('{0}:{1}' -f $volume,$index)) { throw 'File changed' }
}
function Pin($path, $id) {
  $raw = $kernel::CreateFileW($path, 0x81, 3, [IntPtr]::Zero, 3, 0x02200000, [IntPtr]::Zero)
  $pin = [Microsoft.Win32.SafeHandles.SafeFileHandle]::new($raw, $true)
  $pins.Add($pin)
  Check $raw $id $true
}
function Publish($handle, $path) {
  # FILE_RENAME_INFO with ReplaceIfExists false and a full destination under the pinned folder.
  $name = [Text.Encoding]::Unicode.GetBytes($path)
  $lengthAt = 2 * [IntPtr]::Size
  $info = [byte[]]::new($lengthAt + 4 + $name.Length + 2)
  [BitConverter]::GetBytes($name.Length).CopyTo($info,$lengthAt)
  $name.CopyTo($info,$lengthAt + 4)
  if (-not $kernel::SetFileInformationByHandle($handle,3,$info,$info.Length)) { throw 'Cannot publish' }
}
$pins = [Collections.Generic.List[IDisposable]]::new()
$from = $env:CLAWTRATE_FROM
$to = $env:CLAWTRATE_TO
`;

const UPLOAD =
  HANDLES +
  String.raw`
try {
  Pin ([IO.Path]::GetDirectoryName($to)) $env:CLAWTRATE_FOLDER
  $file = [IO.FileStream]::new($from,'Open',[Security.AccessControl.FileSystemRights]'Read,Delete',[IO.FileShare]'Read',4096,'None')
  try {
    $handle = $file.SafeFileHandle.DangerousGetHandle()
    Check $handle $env:CLAWTRATE_ID $false
    $sha = [Security.Cryptography.SHA256]::Create()
    try { $hash = [BitConverter]::ToString($sha.ComputeHash($file)).Replace('-','') }
    finally { $sha.Dispose() }
    if ($hash -ne [IO.Path]::GetFileName($to)) { throw 'Changed upload' }
    Publish $handle $to
  } finally { $file.Dispose() }
} finally { foreach ($pin in $pins) { $pin.Dispose() } }
`;

export function publishWindowsUpload(
  from: string,
  to: string,
  opened: BigIntStats,
  folder: BigIntStats,
): void {
  runWindowsPowerShellSync(UPLOAD, {
    CLAWTRATE_FROM: from,
    CLAWTRATE_TO: to,
    CLAWTRATE_ID: identity(opened),
    CLAWTRATE_FOLDER: identity(folder),
  });
}

const COPY =
  HANDLES +
  String.raw`
function Discard($handle) {
  if (-not $kernel::SetFileInformationByHandle($handle,4,[byte[]]@(1),1)) { throw 'Cannot discard' }
}
function FinalName($handle) {
  $name = [Text.StringBuilder]::new(32768)
  $count = $kernel::GetFinalPathNameByHandleW($handle,$name,$name.Capacity,0)
  if (-not $count -or $count -ge $name.Capacity) { throw 'Unknown path' }
  $name.ToString()
}
try {
  $own = [IO.Path]::GetDirectoryName($to)
  $task = [IO.Path]::GetDirectoryName($own)
  Pin ([IO.Path]::GetDirectoryName($task)) $env:CLAWTRATE_ROOT
  Pin $task $env:CLAWTRATE_TASK
  Pin $own $env:CLAWTRATE_OWN
  $parent = $pins[2].DangerousGetHandle()
  $here = FinalName $parent
  Pin ([IO.Path]::GetDirectoryName($from)) $env:CLAWTRATE_STORE
  $source = [IO.FileStream]::new($from,'Open','Read','Read')
  try {
    Check $source.SafeFileHandle.DangerousGetHandle() $env:CLAWTRATE_ID $false
    $part = $to + '.part'
    $expected = [IO.Path]::Combine($here,[IO.Path]::GetFileName($part))
    if ($env:CLAWTRATE_CUT) {
      $old = [IO.FileStream]::new($part,'Open',[Security.AccessControl.FileSystemRights]'Read,Delete',[IO.FileShare]'None',4096,'None')
      try {
        $handle = $old.SafeFileHandle.DangerousGetHandle()
        Check $handle $env:CLAWTRATE_CUT $false
        if (-not [string]::Equals((FinalName $handle),$expected,'Ordinal')) { throw 'Wrong folder' }
        Discard $handle
      } finally { $old.Dispose() }
    }
    $me = [Security.Principal.WindowsIdentity]::GetCurrent().User
    $acl = [Security.AccessControl.FileSecurity]::new()
    $acl.SetOwner($me)
    $acl.SetAccessRuleProtection($true,$false)
    $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($me,'FullControl','Allow'))
    $rights = [Security.AccessControl.FileSystemRights]'Read,Write,Delete'
    $copy = [IO.FileStream]::new($part,'CreateNew',$rights,[IO.FileShare]'None',4096,'None',$acl)
    try {
      $handle = $copy.SafeFileHandle.DangerousGetHandle()
      Check $handle $null $false
      Check $parent $env:CLAWTRATE_OWN $true
      if (-not [string]::Equals((FinalName $handle),$expected,'Ordinal')) { throw 'Wrong folder' }
      # Check what the filesystem applied through the still empty file's handle.
      $actual = $copy.GetAccessControl()
      if (-not $actual.AreAccessRulesProtected -or
          $actual.GetSecurityDescriptorSddlForm('Owner,Access') -cne $acl.GetSecurityDescriptorSddlForm('Owner,Access')) {
        throw 'Unexpected file permissions'
      }
      $source.CopyTo($copy)
      $copy.Flush()
      Check $handle $null $false
      Publish $handle $to
    } catch {
      Discard $handle
      throw
    } finally { $copy.Dispose() }
  } finally { $source.Dispose() }
} finally { foreach ($pin in $pins) { $pin.Dispose() } }
`;

/** Check the open source and the entire destination under task-files before writing a byte. */
export async function copyWindowsTaskFile(
  from: string,
  to: string,
  parents: readonly BigIntStats[],
  store: BigIntStats,
  cut?: BigIntStats,
): Promise<void> {
  const file = lstatSync(from, { bigint: true });
  if (!file.isFile() || file.nlink !== 1n) throw new Error("Not a stored file.");
  await runWindowsPowerShell(COPY, {
    CLAWTRATE_FROM: from,
    CLAWTRATE_TO: to,
    CLAWTRATE_ID: identity(file),
    CLAWTRATE_STORE: identity(store),
    CLAWTRATE_ROOT: identity(parents[0]!),
    CLAWTRATE_TASK: identity(parents[1]!),
    CLAWTRATE_OWN: identity(parents[2]!),
    ...(cut && { CLAWTRATE_CUT: identity(cut) }),
  });
}

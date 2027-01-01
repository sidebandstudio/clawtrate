// Codex's install on Windows: OpenAI's own PowerShell script, fetched whole, put in the install's
// closed folder and run from there as text, as the line OpenAI gives runs it (`irm ... | iex`). A
// fixed piece of Windows PowerShell (`holder`) reads the file once, compares it with what was
// fetched and runs what it read, so a file changed in between is never run. It runs only where Windows
// finds OpenAI's valid signature on it. What the script itself downloads is its own affair.
//
// PowerShell's own policy covers script files only, so the holder asks first what PowerShell won't:
// where a policy for the whole PC, or from whoever manages it, keeps scripts from running, nothing
// runs, and neither where one can't be read or says what isn't known. A manager's `RemoteSigned`
// counts as that too: it asks for a signer trusted on that PC for what was downloaded, and that isn't
// asked here. The PC's own `RemoteSigned` doesn't, and a setting of the person's own isn't
// asked. Software restriction policies may say no to this one file, which isn't asked here, so a PC
// that has any gets no install. The holder passes no execution policy, and changes none that
// is stored. An administrator's session is refused before the script is fetched (`makeJob`).
//
// The holder runs in the install's job (`makeJob`), and so do the processes the script starts: all of
// them end with it, at its end, at the time limit and as the engine closes.
//
// The script puts its folder in front on the person's PATH where it isn't on it, and writes the
// whole of it back as plain text with the %VARIABLES% in it filled in. So the holder puts that folder
// there first, with the PATH as it is stored, and the script then has nothing to write. One that
// writes it back all the same has its text replaced by the holder's. After a failed install the
// folder is taken off again, unless it's there or the PATH has changed since. Right before each write
// the holder reads the PATH again, and writes nothing over one that isn't as it was. Only an edit
// between that read and the write is lost. A PATH it can't read or write, or that would be too long with
// the folder, ends it with nothing run. One ended before it's done leaves the folder on the PATH.
import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fetchInstaller, INSTALLERS, type InstallerSpec } from "./install.ts";
import {
  callsOf,
  FINISHED,
  inJob,
  JOB_CALLS,
  makeJob,
  NOT_HELD,
  OWN,
  POWERSHELL_ARGS,
  quoted,
  WITHDRAWN,
  WITHDRAWN_CALLS,
} from "./install-windows-check.ts";
import type { WindowsInstall, WindowsReady } from "./install-windows.ts";

/** The script: where the one for a Mac is, with the same variables. */
const CODEX: InstallerSpec = {
  ...INSTALLERS.codex!,
  url: "https://chatgpt.com/codex/install.ps1",
};

// The holder's own ends beside `FINISHED` and `NOT_HELD`. Only the two `FINISHED` are good ones, said as
// the last thing, once the script has run to its end: with the PATH right, or left as it is. So 0 is
// none: a script that ends PowerShell itself says it too.
const POLICY = OWN + 77;
const FINISHED_PATH_LEFT = OWN + 79;
const PATH_UNREADABLE = OWN + 81;
const NOT_GENUINE = OWN + 82;
const NOT_CHECKED = OWN + 83;
const FAILED_PATH_LEFT = OWN + 84;
const NO_ANSWER = OWN + 85;
const ENDS: Readonly<Record<number, ReturnType<WindowsReady["failed"]>>> = {
  [FINISHED]: undefined,
  [POLICY]: "blocked-by-policy",
  [NOT_HELD]: "cannot-start",
  [FINISHED_PATH_LEFT]: undefined,
  [PATH_UNREADABLE]: "path-unreadable",
  [NOT_GENUINE]: "not-genuine",
  [NOT_CHECKED]: "could-not-check",
  [NO_ANSWER]: "check-too-long",
};

const GROUP_POLICY = "Software\\Policies\\Microsoft\\Windows\\PowerShell";
const PC_POLICY = "Software\\Microsoft\\PowerShell\\1\\ShellIds\\Microsoft.PowerShell";
/** How long Windows lets a person's variable be: 32,767 characters, with the one that ends it. */
const MAX_PATH_TEXT = 32_766;
const RESTRICTIONS = "Software\\Policies\\Microsoft\\Windows\\Safer\\CodeIdentifiers";

/** Who signs the script. The certificate is another with nearly every version, so it isn't named. */
const SIGNER = "OpenAI OpCo, LLC";

/**
 * The holder's code for the script at `path`, whose SHA-256 is `sum`, in the job `job`: fixed but for those, with
 * single quotes only. The script runs in PowerShell's outermost scope, as it does for a person, and
 * could set any variable there. So what the holder needs after it is in one that can't be changed.
 */
const holder = (path: string, sum: string, job: string) =>
  [
    "$ErrorActionPreference='Stop'",
    // A 32-bit PowerShell reads another place for the PC's own policy.
    `if ([IntPtr]::Size -ne 8) {exit ${NOT_HELD}}`,
    // Where application control limits scripts, PowerShell limits the session.
    `if ($ExecutionContext.SessionState.LanguageMode -ne 'FullLanguage') {exit ${POLICY}}`,
    "try {",
    ...callsOf(
      ...(["RegOpenKeyExW", "SendMessageTimeoutW"] as const),
      ...JOB_CALLS,
      ...WITHDRAWN_CALLS,
    ),
    `} catch {exit ${NOT_HELD}}`,
    ...inJob(job),
    "try {",
    // HKEY_LOCAL_MACHINE and HKEY_CURRENT_USER. Only "no such key" (2, 3) is none there.
    "$open={param($root,$path)",
    "$key=[IntPtr]::Zero",
    "$opened=$k::RegOpenKeyExW([IntPtr]::new($root),$path,0,0x20019,[ref]$key)",
    "if (2,3 -contains $opened) {return}",
    `if ($opened -ne 0) {exit ${NOT_CHECKED}}`,
    "[Microsoft.Win32.RegistryKey]::FromHandle([Microsoft.Win32.SafeHandles.SafeRegistryHandle]::new($key,$true))",
    "}",
    // On a PC that has none, Windows keeps one switch of these there, off. Any other value there, and
    // one that isn't read as a number that says off, is no clear answer.
    "foreach ($root in -2147483646,-2147483647) {",
    `$rules=& $open $root '${RESTRICTIONS}'`,
    "if (!$rules) {continue}",
    `if ($rules.SubKeyCount -gt 0) {exit ${NOT_CHECKED}}`,
    "foreach ($name in $rules.GetValueNames()) {",
    `if ($name -ne 'AuthenticodeEnabled' -or [string]$rules.GetValueKind($name) -ne 'DWord' -or $rules.GetValue($name) -ne 0) {exit ${NOT_CHECKED}}`,
    "}",
    "}",
    // Each place a policy for the whole PC or from its managers is kept. PowerShell calls one it
    // can't read unset and one it doesn't know restricted, so each place is read here too, and a no
    // is a no only where a value says so.
    `foreach ($at in @('MachinePolicy',-2147483646,'${GROUP_POLICY}'),@('UserPolicy',-2147483647,'${GROUP_POLICY}'),@('LocalMachine',-2147483646,'${PC_POLICY}')) {`,
    "$says=[string](Get-ExecutionPolicy -Scope $at[0])",
    `if ($says -eq 'AllSigned' -or ($says -eq 'RemoteSigned' -and $at[0] -ne 'LocalMachine')) {exit ${POLICY}}`,
    "$policy=& $open $at[1] $at[2]",
    "if (!$policy -and $says -eq 'Undefined') {continue}",
    `if (!$policy) {exit ${NOT_CHECKED}}`,
    "$on=[string]$policy.GetValue('EnableScripts')",
    "$named=[string]$policy.GetValue('ExecutionPolicy')",
    // .NET names the same value either way.
    `if ('Restricted','Default' -contains $says -and ($on -eq '0' -or $named -eq 'Restricted')) {exit ${POLICY}}`,
    `if ('Undefined','Unrestricted','Bypass','RemoteSigned' -notcontains $says) {exit ${NOT_CHECKED}}`,
    `if ($says -eq 'Undefined' -and @($policy.GetValueNames() | Where-Object {'EnableScripts','ExecutionPolicy' -contains $_}).Count -gt 0) {exit ${NOT_CHECKED}}`,
    "}",
    `} catch {exit ${NOT_CHECKED}}`,
    // Read once, from a file nobody can change until its signature is checked: what is compared is
    // what runs, whatever becomes of the file.
    "try {",
    `$path=${quoted(path)}`,
    "$file=[IO.File]::Open($path,'Open','Read','Read')",
    "$bytes=[IO.File]::ReadAllBytes($path)",
    "$sum=[BitConverter]::ToString([Security.Cryptography.SHA256CryptoServiceProvider]::new().ComputeHash($bytes)).Replace('-','')",
    `if ($sum -ne '${sum}') {exit ${NOT_GENUINE}}`,
    "$text=[Text.UTF8Encoding]::new($false,$true).GetString($bytes).TrimStart([char]0xFEFF)",
    `} catch {exit ${NOT_HELD}}`,
    // A withdrawn certificate first, as Windows has no clear status for a signature with one. Of the
    // status its word alone: the message beside it names the folder. Any but these is no clear answer.
    "try {",
    ...WITHDRAWN,
    `if ($trust -eq 'withdrawn') {exit ${NOT_GENUINE}}`,
    "$signed=Get-AuthenticodeSignature -LiteralPath $path",
    `if ('NotSigned','HashMismatch','NotTrusted' -contains $signed.Status) {exit ${NOT_GENUINE}}`,
    `if ($signed.Status -ne 'Valid') {exit ${NOT_CHECKED}}`,
    `if (![string]::Equals($signed.SignerCertificate.GetNameInfo('SimpleName',$false),'${SIGNER}','Ordinal')) {exit ${NOT_GENUINE}}`,
    `if ($trust -eq 'unknown') {exit ${NO_ANSWER}}`,
    `if ($trust -ne 'good') {exit ${NOT_CHECKED}}`,
    "$file.Close()",
    `} catch {exit ${NOT_CHECKED}}`,
    // The script's own variables, for it alone.
    ...Object.entries(CODEX.env).map(([name, value]) => `$env:${name}='${value}'`),
    // The person's own PATH as it is stored, never the PC's. With the script's folder in front where it
    // isn't on it yet, in the kind it has, the script finds it there and writes nothing. As for the
    // script, only an expandable text has variables to fill in. `Theirs` is the same text as a script
    // would write it back: the same .NET fills in the variables of the same process.
    "try {",
    "$key=[Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment',$true)",
    // None there, an empty one and one that can't be read are three things: .NET brings the last as
    // what is given for it, here nothing, or with characters that no PATH has.
    "$read={param($key)",
    "if ($key.GetValueNames() -notcontains 'Path') {return @{Text='';Kind=''}}",
    "$kind=[string]$key.GetValueKind('Path')",
    "if ('String','ExpandString' -notcontains $kind) {throw 'not text'}",
    "$text=$key.GetValue('Path',$null,'DoNotExpandEnvironmentNames')",
    "if ($text -isnot [string] -or $text.Contains([string][char]0)) {throw 'not read'}",
    "@{Text=$text;Kind=$kind}",
    "}",
    // Only over the very PATH `$was`, read again right before.
    "$write={param($key,$read,$was,$text,$kind)",
    "$now=& $read $key",
    "if ($now.Kind -ne $was.Kind -or ![string]::Equals($now.Text,$was.Text,'Ordinal')) {throw 'changed'}",
    "if ($kind) {$key.SetValue('Path',$text,$kind)} else {$key.DeleteValue('Path')}",
    "}",
    "$was=& $read $key",
    "$bin=Join-Path $env:LOCALAPPDATA 'Programs\\OpenAI\\Codex\\bin'",
    "$filled=if ($was.Kind -eq 'ExpandString') {[Environment]::ExpandEnvironmentVariables($was.Text)} else {$was.Text}",
    "$theirs=if ([string]::IsNullOrWhiteSpace($filled)) {$bin} else {$bin+';'+$filled}",
    "$ours=if ($was.Text -eq '') {$bin} else {$bin+';'+$was.Text}",
    "$adds=@($filled.Split(';') | ForEach-Object {$_.TrimEnd('\\')}) -notcontains $bin",
    `if ($adds -and ($ours.Length -gt ${MAX_PATH_TEXT} -or $theirs.Length -gt ${MAX_PATH_TEXT})) {throw 'too long'}`,
    "Set-Variable clawtrate @{Text=$text;Key=$key;Read=$read;Write=$write;Was=$was;Kind=$(if ($was.Kind) {$was.Kind} else {'String'});Theirs=$theirs;Ours=$ours;Bin=$bin;Adds=$adds;Native=$k;Done=$false} -Option Constant",
    "if ($adds) {& $write $key $read $was $ours $clawtrate.Kind}",
    `} catch {exit ${PATH_UNREADABLE}}`,
    "try {try {",
    // As in a person's own PowerShell: an error the script doesn't stop on doesn't stop it.
    "$ErrorActionPreference='Continue'",
    "Invoke-Expression $clawtrate.Text",
    "$clawtrate.Done=$true",
    // Also where the script fails, or ends PowerShell with `exit`.
    "} finally {",
    "$ErrorActionPreference='Stop'",
    "try {",
    // Any text or kind but these is somebody's own change, and stays. What fails is tried once more a
    // second later, with the key opened anew.
    "foreach ($ctTry in 1,2) {try {",
    "$ctKey=if ($ctTry -eq 1) {$clawtrate.Key} else {[Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment',$true)}",
    "$ctNow=& $clawtrate.Read $ctKey",
    // A script that wrote it back as plain text, with its variables filled in, all the same.
    "if ($clawtrate.Kind -eq 'ExpandString' -and $ctNow.Kind -eq 'String' -and [string]::Equals($ctNow.Text,$clawtrate.Theirs,'Ordinal')) {",
    "& $clawtrate.Write $ctKey $clawtrate.Read $ctNow $clawtrate.Ours $clawtrate.Kind",
    "$ctNow=@{Text=$clawtrate.Ours;Kind=$clawtrate.Kind}",
    "}",
    "$ctOurs=$ctNow.Kind -eq $clawtrate.Kind -and [string]::Equals($ctNow.Text,$clawtrate.Ours,'Ordinal')",
    // A PATH that had variables and is plain text in any other way: whose text that is can't be told,
    // so it stays, and that is said.
    "if ($clawtrate.Kind -eq 'ExpandString' -and $clawtrate.Was.Text.Contains('%') -and $ctNow.Kind -eq 'String') {throw 'plain text'}",
    // After a failed install that left no such folder, the PATH is as it was.
    "if ($clawtrate.Adds -and $ctOurs -and !$clawtrate.Done -and ![IO.Directory]::Exists($clawtrate.Bin)) {",
    "& $clawtrate.Write $ctKey $clawtrate.Read $ctNow $clawtrate.Was.Text $clawtrate.Was.Kind",
    "} elseif ($ctOurs) {",
    // Tells every window that the environment changed, as a script's own write does:
    // WM_SETTINGCHANGE to HWND_BROADCAST, a second at most for each that doesn't answer.
    "[void]$clawtrate.Native::SendMessageTimeoutW([IntPtr]::new(0xffff),0x1A,[IntPtr]::Zero,'Environment',0,1000,[IntPtr]::Zero)",
    "}",
    "break",
    "} catch {if ($ctTry -eq 2) {throw}; Start-Sleep 1}}",
    `} catch {if ($clawtrate.Done) {exit ${FINISHED_PATH_LEFT}}; exit ${FAILED_PATH_LEFT}}`,
    "}} catch {exit 1}",
    `exit ${FINISHED}`,
  ].join("\n");

const FILE = "install.ps1";

/** The script fetched and kept, and the holder to start. */
const prepare: WindowsInstall["prepare"] = async (attempt) => {
  const { folder, windows, get, after, over } = attempt;
  const { powershell, env } = windows;
  // On a PATH that holds variables it would be read as one.
  if (env.LOCALAPPDATA!.includes("%")) return "cannot-start";
  const job = await makeJob(attempt);
  if (typeof job === "string") return job;
  let bytes: Uint8Array;
  try {
    bytes = await fetchInstaller(CODEX, after, get, undefined, over);
    // Bytes that aren't text are refused, not guessed at.
    new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return "download-failed";
  }
  // A full disk's error is the frame's to answer.
  const path = join(folder, FILE);
  await writeFile(path, bytes, { flag: "wx", signal: over });
  const sum = createHash("sha256").update(bytes).digest("hex");
  return {
    launch: {
      command: powershell,
      args: [...POWERSHELL_ARGS, holder(path, sum, job.name)],
    },
    job,
    failed({ code }) {
      if (code === FINISHED_PATH_LEFT || code === FAILED_PATH_LEFT) attempt.pathLeft();
      return code !== null && code in ENDS ? ENDS[code] : "installer-failed";
    },
    // The checks are the holder's, and Node doesn't say whether a policy keeps it from starting.
    notStarted: "could-not-check",
  };
};

/** Codex's install (`WINDOWS_INSTALLS`). */
export const installCodex: WindowsInstall = { files: [FILE], prepare };

// What the installs on Windows ask Windows PowerShell, and the lines of its own text for that. Those
// have single quotes only, as a double one would be cut up on its way through a command line.
import { isFull } from "../record-copy.ts";
import type { InstallReason, WindowsAttempt } from "./install-windows.ts";
import type { AwayChild } from "./setup.ts";

/** How a PowerShell is started with a text of its own after these. */
export const POWERSHELL_ARGS = ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command"] as const;

type Asker = Pick<WindowsAttempt, "windows" | "now" | "after" | "over" | "talk">;

/**
 * Starts PowerShell with `code`, in the install's folder: the first line it says within `ms`, and
 * none when it took longer (`late`) or Windows won't start it.
 */
export async function ask(at: Asker, code: string, ms: number) {
  const until = at.now() + ms;
  const launch = {
    command: at.windows.powershell,
    args: [...POWERSHELL_ARGS, code],
  };
  let program: AwayChild;
  try {
    program = at.talk(launch, (line) => line.trim() || undefined);
  } catch (error) {
    if (isFull(error) || at.over.aborted) throw error;
    return { said: undefined, late: false };
  }
  let late = false;
  let cancel = (): void => {};
  // Settled before the program is told to end: what it says after that counts for nothing.
  const over = new Promise<undefined>((resolve) => {
    const end = (): void => resolve(undefined);
    at.over.addEventListener("abort", end, { once: true });
    cancel = at.after(ms, () => {
      late = true;
      end();
      void program.end().catch(() => {});
    });
  });
  const said = await Promise.race([over, program.address]);
  cancel();
  // Its time counts by the clock too, as the timer can come late.
  late ||= at.now() >= until;
  return { said: late ? undefined : said, late, program };
}

/** Why an install stops where a question had no answer. */
export const unanswered = (late: boolean) => (late ? "check-too-long" : "could-not-check");

/** Windows' own calls these lines make: where each is, what it gives back and what it takes. */
const CALLS = {
  CreateJobObjectW: ["kernel32", "[IntPtr]", "[IntPtr],[String]"],
  OpenJobObjectW: ["kernel32", "[IntPtr]", "[UInt32],[Boolean],[String]"],
  QueryInformationJobObject: [
    "kernel32",
    "[Boolean]",
    "[IntPtr],[Int32],[IntPtr],[UInt32],[IntPtr]",
  ],
  TerminateJobObject: ["kernel32", "[Boolean]", "[IntPtr],[UInt32]"],
  CloseHandle: ["kernel32", "[Boolean]", "[IntPtr]"],
  SetInformationJobObject: ["kernel32", "[Boolean]", "[IntPtr],[Int32],[IntPtr],[UInt32]"],
  AssignProcessToJobObject: ["kernel32", "[Boolean]", "[IntPtr],[IntPtr]"],
  GetCurrentProcess: ["kernel32", "[IntPtr]", ""],
  RegOpenKeyExW: [
    "advapi32",
    "[Int32]",
    "[IntPtr],[String],[UInt32],[UInt32],[IntPtr].MakeByRefType()",
  ],
  SendMessageTimeoutW: [
    "user32",
    "[IntPtr]",
    "[IntPtr],[UInt32],[IntPtr],[String],[UInt32],[UInt32],[IntPtr]",
  ],
  WinVerifyTrust: ["wintrust", "[Int32]", "[IntPtr],[IntPtr],[IntPtr]"],
  WTHelperProvDataFromStateData: ["wintrust", "[IntPtr]", "[IntPtr]"],
  WTHelperGetProvSignerFromChain: ["wintrust", "[IntPtr]", "[IntPtr],[UInt32],[Boolean],[UInt32]"],
} as const;

/** The calls whose error is kept, for `GetLastWin32Error`: a job that's there is told from none by it. */
const KEEPS_ERROR: readonly string[] = ["CreateJobObjectW", "OpenJobObjectW"];

/**
 * Lines that make `$k`, whose methods are the calls `names`. It is made in memory: `Add-Type` would
 * compile it with a program of its own, in a folder of the person's.
 */
export const callsOf = (
  ...names: readonly (keyof typeof CALLS | "CreateJobObjectW")[]
): string[] => [
  "$t=[AppDomain]::CurrentDomain.DefineDynamicAssembly([Reflection.AssemblyName]::new('ClawtrateInstall'),'Run').DefineDynamicModule('ClawtrateInstall').DefineType('Calls','Public, Class')",
  "$d=[Runtime.InteropServices.DllImportAttribute]",
  ...names.map((name) => {
    const [dll, returns, takes] = CALLS[name];
    if (KEEPS_ERROR.includes(name))
      return `$t.DefineMethod('${name}','Public, Static, PinvokeImpl',${returns},[Type[]]@(${takes})).SetCustomAttribute([Reflection.Emit.CustomAttributeBuilder]::new($d.GetConstructor([Type[]]@([String])),[Object[]]@('${dll}.dll'),[Reflection.FieldInfo[]]@($d.GetField('SetLastError'),$d.GetField('CharSet')),[Object[]]@($true,[Runtime.InteropServices.CharSet]::Unicode)))`;
    return `$t.DefinePInvokeMethod('${name}','${dll}.dll','Public, Static, PinvokeImpl','Standard',${returns},[Type[]]@(${takes}),'Winapi','Unicode').SetImplementationFlags('PreserveSig')`;
  }),
  "$k=$t.CreateType()",
];

/** How long the first question may take: PowerShell's first start for a person can be half a minute. */
export const MAY_INSTALL_MS = 2 * 60_000;

// The ends that the engine's own lines give a PowerShell, far from any that a program or Windows has.
// 0 is none of them: a PowerShell that something else ended can have it.
export const OWN = 0x43540000;
/** The installer ran to its good end. */
export const FINISHED = OWN + 76;
/** It didn't get into its job, or nothing could be got ready for it: nothing of it ran. */
export const NOT_HELD = OWN + 78;
/** Windows counts no program in the job any more. */
export const JOB_EMPTY = OWN + 90;

/** What the check of an installer ends with, in the PowerShell that then runs it. */
export const NOT_GENUINE = OWN + 82;
export const NOT_CHECKED = OWN + 83;
export const NO_ANSWER = OWN + 85;
export const CHECK_ENDS: Readonly<Record<number, InstallReason>> = {
  [NOT_HELD]: "cannot-start",
  [NOT_GENUINE]: "not-genuine",
  [NOT_CHECKED]: "could-not-check",
  [NO_ANSWER]: "check-too-long",
};

/** `$active`, run with a job or with none for its own, brings how many programs Windows counts in it. */
const ACTIVE = [
  "$active={param($in)",
  "$room=[Runtime.InteropServices.Marshal]::AllocHGlobal(48)",
  // JOBOBJECT_BASIC_ACCOUNTING_INFORMATION, its ActiveProcesses at offset 40.
  "if (!$k::QueryInformationJobObject($in,1,$room,48,[IntPtr]::Zero)) {throw 'no count'}",
  "[Runtime.InteropServices.Marshal]::ReadInt32($room,40)",
  "}",
];

/**
 * Asked before anything is downloaded. An installer isn't given an administrator's rights. And a
 * policy that limits PowerShell's language leaves it nothing to check one with.
 *
 * It then makes the job that the installer has to be in, and holds it from outside. Nobody can know
 * its name before, and one that is there already is refused. Windows ends all that is in the job when
 * this PowerShell ends, however that is. But Windows only tells them to end, so once the engine writes
 * a line, or is gone, this ends the job itself and says `JOB_EMPTY` only when nothing is left in it.
 */
const MAY_INSTALL = [
  "$ErrorActionPreference='Stop'",
  "if ($ExecutionContext.SessionState.LanguageMode -ne 'FullLanguage') {'limited'; exit}",
  "$me=[Security.Principal.WindowsIdentity]::GetCurrent()",
  "if ([Security.Principal.WindowsPrincipal]::new($me).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {'administrator'; exit}",
  "$null=Get-Command Get-AuthenticodeSignature",
  ...callsOf(
    ...(["CreateJobObjectW", "SetInformationJobObject"] as const),
    ...(["QueryInformationJobObject", "TerminateJobObject"] as const),
  ),
  ...ACTIVE,
  "$random=[byte[]]::new(16)",
  "[Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($random)",
  "$name='Local\\Clawtrate-'+[BitConverter]::ToString($random).Replace('-','')",
  "$job=$k::CreateJobObjectW([IntPtr]::Zero,$name)",
  // ERROR_ALREADY_EXISTS.
  "$taken=[Runtime.InteropServices.Marshal]::GetLastWin32Error() -eq 183",
  // JOBOBJECT_EXTENDED_LIMIT_INFORMATION, its LimitFlags at offset 16: kill on job close.
  "$limits=[Runtime.InteropServices.Marshal]::AllocHGlobal(144)",
  "for ($i=0; $i -lt 144; $i++) {[Runtime.InteropServices.Marshal]::WriteByte($limits,$i,0)}",
  "[Runtime.InteropServices.Marshal]::WriteInt32($limits,16,0x2000)",
  "if ($taken -or $job -eq [IntPtr]::Zero -or !$k::SetInformationJobObject($job,9,$limits,144)) {'no-job'; exit}",
  "'can '+$name",
  "[void][Console]::In.ReadLine()",
  "[void]$k::TerminateJobObject($job,1)",
  "while ((& $active $job) -gt 0) {Start-Sleep -Milliseconds 50}",
  `exit ${JOB_EMPTY}`,
].join("\n");

/** The job that an installer runs in, and the PowerShell that holds it. */
export interface Job {
  readonly name: string;
  readonly holder: AwayChild;
}

/** The job for the install, or why no agent can be installed here as it is. */
export async function makeJob(at: Asker): Promise<Job | InstallReason> {
  const { said, late, program } = await ask(at, MAY_INSTALL, MAY_INSTALL_MS);
  const name = /^can (Local\\Clawtrate-[0-9A-F]{32})$/u.exec(said?.trim() ?? "")?.[1];
  if (name !== undefined) return { name, holder: program! };
  if (said === "administrator") return "as-administrator";
  if (said === "no-job") return "cannot-start";
  return said === "limited" ? "blocked-by-policy" : unanswered(late);
}

/**
 * Whether Windows has no job `name` any more. Its name goes with the last hold on it, and then Windows
 * ends all that is in it, which no program can leave. Nobody counts them, so one may still be there for
 * a moment, such as until a write to the disk is done, but none runs on. What asks lets go of the job
 * before it answers, and is ended and waited for, `ms` at most: while it runs the answer is no.
 */
export async function isJobGone(at: Asker, name: string, ms: number): Promise<boolean> {
  const code = [
    "$ErrorActionPreference='Stop'",
    ...callsOf("OpenJobObjectW", "CloseHandle"),
    // JOB_OBJECT_QUERY, and ERROR_FILE_NOT_FOUND.
    `$job=$k::OpenJobObjectW(4,$false,'${name}')`,
    "$none=[Runtime.InteropServices.Marshal]::GetLastWin32Error() -eq 2",
    "if ($job -ne [IntPtr]::Zero) {[void]$k::CloseHandle($job)}",
    "if ($job -eq [IntPtr]::Zero -and $none) {'gone'} else {'there'}",
  ].join("\n");
  const { said, program } = await ask(at, code, MAY_INSTALL_MS);
  if (program === undefined) return false;
  void program.end().catch(() => {});
  let cancel = (): void => {};
  const late = new Promise<boolean>((resolve) => (cancel = at.after(ms, () => resolve(false))));
  const ended = await Promise.race([program.exited.then(() => true), late]);
  cancel();
  return ended && said === "gone";
}

/** The calls that `inJob` and `SETTLES` make. */
export const JOB_CALLS = [
  ...(["OpenJobObjectW", "AssignProcessToJobObject", "GetCurrentProcess"] as const),
  ...(["CloseHandle", "QueryInformationJobObject"] as const),
] as const;

/**
 * Lines that put the PowerShell they run in into the job `name`, and with it all it starts: first of
 * all, or it ends. It keeps no hold on the job itself, which would then outlast its holder.
 */
export const inJob = (name: string): readonly string[] => [
  "try {",
  // JOB_OBJECT_ASSIGN_PROCESS.
  `$job=$k::OpenJobObjectW(1,$false,'${name}')`,
  `if ($job -eq [IntPtr]::Zero -or !$k::AssignProcessToJobObject($job,$k::GetCurrentProcess()) -or !$k::CloseHandle($job)) {exit ${NOT_HELD}}`,
  `} catch {exit ${NOT_HELD}}`,
];

/** Lines that give what an installer left running five seconds to end by itself. */
export const SETTLES: readonly string[] = [
  ...ACTIVE,
  "for ($i=0; $i -lt 50 -and (& $active ([IntPtr]::Zero)) -gt 1; $i++) {Start-Sleep -Milliseconds 100}",
];

/** `text` as a string in PowerShell's own text, where a typographic quote ends one as well. */
export const quoted = (text: string) => `'${text.replaceAll(/['\u2018-\u201b]/gu, "$&$&")}'`;

/** How long each question to Windows about a signature may take. */
export const WITHDRAWN_MS = 60_000;

/**
 * Lines that make `$soon`, which runs a piece of code with `$k` and `$path` in a thread of its own, as a
 * question to Windows can hang: what hangs there ends with this PowerShell. It brings the text that the
 * code does; `unknown`, when that took too long; or `unclear`, after an error.
 */
const SOON: readonly string[] = [
  "$soon={param($code)",
  "$ask=[PowerShell]::Create().AddScript($code).AddArgument($k).AddArgument($path)",
  "$asked=$ask.BeginInvoke()",
  `if (!$asked.AsyncWaitHandle.WaitOne(${WITHDRAWN_MS})) {return 'unknown'}`,
  "try {[string]$ask.EndInvoke($asked)} catch {'unclear'}",
  "}",
];

/** The calls that `WITHDRAWN` makes. */
export const WITHDRAWN_CALLS = [
  "WinVerifyTrust",
  "WTHelperProvDataFromStateData",
  "WTHelperGetProvSignerFromChain",
] as const;

/**
 * Lines that ask Windows whether a certificate behind the signature of the file `$path` was withdrawn,
 * which `Get-AuthenticodeSignature` doesn't. `$trust` is then `withdrawn`; `unknown`, when the lookup
 * brought no answer in time; `good`; or `other`, when Windows doesn't trust the signature at all.
 * Windows calls a signature trusted also when a lookup brought nothing. So its word isn't enough:
 * every certificate of the chain but the root has to have been looked up and found good. The structures
 * are a 64-bit Windows'.
 */
export const WITHDRAWN: readonly string[] = [
  ...SOON,
  "$asks={param($k,$path)",
  "$ErrorActionPreference='Stop'",
  "$m=[Runtime.InteropServices.Marshal]",
  "$room={param($size) $at=$m::AllocHGlobal($size); for ($i=0; $i -lt $size; $i++) {$m::WriteByte($at,$i,0)}; $at}",
  // WINTRUST_ACTION_GENERIC_VERIFY_V2, then WINTRUST_FILE_INFO with the path.
  "$action=& $room 16",
  "$m::Copy([Guid]::new('00AAC56B-CD44-11D0-8CC2-00C04FC295EE').ToByteArray(),0,$action,16)",
  "$file=& $room 32",
  "$m::WriteInt32($file,0,32)",
  "$m::WriteIntPtr($file,8,$m::StringToHGlobalUni($path))",
  // WINTRUST_DATA: its size, no window, look up the whole chain, a file, and keep what was found.
  "$data=& $room 88",
  "foreach ($set in @(0,88),@(24,2),@(28,1),@(32,1),@(48,1)) {$m::WriteInt32($data,$set[0],$set[1])}",
  "$m::WriteIntPtr($data,40,$file)",
  "try {",
  "$said=$k::WinVerifyTrust([IntPtr]::new(-1),$action,$data)",
  // CERT_E_REVOKED, and CERT_E_REVOCATION_FAILURE: a lookup without an answer.
  "if ($said -eq -2146762484) {return 'withdrawn'}",
  "if ($said -eq -2146762482) {return 'unknown'}",
  "if ($said -ne 0) {return 'other'}",
  // CRYPT_PROVIDER_SGNR, its chain, the first simple chain in that, and its certificates.
  "$signer=$k::WTHelperGetProvSignerFromChain($k::WTHelperProvDataFromStateData($m::ReadIntPtr($data,56)),0,$false,0)",
  "$chain=$m::ReadIntPtr($m::ReadIntPtr($m::ReadIntPtr($signer,56),16))",
  "$count=$m::ReadInt32($chain,12)",
  "if ($count -lt 2) {return 'other'}",
  "$results=for ($i=0; $i -lt $count-1; $i++) {",
  // CERT_REVOCATION_INFO, which isn't there when nobody asked.
  "$info=$m::ReadIntPtr($m::ReadIntPtr($m::ReadIntPtr($chain,16),8*$i),24)",
  "if ($info -eq [IntPtr]::Zero) {1} else {$m::ReadInt32($info,4)}",
  "}",
  // CRYPT_E_REVOKED, whatever the date: Windows lets one pass that was withdrawn after the signing.
  "if ($results -contains -2146885616) {return 'withdrawn'}",
  "if (@($results | Where-Object {$_ -ne 0}).Count -gt 0) {return 'unknown'}",
  "'good'",
  "} finally {",
  "$m::WriteInt32($data,48,2)",
  "[void]$k::WinVerifyTrust([IntPtr]::new(-1),$action,$data)",
  "}",
  "}",
  "$trust=& $soon $asks",
];

/**
 * Lines that go on only where the file `$path`, held open by then, has a good signature by `signer`. They
 * then leave the file `checked`, before anything of the installer's runs.
 * A withdrawn certificate first, as Windows has no clear status for a signature with one. Of the status
 * its word alone: the message beside it names the folder. Any but these is no clear answer, and after a
 * lookup without one it's that which the person reads.
 */
export const signedBy = (signer: string, checked: string): readonly string[] => [
  "try {",
  ...WITHDRAWN,
  `if ($trust -eq 'withdrawn') {exit ${NOT_GENUINE}}`,
  "$signs={param($k,$path)",
  "$signed=Get-AuthenticodeSignature -LiteralPath $path",
  "$by=if ($signed.SignerCertificate) {$signed.SignerCertificate.GetNameInfo('SimpleName',$false)}",
  "[string]$signed.Status+' '+$by",
  "}",
  "$status,$by=(& $soon $signs) -split ' ',2",
  `if ('NotSigned','HashMismatch','NotTrusted' -contains $status) {exit ${NOT_GENUINE}}`,
  `if ($status -eq 'Valid' -and ![string]::Equals($by,${quoted(signer)},'Ordinal')) {exit ${NOT_GENUINE}}`,
  `if ($trust -eq 'unknown' -or $status -eq 'unknown') {exit ${NO_ANSWER}}`,
  `if ($trust -ne 'good' -or $status -ne 'Valid') {exit ${NOT_CHECKED}}`,
  `} catch {exit ${NOT_CHECKED}}`,
  `try {[IO.File]::WriteAllText(${quoted(checked)},'')} catch {exit ${NOT_HELD}}`,
];

// What the installs on Windows ask Windows PowerShell, and the lines of its own text for that. Those
// have single quotes only, as a double one would be cut up on its way through a command line.
import { isFull } from "../record-copy.ts";
import type { WindowsAttempt } from "./install-windows.ts";
import type { AwayChild } from "./setup.ts";

/** How a PowerShell is started with a text of its own after these. */
export const POWERSHELL_ARGS = ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command"] as const;

/**
 * Starts PowerShell with `code`, in the install's folder: the first line it says within `ms`, and
 * none when it took longer (`late`) or Windows won't start it.
 */
export async function ask(at: WindowsAttempt, code: string, ms: number) {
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

/** How long the first question may take: PowerShell's first start for a person can be half a minute. */
export const MAY_INSTALL_MS = 2 * 60_000;

/**
 * Asked before anything is downloaded. An installer isn't given an administrator's rights. And a
 * policy that limits PowerShell's language leaves it nothing to check one with.
 */
const MAY_INSTALL = [
  "$ErrorActionPreference='Stop'",
  "if ($ExecutionContext.SessionState.LanguageMode -ne 'FullLanguage') {'limited'; exit}",
  "$me=[Security.Principal.WindowsIdentity]::GetCurrent()",
  "if ([Security.Principal.WindowsPrincipal]::new($me).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {'administrator'; exit}",
  "$null=Get-Command Get-AuthenticodeSignature",
  "'can'",
].join("\n");

/** Why no agent can be installed here as it is; undefined when one can. */
export async function whyNot(at: WindowsAttempt) {
  const { said, late } = await ask(at, MAY_INSTALL, MAY_INSTALL_MS);
  if (said === "can") return undefined;
  if (said === "administrator") return "as-administrator";
  return said === "limited" ? "blocked-by-policy" : unanswered(late);
}

/** Windows' own calls these lines make: where each is, what it gives back and what it takes. */
const CALLS = {
  CreateJobObjectW: ["kernel32", "[IntPtr]", "[IntPtr],[IntPtr]"],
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

/**
 * Lines that make `$k`, whose methods are the calls `names`. It is made in memory: `Add-Type` would
 * compile it with a program of its own, in a folder of the person's.
 */
export const callsOf = (...names: readonly (keyof typeof CALLS)[]): string[] => [
  "$t=[AppDomain]::CurrentDomain.DefineDynamicAssembly([Reflection.AssemblyName]::new('ClawtrateInstall'),'Run').DefineDynamicModule('ClawtrateInstall').DefineType('Calls','Public, Class')",
  ...names.map((name) => {
    const [dll, returns, takes] = CALLS[name];
    return `$t.DefinePInvokeMethod('${name}','${dll}.dll','Public, Static, PinvokeImpl','Standard',${returns},[Type[]]@(${takes}),'Winapi','Unicode').SetImplementationFlags('PreserveSig')`;
  }),
  "$k=$t.CreateType()",
];

/** How long Windows may look up whether a certificate was withdrawn: well within the whole check. */
export const WITHDRAWN_MS = 60_000;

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
  // In a thread of its own, as a lookup can hang: what hangs there ends with this PowerShell.
  "$ask=[PowerShell]::Create().AddScript($asks).AddArgument($k).AddArgument($path)",
  "$asked=$ask.BeginInvoke()",
  `$trust=if ($asked.AsyncWaitHandle.WaitOne(${WITHDRAWN_MS})) {[string]$ask.EndInvoke($asked)} else {'unknown'}`,
];

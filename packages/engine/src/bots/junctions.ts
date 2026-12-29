// Windows: the junctions a bot's skills need, made through Windows' own calls on open folders.
//
// A link there needs Developer Mode or an administrator, so the link made is a junction, which any
// account may make. Node makes one only by path, in three steps: a new folder, the folder opened
// again by name and set as a junction, and on failure the folder removed by name. Between two
// steps the bot's agent can put an entry of its own at the name, and that entry would be changed
// or removed. So the engine does not make them through Node. It starts Windows PowerShell, which
// every Windows has, from the folder the kernel says Windows started from, with the fixed script
// below and no path in its command line; the bot's folder goes in an environment variable, and
// what to make as lines of ASCII words on standard input. It runs only when a place lacks
// something, once for both places, and the engine waits for it without stopping its other work.
//
// The script opens the bot's folder by its path, without following a link there, and goes on only
// when it is the real folder the engine saw when its step began, its volume serial number and file
// index compared whole. It holds that folder until it ends, so every junction's target, which is
// spelled from the folder's path, stays inside it. Each folder of a place is opened in the one above
// it, never through a link, held until the script ends, and checked the same way; a missing one is
// made in the one above. A folder is taken only on a volume that keeps its file ids, with ids the
// volume gave it: a 64-bit file index that is the volume's whole file id, never 0 or all ones. A held
// folder is opened to pass through it, which Windows checks its sharing against, and shared for
// reading and writing but not for removal, so no other program can rename or remove it or a folder
// above it, while one that watches or lists it goes on; one that holds it open to rename or remove
// it, or sharing nothing, keeps it from being held. A junction's target, spelled from the bot's
// folder's path, is first opened the same way, one folder at a time from the bot's down to the
// skill's own, never through a link, and held with the place's folders: each must be the real
// folder the step read there, by its ids, or that junction is not made. So until the place ends,
// nothing at the target's path can be another folder, or a link out of the bot's. Each junction is
// a new folder made in the open place only when nothing is at its name, held sharing nothing and
// marked to go when its handle closes, which gives the script the only handle to it. The junction
// is set through that handle and the mark taken off; when either fails, or the script is stopped
// before, the handle's close removes that folder and nothing else. An entry already at a name is
// never opened for writing, so nothing that is there is changed, moved or removed. What a place
// lacks it says by name, and it ends its answer with `done`.
import { spawn } from "node:child_process";
import { realpathSync } from "node:fs";
import { join, resolve } from "node:path";

/** A folder as it was seen: its volume serial number and file index, whole. */
export interface SeenId {
  dev: bigint;
  ino: bigint;
}

/** The folders, in the bot's, that a skill link's target can be in. */
export type LinkFrom = "skills" | ".claude\\skills" | ".agents\\skills";

/** What a place lacks: its folders below the bot's, each as seen or null where missing, and links. */
export interface Lacking {
  parts: readonly string[];
  seen: readonly (SeenId | null)[];
  /**
   * Each link to make: its name, the folder of the bot's its target of that name is in, and each
   * folder from the bot's down to the target, as seen.
   */
  links: readonly { from: LinkFrom; name: string; source: readonly SeenId[] }[];
}

/** What came of a place: the names made, the names something was at, and whether it stopped. */
export interface Made {
  made: string[];
  taken: string[];
  stopped: boolean;
}

/**
 * How long the script may take. The first start of Windows PowerShell on a computer can take
 * seconds; past this it is stopped, the places are said, and the caller can defer its next try.
 */
export const JUNCTIONS_TIMEOUT_MS = 30_000;

/**
 * How long a run told to end, past its time or by its step's stop, is waited for before the step is
 * answered without it, every place stopped. Until that run has ended no other starts for the same
 * bot's folder, and the bot is not removed (`junctionsEnded`).
 */
export const JUNCTIONS_END_WAIT_MS = 5_000;

/** Each bot's folder whose last run has not ended, by its path as Windows compares paths. */
const running = new Map<string, Promise<void>>();
const runKey = (bot: string): string => resolve(bot).toLowerCase();

/**
 * Resolves true once no run for the bot's folder `bot` is left (at once when none is), or false
 * when `signal` stops the wait first.
 */
export function junctionsEnded(bot: string, signal?: AbortSignal): Promise<boolean> {
  const run = running.get(runKey(bot));
  if (run === undefined) return Promise.resolve(true);
  if (signal?.aborted) return Promise.resolve(false);
  return new Promise((settle) => {
    const stop = () => settle(false);
    signal?.addEventListener("abort", stop, { once: true });
    void run.then(() => {
      signal?.removeEventListener("abort", stop);
      settle(true);
    });
  });
}

/**
 * The longest line of an answer, in bytes: `changed`, a place's number, a base64 name of at most 255
 * UTF-16 units and the line's end. An answer holds a line at most for `bot`, each place, each link
 * and `done`; one longer is stopped.
 */
const ANSWER_LINE_MAX_BYTES = 700;

// Keep a name in one ASCII word even when it contains spaces or letters outside the console's code page.
const nameWord = (name: string): string =>
  /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)
    ? name
    : `~${Buffer.from(name, "utf16le").toString("base64")}`;

// Each ntdll call answers its status: negative on an error. NtCreateFile's options are always
// FILE_DIRECTORY_FILE, FILE_SYNCHRONOUS_IO_NONALERT and FILE_OPEN_REPARSE_POINT, and for a
// junction's new folder FILE_DELETE_ON_CLOSE too.
const SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
if ([IntPtr]::Size -ne 8) { throw 'not a 64-bit process' }
$type = [AppDomain]::CurrentDomain.DefineDynamicAssembly(
  [Reflection.AssemblyName]'SkillLinks', [Reflection.Emit.AssemblyBuilderAccess]::Run
).DefineDynamicModule('SkillLinks').DefineType('Nt', 'Public, Class')
$P = [IntPtr]; $U = [UInt32]; $B = [byte[]]
foreach ($call in @(
    @('NtCreateFile', @($P.MakeByRefType(), $U, $P, $B, $P, $U, $U, $U, $U, $P, $U)),
    @('NtFsControlFile', @($P, $P, $P, $P, $B, $U, $B, $U, $P, $U)),
    @('NtSetInformationFile', @($P, $B, $B, $U, $U)),
    @('NtQueryInformationFile', @($P, $B, $B, $U, $U)),
    @('NtQueryVolumeInformationFile', @($P, $B, $B, $U, $U)),
    @('NtClose', @($P)))) {
  $method = $type.DefinePInvokeMethod($call[0], 'ntdll.dll', 'Public, Static, PinvokeImpl',
    'Standard', [Int32], [Type[]]$call[1], 'Winapi', 'Unicode')
  $method.SetImplementationFlags('PreserveSig')
}
$Nt = $type.CreateType()
$M = [Runtime.InteropServices.Marshal]

# The folder 'name' in the open folder 'root', or at the whole path 'name' when 'root' is zero.
function Open([IntPtr]$root, [string]$name, [UInt32]$access, [UInt32]$share, [UInt32]$disposition,
    [UInt32]$options) {
  $chars = $M::StringToHGlobalUni($name)
  $text = $M::AllocHGlobal(16)
  $attributes = $M::AllocHGlobal(48)
  try {
    $M::WriteInt64($text, 0, 0)
    $M::WriteInt16($text, 0, [Int16]($name.Length * 2))
    $M::WriteInt16($text, 2, [Int16]($name.Length * 2))
    $M::WriteIntPtr($text, 8, $chars)
    for ($at = 0; $at -lt 48; $at += 8) { $M::WriteInt64($attributes, $at, 0) }
    $M::WriteInt32($attributes, 0, 48)
    $M::WriteIntPtr($attributes, 8, $root)
    $M::WriteIntPtr($attributes, 16, $text)
    # OBJ_CASE_INSENSITIVE, as Windows' own calls take a name.
    $M::WriteInt32($attributes, 24, 0x40)
    $handle = [IntPtr]::Zero
    $status = $Nt::NtCreateFile([ref]$handle, $access, $attributes, [byte[]]::new(16),
      [IntPtr]::Zero, 0, $share, $disposition, $options, [IntPtr]::Zero, 0)
    return @($status, $handle)
  } finally {
    $M::FreeHGlobal($attributes)
    $M::FreeHGlobal($text)
    $M::FreeHGlobal($chars)
  }
}

# Whether the open entry is a real folder, not a link, with ids its volume keeps, and with a 'dev'
# other than '-', the one with that volume serial number and file index. The volume must keep file
# ids (FILE_SUPPORTS_OPEN_BY_FILE_ID), and the 64-bit file index must be the whole 128-bit file id
# (FileIdInformation), so no two folders share it. A serial number of 0, or an index of 0 or all
# ones, is what a volume gives when it keeps none.
function IsSeen([IntPtr]$handle, [string]$dev, [string]$ino) {
  $io = [byte[]]::new(16)
  $tag = [byte[]]::new(8)
  if ($Nt::NtQueryInformationFile($handle, $io, $tag, 8, 35) -lt 0) { return $false }
  $kind = [BitConverter]::ToUInt32($tag, 0)
  if (($kind -band 0x10) -eq 0 -or ($kind -band 0x400) -ne 0) { return $false }
  $index = [byte[]]::new(8)
  $whole = [byte[]]::new(24)
  $volume = [byte[]]::new(128)
  $traits = [byte[]]::new(512)
  if ($Nt::NtQueryInformationFile($handle, $io, $index, 8, 6) -lt 0) { return $false }
  if ($Nt::NtQueryInformationFile($handle, $io, $whole, 24, 59) -lt 0) { return $false }
  if ($Nt::NtQueryVolumeInformationFile($handle, $io, $volume, 128, 1) -lt 0) { return $false }
  if ($Nt::NtQueryVolumeInformationFile($handle, $io, $traits, 512, 5) -lt 0) { return $false }
  $serial = [UInt64][BitConverter]::ToUInt32($volume, 8)
  $file = [BitConverter]::ToUInt64($index, 0)
  if (([BitConverter]::ToUInt32($traits, 0) -band 0x01000000) -eq 0) { return $false }
  if ($serial -eq 0 -or $file -eq 0 -or $file -eq [UInt64]::MaxValue) { return $false }
  if ([BitConverter]::ToUInt64($whole, 8) -ne $file -or [BitConverter]::ToUInt64($whole, 16) -ne 0) {
    return $false
  }
  if ($dev -eq '-') { return $true }
  return ($serial -eq [UInt64]::Parse($dev)) -and ($file -eq [UInt64]::Parse($ino))
}

# A junction's data: its target as \??\<path>, then as written.
function MountPoint([string]$target) {
  $sub = [Text.Encoding]::Unicode.GetBytes('\??\' + $target)
  $print = [Text.Encoding]::Unicode.GetBytes($target)
  $names = $sub.Length + 2 + $print.Length + 2
  $data = [byte[]]::new(16 + $names)
  [BitConverter]::GetBytes([UInt32]2684354563).CopyTo($data, 0)
  [BitConverter]::GetBytes([UInt16](8 + $names)).CopyTo($data, 4)
  [BitConverter]::GetBytes([UInt16]$sub.Length).CopyTo($data, 10)
  [BitConverter]::GetBytes([UInt16]($sub.Length + 2)).CopyTo($data, 12)
  [BitConverter]::GetBytes([UInt16]$print.Length).CopyTo($data, 14)
  $sub.CopyTo($data, 16)
  $print.CopyTo($data, 18 + $sub.Length)
  return , $data
}

$bot = $env:CLAWTRATE_SKILL_BOT
if ($bot -notmatch '^[A-Za-z]:\\' -or $bot.Contains('/')) { throw 'not a local folder' }
$lines = [Console]::In.ReadToEnd().Split([char]10)
$first = $lines[0].Trim().Split(' ')
# The bot's folder, held until the end as a place's folders are, to pass through and not for removal,
# so it cannot be renamed and another put at its path, where each junction's target points.
$opened = Open ([IntPtr]::Zero) ('\??\' + $bot) 0x001000A0 3 1 0x00200021
if ($opened[0] -lt 0) { [Console]::Out.WriteLine('bot'); [Console]::Out.WriteLine('done'); exit 0 }
$top = $opened[1]
if (-not (IsSeen $top $first[0] $first[1])) {
  [Console]::Out.WriteLine('bot')
  [Console]::Out.WriteLine('done')
  exit 0
}
$index = -1
$held = [Collections.Generic.List[IntPtr]]::new()
$parent = [IntPtr]::Zero
for ($line = 1; $line -lt $lines.Count; $line++) {
  $word = $lines[$line].Trim().Split(' ')
  if ($word[0] -ceq 'place') {
    for ($at = $held.Count - 1; $at -ge 0; $at--) { $null = $Nt::NtClose($held[$at]) }
    $held.Clear()
    $sources = @{}
    $index += 1
    $parent = $top
    # Each folder of the place, held shared for reading and writing but not for removal: one seen
    # must be that very folder; one missing is made, or taken when a real folder is there by now.
    for ($at = 1; $at -lt $word.Count; $at += 3) {
      $part = Open $parent $word[$at] 0x001000A6 3 $(if ($word[$at + 1] -eq '-') { 3 } else { 1 }) 0x00200021
      if ($part[0] -lt 0) { $parent = [IntPtr]::Zero; break }
      $held.Add($part[1])
      if (-not (IsSeen $part[1] $word[$at + 1] $word[$at + 2])) { $parent = [IntPtr]::Zero; break }
      $parent = $part[1]
    }
    if ($parent -eq [IntPtr]::Zero) { [Console]::Out.WriteLine("place $index") }
  } elseif ($word[0] -ceq 'link' -and $parent -ne [IntPtr]::Zero) {
    $from = $word[1]
    $token = $word[2]
    $name = $token
    if ($token.StartsWith('~')) {
      $name = [Text.Encoding]::Unicode.GetString([Convert]::FromBase64String($token.Substring(1)))
    }
    if (!$name -or $name -match '^\.|[<>:"/\\|?*\p{Cc}]|[. ]$' -or
      @('skills', '.claude\skills', '.agents\skills') -cnotcontains $from) { throw 'not a link' }
    # The ids of each folder from the bot's down to the target: those of 'from', then the skill's.
    $steps = $from.Split('\')
    if ($word.Count -ne 5 + 2 * $steps.Count) { throw 'not a link' }
    $ids = $word[3..($word.Count - 1)]
    if ($ids -contains '-') { throw 'not a link' }
    # The target, opened as the place's folders are and held with them: 'from' once a place, from
    # the bot's folder down, then the skill's own in it. Each must be the real folder seen there.
    $key = "$from " + ($ids[0..(2 * $steps.Count - 1)] -join ' ')
    if (-not $sources.ContainsKey($key)) {
      $source = $top
      for ($at = 0; $at -lt $steps.Count; $at++) {
        $step = Open $source $steps[$at] 0x001000A0 3 1 0x00200021
        if ($step[0] -lt 0) { $source = [IntPtr]::Zero; break }
        $held.Add($step[1])
        $source = [IntPtr]::Zero
        if (-not (IsSeen $step[1] $ids[2 * $at] $ids[2 * $at + 1])) { break }
        $source = $step[1]
      }
      $sources[$key] = $source
    }
    $source = $sources[$key]
    $skill = @(-1, [IntPtr]::Zero)
    if ($source -ne [IntPtr]::Zero) {
      $skill = Open $source $name 0x001000A0 3 1 0x00200021
    }
    if ($skill[0] -ge 0) { $held.Add($skill[1]) }
    if ($skill[0] -lt 0 -or -not (IsSeen $skill[1] $ids[-2] $ids[-1])) {
      [Console]::Out.WriteLine("changed $index $token")
      continue
    }
    # A new folder at the name, made only when nothing is there, held sharing nothing, and marked
    # to go when this handle, which no other could have, is closed, the script's end included.
    $made = Open $parent $name 0x00110182 0 2 0x00201021
    if ($made[0] -eq -1073741771) {
      [Console]::Out.WriteLine("taken $index $token")
      continue
    }
    if ($made[0] -lt 0) {
      [Console]::Out.WriteLine("place $index")
      $parent = [IntPtr]::Zero
      continue
    }
    $io = [byte[]]::new(16)
    $data = MountPoint ($bot + '\' + $from + '\' + $name)
    $set = $Nt::NtFsControlFile($made[1], [IntPtr]::Zero, [IntPtr]::Zero, [IntPtr]::Zero, $io,
      0x000900A4, $data, $data.Length, [IntPtr]::Zero, 0)
    # Set: the mark taken off (FileDispositionInformationEx, FILE_DISPOSITION_ON_CLOSE alone).
    if ($set -ge 0) {
      $set = $Nt::NtSetInformationFile($made[1], $io, [BitConverter]::GetBytes([UInt32]8), 4, 64)
    }
    $null = $Nt::NtClose($made[1])
    if ($set -lt 0) {
      [Console]::Out.WriteLine("place $index")
      $parent = [IntPtr]::Zero
      continue
    }
    [Console]::Out.WriteLine("made $index $token")
  }
}
for ($at = $held.Count - 1; $at -ge 0; $at--) { $null = $Nt::NtClose($held[$at]) }
$null = $Nt::NtClose($top)
[Console]::Out.WriteLine('done')
exit 0
`;

/**
 * The kernel's own link to the folder Windows started from. The system resolves it: neither the
 * environment's SystemRoot nor a guessed drive is used.
 */
const SYSTEM_ROOT = "\\\\?\\GLOBALROOT\\SystemRoot";

/** The arguments: the script and nothing else. No execution policy is named or set aside. */
const ARGS = [
  "-NoLogo",
  "-NoProfile",
  "-NonInteractive",
  "-EncodedCommand",
  Buffer.from(SCRIPT.replace(/^[ \t]*#.*\n|^[ \t]+/gm, ""), "utf16le").toString("base64"),
];

const word = (id: SeenId | null): string => (id === null ? "- -" : `${id.dev} ${id.ino}`);

/** Every place as stopped, nothing made: what a run that did not answer whole comes to. */
const allStopped = (places: readonly Lacking[]): Made[] =>
  places.map(() => ({ made: [], taken: [], stopped: true }));

/**
 * What each place came to by the script's answer, or undefined when the answer is not one it
 * gives: each line one of `bot`, `place <i>`, `made <i> <name>`, `taken <i> <name>` or
 * `changed <i> <name>`, for a place and a name that were asked and each name once, and `done` last.
 * Every link asked is answered as made, taken or changed (its target not the folder seen, so
 * nothing made), unless its place stopped (`place <i>`, or `bot` for all).
 */
export function readAnswer(answer: string, places: readonly Lacking[]): Made[] | undefined {
  const lines = answer.split("\r\n");
  if (lines.pop() !== "" || lines.pop() !== "done") return undefined;
  const made = places.map((): Made => ({ made: [], taken: [], stopped: false }));
  const requested = places.map(
    (place) => new Map(place.links.map(({ name }) => [nameWord(name), name])),
  );
  const said = new Set<string>();
  for (const line of lines) {
    if (line === "bot") {
      for (const place of made) place.stopped = true;
      continue;
    }
    const [what, at, token, ...rest] = line.split(" ");
    const index = /^(0|[1-9][0-9]{0,5})$/.test(at ?? "") ? Number(at) : -1;
    const place = made[index];
    if (place === undefined || rest.length > 0) return undefined;
    if (what === "place" && token === undefined) {
      place.stopped = true;
      continue;
    }
    const name = token === undefined ? undefined : requested[index]?.get(token);
    if (name === undefined || said.has(`${index} ${name}`)) return undefined;
    said.add(`${index} ${name}`);
    if (what === "made") place.made.push(name);
    else if (what === "taken") place.taken.push(name);
    else if (what !== "changed") return undefined;
  }
  // A link with no outcome, in a place that did not stop: not an answer the script gives.
  const unanswered = places.some(
    (place, index) =>
      made[index]?.stopped !== true &&
      place.links.some((link) => !said.has(`${index} ${link.name}`)),
  );
  return unanswered ? undefined : made;
}

/**
 * Makes what each place lacks in the bot's folder `bot`, an absolute path whose folder must still
 * be the one seen as `id` (see the top of this file). Answers, for each place, what came of it; a
 * place whose folders could not be held, or that was refused a junction, stopped there. A link
 * whose target, or a folder on the way to it, is not the one seen is not made, nor taken. Windows
 * PowerShell runs on its own: the engine waits for it without stopping. When it cannot start, ends
 * without its whole answer, answers anything else, takes longer than `JUNCTIONS_TIMEOUT_MS` or is
 * stopped by `signal`, every place is answered as stopped; what it made by then stays, and a new
 * folder it had not yet set as a junction goes with it. A run told to end is waited for at most
 * `JUNCTIONS_END_WAIT_MS`; while an earlier run for the same folder has not ended, none starts, and
 * every place is answered as stopped.
 */
export function makeJunctions(
  bot: string,
  id: SeenId,
  places: readonly Lacking[],
  signal?: AbortSignal,
  timedOut?: () => void,
): Promise<Made[]> {
  const lines = [`${id.dev} ${id.ino}`];
  let links = 0;
  for (const place of places) {
    lines.push(
      ["place", ...place.parts.flatMap((part, at) => [part, word(place.seen[at] ?? null)])].join(
        " ",
      ),
    );
    for (const link of place.links) {
      lines.push([`link ${link.from} ${nameWord(link.name)}`, ...link.source.map(word)].join(" "));
    }
    links += place.links.length;
  }
  const most = (places.length + links + 2) * ANSWER_LINE_MAX_BYTES;
  return new Promise((settle) => {
    if (signal?.aborted) return settle(allStopped(places));
    // The last run for this folder has not ended: nothing more is made there until it has.
    const key = runKey(bot);
    if (running.has(key)) return settle(allStopped(places));
    let root: string;
    try {
      root = realpathSync.native(SYSTEM_ROOT);
    } catch {
      return settle(allStopped(places));
    }
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"), ARGS, {
        // SystemRoot is the resolved folder, not this process's. Node adds the few others Windows
        // needs; PSModulePath and the like are not among them, so none reaches the script.
        env: { SystemRoot: root, CLAWTRATE_SKILL_BOT: bot },
        windowsHide: true,
        stdio: ["pipe", "pipe", "ignore"],
      });
    } catch {
      return settle(allStopped(places));
    }
    let ended = () => {};
    const run = new Promise<void>((resolve) => (ended = resolve));
    running.set(key, run);
    const end = () => {
      if (running.get(key) === run) running.delete(key);
      ended();
    };
    const chunks: Buffer[] = [];
    let size = 0;
    let whole = true;
    let answered = false;
    let letGo: ReturnType<typeof setTimeout> | undefined;
    const done = (answer: Made[] | undefined) => {
      if (answered) return;
      answered = true;
      clearTimeout(timer);
      clearTimeout(letGo);
      signal?.removeEventListener("abort", stop);
      settle(answer ?? allStopped(places));
    };
    const stop = () => {
      whole = false;
      child.kill();
      // One that does not end when told to is not waited for past this; it is still the folder's
      // run until it has ended.
      letGo ??= setTimeout(() => done(undefined), JUNCTIONS_END_WAIT_MS);
    };
    const timer = setTimeout(() => {
      if (whole) timedOut?.();
      stop();
    }, JUNCTIONS_TIMEOUT_MS);
    signal?.addEventListener("abort", stop, { once: true });
    child.on("error", () => {
      whole = false;
      // Not started at all: answered now, without waiting for its close.
      if (child.pid === undefined) {
        end();
        done(undefined);
      }
    });
    child.on("exit", end);
    child.stdout?.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > most) stop();
      else chunks.push(chunk);
    });
    child.on("close", (code) => {
      end();
      const answer = Buffer.concat(chunks).toString("latin1");
      done(whole && code === 0 ? readAnswer(answer, places) : undefined);
    });
    child.stdin?.on("error", () => {
      // It ended before reading what to make: its close says so.
    });
    child.stdin?.end(`${lines.join("\n")}\n`);
  });
}

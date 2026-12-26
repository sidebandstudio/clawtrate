// Windows: what the skill places of a bot's folder hold, read through open folders, for the check
// of a folder the engine would adopt or take back (`carriesLinksOut` in skills.ts).
//
// Node opens and lists a folder only by its path. Between a look at a place and its listing, the
// bot's agent or any other program could put a link out of the bot's folder where the place, or a
// folder above it, was, and the listing would read the folder that link leads to. So the places are
// read in Windows PowerShell, started as junctions.ts starts it, through Windows' own calls: the
// bot's folder opened by its path without following a link there, and taken only when it is the
// folder seen, by its volume serial number and file index compared whole; every folder and entry
// below it opened in the open one above it, never through a link. Each one opened is held until the
// script ends, to pass through and not for removal, so while it reads none of them can be renamed
// or removed, and so no link can be put in its place. Each place's names are listed through its
// open folder. Each entry there that is a link is opened as itself, its target read, and the path
// inside the bot's folder that the target names walked from the bot's folder down, as far as
// anything is there, each part opened the same way. Nothing is opened for writing, and nothing is
// changed. What it found it says as lines, ending with `done`; names and targets go in base64.
import { spawn, spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { join } from "node:path";
import { type SeenId } from "./junctions.ts";

/** What a place came to: its folders, each a real folder, read whole, and the links in it. */
export type PlaceRead =
  | { state: "read"; links: LinkRead[] }
  /** A folder of it missing, or not a folder: no place. */
  | { state: "none" }
  /** A folder of it is a link, or another kind of reparse point. */
  | { state: "link" }
  /** More entries than are read. */
  | { state: "more" }
  /** A folder of it, or its names, could not be read. */
  | { state: "bad" };

/**
 * A link in a place: its name and reparse tag, its target as Windows holds it (null when it is
 * not a junction or a symbolic link), the parts inside the bot's folder the script took the target
 * to name (null for none), and what it found at each part it walked: `dir`, `file`, `none` (nothing
 * there), `link`, or `bad` (not opened, or a name Windows would take as another). An entry that was
 * a link when listed but could not be opened or read leaves its place unread instead (`readScan`).
 */
export interface LinkRead {
  name: string;
  tag: number;
  target: string | null;
  parts: string[] | null;
  kinds: string[];
}

/** How long a run may take: the first start of Windows PowerShell can take seconds. */
export const SCAN_TIMEOUT_MS = 30_000;

/** How long a run told to end is waited for before its step is answered without it. */
const SCAN_END_WAIT_MS = 5_000;

/** The most an answer may be. A folder whose answer is longer is taken as one that cannot be read. */
const SCAN_ANSWER_MAX_BYTES = 16 * 1024 * 1024;

// Each ntdll call answers its status: negative on an error. NtCreateFile's disposition is always
// FILE_OPEN, its sharing reading and writing, and its options FILE_OPEN_REPARSE_POINT and
// FILE_SYNCHRONOUS_IO_NONALERT, with FILE_DIRECTORY_FILE for the bot's folder.
const SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
if ([IntPtr]::Size -ne 8) { throw 'not a 64-bit process' }
$type = [AppDomain]::CurrentDomain.DefineDynamicAssembly(
  [Reflection.AssemblyName]'SkillPlaces', [Reflection.Emit.AssemblyBuilderAccess]::Run
).DefineDynamicModule('SkillPlaces').DefineType('Nt', 'Public, Class')
$P = [IntPtr]; $U = [UInt32]; $B = [byte[]]; $Y = [byte]
foreach ($call in @(
    @('NtCreateFile', @($P.MakeByRefType(), $U, $P, $B, $P, $U, $U, $U, $U, $P, $U)),
    @('NtQueryDirectoryFile', @($P, $P, $P, $P, $B, $B, $U, $U, $Y, $P, $Y)),
    @('NtFsControlFile', @($P, $P, $P, $P, $B, $U, $P, $U, $B, $U)),
    @('NtQueryInformationFile', @($P, $B, $B, $U, $U)),
    @('NtQueryVolumeInformationFile', @($P, $B, $B, $U, $U)),
    @('NtClose', @($P)))) {
  $method = $type.DefinePInvokeMethod($call[0], 'ntdll.dll', 'Public, Static, PinvokeImpl',
    'Standard', [Int32], [Type[]]$call[1], 'Winapi', 'Unicode')
  $method.SetImplementationFlags('PreserveSig')
}
$Nt = $type.CreateType()
$M = [Runtime.InteropServices.Marshal]

# The entry 'name' in the open folder 'root', or at the whole path 'name' when 'root' is zero.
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

# The open entry's attributes and reparse tag (FileAttributeTagInformation), or $null.
function TagOf([IntPtr]$handle) {
  $io = [byte[]]::new(16)
  $tag = [byte[]]::new(8)
  if ($Nt::NtQueryInformationFile($handle, $io, $tag, 8, 35) -lt 0) { return $null }
  return , @([BitConverter]::ToUInt32($tag, 0), [BitConverter]::ToUInt32($tag, 4))
}

# Whether an open's status says nothing is at the name, or at a folder on its way.
function IsNone([int]$status) { return $status -eq -1073741772 -or $status -eq -1073741766 }

# Opens 'name' in the open folder 'root' to pass through and read, held until the script ends.
function Hold([IntPtr]$root, [string]$name, [UInt32]$access) {
  $opened = Open $root $name $access 3 1 0x00200020
  if ($opened[0] -ge 0) { $held.Add($opened[1]) }
  return , $opened
}

# The names in the open folder and their attributes, through FileDirectoryInformation, at most
# one more than the engine reads; $null when it cannot be listed.
function Names([IntPtr]$folder) {
  $found = [Collections.Generic.List[object]]::new()
  $buffer = [byte[]]::new(65536)
  $restart = 1
  while ($true) {
    $io = [byte[]]::new(16)
    $status = $Nt::NtQueryDirectoryFile($folder, [IntPtr]::Zero, [IntPtr]::Zero, [IntPtr]::Zero,
      $io, $buffer, $buffer.Length, 1, 0, [IntPtr]::Zero, $restart)
    $restart = 0
    # STATUS_NO_MORE_FILES, or STATUS_NO_SUCH_FILE for a folder with nothing in it.
    if ($status -eq -2147483642 -or $status -eq -1073741809) { break }
    if ($status -lt 0) { return $null }
    $at = 0
    while ($true) {
      $length = [BitConverter]::ToUInt32($buffer, $at + 60)
      $name = [Text.Encoding]::Unicode.GetString($buffer, $at + 64, $length)
      if ($name -cne '.' -and $name -cne '..') {
        $found.Add(@($name, [BitConverter]::ToUInt32($buffer, $at + 56)))
        if ($found.Count -ge $most) { return , $found }
      }
      $next = [BitConverter]::ToUInt32($buffer, $at)
      if ($next -eq 0) { break }
      $at += $next
    }
  }
  return , $found
}

# The parts inside the bot's folder of the path a link's target names, as the engine takes them
# (skills.ts takes them again, by its own rules, and goes on only when both agree), or $null.
function Inside([string[]]$place, [string]$target) {
  if ($target -match '^\\\?\?\\[A-Za-z]:(\\|$)') { $target = $target.Substring(4) }
  if ($target -match '^[A-Za-z]:\\') {
    if (-not $target.StartsWith($bot + '\', [StringComparison]::Ordinal)) { return $null }
    return , $target.Substring($bot.Length + 1).Split('\')
  }
  if ($target -match '^([A-Za-z]:|[\\/])') { return $null }
  $inside = [Collections.Generic.List[string]]::new()
  foreach ($part in $place) { $inside.Add($part) }
  foreach ($step in $target.Split([char[]]@('\', '/'))) {
    if ($step -eq '' -or $step -eq '.') { continue }
    if ($step -ne '..') { $inside.Add($step) }
    elseif ($inside.Count -eq 0) { return $null }
    else { $inside.RemoveAt($inside.Count - 1) }
  }
  return , $inside.ToArray()
}

# What each of 'parts' is, from the bot's folder down, each opened in the one above it and held:
# up to the first that is not a real folder. Below a file nothing is there.
function Walk([string[]]$parts) {
  $kinds = [Collections.Generic.List[string]]::new()
  $at = $top
  for ($step = 0; $step -lt $parts.Count; $step++) {
    $part = $parts[$step]
    if ($part -eq '' -or $part -match '[. ]$') { $kinds.Add('bad'); break }
    $opened = Hold $at $part 0x001000A0
    if (IsNone $opened[0]) { $kinds.Add('none'); break }
    if ($opened[0] -lt 0) { $kinds.Add('bad'); break }
    $tag = TagOf $opened[1]
    if ($null -eq $tag) { $kinds.Add('bad'); break }
    if (($tag[0] -band 0x400) -ne 0 -and ($tag[1] -band 0x20000000) -ne 0) {
      $kinds.Add('link'); break
    }
    if (($tag[0] -band 0x10) -eq 0) {
      $kinds.Add('file')
      if ($step + 1 -lt $parts.Count) { $kinds.Add('none') }
      break
    }
    $kinds.Add('dir')
    $at = $opened[1]
  }
  return , $kinds
}

function Word([string]$text) {
  return [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($text))
}

# The link 'name' in the open place 'folder', at 'index', said as a line; nothing when it is gone or
# no longer a reparse point.
function Link([int]$index, [string[]]$place, [IntPtr]$folder, [string]$name) {
  $opened = Hold $folder $name 0x001000A0
  if ($opened[0] -eq -1073741772) { return }
  $tag = $null
  if ($opened[0] -ge 0) { $tag = TagOf $opened[1] }
  if ($null -eq $tag) { $out.WriteLine("unread $index $(Word $name)"); return }
  if (($tag[0] -band 0x400) -eq 0) { return }
  $data = [byte[]]::new(16384)
  $io = [byte[]]::new(16)
  $status = $Nt::NtFsControlFile($opened[1], [IntPtr]::Zero, [IntPtr]::Zero, [IntPtr]::Zero, $io,
    0x000900A8, [IntPtr]::Zero, 0, $data, $data.Length)
  if ($status -lt 0) { $out.WriteLine("unread $index $(Word $name)"); return }
  $kind = [BitConverter]::ToUInt32($data, 0)
  $target = $null
  # IO_REPARSE_TAG_MOUNT_POINT, a junction, and IO_REPARSE_TAG_SYMLINK, whose names start later.
  if ($kind -eq [UInt32]2684354563 -or $kind -eq [UInt32]2684354572) {
    $start = $(if ($kind -eq [UInt32]2684354563) { 16 } else { 20 })
    $offset = [BitConverter]::ToUInt16($data, 8)
    $length = [BitConverter]::ToUInt16($data, 10)
    $target = [Text.Encoding]::Unicode.GetString($data, $start + $offset, $length)
  }
  $parts = $null
  if (-not [string]::IsNullOrEmpty($target)) { $parts = Inside $place $target }
  $kinds = [Collections.Generic.List[string]]::new()
  if ($null -ne $parts) { $kinds = Walk $parts }
  $said = $(if ([string]::IsNullOrEmpty($target)) { '-' } else { Word $target })
  $inside = $(if ($null -eq $parts) { '-' } else { 'p' + (Word ($parts -join '\')) })
  $walked = $(if ($kinds.Count -eq 0) { '-' } else { $kinds -join ',' })
  $out.WriteLine("link $index $(Word $name) $kind $said $inside $walked")
}

$out = [Console]::Out
$bot = $env:CLAWTRATE_SKILL_BOT
if ($bot -notmatch '^[A-Za-z]:\\' -or $bot.Contains('/')) { throw 'not a local folder' }
$lines = [Console]::In.ReadToEnd().Split([char]10)
$first = $lines[0].Trim().Split(' ')
$most = [int]$first[2]
$held = [Collections.Generic.List[IntPtr]]::new()
# The bot's folder, held until the end as everything below it is.
$opened = Open ([IntPtr]::Zero) ('\??\' + $bot) 0x001000A0 3 1 0x00200021
if ($opened[0] -lt 0) { $out.WriteLine('bot'); $out.WriteLine('done'); exit 0 }
$top = $opened[1]
$held.Add($top)
if (-not (IsSeen $top $first[0] $first[1])) { $out.WriteLine('bot'); $out.WriteLine('done'); exit 0 }
$index = -1
for ($line = 1; $line -lt $lines.Count; $line++) {
  if ($lines[$line].Trim() -eq '') { continue }
  $index += 1
  $place = $lines[$line].Trim().Split(' ')
  foreach ($part in $place) { if ($part -cnotmatch '^[A-Za-z0-9._-]+$') { throw 'not a place' } }
  $parent = $top
  $state = 'read'
  foreach ($part in $place) {
    $step = Hold $parent $part 0x001000A1
    if (IsNone $step[0]) { $state = 'none'; break }
    if ($step[0] -lt 0) { $state = 'bad'; break }
    $tag = TagOf $step[1]
    if ($null -eq $tag) { $state = 'bad'; break }
    if (($tag[0] -band 0x400) -ne 0) { $state = 'link'; break }
    if (($tag[0] -band 0x10) -eq 0) { $state = 'none'; break }
    $parent = $step[1]
  }
  if ($state -ne 'read') { $out.WriteLine("place $index $state"); continue }
  $names = Names $parent
  if ($null -eq $names) { $out.WriteLine("place $index bad"); continue }
  if ($names.Count -ge $most) { $out.WriteLine("place $index more"); continue }
  $out.WriteLine("place $index read")
  foreach ($entry in $names) {
    if (($entry[1] -band 0x400) -ne 0) { Link $index $place $parent $entry[0] }
  }
}
for ($at = $held.Count - 1; $at -ge 0; $at--) { $null = $Nt::NtClose($held[$at]) }
$out.WriteLine('done')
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

const STATES = new Set(["none", "link", "more", "bad"]);
const KINDS = new Set(["dir", "file", "none", "link", "bad"]);
const WORD = /^[A-Za-z0-9+/]+={0,2}$/;
const word = (text: string): string | undefined =>
  WORD.test(text) ? Buffer.from(text, "base64").toString("utf16le") : undefined;

/**
 * What each place came to by the script's answer, or undefined when the bot's folder was not the
 * one seen (`bot`) or the answer is not one the script gives: a line for each place in order, `place
 * <i> <state>`, after a place read a `link` line for each of its links, then `done`. A link it could
 * not open or read (`unread`) leaves its place unread (`bad`).
 */
export function readScan(answer: string, places: number): PlaceRead[] | undefined {
  const lines = answer.split("\r\n");
  if (lines.pop() !== "" || lines.pop() !== "done") return undefined;
  const read: PlaceRead[] = [];
  /** The place whose links may follow: the last, when it was read. */
  let open = -1;
  for (const line of lines) {
    const [what, at, ...rest] = line.split(" ");
    const index = /^(0|[1-9][0-9]?)$/.test(at ?? "") ? Number(at) : -1;
    if (what === "place") {
      const state = rest[0] ?? "";
      if (index !== read.length || rest.length !== 1) return undefined;
      if (state !== "read" && !STATES.has(state)) return undefined;
      read.push(state === "read" ? { state, links: [] } : ({ state } as PlaceRead));
      open = state === "read" ? index : -1;
      continue;
    }
    if (index === -1 || index !== open) return undefined;
    const place = read[index] as PlaceRead;
    if (what === "unread" && rest.length === 1 && word(rest[0] as string) !== undefined) {
      read[index] = { state: "bad" };
      continue;
    }
    const link = what === "link" ? linkOf(rest) : undefined;
    if (link === undefined) return undefined;
    if (place.state === "read") place.links.push(link);
  }
  return read.length === places ? read : undefined;
}

/**
 * Whether `kinds` is a walk the script gives along `steps`: real folders, then at most one more that
 * ends it (a file as the last part, or before nothing there; nothing there, a link, or one not
 * opened), or real folders all the way.
 */
function isWalk(steps: readonly string[] | null, kinds: readonly string[]): boolean {
  if (steps === null) return kinds.length === 0;
  const folders = kinds.findIndex((kind) => kind !== "dir");
  if (folders === -1) return kinds.length === steps.length;
  const [last, after, ...more] = kinds.slice(folders);
  if (more.length > 0) return false;
  if (last === "file") {
    return after === undefined
      ? folders === steps.length - 1
      : after === "none" && folders + 1 < steps.length;
  }
  return after === undefined && folders < steps.length;
}

/** A `link` line's fields, or undefined when they are not ones the script gives. */
function linkOf(fields: readonly string[]): LinkRead | undefined {
  const [name = "", tag = "", target = "", parts = "", kinds = ""] = fields;
  if (fields.length !== 5 || !/^(0|[1-9][0-9]{0,9})$/.test(tag)) return undefined;
  const named = word(name);
  const held = target === "-" ? null : word(target);
  const inside =
    parts === "-"
      ? null
      : parts === "p"
        ? ""
        : parts.startsWith("p")
          ? word(parts.slice(1))
          : undefined;
  if (named === undefined || held === undefined || inside === undefined) return undefined;
  const steps = inside === null ? null : inside === "" ? [] : inside.split("\\");
  const walked = kinds === "-" ? [] : kinds.split(",");
  if (!walked.every((kind) => KINDS.has(kind)) || !isWalk(steps, walked)) return undefined;
  return { name: named, tag: Number(tag), target: held, parts: steps, kinds: walked };
}

/** What the script is handed: the bot's folder's ids, how many names to list, then each place. */
const request = (id: SeenId, places: readonly (readonly string[])[], most: number): string =>
  `${[`${id.dev} ${id.ino} ${most}`, ...places.map((parts) => parts.join(" "))].join("\n")}\n`;

/** Windows PowerShell, from the folder the kernel says Windows started from; undefined when none. */
function powershell(): { path: string; root: string } | undefined {
  try {
    const root = realpathSync.native(SYSTEM_ROOT);
    return { path: join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"), root };
  } catch {
    return undefined;
  }
}

/**
 * Reads the places `places` of the bot's folder `bot`, an absolute path whose folder must still be
 * the one seen as `id` (see the top of this file), each listed up to `most` names, and answers what
 * each came to: one with `most` names or more is `more`. Undefined when the folder was not that
 * one, or Windows PowerShell could not start, failed, took longer than `SCAN_TIMEOUT_MS` or answered
 * anything else. The engine waits for it without stopping.
 */
export function scanPlaces(
  bot: string,
  id: SeenId,
  places: readonly (readonly string[])[],
  most: number,
): Promise<PlaceRead[] | undefined> {
  return new Promise((settle) => {
    const program = powershell();
    if (program === undefined) return settle(undefined);
    const { path, root } = program;
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(path, ARGS, {
        env: { SystemRoot: root, CLAWTRATE_SKILL_BOT: bot },
        windowsHide: true,
        stdio: ["pipe", "pipe", "ignore"],
      });
    } catch {
      return settle(undefined);
    }
    const chunks: Buffer[] = [];
    let size = 0;
    let whole = true;
    let answered = false;
    let letGo: ReturnType<typeof setTimeout> | undefined;
    const done = (answer: PlaceRead[] | undefined) => {
      if (answered) return;
      answered = true;
      clearTimeout(timer);
      clearTimeout(letGo);
      settle(answer);
    };
    const stop = () => {
      whole = false;
      child.kill();
      letGo ??= setTimeout(() => done(undefined), SCAN_END_WAIT_MS);
    };
    const timer = setTimeout(stop, SCAN_TIMEOUT_MS);
    child.on("error", () => {
      whole = false;
      // Not started at all: answered now, without waiting for its close.
      if (child.pid === undefined) done(undefined);
    });
    child.stdout?.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > SCAN_ANSWER_MAX_BYTES) stop();
      else chunks.push(chunk);
    });
    child.on("close", (code) => {
      const answer = Buffer.concat(chunks).toString("latin1");
      done(whole && code === 0 ? readScan(answer, places.length) : undefined);
    });
    child.stdin?.on("error", () => {
      // It ended before reading what to read: its close says so.
    });
    child.stdin?.end(request(id, places, most));
  });
}

/**
 * As `scanPlaces`, but the engine's thread waits for it: for the check at start, which runs before
 * anything else does.
 */
export function scanPlacesSync(
  bot: string,
  id: SeenId,
  places: readonly (readonly string[])[],
  most: number,
): PlaceRead[] | undefined {
  const program = powershell();
  if (program === undefined) return undefined;
  const { path, root } = program;
  const ran = spawnSync(path, ARGS, {
    env: { SystemRoot: root, CLAWTRATE_SKILL_BOT: bot },
    windowsHide: true,
    stdio: ["pipe", "pipe", "ignore"],
    input: request(id, places, most),
    timeout: SCAN_TIMEOUT_MS,
    maxBuffer: SCAN_ANSWER_MAX_BYTES,
    encoding: "latin1",
  });
  if (ran.error !== undefined || ran.status !== 0) return undefined;
  return readScan(ran.stdout, places.length);
}

// The engine's home on Windows (#2107), where Node's modes only set the read-only flag. Before
// `serve`, or a command that reaches it, reads anything in the home, Windows PowerShell reads the
// owner and access list of each folder on the way to the home, of the home, and of the folders and
// files in it that hold its secrets, and this module judges them. The home is refused when another
// account on this computer could open those files, or move, delete or change the access of a
// folder on the way to them; when it is on a network or removable disk, on a disk that isn't NTFS,
// or on a drive `subst` made for a folder; when any of them is a link or a junction; and when the
// home, or a folder of the engine's in it, passes no entry on to what is made in it, which would
// then take the default access list of the process that makes it. Nothing is repaired: what is
// refused is left as it is. `serve` makes a missing home with an access list of this user's alone,
// inherited by what is made in it, and checks it again. A command that reaches the engine never
// makes one. What is checked is the home's full path, and that is the one used from then on.
import { execFile } from "node:child_process";
import { realpathSync } from "node:fs";
import { win32 } from "node:path";
import { promisify } from "node:util";
import { CONTROL_FILE, CONTROL_FILE_NEW } from "./control-windows.ts";
import { Refusal } from "./refusal.ts";

/** A folder above the home, the home, a folder in it, or a file in it. */
export type HomePlace = "above" | "home" | "folder" | "file";

/** One access entry, as Windows keeps it. */
export interface HomeAce {
  type: number;
  flags: number;
  mask: number;
  sid: string;
}

/**
 * What Windows says of a path: missing, unreadable, or its attributes and, if not a link, its
 * access; `unread` for one the script did not look at, on a disk it does not take or below a link
 * or anything but a folder.
 */
export type HomeItem =
  | "missing"
  | "error"
  | "unread"
  | { attributes: number; owner?: string; aces?: HomeAce[] | null };

export interface HomeFacts {
  /** This user's SID. */
  me: string;
  drive: { type: number; format: string };
  /** One for each path asked of, then one for each of `copies`. */
  items: HomeItem[];
  /** The names of the record's copies in the home (`COPY`). */
  copies: string[];
}

/**
 * What the engine keeps its secrets in, below the home: what `serve` judges before it opens any of
 * it, with the copies of the record it finds there (`COPY`). A file made in the home takes the
 * home's rules, but one moved in from elsewhere on the disk keeps its old ones.
 */
export const SERVE_PLACES: readonly (readonly [string, HomePlace])[] = [
  ["bots", "folder"],
  ["files", "folder"],
  ["task-files", "folder"],
  ["uploads", "folder"],
  ["lan", "folder"],
  ["profile", "folder"],
  ["library", "folder"],
  ["subscriptions", "folder"],
  ["question-previews", "folder"],
  ["record.sqlite", "file"],
  ["record.sqlite-wal", "file"],
  ["record.sqlite-shm", "file"],
  ["record.sqlite-journal", "file"],
  ["engine-start.json", "file"],
  ["serve.json", "file"],
  ["tunnel.json", "file"],
  ["chat-service.key", "file"],
  [CONTROL_FILE, "file"],
  [CONTROL_FILE_NEW, "file"],
];
/** The record's copies, whole or still being written, whose names hold a date or a random part. */
const COPY = /^(record\.(before|after)-schema-[0-9A-Za-z.-]+|\.record-copy-[0-9a-z-]+)$/i;
/** What a command that reaches the engine reads or writes in the home. */
const REACH_PLACES: readonly (readonly [string, HomePlace])[] = [
  ["serve.json", "file"],
  [CONTROL_FILE, "file"],
];

const SYSTEM = "S-1-5-18";
const ADMINISTRATORS = "S-1-5-32-544";
const TRUSTED_INSTALLER = "S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464";
const CREATOR_OWNER = "S-1-3-0";
/** `DriveType.Fixed`: a disk of this computer's own. */
const FIXED = 3;
const DIRECTORY = 0x10;
const REPARSE_POINT = 0x400;
/** An entry passed on to the files and to the folders made inside. */
const PASSED_ON = 0x01 | 0x02;
/** An entry passed on to what is made directly inside, and no further. */
const NO_PROPAGATE = 0x04;
const INHERIT_ONLY = 0x08;
/** The deny entries' types: they only take access away. */
const DENY_TYPES = [1, 6, 10, 12];
/** What lets an account delete or move a folder. */
const DELETE = 0x10000;
/** What lets an account delete, move or re-permission a folder, or an entry in it. */
const CHANGE_RIGHTS = DELETE | 0x40000 | 0x80000 | 0x10000000 | 0x40;
/** What lets an account add a file, a folder or a link to a folder. */
const ADD_RIGHTS = 0x2 | 0x4 | 0x40000000;

/** What to do about a home, or a folder above it, that can't be used as it is. */
const ANOTHER =
  "Name a folder that isn't there yet with --home, and the engine makes it private to you.";
/** The same, below a folder that others can change: only a place outside it helps. */
const outside = (path: string): string => {
  const { root } = win32.parse(path);
  return path === root
    ? "Give the engine a home on another disk with --home."
    : `Give the engine a new home outside it with --home, such as ${win32.join(root, "clawtrate-engine")}.`;
};
const MOVE_OUT = "Move it out of the engine's home, then try again.";

const notLocal = (home: string) =>
  `${home} is not a folder on this computer's own disk; give the engine a home there.`;

/**
 * Why the home at `paths` is refused, given what Windows says of them, or what to do: `make` for a
 * missing home `serve` may make, `missing` for one a command finds missing, else `ready`.
 */
export function judgeWindowsHome(
  home: string,
  paths: readonly (readonly [string, HomePlace])[],
  facts: HomeFacts,
  use: "serve" | "reach",
): { refused: string } | "make" | "missing" | "ready" {
  const ours = [facts.me, SYSTEM, ADMINISTRATORS];
  const refused = (line: string) => ({ refused: line });
  if (facts.drive.format === "SUBST") {
    return refused(
      `${home} is on a drive that stands for a folder. Give its full path on the original drive.`,
    );
  }
  if (facts.drive.type !== FIXED) return refused(notLocal(home));
  if (facts.drive.format !== "NTFS") {
    return refused(`${home} is on a disk that isn't NTFS; give the engine a home on an NTFS disk.`);
  }
  /** The folder just above, when another account can add to it. */
  let addable: string | undefined;
  for (const [index, [path, place]] of paths.entries()) {
    const item = facts.items[index];
    const inHome = place === "folder" || place === "file";
    if (item === "missing") {
      // A folder missing above the home is made with it, and the home is made inside it: only
      // where no other account could first put a link in its place, for the home to go through.
      if (place === "above" && use === "serve") {
        if (addable === undefined) continue;
        return refused(
          `Another account on this computer can add to ${addable}; give the engine a home in a folder only you can change.`,
        );
      }
      if (place === "above" || place === "home") return use === "serve" ? "make" : "missing";
      continue;
    }
    if (item === undefined || item === "error" || item === "unread") {
      return refused(
        `The engine could not check who can open ${path}. ${inHome ? "Try again in a moment. If this stays, give yourself full control of it in its advanced security settings, and leave it where it is." : place === "home" ? ANOTHER : outside(path)}`,
      );
    }
    if ((item.attributes & REPARSE_POINT) !== 0) {
      return refused(
        `${path} is a link or a junction; the engine reads nothing through one. ${inHome ? "Put what it leads to in its place, then try again." : "Give --home the full path it leads to."}`,
      );
    }
    const folder = (item.attributes & DIRECTORY) !== 0;
    if (place === "file" ? folder : !folder) {
      return refused(
        place === "file"
          ? `${path} is not a file the engine made; it is left as it is. ${MOVE_OUT}`
          : `${path} is not a folder. ${inHome ? MOVE_OUT : place === "home" ? ANOTHER : "Give --home a path that goes through folders only."}`,
      );
    }
    const owners = place === "above" ? [...ours, TRUSTED_INSTALLER] : ours;
    if (item.owner === undefined || !owners.includes(item.owner)) {
      return refused(
        `${path} belongs to another account; the engine leaves it as it is. ${
          place === "above"
            ? outside(path)
            : place === "home"
              ? ANOTHER
              : "Make yourself its owner in its advanced security settings, then try again."
        }`,
      );
    }
    const grants = (item.aces ?? []).filter((ace) => !DENY_TYPES.includes(ace.type));
    if (place === "above") {
      // Reading, listing and adding are fine; moving, deleting or re-permissioning is not.
      const others = grants.filter(
        (ace) => (ace.flags & INHERIT_ONLY) === 0 && !owners.includes(ace.sid),
      );
      const may = (rights: number) => others.some((ace) => (ace.mask & rights) !== 0);
      // A disk's root can't be deleted or moved, whatever its list says.
      const rights = win32.dirname(path) === path ? CHANGE_RIGHTS & ~DELETE : CHANGE_RIGHTS;
      if (item.aces === null || may(rights)) {
        return refused(
          `Another account on this computer can move or change ${path}. ${outside(path)}`,
        );
      }
      addable = may(ADD_RIGHTS) ? path : undefined;
      continue;
    }
    // No access list lets anyone in. Every entry, those passed on to what is made inside too,
    // must be this user's, the system's or the administrators'.
    const opens = grants.some(
      (ace) => !ours.includes(ace.sid) && !(ace.sid === CREATOR_OWNER && ace.flags & INHERIT_ONLY),
    );
    if (item.aces === null || opens) {
      // Entries that come from the folder above can't be removed while they are inherited.
      const alone =
        "turn off inheritance in its advanced security settings, then remove the other accounts.";
      return refused(
        place === "home"
          ? `Another account on this computer can open ${path}. Name a folder that isn't there yet with --home, and the engine makes it private to you. To keep this one, ${alone}`
          : `Another account on this computer can open ${path}. To make it private to you, ${alone}`,
      );
    }
    // What is made in a folder takes the entries it passes on. With none passed on all the way
    // down, Windows gives a file or folder the default access list of the process that makes it,
    // which nothing here has checked.
    const passes = grants.some(
      (ace) => (ace.flags & PASSED_ON) === PASSED_ON && (ace.flags & NO_PROPAGATE) === 0,
    );
    if (place !== "file" && !passes) {
      return refused(
        `${path} does not pass its access list on to what is made in it; the engine leaves it as it is. In its advanced security settings, have your own entry apply to this folder, subfolders and files, then try again.`,
      );
    }
  }
  return "ready";
}

/** The facts the check prints for `count` paths, or undefined for anything else. */
export function parseHomeFacts(stdout: string, count: number): HomeFacts | undefined {
  const lines = stdout.split(/\r?\n/).filter((line) => line !== "");
  const me = /^me\|(S-1-[\d-]+)$/.exec(lines[0] ?? "")?.[1];
  const drive = /^drive\|(\d+)\|(\w*)$/.exec(lines[1] ?? "");
  if (me === undefined || drive === null || lines.length < count + 2) return undefined;
  const items: HomeItem[] = [];
  const copies: string[] = [];
  for (const [index, line] of lines.slice(2).entries()) {
    const [at = "", attributes, owner, aces, ...rest] = line.split("|");
    if ((index < count ? at !== String(index) : !COPY.test(at)) || rest.length > 0) {
      return undefined;
    }
    if (index >= count) copies.push(at);
    if (attributes === "missing" || attributes === "error" || attributes === "unread") {
      if (owner !== undefined) return undefined;
      items.push(attributes);
      continue;
    }
    if (!/^\d+$/.test(attributes ?? "")) return undefined;
    if (owner === undefined) {
      items.push({ attributes: Number(attributes) });
      continue;
    }
    if (aces === undefined) return undefined;
    let entries: HomeAce[] | null = null;
    if (aces !== "null") {
      entries = [];
      for (const ace of aces === "" ? [] : aces.split(";")) {
        const found = /^(\d+),(\d+),([\da-f]{8})?,(S-1-[\d-]+)?$/.exec(ace);
        if (found === null) return undefined;
        // An entry Windows gives no rights or SID for is read as one that gives everything.
        const [, type, flags, mask = "ffffffff", sid = ""] = found;
        entries.push({ type: Number(type), flags: Number(flags), mask: parseInt(mask, 16), sid });
      }
    }
    items.push({ attributes: Number(attributes), owner, aces: entries });
  }
  return { me, drive: { type: Number(drive[1]), format: drive[2]! }, items, copies };
}

/**
 * How long a Windows PowerShell run may take. The first Windows PowerShell start on a machine
 * usually takes a few seconds, and sometimes ten times that.
 */
export const POWERSHELL_MS = 60_000;

/** The Windows that is running's own folder, from the kernel's name for it, never the environment. */
const SYSTEM_ROOT = "\\\\?\\GLOBALROOT\\SystemRoot";

/**
 * Runs `script` in Windows PowerShell, from the system folder Windows itself names, and gives what
 * it printed. Its values come from `values`, never from its text. Node adds the few variables
 * Windows needs from this process; PSModulePath is not one of them, and loading a module is turned
 * off, so the scripts use .NET calls alone and a PowerShell 7 that started this one hands it none.
 */
export async function runWindowsPowerShell(
  script: string,
  values: Readonly<Record<string, string>>,
): Promise<string> {
  const root = realpathSync.native(SYSTEM_ROOT);
  const shell = win32.join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const guarded = `$PSModuleAutoLoadingPreference = 'None'\n${script}`;
  const encoded = Buffer.from(guarded, "utf16le").toString("base64");
  const { stdout } = await promisify(execFile)(
    shell,
    ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", encoded],
    {
      env: { SystemRoot: root, ...values },
      encoding: "utf8",
      maxBuffer: 1024 * 1024,
      timeout: POWERSHELL_MS,
      windowsHide: true,
    },
  );
  return stdout;
}

/**
 * What Windows PowerShell runs. It prints this user's SID, then the type of the home's disk, and its
 * format only for a disk of this computer's own: the format is asked of the disk itself, which for a
 * share is another computer. A drive letter that doesn't stand for a device, as `subst` makes, is
 * `SUBST`. For each path it prints its attributes and, for one that is not a link, its owner and
 * each access entry's type, flags, rights and SID, from the binary form (`null` for no access list).
 * The rights are in hexadecimal, which no region's own minus sign can change. After the paths come
 * the record's copies found in the home (`COPY`), each by its name in place of a number.
 * The paths up to `CLAWTRATE_HOME_AT` go from the disk down to the home, each inside the one before:
 * once one is a link, not a folder, or unreadable, nothing after it is looked at (`unread`), and
 * once one is missing, nothing after it is there. On a disk that isn't NTFS no path is looked at.
 * With `CLAWTRATE_HOME_MAKE` the home is made first, owned by this user, with one rule giving this
 * user full control, inherited by all made in it, and none from above.
 */
const SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  '$paths = $env:CLAWTRATE_HOME_PATHS -split "`n"',
  "$homeAt = [int]$env:CLAWTRATE_HOME_AT",
  "$me = [Security.Principal.WindowsIdentity]::GetCurrent().User",
  "'me|' + $me.Value",
  "$drive = [IO.DriveInfo]::new($env:CLAWTRATE_HOME_DRIVE)",
  "$type = [int]$drive.DriveType",
  "$format = ''",
  // A substituted drive reports Fixed. The drive letter is asked before its root is touched.
  "if ($type -eq 3) {",
  "  $assembly = [AppDomain]::CurrentDomain.DefineDynamicAssembly([Reflection.AssemblyName]::new('Drive'), 'Run')",
  "  $api = $assembly.DefineDynamicModule('Drive').DefineType('Drive', 'Public')",
  "  [void]$api.DefinePInvokeMethod('QueryDosDeviceW', 'kernel32.dll', 'Public,Static,PinvokeImpl', 'Standard', [int], [type[]]@([string],[Text.StringBuilder],[int]), 'Winapi', 'Unicode').SetImplementationFlags('PreserveSig')",
  "  $device = [Text.StringBuilder]::new(32768)",
  "  $letter = $env:CLAWTRATE_HOME_DRIVE.Substring(0,2)",
  "  $kernel = $api.CreateType()",
  "  if (-not $kernel::QueryDosDeviceW($letter, $device, $device.Capacity)) { throw 'Unknown drive' }",
  "  if ($device.ToString() -match '^\\\\Device\\\\[^\\\\]+$') { $format = $drive.DriveFormat }",
  "  else { $format = 'SUBST' }",
  "}",
  "'drive|' + $type + '|' + $format",
  "$cut = $null",
  "if ($format -cne 'NTFS') { $cut = 'unread' }",
  "if (-not $cut -and $env:CLAWTRATE_HOME_MAKE) {",
  "  $acl = [Security.AccessControl.DirectorySecurity]::new()",
  "  $acl.SetOwner($me)",
  "  $acl.SetAccessRuleProtection($true, $false)",
  "  $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($me, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow'))",
  "  [void][IO.Directory]::CreateDirectory($paths[$homeAt], $acl)",
  "}",
  "$count = $paths.Length",
  "for ($i = 0; $i -lt $paths.Length; $i++) {",
  "  $p = $paths[$i]",
  "  $at = $i",
  "  if ($i -ge $count) { $at = [IO.Path]::GetFileName($p) }",
  '  if ($cut) { "$at|$cut"; continue }',
  "  try {",
  "    $attributes = [int][IO.File]::GetAttributes($p)",
  '    $line = "$at|$attributes"',
  "    if (($attributes -band 0x400) -eq 0) {",
  "      if ($attributes -band 0x10) { $sd = [IO.Directory]::GetAccessControl($p, 'Owner,Access') }",
  "      else { $sd = [IO.File]::GetAccessControl($p, 'Owner,Access') }",
  "      $raw = [Security.AccessControl.RawSecurityDescriptor]::new($sd.GetSecurityDescriptorBinaryForm(), 0)",
  "      $aces = 'null'",
  "      if ($null -ne $raw.DiscretionaryAcl) {",
  "        $aces = @(foreach ($ace in $raw.DiscretionaryAcl) { '{0},{1},{2:x8},{3}' -f [int]$ace.AceType, [int]$ace.AceFlags, $ace.AccessMask, $ace.SecurityIdentifier }) -join ';'",
  "      }",
  "      $line += '|' + $raw.Owner + '|' + $aces",
  "    }",
  "    if ($i -eq $homeAt -and ($attributes -band 0x410) -eq 0x10) {",
  "      foreach ($each in [IO.Directory]::GetFileSystemEntries($p)) {",
  `        if ([IO.Path]::GetFileName($each) -match '${COPY.source}') { $paths += $each }`,
  "      }",
  "    }",
  "    $line",
  "    if ($i -le $homeAt -and (($attributes -band 0x400) -or -not ($attributes -band 0x10))) { $cut = 'unread' }",
  "  }",
  "  catch [IO.FileNotFoundException], [IO.DirectoryNotFoundException] {",
  '    "$at|missing"',
  "    if ($i -le $homeAt) { $cut = 'missing' }",
  "  }",
  "  catch {",
  '    "$at|error"',
  "    if ($i -le $homeAt) { $cut = 'unread' }",
  "  }",
  "}",
].join("\n");

/**
 * Runs the check on `paths`, on the disk `drive`, where the path at `home` is the home and those
 * before it the folders above it; with `make`, the home is made first.
 */
export type HomeFactsReader = (
  paths: readonly string[],
  drive: string,
  home: number,
  make: boolean,
) => Promise<string>;

/** Windows PowerShell's own run of the check. */
export const readHomeFacts: HomeFactsReader = (paths, drive, home, make) =>
  runWindowsPowerShell(SCRIPT, {
    CLAWTRATE_HOME_PATHS: paths.join("\n"),
    CLAWTRATE_HOME_DRIVE: drive,
    CLAWTRATE_HOME_AT: String(home),
    ...(make ? { CLAWTRATE_HOME_MAKE: "1" } : {}),
  });

/**
 * Whether `full` is a drive's path written plainly: no other name for a local file (`\\?\`, a
 * share), no stream, no character Windows keeps out of a name, and no part Windows would read with
 * its trailing dots or spaces dropped.
 */
const plainPath = (full: string): boolean =>
  /^[A-Za-z]:\\[^\\]/.test(full) &&
  full
    .slice(3)
    .split("\\")
    .every((part) => part !== "" && !/[.\s]$/.test(part) && !/[:<>"|?*\p{Cc}]/u.test(part));

/** Why Windows PowerShell gave no facts, for the person: `error` is what its run failed with. */
const whyNoFacts = (error: unknown): string =>
  // Node ends a run that is over its time (`POWERSHELL_MS`), and says so.
  (error as { killed?: boolean } | undefined)?.killed === true
    ? "Windows PowerShell took too long. Try again in a moment."
    : "Windows PowerShell couldn't run its check. A security program or a rule on this computer may be blocking it. Allow it there, then try again.";

/** Checks a home as `checkWindowsHome` does; tests stand in for it on other systems. */
export type WindowsHomeCheck = (
  home: string,
  use: "serve" | "reach",
) => Promise<{ home: string; found: "missing" | "ready" }>;

/**
 * Checks the home at `home` for `serve` (which makes it when missing) or for a command that reaches
 * it (`reach`, which finds it `missing`); throws a `home` refusal when it is refused. Gives the full
 * path it checked, the one to use for everything in the home from then on.
 */
export async function checkWindowsHome(
  home: string,
  use: "serve" | "reach",
  read: HomeFactsReader = readHomeFacts,
): Promise<{ home: string; found: "missing" | "ready" }> {
  // Two separators first, in any mix, name another computer or a device. `resolve` reads one that
  // is not complete, as `\\server` is, as a folder on this disk, while Windows would not.
  if (/^[\\/]{2}/.test(home)) throw new Refusal(notLocal(home), "home");
  const full = win32.resolve(home);
  if (!plainPath(full)) throw new Refusal(notLocal(home), "home");
  const { root } = win32.parse(full);
  const above: [string, HomePlace][] = [];
  for (let at = win32.dirname(full); ; at = win32.dirname(at)) {
    above.unshift([at, "above"]);
    if (at === root) break;
  }
  const inside = use === "serve" ? SERVE_PLACES : REACH_PLACES;
  const paths = [
    ...above,
    [full, "home"] as const,
    ...inside.map(([name, place]) => [win32.join(full, name), place] as const),
  ];
  const homeAt = above.length;
  const judged = async (make: boolean) => {
    const could = make
      ? `The engine could not make its home ${home}`
      : `The engine could not check who can open ${home}`;
    let stdout: string;
    try {
      stdout = await read(
        paths.map(([path]) => path),
        root,
        homeAt,
        make,
      );
    } catch (error) {
      throw new Refusal(`${could}: ${whyNoFacts(error)}`, "home", { cause: error });
    }
    const facts = parseHomeFacts(stdout, paths.length);
    if (facts === undefined) throw new Refusal(`${could}: ${whyNoFacts(undefined)}`, "home");
    // A command opens none of the record's copies, so it judges none.
    const copies = use === "serve" ? facts.copies : [];
    const found = copies.map((name) => [win32.join(full, name), "file"] as const);
    return judgeWindowsHome(home, [...paths, ...found], facts, use);
  };
  let verdict = await judged(false);
  // Made, then judged again as it now is: one that was there all along is judged as it is.
  if (verdict === "make") verdict = await judged(true);
  if (verdict === "make") {
    throw new Refusal(
      `The engine could not make its home ${home}. Name another folder with --home.`,
      "home",
    );
  }
  if (typeof verdict === "object") throw new Refusal(verdict.refused, "home");
  return { home: full, found: verdict };
}

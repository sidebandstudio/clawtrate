// Whether a path lies inside a folder, decided one way for the engine and the adapters: each part
// below the folder is looked at in turn and no link is followed, so a link anywhere on the way,
// the last part included, is not inside, wherever it leads. And where a path leads as the system
// resolves it, links followed, for the checks that go by the real file rather than its spelling.
import { type BigIntStats, lstatSync, readlinkSync, realpathSync, type Stats } from "node:fs";
import { homedir } from "node:os";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  normalize,
  parse,
  relative,
  resolve,
  sep,
} from "node:path";
import { computerOf, sameName } from "./other-computers.ts";

/** What is at a path below a folder, looked at without following a link. */
export interface PathFacts {
  /** The plain file's size; null when no plain file is reached, or it has a name elsewhere too. */
  size: number | null;
  /** A link at some part of the way, the last included: the file is not inside the folder. */
  linked: boolean;
  /**
   * Where the path leads cannot be told: the folder itself, or a folder on the way, changed as it
   * was walked or cannot be looked at again, or a `..` takes back a part that is not a folder or
   * would leave the folder. Nothing is told of the file, and a name given for it is not one inside
   * the folder.
   */
  unsure?: true;
  /** Nothing the walk saw is wrong, but the native check gave no answer, so `unsure` for now. */
  unchecked?: true;
  /**
   * Which entry the walk reached, by its device and inode, exactly; with `unchecked`, the one still
   * to be checked. Not there when none was reached, or for any other path that is `unsure`.
   */
  id?: string;
}

/**
 * A folder as first seen, by its device and inode, exactly: as numbers, two inodes past 2^53 may
 * round to the same one.
 */
type SeenFolder = Pick<BigIntStats, "dev" | "ino">;

/** A native check of each entry reached, including the first missing name; undefined: no answer. */
type Verify = (
  names: readonly string[],
  entries: readonly (SeenFolder | undefined)[],
) => boolean | undefined;

const NONE: PathFacts = { size: null, linked: false };

/** What a walk reached that `verify` gave no answer for. */
interface Unchecked {
  readonly unchecked: BigIntStats | undefined;
}

/**
 * The entry at `path` itself, never what a link points at, its numbers exact; undefined when there
 * is none.
 */
function entryAt(path: string): BigIntStats | undefined {
  try {
    return lstatSync(path, { bigint: true });
  } catch (error) {
    if ((error as { code?: unknown }).code === "ENOENT") return undefined;
    throw error;
  }
}

/** Whether the entry at `path` is the folder `seen` still; false when it cannot be looked at. */
function isSeen(path: string, seen: SeenFolder): boolean {
  try {
    const now = entryAt(path);
    return now !== undefined && now.dev === seen.dev && now.ino === seen.ino;
  } catch {
    return false;
  }
}

/** As `walkTo`, but no folder is looked at again; each folder passed is put in `folders`. */
function walkPast(
  folder: string,
  parts: readonly string[],
  folders: { path: string; entry: BigIntStats }[],
): BigIntStats | "linked" | "unsure" | undefined {
  let at = folder;
  for (const [index, part] of parts.entries()) {
    at = join(at, part);
    const rest = relative(folder, at);
    if (rest === ".." || rest.startsWith(`..${sep}`)) return "unsure";
    const entry = entryAt(at);
    if (entry?.isSymbolicLink()) return "linked";
    if (index === parts.length - 1) return entry;
    if (entry === undefined || !entry.isDirectory()) {
      // The system goes no further, so a `..` past here takes back a part it cannot reach.
      if (parts.includes("..", index + 1)) return "unsure";
      // A file in place of a parent is present. Verify that entry, not a missing name below it.
      if (entry) folders.push({ path: at, entry });
      return undefined;
    }
    folders.push({ path: at, entry });
  }
  return undefined;
}

/**
 * The last entry of `parts` below `folder`, each part looked at in turn and no link followed, and
 * a `..` taken back from where the part before it leads: `linked` for a link on the way, the last
 * included; undefined when nothing is reached. A look past a folder goes where whatever is at its
 * path then leads, so once the walk ends each folder on the way is looked at again, from the top,
 * and nothing past one that changed: a link in its place makes the path `linked`, and anything
 * else but the folder first seen, or one that cannot be looked at, makes it `unsure`. A link the
 * walk met stays `linked` whatever changed. The walk is `unsure` too where a `..` takes back a part
 * that is not a folder, which the system goes no further past, or would leave `folder`, where
 * nothing is looked at. Throws when a part cannot be looked at for any reason but being absent,
 * unless a folder on the way changed. With `seen`, `folder` is looked at before the walk and
 * again first once it ends: when it is not that real folder, a link in its place included, or
 * cannot be looked at, the walk is `unsure` and nothing past it is looked at. A walk that `verify`
 * alone could not answer for is `Unchecked`.
 */
function walkTo(
  folder: string,
  parts: readonly string[],
): BigIntStats | "linked" | "unsure" | undefined;
function walkTo(
  folder: string,
  parts: readonly string[],
  seen: SeenFolder | undefined,
  verify: Verify | undefined,
): BigIntStats | "linked" | "unsure" | Unchecked | undefined;
function walkTo(
  folder: string,
  parts: readonly string[],
  seen?: SeenFolder,
  verify?: Verify,
): BigIntStats | "linked" | "unsure" | Unchecked | undefined {
  if (seen !== undefined && !isSeen(folder, seen)) return "unsure";
  const folders: { path: string; entry: BigIntStats }[] = [];
  let reached: BigIntStats | "linked" | "unsure" | undefined;
  let failed: { error: unknown } | undefined;
  try {
    reached = walkPast(folder, parts, folders);
  } catch (error) {
    failed = { error };
  }
  if (reached === "linked") return reached;
  let verified: boolean | undefined = true;
  if (verify && !failed && reached !== "unsure") {
    const entries: (SeenFolder | undefined)[] = folders.map(({ entry }) => entry);
    if (folders.at(-1)?.entry.isDirectory() !== false) entries.push(reached);
    verified = verify(parts.slice(0, entries.length), entries);
  }
  if (seen !== undefined && !isSeen(folder, seen)) return "unsure";
  for (const { path, entry } of folders) {
    let now: BigIntStats | undefined;
    try {
      now = entryAt(path);
    } catch {
      return "unsure";
    }
    if (now?.isSymbolicLink()) return "linked";
    if (now === undefined || now.dev !== entry.dev || now.ino !== entry.ino) return "unsure";
  }
  if (failed !== undefined) throw failed.error;
  if (reached === "unsure" || verified) return reached;
  return verified === undefined ? { unchecked: reached } : "unsure";
}

/**
 * What is at `parts` below `folder`, each part looked at in turn and no link followed, and nothing
 * past a folder on the way that changed meanwhile (`walkTo`). Given `seen`, the folder as a caller
 * first saw it, the path is `unsure` unless the folder is still that one before and after the walk.
 * Throws when a part cannot be looked at for any reason but being absent.
 */
export function pathFacts(
  folder: string,
  parts: readonly string[],
  seen?: SeenFolder,
  verify?: Verify,
): PathFacts {
  return factsOf(walkTo(folder, parts, seen, verify));
}

const idOf = (entry: SeenFolder): string => `${entry.dev}:${entry.ino}`;

function factsOf(entry: BigIntStats | "linked" | "unsure" | Unchecked | undefined): PathFacts {
  if (entry === "linked") return { size: null, linked: true };
  if (entry === "unsure") return { size: null, linked: false, unsure: true };
  if (entry === undefined) return NONE;
  if ("unchecked" in entry) {
    const id = entry.unchecked && { id: idOf(entry.unchecked) };
    return { size: null, linked: false, unsure: true, unchecked: true, ...id };
  }
  // A hard link's size is the other file's, which a read refuses as it refuses the file.
  const size = entry.isFile() && entry.nlink === 1n ? Number(entry.size) : null;
  return { size, linked: false, id: idOf(entry) };
}

/**
 * As `pathFacts`, and a plain file's size is told only while the entry at its path, looked at once
 * more after the folders on the way are, is the very one the walk reached: `unsure` otherwise.
 */
export function steadyPathFacts(
  folder: string,
  parts: readonly string[],
  seen?: SeenFolder,
  verify?: Verify,
): PathFacts {
  const entry = walkTo(folder, parts, seen, verify);
  const facts = factsOf(entry);
  if (facts.size === null || typeof entry !== "object" || "unchecked" in entry) return facts;
  let again: BigIntStats | undefined;
  try {
    again = entryAt(join(folder, ...parts));
  } catch {
    // Told as a file that changed.
  }
  return again !== undefined && again.dev === entry.dev && again.ino === entry.ino
    ? factsOf(again)
    : { size: null, linked: false, unsure: true };
}

/**
 * The real folder `parts` below `folder` reach, by its device and inode as the walk that reached it
 * saw it (`walkTo`), nothing looked up again after the walk ends; undefined when a link is on the
 * way, the last part included, where the path leads cannot be told, or it reaches no folder.
 * Throws when a part cannot be looked at for any reason but being absent.
 */
export function walkedFolder(folder: string, parts: readonly string[]): SeenFolder | undefined {
  const entry = walkTo(folder, parts);
  return typeof entry === "object" && entry.isDirectory()
    ? { dev: entry.dev, ino: entry.ino }
    : undefined;
}

/**
 * Whether the absolute `path` is below `folder` as written, with no `.` or `..` part: a file it may
 * make there, which need not exist yet. Links on the way are not followed.
 */
export function isPathInside(folder: string, path: string): boolean {
  if (!isAbsolute(path) || resolve(path) !== path) return false;
  const rest = relative(folder, path);
  return rest !== "" && !isAbsolute(rest) && rest !== ".." && !rest.startsWith(`..${sep}`);
}

/**
 * Whether `path` is a plain file below `folder`, reached as `pathFacts` walks: absolute, written
 * as the system resolves it (no `.` or `..` part, no doubled or trailing separator), no link on
 * the way below the folder, and the file's only name (no hard link to a file elsewhere).
 */
export function isFileInside(folder: string, path: string): boolean {
  if (!isPathInside(folder, path)) return false;
  try {
    const entry = walkTo(folder, relative(folder, path).split(sep));
    return typeof entry === "object" && entry.isFile() && entry.nlink === 1n;
  } catch {
    return false;
  }
}

/** What `systemPath` and `sameEntry` look at: the file system by default, a stand-in in a test. */
export interface Lookups {
  /**
   * The entry at `path` itself, never what a link points at; undefined when none can be looked at.
   * Its id is exact: a Windows file's can be past 2^53, where two files' ids can be one number.
   */
  readonly entry: (path: string) =>
    | (Pick<Stats, "isSymbolicLink"> & {
        readonly dev: bigint;
        readonly ino: bigint;
        readonly isFile?: () => boolean;
        readonly nlink?: bigint;
      })
    | undefined;
  /** True only when the lookup of this exact path reported ENOENT. */
  readonly missing?: (path: string) => boolean;
  /** A link's target, as the link holds it. */
  readonly target: (path: string) => string;
  /** Where the bot's own folder is as the system names it, a drive that is a share by its name. */
  readonly real?: (path: string) => string;
}

export const SYSTEM_LOOKUPS: Lookups = {
  entry: (path) => {
    try {
      return lstatSync(path, { bigint: true });
    } catch {
      return undefined;
    }
  },
  target: (path) => readlinkSync(path),
  real: (path) => {
    try {
      return realpathSync.native(path);
    } catch {
      return path;
    }
  },
};

/** The most links `systemPath` follows, as the system stops at its own limit. */
const MAX_LINKS = 40;

/** The parts of `path` after `root`, split at either separator where Windows takes both. */
const partsOf = (path: string, root: string): string[] =>
  path.slice(root.length).split(sep === "\\" ? /[\\/]/u : "/");

/**
 * Where the absolute `path` leads as the system resolves it, without needing it to exist: each part
 * looked at in turn, a link anywhere on the way, the last part included, followed; `.`, an empty
 * part and a doubled separator dropped; `..` taken from where the links before it led. A part
 * that is not there is kept as written, so a file not made yet has its place too.
 */
export function systemPath(path: string, look: Lookups = SYSTEM_LOOKUPS): string {
  let at = parse(path).root;
  const rest = partsOf(path, at);
  let links = 0;
  while (rest.length > 0) {
    const part = rest.shift() as string;
    if (part === "" || part === ".") continue;
    if (part === "..") {
      at = dirname(at);
      continue;
    }
    const next = join(at, part);
    if (links < MAX_LINKS && look.entry(next)?.isSymbolicLink()) {
      links += 1;
      let target: string;
      try {
        target = look.target(next);
      } catch {
        at = next;
        continue;
      }
      const root = parse(target).root;
      if (root !== "") at = root;
      rest.unshift(...partsOf(target, root));
      continue;
    }
    at = next;
  }
  return at;
}

/** `name` with each letter in its other case. */
const otherCase = (name: string): string =>
  [...name]
    .map((char) => (char === char.toLowerCase() ? char.toUpperCase() : char.toLowerCase()))
    .join("");

/**
 * Whether the file system at `path` does not tell case apart: the nearest part of it that exists
 * and has a letter is looked up in its other case, and is the same entry.
 */
function ignoresCase(path: string, look: Lookups): boolean {
  for (let at = path; dirname(at) !== at; at = dirname(at)) {
    const name = basename(at);
    const other = otherCase(name);
    if (other === name) continue;
    const here = look.entry(at);
    if (here === undefined) continue;
    const there = look.entry(join(dirname(at), other));
    return there !== undefined && there.dev === here.dev && there.ino === here.ino;
  }
  return false;
}

/**
 * Whether two paths, each as `systemPath` gave it, are one place: the same path in one Unicode
 * form; the same but for case where the file system does not tell case apart; or one entry under
 * two names (a hard link).
 */
export function sameEntry(one: string, other: string, look: Lookups = SYSTEM_LOOKUPS): boolean {
  const [first, second] = [one.normalize("NFC"), other.normalize("NFC")];
  if (first === second) return true;
  if (first.toLowerCase() === second.toLowerCase() && ignoresCase(other, look)) return true;
  const [here, there] = [look.entry(one), look.entry(other)];
  return (
    here !== undefined && there !== undefined && here.dev === there.dev && here.ino === there.ino
  );
}

/** What a name can end with on Windows and still be the same file: a stream, then dots and spaces. */
const STREAM = /:.*$/su;
const DOTS = /(?<![. ])[. ]+$/u;

/**
 * The places `path`, read from the absolute `from`, can mean on Windows beyond how it is written,
 * each absolute and tidied; none on another system. `/` parts names as `\` does. One with no drive
 * is on `from`'s, and one with a drive and no `\` behind it (`C:name`) is read from `from` when
 * that is on the drive, else from the drive's top. The dots and spaces at a name's end are dropped,
 * and what follows a `:` in it. A name of dots and spaces alone can be the folder it is in or the
 * one above, so both are given. A drive as Git Bash or WSL writes it (`/c/`, `/cygdrive/c/`,
 * `/proc/cygdrive/c/`, `/mnt/c/`), a path PowerShell names with its provider (`FileSystem::`) and
 * the system's own `\??\` are taken too. The file is not looked at: a short name, another case, a
 * second drive letter, a share or a junction is for `systemPath` and `sameEntry`, which go by the
 * entry.
 */
export function windowsReadings(path: string, from: string): readonly string[] {
  if (sep !== "\\") return [];
  const at = path
    .replaceAll("/", "\\")
    .replace(/^(?:Microsoft\.PowerShell\.Core\\)?FileSystem::/iu, "")
    .replace(/^\\\?\?\\/u, () => "\\\\?\\");
  const wholes: string[] = [];
  const [, drive, below] = /^([a-z]:)(?!\\)(.*)$/isu.exec(at) ?? [];
  if (drive !== undefined) {
    const own = /^(?:\\\\[?.]\\)?([a-z]:)/iu.exec(from)?.[1];
    const same = own?.toLowerCase() === drive.toLowerCase();
    wholes.push(`${same ? from : drive}\\${below}`);
  } else if (/^\\(?!\\)/u.test(at)) {
    wholes.push(parse(from).root + at.slice(1));
    const mounted = /^\\(?:(?:proc\\)?cygdrive\\|mnt\\)?([a-z])(?:\\(.*))?$/isu.exec(at);
    if (mounted !== null) wholes.push(`${mounted[1]}:\\${mounted[2] ?? ""}`);
  } else wholes.push(isAbsolute(at) ? at : `${from}\\${at}`);
  const readings = new Set<string>();
  for (const whole of wholes) {
    const { root } = parse(whole);
    const names = whole.slice(root.length).split("\\");
    for (const dots of [".", ".."]) {
      const plain = names.map((name) =>
        name === "" || name === ".."
          ? name
          : name.replace(STREAM, "").replace(DOTS, "") || (name === "." ? name : dots),
      );
      readings.add(normalize(root + plain.join("\\")));
    }
  }
  return [...readings];
}

/**
 * Every place `path`, read from the absolute `from`, can mean before any link is followed: as
 * written, with its `.` and `..` taken from the text, and on Windows as `windowsReadings` gives it.
 * Each without the spaces and line ends around the path, which Claude Code's file tools take off,
 * and then with them. A check that keeps something from being reached holds for each.
 */
export function pathReadings(path: string, from: string): readonly string[] {
  const readings = [...new Set([path.trim(), path])].flatMap((each) => {
    const written = isAbsolute(each) ? each : `${from}${sep}${each}`;
    return [written, normalize(written), ...windowsReadings(each, from)];
  });
  return [...new Set(readings)];
}

/** The user's home, as `env` says it, else as the system does. */
export const homeOf = (env: Readonly<Record<string, string>>): string =>
  (process.platform === "win32" ? env.USERPROFILE : env.HOME) || homedir();

/** `look`, each path looked at once: what it gave the first time is given again. */
export function remembered(look: Lookups): Lookups {
  const entries = new Map<string, ReturnType<Lookups["entry"]>>();
  const targets = new Map<string, string>();
  return {
    ...look,
    entry: (path) => {
      if (!entries.has(path)) entries.set(path, look.entry(path));
      return entries.get(path);
    },
    target: (path) => {
      const target = targets.get(path) ?? look.target(path);
      targets.set(path, target);
      return target;
    },
  };
}

/** Look-ups that stay on this computer. */
export interface Near extends Lookups {
  /** The other computer a path names by its spelling; "" for a place with no computer's name. */
  readonly other: (path: string) => string | undefined;
  /** The same, or the one that a link on the way to it, or at it, leads to. */
  readonly leads: (path: string) => string | undefined;
  /** The other computers that one path, read in these ways, names, else those that links lead to. */
  readonly others: (readings: readonly string[]) => readonly string[];
  /** The other computers that links looked at so far lead to. */
  readonly met: ReadonlySet<string>;
}

/** Where a link leads whose target can't be read: no computer's name, and nothing to look at. */
const UNCLEAR = "\\\\.\\unclear\\";

/**
 * `look`, each path looked at once, and none on another computer than `folder`'s: a path there has
 * no entry, however it is written. A link's target is read before anything there is looked at, so
 * none is followed to one. `folder`'s own computer is the one its path names or leads to; the rest
 * are looked at by `far`, where it is given.
 */
export function near(folder: string, look: Lookups = SYSTEM_LOOKUPS, far?: Lookups): Near {
  const plain = remembered(look);
  const met = new Set<string>();
  if (sep !== "\\")
    return { ...plain, other: () => undefined, leads: () => undefined, others: () => [], met };
  let own: Set<string> | undefined;
  const owned = (): Set<string> => {
    const names = new Set<string>();
    const passes = (path: string) => {
      const name = computerOf(path);
      if (name) names.add(sameName(name));
    };
    const entry = (path: string) => {
      passes(path);
      return plain.entry(path);
    };
    for (const at of [folder, systemPath(folder, { ...plain, entry }), look.real?.(folder)])
      if (at !== undefined) passes(at);
    return names;
  };
  const other = (path: string): string | undefined => {
    const name = computerOf(path);
    if (name === undefined || name === "") return name;
    return (own ??= owned()).has(sameName(name)) ? undefined : name;
  };
  const lookAt = (path: string) => (other(path) === undefined ? plain : far);
  const target = (path: string): string => {
    let to: string;
    try {
      to = lookAt(path)?.target(path) ?? UNCLEAR;
    } catch {
      to = UNCLEAR;
    }
    const name = other(to);
    if (name !== undefined) met.add(name);
    return to;
  };
  const places = new Map<string, string>();
  /** Where the tidied `path` leads, each part from where the one before it did. */
  const place = (path: string): string => {
    const known = places.get(path);
    if (known !== undefined) return known;
    const above = dirname(path);
    if (above === path) return path;
    // A link that leads back to itself leads nowhere.
    places.set(path, path);
    const at = join(place(above), basename(path));
    let to = at;
    if (lookAt(at)?.entry(at)?.isSymbolicLink()) {
      to = place(resolve(dirname(at), target(at)));
    }
    places.set(path, to);
    return to;
  };
  const guarded = remembered({
    missing: (path) => plain.missing?.(path) === true,
    entry: (path) => {
      if (other(path) !== undefined && far === undefined) return undefined;
      const tidy = normalize(path);
      const above = dirname(tidy);
      const at = above === tidy ? tidy : join(place(above), basename(tidy));
      return lookAt(at)?.entry(at);
    },
    target,
  });
  const leads = (path: string) => other(path) ?? other(place(normalize(systemPath(path, guarded))));
  const others = (readings: readonly string[]) => {
    const named = readings.flatMap((each) => other(each) ?? []);
    return [...new Set(named.length > 0 ? named : readings.flatMap((each) => leads(each) ?? []))];
  };
  return { ...guarded, other, leads, others, met };
}

/**
 * Whether `path` is `folder` or below it, both as `systemPath` gave them. On Windows a drive or a
 * folder in another case is the same, unless the disk has another folder by that name.
 */
export function leadsInto(folder: string, path: string, look: Lookups): boolean {
  if (relative(folder, path) !== "" && !isPathInside(folder, path)) return false;
  const at = path.slice(0, folder.length);
  if (at === folder) return true;
  const [here, own] = [look.entry(at), look.entry(folder)];
  if (own === undefined) return here === undefined;
  return here !== undefined && here.dev === own.dev && here.ino === own.ino;
}

/**
 * Whether `path`, read from `from`, may lead out of `folder`. One that can mean a place on another
 * computer does, or that a link takes there, and nothing is looked up on that computer.
 */
export function leadsOut(
  folder: string,
  from: string,
  path: string,
  look: Lookups = SYSTEM_LOOKUPS,
): boolean {
  if (path.startsWith("~")) return true;
  const here = near(folder, look);
  const readings = pathReadings(path, from);
  if (here.others(readings).length > 0) return true;
  const root = systemPath(folder, here);
  return readings.some((each) => !leadsInto(root, systemPath(each, here), here));
}

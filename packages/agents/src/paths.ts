// Whether a path lies inside a folder, decided one way for the engine and the adapters: each part
// below the folder is looked at in turn and no link is followed, so a link anywhere on the way,
// the last part included, is not inside, wherever it leads. And where a path leads as the system
// resolves it, links followed, for the checks that go by the real file rather than its spelling.
import { lstatSync, readlinkSync, type Stats } from "node:fs";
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

/** What is at a path below a folder, looked at without following a link. */
export interface PathFacts {
  /** The plain file's size; null when no plain file is reached. */
  size: number | null;
  /** A link at some part of the way, the last included: the file is not inside the folder. */
  linked: boolean;
}

const NONE: PathFacts = { size: null, linked: false };

/** The entry at `path` itself, never what a link points at; undefined when there is none. */
function entryAt(path: string): Stats | undefined {
  try {
    return lstatSync(path);
  } catch (error) {
    if ((error as { code?: unknown }).code === "ENOENT") return undefined;
    throw error;
  }
}

/**
 * The last entry of `parts` below `folder`, each part looked at in turn and no link followed:
 * `linked` for a link on the way, the last included; undefined when nothing is reached. Throws
 * when a part cannot be looked at for any reason but being absent.
 */
function walkTo(folder: string, parts: readonly string[]): Stats | "linked" | undefined {
  let at = folder;
  for (const [index, part] of parts.entries()) {
    at = join(at, part);
    const entry = entryAt(at);
    if (entry === undefined) return undefined;
    if (entry.isSymbolicLink()) return "linked";
    if (index === parts.length - 1) return entry;
    if (!entry.isDirectory()) return undefined;
  }
  return undefined;
}

/**
 * What is at `parts` below `folder`, each part looked at in turn and no link followed. Throws when
 * a part cannot be looked at for any reason but being absent.
 */
export function pathFacts(folder: string, parts: readonly string[]): PathFacts {
  const entry = walkTo(folder, parts);
  if (entry === "linked") return { size: null, linked: true };
  return entry === undefined ? NONE : { size: entry.isFile() ? entry.size : null, linked: false };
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
    return typeof entry === "object" && entry.isFile() && entry.nlink === 1;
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
  readonly entry: (
    path: string,
  ) => (Pick<Stats, "isSymbolicLink"> & { readonly dev: bigint; readonly ino: bigint }) | undefined;
  /** A link's target, as the link holds it. */
  readonly target: (path: string) => string;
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

/**
 * Whether `path` starts as one on another computer, or a device, does on Windows. Told by its
 * spelling alone.
 */
const onShare = (path: string): boolean => sep === "\\" && /^[\\/]{2}/u.test(path);

/**
 * Whether `path`, read from `from`, may lead out of `folder`. One that can mean a place on another
 * computer does, by its spelling, so nothing is looked up there; not where `folder` is on one too.
 */
export function leadsOut(
  folder: string,
  from: string,
  path: string,
  look: Lookups = SYSTEM_LOOKUPS,
): boolean {
  if (path.startsWith("~")) return true;
  const readings = pathReadings(path, from);
  if (!onShare(folder) && readings.some(onShare)) return true;
  const root = systemPath(folder, look);
  return readings.some((each) => {
    const to = systemPath(each, look);
    // Compared as the system does: on Windows a drive or a folder in another case is the same,
    // unless the disk has another folder by that name.
    const at = to.slice(0, root.length);
    const [here, own] = at === root ? [] : [look.entry(at), look.entry(root)];
    if (here && own && (here.dev !== own.dev || here.ino !== own.ino)) return true;
    return relative(root, to) !== "" && !isPathInside(root, to);
  });
}

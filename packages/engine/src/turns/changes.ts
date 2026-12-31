// What a task's agent made, changed or removed: one row a file in `task_changes`, kept as each
// work item that changed files completes, with what happened to it last, and two numbers on the
// task's row (how many files, and a revision). A file is named by its path in the bot's folder,
// or by its name alone when it is outside; no full path is ever stored or sent. `task.files` (bots/work.ts) lists a page of the rows and looks at the disk only for it.
import { type BigIntStats, lstatSync } from "node:fs";
import { basename, isAbsolute, join, parse, resolve, sep } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { type PathFacts, pathFacts, walkedFolder } from "@clawtrate/agents";
import { verifyPaths } from "../bots/hold-windows.ts";
import { shownName } from "../bots/index.ts";
import type { Reader, StoredEvent } from "../types.ts";
import type { TaskChange } from "../wire/frames.ts";

/** `task.files` lists at most this many files a page. */
export const TASK_FILES_PAGE = 200;
/** One work item's changes kept in the task's list; past it, the list says it is not complete. */
export const ITEM_CHANGES_MAX = 10_000;
/** One event carries at most this many changes, with the item's total beside them. */
export const EVENT_CHANGES_MAX = 200;
/** A file-change item's title names at most this many files, then how many more. */
const TITLE_FILES = 3;
/** Each name in a title is shown with at most this many characters. */
const TITLE_NAME_CHARS = 100;
/** The title of a file-change item that names no file it can show. */
export const FILE_CHANGE_TITLE = "File change";
const PATH_MAX_CHARS = 4096;
const KINDS = new Set(["made", "changed", "removed"]);
/** What `TaskChange.unchecked` says when nothing was at the path. */
export const NO_FILE = "none";
const UNCHECKED = /^(?:\d+:\d+|none)$/;

/** A path some system takes: not empty, not too long, and with no NUL in it. */
export const parses = (path: unknown): path is string =>
  typeof path === "string" && path !== "" && path.length <= PATH_MAX_CHARS && !path.includes("\0");

const windows = sep === "\\";

/** Windows' `\\?\` or `\\.\` before a drive, which names the same path as the drive alone. */
const DRIVE_PREFIX = /^[\\/]{2}[?.][\\/](?=[A-Za-z]:[\\/])/;

/** A part Windows may read as a drive, such as `C:` or `c:notes.md`, at its start or past a `\`. */
const DRIVE = /(?:^|\\)[A-Za-z]:/;
/** A drive's root, such as `C:\` or `c:/`, from which Windows reads a path wherever it is written. */
const DRIVE_ROOT = /[A-Za-z]:[\\/]/;
/**
 * A network path's root as Windows writes one, two separators together with a `\` among them, as
 * in `\\server\share`; on POSIX, where a `\` is part of a name, it holds another path.
 */
const NETWORK_ROOT = /\\[\\/]|\/\\/;

/** A short (8.3) name as Windows makes one, such as `PROGRA~1` or `REPORT~2.TXT`. */
const SHORT_NAME = /^[^.:~]{1,6}~\d{1,6}(?:\.[^.:]{1,3})?$/;
/** The periods and spaces that end a name; begun past neither, so it is found in one pass. */
const TRAILING = /(?<![. ])[. ]+$/;
/**
 * A part Windows may read as another name that a lookup does not find: one with a colon, which may
 * name a stream (a folder's `::$INDEX_ALLOCATION` opens the folder, a link's `::$DATA` its target),
 * or a period or a space at its end, which Windows may drop.
 */
const UNSURE = /:|[. ]$/;
/** A session looks up at most this many names in the folders above the bot's folder. */
export const NAME_LOOKUPS = 64;
/** A session looks for links along at most this many parts of the paths in the bot's folder. */
export const LINK_LOOKUPS = 100_000;
/** A session keeps at most this many characters of the paths its work items reported through a link. */
export const LINKED_PATH_CHARS = 1_000_000;

/** An absolute path's root, and the parts below it. */
function partsOf(path: string): { root: string; parts: string[] } {
  const { root } = parse(path);
  const parts = path.slice(root.length).split(sep);
  return { root, parts: parts.filter((part) => part !== "") };
}

/**
 * On Windows, the parts of a path in the folder as an item's paths through a link are kept and
 * compared: each with no stream (`:hidden`, `::$DATA`, a folder's `::$INDEX_ALLOCATION`) and no
 * periods or spaces at its end, which Windows reads as the same, and in its own case.
 */
const keptOf = (parts: readonly string[]): string =>
  parts.map((part) => (part.split(":", 1)[0] as string).replace(TRAILING, "")).join("/");

/** Whether two entries, each by its device and inode, are one, exactly. */
const isOne = (one: { dev: bigint; ino: bigint }, other: { dev: bigint; ino: bigint }): boolean =>
  one.dev === other.dev && one.ino === other.ino;

/**
 * The real folder at `path` now, by its device and inode, exactly; undefined for a link or anything
 * else.
 */
function realFolder(path: string): { dev: bigint; ino: bigint } | undefined {
  try {
    const entry = lstatSync(path, { bigint: true });
    return entry.isDirectory() ? { dev: entry.dev, ino: entry.ino } : undefined;
  } catch {
    return undefined;
  }
}

/** A change as the agent reported it, not yet checked. */
type ReportedChange = { path: unknown; kind: unknown; applied?: unknown };

/**
 * Where a reported path is: its path in the bot's folder, or its name alone when it is outside; and
 * which file was there when its check had no answer.
 */
type Place = Pick<TaskChange, "path" | "outside" | "unchecked">;

/**
 * Names a change the agent reported, in the work item `item` when one is given, as `changeNamer`
 * says; `report` names all the changes one report of an item carries.
 */
export interface ChangeNamer {
  (change: ReportedChange, item?: string): TaskChange | undefined;
  report(changes: readonly ReportedChange[], item: string): NamedReport;
}

/**
 * A report's changes as `changeNamer` names them, where each path it named is, by the path, the
 * folder's names (`folder` first, then each other one), and whether one of them leads to the
 * folder in this report: `folder` always, another while it is still the folder, told once.
 */
export interface NamedReport {
  readonly changes: TaskChange[];
  readonly places: ReadonlyMap<string, Place>;
  readonly folders: readonly string[];
  readonly leads: (name: string) => boolean;
}

/**
 * Names each change a session's agent reports as the record keeps it: by its exact path in the
 * bot's folder, or its name alone when it is outside. A path that does not parse, or the folder
 * itself, is dropped. `folder` and `others`, the other names a program may give it, are trusted:
 * a path is in the folder when it begins with one of them, part for part. Another name counts only
 * while it still leads to the folder: once in a report, or a change named alone, that needs it,
 * each of its parts is looked at in turn from its root, toward `LINK_LOOKUPS`, and no link is
 * followed; a link on its way, or another folder at its end as the walk saw it, makes a path by it
 * outside, with nothing looked up below it, and for its item from then on, as one through a link,
 * the path below it by any name of the folder. On Windows a drive in
 * either case is the same drive, and a part written otherwise, in another case or by a short
 * (8.3) name, counts only when the folder above it, one of the trusted ones, holds it as that very
 * entry: one name looked up there, never through a link and never below a folder the agent names,
 * at most `NAME_LOOKUPS` of them a session. One found to be that entry is looked up again once in
 * each later report, a part toward `LINK_LOOKUPS`, and one found to be another stays another for
 * the session. Each part below the folder is then looked at in turn, as the list is read, and no
 * link is followed: a path with a link on the way, the last part included, is outside, so it stays
 * outside once the link is gone, and so is one whose walk cannot say where it leads (`pathFacts`),
 * as when a folder on the way changes meanwhile (but one that only lacks the native check's answer
 * keeps its path, with the file seen there, and each list and read checks it again and gives
 * nothing of it until that finds the same file); a work item that reported it so names it outside
 * from then on, however the folder changes, as it spelled it, and on Windows with a stream or
 * periods and spaces at the end of any part, and in another case or with any part in another
 * spelling where either is a short name, which any long one may have, unless the folder above a
 * part so spelled holds the two names as two entries, by device and inode, each looked up there
 * with no link on the way and the parts above it found to be one entry each; once told, that
 * stays told for the session, and a link gone or a name not there tells nothing. On POSIX,
 * where a `..` is taken back from where the part before it leads, the walk goes through the parts
 * as written, from a trusted folder the path begins with as written: one that begins with none, or
 * whose `..` takes back a link, a part that is not a folder or a part of the trusted folder, is
 * outside, for its item from then on too. On Windows a part Windows may read as another name that
 * a lookup does not find, with a colon (a stream, or a drive) or a period or a space at its end,
 * is taken for a link: nothing is looked at for the path, and it is outside, for its item from
 * then on too. A path that holds a drive's root, as written, where a path cannot begin (past a
 * trusted folder it begins with, past its start on Windows, anywhere elsewhere) holds another
 * path, as on POSIX does one that holds a network path's root (`\\server`): it is outside and
 * nothing is looked up for it. A name that holds one is dropped, and on Windows so is a name that
 * may be read as a drive. Past `LINK_LOOKUPS` parts a session, compared
 * or looked at, or `LINKED_PATH_CHARS` of paths items reported through a link, or when a part
 * cannot be looked at, a path is outside too. `report` names a report's changes with each path, as
 * it is written, looked at once, so its title, detail and list name it alike; once the report
 * meets a link, a path in the folder it named before is outside if the item now reports it through
 * a link, as in another spelling, or past what a session keeps. The folder is the real one at its
 * path as the namer is made: each walk is told only while it is still that folder, before and
 * after the walk, and when it is not, or was not a real folder then, a path in it is outside as
 * one through a link is, with nothing past it looked at.
 */
export function changeNamer(folder: string, others: readonly string[]): ChangeNamer {
  const trusted = [folder, ...others];
  const bases = trusted.map(partsOf);
  const seen = realFolder(folder);
  // Each name looked up in a trusted folder (`path\0own`), and whether it was that entry; and those
  // found to be it while one report, or one change alone, is named.
  const looked = new Map<string, boolean>();
  const sureNow = new Set<string>();
  // Whether each other name still leads to the folder, as told once in one report or one change.
  let stillNow = new Map<string, boolean>();
  let linkLookups = 0;
  // Each work item's paths in the folder it reported through a link, as kept, by the item and the
  // path in one case on Windows (`item\0path`); and on Windows each one's parts by item and depth
  // (`item\0depth`), and whether any is a short name.
  const throughLink = new Map<string, string[]>();
  const throughParts = new Map<string, { paths: string[][]; short: boolean }>();
  // Whether two names of one folder in the bot's folder were found to be one entry or two, by the
  // folder's path below the bot's folder and the two names in order (`path\0name\0name`).
  const told = new Map<string, boolean>();
  let throughChars = 0;
  // How many times a path was found through a link, for `report`.
  let linksMet = 0;
  /**
   * Whether `path`, as written, holds a drive's root where a path cannot begin, or on POSIX a
   * network path's root.
   */
  const holdsRoot = (path: string): boolean => {
    const base = trusted.find((base) => path === base || path.startsWith(`${base}${sep}`));
    const rest = path.slice(base?.length ?? (windows ? 1 : 0));
    return DRIVE_ROOT.test(rest) || (!windows && NETWORK_ROOT.test(rest));
  };
  /**
   * Whether the entries `one` and `other` of the folder `parts` below the bot's folder are one, by
   * device and inode, each name looked up there once: the folder reached part by part with no link
   * followed, and it and the bot's folder the same before and after. Undefined when that cannot be
   * told: either is not there, a link or another folder is on the way, or past `LINK_LOOKUPS`.
   */
  const oneEntry = (parts: string[], one: string, other: string): boolean | undefined => {
    const cost = 4 * parts.length + 4;
    if (seen === undefined || linkLookups + cost > LINK_LOOKUPS) return undefined;
    linkLookups += cost;
    try {
      const parent = () => (parts.length === 0 ? seen : walkedFolder(folder, parts));
      const top = realFolder(folder);
      const before = parent();
      if (top === undefined || !isOne(top, seen) || before === undefined) return undefined;
      const at = join(folder, ...parts);
      const [first, second] = [one, other].map((name) =>
        lstatSync(join(at, name), { bigint: true }),
      );
      const after = parent();
      const still = realFolder(folder);
      if (
        after === undefined ||
        !isOne(after, before) ||
        still === undefined ||
        !isOne(still, seen)
      ) {
        return undefined;
      }
      return isOne(first as BigIntStats, second as BigIntStats);
    } catch {
      return undefined;
    }
  };
  /**
   * Whether `own`, a path in the folder as kept, is told apart from `other`, one an item reported
   * through a link: at a part where they are spelled apart, the folder above it holds the two
   * names as two entries. Each answer for a folder's two names is kept for the session, within
   * `LINKED_PATH_CHARS`; nothing is looked up past a part not told, or below a link.
   */
  const toldApart = (other: string[], own: string[]): boolean => {
    for (const [at, theirs] of other.entries()) {
      const mine = own[at] as string;
      if (theirs === mine) continue;
      const key = [other.slice(0, at).join("/"), ...[theirs, mine].sort()].join("\0");
      let one = told.get(key);
      if (one === undefined) {
        one = oneEntry(other.slice(0, at), theirs, mine);
        if (one === undefined) return false;
        throughChars += key.length;
        if (throughChars > LINKED_PATH_CHARS) {
          linkLookups = Infinity;
          return false;
        }
        told.set(key, one);
      }
      if (!one) return true;
    }
    return false;
  };
  /**
   * Whether the work item `item` reported `path`, a path in the folder as kept, through a link, as
   * `changeNamer` says. Each part compared counts as one looked at. A path spelled otherwise than
   * one the item reported so, in another case or by a short name, is looked up only when `look`
   * is set: without it, it is the same path.
   */
  const reportedThroughLink = (item: string, path: string, look = true): boolean => {
    const spelled = throughLink.get(`${item}\0${windows ? path.toLowerCase() : path}`);
    if (spelled?.includes(path)) return true;
    if (!windows) return false;
    const parts = path.split("/");
    const others = (spelled ?? []).map((other) => other.split("/"));
    const kept = throughParts.get(`${item}\0${parts.length}`);
    if (kept !== undefined && (kept.short || parts.some((part) => SHORT_NAME.test(part)))) {
      const compared = kept.paths.length * parts.length;
      if (linkLookups + compared > LINK_LOOKUPS) return true;
      linkLookups += compared;
      for (const other of kept.paths) {
        const alike = other.every((part, at) => {
          const own = parts[at] as string;
          return (
            part.toLowerCase() === own.toLowerCase() ||
            SHORT_NAME.test(part) ||
            SHORT_NAME.test(own)
          );
        });
        if (alike) others.push(other);
      }
    }
    if (others.length === 0) return false;
    if (!look) return true;
    return others.some((other) => !toldApart(other, parts));
  };
  /** Keeps that the work item `item` reported `path`, as kept, through a link. */
  const keepThroughLink = (item: string, path: string): void => {
    linksMet += 1;
    throughChars += item.length + 1 + path.length;
    // Past what a session keeps, every path in the folder is outside, as past `LINK_LOOKUPS`.
    if (throughChars > LINKED_PATH_CHARS) {
      linkLookups = Infinity;
      return;
    }
    const key = `${item}\0${windows ? path.toLowerCase() : path}`;
    const spelled = throughLink.get(key);
    if (spelled === undefined) throughLink.set(key, [path]);
    else if (!spelled.includes(path)) spelled.push(path);
    if (!windows) return;
    const parts = path.split("/");
    const at = `${item}\0${parts.length}`;
    const kept = throughParts.get(at) ?? { paths: [], short: false };
    kept.paths.push(parts);
    kept.short ||= parts.some((part) => SHORT_NAME.test(part));
    throughParts.set(at, kept);
  };
  /**
   * What is at the path `parts` below the folder; undefined when it may go through a link, as
   * `changeNamer` says.
   */
  const reached = (
    parts: string[],
    verify: ReturnType<typeof verifyPaths>,
  ): PathFacts | undefined => {
    if (seen === undefined) return undefined;
    if (windows && parts.some((part) => UNSURE.test(part))) return undefined;
    if (linkLookups + parts.length > LINK_LOOKUPS) return undefined;
    linkLookups += parts.length;
    try {
      const facts = pathFacts(folder, parts, seen, verify);
      return facts.linked || (facts.unsure && !facts.unchecked) ? undefined : facts;
    } catch {
      return undefined;
    }
  };
  /**
   * On POSIX, the parts of `written` below the trusted folder it begins with, part for part as
   * written, each `..` kept for the walk to take back; undefined when it begins with none.
   */
  const walkedParts = (written: string): string[] | undefined => {
    const { root, parts } = partsOf(isAbsolute(written) ? written : `${folder}${sep}${written}`);
    const spelled = parts.filter((part) => part !== ".");
    const base = bases.find(
      (base) => base.root === root && base.parts.every((own, at) => spelled[at] === own),
    );
    return base && spelled.slice(base.parts.length);
  };
  /**
   * Whether the trusted name `name` leads to the folder as first seen, as `changeNamer` says: by
   * the folder its walk reached, as the walk saw it, told once in `now`, one report's or one
   * change's.
   */
  const still = (name: string, now = stillNow): boolean => {
    if (name === folder) return true;
    let known = now.get(name);
    if (known === undefined) {
      const { root, parts } = partsOf(name);
      known = false;
      if (seen !== undefined && linkLookups + parts.length <= LINK_LOOKUPS) {
        linkLookups += parts.length;
        try {
          const there = walkedFolder(root, parts);
          known = there?.dev === seen.dev && there.ino === seen.ino;
        } catch {
          // Not to be told now.
        }
      }
      now.set(name, known);
    }
    return known;
  };
  /**
   * Whether `name`, as written, may name the entry `own` beside it: as it is, or on Windows in
   * another case or by a short (8.3) name.
   */
  const mayName = (name: string, own: string): boolean =>
    name === own ||
    (windows && (SHORT_NAME.test(name) || name.toLowerCase() === own.toLowerCase()));
  /**
   * Whether `name` in the trusted folder `parent` is its entry `own`. A name found to be another
   * entry stays so; one found to be that entry may name another later, so it is looked up again
   * in each later report, each time counted as a part looked at.
   */
  const isOwn = (parent: string, name: string, own: string): boolean => {
    if (!windows || !mayName(name, own)) return false;
    const path = join(parent, name);
    const key = `${path}\0${own}`;
    const known = looked.get(key);
    if (known === false) return false;
    if (known === true && sureNow.has(key)) return true;
    if (known === undefined && looked.size === NAME_LOOKUPS) return false;
    if (known === true) {
      if (linkLookups + 1 > LINK_LOOKUPS) return false;
      linkLookups += 1;
    }
    let same: boolean;
    try {
      const [entry, ownEntry] = [
        lstatSync(path, { bigint: true }),
        lstatSync(join(parent, own), { bigint: true }),
      ];
      same = entry.dev === ownEntry.dev && entry.ino === ownEntry.ino;
    } catch {
      same = false;
    }
    looked.set(key, same);
    if (same) sureNow.add(key);
    return same;
  };
  /**
   * `full` as a path in the folder (`rel`), "" for the folder itself; none when it is outside, and
   * then `stale`, its parts below another name of the folder it is spelled by that no longer leads
   * to it, when there is one. A name is looked up only below another name of the folder found to
   * lead to it still.
   */
  const inFolder = (full: string): { rel?: string; stale?: string[] } => {
    const { root, parts } = partsOf(full);
    let stale: string[] | undefined;
    const base = bases.find((base, index) => {
      const spelled =
        (windows ? base.root.toLowerCase() === root.toLowerCase() : base.root === root) &&
        base.parts.length <= parts.length &&
        base.parts.every((own, at) => mayName(parts[at] as string, own));
      if (!spelled) return false;
      if (!still(trusted[index] as string)) {
        stale ??= parts.slice(base.parts.length);
        return false;
      }
      return base.parts.every((own, at) => {
        const name = parts[at] as string;
        return name === own || isOwn(join(base.root, ...base.parts.slice(0, at)), name, own);
      });
    });
    if (base) return { rel: parts.slice(base.parts.length).join(sep) };
    return stale === undefined ? {} : { stale };
  };
  /**
   * Where the path `path` is, for the work item `item` when one is given; one in the folder also
   * with its parts as kept (`kept`) and where it is once it is outside (`away`).
   */
  const placeOf = (
    path: string,
    item: string | undefined,
    verify: ReturnType<typeof verifyPaths>,
  ): (Place & { kept?: string; away?: Place | undefined }) | undefined => {
    const written = windows ? path.replace(DRIVE_PREFIX, "") : path;
    const full = resolve(folder, written);
    const { rel, stale } = holdsRoot(written) ? {} : inFolder(full);
    if (rel === "") return undefined;
    const name = basename(full);
    // On POSIX a name begins past a `/`, so one that begins with a `\` holds a network root too.
    const away =
      name === "" ||
      (windows && DRIVE.test(name)) ||
      DRIVE_ROOT.test(name) ||
      (!windows && NETWORK_ROOT.test(`/${name}`))
        ? undefined
        : { path: name, outside: true as const };
    const parts = rel?.split(sep);
    if (parts !== undefined) {
      const inside = parts.join("/");
      const kept = windows ? keptOf(parts) : inside;
      // A spelling Windows may read as another name is outside anyway, and nothing is looked at.
      const look = !(windows && parts.some((part) => UNSURE.test(part)));
      if (item === undefined || !reportedThroughLink(item, kept, look)) {
        // `resolve` takes a `..` back from the text, as Windows does, but POSIX from where the part
        // before it leads, a link included: there the walk goes through the parts as written.
        const walk = !windows && written.split(sep).includes("..") ? walkedParts(written) : parts;
        const there = walk && reached(walk, verify);
        if (there !== undefined) {
          const unchecked = there.unchecked && { unchecked: there.id ?? NO_FILE };
          return { path: inside, kept, away, ...unchecked };
        }
        if (item !== undefined) keepThroughLink(item, kept);
      }
    } else if (item !== undefined && stale !== undefined && stale.length > 0) {
      // By a name of the folder that leads elsewhere now, the item may have reached a file outside
      // as through a link: the path below that name is outside for it in any spelling, as such.
      keepThroughLink(item, windows ? keptOf(stale) : stale.join("/"));
    }
    return away;
  };
  /** Whether `change` has a path that parses and a kind that is one. */
  const checks = (
    change: ReportedChange,
  ): change is ReportedChange & { path: string; kind: TaskChange["kind"] } =>
    parses(change.path) && typeof change.kind === "string" && KINDS.has(change.kind);
  /** `change` named at `place`. */
  const changeAt = (
    change: ReportedChange & { kind: TaskChange["kind"] },
    place: Place,
  ): TaskChange => ({
    path: place.path,
    kind: change.kind,
    ...(change.applied === false && { applied: false as const }),
    ...(place.outside && { outside: true as const }),
    ...(place.unchecked !== undefined && { unchecked: place.unchecked }),
  });
  const named = (change: ReportedChange, item?: string): TaskChange | undefined => {
    if (!checks(change)) return undefined;
    sureNow.clear();
    stillNow = new Map();
    const place = placeOf(change.path, item, seen && verifyPaths(folder, seen));
    return place && changeAt(change, place);
  };
  const report = (changes: readonly ReportedChange[], item: string): NamedReport => {
    sureNow.clear();
    const now = (stillNow = new Map());
    const verify = seen && verifyPaths(folder, seen);
    const met = linksMet;
    const looked = new Map<string, ReturnType<typeof placeOf>>();
    for (const change of changes) {
      if (checks(change) && !looked.has(change.path)) {
        looked.set(change.path, placeOf(change.path, item, verify));
      }
    }
    const places = new Map<string, Place>();
    for (const [path, place] of looked) {
      const moved =
        place?.kept !== undefined &&
        linksMet !== met &&
        (linkLookups === Infinity || reportedThroughLink(item, place.kept));
      const at = moved ? place.away : place;
      if (at !== undefined) {
        places.set(path, {
          path: at.path,
          ...(at.outside && { outside: true as const }),
          ...(at.unchecked !== undefined && { unchecked: at.unchecked }),
        });
      }
    }
    return {
      changes: changes.flatMap((change) => {
        if (!checks(change)) return [];
        const place = places.get(change.path);
        return place === undefined ? [] : [changeAt(change, place)];
      }),
      places,
      folders: trusted,
      leads: (name) => still(name, now),
    };
  };
  return Object.assign(named, { report });
}

/**
 * A file-change item's title: at most `TITLE_FILES` of its files by their shown names, then how
 * many more; `FILE_CHANGE_TITLE` when it names none.
 */
export function fileChangeTitle(changes: readonly TaskChange[]): string {
  if (changes.length === 0) return FILE_CHANGE_TITLE;
  const names = changes
    .slice(0, TITLE_FILES)
    .map((change) => shownName(change.path, TITLE_NAME_CHARS));
  const more = changes.length - names.length;
  return more > 0 ? `${names.join(", ")} and ${more} more` : names.join(", ");
}

/**
 * The changes a report or an event carries, each checked; what is not one is dropped, as is a path
 * that holds a drive's root or a network path's, and on Windows one with a part that may be read
 * as a drive.
 */
export function checkedChanges(value: unknown): TaskChange[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.slice(0, ITEM_CHANGES_MAX).flatMap((change: unknown): TaskChange[] => {
    const { path, kind, outside, applied, unchecked } = (change ?? {}) as Record<string, unknown>;
    if (!parses(path) || typeof kind !== "string" || !KINDS.has(kind)) return [];
    const parts = path.split("/");
    if (
      DRIVE_ROOT.test(path) ||
      NETWORK_ROOT.test(path) ||
      parts.some(
        (part) => part === "" || part === "." || part === ".." || (windows && DRIVE.test(part)),
      )
    ) {
      return [];
    }
    if (outside === true && parts.length !== 1) return [];
    return [
      {
        path,
        kind: kind as TaskChange["kind"],
        ...(outside === true && { outside: true as const }),
        ...(applied === false && { applied: false as const }),
        ...(outside !== true &&
          typeof unchecked === "string" &&
          UNCHECKED.test(unchecked) && { unchecked }),
      },
    ];
  });
}

/**
 * Keeps what a completed work item changed, in the same transaction as its event: each change
 * that happened takes a new id, the newest the highest, and the task's row counts the files
 * listed and goes up one revision. `cut`: the item had more changes than are kept.
 */
export function recordChanges(db: DatabaseSync, event: StoredEvent, cut = false): void {
  const changes = checkedChanges(event.payload.changes)?.filter(
    (change) => change.applied !== false,
  );
  if (changes === undefined || (changes.length === 0 && !cut)) return;
  const there = db.prepare(
    "SELECT 1 FROM task_changes WHERE task_id = ? AND outside = ? AND path = ?",
  );
  const put = db.prepare(
    `REPLACE INTO task_changes (task_id, path, outside, change, turn_id, changed_at, unchecked)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  let added = 0;
  for (const change of changes) {
    const outside = change.outside ? 1 : 0;
    if (there.get(event.taskId, outside, change.path) === undefined) added += 1;
    put.run(
      event.taskId,
      change.path,
      outside,
      change.kind,
      String(event.payload.turnId),
      event.occurredAt,
      change.unchecked ?? null,
    );
  }
  db.prepare(
    `UPDATE tasks SET changed_files = changed_files + ?, files_rev = files_rev + 1,
       files_cut = MAX(files_cut, ?) WHERE id = ?`,
  ).run(added, cut ? 1 : 0, event.taskId);
}

const NO_TASK = "No such task.";

/** The record's own reads of the rows; no client reads them directly. */
export const TASK_CHANGE_READERS: Record<string, Reader> = {
  /**
   * A page of the task's changes, newest first, after the id `after`, with its bot; each with the
   * machine its turn ran on, if it was one.
   */
  "task.changes"(db, payload) {
    const { taskId, after, limit } = payload as {
      taskId: string;
      after: number | null;
      limit: number;
    };
    const task = db.prepare("SELECT bot_id, files_cut FROM tasks WHERE id = ?").get(taskId);
    if (task === undefined) return { refused: NO_TASK };
    const rows = db
      .prepare(
        `SELECT *, (SELECT works_on FROM turns WHERE turns.id = task_changes.turn_id) AS works_on
         FROM task_changes WHERE task_id = ? AND (? IS NULL OR id < ?)
         ORDER BY id DESC LIMIT ?`,
      )
      .all(taskId, after, after, limit + 1);
    return {
      value: {
        botId: String(task.bot_id),
        complete: task.files_cut === 0,
        rows: rows.slice(0, limit),
        next: rows.length > limit ? Number(rows[limit - 1]?.id) : null,
      },
    };
  },
  /** The task's bot, and the row of the task's changes that names `path` inside the bot's folder. */
  "task.change"(db, payload) {
    const task = db.prepare("SELECT bot_id FROM tasks WHERE id = ?").get(String(payload.taskId));
    if (task === undefined) return { refused: NO_TASK };
    const found = db
      .prepare("SELECT * FROM task_changes WHERE task_id = ? AND outside = 0 AND path = ?")
      .get(String(payload.taskId), String(payload.path));
    return { value: { botId: String(task.bot_id), row: found ?? null } };
  },
};

// The folder an installed engine's program is in: a folder for each version, and beside them the
// links that name the one in use and the one kept from before. It loads nothing else of the engine,
// so the app's main process can look there without loading one.
import { lstatSync, readlinkSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { VERSION_PATTERN } from "./version.ts";

/** The link beside a packaged engine's version folders that names the version in use. */
export const CURRENT_LINK = "current";
/** The link in the install root that names the version an update kept, for `update --back`. */
export const PREVIOUS_LINK = "previous";

type Identity = { dev: number; ino: number };

/**
 * A folder's identity, following links; undefined when there is nothing there. Throws when that
 * can't be told now: for what removes a version, that is never "nothing there".
 */
export function identityNow(path: string): Identity | undefined {
  try {
    const { dev, ino } = statSync(path);
    return { dev, ino };
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === "ENOENT" || code === "ENOTDIR") return undefined;
    throw error;
  }
}

/** `identityNow`; undefined too when it can't be told. */
export function identity(path: string): Identity | undefined {
  try {
    return identityNow(path);
  } catch {
    return undefined;
  }
}

export const sameFolder = (a: string, b: string): boolean => {
  const [x, y] = [identity(a), identity(b)];
  return x !== undefined && y !== undefined && x.dev === y.dev && x.ino === y.ino;
};

export const isFile = (path: string): boolean => {
  try {
    return lstatSync(path).isFile();
  } catch {
    return false;
  }
};

/** The version whose folder in `root` the link `current` names; undefined for anything else. */
export function versionInUse(root: string): string | undefined {
  const current = join(root, CURRENT_LINK);
  try {
    if (!lstatSync(current).isSymbolicLink()) return undefined;
    const name = basename(readlinkSync(current));
    return VERSION_PATTERN.test(name) && sameFolder(current, join(root, name)) ? name : undefined;
  } catch {
    return undefined;
  }
}

/** The version `update --back` goes to: the one `previous` names, whole and not in use. */
export function versionKept(root: string): string | undefined {
  let kept: string;
  try {
    kept = readlinkSync(join(root, PREVIOUS_LINK));
  } catch {
    return undefined;
  }
  const lib = join(root, kept, "lib");
  return VERSION_PATTERN.test(kept) &&
    !sameFolder(join(root, CURRENT_LINK), join(root, kept)) &&
    isFile(join(lib, "node")) &&
    isFile(join(lib, "engine.mjs"))
    ? kept
    : undefined;
}

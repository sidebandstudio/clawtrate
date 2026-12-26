import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { sameButCapitals, sameHome } from "./same-folder.ts";

/** A home's id, from the path it was reached by, its links followed. */
export const homeId = (dir: string): string => idOf(realpathSync(dir));
const idOf = (real: string) => createHash("sha256").update(real).digest("hex").slice(0, 16);

/** `path` with its links followed, by `resolve`; undefined when nothing is there. */
function followed(path: string, resolve: (path: string) => string): string | undefined {
  try {
    return resolve(path);
  } catch {
    return undefined;
  }
}

/** The Windows drive a path is on, `\\?\` before it or not; undefined for any other path. */
const driveOf = (path: string): string | undefined =>
  /^(?:\\\\\?\\)?([a-z]:)\\/i.exec(path)?.[1]?.toLowerCase();

/**
 * The path a new home at `own` takes its id from: `onDisk`, the one the disk gives, where the two
 * differ only in capitals, or are on one Windows drive. There `own` has a short name in it, or
 * `\\?\` before it. Else `own`: the disk gives another path altogether.
 */
export function lastingPath(own: string, onDisk: string): string {
  const drive = driveOf(own);
  const isOneDrive = drive !== undefined && drive === driveOf(onDisk);
  return isOneDrive || sameButCapitals(own, onDisk) ? onDisk : own;
}

/**
 * Every id the home at `dir` may have: by that path, by each of `names` that is the same folder on
 * the disk, and by the path the disk itself gives. The last is the one a new home takes: by that
 * path, as the disk writes it (`lastingPath`). Where the disk gives another path altogether, as for
 * a drive letter that stands for a folder on another computer, that one may change while `dir` stays.
 */
export function homeIds(dir: string, names: readonly string[]): string[] {
  const own = realpathSync(dir);
  const paths = names
    .map((path) => followed(path, realpathSync))
    .filter((path) => path !== undefined && sameHome(path, own)) as string[];
  const onDisk = followed(own, realpathSync.native) ?? own;
  const last = lastingPath(own, onDisk);
  return [...new Set([own, ...paths, onDisk].filter((path) => path !== last)), last].map(idOf);
}

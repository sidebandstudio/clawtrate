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

/**
 * Every id the home at `dir` may have: by that path, by each of `names` that is the same folder on
 * the disk, and by the path the disk itself gives. The last is the one a new home takes: by that
 * path, in the disk's own capitals. Where the disk gives another path altogether, as for a drive
 * letter that stands for a folder on another computer, that one may change while `dir` stays.
 */
export function homeIds(dir: string, names: readonly string[]): string[] {
  const own = realpathSync(dir);
  const paths = names
    .map((path) => followed(path, realpathSync))
    .filter((path) => path !== undefined && sameHome(path, own)) as string[];
  const onDisk = followed(own, realpathSync.native) ?? own;
  const last = sameButCapitals(own, onDisk) ? onDisk : own;
  return [...new Set([own, ...paths, onDisk].filter((path) => path !== last)), last].map(idOf);
}

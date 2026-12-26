// How a link to a bot's copy of a shared skill is told from every other link: by what it says and by
// the ids of the folder it leads to. Only looks; `copies.ts` decides what to do with one.
import { lstatSync, readlinkSync, statSync } from "node:fs";
import { resolve } from "node:path";
import type { SeenId } from "../bots/junctions.ts";
import { NO_FILE_INDEX } from "../bots/skills.ts";

/** A link and the real folder it leads to, each by its own ids. */
export interface SeenLink {
  link: SeenId;
  folder: SeenId;
}

/**
 * The link at `path` while its target, as written, is `to` and what it leads to is the real folder
 * there, by that folder's ids. Undefined for anything else, a link by way of another one included,
 * and when any of it can't be read or the volume keeps no ids to tell folders apart by.
 */
export function linkTo(path: string, to: string): SeenLink | undefined {
  try {
    const led = statSync(path, { bigint: true });
    const link = lstatSync(path, { bigint: true });
    const folder = lstatSync(to, { bigint: true });
    if (!link.isSymbolicLink() || readlinkSync(path) !== resolve(to)) return undefined;
    if (!folder.isDirectory() || folder.ino === 0n || folder.ino === NO_FILE_INDEX)
      return undefined;
    if (!sameId(led, folder)) return undefined;
    return {
      link: { dev: link.dev, ino: link.ino },
      folder: { dev: folder.dev, ino: folder.ino },
    };
  } catch {
    return undefined;
  }
}
export const sameId = (one: SeenId, other: SeenId): boolean =>
  one.dev === other.dev && one.ino === other.ino;

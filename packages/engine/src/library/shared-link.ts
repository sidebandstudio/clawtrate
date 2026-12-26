// How a link to a bot's copy of a shared skill is told from every other link: by what it says and by
// the ids of the folder at that path. Only looks, and never through the link, which could lead to
// another computer; `copies.ts` decides what to do with one.
import { lstatSync, readlinkSync } from "node:fs";
import { resolve } from "node:path";
import type { SeenId } from "../bots/junctions.ts";
import { unkept } from "../bots/skills.ts";

/** A link and the real folder at the path it says, each by its own ids. */
export interface SeenLink {
  link: SeenId;
  folder: SeenId;
}

/**
 * The link at `path` while its target, as written, is `to`, and the real folder there, looked at by
 * that path alone: its caller confirms the folders above it. Undefined for anything else, a link by way
 * of another one included, when any of it can't be read, and when a volume keeps no ids for one of the
 * two (`unkept`).
 */
export function linkTo(path: string, to: string): SeenLink | undefined {
  try {
    const link = lstatSync(path, { bigint: true });
    if (!link.isSymbolicLink() || readlinkSync(path) !== resolve(to)) return undefined;
    const folder = lstatSync(to, { bigint: true });
    if (!folder.isDirectory() || unkept(link) || unkept(folder)) return undefined;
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

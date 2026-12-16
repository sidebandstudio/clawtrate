// A home in a folder the person chooses, rather than one found where OpenClaw or Hermes keep it.
// Only what the folder is, and the names of two entries in it, are looked at: nothing is read.
import { lstatSync, realpathSync, type Stats } from "node:fs";
import { join, parse, resolve, sep } from "node:path";
import { WHY, findInside, isFile, localPath, staysLocal, within } from "./files.ts";

/**
 * A folder kept out, as the system names it; as given when it is not there, since nothing is
 * inside it then. Throws when it can't be resolved for another reason.
 */
function keptOut(folder: string): string {
  try {
    return realpathSync.native(folder);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return resolve(folder);
    throw error;
  }
}

/**
 * The product whose home `given` is; `link` when a part of it is a link, `missing` when a part
 * isn't there; otherwise undefined when it is not one the reader takes. `given` must be absolute
 * and resolved (the caller checks its text). On Windows, one on a network share or a device is
 * refused by its text, before it is resolved or anything is looked at (`localPath`), and only the
 * spelling checked there, `dir`, is looked at. Every part of it is looked at without following a
 * link, and none may be one, the way the reader walks below each root; the last must be a folder
 * of the user this process runs as (where the system has users by number). An OpenClaw home has
 * `openclaw.json`, a file or a link to one as OpenClaw reads it, when what the link leads through
 * stays local (`staysLocal`); a Hermes home has a plain `config.yaml` or `state.db` at its top. A
 * folder with both is OpenClaw's. A folder that is one of `keepOut`, or inside one, as the system
 * resolves them, is refused: the caller's own folders, where what it writes could pass for a
 * home. Both are compared as the system spells them, since on Windows another letter case or a
 * short (8.3) name names the same folder; `dir` is resolved only once no part of it is a link,
 * and is refused when it or a folder kept out can't be.
 */
export function chosenHomeKind(
  given: string,
  keepOut: readonly string[],
): "openclaw" | "hermes" | "link" | "missing" | undefined {
  const dir = localPath(given);
  if (dir === undefined) return undefined;
  const { root } = parse(dir);
  let path = root;
  let stat: Stats | undefined;
  try {
    for (const part of dir.slice(root.length).split(sep).filter(Boolean)) {
      path = join(path, part);
      stat = lstatSync(path, { throwIfNoEntry: false });
      if (stat === undefined) return "missing";
      if (stat.isSymbolicLink()) return "link";
    }
    if (stat === undefined || !stat.isDirectory()) return undefined;
    const uid = process.getuid?.();
    if (uid !== undefined && stat.uid !== uid) return undefined;
    const real = realpathSync.native(dir);
    if (keepOut.some((folder) => within(real, keptOut(folder)))) return undefined;
    const settings = findInside(dir, "openclaw.json");
    if (isFile(settings)) return "openclaw";
    if ("why" in settings && settings.why === WHY.link)
      return staysLocal(join(dir, "openclaw.json")) ? "openclaw" : undefined;
    if (isFile(findInside(dir, "config.yaml")) || isFile(findInside(dir, "state.db")))
      return "hermes";
  } catch {
    return undefined;
  }
  return undefined;
}

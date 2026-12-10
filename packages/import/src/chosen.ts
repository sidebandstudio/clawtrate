// A home in a folder the person chooses, rather than one found where OpenClaw or Hermes keep it.
// Only what the folder is, and the names of two entries in it, are looked at: nothing is read.
import { lstatSync, type Stats } from "node:fs";
import { join, parse, sep } from "node:path";
import { WHY, findInside, isFile } from "./files.ts";

/**
 * The product whose home `dir` is, or undefined when it is not one the reader takes. `dir` must
 * be absolute and resolved (the caller checks its text). Every part of it is looked at without
 * following a link, and none may be one, the way the reader walks below each root; the last must
 * be a folder of the user this process runs as (where the system has users by number). An
 * OpenClaw home has `openclaw.json`, a file or a link to one as OpenClaw reads it; a Hermes home
 * has a plain `config.yaml` or `state.db` at its top. A folder with both is OpenClaw's.
 */
export function chosenHomeKind(dir: string): "openclaw" | "hermes" | undefined {
  const { root } = parse(dir);
  let path = root;
  let stat: Stats | undefined;
  try {
    for (const part of dir.slice(root.length).split(sep).filter(Boolean)) {
      path = join(path, part);
      stat = lstatSync(path, { throwIfNoEntry: false });
      if (stat === undefined || stat.isSymbolicLink()) return undefined;
    }
    if (stat === undefined || !stat.isDirectory()) return undefined;
    const uid = process.getuid?.();
    if (uid !== undefined && stat.uid !== uid) return undefined;
    const settings = findInside(dir, "openclaw.json");
    if (isFile(settings) || ("why" in settings && settings.why === WHY.link)) return "openclaw";
    if (isFile(findInside(dir, "config.yaml")) || isFile(findInside(dir, "state.db")))
      return "hermes";
  } catch {
    return undefined;
  }
  return undefined;
}

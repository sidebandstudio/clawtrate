// The folders a bot's files are read from, and the folders no setting can lead the reader into.
import { readdirSync, realpathSync, statSync, type Stats } from "node:fs";
import { join } from "node:path";
import { WHY, entriesOrNone, findInside, isDir, rootFolder, type SeenFolder } from "./files.ts";
import { foldersOf, isOneOf, isWithin, type Folders } from "./same-folder.ts";

/** A folder the reader may read, as it was when it was allowed: what is read there has to be in it. */
export type Allowed = { path: string; outside: boolean; folders: readonly SeenFolder[] };
export type Root = Allowed | { why: string };

export type HomePolicy = {
  /** The home itself. */
  home: Folders;
  /** The home as it was found. */
  folders: readonly SeenFolder[];
  /** Never read, nor anything inside them. */
  sealed: Folders;
  /** Never read as a whole: the home itself and its `agents` folder. */
  exact: Folders;
};

/** `path` as the system names it; by Node's own walk on a drive the system can't name. */
function real(path: string): string | undefined {
  for (const resolve of [realpathSync.native, realpathSync]) {
    try {
      return resolve(path);
    } catch {
      // The other way, else nothing is there.
    }
  }
  return undefined;
}

/** The home's sign-in, state and Codex folders, resolved as they are on the disk. */
export function homePolicy(dir: string): HomePolicy {
  const folders = rootFolder(dir);
  const home = realpathSync(dir);
  const agents = findInside(dir, "agents");
  const codexHomes = isDir(agents)
    ? entriesOrNone(agents.path).map(({ name }) => join(agents.path, name, "agent", "codex-home"))
    : [];
  const sealed = [join(dir, "credentials"), join(dir, "state"), ...codexHomes].flatMap((path) => [
    path.replace(dir, home),
    ...(real(path) ? [real(path) as string] : []),
  ]);
  // By both its names: a disk may keep no number to compare by.
  const homes = [home, real(dir) ?? home];
  return {
    home: foldersOf(homes),
    folders,
    sealed: foldersOf(sealed),
    exact: foldersOf([...homes, real(join(dir, "agents")) ?? join(home, "agents")]),
  };
}

/** `path` as a root, when it is a folder the reader may read. */
export function checkRoot(policy: HomePolicy, path: string): Root {
  let stat: Stats | undefined;
  try {
    stat = statSync(path, { throwIfNoEntry: false });
  } catch {
    return { why: WHY.unreadable };
  }
  if (!stat?.isDirectory()) return { why: WHY.missing };
  const folders = rootFolder(path);
  const resolved = real(path);
  if (resolved === undefined) return { why: WHY.missing };
  if (isOneOf(resolved, policy.exact) || isWithin(resolved, policy.sealed)) {
    return { why: WHY.neverRead };
  }
  try {
    readdirSync(path);
  } catch {
    return { why: WHY.unreadable };
  }
  return { path, outside: !isWithin(resolved, policy.home), folders };
}

/** A folder the reader names itself, `rel` inside `root`: never through a link. */
export function builtRoot(policy: HomePolicy, root: string, rel: string): Root {
  const found = findInside(root, rel);
  if (!isDir(found)) return { why: "why" in found ? found.why : WHY.missing };
  return checkRoot(policy, found.path);
}

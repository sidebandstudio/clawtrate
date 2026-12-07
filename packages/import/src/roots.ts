// The folders a bot's files are read from, and the folders no setting can lead the reader into.
import { readdirSync, realpathSync, statSync } from "node:fs";
import { join, sep } from "node:path";
import { WHY, findInside, isDir } from "./files.ts";

export type Root = { path: string; outside: boolean } | { why: string };

export type HomePolicy = {
  dir: string;
  real: string;
  /** Never read, nor anything inside them. */
  sealed: string[];
  /** Never read as a whole: the home itself and its `agents` folder. */
  exact: string[];
};

const real = (path: string): string | undefined => {
  try {
    return realpathSync(path);
  } catch {
    return undefined;
  }
};

/** The home's sign-in, state and Codex folders, resolved as they are on the disk. */
export function homePolicy(dir: string): HomePolicy {
  const home = realpathSync(dir);
  const agents = findInside(dir, "agents");
  const codexHomes = isDir(agents)
    ? readdirSync(agents.path).map((name) => join(agents.path, name, "agent", "codex-home"))
    : [];
  const sealed = [join(dir, "credentials"), join(dir, "state"), ...codexHomes].flatMap((path) => [
    path.replace(dir, home),
    ...(real(path) ? [real(path) as string] : []),
  ]);
  return {
    dir,
    real: home,
    sealed,
    exact: [home, real(join(dir, "agents")) ?? join(home, "agents")],
  };
}

const within = (path: string, folder: string) => path === folder || path.startsWith(folder + sep);

/** `path` as a root, when it is a folder the reader may read. */
export function checkRoot(policy: HomePolicy, path: string): Root {
  if (!statSync(path, { throwIfNoEntry: false })?.isDirectory()) return { why: WHY.missing };
  const resolved = real(path);
  if (resolved === undefined) return { why: WHY.missing };
  if (policy.exact.includes(resolved) || policy.sealed.some((folder) => within(resolved, folder))) {
    return { why: WHY.neverRead };
  }
  return { path, outside: !within(resolved, policy.real) };
}

/** A folder the reader names itself, `rel` inside `root`: never through a link. */
export function builtRoot(policy: HomePolicy, root: string, rel: string): Root {
  const found = findInside(root, rel);
  if (!isDir(found)) return { why: "why" in found ? found.why : WHY.missing };
  return checkRoot(policy, found.path);
}

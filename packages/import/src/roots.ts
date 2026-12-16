// The folders a bot's files are read from, and the folders no setting can lead the reader into.
import { lstatSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  WHY,
  findInside,
  isDir,
  listInside,
  realPath,
  seeInside,
  seeRoot,
  staysLocal,
  stillLeads,
  within,
} from "./files.ts";
import type { RootSeen } from "./types.ts";

/** A folder the reader may read, with where it led when it was checked; or why it may not. */
export type Root = { path: string; outside: boolean; seen: RootSeen } | { why: string };

export type HomePolicy = {
  dir: string;
  real: string;
  /** Never read, nor anything inside them. */
  sealed: string[];
  /** Never read as a whole: the home itself and its `agents` folder. */
  exact: string[];
  /** Where one of those folders is could not be told, so no folder can be shown to be outside them. */
  unsure: boolean;
  /**
   * The `agents` folder is a link. It is never listed, nor anything below it looked at, so where
   * each bot's Codex home is can't be told, and no folder the settings name or the reader builds
   * can be shown to be outside one.
   */
  linkedAgents: boolean;
};

/**
 * `path` as it is on the disk, or undefined when it is not there (nor a folder on the way to it).
 * Throws when that can't be told: a link on the way leads to a network share or a device, and is
 * never followed (`staysLocal`), or it can't be resolved for another reason.
 */
function where(path: string): string | undefined {
  if (!staysLocal(path)) throw new Error(`${path} is ${WHY.notLocal}`);
  try {
    return realPath(path);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return undefined;
    throw error;
  }
}

/**
 * The home's sign-in, state and Codex folders, resolved as they are on the disk; `seen` is where
 * `dir` led as the reader saw it. The `agents` folder is listed only while it is the home's own
 * (`listInside`): one that is a link is never listed, nor anything below it looked at
 * (`linkedAgents`). When where one of them is can't be told (`where`), or the `agents` folder
 * can't be listed, the policy is unsure. Either way it refuses every root, named by the settings
 * or built by the reader (`checkRoot`, `builtRoot`).
 */
export function homePolicy(dir: string, seen: RootSeen): HomePolicy {
  const home = seen.real;
  try {
    const listed = listInside(dir, seen, "agents");
    const linkedAgents = "why" in listed && listed.why === WHY.link;
    if ("why" in listed && !linkedAgents && listed.why !== WHY.missing) throw new Error(listed.why);
    const names = Array.isArray(listed) ? listed.map((entry) => entry.name) : [];
    const codexHomes = names.map((name) => join(dir, "agents", name, "agent", "codex-home"));
    const sealed = [join(dir, "credentials"), join(dir, "state"), ...codexHomes].flatMap((path) => {
      const resolved = where(path);
      return [path.replace(dir, home), ...(resolved === undefined ? [] : [resolved])];
    });
    const agents = linkedAgents ? undefined : where(join(dir, "agents"));
    const exact = [home, agents ?? join(home, "agents")];
    return { dir, real: home, sealed, exact, unsure: false, linkedAgents };
  } catch {
    return { dir, real: home, sealed: [], exact: [home], unsure: true, linkedAgents: false };
  }
}

/** `path`, seen as `seen`, as a root, when it is a folder the reader may read. */
function allowed(policy: HomePolicy, path: string, seen: RootSeen): Root {
  const resolved = seen.real;
  if (policy.exact.includes(resolved) || policy.sealed.some((folder) => within(resolved, folder))) {
    return { why: WHY.neverRead };
  }
  // Each with its id as it is now, looked at without following a link: a read below the root
  // compares each folder on its way with these (`findInside`), never resolving one.
  const sealed = policy.sealed
    .filter((folder) => within(folder, resolved))
    .map((path) => {
      try {
        const stat = lstatSync(path, { bigint: true, throwIfNoEntry: false });
        if (stat?.isDirectory() && stat.ino !== 0n) return { path, id: `${stat.dev}:${stat.ino}` };
      } catch {
        // Matched by its place alone.
      }
      return { path };
    });
  return {
    path,
    outside: !within(resolved, policy.real),
    seen: sealed.length ? { ...seen, sealed } : seen,
  };
}

/**
 * `path`, a folder the settings name, as a root, when it is a folder the reader may read. Nothing
 * is looked at when the policy can't show a folder is outside the ones never read (`unsure`,
 * `linkedAgents`), nor past a link on the way that leads to a network share or a device
 * (`staysLocal`).
 */
export function checkRoot(policy: HomePolicy, path: string): Root {
  if (policy.unsure || policy.linkedAgents) return { why: WHY.unsure };
  if (!staysLocal(path)) return { why: WHY.notLocal };
  if (!statSync(path, { throwIfNoEntry: false })?.isDirectory()) return { why: WHY.missing };
  const seen = seeRoot(path);
  if (seen === undefined) return { why: WHY.missing };
  return allowed(policy, path, seen);
}

/**
 * A folder the reader names itself, `rel` inside `root`, a folder seen as `seen`: never through a
 * link, and only where it is `root`'s own once resolved (`seeInside`), so a link put in its place
 * since the reader looked at it leads nowhere. Nothing below `root` is looked at once it no longer
 * leads where it was seen (`stillLeads`). Refused, as every folder the settings name is, when the
 * policy can't show it is outside the folders never read (`unsure`, `linkedAgents`): an `agents`
 * link can make a bot's Codex home any folder below it.
 */
export function builtRoot(policy: HomePolicy, root: string, seen: RootSeen, rel: string): Root {
  if (!stillLeads(root, seen)) return { why: WHY.outside };
  const found = findInside(root, rel, seen);
  if (!isDir(found)) return { why: "why" in found ? found.why : WHY.missing };
  if (policy.unsure || policy.linkedAgents) return { why: WHY.unsure };
  const inside = seeInside(root, seen, rel);
  return "why" in inside ? inside : allowed(policy, found.path, inside);
}

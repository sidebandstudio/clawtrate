import { lstatSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { localPath, realOrGiven, staysLocal } from "../files.ts";
import type { HermesHomeCandidate } from "../types.ts";

/**
 * Whether `a` and `b` are one entry, by volume and file id, each looked at without following it
 * when it is a link; false when either is not there or can't be looked at.
 */
function sameEntry(a: string, b: string): boolean {
  try {
    const first = lstatSync(a, { bigint: true, throwIfNoEntry: false });
    const second = lstatSync(b, { bigint: true, throwIfNoEntry: false });
    return (
      first !== undefined &&
      second !== undefined &&
      first.ino !== 0n &&
      first.ino === second.ino &&
      first.dev === second.dev
    );
  } catch {
    return false;
  }
}

/**
 * The folders that may be Hermes homes: the folder `HERMES_HOME` names (absolute, `~/` or on
 * Windows `~\`, or relative to `home`), on Windows `%LOCALAPPDATA%\hermes`, and `.hermes` under `home`. A
 * `HERMES_HOME` naming one profile (`<root>/profiles/<name>`) gives its root, since every profile
 * is read, and that profile, which `readHermesHome` marks active. Nothing inside them is opened.
 * The places follow OpenClaw's Hermes importer (extensions/migrate-hermes/source.ts). On Windows,
 * a folder on a network share or a device, or that a link on the way leads to one, is never looked
 * at (`localPath`, `staysLocal`): each variable's text, and `home`'s, is checked before anything
 * is joined to it or resolved, since that makes an incomplete prefix such as `//` or `\\server` a
 * drive's path. Once a folder is known to be local, it is compared as the system spells it, so one
 * folder named two ways, as another letter case or a short (8.3) name can on Windows, is found once.
 */
export function findHermesHomes({
  home,
  env,
  platform,
}: {
  home: string;
  env: Record<string, string | undefined>;
  platform?: NodeJS.Platform;
}): HermesHomeCandidate[] {
  const found: HermesHomeCandidate[] = [];
  /** `path` as checked, when it is a local folder; undefined otherwise. */
  const folder = (path: string) => {
    const dir = localPath(path);
    return dir !== undefined &&
      staysLocal(dir) &&
      statSync(dir, { throwIfNoEntry: false })?.isDirectory() === true
      ? dir
      : undefined;
  };
  /** Each folder found, as the system spells it. */
  const seen = new Set<string>();
  const add = (path: string, from: HermesHomeCandidate["from"], profile?: string) => {
    const dir = folder(path);
    if (dir === undefined) return;
    const real = realOrGiven(dir);
    if (seen.has(real)) return;
    seen.add(real);
    found.push({ dir, from, ...(profile === undefined ? {} : { profile }) });
  };
  const variable = (name: string) => {
    const value = env[name]?.trim();
    return value && localPath(value) !== undefined ? value : undefined;
  };
  // Undefined when it names a share or a device: no folder under it is looked at.
  const base = localPath(home);
  const underHome = (...parts: string[]) => (base === undefined ? undefined : join(base, ...parts));
  const configured = variable("HERMES_HOME");
  if (configured) {
    const given =
      configured === "~" ||
      configured.startsWith("~/") ||
      (platform === "win32" && configured.startsWith("~\\"))
        ? underHome(configured.slice(1))
        : isAbsolute(configured)
          ? resolve(configured)
          : base === undefined
            ? undefined
            : resolve(base, configured);
    const dir = given === undefined ? undefined : folder(given);
    // Hermes runs the profile it names (hermes_cli/main.py); one that is not there gives nothing.
    // It names one when the folder that holds it is a root's `profiles` entry itself, by its
    // volume and file id, as the system finds both: `PROFILES\CODER` and a short (8.3) name can
    // be `Profiles\coder` on Windows, and are another folder where letter case counts. The root
    // it is named under comes first, its `profiles` entry compared as it is, never followed: the
    // read leaves a `profiles` that is a link out, and a folder that link leads to is a home of
    // its own, by whatever name. Then the root the holder resolves into, so a link to a root's own
    // `profiles` folder names a profile of that root. The profile itself is never resolved to
    // decide this: one that is a link is still the root's, by the name given, and the read leaves
    // it out as one.
    if (dir !== undefined) {
      const holder = realOrGiven(dirname(dir));
      /** Whether `entry` is `root`'s `profiles` entry, neither followed when it is a link. */
      const holds = (root: string, entry: string) => sameEntry(join(root, "profiles"), entry);
      const named = dirname(dirname(dir));
      const root = holds(named, dirname(dir))
        ? named
        : holds(dirname(holder), holder)
          ? dirname(holder)
          : undefined;
      if (root === undefined) add(dir, "hermes-home");
      else {
        const entry = lstatSync(dir, { throwIfNoEntry: false });
        if (entry) {
          const name = entry.isSymbolicLink() ? basename(dir) : basename(realOrGiven(dir));
          add(root, "hermes-home", name);
        }
      }
    }
  }
  if (platform === "win32") {
    // One that names a share or a device gives nothing: Hermes would not look in the default.
    const local = env.LOCALAPPDATA?.trim()
      ? variable("LOCALAPPDATA")
      : underHome("AppData", "Local");
    if (local !== undefined) add(join(local, "hermes"), "local-app-data");
  }
  const own = underHome(".hermes");
  if (own !== undefined) add(own, "default");
  return found;
}

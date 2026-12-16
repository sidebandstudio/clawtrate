import { readdirSync, statSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { localPath, realOrGiven, staysLocal } from "./files.ts";
import type { OpenClawHomeCandidate } from "./types.ts";

const NAMED = /^\.openclaw(?:-(.+))?$/;
const LEGACY = new Set([".clawdbot", ".moltbot"]);

/**
 * The folders under `home` that may be OpenClaw homes: `.openclaw`, `.openclaw-<profile>`,
 * the older `.clawdbot` and `.moltbot`, and the folder `OPENCLAW_STATE_DIR` names (absolute,
 * or relative to `home`). Nothing inside them is opened. On Windows, a folder on a network share
 * or a device, or that a link on the way leads to one, is never looked at (`localPath`,
 * `staysLocal`): the variable's text is checked before it is resolved, and `home`'s before a
 * relative folder is resolved against it or it is listed, since resolving makes an incomplete
 * prefix such as `\\server` a drive's path. Once a folder is known to be local, it is compared as
 * the system spells it, so one folder named two ways, as another letter case or a short (8.3) name
 * can on Windows, is found once, as first named.
 */
export function findOpenClawHomes({
  home,
  env,
}: {
  home: string;
  env: Record<string, string | undefined>;
}): OpenClawHomeCandidate[] {
  const found: OpenClawHomeCandidate[] = [];
  /** Each folder found, as the system spells it. */
  const seen = new Set<string>();
  const add = (path: string, from: OpenClawHomeCandidate["from"]) => {
    const dir = localPath(path);
    if (dir === undefined || !staysLocal(dir)) return;
    if (!statSync(dir, { throwIfNoEntry: false })?.isDirectory()) return;
    const real = realOrGiven(dir);
    if (seen.has(real)) return;
    seen.add(real);
    found.push({ dir, from });
  };
  const listed = localPath(home);
  const stateDir = env.OPENCLAW_STATE_DIR?.trim();
  if (stateDir && localPath(stateDir) !== undefined) {
    if (isAbsolute(stateDir)) add(resolve(stateDir), "state-dir");
    else if (listed !== undefined) add(resolve(listed, stateDir), "state-dir");
  }
  if (listed === undefined || !staysLocal(listed)) return found;
  for (const name of readdirSync(listed).sort()) {
    const named = NAMED.exec(name);
    if (named) add(join(listed, name), named[1] === undefined ? "default" : "profile");
    else if (LEGACY.has(name)) add(join(listed, name), "legacy");
  }
  return found;
}

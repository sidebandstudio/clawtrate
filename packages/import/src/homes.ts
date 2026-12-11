import { readdirSync, statSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import type { OpenClawHomeCandidate } from "./types.ts";

const NAMED = /^\.openclaw(?:-(.+))?$/;
const LEGACY = new Set([".clawdbot", ".moltbot"]);

/**
 * The folders under `home` that may be OpenClaw homes: `.openclaw`, `.openclaw-<profile>`,
 * the older `.clawdbot` and `.moltbot`, and the folder `OPENCLAW_STATE_DIR` names (absolute,
 * or relative to `home`). Nothing inside them is opened.
 */
export function findOpenClawHomes({
  home,
  env,
}: {
  home: string;
  env: Record<string, string | undefined>;
}): OpenClawHomeCandidate[] {
  const found: OpenClawHomeCandidate[] = [];
  const add = (dir: string, from: OpenClawHomeCandidate["from"]) => {
    if (found.some((each) => each.dir === dir)) return;
    if (statSync(dir, { throwIfNoEntry: false })?.isDirectory()) found.push({ dir, from });
  };
  const stateDir = env.OPENCLAW_STATE_DIR?.trim();
  if (stateDir)
    add(isAbsolute(stateDir) ? resolve(stateDir) : resolve(home, stateDir), "state-dir");
  for (const name of readdirSync(home).sort()) {
    const named = NAMED.exec(name);
    if (named) add(join(home, name), named[1] === undefined ? "default" : "profile");
    else if (LEGACY.has(name)) add(join(home, name), "legacy");
  }
  return found;
}

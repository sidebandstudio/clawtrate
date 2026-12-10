import { statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import type { HermesHomeCandidate } from "../types.ts";

/**
 * The folders that may be Hermes homes: the folder `HERMES_HOME` names (absolute, `~/`, or
 * relative to `home`), on Windows `%LOCALAPPDATA%\hermes`, and `.hermes` under `home`. A
 * `HERMES_HOME` naming one profile (`<root>/profiles/<name>`) gives its root, since every profile
 * is read, and that profile, which `readHermesHome` marks active. Nothing inside them is opened.
 * The places follow OpenClaw's Hermes importer (extensions/migrate-hermes/source.ts).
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
  const isDir = (dir: string) => statSync(dir, { throwIfNoEntry: false })?.isDirectory() === true;
  const add = (dir: string, from: HermesHomeCandidate["from"], profile?: string) => {
    if (found.some((each) => each.dir === dir) || !isDir(dir)) return;
    found.push({ dir, from, ...(profile === undefined ? {} : { profile }) });
  };
  const configured = env.HERMES_HOME?.trim();
  if (configured) {
    const dir =
      configured === "~" || configured.startsWith("~/")
        ? join(home, configured.slice(1))
        : isAbsolute(configured)
          ? resolve(configured)
          : resolve(home, configured);
    // Hermes runs the profile it names (hermes_cli/main.py); one that is not there gives nothing.
    if (basename(dirname(dir)) !== "profiles") add(dir, "hermes-home");
    else if (isDir(dir)) add(dirname(dirname(dir)), "hermes-home", basename(dir));
  }
  if (platform === "win32") {
    const local = env.LOCALAPPDATA?.trim() || join(home, "AppData", "Local");
    add(join(local, "hermes"), "local-app-data");
  }
  add(join(home, ".hermes"), "default");
  return found;
}

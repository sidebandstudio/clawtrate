import { readdirSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { sameHome } from "../same-folder.ts";
import type { HermesHomeCandidate } from "../types.ts";

/**
 * The folders that may be Hermes homes: the folder `HERMES_HOME` names (absolute, `~/`, or
 * relative to `home`), on Windows `%LOCALAPPDATA%\hermes`, and `.hermes` under `home`. A
 * `HERMES_HOME` naming one profile (`<root>/profiles/<name>`) gives its root, since every profile
 * is read, and that profile, which `readHermesHome` marks active. One folder is listed once, by the
 * last of its names here. Nothing inside them is opened.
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
    if (!isDir(dir)) return;
    const same = found.find((each) => sameHome(each.dir, dir));
    if (same) {
      if (same.dir !== dir) same.names = [...(same.names ?? []), same.dir];
      same.dir = dir;
      return;
    }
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
    const root = dirname(dirname(dir));
    const profiles = join(root, "profiles");
    if (!sameHome(dirname(dir), profiles)) add(dir, "hermes-home");
    else if (isDir(dir)) {
      // By the name its folder has, whatever capitals it is written in here.
      const names = readdirSync(profiles);
      const given = basename(dir);
      const isIt = (name: string) => sameHome(join(profiles, name), dir);
      add(root, "hermes-home", names.includes(given) ? given : (names.find(isIt) ?? given));
    }
  }
  if (platform === "win32") {
    const local = env.LOCALAPPDATA?.trim() || join(home, "AppData", "Local");
    add(join(local, "hermes"), "local-app-data");
  }
  add(join(home, ".hermes"), "default");
  return found;
}

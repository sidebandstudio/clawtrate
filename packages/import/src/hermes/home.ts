// Reading a Hermes home without changing it. A bot is a profile: the home's root is the profile
// `default`, and each folder under `profiles/` is another. Only the files named here are opened,
// the way Hermes's own export keeps to a list of the person's files (hermes_cli/profiles.py);
// everything else in a profile is reported in `skipped`, and the sign-ins and keys that list
// leaves out are never opened. Which profile is active follows OpenClaw's Hermes importer
// (extensions/migrate-hermes/source.ts).
import { createHash } from "node:crypto";
import { readdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import {
  WHY,
  andFolder,
  entries,
  fileFacts,
  findInside,
  goneReason,
  isDir,
  isFile,
  readText,
  rootFolder,
  skipUnlessMissing,
  type SeenFolder,
} from "../files.ts";
import type {
  OpenClawBot,
  OpenClawFile,
  OpenClawHome,
  OpenClawPicture,
  OpenClawSchedule,
  Skipped,
  UnreadableHome,
} from "../types.ts";
import type { GaveUp } from "../database.ts";
import { readHermesChats } from "./chats.ts";
import { readHermesSchedules } from "./schedules.ts";
import { readProfileMeta, readProfileSettings } from "./settings.ts";
import { readHermesSkills } from "./skills.ts";
import { holdsSecrets } from "./secrets.ts";
import { HERMES_WHY } from "./why.ts";

const DEFAULT = "default";
const PROFILE_NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/;

/** A profile's files, under the names the rest of the project uses. */
const FILES = [
  ["SOUL.md", "SOUL.md"],
  ["AGENTS.md", "AGENTS.md"],
  ["memories/MEMORY.md", "MEMORY.md"],
  ["memories/USER.md", "USER.md"],
] as const;
const PICTURES = ["assets/avatar.png", "assets/avatar.jpg", "assets/avatar.webp"];

/** What the reader opens at a profile's root; the root profile also has `profiles` and `active_profile`. */
const TAKEN = new Set([
  "SOUL.md",
  "AGENTS.md",
  "memories",
  "assets",
  "skills",
  "cron",
  "state.db",
  "state.db-wal",
  "state.db-shm",
  "state.db-journal",
  "profile.yaml",
  "config.yaml",
]);
const HOME_ONLY = new Set(["profiles", "active_profile"]);

export type HermesReadOptions = {
  /** The profile `HERMES_HOME` names (a candidate's `profile`): active whatever `active_profile` says. */
  activeProfile?: string;
};

type Context = {
  homeId: string;
  skipped: Skipped[];
  schedules: OpenClawSchedule[];
  /** The databases this read gave up on, for as long as its chats are read. */
  gaveUp: GaveUp;
};

/**
 * Whether the Hermes home at `dir` can be read, at the cost of a listing: the folder and each
 * profile's settings. No database, chat or file is opened: a profile's database that can't be read
 * leaves that bot's chats behind, counted, and never the home.
 */
export const canReadHermesHome = (dir: string): boolean => whyCantReadHermesHome(dir) === undefined;

/**
 * Why `canReadHermesHome` says no: the home's folder or its `profiles` can't be listed, or a
 * profile's settings can't be read.
 */
export function whyCantReadHermesHome(dir: string): UnreadableHome | undefined {
  const profiles = [dir];
  try {
    realpathSync(dir);
    readdirSync(dir);
    const folder = findInside(dir, "profiles");
    if (isDir(folder))
      for (const entry of entries(folder.path))
        if (entry.isDirectory() && PROFILE_NAME.test(entry.name) && entry.name !== DEFAULT)
          profiles.push(join(folder.path, entry.name));
  } catch {
    return "folder";
  }
  try {
    const readable = profiles.every((profile) => {
      const skipped: Skipped[] = [];
      readProfileMeta(profile, skipped);
      readProfileSettings(profile, skipped);
      return skipped.every((each) => each.what !== "settings");
    });
    return readable ? undefined : "settings";
  } catch {
    return "settings";
  }
}

/**
 * Reads the Hermes home at `dir` without changing it: every profile as a bot, with its files,
 * skills and past chats, and its schedules, with everything it left behind in `skipped`.
 */
export function readHermesHome(dir: string, options: HermesReadOptions = {}): OpenClawHome {
  const homeId = createHash("sha256").update(realpathSync(dir)).digest("hex").slice(0, 16);
  const context: Context = { homeId, skipped: [], schedules: [], gaveUp: new Set() };
  // Each with its folder as it was found: what is read there later has to be in that one.
  const own = rootFolder(dir);
  const profiles: { id: string; dir: string; folders: readonly SeenFolder[] }[] = [
    { id: DEFAULT, dir, folders: own },
  ];
  const folder = findInside(dir, "profiles");
  if (isDir(folder)) {
    const above = andFolder(own, folder.path);
    for (const entry of entries(folder.path)) {
      const path = join(folder.path, entry.name);
      const folders = above && andFolder(above, path);
      if (entry.isSymbolicLink())
        context.skipped.push({ what: "profile", where: path, why: WHY.link });
      else if (!entry.isDirectory())
        context.skipped.push({ what: "file", where: path, why: WHY.notTaken });
      else if (!PROFILE_NAME.test(entry.name) || entry.name === DEFAULT)
        context.skipped.push({ what: "profile", where: path, why: HERMES_WHY.notProfile });
      else if (folders === undefined)
        context.skipped.push({ what: "profile", where: path, why: WHY.changed });
      else profiles.push({ id: entry.name, dir: path, folders });
    }
  } else skipUnlessMissing(context.skipped, "profiles", join(dir, "profiles"), folder);
  const named =
    options.activeProfile ??
    readText(dir, "active_profile", 1024)
      ?.replace(/^\uFEFF/, "")
      .trim();
  const active = profiles.some(({ id }) => id === named) ? named : DEFAULT;
  const bots = profiles.map((profile) => readProfile(context, profile, profile.id === active));
  return { dir, id: homeId, bots, schedules: context.schedules, skipped: context.skipped };
}

function readProfile(
  context: Context,
  { id, dir, folders }: { id: string; dir: string; folders: readonly SeenFolder[] },
  active: boolean,
): OpenClawBot {
  const { skipped } = context;
  const before = skipped.length;
  sweep(dir, id === DEFAULT, skipped);
  const meta = readProfileMeta(dir, skipped);
  const owner = { home: context.homeId, agent: id };
  const picture = readPicture(dir, skipped);
  context.schedules.push(...readHermesSchedules(dir, owner, skipped));
  const files = readFiles(dir, folders, skipped);
  const settings = readProfileSettings(dir, skipped);
  const skills = readHermesSkills(dir, folders, settings, skipped);
  // What is counted as left behind says whose it is.
  for (const entry of skipped.slice(before)) if (entry.left) entry.bot = id;
  return {
    source: owner,
    id,
    name: meta.name ?? id,
    ...(picture === undefined ? {} : { picture }),
    workspace: dir,
    active,
    ...(meta.previousNames.length > 0 ? { previousNames: meta.previousNames } : {}),
    ...(settings.model === undefined ? {} : { model: settings.model }),
    files,
    skills,
    chats: readHermesChats(dir, owner, skipped, context.gaveUp),
  };
}

/** Reports everything at the profile's root that isn't read, and the parts of read folders that aren't. */
function sweep(dir: string, isHome: boolean, skipped: Skipped[]): void {
  for (const entry of entries(dir)) {
    const path = join(dir, entry.name);
    const what = entry.isDirectory() ? "folder" : "file";
    if (TAKEN.has(entry.name) || (isHome && HOME_ONLY.has(entry.name))) continue;
    if (holdsSecrets(entry.name)) skipped.push({ what, where: path, why: HERMES_WHY.secret });
    else if (entry.name === "logs") skipped.push({ what, where: path, why: WHY.neverRead });
    else if (entry.isSymbolicLink()) skipped.push({ what: "file", where: path, why: WHY.link });
    else skipped.push({ what, where: path, why: WHY.notTaken });
  }
  const keep: Record<string, string[]> = {
    memories: ["MEMORY.md", "USER.md"],
    assets: PICTURES.map((each) => each.slice("assets/".length)),
    cron: ["jobs.json"],
  };
  for (const [rel, kept] of Object.entries(keep)) {
    const folder = findInside(dir, rel);
    if (!isDir(folder)) continue;
    for (const entry of entries(folder.path)) {
      if (kept.includes(entry.name)) continue;
      const path = join(folder.path, entry.name);
      const what = entry.isDirectory() ? "folder" : "file";
      const why = entry.isSymbolicLink()
        ? WHY.link
        : rel === "cron" && entry.name === "output"
          ? WHY.neverRead
          : WHY.notTaken;
      skipped.push({ what, where: path, why });
    }
  }
}

function readFiles(
  dir: string,
  profile: readonly SeenFolder[],
  skipped: Skipped[],
): OpenClawFile[] {
  const files: OpenClawFile[] = [];
  const memories = andFolder(profile, join(dir, "memories"));
  for (const [rel, name] of FILES) {
    const found = findInside(dir, rel);
    const folders = rel.startsWith("memories/") ? memories : profile;
    const facts = !isFile(found)
      ? undefined
      : folders === undefined
        ? { why: WHY.changed }
        : fileFacts(name, found.path, folders);
    if (facts !== undefined && !("why" in facts)) files.push(facts);
    else if (facts !== undefined)
      skipped.push({
        what: "file",
        where: join(dir, rel),
        why: facts.why,
        // One with a second name was left before it was read, and is only reported.
        ...(facts.why === WHY.hardLink ? {} : { left: goneReason(facts.why), count: 1 }),
      });
    else
      skipUnlessMissing(
        skipped,
        "file",
        join(dir, rel),
        "why" in found ? found : { why: WHY.notFile },
      );
  }
  return files;
}

/** `assets/avatar.png`, `.jpg` or `.webp`: the first that is a file inside the profile. */
function readPicture(dir: string, skipped: Skipped[]): OpenClawPicture | undefined {
  for (const rel of PICTURES) {
    const found = findInside(dir, rel);
    if (isFile(found)) return { kind: "file", path: found.path };
    skipUnlessMissing(
      skipped,
      "picture",
      join(dir, rel),
      "why" in found ? found : { why: WHY.notFile },
    );
  }
  return undefined;
}

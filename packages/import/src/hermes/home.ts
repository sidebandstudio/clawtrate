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
  entries,
  fileFacts,
  findInside,
  isDir,
  isFile,
  listInside,
  readText,
  seeInside,
  seeRoot,
  skipUnlessMissing,
  staysLocal,
  stillLeads,
} from "../files.ts";
import type {
  ChatStore,
  OpenClawBot,
  OpenClawFile,
  OpenClawHome,
  OpenClawPicture,
  OpenClawSchedule,
  RootSeen,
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
 * Why `canReadHermesHome` says no: the home's folder or its `profiles` can't be listed, or the
 * folder is on a network share or a device (`staysLocal`), or a profile's settings can't be read.
 */
export function whyCantReadHermesHome(dir: string): UnreadableHome | undefined {
  if (!staysLocal(dir)) return "folder";
  const home = seeRoot(dir);
  if (home === undefined) return "folder";
  const profiles: [string, RootSeen][] = [[dir, home]];
  try {
    realpathSync(dir);
    readdirSync(dir);
    const folder = findInside(dir, "profiles");
    if (isDir(folder))
      for (const entry of entries(folder.path))
        if (entry.isDirectory() && PROFILE_NAME.test(entry.name) && entry.name !== DEFAULT) {
          // One that is not the home's own is not read (`readHermesHome`).
          const seen = seeInside(dir, home, join("profiles", entry.name));
          if (!("why" in seen)) profiles.push([join(folder.path, entry.name), seen]);
        }
  } catch {
    return "folder";
  }
  try {
    const readable = profiles.every(([profile, seen]) => {
      const skipped: Skipped[] = [];
      readProfileMeta(profile, seen, skipped);
      readProfileSettings(profile, seen, skipped);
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
  if (!staysLocal(dir)) throw new Error(`${dir} is ${WHY.notLocal}`);
  const home = seeRoot(dir);
  if (home === undefined) throw new Error(`${dir} is not a folder`);
  const homeId = createHash("sha256").update(home.real).digest("hex").slice(0, 16);
  const context: Context = { homeId, skipped: [], schedules: [], gaveUp: new Set() };
  // Each profile's folder, the home's own among them, is a root read below now and by the copy
  // later, with where it leads.
  const profiles: [string, string, RootSeen][] = [[DEFAULT, dir, home]];
  const listed = listInside(dir, home, "profiles");
  if (Array.isArray(listed)) {
    for (const entry of listed) {
      const path = join(dir, "profiles", entry.name);
      if (entry.isSymbolicLink())
        context.skipped.push({ what: "profile", where: path, why: WHY.link });
      else if (!entry.isDirectory())
        context.skipped.push({ what: "file", where: path, why: WHY.notTaken });
      else if (!PROFILE_NAME.test(entry.name) || entry.name === DEFAULT)
        context.skipped.push({ what: "profile", where: path, why: HERMES_WHY.notProfile });
      else {
        // The home's own folder still, once resolved: a link put in its place since the listing
        // leads out of the home.
        const seen = seeInside(dir, home, join("profiles", entry.name));
        if ("why" in seen) context.skipped.push({ what: "profile", where: path, why: seen.why });
        else profiles.push([entry.name, path, seen]);
      }
    }
  } else skipUnlessMissing(context.skipped, "profiles", join(dir, "profiles"), listed);
  const roots = Object.fromEntries(profiles.map(([, path, seen]) => [path, seen]));
  const named =
    options.activeProfile ??
    readText(dir, home, "active_profile", 1024)
      ?.replace(/^\uFEFF/, "")
      .trim();
  const active = profiles.some(([name]) => name === named) ? named : DEFAULT;
  const bots = profiles.map(([name, path, seen]) =>
    readProfile(context, name, { path, seen }, name === active),
  );
  return { dir, id: homeId, bots, schedules: context.schedules, skipped: context.skipped, roots };
}

/** A profile's folder, with where it led when the home was read (`RootSeen`). */
type Profile = { path: string; seen: RootSeen };

function readProfile(context: Context, id: string, profile: Profile, active: boolean): OpenClawBot {
  const { skipped } = context;
  const { path: dir, seen } = profile;
  sweep(profile, id === DEFAULT, skipped);
  const meta = readProfileMeta(dir, seen, skipped);
  const owner = { home: context.homeId, agent: id };
  const picture = readPicture(profile, skipped);
  context.schedules.push(...readHermesSchedules(dir, seen, owner, skipped));
  const files = readFiles(profile, skipped);
  const settings = readProfileSettings(dir, seen, skipped);
  const chatStores: ChatStore[] = [];
  return {
    source: owner,
    id,
    name: meta.name ?? id,
    ...(picture === undefined ? {} : { picture }),
    workspace: dir,
    copyRoots: { workspace: profile },
    active,
    ...(meta.previousNames.length > 0 ? { previousNames: meta.previousNames } : {}),
    ...(settings.model === undefined ? {} : { model: settings.model }),
    files,
    skills: readHermesSkills(dir, seen, settings, skipped),
    chats: readHermesChats(dir, seen, owner, skipped, context.gaveUp, chatStores),
    chatStores,
  };
}

/**
 * Reports everything at the profile's root that isn't read, and the parts of read folders that
 * aren't, each folder listed only while it is the profile's own (`listInside`).
 */
function sweep(profile: Profile, isHome: boolean, skipped: Skipped[]): void {
  const { path: dir, seen } = profile;
  const top = listInside(dir, seen, "");
  if (!Array.isArray(top)) skipUnlessMissing(skipped, "folder", dir, top);
  for (const entry of Array.isArray(top) ? top : []) {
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
    const listed = listInside(dir, seen, rel);
    if (!Array.isArray(listed)) continue;
    for (const entry of listed) {
      if (kept.includes(entry.name)) continue;
      const path = join(dir, rel, entry.name);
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

function readFiles(profile: Profile, skipped: Skipped[]): OpenClawFile[] {
  const files: OpenClawFile[] = [];
  const { path: dir, seen } = profile;
  for (const [rel, name] of FILES) {
    const found = findInside(dir, rel);
    const facts = isFile(found) ? fileFacts(name, dir, seen, rel) : undefined;
    if (facts !== undefined && !("why" in facts)) files.push(facts);
    else if (facts !== undefined)
      skipped.push({ what: "file", where: join(dir, rel), why: facts.why });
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
function readPicture(profile: Profile, skipped: Skipped[]): OpenClawPicture | undefined {
  const { path: dir, seen } = profile;
  for (const rel of PICTURES) {
    const found = stillLeads(dir, seen) ? findInside(dir, rel) : undefined;
    if (!found || (isFile(found) && !stillLeads(dir, seen))) {
      skipped.push({ what: "picture", where: join(dir, rel), why: WHY.outside });
      return undefined;
    }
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

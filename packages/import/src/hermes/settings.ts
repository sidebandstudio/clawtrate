// The few values of a profile's `profile.yaml` and `config.yaml` the reader uses. Every other
// value is dropped here, so nothing else in either file can reach the result.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { load } from "js-yaml";
import { WHY, findInside, isFile } from "../files.ts";
import type { Skipped } from "../types.ts";
import { record, text } from "./why.ts";

const MAX_YAML_BYTES = 4 * 1024 * 1024;
/** Enough for a file Hermes writes; a file of aliases built to grow is refused. */
const MAX_ALIASES = 16;
/** Hermes's own manual: never turned off (agent/skill_utils.py ESSENTIAL_SKILLS). */
const ESSENTIAL_SKILLS = new Set(["hermes-agent"]);

function readYaml(profile: string, rel: string, skipped: Skipped[]): Record<string, unknown> {
  const found = findInside(profile, rel);
  if ("why" in found && found.why === WHY.missing) return {};
  const where = join(profile, rel);
  if (!isFile(found)) {
    skipped.push({ what: "settings", where, why: "why" in found ? found.why : WHY.notFile });
    return {};
  }
  try {
    if (found.stat.size > MAX_YAML_BYTES) throw new Error("too large");
    const body = readFileSync(found.path, "utf8").replace(/^\uFEFF/, "");
    return record(load(body, { maxAliases: MAX_ALIASES }));
  } catch {
    skipped.push({ what: "settings", where, why: WHY.unreadable });
    return {};
  }
}

/**
 * A list of names, which Hermes also accepts as one name or as a JSON list in a string. Only
 * strings are names: any other entry is left out and counted in `skipped`.
 */
function names(value: unknown, field: string, where: string, skipped: Skipped[]): string[] {
  let list = value;
  if (typeof value === "string") {
    try {
      list = value.trim().startsWith("[") ? JSON.parse(value) : [value];
    } catch {
      list = [value];
    }
  }
  if (value === undefined || value === null) return [];
  const entries = Array.isArray(list) ? list : [list];
  const kept = entries.filter((each): each is string => typeof each === "string");
  const dropped = entries.length - kept.length;
  if (dropped > 0)
    skipped.push({
      what: `${dropped} ${dropped === 1 ? "entry" : "entries"} of ${field}`,
      where,
      why: "not a name",
    });
  return [...new Set(kept.map((each) => text(each)).filter((each) => each !== undefined))];
}

export type ProfileMeta = { name?: string; previousNames: string[] };

/** `profile.yaml`: the bot's display name or Bot Mode title, and its earlier names. */
export function readProfileMeta(profile: string, skipped: Skipped[]): ProfileMeta {
  const data = readYaml(profile, "profile.yaml", skipped);
  const title = text(record(record(data.ui_meta)["hermes-bots"]).title);
  const name = text(data.display_name) ?? title;
  const where = join(profile, "profile.yaml");
  const previousNames = names(data.previous_names, "previous_names", where, skipped);
  return { ...(name === undefined ? {} : { name }), previousNames };
}

export type SkillSettings = { disabled: Set<string>; externalDirs: number };

/** A profile's `config.yaml`, as far as the reader uses it. */
export type ProfileSettings = SkillSettings & {
  /** `timezone`: the clock Hermes runs the profile's jobs by, in place of the computer's. */
  timeZone?: string;
  /** `model`: the id itself, or its `default` (Hermes's current form); no other value of it. */
  model?: string;
};

/** A time zone's name, or undefined for one there is none of: Hermes then runs by the computer's. */
function zoneIn(value: unknown): string | undefined {
  const timeZone = text(value);
  try {
    new Intl.DateTimeFormat("en", { timeZone });
    return timeZone;
  } catch {
    return undefined;
  }
}

/**
 * `config.yaml`'s `skills.disabled`, how many folders `skills.external_dirs` names, and the
 * profile's model and time zone.
 */
export function readProfileSettings(profile: string, skipped: Skipped[]): ProfileSettings {
  const data = readYaml(profile, "config.yaml", skipped);
  const skills = record(data.skills);
  const where = join(profile, "config.yaml");
  const disabled = names(skills.disabled, "skills.disabled", where, skipped);
  const external = names(skills.external_dirs, "skills.external_dirs", where, skipped);
  const model =
    typeof data.model === "string" ? text(data.model) : text(record(data.model).default);
  const timeZone = zoneIn(data.timezone);
  return {
    disabled: new Set(disabled.filter((name) => !ESSENTIAL_SKILLS.has(name))),
    externalDirs: external.length,
    ...(model === undefined ? {} : { model }),
    ...(timeZone === undefined ? {} : { timeZone }),
  };
}

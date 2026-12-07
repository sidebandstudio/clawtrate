// The few values of a profile's `profile.yaml` and `config.yaml` the reader uses. Every other
// value is dropped here, so nothing else in either file can reach the result.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { load } from "js-yaml";
import { WHY, findInside, isFile } from "../files.ts";
import type { Skipped } from "../types.ts";
import { record, text } from "./why.ts";

const MAX_YAML_BYTES = 4 * 1024 * 1024;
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
    return record(load(readFileSync(found.path, "utf8").replace(/^\uFEFF/, "")));
  } catch {
    skipped.push({ what: "settings", where, why: WHY.unreadable });
    return {};
  }
}

/** A list setting, which Hermes also accepts as one name or as a JSON list in a string. */
function names(value: unknown): string[] {
  let list = value;
  if (typeof value === "string") {
    try {
      list = value.trim().startsWith("[") ? JSON.parse(value) : [value];
    } catch {
      list = [value];
    }
  }
  return Array.isArray(list)
    ? [
        ...new Set(
          list.map((each) => text(String(each ?? ""))).filter((each) => each !== undefined),
        ),
      ]
    : [];
}

export type ProfileMeta = { name?: string; previousNames: string[] };

/** `profile.yaml`: the bot's display name or Bot Mode title, and its earlier names. */
export function readProfileMeta(profile: string, skipped: Skipped[]): ProfileMeta {
  const data = readYaml(profile, "profile.yaml", skipped);
  const title = text(record(record(data.ui_meta)["hermes-bots"]).title);
  const name = text(data.display_name) ?? title;
  return { ...(name === undefined ? {} : { name }), previousNames: names(data.previous_names) };
}

export type SkillSettings = { disabled: Set<string>; externalDirs: number };

/** `config.yaml`'s `skills.disabled`, and how many folders `skills.external_dirs` names. */
export function readSkillSettings(profile: string, skipped: Skipped[]): SkillSettings {
  const skills = record(readYaml(profile, "config.yaml", skipped).skills);
  const disabled = names(skills.disabled).filter((name) => !ESSENTIAL_SKILLS.has(name));
  return { disabled: new Set(disabled), externalDirs: names(skills.external_dirs).length };
}

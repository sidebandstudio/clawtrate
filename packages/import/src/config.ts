// The few fields of `openclaw.json` the reader uses. Every other field is dropped here, so no
// other value of the file can reach the result.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { WHY, findInside, isFile } from "./files.ts";
import type { Skipped } from "./types.ts";

export type AgentEntry = {
  name?: string;
  identity: { name?: string; emoji?: string; theme?: string; avatar?: string };
  workspace?: string;
  agentDir?: string;
  isDefault: boolean;
};

export type HomeConfig = {
  version?: string;
  /** Agent id to entry, in the file's order; empty when the file names none. */
  entries: Map<string, AgentEntry>;
  defaultWorkspace?: string;
  explicitOwnership: boolean;
};

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

const text = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() ? value.trim() : undefined;

/** Copies the named string fields of `from` that are set. */
function pick<K extends string>(from: unknown, keys: readonly K[]): { [key in K]?: string } {
  const out: { [key in K]?: string } = {};
  for (const key of keys) {
    const value = text(record(from)[key]);
    if (value !== undefined) out[key] = value;
  }
  return out;
}

/** Reads `<dir>/openclaw.json`; a home without one has no entries. Undefined when it can't be read. */
export function readConfig(dir: string, skipped: Skipped[]): HomeConfig | undefined {
  const found = findInside(dir, "openclaw.json");
  if ("why" in found && found.why === WHY.missing)
    return { entries: new Map(), explicitOwnership: false };
  let raw: unknown;
  try {
    if (!isFile(found)) throw new Error(found.why);
    raw = JSON.parse(readFileSync(found.path, "utf8"));
  } catch {
    // OpenClaw writes plain JSON; a file edited by hand into JSON5 is not read here.
    skipped.push({ what: "settings", where: join(dir, "openclaw.json"), why: WHY.unreadable });
    return undefined;
  }
  const agents = record(record(raw).agents);
  const entries = new Map<string, AgentEntry>();
  for (const [id, value] of Object.entries(record(agents.entries))) {
    entries.set(id, {
      ...pick(value, ["name", "workspace", "agentDir"] as const),
      identity: pick(record(value).identity, ["name", "emoji", "theme", "avatar"] as const),
      isDefault: record(value).default === true,
    });
  }
  const version = text(record(record(raw).meta).lastTouchedVersion);
  const defaultWorkspace = text(record(agents.defaults).workspace);
  return {
    ...(version === undefined ? {} : { version }),
    entries,
    ...(defaultWorkspace === undefined ? {} : { defaultWorkspace }),
    explicitOwnership: agents.ownership === "explicit",
  };
}

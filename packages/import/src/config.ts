// The few fields of `openclaw.json` the reader uses. Every other field is dropped here, so no
// other value of the file can reach the result.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { WHY, findInside, isFile } from "./files.ts";
import type { Skipped } from "./types.ts";

export type AgentEntry = {
  /** The id as written: the entry's key, or a listed entry's `id`. */
  id: string;
  name?: string;
  identity: { name?: string; emoji?: string; theme?: string; avatar?: string };
  workspace?: string;
  agentDir?: string;
  isDefault: boolean;
};

export type HomeConfig = {
  version?: string;
  /** The roster in the file's order; undefined when the file has none, so OpenClaw's bot `main` is implied. */
  entries?: AgentEntry[];
  defaultWorkspace?: string;
  explicitOwnership: boolean;
  /** `cron.store`: the schedule store the settings choose. */
  cronStore?: string;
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

const entryOf = (id: string, value: unknown): AgentEntry => ({
  id,
  ...pick(value, ["name", "workspace", "agentDir"] as const),
  identity: pick(record(value).identity, ["name", "emoji", "theme", "avatar"] as const),
  isDefault: record(value).default === true,
});

/**
 * The roster as OpenClaw reads it (src/agents/agent-roster.ts): `agents.entries` when the file
 * has it, keyed by id; else the older array `agents.list`; else none at all.
 */
function rosterOf(agents: Record<string, unknown>): AgentEntry[] | undefined {
  if (Object.hasOwn(agents, "entries") && agents.entries !== undefined) {
    return Object.entries(record(agents.entries))
      .filter(([, value]) => value && typeof value === "object" && !Array.isArray(value))
      .map(([id, value]) => entryOf(id, value));
  }
  if (Object.hasOwn(agents, "list") && agents.list !== undefined) {
    return (Array.isArray(agents.list) ? agents.list : [])
      .filter((value) => value !== null && typeof value === "object")
      .map((value) =>
        entryOf(typeof record(value).id === "string" ? String(record(value).id) : "", value),
      );
  }
  return undefined;
}

/** Reads `<dir>/openclaw.json`; a home without one has no roster. Undefined when it can't be read. */
export function readConfig(dir: string, skipped: Skipped[]): HomeConfig | undefined {
  const found = findInside(dir, "openclaw.json");
  if ("why" in found && found.why === WHY.missing) return { explicitOwnership: false };
  let raw: unknown;
  try {
    if (!isFile(found)) throw new Error("why" in found ? found.why : WHY.notFile);
    raw = JSON.parse(readFileSync(found.path, "utf8"));
  } catch {
    // OpenClaw writes plain JSON; a file edited by hand into JSON5 is not read here.
    skipped.push({ what: "settings", where: join(dir, "openclaw.json"), why: WHY.unreadable });
    return undefined;
  }
  const agents = record(record(raw).agents);
  const entries = rosterOf(agents);
  const version = text(record(record(raw).meta).lastTouchedVersion);
  const defaultWorkspace = text(record(agents.defaults).workspace);
  const cronStore = text(record(record(raw).cron).store);
  return {
    ...(version === undefined ? {} : { version }),
    ...(entries === undefined ? {} : { entries }),
    ...(defaultWorkspace === undefined ? {} : { defaultWorkspace }),
    explicitOwnership: agents.ownership === "explicit",
    ...(cronStore === undefined ? {} : { cronStore }),
  };
}

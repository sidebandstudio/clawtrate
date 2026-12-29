// The few fields of `openclaw.json` the reader uses. Every other field is dropped here, so no
// other value of the file can reach the result.
import { closeSync, constants, fstatSync, openSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { WHY, findInside, isFile } from "./files.ts";
import { parseJson5 } from "./json5.ts";
import { policyOf, type Policy } from "./tool-limits.ts";
import type { Skipped } from "./types.ts";

export type AgentEntry = {
  /** The id as written: the entry's key, or a listed entry's `id`. */
  id: string;
  name?: string;
  identity: { name?: string; emoji?: string; theme?: string; avatar?: string };
  workspace?: string;
  agentDir?: string;
  /** The model the entry names: its `model`, or that one's `primary`. */
  model?: string;
  policy?: Policy;
  isDefault: boolean;
};

export type HomeConfig = {
  version?: string;
  /** The roster in the file's order; undefined when the file has none, so OpenClaw's bot `main` is implied. */
  entries?: AgentEntry[];
  defaultWorkspace?: string;
  /** `agents.defaults.model`: the model of a bot whose entry names none. */
  defaultModel?: string;
  policy?: Policy;
  explicitOwnership: boolean;
  /** `agents.defaults.systemAgent.agentId`: the bot an explicit roster names as the gateway's own. */
  systemAgent?: string;
  /** `cron.store`: the schedule store the settings choose. */
  cronStore?: string;
};

/** A settings file larger than this is not read: it is refused as one that can't be read. */
export const MAX_SETTINGS_BYTES = 1024 * 1024;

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

/** A model setting as OpenClaw takes it: the id itself, or `{ primary, fallbacks }`. */
const modelOf = (value: unknown): string | undefined =>
  typeof value === "string" ? text(value) : text(record(value).primary);

const entryOf = (id: string, value: unknown): AgentEntry => {
  const model = modelOf(record(value).model);
  return {
    id,
    ...pick(value, ["name", "workspace", "agentDir"] as const),
    identity: pick(record(value).identity, ["name", "emoji", "theme", "avatar"] as const),
    ...(model === undefined ? {} : { model }),
    policy: policyOf(record(value).tools, record(value).sandbox, record(value)),
    isDefault: record(value).default === true,
  };
};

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

/**
 * The settings file's text. It may be a link, as OpenClaw follows one: this file alone is opened
 * through a link, read-only and only when what it leads to is a plain file. The home above it is
 * the root, taken as given.
 */
function readSettingsText(dir: string): string {
  const found = findInside(dir, "openclaw.json");
  if (!isFile(found) && (!("why" in found) || found.why !== WHY.link)) throw new Error(WHY.notFile);
  // Through the descriptor alone, so the size checked is the file's that is read.
  const flags = isFile(found) ? constants.O_NOFOLLOW : 0;
  const fd = openSync(
    join(dir, "openclaw.json"),
    constants.O_RDONLY | constants.O_NONBLOCK | flags,
  );
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw new Error(WHY.notFile);
    if (stat.size > MAX_SETTINGS_BYTES) throw new Error(WHY.tooLarge);
    return readFileSync(fd, "utf8");
  } finally {
    closeSync(fd);
  }
}

/**
 * Reads `<dir>/openclaw.json` as OpenClaw does, as JSON5 (json5.ts says how much of it); a home
 * without one has no roster. Undefined when it can't be read.
 */
export function readConfig(dir: string, skipped: Skipped[]): HomeConfig | undefined {
  const found = findInside(dir, "openclaw.json");
  if ("why" in found && found.why === WHY.missing) return { explicitOwnership: false };
  let raw: unknown;
  try {
    raw = parseJson5(readSettingsText(dir));
  } catch {
    skipped.push({ what: "settings", where: join(dir, "openclaw.json"), why: WHY.unreadable });
    return undefined;
  }
  const agents = record(record(raw).agents);
  const entries = rosterOf(agents);
  const version = text(record(record(raw).meta).lastTouchedVersion);
  const defaultWorkspace = text(record(agents.defaults).workspace);
  const defaultModel = modelOf(record(agents.defaults).model);
  const cronStore = text(record(record(raw).cron).store);
  const systemAgent = text(record(record(agents.defaults).systemAgent).agentId);
  return {
    ...(version === undefined ? {} : { version }),
    ...(entries === undefined ? {} : { entries }),
    ...(defaultWorkspace === undefined ? {} : { defaultWorkspace }),
    ...(defaultModel === undefined ? {} : { defaultModel }),
    policy: policyOf(
      record(raw).tools,
      record(agents.defaults).sandbox,
      record(raw),
      agents,
      record(agents.defaults),
      record(agents.entries),
    ),
    explicitOwnership: agents.ownership === "explicit",
    ...(systemAgent === undefined ? {} : { systemAgent }),
    ...(cronStore === undefined ? {} : { cronStore }),
  };
}

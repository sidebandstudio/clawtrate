// The few fields of `openclaw.json` the reader uses. Every other field is dropped here, so no
// other value of the file can reach the result.
import { closeSync, constants, fstatSync, lstatSync, openSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  WHY,
  findInside,
  localTarget,
  openNoFollow,
  readInside,
  readUpTo,
  stillLeads,
} from "./files.ts";
import { parseJson5 } from "./json5.ts";
import type { RootSeen, Skipped } from "./types.ts";

export type AgentEntry = {
  /** The id as written: the entry's key, or a listed entry's `id`. */
  id: string;
  name?: string;
  identity: { name?: string; emoji?: string; theme?: string; avatar?: string };
  workspace?: string;
  agentDir?: string;
  /** The model the entry names: its `model`, or that one's `primary`. */
  model?: string;
  isDefault: boolean;
};

export type HomeConfig = {
  version?: string;
  /** The roster in the file's order; undefined when the file has none, so OpenClaw's bot `main` is implied. */
  entries?: AgentEntry[];
  defaultWorkspace?: string;
  /** `agents.defaults.model`: the model of a bot whose entry names none. */
  defaultModel?: string;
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
 * Where the settings file that is a link leads now, by its volume and file id, or undefined when
 * the home no longer leads where it was seen (`stillLeads`), the file is no longer a link, or the
 * link leads elsewhere: on Windows to another local file than `target` (`localTarget`).
 */
function linkedId(dir: string, seen: RootSeen, target: string): string | undefined {
  if (!stillLeads(dir, seen)) return undefined;
  const found = findInside(dir, "openclaw.json");
  if (!("why" in found && found.why === WHY.link)) return undefined;
  const path = join(dir, "openclaw.json");
  if (process.platform === "win32" && localTarget(path) !== target) return undefined;
  const stat =
    process.platform === "win32"
      ? lstatSync(target, { bigint: true, throwIfNoEntry: false })
      : statSync(path, { bigint: true, throwIfNoEntry: false });
  return stat === undefined ? undefined : `${stat.dev}:${stat.ino}`;
}

/**
 * Opens the settings file that is a link, as OpenClaw follows one: this file alone is opened
 * through a link, read-only and only when what it leads to is a plain file. The home, `dir`, must
 * still lead where it was seen, before the open and again with it open, and the link must then
 * still lead to the file open (`linkedId`). Windows follows a link when it opens one, so there
 * where the file leads is looked up as it is now, link by link without following any, and refused
 * when that is a network share or a device (`localTarget`); only the local file found there is
 * opened, and the open checks it is still that file and not a link (`openNoFollow`). What the link
 * leads to may have other names: the person put it there by name.
 */
function openLinkedSettings(dir: string, seen: RootSeen): number {
  // A link put in place of the home since it was seen may lead to other settings, or to a share.
  if (!stillLeads(dir, seen)) throw new Error(WHY.outside);
  const path = join(dir, "openclaw.json");
  const target = process.platform === "win32" ? localTarget(path) : path;
  if (target === undefined) throw new Error(WHY.notLocal);
  const fd =
    process.platform === "win32"
      ? openNoFollow(target)
      : openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const opened = fstatSync(fd, { bigint: true });
    if (!opened.isFile()) throw new Error(WHY.notFile);
    if (linkedId(dir, seen, target) !== `${opened.dev}:${opened.ino}`) throw new Error(WHY.link);
    return fd;
  } catch (error) {
    closeSync(fd);
    throw error;
  }
}

/**
 * The settings file's text, through one descriptor, while the home, `dir`, still leads where it
 * was seen as `seen`. Plain settings are read as any small file inside the home (`readInside`):
 * still that file once open, with one name. Settings that are a link are read where it leads
 * (`openLinkedSettings`). The size is checked as the bytes are read, however the file grows.
 */
function readSettingsText(dir: string, seen: RootSeen): string {
  const found = findInside(dir, "openclaw.json");
  if (!("why" in found && found.why === WHY.link)) {
    const read = readInside(dir, seen, "openclaw.json", MAX_SETTINGS_BYTES);
    if ("why" in read) throw new Error(read.why);
    return read.toString("utf8");
  }
  const fd = openLinkedSettings(dir, seen);
  try {
    const bytes = readUpTo(fd, MAX_SETTINGS_BYTES);
    if (bytes === undefined) throw new Error(WHY.tooLarge);
    return bytes.toString("utf8");
  } finally {
    closeSync(fd);
  }
}

/**
 * Reads `<dir>/openclaw.json` as OpenClaw does, as JSON5 (json5.ts says how much of it), while the
 * home still leads where it was seen as `seen`; a home without one has no roster. The home is
 * checked before the file is looked for, and again when it is not there: a link put in place of
 * the home leads to other settings, or to none. Undefined when it can't be read.
 */
export function readConfig(
  dir: string,
  seen: RootSeen,
  skipped: Skipped[],
): HomeConfig | undefined {
  let raw: unknown;
  try {
    if (!stillLeads(dir, seen)) throw new Error(WHY.outside);
    const found = findInside(dir, "openclaw.json");
    if ("why" in found && found.why === WHY.missing) {
      if (!stillLeads(dir, seen)) throw new Error(WHY.outside);
      return { explicitOwnership: false };
    }
    raw = parseJson5(readSettingsText(dir, seen));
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
    explicitOwnership: agents.ownership === "explicit",
    ...(systemAgent === undefined ? {} : { systemAgent }),
    ...(cronStore === undefined ? {} : { cronStore }),
  };
}

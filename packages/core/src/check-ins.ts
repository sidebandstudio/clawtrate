// A bot's proactive check-ins: the gateway's heartbeat (automation.md section
// 13). What will run is the bot's heartbeat job in `cron.list` (read tier);
// what was set is `agents.entries.<bot>.heartbeat` in the config, written with
// one `config.patch` (admin). Facts this rests on, read in OpenClaw 2026.10.6's
// `resolveHeartbeatAgentIds` and observed on it (docs/decisions.md, "Check-ins"):
// - any bot with a `heartbeat` of its own (even `{}`): only those bots have a job;
// - else `agents.defaults.heartbeat.agentId`: only that bot;
// - else an `agents.defaults.heartbeat` block: every bot in the config;
// - else the gateway's ambient owner, from the config (`tryResolveAmbientOwnerAgentId`);
// - a bot's cadence is its own `every`, else the default's, else "30m";
// - the job list is re-derived only when a heartbeat setting changes, so it can
//   name an owner the config no longer does: enrollment is read from the config;
// - `every: "0m"` keeps the bot's job with `enabled: false` (and its old `everyMs`);
// - the job cannot be edited with `cron.update` ("system-owned monitor jobs").
//
// OpenClaw 2026.11.10 retired heartbeats (its `docs/gateway/heartbeat.md`,
// "Heartbeat migration"): its doctor turns each monitor into an ordinary
// `agentTurn` job and removes every `heartbeat` setting, and its config schema
// has none, so a `config.patch` that writes one is refused whole ("Unrecognized
// key"). Which job was a bot's check-in is kept only in the gateway's own
// records, not in `cron.list`, so such a gateway's check-ins are its bots'
// routines: they are read and changed there, and nothing here writes to it. Which
// kind of gateway this is, is read on every read from its config schema
// (`config.schema.lookup`, read tier), never from its version.

import { asRecord, type RawRecord } from "./mapping.ts";
import type { GatewayStamp } from "./types.ts";

/** The longest prompt kept and edited here; a longer one is shown cut and left as it is. */
export const MAX_CHECKIN_PROMPT_CHARS = 4_000;
/** The longest `every` kept and written back; a longer one is never written back cut. */
export const MAX_CHECKIN_EVERY_CHARS = 64;
/** The most bots a save may also write: one per bot Clawtrate lists. */
export const MAX_CHECKIN_KEPT = 32;

/** The bot's heartbeat job as `cron.list` returns it: what will actually run. */
export type CheckInJob = {
  botId: string;
  enabled: boolean;
  everyMs: number | null;
  nextRunAtMs: number | null;
};

/** A bot's own `agents.entries.<bot>.heartbeat`, as the config holds it. */
export type CheckInSetting = {
  botId: string;
  every: string | null;
  /** Null: the default's prompt. */
  prompt: string | null;
  /** The prompt was longer than `MAX_CHECKIN_PROMPT_CHARS`; `prompt` is its start and is not written back. */
  promptCut: boolean;
};

/** What a bot without a setting of its own gets, from the same config read as the settings. */
export type CheckInDefaults = {
  /**
   * The bots that check in now through the default, and would stop once any
   * bot has its own: up to one more than `MAX_CHECKIN_KEPT`, since the bot
   * being saved is not kept.
   */
  inherited: string[];
  /** More bots inherit than `inherited` holds. */
  inheritedCut: boolean;
  /** The cadence they inherit, exactly as the config gives it, unless `everyCut`. */
  every: string;
  /** The cadence is longer than `MAX_CHECKIN_EVERY_CHARS`: `every` is its start and is never written. */
  everyCut: boolean;
  /** `agents.defaults.heartbeat.prompt`; null for the gateway's built-in prompt. */
  prompt: string | null;
  promptCut: boolean;
};

/**
 * One save, tied to the draft it wrote. `unknown`: the gateway may have
 * applied it, but Clawtrate could not establish that it did. `conflict`:
 * nothing was written, because the gateway changed under the draft.
 */
export type CheckInSave = {
  id: string;
  botId: string;
  status: "saving" | "saved" | "failed" | "unknown" | "conflict";
  error: string | null;
};

/**
 * How the gateway keeps check-ins: as heartbeat settings and their jobs
 * (OpenClaw 2026.10.6), or as ordinary routines, its heartbeats retired
 * (2026.11.10).
 */
export type CheckInModel = "heartbeat" | "routines";

export type CheckInsState = {
  status: "loading" | "ready" | "error";
  error: string | null;
  /**
   * Where this was read: the gateway's identity (`gateway.identity.get`) and the host's target.
   * Null once its connection closed.
   */
  stamp: GatewayStamp | null;
  /** How the gateway that answered the last read keeps check-ins; null before any read. */
  model: CheckInModel | null;
  /** `cron.status` `enabled`: false means no scheduled check-in runs; null when not read. */
  scheduler: boolean | null;
  /** The bot IDs covered by the last job and settings read. */
  readBotIds: string[];
  jobs: CheckInJob[];
  /** The bots' own settings; null when the config could not be read. */
  settings: CheckInSetting[] | null;
  defaults: CheckInDefaults | null;
  save: CheckInSave | null;
};

const UNITS: Record<string, number> = { ms: 1, s: 1_000, m: 60_000, h: 3_600_000, d: 86_400_000 };

/** A duration as the gateway parses `every` (minutes when no unit), or null when it would not run. */
export function durationMs(raw: string): number | null {
  const text = raw.trim().toLowerCase();
  const single = /^(\d+(?:\.\d+)?)(ms|s|m|h|d)?$/.exec(text);
  let total = 0;
  if (single) total = Number(single[1]) * UNITS[single[2] ?? "m"]!;
  else {
    let consumed = 0;
    for (const match of text.matchAll(/(\d+(?:\.\d+)?)(ms|s|m|h|d)/g)) {
      if (match.index !== consumed) return null;
      total += Number(match[1]) * UNITS[match[2]!]!;
      consumed += match[0].length;
    }
    if (consumed === 0 || consumed !== text.length) return null;
  }
  const ms = Math.round(total);
  return Number.isSafeInteger(ms) ? ms : null;
}

const configData = (answer: unknown) => {
  const result = asRecord(answer);
  return result?.valid === false ? null : asRecord(result?.config);
};
const agentsOf = (config: unknown) => asRecord(configData(config)?.agents);
const entriesOf = (config: unknown) => asRecord(agentsOf(config)?.entries);
const prompt = (value: unknown) => {
  const text = typeof value === "string" ? value : null;
  return {
    prompt: text?.slice(0, MAX_CHECKIN_PROMPT_CHARS) ?? null,
    promptCut: (text?.length ?? 0) > MAX_CHECKIN_PROMPT_CHARS,
  };
};

/** The bots' own heartbeat settings in a `config.get` answer. */
export function readSettings(config: unknown, botIds: readonly string[]): CheckInSetting[] {
  const all = entriesOf(config);
  const out: CheckInSetting[] = [];
  for (const botId of botIds) {
    const heartbeat = asRecord(asRecord(all?.[botId])?.heartbeat);
    if (!heartbeat) continue;
    out.push({
      botId,
      every:
        typeof heartbeat.every === "string"
          ? heartbeat.every.slice(0, MAX_CHECKIN_EVERY_CHARS)
          : null,
      ...prompt(heartbeat.prompt),
    });
  }
  return out;
}

const VALID_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
/** A bot id as the gateway normalizes it (`normalizeAgentId`). */
function agentId(raw: string): string {
  const lower = raw.trim().toLowerCase();
  if (VALID_ID.test(raw.trim())) return lower;
  const cleaned = lower
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+/, "")
    .replace(/-+$/, "")
    .slice(0, 64);
  return cleaned || "main";
}
const named = (value: unknown) =>
  typeof value === "string" && value.trim() !== "" ? agentId(value) : null;

/**
 * Every bot that checks in through the default, by the gateway's rules (top of
 * this file); none once any bot has a setting of its own. From the config
 * alone, so it agrees with the `baseHash` read with it.
 */
function enrolledByDefault(agents: RawRecord | null): string[] {
  const entries = asRecord(agents?.entries) ?? {};
  const ids = Object.keys(entries).filter((id) => asRecord(entries[id]));
  if (ids.some((id) => asRecord(entries[id])!.heartbeat)) return [];
  const defaults = asRecord(agents?.defaults);
  const heartbeat = defaults?.heartbeat;
  const owner = named(asRecord(heartbeat)?.agentId);
  if (owner) return ids.filter((id) => id === owner);
  if (heartbeat) return [...new Set(ids.map(agentId))].filter((id) => ids.includes(id));
  // The ambient owner: the system agent, else the one bot marked default, else the only bot.
  const system = named(asRecord(defaults?.systemAgent)?.agentId);
  if (system) return ids.filter((id) => id === system);
  const marked = ids.filter((id) => asRecord(entries[id])!.default === true);
  const ambient = agents?.ownership !== "explicit" && marked.length === 1 ? marked : ids;
  return ambient.length === 1 ? ids.filter((id) => id === agentId(ambient[0]!)) : [];
}

/** The cadence a bot without its own `every` gets, exactly as the config gives it. */
function inheritedEvery(agents: RawRecord | null): string {
  const every = asRecord(asRecord(agents?.defaults)?.heartbeat)?.every;
  return typeof every === "string" ? every : "30m";
}

/** Who checks in through the default, and with what, by the gateway's rules (top of this file). */
export function readDefaults(config: unknown): CheckInDefaults {
  const agents = agentsOf(config);
  const defaults = asRecord(asRecord(agents?.defaults)?.heartbeat);
  const inherited = enrolledByDefault(agents);
  const every = inheritedEvery(agents);
  return {
    inherited: inherited.slice(0, MAX_CHECKIN_KEPT + 1),
    inheritedCut: inherited.length > MAX_CHECKIN_KEPT + 1,
    every: every.slice(0, MAX_CHECKIN_EVERY_CHARS),
    everyCut: every.length > MAX_CHECKIN_EVERY_CHARS,
    ...prompt(defaults?.prompt),
  };
}

// The bots' check-ins in the fixture: a gateway config and the heartbeat jobs
// the gateway derives from it by its enrollment rules (docs/decisions.md,
// "Check-ins"), read and planned by the same core functions a real save uses.
//
//   &checkins=off      Juniper has a setting of its own, Off (`every: "0m"`): its job is disabled
//   &checkins=daily    Marlow checks in daily with its own setting; Juniper with one at 30m
//   &checkins=every    Otto every 2 hours with its own setting, and a custom prompt
//   &checkins=routines a gateway that keeps check-ins as routines (OpenClaw 2026.11.10): nothing to read or set
//   &cidefault=prompt  the gateway's default carries a custom prompt without NO_REPLY
//   &scheduler=off     the gateway's scheduler is off, as on the development gateway

import {
  durationMs,
  readDefaults,
  readSettings,
  type CheckInJob,
  type CheckInsState,
  type GatewayStamp,
} from "@clawtrate/core";

export type CheckInParams = {
  checkins: "off" | "daily" | "every" | "routines" | null;
  defaultPrompt: boolean;
  scheduler: boolean;
};

export function checkInParams(params: URLSearchParams): CheckInParams {
  const checkins = params.get("checkins");
  return {
    checkins:
      checkins === "off" || checkins === "daily" || checkins === "every" || checkins === "routines"
        ? checkins
        : null,
    defaultPrompt: params.get("cidefault") === "prompt",
    scheduler: params.get("scheduler") !== "off",
  };
}

type Heartbeat = { every?: string; prompt?: string };
type Config = {
  agents: {
    defaults: { heartbeat: Heartbeat & { agentId?: string } };
    entries: Record<string, { heartbeat?: Heartbeat }>;
  };
};

const BOTS = ["main", "clawtrate-main-bot", "marlow", "otto", "pip", "quartermaster"];

function configFor(params: CheckInParams): Config {
  const own: Record<string, Heartbeat> =
    params.checkins === "off"
      ? { "clawtrate-main-bot": { every: "0m" } }
      : params.checkins === "daily"
        ? { "clawtrate-main-bot": { every: "30m" }, marlow: { every: "24h" } }
        : params.checkins === "every"
          ? {
              "clawtrate-main-bot": { every: "30m" },
              otto: {
                every: "2h",
                prompt: "Look at the disk space on the build machine. Tell me if it is low.",
              },
            }
          : {};
  return {
    agents: {
      defaults: {
        heartbeat: {
          agentId: "main",
          ...(params.defaultPrompt ? { prompt: "Look over my inbox and tell me what's new." } : {}),
        },
      },
      entries: Object.fromEntries(BOTS.map((id) => [id, own[id] ? { heartbeat: own[id] } : {}])),
    },
  };
}

/** The jobs the gateway keeps for this config. */
function jobsFor(config: Config, now: number): CheckInJob[] {
  const { defaults, entries } = config.agents;
  const own = BOTS.filter((id) => entries[id]?.heartbeat);
  const enrolled = own.length > 0 ? own : [defaults.heartbeat.agentId ?? "main"];
  return enrolled.map((botId) => {
    const ms = durationMs(entries[botId]?.heartbeat?.every ?? defaults.heartbeat.every ?? "30m")!;
    if (ms === 0) return { botId, enabled: false, everyMs: 30 * 60_000, nextRunAtMs: null };
    const interval = Math.min(ms, 30 * 60_000);
    return { botId, enabled: true, everyMs: ms, nextRunAtMs: now - (now % interval) + interval };
  });
}

function shown(
  routines: boolean,
  config: Config,
  now: number,
  readBotIds: string[] = BOTS,
): Pick<CheckInsState, "model" | "readBotIds" | "jobs" | "settings" | "defaults"> {
  if (routines) return { model: "routines", readBotIds, jobs: [], settings: null, defaults: null };
  const answer = { config };
  const jobs = jobsFor(config, now).filter((job) => readBotIds.includes(job.botId));
  return {
    model: "heartbeat",
    readBotIds,
    jobs,
    settings: readSettings(answer, readBotIds),
    defaults: readDefaults(answer),
  };
}

export function fixtureCheckIns(
  now: number,
  params: CheckInParams,
  stamp: GatewayStamp | null,
): CheckInsState {
  return {
    status: "ready",
    error: null,
    stamp,
    scheduler: params.checkins === "routines" ? null : params.scheduler,
    ...shown(params.checkins === "routines", configFor(params), now),
    save: null,
  };
}

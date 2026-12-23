// The plan's limits, asked of Claude Code itself: the data behind its own `/usage`. Nothing reaches
// a model. The call is marked experimental, so anything but the answer expected is no reading.

import type { AgentLimits, LimitWindow } from "../adapter.ts";
import { fieldsOf } from "../ask.ts";
import type { Clock } from "../clock.ts";
import { LIMITS_READ_MS } from "../models.ts";
import { cleanText } from "../text.ts";
import type { QueryLike } from "./launch.ts";

/** The windows it names, by the ids its rate limit event uses too. */
const WINDOWS = ["five_hour", "seven_day", "seven_day_opus", "seven_day_sonnet"] as const;
const NAME_MAX_CHARS = 40;

/** A zoned time to the minute, so readings a moment apart name one reset. */
function resetOf(value: unknown): string | undefined {
  if (typeof value !== "string" || !/(?:Z|[+-]\d\d:?\d\d)$/.test(value)) return undefined;
  const at = Math.round(Date.parse(value) / 60_000) * 60_000;
  return Number.isFinite(at) ? new Date(at).toISOString() : undefined;
}

/** A window with the share used, from 0 to 100 here; none without one. */
function windowOf(id: string, given: unknown, name?: string): LimitWindow | undefined {
  const { utilization, resets_at } = fieldsOf(given);
  if (typeof utilization !== "number" || !(utilization >= 0)) return undefined;
  const resetsAt = resetOf(resets_at);
  return {
    id,
    usedPercent: Math.min(100, utilization),
    ...(resetsAt === undefined ? {} : { resetsAt }),
    ...(name === undefined ? {} : { name }),
  };
}

/** The limits in its answer, of which only the two rate limit fields are read; undefined for none. */
export function claudeLimits(answer: unknown): AgentLimits | undefined {
  const { rate_limits_available: available, rate_limits: given } = fieldsOf(answer);
  if (available === false) return { windows: [], none: true };
  if (available !== true) return undefined;
  const limits = fieldsOf(given);
  const windows = new Map<string, LimitWindow>();
  const add = (window: LimitWindow | undefined) => {
    if (window !== undefined && !windows.has(window.id)) windows.set(window.id, window);
  };
  for (const id of WINDOWS) add(windowOf(id, limits[id]));
  const models = limits.model_scoped;
  for (const each of Array.isArray(models) ? (models as unknown[]) : []) {
    const { display_name } = fieldsOf(each);
    const name = typeof display_name === "string" ? cleanText(display_name, NAME_MAX_CHARS) : "";
    const slug = name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_|_$/g, "");
    // "Opus" is the window `seven_day_opus` names, so the two are one.
    if (slug !== "") add(windowOf(`seven_day_${slug}`, each, name));
  }
  if (windows.size === 0) return undefined;
  // Without the models' list it says nothing of theirs, so those known stay.
  return {
    windows: [...windows.values()],
    ...(Array.isArray(models) ? { whole: true as const } : {}),
  };
}

/**
 * Asks an open query for the limits, within `LIMITS_READ_MS`. Undefined when this Claude Code has
 * no such call, refuses it, is slow or answers something else. The scan of the person's
 * transcripts that the call can make is always turned off.
 */
export async function readClaudeLimits(
  query: QueryLike,
  clock: Clock,
): Promise<AgentLimits | undefined> {
  try {
    const answer = query.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET?.({
      skipBehaviors: true,
    });
    return claudeLimits(await Promise.race([answer, clock.sleep(LIMITS_READ_MS)]));
  } catch {
    return undefined;
  }
}

import type { EngineUpdateState } from "./types.ts";

export type Repair = "updating" | "restarting" | "updated" | "failed";

/** Only an update in progress or its result gets a scene. A check can also fail, and an
 * install that still needs a restart hasn't brought the new engine up yet. */
export function repairFor(update: EngineUpdateState | undefined): Repair | null {
  switch (update?.phase) {
    case "updating":
    case "restarting":
      return update.phase;
    case "updated":
      return update.atNextStart ? null : "updated";
    case "rolled-back":
      return "failed";
    case "failed":
      return update.asked ? "failed" : null;
    default:
      return null;
  }
}

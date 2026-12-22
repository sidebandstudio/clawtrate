// A downloaded update installs by itself while this Mac is idle (#4317): the main process reads
// these facts once a minute while the update waits, and again just before it goes to macOS. Any
// one that holds it leaves the update for Restart to Update.
import type { ClawtrateState } from "@clawtrate/core";
import { workingBotIds } from "../menu-bar.ts";

/** How long the Mac, and every paired device, must have gone untouched. */
export const IDLE_INSTALL_AFTER_MS = 10 * 60_000;

export interface IdleFacts {
  /** The screen is locked or the screensaver is on. */
  away: boolean;
  /** Since the person last used this Mac's keyboard, pointer or trackpad. */
  idleMs: number;
  /** This Mac's own engine as the app follows it; null when the app runs on none. */
  engine: Pick<
    ClawtrateState,
    | "connection"
    | "bots"
    | "tasksByBot"
    | "engineImport"
    | "engineWork"
    | "engineAgents"
    | "accounts"
  > | null;
  /** The window holds words or a file not yet sent. */
  unsent: boolean;
  /** `devices.list` as this Mac's engine answered it, [] with no engine; undefined when unread. */
  devices: unknown;
  /** The install would ask for an administrator's password. */
  asksPassword: boolean;
  now: number;
}

export type IdleHold =
  | "awake"
  | "recently-used"
  | "bot-working"
  | "run-waiting"
  | "unsent"
  | "device-in-use"
  | "engine-busy"
  | "asks-password";

/** What holds the update now, or null when it may install. */
export function idleInstallHold(facts: IdleFacts): IdleHold | null {
  const { engine, devices, now } = facts;
  if (!facts.away) return "awake";
  if (facts.idleMs < IDLE_INSTALL_AFTER_MS) return "recently-used";
  // The quit's own count: a bot with a run going (`quitQuestion`).
  if (engine && workingBotIds(engine).length > 0) return "bot-working";
  const tasks = engine ? Object.values(engine.tasksByBot).flat() : [];
  // A question whose run has ended outlives the restart, so only a live run's request holds it.
  if (tasks.some((task) => task.status === "waiting" && task.asking?.live === true))
    return "run-waiting";
  if (facts.unsent) return "unsent";
  // An upload from a device sends a piece at least once a minute or ends, so a device quiet for
  // this long has none running.
  if (
    !Array.isArray(devices) ||
    devices.some(
      (device: { activeAt?: unknown }) =>
        typeof device?.activeAt === "number" && now - device.activeAt < IDLE_INSTALL_AFTER_MS,
    )
  )
    return "device-in-use";
  if (
    engine &&
    (engine.engineImport !== undefined ||
      engine.engineWork?.move?.state === "moving" ||
      engine.engineAgents?.some((agent) => agent.installing || agent.signingIn) ||
      engine.accounts.accounts.some((account) => account.ownSigningIn))
  )
    return "engine-busy";
  if (facts.asksPassword) return "asks-password";
  return null;
}

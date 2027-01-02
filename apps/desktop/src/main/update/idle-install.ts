// A downloaded update installs by itself while this Mac is idle (#4317): the main process reads
// these facts once a minute while the update waits, and again just before it goes to macOS. Any
// one that holds it leaves the update for Restart to Update.
import type { ClawtrateState } from "@clawtrate/core";
import { workingBotIds } from "../menu-bar.ts";

/** How long the Mac, and every paired device, must have gone untouched. */
export const IDLE_INSTALL_AFTER_MS = 10 * 60_000;

/** How long words left in a field that keeps them nowhere hold an update back. */
export const LEFT_WORDS_MS = 24 * 60 * 60_000;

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
    | "workMachines"
  > | null;
  /**
   * The window holds files, passages or a recording not yet sent; or when words were last typed in
   * a field of it that keeps them nowhere.
   */
  unsent: boolean | number;
  /** A message is on its way to a bot, on any computer (`createSendsGoing`). */
  sending: boolean;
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
  | "sending"
  | "device-in-use"
  | "engine-busy"
  | "asks-password";

/** Work of this Mac's engine that is no bot's run, and that a restart would cut off. */
export const engineBusy = (engine: NonNullable<IdleFacts["engine"]>): boolean =>
  // A move holds this app's link to another engine; runs it serves aren't in our task list.
  engine.engineWork?.move?.state === "moving" ||
  // Another computer brings its bots here; one that has only joined holds nothing.
  engine.workMachines?.some((machine) => machine.bringing === true) === true ||
  engine.engineImport !== undefined ||
  engine.engineAgents?.some((agent) => agent.installing || agent.signingIn) === true ||
  engine.accounts.accounts.some((account) => account.ownSigningIn);

/**
 * The work an install or a restart would end now, one list for every look and for the quit: a run
 * at work, an approval or question a run still going waits on, a move of bots from this Mac or to
 * it, an import, a sign-in, and an agent program's install.
 */
export function workHold(
  engine: IdleFacts["engine"],
): "bot-working" | "run-waiting" | "engine-busy" | null {
  if (!engine) return null;
  // The quit's own count: a bot with a run going (`quitQuestion`).
  if (workingBotIds(engine).length > 0) return "bot-working";
  if (engineBusy(engine)) return "engine-busy";
  // A question whose run has ended outlives the restart, so only a live run's request holds it.
  return Object.values(engine.tasksByBot)
    .flat()
    .some((task) => task.status === "waiting" && task.asking?.live === true)
    ? "run-waiting"
    : null;
}

/**
 * Whether a restart the person's Connect asks for has to wait, so that it ends and loses nothing:
 * for that work, for what can't come back after it, whenever it was typed, and for what goes on
 * with other computers, which `engine` says nothing of. `sending`: for a message on its way alone,
 * so waiting is all there is to do. Null when it may restart.
 */
export const restartHeld = (now: {
  engine: IdleFacts["engine"];
  unsent: IdleFacts["unsent"];
  /** A change to the computers that runs (`Setup.by`), such as an add that waits for a yes. */
  setupBy: string | null;
  /** A message is on its way to a bot, on any computer (`createSendsGoing`). */
  sending: boolean;
  /** A call with a bot, on any computer. */
  inCall: boolean;
}): "working" | "sending" | null =>
  workHold(now.engine) !== null || now.unsent !== false || now.setupBy !== null || now.inCall
    ? "working"
    : now.sending
      ? "sending"
      : null;

/**
 * The quit's question for an install by itself, answered without a dialog: the app stays open for
 * work that began after the last look, and the update goes in at the next quit.
 */
export const idleInstallQuit = (engine: IdleFacts["engine"], here: Here): "keep" | undefined =>
  localHold(engine, here) ? "keep" : undefined;

type Here = Pick<IdleFacts, "away" | "idleMs" | "unsent" | "sending" | "now">;

/** What main can read again synchronously as macOS is about to quit. */
function localHold(engine: IdleFacts["engine"], facts: Here): IdleHold | null {
  if (!facts.away) return "awake";
  if (facts.idleMs < IDLE_INSTALL_AFTER_MS) return "recently-used";
  const work = workHold(engine);
  if (work) return work;
  // Half a sentence left in a field for days never keeps an old version here.
  if (typeof facts.unsent === "number" ? facts.now - facts.unsent < LEFT_WORDS_MS : facts.unsent)
    return "unsent";
  return facts.sending ? "sending" : null;
}

/** What holds the update now, or null when it may install. */
export function idleInstallHold(facts: IdleFacts): IdleHold | null {
  const { engine, devices, now } = facts;
  const held = localHold(engine, facts);
  if (held) return held;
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
  if (facts.asksPassword) return "asks-password";
  return null;
}

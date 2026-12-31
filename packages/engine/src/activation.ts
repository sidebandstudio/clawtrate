// Only the engine an update ends on runs work. An update that migrates the record is decided at the
// new version's commit (`record-switch.ts`): no work runs before it, and none is ever undone after.
// One that does not migrate starts the new version open, then watches it for a while and may still
// send it back (`update.ts`); its switch (`SWITCH_FILE`) says so until the update retires it. Until
// then the new version answers its control socket as running but runs nothing that leaves the
// record: no turn, effect, check-in or agent call. So a version sent back never did anything.
import { existsSync, lstatSync } from "node:fs";
import { join } from "node:path";
import { SWITCH_FILE, unlessGone } from "./record-copy.ts";
import {
  BACK_FILE,
  linksAgree,
  readBack,
  readSwitch,
  retireBack,
  retireSwitch,
  switchIn,
} from "./record-switch.ts";
import { LOCK_STALE_MS, lookAtLock, UPDATE_LOCK } from "./update-lock.ts";
import { tryUpdateLock } from "./update.ts";

/** How often a start held for an update's decision looks again. */
export const ACTIVATION_LOOK_MS = 1000;

/**
 * Whether the start of `version` in `home` may run work now. Held while an update switched to it
 * without migrating and has not decided: its switch names `version`, with `current` at it. An
 * update run holds its lock (`UPDATE_LOCK`) from before it writes a switch to after it decides; a
 * switch there with the lock free, or held by a process that ended, was left by a run that is gone
 * and can never send it back: this start takes the lock, retires the switch and runs. With
 * `current` no longer at it, it is being sent back, and never runs. A switch that can't be read may
 * name it: held too, until it can, or until that run is surely gone with `current` at `version`.
 */
export function mayRunWork(home: string, version: string, root: string | undefined): boolean {
  if (root === undefined) return true;
  try {
    return decidedOn(home, version, root);
  } catch {
    // The run first: one that sends this version back moves `current` before it lets go of its lock.
    return runGone(root) && linksAgree(root, version);
  }
}

/**
 * Whether no update run of `root` goes on, looked at without taking its lock. False when that can't
 * be told, unlike `updateRuns` and `updateRunning`: a full disk, or a lock that can't be opened,
 * says nothing of a run. A live one marks its lock as new, so an old one is a gone run's.
 */
function runGone(root: string): boolean {
  const lock = join(root, UPDATE_LOCK);
  try {
    const looked = lookAtLock(lock);
    if (looked !== undefined) return looked.gone;
    const found = unlessGone(() => lstatSync(lock));
    return found === undefined || Date.now() - found.mtimeMs > LOCK_STALE_MS;
  } catch {
    return false;
  }
}

function decidedOn(home: string, version: string, root: string): boolean {
  const pending = switchIn(home);
  if (pending?.to !== version || pending.migrates !== false) return true;
  if (!linksAgree(root, version)) return false;
  const letGo = tryUpdateLock(root);
  if (letGo === undefined) return false;
  try {
    // Looked at again under the lock: decided meanwhile, or sent back.
    const kept = switchIn(home);
    if (kept?.to !== version || kept.migrates !== false) return true;
    if (!linksAgree(root, version)) return false;
    retireSwitch(home, kept);
    return true;
  } finally {
    letGo();
  }
}

/** The line logged when the notes of an update cut short could not be ended; the next start tries again. */
export const SWITCH_NOT_ENDED_LINE =
  "The notes of an engine update that did not finish could not be removed; the engine tries again at its next start.";

/**
 * The update cut short that the notes in `home` name (`SWITCH_FILE`, `BACK_FILE`), when it was
 * between two versions other than `version`. None unless every note there can be read and names
 * the same two: anything else is not explained by one update that is over.
 */
function abandoned(home: string, version: string): { from: string; to: string } | undefined {
  const found = [];
  if (existsSync(join(home, SWITCH_FILE))) found.push(readSwitch(home));
  if (existsSync(join(home, BACK_FILE))) found.push(readBack(home));
  const [named] = found;
  if (named === undefined || named.from === version || named.to === version) return undefined;
  return found.every((each) => each?.from === named.from && each.to === named.to)
    ? named
    : undefined;
}

/**
 * Ends what an update cut short left in `home`, at a start of `version` that has opened the record
 * to apps, with `current` at it: put in use since, it is neither of the two versions the notes name.
 * No copy from before that update can be put back any more, and its notes would only send the
 * version it came from, put in use again later, on to one that may not read this record, or is
 * gone. Under the update lock, as an update alone ends its own; while a live run holds it they are
 * left, for that run, a later `update` or the next start.
 */
export function endAbandoned(home: string, version: string, root: string | undefined): void {
  if (root === undefined || abandoned(home, version) === undefined) return;
  if (!linksAgree(root, version)) return;
  const letGo = tryUpdateLock(root);
  if (letGo === undefined) return;
  try {
    // Looked at again under the lock: a run may have ended them, or begun another, meanwhile.
    const named = abandoned(home, version);
    if (named === undefined || !linksAgree(root, version)) return;
    retireSwitch(home, named);
    retireBack(home, named);
  } finally {
    letGo();
  }
}

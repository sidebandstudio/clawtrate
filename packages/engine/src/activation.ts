// Only the engine an update ends on runs work. An update that migrates the record is decided at the
// new version's commit (`record-switch.ts`): no work runs before it, and none is ever undone after.
// One that does not migrate starts the new version open, then watches it for a while and may still
// send it back (`update.ts`); its switch (`SWITCH_FILE`) says so until the update retires it. Until
// then the new version answers its control socket as running but runs nothing that leaves the
// record: no turn, effect, check-in or agent call. So a version sent back never did anything.
import { linksAgree, readSwitch, retireSwitch } from "./record-switch.ts";
import { tryUpdateLock } from "./update.ts";

/** How often a start held for an update's decision looks again. */
export const ACTIVATION_LOOK_MS = 1000;

/**
 * Whether the start of `version` in `home` may run work now. Held while an update switched to it
 * without migrating and has not decided: its switch names `version`, with `current` at it. An
 * update run holds its lock (`UPDATE_LOCK`) from before it writes a switch to after it decides; a
 * switch there with the lock free, or held by a process that ended, was left by a run that is gone
 * and can never send it back: this start takes the lock, retires the switch and runs. With
 * `current` no longer at it, it is being sent back, and never runs.
 */
export function mayRunWork(home: string, version: string, root: string | undefined): boolean {
  const pending = readSwitch(home);
  if (root === undefined || pending?.to !== version || pending.migrates !== false) return true;
  if (!linksAgree(root, version)) return false;
  const letGo = tryUpdateLock(root);
  if (letGo === undefined) return false;
  try {
    // Looked at again under the lock: decided meanwhile, or sent back.
    const kept = readSwitch(home);
    if (kept?.to !== version || kept.migrates !== false) return true;
    if (!linksAgree(root, version)) return false;
    retireSwitch(home, kept);
    return true;
  } finally {
    letGo();
  }
}

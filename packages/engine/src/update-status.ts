// How the last update of this program ended, as `clawtrate-engine status` says it: read from what
// `update` left (`last-update.ts`), the notes of a switch not over, and its lock. Nothing here
// writes, takes a lock or asks an engine, so it answers with none running, and beside an older one.
import { lstatSync } from "node:fs";
import { join } from "node:path";
import { readLastUpdate, type LastUpdate } from "./last-update.ts";
import { readBack, readSwitch, switchedAt } from "./record-switch.ts";
import { CURRENT_LINK } from "./service.ts";
import { sameFolder, updateRunning, versionInUse } from "./update.ts";
import {
  updateBackSaid,
  updateBusyThen,
  updateDiskFullThen,
  updateFileKept,
  updateNoRoomThen,
  updateUnexpectedAt,
  UPDATE_REASONS,
  UPDATE_REASONS_THEN,
} from "./update-words.ts";

/** `cut-off`: it ended before it was done, and changed nothing. `unfinished`: it had begun to switch. */
export type UpdateSaid = Partial<Omit<LastUpdate, "result" | "home">> & {
  result: NonNullable<LastUpdate["result"]> | "running" | "cut-off" | "unfinished";
};

const without = ({ home: _, ...update }: LastUpdate) => update;
/** Whether the update is `home`'s, or no home's of its own. */
const isOf = (kept: LastUpdate, home: string) =>
  kept.home === undefined || sameFolder(kept.home, home);

/**
 * The last update of the program in `root` as far as `home` goes; undefined when none is known: it
 * was another home's, another version was put in use since, as an install does, or an older version
 * made it. One that runs now is said for every home, as it is their program too, and what it does
 * only for its own.
 */
export function lastUpdateOf(root: string, home: string): UpdateSaid | undefined {
  const running = (): UpdateSaid | undefined => {
    const run = updateRunning(root);
    if (run === undefined) return undefined;
    const kept = readLastUpdate(root);
    // One begun before this run's program started is an earlier run's, which was cut off.
    const its = kept?.endedAt === undefined && (kept?.begunAt ?? 0) > (run.startedAt ?? 0) - 2_000;
    return { ...(kept && its && isOf(kept, home) && without(kept)), result: "running" };
  };
  const now = running();
  if (now !== undefined) return now;
  const said = overOf(root, home);
  // Only one with no end can be a run that began since the lock was looked at.
  const open = said?.result === "cut-off" || said?.result === "unfinished";
  return (open ? running() : undefined) ?? said;
}

/** The same with no run under way. */
function overOf(root: string, home: string): UpdateSaid | undefined {
  try {
    const kept = readLastUpdate(root);
    const pending = readSwitch(home) ?? readBack(home);
    if (pending !== undefined) {
      const { from, to } = pending;
      const same = kept?.from === from && kept.to === to && kept.endedAt === undefined;
      const begunAt = same ? kept.begunAt : switchedAt(home);
      return { result: "unfinished", from, to, ...(begunAt !== undefined && { begunAt }) };
    }
    if (kept === undefined || !isOf(kept, home)) return undefined;
    const inUse = versionInUse(root);
    const linkedAt = Math.floor(lstatSync(join(root, CURRENT_LINK)).mtimeMs);
    const { result, from, to, endedAt } = kept;
    if (result === undefined || endedAt === undefined) {
      // Ended after its engine had taken the new version over for good: only its end is missing.
      if (inUse === to) return { ...without(kept), result: "updated" };
      return inUse === from && linkedAt <= kept.begunAt
        ? { ...without(kept), result: "cut-off" }
        : undefined;
    }
    const left = result === "failed" || result === "rolled-back" ? from : to;
    return inUse === left && linkedAt <= endedAt ? { ...without(kept), result } : undefined;
  } catch {
    return undefined;
  }
}

const time = (ms: number | undefined) =>
  ms === undefined ? undefined : new Date(ms).toISOString();

/** The same for a program: the fixed words, and its times as every other answer has them. */
export function lastUpdateJson(said: UpdateSaid | undefined): object | null {
  if (said === undefined) return null;
  const { result, reason, step, missing, from, to, begunAt, endedAt } = said;
  const times = { begunAt: time(begunAt), endedAt: time(endedAt) };
  return { result, reason, step, missing, from, to, ...times };
}

/** `Wednesday, December 23, 2026, 9:15 AM`, with 12 or 24 hours as this computer has them. */
export function dayAndTime(ms: number): string {
  const { hour12 } = new Intl.DateTimeFormat([], { hour: "numeric" }).resolvedOptions();
  const at = new Date(ms);
  const day = at.toLocaleDateString("en-US", { dateStyle: "full" });
  const hours = hour12 === false ? { hourCycle: "h23" as const } : {};
  const clock = at.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", ...hours });
  return `${day}, ${clock.replace(/\s/gu, " ")}`;
}

const HERE = "on this computer";

/** Why it didn't go through. `again`: the command, in a sentence of its own or as the last words. */
function why({ reason, step, missing }: UpdateSaid, command: string): string {
  const again = ` To try again, run \`${command}\`.`;
  const room = ` Make some room, then run \`${command}\`.`;
  switch (reason) {
    case "no-file":
    case "not-newer":
      return UPDATE_REASONS_THEN[reason];
    case "bad-signature":
      return UPDATE_REASONS_THEN[reason] + again;
    case "busy":
      return updateBusyThen(HERE) + again;
    case "no-room":
      return updateNoRoomThen(HERE, missing) + room;
    case "disk-full":
      return updateDiskFullThen(HERE) + room;
    case "failed":
      return updateFileKept(HERE) + again;
    case "unexpected":
      return updateUnexpectedAt(step, "this computer") + again;
    default:
      return UPDATE_REASONS[reason as keyof typeof UPDATE_REASONS] + again;
  }
}

/** The line `status` ends with. `command`: `update` as the person types it. `version`: the engine's. */
export function lastUpdateLine(said: UpdateSaid, command: string, version?: string): string {
  const { result, from, to, begunAt, endedAt } = said;
  const at = endedAt ?? begunAt;
  const on = at === undefined ? "" : `, on ${dayAndTime(at)},`;
  const since = begunAt === undefined ? "" : `, started on ${dayAndTime(begunAt)},`;
  const finish = `To finish it, run \`${command}\`.`;
  const failed = `The last update${on} didn't go through.`;
  switch (result) {
    case "running":
      return "An update is running now.";
    case "unfinished":
      return `An update to ${to}${since} isn't finished. ${finish}`;
    case "cut-off":
      return `The last update${since} was cut off. ${finish}`;
    case "installed":
      if (version !== to)
        return `The last update${on} installed ${to}. The engine starts on it the next time it restarts.`;
      break;
    case "back":
      return `On ${dayAndTime(at!)}, this computer went back from ${from} to ${to}.`;
    case "rolled-back":
      return `${failed} ${updateBackSaid("this computer", from!)}`;
    case "failed":
      return `${failed} ${why(said, command)}`;
  }
  return `The last update${on} went from ${from} to ${to}.`;
}

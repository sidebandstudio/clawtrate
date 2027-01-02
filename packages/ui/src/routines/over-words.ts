// What the page of a one-time routine says once its time has passed: how it went.
import type { Routine } from "@clawtrate/core";
import { RUN_LIMIT_DIDNT_RUN } from "../bots/run-limit-words.ts";
import { WEEK_LIMIT_WORDS } from "../usage/week-limit-words.ts";
import { ENGINE_RUN, viewerZone } from "./schedule.ts";
import type { Away } from "./away.ts";
import { missedWords, whenAt } from "./words.ts";

/** How a one-time routine whose time has passed went (`isOver`), for its page. `wait` as `awayWait`. */
export function overWords(routine: Routine, now: number, wait?: string, away?: Away): string {
  const missed = missedWords(routine, now, away);
  if (missed) return missed;
  if (routine.notRun)
    return routine.notRun === "run-limit" ? RUN_LIMIT_DIDNT_RUN : WEEK_LIMIT_WORDS.didntRun;
  if (routine.lastStatus === "skipped")
    return routine.lastError ? `Skipped: ${routine.lastError}` : "It was skipped.";
  if (routine.lastRunAt === null) return "Its time passed while it was paused.";
  const at = whenAt(routine.lastRunAt, now, viewerZone());
  if (routine.waitingSessionKey) return `Waiting for you. It started ${at}.`;
  if (routine.lastTurn === undefined) return `It started ${at}.`;
  if (routine.lastTurn === "running")
    return wait ? `${wait}.` : `${ENGINE_RUN.running}. It started ${at}.`;
  return `${ENGINE_RUN[routine.lastTurn]}. It ran ${at}.`;
}

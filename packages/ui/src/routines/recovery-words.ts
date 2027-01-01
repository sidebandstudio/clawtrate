// What a routine held for its bot team's chat says (#6496): on its page, and in that chat. Each line
// says what the engine recorded or answers now, never what a title or a refusal's words suggest.
import type { ClawtrateState, Routine, RoutineTeamChange, Task } from "@clawtrate/core";
import { teamBotNames } from "../rail-task-title.ts";
import { fullWhen, routineZone, zoneCity } from "./schedule.ts";
import { TEAM_HOLD, zoneOf } from "./words.ts";

/** Name the chat and its original bots in full, even when a sidebar row runs out of room. */
export function teamPlace(state: ClawtrateState, task: Task): string | null {
  const chat = task.teamChat;
  if (!chat) return null;
  const team = state.botTeams?.find(({ id }) => id === chat.teamId);
  const members = teamBotNames(chat.botIds, state.bots, team);
  const name = team && team.name !== task.title ? ` on ${team.name}` : "";
  return `the team chat “${task.title}”${name} with ${members}`;
}

/** Whether the only scheduled time passed while the team was unavailable. */
export function timePassed({ kind, at }: Routine["schedule"], now: number): boolean {
  return kind === "at" && at !== null && Date.parse(at) <= now;
}

export const RECOVERY = {
  /** What a routine whose team needs a look says first, and the page's button for keeping it. */
  check: "Check the team before this runs again.",
  keep: "Keep using this team",
  /** The chat it was made for is as it was again. */
  changed: "The team or its chat had changed.",
  usable: "The original team chat can be used again.",
  settled: "Its original chat is settled.",
  cantReopen: "You can't reopen it here.",
  /** Its team isn't as it was. */
  untilBack: "It can't run until the team is as it was.",
  next: (when: string) =>
    `Resume runs it next ${when}. It sends nothing for the time it was paused.`,
  once: "Run once now leaves it paused.",
  /** A one-time routine whose time went by as it was held. */
  passed: "Its one time has passed, so it can't be resumed.",
  /** No answer came; the reason follows it. */
  unread: "Couldn't check the original team chat.",
  someone: "Someone who can change this routine can resume it.",
  still: "Nothing changed. It's still paused.",
  resume: "Resume schedule",
  resuming: "Resuming…",
  run: "Run once now",
  starting: "Starting…",
  review: "Review changes",
  open: "Open original chat",
  reopen: "Reopen original chat",
  reopening: "Reopening…",
  cantReopenNow: "reopen the original chat",
  chatLine: "Paused routine",
  why: "See why",
} as const;

/** Why one whose team is gone can't run, in the engine's words where it gave any, and what to do. */
export function lostWords(reason: string | undefined): string {
  const { why, next } = TEAM_HOLD["team-lost"];
  const said = reason || why;
  return said.endsWith(next) ? said : `${said} ${next}`;
}

/** "Sun Dec 27, 8:00 AM New York time", with the date whatever day it is. */
export function datedWhen(ms: number, now: number, routine: Routine): string {
  const at = fullWhen(ms, now, zoneOf(routine)).replace(/^(?:Today|Tomorrow|Yesterday), /u, "");
  const zone = routineZone(routine.schedule);
  return `${at} ${zone ? `${zoneCity(zone)} time` : "your time"}`;
}

/** Which run its hold stopped, only where the record has that run and that it never started. */
export function stoppedRun(routine: Routine, now: number): string | null {
  const { lastStatus, lastFailure, lastDueAt } = routine;
  return lastStatus === "error" && lastFailure === "not-started" && lastDueAt !== undefined
    ? `Its run due ${datedWhen(lastDueAt, now, routine)} didn't start.`
    : null;
}

const names = (of: string[]) => new Intl.ListFormat("en-US").format(of);

/** What isn't as it was, a sentence for each kind. */
export function changeWords(
  changes: readonly RoutineTeamChange[],
  nameOf: (botId: string) => string,
): string[] {
  const has = (kind: RoutineTeamChange["kind"]) => changes.some((each) => each.kind === kind);
  const bots = (kind: RoutineTeamChange["kind"]) =>
    changes.flatMap((each) => (each.kind === kind && "botId" in each ? [nameOf(each.botId)] : []));
  const said = (kind: RoutineTeamChange["kind"], words: (who: string, many: boolean) => string) => {
    const who = bots(kind);
    return who.length === 0 ? [] : [words(names(who), who.length > 1)];
  };
  return [
    ...(has("removed") ? ["Its team was removed."] : []),
    ...said("lead", (who) => `${who} leads the team now.`),
    ...said("left", (who, many) => `${who} ${many ? "aren't" : "isn't"} in the team now.`),
    ...said("joined", (who) => `${who} joined the team.`),
    ...said("job", (who, many) => `What ${who} ${many ? "do" : "does"} in the team changed.`),
    ...(has("goal") ? ["What the team is for changed."] : []),
    ...(has("route") ? ["How the team works changed."] : []),
  ];
}

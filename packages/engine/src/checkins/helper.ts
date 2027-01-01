// A helper going away can also stop a routine of its lead. The dialog and the removal use
// the same check, while the helper is still there, against the original chat and team.
import type { DatabaseSync } from "node:sqlite";
import { hashText } from "../bots/files.ts";
import type { Command, NewEvent, StateView } from "../types.ts";
import { endWaitingRuns } from "../turns/commands.ts";
import { type CheckIn, toCheckIn } from "./state.ts";
import { CHANGED as TEAM_CHANGED, teamHold } from "./team-target.ts";

export const HELPER_ROUTINES = `bot_id <> :bot AND enabled = 1 AND target = 'one-task' AND team_target IS NOT NULL
  AND task_id IN (SELECT task_id FROM bot_team_chats c JOIN bot_team_members m
    ON m.team_id = c.team_id WHERE m.bot_id = :bot)`;

/** Only a helper deletion prefixes the change id with the removal's hash. An explicit
 * Pause can still stop that automatic restart, once, from the app or the lead's tool. */
export const helperRemovalMark = (routine: CheckIn): string | undefined =>
  routine.pausedReason === "team" ? /^[a-f0-9]{64}:/.exec(routine.changeId ?? "")?.[0] : undefined;

/** What begins the change id of each routine that the helper's removal into `entry` paused. */
const removalMark = (bot: string, entry: unknown): string =>
  hashText(JSON.stringify([bot, entry])) + ":";

/** The routines still paused only by the removal with this mark, as the pattern `mark*`. */
const PAUSED_WITH = `SELECT * FROM check_ins WHERE removed_at IS NULL AND enabled = 0
  AND team_hold = 'team' AND paused_reason IS NULL AND change_id GLOB ?`;

/** The other bots' routines that stay paused when this helper is put back later. */
export const pausedWith = (
  db: DatabaseSync,
  helper: string,
  entry: string,
): { bot: string; name: string }[] =>
  db
    .prepare(
      `SELECT bots.name AS bot, held.name FROM (${PAUSED_WITH}) held
       JOIN bots ON bots.id = held.bot_id WHERE bots.status <> 'removed'
       ORDER BY held.created_at, held.id`,
    )
    .all(removalMark(helper, entry) + "*")
    .map((row) => ({ bot: String(row.bot), name: String(row.name) }));

export const canPause = (routine: CheckIn): boolean =>
  routine.enabled || helperRemovalMark(routine) !== undefined;

/** Take the deletion's identity before a restore clears it. The change id belongs to just
 * this pause. An edit, an earlier hold or a personal pause can't have this removal's mark. */
export function helperChanges(
  db: DatabaseSync,
  state: StateView,
  events: NewEvent[],
  command: Command,
  newId: () => string,
) {
  if (!events.some((event) => event.kind === "bot.settled")) return undefined;
  const changes: NewEvent[] = [];
  const stopped = new Set<string>();
  const restoring: { mark: string; later: boolean }[] = [];
  for (const { kind, payload } of events) {
    if (kind !== "bot.settled") continue;
    const bot = String(payload.botId);
    const removing = payload.status === "removed";
    if (!removing && payload.status !== "ready") continue;
    const before = state.bot(bot);
    if (removing ? before?.status !== "ready" : before?.status !== "removed") continue;
    const entry = removing ? payload.entry : before?.removedEntry;
    const mark = removalMark(bot, entry);
    if (!removing) {
      if (entry != null) restoring.push({ mark, later: payload.later === true });
      continue;
    }
    const rows = db
      .prepare(`SELECT * FROM check_ins WHERE removed_at IS NULL AND ${HELPER_ROUTINES}`)
      .all({ bot });
    for (const routine of rows.map(toCheckIn)) {
      if (stopped.has(routine.id) || teamHold(state, routine, command.at)) continue;
      stopped.add(routine.id);
      const fields = {
        enabled: false,
        nextRunAt: null,
        teamHold: "team",
        changeId: mark + newId(),
      };
      changes.push({ kind: "checkin.changed", payload: { checkInId: routine.id, fields } });
    }
  }
  // A held routine's waiting work ends for good, just as it does at a due slot.
  const ended =
    stopped.size === 0
      ? { events: [], effects: [] }
      : endWaitingRuns(state, command, stopped, TEAM_CHANGED, newId);
  return {
    events: [...ended.events, ...changes],
    effects: ended.effects,
    // Check the destination only after the bot has actually returned, in this same transaction.
    // With a helper put back later, its lead's routine stays paused as its own do, until a person
    // turns it on: nobody may be expecting it by now.
    restored(): NewEvent[] {
      const resumed: NewEvent[] = [];
      for (const { mark, later } of restoring) {
        const rows = db.prepare(PAUSED_WITH).all(mark + "*");
        for (const routine of rows.map(toCheckIn)) {
          const hold = teamHold(state, routine, command.at);
          const nextRunAt = hold || later ? null : state.nextCheckInRun(routine, command.at);
          const fields = {
            enabled: nextRunAt !== null,
            nextRunAt,
            teamHold: hold?.pause ?? null,
            ...(later && !hold && { pausedReason: "person" }),
            changeId: newId(),
          };
          resumed.push({ kind: "checkin.changed", payload: { checkInId: routine.id, fields } });
        }
      }
      return resumed;
    },
  };
}

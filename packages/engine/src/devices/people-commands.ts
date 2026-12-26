// What changes the people of a shared engine: someone joins with the code made for them, is given
// another role, or is removed; and the original owner takes a routine that is nobody's as theirs.
// Who may ask is the server's to say (`roles.ts`). No client sends `person.join`: the engine's own,
// with the row of the device that gave the code (`record.ts`).
import { CHANGED } from "../checkins/commands.ts";
import { routineMark } from "../checkins/state.ts";
import { SENDER, asksForWords, begunBy, stoppedBy } from "../turns/speaker.ts";
import { handoffStop, lineIn, stopKeeping, stopTurn, targetEnded } from "../turns/commands.ts";
import { cameBack } from "../turns/recovery.ts";
import { cancelled } from "../turns/retry.ts";
import type { Command, Decider, Decision, NewEffect, NewEvent, StateView } from "../types.ts";
import { NO_PERSON, ROLES } from "./invites.ts";
import { nameFor } from "./people.ts";

const NOTHING: Decision = { events: [], effects: [] };

/** How the last change of a routine begins that a person's removal turned off (`offWith`). */
export const REMOVED_WITH = "person-removed:";

const personOf = (state: StateView, { payload }: Command) => {
  const { personId } = payload;
  const person = typeof personId === "string" ? state.person(personId) : undefined;
  return person && { ...person, id: personId as string };
};

/**
 * Ends every run known to be theirs alone, going or waiting, wherever it is. What they sent stays in
 * its chat, never given (`stopKeeping`).
 * With `unasked`, only the runs going that don't ask before every change; what waits stays, and
 * begins by their role as it is then. One with someone else's words goes on without asking: it
 * holds only words that may manage (`asksForWords`), so whoever else is in it may have it go on.
 */
function endWork(
  state: StateView,
  person: string,
  { from, at }: Pick<Command, "from" | "at">,
  newId: () => string,
  unasked = false,
): { events: NewEvent[]; effects: NewEffect[] } {
  const events: NewEvent[] = [];
  const effects: NewEffect[] = [];
  for (const taskId of state.tasksAtWork()) {
    for (const retry of unasked ? [] : state.pendingRetries({ taskId })) {
      const failed = state.turn(retry.turnId);
      if (failed && begunBy(state, failed, person)) events.push(cancelled(retry, "stop"));
    }
    for (const turn of state.activeTurns(taskId)) {
      const queued = turn.status === "queued";
      // A retry's run that waits went with its retry.
      if (queued && turn.retryOf !== undefined) continue;
      if (unasked && (queued || asksForWords(state, turn.id))) continue;
      if (!begunBy(state, turn, person)) continue;
      const stopped = unasked ? stopTurn(turn) : stopKeeping(state, turn, at, newId);
      events.push(...stopped.events);
      // A person's Stop of it came first, and has told of it.
      if (stopped.events.length === 0 || (turn.stopRequested && turn.stopReason === null)) continue;
      effects.push(...stopped.effects);
      // Nothing of one that never began ran for anyone to stop.
      const by = queued && !cameBack(state, turn) ? undefined : stoppedBy(state, turn.id, from);
      if (by !== undefined) events.push(lineIn(state, taskId, by, newId()));
      // What became of it is told where it was asked for.
      const handoff = state.handoffOf(taskId);
      // One that waited has ended just now, and told where it was handed from.
      const over = queued && stopped.events.some(({ kind }) => kind === "turn.ended");
      if (handoff?.turnId !== turn.id) continue;
      if (handoff.tool === "message_bot" && handoff.stop === null)
        events.push(handoffStop(handoff, over ? "stopped" : queued ? "cancelled" : "pending"));
      else if (handoff.tool === "person" && queued && !over)
        events.push(...targetEnded(state, handoff, "stopped"));
    }
  }
  return { events, effects };
}

/** Whose a routine is: the owner's, someone's still here, or undefined for one the owner may take. */
export function routineOf(
  state: StateView,
  checkInId: string,
): "owner" | { name: string } | undefined {
  const person = state.checkInFrom(checkInId);
  const { unproven } = state.checkInSpeaker(checkInId);
  if (person === null) return undefined;
  if (person === state.ownerPerson()) return unproven === true ? undefined : "owner";
  const whose = state.person(person);
  return whose === undefined || whose.removed ? undefined : whose;
}

export const PERSON_DECIDERS: Record<string, Decider> = {
  "person.join"(state, { payload }) {
    const personId = String(payload.personId);
    const role = ROLES.find((each) => each === payload.role);
    if (role === undefined || state.person(personId) !== undefined) return { refused: NO_PERSON };
    // The owner may have taken the name since the code was made.
    const named = nameFor(state, payload.name, personId);
    if ("refused" in named) return named;
    return {
      events: [{ kind: "person.joined", payload: { personId, name: named.name, role } }],
      effects: [],
    };
  },

  "person.role.set"(state, command, newId) {
    const person = personOf(state, command);
    if (person === undefined || person.removed) return { refused: NO_PERSON };
    const role = ROLES.find((each) => each === command.payload.role);
    if (role === undefined) return { refused: "Choose what they can do." };
    if (role === person.role) return NOTHING;
    // A Member's run asks before every change, which one already going can't be made to do.
    const { events, effects } =
      role === "member"
        ? endWork(state, person.id, command, newId, true)
        : { events: [], effects: [] };
    const changed: NewEvent = {
      kind: "person.role.changed",
      payload: { personId: person.id, role },
    };
    return { events: [...events, changed], effects };
  },

  /**
   * Their devices end with it (`server.ts`), and so do their runs and what they sent that waits.
   * Their routines turn off. Their chats, files and routines stay, under their name.
   */
  "person.remove"(state, command, newId) {
    const person = personOf(state, command);
    if (person === undefined) return { refused: NO_PERSON };
    // Removed on another device first: that is what was asked for.
    if (person.removed) return NOTHING;
    const { events, effects } = endWork(state, person.id, command, newId);
    const routines = state.routinesOn(person.id).map((checkInId): NewEvent => ({
      kind: "checkin.changed",
      payload: {
        checkInId,
        fields: {
          enabled: false,
          pausedReason: "person",
          nextRunAt: null,
          // One deleted meanwhile keeps its delete's own id, so that can still be undone.
          ...(state.removedAt(checkInId) === undefined && {
            changeId: `${REMOVED_WITH}${newId()}`,
          }),
        },
      },
    }));
    const removed: NewEvent = { kind: "person.removed", payload: { personId: person.id } };
    return { events: [...events, ...routines, removed], effects };
  },

  /**
   * The original owner's yes to a routine as they were shown it (`mark`): from now its words count
   * as theirs. One that isn't that any more is refused.
   */
  "checkin.claim"(state, { payload }) {
    const { checkInId, mark } = payload;
    const routine = typeof checkInId === "string" ? state.checkIn(checkInId) : undefined;
    if (routine === undefined) return { refused: "That routine does not exist." };
    const whose = routineOf(state, routine.id);
    if (whose === "owner") return NOTHING;
    if (whose !== undefined) return { refused: `This routine belongs to ${whose.name}.` };
    if (mark !== routineMark(routine)) return CHANGED;
    return {
      events: [
        {
          kind: "checkin.changed",
          payload: { checkInId: routine.id, fields: {}, speaker: SENDER },
        },
      ],
      effects: [],
    };
  },
};

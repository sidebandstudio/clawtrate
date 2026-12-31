// What the app asks about a routine held for its bot team's chat (#6496): whether that chat can be
// used again now, what is different, and what Resume and Run now would do. Of one still on, whether
// its next run will be held (#6762). It keeps nothing and changes nothing. Resume and Run now are
// decided again when they are pressed.
import { randomUUID } from "node:crypto";
import type { Decision, Payload, StateView } from "../types.ts";
import type { From } from "../turns/speaker.ts";
import { CHECKIN_DECIDERS, teamConfirmation } from "./commands.ts";
import type { CheckInRun } from "./state.ts";
import { teamHold } from "./team-target.ts";

/** One thing that isn't as it was when the routine was scheduled. Never the words of a job or goal. */
export type TeamChange =
  | { kind: "removed" | "goal" | "route" }
  | { kind: "lead" | "joined" | "left" | "job"; botId: string };

export interface TeamCheck {
  /** What keeps it from running now, and the engine's words for it; null once nothing of its team does. */
  hold: "team" | "team-lost" | null;
  reason: string | null;
  changes: TeamChange[];
  confirmation?: { proof: string; chat: string; lead: string };
  /** The very chat it was scheduled in, while that is known and there. */
  chat: { taskId: string; botId: string; settled?: true; mayReopen?: true } | null;
  /** When Resume would run it next, or why it is refused. */
  resume: { at: number } | { refused: string };
  /** Why Run now would send nothing; absent where it would. */
  run: { refused?: string };
}

/** The destination as `team_routine_chats` writes it (`schema.ts`). */
type Destination = [
  taskId: string,
  teamId: string,
  lead: string | null,
  route: string,
  goal: string | null,
  person: string | null,
  standing: string | null,
  members: Member[] | string,
];
type Member = [botId: string, job: string, createdAt: number, worksOn: string | null];

function changesOf(state: StateView, taskId: string, saved: Destination): TeamChange[] {
  if (state.teamRemovedAt(taskId) !== undefined) return [{ kind: "removed" }];
  const text = state.destinationNow(taskId);
  if (text === undefined) return [];
  const now = JSON.parse(text) as Destination;
  const [was, is] = [jobs(saved), jobs(now)];
  return [
    ...(now[2] !== null && now[2] !== saved[2] ? [{ kind: "lead" as const, botId: now[2] }] : []),
    ...[...was.keys()].flatMap((botId): TeamChange[] =>
      !is.has(botId)
        ? [{ kind: "left", botId }]
        : is.get(botId) === was.get(botId)
          ? []
          : [{ kind: "job", botId }],
    ),
    ...[...is.keys()].flatMap((botId): TeamChange[] =>
      was.has(botId) ? [] : [{ kind: "joined", botId }],
    ),
    ...(now[4] === saved[4] ? [] : [{ kind: "goal" as const }]),
    ...(now[3] === saved[3] ? [] : [{ kind: "route" as const }]),
  ];
}

/** Each bot's job there. SQLite may give the list as text inside the JSON. */
const jobs = ({ 7: bots }: Destination) =>
  new Map(
    (typeof bots === "string" ? (JSON.parse(bots) as Member[]) : bots).map(([id, job]) => [
      id,
      job,
    ]),
  );

/**
 * The check at `at`, for whoever `refusedTo` answers for: why a command of theirs is refused before
 * it is decided. Null for a routine that isn't held, undefined for one that isn't there. With `next`,
 * one whose next run would be held is answered for too, by the decision that run goes by.
 */
export function teamCheck(
  state: StateView,
  checkInId: string,
  at: number,
  refusedTo: (kind: string, payload: Payload) => string | undefined,
  from?: From,
  next = false,
): TeamCheck | null | undefined {
  const routine = state.checkIn(checkInId);
  if (routine === undefined) return undefined;
  const { enabled, pausedReason, taskId } = routine;
  const held = teamHold(state, routine, at);
  if (
    (enabled ||
      (!routine.unconfirmedTeam && pausedReason !== "team" && pausedReason !== "team-lost")) &&
    !(next && held)
  )
    return null;

  const text = state.scheduledTeam(checkInId);
  const saved =
    text === undefined || text === "unconfirmed" ? undefined : (JSON.parse(text) as Destination);
  // One the engine couldn't confirm can name a chat that took the original's place.
  const task = saved !== undefined && saved[0] === taskId ? state.task(saved[0]) : undefined;
  const chat = task && {
    ...{ taskId: task.id, botId: task.botId },
    ...(task.archivedAt !== null && {
      settled: true as const,
      ...(refusedTo("task.restore", { taskId: task.id }) === undefined && {
        mayReopen: true as const,
      }),
    }),
  };

  // The engine's own decision, never committed: what a press would come to now.
  const decided = (kind: "checkin.enable" | "checkin.run") => {
    const payload = { checkInId };
    const refused = refusedTo(kind, payload);
    if (refused !== undefined) return { refused };
    const look = { ...{ id: `look:${kind}`, kind, payload, at }, ...(from && { from }) };
    return CHECKIN_DECIDERS[kind]!(state, look, randomUUID);
  };
  const review =
    text === "unconfirmed" && !refusedTo("checkin.confirmTeam", { checkInId })
      ? teamConfirmation(state, routine, from, at)
      : undefined;
  return {
    ...(review && { confirmation: { proof: review.proof, chat: review.chat, lead: review.lead } }),
    hold: held?.pause ?? null,
    reason: held?.reason ?? null,
    changes: held && task && saved ? changesOf(state, task.id, saved) : [],
    chat: chat ?? null,
    resume: resumeOf(decided("checkin.enable")),
    run: runOf(decided("checkin.run")),
  };
}

function resumeOf(decision: Decision): TeamCheck["resume"] {
  if ("refused" in decision) return { refused: decision.refused };
  const { nextRunAt } = decision.events[0]!.payload.fields as { nextRunAt: number };
  return { at: nextRunAt };
}

function runOf(decision: Decision): TeamCheck["run"] {
  if ("refused" in decision)
    // At its bot's weekly limit the press asks whoever may go past it whether to.
    return decision.refusedKind === "week-limit" && decision.refusedDetail?.mayChange === true
      ? {}
      : { refused: decision.refused };
  const ran = decision.events.find(({ kind }) => kind === "checkin.ran")!.payload.run as CheckInRun;
  return ran.status === "sent" ? {} : { refused: ran.reason ?? "" };
}

// When Run now is offered where a run of a routine is told of, on the Mac and on iPhone, and the
// chat the run it started is in; and where Make routine is. No React and no DOM: the iPhone app
// imports it too.
import {
  gatewayStamp,
  listedBots,
  type ClawtrateState,
  type ConnectionState,
  type MissedRun,
  type Routine,
  type Task,
  type Transcript,
} from "@clawtrate/core";

export function canManage(connection: ConnectionState): boolean {
  return connection.status === "connected" && connection.canManage;
}

/**
 * What this computer's routines need to run, on the page and in a new one's form: an engine inside
 * this app runs them only while the app is open. Null for any other engine, and until they are read.
 */
export function localRunsLine({
  connection,
  routines,
  engineCopied,
}: Pick<ClawtrateState, "connection" | "routines" | "engineCopied">): string | null {
  if (
    engineCopied?.state !== undefined ||
    !connection.scopes.includes("owner") ||
    routines.status !== "loaded"
  )
    return null;
  const here = connection.computer ?? "this computer";
  return `Routines on ${here} run only while Clawtrate is open and ${here} is awake.`;
}

/**
 * Whether Delete goes at once, said with Undo: only on an engine that said, as it welcomed this
 * connection, that it keeps a deleted routine to put back. Anywhere else Delete asks first.
 */
export function deletesAtOnce(connection: Pick<ConnectionState, "routineRestore">): boolean {
  return connection.routineRestore === true;
}

export function skipCommand({ connection, routines: store }: ClawtrateState, row: Routine) {
  const skip = row.skipAction === "skip";
  const slot = skip ? row.nextRunAt : row.skipAt;
  if (
    !canManage(connection) ||
    connection.gatewayId === null ||
    !connection.routineSkip ||
    store.status !== "loaded" ||
    store.listedOn !== connection.hello ||
    !row.skipAction ||
    (skip && !row.enabled) ||
    slot == null ||
    row.purpose === "brief" ||
    (row.schedule.kind !== "every" && row.schedule.kind !== "cron")
  )
    return null;
  return {
    type: "setRoutineSkip" as const,
    id: row.id,
    slot,
    skip,
    ifChange: row.change ?? null,
    listedOn: store.listedOn,
    stamp: gatewayStamp(connection),
  };
}

export const skipLabel = (skip: boolean) => (skip ? "Skip next run" : "Undo skip");

/**
 * The bot whose routines Make routine starts in this chat (#5961): its own bot, listed, for someone
 * who may make routines. Null in a bot team's chat, whose messages a routine of one bot would lose.
 */
export const routineBotOf = (state: ClawtrateState, task: Task): string | null =>
  canManage(state.connection) &&
  !task.teamChat &&
  listedBots(state).some((bot) => bot.id === task.botId)
    ? task.botId
    : null;

/** Whether its runs go to a bot team's chat, where the engine lets a routine keep no files. */
export const inTeamChat = (state: ClawtrateState, routine: Routine): boolean =>
  state.tasksByBot[routine.botId]?.some(
    (task) => task.key === routine.sharedSessionKey && task.teamChat !== undefined,
  ) === true;

export const running = (routine: Routine) =>
  routine.runningAt !== null || routine.lastTurn === "running";

/** The routine `routineId`, when it is there, may be run from here, and doesn't run now. */
export function runnable(
  routineId: string,
  routines: readonly Routine[],
  connection: ConnectionState,
): Routine | null {
  const routine = routines.find((each) => each.id === routineId);
  if (!routine || routine.cantReword || !canManage(connection)) return null;
  return running(routine) ? null : routine;
}

/** The routine a failed run that began at `at` offers to run: until it has run since. */
export function failedRunOffer(
  routineId: string,
  at: number,
  routines: readonly Routine[],
  connection: ConnectionState,
): Routine | null {
  const routine = runnable(routineId, routines, connection);
  // A run skipped since did nothing the failed one was for.
  const ranSince = routine?.lastStatus !== "skipped" && (routine?.lastRunAt ?? 0) > at;
  return ranSince ? null : routine;
}

/** The skips a routine's Run now makes up for. Not one at a limit after it ran. */
const MADE_UP: ReadonlySet<Routine["lastSkip"]> = new Set(["missed", "away", "plan-out"]);

/**
 * The routine, when its last run didn't happen and it may be run from here now: what its line in
 * the chat and its row in Routines offer.
 */
export function missedOffer(
  routineId: string,
  routines: readonly Routine[],
  connection: ConnectionState,
): Routine | null {
  const routine = runnable(routineId, routines, connection);
  return routine?.lastStatus === "skipped" && MADE_UP.has(routine.lastSkip) ? routine : null;
}

/**
 * Until when the engine skips the routines of `botId` for a used-up plan: a run would only fail, and
 * the reset brings Run now. The plan of a bot that works on another computer is that computer's.
 */
export function planOutUntil(
  botId: string | undefined,
  { accounts, bots }: Pick<ClawtrateState, "accounts" | "bots">,
): number | null {
  if (bots.find((each) => each.id === botId)?.worksOn !== undefined) return null;
  const binding = accounts.bindings.find((each) => each.botId === botId);
  const out = accounts.accounts.find((each) => each.id === binding?.account)?.out;
  return out?.skips ? out.until : null;
}

/** The routine `line` offers to run, or null: gone, another person's, run since, or a later line. */
export function runsMissed(
  line: MissedRun,
  { taskKey, items }: { taskKey: string; items: Transcript["items"] },
  routines: readonly Routine[],
  /** Its bot's chats. */
  tasks: readonly Task[],
  connection: ConnectionState,
): Routine | null {
  const routine = missedOffer(line.routineId, routines, connection);
  // Its last run is still one of those, of either kind: a run skipped for a used-up plan after a
  // missed one leaves no line of its own.
  if (!routine || (line.kind === "routine-away") !== (routine.lastSkip === "away")) return null;
  const newest = items.findLast((item) => item.missedRun?.routineId === line.routineId);
  if (newest?.missedRun !== line) return null;
  // A chat one of its later runs made holds the later line, if that was missed too.
  const later = tasks.some(
    ({ key, routine: made }) =>
      key !== taskKey && made?.id === line.routineId && made.at > (line.dueAt ?? 0),
  );
  return later ? null : routine;
}

/** The chat of a run Run now started: the routine's own, or one of its bot's `chats` not there before. */
export function startedChat(
  routine: Routine,
  chats: readonly Task[],
  before: ReadonlySet<string>,
): string | undefined {
  return (
    routine.sharedSessionKey ??
    chats.find((each) => each.routine?.id === routine.id && !before.has(each.key))?.key
  );
}

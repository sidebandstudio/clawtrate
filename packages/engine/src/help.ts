// Get help on the engine (#1649): what the engine already knows of why a bot may not answer, as
// facts a client puts into words. Read from the record and the last look at each agent program:
// nothing is signed in or asked, and nothing inside a program's home is opened. Only Check again
// (`fresh`) starts anything: the same look at the program `agents.look` makes, or, for a bot on
// another computer, the look at its sign-ins a move asks of it.
import type { AgentWork } from "./agents/setup.ts";
import type { EngineRecord } from "./record.ts";
import { freeBytes, roomFor, type FreeBytes } from "./record-copy.ts";
import type { AgentState, BotAgent, HelpAnswer, Payload, ShellAgent } from "./wire/frames.ts";

type Programs = Pick<AgentWork, "list" | "signInOf" | "asksToInstall" | "isInstalling">;
/** `agents.look`, as the server's calls have it. */
type Look = (
  payload: Payload,
  signal: AbortSignal,
) => { value: unknown } | { refused: string } | Promise<{ value: unknown } | { refused: string }>;
/**
 * The other computer a bot works on, as `bot.relocate` finds it, with what it last said of the
 * sign-in there of `agent`; undefined where not told.
 */
export type HelpThere = (
  worksOn: string,
  agent: BotAgent,
) => NonNullable<NonNullable<HelpAnswer["bot"]>["computer"]> | undefined;
/** Asks the computer a bot works on to look at its sign-ins again: true once it said them. */
type LookThere = (worksOn: string) => Promise<boolean>;

/**
 * Below it the engine's computer is almost out of space: a bot's files, a record copy before an
 * update, or a program's own update may not fit. So is one where a copy of the record wouldn't.
 */
export const LOW_SPACE_BYTES = 1024 ** 3;

/** Whether the volume of the engine's `home` is almost out of space; undefined where unreadable. */
export function lowOnSpace(home: string, free: FreeBytes = freeBytes): boolean | undefined {
  try {
    const room = roomFor(home, free);
    return room.free < Math.max(LOW_SPACE_BYTES, room.needed);
  } catch {
    return undefined;
  }
}

/** A program's look that didn't finish, by its row where there is one: said as not known. */
type Unfinished = (row: ShellAgent | undefined) => boolean;
const FINISHED: Unfinished = () => false;

/** What `fresh` looks at for an answer: a subscription here, every program, another computer. */
type LookAt = { here: Payload } | { there: string } | null;

/** The answer, and what `fresh` looks at for it. */
function facts(
  record: EngineRecord,
  programs: Programs | undefined,
  payload: Payload,
  now: number,
  there: HelpThere | undefined,
  unfinished: Unfinished,
): { value: HelpAnswer; look: LookAt } | { refused: string } {
  const { botId, turnId } = payload;
  if (botId !== undefined && typeof botId !== "string") return { refused: "Bad read." };
  if (turnId !== undefined && (typeof turnId !== "string" || botId === undefined))
    return { refused: "Bad read." };
  const shell = record.shell(now);
  const rows = programs?.list() ?? [];
  const program = (agent: BotAgent, state?: AgentState) => {
    const row = rows.find((each) => each.agent === agent);
    // No row: this engine doesn't look at programs, so whether it is there is not known.
    const found = unfinished(row) ? "unknown" : (state ?? row?.state ?? "unknown");
    // An app offers Install for a program that isn't there or doesn't start. On Windows, where an
    // install asks first, that isn't said while an installer may still run.
    const mayCome =
      (found === "not-found" || row?.doesntStart === true) &&
      programs?.asksToInstall === true &&
      programs.isInstalling(agent);
    const stands = mayCome ? "looking" : found;
    return {
      agent,
      state: stands,
      ...(stands === "not-found" && row?.launcherRefused && { launcherRefused: true as const }),
      ...(row?.doesntStart && !mayCome && { doesntStart: true as const }),
      ...(row?.version === undefined ? {} : { version: row.version }),
      signInCommand: row?.signInCommand ?? null,
    };
  };
  if (botId === undefined) {
    return { value: { agents: rows.map((row) => program(row.agent)) }, look: { here: {} } };
  }
  const bot = shell.bots.find((each) => each.id === botId);
  if (bot === undefined) return { refused: "That bot is not on this engine." };
  const subscription = shell.subscriptions.find((each) => each.id === bot.subscription);
  const signIn = subscription && programs?.signInOf(subscription);
  const turn =
    turnId === undefined
      ? undefined
      : record.view((state) => {
          const found = state.turn(turnId);
          return found && state.task(found.taskId)?.botId === botId ? found : undefined;
        });
  if (turnId !== undefined && turn === undefined) return { refused: "That run is not this bot's." };
  const ranOn = turn?.worksOn === undefined ? undefined : there?.(turn.worksOn, bot.agent)?.name;
  // A bot on another computer runs that computer's program and sign-in, never this one's.
  const told = bot.worksOn === undefined ? undefined : there?.(bot.worksOn, bot.agent);
  // A look there that didn't finish leaves what it said before: not known.
  const computer =
    told?.program !== undefined && unfinished(undefined)
      ? { ...told, program: "unknown" as const }
      : told;
  return {
    value: {
      agents: [
        bot.worksOn !== undefined
          ? { agent: bot.agent, state: "unknown", signInCommand: null }
          : {
              ...program(bot.agent, signIn?.state),
              // A named subscription signs in on its own folder: the agent's own command is not its.
              ...(subscription?.isDefault === false && { signInCommand: null }),
            },
      ],
      bot: {
        id: bot.id,
        folderMissing: bot.missingFolder !== undefined,
        subscription:
          subscription === undefined
            ? null
            : {
                id: subscription.id,
                name: subscription.name,
                homeChanged: subscription.homeChanged,
                out: subscription.out,
              },
        ...(computer && { computer }),
        ...(bot.worksOn !== undefined && { elsewhere: true as const }),
      },
      ...(turn && {
        turn: {
          id: turn.id,
          status: turn.status,
          failureKind: turn.failureKind,
          resetsAt: turn.resetsAt,
          // Where it ran, which its bot may have left since; named to who is told of that computer.
          elsewhere: turn.worksOn !== undefined,
          ...(ranOn !== undefined && { computer: ranOn }),
        },
      }),
    },
    // Its own computer for a bot elsewhere; nothing for one whose subscription is gone or moved.
    look:
      bot.worksOn !== undefined
        ? told === undefined
          ? null
          : { there: bot.worksOn }
        : subscription !== undefined && !subscription.homeChanged
          ? { here: { subscription: subscription.id } }
          : null,
  };
}

/** What `help.check` is answered with besides the record: each from the server. */
export interface HelpSources {
  /** `agents.look`, for Check again here. */
  look: Look | undefined;
  /** For a connection with `manage` alone: the computer a bot works on, and a look there. */
  there?: HelpThere;
  lookThere?: LookThere;
  /** Whether the engine's computer is almost out of space; undefined where it can't tell. */
  lowOnSpace?: () => boolean | undefined;
  signal: AbortSignal;
}

/**
 * `help.check`: with `fresh` (Check again), first a new look at the program asked about, or every
 * program, through `agents.look`, which shares a look under way and gives up after its deadline,
 * or, for a bot on another computer, that computer's look at its sign-ins; then the answer, a look
 * that didn't finish being said as not known. Without it, at once.
 */
export async function readHelp(
  record: EngineRecord,
  programs: Programs | undefined,
  payload: Payload,
  now: () => number,
  sources: HelpSources,
): Promise<{ value: HelpAnswer } | { refused: string }> {
  const { look, there, lookThere, signal } = sources;
  const answered = (value: HelpAnswer): { value: HelpAnswer } => {
    const low = sources.lowOnSpace?.();
    return { value: low === undefined ? value : { ...value, lowOnSpace: low } };
  };
  const first = facts(record, programs, payload, now(), there, FINISHED);
  if ("refused" in first) return first;
  const at = payload.fresh === true ? first.look : null;
  if (at === null) return answered(first.value);
  let unfinished: Unfinished;
  if ("there" in at) {
    const said = (await lookThere?.(at.there).catch(() => false)) ?? false;
    unfinished = () => !said;
  } else {
    if (look === undefined) return answered(first.value);
    const asked = { ...at.here, fresh: true };
    const looked = await Promise.resolve()
      .then(() => look(asked, signal))
      .catch(() => undefined);
    // A look that didn't finish answers the state an earlier one gave, with why (`checkFailed`):
    // a subscription's in its answer, every program's each on its row.
    unfinished =
      looked === undefined || "refused" in looked
        ? () => true
        : at.here.subscription === undefined
          ? (row) => row?.checkFailed !== undefined
          : () => (looked.value as { checkFailed?: unknown }).checkFailed !== undefined;
  }
  const read = facts(record, programs, payload, now(), there, unfinished);
  return "refused" in read ? read : answered(read.value);
}

// Get help on the engine (#1649): what the engine already knows of why a bot may not answer, as
// facts a client puts into words. Read from the record and the last look at each agent program:
// nothing is signed in or asked, and nothing inside a program's home is opened. Only Check again
// (`fresh`) starts anything: the same look at the program `agents.look` makes.
import type { AgentWork } from "./agents/setup.ts";
import type { EngineRecord } from "./record.ts";
import type { AgentState, BotAgent, HelpAnswer, Payload, ShellAgent } from "./wire/frames.ts";

type Programs = Pick<AgentWork, "list" | "signInOf">;
/** `agents.look`, as the server's calls have it. */
type Look = (
  payload: Payload,
  signal: AbortSignal,
) => { value: unknown } | { refused: string } | Promise<{ value: unknown } | { refused: string }>;
/** The other computer a bot works on, as `bot.relocate` finds it; undefined where not told. */
export type HelpThere = (worksOn: string) => { name: string; connected: boolean } | undefined;

/** A program's look that didn't finish, by its row where there is one: said as not known. */
type Unfinished = (row: ShellAgent | undefined) => boolean;
const FINISHED: Unfinished = () => false;

/** The answer, and what `fresh` looks at for it: a subscription, every program, or nothing. */
function facts(
  record: EngineRecord,
  programs: Programs | undefined,
  payload: Payload,
  now: number,
  there: HelpThere | undefined,
  unfinished: Unfinished,
): { value: HelpAnswer; look: Payload | null } | { refused: string } {
  const { botId, turnId } = payload;
  if (botId !== undefined && typeof botId !== "string") return { refused: "Bad read." };
  if (turnId !== undefined && (typeof turnId !== "string" || botId === undefined))
    return { refused: "Bad read." };
  const shell = record.shell(now);
  const rows = programs?.list() ?? [];
  const program = (agent: BotAgent, state?: AgentState) => {
    const row = rows.find((each) => each.agent === agent);
    return {
      agent,
      // No row: this engine doesn't look at programs, so whether it is there is not known.
      state: unfinished(row) ? "unknown" : (state ?? row?.state ?? "unknown"),
      ...(row?.version === undefined ? {} : { version: row.version }),
      signInCommand: row?.signInCommand ?? null,
    };
  };
  if (botId === undefined) {
    return { value: { agents: rows.map((row) => program(row.agent)) }, look: {} };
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
  // A bot on another computer runs that computer's program and sign-in, never this one's.
  const computer = bot.worksOn === undefined ? undefined : there?.(bot.worksOn);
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
      },
      ...(turn && {
        turn: {
          id: turn.id,
          status: turn.status,
          failureKind: turn.failureKind,
          resetsAt: turn.resetsAt,
        },
      }),
    },
    // Nothing to look at for a bot elsewhere, or one whose subscription is gone or moved.
    look:
      bot.worksOn === undefined && subscription !== undefined && !subscription.homeChanged
        ? { subscription: subscription.id }
        : null,
  };
}

/**
 * `help.check`: with `fresh` (Check again), first a new look at the program asked about, or every
 * program, through `agents.look`, which shares a look under way and gives up after its deadline;
 * then the answer, a look that didn't finish being said as not known. Without it, at once.
 */
export async function readHelp(
  record: EngineRecord,
  programs: Programs | undefined,
  payload: Payload,
  now: () => number,
  { look, signal, there }: { look: Look | undefined; signal: AbortSignal; there?: HelpThere },
): Promise<{ value: HelpAnswer } | { refused: string }> {
  const first = facts(record, programs, payload, now(), there, FINISHED);
  if ("refused" in first) return first;
  if (payload.fresh !== true || look === undefined || first.look === null)
    return { value: first.value };
  const asked = { ...first.look, fresh: true };
  const looked = await Promise.resolve()
    .then(() => look(asked, signal))
    .catch(() => undefined);
  // A look that didn't finish answers the state an earlier one gave, with why (`checkFailed`):
  // a subscription's in its answer, every program's each on its row.
  const unfinished: Unfinished =
    looked === undefined || "refused" in looked
      ? () => true
      : first.look.subscription === undefined
        ? (row) => row?.checkFailed !== undefined
        : () => (looked.value as { checkFailed?: unknown }).checkFailed !== undefined;
  const read = facts(record, programs, payload, now(), there, unfinished);
  return "refused" in read ? read : { value: read.value };
}

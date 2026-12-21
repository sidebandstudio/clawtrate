// Get help on the engine (#1649): what the engine already knows of why a bot may not answer, as
// facts a client puts into words. Read from the record and the last look at each agent program:
// nothing is started, signed in or asked, and nothing inside a program's home is opened.
import type { AgentWork } from "./agents/setup.ts";
import type { EngineRecord } from "./record.ts";
import type { AgentState, BotAgent, HelpAnswer, Payload } from "./wire/frames.ts";

export function readHelp(
  record: EngineRecord,
  programs: Pick<AgentWork, "list" | "signInOf"> | undefined,
  payload: Payload,
  now: number,
): { value: HelpAnswer } | { refused: string } {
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
      state: state ?? row?.state ?? "unknown",
      ...(row?.version === undefined ? {} : { version: row.version }),
      signInCommand: row?.signInCommand ?? null,
    };
  };
  if (botId === undefined) {
    return { value: { agents: rows.map((row) => program(row.agent)) } };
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
  return {
    value: {
      // A named subscription signs in on its own folder: the agent's own command is not its.
      agents: [
        {
          ...program(bot.agent, signIn?.state),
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
  };
}

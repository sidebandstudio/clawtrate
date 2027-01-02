// A new bot as a bot suggests it (`bot.make` in a chat whose words don't go into one): a line in the
// chat that the app draws as a card. Only a person's `bot.create` makes the bot, in New bot, where
// they change what they like. It names the card it was opened from, and its receipt goes on the
// card's line in the same write, so one suggestion makes one bot.
import { BOT_PROPOSAL_ANSWERED, BOT_PROPOSAL_EARLIER, BOT_PROPOSAL_GONE } from "@clawtrate/core";
import type { Bot } from "./bot.ts";
import type { NewEvent, Payload, StateView, Task, Turn } from "../types.ts";
import type { TaskLine } from "../wire/frames.ts";
import { isNewest, proposalIn } from "./team-proposal.ts";

type Proposed = Extract<TaskLine, { kind: "bot-proposed" }>;

/** The suggestion's line, after the task's last message. */
export function botProposed(
  state: StateView,
  task: Task,
  { name, job }: { name: string; job: string },
  newId: () => string,
): NewEvent {
  const line: Proposed = {
    ...{ kind: "bot-proposed", botId: task.botId, proposalId: newId(), name, job },
    receipt: null,
  };
  const text = `Suggested a new bot: ${name}. It isn't made yet. You can make it in New bot.`;
  const ordinal = (state.messages(task.id).at(-1)?.ordinal ?? 0) + 1;
  const payload = { messageId: newId(), role: "system", text, status: "whole", ordinal, line };
  return { kind: "message.sent", taskId: task.id, payload };
}

/** The bot suggested in the turn, or in one it tries again, as its card's line is now. */
export function suggestedIn(state: StateView, turn: Turn): Proposed | undefined {
  const before = turn.retryOf === undefined ? undefined : state.turn(turn.retryOf);
  const earlier = before && suggestedIn(state, before);
  if (earlier !== undefined) return earlier;
  const { startedAt, endedAt } = turn;
  for (const { line, createdAt } of state.messages(turn.taskId))
    if (
      line?.kind === "bot-proposed" &&
      startedAt !== null &&
      createdAt >= startedAt &&
      (endedAt === null || createdAt <= endedAt)
    )
      return line;
  return undefined;
}

/** Why a `bot.create` can't answer the suggestion it names; undefined when it can, or names none. */
export function botProposalUnfit(state: StateView, payload: Payload): string | undefined {
  if (!("proposal" in payload)) return undefined;
  const found = proposalIn(state, payload, "bot-proposed");
  if (found === undefined) return BOT_PROPOSAL_GONE;
  if (found.line.receipt !== null && !found.line.receipt.failed) return BOT_PROPOSAL_ANSWERED;
  return isNewest(state, found.message) ? undefined : BOT_PROPOSAL_EARLIER;
}

/** What making `bot` from a suggestion (`botProposalUnfit` found nothing) writes on its line. */
export function botProposalReceipt(state: StateView, payload: Payload, bot: Bot): NewEvent[] {
  const found = proposalIn(state, payload, "bot-proposed");
  if (found === undefined) return [];
  const { id: botId, name, createdAt } = bot;
  const receipt: Proposed["receipt"] = { botId, name, createdAt };
  return [
    {
      kind: "bot.proposal.receipt",
      taskId: found.message.taskId,
      payload: { messageId: found.message.id, proposalId: found.line.proposalId, receipt },
    },
  ];
}

/**
 * Whether the folder of the bot a person made from a suggestion is there (`made`), on its card: while
 * it isn't, the card can be used again.
 */
export function botProposalSettled(
  state: StateView,
  bot: Pick<Bot, "id" | "createdAt">,
  made: boolean,
): NewEvent[] {
  const card = state.suggestionOf(bot);
  if (card === undefined || (card.receipt.failed === true) !== made) return [];
  const { taskId, messageId, proposalId } = card;
  const { failed: _, ...bare } = card.receipt;
  const receipt: Proposed["receipt"] = made ? bare : { ...bare, failed: true };
  return [{ kind: "bot.proposal.receipt", taskId, payload: { messageId, proposalId, receipt } }];
}

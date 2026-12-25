// A new bot as a bot suggests it (`bot.make` in a chat whose words don't go into one): a line in the
// chat that the app draws as a card. Only a person's `bot.create` makes the bot, in New bot, where
// they change what they like. It names the card it was opened from, and its receipt goes on the
// card's line in the same write, so one suggestion makes one bot.
import type { Bot } from "./bot.ts";
import type { NewEvent, Payload, StateView, Task, Turn } from "../types.ts";
import type { TaskLine } from "../wire/frames.ts";
import { isNewest, proposalIn } from "./team-proposal.ts";

type Proposed = Extract<TaskLine, { kind: "bot-proposed" }>;

/** The `proposal` of a `bot.create` names no card in the record, as when its chat was deleted. */
export const BOT_PROPOSAL_GONE = "That suggestion is no longer there.";
export const BOT_PROPOSAL_ANSWERED = "That suggestion was used already.";
/** A later suggestion in the chat took its place. */
export const BOT_PROPOSAL_EARLIER = "There is a newer suggestion in that chat. Use that one.";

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

/** Whether a bot was suggested in the task since the message the turn answers. */
export function suggestedIn(state: StateView, turn: Turn): boolean {
  const from = state.message(turn.messageId)?.ordinal ?? 0;
  return state
    .messages(turn.taskId)
    .some((each) => each.line?.kind === "bot-proposed" && each.ordinal > from);
}

/** Why a `bot.create` can't answer the suggestion it names; undefined when it can, or names none. */
export function botProposalUnfit(state: StateView, payload: Payload): string | undefined {
  if (!("proposal" in payload)) return undefined;
  const found = proposalIn(state, payload, "bot-proposed");
  if (found === undefined) return BOT_PROPOSAL_GONE;
  if (found.line.receipt !== null) return BOT_PROPOSAL_ANSWERED;
  return isNewest(state, found.message) ? undefined : BOT_PROPOSAL_EARLIER;
}

/** What making `bot` from a suggestion (`botProposalUnfit` found nothing) writes on its line. */
export function botProposalReceipt(state: StateView, payload: Payload, bot: Bot): NewEvent[] {
  const found = proposalIn(state, payload, "bot-proposed");
  if (found === undefined) return [];
  const receipt: Proposed["receipt"] = { botId: bot.id, name: bot.name };
  return [
    {
      kind: "bot.proposal.receipt",
      taskId: found.message.taskId,
      payload: { messageId: found.message.id, proposalId: found.line.proposalId, receipt },
    },
  ];
}

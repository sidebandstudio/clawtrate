// A bot team as a bot proposes it (`propose_bot_team`, #4322): a line in the chat that the app draws
// as a card. Only a person's save makes or changes a team. That save names the card it was reviewed
// on, and its receipt goes on the card's line in the same write, so one proposal is saved once.
import { keptFromBot } from "../connections/google-models.ts";
import type { NewEvent, Payload, StateView, Task } from "../types.ts";
import type { BotTeamReceipt, ProposedBotTeam, TaskLine } from "../wire/frames.ts";
import type { BotTeamSettings, KeptBotTeam } from "./teams.ts";

type Proposed = Extract<TaskLine, { kind: "bot-team-proposed" }>;

/** The save's `proposal` names no card this write can answer. */
export const BOT_TEAM_PROPOSAL_REFUSED =
  "Nothing changed. That proposal isn't one for this bot team.";
export const BOT_TEAM_PROPOSAL_ANSWERED = "Nothing changed. That proposal was saved already.";
/** A later proposal in the chat took its place, so two cards never each make a team. */
export const BOT_TEAM_PROPOSAL_EARLIER =
  "Nothing changed. There is a newer proposal in that chat. Review that one.";
export const BOT_TEAM_PROPOSAL_OLD =
  "This team changed since the change was proposed. Ask for a new proposal.";
export const botTeamProposalLost = (bot: string): string =>
  `${bot} was removed since this was proposed. Ask for a new proposal.`;

const names = (all: readonly string[]): string =>
  all.length < 2 ? all.join("") : `${all.slice(0, -1).join(", ")} and ${all.at(-1)}`;

/** The name of a bot that what was written in the chat `taskId` is kept from; undefined for none. */
export function keptFromMember(
  state: StateView,
  taskId: string,
  members: readonly { botId: string }[],
): string | undefined {
  const kept = members.find(({ botId }) => keptFromBot(state, taskId, botId));
  return kept && state.bot(kept.botId)?.name;
}

/** The proposal's line, after the task's last message. */
export function botTeamProposed(
  state: StateView,
  task: Task,
  settings: BotTeamSettings,
  before: KeptBotTeam | undefined,
  newId: () => string,
): NewEvent {
  const { name, goal, example, members } = settings;
  const team: ProposedBotTeam = {
    ...{ name, goal, example },
    leadBotId: settings.leadBotId!,
    members: members.map(({ botId, role }) => ({ botId, name: state.bot(botId)!.name, role })),
  };
  const line: Proposed = {
    kind: "bot-team-proposed",
    botId: task.botId,
    proposalId: newId(),
    teamId: before?.id ?? null,
    revision: before?.revision ?? null,
    team,
    receipt: null,
  };
  const lead = team.members.find(({ botId }) => botId === team.leadBotId)!;
  const others = team.members.filter((member) => member !== lead).map((member) => member.name);
  const text =
    `${before === undefined ? "Proposed a bot team" : "Proposed a change to a bot team"}: ` +
    `${name}. ${lead.name} leads ${names(others)}. Nothing changes until a person saves it.`;
  const ordinal = (state.messages(task.id).at(-1)?.ordinal ?? 0) + 1;
  const payload = { messageId: newId(), role: "system", text, status: "whole", ordinal, line };
  return { kind: "message.sent", taskId: task.id, payload };
}

/** The proposal a save names, `{ messageId, proposalId }`, with the task its line is in. */
function proposalIn(state: StateView, payload: Payload) {
  const named = payload.proposal;
  if (typeof named !== "object" || named === null) return undefined;
  const { messageId, proposalId } = named as Payload;
  const message = typeof messageId === "string" ? state.message(messageId) : undefined;
  const line = message?.line;
  if (message === undefined || line?.kind !== "bot-team-proposed") return undefined;
  return line.proposalId === proposalId ? { message, line } : undefined;
}

/**
 * Why a save can't answer the proposal it names; undefined when it can, or names none. Refused for
 * one answered already, one a later proposal in its chat took the place of, and one that no longer
 * fits: `before`, the team it changes, changed since, a bot it would bring in was removed, or its
 * chat is kept from one of them now (`keptFromBot`), which a new proposal says.
 */
export function proposalUnfit(
  state: StateView,
  payload: Payload,
  before?: KeptBotTeam,
): string | undefined {
  if (!("proposal" in payload)) return undefined;
  const found = proposalIn(state, payload);
  if (found === undefined || found.line.teamId !== (before?.id ?? null)) {
    return BOT_TEAM_PROPOSAL_REFUSED;
  }
  const { message, line } = found;
  if (line.receipt !== null) return BOT_TEAM_PROPOSAL_ANSWERED;
  const newest = state
    .messages(message.taskId)
    .findLast((each) => each.line?.kind === "bot-team-proposed");
  if (newest?.id !== message.id) return BOT_TEAM_PROPOSAL_EARLIER;
  if (line.revision !== (before?.revision ?? null)) return BOT_TEAM_PROPOSAL_OLD;
  // A bot the person took out no longer counts. A save that names no members leaves them as they are.
  const saved = Array.isArray(payload.members)
    ? (payload.members as (Payload | null)[])
    : undefined;
  const members = saved?.flatMap((member) =>
    typeof member?.botId === "string" && state.bot(member.botId) ? [{ botId: member.botId }] : [],
  );
  const told = members ?? before?.members ?? line.team.members;
  const lost = line.team.members.find(({ botId }) => {
    if (saved !== undefined && !saved.some((member) => member?.botId === botId)) return false;
    const bot = state.bot(botId);
    const kept = before?.members.some((member) => member.botId === botId) === true;
    return !kept && (bot === undefined || bot.status === "removed");
  });
  if (lost) return botTeamProposalLost(state.bot(lost.botId)?.name ?? lost.name);
  return keptFromMember(state, message.taskId, told) && BOT_TEAM_PROPOSAL_OLD;
}

/** What a save that answers a proposal (`proposalUnfit` found none) writes on its line. */
export function botTeamReceipt(
  state: StateView,
  payload: Payload,
  saved: { did: BotTeamReceipt["did"]; team: { id: string; name: string } },
): NewEvent[] {
  const found = proposalIn(state, payload);
  if (found === undefined) return [];
  const { message, line } = found;
  const receipt: BotTeamReceipt = {
    did: saved.did,
    teamId: saved.team.id,
    name: saved.team.name,
  };
  const { proposalId } = line;
  return [
    {
      kind: "botTeam.proposal.receipt",
      taskId: message.taskId,
      payload: { messageId: message.id, proposalId, receipt },
    },
  ];
}

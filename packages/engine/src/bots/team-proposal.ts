// A bot team as a bot proposes it (`propose_bot_team`, #4322): a line in the chat that the app draws
// as a card. Only a person's save makes or changes a team. That save names the card it was reviewed
// on, and its receipt goes on the card's line in the same write, so one proposal is saved once.
import type { Message, NewEvent, Payload, Projector, StateView, Task } from "../types.ts";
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

/**
 * The proposal of the kind that a command names, `{ messageId, proposalId }`, with the task its line
 * is in.
 */
export function proposalIn<K extends "bot-team-proposed" | "bot-proposed">(
  state: StateView,
  payload: Payload,
  kind: K,
) {
  const named = payload.proposal;
  if (typeof named !== "object" || named === null) return undefined;
  const { messageId, proposalId } = named as Payload;
  const message = typeof messageId === "string" ? state.message(messageId) : undefined;
  const line = message?.line;
  if (message === undefined || line?.kind !== kind) return undefined;
  if (!("proposalId" in line) || line.proposalId !== proposalId) return undefined;
  return { message, line: line as Extract<TaskLine, { kind: K }> };
}

/** Whether no later proposal of its kind in the chat took this one's place. */
export const isNewest = (state: StateView, { id, taskId, line }: Message): boolean =>
  state.messages(taskId).findLast((each) => each.line?.kind === line?.kind)?.id === id;

/**
 * A receipt on its proposal's line. The command that writes it refuses a proposal that has one; a
 * bot that couldn't be made takes its own back (`botProposalReopened`).
 */
export const receiptProjector: Projector = (db, event) => {
  db.prepare(
    "UPDATE messages SET line_json = json_set(line_json, '$.receipt', json(?)) WHERE id = ?",
  ).run(JSON.stringify(event.payload.receipt), String(event.payload.messageId));
  db.prepare("UPDATE tasks SET updated_at = ?, last_sequence = ? WHERE id = ?").run(
    event.occurredAt,
    event.sequence,
    event.taskId,
  );
};

/**
 * Why a save can't answer the proposal it names; undefined when it can, or names none. Refused for
 * one answered already, one a later proposal in its chat took the place of, and one that no longer
 * fits: `before`, the team it changes, changed since, or a bot it would bring in was removed.
 */
export function proposalUnfit(
  state: StateView,
  payload: Payload,
  before?: KeptBotTeam,
): string | undefined {
  if (!("proposal" in payload)) return undefined;
  const found = proposalIn(state, payload, "bot-team-proposed");
  if (found === undefined || found.line.teamId !== (before?.id ?? null)) {
    return BOT_TEAM_PROPOSAL_REFUSED;
  }
  const { message, line } = found;
  if (line.receipt !== null) return BOT_TEAM_PROPOSAL_ANSWERED;
  if (!isNewest(state, message)) return BOT_TEAM_PROPOSAL_EARLIER;
  if (line.revision !== (before?.revision ?? null)) return BOT_TEAM_PROPOSAL_OLD;
  // A bot the person took out no longer counts. A save that names no members leaves them as they are.
  const saved = Array.isArray(payload.members)
    ? (payload.members as (Payload | null)[])
    : undefined;
  const lost = line.team.members.find(({ botId }) => {
    if (saved !== undefined && !saved.some((member) => member?.botId === botId)) return false;
    const bot = state.bot(botId);
    const kept = before?.members.some((member) => member.botId === botId) === true;
    return !kept && (bot === undefined || bot.status === "removed");
  });
  return lost && botTeamProposalLost(state.bot(lost.botId)?.name ?? lost.name);
}

/** What a save that answers a proposal (`proposalUnfit` found none) writes on its line. */
export function botTeamReceipt(
  state: StateView,
  payload: Payload,
  saved: { did: BotTeamReceipt["did"]; team: { id: string; name: string } },
): NewEvent[] {
  const found = proposalIn(state, payload, "bot-team-proposed");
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

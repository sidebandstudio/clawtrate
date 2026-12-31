import { botTeamRows, type BotTeam, type ClawtrateState, type Task } from "@clawtrate/core";
import { TEAM_CHAT_WORDS } from "../../../../packages/ui/src/team-chat/words.ts";
import { quotedAs, startsChats } from "../../../../packages/ui/src/whose.ts";
import { isUnread, type SeenMap } from "../../../../packages/ui/src/unread.ts";
import type { DraftPreview } from "../drafts.ts";

export function teamSource(tasks: readonly Task[], task: Task) {
  return task.askedFromChat
    ? tasks.find((other) => other.key === task.askedFromChat && other.teamChat)
    : undefined;
}

export function teamTitle(teams: readonly BotTeam[] | undefined, task: Task) {
  const team = task.teamChat && teams?.find((each) => each.id === task.teamChat!.teamId);
  return team && team.name !== task.title
    ? [team.name, task.title].filter(Boolean).join(" · ")
    : task.title;
}

export function teamPreview(state: ClawtrateState, task: Task) {
  const by = task.teamPreviewBy;
  if (!by || !task.preview) return task.preview ?? "";
  const who =
    "botId" in by
      ? (state.bots.find((bot) => bot.id === by.botId)?.name ?? "A removed bot")
      : "routine" in by
        ? "Routine"
        : quotedAs({ from: by.from });
  return `${who}: ${task.preview}`;
}

export function homeTeams(
  state: ClawtrateState,
  marks: SeenMap,
  drafts: ReadonlyMap<string, DraftPreview>,
) {
  return (state.botTeams ?? []).map((team) => {
    const bots = botTeamRows(team, state.bots).flatMap((row) => row.bot ?? []);
    const lead = bots.find((bot) => bot.id === team.leadBotId);
    const task =
      lead &&
      state.tasksByBot[lead.id]?.find(
        (task) => task.key === team.chatKey && task.teamChat?.teamId === team.id,
      );
    const draft = task && drafts.get(task.key);
    const start =
      !!lead &&
      startsChats(state.connection, lead) &&
      state.connection.canOperate &&
      state.connection.status === "connected" &&
      !state.connection.saved;
    const preview = draft
      ? `Draft ${draft.text}`
      : (task && teamPreview(state, task)) ||
        (lead ? TEAM_CHAT_WORDS.leads(lead.name) : "Choose a new lead on the Mac.");
    return { team, bots, task, preview, unread: !!task && isUnread(task, marks), start };
  });
}

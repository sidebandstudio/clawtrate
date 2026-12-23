// The bot teams from the engine's shell, as Settings shows them.
import { MAX_BOT_TEAMS, type BotTeam, type BotTeamMember } from "@clawtrate/core";
import type { Shell } from "@clawtrate/engine/wire";

/**
 * The teams: undefined before an engine that keeps none, or that this client asked for none.
 */
export const botTeamsOf = (shell: Shell): BotTeam[] | undefined =>
  shell.botTeams?.slice(0, MAX_BOT_TEAMS).map((team) => ({
    id: team.id,
    name: team.name,
    goal: team.goal,
    leadBotId: team.leadBotId,
    example: team.example,
    revision: team.revision,
    chatKey: team.chatId,
    members: team.members.map(({ botId, role, removedName, unreachable }): BotTeamMember => ({
      ...{ botId, role },
      ...(removedName !== undefined && { removed: removedName }),
      ...(unreachable && { unreachable }),
    })),
  }));

// The bot teams from the engine's shell, as Settings shows them.
import {
  BOT_TEAM_MAX_BOTS,
  MAX_BOT_TEAMS,
  type BotTeam,
  type BotTeamMember,
  type TeamChat,
} from "@clawtrate/core";
import type { Shell, ShellTask } from "@clawtrate/engine/wire";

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
    // An engine from before the choice says none: its bots talk through the lead.
    route: team.route ?? "lead",
    chatKey: team.chatId,
    members: team.members.map(
      ({ botId, role, removedName, unreachable, paused }): BotTeamMember => ({
        ...{ botId, role },
        ...(removedName !== undefined && { removed: removedName }),
        ...(unreachable && { unreachable }),
        ...(paused && { paused }),
      }),
    ),
  }));

/** What the shell says of a task that is a chat of a team. */
export const teamChatOf = ({
  teamId,
  route,
  botIds,
  atWork,
}: NonNullable<ShellTask["teamChat"]>): TeamChat => ({
  teamId,
  route,
  botIds: botIds.slice(0, BOT_TEAM_MAX_BOTS),
  atWork,
});

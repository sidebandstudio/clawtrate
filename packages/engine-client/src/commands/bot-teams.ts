// The bot teams' commands, each one of the engine's own, on the connection the window drew them on.
import {
  BOT_TEAMS_FULL,
  MAX_BOT_TEAMS,
  type BotTeamPress,
  type BotTeamSettings,
  type GatewayStamp,
} from "@clawtrate/core";
import type { EngineClient } from "../client.ts";
import { NotAvailable } from "../errors.ts";
import type { Handlers } from "../session.ts";
import { heldTo } from "./bots.ts";

function keepsTeams(client: EngineClient, stamp: GatewayStamp): void {
  heldTo(client, stamp);
  if (client.state.connection.botTeams !== true) throw new NotAvailable();
}

/** One more than the app holds would be kept by the engine and shown nowhere. */
function hasRoom(client: EngineClient): void {
  if ((client.state.botTeams?.length ?? 0) >= MAX_BOT_TEAMS) throw new Error(BOT_TEAMS_FULL);
}

/** The card a save was reviewed on, for an engine that writes its receipt with the save. */
function answering(client: EngineClient, proposal: BotTeamPress | undefined) {
  if (proposal === undefined) return {};
  if (client.state.connection.botTeamProposals !== true) throw new NotAvailable();
  return { proposal };
}

const given = ({ name, goal, example, leadBotId, members }: BotTeamSettings) => ({
  name,
  goal,
  example,
  leadBotId,
  members: members.map(({ botId, role }) => ({ botId, role })),
});

export const BOT_TEAM_COMMANDS = {
  async createBotTeam({ team, proposal, stamp }, { client }) {
    keepsTeams(client, stamp);
    hasRoom(client);
    const { made } = await client.command("botTeam.create", {
      ...given(team),
      ...answering(client, proposal),
    });
    return { teamId: made[0]! };
  },
  async updateBotTeam({ teamId, revision, team, proposal, stamp }, { client }) {
    keepsTeams(client, stamp);
    await client.command("botTeam.update", {
      ...{ teamId, revision, ...given(team) },
      ...answering(client, proposal),
    });
  },
  async removeBotTeam({ teamId, stamp }, { client }) {
    keepsTeams(client, stamp);
    await client.command("botTeam.remove", { teamId });
  },
  async restoreBotTeam({ teamId, stamp }, { client }) {
    keepsTeams(client, stamp);
    hasRoom(client);
    await client.command("botTeam.restore", { teamId });
  },
  // The chat it has goes on; one is made only when none has the lead and bots it has now.
  async openBotTeamChat({ teamId, stamp }, { client }) {
    keepsTeams(client, stamp);
    const team = () => client.state.botTeams?.find((each) => each.id === teamId);
    const key = team()?.chatKey ?? (await client.command("botTeam.chat", { teamId })).made[0]!;
    // Whose task it is, as the engine lists it: another device may have changed who leads.
    const listed = Object.entries(client.state.tasksByBot).find(([, tasks]) =>
      tasks.some((task) => task.key === key),
    );
    const botId = listed?.[0] ?? team()?.leadBotId;
    if (!botId) throw new NotAvailable();
    return { key, botId };
  },
  async stopBotTeam(command, { client, mine }) {
    mine(command.key);
    await client.command("botTeam.stop", { taskId: command.key });
  },
} satisfies Handlers;

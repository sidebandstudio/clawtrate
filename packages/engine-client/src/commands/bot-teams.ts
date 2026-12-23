// The bot teams' commands, each one of the engine's own, on the connection the window drew them on.
import type { BotTeamSettings, GatewayStamp } from "@clawtrate/core";
import type { EngineClient } from "../client.ts";
import { NotAvailable } from "../errors.ts";
import type { Handlers } from "../session.ts";
import { heldTo } from "./bots.ts";

function keepsTeams(client: EngineClient, stamp: GatewayStamp): void {
  heldTo(client, stamp);
  if (client.state.connection.botTeams !== true) throw new NotAvailable();
}

const given = ({ name, goal, example, leadBotId, members }: BotTeamSettings) => ({
  name,
  goal,
  example,
  leadBotId,
  members: members.map(({ botId, role }) => ({ botId, role })),
});

export const BOT_TEAM_COMMANDS = {
  async createBotTeam({ team, stamp }, { client }) {
    keepsTeams(client, stamp);
    const { made } = await client.command("botTeam.create", given(team));
    return { teamId: made[0]! };
  },
  async updateBotTeam({ teamId, revision, team, stamp }, { client }) {
    keepsTeams(client, stamp);
    await client.command("botTeam.update", { teamId, revision, ...given(team) });
  },
  async removeBotTeam({ teamId, stamp }, { client }) {
    keepsTeams(client, stamp);
    await client.command("botTeam.remove", { teamId });
  },
  async restoreBotTeam({ teamId, stamp }, { client }) {
    keepsTeams(client, stamp);
    await client.command("botTeam.restore", { teamId });
  },
  // The chat it has goes on; one is made only when none has the lead and bots it has now.
  async openBotTeamChat({ teamId, stamp }, { client }) {
    keepsTeams(client, stamp);
    const open = client.state.botTeams?.find((team) => team.id === teamId)?.chatKey;
    if (open) return { key: open };
    const { made } = await client.command("botTeam.chat", { teamId });
    return { key: made[0]! };
  },
} satisfies Handlers;

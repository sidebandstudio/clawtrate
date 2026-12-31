// The bot teams' commands, each one of the engine's own, on the connection the window drew them on.
import {
  BOT_TEAMS_FULL,
  MAX_BOT_TEAMS,
  type BotTeamPress,
  type BotTeamSettings,
  type GatewayStamp,
  type TeamAsked,
  type TeamAskedBy,
  type TeamAskedRead,
  type TeamEntriesRead,
  type TeamEntry,
} from "@clawtrate/core";
import type {
  BotTeamAsked,
  BotTeamAskedBy,
  BotTeamAskedList,
  BotTeamEntries,
  BotTeamEntry,
} from "@clawtrate/engine/wire";
import type { EngineClient } from "../client.ts";
import { NotAvailable } from "../errors.ts";
import { approvalCard, drawnAs, questionCard } from "../fold/cards.ts";
import { runOf } from "../fold/runs.ts";
import { handedFile } from "../fold/transcript.ts";
import type { Handlers } from "../session.ts";
import { heldTo } from "./bots.ts";
import { holdShown } from "./exchange.ts";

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

/** An engine from before the choice is sent none, and never a team that asks for what it lacks. */
const routeOf = (client: EngineClient, route: BotTeamSettings["route"]) => {
  if (client.state.connection.botTeamOpen === true) return { route };
  if (route === "open") throw new NotAvailable();
  return {};
};

const askedBy = ({ at, turnId, messageId }: BotTeamAskedBy): TeamAskedBy => ({
  at,
  runId: turnId,
  messageId,
});

function entryOf(client: EngineClient, chatId: string, entry: BotTeamEntry): TeamEntry {
  const { id, at, n, botId, taskId } = entry;
  const from = { id, at, n, botId, taskKey: taskId, asked: askedBy(entry.asked) };
  if (entry.kind === "request") {
    const { request } = entry;
    return drawnAs(request) === "approval"
      ? {
          ...from,
          kind: "approval",
          card: approvalCard(
            request,
            botId,
            client.state.bots.find((bot) => bot.id === botId)?.rules,
          ),
        }
      : { ...from, kind: "question", card: questionCard(request) };
  }
  const handed = entry.files.map((file) => {
    holdShown(client, chatId, { ...file, taskId });
    return handedFile(file, at);
  });
  return {
    ...from,
    kind: "answer",
    text: client.hideOwn(entry.text),
    pictures: handed.flatMap((each) => each.pictures ?? []),
    files: handed.flatMap((each) => each.files ?? []),
    ...(entry.cut && { cut: true }),
    ...(entry.late && { late: true }),
  };
}

const askedOf = ({
  taskId,
  botId,
  asked,
  state,
  actions,
  run,
  openQuestion,
}: BotTeamAsked): TeamAsked => ({
  ...{ taskKey: taskId, botId, asked: askedBy(asked), state, actions },
  ...(openQuestion !== undefined && { openQuestion }),
  run: run && runOf(run, [], [], null),
});

const given = (
  client: EngineClient,
  { name, goal, example, leadBotId, route, members, planFirst }: BotTeamSettings,
) => {
  if (planFirst !== undefined && !client.state.connection.botTeamPlans) throw new NotAvailable();
  return {
    ...(planFirst !== undefined && { planFirst }),
    name,
    goal,
    example,
    leadBotId,
    ...routeOf(client, route),
    members: members.map(({ botId, role }) => ({ botId, role })),
  };
};

export const BOT_TEAM_COMMANDS = {
  async startBotTeamPlan({ messageId, planId, steps, stamp }, { client }) {
    keepsTeams(client, stamp);
    if (!client.state.connection.botTeamPlans) throw new NotAvailable();
    await client.command("botTeam.plan.start", {
      messageId,
      planId,
      steps: steps.map(({ id, botId }) => ({ id, botId })),
    });
  },
  async createBotTeam({ team, proposal, stamp }, { client }) {
    keepsTeams(client, stamp);
    hasRoom(client);
    const { made } = await client.command("botTeam.create", {
      ...given(client, team),
      ...answering(client, proposal),
    });
    const teamId = made[0]!;
    // The command waits for the list covering this save. A team already gone can leave it unchanged.
    return client.state.botTeams?.every((team) => team.id !== teamId)
      ? { teamId, unavailable: true as const }
      : { teamId };
  },
  async updateBotTeam({ teamId, revision, team, proposal, stamp }, { client }) {
    keepsTeams(client, stamp);
    await client.command("botTeam.update", {
      ...{ teamId, revision, ...given(client, team) },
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
  async readTeamEntries(
    { key, before, startedKey, stamp },
    { client, mine },
  ): Promise<TeamEntriesRead> {
    heldTo(client, stamp);
    const taskId = mine(key);
    if (client.state.connection.botTeamOpen !== true) return { status: "unsupported" };
    const { entries, earlier } = (await client.read("botTeam.entries", {
      taskId,
      ...(before && { before }),
      ...(startedKey !== undefined && { startedTaskId: startedKey }),
    })) as BotTeamEntries;
    return {
      status: "page",
      entries: entries.map((entry) => entryOf(client, taskId, entry)),
      earlier,
    };
  },
  async readTeamAsked({ key, stamp }, { client, mine }): Promise<TeamAskedRead> {
    heldTo(client, stamp);
    const taskId = mine(key);
    if (client.state.connection.botTeamOpen !== true) return { status: "unsupported" };
    const { asked, more } = (await client.read("botTeam.asked", { taskId })) as BotTeamAskedList;
    return { status: "read", asked: asked.map(askedOf), ...(more && { more }) };
  },
} satisfies Handlers;

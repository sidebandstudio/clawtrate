// A routine for a bot team's own chat (#6499), made in the routine form. It belongs to the very chat
// it was opened in: never to one of the same name, nor to the team's newest.
import type {
  BotTeam,
  ClawtrateBridge,
  ClawtrateState,
  GatewayStamp,
  NewRoutine,
  RoutineTeamChange,
  RoutineWrite,
} from "@clawtrate/core";
import { isTeams } from "./useOpenTeamChat.ts";

/** The chat, and its team as the person was shown it. */
export type TeamPlace = { taskId: string; team: BotTeam };

/** Where a create goes, and the engine's word for it: sent again, it has to be the same. */
export type TeamSend = { place: TeamPlace; guard: string };

/** The chat's place while this person can schedule in it: their own, of the team as it is now. */
export function teamPlaceOf(
  { connection, tasksByBot, botTeams }: ClawtrateState,
  botId: string,
  taskId: string,
): TeamPlace | null {
  const task = tasksByBot[botId]?.find(({ key }) => key === taskId);
  const team = botTeams?.find(({ id }) => id === task?.teamChat?.teamId);
  return connection.teamRoutines === true &&
    connection.status === "connected" &&
    !connection.saved &&
    connection.gatewayId !== null &&
    connection.canManage &&
    connection.canOperate &&
    !task?.cantWrite &&
    !task?.startedBy &&
    !task?.startedByBot &&
    team?.leadBotId === botId &&
    isTeams(task?.teamChat, team)
    ? { taskId, team }
    : null;
}

/** What isn't as the person was shown it. A new name alone changes nothing for a routine. */
export function teamChanges(state: ClawtrateState, { team: was }: TeamPlace): RoutineTeamChange[] {
  if (state.connection.status !== "connected" || state.connection.saved || !state.botTeams)
    return [];
  const now = state.botTeams.find(({ id }) => id === was.id);
  if (!now) return [{ kind: "removed" }];
  const role = (team: BotTeam, id: string) => team.members.find((each) => each.botId === id)?.role;
  const left = was.members.filter(({ botId }) => role(now, botId) === undefined);
  const other = now.members.filter((each) => role(was, each.botId) !== each.role);
  return [
    ...(now.leadBotId !== was.leadBotId && now.leadBotId !== null
      ? [{ kind: "lead" as const, botId: now.leadBotId }]
      : []),
    ...left.map(({ botId }) => ({ kind: "left" as const, botId })),
    ...other.map(({ botId }) => ({
      kind: role(was, botId) === undefined ? ("joined" as const) : ("job" as const),
      botId,
    })),
    ...(now.goal !== was.goal ? [{ kind: "goal" as const }] : []),
    ...(now.route !== was.route ? [{ kind: "route" as const }] : []),
  ];
}

/**
 * What came of this very create, by its receipt: the same words elsewhere are never taken for it.
 * Null when the engine has made none under this id.
 */
export async function madeHere(
  bridge: ClawtrateBridge,
  commandId: string,
  stamp: GatewayStamp,
): Promise<RoutineWrite | null> {
  const id = await bridge.invoke({ type: "readRoutineCreate", commandId, stamp });
  if (id === null) return null;
  const routine = await bridge.invoke({ type: "readRoutine", id, stamp });
  return routine ? { status: "saved", routine } : { status: "deleted" };
}

/** Saves it in the chat. `again`: the same create once more, under its own id, so it is made once. */
export async function saveHere(
  bridge: ClawtrateBridge,
  { place: { taskId, team }, guard }: TeamSend,
  sent: { input: NewRoutine; commandId: string; stamp: GatewayStamp },
  again: boolean,
): Promise<RoutineWrite> {
  const place = { taskId, teamId: team.id, teamRevision: team.revision, guard };
  const answer = await bridge.invoke({
    type: "createTeamRoutine",
    ...{ ...place, ...sent },
    ...(again && { again }),
  });
  if (!again || answer.status === "saved") return answer;
  // Why it couldn't go again says nothing of the first time.
  const made = await madeHere(bridge, sent.commandId, sent.stamp);
  if (made) return made;
  return answer.status === "not-sent"
    ? { status: "unknown", error: "It couldn't be sent again." }
    : answer;
}

// Settings › Bot teams on the engine (#4322): `teams=<scene>` gives the fixture an engine that
// keeps bot teams, and answers the page's commands as the engine would, short of the engine.
//   none        no team yet
//   one         Real estate: Pip leads Otto and Marlow, with a goal and an example task
//   many        as one, with Release check after it
//   lead-gone   as one, after Pip was removed
//   apart       as one, with Otto closed to Pip and Marlow at work on another computer
//   asks        as one, with Pip asking before changes
//   crowd       no team yet, and more bots than one team takes
//   failing     as one, and every change is refused
import {
  BOT_TEAM_WORDS,
  type BotTeam,
  type BotTeamSettings,
  type BridgeCommand,
  type ClawtrateState,
} from "@clawtrate/core";

const SCENES = ["none", "one", "many", "lead-gone", "apart", "asks", "crowd", "failing"] as const;
export type BotTeamsScene = (typeof SCENES)[number];

export const isBotTeamsScene = (value: string | null): value is BotTeamsScene =>
  SCENES.some((scene) => scene === value);

const HOMES: BotTeam = {
  id: "team-homes",
  name: "Real estate",
  goal: "Decide whether a listing is worth a tour and explain the price.",
  leadBotId: "pip",
  example: "Compare 14 Willow Lane with recent sales and tell me whether to book a tour.",
  revision: 1,
  chatKey: null,
  members: [
    { botId: "pip", role: "Write one buyer brief with a recommendation." },
    { botId: "otto", role: "Find homes that fit the buyer's brief." },
    { botId: "marlow", role: "Compare asking prices with nearby sales." },
  ],
};
const RELEASE: BotTeam = {
  id: "team-release",
  name: "Release check",
  goal: "Say whether this week's version is ready to go out.",
  leadBotId: "otto",
  example: null,
  revision: 1,
  chatKey: null,
  members: [
    { botId: "otto", role: "Decide, and say why." },
    { botId: "marlow", role: "Read the notes for mistakes." },
  ],
};

let failing = false;
/** How many teams were made here: a removed one's id is never given again. */
let teamsMade = 0;
/** The teams removed here, for Undo, each with where it stood. */
const removed = new Map<string, { team: BotTeam; at: number }>();

export function botTeamsScene(scene: BotTeamsScene, state: ClawtrateState): ClawtrateState {
  failing = scene === "failing";
  const gone = scene === "lead-gone";
  const homes: BotTeam = {
    ...HOMES,
    members: HOMES.members.map((member) =>
      gone && member.botId === "pip"
        ? { ...member, removed: "Pip" }
        : scene === "apart" && member.botId !== "pip"
          ? { ...member, unreachable: member.botId === "otto" ? "closed" : "computer" }
          : member,
    ),
  };
  // The gateway's own unnamed bot isn't an engine's.
  const bots = state.bots
    .filter((bot) => bot.id !== "main" && !(gone && bot.id === "pip"))
    .map((bot) =>
      scene === "asks" && bot.id === "pip" ? { ...bot, permissions: "ask" as const } : bot,
    );
  if (scene === "crowd")
    bots.push(...["Ada", "Basil", "Cleo"].map((name) => ({ ...bots[0]!, id: name, name })));
  return {
    ...state,
    bots,
    connection: { ...state.connection, engine: true, computer: "Devbox", botTeams: true },
    botTeams:
      scene === "none" || scene === "crowd" ? [] : scene === "many" ? [homes, RELEASE] : [homes],
  };
}

const made = (id: string, team: BotTeamSettings, before?: BotTeam): BotTeam => ({
  id,
  name: team.name,
  goal: team.goal || null,
  example: team.example || null,
  leadBotId: team.leadBotId,
  revision: (before?.revision ?? 0) + 1,
  chatKey: null,
  // A removed bot is still removed.
  members: team.members.map((member) => ({
    ...before?.members.find((each) => each.botId === member.botId),
    ...member,
  })),
});

/** What the page's commands do here; undefined for any other command. */
export function botTeamsCommand(
  command: BridgeCommand,
  get: () => ClawtrateState,
  set: (state: ClawtrateState) => void,
): Promise<unknown> | undefined {
  const teams = get().botTeams ?? [];
  const put = (botTeams: BotTeam[]) => set({ ...get(), botTeams });
  switch (command.type) {
    case "createBotTeam": {
      if (failing) return Promise.reject(new Error(BOT_TEAM_WORDS.nameTaken));
      const teamId = `team-made-${++teamsMade}`;
      put([...teams, made(teamId, command.team)]);
      return Promise.resolve({ teamId });
    }
    case "updateBotTeam":
      if (failing)
        return Promise.reject(new Error("This team changed since you opened it. Review it again."));
      put(
        teams.map((team) =>
          team.id === command.teamId ? made(team.id, command.team, team) : team,
        ),
      );
      return Promise.resolve();
    case "removeBotTeam": {
      const at = teams.findIndex((team) => team.id === command.teamId);
      if (failing || at === -1)
        return Promise.reject(new Error("That team is no longer available."));
      removed.set(command.teamId, { team: teams[at]!, at });
      put(teams.toSpliced(at, 1));
      return Promise.resolve();
    }
    case "restoreBotTeam": {
      const kept = removed.get(command.teamId);
      if (!kept) return Promise.reject(new Error("That team can't be put back."));
      put(teams.toSpliced(kept.at, 0, kept.team));
      return Promise.resolve();
    }
    case "openBotTeamChat": {
      const team = teams.find((each) => each.id === command.teamId);
      const task = get().tasksByBot[team?.leadBotId ?? ""]?.[0];
      if (failing || !task) return Promise.reject(new Error("That team is no longer available."));
      return Promise.resolve({ key: task.key, botId: team!.leadBotId! });
    }
    default:
      return undefined;
  }
}

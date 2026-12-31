// Settings › Bot teams on the engine (#4322): `teams=<scene>` gives the fixture an engine that
// keeps bot teams, and answers the page's commands as the engine would, short of the engine.
//   none        no team yet
//   one-bot     no team yet, and only Pip
//   one-left    as one, after Otto and Marlow were deleted for good
//   one         Real estate: Pip leads Otto and Marlow, with a goal and an example task
//   many        as one, with Release check after it
//   lead-gone   as one, after Pip was removed
//   apart       as one, with Otto closed to Pip and Marlow at work on another computer
//   asks        as one, with Pip asking before changes
//   crowd       no team yet, and more bots than one team takes
//   failing     as one, and every change is refused
//   unconfirmed as one, and the first save is kept but its answer never comes
import {
  BOT_TEAM_WORDS,
  type BotTeam,
  type BotTeamPress,
  type BotTeamReceipt,
  type BotTeamSettings,
  type BridgeCommand,
  type ClawtrateState,
  type Task,
} from "@clawtrate/core";

const SCENES = [
  "none",
  "one-bot",
  "one-left",
  "one",
  "many",
  "lead-gone",
  "apart",
  "asks",
  "crowd",
  "failing",
  "unconfirmed",
] as const;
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
  route: "lead",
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
  route: "lead",
  chatKey: null,
  members: [
    { botId: "otto", role: "Decide, and say why." },
    { botId: "marlow", role: "Read the notes for mistakes." },
  ],
};

const CHANGED = "This team changed since you opened it. Review it again.";

let failing = false;
let unconfirmed = false;
/** How many teams were made here: a removed one's id is never given again. */
let teamsMade = 0;
let chatsMade = 0;
/** The teams removed here, for Undo, each with where it stood. */
const removed = new Map<string, { team: BotTeam; at: number }>();

export function botTeamsScene(scene: BotTeamsScene, state: ClawtrateState): ClawtrateState {
  failing = scene === "failing";
  unconfirmed = scene === "unconfirmed";
  const gone = scene === "lead-gone";
  const alone = scene === "one-bot" || scene === "one-left";
  const homes: BotTeam = {
    ...HOMES,
    members: HOMES.members
      .filter(({ botId }) => scene !== "one-left" || botId === "pip")
      .map((member) =>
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
    .filter((bot) => !alone || bot.id === "pip")
    .map((bot) =>
      scene === "asks" && bot.id === "pip" ? { ...bot, permissions: "ask" as const } : bot,
    );
  if (scene === "crowd")
    bots.push(...["Ada", "Basil", "Cleo"].map((name) => ({ ...bots[0]!, id: name, name })));
  return {
    ...state,
    bots,
    connection: {
      ...state.connection,
      ...{ engine: true, computer: "Devbox" },
      ...{ botTeams: true, botTeamProposals: true, botTeamOpen: true },
    },
    botTeams:
      scene === "none" || scene === "one-bot" || scene === "crowd"
        ? []
        : scene === "many"
          ? [homes, RELEASE]
          : [homes],
  };
}

const made = (id: string, team: BotTeamSettings, before?: BotTeam): BotTeam => ({
  id,
  name: team.name,
  goal: team.goal || null,
  example: team.example || null,
  leadBotId: team.leadBotId,
  revision: (before?.revision ?? 0) + 1,
  route: team.route,
  chatKey: null,
  // A removed bot is still removed.
  members: team.members.map((member) => ({
    ...before?.members.find((each) => each.botId === member.botId),
    ...member,
  })),
});

/**
 * As the engine answers a save from a proposal's card, in its words: refused once the card has its
 * receipt, once a later proposal took its place, once the team changed, and when a bot the save
 * would bring in was removed; a removed bot the person took out doesn't count. Else the receipt is
 * kept on the card's line, in the write it came with.
 */
function answer(
  state: ClawtrateState,
  press: BotTeamPress | undefined,
  receipt: BotTeamReceipt,
  saved: BotTeamSettings,
): ClawtrateState {
  if (press === undefined) return state;
  for (const [key, open] of Object.entries(state.transcripts)) {
    const at = open.items.findIndex((item) => item.messageId === press.messageId);
    const item = open.items[at];
    const line = item?.engineLine;
    if (item === undefined || line?.kind !== "bot-team-proposed") continue;
    if (line.receipt !== null) break;
    const later = open.items.slice(at + 1);
    if (later.some((each) => each.engineLine?.kind === "bot-team-proposed"))
      throw new Error("Nothing changed. There is a newer proposal in that chat. Review that one.");
    const before = state.botTeams?.find((team) => team.id === line.teamId);
    if (line.revision !== (before?.revision ?? null))
      throw new Error("This team changed since the change was proposed. Ask for a new proposal.");
    const lost = line.team.members.find(
      ({ botId }) =>
        saved.members.some((member) => member.botId === botId) &&
        !state.bots.some((bot) => bot.id === botId) &&
        !before?.members.some((member) => member.botId === botId),
    );
    if (lost !== undefined)
      throw new Error(`${lost.name} was removed since this was proposed. Ask for a new proposal.`);
    const items = open.items.with(at, { ...item, engineLine: { ...line, receipt } });
    return { ...state, transcripts: { ...state.transcripts, [key]: { ...open, items } } };
  }
  throw new Error("Nothing changed. That proposal was saved already.");
}

/** As the engine renames a team: its chats that still have the old name take the new one. */
function renamedChats(
  tasksByBot: ClawtrateState["tasksByBot"],
  teamId: string,
  teams: BotTeam[],
  name: string,
): ClawtrateState["tasksByBot"] {
  const was = teams.find((team) => team.id === teamId)?.name;
  return Object.fromEntries(
    Object.entries(tasksByBot).map(([botId, tasks]) => [
      botId,
      tasks!.map((task) =>
        task.teamChat?.teamId === teamId && task.title === was ? { ...task, title: name } : task,
      ),
    ]),
  );
}

/** What the page's commands do here; undefined for any other command. */
export function botTeamsCommand(
  command: BridgeCommand,
  get: () => ClawtrateState,
  set: (state: ClawtrateState) => void,
): Promise<unknown> | undefined {
  const teams = get().botTeams ?? [];
  if (unconfirmed && (command.type === "createBotTeam" || command.type === "updateBotTeam")) {
    unconfirmed = false;
    // The app hears of the save only after its answer was given up.
    const kept = botTeamsCommand(command, get, (state) => setTimeout(() => set(state)))!;
    const lost = Object.assign(
      new Error(
        "Your bots' computer didn't confirm this. Check whether it changed before you try again.",
      ),
      {
        name: "OutcomeUnknownError",
      },
    );
    return kept.then(() => Promise.reject(lost));
  }
  const put = (botTeams: BotTeam[]) => set({ ...get(), botTeams });
  const saved = (
    { team, proposal }: { team: BotTeamSettings; proposal?: BotTeamPress },
    receipt: BotTeamReceipt,
    now: BotTeam[],
    tasksByBot = get().tasksByBot,
  ) => {
    try {
      set({ ...answer(get(), proposal, receipt, team), botTeams: now, tasksByBot });
      return Promise.resolve();
    } catch (error) {
      return Promise.reject(error as Error);
    }
  };
  switch (command.type) {
    case "createBotTeam": {
      const { name } = command.team;
      if (failing || teams.some((team) => team.name.toLowerCase() === name.toLowerCase()))
        return Promise.reject(new Error(BOT_TEAM_WORDS.nameTaken));
      const teamId = `team-made-${++teamsMade}`;
      return saved(command, { did: "created", teamId, name }, [
        ...teams,
        made(teamId, command.team),
      ]).then(() => ({ teamId }));
    }
    case "updateBotTeam":
      // A save from a proposal's card is answered by its revision, in `answer`.
      if (
        failing ||
        (!command.proposal &&
          teams.find((team) => team.id === command.teamId)?.revision !== command.revision)
      )
        return Promise.reject(new Error(CHANGED));
      return saved(
        command,
        { did: "changed", teamId: command.teamId, name: command.team.name },
        teams.map((team) =>
          team.id === command.teamId ? made(team.id, command.team, team) : team,
        ),
        renamedChats(get().tasksByBot, command.teamId, teams, command.team.name),
      );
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
      const botId = team?.leadBotId;
      if (failing || !team || !botId)
        return Promise.reject(new Error("That team is no longer available."));
      if (team.chatKey !== null) return Promise.resolve({ key: team.chatKey, botId });
      const key = `team-chat-${++chatsMade}`;
      const botIds = [botId, ...team.members.map((m) => m.botId).filter((id) => id !== botId)];
      const task: Task = {
        key,
        botId,
        sessionId: null,
        title: team.name,
        preview: null,
        updatedAt: null,
        status: "idle",
        unread: false,
        noMessages: true,
        teamChat: { teamId: team.id, route: team.route, botIds, atWork: false },
      };
      const state = get();
      set({
        ...state,
        botTeams: teams.map((each) => (each.id === team.id ? { ...each, chatKey: key } : each)),
        tasksByBot: { ...state.tasksByBot, [botId]: [task, ...(state.tasksByBot[botId] ?? [])] },
      });
      return Promise.resolve({ key, botId });
    }
    case "stopBotTeam": {
      if (failing) return Promise.reject(new Error("That isn't a bot team's chat."));
      const { key } = command;
      const tasksByBot = Object.fromEntries(
        Object.entries(get().tasksByBot).map(([botId, tasks]) => [
          botId,
          tasks!.map((task) =>
            task.key === key && task.teamChat
              ? { ...task, teamChat: { ...task.teamChat, atWork: false } }
              : task,
          ),
        ]),
      );
      set({ ...get(), tasksByBot });
      return Promise.resolve();
    }
    // The lead's own setting, from the team's page.
    case "setBotPermissions": {
      const { botId, permissions } = command;
      if (failing) return Promise.reject(new Error("The engine couldn't save that."));
      const { bots } = get();
      set({
        ...get(),
        bots: bots.map((bot) => (bot.id === botId ? { ...bot, permissions } : bot)),
      });
      return Promise.resolve();
    }
    default:
      return undefined;
  }
}

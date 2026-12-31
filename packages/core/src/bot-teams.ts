// Bot teams (#4322) as the engine keeps them: several of a person's bots that work together, one
// that leads, and what each does there. Settings' Bot teams page reads these and nothing else.
import type { ApprovalCard } from "./approvals.ts";
import type { ExchangePlace } from "./exchange.ts";
import type { QuestionCard, Run } from "./runs.ts";
import type { Bot, ChatFile, ChatPicture } from "./types.ts";

export const BOT_TEAM_MIN_BOTS = 2;
export const BOT_TEAM_MAX_BOTS = 6;
export const BOT_TEAM_NAME_MAX_CHARS = 80;
/** The most characters of a goal, and of an example task. */
export const BOT_TEAM_GOAL_MAX_CHARS = 300;
export const BOT_TEAM_ROLE_MAX_CHARS = 128;
/** The most teams an app holds, and an engine keeps; an older engine sets no limit of its own. */
export const MAX_BOT_TEAMS = 100;
/** Why an app makes no more, and puts none back, once it holds that many. */
export const BOT_TEAMS_FULL = `Clawtrate shows ${MAX_BOT_TEAMS} bot teams at most. Remove one first.`;

export interface BotTeam {
  planFirst?: boolean;
  id: string;
  name: string;
  /** What the team is for, in the person's words; null for none. */
  goal: string | null;
  /** Null once its lead was deleted for good, until a person chooses another. */
  leadBotId: string | null;
  /** A task a person wrote to try the team with; null for none. */
  example: string | null;
  /** The team as it was read: a change names it, and is refused after any other change. */
  revision: number;
  /** How its bots talk in a chat it starts from now on; `lead` from an engine before the choice. */
  route: TeamChat["route"];
  /** The newest chat this person can write in with the current lead, bots and `route`, or null. */
  chatKey: string | null;
  members: BotTeamMember[];
}

export interface BotTeamMember {
  botId: string;
  /** What it does in the team; empty for none. */
  role: string;
  /** The bot is removed, and is back in the team when it is restored: its name, as it was. */
  removed?: string;
  /** Why the lead can't message it now: it is closed to the lead, or on another computer. */
  unreachable?: "closed" | "computer";
}

/** A task that is a chat of a team (`Task.teamChat`). Its own bot leads in it. */
export interface TeamChat {
  teamId: string;
  /** Who reads what is said in it, as it began: with `lead`, its bots only what they are asked. */
  route: "lead" | "open";
  /** The bots it began with, its lead first; a bot that joins the team later is not in it. */
  botIds: string[];
  /** A bot is at work in it: its Stop would end a run now. */
  atWork: boolean;
}

/** A team as a person gives it: what New team and Edit team send. */
export interface BotTeamSettings {
  planFirst?: boolean;
  name: string;
  goal: string;
  example: string;
  leadBotId: string;
  /** Sent only to an engine that has the choice (`ConnectionState.botTeamOpen`). */
  route: TeamChat["route"];
  members: { botId: string; role: string }[];
}

/** What asked a bot from a team's chat: a run of its lead's, or a person's "@" message there. */
export interface TeamAskedBy {
  at: number;
  runId: string | null;
  messageId: string | null;
}

/**
 * One thing another bot said or asked for a team's open chat, as the engine reads it from that bot's
 * own task (`taskKey`): its answer, whole, or an approval or question of its run.
 */
export type TeamEntry = ExchangePlace & {
  /** The same on every read. */
  id: string;
  botId: string;
  taskKey: string;
  asked: TeamAskedBy;
} & (
    | {
        kind: "answer";
        text: string;
        pictures: ChatPicture[];
        files: ChatFile[];
        /** `text` is only its start. */
        cut?: true;
        /** It came after the chat had gone on without it. */
        late?: true;
      }
    | { kind: "approval"; card: ApprovalCard }
    | { kind: "question"; card: QuestionCard }
  );

/** Where a bot asked from a team's chat stands. */
export interface TeamAsked {
  taskKey: string;
  botId: string;
  asked: TeamAskedBy;
  state: "queued" | "working" | "waiting" | "answered" | "no-reply" | "failed" | "stopped" | "gone";
  /** A question this person can still answer after the run ended. Absent on older engines. */
  openQuestion?: boolean;
  /** What its run did so far, its thinking left out. */
  actions: number;
  /**
   * Its run, or the latest that tries it again, without its steps, which are in its own task; null
   * when it was taken back or is gone.
   */
  run: Run | null;
}

/** An engine from before the open chats answers neither read: `unsupported`. */
export type TeamEntriesRead =
  | {
      status: "page";
      /** Oldest first. */
      entries: TeamEntry[];
      /** Where the entries before these end; null when there are none. */
      earlier: ExchangePlace | null;
    }
  | { status: "unsupported" };

export type TeamAskedRead =
  | { status: "read"; asked: TeamAsked[]; more?: true }
  | { status: "unsupported" };

/** What a person's Stop of a team's open chat found of each bot (`TranscriptItem.teamStopped`). */
export interface TeamStopped {
  botId: string;
  taskKey: string;
  runId: string;
  was: "working" | "waiting" | "queued" | "answered";
}

/** The most rows of a Stop's line an app holds: every bot, each asked a few times over. */
export const MAX_TEAM_STOPPED = 24;

/** A bot team as a bot proposed it, each bot with its name then. */
export interface ProposedBotTeam {
  name: string;
  goal: string | null;
  example: string | null;
  leadBotId: string;
  members: { botId: string; name: string; role: string }[];
}

/** What a save from a proposal's card wrote: the team it made or changed, by its name then. */
export interface BotTeamReceipt {
  did: "created" | "changed";
  teamId: string;
  name: string;
}

/** The card a save, or a new bot, came from: its message, and the proposal it shows. */
export interface BotTeamPress {
  messageId: string;
  proposalId: string;
}

/** What New team and Edit team say; the engine refuses the same in the same words. */
export const BOT_TEAM_WORDS = {
  unnamed: "Give the team a name.",
  nameTaken: "Choose a name that's different from your other teams.",
  tooFew: "Choose at least two bots.",
  tooMany: "A team has at most six bots.",
  chooseLead: "Choose a lead from the bots on the team.",
  leadGone: "Choose a new lead",
} as const;

/** A row of a team: its bot, or only the name of one that was removed. */
export type BotTeamRow = BotTeamMember & { bot: Bot | null; name: string; lead: boolean };

/** The team's bots, its lead first; one the app has no word of is left out. */
export function botTeamRows(team: BotTeam, bots: readonly Bot[]): BotTeamRow[] {
  const rows = team.members.flatMap((member): BotTeamRow[] => {
    const bot =
      member.removed === undefined ? bots.find((each) => each.id === member.botId) : undefined;
    const name = bot?.name ?? member.removed;
    if (name === undefined) return [];
    return [{ ...member, bot: bot ?? null, name, lead: member.botId === team.leadBotId }];
  });
  return [...rows.filter((row) => row.lead), ...rows.filter((row) => !row.lead)];
}

/**
 * Who is in a team's chat: the bots it began with, its own bot first, as the lead, each with its
 * role in the team now. One the app has no word of, deleted for good, is left out.
 */
export function teamChatRows(
  team: BotTeam,
  chat: Pick<TeamChat, "botIds">,
  bots: readonly Bot[],
): BotTeamRow[] {
  const members = chat.botIds.map(
    (botId): BotTeamMember =>
      team.members.find((each) => each.botId === botId) ?? { botId, role: "" },
  );
  return botTeamRows({ ...team, leadBotId: chat.botIds[0] ?? null, members }, bots);
}

const folded = (name: string) => name.trim().toLowerCase();

/** What is wrong with a team's name, or null. `self` is the team it is for, once it is made. */
export function botTeamNameProblem(
  name: string,
  teams: readonly BotTeam[],
  self: string | null,
): string | null {
  if (name.trim() === "") return BOT_TEAM_WORDS.unnamed;
  return teams.some((team) => team.id !== self && folded(team.name) === folded(name))
    ? BOT_TEAM_WORDS.nameTaken
    : null;
}

/** What is wrong with how many bots are chosen, or null. */
export const botTeamCountProblem = (count: number): string | null =>
  count < BOT_TEAM_MIN_BOTS
    ? BOT_TEAM_WORDS.tooFew
    : count > BOT_TEAM_MAX_BOTS
      ? BOT_TEAM_WORDS.tooMany
      : null;

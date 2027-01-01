// Bot teams (#4322): several of a person's bots, one that leads, and what each does
// there. Joining changes nothing of a bot: its rules, access, memory, folder and subscription stay
// its own, and a role is words, never a permission. Nothing here starts a run.
import { readMeta, writeMeta } from "../schema.ts";
import { settingRefusal } from "../setting-refusal.ts";
import type { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import type { Decider, Payload, Projector, Reader, StateView, StoredEvent } from "../types.ts";
import {
  BOT_TEAM_GOAL_MAX_CHARS,
  BOT_TEAM_MAX_BOTS,
  BOT_TEAM_MIN_BOTS,
  BOT_TEAM_NAME_MAX_CHARS,
  BOT_TEAM_ROLE_MAX_CHARS,
  BOT_TEAMS_MAX,
  hasForbiddenControlCharacter,
  NOT_ONE_LINE,
  reachesComputer,
  type BotClosedTo,
  type BotTeam,
  type BotTeamMember,
  type BotTeamRoute,
  type ShellBotTeam,
} from "../wire/frames.ts";
import {
  dropDepartedNotes,
  sharedNotes,
  NOTE_DECIDERS,
  NOTE_PROJECTORS,
  type TeamNote,
} from "../memory/team-notes.ts";
import { NOT_IN_TEAM } from "../connections/google-models.ts";
import { keepLeadOnly } from "./lead-only.ts";
import { isClosedTo } from "./bot.ts";
import { sameName, whyNotReady } from "./record.ts";
import {
  botTeamProposed,
  botTeamReceipt,
  proposalUnfit,
  receiptProjector,
} from "./team-proposal.ts";

/** How long a removed team is kept, so Undo can put it back. */
export const BOT_TEAM_KEEP_MS = 60 * 60 * 1000;

export const BOT_TEAM_GONE = "That team is no longer available.";
export const BOT_TEAM_CHANGED = "This team changed since you opened it. Review it again.";
export const BOT_TEAM_NOT_KEPT = "That team can't be put back.";
export const BOT_TEAM_UNNAMED = "Give the team a name.";
export const BOT_TEAM_NAME_REFUSED = `A team's name has at most ${BOT_TEAM_NAME_MAX_CHARS} characters, on one line.`;
export const BOT_TEAM_NAME_TAKEN = "Choose a name that's different from your other teams.";
export const BOT_TEAM_GOAL_REFUSED = `A goal has at most ${BOT_TEAM_GOAL_MAX_CHARS} characters.`;
export const BOT_TEAM_EXAMPLE_REFUSED = `An example task has at most ${BOT_TEAM_GOAL_MAX_CHARS} characters.`;
export const BOT_TEAM_ROLE_REFUSED = `A role has at most ${BOT_TEAM_ROLE_MAX_CHARS} characters, on one line.`;
export const BOT_TEAM_TOO_FEW = "Choose at least two bots.";
export const BOT_TEAM_TOO_MANY = "A team has at most six bots.";
export const BOT_TEAM_LEAD_REFUSED = "Choose a lead from the bots on the team.";
/** The lead was removed or deleted for good, and the change names no other. */
export const BOT_TEAM_LEAD_GONE = "Choose a new lead";
export const BOT_TEAM_ROUTE_REFUSED = "Choose how the team talks.";
export const BOT_TEAMS_FULL = `Clawtrate shows ${BOT_TEAMS_MAX} bot teams at most. Remove one first.`;
export const botTeamClosed = (bot: string, lead: string): string =>
  `${bot} doesn't take messages from ${lead}. Only the person can allow those messages.`;

type Member = Pick<BotTeamMember, "botId" | "role">;
/** A team as its rows keep it, without what its bots are now. */
export type KeptBotTeam = Omit<BotTeam, "members"> & { members: Member[] };
/** What a command gives of a team, and its event carries whole. */
export type BotTeamSettings = Omit<KeptBotTeam, "id" | "revision">;

export interface BotTeamView {
  /** The teams not removed, in the order they were made. */
  botTeams(): KeptBotTeam[];
  sharedNotes(teamId?: string): TeamNote[];
  /** A removed team that is still kept, with when it was removed. */
  removedBotTeam(id: string): { team: KeptBotTeam; removedAt: number } | undefined;
  helperPaused(teamId: string, botId: string): boolean;
  /** The team's chats called `title`, settled ones too, in the order they were opened. */
  botTeamChatsCalled(teamId: string, title: string): string[];
}

type Row = Record<string, unknown>;

function toTeam(db: DatabaseSync, row: Row): KeptBotTeam {
  const id = String(row.id);
  return {
    id,
    name: String(row.name),
    goal: row.goal === null ? null : String(row.goal),
    leadBotId: row.lead_bot_id === null ? null : String(row.lead_bot_id),
    route: row.route as BotTeamRoute,
    example: row.example === null ? null : String(row.example),
    revision: Number(row.revision),
    members: db
      .prepare("SELECT bot_id, role FROM bot_team_members WHERE team_id = ? ORDER BY position")
      .all(id)
      .map((member) => ({ botId: String(member.bot_id), role: String(member.role) })),
  };
}

const teamsOf = (db: DatabaseSync): KeptBotTeam[] =>
  db
    .prepare("SELECT * FROM bot_teams WHERE removed_at IS NULL ORDER BY rowid")
    .all()
    .map((row) => toTeam(db, row));

// Keep the pause separate from roles. A save from an older client replaces every member row.
const pauseKey = (teamId: string, botId: string) => `team-pause:${teamId}:${botId}`;
export const anyHelperPaused = (db: DatabaseSync): boolean =>
  db.prepare("SELECT 1 FROM meta WHERE key GLOB 'team-pause:*' LIMIT 1").get() !== undefined;
const paused = (db: DatabaseSync, teamId: string, botId: string) =>
  readMeta(db, pauseKey(teamId, botId)) !== undefined;

export const botTeamView = (db: DatabaseSync): BotTeamView => ({
  botTeams: () => teamsOf(db),
  sharedNotes: (teamId) => sharedNotes(db, teamId),
  removedBotTeam(id) {
    const row = db
      .prepare("SELECT * FROM bot_teams WHERE id = ? AND removed_at IS NOT NULL")
      .get(id);
    return row && { team: toTeam(db, row), removedAt: Number(row.removed_at) };
  },
  helperPaused: (teamId, botId) => paused(db, teamId, botId),
  botTeamChatsCalled: (teamId, title) =>
    db
      .prepare(
        `SELECT tasks.id FROM bot_team_chats AS chat JOIN tasks ON tasks.id = chat.task_id
         WHERE chat.team_id = ? AND tasks.title = ? ORDER BY chat.rowid`,
      )
      .all(teamId, title)
      .map((row) => String(row.id)),
});

/** A text as given, trimmed; undefined when it is not one of at most `max` characters. */
function text(value: unknown, max: number, oneLine: boolean): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  const refused = oneLine ? NOT_ONE_LINE.test(trimmed) : hasForbiddenControlCharacter(trimmed);
  return refused || trimmed.length > max ? undefined : trimmed;
}

/** What a screen doesn't show, but for the two marks that shape the emoji before them. */
export const UNSEEN =
  /(?<!\p{Emoji})\ufe0f|(?<!\p{Emoji}\ufe0f?)\u200d|(?![\ufe0f\u200d])[\p{Default_Ignorable_Code_Point}\p{Bidi_Control}]/gu;

/**
 * A proposal without the characters a person couldn't see in its goal and example: a save carries
 * only what they could read. A name and a role with one are refused, as in a person's own save.
 */
function shown(payload: Payload): Payload {
  const seen = { ...payload };
  for (const field of ["goal", "example"]) {
    const given = seen[field];
    if (typeof given === "string") seen[field] = given.replace(UNSEEN, "");
  }
  return seen;
}

/** Whether a team other than `self` has the name, in any case. */
const nameTaken = (state: StateView, name: string, self?: string): boolean =>
  state.botTeams().some((team) => team.id !== self && sameName(team.name, name));

/**
 * The team that `payload` makes of `before`, a field it doesn't give kept as it was, or why it is
 * refused. A bot is checked as it joins, and each bot again under a new lead: one removed or closed
 * since never stands in the way of another change.
 */
function settingsOf(
  state: StateView,
  payload: Payload,
  before?: KeptBotTeam,
): BotTeamSettings | { refused: string } {
  const given: Payload = { route: "lead", ...before, ...payload };
  const name = text(given.name ?? "", BOT_TEAM_NAME_MAX_CHARS, true);
  if (name === "") return { refused: BOT_TEAM_UNNAMED };
  if (name === undefined) return { refused: BOT_TEAM_NAME_REFUSED };
  if (nameTaken(state, name, before?.id)) return { refused: BOT_TEAM_NAME_TAKEN };
  const goal = text(given.goal ?? "", BOT_TEAM_GOAL_MAX_CHARS, false);
  if (goal === undefined) return { refused: BOT_TEAM_GOAL_REFUSED };
  const example = text(given.example ?? "", BOT_TEAM_GOAL_MAX_CHARS, false);
  if (example === undefined) return { refused: BOT_TEAM_EXAMPLE_REFUSED };
  const { route } = given;
  if (route !== "lead" && route !== "open") return { refused: BOT_TEAM_ROUTE_REFUSED };

  const listed: unknown[] = Array.isArray(given.members) ? given.members : [];
  if (listed.length < BOT_TEAM_MIN_BOTS) return { refused: BOT_TEAM_TOO_FEW };
  if (listed.length > BOT_TEAM_MAX_BOTS) return { refused: BOT_TEAM_TOO_MANY };
  const members: Member[] = [];
  for (const each of listed as (Payload | null)[]) {
    const bot = typeof each?.botId === "string" ? state.bot(each.botId) : undefined;
    if (bot === undefined) return { refused: "That bot does not exist." };
    if (members.some((member) => member.botId === bot.id)) {
      return { refused: `${bot.name} is already on the team.` };
    }
    const joins = before?.members.some((member) => member.botId === bot.id) !== true;
    if (joins && bot.status !== "ready") return { refused: whyNotReady(bot) };
    const role = text(each?.role ?? "", BOT_TEAM_ROLE_MAX_CHARS, true);
    if (role === undefined) return { refused: BOT_TEAM_ROLE_REFUSED };
    members.push({ botId: bot.id, role });
  }
  const lead = members.find((member) => member.botId === given.leadBotId)?.botId;
  const leader = lead === undefined ? undefined : state.bot(lead);
  if (leader === undefined) {
    const was = before?.leadBotId;
    const gone = was === null || (typeof was === "string" && state.bot(was)?.status === "removed");
    return {
      refused: gone && given.leadBotId === was ? BOT_TEAM_LEAD_GONE : BOT_TEAM_LEAD_REFUSED,
    };
  }
  if (before)
    for (const { botId } of before.members) {
      if (
        (leader.id === botId || !members.some((member) => member.botId === botId)) &&
        state.helperPaused(before.id, botId)
      )
        return {
          refused: `Resume ${state.bot(botId)!.name} before changing its place on the team.`,
        };
    }
  const newLead = leader.id !== before?.leadBotId;
  if (newLead && leader.status !== "ready") return { refused: whyNotReady(leader) };
  for (const { botId } of members) {
    if (botId === leader.id) continue;
    const joins = before?.members.some((member) => member.botId === botId) !== true;
    const bot = state.bot(botId)!;
    if ((joins || newLead) && isClosedTo(bot.closedTo, leader.id)) {
      return settingRefusal(botTeamClosed(bot.name, leader.name), {
        part: "messages",
        botId: bot.id,
      });
    }
  }
  return {
    name,
    goal: goal || null,
    leadBotId: leader.id,
    route,
    example: example || null,
    members,
  };
}

const teamNamed = (state: StateView, payload: Payload): KeptBotTeam | undefined =>
  state.botTeams().find((team) => team.id === payload.teamId);

/** Only chats still carrying the team's name follow a rename, including one made by Undo. */
function renameChats(state: StateView, before: KeptBotTeam, title: string) {
  if (title === before.name) return [];
  return state.botTeamChatsCalled(before.id, before.name).map((taskId) => ({
    kind: "task.titled",
    taskId,
    payload: { title, source: "team" },
  }));
}

export const BOT_TEAM_PROPOSE_NOT_HERE =
  "A bot team is proposed only in an open chat the person started.";
export const BOT_TEAM_PROPOSE_NOT_ASKED =
  "You can propose a bot team only in a run the person wrote in.";
export const BOT_TEAM_PROPOSE_OLD =
  "That bot team changed since you read it. Read it again with list_bot_teams.";
export const BOT_TEAM_PROPOSE_SAME = "The bot team is already like that.";

export const BOT_TEAM_DECIDERS: Record<string, Decider> = {
  ...NOTE_DECIDERS,
  /** The new team's id is the receipt's `made`. */
  "botTeam.create"(state, { payload }, newId) {
    const unfit = proposalUnfit(state, payload);
    if (unfit !== undefined) return { refused: unfit };
    if (state.botTeams().length >= BOT_TEAMS_MAX) return { refused: BOT_TEAMS_FULL };
    const settings = settingsOf(state, payload);
    if ("refused" in settings) return settings;
    const team = { id: newId(), ...settings };
    const receipt = botTeamReceipt(state, payload, { did: "created", team });
    return { events: [{ kind: "botTeam.created", payload: { team } }, ...receipt], effects: [] };
  },

  "botTeam.pause"(state, { payload }) {
    const team = teamNamed(state, payload);
    if (!team) return { refused: BOT_TEAM_GONE };
    if (payload.revision !== team.revision) return { refused: BOT_TEAM_CHANGED };
    const { botId, paused } = payload;
    if (
      typeof paused !== "boolean" ||
      typeof botId !== "string" ||
      team.leadBotId === botId ||
      !team.members.some((member) => member.botId === botId)
    )
      return { refused: "Choose a helper on this team." };
    if (state.helperPaused(team.id, botId) === paused) return { events: [], effects: [] };
    return {
      events: [{ kind: "botTeam.pauseChanged", payload: { teamId: team.id, botId, paused } }],
      effects: [],
    };
  },
  /**
   * Changes only the fields given, on the team as it was read at `revision`. A new name is also
   * given to its chats that still have the old one, in the same write; a chat with any other name
   * keeps it. Their `source` isn't a person's, so an unread chat stays unread.
   */
  "botTeam.update"(state, { payload }) {
    const before = teamNamed(state, payload);
    if (before === undefined) return { refused: BOT_TEAM_GONE };
    const unfit = proposalUnfit(state, payload, before);
    if (unfit !== undefined) return { refused: unfit };
    if (payload.revision !== before.revision) return { refused: BOT_TEAM_CHANGED };
    const settings = settingsOf(state, payload, before);
    if ("refused" in settings) return settings;
    const team = { id: before.id, ...settings };
    const titled = renameChats(state, before, team.name);
    const receipt = botTeamReceipt(state, payload, { did: "changed", team });
    return {
      events: [{ kind: "botTeam.changed", payload: { team } }, ...titled, ...receipt],
      effects: [],
    };
  },

  /**
   * `{ botId, taskId, turnId, teamId?, revision?, … }`, `propose_bot_team`'s for the bot its token
   * stands for: a line in the task proposing a bot team, or with `teamId` a change to one, by the
   * rules a save of it has. It touches no team. Only in an open chat a person started, and in a run
   * their own message began: never a routine's, nor one another bot asked for.
   */
  "botTeam.propose"(state, { payload }, newId) {
    const { botId, taskId, turnId } = payload;
    const task = typeof taskId === "string" ? state.task(taskId) : undefined;
    if (
      task === undefined ||
      task.botId !== botId ||
      task.archivedAt !== null ||
      task.startedBy !== null
    ) {
      return { refused: BOT_TEAM_PROPOSE_NOT_HERE };
    }
    const turn = state.runningTurn(task.id);
    if (
      turn === undefined ||
      turn.id !== turnId ||
      turn.stopRequested ||
      !(state.sentByClient(turn.messageId) || state.personSpokeIn(turn.id))
    ) {
      return { refused: BOT_TEAM_PROPOSE_NOT_ASKED };
    }
    const change = payload.teamId !== undefined;
    const before = change ? teamNamed(state, payload) : undefined;
    if (change && before === undefined) return { refused: BOT_TEAM_GONE };
    if (before !== undefined && payload.revision !== before.revision) {
      return { refused: BOT_TEAM_PROPOSE_OLD };
    }
    const settings = settingsOf(state, shown(payload), before);
    if ("refused" in settings) return settings;
    if (before !== undefined) {
      const { id: _id, revision: _revision, ...now } = before;
      if (isDeepStrictEqual(settings, now)) return { refused: BOT_TEAM_PROPOSE_SAME };
    }
    // Every bot can read a saved team, whatever it runs on.
    if (state.googleReadIn(task.id).length > 0) return { refused: NOT_IN_TEAM };
    return { events: [botTeamProposed(state, task, settings, before, newId)], effects: [] };
  },

  /** Its bots stay as they are, and its chats are their lead's ordinary tasks. */
  "botTeam.remove"(state, { payload }) {
    const team = teamNamed(state, payload);
    if (team === undefined) return { refused: BOT_TEAM_GONE };
    if (team.members.some(({ botId }) => state.helperPaused(team.id, botId)))
      return { refused: "Resume the paused bots before removing this team." };
    return { events: [{ kind: "botTeam.removed", payload: { teamId: team.id } }], effects: [] };
  },

  /**
   * Puts back a team removed within the hour, as it was but for a bot deleted for good since. If
   * another team took its name, it has a number after it.
   */
  "botTeam.restore"(state, { payload, at }) {
    const kept =
      typeof payload.teamId === "string" ? state.removedBotTeam(payload.teamId) : undefined;
    if (kept === undefined || at >= kept.removedAt + BOT_TEAM_KEEP_MS) {
      return { refused: BOT_TEAM_NOT_KEPT };
    }
    const teams = state.botTeams();
    if (teams.length >= BOT_TEAMS_MAX) return { refused: BOT_TEAMS_FULL };
    const { id, name } = kept.team;
    const back: { teamId: string; name?: string } = { teamId: id };
    for (let n = 2; teams.some((team) => sameName(team.name, back.name ?? name)); n++) {
      const suffix = ` ${n}`;
      let stem = "";
      for (const character of name) {
        if (stem.length + character.length + suffix.length > BOT_TEAM_NAME_MAX_CHARS) break;
        stem += character;
      }
      back.name = stem.trimEnd() + suffix;
    }
    const titled = renameChats(state, kept.team, back.name ?? name);
    return { events: [{ kind: "botTeam.restored", payload: back }, ...titled], effects: [] };
  },
};

function writeMembers(db: DatabaseSync, team: BotTeamSettings & { id: string }): void {
  db.prepare("DELETE FROM bot_team_members WHERE team_id = ?").run(team.id);
  const add = db.prepare(
    "INSERT INTO bot_team_members (team_id, bot_id, role, position) VALUES (?, ?, ?, ?)",
  );
  team.members.forEach(({ botId, role }, position) => add.run(team.id, botId, role, position));
}

const teamIn = (event: StoredEvent) => event.payload.team as BotTeamSettings & { id: string };

export const BOT_TEAM_PROJECTORS: Record<string, Projector> = {
  ...NOTE_PROJECTORS,
  "botTeam.created"(db, event) {
    const team = teamIn(event);
    db.prepare(
      "INSERT INTO bot_teams (id, name, goal, lead_bot_id, route, example) VALUES (?, ?, ?, ?, ?, ?)",
    ).run(team.id, team.name, team.goal, team.leadBotId, team.route, team.example);
    writeMembers(db, team);
  },
  "botTeam.pauseChanged"(db, { payload }) {
    const teamId = String(payload.teamId);
    const key = pauseKey(teamId, String(payload.botId));
    if (payload.paused) writeMeta(db, key, String(payload.botId));
    else db.prepare("DELETE FROM meta WHERE key = ?").run(key);
    db.prepare("UPDATE bot_teams SET revision = revision + 1 WHERE id = ?").run(teamId);
  },
  "botTeam.changed"(db, event) {
    const team = teamIn(event);
    db.prepare(
      `UPDATE bot_teams SET name = ?, goal = ?, lead_bot_id = ?, route = ?, example = ?,
         revision = revision + 1 WHERE id = ?`,
    ).run(team.name, team.goal, team.leadBotId, team.route, team.example, team.id);
    writeMembers(db, team);
    dropDepartedNotes(db);
  },
  /** Those removed longer ago than Undo reaches go for good with it. */
  "botTeam.removed"(db, event) {
    const past = event.occurredAt - BOT_TEAM_KEEP_MS;
    for (const table of ["bot_team_members", "bot_team_chats"]) {
      db.prepare(
        `DELETE FROM ${table} WHERE team_id IN (SELECT id FROM bot_teams WHERE removed_at <= ?)`,
      ).run(past);
    }
    db.prepare("DELETE FROM bot_teams WHERE removed_at <= ?").run(past);
    dropDepartedNotes(db);
    db.prepare("UPDATE bot_teams SET removed_at = ? WHERE id = ?").run(
      event.occurredAt,
      String(event.payload.teamId),
    );
  },
  "botTeam.proposal.receipt": receiptProjector,
  "botTeam.restored"(db, { payload }) {
    keepLeadOnly(db);
    const id = String(payload.teamId);
    db.prepare("UPDATE bot_teams SET removed_at = NULL WHERE id = ?").run(id);
    if (typeof payload.name !== "string") return;
    db.prepare("UPDATE bot_teams SET name = ?, revision = revision + 1 WHERE id = ?").run(
      payload.name,
      id,
    );
  },
};

/** A bot deleted for good leaves its teams, inside its purge: one it led has no lead. */
export function leaveBotTeams(db: DatabaseSync, botId: string): void {
  db.prepare(
    `UPDATE bot_teams SET revision = revision + 1, lead_bot_id = NULLIF(lead_bot_id, ?)
     WHERE id IN (SELECT team_id FROM bot_team_members WHERE bot_id = ?)`,
  ).run(botId, botId);
  db.prepare("DELETE FROM meta WHERE key GLOB 'team-pause:*' AND value = ?").run(botId);
  db.prepare("DELETE FROM bot_team_members WHERE bot_id = ?").run(botId);
  dropDepartedNotes(db);
}

type Standing = { status: string; worksOn: string | null; closedTo: BotClosedTo | null };

/** What each bot of a team is now, read with the team. */
function standingOf(db: DatabaseSync, botId: string | null): Standing | undefined {
  const row = db
    .prepare("SELECT status, works_on, closed_to_json FROM bots WHERE id = ?")
    .get(botId);
  return (
    row && {
      status: String(row.status),
      worksOn: row.works_on === null ? null : String(row.works_on),
      closedTo:
        row.closed_to_json === null
          ? null
          : (JSON.parse(String(row.closed_to_json)) as BotClosedTo),
    }
  );
}

function toShown(db: DatabaseSync, team: KeptBotTeam): BotTeam {
  const lead = standingOf(db, team.leadBotId);
  const members = team.members.map((saved): BotTeamMember => {
    const member = paused(db, team.id, saved.botId) ? { ...saved, paused: true as const } : saved;
    const bot = standingOf(db, member.botId);
    if (bot === undefined || bot.status === "removed") return { ...member, removed: true };
    if (lead === undefined || lead.status === "removed" || member.botId === team.leadBotId) {
      return member;
    }
    if (isClosedTo(bot.closedTo, team.leadBotId!)) return { ...member, unreachable: "closed" };
    return reachesComputer(lead.worksOn, bot.worksOn)
      ? member
      : { ...member, unreachable: "computer" };
  });
  return { ...team, members };
}

/** The teams not removed, each with what its bots are now. */
const shownTeams = (db: DatabaseSync): BotTeam[] => teamsOf(db).map((team) => toShown(db, team));

/** Record the matching chats newest first, once for all viewers of this shell. */
export function shellBotTeams(db: DatabaseSync, matching?: Map<string, string[]>): ShellBotTeam[] {
  return shownTeams(db).map((team) => {
    const chats = db
      .prepare(
        `SELECT chat.task_id, chat.members_json FROM bot_team_chats AS chat
           JOIN tasks ON tasks.id = chat.task_id
         WHERE chat.team_id = ? AND chat.route = ? AND tasks.bot_id = ? AND tasks.archived_at IS NULL
         ORDER BY chat.rowid DESC`,
      )
      .all(team.id, team.route, team.leadBotId);
    const now = team.members
      .map((member) => member.botId)
      .toSorted()
      .join();
    const same: string[] = [];
    for (const chat of chats) {
      const began = (JSON.parse(String(chat.members_json)) as Member[]).map((each) => each.botId);
      if (began.toSorted().join() !== now) continue;
      same.push(String(chat.task_id));
      if (!matching) break;
    }
    if (same.length) matching?.set(team.id, same);
    const members = team.members.map((member) =>
      member.removed
        ? {
            ...member,
            removedName: String(
              db.prepare("SELECT name FROM bots WHERE id = ?").get(member.botId)?.name,
            ),
          }
        : member,
    );
    return { ...team, members, chatId: same[0] ?? null };
  });
}

export const BOT_TEAM_READERS: Record<string, Reader> = {
  "botTeams.list": (db) => ({ value: { teams: shownTeams(db) } }),
};

// A bot team's chat (#4322): an ordinary task of the team's lead, begun with the team's bots. The
// lead asks the others with `message_bot`, so every task its work starts is under the chat, as the
// hand-offs kept it. This is where a chat is made, which one a task belongs to, and its one Stop.
import type { DatabaseSync } from "node:sqlite";
import { ownWritten } from "../tools/written.ts";
import { handoffStop, setAside, stopTurn, targetEnded } from "../turns/commands.ts";
import { cancelled } from "../turns/retry.ts";
import type { Decider, NewEffect, NewEvent, Projector, StateView } from "../types.ts";
import type { BotTeamMember, BotTeamRoute, ShellTask, Turn } from "../wire/frames.ts";
import { whyNotReady } from "./record.ts";
import { BOT_TEAM_GONE, BOT_TEAM_LEAD_GONE } from "./teams.ts";

export const BOT_TEAM_CHAT_GONE = "That isn't a bot team's chat.";

/** The team's chat a task belongs to: the chat itself, or one its work started the task under. */
export interface BotTeamChat {
  /** The chat's own task. */
  taskId: string;
  /** Whose task the chat is: who leads in it, whoever leads the team now. */
  leadBotId: string;
  /** The team's name and goal as they are now. */
  name: string;
  goal: string | null;
  /** The bots it began with, each with its role now, or as it left the team. */
  members: Pick<BotTeamMember, "botId" | "role">[];
}

export interface BotTeamChatView {
  /** Undefined for a task of no team's chat, and once the team is removed. */
  botTeamChat(taskId: string): BotTeamChat | undefined;
  /** Every task started from the task, however deep, that is still there, in the order started. */
  tasksUnder(taskId: string): string[];
}

export const botTeamChatView = (db: DatabaseSync): BotTeamChatView => ({
  botTeamChat(taskId) {
    const row = db
      .prepare(
        `WITH RECURSIVE above(id, up) AS (SELECT ?, 0
           UNION SELECT handoffs.source_task_id, up + 1 FROM above
             JOIN handoffs ON handoffs.task_id = above.id)
         SELECT chat.task_id, chat.team_id, chat.members_json, tasks.bot_id, team.name, team.goal
         FROM above JOIN bot_team_chats AS chat ON chat.task_id = above.id
           JOIN tasks ON tasks.id = chat.task_id
           JOIN bot_teams AS team ON team.id = chat.team_id AND team.removed_at IS NULL
         ORDER BY up LIMIT 1`,
      )
      .get(taskId);
    if (row === undefined) return undefined;
    const now = new Map(
      db
        .prepare("SELECT bot_id, role FROM bot_team_members WHERE team_id = ?")
        .all(String(row.team_id))
        .map((member) => [String(member.bot_id), String(member.role)]),
    );
    const began = JSON.parse(String(row.members_json)) as BotTeamChat["members"];
    return {
      taskId: String(row.task_id),
      leadBotId: String(row.bot_id),
      name: String(row.name),
      goal: row.goal === null ? null : String(row.goal),
      members: began.map(({ botId, role }) => ({ botId, role: now.get(botId) ?? role })),
    };
  },
  tasksUnder: (taskId) =>
    db
      .prepare(
        `WITH RECURSIVE under(id) AS (SELECT task_id FROM handoffs WHERE source_task_id = ?
           UNION SELECT handoffs.task_id FROM under
             JOIN handoffs ON handoffs.source_task_id = under.id)
         SELECT tasks.id FROM under JOIN tasks ON tasks.id = under.id ORDER BY tasks.rowid`,
      )
      .all(taskId)
      .map((row) => String(row.id)),
});

/** Whether the message that waits in the chat is the person's or a routine's, not an answer. */
function ownMessage(state: StateView, messageId: string): boolean {
  const message = state.message(messageId);
  if (message === undefined) return false;
  if (message.checkInId !== null) return true;
  return state.sentByClient(messageId) && message.answers === undefined;
}

/**
 * Whether a run in a helper's task is work of its own, that a Stop of the chat leaves alone: what
 * the person wrote in such a task or handed on from it, a routine's run there, and all that either
 * led to, as each message keeps its first (`turns/first-message.ts`). A message the person added to
 * a run is part of that run, and one they handed on from the chat is part of the chat.
 */
function ownWork(
  state: StateView,
  chatId: string,
  run: Pick<Turn, "taskId" | "messageId">,
): boolean {
  const first = state.message(state.firstMessage(run, []));
  if (first === undefined || first.taskId === chatId) return false;
  const joined = first.turnId === null ? undefined : state.turn(first.turnId);
  if (joined !== undefined && joined.messageId !== first.id) return ownWork(state, chatId, joined);
  const handoff = state.handoffOf(first.taskId);
  const began = handoff?.turnId == null ? undefined : state.turn(handoff.turnId);
  if (handoff !== undefined && began?.messageId === first.id) {
    return handoff.tool === "person" && handoff.sourceTaskId !== chatId;
  }
  return first.checkInId !== null || state.sentByClient(first.id);
}

/**
 * The runs at work in `taskId`, the chat or a task under it, that a Stop of the chat ends: not a
 * message the person has waiting there, nor work that is a helper's own (`ownWork`). A retry's run
 * that waits is cancelled as that retry.
 */
const endedIn = (state: StateView, chatId: string, taskId: string): Turn[] =>
  state.activeTurns(taskId).filter((turn) => {
    const queued = turn.status === "queued";
    if (queued && turn.retryOf !== undefined) return false;
    return taskId === chatId
      ? !queued || !ownMessage(state, turn.messageId)
      : !ownWork(state, chatId, turn);
  });

/** The tasks with a run going or waiting that nobody asked to stop. */
export const AT_WORK = `SELECT id AS task_id FROM tasks
  WHERE status IN ('waiting', 'running', 'queued') AND EXISTS (
    SELECT 1 FROM turns WHERE turns.task_id = tasks.id
      AND turns.status IN ('queued', 'running') AND turns.stop_requested = 0)`;

/** The shell's tasks, each that is a chat of a team not removed with its `teamChat`. */
export function withTeamChats(db: DatabaseSync, state: StateView, tasks: ShellTask[]): ShellTask[] {
  const chats = new Map(
    db
      .prepare(
        `SELECT chat.task_id, chat.team_id, chat.route, chat.members_json FROM bot_team_chats AS chat
           JOIN bot_teams AS team ON team.id = chat.team_id AND team.removed_at IS NULL`,
      )
      .all()
      .map((row) => [String(row.task_id), row]),
  );
  if (chats.size === 0) return tasks;
  const busy = new Set<string>();
  // From the tasks at work, as the shell is made again after each change: never all runs there were.
  const running = db.prepare(AT_WORK).all();
  for (const row of running) {
    const taskId = String(row.task_id);
    const chatId = state.botTeamChat(taskId)?.taskId;
    if (chatId === undefined || busy.has(chatId)) continue;
    if (endedIn(state, chatId, taskId).some((turn) => !turn.stopRequested)) busy.add(chatId);
  }
  return tasks.map((task) => {
    const chat = chats.get(task.id);
    if (chat === undefined) return task;
    const began = JSON.parse(String(chat.members_json)) as BotTeamChat["members"];
    const teamChat = {
      teamId: String(chat.team_id),
      route: chat.route as BotTeamRoute,
      botIds: began
        .map(({ botId }) => botId)
        .toSorted((a, b) => Number(b === task.botId) - Number(a === task.botId)),
      atWork: busy.has(task.id),
    };
    return { ...task, teamChat };
  });
}

export const BOT_TEAM_CHAT_DECIDERS: Record<string, Decider> = {
  /** A new, empty chat of the team, with its lead. It keeps the bots the team has now. */
  "botTeam.chat"(state, { payload }, newId) {
    const team = state.botTeams().find((each) => each.id === payload.teamId);
    if (team === undefined) return { refused: BOT_TEAM_GONE };
    const lead = team.leadBotId === null ? undefined : state.bot(team.leadBotId);
    if (lead === undefined || lead.status === "removed") return { refused: BOT_TEAM_LEAD_GONE };
    if (lead.status !== "ready") return { refused: whyNotReady(lead) };
    const taskId = newId();
    const { id: teamId, name: title, route, members } = team;
    return {
      events: [
        { kind: "task.created", taskId, payload: { botId: lead.id, title } },
        { kind: "botTeam.chat.opened", taskId, payload: { teamId, route, members } },
      ],
      effects: [],
    };
  },

  /**
   * Stops everyone at work in the chat `taskId`: the lead's run, and each run in the tasks started
   * from it, however deep and from whichever run, one that waits for an approval too. What waits to
   * run is taken back, and so is a retry; an answer or a reply that waits is kept, and given to the
   * next run there. A message the person has waiting still runs, as after `turn.stop`, and so does
   * what they started by themselves in a helper's task, with all it led to (`ownWork`).
   */
  "botTeam.stop"(state, { payload }) {
    const chatId = typeof payload.taskId === "string" ? payload.taskId : "";
    if (state.botTeamChat(chatId)?.taskId !== chatId) return { refused: BOT_TEAM_CHAT_GONE };
    const events: NewEvent[] = [];
    const effects: NewEffect[] = [];
    for (const taskId of [chatId, ...state.tasksUnder(chatId)]) {
      const inChat = taskId === chatId;
      const handoff = inChat ? undefined : state.handoffOf(taskId);
      // Not a person's doing in a helper's task, which stays read or unread.
      const from = (event: NewEvent): NewEvent =>
        inChat ? event : { ...event, payload: { ...event.payload, stoppedFrom: chatId } };
      for (const retry of state.pendingRetries({ taskId })) {
        if (inChat || !ownWork(state, chatId, { taskId, messageId: retry.messageId })) {
          events.push(from(cancelled(retry, "stop")));
        }
      }
      for (const turn of endedIn(state, chatId, taskId)) {
        const queued = turn.status === "queued";
        const message = state.message(turn.messageId);
        const kept =
          message !== undefined &&
          (message.answers !== undefined ||
            (message.fromTask !== undefined && !ownWritten(state, message)));
        const stopped = queued && kept ? { events: [setAside(turn)], effects: [] } : stopTurn(turn);
        events.push(...stopped.events.map(from));
        effects.push(...stopped.effects);
        // What it did is told where the run was asked for.
        if (stopped.events.length === 0 || handoff?.turnId !== turn.id) continue;
        if (handoff.tool === "message_bot" && handoff.stop === null) {
          events.push(handoffStop(handoff, queued ? "cancelled" : "pending"));
        } else if (handoff.tool === "person" && queued) {
          events.push(...targetEnded(state, handoff, "stopped"));
        }
      }
    }
    return { events, effects };
  },
};

export const BOT_TEAM_CHAT_PROJECTORS: Record<string, Projector> = {
  "botTeam.chat.opened"(db, { taskId, payload }) {
    db.prepare(
      "INSERT INTO bot_team_chats (task_id, team_id, route, members_json) VALUES (?, ?, ?, ?)",
    ).run(taskId, String(payload.teamId), String(payload.route), JSON.stringify(payload.members));
  },
};

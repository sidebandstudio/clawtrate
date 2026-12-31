// A bot team's chat (#4322): an ordinary task of the team's lead, begun with the team's bots. The
// lead asks the others with `message_bot`, so every task its work starts is under the chat, as the
// hand-offs kept it. This is where a chat is made, which one a task belongs to, and its one Stop.
import type { DatabaseSync } from "node:sqlite";
import {
  handoffStop,
  lineIn,
  nextOrdinal,
  setAside,
  stopTurn,
  stopWaiting,
  targetEnded,
} from "../turns/commands.ts";
import { stmt } from "../statements.ts";
import { LAST_SAID } from "../tasks/shown.ts";
import { cancelled } from "../turns/retry.ts";
import { allowedNow, speakerFrom, stoppedBy, type Speaker } from "../turns/speaker.ts";
import { HANDED_REPLY, isChatNote, latestAttempt, toTurn, TURNS } from "../turns/state.ts";
import { STILL_ASKS } from "../turns/still-asks.ts";
import { REPLY_GIVEN, unknownSince } from "../turns/task-result.ts";
import type {
  ChatNote,
  Decider,
  KeptChatNote,
  NewEffect,
  NewEvent,
  Projector,
  StateView,
} from "../types.ts";
import {
  BOT_TEAM_ASKED_MAX,
  type BotTeamAsked,
  type BotTeamAskedBy,
  type BotTeamAskedState,
  type BotTeamMember,
  type BotTeamRoute,
  type ChatGiven,
  type ChatStopped,
  type ShellTask,
  type Turn,
} from "../wire/frames.ts";
import { whyNotReady } from "./record.ts";
import { leadOnly } from "./lead-only.ts";
import { endedIn, stoppedIn } from "./team-stop.ts";
import { BOT_TEAM_GONE, BOT_TEAM_LEAD_GONE } from "./teams.ts";

export const BOT_TEAM_CHAT_GONE = "That isn't a bot team's chat.";

/** The team's chat a task belongs to: the chat itself, or one its work started the task under. */
export interface BotTeamChat {
  /** The chat's own task. */
  taskId: string;
  /** Whose task the chat is: who leads in it, whoever leads the team now. */
  leadBotId: string;
  teamId: string;
  /** The team's name and goal as they are now. */
  name: string;
  goal: string | null;
  /** The bots it began with, each with its role now, or as it left the team. */
  members: Pick<BotTeamMember, "botId" | "role">[];
  /** A bot asked from it is given what was said there (`turns/chat-note.ts`), since it began. */
  open?: true;
}

export interface BotTeamChatView {
  /** Undefined for a task of no team's chat, and once the team is removed. */
  botTeamChat(taskId: string): BotTeamChat | undefined;
  /** Entries written to the lead alone while a team was removed. */
  leadOnlyInChat(taskId: string, id: string): boolean;
  /** For a message search hit, the chat that received these words from its helper. */
  teamAnswerIn(messageId: string): string | null | undefined;
  /** Every task started from the task, however deep, that is still there, in the order started. */
  tasksUnder(taskId: string): string[];
  /**
   * What was said in the chat, the newest `limit` of it, oldest first: what people and routines
   * sent, the finished answers of its lead, and those of other bots that came back to it. Each
   * by its message there, or, for an answer a call waited for, by the task it was written in, with
   * when it was said. None of `without`, nothing of a run that hasn't finished, no note on the way
   * to an answer, and nothing a bot wrote to itself from another task. With `among`, only those of
   * it, each looked up by its id, however much else was said.
   */
  saidInChat(
    chat: Pick<BotTeamChat, "taskId" | "leadBotId">,
    without: readonly string[],
    limit: number,
    among?: readonly string[],
  ): { id: string; at: number }[];
  /** Whether anything was said in the chat, as `saidInChat` has it, but for `without`. */
  anySaidInChat(
    chat: Pick<BotTeamChat, "taskId" | "leadBotId">,
    without: readonly string[],
  ): boolean;
  /**
   * Who spoke in the chat, each kind of word once, but for the messages `without`: `own`, one a
   * person or a routine sent there, not what a bot brought. `unknown` is as in `StateView.wordsOf`.
   */
  wordsInChat(
    taskId: string,
    without: readonly string[],
  ): (Speaker & { own: boolean; byClient: boolean; unknown: boolean })[];
  /** The line `messageId`, when it says its bot is given an open chat. */
  chatNote(messageId: string): KeptChatNote | undefined;
  /** The newest `limit` requests and any still waiting, oldest first. */
  askedInChat(chatId: string, limit: number): BotTeamAsked[];
  /** The line in the task that says its bot is given an open chat, if there is one. */
  chatNoteIn(taskId: string): string | undefined;
  /** Those of the bot's tasks the chat started whose program was given it, newest first. */
  chatNotesGiven(chatId: string, botId: string): KeptChatNote[];
}

const LIST = (at: number) => `(SELECT value FROM json_each(?${at}))`;

/**
 * Each task whose hand-off went with the task that started it, deleted or with its bot, with the
 * nearest task in its chain of starts (`tasks/chain.ts`) that still stands (`up_id`): what it is
 * under instead, as a deletion leaves the chain as it was. Only while the first message its work
 * came from (`turns/first-message.ts`) is still there: a routine's run, which never had a hand-off,
 * is its own first, and work whose first went with a deleted task can't be told.
 */
const HANDOFF_GONE = `SELECT tasks.id, (SELECT up.id FROM json_each(tasks.chain_json) AS link
      JOIN tasks AS up ON up.id = json_extract(link.value, '$.taskId') ORDER BY link.key LIMIT 1) AS up_id
    FROM tasks WHERE tasks.started_by_task NOT IN (SELECT id FROM tasks)
      AND (SELECT first_message_id FROM messages WHERE messages.task_id = tasks.id
        ORDER BY ordinal LIMIT 1) IN (SELECT id FROM messages)`;

/**
 * What was said in the chat: ?1 the chat, ?2 its lead, ?3 what is left out. With `among`, the list
 * of ids that is ?5 comes first (`CROSS JOIN` keeps that order), so only those rows are read.
 */
const said = (among: boolean) => `(
    SELECT m.id, m.created_at AS at, m.ordinal AS n FROM ${among ? "json_each(?5) AS one CROSS JOIN messages m ON m.id = one.value" : "messages m"}
    WHERE m.task_id = ?1 AND m.line_json IS NULL AND CASE m.role
      WHEN 'person' THEN m.from_bot IS NULL OR m.check_in_id IS NOT NULL
        OR (m.from_task IS NOT NULL AND m.from_bot <> ?2)
      WHEN 'bot' THEN m.status = 'whole' AND (m.turn_id IS NULL
        OR (SELECT t.status FROM turns t WHERE t.id = m.turn_id) = 'finished')
        AND (m.progress IS NOT 1 OR NOT EXISTS (SELECT 1 FROM messages answer
          WHERE answer.task_id = m.task_id AND answer.turn_id = m.turn_id
            AND answer.role = 'bot' AND answer.progress IS NOT 1 AND trim(answer.text) <> ''))
      ELSE 0 END
    UNION ALL
    SELECT h.task_id, h.given_at, 0 FROM ${
      among
        ? "json_each(?5) AS one CROSS JOIN handoffs h ON h.task_id = one.value CROSS JOIN turns s ON s.id = h.source_turn_id"
        : "turns s JOIN handoffs h ON h.source_turn_id = s.id"
    }
      JOIN tasks t ON t.id = h.task_id
    WHERE s.task_id = ?1 AND h.source_task_id = ?1 AND h.tool = 'message_bot'
      AND h.reply_back = ${REPLY_GIVEN} AND h.given_at IS NOT NULL
      AND h.bot_id <> ?2
  ) AS candidate WHERE id NOT IN ${LIST(3)} AND NOT ${leadOnly("candidate.id")}`;

/** The newest ?4 of it. */
const newestSaid = (among: boolean) =>
  `SELECT id, at FROM ${said(among)} ORDER BY at DESC, n DESC LIMIT ?4`;
const SAID_IN_CHAT = newestSaid(false);
const SAID_AMONG = newestSaid(true);
const LEAD_ONLY_ENTRY = `SELECT 1 WHERE ${leadOnly("?2")}`;
const ANY_SAID_IN_CHAT = `SELECT 1 FROM ${said(false)} LIMIT 1`;

/** ?1 the chat, ?2 what is left out. */
const WORDS_IN_CHAT = `SELECT person_id, ${allowedNow("messages")} AS allowed, by_client,
    role = 'person' AND from_task IS NULL AS own,
    ${unknownSince("person_id", "created_at")} AS unknown FROM messages
  WHERE task_id = ?1 AND (role = 'person' OR from_task IS NOT NULL) AND id NOT IN ${LIST(2)}
  UNION SELECT person_id, ${allowedNow("handoffs")}, 0, 0, ${unknownSince("person_id", "given_at")} FROM handoffs
  WHERE source_task_id = ?1 AND reply_back = ${REPLY_GIVEN}`;

/** When the hand-off `h` was made: by its message, or once that is gone by the call. */
export const ASKED_AT = `coalesce((SELECT created_at FROM messages WHERE id = h.source_message_id),
      (SELECT created_at FROM messages WHERE task_id = h.task_id ORDER BY ordinal LIMIT 1),
      (SELECT coalesce(started_at, ended_at) FROM items
        WHERE turn_id = h.source_turn_id AND started_task_id = h.task_id), 0)`;

// SQLite trims only spaces by default. Match String.trim() in message_bot and replyWords.
const REPLY_WHITESPACE =
  "\t\n\v\f\r \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007" +
  "\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff";

/** ?1 the chat, ?2 how many. A question left open by a run that ended is no run's wait. */
export const ASKED_IN_CHAT = `WITH pending AS (
    SELECT old.rowid AS n FROM handoffs old
      CROSS JOIN requests ON requests.task_id = old.task_id AND requests.status = 'open'
      JOIN turns active ON active.id = requests.turn_id
    WHERE old.source_task_id = ?1 AND old.tool IN ('message_bot', 'person')
      AND requests.turn_id = ${latestAttempt("old")}
      AND (active.status = 'running' OR (requests.kind = 'question' AND ${STILL_ASKS}))
  )
  SELECT h.task_id, h.bot_id, h.source_turn_id, h.source_message_id, h.stop,
    t.id IS NULL AS gone, run.id AS turn_id,
    ${ASKED_AT} AS asked_at,
    h.rowid IN pending AS waits,
    CASE WHEN h.tool = 'person' THEN ${HANDED_REPLY}
      ELSE EXISTS (SELECT 1 FROM messages m WHERE m.task_id = h.task_id AND m.turn_id = run.id
        AND m.role = 'bot' AND trim(m.text, '${REPLY_WHITESPACE}') <> '') END AS answered,
    (SELECT count(*) FROM items i WHERE i.turn_id = run.id AND i.kind <> 'thinking') AS actions
  FROM handoffs h LEFT JOIN tasks t ON t.id = h.task_id
    LEFT JOIN turns run ON run.id = ${latestAttempt("h")}
  WHERE h.rowid IN (
    SELECT n FROM (SELECT rowid AS n FROM handoffs WHERE source_task_id = ?1
      AND tool IN ('message_bot', 'person') ORDER BY rowid DESC LIMIT ?2)
    UNION
    SELECT n FROM pending
  ) ORDER BY h.rowid DESC`;

const stateOf = (row: Record<string, unknown>, run: Turn | undefined): BotTeamAskedState => {
  if (run === undefined) return row.gone === 1 && row.stop !== "cancelled" ? "gone" : "stopped";
  switch (run.status) {
    case "queued":
      return "queued";
    case "running":
      return row.waits === 1 ? "waiting" : "working";
    case "finished":
      return row.answered === 1 ? "answered" : "no-reply";
    case "stopped":
      // One the engine's restart or a limit ended was stopped by nobody.
      return run.stopReason === null && run.failureKind === null ? "stopped" : "failed";
    default:
      return "failed";
  }
};

/** Who asked, from a row that has `asked_at`. */
export const askedBy = (row: Record<string, unknown>): BotTeamAskedBy => ({
  at: Number(row.asked_at),
  turnId: row.source_turn_id == null ? null : String(row.source_turn_id),
  messageId: row.source_message_id == null ? null : String(row.source_message_id),
});

function askedIn(db: DatabaseSync, chatId: string, limit: number): BotTeamAsked[] {
  const run = db.prepare(`${TURNS} WHERE turns.id = ?`);
  return db
    .prepare(ASKED_IN_CHAT)
    .all(chatId, limit)
    .map((row) => {
      const held = row.turn_id == null ? undefined : run.get(row.turn_id);
      const turn = held && toTurn(held);
      return {
        taskId: String(row.task_id),
        botId: String(row.bot_id),
        asked: askedBy(row),
        state: stateOf(row, turn),
        openQuestion: row.waits === 1 && turn?.status !== "running",
        actions: Number(row.actions),
        run: turn ?? null,
      };
    })
    .reverse();
}

const NOTES = `SELECT messages.id, messages.task_id, messages.from_task, messages.line_json
  FROM messages`;

const toNote = (row: Record<string, unknown>): KeptChatNote => ({
  ...(JSON.parse(String(row.line_json)) as ChatNote & ChatGiven),
  taskId: String(row.task_id),
  chatId: String(row.from_task),
});

/** A call that waited received the answer directly. Otherwise it must have come back as a message. */
export const CAME_BACK = `(h.reply_back = ${REPLY_GIVEN} OR EXISTS (SELECT 1 FROM messages back
    WHERE back.task_id = h.source_task_id AND back.from_task = h.task_id
      AND back.role = 'person' AND back.line_json IS NULL))`;

// Match the answer in botTeam.entries, never a progress note or a later turn in the helper task.
const TEAM_ANSWER = `SELECT CASE WHEN run.status = 'finished' AND run.id = ${latestAttempt("h")}
    AND ${CAME_BACK}
    AND (m.progress IS NOT 1 OR NOT EXISTS (SELECT 1 FROM messages answer
      WHERE answer.task_id = m.task_id AND answer.turn_id = m.turn_id
        AND answer.role = 'bot' AND answer.progress IS NOT 1 AND trim(answer.text) <> ''))
    THEN h.source_task_id END AS chat
  FROM messages m JOIN handoffs h ON h.task_id = m.task_id
    JOIN bot_team_chats c ON c.task_id = h.source_task_id
    JOIN bot_teams team ON team.id = c.team_id AND team.removed_at IS NULL
    JOIN turns run ON run.id = m.turn_id
  WHERE m.id = ? AND m.role = 'bot' AND h.tool IN ('message_bot', 'person')`;

export const botTeamChatView = (db: DatabaseSync): BotTeamChatView => ({
  teamAnswerIn(messageId) {
    const row = stmt(db, TEAM_ANSWER).get(messageId);
    return row === undefined ? undefined : row.chat === null ? null : String(row.chat);
  },
  botTeamChat(taskId) {
    const row = db
      .prepare(
        `WITH RECURSIVE above(id, up) AS (SELECT ?, 0
           UNION SELECT handoffs.source_task_id, up + 1 FROM above
             JOIN handoffs ON handoffs.task_id = above.id
           UNION SELECT gone.up_id, up + 1 FROM above JOIN (${HANDOFF_GONE}) AS gone ON gone.id = above.id)
         SELECT chat.task_id, chat.team_id, chat.members_json, chat.route, tasks.bot_id, team.name, team.goal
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
      teamId: String(row.team_id),
      name: String(row.name),
      goal: row.goal === null ? null : String(row.goal),
      members: began.map(({ botId, role }) => ({ botId, role: now.get(botId) ?? role })),
      ...(row.route === "open" && { open: true }),
    };
  },
  leadOnlyInChat: (taskId, id) => stmt(db, LEAD_ONLY_ENTRY).get(taskId, id) !== undefined,
  saidInChat: ({ taskId, leadBotId }, without, limit, among) =>
    db
      .prepare(among ? SAID_AMONG : SAID_IN_CHAT)
      .all(
        ...[taskId, leadBotId, JSON.stringify(without), limit],
        ...(among ? [JSON.stringify(among)] : []),
      )
      .map((row) => ({ id: String(row.id), at: Number(row.at) }))
      .reverse(),
  anySaidInChat: ({ taskId, leadBotId }, without) =>
    db.prepare(ANY_SAID_IN_CHAT).get(taskId, leadBotId, JSON.stringify(without)) !== undefined,
  wordsInChat: (taskId, without) =>
    db
      .prepare(WORDS_IN_CHAT)
      .all(taskId, JSON.stringify(without))
      .map((row) => ({
        ...speakerFrom(row),
        own: row.own === 1,
        byClient: row.by_client === 1,
        unknown: row.unknown === 1,
      })),
  chatNote(messageId) {
    const row = db
      .prepare(`${NOTES} WHERE messages.id = ? AND ${isChatNote("messages")}`)
      .get(messageId);
    return row && toNote(row);
  },
  chatNoteIn(taskId) {
    const row = db
      .prepare(`${NOTES} WHERE messages.task_id = ? AND ${isChatNote("messages")} LIMIT 1`)
      .get(taskId);
    return row && String(row.id);
  },
  askedInChat: (chatId, limit) => askedIn(db, chatId, limit),
  chatNotesGiven: (chatId, botId) =>
    db
      .prepare(
        `${NOTES} JOIN handoffs ON handoffs.task_id = messages.task_id
         WHERE handoffs.source_task_id = ?1 AND handoffs.bot_id = ?2 AND messages.from_task = ?1
           AND messages.handed_at IS NOT NULL AND ${isChatNote("messages")}
         ORDER BY handoffs.rowid DESC`,
      )
      .all(chatId, botId)
      .map(toNote),
  tasksUnder: (taskId) =>
    db
      .prepare(
        `WITH RECURSIVE gone AS MATERIALIZED (${HANDOFF_GONE}), under(id) AS (SELECT ?1
           UNION SELECT handoffs.task_id FROM under
             JOIN handoffs ON handoffs.source_task_id = under.id
           UNION SELECT gone.id FROM under JOIN gone ON gone.up_id = under.id)
         SELECT tasks.id FROM under JOIN tasks ON tasks.id = under.id
         WHERE tasks.id <> ?1 ORDER BY tasks.rowid`,
      )
      .all(taskId)
      .map((row) => String(row.id)),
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
        `SELECT chat.task_id, chat.team_id, chat.route, chat.members_json,
             said.id, said.role, said.from_bot, said.check_in_id
           FROM bot_team_chats AS chat
           JOIN bot_teams AS team ON team.id = chat.team_id AND team.removed_at IS NULL
           JOIN tasks ON tasks.id = chat.task_id AND tasks.archived_at IS NULL
           LEFT JOIN messages AS said ON said.task_id = tasks.id AND said.ordinal = ${LAST_SAID}
             AND json_extract(said.line_json, '$.kind') IS NOT 'run-unfinished'`,
      )
      .all()
      .map((row) => [String(row.task_id), row]),
  );
  if (chats.size === 0) return tasks;
  // A later message in the helper's own task belongs there, even if the team started it.
  const asked = new Map(
    db
      .prepare(
        `SELECT h.task_id, h.source_task_id FROM json_each(?) AS one
           CROSS JOIN handoffs h ON h.task_id = one.value
           CROSS JOIN bot_team_chats c ON c.task_id = h.source_task_id
           WHERE h.tool IN ('person', 'message_bot') AND ${latestAttempt("h")} =
             (SELECT id FROM turns WHERE task_id = h.task_id ORDER BY rowid DESC LIMIT 1)`,
      )
      .all(JSON.stringify(tasks.map((task) => task.id)))
      .map((row) => [String(row.task_id), String(row.source_task_id)]),
  );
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
    if (chat === undefined) {
      const source = asked.get(task.id);
      return source && chats.has(source) ? { ...task, askedFromChat: source } : task;
    }
    const previewBy =
      chat.check_in_id != null
        ? { routine: true as const }
        : chat.from_bot != null
          ? { botId: String(chat.from_bot) }
          : chat.role === "bot"
            ? { botId: task.botId }
            : chat.role === "person"
              ? { messageId: String(chat.id) }
              : undefined;
    const began = JSON.parse(String(chat.members_json)) as BotTeamChat["members"];
    const teamChat = {
      teamId: String(chat.team_id),
      route: chat.route as BotTeamRoute,
      botIds: began
        .map(({ botId }) => botId)
        .toSorted((a, b) => Number(b === task.botId) - Number(a === task.botId)),
      atWork: busy.has(task.id),
    };
    return { ...task, teamChat, ...(previewBy && { teamPreviewBy: previewBy }) };
  });
}

/**
 * The line a Stop leaves in an open chat: the runs it asked to stop (`found`), and the bots that had
 * answered what was asked in the same round, since the last message that came to the lead from a
 * person or a routine before the first of those runs was asked for.
 */
function stoppedLine(
  state: StateView,
  chatId: string,
  found: ChatStopped["runs"],
  ordinal: number,
  messageId: string,
): NewEvent {
  const asked = state.askedInChat(chatId, BOT_TEAM_ASKED_MAX);
  const stopped = new Set(found.map(({ taskId }) => taskId));
  const first = Math.min(
    ...found.flatMap(({ taskId, turnId }) =>
      taskId === chatId ? [state.turn(turnId)!.createdAt] : [],
    ),
    ...asked.flatMap((each) => (stopped.has(each.taskId) ? [each.asked.at] : [])),
  );
  const round = state
    .messages(chatId)
    .findLast(
      ({ role, fromTask, handedTo, createdAt }) =>
        role === "person" && !fromTask && !handedTo && createdAt <= first,
    );
  const since = round?.createdAt ?? 0;
  const answered = asked.flatMap(({ taskId, botId, state: now, run, asked: { at } }) =>
    now === "answered" && run !== null && at >= since && !stopped.has(taskId)
      ? [{ botId, taskId, turnId: run.id, was: "answered" as const }]
      : [],
  );
  const chatStopped: ChatStopped = { kind: "team-chat-stopped", runs: [...found, ...answered] };
  const text = "Everyone at work in this chat was asked to stop.";
  return {
    kind: "message.sent",
    taskId: chatId,
    payload: { messageId, role: "system", status: "whole", text, ordinal, chatStopped },
  };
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
   * next run there. A run that had begun and waits to go again ends as stopped, and its message or
   * request stays. A message the person has waiting that hasn't begun still runs, and so does what
   * they started by themselves in a helper's task, with all it led to (`ownWork`). With a team of
   * people, the chat gets one line that says who stopped it, as after `turn.stop`.
   */
  "botTeam.stop"(state, { payload, at: now, from: sender }, newId) {
    const chatId = typeof payload.taskId === "string" ? payload.taskId : "";
    const chat = state.botTeamChat(chatId);
    if (chat?.taskId !== chatId) return { refused: BOT_TEAM_CHAT_GONE };
    const events: NewEvent[] = [];
    const effects: NewEffect[] = [];
    const found: ChatStopped["runs"] = [];
    let under: Turn | undefined;
    for (const { taskId, retries, runs } of stoppedIn(state, chatId)) {
      const inChat = taskId === chatId;
      const handoff = inChat ? undefined : state.handoffOf(taskId);
      // Not a person's doing in a helper's task, which stays read or unread.
      const from = (event: NewEvent): NewEvent =>
        inChat ? event : { ...event, payload: { ...event.payload, stoppedFrom: chatId } };
      events.push(...retries.map((retry) => from(cancelled(retry, "stop"))));
      for (const { turn, kept, again } of runs) {
        const queued = turn.status === "queued" && !again;
        const stopped = kept
          ? { events: [setAside(turn)], effects: [] }
          : again
            ? stopWaiting(state, turn, now, newId)
            : stopTurn(turn);
        if (!queued && stopped.events.length > 0) under ??= turn;
        events.push(...stopped.events.map(from));
        effects.push(...stopped.effects);
        if (stopped.events.length > 0 && !kept) {
          const waits = state.openRequests(taskId).some(({ turnId }) => turnId === turn.id);
          const was = queued ? "queued" : waits ? "waiting" : "working";
          found.push({ botId: state.task(taskId)!.botId, taskId, turnId: turn.id, was });
        }
        // What it did is told where the run was asked for.
        if (stopped.events.length === 0 || handoff?.turnId !== turn.id) continue;
        if (handoff.tool === "message_bot" && handoff.stop === null) {
          const stop = again ? "stopped" : queued ? "cancelled" : "pending";
          events.push(handoffStop(handoff, stop));
        } else if (handoff.tool === "person" && queued) {
          events.push(...targetEnded(state, handoff, "stopped"));
        }
      }
    }
    const by = under && stoppedBy(state, under.id, sender);
    if (by !== undefined) events.push(lineIn(state, chatId, by, newId()));
    if (chat.open && found.length > 0) {
      const at = nextOrdinal(state, chatId) + (by === undefined ? 0 : 1);
      events.push(stoppedLine(state, chatId, found, at, newId()));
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

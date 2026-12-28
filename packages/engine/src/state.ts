import type { DatabaseSync } from "node:sqlite";
import { ENGINE_ID, readMeta, writeMeta } from "./schema.ts";
import { stmt } from "./statements.ts";
import { BOT_COMMANDS_PROJECTORS } from "./bots/agent-commands.ts";
import { GOES_ON } from "./computer-adds.ts";
import { REMOVE_GOES_ON } from "./computer-removals.ts";
import { forOthers } from "./bots/ask-words.ts";
import { LEARNED_PROJECTORS } from "./bots/learned.ts";
import { CHANGE_PROJECTORS, changesView } from "./bots/changes.ts";
import { MAC_ACCESS_PROJECTORS } from "./bots/mac-access.ts";
import { DELETED_PROJECTORS, deletedView } from "./bots/deleted.ts";
import { MAC_LEVEL_PROJECTORS } from "./bots/mac-level.ts";
import { OWN_SETTING_PROJECTORS } from "./bots/own-settings.ts";
import { RUN_SETTING_PROJECTORS } from "./bots/run-settings.ts";
import { SETTING_CHANGE_PROJECTORS, settingChangeView } from "./setting-changes.ts";
import { askedUpdateView } from "./asked-update.ts";
import { MAKE_PROJECTORS, makeView } from "./bots/make.ts";
import { BOT_PROJECTORS, botView, saidWithoutOf } from "./bots/record.ts";
import { BOT_TEAM_CHAT_PROJECTORS, botTeamChatView } from "./bots/team-chat.ts";
import { BOT_TEAM_PROJECTORS, botTeamView } from "./bots/teams.ts";
import { anewFrom } from "./import/anew.ts";
import { broughtFrom, IMPORT_PROJECTORS, importView, lineOf } from "./import/record.ts";
import { MOVE_PROJECTORS } from "./move.ts";
import { broughtMarks, keptWriter, labelShown, ownersOwn } from "./moved-writer.ts";
import { CALL_PROJECTORS, callOf, callView } from "./calls/record.ts";
import { PROPOSE_PROJECTORS } from "./briefs/propose.ts";
import { BRIEF_PROJECTORS, briefView } from "./briefs/state.ts";
import { CHECKIN_PROJECTORS, checkInView } from "./checkins/state.ts";
import { scheduledTeamOf } from "./checkins/team-target.ts";
import { passGoogleRead, passNamedReads } from "./connections/google-models.ts";
import { CONNECTION_PROJECTORS, connectionView, LOCAL_PERSON } from "./connections/record.ts";
import { broughtIn, HEARD_SERVICE, othersFiles, type Outside } from "./chat/tables.ts";
import { ownerName, PEOPLE_PROJECTORS } from "./devices/people.ts";
import type { Role } from "./devices/roles.ts";
import { SETTINGS_PROJECTORS, settingsView } from "./settings.ts";
import { T3_PROJECTORS, t3View } from "./t3code/record.ts";
import { SUBSCRIPTION_PROJECTORS, subscriptionView } from "./subscriptions/record.ts";
import { atRest } from "./tasks/at-rest.ts";
import { chainOf } from "./tasks/chain.ts";
import {
  giverOf,
  type KeptReaction,
  keptReactions,
  markNews,
  markRead,
  unreadOf,
} from "./tasks/marks.ts";
import { askingFrom, TASK_PROJECTORS, toTask } from "./tasks/state.ts";
import { copyFiles, linkFiles, PUT_PROJECTORS, putView, toStored } from "./tools/put.ts";
import { TOOL_PROJECTORS, toolView } from "./tools/record.ts";
import { askedIn } from "./tools/tool.ts";
import { WRITE_TOOL, writeAsk, writtenFrom } from "./tools/written.ts";
import {
  givenLate,
  isChatNote,
  latestAttempt,
  queueTurn,
  refreshTask,
  toRequest,
  TURN_PROJECTORS,
  turnView,
} from "./turns/state.ts";
import { RETRY_PROJECTORS, retryMayCome, retryView } from "./turns/retry.ts";
import { ROUTINE_SKIPPED_LINE, runLimitView } from "./turns/run-limit.ts";
import { keepWeekTold, weekLimitView } from "./turns/week-limit.ts";
import {
  READ_MEMBERS,
  READ_OTHERS,
  SEVERAL,
  allowedNow,
  speakerColumns,
  speakerFrom,
  titlePerson,
  type SaidThere,
} from "./turns/speaker.ts";
import { answerOf, PRESSED, REPLY_GIVEN, unknownSince } from "./turns/task-result.ts";
import type {
  ChatNote,
  LinkState,
  Message,
  ModelsThere,
  Projector,
  StateView,
  StoredEvent,
  TaskFile,
  TaskLine,
  TaskLink,
} from "./types.ts";
import type {
  AnsweredRequest,
  Brief,
  ChatGiven,
  ChatService,
  HandedTo,
  MessageReply,
  Payload,
} from "./wire/frames.ts";

/** The question a `message.sent` event's message answers, as kept: its turn and its id, or null. */
function answersOf(given: unknown): string | null {
  if (typeof given !== "object" || given === null) return null;
  const { turnId, requestId } = given as Record<string, unknown>;
  return typeof turnId === "string" && typeof requestId === "string"
    ? JSON.stringify({ turnId, requestId } satisfies AnsweredRequest)
    : null;
}

type Row = Record<string, unknown>;

/**
 * A link as a message's row keeps it: without its state, which is read each time. `toldAt` is when
 * a turn's note told the bot it was unlinked; never served.
 */
type KeptLink = Omit<TaskLink, "state"> & { toldAt?: number };

const keptLinks = (row: Row): KeptLink[] =>
  row.links_json == null ? [] : (JSON.parse(String(row.links_json)) as KeptLink[]);

const LINK_STATES_SQL = `SELECT tasks.id, tasks.archived_at FROM tasks
         JOIN bots ON bots.id = tasks.bot_id AND bots.status <> 'removed'
       WHERE tasks.id IN (SELECT value FROM json_each(?))`;

/**
 * What has become of each task in `ids`, in one read: gone once it is deleted or its bot is
 * removed or deleted for good, archived while it is archived, else open. The one rule that both
 * a message's links as served and `read_task`'s answer for a linked task go by.
 */
export function linkStates(db: DatabaseSync, ids: readonly string[]): Map<string, LinkState> {
  const states = new Map<string, LinkState>(ids.map((id) => [id, "gone"]));
  if (states.size === 0) return states;
  const rows = stmt(db, LINK_STATES_SQL).all(JSON.stringify([...states.keys()]));
  for (const row of rows) states.set(String(row.id), row.archived_at == null ? "open" : "archived");
  return states;
}

/**
 * What a message's link is now: unlinked once the person unlinked it, whatever became of its task;
 * else what became of the task (`states`, from `linkStates`). The one rule that both the link as
 * served and `read_task`'s answer through it go by.
 */
const linkStateOf = (link: KeptLink, states: ReadonlyMap<string, LinkState>): LinkState =>
  link.unlinkedAt !== undefined ? "unlinked" : (states.get(link.taskId) ?? "gone");

/**
 * A message row a person wrote: not a bot's, not a check-in's, not an imported one. The one
 * condition for whose links reach a task and whose message a person may change.
 */
const PERSON_WROTE = `messages.role = 'person' AND messages.from_bot IS NULL
  AND messages.check_in_id IS NULL AND messages.source IS NULL`;

const EMPTY_LINKS: KeptLink[] = [];
const EMPTY_STATES: ReadonlyMap<string, LinkState> = new Map();

/** Where a person's message went, as its row keeps it: without what has become of it. */
type KeptHandedTo = Pick<HandedTo, "botId" | "taskId">;

/**
 * How the run of each person's message handed to another bot ended, by the task it started, from
 * its latest attempt: `stopped`, also when its turn is gone from a task that is still there,
 * cancelled before it began; `failed`, a failure on a plan's limit only once no retry can come
 * (`limit`, weighed by `retryMayCome`); `no-reply` once it finished and no answer came back, as for
 * a run that said nothing or only sent files. None while it waits or runs, or once its answer came
 * back.
 */
const HANDED_ENDS_SQL = `SELECT h.task_id, latest.id AS latest_id, CASE
    WHEN NOT EXISTS (SELECT 1 FROM tasks WHERE tasks.id = h.task_id) THEN NULL
    WHEN first.id IS NULL THEN 'stopped'
    WHEN latest.status = 'stopped' THEN 'stopped'
    WHEN latest.status = 'failed' AND latest.failure_kind = 'usage-limit' THEN 'limit'
    WHEN latest.status = 'failed' THEN 'failed'
    WHEN latest.status = 'finished' AND NOT EXISTS (SELECT 1 FROM messages
      WHERE messages.task_id = h.source_task_id AND messages.from_task = h.task_id)
      THEN 'no-reply' END AS ended
  FROM handoffs h LEFT JOIN turns first ON first.id = h.turn_id
  LEFT JOIN turns latest ON latest.id = (SELECT attempt.id FROM turns attempt
    WHERE attempt.message_id = first.message_id ORDER BY attempt.rowid DESC LIMIT 1)
  WHERE h.tool = 'person' AND h.task_id IN (SELECT value FROM json_each(?))`;

/** `HANDED_ENDS_SQL` for the tasks `ids`, a failure on a plan's limit weighed as of now. */
function handedEnds(db: DatabaseSync, ids: readonly string[]): Map<string, HandedTo["end"]> {
  const ends = new Map<string, HandedTo["end"]>();
  if (ids.length === 0) return ends;
  let view: StateView | undefined;
  for (const row of stmt(db, HANDED_ENDS_SQL).all(JSON.stringify(ids))) {
    if (row.ended === "limit") {
      view ??= stateView(db);
      const latest = view.turn(String(row.latest_id));
      if (latest === undefined || !retryMayCome(view, latest, Date.now()))
        ends.set(String(row.task_id), "failed");
    } else if (row.ended === "failed" || row.ended === "stopped" || row.ended === "no-reply")
      ends.set(String(row.task_id), row.ended);
  }
  return ends;
}

/** Each kept `handedTo` of `rows`, with what has become of its task, read once for them all. */
function handedTos(db: DatabaseSync, rows: readonly Row[]): (HandedTo | undefined)[] | null {
  const kept = rows.map((row) =>
    row.handed_to_json == null
      ? undefined
      : (JSON.parse(String(row.handed_to_json)) as KeptHandedTo),
  );
  const ids = kept.flatMap((each) => (each === undefined ? [] : [each.taskId]));
  if (ids.length === 0) return null;
  const states = linkStates(db, ids);
  const ends = handedEnds(db, ids);
  return kept.map((each) => {
    if (each === undefined) return undefined;
    const state = states.get(each.taskId) ?? "gone";
    const end = state === "gone" ? undefined : ends.get(each.taskId);
    return {
      botId: each.botId,
      taskId: each.taskId,
      state: state === "unlinked" ? "gone" : state,
      ...(end === undefined ? {} : { end }),
    };
  });
}

/** The rows as messages, each link with what has become of its task, read once for them all. */
export function toMessages(db: DatabaseSync, rows: readonly Row[]): Message[] {
  if (rows.length === 0) return [];
  let parsedLinks: KeptLink[][] | null = null;
  let linkIds: string[] | null = null;
  for (let i = 0; i < rows.length; i += 1) {
    const raw = rows[i]!.links_json;
    if (raw == null) continue;
    const links = JSON.parse(String(raw)) as KeptLink[];
    if (links.length === 0) continue;
    if (parsedLinks === null) parsedLinks = new Array<KeptLink[]>(rows.length);
    parsedLinks[i] = links;
    if (linkIds === null) linkIds = [];
    for (let j = 0; j < links.length; j += 1) linkIds.push(links[j]!.taskId);
  }
  const states = linkIds !== null ? linkStates(db, linkIds) : EMPTY_STATES;
  const handed = handedTos(db, rows);
  return rows.map((row, i) => {
    const message = toMessage(row, states, parsedLinks?.[i] ?? EMPTY_LINKS);
    const handedTo = handed?.[i];
    return handedTo === undefined ? message : { ...message, handedTo };
  });
}

/** The path history is only for the engine's next hand-off. */
function handedFile(json: unknown): TaskFile | null {
  if (json == null) return null;
  const { paths: _, ...file } = JSON.parse(String(json)) as TaskFile & { paths?: unknown };
  return file;
}

/** Whether a row is a message brought over in the person's place. */
const isBrought = (row: Row): boolean => row.role === "person" && row.source != null;

/** A message's line as its row keeps it; some kinds are a field of the message of their own. */
function keptLine(
  row: Row,
): Pick<
  Message,
  | "line"
  | "limitLowered"
  | "weekLowered"
  | "unfinished"
  | "t3Code"
  | "weekLine"
  | "chatGiven"
  | "chatStopped"
  | "from"
  | "writerUnknown"
  | "broughtOver"
> {
  if (row.line_json == null)
    return { line: lineOf(row), ...(isBrought(row) && broughtMarks(undefined)) };
  // As the owner is told it; with a team, each person as `whoseMessages` says.
  const moved = keptWriter(row);
  if (moved !== undefined) {
    const name = labelShown(moved, "Your");
    return { line: null, ...(name !== undefined && { from: { name } }), ...broughtMarks(moved) };
  }
  const line = JSON.parse(String(row.line_json)) as
    | TaskLine
    | NonNullable<
        | Message["limitLowered"]
        | Message["weekLowered"]
        | Message["unfinished"]
        | Message["t3Code"]
        | Message["weekLine"]
        | Message["chatStopped"]
      >
    | (ChatGiven & ChatNote)
    | { kind: typeof ROUTINE_SKIPPED_LINE };
  // The engine's own, to tell a one-time routine's line from the day's: an app has `runsUsed`.
  if (line.kind === ROUTINE_SKIPPED_LINE) return { line: null };
  if (line.kind === "team-chat-given") {
    const { kind, messages, left, more } = line;
    return { line: null, chatGiven: { kind, messages, left, ...(more && { more }) } };
  }
  if (line.kind === "team-chat-stopped") return { line: null, chatStopped: line };
  if (line.kind === "run-unfinished") return { line: null, unfinished: line };
  if (line.kind === "t3-thread") return { line: null, t3Code: line };
  if (
    line.kind === "week-limit-reached" ||
    line.kind === "week-uncounted" ||
    line.kind === "week-routine-skipped"
  )
    return { line: null, weekLine: line };
  if (line.kind === "week-limit-lowered") return { line: null, weekLowered: line };
  return line.kind === "run-limit-lowered" ? { line: null, limitLowered: line } : { line };
}

const toMessage = (
  row: Row,
  states: ReadonlyMap<string, LinkState>,
  links: readonly KeptLink[],
): Message => ({
  id: String(row.id),
  taskId: String(row.task_id),
  role: String(row.role),
  text: String(row.text),
  status: String(row.status),
  turnId: row.turn_id === null ? null : String(row.turn_id),
  ...(row.status === "steered" ? { handed: row.handed_at != null } : {}),
  fromBot: row.from_bot == null ? null : String(row.from_bot),
  ...(row.from_task == null ? {} : { fromTask: String(row.from_task) }),
  file: handedFile(row.file_json),
  files: row.files_json == null ? [] : (JSON.parse(String(row.files_json)) as TaskFile[]),
  links:
    links.length === 0
      ? []
      : links.map((link) => ({
          taskId: link.taskId,
          name: link.name,
          state: linkStateOf(link, states),
          ...(link.unlinkedAt === undefined ? {} : { unlinkedAt: link.unlinkedAt }),
        })),
  checkInId: row.check_in_id == null ? null : String(row.check_in_id),
  ...keptLine(row),
  ...(row.missed_run_json == null
    ? {}
    : { missedRun: JSON.parse(String(row.missed_run_json)) as NonNullable<Message["missedRun"]> }),
  ...(row.runs_used == null ? {} : { runsUsed: Number(row.runs_used) }),
  ...(row.change_json == null
    ? {}
    : { change: JSON.parse(String(row.change_json)) as NonNullable<Message["change"]> }),
  // The original owner's alone: whose the others are is told to an app apart (`own-marks.ts`).
  reactions: keptReactions(row.reactions_json).filter(
    (each): each is string => giverOf(each) === null,
  ),
  commandId: row.command_id == null ? null : String(row.command_id),
  ...(row.quotes_json == null
    ? {}
    : { quotes: JSON.parse(String(row.quotes_json)) as NonNullable<Message["quotes"]> }),
  ...(row.reply_json == null
    ? {}
    : { replyTo: JSON.parse(String(row.reply_json)) as MessageReply }),
  ...(row.answers_json == null
    ? {}
    : { answers: JSON.parse(String(row.answers_json)) as AnsweredRequest }),
  createdAt: Number(row.created_at),
  ordinal: Number(row.ordinal),
  ...(row.calls_before == null ? {} : { callsBefore: Number(row.calls_before) }),
  ...(row.call_id == null ? {} : { call: { id: String(row.call_id) } }),
  ...(row.heard_up_to == null ? {} : { heardUpTo: Number(row.heard_up_to) }),
  ...(row.progress === 1 ? { progress: true as const } : {}),
  ...(row.role === "bot" && row.source != null && { importedReply: true as const }),
  ...(row.brief_json == null ? {} : { brief: JSON.parse(String(row.brief_json)) as Brief }),
  ...(row.via == null ? {} : { via: row.via as ChatService }),
});

const SQL_TASK_BY_ID = "SELECT * FROM tasks WHERE id = ?";
const SQL_TASK_CHAIN = "SELECT chain_json FROM tasks WHERE id = ?";
const SQL_MAIN_TASK = "SELECT * FROM tasks WHERE bot_id = ? AND main = 1";
const SQL_MESSAGES_BY_TASK = "SELECT * FROM messages WHERE task_id = ? ORDER BY ordinal";
// Found by the lines' own sources (`import/record.ts`), so no message above them is read.
const OWN = `task_id = :taskId AND ordinal > COALESCE((SELECT MAX(ordinal) FROM messages
  WHERE task_id = :taskId AND source >= 'import-line:' AND source < 'import-line;'), -1)`;
const SQL_OWN_MESSAGES = `SELECT * FROM messages WHERE ${OWN} ORDER BY ordinal`;
const SQL_OWN_ASKED = `SELECT COUNT(*) AS count FROM (SELECT 1 FROM messages
  WHERE ${OWN} AND role = 'person' AND id <> :except ORDER BY ordinal LIMIT :most)`;
const SQL_HEARD_IN = "SELECT 1 FROM messages WHERE task_id = ? AND via IS NOT NULL LIMIT 1";
// A `message_bot` call's reply is its first turn's words. A person's handed message's answer may be
// a retry's: the words of its latest attempt, the one that answered, never a file's caption.
const SQL_MESSAGE_BOT_REPLY = `SELECT messages.* FROM handoffs
  JOIN messages ON messages.task_id = handoffs.task_id AND messages.turn_id =
    ${latestAttempt("handoffs")}
  WHERE handoffs.tool IN ('message_bot', 'person') AND handoffs.source_task_id = ?
    AND handoffs.task_id = ?
    AND messages.role = 'bot' AND (handoffs.tool <> 'person' OR messages.file_json IS NULL)
  ORDER BY messages.ordinal`;
const SQL_MESSAGE_BY_ID = "SELECT * FROM messages WHERE id = ?";
const SQL_RECEIPT =
  "SELECT kind, status, made_json, accepted_at FROM receipts WHERE command_id = ?";
const SQL_START_OF = `SELECT made_json FROM receipts WHERE kind = 'task.start' AND status = 'accepted'
             AND json_extract(made_json, '$[1]') = ?`;
const SQL_PERSON_WROTE = `SELECT 1 FROM messages WHERE id = ? AND ${PERSON_WROTE}`;
const SQL_QUEUED_FOR_SETTLE = `SELECT messages.id FROM turns
  JOIN messages ON messages.id = turns.message_id
  WHERE turns.task_id = ? AND turns.status = 'queued' AND ${PERSON_WROTE}
    AND messages.answers_json IS NULL
    AND NOT EXISTS (SELECT 1 FROM retries WHERE retries.retry_turn_id = turns.id)
  ORDER BY messages.ordinal DESC`;
const SQL_GIVEN = "SELECT handed_at FROM messages WHERE id = ?";
// A turn's message and the replies given with it are marked at the same time (`turn.handed`), so a
// retry finds those the attempt before it was given by its own message's mark. An answer goes too
// once it is in no turn at all: one an archive set aside (`setAside`), never one given in its turn.
// So does a person's message handed from the task straight to another bot, which no turn had.
// So is what was said in a bot team's open chat (`chat-note.ts`), whose line follows the message it
// goes with: given with that message each time it is, a new conversation of the same turn included.
// `givenLate` is the one condition for this and for whose words count in the turn (`SQL_WORDS_OF`).
const SQL_LATE_REPLIES = `SELECT late.* FROM turns
             JOIN messages AS asked ON asked.id = turns.message_id
             JOIN messages AS late ON late.task_id = turns.task_id
           WHERE turns.id = ?
             AND ${givenLate("late")}
             AND CASE WHEN ${isChatNote("late")}
               THEN late.handed_at IS NULL OR late.handed_at = asked.handed_at
               WHEN EXISTS (SELECT 1 FROM retries WHERE retries.retry_turn_id = turns.id)
               THEN late.handed_at IS NULL OR late.handed_at = asked.handed_at
               ELSE late.handed_at IS NULL AND late.ordinal < asked.ordinal END
           ORDER BY late.ordinal`;
const SQL_HELD_FILE = `SELECT files.* FROM files
             JOIN messages ON messages.id = files.message_id AND messages.task_id = files.task_id
           WHERE files.id = ? AND files.task_id = ? AND messages.by_client = 1 AND ${PERSON_WROTE}`;
const SQL_SENT_BY_CLIENT = "SELECT by_client FROM messages WHERE id = ?";
const SQL_BEGAN_WITH = `SELECT check_in_id FROM messages
           WHERE task_id = ? AND role = 'person' ORDER BY ordinal LIMIT 1`;
/** `unknownSince` of a message, but for one brought over, which reads as the owner's. */
const UNKNOWN_WORDS = `(messages.source IS NULL
             AND ${unknownSince("messages.person_id", "messages.created_at")})`;
/** `unknownSince` of a reply a waiting call was given. */
const UNKNOWN_REPLY = unknownSince("handoffs.person_id", "handoffs.given_at");
// Whose words a message counts as holding: one from Slack or Discord, whose sender is known only
// by that service's word, counts as `SEVERAL` whoever sent it.
// `work`: when one that may start real work (`chat/work.ts`) counts as its sender's after all.
const whose = (work = "0") =>
  `CASE WHEN messages.via IS NULL OR (messages.work IS NOT NULL AND ${work})
     THEN messages.person_id ELSE '${SEVERAL}' END`;
const WHOSE = whose();
// Its key is kept from the first such message on, as its words may stay in other chats once its own
// is deleted.
const SQL_HEARD_SERVICE = `SELECT 1 FROM meta WHERE key = '${HEARD_SERVICE}'`;
const SQL_VIA = "SELECT via FROM messages WHERE task_id = ? AND via IS NOT NULL LIMIT 1";
// Whose real work a message started, and whether it still may be: its link still has it on under the
// number the message came under, and is still a private place of a person who may have one.
const SQL_WORK_OF = `SELECT messages.via, messages.person_id, EXISTS (
             SELECT 1 FROM chat_events AS e JOIN chat_links AS l ON l.id = e.link_id
               JOIN tasks ON tasks.id = messages.task_id
             WHERE e.message_id = messages.id AND l.work = messages.work AND l.work % 2 = 1
               AND l.audience = 'private' AND ifnull(e.audience, 'private') = 'private'
               AND l.person_id = messages.person_id
               AND l.bot_id = tasks.bot_id
               AND (l.person_id = (SELECT value FROM meta WHERE key = '${LOCAL_PERSON}')
                 OR EXISTS (SELECT 1 FROM people WHERE people.id = l.person_id
                   AND role = 'owner' AND removed_at IS NULL))) AS holds
           FROM messages WHERE id = ? AND work IS NOT NULL`;
const SQL_SPEAKER = `SELECT person_id, ${allowedNow("messages")} AS allowed FROM messages WHERE id = ?`;
// The turn's own message, every person's message in the turns given, and all its bot was given late:
// with its message, by the mark they share (`SQL_LATE_REPLIES`); an answer that came back to a call
// of these turns and was given to a retry's call (`handoff.take`); and one a call waited for. Oldest
// first, each reply a call waited for at the end, under the id of the task that gave it.
const SQL_WORDS_OF = `SELECT id, ${whose("id = ?2")} AS person_id,
             ${allowedNow("messages")} AS allowed, by_client,
             id <> ?2 AND turn_id IS NULL AS late, ${PRESSED} AS pressed, ordinal,
             ${UNKNOWN_WORDS} AS unknown,
             CASE WHEN ${isChatNote("messages")} THEN json_extract(line_json, '$.said') END AS said
             FROM messages
           WHERE task_id = ?1 AND (id = ?2
             OR (role = 'person' AND turn_id IN (SELECT value FROM json_each(?3)))
             OR (${givenLate("messages")} AND handed_at IS NOT NULL
               AND (handed_at = (SELECT handed_at FROM messages WHERE id = ?2)
                 OR from_task IN (SELECT task_id FROM handoffs WHERE tool = 'message_bot'
                   AND source_turn_id IN (SELECT value FROM json_each(?3))))))
           UNION ALL SELECT task_id, person_id, ${allowedNow("handoffs")}, 0, 1, 0, NULL,
             ${UNKNOWN_REPLY}, NULL FROM handoffs
           WHERE reply_back = ${REPLY_GIVEN} AND source_turn_id IN (SELECT value FROM json_each(?3))
           ORDER BY ordinal NULLS LAST`;
// A message sent into a turn stays `steered` in it once given; an answer given in one never is.
const SQL_FIRST_MESSAGE = `SELECT COALESCE(first_message_id, id) AS first FROM messages
           WHERE task_id = ?1 AND (id = ?2
             OR (by_client = 1 AND status = 'steered' AND handed_at IS NOT NULL
               AND turn_id IN (SELECT value FROM json_each(?3))))
           ORDER BY id = ?2, ordinal DESC LIMIT 1`;
const SQL_TASKS_STARTED = "SELECT tasks FROM message_starts WHERE first_message_id = ?";
const SQL_TEAM = "SELECT 1 FROM people LIMIT 1";
const SQL_TEAM_SINCE = "SELECT added_at AS at FROM people ORDER BY rowid LIMIT 1";
const SQL_SEVERAL = "SELECT 1 FROM people WHERE removed_at IS NULL LIMIT 1";
const SQL_PERSON = "SELECT name, role, removed_at FROM people WHERE id = ?";
const SQL_PEOPLE =
  "SELECT id, name, role FROM people WHERE removed_at IS NULL ORDER BY added_at, rowid";
// For real work a message from a service counts as its sender's also where it only got an answer, as
// one they sent from elsewhere does: someone else's words in it are told of by `outside`.
const SQL_PEOPLE_IN = `SELECT CASE WHEN messages.via IS NULL OR ?2 = 1 THEN messages.person_id
             ELSE '${SEVERAL}' END AS person_id FROM messages
           WHERE task_id = ?1 AND (role = 'person' OR from_task IS NOT NULL) AND NOT ${PRESSED}
             AND (person_id IS NOT NULL OR ${UNKNOWN_WORDS})
           UNION SELECT person_id FROM handoffs
           WHERE source_task_id = ?1 AND reply_back = ${REPLY_GIVEN}
             AND (person_id IS NOT NULL OR ${UNKNOWN_REPLY})
           UNION SELECT '${SEVERAL}' FROM tasks WHERE id = ?1 AND outside IS NOT NULL`;
// The device of a person's message is in its event alone; one handed to another bot came with the
// message it was, by the same command. A chat's words told to another bot are several devices'.
const SQL_UNKNOWN_FROM = `SELECT CASE WHEN messages.line_json IS NULL THEN (
             SELECT json_extract(events.payload_json, '$.speaker.device') FROM events
             WHERE events.command_id = messages.command_id AND events.kind = 'message.sent'
               AND json_extract(events.payload_json, '$.byClient') = 1 LIMIT 1) END AS device
           FROM messages
           WHERE task_id = ?1 AND (role = 'person' OR from_task IS NOT NULL) AND NOT ${PRESSED}
             AND ${WHOSE} IS NULL AND ${UNKNOWN_WORDS}
           UNION SELECT NULL FROM handoffs
           WHERE source_task_id = ?1 AND reply_back = ${REPLY_GIVEN}
             AND person_id IS NULL AND ${UNKNOWN_REPLY}`;
const SQL_MOVED_LINES = `SELECT id FROM messages WHERE task_id = ?
             AND json_extract(line_json, '$.kind') = 'bot-moved'
             AND COALESCE(json_extract(line_json, '$.from'), json_extract(line_json, '$.notYet')) IS NOT NULL`;
const SQL_FAILURES = `SELECT id, failure_message AS why FROM turns WHERE task_id = ?
             AND status = 'failed' AND failure_message IS NOT NULL`;
const SQL_ROLE_SINCE = `SELECT 1 FROM events WHERE sequence > ? AND kind = 'person.role.changed'
             AND json_extract(payload_json, '$.personId') = ? LIMIT 1`;
const SQL_ENDED_BY_DEVICE = `SELECT person_id FROM messages WHERE task_id = ?
             AND json_extract(line_json, '$.kind') = 'accounts-ended'
             AND json_extract(line_json, '$.device') IS NOT NULL`;
// Any words not known to be the person's: another's, nobody's, from a service, or carried for them
// with such words behind (`unproven`; not kept for what is from before it was). One read of another
// chat by any run of the task counts too, and a name someone else gave the task, which its bot is
// told. An answer that only chose an option is among them here.
const SQL_NOT_FROM = `SELECT 1 FROM messages
           WHERE task_id = ?1 AND (role = 'person' OR from_task IS NOT NULL)
             AND (${WHOSE} IS NOT ?2 OR (by_client IS NOT 1 AND unproven IS NOT 0))
           UNION ALL SELECT 1 FROM handoffs
           WHERE source_task_id = ?1 AND reply_back = ${REPLY_GIVEN}
             AND (person_id IS NOT ?2 OR unproven IS NOT 0)
           UNION ALL SELECT 1 FROM turns
           WHERE task_id = ?1 AND (read_unproven > 0 OR read_service = 1)
           UNION ALL SELECT 1 FROM tasks
           WHERE id = ?1 AND title_person IS NOT NULL AND title_person IS NOT ?2
           LIMIT 1`;
// Whose words it finds must count in `SQL_PEOPLE_IN` too, which closes the accounts there. The first
// turn is the one with the lowest row: a queued one that is taken back is gone, and one that another is
// sent ahead of comes after it. A turn whose agent was given its message is never removed.
const SQL_BEGUN_BY_OTHER = `SELECT 1 FROM messages
             JOIN people ON people.id = messages.person_id
             JOIN tasks ON tasks.id = messages.task_id
           WHERE messages.id = (SELECT message_id FROM turns WHERE task_id = ?1
               ORDER BY turns.rowid LIMIT 1)
             AND messages.task_id = ?1 AND messages.role = 'person' AND messages.via IS NULL
             AND NOT ${PRESSED} AND (messages.by_client = 1 OR messages.unproven = 0)
             AND tasks.source IS NULL AND NOT EXISTS (SELECT 1 FROM messages AS brought
               WHERE brought.task_id = ?1 AND brought.source IS NOT NULL)`;
const SQL_TITLE = "SELECT title_person, title_source FROM tasks WHERE id = ?";
const SQL_REACTIONS = `SELECT id, reactions_json FROM messages
           WHERE id IN (SELECT value FROM json_each(?)) AND reactions_json IS NOT NULL`;
const SQL_CHATS_FROM = "SELECT id, person_id FROM tasks WHERE person_id IS NOT NULL";
// `sent_by`: the person a message is of, also one from Slack or Discord, as its link has it.
// Old answers and both sides of a handoff also have by_client. Only the receipt proves the send.
const SQL_WRITERS = `SELECT id, ${WHOSE} AS person_id, person_id AS sent_by, ${PERSON_WROTE} AS wrote,
             ${UNKNOWN_WORDS} AS unknown, source, line_json,
             CASE WHEN by_client = 1 AND person_id IS NOT NULL THEN EXISTS (
               SELECT 1 FROM receipts WHERE command_id = messages.command_id AND status = 'accepted'
                 AND ((kind = 'message.send' AND json_extract(made_json, '$[0]') = messages.id)
                   OR (kind = 'task.create' AND json_extract(made_json, '$[0]') = messages.task_id
                     AND json_extract(made_json, '$[1]') = messages.id))
             ) END AS direct
           FROM messages WHERE id IN (SELECT value FROM json_each(?))`;
const SQL_MEMBERS_IN = `SELECT ${WHOSE} AS person_id FROM messages WHERE task_id = ?1
             AND ${allowedNow("messages")} = 'operate' AND NOT ${PRESSED}
           UNION SELECT person_id FROM handoffs
           WHERE source_task_id = ?1 AND reply_back = ${REPLY_GIVEN}
             AND ${allowedNow("handoffs")} = 'operate'`;
// The engine's own answer from an "Always allow" before is nobody's.
const SQL_DECIDED_BY = `SELECT DISTINCT answered_by FROM requests
           WHERE turn_id IN (SELECT value FROM json_each(?)) AND kind = 'approval'
             AND status = 'answered' AND answer_json IS NOT NULL
             AND json_extract(answer_json, '$.standing') IS NULL
             AND (answered_by IS NOT NULL OR ${unknownSince("answered_by", "answered_at")})`;
const SQL_USES_OWNERS = `SELECT 1 FROM connection_grants AS g
             JOIN connections AS c ON c.id = g.connection_id JOIN bots AS b ON b.id = g.bot_id
           WHERE b.id = ? AND c.state = 'connected'
             AND c.connected_by = (SELECT value FROM meta WHERE key = '${LOCAL_PERSON}')
             AND g.since >= MAX(b.bot_sequence, b.grant_since) LIMIT 1`;
// The copy a task keeps of a person's message handed to another bot shows its links, and reaches
// nothing: they were that bot's to read.
const SQL_LINES_GOING_ON = "SELECT id, task_id, text FROM messages WHERE id >= ? AND id < ?";
const SQL_LINK_REACH = `SELECT link.value AS link FROM tasks
             JOIN messages ON messages.task_id = tasks.id AND ${PERSON_WROTE}
               AND messages.handed_to_json IS NULL
             JOIN json_each(messages.links_json) AS link
           WHERE tasks.id = ? AND tasks.bot_id = ? AND tasks.archived_at IS NULL
             AND NOT EXISTS (SELECT 1 FROM bots WHERE bots.id = tasks.bot_id
               AND bots.status = 'removed')
             AND json_extract(link.value, '$.taskId') = ?`;
// A link on the copy of a message handed to another bot never reached this task's bot: nothing to tell.
const SQL_UNTOLD_UNLINKS = `SELECT messages.id, link.value AS link FROM messages
             JOIN json_each(messages.links_json) AS link
           WHERE messages.task_id = ? AND messages.handed_to_json IS NULL
             AND json_extract(link.value, '$.unlinkedAt') IS NOT NULL
             AND json_extract(link.value, '$.toldAt') IS NULL
           ORDER BY messages.ordinal, link.key`;
// A turn's note tells of one once, and marks it as given then.
const SQL_UNTOLD_LINES = `SELECT id FROM messages AS line
           WHERE task_id = ? AND source LIKE 'import-line:%' AND handed_at IS NULL
             AND EXISTS (SELECT 1 FROM messages AS here WHERE here.task_id = line.task_id
               AND here.source IS NULL AND here.role <> 'system' AND here.ordinal < line.ordinal)
           ORDER BY ordinal`;

/**
 * Reads the state rows; it has no way to write them. `pendingMail`: the live calls waiting on an
 * email's card, by its request's id, which name the account the card itself doesn't. `modelsThere`:
 * what the programs on other computers list, as those said last.
 */
export function stateView(
  db: DatabaseSync,
  botsRoot?: string,
  pendingMail: ReadonlyMap<string, { turnId: string; connectionId: string }> = new Map(),
  modelsThere: ModelsThere = () => undefined,
): StateView {
  const turns = turnView(db);
  return {
    modelsThere,
    get engineId() {
      return readMeta(db, ENGINE_ID) ?? "";
    },
    task(id) {
      const row = stmt(db, SQL_TASK_BY_ID).get(id);
      return row === undefined ? undefined : toTask(row);
    },
    chain(taskId) {
      return chainOf(stmt(db, SQL_TASK_CHAIN).get(taskId)?.chain_json);
    },
    mainTask(botId) {
      const row = stmt(db, SQL_MAIN_TASK).get(botId);
      return row === undefined ? undefined : toTask(row);
    },
    messages(taskId) {
      const rows = stmt(db, SQL_MESSAGES_BY_TASK).all(taskId);
      return toMessages(db, rows);
    },
    ownMessages: (taskId) => toMessages(db, stmt(db, SQL_OWN_MESSAGES).all({ taskId })),
    ownAsked: (taskId, except, most) =>
      Number(stmt(db, SQL_OWN_ASKED).get({ taskId, except, most })?.count),
    heardIn: (taskId) => stmt(db, SQL_HEARD_IN).get(taskId) !== undefined,
    messageBotReply(sourceTaskId, taskId) {
      return answerOf(toMessages(db, stmt(db, SQL_MESSAGE_BOT_REPLY).all(sourceTaskId, taskId)));
    },
    message(id) {
      const row = stmt(db, SQL_MESSAGE_BY_ID).get(id);
      return row === undefined ? undefined : toMessages(db, [row])[0];
    },
    computersGoingOn() {
      return [GOES_ON, REMOVE_GOES_ON]
        .flatMap((prefix) => stmt(db, SQL_LINES_GOING_ON).all(prefix, `${prefix}\uffff`))
        .map((row) => ({
          id: String(row.id),
          taskId: String(row.task_id),
          text: String(row.text),
        }));
    },
    receipt(commandId) {
      const row = stmt(db, SQL_RECEIPT).get(commandId);
      return row === undefined
        ? undefined
        : {
            kind: String(row.kind),
            status: row.status === "refused" ? "refused" : "accepted",
            made: JSON.parse(String(row.made_json)) as string[],
            acceptedAt: Number(row.accepted_at),
          };
    },
    startOf(messageId) {
      // Read through the partial index migration 40 made, never a scan of the receipts.
      const row = stmt(db, SQL_START_OF).get(messageId);
      return row === undefined ? undefined : (JSON.parse(String(row.made_json)) as string[]);
    },
    personWrote(id) {
      return stmt(db, SQL_PERSON_WROTE).get(id) !== undefined;
    },
    queuedForSettle(taskId) {
      return stmt(db, SQL_QUEUED_FOR_SETTLE)
        .all(taskId)
        .map((row) => String(row.id));
    },
    given(id) {
      const row = stmt(db, SQL_GIVEN).get(id);
      return row?.handed_at != null;
    },
    lateReplies: (turnId) => toMessages(db, stmt(db, SQL_LATE_REPLIES).all(turnId)),
    heldFile(taskId, id) {
      const row = stmt(db, SQL_HELD_FILE).get(id, taskId);
      return row === undefined ? undefined : toStored(row);
    },
    sentByClient(id) {
      return stmt(db, SQL_SENT_BY_CLIENT).get(id)?.by_client === 1;
    },
    begunByPerson(taskId) {
      const row = stmt(db, SQL_TASK_BY_ID).get(taskId);
      if (row === undefined) return false;
      const { isMain, startedBy } = toTask(row);
      const routine = stmt(db, SQL_BEGAN_WITH).get(taskId)?.check_in_id != null;
      return isMain || (startedBy === null && !routine);
    },
    saidWithout: (botId) => readMeta(db, saidWithoutOf(botId)),
    speakerOf(id) {
      return speakerFrom(stmt(db, SQL_SPEAKER).get(id));
    },
    wordsOf({ taskId, messageId }, turnIds) {
      return stmt(db, SQL_WORDS_OF)
        .all(taskId, messageId, JSON.stringify(turnIds))
        .map((row) => ({
          ...speakerFrom(row),
          id: String(row.id),
          byClient: row.by_client === 1,
          late: row.late === 1,
          pressed: row.pressed === 1,
          unknown: row.unknown === 1,
          ...(row.said != null && { said: JSON.parse(String(row.said)) as SaidThere }),
        }));
    },
    firstMessage({ taskId, messageId }, turnIds) {
      const row = stmt(db, SQL_FIRST_MESSAGE).get(taskId, messageId, JSON.stringify(turnIds));
      return row === undefined ? messageId : String(row.first);
    },
    tasksStarted(id) {
      return Number(stmt(db, SQL_TASKS_STARTED).get(id)?.tasks ?? 0);
    },
    ownerPerson() {
      return readMeta(db, LOCAL_PERSON) ?? null;
    },
    team: () => stmt(db, SQL_TEAM).get() !== undefined,
    teamSince: () => {
      const at = stmt(db, SQL_TEAM_SINCE).get()?.at;
      return at == null ? undefined : Number(at);
    },
    severalPeople: () => stmt(db, SQL_SEVERAL).get() !== undefined,
    person(id) {
      const row = stmt(db, SQL_PERSON).get(id);
      if (row === undefined) return undefined;
      return { name: String(row.name), role: row.role as Role, removed: row.removed_at !== null };
    },
    people: () =>
      stmt(db, SQL_PEOPLE)
        .all()
        .map((row) => ({
          id: String(row.id),
          name: String(row.name),
          role: row.role as Role,
        })),
    unknownFrom: (taskId) =>
      stmt(db, SQL_UNKNOWN_FROM)
        .all(taskId)
        .map(({ device }) => (device === null ? null : String(device))),
    endedByDevice(taskId) {
      const id = stmt(db, SQL_ENDED_BY_DEVICE).get(taskId)?.person_id;
      return id == null ? undefined : String(id);
    },
    saidByRole: (taskId) => [
      ...stmt(db, SQL_MOVED_LINES)
        .all(taskId)
        .map(({ id }) => String(id)),
      ...stmt(db, SQL_FAILURES)
        .all(taskId)
        .filter(({ why }) => forOthers(String(why)) !== why)
        .map(({ id }) => String(id)),
    ],
    roleChangedSince: (person, sequence) =>
      stmt(db, SQL_ROLE_SINCE).get(sequence, person) !== undefined,
    deviceName(id) {
      const row = stmt(db, "SELECT name FROM devices WHERE id = ?").get(id);
      return row === undefined ? undefined : String(row.name);
    },
    ownerName: () => ownerName(db),
    peopleIn: (taskId, forWork = false) =>
      stmt(db, SQL_PEOPLE_IN)
        .all(taskId, forWork ? 1 : 0)
        .map((row) => speakerFrom(row).person),
    begunByOther: (taskId) => stmt(db, SQL_BEGUN_BY_OTHER).get(taskId) !== undefined,
    allFrom: (taskId, person) => stmt(db, SQL_NOT_FROM).get(taskId, person) === undefined,
    namedFrom(taskId, person) {
      const row = stmt(db, SQL_TITLE).get(taskId);
      if (row?.title_person != null) return row.title_person === person;
      const words = stmt(db, SQL_NOT_FROM).get(taskId, person) === undefined;
      return row !== undefined && row.title_source !== "person" && words;
    },
    heardService: () => stmt(db, SQL_HEARD_SERVICE).get() !== undefined,
    othersFiles: () => othersFiles(db),
    chatService(taskId) {
      const via = stmt(db, SQL_VIA).get(taskId)?.via;
      return via == null ? undefined : (via as ChatService);
    },
    readService: (turnId) =>
      stmt(db, "SELECT 1 FROM turns WHERE id = ? AND read_service = 1").get(turnId) !== undefined,
    readOthers: (turnId) => {
      const read = stmt(db, "SELECT read_unproven FROM turns WHERE id = ?").get(turnId);
      const kept = Number(read?.read_unproven ?? 0);
      return kept >= READ_MEMBERS ? "operate" : kept >= READ_OTHERS ? "manage" : undefined;
    },
    usedAccount: (turnId) =>
      stmt(db, "SELECT 1 FROM turns WHERE id = ? AND used_account = 1").get(turnId) !== undefined,
    workOf(messageId) {
      const row = stmt(db, SQL_WORK_OF).get(messageId);
      if (row === undefined) return undefined;
      const { via, person_id: person, holds } = row;
      return { service: via as ChatService, person: String(person), holds: holds === 1 };
    },
    outside(taskId) {
      const row = stmt(db, "SELECT outside FROM tasks WHERE id = ?").get(taskId);
      return (row?.outside ?? undefined) as Outside | undefined;
    },
    chatFrom(taskId) {
      const person = stmt(db, "SELECT person_id FROM tasks WHERE id = ?").get(taskId)?.person_id;
      return person == null ? null : String(person);
    },
    askingFrom: (taskId, takes) => askingFrom(db, taskId, takes),
    unreadOf: (person) => unreadOf(db, person),
    newsAfter: (taskId, sequence) =>
      stmt(
        db,
        `SELECT 1 FROM events WHERE task_id = ? AND sequence > ?
           AND kind IN ('bot.message', 'message.sent', 'file.sent', 'request.changed') LIMIT 1`,
      ).get(taskId, sequence) !== undefined,
    atRest: (taskIds, now) => atRest(db, taskIds, now),
    reactionsOn: (messageIds) =>
      new Map(
        stmt(db, SQL_REACTIONS)
          .all(JSON.stringify(messageIds))
          .map((row) => [String(row.id), keptReactions(row.reactions_json)]),
      ),
    chatsFrom: () =>
      new Map(
        stmt(db, SQL_CHATS_FROM)
          .all()
          .map((row) => [String(row.id), String(row.person_id)]),
      ),
    writersOf(messageIds) {
      const owner = readMeta(db, LOCAL_PERSON) ?? null;
      return new Map(
        stmt(db, SQL_WRITERS)
          .all(JSON.stringify(messageIds))
          .map((row) => {
            const { person } = speakerFrom(row);
            const by = row.sent_by == null ? null : String(row.sent_by);
            const sender = by ?? (row.unknown === 1 ? null : owner);
            const moved = keptWriter(row);
            const wrote = row.wrote === 1 || (moved !== undefined && ownersOwn(moved));
            const owners = person === null ? row.unknown !== 1 : person === owner;
            return [
              String(row.id),
              {
                person,
                sender: wrote ? sender : undefined,
                owners,
                directInstruction: row.direct === 1,
                ...(moved && { moved }),
              },
            ];
          }),
      );
    },
    broughtFrom: (taskId) => broughtFrom(db, taskId),
    anewFrom: (taskId) => anewFrom(db, taskId),
    membersIn: (taskId) =>
      stmt(db, SQL_MEMBERS_IN)
        .all(taskId)
        .map((row) => speakerFrom(row).person),
    decidedBy: (turnIds) =>
      stmt(db, SQL_DECIDED_BY)
        .all(JSON.stringify(turnIds))
        .map((row) => (row.answered_by == null ? null : String(row.answered_by))),
    usesOwnersAccounts: (botId) => stmt(db, SQL_USES_OWNERS).get(botId) !== undefined,
    linkReach(botId, taskId, linkedId) {
      const links = stmt(db, SQL_LINK_REACH)
        .all(taskId, botId, linkedId)
        .map((row) => JSON.parse(String(row.link)) as KeptLink);
      if (links.length === 0) return undefined;
      const states = linkStates(db, [linkedId]);
      // Another message that still links it keeps the reach.
      const each = links.map((link) => linkStateOf(link, states));
      return each.find((state) => state !== "unlinked") ?? "unlinked";
    },
    linkState: (taskId) => linkStates(db, [taskId]).get(taskId) ?? "gone",
    untoldUnlinks(taskId) {
      return stmt(db, SQL_UNTOLD_UNLINKS)
        .all(taskId)
        .map((row) => {
          const { taskId: linked, name } = JSON.parse(String(row.link)) as KeptLink;
          return { messageId: String(row.id), taskId: linked, name };
        });
    },
    untoldLines: (taskId) =>
      stmt(db, SQL_UNTOLD_LINES)
        .all(taskId)
        .map((row) => String(row.id)),
    ...turns,
    detachedWrite(messageId) {
      const kept = readMeta(db, DETACHED_WRITE + messageId);
      if (kept === undefined) return oldWrittenOrigin(db, messageId);
      return (JSON.parse(kept) as { id: string | null; taskId: string } | null) ?? undefined;
    },
    detachedTeam(taskId, messageId) {
      const kept = readMeta(db, DETACHED_TEAM + taskId);
      if (kept === undefined) return oldTeamOrigin(db, taskId, messageId);
      const { message, id, chat } = JSON.parse(kept) as {
        message: string;
        id: string | null;
        chat: string;
      };
      return message === messageId ? { id, taskId: chat } : undefined;
    },
    waitingMail: (connectionId) =>
      [...pendingMail].flatMap(([id, mail]) => {
        if (mail.connectionId !== connectionId) return [];
        const request = turns.request(mail.turnId, id);
        return request?.status === "open" && request.action?.mail?.state === "waiting"
          ? [request]
          : [];
      }),
    unansweredMail: () =>
      db
        .prepare(
          `SELECT * FROM requests WHERE status = 'open'
             AND json_extract(action_json, '$.mail.state') = 'waiting' ORDER BY rowid`,
        )
        .all()
        .map(toRequest),
    ownersCards: () =>
      db
        .prepare(
          `SELECT DISTINCT task_id FROM requests WHERE status = 'open'
             AND json_extract(action_json, '$.byOwner') = 1`,
        )
        .all()
        .map((row) => String(row.task_id)),
    ...retryView(db),
    ...runLimitView(db),
    ...weekLimitView(db),
    ...botView(db, botsRoot),
    ...makeView(db),
    ...botTeamView(db),
    ...botTeamChatView(db),
    ...importView(db),
    ...toolView(db),
    ...putView(db),
    ...checkInView(db),
    ...briefView(db),
    ...callView(db),
    ...connectionView(db),
    ...subscriptionView(db),
    ...settingsView(db),
    ...t3View(db),
    ...settingChangeView(db),
    ...askedUpdateView(db),
    ...changesView(db),
    ...deletedView(db),
  };
}

const text = (event: StoredEvent, key: string): string => {
  const value = event.payload[key];
  if (typeof value !== "string") throw new Error(`${event.kind} has no ${key}`);
  return value;
};

function touchTask(db: DatabaseSync, event: StoredEvent): void {
  const changed = db
    .prepare("UPDATE tasks SET updated_at = ?, last_sequence = ? WHERE id = ?")
    .run(event.occurredAt, event.sequence, event.taskId);
  if (changed.changes !== 1) throw new Error(`${event.kind} names no task`);
}

/**
 * Turn events only a person's command makes: the task they touch is read for them. Not one a Stop of
 * another task's turn made (`stoppedFrom`), nor a program's late answer (`message.answered-late`),
 * nor what makes room for a message that comes back from its run (`automatic`): that task is left
 * read or unread as it was.
 */
const PERSON_TURN_EVENTS = [
  "turn.stopping",
  "turn.cancelled",
  "message.steered",
  "turn.moved-first",
  "request.answered",
  "request.skipped",
];

/** A `message.sent` event's `handedTo`, as its row keeps it; undefined for none. */
function keptHandedTo(given: unknown): KeptHandedTo | undefined {
  if (typeof given !== "object" || given === null) return undefined;
  const { botId, taskId } = given as Record<string, unknown>;
  return typeof botId === "string" && typeof taskId === "string" ? { botId, taskId } : undefined;
}

/**
 * The hand-off of a person's message to another bot: bound to that message, with no turn behind
 * it, and to the first turn of the task it started, which the same write made just before. Its
 * first answer comes back with no turn of its own (`reply_back` 2, as a reply whose wait ended).
 */
function handOff(db: DatabaseSync, event: StoredEvent, to: KeptHandedTo): void {
  const first = db
    .prepare("SELECT id FROM turns WHERE task_id = ? ORDER BY rowid LIMIT 1")
    .get(to.taskId);
  if (first === undefined) throw new Error(`${event.kind} hands its message to no turn`);
  db.prepare(
    `INSERT INTO handoffs (task_id, source_task_id, source_turn_id, source_message_id, tool,
       bot_id, turn_id, reply_back)
     VALUES (?, ?, NULL, ?, 'person', ?, ?, 2)`,
  ).run(to.taskId, event.taskId, text(event, "messageId"), to.botId, String(first.id));
}

/** A sender deleted before the engine kept written origins. Its routine and
 * events can be gone too. The start effect identifies the chat and the run's
 * receipt names the ids it made. Only the exact turn's accepted message_task
 * receipt for this destination and message can establish the link. */
function writtenInChat(db: DatabaseSync, messageId: string) {
  const source = db
    .prepare(
      `SELECT m.from_task AS chat, m.task_id AS child FROM messages m
     JOIN receipts r ON json_extract(r.made_json, '$[0]') = m.from_task
     WHERE m.id = ? AND r.kind = 'botTeam.chat' AND r.status = 'accepted'
       AND NOT EXISTS (SELECT 1 FROM tasks WHERE id = m.from_task)`,
    )
    .get(messageId);
  if (!source) return undefined;
  const candidates = db.prepare(
    `SELECT made.value AS id FROM effects e JOIN receipts r ON r.command_id = e.command_id
     JOIN json_each(r.made_json) made
     WHERE e.task_id = ? AND e.kind = 'turn.start' AND r.status = 'accepted'
       AND r.kind IN ('checkin.fire', 'checkin.run', 'checkin.run.reviewed')`,
  );
  const state = stateView(db);
  const same = writeAsk(String(source.child));
  for (const row of candidates.iterate(String(source.chat))) {
    if (askedIn(state, WRITE_TOOL, String(row.id), same).made.some((ids) => ids[0] === messageId))
      return { id: null, taskId: String(source.chat) };
  }
  return undefined;
}

/** The team chat that a task written to from another one was started under, however deep. */
const TEAM_CHAIN = `SELECT m.from_task AS helper, m.task_id AS child, m.first_message_id AS first,
    json_extract(r.made_json, '$[0]') AS chat,
    EXISTS (SELECT 1 FROM json_each(t.chain_json)
      WHERE json_extract(value, '$.taskId') = m.from_task) AS linked
  FROM messages m JOIN tasks t ON t.id = m.task_id
  JOIN receipts r ON json_extract(r.made_json, '$[0]') IN (
    SELECT json_extract(value, '$.taskId') FROM json_each(t.chain_json)
  )
  WHERE m.id = ? AND r.kind = 'botTeam.chat' AND r.status = 'accepted'
    AND m.from_task <> json_extract(r.made_json, '$[0]')`;

/** What starts a turn of a person's own words in a task. */
const PERSON_STARTS = ["message.send", "message.requeue"];

/** The same for a sender that was a helper's task, of which no hand-off is left. The receipt of a
 * turn started there proves that turn wrote the message, which keeps the first message its work
 * came from: a routine's in the team chat, or a person's own. Words a person sent into the helper's
 * run take that place and go with its task, and older messages kept none: such a message of a
 * helper under the team chat is held to no routine by name (`id` null), so it never starts. */
function writtenByHelper(db: DatabaseSync, messageId: string) {
  const source = db
    .prepare(`${TEAM_CHAIN} AND NOT EXISTS (SELECT 1 FROM tasks WHERE id = m.from_task)`)
    .get(messageId);
  if (!source) return undefined;
  const turns = db.prepare(
    `SELECT made.value AS id, r.kind FROM effects e JOIN receipts r ON r.command_id = e.command_id
     JOIN json_each(r.made_json) made
     WHERE e.task_id = ? AND e.kind = 'turn.start' AND r.status = 'accepted'`,
  );
  const state = stateView(db);
  const same = writeAsk(String(source.child));
  const wrote = (turnId: string) =>
    askedIn(state, WRITE_TOOL, turnId, same).made.some((ids) => ids[0] === messageId);
  const sender = turns.all(String(source.helper)).find((row) => wrote(String(row.id)));
  if (!sender || PERSON_STARTS.includes(String(sender.kind))) return undefined;
  const chat = String(source.chat);
  const first = source.first == null ? undefined : String(source.first);
  const routine = first === undefined ? undefined : firstRoutine(db, chat, first);
  if (routine) return routine;
  if (source.linked !== 1 || (first !== undefined && askedByPerson(db, chat, first)))
    return undefined;
  return { id: null, taskId: chat };
}

/** Whether `first` is known as a person's own request in `chat`: it started a turn of its own there,
 * or was given to one that such a request started. */
function askedByPerson(db: DatabaseSync, chat: string, first: string): boolean {
  const own = `SELECT 1 FROM effects e JOIN receipts r ON r.command_id = e.command_id
     WHERE e.task_id = :chat AND e.kind = 'turn.start' AND r.status = 'accepted'
       AND r.kind = 'message.send' AND :first IN (SELECT value FROM json_each(r.made_json))`;
  const given = `SELECT 1 FROM messages s JOIN turns t ON t.id = s.turn_id AND t.task_id = s.task_id
     JOIN messages original ON original.id = t.message_id AND original.task_id = t.task_id
     WHERE s.id = :first AND s.task_id = :chat AND s.by_client = 1 AND original.by_client = 1`;
  return db.prepare(`${own} UNION ALL ${given} LIMIT 1`).get({ chat, first }) !== undefined;
}

const oldWrittenOrigin = (db: DatabaseSync, messageId: string) =>
  writtenInChat(db, messageId) ?? writtenByHelper(db, messageId);

const DETACHED_WRITE = "detached-write:";
const DETACHED_TEAM = "detached-team:";

/** Older records lost the handoff when the task that asked was deleted. Only the
 * helper's opening message can trace the work back to the original team chat. */
function oldTeamOrigin(db: DatabaseSync, taskId: string, messageId: string) {
  // A helper may have asked another helper. The chain survives either deletion.
  // It identifies the chat, but only the original turn or message proves a run.
  const parent = db
    .prepare(
      `SELECT json_extract(r.made_json, '$[0]') AS chat, m.first_message_id AS first
       FROM messages m JOIN tasks t ON t.id = m.task_id
       JOIN receipts r ON json_extract(r.made_json, '$[0]') IN (
         SELECT t.started_by_task UNION ALL
         SELECT json_extract(value, '$.taskId') FROM json_each(t.chain_json)
       )
       WHERE m.id = ? AND t.id = ? AND m.ordinal = 1 AND t.started_by_task IS NOT NULL
         AND r.kind = 'botTeam.chat' AND r.status = 'accepted'
         AND NOT EXISTS (SELECT 1 FROM tasks WHERE id = t.started_by_task)`,
    )
    .get(messageId, taskId);
  if (!parent) return undefined;
  const chat = String(parent.chat);
  // A person may also have sent words into the lead's turn. Its exact turn id
  // still links the call to its run even when those words replaced the first id.
  const origin = db
    .prepare(
      `SELECT json_extract(o.payload_json, '$.turnId') AS source
       FROM events o JOIN turns t ON t.id = json_extract(o.payload_json, '$.firstTurnId')
       WHERE o.task_id = ? AND o.kind = 'task.origin'
         AND json_extract(o.payload_json, '$.taskId') = ?
         AND t.task_id = o.task_id AND t.message_id = ?`,
    )
    .get(taskId, chat, messageId);
  if (origin?.source != null) {
    const run = db
      .prepare(
        `SELECT json_extract(payload_json, '$.run.checkInId') AS id FROM events
         WHERE task_id IS NULL AND kind = 'checkin.ran'
           AND json_extract(payload_json, '$.run.taskId') = ?
           AND json_extract(payload_json, '$.run.turnId') = ? LIMIT 1`,
      )
      .get(chat, origin.source);
    if (typeof run?.id === "string") return { id: run.id, taskId: chat };
  }
  return parent.first == null ? undefined : firstRoutine(db, chat, String(parent.first));
}

/** The routine whose run in `chat` the work that `first` led to belongs to. */
function firstRoutine(db: DatabaseSync, chat: string, first: string) {
  // A handed steer can replace the run's message as the first id. If the chat
  // survived, follow that steer to the exact turn that received it.
  const steered = db
    .prepare(
      `SELECT original.check_in_id AS id FROM messages s
       JOIN turns t ON t.id = s.turn_id AND t.task_id = s.task_id
       JOIN messages original ON original.id = t.message_id AND original.task_id = t.task_id
       WHERE s.id = ? AND s.task_id = ? AND s.status = 'steered'
         AND s.by_client = 1 AND s.handed_at IS NOT NULL`,
    )
    .get(first, chat);
  if (typeof steered?.id === "string") return { id: steered.id, taskId: chat };
  // After pruning, the first message can still be one that a routine started in
  // this very chat. A manual run's receipt need not name the routine itself.
  const started = db
    .prepare(
      `SELECT m.check_in_id AS id FROM effects e JOIN receipts r ON r.command_id = e.command_id
       LEFT JOIN messages m ON m.id = :first AND m.task_id = e.task_id
       WHERE e.task_id = :chat AND e.kind = 'turn.start' AND r.status = 'accepted'
         AND r.kind IN ('checkin.fire', 'checkin.run', 'checkin.run.reviewed')
         AND :first IN (SELECT value FROM json_each(r.made_json)) LIMIT 1`,
    )
    .get({ chat, first });
  if (!started) return undefined;
  // The chat may still be intact even though the intermediate helper is gone.
  return { id: typeof started.id === "string" ? started.id : null, taskId: chat };
}

/**
 * A helper keeps its first message and any retry of it when the task that asked goes
 * away. Before losing the handoff and its source turn, keep just the ids that bind
 * that message to a team routine. Later messages in the same task are independent.
 */
function keepTeamOrigins(db: DatabaseSync, tasks: string, id: string): void {
  const helpers = db.prepare(
    `SELECT h.task_id, h.turn_id, t.message_id FROM handoffs h
     JOIN turns t ON t.id = h.turn_id AND t.task_id = h.task_id
     WHERE h.source_task_id IN (${tasks}) AND h.source_turn_id IS NOT NULL`,
  );
  let state: StateView | undefined;
  for (const row of helpers.all(id)) {
    state ??= stateView(db);
    const source = scheduledTeamOf(state, String(row.turn_id));
    if (!source) continue;
    const kept = { message: row.message_id, id: source.id, chat: source.taskId };
    writeMeta(db, DETACHED_TEAM + row.task_id, JSON.stringify(kept));
  }
  // An older engine could already have deleted the middle helper. A steer
  // still in the lead's chat proves the last helper's origin only until this
  // deletion. Look for those orphaned openings only when such a steer exists.
  const steers = `SELECT s.id FROM messages s JOIN turns t ON t.id = s.turn_id AND t.task_id = s.task_id
     JOIN messages original ON original.id = t.message_id AND original.task_id = t.task_id
     WHERE s.task_id IN (${tasks}) AND s.status = 'steered' AND s.by_client = 1
       AND s.handed_at IS NOT NULL AND original.check_in_id IS NOT NULL`;
  if (db.prepare(steers).get(id)) {
    const orphans = db.prepare(
      `SELECT m.task_id, m.id FROM messages m JOIN tasks t ON t.id = m.task_id
       WHERE m.ordinal = 1 AND m.first_message_id IN (${steers})
         AND t.started_by_task IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM tasks WHERE id = t.started_by_task)`,
    );
    for (const row of orphans.iterate(id)) {
      const key = DETACHED_TEAM + row.task_id;
      if (readMeta(db, key) !== undefined) continue;
      const source = oldTeamOrigin(db, String(row.task_id), String(row.id));
      if (!source) continue;
      writeMeta(db, key, JSON.stringify({ message: row.id, id: source.id, chat: source.taskId }));
    }
  }
  // The same of what such a helper had written to a task of its own, a person's request too: whose
  // it was is kept while its first message can still say so.
  const keepWritten = (messageId: string, source: ReturnType<typeof writtenByHelper>) => {
    if (source || db.prepare(TEAM_CHAIN).get(messageId))
      writeMeta(db, DETACHED_WRITE + messageId, JSON.stringify(source ?? null));
  };
  const written = db.prepare(
    `SELECT id FROM messages WHERE from_task IS NOT NULL
       AND first_message_id IN (SELECT id FROM messages WHERE task_id IN (${tasks}))
       AND role = 'person' AND from_bot IS NOT NULL AND check_in_id IS NULL
       AND NOT EXISTS (SELECT 1 FROM tasks WHERE id = messages.from_task)`,
  );
  for (const row of written.all(id)) {
    const messageId = String(row.id);
    if (readMeta(db, DETACHED_WRITE + messageId) === undefined)
      keepWritten(messageId, writtenByHelper(db, messageId));
  }
  // A task can receive several follow-ups, even from different turns of the same
  // sender. Only a message_task receipt identifies which turn sent each one.
  const writes = db.prepare(
    `SELECT id FROM messages WHERE from_task IN (${tasks}) AND task_id NOT IN (${tasks})
       AND role = 'person' AND from_bot IS NOT NULL AND check_in_id IS NULL`,
  );
  for (const row of writes.all(id, id)) {
    state ??= stateView(db);
    const message = state.message(String(row.id));
    const sender = message && writtenFrom(state, message);
    if (!sender) continue;
    keepWritten(message.id, scheduledTeamOf(state, sender.id));
  }
  db.prepare(
    `DELETE FROM meta WHERE key IN (
       SELECT ? || id FROM messages WHERE task_id IN (${tasks}) AND from_task IS NOT NULL)`,
  ).run(DETACHED_WRITE, id);
  db.prepare(
    `DELETE FROM meta WHERE key IN (SELECT ? || id FROM tasks WHERE id IN (${tasks}))`,
  ).run(DETACHED_TEAM, id);
}

/** Built-in projectors, one an event kind. */
export const PROJECTORS: Record<string, Projector> = {
  "task.created"(db, event) {
    db.prepare(
      `INSERT INTO tasks (id, bot_id, title, title_source, status, created_at, updated_at,
         last_sequence, main, person_id, title_person)
       VALUES (?, ?, ?, ?, 'idle', ?, ?, ?, ?, ?, ?)`,
    ).run(
      event.taskId,
      text(event, "botId"),
      text(event, "title"),
      text(event, "title") === ""
        ? null
        : event.payload.titleSource === "routine"
          ? "routine"
          : "person",
      event.occurredAt,
      event.occurredAt,
      event.sequence,
      event.payload.main === true ? 1 : 0,
      speakerColumns(db, event.payload.speaker)[0],
      titlePerson(db, event.payload.titledBy),
    );
  },
  "message.sent"(db, event) {
    const { missedRun, runsUsed, change } = event.payload;
    const weekLine = event.payload.weekLine as Message["weekLine"];
    const { chatGiven, chatNote } = event.payload;
    const line =
      event.payload.line ??
      event.payload.limitLowered ??
      event.payload.weekLowered ??
      event.payload.unfinished ??
      event.payload.t3Code ??
      event.payload.chatStopped ??
      event.payload.routineSkipped ??
      weekLine ??
      (chatGiven == null ? undefined : { ...(chatGiven as Payload), ...(chatNote as Payload) });
    const handed = keptHandedTo(event.payload.handedTo);
    const files = Array.isArray(event.payload.files) ? (event.payload.files as TaskFile[]) : [];
    // A link's state is the record's each time it is read: it is not kept.
    const links = Array.isArray(event.payload.links)
      ? (event.payload.links as TaskLink[]).map(({ taskId, name }): KeptLink => ({ taskId, name }))
      : [];
    db.prepare(
      `INSERT INTO messages (id, task_id, role, text, status, turn_id, from_bot, created_at,
         ordinal, check_in_id, source, files_json, links_json, by_client, line_json, command_id,
         reply_json, calls_before, from_task, answers_json, quotes_json, call_id, missed_run_json,
         person_id, allowed, unproven, runs_used, first_message_id, handed_to_json, via, work, change_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      text(event, "messageId"),
      event.taskId,
      text(event, "role"),
      text(event, "text"),
      typeof event.payload.status === "string" ? event.payload.status : "sent",
      typeof event.payload.turnId === "string" ? event.payload.turnId : null,
      typeof event.payload.fromBot === "string" ? event.payload.fromBot : null,
      event.occurredAt,
      Number(event.payload.ordinal),
      typeof event.payload.checkInId === "string" ? event.payload.checkInId : null,
      typeof event.payload.source === "string" ? event.payload.source : null,
      files.length === 0 ? null : JSON.stringify(files),
      links.length === 0 ? null : JSON.stringify(links),
      event.payload.byClient === true ? 1 : 0,
      line == null ? null : JSON.stringify(line),
      // Only a message a client sent keeps the command that sent it.
      event.payload.byClient === true ? event.commandId : null,
      event.payload.replyTo == null ? null : JSON.stringify(event.payload.replyTo),
      typeof event.payload.callsBefore === "number" ? event.payload.callsBefore : null,
      typeof event.payload.fromTask === "string" ? event.payload.fromTask : null,
      answersOf(event.payload.answers),
      event.payload.quotes == null ? null : JSON.stringify(event.payload.quotes),
      callOf(event.payload.call),
      missedRun == null ? null : JSON.stringify(missedRun),
      ...speakerColumns(db, event.payload.speaker),
      typeof runsUsed === "number" ? runsUsed : null,
      typeof event.payload.firstMessageId === "string" ? event.payload.firstMessageId : null,
      handed === undefined ? null : JSON.stringify(handed),
      typeof event.payload.via === "string" ? event.payload.via : null,
      typeof event.payload.work === "number" ? event.payload.work : null,
      change == null ? null : JSON.stringify(change),
    );
    // Another task's words are someone else's there, its own bot's too: what it read isn't known here.
    // The engine's own word that a run there ended is nobody's.
    const elsewhere =
      typeof event.payload.fromTask === "string" && event.payload.unfinished === undefined;
    if (event.payload.others === true || elsewhere) broughtIn(db, String(event.taskId), "words");
    // What was read of a Google account there counts as read here. A line that gives a bot team's
    // open chat names the chats itself; a routine has a mark of its own.
    if (elsewhere && chatNote == null) passGoogleRead(db, event.payload.fromTask, event.taskId);
    passNamedReads(db, event);
    passGoogleRead(db, event.payload.checkInId, event.taskId);
    if (handed !== undefined) handOff(db, event, handed);
    if (typeof event.payload.via === "string") writeMeta(db, HEARD_SERVICE, 1);
    copyFiles(db, event);
    linkFiles(db, text(event, "messageId"), files);
    touchTask(db, event);
    const { startsTurn } = event.payload;
    // A late message from another bot, or of a T3 Code thread, is news in its task, and so is its
    // bot's limit reached.
    // Returned answers of this bot follow the same read rule as its other answers, based on who
    // follows the task.
    const late =
      (typeof event.payload.fromTask === "string" || event.payload.t3Code != null) &&
      typeof startsTurn !== "string";
    if (weekLine !== undefined) keepWeekTold(db, weekLine, event.occurredAt);
    if (
      (late && event.payload.role === "person") ||
      typeof runsUsed === "number" ||
      weekLine !== undefined
    )
      markNews(db, String(event.taskId));
    // A check-in's message is sent by itself, and one from Slack or Discord is written there: not
    // by a person reading the task.
    const byPerson =
      event.payload.role === "person" &&
      event.payload.checkInId === undefined &&
      event.payload.via === undefined &&
      !late;
    // One a bot sent carries whose words it is from, who didn't read the task.
    const byClient = event.payload.byClient === true;
    if (byPerson)
      markRead(
        db,
        String(event.taskId),
        byClient && event.payload.speaker,
        byClient ? event.occurredAt : null,
      );
    if (typeof startsTurn !== "string") return;
    queueTurn(db, event, startsTurn, text(event, "messageId"));
    refreshTask(db, event);
  },
  /** A link of the message marked unlinked, with the time; nothing else of the message changes. */
  "message.unlinked"(db, event) {
    const messageId = text(event, "messageId");
    const linked = text(event, "taskId");
    const row = db.prepare("SELECT links_json FROM messages WHERE id = ?").get(messageId);
    if (row === undefined) throw new Error(`${event.kind} names no message`);
    const links = keptLinks(row).map((link) =>
      link.taskId === linked ? { ...link, unlinkedAt: event.occurredAt } : link,
    );
    db.prepare("UPDATE messages SET links_json = ? WHERE id = ?").run(
      JSON.stringify(links),
      messageId,
    );
    db.prepare("UPDATE tasks SET last_sequence = ? WHERE id = ?").run(event.sequence, event.taskId);
    markRead(db, String(event.taskId), event.payload.speaker, event.occurredAt);
  },
  /** The people's reactions on the message, as they are now; none clears the column. */
  "message.reacted"(db, event) {
    const reactions = event.payload.reactions as KeptReaction[];
    const changed = db
      .prepare("UPDATE messages SET reactions_json = ? WHERE id = ? AND task_id = ?")
      .run(
        reactions.length === 0 ? null : JSON.stringify(reactions),
        text(event, "messageId"),
        event.taskId,
      );
    if (changed.changes !== 1) throw new Error(`${event.kind} names no message`);
    db.prepare("UPDATE tasks SET last_sequence = ? WHERE id = ?").run(event.sequence, event.taskId);
  },
  ...TURN_PROJECTORS,
  /** The turn's input given to the agent's program, and the unlinks its note told. */
  "turn.handed"(db, event) {
    TURN_PROJECTORS["turn.handed"]?.(db, event);
    for (const { messageId, taskId } of event.payload.told as {
      messageId: string;
      taskId: string;
    }[]) {
      const row = db.prepare("SELECT links_json FROM messages WHERE id = ?").get(messageId);
      if (row === undefined) continue;
      const links = keptLinks(row).map((link) =>
        link.taskId === taskId ? { ...link, toldAt: event.occurredAt } : link,
      );
      db.prepare("UPDATE messages SET links_json = ? WHERE id = ?").run(
        JSON.stringify(links),
        messageId,
      );
    }
  },
  ...Object.fromEntries(
    PERSON_TURN_EVENTS.map((kind) => [
      kind,
      (db: DatabaseSync, event: StoredEvent) => {
        TURN_PROJECTORS[kind]?.(db, event);
        if (kind === "turn.cancelled" && event.payload.answerKept !== true) {
          const key = DETACHED_WRITE + text(event, "messageId");
          db.prepare("DELETE FROM meta WHERE key = ?").run(key);
        }
        // An answer given by what the person allowed for good: nobody was there.
        const nobody = (event.payload.answer as Payload | undefined)?.standing === true;
        if (
          typeof event.payload.stoppedFrom !== "string" &&
          event.payload.late !== true &&
          event.payload.automatic !== true
        )
          markRead(
            db,
            String(event.taskId),
            event.payload.speaker,
            nobody ? null : event.occurredAt,
          );
      },
    ]),
  ),
  ...TASK_PROJECTORS,
  ...PEOPLE_PROJECTORS,
  ...CHANGE_PROJECTORS,
  ...DELETED_PROJECTORS,
  ...BOT_PROJECTORS,
  "task.deleted"(db, event) {
    keepTeamOrigins(db, "?", String(event.taskId));
    TASK_PROJECTORS["task.deleted"]!(db, event);
  },
  "bot.purged"(db, event) {
    keepTeamOrigins(db, "SELECT id FROM tasks WHERE bot_id = ?", String(event.payload.botId));
    BOT_PROJECTORS["bot.purged"]!(db, event);
  },
  ...MAKE_PROJECTORS,
  ...LEARNED_PROJECTORS,
  ...PROPOSE_PROJECTORS,
  ...OWN_SETTING_PROJECTORS,
  ...MAC_ACCESS_PROJECTORS,
  ...MAC_LEVEL_PROJECTORS,
  ...RUN_SETTING_PROJECTORS,
  ...SETTING_CHANGE_PROJECTORS,
  ...BOT_COMMANDS_PROJECTORS,
  ...BOT_TEAM_PROJECTORS,
  ...BOT_TEAM_CHAT_PROJECTORS,
  ...IMPORT_PROJECTORS,
  ...MOVE_PROJECTORS,
  ...TOOL_PROJECTORS,
  // A retry's change can remove its own queued turn: the task's status follows.
  ...Object.fromEntries(
    Object.entries(RETRY_PROJECTORS).map(([kind, project]) => [
      kind,
      (db: DatabaseSync, event: StoredEvent) => {
        project(db, event);
        refreshTask(db, event);
      },
    ]),
  ),
  ...PUT_PROJECTORS,
  ...CHECKIN_PROJECTORS,
  ...BRIEF_PROJECTORS,
  ...CALL_PROJECTORS,
  ...SUBSCRIPTION_PROJECTORS,
  ...CONNECTION_PROJECTORS,
  ...SETTINGS_PROJECTORS,
  ...T3_PROJECTORS,
};
